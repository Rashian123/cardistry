// TCGdex public catalog client (https://tcgdex.dev) — free, no API key.
// Used ONLY to validate that a card exists and to get canonical catalog data before
// spending a MYP Cards request. Prices stay on MYP Cards (BRL, mandatory attribution).
//
// Endpoints used:
//   GET /v2/en/sets/{setId}/{localId}  -> single card (direct, no search)
//   GET /v2/en/cards?name=eq:{name}    -> fallback search by exact English name
// Portuguese data is incomplete (pt has 126 sets, pt-br only 11), so existence checks
// always use `en`; localized names/images still come from MYP Cards.
import { normalizeEditionCode, normalizeKey, parseCardNumber } from './card-number';
import { isKnownEditionCode } from './edition-codes';
import { getCacheEntry, setCacheEntry } from './db';
import {
  canonicalNumberKey,
  cardMatchesSetTotal,
  cardNameMatches,
  firstMatch,
  localIdCanonical,
  scoreCardMatch,
  tcgdexImageUrl,
  tcgdexLocalIdCandidates,
  tcgdexSetCandidates,
  tcgdexSetMypCode,
  levenshteinDistance,
  type CardMatchHints,
  type TcgdexCard,
} from './tcgdex-catalog';

export type { CardMatchHints, TcgdexCard } from './tcgdex-catalog';

export const TCGDEX_URL = 'https://tcgdex.dev';
export const TCGDEX_BASE = 'https://api.tcgdex.net/v2';

export type TcgdexCheck =
  | {
      status: 'found';
      card: TcgdexCard;
      cached: boolean;
      confidence: number;
      mismatches: string[];
      /** Corrected collector number when the OCR misread a digit (e.g. Pawmo 036 -> 038). */
      correctedNumber?: string;
    }
  | { status: 'not_found'; message: string; cached: boolean }
  | { status: 'unknown'; reason: string };

/** Internal result of a lookup/cache read, before the OCR-hints confidence score is attached. */
type RawTcgdexCheck =
  | { status: 'found'; card: TcgdexCard; cached: boolean; correctedNumber?: string }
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

function asCount(value: unknown): number | null {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? num : null;
}

/**
 * TCGplayer market price (USD) from the detail response's `pricing.tcgplayer` block, used
 * for the instant USD->BRL estimate in the scan popup. Prefers the regular ("normal")
 * printing; falls back to any other variant, then to mid prices when market is missing.
 */
function extractUsdPrice(obj: Record<string, unknown>): number | null {
  const tcgplayer = asRecord(asRecord(obj.pricing)?.tcgplayer);
  if (!tcgplayer) return null;
  const variants: Record<string, unknown>[] = [];
  const normal = asRecord(tcgplayer.normal);
  if (normal) variants.push(normal);
  for (const [key, value] of Object.entries(tcgplayer)) {
    if (key === 'normal' || key === 'unit' || key === 'updated') continue;
    const variant = asRecord(value);
    if (variant) variants.push(variant);
  }
  for (const field of ['marketPrice', 'midPrice'] as const) {
    for (const variant of variants) {
      const price = Number(variant[field]);
      if (Number.isFinite(price) && price > 0) return price;
    }
  }
  return null;
}

