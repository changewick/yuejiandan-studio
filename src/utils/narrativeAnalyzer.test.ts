import {describe, expect, it} from 'bun:test';
import {analyzeParagraphInContext} from './narrativeAnalyzer';

describe('narrativeAnalyzer contextual prosody & character consistency', () => {
  it('distinguishes pure narration, dialogue, and mixed prose without modifying input text', () => {
    const paragraphs = [
      '夜幕低垂，长街上的路灯依次亮起，石板路泛着微凉的光。',
      '林晚轻声问道：“你今晚还回书店吗？”',
      '“嗯，还有两页档案没整理完。”',
    ];
    const snapshot = [...paragraphs];

    const p0 = analyzeParagraphInContext(paragraphs, 0);
    const p1 = analyzeParagraphInContext(paragraphs, 1);
    const p2 = analyzeParagraphInContext(paragraphs, 2);

    expect(paragraphs).toEqual(snapshot);
    expect(p0.segmentKind).toBe('narration');
    expect(p0.speakerName).toBeNull();
    expect(p0.contextualStyle).toContain('旁白叙述稳重平和');

    expect(p1.segmentKind).toBe('mixed');
    expect(p1.speakerName).toBe('林晚');
    expect(p1.contextualStyle).toContain('林晚');

    expect(p2.segmentKind).toBe('dialogue');
    expect(p2.speakerName).toBe('林晚');
  });

  it('keeps deterministic vocal register consistency for recurring named characters', () => {
    const paragraphs = [
      '林晚说道：“先把门锁上吧。”',
      '陈默冷笑一声：“没必要，他们早就到了。”',
      '窗外风声骤急。',
      '林晚问道：“那我们现在走吗？”',
    ];

    const firstLin = analyzeParagraphInContext(paragraphs, 0);
    const chen = analyzeParagraphInContext(paragraphs, 1);
    const secondLin = analyzeParagraphInContext(paragraphs, 3);
    const threeChar = analyzeParagraphInContext(['林小晚说道：“我也去。”'], 0);

    expect(firstLin.speakerName).toBe('林晚');
    expect(secondLin.speakerName).toBe('林晚');
    expect(chen.speakerName).toBe('陈默');
    expect(threeChar.speakerName).toBe('林小晚');

    // Extract the assigned character register description after 切为 / 保持
    const extractRegister = (style: string) => {
      const m = style.match(/(?:切为|保持)([^，]+)/);
      return m?.[1] ?? '';
    };
    expect(extractRegister(firstLin.contextualStyle)).not.toBe('');
    expect(extractRegister(firstLin.contextualStyle)).toBe(extractRegister(secondLin.contextualStyle));
  });

  it('carries emotional inertia from preceding tense or melancholy context onto short follow-up lines', () => {
    const tenseSeq = [
      '枪声骤然响起，他猛地扑倒在墙角，呼吸急促，危险正在逼近！！',
      '“别动！”',
    ];
    const followTense = analyzeParagraphInContext(tenseSeq, 1);
    expect(followTense.mood).toBe('tense');

    const sadSeq = [
      '站台上的雨越下越大，眼泪终于落了下来，离别还是来了，沉默令人酸楚。',
      '“走吧……”',
    ];
    const followSad = analyzeParagraphInContext(sadSeq, 1);
    expect(followSad.mood).toBe('melancholy');
    expect(followSad.contextualStyle).toContain('省略号');
  });
});
