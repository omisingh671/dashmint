import { z } from 'zod';
import type { RowDataPacket } from 'mysql2/promise';
import prisma from '../lib/prisma.js';
import { sanitizeUntrustedPromptValue } from './llmClient.js';
import { isSensitiveField } from './introspect.js';
import { dbPoolManager } from './query.js';

const identifier = z.string().trim().min(1).max(64);

export const activeFilterRuleSchema = z.object({
  id: z.string().trim().max(64).optional(),
  table: identifier,
  field: identifier,
  operator: z.enum(['equals', 'notEquals', 'isNull', 'isNotNull', 'in']),
  value: z.union([z.string(), z.number(), z.boolean(), z.array(z.union([z.string(), z.number()]))]).optional(),
  exemptWhenJoinedFrom: z.array(identifier).max(16).optional(),
  note: z.string().trim().max(240).optional()
});

export const canonicalColumnRuleSchema = z.object({
  table: identifier,
  field: identifier,
  preferredOver: identifier.optional(),
  role: z.enum(['price', 'name', 'date', 'grain', 'other']).optional(),
  note: z.string().trim().max(240).optional()
});

export const hiddenColumnRuleSchema = z.object({
  table: identifier,
  field: identifier,
  reason: z.string().trim().max(240).optional()
});

export const requiredGroupByRuleSchema = z.object({
  table: identifier,
  field: identifier,
  whenMetricField: identifier.optional(),
  note: z.string().trim().max(240).optional()
});

export const enumMappingRuleSchema = z.object({
  table: identifier,
  field: identifier,
  alias: z.string().trim().min(1).max(80),
  exactValue: z.string().trim().min(1).max(80),
  note: z.string().trim().max(240).optional()
});

export const existsConditionSchema = z.object({
  field: identifier,
  operator: z.enum(['equals', 'notEquals', 'isNull', 'isNotNull', 'in']),
  value: z.union([z.string(), z.number(), z.boolean(), z.array(z.union([z.string(), z.number()]))]).optional()
});

export const existsRuleSchema = z.object({
  table: identifier,
  targetTable: identifier,
  fromColumn: identifier,
  toColumn: identifier,
  conditions: z.array(existsConditionSchema).min(1).max(6),
  exemptWhenJoinedFrom: z.array(identifier).max(16).optional(),
  note: z.string().trim().max(240).optional()
});

export const dataSourceRulesetSchema = z.object({
  activeFilters: z.array(activeFilterRuleSchema).max(100).default([]),
  canonicalColumns: z.array(canonicalColumnRuleSchema).max(60).default([]),
  hiddenColumns: z.array(hiddenColumnRuleSchema).max(200).default([]),
  requiredGroupBy: z.array(requiredGroupByRuleSchema).max(40).default([]),
  enumMappings: z.array(enumMappingRuleSchema).max(80).default([]),
  existsRules: z.array(existsRuleSchema).max(40).default([])
});

export type ActiveFilterRule = z.infer<typeof activeFilterRuleSchema>;
export type CanonicalColumnRule = z.infer<typeof canonicalColumnRuleSchema>;
export type HiddenColumnRule = z.infer<typeof hiddenColumnRuleSchema>;
export type RequiredGroupByRule = z.infer<typeof requiredGroupByRuleSchema>;
export type EnumMappingRule = z.infer<typeof enumMappingRuleSchema>;
export type ExistsRule = z.infer<typeof existsRuleSchema>;
export type DataSourceRuleset = z.infer<typeof dataSourceRulesetSchema>;

export class RulesetGrainError extends Error {}

export interface RulesetModelInput {
  name: string;
  displayName?: string;
  isVisible?: boolean;
  fields: Array<{
    name: string;
    type: string;
    isPrimaryKey?: boolean;
    isVisible?: boolean;
    semanticRole?: string;
  }>;
}

export function emptyRuleset(): DataSourceRuleset {
  return {
    activeFilters: [],
    canonicalColumns: [],
    hiddenColumns: [],
    requiredGroupBy: [],
    enumMappings: [],
    existsRules: []
  };
}

export function parseDataSourceRuleset(raw: unknown): DataSourceRuleset {
  if (!raw || typeof raw !== 'object') return emptyRuleset();
  const parsed = dataSourceRulesetSchema.safeParse(raw);
  return parsed.success ? parsed.data : emptyRuleset();
}

function normalizeSqlLiteral(raw: string): string | number | boolean {
  const trimmed = raw.trim().replace(/^['"]|['"]$/g, '');
  if (/^-?\d+$/.test(trimmed)) return Number(trimmed);
  if (/^-?\d+\.\d+$/.test(trimmed)) return Number(trimmed);
  if (trimmed.toLowerCase() === 'true') return true;
  if (trimmed.toLowerCase() === 'false') return false;
  return trimmed;
}

function dedupeActiveFilters(rules: ActiveFilterRule[]): ActiveFilterRule[] {
  const seen = new Map<string, ActiveFilterRule>();
  for (const r of rules) {
    const key = `${r.table}.${r.field}:${r.operator}:${JSON.stringify(r.value ?? null)}`;
    const existing = seen.get(key);
    if (!existing) {
      seen.set(key, r);
    } else {
      const mergedExempt = Array.from(new Set([...(existing.exemptWhenJoinedFrom ?? []), ...(r.exemptWhenJoinedFrom ?? [])]));
      seen.set(key, {
        ...existing,
        ...(mergedExempt.length ? { exemptWhenJoinedFrom: mergedExempt } : {}),
        note: existing.note || r.note
      });
    }
  }
  return [...seen.values()];
}

function dedupeByKey<T>(items: T[], keyFn: (item: T) => string): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of items) {
    const k = keyFn(item);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(item);
  }
  return out;
}

