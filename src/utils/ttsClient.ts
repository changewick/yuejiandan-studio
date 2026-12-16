import {DEFAULT_GEMINI_STYLE_PROMPT, getVoiceById} from '../data/voices';
import type {
  BackendNodeConfig,
  GeminiDirectConfig,
  GeminiTtsModel,
} from '../types/reader';
import {
  recordApi429,
  recordBase64Decode,
  recordTtsNetworkRequest,
} from './perfMonitor';
import {parseScreenplayParagraph} from './scriptParser';

const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

export class MissingEngineConfigError extends Error {
  constructor() {
    super(
      '尚未连接语音后端：请点右上角「节点与设置」，填入 24h 免费云端地址或扫码绑定电脑一键后端（也可填本地 Gemini Key）。',
    );
    this.name = 'MissingEngineConfigError';
  }
}

export class RateLimitError extends Error {
  constructor(
    message = 'Gemini 免费层请求频率已达上限（429），建议绑定 24h 免费云端后端或电脑一键后端实现无限畅读。',
  ) {
    super(message);
    this.name = 'RateLimitError';
  }
}

export function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const name = (err as {name?: string}).name;
  const msg = (err as {message?: string}).message ?? '';
  return name === 'AbortError' || msg.includes('Request aborted') || msg.includes('请求已取消');
}

export function createAbortError(): Error {
  const err = new Error('请求已取消');
  err.name = 'AbortError';
  return err;
}

const nativeFromBase64 = (
  Uint8Array as unknown as {fromBase64?: (b64: string) => Uint8Array}
).fromBase64;

function base64ToUint8Array(base64: string): Uint8Array {
  const clean = base64.includes(',') ? base64.slice(base64.indexOf(',') + 1) : base64;
  if (typeof nativeFromBase64 === 'function') {
    try {
      return nativeFromBase64(clean.replace(/\s+/g, ''));
    } catch {
      // Fallback to atob below
    }
  }
  const binaryString = atob(clean);
  const len = binaryString.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  return bytes;
}

function isWavHeader(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x41 &&
    bytes[10] === 0x56 &&
    bytes[11] === 0x45
  );
}

function parseSampleRateFromMimeType(mimeType?: string): number {
  if (!mimeType) return 24000;
  const match = mimeType.match(/rate=(\d+)/i);
  if (!match) return 24000;
  const rate = Number(match[1]);
  return Number.isFinite(rate) && rate >= 8000 && rate <= 96000 ? rate : 24000;
}

function pcm16ToWavBlob(
  pcmBytes: Uint8Array,
  sampleRate = 24000,
  numChannels = 1,
  bitsPerSample = 16,
): Blob {
  const dataSize = pcmBytes.byteLength;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeString = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i += 1) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;

  writeString(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeString(36, 'data');
  view.setUint32(40, dataSize, true);

  new Uint8Array(buffer, 44).set(pcmBytes);
  return new Blob([buffer], {type: 'audio/wav'});
}

export function base64AudioToWavBlob(base64Data: string, mimeType?: string): Blob {
  const startedAt = performance.now();
  const bytes = base64ToUint8Array(base64Data);
  if (bytes.byteLength === 0) {
    throw new Error('返回了空音频数据');
  }

  const blobPart = bytes as unknown as BlobPart;
  let blob: Blob;

  if (isWavHeader(bytes)) {
    blob = new Blob([blobPart], {type: 'audio/wav'});
  } else {
    const lowerMime = (mimeType ?? '').toLowerCase();
    if (lowerMime.includes('mpeg') || lowerMime.includes('mp3')) {
      blob = new Blob([blobPart], {type: 'audio/mpeg'});
    } else if (lowerMime.includes('ogg')) {
      blob = new Blob([blobPart], {type: 'audio/ogg'});
    } else {
      const sampleRate = parseSampleRateFromMimeType(mimeType);
      blob = pcm16ToWavBlob(bytes, sampleRate, 1, 16);
    }
  }

  recordBase64Decode(performance.now() - startedAt);
  return blob;
}

