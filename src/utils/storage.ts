import {SAMPLE_BOOKS} from '../data/sampleBooks';
import {
  DEFAULT_GEMINI_STYLE_PROMPT,
  GEMINI_TTS_MODELS,
  VOICE_PROFILES,
} from '../data/voices';
import type {
  ActiveRouteMode,
  BackendSlotId,
  BookDocument,
  ReaderSettings,
} from '../types/reader';
import {
  deleteBookParagraphs,
  getCachedBookParagraphsSync,
  loadBookParagraphs,
  primeBookParagraphsMemory,
  saveBookParagraphs,
} from './bookContentDb';
import {recordBookSave} from './perfMonitor';

const LEGACY_BOOKS_KEY = 'qingyun_books_v1';
const BOOKS_META_KEY = 'qingyun_books_meta_v2';
const PROGRESS_KEY = 'qingyun_progress_v1';
const ACTIVE_BOOK_KEY = 'qingyun_active_book_v1';
const SETTINGS_KEY = 'qingyun_settings_v6';
const LEGACY_SETTINGS_KEYS = [
  'qingyun_settings_v5',
  'qingyun_settings_v4',
  'qingyun_settings_v3',
  'qingyun_settings_v2',
];
const API_KEY_STORAGE_KEY = 'qingyun_gemini_api_key';
const REMOVED_BUILTIN_IDS = new Set(['builtin-victoria-harbour', 'builtin-tongsui-night']);

interface StoredBookMeta {
  id: string;
  title: string;
  author: string;
  dialect: BookDocument['dialect'];
  charCount: number;
  paragraphCount: number;
  lastParagraphIndex: number;
  bookmarks: number[];
  bookmarkSnippets?: Record<number, string>;
  createdAt: number;
  isBuiltIn?: boolean;
}

const BUILTIN_MAP = new Map<string, BookDocument>(
  SAMPLE_BOOKS.map((b) => [
    b.id,
    {...b, paragraphCount: b.paragraphs.length, contentLoaded: true, isBuiltIn: true},
  ]),
);

let pendingLegacyMigration: Array<{id: string; paragraphs: string[]}> = [];

export const DEFAULT_SETTINGS: ReaderSettings = {
  theme: 'paper',
  font: 'song',
  fontSize: 19,
  lineHeight: 1.9,
  autoScroll: true,
  autoWarmup: true,
  voiceId: 'qingyun-xiaoxiao',
  playbackRate: 1.0,
  pitchOffset: 0,
  scriptMode: true,
  activeRoute: 'auto',
  autoFailover: true,
  backends: {
    pc1: {
      id: 'pc1',
      name: '电脑 1（主力机）',
      endpointUrl: '',
      preferredEngine: 'auto',
    },
    pc2: {
      id: 'pc2',
      name: '电脑 2（备用机）',
      endpointUrl: '',
      preferredEngine: 'auto',
    },
    cloud: {
      id: 'cloud',
      name: '24h 免费云端后端',
      endpointUrl: '',
      preferredEngine: 'edge',
    },
  },
  geminiDirect: {
    apiKey: '',
    model: 'gemini-3.8-flash-lite-tts',
    stylePrompt: DEFAULT_GEMINI_STYLE_PROMPT,
  },
};

