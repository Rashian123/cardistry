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
    expect: { name: 'Moltres', number: '096', edition: 'MEP' },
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
    expect: { name: 'Sableye', number: '060/103', edition: 'DLR' },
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
    expect: { name: 'Sableye', number: '060/103', edition: 'DLR' },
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
    expect: { name: 'Swablu', number: '081/103', edition: null, stage: 'basic' },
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

if (failures > 0) {
  console.error(`\n${failures} fixture(s) failed`);
  process.exit(1);
}
console.log(`\nAll ${fixtures.length} fixtures passed`);
