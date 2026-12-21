/**
 * Target B: Context-aware literary prosody, dialogue vs. narration separation,
 * and deterministic character vocal-register consistency across consecutive paragraphs.
 *
 * Strictly read-only: NEVER modifies, deletes, or filters the user's spoken text.
 */

export type SegmentKind = 'narration' | 'dialogue' | 'mixed';

export type NarrativeMood =
  | 'neutral'
  | 'tender'
  | 'melancholy'
  | 'tense'
  | 'joyful'
  | 'solemn'
  | 'reflective';

export interface NarrativeAnalysis {
  segmentKind: SegmentKind;
  speakerName: string | null;
  mood: NarrativeMood;
  /** Concise performance & prosody guidance appended to stylePrompt when non-empty. */
  contextualStyle: string;
}

const QUOTE_SPAN_REGEX = /“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"/g;
const SCREENPLAY_LINE_REGEX = /^([\u4e00-\u9fa5A-Za-z0-9·]{1,8})[：:]\s*\S/;
const NON_SPEAKER_LABELS = new Set([
  '注',
  '备注',
  '提示',
  '时间',
  '地点',
  '场景',
  '幕',
  '旁白',
  '说明',
  '背景',
  '标题',
  '摘要',
  '目录',
  '第',
  '来源',
  '作者',
  '参考',
]);

const PRONOUN_OR_GENERIC = new Set([
  '他',
  '她',
  '它',
  '我',
  '你',
  '您',
  '我们',
  '他们',
  '她们',
  '人们',
  '众人',
  '大家',
  '有人',
  '那人',
  '此人',
  '男人',
  '女人',
  '老人',
  '少年',
  '少女',
  '声音',
  '语气',
  '随即',
  '突然',
  '轻轻',
  '缓缓',
  '笑着',
  '低声',
  '然后',
  '只是',
  '却',
  '又',
  '便',
  '就',
  '也',
  '还',
]);

const SPEECH_MODIFIER_GAP =
  '(?:(?:轻声|低声|柔声|冷声|大声|小声|沉声|高声|微微|轻轻|缓缓|淡淡|冷冷|急忙|连忙|突然|忽然|转身|抬头|低头|皱眉|叹气|笑着|含笑)地?)?';

const SPEECH_VERB_GROUP =
  '(?:说道|问道|答道|喊道|低声道|柔声道|冷声道|笑道|冷笑一声|冷笑道|冷笑|苦笑道|苦笑|叹了口气|叹道|喝道|叫道|呢喃道|喃喃道|开口道|接话道|补充道|呢喃|喃喃|开口|接话|补充|说|问|答|道)';

const SPEECH_BEFORE_QUOTE_REGEX = new RegExp(
  `(?:^|[，,。！？!?；;\\s])([\\u4e00-\\u9fa5]{2,4}?)${SPEECH_MODIFIER_GAP}${SPEECH_VERB_GROUP}[：:，,]?\\s*[“「『"]`,
);

const SPEECH_AFTER_QUOTE_REGEX = new RegExp(
  `[”」』"]\\s*[，,]?\\s*([\\u4e00-\\u9fa5]{2,4}?)${SPEECH_MODIFIER_GAP}${SPEECH_VERB_GROUP}`,
);

const CHARACTER_REGISTERS = [
  '气息清亮柔和、吐字轻盈自然',
  '音区略稳、语调沉静内敛',
  '声音温润舒展、尾音松弛柔和',
  '咬字干脆利落、节奏明晰克制',
];

interface MoodLexicon {
  mood: Exclude<NarrativeMood, 'neutral'>;
  pattern: RegExp;
  instruction: string;
}

