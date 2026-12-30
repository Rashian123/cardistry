#!/usr/bin/env bash
# Prepara o ambiente de desenvolvimento do app (Linux/macOS).
# Pode ser rodado mais de uma vez sem apagar nada.
set -euo pipefail
cd "$(dirname "$0")"

echo "==> Verificando pré-requisitos"
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js >= 22.13 é necessário. Instale (recomendado: nvm) e rode de novo." >&2
  exit 1
fi
if ! node -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit((a>22||(a===22&&b>=13))?0:1)'; then
  echo "Node.js >= 22.13 é necessário (atual: $(node -v)). Use 'nvm use' (veja .nvmrc)." >&2
  exit 1
fi
if ! command -v npm >/dev/null 2>&1; then
  echo "npm não encontrado. Instale o Node.js >= 22.13 (que inclui npm)." >&2
  exit 1
fi
echo "    node $(node -v), npm $(npm -v)"

echo "==> Instalando dependências (npm ci)"
npm ci

echo "==> Configurando variáveis de ambiente"
if [ ! -f .env ]; then
  cp .env.example .env
  echo "    .env criado a partir de .env.example (preencha o que precisar)."
else
  echo "    .env já existe; mantido como está."
fi

echo "==> Android SDK local"
SDK_DIR="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"
if [ -z "$SDK_DIR" ] && [ -d "$HOME/Android/Sdk" ]; then
  SDK_DIR="$HOME/Android/Sdk"
fi
if [ -n "$SDK_DIR" ] && [ -d "$SDK_DIR" ]; then
  if [ ! -f android/local.properties ]; then
    printf 'sdk.dir=%s\n' "$SDK_DIR" > android/local.properties
    echo "    android/local.properties criado (sdk.dir=$SDK_DIR)."
  else
    echo "    android/local.properties já existe; mantido."
  fi
else
  echo "    SDK Android não detectado (opcional para rodar só o bundle/testes)."
  echo "    Para build local, instale o SDK e defina ANDROID_HOME ou crie android/local.properties."
fi

echo "==> Keystore de debug do Android"
if [ -f android/app/build.gradle ] && [ ! -f android/app/debug.keystore ]; then
  if command -v keytool >/dev/null 2>&1; then
    keytool -genkeypair -v -storetype PKCS12 \
      -keystore android/app/debug.keystore \
      -storepass android -keypass android \
      -alias androiddebugkey -keyalg RSA -keysize 2048 -validity 10000 \
      -dname "CN=Android Debug,O=Android,C=US" >/dev/null
    echo "    android/app/debug.keystore gerado (apenas para builds locais)."
  else
    echo "    keytool não encontrado; pule o build Android local por enquanto."
  fi
else
  echo "    debug.keystore já existe ou não é necessário."
fi

cat <<'EOF'

Tudo pronto! Próximos passos:
  npm run typecheck                  # TypeScript
  npm test                           # testes de OCR, TCGdex, gabarito e exportação
  npm start                          # Metro (use um dev build/APK; Expo Go não suporta o módulo nativo)
  cd android && ./gradlew :app:assembleRelease --no-daemon -x lint   # APK local (precisa do Android SDK)

O banco é SQLite local no aparelho e é criado/migrado automaticamente na primeira execução.
EOF
