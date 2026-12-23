// Regenerates lib/tcgdex-sets.ts from the public TCGdex API and MYP Cards editions.
// Usage: node scripts/update-tcgdex-sets.mjs   (needs internet; no keys required)
//
// TCGdex is the catalog we use to check whether a card actually exists. Its set metadata
// carries the printed set code (`abbreviation.official`, e.g. sv01 -> "SVI") and sometimes
// the TCG Online code (`tcgOnline`, e.g. smp -> "PR-SM"). MYP Cards uses its own edition
// codes for `card_code` (SVI -> SV1, PAL -> SV2, SWSHP for promos...), so we cross-map
// both vocabularies here and commit the tiny snapshot into the app bundle.
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'lib', 'tcgdex-sets.ts');

// Printed code -> MYP edition code (must match EDITION_ALIASES in lib/card-number.ts).
const PRINTED_TO_MYP = { SVI: 'SV1', PAL: 'SV2', SWSH: 'SWSHP' };

// Codes where TCGdex metadata is missing or ambiguous and we know the right set.
// Values are TCGdex set ids (checked against GET /v2/en/sets).
const MYP_OVERRIDES = {
  SWSHP: ['swshp'],
  '30C': ['30th'],
  '30CC': ['30th-c'],
  'PR-SM': ['smp'],
  'PR-XY': ['xyp'],
  'PR-BLW': ['bwp'],
  'PR-DPP': ['dpp'],
  'PR-HS': ['hgssp'],
  'PR-NP': ['np'],
  PR: ['basep'],
  'SV_ENERGY': ['sve'],
  MC24: ['2024sv'],
  MC23: ['2023sv'],
  M18: ['2018sm'],
  M17: ['2017sm'],
  MCD21: ['2021swsh'],
};