const MOOD_LEXICONS: MoodLexicon[] = [
  {
    mood: 'tense',
    pattern: /别动|小心|快走|快跑|猛地|骤然|颤抖|冷笑|怒|吼|盯|枪|血|危险|逼近|窒息|急促|惊恐|！？|？！/g,
    instruction: '气息略紧、节奏稍快，关键动词前有短促蓄势停顿',
  },
  {
    mood: 'melancholy',
    pattern: /眼泪|泪水|流泪|哭|叹气|叹息|离别|孤独|寂寞|遗忘|痛苦|酸楚|苦涩|沉默|荒凉|葬|逝去|再也|遗憾/g,
    instruction: '语速微缓、尾音轻轻下沉，保留克制的低回余韵',
  },
  {
    mood: 'tender',
    pattern: /温柔|轻声|拥抱|月光|晚风|温暖|暖意|喜欢|爱意|心疼|安抚|柔声|轻轻地|微笑|陪伴/g,
    instruction: '声音轻柔贴近，语流连贯温润，避免生硬重读',
  },
  {
    mood: 'joyful',
    pattern: /开心|欢喜|俏皮|阳光|笑声|大笑|轻松|热闹|畅快|明朗|期待|笑着|忍不住笑/g,
    instruction: '语调轻快上扬、呼吸松弛，句尾带有自然笑意',
  },
  {
    mood: 'solemn',
    pattern: /历史|时代|制度|社会|战争|政治|国家|权力|命运|严肃|庄严|宣告|评论|舆论|秩序|真相|原则/g,
    instruction: '叙述沉稳庄重、逻辑重音清晰，句间停顿匀称克制',
  },
  {
    mood: 'reflective',
    pattern: /回忆|往事|思索|窗外|夜色|雨声|安静|静静|恍惚|或许|仿佛|岁月|记忆|思考|沉思/g,
    instruction: '语速从容舒缓，在转折和长句处自然换气留白',
  },
];

