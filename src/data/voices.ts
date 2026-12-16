import type {FontMeta, GeminiTtsModel, ThemeMeta, VoiceProfile} from '../types/reader';

export const DEFAULT_GEMINI_STYLE_PROMPT =
  '年轻温柔、自然松弛的现代中文女声，语速适中，避免播音腔';

export const VOICE_PROFILES: VoiceProfile[] = [
  {
    id: 'qingyun-xiaoxiao',
    name: '清韵晓晓',
    tag: '青春自然 · 首选',
    subtitle: '年轻温柔自然女声 · 万字长文连读最稳',
    edgeVoice: 'zh-CN-XiaoxiaoNeural',
    geminiVoice: 'Leda',
    kokoroVoice: 'zf_xiaoxiao',
    dialect: 'mandarin',
    locale: 'zh-CN',
    featured: true,
    description: '清澈灵动、自然亲和的年轻中文女声，读现代小说、日常对话与长篇故事久听不累。',
    sampleText: '你好呀，今晚的长篇故事已经准备好了，我慢慢念给你听。',
    stylePrompt: '年轻温柔、自然松弛的现代中文女声，语速适中，避免播音腔',
  },
  {
    id: 'qingyun-xiaoyi',
    name: '灵动晓伊',
    tag: '轻快甜美',
    subtitle: '邻家少女聊天感 · 对话与轻小说',
    edgeVoice: 'zh-CN-XiaoyiNeural',
    geminiVoice: 'Zephyr',
    kokoroVoice: 'zf_xiaoyi',
    dialect: 'mandarin',
    locale: 'zh-CN',
    featured: true,
    description: '像二十岁出头女生轻松聊天一样清亮灵动，情绪起伏自然，适合轻快小说与人物对白。',
    sampleText: '（轻笑）终于忙完啦？快坐下来歇会儿，这一章特别有意思。',
    stylePrompt: '像二十多岁女生和朋友轻松聊天一样自然口语化，语气轻快温柔，避免播音腔',
  },
  {
    id: 'qingyun-xiaohan',
    name: '知性晓涵',
    tag: '温婉知性',
    subtitle: '沉静笃定书卷感 · 散文与名著',
    edgeVoice: 'zh-CN-XiaohanNeural',
    geminiVoice: 'Kore',
    kokoroVoice: 'zf_xiaoxiao',
    dialect: 'mandarin',
    locale: 'zh-CN',
    featured: true,
    description: '中频温润饱满、吐字干净克制，富有夜间书店伴读质感，适合散文、名著与情感独白。',
    sampleText: '窗外的风渐渐安静下来，把灯光调柔一点，我们接着往后读。',
    stylePrompt: '知性温润、从容笃定的中文女声，深夜电台伴读质感，舒缓自然',
  },
  {
    id: 'qingyun-xiaomeng',
    name: '深夜晓梦',
    tag: '睡前轻柔',
    subtitle: '柔和贴耳低刺激 · 睡前伴读',
    edgeVoice: 'zh-CN-XiaomengNeural',
    geminiVoice: 'Aoede',
    kokoroVoice: 'zf_xiaoni',
    dialect: 'mandarin',
    locale: 'zh-CN',
    featured: true,
    description: '柔和舒缓、轻声慢拍，减少高频刺激感，非常适合关灯后闭眼静听入睡。',
    sampleText: '（低声）夜深了，什么都不用多想，闭上眼睛安心听吧。',
    stylePrompt: '年轻温柔、轻声贴耳的深夜伴读女声，语速偏慢、呼吸感自然松弛',
  },
  {
    id: 'pc-gpu-custom',
    name: '电脑显卡专属女声',
    tag: '4060 本地克隆',
    subtitle: '优先调用电脑端 GPT-SoVITS / Kokoro · 断线自动切晓晓',
    edgeVoice: 'zh-CN-XiaoxiaoNeural',
    geminiVoice: 'Callirrhoe',
    kokoroVoice: 'zf_xiaoxiao',
    prefersGpu: true,
    dialect: 'mandarin',
    locale: 'zh-CN',
    featured: true,
    description: '连接电脑 1 / 电脑 2 且本机开启 GPT-SoVITS（如 jok 专属女声）或 Kokoro 时自动调用显卡合成；电脑未开显卡模型时自动无缝用晓晓接力。',
    sampleText: '这是电脑本地显卡专属音色连接测试，听到这句说明通道一切顺畅。',
    stylePrompt: DEFAULT_GEMINI_STYLE_PROMPT,
  },
  {
    id: 'qingyun-cantonese',
    name: '粤韵晓佳',
    tag: '温柔粤语',
    subtitle: '地道香港粤语女声 · 港风随笔',
    edgeVoice: 'zh-HK-HiuGaaiNeural',
    geminiVoice: 'Callirrhoe',
    kokoroVoice: 'zf_xiaoxiao',
    dialect: 'cantonese',
    locale: 'zh-HK',
    description: '温柔自然的香港粤语女声，语调柔和舒展，适合粤语散文与港风对白。',
    sampleText: '夜晚嘅海风好舒服，泡一杯热茶，等我陪你慢慢听埋呢一段。',
    stylePrompt: '温柔自然、松弛亲切的香港粤语女声，深夜电台伴读质感',
  },
];

export function getVoiceById(id: string): VoiceProfile {
  return VOICE_PROFILES.find((v) => v.id === id) ?? VOICE_PROFILES[0];
}

export interface GeminiModelMeta {
  id: GeminiTtsModel;
  label: string;
  hint: string;
}

export const GEMINI_TTS_MODELS: GeminiModelMeta[] = [
  {
    id: 'gemini-3.8-flash-lite-tts',
    label: 'Gemini 3.8 Flash-Lite TTS（推荐）',
    hint: '低延迟 · 免费请求额度比标准版高数倍',
  },
  {
    id: 'gemini-3.8-flash-tts',
    label: 'Gemini 3.8 Flash TTS',
    hint: '高表现力 · 注意免费 Key 每日限额极严（易 429）',
  },
  {
    id: 'gemini-2.5-flash-preview-tts',
    label: 'Gemini 2.5 Flash Preview TTS',
    hint: '经典兼容版备用模型',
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

// 100% Native iOS / macOS / Windows system CJK fonts — zero Google Fonts network hang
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
