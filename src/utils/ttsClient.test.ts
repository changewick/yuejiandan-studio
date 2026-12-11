import {afterEach, describe, expect, it} from 'bun:test';
import {DEFAULT_GEMINI_STYLE_PROMPT, GEMINI_PREBUILT_VOICES} from '../data/voices';
import {
  base64AudioToWavBlob,
  fetchGeminiVoiceLibrary,
  isAbortError,
  isChineseMandarinVoice,
  synthesizeGeminiDirect,
} from './ttsClient';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe('voices catalog defaults', () => {
  it('prioritizes young/natural female voices without Cantonese defaults', () => {
    const top5 = GEMINI_PREBUILT_VOICES.slice(0, 5).map((v) => v.id);
    expect(top5).toEqual(['Leda', 'Zephyr', 'Aoede', 'Callirrhoe', 'Kore']);
    const allText = JSON.stringify(GEMINI_PREBUILT_VOICES);
    expect(allText).not.toContain('粤语');
    expect(allText).not.toContain('cantonese');
  });
});

describe('base64AudioToWavBlob', () => {
  it('wraps raw 16-bit PCM into a valid RIFF/WAVE header for iOS Safari', async () => {
    const pcm = new Uint8Array([0x01, 0x00, 0x02, 0x00]);
    const b64 = btoa(String.fromCharCode(...pcm));
    const blob = base64AudioToWavBlob(b64, 'audio/L16;codec=pcm;rate=24000');

    expect(blob.type).toBe('audio/wav');
    expect(blob.size).toBe(48);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    expect(String.fromCharCode(...bytes.slice(0, 4))).toBe('RIFF');
    expect(String.fromCharCode(...bytes.slice(8, 12))).toBe('WAVE');
  });

  it('passes through complete WAV payload without double-wrapping', async () => {
    const header = new Uint8Array(44);
    header.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
    header.set([0x57, 0x41, 0x56, 0x45], 8); // WAVE
    const b64 = btoa(String.fromCharCode(...header));
    const blob = base64AudioToWavBlob(b64, 'audio/wav');

    expect(blob.type).toBe('audio/wav');
    expect(blob.size).toBe(44);
  });
});

describe('isChineseMandarinVoice', () => {
  it('matches Mandarin/Chinese tags and excludes Cantonese-only tags', () => {
    expect(
      isChineseMandarinVoice({
        id: 'cmn-cn-female-1',
        displayName: 'Xiaoyu',
        gender: 'female',
        languageCode: 'zh-CN',
        regionCode: 'CN',
        accent: 'Mandarin',
        persona: 'Warm',
        pitch: 'medium',
        context: 'Audiobook',
        description: 'Natural Mandarin voice',
        voiceType: 'prebuilt',
      }),
    ).toBe(true);

    expect(
      isChineseMandarinVoice({
        id: 'yue-hk-female-1',
        displayName: 'Cantonese Girl',
        gender: 'female',
        languageCode: 'zh-HK',
        regionCode: 'HK',
        accent: 'Cantonese',
        persona: 'Warm',
        pitch: 'medium',
        context: '',
        description: 'Hong Kong Cantonese',
        voiceType: 'prebuilt',
      }),
    ).toBe(false);
  });
});

describe('fetchGeminiVoiceLibrary', () => {
  it('queries GET /v1beta/voices, filters female voices, and prioritizes Chinese voices', async () => {
    const requestedUrls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      requestedUrls.push(url);
      return new Response(
        JSON.stringify({
          voices: [
            {
              id: 'en-male-1',
              display_name: 'Marcus',
              gender: 'male',
              language_code: 'en-US',
            },
            {
              id: 'Callirrhoe',
              display_name: 'Callirrhoe',
              gender: 'female',
              language_code: 'en-US',
              description: 'Easy-going',
            },
            {
              id: 'zh-warm-1',
              display_name: 'Qingyun-CN',
              gender: 'female',
              language_codes: ['en-US', 'zh-CN'],
              description: 'Mandarin storytelling female',
            },
          ],
        }),
        {status: 200, headers: {'Content-Type': 'application/json'}},
      );
    }) as typeof fetch;

    const voices = await fetchGeminiVoiceLibrary('AIzaTestKey123');
    expect(
      requestedUrls.some((u) => u.startsWith('https://generativelanguage.googleapis.com/v1beta/voices')),
    ).toBe(true);
    expect(voices.map((v) => v.id)).toEqual(['zh-warm-1', 'Callirrhoe']);
    expect(voices[0].languageCode).toBe('zh-CN');
  });
});

