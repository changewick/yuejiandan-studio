/**
 * 清韵听书 — 24h 零密钥免费云端语音后端 (Cloudflare Worker 单文件版)
 *
 * 特点：
 * 1. 100% 零 API Key：无需填入任何 Google / OpenAI / Azure 密钥，无密钥泄露风险。
 * 2. 免费每天 100,000 次请求额度（Cloudflare 官方免费层，无需绑信用卡）。
 * 3. 原生支持 2026 最新 Edge Neural v2 (Sec-MS-GEC v2 CS64-SHA256 + 时钟偏移校准)，
 *    返回高音质轻量 MP3 (~30KB/段)，iPhone Safari 5G / Wi-Fi 秒开不断线。
 * 4. 部署后在手机浏览器打开 Worker 网址，点页面上的「一键绑定到清韵听书」即可自动填入！
 */

const CHROMIUM_FULL_VERSION = '143.0.3650.75';
const CHROMIUM_MAJOR = '143';
const SEC_MS_GEC_VERSION = `2-${CHROMIUM_FULL_VERSION}`;
const TRUSTED_CLIENT_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4';
const WINDOWS_FILE_TIME_EPOCH = 11644473600n;
const OUTPUT_FORMAT = 'audio-24khz-48kbitrate-mono-mp3';
const APP_URL = 'https://changewick.github.io/yuejiandan-studio/';

const DRM_PREFIX_TEXT = 'Copyright (C) Microsoft Corporation. All rights reserved.';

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

const mul = Math.imul;
const rol16 = (x) => ((x << 16) | (x >>> 16)) >>> 0;

function readUInt32LE(bytes, offset) {
  return (
    (bytes[offset] |
      (bytes[offset + 1] << 8) |
      (bytes[offset + 2] << 16) |
      (bytes[offset + 3] << 24)) >>>
    0
  );
}

function writeUInt32LE(bytes, value, offset) {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >>> 8) & 0xff;
  bytes[offset + 2] = (value >>> 16) & 0xff;
  bytes[offset + 3] = (value >>> 24) & 0xff;
}

function toUpperHex(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out.toUpperCase();
}

function randomHex(byteLength) {
  const buf = new Uint8Array(byteLength);
  crypto.getRandomValues(buf);
  return toUpperHex(buf);
}

