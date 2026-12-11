import type { Prisma } from '@prisma/client';
import { widgetQueryConfigSchema, type WidgetRelation } from '../lib/widgetConfig.js';
import { verifyCustomSqlSource } from './customSql.js';
import { relationKey } from './filterPaths.js';
import { readReportSqlInputs, type SqlParameters } from '../lib/sqlParameters.js';

type FieldRef = { table: string; field?: string };
type SourceModel = { name: string; isVisible?: boolean; fields: { name: string; type?: string; isVisible?: boolean }[] };
type Asset = {
  kind: 'report' | 'widget' | 'page';
  id: string;
  title: string;
  refs: FieldRef[];
  sql?: string;
  sqlParameters?: SqlParameters;
  sqlTemplateRevisionId?: string;
  reportSqlMetadata?: string;
  filterRelations?: WidgetRelation[];
};
type Conflict = Pick<Asset, 'kind' | 'id' | 'title'> & { missing?: string[]; reason?: string };

export interface SourceRefreshOptions {
  verifyLiveSql?: boolean;
  verifySql?: (sql: string, parameters?: SqlParameters, sqlTemplateRevisionId?: string) => Promise<void>;
  verifyFields?: (table: string, fields: string[]) => Promise<void>;
}

function typeCategory(rawType?: string) {
  if (!rawType) return null;
  const t = rawType.toLowerCase().trim();
  if (t === 'boolean' || t === 'bool' || t === 'tinyint(1)') return 'boolean';
  if (['date', 'datetime', 'timestamp', 'time', 'year'].some(k => t.includes(k))) return 'date';
  if (/^(float|double|real)\b/.test(t)) return 'approximate numeric';
  if (/^(int|integer|bigint|smallint|mediumint|tinyint|decimal|numeric)\b/.test(t)) return 'exact numeric';
  if (['blob', 'binary', 'varbinary', 'bytes'].some(k => t.includes(k))) return 'binary';
  return 'text';
}

function compareFieldTypes(current: SourceModel[], candidate: SourceModel[]) {
  const originalTypes = new Map<string, string | undefined>(current.filter(m => m.isVisible !== false).flatMap(model =>
    model.fields.filter(field => field.isVisible !== false)
      .map(field => [`${model.name}.${field.name}`, field.type] as const)
  ));
  const changes = new Map<string, string>();
  for (const model of candidate.filter(m => m.isVisible !== false)) {
    for (const field of model.fields.filter(f => f.isVisible !== false)) {
      const key = `${model.name}.${field.name}`;
      const oldType = originalTypes.get(key);
      if (oldType && field.type && typeCategory(oldType) !== typeCategory(field.type)) {
        changes.set(key, `type changed from ${oldType} to ${field.type}`);
      }
    }
  }
  return changes;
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
      assets.push({ kind: 'report', id: report.id, title: report.name, refs, sql: report.customSql || undefined, reportSqlMetadata: report.filtersJson });
    }
    for (const page of dashboard.pages) {
      assets.push({ kind: 'page', id: page.id, title: page.name, refs: readList<FieldRef>(page.slicersJson) });
      for (const widget of page.widgets) {
        const parsed = widgetQueryConfigSchema.safeParse(parseJson(widget.queryConfigJson));
        if (!parsed.success) continue;
        const query = parsed.data;
        const aliases = [...(query.dimensions || []), ...(query.metrics || [])];
        const pathBindings = query.filterPathBindings ?? [];
        const filterRelations = [
          ...(query.sameLineFilterGroups ?? []).map(group => group.relation),
          ...pathBindings.flatMap(binding => binding.relations)
        ];
        const refs = query.customSql?.trim() ? [
          ...(query.sqlParameters ?? []).flatMap(parameter => parameter.binding ? [parameter.binding] : [])
        ] : [
          { table: query.baseTable },
          ...aliases,
          ...(query.filters || []),
          ...(query.joins || []).flatMap(join => joinRefs(query.baseTable, join)),
          ...filterRelations.flatMap(relation => [
            { table: relation.fromTable, field: relation.fromColumn },
            { table: relation.toTable, field: relation.toColumn }
          ]),
          ...(query.sameLineFilterGroups ?? []).flatMap(({ relation, fields }) => fields.map(field => ({ table: relation.fromTable, field }))),
          ...pathBindings.map(({ table, field }) => ({ table, field })),
          ...(query.dateField ? [query.dateField] : []),
          ...(!aliases.some(column => column.key === query.sortBy) ? sortRef(query.sortBy) : [])
        ];
        assets.push({
          kind: 'widget', id: widget.id, title: widget.title, refs, sql: query.customSql?.trim() || undefined,
          sqlParameters: query.sqlParameters,
          sqlTemplateRevisionId: query.sqlTemplateRevisionId,
          filterRelations
        });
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
  options: SourceRefreshOptions = {}
) {
  const current = catalog(currentModels);
  const scanned = catalog(scannedModels);

  const removedTables: string[] = [];
  const removedFields: Array<{ table: string; field: string }> = [];
  const incompatibleTypeLabels = compareFieldTypes(currentModels, scannedModels);
  const verifySql = options.verifySql ?? (options.verifyLiveSql
    ? (sql: string, parameters?: SqlParameters, id?: string) => verifyCustomSqlSource(dataSourceId, sql, undefined, parameters, id)
    : undefined);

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
    }
  }

  if (removedTables.length === 0 && removedFields.length === 0 && incompatibleTypeLabels.size === 0 && !verifySql && !options.verifyFields) {
    return;
  }

  const assets = await savedAssets(tx, { dataSourceId });
  checkReferences(
    assets,
    ref => hasField(current, ref) && !hasField(scanned, ref),
    incompatibleTypeLabels
  );

  const affected: Conflict[] = [];
  const checkedSql = new Map<string, boolean>();
  const checkedFields = new Map<string, boolean>();
  for (const asset of assets) {
    if (!asset.sql) {
      if (!options.verifyFields) continue;
      const tables = new Map<string, Set<string>>();
      for (const ref of asset.refs) {
        const fields = tables.get(ref.table) ?? new Set<string>();
        if (ref.field) fields.add(ref.field);
        tables.set(ref.table, fields);
      }
      const inaccessible: string[] = [];
      for (const [table, fields] of tables) {
        const columns = [...fields].sort();
        const key = JSON.stringify([table, columns]);
        if (!checkedFields.has(key)) {
          try {
            await options.verifyFields(table, columns);
            checkedFields.set(key, true);
          } catch {
            checkedFields.set(key, false);
          }
        }
        if (!checkedFields.get(key)) inaccessible.push(table);
      }
      if (inaccessible.length) affected.push({ id: asset.id, kind: asset.kind, title: asset.title, missing: inaccessible, reason: 'The proposed connection cannot read saved fields.' });
      continue;
    }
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
      affected.push({
        id: asset.id,
        kind: asset.kind,
        title: asset.title,
        missing: [...new Set(impacted)],
        reason: 'Saved SQL references removed or incompatibly changed schema objects.'
      });
      continue;
    }

    if (verifySql) {
      const key = sqlAssetKey(asset);
      if (!checkedSql.has(key)) {
        try {
          const { parameters, sqlTemplateRevisionId } = sqlAssetInputs(asset);
          await verifySql(asset.sql, parameters, sqlTemplateRevisionId);
          checkedSql.set(key, true);
        } catch {
          checkedSql.set(key, false);
        }
      }
      if (!checkedSql.get(key)) {
        affected.push({
          id: asset.id,
          kind: asset.kind,
          title: asset.title,
          reason: 'Saved SQL could not be prepared against the updated database schema.'
        });
      }
    }
  }

  if (affected.length > 0) {
    throw new SourceCompatibilityError(affected);
  }
}

