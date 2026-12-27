// Pure helpers around the generated TCGdex set mapping (lib/tcgdex-sets.ts).
// Kept dependency-free (only card-number) so it can be compiled/tested without RN.
import { normalizeEditionCode, normalizeKey, parseCardNumber } from './card-number';
import { TCGDEX_EDITION_SETS, TCGDEX_SET_CARD_COUNTS, TCGDEX_SET_MYP } from './tcgdex-sets';

export type TcgdexCard = {
  id: string;
  localId: string;
  name: string;
  /** Base image URL, e.g. https://assets.tcgdex.net/en/me/me06/060 (append /low.png or /high.png). */
  image?: string | null;
  rarity?: string | null;
  setId?: string | null;
  setName?: string | null;
  /** MYP edition code for this set (e.g. DLR, SV1, SWSHP), when mapped. */
  setMypCode?: string | null;
  /** Fields below only come from a direct /sets/{set}/{localId} lookup (not the brief search result). */
  hp?: number | null;
  /** Raw TCGdex stage ("Basic", "Stage1", "Stage2", ...), see normalizeTcgdexStage. */
  stage?: string | null;
  evolveFrom?: string | null;
  illustrator?: string | null;
  /** Printed set totals from the set metadata (official = regular print total, total = with secrets). */
  setOfficialCount?: number | null;
  setTotalCount?: number | null;
  /** TCGdex/TCGplayer market price in USD (direct detail lookup only) — instant BRL estimate until MYP responds. */
  usdPrice?: number | null;
};

/** OCR-readable fields used to cross-check a catalog match without any extra request. */
export type CardMatchHints = {
  name?: string | null;
  hp?: number | null;
  stage?: 'basic' | 'stage1' | 'stage2' | null;
  evolveFrom?: string | null;
};

/** TCGdex stage strings ("Basic", "Stage1", "Stage2", "VMAX", ...) -> OCR's normalized stage. */
export function normalizeTcgdexStage(raw?: string | null): 'basic' | 'stage1' | 'stage2' | null {
  const key = String(raw ?? '').trim().toLowerCase();
  if (!key) return null;
  if (key === 'basic') return 'basic';
  if (key === 'stage1') return 'stage1';
  if (key === 'stage2') return 'stage2';
  return null;
}

function namesOverlap(a: string, b: string): boolean {
  const normA = normalizeKey(a);
  const normB = normalizeKey(b);
  if (!normA || !normB) return true; // nothing to compare
  return normA === normB || normA.includes(normB) || normB.includes(normA);
}

export function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  const prev = new Array<number>(b.length + 1);
  const curr = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j += 1) prev[j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    curr[0] = i;
    const ca = a[i - 1];
    for (let j = 1; j <= b.length; j += 1) {
      const cost = ca === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= b.length; j += 1) prev[j] = curr[j];
  }
  return prev[b.length];
}

function compactCardName(value: string): string {
  return normalizeKey(value).replace(/[^a-z0-9]/g, '');
}

/**
 * True when the OCR title looks like the catalog name: exact (ignoring accents/punctuation),
 * a short substring variant ("Charizard" / "Charizard ex"), or within 1-2 OCR typos.
 * Attack names / unrelated titles ("rugido" vs "Growlithe", "Zarude" vs "Archie") fail.
 */
export function cardNameMatches(ocrName: string, cardName: string): boolean {
  const a = compactCardName(ocrName);
  const b = compactCardName(cardName);
  if (!a || !b) return true;
  if (a === b) return true;
  const shorter = Math.min(a.length, b.length);
  const longer = Math.max(a.length, b.length);
  if (shorter >= 4 && longer - shorter <= 5 && (a.includes(b) || b.includes(a))) return true;
  const allowed = longer >= 10 ? 2 : longer >= 5 ? 1 : 0;
  return allowed > 0 && levenshteinDistance(a, b) <= allowed;
}

/**
 * Scores an OCR reading against a TCGdex card using fields we already have for free (no
 * extra request): name, hp, stage and evolveFrom. Missing data on either side is never
 * penalized (not every card prints an "evolves from" line, and OCR doesn't always read
 * everything). Confidence starts at 100 and only drops on a clear, comparable mismatch.
 */
