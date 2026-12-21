/**
 * 清韵听书 — Windows 电脑极速语音后端 (Tailscale 永久 HTTPS + Gemini 复用隧道加速 + 本机/4060 本地模型接口)
 *
 * 核心能力（100% 零 npm 依赖，Node 18/20/22/24 直接运行）：
 * 1. 可视化网页配置台 (http://127.0.0.1:8788)：直接在浏览器里填 Gemini Key、本机代理端口、
 *    引擎策略（Gemini 优先 / 仅 Gemini / 仅本地模型）、本机或 4060 电脑 GPT-SoVITS 接口地址。
 * 2. 零依赖 HTTP CONNECT 代理隧道 + TLS 长连接复用：自动支持 Clash / v2ray 等本机代理，
 *    连续朗读免重复握手，省去每段 0.6~1.5 秒建连延迟。
 * 3. 硬盘永久音频缓存 (pc-backend/cache/) + 双路并发后台预合成队列 (POST /prefetch)：
 *    听第 1 段时，电脑在后台把后续段落提前合成存入硬盘，手机切段毫秒秒开；遇 429 自动降速保护。
 * 4. 纯净两级接力（已彻底移除晓晓/Edge 兜底）：
 *    Gemini 3.8 Flash-Lite (多模型 429 自动轮换与重试) ➔ 本机 / 4060 电脑 GPT-SoVITS（按顺序自动尝试）。
 */

import {exec} from 'node:child_process';
import {createHash} from 'node:crypto';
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

export const BACKEND_VERSION = '2026.12.18-v3';

const __dirname = dirname(fileURLToPath(import.meta.url));
const CONFIG_PATH = join(__dirname, 'config.json');
const CACHE_DIR = join(__dirname, 'cache');
const DEFAULT_PORT = Number(process.env.PORT || 8788);
const APP_URL = 'https://changewick.github.io/yuejiandan-studio/';

const GEMINI_API_HOST = 'generativelanguage.googleapis.com';
const DEFAULT_GEMINI_STYLE = '年轻温柔、自然松弛的现代中文女声，语速适中，避免播音腔';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Gemini-Api-Key',
  'Access-Control-Expose-Headers':
    'X-Qingyun-Engine, X-Qingyun-Gemini-Error, X-Qingyun-Latency-Ms, X-Qingyun-Backend-Version',
  'Access-Control-Max-Age': '86400',
};

const VALID_ENGINE_MODES = new Set(['gemini-first', 'gemini-only', 'local-only']);

const DEFAULT_CONFIG = {
  pcName: hostname() || '我的Windows电脑',
  tailscaleUrl: '',
  engineMode: 'gemini-first', // 'gemini-first' | 'gemini-only' | 'local-only'
  geminiApiKey: '',
  geminiModel: 'gemini-3.8-flash-lite-tts',
  geminiVoice: 'Leda',
  geminiStylePrompt: DEFAULT_GEMINI_STYLE,
  httpProxy: '', // e.g. http://127.0.0.1:7897 or 127.0.0.1:7890
  gptSovitsUrl: 'http://127.0.0.1:9880/tts',
  gptSovitsUrls: '', // 可填多个地址（逗号或换行分隔），如本机 + 4060 电脑 http://192.168.1.x:9880/tts
  gptSovitsRefAudioPath: '',
  gptSovitsPromptText: '',
  gptSovitsPromptLang: 'zh',
  gptSovitsTextLang: 'zh',
  kokoroUrl: 'http://127.0.0.1:8880/v1/audio/speech',
};

let detectedTailscaleUrl = '';
const geminiCooldownUntil = new Map(); // model -> epoch ms
const inFlightSynth = new Map(); // cacheHash -> Promise
const localGpuSkipUntil = new Map(); // url -> epoch ms (60s negative cache)
let cachedGpuStatus = {value: null, expiresAt: 0};
let lastGeminiErrorMessage = '';
let lastSynthLatencyMs = 0;
let lastSynthEngine = '';
let geminiRateLimitedUntil = 0;
let activeForegroundTts = 0;

// Background whole-article prefetch queue
const prefetchQueue = [];
const prefetchQueuedKeys = new Set();
let prefetchActiveWorkers = 0;
let prefetchCompletedCount = 0;

export function normalizeEngineMode(raw) {
  const mode = String(raw || '').trim().toLowerCase();
  return VALID_ENGINE_MODES.has(mode) ? mode : 'gemini-first';
}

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

export function normalizeLocalTtsEndpoint(raw, defaultPath = '/tts') {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  let candidate = trimmed;
  if (/^:?\d{2,5}$/.test(candidate)) {
    candidate = `http://127.0.0.1:${candidate.replace(/^:/, '')}`;
  } else if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(candidate)) {
    candidate = `http://${candidate}`;
  }
  try {
    const u = new URL(candidate);
    if ((u.protocol !== 'http:' && u.protocol !== 'https:') || !u.hostname) {
      return '';
    }
    if (!u.pathname || u.pathname === '/') {
      u.pathname = defaultPath;
    }
    return u.toString().replace(/\/+$/, '');
  } catch {
    return '';
  }
}

export function parseLocalGptSovitsUrls(cfg = {}) {
  const rawMulti = String(cfg.gptSovitsUrls || '').trim();
  const rawList = rawMulti
    ? rawMulti.split(/[\r\n,，;；]+/)
    : cfg.gptSovitsUrl
      ? [String(cfg.gptSovitsUrl)]
      : [];
  const out = [];
  const seen = new Set();
  for (const item of rawList) {
    const normalized = normalizeLocalTtsEndpoint(item, '/tts');
    if (normalized && !seen.has(normalized)) {
      seen.add(normalized);
      out.push(normalized);
    }
  }
  return out;
}

function ensureCacheDir() {
  if (!existsSync(CACHE_DIR)) {
    mkdirSync(CACHE_DIR, {recursive: true});
  }
}

const VALID_GEMINI_MODELS = new Set([
  'gemini-3.8-flash-lite-tts',
  'gemini-3.8-flash-tts',
]);

const LOOPBACK_IPS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
const PROXY_FORWARDING_HEADER_SET = new Set([
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'x-forwarded-port',
  'forwarded',
  'x-real-ip',
  'via',
  'cf-connecting-ip',
  'true-client-ip',
]);

export function normalizeGeminiModel(raw) {
  const model = String(raw || '').trim();
  return VALID_GEMINI_MODELS.has(model) ? model : 'gemini-3.8-flash-lite-tts';
}

