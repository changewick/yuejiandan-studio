import React, {useEffect, useState} from 'react';
import {Check, Clock, Drama, Loader2, Server, Trash2, Volume2} from 'lucide-react';
import {VOICE_PROFILES} from '../data/voices';
import type {Dialect, ReaderSettings} from '../types/reader';
import {clearAudioCache, getAudioCacheStats} from '../utils/audioCache';
import {BottomSheet} from './BottomSheet';

interface VoiceSheetProps {
  open: boolean;
  settings: ReaderSettings;
  sleepMinutesRemaining: number | null;
  previewingVoiceId: string | null;
  onUpdate: (patch: Partial<ReaderSettings>) => void;
  onPreviewVoice: (voiceId: string) => void;
  onSetSleepTimer: (minutes: number | null) => void;
  onClose: () => void;
}

const SPEED_OPTIONS = [0.75, 0.9, 1.0, 1.15, 1.25, 1.5];
const SLEEP_OPTIONS: Array<{label: string; value: number | null}> = [
  {label: '关闭', value: null},
  {label: '10 分钟', value: 10},
  {label: '20 分钟', value: 20},
  {label: '30 分钟', value: 30},
  {label: '60 分钟', value: 60},
];

export const VoiceSheet: React.FC<VoiceSheetProps> = ({
  open,
  settings,
  sleepMinutesRemaining,
  previewingVoiceId,
  onUpdate,
  onPreviewVoice,
  onSetSleepTimer,
  onClose,
}) => {
  const [dialectFilter, setDialectFilter] = useState<'all' | Dialect>('all');
  const [cacheStats, setCacheStats] = useState<{count: number; bytes: number}>({count: 0, bytes: 0});
  const [clearingCache, setClearingCache] = useState(false);

  useEffect(() => {
    if (!open) return;
    getAudioCacheStats().then(setCacheStats);
  }, [open]);

  const filteredVoices =
    dialectFilter === 'all'
      ? VOICE_PROFILES
      : VOICE_PROFILES.filter((v) => v.dialect === dialectFilter);

  const usingCustomLocal = settings.customLocalTts.endpointUrl.trim().length > 0;

  const handleClearCache = async () => {
    setClearingCache(true);
    await clearAudioCache();
    setCacheStats({count: 0, bytes: 0});
    setClearingCache(false);
  };

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title="女声音色与朗读设置"
      subtitle={
        usingCustomLocal
          ? '当前使用自定义本地 TTS 服务 · 清空地址即恢复 Gemini 云端'
          : '由 Gemini 3.8 Flash TTS（Voice Design）实时驱动'
      }
    >
      <div className="space-y-6">
        {/* Screenplay Mode Toggle */}
        <section
          className="flex items-center justify-between gap-4 rounded-2xl px-4 py-3.5"
          style={{
            backgroundColor: settings.scriptMode ? 'var(--accent-soft)' : 'var(--bg-surface)',
            border: settings.scriptMode
              ? '1px solid var(--bg-highlight-ring)'
              : '1px solid var(--border-subtle)',
          }}
        >
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <Drama className="h-4 w-4 shrink-0" style={{color: 'var(--accent)'}} />
              <p className="text-sm font-semibold">剧本模式</p>
            </div>
            <p className="mt-1 text-xs leading-relaxed" style={{color: 'var(--text-secondary)'}}>
              自动识别括号里的动作与情绪（如（轻叹）、（低声）、（停顿）），转化为真实呼吸、情绪与停顿，不把括号字面念出。
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={settings.scriptMode}
            aria-label="切换剧本模式"
            onClick={() => onUpdate({scriptMode: !settings.scriptMode})}
            className="relative flex h-7 w-12 shrink-0 items-center rounded-full p-0.5 transition-colors duration-200"
            style={{
              backgroundColor: settings.scriptMode ? 'var(--accent)' : 'var(--border-strong)',
            }}
          >
            <span
              className="block h-6 w-6 rounded-full bg-white shadow-sm transition-transform duration-200"
              style={{
                transform: settings.scriptMode ? 'translateX(20px)' : 'translateX(0px)',
              }}
            />
          </button>
        </section>

        {/* Gemini Voice Design Persona List */}
        <section>
          <div className="mb-3 flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">Gemini Voice Design 主力女声</h3>
            <div
              className="flex items-center gap-1 rounded-lg p-0.5"
              style={{backgroundColor: 'var(--bg-surface)'}}
            >
              {(
                [
                  {id: 'all', label: '全部'},
                  {id: 'mandarin', label: '普通话'},
                  {id: 'cantonese', label: '粤语'},
                ] as const
              ).map((tab) => {
                const active = dialectFilter === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setDialectFilter(tab.id)}
                    className="min-h-[34px] rounded-md px-2.5 text-xs font-medium whitespace-nowrap transition-colors"
                    style={{
                      backgroundColor: active ? 'var(--bg-elevated)' : 'transparent',
                      color: active ? 'var(--text-primary)' : 'var(--text-muted)',
                    }}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-2.5">
            {filteredVoices.map((voice) => {
              const selected = !usingCustomLocal && settings.voiceId === voice.id;
              const isPreviewing = previewingVoiceId === voice.id;
              return (
                <div
                  key={voice.id}
                  className="flex items-center justify-between gap-3 rounded-2xl p-3.5 transition-colors"
                  style={{
                    backgroundColor: selected ? 'var(--accent-soft)' : 'var(--bg-surface)',
                    border: selected
                      ? '1.5px solid var(--accent)'
                      : '1px solid var(--border-subtle)',
                    opacity: usingCustomLocal ? 0.6 : 1,
                  }}
                >
                  <button
                    type="button"
                    onClick={() =>
                      onUpdate({
                        voiceId: voice.id,
                        customLocalTts: {...settings.customLocalTts, endpointUrl: ''},
                      })
                    }
                    className="min-w-0 flex-1 text-left"
                  >
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="text-sm font-semibold">{voice.name}</span>
                      <span className="text-xs" style={{color: 'var(--text-muted)'}}>
                        {voice.subtitle}
                      </span>
                      {selected && (
                        <Check className="h-3.5 w-3.5 shrink-0" style={{color: 'var(--accent)'}} />
                      )}
                    </div>
                    <p
                      className="mt-1 line-clamp-2 text-xs leading-relaxed"
                      style={{color: 'var(--text-secondary)'}}
                    >
                      {voice.description}
                    </p>
                  </button>

                  <button
                    type="button"
                    onClick={() => onPreviewVoice(voice.id)}
                    className="flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-xl px-3 text-xs font-medium whitespace-nowrap transition-opacity active:scale-[0.97]"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      border: '1px solid var(--border-subtle)',
                      color: 'var(--accent)',
                    }}
                  >
                    {isPreviewing ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Volume2 className="h-3.5 w-3.5" />
                    )}
                    <span>{isPreviewing ? '试听中' : '试听'}</span>
                  </button>
                </div>
              );
            })}
          </div>
        </section>

        {/* Playback speed */}
        <section>
          <div className="mb-2.5 flex items-baseline justify-between">
            <h3 className="text-sm font-semibold">朗读语速（实时无卡顿调节）</h3>
            <span className="tabular-nums text-xs font-medium" style={{color: 'var(--accent)'}}>
              {settings.playbackRate.toFixed(2).replace(/\.00$/, '.0')}x
            </span>
          </div>
          <div className="grid grid-cols-6 gap-1.5">
            {SPEED_OPTIONS.map((rate) => {
              const active = Math.abs(settings.playbackRate - rate) < 0.01;
              return (
                <button
                  key={rate}
                  type="button"
                  onClick={() => onUpdate({playbackRate: rate})}
                  className="min-h-[44px] rounded-xl text-xs font-medium tabular-nums transition-colors"
                  style={{
                    backgroundColor: active ? 'var(--accent)' : 'var(--bg-surface)',
                    color: active ? 'var(--accent-fg)' : 'var(--text-primary)',
                    border: active ? '1px solid var(--accent)' : '1px solid var(--border-subtle)',
                  }}
                >
                  {rate}x
                </button>
              );
            })}
          </div>
        </section>

        {/* Voice warmth / pitch fine tuning */}
        <section
          className="rounded-2xl p-4"
          style={{
            backgroundColor: 'var(--bg-surface)',
            border: '1px solid var(--border-subtle)',
          }}
        >
          <div className="mb-2 flex items-center justify-between">
            <span className="text-sm font-medium">声线温润度微调</span>
            <span className="tabular-nums text-xs" style={{color: 'var(--text-secondary)'}}>
              {settings.pitchOffset === 0
                ? '标准调校'
                : settings.pitchOffset > 0
                  ? `更轻柔明亮 (+${settings.pitchOffset})`
                  : `更低沉醇厚 (${settings.pitchOffset})`}
            </span>
          </div>
          <input
            type="range"
            min={-6}
            max={6}
            step={1}
            value={settings.pitchOffset}
            onChange={(e) => onUpdate({pitchOffset: Number(e.target.value)})}
            aria-label="声线温润度微调"
            className="reader-slider w-full"
          />
          <div className="mt-1.5 flex justify-between text-[11px]" style={{color: 'var(--text-muted)'}}>
            <span>醇厚御姐</span>
            <span>默认</span>
            <span>轻盈清亮</span>
          </div>
        </section>

        {/* Sleep timer */}
        <section>
          <div className="mb-2.5 flex items-center justify-between">
            <div className="flex items-center gap-1.5">
              <Clock className="h-4 w-4" style={{color: 'var(--text-secondary)'}} />
              <h3 className="text-sm font-semibold">睡前定时关闭</h3>
            </div>
            {sleepMinutesRemaining !== null && (
              <span className="tabular-nums text-xs font-medium" style={{color: 'var(--accent)'}}>
                剩余约 {sleepMinutesRemaining} 分钟
              </span>
            )}
          </div>
          <div className="grid grid-cols-5 gap-1.5">
            {SLEEP_OPTIONS.map((opt) => {
              const active =
                (opt.value === null && sleepMinutesRemaining === null) ||
                (opt.value !== null &&
                  sleepMinutesRemaining !== null &&
                  sleepMinutesRemaining <= opt.value &&
                  sleepMinutesRemaining > opt.value - 10);
              return (
                <button
                  key={opt.label}
                  type="button"
                  onClick={() => onSetSleepTimer(opt.value)}
                  className="min-h-[44px] rounded-xl px-1 text-xs font-medium whitespace-nowrap transition-colors"
                  style={{
                    backgroundColor: active ? 'var(--accent)' : 'var(--bg-surface)',
                    color: active ? 'var(--accent-fg)' : 'var(--text-primary)',
                    border: active ? '1px solid var(--accent)' : '1px solid var(--border-subtle)',
                  }}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </section>

        {/* Optional Custom Local GPU TTS Server URL */}
        <section
          className="space-y-3 rounded-2xl p-4"
          style={{
            backgroundColor: 'var(--bg-surface)',
            border: '1px solid var(--border-subtle)',
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <Server className="h-4 w-4 shrink-0" style={{color: 'var(--text-secondary)'}} />
              <h3 className="text-sm font-semibold">自定义本地 TTS 地址（可选）</h3>
            </div>
            {usingCustomLocal && (
              <button
                type="button"
                onClick={() =>
                  onUpdate({
                    customLocalTts: {...settings.customLocalTts, endpointUrl: ''},
                  })
                }
                className="text-xs font-medium whitespace-nowrap"
                style={{color: 'var(--accent)'}}
              >
                恢复 Gemini 云端
              </button>
            )}
          </div>

          <p className="text-xs leading-relaxed" style={{color: 'var(--text-muted)'}}>
            留空默认走 Gemini 3.8 Flash TTS 云端朗读。在家连局域网显卡模型（如 CosyVoice2 / Fish-Speech / Kokoro-FastAPI）时填入兼容接口地址即可直连。
          </p>

          <div>
            <label
              htmlFor="custom-local-tts-url"
              className="mb-1 block text-xs font-medium"
              style={{color: 'var(--text-secondary)'}}
            >
              本地服务地址 (Endpoint URL)
            </label>
            <input
              id="custom-local-tts-url"
              type="url"
              value={settings.customLocalTts.endpointUrl}
              onChange={(e) =>
                onUpdate({
                  customLocalTts: {
                    ...settings.customLocalTts,
                    endpointUrl: e.target.value,
                  },
                })
              }
              placeholder="留空走 Gemini 云端 · 例：http://192.168.1.10:8880/v1/audio/speech"
              className="w-full rounded-xl px-3 py-2.5 text-xs outline-none sm:text-sm"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                border: '1px solid var(--border-strong)',
                color: 'var(--text-primary)',
              }}
            />
          </div>

          {usingCustomLocal && (
            <div className="grid grid-cols-2 gap-3 pt-1">
              <div>
                <label className="mb-1 block text-xs font-medium" style={{color: 'var(--text-secondary)'}}>
                  本地模型名
                </label>
                <input
                  type="text"
                  value={settings.customLocalTts.model}
                  onChange={(e) =>
                    onUpdate({
                      customLocalTts: {
                        ...settings.customLocalTts,
                        model: e.target.value,
                      },
                    })
                  }
                  placeholder="kokoro / cosyvoice"
                  className="w-full rounded-xl px-3 py-2 text-xs outline-none sm:text-sm"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    border: '1px solid var(--border-strong)',
                    color: 'var(--text-primary)',
                  }}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium" style={{color: 'var(--text-secondary)'}}>
                  本地音色名
                </label>
                <input
                  type="text"
                  value={settings.customLocalTts.voice}
                  onChange={(e) =>
                    onUpdate({
                      customLocalTts: {
                        ...settings.customLocalTts,
                        voice: e.target.value,
                      },
                    })
                  }
                  placeholder="zf_xiaoxiao"
                  className="w-full rounded-xl px-3 py-2 text-xs outline-none sm:text-sm"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    border: '1px solid var(--border-strong)',
                    color: 'var(--text-primary)',
                  }}
                />
              </div>
            </div>
          )}
        </section>

        {/* Local offline audio cache stats */}
        <section
          className="flex items-center justify-between gap-3 rounded-2xl px-4 py-3"
          style={{
            backgroundColor: 'var(--bg-surface)',
            border: '1px solid var(--border-subtle)',
          }}
        >
          <div className="text-xs" style={{color: 'var(--text-secondary)'}}>
            已预加载并缓存 <strong className="tabular-nums">{cacheStats.count}</strong> 段音频（
            <span className="tabular-nums">{(cacheStats.bytes / (1024 * 1024)).toFixed(1)} MB</span>）
          </div>
          <button
            type="button"
            disabled={cacheStats.count === 0 || clearingCache}
            onClick={handleClearCache}
            className="flex min-h-[38px] items-center gap-1 rounded-lg px-2.5 text-xs font-medium whitespace-nowrap disabled:opacity-40"
            style={{color: 'var(--text-secondary)'}}
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>清空缓存</span>
          </button>
        </section>
      </div>
    </BottomSheet>
  );
};
