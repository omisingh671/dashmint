import prisma from '../lib/prisma.js';
import { createHash } from 'node:crypto';
import { createAuditLog } from './audit.js';
import { executeWidgetQuery, type WidgetQueryConfig, type WidgetJoin } from './biQuery.js';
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
  '_events'
];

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

function isBooleanField(f: FieldNode): boolean {
  const lt = f.type.toLowerCase();
  const ln = f.name.toLowerCase();
  return lt === 'boolean' || lt === 'tinyint' || ln.startsWith('is_') || ln.startsWith('has_') || /^is[A-Z]/.test(f.name);
}

function pickPrimaryKey(model: ModelNode): FieldNode {
  return model.fields.find(f => f.isPrimaryKey) || model.fields.find(f => f.name.toLowerCase() === 'id') || model.fields[0];
}

function pickBestDateField(model: ModelNode): FieldNode | null {
  const dateFields = model.fields.filter(f => f.semanticRole === 'date');
  if (dateFields.length === 0) return null;

  const nonAuditDates = dateFields.filter(
    f => !['updatedat', 'updated_at', 'deletedat', 'deleted_at'].includes(f.name.toLowerCase())
  );
  const pool = nonAuditDates.length > 0 ? nonAuditDates : dateFields;

  for (const pref of PREFERRED_DATE_NAMES) {
    const found = pool.find(f => f.name.toLowerCase() === pref || f.name.toLowerCase().includes(pref));
    if (found) return found;
  }
  return pool[0];
}

function pickRankedMetrics(model: ModelNode): FieldNode[] {
  const nonSumNames = ['order', 'sequence', 'seq', 'index', 'position', 'floor', 'port', 'year', 'zip', 'postal', 'code'];
  const metrics = model.fields.filter(
    f =>
      f.semanticRole === 'metric' &&
      !isBooleanField(f) &&
      !/^(?:unitprice|unitcost|priceperunit|costperunit)$/.test(f.name.toLowerCase().replace(/_/g, '')) &&
      !nonSumNames.some(kw => {
        const ln = f.name.toLowerCase();
        return ln === kw || ln.endsWith('_' + kw) || f.name.endsWith(kw[0].toUpperCase() + kw.slice(1));
      })
  );
  return [...metrics].sort((a, b) => {
    const score = (f: FieldNode) => {
      const ln = f.name.toLowerCase();
      let s = 0;
      if (f.displayFormat === 'currency') s += 10;
      if (['finalamount', 'final_amount', 'grandtotal', 'grand_total', 'totalamount', 'total_amount', 'netamount', 'paidamount', 'paid_amount', 'line_total', 'linetotal', 'revenue', 'totalminor'].some(k => ln.includes(k))) {
        s += 10;
      } else if (['amount', 'price', 'fee', 'income', 'fare', 'balance'].some(k => ln.includes(k))) {
        s += 6;
      } else if (ln.includes('subtotal')) {
        s += 4;
      }
      if (['discount', 'tax', 'refund'].some(k => ln.includes(k))) s -= 5;
      if (['qty', 'quantity', 'nights', 'days', 'duration', 'score', 'count'].some(k => ln.includes(k))) s += 3;
      return s;
    };
    return score(b) - score(a);
  });
}

function pickHumanLabelField(model: ModelNode): FieldNode | null {
  const candidates = model.fields.filter(
    f =>
      !f.isPrimaryKey &&
      f.semanticRole !== 'id' &&
      f.semanticRole !== 'date' &&
      f.semanticRole !== 'text' &&
      !isBooleanField(f)
  );
  const priority = ['name', 'fullname', 'full_name', 'title', 'email', 'category', 'type', 'unitnumber', 'label', 'code'];
  for (const p of priority) {
    const found = candidates.find(f => f.name.toLowerCase() === p || f.name.toLowerCase().includes(p));
    if (found) return found;
  }
  return candidates.find(f => ['varchar', 'char', 'string'].some(t => f.type.toLowerCase().includes(t))) || null;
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
  if (hasAny(['course', 'student', 'enrollment', 'enrolment', 'certificate', 'batch', 'lesson'])) return 'edtech';
  if (hasAny(['order', 'cart', 'sku', 'inventory', 'shipping'])) return 'ecommerce';
  return 'general';
}

function scoreFactTable(model: ModelNode, relations: RelationEdge[], domain: string): number {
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

  if (SECONDARY_NOISE_PATTERNS.some(pat => ln.includes(pat))) score -= 10;

  return score;
}

/**
 * Finds the best categorical dimensions for a table, including 1-hop & 2-hop
 * relation-resolved entity labels (so FKs like propertyId show Property Name instead of UUIDs).
 */
