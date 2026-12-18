import React, {useEffect, useState} from 'react';
import {
  Check,
  Copy,
  Cpu,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Moon,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Trash2,
  Volume2,
  Zap,
} from 'lucide-react';
import {
  EYE_CARE_THEMES,
  GEMINI_TTS_MODELS,
  READER_FONTS,
  STYLE_PRESET_CHIPS,
} from '../data/voices';
import type {ActivePcSlot, GptSovitsLang, ReaderSettings} from '../types/reader';
import {clearAudioCache, getAudioCacheStats} from '../utils/audioCache';
import {
  probeLocalBackendHealth,
  resetGeminiModelResolutionCache,
  resetPcFailoverCooldowns,
} from '../utils/ttsClient';
import {BottomSheet} from './BottomSheet';

export type SettingsTab = 'engine' | 'appearance' | 'app';

interface SettingsSheetProps {
  open: boolean;
  initialTab?: SettingsTab;
  settings: ReaderSettings;
  sleepMinutesRemaining: number | null;
  previewingVoiceId: string | null;
  onUpdate: (patch: Partial<ReaderSettings>) => void;
  onPreviewVoice: (voiceId: string) => void;
  onSetSleepTimer: (minutes: number | null) => void;
  onClose: () => void;
}

const OFFICIAL_PWA_URL = 'https://changewick.github.io/yuejiandan-studio/';

const GPTSOVITS_LANG_OPTIONS: Array<{value: GptSovitsLang; label: string}> = [
  {value: 'zh', label: '中文 (zh)'},
  {value: 'yue', label: '粤语 (yue)'},
  {value: 'en', label: '英文 (en)'},
  {value: 'auto', label: '自动识别 (auto)'},
];

function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 MB';
  const mb = bytes / (1024 * 1024);
  return mb < 0.1 ? '< 0.1 MB' : `${mb.toFixed(1)} MB`;
}

