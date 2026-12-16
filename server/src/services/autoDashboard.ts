import prisma from '../lib/prisma.js';
import { createHash } from 'node:crypto';
import type { RowDataPacket } from 'mysql2';
import { escapeId } from 'mysql2/promise';
import { createAuditLog } from './audit.js';
import { executeWidgetQuery, type WidgetFilter, type WidgetQueryConfig, type WidgetJoin } from './biQuery.js';
import { isCurrencyField, resolveIsoCurrency } from './currencyScope.js';
import { dbPoolManager } from './query.js';
import { getMeasureRevision } from './semanticMeasures.js';
import { readSavedWidgetConfig } from './savedWidgets.js';

interface FieldNode {
  id: string;
  name: string;
  displayName: string;
  type: string;
  isPrimaryKey: boolean;
  isUnique: boolean;
  isVisible: boolean;
  semanticRole: string;
  displayFormat: string;
}

interface ModelNode {
  id: string;
  name: string;
  displayName: string;
  isVisible: boolean;
  fields: FieldNode[];
}

interface RelationEdge {
  fromTable: string;
  fromColumn: string;
  toTable: string;
  toColumn: string;
}

interface ResolvedDimension {
  table: string;
  field: string;
  label: string;
  joins: WidgetJoin[];
  score: number;
}

const FACT_TABLE_KEYWORDS = [
  'booking',
  'reservation',
  'order',
  'payment',
  'invoice',
  'transaction',
  'enrollment',
  'enrolment',
  'subscription',
  'ticket',
  'deal',
  'appointment',
  'visit',
  'stay',
  'sale',
  'item',
  'attendance',
  'submission'
];

const SECONDARY_NOISE_PATTERNS = [
  '_history',
  '_log',
  '_logs',
  '_audit',
  '_settings',
  '_config',
  '_lock',
  '_locks',
  '_token',
  '_tokens',
  '_policy',
  '_policies',
  '_amenities',
  '_gallery',
  '_galleries',
  '_mapping',
  '_mappings',
  '_event',
  '_events',
  '_backup',
  '_bak',
  '_tmp',
  '_old',
  '_meta'
];

const EXACT_INT_SQL_TYPES = new Set(['tinyint', 'smallint', 'mediumint', 'int', 'integer', 'bigint']);

