import React, {useEffect, useMemo, useState} from 'react';
import {
  ArrowRight,
  Check,
  ChevronDown,
  ChevronUp,
  Globe,
  KeyRound,
  Loader2,
  RefreshCw,
  Search,
  Server,
  Sparkles,
  Star,
  Volume2,
} from 'lucide-react';
import {GEMINI_PREBUILT_VOICES} from '../data/voices';
import type {ExtendedVoiceItem, ReaderSettings} from '../types/reader';
import {loadExtendedVoices, saveExtendedVoices} from '../utils/storage';
import {fetchGeminiVoiceLibrary, isChineseMandarinVoice} from '../utils/ttsClient';
import {BottomSheet} from './BottomSheet';

interface VoiceSheetProps {
  open: boolean;
  settings: ReaderSettings;
  previewingVoiceId: string | null;
  onUpdate: (patch: Partial<ReaderSettings>) => void;
  onPreviewVoice: (voiceId: string) => void;
  onOpenEngineSettings: () => void;
  onClose: () => void;
}

type VoiceLibraryTab = 'builtin' | 'extended' | 'favorites';
type ExtendedLangFilter = 'zh' | 'all';

const SPEED_OPTIONS = [0.8, 0.9, 1.0, 1.15, 1.25, 1.5];

export const VoiceSheet: React.FC<VoiceSheetProps> = ({
  open,
  settings,
  previewingVoiceId,
  onUpdate,
  onPreviewVoice,
  onOpenEngineSettings,
  onClose,
}) => {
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

  useEffect(() => {
    if (open) {
      setLibraryError(null);
    }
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
      const hasChinese = voices.some((v) => isChineseMandarinVoice(v));
      setExtendedLangFilter(hasChinese ? 'zh' : 'all');
    } catch (err) {
      setLibraryError(err instanceof Error ? err.message : '加载官方语音库失败');
    } finally {
      setLoadingVoices(false);
    }
  };

  const activeDisplayName =
    settings.geminiDirect.voiceDisplayName || settings.geminiDirect.prebuiltVoice;

  const modelBadgeText =
    settings.geminiDirect.model === 'gemini-3.8-flash-lite-tts'
      ? 'Gemini 3.8 Lite（极速）'
      : settings.geminiDirect.model === 'gemini-3.8-flash-tts'
        ? 'Gemini 3.8 旗舰'
        : 'Gemini 2.5 经典版';

  const handleJumpToEngineSettings = () => {
    onClose();
    onOpenEngineSettings();
  };

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title="换声音与语速"
      subtitle={
        isGeminiMode
          ? `当前女声：${activeDisplayName} · 切换试听即时打断、二次秒播`
          : '当前引擎：本地 GPT-SoVITS (/tts)'
      }
    >
      <div className="space-y-5">
        {/* Compact Active Engine Strip + 1-tap Jump to Settings -> Engine & Key */}
        <section
          className="flex flex-wrap items-center justify-between gap-2.5 rounded-2xl px-3.5 py-3"
          style={{
            backgroundColor:
              (isGeminiMode && !hasGeminiKey) || (!isGeminiMode && !hasGptSovitsUrl)
                ? 'var(--accent-soft)'
                : 'var(--bg-surface)',
            border:
              (isGeminiMode && !hasGeminiKey) || (!isGeminiMode && !hasGptSovitsUrl)
                ? '1px solid var(--bg-highlight-ring)'
                : '1px solid var(--border-subtle)',
          }}
        >
          <div className="flex min-w-0 items-center gap-2">
            {isGeminiMode ? (
              hasGeminiKey ? (
                <Sparkles className="h-4 w-4 shrink-0" style={{color: 'var(--accent)'}} />
              ) : (
                <KeyRound className="h-4 w-4 shrink-0" style={{color: 'var(--accent)'}} />
              )
            ) : (
              <Server className="h-4 w-4 shrink-0" style={{color: 'var(--accent)'}} />
            )}

            <div className="min-w-0 text-xs">
              <div className="truncate font-semibold" style={{color: 'var(--text-primary)'}}>
                {isGeminiMode
                  ? hasGeminiKey
                    ? modelBadgeText
                    : '尚未填写 Gemini API Key'
                  : hasGptSovitsUrl
                    ? '本地 GPT-SoVITS 直连中'
                    : '尚未配置本地 GPT-SoVITS 地址'}
              </div>
              <div className="truncate text-[11px]" style={{color: 'var(--text-muted)'}}>
                {isGeminiMode
                  ? hasGeminiKey
                    ? `风格：${settings.geminiDirect.stylePrompt}`
                    : '填入免费 Key 后即可试听与朗读'
                  : settings.customLocalTts.endpointUrl || '点击右侧填写 /tts 地址与参考音频'}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={handleJumpToEngineSettings}
            className="flex min-h-[34px] shrink-0 items-center gap-1 rounded-xl px-3 text-xs font-semibold whitespace-nowrap"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              border: '1px solid var(--border-subtle)',
              color: 'var(--accent)',
            }}
          >
            <span>
              {(isGeminiMode && !hasGeminiKey) || (!isGeminiMode && !hasGptSovitsUrl)
                ? '去配置'
                : '引擎与风格'}
            </span>
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </section>

        {/* Playback speed quick strip */}
        <section>
          <div className="mb-2 flex items-baseline justify-between">
            <h3 className="text-sm font-semibold">朗读语速</h3>
            <span className="tabular-nums text-xs font-medium" style={{color: 'var(--accent)'}}>
              {settings.playbackRate.toFixed(2).replace(/\.00$/, '.0')}x · 实时生效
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
                  className="min-h-[42px] rounded-xl text-xs font-medium tabular-nums"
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

        {/* Voice List (Gemini mode) or GPT-SoVITS quick card */}
        {isGeminiMode ? (
          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold">女声音色库</h3>
                <p className="text-[11px]" style={{color: 'var(--text-muted)'}}>
                  已缓存试听音色可秒切播放
                </p>
              </div>

              <button
                type="button"
                disabled={loadingVoices}
                onClick={() => void handleLoadExtendedLibrary()}
                className="flex min-h-[38px] items-center gap-1.5 rounded-xl px-3 text-xs font-semibold whitespace-nowrap active:scale-[0.98] disabled:opacity-60"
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

            {/* 3 Clean Library Tabs */}
            <div
              className="grid grid-cols-3 gap-1 rounded-xl p-1"
              style={{backgroundColor: 'var(--bg-surface)'}}
            >
              <button
                type="button"
                onClick={() => setVoiceTab('builtin')}
                className="min-h-[36px] rounded-lg px-2 text-xs font-medium whitespace-nowrap"
                style={{
                  backgroundColor: voiceTab === 'builtin' ? 'var(--bg-elevated)' : 'transparent',
                  color: voiceTab === 'builtin' ? 'var(--text-primary)' : 'var(--text-muted)',
                }}
              >
                偏年轻精选 ({GEMINI_PREBUILT_VOICES.length})
              </button>
              <button
                type="button"
                onClick={() => setVoiceTab('extended')}
                className="min-h-[36px] rounded-lg px-2 text-xs font-medium whitespace-nowrap"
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
                className="min-h-[36px] rounded-lg px-2 text-xs font-medium whitespace-nowrap"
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
                      className="flex items-center justify-between gap-2 rounded-2xl p-3"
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
                          className="flex min-h-[40px] min-w-[36px] items-center justify-center rounded-xl"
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
                          className="flex min-h-[40px] items-center gap-1 rounded-xl px-2.5 text-xs font-medium whitespace-nowrap active:scale-[0.97]"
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
                  className="flex min-h-[40px] w-full items-center justify-center gap-1.5 rounded-xl text-xs font-medium"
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
                      <div className="max-h-[320px] space-y-2 overflow-y-auto pr-0.5">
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
                              className="flex items-center justify-between gap-2 rounded-2xl p-3"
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
                                  className="flex min-h-[38px] min-w-[34px] items-center justify-center rounded-xl"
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
                    还没有收藏任何音色。在「偏年轻精选」或「官方语音库」里点击星标 ★ 即可收藏常听女声。
                  </div>
                ) : (
                  favoriteVoiceItems.map((fv) => {
                    const selected = settings.geminiDirect.prebuiltVoice === fv.id;
                    const isPreviewing = previewingVoiceId === fv.id;
                    return (
                      <div
                        key={fv.id}
                        className="flex items-center justify-between gap-2 rounded-2xl p-3"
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
        ) : (
          <section
            className="space-y-3 rounded-2xl p-4"
            style={{
              backgroundColor: 'var(--bg-surface)',
              border: '1px solid var(--border-subtle)',
            }}
          >
            <p className="text-xs leading-relaxed" style={{color: 'var(--text-secondary)'}}>
              当前处于「本地 GPT-SoVITS」自定义音色模式，将直接使用你配置的参考音频声线进行朗读。
            </p>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => onPreviewVoice('gptsovits-preview')}
                className="flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl text-xs font-semibold"
                style={{
                  backgroundColor: 'var(--accent)',
                  color: 'var(--accent-fg)',
                }}
              >
                {previewingVoiceId === 'gptsovits-preview' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Volume2 className="h-3.5 w-3.5" />
                )}
                <span>{previewingVoiceId === 'gptsovits-preview' ? '测试中…' : '试听本地连接'}</span>
              </button>

              <button
                type="button"
                onClick={() => onUpdate({ttsMode: 'gemini'})}
                className="min-h-[42px] rounded-xl text-xs font-medium"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  border: '1px solid var(--border-strong)',
                  color: 'var(--text-primary)',
                }}
              >
                切回 Gemini 女声库
              </button>
            </div>
          </section>
        )}
      </div>
    </BottomSheet>
  );
};