export function cs64Digest(dataBytes, shaBytes) {
  const keyA = (readUInt32LE(shaBytes, 0) | 1) >>> 0;
  const keyB = (readUInt32LE(shaBytes, 4) | 1) >>> 0;

  const factors = [mul(keyA, 0x82893933) >>> 0, mul(keyB, 0x82893933) >>> 0];
  const terms = CS64_COEFFICIENTS.map(([c], i) => mul(c, factors[i % 2]) >>> 0);
  const offsets = CS64_COEFFICIENTS.map(([, o]) => o >>> 0);

  const paddedLen = Math.ceil((dataBytes.length + 1) / 8) * 8;
  const padded = new Uint8Array(paddedLen);
  padded.set(dataBytes, 1);

  for (let i = 0; i < paddedLen / 4; i++) {
    const word = readUInt32LE(padded, i * 4);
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

  const result = new Uint8Array(8);
  writeUInt32LE(result, (swapLast ^ state) >>> 0, 0);
  writeUInt32LE(result, (swapAcc ^ acc) >>> 0, 4);
  return result;
}

export async function generateSecMsGecV2(unixSeconds = Date.now() / 1000) {
  const epochSeconds = BigInt(Math.floor(unixSeconds)) + WINDOWS_FILE_TIME_EPOCH;
  const roundedSeconds = epochSeconds - (epochSeconds % 300n);
  const ticks = roundedSeconds * 10000000n;

  const encoder = new TextEncoder();
  const prefixBytes = encoder.encode(DRM_PREFIX_TEXT);
  const dataBytes = encoder.encode(`${ticks}${TRUSTED_CLIENT_TOKEN}`);

  const combined = new Uint8Array(prefixBytes.length + dataBytes.length);
  combined.set(prefixBytes, 0);
  combined.set(dataBytes, prefixBytes.length);

  const shaBuffer = await crypto.subtle.digest('SHA-256', combined);
  const shaBytes = new Uint8Array(shaBuffer);
  const cs64Bytes = cs64Digest(dataBytes, shaBytes);

  return `${toUpperHex(cs64Bytes)}-${toUpperHex(shaBytes)}`;
}

function escapeXml(text) {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

const VOICE_MAP = {
  zf_xiaoxiao: 'zh-CN-XiaoxiaoNeural',
  zf_xiaoyi: 'zh-CN-XiaoyiNeural',
  zf_xiaoni: 'zh-CN-XiaomengNeural',
};

function normalizeVoice(rawVoice) {
  if (!rawVoice || typeof rawVoice !== 'string') return 'zh-CN-XiaoxiaoNeural';
  const trimmed = rawVoice.trim();
  if (VOICE_MAP[trimmed]) return VOICE_MAP[trimmed];
  if (/^[a-z]{2}-[A-Z]{2}-.+Neural$/i.test(trimmed)) return trimmed;
  return 'zh-CN-XiaoxiaoNeural';
}

function buildPitchHz(pitchOffset) {
  const n = Number(pitchOffset) || 0;
  if (n === 0) return '+0Hz';
  const hz = Math.round(n * 4);
  return hz > 0 ? `+${hz}Hz` : `${hz}Hz`;
}

async function openEdgeWebSocket(unixSeconds) {
  const gecToken = await generateSecMsGecV2(unixSeconds);
  const connId = randomHex(16).toLowerCase();
  const muid = randomHex(16);

  const endpoints = [
    `https://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1?TrustedClientToken=${TRUSTED_CLIENT_TOKEN}&Sec-MS-GEC=${gecToken}&Sec-MS-GEC-Version=${SEC_MS_GEC_VERSION}&ConnectionId=${connId}`,
    `https://api.msedgeservices.com/tts/cognitiveservices/websocket/v1?Ocp-Apim-Subscription-Key=${TRUSTED_CLIENT_TOKEN}&Sec-MS-GEC=${gecToken}&Sec-MS-GEC-Version=${SEC_MS_GEC_VERSION}&ConnectionId=${connId}`,
  ];

  let lastStatus = 0;
  let serverDateHeader = null;

  for (const url of endpoints) {
    const resp = await fetch(url, {
      headers: {
        Upgrade: 'websocket',
        Pragma: 'no-cache',
        'Cache-Control': 'no-cache',
        Origin: 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold',
        'User-Agent': `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROMIUM_MAJOR}.0.0.0 Safari/537.36 Edg/${CHROMIUM_MAJOR}.0.0.0`,
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        Cookie: `muid=${muid};`,
      },
    });

    if (resp.status === 101 && resp.webSocket) {
      return {ws: resp.webSocket, serverDateHeader: null, status: 101};
    }

    lastStatus = resp.status;
    serverDateHeader = resp.headers.get('date') || serverDateHeader;
  }

  return {ws: null, serverDateHeader, status: lastStatus};
}

async function synthesizeEdgeMp3({text, voice, pitchOffset}) {
  let attempt = await openEdgeWebSocket(Date.now() / 1000);

  // Automatic clock-skew calibration if Microsoft server Date differs
  if (!attempt.ws && attempt.serverDateHeader) {
    const parsedMs = Date.parse(attempt.serverDateHeader);
    if (Number.isFinite(parsedMs)) {
      attempt = await openEdgeWebSocket(parsedMs / 1000);
    }
  }

  if (!attempt.ws) {
    throw new Error(`语音通道握手失败 (HTTP ${attempt.status})`);
  }

  const ws = attempt.ws;
  ws.accept();

  const lang = voice.startsWith('zh-HK') ? 'zh-HK' : 'zh-CN';
  const pitch = buildPitchHz(pitchOffset);
  const requestId = randomHex(16).toLowerCase();

  return new Promise((resolve, reject) => {
    const audioChunks = [];
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try {
          ws.close();
        } catch {
          // ignore
        }
        reject(new Error('云端语音合成超时'));
      }
    }, 12000);

    const finishOk = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        ws.close();
      } catch {
        // ignore
      }
      const totalBytes = audioChunks.reduce((acc, c) => acc + c.byteLength, 0);
      if (totalBytes === 0) {
        reject(new Error('未收到有效音频帧'));
        return;
      }
      const merged = new Uint8Array(totalBytes);
      let offset = 0;
      for (const chunk of audioChunks) {
        merged.set(chunk, offset);
        offset += chunk.byteLength;
      }
      resolve(merged);
    };

    const finishErr = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        ws.close();
      } catch {
        // ignore
      }
      reject(err);
    };

    ws.addEventListener('message', (event) => {
      if (typeof event.data === 'string') {
        if (event.data.includes('Path:turn.end')) {
          finishOk();
        }
      } else if (event.data instanceof ArrayBuffer) {
        const view = new DataView(event.data);
        if (event.data.byteLength >= 2) {
          const headerLen = view.getUint16(0, false);
          const audioStart = 2 + headerLen;
          if (audioStart < event.data.byteLength) {
            audioChunks.push(new Uint8Array(event.data, audioStart));
          }
        }
      }
    });

    ws.addEventListener('error', () => {
      finishErr(new Error('语音流连接中断'));
    });

    ws.addEventListener('close', () => {
      if (!settled) {
        if (audioChunks.length > 0) {
          finishOk();
        } else {
          finishErr(new Error('语音流提前关闭'));
        }
      }
    });

    ws.send(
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
        }),
    );

    const ssml =
      `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xmlns:mstts="https://www.w3.org/2001/mstts" xml:lang="${lang}">` +
      `<voice name="${voice}">` +
      `<prosody rate="+0%" pitch="${pitch}" volume="+0%">${escapeXml(text)}</prosody>` +
      `</voice></speak>`;

    ws.send(
      `X-RequestId:${requestId}\r\nContent-Type:application/ssml+xml\r\nPath:ssml\r\n\r\n${ssml}`,
    );
  });
}

