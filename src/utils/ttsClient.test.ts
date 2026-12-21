import {afterEach, describe, expect, it} from 'bun:test';
import {
  DEFAULT_GEMINI_STYLE_PROMPT,
  GEMINI_PREBUILT_VOICES,
  GEMINI_TTS_MODELS,
} from '../data/voices';
import {
  base64AudioToWavBlob,
  ContentBlockedError,
  fetchGeminiVoiceLibrary,
  getOrderedPcEndpoints,
  isAbortError,
  isChineseMandarinVoice,
  isPcCoolingDown,
  normalizeGptSovitsText,
  probeLocalBackendHealth,
  RateLimitError,
  resetGeminiModelResolutionCache,
  resetPcFailoverCooldowns,
  resolveGptSovitsUrl,
  synthesizeGeminiDirect,
  synthesizeGptSovits,
} from './ttsClient';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  resetGeminiModelResolutionCache();
  resetPcFailoverCooldowns();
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
    expect(
      (capturedBody!.safetySettings as Array<{threshold: string}>).every(
        (s) => s.threshold === 'BLOCK_NONE',
      ),
    ).toBe(true);
  });

  it('throws explicit ContentBlockedError without rewriting text when Gemini rejects via promptFeedback or SAFETY finishReason', async () => {
    let callCount = 0;
    globalThis.fetch = (async () => {
      callCount += 1;
      return new Response(
        JSON.stringify({
          promptFeedback: {blockReason: 'SAFETY'},
          candidates: [],
        }),
        {status: 200, headers: {'Content-Type': 'application/json'}},
      );
    }) as typeof fetch;

    let caught: unknown = null;
    try {
      await synthesizeGeminiDirect({
        text: '测试历史政治评论原文不会被静默跳过。',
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

    expect(caught instanceof ContentBlockedError).toBe(true);
    expect((caught as ContentBlockedError).blockReason).toBe('SAFETY');
    expect((caught as Error).message).toContain('未删改任何原文');
    // Should not silently retry other Gemini models when content policy rejected the text
    expect(callCount).toBe(1);
  });

  it('rotates automatically between 3.8-flash-lite-tts and 3.8-flash-tts on 429 burst limit', async () => {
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
    expect(calledModels).toEqual(['gemini-3.8-flash-lite-tts', 'gemini-3.8-flash-tts']);

    // Also test reverse 429 rotation: primary 3.8-flash-tts -> backup 3.8-flash-lite-tts
    resetGeminiModelResolutionCache();
    calledModels.length = 0;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      const model = url.match(/models\/([^:]+):generateContent/)?.[1] ?? '';
      calledModels.push(model);
      if (model === 'gemini-3.8-flash-tts') {
        return new Response(
          JSON.stringify({error: {code: 429, message: 'Resource exhausted. Please retry in 5s.'}}),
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

    const blobReverse = await synthesizeGeminiDirect({
      text: '反向轮换免费额度池测试。',
      pitchOffset: 0,
      scriptMode: false,
      geminiDirect: {
        apiKey: 'AIzaTestKey123',
        model: 'gemini-3.8-flash-tts',
        prebuiltVoice: 'Leda',
        voiceDisplayName: 'Leda',
        stylePrompt: DEFAULT_GEMINI_STYLE_PROMPT,
        favoriteVoices: [],
      },
    });
    expect(blobReverse.size).toBe(48);
    expect(calledModels).toEqual(['gemini-3.8-flash-tts', 'gemini-3.8-flash-lite-tts']);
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
        secondaryEndpointUrl: '',
        activePc: 'auto',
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

  it('orders dual-PC Tailscale candidates properly for auto, pc1, pc2, and PC 2-only configs', () => {
    const bothConfig = {
      endpointUrl: 'https://pc1.tailxxxx.ts.net',
      secondaryEndpointUrl: 'https://pc2.tailxxxx.ts.net',
      activePc: 'auto' as const,
      refAudioPath: '',
      promptText: '',
      promptLang: 'zh' as const,
      textLang: 'zh' as const,
    };

    expect(getOrderedPcEndpoints(bothConfig).map((c) => c.slot)).toEqual(['pc1', 'pc2']);
    expect(
      getOrderedPcEndpoints({...bothConfig, activePc: 'pc1'}).map((c) => c.slot),
    ).toEqual(['pc1', 'pc2']);
    expect(
      getOrderedPcEndpoints({...bothConfig, activePc: 'pc2'}).map((c) => c.slot),
    ).toEqual(['pc2', 'pc1']);

    const pc2OnlyConfig = {
      ...bothConfig,
      endpointUrl: '',
      activePc: 'auto' as const,
    };
    expect(getOrderedPcEndpoints(pc2OnlyConfig).map((c) => c.slot)).toEqual(['pc2']);
  });

  it('automatically fails over from offline PC 1 (502) to healthy PC 2 and puts PC 1 on cooldown', async () => {
    const hitUrls: string[] = [];

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      hitUrls.push(url);
      if (url.includes('pc1.tailxxxx.ts.net')) {
        return new Response('PC 1 offline', {status: 502});
      }
      return new Response(new Uint8Array([0xff, 0xfb, 0x90, 0x64]), {
        status: 200,
        headers: {'Content-Type': 'audio/mpeg'},
      });
    }) as typeof fetch;

    const config = {
      endpointUrl: 'https://pc1.tailxxxx.ts.net',
      secondaryEndpointUrl: 'https://pc2.tailxxxx.ts.net',
      activePc: 'auto' as const,
      refAudioPath: '',
      promptText: '',
      promptLang: 'zh' as const,
      textLang: 'zh' as const,
    };

    const res1 = await synthesizeGptSovits({
      text: '双电脑自动接力第一句。',
      scriptMode: false,
      config,
    });

    expect(res1.type).toBe('audio/mpeg');
    expect(hitUrls).toEqual([
      'https://pc1.tailxxxx.ts.net/tts',
      'https://pc2.tailxxxx.ts.net/tts',
    ]);
    expect(isPcCoolingDown('pc1')).toBe(true);
    expect(isPcCoolingDown('pc2')).toBe(false);

    // Subsequent call skips cooling-down PC 1 and goes straight to PC 2
    hitUrls.length = 0;
    const res2 = await synthesizeGptSovits({
      text: '双电脑自动接力第二句。',
      scriptMode: false,
      config,
    });

    expect(res2.type).toBe('audio/mpeg');
    expect(hitUrls).toEqual(['https://pc2.tailxxxx.ts.net/tts']);
  });

  it('surfaces lastGeminiError returned by PC /health endpoint for mobile diagnostics', async () => {
    globalThis.fetch = (async () => {
      return new Response(
        JSON.stringify({
          ok: true,
          engine: 'gemini+edge-v2',
          cacheCount: 12,
          lastGeminiError: '无法连接本机代理 http://127.0.0.1:7890',
        }),
        {status: 200, headers: {'Content-Type': 'application/json'}},
      );
    }) as typeof fetch;

    const health = await probeLocalBackendHealth('https://win-8dp545mvpn9.tail4613b9.ts.net');
    expect(health.ok).toBe(true);
    expect(health.message).toContain('gemini+edge-v2');
    expect(health.message).toContain('硬盘已缓存 12 段');
    expect(health.message).toContain('无法连接本机代理 http://127.0.0.1:7890');
  });

  it('normalizes screenplay stage directions only when scriptMode is enabled and detects binary MP3 headers on octet-stream responses', async () => {
    expect(normalizeGptSovitsText('（轻笑）你好呀', true)).toBe('你好呀');
    expect(normalizeGptSovitsText('（轻笑）你好呀', false)).toBe('（轻笑）你好呀');

    globalThis.fetch = (async () => {
      // ID3v2 MP3 magic bytes returned with generic application/octet-stream MIME
      return new Response(new Uint8Array([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00]), {
        status: 200,
        headers: {'Content-Type': 'application/octet-stream'},
      });
    }) as typeof fetch;

    const blob = await synthesizeGptSovits({
      text: '测试二进制魔数识别 MP3 而非盲目套用 WAV。',
      scriptMode: false,
      config: {
        endpointUrl: 'https://my-4060.ts.net/tts',
        secondaryEndpointUrl: '',
        activePc: 'auto',
        refAudioPath: '',
        promptText: '',
        promptLang: 'zh',
        textLang: 'zh',
      },
    });

    expect(blob.type).toBe('audio/mpeg');
  });
});

