// Prices and catalog from the public MYP Cards API, with a 4h local SQLite cache.
// No backend needed: the app talks straight to https://mypcards.com/api/v1.
import { getCacheEntry, setCacheEntry } from './db';
import {
  apiGet,
  CACHE_TTL_MS,
  MYP_CARDS_URL,
  MypApiError,
  normalizeKey,
  normalizedFromCode,
  numberFromCardCode,
  parseCardNumber,
  type MypCard,
  type MypPrice,
} from './mypcards';
import { cardCodeCandidates, encodeBase64Ascii, normalizeEditionCode } from './card-number';
import { checkCardInTcgdex } from './tcgdex';

export { MYP_CARDS_URL };

export type PriceOffer = {
  store: string;
  price: number;
  condition: string;
  language: string;
  foil: boolean;
  quantity: number;
};

export type PriceCard = {
  code: string;
  name: string;
  namePt: string;
  edition: string;
  editionName: string;
  number: string;
  image: string | null;
  link: string | null;
};

export type PriceData = {
  minPrice: number | null;
  minNM: number | null;
  avgPrice?: number | null;
  offers: PriceOffer[];
  cachedAt: string;
  stale?: boolean;
  source?: string;
  card?: PriceCard;
  attribution?: { name: string; url: string };
};

export type PriceResult =
  | { status: 'ok'; data: PriceData }
  | { status: 'error'; message: string };

export type SearchResult = {
  code: string;
  name: string;
  nameEn?: string;
  edition: string;
  editionName?: string;
  number: string;
  image?: string | null;
  link?: string | null;
  minPrice: number | null;
  avgPrice?: number | null;
  offers: PriceOffer[];
};

const ATTRIBUTION = { name: 'MYP Cards', url: MYP_CARDS_URL };

function parsePrice(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? num : null;
}

function buildOffers(prices: MypPrice[] | undefined, minPrice: number | null): PriceOffer[] {
  const offers = (Array.isArray(prices) ? prices : [])
    .map((p) => ({
      store: ATTRIBUTION.name,
      price: parsePrice(p.min_price),
      condition: p.printing || 'Normal',
      language: p.language || '—',
      foil: /foil|holo/i.test(`${p.printing ?? ''}`),
      quantity: 1,
    }))
    .filter((o): o is PriceOffer => o.price !== null);

  if (offers.length === 0 && minPrice !== null) {
    offers.push({
      store: ATTRIBUTION.name,
      price: minPrice,
      condition: 'NM',
      language: '—',
      foil: false,
      quantity: 1,
    });
  }
  return offers;
}

function toPriceData(card: MypCard, stale = false): PriceData {
  const minPrice = parsePrice(card.min_price);
  const offers = buildOffers(card.prices, minPrice);

  return {
    minPrice,
    minNM: minPrice,
    avgPrice: parsePrice(card.avg_price),
    offers,
    cachedAt: new Date().toISOString(),
    source: ATTRIBUTION.name,
    attribution: ATTRIBUTION,
    stale,
    card: {
      code: card.card_code,
      name: card.name_en || card.name_pt || '',
      namePt: card.name_pt || card.name_en || '',
      edition: card.edition_code || '',
      editionName: card.edition_en || card.edition_pt || '',
      number: normalizedFromCode(card.card_code) || '',
      image: card.img_en || card.img_pt || null,
      link: card.link || null,
    },
  };
}

function toSearchResult(card: MypCard): SearchResult {
  const minPrice = parsePrice(card.min_price);
  return {
    code: card.card_code,
    name: card.name_pt || card.name_en || '',
    nameEn: card.name_en || undefined,
    edition: card.edition_code || '',
    editionName: card.edition_en || card.edition_pt || '',
    number: normalizedFromCode(card.card_code) || '',
    image: card.img_en || card.img_pt || null,
    link: card.link || null,
    minPrice,
    avgPrice: parsePrice(card.avg_price),
    offers: buildOffers(card.prices, minPrice),
  };
}

const nameCacheKey = (name: string) => `cards:${normalizeKey(name)}`;

function parseCachedCards(raw: string): MypCard[] | null {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as MypCard[]) : null;
  } catch {
    return null;
  }
}

