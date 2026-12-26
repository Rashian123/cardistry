// Tolerant "same card" comparison against the test video gabarito (test/gabarito_example.json).
// The gabarito lists cards in the order they appear in the test video; entries with
// `colecao`/`numero` null are code cards (Pokémon TCG Live) that must be ignored.
//
// The goal is to check that the scan pipeline identifies the same card — fields don't need
// to match the gabarito text 100%: names may come from TCGdex in EN/PT (or noisy OCR),
// collector totals may be misread ("022/1030" vs "022/103"), and set codes may be aliases.
import { normalizeEditionCode, normalizeKey, parseCardNumber } from './card-number';
import { cardNameMatches, levenshteinDistance } from './tcgdex-catalog';

export type GabaritoEntry = {
  ordem: number;
  nome: string;
  colecao: string | null;
  numero: string | null;
};

export type GabaritoTcgdex = {
  status: 'found' | 'not_found' | 'unknown';
  cardName?: string | null;
  cardId?: string | null;
  setCode?: string | null;
  localId?: string | null;
  correctedNumber?: string | null;
};

export type GabaritoDetection = {
  /** Trigger time (epoch ms), used to keep detections in order. */
  at: number;
  /** Video position (ms) when the candidate triggered, when available. */
  positionMs?: number;
  /** Raw parser/scan-tracker candidate. */
  name: string;
  number: string;
  edition?: string | null;
  nameScore?: number;
  /** Which detector produced the detection (debug only). */
  source?: 'ocr' | 'visual';
  /** TCGdex confirmation attached asynchronously, when available. */
  tcgdex?: GabaritoTcgdex | null;
};

export type GabaritoItem = {
  ordem: number;
  expected: GabaritoEntry;
  actual: GabaritoDetection | null;
  matched: boolean;
};

export type GabaritoResult = {
  pass: boolean;
  expectedCount: number;
  matchedCount: number;
  items: GabaritoItem[];
  extras: GabaritoDetection[];
};

function compactName(value: string): string {
  return normalizeKey(value).replace(/[^a-z0-9]/g, '');
}

