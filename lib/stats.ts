// Pure helpers for the stats screens: price change movers, collection value
// series and rankings, all derived from the local `price_history` table.
import type { Card, PriceHistoryRow } from './db';

export type SeriesPoint = { t: number; v: number };

const DAY_MS = 24 * 60 * 60 * 1000;

/** SQLite CURRENT_TIMESTAMP stores 'YYYY-MM-DD HH:MM:SS' in UTC without a zone. */
export function parseRecordedAt(value: string): number {
  const raw = String(value ?? '').trim();
  if (!raw) return NaN;
  const normalized = raw.includes('T') ? raw : `${raw.replace(' ', 'T')}Z`;
  return new Date(normalized).getTime();
}

export type Mover = { card: Card; changePct: number; firstPrice: number; lastPrice: number };

/**
 * Cards whose price moved in the last `days` days. Needs at least two history
 * records inside the window; sorted by absolute change (biggest movers first).
 */
export function computeMovers(cards: Card[], history: PriceHistoryRow[], days = 30): Mover[] {
  const cutoff = Date.now() - days * DAY_MS;
  const byCard = new Map<string, { t: number; price: number }[]>();
  for (const row of history) {
    const t = parseRecordedAt(row.recordedAt);
    if (!Number.isFinite(t) || t < cutoff || !Number.isFinite(row.price)) continue;
    const arr = byCard.get(row.cardId) ?? [];
    arr.push({ t, price: row.price });
    byCard.set(row.cardId, arr);
  }

  const movers: Mover[] = [];
  for (const card of cards) {
    const rows = byCard.get(card.id);
    if (!rows || rows.length < 2) continue;
    rows.sort((a, b) => a.t - b.t);
    const first = rows[0].price;
    const last = rows[rows.length - 1].price;
    if (!Number.isFinite(first) || !Number.isFinite(last) || first <= 0) continue;
    const changePct = ((last - first) / first) * 100;
    if (!Number.isFinite(changePct)) continue;
    movers.push({ card, changePct, firstPrice: first, lastPrice: last });
  }

  movers.sort((a, b) => Math.abs(b.changePct) - Math.abs(a.changePct));
  return movers;
}

function lastAtOrBefore(arr: { t: number; price: number }[], t: number): { price: number } | null {
  let result: { price: number } | null = null;
  for (const row of arr) {
    if (row.t <= t) result = row;
    else break;
  }
  return result;
}

/**
 * Approximate total collection value per day for the last `days` days: for each
 * day, the latest recorded price of every card on or before that day times its
 * quantity. Falls back to the current value as a single point when there is no
 * history yet.
 */
export function buildValueSeries(cards: Card[], history: PriceHistoryRow[], days = 90): SeriesPoint[] {
  const qty = new Map<string, number>();
  const perCard = new Map<string, { t: number; price: number }[]>();
  for (const card of cards) {
    qty.set(card.id, card.quantity || 1);
  }
  for (const row of history) {
    if (!qty.has(row.cardId)) continue; // card was removed
    const t = parseRecordedAt(row.recordedAt);
    if (!Number.isFinite(t) || !Number.isFinite(row.price)) continue;
    const arr = perCard.get(row.cardId) ?? [];
    arr.push({ t, price: row.price });
    perCard.set(row.cardId, arr);
  }
  for (const arr of perCard.values()) arr.sort((a, b) => a.t - b.t);

  const now = Date.now();
  const start = new Date(now - (days - 1) * DAY_MS);
  start.setHours(0, 0, 0, 0);

  const points: SeriesPoint[] = [];
  let cursor = start.getTime();
  while (cursor <= now) {
    const dayEnd = cursor + DAY_MS - 1;
    let total = 0;
    let any = false;
    for (const [id, arr] of perCard) {
      const rec = lastAtOrBefore(arr, dayEnd);
      if (rec) {
        total += rec.price * (qty.get(id) || 1);
        any = true;
      }
    }
    if (any) points.push({ t: Math.min(cursor + DAY_MS / 2, now), v: total });
    cursor += DAY_MS;
  }

  const currentValue = cards.reduce((sum, c) => sum + (c.price || 0) * (c.quantity || 1), 0);
  if (points.length === 0) {
    if (currentValue > 0) points.push({ t: now, v: currentValue });
  } else if (currentValue > 0 && now - points[points.length - 1].t > DAY_MS) {
    // History is stale: append today's snapshot so the line ends at the current value.
    points.push({ t: now, v: currentValue });
  }
  return points;
}

/** Cards ranked by estimated value (price × quantity), most valuable first. */
export function topByValue(cards: Card[], limit = 3): Card[] {
  return [...cards]
    .sort((a, b) => (b.price || 0) * (b.quantity || 1) - (a.price || 0) * (a.quantity || 1))
    .filter((c) => (c.price || 0) > 0)
    .slice(0, limit);
}

/** Cards ranked by quantity, most collected first. */
export function topByQuantity(cards: Card[], limit = 3): Card[] {
  return [...cards]
    .sort((a, b) => (b.quantity || 1) - (a.quantity || 1))
    .slice(0, limit);
}