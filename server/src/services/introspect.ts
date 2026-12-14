import prisma from '../lib/prisma.js';
import type { Prisma } from '@prisma/client';
import type { RowDataPacket } from 'mysql2/promise';
import { decrypt } from '../lib/crypto.js';
import { createReadOnlyCustomerConnection } from '../lib/customerMysql.js';
import { checkSourceRefresh, type SourceRefreshOptions } from './sourceCompatibility.js';
import { authorizedQueryCache } from './queryCache.js';

export type SemanticRole = 'id' | 'date' | 'metric' | 'dimension' | 'text';
export type DisplayFormat = 'default' | 'number' | 'currency' | 'percent' | 'date';

export interface ParsedField {
  name: string;
  type: string;
  isPrimaryKey: boolean;
  isNullable: boolean;
  isUnique: boolean;
  semanticRole: SemanticRole;
  displayFormat: DisplayFormat;
}

export interface ParsedModel {
  name: string;
  fields: ParsedField[];
}

const NOISE_TABLES = new Set([
  '_prisma_migrations',
  'migrations',
  'knex_migrations',
  'knex_migrations_lock',
  'sequelizemeta',
  'typeorm_metadata',
  'sessions',
  'session',
  'password_resets',
  'password_reset_tokens',
  'passwordresettoken',
  'refreshtoken',
  'refresh_tokens',
  'verificationtoken',
  'verification_tokens',
  'failed_jobs',
  'jobs',
  'job_batches',
  'cache',
  'cache_locks',
  'personal_access_tokens'
]);

export function isNoiseTable(tableName: string): boolean {
  const lower = tableName.toLowerCase();
  const compact = lower.replace(/_/g, '');
  return NOISE_TABLES.has(lower) || NOISE_TABLES.has(compact) || lower.startsWith('_prisma');
}

const SENSITIVE_FIELD_PATTERNS = [
  /(?:^|_)password(?:_|$)/i,
  /pass(?:word)?_?hash/i,
  /(?:^|_)(?:hash|salt|otp|pin)(?:_|$)/i,
  /(?:^|_)secret(?:_|$)/i,
  /(?:^|_)(?:access|refresh|reset|auth|api)_?token(?:_|$)/i,
  /(?:^|_)api_?key(?:_|$)/i,
  /(?:^|_)private_?key(?:_|$)/i,
  /(?:^|_)ssn(?:_|$)/i,
  /social_?security/i,
  /aadhaar/i,
  /(?:^|_)pan_?(?:no|num|number)(?:_|$)/i,
  /passport/i,
  /(?:^|_)dob(?:_|$)/i,
  /(?:date_?of_?birth|birth_?date)/i,
  /(?:^|_)(?:phone|mobile|cell)(?:_?(?:no|num|number))?(?:_|$)/i,
  /(?:^|_)e?mail(?:_?address)?(?:_|$)/i,
  /(?:^|_)(?:street|home|mailing|billing)_?address(?:_|$)/i,
  /(?:^|_)address(?:_?line\d*)?(?:_|$)/i,
  /(?:^|_)(?:first|last|full|middle|given|family)_?name(?:_|$)/i,
  /(?:^|_)(?:base_?)?salary(?:_|$)/i,
  /(?:^|_)(?:gross|net|take_?home)_?pay(?:_|$)/i,
  /(?:^|_)wage(?:s)?(?:_|$)/i,
  /compensation/i,
  /bank_?account/i,
  /(?:^|_)iban(?:_|$)/i,
  /routing_?(?:no|num|number)/i,
  /credit_?card|card_?number|(?:^|_)cvv(?:_|$)/i,
  /patient_?name/i,
  /insurance/i,
  /diagnosis/i,
  /medical_?(?:history|record|notes?)/i,
  /prescription/i
];

export function isSensitiveField(fieldName: string, dataType = ''): boolean {
  const normalized = fieldName
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase();
  if (dataType.toLowerCase().includes('blob') && /key|secret|cert/i.test(normalized)) {
    return true;
  }
  return SENSITIVE_FIELD_PATTERNS.some(pattern => pattern.test(normalized));
}