export function isLoopbackHostHeader(rawHost) {
  const trimmed = String(rawHost || '').trim();
  if (!trimmed) return false;
  try {
    const u = new URL(`http://${trimmed}`);
    return LOOPBACK_HOSTNAMES.has(u.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function isLoopbackUrlOrigin(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed || trimmed.toLowerCase() === 'null') return false;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== 'http:') return false;
    return LOOPBACK_HOSTNAMES.has(u.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function isAdminRoute(pathname) {
  const p = String(pathname || '/').replace(/\/+$/, '') || '/';
  return (
    p === '/' ||
    p === '/api/config' ||
    p === '/api/clear-cache' ||
    p === '/api/shutdown' ||
    (p.startsWith('/api/') && p !== '/api/tts')
  );
}

/**
 * Verifies that an admin request comes directly from the local machine (127.0.0.1 / localhost / ::1)
 * and NOT through Tailscale Serve, reverse proxies, DNS rebinding, or cross-origin webpages.
 */
export function isDirectLocalAdminRequest(req) {
  const remoteAddr = String(req?.socket?.remoteAddress || '').trim();
  if (!LOOPBACK_IPS.has(remoteAddr)) {
    return false;
  }

  const headers = req?.headers || {};
  for (const [rawKey, rawVal] of Object.entries(headers)) {
    if (rawVal === undefined || rawVal === null || rawVal === '') continue;
    const key = rawKey.toLowerCase();
    if (
      PROXY_FORWARDING_HEADER_SET.has(key) ||
      key.startsWith('tailscale-') ||
      key.startsWith('x-tailscale-')
    ) {
      return false;
    }
  }

  if (!isLoopbackHostHeader(headers.host)) {
    return false;
  }

  if (headers.origin !== undefined && !isLoopbackUrlOrigin(headers.origin)) {
    return false;
  }

  if (headers.referer !== undefined && !isLoopbackUrlOrigin(headers.referer)) {
    return false;
  }

  if (String(headers['sec-fetch-site'] || '').toLowerCase() === 'cross-site') {
    return false;
  }

  return true;
}

/**
 * Tightened headers for admin routes (/, /api/config, /api/clear-cache, /api/shutdown):
 * Never emits wildcard Access-Control-Allow-Origin: *; only echoes local loopback Origin.
 */
export function buildAdminHeaders(req, extraHeaders = {}) {
  const headers = {
    'Cache-Control': 'no-store',
    'X-Frame-Options': 'DENY',
    ...extraHeaders,
  };
  const origin = req?.headers?.origin;
  if (origin && isLoopbackUrlOrigin(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Vary'] = 'Origin';
    headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
    headers['Access-Control-Allow-Headers'] = 'Content-Type';
  }
  return headers;
}

export function loadConfig(configPath = CONFIG_PATH) {
  if (!existsSync(configPath)) {
    return {...DEFAULT_CONFIG};
  }
  try {
    const parsed = JSON.parse(readFileSync(configPath, 'utf-8'));
    const merged = {...DEFAULT_CONFIG, ...parsed};
    merged.engineMode = normalizeEngineMode(merged.engineMode);
    merged.geminiModel = normalizeGeminiModel(merged.geminiModel);
    if (typeof merged.httpProxy === 'string') {
      merged.httpProxy = normalizeProxyUrl(merged.httpProxy);
    }
    return merged;
  } catch {
    return {...DEFAULT_CONFIG};
  }
}

export function saveConfig(patch, configPath = CONFIG_PATH) {
  const current = loadConfig(configPath);
  const next = {...current, ...patch};
  delete next.clearGeminiApiKey;
  next.engineMode = normalizeEngineMode(next.engineMode);
  next.geminiModel = normalizeGeminiModel(next.geminiModel);
  if (typeof next.tailscaleUrl === 'string') {
    next.tailscaleUrl = next.tailscaleUrl.trim().replace(/\/+$/, '');
  }
  if (typeof next.httpProxy === 'string') {
    next.httpProxy = normalizeProxyUrl(next.httpProxy);
  }
  if (patch?.clearGeminiApiKey === true) {
    next.geminiApiKey = '';
  } else if (typeof patch?.geminiApiKey === 'string') {
    const trimmedKey = patch.geminiApiKey.trim();
    if (trimmedKey.toUpperCase() === 'CLEAR') {
      next.geminiApiKey = '';
    } else if (trimmedKey.length > 0) {
      next.geminiApiKey = trimmedKey;
    } else {
      // Blank password input from dashboard keeps existing saved API key intact
      next.geminiApiKey = current.geminiApiKey;
    }
  } else {
    next.geminiApiKey = current.geminiApiKey;
  }
  if (typeof next.gptSovitsUrls === 'string') {
    next.gptSovitsUrls = next.gptSovitsUrls.trim();
    const parsedList = parseLocalGptSovitsUrls({gptSovitsUrls: next.gptSovitsUrls});
    if (parsedList.length > 0) {
      next.gptSovitsUrl = parsedList[0];
    }
  }
  writeFileSync(configPath, JSON.stringify(next, null, 2), 'utf-8');
  geminiCooldownUntil.clear();
  localGpuSkipUntil.clear();
  cachedGpuStatus = {value: null, expiresAt: 0};
  lastGeminiErrorMessage = '';
  geminiRateLimitedUntil = 0;
  clearProxyTunnelPool();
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

const directHttpsAgent = new https.Agent({
  keepAlive: true,
  maxSockets: 6,
  keepAliveMsecs: 30000,
});

const proxyTunnelPool = new Map(); // key -> Array<{tlsSocket, tunnelSocket, expiresAt, onIdleClose}>
const MAX_POOLED_TUNNELS_PER_KEY = 3;
const POOLED_TUNNEL_TTL_MS = 45_000;

function destroyTunnelEntry(entry) {
  if (!entry) return;
  try {
    if (entry.tlsSocket && !entry.tlsSocket.destroyed) entry.tlsSocket.destroy();
  } catch {
    // ignore
  }
  try {
    if (entry.tunnelSocket && !entry.tunnelSocket.destroyed) entry.tunnelSocket.destroy();
  } catch {
    // ignore
  }
}

export function clearProxyTunnelPool() {
  for (const list of proxyTunnelPool.values()) {
    for (const entry of list) {
      destroyTunnelEntry(entry);
    }
  }
  proxyTunnelPool.clear();
}

function acquirePooledTunnel(poolKey) {
  const list = proxyTunnelPool.get(poolKey);
  if (!list || list.length === 0) return null;
  const now = Date.now();
  while (list.length > 0) {
    const entry = list.pop();
    if (!entry) continue;
    if (entry.onIdleClose) {
      entry.tlsSocket.off('close', entry.onIdleClose);
      entry.tlsSocket.off('error', entry.onIdleClose);
      entry.tunnelSocket.off('close', entry.onIdleClose);
      entry.tunnelSocket.off('error', entry.onIdleClose);
      entry.onIdleClose = null;
    }
    if (
      entry.expiresAt > now &&
      !entry.tlsSocket.destroyed &&
      !entry.tunnelSocket.destroyed &&
      entry.tlsSocket.writable &&
      entry.tlsSocket.readable
    ) {
      return entry;
    }
    destroyTunnelEntry(entry);
  }
  return null;
}

function releasePooledTunnel(poolKey, entry) {
  if (
    !entry ||
    !entry.tlsSocket ||
    !entry.tunnelSocket ||
    entry.tlsSocket.destroyed ||
    entry.tunnelSocket.destroyed ||
    !entry.tlsSocket.writable ||
    !entry.tlsSocket.readable
  ) {
    destroyTunnelEntry(entry);
    return;
  }

  let list = proxyTunnelPool.get(poolKey);
  if (!list) {
    list = [];
    proxyTunnelPool.set(poolKey, list);
  }
  if (list.length >= MAX_POOLED_TUNNELS_PER_KEY) {
    destroyTunnelEntry(entry);
    return;
  }

  entry.expiresAt = Date.now() + POOLED_TUNNEL_TTL_MS;
  const onIdleClose = () => {
    const current = proxyTunnelPool.get(poolKey);
    if (current) {
      const idx = current.indexOf(entry);
      if (idx !== -1) current.splice(idx, 1);
    }
    destroyTunnelEntry(entry);
  };
  entry.onIdleClose = onIdleClose;
  entry.tlsSocket.once('close', onIdleClose);
  entry.tlsSocket.once('error', onIdleClose);
  entry.tunnelSocket.once('close', onIdleClose);
  entry.tunnelSocket.once('error', onIdleClose);
  list.push(entry);
}

async function openFreshTlsOverProxy({u, proxyUrl, timeoutMs, tlsOptions}) {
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

    const cleanup = () => {
      clearTimeout(timer);
      tlsSocket.off('secureConnect', onSecure);
      tlsSocket.off('error', onErr);
      tunnelSocket.off('error', onErr);
    };

    const onSecure = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({tlsSocket, tunnelSocket, expiresAt: 0, onIdleClose: null});
    };

    const onErr = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      destroyTunnelEntry({tlsSocket, tunnelSocket});
      reject(err);
    };

    const timer = setTimeout(() => {
      onErr(new Error('代理 TLS 握手超时'));
    }, remainingMs);

    tlsSocket.once('secureConnect', onSecure);
    tlsSocket.once('error', onErr);
    tunnelSocket.once('error', onErr);
  });
}

function sendHttpOverTlsEntry({entry, poolKey, u, method, reqHeaders, bodyBuf, timeoutMs, reused}) {
  const {tlsSocket, tunnelSocket} = entry;

  return new Promise((resolve, reject) => {
    let settled = false;
    let headersParsed = false;
    let status = 0;
    let parsedHeaders = {};
    let recvBuf = Buffer.alloc(0);

    const detach = () => {
      clearTimeout(overallTimer);
      tlsSocket.off('data', onData);
      tlsSocket.off('end', onEnd);
      tlsSocket.off('error', onErr);
      tunnelSocket.off('error', onErr);
    };

    const finishOk = (buffer, canKeepAlive) => {
      if (settled) return;
      settled = true;
      detach();
      const connHeader = String(parsedHeaders['connection'] || '').toLowerCase();
      if (canKeepAlive && !connHeader.includes('close')) {
        releasePooledTunnel(poolKey, entry);
      } else {
        destroyTunnelEntry(entry);
      }
      resolve({status, headers: parsedHeaders, buffer, reusedTunnel: reused});
    };

    const finishErr = (err) => {
      if (settled) return;
      settled = true;
      detach();
      destroyTunnelEntry(entry);
      reject(err);
    };

    const overallTimer = setTimeout(() => {
      finishErr(new Error('请求超时'));
    }, timeoutMs);

    const headerLines = [
      `${method} ${u.pathname}${u.search} HTTP/1.1`,
      `Host: ${u.port ? `${u.hostname}:${u.port}` : u.hostname}`,
      'Connection: keep-alive',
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

    const onData = (chunk) => {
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
          finishOk(decoded.buffer, true);
        }
        return;
      }

      const clRaw = parsedHeaders['content-length'];
      if (clRaw !== undefined && Number.isFinite(Number(clRaw))) {
        const expectedLen = Math.max(0, Number(clRaw));
        if (recvBuf.length >= expectedLen) {
          const cleanBoundary = recvBuf.length === expectedLen;
          finishOk(Buffer.from(recvBuf.subarray(0, expectedLen)), cleanBoundary);
        }
      }
    };

    const onEnd = () => {
      if (settled) return;
      if (!headersParsed) {
        finishErr(new Error('代理响应不完整'));
        return;
      }
      const te = String(parsedHeaders['transfer-encoding'] || '').toLowerCase();
      if (te.includes('chunked')) {
        finishOk(decodeChunkedBuffer(recvBuf).buffer, false);
      } else {
        finishOk(recvBuf, false);
      }
    };

    const onErr = (err) => {
      finishErr(err);
    };

    tlsSocket.on('data', onData);
    tlsSocket.on('end', onEnd);
    tlsSocket.on('error', onErr);
    tunnelSocket.on('error', onErr);

    try {
      tlsSocket.write(Buffer.from(`${headerLines.join('\r\n')}\r\n\r\n`, 'latin1'));
      if (bodyBuf && bodyBuf.length > 0) {
        tlsSocket.write(bodyBuf);
      }
    } catch (err) {
      finishErr(err);
    }
  });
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
  const poolKey = `${proxyUrl}|${u.hostname}:${Number(u.port) || 443}`;
  const pooled = acquirePooledTunnel(poolKey);
  if (pooled) {
    try {
      return await sendHttpOverTlsEntry({
        entry: pooled,
        poolKey,
        u,
        method,
        reqHeaders,
        bodyBuf,
        timeoutMs,
        reused: true,
      });
    } catch {
      // Stale keep-alive socket; transparently fall back to a fresh tunnel
    }
  }

  const startedAt = Date.now();
  const fresh = await openFreshTlsOverProxy({u, proxyUrl, timeoutMs, tlsOptions});
  const remainingMs = Math.max(500, timeoutMs - (Date.now() - startedAt));
  return sendHttpOverTlsEntry({
    entry: fresh,
    poolKey,
    u,
    method,
    reqHeaders,
    bodyBuf,
    timeoutMs: remainingMs,
    reused: false,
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
        ...(u.protocol === 'https:' && !tlsOptions ? {agent: directHttpsAgent} : {}),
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
            reusedTunnel: false,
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

export function getGeminiModelOrder(primary) {
  const normalizedPrimary = normalizeGeminiModel(primary);
  const fallback =
    normalizedPrimary === 'gemini-3.8-flash-tts'
      ? 'gemini-3.8-flash-lite-tts'
      : 'gemini-3.8-flash-tts';
  const unique = [normalizedPrimary, fallback];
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
  let allRateLimited = true;
  let hadNetworkFailure = false;

  const tryOneModel = async (model) => {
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
      safetySettings: [
        {category: 'HARM_CATEGORY_HARASSMENT', threshold: 'BLOCK_NONE'},
        {category: 'HARM_CATEGORY_HATE_SPEECH', threshold: 'BLOCK_NONE'},
        {category: 'HARM_CATEGORY_SEXUALLY_EXPLICIT', threshold: 'BLOCK_NONE'},
        {category: 'HARM_CATEGORY_DANGEROUS_CONTENT', threshold: 'BLOCK_NONE'},
      ],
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
    const t0 = Date.now();
    const res = await httpRequestBuffer(url, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body,
      timeoutMs: 12000,
      proxyUrl: effectiveProxy,
    });
    const elapsedMs = Date.now() - t0;

    const data = JSON.parse(res.buffer.toString('utf-8') || '{}');
    if (res.status === 429) {
      geminiCooldownUntil.set(model, Date.now() + 62_000);
      geminiRateLimitedUntil = Date.now() + 62_000;
      return {ok: false, rateLimited: true, error: new Error(`Gemini ${model} 触发 429 限速`)};
    }
    if (res.status === 404 || res.status === 400) {
      geminiCooldownUntil.set(model, Date.now() + 300_000);
      return {ok: false, rateLimited: false, error: new Error(data?.error?.message || `HTTP ${res.status}`)};
    }
    if (res.status < 200 || res.status >= 300) {
      if (res.status === 401 || res.status === 403) {
        const authErr = new Error('Gemini API Key 无效或无权限');
        authErr.fatal = true;
        return {ok: false, rateLimited: false, error: authErr};
      }
      return {ok: false, rateLimited: false, error: new Error(data?.error?.message || `HTTP ${res.status}`)};
    }

    const parts = data?.candidates?.[0]?.content?.parts || [];
    const audioPart = parts.find((p) => p?.inlineData?.data);
    if (!audioPart?.inlineData?.data) {
      const blockReason =
        data?.promptFeedback?.blockReason || data?.candidates?.[0]?.finishReason || '';
      if (blockReason && blockReason !== 'STOP') {
        console.warn(`[Gemini] 第三方服务拒绝合成该段 (原因: ${blockReason})，原文未做删改`);
        return {
          ok: false,
          rateLimited: false,
          contentBlocked: true,
          error: new Error(`第三方服务 (Gemini) 内容审核拦截 (${blockReason})`),
        };
      }
      return {ok: false, rateLimited: false, error: new Error('Gemini 未返回音频数据')};
    }

    const rawBytes = Buffer.from(audioPart.inlineData.data, 'base64');
    const mime = String(audioPart.inlineData.mimeType || '').toLowerCase();
    const isRiff =
      rawBytes.length >= 12 &&
      rawBytes.toString('ascii', 0, 4) === 'RIFF' &&
      rawBytes.toString('ascii', 8, 12) === 'WAVE';

    let finalBuffer = rawBytes;
    let contentType = 'audio/wav';
    if (isRiff) {
      contentType = 'audio/wav';
    } else if (mime.includes('mpeg') || mime.includes('mp3')) {
      contentType = 'audio/mpeg';
    } else {
      const rateMatch = mime.match(/rate=(\d+)/);
      const sampleRate = rateMatch ? Number(rateMatch[1]) : 24000;
      finalBuffer = pcm16ToWavBuffer(rawBytes, sampleRate);
      contentType = 'audio/wav';
    }

    lastGeminiErrorMessage = '';
    const routeTag = effectiveProxy
      ? res.reusedTunnel
        ? '代理·复用连接'
        : '代理·新建连接'
      : '直连';
    console.log(
      `[Gemini] ${text.length}字 | ${elapsedMs}ms | ${model} | ${routeTag} | ${(finalBuffer.length / 1024).toFixed(0)}KB`,
    );
    return {
      ok: true,
      result: {
        buffer: finalBuffer,
        contentType,
        engine: `gemini:${model}`,
        latencyMs: elapsedMs,
      },
    };
  };

  for (const model of models) {
    try {
      const attempt = await tryOneModel(model);
      if (attempt.ok) return attempt.result;
      lastError = attempt.error;
      if (attempt.error?.fatal) {
        lastGeminiErrorMessage = String(attempt.error.message).slice(0, 140);
        throw attempt.error;
      }
      if (attempt.contentBlocked) {
        allRateLimited = false;
        break;
      }
      if (!attempt.rateLimited) {
        allRateLimited = false;
      }
    } catch (err) {
      lastError = err;
      allRateLimited = false;
      if (String(err?.message || '').includes('无效或无权限')) {
        lastGeminiErrorMessage = String(err.message).slice(0, 140);
        throw err;
      }
      if (isNetworkOrProxyError(err)) {
        hadNetworkFailure = true;
        break;
      }
    }
  }

  // If every model hit 429 in one pass, wait briefly once and retry the primary model
  if (allRateLimited && !hadNetworkFailure && models.length > 0) {
    console.log('[Gemini] 全部免费模型短时限流 (429)，等待 2.5 秒自动重试一次…');
    await new Promise((r) => setTimeout(r, 2500));
    try {
      const retry = await tryOneModel(models[0]);
      if (retry.ok) return retry.result;
      lastError = retry.error;
    } catch (err) {
      lastError = err;
    }
  }

  lastGeminiErrorMessage = String(lastError?.message || 'Gemini 暂时不可用').slice(0, 140);
  throw lastError || new Error('Gemini 暂时不可用');
}

// ============================================================================
// Tier 2: Local / 4060 PC GPU Bridge (Multi-Endpoint GPT-SoVITS 9880 + Kokoro)
// ============================================================================

export function resetLocalGpuProbeCache() {
  localGpuSkipUntil.clear();
  cachedGpuStatus = {value: null, expiresAt: 0};
}

function isLoopbackHost(hostnameStr) {
  const h = String(hostnameStr || '').toLowerCase();
  return h === '127.0.0.1' || h === 'localhost' || h === '::1';
}

export function isLocalPortReachable(urlStr, timeoutMs = undefined) {
  return new Promise((resolve) => {
    let u;
    try {
      u = new URL(urlStr);
    } catch {
      resolve(false);
      return;
    }

    const effectiveTimeout = timeoutMs ?? (isLoopbackHost(u.hostname) ? 350 : 650);
    const port = Number(u.port) || (u.protocol === 'https:' ? 443 : 80);
    let settled = false;
    const sock = net.connect({host: u.hostname, port});

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      sock.destroy();
      resolve(false);
    }, effectiveTimeout);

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
  const open = await isLocalPortReachable(urlStr);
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

  const gptUrls = parseLocalGptSovitsUrls(cfg);
  const checkGptList = async () => {
    for (const gptUrl of gptUrls) {
      try {
        const open = await isLocalPortReachable(gptUrl);
        if (!open) {
          localGpuSkipUntil.set(gptUrl, Date.now() + 60_000);
          continue;
        }
        const u = new URL(gptUrl);
        const r = await httpRequestBuffer(`${u.origin}/`, {method: 'GET', timeoutMs: 700});
        if (r.status > 0 && r.status < 500) {
          return {ready: true, type: 'gpt-sovits', endpoint: u.host};
        }
      } catch {
        // try next endpoint
      }
    }
    return null;
  };

  const checkKokoro = async () => {
    if (!cfg.kokoroUrl) return null;
    try {
      const open = await isLocalPortReachable(cfg.kokoroUrl);
      if (!open) {
        localGpuSkipUntil.set(cfg.kokoroUrl, Date.now() + 60_000);
        return null;
      }
      const kokoroHealth = cfg.kokoroUrl.replace(/\/v1\/audio\/speech.*$/i, '/health');
      const r = await httpRequestBuffer(kokoroHealth, {method: 'GET', timeoutMs: 550});
      if (r.status >= 200 && r.status < 300) {
        return {ready: true, type: 'kokoro', endpoint: new URL(cfg.kokoroUrl).host};
      }
    } catch {
      // ignore
    }
    return null;
  };

  const [gptRes, kokoroRes] = await Promise.all([checkGptList(), checkKokoro()]);
  const result = gptRes || kokoroRes || {ready: false, type: null, endpoint: ''};
  cachedGpuStatus = {value: result, expiresAt: Date.now() + 15_000};
  return result;
}

export async function trySynthesizeLocalGpu({text, cfg, reqOverrides = {}}) {
  const gptUrls = parseLocalGptSovitsUrls(cfg);
  for (const gptUrl of gptUrls) {
    if (!(await shouldTryLocalUrl(gptUrl))) continue;
    const t0 = Date.now();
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
        timeoutMs: 15000,
      });
      if (res.status >= 200 && res.status < 300 && res.buffer.length > 100) {
        const elapsedMs = Date.now() - t0;
        const hostLabel = new URL(gptUrl).host;
        console.log(
          `[本地GPU] ${text.length}字 | ${elapsedMs}ms | gpt-sovits (${hostLabel}) | ${(res.buffer.length / 1024).toFixed(0)}KB`,
        );
        return {
          buffer: res.buffer,
          contentType: res.headers['content-type'] || 'audio/wav',
          engine: `gpt-sovits:${hostLabel}`,
          latencyMs: elapsedMs,
        };
      }
    } catch {
      localGpuSkipUntil.set(gptUrl, Date.now() + 60_000);
    }
  }

  if (cfg.kokoroUrl && (await shouldTryLocalUrl(cfg.kokoroUrl))) {
    const t0 = Date.now();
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
        const elapsedMs = Date.now() - t0;
        console.log(
          `[本地GPU] ${text.length}字 | ${elapsedMs}ms | kokoro | ${(res.buffer.length / 1024).toFixed(0)}KB`,
        );
        return {
          buffer: res.buffer,
          contentType: res.headers['content-type'] || 'audio/mpeg',
          engine: 'kokoro-gpu',
          latencyMs: elapsedMs,
        };
      }
    } catch {
      localGpuSkipUntil.set(cfg.kokoroUrl, Date.now() + 60_000);
    }
  }

  return null;
}

