# Contribuindo com o Seu Inventário de Cartas Pokémon

Contribuições são bem-vindas! Este projeto é mantido por fãs e licenciado sob **CC BY 4.0** (veja `LICENSE`). Ao enviar uma contribuição, você concorda que ela é publicada sob a mesma licença e que a atribuição ao projeto e a `russian` seja mantida.

## Antes de abrir uma issue

- Procure issues existentes para não duplicar.
- Para bugs, inclua: aparelho/versão do Android ou iOS, versão do app, passos para reproduzir, comportamento esperado e logs (sem dados pessoais, tokens ou coleções reais).
- Vulnerabilidades de segurança **não** devem ser abertas como issue pública; descreva o problema de forma privada ao mantenedor antes de divulgar.

## Ambiente de desenvolvimento

1. Instale Node.js >= 22.13 (recomendado 24; veja `.nvmrc`) e npm.
2. Rode o setup:
   ```bash
   ./setup.sh        # Linux/macOS
   .\setup.ps1       # Windows PowerShell
   ```
3. Crie uma branch a partir da `master`.

## Antes de enviar um Pull Request

Rode os checks e deixe todos passando:

```bash
npm run typecheck
npm test
npx expo export --platform android
```

- Se mudar o parser de OCR, `card-number`, `scan-engine`, TCGdex, gabarito ou exportação, adicione/atualize as fixtures em `scripts/*.test.js` — `npm test` compila os `.ts` e roda tudo.
- Se mudar lógica nativa (Kotlin/Swift), descreva no PR como foi testado em aparelho real ou emulador; o CI só cobre TypeScript, testes Node e bundling JS.
- Se mudar telas/copy, siga o posicionamento do produto: o inventário é o centro do app; a câmera é o **Escaneamento Premium** (regalia incluída). Evite chamar o produto de "app de scanner". Não altere os identificadores técnicos (`cardistry`, `com.cardistry.app`, `cardistry.db`) sem necessidade.
- Preserve a atribuição obrigatória **"Preços por MYP Cards"** com link para https://mypcards.com em toda tela que exiba dados do MYP.

## Estilo e escopo

- Siga o estilo e os padrões dos arquivos vizinhos; mantenha o código em TypeScript estrito (`strict: true`).
- Commits pequenos e focados, com mensagem clara no imperativo.
- Não commite `.env`, keystores, certificados, bancos locais, builds, tokens ou dados pessoais. Use variáveis de ambiente/segredos locais (veja `.env.example`).
- Não adicione backend, scraping ou serviços pagos: o app é offline-first e usa apenas as APIs públicas gratuitas do MYP Cards e TCGdex.

## Processo de review

- Explique o problema e a solução no PR; vincule issues quando houver.
- Mantenha o diff enxuto e atualize o README se mudar setup, variáveis de ambiente ou comandos.
- Mudanças de licença, marca ou posicionamento dependem de aprovação do mantenedor.

Obrigado por contribuir!
