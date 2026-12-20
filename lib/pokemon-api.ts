// pokemontcg.io API - free, no auth required
// ponytail: add cache layer, offline support

const API_BASE = 'https://api.pokemontcg.io/v2';

type PokemonCard = {
  id: string;
  name: string;
  number: string;
  set: {
    id: string;
    name: string;
    series: string;
  };
  rarity?: string;
  images: {
    small: string;
    large: string;
  };
};

export async function fetchCardByNumber(number: string, setId?: string): Promise<PokemonCard | null> {
  try {
    const query = setId ? `number:${number} set.id:${setId}` : `number:${number}`;
    const url = `${API_BASE}/cards?q=${encodeURIComponent(query)}`;

    const response = await fetch(url);
    const data = await response.json();

    return data.data?.[0] || null;
  } catch (err) {
    console.error('Pokemon API error:', err);
    return null;
  }
}

export async function searchCards(query: string, page = 1): Promise<PokemonCard[]> {
  try {
    const url = `${API_BASE}/cards?q=name:${encodeURIComponent(query)}*&page=${page}&pageSize=20`;

    const response = await fetch(url);
    const data = await response.json();

    return data.data || [];
  } catch (err) {
    console.error('Pokemon API error:', err);
    return [];
  }
}

export async function fetchCardById(id: string): Promise<PokemonCard | null> {
  try {
    const response = await fetch(`${API_BASE}/cards/${id}`);
    const data = await response.json();

    return data.data || null;
  } catch (err) {
    console.error('Pokemon API error:', err);
    return null;
  }
}
