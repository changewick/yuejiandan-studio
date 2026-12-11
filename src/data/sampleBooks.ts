import type {BookDocument} from '../types/reader';

function buildBuiltInBook(params: {
  id: string;
  title: string;
  author: string;
  dialect: 'mandarin' | 'cantonese';
  paragraphs: string[];
  createdAt: number;
}): BookDocument {
  const charCount = params.paragraphs.reduce((acc, p) => acc + p.length, 0);
  return {
    ...params,
    charCount,
    lastParagraphIndex: 0,
    bookmarks: [],
    isBuiltIn: true,
  };
}

export const SAMPLE_BOOKS: BookDocument[] = [
  buildBuiltInBook({
    id: 'builtin-midnight-script',
    title: '雨夜窗边的独白（剧本试听）',
    author: '清韵剧本 · 伴读示例',
    dialect: 'mandarin',
    createdAt: 1733000500000,
    paragraphs: [
      '（轻叹）雨下了一整个晚上，窗玻璃上全是细细的水雾。你忙到这么晚才停下来，肩膀一定又酸了吧？',
      '（低声）别急着回消息了，把手机扣在桌边吧。（停顿）这会儿什么都不用想，只管听我把这一页读完。',
      '（轻笑）其实每次看你皱着眉赶进度，我都想把屋里的灯调暗半格，给你泡一杯温热的大麦茶，再把外面的喧嚣关在门外。',
      '（温柔）明天醒来，天总会亮的。（停顿）今晚先安心歇一会儿吧，我一直都在。',
    ],
  }),
  buildBuiltInBook({
    id: 'builtin-old-bookstore',
    title: '晚风里的旧书店',
    author: '清韵精选 · 散文',
    dialect: 'mandarin',
    createdAt: 1733000100000,
    paragraphs: [
      '黄昏六点半，街角的旧书店准时亮起一盏暖黄色的台灯。木门推开时，门楣上的铜铃会轻轻响两声，像是招呼一位久违的老朋友。',
      '窗外是下班后匆忙的人潮，而书架之间却保持着一种缓慢的秩序。泛黄的书页散发着淡淡的木质香气，每一本旧书里，都或许夹着前一位读者留下的折痕、铅笔眉批，或者一张早已褪色的车票。',
      '我喜欢在微凉的傍晚挑一处靠窗的位置坐下，听雨滴敲打玻璃，也听远处电车驶过铁轨的低沉回响。文字在安静的时刻最容易显出温度，不需要急着读完，只要一字一句在心底慢慢化开。',
      '有时候眼睛看累了，便闭上眼，任由温柔的声音把句子念出来。好的朗读像一条平稳的溪流，载着思绪穿过喧嚣的白天，轻轻停泊在夜晚的港湾里。',
      '离开书店时，夜色已经完全落了下来。晚风带着一点桂花的余香，让人忽然觉得，哪怕明天依旧忙碌，只要怀里揣着一段喜欢的故事，这一天便算没有白过。',
    ],
  }),
  buildBuiltInBook({
    id: 'builtin-sushi-poetry',
    title: '灯下读诗：一蓑烟雨任平生',
    author: '清韵精选 · 文化手记',
    dialect: 'mandarin',
    createdAt: 1733000300000,
    paragraphs: [
      '读苏轼的词，最动人的地方往往不在华丽的辞藻，而在他面对骤雨和逆境时那份难得的松弛感。',
      '元丰五年的春天，他在沙湖道中遇雨，同行的人都觉得狼狈，只有他听着竹林间的穿林打叶声，悠然吟出一句：莫听穿林打叶声，何妨吟啸且徐行。',
      '人生里总有许多猝不及防的阵雨。有时是计划被打乱，有时是心事无人诉说。若一味埋头狂奔，反而更容易淋湿心情；不如放慢呼吸，承认风雨也是旅途的一部分。',
      '等到微风吹散云层，山头斜照迎面而来，回首刚才走过的萧瑟之处，才会真正明白那句“也无风雨也无晴”的分量。',
      '今晚读到这里，愿你也能卸下一身的紧绷，安心好眠。',
    ],
  }),
];
