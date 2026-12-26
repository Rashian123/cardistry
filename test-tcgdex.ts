import { checkCardInTcgdex } from './lib/tcgdex';
async function main() {
  const r = await checkCardInTcgdex('Purrloin', '080/103', 'DRM');
  console.log(JSON.stringify(r, null, 2));
}
main().catch(e=>console.error(e));
