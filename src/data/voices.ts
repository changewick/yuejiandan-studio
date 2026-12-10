import type {
  FontMeta,
  GeminiPrebuiltVoice,
  GeminiTtsModel,
  ThemeMeta,
  VoiceProfile,
} from '../types/reader';

export interface GeminiPrebuiltVoiceMeta {
  id: GeminiPrebuiltVoice;
  label: string;
  tag: string;
  hint: string;
}

export const GEMINI_PREBUILT_VOICES: GeminiPrebuiltVoiceMeta[] = [
  {
    id: 'Aoede',
    label: 'Aoede',
    tag: '温婉灵动',
    hint: '自然清润、富有温度的免费预置女声，适合小说与对话',
  },
  {
    id: 'Kore',
    label: 'Kore',
    tag: '知性御姐',
    hint: '沉稳优雅、中低频饱满的女声，适合散文与剧本朗读',
  },
  {
    id: 'Leda',
    label: 'Leda',
    tag: '清雅柔和',
    hint: '轻柔明净、娓娓道来的叙述女声，久听不累',
  },
  {
    id: 'Zephyr',
    label: 'Zephyr',
    tag: '轻柔陪伴',
    hint: '细腻轻盈、带气声松弛感的睡前伴读女声',
  },
];

export interface GeminiModelMeta {
  id: GeminiTtsModel;
  label: string;
  hint: string;
}

export const GEMINI_TTS_MODELS: GeminiModelMeta[] = [
  {
    id: 'gemini-2.5-flash-preview-tts',
    label: 'gemini-2.5-flash-preview-tts',
    hint: '官方免费层稳定可用（推荐）',
  },
  {
    id: 'gemini-3.8-flash-tts',
    label: 'gemini-3.8-flash-tts',
    hint: '前沿高表现力（不可用时自动回退 2.5）',
  },
];

export const VOICE_PROFILES: VoiceProfile[] = [
  {
    id: 'gemini-intellectual-yujie',
    name: '知性温柔御姐',
    subtitle: '普通话 · 温润从容',
    dialect: 'mandarin',
    locale: 'zh-CN',
    defaultPrebuiltVoice: 'Kore',
    languageHint: 'Standard Mandarin Chinese (普通话)',
    stylePrompt:
      'Mature, intellectual, gentle Chinese woman in her early 30s (知性温柔御姐). Warm, poised, velvety smooth mid-low resonance, unhurried literary storytelling cadence, calm and reassuring late-night radio companion tone in natural Mandarin Chinese.',
    featured: true,
    description: '温润从容、极具质感的中低频女声，吐字优雅笃定，如深夜知己轻声细语，适合剧本、散文与长篇听书。',
    sampleText: '（轻笑）忙了一整天了吧？把灯调暗一点，今晚的故事，我慢慢念给你听。',
  },
  {
    id: 'gemini-whisper-companion',
    name: '低语陪伴',
    subtitle: '普通话 · 睡前轻声',
    dialect: 'mandarin',
    locale: 'zh-CN',
    defaultPrebuiltVoice: 'Aoede',
    languageHint: 'Standard Mandarin Chinese (普通话)',
    stylePrompt:
      'Soft, intimate, close-mic whispering Chinese female companion (低语陪伴). Delicate breathy warmth, ultra-gentle slow bedtime cadence, soothing tender whisper that feels close and comforting in natural Mandarin Chinese.',
    featured: true,
    description: '贴耳气声与柔和慢拍交织的治愈女声，细腻轻柔、情绪包裹感强，专为睡前陪伴与情感剧本调校。',
    sampleText: '（低声）外面的风已经停了，（停顿）闭上眼睛吧，我就在这里陪着你。',
  },
  {
    id: 'gemini-cantonese-yujie',
    name: '温润粤韵御姐',
    subtitle: '香港粤语 · 电台质感',
    dialect: 'cantonese',
    locale: 'zh-HK',
    defaultPrebuiltVoice: 'Leda',
    languageHint: 'Authentic Hong Kong Cantonese (香港粤语)',
    stylePrompt:
      'Warm, poised, intellectual Hong Kong Cantonese female voice (温润粤韵御姐). Natural authentic Hong Kong Cantonese pronunciation and melodic intonation, gentle mature late-night radio warmth, smooth unhurried cadence.',
    description: '自然典雅的香港粤语御姐声线，语调柔和舒展、富有深夜港风电台质感，读粤语散文与故事格外动人。',
    sampleText: '（轻叹）夜晚维港嘅风好舒服，泡一杯热茶，等我用温柔嘅广东话陪你慢慢听。',
  },
  {
    id: 'gemini-cantonese-whisper',
    name: '轻柔粤语陪伴',
    subtitle: '香港粤语 · 深夜低语',
    dialect: 'cantonese',
    locale: 'zh-HK',
    defaultPrebuiltVoice: 'Zephyr',
    languageHint: 'Authentic Hong Kong Cantonese (香港粤语)',
    stylePrompt:
      'Soft, tender, close-mic gentle Hong Kong Cantonese female voice (轻柔粤语陪伴). Soothing bedtime whisper, intimate breathy softness, slow comforting storytelling tone in authentic Hong Kong Cantonese.',
    description: '轻声细语的香港粤语睡前伴读女声，温柔细腻、节奏舒缓，适合安静的夜晚慢慢聆听。',
    sampleText: '（低声）夜深啦，唔使再谂咁多嘢，（停顿）听住呢段故事，安心瞓个好觉。',
  },
];