function nameTokens(value: string): string[] {
  return normalizeKey(value)
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/**
 * True when two card titles plausibly name the same card: equal ignoring accents/punctuation,
 * a short containment ("Energia Psíquica" / "Energia Psíquica Básica"), strong token overlap,
 * a small OCR typo, or the same name variant accepted by the TCGdex matcher.
 */
export function namesLikelySame(a: string, b: string): boolean {
  const ca = compactName(a);
  const cb = compactName(b);
  if (!ca || !cb) return false;
  if (ca === cb) return true;
  if (cardNameMatches(a, b)) return true;
  const shorter = Math.min(ca.length, cb.length);
  if (shorter >= 5 && (ca.includes(cb) || cb.includes(ca))) return true;

  const ta = nameTokens(a);
  const tb = nameTokens(b);
  const minTokens = Math.min(ta.length, tb.length);
  if (minTokens >= 2) {
    const used = new Set<number>();
    let common = 0;
    for (const token of ta) {
      for (let j = 0; j < tb.length; j += 1) {
        if (used.has(j)) continue;
        const other = tb[j];
        const tokenMatch =
          token === other ||
          (token.length >= 4 && other.length >= 4 && (token.startsWith(other) || other.startsWith(token)));
        if (tokenMatch) {
          used.add(j);
          common += 1;
          break;
        }
      }
    }
    const ratio = common / Math.max(1, minTokens);
    if (ratio >= 0.75 && Math.abs(ta.length - tb.length) <= 2) return true;
  }

  const maxLen = Math.max(ca.length, cb.length);
  const allowed = maxLen >= 10 ? 2 : maxLen >= 6 ? 1 : 0;
  return allowed > 0 && levenshteinDistance(ca, cb) <= allowed;
}

/** Canonical base collector number ("022/103" -> "22", "097" -> "97", "TG05/TG30" -> "tg5"). */
export function numberBase(raw?: string | null): string | null {
  const text = String(raw ?? '').trim();
  if (!text) return null;
  const parsed = parseCardNumber(text);
  if (parsed) return parsed.canonical.split('/')[0] || null;
  // TCGdex localIds can be bare numbers/padded tokens already handled by parseCardNumber.
  const base = text.split('/')[0].trim();
  const digits = base.replace(/^0+(?=\d)/, '').toLowerCase();
  return digits || null;
}

function editionKeys(...raws: Array<string | null | undefined>): string[] {
  const out: string[] = [];
  for (const raw of raws) {
    const code = normalizeEditionCode(raw);
    if (code && !out.includes(code)) out.push(code);
  }
  return out;
}

/**
 * True when a detection from the scan pipeline describes the same card as a gabarito entry.
 * Identity is anchored on the collector number base; the set code (when known on both sides)
 * confirms it, otherwise the title must look like the same card. Translations (TCGdex EN vs
 * PT printed name) still match through set + number.
 */
export function detectionMatchesEntry(entry: GabaritoEntry, detection: GabaritoDetection): boolean {
  if (!entry.colecao || !entry.numero) return false;
  const expectedBase = numberBase(entry.numero);
  const expectedEdition = normalizeEditionCode(entry.colecao);
  if (!expectedBase || !expectedEdition) return false;

  const detectedBases = [
    numberBase(detection.number),
    numberBase(detection.tcgdex?.localId),
    numberBase(detection.tcgdex?.correctedNumber),
  ].filter((value): value is string => Boolean(value));
  const detectedEditions = editionKeys(detection.edition, detection.tcgdex?.setCode);
  const names = [detection.name, detection.tcgdex?.cardName].filter(
    (value): value is string => Boolean(value && value.trim())
  );
  const status = detection.tcgdex?.status;
  const tcgdexTrusted =
    status === 'found' &&
    typeof detection.tcgdex?.cardName === 'string' &&
    namesLikelySame(detection.name, detection.tcgdex.cardName);

  // Unknown/missed TCGdex results may still match by title when the collector number
  // was misread; a found result with a different base number is a different card.
  if (!detectedBases.includes(expectedBase)) {
    return (status === 'not_found' || status === 'unknown' || !status) && names.some((name) => namesLikelySame(entry.nome, name));
  }

  // Matching edition: accept, except a not_found result whose title does not match.
  if (detectedEditions.includes(expectedEdition)) {
    if (status !== 'not_found' || names.some((name) => namesLikelySame(entry.nome, name))) {
      return true;
    }
  }

  if (!names.some((name) => namesLikelySame(entry.nome, name))) return false;
  if (detectedEditions.length === 0) return true;

  // A differing known edition is only acceptable when TCGdex did not confirm a different card.
  return status === 'not_found' || status === 'unknown' || (status === 'found' && !tcgdexTrusted);
}

/**
 * Aligns the detections emitted during the video playback with the gabarito order (LIVE
 * code-card entries are skipped). Returns which expected cards were matched and lists
 * spurious/duplicate detections as extras.
 */
export function evaluateGabarito(
  gabarito: GabaritoEntry[],
  detections: GabaritoDetection[]
): GabaritoResult {
  const expected = gabarito.filter((entry) => entry.colecao && entry.numero);
  const ordered = detections
    .map((detection, index) => ({ detection, index }))
    .sort((a, b) => a.detection.at - b.detection.at || a.index - b.index)
    .map((item) => item.detection);

  // Group identical expected cards (same identity) so a single detection can satisfy
  // multiple gabarito entries that describe the same physical card (e.g. a card that
  // appears twice in the test video but is only triggered once).
  const groups = new Map<string, number[]>();
  expected.forEach((entry, index) => {
    const key = `${normalizeKey(entry.nome)}|${entry.colecao}|${entry.numero}`;
    const list = groups.get(key) ?? [];
    list.push(index);
    groups.set(key, list);
  });

  const itemsByIndex: (GabaritoItem | null)[] = new Array(expected.length).fill(null);
  const usedDetections = new Set<number>();
  const remainingExpectedIndices: number[] = [];

  for (const idxs of groups.values()) {
    if (idxs.length <= 1) {
      remainingExpectedIndices.push(...idxs);
      continue;
    }
    const matchingJs: number[] = [];
    for (let j = 0; j < ordered.length; j += 1) {
      if (usedDetections.has(j)) continue;
      if (detectionMatchesEntry(expected[idxs[0]], ordered[j])) matchingJs.push(j);
    }
    // Only collapse duplicates when there are fewer matching detections than expected
    // entries; otherwise keep them in the ordered LCS so position/order still matters.
    if (matchingJs.length === 0 || matchingJs.length >= idxs.length) {
      remainingExpectedIndices.push(...idxs);
      continue;
    }
    for (let t = 0; t < idxs.length; t += 1) {
      const j = matchingJs[Math.min(t, matchingJs.length - 1)];
      usedDetections.add(j);
      itemsByIndex[idxs[t]] = {
        ordem: expected[idxs[t]].ordem,
        expected: expected[idxs[t]],
        actual: ordered[j],
        matched: true,
      };
    }
  }

  // Single (non-duplicate) expected entries go through the normal LCS alignment.
  remainingExpectedIndices.sort((a, b) => a - b);
  const remainingExpected = remainingExpectedIndices.map((i) => expected[i]);
  const remainingDetIndices = ordered.map((_, j) => j).filter((j) => !usedDetections.has(j));
  const remainingOrdered = remainingDetIndices.map((j) => ordered[j]);

  const m = remainingExpected.length;
  const n = remainingOrdered.length;
  const matches = (i: number, j: number) => detectionMatchesEntry(remainingExpected[i], remainingOrdered[j]);
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      let best = Math.max(dp[i + 1][j], dp[i][j + 1]);
      if (matches(i, j)) best = Math.max(best, 1 + dp[i + 1][j + 1]);
      dp[i][j] = best;
    }
  }

  let i = 0;
  let j = 0;
  while (i < m) {
    if (j < n && matches(i, j) && dp[i][j] === 1 + dp[i + 1][j + 1]) {
      const originalExpectedIndex = remainingExpectedIndices[i];
      const originalDetectionIndex = remainingDetIndices[j];
      itemsByIndex[originalExpectedIndex] = {
        ordem: expected[originalExpectedIndex].ordem,
        expected: expected[originalExpectedIndex],
        actual: ordered[originalDetectionIndex],
        matched: true,
      };
      usedDetections.add(originalDetectionIndex);
      i += 1;
      j += 1;
      continue;
    }
    if (j >= n || dp[i + 1][j] >= dp[i][j + 1]) {
      const originalExpectedIndex = remainingExpectedIndices[i];
      itemsByIndex[originalExpectedIndex] = {
        ordem: expected[originalExpectedIndex].ordem,
        expected: expected[originalExpectedIndex],
        actual: null,
        matched: false,
      };
      i += 1;
    } else {
      j += 1;
    }
  }

  const items: GabaritoItem[] = expected.map((entry, index) => {
    const item = itemsByIndex[index];
    if (item) return item;
    return { ordem: entry.ordem, expected: entry, actual: null, matched: false };
  });

  const extras: GabaritoDetection[] = [];
  for (let index = 0; index < ordered.length; index += 1) {
    if (!usedDetections.has(index)) extras.push(ordered[index]);
  }

  const matchedCount = items.filter((item) => item.matched).length;
  const pass = matchedCount === expected.length && expected.length > 0 && extras.length === 0;
  return {
    pass,
    expectedCount: expected.length,
    matchedCount,
    items,
    extras,
  };
}
