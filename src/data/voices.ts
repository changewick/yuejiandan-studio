import type {
  FontMeta,
  GeminiPrebuiltVoiceMeta,
  GeminiTtsModel,
  ThemeMeta,
} from '../types/reader';

export const DEFAULT_GEMINI_STYLE_PROMPT =
  '年轻温柔、自然松弛的现代中文女声，语速适中，避免播音腔';

export const DEFAULT_AUDITION_TEXT = '你好呀，今晚我来陪你慢慢听。';

export const STYLE_PRESET_CHIPS: Array<{label: string; prompt: string}> = [
  {
    label: '自然松弛（默认）',
    prompt: DEFAULT_GEMINI_STYLE_PROMPT,
  },
  {
    label: '睡前轻柔陪伴',
    prompt: '年轻温柔、轻声贴耳的深夜伴读女声，语速偏慢、呼吸感自然松弛，不端着不朗诵',
  },
  {
    label: '朋友聊天感',
    prompt: '像二十多岁女生和朋友轻松聊天一样自然口语化，语气轻快温柔，完全避免播音腔',
  },
  {
    label: '细腻剧本对白',
    prompt: '现代都市生活流对白感，年轻女声、情绪细腻真实、贴近口语呼吸，避免广播朗诵腔',
  },
];

export interface GeminiModelMeta {
  id: GeminiTtsModel;
  label: string;
  badge: string;
  hint: string;
}

export const GEMINI_TTS_MODELS: GeminiModelMeta[] = [
  {
    id: 'gemini-3.8-flash-lite-tts',
    label: 'Gemini 3.8 Flash-Lite TTS',
    badge: '最快 · 免费首选',
    hint: '极速低延迟（~1秒出声）· 免费请求额度最高，读长文最稳',
  },
  {
    id: 'gemini-2.5-flash-preview-tts',
    label: 'Gemini 2.5 Flash Preview TTS',
    badge: '高兼容备用',
    hint: '独立免费额度池 · 当 3.8 限速时自动无感轮换接力',
  },
  {
    id: 'gemini-3.8-flash-tts',
    label: 'Gemini 3.8 Flash TTS',
    badge: '旗舰高表现',
    hint: '情感表现力最细腻 · 注意免费 Key 单分钟限额较严',
  },
];

/**
 * Built-in female prebuilt voices, ordered to prioritize younger, natural, non-announcer voices.
 */
export const GEMINI_PREBUILT_VOICES: GeminiPrebuiltVoiceMeta[] = [
  {
    id: 'Leda',
    label: 'Leda',
    tag: '青春自然',
    ageFeel: '偏年轻 · 首选',
    hint: '清澈灵动的年轻女声，天然自带亲和力，读日常对话与现代小说不显老气。',
    featured: true,
  },
  {
    id: 'Zephyr',
    label: 'Zephyr',
    tag: '轻盈明快',
    ageFeel: '偏年轻 · 通透',
    hint: '音色轻透柔和、带微弱呼吸松弛感，适合轻松故事与深夜伴读。',
    featured: true,
  },
  {
    id: 'Aoede',
    label: 'Aoede',
    tag: '温柔轻风',
    ageFeel: '自然 · 娓娓道来',
    hint: '温婉灵动如轻风拂面，像身边朋友聊天讲故事，自然松弛不端着。',
    featured: true,
  },
  {
    id: 'Callirrhoe',
    label: 'Callirrhoe',
    tag: '随和松弛',
    ageFeel: '邻家 · 去播音腔',
    hint: '松弛随和、生活化口语感很强，几乎没有传统播音腔或配音腔。',
    featured: true,
  },
  {
    id: 'Kore',
    label: 'Kore',
    tag: '知性温和',
    ageFeel: '清朗 · 笃定',
    hint: '中频饱满、吐字干净克制，适合情感散文、人物内心独白与长篇听书。',
    featured: true,
  },
  {
    id: 'Sulafat',
    label: 'Sulafat',
    tag: '温暖贴心',
    ageFeel: '亲切 · 治愈',
    hint: '带有温暖安抚感的女声，语气诚恳柔和，久听不累。',
  },
  {
    id: 'Autonoe',
    label: 'Autonoe',
    tag: '明朗流畅',
    ageFeel: '年轻 · 清亮',
    hint: '明亮流畅的日常叙述女声，节奏舒展自然。',
  },
  {
    id: 'Despina',
    label: 'Despina',
    tag: '丝滑细腻',
    ageFeel: '柔滑 · 夜间',
    hint: '声线细腻顺滑、富有夜间电台伴读质感。',
  },
  {
    id: 'Vindemiatrix',
    label: 'Vindemiatrix',
    tag: '轻柔舒缓',
    ageFeel: '安静 · 睡前',
    hint: '轻声慢拍、低刺激度，适合睡前闭眼静听。',
  },
  {
    id: 'Achernar',
    label: 'Achernar',
    tag: '柔声轻语',
    ageFeel: '轻柔 · 陪伴',
    hint: '温柔低语感女声，情绪包裹感强。',
  },
  {
    id: 'Laomedeia',
    label: 'Laomedeia',
    tag: '活泼灵动',
    ageFeel: '年轻 · 轻快',
    hint: '轻快活泼的女声，适合轻松日常与俏皮对话。',
  },
  {
    id: 'Erinome',
    label: 'Erinome',
    tag: '清透利落',
    ageFeel: '干净 · 清晰',
    hint: '咬字清透、流畅稳定，适合现代随笔与资讯。',
  },
  {
    id: 'Pulcherrima',
    label: 'Pulcherrima',
    tag: '明朗表现',
    ageFeel: '饱满 · 戏剧感',
    hint: '声音明朗清脆，对情绪起伏与剧本台词表现力较强。',
  },
  {
    id: 'Gacrux',
    label: 'Gacrux',
    tag: '沉稳叙事',
    ageFeel: '成熟 · 故事感',
    hint: '沉稳舒展、富有叙事厚度，适合年代感或正剧段落。',
  },
];

export const BUILTIN_FEMALE_VOICE_IDS = new Set(GEMINI_PREBUILT_VOICES.map((v) => v.id));

export function getBuiltInVoiceMeta(id: string): GeminiPrebuiltVoiceMeta | undefined {
  return GEMINI_PREBUILT_VOICES.find((v) => v.id === id);
}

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
    family: '"Songti SC", "STSong", "Noto Serif CJK SC", "SimSun", serif',
  },
  {
    id: 'kai',
    name: '温润楷体',
    preview: '月落清泉',
    scene: '诗词与睡前手记',
    family: '"Kaiti SC", "STKaiti", "KaiTi", "DFKai-SB", serif',
  },
  {
    id: 'hei',
    name: '清晰黑体',
    preview: '清朗明晰',
    scene: '现代文章与极速浏览',
    family: '-apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif',
  },
  {
    id: 'ming',
    name: '传统明体',
    preview: '書香歲月',
    scene: '繁体书卷与随笔',
    family: '"Songti TC", "LiSong Pro", "PMingLiU", "Noto Serif CJK TC", serif',
  },
];
