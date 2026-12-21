import type {Dialect} from '../types/reader';
import {recordImportParse} from './perfMonitor';

const CANTONESE_MARKERS = /[嘅喺咗佢係唔冇啲咁嗰嚟睇講攞畀咪啩咩啫㗎呢啲佢哋]/g;
const MAX_PARAGRAPH_LEN = 220;
const ASYNC_PARSE_THRESHOLD = 8_000;
const OVERSIZED_BLOCK_THRESHOLD = 1_600;
const OVERSIZED_WINDOW_TARGET = 2_400;
const CHUNK_BUDGET_MS = 8;

const SENTENCE_MATCH_REGEX = /[^。！？!?；;]+(?:[。！？!?；;]+[”」』"')）\]】]*|$)/g;
const CLAUSE_MATCH_REGEX = /[^，,、：:]+(?:[，,、：:]+[”」』"')）\]】]*|$)/g;
const SENTENCE_END_CHARS = new Set(['。', '！', '？', '!', '?', '；', ';']);
const CLAUSE_END_CHARS = new Set(['，', ',', '、', '：', ':']);
const CLOSING_ATTACH_CHARS = new Set(['”', '」', '』', '"', "'", '）', ')', '】', ']']);

export interface ParseTextOptions {
  signal?: AbortSignal;
  onProgress?: (percent: number) => void;
}

function createParseAbortError(): Error {
  const err = new Error('文本解析已取消');
  err.name = 'AbortError';
  return err;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw createParseAbortError();
  }
}

export function detectDialect(text: string): Dialect {
  const sample = text.length > 3000 ? text.slice(0, 3000) : text;
  const matches = sample.match(CANTONESE_MARKERS);
  if (matches && matches.length >= 2) {
    return 'cantonese';
  }
  return 'mandarin';
}

/**
 * Target C: Preserve user original text faithfully.
 * Only strips optional BOM, leading Markdown heading marker hashes (`# `), and outer whitespace.
 * Never deletes asterisks (`****`), underscores (`____`), backticks, quotes, or body words.
 */
function cleanRawBlock(block: string): string {
  return block
    .replace(/^\uFEFF/, '')
    .replace(/^#{1,6}[ \t]+(?=\S)/, '')
    .trim();
}

function splitLongSentenceAtCommas(sentence: string, maxLen: number): string[] {
  const clauses = sentence.match(CLAUSE_MATCH_REGEX) ?? [sentence];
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

  const sentences = trimmed.match(SENTENCE_MATCH_REGEX) ?? [trimmed];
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
 * Finds a safe split offset near `targetOffset` so zero-newline novels (30k–100k+ chars)
 * can be parsed incrementally without ever passing the full string into a single regex call
 * or stranding closing quotes/brackets at the beginning of the next chunk.
 */
function findIncrementalWindowCut(text: string, start: number, targetLen: number): number {
  const total = text.length;
  const maxEnd = Math.min(total, start + targetLen);
  if (maxEnd >= total) return total;

  const minEnd = Math.min(maxEnd, start + Math.max(MAX_PARAGRAPH_LEN, Math.floor(targetLen * 0.5)));

  // Prefer sentence ending + any attached closing quotes/brackets
  for (let i = maxEnd; i >= minEnd; i -= 1) {
    if (SENTENCE_END_CHARS.has(text[i - 1])) {
      let cut = i;
      while (
        cut < total &&
        (SENTENCE_END_CHARS.has(text[cut]) || CLOSING_ATTACH_CHARS.has(text[cut]))
      ) {
        cut += 1;
      }
      return cut;
    }
  }

  // Fallback to clause ending + any attached closing quotes/brackets
  for (let i = maxEnd; i >= minEnd; i -= 1) {
    if (CLAUSE_END_CHARS.has(text[i - 1])) {
      let cut = i;
      while (
        cut < total &&
        (CLAUSE_END_CHARS.has(text[cut]) || CLOSING_ATTACH_CHARS.has(text[cut]))
      ) {
        cut += 1;
      }
      return cut;
    }
  }

  // Last resort: cut cleanly at window boundary (avoiding splitting surrogate pairs)
  let cut = maxEnd;
  if (cut > start && cut < total) {
    const code = text.charCodeAt(cut - 1);
    if (code >= 0xd800 && code <= 0xdbff) {
      cut += 1;
    }
  }
  return cut;
}

/**
 * Splits pasted text or imported TXT / Markdown into comfortable listening paragraphs (~80-220 chars).
 */
export function splitIntoParagraphs(rawText: string): string[] {
  const startedAt = performance.now();
  const normalized = rawText.replace(/\r\n?/g, '\n').trim();
  if (!normalized) return [];

  const rawBlocks = normalized.split(/\n+/);
  const paragraphs: string[] = [];

  for (let i = 0; i < rawBlocks.length; i += 1) {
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
 * Time-sliced incremental paragraph splitter for 10,000 - 100,000+ character novels,
 * including zero-newline single-line texts. Supports progress reporting and AbortSignal cancellation.
 */
export async function splitIntoParagraphsAsync(
  rawText: string,
  options?: ParseTextOptions,
): Promise<string[]> {
  throwIfAborted(options?.signal);

  if (rawText.length <= ASYNC_PARSE_THRESHOLD) {
    const result = splitIntoParagraphs(rawText);
    options?.onProgress?.(100);
    return result;
  }

  const startedAt = performance.now();
  const normalized = rawText.replace(/\r\n?/g, '\n').trim();
  if (!normalized) {
    options?.onProgress?.(100);
    return [];
  }

  const totalChars = Math.max(1, normalized.length);
  const paragraphs: string[] = [];
  let processedChars = 0;
  let lastReportedPercent = -1;
  let sliceStart = performance.now();

  const maybeReportProgress = (force = false) => {
    if (!options?.onProgress) return;
    const pct = force ? 100 : Math.min(99, Math.floor((processedChars / totalChars) * 100));
    if (force || pct !== lastReportedPercent) {
      lastReportedPercent = pct;
      options.onProgress(pct);
    }
  };

  let blockStart = 0;
  while (blockStart < normalized.length) {
    throwIfAborted(options?.signal);

    let nlIdx = normalized.indexOf('\n', blockStart);
    if (nlIdx === -1) nlIdx = normalized.length;

    const rawBlock = normalized.slice(blockStart, nlIdx);
    const nextBlockStart = nlIdx + 1;

    if (rawBlock.length > OVERSIZED_BLOCK_THRESHOLD) {
      const cleanedOversized = cleanRawBlock(rawBlock);
      let cursor = 0;
      while (cursor < cleanedOversized.length) {
        throwIfAborted(options?.signal);
        const cut = findIncrementalWindowCut(cleanedOversized, cursor, OVERSIZED_WINDOW_TARGET);
        const slice = cleanedOversized.slice(cursor, cut);
        appendBlockParagraphs(slice, paragraphs);
        processedChars += cut - cursor;
        cursor = cut;

        if (performance.now() - sliceStart >= CHUNK_BUDGET_MS) {
          maybeReportProgress();
          await yieldToMainThread();
          throwIfAborted(options?.signal);
          sliceStart = performance.now();
        }
      }
      // Account for stripped leading/trailing whitespace or newline delimiter
      const deltaRemainder = rawBlock.length - cleanedOversized.length;
      if (deltaRemainder > 0) processedChars += deltaRemainder;
    } else {
      appendBlockParagraphs(rawBlock, paragraphs);
      processedChars += rawBlock.length;
    }

    if (nlIdx < normalized.length) {
      processedChars += 1;
    }
    blockStart = nextBlockStart;

    if (performance.now() - sliceStart >= CHUNK_BUDGET_MS) {
      maybeReportProgress();
      await yieldToMainThread();
      throwIfAborted(options?.signal);
      sliceStart = performance.now();
    }
  }

  recordImportParse(performance.now() - startedAt, normalized.length);
  maybeReportProgress(true);
  return paragraphs;
}

interface ParserWorkerMessage {
  id: number;
  type: 'progress' | 'done' | 'error';
  percent?: number;
  paragraphs?: string[];
  message?: string;
}

let nextWorkerJobId = 1;

/**
 * Offloads large text (> 8,000 chars) parsing to a dedicated Web Worker when available,
 * transparently falling back to incremental async slicing on main thread (e.g. non-browser runtimes).
 */
export async function parseTextInBackground(
  rawText: string,
  options?: ParseTextOptions,
): Promise<string[]> {
  throwIfAborted(options?.signal);

  if (rawText.length <= ASYNC_PARSE_THRESHOLD || typeof Worker === 'undefined') {
    return splitIntoParagraphsAsync(rawText, options);
  }

  let worker: Worker;
  try {
    worker = new Worker(new URL('./textParser.worker.ts', import.meta.url), {
      type: 'module',
    });
  } catch {
    return splitIntoParagraphsAsync(rawText, options);
  }

  const jobId = nextWorkerJobId;
  nextWorkerJobId += 1;
  const startedAt = performance.now();

  return await new Promise<string[]>((resolve, reject) => {
    let settled = false;

    const cleanup = () => {
      if (options?.signal) {
        options.signal.removeEventListener('abort', onAbort);
      }
      worker.onmessage = null;
      worker.onerror = null;
      worker.terminate();
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(createParseAbortError());
    };

    if (options?.signal) {
      options.signal.addEventListener('abort', onAbort, {once: true});
    }

    worker.onmessage = (ev: MessageEvent<ParserWorkerMessage>) => {
      const msg = ev.data;
      if (!msg || msg.id !== jobId || settled) return;

      if (msg.type === 'progress' && typeof msg.percent === 'number') {
        options?.onProgress?.(msg.percent);
        return;
      }

      if (msg.type === 'done' && Array.isArray(msg.paragraphs)) {
        settled = true;
        cleanup();
        recordImportParse(performance.now() - startedAt, rawText.length);
        options?.onProgress?.(100);
        resolve(msg.paragraphs);
        return;
      }

      if (msg.type === 'error') {
        settled = true;
        cleanup();
        reject(new Error(msg.message || '后台文本解析失败'));
      }
    };

    worker.onerror = (ev) => {
      if (settled) return;
      settled = true;
      cleanup();
      console.warn('[清韵导入] Web Worker 解析异常，已自动回退主线程分批解析:', ev.message);
      splitIntoParagraphsAsync(rawText, options).then(resolve, reject);
    };

    worker.postMessage({id: jobId, rawText});
  });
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
    .map((l) => l.replace(/^\uFEFF/, '').replace(/^#{1,6}[ \t]+(?=\S)/, '').trim())
    .find((l) => l.length > 0);

  if (!firstLine) return fallback;
  return firstLine.length > 26 ? `${firstLine.slice(0, 26)}…` : firstLine;
}