// ============================================================================
// Pure 2-Tier Synthesis Cascade (Gemini <-> Local/4060 GPU, ZERO Edge Fallback)
// ============================================================================

function computeEffectiveCacheHash({text, cfg, reqOverrides = {}}) {
  const clipped = text.trim().slice(0, 1500);
  const voice = reqOverrides.geminiVoice || cfg.geminiVoice || 'Leda';
  const model = reqOverrides.geminiModel || cfg.geminiModel || 'gemini-3.8-flash-lite-tts';
  const style = reqOverrides.stylePrompt || cfg.geminiStylePrompt || DEFAULT_GEMINI_STYLE;
  const engineMode = normalizeEngineMode(reqOverrides.engineMode || cfg.engineMode);
  const refAudio = String(reqOverrides.ref_audio_path || cfg.gptSovitsRefAudioPath || '').trim();
  const promptText = String(reqOverrides.prompt_text || cfg.gptSovitsPromptText || '').trim();
  const promptLang = String(reqOverrides.prompt_lang || cfg.gptSovitsPromptLang || 'zh').trim();
  const textLang = String(reqOverrides.text_lang || cfg.gptSovitsTextLang || 'zh').trim();
  return computeCacheHash({
    text: clipped,
    voice: `${voice}|${refAudio}|${promptLang}|${textLang}`,
    model,
    style: `${style}|${promptText}`,
    modeHint: `v3:${engineMode}`,
  });
}

