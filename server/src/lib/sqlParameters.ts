import { z } from 'zod';
import { analyseReadOnlySql } from './sqlSafety.js';

const nameSchema = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,47}$/);
export const sqlParametersSchema = z.array(z.object({
  name: nameSchema,
  type: z.enum(['text', 'date', 'integer', 'decimal', 'boolean']),
  nullable: z.boolean().optional(),
  defaultValue: z.union([z.string().max(2000), z.boolean(), z.null()]).optional(),
  binding: z.object({ table: z.string().min(1).max(64), field: z.string().min(1).max(64), part: z.enum(['value', 'from', 'to']) }).strict().optional()
}).strict()).max(24).refine(items => new Set(items.map(item => item.name)).size === items.length, 'Parameter names must be unique.');

export type SqlParameters = z.infer<typeof sqlParametersSchema>;
type Parameter = SqlParameters[number];
type BoundValue = string | null;

export class SqlParameterError extends Error {}

const expression: Record<Parameter['type'], string> = {
  text: '?', date: 'CAST(? AS DATE)', integer: 'CAST(? AS SIGNED)', decimal: 'CAST(? AS DECIMAL(65,30))', boolean: 'CAST(? AS UNSIGNED)'
};

function parseValue(parameter: Parameter, value: unknown): BoundValue {
  if (value === undefined) throw new SqlParameterError(`Provide a value for :${parameter.name}.`);
  if (value === null && parameter.nullable) return null;
  if (parameter.type === 'boolean') {
    if (value === true || value === 'true') return '1';
    if (value === false || value === 'false') return '0';
  }
  if (typeof value === 'string') {
    if (parameter.type === 'text' && value.length <= 2000) return value;
    if (parameter.type === 'date' && z.string().date().safeParse(value).success && value >= '1000-01-01') return value;
    if (parameter.type === 'decimal' && /^-?\d{1,35}(?:\.\d{1,30})?$/.test(value)) return value;
    if (parameter.type === 'integer' && /^-?\d{1,19}$/.test(value)) {
      const integer = BigInt(value);
      if (integer >= -(2n ** 63n) && integer < 2n ** 63n) return value;
    }
  }
  throw new SqlParameterError(`:${parameter.name} needs a valid ${parameter.type} value.`);
}

export function compileSqlParameters(rawSql: string, parameters: SqlParameters = [], overrides: Record<string, unknown> = {}) {
  const parsed = analyseReadOnlySql(rawSql);
  if (parsed.hasPositionalSlot) throw new SqlParameterError('Use declared named parameters instead of positional slots.');
  const slots = new Set(parsed.namedSlots.map(slot => slot.name));
  const declared = new Map(parameters.map(parameter => [parameter.name, parameter]));
  if (parsed.namedSlots.length > 96) throw new SqlParameterError('Use at most 96 parameter occurrences in one query.');
  for (const name of [...declared.keys(), ...Object.keys(overrides)]) {
    if (!slots.has(name)) throw new SqlParameterError(`:${name} is not used in the SQL statement.`);
  }
  const parts: string[] = [];
  const values: BoundValue[] = [];
  let cursor = 0;
  for (const slot of parsed.namedSlots) {
    const parameter = declared.get(slot.name);
    if (!parameter) throw new SqlParameterError(`Declare the type and value source for :${slot.name}.`);
    parts.push(parsed.strippedSql.slice(cursor, slot.start), expression[parameter.type]);
    values.push(parseValue(parameter, Object.hasOwn(overrides, slot.name) ? overrides[slot.name] : parameter.defaultValue));
    cursor = slot.end;
  }
  parts.push(parsed.strippedSql.slice(cursor));
  return { sql: parts.join(''), values };
}

export function readReportSqlParameters(filtersJson: string): SqlParameters {
  const metadata: unknown = JSON.parse(filtersJson || '[]');
  if (Array.isArray(metadata)) return [];
  const parsed = z.object({ sqlParameters: sqlParametersSchema }).strict().safeParse(metadata);
  if (!parsed.success || parsed.data.sqlParameters.some(parameter => parameter.binding)) {
    throw new SqlParameterError('Review the saved SQL parameters. Standalone reports use stored values.');
  }
  return parsed.data.sqlParameters;
}

export function bindWidgetSqlParameters<T extends { table: string; field: string; operator: string; value?: unknown; valueTo?: unknown }>(
  parameters: SqlParameters, filters: T[]
) {
  const values: Record<string, unknown> = Object.create(null);
  const consumed = new Set<T>();
  for (const parameter of parameters) {
    const binding = parameter.binding;
    if (!binding) continue;
    const matches = filters.filter(filter => filter.table === binding.table && filter.field === binding.field);
    if (!matches.length) continue;
    const filter = matches[0];
    if (matches.length > 1) throw new SqlParameterError(`Multiple active filters match :${parameter.name}.`);
    if (binding.part === 'value' && filter.operator === 'equals') values[parameter.name] = filter.value;
    else if (binding.part === 'value' && filter.operator === 'in' && Array.isArray(filter.value) && filter.value.length === 1) values[parameter.name] = filter.value[0];
    else if (parameter.type === 'date' && filter.operator === 'between' && binding.part !== 'value') {
      values[parameter.name] = binding.part === 'from' ? filter.value : filter.valueTo;
    } else throw new SqlParameterError(`The active filter for :${parameter.name} needs one selected value or its declared date boundary.`);
    consumed.add(filter);
  }
  return { values, remaining: filters.filter(filter => !consumed.has(filter)) };
}
