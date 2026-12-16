import {recordBookSave} from './perfMonitor';

const DB_NAME = 'qingyun-book-content-v1';
const STORE_NAME = 'contents';
const DB_VERSION = 1;

interface StoredBookContent {
  id: string;
  paragraphs: string[];
  updatedAt: number;
}

let dbPromise: Promise<IDBDatabase> | null = null;
const memoryParagraphsCache = new Map<string, string[]>();
const inFlightSaves = new Map<string, Promise<void>>();

function openContentDb(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('IndexedDB not available'));
  }
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, {keyPath: 'id'});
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

export function getCachedBookParagraphsSync(bookId: string): string[] | null {
  return memoryParagraphsCache.get(bookId) ?? null;
}

export function primeBookParagraphsMemory(bookId: string, paragraphs: string[]): void {
  memoryParagraphsCache.set(bookId, paragraphs);
}

export async function loadBookParagraphs(bookId: string): Promise<string[] | null> {
  const mem = memoryParagraphsCache.get(bookId);
  if (mem) return mem;

  try {
    const db = await openContentDb();
    const paragraphs = await new Promise<string[] | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(bookId);
      req.onsuccess = () => {
        const row = req.result as StoredBookContent | undefined;
        resolve(Array.isArray(row?.paragraphs) ? row.paragraphs : null);
      };
      req.onerror = () => reject(req.error);
    });
    if (paragraphs) {
      memoryParagraphsCache.set(bookId, paragraphs);
    }
    return paragraphs;
  } catch {
    return null;
  }
}

export async function saveBookParagraphs(bookId: string, paragraphs: string[]): Promise<void> {
  memoryParagraphsCache.set(bookId, paragraphs);

  const existing = inFlightSaves.get(bookId);
  if (existing) {
    await existing;
  }

  const startedAt = performance.now();
  const promise = (async () => {
    try {
      const db = await openContentDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        store.put({
          id: bookId,
          paragraphs,
          updatedAt: Date.now(),
        } satisfies StoredBookContent);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error ?? new Error('Book content IndexedDB write aborted'));
      });
      recordBookSave(performance.now() - startedAt);
    } catch {
      // Do not crash UI if IndexedDB is unavailable
    }
  })();

  inFlightSaves.set(bookId, promise);
  try {
    await promise;
  } finally {
    if (inFlightSaves.get(bookId) === promise) {
      inFlightSaves.delete(bookId);
    }
  }
}

export async function deleteBookParagraphs(bookId: string): Promise<void> {
  memoryParagraphsCache.delete(bookId);
  try {
    const db = await openContentDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(bookId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  } catch {
    // ignore
  }
}
