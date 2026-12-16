'use client';

import { useCallback, useEffect, useState } from 'react';
import type { SqlParameter } from './biTypes';

const TECHNICAL_MODE_KEY = 'dashmint:technical-mode';
const TECHNICAL_MODE_EVENT = 'dashmint:technical-mode-changed';

export function readTechnicalMode(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(TECHNICAL_MODE_KEY) === '1';
  } catch {
    return false;
  }
}

export function writeTechnicalMode(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(TECHNICAL_MODE_KEY, enabled ? '1' : '0');
    window.dispatchEvent(new CustomEvent<boolean>(TECHNICAL_MODE_EVENT, { detail: enabled }));
  } catch {
    // Ignore storage quota or privacy-mode errors
  }
}

export function useTechnicalMode(): [boolean, (next: boolean | ((prev: boolean) => boolean)) => void] {
  const [enabled, setEnabled] = useState<boolean>(() => readTechnicalMode());

  useEffect(() => {
    const sync = () => setEnabled(readTechnicalMode());
    const onCustom = (event: Event) => {
      const detail = (event as CustomEvent<boolean>).detail;
      if (typeof detail === 'boolean') setEnabled(detail);
      else sync();
    };
    window.addEventListener('storage', sync);
    window.addEventListener(TECHNICAL_MODE_EVENT, onCustom);
    return () => {
      window.removeEventListener('storage', sync);
      window.removeEventListener(TECHNICAL_MODE_EVENT, onCustom);
    };
  }, []);

  const update = useCallback((next: boolean | ((prev: boolean) => boolean)) => {
    const current = readTechnicalMode();
    const resolved = typeof next === 'function' ? next(current) : next;
    writeTechnicalMode(resolved);
    setEnabled(resolved);
  }, []);

  return [enabled, update];
}

function convertPositionalParamsToNamed(sql: string, rawParams: unknown[]): {
  sql: string;
  parameters: SqlParameter[];
} {
  if (!rawParams.length) return { sql, parameters: [] };
  const parameters: SqlParameter[] = [];
  let idx = 0;
  let out = '';
  let quote: "'" | '"' | '`' | null = null;

  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (quote) {
      out += ch;
      if (ch === '\\' && i + 1 < sql.length) {
        out += sql[i + 1];
        i++;
      } else if (ch === quote) {
        if (quote === "'" && sql[i + 1] === "'") {
          out += "'";
          i++;
        } else {
          quote = null;
        }
      }
      continue;
    }

    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      out += ch;
      continue;
    }

    if (ch === '?' && idx < rawParams.length) {
      const val = rawParams[idx];
      idx++;
      const name = `param_${idx}`;
      const type: SqlParameter['type'] =
        typeof val === 'boolean'
          ? 'boolean'
          : typeof val === 'number'
            ? Number.isInteger(val)
              ? 'integer'
              : 'decimal'
            : typeof val === 'string' && /^\d{4}-\d{2}-\d{2}/.test(val)
              ? 'date'
              : 'text';
      parameters.push({
        name,
        type,
        defaultValue:
          val == null
            ? ''
            : typeof val === 'boolean' || typeof val === 'string'
              ? val
              : typeof val === 'number'
                ? String(val)
                : JSON.stringify(val)
      });
      out += `:${name}`;
      continue;
    }

    out += ch;
  }

  return { sql: out, parameters };
}

export function writeWidgetSqlStudioHandoff(
  dashboardId: string,
  payload: { title: string; sql: string; parameters?: unknown[] }
): void {
  if (typeof window === 'undefined') return;
  try {
    const draftKey = `dashmint:report-draft:${dashboardId}`;
    const rawParams = Array.isArray(payload.parameters) ? payload.parameters : [];
    const alreadyNamed = rawParams.every(
      item => Boolean(item && typeof item === 'object' && 'name' in item && 'type' in item)
    );
    const converted = alreadyNamed
      ? {
          sql: payload.sql,
          parameters: rawParams as SqlParameter[]
        }
      : convertPositionalParamsToNamed(payload.sql, rawParams);

    window.sessionStorage.setItem(
      draftKey,
      JSON.stringify({
        kind: 'new',
        builderMode: 'sql',
        reportName: '',
        reportDescription: '',
        reportBaseTable: '',
        reportJoins: [],
        reportSelectedColumns: [],
        reportColumnAliases: {},
        reportColumnFunctions: {},
        reportDefaultSortColumn: '',
        reportDefaultSortOrder: 'ASC',
        reportFilters: [],
        selectedPresetId: '',
        sqlName: payload.title ? `${payload.title} (SQL)` : 'Widget SQL Draft',
        sqlDescription: 'Forked from widget SQL inspector',
        sqlText: converted.sql,
        sqlParametersText: JSON.stringify(converted.parameters, null, 2),
        sqlTemplateRevisionId: '',
        sqlDirty: true
      })
    );
    window.dispatchEvent(new CustomEvent<string>('dashmint:report-draft-updated', { detail: dashboardId }));
  } catch {
    // Ignore storage errors
  }
}