function sqlBaseType(type: string): string {
  return type.toLowerCase().replace(/\(.*$/, '').trim();
}

function areAutoJoinTypesCompatible(fromType: string, toType: string): boolean {
  const a = sqlBaseType(fromType);
  const b = sqlBaseType(toType);
  if (a === b) return true;
  return EXACT_INT_SQL_TYPES.has(a) && EXACT_INT_SQL_TYPES.has(b);
}

const PREFERRED_DATE_NAMES = [
  'createdat',
  'created_at',
  'bookingdate',
  'booking_date',
  'orderdate',
  'order_date',
  'enrolledat',
  'enrolled_at',
  'checkin',
  'check_in',
  'paymentdate',
  'payment_date',
  'issuedat',
  'issued_at',
  'date',
  'timestamp'
];

function isSecondaryNoiseTable(tableName: string): boolean {
  const ln = tableName.toLowerCase();
  if (SECONDARY_NOISE_PATTERNS.some(pat => ln.includes(pat))) return true;
  return (
    /(?:auditlog|auditlogs|outbox|changelog|verificationrequest|resettoken|refreshtoken|accesstoken|batchmapping|mappings?|migrations?)$/i.test(ln) ||
    /(?:^|_)(?:audit|logs?|history|queue|outbox|sessions?|tokens?|mappings?|backup|bak|tmp|temp|old|legacy|archive|staging)(?:_|$)/i.test(ln)
  );
}

function isBooleanField(f: FieldNode): boolean {
  const lt = f.type.toLowerCase();
  const ln = f.name.toLowerCase();
  return lt === 'boolean' || lt === 'tinyint' || ln.startsWith('is_') || ln.startsWith('has_') || /^is[A-Z]/.test(f.name);
}

function pickSoftDeleteField(model: ModelNode): FieldNode | null {
  return (
    model.fields.find(f => {
      const norm = f.name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
      return (
        (f.semanticRole === 'date' && norm === 'deleted_at') ||
        (isBooleanField(f) && (norm === 'is_deleted' || norm === 'deleted' || norm === 'is_disabled'))
      );
    }) || null
  );
}

function softDeleteFilters(model: ModelNode): WidgetFilter[] {
  const field = pickSoftDeleteField(model);
  if (!field) return [];
  if (isBooleanField(field)) {
    return [{ table: model.name, field: field.name, operator: 'equals', value: false }];
  }
  return [{ table: model.name, field: field.name, operator: 'isNull' }];
}

function pickPrimaryKey(model: ModelNode): FieldNode {
  return model.fields.find(f => f.isPrimaryKey) || model.fields.find(f => f.name.toLowerCase() === 'id') || model.fields[0];
}

function pickBestDateField(model: ModelNode): FieldNode | null {
  const dateFields = model.fields.filter(f => f.semanticRole === 'date');
  if (dateFields.length === 0) return null;

  const nonAuditDates = dateFields.filter(
    f => ![
      'updatedat', 'updated_at', 'deletedat', 'deleted_at',
      'archivedat', 'archived_at', 'readat', 'read_at',
      'processedat', 'processed_at', 'expiresat', 'expires_at'
    ].includes(f.name.toLowerCase())
  );
  const pool = nonAuditDates.length > 0 ? nonAuditDates : dateFields;

  for (const pref of PREFERRED_DATE_NAMES) {
    const found = pool.find(f => f.name.toLowerCase() === pref || f.name.toLowerCase().includes(pref));
    if (found) return found;
  }
  return pool[0];
}

function pickRankedMetrics(model: ModelNode): FieldNode[] {
  const nonSumNames = new Set([
    'order', 'sequence', 'seq', 'index', 'position', 'floor', 'port',
    'year', 'zip', 'postal', 'code', 'version', 'revision', 'attempt', 'attempts', 'step', 'steps'
  ]);
  const metrics = model.fields.filter(f => {
    if (f.semanticRole !== 'metric' || isBooleanField(f)) return false;
    const compact = f.name.toLowerCase().replace(/_/g, '');
    if (/^(?:unitprice|unitcost|priceperunit|costperunit)$/.test(compact)) return false;
    const tokens = f.name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().split('_').filter(Boolean);
    return !tokens.some(token => nonSumNames.has(token));
  });
  return [...metrics].sort((a, b) => {
    const score = (f: FieldNode) => {
      const ln = f.name.toLowerCase();
      let s = 0;
      if (f.displayFormat === 'currency') s += 10;
      if (['finalamount', 'final_amount', 'grandtotal', 'grand_total', 'totalamount', 'total_amount', 'netamount', 'paidamount', 'paid_amount', 'paidordertotal', 'paid_order_total', 'grossamount', 'gross_amount', 'principal_amount', 'principalamount', 'product_price', 'productprice', 'line_total', 'linetotal', 'revenue', 'totalminor'].some(k => ln.includes(k))) {
        s += 10;
      } else if (['amount', 'price', 'fee', 'income', 'fare', 'balance'].some(k => ln.includes(k))) {
        s += 6;
      } else if (ln.includes('subtotal')) {
        s += 4;
      }
      if (['discount', 'tax', 'refund', 'gst', 'cgst', 'sgst', 'igst', 'vat', 'tds', 'cess', 'roundoff', 'round_off', 'surcharge'].some(k => ln.includes(k))) s -= 6;
      if (['qty', 'quantity', 'nights', 'days', 'duration', 'score', 'count'].some(k => ln.includes(k))) s += 3;
      return s;
    };
    return score(b) - score(a);
  });
}

interface ColumnHealthStat {
  nonNullCount: number;
  distinctCount: number;
  totalRows: number;
}

type ColumnHealthMap = Map<string, ColumnHealthStat>;

function isPopulatedLabel(modelName: string, fieldName: string, health?: ColumnHealthMap): boolean {
  const stat = health?.get(`${modelName}.${fieldName}`);
  if (!stat || stat.totalRows === 0) return true;
  return stat.nonNullCount / stat.totalRows >= 0.25 && stat.distinctCount >= 2;
}

function pickHumanLabelField(model: ModelNode, health?: ColumnHealthMap): FieldNode | null {
  const candidates = model.fields.filter(
    f =>
      !f.isPrimaryKey &&
      f.semanticRole !== 'id' &&
      f.semanticRole !== 'date' &&
      f.semanticRole !== 'text' &&
      !isBooleanField(f) &&
      !/(?:key|token|hash|secret|slug|uuid|guid)$/i.test(f.name)
  );
  const priority = ['name', 'billing_name', 'fullname', 'full_name', 'title', 'email', 'billing_email', 'category', 'type', 'unitnumber', 'label', 'code'];
  const ordered: FieldNode[] = [];
  for (const p of priority) {
    for (const f of candidates) {
      if ((f.name.toLowerCase() === p || f.name.toLowerCase().includes(p)) && !ordered.includes(f)) {
        ordered.push(f);
      }
    }
  }
  for (const f of candidates) {
    if (['varchar', 'char', 'string'].some(t => f.type.toLowerCase().includes(t)) && !ordered.includes(f)) {
      ordered.push(f);
    }
  }
  return ordered.find(f => isPopulatedLabel(model.name, f.name, health)) || ordered[0] || null;
}

const DOMAIN_CONFIG: Record<
  string,
  {
    overviewTitle: string;
    factBoost: string[];
    preferredEntities: string[];
  }
> = {
  hotel: {
    overviewTitle: 'Hospitality Overview',
    factBoost: ['booking', 'booking_items', 'reservation', 'payment', 'billing_documents'],
    preferredEntities: ['properties', 'rooms', 'room_products', 'guests', 'users']
  },
  edtech: {
    overviewTitle: 'Learning & Enrollment Overview',
    factBoost: ['enrollment', 'enrolment', 'certificate', 'batch', 'submission', 'payment'],
    preferredEntities: ['courses', 'batches', 'students', 'users']
  },
  credentials: {
    overviewTitle: 'Certificates & Issuance Overview',
    factBoost: ['certificate', 'batch', 'issuance', 'credential'],
    preferredEntities: ['template', 'templates', 'organization', 'organizations', 'user', 'users']
  },
  ecommerce: {
    overviewTitle: 'Store Sales Overview',
    factBoost: ['order', 'order_items', 'payment', 'invoice'],
    preferredEntities: ['products', 'categories', 'customers', 'users']
  },
  general: {
    overviewTitle: 'Executive Overview',
    factBoost: [],
    preferredEntities: ['users', 'customers', 'products', 'categories']
  }
};

function inferDomain(domainHint: string | null | undefined, models: ModelNode[]): string {
  const hint = (domainHint || 'auto').toLowerCase();
  if (hint !== 'auto' && DOMAIN_CONFIG[hint]) return hint;

  const names = models.map(m => m.name.toLowerCase());
  const hasAny = (kws: string[]) => names.some(n => kws.some(k => n.includes(k)));

  if (hasAny(['room', 'tariff', 'checkin', 'check_in', 'property', 'properties', 'guest'])) return 'hotel';
  if (hasAny(['certificate', 'credential']) && hasAny(['template', 'issuance', 'pdf'])) return 'credentials';
  if (hasAny(['course', 'enrollment', 'enrolment', 'lesson', 'lms'])) return 'edtech';
  if (hasAny(['order', 'cart', 'sku', 'inventory', 'shipping'])) return 'ecommerce';
  return 'general';
}

function scoreFactTable(model: ModelNode, relations: RelationEdge[], domain: string, liveRowCounts?: Map<string, number>): number {
  const ln = model.name.toLowerCase();
  let score = 0;

  const dateField = pickBestDateField(model);
  if (dateField) score += 4;

  const metrics = pickRankedMetrics(model);
  const currencyCount = metrics.filter(m => m.displayFormat === 'currency').length;
  score += Math.min(metrics.length, 3) * 3 + Math.min(currencyCount, 2) * 5;

  const outgoingCount = relations.filter(r => r.fromTable === model.name).length;
  score += Math.min(outgoingCount, 4) * 2;

  if (FACT_TABLE_KEYWORDS.some(kw => ln.includes(kw))) score += 5;
  const domainBoost = DOMAIN_CONFIG[domain]?.factBoost || [];
  if (domainBoost.some(kw => ln.includes(kw))) score += 6;

  if (isSecondaryNoiseTable(model.name)) score -= 25;
  if (/^(?:emi_|cart_|temp_|test_)/.test(ln)) score -= 4;

  const rowCount = liveRowCounts?.get(model.name);
  if (rowCount === 0) score -= 8;
  else if (typeof rowCount === 'number' && rowCount > 0) {
    score += Math.min(8, Math.round(Math.log10(rowCount + 1) * 2));
  }

  return score;
}

/**
 * Finds the best categorical dimensions for a table, including 1-hop & 2-hop
 * relation-resolved entity labels (so FKs like propertyId show Property Name instead of UUIDs).
 */
function resolveDimensions(
  baseModel: ModelNode,
  modelsByName: Map<string, ModelNode>,
  relations: RelationEdge[],
  health?: ColumnHealthMap
): ResolvedDimension[] {
  const results: ResolvedDimension[] = [];
  const seen = new Set<string>();

  const isUsefulCategorical = (tableName: string, fieldName: string): boolean => {
    const stat = health?.get(`${tableName}.${fieldName}`);
    if (!stat || stat.totalRows === 0) return true;
    return stat.distinctCount >= 2 && stat.nonNullCount > 0;
  };

  // 1. Direct categorical dimensions on baseModel
  const directDims = baseModel.fields.filter(
    f =>
      !f.isPrimaryKey &&
      f.semanticRole === 'dimension' &&
      !isBooleanField(f) &&
      !['email', 'phone', 'mobile', 'slug', 'sku'].some(kw => f.name.toLowerCase().includes(kw)) &&
      !/(?:key|token|hash|secret|path|url|meta|receipt|invoice_number|transaction_no|gst_number|utr_number)$/i.test(f.name) &&
      isUsefulCategorical(baseModel.name, f.name)
  );

  for (const f of directDims) {
    const ln = f.name.toLowerCase();
    let score = 4;
    if (['status', 'type', 'category', 'productname', 'channel', 'source', 'method', 'tier', 'grade', 'mode', 'plan'].some(kw => ln.includes(kw))) {
      score += 5;
    }
    if (['city', 'country', 'state', 'region'].some(kw => ln.includes(kw))) {
      score += 3;
    }
    const key = `${baseModel.name}.${f.name}`;
    if (!seen.has(key)) {
      seen.add(key);
      results.push({
        table: baseModel.name,
        field: f.name,
        label: f.displayName,
        joins: [],
        score
      });
    }
  }

  const canSafelyJoin = (fromModel: ModelNode, fromColName: string, toModel: ModelNode, toColName: string): boolean => {
    const fc = fromModel.fields.find(f => f.name === fromColName);
    const tc = toModel.fields.find(f => f.name === toColName);
    if (!fc || !tc) return false;
    return (tc.isPrimaryKey || tc.isUnique) && areAutoJoinTypesCompatible(fc.type, tc.type);
  };

  // 2. 1-hop joined dimensions from outgoing relations
  const hop1Rels = relations.filter(r => r.fromTable === baseModel.name);
  for (const rel1 of hop1Rels) {
    const target1 = modelsByName.get(rel1.toTable);
    if (!target1 || isSecondaryNoiseTable(target1.name)) continue;
    if (!canSafelyJoin(baseModel, rel1.fromColumn, target1, rel1.toColumn)) continue;

    const label1 = pickHumanLabelField(target1, health);
    if (label1) {
      const key = `${target1.name}.${label1.name}`;
      if (!seen.has(key)) {
        seen.add(key);
        const isEntityName = ['name', 'title', 'fullname', 'full_name'].some(kw =>
          label1.name.toLowerCase().includes(kw)
        );
        results.push({
          table: target1.name,
          field: label1.name,
          label: `${target1.displayName}`,
          joins: [
            {
              type: 'LEFT',
              fromTable: baseModel.name,
              fromColumn: rel1.fromColumn,
              relatedTable: target1.name,
              toColumn: rel1.toColumn
            }
          ],
          score: isEntityName ? 10 : 7
        });
      }
    }

    // 3. 2-hop joined dimensions (e.g. booking_items -> bookings -> properties)
    const hop2Rels = relations.filter(r => r.fromTable === target1.name && r.toTable !== baseModel.name);
    for (const rel2 of hop2Rels) {
      const target2 = modelsByName.get(rel2.toTable);
      if (!target2 || isSecondaryNoiseTable(target2.name)) continue;
      if (!canSafelyJoin(target1, rel2.fromColumn, target2, rel2.toColumn)) continue;
      const label2 = pickHumanLabelField(target2, health);
      if (!label2) continue;

      const key = `${target2.name}.${label2.name}`;
      if (!seen.has(key)) {
        seen.add(key);
        const isEntityName2 = ['name', 'title', 'fullname', 'full_name'].some(kw =>
          label2.name.toLowerCase().includes(kw)
        );
        results.push({
          table: target2.name,
          field: label2.name,
          label: target2.displayName,
          joins: [
            {
              type: 'LEFT',
              fromTable: baseModel.name,
              fromColumn: rel1.fromColumn,
              relatedTable: target1.name,
              toColumn: rel1.toColumn
            },
            {
              type: 'LEFT',
              fromTable: target1.name,
              fromColumn: rel2.fromColumn,
              relatedTable: target2.name,
              toColumn: rel2.toColumn
            }
          ],
          score: isEntityName2 ? 9 : 7
        });
      }
    }
  }

  return results.sort((a, b) => b.score - a.score);
}

interface GeneratedWidgetInput {
  title: string;
  subtitle: string;
  type: 'kpi' | 'bar' | 'line' | 'area' | 'donut' | 'table';
  layout: { colSpan: number; height: 'sm' | 'md' | 'lg'; order: number };
  queryConfig: WidgetQueryConfig;
  visualConfig: Record<string, unknown>;
}

function buildWidgetsForFactPage(
  factModel: ModelNode,
  modelsByName: Map<string, ModelNode>,
  relations: RelationEdge[],
  lookupEntity: ModelNode | null,
  currencySymbol = '$',
  columnHealth?: ColumnHealthMap
): {
  slicers: Array<{ id: string; type: 'dateRange' | 'dropdown'; table: string; field: string; label: string; defaultPreset?: string }>;
  widgets: GeneratedWidgetInput[];
  reasons: string[];
} {
  const pk = pickPrimaryKey(factModel);
  const dateField = pickBestDateField(factModel);
  const softDeleteField = pickSoftDeleteField(factModel);
  const baseFilters = softDeleteFilters(factModel);
  const rankedMetrics = pickRankedMetrics(factModel);
  const primaryMetric = rankedMetrics[0] || null;
  const secondaryMetric = rankedMetrics[1] || null;
  const resolvedDims = resolveDimensions(factModel, modelsByName, relations, columnHealth);
  const reasons: string[] = [];
  const defaultIsoCurrency = resolveIsoCurrency(currencySymbol);
  const hasRowCurrency = factModel.fields.some(f => f.isVisible && isCurrencyField(f.name));
  const autoCurrencyScope = (isMoney: boolean, dimField?: string) =>
    isMoney && defaultIsoCurrency && hasRowCurrency && !(dimField && isCurrencyField(dimField))
      ? { currencyCode: defaultIsoCurrency }
      : {};

  const primaryFormat = primaryMetric?.displayFormat === 'currency' ? 'currency' : 'number';
  const primaryField = primaryMetric?.name.toLowerCase().replace(/_/g, '');
  const sumsRecordedPayments = primaryField === 'paidamount'
    && factModel.fields.some(field => /status/i.test(field.name));
  const primaryLabel = sumsRecordedPayments
    ? 'Recorded Payment Amount'
    : primaryField === 'linetotal' ? 'Line Amount' : primaryMetric?.displayName;

  if (softDeleteField) {
    reasons.push(`Active rows only (${factModel.displayName}.${softDeleteField.name} excludes soft-deleted records)`);
  }
  if (primaryMetric) {
    reasons.push(`Primary metric: ${primaryLabel} (${primaryFormat})`);
  } else {
    reasons.push(`Primary metric: ${factModel.displayName} record count (no currency/numeric summary metric)`);
  }
  if (dateField) {
    reasons.push(`Trend axis: ${dateField.displayName}`);
  }

  // Slicers
  const slicers: Array<{ id: string; type: 'dateRange' | 'dropdown'; table: string; field: string; label: string; defaultPreset?: string }> = [];
  if (dateField) {
    slicers.push({
      id: `sl_date_${factModel.name}`,
      type: 'dateRange',
      table: factModel.name,
      field: dateField.name,
      label: dateField.displayName,
      defaultPreset: 'all'
    });
  }

  const directDropdownDims = resolvedDims.filter(d => d.joins.length === 0).slice(0, 2);
  for (const d of directDropdownDims) {
    slicers.push({
      id: `sl_${d.table}_${d.field}`,
      type: 'dropdown',
      table: d.table,
      field: d.field,
      label: d.label
    });
  }

  const widgets: GeneratedWidgetInput[] = [];
  let order = 0;

  // Row 1: KPI Cards
  widgets.push({
    title: `Total ${factModel.displayName}`,
    subtitle: softDeleteField ? 'Active record count' : 'Record count',
    type: 'kpi',
    layout: { colSpan: 3, height: 'sm', order: order++ },
    queryConfig: {
      baseTable: factModel.name,
      ...(baseFilters.length ? { filters: baseFilters } : {}),
      metrics: [{ key: 'total_count', table: factModel.name, field: pk.name, function: 'COUNT', label: 'Count' }],
      ...(dateField ? { dateField: { table: factModel.name, field: dateField.name } } : {})
    },
    visualConfig: { format: 'number' }
  });

  if (primaryMetric) {
    const label = primaryLabel ?? primaryMetric.displayName;
    const sumTitle = label.toLowerCase().startsWith('total ') ? label : `Total ${label}`;
    widgets.push({
      title: sumTitle,
      subtitle: sumsRecordedPayments ? 'Sum of paid amount across all payment statuses unless filtered' : `${factModel.displayName} sum`,
      type: 'kpi',
      layout: { colSpan: 3, height: 'sm', order: order++ },
      queryConfig: {
        baseTable: factModel.name,
        ...autoCurrencyScope(primaryFormat === 'currency'),
        ...(baseFilters.length ? { filters: baseFilters } : {}),
        metrics: [
          {
            key: 'total_primary',
            table: factModel.name,
            field: primaryMetric.name,
            function: 'SUM',
            label,
            format: primaryFormat
          }
        ],
        ...(dateField ? { dateField: { table: factModel.name, field: dateField.name } } : {})
      },
      visualConfig: { format: primaryFormat, ...(primaryFormat === 'currency' ? { currencySymbol } : {}) }
    });

    widgets.push({
      title: `Avg ${label}`,
      subtitle: `Per ${factModel.displayName} average`,
      type: 'kpi',
      layout: { colSpan: 3, height: 'sm', order: order++ },
      queryConfig: {
        baseTable: factModel.name,
        ...autoCurrencyScope(primaryFormat === 'currency'),
        ...(baseFilters.length ? { filters: baseFilters } : {}),
        metrics: [
          {
            key: 'avg_primary',
            table: factModel.name,
            field: primaryMetric.name,
            function: 'AVG',
            label: `Avg ${label}`,
            format: primaryFormat
          }
        ],
        ...(dateField ? { dateField: { table: factModel.name, field: dateField.name } } : {})
      },
      visualConfig: { format: primaryFormat, ...(primaryFormat === 'currency' ? { currencySymbol } : {}) }
    });
  } else if (secondaryMetric) {
    const secFormat = secondaryMetric.displayFormat === 'currency' ? 'currency' : 'number';
    widgets.push({
      title: `Total ${secondaryMetric.displayName}`,
      subtitle: `${factModel.displayName} sum`,
      type: 'kpi',
      layout: { colSpan: 3, height: 'sm', order: order++ },
      queryConfig: {
        baseTable: factModel.name,
        ...autoCurrencyScope(secFormat === 'currency'),
        ...(baseFilters.length ? { filters: baseFilters } : {}),
        metrics: [{ key: 'total_sec', table: factModel.name, field: secondaryMetric.name, function: 'SUM' }]
      },
      visualConfig: { format: secFormat, ...(secFormat === 'currency' ? { currencySymbol } : {}) }
    });
  }

  // 4th KPI: Entity / Unique FK count or Lookup Table total
  const firstFkRel = relations.find(r => r.fromTable === factModel.name);
  if (firstFkRel) {
    const targetM = modelsByName.get(firstFkRel.toTable);
    widgets.push({
      title: `Active ${targetM?.displayName || firstFkRel.toTable}`,
      subtitle: `Distinct in ${factModel.displayName}`,
      type: 'kpi',
      layout: { colSpan: 3, height: 'sm', order: order++ },
      queryConfig: {
        baseTable: factModel.name,
        ...(baseFilters.length ? { filters: baseFilters } : {}),
        metrics: [
          {
            key: 'unique_entity',
            table: factModel.name,
            field: firstFkRel.fromColumn,
            function: 'COUNT_DISTINCT',
            label: targetM?.displayName || 'Unique'
          }
        ],
        ...(dateField ? { dateField: { table: factModel.name, field: dateField.name } } : {})
      },
      visualConfig: { format: 'number' }
    });
  } else if (lookupEntity) {
    const lpk = pickPrimaryKey(lookupEntity);
    const lookupFilters = softDeleteFilters(lookupEntity);
    widgets.push({
      title: `Total ${lookupEntity.displayName}`,
      subtitle: 'Directory count',
      type: 'kpi',
      layout: { colSpan: 3, height: 'sm', order: order++ },
      queryConfig: {
        baseTable: lookupEntity.name,
        ...(lookupFilters.length ? { filters: lookupFilters } : {}),
        metrics: [{ key: 'entity_count', table: lookupEntity.name, field: lpk.name, function: 'COUNT' }]
      },
      visualConfig: { format: 'number' }
    });
  }

  // Adjust KPI colSpans so row 1 fills 12 columns cleanly
  const kpiCount = widgets.length;
  if (kpiCount > 0 && kpiCount < 4) {
    const span = Math.floor(12 / kpiCount);
    widgets.forEach(w => {
      w.layout.colSpan = span;
    });
  }

  // Row 2: Time-Series Area Chart + Donut Breakdown
  const chartMetric = primaryMetric
    ? {
        key: 'metric_val',
        table: factModel.name,
        field: primaryMetric.name,
        function: 'SUM' as const,
        label: primaryLabel ?? primaryMetric.displayName,
        format: primaryFormat
      }
    : {
        key: 'metric_val',
        table: factModel.name,
        field: pk.name,
        function: 'COUNT' as const,
        label: factModel.displayName,
        format: 'number'
      };

  const donutDim = resolvedDims.find(d => d.joins.length === 0) || resolvedDims[0] || null;
  const barDim = resolvedDims.find(d => d !== donutDim) || resolvedDims[0] || null;

  if (donutDim) {
    reasons.push(`Breakdown dimension: ${donutDim.label}`);
  }

  if (dateField) {
    widgets.push({
      title: `${chartMetric.label} Over Time`,
      subtitle: `Grouped by ${dateField.displayName}`,
      type: 'area',
      layout: { colSpan: donutDim ? 8 : 12, height: 'md', order: order++ },
      queryConfig: {
        baseTable: factModel.name,
        ...autoCurrencyScope(chartMetric.format === 'currency', dateField.name),
        ...(baseFilters.length ? { filters: baseFilters } : {}),
        dimensions: [
          {
            key: 'period',
            table: factModel.name,
            field: dateField.name,
            label: 'Period',
            timeGrain: 'month'
          }
        ],
        metrics: [chartMetric]
      },
      visualConfig: {
        format: chartMetric.format,
        ...(chartMetric.format === 'currency' ? { currencySymbol } : {}),
        allowTimeGrainToggle: true
      }
    });
  }

  if (donutDim) {
    const donutFilters: WidgetFilter[] = [
      ...baseFilters,
      { table: donutDim.table, field: donutDim.field, operator: 'isNotNull' }
    ];
    widgets.push({
      title: `${chartMetric.label} by ${donutDim.label}`,
      subtitle: 'Click a slice to cross-filter',
      type: 'donut',
      layout: { colSpan: dateField ? 4 : 6, height: 'md', order: order++ },
      queryConfig: {
        baseTable: factModel.name,
        ...autoCurrencyScope(chartMetric.format === 'currency', donutDim.field),
        joins: donutDim.joins,
        filters: donutFilters,
        dimensions: [
          {
            key: 'category',
            table: donutDim.table,
            field: donutDim.field,
            label: donutDim.label
          }
        ],
        metrics: [chartMetric],
        limit: 8
      },
      visualConfig: {
        format: chartMetric.format,
        ...(chartMetric.format === 'currency' ? { currencySymbol } : {}),
        showLegend: true
      }
    });
  }

  // Row 3: Top-N Bar Chart + Recent Records Table
  if (barDim) {
    const barFilters: WidgetFilter[] = [
      ...baseFilters,
      { table: barDim.table, field: barDim.field, operator: 'isNotNull' }
    ];
    widgets.push({
      title: `Top ${barDim.label} by ${chartMetric.label}`,
      subtitle: 'Click a bar to cross-filter',
      type: 'bar',
      layout: { colSpan: 6, height: 'md', order: order++ },
      queryConfig: {
        baseTable: factModel.name,
        ...autoCurrencyScope(chartMetric.format === 'currency', barDim.field),
        joins: barDim.joins,
        filters: barFilters,
        dimensions: [
          {
            key: 'group_key',
            table: barDim.table,
            field: barDim.field,
            label: barDim.label
          }
        ],
        metrics: [chartMetric],
        limit: 10
      },
      visualConfig: {
        format: chartMetric.format,
        ...(chartMetric.format === 'currency' ? { currencySymbol } : {}),
        orientation: 'horizontal'
      }
    });
  }

  // Recent records table widget (includes joined human label if available + key metrics/status/date)
  const tableJoins: WidgetJoin[] = [];
  const tableCols: Array<{ key: string; table: string; field: string; label: string }> = [];
  const joinedSet = new Set<string>([factModel.name]);

  const bestJoinedDim = resolvedDims.find(d => d.joins.length > 0);
  if (bestJoinedDim) {
    for (const j of bestJoinedDim.joins) {
      if (!joinedSet.has(j.relatedTable)) {
        tableJoins.push(j);
        joinedSet.add(j.relatedTable);
      }
    }
    tableCols.push({
      key: 'entity_label',
      table: bestJoinedDim.table,
      field: bestJoinedDim.field,
      label: bestJoinedDim.label
    });
  }

  const directTableFields = factModel.fields
    .filter(f => {
      if (f.isPrimaryKey || f.semanticRole === 'id' || f.semanticRole === 'text' || isBooleanField(f)) return false;
      const ln = f.name.toLowerCase();
      return !['deletedat', 'deleted_at', 'updatedat', 'updated_at', 'slug', 'publicslug', 'public_slug'].includes(ln);
    })
    .slice(0, 4);

  for (const f of directTableFields) {
    tableCols.push({
      key: `col_${f.name}`,
      table: factModel.name,
      field: f.name,
      label: f.displayName
    });
  }

  if (tableCols.length === 0) {
    tableCols.push({ key: `col_${pk.name}`, table: factModel.name, field: pk.name, label: pk.displayName });
  }

  widgets.push({
    title: `Recent ${factModel.displayName}`,
    subtitle: softDeleteField ? 'Latest active records' : 'Latest records',
    type: 'table',
    layout: { colSpan: barDim ? 6 : 12, height: 'md', order: order++ },
    queryConfig: {
      baseTable: factModel.name,
      joins: tableJoins,
      ...(baseFilters.length ? { filters: baseFilters } : {}),
      dimensions: tableCols.map(c => ({ key: c.key, table: c.table, field: c.field, label: c.label })),
      metrics: [],
      sortBy: dateField ? `${factModel.name}.${dateField.name}` : `${factModel.name}.${pk.name}`,
      sortOrder: 'DESC',
      limit: 20
    },
    visualConfig: { ...(primaryFormat === 'currency' ? { currencySymbol } : {}) }
  });

  return { slicers, widgets, reasons };
}

interface DashboardSnapshotWidget {
  id?: string;
  title: string;
  subtitle: string | null;
  type: string;
  layoutJson: string;
  queryConfigJson: string;
  visualConfigJson: string;
}

interface DashboardSnapshotPage {
  id?: string;
  name: string;
  sortOrder: number;
  slicersJson: string;
  widgets: DashboardSnapshotWidget[];
}

type PrismaTx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

export async function snapshotDashboardPages(
  tx: PrismaTx,
  dashboardId: string,
  userId: string,
  reason: string,
  publishedOnly = false
): Promise<string | null> {
  const existingPages = await tx.dashboardPage.findMany({
    where: publishedOnly ? { dashboardId, isPublished: true } : { dashboardId },
    include: { widgets: { orderBy: { createdAt: 'asc' } } },
    orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }]
  });

  if (existingPages.length === 0) return null;

  const snapshot: { pages: DashboardSnapshotPage[] } = {
    pages: existingPages.map((p) => ({
      id: p.id,
      name: p.name,
      sortOrder: p.sortOrder,
      slicersJson: p.slicersJson,
      widgets: p.widgets.map((w) => ({
        id: w.id,
        title: w.title,
        subtitle: w.subtitle,
        type: w.type,
        layoutJson: w.layoutJson,
        queryConfigJson: w.queryConfigJson,
        visualConfigJson: w.visualConfigJson
      }))
    }))
  };

  const revision = await tx.dashboardRevision.create({
    data: {
      dashboardId,
      reason,
      createdById: userId,
      snapshotJson: JSON.stringify(snapshot)
    }
  });

  const allRevisions = await tx.dashboardRevision.findMany({
    where: { dashboardId },
    select: { id: true },
    orderBy: { createdAt: 'desc' }
  });
  if (allRevisions.length > 10) {
    const obsoleteIds = allRevisions.slice(10).map((r) => r.id);
    await tx.dashboardRevision.deleteMany({ where: { id: { in: obsoleteIds } } });
  }

  return revision.id;
}

