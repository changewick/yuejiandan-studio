import {afterEach, describe, expect, it} from 'bun:test';
import {DEFAULT_GEMINI_STYLE_PROMPT, VOICE_PROFILES} from '../data/voices';
import {
  base64AudioToWavBlob,
  isAbortError,
  probeBackendNodeHealth,
  resetGeminiModelResolutionCache,
  resolveBackendHealthUrl,
  resolveBackendTtsUrl,
  synthesizeGeminiDirect,
  synthesizeViaBackendNode,
} from './ttsClient';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  resetGeminiModelResolutionCache();
});

describe('VOICE_PROFILES catalog', () => {
  it('provides unified Mandarin female voices first and maps Edge/Gemini/Kokoro IDs', () => {
    expect(VOICE_PROFILES.length).toBeGreaterThanOrEqual(5);
    expect(VOICE_PROFILES[0].id).toBe('qingyun-xiaoxiao');
    expect(VOICE_PROFILES[0].dialect).toBe('mandarin');
    for (const v of VOICE_PROFILES) {
      expect(v.edgeVoice.length).toBeGreaterThan(0);
      expect(v.geminiVoice.length).toBeGreaterThan(0);
      expect(v.kokoroVoice.length).toBeGreaterThan(0);
    }
  });
});

describe('backend URL resolution', () => {
  it('appends /tts for bare tunnel/worker origins and preserves explicit paths', () => {
    expect(resolveBackendTtsUrl('https://demo.trycloudflare.com')).toBe(
      'https://demo.trycloudflare.com/tts',
    );
    expect(resolveBackendTtsUrl('https://qingyun.user.workers.dev/')).toBe(
      'https://qingyun.user.workers.dev/tts',
    );
    expect(resolveBackendTtsUrl('https://demo.trycloudflare.com/v1/audio/speech')).toBe(
      'https://demo.trycloudflare.com/v1/audio/speech',
    );
    expect(resolveBackendHealthUrl('https://demo.trycloudflare.com/tts')).toBe(
      'https://demo.trycloudflare.com/health',
    );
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

  it('passes through complete WAV payload without double-wrapping', () => {
    const header = new Uint8Array(44);
    header.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
    header.set([0x57, 0x41, 0x56, 0x45], 8); // WAVE
    const b64 = btoa(String.fromCharCode(...header));
    const blob = base64AudioToWavBlob(b64, 'audio/wav');

    expect(blob.type).toBe('audio/wav');
    expect(blob.size).toBe(44);
  });
});

describe('synthesizeViaBackendNode & probeBackendNodeHealth', () => {
  it('sends Edge voice + engine preference to PC/Cloud backend and returns MP3 blob', async () => {
    let capturedUrl = '';
    let capturedBody: Record<string, unknown> | null = null;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      capturedUrl = typeof input === 'string' ? input : input.toString();
      capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      return new Response(new Uint8Array([0xff, 0xfb, 0x90, 0x00]), {
        status: 200,
        headers: {'Content-Type': 'audio/mpeg'},
      });
    }) as typeof fetch;

    const blob = await synthesizeViaBackendNode({
      node: {
        id: 'pc1',
        name: '电脑 1（主力机）',
        endpointUrl: 'https://pc1.trycloudflare.com',
        preferredEngine: 'auto',
      },
      text: '（轻笑）你好呀，今晚我们继续听。',
      voiceId: 'qingyun-xiaoxiao',
      pitchOffset: 0,
      scriptMode: true,
    });

    expect(capturedUrl).toBe('https://pc1.trycloudflare.com/tts');
    expect(capturedBody?.voice).toBe('zh-CN-XiaoxiaoNeural');
    expect(capturedBody?.engine).toBe('auto');
    expect(String(capturedBody?.text)).not.toContain('轻笑');
    expect(blob.type).toBe('audio/mpeg');
    expect(blob.size).toBe(4);
  });

  it('probes /health endpoint and reports latency + GPU readiness', async () => {
    globalThis.fetch = (async () => {
      return new Response(
        JSON.stringify({ok: true, engine: 'gpt-sovits+edge-v2', gpuReady: true}),
        {status: 200, headers: {'Content-Type': 'application/json'}},
      );
    }) as typeof fetch;

    const res = await probeBackendNodeHealth('https://pc1.trycloudflare.com');
    expect(res.ok).toBe(true);
    expect(res.engineLabel).toContain('显卡模型已就绪');
    expect(res.latencyMs).toBeGreaterThanOrEqual(1);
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
      voiceId: 'qingyun-xiaoxiao',
      pitchOffset: 0,
      scriptMode: false,
      geminiDirect: {
        apiKey: 'AIzaTestKey123',
        model: 'gemini-3.8-flash-lite-tts',
        stylePrompt: DEFAULT_GEMINI_STYLE_PROMPT,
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
      voiceId: 'qingyun-xiaoxiao',
      pitchOffset: 0,
      scriptMode: false,
      signal: controller.signal,
      geminiDirect: {
        apiKey: 'AIzaTestKey123',
        model: 'gemini-3.8-flash-lite-tts',
        stylePrompt: DEFAULT_GEMINI_STYLE_PROMPT,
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
      voiceId: 'qingyun-xiaoxiao',
      pitchOffset: 0,
      scriptMode: false,
      geminiDirect: {
        apiKey: 'AIzaTestKey123',
        model: 'gemini-3.8-flash-lite-tts',
        stylePrompt: DEFAULT_GEMINI_STYLE_PROMPT,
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
