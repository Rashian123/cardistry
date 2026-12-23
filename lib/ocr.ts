// Geometry-aware on-device OCR parsing for Pokémon TCG cards.
//
// Card layout is very consistent:
//   - Title: large, title-case line near the top-left of the card
//   - Stage labels ("BÁSICO", "Estágio 1", "Basic", "Stage 1") and "Evolui de ..."
//     are small lines right above/below the title and must never be picked as the name
//   - Ability/attack names are bold but smaller and sit lower on the card
//   - Collector number is small and printed at the bottom-right (e.g. "004/102", "TG05/TG30")
import { normalizeEditionCode, parseCardNumber } from './card-number';
import { KNOWN_EDITION_CODES, isKnownEditionCode } from './edition-codes';

export type OcrLine = {
  text: string;
  /** Normalized bounding box (0..1) relative to the upright image. */
  x?: number;
  y?: number;
  width?: number;
  height?: number;
};

/** Normalized evolution stage, independent of language ("BÁSICO"/"Basic" -> "basic"). */
export type CardStage = 'basic' | 'stage1' | 'stage2' | null;

export type RecognizedCard = {
  name: string | null;
  nameCandidates: string[];
  nameScore: number;
  number: string | null;
  /** Edition/set code printed on the card (e.g. "MEP", "SVI", "SWSHP"), when readable. */
  edition: string | null;
  /** Printed HP/PS value, when readable (e.g. 330). Used to cross-check catalog matches. */
  hp: number | null;
  /** Evolution stage read from the small label above the title, when present. */
  stage: CardStage;
  /** "Evolui de X" / "Evolves from X" target name, when printed. */
  evolveFrom: string | null;
  /** Illustrator credit ("Ilus. X" / "Illus. X"), when printed. */
  illustrator: string | null;
  text: string;
  hasGeometry: boolean;
};

type BoxLine = {
  index: number;
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
  boxed: boolean;
};

type NameCandidate = {
  text: string;
  key: string;
  score: number;
  lineIndex: number;
};

type NumberCandidate = {
  value: string;
  score: number;
  order: number;
};

