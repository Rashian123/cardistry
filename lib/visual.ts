// On-device visual card detection (MonPrice model pipeline → Seu Inventário de Cartas Pokémon / Escaneamento Premium).
//
// The native `VisualCardMatcher` (modules/card-scanner) runs the MonPrice TFLite models on
// the same upright frame used by OCR and emits labels in the form `SET_int_NUMBER`
// (e.g. `DLR_int_50`, `MEP_int_116`, `30C_int_1`). This module:
//   1. parses those labels;
//   2. resolves the exact card in TCGdex (free, cached) via set + localId;
//   3. converts the resolved card into an OCR-shaped `RecognizedCard` so it feeds the same
//      `CardScanTracker`/add flow as OCR (multi-frame votes, suppression, dedupe).
//
// No paid services and no extra API keys: only TCGdex (cached in SQLite via tcgdex.ts).

import { lookupTcgdexSetCard } from './tcgdex';
import { normalizeEditionCode } from './card-number';
import { tcgdexImageUrl, tcgdexLocalIdCandidates, tcgdexSetCandidates } from './tcgdex-catalog';
import type { RecognizedCard } from './ocr';

export type VisualMatch = { label: string; score: number };

/** Parsed visual label `<SET>_int_<NUMBER>`. */
export type ParsedVisualLabel = {
  /** MYP/printed set code as emitted by the model (e.g. "DLR", "MEP", "30C"). */
  setCode: string;
  /** Raw number token (e.g. "50", "116", "TG05"). */
  numberToken: string;
  /** Canonical collector number key when parseable, else uppercased token. */
  canonical: string;
};

/** Resolved visual card, ready to be converted into the OCR scan flow. */
export type VisualCardCandidate = {
  label: string;
  score: number;
  /** MYP edition code for card_code lookups (e.g. "DLR", "SV1", "30C"). */
  mypEditionCode: string;
  /** TCGdex set id (e.g. "me06"). */
  setId: string;
  setName: string | null;
  /** Collector number display ("050/103", "116", "TG05/TG30"). */
  number: string;
  canonicalName: string;
  image: string | null;
};

/**
 * Minimum top-match score fed into the scan tracker. Lower scores are usually transition
 * frames (card entering/leaving the frame) and are ignored.
 */
export const VISUAL_FEED_FLOOR = 0.57;

/**
 * Name score scaling for the shared `CardScanTracker`. The tracker triggers on a single
 * frame at nameScore >= 66 (or two consistent frames regardless), so `score * 88` means:
 *   - one frame triggers from 0.75 up, unless the top two labels are nearly tied;
 *   - two frames trigger from 0.57 up;
 *   - 3+ frames are strong evidence too.
 */
export function visualTrackerNameScore(score: number, margin = 1): number {
  if (!Number.isFinite(score)) return 0;
  let effective = score;
  // A near-tie between the top two labels (e.g. two similar Energy cards during a card
  // swap) is too ambiguous to trigger from a single frame; cap it at 0.70 so it can only
  // add up with a second consistent frame (0.70 * 88 = 62 < 66).
  if (Number.isFinite(margin) && margin < 0.05) {
    effective = Math.min(effective, 0.70);
  }
  return Math.max(0, Math.min(80, Math.round(effective * 88)));
}

/** TCGdex sets whose MYP card_code is slashless (promos/energy: pokemon_mep_116). */
const SLASHLESS_TCGDEX_SETS = new Set([
  'mep',
  'mee',
  'sve',
  'svp',
  'swshp',
  'smp',
  'xyp',
  'bwp',
]);

/** Parse `<SET>_int_<NUMBER>` label into structured form. */
export function parseVisualLabel(label: string): ParsedVisualLabel | null {
  const text = String(label ?? '').trim();
  const match = text.match(/^([A-Za-z0-9]+)_int_([A-Za-z0-9]+)$/);
  if (!match) return null;
  const setCode = match[1].toUpperCase();
  const numberToken = match[2].toUpperCase();
  if (!setCode || !numberToken) return null;
  return { setCode, numberToken, canonical: numberToken };
}

