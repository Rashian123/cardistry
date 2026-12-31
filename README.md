# Cardistry

Aplicativo **offline-first** para organizar sua coleção de cartas Pokémon: coleções/pastas, favoritos, preços em R$, gráficos, estatísticas e histórico. Os preços vêm da API pública do [MYP Cards](https://mypcards.com) e o catálogo/validação usa [TCGdex](https://tcgdex.dev) — **sem backend**, tudo roda no aparelho.

O **Escaneamento** é a regalia do app: leitura pela câmera com OCR e matcher visual on-device (TFLite) para adicionar cartas ao inventário em segundos. O inventário funciona completo sem a câmera (adicionar manualmente, buscar, favoritar, coleções, estatísticas e preços).

> Projeto técnico: `cardistry` (slug/scheme `cardistry`, pacote `com.cardistry.app`, banco local `cardistry.db`).

**In short (EN):** Cardistry is an offline-first Pokémon TCG collection manager built with React Native/Expo, featuring on-device OCR and a TFLite visual card matcher, local SQLite storage, and free price/catalog integrations (MYP Cards + TCGdex) with no backend.

## Tecnologias

- **React Native 0.88 + Expo SDK 58** (expo-router, TypeScript)
- **expo-sqlite** local no aparelho (inventário, coleções, histórico, cache e configurações)
- **Módulo nativo local** em `modules/card-scanner`:
  - Android: CameraX + ML Kit text-recognition embutido + TFLite (detector, embedder e matcher visual)
  - iOS: AVFoundation/Vision + TFLite
- **APIs gratuitas:** MYP Cards (preços em BRL, com fila e rate limit no app) e TCGdex (catálogo, nome/imagem canônica e estimativa em USD)
- **Anúncios:** Google Mobile Ads (banner + premiados opcionais)

## Pré-requisitos

- **Node.js >= 22.13** (recomendado Node 24; veja `.nvmrc`). Node 18 falha no Metro (`toReversed`).
- **npm** (o `package-lock.json` é versionado; use `npm ci`).
- Para **rodar no aparelho**: um dev build/APK (o Expo Go **não** suporta o módulo nativo de câmera/OCR).
- Para **build Android local** (opcional): JDK 21, Android SDK (platform 37, build-tools 37.0.0, NDK 27.1.12297006, cmake 3.22.1) e `ANDROID_HOME` definido ou `android/local.properties` com `sdk.dir=...`.
- Para **build iOS** (opcional): macOS com Xcode e CocoaPods (`ios/` é o projeto nativo gerado).

Não há banco de dados nem serviço local para subir: o SQLite é criado/migrado dentro do app na primeira execução.

## Setup rápido (um comando)

Na raiz do repositório:

```bash
./setup.sh          # Linux/macOS
# ou, no Windows PowerShell:
.\setup.ps1
```

O script verifica o Node, roda `npm ci`, cria `.env` a partir de `.env.example` (sem sobrescrever), configura o Android SDK/keystore de debug quando disponível e pode ser executado várias vezes.

## Rodar e testar

```bash
npm run typecheck   # tsc --noEmit
npm test            # fixtures de OCR + TCGdex + gabarito + exportação Liga
npx expo export --platform android   # valida o bundle JS
npm start           # Metro (dev server)
```

Para instalar no aparelho, gere um dev build/APK:

```bash
# Android local (depois do setup):
cd android && ./gradlew :app:assembleRelease --no-daemon -x lint
# APK em android/app/build/outputs/apk/release/app-release.apk

# ou via EAS (nuvem):
npx eas-cli@latest login
npx eas-cli@latest build -p android --profile preview
```

Instale com `adb install --no-streaming caminho/do/app.apk` (se `adb install -r` travar em algum aparelho, use `--no-streaming` sem `-r`). Para desenvolvimento com fast refresh, rode `npm start` e um dev build (`npx expo run:android`).

Detalhes de build Android/EAS estão no guia interno do workspace (`BUILD-APK.md`).

## Variáveis de ambiente

Copie `.env.example` para `.env`. Todas usam o prefixo `EXPO_PUBLIC_`: são embutidas no app e visíveis no APK/IPA, portanto **não são segredos de servidor**.

| Variável | Obrigatória | Descrição |
| --- | --- | --- |
| `EXPO_PUBLIC_MYP_API_TOKEN` | não | Token pessoal da API do MYP Cards (60 req/min em vez de 10 req/min anônimo). Peça em https://mypcards.com/acesso-api/solicitar. Também pode ser salvo no app em **Menu → Token e limites da API**. |
| `EXPO_PUBLIC_ADMOB_ANDROID_BANNER_ID` / `..._IOS_BANNER_ID` | não | Sobrescreve o ID do banner. Padrões em `lib/ads.ts`. |
| `EXPO_PUBLIC_ADMOB_ANDROID_SCANNER_REWARDED_ID` / `..._IOS_...` | não | Sobrescreve o ID do premiado do Escaneamento. |
| `EXPO_PUBLIC_ADMOB_ANDROID_EXPORT_REWARDED_ID` / `..._IOS_...` | não | Sobrescreve o ID do premiado da exportação da coleção. |

Os IDs de app do AdMob ficam em `app.json` (e nos manifests nativos gerados). Em desenvolvimento, prefira os IDs de teste do AdMob.

## Estrutura

```
app/                    rotas expo-router (tabs: início, coleções, scan, favoritos, estatísticas)
components/             componentes de UI (banner de anúncio, gráficos, painel de coleção...)
lib/                    lógica: OCR, scanner, catálogo TCGdex, MYP Cards, preços, SQLite, marca/tema
modules/card-scanner/   módulo nativo Expo (Android Kotlin / iOS Swift) + modelos TFLite
assets/                 ícones, splash e gabarito de exemplo
scripts/                testes de regressão (Node) e scripts de atualização de catálogo
android/ ios/           projetos nativos gerados (mantidos para builds locais)
```

## APIs e atribuição

- **MYP Cards** é a fonte dos preços em reais. O app exibe a atribuição obrigatória **"Preços por MYP Cards"** com link para https://mypcards.com nas telas com dados do MYP.
- **TCGdex** é usado para validar a carta e completar nome/imagem/raridade (API pública, sem chave). Um `not_found` do TCGdex é apenas uma dica: o MYP Cards continua sendo a autoridade final.
- O app é um projeto de fã não oficial, sem vínculo com Nintendo, The Pokémon Company, Creatures ou GAME FREAK. Pokémon e nomes relacionados são marcas de seus respectivos donos.

## Problemas comuns

- **Metro falha com `configs.toReversed is not a function`** — Node antigo (18). Use Node >= 22.13 (`nvm use`).
- **Câmera/OCR não funciona no Expo Go** — é esperado: o módulo nativo só existe em dev build/APK. Use os fluxos manuais ou gere um build.
- **`INSTALL_FAILED_UPDATE_INCOMPATIBLE` ao instalar APK** — assinaturas diferentes (ex.: APK do EAS vs build local com `debug.keystore`). Desinstalar apaga a coleção local (SQLite); gere os builds com a mesma chave para evitar.
- **`MYP Cards bloqueou a requisição` / 429** — limite de taxa/Cloudflare. Sem token o app espaça as chamadas (~6/min); com token pessoal (~1,1 s por chamada) o refresh fica bem mais rápido.
- **Build Android falha por SDK/NDK** — instale os pacotes listados em Pré-requisitos e aponte `ANDROID_HOME` ou `android/local.properties`.
- **`debug.keystore` ausente** — rode `./setup.sh` (ou `setup.ps1`) ou gere com `keytool` (apenas para builds locais; para distribuir, use sua própria keystore/EAS).

## Licença e contribuições

© 2026 russian (Russian Mota). Este projeto é de código aberto sob a **Creative Commons Attribution 4.0 International (CC BY 4.0)** — veja [`LICENSE`](LICENSE). Você pode usar, adaptar, redistribuir e criar obras derivadas, inclusive comercialmente, desde que dê a atribuição adequada ao projeto e a `russian`, com link para a licença e indicação de alterações.

Contribuições são bem-vindas! Leia [`CONTRIBUTING.md`](CONTRIBUTING.md) antes de abrir uma issue ou Pull Request.
