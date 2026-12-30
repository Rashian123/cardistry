# Prepara o ambiente de desenvolvimento do app (Windows).
# Pode ser rodado mais de uma vez sem apagar nada.
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

Write-Host "==> Verificando pré-requisitos"
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Write-Error "Node.js >= 22.13 é necessário. Instale o Node.js e rode de novo."
    exit 1
}
$nodeOk = node -e "const [a,b]=process.versions.node.split('.').map(Number); process.exit((a>22||(a===22&&b>=13))?0:1)"
if ($LASTEXITCODE -ne 0) {
    Write-Error "Node.js >= 22.13 é necessário (atual: $(node -v)). Veja .nvmrc."
    exit 1
}
if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
    Write-Error "npm não encontrado. Instale o Node.js >= 22.13."
    exit 1
}
Write-Host "    node $(node -v), npm $(npm -v)"

Write-Host "==> Instalando dependências (npm ci)"
npm ci
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "==> Configurando variáveis de ambiente"
if (-not (Test-Path ".env")) {
    Copy-Item ".env.example" ".env"
    Write-Host "    .env criado a partir de .env.example (preencha o que precisar)."
} else {
    Write-Host "    .env já existe; mantido como está."
}

Write-Host "==> Android SDK local"
$sdkDir = $env:ANDROID_HOME
if (-not $sdkDir) { $sdkDir = $env:ANDROID_SDK_ROOT }
if (-not $sdkDir) {
    $defaultSdk = Join-Path $env:LOCALAPPDATA "Android\Sdk"
    if (Test-Path $defaultSdk) { $sdkDir = $defaultSdk }
}
if ($sdkDir -and (Test-Path $sdkDir)) {
    if (-not (Test-Path "android\local.properties")) {
        $escaped = $sdkDir.Replace("\", "\\")
        "sdk.dir=$escaped" | Set-Content -Encoding ASCII "android\local.properties"
        Write-Host "    android\local.properties criado (sdk.dir=$sdkDir)."
    } else {
        Write-Host "    android\local.properties já existe; mantido."
    }
} else {
    Write-Host "    SDK Android não detectado (opcional para rodar só o bundle/testes)."
    Write-Host "    Para build local, instale o SDK e defina ANDROID_HOME."
}

Write-Host "==> Keystore de debug do Android"
if ((Test-Path "android\app\build.gradle") -and -not (Test-Path "android\app\debug.keystore")) {
    if (Get-Command keytool -ErrorAction SilentlyContinue) {
        keytool -genkeypair -v -storetype PKCS12 `
            -keystore "android\app\debug.keystore" `
            -storepass android -keypass android `
            -alias androiddebugkey -keyalg RSA -keysize 2048 -validity 10000 `
            -dname "CN=Android Debug,O=Android,C=US" | Out-Null
        Write-Host "    android\app\debug.keystore gerado (apenas para builds locais)."
    } else {
        Write-Host "    keytool não encontrado; pule o build Android local por enquanto."
    }
} else {
    Write-Host "    debug.keystore já existe ou não é necessário."
}

Write-Host @"

Tudo pronto! Próximos passos (rode dentro de app/):
  npm run typecheck                  # TypeScript
  npm test                           # testes de OCR, TCGdex, gabarito e exportação
  npm start                          # Metro (use um dev build/APK; Expo Go não suporta o módulo nativo)
  cd android; .\gradlew.bat :app:assembleRelease --no-daemon -x lint   # APK local (precisa do Android SDK)

O banco é SQLite local no aparelho e é criado/migrado automaticamente na primeira execução.
"@