function resolveDimensions(
  baseModel: ModelNode,
  modelsByName: Map<string, ModelNode>,
  relations: RelationEdge[]
): ResolvedDimension[] {
  const results: ResolvedDimension[] = [];
  const seen = new Set<string>();

  // 1. Direct categorical dimensions on baseModel
  const directDims = baseModel.fields.filter(
    f =>
      !f.isPrimaryKey &&
      f.semanticRole === 'dimension' &&
      !isBooleanField(f) &&
      !['email', 'phone', 'mobile', 'slug', 'sku'].some(kw => f.name.toLowerCase().includes(kw))
  );

  for (const f of directDims) {
    const ln = f.name.toLowerCase();
    let score = 4;
    if (['status', 'type', 'category', 'productname', 'channel', 'source', 'method', 'tier', 'grade'].some(kw => ln.includes(kw))) {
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

  // 2. 1-hop joined dimensions from outgoing relations
  const hop1Rels = relations.filter(r => r.fromTable === baseModel.name);
  for (const rel1 of hop1Rels) {
    const target1 = modelsByName.get(rel1.toTable);
    if (!target1) continue;

    const label1 = pickHumanLabelField(target1);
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
      if (!target2) continue;
      const label2 = pickHumanLabelField(target2);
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
  currencySymbol = '$'
): {
  slicers: Array<{ id: string; type: 'dateRange' | 'dropdown'; table: string; field: string; label: string; defaultPreset?: string }>;
  widgets: GeneratedWidgetInput[];
} {
  const pk = pickPrimaryKey(factModel);
  const dateField = pickBestDateField(factModel);
  const rankedMetrics = pickRankedMetrics(factModel);
  const primaryMetric = rankedMetrics[0] || null;
  const secondaryMetric = rankedMetrics[1] || null;
  const resolvedDims = resolveDimensions(factModel, modelsByName, relations);

  const primaryFormat = primaryMetric?.displayFormat === 'currency' ? 'currency' : 'number';
  const primaryField = primaryMetric?.name.toLowerCase().replace(/_/g, '');
  const sumsRecordedPayments = primaryField === 'paidamount'
    && factModel.fields.some(field => /status/i.test(field.name));
  const primaryLabel = sumsRecordedPayments
    ? 'Recorded Payment Amount'
    : primaryField === 'linetotal' ? 'Line Amount' : primaryMetric?.displayName;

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
    subtitle: 'Record count',
    type: 'kpi',
    layout: { colSpan: 3, height: 'sm', order: order++ },
    queryConfig: {
      baseTable: factModel.name,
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
      visualConfig: { format: primaryFormat, currencySymbol }
    });

    widgets.push({
      title: `Avg ${label}`,
      subtitle: `Per ${factModel.displayName} average`,
      type: 'kpi',
      layout: { colSpan: 3, height: 'sm', order: order++ },
      queryConfig: {
        baseTable: factModel.name,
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
      visualConfig: { format: primaryFormat, currencySymbol }
    });
  } else if (secondaryMetric) {
    widgets.push({
      title: `Total ${secondaryMetric.displayName}`,
      subtitle: `${factModel.displayName} sum`,
      type: 'kpi',
      layout: { colSpan: 3, height: 'sm', order: order++ },
      queryConfig: {
        baseTable: factModel.name,
        metrics: [{ key: 'total_sec', table: factModel.name, field: secondaryMetric.name, function: 'SUM' }]
      },
      visualConfig: { format: secondaryMetric.displayFormat === 'currency' ? 'currency' : 'number' }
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
    widgets.push({
      title: `Total ${lookupEntity.displayName}`,
      subtitle: 'Directory count',
      type: 'kpi',
      layout: { colSpan: 3, height: 'sm', order: order++ },
      queryConfig: {
        baseTable: lookupEntity.name,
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

  if (dateField) {
    widgets.push({
      title: `${chartMetric.label} Over Time`,
      subtitle: `Grouped by ${dateField.displayName}`,
      type: 'area',
      layout: { colSpan: donutDim ? 8 : 12, height: 'md', order: order++ },
      queryConfig: {
        baseTable: factModel.name,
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
      visualConfig: { format: chartMetric.format, currencySymbol, allowTimeGrainToggle: true }
    });
  }

  if (donutDim) {
    widgets.push({
      title: `${chartMetric.label} by ${donutDim.label}`,
      subtitle: 'Click a slice to cross-filter',
      type: 'donut',
      layout: { colSpan: dateField ? 4 : 6, height: 'md', order: order++ },
      queryConfig: {
        baseTable: factModel.name,
        joins: donutDim.joins,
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
      visualConfig: { format: chartMetric.format, currencySymbol, showLegend: true }
    });
  }

  // Row 3: Top-N Bar Chart + Recent Records Table
  if (barDim) {
    widgets.push({
      title: `Top ${barDim.label} by ${chartMetric.label}`,
      subtitle: 'Click a bar to cross-filter',
      type: 'bar',
      layout: { colSpan: 6, height: 'md', order: order++ },
      queryConfig: {
        baseTable: factModel.name,
        joins: barDim.joins,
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
      visualConfig: { format: chartMetric.format, currencySymbol, orientation: 'horizontal' }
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
    .filter(f => !f.isPrimaryKey && f.semanticRole !== 'id' && f.semanticRole !== 'text' && !isBooleanField(f))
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
    subtitle: 'Latest records',
    type: 'table',
    layout: { colSpan: barDim ? 6 : 12, height: 'md', order: order++ },
    queryConfig: {
      baseTable: factModel.name,
      joins: tableJoins,
      dimensions: tableCols.map(c => ({ key: c.key, table: c.table, field: c.field, label: c.label })),
      metrics: [],
      sortBy: dateField ? `${factModel.name}.${dateField.name}` : `${factModel.name}.${pk.name}`,
      sortOrder: 'DESC',
      limit: 20
    },
    visualConfig: { currencySymbol }
  });

  return { slicers, widgets };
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

async function snapshotDashboardPages(
  tx: PrismaTx,
  dashboardId: string,
  userId: string,
  reason: string
): Promise<string | null> {
  const existingPages = await tx.dashboardPage.findMany({
    where: { dashboardId },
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

/**
 * Automatically analyzes a dashboard's DataSource schema & relations and generates
 * multi-page Power BI visual dashboards (KPIs, trend charts, breakdowns, tables, slicers).
 */
export async function generateAutoDashboard(
  dashboardId: string,
  userId: string,
  options: { replaceExisting?: boolean; previewOnly?: boolean; proposalId?: string } = {}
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

  // Rank tables by domain-aware activity/fact richness
  const rankedModels = [...models].sort(
    (a, b) => scoreFactTable(b, relations, domain) - scoreFactTable(a, relations, domain)
  );

  const primaryFact = rankedModels[0];
  const secondaryFacts = rankedModels
    .slice(1)
    .filter(m => scoreFactTable(m, relations, domain) >= 5 && !SECONDARY_NOISE_PATTERNS.some(p => m.name.toLowerCase().includes(p)))
    .slice(0, 2);

  const lookupCandidate =
    models.find(
      m =>
        m.name !== primaryFact.name &&
        domainCfg.preferredEntities.some(pe => m.name.toLowerCase().includes(pe))
    ) ||
    rankedModels.find(
      m =>
        m.name !== primaryFact.name &&
        !secondaryFacts.some(sf => sf.name === m.name) &&
        !SECONDARY_NOISE_PATTERNS.some(p => m.name.toLowerCase().includes(p))
    ) ||
    null;

  const pageSpecs: Array<{
    name: string;
    slicers: any[];
    widgets: GeneratedWidgetInput[];
  }> = [];

  const overviewSpec = buildWidgetsForFactPage(
    primaryFact,
    modelsByName,
    relations,
    lookupCandidate,
    currencySymbol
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
      currencySymbol
    );
    pageSpecs.push({
      name: secFact.displayName,
      ...secSpec
    });
  }

  const proposalId = createHash('sha256').update(JSON.stringify({ dashboardId, source: dashboard.dataSourceId, pages: pageSpecs })).digest('hex');
  if (options.previewOnly) {
    return { proposalId, domain, pages: pageSpecs.map(page => ({ name: page.name,
      candidates: page.widgets.map(widget => ({ title: widget.title, type: widget.type, table: widget.queryConfig.baseTable })) })) };
  }
  if (options.proposalId && options.proposalId !== proposalId) {
    throw new Error('The generated proposal changed with the data model. Review a fresh proposal.');
  }

  const { createdPages, revisionId } = await prisma.$transaction(async (tx) => {
    const current = await tx.dashboard.findUnique({ where: { id: dashboardId }, select: { dataSourceId: true } });
    if (current?.dataSourceId !== dashboard.dataSourceId) throw new Error('The dashboard source changed. Review a fresh proposal.');
    let savedRevisionId: string | null = null;
    if (options.replaceExisting) {
      savedRevisionId = await snapshotDashboardPages(tx, dashboardId, userId, 'before-regenerate');
      await tx.dashboardPage.deleteMany({ where: { dashboardId } });
    }

    const startOrder = options.replaceExisting ? 0 : dashboard.pages.length;
    const resultPages = [];

    for (let pIdx = 0; pIdx < pageSpecs.length; pIdx++) {
      const spec = pageSpecs[pIdx];
      const page = await tx.dashboardPage.create({
        data: {
          dashboardId,
          name: spec.name,
          sortOrder: startOrder + pIdx,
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
    revisionId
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