function loadLegacyProgressMap(): Record<string, number> {
  try {
    const raw = localStorage.getItem(PROGRESS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, number>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function buildBookmarkSnippets(book: BookDocument): Record<number, string> | undefined {
  if (!book.bookmarks.length) return undefined;
  const snippets: Record<number, string> = {...(book.bookmarkSnippets ?? {})};
  for (const idx of book.bookmarks) {
    const p = book.paragraphs[idx];
    if (p) {
      snippets[idx] = p.slice(0, 48);
    }
  }
  return Object.keys(snippets).length > 0 ? snippets : undefined;
}

function toMeta(book: BookDocument): StoredBookMeta {
  return {
    id: book.id,
    title: book.title,
    author: book.author,
    dialect: book.dialect,
    charCount: book.charCount,
    paragraphCount: book.paragraphCount ?? book.paragraphs.length,
    lastParagraphIndex: book.lastParagraphIndex,
    bookmarks: book.bookmarks,
    bookmarkSnippets: buildBookmarkSnippets(book),
    createdAt: book.createdAt,
    isBuiltIn: book.isBuiltIn,
  };
}

function ensureBuiltInBooks(list: BookDocument[]): BookDocument[] {
  const filtered = list.filter((b) => !REMOVED_BUILTIN_IDS.has(b.id));
  const hasScriptDemo = filtered.some((b) => b.id === 'builtin-midnight-script');
  if (!hasScriptDemo) {
    const demo = BUILTIN_MAP.get('builtin-midnight-script');
    if (demo) return [demo, ...filtered];
  }
  return filtered.length > 0
    ? filtered
    : SAMPLE_BOOKS.map((b) => ({
        ...b,
        paragraphCount: b.paragraphs.length,
        contentLoaded: true,
        isBuiltIn: true,
      }));
}

export function loadBooks(): BookDocument[] {
  const legacyProgress = loadLegacyProgressMap();
  try {
    const metaRaw = localStorage.getItem(BOOKS_META_KEY);
    if (metaRaw) {
      const metas = JSON.parse(metaRaw) as StoredBookMeta[];
      if (Array.isArray(metas) && metas.length > 0) {
        const docs: BookDocument[] = metas.map((meta) => {
          const builtIn = BUILTIN_MAP.get(meta.id);
          const progressOverride = legacyProgress[meta.id];
          const savedIdx =
            typeof meta.lastParagraphIndex === 'number'
              ? meta.lastParagraphIndex
              : (progressOverride ?? 0);

          if (builtIn) {
            return {
              ...builtIn,
              lastParagraphIndex: savedIdx,
              bookmarks: Array.isArray(meta.bookmarks) ? meta.bookmarks : [],
              bookmarkSnippets: meta.bookmarkSnippets,
              paragraphCount: builtIn.paragraphs.length,
              contentLoaded: true,
            };
          }
          const memParagraphs = getCachedBookParagraphsSync(meta.id);
          return {
            id: meta.id,
            title: meta.title,
            author: meta.author,
            dialect: meta.dialect,
            paragraphs: memParagraphs ?? [],
            paragraphCount: meta.paragraphCount ?? memParagraphs?.length ?? 0,
            bookmarkSnippets: meta.bookmarkSnippets,
            contentLoaded: memParagraphs !== null,
            charCount: meta.charCount,
            lastParagraphIndex: savedIdx,
            bookmarks: Array.isArray(meta.bookmarks) ? meta.bookmarks : [],
            createdAt: meta.createdAt,
            isBuiltIn: false,
          };
        });
        return ensureBuiltInBooks(docs);
      }
    }

    const legacyRaw = localStorage.getItem(LEGACY_BOOKS_KEY);
    if (!legacyRaw) {
      return SAMPLE_BOOKS.map((b) => ({
        ...b,
        lastParagraphIndex: legacyProgress[b.id] ?? 0,
        paragraphCount: b.paragraphs.length,
        contentLoaded: true,
        isBuiltIn: true,
      }));
    }

    const legacyParsed = JSON.parse(legacyRaw) as BookDocument[];
    if (!Array.isArray(legacyParsed) || legacyParsed.length === 0) {
      return SAMPLE_BOOKS.map((b) => ({
        ...b,
        paragraphCount: b.paragraphs.length,
        contentLoaded: true,
        isBuiltIn: true,
      }));
    }

    const hydrated: BookDocument[] = legacyParsed
      .filter((b) => !REMOVED_BUILTIN_IDS.has(b.id))
      .map((book) => {
        const paragraphs = Array.isArray(book.paragraphs) ? book.paragraphs : [];
        const isBuiltIn = BUILTIN_MAP.has(book.id) || Boolean(book.isBuiltIn);
        if (!isBuiltIn && paragraphs.length > 0) {
          primeBookParagraphsMemory(book.id, paragraphs);
          pendingLegacyMigration.push({id: book.id, paragraphs});
        }
        return {
          ...book,
          isBuiltIn,
          lastParagraphIndex: legacyProgress[book.id] ?? book.lastParagraphIndex ?? 0,
          paragraphs,
          paragraphCount: paragraphs.length,
          bookmarkSnippets: buildBookmarkSnippets(book),
          contentLoaded: true,
        };
      });

    const result = ensureBuiltInBooks(hydrated);
    saveBooksMeta(result);
    return result;
  } catch {
    return SAMPLE_BOOKS.map((b) => ({
      ...b,
      paragraphCount: b.paragraphs.length,
      contentLoaded: true,
      isBuiltIn: true,
    }));
  }
}

export async function flushPendingLegacyMigration(): Promise<void> {
  if (pendingLegacyMigration.length === 0) return;
  const batch = pendingLegacyMigration;
  pendingLegacyMigration = [];
  for (const item of batch) {
    await saveBookParagraphs(item.id, item.paragraphs);
  }
}

export function saveBooksMeta(books: BookDocument[]): void {
  const startedAt = performance.now();
  try {
    const metas = books.map(toMeta);
    localStorage.setItem(BOOKS_META_KEY, JSON.stringify(metas));
    recordBookSave(performance.now() - startedAt);
  } catch {
    // ignore quota errors
  }
}

export async function persistBookContent(book: BookDocument): Promise<void> {
  if (book.isBuiltIn || book.paragraphs.length === 0) return;
  await saveBookParagraphs(book.id, book.paragraphs);
}

export async function hydrateBookParagraphs(bookId: string): Promise<string[] | null> {
  const builtIn = BUILTIN_MAP.get(bookId);
  if (builtIn) return builtIn.paragraphs;

  const fromDb = await loadBookParagraphs(bookId);
  if (fromDb && fromDb.length > 0) return fromDb;

  try {
    const legacyRaw = localStorage.getItem(LEGACY_BOOKS_KEY);
    if (legacyRaw) {
      const legacyBooks = JSON.parse(legacyRaw) as BookDocument[];
      const match = Array.isArray(legacyBooks)
        ? legacyBooks.find((b) => b.id === bookId)
        : undefined;
      if (match && Array.isArray(match.paragraphs) && match.paragraphs.length > 0) {
        primeBookParagraphsMemory(bookId, match.paragraphs);
        void saveBookParagraphs(bookId, match.paragraphs);
        return match.paragraphs;
      }
    }
  } catch {
    // ignore
  }
  return null;
}

export function removeBookContent(bookId: string): void {
  void deleteBookParagraphs(bookId);
}

export function loadActiveBookId(books: BookDocument[]): string {
  try {
    const saved = localStorage.getItem(ACTIVE_BOOK_KEY);
    if (saved && books.some((b) => b.id === saved)) {
      return saved;
    }
  } catch {
    // ignore
  }
  return books[0]?.id ?? SAMPLE_BOOKS[0].id;
}

export function saveActiveBookId(id: string): void {
  try {
    localStorage.setItem(ACTIVE_BOOK_KEY, id);
  } catch {
    // ignore
  }
}

function normalizeEndpointUrl(url?: string): string {
  return (url ?? '').trim().replace(/\/+$/, '');
}

export function loadSettings(): ReaderSettings {
  try {
    let raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) {
      for (const legacyKey of LEGACY_SETTINGS_KEYS) {
        const candidate = localStorage.getItem(legacyKey);
        if (candidate) {
          raw = candidate;
          break;
        }
      }
    }

    const standaloneKey = localStorage.getItem(API_KEY_STORAGE_KEY) ?? '';
    if (!raw) {
      return {
        ...DEFAULT_SETTINGS,
        geminiDirect: {
          ...DEFAULT_SETTINGS.geminiDirect,
          apiKey: standaloneKey,
        },
      };
    }

    const parsed = JSON.parse(raw) as Partial<ReaderSettings> & {
      geminiApiKey?: string;
      geminiModel?: string;
      customLocalTts?: {endpointUrl?: string};
    };

    const validVoice = VOICE_PROFILES.some((v) => v.id === parsed.voiceId)
      ? parsed.voiceId!
      : DEFAULT_SETTINGS.voiceId;

    const validRoutes: ActiveRouteMode[] = ['auto', 'pc1', 'pc2', 'cloud', 'gemini'];
    const resolvedRoute: ActiveRouteMode = validRoutes.includes(parsed.activeRoute as ActiveRouteMode)
      ? (parsed.activeRoute as ActiveRouteMode)
      : DEFAULT_SETTINGS.activeRoute;

    const legacyApiKey =
      parsed.geminiDirect?.apiKey || parsed.geminiApiKey || standaloneKey || '';

    const rawModel = parsed.geminiDirect?.model || parsed.geminiModel;
    const validModel = GEMINI_TTS_MODELS.some((m) => m.id === rawModel)
      ? (rawModel as ReaderSettings['geminiDirect']['model'])
      : DEFAULT_SETTINGS.geminiDirect.model;

    const legacyLocalEndpoint = normalizeEndpointUrl(parsed.customLocalTts?.endpointUrl);
    const savedPc1Url = normalizeEndpointUrl(parsed.backends?.pc1?.endpointUrl) || legacyLocalEndpoint;
    const savedPc2Url = normalizeEndpointUrl(parsed.backends?.pc2?.endpointUrl);
    const savedCloudUrl = normalizeEndpointUrl(parsed.backends?.cloud?.endpointUrl);

    return {
      ...DEFAULT_SETTINGS,
      theme: parsed.theme ?? DEFAULT_SETTINGS.theme,
      font: parsed.font ?? DEFAULT_SETTINGS.font,
      fontSize: typeof parsed.fontSize === 'number' ? parsed.fontSize : DEFAULT_SETTINGS.fontSize,
      lineHeight: typeof parsed.lineHeight === 'number' ? parsed.lineHeight : DEFAULT_SETTINGS.lineHeight,
      autoScroll: parsed.autoScroll !== undefined ? Boolean(parsed.autoScroll) : true,
      autoWarmup: parsed.autoWarmup !== undefined ? Boolean(parsed.autoWarmup) : true,
      voiceId: validVoice,
      playbackRate: typeof parsed.playbackRate === 'number' ? parsed.playbackRate : 1.0,
      pitchOffset: typeof parsed.pitchOffset === 'number' ? parsed.pitchOffset : 0,
      scriptMode: parsed.scriptMode !== undefined ? Boolean(parsed.scriptMode) : true,
      activeRoute: resolvedRoute,
      autoFailover: parsed.autoFailover !== undefined ? Boolean(parsed.autoFailover) : true,
      backends: {
        pc1: {
          ...DEFAULT_SETTINGS.backends.pc1,
          ...(parsed.backends?.pc1 ?? {}),
          id: 'pc1',
          endpointUrl: savedPc1Url,
        },
        pc2: {
          ...DEFAULT_SETTINGS.backends.pc2,
          ...(parsed.backends?.pc2 ?? {}),
          id: 'pc2',
          endpointUrl: savedPc2Url,
        },
        cloud: {
          ...DEFAULT_SETTINGS.backends.cloud,
          ...(parsed.backends?.cloud ?? {}),
          id: 'cloud',
          endpointUrl: savedCloudUrl,
        },
      },
      geminiDirect: {
        apiKey: legacyApiKey.trim(),
        model: validModel,
        stylePrompt:
          parsed.geminiDirect?.stylePrompt?.trim() || DEFAULT_GEMINI_STYLE_PROMPT,
      },
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function saveSettings(settings: ReaderSettings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    localStorage.setItem(API_KEY_STORAGE_KEY, settings.geminiDirect.apiKey ?? '');
  } catch {
    // ignore
  }
}

/**
 * Checks if the user scanned a QR code generated by the Windows 1-click PC launcher
 * or Cloudflare Worker (`?bindSlot=pc1|pc2|cloud&url=https://...&name=...`).
 * Automatically binds the node in localStorage without typing a single character on iPhone!
 */
export function consumeUrlNodeBinding(
  currentSettings: ReaderSettings,
): {nextSettings: ReaderSettings; boundMessage: string} | null {
  if (typeof window === 'undefined') return null;
  try {
    const params = new URLSearchParams(window.location.search);
    const slotParam = params.get('bindSlot') as BackendSlotId | null;
    const rawUrl = params.get('url')?.trim();
    const customName = params.get('name')?.trim();

    if (!slotParam || !['pc1', 'pc2', 'cloud'].includes(slotParam) || !rawUrl) {
      return null;
    }

    const cleanEndpoint = normalizeEndpointUrl(rawUrl);
    if (!/^https?:\/\//i.test(cleanEndpoint)) {
      return null;
    }

    const prevSlot = currentSettings.backends[slotParam];
    const resolvedName = customName || prevSlot.name;

    const nextSettings: ReaderSettings = {
      ...currentSettings,
      activeRoute: slotParam,
      backends: {
        ...currentSettings.backends,
        [slotParam]: {
          ...prevSlot,
          name: resolvedName,
          endpointUrl: cleanEndpoint,
        },
      },
    };

    // Clean query params from address bar so refreshing doesn't re-trigger toast
    params.delete('bindSlot');
    params.delete('url');
    params.delete('name');
    const nextQuery = params.toString();
    const cleanBrowserUrl = `${window.location.pathname}${nextQuery ? `?${nextQuery}` : ''}${window.location.hash}`;
    window.history.replaceState({}, '', cleanBrowserUrl);

    saveSettings(nextSettings);
    return {
      nextSettings,
      boundMessage: `已扫码绑定「${resolvedName}」，现在可直接畅读万字长文！`,
    };
  } catch {
    return null;
  }
}
