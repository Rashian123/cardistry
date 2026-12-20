// SQLite local-first database
import * as SQLite from 'expo-sqlite';

export type Card = {
  id: string;
  name: string;
  number: string;
  set: string;
  rarity?: string;
  quantity?: number;
  condition?: string;
  language?: string;
  foil?: boolean;
  price?: number;
  priceNM?: number;
  priceUpdatedAt?: string;
  notes?: string;
  createdAt: string;
};

let db: SQLite.SQLiteDatabase;

export async function initDB() {
  db = await SQLite.openDatabaseAsync('cardistry.db');

  await db.execAsync(`
    CREATE TABLE IF NOT EXISTS cards (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      number TEXT NOT NULL,
      set TEXT NOT NULL,
      rarity TEXT,
      quantity INTEGER DEFAULT 1,
      condition TEXT DEFAULT 'NM',
      language TEXT DEFAULT 'PT',
      foil INTEGER DEFAULT 0,
      price REAL,
      priceNM REAL,
      priceUpdatedAt TEXT,
      notes TEXT,
      createdAt TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_cards_name ON cards(name);
    CREATE INDEX IF NOT EXISTS idx_cards_set ON cards(set);

    CREATE TABLE IF NOT EXISTS price_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cardId TEXT NOT NULL,
      price REAL NOT NULL,
      priceNM REAL,
      recordedAt TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(cardId) REFERENCES cards(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_price_history_card ON price_history(cardId);
  `);
}

export async function addToCollection(card: Omit<Card, 'id' | 'createdAt'>): Promise<string> {
  if (!db) await initDB();

  const id = `${card.name}-${card.number}`.replace(/[^a-zA-Z0-9-]/g, '-');

  await db.runAsync(
    `INSERT OR REPLACE INTO cards
     (id, name, number, set, rarity, quantity, condition, language, foil, price, priceNM, priceUpdatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      card.name,
      card.number,
      card.set,
      card.rarity || null,
      card.quantity || 1,
      card.condition || 'NM',
      card.language || 'PT',
      card.foil ? 1 : 0,
      card.price || null,
      card.priceNM || null,
      card.priceUpdatedAt || null,
    ]
  );

  return id;
}

export async function getCollection(): Promise<Card[]> {
  if (!db) await initDB();

  const rows = await db.getAllAsync<Card>('SELECT * FROM cards ORDER BY createdAt DESC');
  return rows.map(r => ({ ...r, foil: Boolean(r.foil) }));
}

export async function getCard(id: string): Promise<Card | null> {
  if (!db) await initDB();

  const row = await db.getFirstAsync<Card>('SELECT * FROM cards WHERE id = ?', [id]);
  return row ? { ...row, foil: Boolean(row.foil) } : null;
}

export async function updateCard(id: string, updates: Partial<Card>): Promise<void> {
  if (!db) await initDB();

  const fields = Object.keys(updates)
    .map(k => `${k} = ?`)
    .join(', ');
  const values = [...Object.values(updates), id];

  await db.runAsync(`UPDATE cards SET ${fields} WHERE id = ?`, values);
}

export async function deleteCard(id: string): Promise<void> {
  if (!db) await initDB();
  await db.runAsync('DELETE FROM cards WHERE id = ?', [id]);
}

export async function searchCards(query: string): Promise<Card[]> {
  if (!db) await initDB();

  const pattern = `%${query}%`;
  const rows = await db.getAllAsync<Card>(
    'SELECT * FROM cards WHERE name LIKE ? OR number LIKE ? ORDER BY name',
    [pattern, pattern]
  );

  return rows.map(r => ({ ...r, foil: Boolean(r.foil) }));
}

export async function getCollectionValue(): Promise<number> {
  if (!db) await initDB();

  const result = await db.getFirstAsync<{ total: number }>(
    'SELECT SUM(price * quantity) as total FROM cards WHERE price IS NOT NULL'
  );

  return result?.total || 0;
}

export async function recordPriceHistory(cardId: string, price: number, priceNM?: number): Promise<void> {
  if (!db) await initDB();

  await db.runAsync(
    'INSERT INTO price_history (cardId, price, priceNM) VALUES (?, ?, ?)',
    [cardId, price, priceNM || null]
  );
}