export function classifyFieldSemantics(
  fieldName: string,
  dataType: string,
  isPrimaryKey: boolean
): { semanticRole: SemanticRole; displayFormat: DisplayFormat } {
  const lowerName = fieldName.toLowerCase();
  const lowerType = dataType.toLowerCase();

  // 1. Primary keys or foreign-key-like identifiers
  const isIdType = ['int', 'bigint', 'varchar', 'char', 'uuid', 'binary', 'string'].some(t =>
    lowerType.includes(t)
  );
  if (
    isPrimaryKey ||
    lowerName === 'id' ||
    lowerName === '_id' ||
    (isIdType &&
      (lowerName.endsWith('_id') ||
        (lowerName.endsWith('id') && lowerName.length > 2 && /[a-z]id$/i.test(fieldName)) ||
        lowerName.endsWith('_uuid') ||
        lowerName === 'uuid'))
  ) {
    return { semanticRole: 'id', displayFormat: 'default' };
  }

  // 2. Date / time columns
  if (['date', 'datetime', 'timestamp', 'time', 'year'].some(t => lowerType.includes(t))) {
    return { semanticRole: 'date', displayFormat: 'date' };
  }

  // 3. Long / unstructured text or sensitive strings
  const normalizedSnake = fieldName.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
  if (
    ['text', 'longtext', 'mediumtext', 'json', 'blob'].some(t => lowerType.includes(t)) ||
    /(?:^|_)(?:password|pass_?hash|hash|token|secret|description|bio|notes?|comments?|address|url|avatar)(?:_|$)/.test(
      normalizedSnake
    )
  ) {
    return { semanticRole: 'text', displayFormat: 'default' };
  }

  // 4. Boolean / flag fields treated as dimensions
  if (
    lowerType === 'boolean' ||
    lowerType === 'tinyint' ||
    lowerName.startsWith('is_') ||
    lowerName.startsWith('has_') ||
    /^is[A-Z]/.test(fieldName) ||
    /^has[A-Z]/.test(fieldName)
  ) {
    return { semanticRole: 'dimension', displayFormat: 'default' };
  }

  // 5. Numeric metrics
  const isNumeric = ['int', 'bigint', 'smallint', 'mediumint', 'decimal', 'float', 'double', 'numeric', 'real'].some(
    t => lowerType.includes(t)
  );
  if (isNumeric) {
    const normalized = fieldName
      .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
      .toLowerCase();
    const tokens = normalized.split('_').filter(Boolean);
    const hasToken = (list: string[]) => list.some(kw => tokens.includes(kw));

    const isPercent = ['percent', 'pct', 'ratio', 'share', 'margin', 'occupancy', 'completion'].some(kw =>
      lowerName.includes(kw)
    );
    if (isPercent) {
      return { semanticRole: 'metric', displayFormat: 'percent' };
    }

    const isCounterOrNonMoney = hasToken([
      'count', 'cnt', 'qty', 'quantity', 'num', 'number', 'seq', 'sequence',
      'index', 'version', 'revision', 'attempt', 'attempts', 'step', 'steps',
      'page', 'pages', 'limit', 'size', 'score', 'points', 'grade', 'rank',
      'rating', 'duration', 'days', 'hours', 'minutes', 'seconds', 'nights',
      'units', 'items', 'rows', 'records', 'batches', 'certificates', 'users',
      'students', 'age', 'year', 'month', 'day', 'port', 'zip', 'postal', 'code'
    ]);

    const definiteCurrency = hasToken([
      'amount', 'price', 'cost', 'revenue', 'fee', 'fees', 'salary', 'wage', 'wages',
      'tax', 'discount', 'paid', 'balance', 'budget', 'profit', 'spend', 'ltv',
      'income', 'fare', 'subtotal', 'payroll', 'payout', 'refund', 'commission',
      'stipend', 'tuition', 'rent', 'deposit'
    ]);

    const isDecimalLike = ['decimal', 'numeric', 'float', 'double', 'real'].some(t => lowerType.includes(t));
    const totalMoney =
      hasToken(['total', 'grandtotal', 'subtotal']) &&
      !isCounterOrNonMoney &&
      (definiteCurrency || hasToken(['grand', 'net', 'gross', 'sub']) || normalized === 'total' && isDecimalLike);
    const minorMoney = hasToken(['minor']) && hasToken(['amount', 'total', 'price', 'fee', 'cost', 'balance', 'paid']);
    const rateMoney = hasToken(['rate']) && hasToken(['hourly', 'daily', 'nightly', 'room', 'pay', 'billing', 'tariff', 'base']);

    if ((definiteCurrency || totalMoney || minorMoney || rateMoney) && !hasToken(['count', 'cnt', 'qty', 'quantity', 'seq', 'sequence', 'version', 'revision', 'attempts'])) {
      return { semanticRole: 'metric', displayFormat: 'currency' };
    }

    return { semanticRole: 'metric', displayFormat: 'number' };
  }

  // 6. Default categorical/lookup dimension
  return { semanticRole: 'dimension', displayFormat: 'default' };
}

