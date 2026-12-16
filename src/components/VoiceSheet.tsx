import React from 'react';
import {Check, Cpu, Cloud, Loader2, Monitor, Settings2, Sparkles, Volume2, Zap} from 'lucide-react';
import {VOICE_PROFILES} from '../data/voices';
import type {ActiveRouteMode, ReaderSettings} from '../types/reader';
import {resetRouteCooldowns} from '../utils/ttsBackendRouter';
import {BottomSheet} from './BottomSheet';

interface VoiceSheetProps {
  open: boolean;
  settings: ReaderSettings;
  previewingVoiceId: string | null;
  activeNodeLabel: string | null;
  onUpdate: (patch: Partial<ReaderSettings>) => void;
  onPreviewVoice: (voiceId: string) => void;
  onOpenNodeSettings: () => void;
  onClose: () => void;
}

const SPEED_PRESETS = [0.85, 1.0, 1.15, 1.25, 1.5];

export const VoiceSheet: React.FC<VoiceSheetProps> = ({
  open,
  settings,
  previewingVoiceId,
  activeNodeLabel,
  onUpdate,
  onPreviewVoice,
  onOpenNodeSettings,
  onClose,
}) => {
  const pc1Ready = settings.backends.pc1.endpointUrl.trim().length > 0;
  const pc2Ready = settings.backends.pc2.endpointUrl.trim().length > 0;
  const cloudReady = settings.backends.cloud.endpointUrl.trim().length > 0;
  const geminiReady = settings.geminiDirect.apiKey.trim().length > 0;
  const anyReady = pc1Ready || pc2Ready || cloudReady || geminiReady;

  const quickRoutes: Array<{
    id: ActiveRouteMode;
    label: string;
    ready: boolean;
    icon: React.ReactNode;
  }> = [
    {
      id: 'auto',
      label: '智能接力',
      ready: anyReady,
      icon: <Zap className="h-3.5 w-3.5" />,
    },
    {
      id: 'pc1',
      label: '电脑 1',
      ready: pc1Ready,
      icon: <Monitor className="h-3.5 w-3.5" />,
    },
    {
      id: 'pc2',
      label: '电脑 2',
      ready: pc2Ready,
      icon: <Monitor className="h-3.5 w-3.5" />,
    },
    {
      id: 'cloud',
      label: '24h 云端',
      ready: cloudReady,
      icon: <Cloud className="h-3.5 w-3.5" />,
    },
  ];

  const handleSelectRoute = (route: ActiveRouteMode) => {
    resetRouteCooldowns();
    onUpdate({activeRoute: route});
  };

  return (
    <BottomSheet
      open={open}
      title="音色与朗读节点"
      subtitle={
        activeNodeLabel
          ? `当前发声：${activeNodeLabel}`
          : anyReady
            ? '支持双电脑一键切换与 24h 云端无感接力'
            : '尚未绑定节点 · 点下方可一键配置'
      }
      onClose={onClose}
    >
      <div className="space-y-5">
        {/* 1-Tap Node Quick-Switcher Strip */}
        <section
          className="rounded-2xl p-3.5"
          style={{
            backgroundColor: 'var(--bg-surface)',
            border: '1px solid var(--border-subtle)',
          }}
        >
          <div className="mb-2.5 flex items-center justify-between gap-2">
            <span className="text-xs font-semibold" style={{color: 'var(--text-secondary)'}}>
              发声通道一键切换
            </span>
            <button
              type="button"
              onClick={onOpenNodeSettings}
              className="flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium active:opacity-80"
              style={{
                backgroundColor: 'var(--accent-soft)',
                color: 'var(--accent)',
              }}
            >
              <Settings2 className="h-3.5 w-3.5" />
              <span>绑定电脑 / 云端</span>
            </button>
          </div>

          <div className="grid grid-cols-4 gap-1.5">
            {quickRoutes.map((item) => {
              const isSelected = settings.activeRoute === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleSelectRoute(item.id)}
                  className="relative flex min-h-[42px] flex-col items-center justify-center gap-0.5 rounded-xl px-1.5 py-1.5 text-xs font-medium active:scale-[0.98]"
                  style={{
                    backgroundColor: isSelected ? 'var(--accent)' : 'var(--bg-elevated)',
                    color: isSelected ? 'var(--accent-fg)' : 'var(--text-primary)',
                    border: isSelected
                      ? '1px solid var(--accent)'
                      : '1px solid var(--border-subtle)',
                  }}
                >
                  <div className="flex items-center gap-1">
                    {item.icon}
                    <span className="truncate">{item.label}</span>
                  </div>
                  <span
                    className="text-[10px]"
                    style={{
                      color: isSelected
                        ? 'var(--accent-fg)'
                        : item.ready
                          ? 'var(--accent)'
                          : 'var(--text-muted)',
                      opacity: isSelected ? 0.9 : 1,
                    }}
                  >
                    {item.id === 'auto'
                      ? anyReady
                        ? '自动择优'
                        : '待配置'
                      : item.ready
                        ? '已绑定'
                        : '未填地址'}
                  </span>
                </button>
              );
            })}
          </div>
        </section>

        {/* Playback Speed Bar */}
        <section>
          <div className="mb-2 flex items-center justify-between text-xs">
            <span className="font-semibold" style={{color: 'var(--text-secondary)'}}>
              朗读语速
            </span>
            <span className="tabular-nums font-semibold" style={{color: 'var(--accent)'}}>
              {settings.playbackRate.toFixed(2).replace(/\.?0+$/, '')}x
            </span>
          </div>
          <div className="grid grid-cols-5 gap-1.5">
            {SPEED_PRESETS.map((rate) => {
              const active = Math.abs(settings.playbackRate - rate) < 0.03;
              return (
                <button
                  key={rate}
                  type="button"
                  onClick={() => onUpdate({playbackRate: rate})}
                  className="min-h-[38px] rounded-xl text-xs font-semibold tabular-nums active:scale-[0.98]"
                  style={{
                    backgroundColor: active ? 'var(--accent)' : 'var(--bg-surface)',
                    color: active ? 'var(--accent-fg)' : 'var(--text-primary)',
                    border: active ? '1px solid var(--accent)' : '1px solid var(--border-subtle)',
                  }}
                >
                  {rate === 1.0 ? '1.0 标准' : `${rate}x`}
                </button>
              );
            })}
          </div>
        </section>

        {/* Female Voice Profiles */}
        <section className="space-y-2.5">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold" style={{color: 'var(--text-secondary)'}}>
              精选女声音色（云端与双电脑通用）
            </span>
            <span style={{color: 'var(--text-muted)'}}>点右侧可试听</span>
          </div>

          {VOICE_PROFILES.map((voice) => {
            const isSelected = settings.voiceId === voice.id;
            const isPreviewing = previewingVoiceId === voice.id;

            return (
              <div
                key={voice.id}
                onClick={() => onUpdate({voiceId: voice.id})}
                className="flex cursor-pointer items-center justify-between gap-3 rounded-2xl p-3.5 active:scale-[0.99]"
                style={{
                  backgroundColor: isSelected ? 'var(--bg-highlight)' : 'var(--bg-surface)',
                  border: isSelected
                    ? '1.5px solid var(--accent)'
                    : '1px solid var(--border-subtle)',
                }}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-sm font-semibold">{voice.name}</span>
                    <span
                      className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium"
                      style={{
                        backgroundColor: voice.prefersGpu
                          ? 'var(--accent)'
                          : 'var(--accent-soft)',
                        color: voice.prefersGpu ? 'var(--accent-fg)' : 'var(--accent)',
                      }}
                    >
                      {voice.prefersGpu ? (
                        <Cpu className="h-2.5 w-2.5" />
                      ) : (
                        <Sparkles className="h-2.5 w-2.5" />
                      )}
                      {voice.tag}
                    </span>
                    {isSelected && (
                      <Check className="h-4 w-4 shrink-0" style={{color: 'var(--accent)'}} />
                    )}
                  </div>
                  <p
                    className="mt-1 text-xs leading-relaxed"
                    style={{color: 'var(--text-secondary)'}}
                  >
                    {voice.subtitle}
                  </p>
                </div>

                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onUpdate({voiceId: voice.id});
                    onPreviewVoice(voice.id);
                  }}
                  aria-label={`试听 ${voice.name}`}
                  className="flex min-h-[38px] shrink-0 items-center gap-1.5 rounded-xl px-3 text-xs font-medium active:opacity-85"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    color: 'var(--text-primary)',
                    border: '1px solid var(--border-strong)',
                  }}
                >
                  {isPreviewing ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" style={{color: 'var(--accent)'}} />
                      <span>试听中</span>
                    </>
                  ) : (
                    <>
                      <Volume2 className="h-3.5 w-3.5" style={{color: 'var(--accent)'}} />
                      <span>试听</span>
                    </>
                  )}
                </button>
              </div>
            );
          })}
        </section>
      </div>
    </BottomSheet>
  );
};
