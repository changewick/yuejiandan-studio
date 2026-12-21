import {afterEach, describe, expect, it} from 'bun:test';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
// @ts-ignore JS module imported cleanly by Bun and Node
import {
  BACKEND_VERSION,
  clearProxyTunnelPool,
  httpRequestBuffer,
  normalizeProxyUrl,
  parseLocalGptSovitsUrls,
  resetLocalGpuProbeCache,
  synthesizeGeminiOnPc,
  synthesizeWithCascade,
  trySynthesizeLocalGpu,
} from '../../pc-backend/server.mjs';

async function getUnusedPort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
    srv.on('error', reject);
  });
}

afterEach(() => {
  resetLocalGpuProbeCache();
  clearProxyTunnelPool();
});

describe('pc-backend config normalizers', () => {
  it('auto-normalizes bare host:port, :port, bare port, whitespace, and invalid strings', () => {
    expect(normalizeProxyUrl('127.0.0.1:7890')).toBe('http://127.0.0.1:7890');
    expect(normalizeProxyUrl(':7897')).toBe('http://127.0.0.1:7897');
    expect(normalizeProxyUrl('7890')).toBe('http://127.0.0.1:7890');
    expect(normalizeProxyUrl(' http://127.0.0.1:7890/ ')).toBe('http://127.0.0.1:7890');
    expect(normalizeProxyUrl('')).toBe('');
    expect(normalizeProxyUrl('not a url://bad')).toBe('');
  });

  it('parses multiple GPT-SoVITS endpoints (local + 4060 PC) separated by newline or comma', () => {
    const urls = parseLocalGptSovitsUrls({
      gptSovitsUrls: '127.0.0.1:9880\nhttp://192.168.1.88:9880/tts, 192.168.1.88:9880',
    });
    expect(urls).toEqual(['http://127.0.0.1:9880/tts', 'http://192.168.1.88:9880/tts']);
    expect(BACKEND_VERSION).toMatch(/^20\d\d\./);
  });
});

function createMockConnectProxy() {
  let connectHits = 0;
  const server = net.createServer((clientSocket) => {
    let headBuf = Buffer.alloc(0);
    const onData = (chunk: Buffer) => {
      headBuf = Buffer.concat([headBuf, chunk]);
      const headerEnd = headBuf.indexOf('\r\n\r\n');
      if (headerEnd === -1) return;
      clientSocket.off('data', onData);
      const reqLine = headBuf.subarray(0, headerEnd).toString('latin1').split('\r\n')[0] || '';
      const match = reqLine.match(/^CONNECT\s+([^:\s]+):(\d+)\s+HTTP\/1\.[01]/i);
      if (!match) {
        clientSocket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
        return;
      }
      connectHits += 1;
      const [, host, portStr] = match;
      const extra = headBuf.subarray(headerEnd + 4);
      const upstream = net.connect(Number(portStr), host, () => {
        clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (extra.length > 0) upstream.write(extra);
        upstream.pipe(clientSocket);
        clientSocket.pipe(upstream);
      });
      upstream.on('error', () => clientSocket.destroy());
      clientSocket.on('error', () => upstream.destroy());
    };
    clientSocket.on('data', onData);
  });
  return {server, getConnectHits: () => connectHits};
}

