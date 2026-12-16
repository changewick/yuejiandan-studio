import React, {useEffect, useState} from 'react';
import {Activity, RotateCcw, X} from 'lucide-react';
import {
  getPerfSnapshot,
  resetPerfCounters,
  subscribePerf,
  type PerfSnapshot,
} from '../utils/perfMonitor';

const RUNTIME_LABELS: Record<PerfSnapshot['runtimeMode'], string> = {
  'standalone-pwa': '独立桌面 App',
  'browser-tab': 'Safari 独立页签',
  'iframe-preview': 'iframe 预览框',
};

function fmtMs(value: number | null): string {
  return value === null ? '--' : `${value} ms`;
}

export const DevPerfPanel: React.FC = () => {
  const [open, setOpen] = useState(false);
  const [snap, setSnap] = useState<PerfSnapshot>(() => getPerfSnapshot());

  useEffect(() => {
    setSnap(getPerfSnapshot());
    return subscribePerf(() => setSnap(getPerfSnapshot()));
  }, []);

  const totalCacheChecks = snap.cacheHits + snap.cacheMisses;
  const hitRate =
    totalCacheChecks > 0 ? `${Math.round((snap.cacheHits / totalCacheChecks) * 100)}%` : '--';

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="打开性能诊断面板"
        className="fixed right-3 bottom-24 z-40 flex items-center gap-1.5 rounded-full px-3 py-1.5 font-mono text-[11px] font-medium shadow-md"
        style={{
          backgroundColor: 'var(--bg-elevated)',
          border: '1px solid var(--border-strong)',
          color: 'var(--text-primary)',
        }}
      >
        <Activity className="h-3.5 w-3.5" style={{color: 'var(--accent)'}} />
        <span>Perf</span>
        <span className="tabular-nums opacity-75">DOM:{snap.domParagraphCount}</span>
      </button>
    );
  }

  return (
    <aside
      aria-label="性能诊断面板"
      className="fixed right-3 bottom-24 z-40 w-[290px] max-w-[calc(100vw-24px)] rounded-2xl p-3 font-mono text-[11px] shadow-xl"
      style={{
        backgroundColor: 'var(--bg-elevated)',
        border: '1px solid var(--border-strong)',
        color: 'var(--text-primary)',
      }}
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-sans text-xs font-semibold">
          <Activity className="h-3.5 w-3.5" style={{color: 'var(--accent)'}} />
          <span>性能诊断 (?perf=1)</span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => resetPerfCounters()}
            className="flex h-7 w-7 items-center justify-center rounded-lg"
            style={{color: 'var(--text-muted)'}}
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="flex h-7 w-7 items-center justify-center rounded-lg"
            style={{color: 'var(--text-muted)'}}
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div
        className="mb-2 rounded-lg px-2 py-1 text-[10px]"
        style={{backgroundColor: 'var(--bg-surface)', color: 'var(--text-secondary)'}}
      >
        运行形态：{RUNTIME_LABELS[snap.runtimeMode]}
      </div>

      <dl className="grid grid-cols-2 gap-x-2 gap-y-1 tabular-nums">
        <dt style={{color: 'var(--text-muted)'}}>长文切分耗时</dt>
        <dd className="text-right">{fmtMs(snap.importParseMs)}</dd>
        <dt style={{color: 'var(--text-muted)'}}>DOM 挂载段落</dt>
        <dd className="text-right">{snap.domParagraphCount}</dd>
        <dt style={{color: 'var(--text-muted)'}}>首播延迟</dt>
        <dd className="text-right">{fmtMs(snap.lastFirstPlayMs)}</dd>
        <dt style={{color: 'var(--text-muted)'}}>最近 TTS 耗时</dt>
        <dd className="text-right">{fmtMs(snap.lastTtsRequestMs)}</dd>
        <dt style={{color: 'var(--text-muted)'}}>缓存命中率</dt>
        <dd className="text-right">{hitRate}</dd>
        <dt style={{color: 'var(--text-muted)'}}>段间切换空档</dt>
        <dd className="text-right">{fmtMs(snap.lastTransitionGapMs)}</dd>
      </dl>
    </aside>
  );
};

export default DevPerfPanel;
