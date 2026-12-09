import type { Prisma } from '@prisma/client';
import { widgetQueryConfigSchema } from '../lib/widgetConfig.js';
import { verifyCustomSqlSource } from './customSql.js';

type FieldRef = { table: string; field?: string };
type SourceModel = { name: string; isVisible?: boolean; fields: { name: string; type?: string; isVisible?: boolean }[] };
type Asset = { kind: 'report' | 'widget' | 'page'; id: string; title: string; refs: FieldRef[]; sql?: string };
type Conflict = Pick<Asset, 'kind' | 'id' | 'title'> & { missing?: string[]; reason?: string };

function typeCategory(rawType?: string): 'numeric' | 'date' | 'boolean' | 'binary' | 'text' | null {
  if (!rawType) return null;
  const t = rawType.toLowerCase().trim();
  if (t === 'boolean' || t === 'bool' || t === 'tinyint(1)') return 'boolean';
  if (['date', 'datetime', 'timestamp', 'time', 'year'].some(k => t.includes(k))) return 'date';
  if (['int', 'bigint', 'smallint', 'mediumint', 'tinyint', 'decimal', 'numeric', 'float', 'double', 'real'].some(k => t.includes(k))) {
    return 'numeric';
  }
  if (['blob', 'binary', 'varbinary', 'bytes'].some(k => t.includes(k))) return 'binary';
  return 'text';
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function sqlReferencesIdentifier(sql: string, identifier: string): boolean {
  const escaped = escapeRegExp(identifier);
  return new RegExp(`(?:\`|\\b)${escaped}(?:\`|\\b)`, 'i').test(sql);
}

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

function checkReferences(
  assets: Asset[],
  isMissing: (ref: FieldRef) => boolean,
  incompatibleTypeLabels?: Map<string, string>
) {
  const affected: Conflict[] = [];
  for (const { kind, id, title, refs } of assets) {
    const missing = [...new Set(refs.filter(isMissing).map(ref => ref.field ? `${ref.table}.${ref.field}` : ref.table))];
    const typeChanges = incompatibleTypeLabels
      ? [...new Set(
          refs
            .filter(ref => ref.field)
            .map(ref => `${ref.table}.${ref.field}`)
            .filter(key => incompatibleTypeLabels.has(key))
            .map(key => `${key} (${incompatibleTypeLabels.get(key)})`)
        )]
      : [];
    const combined = [...missing, ...typeChanges];
    if (combined.length) affected.push({ kind, id, title, missing: combined });
  }
  if (affected.length) throw new SourceCompatibilityError(affected);
}

export async function checkSourceRefresh(
  tx: Prisma.TransactionClient,
  dataSourceId: string,
  currentModels: SourceModel[],
  scannedModels: SourceModel[],
  options: { verifyLiveSql?: boolean } = {}
) {
  const current = catalog(currentModels);
  const scanned = catalog(scannedModels);
  const currentTypes = new Map(
    currentModels
      .filter(m => m.isVisible !== false)
      .map(m => [m.name, new Map(m.fields.filter(f => f.isVisible !== false).map(f => [f.name, typeCategory(f.type)]))])
  );
  const scannedTypes = new Map(
    scannedModels
      .filter(m => m.isVisible !== false)
      .map(m => [m.name, new Map(m.fields.filter(f => f.isVisible !== false).map(f => [f.name, typeCategory(f.type)]))])
  );

  const removedTables: string[] = [];
  const removedFields: Array<{ table: string; field: string }> = [];
  const incompatibleTypeLabels = new Map<string, string>();

  for (const [table, fields] of current) {
    if (!scanned.has(table)) {
      removedTables.push(table);
      continue;
    }
    for (const field of fields) {
      if (!hasField(scanned, { table, field })) {
        removedFields.push({ table, field });
        continue;
      }
      const prevCat = currentTypes.get(table)?.get(field);
      const nextCat = scannedTypes.get(table)?.get(field);
      if (prevCat && nextCat && prevCat !== nextCat) {
        incompatibleTypeLabels.set(`${table}.${field}`, `type changed from ${prevCat} to ${nextCat}`);
      }
    }
  }

  if (removedTables.length === 0 && removedFields.length === 0 && incompatibleTypeLabels.size === 0 && !options.verifyLiveSql) {
    return;
  }

  const assets = await savedAssets(tx, { dataSourceId });
  checkReferences(
    assets,
    ref => hasField(current, ref) && !hasField(scanned, ref),
    incompatibleTypeLabels
  );

  const sqlAffected: Conflict[] = [];
  const checkedSql = new Map<string, boolean>();
  for (const asset of assets) {
    if (!asset.sql) continue;
    const impacted: string[] = [];
    for (const table of removedTables) {
      if (sqlReferencesIdentifier(asset.sql, table)) {
        impacted.push(table);
      }
    }
    for (const { table, field } of removedFields) {
      if (sqlReferencesIdentifier(asset.sql, table) && sqlReferencesIdentifier(asset.sql, field)) {
        impacted.push(`${table}.${field}`);
      }
    }
    for (const [key, detail] of incompatibleTypeLabels.entries()) {
      const [table, field] = key.split('.');
      if (sqlReferencesIdentifier(asset.sql, table) && sqlReferencesIdentifier(asset.sql, field)) {
        impacted.push(`${key} (${detail})`);
      }
    }
    if (impacted.length > 0) {
      sqlAffected.push({
        id: asset.id,
        kind: asset.kind,
        title: asset.title,
        missing: [...new Set(impacted)],
        reason: 'Saved SQL references removed or incompatibly changed schema objects.'
      });
      continue;
    }

    if (options.verifyLiveSql) {
      if (!checkedSql.has(asset.sql)) {
        try {
          await verifyCustomSqlSource(dataSourceId, asset.sql);
          checkedSql.set(asset.sql, true);
        } catch {
          checkedSql.set(asset.sql, false);
        }
      }
      if (!checkedSql.get(asset.sql)) {
        sqlAffected.push({
          id: asset.id,
          kind: asset.kind,
          title: asset.title,
          reason: 'Saved SQL could not be prepared against the updated database schema.'
        });
      }
    }
  }

  if (sqlAffected.length > 0) {
    throw new SourceCompatibilityError(sqlAffected);
  }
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
