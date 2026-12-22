// TCGdex public catalog client (https://tcgdex.dev) — free, no API key.
// Used ONLY to validate that a card exists and to get canonical catalog data before
// spending a MYP Cards request. Prices stay on MYP Cards (BRL, mandatory attribution).
//
// Endpoints used:
//   GET /v2/en/sets/{setId}/{localId}  -> single card (direct, no search)
//   GET /v2/en/cards?name=eq:{name}    -> fallback search by exact English name
// Portuguese data is incomplete (pt has 126 sets, pt-br only 11), so existence checks
// always use `en`; localized names/images still come from MYP Cards.
import { normalizeKey, parseCardNumber } from './card-number';
import { getCacheEntry, setCacheEntry } from './db';
import {
  canonicalNumberKey,
  firstMatch,
  localIdCanonical,
  scoreCardMatch,
  tcgdexImageUrl,
  tcgdexLocalIdCandidates,
  tcgdexSetCandidates,
  tcgdexSetMypCode,
  type CardMatchHints,
  type TcgdexCard,
} from './tcgdex-catalog';

export type { CardMatchHints, TcgdexCard } from './tcgdex-catalog';

export const TCGDEX_URL = 'https://tcgdex.dev';
export const TCGDEX_BASE = 'https://api.tcgdex.net/v2';

export type TcgdexCheck =
  | { status: 'found'; card: TcgdexCard; cached: boolean; confidence: number; mismatches: string[] }
  | { status: 'not_found'; message: string; cached: boolean }
  | { status: 'unknown'; reason: string };

/** Internal result of a lookup/cache read, before the OCR-hints confidence score is attached. */
type RawTcgdexCheck =
  | { status: 'found'; card: TcgdexCard; cached: boolean }
  | { status: 'not_found'; message: string; cached: boolean }
  | { status: 'unknown'; reason: string };

const FOUND_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const MISS_TTL_MS = 24 * 60 * 60 * 1000; // 24h
const REQUEST_TIMEOUT_MS = 6000;

type JsonResult =
  | { kind: 'ok'; data: unknown }
  | { kind: 'not_found' }
  | { kind: 'error'; reason: string };

async function fetchJson(path: string, externalSignal?: AbortSignal): Promise<JsonResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort();
    else externalSignal.addEventListener('abort', onExternalAbort);
  }
  try {
    const res = await fetch(`${TCGDEX_BASE}${path}`, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (res.status === 404) return { kind: 'not_found' };
    if (!res.ok) return { kind: 'error', reason: `http_${res.status}` };
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) return { kind: 'error', reason: 'invalid_response' };
    return { kind: 'ok', data: await res.json() };
  } catch (err) {
    const aborted = err instanceof Error && err.name === 'AbortError';
    return { kind: 'error', reason: aborted ? 'timeout' : 'network' };
  } finally {
    clearTimeout(timer);
    if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
}

function cardFromSetResponse(data: unknown, fallbackSetId: string): TcgdexCard | null {
  const obj = asRecord(data);
  if (!obj || typeof obj.name !== 'string' || typeof obj.localId !== 'string') return null;
  const set = asRecord(obj.set);
  const setId = typeof set?.id === 'string' ? set.id : fallbackSetId;
  return {
    id: typeof obj.id === 'string' ? obj.id : `${setId}-${obj.localId}`,
    localId: obj.localId,
    name: obj.name,
    image: typeof obj.image === 'string' ? obj.image : null,
    rarity: typeof obj.rarity === 'string' ? obj.rarity : null,
    setId,
    setName: typeof set?.name === 'string' ? set.name : null,
    setMypCode: tcgdexSetMypCode(setId),
    // These only come from this direct detail response, not the brief search result below.
    hp: typeof obj.hp === 'number' ? obj.hp : null,
    stage: typeof obj.stage === 'string' ? obj.stage : null,
    evolveFrom: typeof obj.evolveFrom === 'string' ? obj.evolveFrom : null,
    illustrator: typeof obj.illustrator === 'string' ? obj.illustrator : null,
  };
}

