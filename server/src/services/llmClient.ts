import { createHash } from 'node:crypto';
import { z } from 'zod';

export type LlmProviderName = 'gemini-free' | 'groq-free' | 'ollama-local';

export interface StructuredLlmRequest<T extends z.ZodTypeAny> {
  scopeKey: string;
  cacheKeyPayload: unknown;
  systemInstruction: string;
  userMessage: string;
  schema: T;
  allowExternal: boolean;
  timeoutMs?: number;
}

export interface StructuredLlmResponse<T> {
  data?: T;
  provider?: LlmProviderName;
  cached?: boolean;
  errorReason?: string;
}

interface CacheEntry {
  data: unknown;
  provider: LlmProviderName;
  expiresAt: number;
}

const CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_CACHE_ENTRIES = 100;
const RATE_WINDOW_MS = 60 * 1000;
const MAX_REQUESTS_PER_WINDOW = 15;
const DEFAULT_TIMEOUT_MS = 12_000;

const responseCache = new Map<string, CacheEntry>();
const inFlightRequests = new Map<string, Promise<StructuredLlmResponse<unknown>>>();
const requestTimestampsByScope = new Map<string, number[]>();

/**
 * Clears in-memory LLM caches and rate-budget windows (intended for tests).
 */
export function resetLlmClientState() {
  responseCache.clear();
  inFlightRequests.clear();
  requestTimestampsByScope.clear();
}

/**
 * Strips control characters and neutralizes delimiter tags from database
 * identifiers/samples before embedding them in an LLM prompt.
 */
export function sanitizeUntrustedPromptValue(value: string, maxLength = 120): string {
  return value
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/<\/?(?:system|instruction|untrusted_schema|untrusted_request)>/gi, '')
    .trim()
    .slice(0, maxLength);
}

export function resolveConfiguredLlmProvider(): {
  provider: LlmProviderName;
  isExternal: boolean;
} | null {
  if (process.env.GEMINI_API_KEY?.trim()) {
    return { provider: 'gemini-free', isExternal: true };
  }
  if (process.env.GROQ_API_KEY?.trim()) {
    return { provider: 'groq-free', isExternal: true };
  }
  if (process.env.OLLAMA_URL?.trim()) {
    return { provider: 'ollama-local', isExternal: false };
  }
  return null;
}

function consumeRateBudget(scopeKey: string): boolean {
  const now = Date.now();
  const windowStart = now - RATE_WINDOW_MS;
  const recent = (requestTimestampsByScope.get(scopeKey) ?? []).filter(ts => ts > windowStart);
  if (recent.length >= MAX_REQUESTS_PER_WINDOW) {
    requestTimestampsByScope.set(scopeKey, recent);
    return false;
  }
  recent.push(now);
  requestTimestampsByScope.set(scopeKey, recent);
  return true;
}

function setBoundedCache(key: string, entry: CacheEntry) {
  if (responseCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = responseCache.keys().next().value;
    if (oldestKey) responseCache.delete(oldestKey);
  }
  responseCache.set(key, entry);
}

