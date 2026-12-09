'use client';

import { createContext, useContext, useEffect, useState } from 'react';

export function pinnedSourcesKey(userId: string): string {
  return `dashmint.pinnedSources.v1:${userId}`;
}

export function parsePinnedSources(value: string | null): string[] {
  try {
    const parsed: unknown = value === null ? null : JSON.parse(value);
    return Array.isArray(parsed)
      ? [...new Set(parsed.filter((id): id is string => typeof id === 'string' && id.length > 0))]
      : [];
  } catch {
    return [];
  }
}

export function toggleSourcePin(ids: string[], sourceId: string): string[] {
  return ids.includes(sourceId) ? ids.filter(id => id !== sourceId) : [...ids, sourceId];
}

export function usePinnedSourcePreference(userId: string) {
  const key = pinnedSourcesKey(userId);
  const [state, setState] = useState<{ key: string; ids: string[] } | null>(null);

  useEffect(() => {
    const sync = (event?: StorageEvent) => {
      if (event && event.key !== key && event.key !== null) return;
      try {
        setState({ key, ids: parsePinnedSources(window.localStorage.getItem(key)) });
      } catch {
        setState({ key, ids: [] });
      }
    };
    sync();
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [key]);

  const ready = state?.key === key;
  const ids = ready ? state.ids : [];

  return {
    ids,
    ready,
    toggle(sourceId: string) {
      if (!ready) return;
      const next = toggleSourcePin(ids, sourceId);
      setState({ key, ids: next });
      try {
        window.localStorage.setItem(key, JSON.stringify(next));
      } catch {
        // Keep the pin usable for the current visit when storage is blocked.
      }
    }
  };
}

export const PinnedSourcesContext = createContext<ReturnType<typeof usePinnedSourcePreference> | null>(null);
export const usePinnedSources = () => useContext(PinnedSourcesContext);
