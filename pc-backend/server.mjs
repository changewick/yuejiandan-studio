/**
 * 清韵听书 — Windows 电脑全能语音后端 (Tailscale 永久 HTTPS + Gemini 代理预合成 + 4060 GPU + 晓晓兜底)
 *
 * 核心能力（100% 零 npm 依赖，Node 18/20/22/24 直接运行）：
 * 1. 可视化网页配置台 (http://127.0.0.1:8788)：直接在浏览器里填 Gemini Key、本机梯子代理端口、
 *    4060 GPT-SoVITS 路径和 Tailscale HTTPS 网址，自动保存到本机 config.json（绝不上传云端）。
 * 2. 零依赖 HTTP CONNECT 代理隧道：自动支持 Clash / v2ray 等本机代理 (如 http://127.0.0.1:7897 / 7890)
 *    直连 Google Gemini TTS，手机无需翻墙也能飞速听 Gemini。
 * 3. 硬盘永久音频缓存 (pc-backend/cache/) + 后台整篇预合成队列 (POST /prefetch)：
 *    你听第 1 段时，电脑在后台把后面几十段提前合成存入硬盘，手机切段毫秒秒开、零等待！
 * 4. 三级无感自动接力：
 *    Gemini 3.8 Flash-Lite (多模型 429 自动轮换) ➔ 本地 4060 GPT-SoVITS / Kokoro ➔ 内置 Edge 晓晓兜底。
 */

import {exec} from 'node:child_process';
import {createHash, randomBytes} from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import http, {createServer} from 'node:http';
import https from 'node:https';
import net from 'node:net';
import {hostname, platform} from 'node:os';
import {basename, dirname, join} from 'node:path';
import tls from 'node:tls';
import {fileURLToPath} from 'node:url';
import {renderQrSvg} from './qr.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const CONFIG_PATH = join(__dirname, 'config.json');
const CACHE_DIR = join(__dirname, 'cache');
const DEFAULT_PORT = Number(process.env.PORT || 8788);
const APP_URL = 'https://changewick.github.io/yuejiandan-studio/';

const GEMINI_API_HOST = 'generativelanguage.googleapis.com';
const DEFAULT_GEMINI_STYLE = '年轻温柔、自然松弛的现代中文女声，语速适中，避免播音腔';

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
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Gemini-Api-Key',
  'Access-Control-Expose-Headers': 'X-Qingyun-Engine, X-Qingyun-Gemini-Error',
  'Access-Control-Max-Age': '86400',
};

const DEFAULT_CONFIG = {
  pcName: hostname() || '我的Windows电脑',
  tailscaleUrl: '',
  geminiApiKey: '',
  geminiModel: 'gemini-3.8-flash-lite-tts',
  geminiVoice: 'Leda',
  geminiStylePrompt: DEFAULT_GEMINI_STYLE,
  httpProxy: '', // e.g. http://127.0.0.1:7897 or 127.0.0.1:7890
  gptSovitsUrl: 'http://127.0.0.1:9880/tts',
  gptSovitsRefAudioPath: '',
  gptSovitsPromptText: '',
  gptSovitsPromptLang: 'zh',
  gptSovitsTextLang: 'zh',
  kokoroUrl: 'http://127.0.0.1:8880/v1/audio/speech',
  enableEdgeFallback: true,
};

let detectedTailscaleUrl = '';
const geminiCooldownUntil = new Map(); // model -> epoch ms
const inFlightSynth = new Map(); // cacheHash -> Promise
const localGpuSkipUntil = new Map(); // url -> epoch ms (60s negative cache)
let cachedGpuStatus = {value: null, expiresAt: 0};
let lastGeminiErrorMessage = '';
let activeForegroundTts = 0;

// Background whole-article prefetch queue
const prefetchQueue = [];
const prefetchQueuedKeys = new Set();
let prefetchRunning = false;
let prefetchCompletedCount = 0;

export function normalizeProxyUrl(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';

  let candidate = trimmed;
  if (/^:?\d{2,5}$/.test(candidate)) {
    candidate = `http://127.0.0.1:${candidate.replace(/^:/, '')}`;
  } else if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(candidate)) {
    if (!/^https?:\/\//i.test(candidate)) {
      return '';
    }
  } else {
    candidate = `http://${candidate}`;
  }

  candidate = candidate.replace(/\/+$/, '');
  try {
    const u = new URL(candidate);
    if ((u.protocol !== 'http:' && u.protocol !== 'https:') || !u.hostname) {
      return '';
    }
    if (u.username || u.password) {
      return u.href.replace(/\/+$/, '');
    }
    return u.origin;
  } catch {
    return '';
  }
}

function ensureCacheDir() {
  if (!existsSync(CACHE_DIR)) {
    mkdirSync(CACHE_DIR, {recursive: true});
  }
}

export function loadConfig() {
  if (!existsSync(CONFIG_PATH)) {
    return {...DEFAULT_CONFIG};
  }
  try {
    const parsed = JSON.parse(readFileSync(CONFIG_PATH, 'utf-8'));
    const merged = {...DEFAULT_CONFIG, ...parsed};
    if (typeof merged.httpProxy === 'string') {
      merged.httpProxy = normalizeProxyUrl(merged.httpProxy);
    }
    return merged;
  } catch {
    return {...DEFAULT_CONFIG};
  }
}

function saveConfig(patch) {
  const current = loadConfig();
  const next = {...current, ...patch};
  if (typeof next.tailscaleUrl === 'string') {
    next.tailscaleUrl = next.tailscaleUrl.trim().replace(/\/+$/, '');
  }
  if (typeof next.httpProxy === 'string') {
    next.httpProxy = normalizeProxyUrl(next.httpProxy);
  }
  if (typeof next.geminiApiKey === 'string') {
    next.geminiApiKey = next.geminiApiKey.trim();
  }
  writeFileSync(CONFIG_PATH, JSON.stringify(next, null, 2), 'utf-8');
  geminiCooldownUntil.clear();
  localGpuSkipUntil.clear();
  cachedGpuStatus = {value: null, expiresAt: 0};
  lastGeminiErrorMessage = '';
  return next;
}

function openLocalBrowser(targetUrl) {
  if (platform() === 'win32') {
    exec(`start "" "${targetUrl}"`);
  } else if (platform() === 'darwin') {
    exec(`open "${targetUrl}"`);
  }
}

function probeTailscaleDomain() {
  return new Promise((resolve) => {
    exec('tailscale status --json', {timeout: 3000}, (err, stdout) => {
      if (err || !stdout) {
        resolve('');
        return;
      }
      try {
        const data = JSON.parse(stdout);
        const dnsName = String(data?.Self?.DNSName || '').replace(/\.$/, '');
        if (dnsName) {
          detectedTailscaleUrl = `https://${dnsName}`;
          resolve(detectedTailscaleUrl);
          return;
        }
      } catch {
        // ignore
      }
      resolve('');
    });
  });
}

// ============================================================================
// Disk Cache Helpers (pc-backend/cache/)
// ============================================================================

function computeCacheHash({text, voice, model, style, modeHint}) {
  return createHash('sha256')
    .update(`${modeHint}|${model}|${voice}|${style}|${text}`)
    .digest('hex')
    .slice(0, 32);
}

function readDiskCache(hash) {
  ensureCacheDir();
  for (const ext of ['wav', 'mp3']) {
    const p = join(CACHE_DIR, `${hash}.${ext}`);
    if (existsSync(p)) {
      try {
        const buf = readFileSync(p);
        if (buf.length > 100) {
          return {
            buffer: buf,
            contentType: ext === 'mp3' ? 'audio/mpeg' : 'audio/wav',
            engine: 'disk-cache',
          };
        }
      } catch {
        // ignore
      }
    }
  }
  return null;
}

