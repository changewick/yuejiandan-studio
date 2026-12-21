import {recordIdbWrite} from './perfMonitor';

export const CACHE_SCHEMA_VERSION = 'v2';

const DB_NAME = 'qingyun-audio-cache';
const STORE_NAME = 'clips';
const META_STORE = 'clip_meta';
const DB_VERSION = 2;
const MAX_CACHE_ENTRIES = 160;
const MAX_CACHE_BYTES = 45 * 1024 * 1024; // 45 MB cap for iPhone Safari safety
const MAX_SINGLE_ENTRY_BYTES = 8 * 1024 * 1024; // 8 MB single-clip cap
const LRU_TOUCH_MIN_INTERVAL_MS = 30_000;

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
const inFlightWrites = new Map<string, Promise<void>>();
const lastTouchAt = new Map<string, number>();
let evictionScheduled = false;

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
      req.onerror = () => {
        dbPromise = null;
        reject(req.error);
      };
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

export interface AudioCacheKeyParams {
  engine: string;
  voiceId: string;
  rate: number;
  pitch: number;
  text: string;
  version?: string;
  provider?: string;
  model?: string;
  language?: string;
  emotion?: string;
  speakerId?: string;
  scriptMode?: boolean;
  outputFormat?: string;
}

export function buildAudioCacheKey(params: AudioCacheKeyParams): string {
  const normalizedRate = params.rate.toFixed(2);
  const normalizedPitch = Math.round(params.pitch);
  const version = params.version ?? CACHE_SCHEMA_VERSION;
  const extras = [
    params.provider ?? '',
    params.model ?? '',
    params.language ?? '',
    params.emotion ?? '',
    params.speakerId ?? '',
    params.scriptMode === undefined ? '' : params.scriptMode ? 's1' : 's0',
    params.outputFormat ?? '',
  ];
  const hasExtras = extras.some(Boolean);
  const suffix = hasExtras ? `|${extras.join(':')}` : '';
  return `${version}|${params.engine}|${params.voiceId}|${normalizedRate}|${normalizedPitch}${suffix}|${simpleHash(params.text)}`;
}

function touchCacheEntryLru(db: IDBDatabase, key: string, size: number): void {
  const now = Date.now();
  const prev = lastTouchAt.get(key) ?? 0;
  if (now - prev < LRU_TOUCH_MIN_INTERVAL_MS) return;
  lastTouchAt.set(key, now);
  if (lastTouchAt.size > MAX_CACHE_ENTRIES * 2) {
    lastTouchAt.clear();
    lastTouchAt.set(key, now);
  }
  try {
    const tx = db.transaction([META_STORE], 'readwrite');
    tx.objectStore(META_STORE).put({key, size, updatedAt: now} satisfies CachedAudioMeta);
  } catch {
    // Non-fatal LRU touch error
  }
}

const cacheClearListeners = new Set<() => void>();

export function onAudioCacheCleared(listener: () => void): () => void {
  cacheClearListeners.add(listener);
  return () => {
    cacheClearListeners.delete(listener);
  };
}

export function isCurrentSchemaKey(key: string): boolean {
  return key.startsWith(`${CACHE_SCHEMA_VERSION}|`);
}

function deleteInvalidatedEntryBackground(db: IDBDatabase, key: string): void {
  lastTouchAt.delete(key);
  try {
    const tx = db.transaction([STORE_NAME, META_STORE], 'readwrite');
    tx.objectStore(STORE_NAME).delete(key);
    tx.objectStore(META_STORE).delete(key);
  } catch {
    // Non-fatal background cleanup
  }
}

export async function getCachedAudio(key: string): Promise<Blob | null> {
  if (!isCurrentSchemaKey(key)) {
    try {
      const db = await openDb();
      deleteInvalidatedEntryBackground(db, key);
    } catch {
      // ignore
    }
    return null;
  }

  try {
    const db = await openDb();
    const blob = await new Promise<Blob | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(key);
      req.onsuccess = () => {
        const entry = req.result as CachedAudioEntry | undefined;
        resolve(entry?.blob ?? null);
      };
      req.onerror = () => reject(req.error);
    });
    if (blob) {
      touchCacheEntryLru(db, key, blob.size);
    }
    return blob;
  } catch {
    return null;
  }
}

