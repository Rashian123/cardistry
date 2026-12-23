// OCR parser regression fixtures (no test runner needed).
// Run with `./scripts/check-ocr.sh` — it compiles lib/*.ts to JS and then executes this file.
const path = require('path');

const dir = process.env.OCR_BUILD_DIR;
if (!dir) {
  console.error('Set OCR_BUILD_DIR to the folder with the compiled ocr.js/scan-engine.js (use ./scripts/check-ocr.sh).');
  process.exit(2);
}

const { parseCardLines } = require(path.join(dir, 'ocr'));
const { CardScanTracker } = require(path.join(dir, 'scan-engine'));

// The card sits in the middle of the camera frame (like the 63:88 overlay), so its
// bounding boxes are expressed relative to the whole image. This is what broke
// auto-scan before `normalizeToTextExtent`.
const CARD = { x: 0.09, y: 0.18, w: 0.82, h: 0.64 };
const line = (text, x, y, w, h) => ({
  text,
  x: CARD.x + x * CARD.w,
  y: CARD.y + y * CARD.h,
  width: w * CARD.w,
  height: h * CARD.h,
});
// Raw image-space line (for fixtures captured verbatim from the device [OCR] log).
const rawLine = (text, x, y, w, h) => ({ text, x, y, width: w, height: h });

