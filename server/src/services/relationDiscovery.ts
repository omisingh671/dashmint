import mysql from 'mysql2/promise';
import prisma from '../lib/prisma.js';
import { decrypt } from '../lib/crypto.js';
import { createReadOnlyCustomerConnection } from '../lib/customerMysql.js';

export interface RelationSuggestion {
  fromTable: string;
  fromColumn: string;
  fromDisplayName: string;
  toTable: string;
  toColumn: string;
  toDisplayName: string;
  confidence: 'high' | 'medium';
  overlapRatio: number | null;
  sampledCount: number;
  reason: string;
  samplePreview?: {
    sourceValue: string;
    targetLabel: string;
  };
}

const ROLE_SYNONYMS: Record<string, string[]> = {
  user: ['users', 'user', 'accounts', 'members', 'staff'],
  owner: ['users', 'owners', 'members'],
  creator: ['users', 'staff', 'admins'],
  created: ['users', 'staff', 'admins'],
  author: ['users', 'authors'],
  booked: ['users', 'guests', 'customers'],
  assigned: ['users', 'staff', 'agents'],
  customer: ['customers', 'users', 'clients'],
  client: ['clients', 'customers', 'users'],
  buyer: ['users', 'customers', 'buyers'],
  guest: ['guests', 'customers', 'users'],
  student: ['students', 'users', 'learners'],
  learner: ['students', 'learners', 'users'],
  instructor: ['instructors', 'teachers', 'users'],
  teacher: ['teachers', 'instructors', 'users'],
  mentor: ['mentors', 'instructors', 'users'],
  course: ['courses', 'programs', 'classes'],
  room: ['rooms', 'units'],
  property: ['properties', 'hotels', 'listings'],
  hotel: ['hotels', 'properties'],
  product: ['products', 'items'],
  item: ['items', 'products'],
  order: ['orders', 'bookings'],
  booking: ['bookings', 'reservations', 'orders'],
  reservation: ['reservations', 'bookings'],
  invoice: ['invoices', 'payments'],
  payment: ['payments', 'transactions'],
  category: ['categories', 'cats'],
  dept: ['departments'],
  department: ['departments'],
  company: ['companies', 'organizations', 'tenants'],
  org: ['organizations', 'companies'],
  organization: ['organizations', 'companies'],
  vendor: ['vendors', 'suppliers'],
  supplier: ['suppliers', 'vendors'],
  batch: ['batches', 'cohorts'],
  cohort: ['cohorts', 'batches']
};

function isNumericType(t: string): boolean {
  const lt = t.toLowerCase();
  return ['int', 'integer', 'bigint', 'tinyint', 'smallint', 'mediumint'].some(kw => lt.includes(kw));
}

function isStringKeyType(t: string): boolean {
  const lt = t.toLowerCase();
  return ['varchar', 'char', 'uuid', 'string'].some(kw => lt.includes(kw));
}

function isTypeCompatible(typeA: string, typeB: string): boolean {
  if (isNumericType(typeA) && isNumericType(typeB)) return true;
  if (isStringKeyType(typeA) && isStringKeyType(typeB)) return true;
  return typeA.toLowerCase() === typeB.toLowerCase();
}

function extractPrefix(fieldName: string): { prefix: string; suffixType: 'id' | 'by' | 'code' | 'none' } {
  const lower = fieldName.toLowerCase();
  if (lower === 'id' || lower === '_id' || lower === 'uuid') {
    return { prefix: '', suffixType: 'none' };
  }
  if (lower.endsWith('_id')) return { prefix: lower.slice(0, -3), suffixType: 'id' };
  if (lower.endsWith('id') && fieldName.length > 2 && /[a-z]id$/i.test(fieldName)) {
    return { prefix: lower.slice(0, -2), suffixType: 'id' };
  }
  if (lower.endsWith('_by')) return { prefix: lower.slice(0, -3), suffixType: 'by' };
  if (lower.endsWith('by') && fieldName.length > 2 && /[a-z]By$/.test(fieldName)) {
    return { prefix: lower.slice(0, -2), suffixType: 'by' };
  }
  if (lower.endsWith('_code')) return { prefix: lower.slice(0, -5), suffixType: 'code' };
  if (lower.endsWith('_no')) return { prefix: lower.slice(0, -3), suffixType: 'code' };
  if (lower.endsWith('_ref')) return { prefix: lower.slice(0, -4), suffixType: 'code' };
  return { prefix: '', suffixType: 'none' };
}

