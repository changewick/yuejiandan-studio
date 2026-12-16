/**
 * 清韵听书 — Windows 双电脑一键语音后端 (零依赖 Node.js 版)
 *
 * 特点：
 * 1. 无需 npm install、无需 Python 环境：双击 .bat 0.1 秒即刻启动。
 * 2. 开箱自带 2026 最新 Edge Neural v2 (Sec-MS-GEC v2) 极速女声 (~0.3秒出音频，无每日限额)。
 * 3. 智能桥接 4060 显卡模型：若本机同时开启了 GPT-SoVITS (9880端口) 或 Kokoro (8880端口)，
 *    自动优先调用显卡合成专属克隆女声（如 jok）；未开启显卡模型时无缝回退内置极速晓晓。
 * 4. 自动读取 cloudflared 隧道日志并在本机浏览器展示「电脑 1 / 电脑 2」离线二维码，iPhone 相机一扫即绑！
 */

import {createHash, randomBytes} from 'node:crypto';
import {existsSync, readFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {hostname} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import tls from 'node:tls';
import {fileURLToPath} from 'node:url';
import {renderQrSvg} from './qr.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8788);
const APP_URL = 'https://changewick.github.io/yuejiandan-studio/';

const CHROMIUM_FULL_VERSION = '143.0.3650.75';
const CHROMIUM_MAJOR = '143';
const SEC_MS_GEC_VERSION = `2-${CHROMIUM_FULL_VERSION}`;
const TRUSTED_CLIENT_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4';
const WINDOWS_FILE_TIME_EPOCH = 11644473600n;
const OUTPUT_FORMAT = 'audio-24khz-48kbitrate-mono-mp3';
const DRM_PREFIX_BUF = Buffer.from(
  'Copyright (C) Microsoft Corporation. All rights reserved.',
  'ascii',
);

const CS64_COEFFICIENTS = [
  [0xe82e91b1, 0xb32700d0],
  [0x44de24c6, 0x88dff51d],
  [0x3beb65bc, 0x29514038],
  [0xc89c5933, 0xb328cbdf],
  [0x8d1ec211, 0xd405b4d5],
  [0x314ef5d5, 0x26e55f3c],
  [0xe92491b1, 0x607801c6],
  [0xf0a5b9d5, 0x82b2c1fb],
  [0x06064cf3, 0xfa51a3da],
  [0xda79fa60, 0x207cc464],
  [0xbed20560, 0x3c3c74f3],
  [0x89f9c9f8, 0xd2d14b61],
  [0x35fa38c6, 0xbb04a2c1],
  [0xcb49e3c6, 0xc5626167],
];

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Max-Age': '86400',
};

function loadConfig() {
  const defaults = {
    pcName: hostname() || 'Windows电脑',
    gptSovitsUrl: 'http://127.0.0.1:9880/tts',
    gptSovitsRefAudioPath: '',
    gptSovitsPromptText: '',
    gptSovitsPromptLang: 'zh',
    gptSovitsTextLang: 'zh',
    kokoroUrl: 'http://127.0.0.1:8880/v1/audio/speech',
    publicTunnelUrl: process.env.PUBLIC_TUNNEL_URL || '',
  };
  const cfgPath = join(__dirname, 'config.json');
  if (!existsSync(cfgPath)) return defaults;
  try {
    const parsed = JSON.parse(readFileSync(cfgPath, 'utf-8'));
    return {...defaults, ...parsed};
  } catch {
    return defaults;
  }
}

function detectTunnelUrl(cfg) {
  if (cfg.publicTunnelUrl && /^https:\/\//i.test(cfg.publicTunnelUrl.trim())) {
    return cfg.publicTunnelUrl.trim().replace(/\/+$/, '');
  }
  const logPath = join(__dirname, 'tunnel.log');
  if (!existsSync(logPath)) return '';
  try {
    const content = readFileSync(logPath, 'utf-8');
    const matches = content.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/gi);
    return matches && matches.length > 0 ? matches[matches.length - 1] : '';
  } catch {
    return '';
  }
}