/**
 * Extracts clean domainContext text plus structured rules from a pasted chatbot/DB config
 * (e.g. Python os.getenv / DB_CONTEXT_PRODUCTS / DB_CONTEXT_ORDERS / HIDDEN_COLUMNS).
 */
export function parseRulesetFromText(
  rawText: string,
  models: RulesetModelInput[]
): { domainContext: string; ruleset: DataSourceRuleset; summary: string[] } {
  const modelMap = new Map(models.map(m => [m.name.toLowerCase(), m]));
  const fieldLookup = new Map<string, Set<string>>();
  for (const m of models) {
    fieldLookup.set(m.name.toLowerCase(), new Set(m.fields.map(f => f.name.toLowerCase())));
  }

  const hasField = (table: string, field: string) =>
    Boolean(fieldLookup.get(table.toLowerCase())?.has(field.toLowerCase()));

  const canonicalTableName = (table: string) =>
    modelMap.get(table.toLowerCase())?.name ?? table;

  const canonicalFieldName = (table: string, field: string) => {
    const mod = modelMap.get(table.toLowerCase());
    return mod?.fields.find(f => f.name.toLowerCase() === field.toLowerCase())?.name ?? field;
  };

  const activeFilters: ActiveFilterRule[] = [];
  const canonicalColumns: CanonicalColumnRule[] = [];
  const hiddenColumns: HiddenColumnRule[] = [];
  const requiredGroupBy: RequiredGroupByRule[] = [];
  const enumMappings: EnumMappingRule[] = [];
  const summary: string[] = [];

  // 1. Parse HIDDEN_COLUMNS=...
  const hiddenEnvMatches = rawText.matchAll(/HIDDEN_COLUMNS[^\n]*?["']([a-zA-Z0-9_,\s]+)["']/g);
  const hiddenColNames = new Set<string>();
  for (const m of hiddenEnvMatches) {
    for (const part of m[1].split(',')) {
      const cleaned = part.trim().toLowerCase();
      if (cleaned) hiddenColNames.add(cleaned);
    }
  }
  const hiddenLineMatches = rawText.matchAll(/^\s*HIDDEN_COLUMNS\s*=\s*([a-zA-Z0-9_,\s]+)$/gm);
  for (const m of hiddenLineMatches) {
    for (const part of m[1].split(',')) {
      const cleaned = part.trim().toLowerCase();
      if (cleaned) hiddenColNames.add(cleaned);
    }
  }
  if (hiddenColNames.size > 0) {
    for (const mod of models) {
      for (const f of mod.fields) {
        if (hiddenColNames.has(f.name.toLowerCase())) {
          hiddenColumns.push({
            table: mod.name,
            field: f.name,
            reason: 'Matched HIDDEN_COLUMNS rule'
          });
        }
      }
    }
  }

  // 2. Parse explicit table.field predicates: =, !=, <>, IS NULL, IS NOT NULL
  const eqMatches = rawText.matchAll(/\b([a-zA-Z_][a-zA-Z0-9_]*)\.([a-zA-Z_][a-zA-Z0-9_]*)\s*(=|!=|<>)\s*('[^']*'|"[^"]*"|\d+(?:\.\d+)?)\b/g);
  for (const match of eqMatches) {
    const [, rawTable, rawField, op, rawVal] = match;
    if (!hasField(rawTable, rawField)) continue;
    const table = canonicalTableName(rawTable);
    const field = canonicalFieldName(rawTable, rawField);
    const value = normalizeSqlLiteral(rawVal);

    // Check surrounding context for historical-order exemptions
    const startIdx = Math.max(0, (match.index ?? 0) - 240);
    const endIdx = Math.min(rawText.length, (match.index ?? 0) + 280);
    const around = rawText.slice(startIdx, endIdx).toLowerCase();
    const isNegativeContext = /does not apply|never use|do not filter|not apply here/.test(around);
    if (isNegativeContext && /order_items|orders/.test(around)) {
      // Mark exemption rather than dropping the filter globally if already present
      activeFilters.push({
        table,
        field,
        operator: op === '=' ? 'equals' : 'notEquals',
        value,
        exemptWhenJoinedFrom: ['order_items', 'orders'],
        note: 'Active catalog record (skipped for historical order lookups)'
      });
      continue;
    }

    // Ignore example negative filters like "NEVER add WHERE payment_type = '...'"
    if (/never\s+(?:add\s+)?where/i.test(rawText.slice(Math.max(0, (match.index ?? 0) - 40), match.index ?? 0))) {
      continue;
    }

    // Ignore tag example mappings like "tags.name = 'FDP'" when preceded by "→" or "e.g."
    const beforeShort = rawText.slice(Math.max(0, (match.index ?? 0) - 30), match.index ?? 0);
    if (table === 'tags' && field === 'name' && /[→]|where\s+tags\.name/i.test(beforeShort)) {
      continue;
    }

    activeFilters.push({
      table,
      field,
      operator: op === '=' ? 'equals' : 'notEquals',
      value,
      note: 'Extracted from domain ruleset'
    });
  }

  const nullMatches = rawText.matchAll(/\b([a-zA-Z_][a-zA-Z0-9_]*)\.([a-zA-Z_][a-zA-Z0-9_]*)\s+IS\s+(NOT\s+)?NULL\b/gi);
  for (const match of nullMatches) {
    const [, rawTable, rawField, notKw] = match;
    if (!hasField(rawTable, rawField)) continue;
    activeFilters.push({
      table: canonicalTableName(rawTable),
      field: canonicalFieldName(rawTable, rawField),
      operator: notKw ? 'isNotNull' : 'isNull',
      note: 'Extracted from domain ruleset'
    });
  }

  // 3. Detect prose table blocks like "- product_variations: ... status — 'ACTIVE' ... status and is_deleted"
  const lines = rawText.split(/\r?\n/);
  let currentTable: string | null = null;
  for (const line of lines) {
    const tableHdr = line.match(/^\s*-\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*:/);
    if (tableHdr && modelMap.has(tableHdr[1].toLowerCase())) {
      currentTable = modelMap.get(tableHdr[1].toLowerCase())!.name;
    } else if (/^\s*(?:TABLE|JOIN ORDER|QUERY RULES|ORDER JOIN|LEARNER ORDER)/i.test(line)) {
      currentTable = null;
    }

    if (currentTable) {
      if (/\bstatus\b.*'ACTIVE'/i.test(line) && hasField(currentTable, 'status')) {
        activeFilters.push({
          table: currentTable,
          field: canonicalFieldName(currentTable, 'status'),
          operator: 'equals',
          value: 'ACTIVE',
          note: 'Active variation status'
        });
      }
      if (/\bis_deleted\b/i.test(line) && !/order_items/i.test(line) && hasField(currentTable, 'is_deleted')) {
        activeFilters.push({
          table: currentTable,
          field: canonicalFieldName(currentTable, 'is_deleted'),
          operator: 'equals',
          value: 0,
          note: 'Exclude soft-deleted rows'
        });
      }
      if (/\b(?:final_price|final_amount)\b.*\bnever use\s+([a-zA-Z_][a-zA-Z0-9_]*)\b/i.test(line)) {
        const m = line.match(/\b([a-zA-Z_][a-zA-Z0-9_]*)\b.*\bnever use\s+([a-zA-Z_][a-zA-Z0-9_]*)\b/i);
        if (m && hasField(currentTable, m[1]) && hasField(currentTable, m[2])) {
          const pref = canonicalFieldName(currentTable, m[1]);
          const depr = canonicalFieldName(currentTable, m[2]);
          canonicalColumns.push({
            table: currentTable,
            field: pref,
            preferredOver: depr,
            role: 'price',
            note: `Use ${pref} instead of ${depr}`
          });
          hiddenColumns.push({
            table: currentTable,
            field: depr,
            reason: `Deprecated/internal column; use ${pref}`
          });
        }
      }
      if (/\buser_type\b/i.test(line) && hasField(currentTable, 'user_type') && hasField(currentTable, 'final_price')) {
        requiredGroupBy.push({
          table: currentTable,
          field: canonicalFieldName(currentTable, 'user_type'),
          whenMetricField: canonicalFieldName(currentTable, 'final_price'),
          note: 'Audience tier required whenever pricing is shown'
        });
      }
      if (/\bmode\b/i.test(line) && hasField(currentTable, 'mode')) {
        requiredGroupBy.push({
          table: currentTable,
          field: canonicalFieldName(currentTable, 'mode'),
          note: 'Variation delivery mode'
        });
      }
    }

    // Tag mappings: "FDP / Faculty Development Program → tags.name = 'FDP'"
    const tagMatch = line.match(/^\s*([A-Z0-9_]+)\s*\/\s*([^→]+?)\s*(?:→|->)\s*([a-zA-Z_][a-zA-Z0-9_]*)\.([a-zA-Z_][a-zA-Z0-9_]*)\s*=\s*'([^']+)'/);
    if (tagMatch && hasField(tagMatch[3], tagMatch[4])) {
      enumMappings.push({
        table: canonicalTableName(tagMatch[3]),
        field: canonicalFieldName(tagMatch[3], tagMatch[4]),
        alias: tagMatch[2].trim(),
        exactValue: tagMatch[5].trim(),
        note: `Program code ${tagMatch[1].trim()}`
      });
    }

    // "Always use frontend_products.name ... (more reliable than order_items.course_name)"
    const betterCol = line.match(/Always use\s+([a-zA-Z_][a-zA-Z0-9_]*)\.([a-zA-Z_][a-zA-Z0-9_]*)\b.*(?:more reliable than|instead of)\s+([a-zA-Z_][a-zA-Z0-9_]*)\.([a-zA-Z_][a-zA-Z0-9_]*)/i);
    if (betterCol && hasField(betterCol[1], betterCol[2]) && hasField(betterCol[3], betterCol[4])) {
      const prefT = canonicalTableName(betterCol[1]);
      const prefF = canonicalFieldName(betterCol[1], betterCol[2]);
      const deprT = canonicalTableName(betterCol[3]);
      const deprF = canonicalFieldName(betterCol[3], betterCol[4]);
      canonicalColumns.push({
        table: prefT,
        field: prefF,
        preferredOver: `${deprT}.${deprF}`,
        role: 'name',
        note: `More reliable than ${deprT}.${deprF}`
      });
      hiddenColumns.push({
        table: deprT,
        field: deprF,
        reason: `Use ${prefT}.${prefF} instead`
      });
    }
  }

  // Also ensure order_items exemption is attached if frontend_products.is_disabled rule exists and order_items is in schema/text
  if (hasField('order_items', 'product_id')) {
    for (const rule of activeFilters) {
      if (rule.table === 'frontend_products' && rule.field === 'is_disabled') {
        rule.exemptWhenJoinedFrom = Array.from(new Set([...(rule.exemptWhenJoinedFrom ?? []), 'order_items', 'orders']));
      }
    }
  }

  // Clean Python/env scaffolding from domainContext if present
  const cleanedContext = rawText
    .replace(/^\s*#[^\n]*$/gm, '')
    .replace(/^\s*[A-Z_][A-Z0-9_]*\s*=\s*os\.getenv\([^,]+,\s*"""\s*/gm, '')
    .replace(/^\s*"""\)\s*$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  const dedupedActive = dedupeActiveFilters(activeFilters);
  const existsRules: ExistsRule[] = [];
  if (
    hasField('frontend_products', 'id') &&
    hasField('product_variations', 'product_id') &&
    /available\s+ONLY\s+if|at least one variation/i.test(rawText)
  ) {
    const conds: ExistsRule['conditions'] = [];
    if (hasField('product_variations', 'status')) {
      conds.push({ field: canonicalFieldName('product_variations', 'status'), operator: 'equals', value: 'ACTIVE' });
    }
    if (hasField('product_variations', 'is_deleted')) {
      conds.push({ field: canonicalFieldName('product_variations', 'is_deleted'), operator: 'equals', value: 0 });
    }
    if (conds.length) {
      existsRules.push({
        table: canonicalTableName('frontend_products'),
        targetTable: canonicalTableName('product_variations'),
        fromColumn: canonicalFieldName('frontend_products', 'id'),
        toColumn: canonicalFieldName('product_variations', 'product_id'),
        conditions: conds,
        ...(hasField('order_items', 'product_id') ? { exemptWhenJoinedFrom: ['order_items', 'orders'] } : {}),
        note: 'Course is available only if it has >=1 active, non-deleted variation'
      });
    }
  }

  const dedupedRuleset: DataSourceRuleset = {
    activeFilters: dedupedActive,
    canonicalColumns: dedupeByKey(canonicalColumns, c => `${c.table}.${c.field}:${c.preferredOver ?? ''}`),
    hiddenColumns: dedupeByKey(hiddenColumns, h => `${h.table}.${h.field}`),
    requiredGroupBy: dedupeByKey(requiredGroupBy, g => `${g.table}.${g.field}:${g.whenMetricField ?? ''}`),
    enumMappings: dedupeByKey(enumMappings, e => `${e.table}.${e.field}:${e.exactValue}:${e.alias}`),
    existsRules: dedupeByKey(existsRules, ex => `${ex.table}->${ex.targetTable}`)
  };

  if (dedupedRuleset.activeFilters.length) summary.push(`${dedupedRuleset.activeFilters.length} active-record filter(s)`);
  if (dedupedRuleset.canonicalColumns.length) summary.push(`${dedupedRuleset.canonicalColumns.length} canonical column rule(s)`);
  if (dedupedRuleset.hiddenColumns.length) summary.push(`${dedupedRuleset.hiddenColumns.length} hidden/deprecated column(s)`);
  if (dedupedRuleset.requiredGroupBy.length) summary.push(`${dedupedRuleset.requiredGroupBy.length} required grain slice(s)`);
  if (dedupedRuleset.enumMappings.length) summary.push(`${dedupedRuleset.enumMappings.length} enum/tag mapping(s)`);
  if (dedupedRuleset.existsRules.length) summary.push(`${dedupedRuleset.existsRules.length} availability EXISTS rule(s)`);

  return {
    domainContext: cleanedContext,
    ruleset: dedupedRuleset,
    summary
  };
}

/**
 * Inspects a DataSource's synced SchemaModels/Fields (and optional live MySQL enum metadata)
 * to auto-suggest a DataSourceRuleset in one click.
 */
export async function suggestRulesetFromSchema(dataSourceId: string): Promise<{
  ruleset: DataSourceRuleset;
  suggestedDomainContext: string;
  notes: string[];
}> {
  const ds = await prisma.dataSource.findUnique({
    where: { id: dataSourceId },
    include: {
      models: {
        include: { fields: true },
        orderBy: { name: 'asc' }
      },
      relations: true
    }
  });
  if (!ds) throw new Error('Data source not found.');

  const activeFilters: ActiveFilterRule[] = [];
  const canonicalColumns: CanonicalColumnRule[] = [];
  const hiddenColumns: HiddenColumnRule[] = [];
  const requiredGroupBy: RequiredGroupByRule[] = [];
  const enumMappings: EnumMappingRule[] = [];
  const notes: string[] = [];

  const models = ds.models;
  const modelSet = new Set(models.map(m => m.name));
  const relations = ds.relations;

  // Check if a product/catalog table is referenced by order_items / orders
  const historicalReferrersByTable = new Map<string, string[]>();
  for (const rel of relations) {
    if (/order|invoice|payment|enrollment/i.test(rel.fromTable)) {
      const list = historicalReferrersByTable.get(rel.toTable) ?? [];
      list.push(rel.fromTable);
      historicalReferrersByTable.set(rel.toTable, list);
    }
  }

  // Try to read enum column values for status columns (best-effort)
  const enumValuesByKey = new Map<string, string[]>();
  try {
    const pool = await dbPoolManager.getPool(dataSourceId);
    const [enumRows] = await pool.query<Array<RowDataPacket & { tableName: string; columnName: string; columnType: string }>>(
      `SELECT TABLE_NAME AS tableName, COLUMN_NAME AS columnName, COLUMN_TYPE AS columnType
       FROM INFORMATION_SCHEMA.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND DATA_TYPE = 'enum'`
    );
    for (const r of enumRows) {
      const m = String(r.columnType ?? '').match(/^enum\((.+)\)$/i);
      if (!m) continue;
      const vals = [...m[1].matchAll(/'([^']*)'/g)].map(x => x[1]);
      enumValuesByKey.set(`${r.tableName}.${r.columnName}`, vals);
    }
  } catch {
    // Non-fatal if MySQL metadata cannot be queried (e.g. Prisma-only or unit tests)
  }

  for (const mod of models) {
    if (!mod.isVisible) continue;
    const fieldMap = new Map(mod.fields.map(f => [f.name.toLowerCase(), f]));

    for (const f of mod.fields) {
      const norm = f.name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
      const lt = f.type.toLowerCase();
      const isBoolLike = lt === 'boolean' || lt.startsWith('tinyint') || lt === 'int';

      if (norm === 'is_disabled' && isBoolLike) {
        const exempt = historicalReferrersByTable.get(mod.name);
        activeFilters.push({
          table: mod.name,
          field: f.name,
          operator: 'equals',
          value: 0,
          ...(exempt?.length ? { exemptWhenJoinedFrom: Array.from(new Set(exempt)) } : {}),
          note: 'Exclude disabled records'
        });
      } else if ((norm === 'is_deleted' || norm === 'deleted') && isBoolLike) {
        activeFilters.push({
          table: mod.name,
          field: f.name,
          operator: 'equals',
          value: 0,
          note: 'Exclude soft-deleted records'
        });
      } else if (norm === 'deleted_at' && /^(date|timestamp)/i.test(lt)) {
        activeFilters.push({
          table: mod.name,
          field: f.name,
          operator: 'isNull',
          note: 'Exclude soft-deleted records'
        });
      } else if (norm === 'status') {
        const enumVals = enumValuesByKey.get(`${mod.name}.${f.name}`) ?? [];
        if (enumVals.includes('ACTIVE')) {
          activeFilters.push({
            table: mod.name,
            field: f.name,
            operator: 'equals',
            value: 'ACTIVE',
            note: 'Only ACTIVE status rows'
          });
        }
      }

      if (isSensitiveField(f.name, f.type) || /^(?:otp|salt|pin|hash|cost_price|margin)$/i.test(norm)) {
        hiddenColumns.push({
          table: mod.name,
          field: f.name,
          reason: 'Sensitive / internal column'
        });
      }
    }

    // Detect final_price vs price
    const finalPrice = fieldMap.get('final_price');
    const internalPrice = fieldMap.get('price');
    if (finalPrice && internalPrice) {
      canonicalColumns.push({
        table: mod.name,
        field: finalPrice.name,
        preferredOver: internalPrice.name,
        role: 'price',
        note: 'Use tax-inclusive final_price instead of pre-tax price'
      });
      hiddenColumns.push({
        table: mod.name,
        field: internalPrice.name,
        reason: `Internal price; use ${finalPrice.name}`
      });
    }

    // Detect user_type audience grain alongside final_price
    const userType = fieldMap.get('user_type');
    if (userType && finalPrice) {
      requiredGroupBy.push({
        table: mod.name,
        field: userType.name,
        whenMetricField: finalPrice.name,
        note: 'Do not blend prices across audience user_type'
      });
    }

    // Detect mode alongside duration/level
    const modeField = fieldMap.get('mode');
    if (modeField && (fieldMap.has('duration') || fieldMap.has('level'))) {
      requiredGroupBy.push({
        table: mod.name,
        field: modeField.name,
        note: 'Delivery mode varies per variation'
      });
    }
  }

  // Detect order_items.course_name vs frontend_products.name
  if (modelSet.has('order_items') && modelSet.has('frontend_products')) {
    const oi = models.find(m => m.name === 'order_items');
    const fp = models.find(m => m.name === 'frontend_products');
    const oiName = oi?.fields.find(f => f.name === 'course_name');
    const fpName = fp?.fields.find(f => f.name === 'name');
    if (oiName && fpName) {
      canonicalColumns.push({
        table: 'frontend_products',
        field: 'name',
        preferredOver: 'order_items.course_name',
        role: 'name',
        note: 'Use canonical product name from frontend_products'
      });
      hiddenColumns.push({
        table: 'order_items',
        field: 'course_name',
        reason: 'Use frontend_products.name instead'
      });
    }
  }

  const ruleset: DataSourceRuleset = {
    activeFilters: dedupeActiveFilters(activeFilters),
    canonicalColumns: dedupeByKey(canonicalColumns, c => `${c.table}.${c.field}:${c.preferredOver ?? ''}`),
    hiddenColumns: dedupeByKey(hiddenColumns, h => `${h.table}.${h.field}`),
    requiredGroupBy: dedupeByKey(requiredGroupBy, g => `${g.table}.${g.field}:${g.whenMetricField ?? ''}`),
    enumMappings,
    existsRules: []
  };

  // Suggest cross-table EXISTS availability rule if frontend_products <-> product_variations relation exists
  const fpVarRel = relations.find(
    r => r.fromTable === 'product_variations' && r.toTable === 'frontend_products'
  );
  if (fpVarRel) {
    const pvModel = models.find(m => m.name === 'product_variations');
    const pvConds: ExistsRule['conditions'] = [];
    const pvStatus = pvModel?.fields.find(f => f.name === 'status');
    const pvDeleted = pvModel?.fields.find(f => f.name === 'is_deleted');
    const enumVals = pvStatus ? (enumValuesByKey.get(`product_variations.${pvStatus.name}`) ?? []) : [];
    if (pvStatus && enumVals.includes('ACTIVE')) {
      pvConds.push({ field: pvStatus.name, operator: 'equals', value: 'ACTIVE' });
    }
    if (pvDeleted) {
      pvConds.push({ field: pvDeleted.name, operator: 'equals', value: 0 });
    }
    if (pvConds.length > 0) {
      const exempt = historicalReferrersByTable.get('frontend_products');
      ruleset.existsRules.push({
        table: fpVarRel.toTable,
        targetTable: fpVarRel.fromTable,
        fromColumn: fpVarRel.toColumn,
        toColumn: fpVarRel.fromColumn,
        conditions: pvConds,
        ...(exempt?.length ? { exemptWhenJoinedFrom: Array.from(new Set(exempt)) } : {}),
        note: 'Require >=1 active, non-deleted variation'
      });
    }
  }

  const contextLines: string[] = [];
  if (ruleset.activeFilters.length) {
    contextLines.push('ACTIVE RECORD FILTERS:');
    for (const r of ruleset.activeFilters) {
      const cond = r.operator === 'isNull' ? 'IS NULL' : r.operator === 'isNotNull' ? 'IS NOT NULL' : `= ${JSON.stringify(r.value)}`;
      const ex = r.exemptWhenJoinedFrom?.length ? ` (skip when joined from ${r.exemptWhenJoinedFrom.join(', ')})` : '';
      contextLines.push(`- ${r.table}.${r.field} ${cond}${ex}`);
    }
  }
  if (ruleset.canonicalColumns.length) {
    contextLines.push('\nCANONICAL COLUMNS:');
    for (const c of ruleset.canonicalColumns) {
      contextLines.push(`- Always use ${c.table}.${c.field}${c.preferredOver ? ` instead of ${c.preferredOver}` : ''}${c.note ? ` (${c.note})` : ''}`);
    }
  }
  if (ruleset.requiredGroupBy.length) {
    contextLines.push('\nREQUIRED GRAIN SLICES:');
    for (const g of ruleset.requiredGroupBy) {
      contextLines.push(`- Always include ${g.table}.${g.field}${g.whenMetricField ? ` when selecting ${g.whenMetricField}` : ''}${g.note ? ` — ${g.note}` : ''}`);
    }
  }

  notes.push(`Detected ${ruleset.activeFilters.length} active-record filters, ${ruleset.canonicalColumns.length} canonical columns, and ${ruleset.hiddenColumns.length} sensitive/internal columns.`);

  return {
    ruleset,
    suggestedDomainContext: contextLines.join('\n'),
    notes
  };
}

export interface ResolvedRulesetQueryFilters {
  whereFilters: ActiveFilterRule[];
  leftJoinOnFilters: Map<string, ActiveFilterRule[]>;
}

/**
 * Resolves which activeFilters apply to WHERE vs LEFT JOIN ... ON for a query,
 * avoiding duplicate filters and honoring exemptWhenJoinedFrom.
 */
export function resolveRulesetForQuery(
  ruleset: DataSourceRuleset | null | undefined,
  baseTable: string,
  joins: Array<{ type?: string; fromTable?: string; relatedTable: string }>,
  validFieldKeys: Set<string>,
  existingFilters: Array<{ table: string; field: string }> = []
): ResolvedRulesetQueryFilters {
  const whereFilters: ActiveFilterRule[] = [];
  const leftJoinOnFilters = new Map<string, ActiveFilterRule[]>();

  if (!ruleset?.activeFilters?.length) {
    return { whereFilters, leftJoinOnFilters };
  }

  const joinTypeByTable = new Map<string, 'LEFT' | 'INNER'>();
  const involvedTables = new Set<string>([baseTable]);
  for (const j of joins) {
    involvedTables.add(j.relatedTable);
    joinTypeByTable.set(j.relatedTable, j.type === 'INNER' ? 'INNER' : 'LEFT');
  }

  const existingSet = new Set(existingFilters.map(f => `${f.table}.${f.field}`));

  for (const rule of ruleset.activeFilters) {
    if (!involvedTables.has(rule.table)) continue;
    const key = `${rule.table}.${rule.field}`;
    if (!validFieldKeys.has(key)) continue;
    if (existingSet.has(key)) continue;

    if (rule.exemptWhenJoinedFrom?.length) {
      const exemptSet = new Set(rule.exemptWhenJoinedFrom);
      const isExempt = rule.table !== baseTable && (
        exemptSet.has(baseTable) ||
        joins.some(j => j.relatedTable === rule.table && exemptSet.has(j.fromTable || baseTable))
      );
      if (isExempt) continue;
    }

    if (rule.table === baseTable || joinTypeByTable.get(rule.table) === 'INNER') {
      whereFilters.push(rule);
    } else {
      // LEFT JOINed tables MUST receive active-record filters inside the ON clause
      // so rows without child matches are never dropped.
      const list = leftJoinOnFilters.get(rule.table) ?? [];
      list.push(rule);
      leftJoinOnFilters.set(rule.table, list);
    }
  }

  return { whereFilters, leftJoinOnFilters };
}

/**
 * Builds a single SQL predicate for an ActiveFilterRule (used for LEFT JOIN ... ON).
 */
export function buildRuleSqlCondition(rule: ActiveFilterRule): { sql: string; params: unknown[] } | null {
  const col = `\`${rule.table}\`.\`${rule.field}\``;
  switch (rule.operator) {
    case 'isNull':
      return { sql: `${col} IS NULL`, params: [] };
    case 'isNotNull':
      return { sql: `${col} IS NOT NULL`, params: [] };
    case 'equals':
      return rule.value === null || rule.value === undefined
        ? { sql: `${col} IS NULL`, params: [] }
        : { sql: `${col} = ?`, params: [rule.value] };
    case 'notEquals':
      return rule.value === null || rule.value === undefined
        ? { sql: `${col} IS NOT NULL`, params: [] }
        : { sql: `${col} <> ?`, params: [rule.value] };
    case 'in': {
      const vals = Array.isArray(rule.value) ? rule.value : rule.value !== undefined ? [rule.value] : [];
      if (!vals.length) return null;
      return { sql: `${col} IN (${vals.map(() => '?').join(', ')})`, params: vals };
    }
    default:
      return null;
  }
}

export interface ResolvedExistsClause {
  rule: ExistsRule;
  sql: string;
  params: unknown[];
}

/**
 * Builds parameterized cross-table EXISTS availability clauses for a query,
 * respecting exemptWhenJoinedFrom and avoiding redundant checks when targetTable is already INNER JOINed.
 */
export function resolveExistsRulesForQuery(
  ruleset: DataSourceRuleset | null | undefined,
  baseTable: string,
  joins: Array<{ type?: string; fromTable?: string; relatedTable: string }>,
  validFieldKeys: Set<string>
): {
  whereExists: ResolvedExistsClause[];
  leftJoinExists: Map<string, ResolvedExistsClause[]>;
} {
  const whereExists: ResolvedExistsClause[] = [];
  const leftJoinExists = new Map<string, ResolvedExistsClause[]>();
  if (!ruleset?.existsRules?.length) return { whereExists, leftJoinExists };

  const joinTypeByTable = new Map<string, 'LEFT' | 'INNER'>();
  const involvedTables = new Set<string>([baseTable]);
  for (const j of joins) {
    involvedTables.add(j.relatedTable);
    joinTypeByTable.set(j.relatedTable, j.type === 'INNER' ? 'INNER' : 'LEFT');
  }

  for (const rule of ruleset.existsRules) {
    if (!involvedTables.has(rule.table)) continue;
    // Skip if targetTable is already INNER JOINed (activeFilters on targetTable will already apply)
    if (joinTypeByTable.get(rule.targetTable) === 'INNER') continue;
    if (
      !validFieldKeys.has(`${rule.table}.${rule.fromColumn}`) ||
      !validFieldKeys.has(`${rule.targetTable}.${rule.toColumn}`)
    ) {
      continue;
    }

    if (rule.exemptWhenJoinedFrom?.length) {
      const exemptSet = new Set(rule.exemptWhenJoinedFrom);
      const isExempt = rule.table !== baseTable && (
        exemptSet.has(baseTable) ||
        joins.some(j => j.relatedTable === rule.table && exemptSet.has(j.fromTable || baseTable))
      );
      if (isExempt) continue;
    }

    const condParts: string[] = [
      `\`${rule.targetTable}\`.\`${rule.toColumn}\` = \`${rule.table}\`.\`${rule.fromColumn}\``
    ];
    const condParams: unknown[] = [];
    let valid = true;
    for (const c of rule.conditions) {
      if (!validFieldKeys.has(`${rule.targetTable}.${c.field}`)) {
        valid = false;
        break;
      }
      const built = buildRuleSqlCondition({ table: rule.targetTable, field: c.field, operator: c.operator, value: c.value });
      if (!built) {
        valid = false;
        break;
      }
      condParts.push(built.sql);
      condParams.push(...built.params);
    }
    if (!valid || condParts.length < 2) continue;

    const sql = `EXISTS (SELECT 1 FROM \`${rule.targetTable}\` WHERE ${condParts.join(' AND ')})`;
    const item: ResolvedExistsClause = { rule, sql, params: condParams };
    if (rule.table === baseTable || joinTypeByTable.get(rule.table) === 'INNER') {
      whereExists.push(item);
    } else {
      const list = leftJoinExists.get(rule.table) ?? [];
      list.push(item);
      leftJoinExists.set(rule.table, list);
    }
  }

  return { whereExists, leftJoinExists };
}

/**
 * Enforces requiredGroupBy grain rules at runtime when aggregating metrics on constrained tables.
 */
export function validateRequiredGroupBy(
  ruleset: DataSourceRuleset | null | undefined,
  dimensions: Array<{ table: string; field: string; timeGrain?: string }>,
  metrics: Array<{ table: string; field: string; function?: string; expression?: { rightField: string } }>,
  filters: Array<{ table: string; field: string; operator: string; value?: unknown }>
) {
  if (!ruleset?.requiredGroupBy?.length) return;
  const aggMetrics = metrics.filter(m => m.function && m.function.toUpperCase() !== 'NONE');
  if (!aggMetrics.length) return;

  for (const rule of ruleset.requiredGroupBy) {
    const triggered = aggMetrics.some(m => {
      if (m.table !== rule.table) return false;
      if (!rule.whenMetricField) return true;
      return m.field === rule.whenMetricField || m.expression?.rightField === rule.whenMetricField;
    });
    if (!triggered) continue;

    const isGrouped = dimensions.some(
      d => d.table === rule.table && d.field === rule.field && (!d.timeGrain || d.timeGrain === 'none')
    );
    const isPinned = filters.some(
      f => f.table === rule.table && f.field === rule.field && f.operator === 'equals' && f.value !== null && f.value !== undefined && String(f.value) !== ''
    );

    if (!isGrouped && !isPinned) {
      throw new RulesetGrainError(
        `Include '${rule.table}.${rule.field}' as a dimension or equals filter when aggregating ${rule.whenMetricField ? `'${rule.whenMetricField}'` : `metrics on '${rule.table}'`}${rule.note ? ` (${rule.note})` : ''}.`
      );
    }
  }
}

/**
 * Formats domainContext + structured ruleset into sanitized prompt text for LLMs.
 */
export function formatRulesetForPrompt(
  domainContext?: string | null,
  ruleset?: DataSourceRuleset | null
): string | null {
  const sections: string[] = [];
  if (ruleset) {
    if (ruleset.activeFilters.length) {
      sections.push(
        'ACTIVE FILTERS: ' +
        ruleset.activeFilters
          .slice(0, 25)
          .map(r => {
            const cond = r.operator === 'isNull' ? 'IS NULL' : r.operator === 'isNotNull' ? 'IS NOT NULL' : `${r.operator} ${JSON.stringify(r.value)}`;
            const ex = r.exemptWhenJoinedFrom?.length ? ` [skip when joined from ${r.exemptWhenJoinedFrom.join('/')}]` : '';
            return `${r.table}.${r.field} ${cond}${ex}`;
          })
          .join('; ')
      );
    }
    if (ruleset.existsRules?.length) {
      sections.push(
        'AVAILABILITY EXISTS RULES: ' +
        ruleset.existsRules
          .slice(0, 10)
          .map(ex => `${ex.table} requires ${ex.targetTable} (${ex.conditions.map(c => `${c.field} ${c.operator} ${c.value ?? ''}`).join(' AND ')})`)
          .join('; ')
      );
    }
    if (ruleset.canonicalColumns.length) {
      sections.push(
        'CANONICAL COLUMNS: ' +
        ruleset.canonicalColumns
          .slice(0, 15)
          .map(c => `use ${c.table}.${c.field}${c.preferredOver ? ` (never ${c.preferredOver})` : ''}`)
          .join('; ')
      );
    }
    if (ruleset.requiredGroupBy.length) {
      sections.push(
        'REQUIRED GRAIN SLICES: ' +
        ruleset.requiredGroupBy
          .slice(0, 15)
          .map(g => `include ${g.table}.${g.field}${g.whenMetricField ? ` with ${g.whenMetricField}` : ''}`)
          .join('; ')
      );
    }
    if (ruleset.enumMappings.length) {
      sections.push(
        'EXACT TAG/ENUM MAPPINGS: ' +
        ruleset.enumMappings
          .slice(0, 25)
          .map(e => `"${e.alias}" => ${e.table}.${e.field} = '${e.exactValue}'`)
          .join('; ')
      );
    }
  }
  if (domainContext?.trim()) {
    sections.push(sanitizeUntrustedPromptValue(domainContext, 4500));
  }
  if (!sections.length) return null;
  return sanitizeUntrustedPromptValue(sections.join('\n'), 6000);
}

/**
 * Shared extended soft-delete/active-record detector used by deterministic generators and profilers.
 */
export function detectExtendedActiveFilter(model: RulesetModelInput): {
  field: RulesetModelInput['fields'][number];
  operator: 'equals' | 'isNull';
  value?: boolean | number | string;
} | null {
  for (const f of model.fields) {
    if (f.isVisible === false) continue;
    const norm = f.name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
    const lt = f.type.toLowerCase();
    const isBoolLike = lt === 'boolean' || lt.startsWith('tinyint') || lt === 'int';
    if (/^(date|timestamp)/i.test(lt) && norm === 'deleted_at') {
      return { field: f, operator: 'isNull' };
    }
    if (isBoolLike && (norm === 'is_deleted' || norm === 'deleted' || norm === 'is_disabled')) {
      return { field: f, operator: 'equals', value: lt === 'boolean' || lt === 'tinyint' ? false : 0 };
    }
  }
  return null;
}
