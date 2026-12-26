// Pure helpers to parse and normalize Pokémon TCG collector numbers.
// Supports:
//   - "4/102", "004/102", "004 / 017"  -> "004/102", "004/102", "004/017"
//   - "TG05/TG30", "GG30/GG70", "RC7/RC25" -> kept with letter prefixes
//   - promo numbers without a slash: "SWSH020", "SV027", "120", "098"
//   - promo numbers without a set total: "098/∞", "98/∞", "098/000", "098/??" -> "098/∞"
//
// Every parsed number also has a `canonical` form with leading zeros removed and
// lowercase letter prefixes, used to compare against MYP Cards `card_code` suffixes
// (e.g. `pokemon_bs_004/102`, `pokemon_mep_098`, `pokemon_lor_tg05/tg30`,
// `pokemon_swshp_swsh020`).

export type ParsedCardNumber = {
  /** Human-friendly display form, e.g. "004/102", "TG05/TG30", "SWSH020". */
  display: string;
  /** Comparison form, e.g. "4/102", "tg5/tg30", "swsh20". */
  canonical: string;
};

/** Lowercase, accent-stripped, single-spaced key for comparing card names. */
export function normalizeKey(raw: string): string {
  return String(raw ?? '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ');
}

// Prefixed slash number, e.g. TG05/TG30 or GG 30/GG 70.
const PREFIXED_SLASH_RE =
  /(?:^|[^A-Za-z0-9])([A-Za-z]{2,4})\s*-?\s*(\d{1,3})\s*\/\s*([A-Za-z]{2,4})\s*-?\s*(\d{1,4})(?![A-Za-z0-9])/;
// Promo number with unknown/no set total: "098/∞", "98/??", "098/000".
const INFINITE_SLASH_RE = /^([A-Za-z]{0,4})?\s*-?\s*(\d{1,3})\s*\/\s*(?:∞|\?\?|\?|0{1,3})$/;
// Plain numeric slash number, e.g. 4/102 or 004/017.
const NUMERIC_SLASH_RE = /(?:^|[^A-Za-z0-9])(\d{1,3})\s*\/\s*(\d{1,4})(?![A-Za-z0-9])/;
// Slashless promo number (the whole trimmed token must match).
const SLASHLESS_RE = /^([A-Za-z]{1,4})?\s*-?\s*(\d{1,4})$/;

function stripLeadingZeros(digits: string): string {
  const stripped = digits.replace(/^0+(?=\d)/, '');
  return stripped || '0';
}

/** Parses a collector number from user input or raw OCR text. Returns null when invalid. */
export function parseCardNumber(raw: string): ParsedCardNumber | null {
  const text = String(raw ?? '').trim();
  if (!text) return null;

  const prefixed = text.match(PREFIXED_SLASH_RE);
  if (prefixed) {
    const prefix1 = prefixed[1].toUpperCase();
    const raw1 = prefixed[2];
    const prefix2 = prefixed[3].toUpperCase();
    const raw2 = prefixed[4];
    if (parseInt(raw1, 10) === 0 || parseInt(raw2, 10) === 0) return null;
    const display = `${prefix1}${raw1.padStart(2, '0')}/${prefix2}${raw2.padStart(2, '0')}`;
    const canonical = `${prefix1.toLowerCase()}${stripLeadingZeros(raw1)}/${prefix2.toLowerCase()}${stripLeadingZeros(raw2)}`;
    return { display, canonical };
  }

  const infinite = text.match(INFINITE_SLASH_RE);
  if (infinite) {
    const prefix = (infinite[1] || '').toUpperCase();
    const raw1 = infinite[2];
    if (parseInt(raw1, 10) === 0) return null;
    if (prefix) {
      return {
        display: `${prefix}${raw1.padStart(2, '0')}/∞`,
        canonical: `${prefix.toLowerCase()}${stripLeadingZeros(raw1)}`,
      };
    }
    return {
      display: `${raw1.padStart(3, '0')}/∞`,
      canonical: stripLeadingZeros(raw1),
    };
  }

  const numeric = text.match(NUMERIC_SLASH_RE);
  if (numeric) {
    const raw1 = numeric[1];
    const raw2 = numeric[2];
    if (parseInt(raw1, 10) === 0 || parseInt(raw2, 10) === 0) return null;
    return {
      display: `${raw1.padStart(3, '0')}/${raw2}`,
      canonical: `${stripLeadingZeros(raw1)}/${stripLeadingZeros(raw2)}`,
    };
  }

  const slashless = text.match(SLASHLESS_RE);
  if (slashless) {
    const prefix = (slashless[1] || '').toUpperCase();
    const digits = slashless[2];
    if (!prefix && digits.length > 3) return null; // avoid years and long numbers
    if (parseInt(digits, 10) === 0) return null;
    if (prefix) {
      return {
        display: `${prefix}${digits}`,
        canonical: `${prefix.toLowerCase()}${stripLeadingZeros(digits)}`,
      };
    }
    return {
      display: digits,
      canonical: stripLeadingZeros(digits),
    };
  }

  return null;
}

/** "4/102" -> "004/102", "TG5/TG30" -> "TG05/TG30", "120" -> "120". Null if invalid. */
export function normalizeNumber(raw: string): string | null {
  return parseCardNumber(raw)?.display ?? null;
}

/** Returns the number suffix of a MYP `card_code` (part after the last underscore). */
export function cardCodeNumberSuffix(cardCode: string): string {
  const code = String(cardCode || '');
  const idx = code.lastIndexOf('_');
  return idx >= 0 ? code.slice(idx + 1) : code;
}