export async function synthesizeWithCascade({text, cfg, reqOverrides = {}, skipCache = false}) {
  const clipped = text.trim().slice(0, 1500);
  const voice = reqOverrides.geminiVoice || cfg.geminiVoice || 'Leda';
  const model = reqOverrides.geminiModel || cfg.geminiModel || 'gemini-3.8-flash-lite-tts';
  const style = reqOverrides.stylePrompt || cfg.geminiStylePrompt || DEFAULT_GEMINI_STYLE;
  const apiKey = reqOverrides.geminiApiKey || cfg.geminiApiKey || '';
  const engineMode = normalizeEngineMode(reqOverrides.engineMode || cfg.engineMode);

  const primaryHash = computeEffectiveCacheHash({text: clipped, cfg, reqOverrides});

  if (!skipCache) {
    const tCache = Date.now();
    const diskHit = readDiskCache(primaryHash);
    if (diskHit) {
      const ms = Math.max(1, Date.now() - tCache);
      lastSynthLatencyMs = ms;
      lastSynthEngine = diskHit.engine;
      console.log(
        `[缓存命中] ${clipped.length}字 | ${ms}ms | ${(diskHit.buffer.length / 1024).toFixed(0)}KB`,
      );
      return {...diskHit, latencyMs: ms};
    }
  }

  if (inFlightSynth.has(primaryHash)) {
    return inFlightSynth.get(primaryHash);
  }

  const workPromise = (async () => {
    const tTotal = Date.now();
    let geminiErr = null;

    if (engineMode === 'local-only') {
      const gpuRes = await trySynthesizeLocalGpu({text: clipped, cfg, reqOverrides});
      if (gpuRes) {
        writeDiskCache(primaryHash, gpuRes.buffer, gpuRes.contentType);
        lastSynthLatencyMs = gpuRes.latencyMs || Date.now() - tTotal;
        lastSynthEngine = gpuRes.engine;
        return gpuRes;
      }
      throw new Error(
        '当前为「仅本地模型」模式，但本机和 4060 电脑的 GPT-SoVITS 接口均未连通。请先启动 GPT-SoVITS，或切换为「Gemini 优先」。',
      );
    }

    // Tier 1: Gemini TTS via PC (with keep-alive proxy tunnel & multi-model 429 rotation)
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
        lastSynthLatencyMs = res.latencyMs || Date.now() - tTotal;
        lastSynthEngine = res.engine;
        return res;
      } catch (err) {
        geminiErr = err;
        if (engineMode === 'gemini-only') {
          console.log(`[仅Gemini] 合成失败：${err.message}`);
          throw new Error(`Gemini 合成失败：${err.message}`);
        }
        console.log(`[接力] Gemini 暂不可用 (${err.message})，尝试本机/4060 本地模型…`);
      }
    } else if (engineMode === 'gemini-only') {
      throw new Error('当前为「仅 Gemini」模式，请先在电脑控制台填写 Gemini API Key 并保存。');
    }

    // Tier 2: Local / 4060 PC GPU (GPT-SoVITS / Kokoro)
    const gpuRes = await trySynthesizeLocalGpu({text: clipped, cfg, reqOverrides});
    if (gpuRes) {
      writeDiskCache(primaryHash, gpuRes.buffer, gpuRes.contentType);
      lastSynthLatencyMs = gpuRes.latencyMs || Date.now() - tTotal;
      lastSynthEngine = gpuRes.engine;
      return {
        ...gpuRes,
        geminiError: geminiErr?.message || '',
      };
    }

    if (geminiErr) {
      throw new Error(
        `Gemini 合成失败（${geminiErr.message}），且本机/4060 本地模型未启动。请检查电脑代理与 API Key，或开启 4060 电脑的 GPT-SoVITS。`,
      );
    }
    throw new Error('尚未填写 Gemini API Key，且本机/4060 本地模型未启动。请在电脑控制台完成配置。');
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
    const key = computeEffectiveCacheHash({text: clean, cfg, reqOverrides});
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
  const desiredWorkers = Date.now() < geminiRateLimitedUntil ? 1 : 2;
  while (prefetchActiveWorkers < desiredWorkers && prefetchQueue.length > 0) {
    void runPrefetchWorker();
  }
}