/**
 * Resolves a user-entered backend URL into its synthesis POST target.
 * Accepts bare root URLs (`https://xxx.trycloudflare.com` or `https://xxx.workers.dev`)
 * as well as full paths (`/tts`, `/api/tts`, `/v1/audio/speech`).
 */
export function resolveBackendTtsUrl(rawEndpoint: string): string {
  const trimmed = rawEndpoint.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (!parsed.pathname || parsed.pathname === '/') {
      parsed.pathname = '/tts';
      return parsed.toString();
    }
    return parsed.toString();
  } catch {
    return trimmed;
  }
}

export function resolveBackendHealthUrl(rawEndpoint: string): string {
  const trimmed = rawEndpoint.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    parsed.pathname = '/health';
    parsed.search = '';
    return parsed.toString();
  } catch {
    return `${trimmed}/health`;
  }
}

function createTimedSignal(
  callerSignal: AbortSignal | undefined,
  timeoutMs: number,
): {signal: AbortSignal; cleanup: () => void; didTimeout: () => boolean} {
  const controller = new AbortController();
  let timedOut = false;

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const onCallerAbort = () => {
    clearTimeout(timer);
    controller.abort();
  };

  if (callerSignal) {
    if (callerSignal.aborted) {
      clearTimeout(timer);
      controller.abort();
    } else {
      callerSignal.addEventListener('abort', onCallerAbort, {once: true});
    }
  }

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      callerSignal?.removeEventListener('abort', onCallerAbort);
    },
  };
}

/**
 * Synthesizes speech via any configured backend node:
 * - Windows PC 1-click backend (`pc1` / `pc2`)
 * - 24h zero-key Cloudflare Worker / Vercel backend (`cloud`)
 * - Direct OpenAI-compatible local server (Kokoro-FastAPI)
 */
