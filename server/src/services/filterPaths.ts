import type { Pool, RowDataPacket } from 'mysql2/promise';
import type { FilterPathBinding, WidgetRelation } from '../lib/widgetConfig.js';

type FilterPath = Pick<FilterPathBinding, 'direction' | 'relations'>;

export function relationKey({ fromTable, fromColumn, toTable, toColumn }: WidgetRelation) {
  return JSON.stringify([fromTable, fromColumn, toTable, toColumn]);
}

export function isFilterPathConnected(path: FilterPath, anchors: Set<string>, target: string) {
  const [first] = path.relations;
  if (!first || anchors.has(target)) return false;
  if (path.direction === 'reverse') {
    return path.relations.length === 1 && first.fromTable === target && anchors.has(first.toTable);
  }
  const visited = new Set(anchors);
  let table = first.fromTable;
  if (!anchors.has(table)) return false;
  for (const relation of path.relations) {
    if (relation.fromTable !== table || visited.has(relation.toTable)) return false;
    table = relation.toTable;
    visited.add(table);
  }
  return table === target;
}

// Two candidates suffice to detect an ambiguity. Visit each path separately so
// parallel foreign keys and paths that converge on one table remain distinct.
export function findRelatedFilterPaths(anchors: Set<string>, target: string, relations: WidgetRelation[]): FilterPath[] {
  const candidates: FilterPath[] = [];
  for (const relation of relations) {
    if (relation.fromTable === target && anchors.has(relation.toTable)) {
      candidates.push({ direction: 'reverse', relations: [relation] });
      if (candidates.length === 2) return candidates;
    }
  }

  const queue = [...anchors].map(table => ({ table, path: [] as WidgetRelation[] }));
  for (const { table, path } of queue) {
    for (const relation of relations) {
      if (relation.fromTable !== table || anchors.has(relation.toTable) || path.some(step => step.toTable === relation.toTable)) continue;
      const next = [...path, relation];
      if (relation.toTable === target) {
        candidates.push({ direction: 'forward', relations: next });
        if (candidates.length === 2) return candidates;
      } else if (next.length < 3) {
        queue.push({ table: relation.toTable, path: next });
      }
    }
  }
  return candidates;
}

// The catalog stores one column pair per relationship. MySQL knows which pairs
// belong to the same physical foreign key and rejects a partial path here.
export async function usesCompositeFilterKey(getPool: () => Promise<Pool>, relations: WidgetRelation[]) {
  if (!relations.length) return false;
  const tables = [...new Set(relations.map(relation => relation.fromTable))];
  const [parts] = await (await getPool()).query<Array<RowDataPacket & WidgetRelation>>({
    sql: `SELECT k.TABLE_NAME AS fromTable, k.COLUMN_NAME AS fromColumn,
                 k.REFERENCED_TABLE_NAME AS toTable, k.REFERENCED_COLUMN_NAME AS toColumn
          FROM information_schema.KEY_COLUMN_USAGE k
          JOIN (
            SELECT TABLE_SCHEMA, TABLE_NAME, CONSTRAINT_NAME
            FROM information_schema.KEY_COLUMN_USAGE
            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (?) AND REFERENCED_TABLE_NAME IS NOT NULL
            GROUP BY TABLE_SCHEMA, TABLE_NAME, CONSTRAINT_NAME HAVING COUNT(*) > 1
          ) compound ON k.TABLE_SCHEMA = compound.TABLE_SCHEMA AND k.TABLE_NAME = compound.TABLE_NAME
                    AND k.CONSTRAINT_NAME = compound.CONSTRAINT_NAME
          WHERE k.REFERENCED_TABLE_SCHEMA = DATABASE()`,
    values: [tables], timeout: 10000
  });
  const keys = new Set(parts.map(relationKey));
  return relations.some(relation => keys.has(relationKey(relation)));
}
