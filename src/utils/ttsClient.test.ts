import {afterEach, describe, expect, it} from 'bun:test';
import {
  DEFAULT_GEMINI_STYLE_PROMPT,
  GEMINI_PREBUILT_VOICES,
  GEMINI_TTS_MODELS,
} from '../data/voices';
import {
  base64AudioToWavBlob,
  fetchGeminiVoiceLibrary,
  isAbortError,
  isChineseMandarinVoice,
  RateLimitError,
  resetGeminiModelResolutionCache,
  resolveGptSovitsUrl,
  synthesizeGeminiDirect,
  synthesizeGptSovits,
} from './ttsClient';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  resetGeminiModelResolutionCache();
});

describe('voices & models defaults', () => {
  it('defaults to fastest free gemini-3.8-flash-lite-tts first and young natural female voices', () => {
    expect(GEMINI_TTS_MODELS[0].id).toBe('gemini-3.8-flash-lite-tts');
    const top5 = GEMINI_PREBUILT_VOICES.slice(0, 5).map((v) => v.id);
    expect(top5).toEqual(['Leda', 'Zephyr', 'Aoede', 'Callirrhoe', 'Kore']);
    const allText = JSON.stringify(GEMINI_PREBUILT_VOICES);
    expect(allText).not.toContain('粤语');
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
});

describe('Extended Voice Library helpers', () => {
  it('filters Mandarin/Chinese female voices cleanly', async () => {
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
        context: '',
        description: 'Natural Mandarin voice',
        voiceType: 'prebuilt',
      }),
    ).toBe(true);

    globalThis.fetch = (async () => {
      return new Response(
        JSON.stringify({
          voices: [
            {id: 'en-male-1', display_name: 'Marcus', gender: 'male', language_code: 'en-US'},
            {id: 'Callirrhoe', display_name: 'Callirrhoe', gender: 'female', language_code: 'en-US'},
            {
              id: 'zh-warm-1',
              display_name: 'Qingyun-CN',
              gender: 'female',
              language_codes: ['en-US', 'zh-CN'],
            },
          ],
        }),
        {status: 200, headers: {'Content-Type': 'application/json'}},
      );
    }) as typeof fetch;

    const voices = await fetchGeminiVoiceLibrary('AIzaTestKey123');
    expect(voices.map((v) => v.id)).toEqual(['zh-warm-1', 'Callirrhoe']);
  });
});

describe('synthesizeGeminiDirect fastest free model & 429 rotation', () => {
  it('sends speech_metadata.style to gemini-3.8-flash-lite-tts', async () => {
    let capturedUrl = '';
    let capturedBody: Record<string, unknown> | null = null;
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
    const parts = (capturedBody!.contents as Array<{parts: Array<Record<string, unknown>>}>)[0]
      .parts;
    expect((parts[0].speech_metadata as {style: string}).style).toBe(DEFAULT_GEMINI_STYLE_PROMPT);
  });

  it('rotates automatically from 3.8-flash-lite-tts to 2.5-flash-preview-tts on 429 burst limit', async () => {
    const calledModels: string[] = [];
    const fakePcm = btoa(String.fromCharCode(0x00, 0x01, 0x02, 0x03));

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      const model = url.match(/models\/([^:]+):generateContent/)?.[1] ?? '';
      calledModels.push(model);

      if (model === 'gemini-3.8-flash-lite-tts') {
        return new Response(
          JSON.stringify({error: {code: 429, message: 'Resource exhausted. Please retry in 8s.'}}),
          {status: 429, headers: {'Content-Type': 'application/json'}},
        );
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
      text: '无感自动轮换免费额度池测试。',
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
    expect(calledModels).toEqual(['gemini-3.8-flash-lite-tts', 'gemini-2.5-flash-preview-tts']);
  });

  it('throws RateLimitError with parsed retryAfterMs when all free buckets return 429', async () => {
    globalThis.fetch = (async () => {
      return new Response(
        JSON.stringify({error: {code: 429, message: 'Quota exceeded. Please retry in 9.5s'}}),
        {status: 429, headers: {'Content-Type': 'application/json'}},
      );
    }) as typeof fetch;

    let caught: unknown = null;
    try {
      await synthesizeGeminiDirect({
        text: '测试全部桶限流。',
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
    } catch (err) {
      caught = err;
    }

    expect(caught instanceof RateLimitError).toBe(true);
    expect((caught as RateLimitError).retryAfterMs).toBe(10_000);
  });

  it('aborts cleanly on AbortSignal', async () => {
    const controller = new AbortController();
    controller.abort();

    let caught: unknown = null;
    try {
      await synthesizeGeminiDirect({
        text: '中断测试',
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
    } catch (e) {
      caught = e;
    }
    expect(isAbortError(caught)).toBe(true);
  });
});

describe('synthesizeGptSovits local model interface', () => {
  it('resolves bare host to /tts and posts ref_audio_path + prompt_text cleanly', async () => {
    expect(resolveGptSovitsUrl('https://my-4060.ts.net')).toBe('https://my-4060.ts.net/tts');

    let capturedUrl = '';
    let capturedBody: Record<string, unknown> | null = null;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      capturedUrl = typeof input === 'string' ? input : input.toString();
      capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      return new Response(new Uint8Array([0x52, 0x49, 0x46, 0x46]), {
        status: 200,
        headers: {'Content-Type': 'audio/wav'},
      });
    }) as typeof fetch;

    const blob = await synthesizeGptSovits({
      text: '（轻笑）这是本地 4060 克隆女声测试。',
      scriptMode: true,
      config: {
        endpointUrl: 'https://my-4060.ts.net/tts',
        refAudioPath: 'D:/GPT-SoVITS/ref/jok.wav',
        promptText: '参考音频台词',
        promptLang: 'zh',
        textLang: 'zh',
      },
    });

    expect(capturedUrl).toBe('https://my-4060.ts.net/tts');
    expect(capturedBody?.ref_audio_path).toBe('D:/GPT-SoVITS/ref/jok.wav');
    expect(capturedBody?.prompt_text).toBe('参考音频台词');
    expect(String(capturedBody?.text)).not.toContain('轻笑');
    expect(blob.type).toBe('audio/wav');
  });
});