export async function synthesizeViaBackendNode(params: {
  node: BackendNodeConfig;
  text: string;
  voiceId: string;
  pitchOffset: number;
  scriptMode: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<Blob> {
  if (params.signal?.aborted) {
    throw createAbortError();
  }

  const targetUrl = resolveBackendTtsUrl(params.node.endpointUrl);
  if (!targetUrl) {
    throw new Error(`${params.node.name} 尚未填写地址`);
  }

  // Detect iOS Safari HTTPS -> HTTP mixed-content pitfall early with actionable hint
  if (
    typeof window !== 'undefined' &&
    window.location.protocol === 'https:' &&
    targetUrl.startsWith('http://') &&
    !/^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(targetUrl)
  ) {
    throw new Error(
      `${params.node.name} 使用了 http:// 局域网地址，会被 Safari 拦截；请使用电脑一键脚本生成的 https:// 地址扫码绑定`,
    );
  }

  const voice = getVoiceById(params.voiceId);
  let cleanText = params.text.trim();
  if (params.scriptMode) {
    const parsed = parseScreenplayParagraph(cleanText);
    if (parsed.hasCues) {
      cleanText = parsed.spokenText
        .replace(/<(breath|laugh|gasp)>/gi, '，')
        .replace(/\s{2,}/g, ' ')
        .trim();
    }
  }

  if (!cleanText) {
    throw new Error('当前段落没有可朗读的正文');
  }

  const engineChoice =
    params.node.preferredEngine !== 'auto'
      ? params.node.preferredEngine
      : 'auto';

  const isOpenAiSpeechPath = /\/v1\/audio\/speech$/i.test(targetUrl);
  const payload = isOpenAiSpeechPath
    ? {
        model: 'kokoro',
        input: cleanText,
        voice: voice.kokoroVoice,
        response_format: 'mp3',
      }
    : {
        text: cleanText,
        input: cleanText,
        voice: voice.edgeVoice,
        kokoroVoice: voice.kokoroVoice,
        voiceProfileId: voice.id,
        pitchOffset: params.pitchOffset,
        engine: engineChoice,
        response_format: 'mp3',
      };

  const timeoutMs = params.timeoutMs ?? (params.node.id === 'cloud' ? 9000 : 6000);
  const startedAt = performance.now();

  const executeOnce = async (): Promise<Blob> => {
    const timed = createTimedSignal(params.signal, timeoutMs);
    try {
      const res = await fetch(targetUrl, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify(payload),
        signal: timed.signal,
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(
          `${params.node.name} 返回错误 (${res.status})：${errText.slice(0, 90) || '请检查后端是否在线'}`,
        );
      }

      const rawBlob = await res.blob();
      if (params.signal?.aborted) {
        throw createAbortError();
      }
      if (!rawBlob.size) {
        throw new Error(`${params.node.name} 返回了空音频`);
      }

      recordTtsNetworkRequest(performance.now() - startedAt);

      if (!rawBlob.type || rawBlob.type === 'application/octet-stream') {
        return new Blob([rawBlob], {type: 'audio/mpeg'});
      }
      return rawBlob;
    } catch (err) {
      if (params.signal?.aborted) {
        throw createAbortError();
      }
      if (timed.didTimeout()) {
        throw new Error(`${params.node.name} 连接超时`);
      }
      if (isAbortError(err)) {
        throw createAbortError();
      }
      throw err;
    } finally {
      timed.cleanup();
    }
  };

  try {
    return await executeOnce();
  } catch (err) {
    if (params.signal?.aborted || isAbortError(err)) {
      throw createAbortError();
    }
    const rawMsg = err instanceof Error ? err.message : String(err);
    const isNetworkFetchError = /load failed|failed to fetch|networkerror|network request failed/i.test(
      rawMsg,
    );

    if (isNetworkFetchError) {
      // Fresh trycloudflare.com subdomains can take a few seconds to propagate DNS; retry once
      await new Promise((r) => setTimeout(r, 800));
      if (params.signal?.aborted) {
        throw createAbortError();
      }
      try {
        return await executeOnce();
      } catch (retryErr) {
        if (params.signal?.aborted || isAbortError(retryErr)) {
          throw createAbortError();
        }
        const inWeChat =
          typeof navigator !== 'undefined' && /MicroMessenger/i.test(navigator.userAgent);
        if (inWeChat) {
          throw new Error(
            `${params.node.name} 无法连接：检测到你在微信内打开，请点右上角「···」选「在默认浏览器(Safari)中打开」再试！`,
          );
        }
        throw new Error(
          `${params.node.name} 网络无法直连（常见原因：① 刚开启的免费隧道需等 15 秒生效后点重试；② 手机当前网络拦截了 trycloudflare.com，建议切换 5G/Wi-Fi 或改用 24h 云端节点）`,
        );
      }
    }

    throw err instanceof Error ? err : new Error(`${params.node.name} 连接失败`);
  }
}

export interface NodeHealthResult {
  ok: boolean;
  latencyMs: number;
  engineLabel: string;
  message: string;
}

export async function probeBackendNodeHealth(rawEndpoint: string): Promise<NodeHealthResult> {
  const healthUrl = resolveBackendHealthUrl(rawEndpoint);
  if (!healthUrl) {
    return {ok: false, latencyMs: 0, engineLabel: '', message: '尚未填写节点地址'};
  }

  const timed = createTimedSignal(undefined, 4000);
  const t0 = performance.now();
  try {
    const res = await fetch(healthUrl, {
      method: 'GET',
      signal: timed.signal,
    });
    const latencyMs = Math.max(1, Math.round(performance.now() - t0));
    if (!res.ok) {
      return {
        ok: false,
        latencyMs,
        engineLabel: '',
        message: `HTTP ${res.status}`,
      };
    }
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      engine?: string;
      gpuReady?: boolean;
      name?: string;
    };
    const gpuTag = data.gpuReady ? ' · 显卡模型已就绪' : '';
    const engineLabel = (data.engine || 'edge-v2') + gpuTag;
    return {
      ok: data.ok !== false,
      latencyMs,
      engineLabel,
      message: `在线 · ${latencyMs}ms`,
    };
  } catch {
    return {
      ok: false,
      latencyMs: Math.round(performance.now() - t0),
      engineLabel: '',
      message: timed.didTimeout() ? '连接超时（电脑未开机或隧道已关）' : '无法连接（请检查 https 地址）',
    };
  } finally {
    timed.cleanup();
  }
}

// ============================================================================
// Optional Local-Only Gemini Direct TTS (Key stays 100% in browser localStorage)
// ============================================================================

const MODEL_RESOLUTION_TTL_MS = 10 * 60 * 1000;
const resolvedModelCache = new Map<string, {model: GeminiTtsModel; expiresAt: number}>();

export function resetGeminiModelResolutionCache(): void {
  resolvedModelCache.clear();
}

function isGemini38Model(model: GeminiTtsModel): boolean {
  return model === 'gemini-3.8-flash-tts' || model === 'gemini-3.8-flash-lite-tts';
}

function getModelFallbackChain(primary: GeminiTtsModel): GeminiTtsModel[] {
  if (primary === 'gemini-3.8-flash-lite-tts') {
    return ['gemini-3.8-flash-tts', 'gemini-2.5-flash-preview-tts'];
  }
  if (primary === 'gemini-3.8-flash-tts') {
    return ['gemini-3.8-flash-lite-tts', 'gemini-2.5-flash-preview-tts'];
  }
  return ['gemini-3.8-flash-lite-tts'];
}

function buildPitchDescriptor(pitchOffset: number): string {
  if (pitchOffset <= -3) return 'slightly deeper, richer warm lower register';
  if (pitchOffset < 0) return 'slightly warmer and softer lower tone';
  if (pitchOffset >= 3) return 'slightly brighter, clearer light register';
  if (pitchOffset > 0) return 'slightly lighter and gentler tone';
  return '';
}

async function requestGeminiModel(params: {
  apiKey: string;
  model: GeminiTtsModel;
  prebuiltVoice: string;
  spokenText: string;
  style: string;
  signal?: AbortSignal;
}): Promise<Blob> {
  if (params.signal?.aborted) {
    throw createAbortError();
  }

  const url = `${GEMINI_API_BASE}/${encodeURIComponent(params.model)}:generateContent?key=${encodeURIComponent(params.apiKey)}`;
  let partPayload: Record<string, unknown>;

  if (isGemini38Model(params.model)) {
    partPayload = {
      text: params.spokenText,
      speech_metadata: {
        style: params.style,
      },
    };
  } else {
    const cleanText = params.spokenText
      .replace(/<(breath|laugh|gasp)>/gi, '……')
      .replace(/\s{2,}/g, ' ')
      .trim();
    partPayload = {
      text: `请严格按照以下风格自然朗读冒号后的正文，不要念出风格说明本身：\n[风格：${params.style}]\n\n${cleanText}`,
    };
  }

  const body = {
    contents: [{role: 'user', parts: [partPayload]}],
    generationConfig: {
      responseModalities: ['AUDIO'],
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: {
            voiceName: params.prebuiltVoice,
          },
        },
      },
    },
  };

  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(body),
      signal: params.signal,
    });
  } catch (err) {
    if (params.signal?.aborted || isAbortError(err)) {
      throw createAbortError();
    }
    throw new Error('无法直连 Google Gemini 接口，请检查网络或切换至云端/电脑后端');
  }

  const data = (await res.json().catch(() => null)) as {
    candidates?: Array<{
      content?: {parts?: Array<{inlineData?: {data?: string; mimeType?: string}}>};
    }>;
    error?: {message?: string};
  } | null;

  if (!res.ok) {
    const apiMsg = data?.error?.message ?? `HTTP ${res.status}`;
    const err = new Error(apiMsg) as Error & {httpStatus?: number};
    err.httpStatus = res.status;
    throw err;
  }

  const parts = data?.candidates?.[0]?.content?.parts ?? [];
  const audioPart = parts.find((p) => p.inlineData?.data);
  if (!audioPart?.inlineData?.data) {
    throw new Error('Gemini 未返回音频数据');
  }

  return base64AudioToWavBlob(audioPart.inlineData.data, audioPart.inlineData.mimeType);
}

