import prisma from '../lib/prisma.js';
import { sqlParametersSchema, SqlParameterError, type SqlParameters } from '../lib/sqlParameters.js';
import { assertSafeReadOnlySelectSql } from '../lib/sqlSafety.js';

// Bindings belong to saved visuals. Comparing the declarations keeps the
// template's names, types and defaults fixed while a page supplies inputs.
function parameterContract(parameters: SqlParameters) {
  return JSON.stringify(parameters.map(({ name, type, nullable, defaultValue }) =>
    ({ name, type, nullable: nullable ?? false, defaultValue })).sort((a, b) => a.name.localeCompare(b.name)));
}

export async function verifySqlTemplatePin(dataSourceId: string, statement: string, parameters: SqlParameters | undefined, revisionId?: string) {
  if (!revisionId) return;
  const revision = await prisma.sqlTemplateRevision.findFirst({ where: { id: revisionId, dataSourceId } });
  if (!revision) throw new SqlParameterError('The SQL template revision is unavailable for the connected source.');
  const declared = sqlParametersSchema.safeParse(revision.parameters);
  if (!declared.success || assertSafeReadOnlySelectSql(statement) !== revision.statement ||
      parameterContract(parameters ?? []) !== parameterContract(declared.data)) {
    throw new SqlParameterError('The SQL or parameter defaults differ from the pinned template. Select a revision or detach the template.');
  }
}
