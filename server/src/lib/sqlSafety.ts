/**
 * Strict Read-Only SQL Validator for Super Admin custom SELECT queries.
 * Blocks stacked statements, non-SELECT entrypoints, file/system routines,
 * and all DDL/DML keywords outside string literals and backtick identifiers.
 */

const FORBIDDEN_KEYWORDS = new Set([
  'INSERT',
  'UPDATE',
  'DELETE',
  'DROP',
  'ALTER',
  'TRUNCATE',
  'CREATE',
  'REPLACE',
  'RENAME',
  'GRANT',
  'REVOKE',
  'LOCK',
  'UNLOCK',
  'CALL',
  'DO',
  'SET',
  'USE',
  'SHOW',
  'DESCRIBE',
  'EXPLAIN',
  'HANDLER',
  'LOAD',
  'OUTFILE',
  'DUMPFILE',
  'LOAD_FILE',
  'SLEEP',
  'BENCHMARK',
  'PREPARE',
  'EXECUTE',
  'DEALLOCATE',
  'FLUSH',
  'PURGE',
  'RESET',
  'START',
  'BEGIN',
  'COMMIT',
  'ROLLBACK',
  'SAVEPOINT',
  'XA',
  'SHUTDOWN',
  'KILL',
  'INSTALL',
  'UNINSTALL',
  'ANALYZE',
  'OPTIMIZE',
  'REPAIR'
]);

/**
 * Strips SQL comments outside quotes and collects top-level keywords + detects semicolons.
 */
function scanSqlTokens(rawSql: string): {
  strippedSql: string;
  keywords: string[];
  hasInternalSemicolon: boolean;
  namedSlots: Array<{ name: string; start: number; end: number }>;
  hasPositionalSlot: boolean;
} {
  let out = '';
  let quote: "'" | '"' | '`' | null = null;
  let hasInternalSemicolon = false;

  const len = rawSql.length;
  let i = 0;

  // Strip comments and check for multiple statements outside quoted spans
  while (i < len) {
    const ch = rawSql[i];
    const next = i + 1 < len ? rawSql[i + 1] : '';

    if (quote) {
      out += ch;
      if (ch === '\\' && quote !== '`' && i + 1 < len) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === quote) {
        if (next === quote) {
          out += next;
          i += 2;
          continue;
        }
        quote = null;
      }
      i++;
      continue;
    }

    // Enter quotes/backticks
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      out += ch;
      i++;
      continue;
    }

    // Block comment /* ... */
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < len && !(rawSql[i] === '*' && rawSql[i + 1] === '/')) {
        i++;
      }
      i += 2;
      out += ' ';
      continue;
    }

    // Line comment -- ... or # ...
    if ((ch === '-' && next === '-') || ch === '#') {
      while (i < len && rawSql[i] !== '\n') {
        i++;
      }
      out += ' ';
      continue;
    }

    out += ch;
    i++;
  }

  let trimmed = out.trim();
  if (trimmed.endsWith(';')) {
    trimmed = trimmed.slice(0, -1).trim();
  }

  // Re-scan trimmed SQL outside quotes to detect semicolons & extract bare keywords
  const keywords: string[] = [];
  const namedSlots: Array<{ name: string; start: number; end: number }> = [];
  let hasPositionalSlot = false;
  quote = null;
  let curWord = '';

  const flushWord = () => {
    if (curWord) {
      keywords.push(curWord.toUpperCase());
      curWord = '';
    }
  };

  for (let j = 0; j < trimmed.length; j++) {
    const ch = trimmed[j];
    const next = j + 1 < trimmed.length ? trimmed[j + 1] : '';

    if (quote) {
      if (ch === '\\' && quote !== '`' && j + 1 < trimmed.length) {
        j++;
        continue;
      }
      if (ch === quote) {
        if (next === quote) {
          j++;
          continue;
        }
        quote = null;
      }
      continue;
    }

    if (ch === "'" || ch === '"' || ch === '`') {
      flushWord();
      quote = ch;
      continue;
    }

    if (ch === ';') {
      hasInternalSemicolon = true;
      flushWord();
      continue;
    }

    if (ch === '?') hasPositionalSlot = true;
    if (ch === ':' && /[A-Za-z_]/.test(next)) {
      const name = /^[A-Za-z_][A-Za-z0-9_]*/.exec(trimmed.slice(j + 1))![0];
      flushWord();
      namedSlots.push({ name, start: j, end: j + name.length + 1 });
      j += name.length;
      continue;
    }

    if (/[A-Za-z0-9_$]/.test(ch)) {
      curWord += ch;
    } else {
      flushWord();
    }
  }
  flushWord();

  return { strippedSql: trimmed, keywords, hasInternalSemicolon, namedSlots, hasPositionalSlot };
}

/**
 * Validates that rawSql is a single, read-only SELECT (or CTE WITH ... SELECT) query.
 * Throws a descriptive Error if any unsafe construct is present.
 */
export function analyseReadOnlySql(rawSql: string) {
  if (!rawSql || typeof rawSql !== 'string' || !rawSql.trim()) {
    throw new Error('SQL query cannot be empty.');
  }

  if (rawSql.length > 15000) {
    throw new Error('SQL query exceeds maximum allowed length (15,000 characters).');
  }

  const parsed = scanSqlTokens(rawSql);
  const { strippedSql, keywords, hasInternalSemicolon } = parsed;

  if (!strippedSql || keywords.length === 0) {
    throw new Error('SQL query cannot be empty.');
  }

  if (hasInternalSemicolon) {
    throw new Error('Multiple SQL statements are not allowed. Enter a single SELECT query.');
  }

  const firstKw = keywords[0];
  if (firstKw !== 'SELECT' && firstKw !== 'WITH') {
    throw new Error(`Only SELECT queries are permitted (found "${firstKw}").`);
  }

  if (firstKw === 'WITH' && !keywords.includes('SELECT')) {
    throw new Error('CTE query must end with a SELECT statement.');
  }

  for (const kw of keywords) {
    if (FORBIDDEN_KEYWORDS.has(kw)) {
      throw new Error(`Unsafe SQL keyword "${kw}" is blocked. Only read-only SELECT queries are allowed.`);
    }
  }

  // Block INTO OUTFILE / INTO DUMPFILE / FOR UPDATE / LOCK IN SHARE MODE
  if (/\bINTO\s+(OUTFILE|DUMPFILE)\b/i.test(strippedSql)) {
    throw new Error('Writing query output to files is blocked.');
  }
  if (/\bFOR\s+UPDATE\b/i.test(strippedSql) || /\bLOCK\s+IN\s+SHARE\s+MODE\b/i.test(strippedSql)) {
    throw new Error('Row-locking clauses (FOR UPDATE / LOCK IN SHARE MODE) are blocked.');
  }

  return parsed;
}

export function assertSafeReadOnlySelectSql(rawSql: string): string {
  return analyseReadOnlySql(rawSql).strippedSql;
}
