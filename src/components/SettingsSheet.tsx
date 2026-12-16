import React, {useEffect, useState} from 'react';
import {
  Activity,
  Check,
  ChevronDown,
  ChevronUp,
  Cloud,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Monitor,
  Moon,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Trash2,
  Zap,
} from 'lucide-react';
import {EYE_CARE_THEMES, GEMINI_TTS_MODELS, READER_FONTS} from '../data/voices';
import type {
  ActiveRouteMode,
  BackendSlotId,
  NodeEnginePreference,
  ReaderSettings,
} from '../types/reader';
import {clearAudioCache, getAudioCacheStats} from '../utils/audioCache';
import {resetRouteCooldowns} from '../utils/ttsBackendRouter';
import {
  type NodeHealthResult,
  probeBackendNodeHealth,
  resetGeminiModelResolutionCache,
} from '../utils/ttsClient';
import {BottomSheet} from './BottomSheet';

export type SettingsTab = 'nodes' | 'appearance' | 'app';

interface SettingsSheetProps {
  open: boolean;
  initialTab?: SettingsTab;
  settings: ReaderSettings;
  sleepMinutesRemaining: number | null;
  onUpdate: (patch: Partial<ReaderSettings>) => void;
  onSetSleepTimer: (minutes: number | null) => void;
  onClose: () => void;
}

const OFFICIAL_PWA_URL = 'https://changewick.github.io/yuejiandan-studio/';

function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 MB';
  const mb = bytes / (1024 * 1024);
  return mb < 0.1 ? '< 0.1 MB' : `${mb.toFixed(1)} MB`;
}