describe('synthesizeGeminiDirect', () => {
  it('passes editable stylePrompt to speech_metadata.style for gemini-3.8-flash-lite-tts', async () => {
    let capturedBody: Record<string, unknown> | null = null;
    let capturedUrl = '';
    const fakePcm = btoa(String.fromCharCode(0x00, 0x01, 0x02, 0x03));

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      capturedUrl = typeof input === 'string' ? input : input.toString();
      capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    inlineData: {
                      mimeType: 'audio/L16;codec=pcm;rate=24000',
                      data: fakePcm,
                    },
                  },
                ],
              },
            },
          ],
        }),
        {status: 200, headers: {'Content-Type': 'application/json'}},
      );
    }) as typeof fetch;

    const blob = await synthesizeGeminiDirect({
      text: '今晚的风很轻。',
      pitchOffset: 0,
      scriptMode: false,
      geminiDirect: {
        apiKey: 'AIzaTestKey123',
        model: 'gemini-3.8-flash-lite-tts',
        prebuiltVoice: 'Leda',
        voiceDisplayName: 'Leda',
        stylePrompt: DEFAULT_GEMINI_STYLE_PROMPT,
        favoriteVoices: [],
      },
    });

    expect(blob.type).toBe('audio/wav');
    expect(capturedUrl).toContain('gemini-3.8-flash-lite-tts:generateContent');
    expect(capturedBody).not.toBeNull();
    const parts = (capturedBody!.contents as Array<{parts: Array<Record<string, unknown>>}>)[0].parts;
    expect(parts[0].text).toBe('今晚的风很轻。');
    expect((parts[0].speech_metadata as {style: string}).style).toBe(DEFAULT_GEMINI_STYLE_PROMPT);
  });

  it('aborts cleanly and throws AbortError when AbortSignal is canceled', async () => {
    const controller = new AbortController();
    globalThis.fetch = ((_input: RequestInfo | URL, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const err = new Error('The operation was aborted');
          err.name = 'AbortError';
          reject(err);
        });
      });
    }) as typeof fetch;

    const promise = synthesizeGeminiDirect({
      text: '测试中断试听。',
      pitchOffset: 0,
      scriptMode: false,
      signal: controller.signal,
      geminiDirect: {
        apiKey: 'AIzaTestKey123',
        model: 'gemini-3.8-flash-lite-tts',
        prebuiltVoice: 'Leda',
        voiceDisplayName: 'Leda',
        stylePrompt: DEFAULT_GEMINI_STYLE_PROMPT,
        favoriteVoices: [],
      },
    });

    controller.abort();
    let caught: unknown = null;
    try {
      await promise;
    } catch (e) {
      caught = e;
    }
    expect(isAbortError(caught)).toBe(true);
  });

  it('falls back sequentially from 3.8-lite -> 3.8 -> 2.5 when 404 occurs', async () => {
    const calledModels: string[] = [];
    const fakePcm = btoa(String.fromCharCode(0x00, 0x01, 0x02, 0x03));

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      const match = url.match(/models\/([^:]+):generateContent/);
      const model = match?.[1] ?? '';
      calledModels.push(model);

      if (model !== 'gemini-2.5-flash-preview-tts') {
        return new Response(JSON.stringify({error: {code: 404, message: 'Not found'}}), {
          status: 404,
          headers: {'Content-Type': 'application/json'},
        });
      }

      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    inlineData: {
                      mimeType: 'audio/L16;codec=pcm;rate=24000',
                      data: fakePcm,
                    },
                  },
                ],
              },
            },
          ],
        }),
        {status: 200, headers: {'Content-Type': 'application/json'}},
      );
    }) as typeof fetch;

    const blob = await synthesizeGeminiDirect({
      text: '自动回退测试。',
      pitchOffset: 0,
      scriptMode: false,
      geminiDirect: {
        apiKey: 'AIzaTestKey123',
        model: 'gemini-3.8-flash-lite-tts',
        prebuiltVoice: 'Leda',
        voiceDisplayName: 'Leda',
        stylePrompt: DEFAULT_GEMINI_STYLE_PROMPT,
        favoriteVoices: [],
      },
    });

    expect(blob.size).toBe(48);
    expect(calledModels).toEqual([
      'gemini-3.8-flash-lite-tts',
      'gemini-3.8-flash-tts',
      'gemini-2.5-flash-preview-tts',
    ]);
  });
});
