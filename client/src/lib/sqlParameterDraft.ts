import type { SqlParameter } from './biTypes';

export function parseSqlParameterDraft(text: string): SqlParameter[] {
  try {
    const parsed: unknown = JSON.parse(text);
    if (Array.isArray(parsed)) return parsed;
  } catch {
    // Report the expected shape for both invalid JSON and non-list input.
  }
  throw new Error('Enter SQL parameter declarations as a JSON array.');
}

export function storedSqlParameterDraft(filtersJson?: string) {
  let metadata: unknown;
  try {
    metadata = JSON.parse(filtersJson || '[]');
  } catch {
    return filtersJson ?? '[]';
  }
  if (Array.isArray(metadata)) return '[]';
  if (metadata && typeof metadata === 'object' && 'sqlParameters' in metadata) {
    return JSON.stringify(metadata.sqlParameters ?? null, null, 2);
  }
  return 'null';
}

export function storedSqlTemplateRevisionId(filtersJson?: string) {
  try {
    const metadata: unknown = JSON.parse(filtersJson || '[]');
    if (metadata && typeof metadata === 'object' && 'sqlTemplateRevisionId' in metadata &&
        typeof metadata.sqlTemplateRevisionId === 'string') return metadata.sqlTemplateRevisionId;
  } catch {
    // The SQL parameter editor already exposes invalid stored JSON for repair.
  }
  return '';
}
