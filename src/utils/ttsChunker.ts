/**
 * Smart non-destructive paragraph splitter for "first-sentence fast start" TTS playback.
 * Keeps visual paragraphs and bookmark indices 100% intact while splitting cold-start
 * uncached long paragraphs at natural sentence/clause boundaries outside quotes & cues.
 */

const MIN_PARAGRAPH_LENGTH_FOR_FAST_START = 76;
const FIRST_CHUNK_TARGET = 42;
const FIRST_CHUNK_MIN = 16;
const FIRST_CHUNK_MAX = 68;
const MIN_REMAINDER_LENGTH = 24;
const REST_CHUNK_MAX = 190;

const SENTENCE_ENDERS = new Set(['。', '！', '？', '!', '?', '；', ';', '…']);
const CLAUSE_BREAKERS = new Set(['，', ',', '：', ':', '、', '—']);
const CLOSING_QUOTES = new Set(['”', '」', '』', '"', '\'']);

const OPEN_TO_CLOSE: Record<string, string> = {
  '（': '）',
  '(': ')',
  '【': '】',
  '[': ']',
  '「': '」',
  '『': '』',
  '“': '”',
};

function findSafeSplitPoints(text: string): {
  sentenceEnds: number[];
  clauseBreaks: number[];
} {
  const sentenceEnds: number[] = [];
  const clauseBreaks: number[] = [];

  const stack: string[] = [];
  let inAsciiDoubleQuote = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (ch === '"') {
      inAsciiDoubleQuote = !inAsciiDoubleQuote;
      continue;
    }

    if (OPEN_TO_CLOSE[ch]) {
      stack.push(OPEN_TO_CLOSE[ch]);
      continue;
    }

    if (stack.length > 0 && stack[stack.length - 1] === ch) {
      stack.pop();
      if (stack.length === 0 && !inAsciiDoubleQuote && i > 0 && SENTENCE_ENDERS.has(text[i - 1])) {
        sentenceEnds.push(i + 1);
      }
      continue;
    }

    if (stack.length > 0 || inAsciiDoubleQuote) continue;

    if (SENTENCE_ENDERS.has(ch)) {
      let endIdx = i + 1;
      while (
        endIdx < text.length &&
        (SENTENCE_ENDERS.has(text[endIdx]) || CLOSING_QUOTES.has(text[endIdx]))
      ) {
        endIdx += 1;
      }
      sentenceEnds.push(endIdx);
      i = endIdx - 1;
    } else if (CLAUSE_BREAKERS.has(ch)) {
      let endIdx = i + 1;
      while (endIdx < text.length && CLAUSE_BREAKERS.has(text[endIdx])) {
        endIdx += 1;
      }
      clauseBreaks.push(endIdx);
      i = endIdx - 1;
    }
  }

  return {sentenceEnds, clauseBreaks};
}

function pickBestCut(
  candidates: number[],
  minPos: number,
  maxPos: number,
  targetPos: number,
  totalLength: number,
): number | null {
  let best: number | null = null;
  let bestDist = Infinity;

  for (const pos of candidates) {
    if (pos < minPos || pos > maxPos) continue;
    if (totalLength - pos < MIN_REMAINDER_LENGTH) continue;
    const dist = Math.abs(pos - targetPos);
    if (dist < bestDist) {
      bestDist = dist;
      best = pos;
    }
  }
  return best;
}

function splitRemainderIntoNormalChunks(remainder: string): string[] {
  const trimmed = remainder.trim();
  if (!trimmed) return [];
  if (trimmed.length <= REST_CHUNK_MAX + 30) {
    return [trimmed];
  }

  const chunks: string[] = [];
  let cursor = trimmed;

  while (cursor.length > REST_CHUNK_MAX + 30) {
    const {sentenceEnds, clauseBreaks} = findSafeSplitPoints(cursor);
    const cut =
      pickBestCut(sentenceEnds, 100, REST_CHUNK_MAX + 20, 165, cursor.length) ??
      pickBestCut(clauseBreaks, 100, REST_CHUNK_MAX + 20, 165, cursor.length);

    if (cut === null) break;
    const head = cursor.slice(0, cut).trim();
    const tail = cursor.slice(cut).trim();
    if (!head || !tail) break;
    chunks.push(head);
    cursor = tail;
  }

  if (cursor) {
    chunks.push(cursor);
  }
  return chunks;
}

export function splitParagraphForFastStart(rawText: string): string[] {
  const trimmed = rawText.trim();
  if (trimmed.length < MIN_PARAGRAPH_LENGTH_FOR_FAST_START) {
    return [trimmed];
  }

  const {sentenceEnds, clauseBreaks} = findSafeSplitPoints(trimmed);

  let cut = pickBestCut(
    sentenceEnds,
    FIRST_CHUNK_MIN,
    FIRST_CHUNK_MAX,
    FIRST_CHUNK_TARGET,
    trimmed.length,
  );

  if (cut === null) {
    cut = pickBestCut(
      clauseBreaks,
      24,
      64,
      FIRST_CHUNK_TARGET,
      trimmed.length,
    );
  }

  if (cut === null) {
    return [trimmed];
  }

  const firstChunk = trimmed.slice(0, cut).trim();
  const remainder = trimmed.slice(cut).trim();

  const meaningfulFirst = firstChunk
    .replace(/[（(【\[][^）)\]】]{1,40}[）)\]】]/g, '')
    .replace(/[\s，。！？、；：“”"'.…—\-]/g, '');

  if (meaningfulFirst.length < 6 || remainder.length < MIN_REMAINDER_LENGTH) {
    return [trimmed];
  }

  return [firstChunk, ...splitRemainderIntoNormalChunks(remainder)];
}
