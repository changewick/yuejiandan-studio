import 'dotenv/config';
import express from 'express';
import path from 'path';
import {fileURLToPath} from 'url';
import {GoogleGenAI} from '@google/genai';
import {parseScreenplayParagraph} from './src/utils/scriptParser.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

// Gemini 3.8 Flash TTS Voice Design persona catalog
interface GeminiVoiceDesign {
  prebuiltVoiceName: 'Kore' | 'Zephyr' | 'Puck' | 'Charon' | 'Fenrir';
  style: string;
  languageHint: string;
}

const GEMINI_VOICE_DESIGNS: Record<string, GeminiVoiceDesign> = {
  'gemini-intellectual-yujie': {
    prebuiltVoiceName: 'Kore',
    languageHint: 'Standard Mandarin Chinese (普通话)',
    style:
      'Mature, intellectual, gentle Chinese woman in her early 30s (知性温柔御姐). Warm, poised, velvety smooth mid-low resonance, unhurried literary storytelling cadence, calm and reassuring late-night radio companion tone in natural Mandarin Chinese.',
  },
  'gemini-whisper-companion': {
    prebuiltVoiceName: 'Zephyr',
    languageHint: 'Standard Mandarin Chinese (普通话)',
    style:
      'Soft, intimate, close-mic whispering Chinese female companion (低语陪伴). Delicate breathy warmth, ultra-gentle slow bedtime cadence, soothing tender whisper that feels close and comforting in natural Mandarin Chinese.',
  },
  'gemini-cantonese-yujie': {
    prebuiltVoiceName: 'Kore',
    languageHint: 'Authentic Hong Kong Cantonese (香港粤语)',
    style:
      'Warm, poised, intellectual Hong Kong Cantonese female voice (温润粤韵御姐). Natural authentic Hong Kong Cantonese pronunciation and melodic intonation, gentle mature late-night radio warmth, smooth unhurried cadence.',
  },
  'gemini-cantonese-whisper': {
    prebuiltVoiceName: 'Zephyr',
    languageHint: 'Authentic Hong Kong Cantonese (香港粤语)',
    style:
      'Soft, tender, close-mic gentle Hong Kong Cantonese female voice (轻柔粤语陪伴). Soothing bedtime whisper, intimate breathy softness, slow comforting storytelling tone in authentic Hong Kong Cantonese.',
  },
};

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('服务器尚未配置 GEMINI_API_KEY，请在 Settings > Secrets 面板配置后重试。');
  }
  return new GoogleGenAI({
    apiKey,
    apiVersion: 'v1beta',
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function buildPitchDescriptor(pitchOffset: number): string {
  if (pitchOffset <= -3) return 'slightly deeper, richer warm lower register';
  if (pitchOffset < 0) return 'slightly warmer and softer lower tone';
  if (pitchOffset >= 3) return 'slightly brighter, clearer light register';
  if (pitchOffset > 0) return 'slightly lighter and gentler tone';
  return '';
}

async function synthesizeGeminiFlashTts(params: {
  text: string;
  voiceId: string;
  pitchOffset: number;
  scriptMode: boolean;
}): Promise<Buffer> {
  const ai = getGeminiClient();
  const design =
    GEMINI_VOICE_DESIGNS[params.voiceId] ??
    GEMINI_VOICE_DESIGNS['gemini-intellectual-yujie'];

  let finalText = params.text.trim();
  const styleParts: string[] = [
    `Speak in ${design.languageHint}.`,
    design.style,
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
    throw new Error('当前段落没有可朗读的台词正文');
  }

  const response = await ai.models.generateContent({
    model: 'gemini-3.8-flash-tts',
    contents: [
      {
        role: 'user',
        parts: [
          {
            text: finalText,
            speechMetadata: {
              style: styleParts.join(' '),
            },
          },
        ],
      },
    ],
    config: {
      responseModalities: ['AUDIO'],
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: {
            voiceName: design.prebuiltVoiceName,
          },
        },
      },
    },
  });

  // Unary Gemini 3.8 TTS returns a complete 24kHz 16-bit mono WAV file in inlineData.data
  const parts = response.candidates?.[0]?.content?.parts ?? [];
  const audioPart = parts.find((p) => p.inlineData?.data);
  const base64Audio = audioPart?.inlineData?.data;

  if (!base64Audio) {
    throw new Error('Gemini 3.8 Flash TTS 未返回音频数据，请稍后重试。');
  }

  const wavBuffer = Buffer.from(base64Audio, 'base64');
  if (wavBuffer.length < 44) {
    throw new Error('返回的 WAV 音频数据不完整，请重试。');
  }
  return wavBuffer;
}

