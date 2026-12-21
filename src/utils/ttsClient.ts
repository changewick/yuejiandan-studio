import {
  BUILTIN_FEMALE_VOICE_IDS,
  DEFAULT_GEMINI_STYLE_PROMPT,
} from '../data/voices';
import type {
  CustomLocalTtsConfig,
  ExtendedVoiceItem,
  GeminiDirectConfig,
  GeminiTtsModel,
} from '../types/reader';
import {buildValidatedAudioBlob} from './audioFormat';
import {
  recordApi429,
  recordBase64Decode,
  recordTtsNetworkRequest,
} from './perfMonitor';
import {parseScreenplayParagraph} from './scriptParser';

const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
const GEMINI_VOICES_URL = 'https://generativelanguage.googleapis.com/v1beta/voices';

export class MissingEngineConfigError extends Error {
  constructor(mode: 'gemini' | 'gptsovits' = 'gemini') {
    super(
      mode === 'gptsovits'
        ? '尚未填写双电脑后端 / GPT-SoVITS 地址：请点右上角「设置 → 语音引擎」填入 Tailscale 网址，或切回「Gemini 极速免费模型」。'
        : '请先点右上角「设置 → 语音引擎」，填入你的免费 Gemini API Key（AIza... 仅保存在本机浏览器）。',
    );
    this.name = 'MissingEngineConfigError';
  }
}

export class RateLimitError extends Error {
  retryAfterMs: number;
  constructor(
    retryAfterMs = 12_000,
    message = 'Gemini 免费层请求频率触顶，正在自动缓冲续读…',
  ) {
    super(message);
    this.name = 'RateLimitError';
    this.retryAfterMs = retryAfterMs;
  }
}