function writeDiskCache(hash, buffer, contentType) {
  try {
    ensureCacheDir();
    const ext = contentType.includes('mpeg') ? 'mp3' : 'wav';
    writeFileSync(join(CACHE_DIR, `${hash}.${ext}`), buffer);
  } catch {
    // ignore disk write errors
  }
}

function getDiskCacheStats() {
  ensureCacheDir();
  try {
    const files = readdirSync(CACHE_DIR).filter((f) => f.endsWith('.wav') || f.endsWith('.mp3'));
    let bytes = 0;
    for (const f of files) {
      try {
        bytes += statSync(join(CACHE_DIR, f)).size;
      } catch {
        // ignore
      }
    }
    return {count: files.length, bytes};
  } catch {
    return {count: 0, bytes: 0};
  }
}

function clearDiskCache() {
  ensureCacheDir();
  try {
    for (const f of readdirSync(CACHE_DIR)) {
      if (f.endsWith('.wav') || f.endsWith('.mp3')) {
        unlinkSync(join(CACHE_DIR, f));
      }
    }
  } catch {
    // ignore
  }
}

// ============================================================================
// Zero-Dependency HTTP/HTTPS Client with Native HTTP CONNECT Proxy Support
// Works seamlessly with Clash (7897 / 7890) & v2ray (10809 / 10808)
// ============================================================================

export function openProxyTunnel(proxyUrlStr, targetHost, targetPort, timeoutMs = 3500) {
  return new Promise((resolve, reject) => {
    const normalized = normalizeProxyUrl(proxyUrlStr);
    if (!normalized) {
      reject(new Error(`本机代理地址格式无效：${proxyUrlStr}`));
      return;
    }

    const proxyUrl = new URL(normalized);
    const socket = net.connect({
      host: proxyUrl.hostname,
      port: Number(proxyUrl.port) || 80,
    });

    let settled = false;
    let buf = Buffer.alloc(0);

    const cleanup = () => {
      clearTimeout(timer);
      socket.off('connect', onConnect);
      socket.off('data', onData);
      socket.off('error', onError);
      socket.off('close', onClose);
    };

    const fail = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (!socket.destroyed) socket.destroy();
      reject(err);
    };

    const timer = setTimeout(() => {
      fail(new Error(`连接本机代理 ${normalized} 超时`));
    }, timeoutMs);

    const onConnect = () => {
      const reqLines = [
        `CONNECT ${targetHost}:${targetPort} HTTP/1.1`,
        `Host: ${targetHost}:${targetPort}`,
        'Proxy-Connection: Keep-Alive',
      ];
      if (proxyUrl.username || proxyUrl.password) {
        const creds = `${decodeURIComponent(proxyUrl.username)}:${decodeURIComponent(proxyUrl.password)}`;
        reqLines.push(`Proxy-Authorization: Basic ${Buffer.from(creds).toString('base64')}`);
      }
      socket.write(`${reqLines.join('\r\n')}\r\n\r\n`);
    };

    const onData = (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (buf.length > 16384) {
        fail(new Error(`本机代理响应头过大`));
        return;
      }
      const headerEnd = buf.indexOf('\r\n\r\n');
      if (headerEnd === -1) return;

      const headerText = buf.subarray(0, headerEnd).toString('latin1');
      const statusMatch = headerText.match(/^HTTP\/1\.[01]\s+(\d{3})/i);
      const statusCode = Number(statusMatch?.[1] || 0);
      if (statusCode !== 200) {
        fail(new Error(`本机代理拒绝隧道 (HTTP ${statusCode})`));
        return;
      }

      if (settled) return;
      settled = true;
      cleanup();

      const extra = buf.subarray(headerEnd + 4);
      if (extra.length > 0) {
        socket.pause();
        socket.unshift(extra);
      }
      resolve(socket);
    };

    const onError = (err) => {
      fail(new Error(`无法连接本机代理 ${normalized}：${err.message}`));
    };

    const onClose = () => {
      fail(new Error(`本机代理 ${normalized} 意外断开`));
    };

    socket.on('connect', onConnect);
    socket.on('data', onData);
    socket.on('error', onError);
    socket.on('close', onClose);
  });
}

export function decodeChunkedBuffer(rawBuf) {
  const out = [];
  let offset = 0;

  while (offset < rawBuf.length) {
    const lineEnd = rawBuf.indexOf('\r\n', offset);
    if (lineEnd === -1) {
      return {done: false, buffer: Buffer.concat(out)};
    }
    const sizeLine = rawBuf.subarray(offset, lineEnd).toString('ascii').split(';')[0].trim();
    if (!sizeLine) {
      offset = lineEnd + 2;
      continue;
    }
    const chunkSize = Number.parseInt(sizeLine, 16);
    if (!Number.isFinite(chunkSize) || chunkSize < 0) {
      return {done: true, buffer: Buffer.concat(out)};
    }
    if (chunkSize === 0) {
      const trailerEnd = rawBuf.indexOf('\r\n', lineEnd + 2);
      if (trailerEnd === -1 && rawBuf.length < lineEnd + 4) {
        return {done: false, buffer: Buffer.concat(out)};
      }
      return {done: true, buffer: Buffer.concat(out)};
    }

    const dataStart = lineEnd + 2;
    const dataEnd = dataStart + chunkSize;
    if (dataEnd + 2 > rawBuf.length) {
      return {done: false, buffer: Buffer.concat(out)};
    }
    out.push(rawBuf.subarray(dataStart, dataEnd));
    offset = dataEnd + 2;
  }

  return {done: false, buffer: Buffer.concat(out)};
}

