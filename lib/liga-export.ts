// CSV export in the LigaPokémon inventory import/export spreadsheet layout.
//
// The app cannot inspect or measure card condition (scratches, dents, wear, humidity...),
// so every exported row is always written as NM (Near Mint). The user is responsible for
// reviewing/adjusting the condition before using the file anywhere else.
import type { Card } from './db';
import { normalizeEditionCode, parseCardNumber } from './card-number';

export const LIGA_EXPORT_CONDITION = 'NM';
export const LIGA_EXPORT_LANGUAGE = 'PT';

const COLUMN_COUNT = 31;

const HEADER = [
  'Tipo',
  'Edição ID',
  'Edição Sigla',
  'Carta ID',
  'Número',
  'Edição',
  'Raridade',
  'Cor',
  'Nome da Carta PT',
  'Nome da Carta EN',
  'Idioma\n(DE, TW, TK, ES, FR, ID, EN, IT, JP, KO, PL, PT, PTEN, RU, TH)',
  'Qualidade\n(M, NM, SP, MP, HP, D)',
  'Quantidade Existente',
  'Quantidade Para Somar/Subtrair',
  'Preço',
  'Foil\n(0 ou 1)',
  'Assinada\n(0 ou 1)',
  'Promo\n(0 ou 1)',
  'Textless\n(0 ou 1)',
  'Alterada\n(0 ou 1)',
  'Pre Release\n(0 ou 1)',
  'Reverse Foil\n(0 ou 1)',
  'Edition One\n(0 ou 1)',
  'Shadowless\n(0 ou 1)',
  'Oversize\n(0 ou 1)',
  'Staff\n(0 ou 1)',
  'Misprint\n(0 ou 1)',
  'Shattered Holo\n(0 ou 1)',
  'Master Ball\n(0 ou 1)',
  'Pokeball Foil\n(0 ou 1)',
  'Cosmos Holo\n(0 ou 1)',
];

const XLS_COLUMNS = [
  'xls1',
  'xls4',
  'xls7',
  'xls8',
  'xls5',
  'xls9',
  'xls13',
  'xls14',
  'xls15',
  'xls6',
  'xls26',
  'xls44',
  'xls51',
  'xls69',
  'xls70',
  'xls84',
];

const INSTRUCTIONS_1 =
  '- A coluna de "Quantidade Existente" é meramente informativa.\n' +
  '- A coluna "Quantidade Para Somar/Subtrair" é para ser preenchida com a quantidade a ser somada.';

const INSTRUCTIONS_2 =
  '- Somente itens possuindo "Quantidade Para Somar/Subtrair" e "Preço" preenchidos serão inseridos.\n' +
  '- Para adicionar variações de um item, copie e cole a linha do item desejado.\n' +
  "- Ao selecionar a opção 'Subtrair do Estoque', caso o campo 'Preço' seja deixado em branco, o valor permanecerá inalterado.";

function emptyRow(): string[] {
  return new Array<string>(COLUMN_COUNT).fill('');
}

function csvCell(value: string): string {
  if (/[",\r\n]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

function csvRow(cells: string[]): string {
  return cells.map(csvCell).join(',');
}

function headerRows(): string[] {
  const blank1 = emptyRow();
  const info1 = emptyRow();
  info1[4] = INSTRUCTIONS_1;
  const blank2 = emptyRow();
  const info2 = emptyRow();
  info2[4] = INSTRUCTIONS_2;
  const xls = emptyRow();
  XLS_COLUMNS.forEach((label, index) => {
    xls[15 + index] = label;
  });
  return [
    csvRow(blank1),
    csvRow(info1),
    csvRow(blank2),
    csvRow(info2),
    csvRow(xls),
    csvRow(HEADER),
  ];
}

/** Collector number without the set total (LigaPokémon stores `218`, not `218/167`). */
export function ligaCardNumber(raw: string): string {
  const parsed = parseCardNumber(raw);
  let base = (parsed?.display ?? String(raw ?? '').trim()).split('/')[0].trim();
  if (/^\d+$/.test(base)) base = base.replace(/^0+(?=\d)/, '');
  return base;
}

function ligaEditionCode(set?: string | null): string {
  const normalized = normalizeEditionCode(set);
  if (normalized) return normalized;
  const raw = String(set ?? '').trim().toUpperCase();
  if (!raw || raw === '—' || raw === '-') return '';
  // Unknown-but-plausible set codes (new releases not in the snapshot yet).
  return /^[A-Z0-9]{2,8}(?:-[A-Z0-9]{1,4})?$/.test(raw) ? raw : '';
}

function ligaEditionName(set?: string | null): string {
  if (ligaEditionCode(set)) return '';
  const raw = String(set ?? '').trim();
  return raw && raw !== '—' && raw !== '-' ? raw : '';
}

function ligaLanguage(card: Card): string {
  const raw = String(card.language ?? '').trim().toUpperCase();
  if (!raw) return LIGA_EXPORT_LANGUAGE;
  if (raw === 'PORTUGUESE' || raw === 'PORTUGUÊS') return 'PT';
  if (raw === 'ENGLISH' || raw === 'INGLÊS') return 'EN';
  return raw.length <= 5 ? raw : LIGA_EXPORT_LANGUAGE;
}

/** Builds one CSV data row (31 columns) for a card, always as NM. */
export function ligaPokemonRow(card: Card): string[] {
  const quantity = Math.max(1, Math.trunc(Number(card.quantity) || 1));
  const primaryPrice = Number(card.price);
  const price = primaryPrice > 0 ? primaryPrice : Number(card.priceNM);
  const row = emptyRow();
  row[0] = '2'; // card (not sealed product)
  row[1] = '';
  row[2] = ligaEditionCode(card.set);
  row[3] = '';
  row[4] = ligaCardNumber(card.number);
  row[5] = ligaEditionName(card.set);
  row[6] = String(card.rarity ?? '').trim();
  row[7] = '';
  row[8] = String(card.name ?? '').trim();
  row[9] = String(card.name ?? '').trim();
  row[10] = ligaLanguage(card);
  row[11] = LIGA_EXPORT_CONDITION;
  row[12] = String(quantity);
  row[13] = String(quantity);
  row[14] = Number.isFinite(price) && price > 0 ? price.toFixed(2) : '';
  // Boolean flags stay blank when false, like the LigaPokémon export sample.
  for (let i = 15; i < COLUMN_COUNT; i += 1) row[i] = '';
  if (card.foil) row[15] = '1';
  return row;
}

/** Complete CSV text (UTF-8 BOM + template header + one row per card). */
export function buildLigaPokemonCsv(cards: Card[]): string {
  const lines = [...headerRows(), ...cards.map((card) => csvRow(ligaPokemonRow(card)))];
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

/** Safe file name for a collection, e.g. `inventario-liga-pokemon-2026-12-28-1530.csv`. */
export function ligaExportFilename(collectionName: string, now = new Date()): string {
  const slug = String(collectionName ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
  return `inventario-${slug || 'colecao'}-${stamp}.csv`;
}