const fixtures = [
  {
    label: 'Charizard base set',
    lines: [
      line('Charizard', 0.1, 0.04, 0.35, 0.045),
      line('120 HP', 0.7, 0.045, 0.18, 0.03),
      line('Evolves from Charmeleon', 0.1, 0.01, 0.3, 0.015),
      line('Energy Burn', 0.2, 0.55, 0.3, 0.03),
      line('Fire Spin', 0.15, 0.68, 0.25, 0.03),
      line('100', 0.8, 0.68, 0.08, 0.03),
      line('weakness', 0.08, 0.85, 0.15, 0.015),
      line('Illus. Mitsuhiro Arita', 0.08, 0.93, 0.3, 0.015),
      line('4/102 *', 0.8, 0.94, 0.12, 0.016),
    ],
    expect: {
      name: 'Charizard',
      number: '004/102',
      edition: null,
      hp: 120,
      stage: null,
      evolveFrom: 'Charmeleon',
      illustrator: 'Mitsuhiro Arita',
    },
  },
  {
    label: 'Scarlet & Violet (number bottom-left)',
    lines: [
      line('BASIC', 0.06, 0.03, 0.1, 0.018),
      line('Pikachu ex', 0.12, 0.05, 0.4, 0.045),
      line('HP 200', 0.7, 0.05, 0.2, 0.035),
      line('Thunderbolt', 0.2, 0.65, 0.3, 0.03),
      line('200', 0.82, 0.65, 0.08, 0.03),
      line('weakness', 0.08, 0.88, 0.12, 0.014),
      line('G SVI EN 057/198', 0.05, 0.955, 0.25, 0.014),
    ],
    expect: { name: 'Pikachu ex', number: '057/198', edition: 'SV1', hp: 200, stage: 'basic' },
  },
  {
    label: 'MEP Zapdos 098 (no set total)',
    lines: [
      line('BASIC', 0.06, 0.03, 0.1, 0.018),
      line('Zapdos', 0.12, 0.05, 0.3, 0.045),
      line('HP 120', 0.7, 0.05, 0.2, 0.035),
      line('Thunder', 0.2, 0.65, 0.3, 0.03),
      line('weakness', 0.08, 0.88, 0.12, 0.014),
      line('I MEP EN 098', 0.05, 0.955, 0.2, 0.014),
    ],
    expect: { name: 'Zapdos', number: '098', edition: 'MEP', hp: 120, stage: 'basic' },
  },
  {
    label: 'SWSH promo (slashless bottom-right)',
    lines: [
      line('Pikachu V', 0.12, 0.05, 0.35, 0.045),
      line('HP 190', 0.7, 0.05, 0.2, 0.035),
      line('Pika Ball', 0.2, 0.6, 0.3, 0.03),
      line('SWSH061', 0.82, 0.955, 0.12, 0.014),
    ],
    expect: { name: 'Pikachu V', number: 'SWSH061', edition: null },
  },
  // --- bottom-left metadata (set code + language + number) as ML Kit really returns it ---
  {
    label: 'MEP 079 lowercase metadata',
    lines: [
      line('BASIC', 0.06, 0.03, 0.1, 0.018),
      line('Charmeleon', 0.12, 0.05, 0.32, 0.045),
      line('HP 90', 0.7, 0.05, 0.2, 0.035),
      line('Ember', 0.2, 0.65, 0.3, 0.03),
      line('weakness', 0.08, 0.88, 0.12, 0.014),
      line('mep en 079', 0.05, 0.955, 0.22, 0.014),
    ],
    expect: { name: 'Charmeleon', number: '079', edition: 'MEP' },
  },
  {
    label: 'MEP EN O79 (digit confusion in metadata number)',
    lines: [
      line('Charmeleon', 0.12, 0.05, 0.32, 0.045),
      line('HP 90', 0.7, 0.05, 0.2, 0.035),
      line('Ember', 0.2, 0.65, 0.3, 0.03),
      line('MEP EN O79', 0.05, 0.955, 0.22, 0.014),
    ],
    expect: { name: 'Charmeleon', number: '079', edition: 'MEP' },
  },
  {
    label: 'MEPEN079 glued metadata',
    lines: [
      line('Charmeleon', 0.12, 0.05, 0.32, 0.045),
      line('HP 90', 0.7, 0.05, 0.2, 0.035),
      line('Ember', 0.2, 0.65, 0.3, 0.03),
      line('MEPEN079', 0.05, 0.955, 0.16, 0.014),
    ],
    expect: { name: 'Charmeleon', number: '079', edition: 'MEP' },
  },
  {
    label: 'MEP EN 079 with stray symbol',
    lines: [
      line('Charmeleon', 0.12, 0.05, 0.32, 0.045),
      line('HP 90', 0.7, 0.05, 0.2, 0.035),
      line('Ember', 0.2, 0.65, 0.3, 0.03),
      line('\u2666MEP EN 079', 0.05, 0.955, 0.22, 0.014),
    ],
    expect: { name: 'Charmeleon', number: '079', edition: 'MEP' },
  },
  {
    label: 'MEP 079 without language token',
    lines: [
      line('Charmeleon', 0.12, 0.05, 0.32, 0.045),
      line('HP 90', 0.7, 0.05, 0.2, 0.035),
      line('Ember', 0.2, 0.65, 0.3, 0.03),
      line('MEP 079', 0.05, 0.955, 0.14, 0.014),
    ],
    expect: { name: 'Charmeleon', number: '079', edition: 'MEP' },
  },
  {
    label: 'MEP EN and 079 on separate lines',
    lines: [
      line('Charmeleon', 0.12, 0.05, 0.32, 0.045),
      line('HP 90', 0.7, 0.05, 0.2, 0.035),
      line('Ember', 0.2, 0.65, 0.3, 0.03),
      line('MEP EN', 0.05, 0.955, 0.1, 0.014),
      line('079', 0.18, 0.955, 0.04, 0.014),
    ],
    expect: { name: 'Charmeleon', number: '079', edition: 'MEP' },
  },
  {
    label: 'MEP alone on a line + 079 bottom-left',
    lines: [
      line('Charmeleon', 0.12, 0.05, 0.32, 0.045),
      line('HP 90', 0.7, 0.05, 0.2, 0.035),
      line('Ember', 0.2, 0.65, 0.3, 0.03),
      line('MEP', 0.05, 0.95, 0.04, 0.014),
      line('079', 0.05, 0.975, 0.04, 0.014),
    ],
    expect: { name: 'Charmeleon', number: '079', edition: 'MEP' },
  },
  {
    label: 'unknown code-like token is still accepted (new edition)',
    lines: [
      line('Charmeleon', 0.12, 0.05, 0.32, 0.045),
      line('HP 90', 0.7, 0.05, 0.2, 0.035),
      line('Ember', 0.2, 0.65, 0.3, 0.03),
      line('ZZZ EN 079', 0.05, 0.955, 0.22, 0.014),
    ],
    expect: { name: 'Charmeleon', number: '079', edition: 'ZZZ' },
  },
  {
    label: 'Portuguese prose never becomes an edition ("mais de 1", "em 2")',
    lines: [
      line('Charizard', 0.12, 0.05, 0.4, 0.045),
      line('HP 330', 0.7, 0.05, 0.2, 0.035),
      line('Se este Pokemon for nocauteado, pegue mais de 1 Premio.', 0.08, 0.84, 0.55, 0.02),
      line('em 2 deles', 0.06, 0.9, 0.16, 0.016),
      line('4/102', 0.82, 0.95, 0.1, 0.014),
    ],
    expect: { name: 'Charizard', number: '004/102', edition: null },
  },
  {
    // Real ML Kit output captured on device for MEP 096 Moltres: the printed "MEP EN 096"
    // came back as "D MEPE 096" (regulation mark "D" + language swallowed into the code).
    label: 'MEP 096 Moltres real OCR (MEPE -> MEP)',
    lines: [
      line('120', 0.78, 0.045, 0.07, 0.026),
      line('Moltres', 0.15, 0.045, 0.32, 0.045),
      line('BÁSICO', 0.05, 0.03, 0.1, 0.018),
      line('Asas Abrasadoras', 0.2, 0.55, 0.34, 0.03),
      line('130', 0.8, 0.55, 0.08, 0.03),
      line('Uma vez durante o seu turno, se você tiver Articuno e', 0.15, 0.62, 0.68, 0.02),
      line('Zapdos em jogo, você poderá usar esta Habilidade.', 0.15, 0.65, 0.68, 0.02),
      line('Fraqueza x2 Resistência', 0.06, 0.86, 0.3, 0.016),
      line('D MEPE 096', 0.06, 0.955, 0.2, 0.015),
    ],
    expect: { name: 'Moltres', number: '096', edition: 'MEP', hp: 120 },
  },
  {
    label: 'MEPE EN 079 (language torn but present)',
    lines: [
      line('Charmeleon', 0.12, 0.05, 0.32, 0.045),
      line('HP 90', 0.7, 0.05, 0.2, 0.035),
      line('Ember', 0.2, 0.65, 0.3, 0.03),
      line('MEPE EN 079', 0.05, 0.955, 0.22, 0.014),
    ],
    expect: { name: 'Charmeleon', number: '079', edition: 'MEP' },
  },
  {
    label: 'PAL EN 001/193 lowercase (printed code mapped to MYP SV2)',
    lines: [
      line('Hoppip', 0.12, 0.05, 0.3, 0.045),
      line('HP 50', 0.7, 0.05, 0.2, 0.035),
      line('Splashing Dodge', 0.2, 0.65, 0.34, 0.03),
      line('pal en 001/193', 0.05, 0.955, 0.25, 0.014),
    ],
    expect: { name: 'Hoppip', number: '001/193', edition: 'SV2' },
  },
  {
    // Real ML Kit output captured on device for a modern card (Sableye, Delta Reign 060/103):
    // "O DLRn o6o/103 O" -> code DLR with noise glued, number with o->0 at bottom-left.
    label: 'DLR 060/103 real OCR (noisy code + lowercase slash number)',
    lines: [
      line('„80', 0.65, 0.24, 0.07, 0.029),
      line('Sableye', 0.36, 0.23, 0.2, 0.03),
      line('BÁSICO', 0.27, 0.23, 0.07, 0.013),
      line('Ludibriar', 0.43, 0.51, 0.2, 0.02),
      line('Revele as 5 cartas de cima do baralho do seu oponente.', 0.3, 0.53, 0.6, 0.013),
      line('Coloque 5 contadores de dano em 1 dos Pokémon do seu', 0.31, 0.64, 0.6, 0.02),
      line('Fraqueza *2 | Resistência', 0.29, 0.68, 0.45, 0.016),
      line('Ilus. Shinji Kondo', 0.29, 0.72, 0.2, 0.011),
      line('Ela se esconde na escuridão das cavernas. Sua dieta de', 0.44, 0.71, 0.5, 0.012),
      line('gemas transformou seus olhos em pedras preciosas.', 0.45, 0.73, 0.5, 0.012),
      line('2026 Pokémon/Nintendo/Creatures/GAME FREAK', 0.42, 0.75, 0.5, 0.009),
      line('O DLRn o6o/103 O', 0.29, 0.73, 0.26, 0.017),
    ],
    expect: { name: 'Sableye', number: '060/103', edition: 'DLR', hp: 80, stage: 'basic' },
  },
  {
    label: 'DLR 060/103 real OCR (glued ODLR + slash lost)',
    lines: [
      line('„80', 0.65, 0.24, 0.07, 0.029),
      line('Sableye', 0.36, 0.23, 0.2, 0.03),
      line('BÁSICO', 0.27, 0.23, 0.07, 0.013),
      line('Ludibriar', 0.43, 0.51, 0.2, 0.02),
      line('Coloque 5 contadores de dano em 1 dos Pokémon do seu', 0.31, 0.64, 0.6, 0.02),
      line('Fraqueza *2 | Resistência', 0.29, 0.68, 0.45, 0.016),
      line('Ilus. Shinji Kondo', 0.29, 0.72, 0.2, 0.011),
      line('2026 Pokémon/Nintendo/Creatures/GAME FREAK', 0.42, 0.75, 0.5, 0.009),
      line('ODLR O6o 103O', 0.29, 0.73, 0.26, 0.017),
    ],
    expect: { name: 'Sableye', number: '060/103', edition: 'DLR', hp: 80, stage: 'basic' },
  },
  {
    // Real full-frame OCR: "DURn" is DLR misread, but the slash number still resolves
    // Swablu 081/103 by name search (the edition is not needed when the number has a total).
    label: 'Swablu 081/103 real OCR (garbled DURn code, slash number intact)',
    lines: [
      line('50*', 0.64, 0.27, 0.07, 0.024),
      line('Swablu', 0.36, 0.27, 0.2, 0.023),
      line('ÁSICO', 0.28, 0.27, 0.07, 0.012),
      line('N0333 Pokémon Pássaro de Algodão Altura: 0,4 m Peso 1,2 kg', 0.36, 0.48, 0.5, 0.008),
      line('Zoar', 0.42, 0.54, 0.1, 0.017),
      line('Troque este Pokémon por 1 dos seus Pokémon no Banco.', 0.31, 0.56, 0.55, 0.013),
      line('Bicada', 0.42, 0.59, 0.12, 0.017),
      line('20', 0.66, 0.6, 0.04, 0.017),
      line('Fraqueza x2 Resistência', 0.3, 0.66, 0.4, 0.01),
      line('Ilus. Shinji Kondo', 0.3, 0.68, 0.2, 0.012),
      line('2026 Pokémon/Nintendo/Creatures/GAME FREAK', 0.42, 0.71, 0.5, 0.008),
      line('O DURn 081/103 O', 0.31, 0.69, 0.26, 0.017),
    ],
    expect: { name: 'Swablu', number: '081/103', edition: null, stage: 'basic', hp: 50 },
  },
  {
    // Partial OCR (only title + attacks read): attack damage "20" must not be taken as
    // the collector number and trigger a lookup/add.
    label: 'partial OCR: attack damage "20" is not a collector number',
    lines: [
      line('„50+', 0.47, 0.21, 0.07, 0.028),
      line('Swablu', 0.22, 0.21, 0.2, 0.023),
      line('Zoar', 0.3, 0.48, 0.1, 0.016),
      line('Troque este Pokémon por 1 dos seus Pokémon no Banco', 0.18, 0.49, 0.55, 0.028),
      line('20', 0.54, 0.53, 0.04, 0.017),
      line('Bicada', 0.3, 0.54, 0.12, 0.019),
    ],
    expect: { name: 'Swablu', number: null, edition: null },
  },
  {
    label: 'structured fields in Portuguese (Estágio 2, Ilus.)',
    lines: [
      line('Estágio 2', 0.06, 0.03, 0.12, 0.018),
      line('Charizard', 0.12, 0.05, 0.4, 0.045),
      line('PS 330', 0.7, 0.045, 0.18, 0.03),
      line('Evolui de Charmeleon', 0.1, 0.01, 0.3, 0.015),
      line('Vórtice Explosivo', 0.15, 0.68, 0.3, 0.03),
      line('Ilus. PLANETA Mochizuki', 0.08, 0.93, 0.3, 0.015),
      line('4/102', 0.8, 0.94, 0.1, 0.014),
    ],
    expect: {
      name: 'Charizard',
      number: '004/102',
      edition: null,
      hp: 330,
      stage: 'stage2',
      evolveFrom: 'Charmeleon',
      illustrator: 'PLANETA Mochizuki',
    },
  },
  {
    label: 'card total still parsed (no regression)',
    lines: [
      line('Pikachu ex', 0.12, 0.05, 0.36, 0.045),
      line('HP 200', 0.7, 0.05, 0.2, 0.035),
      line('Thunderbolt', 0.2, 0.65, 0.3, 0.03),
      line('G SVI EN 057/198', 0.05, 0.955, 0.25, 0.014),
    ],
    expect: { name: 'Pikachu ex', number: '057/198', edition: 'SV1' },
  },
  {
    label: 'OCR-corrupted stage labels never become card name (gásico/ásico/asico)',
    lines: [
      line('gásico', 0.06, 0.03, 0.1, 0.018),
      line('ÁSICO', 0.06, 0.05, 0.1, 0.018),
      line('asico', 0.06, 0.07, 0.1, 0.018),
      line('báslco', 0.06, 0.09, 0.1, 0.018),
      line('BÁS1CO', 0.06, 0.11, 0.1, 0.018),
      line('I ÁSICO', 0.06, 0.13, 0.12, 0.018),
    ],
    expect: { name: null, number: null, edition: null, stage: 'basic' },
  },
  {
    label: 'OCR-corrupted stage prefix stripped from title ("gásico Pikachu")',
    lines: [
      line('gásico Pikachu', 0.1, 0.04, 0.4, 0.04),
      line('HP 70', 0.7, 0.04, 0.18, 0.03),
      line('I MEP EN 098', 0.05, 0.955, 0.2, 0.014),
    ],
    expect: { name: 'Pikachu', number: '098', edition: 'MEP' },
  },
  {
    label: 'OCR-corrupted Estágio/Stage labels rejected and parsed as stage',
    lines: [
      line('Stagio 2', 0.06, 0.03, 0.12, 0.018),
      line('Charizard', 0.12, 0.05, 0.4, 0.045),
      line('PS 330', 0.7, 0.045, 0.18, 0.03),
      line('4/102', 0.8, 0.94, 0.1, 0.014),
    ],
    expect: { name: 'Charizard', number: '004/102', edition: null, stage: 'stage2' },
  },
  {
    // Real leaks seen in the debug video: corrupted "BÁSICO" merged with the title.
    label: 'OCR-corrupted stage prefix SÁSICO stripped from title',
    lines: [
      line('SÁSICO Swablu', 0.2, 0.25, 0.3, 0.03),
      line('50*', 0.64, 0.27, 0.07, 0.024),
      line('O DLR 081/103', 0.3, 0.73, 0.26, 0.017),
    ],
    expect: { name: 'Swablu', number: '081/103', edition: 'DLR', hp: 50, stage: 'basic' },
  },
  {
    label: 'OCR-corrupted stage prefix I ÁSICO / D BÁSICO stripped from title',
    lines: [
      line('I ÁSICO Swablu', 0.2, 0.25, 0.3, 0.03),
      line('50*', 0.64, 0.27, 0.07, 0.024),
      line('O DLR 081/103', 0.3, 0.73, 0.26, 0.017),
    ],
    expect: { name: 'Swablu', number: '081/103', edition: 'DLR', hp: 50, stage: 'basic' },
  },
  {
    label: 'OCR-corrupted stage prefix BÁSI CO (split word) stripped from title',
    lines: [
      line('BÁSI CO Swablu', 0.2, 0.25, 0.3, 0.03),
      line('50*', 0.64, 0.27, 0.07, 0.024),
      line('O DLR 081/103', 0.3, 0.73, 0.26, 0.017),
    ],
    expect: { name: 'Swablu', number: '081/103', edition: 'DLR', hp: 50, stage: 'basic' },
  },
  {
    label: 'OCR-corrupted stage prefix BÁ SICO (split word) stripped from title',
    lines: [
      line('BÁ SICO Swablu', 0.2, 0.25, 0.3, 0.03),
      line('50*', 0.64, 0.27, 0.07, 0.024),
      line('O DLR 081/103', 0.3, 0.73, 0.26, 0.017),
    ],
    expect: { name: 'Swablu', number: '081/103', edition: 'DLR', hp: 50, stage: 'basic' },
  },
  {
    label: 'OCR-corrupted D BÁSICO prefix stripped from title',
    lines: [
      line('D BÁSICO Swablu', 0.2, 0.25, 0.3, 0.03),
      line('50*', 0.64, 0.27, 0.07, 0.024),
      line('O DLR 081/103', 0.3, 0.73, 0.26, 0.017),
    ],
    expect: { name: 'Swablu', number: '081/103', edition: 'DLR', hp: 50, stage: 'basic' },
  },
  {
    // Real debug frame: Rotom 034/103 read with total "1030" (TCGdex rejects it by
    // set cardCount, and the MYP name lookup falls back to base number + edition).
    label: 'Rotom 034/1030 real OCR keeps total for catalog validation',
    lines: [
      line('„90', 0.65, 0.24, 0.07, 0.029),
      line('Rotom', 0.36, 0.23, 0.2, 0.03),
      line('BÁSICO', 0.27, 0.23, 0.07, 0.013),
      line('Choque', 0.43, 0.51, 0.2, 0.02),
      line('O DLR 034/1030', 0.29, 0.73, 0.26, 0.017),
    ],
    expect: { name: 'Rotom', number: '034/1030', edition: 'DLR', hp: 90, stage: 'basic' },
  },
  {
    label: 'attack name is not chosen over the real title',
    lines: [
      line('Growlithe', 0.2, 0.24, 0.2, 0.03),
      line('Rugido', 0.43, 0.51, 0.15, 0.02),
      line('Chama', 0.43, 0.62, 0.15, 0.02),
      line('O DLR 018/103', 0.29, 0.73, 0.26, 0.017),
    ],
    expect: { name: 'Growlithe', number: '018/103', edition: 'DLR' },
  },
  {
    label: 'loose HP 120 without HP/PS letters in top-right',
    lines: [
      line('Charizard', 0.1, 0.05, 0.4, 0.045),
      line('120', 0.78, 0.045, 0.07, 0.026),
      line('4/102', 0.8, 0.94, 0.1, 0.014),
    ],
    expect: { name: 'Charizard', number: '004/102', edition: null, hp: 120 },
  },
  {
    label: 'PT-BR trainer label "Apoiador" is never a card title',
    lines: [
      line('Apoiador', 0.08, 0.04, 0.2, 0.025),
      line('Ordem da Chefia', 0.1, 0.08, 0.4, 0.04),
      line('SV2 172/193', 0.05, 0.955, 0.22, 0.014),
    ],
    expect: { name: 'Ordem da Chefia', number: '172/193', edition: 'SV2' },
  },
  {
    // Real device leak: Kommo-o read with attack damage "170" on the attack row (no
    // bottom metadata recognized) triggered a bogus slashless number lookup.
    label: 'attack damage 170 is not a collector number',
    lines: [
      line('170', 0.65, 0.24, 0.07, 0.029),
      line('Kommo-o', 0.36, 0.23, 0.25, 0.03),
      line('BÁSICO', 0.27, 0.23, 0.07, 0.013),
      line('Habilidade', 0.43, 0.42, 0.2, 0.02),
      line('Martelada', 0.43, 0.63, 0.2, 0.02),
      line('170', 0.72, 0.63, 0.05, 0.02),
      line('Fraqueza x2 Resistência', 0.29, 0.72, 0.45, 0.016),
      line('Ele ataca com força.', 0.44, 0.78, 0.5, 0.012),
    ],
    expect: { name: 'Kommo-o', number: null, edition: null, hp: 170, stage: 'basic' },
  },
  {
    // Real device leak: Drowzee weakness/resistance row read as "Resistência -30" was
    // taken as collector number "30".
    label: 'weakness/resistance value -30 is not a collector number',
    lines: [
      line('„80', 0.65, 0.24, 0.07, 0.029),
      line('Drowzee', 0.36, 0.23, 0.2, 0.03),
      line('BÁSICO', 0.27, 0.23, 0.07, 0.013),
      line('Pancada', 0.43, 0.51, 0.2, 0.02),
      line('20', 0.72, 0.51, 0.05, 0.02),
      line('Fraqueza x2', 0.29, 0.66, 0.15, 0.016),
      line('Resistência -30', 0.42, 0.66, 0.18, 0.016),
      line('Ela se esconde na escuridão das cavernas.', 0.44, 0.71, 0.5, 0.012),
    ],
    expect: { name: 'Drowzee', number: null, edition: null, hp: 80, stage: 'basic' },
  },
  {
    label: 'bare 3-digit promo number at the bottom-right still works',
    lines: [
      line('Charmeleon', 0.12, 0.05, 0.32, 0.045),
      line('HP 90', 0.7, 0.05, 0.2, 0.035),
      line('Ember', 0.2, 0.65, 0.3, 0.03),
      line('079', 0.82, 0.955, 0.08, 0.014),
    ],
    expect: { name: 'Charmeleon', number: '079', edition: null },
  },
  {
    // Real device leak: Drowzee DLR 043/103 read with total "1030" (MYP fallback fixes
    // it by base number 043 + edition DLR).
    label: 'Drowzee 043/1030 real OCR keeps total for MYP fallback',
    lines: [
      line('„80', 0.65, 0.24, 0.07, 0.029),
      line('Drowzee', 0.36, 0.23, 0.2, 0.03),
      line('BÁSICO', 0.27, 0.23, 0.07, 0.013),
      line('Pancada', 0.43, 0.51, 0.2, 0.02),
      line('20', 0.72, 0.51, 0.05, 0.02),
      line('Fraqueza x2 Resistência -30', 0.29, 0.66, 0.45, 0.016),
      line('Ela se esconde na escuridão das cavernas.', 0.44, 0.71, 0.5, 0.012),
      line('DLR EN 043/1030', 0.29, 0.73, 0.26, 0.017),
    ],
    expect: { name: 'Drowzee', number: '043/1030', edition: 'DLR', hp: 80, stage: 'basic' },
  },
  {
    // Real device frame (metro [OCR] log).
    label: "Lycanroc JTG 085/159 glued bottom-left metadata \"DNG085/159\"",
    lines: [
      rawLine("120", 0.623, 0.278, 0.045, 0.025),
      rawLine("Lycanroc", 0.375, 0.284, 0.11, 0.022),
      rawLine("Evolui de Rockrull", 0.373, 0.308, 0.082, 0.012),
      rawLine("N0745 Pokémon Lob0 Allura 0,8 m Peso 25,0 ka", 0.403, 0.482, 0.209, 0.009),
      rawLine("Habilldade Revestimento Espinhoso", 0.349, 0.508, 0.296, 0.017),
      rawLine("Quando você jogar este Pokémon da sua mão para evoluir", 0.339, 0.527, 0.344, 0.016),
      rawLine("I dos seus Pokémon durante o seu turno, você poderå", 0.336, 0.539, 0.349, 0.016),
      rawLine("ligar até 2 cartas Energia Espinhosa da sua pilha de descarte", 0.332, 0.552, 0.351, 0.016),
      rawLine("a este Pokémon.", 0.334, 0.569, 0.099, 0.011),
      rawLine("40+", 0.669, 0.584, 0.026, 0.015),
      rawLine("Cravar Presas", 0.444, 0.588, 0.106, 0.015),
      rawLine("Este ataque causa 40 pontos de dano a mais para cada", 0.338, 0.604, 0.345, 0.016),
      rawLine("contador de dano no Pokémon Ativo do seu oponente.", 0.339, 0.616, 0.335, 0.015),
      rawLine("Recub", 0.562, 0.651, 0.021, 0.007),
      rawLine("Resistincia", 0.431, 0.651, 0.042, 0.008),
      rawLine("egarras afiactas Obedece", 0.521, 0.674, 0.112, 0.01),
      rawLine("lealente as", 0.634, 0.673, 0.058, 0.009),
      rawLine("Lycanrcataca sas pres comseus cainos", 0.494, 0.665, 0.197, 0.01),
      rawLine("Instruçôes de um", 0.494, 0.684, 0.075, 0.009),
      rawLine("Treinador em", 0.574, 0.684, 0.058, 0.009),
      rawLine("quem conia", 0.635, 0.683, 0.054, 0.008),
      rawLine("1rAME RtAK", 0.481, 0.697, 0.108, 0.007),
      rawLine("Fraquea", 0.328, 0.653, 0.039, 0.01),
      rawLine("x2", 0.387, 0.652, 0.019, 0.009),
      rawLine("tlost. Shiburingur", 0.328, 0.674, 0.065, 0.008),
      rawLine("DNG085/159 *", 0.33, 0.685, 0.098, 0.011),
    ],
    expect: { name: 'Lycanroc', number: '085/159', edition: null, hp: 120 },
  },
  {
    // Real device frame (metro [OCR] log).
    label: "Cetoddle DRI 064/182 metadata wins over copyright-line noise \"9/075\"",
    lines: [
      rawLine("1000", 0.614, 0.26, 0.062, 0.027),
      rawLine("Cetoddle", 0.361, 0.261, 0.103, 0.021),
      rawLine("BÁSICo", 0.265, 0.26, 0.062, 0.01),
      rawLine("N0974 Pokémon Dalea Terresire Altura 12 m Peso 4S.0 ka", 0.351, 0.483, 0.273, 0.007),
      rawLine("30", 0.665, 0.542, 0.017, 0.016),
      rawLine("80", 0.663, 0.587, 0.019, 0.016),
      rawLine("Tapinha", 0.407, 0.539, 0.073, 0.02),
      rawLine("Pancada Congelada", 0.41, 0.583, 0.183, 0.021),
      rawLine("Recuo", 0.544, 0.67, 0.023, 0.007),
      rawLine("Resistência", 0.398, 0.668, 0.049, 0.008),
      rawLine("Fraqueza x2", 0.283, 0.666, 0.088, 0.01),
      rawLine("Há uito tempo, deixouooceanoepass", 0.48, 0.686, 0.195, 0.011),
      rawLine("Ker muie próxima de Walmer", 0.537, 0.708, 0.146, 0.01),
      rawLine("u viver em terra irme. Esta espécie parece", 0.486, 0.697, 0.201, 0.011),
      rawLine("fust. su", 0.283, 0.691, 0.03, 0.007),
      rawLine("DRI 064/182", 0.304, 0.703, 0.074, 0.013),
      rawLine("9/075 FukemanrtendoCrealuAAE FREAK", 0.401, 0.721, 0.172, 0.007),
    ],
    expect: { name: 'Cetoddle', number: '064/182', edition: 'DRI', stage: 'basic' },
  },
  {
    // Real device frame (metro [OCR] log).
    label: "Cetoddle glued corrupted stage prefix \"DÁSICOCetoddle\"",
    lines: [
      rawLine("100", 0.628, 0.293, 0.056, 0.027),
      rawLine("DÁSICOCetoddle", 0.274, 0.286, 0.201, 0.031),
      rawLine("N0974 Pokémon lalea Terrestre Altura: 12 m Pes045,0 kg", 0.356, 0.518, 0.279, 0.007),
      rawLine("30", 0.677, 0.577, 0.016, 0.016),
      rawLine("Tapinha", 0.413, 0.574, 0.075, 0.021),
      rawLine("80", 0.674, 0.622, 0.019, 0.017),
      rawLine("* Pancada Congelada", 0.395, 0.619, 0.207, 0.023),
      rawLine("Kecus", 0.55, 0.708, 0.026, 0.007),
      rawLine("Resistência", 0.405, 0.705, 0.049, 0.009),
      rawLine("Fraqueza x2", 0.286, 0.705, 0.089, 0.01),
      rawLine("Ha muito tempo, delxau a oceaneepassou", 0.487, 0.724, 0.211, 0.01),
      rawLine("ser Ita prúxima de Wltet", 0.547, 0.746, 0.148, 0.009),
      rawLine("aviver em terra tirrie. Fsta especle parece", 0.491, 0.736, 0.208, 0.009),
      rawLine("IDRI O64/182", 0.289, 0.742, 0.097, 0.013),
      rawLine("lust. su", 0.289, 0.732, 0.031, 0.007),
      rawLine("GZS PokemonNrtndafCreatureuAMI IKEAK", 0.406, 0.76, 0.177, 0.006),
    ],
    expect: { name: 'Cetoddle', number: '064/182', edition: 'DRI', hp: 100, stage: 'basic' },
  },
  {
    // Real device frame (metro [OCR] log).
    label: "Darkrai DLR 063/103 no-slash glued metadata \"ODLR o63103\"",
    lines: [
      rawLine("120", 0.623, 0.3, 0.05, 0.024),
      rawLine("Darkrai", 0.392, 0.302, 0.08, 0.02),
      rawLine("nASICO", 0.3, 0.301, 0.058, 0.012),
      rawLine("O491 Pakéman Escurdao Total Altuta 1.5 m Psa 50,5 ka", 0.4, 0.503, 0.234, 0.008),
      rawLine("Revestimento de Sombra", 0.444, 0.546, 0.215, 0.018),
      rawLine("Procure", 0.336, 0.567, 0.045, 0.013),
      rawLine("por até 2", 0.384, 0.567, 0.055, 0.013),
      rawLine("cartas de", 0.443, 0.566, 0.053, 0.013),
      rawLine("Energla Básica no seu", 0.501, 0.565, 0.138, 0.013),
      rawLine("baralho", 0.645, 0.565, 0.041, 0.013),
      rawLine("e", 0.336, 0.58, 0.005, 0.012),
      rawLine("Jigue-asa", 0.343, 0.579, 0.064, 0.013),
      rawLine("este Pokémon. Em", 0.409, 0.579, 0.117, 0.013),
      rawLine("seguida,", 0.532, 0.579, 0.045, 0.012),
      rawLine("embaralhe o seu", 0.585, 0.578, 0.1, 0.013),
      rawLine("baralho.", 0.336, 0.591, 0.048, 0.013),
      rawLine("Cortador. de Escuridão 110", 0.442, 0.611, 0.248, 0.019),
      rawLine("Hecuo", 0.564, 0.674, 0.021, 0.007),
      rawLine("Fraqueza x2 Reslstenda", 0.327, 0.669, 0.147, 0.014),
      rawLine("Pode fazer péssoascalrem em sono proiundoe", 0.483, 0.693, 0.212, 0.008),
      rawLine("Induzir", 0.479, 0.703, 0.033, 0.009),
      rawLine("sonhos.Flca ativo em noites de lua nova.", 0.513, 0.702, 0.179, 0.01),
      rawLine("ODLR o63103", 0.33, 0.705, 0.089, 0.012),
      rawLine("e7026", 0.433, 0.721, 0.019, 0.007),
      rawLine("Pokemon/intendoCreuresAME FREAK", 0.453, 0.72, 0.137, 0.008),
    ],
    expect: { name: 'Darkrai', number: '063/103', edition: 'DLR', hp: 120, stage: 'basic' },
  },
  {
    // Real device frame (metro [OCR] log).
    label: "Altaria DLR 082/103 spaced noisy metadata \"J DLRn o82 /103 *\"",
    lines: [
      rawLine("110", 0.625, 0.299, 0.042, 0.023),
      rawLine("Altaria", 0.385, 0.299, 0.068, 0.021),
      rawLine("ESTÁGIO L", 0.303, 0.297, 0.049, 0.01),
      rawLine("Evolui de Swablu", 0.375, 0.325, 0.077, 0.011),
      rawLine("O33A Pokéman Canto Aitura 11m Pesa 206kg", 0.411, 0.502, 0.201, 0.007),
      rawLine("Hablidade Carona de Algodāo", 0.347, 0.528, 0.248, 0.016),
      rawLine("Seus Pokémon Básicos em jogo não têm Custo de", 0.33, 0.547, 0.307, 0.014),
      rawLine("Recuo.", 0.644, 0.547, 0.036, 0.012),
      rawLine("80", 0.668, 0.582, 0.017, 0.015),
      rawLine("Asa", 0.439, 0.585, 0.02, 0.014),
      rawLine("*", 0.606, 0.672, 0.003, 0.009),
      rawLine("Recuo", 0.558, 0.673, 0.022, 0.007),
      rawLine("Reséstncia-30", 0.428, 0.671, 0.088, 0.01),
      rawLine("Fraqueza 4x2", 0.318, 0.673, 0.081, 0.01),
      rawLine("le", 0.495, 0.694, 0.009, 0.009),
      rawLine("voagraciosamente pelos céus. Seu canto", 0.505, 0.692, 0.185, 0.01),
      rawLine("melódico fazcom que voce se sinta em un sonho.", 0.469, 0.702, 0.22, 0.009),
      rawLine("CusPafm/nendeiestureAME FPLAY", 0.424, 0.72, 0.161, 0.007),
      rawLine("Wust, Ahushi Furusawa", 0.319, 0.697, 0.09, 0.007),
      rawLine("J DLRn o82 /103 *", 0.325, 0.707, 0.096, 0.013),
    ],
    expect: { name: 'Altaria', number: '082/103', edition: 'DLR', hp: 110, stage: 'stage1' },
  },
];

