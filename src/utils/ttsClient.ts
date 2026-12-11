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
import {parseScreenplayParagraph} from './scriptParser';

const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
const GEMINI_VOICES_URL = 'https://generativelanguage.googleapis.com/v1beta/voices';

function buildPitchDescriptor(pitchOffset: number): string {
  if (pitchOffset <= -3) return 'slightly deeper, richer warm lower register';
  if (pitchOffset < 0) return 'slightly warmer and softer lower tone';
  if (pitchOffset >= 3) return 'slightly brighter, clearer light register';
  if (pitchOffset > 0) return 'slightly lighter and gentler tone';
  return '';
}

function base64ToUint8Array(base64: string): Uint8Array {
  const binaryString = atob(base64);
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
    bytes[0] === 0x52 && // R
    bytes[1] === 0x49 && // I
    bytes[2] === 0x46 && // F
    bytes[3] === 0x46 && // F
    bytes[8] === 0x57 && // W
    bytes[9] === 0x41 && // A
    bytes[10] === 0x56 && // V
    bytes[11] === 0x45 // E
  );
}

function parseSampleRateFromMimeType(mimeType?: string): number {
  if (!mimeType) return 24000;
  const match = mimeType.match(/rate=(\d+)/i);
  if (!match) return 24000;
  const rate = Number(match[1]);
  return Number.isFinite(rate) && rate >= 8000 && rate <= 96000 ? rate : 24000;
}

/**
 * Wraps raw signed 16-bit little-endian PCM bytes in a standard 44-byte RIFF/WAVE header
 * so iOS Safari HTMLAudioElement can play Gemini TTS output reliably.
 */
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

/**
 * Converts Gemini REST API base64 inlineData into an iOS-Safari-playable audio Blob.
 * Automatically preserves complete WAV/MP3 responses and wraps raw PCM (audio/L16) into WAV.
 */
export function base64AudioToWavBlob(base64Data: string, mimeType?: string): Blob {
  const bytes = base64ToUint8Array(base64Data);
  if (bytes.byteLength === 0) {
    throw new Error('Gemini 返回了空音频数据，请重试');
  }

  if (isWavHeader(bytes)) {
    return new Blob([bytes.slice().buffer], {type: 'audio/wav'});
  }

  const lowerMime = (mimeType ?? '').toLowerCase();
  if (lowerMime.includes('mpeg') || lowerMime.includes('mp3')) {
    return new Blob([bytes.slice().buffer], {type: 'audio/mpeg'});
  }
  if (lowerMime.includes('ogg')) {
    return new Blob([bytes.slice().buffer], {type: 'audio/ogg'});
  }

  const sampleRate = parseSampleRateFromMimeType(mimeType);
  return pcm16ToWavBlob(bytes, sampleRate, 1, 16);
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

  const preferredZhCode = codeCandidates.find((c) => /^(zh|cmn)/i.test(c) && !/^(yue|zh-hk)/i.test(c));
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

  // Exclude explicit Cantonese-only tags so Mandarin/Chinese results stay clean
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
  // If gender is omitted in API response, keep unless clearly male-labeled
  return true;
}

