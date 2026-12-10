import { useId } from 'react';
import type { SameLineFilterGroup } from '@/lib/biTypes';
import type { SchemaModelMeta, TableRelationMeta } from '@/lib/types';

type RelatedEdge = SameLineFilterGroup['relation'];

function relationKey({ fromTable, fromColumn, toTable, toColumn }: RelatedEdge) {
  return JSON.stringify([fromTable, fromColumn, toTable, toColumn]);
}

function filterGroup({ fromTable, fromColumn, toTable, toColumn }: RelatedEdge): SameLineFilterGroup {
  return { relation: { fromTable, fromColumn, toTable, toColumn }, fields: [] };
}

interface SameLineFilterGroupsProps {
  groups: SameLineFilterGroup[];
  onChange: (groups: SameLineFilterGroup[]) => void;
  models: SchemaModelMeta[];
  relations: TableRelationMeta[];
  joinedTables: Set<string>;
}

export default function SameLineFilterGroups({ groups, onChange, models, relations, joinedTables }: SameLineFilterGroupsProps) {
  const id = useId();
  const visibleModels = models.filter(model => model.isVisible);
  const modelByTable = new Map(visibleModels.map(model => [model.name, model]));
  const options = relations.filter(relation =>
    joinedTables.has(relation.toTable) && !joinedTables.has(relation.fromTable) &&
    modelByTable.get(relation.toTable)?.fields.some(field => field.isVisible && field.name === relation.toColumn) &&
    modelByTable.get(relation.fromTable)?.fields.some(field => field.isVisible && field.name === relation.fromColumn)
  );
  if (!groups.length && !options.length) return null;

  const updateGroup = (index: number, group: SameLineFilterGroup) =>
    onChange(groups.map((current, position) => position === index ? group : current));

  return (
    <section className="space-y-3 rounded-xl border border-card-border bg-surface-subtle p-4">
      <h3 className="text-sm font-semibold text-text-main">Same-line filters</h3>
      <p id={`${id}-help`} className="text-xs text-text-muted">
        Choose at least two fields per group. Their active slicers and chart selections must match the same child row.
        Filters outside the group keep their current matching rules.
      </p>
      {groups.map((group, index) => {
        const selectedKey = relationKey(group.relation);
        const selectedRelation = options.find(option => relationKey(option) === selectedKey);
        const child = modelByTable.get(group.relation.fromTable);
        const fields = child?.fields.filter(field => field.isVisible) || [];
        return (
          <fieldset key={index} aria-describedby={`${id}-help`} className="min-w-0 space-y-2 rounded-lg border border-card-border p-3">
            <legend className="px-1 text-xs font-semibold text-text-main">Same-line group {index + 1}</legend>
            <label htmlFor={`${id}-relation-${index}`} className="block text-xs font-semibold text-text-main">Child relationship</label>
            <select
              id={`${id}-relation-${index}`}
              name={`same-line-relation-${index}`}
              value={selectedKey}
              onChange={event => {
                const relation = options.find(option => relationKey(option) === event.target.value);
                if (relation) updateGroup(index, filterGroup(relation));
              }}
              className="block min-h-12 w-full rounded-lg border border-card-border bg-card-bg px-3 text-sm text-text-main focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
            >
              {!selectedRelation && <option value={selectedKey} disabled>Saved relationship unavailable</option>}
              {options.map(relation => (
                <option key={relation.id} value={relationKey(relation)}>
                  {modelByTable.get(relation.fromTable)?.displayName} ({relation.fromColumn}) → {modelByTable.get(relation.toTable)?.displayName} ({relation.toColumn})
                </option>
              ))}
            </select>
            {selectedRelation && (
              <fieldset className="max-h-44 space-y-1 overflow-y-auto">
                <legend className="text-xs font-semibold text-text-main">Fields that must match together</legend>
                {fields.map(field => {
                  const fieldId = `${id}-${index}-${field.id}`;
                  const usedInAnotherGroup = groups.some((other, position) =>
                    position !== index && other.relation.fromTable === child?.name && other.fields.includes(field.name)
                  );
                  return (
                    <label key={field.id} htmlFor={fieldId} className="flex min-h-12 items-center gap-2 px-1 text-sm text-text-main">
                      <input
                        id={fieldId}
                        name={`same-line-fields-${index}`}
                        value={field.name}
                        type="checkbox"
                        checked={group.fields.includes(field.name)}
                        disabled={usedInAnotherGroup && !group.fields.includes(field.name)}
                        onChange={event => updateGroup(index, {
                          ...group,
                          fields: event.target.checked
                            ? [...group.fields, field.name]
                            : group.fields.filter(name => name !== field.name)
                        })}
                        className="size-4 accent-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
                      />
                      {field.displayName}
                    </label>
                  );
                })}
              </fieldset>
            )}
            <button
              type="button"
              aria-label={`Remove group ${index + 1}`}
              onClick={() => onChange(groups.filter((_, position) => position !== index))}
              className="min-h-12 rounded-lg px-2 text-xs font-semibold text-danger-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
            >
              Remove group
            </button>
          </fieldset>
        );
      })}
      {options.length > 0 && (
        <button
          type="button"
          onClick={() => onChange([...groups, filterGroup(options[0])])}
          className="min-h-12 rounded-lg border border-card-border px-3 text-xs font-semibold text-text-main hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
        >
          Add same-line group
        </button>
      )}
    </section>
  );
}
