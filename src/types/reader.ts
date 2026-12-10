export type Dialect = 'mandarin' | 'cantonese';

export type EyeCareThemeId = 'paper' | 'parchment' | 'sage' | 'night';

export type ReaderFontId = 'song' | 'kai' | 'hei' | 'ming';

export type TtsEngineMode = 'gemini' | 'gptsovits';

export type GeminiTtsModel = 'gemini-2.5-flash-preview-tts' | 'gemini-3.8-flash-tts';

export type GeminiPrebuiltVoice = 'Aoede' | 'Kore' | 'Leda' | 'Zephyr';

export type GptSovitsLang = 'zh' | 'yue' | 'en' | 'auto';

export interface VoiceProfile {
  id: string;
  name: string;
  subtitle: string;
  dialect: Dialect;
  locale: string;
  defaultPrebuiltVoice: GeminiPrebuiltVoice;
  languageHint: string;
  stylePrompt: string;
  featured?: boolean;
  description: string;
  sampleText: string;
}

export interface BookDocument {
  id: string;
  title: string;
  author: string;
  dialect: Dialect;
  paragraphs: string[];
  charCount: number;
  lastParagraphIndex: number;
  bookmarks: number[];
  createdAt: number;
  isBuiltIn?: boolean;
}

export interface GeminiDirectConfig {
  /** User-provided Gemini API Key (AIza...), stored locally in browser localStorage */
  apiKey: string;
  /** Official Gemini TTS model */
  model: GeminiTtsModel;
  /** Prebuilt female voice name */
  prebuiltVoice: GeminiPrebuiltVoice;
}

export interface CustomLocalTtsConfig {
  /** Custom GPT-SoVITS /tts endpoint URL (e.g. https://your-4060.ts.net/tts) */
  endpointUrl: string;
  /** Reference audio file path on the GPT-SoVITS server (ref_audio_path) */
  refAudioPath: string;
  /** Reference transcript matching the reference audio (prompt_text) */
  promptText: string;
  /** Language of prompt_text (prompt_lang) */
  promptLang: GptSovitsLang;
  /** Language of target text to synthesize (text_lang) */
  textLang: GptSovitsLang;
}

export interface ReaderSettings {
  theme: EyeCareThemeId;
  font: ReaderFontId;
  fontSize: number; // 16 - 28 px
  lineHeight: number; // 1.6 - 2.2
  autoScroll: boolean;
  ttsMode: TtsEngineMode;
  voiceId: string;
  playbackRate: number; // 0.75 - 1.5
  pitchOffset: number; // -6 to +6
  /** Screenplay mode: interprets parenthetical cues like （轻叹）（低声）（停顿） as emotion & pauses */
  scriptMode: boolean;
  geminiDirect: GeminiDirectConfig;
  customLocalTts: CustomLocalTtsConfig;
}

export interface ThemeMeta {
  id: EyeCareThemeId;
  name: string;
  hint: string;
  swatchBg: string;
  swatchBorder: string;
  swatchText: string;
  themeColor: string;
  statusBarStyle: 'default' | 'black-translucent';
  isDark: boolean;
}

export interface FontMeta {
  id: ReaderFontId;
  name: string;
  preview: string;
  scene: string;
  family: string;
}