// ============================================================================
// Sec-MS-GEC v2 Token Generator (CS64-SHA256)
// ============================================================================

const mul = Math.imul;
const rol16 = (x) => ((x << 16) | (x >>> 16)) >>> 0;

function cs64Digest(dataBuf, shaBuf) {
  const keyA = (shaBuf.readUInt32LE(0) | 1) >>> 0;
  const keyB = (shaBuf.readUInt32LE(4) | 1) >>> 0;

  const factors = [mul(keyA, 0x82893933) >>> 0, mul(keyB, 0x82893933) >>> 0];
  const terms = CS64_COEFFICIENTS.map(([c], i) => mul(c, factors[i % 2]) >>> 0);
  const offsets = CS64_COEFFICIENTS.map(([, o]) => o >>> 0);

  const padded = Buffer.alloc(Math.ceil((dataBuf.length + 1) / 8) * 8);
  padded.set(dataBuf, 1);

  for (let i = 0; i < padded.length / 4; i++) {
    const word = padded.readUInt32LE(i * 4);
    let term = mul(word, i % 2 === 0 ? keyA : keyB);
    let offset = mul(rol16(word), i % 2 === 0 ? 0xef0569fb : 0xc31713db);

    if (i === 0) {
      term = (term + mul(0xf2f90b1a, factors[0])) >>> 0;
      offset = (offset + 0x0b1a0000) >>> 0;
    }

    terms.push(term >>> 0);
    offsets.push(offset >>> 0);
  }

  let swapAcc = 0;
  let swapLast = 0;
  let state = 0;
  let acc = 0;

  for (let i = 0; i < terms.length; i += 2) {
    const x = terms[i];
    const y = terms[i + 1];

    let t = rol16((offsets[i] + x) >>> 0);
    let q = mul(t, 0x76f50f34);
    swapAcc = (swapAcc + ((mul(rol16(q), 0xc3efea97) + q) >>> 0)) >>> 0;

    t = rol16((offsets[i + 1] + y) >>> 0);
    q = mul(t, 0x1881ce3c);
    swapLast = (mul(rol16(q), 0x35bd1ec9) + q) >>> 0;
    swapAcc = (swapAcc + swapLast) >>> 0;

    state = (mul(state, keyA) + x) >>> 0;
    for (const k of [0xcf98b111, 0x87085b9f, 0x12ceb96d, 0x257e1d83]) {
      state = mul(rol16(state), k) >>> 0;
    }
    acc = (acc + state) >>> 0;

    t = (mul(state, keyB) + y) >>> 0;
    t = mul(rol16(t), 0xa27416f5) >>> 0;
    t = mul(rol16(t), 0xd38396ff) >>> 0;
    state = mul(rol16(mul(rol16(t), 0x7c932b89)), 0xbfa49f69) >>> 0;
    acc = (acc + state) >>> 0;
  }

  const result = Buffer.allocUnsafe(8);
  result.writeUInt32LE((swapLast ^ state) >>> 0, 0);
  result.writeUInt32LE((swapAcc ^ acc) >>> 0, 4);
  return result;
}

export function generateSecMsGecV2Sync(unixSeconds = Date.now() / 1000) {
  const epochSeconds = BigInt(Math.floor(unixSeconds)) + WINDOWS_FILE_TIME_EPOCH;
  const roundedSeconds = epochSeconds - (epochSeconds % 300n);
  const ticks = roundedSeconds * 10000000n;

  const dataBuf = Buffer.from(`${ticks}${TRUSTED_CLIENT_TOKEN}`, 'ascii');
  const shaBuf = createHash('sha256').update(DRM_PREFIX_BUF).update(dataBuf).digest();
  const cs64Buf = cs64Digest(dataBuf, shaBuf);

  return `${cs64Buf.toString('hex').toUpperCase()}-${shaBuf.toString('hex').toUpperCase()}`;
}

