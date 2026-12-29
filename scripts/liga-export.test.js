// Offline checks for the LigaPokémon inventory CSV export (no test runner needed).
// Run with `./scripts/check-ocr.sh` (sets OCR_BUILD_DIR to the compiled lib).
const path = require('path');

const dir = process.env.OCR_BUILD_DIR;
if (!dir) {
  console.error('Set OCR_BUILD_DIR to the folder with the compiled liga-export.js (use ./scripts/check-ocr.sh).');
  process.exit(2);
}

const {
  buildLigaPokemonCsv,
  ligaCardNumber,
  ligaExportFilename,
  ligaPokemonRow,
} = require(path.join(dir, 'liga-export'));

let failures = 0;
const check = (label, condition) => {
  if (!condition) {
    failures += 1;
    console.error(`FAIL liga-export: ${label}`);
  } else {
    console.log(`ok   liga-export: ${label}`);
  }
};

// Minimal CSV row parser for the test rows (handles quotes and escaped quotes).
function parseCsvRow(line) {
  const cells = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else if (ch === '"') {
        quoted = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ',') {
      cells.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur);
  return cells;
}

const baseCard = {
  id: 'Kiran-218-167',
  name: 'Kiran',
  number: '218/167',
  set: 'TWM',
  quantity: 2,
  price: 100,
  priceNM: 90,
  language: 'PT',
  createdAt: '2026-12-28T12:00:00.000Z',
};

const row = ligaPokemonRow(baseCard);
check('card row has 31 columns', row.length === 31);
check('Tipo is 2', row[0] === '2');
check('edition code goes in Edição Sigla', row[2] === 'TWM' && row[5] === '');
check('number drops the set total', row[4] === '218');
check('PT and EN names are filled', row[8] === 'Kiran' && row[9] === 'Kiran');
check('language defaults to PT', row[10] === 'PT');
check('condition is always NM', row[11] === 'NM');
check('quantity fills existing and sum columns', row[12] === '2' && row[13] === '2');
check('price uses dot and two decimals', row[14] === '100.00');
check('flags are blank when false', row.slice(15).every((v) => v === ''));

const noPrice = ligaPokemonRow({ ...baseCard, price: undefined, priceNM: 59.92, quantity: 1, language: undefined });
check('priceNM fallback is used', noPrice[14] === '59.92');
check('language defaults to PT when missing', noPrice[10] === 'PT');
check('quantity 1 fills both quantity columns', noPrice[12] === '1' && noPrice[13] === '1');

const noPriceAtAll = ligaPokemonRow({ ...baseCard, price: undefined, priceNM: undefined });
check('missing price leaves the cell blank', noPriceAtAll[14] === '');

const foil = ligaPokemonRow({ ...baseCard, foil: true, language: 'English' });
check('foil sets the Foil flag only', foil[15] === '1' && foil.slice(16).every((v) => v === ''));
check('English language becomes EN', foil[10] === 'EN');

const namedSet = ligaPokemonRow({ ...baseCard, set: 'Máscaras do Crepúsculo', number: '004/102', rarity: 'Ilustração Rara Especial' });
check('set name goes in Edição when the set is not a code', namedSet[5] === 'Máscaras do Crepúsculo' && namedSet[2] === '');
check('number strips leading zeros', namedSet[4] === '4');
check('rarity is copied', namedSet[6] === 'Ilustração Rara Especial');

check('set alias SVI becomes SV1', ligaPokemonRow({ ...baseCard, set: 'SVI' })[2] === 'SV1');
check('slashless promo number stays as printed', ligaCardNumber('098') === '98');
check('prefixed number keeps its prefix', ligaCardNumber('TG05/TG30') === 'TG05');
check('unknown edition code is kept', ligaPokemonRow({ ...baseCard, set: 'ZZZ' })[2] === 'ZZZ');

const csv = buildLigaPokemonCsv([baseCard, { ...baseCard, name: 'Ogerpon, "Máscara"', foil: true }]);
check('CSV starts with UTF-8 BOM', csv.charCodeAt(0) === 0xfeff);
check(
  'CSV uses CRLF record endings (LF only inside quoted cells)',
  csv.includes('\r\n') && csv.endsWith('\r\n') && !/\r(?!\n)/.test(csv)
);

const lines = csv.slice(1).split('\r\n');
const headerRows = lines.slice(0, 6);
const dataLines = lines.slice(6).filter((l) => l !== '');
check('template has 6 header rows', headerRows.length === 6);
check('blank first row has 31 empty cells', parseCsvRow(headerRows[0]).every((v) => v === '') && parseCsvRow(headerRows[0]).length === 31);
const info1 = parseCsvRow(headerRows[1]);
check(
  'first instruction row is in column 5',
  info1[4].includes('"Quantidade Existente" é meramente informativa') && info1[4].includes('Quantidade Para Somar/Subtrair')
);
check('third row is blank', parseCsvRow(headerRows[2]).every((v) => v === ''));
const info2 = parseCsvRow(headerRows[3]);
check('second instruction row is in column 5', info2[4].includes('Somente itens possuindo') && info2[4].includes('Subtrair do Estoque'));
const xls = parseCsvRow(headerRows[4]);
check(
  'xls mapping row starts at column 16',
  xls[15] === 'xls1' && xls[30] === 'xls84' && xls.slice(0, 15).every((v) => v === '')
);
const header = parseCsvRow(headerRows[5]);
check('header row has 31 named columns', header.length === 31 && header[0] === 'Tipo' && header[30].startsWith('Cosmos Holo'));
check('header keeps multiline labels', header[10].startsWith('Idioma\n') && header[11].startsWith('Qualidade\n'));

check('one CSV row per card', dataLines.length === 2);
const firstData = parseCsvRow(dataLines[0]);
check('generated data row matches expected fields', firstData.length === 31 && firstData[0] === '2' && firstData[2] === 'TWM' && firstData[4] === '218' && firstData[11] === 'NM' && firstData[14] === '100.00');
check('quotes and commas in names are escaped', dataLines[1].includes('"Ogerpon, ""Máscara"""'));
check('all exported cards are NM', parseCsvRow(dataLines[1])[11] === 'NM');

check(
  'file name is sanitized and timestamped',
  ligaExportFilename('Minhas Cartas Raras!', new Date(2026, 11, 28, 15, 5)) === 'inventario-minhas-cartas-raras-2026-12-28-1505.csv'
);
check(
  'empty collection name falls back to colecao',
  ligaExportFilename('', new Date(2026, 0, 2, 3, 4)) === 'inventario-colecao-2026-01-02-0304.csv'
);

if (failures > 0) {
  console.error(`\n${failures} liga-export check(s) failed`);
  process.exit(1);
}
console.log('\nAll liga-export checks passed');