export const SettingsSheet: React.FC<SettingsSheetProps> = ({
  open,
  initialTab = 'nodes',
  settings,
  sleepMinutesRemaining,
  onUpdate,
  onSetSleepTimer,
  onClose,
}) => {
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab);
  const [probeState, setProbeState] = useState<
    Partial<Record<BackendSlotId, {loading: boolean; result?: NodeHealthResult}>>
  >({});
  const [showGeminiSection, setShowGeminiSection] = useState(
    () => settings.activeRoute === 'gemini' || settings.geminiDirect.apiKey.trim().length > 0,
  );
  const [showApiKeyPlain, setShowApiKeyPlain] = useState(false);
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

  const updateBackendNode = (
    slot: BackendSlotId,
    patch: Partial<ReaderSettings['backends'][BackendSlotId]>,
  ) => {
    resetRouteCooldowns(slot);
    onUpdate({
      backends: {
        ...settings.backends,
        [slot]: {
          ...settings.backends[slot],
          ...patch,
        },
      },
    });
  };

  const handleProbeNode = async (slot: BackendSlotId) => {
    const url = settings.backends[slot].endpointUrl;
    setProbeState((prev) => ({...prev, [slot]: {loading: true}}));
    const result = await probeBackendNodeHealth(url);
    if (result.ok) {
      resetRouteCooldowns(slot);
    }
    setProbeState((prev) => ({...prev, [slot]: {loading: false, result}}));
  };

  const handleProbeAllConfigured = async () => {
    const slots: BackendSlotId[] = ['pc1', 'pc2', 'cloud'];
    await Promise.all(
      slots
        .filter((s) => settings.backends[s].endpointUrl.trim().length > 0)
        .map((s) => handleProbeNode(s)),
    );
  };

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

  const routeChoices: Array<{id: ActiveRouteMode; label: string; desc: string}> = [
    {id: 'auto', label: '智能接力', desc: '电脑1 ➔ 电脑2 ➔ 24h云端 自动切换'},
    {id: 'pc1', label: '优先电脑 1', desc: '主力电脑开机优先用它'},
    {id: 'pc2', label: '优先电脑 2', desc: '备用电脑开机优先用它'},
    {id: 'cloud', label: '24h 云端', desc: '电脑全关也能全天秒读'},
    {id: 'gemini', label: 'Gemini 本地', desc: '仅用本机浏览器 Key'},
  ];

  const renderNodeCard = (
    slot: BackendSlotId,
    badge: string,
    placeholder: string,
    helperTip: string,
    icon: React.ReactNode,
  ) => {
    const node = settings.backends[slot];
    const probe = probeState[slot];
    const hasUrl = node.endpointUrl.trim().length > 0;
    const isPc = slot === 'pc1' || slot === 'pc2';

    return (
      <div
        key={slot}
        className="space-y-3 rounded-2xl p-4"
        style={{
          backgroundColor: 'var(--bg-surface)',
          border: '1px solid var(--border-subtle)',
        }}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <span
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg"
              style={{
                backgroundColor: 'var(--accent-soft)',
                color: 'var(--accent)',
              }}
            >
              {icon}
            </span>
            <input
              type="text"
              value={node.name}
              onChange={(e) => updateBackendNode(slot, {name: e.target.value})}
              aria-label={`${badge} 备注名称`}
              className="min-w-0 flex-1 bg-transparent text-sm font-semibold outline-none"
              style={{color: 'var(--text-primary)'}}
            />
          </div>

          <span
            className="shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-medium"
            style={{
              backgroundColor: hasUrl ? 'var(--accent-soft)' : 'var(--bg-elevated)',
              color: hasUrl ? 'var(--accent)' : 'var(--text-muted)',
            }}
          >
            {hasUrl ? badge : '未填写'}
          </span>
        </div>

        <div className="space-y-1.5">
          <input
            type="url"
            inputMode="url"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            placeholder={placeholder}
            value={node.endpointUrl}
            onChange={(e) => updateBackendNode(slot, {endpointUrl: e.target.value})}
            className="min-h-[42px] w-full rounded-xl px-3 text-xs outline-none"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              color: 'var(--text-primary)',
              border: '1px solid var(--border-strong)',
            }}
          />
          <p className="text-[11px] leading-relaxed" style={{color: 'var(--text-muted)'}}>
            {helperTip}
          </p>
        </div>

        {isPc && (
          <div className="flex items-center justify-between gap-2 text-xs">
            <span style={{color: 'var(--text-secondary)'}}>电脑端音源策略</span>
            <select
              value={node.preferredEngine}
              onChange={(e) =>
                updateBackendNode(slot, {
                  preferredEngine: e.target.value as NodeEnginePreference,
                })
              }
              className="min-h-[34px] rounded-xl px-2.5 text-xs outline-none"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                color: 'var(--text-primary)',
                border: '1px solid var(--border-strong)',
              }}
            >
              <option value="auto">智能（开显卡用显卡，否则极速晓晓）</option>
              <option value="edge">仅内置极速女声（免显卡 0.3秒）</option>
              <option value="gpu">强制本地 4060 显卡模型</option>
            </select>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
          <div className="flex items-center gap-1.5 text-xs">
            {probe?.result ? (
              <span
                className="font-medium"
                style={{
                  color: probe.result.ok ? '#1f7a4c' : '#b43c2f',
                }}
              >
                {probe.result.ok ? '🟢 ' : '🔴 '}
                {probe.result.message}
                {probe.result.engineLabel ? ` (${probe.result.engineLabel})` : ''}
              </span>
            ) : (
              <span className="text-[11px]" style={{color: 'var(--text-muted)'}}>
                {hasUrl ? '可点右侧测试延迟' : '电脑双击启动后扫码即可自动填入'}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            {hasUrl && (
              <button
                type="button"
                onClick={() => updateBackendNode(slot, {endpointUrl: ''})}
                className="min-h-[34px] rounded-xl px-2.5 text-xs active:opacity-80"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  color: 'var(--text-muted)',
                  border: '1px solid var(--border-subtle)',
                }}
              >
                清空
              </button>
            )}
            <button
              type="button"
              disabled={!hasUrl || probe?.loading}
              onClick={() => void handleProbeNode(slot)}
              className="flex min-h-[34px] items-center gap-1.5 rounded-xl px-3 text-xs font-medium disabled:opacity-45 active:opacity-85"
              style={{
                backgroundColor: 'var(--accent)',
                color: 'var(--accent-fg)',
              }}
            >
              {probe?.loading ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Activity className="h-3.5 w-3.5" />
              )}
              <span>检测连接</span>
            </button>
          </div>
        </div>
      </div>
    );
  };

  return (
    <BottomSheet
      open={open}
      title="节点与阅读设置"
      subtitle="双电脑扫码即连 · 24h 云端永不断线"
      onClose={onClose}
    >
      <div className="space-y-5">
        {/* Top 3-Tab Switcher */}
        <div
          className="grid grid-cols-3 gap-1 rounded-2xl p-1"
          style={{
            backgroundColor: 'var(--bg-surface)',
            border: '1px solid var(--border-subtle)',
          }}
        >
          {(
            [
              {id: 'nodes', label: '节点与双电脑'},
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

        {/* TAB 1: Multi-Backend & Dual-PC Pool */}
        {activeTab === 'nodes' && (
          <div className="space-y-4">
            {/* Simple 3-step operational guide */}
            <div
              className="rounded-2xl p-3.5 text-xs leading-relaxed"
              style={{
                backgroundColor: 'var(--bg-highlight)',
                border: '1px solid var(--bg-highlight-ring)',
                color: 'var(--text-primary)',
              }}
            >
              <div className="mb-1 flex items-center justify-between font-semibold">
                <span>💡 极简操作指引（彻底告别长文断线）</span>
                <button
                  type="button"
                  onClick={() => void handleProbeAllConfigured()}
                  className="underline"
                  style={{color: 'var(--accent)'}}
                >
                  全部测速
                </button>
              </div>
              <ol className="list-inside list-decimal space-y-0.5 text-[11px]" style={{color: 'var(--text-secondary)'}}>
                <li>
                  <strong>双电脑免手输</strong>：在任意 Windows 电脑打开 <code>pc-backend</code> 文件夹，双击{' '}
                  <code>双击一键启动后端.bat</code>，手机相机扫屏幕二维码即自动绑定！
                </li>
                <li>
                  <strong>24h 关机照样读</strong>：填入免费 Cloudflare Worker 云端地址，两台电脑全关也能全天秒读。
                </li>
                <li>
                  <strong>无感自动接力</strong>：保持下方「智能接力」开启，电脑 1 关机 3 秒内自动切电脑 2 或云端，听书不中断。
                </li>
              </ol>
            </div>

            {/* Route Priority Selector & Auto-Failover Switch */}
            <section
              className="space-y-3 rounded-2xl p-4"
              style={{
                backgroundColor: 'var(--bg-surface)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold">首选朗读通道</span>
                <span className="text-[11px]" style={{color: 'var(--text-muted)'}}>
                  音色弹窗也可一键切
                </span>
              </div>

              <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                {routeChoices.map((item) => {
                  const selected = settings.activeRoute === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        resetRouteCooldowns();
                        onUpdate({activeRoute: item.id});
                      }}
                      className="flex flex-col items-start rounded-xl px-3 py-2 text-left active:scale-[0.99]"
                      style={{
                        backgroundColor: selected ? 'var(--accent)' : 'var(--bg-elevated)',
                        color: selected ? 'var(--accent-fg)' : 'var(--text-primary)',
                        border: selected
                          ? '1px solid var(--accent)'
                          : '1px solid var(--border-subtle)',
                      }}
                    >
                      <div className="flex items-center gap-1 text-xs font-semibold">
                        {item.id === 'auto' && <Zap className="h-3.5 w-3.5" />}
                        <span>{item.label}</span>
                      </div>
                      <span
                        className="mt-0.5 text-[10px] leading-tight"
                        style={{
                          color: selected ? 'var(--accent-fg)' : 'var(--text-muted)',
                          opacity: selected ? 0.9 : 1,
                        }}
                      >
                        {item.desc}
                      </span>
                    </button>
                  );
                })}
              </div>

              <label className="flex cursor-pointer items-center justify-between gap-3 pt-1">
                <div>
                  <div className="text-xs font-semibold">断线自动无感接力</div>
                  <div className="text-[11px]" style={{color: 'var(--text-muted)'}}>
                    当前电脑关机或超时，3 秒内自动切另一台电脑或 24h 云端继续读
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={settings.autoFailover}
                  onChange={(e) => onUpdate({autoFailover: e.target.checked})}
                  className="h-5 w-5 accent-[var(--accent)]"
                />
              </label>
            </section>

            {/* 3 Node Slot Cards: PC 1, PC 2, 24h Cloud */}
            {renderNodeCard(
              'pc1',
              '主力电脑',
              'https://xxxx.trycloudflare.com（扫码自动填入）',
              '推荐绑定你的 4060 主力电脑：免装模型即有 0.3 秒神经网络女声；若本机开了 GPT-SoVITS(9880) 会自动桥接显卡音色。',
              <Monitor className="h-4 w-4" />,
            )}

            {renderNodeCard(
              'pc2',
              '备用电脑',
              'https://yyyy.trycloudflare.com（扫码自动填入）',
              '绑定第二台 Windows 电脑。主力机没开或切走时，一键或自动接力到这台电脑。',
              <Monitor className="h-4 w-4" />,
            )}

            {renderNodeCard(
              'cloud',
              '24h 在线',
              'https://qingyun-tts.你的名字.workers.dev',
              '零密钥 24 小时免费云端（每天 10 万次免费额度，无 3 次/分钟限制），两台电脑都不开也能随时畅听 5 万字长文。',
              <Cloud className="h-4 w-4" />,
            )}

            {/* Optional Local-Only Gemini Direct Backup */}
            <div
              className="rounded-2xl p-4"
              style={{
                backgroundColor: 'var(--bg-surface)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              <button
                type="button"
                onClick={() => setShowGeminiSection((v) => !v)}
                className="flex w-full items-center justify-between text-left"
              >
                <div className="flex items-center gap-2">
                  <KeyRound className="h-4 w-4" style={{color: 'var(--accent)'}} />
                  <div>
                    <div className="text-xs font-semibold">
                      可选备用：浏览器本地 Gemini API Key
                    </div>
                    <div className="text-[11px]" style={{color: 'var(--text-muted)'}}>
                      仅保存在手机本地浏览器，绝不上传服务器（注：免费层限 3 次/分钟）
                    </div>
                  </div>
                </div>
                {showGeminiSection ? (
                  <ChevronUp className="h-4 w-4" style={{color: 'var(--text-muted)'}} />
                ) : (
                  <ChevronDown className="h-4 w-4" style={{color: 'var(--text-muted)'}} />
                )}
              </button>

              {showGeminiSection && (
                <div className="mt-3.5 space-y-3 border-t pt-3" style={{borderColor: 'var(--border-subtle)'}}>
                  <div
                    className="flex items-start gap-2 rounded-xl p-2.5 text-[11px]"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      color: 'var(--text-secondary)',
                    }}
                  >
                    <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" style={{color: 'var(--accent)'}} />
                    <span>
                      隐私保护：此处填写的 Key 仅存于你当前 Safari 的 <code>localStorage</code>，不会进入任何代码库或云端节点。读长篇小说建议优先用上方电脑或 24h 云端节点以避免 Google 429 限流。
                    </span>
                  </div>

                  <div className="relative">
                    <input
                      type={showApiKeyPlain ? 'text' : 'password'}
                      autoCapitalize="off"
                      autoCorrect="off"
                      spellCheck={false}
                      placeholder="粘贴 AIza... 开头的 Gemini API Key（可留空）"
                      value={settings.geminiDirect.apiKey}
                      onChange={(e) => {
                        resetGeminiModelResolutionCache();
                        resetRouteCooldowns('gemini');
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
                      {showApiKeyPlain ? (
                        <EyeOff className="h-4 w-4" />
                      ) : (
                        <Eye className="h-4 w-4" />
                      )}
                    </button>
                  </div>

                  <div className="space-y-1">
                    <label className="text-[11px] font-medium" style={{color: 'var(--text-secondary)'}}>
                      Gemini TTS 模型
                    </label>
                    <select
                      value={settings.geminiDirect.model}
                      onChange={(e) => {
                        resetGeminiModelResolutionCache();
                        onUpdate({
                          geminiDirect: {
                            ...settings.geminiDirect,
                            model: e.target.value as ReaderSettings['geminiDirect']['model'],
                          },
                        });
                      }}
                      className="min-h-[38px] w-full rounded-xl px-3 text-xs outline-none"
                      style={{
                        backgroundColor: 'var(--bg-elevated)',
                        color: 'var(--text-primary)',
                        border: '1px solid var(--border-strong)',
                      }}
                    >
                      {GEMINI_TTS_MODELS.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.label} — {m.hint}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label className="text-[11px] font-medium" style={{color: 'var(--text-secondary)'}}>
                      朗读风格提示词（Style）
                    </label>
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
                      className="min-h-[38px] w-full rounded-xl px-3 text-xs outline-none"
                      style={{
                        backgroundColor: 'var(--bg-elevated)',
                        color: 'var(--text-primary)',
                        border: '1px solid var(--border-strong)',
                      }}
                    />
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB 2: Appearance & Reading Experience */}
        {activeTab === 'appearance' && (
          <div className="space-y-5">
            {/* Eye-care themes */}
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

            {/* Native System Fonts */}
            <section>
              <div className="mb-2 text-xs font-semibold" style={{color: 'var(--text-secondary)'}}>
                原生排版字体（零网络加载阻塞）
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

            {/* Font size & Line height */}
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

            {/* Reading switches */}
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
                    手指主动滑动翻阅时会自动礼让 4 秒不抢屏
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
                    自动识别（轻笑）[停顿 2秒] 等舞台提示，只读台词不读括号说明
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

            {/* Sleep timer */}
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

        {/* TAB 3: iOS Home Screen App & Cache Management */}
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
                <li>请确保在苹果自带 <strong>Safari 浏览器</strong> 打开下方独立网址（不要在微信或 AI Studio 预览框内添加）。</li>
                <li>点击 Safari 底部中间的 <strong>「分享」图标</strong>（方框向上箭头）。</li>
                <li>向上滑找到 <strong>「添加到主屏幕」</strong> ➔ 点右上角添加，即可获得无地址栏原生级听书体验。</li>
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
                    <span>已复制独立网址，快去 Safari 粘贴打开吧</span>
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
                    已缓存 {cacheStats.count} 段语音 · 约占 {formatBytes(cacheStats.bytes)}（自动上限 45MB）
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
                  <div className="font-semibold">强制获取最新版本</div>
                  <div className="mt-0.5 text-[11px]" style={{color: 'var(--text-muted)'}}>
                    若桌面图标缓存了旧版界面，点此立即刷新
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
