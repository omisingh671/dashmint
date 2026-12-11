import { SchemaModelMeta } from '@/lib/types';
import { ReportPreset } from '@/lib/presets';

export interface ReportJoinItem {
  type: 'LEFT' | 'INNER';
  fromTable?: string;
  relatedTable: string;
  fromColumn: string;
  toColumn: string;
}

export interface ReportFilterItem {
  table: string;
  field: string;
  operator: 'equals' | 'contains' | 'greaterThan' | 'lessThan';
  value: string;
}

export type ReportFilterDraft = Omit<ReportFilterItem, 'operator' | 'value'> & {
  operator: string;
  value: unknown;
};

export function readReportFilterDrafts(input: unknown): ReportFilterDraft[] {
  // A malformed definition becomes a draft row that the author can repair or remove.
  const entries = Array.isArray(input) ? input : [input];
  return entries.map((entry: unknown) => {
    const fields = entry && typeof entry === 'object' ? entry as Partial<ReportFilterDraft> : {};
    return {
      table: typeof fields.table === 'string' ? fields.table : '',
      field: typeof fields.field === 'string' ? fields.field : '',
      operator: typeof fields.operator === 'string' ? fields.operator : '',
      value: fields.value
    };
  });
}

export interface ReportColumnItem {
  measureRevisionId?: string;
  table: string;
  field: string;
  alias: string;
  function?: string;
}

export interface ReportRecord {
  id: string;
  dashboardId: string;
  name: string;
  description?: string | null;
  baseTable: string;
  customSql?: string | null;
  columnsJson: string;
  joinsJson: string;
  filtersJson: string;
  defaultSortColumn?: string | null;
  defaultSortOrder?: string | null;
}

export interface ReportSuggestionItem {
  id: string;
  name: string;
  description: string;
  baseTable: string;
  joins: ReportJoinItem[];
  columns: ReportColumnItem[];
  filters: ReportFilterItem[];
  defaultSortColumn?: string;
  defaultSortOrder?: string;
}

export interface ReportAssignmentRecord {
  id: string;
  userId: string;
  reportId: string;
  canExport: boolean;
}

export function autoMapPreset(preset: ReportPreset, schemaModels: SchemaModelMeta[]) {
  const tableMap: Record<string, string> = {};
  const columnMap: Record<string, string> = {};

  const existingTables = schemaModels.filter(m => m.isVisible).map(m => m.name);

  const findMatchingTable = (presetTable: string) => {
    const pt = presetTable.toLowerCase();

    const exact = existingTables.find(t => t.toLowerCase() === pt);
    if (exact) return exact;

    const singularOrPlural = existingTables.find(t => {
      const tn = t.toLowerCase();
      if (tn.endsWith('s') && tn.slice(0, -1) === pt) return true;
      if (pt.endsWith('s') && pt.slice(0, -1) === tn) return true;
      if (tn.endsWith('ies') && tn.slice(0, -3) + 'y' === pt) return true;
      if (pt.endsWith('ies') && pt.slice(0, -3) + 'y' === tn) return true;
      return false;
    });
    if (singularOrPlural) return singularOrPlural;

    const substring = existingTables.find(t => t.toLowerCase().includes(pt) || pt.includes(t.toLowerCase()));
    if (substring) return substring;

    return existingTables[0] || '';
  };

  const findMatchingColumn = (actualTable: string, presetColumn: string) => {
    const model = schemaModels.find(m => m.name === actualTable);
    if (!model) return '';

    const pc = presetColumn.toLowerCase();
    const fields = model.fields?.filter(f => f.isVisible) || [];
    const fieldNames = fields.map(f => f.name);

    const exact = fieldNames.find(f => f.toLowerCase() === pc);
    if (exact) return exact;

    const fuzzy = fieldNames.find(f => {
      const fn = f.toLowerCase();
      if (fn.includes(pc) || pc.includes(fn)) return true;
      if (pc === 'totalminor' && (fn.includes('amount') || fn.includes('total') || fn.includes('price') || fn.includes('minor'))) return true;
      if (pc === 'name' && (fn.includes('fullname') || fn.includes('displayname') || fn.includes('username') || fn.includes('title'))) return true;
      if (pc === 'id' && (fn === 'id' || fn === '_id' || fn.includes('uuid'))) return true;
      return false;
    });
    if (fuzzy) return fuzzy;

    return fieldNames[0] || '';
  };

  tableMap[preset.baseTable] = findMatchingTable(preset.baseTable);

  preset.joins.forEach(j => {
    tableMap[j.relatedTable] = findMatchingTable(j.relatedTable);
  });

  preset.columns.forEach(c => {
    const mappedTable = tableMap[c.table];
    columnMap[`${c.table}.${c.field}`] = mappedTable ? findMatchingColumn(mappedTable, c.field) : '';
  });

  preset.filters.forEach(f => {
    const mappedTable = tableMap[f.table];
    columnMap[`${f.table}.${f.field}`] = mappedTable ? findMatchingColumn(mappedTable, f.field) : '';
  });

  preset.joins.forEach(j => {
    const mappedFromTable = tableMap[preset.baseTable] || preset.baseTable;
    const mappedToTable = tableMap[j.relatedTable] || j.relatedTable;

    columnMap[`${preset.baseTable}.${j.fromColumn}`] = findMatchingColumn(mappedFromTable, j.fromColumn);
    columnMap[`${j.relatedTable}.${j.toColumn}`] = findMatchingColumn(mappedToTable, j.toColumn);
  });

  return { tableMap, columnMap };
}
