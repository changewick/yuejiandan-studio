import {describe, expect, it} from 'bun:test';
import {splitIntoParagraphs, splitIntoParagraphsAsync} from './textParser';

describe('splitIntoParagraphs for long texts', () => {
  it('splits 5000+ Chinese characters into bounded 220-char chunks quickly without losing text', () => {
    const unit = '窗外的晚风轻轻吹过旧书店的屋檐，雨滴顺着玻璃滑落，我倒了一杯温热的麦茶，准备继续读下去。';
    const repeatCount = Math.ceil(5200 / unit.length);
    const longText = Array.from({length: repeatCount}, () => unit).join('');

    expect(longText.length).toBeGreaterThan(5000);

    const t0 = performance.now();
    const paragraphs = splitIntoParagraphs(longText);
    const elapsedMs = performance.now() - t0;

    expect(elapsedMs).toBeLessThan(100);
    expect(paragraphs.length).toBeGreaterThanOrEqual(24);
    for (const p of paragraphs) {
      expect(p.length).toBeLessThanOrEqual(220);
    }
    expect(paragraphs.join('')).toBe(longText);
  });

  it('breaks oversized comma-only Chinese sentences cleanly within MAX_PARAGRAPH_LEN (220)', () => {
    const hugeSentence = Array.from(
      {length: 18},
      (_, idx) => `第${idx + 1}段文字先聊聊今天路过街角看见的小猫和老梧桐树，`,
    ).join('');

    const paragraphs = splitIntoParagraphs(hugeSentence);
    expect(paragraphs.length).toBeGreaterThan(1);
    for (const p of paragraphs) {
      expect(p.length).toBeLessThanOrEqual(220);
    }
    expect(paragraphs.join('')).toBe(hugeSentence);
  });

  it('time-slices 20,000+ character imports asynchronously without dropping content', async () => {
    const unit = '夜色深沉，灯火映在青石板上，书页翻动的声音显得格外清晰。';
    const blocks = Array.from({length: 800}, () => unit).join('\n\n');
    expect(blocks.length).toBeGreaterThan(20_000);

    const paragraphs = await splitIntoParagraphsAsync(blocks);
    expect(paragraphs.length).toBe(800);
    expect(paragraphs[0]).toBe(unit);
    expect(paragraphs[799]).toBe(unit);
  });

  it('incrementally parses 30,000+ char zero-newline mixed Chinese/English text with progress and cancellation', async () => {
    const unit = '在1998年的雨夜里，林晚说：“This history is worth reading carefully.”陈默点了点头，窗外依然静寂。';
    const singleLine = Array.from({length: 600}, () => unit).join('');
    expect(singleLine.includes('\n')).toBe(false);
    expect(singleLine.length).toBeGreaterThan(30_000);

    const progressValues: number[] = [];
    const paragraphs = await splitIntoParagraphsAsync(singleLine, {
      onProgress: (p) => progressValues.push(p),
    });

    expect(paragraphs.length).toBeGreaterThan(120);
    expect(progressValues.at(-1)).toBe(100);
    for (const p of paragraphs) {
      expect(p.length).toBeLessThanOrEqual(220);
      expect(p.startsWith('”')).toBe(false);
      expect(p.startsWith('」')).toBe(false);
    }
    expect(paragraphs.join('')).toBe(singleLine);

    const controller = new AbortController();
    controller.abort();
    let caught: unknown = null;
    try {
      await splitIntoParagraphsAsync(singleLine, {signal: controller.signal});
    } catch (err) {
      caught = err;
    }
    expect((caught as {name?: string})?.name).toBe('AbortError');
  });

  it('Target C: preserves underscores, asterisks, and backticks verbatim without deleting user text', () => {
    const raw = '# 历史档案摘录\n在____年的报道中，保留了****星号标记以及 `raw_note` 注释内容。';
    const paragraphs = splitIntoParagraphs(raw);
    expect(paragraphs).toEqual([
      '历史档案摘录',
      '在____年的报道中，保留了****星号标记以及 `raw_note` 注释内容。',
    ]);
  });
});
