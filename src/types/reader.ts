export type Dialect = 'mandarin' | 'cantonese';

export type EyeCareThemeId = 'paper' | 'parchment' | 'sage' | 'night';

export type ReaderFontId = 'song' | 'kai' | 'hei' | 'ming';

export type GeminiTtsModel =
  | 'gemini-3.8-flash-lite-tts'
  | 'gemini-3.8-flash-tts'
  | 'gemini-2.5-flash-preview-tts';

/**
 * Three configurable backend node slots:
 * - pc1: Primary Windows PC (e.g. RTX 4060 desktop)
 * - pc2: Secondary Windows PC (e.g. backup laptop/PC)
 * - cloud: 24/7 zero-key free cloud backend (e.g. Cloudflare Worker / Vercel)
 */
export type BackendSlotId = 'pc1' | 'pc2' | 'cloud';

/**
 * Active routing selection:
 * - 'auto': Smart relay (PC 1 -> PC 2 -> 24h Cloud -> local Gemini key)
 * - 'pc1' | 'pc2' | 'cloud': Prefer that specific node first (with seamless failover when autoFailover is on)
 * - 'gemini': Direct browser call to Gemini TTS using local-only API key
 */
export type ActiveRouteMode = 'auto' | BackendSlotId | 'gemini';

export type NodeEnginePreference = 'auto' | 'edge' | 'gpu';

export interface BackendNodeConfig {
  id: BackendSlotId;
  name: string;
  endpointUrl: string;
  preferredEngine: NodeEnginePreference;
}

export interface BookDocument {
  id: string;
  title: string;
  author: string;
  dialect: Dialect;
  paragraphs: string[];
  /** Total paragraph count kept in lightweight metadata even before full body loads from IndexedDB */
  paragraphCount?: number;
  /** Short snippets cached per bookmarked index for instant bookshelf display */
  bookmarkSnippets?: Record<number, string>;
  /** True once full paragraphs array is hydrated in memory (always true for built-in books) */
  contentLoaded?: boolean;
  charCount: number;
  lastParagraphIndex: number;
  bookmarks: number[];
  createdAt: number;
  isBuiltIn?: boolean;
}

export interface VoiceProfile {
  id: string;
  name: string;
  tag: string;
  subtitle: string;
  /** Edge Neural v2 voice name used by Cloudflare Worker & Windows PC 1-click backend */
  edgeVoice: string;
  /** Gemini 3.8 prebuilt female voice name */
  geminiVoice: string;
  /** Kokoro-82M voice ID when local Kokoro engine is active */
  kokoroVoice: string;
  /** When true, instructs PC backend to prefer local GPU voice (e.g. GPT-SoVITS) if running */
  prefersGpu?: boolean;
  dialect: Dialect;
  locale: string;
  featured?: boolean;
  description: string;
  sampleText: string;
  stylePrompt: string;
}

export interface GeminiDirectConfig {
  /** Stored strictly in browser localStorage; never uploaded to GitHub or any cloud worker */
  apiKey: string;
  model: GeminiTtsModel;
  stylePrompt: string;
}

export interface ReaderSettings {
  theme: EyeCareThemeId;
  font: ReaderFontId;
  fontSize: number; // 16 - 28 px
  lineHeight: number; // 1.6 - 2.2
  autoScroll: boolean;
  autoWarmup: boolean;
  voiceId: string;
  playbackRate: number; // 0.75 - 1.5
  pitchOffset: number; // -6 to +6
  scriptMode: boolean;
  activeRoute: ActiveRouteMode;
  /** Automatically fail over to PC 2 / 24h Cloud if active PC turns off or disconnects */
  autoFailover: boolean;
  backends: Record<BackendSlotId, BackendNodeConfig>;
  geminiDirect: GeminiDirectConfig;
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