function scoreNameMatch(fieldName: string, targetTable: string): number {
  const { prefix, suffixType } = extractPrefix(fieldName);
  if (!prefix) return 0;

  const tn = targetTable.toLowerCase();
  const cleanPrefix = prefix.replace(/^(primary_|parent_|main_|assigned_)/, '');

  // Direct table name match (singular/plural)
  if (cleanPrefix === tn) return 3;
  if (tn.endsWith('s') && tn.slice(0, -1) === cleanPrefix) return 3;
  if (tn.endsWith('es') && tn.slice(0, -2) === cleanPrefix) return 3;
  if (tn.endsWith('ies') && tn.slice(0, -3) + 'y' === cleanPrefix) return 3;

  // Synonym table match (e.g., guest_id -> users, booked_by -> guests)
  const synonyms = ROLE_SYNONYMS[cleanPrefix];
  if (synonyms && synonyms.some(s => tn === s || tn.endsWith('_' + s))) {
    return suffixType === 'by' ? 2 : 2;
  }

  // Compound prefix (e.g., billing_user_id -> users) or table suffix (e.g., pricingId -> room_pricing)
  if (tn.endsWith('_' + cleanPrefix) || tn.endsWith('_' + cleanPrefix + 's') || tn.endsWith('_' + cleanPrefix + 'es')) {
    return 2;
  }
  const parts = cleanPrefix.split('_');
  const lastPart = parts[parts.length - 1];
  if (lastPart && lastPart !== cleanPrefix) {
    if (lastPart === tn || (tn.endsWith('s') && tn.slice(0, -1) === lastPart)) return 2;
    const lastSyn = ROLE_SYNONYMS[lastPart];
    if (lastSyn && lastSyn.includes(tn)) return 1;
  }

  return 0;
}

function pickLabelField(
  fields: Array<{ name: string; type: string; isPrimaryKey: boolean; semanticRole?: string }>
): string | null {
  const nonIdFields = fields.filter(
    f =>
      !f.isPrimaryKey &&
      f.semanticRole !== 'id' &&
      !f.name.toLowerCase().endsWith('id') &&
      !f.name.toLowerCase().endsWith('_id')
  );
  const priority = ['name', 'full_name', 'fullname', 'title', 'email', 'username', 'label', 'code', 'room_number', 'sku'];
  for (const p of priority) {
    const found = nonIdFields.find(f => f.name.toLowerCase() === p || f.name.toLowerCase().includes(p));
    if (found) return found.name;
  }
  const strField = nonIdFields.find(
    f => ['varchar', 'char', 'string'].some(t => f.type.toLowerCase().includes(t))
  );
  return strField?.name || null;
}

/**
 * Discovers missing table relationships for a DataSource using:
 * 1) Naming & domain synonym conventions
 * 2) Live MySQL data-value overlap sampling (catches non-standard FK names)
 * 3) Index & cardinality noise filtering
 */