function cardFromBrief(data: unknown): TcgdexCard | null {
  const obj = asRecord(data);
  if (!obj || typeof obj.id !== 'string' || typeof obj.name !== 'string' || typeof obj.localId !== 'string') {
    return null;
  }
  const idx = obj.id.lastIndexOf('-');
  const setId = idx > 0 ? obj.id.slice(0, idx) : null;
  return {
    id: obj.id,
    localId: obj.localId,
    name: obj.name,
    image: typeof obj.image === 'string' ? obj.image : null,
    setId,
    setName: null,
    setMypCode: tcgdexSetMypCode(setId),
  };
}

function notFoundMessage(name: string, number: string, edition?: string | null): string {
  const parsed = parseCardNumber(number);
  const display = parsed?.display ?? number;
  const ed = String(edition ?? '').trim().toUpperCase();
  return `Carta não encontrada no catálogo TCGdex: ${name} (${display}${ed ? ` • ${ed}` : ''}). Confira o nome, o número e a edição.`;
}

function cacheKey(name: string, number: string, edition?: string | null): string {
  const ed = String(edition ?? '').trim().toUpperCase();
  const num = canonicalNumberKey(number) ?? String(number ?? '').trim().toLowerCase();
  return `tcgdex:check:${ed}|${num}|${normalizeKey(name)}`;
}

async function readCache(key: string): Promise<RawTcgdexCheck | null> {
  const entry = await getCacheEntry(key).catch(() => null);
  if (!entry) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(entry.value);
  } catch {
    return null;
  }
  const obj = asRecord(parsed);
  if (!obj) return null;
  const age = Date.now() - new Date(entry.updatedAt).getTime();
  if (!Number.isFinite(age) || age < 0) return null;
  if (obj.status === 'found' && obj.card && age < FOUND_TTL_MS) {
    return { status: 'found', card: obj.card as TcgdexCard, cached: true };
  }
  if (obj.status === 'not_found' && typeof obj.message === 'string' && age < MISS_TTL_MS) {
    return { status: 'not_found', message: obj.message, cached: true };
  }
  return null;
}

async function writeCache(key: string, result: RawTcgdexCheck): Promise<void> {
  if (result.status === 'unknown') return;
  await setCacheEntry(key, JSON.stringify(result)).catch(() => {});
}

