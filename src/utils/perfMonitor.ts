export interface PerfSnapshot {
  enabled: boolean;
  runtimeMode: 'standalone-pwa' | 'iframe-preview' | 'browser-tab';
  importParseMs: number | null;
  importCharCount: number | null;
  bookSaveMs: number | null;
  domParagraphCount: number;
  paragraphTotalRenders: number;
  paragraphLastDeltaRenders: number;
  ttsTotalRequests: number;
  lastTtsRequestMs: number | null;
  lastFirstPlayMs: number | null;
  lastBase64DecodeMs: number | null;
  lastIdbWriteMs: number | null;
  lastPrefetchN1Ms: number | null;
  lastPrefetchN2Ms: number | null;
  cacheHits: number;
  cacheMisses: number;
  lastTransitionGapMs: number | null;
  lastTransitionCached: boolean | null;
  api429Count: number;
}

function detectEnabled(): boolean {
  const metaEnv = (import.meta as ImportMeta & {env?: {DEV?: boolean}}).env;
  if (metaEnv?.DEV) return true;
  if (typeof window !== 'undefined') {
    try {
      return new URLSearchParams(window.location.search).get('perf') === '1';
    } catch {
      return false;
    }
  }
  return false;
}

function detectRuntimeMode(): PerfSnapshot['runtimeMode'] {
  if (typeof window === 'undefined') return 'browser-tab';
  try {
    const isStandalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      (window.navigator as Navigator & {standalone?: boolean}).standalone === true;
    if (isStandalone) return 'standalone-pwa';
    if (window.self !== window.top) return 'iframe-preview';
  } catch {
    return 'iframe-preview';
  }
  return 'browser-tab';
}

export const PERF_ENABLED = detectEnabled();

const state: PerfSnapshot = {
  enabled: PERF_ENABLED,
  runtimeMode: detectRuntimeMode(),
  importParseMs: null,
  importCharCount: null,
  bookSaveMs: null,
  domParagraphCount: 0,
  paragraphTotalRenders: 0,
  paragraphLastDeltaRenders: 0,
  ttsTotalRequests: 0,
  lastTtsRequestMs: null,
  lastFirstPlayMs: null,
  lastBase64DecodeMs: null,
  lastIdbWriteMs: null,
  lastPrefetchN1Ms: null,
  lastPrefetchN2Ms: null,
  cacheHits: 0,
  cacheMisses: 0,
  lastTransitionGapMs: null,
  lastTransitionCached: null,
  api429Count: 0,
};

let pendingRenderBurst = 0;
let renderBurstTimer: number | null = null;
let notifyTimer: number | null = null;
const listeners = new Set<() => void>();

function scheduleNotify(): void {
  if (!PERF_ENABLED || listeners.size === 0 || notifyTimer !== null) return;
  notifyTimer = window.setTimeout(() => {
    notifyTimer = null;
    for (const fn of listeners) fn();
  }, 120);
}

export function getPerfSnapshot(): PerfSnapshot {
  return {...state};
}

export function subscribePerf(listener: () => void): () => void {
  if (!PERF_ENABLED) return () => {};
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function resetPerfCounters(): void {
  if (!PERF_ENABLED) return;
  state.paragraphTotalRenders = 0;
  state.paragraphLastDeltaRenders = 0;
  state.ttsTotalRequests = 0;
  state.cacheHits = 0;
  state.cacheMisses = 0;
  state.api429Count = 0;
  state.lastTransitionGapMs = null;
  state.lastFirstPlayMs = null;
  state.lastPrefetchN1Ms = null;
  state.lastPrefetchN2Ms = null;
  scheduleNotify();
}

export function recordImportParse(ms: number, charCount: number): void {
  if (!PERF_ENABLED) return;
  state.importParseMs = Math.round(ms * 10) / 10;
  state.importCharCount = charCount;
  scheduleNotify();
}

export function recordBookSave(ms: number): void {
  if (!PERF_ENABLED) return;
  state.bookSaveMs = Math.round(ms * 10) / 10;
  scheduleNotify();
}

export function recordDomParagraphCount(count: number): void {
  if (!PERF_ENABLED) return;
  if (state.domParagraphCount !== count) {
    state.domParagraphCount = count;
    scheduleNotify();
  }
}

export function recordParagraphItemRender(): void {
  if (!PERF_ENABLED) return;
  state.paragraphTotalRenders += 1;
  pendingRenderBurst += 1;
  if (renderBurstTimer === null) {
    renderBurstTimer = window.setTimeout(() => {
      state.paragraphLastDeltaRenders = pendingRenderBurst;
      pendingRenderBurst = 0;
      renderBurstTimer = null;
      scheduleNotify();
    }, 60);
  }
}

export function recordTtsNetworkRequest(ms: number): void {
  if (!PERF_ENABLED) return;
  state.ttsTotalRequests += 1;
  state.lastTtsRequestMs = Math.round(ms);
  scheduleNotify();
}

export function recordFirstPlayLatency(ms: number): void {
  if (!PERF_ENABLED) return;
  state.lastFirstPlayMs = Math.round(ms);
  scheduleNotify();
}

export function recordBase64Decode(ms: number): void {
  if (!PERF_ENABLED) return;
  state.lastBase64DecodeMs = Math.round(ms * 10) / 10;
  scheduleNotify();
}

export function recordIdbWrite(ms: number): void {
  if (!PERF_ENABLED) return;
  state.lastIdbWriteMs = Math.round(ms * 10) / 10;
  scheduleNotify();
}

export function recordPrefetchDone(slot: 1 | 2, ms: number): void {
  if (!PERF_ENABLED) return;
  if (slot === 1) {
    state.lastPrefetchN1Ms = Math.round(ms);
  } else {
    state.lastPrefetchN2Ms = Math.round(ms);
  }
  scheduleNotify();
}

export function recordCacheOutcome(hit: boolean): void {
  if (!PERF_ENABLED) return;
  if (hit) {
    state.cacheHits += 1;
  } else {
    state.cacheMisses += 1;
  }
  scheduleNotify();
}

export function recordTransitionGap(ms: number, cached: boolean): void {
  if (!PERF_ENABLED) return;
  state.lastTransitionGapMs = Math.round(ms);
  state.lastTransitionCached = cached;
  scheduleNotify();
}

export function recordApi429(): void {
  if (!PERF_ENABLED) return;
  state.api429Count += 1;
  scheduleNotify();
}