export async function synthesizeGeminiDirect(params: {
  text: string;
  voiceId: string;
  pitchOffset: number;
  scriptMode: boolean;
  geminiDirect: GeminiDirectConfig;
  signal?: AbortSignal;
}): Promise<Blob> {
  if (params.signal?.aborted) {
    throw createAbortError();
  }

  const apiKey = params.geminiDirect.apiKey.trim();
  if (!apiKey) {
    throw new MissingEngineConfigError();
  }

  const voice = getVoiceById(params.voiceId);
  let finalText = params.text.trim();
  const baseStyle =
    params.geminiDirect.stylePrompt.trim() || voice.stylePrompt || DEFAULT_GEMINI_STYLE_PROMPT;
  const styleParts: string[] = [baseStyle];

  const pitchHint = buildPitchDescriptor(params.pitchOffset);
  if (pitchHint) styleParts.push(pitchHint);

  if (params.scriptMode) {
    const parsed = parseScreenplayParagraph(finalText);
    if (parsed.hasCues) {
      finalText = parsed.spokenText;
      if (parsed.styleDirectives.length > 0) {
        styleParts.push(`Performance cues: ${parsed.styleDirectives.join('; ')}.`);
      }
      styleParts.push('Never read stage directions aloud.');
    }
  }

  if (!finalText) {
    throw new Error('当前段落没有可朗读的台词正文');
  }

  const style = styleParts.join('；');
  const configuredPrimary = params.geminiDirect.model;
  const resolutionKey = `${apiKey.slice(0, 12)}:${configuredPrimary}`;
  const cachedResolution = resolvedModelCache.get(resolutionKey);
  const primaryModel =
    cachedResolution && cachedResolution.expiresAt > Date.now()
      ? cachedResolution.model
      : configuredPrimary;
  const fallbackChain = getModelFallbackChain(primaryModel);
  const t0 = performance.now();

  try {
    const blob = await requestGeminiModel({
      apiKey,
      model: primaryModel,
      prebuiltVoice: voice.geminiVoice,
      spokenText: finalText,
      style,
      signal: params.signal,
    });
    recordTtsNetworkRequest(performance.now() - t0);
    return blob;
  } catch (err) {
    if (params.signal?.aborted || isAbortError(err)) {
      throw createAbortError();
    }

    let lastErr: unknown = err;
    const status = (err as {httpStatus?: number})?.httpStatus;
    const rawMsg = err instanceof Error ? err.message : String(err);

    // On 404 or 429 on primary model, try fallback model (e.g. 3.8-flash -> 3.8-flash-lite has separate quota!)
    if (status === 404 || status === 400 || status === 429) {
      for (const fallbackModel of fallbackChain) {
        try {
          const blob = await requestGeminiModel({
            apiKey,
            model: fallbackModel,
            prebuiltVoice: voice.geminiVoice,
            spokenText: finalText,
            style,
            signal: params.signal,
          });
          if (status === 404 || status === 429) {
            resolvedModelCache.set(resolutionKey, {
              model: fallbackModel,
              expiresAt: Date.now() + MODEL_RESOLUTION_TTL_MS,
            });
          }
          recordTtsNetworkRequest(performance.now() - t0);
          return blob;
        } catch (fbErr) {
          if (params.signal?.aborted || isAbortError(fbErr)) {
            throw createAbortError();
          }
          lastErr = fbErr;
        }
      }
    }

    const finalStatus = (lastErr as {httpStatus?: number})?.httpStatus ?? status;
    const finalMsg = lastErr instanceof Error ? lastErr.message : rawMsg;

    if (finalStatus === 429 || /quota|rate limit|resource_exhausted/i.test(finalMsg)) {
      recordApi429();
      throw new RateLimitError();
    }
    if (finalStatus === 401 || finalStatus === 403 || /api key|permission|invalid/i.test(finalMsg)) {
      throw new Error('本地 Gemini API Key 无效或无权限，请在设置中核对');
    }
    throw new Error(`Gemini 合成失败：${finalMsg}`);
  }
}
