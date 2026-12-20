// Liga Pokémon price fetcher - integrates with backend scraper
// ponytail: implement backend API endpoint, add retry logic

const BACKEND_URL = process.env.EXPO_PUBLIC_API_URL || 'http://localhost:3000';

export type PriceData = {
  minPrice: number;
  minNM: number;
  offers: Array<{
    store: string;
    price: number;
    condition: string;
    language: string;
    foil: boolean;
    quantity: number;
  }>;
  cachedAt: string;
};

export async function fetchCardPrice(name: string, number: string): Promise<PriceData | null> {
  try {
    const response = await fetch(
      `${BACKEND_URL}/api/price?name=${encodeURIComponent(name)}&number=${encodeURIComponent(number)}`,
      { signal: AbortSignal.timeout(10000) }
    );

    if (!response.ok) return null;

    return await response.json();
  } catch (err) {
    console.error('Price fetch error:', err);
    return null;
  }
}

export async function updateCardPrices(cardIds: string[]): Promise<void> {
  // Batch update prices for collection
  try {
    await fetch(`${BACKEND_URL}/api/price/batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cardIds }),
    });
  } catch (err) {
    console.error('Batch price update error:', err);
  }
}