function parseCachedCard(raw: string): MypCard | null {
  try {
    const parsed = JSON.parse(raw) as MypCard;
    return parsed && typeof parsed.card_code === 'string' ? parsed : null;
  } catch {
    return null;
  }
}

function isFreshCacheTimestamp(updatedAt: string, now = Date.now()): boolean {
  const age = now - new Date(updatedAt).getTime();
  return Number.isFinite(age) && age >= 0 && age < CACHE_TTL_MS;
}

function findMatchingMypCard(
  cards: MypCard[],
  name: string,
  normalized: NonNullable<ReturnType<typeof parseCardNumber>>,
  editionCode: string | null | undefined,
  hasTotal: boolean
): MypCard | null {
  const exactName = normalizeKey(name);
  const canonicalOf = (c: MypCard): string | null => numberFromCardCode(c.card_code)?.canonical ?? null;
  let matches = cards.filter((c) => canonicalOf(c) === normalized.canonical);
  if (matches.length === 0 && hasTotal) {
    // OCR can misread the set total (e.g. 081/103 -> 081/1030, 034/103 -> 034/1030).
    // Match on the collector number prefix: with a known edition require the same
    // edition; without one only accept an unambiguous base-number match.
    const base = normalized.canonical.split('/')[0];
    const baseMatches = cards.filter((c) => {
      const canonical = canonicalOf(c);
      if (!canonical || canonical.split('/')[0] !== base) return false;
      if (!editionCode) return true;
      return normalizeKey(c.edition_code || '') === normalizeKey(editionCode);
    });
    if (editionCode || baseMatches.length === 1) {
      matches = baseMatches;
    }
  }
  return (
    matches.find(
      (c) => normalizeKey(c.name_pt || '') === exactName || normalizeKey(c.name_en || '') === exactName
    ) ||
    matches[0] ||
    null
  );
}

/**
 * All MYP cards with this exact name (MYP search is exact-match, case-insensitive).
 * Uses the local 4h cache; falls back to stale cache if MYP is unreachable.
 */
async function getCardsByName(
  name: string,
  priority: 'high' | 'low' = 'high'
): Promise<{ cards: MypCard[]; stale: boolean }> {
  const key = nameCacheKey(name);
  const cached = await getCacheEntry(key).catch(() => null);
  const cachedCards = (): MypCard[] | null => (cached ? parseCachedCards(cached.value) : null);

  if (cached && isFreshCacheTimestamp(cached.updatedAt)) {
    const cards = cachedCards();
    if (cards) return { cards, stale: false };
  }

  try {
    const data = await apiGet<{ cards?: MypCard[] }>(`/pokemon/carta/${encodeURIComponent(name.trim())}`, {
      priority,
    });
    const cards = Array.isArray(data.cards) ? data.cards : [];
    await setCacheEntry(key, JSON.stringify(cards)).catch(() => {});
    return { cards, stale: false };
  } catch (err) {
    const cards = cachedCards();
    if (cards) return { cards, stale: true };
    throw err;
  }
}

/**
 * Price lookup for a card (name + collector number, e.g. "Charizard", "4/102").
 * Works offline after the first lookup for that card name (stale cache).
 *
 * Slashless promos / cards without a set total (e.g. "098/∞") are not returned by MYP's
 * exact-name search when MYP stores the card under a variant name ("Zapdos (30th
 * Celebration)"). When the edition/set code printed on the card is known (e.g. "MEP"),
 * we look the card up directly by card_code via GET /pokemon/precos/{base64(codigo)}.
 */
export type FetchPriceOptions = {
  /** Skip the TCGdex existence check (used after a caller already validated the card). */
  skipTcgdexCheck?: boolean;
  /** 'low' for background refresh jobs; interactive scans use 'high' (default). */
  priority?: 'high' | 'low';
  /** Try the exact MYP card_code before the name search (used after catalog validation). */
  preferCodeLookup?: boolean;
};