function formatName(name: string): string {
  if (!name) return '';
  return name
    .replace(/_/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .split(' ')
    .map(word => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ')
    .trim();
}

export interface ConnectionInput {
  host: string;
  port: number | string;
  username: string;
  password: string;
  database: string;
  sslEnabled?: boolean;
}

/**
 * Tests live connectivity to a MySQL database without persisting anything.
 */
export async function testMySQLConnection(
  connInfo: ConnectionInput,
  isEncrypted = false
): Promise<{ version: string; tableCount: number; isReadOnlyUser: boolean }> {
  let connection;
  try {
    connection = await createReadOnlyCustomerConnection({
      host: connInfo.host,
      port: typeof connInfo.port === 'string' ? parseInt(connInfo.port, 10) : connInfo.port,
      user: connInfo.username,
      password: isEncrypted ? decrypt(connInfo.password) : connInfo.password,
      database: connInfo.database,
      connectTimeout: 8000,
      sslEnabled: connInfo.sslEnabled
    });

    const [[versionRow]]: any = await connection.query('SELECT VERSION() AS version');
    const [[countRow]]: any = await connection.query(
      `SELECT COUNT(*) AS tableCount FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_TYPE = 'BASE TABLE'`,
      [connInfo.database]
    );

    let isReadOnlyUser = true;
    try {
      const [grantRows] = await connection.query('SHOW GRANTS FOR CURRENT_USER()');
      const grantsText = (grantRows as Record<string, unknown>[])
        .map(row => Object.values(row).join(' '))
        .join('\n');
      if (/\b(ALL PRIVILEGES|INSERT|UPDATE|DELETE|CREATE|DROP|ALTER|TRUNCATE|SUPER)\b/i.test(grantsText)) {
        isReadOnlyUser = false;
      }
    } catch {
      // Restricted accounts may not expose grant lines; leave optimistic default
      isReadOnlyUser = true;
    }

    return {
      version: versionRow?.version || 'MySQL',
      tableCount: Number(countRow?.tableCount || 0),
      isReadOnlyUser
    };
  } finally {
    if (connection) {
      await connection.end();
    }
  }
}

/**
 * Introspects a live MySQL database to retrieve tables and field metadata.
 */
export async function introspectMySQLConnection(connInfo: ConnectionInput, isEncrypted = true): Promise<ParsedModel[]> {
  let connection;
  try {
    connection = await createReadOnlyCustomerConnection({
      host: connInfo.host,
      port: Number(connInfo.port),
      user: connInfo.username,
      password: isEncrypted ? decrypt(connInfo.password) : connInfo.password,
      database: connInfo.database,
      connectTimeout: 8000,
      sslEnabled: connInfo.sslEnabled
    });

    const [tablesResult] = await connection.query(
      {
        sql: `SELECT TABLE_NAME FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_TYPE = 'BASE TABLE' ORDER BY TABLE_NAME ASC`,
        timeout: 15000,
        values: [connInfo.database]
      }
    );

    const tables = (tablesResult as any[]).map(row => String(row.TABLE_NAME));

    // Fetch ALL columns across all tables in 1 single query (instead of N separate roundtrips!)
    const [allColumnsResult] = await connection.query(
      {
        sql: `SELECT TABLE_NAME, COLUMN_NAME, DATA_TYPE, COLUMN_TYPE, IS_NULLABLE, COLUMN_KEY
         FROM INFORMATION_SCHEMA.COLUMNS
         WHERE TABLE_SCHEMA = ?
         ORDER BY TABLE_NAME ASC, ORDINAL_POSITION ASC`,
        timeout: 15000,
        values: [connInfo.database]
      }
    );

    const columnsByTable = new Map<string, any[]>();
    for (const col of allColumnsResult as any[]) {
      const tName = String(col.TABLE_NAME);
      const list = columnsByTable.get(tName);
      if (list) list.push(col);
      else columnsByTable.set(tName, [col]);
    }

    const parsedModels: ParsedModel[] = tables.map((table) => {
      const cols = columnsByTable.get(table) || [];
      const fields: ParsedField[] = cols.map((col) => {
        const isPrimaryKey = col.COLUMN_KEY === 'PRI';
        const isUnique = col.COLUMN_KEY === 'UNI';
        const typeStr = col.COLUMN_TYPE === 'tinyint(1)' ? 'boolean' : col.DATA_TYPE;
        const { semanticRole, displayFormat } = classifyFieldSemantics(col.COLUMN_NAME, typeStr, isPrimaryKey);

        return {
          name: col.COLUMN_NAME,
          type: col.DATA_TYPE,
          isPrimaryKey,
          isNullable: col.IS_NULLABLE === 'YES',
          isUnique,
          semanticRole,
          displayFormat
        };
      });

      return { name: table, fields };
    });

    return parsedModels;
  } finally {
    if (connection) {
      await connection.end();
    }
  }
}

export class PrismaSchemaImportError extends Error {}

function stripBlockCommentsPreservingLines(input: string): string {
  return input.replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\r\n]/g, ''));
}

