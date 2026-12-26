// Offline checks for the tolerant gabarito matcher (no test runner needed).
// Run with `./scripts/check-ocr.sh` (sets OCR_BUILD_DIR to the compiled lib).
const path = require('path');

const dir = process.env.OCR_BUILD_DIR;
if (!dir) {
  console.error('Set OCR_BUILD_DIR to the folder with the compiled gabarito.js (use ./scripts/check-ocr.sh).');
  process.exit(2);
}

const { detectionMatchesEntry, evaluateGabarito, namesLikelySame } = require(path.join(dir, 'gabarito'));

let failures = 0;
const check = (label, condition) => {
  if (!condition) {
    failures += 1;
    console.error(`FAIL gabarito: ${label}`);
  } else {
    console.log(`ok   gabarito: ${label}`);
  }
};

const entryTorkoal = { ordem: 1, nome: 'Torkoal', colecao: 'DLR', numero: '022/103' };
const entryLanterna = { ordem: 2, nome: 'Lanterna de Aventura', colecao: 'DLR', numero: '090/103' };
const entrySwitch = { ordem: 3, nome: 'Switch', colecao: '30C', numero: '127/128' };
const entryPsiquica = { ordem: 13, nome: 'Energia Psíquica Básica', colecao: 'MEE', numero: '005' };
const entryArticuno = { ordem: 10, nome: 'Articuno', colecao: 'MEP', numero: '097' };

// Exact candidate (name may be noisy but set + number identify the card).
check(
  'exact set + number matches even with OCR title typo',
  detectionMatchesEntry(entryTorkoal, { at: 1, name: 'Torkoal', number: '022/103', edition: 'DLR' })
);
check(
  'misread set total still matches (022/1030 vs 022/103)',
  detectionMatchesEntry(entryTorkoal, { at: 1, name: 'Torkoal', number: '022/1030', edition: 'DLR' })
);
check(
  'translated TCGdex name matches through set + number',
  detectionMatchesEntry(entryLanterna, {
    at: 1,
    name: 'Apelador',
    number: '090/103',
    edition: 'DLR',
    tcgdex: { status: 'found', cardName: 'Adventure Lantern', setCode: 'DLR', localId: '090' },
  })
);
check(
  'TCGdex EN name with PT gabarito name matches (Switch)',
  detectionMatchesEntry(entrySwitch, {
    at: 1,
    name: 'Switcn',
    number: '127/128',
    edition: null,
    tcgdex: { status: 'found', cardName: 'Switch', setCode: '30C', localId: '127' },
  })
);
check(
  'slashless promo (MEP 097) matches by set + base number',
  detectionMatchesEntry(entryArticuno, { at: 1, name: 'Articuno', number: '097', edition: 'MEP' })
);
check(
  'energy card with longer PT name matches by set + number',
  detectionMatchesEntry(entryPsiquica, {
    at: 1,
    name: 'Energia Psíquica Básica',
    number: '005',
    edition: 'MEE',
    tcgdex: { status: 'found', cardName: 'Psychic Energy', setCode: 'MEE', localId: '005' },
  })
);
check(
  'name match without set code still accepts same number',
  detectionMatchesEntry(entryTorkoal, { at: 1, name: 'Torkoal', number: '022/103', edition: null })
);
check(
  'wrong card is rejected',
  !detectionMatchesEntry(entryTorkoal, { at: 1, name: 'Tauros', number: '077/103', edition: 'DLR' })
);
check(
  'same number in another set is rejected when both editions are known',
  !detectionMatchesEntry(entryTorkoal, { at: 1, name: 'Torkoal', number: '022/103', edition: 'SVI' })
);
check(
  'name tolerance handles "Energia de Metal Básica" vs "Energia de Metal"',
  namesLikelySame('Energia de Metal Básica', 'Energia de Metal') &&
    namesLikelySame('Energia de Metal Básica', 'Energia de Metal Básica')
);
check('different names are not likely same', !namesLikelySame('Torkoal', 'Tauros'));

// Sequence evaluation: LIVE entries are skipped, duplicates become extras, order is respected.
const gabarito = [
  { ordem: 1, nome: 'Torkoal', colecao: 'DLR', numero: '022/103' },
  { ordem: 2, nome: 'Carta de código (LIVE)', colecao: null, numero: null },
  { ordem: 3, nome: 'Lanterna de Aventura', colecao: 'DLR', numero: '090/103' },
  { ordem: 4, nome: 'Torkoal', colecao: 'DLR', numero: '022/103' },
];
const torkoal = (at) => ({ at, name: 'Torkoal', number: '022/103', edition: 'DLR' });
const lanterna = (at) => ({ at, name: 'Lanterna de Aventura', number: '090/103', edition: 'DLR' });
const clean = evaluateGabarito(gabarito, [torkoal(1), lanterna(2), torkoal(3)]);
check('clean sequence passes (LIVE skipped, repeated card matches)', clean.pass && clean.matchedCount === 3);
check('clean sequence has no extras', clean.extras.length === 0);

const noisy = evaluateGabarito(gabarito, [
  torkoal(1),
  torkoal(2), // duplicate while still in view
  { at: 3, name: 'Tauros', number: '077/103', edition: 'DLR' },
  lanterna(4),
  torkoal(5),
]);
check('noisy sequence still matches the 3 expected cards', noisy.matchedCount === 3);
check('noisy sequence lists 2 extras', noisy.extras.length === 2);
check('noisy sequence fails strict pass', noisy.pass === false);

const missing = evaluateGabarito(gabarito, [torkoal(1), torkoal(3)]);
check('missing middle card reported', missing.matchedCount === 2 && missing.items.some((item) => !item.matched));

const outOfOrder = evaluateGabarito(gabarito, [lanterna(1), torkoal(2), torkoal(3)]);
check('out-of-order detection marks skipped card missing', outOfOrder.items.some((item) => item.ordem === 1 && !item.matched) && outOfOrder.matchedCount === 2);

if (failures > 0) {
  console.error(`\n${failures} gabarito check(s) failed`);
  process.exit(1);
}
console.log('\nAll gabarito checks passed');