async function httpsRequestOverTunnel({
  u,
  method,
  reqHeaders,
  bodyBuf,
  timeoutMs,
  proxyUrl,
  tlsOptions,
}) {
  const startedAt = Date.now();
  const tunnelSocket = await openProxyTunnel(
    proxyUrl,
    u.hostname,
    Number(u.port) || 443,
    Math.min(timeoutMs, 3500),
  );
  const remainingMs = Math.max(500, timeoutMs - (Date.now() - startedAt));

  return new Promise((resolve, reject) => {
    const connectOpts = {
      socket: tunnelSocket,
      ...(net.isIP(u.hostname) ? {} : {servername: u.hostname}),
      ...(tlsOptions || {}),
    };
    const tlsSocket = tls.connect(connectOpts);

    let settled = false;
    let headersParsed = false;
    let status = 0;
    let parsedHeaders = {};
    let recvBuf = Buffer.alloc(0);

    const cleanup = () => {
      clearTimeout(overallTimer);
    };

    const finishOk = (buffer) => {
      if (settled) return;
      settled = true;
      cleanup();
      try {
        tlsSocket.end();
      } catch {
        // ignore
      }
      resolve({status, headers: parsedHeaders, buffer});
    };

    const finishErr = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (!tlsSocket.destroyed) tlsSocket.destroy();
      if (!tunnelSocket.destroyed) tunnelSocket.destroy();
      reject(err);
    };

    const overallTimer = setTimeout(() => {
      finishErr(new Error('请求超时'));
    }, remainingMs);

    const headerLines = [
      `${method} ${u.pathname}${u.search} HTTP/1.1`,
      `Host: ${u.port ? `${u.hostname}:${u.port}` : u.hostname}`,
      'Connection: close',
      'Accept-Encoding: identity',
    ];
    if (bodyBuf) {
      headerLines.push(`Content-Length: ${bodyBuf.length}`);
    }
    const reserved = new Set(['host', 'connection', 'accept-encoding', 'content-length']);
    for (const [k, v] of Object.entries(reqHeaders || {})) {
      if (v === undefined || v === null) continue;
      if (reserved.has(k.toLowerCase())) continue;
      headerLines.push(`${k}: ${v}`);
    }

    tlsSocket.once('secureConnect', () => {
      tlsSocket.write(Buffer.from(`${headerLines.join('\r\n')}\r\n\r\n`, 'latin1'));
      if (bodyBuf && bodyBuf.length > 0) {
        tlsSocket.write(bodyBuf);
      }
    });

    tlsSocket.on('data', (chunk) => {
      if (settled) return;
      recvBuf = Buffer.concat([recvBuf, chunk]);

      if (!headersParsed) {
        const headerEnd = recvBuf.indexOf('\r\n\r\n');
        if (headerEnd === -1) return;
        const headerText = recvBuf.subarray(0, headerEnd).toString('latin1');
        recvBuf = recvBuf.subarray(headerEnd + 4);
        const lines = headerText.split('\r\n');
        status = Number(lines[0]?.match(/^HTTP\/1\.[01]\s+(\d{3})/i)?.[1] || 0);
        parsedHeaders = {};
        for (let i = 1; i < lines.length; i += 1) {
          const idx = lines[i].indexOf(':');
          if (idx > 0) {
            const key = lines[i].slice(0, idx).trim().toLowerCase();
            const val = lines[i].slice(idx + 1).trim();
            parsedHeaders[key] = parsedHeaders[key] ? `${parsedHeaders[key]}, ${val}` : val;
          }
        }
        headersParsed = true;
      }

      const te = String(parsedHeaders['transfer-encoding'] || '').toLowerCase();
      if (te.includes('chunked')) {
        const decoded = decodeChunkedBuffer(recvBuf);
        if (decoded.done) {
          finishOk(decoded.buffer);
        }
        return;
      }

      const clRaw = parsedHeaders['content-length'];
      if (clRaw !== undefined && Number.isFinite(Number(clRaw))) {
        const expectedLen = Math.max(0, Number(clRaw));
        if (recvBuf.length >= expectedLen) {
          finishOk(Buffer.from(recvBuf.subarray(0, expectedLen)));
        }
      }
    });

    tlsSocket.on('end', () => {
      if (settled) return;
      if (!headersParsed) {
        finishErr(new Error('代理响应不完整'));
        return;
      }
      const te = String(parsedHeaders['transfer-encoding'] || '').toLowerCase();
      if (te.includes('chunked')) {
        finishOk(decodeChunkedBuffer(recvBuf).buffer);
      } else {
        finishOk(recvBuf);
      }
    });

    tlsSocket.on('error', finishErr);
    tunnelSocket.on('error', finishErr);
  });
}

export async function httpRequestBuffer(
  targetUrl,
  {method = 'GET', headers = {}, body = null, timeoutMs = 15000, proxyUrl = '', tlsOptions = undefined} = {},
) {
  const u = new URL(targetUrl);
  const bodyBuf =
    body !== null && body !== undefined
      ? Buffer.isBuffer(body)
        ? body
        : Buffer.from(String(body), 'utf-8')
      : null;

  const reqHeaders = {...headers};
  if (bodyBuf) {
    reqHeaders['Content-Length'] = bodyBuf.length;
  }

  const rawProxy = String(proxyUrl || '').trim();
  const normalizedProxy = rawProxy ? normalizeProxyUrl(rawProxy) : '';
  if (rawProxy && !normalizedProxy) {
    throw new Error(`本机代理地址格式无效：${rawProxy}`);
  }

  if (normalizedProxy && u.protocol === 'https:') {
    return httpsRequestOverTunnel({
      u,
      method,
      reqHeaders,
      bodyBuf,
      timeoutMs,
      proxyUrl: normalizedProxy,
      tlsOptions,
    });
  }

  return new Promise((resolve, reject) => {
    const lib = u.protocol === 'https:' ? https : http;
    let settled = false;
    let overallTimer = null;

    const cleanupTimers = () => {
      if (overallTimer !== null) {
        clearTimeout(overallTimer);
        overallTimer = null;
      }
    };

    const req = lib.request(
      u,
      {
        method,
        headers: reqHeaders,
        ...(tlsOptions && u.protocol === 'https:' ? tlsOptions : {}),
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          cleanupTimers();
          if (settled) return;
          settled = true;
          resolve({
            status: res.statusCode || 0,
            headers: res.headers,
            buffer: Buffer.concat(chunks),
          });
        });
        res.on('error', (err) => {
          cleanupTimers();
          if (settled) return;
          settled = true;
          reject(err);
        });
      },
    );

    overallTimer = setTimeout(() => {
      if (settled) return;
      settled = true;
      req.destroy(new Error('请求超时'));
      reject(new Error('请求超时'));
    }, timeoutMs);

    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error('请求超时'));
    });

    req.on('error', (err) => {
      cleanupTimers();
      if (settled) return;
      settled = true;
      reject(err);
    });

    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

// ============================================================================
// Tier 1: Gemini 3.8 Flash-Lite TTS (with Proxy + 429 Multi-Model Rotation)
// ============================================================================

function pcm16ToWavBuffer(pcmBuf, sampleRate = 24000) {
  const header = Buffer.alloc(44);
  const dataSize = pcmBuf.length;
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + dataSize, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(dataSize, 40);
  return Buffer.concat([header, pcmBuf]);
}

function getGeminiModelOrder(primary) {
  const all = [
    primary || 'gemini-3.8-flash-lite-tts',
    'gemini-2.5-flash-preview-tts',
    'gemini-3.8-flash-tts',
    'gemini-3.8-flash-lite-tts',
  ];
  const unique = Array.from(new Set(all));
  const now = Date.now();
  const ready = unique.filter((m) => (geminiCooldownUntil.get(m) || 0) <= now);
  return ready.length > 0 ? ready : unique;
}

function isNetworkOrProxyError(err) {
  const code = String(err?.code || '').toUpperCase();
  if (['ECONNREFUSED', 'ENOTFOUND', 'ECONNRESET', 'ETIMEDOUT', 'EHOSTUNREACH', 'EAI_AGAIN'].includes(code)) {
    return true;
  }
  const msg = String(err?.message || '');
  return /本机代理|请求超时|超时|invalid url|socket hang up|econnrefused|enotfound|etimedout/i.test(msg);
}