/**
 * Parses the supported Prisma model syntax before any metadata can change.
 */
export function parsePrismaSchemaText(schemaText: unknown): ParsedModel[] {
  if (typeof schemaText !== 'string' || !schemaText.trim()) {
    throw new PrismaSchemaImportError('Prisma schema text is required.');
  }
  const models: ParsedModel[] = [];
  const lines = stripBlockCommentsPreservingLines(schemaText).split(/\r?\n/);
  let currentModel: ParsedModel | null = null;
  let skippedBlock: string | null = null;
  let skippedBlockBraceDepth = 0;
  const modelNames = new Set<string>();
  const declaredEnums = new Set<string>();

  const PRISMA_SCALAR_TYPES = new Set([
    'String', 'Int', 'Boolean', 'Float', 'Decimal', 'DateTime', 'Json', 'Bytes', 'BigInt'
  ]);

  // First pass: collect enum names so model fields referencing declared enums are preserved
  let enumOpen = false;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('//')) continue;
    if (!enumOpen) {
      const enumMatch = line.match(/^enum\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{/);
      if (enumMatch) {
        declaredEnums.add(enumMatch[1]);
        if (!line.includes('}')) enumOpen = true;
      }
    } else if (line.includes('}')) {
      enumOpen = false;
    }
  }

  for (const [index, rawLine] of lines.entries()) {
    const line = rawLine.trim();
    if (!line || line.startsWith('//') || line.startsWith('#')) continue;

    if (skippedBlock) {
      for (const ch of line) {
        if (ch === '{') skippedBlockBraceDepth++;
        else if (ch === '}') skippedBlockBraceDepth--;
      }
      if (skippedBlockBraceDepth <= 0) {
        skippedBlock = null;
        skippedBlockBraceDepth = 0;
      }
      continue;
    }

    if (!currentModel && /^(?:datasource|generator|enum|type|view)\b/.test(line)) {
      let depth = 0;
      for (const ch of line) {
        if (ch === '{') depth++;
        else if (ch === '}') depth--;
      }
      if (depth > 0) {
        skippedBlock = line.split(/\s+/)[0];
        skippedBlockBraceDepth = depth;
      }
      continue;
    }

    if (/^model\b/.test(line)) {
      const modelStartMatch = line.match(/^model\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{\s*(?:\/\/.*)?$/);
      if (!modelStartMatch || currentModel) {
        throw new PrismaSchemaImportError(`Invalid model declaration on line ${index + 1}.`);
      }
      currentModel = { name: modelStartMatch[1], fields: [] };
      continue;
    }

    if (/^\}\s*(?:\/\/.*)?$/.test(line) && currentModel) {
      if (!currentModel.fields.length || modelNames.has(currentModel.name)) {
        throw new PrismaSchemaImportError(`Model '${currentModel.name}' needs supported fields and a unique table name.`);
      }
      modelNames.add(currentModel.name);
      models.push(currentModel);
      currentModel = null;
      continue;
    }

    if (currentModel) {
      if (line.startsWith('@@map')) {
        const modelMap = line.match(/^@@map\s*\(\s*(?:name\s*:\s*)?"([A-Za-z_][A-Za-z0-9_]*)"\s*\)\s*(?:\/\/.*)?$/);
        if (!modelMap) throw new PrismaSchemaImportError(`Unsupported model mapping on line ${index + 1}.`);
        currentModel.name = modelMap[1];
        continue;
      }
      if (line.startsWith('@@')) continue;
      const fieldMatch = line.match(/^([A-Za-z_][A-Za-z0-9_]*)\s+([A-Za-z_][A-Za-z0-9_]*(?:\?|\[\])?)(?=\s|$)/);
      if (!fieldMatch) {
        throw new PrismaSchemaImportError(`Invalid field declaration on line ${index + 1}.`);
      }
      const [, logicalName, fieldType] = fieldMatch;

      const isNullable = fieldType.endsWith('?');
      const cleanType = isNullable ? fieldType.slice(0, -1) : fieldType.replace('[]', '');
      const isEnum = declaredEnums.has(cleanType);
      if (!PRISMA_SCALAR_TYPES.has(cleanType) && !isEnum) continue;
      const attributes = line.slice(fieldMatch[0].length);
      const mapping = attributes.match(/(?:^|\s)@map\s*\(\s*(?:name\s*:\s*)?"([A-Za-z_][A-Za-z0-9_]*)"\s*\)/);
      if (!mapping && /(?:^|\s)@map\b/.test(attributes)) {
        throw new PrismaSchemaImportError(`Unsupported field mapping on line ${index + 1}.`);
      }
      const fieldName = mapping?.[1] || logicalName;
      if (currentModel.fields.some(field => field.name === fieldName)) {
        throw new PrismaSchemaImportError(`Duplicate column '${fieldName}' on line ${index + 1}.`);
      }

      const isPrimaryKey = /(?:^|\s)@id\b/.test(attributes);
      const isUnique = /(?:^|\s)@unique\b/.test(attributes);
      const normalizedType = isEnum ? 'enum' : cleanType.toLowerCase();
      const { semanticRole, displayFormat } = isEnum
        ? { semanticRole: 'dimension' as const, displayFormat: 'default' as const }
        : classifyFieldSemantics(fieldName, normalizedType, isPrimaryKey);

      currentModel.fields.push({
        name: fieldName,
        type: normalizedType,
        isPrimaryKey,
        isNullable,
        isUnique,
        semanticRole,
        displayFormat
      });
    }
  }

  if (currentModel) throw new PrismaSchemaImportError(`Model '${currentModel.name}' is missing a closing brace.`);
  if (!models.length) throw new PrismaSchemaImportError('No supported Prisma models found. Include at least one model with scalar fields.');
  return models;
}

