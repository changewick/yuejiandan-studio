import type {Dialect} from '../types/reader';

const CANTONESE_MARKERS = /[嘅喺咗佢係唔冇啲咁嗰嚟睇講攞畀咪啩咩啫㗎呢啲佢哋]/g;

/**
 * Automatically detect whether a Chinese passage is written in Cantonese or Mandarin.
 */
export function detectDialect(text: string): Dialect {
  const sample = text.length > 2000 ? text.slice(0, 2000) : text;
  const matches = sample.match(CANTONESE_MARKERS);
  if (matches && matches.length >= 2) {
    return 'cantonese';
  }
  return 'mandarin';
}

function splitLongSentenceAtCommas(sentence: string, maxLen: number): string[] {
  const clauses = sentence.match(/[^，,、：:]+[，,、：:]?/g) ?? [sentence];
  const out: string[] = [];
  let buf = '';

  for (const clause of clauses) {
    const trimmed = clause.trim();
    if (!trimmed) continue;

    if (buf.length + trimmed.length <= maxLen) {
      buf += trimmed;
      continue;
    }

    if (buf) {
      out.push(buf);
      buf = '';
    }

    if (trimmed.length > maxLen) {
      for (let i = 0; i < trimmed.length; i += maxLen) {
        out.push(trimmed.slice(i, i + maxLen));
      }
    } else {
      buf = trimmed;
    }
  }

  if (buf) {
    out.push(buf);
  }
  return out;
}

/**
 * Splits pasted text or imported TXT / Markdown into fast-loading listening paragraphs.
 * Keeps paragraphs around 100-160 characters so first-sentence TTS latency stays snappy on mobile
 * even for 5,000+ character articles.
 */
export function splitIntoParagraphs(rawText: string): string[] {
  const cleaned = rawText
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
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
  const MAX_LEN = 150;

  for (const block of rawBlocks) {
    if (block.length <= MAX_LEN) {
      paragraphs.push(block);
      continue;
    }

    // Split long block at natural sentence boundaries first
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
          buffer = '';
        }
        if (s.length > MAX_LEN) {
          const subParts = splitLongSentenceAtCommas(s, MAX_LEN);
          for (const part of subParts) {
            paragraphs.push(part);
          }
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