function parseJsonResponse(rawText: string): unknown {
  const cleaned = rawText
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```$/i, '')
    .trim();
  return JSON.parse(cleaned);
}

async function fetchWithRetry(
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<Response> {
  const attempt = () =>
    fetch(url, {
      ...init,
      signal: AbortSignal.timeout(timeoutMs)
    });

  const first = await attempt();
  if (first.status !== 429 && first.status !== 503) {
    return first;
  }
  await new Promise(resolve => setTimeout(resolve, 400));
  return attempt();
}

async function callGemini(
  systemInstruction: string,
  userMessage: string,
  timeoutMs: number
): Promise<{ rawText?: string; errorReason?: string }> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return { errorReason: 'GEMINI_API_KEY is not configured' };

  const configured = process.env.GEMINI_MODEL?.trim();
  const candidateModels = configured
    ? [configured, 'gemini-3.5-flash-lite']
    : ['gemini-3.5-flash-lite', 'gemini-2.5-flash'];

  let lastError = 'Gemini returned no output';
  for (const modelName of [...new Set(candidateModels)]) {
    const resp = await fetchWithRetry(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelName)}:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: `${systemInstruction}\n\n${userMessage}` }] }],
          generationConfig: { responseMimeType: 'application/json', temperature: 0.1 }
        })
      },
      timeoutMs
    );

    if (resp.ok) {
      const body = (await resp.json()) as any;
      const text = body?.candidates?.[0]?.content?.parts?.[0]?.text || '';
      if (text) return { rawText: text };
      lastError = `Gemini (${modelName}) returned an empty response`;
      continue;
    }

    const detail = await resp.text().catch(() => '');
    lastError = `Gemini HTTP ${resp.status} (${modelName})${detail ? `: ${detail.slice(0, 140)}` : ''}`;
    if (resp.status !== 404) break;
  }

  return { errorReason: lastError };
}

async function callGroq(
  systemInstruction: string,
  userMessage: string,
  timeoutMs: number
): Promise<{ rawText?: string; errorReason?: string }> {
  const apiKey = process.env.GROQ_API_KEY?.trim();
  if (!apiKey) return { errorReason: 'GROQ_API_KEY is not configured' };

  const resp = await fetchWithRetry(
    'https://api.groq.com/openai/v1/chat/completions',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model: process.env.GROQ_MODEL || 'llama-3.3-70b-versatile',
        response_format: { type: 'json_object' },
        temperature: 0.1,
        messages: [
          { role: 'system', content: systemInstruction },
          { role: 'user', content: userMessage }
        ]
      })
    },
    timeoutMs
  );

  if (!resp.ok) {
    return { errorReason: `Groq HTTP ${resp.status}` };
  }
  const body = (await resp.json()) as any;
  const text = body?.choices?.[0]?.message?.content || '';
  return text ? { rawText: text } : { errorReason: 'Groq returned an empty response' };
}

async function callOllama(
  systemInstruction: string,
  userMessage: string,
  timeoutMs: number
): Promise<{ rawText?: string; errorReason?: string }> {
  const baseUrl = process.env.OLLAMA_URL?.trim();
  if (!baseUrl) return { errorReason: 'OLLAMA_URL is not configured' };

  const resp = await fetchWithRetry(
    `${baseUrl.replace(/\/$/, '')}/api/chat`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: process.env.OLLAMA_MODEL || 'llama3.2',
        stream: false,
        format: 'json',
        messages: [
          { role: 'system', content: systemInstruction },
          { role: 'user', content: userMessage }
        ]
      })
    },
    timeoutMs
  );

  if (!resp.ok) {
    return { errorReason: `Ollama HTTP ${resp.status}` };
  }
  const body = (await resp.json()) as any;
  const text = body?.message?.content || '';
  return text ? { rawText: text } : { errorReason: 'Ollama returned an empty response' };
}

/**
 * Executes a structured JSON prompt against the configured LLM provider with
 * consent enforcement, caching, deduplication, rate budgeting, timeouts, and Zod validation.
 */
export async function runStructuredLlmPrompt<T extends z.ZodTypeAny>(
  request: StructuredLlmRequest<T>
): Promise<StructuredLlmResponse<z.infer<T>>> {
  const resolved = resolveConfiguredLlmProvider();
  if (!resolved) {
    return {};
  }

  if (resolved.isExternal && !request.allowExternal) {
    return {
      errorReason:
        'External AI schema sharing is off for this data source — enable AI consent in Connection settings or AI Builder to use Gemini'
    };
  }

  const cacheKey = createHash('sha256')
    .update(JSON.stringify([resolved.provider, request.scopeKey, request.cacheKeyPayload]))
    .digest('hex');

  const cached = responseCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    const validated = request.schema.safeParse(cached.data);
    if (validated.success) {
      return { data: validated.data, provider: cached.provider, cached: true };
    }
    responseCache.delete(cacheKey);
  }

  const existingFlight = inFlightRequests.get(cacheKey);
  if (existingFlight) {
    const shared = await existingFlight;
    if (!shared.data) return { errorReason: shared.errorReason };
    const validated = request.schema.safeParse(shared.data);
    return validated.success
      ? { data: validated.data, provider: shared.provider }
      : { errorReason: 'LLM output failed schema validation' };
  }

  if (!consumeRateBudget(request.scopeKey)) {
    return {
      errorReason: `AI request budget reached (${MAX_REQUESTS_PER_WINDOW}/min for this source)`
    };
  }

  const timeoutMs = request.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const flight = (async (): Promise<StructuredLlmResponse<unknown>> => {
    try {
      const outcome =
        resolved.provider === 'gemini-free'
          ? await callGemini(request.systemInstruction, request.userMessage, timeoutMs)
          : resolved.provider === 'groq-free'
            ? await callGroq(request.systemInstruction, request.userMessage, timeoutMs)
            : await callOllama(request.systemInstruction, request.userMessage, timeoutMs);

      if (!outcome.rawText) {
        return { errorReason: outcome.errorReason || `${resolved.provider} returned no output` };
      }

      const rawJson = parseJsonResponse(outcome.rawText);
      const validated = request.schema.safeParse(rawJson);
      if (!validated.success) {
        const issue = validated.error.issues[0];
        return {
          errorReason: `${resolved.provider} output rejected by Zod validation (${issue?.path.join('.') || 'root'}: ${issue?.message || 'invalid shape'})`
        };
      }

      setBoundedCache(cacheKey, {
        data: validated.data,
        provider: resolved.provider,
        expiresAt: Date.now() + CACHE_TTL_MS
      });

      return { data: validated.data, provider: resolved.provider };
    } catch (error) {
      return {
        errorReason: error instanceof Error ? error.message : 'LLM call failed'
      };
    } finally {
      inFlightRequests.delete(cacheKey);
    }
  })();

  inFlightRequests.set(cacheKey, flight);
  const result = await flight;
  return result as StructuredLlmResponse<z.infer<T>>;
}