async function startServer() {
  const app = express();
  app.use(express.json({limit: '1mb'}));

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      engine: 'gemini-3.8-flash-tts',
      hasApiKey: Boolean(process.env.GEMINI_API_KEY?.trim()),
    });
  });

  app.post('/api/tts', async (req, res) => {
    try {
      const rawText = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
      const voiceId =
        typeof req.body?.voiceId === 'string' && req.body.voiceId in GEMINI_VOICE_DESIGNS
          ? req.body.voiceId
          : 'gemini-intellectual-yujie';
      const pitchOffset =
        typeof req.body?.pitchOffset === 'number' && Number.isFinite(req.body.pitchOffset)
          ? Math.min(6, Math.max(-6, req.body.pitchOffset))
          : 0;
      const scriptMode = Boolean(req.body?.scriptMode);

      if (!rawText) {
        res.status(400).json({error: '朗读文本不能为空'});
        return;
      }

      if (rawText.length > 2000) {
        res.status(400).json({error: '单段朗读文本过长（上限 2000 字）'});
        return;
      }

      let wavBuffer: Buffer | null = null;
      let lastError: unknown = null;

      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          wavBuffer = await synthesizeGeminiFlashTts({
            text: rawText,
            voiceId,
            pitchOffset,
            scriptMode,
          });
          break;
        } catch (err) {
          lastError = err;
          const msg = err instanceof Error ? err.message : '';
          // Do not retry auth or validation errors
          if (
            msg.includes('API_KEY') ||
            msg.includes('PERMISSION_DENIED') ||
            msg.includes('403') ||
            msg.includes('400')
          ) {
            break;
          }
          if (attempt === 0) {
            await new Promise((r) => setTimeout(r, 400));
          }
        }
      }

      if (!wavBuffer) {
        const rawMsg = lastError instanceof Error ? lastError.message : 'Gemini 语音合成失败';
        let status = 502;
        let friendlyMsg = rawMsg;

        if (rawMsg.includes('API_KEY_INVALID') || rawMsg.includes('PERMISSION_DENIED') || rawMsg.includes('403')) {
          status = 403;
          friendlyMsg = 'Gemini API Key 无效或权限不足，请在 Settings > Secrets 面板检查配置。';
        } else if (rawMsg.includes('RESOURCE_EXHAUSTED') || rawMsg.includes('429')) {
          status = 429;
          friendlyMsg = '当前 Gemini 语音合成请求频率已达上限，请稍后再试，或在 Settings > Secrets 绑定更高配额的 Key。';
        }

        res.status(status).json({error: friendlyMsg});
        return;
      }

      res.setHeader('Content-Type', 'audio/wav');
      res.setHeader('Content-Length', String(wavBuffer.length));
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.send(wavBuffer);
    } catch (err) {
      const message = err instanceof Error ? err.message : '服务器内部错误';
      res.status(500).json({error: message});
    }
  });

  if (!IS_PROD) {
    const {createServer: createViteServer} = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('/{*splat}', (req, res, next) => {
      if (req.path.startsWith('/api/')) {
        next();
        return;
      }
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`清韵听书 (Gemini 3.8 Flash TTS) 服务已启动: http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