async function probeFactTableQuality(dataSourceId: string, models: ModelNode[]): Promise<string[]> {
  const notes: string[] = [];
  try {
    const pool = await dbPoolManager.getPool(dataSourceId);
    for (const model of models.slice(0, 3)) {
      const tableId = escapeId(model.name, true);
      const softDelete = pickSoftDeleteField(model);
      const activeExpr = softDelete
        ? isBooleanField(softDelete)
          ? `COUNT(CASE WHEN ${escapeId(softDelete.name, true)} = 0 OR ${escapeId(softDelete.name, true)} IS NULL THEN 1 END)`
          : `COUNT(CASE WHEN ${escapeId(softDelete.name, true)} IS NULL THEN 1 END)`
        : 'COUNT(*)';
      const [rows] = await pool.query<RowDataPacket[]>({
        sql: `SELECT /*+ MAX_EXECUTION_TIME(1500) */ COUNT(*) AS totalRows, ${activeExpr} AS activeRows FROM ${tableId}`,
        timeout: 2000
      });
      const total = Number(rows[0]?.totalRows ?? 0);
      const active = Number(rows[0]?.activeRows ?? total);
      if (softDelete && total > active) {
        notes.push(`${model.displayName}: ${active.toLocaleString()} active rows (${(total - active).toLocaleString()} soft-deleted rows excluded via ${softDelete.name})`);
      } else {
        notes.push(`${model.displayName}: ${total.toLocaleString()} rows available`);
      }

      const statusField = model.fields.find(f => f.name.toLowerCase() === 'status' && !f.isPrimaryKey);
      if (statusField) {
        const whereClause = softDelete && !isBooleanField(softDelete) ? `WHERE ${escapeId(softDelete.name, true)} IS NULL` : '';
        const [statusRows] = await pool.query<RowDataPacket[]>({
          sql: `SELECT /*+ MAX_EXECUTION_TIME(1500) */ ${escapeId(statusField.name, true)} AS val, COUNT(*) AS cnt FROM ${tableId} ${whereClause} GROUP BY val ORDER BY cnt DESC LIMIT 5`,
          timeout: 2000
        });
        const summary = statusRows
          .filter(r => r.val !== null && r.val !== '')
          .map(r => `${String(r.val)}: ${Number(r.cnt).toLocaleString()}`)
          .join(', ');
        if (summary) {
          notes.push(`${model.displayName} ${statusField.displayName} breakdown → ${summary}`);
        }
      }
    }
  } catch {
    // Gracefully skip live notes if source DB is unreachable or over budget
  }
  return notes;
}

