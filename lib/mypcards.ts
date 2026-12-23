// Direct client for the public MYP Cards API (https://mypcards.com).
// Docs: https://mypcards.github.io/mypcards-api (OpenAPI: swagger.yaml in mypcards/mypcards-api)
//
// Limits: 10 req/min without a token, 60 req/min with a personal token.
// The app sends X-Api-Token: <token> (or "anonymous" without one); MYP's Cloudflare
// rejects requests that omit the header. A personal token can be supplied at build
// time via EXPO_PUBLIC_MYP_API_TOKEN or stored in settings under "mypToken"
// (Menu -> Token e limites da API).
//
// All calls go through one serialised queue so the app never exceeds the limit.
// MYP returns `X-Rate-Limit-Limit` / `X-Rate-Limit-Remaining` headers; we remember them
// so the app can show the real limit and throttle correctly when a saved token is rejected.

import { getSetting } from './db';

export const MYP_BASE = 'https://mypcards.com/api/v1';
export const MYP_CARDS_URL = 'https://mypcards.com';
export const CACHE_TTL_MS = 4 * 60 * 60 * 1000; // 4h

export type MypPrice = {
  language?: string;
  printing?: string;
  min_price?: string | null;
};

export type MypCard = {
  internal_code?: number;
  card_code: string;
  name_pt?: string | null;
  name_en?: string | null;
  edition_pt?: string | null;
  edition_en?: string | null;
  edition_code?: string | null;
  deck_labels?: string[];
  min_price?: string | null;
  avg_price?: string | null;
  prices?: MypPrice[];
  img_pt?: string | null;
  img_en?: string | null;
  link?: string | null;
};

export class MypApiError extends Error {
  status?: number;
  code?: string;

  constructor(message: string, status?: number, code?: string) {
    super(message);
    this.name = 'MypApiError';
    this.status = status;
    this.code = code;
  }
}

export type MypRateLimit = {
  limit: number;
  remaining: number | null;
  anonymous: boolean;
  notice: string | null;
  updatedAt: number;
};

type StoredRateLimit = MypRateLimit & { token: string };
let lastRateLimit: StoredRateLimit | null = null;

/** Last rate-limit headers returned by MYP Cards (null before the first response). */
export function getMypRateLimit(): MypRateLimit | null {
  if (!lastRateLimit) return null;
  const { token: _token, ...info } = lastRateLimit;
  return info;
}

/** Clears the remembered rate-limit info (used after removing/switching the token). */
export function resetMypRateLimit(): void {
  lastRateLimit = null;
}

let lastRequestAt = 0;
let backoffUntil = 0;
let rateLimitHits = 0;

// Anonymous requests are capped at 10/min by MYP; we space them ~6.5s apart (~9.2/min)
// so scans/refresh stay fast while leaving headroom. When MYP reports no remaining
// requests in the window we slow down, and a 429 triggers exponential backoff + one
// automatic retry. Personal tokens (60/min) use ~1.1s.
const ANONYMOUS_MIN_INTERVAL_MS = 6500;
const ANONYMOUS_LAST_SLOT_INTERVAL_MS = 8000;
const ANONYMOUS_EXHAUSTED_INTERVAL_MS = 12000;
const HIGH_LIMIT_INTERVAL_MS = 1100;

type QueuePriority = 'high' | 'low';
type QueuedJob = {
  path: string;
  priority: QueuePriority;
  attempts: number;
  resolve: (value: unknown) => void;
  reject: (err: unknown) => void;
};

const highQueue: QueuedJob[] = [];
const lowQueue: QueuedJob[] = [];
let draining = false;

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function requestToken(): string {
  return (process.env.EXPO_PUBLIC_MYP_API_TOKEN || '').trim();
}

async function getToken(): Promise<string> {
  const stored = await getSetting('mypToken').catch(() => null);
  const token = (stored || requestToken() || '').trim();
  return token || 'anonymous';
}

function rememberRateLimit(headers: Headers, token: string) {
  const limitHeader = Number(headers.get('x-rate-limit-limit'));
  if (!Number.isFinite(limitHeader) || limitHeader <= 0) return;
  const remainingHeader = headers.get('x-rate-limit-remaining');
  const remaining = remainingHeader !== null && Number.isFinite(Number(remainingHeader)) ? Number(remainingHeader) : null;
  const notice = headers.get('x-api-token-notice');
  lastRateLimit = {
    token,
    limit: limitHeader,
    remaining,
    anonymous: token === 'anonymous' || Boolean(notice) || limitHeader <= 10,
    notice: notice || null,
    updatedAt: Date.now(),
  };
}

