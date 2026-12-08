import type { Prisma } from '@prisma/client';
import { widgetQueryConfigSchema } from '../lib/widgetConfig.js';
import { verifyCustomSqlSource } from './customSql.js';

type FieldRef = { table: string; field?: string };
type SourceModel = { name: string; isVisible?: boolean; fields: { name: string; isVisible?: boolean }[] };
type Asset = { kind: 'report' | 'widget' | 'page'; id: string; title: string; refs: FieldRef[]; sql?: string };
type Conflict = Pick<Asset, 'kind' | 'id' | 'title'> & { missing?: string[]; reason?: string };

export class SourceCompatibilityError extends Error {
  constructor(public readonly affected: Conflict[]) {
    const names = affected.slice(0, 3).map(asset => asset.title).join(', ');
    const more = affected.length > 3 ? ` and ${affected.length - 3} more` : '';
    super(`The source change would break saved items: ${names}${more}. Restore the required fields or update the affected items before retrying.`);
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function readList<T extends object>(text: string): T[] {
  const parsed = parseJson(text);
  return Array.isArray(parsed) ? parsed.filter(item => item && typeof item === 'object') : [];
}

function joinRefs(base: string, join: { fromTable?: string; fromColumn: string; relatedTable: string; toColumn: string }): FieldRef[] {
  return [
    { table: join.fromTable || base, field: join.fromColumn },
    { table: join.relatedTable, field: join.toColumn }
  ];
}

function sortRef(sortBy: string | null | undefined): FieldRef[] {
  if (!sortBy?.includes('.')) return [];
  const dot = sortBy.indexOf('.');
  const field = sortBy.slice(dot + 1);
  return [{ table: sortBy.slice(0, dot), field }];
}

function catalog(models: SourceModel[]) {
  return new Map(models.filter(model => model.isVisible !== false).map(model => [
    model.name, new Set(model.fields.filter(field => field.isVisible !== false).map(field => field.name))
  ]));
}

function hasField(schema: ReturnType<typeof catalog>, ref: FieldRef) {
  const fields = schema.get(ref.table);
  return ref.field ? Boolean(fields?.has(ref.field)) : Boolean(fields?.size);
}

async function savedAssets(tx: Prisma.TransactionClient, where: Prisma.DashboardWhereInput): Promise<Asset[]> {
  const dashboards = await tx.dashboard.findMany({
    where,
    select: {
      reports: {
        select: {
          id: true, name: true, baseTable: true, customSql: true, columnsJson: true, joinsJson: true,
          filtersJson: true, defaultSortColumn: true
        }
      },
      pages: {
        select: {
          id: true, name: true, slicersJson: true,
          widgets: { select: { id: true, title: true, queryConfigJson: true } }
        }
      }
    }
  });
  const assets: Asset[] = [];
  for (const dashboard of dashboards) {
    for (const report of dashboard.reports) {
      const refs = report.customSql ? [] : [
        { table: report.baseTable },
        ...readList<FieldRef>(report.columnsJson),
        ...readList<FieldRef>(report.filtersJson),
        ...readList<Parameters<typeof joinRefs>[1]>(report.joinsJson).flatMap(join => joinRefs(report.baseTable, join)),
        ...sortRef(report.defaultSortColumn)
      ];
      assets.push({ kind: 'report', id: report.id, title: report.name, refs, sql: report.customSql || undefined });
    }
    for (const page of dashboard.pages) {
      assets.push({ kind: 'page', id: page.id, title: page.name, refs: readList<FieldRef>(page.slicersJson) });
      for (const widget of page.widgets) {
        const parsed = widgetQueryConfigSchema.safeParse(parseJson(widget.queryConfigJson));
        if (!parsed.success) continue;
        const query = parsed.data;
        const aliases = [...(query.dimensions || []), ...(query.metrics || [])];
        const refs = query.customSql?.trim() ? [] : [
          { table: query.baseTable },
          ...aliases,
          ...(query.filters || []),
          ...(query.joins || []).flatMap(join => joinRefs(query.baseTable, join)),
          ...(query.dateField ? [query.dateField] : []),
          ...(!aliases.some(column => column.key === query.sortBy) ? sortRef(query.sortBy) : [])
        ];
        assets.push({ kind: 'widget', id: widget.id, title: widget.title, refs, sql: query.customSql?.trim() || undefined });
      }
    }
  }
  return assets;
}

function checkReferences(assets: Asset[], isMissing: (ref: FieldRef) => boolean) {
  const affected: Conflict[] = [];
  for (const { kind, id, title, refs } of assets) {
    const missing = [...new Set(refs.filter(isMissing).map(ref => ref.field ? `${ref.table}.${ref.field}` : ref.table))];
    if (missing.length) affected.push({ kind, id, title, missing });
  }
  if (affected.length) throw new SourceCompatibilityError(affected);
}

export async function checkSourceRefresh(
  tx: Prisma.TransactionClient, dataSourceId: string, currentModels: SourceModel[], scannedModels: SourceModel[]
) {
  const current = catalog(currentModels);
  const scanned = catalog(scannedModels);
  const removed = [...current].some(([table, fields]) =>
    [...fields].some(field => !hasField(scanned, { table, field }))
  );
  if (!removed) return;
  const assets = await savedAssets(tx, { dataSourceId });
  checkReferences(assets, ref => hasField(current, ref) && !hasField(scanned, ref));
}

export async function checkSourceReplacement(tx: Prisma.TransactionClient, dashboardId: string, dataSourceId: string) {
  const assets = await savedAssets(tx, { id: dashboardId });
  const candidate = catalog(await tx.schemaModel.findMany({
    where: { dataSourceId },
    select: { name: true, isVisible: true, fields: { select: { name: true, isVisible: true } } }
  }));
  checkReferences(assets, ref => !hasField(candidate, ref));

  const checked = new Map<string, boolean>();
  const affected: Conflict[] = [];
  for (const { sql, id, kind, title } of assets) {
    if (!sql) continue;
    if (!checked.has(sql)) {
      try {
        await verifyCustomSqlSource(dataSourceId, sql);
        checked.set(sql, true);
      } catch {
        checked.set(sql, false);
      }
    }
    if (!checked.get(sql)) affected.push({ id, kind, title, reason: 'Saved SQL could not be prepared on the selected source.' });
  }
  if (affected.length) throw new SourceCompatibilityError(affected);
}