async function fetchLiveTableRowCounts(dataSourceId: string): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  try {
    const pool = await dbPoolManager.getPool(dataSourceId);
    const [rows] = await pool.query<RowDataPacket[]>({
      sql: 'SELECT /*+ MAX_EXECUTION_TIME(1500) */ TABLE_NAME AS tableName, TABLE_ROWS AS tableRows FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()',
      timeout: 2000
    });
    for (const r of rows) {
      if (typeof r.tableName === 'string' && r.tableRows !== null && r.tableRows !== undefined) {
        counts.set(r.tableName, Number(r.tableRows) || 0);
      }
    }
  } catch {
    // Fallback to schema-only scoring if source DB is mocked or unavailable
  }
  return counts;
}

async function probeFactColumnHealth(
  dataSourceId: string,
  factModels: ModelNode[],
  modelsByName: Map<string, ModelNode>,
  relations: RelationEdge[]
): Promise<ColumnHealthMap> {
  const health: ColumnHealthMap = new Map();
  const tableFields = new Map<string, Set<string>>();
  const addProbe = (table: string, field: string) => {
    let set = tableFields.get(table);
    if (!set) {
      set = new Set();
      tableFields.set(table, set);
    }
    if (set.size < 8) set.add(field);
  };

  for (const fact of factModels) {
    for (const f of fact.fields) {
      if (!f.isPrimaryKey && f.semanticRole === 'dimension' && !isBooleanField(f)) {
        addProbe(fact.name, f.name);
      }
    }
    for (const rel of relations.filter(r => r.fromTable === fact.name)) {
      const target = modelsByName.get(rel.toTable);
      if (!target || isSecondaryNoiseTable(target.name)) continue;
      for (const f of target.fields) {
        if (!f.isPrimaryKey && f.semanticRole !== 'id' && f.semanticRole !== 'date' && f.semanticRole !== 'text' && !isBooleanField(f)) {
          if (/name|title|email|label|code|category|type/i.test(f.name)) {
            addProbe(target.name, f.name);
          }
        }
      }
    }
  }

  try {
    const pool = await dbPoolManager.getPool(dataSourceId);
    for (const [tableName, cols] of [...tableFields.entries()].slice(0, 8)) {
      const fieldList = [...cols];
      if (!fieldList.length) continue;
      const selectExprs = ['COUNT(*) AS __total'];
      fieldList.forEach((col, i) => {
        const colId = escapeId(col, true);
        selectExprs.push(`COUNT(${colId}) AS __nn_${i}`, `COUNT(DISTINCT ${colId}) AS __dc_${i}`);
      });
      try {
        const [rows] = await pool.query<RowDataPacket[]>({
          sql: `SELECT /*+ MAX_EXECUTION_TIME(1500) */ ${selectExprs.join(', ')} FROM ${escapeId(tableName, true)}`,
          timeout: 2000
        });
        const row = rows[0];
        if (!row) continue;
        const totalRows = Number(row.__total ?? 0);
        fieldList.forEach((col, i) => {
          health.set(`${tableName}.${col}`, {
            totalRows,
            nonNullCount: Number(row[`__nn_${i}`] ?? 0),
            distinctCount: Number(row[`__dc_${i}`] ?? 0)
          });
        });
      } catch {
        // Ignore single-table timeout/permission issue and continue probing others
      }
    }
  } catch {
    // Gracefully skip live probing if pool is unavailable
  }
  return health;
}

