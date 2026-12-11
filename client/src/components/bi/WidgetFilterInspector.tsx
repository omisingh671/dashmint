import type { WidgetFilterContext, WidgetFilterTrace } from '@/lib/biTypes';

const sourceLabels: Record<WidgetFilterTrace['source'], string> = {
  page: 'Page filter',
  crossVisual: 'Chart selection',
  widget: 'Saved widget filter',
  measure: 'Reviewed measure',
  system: 'Query rule',
  sqlDefault: 'SQL default',
  search: 'Search'
};

const stageLabels: Record<WidgetFilterTrace['stage'], string> = {
  rows: 'Source rows before totals',
  relatedRows: 'Independent match on related rows',
  sameLine: 'Same-line match on related rows',
  asOf: 'Inventory snapshot selection',
  snapshotRows: 'Selected inventory rows before totals',
  sqlInput: 'Inside the authored SQL',
  sqlOutput: 'On rows returned by the authored SQL',
  previousPeriod: 'Previous comparison period'
};

const operatorLabels: Record<NonNullable<WidgetFilterTrace['operator']>, string> = {
  equals: 'equals',
  notEquals: 'does not equal',
  contains: 'contains',
  greaterThan: 'greater than',
  lessThan: 'less than',
  between: 'between',
  in: 'any of',
  isNull: 'is NULL',
  isNotNull: 'is present'
};

function formatValue(value: WidgetFilterTrace['value']): string {
  if (Array.isArray(value)) return value.map(formatValue).join(', ');
  if (value === null) return 'NULL';
  if (value === '') return 'Empty text';
  return String(value);
}

function describeValue(entry: WidgetFilterTrace) {
  if (entry.redacted) return 'Value visible to authors';
  if (entry.operator === 'isNull' || entry.operator === 'isNotNull') return operatorLabels[entry.operator];
  if (entry.operator === 'between') {
    if (entry.value !== undefined && entry.valueTo !== undefined) return `${formatValue(entry.value)} to ${formatValue(entry.valueTo)}`;
    if (entry.value !== undefined) return `From ${formatValue(entry.value)}`;
    if (entry.valueTo !== undefined) return `Through ${formatValue(entry.valueTo)}`;
  }
  if (entry.value === undefined) return undefined;
  const operator = entry.operator && operatorLabels[entry.operator];
  return operator ? `${operator} ${formatValue(entry.value)}` : formatValue(entry.value);
}

export default function WidgetFilterInspector({ title, context }: { title: string; context: WidgetFilterContext }) {
  return (
    <details className="shrink-0 rounded-lg border border-card-border bg-card-bg text-xs">
      <summary aria-label={`Filters used for ${title}`}
        className="cursor-pointer rounded-lg px-3 py-2 font-semibold text-text-main focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus">
        Filters used
      </summary>
      <div className="space-y-2 px-3 pb-3 text-text-muted">
        {context.businessDate && <p>{context.businessDate.role} · {context.businessDate.field}</p>}
        {context.entries.length === 0 && <p>No DashMint filters or parameters applied.</p>}
        {context.entries.length > 0 && (
          <ul className="divide-y divide-card-border">
            {context.entries.map((entry, index) => {
              const value = describeValue(entry);
              return (
                <li key={index} className="space-y-0.5 py-2 wrap-anywhere">
                  <p className="font-semibold text-text-main">
                    {entry.parameter ? `:${entry.parameter}` : entry.field || sourceLabels[entry.source]}
                    {value && <span className="font-normal">{' '}{value}</span>}
                  </p>
                  <p>
                    {sourceLabels[entry.source]} · {stageLabels[entry.stage]}
                    {entry.parameter && entry.field && ` · ${entry.field}${entry.boundary === 'from' ? ' start' : entry.boundary === 'to' ? ' end' : ''}`}
                    {entry.output && ` · Output ${entry.output}`}
                  </p>
                  {entry.path && <p>{entry.path.join(' / ')}</p>}
                </li>
              );
            })}
          </ul>
        )}
        {context.authoredSql && <p>The saved SQL can also contain conditions written by its author.</p>}
      </div>
    </details>
  );
}