export function scoreCardMatch(
  ocr: CardMatchHints | null | undefined,
  card: (Pick<TcgdexCard, 'hp' | 'stage' | 'evolveFrom'> & { name?: string | null }) | null | undefined
): { confidence: number; mismatches: string[] } {
  if (!ocr || !card) return { confidence: 100, mismatches: [] };

  let confidence = 100;
  const mismatches: string[] = [];

  if (ocr.name && card.name && !cardNameMatches(ocr.name, card.name)) {
    // The number+set lookup found a card with a completely different title (e.g. OCR read
    // "Zarude 071/103 • MA" and ex4-071 is Archie). Never trust this as a fast-path hit;
    // MYP Cards must confirm the real card/print.
    confidence -= 60;
    mismatches.push(`name ${ocr.name} != ${card.name}`);
  }

  if (ocr.hp != null && card.hp != null && ocr.hp !== card.hp) {
    // HP alone is specific enough that a mismatch is a strong signal of the wrong card
    // (different print/number), so it drops below the fast-path threshold on its own.
    confidence -= 45;
    mismatches.push(`hp ${ocr.hp} != ${card.hp}`);
  }

  const cardStage = normalizeTcgdexStage(card.stage);
  if (ocr.stage && cardStage && ocr.stage !== cardStage) {
    confidence -= 45;
    mismatches.push(`stage ${ocr.stage} != ${cardStage}`);
  }

  if (ocr.evolveFrom && card.evolveFrom && !namesOverlap(ocr.evolveFrom, card.evolveFrom)) {
    confidence -= 45;
    mismatches.push(`evolveFrom ${ocr.evolveFrom} != ${card.evolveFrom}`);
  }

  return { confidence: Math.max(0, confidence), mismatches };
}

/** Printed set totals for a TCGdex set id (from the generated snapshot). */
export function tcgdexSetCardCounts(
  setId?: string | null
): { official: number | null; total: number | null } | null {
  if (!setId) return null;
  const entry = TCGDEX_SET_CARD_COUNTS[setId];
  return entry ? { official: entry.official, total: entry.total } : null;
}

/**
 * Numeric denominator of a collector number ("034/103" -> 103, "TG05/TG30" -> 30).
 * Null for slashless promos or numbers without a set total ("098/∞").
 */
