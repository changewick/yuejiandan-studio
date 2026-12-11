import React, {useEffect, useState} from 'react';
import {
  AlertTriangle,
  Check,
  Clock,
  Copy,
  Drama,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Minus,
  Palette,
  Plus,
  PlusSquare,
  RefreshCw,
  Server,
  Share,
  Smartphone,
  Sparkles,
  Trash2,
  Volume2,
  Wand2,
} from 'lucide-react';
import {
  DEFAULT_GEMINI_STYLE_PROMPT,
  EYE_CARE_THEMES,
  GEMINI_TTS_MODELS,
  READER_FONTS,
  STYLE_PRESET_CHIPS,
} from '../data/voices';
import {usePWAInstall} from '../hooks/usePWAInstall';
import type {
  EyeCareThemeId,
  GptSovitsLang,
  ReaderFontId,
  ReaderSettings,
} from '../types/reader';
import {clearAudioCache, getAudioCacheStats} from '../utils/audioCache';
import {BottomSheet} from './BottomSheet';

export type SettingsTab = 'appearance' | 'engine' | 'app';

interface SettingsSheetProps {
  open: boolean;
  initialTab: SettingsTab;
  settings: ReaderSettings;
  sleepMinutesRemaining: number | null;
  previewingVoiceId: string | null;
  onUpdate: (patch: Partial<ReaderSettings>) => void;
  onPreviewVoice: (voiceId: string) => void;
  onSetSleepTimer: (minutes: number | null) => void;
  onClose: () => void;
}

const SLEEP_OPTIONS: Array<{label: string; value: number | null}> = [
  {label: '关闭', value: null},
  {label: '10 分钟', value: 10},
  {label: '20 分钟', value: 20},
  {label: '30 分钟', value: 30},
  {label: '60 分钟', value: 60},
];

const GPTSOVITS_LANG_OPTIONS: Array<{value: GptSovitsLang; label: string}> = [
  {value: 'zh', label: '中文 (zh)'},
  {value: 'yue', label: '粤语 (yue)'},
  {value: 'en', label: '英文 (en)'},
  {value: 'auto', label: '自动 (auto)'},
];