/** Display collector number built from the resolved TCGdex card + label token. */
export function visualDisplayNumber(
  card: { localId?: string | null; setId?: string | null; setOfficialCount?: number | null; setTotalCount?: number | null },
  parsed: ParsedVisualLabel
): string {
  const localId = String(card.localId || parsed.numberToken).trim();
  if (!/^\d+$/.test(localId)) return localId; // TG05, SWSH020, CC1 stay as TCGdex stores them
  const setId = String(card.setId || '').toLowerCase();
  const total = card.setOfficialCount ?? card.setTotalCount ?? null;
  if (total && !SLASHLESS_TCGDEX_SETS.has(setId)) {
    return `${localId.padStart(total >= 100 ? 3 : 2, '0')}/${total}`;
  }
  // Slashless promo/energy sets use the 3-digit MYP form ("116", "011", "098").
  return localId.padStart(3, '0');
}

/** MYP edition code for price lookups: prefer the label code (aliases applied), else set map. */
export function visualMypEditionCode(
  card: { setMypCode?: string | null },
  parsed: ParsedVisualLabel
): string {
  const fromLabel = normalizeEditionCode(parsed.setCode);
  if (fromLabel) return fromLabel;
  const fromSet = normalizeEditionCode(card.setMypCode);
  if (fromSet) return fromSet;
  return parsed.setCode;
}

const resolveCache = new Map<string, Promise<VisualCardCandidate | null>>();

/** Clears the in-memory label resolve cache (tests / manual retry). */
export function clearVisualResolveCache(): void {
  resolveCache.clear();
}

async function lookupVisualLabel(parsed: ParsedVisualLabel): Promise<VisualCardCandidate | null> {
  const setIds = tcgdexSetCandidates(parsed.setCode, parsed.numberToken);
  if (setIds.length === 0) return null;

  const localIds = tcgdexLocalIdCandidates(parsed.numberToken);
  if (!localIds.includes(parsed.numberToken)) localIds.push(parsed.numberToken);

  for (const setId of setIds) {
    for (const localId of localIds) {
      const card = await lookupTcgdexSetCard(setId, localId);
      if (!card || !card.localId || !card.name) continue;
      return {
        label: `${parsed.setCode}_int_${parsed.numberToken}`,
        score: 1,
        mypEditionCode: visualMypEditionCode(card, parsed),
        setId,
        setName: card.setName ?? null,
        number: visualDisplayNumber(card, parsed),
        canonicalName: card.name,
        image: tcgdexImageUrl(card.image, 'low'),
      };
    }
  }
  return null;
}

/**
 * Resolve a parsed visual label to a TCGdex card via exact set + localId lookup.
 * Memoized per label (the SQLite cache in tcgdex.ts also keeps hits 7d / misses 24h).
 */
export function resolveVisualLabel(
  parsedOrLabel: ParsedVisualLabel | string
): Promise<VisualCardCandidate | null> {
  const parsed =
    typeof parsedOrLabel === 'string' ? parseVisualLabel(parsedOrLabel) : parsedOrLabel;
  if (!parsed) return Promise.resolve(null);
  const key = `${parsed.setCode}_int_${parsed.numberToken}`;
  const existing = resolveCache.get(key);
  if (existing) return existing;
  const promise = lookupVisualLabel(parsed).catch(() => null);
  resolveCache.set(key, promise);
  // Do not keep permanent nulls forever in memory (a transient network error should be
  // retryable; TCGdex SQLite cache only stores definitive hits/misses anyway).
  promise.then((result) => {
    if (!result) resolveCache.delete(key);
  });
  return promise;
}

/** Convert a resolved visual card into the OCR-shaped shape consumed by CardScanTracker. */
export function visualRecognition(
  candidate: VisualCardCandidate,
  score: number,
  margin = 1
): RecognizedCard {
  return {
    name: candidate.canonicalName,
    nameCandidates: [candidate.canonicalName],
    nameScore: visualTrackerNameScore(score, margin),
    number: candidate.number,
    edition: candidate.mypEditionCode,
    hp: null,
    stage: null,
    evolveFrom: null,
    illustrator: null,
    text: '',
    hasGeometry: false,
  };
}