function scheduleEviction(db: IDBDatabase): void {
  if (evictionScheduled) return;
  evictionScheduled = true;

  try {
    const tx = db.transaction([STORE_NAME, META_STORE], 'readwrite');
    const clipStore = tx.objectStore(STORE_NAME);
    const metaStore = tx.objectStore(META_STORE);
    const index = metaStore.index('updatedAt');
    const validMetas: CachedAudioMeta[] = [];
    let totalBytes = 0;

    index.openCursor().onsuccess = (ev) => {
      const cursor = (ev.target as IDBRequest<IDBCursorWithValue | null> | null)?.result ?? null;
      if (cursor) {
        const val = cursor.value as CachedAudioMeta;
        if (!isCurrentSchemaKey(val.key)) {
          clipStore.delete(val.key);
          metaStore.delete(val.key);
          lastTouchAt.delete(val.key);
        } else {
          totalBytes += val.size ?? 0;
          validMetas.push(val);
        }
        cursor.continue();
        return;
      }

      let remainingCount = validMetas.length;
      let remainingBytes = totalBytes;
      for (const item of validMetas) {
        if (remainingCount <= MAX_CACHE_ENTRIES && remainingBytes <= MAX_CACHE_BYTES) {
          break;
        }
        clipStore.delete(item.key);
        metaStore.delete(item.key);
        lastTouchAt.delete(item.key);
        remainingCount -= 1;
        remainingBytes -= item.size ?? 0;
      }
    };

    tx.oncomplete = () => {
      evictionScheduled = false;
    };
    tx.onerror = () => {
      evictionScheduled = false;
    };
    tx.onabort = () => {
      evictionScheduled = false;
    };
  } catch {
    evictionScheduled = false;
  }
}

export async function putCachedAudio(key: string, blob: Blob): Promise<void> {
  if (blob.size === 0) return;
  if (blob.size > MAX_SINGLE_ENTRY_BYTES) {
    console.warn(
      `[清韵缓存] 单条音频超出上限 (${(blob.size / 1024 / 1024).toFixed(1)} MB > 8 MB)，跳过持久化缓存。`,
    );
    return;
  }

  const existing = inFlightWrites.get(key);
  if (existing) return existing;

  const startedAt = performance.now();
  const writePromise = (async () => {
    try {
      const db = await openDb();
      const now = Date.now();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction([STORE_NAME, META_STORE], 'readwrite');
        tx.objectStore(STORE_NAME).put({key, blob, updatedAt: now} satisfies CachedAudioEntry);
        tx.objectStore(META_STORE).put({key, size: blob.size, updatedAt: now} satisfies CachedAudioMeta);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error ?? new Error('IndexedDB write aborted'));
      });
      lastTouchAt.set(key, now);
      recordIdbWrite(performance.now() - startedAt);
      scheduleEviction(db);
    } catch {
      // Cache failure never blocks audio playback
    }
  })();

  inFlightWrites.set(key, writePromise);
  try {
    await writePromise;
  } finally {
    if (inFlightWrites.get(key) === writePromise) {
      inFlightWrites.delete(key);
    }
  }
}

export function putCachedAudioBackground(key: string, blob: Blob): void {
  if (inFlightWrites.has(key)) return;
  void putCachedAudio(key, blob).catch(() => {});
}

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
      const validRows = metaRows.filter((r) => isCurrentSchemaKey(r.key));
      const bytes = validRows.reduce((sum, r) => sum + (r.size ?? 0), 0);
      return {count: validRows.length, bytes};
    }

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
  lastTouchAt.clear();
  for (const listener of cacheClearListeners) {
    try {
      listener();
    } catch {
      // ignore listener errors
    }
  }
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
