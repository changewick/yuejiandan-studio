import {afterEach, describe, expect, it} from 'bun:test';
import {generateSecMsGecV2} from '../../cloudflare-worker/worker.js';
import {renderQrSvg} from '../../pc-backend/qr.mjs';
import {generateSecMsGecV2Sync} from '../../pc-backend/server.mjs';
import type {ReaderSettings} from '../types/reader';
import {DEFAULT_SETTINGS} from './storage';
import {
  buildOrderedCandidates,
  isRouteCoolingDown,
  resetRouteCooldowns,
  synthesizeWithFailover,
} from './ttsBackendRouter';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  resetRouteCooldowns();
});

function makeConfiguredSettings(overrides?: Partial<ReaderSettings>): ReaderSettings {
  return {
    ...DEFAULT_SETTINGS,
    backends: {
      pc1: {
        id: 'pc1',
        name: '电脑 1（主力机）',
        endpointUrl: 'https://pc1.trycloudflare.com',
        preferredEngine: 'auto',
      },
      pc2: {
        id: 'pc2',
        name: '电脑 2（备用机）',
        endpointUrl: 'https://pc2.trycloudflare.com',
        preferredEngine: 'auto',
      },
      cloud: {
        id: 'cloud',
        name: '24h 免费云端后端',
        endpointUrl: 'https://qingyun-tts.demo.workers.dev',
        preferredEngine: 'edge',
      },
    },
    ...overrides,
  };
}

describe('ttsBackendRouter priority & seamless failover', () => {
  it('orders candidates properly for auto, pc2, and cloud modes', () => {
    const autoList = buildOrderedCandidates(makeConfiguredSettings({activeRoute: 'auto'}));
    expect(autoList.map((c) => c.id)).toEqual(['pc1', 'pc2', 'cloud']);

    const pc2List = buildOrderedCandidates(makeConfiguredSettings({activeRoute: 'pc2'}));
    expect(pc2List.map((c) => c.id)).toEqual(['pc2', 'pc1', 'cloud']);

    const cloudStrict = buildOrderedCandidates(
      makeConfiguredSettings({activeRoute: 'cloud', autoFailover: false}),
    );
    expect(cloudStrict.map((c) => c.id)).toEqual(['cloud']);
  });

  it('automatically relays pc1 -> pc2 -> cloud when PCs are offline and puts failed PCs on cooldown', async () => {
    const hitUrls: string[] = [];

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      hitUrls.push(url);

      if (url.includes('pc1.trycloudflare.com')) {
        return new Response('PC 1 offline', {status: 502});
      }
      if (url.includes('pc2.trycloudflare.com')) {
        throw new Error('ECONNREFUSED');
      }
      return new Response(new Uint8Array([0xff, 0xfb, 0x90, 0x64]), {
        status: 200,
        headers: {'Content-Type': 'audio/mpeg'},
      });
    }) as typeof fetch;

    const settings = makeConfiguredSettings({activeRoute: 'auto', autoFailover: true});
    const res1 = await synthesizeWithFailover({
      text: '长文自动接力第一段。',
      voiceId: 'qingyun-xiaoxiao',
      pitchOffset: 0,
      scriptMode: false,
      settings,
    });

    expect(res1.usedRoute).toBe('cloud');
    expect(res1.failedOverFrom).toBe('电脑 1（主力机）');
    expect(hitUrls).toEqual([
      'https://pc1.trycloudflare.com/tts',
      'https://pc2.trycloudflare.com/tts',
      'https://qingyun-tts.demo.workers.dev/tts',
    ]);
    expect(isRouteCoolingDown('pc1')).toBe(true);
    expect(isRouteCoolingDown('pc2')).toBe(true);
    expect(isRouteCoolingDown('cloud')).toBe(false);

    // On the next paragraph, offline pc1 & pc2 are skipped immediately -> goes straight to healthy cloud!
    hitUrls.length = 0;
    const res2 = await synthesizeWithFailover({
      text: '长文自动接力第二段。',
      voiceId: 'qingyun-xiaoxiao',
      pitchOffset: 0,
      scriptMode: false,
      settings,
    });

    expect(res2.usedRoute).toBe('cloud');
    expect(res2.failedOverFrom).toBeNull();
    expect(hitUrls).toEqual(['https://qingyun-tts.demo.workers.dev/tts']);
  });
});

describe('Sec-MS-GEC v2 parity & local QR SVG generator', () => {
  it('generates identical <16-hex>-<64-hex> Sec-MS-GEC v2 tokens in Worker and PC backend', async () => {
    const fixedTimestamp = 1765700000;
    const workerToken = await generateSecMsGecV2(fixedTimestamp);
    const pcToken = generateSecMsGecV2Sync(fixedTimestamp);

    expect(workerToken).toMatch(/^[0-9A-F]{16}-[0-9A-F]{64}$/);
    expect(pcToken).toBe(workerToken);
  });

  it('renders a valid self-contained SVG QR code for iPhone pairing links', () => {
    const svg = renderQrSvg(
      'https://changewick.github.io/yuejiandan-studio/?bindSlot=pc1&url=https%3A%2F%2Fdemo.trycloudflare.com',
      200,
    );
    expect(svg.startsWith('<svg ')).toBe(true);
    expect(svg).toContain('viewBox="0 0 ');
    expect(svg).toContain('<path d="M');
    expect(svg.endsWith('</svg>')).toBe(true);
  });
});
