import {SAMPLE_BOOKS} from '../data/sampleBooks';
import {
  DEFAULT_GEMINI_STYLE_PROMPT,
  GEMINI_PREBUILT_VOICES,
  GEMINI_TTS_MODELS,
} from '../data/voices';
import type {
  ActivePcSlot,
  BookDocument,
  ExtendedVoiceItem,
  GptSovitsLang,
  ReaderSettings,
  TtsEngineMode,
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
const SETTINGS_KEY = 'qingyun_settings_v7';
const LEGACY_SETTINGS_KEYS = [
  'qingyun_settings_v6',
  'qingyun_settings_v5',
  'qingyun_settings_v4',
  'qingyun_settings_v3',
  'qingyun_settings_v2',
];
const API_KEY_STORAGE_KEY = 'qingyun_gemini_api_key';
const EXTENDED_VOICES_KEY = 'qingyun_extended_voices_v1';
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
  ttsMode: 'gemini',
  playbackRate: 1.0,
  pitchOffset: 0,
  scriptMode: true,
  geminiDirect: {
    apiKey: '',
    model: 'gemini-3.8-flash-lite-tts',
    prebuiltVoice: GEMINI_PREBUILT_VOICES[0].id, // 'Leda'
    voiceDisplayName: GEMINI_PREBUILT_VOICES[0].label,
    stylePrompt: DEFAULT_GEMINI_STYLE_PROMPT,
    favoriteVoices: ['Leda', 'Zephyr'],
  },
  customLocalTts: {
    endpointUrl: '',
    secondaryEndpointUrl: '',
    activePc: 'auto',
    refAudioPath: '',
    promptText: '',
    promptLang: 'zh',
    textLang: 'zh',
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

let progressCache: Record<string, number> | null = null;
let pendingProgressTimer: ReturnType<typeof setTimeout> | null = null;

function getProgressMap(): Record<string, number> {
  if (!progressCache) {
    progressCache = loadLegacyProgressMap();
  }
  return progressCache;
}

function flushProgressMap(): void {
  if (pendingProgressTimer !== null) {
    clearTimeout(pendingProgressTimer);
    pendingProgressTimer = null;
  }
  if (!progressCache) return;
  try {
    localStorage.setItem(PROGRESS_KEY, JSON.stringify(progressCache));
  } catch {
    // ignore quota errors
  }
}

export function saveBookProgressImmediate(bookId: string, paragraphIndex: number): void {
  const map = getProgressMap();
  map[bookId] = paragraphIndex;
  flushProgressMap();
}

export function saveBookProgressThrottled(
  bookId: string,
  paragraphIndex: number,
  throttleMs = 4000,
): void {
  const map = getProgressMap();
  map[bookId] = paragraphIndex;
  if (pendingProgressTimer !== null) return;
  pendingProgressTimer = setTimeout(() => {
    pendingProgressTimer = null;
    try {
      localStorage.setItem(PROGRESS_KEY, JSON.stringify(map));
    } catch {
      // ignore quota errors
    }
  }, throttleMs);
}

export function loadBooks(): BookDocument[] {
  const legacyProgress = getProgressMap();
  try {
    const metaRaw = localStorage.getItem(BOOKS_META_KEY);
    if (metaRaw) {
      const metas = JSON.parse(metaRaw) as StoredBookMeta[];
      if (Array.isArray(metas) && metas.length > 0) {
        const docs: BookDocument[] = metas.map((meta) => {
          const builtIn = BUILTIN_MAP.get(meta.id);
          const progressOverride = legacyProgress[meta.id];
          const savedIdx =
            typeof progressOverride === 'number'
              ? progressOverride
              : typeof meta.lastParagraphIndex === 'number'
                ? meta.lastParagraphIndex
                : 0;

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

export function saveBooksMeta(
  books: BookDocument[],
  liveProgress?: Record<string, number>,
): void {
  const startedAt = performance.now();
  try {
    const progressMap = getProgressMap();
    const metas = books.map((book) => {
      const mergedIdx =
        liveProgress && typeof liveProgress[book.id] === 'number'
          ? liveProgress[book.id]
          : book.lastParagraphIndex;
      progressMap[book.id] = mergedIdx;
      return {
        ...toMeta(book),
        lastParagraphIndex: mergedIdx,
      };
    });
    localStorage.setItem(BOOKS_META_KEY, JSON.stringify(metas));
    flushProgressMap();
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

export function loadSettings(): ReaderSettings {
  try {
    let raw = localStorage.getItem(SETTINGS_KEY);
    const standaloneKey = (localStorage.getItem(API_KEY_STORAGE_KEY) ?? '').trim();

    // Gather legacy fields across older versions so existing API key & GPT-SoVITS config never get lost
    const legacySnapshots: Array<Record<string, unknown>> = [];
    for (const key of LEGACY_SETTINGS_KEYS) {
      const item = localStorage.getItem(key);
      if (item) {
        if (!raw) raw = item;
        try {
          legacySnapshots.push(JSON.parse(item) as Record<string, unknown>);
        } catch {
          // ignore
        }
      }
    }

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
      backends?: {pc1?: {endpointUrl?: string}; pc2?: {endpointUrl?: string}};
    };

    // Recover API key from current or any older snapshot
    let recoveredApiKey =
      parsed.geminiDirect?.apiKey?.trim() ||
      parsed.geminiApiKey?.trim() ||
      standaloneKey;

    if (!recoveredApiKey) {
      for (const snap of legacySnapshots) {
        const gd = snap.geminiDirect as {apiKey?: string} | undefined;
        const k = gd?.apiKey?.trim() || (snap.geminiApiKey as string | undefined)?.trim();
        if (k) {
          recoveredApiKey = k;
          break;
        }
      }
    }

    // Recover GPT-SoVITS / PC endpoints from current or older snapshots
    let recoveredLocal = parsed.customLocalTts;
    if (!recoveredLocal?.endpointUrl && !recoveredLocal?.secondaryEndpointUrl) {
      for (const snap of legacySnapshots) {
        const cl = snap.customLocalTts as ReaderSettings['customLocalTts'] | undefined;
        if (cl?.endpointUrl || cl?.secondaryEndpointUrl) {
          recoveredLocal = cl;
          break;
        }
      }
    }

    let fallbackPc1Url = parsed.backends?.pc1?.endpointUrl?.trim() ?? '';
    let fallbackPc2Url = parsed.backends?.pc2?.endpointUrl?.trim() ?? '';
    if (!fallbackPc1Url || !fallbackPc2Url) {
      for (const snap of legacySnapshots) {
        const b = snap.backends as
          | {pc1?: {endpointUrl?: string}; pc2?: {endpointUrl?: string}}
          | undefined;
        if (!fallbackPc1Url && b?.pc1?.endpointUrl) {
          fallbackPc1Url = b.pc1.endpointUrl.trim();
        }
        if (!fallbackPc2Url && b?.pc2?.endpointUrl) {
          fallbackPc2Url = b.pc2.endpointUrl.trim();
        }
      }
    }

    const resolvedEndpointUrl = (recoveredLocal?.endpointUrl ?? fallbackPc1Url).trim();
    const resolvedSecondaryUrl = (recoveredLocal?.secondaryEndpointUrl ?? fallbackPc2Url).trim();

    const validActivePcs: ActivePcSlot[] = ['auto', 'pc1', 'pc2'];
    const activePc: ActivePcSlot = validActivePcs.includes(recoveredLocal?.activePc as ActivePcSlot)
      ? (recoveredLocal!.activePc as ActivePcSlot)
      : 'auto';

    const validMode: TtsEngineMode =
      parsed.ttsMode === 'gptsovits' ? 'gptsovits' : 'gemini';

    // Default upgrade to fastest free model (gemini-3.8-flash-lite-tts) unless user explicitly chose another valid model
    const rawModel = parsed.geminiDirect?.model || parsed.geminiModel;
    const validModel = GEMINI_TTS_MODELS.some((m) => m.id === rawModel)
      ? (rawModel as ReaderSettings['geminiDirect']['model'])
      : 'gemini-3.8-flash-lite-tts';

    const savedVoiceId = parsed.geminiDirect?.prebuiltVoice?.trim() || 'Leda';
    const builtInMatch = GEMINI_PREBUILT_VOICES.find((v) => v.id === savedVoiceId);
    const savedDisplayName =
      parsed.geminiDirect?.voiceDisplayName?.trim() ||
      builtInMatch?.label ||
      savedVoiceId;

    const favs = Array.isArray(parsed.geminiDirect?.favoriteVoices)
      ? parsed.geminiDirect!.favoriteVoices.filter((x) => typeof x === 'string' && x.trim().length > 0)
      : DEFAULT_SETTINGS.geminiDirect.favoriteVoices;

    const validLangs: GptSovitsLang[] = ['zh', 'yue', 'en', 'auto'];
    const promptLang: GptSovitsLang = validLangs.includes(recoveredLocal?.promptLang as GptSovitsLang)
      ? (recoveredLocal!.promptLang as GptSovitsLang)
      : 'zh';
    const textLang: GptSovitsLang = validLangs.includes(recoveredLocal?.textLang as GptSovitsLang)
      ? (recoveredLocal!.textLang as GptSovitsLang)
      : 'zh';

    return {
      ...DEFAULT_SETTINGS,
      theme: parsed.theme ?? DEFAULT_SETTINGS.theme,
      font: parsed.font ?? DEFAULT_SETTINGS.font,
      fontSize: typeof parsed.fontSize === 'number' ? parsed.fontSize : DEFAULT_SETTINGS.fontSize,
      lineHeight: typeof parsed.lineHeight === 'number' ? parsed.lineHeight : DEFAULT_SETTINGS.lineHeight,
      autoScroll: parsed.autoScroll !== undefined ? Boolean(parsed.autoScroll) : true,
      autoWarmup: parsed.autoWarmup !== undefined ? Boolean(parsed.autoWarmup) : true,
      ttsMode: validMode,
      playbackRate: typeof parsed.playbackRate === 'number' ? parsed.playbackRate : 1.0,
      pitchOffset: typeof parsed.pitchOffset === 'number' ? parsed.pitchOffset : 0,
      scriptMode: parsed.scriptMode !== undefined ? Boolean(parsed.scriptMode) : true,
      geminiDirect: {
        apiKey: recoveredApiKey || '',
        model: validModel,
        prebuiltVoice: savedVoiceId,
        voiceDisplayName: savedDisplayName,
        stylePrompt:
          parsed.geminiDirect?.stylePrompt?.trim() || DEFAULT_GEMINI_STYLE_PROMPT,
        favoriteVoices: favs,
      },
      customLocalTts: {
        endpointUrl: resolvedEndpointUrl,
        secondaryEndpointUrl: resolvedSecondaryUrl,
        activePc,
        refAudioPath: (recoveredLocal?.refAudioPath ?? '').trim(),
        promptText: (recoveredLocal?.promptText ?? '').trim(),
        promptLang,
        textLang,
      },
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function saveSettings(settings: ReaderSettings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    if (settings.geminiDirect.apiKey) {
      localStorage.setItem(API_KEY_STORAGE_KEY, settings.geminiDirect.apiKey);
    }
  } catch {
    // ignore
  }
}

export function loadExtendedVoices(): ExtendedVoiceItem[] {
  try {
    const raw = localStorage.getItem(EXTENDED_VOICES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as ExtendedVoiceItem[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveExtendedVoices(voices: ExtendedVoiceItem[]): void {
  try {
    localStorage.setItem(EXTENDED_VOICES_KEY, JSON.stringify(voices));
  } catch {
    // ignore
  }
}

export function parseEndpointBindingParams(
  rawSearch: string,
  currentSettings: ReaderSettings,
): {nextSettings: ReaderSettings; message: string; cleanedQuery: string} | null {
  try {
    const params = new URLSearchParams(rawSearch);
    const bindLocalVal = params.get('bindLocal')?.trim();
    const legacyBindSlot = params.get('bindSlot')?.trim();
    const rawUrl = bindLocalVal || (legacyBindSlot ? params.get('url')?.trim() : '');
    if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) return null;

    const rawSlot = (params.get('slot') ?? legacyBindSlot ?? 'pc1').trim().toLowerCase();
    const slotParam: 'pc1' | 'pc2' =
      rawSlot === 'pc2' || rawSlot === 'cloud' ? 'pc2' : 'pc1';
    const customName = params.get('name')?.trim() || '';
    const cleanUrl = rawUrl.replace(/\/+$/, '');

    const nextSettings: ReaderSettings = {
      ...currentSettings,
      ttsMode: 'gptsovits',
      customLocalTts: {
        ...currentSettings.customLocalTts,
        activePc: slotParam,
        ...(slotParam === 'pc2'
          ? {secondaryEndpointUrl: cleanUrl}
          : {endpointUrl: cleanUrl}),
      },
    };

    params.delete('bindLocal');
    params.delete('slot');
    params.delete('bindSlot');
    params.delete('url');
    params.delete('name');

    const slotLabel = slotParam === 'pc2' ? '电脑 2（备用节点）' : '电脑 1（主力节点）';
    const message = customName
      ? `已将「${customName}」绑定到${slotLabel}，现在可直接畅听！`
      : `已绑定你的 Tailscale「${slotLabel}」极速后端，现在可直接畅听！`;

    return {
      nextSettings,
      message,
      cleanedQuery: params.toString(),
    };
  } catch {
    return null;
  }
}

export function consumeLocalEndpointBinding(
  currentSettings: ReaderSettings,
): {nextSettings: ReaderSettings; message: string} | null {
  if (typeof window === 'undefined') return null;
  const parsed = parseEndpointBindingParams(window.location.search, currentSettings);
  if (!parsed) return null;

  try {
    const cleanBrowserUrl = `${window.location.pathname}${parsed.cleanedQuery ? `?${parsed.cleanedQuery}` : ''}${window.location.hash}`;
    window.history.replaceState({}, '', cleanBrowserUrl);
  } catch {
    // ignore history errors
  }
  saveSettings(parsed.nextSettings);
  return {
    nextSettings: parsed.nextSettings,
    message: parsed.message,
  };
}

