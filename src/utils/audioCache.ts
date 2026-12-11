const DB_NAME = 'qingyun-audio-cache';
const STORE_NAME = 'clips';
const META_STORE = 'clip_meta';
const DB_VERSION = 2;
const MAX_CACHE_ENTRIES = 120;

interface CachedAudioEntry {
  key: string;
  blob: Blob;
  updatedAt: number;
}

interface CachedAudioMeta {
  key: string;
  size: number;
  updatedAt: number;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('IndexedDB not available'));
  }
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, {keyPath: 'key'});
          store.createIndex('updatedAt', 'updatedAt', {unique: false});
        }
        if (!db.objectStoreNames.contains(META_STORE)) {
          const metaStore = db.createObjectStore(META_STORE, {keyPath: 'key'});
          metaStore.createIndex('updatedAt', 'updatedAt', {unique: false});
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

function simpleHash(str: string): string {
  let h1 = 0xdeadbeef ^ str.length;
  let h2 = 0x41c6ce57 ^ str.length;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${(h2 >>> 0).toString(16)}${(h1 >>> 0).toString(16)}`;
}

export function buildAudioCacheKey(params: {
  engine: string;
  voiceId: string;
  rate: number;
  pitch: number;
  text: string;
}): string {
  const normalizedRate = params.rate.toFixed(2);
  const normalizedPitch = Math.round(params.pitch);
  return `${params.engine}|${params.voiceId}|${normalizedRate}|${normalizedPitch}|${simpleHash(params.text)}`;
}

export async function getCachedAudio(key: string): Promise<Blob | null> {
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(key);
      req.onsuccess = () => {
        const entry = req.result as CachedAudioEntry | undefined;
        resolve(entry?.blob ?? null);
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

export async function putCachedAudio(key: string, blob: Blob): Promise<void> {
  try {
    const db = await openDb();
    const now = Date.now();

    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE_NAME, META_STORE], 'readwrite');
      tx.objectStore(STORE_NAME).put({
        key,
        blob,
        updatedAt: now,
      } satisfies CachedAudioEntry);
      tx.objectStore(META_STORE).put({
        key,
        size: blob.size,
        updatedAt: now,
      } satisfies CachedAudioMeta);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });

    // Evict oldest clips if cache exceeds MAX_CACHE_ENTRIES
    const tx = db.transaction([STORE_NAME, META_STORE], 'readwrite');
    const clipStore = tx.objectStore(STORE_NAME);
    const metaStore = tx.objectStore(META_STORE);
    const countReq = clipStore.count();
    countReq.onsuccess = () => {
      const excess = countReq.result - MAX_CACHE_ENTRIES;
      if (excess > 0) {
        const index = clipStore.index('updatedAt');
        let deleted = 0;
        index.openCursor().onsuccess = (ev) => {
          const cursor = (ev.target as IDBRequest<IDBCursorWithValue | null> | null)?.result ?? null;
          if (cursor && deleted < excess) {
            const doomedKey = cursor.primaryKey;
            cursor.delete();
            metaStore.delete(doomedKey);
            deleted++;
            cursor.continue();
          }
        };
      }
    };
  } catch {
    // Cache failure should never block audio playback
  }
}

/**
 * Reads lightweight metadata store (no WAV Blob allocation in JS heap)
 * so opening Settings never stalls iPhone Safari.
 */
export async function getAudioCacheStats(): Promise<{count: number; bytes: number}> {
  try {
    const db = await openDb();
    const metaRows = await new Promise<CachedAudioMeta[]>((resolve) => {
      const tx = db.transaction(META_STORE, 'readonly');
      const req = tx.objectStore(META_STORE).getAll();
      req.onsuccess = () => resolve((req.result as CachedAudioMeta[]) ?? []);
      req.onerror = () => resolve([]);
    });

    if (metaRows.length > 0) {
      const bytes = metaRows.reduce((sum, r) => sum + (r.size ?? 0), 0);
      return {count: metaRows.length, bytes};
    }

    // Fallback for legacy v1 entries created before clip_meta existed: use count() cheaply
    const legacyCount = await new Promise<number>((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).count();
      req.onsuccess = () => resolve(req.result ?? 0);
      req.onerror = () => resolve(0);
    });

    return {count: legacyCount, bytes: 0};
  } catch {
    return {count: 0, bytes: 0};
  }
}

export async function clearAudioCache(): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction([STORE_NAME, META_STORE], 'readwrite');
      tx.objectStore(STORE_NAME).clear();
      tx.objectStore(META_STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // ignore
  }
}