function renderLandingHtml(origin) {
  const encodedOrigin = encodeURIComponent(origin);
  const encodedName = encodeURIComponent('24h 免费云端');
  const bindBackupLink = `${APP_URL}?bindLocal=${encodedOrigin}&slot=pc2&name=${encodedName}`;
  const bindPrimaryLink = `${APP_URL}?bindLocal=${encodedOrigin}&slot=pc1&name=${encodedName}`;
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>清韵听书 · 24h 免费云端语音节点</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif; background: #FAF8F3; color: #1F1D1A; margin: 0; padding: 28px 18px; }
    .card { max-width: 460px; margin: 24px auto; background: #FFF; border: 1px solid #E5DFD2; border-radius: 20px; padding: 24px; box-shadow: 0 8px 24px rgba(0,0,0,0.05); }
    .badge { display: inline-block; background: #E7F5EC; color: #176B3A; font-size: 12px; font-weight: 600; padding: 4px 10px; border-radius: 999px; }
    h1 { font-size: 20px; margin: 12px 0 8px; }
    p { font-size: 14px; color: #5C574F; line-height: 1.6; }
    .url-box { background: #F2EFE7; padding: 10px 12px; border-radius: 12px; font-family: monospace; font-size: 12px; word-break: break-all; margin: 14px 0; }
    .btn { display: block; text-align: center; background: #8C4A32; color: #FAF8F3; text-decoration: none; font-weight: 600; font-size: 15px; padding: 14px 16px; border-radius: 14px; margin-top: 16px; }
    .btn.sec { background: #EFE9DD; color: #1F1D1A; font-size: 13px; padding: 11px 14px; margin-top: 10px; }
  </style>
</head>
<body>
  <div class="card">
    <span class="badge">🟢 24h 云端节点运行中</span>
    <h1>清韵听书 · 零密钥云端语音后端</h1>
    <p>本节点无需任何 API Key，全天 24 小时在线，两台电脑关机时也能无限畅听万字长文。</p>
    <div class="url-box">${origin}</div>
    <a class="btn" href="${bindBackupLink}">📱 一键绑定到「清韵听书」（备用节点 · 电脑 2）</a>
    <a class="btn sec" href="${bindPrimaryLink}">📱 绑定为主力节点（电脑 1）</a>
  </div>
</body>
</html>`;
}

export default {
  async fetch(request) {
    if (request.method === 'OPTIONS') {
      return new Response(null, {status: 204, headers: CORS_HEADERS});
    }

    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    if (request.method === 'GET' && path === '/health') {
      return new Response(
        JSON.stringify({
          ok: true,
          engine: 'edge-v2-cloud',
          name: '24h 免费云端后端',
        }),
        {
          status: 200,
          headers: {...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8'},
        },
      );
    }

    if (request.method === 'GET' && path === '/') {
      return new Response(renderLandingHtml(url.origin), {
        status: 200,
        headers: {...CORS_HEADERS, 'Content-Type': 'text/html; charset=utf-8'},
      });
    }

    if (
      path === '/tts' ||
      path === '/api/tts' ||
      path === '/v1/audio/speech'
    ) {
      try {
        let text = '';
        let rawVoice = 'zh-CN-XiaoxiaoNeural';
        let pitchOffset = 0;

        if (request.method === 'GET') {
          text = (url.searchParams.get('text') || '').trim();
          rawVoice = url.searchParams.get('voice') || rawVoice;
        } else {
          const body = await request.json();
          text = String(body.text || body.input || '').trim();
          rawVoice = String(body.voice || rawVoice);
          pitchOffset = Number(body.pitchOffset || 0);
        }

        if (!text) {
          return new Response(JSON.stringify({error: '缺少要朗读的文本 text'}), {
            status: 400,
            headers: {...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8'},
          });
        }

        const voice = normalizeVoice(rawVoice);
        const mp3Bytes = await synthesizeEdgeMp3({
          text: text.slice(0, 1500),
          voice,
          pitchOffset,
        });

        return new Response(mp3Bytes, {
          status: 200,
          headers: {
            ...CORS_HEADERS,
            'Content-Type': 'audio/mpeg',
            'Cache-Control': 'public, max-age=3600',
          },
        });
      } catch (err) {
        return new Response(
          JSON.stringify({
            error: err instanceof Error ? err.message : '云端语音合成失败',
          }),
          {
            status: 502,
            headers: {...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8'},
          },
        );
      }
    }

    return new Response(JSON.stringify({error: 'Not Found'}), {
      status: 404,
      headers: {...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8'},
    });
  },
};
