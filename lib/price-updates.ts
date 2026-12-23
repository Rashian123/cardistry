// Background price updates for cards already in the collection.
// The card is saved immediately (validated by TCGdex) and the MYP Cards price request
// runs later in the rate-limited queue; when it finishes we persist the price and notify
// the screens currently listening (scan popup, collection list, manual screen).
import { findSameCardRow, getCard, mergeCardRows, recordPriceHistory, updateCard, type Card } from './db';
import { fetchPrice, type PriceData, type PriceResult } from './prices';

export type PriceUpdate = {
  cardId: string;
  result: PriceResult;
};

type Listener = (update: PriceUpdate) => void;
const listeners = new Set<Listener>();

/** Subscribe to completed price updates (success or failure). Returns an unsubscribe fn. */
export function subscribePriceUpdates(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function emit(update: PriceUpdate): void {
  for (const listener of [...listeners]) {
    try {
      listener(update);
    } catch {
      // A broken listener must never stop the others or the queue.
    }
  }
}

/** Applies a successful MYP price result to a card row and appends price history. */
export async function persistPriceResult(cardId: string, data: PriceData): Promise<void> {
  const existing = await getCard(cardId);
  if (!existing) return;

  const card = data.card;
  const updates: Partial<Card> = {};

  const canonicalName = card?.namePt || card?.name;
  if (canonicalName) updates.name = canonicalName;
  if (card?.number) updates.number = card.number;
  if (card?.edition) updates.set = card.edition;
  if (data.minPrice != null) {
    updates.price = data.minPrice;
    updates.priceUpdatedAt = new Date().toISOString();
  }
  if (data.minNM != null) updates.priceNM = data.minNM;
  if (card?.image) updates.image = card.image;
  if (card?.link) updates.mypLink = card.link;

  // A corrected number/name/set can collide with a row already saved under the right
  // number (e.g. Rotom-034-1030 corrected to 034/103 next to an existing Rotom-034-103).
  // Merge that row into this one instead of leaving two rows for the same card.
  const proposed = {
    name: updates.name ?? existing.name,
    number: updates.number ?? existing.number,
    set: updates.set ?? existing.set,
  };
  const duplicate = await findSameCardRow(proposed, cardId).catch(() => null);
  if (duplicate) {
    await mergeCardRows(cardId, duplicate.id).catch(() => {});
  }

  if (Object.keys(updates).length > 0) {
    await updateCard(cardId, updates);
  }
  if (data.minPrice != null) {
    await recordPriceHistory(cardId, data.minPrice, data.minNM ?? undefined);
  }
}

/**
 * Applies a finished price lookup to a card row and notifies listeners. On success the
 * card fields/price come from MYP Cards; on error the card is left untouched so the user
 * can retry later.
 */
export async function applyPriceUpdate(cardId: string, result: PriceResult): Promise<void> {
  if (result.status === 'ok') {
    try {
      await persistPriceResult(cardId, result.data);
    } catch {
      // Price is already computed; a DB write failure should not lose the result.
    }
  }
  emit({ cardId, result });
}

/**
 * Queues the MYP Cards price lookup for an already-saved card. Never throws: failures are
 * returned as `{ status: 'error' }` and broadcast to subscribers as well.
 */
export function enqueuePriceUpdate(
  cardId: string,
  input: { name: string; number: string; edition?: string | null }
): Promise<PriceResult> {
  const task = fetchPrice(input.name, input.number, input.edition ?? undefined, {
    skipTcgdexCheck: true,
    preferCodeLookup: true,
    priority: 'high',
  })
    .catch(
      (err): PriceResult => ({
        status: 'error',
        message: err instanceof Error ? err.message : 'Falha ao consultar o MYP Cards',
      })
    )
    .then(async (result) => {
      await applyPriceUpdate(cardId, result);
      return result;
    });

  return task;
}