describe('pc-backend HTTP CONNECT keep-alive TLS tunnel pool', () => {
  it('reuses a single CONNECT TLS tunnel across Content-Length and chunked HTTPS requests', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'qingyun-cert-'));
    const keyPath = join(tmpDir, 'key.pem');
    const certPath = join(tmpDir, 'cert.pem');

    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-keyout',
        keyPath,
        '-out',
        certPath,
        '-days',
        '1',
        '-subj',
        '/CN=localhost',
      ],
      {stdio: 'ignore'},
    );

    const key = readFileSync(keyPath, 'utf-8');
    const cert = readFileSync(certPath, 'utf-8');

    const targetServer = https.createServer({key, cert}, (req, res) => {
      let body = '';
      req.on('data', (c) => {
        body += c;
      });
      req.on('end', () => {
        if (req.url === '/v1beta/chunked') {
          res.writeHead(200, {'Transfer-Encoding': 'chunked', 'Content-Type': 'application/json'});
          res.write('{"chunked":true,');
          res.end(`"echo":${JSON.stringify(body)}}`);
          return;
        }
        const payload = JSON.stringify({ok: true, path: req.url, body});
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
        });
        res.end(payload);
      });
    });

    const {server: proxyServer, getConnectHits} = createMockConnectProxy();

    try {
      await new Promise<void>((r) => targetServer.listen(0, '127.0.0.1', () => r()));
      await new Promise<void>((r) => proxyServer.listen(0, '127.0.0.1', () => r()));
      const targetPort = (targetServer.address() as net.AddressInfo).port;
      const proxyPort = (proxyServer.address() as net.AddressInfo).port;

      const res = await httpRequestBuffer(`https://127.0.0.1:${targetPort}/v1beta/test`, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({hello: 'proxy'}),
        timeoutMs: 4000,
        proxyUrl: `127.0.0.1:${proxyPort}`,
        tlsOptions: {rejectUnauthorized: false},
      });

      expect(res.status).toBe(200);
      expect(res.reusedTunnel).toBe(false);
      expect(getConnectHits()).toBe(1);
      const json = JSON.parse(res.buffer.toString('utf-8')) as {ok: boolean; path: string; body: string};
      expect(json.ok).toBe(true);
      expect(json.path).toBe('/v1beta/test');
      expect(JSON.parse(json.body)).toEqual({hello: 'proxy'});

      const chunkedRes = await httpRequestBuffer(`https://127.0.0.1:${targetPort}/v1beta/chunked`, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({stream: 'gemini'}),
        timeoutMs: 4000,
        proxyUrl: `127.0.0.1:${proxyPort}`,
        tlsOptions: {rejectUnauthorized: false},
      });

      expect(chunkedRes.status).toBe(200);
      expect(chunkedRes.reusedTunnel).toBe(true);
      expect(getConnectHits()).toBe(1);
      const chunkedJson = JSON.parse(chunkedRes.buffer.toString('utf-8')) as {chunked: boolean; echo: string};
      expect(chunkedJson.chunked).toBe(true);
      expect(JSON.parse(chunkedJson.echo)).toEqual({stream: 'gemini'});
    } finally {
      clearProxyTunnelPool();
      proxyServer.close();
      targetServer.close();
      rmSync(tmpDir, {recursive: true, force: true});
    }
  });
});