export const EYE_CARE_THEMES: ThemeMeta[] = [
  {
    id: 'paper',
    name: '宣纸暖白',
    hint: '去除纯白刺眼反光，还原纸书质感',
    swatchBg: '#FAF8F3',
    swatchBorder: '#E5DFD2',
    swatchText: '#1F1D1A',
    themeColor: '#FAF8F3',
    statusBarStyle: 'default',
    isDark: false,
  },
  {
    id: 'parchment',
    name: '羊皮护眼',
    hint: '降低短波蓝光，适合长时间深读',
    swatchBg: '#F3EBD8',
    swatchBorder: '#D8C9AA',
    swatchText: '#3A2E21',
    themeColor: '#F3EBD8',
    statusBarStyle: 'default',
    isDark: false,
  },
  {
    id: 'sage',
    name: '竹青护眼',
    hint: '柔和低饱和青绿，舒缓眼部疲劳',
    swatchBg: '#EBF2EC',
    swatchBorder: '#C7DBC9',
    swatchText: '#1E2D24',
    themeColor: '#EBF2EC',
    statusBarStyle: 'default',
    isDark: false,
  },
  {
    id: 'night',
    name: '深夜静谧',
    hint: '暗底柔灰字距补偿，睡前阅读不眩光',
    swatchBg: '#121417',
    swatchBorder: '#2D343E',
    swatchText: '#D9D6CE',
    themeColor: '#121417',
    statusBarStyle: 'black-translucent',
    isDark: true,
  },
];

export const READER_FONTS: FontMeta[] = [
  {
    id: 'song',
    name: '典雅宋体',
    preview: '春风十里',
    scene: '散文与长篇名著',
    family: '"Noto Serif SC", "Songti SC", "STSong", "SimSun", serif',
  },
  {
    id: 'kai',
    name: '温润楷体',
    preview: '月落清泉',
    scene: '诗词与睡前手记',
    family: '"LXGW WenKai TC", "Kaiti SC", "STKaiti", "KaiTi", serif',
  },
  {
    id: 'hei',
    name: '纯净黑体',
    preview: '清朗明晰',
    scene: '现代文章与资讯',
    family: '"Noto Sans SC", -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif',
  },
  {
    id: 'ming',
    name: '书香明体',
    preview: '維港燈火',
    scene: '粤语随笔与繁体书卷',
    family: '"Noto Serif TC", "Songti TC", "PMingLiU", serif',
  },
];

export function getVoiceById(id: string): VoiceProfile {
  return VOICE_PROFILES.find((v) => v.id === id) ?? VOICE_PROFILES[0];
}
