import {SAMPLE_BOOKS} from '../data/sampleBooks';
import {GEMINI_PREBUILT_VOICES, GEMINI_TTS_MODELS, VOICE_PROFILES} from '../data/voices';
import type {BookDocument, ReaderSettings} from '../types/reader';

const BOOKS_KEY = 'qingyun_books_v1';
const ACTIVE_BOOK_KEY = 'qingyun_active_book_v1';
const SETTINGS_KEY = 'qingyun_settings_v3';
const LEGACY_SETTINGS_KEY = 'qingyun_settings_v2';

export const DEFAULT_SETTINGS: ReaderSettings = {
  theme: 'paper',
  font: 'song',
  fontSize: 19,
  lineHeight: 1.9,
  autoScroll: true,
  ttsMode: 'gemini',
  voiceId: 'gemini-intellectual-yujie',
  playbackRate: 1.0,
  pitchOffset: 0,
  scriptMode: true,
  geminiDirect: {
    apiKey: '',
    model: 'gemini-2.5-flash-preview-tts',
    prebuiltVoice: 'Aoede',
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
    // Ensure newly added built-in screenplay demo is available if user has old bookshelf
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
    const raw = localStorage.getItem(SETTINGS_KEY) ?? localStorage.getItem(LEGACY_SETTINGS_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<ReaderSettings>;

    const validVoice = VOICE_PROFILES.some((v) => v.id === parsed.voiceId)
      ? parsed.voiceId!
      : DEFAULT_SETTINGS.voiceId;

    const validMode =
      parsed.ttsMode === 'gemini' || parsed.ttsMode === 'gptsovits'
        ? parsed.ttsMode
        : DEFAULT_SETTINGS.ttsMode;

    const validGeminiModel = GEMINI_TTS_MODELS.some((m) => m.id === parsed.geminiDirect?.model)
      ? parsed.geminiDirect!.model
      : DEFAULT_SETTINGS.geminiDirect.model;

    const validPrebuiltVoice = GEMINI_PREBUILT_VOICES.some(
      (v) => v.id === parsed.geminiDirect?.prebuiltVoice,
    )
      ? parsed.geminiDirect!.prebuiltVoice
      : DEFAULT_SETTINGS.geminiDirect.prebuiltVoice;

    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
      ttsMode: validMode,
      voiceId: validVoice,
      geminiDirect: {
        ...DEFAULT_SETTINGS.geminiDirect,
        ...(parsed.geminiDirect ?? {}),
        model: validGeminiModel,
        prebuiltVoice: validPrebuiltVoice,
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