async function runPrefetchWorker() {
  prefetchActiveWorkers += 1;
  try {
    while (prefetchQueue.length > 0) {
      if (prefetchActiveWorkers > 1 && Date.now() < geminiRateLimitedUntil) {
        break;
      }
      while (activeForegroundTts > 0) {
        await new Promise((r) => setTimeout(r, 150));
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
      const paceMs = Date.now() < geminiRateLimitedUntil ? 1200 : 150;
      await new Promise((r) => setTimeout(r, paceMs));
    }
  } finally {
    prefetchActiveWorkers = Math.max(0, prefetchActiveWorkers - 1);
  }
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
  const engineMode = normalizeEngineMode(cfg.engineMode);
  const gptUrlsDisplay = String(cfg.gptSovitsUrls || cfg.gptSovitsUrl || 'http://127.0.0.1:9880/tts');

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>清韵听书 · 极速 Gemini 代理与本地模型控制台</title>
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
    input, select, textarea { width: 100%; box-sizing: border-box; padding: 10px 12px; border: 1px solid #D8C9AA; border-radius: 10px; font-size: 13px; background: #FAF8F3; font-family: inherit; }
    textarea { min-height: 62px; resize: vertical; }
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
        <span class="pill ok">🟢 后端 ${BACKEND_VERSION} · 端口 127.0.0.1:${activePort}</span>
        <span class="pill ${cfg.geminiApiKey ? 'ok' : 'warn'}">${cfg.geminiApiKey ? '⚡ Gemini 隧道复用已就绪' : '🔑 待填写 Gemini API Key'}</span>
        <span class="pill ${gpuStatus.ready ? 'ok' : 'warn'}">${gpuStatus.ready ? `🚀 本地模型已连通 (${gpuStatus.type}${gpuStatus.endpoint ? ` · ${gpuStatus.endpoint}` : ''})` : '⏸️ 本地/4060 GPT-SoVITS 未开启（可选）'}</span>
        <span class="pill ok">💾 硬盘缓存：${cacheStats.count} 段 (${mb} MB) · 预合成队列 ${prefetchQueue.length}</span>
        ${lastSynthLatencyMs > 0 ? `<span class="pill ok">⏱️ 最近耗时：${lastSynthLatencyMs}ms (${escapeHtml(lastSynthEngine)})</span>` : ''}
      </div>
      <h1>清韵听书 · 极速语音后端控制台 (${escapeHtml(cfg.pcName)})</h1>
      <p>已彻底移除晓晓/Edge 兜底。本后端启用 <strong>TLS 长连接复用 + 双路并发后台预合成 + 硬盘缓存</strong>；手机只连这一台主后端，主后端自动调度 <strong>① Gemini 免费 TTS ➔ ② 本机 / 4060 电脑 GPT-SoVITS</strong>。</p>
    </div>

    <form class="card" id="cfgForm">
      <h2>1. 引擎与代理配置（保存后立即写入本机 config.json）</h2>
      <div class="grid">
        <div class="field">
          <label>语音引擎策略</label>
          <select name="engineMode">
            <option value="gemini-first" ${engineMode === 'gemini-first' ? 'selected' : ''}>Gemini 优先 ➔ 本机/4060 本地模型（推荐）</option>
            <option value="gemini-only" ${engineMode === 'gemini-only' ? 'selected' : ''}>仅 Gemini（不切本地模型）</option>
            <option value="local-only" ${engineMode === 'local-only' ? 'selected' : ''}>仅本地模型（只用本机/4060 GPT-SoVITS）</option>
          </select>
        </div>
        <div class="field">
          <label>Gemini 免费 API Key（AIza...）</label>
          <input name="geminiApiKey" type="password" autocomplete="off" placeholder="${cfg.geminiApiKey ? '已安全保存密钥（留空保持不变；填新 Key 覆盖；填 CLEAR 清空）' : '粘贴 AIza... 开头的免费 Key'}" value="" />
        </div>
        <div class="field">
          <label>本机网络代理地址（Clash / v2ray 端口，选填）</label>
          <input name="httpProxy" placeholder="例如 127.0.0.1:7890 或 http://127.0.0.1:7897" value="${escapeHtml(cfg.httpProxy)}" />
          <div class="hint">直接填 <code>127.0.0.1:7890</code> 即可（自动补全 <code>http://</code>，并复用 TLS 长连接加速）。</div>
        </div>
        <div class="field">
          <label>首选 Gemini 免费模型</label>
          <select name="geminiModel">
            <option value="gemini-3.8-flash-lite-tts" ${cfg.geminiModel === 'gemini-3.8-flash-lite-tts' ? 'selected' : ''}>gemini-3.8-flash-lite-tts（最快 · 推荐）</option>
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
        <div class="field">
          <label>这台电脑的 Tailscale 永久 HTTPS 网址</label>
          <input name="tailscaleUrl" placeholder="例如 https://my-pc.tailxxxx.ts.net" value="${escapeHtml(effectiveTailscale)}" />
          <div class="hint">终端执行一次 <code>tailscale serve --bg ${activePort}</code> 即把本机 ${activePort} 端口映射成永久 HTTPS。</div>
        </div>
      </div>

      <div class="field">
        <label>朗读风格提示词（Style）</label>
        <input name="geminiStylePrompt" value="${escapeHtml(cfg.geminiStylePrompt)}" />
      </div>

      <div class="field">
        <label>本地模型接口（GPT-SoVITS，支持本机 + 4060 电脑多地址，逗号或换行分隔，按顺序自动尝试）</label>
        <textarea name="gptSovitsUrls" placeholder="http://127.0.0.1:9880/tts&#10;http://192.168.1.100:9880/tts">${escapeHtml(gptUrlsDisplay)}</textarea>
        <div class="hint">若 4060 电脑只跑 GPT-SoVITS，把它的局域网或 Tailscale 地址（如 <code>http://192.168.1.88:9880/tts</code>）另起一行填在下面即可；未开启的地址会自动跳过（60 秒免重复探测）。</div>
      </div>

      <div class="grid">
        <div class="field">
          <label>可选：GPT-SoVITS 参考音频路径（仅本地模型需要）</label>
          <input name="gptSovitsRefAudioPath" placeholder="例如 D:/GPT-SoVITS/ref/jok.wav" value="${escapeHtml(cfg.gptSovitsRefAudioPath)}" />
        </div>
        <div class="field">
          <label>可选：GPT-SoVITS 参考台词（仅本地模型需要）</label>
          <input name="gptSovitsPromptText" placeholder="填写参考音频里说的那句话" value="${escapeHtml(cfg.gptSovitsPromptText)}" />
        </div>
      </div>

      <div style="display:flex; flex-wrap:wrap; align-items:center; gap:10px; margin-top:8px;">
        <button type="submit" class="btn">💾 保存配置到本机</button>
        <button type="button" class="btn sec" onclick="testAudition()">🔊 试听一句（顺便测速）</button>
        <button type="button" class="btn sec" onclick="clearCache()">🗑️ 清空硬盘缓存</button>
        <span id="msg" class="status-msg"></span>
      </div>
    </form>

    <div class="card">
      <h2>2. Tailscale 连接手机指南</h2>
      <p>① 主电脑和 iPhone 登录同一个 <strong>Tailscale</strong> 账号；</p>
      <p>② 在主电脑终端（PowerShell / CMD）执行下面这一行命令（只需一次）：</p>
      <div class="code">tailscale serve --bg ${activePort}</div>
      <p style="margin-top:10px;">③ 把 <code>${escapeHtml(effectiveTailscale || 'https://这台电脑名.tailxxxx.ts.net')}</code> 填入手机「清韵听书」➔ 设置 ➔ <strong>模式二（电脑后端）</strong>，或直接扫码绑定：</p>
      ${
        qrPc1Svg && qrPc2Svg
          ? `<div class="grid" style="margin-top:14px;">
               <div class="qr-card">
                 <div style="font-size:13px; font-weight:600; color:#8C4A32; margin-bottom:8px;">📱 扫码绑定为主电脑（电脑 1）</div>
                 <div style="display:inline-block; padding:8px; background:#FFF; border:1px solid #E5DFD2; border-radius:12px;">${qrPc1Svg}</div>
               </div>
               <div class="qr-card">
                 <div style="font-size:13px; font-weight:600; color:#8C4A32; margin-bottom:8px;">📱 扫码绑定为备用电脑（电脑 2）</div>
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
        const errData = await r.json().catch(() => ({}));
        msg.style.color = '#B91C1C';
        msg.textContent = '❌ 保存失败：' + (errData.error || r.status);
      }
    });

    async function testAudition() {
      msg.style.color = '#92400E';
      msg.textContent = '⏳ 正在合成试听音频…';
      const t0 = performance.now();
      try {
        const res = await fetch('/tts', {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({
            text: '你好呀，新版极速语音后端已经跑通，长连接复用和双路预合成都已开启。',
            skipCache: true
          })
        });
        if (!res.ok) {
          const t = await res.text();
          let errMsg = t;
          try { errMsg = JSON.parse(t).error || t; } catch {}
          throw new Error(errMsg);
        }
        const eng = res.headers.get('X-Qingyun-Engine') || 'ok';
        const latencyMs = res.headers.get('X-Qingyun-Latency-Ms') || Math.round(performance.now() - t0);
        const rawGeminiErr = res.headers.get('X-Qingyun-Gemini-Error') || '';
        const geminiErr = rawGeminiErr ? decodeURIComponent(rawGeminiErr) : '';
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        new Audio(url).play();
        if (eng.startsWith('gemini:')) {
          msg.style.color = '#176B3A';
          msg.textContent = '✅ 试听成功！引擎：' + eng + ' · 耗时 ' + latencyMs + 'ms';
        } else if (geminiErr) {
          msg.style.color = '#B45309';
          msg.textContent = '⚠️ 已由本地模型出声（' + eng + ' · ' + latencyMs + 'ms）｜Gemini 原因：' + geminiErr;
        } else {
          msg.style.color = '#176B3A';
          msg.textContent = '✅ 试听成功！引擎：' + eng + ' · 耗时 ' + latencyMs + 'ms';
        }
      } catch (err) {
        msg.style.color = '#B91C1C';
        msg.textContent = '❌ 试听失败：' + err.message;
      }
    }

    async function clearCache() {
      const r = await fetch('/api/clear-cache', {method: 'POST'});
      if (!r.ok) {
        const errData = await r.json().catch(() => ({}));
        msg.style.color = '#B91C1C';
        msg.textContent = '❌ 清理缓存失败：' + (errData.error || r.status);
        return;
      }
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

const ADMIN_FORBIDDEN_ERROR =
  '管理接口仅限本机直连访问 (127.0.0.1 / localhost)，禁止通过反向代理或跨域调用';

export function startPcServer(options = {}) {
  const normalizedOpts =
    typeof options === 'number'
      ? {
          port: options,
          autoOpenBrowser: false,
          configPath: CONFIG_PATH,
          exitOnShutdown: true,
        }
      : {
          port: options.port ?? DEFAULT_PORT,
          autoOpenBrowser: Boolean(options.autoOpenBrowser),
          configPath: options.configPath || CONFIG_PATH,
          exitOnShutdown: options.exitOnShutdown !== false,
        };

  let activePort = normalizedOpts.port;
  let upgradeRetried = false;
  ensureCacheDir();
  void probeTailscaleDomain();

  const server = createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://127.0.0.1:${activePort || DEFAULT_PORT}`);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    if (req.method === 'OPTIONS') {
      if (isAdminRoute(path)) {
        if (!isDirectLocalAdminRequest(req)) {
          res.writeHead(
            403,
            buildAdminHeaders(req, {'Content-Type': 'application/json; charset=utf-8'}),
          );
          res.end(JSON.stringify({error: ADMIN_FORBIDDEN_ERROR}));
          return;
        }
        res.writeHead(204, buildAdminHeaders(req));
        res.end();
        return;
      }
      res.writeHead(204, CORS_HEADERS);
      res.end();
      return;
    }

    const cfg = loadConfig(normalizedOpts.configPath);

    if (req.method === 'GET' && path === '/health') {
      const gpu = await detectLocalGpuStatus(cfg);
      const cacheStats = getDiskCacheStats();
      const engineMode = normalizeEngineMode(cfg.engineMode);
      const engineLabel =
        engineMode === 'local-only'
          ? gpu.ready
            ? gpu.type
            : 'local-offline'
          : engineMode === 'gemini-only'
            ? cfg.geminiApiKey
              ? 'gemini-only'
              : 'gemini-unconfigured'
            : cfg.geminiApiKey
              ? gpu.ready
                ? `gemini+${gpu.type}`
                : 'gemini'
              : gpu.ready
                ? gpu.type
                : 'unconfigured';

      res.writeHead(200, {...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8'});
      res.end(
        JSON.stringify({
          ok: true,
          app: 'qingyun-pc-backend',
          version: BACKEND_VERSION,
          name: cfg.pcName,
          engineMode,
          geminiReady: Boolean(cfg.geminiApiKey),
          proxyConfigured: Boolean(cfg.httpProxy),
          lastGeminiError: lastGeminiErrorMessage,
          lastLatencyMs: lastSynthLatencyMs,
          lastEngine: lastSynthEngine,
          gpuReady: gpu.ready,
          gpuType: gpu.type,
          gpuEndpoint: gpu.endpoint || '',
          cacheCount: cacheStats.count,
          prefetchQueued: prefetchQueue.length,
          prefetchCompleted: prefetchCompletedCount,
          engine: engineLabel,
        }),
      );
      return;
    }

    if (req.method === 'POST' && path === '/api/shutdown') {
      if (!isDirectLocalAdminRequest(req)) {
        res.writeHead(
          403,
          buildAdminHeaders(req, {'Content-Type': 'application/json; charset=utf-8'}),
        );
        res.end(JSON.stringify({error: ADMIN_FORBIDDEN_ERROR}));
        return;
      }
      res.writeHead(
        200,
        buildAdminHeaders(req, {'Content-Type': 'application/json; charset=utf-8'}),
      );
      res.end(JSON.stringify({ok: true}));
      console.log('[系统] 收到新版后端接管请求，正在平滑退出旧进程…');
      clearProxyTunnelPool();
      if (normalizedOpts.exitOnShutdown) {
        server.close(() => process.exit(0));
        setTimeout(() => process.exit(0), 500);
      } else {
        server.close();
      }
      return;
    }

    if (req.method === 'POST' && path === '/api/config') {
      if (!isDirectLocalAdminRequest(req)) {
        res.writeHead(
          403,
          buildAdminHeaders(req, {'Content-Type': 'application/json; charset=utf-8'}),
        );
        res.end(JSON.stringify({error: ADMIN_FORBIDDEN_ERROR}));
        return;
      }
      try {
        const body = await readJsonBody(req);
        saveConfig(body, normalizedOpts.configPath);
        res.writeHead(
          200,
          buildAdminHeaders(req, {'Content-Type': 'application/json; charset=utf-8'}),
        );
        res.end(JSON.stringify({ok: true}));
      } catch (err) {
        res.writeHead(
          400,
          buildAdminHeaders(req, {'Content-Type': 'application/json; charset=utf-8'}),
        );
        res.end(JSON.stringify({error: err.message}));
      }
      return;
    }

    if (req.method === 'POST' && path === '/api/clear-cache') {
      if (!isDirectLocalAdminRequest(req)) {
        res.writeHead(
          403,
          buildAdminHeaders(req, {'Content-Type': 'application/json; charset=utf-8'}),
        );
        res.end(JSON.stringify({error: ADMIN_FORBIDDEN_ERROR}));
        return;
      }
      clearDiskCache();
      res.writeHead(
        200,
        buildAdminHeaders(req, {'Content-Type': 'application/json; charset=utf-8'}),
      );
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
      res.writeHead(
        200,
        buildAdminHeaders(req, {'Content-Type': 'text/html; charset=utf-8'}),
      );
      res.end(html);
      return;
    }

    if (path === '/tts' || path === '/api/tts' || path === '/v1/audio/speech') {
      let isForeground = true;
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
          if (body.priority === 'prefetch') {
            isForeground = false;
          }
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

        if (isForeground) {
          activeForegroundTts += 1;
        }

        const tReq = Date.now();
        const result = await synthesizeWithCascade({
          text,
          cfg,
          reqOverrides,
          skipCache,
        });
        const latencyMs = result.latencyMs ?? Math.max(1, Date.now() - tReq);

        const headers = {
          ...CORS_HEADERS,
          'Content-Type': result.contentType,
          'X-Qingyun-Engine': result.engine,
          'X-Qingyun-Latency-Ms': String(latencyMs),
          'X-Qingyun-Backend-Version': BACKEND_VERSION,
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
        if (isForeground) {
          activeForegroundTts = Math.max(0, activeForegroundTts - 1);
        }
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
        if (probe.status === 200) {
          const info = JSON.parse(probe.buffer.toString('utf-8') || '{}');
          if (info.app === 'qingyun-pc-backend') {
            if (info.version === BACKEND_VERSION) {
              console.log(`[提示] 最新版后端 (${BACKEND_VERSION}) 已在端口 ${activePort} 运行中。`);
              if (normalizedOpts.autoOpenBrowser) {
                openLocalBrowser(`http://127.0.0.1:${activePort}`);
              }
              return;
            }
            // Older version is holding the port: try graceful /api/shutdown first
            if (!upgradeRetried) {
              upgradeRetried = true;
              try {
                const stopRes = await httpRequestBuffer(
                  `http://127.0.0.1:${activePort}/api/shutdown`,
                  {method: 'POST', timeoutMs: 1000},
                );
                if (stopRes.status === 200) {
                  setTimeout(() => server.listen(activePort, '127.0.0.1'), 450);
                  return;
                }
              } catch {
                // Pre-v3 backend does not have /api/shutdown
              }
            }
            console.error('\n========================================================');
            console.error(`  [警告] 端口 ${activePort} 仍被旧版清韵后端 (${info.version || '旧版'}) 占用！`);
            console.error('  请先关掉之前打开的所有旧黑框窗口，再重新双击启动本程序！');
            console.error('========================================================\n');
            return;
          }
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
    const addr = server.address();
    if (addr && typeof addr === 'object' && addr.port) {
      activePort = addr.port;
    }
    const localUrl = `http://127.0.0.1:${activePort}`;
    console.log(`\n========================================================`);
    console.log(`  清韵听书 · 极速语音后端 ${BACKEND_VERSION} 已启动: ${localUrl}`);
    console.log(`  已移除晓晓兜底｜支持 TLS 连接复用 + 双路预合成 + 4060 本地模型`);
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