export class ContentBlockedError extends Error {
  blockReason: string;
  provider: string;
  constructor(blockReason: string, provider = 'Gemini') {
    super(
      `第三方语音服务（${provider}）拒绝合成该段原文（原因：${blockReason}）。系统未删改任何原文；建议在「设置 → 语音引擎」切换至本地自托管模型（电脑后端 GPT-SoVITS）原样朗读。`,
    );
    this.name = 'ContentBlockedError';
    this.blockReason = blockReason;
    this.provider = provider;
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

export function base64AudioToWavBlob(base64Data: string, mimeType?: string): Blob {
  const startedAt = performance.now();
  const bytes = base64ToUint8Array(base64Data);
  if (bytes.byteLength === 0) {
    throw new Error('Gemini 返回了空音频数据，请重试');
  }
  const blob = buildValidatedAudioBlob(bytes, mimeType);
  recordBase64Decode(performance.now() - startedAt);
  return blob;
}

// ============================================================================
// Extended Voice Library (GET https://generativelanguage.googleapis.com/v1beta/voices)
// ============================================================================

interface RawGeminiVoice {
  id?: string;
  name?: string;
  display_name?: string;
  displayName?: string;
  type?: string;
  voice_type?: string;
  voiceType?: string;
  gender?: string;
  language_code?: string;
  languageCode?: string;
  language_codes?: string[];
  languageCodes?: string[];
  region_code?: string;
  regionCode?: string;
  accent?: string;
  persona?: string;
  pitch?: string;
  context?: string;
  description?: string;
}

interface GeminiListVoicesResponse {
  voices?: RawGeminiVoice[];
  next_page_token?: string;
  nextPageToken?: string;
  error?: {
    code?: number;
    message?: string;
  };
}

function normalizeGeminiVoice(raw: RawGeminiVoice): ExtendedVoiceItem | null {
  const nameTail = raw.name ? raw.name.replace(/^voices\//, '') : '';
  const id = (raw.id || nameTail || raw.display_name || raw.displayName || '').trim();
  if (!id) return null;

  const displayName = (raw.display_name || raw.displayName || id).trim();
  const codeCandidates = [
    raw.language_code,
    raw.languageCode,
    ...(raw.language_codes ?? []),
    ...(raw.languageCodes ?? []),
  ]
    .map((c) => (typeof c === 'string' ? c.trim() : ''))
    .filter(Boolean);

  const preferredZhCode = codeCandidates.find(
    (c) => /^(zh|cmn)/i.test(c) && !/^(yue|zh-hk)/i.test(c),
  );
  const languageCode = preferredZhCode || codeCandidates[0] || '';

  return {
    id,
    displayName,
    gender: (raw.gender || '').trim().toLowerCase(),
    languageCode,
    regionCode: (raw.region_code || raw.regionCode || '').trim(),
    accent: (raw.accent || '').trim(),
    persona: (raw.persona || '').trim(),
    pitch: (raw.pitch || '').trim().toLowerCase(),
    context: (raw.context || '').trim(),
    description: (raw.description || '').trim(),
    voiceType: (raw.type || raw.voice_type || raw.voiceType || 'prebuilt').trim().toLowerCase(),
  };
}

export function isChineseMandarinVoice(voice: ExtendedVoiceItem): boolean {
  const lang = voice.languageCode.toLowerCase();
  const region = voice.regionCode.toUpperCase();
  const textBlob = `${voice.displayName} ${voice.accent} ${voice.description} ${voice.id}`.toLowerCase();

  if (
    lang.startsWith('yue') ||
    lang === 'zh-hk' ||
    /cantonese|粤语|廣東話|广东话/.test(textBlob)
  ) {
    return false;
  }

  return (
    lang.startsWith('zh') ||
    lang.startsWith('cmn') ||
    region === 'CN' ||
    region === 'TW' ||
    region === 'SG' ||
    /mandarin|chinese|普通话|中文|国语|华语|putonghua/.test(textBlob)
  );
}

export function isFemaleOrNeutralVoice(voice: ExtendedVoiceItem): boolean {
  if (voice.gender === 'male' || voice.gender === 'm') return false;
  if (voice.gender === 'female' || voice.gender === 'f') return true;
  if (BUILTIN_FEMALE_VOICE_IDS.has(voice.id)) return true;
  return true;
}

async function fetchVoicesPages(
  apiKey: string,
  extraParams: Record<string, string>,
  maxPages = 4,
): Promise<ExtendedVoiceItem[]> {
  const collected: ExtendedVoiceItem[] = [];
  let pageToken = '';

  for (let page = 0; page < maxPages; page += 1) {
    const url = new URL(GEMINI_VOICES_URL);
    url.searchParams.set('key', apiKey);
    url.searchParams.set('page_size', '200');
    for (const [k, v] of Object.entries(extraParams)) {
      if (v) url.searchParams.set(k, v);
    }
    if (pageToken) {
      url.searchParams.set('page_token', pageToken);
    }

    let res: Response;
    try {
      res = await fetch(url.toString(), {method: 'GET'});
    } catch {
      throw new Error('无法连接 Google Voices 接口，请检查当前网络后重试。');
    }

    const data = (await res.json().catch(() => null)) as GeminiListVoicesResponse | null;
    if (!res.ok) {
      const apiMsg = data?.error?.message ?? `HTTP ${res.status}`;
      const err = new Error(apiMsg) as Error & {httpStatus?: number};
      err.httpStatus = res.status;
      throw err;
    }

    for (const raw of data?.voices ?? []) {
      const item = normalizeGeminiVoice(raw);
      if (item) collected.push(item);
    }

    const next = (data?.next_page_token || data?.nextPageToken || '').trim();
    if (!next) break;
    pageToken = next;
  }

  return collected;
}

export async function fetchGeminiVoiceLibrary(apiKeyInput: string): Promise<ExtendedVoiceItem[]> {
  const apiKey = apiKeyInput.trim();
  if (!apiKey) {
    throw new Error('请先填入你的 Gemini API Key（AIza...），再加载官方语音库。');
  }

  const byId = new Map<string, ExtendedVoiceItem>();
  const addItems = (items: ExtendedVoiceItem[]) => {
    for (const item of items) {
      if (isFemaleOrNeutralVoice(item)) {
        const existing = byId.get(item.id);
        byId.set(item.id, existing ? {...existing, ...item} : item);
      }
    }
  };

  try {
    const results = await Promise.allSettled([
      fetchVoicesPages(apiKey, {gender: 'female', language_code: 'zh-CN'}, 2),
      fetchVoicesPages(apiKey, {gender: 'female', language_code: 'cmn-CN'}, 2),
      fetchVoicesPages(apiKey, {type: 'prebuilt', gender: 'female'}, 3),
    ]);

    let anySuccess = false;
    let firstFatalError: (Error & {httpStatus?: number}) | null = null;

    for (const result of results) {
      if (result.status === 'fulfilled') {
        anySuccess = true;
        addItems(result.value);
      } else {
        const err = result.reason as Error & {httpStatus?: number};
        if (err?.httpStatus === 401 || err?.httpStatus === 403) {
          firstFatalError = err;
        }
      }
    }

    if (firstFatalError && !anySuccess) {
      throw firstFatalError;
    }

    if (byId.size === 0) {
      const unfiltered = await fetchVoicesPages(apiKey, {}, 3);
      addItems(unfiltered);
    }
  } catch (err) {
    const status = (err as {httpStatus?: number})?.httpStatus;
    const rawMsg = err instanceof Error ? err.message : String(err);
    if (status === 401 || status === 403 || /api key|permission|invalid/i.test(rawMsg)) {
      throw new Error('Gemini API Key 无效或无权限，请核对密钥（需以 AIza 开头）后重试。');
    }
    throw new Error(`加载官方语音库失败：${rawMsg}`);
  }

  return Array.from(byId.values()).sort((a, b) => {
    const aZh = isChineseMandarinVoice(a) ? 0 : 1;
    const bZh = isChineseMandarinVoice(b) ? 0 : 1;
    if (aZh !== bZh) return aZh - bZh;
    return a.displayName.localeCompare(b.displayName, 'zh-CN');
  });
}

// ============================================================================
// Mode 1: Fastest Free Gemini Direct TTS (with Multi-Model Quota Rotation)
// ============================================================================

const MODEL_404_TTL_MS = 10 * 60 * 1000;
const MODEL_429_ROTATION_TTL_MS = 65 * 1000;
const resolvedModelCache = new Map<string, {model: GeminiTtsModel; expiresAt: number}>();

export function resetGeminiModelResolutionCache(): void {
  resolvedModelCache.clear();
}

function isGemini38Model(model: GeminiTtsModel): boolean {
  return model === 'gemini-3.8-flash-lite-tts' || model === 'gemini-3.8-flash-tts';
}

/**
 * Fallback chain prioritizes fast, high-quota free models:
 * - If primary is 3.8-flash-lite-tts -> tries 2.5-flash-preview-tts (separate RPM bucket!) -> 3.8-flash-tts
 * - If primary is 3.8-flash-tts -> tries 3.8-flash-lite-tts -> 2.5-flash-preview-tts
 * - If primary is 2.5-flash-preview-tts -> tries 3.8-flash-lite-tts -> 3.8-flash-tts
 */
function getModelFallbackChain(primary: GeminiTtsModel): GeminiTtsModel[] {
  if (primary === 'gemini-3.8-flash-lite-tts') {
    return ['gemini-2.5-flash-preview-tts', 'gemini-3.8-flash-tts'];
  }
  if (primary === 'gemini-3.8-flash-tts') {
    return ['gemini-3.8-flash-lite-tts', 'gemini-2.5-flash-preview-tts'];
  }
  return ['gemini-3.8-flash-lite-tts', 'gemini-3.8-flash-tts'];
}

function buildPitchDescriptor(pitchOffset: number): string {
  if (pitchOffset <= -3) return 'slightly deeper, richer warm lower register';
  if (pitchOffset < 0) return 'slightly warmer and softer lower tone';
  if (pitchOffset >= 3) return 'slightly brighter, clearer light register';
  if (pitchOffset > 0) return 'slightly lighter and gentler tone';
  return '';
}

function buildVoiceConfig(voiceNameOrId: string, useDirectVoiceField = false) {
  if (
    useDirectVoiceField ||
    voiceNameOrId.startsWith('voice_') ||
    voiceNameOrId.startsWith('voicekey_')
  ) {
    return {voice: voiceNameOrId};
  }
  return {
    prebuiltVoiceConfig: {
      voiceName: voiceNameOrId,
    },
  };
}

function parseRetryAfterMs(message: string, headerVal: string | null): number {
  if (headerVal) {
    const sec = Number(headerVal);
    if (Number.isFinite(sec) && sec > 0) {
      return Math.min(45_000, Math.max(4_000, Math.ceil(sec * 1000)));
    }
  }
  const match = message.match(/retry in\s+([\d.]+)\s*s/i);
  if (match) {
    const sec = Number(match[1]);
    if (Number.isFinite(sec) && sec > 0) {
      return Math.min(45_000, Math.max(4_000, Math.ceil(sec * 1000) + 500));
    }
  }
  return 12_000;
}

const RELAXED_GEMINI_SAFETY_SETTINGS = [
  {category: 'HARM_CATEGORY_HARASSMENT', threshold: 'BLOCK_NONE'},
  {category: 'HARM_CATEGORY_HATE_SPEECH', threshold: 'BLOCK_NONE'},
  {category: 'HARM_CATEGORY_SEXUALLY_EXPLICIT', threshold: 'BLOCK_NONE'},
  {category: 'HARM_CATEGORY_DANGEROUS_CONTENT', threshold: 'BLOCK_NONE'},
];

const GEMINI_BLOCK_FINISH_REASONS = new Set([
  'SAFETY',
  'PROHIBITED_CONTENT',
  'BLOCKLIST',
  'RECITATION',
  'SPII',
  'IMAGE_SAFETY',
]);

const GEMINI_REQUEST_TIMEOUT_MS = 22_000;

function createCombinedTimedSignal(
  callerSignal: AbortSignal | undefined,
  timeoutMs: number,
): {signal: AbortSignal; didTimeout: () => boolean; cleanup: () => void} {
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

async function requestGeminiModel(params: {
  apiKey: string;
  model: GeminiTtsModel;
  prebuiltVoice: string;
  spokenText: string;
  style: string;
  useDirectVoiceField?: boolean;
  timeoutMs?: number;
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
    safetySettings: RELAXED_GEMINI_SAFETY_SETTINGS,
    generationConfig: {
      responseModalities: ['AUDIO'],
      speechConfig: {
        voiceConfig: buildVoiceConfig(params.prebuiltVoice, params.useDirectVoiceField),
      },
    },
  };

  const timed = createCombinedTimedSignal(
    params.signal,
    params.timeoutMs ?? GEMINI_REQUEST_TIMEOUT_MS,
  );
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(body),
      signal: timed.signal,
    });
  } catch (err) {
    timed.cleanup();
    if (params.signal?.aborted) {
      throw createAbortError();
    }
    if (timed.didTimeout()) {
      throw new Error('连接 Google Gemini 语音服务超时，请检查手机当前网络后重试。');
    }
    if (isAbortError(err)) {
      throw createAbortError();
    }
    throw new Error('无法连接 Google Gemini 接口，请检查手机当前网络后重试。');
  }
  timed.cleanup();

  const data = (await res.json().catch(() => null)) as {
    promptFeedback?: {
      blockReason?: string;
      blockReasonMessage?: string;
    };
    candidates?: Array<{
      finishReason?: string;
      finishMessage?: string;
      content?: {parts?: Array<{inlineData?: {data?: string; mimeType?: string}}>};
    }>;
    error?: {message?: string};
  } | null;

  if (!res.ok) {
    const apiMsg = data?.error?.message ?? `HTTP ${res.status}`;
    const err = new Error(apiMsg) as Error & {httpStatus?: number; retryAfterMs?: number};
    err.httpStatus = res.status;
    if (res.status === 429) {
      err.retryAfterMs = parseRetryAfterMs(apiMsg, res.headers.get('retry-after'));
    }
    throw err;
  }

  const promptBlock = data?.promptFeedback?.blockReason;
  const finishReason = data?.candidates?.[0]?.finishReason;
  const parts = data?.candidates?.[0]?.content?.parts ?? [];
  const audioPart = parts.find((p) => p.inlineData?.data);
  if (!audioPart?.inlineData?.data) {
    if (promptBlock) {
      const detail = data?.promptFeedback?.blockReasonMessage
        ? `${promptBlock}: ${data.promptFeedback.blockReasonMessage}`
        : promptBlock;
      console.warn('[清韵TTS] 第三方内容审核拒绝 (promptFeedback):', detail);
      throw new ContentBlockedError(detail, 'Gemini');
    }
    if (finishReason && GEMINI_BLOCK_FINISH_REASONS.has(finishReason.toUpperCase())) {
      const detail = data?.candidates?.[0]?.finishMessage
        ? `${finishReason}: ${data.candidates[0].finishMessage}`
        : finishReason;
      console.warn('[清韵TTS] 第三方内容审核拒绝 (finishReason):', detail);
      throw new ContentBlockedError(detail, 'Gemini');
    }
    throw new Error(
      finishReason && finishReason !== 'STOP'
        ? `Gemini 未返回音频数据（finishReason: ${finishReason}）`
        : 'Gemini 未返回音频数据，请点击重试',
    );
  }

  return base64AudioToWavBlob(audioPart.inlineData.data, audioPart.inlineData.mimeType);
}

export async function synthesizeGeminiDirect(params: {
  text: string;
  pitchOffset: number;
  scriptMode: boolean;
  geminiDirect: GeminiDirectConfig;
  contextualStyle?: string;
  overrideVoiceId?: string;
  signal?: AbortSignal;
}): Promise<Blob> {
  if (params.signal?.aborted) {
    throw createAbortError();
  }

  const apiKey = params.geminiDirect.apiKey.trim();
  if (!apiKey) {
    throw new MissingEngineConfigError('gemini');
  }

  const voiceIdToUse = (params.overrideVoiceId || params.geminiDirect.prebuiltVoice || 'Leda').trim();
  let finalText = params.text.trim();
  const baseStyle = params.geminiDirect.stylePrompt.trim() || DEFAULT_GEMINI_STYLE_PROMPT;
  const styleParts: string[] = [baseStyle];

  if (params.contextualStyle && params.contextualStyle.trim()) {
    styleParts.push(params.contextualStyle.trim());
  }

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
      prebuiltVoice: voiceIdToUse,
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
    if (err instanceof ContentBlockedError) {
      throw err;
    }

    let lastErr: unknown = err;
    const status = (err as {httpStatus?: number})?.httpStatus;
    const rawMsg = err instanceof Error ? err.message : String(err);

    // Retry custom Extended Voice Library ID with direct `voice` field if prebuiltVoiceConfig rejected it
    if (status === 400 && !BUILTIN_FEMALE_VOICE_IDS.has(voiceIdToUse)) {
      try {
        const blob = await requestGeminiModel({
          apiKey,
          model: primaryModel,
          prebuiltVoice: voiceIdToUse,
          spokenText: finalText,
          style,
          useDirectVoiceField: true,
          signal: params.signal,
        });
        recordTtsNetworkRequest(performance.now() - t0);
        return blob;
      } catch (retryErr) {
        if (params.signal?.aborted || isAbortError(retryErr)) {
          throw createAbortError();
        }
        if (retryErr instanceof ContentBlockedError) {
          throw retryErr;
        }
        lastErr = retryErr;
      }
    }

    // Rotate across alternate free Gemini TTS models on 404, 400, OR 429 (separate per-model quota buckets!)
    const canFallbackVoice = BUILTIN_FEMALE_VOICE_IDS.has(voiceIdToUse);
    if (status === 404 || status === 400 || (status === 429 && canFallbackVoice)) {
      for (const fallbackModel of fallbackChain) {
        try {
          const blob = await requestGeminiModel({
            apiKey,
            model: fallbackModel,
            prebuiltVoice: voiceIdToUse,
            spokenText: finalText,
            style,
            signal: params.signal,
          });
          resolvedModelCache.set(resolutionKey, {
            model: fallbackModel,
            expiresAt:
              Date.now() + (status === 429 ? MODEL_429_ROTATION_TTL_MS : MODEL_404_TTL_MS),
          });
          recordTtsNetworkRequest(performance.now() - t0);
          return blob;
        } catch (fbErr) {
          if (params.signal?.aborted || isAbortError(fbErr)) {
            throw createAbortError();
          }
          if (fbErr instanceof ContentBlockedError) {
            throw fbErr;
          }
          lastErr = fbErr;
        }
      }
    }

    if (lastErr instanceof ContentBlockedError) {
      throw lastErr;
    }

    const finalStatus = (lastErr as {httpStatus?: number})?.httpStatus ?? status;
    const finalMsg = lastErr instanceof Error ? lastErr.message : rawMsg;
    const retryAfterMs = (lastErr as {retryAfterMs?: number})?.retryAfterMs ?? 12_000;

    if (finalStatus === 429 || /quota|rate limit|resource_exhausted/i.test(finalMsg)) {
      recordApi429();
      throw new RateLimitError(retryAfterMs);
    }
    if (finalStatus === 401 || finalStatus === 403 || /api key|permission|invalid/i.test(finalMsg)) {
      throw new Error('Gemini API Key 无效或无权限，请在「设置 → 语音引擎」核对 Key（需以 AIza 开头）。');
    }
    throw new Error(`Gemini TTS 合成失败：${finalMsg}`);
  }
}