export async function fetchPrice(
  name: string,
  number: string,
  edition?: string | null,
  options?: FetchPriceOptions
): Promise<PriceResult> {
  const normalized = parseCardNumber(number);
  if (!normalized) {
    return {
      status: 'error',
      message: `Número inválido: "${number}". Use o formato 004/102, TG05/TG30, SWSH020 ou 098/∞ (sem total).`,
    };
  }
  const editionCode = normalizeEditionCode(edition);
  if (!name.trim() && !editionCode) {
    return { status: 'error', message: 'Informe o nome da carta.' };
  }

  const priority = options?.priority === 'low' ? 'low' : 'high';
  const hasTotal = normalized.display.includes('/') && !normalized.display.endsWith('/∞');
  let codeLookupAttempted = false;

  // With an edition/set code, try the exact canonical card_code. This is the only way to
  // reach cards like MEP Zapdos 098 whose MYP name is "Zapdos (30th Celebration)".
  // Only the single canonical code is tried: MYP 404s cost a full queue slot, and
  // extra padding variants were wasting 10s+ per wrong guess.
  const tryCodeLookup = async (): Promise<PriceResult | null> => {
    if (!editionCode || codeLookupAttempted) return null;
    codeLookupAttempted = true;
    const code = cardCodeCandidates(editionCode, number)[0];
    if (!code) return null;
    try {
      const { card, stale } = await getCardByCode(code, priority);
      if (card) return { status: 'ok', data: toPriceData(card, stale) };
    } catch {
      // Network/Cloudflare error: let the name lookup below try (it may have stale cache).
    }
    return null;
  };

  // 1) Free catalog check on TCGdex before spending a MYP Cards request. A hit gives us
  //    the canonical catalog set/number; a miss is only a hint and must never block the
  //    card (TCGdex can lag behind new MYP releases).
  let tcgdexFound = false;
  if (!options?.skipTcgdexCheck) {
    const check = await checkCardInTcgdex(name, number, edition);
    tcgdexFound = check.status === 'found';
  }

  // 2) Exact MYP card_code lookup is the most reliable path when the set is known
  //    (works for renamed promos and saves a name-search request).
  if (editionCode && (tcgdexFound || options?.preferCodeLookup)) {
    const viaCode = await tryCodeLookup();
    if (viaCode) return viaCode;
  }

  // Slashless/number-less-total cards (promos) usually fail name search, so try the
  // exact code first when the printed set code is known.
  if (!hasTotal) {
    const viaCode = await tryCodeLookup();
    if (viaCode) return viaCode;
  }

  if (name.trim()) {
    try {
      const { cards, stale } = await getCardsByName(name, priority);
      const card = findMatchingMypCard(cards, name, normalized, editionCode, hasTotal);

      if (card) return { status: 'ok', data: toPriceData(card, stale) };

      // Cards with a total are normally found by name; if not, the edition may be the
      // only way (e.g. MYP renamed the card). Try the exact code before giving up.
      if (hasTotal) {
        const viaCode = await tryCodeLookup();
        if (viaCode) return viaCode;
      }

      const slashlessHint =
        !editionCode && !hasTotal
          ? ' Se a carta não tem total (ex.: 098/∞), informe a edição/set impressa nela (ex.: MEP) no campo "Edição / set".'
          : '';
      return {
        status: 'error',
        message: `Carta não encontrada no MYP Cards: ${name} (${normalized.display}).${slashlessHint} Confira o nome completo${
          editionCode ? `, a edição ${editionCode}` : ''
        } e o número.`,
      };
    } catch (err) {
      return {
        status: 'error',
        message: err instanceof Error ? err.message : 'Falha ao consultar o MYP Cards',
      };
    }
  }

  const viaCode = await tryCodeLookup();
  if (viaCode) return viaCode;

  return {
    status: 'error',
    message: `Carta não encontrada no MYP Cards para ${editionCode} (${normalized.display}). Confira a edição/set e o número.`,
  };
}

const codeCacheKey = (code: string) => `card-code:${code.toLowerCase()}`;

/** Looks up one exact card by its MYP card_code (cached 4h, stale fallback offline). */
async function getCardByCode(
  code: string,
  priority: 'high' | 'low' = 'high'
): Promise<{ card: MypCard | null; stale: boolean }> {
  const key = codeCacheKey(code);
  const cached = await getCacheEntry(key).catch(() => null);
  const cachedCard = (): MypCard | null => (cached ? parseCachedCard(cached.value) : null);

  if (cached && isFreshCacheTimestamp(cached.updatedAt)) {
    const card = cachedCard();
    if (card) return { card, stale: false };
  }

  try {
    const encoded = encodeURIComponent(encodeBase64Ascii(code));
    const card = await apiGet<MypCard>(`/pokemon/precos/${encoded}`, { priority });
    if (!card || typeof card.card_code !== 'string') return { card: null, stale: false };
    await setCacheEntry(key, JSON.stringify(card)).catch(() => {});
    return { card, stale: false };
  } catch (err) {
    if (err instanceof MypApiError && (err.status === 404 || err.code === 'card_not_found')) {
      return { card: null, stale: false };
    }
    const staleCard = cachedCard();
    if (staleCard) return { card: staleCard, stale: true };
    throw err;
  }
}

