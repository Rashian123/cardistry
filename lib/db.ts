// SQLite local-first database
import * as SQLite from 'expo-sqlite';
import { normalizeEditionCode, normalizeKey, parseCardNumber } from './card-number';

export type Collection = {
  id: string;
  name: string;
  createdAt: string;
};

export type Card = {
  id: string;
  collectionId?: string | null;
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
  favorite?: number;
  createdAt: string;
};

export type PriceHistoryRow = {
  cardId: string;
  price: number;
  priceNM: number | null;
  recordedAt: string;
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

    CREATE TABLE IF NOT EXISTS collections (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      createdAt TEXT DEFAULT CURRENT_TIMESTAMP
    );
  `);

  // Migrations for installs created before these columns existed.
  await ensureColumn('image', 'TEXT');
  await ensureColumn('mypLink', 'TEXT');
  await ensureColumn('collectionId', 'TEXT');
  await ensureColumn('favorite', 'INTEGER DEFAULT 0');

  // Merge rows that ended up duplicated when a corrected collector number kept the old
  // id (e.g. Rotom-034-103 and Rotom-034-1030 both saved as 034/103).
  await dedupeCollection();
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

function canonicalNumberForCompare(number: string): string {
  return parseCardNumber(number)?.canonical ?? String(number ?? '').trim().toLowerCase();
}

function baseNumberForCompare(number: string): string {
  const canonical = canonicalNumberForCompare(number);
  const slash = canonical.indexOf('/');
  return slash >= 0 ? canonical.slice(0, slash) : canonical;
}

function totalDigits(number: string): number {
  const tail = String(number ?? '').split('/')[1] ?? '';
  return tail.replace(/[^0-9]/g, '').length;
}

/**
 * True when two rows describe the same physical card: same normalized name and either the
 * same collector number or the same base number + same edition (OCR total misread like
 * "081/1030" vs "081/103").
 */
function sameStoredCard(
  a: { name: string; number: string; set?: string | null },
  b: { name: string; number: string; set?: string | null }
): boolean {
  if (normalizeKey(a.name) !== normalizeKey(b.name)) return false;
  if (canonicalNumberForCompare(a.number) === canonicalNumberForCompare(b.number)) return true;
  if (baseNumberForCompare(a.number) !== baseNumberForCompare(b.number)) return false;
  const edA = normalizeEditionCode(a.set);
  const edB = normalizeEditionCode(b.set);
  return Boolean(edA && edB && edA === edB);
}

async function dedupeCollection(): Promise<void> {
  if (!db) return;
  const rows = await db.getAllAsync<Card>('SELECT * FROM cards ORDER BY createdAt ASC, rowid ASC');
  if (rows.length <= 1) return;

  const groups: Card[][] = [];
  for (const row of rows) {
    const group = groups.find((g) => sameStoredCard(g[0], row));
    if (group) group.push(row);
    else groups.push([row]);
  }

  for (const group of groups) {
    if (group.length <= 1) continue;
    const keep = group[0];
    const dups = group.slice(1);
    let quantity = keep.quantity ?? 1;
    let number = keep.number;
    const merged = {
      price: keep.price ?? null,
      priceNM: keep.priceNM ?? null,
      priceUpdatedAt: keep.priceUpdatedAt ?? null,
      image: keep.image ?? null,
      mypLink: keep.mypLink ?? null,
      rarity: keep.rarity ?? null,
      notes: keep.notes ?? null,
    };
    for (const dup of dups) {
      quantity += dup.quantity ?? 1;
      if (merged.price == null && dup.price != null) merged.price = dup.price;
      if (merged.priceNM == null && dup.priceNM != null) merged.priceNM = dup.priceNM;
      if (!merged.priceUpdatedAt && dup.priceUpdatedAt) merged.priceUpdatedAt = dup.priceUpdatedAt;
      if (!merged.image && dup.image) merged.image = dup.image;
      if (!merged.mypLink && dup.mypLink) merged.mypLink = dup.mypLink;
      if (!merged.rarity && dup.rarity) merged.rarity = dup.rarity;
      if (!merged.notes && dup.notes) merged.notes = dup.notes;
      if (
        canonicalNumberForCompare(dup.number) !== canonicalNumberForCompare(number) &&
        totalDigits(dup.number) < totalDigits(number)
      ) {
        number = dup.number;
      }
      await db.runAsync('UPDATE price_history SET cardId = ? WHERE cardId = ?', [keep.id, dup.id]);
      await db.runAsync('DELETE FROM cards WHERE id = ?', [dup.id]);
    }
    await db.runAsync(
      `UPDATE cards
         SET number = ?, quantity = ?, price = ?, priceNM = ?, priceUpdatedAt = ?,
             image = ?, mypLink = ?, rarity = ?, notes = ?
       WHERE id = ?`,
      [
        number,
        quantity,
        merged.price,
        merged.priceNM,
        merged.priceUpdatedAt,
        merged.image,
        merged.mypLink,
        merged.rarity,
        merged.notes,
        keep.id,
      ]
    );
  }
}

export async function addToCollection(card: Omit<Card, 'id' | 'createdAt'>): Promise<string> {
  await initDB();

  const candidateId = cardId(card.name, card.number);
  const rows = await db!.getAllAsync<{ id: string; name: string; number: string; set: string }>(
    'SELECT id, name, number, "set" FROM cards'
  );
  const existing = rows.find((row) => row.id === candidateId || sameStoredCard(row, card));
  const id = existing?.id ?? candidateId;

  await db!.runAsync(
    `INSERT INTO cards
       (id, name, number, "set", rarity, quantity, condition, language, foil, price, priceNM, priceUpdatedAt, notes, image, mypLink, collectionId)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       name = excluded.name,
       number = excluded.number,
       quantity = cards.quantity + 1,
       "set" = excluded."set",
       rarity = COALESCE(excluded.rarity, cards.rarity),
       price = COALESCE(excluded.price, cards.price),
       priceNM = COALESCE(excluded.priceNM, cards.priceNM),
       priceUpdatedAt = COALESCE(excluded.priceUpdatedAt, cards.priceUpdatedAt),
       image = COALESCE(excluded.image, cards.image),
       mypLink = COALESCE(excluded.mypLink, cards.mypLink),
       collectionId = COALESCE(excluded.collectionId, cards.collectionId)`,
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
      card.collectionId || null,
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

/**
 * Finds another row that describes the same physical card as `candidate` (same normalized
 * name and number, or same base number + edition). Used to merge rows when a price lookup
 * corrects a previously misread collector number.
 */
export async function findSameCardRow(
  candidate: { name: string; number: string; set?: string | null },
  excludeId?: string
): Promise<Card | null> {
  await initDB();
  const rows = await db!.getAllAsync<Card>('SELECT * FROM cards');
  for (const row of rows) {
    if (excludeId && row.id === excludeId) continue;
    if (sameStoredCard(row, candidate)) return { ...row, foil: Boolean(row.foil) };
  }
  return null;
}

/** Merges `dropId` into `keepId` (sums quantity, moves price history, fills missing fields). */
export async function mergeCardRows(keepId: string, dropId: string): Promise<void> {
  await initDB();
  if (keepId === dropId) return;
  const keep = await getCard(keepId);
  const drop = await getCard(dropId);
  if (!keep || !drop) return;

  await db!.runAsync('UPDATE price_history SET cardId = ? WHERE cardId = ?', [keepId, dropId]);
  await db!.runAsync('DELETE FROM cards WHERE id = ?', [dropId]);
  await updateCard(keepId, {
    quantity: (keep.quantity ?? 1) + (drop.quantity ?? 1),
    price: keep.price ?? drop.price,
    priceNM: keep.priceNM ?? drop.priceNM,
    priceUpdatedAt: keep.priceUpdatedAt ?? drop.priceUpdatedAt,
    image: keep.image ?? drop.image,
    mypLink: keep.mypLink ?? drop.mypLink,
    rarity: keep.rarity ?? drop.rarity,
    notes: keep.notes ?? drop.notes,
  });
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

/** Price history of a single card, oldest first (used by the card price chart). */
export async function getPriceHistory(cardId: string): Promise<PriceHistoryRow[]> {
  await initDB();
  return db!.getAllAsync<PriceHistoryRow>(
    'SELECT cardId, price, priceNM, recordedAt FROM price_history WHERE cardId = ? ORDER BY recordedAt ASC',
    [cardId]
  );
}

/** Full price history (all cards), oldest first (used by the stats screens). */
export async function getAllPriceHistory(): Promise<PriceHistoryRow[]> {
  await initDB();
  return db!.getAllAsync<PriceHistoryRow>(
    'SELECT cardId, price, priceNM, recordedAt FROM price_history ORDER BY recordedAt ASC'
  );
}

// ---------- Favorites ----------

export async function setCardFavorite(id: string, favorite: boolean): Promise<void> {
  await initDB();
  await db!.runAsync('UPDATE cards SET favorite = ? WHERE id = ?', [favorite ? 1 : 0, id]);
}

export async function getFavoriteCards(): Promise<Card[]> {
  await initDB();
  const rows = await db!.getAllAsync<Card>('SELECT * FROM cards WHERE favorite = 1 ORDER BY createdAt DESC');
  return rows.map((r) => ({ ...r, foil: Boolean(r.foil) }));
}

// ---------- Collections ----------

export async function getCollections(): Promise<Collection[]> {
  await initDB();
  const rows = await db!.getAllAsync<Collection>('SELECT * FROM collections ORDER BY createdAt ASC');
  return rows;
}

export async function createCollection(name: string): Promise<string> {
  await initDB();
  const id = `col-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  await db!.runAsync('INSERT INTO collections (id, name) VALUES (?, ?)', [id, name.trim()]);
  return id;
}

export async function renameCollection(id: string, name: string): Promise<void> {
  await initDB();
  await db!.runAsync('UPDATE collections SET name = ? WHERE id = ?', [name.trim(), id]);
}

export async function deleteCollection(id: string): Promise<void> {
  await initDB();
  await db!.runAsync('UPDATE cards SET collectionId = NULL WHERE collectionId = ?', [id]);
  await db!.runAsync('DELETE FROM collections WHERE id = ?', [id]);
}

export async function setCardCollection(cardId: string, collectionId: string | null): Promise<void> {
  await initDB();
  await db!.runAsync('UPDATE cards SET collectionId = ? WHERE id = ?', [collectionId, cardId]);
}

export async function getCardsByCollection(collectionId: string | null): Promise<Card[]> {
  await initDB();
  const rows =
    collectionId === null
      ? await db!.getAllAsync<Card>('SELECT * FROM cards WHERE collectionId IS NULL ORDER BY createdAt DESC')
      : await db!.getAllAsync<Card>('SELECT * FROM cards WHERE collectionId = ? ORDER BY createdAt DESC', [collectionId]);
  return rows.map((r) => ({ ...r, foil: Boolean(r.foil) }));
}