/**
 * Synchronizes parsed schema models and fields with the platform DB under a DataSource.
 */
export async function syncDataSourceSchema(
  dataSourceId: string,
  parsedModels: ParsedModel[],
  options: SourceRefreshOptions = {}
) {
  return prisma.$transaction(
    tx => writeDataSourceSchema(tx, dataSourceId, parsedModels, options),
    { maxWait: 10000, timeout: 60000 }
  );
}

export async function writeDataSourceSchema(
  tx: Prisma.TransactionClient,
  dataSourceId: string,
  parsedModels: ParsedModel[],
  options: SourceRefreshOptions = {}
) {
  const existingModels = await tx.schemaModel.findMany({
    where: { dataSourceId },
    include: { fields: true }
  });
  await checkSourceRefresh(tx, dataSourceId, existingModels, parsedModels, options);

  const hiddenSensitiveFields: Array<{ table: string; field: string }> = [];

  const parsedModelNames = new Set(parsedModels.map(m => m.name));
  const staleModelIds = existingModels
    .filter(m => !parsedModelNames.has(m.name))
    .map(m => m.id);
  if (staleModelIds.length > 0) {
    await tx.schemaModel.deleteMany({ where: { id: { in: staleModelIds } } });
  }

  const existingModelMap = new Map(existingModels.map(m => [m.name, m]));

  for (const pModel of parsedModels) {
    const displayName = formatName(pModel.name);
    const existingModel = existingModelMap.get(pModel.name);

    let dbModelId: string;
    if (!existingModel) {
      const created = await tx.schemaModel.create({
        data: {
          dataSourceId,
          name: pModel.name,
          displayName,
          isVisible: !isNoiseTable(pModel.name)
        }
      });
      dbModelId = created.id;

      if (pModel.fields.length > 0) {
        await tx.schemaField.createMany({
          data: pModel.fields.map(pField => {
            const sensitive = isSensitiveField(pField.name, pField.type);
            if (sensitive) {
              hiddenSensitiveFields.push({ table: pModel.name, field: pField.name });
            }
            return {
              schemaModelId: dbModelId,
              name: pField.name,
              displayName: formatName(pField.name),
              type: pField.type,
              isPrimaryKey: pField.isPrimaryKey,
              isNullable: pField.isNullable,
              isUnique: pField.isUnique,
              isVisible: !sensitive,
              semanticRole: pField.semanticRole,
              displayFormat: pField.displayFormat
            };
          })
        });
      }
      continue;
    }

    dbModelId = existingModel.id;
    const existingFields = existingModel.fields || [];
    const existingFieldMap = new Map(existingFields.map(f => [f.name, f]));
    const parsedFieldNames = new Set(pModel.fields.map(f => f.name));

    const staleFieldIds = existingFields
      .filter(f => !parsedFieldNames.has(f.name))
      .map(f => f.id);
    if (staleFieldIds.length > 0) {
      await tx.schemaField.deleteMany({ where: { id: { in: staleFieldIds } } });
    }

    const fieldsToCreate: Array<{
      schemaModelId: string;
      name: string;
      displayName: string;
      type: string;
      isPrimaryKey: boolean;
      isNullable: boolean;
      isUnique: boolean;
      isVisible: boolean;
      semanticRole: string;
      displayFormat: string;
    }> = [];

    for (const pField of pModel.fields) {
      const prev = existingFieldMap.get(pField.name);
      if (!prev) {
        const sensitive = isSensitiveField(pField.name, pField.type);
        if (sensitive) {
          hiddenSensitiveFields.push({ table: pModel.name, field: pField.name });
        }
        fieldsToCreate.push({
          schemaModelId: dbModelId,
          name: pField.name,
          displayName: formatName(pField.name),
          type: pField.type,
          isPrimaryKey: pField.isPrimaryKey,
          isNullable: pField.isNullable,
          isUnique: pField.isUnique,
          isVisible: !sensitive,
          semanticRole: pField.semanticRole,
          displayFormat: pField.displayFormat
        });
      } else if (
        prev.type !== pField.type ||
        prev.isPrimaryKey !== pField.isPrimaryKey ||
        prev.isNullable !== pField.isNullable ||
        prev.isUnique !== pField.isUnique ||
        prev.semanticRole !== pField.semanticRole ||
        prev.displayFormat !== pField.displayFormat
      ) {
        await tx.schemaField.update({
          where: { id: prev.id },
          data: {
            type: pField.type,
            isPrimaryKey: pField.isPrimaryKey,
            isNullable: pField.isNullable,
            isUnique: pField.isUnique,
            semanticRole: pField.semanticRole,
            displayFormat: pField.displayFormat
          }
        });
      }
    }

    if (fieldsToCreate.length > 0) {
      await tx.schemaField.createMany({ data: fieldsToCreate });
    }
  }

  await tx.dataSource.update({
    where: { id: dataSourceId },
    data: { lastSyncedAt: new Date() }
  });

  return { hiddenSensitiveFields };
}