// ============================================================================
// Zero-Dependency RFC-6455 TLS WebSocket Client for Edge Neural TTS v2
// Works identically on Node 18 / 20 / 22 / 24 without `ws` npm package
// ============================================================================

function encodeClientWsFrame(opcode, payloadBuf) {
  const maskKey = randomBytes(4);
  const len = payloadBuf.length;
  let headerLen = 2;
  if (len >= 126 && len < 65536) headerLen = 4;
  else if (len >= 65536) headerLen = 10;

  const frame = Buffer.allocUnsafe(headerLen + 4 + len);
  frame[0] = 0x80 | (opcode & 0x0f);

  if (len < 126) {
    frame[1] = 0x80 | len;
  } else if (len < 65536) {
    frame[1] = 0x80 | 126;
    frame.writeUInt16BE(len, 2);
  } else {
    frame[1] = 0x80 | 127;
    frame.writeBigUInt64BE(BigInt(len), 2);
  }

  maskKey.copy(frame, headerLen);
  for (let i = 0; i < len; i++) {
    frame[headerLen + 4 + i] = payloadBuf[i] ^ maskKey[i & 3];
  }
  return frame;
}

function escapeXml(text) {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function normalizeEdgeVoice(rawVoice) {
  const map = {
    zf_xiaoxiao: 'zh-CN-XiaoxiaoNeural',
    zf_xiaoyi: 'zh-CN-XiaoyiNeural',
    zf_xiaoni: 'zh-CN-XiaomengNeural',
  };
  if (!rawVoice || typeof rawVoice !== 'string') return 'zh-CN-XiaoxiaoNeural';
  const trimmed = rawVoice.trim();
  if (map[trimmed]) return map[trimmed];
  if (/^[a-z]{2}-[A-Z]{2}-.+Neural$/i.test(trimmed)) return trimmed;
  return 'zh-CN-XiaoxiaoNeural';
}

function buildPitchHz(pitchOffset) {
  const n = Number(pitchOffset) || 0;
  if (n === 0) return '+0Hz';
  const hz = Math.round(n * 4);
  return hz > 0 ? `+${hz}Hz` : `${hz}Hz`;
}

function synthesizeEdgeOverTls({connectHost, hostHeader, pathWithQuery, text, voice, pitchOffset}) {
  return new Promise((resolve, reject) => {
    const wsKey = randomBytes(16).toString('base64');
    const muid = randomBytes(16).toString('hex').toUpperCase();
    const requestId = randomBytes(16).toString('hex');
    const lang = voice.startsWith('zh-HK') ? 'zh-HK' : 'zh-CN';
    const pitch = buildPitchHz(pitchOffset);

    let upgraded = false;
    let settled = false;
    let recvBuf = Buffer.alloc(0);
    const mp3Chunks = [];
    let fragOpcode = 0;
    let fragParts = [];

    const socket = tls.connect({
      host: connectHost,
      port: 443,
      servername: connectHost,
    });

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        socket.destroy();
        reject(new Error('Edge 语音流超时'));
      }
    }, 11000);

    const finishOk = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        socket.write(encodeClientWsFrame(0x8, Buffer.alloc(0)));
        socket.end();
      } catch {
        socket.destroy();
      }
      const merged = Buffer.concat(mp3Chunks);
      if (merged.length === 0) {
        reject(new Error('未收到音频数据帧'));
      } else {
        resolve({audio: merged, serverDate: null, httpStatus: 101});
      }
    };

    const finishErr = (err, meta = {}) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      if (meta.httpStatus) {
        resolve({audio: null, serverDate: meta.serverDate || null, httpStatus: meta.httpStatus});
      } else {
        reject(err);
      }
    };

    socket.on('secureConnect', () => {
      const reqLines = [
        `GET ${pathWithQuery} HTTP/1.1`,
        `Host: ${hostHeader}`,
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Key: ${wsKey}`,
        'Sec-WebSocket-Version: 13',
        'Pragma: no-cache',
        'Cache-Control: no-cache',
        'Origin: chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold',
        `User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROMIUM_MAJOR}.0.0.0 Safari/537.36 Edg/${CHROMIUM_MAJOR}.0.0.0`,
        'Accept-Language: zh-CN,zh;q=0.9,en;q=0.8',
        `Cookie: muid=${muid};`,
        '',
        '',
      ];
      socket.write(reqLines.join('\r\n'));
    });

    const sendSynthesisPrompts = () => {
      const configMsg =
        `Content-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n` +
        JSON.stringify({
          context: {
            synthesis: {
              audio: {
                metadataoptions: {
                  sentenceBoundaryEnabled: 'false',
                  wordBoundaryEnabled: 'false',
                },
                outputFormat: OUTPUT_FORMAT,
              },
            },
          },
        });
      socket.write(encodeClientWsFrame(0x1, Buffer.from(configMsg, 'utf-8')));

      const ssml =
        `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xmlns:mstts="https://www.w3.org/2001/mstts" xml:lang="${lang}">` +
        `<voice name="${voice}">` +
        `<prosody rate="+0%" pitch="${pitch}" volume="+0%">${escapeXml(text)}</prosody>` +
        `</voice></speak>`;
      const ssmlMsg = `X-RequestId:${requestId}\r\nContent-Type:application/ssml+xml\r\nPath:ssml\r\n\r\n${ssml}`;
      socket.write(encodeClientWsFrame(0x1, Buffer.from(ssmlMsg, 'utf-8')));
    };

    const handleCompleteWsMessage = (opcode, payload) => {
      if (opcode === 0x1) {
        const str = payload.toString('utf-8');
        if (str.includes('Path:turn.end')) {
          finishOk();
        }
      } else if (opcode === 0x2) {
        if (payload.length >= 2) {
          const headerLen = payload.readUInt16BE(0);
          const audioOffset = 2 + headerLen;
          if (audioOffset < payload.length) {
            mp3Chunks.push(Buffer.from(payload.subarray(audioOffset)));
          }
        }
      } else if (opcode === 0x9) {
        // Ping -> Pong
        socket.write(encodeClientWsFrame(0xa, payload));
      } else if (opcode === 0x8) {
        if (mp3Chunks.length > 0) finishOk();
        else finishErr(new Error('服务端关闭了 WebSocket 连接'));
      }
    };

    const drainWsFrames = () => {
      while (recvBuf.length >= 2 && !settled) {
        const b0 = recvBuf[0];
        const b1 = recvBuf[1];
        const fin = (b0 & 0x80) !== 0;
        const opcode = b0 & 0x0f;
        const masked = (b1 & 0x80) !== 0;
        let len = b1 & 0x7f;
        let offset = 2;

        if (len === 126) {
          if (recvBuf.length < 4) return;
          len = recvBuf.readUInt16BE(2);
          offset = 4;
        } else if (len === 127) {
          if (recvBuf.length < 10) return;
          len = Number(recvBuf.readBigUInt64BE(2));
          offset = 10;
        }

        const maskBytes = masked ? 4 : 0;
        if (recvBuf.length < offset + maskBytes + len) return;

        let payload = recvBuf.subarray(offset + maskBytes, offset + maskBytes + len);
        if (masked) {
          const mask = recvBuf.subarray(offset, offset + 4);
          const unmasked = Buffer.allocUnsafe(len);
          for (let i = 0; i < len; i++) unmasked[i] = payload[i] ^ mask[i & 3];
          payload = unmasked;
        }

        recvBuf = recvBuf.subarray(offset + maskBytes + len);

        if (opcode >= 0x8) {
          // Control frame
          handleCompleteWsMessage(opcode, payload);
        } else if (opcode !== 0) {
          if (fin) {
            handleCompleteWsMessage(opcode, payload);
          } else {
            fragOpcode = opcode;
            fragParts = [Buffer.from(payload)];
          }
        } else {
          fragParts.push(Buffer.from(payload));
          if (fin) {
            handleCompleteWsMessage(fragOpcode, Buffer.concat(fragParts));
            fragParts = [];
          }
        }
      }
    };

    socket.on('data', (chunk) => {
      recvBuf = Buffer.concat([recvBuf, chunk]);
      if (!upgraded) {
        const headerEnd = recvBuf.indexOf('\r\n\r\n');
        if (headerEnd === -1) return;
        const rawHeaders = recvBuf.subarray(0, headerEnd).toString('latin1');
        recvBuf = recvBuf.subarray(headerEnd + 4);

        const statusMatch = rawHeaders.match(/^HTTP\/1\.[01]\s+(\d{3})/i);
        const statusCode = statusMatch ? Number(statusMatch[1]) : 0;
        const dateMatch = rawHeaders.match(/^Date:\s*(.+)$/im);
        const serverDate = dateMatch ? dateMatch[1].trim() : null;

        if (statusCode !== 101) {
          finishErr(new Error(`HTTP ${statusCode}`), {httpStatus: statusCode, serverDate});
          return;
        }

        upgraded = true;
        sendSynthesisPrompts();
      }
      if (upgraded) {
        drainWsFrames();
      }
    });

    socket.on('error', (err) => finishErr(err));
    socket.on('end', () => {
      if (!settled) {
        if (mp3Chunks.length > 0) finishOk();
        else finishErr(new Error('连接意外结束'));
      }
    });
  });
}

async function synthesizeEdgeBuiltIn({text, voice, pitchOffset}) {
  const tryAtTimestamp = async (unixSec) => {
    const token = generateSecMsGecV2Sync(unixSec);
    const connId = randomBytes(16).toString('hex');

    const targets = [
      {
        connectHost: 'speech.platform.bing.com',
        hostHeader: 'speech.platform.bing.com',
        pathWithQuery: `/consumer/speech/synthesize/readaloud/edge/v1?TrustedClientToken=${TRUSTED_CLIENT_TOKEN}&Sec-MS-GEC=${token}&Sec-MS-GEC-Version=${SEC_MS_GEC_VERSION}&ConnectionId=${connId}`,
      },
      {
        connectHost: 'api.msedgeservices.com',
        hostHeader: 'speech.platform.bing.com',
        pathWithQuery: `/tts/cognitiveservices/websocket/v1?Ocp-Apim-Subscription-Key=${TRUSTED_CLIENT_TOKEN}&Sec-MS-GEC=${token}&Sec-MS-GEC-Version=${SEC_MS_GEC_VERSION}&ConnectionId=${connId}`,
      },
    ];

    let lastRes = {audio: null, serverDate: null, httpStatus: 0};
    for (const target of targets) {
      try {
        const res = await synthesizeEdgeOverTls({
          ...target,
          text,
          voice,
          pitchOffset,
        });
        if (res.audio) return res;
        lastRes = res;
      } catch (err) {
        lastRes = {audio: null, serverDate: null, httpStatus: 0, err};
      }
    }
    return lastRes;
  };

  let attempt = await tryAtTimestamp(Date.now() / 1000);
  if (!attempt.audio && attempt.serverDate) {
    const parsedMs = Date.parse(attempt.serverDate);
    if (Number.isFinite(parsedMs)) {
      attempt = await tryAtTimestamp(parsedMs / 1000);
    }
  }

  if (!attempt.audio) {
    throw new Error(
      attempt.err?.message || `内置神经网络语音握手失败 (HTTP ${attempt.httpStatus})`,
    );
  }
  return {buffer: attempt.audio, contentType: 'audio/mpeg', engine: 'edge-v2'};
}

// ============================================================================
// Optional Local 4060 GPU Bridge (GPT-SoVITS port 9880 / Kokoro port 8880)
// ============================================================================

async function fetchWithTimeout(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {...options, signal: controller.signal});
  } finally {
    clearTimeout(timer);
  }
}

async function detectLocalGpuStatus(cfg) {
  // Fast 450ms loopback check so /health responds immediately
  try {
    const kokoroHealth = cfg.kokoroUrl.replace(/\/v1\/audio\/speech.*$/i, '/health');
    const r = await fetchWithTimeout(kokoroHealth, {method: 'GET'}, 450);
    if (r.ok) return {ready: true, type: 'kokoro'};
  } catch {
    // ignore
  }
  try {
    const u = new URL(cfg.gptSovitsUrl);
    const r = await fetchWithTimeout(`${u.origin}/`, {method: 'GET'}, 450);
    if (r.status < 500) return {ready: true, type: 'gpt-sovits'};
  } catch {
    // ignore
  }
  return {ready: false, type: null};
}

async function trySynthesizeLocalGpu({text, kokoroVoice, cfg}) {
  // 1. Try GPT-SoVITS v2 (port 9880) if configured or listening
  if (cfg.gptSovitsUrl) {
    try {
      const payload = {
        text,
        text_lang: cfg.gptSovitsTextLang || 'zh',
        ref_audio_path: cfg.gptSovitsRefAudioPath || undefined,
        prompt_text: cfg.gptSovitsPromptText || undefined,
        prompt_lang: cfg.gptSovitsPromptLang || 'zh',
        media_type: 'wav',
        streaming_mode: false,
      };
      const res = await fetchWithTimeout(
        cfg.gptSovitsUrl,
        {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify(payload),
        },
        12000,
      );
      if (res.ok) {
        const arr = Buffer.from(await res.arrayBuffer());
        if (arr.length > 100) {
          return {
            buffer: arr,
            contentType: res.headers.get('content-type') || 'audio/wav',
            engine: 'gpt-sovits-gpu',
          };
        }
      }
    } catch {
      // GPT-SoVITS not running -> try Kokoro next
    }
  }

  // 2. Try Kokoro-FastAPI (port 8880)
  if (cfg.kokoroUrl) {
    try {
      const res = await fetchWithTimeout(
        cfg.kokoroUrl,
        {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({
            model: 'kokoro',
            input: text,
            voice: kokoroVoice || 'zf_xiaoxiao',
            response_format: 'mp3',
          }),
        },
        10000,
      );
      if (res.ok) {
        const arr = Buffer.from(await res.arrayBuffer());
        if (arr.length > 100) {
          return {
            buffer: arr,
            contentType: res.headers.get('content-type') || 'audio/mpeg',
            engine: 'kokoro-gpu',
          };
        }
      }
    } catch {
      // Kokoro not running
    }
  }

  return null;
}

// ============================================================================
// Local QR Pairing Dashboard HTML
// ============================================================================

function renderPairingPage({cfg, tunnelUrl, gpuStatus}) {
  const pc1Link = tunnelUrl
    ? `${APP_URL}?bindSlot=pc1&url=${encodeURIComponent(tunnelUrl)}&name=${encodeURIComponent(`电脑1(${cfg.pcName})`)}`
    : '';
  const pc2Link = tunnelUrl
    ? `${APP_URL}?bindSlot=pc2&url=${encodeURIComponent(tunnelUrl)}&name=${encodeURIComponent(`电脑2(${cfg.pcName})`)}`
    : '';

  const qrPc1 = pc1Link ? renderQrSvg(pc1Link, 196) : '';
  const qrPc2 = pc2Link ? renderQrSvg(pc2Link, 196) : '';

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  ${!tunnelUrl ? '<meta http-equiv="refresh" content="2" />' : ''}
  <title>清韵听书 · 电脑后端扫码配对台 (${cfg.pcName})</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Microsoft YaHei", sans-serif; background: #FAF8F3; color: #1F1D1A; margin: 0; padding: 24px 16px; }
    .wrap { max-width: 720px; margin: 0 auto; }
    .card { background: #FFF; border: 1px solid #E5DFD2; border-radius: 20px; padding: 24px; box-shadow: 0 8px 24px rgba(0,0,0,0.05); margin-bottom: 18px; }
    .pill { display: inline-block; padding: 4px 10px; border-radius: 999px; font-size: 12px; font-weight: 600; margin-right: 8px; }
    .ok { background: #E7F5EC; color: #176B3A; }
    .wait { background: #FEF3C7; color: #92400E; }
    h1 { font-size: 21px; margin: 12px 0 6px; }
    p { font-size: 14px; color: #5C574F; line-height: 1.6; margin: 6px 0; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 16px; margin-top: 16px; }
    .qr-box { border: 1.5px solid #E5DFD2; border-radius: 16px; padding: 18px; text-align: center; background: #FAF8F3; }
    .qr-box h3 { margin: 0 0 6px; font-size: 16px; color: #8C4A32; }
    .qr-svg { display: inline-block; padding: 10px; background: #FFF; border-radius: 12px; border: 1px solid #E5DFD2; margin: 10px 0; }
    .url-bar { background: #F2EFE7; padding: 10px 12px; border-radius: 10px; font-family: Consolas, monospace; font-size: 13px; word-break: break-all; margin-top: 10px; }
    button { background: #8C4A32; color: #FFF; border: none; border-radius: 10px; padding: 10px 16px; font-size: 13px; font-weight: 600; cursor: pointer; }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="card">
      <div>
        <span class="pill ok">🟢 本机语音服务运行中 (端口 ${PORT})</span>
        <span class="pill ${gpuStatus.ready ? 'ok' : 'wait'}">
          ${gpuStatus.ready ? `🚀 显卡模型已就绪 (${gpuStatus.type})` : '⚡ 内置极速晓晓女声已就绪 (免装显卡模型)'}
        </span>
      </div>
      <h1>清韵听书 · Windows 双电脑一键后端 (${cfg.pcName})</h1>
      <p>保持黑色的命令行窗口不要关闭。拿起 <strong>iPhone 原生相机</strong> 直接扫描下方对应二维码，Safari 会自动打开清韵听书并完成绑定，<strong>全程零手输网址！</strong></p>

      ${
        tunnelUrl
          ? `<div class="url-bar">当前公网 HTTPS 安全隧道（Wi-Fi 与出门 5G 均可用）：<strong>${tunnelUrl}</strong></div>
             <div class="grid">
               <div class="qr-box">
                 <h3>📱 扫码绑定为【电脑 1（主力机）】</h3>
                 <p style="font-size:12px;">推荐你的 4060 主力电脑扫这一个</p>
                 <div class="qr-svg">${qrPc1}</div>
               </div>
               <div class="qr-box">
                 <h3>📱 扫码绑定为【电脑 2（备用机）】</h3>
                 <p style="font-size:12px;">第二台备用电脑扫这一个，两台可一键切换</p>
                 <div class="qr-svg">${qrPc2}</div>
               </div>
             </div>`
          : `<div class="url-bar" style="color:#92400E;">⏳ 正在为你自动分配免费 HTTPS 公网隧道，页面每 2 秒自动刷新（若仅本机调试可使用 http://127.0.0.1:${PORT}）…</div>`
      }

      <div style="margin-top: 18px; display: flex; align-items: center; gap: 12px;">
        <button onclick="const a = new Audio('/tts?text=' + encodeURIComponent('你好呀，电脑一键后端已经连接成功，现在可以流畅听完五万字长文啦。')); a.play();">
          🔊 点此在本机试听一句
        </button>
        <span style="font-size:12px;color:#847D73;">听到女声即代表本机合成 100% 正常</span>
      </div>
    </div>
  </div>
</body>
</html>`;
}

// ============================================================================
// HTTP Server Entrypoint
// ============================================================================

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 512 * 1024) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf-8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

export function startPcServer(port = PORT) {
  const server = createServer(async (req, res) => {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, CORS_HEADERS);
      res.end();
      return;
    }

    const cfg = loadConfig();
    const url = new URL(req.url || '/', `http://127.0.0.1:${port}`);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    if (req.method === 'GET' && path === '/health') {
      const gpu = await detectLocalGpuStatus(cfg);
      res.writeHead(200, {...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8'});
      res.end(
        JSON.stringify({
          ok: true,
          name: cfg.pcName,
          engine: gpu.ready ? `${gpu.type}+edge-v2` : 'edge-v2',
          gpuReady: gpu.ready,
        }),
      );
      return;
    }

    if (req.method === 'GET' && path === '/') {
      const tunnelUrl = detectTunnelUrl(cfg);
      const gpuStatus = await detectLocalGpuStatus(cfg);
      const html = renderPairingPage({cfg, tunnelUrl, gpuStatus});
      res.writeHead(200, {...CORS_HEADERS, 'Content-Type': 'text/html; charset=utf-8'});
      res.end(html);
      return;
    }

    if (path === '/tts' || path === '/api/tts' || path === '/v1/audio/speech') {
      try {
        let text = '';
        let rawVoice = 'zh-CN-XiaoxiaoNeural';
        let kokoroVoice = 'zf_xiaoxiao';
        let pitchOffset = 0;
        let enginePref = 'auto';

        if (req.method === 'GET') {
          text = (url.searchParams.get('text') || '').trim();
          rawVoice = url.searchParams.get('voice') || rawVoice;
          enginePref = url.searchParams.get('engine') || 'auto';
        } else {
          const body = await readJsonBody(req);
          text = String(body.text || body.input || '').trim();
          rawVoice = String(body.voice || rawVoice);
          kokoroVoice = String(body.kokoroVoice || kokoroVoice);
          pitchOffset = Number(body.pitchOffset || 0);
          enginePref = String(body.engine || 'auto');
        }

        if (!text) {
          res.writeHead(400, {...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8'});
          res.end(JSON.stringify({error: '缺少朗读正文 text'}));
          return;
        }

        const clippedText = text.slice(0, 1500);
        let result = null;

        // Prefer 4060 local GPU when engine is 'gpu' or 'auto'
        if (enginePref === 'gpu' || enginePref === 'auto') {
          result = await trySynthesizeLocalGpu({
            text: clippedText,
            kokoroVoice,
            cfg,
          });
          if (!result && enginePref === 'gpu') {
            throw new Error(
              '本机尚未启动 GPT-SoVITS(9880) 或 Kokoro(8880) 显卡服务，请在设置中改为「智能自动」或先打开显卡模型',
            );
          }
        }

        if (!result) {
          result = await synthesizeEdgeBuiltIn({
            text: clippedText,
            voice: normalizeEdgeVoice(rawVoice),
            pitchOffset,
          });
        }

        res.writeHead(200, {
          ...CORS_HEADERS,
          'Content-Type': result.contentType,
          'X-Qingyun-Engine': result.engine,
          'Cache-Control': 'public, max-age=3600',
        });
        res.end(result.buffer);
      } catch (err) {
        res.writeHead(502, {...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8'});
        res.end(
          JSON.stringify({
            error: err instanceof Error ? err.message : '电脑端语音合成失败',
          }),
        );
      }
      return;
    }

    res.writeHead(404, {...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8'});
    res.end(JSON.stringify({error: 'Not Found'}));
  });

  server.listen(port, '127.0.0.1', () => {
    console.log(`\n========================================================`);
    console.log(`  清韵听书 · 电脑端语音服务已启动: http://127.0.0.1:${port}`);
    console.log(`  请在弹出的浏览器页面中用 iPhone 相机扫码一键绑定！`);
    console.log(`========================================================\n`);
  });

  return server;
}

// Run immediately when executed directly via `node server.mjs`
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  startPcServer();
}