function stableHash(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function cleanCandidateName(raw: string): string | null {
  const trimmed = raw
    .replace(/^(这时|此时|于是|突然|随即|忽然|然后|可是|但是|接着|原来|只见|听见|听到)/, '')
    .trim();
  if (!trimmed || trimmed.length > 8) return null;
  if (PRONOUN_OR_GENERIC.has(trimmed) || NON_SPEAKER_LABELS.has(trimmed)) return null;
  if (/^第.+[章回节幕场]/.test(trimmed)) return null;
  return trimmed;
}

function isScreenplayDialogueLine(trimmed: string): string | null {
  const match = trimmed.match(SCREENPLAY_LINE_REGEX);
  if (!match) return null;
  const rawLabel = match[1];
  const rest = trimmed.slice(match[0].length - 1).trimStart();
  // Novel attribution lines like `林晚说道：“……”` are mixed narration+dialogue, not screenplay labels
  if (/^[“「『"]/.test(rest)) return null;
  if (/(?:说道|问道|答道|喊道|低声道|柔声道|冷声道|笑道|冷笑|苦笑|叹道|喝道|叫道|开口|说|问|答|道)$/.test(rawLabel)) {
    return null;
  }
  return cleanCandidateName(rawLabel);
}

function extractExplicitSpeaker(text: string): string | null {
  const trimmed = text.trim();
  const screenplayLabel = isScreenplayDialogueLine(trimmed);
  if (screenplayLabel) return screenplayLabel;

  const beforeMatch = trimmed.match(SPEECH_BEFORE_QUOTE_REGEX);
  if (beforeMatch) {
    const name = cleanCandidateName(beforeMatch[1]);
    if (name) return name;
  }

  const afterMatch = trimmed.match(SPEECH_AFTER_QUOTE_REGEX);
  if (afterMatch) {
    const name = cleanCandidateName(afterMatch[1]);
    if (name) return name;
  }

  return null;
}

function classifySegmentKind(text: string): SegmentKind {
  const trimmed = text.trim();
  if (!trimmed) return 'narration';

  if (isScreenplayDialogueLine(trimmed)) {
    return 'dialogue';
  }

  QUOTE_SPAN_REGEX.lastIndex = 0;
  let quotedChars = 0;
  let match: RegExpExecArray | null;
  while ((match = QUOTE_SPAN_REGEX.exec(trimmed)) !== null) {
    quotedChars += match[0].length;
  }

  if (quotedChars === 0) return 'narration';
  const ratio = quotedChars / Math.max(1, trimmed.length);
  return ratio >= 0.68 ? 'dialogue' : 'mixed';
}

function scoreMoodForText(text: string): Record<Exclude<NarrativeMood, 'neutral'>, number> {
  const scores: Record<Exclude<NarrativeMood, 'neutral'>, number> = {
    tense: 0,
    melancholy: 0,
    tender: 0,
    joyful: 0,
    solemn: 0,
    reflective: 0,
  };
  if (!text) return scores;

  for (const lex of MOOD_LEXICONS) {
    lex.pattern.lastIndex = 0;
    const matches = text.match(lex.pattern);
    if (matches) {
      scores[lex.mood] += matches.length;
    }
  }

  // Punctuation rhythm signals
  const exclamations = (text.match(/[！!]/g) ?? []).length;
  if (exclamations >= 2) scores.tense += 1.2;
  const ellipses = (text.match(/……|\.{3,}|——/g) ?? []).length;
  if (ellipses >= 1) scores.reflective += 0.8;

  return scores;
}

function resolveContextualMood(paragraphs: string[], index: number): NarrativeMood {
  const weights: Array<{offset: number; weight: number}> = [
    {offset: -2, weight: 0.2},
    {offset: -1, weight: 0.45},
    {offset: 0, weight: 1.0},
    {offset: 1, weight: 0.2},
  ];

  const combined: Record<Exclude<NarrativeMood, 'neutral'>, number> = {
    tense: 0,
    melancholy: 0,
    tender: 0,
    joyful: 0,
    solemn: 0,
    reflective: 0,
  };

  for (const {offset, weight} of weights) {
    const p = paragraphs[index + offset];
    if (!p) continue;
    const s = scoreMoodForText(p);
    for (const key of Object.keys(combined) as Array<Exclude<NarrativeMood, 'neutral'>>) {
      combined[key] += s[key] * weight;
    }
  }

  let bestMood: NarrativeMood = 'neutral';
  let bestScore = 0.65;
  for (const key of Object.keys(combined) as Array<Exclude<NarrativeMood, 'neutral'>>) {
    if (combined[key] > bestScore) {
      bestScore = combined[key];
      bestMood = key;
    }
  }
  return bestMood;
}

function findRecentSpeaker(paragraphs: string[], index: number): string | null {
  for (let back = 1; back <= 2; back += 1) {
    const prev = paragraphs[index - back];
    if (!prev) continue;
    const speaker = extractExplicitSpeaker(prev);
    if (speaker) return speaker;
  }
  return null;
}

function buildPacingHint(text: string): string {
  if (/……|\.{3,}|——/.test(text)) {
    return '遇省略号或破折号处自然放缓留出呼吸停顿';
  }
  if (text.length <= 24 && /[？?！!]/.test(text)) {
    return '短句对答紧扣上下文情绪起伏，避免机械平读';
  }
  if (text.length >= 120) {
    return '长句依标点层次自然换气并微调节奏快慢';
  }
  return '';
}

/**
 * Analyzes paragraph `index` inside its surrounding narrative window (`index-2..index+1`)
 * without mutating the source text. Returns deterministic character register & prosody guidance.
 */
export function analyzeParagraphInContext(
  paragraphs: string[],
  index: number,
): NarrativeAnalysis {
  const current = (paragraphs[index] ?? '').trim();
  if (!current) {
    return {
      segmentKind: 'narration',
      speakerName: null,
      mood: 'neutral',
      contextualStyle: '',
    };
  }

  const segmentKind = classifySegmentKind(current);
  let speakerName: string | null = null;
  if (segmentKind === 'dialogue' || segmentKind === 'mixed') {
    speakerName = extractExplicitSpeaker(current);
    // Carry forward recent speaker for bare continuation quotes (e.g. "我知道了。" or pronoun cues)
    if (!speakerName && segmentKind === 'dialogue') {
      speakerName = findRecentSpeaker(paragraphs, index);
    }
  }

  const mood = resolveContextualMood(paragraphs, index);
  const parts: string[] = [];

  if (segmentKind === 'dialogue') {
    if (speakerName) {
      const register = CHARACTER_REGISTERS[stableHash(speakerName) % CHARACTER_REGISTERS.length];
      parts.push(`人物对白（${speakerName}）与旁白拉开层次，保持${register}`);
    } else {
      parts.push('人物对白自然口语化，与旁白叙述拉开层次');
    }
  } else if (segmentKind === 'mixed') {
    if (speakerName) {
      const register = CHARACTER_REGISTERS[stableHash(speakerName) % CHARACTER_REGISTERS.length];
      parts.push(`旁白叙述平和，引号内台词（${speakerName}）切为${register}`);
    } else {
      parts.push('旁白叙述平和，引号内人物台词略带口语感拉开层次');
    }
  } else {
    parts.push('旁白叙述稳重平和');
  }

  if (mood !== 'neutral') {
    const moodMeta = MOOD_LEXICONS.find((m) => m.mood === mood);
    if (moodMeta) parts.push(moodMeta.instruction);
  }

  const pacing = buildPacingHint(current);
  if (pacing) parts.push(pacing);

  return {
    segmentKind,
    speakerName,
    mood,
    contextualStyle: parts.join('，'),
  };
}