async function readCachedCardsByName(name: string): Promise<MypCard[]> {
  const cached = await getCacheEntry(nameCacheKey(name)).catch(() => null);
  if (!cached || !isFreshCacheTimestamp(cached.updatedAt)) return [];
  return parseCachedCards(cached.value) ?? [];
}

async function readCachedCardByCode(code: string): Promise<MypCard | null> {
  const cached = await getCacheEntry(codeCacheKey(code)).catch(() => null);
  if (!cached || !isFreshCacheTimestamp(cached.updatedAt)) return null;
  return parseCachedCard(cached.value);
}

/**
 * Fresh MYP Cards price already stored in the local cache for this card, read without
 * any network request. The scan popup uses it to show the authoritative MYP price
 * instantly; when it returns null, the popup falls back to the TCGdex USD->BRL estimate.
 */
export async function getCachedMypPrice(
  name: string,
  number: string,
  edition?: string | null
): Promise<PriceData | null> {
  const normalized = parseCardNumber(number);
  if (!normalized) return null;
  const editionCode = normalizeEditionCode(edition);
  const hasTotal = normalized.display.includes('/') && !normalized.display.endsWith('/∞');
  const cleanName = name.trim();

  // Same lookup order as fetchPrice: exact card_code first when the set is known.
  if (editionCode) {
    const code = cardCodeCandidates(editionCode, number)[0];
    if (code) {
      const card = await readCachedCardByCode(code);
      if (card) return toPriceData(card, false);
    }
  }

  if (cleanName) {
    const cards = await readCachedCardsByName(cleanName);
    if (cards.length > 0) {
      const card = findMatchingMypCard(cards, cleanName, normalized, editionCode, hasTotal);
      if (card) return toPriceData(card, false);
    }
  }

  return null;
}

/** True when a collector number has no set total ("098", "098/∞", "SWSH020"). */
function isTotalLessNumber(number: string): boolean {
  const normalized = parseCardNumber(number);
  if (!normalized) return false;
  const display = normalized.display;
  return !display.includes('/') || display.endsWith('/∞');
}

/**
 * Search cards by exact name on MYP Cards (returns every edition with its current price).
 * Also accepts "SET NUMBER" (e.g. "MEP 098", "MEP 98/∞") and a raw MYP card_code
 * (e.g. "pokemon_mep_098"), which is how cards without a set total are found.
 */
export async function searchByName(name: string): Promise<SearchResult[]> {
  const query = name.trim();
  if (!query) return [];

  // Explicit card_code (e.g. pokemon_mep_098).
  if (/^pokemon_[a-z0-9-]+_[a-z0-9/-]+$/i.test(query)) {
    const { card } = await getCardByCode(query.toLowerCase()).catch(() => ({ card: null, stale: false }));
    return card ? [toSearchResult(card)] : [];
  }

  // "SET NUMBER" (e.g. "MEP 098", "MEP 98/∞", "MEP 098/∞").
  const editionNumber = query.match(
    /^([A-Za-z0-9]{2,8}(?:-[A-Za-z0-9]{1,4})?)\s+(\d{1,3}(?:\s*\/\s*(?:\d{1,4}|∞|\?\?|0{1,3}))?)$/
  );
  if (editionNumber && isTotalLessNumber(editionNumber[2])) {
    const codes = cardCodeCandidates(editionNumber[1], editionNumber[2]);
    for (const code of codes) {
      const { card } = await getCardByCode(code).catch(() => ({ card: null, stale: false }));
      if (card) return [toSearchResult(card)];
    }
    return [];
  }

  const { cards } = await getCardsByName(query);
  return cards.map(toSearchResult);
}
