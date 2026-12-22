// Regenerates lib/edition-codes.ts from the MYP Cards public API.
// Usage: node scripts/update-edition-codes.mjs   (needs internet; no token required)
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'lib', 'edition-codes.ts');

const res = await fetch('https://mypcards.com/api/v1/pokemon/edicoes', {
  headers: { Accept: 'application/json', 'X-Api-Token': 'anonymous' },
});
if (!res.ok) {
  console.error(`MYP Cards respondeu HTTP ${res.status}`);
  process.exit(1);
}

const payload = await res.json();
const editions = Array.isArray(payload?.editions) ? payload.editions : [];
const codes = editions
  .map((edition) => String(edition?.edition_code ?? '').trim().toUpperCase())
  .filter((code) => /^[A-Z0-9]{2,8}(?:-[A-Z0-9]{1,4})?$/.test(code));

const unique = [...new Set(codes)];
if (unique.length === 0) {
  console.error('Nenhum código de edição retornado pela API.');
  process.exit(1);
}

const lines = unique.map((code) => `  '${code}',`).join('\n');
const content = `// Known MYP Cards edition codes for Pokémon (bottom-left set code printed on cards,
// e.g. "MEP EN 079"). Used to validate what OCR reads before building a card_code.
//
// Generated from GET https://mypcards.com/api/v1/pokemon/edicoes on ${new Date().toISOString().slice(0, 10)}.
// Regenerate with: node scripts/update-edition-codes.mjs
//
// Dependency-free on purpose: lib/ocr.ts imports this module and must stay pure/testable.
export const KNOWN_EDITION_CODES: readonly string[] = [
${lines}
];

const KNOWN_EDITION_SET = new Set(KNOWN_EDITION_CODES);

/** True when the token is an edition code MYP Cards actually uses (case-insensitive). */
export function isKnownEditionCode(raw: string | null | undefined): boolean {
  const code = String(raw ?? '').trim().toUpperCase();
  return code.length > 0 && KNOWN_EDITION_SET.has(code);
}
`;

await writeFile(OUT, content, 'utf8');
console.log(`${unique.length} edition codes written to ${path.relative(process.cwd(), OUT)}`);