async function lookup(
  name: string,
  number: string,
  edition?: string | null
): Promise<RawTcgdexCheck> {
  const setIds = tcgdexSetCandidates(edition, number);
  const localIds = tcgdexLocalIdCandidates(number);
  let networkError = false;

  // 1) Direct set + localId lookup. Every candidate pairing (usually 1-8: a couple of sets
  // times a couple of zero-padding variants) is fired in parallel instead of one-by-one, so
  // trying several guesses costs one round trip, not several in series. The moment one
  // candidate resolves to a real card the rest are aborted.
  if (setIds.length > 0 && localIds.length > 0) {
    const pairs: Array<{ setId: string; localId: string }> = [];
    for (const setId of setIds) {
      for (const localId of localIds) pairs.push({ setId, localId });
    }

    const controller = new AbortController();
    const attempts = pairs.map(({ setId, localId }) =>
      fetchJson(`/en/sets/${encodeURIComponent(setId)}/${encodeURIComponent(localId)}`, controller.signal).then(
        (res) => ({ res, setId })
      )
    );

    const hit = await firstMatch(attempts, (a) => a.res.kind === 'ok');
    if (hit) {
      const card = cardFromSetResponse(hit.res.kind === 'ok' ? hit.res.data : null, hit.setId);
      if (card) {
        controller.abort(); // we have a winner, stop the remaining in-flight requests
        return {
          status: 'found',
          card: { ...card, setMypCode: card.setMypCode ?? tcgdexSetMypCode(hit.setId) ?? null },
          cached: false,
        };
      }
    }

    // No direct hit (or a malformed response slipped through `firstMatch`): every attempt
    // has settled by now (firstMatch only resolves null once all promises are done).
    const results = await Promise.all(attempts);
    const anyError = results.some((r) => r.res.kind === 'error');
    const allNotFound = results.every((r) => r.res.kind === 'not_found');
    networkError = anyError;

    if (anyError && !allNotFound) {
      // Some candidates failed (timeout/network) while we can't be sure the others covered
      // every real possibility: treat as a hiccup, caller falls back to MYP.
      return { status: 'unknown', reason: 'network' };
    }
    // Every mapped set/number combination returned 404. TCGdex may lag behind new
    // releases, so this is only a hint — callers still check MYP Cards (authority).
    if (setIds.length === 1 && allNotFound && results.length > 0) {
      return { status: 'not_found', message: notFoundMessage(name, number, edition), cached: false };
    }
  }

  // 2) Fallback: exact-name search filtered locally by localId. TCGdex's `localId=`
  // filter is a "contains" match, so we compare canonical numbers ourselves.
  const cleanName = String(name ?? '').trim();
  const wantNumber = canonicalNumberKey(number);
  if (!cleanName || !wantNumber || networkError) {
    return { status: 'unknown', reason: networkError ? 'network' : 'no_mapping' };
  }

  const res = await fetchJson(`/en/cards?name=eq:${encodeURIComponent(cleanName)}`);
  if (res.kind === 'error') return { status: 'unknown', reason: res.reason };
  if (res.kind === 'not_found' || !Array.isArray(res.data)) {
    return { status: 'unknown', reason: 'search_failed' };
  }

  const wantName = normalizeKey(cleanName);
  const matches = (res.data as unknown[])
    .map(cardFromBrief)
    .filter((card): card is TcgdexCard => Boolean(card))
    .filter((card) => localIdCanonical(card.localId) === wantNumber && normalizeKey(card.name) === wantName);

  if (matches.length === 0) {
    return { status: 'unknown', reason: 'not_in_search' };
  }

  // Prefer a card belonging to one of the mapped sets for this edition.
  const chosen =
    (setIds.length > 0 && matches.find((card) => Boolean(card.setId) && setIds.includes(card.setId as string))) ||
    matches[0];
  return {
    status: 'found',
    card: { ...chosen, setMypCode: chosen.setMypCode ?? null },
    cached: false,
  };
}

/**
 * Checks whether the card exists in the TCGdex catalog.
 * - `found`: card data (canonical English name, set id, image base URL...) plus a
 *   `confidence` score (0-100) and `mismatches` from cross-checking `ocrHints`
 *   (hp/stage/evolveFrom) against the catalog entry — all fields we already have for
 *   free from the same response, so this never costs an extra request.
 * - `not_found`: a mapped set was queried and the card does not exist there (definitive).
 * - `unknown`: no set mapping, invalid input or network failure.
 *
 * IMPORTANT: `not_found` is only a catalog hint, never a final rejection. TCGdex is
 * community-maintained and can lag behind MYP Cards on release day, so callers must
 * still try MYP Cards before rejecting a user's card. A `found` result with low
 * `confidence` is also only a hint that the OCR reading and the matched card disagree on
 * details (e.g. wrong number/print); callers should fall back to the slower MYP check
 * instead of trusting it blindly.
 */
export async function checkCardInTcgdex(
  name: string,
  number: string,
  edition?: string | null,
  ocrHints?: CardMatchHints | null
): Promise<TcgdexCheck> {
  const parsed = parseCardNumber(number);
  if (!parsed) return { status: 'unknown', reason: 'invalid_number' };

  const key = cacheKey(name, number, edition);
  let result: RawTcgdexCheck | null = await readCache(key);

  if (!result) {
    try {
      result = await lookup(name, number, edition);
      await writeCache(key, result);
    } catch {
      result = { status: 'unknown', reason: 'unexpected_error' };
    }
  }

  if (result.status !== 'found') return result;

  const { confidence, mismatches } = scoreCardMatch(ocrHints, result.card);
  return { ...result, confidence, mismatches };
}

/** Low-res card image URL from a TCGdex card, ready for React Native <Image>. */
export function tcgdexPreviewImage(card: TcgdexCard | null | undefined): string | null {
  return tcgdexImageUrl(card?.image, 'low');
}