// ============================================================================
// Mode 2: Custom Local GPT-SoVITS TTS Interface
// ============================================================================

export function resolveGptSovitsUrl(rawEndpoint: string): string {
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

const PC_COOLDOWN_MS = 45_000;
const pcCooldownUntil = new Map<'pc1' | 'pc2', number>();

export function resetPcFailoverCooldowns(slot?: 'pc1' | 'pc2'): void {
  if (slot) {
    pcCooldownUntil.delete(slot);
  } else {
    pcCooldownUntil.clear();
  }
}

export function isPcCoolingDown(slot: 'pc1' | 'pc2', now = Date.now()): boolean {
  const until = pcCooldownUntil.get(slot);
  if (!until) return false;
  if (now >= until) {
    pcCooldownUntil.delete(slot);
    return false;
  }
  return true;
}

export interface PcEndpointCandidate {
  slot: 'pc1' | 'pc2';
  label: string;
  url: string;
}

export function getOrderedPcEndpoints(config: CustomLocalTtsConfig): PcEndpointCandidate[] {
  const candidateMap: Record<'pc1' | 'pc2', PcEndpointCandidate> = {
    pc1: {slot: 'pc1', label: '电脑 1', url: (config.endpointUrl || '').trim()},
    pc2: {slot: 'pc2', label: '电脑 2', url: (config.secondaryEndpointUrl || '').trim()},
  };

  const slotOrder: Array<'pc1' | 'pc2'> =
    config.activePc === 'pc2' ? ['pc2', 'pc1'] : ['pc1', 'pc2'];

  const configured = slotOrder
    .map((slot) => candidateMap[slot])
    .filter((item) => item.url.length > 0);

  if (configured.length <= 1) {
    return configured;
  }

  const now = Date.now();
  const healthy: PcEndpointCandidate[] = [];
  const cooling: PcEndpointCandidate[] = [];
  for (const item of configured) {
    if (isPcCoolingDown(item.slot, now)) {
      cooling.push(item);
    } else {
      healthy.push(item);
    }
  }
  return [...healthy, ...cooling];
}

export function normalizeGptSovitsText(rawText: string, scriptMode: boolean): string {
  let cleanText = rawText.trim();
  if (scriptMode) {
    const parsed = parseScreenplayParagraph(cleanText);
    if (parsed.hasCues) {
      cleanText = parsed.spokenText
        .replace(/<(breath|laugh|gasp)>/gi, '')
        .replace(/\s{2,}/g, ' ')
        .trim();
    }
  }
  return cleanText;
}

export async function synthesizeGptSovits(params: {
  text: string;
  scriptMode: boolean;
  config: CustomLocalTtsConfig;
  geminiHints?: {
    voice?: string;
    model?: GeminiTtsModel;
    stylePrompt?: string;
    contextualStyle?: string;
  };
  priority?: 'playback' | 'prefetch';
  signal?: AbortSignal;
}): Promise<Blob> {
  if (params.signal?.aborted) {
    throw createAbortError();
  }

  const candidates = getOrderedPcEndpoints(params.config);
  if (candidates.length === 0) {
    throw new MissingEngineConfigError('gptsovits');
  }

  const cleanText = normalizeGptSovitsText(params.text, params.scriptMode);
  if (!cleanText) {
    throw new Error('当前段落没有可朗读的台词正文。');
  }

  const mergedStylePrompt = [
    params.geminiHints?.stylePrompt?.trim() || '',
    params.geminiHints?.contextualStyle?.trim() || '',
  ]
    .filter(Boolean)
    .join('；');

  const payload: Record<string, unknown> = {
    text: cleanText,
    text_lang: params.config.textLang || 'zh',
    ref_audio_path: params.config.refAudioPath.trim(),
    prompt_text: params.config.promptText.trim(),
    prompt_lang: params.config.promptLang || 'zh',
    media_type: 'wav',
    streaming_mode: false,
    ...(params.priority ? {priority: params.priority} : {}),
    ...(params.geminiHints
      ? {
          geminiVoice: params.geminiHints.voice,
          geminiModel: params.geminiHints.model,
          stylePrompt: mergedStylePrompt || params.geminiHints.stylePrompt,
        }
      : {}),
  };

  const failedLabels: string[] = [];
  let lastErrorMessage = '';

  for (let i = 0; i < candidates.length; i += 1) {
    if (params.signal?.aborted) {
      throw createAbortError();
    }

    const candidate = candidates[i];
    const hasBackup = i + 1 < candidates.length;
    const targetUrl = resolveGptSovitsUrl(candidate.url);

    if (
      typeof window !== 'undefined' &&
      window.location.protocol === 'https:' &&
      targetUrl.startsWith('http://') &&
      !/^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(targetUrl)
    ) {
      failedLabels.push(candidate.label);
      lastErrorMessage = `Safari 不允许从 HTTPS 网页直接请求 ${candidate.label} 的 http:// 地址，请使用 Tailscale HTTPS（https://...ts.net）。`;
      pcCooldownUntil.set(candidate.slot, Date.now() + PC_COOLDOWN_MS);
      continue;
    }

    const timeoutMs = hasBackup ? 9000 : 20000;
    const timed = createCombinedTimedSignal(params.signal, timeoutMs);
    const t0 = performance.now();

    try {
      const res = await fetch(targetUrl, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify(payload),
        signal: timed.signal,
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        let parsedErr = errText;
        try {
          const obj = JSON.parse(errText) as {error?: string};
          if (obj && typeof obj.error === 'string' && obj.error.trim()) {
            parsedErr = obj.error.trim();
          }
        } catch {
          // keep raw errText
        }
        throw new Error(
          `${candidate.label} 返回错误 (${res.status})：${parsedErr.slice(0, 140) || '请检查电脑端服务状态'}`,
        );
      }

      const rawBlob = await res.blob();
      if (params.signal?.aborted) {
        throw createAbortError();
      }
      if (!rawBlob.size) {
        throw new Error(`${candidate.label} 返回了空音频，请检查电脑控制台日志。`);
      }

      pcCooldownUntil.delete(candidate.slot);
      recordTtsNetworkRequest(performance.now() - t0);

      if (!rawBlob.type || rawBlob.type === 'application/octet-stream') {
        const bytes = new Uint8Array(await rawBlob.arrayBuffer());
        return buildValidatedAudioBlob(bytes, undefined);
      }
      return rawBlob;
    } catch (err) {
      if (params.signal?.aborted) {
        throw createAbortError();
      }
      if (timed.didTimeout()) {
        failedLabels.push(candidate.label);
        lastErrorMessage = `${candidate.label} 连接超时（请确认手机与电脑已开 Tailscale 且电脑黑窗后端运行中，可点设置「一键检测连接」查看延迟）`;
        pcCooldownUntil.set(candidate.slot, Date.now() + PC_COOLDOWN_MS);
        continue;
      }
      if (isAbortError(err)) {
        throw createAbortError();
      }

      failedLabels.push(candidate.label);
      const rawMsg = err instanceof Error ? err.message : String(err);
      lastErrorMessage = /load failed|failed to fetch|networkerror|network request failed/i.test(
        rawMsg,
      )
        ? `无法连接${candidate.label}（请确认该电脑已运行后端并开启 Tailscale）`
        : rawMsg;
      pcCooldownUntil.set(candidate.slot, Date.now() + PC_COOLDOWN_MS);
    } finally {
      timed.cleanup();
    }
  }

  if (failedLabels.length > 1) {
    throw new Error(
      `已尝试 ${failedLabels.join(' ➔ ')} 均暂未连接：请确认至少一台电脑已启动后端并开启 Tailscale。`,
    );
  }
  throw new Error(
    lastErrorMessage || '无法连接电脑后端 / GPT-SoVITS 接口：请确认电脑端已启动且 Tailscale 已连接。',
  );
}

/**
 * Fire-and-forget hint telling the upgraded PC backend to pre-synthesize upcoming paragraphs
 * into its local disk cache so mobile playback switches paragraphs in <10ms.
 * Silently ignored if the target is a plain GPT-SoVITS server without /prefetch.
 */
export function triggerPcBackgroundPrefetch(params: {
  endpointUrl?: string;
  config?: CustomLocalTtsConfig;
  texts: string[];
  geminiVoice?: string;
  geminiModel?: GeminiTtsModel;
  stylePrompt?: string;
}): void {
  const ordered = params.config ? getOrderedPcEndpoints(params.config) : [];
  const trimmed = (ordered[0]?.url ?? params.endpointUrl ?? '').trim();
  if (!trimmed || params.texts.length === 0) return;
  try {
    const u = new URL(trimmed);
    u.pathname = '/prefetch';
    u.search = '';
    void fetch(u.toString(), {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        texts: params.texts.slice(0, 18),
        geminiVoice: params.geminiVoice,
        geminiModel: params.geminiModel,
        stylePrompt: params.stylePrompt,
      }),
    }).catch(() => {});
  } catch {
    // ignore
  }
}

