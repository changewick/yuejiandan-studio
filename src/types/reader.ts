export type Dialect = 'mandarin' | 'cantonese';

export type EyeCareThemeId = 'paper' | 'parchment' | 'sage' | 'night';

export type ReaderFontId = 'song' | 'kai' | 'hei' | 'ming';

export interface VoiceProfile {
  id: string;
  name: string;
  subtitle: string;
  dialect: Dialect;
  locale: string;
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

export interface CustomLocalTtsConfig {
  /** Leave empty to use Gemini 3.8 Flash TTS cloud engine by default */
  endpointUrl: string;
  model: string;
  voice: string;
}

export interface ReaderSettings {
  theme: EyeCareThemeId;
  font: ReaderFontId;
  fontSize: number; // 16 - 28 px
  lineHeight: number; // 1.6 - 2.2
  autoScroll: boolean;
  voiceId: string;
  playbackRate: number; // 0.75 - 1.5
  pitchOffset: number; // -6 to +6
  /** Screenplay mode: interprets parenthetical cues like （轻叹）（低声）（停顿） as emotion & pauses */
  scriptMode: boolean;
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
