import {describe, expect, it} from 'bun:test';
import {splitIntoParagraphs, splitIntoParagraphsAsync} from './textParser';

describe('splitIntoParagraphs for long texts', () => {
  it('splits 5000+ Chinese characters into bounded 180-char chunks quickly without losing text', () => {
    const unit = '窗外的晚风轻轻吹过旧书店的屋檐，雨滴顺着玻璃滑落，我倒了一杯温热的麦茶，准备继续读下去。';
    const repeatCount = Math.ceil(5200 / unit.length);
    const longText = Array.from({length: repeatCount}, () => unit).join('');

    expect(longText.length).toBeGreaterThan(5000);

    const t0 = performance.now();
    const paragraphs = splitIntoParagraphs(longText);
    const elapsedMs = performance.now() - t0;

    expect(elapsedMs).toBeLessThan(100);
    expect(paragraphs.length).toBeGreaterThanOrEqual(28);
    for (const p of paragraphs) {
      expect(p.length).toBeLessThanOrEqual(180);
    }
    expect(paragraphs.join('')).toBe(longText);
  });

  it('breaks oversized comma-only Chinese sentences cleanly within MAX_PARAGRAPH_LEN (180)', () => {
    const hugeSentence = Array.from(
      {length: 15},
      (_, idx) => `第${idx + 1}段文字先聊聊今天路过街角看见的小猫和老梧桐树，`,
    ).join('');

    const paragraphs = splitIntoParagraphs(hugeSentence);
    expect(paragraphs.length).toBeGreaterThan(1);
    for (const p of paragraphs) {
      expect(p.length).toBeLessThanOrEqual(180);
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
});