export async function checkSourceReplacement(tx: Prisma.TransactionClient, dashboardId: string, dataSourceId: string) {
  const assets = await savedAssets(tx, { id: dashboardId });
  const dashboard = await tx.dashboard.findUnique({ where: { id: dashboardId }, select: { dataSourceId: true } });
  const select = { name: true, isVisible: true, fields: { select: { name: true, type: true, isVisible: true } } } as const;
  const [original, replacement] = await Promise.all([
    dashboard?.dataSourceId ? tx.schemaModel.findMany({ where: { dataSourceId: dashboard.dataSourceId }, select }) : [],
    tx.schemaModel.findMany({ where: { dataSourceId }, select })
  ]);
  const candidate = catalog(replacement);
  checkReferences(assets, ref => !hasField(candidate, ref), compareFieldTypes(original, replacement));

  const checked = new Map<string, boolean>();
  const affected: Conflict[] = [];
  const boundAssets = assets.filter(asset => asset.filterRelations?.length);
  if (boundAssets.length) {
    const relations = await tx.tableRelation.findMany({ where: { dataSourceId } });
    const candidateRelations = new Set(relations.map(relationKey));
    for (const { id, kind, title, filterRelations } of boundAssets) {
      if (filterRelations?.some(relation => !candidateRelations.has(relationKey(relation)))) {
        affected.push({ id, kind, title, reason: 'The selected source is missing a saved filter relationship.' });
      }
    }
  }
  for (const asset of assets) {
    const { sql, id, kind, title } = asset;
    if (!sql) continue;
    const key = sqlAssetKey(asset);
    if (!checked.has(key)) {
      try {
        const { parameters, sqlTemplateRevisionId } = sqlAssetInputs(asset);
        await verifyCustomSqlSource(dataSourceId, sql, undefined, parameters, sqlTemplateRevisionId);
        checked.set(key, true);
      } catch {
        checked.set(key, false);
      }
    }
    if (!checked.get(key)) affected.push({ id, kind, title, reason: 'Saved SQL could not be prepared on the selected source.' });
  }
  if (affected.length) throw new SourceCompatibilityError(affected);
}

function sqlAssetInputs(asset: Asset) {
  return asset.kind === 'report' ? readReportSqlInputs(asset.reportSqlMetadata ?? '[]') :
    { parameters: asset.sqlParameters, sqlTemplateRevisionId: asset.sqlTemplateRevisionId };
}

function sqlAssetKey(asset: Asset) {
  return JSON.stringify([asset.sql, asset.reportSqlMetadata, asset.sqlParameters, asset.sqlTemplateRevisionId]);
}