export const SettingsSheet: React.FC<SettingsSheetProps> = ({
  open,
  initialTab,
  settings,
  sleepMinutesRemaining,
  previewingVoiceId,
  onUpdate,
  onPreviewVoice,
  onSetSleepTimer,
  onClose,
}) => {
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab);
  const [showApiKey, setShowApiKey] = useState(false);
  const [cacheStats, setCacheStats] = useState<{count: number; bytes: number}>({
    count: 0,
    bytes: 0,
  });
  const [clearingCache, setClearingCache] = useState(false);
  const [refreshingApp, setRefreshingApp] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [shareHint, setShareHint] = useState<string | null>(null);

  const {isInstallable, isInstalled, isIOS, install} = usePWAInstall();

  useEffect(() => {
    if (open) {
      setActiveTab(initialTab);
      setShareHint(null);
    }
  }, [open, initialTab]);

  useEffect(() => {
    if (!open || activeTab !== 'app') return;
    void getAudioCacheStats().then(setCacheStats);
  }, [open, activeTab]);

  const activeTheme =
    EYE_CARE_THEMES.find((t) => t.id === settings.theme) ?? EYE_CARE_THEMES[0];
  const isGeminiMode = settings.ttsMode === 'gemini';
  const hasGeminiKey = settings.geminiDirect.apiKey.trim().length > 0;
  const hasGptSovitsUrl = settings.customLocalTts.endpointUrl.trim().length > 0;

  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const isInAppWebView =
    /MicroMessenger|QQ\/|Weibo|DingTalk|BytedanceWebview|Aweme|Douyin|AlipayClient|FBAN|FBAV/i.test(
      ua,
    );
  const appUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}${window.location.pathname}`
      : 'https://changewick.github.io/yuejiandan-studio/';

  const stepFontSize = (delta: number) => {
    const next = Math.min(28, Math.max(16, settings.fontSize + delta));
    onUpdate({fontSize: next});
  };

  const stepLineHeight = (delta: number) => {
    const next = Math.min(
      2.2,
      Math.max(1.6, Number((settings.lineHeight + delta).toFixed(1))),
    );
    onUpdate({lineHeight: next});
  };

  const handleClearCache = async () => {
    setClearingCache(true);
    await clearAudioCache();
    setCacheStats({count: 0, bytes: 0});
    setClearingCache(false);
  };

  const handleForceRefreshApp = async () => {
    setRefreshingApp(true);
    try {
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.unregister()));
      }
      if ('caches' in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
    } catch {
      // ignore
    } finally {
      window.location.reload();
    }
  };

  const handleCopyUrl = async () => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(appUrl);
      } else {
        const input = document.createElement('input');
        input.value = appUrl;
        document.body.appendChild(input);
        input.select();
        document.execCommand('copy');
        input.remove();
      }
      setCopiedUrl(true);
      setTimeout(() => setCopiedUrl(false), 2200);
    } catch {
      setShareHint(`请手动长按复制网址：${appUrl}`);
    }
  };

  const handleTriggerSystemShare = async () => {
    setShareHint(null);
    if (isInstallable) {
      const ok = await install();
      if (ok) return;
    }
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: '清韵听书',
          text: '清韵听书 — 添加到主屏幕作为独立听书 App',
          url: appUrl,
        });
        setShareHint('如果系统分享弹窗里没有「添加到主屏幕」，请点 Safari 浏览器最底部工具栏的分享箭头。');
      } catch (err) {
        if ((err as {name?: string})?.name !== 'AbortError') {
          setShareHint('请直接点击苹果 Safari 最底部工具栏的「分享（方框向上箭头）」图标添加。');
        }
      }
    } else {
      setShareHint('当前浏览器不支持网页调起系统分享，请点击下方一键复制网址，用系统 Safari 打开。');
    }
  };

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title="设置中心"
      subtitle="护眼外观 · 引擎与 Key · 添加到桌面 App"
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
              {id: 'appearance', label: '外观与阅读', icon: Palette},
              {id: 'engine', label: '引擎与 Key', icon: KeyRound},
              {id: 'app', label: '桌面与缓存', icon: Smartphone},
            ] as const
          ).map((tab) => {
            const active = activeTab === tab.id;
            const Icon = tab.icon;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className="flex min-h-[42px] items-center justify-center gap-1 rounded-xl px-1.5 text-xs font-semibold whitespace-nowrap"
                style={{
                  backgroundColor: active ? 'var(--accent)' : 'transparent',
                  color: active ? 'var(--accent-fg)' : 'var(--text-secondary)',
                }}
              >
                <Icon className="h-3.5 w-3.5 shrink-0" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        {/* ================================================================
            TAB 1: Appearance, Typography, Screenplay Mode & Sleep Timer
           ================================================================ */}
        {activeTab === 'appearance' && (
          <div className="space-y-5">
            {/* Eye-care color themes */}
            <section>
              <div className="mb-2.5 flex items-baseline justify-between gap-2">
                <h3 className="text-sm font-semibold">护眼配色</h3>
                <span className="text-xs" style={{color: 'var(--text-muted)'}}>
                  {activeTheme.hint}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                {EYE_CARE_THEMES.map((theme) => {
                  const selected = settings.theme === theme.id;
                  return (
                    <button
                      key={theme.id}
                      type="button"
                      onClick={() => onUpdate({theme: theme.id as EyeCareThemeId})}
                      className="flex min-h-[62px] flex-col items-start justify-between rounded-xl p-3 text-left active:scale-[0.98]"
                      style={{
                        backgroundColor: theme.swatchBg,
                        color: theme.swatchText,
                        border: selected
                          ? '2px solid var(--accent)'
                          : `1px solid ${theme.swatchBorder}`,
                      }}
                    >
                      <div className="flex w-full items-center justify-between">
                        <span className="text-sm font-medium">{theme.name}</span>
                        {selected && (
                          <Check
                            className="h-4 w-4 shrink-0"
                            style={{color: theme.isDark ? '#C78A68' : '#8C4A32'}}
                          />
                        )}
                      </div>
                      <span className="text-[11px] opacity-75">静读护眼</span>
                    </button>
                  );
                })}
              </div>
            </section>

            {/* Font family switcher */}
            <section>
              <div className="mb-2.5 flex items-baseline justify-between gap-2">
                <h3 className="text-sm font-semibold">中文字体（系统原生秒开）</h3>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                {READER_FONTS.map((font) => {
                  const selected = settings.font === font.id;
                  return (
                    <button
                      key={font.id}
                      type="button"
                      onClick={() => onUpdate({font: font.id as ReaderFontId})}
                      className="flex min-h-[68px] flex-col justify-between rounded-xl px-3.5 py-2.5 text-left active:scale-[0.99]"
                      style={{
                        backgroundColor: selected ? 'var(--accent-soft)' : 'var(--bg-surface)',
                        border: selected
                          ? '1.5px solid var(--accent)'
                          : '1px solid var(--border-subtle)',
                      }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-medium" style={{color: 'var(--text-secondary)'}}>
                          {font.name}
                        </span>
                        {selected && (
                          <Check className="h-3.5 w-3.5 shrink-0" style={{color: 'var(--accent)'}} />
                        )}
                      </div>
                      <div
                        className="mt-1 text-lg font-medium tracking-wide"
                        style={{fontFamily: font.family, color: 'var(--text-primary)'}}
                      >
                        {font.preview}
                      </div>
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
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-sm font-medium">字号大小</span>
                  <span className="tabular-nums text-xs font-medium" style={{color: 'var(--text-secondary)'}}>
                    {settings.fontSize} px
                  </span>
                </div>
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => stepFontSize(-1)}
                    disabled={settings.fontSize <= 16}
                    aria-label="减小字号"
                    className="flex min-h-[42px] min-w-[42px] items-center justify-center rounded-xl disabled:opacity-40"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      border: '1px solid var(--border-subtle)',
                    }}
                  >
                    <Minus className="h-4 w-4" />
                  </button>
                  <input
                    type="range"
                    min={16}
                    max={28}
                    step={1}
                    value={settings.fontSize}
                    onChange={(e) => onUpdate({fontSize: Number(e.target.value)})}
                    aria-label="字号滑块"
                    className="reader-slider flex-1"
                  />
                  <button
                    type="button"
                    onClick={() => stepFontSize(1)}
                    disabled={settings.fontSize >= 28}
                    aria-label="增大字号"
                    className="flex min-h-[42px] min-w-[42px] items-center justify-center rounded-xl disabled:opacity-40"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      border: '1px solid var(--border-subtle)',
                    }}
                  >
                    <Plus className="h-4 w-4" />
                  </button>
                </div>
              </div>

              <div className="h-px w-full" style={{backgroundColor: 'var(--border-subtle)'}} />

              <div>
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-sm font-medium">行距留白</span>
                  <span className="tabular-nums text-xs font-medium" style={{color: 'var(--text-secondary)'}}>
                    {settings.lineHeight.toFixed(1)} 倍
                  </span>
                </div>
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => stepLineHeight(-0.1)}
                    disabled={settings.lineHeight <= 1.6}
                    aria-label="减小行距"
                    className="flex min-h-[42px] min-w-[42px] items-center justify-center rounded-xl disabled:opacity-40"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      border: '1px solid var(--border-subtle)',
                    }}
                  >
                    <Minus className="h-4 w-4" />
                  </button>
                  <input
                    type="range"
                    min={1.6}
                    max={2.2}
                    step={0.1}
                    value={settings.lineHeight}
                    onChange={(e) => onUpdate({lineHeight: Number(e.target.value)})}
                    aria-label="行距滑块"
                    className="reader-slider flex-1"
                  />
                  <button
                    type="button"
                    onClick={() => stepLineHeight(0.1)}
                    disabled={settings.lineHeight >= 2.2}
                    aria-label="增大行距"
                    className="flex min-h-[42px] min-w-[42px] items-center justify-center rounded-xl disabled:opacity-40"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      border: '1px solid var(--border-subtle)',
                    }}
                  >
                    <Plus className="h-4 w-4" />
                  </button>
                </div>
              </div>
            </section>

            {/* Screenplay Mode & Auto-scroll */}
            <section className="space-y-2.5">
              <div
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
                    <p className="text-sm font-semibold">剧本情绪演绎模式</p>
                  </div>
                  <p className="mt-0.5 text-xs" style={{color: 'var(--text-secondary)'}}>
                    自动把（轻叹）（低声）（停顿）转化为真实语气与停顿，不念括号文字
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.scriptMode}
                  aria-label="切换剧本模式"
                  onClick={() => onUpdate({scriptMode: !settings.scriptMode})}
                  className="relative flex h-7 w-12 shrink-0 items-center rounded-full p-0.5"
                  style={{
                    backgroundColor: settings.scriptMode ? 'var(--accent)' : 'var(--border-strong)',
                  }}
                >
                  <span
                    className="block h-6 w-6 rounded-full bg-white shadow-sm transition-transform duration-150"
                    style={{
                      transform: settings.scriptMode ? 'translateX(20px)' : 'translateX(0px)',
                    }}
                  />
                </button>
              </div>

              <div
                className="flex items-center justify-between gap-4 rounded-2xl px-4 py-3.5"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  border: '1px solid var(--border-subtle)',
                }}
              >
                <div>
                  <p className="text-sm font-medium">朗读时自动滚动居中</p>
                  <p className="mt-0.5 text-xs" style={{color: 'var(--text-muted)'}}>
                    随女声朗读进度自动跟随当前段落
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.autoScroll}
                  onClick={() => onUpdate({autoScroll: !settings.autoScroll})}
                  className="relative flex h-7 w-12 shrink-0 items-center rounded-full p-0.5"
                  style={{
                    backgroundColor: settings.autoScroll ? 'var(--accent)' : 'var(--border-strong)',
                  }}
                >
                  <span
                    className="block h-6 w-6 rounded-full bg-white shadow-sm transition-transform duration-150"
                    style={{
                      transform: settings.autoScroll ? 'translateX(20px)' : 'translateX(0px)',
                    }}
                  />
                </button>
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
                      className="min-h-[42px] rounded-xl px-1 text-xs font-medium whitespace-nowrap"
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
          </div>
        )}

        {/* ================================================================
            TAB 2: Engine & API Key (Gemini Direct vs GPT-SoVITS)
           ================================================================ */}
        {activeTab === 'engine' && (
          <div className="space-y-5">
            {/* Two-Mode Pure-Frontend Engine Switcher */}
            <div
              className="grid grid-cols-2 gap-1.5 rounded-2xl p-1"
              style={{
                backgroundColor: 'var(--bg-surface)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              <button
                type="button"
                onClick={() => onUpdate({ttsMode: 'gemini'})}
                className="flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl px-2 text-xs font-semibold whitespace-nowrap"
                style={{
                  backgroundColor: isGeminiMode ? 'var(--accent)' : 'transparent',
                  color: isGeminiMode ? 'var(--accent-fg)' : 'var(--text-secondary)',
                }}
              >
                <Sparkles className="h-3.5 w-3.5 shrink-0" />
                <span>Gemini 免费直连</span>
              </button>

              <button
                type="button"
                onClick={() => onUpdate({ttsMode: 'gptsovits'})}
                className="flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl px-2 text-xs font-semibold whitespace-nowrap"
                style={{
                  backgroundColor: !isGeminiMode ? 'var(--accent)' : 'transparent',
                  color: !isGeminiMode ? 'var(--accent-fg)' : 'var(--text-secondary)',
                }}
              >
                <Server className="h-3.5 w-3.5 shrink-0" />
                <span>本地 GPT-SoVITS</span>
              </button>
            </div>

            {isGeminiMode ? (
              <>
                {/* API Key & Model Config Card */}
                <section
                  className="space-y-3.5 rounded-2xl p-4"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    border: hasGeminiKey
                      ? '1px solid var(--border-subtle)'
                      : '1.5px solid var(--accent)',
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <KeyRound className="h-4 w-4 shrink-0" style={{color: 'var(--accent)'}} />
                      <h3 className="text-sm font-semibold">Gemini API Key（仅存本机）</h3>
                    </div>
                    <a
                      href="https://aistudio.google.com/apikey"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center gap-1 text-xs font-medium whitespace-nowrap"
                      style={{color: 'var(--accent)'}}
                    >
                      <span>免费获取</span>
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  </div>

                  <div className="relative">
                    <input
                      id="gemini-api-key"
                      type={showApiKey ? 'text' : 'password'}
                      autoComplete="off"
                      spellCheck={false}
                      value={settings.geminiDirect.apiKey}
                      onChange={(e) =>
                        onUpdate({
                          geminiDirect: {
                            ...settings.geminiDirect,
                            apiKey: e.target.value,
                          },
                        })
                      }
                      placeholder="粘贴 AIza... 密钥（保存在浏览器 localStorage，不上传第三方）"
                      className="w-full rounded-xl py-2.5 pr-11 pl-3 text-xs outline-none sm:text-sm"
                      style={{
                        backgroundColor: 'var(--bg-elevated)',
                        border: '1px solid var(--border-strong)',
                        color: 'var(--text-primary)',
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => setShowApiKey((v) => !v)}
                      aria-label={showApiKey ? '隐藏 API Key' : '显示 API Key'}
                      className="absolute top-1/2 right-1.5 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg"
                      style={{color: 'var(--text-muted)'}}
                    >
                      {showApiKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>

                  {/* Model Selector */}
                  <div>
                    <span
                      className="mb-1.5 block text-xs font-medium"
                      style={{color: 'var(--text-secondary)'}}
                    >
                      TTS 语音模型（默认 3.8 Lite 速度最快）
                    </span>
                    <div className="space-y-2">
                      {GEMINI_TTS_MODELS.map((m) => {
                        const active = settings.geminiDirect.model === m.id;
                        return (
                          <button
                            key={m.id}
                            type="button"
                            onClick={() =>
                              onUpdate({
                                geminiDirect: {...settings.geminiDirect, model: m.id},
                              })
                            }
                            className="flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2.5 text-left"
                            style={{
                              backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-elevated)',
                              border: active
                                ? '1.5px solid var(--accent)'
                                : '1px solid var(--border-subtle)',
                            }}
                          >
                            <div className="min-w-0">
                              <div className="truncate text-xs font-semibold">{m.label}</div>
                              <div className="mt-0.5 text-[11px]" style={{color: 'var(--text-muted)'}}>
                                {m.hint}
                              </div>
                            </div>
                            {active && (
                              <Check className="h-4 w-4 shrink-0" style={{color: 'var(--accent)'}} />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </section>

                {/* Style Prompt Section */}
                <section
                  className="space-y-2.5 rounded-2xl p-4"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    border: '1px solid var(--border-subtle)',
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <Wand2 className="h-4 w-4 shrink-0" style={{color: 'var(--accent)'}} />
                      <label htmlFor="gemini-style-prompt" className="text-sm font-semibold">
                        朗读风格提示词（style）
                      </label>
                    </div>
                    {settings.geminiDirect.stylePrompt !== DEFAULT_GEMINI_STYLE_PROMPT && (
                      <button
                        type="button"
                        onClick={() =>
                          onUpdate({
                            geminiDirect: {
                              ...settings.geminiDirect,
                              stylePrompt: DEFAULT_GEMINI_STYLE_PROMPT,
                            },
                          })
                        }
                        className="text-xs font-medium whitespace-nowrap"
                        style={{color: 'var(--accent)'}}
                      >
                        恢复默认
                      </button>
                    )}
                  </div>

                  <textarea
                    id="gemini-style-prompt"
                    rows={2}
                    value={settings.geminiDirect.stylePrompt}
                    onChange={(e) =>
                      onUpdate({
                        geminiDirect: {
                          ...settings.geminiDirect,
                          stylePrompt: e.target.value,
                        },
                      })
                    }
                    placeholder={DEFAULT_GEMINI_STYLE_PROMPT}
                    className="w-full rounded-xl px-3 py-2 text-xs leading-relaxed outline-none sm:text-sm"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      border: '1px solid var(--border-strong)',
                      color: 'var(--text-primary)',
                    }}
                  />

                  <div className="flex flex-wrap gap-1.5">
                    {STYLE_PRESET_CHIPS.map((preset) => {
                      const active = settings.geminiDirect.stylePrompt.trim() === preset.prompt;
                      return (
                        <button
                          key={preset.label}
                          type="button"
                          onClick={() =>
                            onUpdate({
                              geminiDirect: {
                                ...settings.geminiDirect,
                                stylePrompt: preset.prompt,
                              },
                            })
                          }
                          className="rounded-lg px-2.5 py-1.5 text-[11px] font-medium"
                          style={{
                            backgroundColor: active ? 'var(--accent)' : 'var(--bg-elevated)',
                            color: active ? 'var(--accent-fg)' : 'var(--text-secondary)',
                            border: active
                              ? '1px solid var(--accent)'
                              : '1px solid var(--border-subtle)',
                          }}
                        >
                          {preset.label}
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
                    <span>醇厚沉稳</span>
                    <span>默认</span>
                    <span>轻盈年轻</span>
                  </div>
                </section>
              </>
            ) : (
              /* Custom Local GPT-SoVITS Config */
              <section
                className="space-y-3.5 rounded-2xl p-4"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  border: hasGptSovitsUrl
                    ? '1px solid var(--border-subtle)'
                    : '1.5px solid var(--accent)',
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <Server className="h-4 w-4 shrink-0" style={{color: 'var(--accent)'}} />
                    <h3 className="text-sm font-semibold">自定义本地 GPT-SoVITS 接口</h3>
                  </div>
                  <button
                    type="button"
                    onClick={() => onPreviewVoice('gptsovits-preview')}
                    className="flex min-h-[36px] items-center gap-1.5 rounded-xl px-3 text-xs font-medium whitespace-nowrap"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      border: '1px solid var(--border-subtle)',
                      color: 'var(--accent)',
                    }}
                  >
                    {previewingVoiceId === 'gptsovits-preview' ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Volume2 className="h-3.5 w-3.5" />
                    )}
                    <span>{previewingVoiceId === 'gptsovits-preview' ? '测试中' : '试听连接'}</span>
                  </button>
                </div>

                <p className="text-xs leading-relaxed" style={{color: 'var(--text-muted)'}}>
                  兼容 GPT-SoVITS v2/v3 的 <code>/tts</code> 接口。手机从 HTTPS 访问家里 4060 电脑时，请用 Tailscale Serve 暴露 HTTPS 地址并允许 CORS 跨域。
                </p>

                <div>
                  <label
                    htmlFor="gptsovits-endpoint-url"
                    className="mb-1 block text-xs font-medium"
                    style={{color: 'var(--text-secondary)'}}
                  >
                    接口地址 (Endpoint URL)
                  </label>
                  <input
                    id="gptsovits-endpoint-url"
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
                    placeholder="例：https://your-4060.tailnet.ts.net/tts"
                    className="w-full rounded-xl px-3 py-2.5 text-xs outline-none sm:text-sm"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      border: '1px solid var(--border-strong)',
                      color: 'var(--text-primary)',
                    }}
                  />
                </div>

                <div>
                  <label
                    htmlFor="gptsovits-ref-audio"
                    className="mb-1 block text-xs font-medium"
                    style={{color: 'var(--text-secondary)'}}
                  >
                    参考音频路径 (ref_audio_path)
                  </label>
                  <input
                    id="gptsovits-ref-audio"
                    type="text"
                    value={settings.customLocalTts.refAudioPath}
                    onChange={(e) =>
                      onUpdate({
                        customLocalTts: {
                          ...settings.customLocalTts,
                          refAudioPath: e.target.value,
                        },
                      })
                    }
                    placeholder="例：D:/GPT-SoVITS/ref/jok_ref.wav"
                    className="w-full rounded-xl px-3 py-2.5 text-xs outline-none sm:text-sm"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      border: '1px solid var(--border-strong)',
                      color: 'var(--text-primary)',
                    }}
                  />
                </div>

                <div>
                  <label
                    htmlFor="gptsovits-prompt-text"
                    className="mb-1 block text-xs font-medium"
                    style={{color: 'var(--text-secondary)'}}
                  >
                    参考文本 (prompt_text)
                  </label>
                  <textarea
                    id="gptsovits-prompt-text"
                    rows={2}
                    value={settings.customLocalTts.promptText}
                    onChange={(e) =>
                      onUpdate({
                        customLocalTts: {
                          ...settings.customLocalTts,
                          promptText: e.target.value,
                        },
                      })
                    }
                    placeholder="填写与参考音频对应的那句话"
                    className="w-full rounded-xl px-3 py-2 text-xs leading-relaxed outline-none sm:text-sm"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      border: '1px solid var(--border-strong)',
                      color: 'var(--text-primary)',
                    }}
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor="gptsovits-prompt-lang"
                      className="mb-1 block text-xs font-medium"
                      style={{color: 'var(--text-secondary)'}}
                    >
                      参考语种 (prompt_lang)
                    </label>
                    <select
                      id="gptsovits-prompt-lang"
                      value={settings.customLocalTts.promptLang}
                      onChange={(e) =>
                        onUpdate({
                          customLocalTts: {
                            ...settings.customLocalTts,
                            promptLang: e.target.value as GptSovitsLang,
                          },
                        })
                      }
                      className="w-full rounded-xl px-3 py-2.5 text-xs outline-none sm:text-sm"
                      style={{
                        backgroundColor: 'var(--bg-elevated)',
                        border: '1px solid var(--border-strong)',
                        color: 'var(--text-primary)',
                      }}
                    >
                      {GPTSOVITS_LANG_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor="gptsovits-text-lang"
                      className="mb-1 block text-xs font-medium"
                      style={{color: 'var(--text-secondary)'}}
                    >
                      朗读语种 (text_lang)
                    </label>
                    <select
                      id="gptsovits-text-lang"
                      value={settings.customLocalTts.textLang}
                      onChange={(e) =>
                        onUpdate({
                          customLocalTts: {
                            ...settings.customLocalTts,
                            textLang: e.target.value as GptSovitsLang,
                          },
                        })
                      }
                      className="w-full rounded-xl px-3 py-2.5 text-xs outline-none sm:text-sm"
                      style={{
                        backgroundColor: 'var(--bg-elevated)',
                        border: '1px solid var(--border-strong)',
                        color: 'var(--text-primary)',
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
              </section>
            )}
          </div>
        )}

        {/* ================================================================
            TAB 3: iPhone Home Screen App Install & Cache/Version Control
           ================================================================ */}
        {activeTab === 'app' && (
          <div className="space-y-5">
            {/* iPhone Home Screen App Section */}
            <section
              className="space-y-3.5 rounded-2xl p-4"
              style={{
                backgroundColor: 'var(--bg-surface)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              <div className="flex items-center gap-2">
                <Smartphone className="h-4 w-4 shrink-0" style={{color: 'var(--accent)'}} />
                <h3 className="text-sm font-semibold">添加到 iPhone 主屏幕变成独立 App</h3>
              </div>

              {isInstalled ? (
                <div
                  className="flex items-center gap-2 rounded-xl px-3 py-2.5 text-xs font-medium"
                  style={{
                    backgroundColor: 'var(--accent-soft)',
                    color: 'var(--accent)',
                  }}
                >
                  <Check className="h-4 w-4 shrink-0" />
                  <span>当前已作为桌面独立全屏 App 运行。</span>
                </div>
              ) : isInAppWebView ? (
                <div
                  className="flex items-start gap-2 rounded-xl px-3 py-2.5 text-xs leading-relaxed"
                  style={{
                    backgroundColor: 'var(--accent-soft)',
                    border: '1px solid var(--bg-highlight-ring)',
                    color: 'var(--text-primary)',
                  }}
                >
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" style={{color: 'var(--accent)'}} />
                  <span>
                    检测到当前处于微信/内置网页中，系统会屏蔽「添加到主屏幕」。请点下方「一键复制网址」，切换到苹果自带 <strong>Safari</strong> 粘贴打开！
                  </span>
                </div>
              ) : null}

              {/* Action buttons */}
              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => void handleCopyUrl()}
                  className="flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl px-3 text-xs font-semibold"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    border: '1px solid var(--border-strong)',
                    color: 'var(--accent)',
                  }}
                >
                  {copiedUrl ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                  <span>{copiedUrl ? '已复制网址' : '一键复制本页网址'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => void handleTriggerSystemShare()}
                  className="flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl px-3 text-xs font-semibold"
                  style={{
                    backgroundColor: 'var(--accent)',
                    color: 'var(--accent-fg)',
                  }}
                >
                  <Share className="h-4 w-4" />
                  <span>{isInstallable ? '立即安装到桌面' : '调起系统分享'}</span>
                </button>
              </div>

              {shareHint && (
                <p
                  className="rounded-xl px-3 py-2 text-xs leading-relaxed"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    color: 'var(--text-secondary)',
                  }}
                >
                  {shareHint}
                </p>
              )}

              {/* Clear iOS Safari Anti-Pitfall Steps */}
              <div className="space-y-2.5 pt-1 text-xs leading-relaxed" style={{color: 'var(--text-secondary)'}}>
                <div className="flex items-start gap-2.5">
                  <span
                    className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-bold"
                    style={{backgroundColor: 'var(--accent)', color: 'var(--accent-fg)'}}
                  >
                    1
                  </span>
                  <p>
                    确认处于苹果系统自带的 <strong>Safari</strong> 正常窗口（非微信/非无痕隐私浏览；如果屏幕右下角显示指南针图标，先点它跳到真正的 Safari）。
                  </p>
                </div>

                <div className="flex items-start gap-2.5">
                  <span
                    className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-bold"
                    style={{backgroundColor: 'var(--accent)', color: 'var(--accent-fg)'}}
                  >
                    2
                  </span>
                  <p>
                    点 Safari 屏幕正下方工具栏的 <strong>「分享」图标（方框向上箭头）</strong>（iOS 26 请先点右下角 <code>⋯</code> 再点分享）。
                  </p>
                </div>

                <div className="flex items-start gap-2.5">
                  <span
                    className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-bold"
                    style={{backgroundColor: 'var(--accent)', color: 'var(--accent-fg)'}}
                  >
                    3
                  </span>
                  <p>
                    在弹出菜单中往下滑，点 <PlusSquare className="inline h-3.5 w-3.5 align-text-bottom" /> <strong>「添加到主屏幕」</strong>；若有开关请保持打开 <strong>「作为网页应用打开」</strong>，点右上角「添加」即可。
                  </p>
                </div>

                {isIOS && (
                  <p className="text-[11px]" style={{color: 'var(--text-muted)'}}>
                    提示：添加到桌面后的独立 App 数据与 Safari 网页标签隔离，如之前在 Safari 里填过 Key，进入桌面图标后需重新粘贴一次 Key。
                  </p>
                )}
              </div>
            </section>

            {/* Offline Cache & Force Update App Version */}
            <section
              className="space-y-3 rounded-2xl p-4"
              style={{
                backgroundColor: 'var(--bg-surface)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="text-xs" style={{color: 'var(--text-secondary)'}}>
                  已缓存 <strong className="tabular-nums">{cacheStats.count}</strong> 段离线音频
                  {cacheStats.bytes > 0 && (
                    <span className="tabular-nums">
                      （{(cacheStats.bytes / (1024 * 1024)).toFixed(1)} MB）
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  disabled={cacheStats.count === 0 || clearingCache}
                  onClick={() => void handleClearCache()}
                  className="flex min-h-[36px] items-center gap-1 rounded-lg px-2.5 text-xs font-medium whitespace-nowrap disabled:opacity-40"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    border: '1px solid var(--border-subtle)',
                    color: 'var(--text-secondary)',
                  }}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>清空音频缓存</span>
                </button>
              </div>

              <button
                type="button"
                disabled={refreshingApp}
                onClick={() => void handleForceRefreshApp()}
                className="flex min-h-[42px] w-full items-center justify-center gap-1.5 rounded-xl text-xs font-medium"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  border: '1px solid var(--border-strong)',
                  color: 'var(--text-primary)',
                }}
              >
                {refreshingApp ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5" />
                )}
                <span>刷新最新网页版本（清理旧版离线缓存，不删书架与 Key）</span>
              </button>
            </section>
          </div>
        )}
      </div>
    </BottomSheet>
  );
};