function cardFromSetResponse(data: unknown, fallbackSetId: string): TcgdexCard | null {
  const obj = asRecord(data);
  if (!obj || typeof obj.name !== 'string' || typeof obj.localId !== 'string') return null;
  const set = asRecord(obj.set);
  const setId = typeof set?.id === 'string' ? set.id : fallbackSetId;
  const cardCount = asRecord(set?.cardCount);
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
    setOfficialCount: asCount(cardCount?.official),
    setTotalCount: asCount(cardCount?.total),
    usdPrice: extractUsdPrice(obj),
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

function cacheNumberKey(number: string): string {
  const parsed = parseCardNumber(number);
  return parsed?.canonical ?? String(number ?? '').trim().toLowerCase();
}

function cacheKey(name: string, number: string, edition?: string | null): string {
  const ed = String(edition ?? '').trim().toUpperCase();
  return `tcgdex:check:v4:${ed}|${cacheNumberKey(number)}|${normalizeKey(name)}`;
}

function genericCacheKey(name: string, number: string): string {
  return `tcgdex:check:v4:|${cacheNumberKey(number)}|${normalizeKey(name)}`;
}

/** True when a cached found card belongs to the requested edition (or no edition was given). */
function cardMatchesEdition(card: TcgdexCard, edition?: string | null, number?: string): boolean {
  const ed = normalizeEditionCode(edition);
  if (!ed) return true;
  if (number) {
    const sets = tcgdexSetCandidates(edition, number);
    if (card.setId && sets.includes(card.setId)) return true;
  }
  if (card.setMypCode && normalizeEditionCode(card.setMypCode) === ed) return true;
  return false;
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

type SearchResult =
  | { ok: true; cards: TcgdexCard[] }
  | { ok: false; error: string };

async function searchCardsByExactName(lang: 'en' | 'pt', name: string): Promise<SearchResult> {
  const res = await fetchJson(`/${lang}/cards?name=eq:${encodeURIComponent(name)}`);
  if (res.kind === 'error') return { ok: false, error: res.reason };
  if (res.kind === 'not_found' || !Array.isArray(res.data)) return { ok: true, cards: [] };
  const cards = (res.data as unknown[])
    .map(cardFromBrief)
    .filter((card): card is TcgdexCard => Boolean(card));
  return { ok: true, cards };
}

/** Substring name search (case-insensitive): used only as a fuzzy fallback for OCR typos. */
async function searchCardsByNameLike(lang: 'en' | 'pt', pattern: string): Promise<SearchResult> {
  const res = await fetchJson(`/${lang}/cards?name=like:${encodeURIComponent(pattern)}`);
  if (res.kind === 'error') return { ok: false, error: res.reason };
  if (res.kind === 'not_found' || !Array.isArray(res.data)) return { ok: true, cards: [] };
  const cards = (res.data as unknown[])
    .map(cardFromBrief)
    .filter((card): card is TcgdexCard => Boolean(card));
  return { ok: true, cards };
}

/** True when two collector numbers differ by a single OCR digit ("36" vs "38"). */
function numericBaseClose(a: string, b: string): boolean {
  if (!/^\d+$/.test(a) || !/^\d+$/.test(b)) return false;
  if (a === b) return false;
  // Compare zero-padded to the same width: canonical numbers strip leading zeros, so
  // "007" (canonical "7") vs "077" (canonical "77") is a one-digit OCR error.
  const width = Math.max(a.length, b.length);
  const pa = a.padStart(width, '0');
  const pb = b.padStart(width, '0');
  let diff = 0;
  for (let i = 0; i < width; i += 1) {
    if (pa[i] !== pb[i]) diff += 1;
    if (diff > 1) return false;
  }
  return diff === 1;
}

function correctedNumberFor(originalNumber: string, localId: string): string | undefined {
  const parsed = parseCardNumber(originalNumber);
  if (!parsed) return undefined;
  const display = parsed.display;
  if (!display.includes('/') || display.endsWith('/∞')) return undefined;
  const total = display.split('/')[1];
  return parseCardNumber(`${localId}/${total}`)?.display;
}

function nameLikePrefix(raw: string): string | null {
  const letters = normalizeKey(raw).replace(/[^a-z0-9]/g, '');
  if (letters.length < 3) return null;
  return letters.slice(0, Math.min(4, letters.length));
}

/**
 * Fuzzy catalog fallback for OCR typos (free TCGdex requests, cached like any lookup):
 * - name typo ("Smoll v" -> Smoliv, "Darkral" -> Darkrai) via a prefix `like` search;
 * - one misread number digit with the same name/set ("Pawmo 036/103" -> me06-038).
 * Only accepts a unique candidate whose set total matches the printed total, and fetches
 * the full card detail so hp/stage/evolveFrom still cross-check the match.
 */
async function lookupFuzzy(
  name: string,
  number: string,
  edition?: string | null
): Promise<{ card: TcgdexCard; correctedNumber?: string } | null> {
  const wantNumber = canonicalNumberKey(number);
  const prefix = nameLikePrefix(name);
  if (!wantNumber || !prefix) return null;
  let setIds = tcgdexSetCandidates(edition, number);
  const wantName = normalizeKey(name);

  const runSearch = async (restrictSets: boolean) => {
    const seen = new Set<string>();
    const matches: TcgdexCard[] = [];
    for (const lang of ['en', 'pt'] as const) {
      const res = await searchCardsByNameLike(lang, prefix);
      if (!res.ok) continue;
      for (const card of res.cards) {
        if (seen.has(card.id) || !card.setId) continue;
        seen.add(card.id);
        if (restrictSets && setIds.length > 0 && !setIds.includes(card.setId)) continue;
        if (!cardNameMatches(name, card.name)) continue;
        if (!cardMatchesSetTotal(card, number)) continue;
        matches.push(card);
      }
      if (matches.length > 0) break;
    }
    return matches;
  };

  let nameMatches: TcgdexCard[] = await runSearch(true);
  // If the mapped edition produced no candidates, the edition is probably misread:
  // retry without the set restriction so the MYP-code proximity filter can resolve it.
  if (nameMatches.length === 0 && setIds.length > 0) {
    setIds = [];
    nameMatches = await runSearch(false);
  }
  if (nameMatches.length === 0) return null;

  // Edition misread: when no set is mapped for the OCR edition code, try to resolve the
  // real set by matching the card's printed MYP code to the (possibly misread) code.
  // Only accept a unique, close set so we never guess across unrelated editions.
  let setIdsResolved = setIds;
  if (setIds.length === 0 && edition && nameMatches.length > 1) {
    const ed = normalizeEditionCode(edition);
    if (ed) {
      const close = nameMatches.filter((card) => {
        const myp = normalizeEditionCode(card.setMypCode);
        return Boolean(myp) && levenshteinDistance(myp!, ed) <= 2;
      });
      const distinctSets = new Set(close.map((c) => c.setId).filter(Boolean));
      if (close.length > 0 && distinctSets.size === 1) {
        nameMatches = close;
        setIdsResolved = [...distinctSets] as string[];
      }
    }
  }
  const setIdsFinal = setIdsResolved.length > 0 ? setIdsResolved : setIds;

  // Prefer the card whose number matches or differs by one OCR digit. If none does,
  // accept a unique title match inside the mapped set: the number was misread (e.g.
  // "Purrloin 080/103" while me06 has only Purrloin 064/103) and the detail lookup
  // below supplies the correctedNumber.
  const nearNumber = nameMatches.filter((card) => {
    const local = localIdCanonical(card.localId);
    if (!local) return false;
    // Without a mapped set code, a near-but-wrong number is not enough evidence: the
    // name exists in many sets ("Articuno 022/103" must not become bw4-27 Articuno 027/103).
    if (setIdsFinal.length === 0) return local === wantNumber;
    return local === wantNumber || numericBaseClose(local, wantNumber);
  });
  let chosenPool: TcgdexCard[];
  if (nearNumber.length > 0) {
    const inMappedSet =
      setIdsFinal.length > 0 ? nearNumber.filter((c) => c.setId && setIdsFinal.includes(c.setId)) : [];
    const pool = inMappedSet.length > 0 ? inMappedSet : nearNumber;
    const exactNumber = pool.filter((c) => localIdCanonical(c.localId) === wantNumber);
    chosenPool = exactNumber.length > 0 ? exactNumber : pool;
  } else if (nameMatches.length === 1 && (setIdsFinal.length > 0 || !isKnownEditionCode(normalizeEditionCode(edition)))) {
    chosenPool = nameMatches;
  } else {
    return null;
  }
  // Ambiguous matches (same name+number in several sets, or several nearby numbers) are
  // left for MYP Cards to confirm instead of guessing.
  if (chosenPool.length !== 1) return null;
  const brief = chosenPool[0];
  if (!brief.setId) return null;

  const detailRes = await fetchJson(
    `/en/sets/${encodeURIComponent(brief.setId)}/${encodeURIComponent(brief.localId)}`
  );
  const detail = detailRes.kind === 'ok' ? cardFromSetResponse(detailRes.data, brief.setId) : null;
  if (!detail || !cardMatchesSetTotal(detail, number) || !cardNameMatches(name, detail.name)) return null;
  const local = localIdCanonical(detail.localId);
  if (!local) return null;
  const correctedNumber = local === wantNumber ? undefined : correctedNumberFor(number, detail.localId);
  if (local !== wantNumber && !correctedNumber) return null;
  return {
    card: { ...detail, setMypCode: detail.setMypCode ?? tcgdexSetMypCode(detail.setId) ?? null },
    correctedNumber,
  };
}

/**
 * TCGdex `name=eq:` is case-sensitive; OCR titles are often all-caps/lowercase and PT-BR
 * trainer cards only exist under the `pt` locale. Try the raw name, a per-word capitalized
 * variant (keeping acronyms like "VMAX") and a title-case variant, in `en` then `pt`.
 */
function titleCaseCardName(value: string): string {
  return value
    .toLowerCase()
    .replace(/(^|[\s\-'])([a-zà-öø-ÿ])/g, (_m, pre: string, ch: string) => pre + ch.toUpperCase())
    .replace(/\s+(De|Da|Do|Das|Dos|E|Of|The)\b/g, (_m, word: string) => ` ${word.toLowerCase()}`);
}

function nameSearchVariants(raw: string): string[] {
  const clean = raw.trim().replace(/\s+/g, ' ');
  const out: string[] = [];
  const add = (value: string) => {
    if (value && !out.includes(value)) out.push(value);
  };
  add(clean);
  add(clean.replace(/(^|[\s\-'])([a-zà-öø-ÿ])/g, (_m, pre: string, ch: string) => pre + ch.toUpperCase()));
  add(titleCaseCardName(clean));
  return out.slice(0, 4);
}

async function lookup(
  name: string,
  number: string,
  edition?: string | null
): Promise<RawTcgdexCheck> {
  let setIds = tcgdexSetCandidates(edition, number);
  const localIds = tcgdexLocalIdCandidates(number);

  // 1) Direct set + localId lookup. Every candidate pairing (usually 1-8: a couple of sets
  // times a couple of zero-padding variants) is fired in parallel instead of one-by-one, so
  // trying several guesses costs one round trip, not several in series. The moment one
  // candidate resolves to a real card whose set total matches the printed total the rest
  // are aborted. Cards whose set total disagrees (e.g. "034/1030" or "071/103" on a
  // 95-card set) are rejected — the localId alone can point to an unrelated card.
  if (setIds.length > 0 && localIds.length > 0) {
    const pairs: Array<{ setId: string; localId: string }> = [];
    for (const setId of setIds) {
      for (const localId of localIds) pairs.push({ setId, localId });
    }

    const controller = new AbortController();
    const attempts = pairs.map(({ setId, localId }) =>
      fetchJson(`/en/sets/${encodeURIComponent(setId)}/${encodeURIComponent(localId)}`, controller.signal).then(
        (res) => ({
          res,
          setId,
          card: res.kind === 'ok' ? cardFromSetResponse(res.data, setId) : null,
        })
      )
    );

    const isValidHit = (attempt: { res: JsonResult; card: TcgdexCard | null }) =>
      attempt.res.kind === 'ok' && Boolean(attempt.card) && cardMatchesSetTotal(attempt.card, number);
    const hit = await firstMatch(attempts, isValidHit);
    if (hit && hit.card) {
      controller.abort(); // we have a winner, stop the remaining in-flight requests
      let card = hit.card;
      // PT-BR Trainer names differ from the English catalog (e.g. "Ordem da Chefia" vs
      // "Boss's Orders"). Before treating a name mismatch as a wrong card, check the
      // Portuguese card at the same set/number; TCGdex's `pt` locale is free.
      if (!cardNameMatches(name, card.name)) {
        const ptRes = await fetchJson(
          `/pt/sets/${encodeURIComponent(hit.setId)}/${encodeURIComponent(card.localId)}`
        );
        if (ptRes.kind === 'ok') {
          const ptCard = cardFromSetResponse(ptRes.data, hit.setId);
          if (ptCard && cardNameMatches(name, ptCard.name)) card = ptCard;
        }
      }
      return {
        status: 'found',
        card: { ...card, setMypCode: card.setMypCode ?? tcgdexSetMypCode(hit.setId) ?? null },
        cached: false,
      };
    }

    // No valid hit: every attempt has settled by now (firstMatch only resolves null once
    // all promises are done). Any network hiccup means we can't be sure; otherwise every
    // mapped set was checked (all sets for this edition, including multi-set editions like
    // LOR -> swsh11 + swsh11tg), so this is a definitive catalog miss/hint — short-circuit
    // instead of falling into the case-sensitive name search.
    const results = await Promise.all(attempts);
    if (results.some((r) => r.res.kind === 'error')) {
      return { status: 'unknown', reason: 'network' };
    }
    // If a card existed at this number but its set total disagreed with the printed
    // denominator (e.g. "Zarude 071/103 • MA" -> ex4-071 Archie in a 95-card set), the
    // printed edition was probably misread: fall through to the name search so the real
    // card in another set can still be found (me06-071 Zarude, 103 cards). Every
    // candidate 404 = definitive miss for this mapped set; short-circuit instead.
    const sawRejectedCard = results.some((r) => r.res.kind === 'ok' && Boolean(r.card));
    if (!sawRejectedCard) {
      // The printed edition may be misread (e.g. "DRM" instead of "DLR"): the mapped
      // set had no card at this number. Drop the (wrong) set restriction and let the
      // name search below resolve the real set by MYP-code proximity.
      setIds = [];
    }
  }

  // 2) Fallback: exact-name search filtered locally by localId. TCGdex's `localId=`
  // filter is a "contains" match, so we compare canonical numbers ourselves. Case variants
  // and the `pt` locale cover all-caps OCR titles and PT-BR Trainer names.
  const cleanName = String(name ?? '').trim();
  const wantNumber = canonicalNumberKey(number);
  if (!cleanName || !wantNumber) {
    return { status: 'unknown', reason: 'no_mapping' };
  }

  const wantName = normalizeKey(cleanName);
  let networkFailed = false;
  for (const lang of ['en', 'pt'] as const) {
    for (const variant of nameSearchVariants(cleanName)) {
      const res = await searchCardsByExactName(lang, variant);
      if (!res.ok) {
        networkFailed = true;
        continue;
      }
      const matches = res.cards.filter(
        (card) =>
          localIdCanonical(card.localId) === wantNumber &&
          normalizeKey(card.name) === wantName &&
          cardMatchesSetTotal(card, number)
      );
      if (matches.length > 0) {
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
    }
  }

  if (networkFailed) return { status: 'unknown', reason: 'network' };
  return { status: 'not_found', message: notFoundMessage(name, number, edition), cached: false };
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
  const genericKey = genericCacheKey(name, number);

  let result: RawTcgdexCheck | null = await readCache(key);
  if (result && result.status === 'found' && !cardMatchesSetTotal(result.card, number)) {
    result = null;
  }
  // A found result cached without an edition is still valid when the card belongs to the
  // requested edition — avoids cache misses when OCR toggles the set code between frames.
  if (!result && edition && genericKey !== key) {
    const generic = await readCache(genericKey);
    if (
      generic &&
      generic.status === 'found' &&
      cardMatchesSetTotal(generic.card, number) &&
      cardMatchesEdition(generic.card, edition, number)
    ) {
      result = generic;
    }
  }

  if (!result) {
    try {
      result = await lookup(name, number, edition);
      // Fuzzy fallback for OCR typos: wrong title spelling ("Smoll v" -> Smoliv) or one
      // misread digit with the same name/set ("Pawmo 036/103" -> me06-038 Pawmo).
      const needsFuzzy =
        result.status === 'not_found' ||
        (result.status === 'found' && !cardNameMatches(name, result.card.name));
      if (needsFuzzy) {
        let fuzzy = await lookupFuzzy(name, number, edition).catch(() => null);
        // Edition misread (e.g. Purrloin read as "DR" while TCGdex has it in DLR): retry
        // without the set code so a unique title match can still correct the number.
        if (!fuzzy && edition) {
          fuzzy = await lookupFuzzy(name, number, null).catch(() => null);
        }
        if (fuzzy) {
          result = {
            status: 'found',
            card: fuzzy.card,
            cached: false,
            correctedNumber: fuzzy.correctedNumber,
          };
        }
      }
      await writeCache(key, result);
      if (result.status === 'found' && genericKey !== key) {
        await writeCache(genericKey, result);
      }
    } catch {
      result = { status: 'unknown', reason: 'unexpected_error' };
    }
  }

  if (result.status !== 'found') return result;

  const { confidence, mismatches } = scoreCardMatch(
    { ...(ocrHints ?? {}), name: ocrHints?.name ?? name },
    result.card
  );
  return { ...result, confidence, mismatches };
}

/** Low-res card image URL from a TCGdex card, ready for React Native <Image>. */
export function tcgdexPreviewImage(card: TcgdexCard | null | undefined): string | null {
  return tcgdexImageUrl(card?.image, 'low');
}

/**
 * Direct TCGdex lookup by set id + localId (used by the on-device visual matcher,
 * which knows the exact card identity but has no OCR title to search for).
 * Cached like any other lookup (7 days found / 24h miss).
 */
export async function lookupTcgdexSetCard(
  setId: string,
  localId: string
): Promise<TcgdexCard | null> {
  const key = `tcgdex:visual:${setId}|${localId}`;
  const cached = await readCache(key).catch(() => null);
  if (cached && cached.status === 'found') return cached.card;
  if (cached && cached.status === 'not_found') return null;

  const res = await fetchJson(
    `/en/sets/${encodeURIComponent(setId)}/${encodeURIComponent(localId)}`
  );
  if (res.kind === 'ok') {
    const card = cardFromSetResponse(res.data, setId);
    if (card && card.name && card.localId) {
      const withMyp = { ...card, setMypCode: card.setMypCode ?? tcgdexSetMypCode(setId) ?? null };
      await writeCache(key, { status: 'found', card: withMyp, cached: false });
      return withMyp;
    }
  }
  if (res.kind === 'not_found') {
    await writeCache(key, {
      status: 'not_found',
      message: `Card não encontrado: ${setId}/${localId}`,
      cached: false,
    });
  }
  return null;
}
