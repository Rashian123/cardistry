// Once-daily, incremental refresh of collection prices using the MYP Cards queue.
//
// - Runs at most once per local calendar day (setting `collectionRefreshDay` is stored
//   only after a full pass, so closing the app mid-run resumes with the cards that are
//   still stale on the next launch).
// - Cards with `priceUpdatedAt` older than 24h (or missing) are refreshed, oldest first.
// - Requests use the low-priority queue slot so interactive scans/price lookups jump
//   ahead of background work, and the queue's spacing protects the MYP rate limit.
import { getCollection, getSetting, setSetting, type Card } from './db';
import { applyPriceUpdate } from './price-updates';
import { fetchPrice, type PriceResult } from './prices';

export const COLLECTION_REFRESH_DAY_KEY = 'collectionRefreshDay';
export const PRICE_STALE_MS = 24 * 60 * 60 * 1000;

export type CollectionRefreshState = {
  running: boolean;
  total: number;
  done: number;
};

type StateListener = (state: CollectionRefreshState) => void;

let state: CollectionRefreshState = { running: false, total: 0, done: 0 };
const stateListeners = new Set<StateListener>();
let running: Promise<void> | null = null;

function setState(next: Partial<CollectionRefreshState>): void {
  state = { ...state, ...next };
  for (const listener of [...stateListeners]) {
    try {
      listener(state);
    } catch {
      // A broken listener must never stop the refresh loop.
    }
  }
}

export function getCollectionRefreshState(): CollectionRefreshState {
  return state;
}

export function subscribeCollectionRefreshState(listener: StateListener): () => void {
  stateListeners.add(listener);
  return () => {
    stateListeners.delete(listener);
  };
}

function dayKey(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function updatedTimestamp(card: Pick<Card, 'priceUpdatedAt'>): number {
  if (!card.priceUpdatedAt) return 0;
  const time = new Date(card.priceUpdatedAt).getTime();
  return Number.isFinite(time) ? time : 0;
}

/** True when a card has no price update timestamp or it is at least 24h old. */
export function isPriceStale(card: Pick<Card, 'priceUpdatedAt'>, now = Date.now()): boolean {
  const time = updatedTimestamp(card);
  if (time <= 0) return true;
  return now - time >= PRICE_STALE_MS;
}

function isConnectivityError(message: string): boolean {
  return /sem conexão|não respondeu a tempo|bloqueou a requisição|limite de consultas|failed to fetch|network request failed|http 5\d\d/i.test(
    message
  );
}

async function runRefresh(): Promise<void> {
  const today = dayKey();
  const lastDay = await getSetting(COLLECTION_REFRESH_DAY_KEY).catch(() => null);
  if (lastDay === today) return;

  const cards = await getCollection();
  const stale = cards
    .filter((card) => isPriceStale(card))
    .sort((a, b) => updatedTimestamp(a) - updatedTimestamp(b));

  if (stale.length === 0) {
    await setSetting(COLLECTION_REFRESH_DAY_KEY, today).catch(() => {});
    return;
  }

  setState({ running: true, total: stale.length, done: 0 });
  let interrupted = false;
  try {
    for (let index = 0; index < stale.length; index += 1) {
      const card = stale[index];
      const edition = card.set && card.set !== '—' ? card.set : undefined;
      let result: PriceResult;
      try {
        result = await fetchPrice(card.name, card.number, edition, {
          skipTcgdexCheck: true,
          preferCodeLookup: true,
          priority: 'low',
        });
      } catch (err) {
        result = {
          status: 'error',
          message: err instanceof Error ? err.message : 'Falha ao consultar o MYP Cards',
        };
      }

      if (result.status === 'ok') {
        if (result.data.stale) {
          // Cache fallback means MYP was unreachable: stop and resume later.
          interrupted = true;
          break;
        }
        await applyPriceUpdate(card.id, result);
      } else if (isConnectivityError(result.message)) {
        interrupted = true;
        break;
      }

      setState({ done: index + 1 });
    }
  } finally {
    setState({ running: false, total: 0, done: 0 });
  }

  // Only stamp the day after a complete pass; interrupted runs resume next trigger.
  if (!interrupted) {
    await setSetting(COLLECTION_REFRESH_DAY_KEY, today).catch(() => {});
  }
}

/**
 * Starts the daily refresh if it has not run today. Safe to call from several screens:
 * concurrent calls share the same run. Never throws.
 */
export function maybeRunDailyCollectionRefresh(): Promise<void> {
  if (running) return running;
  running = runRefresh()
    .catch(() => {})
    .finally(() => {
      running = null;
    });
  return running;
}
