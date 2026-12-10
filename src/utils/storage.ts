import {SAMPLE_BOOKS} from '../data/sampleBooks';
import {
  DEFAULT_GEMINI_STYLE_PROMPT,
  GEMINI_TTS_MODELS,
  getBuiltInVoiceMeta,
} from '../data/voices';
import type {BookDocument, ExtendedVoiceItem, ReaderSettings} from '../types/reader';

const BOOKS_KEY = 'qingyun_books_v1';
const ACTIVE_BOOK_KEY = 'qingyun_active_book_v1';
const SETTINGS_KEY = 'qingyun_settings_v4';
const LEGACY_SETTINGS_KEYS = ['qingyun_settings_v3', 'qingyun_settings_v2'];
const EXTENDED_VOICES_KEY = 'qingyun_extended_voices_v1';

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
    model: 'gemini-3.8-flash-tts',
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

export function loadBooks(): BookDocument[] {
  try {
    const raw = localStorage.getItem(BOOKS_KEY);
    if (!raw) return SAMPLE_BOOKS;
    const parsed = JSON.parse(raw) as BookDocument[];
    if (!Array.isArray(parsed) || parsed.length === 0) {
      return SAMPLE_BOOKS;
    }
    const hasScriptDemo = parsed.some((b) => b.id === 'builtin-midnight-script');
    if (!hasScriptDemo) {
      const demo = SAMPLE_BOOKS.find((b) => b.id === 'builtin-midnight-script');
      if (demo) return [demo, ...parsed];
    }
    return parsed;
  } catch {
    return SAMPLE_BOOKS;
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
    if (!raw) {
      for (const legacyKey of LEGACY_SETTINGS_KEYS) {
        const legacyRaw = localStorage.getItem(legacyKey);
        if (legacyRaw) {
          raw = legacyRaw;
          break;
        }
      }
    }
    if (!raw) return DEFAULT_SETTINGS;

    const parsed = JSON.parse(raw) as Partial<ReaderSettings> & {voiceId?: string};

    const validMode =
      parsed.ttsMode === 'gemini' || parsed.ttsMode === 'gptsovits'
        ? parsed.ttsMode
        : DEFAULT_SETTINGS.ttsMode;

    const validGeminiModel = GEMINI_TTS_MODELS.some((m) => m.id === parsed.geminiDirect?.model)
      ? parsed.geminiDirect!.model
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