/**
 * Automatically analyzes a dashboard's DataSource schema & relations and generates
 * multi-page Power BI visual dashboards (KPIs, trend charts, breakdowns, tables, slicers).
 */
export async function generateAutoDashboard(
  dashboardId: string,
  userId: string,
  options: { replaceExisting?: boolean; previewOnly?: boolean; proposalId?: string; asDraft?: boolean } = {}
) {
  const dashboard = await prisma.dashboard.findUnique({
    where: { id: dashboardId },
    include: {
      dataSource: {
        include: {
          models: {
            where: { isVisible: true },
            include: { fields: { where: { isVisible: true } } }
          },
          relations: true
        }
      },
      pages: true
    }
  });

  if (!dashboard) {
    throw new Error('Dashboard not found');
  }

  if (!dashboard.dataSource) {
    throw new Error('Connect a database to this dashboard before generating visuals');
  }

  const models = dashboard.dataSource.models as ModelNode[];
  if (models.length === 0) {
    throw new Error('No visible tables found. Run database introspection first.');
  }

  const relations = dashboard.dataSource.relations as RelationEdge[];
  const modelsByName = new Map(models.map(m => [m.name, m]));
  const domain = inferDomain(dashboard.dataSource.domainHint, models);
  const domainCfg = DOMAIN_CONFIG[domain] || DOMAIN_CONFIG.general;
  const currencySymbol = dashboard.dataSource.currencySymbol || '$';

  const liveRowCounts = await fetchLiveTableRowCounts(dashboard.dataSourceId!);

  // Rank tables by domain-aware activity/fact richness + live row counts
  const rankedModels = [...models].sort(
    (a, b) => scoreFactTable(b, relations, domain, liveRowCounts) - scoreFactTable(a, relations, domain, liveRowCounts)
  );

  const primaryFact = rankedModels[0];
  const secondaryFacts = rankedModels
    .slice(1)
    .filter(m => scoreFactTable(m, relations, domain, liveRowCounts) >= 5 && !isSecondaryNoiseTable(m.name))
    .slice(0, 2);

  const columnHealth = await probeFactColumnHealth(
    dashboard.dataSourceId!,
    [primaryFact, ...secondaryFacts],
    modelsByName,
    relations
  );

  const lookupCandidate =
    models.find(
      m =>
        m.name !== primaryFact.name &&
        !isSecondaryNoiseTable(m.name) &&
        domainCfg.preferredEntities.some(pe => m.name.toLowerCase().includes(pe))
    ) ||
    rankedModels.find(
      m =>
        m.name !== primaryFact.name &&
        !secondaryFacts.some(sf => sf.name === m.name) &&
        !isSecondaryNoiseTable(m.name)
    ) ||
    null;

  const pageSpecs: Array<{
    name: string;
    slicers: any[];
    widgets: GeneratedWidgetInput[];
    reasons: string[];
  }> = [];

  const overviewSpec = buildWidgetsForFactPage(
    primaryFact,
    modelsByName,
    relations,
    lookupCandidate,
    currencySymbol,
    columnHealth
  );
  pageSpecs.push({
    name: domainCfg.overviewTitle,
    ...overviewSpec
  });

  for (const secFact of secondaryFacts) {
    const secSpec = buildWidgetsForFactPage(
      secFact,
      modelsByName,
      relations,
      primaryFact,
      currencySymbol,
      columnHealth
    );
    pageSpecs.push({
      name: secFact.displayName,
      ...secSpec
    });
  }

  // Keep proposalId anchored strictly to generated page definitions (slicers + widgets)
  const proposalHashPayload = pageSpecs.map(({ name, slicers, widgets }) => ({ name, slicers, widgets }));
  const proposalId = createHash('sha256')
    .update(JSON.stringify({ dashboardId, source: dashboard.dataSourceId, pages: proposalHashPayload }))
    .digest('hex');

  if (options.previewOnly) {
    const qualityNotes = await probeFactTableQuality(
      dashboard.dataSourceId!,
      [primaryFact, ...secondaryFacts]
    );
    return {
      proposalId,
      domain,
      qualityNotes,
      pages: pageSpecs.map(page => ({
        name: page.name,
        reasons: page.reasons,
        candidates: page.widgets.map(widget => ({
          title: widget.title,
          type: widget.type,
          table: widget.queryConfig.baseTable
        }))
      }))
    };
  }
  if (options.proposalId && options.proposalId !== proposalId) {
    throw new Error('The generated proposal changed with the data model. Review a fresh proposal.');
  }

  const { createdPages, revisionId } = await prisma.$transaction(async (tx) => {
    const current = await tx.dashboard.findUnique({ where: { id: dashboardId }, select: { dataSourceId: true } });
    if (current?.dataSourceId !== dashboard.dataSourceId) throw new Error('The dashboard source changed. Review a fresh proposal.');
    let savedRevisionId: string | null = null;
    const isDraft = options.asDraft === true;
    if (options.replaceExisting) {
      if (isDraft) {
        await tx.dashboardPage.deleteMany({ where: { dashboardId, isPublished: false } });
      } else {
        savedRevisionId = await snapshotDashboardPages(tx, dashboardId, userId, 'before-regenerate');
        await tx.dashboardPage.deleteMany({ where: { dashboardId } });
      }
    }

    const startOrder = options.replaceExisting
      ? 0
      : (isDraft ? dashboard.pages.filter(p => !p.isPublished).length : dashboard.pages.length);
    const resultPages = [];

    for (let pIdx = 0; pIdx < pageSpecs.length; pIdx++) {
      const spec = pageSpecs[pIdx];
      const page = await tx.dashboardPage.create({
        data: {
          dashboardId,
          name: spec.name,
          sortOrder: startOrder + pIdx,
          isPublished: !isDraft,
          slicersJson: JSON.stringify(spec.slicers),
          widgets: {
            create: spec.widgets.map(w => ({
              title: w.title,
              subtitle: w.subtitle,
              type: w.type,
              layoutJson: JSON.stringify(w.layout),
              queryConfigJson: JSON.stringify(w.queryConfig),
              visualConfigJson: JSON.stringify(w.visualConfig)
            }))
          }
        },
        include: {
          widgets: true
        }
      });
      resultPages.push(page);
    }

    return { createdPages: resultPages, revisionId: savedRevisionId };
  });

  const totalWidgets = createdPages.reduce((sum, p) => sum + p.widgets.length, 0);

  await createAuditLog(
    userId,
    'AUTO_GENERATE_DASHBOARD',
    `Auto-generated ${createdPages.length} visual pages (${totalWidgets} widgets) for dashboard '${dashboard.name}'`
  );

  return {
    pagesCreated: createdPages.length,
    widgetsCreated: totalWidgets,
    pages: createdPages,
    revisionId,
    isDraft: options.asDraft === true
  };
}

