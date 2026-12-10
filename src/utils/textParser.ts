import type {Dialect} from '../types/reader';

const CANTONESE_MARKERS = /[嘅喺咗佢係唔冇啲咁嗰嚟睇講攞畀咪啩咩啫㗎呢啲佢哋]/g;

/**
 * Automatically detect whether a Chinese passage is written in Cantonese or Mandarin.
 */
export function detectDialect(text: string): Dialect {
  const matches = text.match(CANTONESE_MARKERS);
  if (matches && matches.length >= 2) {
    return 'cantonese';
  }
  return 'mandarin';
}

/**
 * Splits pasted text or imported TXT / Markdown into comfortable listening paragraphs.
 * Keeps paragraphs around 80-260 characters so TTS starts quickly and highlighting feels natural.
 */
export function splitIntoParagraphs(rawText: string): string[] {
  const cleaned = rawText
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    // Strip basic markdown decorators without losing text content
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/__(.*?)__/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .trim();

  if (!cleaned) return [];

  const rawBlocks = cleaned
    .split(/\n+/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  const paragraphs: string[] = [];
  const MAX_LEN = 260;

  for (const block of rawBlocks) {
    if (block.length <= MAX_LEN) {
      paragraphs.push(block);
      continue;
    }

    // Split long block at natural Chinese/English sentence boundaries
    const sentences = block.match(/[^。！？!?；;]+[。！？!?；;]?/g) ?? [block];
    let buffer = '';

    for (const sentence of sentences) {
      const s = sentence.trim();
      if (!s) continue;

      if (buffer.length + s.length <= MAX_LEN) {
        buffer += s;
      } else {
        if (buffer) {
          paragraphs.push(buffer);
        }
        if (s.length > MAX_LEN) {
          // Hard split on commas or length if a single sentence is huge
          for (let i = 0; i < s.length; i += MAX_LEN) {
            paragraphs.push(s.slice(i, i + MAX_LEN));
          }
          buffer = '';
        } else {
          buffer = s;
        }
      }
    }

    if (buffer) {
      paragraphs.push(buffer);
    }
  }

  return paragraphs;
}

export function estimateListeningMinutes(charCount: number, rate = 1.0): number {
  // Average natural Chinese narration is ~230 chars/min at 1.0x
  const charsPerMin = 230 * Math.max(0.6, rate);
  return Math.max(1, Math.round(charCount / charsPerMin));
}

export function extractTitleFromText(rawText: string, fallback = '未命名文稿'): string {
  const firstLine = rawText
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.replace(/^#+\s*/, '').trim())
    .find((l) => l.length > 0);

  if (!firstLine) return fallback;
  return firstLine.length > 26 ? `${firstLine.slice(0, 26)}…` : firstLine;
}