export function cardNumberTotal(rawNumber: string): number | null {
  const parsed = parseCardNumber(rawNumber);
  if (!parsed) return null;
  const display = parsed.display;
  if (!display.includes('/') || display.endsWith('/∞')) return null;
  const tail = display.split('/')[1] ?? '';
  const digits = tail.replace(/[^0-9]/g, '');
  if (!digits) return null;
  const value = parseInt(digits, 10);
  return Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * Validates an OCR collector number's set total against the catalog set metadata. Rejects
 * misreads like "034/1030" (me06 official 103) or "071/103" on a 95-card set (ex4), while
 * tolerating secret rares (either `official` or `total` denominator is accepted).
 * Slashless / no-total numbers and sets without count metadata always pass.
 */
export function cardMatchesSetTotal(
  card:
    | (Pick<TcgdexCard, 'setId'> & { setOfficialCount?: number | null; setTotalCount?: number | null })
    | null
    | undefined,
  rawNumber: string
): boolean {
  if (!card) return false;
  const total = cardNumberTotal(rawNumber);
  if (total == null) return true;
  const snapshot = tcgdexSetCardCounts(card.setId);
  const official = card.setOfficialCount ?? snapshot?.official ?? null;
  const totalCount = card.setTotalCount ?? snapshot?.total ?? null;
  if (official == null && totalCount == null) return true;
  return total === official || total === totalCount;
}

/**
 * TCGdex set ids for a printed set code or MYP edition code (e.g. "MEP" -> ["mep"],
 * "SV1" / "SVI" -> ["sv01"], "LOR" -> ["swsh11", "swsh11tg"]).
 */
export function tcgdexSetIdsForEdition(raw?: string | null): string[] {
  const key = String(raw ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '');
  if (!key) return [];

  const direct = TCGDEX_EDITION_SETS[key];
  if (direct?.length) return [...direct];

  // Alias mapping (SVI -> SV1, PAL -> SV2, SWSH -> SWSHP).
  const normalized = normalizeEditionCode(key);
  if (normalized && normalized !== key) {
    const aliased = TCGDEX_EDITION_SETS[normalized];
    if (aliased?.length) return [...aliased];
  }
  return [];
}

/** MYP edition code for a TCGdex set id (e.g. sv01 -> SV1, me06 -> DLR). */
export function tcgdexSetMypCode(setId?: string | null): string | null {
  if (!setId) return null;
  return TCGDEX_SET_MYP[setId] ?? null;
}

const SUBSET_SET_RE = /(tg|gg|sv)$/i;

function numberPrefix(rawNumber: string): string {
  const parsed = parseCardNumber(rawNumber);
  if (!parsed) return '';
  const base = parsed.display.split('/')[0];
  const match = base.match(/^([A-Za-z]+)/);
  return match ? match[1].toUpperCase() : '';
}

/**
 * Orders TCGdex set ids for the given number. Printed codes like LOR/SHF cover both the
 * parent set and the Trainer Gallery / Shiny Vault subset; TG/GG/SV numbers live in the
 * subset, ordinary numbers in the parent set.
 */
export function tcgdexSetCandidates(edition: string | null | undefined, rawNumber: string): string[] {
  const ids = tcgdexSetIdsForEdition(edition);
  if (ids.length <= 1) return ids;

  const prefix = numberPrefix(rawNumber);
  const wantsSubset = prefix === 'TG' || prefix === 'GG' || prefix === 'SV';
  const subset = ids.filter((id) => SUBSET_SET_RE.test(id));
  const parent = ids.filter((id) => !SUBSET_SET_RE.test(id));
  return wantsSubset ? [...subset, ...parent] : [...parent, ...subset];
}

/** localId formats TCGdex may use for a parsed collector number (e.g. "060/103" -> ["060", "60"]). */
export function tcgdexLocalIdCandidates(rawNumber: string): string[] {
  const parsed = parseCardNumber(rawNumber);
  if (!parsed) return [];

  const display = parsed.display.toUpperCase();
  const base = display.includes('/') ? display.split('/')[0] : display;
  const out: string[] = [];
  const add = (value: string) => {
    if (value && !out.includes(value)) out.push(value);
  };

  add(base);

  const prefixed = base.match(/^([A-Z]+)(\d{1,4})$/);
  if (prefixed) {
    const prefix = prefixed[1];
    const digits = prefixed[2];
    const stripped = digits.replace(/^0+(?=\d)/, '');
    add(`${prefix}${stripped}`);
    // Only build zero-padded variants when the OCR/manual number came unpadded.
    if (!digits.startsWith('0')) {
      if (stripped.length < 2) add(`${prefix}${stripped.padStart(2, '0')}`);
      // Trainer/Galarian Gallery numbers are always 2 digits (TG05, GG30).
      if (stripped.length < 3 && prefix !== 'TG' && prefix !== 'GG') {
        add(`${prefix}${stripped.padStart(3, '0')}`);
      }
    }
  } else if (/^\d+$/.test(base)) {
    const stripped = base.replace(/^0+(?=\d)/, '');
    add(stripped);
    if (stripped.length === 1) {
      add(stripped.padStart(2, '0'));
      add(stripped.padStart(3, '0'));
    } else if (stripped.length === 2) {
      add(stripped.padStart(3, '0'));
    }
  }

  return out;
}

/** Canonical comparison key for the collector number without total ("060/103" -> "60"). */
export function canonicalNumberKey(rawNumber: string): string | null {
  const parsed = parseCardNumber(rawNumber);
  if (!parsed) return null;
  return parsed.canonical.split('/')[0];
}

/** Canonical comparison key for a TCGdex localId ("060", "TG05", "SWSH061", "4"). */
export function localIdCanonical(rawLocalId: string): string | null {
  const value = String(rawLocalId ?? '').trim();
  if (!value) return null;
  const parsed = parseCardNumber(value);
  if (parsed) return parsed.canonical.split('/')[0];
  return value.toLowerCase();
}

/**
 * Resolves as soon as one promise's value satisfies `predicate`, without waiting for the
 * slower ones (used to race several TCGdex candidate requests and take the first hit).
 * Resolves `null` once every promise has settled without a match.
 */
export function firstMatch<T>(promises: Promise<T>[], predicate: (value: T) => boolean): Promise<T | null> {
  return new Promise((resolve) => {
    if (promises.length === 0) {
      resolve(null);
      return;
    }
    let remaining = promises.length;
    let settled = false;
    for (const p of promises) {
      p.then((value) => {
        if (settled) return;
        if (predicate(value)) {
          settled = true;
          resolve(value);
          return;
        }
        remaining -= 1;
        if (remaining === 0 && !settled) resolve(null);
      }).catch(() => {
        if (settled) return;
        remaining -= 1;
        if (remaining === 0 && !settled) resolve(null);
      });
    }
  });
}

/** Turns the base image URL returned by TCGdex into a usable PNG URL. */
export function tcgdexImageUrl(base?: string | null, size: 'low' | 'high' = 'low'): string | null {
  if (!base) return null;
  const clean = String(base).replace(/\/+$/, '');
  if (/\.(png|webp|jpe?g)$/i.test(clean)) return clean;
  return `${clean}/${size}.png`;
}