function normalizeKey(raw) {
  return String(raw ?? '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function nameScore(mypName, tcgName) {
  const a = new Set(normalizeKey(mypName).split(' ').filter((t) => t.length > 2));
  const b = new Set(normalizeKey(tcgName).split(' ').filter((t) => t.length > 2));
  if (!a.size || !b.size) return 0;
  let shared = 0;
  for (const t of a) if (b.has(t)) shared += 1;
  return shared / Math.max(a.size, b.size);
}

// TCGdex separates Trainer Gallery / Galarian Gallery / Shiny Vault subsets into
// their own sets; the printed card code uses the parent set abbreviation (e.g. LOR +
// TG05/TG30). Keep the parent set first; lib/tcgdex-catalog.ts routes TG/GG/SV numbers.
function isSubsetSet(set) {
  return /(tg|gg|sv)$/i.test(set.id) && !/^\d/.test(set.id);
}

async function fetchJson(url, headers = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const res = await fetch(url, { headers: { Accept: 'application/json', ...headers }, signal: controller.signal });
    if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

const setBriefs = await fetchJson('https://api.tcgdex.net/v2/en/sets');
const details = [];
const queue = [...setBriefs];
const workers = Array.from({ length: 6 }, async () => {
  while (queue.length) {
    const brief = queue.shift();
    const d = await fetchJson(`https://api.tcgdex.net/v2/en/sets/${encodeURIComponent(brief.id)}`);
    details.push({
      id: d.id,
      name: d.name || brief.name || d.id,
      abbreviation: d.abbreviation?.official ? String(d.abbreviation.official).trim().toUpperCase() : null,
      tcgOnline: d.tcgOnline ? String(d.tcgOnline).trim().toUpperCase() : null,
      releaseDate: d.releaseDate || null,
      cardCountOfficial: Number.isFinite(Number(d.cardCount?.official ?? brief.cardCount?.official))
        ? Number(d.cardCount?.official ?? brief.cardCount?.official)
        : null,
      cardCountTotal: Number.isFinite(Number(d.cardCount?.total ?? brief.cardCount?.total))
        ? Number(d.cardCount?.total ?? brief.cardCount?.total)
        : null,
    });
  }
});
await Promise.all(workers);
details.sort((a, b) => a.id.localeCompare(b.id));

const mypPayload = await fetchJson('https://mypcards.com/api/v1/pokemon/edicoes', {
  'X-Api-Token': 'anonymous',
});
const mypEditions = Array.isArray(mypPayload?.editions) ? mypPayload.editions : [];

// TCGdex printed codes (official abbreviation + TCG Online code) -> set ids.
const codeToSets = new Map();
const addCode = (code, id) => {
  const key = String(code || '').trim().toUpperCase();
  if (!key) return;
  if (!codeToSets.has(key)) codeToSets.set(key, new Set());
  codeToSets.get(key).add(id);
};
for (const set of details) {
  if (set.abbreviation) addCode(set.abbreviation, set.id);
  if (set.tcgOnline) addCode(set.tcgOnline, set.id);
}

function orderSetIds(ids, mypEdition) {
  const unique = [...new Set(ids)].filter((id) => details.some((d) => d.id === id));
  unique.sort((a, b) => {
    const sa = details.find((d) => d.id === a);
    const sb = details.find((d) => d.id === b);
    const subA = isSubsetSet(sa) ? 1 : 0;
    const subB = isSubsetSet(sb) ? 1 : 0;
    if (subA !== subB) return subA - subB;
    const scoreA = nameScore(mypEdition?.edition_en, sa?.name);
    const scoreB = nameScore(mypEdition?.edition_en, sb?.name);
    if (scoreA !== scoreB) return scoreB - scoreA;
    return a.localeCompare(b);
  });
  return unique;
}

const editionSets = {};
for (const edition of mypEditions) {
  const code = String(edition?.edition_code ?? '').trim().toUpperCase();
  if (!/^[A-Z0-9_]{1,12}(?:-[A-Z0-9]{1,4})?$/.test(code)) continue;

  let ids = [];
  if (MYP_OVERRIDES[code]) {
    ids = [...MYP_OVERRIDES[code]];
  } else {
    // Direct match against TCGdex metadata.
    ids.push(...(codeToSets.get(code) || []));
    // Reverse alias: MYP SV1 matches TCGdex printed SVI, etc.
    for (const [printed, mypCode] of Object.entries(PRINTED_TO_MYP)) {
      if (mypCode === code) ids.push(...(codeToSets.get(printed) || []));
    }
  }
  ids = orderSetIds(ids, edition);
  if (ids.length > 0) editionSets[code] = ids;
}

// Also expose TCGdex printed/online codes (e.g. SVI, PAL, LOR:TG) as keys, unless they
// are already an explicit MYP code with an override.
for (const [code, ids] of codeToSets) {
  if (editionSets[code] && MYP_OVERRIDES[code]) continue;
  if (editionSets[code]) {
    const merged = new Set([...editionSets[code], ...ids]);
    editionSets[code] = orderSetIds([...merged], null);
    continue;
  }
  // Only add TCGdex codes that match the printed-code shape; skip prefixes like "LOR:TG"
  // (handled by runtime routing) unless no parent key exists.
  if (code.includes(':')) continue;
  editionSets[code] = orderSetIds([...ids], null);
}

// Keep only entries with at least one valid TCGdex set id.
const sortedEditions = Object.fromEntries(
  Object.entries(editionSets)
    .filter(([, ids]) => ids.length > 0)
    .sort(([a], [b]) => a.localeCompare(b))
);

// Reverse map: TCGdex set id -> MYP edition code used in card names/card_code.
const setToMyp = {};
for (const edition of mypEditions) {
  const code = String(edition?.edition_code ?? '').trim().toUpperCase();
  for (const id of sortedEditions[code] || []) {
    if (!setToMyp[id]) setToMyp[id] = code;
  }
}
const sortedSetToMyp = Object.fromEntries(Object.entries(setToMyp).sort(([a], [b]) => a.localeCompare(b)));

// Printed set totals from TCGdex (`cardCount.official` / `cardCount.total`), used to reject
// OCR-misread denominators (e.g. "034/1030" or "071/103" on a 95-card set) without a request.
const sortedSetCounts = Object.fromEntries(
  details
    .filter((d) => d.cardCountOfficial != null || d.cardCountTotal != null)
    .map((d) => [d.id, { official: d.cardCountOfficial, total: d.cardCountTotal }])
    .sort(([a], [b]) => a.localeCompare(b))
);

const editionLines = Object.entries(sortedEditions)
  .map(([code, ids]) => `  ${JSON.stringify(code)}: [${ids.map((id) => JSON.stringify(id)).join(', ')}],`)
  .join('\n');
const reverseLines = Object.entries(sortedSetToMyp)
  .map(([id, code]) => `  ${JSON.stringify(id)}: ${JSON.stringify(code)},`)
  .join('\n');
const countLines = Object.entries(sortedSetCounts)
  .map(
    ([id, count]) =>
      `  ${JSON.stringify(id)}: { official: ${count.official ?? 'null'}, total: ${count.total ?? 'null'} },`
  )
  .join('\n');

const content = `// TCGdex catalog mapping for Pokémon sets (printed set code / MYP edition code -> TCGdex set ids).
//
// Generated from GET https://api.tcgdex.net/v2/en/sets + /sets/{id} and
// GET https://mypcards.com/api/v1/pokemon/edicoes on ${new Date().toISOString().slice(0, 10)}.
// Regenerate with: node scripts/update-tcgdex-sets.mjs
//
// Several ids mean the printed set code covers a Trainer Gallery / Galarian Gallery / Shiny
// Vault subset too (e.g. LOR -> swsh11 + swsh11tg); lib/tcgdex-catalog.ts picks the right
// one based on the card number prefix (TG/GG/SV). Sets missing here fall back to searching
// TCGdex by name, and finally to MYP.
export const TCGDEX_EDITION_SETS: Readonly<Record<string, readonly string[]>> = {
${editionLines}
};

/** TCGdex set id -> MYP Cards edition code (used for card_code lookup / display). */
export const TCGDEX_SET_MYP: Readonly<Record<string, string>> = {
${reverseLines}
};

/** TCGdex set id -> printed set total(s), used to validate OCR collector numbers. */
export const TCGDEX_SET_CARD_COUNTS: Readonly<
  Record<string, { official: number | null; total: number | null }>
> = {
${countLines}
};
`;

await writeFile(OUT, content, 'utf8');
console.log(
  `${Object.keys(sortedEditions).length} edition keys -> ${new Set(Object.values(sortedEditions).flat()).size} TCGdex sets written to ${path.relative(process.cwd(), OUT)}`
);
