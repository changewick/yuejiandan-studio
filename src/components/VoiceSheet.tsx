import React, {useEffect, useMemo, useState} from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Drama,
  ExternalLink,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  Loader2,
  RefreshCw,
  Search,
  Server,
  Sparkles,
  Star,
  Trash2,
  Volume2,
  Wand2,
} from 'lucide-react';
import {
  DEFAULT_GEMINI_STYLE_PROMPT,
  GEMINI_PREBUILT_VOICES,
  GEMINI_TTS_MODELS,
  STYLE_PRESET_CHIPS,
} from '../data/voices';
import type {
  ExtendedVoiceItem,
  GptSovitsLang,
  ReaderSettings,
} from '../types/reader';
import {clearAudioCache, getAudioCacheStats} from '../utils/audioCache';
import {loadExtendedVoices, saveExtendedVoices} from '../utils/storage';
import {fetchGeminiVoiceLibrary, isChineseMandarinVoice} from '../utils/ttsClient';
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

type VoiceLibraryTab = 'builtin' | 'extended' | 'favorites';
type ExtendedLangFilter = 'zh' | 'all';

const SPEED_OPTIONS = [0.75, 0.9, 1.0, 1.15, 1.25, 1.5];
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
  const [showApiKey, setShowApiKey] = useState(false);
  const [voiceTab, setVoiceTab] = useState<VoiceLibraryTab>('builtin');
  const [showAllBuiltin, setShowAllBuiltin] = useState(false);
  const [extendedVoices, setExtendedVoices] = useState<ExtendedVoiceItem[]>(() =>
    loadExtendedVoices(),
  );
  const [extendedLangFilter, setExtendedLangFilter] = useState<ExtendedLangFilter>('zh');
  const [voiceSearch, setVoiceSearch] = useState('');
  const [visibleExtendedCount, setVisibleExtendedCount] = useState(40);
  const [loadingVoices, setLoadingVoices] = useState(false);
  const [libraryError, setLibraryError] = useState<string | null>(null);
  const [cacheStats, setCacheStats] = useState<{count: number; bytes: number}>({count: 0, bytes: 0});
  const [clearingCache, setClearingCache] = useState(false);

  useEffect(() => {
    if (!open) return;
    getAudioCacheStats().then(setCacheStats);
  }, [open]);

  const isGeminiMode = settings.ttsMode === 'gemini';
  const hasGeminiKey = settings.geminiDirect.apiKey.trim().length > 0;
  const hasGptSovitsUrl = settings.customLocalTts.endpointUrl.trim().length > 0;
  const favoriteSet = useMemo(
    () => new Set(settings.geminiDirect.favoriteVoices),
    [settings.geminiDirect.favoriteVoices],
  );

  const featuredBuiltinVoices = useMemo(
    () => GEMINI_PREBUILT_VOICES.filter((v) => v.featured),
    [],
  );
  const extraBuiltinVoices = useMemo(
    () => GEMINI_PREBUILT_VOICES.filter((v) => !v.featured),
    [],
  );
  const displayedBuiltinVoices = showAllBuiltin ? GEMINI_PREBUILT_VOICES : featuredBuiltinVoices;

  const chineseExtendedCount = useMemo(
    () => extendedVoices.filter((v) => isChineseMandarinVoice(v)).length,
    [extendedVoices],
  );

  const filteredExtendedVoices = useMemo(() => {
    const query = voiceSearch.trim().toLowerCase();
    return extendedVoices.filter((v) => {
      if (extendedLangFilter === 'zh' && !isChineseMandarinVoice(v)) {
        return false;
      }
      if (!query) return true;
      const haystack = `${v.displayName} ${v.id} ${v.languageCode} ${v.accent} ${v.persona} ${v.pitch} ${v.description}`.toLowerCase();
      return haystack.includes(query);
    });
  }, [extendedVoices, extendedLangFilter, voiceSearch]);

  const favoriteVoiceItems = useMemo(() => {
    const items: Array<{
      id: string;
      displayName: string;
      badge: string;
      description: string;
    }> = [];
    const seen = new Set<string>();

    for (const bv of GEMINI_PREBUILT_VOICES) {
      if (favoriteSet.has(bv.id)) {
        seen.add(bv.id);
        items.push({
          id: bv.id,
          displayName: bv.label,
          badge: `${bv.tag} · ${bv.ageFeel}`,
          description: bv.hint,
        });
      }
    }

    for (const ev of extendedVoices) {
      if (favoriteSet.has(ev.id) && !seen.has(ev.id)) {
        seen.add(ev.id);
        const metaParts = [ev.languageCode || '多语种', ev.persona, ev.pitch].filter(Boolean);
        items.push({
          id: ev.id,
          displayName: ev.displayName,
          badge: metaParts.join(' · ') || '官方扩展语音库',
          description: ev.description || ev.accent || '来自 Gemini Extended Voice Library',
        });
      }
    }

    // Also preserve any custom favorited ID that isn't in current lists
    for (const favId of settings.geminiDirect.favoriteVoices) {
      if (!seen.has(favId)) {
        items.push({
          id: favId,
          displayName: favId,
          badge: '已收藏音色',
          description: '点击即可选中并试听',
        });
      }
    }

    return items;
  }, [extendedVoices, favoriteSet, settings.geminiDirect.favoriteVoices]);

  const selectGeminiVoice = (voiceId: string, displayName: string) => {
    onUpdate({
      geminiDirect: {
        ...settings.geminiDirect,
        prebuiltVoice: voiceId,
        voiceDisplayName: displayName,
      },
    });
  };

  const toggleFavoriteVoice = (voiceId: string) => {
    const exists = favoriteSet.has(voiceId);
    const next = exists
      ? settings.geminiDirect.favoriteVoices.filter((id) => id !== voiceId)
      : [...settings.geminiDirect.favoriteVoices, voiceId];
    onUpdate({
      geminiDirect: {
        ...settings.geminiDirect,
        favoriteVoices: next,
      },
    });
  };

  const handleLoadExtendedLibrary = async () => {
    setLibraryError(null);
    setLoadingVoices(true);
    try {
      const voices = await fetchGeminiVoiceLibrary(settings.geminiDirect.apiKey);
      setExtendedVoices(voices);
      saveExtendedVoices(voices);
      setVoiceTab('extended');
      setVisibleExtendedCount(40);
      // If catalog contains Chinese-tagged voices, default to Chinese filter; otherwise show all female voices
      const hasChinese = voices.some((v) => isChineseMandarinVoice(v));
      setExtendedLangFilter(hasChinese ? 'zh' : 'all');
    } catch (err) {
      setLibraryError(err instanceof Error ? err.message : '加载官方语音库失败');
    } finally {
      setLoadingVoices(false);
    }
  };

  const handleClearCache = async () => {
    setClearingCache(true);
    await clearAudioCache();
    setCacheStats({count: 0, bytes: 0});
    setClearingCache(false);
  };

  const activeDisplayName =
    settings.geminiDirect.voiceDisplayName || settings.geminiDirect.prebuiltVoice;

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title="语音设置与朗读引擎"
      subtitle={
        isGeminiMode
          ? `纯前端直连 · ${settings.geminiDirect.model} (${activeDisplayName})`
          : '纯前端直连 · 自定义本地 GPT-SoVITS (/tts)'
      }
    >
      <div className="space-y-6">
        {/* Two-Mode Pure-Frontend Engine Switcher */}
        <section>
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
              className="flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl px-2 text-xs font-semibold whitespace-nowrap transition-all"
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
              className="flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl px-2 text-xs font-semibold whitespace-nowrap transition-all"
              style={{
                backgroundColor: !isGeminiMode ? 'var(--accent)' : 'transparent',
                color: !isGeminiMode ? 'var(--accent-fg)' : 'var(--text-secondary)',
              }}
            >
              <Server className="h-3.5 w-3.5 shrink-0" />
              <span>本地 GPT-SoVITS</span>
            </button>
          </div>
        </section>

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
              自动识别括号里的动作与情绪（如（轻叹）、（低声）、（停顿）），转化为语气与停顿，不把括号字面念出。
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

        {/* ================================================================
            MODE 1: Gemini Free Direct (Browser -> Google REST API)
           ================================================================ */}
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
                  <h3 className="text-sm font-semibold">Gemini API Key（仅存本地浏览器）</h3>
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
                  placeholder="粘贴你的 AIza... 密钥（保存在 localStorage，不经过任何第三方服务器）"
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
                  TTS 语音模型
                </span>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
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
                        className="rounded-xl px-3 py-2.5 text-left transition-colors"
                        style={{
                          backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-elevated)',
                          border: active
                            ? '1.5px solid var(--accent)'
                            : '1px solid var(--border-subtle)',
                        }}
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span className="truncate text-xs font-semibold">{m.label}</span>
                          {active && (
                            <Check className="h-3.5 w-3.5 shrink-0" style={{color: 'var(--accent)'}} />
                          )}
                        </div>
                        <p className="mt-0.5 text-[11px]" style={{color: 'var(--text-muted)'}}>
                          {m.hint}
                        </p>
                      </button>
                    );
                  })}
                </div>
              </div>
            </section>

            {/* Style Prompt Section (speech_metadata.style) */}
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
                      className="rounded-lg px-2.5 py-1.5 text-[11px] font-medium transition-colors"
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

              <p className="text-[11px] leading-relaxed" style={{color: 'var(--text-muted)'}}>
                Gemini 3.8 TTS 会将此提示词传给 <code>speech_metadata.style</code>，用来消除播音腔、控制年龄感与说话松弛度。
              </p>
            </section>

            {/* Voice Selector (Built-in Young Natural Voices + Official Extended Voice Library + Favorites) */}
            <section className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold">女声音色库</h3>
                  <p className="text-[11px]" style={{color: 'var(--text-muted)'}}>
                    当前使用：<strong style={{color: 'var(--text-primary)'}}>{activeDisplayName}</strong>
                  </p>
                </div>

                <button
                  type="button"
                  disabled={loadingVoices}
                  onClick={() => void handleLoadExtendedLibrary()}
                  className="flex min-h-[38px] items-center gap-1.5 rounded-xl px-3 text-xs font-semibold whitespace-nowrap transition-transform active:scale-[0.98] disabled:opacity-60"
                  style={{
                    backgroundColor: 'var(--accent)',
                    color: 'var(--accent-fg)',
                  }}
                >
                  {loadingVoices ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : extendedVoices.length > 0 ? (
                    <RefreshCw className="h-3.5 w-3.5" />
                  ) : (
                    <Globe className="h-3.5 w-3.5" />
                  )}
                  <span>
                    {loadingVoices
                      ? '拉取官方库中…'
                      : extendedVoices.length > 0
                        ? '刷新官方语音库'
                        : '加载更多官方语音库'}
                  </span>
                </button>
              </div>

              {libraryError && (
                <p
                  role="alert"
                  className="rounded-xl px-3.5 py-2.5 text-xs leading-relaxed"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    border: '1px solid var(--border-strong)',
                    color: 'var(--text-primary)',
                  }}
                >
                  {libraryError}
                </p>
              )}

              {/* Library Source Tabs */}
              <div
                className="grid grid-cols-3 gap-1 rounded-xl p-1"
                style={{backgroundColor: 'var(--bg-surface)'}}
              >
                <button
                  type="button"
                  onClick={() => setVoiceTab('builtin')}
                  className="min-h-[36px] rounded-lg px-2 text-xs font-medium whitespace-nowrap transition-colors"
                  style={{
                    backgroundColor: voiceTab === 'builtin' ? 'var(--bg-elevated)' : 'transparent',
                    color: voiceTab === 'builtin' ? 'var(--text-primary)' : 'var(--text-muted)',
                  }}
                >
                  偏年轻内置 ({GEMINI_PREBUILT_VOICES.length})
                </button>
                <button
                  type="button"
                  onClick={() => setVoiceTab('extended')}
                  className="min-h-[36px] rounded-lg px-2 text-xs font-medium whitespace-nowrap transition-colors"
                  style={{
                    backgroundColor: voiceTab === 'extended' ? 'var(--bg-elevated)' : 'transparent',
                    color: voiceTab === 'extended' ? 'var(--text-primary)' : 'var(--text-muted)',
                  }}
                >
                  官方语音库 ({extendedVoices.length})
                </button>
                <button
                  type="button"
                  onClick={() => setVoiceTab('favorites')}
                  className="min-h-[36px] rounded-lg px-2 text-xs font-medium whitespace-nowrap transition-colors"
                  style={{
                    backgroundColor: voiceTab === 'favorites' ? 'var(--bg-elevated)' : 'transparent',
                    color: voiceTab === 'favorites' ? 'var(--text-primary)' : 'var(--text-muted)',
                  }}
                >
                  已收藏 ({favoriteVoiceItems.length})
                </button>
              </div>

              {/* TAB 1: Built-in Young & Natural Female Prebuilt Voices */}
              {voiceTab === 'builtin' && (
                <div className="space-y-2.5">
                  {displayedBuiltinVoices.map((pv) => {
                    const selected = settings.geminiDirect.prebuiltVoice === pv.id;
                    const isPreviewing = previewingVoiceId === pv.id;
                    const isFav = favoriteSet.has(pv.id);
                    return (
                      <div
                        key={pv.id}
                        className="flex items-center justify-between gap-2 rounded-2xl p-3 transition-colors"
                        style={{
                          backgroundColor: selected ? 'var(--accent-soft)' : 'var(--bg-surface)',
                          border: selected
                            ? '1.5px solid var(--accent)'
                            : '1px solid var(--border-subtle)',
                        }}
                      >
                        <button
                          type="button"
                          onClick={() => selectGeminiVoice(pv.id, pv.label)}
                          className="min-w-0 flex-1 text-left"
                        >
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                            <span className="text-sm font-semibold">{pv.label}</span>
                            <span
                              className="rounded-md px-1.5 py-0.5 text-[10px] font-medium"
                              style={{
                                backgroundColor: 'var(--bg-elevated)',
                                color: 'var(--accent)',
                              }}
                            >
                              {pv.tag}
                            </span>
                            <span className="text-[11px]" style={{color: 'var(--text-muted)'}}>
                              {pv.ageFeel}
                            </span>
                            {selected && (
                              <Check
                                className="h-3.5 w-3.5 shrink-0"
                                style={{color: 'var(--accent)'}}
                              />
                            )}
                          </div>
                          <p
                            className="mt-1 line-clamp-2 text-xs leading-relaxed"
                            style={{color: 'var(--text-secondary)'}}
                          >
                            {pv.hint}
                          </p>
                        </button>

                        <div className="flex shrink-0 items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => toggleFavoriteVoice(pv.id)}
                            aria-label={isFav ? `取消收藏 ${pv.label}` : `收藏 ${pv.label}`}
                            className="flex min-h-[40px] min-w-[36px] items-center justify-center rounded-xl transition-colors"
                            style={{
                              backgroundColor: 'var(--bg-elevated)',
                              border: '1px solid var(--border-subtle)',
                              color: isFav ? '#D97706' : 'var(--text-muted)',
                            }}
                          >
                            <Star
                              className="h-3.5 w-3.5"
                              fill={isFav ? 'currentColor' : 'none'}
                            />
                          </button>

                          <button
                            type="button"
                            onClick={() => onPreviewVoice(pv.id)}
                            className="flex min-h-[40px] items-center gap-1 rounded-xl px-2.5 text-xs font-medium whitespace-nowrap transition-opacity active:scale-[0.97]"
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
                      </div>
                    );
                  })}

                  <button
                    type="button"
                    onClick={() => setShowAllBuiltin((v) => !v)}
                    className="flex min-h-[40px] w-full items-center justify-center gap-1.5 rounded-xl text-xs font-medium transition-colors"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      border: '1px solid var(--border-subtle)',
                      color: 'var(--text-secondary)',
                    }}
                  >
                    {showAllBuiltin ? (
                      <>
                        <ChevronUp className="h-3.5 w-3.5" />
                        <span>收起其余预置女声</span>
                      </>
                    ) : (
                      <>
                        <ChevronDown className="h-3.5 w-3.5" />
                        <span>展开全部 {extraBuiltinVoices.length} 个其它预置女声（Sulafat / Despina 等）</span>
                      </>
                    )}
                  </button>
                </div>
              )}

              {/* TAB 2: Official Extended Voice Library (GET /v1beta/voices) */}
              {voiceTab === 'extended' && (
                <div className="space-y-3">
                  {extendedVoices.length === 0 ? (
                    <div
                      className="rounded-2xl p-5 text-center"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        border: '1px dashed var(--border-strong)',
                      }}
                    >
                      <p className="text-xs leading-relaxed" style={{color: 'var(--text-secondary)'}}>
                        点击上方「加载更多官方语音库」，将使用你的 Gemini API Key 请求 <code>GET /v1beta/voices</code>，拉取 Extended Voice Library 中的中文/普通话及全部官方女声音色。
                      </p>
                      <button
                        type="button"
                        disabled={loadingVoices}
                        onClick={() => void handleLoadExtendedLibrary()}
                        className="mt-3 inline-flex min-h-[40px] items-center gap-1.5 rounded-xl px-4 text-xs font-semibold"
                        style={{
                          backgroundColor: 'var(--accent)',
                          color: 'var(--accent-fg)',
                        }}
                      >
                        {loadingVoices ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Globe className="h-3.5 w-3.5" />
                        )}
                        <span>立即加载官方语音库</span>
                      </button>
                    </div>
                  ) : (
                    <>
                      {/* Search & Language Filter */}
                      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                        <div className="relative flex-1">
                          <Search
                            className="absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2"
                            style={{color: 'var(--text-muted)'}}
                          />
                          <input
                            type="search"
                            value={voiceSearch}
                            onChange={(e) => {
                              setVoiceSearch(e.target.value);
                              setVisibleExtendedCount(40);
                            }}
                            placeholder="搜索音色名、风格（如 warm / youthful）或描述…"
                            className="w-full rounded-xl py-2 pr-3 pl-8 text-xs outline-none"
                            style={{
                              backgroundColor: 'var(--bg-surface)',
                              border: '1px solid var(--border-subtle)',
                              color: 'var(--text-primary)',
                            }}
                          />
                        </div>

                        <div
                          className="flex shrink-0 items-center gap-1 rounded-xl p-1"
                          style={{backgroundColor: 'var(--bg-surface)'}}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              setExtendedLangFilter('zh');
                              setVisibleExtendedCount(40);
                            }}
                            className="min-h-[32px] rounded-lg px-2.5 text-xs font-medium whitespace-nowrap"
                            style={{
                              backgroundColor:
                                extendedLangFilter === 'zh' ? 'var(--bg-elevated)' : 'transparent',
                              color:
                                extendedLangFilter === 'zh'
                                  ? 'var(--text-primary)'
                                  : 'var(--text-muted)',
                            }}
                          >
                            中文/普通话 ({chineseExtendedCount})
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setExtendedLangFilter('all');
                              setVisibleExtendedCount(40);
                            }}
                            className="min-h-[32px] rounded-lg px-2.5 text-xs font-medium whitespace-nowrap"
                            style={{
                              backgroundColor:
                                extendedLangFilter === 'all' ? 'var(--bg-elevated)' : 'transparent',
                              color:
                                extendedLangFilter === 'all'
                                  ? 'var(--text-primary)'
                                  : 'var(--text-muted)',
                            }}
                          >
                            全部女声 ({extendedVoices.length})
                          </button>
                        </div>
                      </div>

                      {filteredExtendedVoices.length === 0 ? (
                        <div
                          className="rounded-2xl p-4 text-center text-xs"
                          style={{
                            backgroundColor: 'var(--bg-surface)',
                            border: '1px solid var(--border-subtle)',
                            color: 'var(--text-secondary)',
                          }}
                        >
                          {extendedLangFilter === 'zh' && chineseExtendedCount === 0 ? (
                            <div className="space-y-2">
                              <p>
                                当前账号接口返回的预置音色以多语种通用声底为主（均支持直接朗读中文）。
                              </p>
                              <button
                                type="button"
                                onClick={() => setExtendedLangFilter('all')}
                                className="rounded-lg px-3 py-1.5 font-semibold"
                                style={{
                                  backgroundColor: 'var(--accent)',
                                  color: 'var(--accent-fg)',
                                }}
                              >
                                查看全部 {extendedVoices.length} 个官方女声
                              </button>
                            </div>
                          ) : (
                            <p>没有匹配的音色，请更换搜索词或切换筛选条件。</p>
                          )}
                        </div>
                      ) : (
                        <div className="max-h-[340px] space-y-2 overflow-y-auto pr-0.5">
                          {filteredExtendedVoices.slice(0, visibleExtendedCount).map((ev) => {
                            const selected = settings.geminiDirect.prebuiltVoice === ev.id;
                            const isPreviewing = previewingVoiceId === ev.id;
                            const isFav = favoriteSet.has(ev.id);
                            const tags = [
                              ev.languageCode,
                              ev.persona,
                              ev.pitch,
                              ev.accent,
                            ].filter(Boolean);

                            return (
                              <div
                                key={ev.id}
                                className="flex items-center justify-between gap-2 rounded-2xl p-3 transition-colors"
                                style={{
                                  backgroundColor: selected
                                    ? 'var(--accent-soft)'
                                    : 'var(--bg-surface)',
                                  border: selected
                                    ? '1.5px solid var(--accent)'
                                    : '1px solid var(--border-subtle)',
                                }}
                              >
                                <button
                                  type="button"
                                  onClick={() => selectGeminiVoice(ev.id, ev.displayName)}
                                  className="min-w-0 flex-1 text-left"
                                >
                                  <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                                    <span className="text-sm font-semibold">{ev.displayName}</span>
                                    {tags.slice(0, 3).map((t) => (
                                      <span
                                        key={t}
                                        className="rounded-md px-1.5 py-0.5 text-[10px]"
                                        style={{
                                          backgroundColor: 'var(--bg-elevated)',
                                          color: 'var(--text-muted)',
                                        }}
                                      >
                                        {t}
                                      </span>
                                    ))}
                                    {selected && (
                                      <Check
                                        className="h-3.5 w-3.5 shrink-0"
                                        style={{color: 'var(--accent)'}}
                                      />
                                    )}
                                  </div>
                                  {ev.description && (
                                    <p
                                      className="mt-1 line-clamp-2 text-xs leading-relaxed"
                                      style={{color: 'var(--text-secondary)'}}
                                    >
                                      {ev.description}
                                    </p>
                                  )}
                                </button>

                                <div className="flex shrink-0 items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => toggleFavoriteVoice(ev.id)}
                                    aria-label={isFav ? `取消收藏 ${ev.displayName}` : `收藏 ${ev.displayName}`}
                                    className="flex min-h-[38px] min-w-[34px] items-center justify-center rounded-xl transition-colors"
                                    style={{
                                      backgroundColor: 'var(--bg-elevated)',
                                      border: '1px solid var(--border-subtle)',
                                      color: isFav ? '#D97706' : 'var(--text-muted)',
                                    }}
                                  >
                                    <Star
                                      className="h-3.5 w-3.5"
                                      fill={isFav ? 'currentColor' : 'none'}
                                    />
                                  </button>

                                  <button
                                    type="button"
                                    onClick={() => onPreviewVoice(ev.id)}
                                    className="flex min-h-[38px] items-center gap-1 rounded-xl px-2.5 text-xs font-medium whitespace-nowrap"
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
                                    <span>{isPreviewing ? '试听中' : '试听一句'}</span>
                                  </button>
                                </div>
                              </div>
                            );
                          })}

                          {filteredExtendedVoices.length > visibleExtendedCount && (
                            <button
                              type="button"
                              onClick={() => setVisibleExtendedCount((c) => c + 40)}
                              className="w-full rounded-xl py-2.5 text-xs font-medium"
                              style={{
                                backgroundColor: 'var(--bg-surface)',
                                border: '1px solid var(--border-subtle)',
                                color: 'var(--text-secondary)',
                              }}
                            >
                              继续显示更多（剩余 {filteredExtendedVoices.length - visibleExtendedCount} 个）
                            </button>
                          )}
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}

              {/* TAB 3: Favorited Voices */}
              {voiceTab === 'favorites' && (
                <div className="space-y-2.5">
                  {favoriteVoiceItems.length === 0 ? (
                    <div
                      className="rounded-2xl p-5 text-center text-xs leading-relaxed"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        border: '1px dashed var(--border-strong)',
                        color: 'var(--text-muted)',
                      }}
                    >
                      还没有收藏任何音色。在「偏年轻内置」或「官方语音库」里点击星标 ★ 即可收藏常听女声。
                    </div>
                  ) : (
                    favoriteVoiceItems.map((fv) => {
                      const selected = settings.geminiDirect.prebuiltVoice === fv.id;
                      const isPreviewing = previewingVoiceId === fv.id;
                      return (
                        <div
                          key={fv.id}
                          className="flex items-center justify-between gap-2 rounded-2xl p-3 transition-colors"
                          style={{
                            backgroundColor: selected ? 'var(--accent-soft)' : 'var(--bg-surface)',
                            border: selected
                              ? '1.5px solid var(--accent)'
                              : '1px solid var(--border-subtle)',
                          }}
                        >
                          <button
                            type="button"
                            onClick={() => selectGeminiVoice(fv.id, fv.displayName)}
                            className="min-w-0 flex-1 text-left"
                          >
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                              <span className="text-sm font-semibold">{fv.displayName}</span>
                              <span className="text-[11px]" style={{color: 'var(--text-muted)'}}>
                                {fv.badge}
                              </span>
                              {selected && (
                                <Check
                                  className="h-3.5 w-3.5 shrink-0"
                                  style={{color: 'var(--accent)'}}
                                />
                              )}
                            </div>
                            <p
                              className="mt-1 line-clamp-2 text-xs leading-relaxed"
                              style={{color: 'var(--text-secondary)'}}
                            >
                              {fv.description}
                            </p>
                          </button>

                          <div className="flex shrink-0 items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => toggleFavoriteVoice(fv.id)}
                              aria-label={`取消收藏 ${fv.displayName}`}
                              className="flex min-h-[38px] min-w-[34px] items-center justify-center rounded-xl"
                              style={{
                                backgroundColor: 'var(--bg-elevated)',
                                border: '1px solid var(--border-subtle)',
                                color: '#D97706',
                              }}
                            >
                              <Star className="h-3.5 w-3.5" fill="currentColor" />
                            </button>

                            <button
                              type="button"
                              onClick={() => onPreviewVoice(fv.id)}
                              className="flex min-h-[38px] items-center gap-1 rounded-xl px-2.5 text-xs font-medium whitespace-nowrap"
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
                              <span>{isPreviewing ? '试听中' : '试听一句'}</span>
                            </button>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              )}
            </section>
          </>
        ) : (
          /* ================================================================
             MODE 2: Custom Local GPT-SoVITS (/tts)
             ================================================================ */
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
              兼容 GPT-SoVITS v2/v3 的 <code>/tts</code> 接口。手机在 GitHub Pages（HTTPS）访问家里 4060 电脑时，建议使用 Tailscale Serve 暴露 HTTPS 地址并允许跨域（CORS）。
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
                placeholder="填写与参考音频完全对应的那句话，便于克隆准确声线与停顿"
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

        {/* Voice warmth / pitch fine tuning (Gemini mode) */}
        {isGeminiMode && (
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
        )}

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