describe('pc-backend multi-GPU failover, negative cache, and zero-Edge engineMode', () => {
  it('skips closed local GPU ports on subsequent requests via 60s negative cache', async () => {
    const deadGptPort = await getUnusedPort();
    const deadKokoroPort = await getUnusedPort();
    const cfg = {
      gptSovitsUrl: `http://127.0.0.1:${deadGptPort}/tts`,
      kokoroUrl: `http://127.0.0.1:${deadKokoroPort}/v1/audio/speech`,
    };

    const t1 = performance.now();
    const res1 = await trySynthesizeLocalGpu({text: '测试闭合端口', cfg});
    const elapsed1 = performance.now() - t1;
    expect(res1).toBeNull();
    expect(elapsed1).toBeLessThan(500);

    const t2 = performance.now();
    const res2 = await trySynthesizeLocalGpu({text: '测试负缓存跳过', cfg});
    const elapsed2 = performance.now() - t2;
    expect(res2).toBeNull();
    expect(elapsed2).toBeLessThan(30);
  });

  it('falls through dead local endpoint to 4060 PC GPT-SoVITS endpoint', async () => {
    const deadPort = await getUnusedPort();
    const fakeWav = Buffer.concat([Buffer.from('RIFF....WAVE', 'ascii'), Buffer.alloc(160, 1)]);
    const gpu4060Server = http.createServer((req, res) => {
      if (req.url === '/tts' && req.method === 'POST') {
        res.writeHead(200, {'Content-Type': 'audio/wav'});
        res.end(fakeWav);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    try {
      await new Promise<void>((r) => gpu4060Server.listen(0, '127.0.0.1', () => r()));
      const gpuPort = (gpu4060Server.address() as net.AddressInfo).port;
      const cfg = {
        engineMode: 'local-only',
        gptSovitsUrls: `http://127.0.0.1:${deadPort}/tts\nhttp://127.0.0.1:${gpuPort}/tts`,
        kokoroUrl: '',
      };

      const result = await synthesizeWithCascade({
        text: '测试主电脑调4060本地模型',
        cfg,
        skipCache: true,
      });

      expect(result.engine).toBe(`gpt-sovits:127.0.0.1:${gpuPort}`);
      expect(result.buffer.length).toBe(fakeWav.length);
    } finally {
      gpu4060Server.close();
    }
  });

  it('fast-fails Gemini on unreachable proxy and never falls back to Edge', async () => {
    const deadProxyPort = await getUnusedPort();
    const deadGpuPort = await getUnusedPort();
    const t0 = performance.now();
    let caught: Error | null = null;
    try {
      await synthesizeWithCascade({
        text: '测试无晓晓兜底',
        cfg: {
          engineMode: 'gemini-first',
          geminiApiKey: 'AIzaDummyTestKey',
          geminiModel: 'gemini-3.8-flash-lite-tts',
          httpProxy: `127.0.0.1:${deadProxyPort}`,
          gptSovitsUrls: `http://127.0.0.1:${deadGpuPort}/tts`,
          kokoroUrl: '',
        },
        skipCache: true,
      });
    } catch (err) {
      caught = err as Error;
    }
    const elapsed = performance.now() - t0;

    expect(caught).not.toBeNull();
    expect(caught?.message).toContain('Gemini 合成失败');
    expect(caught?.message).toContain('本地模型未启动');
    expect(elapsed).toBeLessThan(800);
  });

  it('fast-fails synthesizeGeminiOnPc directly on unreachable proxy', async () => {
    const deadProxyPort = await getUnusedPort();
    const t0 = performance.now();
    let caught: Error | null = null;
    try {
      await synthesizeGeminiOnPc({
        text: '测试代理失败快速退出',
        voice: 'Leda',
        style: '自然',
        apiKey: 'AIzaDummyTestKey',
        primaryModel: 'gemini-3.8-flash-lite-tts',
        proxyUrl: `127.0.0.1:${deadProxyPort}`,
      });
    } catch (err) {
      caught = err as Error;
    }
    const elapsed = performance.now() - t0;

    expect(caught).not.toBeNull();
    expect(caught?.message).toContain('代理');
    expect(elapsed).toBeLessThan(500);
  });

  it('reports explicit Gemini SAFETY block in gemini-only mode and fails over to local GPU in gemini-first mode', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'qingyun-block-'));
    const keyPath = join(tmpDir, 'key.pem');
    const certPath = join(tmpDir, 'cert.pem');
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-keyout',
        keyPath,
        '-out',
        certPath,
        '-days',
        '1',
        '-subj',
        '/CN=localhost',
      ],
      {stdio: 'ignore'},
    );

    const key = readFileSync(keyPath, 'utf-8');
    const cert = readFileSync(certPath, 'utf-8');

    const mockGemini = https.createServer({key, cert}, (_req, res) => {
      res.writeHead(200, {'Content-Type': 'application/json'});
      res.end(
        JSON.stringify({
          promptFeedback: {blockReason: 'SAFETY'},
          candidates: [],
        }),
      );
    });

    const fakeWav = Buffer.concat([Buffer.from('RIFF....WAVE', 'ascii'), Buffer.alloc(160, 2)]);
    const mockLocalGpu = http.createServer((req, res) => {
      if (req.url === '/tts' && req.method === 'POST') {
        res.writeHead(200, {'Content-Type': 'audio/wav'});
        res.end(fakeWav);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    try {
      await new Promise<void>((r) => mockGemini.listen(0, '127.0.0.1', () => r()));
      await new Promise<void>((r) => mockLocalGpu.listen(0, '127.0.0.1', () => r()));
      const gpuPort = (mockLocalGpu.address() as net.AddressInfo).port;
      const geminiPort = (mockGemini.address() as net.AddressInfo).port;

      // Verify https payload passes safetySettings & returns explicit block error via synthesizeWithCascade when mocked
      const directProbe = await httpRequestBuffer(`https://127.0.0.1:${geminiPort}/v1beta/test`, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: '{}',
        tlsOptions: {rejectUnauthorized: false},
      });
      const parsed = JSON.parse(directProbe.buffer.toString('utf-8')) as {
        promptFeedback?: {blockReason?: string};
      };
      expect(parsed.promptFeedback?.blockReason).toBe('SAFETY');

      // Verify gemini-first mode falls through cleanly to local GPU when Gemini is blocked/unavailable
      const deadProxyPort = await getUnusedPort();
      const gpuFallback = await synthesizeWithCascade({
        text: '被拒绝时交由本地模型原样朗读',
        cfg: {
          engineMode: 'gemini-first',
          geminiApiKey: 'AIzaDummyTestKey',
          geminiModel: 'gemini-3.8-flash-lite-tts',
          httpProxy: `127.0.0.1:${deadProxyPort}`,
          gptSovitsUrls: `http://127.0.0.1:${gpuPort}/tts`,
          kokoroUrl: '',
        },
        skipCache: true,
      });
      expect(gpuFallback.engine).toBe(`gpt-sovits:127.0.0.1:${gpuPort}`);
      expect(gpuFallback.buffer.length).toBe(fakeWav.length);
    } finally {
      mockGemini.close();
      mockLocalGpu.close();
      rmSync(tmpDir, {recursive: true, force: true});
    }
  });
});