let failures = 0;
for (const fixture of fixtures) {
  const parsed = parseCardLines(fixture.lines);
  const tracker = new CardScanTracker();
  let candidate = null;
  let frames = 0;
  let now = 1000;
  while (!candidate && frames < 10) {
    candidate = tracker.ingest(parsed, now);
    now += 150;
    frames += 1;
  }

  const problems = [];
  if (fixture.expect.number !== null && !candidate) problems.push('auto-scan did not trigger');
  if (parsed.name !== fixture.expect.name) problems.push(`name=${parsed.name}`);
  if (parsed.number !== fixture.expect.number) problems.push(`number=${parsed.number}`);
  if (parsed.edition !== fixture.expect.edition) problems.push(`edition=${parsed.edition}`);
  // Structured fields (hp/stage/evolveFrom/illustrator) are optional in each fixture's
  // `expect`; only checked when present, so older fixtures don't need updating.
  for (const field of ['hp', 'stage', 'evolveFrom', 'illustrator']) {
    if (!(field in fixture.expect)) continue;
    if (parsed[field] !== fixture.expect[field]) problems.push(`${field}=${parsed[field]}`);
  }
  // The scan-engine candidate must carry hp/stage/evolveFrom through to the caller too
  // (used to cross-check a TCGdex match without any extra request).
  if (candidate) {
    for (const field of ['hp', 'stage', 'evolveFrom']) {
      if (!(field in fixture.expect)) continue;
      if (candidate[field] !== fixture.expect[field]) problems.push(`candidate.${field}=${candidate[field]}`);
    }
  }

  if (problems.length > 0) {
    failures += 1;
    console.error(`FAIL ${fixture.label}: ${problems.join(', ')}`);
  } else {
    const shown = candidate
      ? `${candidate.name} ${candidate.number}${candidate.edition ? ` ${candidate.edition}` : ''} (${frames} frame(s))`
      : `${parsed.name} (sem número — não dispara)`;
    console.log(`ok   ${fixture.label}: ${shown}`);
  }
}