export async function probeLocalBackendHealth(
  rawEndpoint: string,
): Promise<{ok: boolean; message: string}> {
  const trimmed = rawEndpoint.trim();
  if (!trimmed) {
    return {ok: false, message: '请先填入 Tailscale HTTPS 网址'};
  }
  const t0 = performance.now();
  try {
    const u = new URL(trimmed);
    u.pathname = '/health';
    u.search = '';
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4500);
    try {
      const res = await fetch(u.toString(), {method: 'GET', signal: controller.signal});
      const ms = Math.max(1, Math.round(performance.now() - t0));
      if (!res.ok) {
        return {ok: false, message: `连接返回 HTTP ${res.status}`};
      }
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        app?: string;
        version?: string;
        engine?: string;
        cacheCount?: number;
        lastLatencyMs?: number;
        lastGeminiError?: string;
      };
      const verNote = data.version
        ? ` · ${data.version}`
        : data.app === 'qingyun-pc-backend'
          ? ' · ⚠️ 旧版后端，请更新重启'
          : '';
      const cacheNote = typeof data.cacheCount === 'number' ? ` · 硬盘已缓存 ${data.cacheCount} 段` : '';
      const synthNote =
        typeof data.lastLatencyMs === 'number' && data.lastLatencyMs > 0
          ? ` · 最近合成 ${data.lastLatencyMs}ms`
          : '';
      const geminiErrNote = data.lastGeminiError
        ? ` · ⚠️ Gemini: ${String(data.lastGeminiError).slice(0, 42)}`
        : '';
      return {
        ok: data.ok !== false,
        message: `🟢 在线 (${ms}ms · ${data.engine || '就绪'}${verNote}${cacheNote}${synthNote}${geminiErrNote})`,
      };
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return {
      ok: false,
      message: '🔴 无法连接：请确认手机与电脑都已开启 Tailscale，且电脑后端运行中',
    };
  }
}