export async function synthesizeGeminiOnPc({text, voice, style, apiKey, primaryModel, proxyUrl}) {
  if (!apiKey) {
    throw new Error('电脑端尚未填写 Gemini API Key');
  }

  const effectiveProxy = normalizeProxyUrl(
    proxyUrl || process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || '',
  );
  const models = getGeminiModelOrder(primaryModel);
  let lastError = null;

  for (const model of models) {
    const is38 = model.includes('3.8');
    const partPayload = is38
      ? {
          text,
          speech_metadata: {style: style || DEFAULT_GEMINI_STYLE},
        }
      : {
          text: `请严格按照以下风格自然朗读冒号后的正文，不要念出风格说明本身：\n[风格：${style || DEFAULT_GEMINI_STYLE}]\n\n${text}`,
        };

    const body = JSON.stringify({
      contents: [{role: 'user', parts: [partPayload]}],
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: {
          voiceConfig:
            voice.startsWith('voice_') || voice.startsWith('voicekey_')
              ? {voice}
              : {prebuiltVoiceConfig: {voiceName: voice || 'Leda'}},
        },
      },
    });

    const url = `https://${GEMINI_API_HOST}/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

    try {
      const res = await httpRequestBuffer(url, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body,
        timeoutMs: 10000,
        proxyUrl: effectiveProxy,
      });

      const data = JSON.parse(res.buffer.toString('utf-8') || '{}');
      if (res.status === 429) {
        geminiCooldownUntil.set(model, Date.now() + 62_000);
        lastError = new Error(`Gemini ${model} 触发 429 限速`);
        continue;
      }
      if (res.status === 404 || res.status === 400) {
        geminiCooldownUntil.set(model, Date.now() + 300_000);
        lastError = new Error(data?.error?.message || `HTTP ${res.status}`);
        continue;
      }
      if (res.status < 200 || res.status >= 300) {
        lastError = new Error(data?.error?.message || `HTTP ${res.status}`);
        if (res.status === 401 || res.status === 403) {
          throw new Error('Gemini API Key 无效或无权限');
        }
        continue;
      }

      const parts = data?.candidates?.[0]?.content?.parts || [];
      const audioPart = parts.find((p) => p?.inlineData?.data);
      if (!audioPart?.inlineData?.data) {
        lastError = new Error('Gemini 未返回音频数据');
        continue;
      }

      const rawBytes = Buffer.from(audioPart.inlineData.data, 'base64');
      const mime = String(audioPart.inlineData.mimeType || '').toLowerCase();
      const isRiff =
        rawBytes.length >= 12 &&
        rawBytes.toString('ascii', 0, 4) === 'RIFF' &&
        rawBytes.toString('ascii', 8, 12) === 'WAVE';

      lastGeminiErrorMessage = '';
      if (isRiff) {
        return {buffer: rawBytes, contentType: 'audio/wav', engine: `gemini:${model}`};
      }
      if (mime.includes('mpeg') || mime.includes('mp3')) {
        return {buffer: rawBytes, contentType: 'audio/mpeg', engine: `gemini:${model}`};
      }

      const rateMatch = mime.match(/rate=(\d+)/);
      const sampleRate = rateMatch ? Number(rateMatch[1]) : 24000;
      const wavBuf = pcm16ToWavBuffer(rawBytes, sampleRate);
      return {buffer: wavBuf, contentType: 'audio/wav', engine: `gemini:${model}`};
    } catch (err) {
      lastError = err;
      if (String(err?.message || '').includes('无效或无权限')) {
        lastGeminiErrorMessage = String(err.message).slice(0, 140);
        throw err;
      }
      if (isNetworkOrProxyError(err)) {
        break;
      }
    }
  }

  lastGeminiErrorMessage = String(lastError?.message || 'Gemini 暂时不可用').slice(0, 140);
  throw lastError || new Error('Gemini 暂时不可用');
}

// ============================================================================
// Tier 2: Local 4060 GPU Bridge (GPT-SoVITS 9880 / Kokoro 8880)
// ============================================================================

export function resetLocalGpuProbeCache() {
  localGpuSkipUntil.clear();
  cachedGpuStatus = {value: null, expiresAt: 0};
}

export function isLocalPortReachable(urlStr, timeoutMs = 350) {
  return new Promise((resolve) => {
    let u;
    try {
      u = new URL(urlStr);
    } catch {
      resolve(false);
      return;
    }

    const port = Number(u.port) || (u.protocol === 'https:' ? 443 : 80);
    let settled = false;
    const sock = net.connect({host: u.hostname, port});

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      sock.destroy();
      resolve(false);
    }, timeoutMs);

    sock.once('connect', () => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      sock.destroy();
      resolve(true);
    });

    sock.once('error', () => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      sock.destroy();
      resolve(false);
    });
  });
}

async function shouldTryLocalUrl(urlStr) {
  if (!urlStr) return false;
  if ((localGpuSkipUntil.get(urlStr) || 0) > Date.now()) {
    return false;
  }
  const open = await isLocalPortReachable(urlStr, 350);
  if (!open) {
    localGpuSkipUntil.set(urlStr, Date.now() + 60_000);
    return false;
  }
  return true;
}

async function detectLocalGpuStatus(cfg, forceRefresh = false) {
  if (!forceRefresh && cachedGpuStatus.value && cachedGpuStatus.expiresAt > Date.now()) {
    return cachedGpuStatus.value;
  }

  const checkGpt = async () => {
    if (!cfg.gptSovitsUrl) return null;
    try {
      const open = await isLocalPortReachable(cfg.gptSovitsUrl, 350);
      if (!open) {
        localGpuSkipUntil.set(cfg.gptSovitsUrl, Date.now() + 60_000);
        return null;
      }
      const u = new URL(cfg.gptSovitsUrl);
      const r = await httpRequestBuffer(`${u.origin}/`, {method: 'GET', timeoutMs: 450});
      if (r.status > 0 && r.status < 500) return {ready: true, type: 'gpt-sovits'};
    } catch {
      // ignore
    }
    return null;
  };

  const checkKokoro = async () => {
    if (!cfg.kokoroUrl) return null;
    try {
      const open = await isLocalPortReachable(cfg.kokoroUrl, 350);
      if (!open) {
        localGpuSkipUntil.set(cfg.kokoroUrl, Date.now() + 60_000);
        return null;
      }
      const kokoroHealth = cfg.kokoroUrl.replace(/\/v1\/audio\/speech.*$/i, '/health');
      const r = await httpRequestBuffer(kokoroHealth, {method: 'GET', timeoutMs: 450});
      if (r.status >= 200 && r.status < 300) return {ready: true, type: 'kokoro'};
    } catch {
      // ignore
    }
    return null;
  };

  const [gptRes, kokoroRes] = await Promise.all([checkGpt(), checkKokoro()]);
  const result = gptRes || kokoroRes || {ready: false, type: null};
  cachedGpuStatus = {value: result, expiresAt: Date.now() + 15_000};
  return result;
}

export async function trySynthesizeLocalGpu({text, cfg, reqOverrides = {}}) {
  const gptUrl = cfg.gptSovitsUrl;
  if (gptUrl && (await shouldTryLocalUrl(gptUrl))) {
    try {
      const payload = {
        text,
        text_lang: reqOverrides.text_lang || cfg.gptSovitsTextLang || 'zh',
        ref_audio_path: reqOverrides.ref_audio_path || cfg.gptSovitsRefAudioPath || undefined,
        prompt_text: reqOverrides.prompt_text || cfg.gptSovitsPromptText || undefined,
        prompt_lang: reqOverrides.prompt_lang || cfg.gptSovitsPromptLang || 'zh',
        media_type: 'wav',
        streaming_mode: false,
      };
      const res = await httpRequestBuffer(gptUrl, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify(payload),
        timeoutMs: 12000,
      });
      if (res.status >= 200 && res.status < 300 && res.buffer.length > 100) {
        return {
          buffer: res.buffer,
          contentType: res.headers['content-type'] || 'audio/wav',
          engine: 'gpt-sovits-gpu',
        };
      }
    } catch {
      localGpuSkipUntil.set(gptUrl, Date.now() + 60_000);
    }
  }

  if (cfg.kokoroUrl && (await shouldTryLocalUrl(cfg.kokoroUrl))) {
    try {
      const res = await httpRequestBuffer(cfg.kokoroUrl, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          model: 'kokoro',
          input: text,
          voice: 'zf_xiaoxiao',
          response_format: 'mp3',
        }),
        timeoutMs: 10000,
      });
      if (res.status >= 200 && res.status < 300 && res.buffer.length > 100) {
        return {
          buffer: res.buffer,
          contentType: res.headers['content-type'] || 'audio/mpeg',
          engine: 'kokoro-gpu',
        };
      }
    } catch {
      localGpuSkipUntil.set(cfg.kokoroUrl, Date.now() + 60_000);
    }
  }

  return null;
}

// ============================================================================
// Tier 3: Built-in Edge Neural TTS v2 (Sec-MS-GEC v2) Safety-Net Fallback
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

async function synthesizeEdgeOverTls({
  connectHost,
  hostHeader,
  pathWithQuery,
  text,
  voice,
  proxyUrl = '',
  timeoutMs = 6000,
}) {
  let tunnelSocket = null;
  const normalizedProxy = normalizeProxyUrl(proxyUrl);
  if (normalizedProxy) {
    try {
      tunnelSocket = await openProxyTunnel(normalizedProxy, connectHost, 443, 2500);
    } catch {
      tunnelSocket = null;
    }
  }

  return new Promise((resolve, reject) => {
    const wsKey = randomBytes(16).toString('base64');
    const muid = randomBytes(16).toString('hex').toUpperCase();
    const requestId = randomBytes(16).toString('hex');
    const lang = voice.startsWith('zh-HK') ? 'zh-HK' : 'zh-CN';

    let upgraded = false;
    let settled = false;
    let recvBuf = Buffer.alloc(0);
    const mp3Chunks = [];
    let fragOpcode = 0;
    let fragParts = [];

    const socket = tunnelSocket
      ? tls.connect({socket: tunnelSocket, servername: connectHost})
      : tls.connect({host: connectHost, port: 443, servername: connectHost});
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        socket.destroy();
        reject(new Error('Edge 语音流超时'));
      }
    }, timeoutMs);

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
      if (merged.length === 0) reject(new Error('未收到音频数据'));
      else resolve({audio: merged, serverDate: null, httpStatus: 101});
    };

    const finishErr = (err, meta = {}) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      if (meta.httpStatus) resolve({audio: null, serverDate: meta.serverDate || null, httpStatus: meta.httpStatus});
      else reject(err);
    };

    socket.on('secureConnect', () => {
      socket.write(
        [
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
        ].join('\r\n'),
      );
    });

    const handleCompleteWsMessage = (opcode, payload) => {
      if (opcode === 0x1 && payload.toString('utf-8').includes('Path:turn.end')) {
        finishOk();
      } else if (opcode === 0x2 && payload.length >= 2) {
        const audioOffset = 2 + payload.readUInt16BE(0);
        if (audioOffset < payload.length) mp3Chunks.push(Buffer.from(payload.subarray(audioOffset)));
      } else if (opcode === 0x9) {
        socket.write(encodeClientWsFrame(0xa, payload));
      } else if (opcode === 0x8) {
        if (mp3Chunks.length > 0) finishOk();
        else finishErr(new Error('Edge 连接关闭'));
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
        if (opcode >= 0x8) handleCompleteWsMessage(opcode, payload);
        else if (opcode !== 0) {
          if (fin) handleCompleteWsMessage(opcode, payload);
          else {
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
        const statusCode = Number(rawHeaders.match(/^HTTP\/1\.[01]\s+(\d{3})/i)?.[1] || 0);
        const serverDate = rawHeaders.match(/^Date:\s*(.+)$/im)?.[1]?.trim() || null;
        if (statusCode !== 101) {
          finishErr(new Error(`HTTP ${statusCode}`), {httpStatus: statusCode, serverDate});
          return;
        }
        upgraded = true;
        const cfgMsg =
          `Content-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n` +
          JSON.stringify({
            context: {
              synthesis: {
                audio: {
                  metadataoptions: {sentenceBoundaryEnabled: 'false', wordBoundaryEnabled: 'false'},
                  outputFormat: OUTPUT_FORMAT,
                },
              },
            },
          });
        socket.write(encodeClientWsFrame(0x1, Buffer.from(cfgMsg, 'utf-8')));
        const ssml =
          `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xmlns:mstts="https://www.w3.org/2001/mstts" xml:lang="${lang}">` +
          `<voice name="${voice}"><prosody rate="+0%" pitch="+0Hz" volume="+0%">${escapeXml(text)}</prosody></voice></speak>`;
        socket.write(
          encodeClientWsFrame(
            0x1,
            Buffer.from(
              `X-RequestId:${requestId}\r\nContent-Type:application/ssml+xml\r\nPath:ssml\r\n\r\n${ssml}`,
              'utf-8',
            ),
          ),
        );
      }
      if (upgraded) drainWsFrames();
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

async function synthesizeEdgeBuiltIn(text, voice = 'zh-CN-XiaoxiaoNeural', proxyUrl = '') {
  const tryAt = async (unixSec) => {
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
    let last = {audio: null, serverDate: null, httpStatus: 0};
    for (const target of targets) {
      try {
        const res = await synthesizeEdgeOverTls({...target, text, voice, proxyUrl});
        if (res.audio) return res;
        last = res;
      } catch (err) {
        last = {audio: null, serverDate: null, httpStatus: 0, err};
      }
    }
    return last;
  };

  let attempt = await tryAt(Date.now() / 1000);
  if (!attempt.audio && attempt.serverDate) {
    const ms = Date.parse(attempt.serverDate);
    if (Number.isFinite(ms)) attempt = await tryAt(ms / 1000);
  }
  if (!attempt.audio) {
    throw new Error(attempt.err?.message || `晓晓兜底语音连接失败 (HTTP ${attempt.httpStatus})`);
  }
  return {buffer: attempt.audio, contentType: 'audio/mpeg', engine: 'edge-v2-fallback'};
}

// ============================================================================
// Unified 3-Tier Synthesis Cascade + Disk Cache + Background Prefetch Worker
// ============================================================================

async function synthesizeWithCascade({text, cfg, reqOverrides = {}, skipCache = false}) {
  const clipped = text.trim().slice(0, 1500);
  const voice = reqOverrides.geminiVoice || cfg.geminiVoice || 'Leda';
  const model = reqOverrides.geminiModel || cfg.geminiModel || 'gemini-3.8-flash-lite-tts';
  const style = reqOverrides.stylePrompt || cfg.geminiStylePrompt || DEFAULT_GEMINI_STYLE;
  const apiKey = reqOverrides.geminiApiKey || cfg.geminiApiKey || '';

  const primaryHash = computeCacheHash({
    text: clipped,
    voice,
    model,
    style,
    modeHint: apiKey ? 'gemini-cascade' : 'local-gpu-edge',
  });
  const fallbackHash = computeCacheHash({
    text: clipped,
    voice: 'zh-CN-XiaoxiaoNeural',
    model: 'edge-v2-fallback',
    style: '',
    modeHint: 'edge-fallback',
  });

  if (!skipCache) {
    const diskHit = readDiskCache(primaryHash);
    if (diskHit) return diskHit;
  }

  if (inFlightSynth.has(primaryHash)) {
    return inFlightSynth.get(primaryHash);
  }

  const workPromise = (async () => {
    let geminiErr = null;

    // Tier 1: Gemini 3.8 Flash-Lite via PC (with proxy & multi-model rotation)
    if (apiKey) {
      try {
        const res = await synthesizeGeminiOnPc({
          text: clipped,
          voice,
          style,
          apiKey,
          primaryModel: model,
          proxyUrl: cfg.httpProxy,
        });
        writeDiskCache(primaryHash, res.buffer, res.contentType);
        return res;
      } catch (err) {
        geminiErr = err;
        console.log(`[接力] Gemini 暂不可用 (${err.message})，自动切换电脑本地备用模型…`);
      }
    }

    // Tier 2: Local 4060 GPU (GPT-SoVITS 9880 / Kokoro 8880)
    const gpuRes = await trySynthesizeLocalGpu({text: clipped, cfg, reqOverrides});
    if (gpuRes) {
      writeDiskCache(primaryHash, gpuRes.buffer, gpuRes.contentType);
      return {
        ...gpuRes,
        geminiError: geminiErr?.message || '',
      };
    }

    // Tier 3: Built-in Edge Neural v2 (Xiaoxiao) safety net
    if (cfg.enableEdgeFallback !== false) {
      if (apiKey) {
        if (!skipCache) {
          const fbHit = readDiskCache(fallbackHash);
          if (fbHit) {
            return {
              ...fbHit,
              engine: 'edge-v2-fallback (cache)',
              geminiError: geminiErr?.message || '',
            };
          }
        }
        const edgeRes = await synthesizeEdgeBuiltIn(
          clipped,
          'zh-CN-XiaoxiaoNeural',
          cfg.httpProxy,
        );
        writeDiskCache(fallbackHash, edgeRes.buffer, edgeRes.contentType);
        return {
          ...edgeRes,
          geminiError: geminiErr?.message || '',
        };
      }

      const edgeRes = await synthesizeEdgeBuiltIn(
        clipped,
        'zh-CN-XiaoxiaoNeural',
        cfg.httpProxy,
      );
      writeDiskCache(primaryHash, edgeRes.buffer, edgeRes.contentType);
      return edgeRes;
    }

    throw geminiErr || new Error('所有本地与代理语音引擎均未就绪');
  })();

  inFlightSynth.set(primaryHash, workPromise);
  try {
    return await workPromise;
  } finally {
    inFlightSynth.delete(primaryHash);
  }
}

function enqueueBackgroundPrefetch(texts, reqOverrides = {}) {
  const cfg = loadConfig();
  for (const raw of texts.slice(0, 25)) {
    const clean = String(raw || '').trim();
    if (!clean) continue;
    const key = computeCacheHash({
      text: clean.slice(0, 1500),
      voice: reqOverrides.geminiVoice || cfg.geminiVoice || 'Leda',
      model: reqOverrides.geminiModel || cfg.geminiModel || 'gemini-3.8-flash-lite-tts',
      style: reqOverrides.stylePrompt || cfg.geminiStylePrompt || DEFAULT_GEMINI_STYLE,
      modeHint: cfg.geminiApiKey ? 'gemini-cascade' : 'local-gpu-edge',
    });
    if (readDiskCache(key) || prefetchQueuedKeys.has(key)) continue;
    prefetchQueuedKeys.add(key);
    prefetchQueue.push({key, text: clean, reqOverrides});
  }
  if (prefetchQueue.length > 25) {
    const dropped = prefetchQueue.splice(0, prefetchQueue.length - 20);
    for (const item of dropped) {
      prefetchQueuedKeys.delete(item.key);
    }
  }
  if (!prefetchRunning) {
    void drainPrefetchQueue();
  }
}

async function drainPrefetchQueue() {
  prefetchRunning = true;
  while (prefetchQueue.length > 0) {
    while (activeForegroundTts > 0) {
      await new Promise((r) => setTimeout(r, 300));
    }
    const job = prefetchQueue.shift();
    if (!job) break;
    try {
      const cfg = loadConfig();
      await synthesizeWithCascade({
        text: job.text,
        cfg,
        reqOverrides: job.reqOverrides,
      });
      prefetchCompletedCount += 1;
    } catch {
      // Never crash background queue
    } finally {
      prefetchQueuedKeys.delete(job.key);
    }
    // Gentle 1.2s pacing so Gemini free tier stays happy while filling disk cache
    await new Promise((r) => setTimeout(r, 1200));
  }
  prefetchRunning = false;
}

// ============================================================================
// Visual Web Configuration & Pairing Dashboard (http://127.0.0.1:8788)
// ============================================================================

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function renderDashboardHtml({cfg, gpuStatus, cacheStats, activePort}) {
  const effectiveTailscale = cfg.tailscaleUrl || detectedTailscaleUrl;
  const pc1BindUrl = effectiveTailscale
    ? `${APP_URL}?bindLocal=${encodeURIComponent(effectiveTailscale)}&slot=pc1`
    : '';
  const pc2BindUrl = effectiveTailscale
    ? `${APP_URL}?bindLocal=${encodeURIComponent(effectiveTailscale)}&slot=pc2`
    : '';
  const qrPc1Svg = pc1BindUrl ? renderQrSvg(pc1BindUrl, 178) : '';
  const qrPc2Svg = pc2BindUrl ? renderQrSvg(pc2BindUrl, 178) : '';
  const mb = (cacheStats.bytes / (1024 * 1024)).toFixed(1);

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>清韵听书 · 双电脑极速代理与缓存控制台</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Microsoft YaHei", sans-serif; background: #FAF8F3; color: #1F1D1A; margin: 0; padding: 24px 16px 60px; }
    .wrap { max-width: 780px; margin: 0 auto; }
    .card { background: #FFF; border: 1px solid #E5DFD2; border-radius: 20px; padding: 22px 24px; box-shadow: 0 8px 24px rgba(0,0,0,0.05); margin-bottom: 18px; }
    h1 { font-size: 20px; margin: 8px 0 6px; }
    h2 { font-size: 15px; margin: 0 0 12px; color: #8C4A32; }
    p, .hint { font-size: 13px; color: #5C574F; line-height: 1.6; margin: 4px 0; }
    .pill { display: inline-block; padding: 4px 10px; border-radius: 999px; font-size: 12px; font-weight: 600; margin-right: 6px; margin-bottom: 6px; }
    .ok { background: #E7F5EC; color: #176B3A; }
    .warn { background: #FEF3C7; color: #92400E; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 14px; }
    label { display: block; font-size: 12px; font-weight: 600; margin-bottom: 5px; color: #3A2E21; }
    input, select { width: 100%; box-sizing: border-box; padding: 10px 12px; border: 1px solid #D8C9AA; border-radius: 10px; font-size: 13px; background: #FAF8F3; }
    .field { margin-bottom: 12px; }
    .btn { background: #8C4A32; color: #FFF; border: none; border-radius: 10px; padding: 10px 16px; font-size: 13px; font-weight: 600; cursor: pointer; }
    .btn.sec { background: #EFE9DD; color: #1F1D1A; }
    .code { background: #F2EFE7; padding: 10px 12px; border-radius: 10px; font-family: Consolas, monospace; font-size: 12px; word-break: break-all; }
    .status-msg { font-size: 13px; font-weight: 600; margin-left: 10px; }
    .qr-card { border: 1px solid #E5DFD2; background: #FAF8F3; border-radius: 14px; padding: 14px; text-align: center; }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="card">
      <div>
        <span class="pill ok">🟢 本机后端已开端口 127.0.0.1:${activePort}（普通电脑 &amp; 4060 电脑通用）</span>
        <span class="pill ${cfg.geminiApiKey ? 'ok' : 'warn'}">${cfg.geminiApiKey ? '⚡ Gemini 代理预合成已就绪' : '🔑 待填写 Gemini API Key'}</span>
        <span class="pill ${gpuStatus.ready ? 'ok' : 'warn'}">${gpuStatus.ready ? `🚀 本机显卡模型已就绪 (${gpuStatus.type})` : '🛡️ 内置晓晓兜底已就绪（无需显卡照样跑）'}</span>
        <span class="pill ok">💾 硬盘缓存：${cacheStats.count} 段 (${mb} MB) · 队列剩余 ${prefetchQueue.length}</span>
      </div>
      <h1>清韵听书 · 双电脑通用语音后端控制台 (${escapeHtml(cfg.pcName)})</h1>
      <p>任何 Windows 电脑（不管有没有 4060 显卡）打开本程序都会在本机开启 <strong>${activePort} 端口</strong> 独立服务。两台电脑分别运行后各自拥有自己的 Tailscale 网址，在手机端自由切换、自动接力！接力顺序：<strong>① Gemini 代理预合成存硬盘 ➔ ② 本地 GPT-SoVITS（若本机开启）➔ ③ 内置晓晓兜底</strong>。</p>
    </div>

    <form class="card" id="cfgForm">
      <h2>1. 本机参数配置（填完点保存立即写入本机 config.json）</h2>
      <div class="grid">
        <div class="field">
          <label>Gemini 免费 API Key（AIza...）</label>
          <input name="geminiApiKey" type="password" placeholder="粘贴 AIza... 开头的免费 Key" value="${escapeHtml(cfg.geminiApiKey)}" />
        </div>
        <div class="field">
          <label>本机网络代理地址（Clash / v2ray 端口，选填）</label>
          <input name="httpProxy" placeholder="例如 http://127.0.0.1:7897 或 127.0.0.1:7890" value="${escapeHtml(cfg.httpProxy)}" />
          <div class="hint">若电脑开了梯子，直接填 127.0.0.1:7890 或 http://127.0.0.1:7897 均可（会自动补全 http://）。</div>
        </div>
        <div class="field">
          <label>首选 Gemini 免费模型</label>
          <select name="geminiModel">
            <option value="gemini-3.8-flash-lite-tts" ${cfg.geminiModel === 'gemini-3.8-flash-lite-tts' ? 'selected' : ''}>gemini-3.8-flash-lite-tts（最快 · 推荐）</option>
            <option value="gemini-2.5-flash-preview-tts" ${cfg.geminiModel === 'gemini-2.5-flash-preview-tts' ? 'selected' : ''}>gemini-2.5-flash-preview-tts（高兼容）</option>
            <option value="gemini-3.8-flash-tts" ${cfg.geminiModel === 'gemini-3.8-flash-tts' ? 'selected' : ''}>gemini-3.8-flash-tts（旗舰高表现）</option>
          </select>
        </div>
        <div class="field">
          <label>首选女声音色</label>
          <select name="geminiVoice">
            ${['Leda', 'Zephyr', 'Aoede', 'Callirrhoe', 'Kore', 'Sulafat', 'Despina']
              .map((v) => `<option value="${v}" ${cfg.geminiVoice === v ? 'selected' : ''}>${v}</option>`)
              .join('')}
          </select>
        </div>
      </div>

      <div class="field">
        <label>朗读风格提示词（Style）</label>
        <input name="geminiStylePrompt" value="${escapeHtml(cfg.geminiStylePrompt)}" />
      </div>

      <div class="grid">
        <div class="field">
          <label>这台电脑的 Tailscale 永久 HTTPS 网址</label>
          <input name="tailscaleUrl" placeholder="例如 https://my-pc.tailxxxx.ts.net" value="${escapeHtml(effectiveTailscale)}" />
          <div class="hint">在终端执行一次 <code>tailscale serve --bg ${activePort}</code> 即把本机 ${activePort} 端口映射成永久 HTTPS！</div>
        </div>
        <div class="field">
          <label>可选：本机 GPT-SoVITS 显卡接口（默认 9880，普通电脑没装可忽略）</label>
          <input name="gptSovitsUrl" value="${escapeHtml(cfg.gptSovitsUrl)}" />
        </div>
        <div class="field">
          <label>可选：GPT-SoVITS 参考音频路径（仅显卡模型需要）</label>
          <input name="gptSovitsRefAudioPath" placeholder="例如 D:/GPT-SoVITS/ref/jok.wav" value="${escapeHtml(cfg.gptSovitsRefAudioPath)}" />
        </div>
        <div class="field">
          <label>可选：GPT-SoVITS 参考台词（仅显卡模型需要）</label>
          <input name="gptSovitsPromptText" placeholder="填写参考音频里说的那句话" value="${escapeHtml(cfg.gptSovitsPromptText)}" />
        </div>
      </div>

      <div style="display:flex; flex-wrap:wrap; align-items:center; gap:10px; margin-top:8px;">
        <button type="submit" class="btn">💾 保存配置到本机</button>
        <button type="button" class="btn sec" onclick="testAudition()">🔊 在电脑上试听一句（顺便测通 Gemini）</button>
        <button type="button" class="btn sec" onclick="clearCache()">🗑️ 清空硬盘缓存</button>
        <span id="msg" class="status-msg"></span>
      </div>
    </form>

    <div class="card">
      <h2>2. Tailscale 双电脑永久连接手机指南（两台电脑都各自执行一遍）</h2>
      <p>① 两台电脑和 iPhone 都登录同一个 <strong>Tailscale</strong> 账号；</p>
      <p>② 分别在每台电脑的终端（PowerShell / CMD）里执行下面这一行命令（把各自本机的 ${activePort} 端口映射为永久 HTTPS）：</p>
      <div class="code">tailscale serve --bg ${activePort}</div>
      <p style="margin-top:10px;">③ 把这台电脑的 <code>${escapeHtml(effectiveTailscale || 'https://这台电脑名.tailxxxx.ts.net')}</code> 填入手机「清韵听书」➔ 设置 ➔ <strong>模式二（双电脑后端）</strong> 的 <strong>「电脑 1」</strong> 或 <strong>「电脑 2」</strong> 框里，或直接扫下方对应二维码：</p>
      ${
        qrPc1Svg && qrPc2Svg
          ? `<div class="grid" style="margin-top:14px;">
               <div class="qr-card">
                 <div style="font-size:13px; font-weight:600; color:#8C4A32; margin-bottom:8px;">📱 扫码将这台电脑绑定为【电脑 1（主力机）】</div>
                 <div style="display:inline-block; padding:8px; background:#FFF; border:1px solid #E5DFD2; border-radius:12px;">${qrPc1Svg}</div>
               </div>
               <div class="qr-card">
                 <div style="font-size:13px; font-weight:600; color:#8C4A32; margin-bottom:8px;">📱 扫码将这台电脑绑定为【电脑 2（备用机）】</div>
                 <div style="display:inline-block; padding:8px; background:#FFF; border:1px solid #E5DFD2; border-radius:12px;">${qrPc2Svg}</div>
               </div>
             </div>`
          : ''
      }
    </div>
  </div>

  <script>
    const msg = document.getElementById('msg');
    document.getElementById('cfgForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const body = Object.fromEntries(fd.entries());
      msg.textContent = '正在保存…';
      const r = await fetch('/api/config', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify(body)
      });
      if (r.ok) {
        msg.style.color = '#176B3A';
        msg.textContent = '✅ 已保存到本机 config.json！';
        setTimeout(() => location.reload(), 600);
      } else {
        msg.style.color = '#B91C1C';
        msg.textContent = '❌ 保存失败';
      }
    });

    async function testAudition() {
      msg.style.color = '#92400E';
      msg.textContent = '⏳ 正在合成试听音频…';
      try {
        const res = await fetch('/tts', {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({
            text: '你好呀，电脑极速代理与本地接力后端已经完全跑通，现在听五万字长文都会毫秒秒开啦。',
            skipCache: true
          })
        });
        if (!res.ok) {
          const t = await res.text();
          throw new Error(t);
        }
        const eng = res.headers.get('X-Qingyun-Engine') || 'ok';
        const rawGeminiErr = res.headers.get('X-Qingyun-Gemini-Error') || '';
        const geminiErr = rawGeminiErr ? decodeURIComponent(rawGeminiErr) : '';
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        new Audio(url).play();
        if (eng.startsWith('gemini:')) {
          msg.style.color = '#176B3A';
          msg.textContent = '✅ 试听成功！当前发声引擎：' + eng + '（Gemini 直连已打通）';
        } else if (geminiErr) {
          msg.style.color = '#B45309';
          msg.textContent = '⚠️ 已自动用备用音色出声（' + eng + '）｜Gemini 未生效原因：' + geminiErr;
        } else {
          msg.style.color = '#176B3A';
          msg.textContent = '✅ 试听成功！当前发声引擎：' + eng;
        }
      } catch (err) {
        msg.style.color = '#B91C1C';
        msg.textContent = '❌ 试听失败：' + err.message;
      }
    }

    async function clearCache() {
      await fetch('/api/clear-cache', {method: 'POST'});
      location.reload();
    }
  </script>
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
      if (size > 2 * 1024 * 1024) {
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

export function startPcServer(options = {}) {
  const normalizedOpts =
    typeof options === 'number'
      ? {port: options, autoOpenBrowser: false}
      : {
          port: options.port || DEFAULT_PORT,
          autoOpenBrowser: Boolean(options.autoOpenBrowser),
        };

  let activePort = normalizedOpts.port;
  ensureCacheDir();
  void probeTailscaleDomain();

  const server = createServer(async (req, res) => {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, CORS_HEADERS);
      res.end();
      return;
    }

    const cfg = loadConfig();
    const url = new URL(req.url || '/', `http://127.0.0.1:${activePort}`);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    if (req.method === 'GET' && path === '/health') {
      const gpu = await detectLocalGpuStatus(cfg);
      const cacheStats = getDiskCacheStats();
      res.writeHead(200, {...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8'});
      res.end(
        JSON.stringify({
          ok: true,
          app: 'qingyun-pc-backend',
          name: cfg.pcName,
          geminiReady: Boolean(cfg.geminiApiKey),
          proxyConfigured: Boolean(cfg.httpProxy),
          lastGeminiError: lastGeminiErrorMessage,
          gpuReady: gpu.ready,
          gpuType: gpu.type,
          cacheCount: cacheStats.count,
          prefetchQueued: prefetchQueue.length,
          prefetchCompleted: prefetchCompletedCount,
          engine: cfg.geminiApiKey
            ? `gemini+${gpu.ready ? gpu.type : 'edge-v2'}`
            : gpu.ready
              ? `${gpu.type}+edge-v2`
              : 'edge-v2',
        }),
      );
      return;
    }

    if (req.method === 'POST' && path === '/api/config') {
      try {
        const body = await readJsonBody(req);
        saveConfig(body);
        res.writeHead(200, {...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8'});
        res.end(JSON.stringify({ok: true}));
      } catch (err) {
        res.writeHead(400, {...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8'});
        res.end(JSON.stringify({error: err.message}));
      }
      return;
    }

    if (req.method === 'POST' && path === '/api/clear-cache') {
      clearDiskCache();
      res.writeHead(200, {...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8'});
      res.end(JSON.stringify({ok: true}));
      return;
    }

    if (req.method === 'POST' && path === '/prefetch') {
      try {
        const body = await readJsonBody(req);
        const texts = Array.isArray(body.texts) ? body.texts : [];
        enqueueBackgroundPrefetch(texts, {
          geminiVoice: body.geminiVoice,
          geminiModel: body.geminiModel,
          stylePrompt: body.stylePrompt,
        });
        res.writeHead(202, {...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8'});
        res.end(JSON.stringify({ok: true, queued: prefetchQueue.length}));
      } catch (err) {
        res.writeHead(400, {...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8'});
        res.end(JSON.stringify({error: err.message}));
      }
      return;
    }

    if (req.method === 'GET' && path === '/') {
      const gpuStatus = await detectLocalGpuStatus(cfg);
      const cacheStats = getDiskCacheStats();
      const html = renderDashboardHtml({cfg, gpuStatus, cacheStats, activePort});
      res.writeHead(200, {...CORS_HEADERS, 'Content-Type': 'text/html; charset=utf-8'});
      res.end(html);
      return;
    }

    if (path === '/tts' || path === '/api/tts' || path === '/v1/audio/speech') {
      activeForegroundTts += 1;
      try {
        let text = '';
        let reqOverrides = {};
        let skipCache = false;

        if (req.method === 'GET') {
          text = (url.searchParams.get('text') || '').trim();
        } else {
          const body = await readJsonBody(req);
          text = String(body.text || body.input || '').trim();
          skipCache = Boolean(body.skipCache);
          reqOverrides = {
            geminiVoice: body.geminiVoice,
            geminiModel: body.geminiModel,
            stylePrompt: body.stylePrompt,
            geminiApiKey: req.headers['x-gemini-api-key'] || body.geminiApiKey,
            ref_audio_path: body.ref_audio_path,
            prompt_text: body.prompt_text,
            prompt_lang: body.prompt_lang,
            text_lang: body.text_lang,
          };
        }

        if (!text) {
          res.writeHead(400, {...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8'});
          res.end(JSON.stringify({error: '缺少朗读正文 text'}));
          return;
        }

        const result = await synthesizeWithCascade({
          text,
          cfg,
          reqOverrides,
          skipCache,
        });

        const headers = {
          ...CORS_HEADERS,
          'Content-Type': result.contentType,
          'X-Qingyun-Engine': result.engine,
          'Cache-Control': 'public, max-age=3600',
        };
        if (result.geminiError) {
          headers['X-Qingyun-Gemini-Error'] = encodeURIComponent(result.geminiError);
        }
        res.writeHead(200, headers);
        res.end(result.buffer);
      } catch (err) {
        res.writeHead(502, {...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8'});
        res.end(
          JSON.stringify({
            error: err instanceof Error ? err.message : '电脑端语音合成失败',
          }),
        );
      } finally {
        activeForegroundTts = Math.max(0, activeForegroundTts - 1);
      }
      return;
    }

    res.writeHead(404, {...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8'});
    res.end(JSON.stringify({error: 'Not Found'}));
  });

  server.on('error', async (err) => {
    if (err && err.code === 'EADDRINUSE') {
      try {
        const probe = await httpRequestBuffer(`http://127.0.0.1:${activePort}/health`, {
          timeoutMs: 1200,
        });
        if (probe.status === 200 && probe.buffer.toString('utf-8').includes('qingyun-pc-backend')) {
          if (normalizedOpts.autoOpenBrowser) {
            openLocalBrowser(`http://127.0.0.1:${activePort}`);
          }
          return;
        }
      } catch {
        // ignore
      }
      activePort += 1;
      server.listen(activePort, '127.0.0.1');
      return;
    }
    console.error('[错误] 启动本地服务失败：', err);
  });

  server.listen(activePort, '127.0.0.1', () => {
    const localUrl = `http://127.0.0.1:${activePort}`;
    console.log(`\n========================================================`);
    console.log(`  清韵听书 · 电脑全能语音后端已启动: ${localUrl}`);
    console.log(`  在浏览器中可可视化配置 Gemini Key / 代理 / Tailscale！`);
    console.log(`========================================================\n`);

    if (normalizedOpts.autoOpenBrowser) {
      openLocalBrowser(localUrl);
    }
  });

  return server;
}

const invokedScript = process.argv[1] ? basename(process.argv[1]).toLowerCase() : '';
if (invokedScript === 'server.mjs') {
  startPcServer({autoOpenBrowser: true});
}
