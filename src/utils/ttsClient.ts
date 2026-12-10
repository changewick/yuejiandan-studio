import {getVoiceById} from '../data/voices';
import type {
  CustomLocalTtsConfig,
  GeminiDirectConfig,
  GeminiTtsModel,
} from '../types/reader';
import {parseScreenplayParagraph} from './scriptParser';

const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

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
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // AudioFormat = 1 (PCM)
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

async function requestGeminiModel(params: {
  apiKey: string;
  model: GeminiTtsModel;
  prebuiltVoice: string;
  spokenText: string;
  style: string;
}): Promise<Blob> {
  const url = `${GEMINI_API_BASE}/${encodeURIComponent(params.model)}:generateContent?key=${encodeURIComponent(params.apiKey)}`;

  let partPayload: Record<string, unknown>;
  if (params.model === 'gemini-3.8-flash-tts') {
    partPayload = {
      text: params.spokenText,
      speechMetadata: {
        style: params.style,
      },
    };
  } else {
    // gemini-2.5-flash-preview-tts reads director-style prompt prefix cleanly without XML tags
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
    });
  } catch {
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
  voiceId: string;
  pitchOffset: number;
  scriptMode: boolean;
  geminiDirect: GeminiDirectConfig;
}): Promise<Blob> {
  const apiKey = params.geminiDirect.apiKey.trim();
  if (!apiKey) {
    throw new Error('请先点击左下角「语音设置」，填入你的 Gemini API Key（AIza...）后再朗读。');
  }

  const voice = getVoiceById(params.voiceId);
  let finalText = params.text.trim();
  const styleParts: string[] = [
    `Speak in ${voice.languageHint}.`,
    voice.stylePrompt,
  ];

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

  const style = styleParts.join(' ');
  const primaryModel = params.geminiDirect.model;
  const fallbackModel: GeminiTtsModel =
    primaryModel === 'gemini-3.8-flash-tts'
      ? 'gemini-2.5-flash-preview-tts'
      : 'gemini-3.8-flash-tts';

  try {
    return await requestGeminiModel({
      apiKey,
      model: primaryModel,
      prebuiltVoice: params.geminiDirect.prebuiltVoice,
      spokenText: finalText,
      style,
    });
  } catch (err) {
    const status = (err as {httpStatus?: number})?.httpStatus;
    const rawMsg = err instanceof Error ? err.message : String(err);

    // If selected model is not available on user's key (404/400), automatically try fallback model once
    if (status === 404 || (status === 400 && primaryModel === 'gemini-3.8-flash-tts')) {
      try {
        return await requestGeminiModel({
          apiKey,
          model: fallbackModel,
          prebuiltVoice: params.geminiDirect.prebuiltVoice,
          spokenText: finalText,
          style,
        });
      } catch (fallbackErr) {
        const fbMsg = fallbackErr instanceof Error ? fallbackErr.message : rawMsg;
        throw new Error(`Gemini TTS 合成失败：${fbMsg}`);
      }
    }

    if (status === 401 || status === 403 || /api key|permission|invalid/i.test(rawMsg)) {
      throw new Error('Gemini API Key 无效或无权限，请在「语音设置」中核对 Key（需以 AIza 开头）。');
    }
    if (status === 429 || /quota|rate limit|resource_exhausted/i.test(rawMsg)) {
      throw new Error('Gemini 免费额度触发频率限制，请稍等几秒后点击重试。');
    }
    throw new Error(`Gemini TTS 合成失败：${rawMsg}`);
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
}): Promise<Blob> {
  const endpointUrl = params.config.endpointUrl.trim();
  if (!endpointUrl) {
    throw new Error('请先在「语音设置 → 本地 GPT-SoVITS」中填写你的 /tts 接口地址。');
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
    });
  } catch {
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

  // Ensure iOS Safari recognizes the MIME type even if server responds with application/octet-stream
  if (!rawBlob.type || rawBlob.type === 'application/octet-stream') {
    return new Blob([rawBlob], {type: 'audio/wav'});
  }
  return rawBlob;
}
