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
const pending = [];
// `fn` may be sync or async; either way the summary waits for it before printing.
function test(label, fn) {
  pending.push(
    Promise.resolve()
      .then(fn)
      .then(() => {
        cases.push(`ok   ${label}`);
      })
      .catch((err) => {
        console.error(`FAIL ${label}: ${err.message}`);
        process.exitCode = 1;
      })
  );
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

test('scoreCardMatch: no OCR hints never penalizes', () => {
  const { confidence, mismatches } = catalog.scoreCardMatch(null, { hp: 330, stage: 'Stage2', evolveFrom: 'Charmeleon' });
  assert.equal(confidence, 100);
  assert.deepEqual(mismatches, []);
});

test('scoreCardMatch: missing data on either side is never penalized', () => {
  const { confidence } = catalog.scoreCardMatch({ hp: 330 }, { hp: null, stage: null, evolveFrom: null });
  assert.equal(confidence, 100);
});

test('scoreCardMatch: matching hp/stage/evolveFrom keeps full confidence', () => {
  const { confidence, mismatches } = catalog.scoreCardMatch(
    { hp: 330, stage: 'stage2', evolveFrom: 'Charmeleon' },
    { hp: 330, stage: 'Stage2', evolveFrom: 'Charmeleon' }
  );
  assert.equal(confidence, 100);
  assert.deepEqual(mismatches, []);
});

test('scoreCardMatch: hp mismatch lowers confidence below the fast-path threshold', () => {
  const { confidence, mismatches } = catalog.scoreCardMatch({ hp: 90 }, { hp: 330, stage: null, evolveFrom: null });
  assert.ok(confidence < 60, `expected < 60, got ${confidence}`);
  assert.equal(mismatches.length, 1);
});

test('scoreCardMatch: stage mismatch lowers confidence', () => {
  const { confidence } = catalog.scoreCardMatch({ stage: 'basic' }, { hp: null, stage: 'Stage2', evolveFrom: null });
  assert.ok(confidence <= 70, `expected <= 70, got ${confidence}`);
});

test('scoreCardMatch: evolveFrom substring is not a mismatch (OCR truncation)', () => {
  const { confidence } = catalog.scoreCardMatch(
    { evolveFrom: 'Charmele' },
    { hp: null, stage: null, evolveFrom: 'Charmeleon' }
  );
  assert.equal(confidence, 100);
});

test('scoreCardMatch: compounding mismatches drop confidence further', () => {
  const { confidence, mismatches } = catalog.scoreCardMatch(
    { hp: 90, stage: 'basic', evolveFrom: 'Bulbasaur' },
    { hp: 330, stage: 'Stage2', evolveFrom: 'Charmeleon' }
  );
  assert.ok(confidence <= 10, `expected <= 10, got ${confidence}`);
  assert.equal(mismatches.length, 3);
});

test('firstMatch: resolves as soon as a predicate-matching promise settles', async () => {
  const slow = new Promise((resolve) => setTimeout(() => resolve('slow-miss'), 40));
  const fast = Promise.resolve('fast-hit');
  const result = await catalog.firstMatch([slow, fast], (v) => v === 'fast-hit');
  assert.equal(result, 'fast-hit');
});

test('firstMatch: resolves null once every candidate misses', async () => {
  const result = await catalog.firstMatch([Promise.resolve('a'), Promise.resolve('b')], (v) => v === 'z');
  assert.equal(result, null);
});

test('firstMatch: a rejected promise does not break the race', async () => {
  const result = await catalog.firstMatch(
    [Promise.reject(new Error('boom')), Promise.resolve('hit')],
    (v) => v === 'hit'
  );
  assert.equal(result, 'hit');
});

Promise.all(pending).then(() => {
  if (process.exitCode) {
    console.error('\nSome catalog checks failed');
  } else {
    for (const line of cases) console.log(line);
    console.log(`\nAll ${cases.length} catalog checks passed`);
  }
});
