#!/usr/bin/env bash
# Compiles the OCR/scan-engine TS modules to JS and runs the parser fixtures.
# No test runner or native build needed: catches OCR regressions in a few seconds.
set -euo pipefail
cd "$(dirname "$0")/.."

OUT="${TMPDIR:-/tmp}/cardistry-ocr"
rm -rf "$OUT"

npx tsc lib/card-number.ts lib/ocr.ts lib/scan-engine.ts lib/tcgdex-catalog.ts lib/gabarito.ts lib/liga-export.ts \
  --ignoreConfig --outDir "$OUT" --module commonjs --target es2020 \
  --skipLibCheck --esModuleInterop --moduleResolution bundler

OCR_BUILD_DIR="$OUT" node scripts/ocr-fixtures.test.js
OCR_BUILD_DIR="$OUT" node scripts/tcgdex-catalog.test.js
OCR_BUILD_DIR="$OUT" node scripts/gabarito.test.js
OCR_BUILD_DIR="$OUT" node scripts/liga-export.test.js