export async function generateReviewedKpi(
  dashboardId: string,
  userId: string,
  options: { reviewedMeasureRevisionId: string; previewOnly?: boolean; proposalId?: string }
) {
  if (!options.previewOnly && !options.proposalId) throw new Error('Preview this reviewed KPI before adding it.');
  const dashboard = await prisma.dashboard.findUnique({
    where: { id: dashboardId }, select: { name: true, dataSourceId: true }
  });
  if (!dashboard?.dataSourceId) throw new Error('Connect a data source before generating a reviewed KPI.');
  const { dataSourceId } = dashboard;
  const measure = await getMeasureRevision(dataSourceId, options.reviewedMeasureRevisionId);
  const { definition } = measure;
  if (definition.function !== 'COUNT_DISTINCT') throw new Error('Choose a reviewed distinct-count measure for this KPI.');

  const queryConfig: WidgetQueryConfig = { baseTable: definition.table, measureRevisionId: measure.id };
  const title = `${measure.name} · v${measure.revision}`;
  const dateField = definition.dateField && await prisma.schemaField.findFirst({
    where: { name: definition.dateField, isVisible: true, schemaModel: { dataSourceId, name: definition.table, isVisible: true } },
    select: { displayName: true }
  });
  const slicers = definition.dateField && dateField ? [{
    id: 'reviewed-kpi-business-date', type: 'dateRange', table: definition.table, field: definition.dateField,
    label: dateField.displayName, defaultPreset: 'all'
  }] : [];
  const result = await executeWidgetQuery(dashboardId, queryConfig, { widgetType: 'kpi' });
  const value: unknown = result.data[0]?.metric_val;
  if (result.data.length !== 1 || (typeof value !== 'number' && typeof value !== 'string')) {
    throw new Error('The reviewed KPI must return one distinct-count value.');
  }
  const proposalId = createHash('sha256').update(JSON.stringify({
    dashboardId, dataSourceId, queryConfig, title, slicers, value
  })).digest('hex');
  if (options.previewOnly) return {
    proposalId,
    reviewedMeasure: { id: measure.id, name: measure.name, revision: measure.revision, description: definition.description, value },
    pages: [{ name: title, candidates: [{ title, type: 'kpi', table: definition.table }], slicers }]
  };
  if (options.proposalId !== proposalId) throw new Error('Preview this reviewed KPI again before adding it. The proposal or count may have changed.');

  const page = await prisma.$transaction(async tx => {
    // Serialize reviewed KPI appends so a repeated or concurrent apply cannot create a second widget.
    await tx.$queryRaw`SELECT id FROM dashboards WHERE id = ${dashboardId} FOR UPDATE`;
    const current = await tx.dashboard.findUnique({
      where: { id: dashboardId }, select: { dataSourceId: true, pages: { select: {
        sortOrder: true, widgets: { where: { type: 'kpi' }, select: { queryConfigJson: true } }
      } } }
    });
    if (current?.dataSourceId !== dataSourceId) throw new Error('The dashboard source changed. Preview the KPI again.');
    if (current.pages.some(savedPage => savedPage.widgets.some(widget =>
      readSavedWidgetConfig(widget.queryConfigJson)?.measureRevisionId === measure.id))) {
      throw new Error('This reviewed measure revision already has a KPI on the dashboard.');
    }
    const sortOrder = current.pages.reduce((last, savedPage) => Math.max(last, savedPage.sortOrder), -1) + 1;
    return tx.dashboardPage.create({
      data: {
        dashboardId, name: title, sortOrder, slicersJson: JSON.stringify(slicers),
        widgets: { create: {
          title: measure.name, subtitle: definition.description, type: 'kpi',
          layoutJson: JSON.stringify({ colSpan: 3, height: 'sm', order: 0 }),
          queryConfigJson: JSON.stringify(queryConfig),
          visualConfigJson: JSON.stringify({ format: 'number' })
        } }
      },
      include: { widgets: true }
    });
  });
  await createAuditLog(userId, 'AUTO_GENERATE_DASHBOARD', `Added reviewed KPI '${title}' to dashboard '${dashboard.name}'`);
  return { pagesCreated: 1, widgetsCreated: 1, pages: [page], revisionId: null };
}