interface MysqlForeignKey extends RowDataPacket {
  fromTable: string;
  fromColumn: string;
  toTable: string;
  toColumn: string;
}

export async function readMySQLForeignKeys(connInfo: ConnectionInput, isEncrypted = true) {
  let connection;
  try {
    connection = await createReadOnlyCustomerConnection({
      host: connInfo.host,
      port: Number(connInfo.port),
      user: connInfo.username,
      password: isEncrypted ? decrypt(connInfo.password) : connInfo.password,
      database: connInfo.database,
      connectTimeout: 8000,
      sslEnabled: connInfo.sslEnabled
    });

    const [relations] = await connection.query<MysqlForeignKey[]>({
      sql: `SELECT TABLE_NAME AS fromTable, COLUMN_NAME AS fromColumn,
                   REFERENCED_TABLE_NAME AS toTable, REFERENCED_COLUMN_NAME AS toColumn
            FROM INFORMATION_SCHEMA.KEY_COLUMN_USAGE
            WHERE TABLE_SCHEMA = ? AND REFERENCED_TABLE_NAME IS NOT NULL`,
      values: [connInfo.database],
      timeout: 15000
    });
    return relations;
  } finally {
    if (connection) {
      await connection.end();
    }
  }
}

export async function syncMySQLRelations(dataSourceId: string, connInfo: ConnectionInput) {
  const introspectedRelations = await readMySQLForeignKeys(connInfo);
  await prisma.$transaction(async tx => {
    const existing = await tx.tableRelation.findMany({ where: { dataSourceId } });
    for (const rel of existing) {
      if (rel.isManual) continue;
      const stillExists = introspectedRelations.some(candidate =>
        candidate.fromTable === rel.fromTable && candidate.fromColumn === rel.fromColumn &&
        candidate.toTable === rel.toTable && candidate.toColumn === rel.toColumn
      );
      if (!stillExists) await tx.tableRelation.delete({ where: { id: rel.id } });
    }

    for (const { fromTable, fromColumn, toTable, toColumn } of introspectedRelations) {
      const link = { dataSourceId, fromTable, fromColumn, toTable, toColumn };
      await tx.tableRelation.upsert({
        where: { dataSourceId_fromTable_fromColumn_toTable_toColumn: link },
        update: { confidence: 'high' },
        create: { ...link, confidence: 'high' }
      });
    }
  });
}

