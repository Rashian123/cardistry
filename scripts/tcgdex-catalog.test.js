// Offline checks for the TCGdex catalog mapping (set ids, localId formats, subset routing).
// Needs the compiled modules in OCR_BUILD_DIR (see scripts/check-ocr.sh).
const assert = require('node:assert/strict');
const path = require('node:path');

const buildDir = process.env.OCR_BUILD_DIR;
if (!buildDir) {
  console.error('Set OCR_BUILD_DIR to the compiled lib output directory.');
  process.exit(1);
}
const catalog = require(path.join(buildDir, 'tcgdex-catalog.js'));

const cases = [];
function test(label, fn) {
  try {
    fn();
    cases.push(`ok   ${label}`);
  } catch (err) {
    console.error(`FAIL ${label}: ${err.message}`);
    process.exitCode = 1;
  }
}

test('MEP 096 -> mep / localId 096', () => {
  assert.deepEqual(catalog.tcgdexSetCandidates('MEP', '096'), ['mep']);
  assert.deepEqual(catalog.tcgdexLocalIdCandidates('096'), ['096', '96']);
});

test('MEP 098/∞ -> mep / localId 098', () => {
  assert.deepEqual(catalog.tcgdexSetCandidates('MEP', '098/∞'), ['mep']);
  assert.deepEqual(catalog.tcgdexLocalIdCandidates('098/∞'), ['098', '98']);
});

test('DLR 060/103 -> me06 / localId 060', () => {
  assert.deepEqual(catalog.tcgdexSetCandidates('DLR', '060/103'), ['me06']);
  assert.deepEqual(catalog.tcgdexLocalIdCandidates('060/103'), ['060', '60']);
  assert.equal(catalog.canonicalNumberKey('060/103'), '60');
});

test('printed SVI/PAL map to TCGdex sv01/sv02', () => {
  assert.deepEqual(catalog.tcgdexSetCandidates('SVI', '057/198'), ['sv01']);
  assert.deepEqual(catalog.tcgdexSetCandidates('SV1', '057/198'), ['sv01']);
  assert.deepEqual(catalog.tcgdexSetCandidates('PAL', '001/193'), ['sv02']);
  assert.deepEqual(catalog.tcgdexSetCandidates('SV2', '001/193'), ['sv02']);
});

test('SWSHP promo mapped even without TCGdex abbreviation', () => {
  assert.deepEqual(catalog.tcgdexSetCandidates('SWSHP', 'SWSH020'), ['swshp']);
  assert.deepEqual(catalog.tcgdexLocalIdCandidates('SWSH020'), ['SWSH020', 'SWSH20']);
});

test('Base Set 4/102 tries 004, 4, 04', () => {
  assert.deepEqual(catalog.tcgdexSetCandidates('BS', '4/102'), ['base1']);
  assert.deepEqual(catalog.tcgdexLocalIdCandidates('4/102'), ['004', '4', '04']);
});

test('Trainer Gallery number routes to the TG subset set', () => {
  assert.deepEqual(catalog.tcgdexSetCandidates('LOR', 'TG05/TG30'), ['swsh11tg', 'swsh11']);
  assert.deepEqual(catalog.tcgdexSetCandidates('LOR', '123/196'), ['swsh11', 'swsh11tg']);
  assert.deepEqual(catalog.tcgdexLocalIdCandidates('TG05/TG30'), ['TG05', 'TG5']);
  assert.equal(catalog.canonicalNumberKey('TG05/TG30'), 'tg5');
  assert.equal(catalog.localIdCanonical('TG05'), 'tg5');
});

test('30th classic collection has explicit mapping', () => {
  assert.deepEqual(catalog.tcgdexSetCandidates('30C', '001'), ['30th']);
  assert.deepEqual(catalog.tcgdexSetCandidates('30CC', '001'), ['30th-c']);
});

test('reverse map gives the MYP edition code for a TCGdex set id', () => {
  assert.equal(catalog.tcgdexSetMypCode('sv01'), 'SV1');
  assert.equal(catalog.tcgdexSetMypCode('me06'), 'DLR');
  assert.equal(catalog.tcgdexSetMypCode('mep'), 'MEP');
  assert.equal(catalog.tcgdexSetMypCode('swshp'), 'SWSHP');
});

test('unknown printed code has no mapping (caller falls back to name search)', () => {
  assert.deepEqual(catalog.tcgdexSetCandidates('ZZZ', '079'), []);
});

if (process.exitCode) {
  console.error('\nSome catalog checks failed');
} else {
  for (const line of cases) console.log(line);
  console.log(`\nAll ${cases.length} catalog checks passed`);
}