async function rawGet<T>(path: string, token: string): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);

  try {
    const res = await fetch(`${MYP_BASE}${path}`, {
      headers: {
        Accept: 'application/json',
        'X-Api-Token': token,
      },
      signal: controller.signal,
    });
    rememberRateLimit(res.headers, token);

    if (res.status === 429) {
      throw new MypApiError(
        'Limite de consultas do MYP Cards atingido. Aguarde um minuto e tente novamente.',
        429,
        'rate_limited'
      );
    }
    if (res.status === 403) {
      throw new Error('O MYP Cards bloqueou a requisição (Cloudflare). Tente novamente em instantes.');
    }

    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      throw new Error('O MYP Cards bloqueou a requisição (Cloudflare). Tente novamente em instantes.');
    }

    const payload = (await res.json().catch(() => null)) as
      | (T & { error?: unknown; code?: unknown })
      | null;

    if (!res.ok) {
      const message =
        payload && typeof payload.error === 'string' && payload.error
          ? payload.error
          : `MYP Cards respondeu HTTP ${res.status}`;
      const code = payload && typeof payload.code === 'string' ? payload.code : undefined;
      throw new MypApiError(message, res.status, code);
    }

    return payload as T;
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('O MYP Cards não respondeu a tempo. Verifique sua internet.');
    }
    if (err instanceof Error && /network request failed|failed to fetch/i.test(err.message)) {
      throw new Error('Sem conexão com o MYP Cards. Verifique sua internet.');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function nextRequestSpacing(): Promise<{ token: string; interval: number }> {
  const token = await getToken();
  const configuredLimit = token === 'anonymous' ? 10 : 60;
  // A saved token that MYP rejects behaves like anonymous; use the last observed limit
  // for the same token so we never hammer an invalid token at 60/min.
  const observedLimit =
    lastRateLimit && lastRateLimit.token === token ? lastRateLimit.limit : configuredLimit;
  const limit = Math.max(1, Math.min(configuredLimit, observedLimit));
  if (limit <= 10) {
    const remaining = lastRateLimit && lastRateLimit.token === token ? lastRateLimit.remaining : null;
    const interval =
      remaining === 0
        ? ANONYMOUS_EXHAUSTED_INTERVAL_MS
        : remaining === 1
          ? ANONYMOUS_LAST_SLOT_INTERVAL_MS
          : ANONYMOUS_MIN_INTERVAL_MS;
    return { token, interval };
  }
  return { token, interval: Math.max(HIGH_LIMIT_INTERVAL_MS, Math.ceil(60000 / limit) + 100) };
}

async function drainQueue(): Promise<void> {
  if (draining) return;
  draining = true;
  try {
    while (highQueue.length > 0 || lowQueue.length > 0) {
      const { token, interval } = await nextRequestSpacing();
      const wait = Math.max(lastRequestAt + interval, backoffUntil) - Date.now();
      if (wait > 0) await sleep(wait);
      // Pick the job only after waiting so an interactive request that arrived while a
      // background (low priority) one was sleeping goes first.
      const job = highQueue.shift() || lowQueue.shift();
      if (!job) continue;
      lastRequestAt = Date.now();
      try {
        const result = await rawGet<unknown>(job.path, token);
        rateLimitHits = 0;
        backoffUntil = 0;
        job.resolve(result);
      } catch (err) {
        const isRateLimited = err instanceof MypApiError && err.status === 429;
        if (isRateLimited) {
          rateLimitHits += 1;
          const delay = Math.min(60000, 8000 * 2 ** (rateLimitHits - 1));
          backoffUntil = Date.now() + delay;
          if (job.attempts < 1) {
            job.attempts += 1;
            (job.priority === 'low' ? lowQueue : highQueue).unshift(job);
            continue;
          }
        }
        job.reject(err);
      }
    }
  } finally {
    draining = false;
    if (highQueue.length > 0 || lowQueue.length > 0) void drainQueue();
  }
}

/**
 * Serialised + rate-limited GET shared by every caller in the app.
 * `priority: 'low'` is for background work (daily refresh) — interactive calls default
 * to 'high' and jump ahead of queued background jobs.
 */
export function apiGet<T>(path: string, options?: { priority?: QueuePriority }): Promise<T> {
  const priority: QueuePriority = options?.priority === 'low' ? 'low' : 'high';
  return new Promise<T>((resolve, reject) => {
    const job: QueuedJob = {
      path,
      priority,
      attempts: 0,
      resolve: resolve as (value: unknown) => void,
      reject,
    };
    (priority === 'low' ? lowQueue : highQueue).push(job);
    void drainQueue();
  });
}

export type MypTokenCheck = {
  ok: boolean;
  limit: number;
  remaining: number | null;
  anonymous: boolean;
  message: string;
};

/**
 * Tests a personal token by calling a cheap endpoint and reading the rate-limit headers.
 * MYP treats an invalid token as anonymous (limit 10 + X-Api-Token-Notice), while an
 * accepted personal token returns X-Rate-Limit-Limit: 60.
 */
export async function testMypToken(token: string): Promise<MypTokenCheck> {
  const clean = (token || '').trim() || 'anonymous';
  try {
    await rawGet<unknown>('/jogos', clean);
    const info = getMypRateLimit();
    const limit = info?.limit ?? (clean === 'anonymous' ? 10 : 60);
    const accepted = clean !== 'anonymous' && limit > 10 && !info?.anonymous;
    return {
      ok: accepted,
      limit,
      remaining: info?.remaining ?? null,
      anonymous: !accepted,
      message: accepted
        ? `Token aceito pelo MYP Cards: limite de ${limit} chamadas/min.`
        : clean === 'anonymous'
          ? 'Acesso anônimo: limite de 10 chamadas/min.'
          : 'Token não aceito pelo MYP Cards (tratado como anônimo, 10 chamadas/min). Confira se copiou o token completo e se ele está ativo no painel do MYP.',
    };
  } catch (err) {
    return {
      ok: false,
      limit: 10,
      remaining: null,
      anonymous: true,
      message: err instanceof Error ? err.message : 'Falha ao testar o token no MYP Cards.',
    };
  }
}

export {
  normalizeNumber,
  normalizeKey,
  parseCardNumber,
  normalizedFromCode,
  numberFromCardCode,
  cardCodeNumberSuffix,
  cardCodeCandidates,
  normalizeEditionCode,
  encodeBase64Ascii,
} from './card-number';
export type { ParsedCardNumber } from './card-number';