export interface SchemaDriftReport {
  checkedAt: string;
  database: string;
  hasDrift: boolean;
  addedTables: string[];
  missingTables: string[];
  addedColumns: Array<{ table: string; field: string; type: string }>;
  missingColumns: Array<{ table: string; field: string }>;
  affectedWidgets: Array<{
    dashboardId: string;
    dashboardName: string;
    pageName: string;
    widgetId: string;
    widgetTitle: string;
    missingRefs: string[];
  }>;
}

function collectQueryTableFieldRefs(queryConfigJson: string): Array<{ table: string; field?: string }> {
  try {
    const cfg = JSON.parse(queryConfigJson) as {
      baseTable?: string;
      dimensions?: Array<{ table?: string; field?: string }>;
      metrics?: Array<{ table?: string; field?: string; expression?: { rightField?: string } }>;
      filters?: Array<{ table?: string; field?: string }>;
      joins?: Array<{ fromTable?: string; fromColumn?: string; relatedTable?: string; toColumn?: string }>;
    };
    const refs: Array<{ table: string; field?: string }> = [];
    if (cfg.baseTable) refs.push({ table: cfg.baseTable });
    for (const d of cfg.dimensions || []) if (d.table && d.field) refs.push({ table: d.table, field: d.field });
    for (const m of cfg.metrics || []) {
      if (m.table && m.field) {
        refs.push({ table: m.table, field: m.field });
        if (m.expression?.rightField) refs.push({ table: m.table, field: m.expression.rightField });
      }
    }
    for (const f of cfg.filters || []) if (f.table && f.field) refs.push({ table: f.table, field: f.field });
    for (const j of cfg.joins || []) {
      if (j.fromTable && j.fromColumn) refs.push({ table: j.fromTable, field: j.fromColumn });
      if (j.relatedTable && j.toColumn) refs.push({ table: j.relatedTable, field: j.toColumn });
    }
    return refs;
  } catch {
    return [];
  }
}

export async function detectDataSourceSchemaDrift(dataSourceId: string): Promise<SchemaDriftReport> {
  const ds = await prisma.dataSource.findUnique({
    where: { id: dataSourceId },
    include: {
      models: { include: { fields: true } },
      dashboards: {
        include: {
          pages: {
            include: {
              widgets: true
            }
          }
        }
      }
    }
  });
  if (!ds) throw new Error('Data source not found');

  const liveModels = await introspectMySQLConnection(
    { host: ds.host, port: ds.port, username: ds.username, password: ds.password, database: ds.database, sslEnabled: ds.sslEnabled },
    true
  );

  const liveTableMap = new Map<string, Map<string, ParsedField>>();
  for (const m of liveModels) {
    liveTableMap.set(m.name, new Map(m.fields.map(f => [f.name, f])));
  }

  const storedTableMap = new Map(ds.models.map(m => [m.name, m]));
  const addedTables = liveModels.filter(m => !storedTableMap.has(m.name)).map(m => m.name);
  const missingTables = ds.models.filter(m => m.isVisible && !liveTableMap.has(m.name)).map(m => m.name);

  const addedColumns: Array<{ table: string; field: string; type: string }> = [];
  const missingColumns: Array<{ table: string; field: string }> = [];

  for (const storedModel of ds.models) {
    const liveFields = liveTableMap.get(storedModel.name);
    if (!liveFields) continue;
    const storedFieldNames = new Set(storedModel.fields.map(f => f.name));
    for (const [liveColName, liveCol] of liveFields.entries()) {
      if (!storedFieldNames.has(liveColName)) {
        addedColumns.push({ table: storedModel.name, field: liveColName, type: liveCol.type });
      }
    }
    for (const storedField of storedModel.fields) {
      if (storedField.isVisible && !liveFields.has(storedField.name)) {
        missingColumns.push({ table: storedModel.name, field: storedField.name });
      }
    }
  }

  const missingTableSet = new Set(missingTables);
  const missingColumnSet = new Set(missingColumns.map(c => `${c.table}.${c.field}`));
  const affectedWidgets: SchemaDriftReport['affectedWidgets'] = [];

  for (const dash of ds.dashboards) {
    for (const page of dash.pages) {
      for (const widget of page.widgets) {
        const missingRefs = new Set<string>();
        for (const ref of collectQueryTableFieldRefs(widget.queryConfigJson)) {
          if (missingTableSet.has(ref.table) || !liveTableMap.has(ref.table)) {
            missingRefs.add(ref.table);
          } else if (ref.field && (missingColumnSet.has(`${ref.table}.${ref.field}`) || !liveTableMap.get(ref.table)?.has(ref.field))) {
            missingRefs.add(`${ref.table}.${ref.field}`);
          }
        }
        if (missingRefs.size > 0) {
          affectedWidgets.push({
            dashboardId: dash.id,
            dashboardName: dash.name,
            pageName: page.name,
            widgetId: widget.id,
            widgetTitle: widget.title,
            missingRefs: [...missingRefs]
          });
        }
      }
    }
  }

  const hasDrift =
    addedTables.length > 0 ||
    missingTables.length > 0 ||
    addedColumns.length > 0 ||
    missingColumns.length > 0;

  return {
    checkedAt: new Date().toISOString(),
    database: ds.database,
    hasDrift,
    addedTables,
    missingTables,
    addedColumns,
    missingColumns,
    affectedWidgets
  };
}