function foldAccents(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

function labelKey(value: string): string {
  return foldAccents(value)
    .replace(/[’'`]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function median(values: number[]): number {
  if (values.length === 0) return 0.03;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

const STAGE_KEYS = new Set([
  'basico',
  'basic',
  'estagio',
  'estagio 1',
  'estagio 2',
  'stage',
  'stage 1',
  'stage 2',
  'basico pokemon',
  'basic pokemon',
  'pokemon basico',
  'pokemon basic',
  'estagio 1 pokemon',
  'estagio 2 pokemon',
  'stage 1 pokemon',
  'stage 2 pokemon',
]);

function levenshtein(a: string, b: string): number {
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

function normalizeStageOcrToken(token: string): string {
  return token
    .replace(/[0]/g, 'o')
    .replace(/[1l|!]/g, 'i')
    .replace(/[5]/g, 's')
    .replace(/[68]/g, 'b')
    .replace(/[q]/g, 'g')
    .replace(/[3]/g, 'e');
}

function fuzzyStageWord(rawWord: string): CardStage {
  const w = normalizeStageOcrToken(rawWord);
  if (!w) return null;
  if (
    w.length >= 4 &&
    w.length <= 7 &&
    (w === 'basico' || w === 'asico' || w === 'sico' || levenshtein(w, 'basico') <= 1)
  ) {
    return 'basic';
  }
  if (w.length >= 4 && w.length <= 6 && (w === 'basic' || levenshtein(w, 'basic') <= 1)) {
    return 'basic';
  }
  if (w.length >= 6 && w.length <= 8 && (w === 'estagio' || levenshtein(w, 'estagio') <= 1)) {
    return 'stage1';
  }
  if (w.length >= 4 && w.length <= 6 && (w === 'stage' || levenshtein(w, 'stage') <= 1)) {
    return 'stage1';
  }
  return null;
}

/**
 * Maps a stage label key ("estagio 2", "stage 1 pokemon", or OCR-corrupted variants
 * like "asico", "gasico", "baslco", "bás1co", "stagio 1", "tage 2") to a normalized stage.
 */
function stageFromLabelKey(key: string): CardStage {
  if (!key) return null;
  if (STAGE_KEYS.has(key)) {
    if (key.includes('2')) return 'stage2';
    if (key.includes('1')) return 'stage1';
    return 'basic';
  }

  let tokens = key.split(' ').filter(Boolean);
  if (tokens.length === 0 || tokens.length > 3) return null;

  // Drop optional "pokemon" word around stage labels ("pokemon gasico", "asico pokemon").
  tokens = tokens.filter((t) => t !== 'pokemon' && t !== 'pokmon');
  // Drop a single stray OCR noise character adjacent to the stage word ("i asico", "d basico").
  if (tokens.length === 2 && tokens[0].length === 1 && !/^[12]$/.test(tokens[0])) {
    tokens = [tokens[1]];
  }
  if (tokens.length === 0 || tokens.length > 2) return null;

  let word = tokens[0];
  let level: '1' | '2' | null = null;
  if (tokens.length === 2) {
    if (tokens[1] === '1' || tokens[1] === 'i' || tokens[1] === 'l') level = '1';
    else if (tokens[1] === '2' || tokens[1] === 'z') level = '2';
    else return null;
  } else {
    // Handle glued stage numbers: "estagio1", "stage2", "stagio2"
    const glued = word.match(/^([a-z0-9]{4,8})([12])$/);
    if (glued) {
      word = glued[1];
      level = glued[2] as '1' | '2';
    }
  }

  const base = fuzzyStageWord(word);
  if (!base) return null;
  if (base === 'basic') {
    return level === null ? 'basic' : null;
  }
  if (level === '2') return 'stage2';
  return 'stage1';
}

const LABEL_KEYS = new Set([
  ...STAGE_KEYS,
  'habilidade',
  'ability',
  'ataque',
  'attack',
  'pokemon power',
  'poke body',
  'poke power',
  'fraqueza',
  'weakness',
  'resistencia',
  'resistance',
  'recuo',
  'retreat',
  'retreat cost',
  'custo de recuo',
  'regulamento',
  'regulation',
  'regulation mark',
  'marca de regulamento',
  'hp',
  'ps',
  'lv',
  'lv x',
  'ilust',
  'illus',
  'illust',
  'illustrator',
  'ilustrador',
  'treinador',
  'trainer',
  'apoiador',
  'supporter',
  'item',
  'stadium',
  'estadio',
  'tool',
  'pokemon tool',
  'ferramenta pokemon',
  'energia',
  'energy',
  'special energy',
  'energia especial',
  'basic energy',
  'energia basica',
  'regras',
  'rules',
  'efeito',
  'effect',
  'descricao',
  'description',
]);

const REJECT_PREFIX_RE =
  /^(?:evolui de|evolves from|habilidade|ability|ataque|attack|pokemon power|poke body|poke power|ilust|illus|illust|regulamento|regulation|fraqueza|weakness|resistencia|resistance|recuo|retreat|regras|rules|efeito|effect|descricao|description)\b/;

function stageFromTokenWindow(tokens: string[]): CardStage {
  const keys = tokens.map((t) => labelKey(t)).filter(Boolean);
  if (keys.length === 0) return null;
  const direct = stageFromLabelKey(keys.join(' '));
  if (direct) return direct;
  // OCR sometimes splits the stage word into two short tokens ("BÁSI CO", "BÁ SICO").
  if (keys.length >= 2) {
    const joined = keys.join('');
    if (joined.length >= 4 && joined.length <= 12) {
      const glued = stageFromLabelKey(joined);
      if (glued) return glued;
    }
  }
  return null;
}

/**
 * Splits a leading evolution-stage label off a line ("BÁSICO Charizard", "gásico Pikachu",
 * "I ÁSICO Swablu", "BÁSI CO Swablu", "Estágio 2 Charizard") using the same fuzzy
 * recognition as `stageFromLabelKey`, so OCR-corrupted variants can't leak into the title.
 */
export function splitStagePrefix(raw: string): { stage: CardStage; rest: string } {
  const text = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return { stage: null, rest: '' };
  const tokens = text.split(' ');
  const maxWindow = Math.min(3, tokens.length);
  for (let size = maxWindow; size >= 1; size -= 1) {
    const window = tokens.slice(0, size);
    const stage = stageFromTokenWindow(window);
    if (!stage) continue;
    const rest = tokens.slice(size).join(' ').replace(/^[:\-–—]\s*/, '').trim();
    return { stage, rest };
  }
  // Stage word glued directly to the title with no space ("DÁSICOCetoddle", "BÁSICOSableye").
  const first = tokens[0];
  if (first.length >= 5) {
    for (let cut = Math.min(8, first.length - 2); cut >= 4; cut -= 1) {
      const head = first.slice(0, cut);
      const tail = first.slice(cut);
      if (!UPPER_START_RE.test(tail)) continue;
      const stage = stageFromLabelKey(labelKey(head));
      if (!stage) continue;
      const rest = [tail, ...tokens.slice(1)].join(' ').replace(/^[:\-–—]\s*/, '').trim();
      return { stage, rest };
    }
  }
  return { stage: null, rest: text };
}

const ALLOWED_NAME_RE = /^[A-Za-zÀ-ÖØ-öø-ÿ0-9♀♂'’.\-:& ]+$/;

// OCR occasionally drops the space before a suffix ("Charizardex" -> "Charizard ex").
// "Calyrex" is a real card name that happens to end in "ex".
const ATTACHED_SUFFIX_RE = /^(.{3,}?)(VMAX|VSTAR|V-UNION|BREAK|GX|EX|ex|gx|vmax|vstar|break|v)$/;
const NO_SPLIT_NAMES = new Set(['calyrex']);
const TITLE_CASE_RE = /^[A-ZÀ-ÖØ-Þ][a-zà-öø-ÿ]/;
const UPPER_START_RE = /^[A-ZÀ-ÖØ-Þ]/;
const LOWER_CHAR_RE = /[a-zà-öø-ÿ]/;

const SUFFIX_TOKEN_RE = /^(?:ex|gx|v|vmax|vstar|v-union|break|lv\.?x|δ|radiant|prism star|tag team)$/i;

function cleanCandidateText(raw: string): string {
  let t = raw.replace(/\s+/g, ' ').trim();
  t = t.replace(/^[•·\-–—*★✦◆◇>»]+/, '').trim();
  t = splitStagePrefix(t).rest.trim();
  // Remove HP values that OCR merged into the title line ("Charizard 330 HP", "HP 330 Charizard")
  t = t.replace(/\s+\d{2,3}\s*(?:HP|PS)\b.*$/i, '').trim();
  t = t.replace(/\s+(?:HP|PS)\s*\d{2,3}\b.*$/i, '').trim();
  t = t.replace(/^(?:\d{2,3}\s*)?(?:HP|PS)\s*\d{2,3}\s+/i, '').trim();
  t = t.replace(/^\d{2,3}\s*(?:HP|PS)\s+/i, '').trim();
  t = t.replace(/^[•·\-–—*★✦◆◇>»]+/, '').trim();
  t = splitStagePrefix(t).rest.trim();

  const attached = t.match(ATTACHED_SUFFIX_RE);
  if (attached && !/\s$/.test(attached[1])) {
    const base = attached[1];
    const suffix = attached[2];
    if (/[A-Za-zÀ-ÖØ-öø-ÿ]$/.test(base) && !NO_SPLIT_NAMES.has(labelKey(base + suffix))) {
      t = `${base} ${suffix}`;
    }
  }
  return t;
}

function validateCandidate(text: string): string | null {
  const t = text.replace(/\s+/g, ' ').trim();
  if (!t || t.length > 36) return null;
  // "Porygon2" is the only card name containing a digit.
  if (/\d/.test(t) && !/^Porygon2$/i.test(t)) return null;
  if (!ALLOWED_NAME_RE.test(t)) return null;
  if (/\.$/.test(t) && !/\b(?:LV\.?X|Jr|Sr)\.?$/i.test(t)) return null;
  if (/\.\s/.test(t) && !/\b(?:Mr|Mrs|Ms|Dr|St)\.\s/i.test(t)) return null;
  // Colons almost always mean a label/effect line ("Habilidade: ..."); only "Type: Null" is a card name.
  if (/:/.test(t) && !/^Type:\s*Null$/i.test(t)) return null;

  const words = t.split(' ').filter(Boolean);
  const nameWords = words.filter((w) => w !== '&');
  if (nameWords.length > 4 || words.length > 7) return null;

  const letters = t.match(/[A-Za-zÀ-ÖØ-öø-ÿ]/g) || [];
  // A single-letter uppercase title ("N") is valid; single lowercase letters are not.
  if (letters.length < 2 && !/^[A-ZÀ-ÖØ-Þ]$/.test(t)) return null;

  const key = labelKey(t);
  if (!key) return null;
  if (LABEL_KEYS.has(key)) return null;
  if (stageFromLabelKey(key) !== null) return null;
  if (REJECT_PREFIX_RE.test(key)) return null;
  return t;
}

function findMatches(text: string, pattern: RegExp): RegExpExecArray[] {
  const re = new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`);
  const matches: RegExpExecArray[] = [];
  let match: RegExpExecArray | null;
  let guard = 0;
  while ((match = re.exec(text)) !== null && guard < 20) {
    guard += 1;
    matches.push(match);
    if (match[0].length === 0) re.lastIndex += 1;
  }
  return matches;
}

const PREFIXED_NUMBER_RE =
  /(?:^|[^A-Za-z0-9])([A-Za-z]{2,4})\s*-?\s*(\d{1,3})\s*\/\s*([A-Za-z]{2,4})\s*-?\s*(\d{1,4})(?![A-Za-z0-9])/;
const NUMERIC_NUMBER_RE = /(?:^|[^A-Za-z0-9])(\d{1,3})\s*\/\s*(\d{1,4})(?![A-Za-z0-9])/;
const RELAXED_NUMBER_RE = /[0-9OoIl|]{1,3}\s*\/\s*[0-9OoIl|]{1,4}/;
const SLASHLESS_RE = /^([A-Za-z]{1,4})?\s*-?\s*(\d{1,4})$/;
// Card text lines that carry numbers which are never a collector number (HP, weakness /
// resistance values, attack damage, illustrator/legal lines).
const NUMBER_NOISE_LINE_RE =
  /\b(?:fraqueza|weakness|resist[eê]ncia|resistance|recuo|retreat|ataque|attack|dano|damage|ilus\.?|illus\.?|ilustrador|illustrator|hp|ps|pok[eé]mon|nintendo|creatures|game\s*freak|regras|rules|efeito|effect)\b/i;
// Rows whose right-hand number is a battle value (damage / weakness / resistance).
const ATTACK_ROW_WORDS_RE = /\b(?:fraqueza|weakness|resist[eê]ncia|resistance|recuo|retreat|dano|damage)\b/i;

// Metadata printed at the bottom-left in modern cards: "MEP EN 079", "SVI EN 001/198",
// "SVP PT 157". ML Kit often returns this tiny text lowercased, glued together
// ("MEPEN079") or with a stray symbol, so the patterns are case-insensitive, tolerate
// separators and are validated against the edition codes MYP Cards actually uses.
const LANGUAGE_CODE = '(?:PT-EN|EN|PT|ES|FR|DE|IT|JP|KO|ZH)';
const EDITION_TOKEN = '[A-Za-z0-9]{2,8}(?:-[A-Za-z0-9]{1,4})?';
// Digit run that may contain OCR letter/digit confusions (declared with the `i` flag,
// so `O/o`, `I/l` cover their pairs). S/B are deliberately left out: with `i` they made
// ordinary words match ("weakness" -> code "WEAKN" + lang "ES" + "S").
const DIGIT_TOKEN = '[0-9OoIl|]{1,4}';
const EDITION_TOKEN_RE = /^[A-Za-z0-9]{2,8}(?:-[A-Za-z0-9]{1,4})?$/;

// At least one separator between code and language: without it, ordinary words ending
// in a language code split into a fake edition ("evolves" -> "EVOLV" + "ES").
const SEP = '[^A-Za-z0-9]{1,3}';

// "MEP EN 079" / "mep en 079" / "♦MEP EN 079". Case-insensitive; only trusted in the
// bottom band and, for lowercase tokens, only for known edition codes (see extractEdition).
const EDITION_LANG_NUMBER_RE = new RegExp(
  `(?:^|[^A-Za-z0-9])(${EDITION_TOKEN})${SEP}${LANGUAGE_CODE}${SEP}(${DIGIT_TOKEN})(?=$|[^A-Za-z0-9])`,
  'i'
);
// "MEP EN" (number recognized on another line).
const EDITION_LANG_RE = new RegExp(
  `(?:^|[^A-Za-z0-9])(${EDITION_TOKEN})${SEP}${LANGUAGE_CODE}(?=$|[^A-Za-z0-9])`,
  'i'
);
// Glued metadata as printed in uppercase: "MEPEN079", "MEPEN 079". Case-sensitive on
// purpose so prose never matches.
const EDITION_GLUED_RE = new RegExp(
  `(?:^|[^A-Za-z0-9])([A-Z0-9]{2,8}(?:-[A-Z0-9]{1,4})?)(?:${SEP})?${LANGUAGE_CODE}(?:${SEP})?(${DIGIT_TOKEN})(?=$|[^A-Za-z0-9])`
);
// "MEP 079" (language missing); accepted only when the token is a known edition code.
const EDITION_NUMBER_RE = new RegExp(
  `(?:^|[^A-Za-z0-9])(${EDITION_TOKEN})${SEP}(${DIGIT_TOKEN})(?=$|[^A-Za-z0-9])`,
  'i'
);

/**
 * Resolves an OCR'd token to an edition code. Known MYP edition codes win even when
 * `normalizeEditionCode` would reject them (e.g. "EX", "HP"); otherwise the permissive
 * validation applies so a newly released edition not in the snapshot still works.
 */
function resolveEditionCode(raw: string): string | null {
  const code = String(raw ?? '').trim().toUpperCase().replace(/\s+/g, '');
  if (!code) return null;
  if (isKnownEditionCode(code)) return code;
  return normalizeEditionCode(code);
}

/**
 * "MEPE" -> "MEP", "MEPEN" -> "MEP": ML Kit sometimes merges or truncates the language
 * code into the set code (MEP EN -> MEPE). The token must start with a real edition code
 * and the extra 1-2 characters must look like the beginning of a language code (EN/PT/
 * ES/...); otherwise short codes would swallow ordinary uppercase words (e.g. "MAIS" ->
 * "MA"). Uppercase only, so lowercase prose is never prefix-matched.
 */
const LANGUAGE_PREFIXES = new Set([
  'E',
  'EN',
  'P',
  'PT',
  'S',
  'ES',
  'F',
  'FR',
  'D',
  'DE',
  'I',
  'IT',
  'J',
  'JP',
  'K',
  'KO',
  'Z',
  'ZH',
]);

export function knownEditionPrefix(raw: string): string | null {
  const token = String(raw ?? '').trim();
  if (!/^[A-Z0-9-]+$/.test(token)) return null;
  let best: string | null = null;
  for (const code of KNOWN_EDITION_CODES) {
    if (code.length >= token.length) continue;
    if (!token.startsWith(code)) continue;
    const extra = token.slice(code.length);
    if (!LANGUAGE_PREFIXES.has(extra)) continue;
    if (!best || code.length > best.length) best = code;
  }
  return best;
}

/** Known exact code > known prefix ("MEPE" -> "MEP") > unknown code (new editions). */
function resolveOcrEdition(raw: string): string | null {
  const exact = resolveEditionCode(raw);
  if (exact && isKnownEditionCode(exact)) return exact;
  return knownEditionPrefix(raw) ?? exact;
}

/**
 * Like resolveOcrEdition, but also tolerates one OCR noise character glued to a known
 * code in the tiny bottom-left metadata line: "ODLR" / "DLRn" -> "DLR". Real captures
 * from device showed the regulation mark and the language letter merging into the code.
 */
function resolveNoisyEditionToken(token: string): string | null {
  const raw = String(token ?? '').trim();
  if (raw.length < 2) return null;
  const direct = resolveOcrEdition(raw);
  if (direct && isKnownEditionCode(direct)) return direct;
  const up = raw.toUpperCase();
  if (!/^[A-Z0-9-]+$/.test(up) || up.length < 3) return null;
  for (const candidate of [up.slice(1), up.slice(0, -1)]) {
    if (isKnownEditionCode(candidate)) return candidate;
    const resolved = resolveOcrEdition(candidate);
    if (resolved && isKnownEditionCode(resolved)) return resolved;
  }
  return null;
}

/**
 * Short bottom-left metadata line shaped like "... CODE ... 060/103 ...": contains at
 * least one digit (or slash) and is not a long rule text line. Used to tolerate OCR
 * noise glued around the printed set code and number ("O DLRn o6o/103 O").
 */
function looksLikeMetadataLine(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length > 32 || !/\d/.test(trimmed)) return false;
  const runs = trimmed.match(/[0-9OoIl|]{2,}/g) ?? [];
  return trimmed.includes('/') || runs.join('').length >= 2;
}

function extractEdition(lines: BoxLine[], medianH: number, hasGeometry: boolean): string | null {
  const candidates: Array<{ value: string; score: number; order: number }> = [];

  for (const line of lines) {
    const pushResolved = (code: string, base: number) => {
      let score = base;
      if (isKnownEditionCode(code)) score += 12;
      if (hasGeometry) {
        const cy = line.y + line.h / 2;
        if (cy >= 0.76) score += 12;
        if (cy >= 0.86) score += 8;
        if (line.x <= 0.45) score += 10;
        if (line.h > 0 && line.h <= medianH * 1.15) score += 4;
      } else {
        score += Math.max(0, 8 - line.index);
      }
      candidates.push({ value: code, score, order: line.index });
    };
    const add = (raw: string, base: number) => {
      const code = resolveOcrEdition(raw);
      if (!code) return;
      pushResolved(code, base);
    };

    const cy = line.y + line.h / 2;
    const bottomBand = !hasGeometry || cy >= 0.72;
    // Lowercase OCR ("mep en 079", "svi en 057/198") is only trusted when it resolves to
    // a code MYP uses (known code or printed alias), so prose never becomes an edition.
    const isKnownResolved = (raw: string) => {
      const code = resolveOcrEdition(raw);
      return Boolean(code && isKnownEditionCode(code));
    };
    // The set code + language + number line is always printed at the bottom of the card.
    // Lowercased tokens only count when they are codes MYP actually uses, otherwise prose
    // like "mais de 1" would read as code "MAIS" + language "DE" + number "1".
    if (bottomBand) {
      for (const match of findMatches(line.text, EDITION_LANG_NUMBER_RE)) {
        if (/[a-z]/.test(match[1]) && !isKnownResolved(match[1])) continue;
        add(match[1], 16);
      }
      for (const match of findMatches(line.text, EDITION_LANG_RE)) {
        if (/[a-z]/.test(match[1]) && !isKnownResolved(match[1])) continue;
        add(match[1], 12);
      }
    }
    // Glued uppercase metadata ("MEPEN079") is specific enough to accept anywhere.
    for (const match of findMatches(line.text, EDITION_GLUED_RE)) add(match[1], 14);

    // Without a language token ("MEP 079") or with the code alone on its own line ("MEP"):
    // only trusted in the bottom band and when the token resolves to a code MYP uses, so
    // ordinary card text never turns into an edition.
    const trimmed = line.text
      .replace(/[•·*★✦◆◇|]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (bottomBand && trimmed.length <= 24) {
      // Uppercase only (as printed): lowercase "em 2" in prose would read as code "EM".
      // Known code, printed alias ("SVI" -> SV1) or a known code with 1-2 language chars
      // glued on ("MEPE 096").
      for (const match of findMatches(trimmed, EDITION_NUMBER_RE)) {
        if (!/^[A-Z0-9-]+$/.test(match[1])) continue;
        if (isKnownResolved(match[1])) add(match[1], 10);
      }
      if (
        /^[A-Z0-9-]+$/.test(trimmed) &&
        EDITION_TOKEN_RE.test(trimmed) &&
        isKnownResolved(trimmed)
      ) {
        add(trimmed, 8);
      }
    }

    // Real device captures of the tiny bottom-left line glue the regulation mark / language
    // letter onto the code: "O DLRn o6o/103 O", "ODLR O6o 103O", "J DLR O60103 O".
    if (bottomBand && looksLikeMetadataLine(trimmed)) {
      for (const token of trimmed.match(/[A-Za-z0-9-]+/g) ?? []) {
        if (/^[0-9OoIl|]+$/.test(token)) continue;
        const code = resolveNoisyEditionToken(token);
        if (!code) continue;
        pushResolved(code, 8);
      }
    }
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.score - a.score || a.order - b.order);
  return candidates[0].value;
}

/**
 * Reads a collector number token from OCR, repairing letter/digit confusions
 * ("O79" -> "079") only for tokens that are otherwise all digits, so real codes
 * like "SWSH020" or "SVP157" are never mangled.
 */
function parseOcrNumber(token: string): string | null {
  const text = String(token ?? '').trim();
  if (!text) return null;
  if (/^[0-9OoIl|!SsBb]{1,4}$/.test(text) && /[OoIl|!SsBb]/.test(text)) {
    const repaired = text
      .replace(/[Oo]/g, '0')
      .replace(/[Il|!]/g, '1')
      .replace(/[Ss]/g, '5')
      .replace(/[Bb]/g, '8');
    const parsed = parseCardNumber(repaired);
    if (parsed) return parsed.display;
  }
  return parseCardNumber(text)?.display ?? null;
}

function extractNumber(lines: BoxLine[], medianH: number, hasGeometry: boolean): string | null {
  const candidates: NumberCandidate[] = [];

  const addSlashLineCandidates = (line: BoxLine) => {
    const patterns = [PREFIXED_NUMBER_RE, NUMERIC_NUMBER_RE];
    for (const pattern of patterns) {
      for (const match of findMatches(line.text, pattern)) {
        const token = match[0].trim();
        const parsed = parseCardNumber(token);
        if (!parsed) continue;

        let score = 12;
        if (hasGeometry) {
          const cy = line.y + line.h / 2;
          if (line.x >= 0.45) score += 8;
          if (line.x >= 0.6) score += 8;
          if (cy >= 0.65) score += 10;
          if (cy >= 0.8) score += 8;
          if (line.h > 0 && line.h <= medianH * 1.15) score += 8;
          if (line.h > 0 && line.h <= medianH * 0.85) score += 4;

          const rest = (line.text.slice(0, match.index) + line.text.slice(match.index + match[0].length)).replace(
            /[^A-Za-zÀ-ÿ]/g,
            ''
          );
          if (rest.length <= 2) score += 8;
          else if (rest.length > 10) score -= 14;

          // Bottom-left metadata carrying a real edition code ("DRI 064/182",
          // "J DLRn o82 /103"): a strong signal that this is the collector number.
          if (cy >= 0.62 && line.x <= 0.6) {
            const tokens = line.text.match(/[A-Za-z0-9-]{2,8}/g) ?? [];
            const hasEdition = tokens.some((tok) => {
              if (!/^[A-Z0-9-]+$/.test(tok)) return false;
              const code = resolveOcrEdition(tok);
              return Boolean(code && isKnownEditionCode(code));
            });
            if (hasEdition) score += 14;
            if (line.text.trim().length <= 24) score += 6;
          }

          const tail = line.text
            .slice(match.index + match[0].length)
            .replace(/[^A-Za-z0-9]/g, '');
          if (tail.length <= 3) score += 3;
        } else {
          score += line.index * 3;
        }

        candidates.push({ value: parsed.display, score, order: line.index });
      }
    }
  };

  for (const line of lines) {
    addSlashLineCandidates(line);

    if (!hasGeometry) continue;

    const cy = line.y + line.h / 2;
    if (cy < 0.58) continue;

    const trimmedLine = line.text
      .replace(/[•·*★✦◆◇]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const metadataLine = cy >= 0.78 && line.x <= 0.55 && looksLikeMetadataLine(trimmedLine);

    // OCR confusion fallback in the lower part of the card ("OO4/1O2" -> "004/102").
    // Also applies to modern bottom-left metadata ("o6o/103" -> "060/103") and glued
    // metadata where OCR drops the space between set code and number ("DNG085/159").
    const gluedMetadata =
      metadataLine || (cy >= 0.7 && line.x <= 0.55 && trimmedLine.length <= 24 && trimmedLine.includes('/'));
    if (cy >= 0.62 && (line.x >= 0.4 || metadataLine)) {
      for (const match of findMatches(line.text, RELAXED_NUMBER_RE)) {
        const token = match[0];
        const hasConfusion = /[OoIl|]/.test(token);
        if (!hasConfusion && !gluedMetadata) continue;
        // Never accept a partial match glued to extra digits ("1234/56" -> "234/56").
        const before = line.text[match.index - 1] ?? '';
        const after = line.text[match.index + match[0].length] ?? '';
        if (/\d/.test(before) || /\d/.test(after)) continue;
        const fixed = token.replace(/[Oo]/g, '0').replace(/[Il|]/g, '1');
        const parsed = parseCardNumber(fixed);
        if (!parsed) continue;
        let score = gluedMetadata ? 28 : 18;
        if (line.x >= 0.55) score += 8;
        if (cy >= 0.78) score += 8;
        if (gluedMetadata && cy >= 0.88) score += 6;
        candidates.push({ value: parsed.display, score, order: line.index });
      }
    }

    // Slashless promo numbers ("SWSH020", "SV027") at the bottom-right.
    const hasAttackSibling = (target: BoxLine): boolean => {
      const targetCy = target.y + target.h / 2;
      return lines.some((other) => {
        if (other.index === target.index || !other.boxed) return false;
        const otherCy = other.y + other.h / 2;
        const rowH = Math.max(other.h, target.h);
        if (Math.abs(otherCy - targetCy) > rowH * 0.9) return false;
        // Text on the same row to the left (attack name + damage, weakness + value).
        if (other.x + other.w > target.x + Math.max(target.w * 0.6, 0.04)) return false;
        const text = other.text.trim();
        if (!/[A-Za-zÀ-ÿ]{3,}/.test(text)) return false;
        if (ATTACK_ROW_WORDS_RE.test(text)) return true;
        if (/^(?:ilus\.?|illus\.?|ilustrador|illustrator)\b/i.test(text)) return false;
        if (text.length > 28 || text.split(/\s+/).length > 4) return false;
        const tokens = text.match(/[A-Za-z0-9-]+/g) ?? [];
        const hasEdition = tokens.some((tok) => {
          if (!/^[A-Z0-9-]+$/.test(tok)) return false;
          const code = resolveOcrEdition(tok);
          return Boolean(code && isKnownEditionCode(code));
        });
        return !hasEdition;
      });
    };

    const addSlashless = (target: BoxLine, token: string, baseScore: number) => {
      const match = token.match(SLASHLESS_RE);
      if (!match) return;
      const prefix = match[1] || '';
      const digits = match[2];
      if (prefix) {
        // Promo prefixes are 2-4 letters (SWSH020, SV027, XY01): "x2" is not a number.
        if (prefix.length < 2) return;
      } else {
        // Slashless numbers without prefix are 3-digit promos (e.g. MEP 098 at
        // bottom-left, handled below). Bare 1-2 digit numbers are attack damage/HP
        // ("20" beside "Bicada") and must never become a collector number.
        if (!/^\d{3}$/.test(digits)) return;
        if (/^(?:19|20)\d{2}$/.test(digits)) return;
        // Attack damage is 3 digits too ("Martelada 170") but sits on the attack row,
        // not in the bottom corner. Only trust bare 3-digit numbers at the very bottom
        // and without an attack-name sibling on the same row.
        if (cy < 0.78) return;
        if (NUMBER_NOISE_LINE_RE.test(target.text)) return;
        if (hasAttackSibling(target)) return;
      }
      const display = parseOcrNumber(token);
      if (!display) return;
      let score = baseScore;
      if (line.x >= 0.68) score += 6;
      if (cy >= 0.88) score += 6;
      candidates.push({ value: display, score, order: line.index });
    };

    if (cy >= 0.7 && line.x >= 0.55) {
      addSlashless(line, trimmedLine, 22);
    }

    // Modern cards (Scarlet & Violet / Mega Evolution) print the collector number at the
    // bottom-left next to the set code + language: "MEP EN 097", "SVP PT 157".
    if (cy >= 0.8) {
      const addMetaNumber = (match: RegExpExecArray) => {
        // "SVI EN 057/198": the number has a slash total — leave it to the slash path.
        if (trimmedLine[match.index + match[0].length] === '/') return;
        const display = parseOcrNumber(match[2]);
        if (!display) return;
        let score = 24;
        if (cy >= 0.88) score += 8;
        if (line.x <= 0.35) score += 4;
        if (trimmedLine.length <= 18) score += 4;
        candidates.push({ value: display, score, order: line.index });
      };
      for (const match of findMatches(trimmedLine, EDITION_LANG_NUMBER_RE)) addMetaNumber(match);
      for (const match of findMatches(trimmedLine, EDITION_GLUED_RE)) addMetaNumber(match);

      if (line.x <= 0.55 && trimmedLine.length <= 18 && !NUMBER_NOISE_LINE_RE.test(trimmedLine)) {
        const trailingDigits = trimmedLine.match(/(?:^|\s)([0-9OoIl|]{2,4})$/);
        if (trailingDigits) {
          const token = trailingDigits[1];
          const letters = trimmedLine.replace(/[^A-Za-zÀ-ÿ]/g, '');
          // Standalone 3-digit promo number ("079") or a line carrying a real edition code
          // ("DLR 043"); otherwise a 2-3 digit tail is a value like "Resistência -30".
          const noiseOnly = letters.replace(/[OoIl|]/g, '').length <= 1;
          const isPromoDigits = /^[0-9OoIl|]{3}$/.test(token) && noiseOnly;
          const hasEditionToken = (trimmedLine.match(/[A-Za-z0-9-]{2,8}/g) ?? []).some((tok) => {
            if (!/^[A-Z0-9-]+$/.test(tok)) return false;
            const code = resolveOcrEdition(tok);
            return Boolean(code && isKnownEditionCode(code));
          });
          if (isPromoDigits || hasEditionToken) {
            const display = parseOcrNumber(token);
            if (display) {
              let score = 18;
              if (cy >= 0.88) score += 8;
              if (line.x <= 0.35) score += 4;
              candidates.push({ value: display, score, order: line.index });
            }
          }
        }
      }
    }

    // Bottom-left metadata where OCR dropped the slash and split/glued the number:
    // "J DLR O60103 O" / "ODLR O6o 103O" / "O DLRn o60 103 O" -> "060/103".
    if (metadataLine && !trimmedLine.includes('/')) {
      const runs = (trimmedLine.match(/[0-9OoIl|]{2,}/g) ?? []).filter((run) => /\d/.test(run));
      const repaired = runs
        .join('')
        .replace(/[Oo]/g, '0')
        .replace(/[Il|]/g, '1');
      if (/^\d{6,}$/.test(repaired)) {
        const parsed = parseCardNumber(`${repaired.slice(0, 3)}/${repaired.slice(3, 6)}`);
        if (parsed) {
          let score = 26;
          if (cy >= 0.88) score += 8;
          if (line.x <= 0.35) score += 4;
          if (trimmedLine.length <= 18) score += 4;
          candidates.push({ value: parsed.display, score, order: line.index });
        }
      }
    }
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.score - a.score || b.order - a.order);
  return candidates[0].value;
}

const HP_RE = /\b(\d{2,3})\s*(?:HP|PS)\b|\b(?:HP|PS)\s*[:.]?\s*(\d{2,3})\b/i;
// Loose HP printed in the top-right when OCR drops the "HP"/"PS" letters ("„80", "50*", "120").
const LOOSE_HP_RE = /^[^A-Za-zÀ-ÖØ-öø-ÿ\d]*(\d{2,3})[^A-Za-zÀ-ÖØ-öø-ÿ\d]*$/;
const EVOLVE_FROM_RE = /^(?:evolui de|evolves from)\s*[:\-–—]?\s*(.+)$/i;
const ILLUSTRATOR_RE = /^(?:ilus\.?|illus\.?|illustrator|ilustrador)\s*[:.]?\s*(.+)$/i;

/**
 * Reads the printed HP/PS value (e.g. "120 HP", "HP 330"). First match with an explicit
 * HP/PS label wins; otherwise accepts a loose 2-3 digit multiple of 10 in the top-right
 * band (card-relative coordinates) where HP is always printed.
 */
function extractHp(lines: BoxLine[], metaLines: BoxLine[] = [], hasGeometry = false): number | null {
  for (const line of lines) {
    const match = line.text.match(HP_RE);
    if (!match) continue;
    const digits = match[1] || match[2];
    const value = parseInt(digits, 10);
    if (Number.isFinite(value) && value >= 10 && value <= 400) return value;
  }
  if (!hasGeometry) return null;
  for (const line of metaLines) {
    if (!line.boxed) continue;
    const cy = line.y + line.h / 2;
    const cx = line.x + line.w / 2;
    if (cy > 0.22 || cx < 0.55) continue;
    const match = line.text.trim().match(LOOSE_HP_RE);
    if (!match) continue;
    const value = parseInt(match[1], 10);
    if (Number.isFinite(value) && value >= 20 && value <= 400 && value % 10 === 0) return value;
  }
  return null;
}

/** Reads the evolution stage label ("BÁSICO", "Estágio 2", "Stage 1", "I ÁSICO Sableye"). */
function extractStage(lines: BoxLine[]): CardStage {
  for (const line of lines) {
    const fromPrefix = splitStagePrefix(line.text).stage;
    if (fromPrefix) return fromPrefix;
    const stage = stageFromLabelKey(labelKey(line.text));
    if (stage) return stage;
  }
  return null;
}

/** Reads "Evolui de X" / "Evolves from X", when printed near the title. */
function extractEvolveFrom(lines: BoxLine[]): string | null {
  for (const line of lines) {
    const match = line.text.trim().match(EVOLVE_FROM_RE);
    if (!match) continue;
    const name = match[1].replace(/\s+/g, ' ').trim().replace(/[.,;:]+$/, '');
    if (name && name.length <= 36 && ALLOWED_NAME_RE.test(name)) return name;
  }
  return null;
}

/** Reads the illustrator credit ("Ilus. X" / "Illus. X"). */
function extractIllustrator(lines: BoxLine[]): string | null {
  for (const line of lines) {
    const match = line.text.trim().match(ILLUSTRATOR_RE);
    if (!match) continue;
    const name = match[1].replace(/\s+/g, ' ').trim().replace(/[.,;:]+$/, '');
    if (name && name.length <= 48) return name;
  }
  return null;
}

function mergeTitleSuffix(top: NameCandidate, boxedLines: BoxLine[]): string {
  let name = top.text;
  const titleLine = boxedLines.find((l) => l.index === top.lineIndex);
  if (!titleLine) return name;

  const titleCy = titleLine.y + titleLine.h / 2;
  for (const line of boxedLines) {
    if (line.index === top.lineIndex) continue;
    const token = line.text.trim();
    if (!SUFFIX_TOKEN_RE.test(token)) continue;

    const suffixCy = line.y + line.h / 2;
    const rowHeight = Math.max(titleLine.h, line.h);
    const sameRow = Math.abs(suffixCy - titleCy) <= rowHeight * 0.95;
    const toRight =
      line.x >= titleLine.x + titleLine.w * 0.55 &&
      line.x <= titleLine.x + titleLine.w + rowHeight * 3;
    if (!sameRow || !toRight) continue;

    const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`(?:^|\\s)${escaped}$`, 'i').test(name)) continue;
    name = `${name} ${token}`;
    break;
  }
  return name;
}

function normalizeToTextExtent(lines: BoxLine[]): BoxLine[] {
  const boxed = lines.filter((l) => l.boxed);
  if (boxed.length < 2) return lines;
  const minX = Math.min(...boxed.map((l) => l.x));
  const maxX = Math.max(...boxed.map((l) => l.x + l.w));
  const minY = Math.min(...boxed.map((l) => l.y));
  const maxY = Math.max(...boxed.map((l) => l.y + l.h));
  const spanX = maxX - minX;
  const spanY = maxY - minY;
  // Too little text to infer the card area: keep image coordinates.
  if (spanX < 0.2 || spanY < 0.2) return lines;

  return lines.map((l) =>
    l.boxed
      ? {
          ...l,
          x: clamp((l.x - minX) / spanX, 0, 1),
          y: clamp((l.y - minY) / spanY, 0, 1),
          w: clamp(l.w / spanX, 0, 1),
          h: clamp(l.h / spanY, 0, 1),
        }
      : l
  );
}

function uniqueNames(names: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const name of names) {
    const key = labelKey(name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(name);
  }
  return result;
}

/**
 * Parses OCR lines (with optional normalized bounding boxes) into card name candidates and number.
 */
export function parseCardLines(input: OcrLine[]): RecognizedCard {
  const rawLines: BoxLine[] = [];
  const source = Array.isArray(input) ? input : [];

  for (const raw of source) {
    const text = String(raw?.text ?? '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!text) continue;

    const x = Number(raw?.x);
    const y = Number(raw?.y);
    const w = Number(raw?.width);
    const h = Number(raw?.height);
    const boxed = [x, y, w, h].every((v) => Number.isFinite(v)) && w > 0 && h > 0;

    rawLines.push({
      index: rawLines.length,
      text,
      x: boxed ? clamp(x, 0, 1) : 0,
      y: boxed ? clamp(y, 0, 1) : 0,
      w: boxed ? clamp(w, 0, 1) : 0,
      h: boxed ? clamp(h, 0, 1) : 0,
      boxed,
    });
  }

  const fullText = rawLines.map((l) => l.text).join('\n');
  const boxedCount = rawLines.filter((l) => l.boxed).length;
  const hasGeometry = rawLines.length > 0 && boxedCount >= Math.ceil(rawLines.length * 0.7);
  const boxedLines = hasGeometry ? rawLines.filter((l) => l.boxed) : [];

  const heights = boxedLines.map((l) => l.h).filter((h) => h > 0);
  const medianH = median(heights);
  const minY = hasGeometry ? Math.min(...boxedLines.map((l) => l.y)) : 0;
  const maxBottom = hasGeometry ? Math.max(...boxedLines.map((l) => l.y + l.h)) : 1;
  const span = Math.max(maxBottom - minY, 0.05);
  const maxW = hasGeometry ? Math.max(...boxedLines.map((l) => l.w), 0.01) : 1;

  // Boxes are relative to the whole camera image, but the card only fills the centre of
  // the frame. Number/edition heuristics expect card-relative positions ("bottom-right of
  // the card"), so remap them to the extent of the recognized text.
  const metaLines = hasGeometry ? normalizeToTextExtent(rawLines) : rawLines;
  const metaMedianH = hasGeometry ? median(metaLines.filter((l) => l.boxed && l.h > 0).map((l) => l.h)) : medianH;
  const number = extractNumber(metaLines, metaMedianH, hasGeometry);
  const edition = extractEdition(metaLines, metaMedianH, hasGeometry);

  const candidates: NameCandidate[] = [];
  for (const line of rawLines) {
    const cleaned = cleanCandidateText(line.text);
    const valid = validateCandidate(cleaned);
    if (!valid) continue;

    const key = labelKey(valid);
    const hasLower = LOWER_CHAR_RE.test(valid);
    const titleCase = TITLE_CASE_RE.test(valid);
    const wordCount = valid.split(/\s+/).filter(Boolean).length;

    let score = 0;
    if (hasGeometry) {
      const relY = clamp((line.y - minY) / span, 0, 1);
      const posRel = 26 * clamp(1 - relY / 0.42, 0, 1);
      const posAbs = 14 * clamp(1 - line.y / 0.55, 0, 1);
      const ratio = line.h > 0 ? line.h / medianH : 1;
      const sizeScore = 24 * clamp((ratio - 0.9) / 1.5, 0, 1);
      // Long lines are only a weak signal (merged "BÁSICO Nome" / rule lines are long too).
      const widthScore = 5 * clamp(line.w / maxW, 0, 1);

      score = posRel + posAbs + sizeScore + widthScore;

      if (titleCase) score += 8;
      else if (hasLower) score += 4;
      else if (UPPER_START_RE.test(valid)) score += 2;
      if (hasLower) score += 2;
      score += wordCount <= 3 ? 4 : 1;

      if (!hasLower && valid.length > 3 && ratio < 1.35) score -= 8;

      // A stage label above the title, on the same row to its left (modern PT-BR cards
      // print the "BÁSICO" pill beside the title), or merged into the same line is a
      // strong signal this line is the title.
      const mergedStage = splitStagePrefix(line.text).stage;
      const hasStagePill = boxedLines.some((s) => {
        if (s.index === line.index) return false;
        const parsedStage = splitStagePrefix(s.text);
        const isStageLine =
          (parsedStage.stage !== null && parsedStage.rest === '') || stageFromLabelKey(labelKey(s.text)) !== null;
        if (!isStageLine) return false;
        const sCy = s.y + s.h / 2;
        const lineCy = line.y + line.h / 2;
        const rowH = Math.max(s.h, line.h);
        const sameRowLeft =
          Math.abs(sCy - lineCy) <= rowH * 1.15 &&
          s.x < line.x &&
          line.x - (s.x + s.w) <= Math.max(line.w * 0.6, 0.18);
        const above =
          s.y < line.y &&
          line.y - (s.y + s.h) <= Math.max(line.h * 2.2, 0.06) &&
          Math.abs(s.x - line.x) <= Math.max(line.w * 0.5, 0.12);
        return sameRowLeft || above;
      });
      if (mergedStage || hasStagePill) score += 8;
    } else {
      score = Math.max(8, 52 - line.index * 7);
      if (titleCase) score += 8;
      else if (hasLower) score += 4;
      else if (UPPER_START_RE.test(valid)) score += 2;
      if (hasLower) score += 2;
      score += wordCount <= 3 ? 4 : 1;
      if (!hasLower && valid.length > 3) score -= 4;
    }

    candidates.push({ text: valid, key, score, lineIndex: line.index });
  }

  candidates.sort((a, b) => b.score - a.score || a.lineIndex - b.lineIndex);

  const seen = new Set<string>();
  const deduped: NameCandidate[] = [];
  for (const candidate of candidates) {
    if (seen.has(candidate.key)) continue;
    seen.add(candidate.key);
    deduped.push(candidate);
  }

  let nameCandidates = deduped.map((c) => c.text);
  if (hasGeometry && deduped.length > 0) {
    const merged = mergeTitleSuffix(deduped[0], boxedLines);
    if (merged !== deduped[0].text) {
      nameCandidates = uniqueNames([merged, ...deduped.map((c) => c.text)]);
    }
  }
  nameCandidates = uniqueNames(nameCandidates).slice(0, 6);

  const topScore = deduped.length > 0 ? Math.round(deduped[0].score) : 0;

  // Structured fields: pure local extraction, zero added latency. Used later to cross-check
  // a TCGdex catalog match (hp/stage/evolveFrom) before trusting it blindly.
  const hp = extractHp(rawLines, metaLines, hasGeometry);
  const stage = extractStage(rawLines);
  const evolveFrom = extractEvolveFrom(rawLines);
  const illustrator = extractIllustrator(rawLines);

  return {
    name: nameCandidates[0] ?? null,
    nameCandidates,
    nameScore: topScore,
    number,
    edition,
    hp,
    stage,
    evolveFrom,
    illustrator,
    text: fullText,
    hasGeometry,
  };
}

/** Plain-text fallback (no bounding boxes): relies on line order after rejecting labels. */
export function parseCardText(text: string | string[]): RecognizedCard {
  const list = Array.isArray(text) ? text : String(text ?? '').split(/\r?\n/);
  return parseCardLines(list.map((line) => ({ text: line })));
}