/** Parses the collector number embedded in a MYP `card_code`. */
export function numberFromCardCode(cardCode: string): ParsedCardNumber | null {
  const suffix = cardCodeNumberSuffix(cardCode).trim();
  if (!suffix) return null;
  const parsed = parseCardNumber(suffix);
  if (parsed) {
    return { display: suffix.toUpperCase(), canonical: parsed.canonical };
  }
  return { display: suffix.toUpperCase(), canonical: suffix.toLowerCase() };
}

/** "pokemon_bs_004/102" -> "004/102", "pokemon_lor_tg05/tg30" -> "TG05/TG30". */
export function normalizedFromCode(cardCode: string): string | null {
  const parsed = numberFromCardCode(cardCode);
  return parsed ? parsed.display : null;
}

// Tokens that look like a set code + language but are not an edition code.
const NON_EDITION_CODES = new Set([
  'EN',
  'PT',
  'ES',
  'FR',
  'DE',
  'IT',
  'JP',
  'KO',
  'ZH',
  'PT-EN',
  'HP',
  'PS',
  'EX',
  'GX',
  'V',
  'VMAX',
  'VSTAR',
  'LV',
  'LVX',
  'BASIC',
  'BASICO',
  'STAGE',
  'ESTAGIO',
  'ILLUS',
  'ILLUST',
  'PROMO',
  'PROMOCIONAL',
  'TRAINER',
  'TREINADOR',
  'ENERGY',
  'ENERGIA',
  'ITEM',
  'TOOL',
  'STADIUM',
  'ESTADIO',
  'SUPPORTER',
  'RULES',
  'REGRAS',
  'WEAKNESS',
  'FRAQUEZA',
  'RETREAT',
  'RECUO',
]);

/**
 * Printed set codes that differ from the edition code MYP Cards uses in `card_code`.
 * Verified against card images and GET /pokemon/precos/{code}:
 *   - Scarlet & Violet base: printed "SVI EN 057/198", MYP `pokemon_sv1_057/198`
 *   - Paldea Evolved: printed "PAL EN 001/193", MYP `pokemon_sv2_001/193`
 *   - Sword & Shield promos: printed "SWSH020", MYP `pokemon_swshp_swsh020`
 */
export const EDITION_ALIASES: Record<string, string> = {
  SVI: 'SV1',
  PAL: 'SV2',
  SWSH: 'SWSHP',
  '30TH': '30C',
};

/** Validates/normalizes an edition/set code printed on the card, e.g. "MEP", "SVI", "PR-SM". */
export function normalizeEditionCode(raw?: string | null): string | null {
  const code = String(raw ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '');
  if (!/^[A-Z0-9]{2,8}(?:-[A-Z0-9]{1,4})?$/.test(code)) return null;
  if (NON_EDITION_CODES.has(code)) return null;
  return EDITION_ALIASES[code] ?? code;
}

/**
 * Builds MYP `card_code` candidates from an edition/set code + collector number.
 * MYP codes follow `pokemon_{edition}_{number}` and pad slashless numbers to 3 digits:
 *   MEP + "098" or "98/∞" -> "pokemon_mep_098"
 *   BS  + "4/102"         -> "pokemon_bs_004/102"
 *   SWSHP + "SWSH20"      -> "pokemon_swshp_swsh020"
 *   SVP + "SVP157"        -> "pokemon_svp_157"
 */
export function cardCodeCandidates(edition: string | null | undefined, rawNumber: string): string[] {
  const ed = normalizeEditionCode(edition);
  if (!ed) return [];
  const parsed = parseCardNumber(rawNumber);
  if (!parsed) return [];

  const edLower = ed.toLowerCase();
  const ordered: string[] = [];
  const add = (suffix: string) => {
    if (suffix && !ordered.includes(suffix)) ordered.push(suffix);
  };

  const display = parsed.display.toLowerCase();
  const baseDisplay = display.endsWith('/∞') ? display.slice(0, -2) : display;
  const canonical = parsed.canonical;
  const prefixed = canonical.match(/^([a-z]{1,4})(\d{1,4})$/);

  if (prefixed) {
    const prefix = prefixed[1];
    const digits = prefixed[2];
    const padded = digits.padStart(3, '0');
    if (prefix === edLower) {
      add(padded);
      add(`${prefix}${padded}`);
      add(digits);
    } else {
      add(`${prefix}${padded}`);
      add(baseDisplay);
      add(padded);
    }
  } else if (/^\d{1,3}$/.test(canonical)) {
    add(canonical.padStart(3, '0'));
    add(baseDisplay);
    add(canonical);
  } else {
    add(baseDisplay);
    const numericSlash = canonical.match(/^(\d{1,3})\/(\d{1,4})$/);
    if (numericSlash) add(`${numericSlash[1].padStart(3, '0')}/${numericSlash[2]}`);
  }

  return ordered.slice(0, 3).map((suffix) => `pokemon_${edLower}_${suffix}`);
}

const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** Standard Base64 for ASCII input (MYP's `/precos/{codigo}` expects the card_code in Base64). */
export function encodeBase64Ascii(input: string): string {
  let out = '';
  for (let i = 0; i < input.length; i += 3) {
    const a = input.charCodeAt(i) & 0xff;
    const b = i + 1 < input.length ? input.charCodeAt(i + 1) & 0xff : 0;
    const c = i + 2 < input.length ? input.charCodeAt(i + 2) & 0xff : 0;
    const triple = (a << 16) | (b << 8) | c;
    out += BASE64_CHARS[(triple >> 18) & 63];
    out += BASE64_CHARS[(triple >> 12) & 63];
    out += i + 1 < input.length ? BASE64_CHARS[(triple >> 6) & 63] : '=';
    out += i + 2 < input.length ? BASE64_CHARS[triple & 63] : '=';
  }
  return out;
}
