// USD -> BRL exchange rate (AwesomeAPI — free, no API key, no attribution required).
// The rate is refreshed at most once per day and cached in SQLite so the scan popup can
// show an immediate USD-based estimate (TCGdex market price converted to R$) while the
// MYP Cards price is still running in the background queue.
import { getCacheEntry, setCacheEntry } from './db';

const CACHE_KEY = 'exchange:usdbrl:v1';
const TTL_MS = 24 * 60 * 60 * 1000; // 1 day: the dollar rate is updated once per day.
const REQUEST_TIMEOUT_MS = 5000;

export type UsdBrlRate = {
  /** USD -> BRL multiplier (e.g. 5.64 means US$ 1 = R$ 5,64). */
  rate: number;
  /** When the rate was fetched (ms epoch). */
  updatedAt: number;
  /** True when the network failed and a stale cached rate is being reused. */
  stale: boolean;
};

function parseStoredRate(value: string): number | null {
  const rate = Number(value);
  return Number.isFinite(rate) && rate > 0 ? rate : null;
}

/** Cache rows store ISO timestamps (with or without the zone suffix); normalize before parsing. */
function entryAgeMs(updatedAt: string): number {
  const normalized = updatedAt.includes('T') ? updatedAt : `${updatedAt.replace(' ', 'T')}Z`;
  return Date.now() - new Date(normalized).getTime();
}

async function fetchUsdBrlRate(): Promise<number | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch('https://economia.awesomeapi.com.br/json/last/USD-BRL', {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { USDBRL?: { bid?: string } } | null;
    const bid = Number(data?.USDBRL?.bid);
    return Number.isFinite(bid) && bid > 0 ? bid : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Cached USD -> BRL rate read without any network request (may be stale). */
export async function getCachedUsdBrlRate(): Promise<UsdBrlRate | null> {
  const cached = await getCacheEntry(CACHE_KEY).catch(() => null);
  if (!cached) return null;
  const rate = parseStoredRate(cached.value);
  if (rate == null) return null;
  const age = entryAgeMs(cached.updatedAt);
  const fresh = Number.isFinite(age) && age >= 0 && age < TTL_MS;
  return {
    rate,
    updatedAt: Date.now() - (Number.isFinite(age) ? age : TTL_MS),
    stale: !fresh,
  };
}

let inFlightRate: Promise<UsdBrlRate | null> | null = null;

/**
 * Current USD -> BRL rate, refreshed at most once per day (a fresh cache entry short-circuits
 * the network call). Falls back to a stale cached rate when the network fails; returns null
 * only when there is no cached rate at all, so callers can skip the USD estimate.
 */
export function getUsdBrlRate(): Promise<UsdBrlRate | null> {
  if (inFlightRate) return inFlightRate;
  inFlightRate = (async () => {
    const cached = await getCacheEntry(CACHE_KEY).catch(() => null);
    if (cached) {
      const rate = parseStoredRate(cached.value);
      if (rate != null) {
        const age = entryAgeMs(cached.updatedAt);
        if (Number.isFinite(age) && age >= 0 && age < TTL_MS) {
          return { rate, updatedAt: Date.now() - age, stale: false };
        }
        // Stale: try to refresh (at most once per day), keeping the old rate as fallback.
        const fresh = await fetchUsdBrlRate();
        if (fresh != null) {
          await setCacheEntry(CACHE_KEY, String(fresh)).catch(() => {});
          return { rate: fresh, updatedAt: Date.now(), stale: false };
        }
        return { rate, updatedAt: Date.now() - (Number.isFinite(age) ? age : TTL_MS), stale: true };
      }
    }
    const fresh = await fetchUsdBrlRate();
    if (fresh != null) {
      await setCacheEntry(CACHE_KEY, String(fresh)).catch(() => {});
      return { rate: fresh, updatedAt: Date.now(), stale: false };
    }
    return null;
  })().finally(() => {
    inFlightRate = null;
  });
  return inFlightRate;
}

/** USD price converted to BRL with the given rate (rounded to cents). */
export function usdToBrl(usd: number, rate: number): number {
  return Math.round(usd * rate * 100) / 100;
}