export async function discoverDataSourceRelations(dataSourceId: string): Promise<{
  mode: 'live-sampled' | 'schema-only';
  suggestions: RelationSuggestion[];
}> {
  const dataSource = await prisma.dataSource.findUnique({
    where: { id: dataSourceId },
    include: {
      models: {
        where: { isVisible: true },
        include: { fields: { where: { isVisible: true } } }
      },
      relations: true
    }
  });

  if (!dataSource) {
    throw new Error('Data source not found');
  }

  const models = dataSource.models;
  const existingKeys = new Set(
    dataSource.relations.map(
      r => `${r.fromTable.toLowerCase()}.${r.fromColumn.toLowerCase()}->${r.toTable.toLowerCase()}.${r.toColumn.toLowerCase()}`
    )
  );
  const existingFromColumns = new Set(
    dataSource.relations.map(r => `${r.fromTable.toLowerCase()}.${r.fromColumn.toLowerCase()}`)
  );

  // Attempt live DB connection for index hints + data overlap sampling
  let connection: mysql.Connection | null = null;
  let mode: 'live-sampled' | 'schema-only' = 'schema-only';
  const indexedColumns = new Set<string>(); // "table.col"
  const sampledValuesCache = new Map<string, any[]>(); // "table.col" -> distinct sample values

  try {
    connection = await createReadOnlyCustomerConnection({
      host: dataSource.host,
      port: dataSource.port,
      user: dataSource.username,
      password: decrypt(dataSource.password),
      database: dataSource.database,
      connectTimeout: 6000,
      sslEnabled: dataSource.sslEnabled
    });
    mode = 'live-sampled';

    const [statsRows] = await connection.query({
      sql: `SELECT TABLE_NAME, COLUMN_NAME FROM INFORMATION_SCHEMA.STATISTICS WHERE TABLE_SCHEMA = ?`,
      values: [dataSource.database],
      timeout: 5000
    });
    for (const row of statsRows as any[]) {
      indexedColumns.add(`${String(row.TABLE_NAME).toLowerCase()}.${String(row.COLUMN_NAME).toLowerCase()}`);
    }
  } catch {
    connection?.destroy();
    connection = null;
    mode = 'schema-only';
  }

  const suggestions: RelationSuggestion[] = [];
  const seenPairs = new Set<string>();
  const isLargeSchema = models.length > 35;
  const samplingDeadlineMs = Date.now() + 12000; // 12s budget so remote RDS never hangs HTTP requests

  try {
    for (const modelA of models) {
      for (const fieldA of modelA.fields) {
        if (fieldA.isPrimaryKey) continue;
        if (fieldA.semanticRole === 'date' || fieldA.semanticRole === 'text') continue;
        if (!isNumericType(fieldA.type) && !isStringKeyType(fieldA.type)) continue;
        if (existingFromColumns.has(`${modelA.name.toLowerCase()}.${fieldA.name.toLowerCase()}`)) continue;

        const isTinyFlag = fieldA.type.toLowerCase() === 'tinyint';
        if (isTinyFlag) continue;

        const { suffixType } = extractPrefix(fieldA.name);
        const isIndexed = indexedColumns.has(`${modelA.name.toLowerCase()}.${fieldA.name.toLowerCase()}`);

        // Pre-rank plausible target tables for fieldA so a 100-table DB doesn't do N*M remote queries
        const rawTargets: Array<{ modelB: typeof models[number]; targetKey: typeof models[number]['fields'][number]; namingScore: number }> = [];
        for (const modelB of models) {
          if (modelA.name === modelB.name) continue;

          const pkFieldsB = modelB.fields.filter(f => f.isPrimaryKey);
          const singlePkB = pkFieldsB.length === 1 ? pkFieldsB[0] : undefined;
          const targetKey =
            singlePkB ||
            modelB.fields.find(f => f.name.toLowerCase() === 'id' || f.name.toLowerCase() === '_id') ||
            (suffixType === 'code'
              ? modelB.fields.find(f => f.isUnique && isTypeCompatible(fieldA.type, f.type))
              : undefined);

          if (!targetKey || !isTypeCompatible(fieldA.type, targetKey.type)) continue;

          const relKey = `${modelA.name.toLowerCase()}.${fieldA.name.toLowerCase()}->${modelB.name.toLowerCase()}.${targetKey.name.toLowerCase()}`;
          if (existingKeys.has(relKey) || seenPairs.has(relKey)) continue;

          const namingScore = scoreNameMatch(fieldA.name, modelB.name);
          const isCandidate =
            namingScore > 0 ||
            (!isLargeSchema && (suffixType !== 'none' || (isIndexed && fieldA.semanticRole !== 'metric')));

          if (isCandidate) {
            rawTargets.push({ modelB, targetKey, namingScore });
          }
        }

        if (rawTargets.length === 0) continue;

        // If column already matches table(s) by name, only check those naming-matched targets!
        const hasNamedTargets = rawTargets.some(t => t.namingScore > 0);
        const filteredTargets = hasNamedTargets
          ? rawTargets.filter(t => t.namingScore > 0)
          : rawTargets;

        for (const { modelB, targetKey, namingScore } of filteredTargets) {
          const relKey = `${modelA.name.toLowerCase()}.${fieldA.name.toLowerCase()}->${modelB.name.toLowerCase()}.${targetKey.name.toLowerCase()}`;
          if (seenPairs.has(relKey)) continue;

          let overlapRatio: number | null = null;
          let sampledCount = 0;
          let samplePreview: RelationSuggestion['samplePreview'];
          const canRunLiveSampling = connection && Date.now() < samplingDeadlineMs;

          if (canRunLiveSampling && connection) {
            const cacheKey = `${modelA.name}.${fieldA.name}`;
            let sampleVals = sampledValuesCache.get(cacheKey);

            if (!sampleVals) {
              try {
                const [rows] = await connection.query(
                  `SELECT DISTINCT \`${fieldA.name}\` AS val FROM \`${modelA.name}\` WHERE \`${fieldA.name}\` IS NOT NULL LIMIT 100`
                );
                sampleVals = (rows as any[])
                  .map(r => r.val)
                  .filter(v => v !== '' && v !== null && v !== undefined);
                sampledValuesCache.set(cacheKey, sampleVals);
              } catch {
                sampleVals = [];
                sampledValuesCache.set(cacheKey, sampleVals);
              }
            }

            sampledCount = sampleVals.length;

            if (sampledCount > 0) {
              try {
                const placeholders = sampleVals.map(() => '?').join(',');
                const [matchRows] = await connection.query(
                  `SELECT COUNT(DISTINCT \`${targetKey.name}\`) AS matched FROM \`${modelB.name}\` WHERE \`${targetKey.name}\` IN (${placeholders})`,
                  sampleVals
                );
                const matched = Number((matchRows as any[])[0]?.matched || 0);
                overlapRatio = matched / sampledCount;

                // Reject if live data contradicts the candidate link
                if (overlapRatio < 0.5) continue;

                // Skip weak un-named matches with too few distinct values (e.g. 1 or 2 integers matching ID 1,2)
                if (namingScore === 0 && sampledCount < 3) continue;

                // Fetch 1 human-readable sample preview
                const labelCol = pickLabelField(modelB.fields);
                const [previewRows] = await connection.query(
                  `SELECT \`${targetKey.name}\` AS k${labelCol ? `, \`${labelCol}\` AS lbl` : ''}
                   FROM \`${modelB.name}\`
                   WHERE \`${targetKey.name}\` IN (${placeholders})
                   LIMIT 1`,
                  sampleVals
                );
                const pRow = (previewRows as any[])[0];
                if (pRow) {
                  samplePreview = {
                    sourceValue: String(pRow.k),
                    targetLabel: labelCol && pRow.lbl != null ? String(pRow.lbl) : `${modelB.displayName} #${pRow.k}`
                  };
                }
              } catch {
                overlapRatio = null;
                if (namingScore === 0) continue;
              }
            } else {
              // Source column has no non-null rows; only keep strong naming matches
              if (namingScore < 2) continue;
            }
          } else {
            // Schema-only fallback: require naming match
            if (namingScore === 0) continue;
          }

          // Never emit unverified zero-naming-score suggestions without strong live data overlap
          if (namingScore === 0 && (overlapRatio === null || overlapRatio < 0.75)) {
            continue;
          }

          // Determine confidence
          let confidence: 'high' | 'medium' = 'medium';
          if (
            (namingScore >= 3 && (overlapRatio === null || overlapRatio >= 0.85)) ||
            (namingScore >= 2 && overlapRatio !== null && overlapRatio >= 0.9 && sampledCount >= 2) ||
            (namingScore >= 1 && overlapRatio !== null && overlapRatio >= 0.95 && sampledCount >= 5)
          ) {
            confidence = 'high';
          }

          // Build plain-English reason
          const reasonParts: string[] = [];
          if (namingScore >= 2) reasonParts.push('Column name matches target table');
          else if (namingScore === 1) reasonParts.push('Similar naming pattern');
          else if (isIndexed) reasonParts.push('Indexed key column');

          if (overlapRatio !== null) {
            reasonParts.push(`${Math.round(overlapRatio * 100)}% of ${sampledCount} sampled values exist in ${modelB.displayName}`);
          }

          seenPairs.add(relKey);
          suggestions.push({
            fromTable: modelA.name,
            fromColumn: fieldA.name,
            fromDisplayName: modelA.displayName,
            toTable: modelB.name,
            toColumn: targetKey.name,
            toDisplayName: modelB.displayName,
            confidence,
            overlapRatio,
            sampledCount,
            reason: reasonParts.join(' · ') || 'Compatible key types',
            samplePreview
          });
        }
      }
    }
  } finally {
    if (connection) {
      await connection.end();
    }
  }

  // Suppress noisy medium-confidence guesses on any source column that already has a high-confidence match
  const highFromCols = new Set(
    suggestions
      .filter(s => s.confidence === 'high')
      .map(s => `${s.fromTable.toLowerCase()}.${s.fromColumn.toLowerCase()}`)
  );
  const cleanedSuggestions = suggestions.filter(
    s => s.confidence === 'high' || !highFromCols.has(`${s.fromTable.toLowerCase()}.${s.fromColumn.toLowerCase()}`)
  );

  // Sort: high confidence first, then highest overlapRatio
  cleanedSuggestions.sort((a, b) => {
    if (a.confidence !== b.confidence) return a.confidence === 'high' ? -1 : 1;
    return (b.overlapRatio ?? 0) - (a.overlapRatio ?? 0);
  });

  return { mode, suggestions: cleanedSuggestions };
}

/**
 * Automatically saves high-confidence discovered relations for a DataSource
 * and returns remaining medium-confidence suggestions for Super Admin review.
 */
export async function autoLinkHighConfidenceRelations(dataSourceId: string) {
  const { mode, suggestions } = await discoverDataSourceRelations(dataSourceId);
  const high = suggestions.filter(s => s.confidence === 'high');
  const reviewNeeded = suggestions.filter(s => s.confidence === 'medium');

  let autoLinkedCount = 0;
  for (const rel of high) {
    try {
      await prisma.tableRelation.upsert({
        where: {
          dataSourceId_fromTable_fromColumn_toTable_toColumn: {
            dataSourceId,
            fromTable: rel.fromTable,
            fromColumn: rel.fromColumn,
            toTable: rel.toTable,
            toColumn: rel.toColumn
          }
        },
        update: {},
        create: {
          dataSourceId,
          fromTable: rel.fromTable,
          fromColumn: rel.fromColumn,
          toTable: rel.toTable,
          toColumn: rel.toColumn,
          isManual: false,
          confidence: 'high'
        }
      });
      autoLinkedCount++;
    } catch {
      // Ignore duplicates or race errors
    }
  }

  return { mode, autoLinkedCount, reviewNeeded };
}