export const SettingsSheet: React.FC<SettingsSheetProps> = ({
  open,
  initialTab = 'engine',
  settings,
  sleepMinutesRemaining,
  previewingVoiceId,
  onUpdate,
  onPreviewVoice,
  onSetSleepTimer,
  onClose,
}) => {
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab);
  const [showApiKeyPlain, setShowApiKeyPlain] = useState(false);
  const [pcProbes, setPcProbes] = useState<
    Record<'pc1' | 'pc2', {loading: boolean; message: string}>
  >({
    pc1: {loading: false, message: ''},
    pc2: {loading: false, message: ''},
  });
  const [cacheStats, setCacheStats] = useState<{count: number; bytes: number}>({
    count: 0,
    bytes: 0,
  });
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [cacheCleared, setCacheCleared] = useState(false);

  useEffect(() => {
    if (open) {
      setActiveTab(initialTab);
    }
  }, [open, initialTab]);

  useEffect(() => {
    if (!open || activeTab !== 'app') return;
    void getAudioCacheStats().then(setCacheStats);
  }, [open, activeTab]);

  const isGemini = settings.ttsMode === 'gemini';

  const handleCopyOfficialUrl = async () => {
    try {
      await navigator.clipboard.writeText(OFFICIAL_PWA_URL);
      setCopiedUrl(true);
      setTimeout(() => setCopiedUrl(false), 2500);
    } catch {
      // ignore
    }
  };

  const handleClearAudioCache = async () => {
    await clearAudioCache();
    setCacheStats({count: 0, bytes: 0});
    setCacheCleared(true);
    setTimeout(() => setCacheCleared(false), 2500);
  };

  const handleForceRefreshApp = async () => {
    try {
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.unregister()));
      }
    } catch {
      // ignore
    }
    window.location.reload();
  };

  return (
    <BottomSheet
      open={open}
      title="语音引擎与阅读设置"
      subtitle="极速免费 Gemini 直连 + 保留本地 GPT-SoVITS 接口"
      onClose={onClose}
    >
      <div className="space-y-5">
        {/* Top 3-Tab Bar */}
        <div
          className="grid grid-cols-3 gap-1 rounded-2xl p-1"
          style={{
            backgroundColor: 'var(--bg-surface)',
            border: '1px solid var(--border-subtle)',
          }}
        >
          {(
            [
              {id: 'engine', label: '语音引擎'},
              {id: 'appearance', label: '外观与阅读'},
              {id: 'app', label: '桌面与缓存'},
            ] as const
          ).map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className="min-h-[38px] rounded-xl text-xs font-semibold active:scale-[0.99]"
                style={{
                  backgroundColor: active ? 'var(--bg-elevated)' : 'transparent',
                  color: active ? 'var(--accent)' : 'var(--text-secondary)',
                  boxShadow: active ? '0 1px 4px rgba(0,0,0,0.06)' : 'none',
                }}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* TAB 1: Two-Mode Engine Config */}
        {activeTab === 'engine' && (
          <div className="space-y-4">
            {/* Mode Switcher */}
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => onUpdate({ttsMode: 'gemini'})}
                className="flex flex-col items-start rounded-2xl p-3.5 text-left active:scale-[0.99]"
                style={{
                  backgroundColor: isGemini ? 'var(--accent)' : 'var(--bg-surface)',
                  color: isGemini ? 'var(--accent-fg)' : 'var(--text-primary)',
                  border: isGemini ? '1.5px solid var(--accent)' : '1px solid var(--border-subtle)',
                }}
              >
                <div className="flex items-center gap-1.5 text-xs font-semibold">
                  <Zap className="h-4 w-4 shrink-0" />
                  <span>模式一：Gemini 极速免费</span>
                </div>
                <span
                  className="mt-1 text-[11px]"
                  style={{
                    color: isGemini ? 'var(--accent-fg)' : 'var(--text-muted)',
                    opacity: isGemini ? 0.92 : 1,
                  }}
                >
                  无需开电脑 · 3.8 Lite 最快模型
                </span>
              </button>

              <button
                type="button"
                onClick={() => onUpdate({ttsMode: 'gptsovits'})}
                className="flex flex-col items-start rounded-2xl p-3.5 text-left active:scale-[0.99]"
                style={{
                  backgroundColor: !isGemini ? 'var(--accent)' : 'var(--bg-surface)',
                  color: !isGemini ? 'var(--accent-fg)' : 'var(--text-primary)',
                  border: !isGemini ? '1.5px solid var(--accent)' : '1px solid var(--border-subtle)',
                }}
              >
                <div className="flex items-center gap-1.5 text-xs font-semibold">
                  <Cpu className="h-4 w-4 shrink-0" />
                  <span>模式二：双电脑后端 / GPT-SoVITS</span>
                </div>
                <span
                  className="mt-1 text-[11px]"
                  style={{
                    color: !isGemini ? 'var(--accent-fg)' : 'var(--text-muted)',
                    opacity: !isGemini ? 0.92 : 1,
                  }}
                >
                  两台电脑 Tailscale 自由切换与接力
                </span>
              </button>
            </div>

            {isGemini ? (
              /* MODE 1: Fastest Free Gemini Direct Config */
              <div
                className="space-y-4 rounded-2xl p-4"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  border: '1px solid var(--border-subtle)',
                }}
              >
                <div
                  className="flex items-start gap-2 rounded-xl p-2.5 text-[11px] leading-relaxed"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    color: 'var(--text-secondary)',
                  }}
                >
                  <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" style={{color: 'var(--accent)'}} />
                  <span>
                    你的免费 Gemini API Key <strong>100% 仅保存在手机本机 Safari</strong>，绝不上传服务器。默认已锁定最快的{' '}
                    <strong>3.8 Flash-Lite</strong> 模型，并开启<strong>多模型自动轮换 + 限速自动排队续读</strong>，读长文不会中途断开。
                  </span>
                </div>

                {/* API Key input */}
                <div className="space-y-1.5">
                  <label className="flex items-center gap-1.5 text-xs font-semibold">
                    <KeyRound className="h-3.5 w-3.5" style={{color: 'var(--accent)'}} />
                    <span>Gemini 免费 API Key</span>
                  </label>
                  <div className="relative">
                    <input
                      type={showApiKeyPlain ? 'text' : 'password'}
                      autoCapitalize="off"
                      autoCorrect="off"
                      spellCheck={false}
                      placeholder="粘贴 AIza... 开头的免费 API Key"
                      value={settings.geminiDirect.apiKey}
                      onChange={(e) => {
                        resetGeminiModelResolutionCache();
                        onUpdate({
                          geminiDirect: {
                            ...settings.geminiDirect,
                            apiKey: e.target.value,
                          },
                        });
                      }}
                      className="min-h-[42px] w-full rounded-xl pr-10 pl-3 text-xs outline-none"
                      style={{
                        backgroundColor: 'var(--bg-elevated)',
                        color: 'var(--text-primary)',
                        border: '1px solid var(--border-strong)',
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => setShowApiKeyPlain((v) => !v)}
                      aria-label={showApiKeyPlain ? '隐藏密钥' : '显示密钥'}
                      className="absolute inset-y-0 right-2 flex items-center px-1.5"
                      style={{color: 'var(--text-muted)'}}
                    >
                      {showApiKeyPlain ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>

                {/* Model Selector */}
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold">免费 TTS 模型（首选最快 Lite 版）</label>
                  <div className="space-y-1.5">
                    {GEMINI_TTS_MODELS.map((m) => {
                      const selected = settings.geminiDirect.model === m.id;
                      return (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => {
                            resetGeminiModelResolutionCache();
                            onUpdate({
                              geminiDirect: {
                                ...settings.geminiDirect,
                                model: m.id,
                              },
                            });
                          }}
                          className="flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2.5 text-left"
                          style={{
                            backgroundColor: selected ? 'var(--bg-highlight)' : 'var(--bg-elevated)',
                            border: selected
                              ? '1.5px solid var(--accent)'
                              : '1px solid var(--border-subtle)',
                          }}
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="text-xs font-semibold">{m.label}</span>
                              <span
                                className="rounded-full px-2 py-0.5 text-[10px] font-medium"
                                style={{
                                  backgroundColor: 'var(--accent-soft)',
                                  color: 'var(--accent)',
                                }}
                              >
                                {m.badge}
                              </span>
                            </div>
                            <p className="mt-0.5 text-[11px]" style={{color: 'var(--text-muted)'}}>
                              {m.hint}
                            </p>
                          </div>
                          {selected && (
                            <Check className="h-4 w-4 shrink-0" style={{color: 'var(--accent)'}} />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Style Prompt */}
                <div className="space-y-2">
                  <label className="text-xs font-semibold">朗读风格提示词（Style）</label>
                  <input
                    type="text"
                    value={settings.geminiDirect.stylePrompt}
                    onChange={(e) =>
                      onUpdate({
                        geminiDirect: {
                          ...settings.geminiDirect,
                          stylePrompt: e.target.value,
                        },
                      })
                    }
                    className="min-h-[40px] w-full rounded-xl px-3 text-xs outline-none"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      color: 'var(--text-primary)',
                      border: '1px solid var(--border-strong)',
                    }}
                  />
                  <div className="flex flex-wrap gap-1.5">
                    {STYLE_PRESET_CHIPS.map((chip) => (
                      <button
                        key={chip.label}
                        type="button"
                        onClick={() =>
                          onUpdate({
                            geminiDirect: {
                              ...settings.geminiDirect,
                              stylePrompt: chip.prompt,
                            },
                          })
                        }
                        className="rounded-full px-2.5 py-1 text-[11px] font-medium"
                        style={{
                          backgroundColor:
                            settings.geminiDirect.stylePrompt === chip.prompt
                              ? 'var(--accent)'
                              : 'var(--bg-elevated)',
                          color:
                            settings.geminiDirect.stylePrompt === chip.prompt
                              ? 'var(--accent-fg)'
                              : 'var(--text-secondary)',
                          border: '1px solid var(--border-subtle)',
                        }}
                      >
                        {chip.label}
                      </button>
                    ))}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => onPreviewVoice(settings.geminiDirect.prebuiltVoice)}
                  className="flex min-h-[40px] w-full items-center justify-center gap-1.5 rounded-xl text-xs font-semibold active:scale-[0.99]"
                  style={{
                    backgroundColor: 'var(--accent)',
                    color: 'var(--accent-fg)',
                  }}
                >
                  {previewingVoiceId === settings.geminiDirect.prebuiltVoice ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Volume2 className="h-4 w-4" />
                  )}
                  <span>试听当前 Gemini 音色（{settings.geminiDirect.voiceDisplayName}）</span>
                </button>
              </div>
            ) : (
              /* MODE 2: Dual-PC Tailscale Backends + Custom Local GPT-SoVITS */
              <div
                className="space-y-4 rounded-2xl p-4"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  border: '1px solid var(--border-subtle)',
                }}
              >
                <div className="text-xs leading-relaxed" style={{color: 'var(--text-secondary)'}}>
                  两台 Windows 电脑都能用（<strong>普通电脑无需 4060 显卡</strong>，只要双击启动{' '}
                  <code>8788</code> 端口并运行 <code>tailscale serve --bg 8788</code> 即可）。一台关机时手机自动接力到另一台！
                </div>

                {/* 3-button PC priority selector */}
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold">双电脑切换策略（断线 45 秒自动接力）</label>
                  <div className="grid grid-cols-3 gap-1.5">
                    {(
                      [
                        {id: 'auto', label: '自动接力（电脑1➔2）'},
                        {id: 'pc1', label: '优先电脑 1'},
                        {id: 'pc2', label: '优先电脑 2'},
                      ] as Array<{id: ActivePcSlot; label: string}>
                    ).map((opt) => {
                      const selected = settings.customLocalTts.activePc === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => {
                            resetPcFailoverCooldowns();
                            onUpdate({
                              customLocalTts: {
                                ...settings.customLocalTts,
                                activePc: opt.id,
                              },
                            });
                          }}
                          className="min-h-[38px] rounded-xl px-2 text-[11px] font-semibold active:scale-[0.99]"
                          style={{
                            backgroundColor: selected ? 'var(--accent)' : 'var(--bg-elevated)',
                            color: selected ? 'var(--accent-fg)' : 'var(--text-primary)',
                            border: selected
                              ? '1px solid var(--accent)'
                              : '1px solid var(--border-subtle)',
                          }}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* PC 1 Card */}
                <div
                  className="space-y-2 rounded-xl p-3"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    border: '1px solid var(--border-subtle)',
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <label className="text-xs font-semibold">电脑 1（主力机，如 4060 电脑）</label>
                    <button
                      type="button"
                      disabled={pcProbes.pc1.loading}
                      onClick={async () => {
                        setPcProbes((p) => ({...p, pc1: {loading: true, message: '检测中…'}}));
                        const res = await probeLocalBackendHealth(
                          settings.customLocalTts.endpointUrl,
                        );
                        if (res.ok) resetPcFailoverCooldowns('pc1');
                        setPcProbes((p) => ({...p, pc1: {loading: false, message: res.message}}));
                      }}
                      className="rounded-lg px-2.5 py-1 text-[11px] font-semibold active:opacity-80"
                      style={{
                        backgroundColor: 'var(--accent-soft)',
                        color: 'var(--accent)',
                      }}
                    >
                      {pcProbes.pc1.loading ? '检测中…' : '一键检测连接'}
                    </button>
                  </div>
                  <input
                    type="url"
                    inputMode="url"
                    autoCapitalize="off"
                    autoCorrect="off"
                    spellCheck={false}
                    placeholder="https://电脑1名字.tailxxxx.ts.net"
                    value={settings.customLocalTts.endpointUrl}
                    onChange={(e) => {
                      resetPcFailoverCooldowns('pc1');
                      onUpdate({
                        customLocalTts: {
                          ...settings.customLocalTts,
                          endpointUrl: e.target.value,
                        },
                      });
                    }}
                    className="min-h-[40px] w-full rounded-xl px-3 text-xs outline-none"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      color: 'var(--text-primary)',
                      border: '1px solid var(--border-strong)',
                    }}
                  />
                  {pcProbes.pc1.message && (
                    <div className="text-[11px] font-medium" style={{color: 'var(--text-secondary)'}}>
                      {pcProbes.pc1.message}
                    </div>
                  )}
                </div>

                {/* PC 2 Card */}
                <div
                  className="space-y-2 rounded-xl p-3"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    border: '1px solid var(--border-subtle)',
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <label className="text-xs font-semibold">电脑 2（备用机，普通 Windows 电脑同样适用）</label>
                    <button
                      type="button"
                      disabled={pcProbes.pc2.loading}
                      onClick={async () => {
                        setPcProbes((p) => ({...p, pc2: {loading: true, message: '检测中…'}}));
                        const res = await probeLocalBackendHealth(
                          settings.customLocalTts.secondaryEndpointUrl,
                        );
                        if (res.ok) resetPcFailoverCooldowns('pc2');
                        setPcProbes((p) => ({...p, pc2: {loading: false, message: res.message}}));
                      }}
                      className="rounded-lg px-2.5 py-1 text-[11px] font-semibold active:opacity-80"
                      style={{
                        backgroundColor: 'var(--accent-soft)',
                        color: 'var(--accent)',
                      }}
                    >
                      {pcProbes.pc2.loading ? '检测中…' : '一键检测连接'}
                    </button>
                  </div>
                  <input
                    type="url"
                    inputMode="url"
                    autoCapitalize="off"
                    autoCorrect="off"
                    spellCheck={false}
                    placeholder="https://电脑2名字.tailxxxx.ts.net"
                    value={settings.customLocalTts.secondaryEndpointUrl}
                    onChange={(e) => {
                      resetPcFailoverCooldowns('pc2');
                      onUpdate({
                        customLocalTts: {
                          ...settings.customLocalTts,
                          secondaryEndpointUrl: e.target.value,
                        },
                      });
                    }}
                    className="min-h-[40px] w-full rounded-xl px-3 text-xs outline-none"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      color: 'var(--text-primary)',
                      border: '1px solid var(--border-strong)',
                    }}
                  />
                  {pcProbes.pc2.message && (
                    <div className="text-[11px] font-medium" style={{color: 'var(--text-secondary)'}}>
                      {pcProbes.pc2.message}
                    </div>
                  )}
                </div>

                {/* Optional GPT-SoVITS GPU Parameters */}
                <div
                  className="space-y-3 border-t pt-3"
                  style={{borderColor: 'var(--border-subtle)'}}
                >
                  <div className="text-xs font-semibold" style={{color: 'var(--text-secondary)'}}>
                    可选进阶：本地 GPT-SoVITS 克隆女声参数（仅装了显卡模型才需要填）
                  </div>

                  <div className="space-y-1">
                    <label className="text-xs font-semibold">
                      参考音频路径（ref_audio_path，服务端本地路径）
                    </label>
                    <input
                      type="text"
                      autoCapitalize="off"
                      autoCorrect="off"
                      spellCheck={false}
                      placeholder="例如 D:/GPT-SoVITS/ref/jok.wav"
                      value={settings.customLocalTts.refAudioPath}
                      onChange={(e) =>
                        onUpdate({
                          customLocalTts: {
                            ...settings.customLocalTts,
                            refAudioPath: e.target.value,
                          },
                        })
                      }
                      className="min-h-[40px] w-full rounded-xl px-3 text-xs outline-none"
                      style={{
                        backgroundColor: 'var(--bg-elevated)',
                        color: 'var(--text-primary)',
                        border: '1px solid var(--border-strong)',
                      }}
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-xs font-semibold">参考音频对应台词（prompt_text）</label>
                    <input
                      type="text"
                      placeholder="填写参考音频里说的那句话"
                      value={settings.customLocalTts.promptText}
                      onChange={(e) =>
                        onUpdate({
                          customLocalTts: {
                            ...settings.customLocalTts,
                            promptText: e.target.value,
                          },
                        })
                      }
                      className="min-h-[40px] w-full rounded-xl px-3 text-xs outline-none"
                      style={{
                        backgroundColor: 'var(--bg-elevated)',
                        color: 'var(--text-primary)',
                        border: '1px solid var(--border-strong)',
                      }}
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-2.5">
                    <div className="space-y-1">
                      <label className="text-[11px] font-medium" style={{color: 'var(--text-secondary)'}}>
                        参考音频语种
                      </label>
                      <select
                        value={settings.customLocalTts.promptLang}
                        onChange={(e) =>
                          onUpdate({
                            customLocalTts: {
                              ...settings.customLocalTts,
                              promptLang: e.target.value as GptSovitsLang,
                            },
                          })
                        }
                        className="min-h-[38px] w-full rounded-xl px-2.5 text-xs outline-none"
                        style={{
                          backgroundColor: 'var(--bg-elevated)',
                          color: 'var(--text-primary)',
                          border: '1px solid var(--border-strong)',
                        }}
                      >
                        {GPTSOVITS_LANG_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="space-y-1">
                      <label className="text-[11px] font-medium" style={{color: 'var(--text-secondary)'}}>
                        朗读合成语种
                      </label>
                      <select
                        value={settings.customLocalTts.textLang}
                        onChange={(e) =>
                          onUpdate({
                            customLocalTts: {
                              ...settings.customLocalTts,
                              textLang: e.target.value as GptSovitsLang,
                            },
                          })
                        }
                        className="min-h-[38px] w-full rounded-xl px-2.5 text-xs outline-none"
                        style={{
                          backgroundColor: 'var(--bg-elevated)',
                          color: 'var(--text-primary)',
                          border: '1px solid var(--border-strong)',
                        }}
                      >
                        {GPTSOVITS_LANG_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => onPreviewVoice('gptsovits-local')}
                  className="flex min-h-[40px] w-full items-center justify-center gap-1.5 rounded-xl text-xs font-semibold active:scale-[0.99]"
                  style={{
                    backgroundColor: 'var(--accent)',
                    color: 'var(--accent-fg)',
                  }}
                >
                  {previewingVoiceId === 'gptsovits-local' ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Volume2 className="h-4 w-4" />
                  )}
                  <span>试听测试当前双电脑 / 本地后端</span>
                </button>
              </div>
            )}
          </div>
        )}

        {/* TAB 2: Appearance & Reading */}
        {activeTab === 'appearance' && (
          <div className="space-y-5">
            <section>
              <div className="mb-2 text-xs font-semibold" style={{color: 'var(--text-secondary)'}}>
                护眼主题
              </div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {EYE_CARE_THEMES.map((t) => {
                  const active = settings.theme === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => onUpdate({theme: t.id})}
                      className="flex min-h-[48px] items-center justify-between rounded-xl px-3 py-2 text-left text-xs font-semibold active:scale-[0.98]"
                      style={{
                        backgroundColor: t.swatchBg,
                        color: t.swatchText,
                        border: active
                          ? '2px solid var(--accent)'
                          : `1px solid ${t.swatchBorder}`,
                      }}
                    >
                      <span>{t.name}</span>
                      {active && <Check className="h-4 w-4 shrink-0" />}
                    </button>
                  );
                })}
              </div>
            </section>

            <section>
              <div className="mb-2 text-xs font-semibold" style={{color: 'var(--text-secondary)'}}>
                系统原生字体（零加载卡顿）
              </div>
              <div className="grid grid-cols-2 gap-2">
                {READER_FONTS.map((f) => {
                  const active = settings.font === f.id;
                  return (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => onUpdate({font: f.id})}
                      className="flex flex-col items-start rounded-xl px-3.5 py-2.5 text-left active:scale-[0.98]"
                      style={{
                        backgroundColor: active ? 'var(--bg-highlight)' : 'var(--bg-surface)',
                        border: active
                          ? '1.5px solid var(--accent)'
                          : '1px solid var(--border-subtle)',
                      }}
                    >
                      <span className="text-sm font-semibold" style={{fontFamily: f.family}}>
                        {f.name} · {f.preview}
                      </span>
                      <span className="mt-0.5 text-[11px]" style={{color: 'var(--text-muted)'}}>
                        {f.scene}
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>

            <section
              className="space-y-4 rounded-2xl p-4"
              style={{
                backgroundColor: 'var(--bg-surface)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              <div>
                <div className="mb-1.5 flex justify-between text-xs">
                  <span className="font-medium">字号大小</span>
                  <span className="tabular-nums font-semibold" style={{color: 'var(--accent)'}}>
                    {settings.fontSize} px
                  </span>
                </div>
                <input
                  type="range"
                  min={16}
                  max={28}
                  step={1}
                  value={settings.fontSize}
                  onChange={(e) => onUpdate({fontSize: Number(e.target.value)})}
                  className="reader-slider w-full"
                />
              </div>

              <div>
                <div className="mb-1.5 flex justify-between text-xs">
                  <span className="font-medium">行距松紧</span>
                  <span className="tabular-nums font-semibold" style={{color: 'var(--accent)'}}>
                    {settings.lineHeight.toFixed(1)} 倍
                  </span>
                </div>
                <input
                  type="range"
                  min={1.6}
                  max={2.2}
                  step={0.1}
                  value={settings.lineHeight}
                  onChange={(e) => onUpdate({lineHeight: Number(e.target.value)})}
                  className="reader-slider w-full"
                />
              </div>
            </section>

            <section
              className="space-y-3 rounded-2xl p-4"
              style={{
                backgroundColor: 'var(--bg-surface)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              <label className="flex cursor-pointer items-center justify-between gap-3">
                <div>
                  <div className="text-xs font-semibold">朗读时自动跟随滚动</div>
                  <div className="text-[11px]" style={{color: 'var(--text-muted)'}}>
                    手指主动滑动翻阅时自动礼让 4 秒不抢屏
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={settings.autoScroll}
                  onChange={(e) => onUpdate({autoScroll: e.target.checked})}
                  className="h-5 w-5 accent-[var(--accent)]"
                />
              </label>

              <label className="flex cursor-pointer items-center justify-between gap-3">
                <div>
                  <div className="text-xs font-semibold">剧本智能演绎模式</div>
                  <div className="text-[11px]" style={{color: 'var(--text-muted)'}}>
                    自动识别（轻笑）（停顿）等提示词，只念台词不念括号说明
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={settings.scriptMode}
                  onChange={(e) => onUpdate({scriptMode: e.target.checked})}
                  className="h-5 w-5 accent-[var(--accent)]"
                />
              </label>

              <label className="flex cursor-pointer items-center justify-between gap-3">
                <div>
                  <div className="text-xs font-semibold">打开书籍静默预热首句</div>
                  <div className="text-[11px]" style={{color: 'var(--text-muted)'}}>
                    点播放即刻出声，减少首句等待
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={settings.autoWarmup}
                  onChange={(e) => onUpdate({autoWarmup: e.target.checked})}
                  className="h-5 w-5 accent-[var(--accent)]"
                />
              </label>
            </section>

            <section
              className="rounded-2xl p-4"
              style={{
                backgroundColor: 'var(--bg-surface)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              <div className="mb-2.5 flex items-center justify-between text-xs">
                <span className="flex items-center gap-1.5 font-semibold">
                  <Moon className="h-3.5 w-3.5" style={{color: 'var(--accent)'}} />
                  睡前定时关闭
                </span>
                {sleepMinutesRemaining !== null && (
                  <span className="font-semibold" style={{color: 'var(--accent)'}}>
                    剩余 {sleepMinutesRemaining} 分钟
                  </span>
                )}
              </div>
              <div className="grid grid-cols-4 gap-1.5">
                {[
                  {label: '不开启', val: null},
                  {label: '15 分钟', val: 15},
                  {label: '30 分钟', val: 30},
                  {label: '60 分钟', val: 60},
                ].map((opt) => {
                  const active =
                    (opt.val === null && sleepMinutesRemaining === null) ||
                    (opt.val !== null && sleepMinutesRemaining === opt.val);
                  return (
                    <button
                      key={opt.label}
                      type="button"
                      onClick={() => onSetSleepTimer(opt.val)}
                      className="min-h-[36px] rounded-xl text-xs font-medium active:scale-[0.98]"
                      style={{
                        backgroundColor: active ? 'var(--accent)' : 'var(--bg-elevated)',
                        color: active ? 'var(--accent-fg)' : 'var(--text-primary)',
                        border: active
                          ? '1px solid var(--accent)'
                          : '1px solid var(--border-subtle)',
                      }}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </section>
          </div>
        )}

        {/* TAB 3: Home Screen App & Cache */}
        {activeTab === 'app' && (
          <div className="space-y-4">
            <section
              className="space-y-3 rounded-2xl p-4"
              style={{
                backgroundColor: 'var(--bg-surface)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              <div className="flex items-center gap-2 text-xs font-semibold">
                <Smartphone className="h-4 w-4" style={{color: 'var(--accent)'}} />
                <span>iPhone 添加到主屏幕成为独立全屏 App</span>
              </div>
              <ol
                className="list-inside list-decimal space-y-1 text-xs leading-relaxed"
                style={{color: 'var(--text-secondary)'}}
              >
                <li>在苹果自带 <strong>Safari 浏览器</strong> 打开下方网址（不要在微信内添加）。</li>
                <li>点底部中间 <strong>「分享」图标</strong>（方框向上箭头）。</li>
                <li>选 <strong>「添加到主屏幕」</strong> ➔ 点右上角添加即可。</li>
              </ol>

              <button
                type="button"
                onClick={() => void handleCopyOfficialUrl()}
                className="flex min-h-[40px] w-full items-center justify-center gap-1.5 rounded-xl text-xs font-semibold active:scale-[0.99]"
                style={{
                  backgroundColor: 'var(--accent)',
                  color: 'var(--accent-fg)',
                }}
              >
                {copiedUrl ? (
                  <>
                    <Check className="h-4 w-4" />
                    <span>已复制网址，可粘贴到 Safari 打开</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-4 w-4" />
                    <span>一键复制独立 App 网址</span>
                  </>
                )}
              </button>
            </section>

            <section
              className="space-y-3 rounded-2xl p-4"
              style={{
                backgroundColor: 'var(--bg-surface)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              <div className="flex items-center justify-between text-xs">
                <div>
                  <div className="font-semibold">离线语音缓存（IndexedDB）</div>
                  <div className="mt-0.5 text-[11px]" style={{color: 'var(--text-muted)'}}>
                    已缓存 {cacheStats.count} 段语音 · 约占 {formatBytes(cacheStats.bytes)}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void handleClearAudioCache()}
                  className="flex min-h-[36px] items-center gap-1 rounded-xl px-3 text-xs font-medium active:opacity-80"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    color: 'var(--text-primary)',
                    border: '1px solid var(--border-strong)',
                  }}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>{cacheCleared ? '已清空' : '清空缓存'}</span>
                </button>
              </div>

              <div
                className="flex items-center justify-between border-t pt-3 text-xs"
                style={{borderColor: 'var(--border-subtle)'}}
              >
                <div>
                  <div className="font-semibold">强制刷新到最新版本</div>
                  <div className="mt-0.5 text-[11px]" style={{color: 'var(--text-muted)'}}>
                    若桌面图标缓存了旧版界面，点此立即更新
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void handleForceRefreshApp()}
                  className="flex min-h-[36px] items-center gap-1 rounded-xl px-3 text-xs font-medium active:opacity-80"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    color: 'var(--text-primary)',
                    border: '1px solid var(--border-strong)',
                  }}
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>刷新版本</span>
                </button>
              </div>
            </section>
          </div>
        )}
      </div>
    </BottomSheet>
  );
};