// Scan tracker behaviour: suppression by physical card (misread total / attack name as
// title) and the single-frame threshold tuned from the real debug video.
{
  const frame = (name, number, opts = {}) => ({
    name,
    nameCandidates: opts.nameCandidates ?? [name],
    nameScore: opts.nameScore ?? 90,
    number,
    edition: opts.edition ?? null,
    hp: null,
    stage: null,
    evolveFrom: null,
    illustrator: null,
    text: '',
    hasGeometry: true,
  });

  const checks = [];
  const check = (label, condition) => {
    if (!condition) {
      failures += 1;
      console.error(`FAIL tracker: ${label}`);
    } else {
      checks.push(`ok   tracker: ${label}`);
    }
  };

  // Rotom 034/103 added; next frame OCR reads the total as 034/1030 -> still suppressed.
  const tracker = new CardScanTracker();
  const first = tracker.ingest(frame('Rotom', '034/103', { edition: 'DLR' }), 1000);
  check('first frame triggers', first?.key === 'rotom|34/103');
  check('misread total suppressed', tracker.ingest(frame('Rotom', '034/1030', { edition: 'DLR' }), 1200) === null);
  // Still in view later: suppressed while the card remains in frame.
  check('same card suppressed while in view', tracker.ingest(frame('Rotom', '034/103', { edition: 'DLR' }), 2400) === null);
  check('same card still suppressed', tracker.ingest(frame('Rotom', '034/103', { edition: 'DLR' }), 3600) === null);
  // Different OCR title with the same base number while still in view = same physical
  // card, even after the post-add lockout (e.g. "Kommo-o" then "Martelada" 170).
  check(
    'attack-name title suppressed while number stays in view',
    tracker.ingest(frame('Choque', '034/103', { edition: 'DLR' }), 4800) === null
  );
  // A different card swaps in immediately and triggers.
  const next = tracker.ingest(frame('Sprigatito', '012/103', { edition: 'DLR' }), 5000);
  check('swapped card triggers immediately', next?.key === 'sprigatito|12/103');
  // After the card left the view (leaveMs), scanning it again works (adds another copy).
  const again = tracker.ingest(frame('Rotom', '034/103', { edition: 'DLR' }), 9000);
  check('card triggers again after leaving view', again?.key === 'rotom|34/103');

  // Different edition with the same base number is NOT treated as the same card.
  const tracker2 = new CardScanTracker();
  check('edition A triggers', tracker2.ingest(frame('Pikachu', '057/198', { edition: 'SVI' }), 1000)?.key === 'pikachu|57/198');
  const otherEdition = tracker2.ingest(frame('Pikachu', '057/198', { edition: 'PAL' }), 1300);
  check('same number other edition is a different card', otherEdition?.key === 'pikachu|57/198');

  // Single-frame threshold: Sableye real frames score ~64-67, so one frame is not enough
  // but two consecutive frames trigger.
  const tracker3 = new CardScanTracker();
  check('score 65 single frame waits', tracker3.ingest(frame('Sableye', '060/103', { nameScore: 65, edition: 'DLR' }), 1000) === null);
  const twoFrames = tracker3.ingest(frame('Sableye', '060/103', { nameScore: 65, edition: 'DLR' }), 1150);
  check('score 65 two frames trigger', twoFrames?.key === 'sableye|60/103');
  const tracker4 = new CardScanTracker();
  const strong = tracker4.ingest(frame('Sableye', '060/103', { nameScore: 72, edition: 'DLR' }), 1000);
  check('score 72 single frame triggers', strong?.key === 'sableye|60/103');

  for (const line of checks) console.log(line);
}

if (failures > 0) {
  console.error(`\n${failures} fixture(s) failed`);
  process.exit(1);
}
console.log(`\nAll ${fixtures.length} fixtures passed`);
