import {SAMPLE_BOOKS} from '../data/sampleBooks';
import {
  DEFAULT_GEMINI_STYLE_PROMPT,
  GEMINI_TTS_MODELS,
  getBuiltInVoiceMeta,
} from '../data/voices';
import type {BookDocument, ExtendedVoiceItem, ReaderSettings} from '../types/reader';

const BOOKS_KEY = 'qingyun_books_v1';
const ACTIVE_BOOK_KEY = 'qingyun_active_book_v1';
const PROGRESS_KEY = 'qingyun_progress_v1';
const SETTINGS_KEY = 'qingyun_settings_v5';
const LEGACY_SETTINGS_KEYS = ['qingyun_settings_v4', 'qingyun_settings_v3', 'qingyun_settings_v2'];
const EXTENDED_VOICES_KEY = 'qingyun_extended_voices_v1';

const REMOVED_BUILTIN_IDS = new Set(['builtin-victoria-harbour', 'builtin-tongsui-night']);

export const DEFAULT_SETTINGS: ReaderSettings = {
  theme: 'paper',
  font: 'song',
  fontSize: 19,
  lineHeight: 1.9,
  autoScroll: true,
  ttsMode: 'gemini',
  playbackRate: 1.0,
  pitchOffset: 0,
  scriptMode: true,
  geminiDirect: {
    apiKey: '',
    model: 'gemini-3.8-flash-lite-tts',
    prebuiltVoice: 'Leda',
    voiceDisplayName: 'Leda',
    stylePrompt: DEFAULT_GEMINI_STYLE_PROMPT,
    favoriteVoices: [],
  },
  customLocalTts: {
    endpointUrl: '',
    refAudioPath: '',
    promptText: '',
    promptLang: 'zh',
    textLang: 'zh',
  },
};

export function loadProgressMap(): Record<string, number> {
  try {
    const raw = localStorage.getItem(PROGRESS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, number>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function saveProgressMap(map: Record<string, number>): void {
  try {
    localStorage.setItem(PROGRESS_KEY, JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
}

export function loadBooks(): BookDocument[] {
  const progressMap = loadProgressMap();
  const applyProgress = (list: BookDocument[]): BookDocument[] =>
    list.map((b) => {
      const p = progressMap[b.id];
      if (typeof p === 'number' && Number.isFinite(p)) {
        const clamped = Math.min(Math.max(0, p), Math.max(0, b.paragraphs.length - 1));
        return {...b, lastParagraphIndex: clamped};
      }
      return b;
    });

  try {
    const raw = localStorage.getItem(BOOKS_KEY);
    if (!raw) return applyProgress(SAMPLE_BOOKS);
    const parsed = JSON.parse(raw) as BookDocument[];
    if (!Array.isArray(parsed) || parsed.length === 0) {
      return applyProgress(SAMPLE_BOOKS);
    }

    // Drop legacy removed Cantonese built-in samples while preserving all user books
    const filtered = parsed.filter((b) => !REMOVED_BUILTIN_IDS.has(b.id));
    const hasScriptDemo = filtered.some((b) => b.id === 'builtin-midnight-script');
    if (!hasScriptDemo) {
      const demo = SAMPLE_BOOKS.find((b) => b.id === 'builtin-midnight-script');
      if (demo) filtered.unshift(demo);
    }
    return applyProgress(filtered.length > 0 ? filtered : SAMPLE_BOOKS);
  } catch {
    return applyProgress(SAMPLE_BOOKS);
  }
}

export function saveBooks(books: BookDocument[]): void {
  try {
    localStorage.setItem(BOOKS_KEY, JSON.stringify(books));
  } catch {
    // Quota exceeded or private browsing
  }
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
    let fromLegacy = false;
    if (!raw) {
      for (const legacyKey of LEGACY_SETTINGS_KEYS) {
        const legacyRaw = localStorage.getItem(legacyKey);
        if (legacyRaw) {
          raw = legacyRaw;
          fromLegacy = true;
          break;
        }
      }
    }
    if (!raw) return DEFAULT_SETTINGS;

    const parsed = JSON.parse(raw) as Partial<ReaderSettings>;

    const validMode =
      parsed.ttsMode === 'gemini' || parsed.ttsMode === 'gptsovits'
        ? parsed.ttsMode
        : DEFAULT_SETTINGS.ttsMode;

    // Upgrade legacy default to fast lite model on first migration while keeping explicit choices on v5+
    const parsedModel = parsed.geminiDirect?.model;
    const validGeminiModel =
      !fromLegacy && GEMINI_TTS_MODELS.some((m) => m.id === parsedModel)
        ? parsedModel!
        : parsedModel === 'gemini-2.5-flash-preview-tts'
          ? 'gemini-2.5-flash-preview-tts'
          : DEFAULT_SETTINGS.geminiDirect.model;

    const savedPrebuiltVoice = parsed.geminiDirect?.prebuiltVoice?.trim();
    const resolvedPrebuiltVoice = savedPrebuiltVoice || DEFAULT_SETTINGS.geminiDirect.prebuiltVoice;
    const builtInMeta = getBuiltInVoiceMeta(resolvedPrebuiltVoice);
    const resolvedDisplayName =
      parsed.geminiDirect?.voiceDisplayName?.trim() ||
      builtInMeta?.label ||
      resolvedPrebuiltVoice;

    const savedStylePrompt = parsed.geminiDirect?.stylePrompt;
    const resolvedStylePrompt =
      typeof savedStylePrompt === 'string' && savedStylePrompt.trim().length > 0
        ? savedStylePrompt
        : DEFAULT_GEMINI_STYLE_PROMPT;

    const favoriteVoices = Array.isArray(parsed.geminiDirect?.favoriteVoices)
      ? parsed.geminiDirect!.favoriteVoices.filter((x): x is string => typeof x === 'string')
      : [];

    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
      ttsMode: validMode,
      geminiDirect: {
        ...DEFAULT_SETTINGS.geminiDirect,
        ...(parsed.geminiDirect ?? {}),
        model: validGeminiModel,
        prebuiltVoice: resolvedPrebuiltVoice,
        voiceDisplayName: resolvedDisplayName,
        stylePrompt: resolvedStylePrompt,
        favoriteVoices,
      },
      customLocalTts: {
        ...DEFAULT_SETTINGS.customLocalTts,
        ...(parsed.customLocalTts ?? {}),
      },
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function saveSettings(settings: ReaderSettings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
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