export async function listDashboardRevisions(dashboardId: string) {
  const rows = await prisma.dashboardRevision.findMany({
    where: { dashboardId },
    orderBy: { createdAt: 'desc' },
    take: 10
  });

  return rows.map((row) => {
    let pageCount = 0;
    let widgetCount = 0;
    try {
      const parsed = JSON.parse(row.snapshotJson) as { pages?: DashboardSnapshotPage[] };
      const pages = Array.isArray(parsed?.pages) ? parsed.pages : [];
      pageCount = pages.length;
      widgetCount = pages.reduce((sum, p) => sum + (Array.isArray(p.widgets) ? p.widgets.length : 0), 0);
    } catch {
      pageCount = 0;
      widgetCount = 0;
    }
    return {
      id: row.id,
      reason: row.reason,
      createdAt: row.createdAt,
      pageCount,
      widgetCount
    };
  });
}

export async function restoreDashboardRevision(dashboardId: string, revisionId: string, userId: string) {
  const revision = await prisma.dashboardRevision.findFirst({
    where: { id: revisionId, dashboardId }
  });
  if (!revision) {
    throw new Error('Saved dashboard revision not found');
  }

  let pages: DashboardSnapshotPage[] = [];
  try {
    const parsed = JSON.parse(revision.snapshotJson) as { pages?: DashboardSnapshotPage[] };
    if (!Array.isArray(parsed?.pages)) {
      throw new Error('Invalid revision snapshot');
    }
    pages = parsed.pages;
  } catch {
    throw new Error('Saved dashboard revision is unreadable');
  }

  const { restoredPages, backupRevisionId } = await prisma.$transaction(async (tx) => {
    const savedBackupId = await snapshotDashboardPages(tx, dashboardId, userId, 'before-restore');
    await tx.dashboardPage.deleteMany({ where: { dashboardId } });

    const resultPages = [];
    for (let idx = 0; idx < pages.length; idx++) {
      const p = pages[idx];
      const created = await tx.dashboardPage.create({
        data: {
          dashboardId,
          id: p.id,
          name: p.name,
          sortOrder: p.sortOrder ?? idx,
          slicersJson: p.slicersJson || '[]',
          widgets: {
            create: (p.widgets || []).map((w) => ({
              id: w.id,
              title: w.title,
              subtitle: w.subtitle ?? null,
              type: w.type,
              layoutJson: w.layoutJson,
              queryConfigJson: w.queryConfigJson,
              visualConfigJson: w.visualConfigJson
            }))
          }
        },
        include: { widgets: true }
      });
      resultPages.push(created);
    }

    return { restoredPages: resultPages, backupRevisionId: savedBackupId };
  });

  const widgetsRestored = restoredPages.reduce((sum, p) => sum + p.widgets.length, 0);

  await createAuditLog(
    userId,
    'RESTORE_DASHBOARD_REVISION',
    `Restored revision ${revisionId} (${restoredPages.length} pages, ${widgetsRestored} widgets) for dashboard ${dashboardId}`
  );

  return {
    pagesRestored: restoredPages.length,
    widgetsRestored,
    pages: restoredPages,
    backupRevisionId
  };
}
