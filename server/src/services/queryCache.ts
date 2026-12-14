import { createHash } from 'node:crypto';

export interface AuthorizedCacheKeyInput {
  userId: string;
  globalRole: string;
  permissionsKey: string;
  inspectPrivateFilters: boolean;
  dashboardId: string;
  dataSourceId: string;
  lastSyncedAt: string | null;
  pageId?: string;
  widgetId?: string;
  measureRevisionId?: string | null;
  sqlTemplateRevisionId?: string | null;
  queryConfig: unknown;
  runtime: unknown;
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
  dashboardId: string;
  dataSourceId: string;
}

export class AuthorizedQueryCache {
  private entries = new Map<string, CacheEntry<unknown>>();
  private inflight = new Map<string, Promise<unknown>>();
  private stats = { hits: 0, misses: 0, dedups: 0, evictions: 0 };

  constructor(
    private readonly maxEntries = 200,
    private readonly ttlMs = 30_000
  ) {}

  buildKey(input: AuthorizedCacheKeyInput): string {
    return createHash('sha256').update(JSON.stringify(input)).digest('hex');
  }

  get<T>(key: string): T | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= Date.now()) {
      this.entries.delete(key);
      return undefined;
    }
    // Refresh LRU order
    this.entries.delete(key);
    this.entries.set(key, entry);
    this.stats.hits++;
    return entry.value as T;
  }

  set<T>(key: string, value: T, scope: { dashboardId: string; dataSourceId: string }, ttlMs = this.ttlMs): void {
    if (this.entries.has(key)) {
      this.entries.delete(key);
    } else if (this.entries.size >= this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey !== undefined) {
        this.entries.delete(oldestKey);
        this.stats.evictions++;
      }
    }
    this.entries.set(key, {
      value,
      expiresAt: Date.now() + ttlMs,
      dashboardId: scope.dashboardId,
      dataSourceId: scope.dataSourceId
    });
  }

  async getOrLoad<T>(
    key: string,
    scope: { dashboardId: string; dataSourceId: string },
    loader: () => Promise<T>,
    options?: { signal?: AbortSignal; ttlMs?: number }
  ): Promise<T> {
    const cached = this.get<T>(key);
    if (cached !== undefined) return cached;

    const existing = this.inflight.get(key);
    if (existing && !options?.signal) {
      this.stats.dedups++;
      return existing as Promise<T>;
    }

    this.stats.misses++;
    const work = loader()
      .then(result => {
        if (!options?.signal?.aborted) {
          this.set(key, result, scope, options?.ttlMs);
        }
        return result;
      })
      .finally(() => {
        if (this.inflight.get(key) === work) {
          this.inflight.delete(key);
        }
      });

    if (!options?.signal) {
      this.inflight.set(key, work);
    }
    return work;
  }

  invalidateDashboard(dashboardId: string): void {
    for (const [k, v] of this.entries.entries()) {
      if (v.dashboardId === dashboardId) this.entries.delete(k);
    }
  }

  invalidateDataSource(dataSourceId: string): void {
    for (const [k, v] of this.entries.entries()) {
      if (v.dataSourceId === dataSourceId) this.entries.delete(k);
    }
  }

  clear(): void {
    this.entries.clear();
    this.inflight.clear();
  }

  getStats() {
    const now = Date.now();
    for (const [k, v] of this.entries.entries()) {
      if (v.expiresAt <= now) this.entries.delete(k);
    }
    return {
      ...this.stats,
      activeEntries: this.entries.size,
      inFlightCount: this.inflight.size,
      maxEntries: this.maxEntries,
      ttlMs: this.ttlMs
    };
  }
}

export const authorizedQueryCache = new AuthorizedQueryCache();
