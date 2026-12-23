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
  image?: string;
  mypLink?: string;
  createdAt: string;
};

let db: SQLite.SQLiteDatabase | null = null;

async function ensureColumn(column: string, definition: string) {
  if (!db) return;
  const columns = await db.getAllAsync<{ name: string }>('PRAGMA table_info(cards)');
  if (!columns.some((c) => c.name === column)) {
    await db.execAsync(`ALTER TABLE cards ADD COLUMN ${column} ${definition}`);
  }
}

let initPromise: Promise<void> | null = null;

// Shared so concurrent callers (scan screen settings, MYP token, cache) don't open the
// database and run the schema/migrations several times in parallel.
export function initDB(): Promise<void> {
  if (!initPromise) {
    initPromise = openAndMigrate().catch((err) => {
      initPromise = null;
      db = null;
      throw err;
    });
  }
  return initPromise;
}

async function openAndMigrate() {
  db = await SQLite.openDatabaseAsync('cardistry.db');

  await db.execAsync(`
    CREATE TABLE IF NOT EXISTS cards (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      number TEXT NOT NULL,
      "set" TEXT NOT NULL,
      rarity TEXT,
      quantity INTEGER DEFAULT 1,
      condition TEXT DEFAULT 'NM',
      language TEXT DEFAULT 'PT',
      foil INTEGER DEFAULT 0,
      price REAL,
      priceNM REAL,
      priceUpdatedAt TEXT,
      notes TEXT,
      image TEXT,
      mypLink TEXT,
      createdAt TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_cards_name ON cards(name);
    CREATE INDEX IF NOT EXISTS idx_cards_set ON cards("set");

    CREATE TABLE IF NOT EXISTS price_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cardId TEXT NOT NULL,
      price REAL NOT NULL,
      priceNM REAL,
      recordedAt TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(cardId) REFERENCES cards(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_price_history_card ON price_history(cardId);

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS myp_cache (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );
  `);

  // Migrations for installs created before these columns existed.
  await ensureColumn('image', 'TEXT');
  await ensureColumn('mypLink', 'TEXT');
}

export async function getSetting(key: string): Promise<string | null> {
  await initDB();
  const row = await db!.getFirstAsync<{ value: string }>('SELECT value FROM settings WHERE key = ?', [key]);
  return row?.value ?? null;
}

export async function setSetting(key: string, value: string): Promise<void> {
  await initDB();
  await db!.runAsync('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', [key, value]);
}

/** Local cache entry used for MYP Cards responses (works offline with stale data). */
export async function getCacheEntry(key: string): Promise<{ value: string; updatedAt: string } | null> {
  await initDB();
  const row = await db!.getFirstAsync<{ value: string; updatedAt: string }>(
    'SELECT value, updatedAt FROM myp_cache WHERE key = ?',
    [key]
  );
  return row ?? null;
}

export async function setCacheEntry(key: string, value: string): Promise<void> {
  await initDB();
  await db!.runAsync(
    'INSERT OR REPLACE INTO myp_cache (key, value, updatedAt) VALUES (?, ?, ?)',
    [key, value, new Date().toISOString()]
  );
}

function cardId(name: string, number: string): string {
  return `${name}-${number}`.replace(/[^a-zA-Z0-9-]/g, '-');
}

export async function addToCollection(card: Omit<Card, 'id' | 'createdAt'>): Promise<string> {
  await initDB();

  const id = cardId(card.name, card.number);

  await db!.runAsync(
    `INSERT INTO cards
       (id, name, number, "set", rarity, quantity, condition, language, foil, price, priceNM, priceUpdatedAt, notes, image, mypLink)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       quantity = cards.quantity + 1,
       "set" = excluded."set",
       rarity = COALESCE(excluded.rarity, cards.rarity),
       price = COALESCE(excluded.price, cards.price),
       priceNM = COALESCE(excluded.priceNM, cards.priceNM),
       priceUpdatedAt = COALESCE(excluded.priceUpdatedAt, cards.priceUpdatedAt),
       image = COALESCE(excluded.image, cards.image),
       mypLink = COALESCE(excluded.mypLink, cards.mypLink)`,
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
      card.price ?? null,
      card.priceNM ?? null,
      card.priceUpdatedAt || null,
      card.notes || null,
      card.image || null,
      card.mypLink || null,
    ]
  );

  return id;
}

export async function getCollection(): Promise<Card[]> {
  await initDB();

  const rows = await db!.getAllAsync<Card>('SELECT * FROM cards ORDER BY createdAt DESC');
  return rows.map((r) => ({ ...r, foil: Boolean(r.foil) }));
}

export async function getCard(id: string): Promise<Card | null> {
  await initDB();

  const row = await db!.getFirstAsync<Card>('SELECT * FROM cards WHERE id = ?', [id]);
  return row ? { ...row, foil: Boolean(row.foil) } : null;
}

export async function updateCard(id: string, updates: Partial<Card>): Promise<void> {
  await initDB();

  const entries = Object.entries(updates).filter(([, value]) => value !== undefined);
  if (entries.length === 0) return;

  const fields = entries.map(([k]) => `"${k}" = ?`).join(', ');
  const values = [
    ...entries.map(([, value]) => (typeof value === 'boolean' ? (value ? 1 : 0) : value)),
    id,
  ];

  await db!.runAsync(`UPDATE cards SET ${fields} WHERE id = ?`, values);
}

export async function deleteCard(id: string): Promise<void> {
  await initDB();
  await db!.runAsync('DELETE FROM cards WHERE id = ?', [id]);
}

/**
 * Reverses a single `addToCollection` call: decrements `quantity` when more than one
 * copy is stored, or deletes the card row (and its price history) when it was the last copy.
 */
export async function undoAddToCollection(id: string): Promise<'decremented' | 'deleted' | 'missing'> {
  await initDB();
  const row = await db!.getFirstAsync<{ quantity: number | null }>('SELECT quantity FROM cards WHERE id = ?', [id]);
  if (!row) return 'missing';

  const currentQty = row.quantity ?? 1;
  if (currentQty > 1) {
    await db!.runAsync('UPDATE cards SET quantity = ? WHERE id = ?', [currentQty - 1, id]);
    return 'decremented';
  }

  await db!.runAsync('DELETE FROM price_history WHERE cardId = ?', [id]);
  await db!.runAsync('DELETE FROM cards WHERE id = ?', [id]);
  return 'deleted';
}

export async function searchCards(query: string): Promise<Card[]> {
  await initDB();

  const pattern = `%${query}%`;
  const rows = await db!.getAllAsync<Card>(
    'SELECT * FROM cards WHERE name LIKE ? OR number LIKE ? ORDER BY name',
    [pattern, pattern]
  );

  return rows.map((r) => ({ ...r, foil: Boolean(r.foil) }));
}

export async function getCollectionValue(): Promise<number> {
  await initDB();

  const result = await db!.getFirstAsync<{ total: number }>(
    'SELECT SUM(price * quantity) as total FROM cards WHERE price IS NOT NULL'
  );

  return result?.total || 0;
}

export async function recordPriceHistory(cardId: string, price: number, priceNM?: number): Promise<void> {
  await initDB();

  await db!.runAsync(
    'INSERT INTO price_history (cardId, price, priceNM) VALUES (?, ?, ?)',
    [cardId, price, priceNM || null]
  );
}
