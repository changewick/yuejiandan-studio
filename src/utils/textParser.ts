import type {Dialect} from '../types/reader';
import {recordImportParse} from './perfMonitor';

const CANTONESE_MARKERS = /[嘅喺咗佢係唔冇啲咁嗰嚟睇講攞畀咪啩咩啫㗎呢啲佢哋]/g;
const MAX_PARAGRAPH_LEN = 220;
const ASYNC_PARSE_THRESHOLD = 8_000;
const CHUNK_BUDGET_MS = 10;

export function detectDialect(text: string): Dialect {
  const sample = text.length > 3000 ? text.slice(0, 3000) : text;
  const matches = sample.match(CANTONESE_MARKERS);
  if (matches && matches.length >= 2) {
    return 'cantonese';
  }
  return 'mandarin';
}

function cleanRawBlock(block: string): string {
  return block
    .replace(/^#{1,6}\s+/, '')
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/__(.*?)__/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .trim();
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

function appendBlockParagraphs(block: string, out: string[]): void {
  const trimmed = cleanRawBlock(block);
  if (!trimmed) return;

  if (trimmed.length <= MAX_PARAGRAPH_LEN) {
    out.push(trimmed);
    return;
  }

  const sentences = trimmed.match(/[^。！？!?；;]+[。！？!?；;]?/g) ?? [trimmed];
  let buffer = '';

  for (const sentence of sentences) {
    const s = sentence.trim();
    if (!s) continue;

    if (buffer.length + s.length <= MAX_PARAGRAPH_LEN) {
      buffer += s;
    } else {
      if (buffer) {
        out.push(buffer);
        buffer = '';
      }
      if (s.length > MAX_PARAGRAPH_LEN) {
        const subParts = splitLongSentenceAtCommas(s, MAX_PARAGRAPH_LEN);
        for (const part of subParts) {
          out.push(part);
        }
      } else {
        buffer = s;
      }
    }
  }

  if (buffer) {
    out.push(buffer);
  }
}

/**
 * Splits pasted text or imported TXT / Markdown into comfortable listening paragraphs (~80-180 chars).
 */
export function splitIntoParagraphs(rawText: string): string[] {
  const startedAt = performance.now();
  const normalized = rawText.replace(/\r\n?/g, '\n').trim();
  if (!normalized) return [];

  const rawBlocks = normalized.split(/\n+/);
  const paragraphs: string[] = [];

  for (let i = 0; i < rawBlocks.length; i++) {
    appendBlockParagraphs(rawBlocks[i], paragraphs);
  }

  recordImportParse(performance.now() - startedAt, normalized.length);
  return paragraphs;
}

function yieldToMainThread(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

/**
 * Time-sliced asynchronous paragraph splitter for 10,000 - 100,000+ character novels.
 * Yields back to Safari's UI thread every ~10ms so importing long books never freezes the screen.
 */
export async function splitIntoParagraphsAsync(rawText: string): Promise<string[]> {
  if (rawText.length <= ASYNC_PARSE_THRESHOLD) {
    return splitIntoParagraphs(rawText);
  }

  const startedAt = performance.now();
  const normalized = rawText.replace(/\r\n?/g, '\n').trim();
  if (!normalized) return [];

  const rawBlocks = normalized.split(/\n+/);
  const paragraphs: string[] = [];
  let sliceStart = performance.now();

  for (let i = 0; i < rawBlocks.length; i++) {
    appendBlockParagraphs(rawBlocks[i], paragraphs);

    if ((i & 31) === 31 && performance.now() - sliceStart >= CHUNK_BUDGET_MS) {
      await yieldToMainThread();
      sliceStart = performance.now();
    }
  }

  recordImportParse(performance.now() - startedAt, normalized.length);
  return paragraphs;
}

export function estimateListeningMinutes(charCount: number, rate = 1.0): number {
  const charsPerMin = 230 * Math.max(0.6, rate);
  return Math.max(1, Math.round(charCount / charsPerMin));
}

export function extractTitleFromText(rawText: string, fallback = '未命名文稿'): string {
  const sample = rawText.length > 500 ? rawText.slice(0, 500) : rawText;
  const firstLine = sample
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.replace(/^#+\s*/, '').trim())
    .find((l) => l.length > 0);

  if (!firstLine) return fallback;
  return firstLine.length > 26 ? `${firstLine.slice(0, 26)}…` : firstLine;
}