export interface SchemaConfigUpdateModel {
  id: string;
  isVisible: boolean;
  displayName: string;
  fields?: Array<{
    id: string;
    isVisible: boolean;
    displayName: string;
    semanticRole?: string | null;
    displayFormat?: string | null;
  }>;
}

export async function saveDataSourceSchemaConfig(
  dataSourceId: string,
  models: SchemaConfigUpdateModel[]
): Promise<{ updatedModels: number; updatedFields: number }> {
  const existingModels = await prisma.schemaModel.findMany({
    where: { dataSourceId },
    include: { fields: true }
  });

  const existingModelMap = new Map(existingModels.map(m => [m.id, m]));
  const modelUpdates: Array<{ id: string; isVisible: boolean; displayName: string }> = [];
  const fieldUpdates: Array<{
    id: string;
    schemaModelId: string;
    isVisible: boolean;
    displayName: string;
    semanticRole?: string;
    displayFormat?: string;
  }> = [];

  for (const modelCfg of models) {
    const existingModel = existingModelMap.get(modelCfg.id);
    if (!existingModel) continue;

    if (
      Boolean(modelCfg.isVisible) !== Boolean(existingModel.isVisible) ||
      String(modelCfg.displayName) !== String(existingModel.displayName)
    ) {
      modelUpdates.push({
        id: modelCfg.id,
        isVisible: Boolean(modelCfg.isVisible),
        displayName: String(modelCfg.displayName)
      });
    }

    if (Array.isArray(modelCfg.fields)) {
      const existingFieldMap = new Map(existingModel.fields.map(f => [f.id, f]));
      for (const fieldCfg of modelCfg.fields) {
        const existingField = existingFieldMap.get(fieldCfg.id);
        if (!existingField) continue;

        const nextRole = fieldCfg.semanticRole || undefined;
        const nextFormat = fieldCfg.displayFormat || undefined;
        const changed =
          Boolean(fieldCfg.isVisible) !== Boolean(existingField.isVisible) ||
          String(fieldCfg.displayName) !== String(existingField.displayName) ||
          (nextRole !== undefined && nextRole !== existingField.semanticRole) ||
          (nextFormat !== undefined && nextFormat !== existingField.displayFormat);

        if (changed) {
          fieldUpdates.push({
            id: fieldCfg.id,
            schemaModelId: modelCfg.id,
            isVisible: Boolean(fieldCfg.isVisible),
            displayName: String(fieldCfg.displayName),
            ...(nextRole ? { semanticRole: nextRole } : {}),
            ...(nextFormat ? { displayFormat: nextFormat } : {})
          });
        }
      }
    }
  }

  if (modelUpdates.length > 0 || fieldUpdates.length > 0) {
    const CHUNK = 25;
    await prisma.$transaction(
      async (tx) => {
        for (let i = 0; i < modelUpdates.length; i += CHUNK) {
          await Promise.all(
            modelUpdates.slice(i, i + CHUNK).map(m =>
              tx.schemaModel.update({
                where: { id: m.id, dataSourceId },
                data: { isVisible: m.isVisible, displayName: m.displayName }
              })
            )
          );
        }
        for (let i = 0; i < fieldUpdates.length; i += CHUNK) {
          await Promise.all(
            fieldUpdates.slice(i, i + CHUNK).map(f =>
              tx.schemaField.update({
                where: { id: f.id, schemaModelId: f.schemaModelId },
                data: {
                  isVisible: f.isVisible,
                  displayName: f.displayName,
                  ...(f.semanticRole ? { semanticRole: f.semanticRole } : {}),
                  ...(f.displayFormat ? { displayFormat: f.displayFormat } : {})
                }
              })
            )
          );
        }
      },
      { maxWait: 10_000, timeout: 60_000 }
    );
  }

  authorizedQueryCache.invalidateDataSource(dataSourceId);
  return { updatedModels: modelUpdates.length, updatedFields: fieldUpdates.length };
}