async function fetchVoicesPages(
  apiKey: string,
  extraParams: Record<string, string>,
  maxPages = 5,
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
      throw new Error('无法连接 Google Voices 接口，请检查当前网络环境后重试。');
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

/**
 * Queries GET https://generativelanguage.googleapis.com/v1beta/voices with the user's Gemini API Key,
 * prioritizing Chinese/Mandarin female voices from the Extended Voice Library while retaining all
 * female prebuilt voices so the user can filter, favorite, and audition any of them.
 */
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
    // Query Chinese/Mandarin female voices directly + general female catalog in parallel
    const results = await Promise.allSettled([
      fetchVoicesPages(apiKey, {gender: 'female', language_code: 'zh-CN'}, 3),
      fetchVoicesPages(apiKey, {gender: 'female', language_code: 'cmn-CN'}, 2),
      fetchVoicesPages(apiKey, {type: 'prebuilt', gender: 'female'}, 4),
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

    // Fallback to unfiltered GET /v1beta/voices if filtered queries returned empty or 400
    if (byId.size === 0) {
      const unfiltered = await fetchVoicesPages(apiKey, {}, 4);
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

  // Sort: Chinese/Mandarin voices first, then custom/extended voices, then alphabetical
  return Array.from(byId.values()).sort((a, b) => {
    const aZh = isChineseMandarinVoice(a) ? 0 : 1;
    const bZh = isChineseMandarinVoice(b) ? 0 : 1;
    if (aZh !== bZh) return aZh - bZh;
    return a.displayName.localeCompare(b.displayName, 'zh-CN');
  });
}

// ============================================================================
// TTS Synthesis (Gemini Direct + GPT-SoVITS)
// ============================================================================

export function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const name = (err as {name?: string}).name;
  return name === 'AbortError';
}

function createAbortError(): Error {
  const err = new Error('请求已取消');
  err.name = 'AbortError';
  return err;
}

interface GeminiRestResponse {
  candidates?: Array<{
    content?: {
      parts?: Array<{
        inlineData?: {
          data?: string;
          mimeType?: string;
        };
      }>;
    };
  }>;
  error?: {
    code?: number;
    message?: string;
    status?: string;
  };
}

function buildVoiceConfig(voiceNameOrId: string, useDirectVoiceField = false) {
  if (
    useDirectVoiceField ||
    voiceNameOrId.startsWith('voice_') ||
    voiceNameOrId.startsWith('voicekey_')
  ) {
    return {
      voice: voiceNameOrId,
    };
  }
  return {
    prebuiltVoiceConfig: {
      voiceName: voiceNameOrId,
    },
  };
}

function getModelFallbackChain(primary: GeminiTtsModel): GeminiTtsModel[] {
  if (primary === 'gemini-3.8-flash-lite-tts') {
    return ['gemini-3.8-flash-tts', 'gemini-2.5-flash-preview-tts'];
  }
  if (primary === 'gemini-3.8-flash-tts') {
    return ['gemini-2.5-flash-preview-tts'];
  }
  return ['gemini-3.8-flash-lite-tts'];
}

async function requestGeminiModel(params: {
  apiKey: string;
  model: GeminiTtsModel;
  prebuiltVoice: string;
  spokenText: string;
  style: string;
  useDirectVoiceField?: boolean;
  signal?: AbortSignal;
}): Promise<Blob> {
  if (params.signal?.aborted) {
    throw createAbortError();
  }

  const url = `${GEMINI_API_BASE}/${encodeURIComponent(params.model)}:generateContent?key=${encodeURIComponent(params.apiKey)}`;

  let partPayload: Record<string, unknown>;
  if (
    params.model === 'gemini-3.8-flash-tts' ||
    params.model === 'gemini-3.8-flash-lite-tts'
  ) {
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
    contents: [
      {
        role: 'user',
        parts: [partPayload],
      },
    ],
    generationConfig: {
      responseModalities: ['AUDIO'],
      speechConfig: {
        voiceConfig: buildVoiceConfig(params.prebuiltVoice, params.useDirectVoiceField),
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
    throw new Error('无法连接 Google Gemini 接口，请检查当前网络环境后重试。');
  }

  const data = (await res.json().catch(() => null)) as GeminiRestResponse | null;

  if (!res.ok) {
    const apiMsg = data?.error?.message ?? `HTTP ${res.status}`;
    const err = new Error(apiMsg) as Error & {httpStatus?: number};
    err.httpStatus = res.status;
    throw err;
  }

  const parts = data?.candidates?.[0]?.content?.parts ?? [];
  const audioPart = parts.find((p) => p.inlineData?.data);

  if (!audioPart?.inlineData?.data) {
    throw new Error('Gemini 未返回音频流，请检查文本内容或切换模型重试。');
  }

  return base64AudioToWavBlob(audioPart.inlineData.data, audioPart.inlineData.mimeType);
}

/**
 * Pure-frontend Mode 1: Direct browser call to Google Gemini TTS REST API.
 */
export async function synthesizeGeminiDirect(params: {
  text: string;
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
    throw new Error('请先前往「设置 → 引擎与 Key」填入你的 Gemini API Key（AIza...）后再朗读。');
  }

  let finalText = params.text.trim();
  const baseStyle = params.geminiDirect.stylePrompt.trim() || DEFAULT_GEMINI_STYLE_PROMPT;
  const styleParts: string[] = [baseStyle];

  const pitchHint = buildPitchDescriptor(params.pitchOffset);
  if (pitchHint) {
    styleParts.push(pitchHint);
  }

  if (params.scriptMode) {
    const parsed = parseScreenplayParagraph(finalText);
    if (parsed.hasCues) {
      finalText = parsed.spokenText;
      if (parsed.styleDirectives.length > 0) {
        styleParts.push(
          `Screenplay performance cues for this line: ${parsed.styleDirectives.join('; ')}.`,
        );
      }
      styleParts.push(
        'Perform the emotional cues and pauses naturally; never read any stage directions aloud.',
      );
    }
  }

  if (!finalText) {
    throw new Error('当前段落没有可朗读的台词正文。');
  }

  const style = styleParts.join('；');
  const primaryModel = params.geminiDirect.model;
  const fallbackChain = getModelFallbackChain(primaryModel);

  try {
    return await requestGeminiModel({
      apiKey,
      model: primaryModel,
      prebuiltVoice: params.geminiDirect.prebuiltVoice,
      spokenText: finalText,
      style,
      signal: params.signal,
    });
  } catch (err) {
    if (params.signal?.aborted || isAbortError(err)) {
      throw createAbortError();
    }

    let lastErr: unknown = err;
    const status = (err as {httpStatus?: number})?.httpStatus;
    const rawMsg = err instanceof Error ? err.message : String(err);

    // If Extended Voice Library ID requires voiceConfig.voice instead of prebuiltVoiceConfig
    if (
      status === 400 &&
      (primaryModel === 'gemini-3.8-flash-tts' || primaryModel === 'gemini-3.8-flash-lite-tts') &&
      /voice|prebuilt/i.test(rawMsg)
    ) {
      try {
        return await requestGeminiModel({
          apiKey,
          model: primaryModel,
          prebuiltVoice: params.geminiDirect.prebuiltVoice,
          spokenText: finalText,
          style,
          useDirectVoiceField: true,
          signal: params.signal,
        });
      } catch (retryErr) {
        if (params.signal?.aborted || isAbortError(retryErr)) {
          throw createAbortError();
        }
        lastErr = retryErr;
      }
    }

    // If selected model is not enabled on user's key (404 / 400), try fallback chain sequentially
    if (status === 404 || status === 400) {
      for (const fallbackModel of fallbackChain) {
        try {
          return await requestGeminiModel({
            apiKey,
            model: fallbackModel,
            prebuiltVoice: params.geminiDirect.prebuiltVoice,
            spokenText: finalText,
            style,
            signal: params.signal,
          });
        } catch (fallbackErr) {
          if (params.signal?.aborted || isAbortError(fallbackErr)) {
            throw createAbortError();
          }
          lastErr = fallbackErr;
          const fbStatus = (fallbackErr as {httpStatus?: number})?.httpStatus;
          if (fbStatus !== 404 && fbStatus !== 400) {
            break;
          }
        }
      }
    }

    const finalStatus = (lastErr as {httpStatus?: number})?.httpStatus ?? status;
    const finalMsg = lastErr instanceof Error ? lastErr.message : rawMsg;

    if (finalStatus === 401 || finalStatus === 403 || /api key|permission|invalid/i.test(finalMsg)) {
      throw new Error('Gemini API Key 无效或无权限，请在「设置 → 引擎与 Key」中核对 Key（需以 AIza 开头）。');
    }
    if (finalStatus === 429 || /quota|rate limit|resource_exhausted/i.test(finalMsg)) {
      throw new Error('Gemini 免费额度触发频率限制，请稍等几秒后点击重试。');
    }
    throw new Error(`Gemini TTS 合成失败：${finalMsg}`);
  }
}

/**
 * Pure-frontend Mode 2: Direct browser call to user's custom GPT-SoVITS /tts API
 * (e.g. home RTX 4060 via Tailscale HTTPS).
 */
export async function synthesizeGptSovits(params: {
  text: string;
  scriptMode: boolean;
  config: CustomLocalTtsConfig;
  signal?: AbortSignal;
}): Promise<Blob> {
  if (params.signal?.aborted) {
    throw createAbortError();
  }

  const endpointUrl = params.config.endpointUrl.trim();
  if (!endpointUrl) {
    throw new Error('请先在「设置 → 引擎与 Key → 本地 GPT-SoVITS」中填写你的 /tts 接口地址。');
  }

  let cleanText = params.text.trim();
  if (params.scriptMode) {
    const parsed = parseScreenplayParagraph(cleanText);
    if (parsed.hasCues) {
      cleanText = parsed.spokenText
        .replace(/<(breath|laugh|gasp)>/gi, '')
        .replace(/\s{2,}/g, ' ')
        .trim();
    }
  }

  if (!cleanText) {
    throw new Error('当前段落没有可朗读的台词正文。');
  }

  const payload: Record<string, unknown> = {
    text: cleanText,
    text_lang: params.config.textLang || 'zh',
    ref_audio_path: params.config.refAudioPath.trim(),
    prompt_text: params.config.promptText.trim(),
    prompt_lang: params.config.promptLang || 'zh',
    media_type: 'wav',
    streaming_mode: false,
  };

  let res: Response;
  try {
    res = await fetch(endpointUrl, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(payload),
      signal: params.signal,
    });
  } catch (err) {
    if (params.signal?.aborted || isAbortError(err)) {
      throw createAbortError();
    }
    throw new Error(
      '无法连接本地 GPT-SoVITS 接口：请确认电脑服务已启动、使用 HTTPS（如 Tailscale Serve）且已开启 CORS 跨域。',
    );
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(
      `GPT-SoVITS 返回错误 (${res.status})：${errText.slice(0, 100) || '请检查参考音频路径与接口参数'}`,
    );
  }

  const rawBlob = await res.blob();
  if (!rawBlob.size) {
    throw new Error('GPT-SoVITS 返回了空音频，请检查服务端日志。');
  }

  if (!rawBlob.type || rawBlob.type === 'application/octet-stream') {
    return new Blob([rawBlob], {type: 'audio/wav'});
  }
  return rawBlob;
}
