import React, {useEffect, useMemo, useState} from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Cpu,
  DownloadCloud,
  Loader2,
  Search,
  Settings2,
  Sparkles,
  Star,
  Volume2,
  Zap,
} from 'lucide-react';
import {GEMINI_PREBUILT_VOICES} from '../data/voices';
import type {ActivePcSlot, ExtendedVoiceItem, ReaderSettings} from '../types/reader';
import {loadExtendedVoices, saveExtendedVoices} from '../utils/storage';
import {
  fetchGeminiVoiceLibrary,
  isChineseMandarinVoice,
  resetPcFailoverCooldowns,
} from '../utils/ttsClient';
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

type VoiceTab = 'builtin' | 'extended' | 'favorites';
const SPEED_PRESETS = [0.85, 1.0, 1.15, 1.25, 1.5];

export const VoiceSheet: React.FC<VoiceSheetProps> = ({
  open,
  settings,
  previewingVoiceId,
  onUpdate,
  onPreviewVoice,
  onOpenEngineSettings,
  onClose,
}) => {
  const [voiceTab, setVoiceTab] = useState<VoiceTab>('builtin');
  const [showAllBuiltin, setShowAllBuiltin] = useState(false);
  const [extendedVoices, setExtendedVoices] = useState<ExtendedVoiceItem[]>(() =>
    loadExtendedVoices(),
  );
  const [onlyChineseExtended, setOnlyChineseExtended] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [loadingLibrary, setLoadingLibrary] = useState(false);
  const [libraryError, setLibraryError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setLibraryError(null);
    }
  }, [open]);

  const isGemini = settings.ttsMode === 'gemini';
  const hasGeminiKey = settings.geminiDirect.apiKey.trim().length > 0;
  const hasPc1 = settings.customLocalTts.endpointUrl.trim().length > 0;
  const hasPc2 = settings.customLocalTts.secondaryEndpointUrl.trim().length > 0;
  const hasAnyPc = hasPc1 || hasPc2;
  const pcStatusLabel =
    hasPc1 && hasPc2
      ? '双电脑已就绪'
      : hasPc1
        ? '已绑电脑 1'
        : hasPc2
          ? '已绑电脑 2'
          : '支持电脑 1 + 电脑 2';

  const favoriteSet = useMemo(
    () => new Set(settings.geminiDirect.favoriteVoices),
    [settings.geminiDirect.favoriteVoices],
  );

  const displayedBuiltin = useMemo(
    () =>
      showAllBuiltin
        ? GEMINI_PREBUILT_VOICES
        : GEMINI_PREBUILT_VOICES.filter((v) => v.featured),
    [showAllBuiltin],
  );

  const filteredExtended = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return extendedVoices.filter((v) => {
      if (onlyChineseExtended && !isChineseMandarinVoice(v)) return false;
      if (!q) return true;
      return `${v.displayName} ${v.id} ${v.languageCode} ${v.persona} ${v.description}`
        .toLowerCase()
        .includes(q);
    });
  }, [extendedVoices, onlyChineseExtended, searchQuery]);

  const favoriteItems = useMemo(() => {
    const list: Array<{id: string; label: string; tag: string; desc: string}> = [];
    const seen = new Set<string>();

    for (const bv of GEMINI_PREBUILT_VOICES) {
      if (favoriteSet.has(bv.id)) {
        seen.add(bv.id);
        list.push({
          id: bv.id,
          label: bv.label,
          tag: `${bv.tag} · ${bv.ageFeel}`,
          desc: bv.hint,
        });
      }
    }
    for (const ev of extendedVoices) {
      if (favoriteSet.has(ev.id) && !seen.has(ev.id)) {
        seen.add(ev.id);
        list.push({
          id: ev.id,
          label: ev.displayName,
          tag: ev.languageCode || '官方语音库',
          desc: ev.description || ev.persona || 'Gemini 扩展女声',
        });
      }
    }
    return list;
  }, [extendedVoices, favoriteSet]);

  const selectGeminiVoice = (id: string, displayName: string) => {
    onUpdate({
      ttsMode: 'gemini',
      geminiDirect: {
        ...settings.geminiDirect,
        prebuiltVoice: id,
        voiceDisplayName: displayName,
      },
    });
  };

  const toggleFavorite = (id: string) => {
    const exists = favoriteSet.has(id);
    const nextFavs = exists
      ? settings.geminiDirect.favoriteVoices.filter((v) => v !== id)
      : [...settings.geminiDirect.favoriteVoices, id];
    onUpdate({
      geminiDirect: {
        ...settings.geminiDirect,
        favoriteVoices: nextFavs,
      },
    });
  };

  const handleLoadExtendedLibrary = async () => {
    if (!hasGeminiKey) {
      onOpenEngineSettings();
      return;
    }
    setLoadingLibrary(true);
    setLibraryError(null);
    try {
      const voices = await fetchGeminiVoiceLibrary(settings.geminiDirect.apiKey);
      setExtendedVoices(voices);
      saveExtendedVoices(voices);
      setVoiceTab('extended');
    } catch (err) {
      setLibraryError(err instanceof Error ? err.message : '加载官方语音库失败');
    } finally {
      setLoadingLibrary(false);
    }
  };

  return (
    <BottomSheet
      open={open}
      title="音色与引擎切换"
      subtitle={
        isGemini
          ? `当前：Gemini 极速免费 (${settings.geminiDirect.voiceDisplayName})`
          : `当前：双电脑后端 (${
              settings.customLocalTts.activePc === 'pc2'
                ? '优先电脑 2'
                : settings.customLocalTts.activePc === 'pc1'
                  ? '优先电脑 1'
                  : '智能双机接力'
            })`
      }
      onClose={onClose}
    >
      <div className="space-y-5">
        {/* Clean 2-Mode Switcher: Gemini Fastest Free vs Dual-PC / Local GPT-SoVITS */}
        <section
          className="rounded-2xl p-3.5"
          style={{
            backgroundColor: 'var(--bg-surface)',
            border: '1px solid var(--border-subtle)',
          }}
        >
          <div className="mb-2.5 flex items-center justify-between">
            <span className="text-xs font-semibold" style={{color: 'var(--text-secondary)'}}>
              朗读引擎模式（点击即切）
            </span>
            <button
              type="button"
              onClick={onOpenEngineSettings}
              className="flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium active:opacity-80"
              style={{
                backgroundColor: 'var(--accent-soft)',
                color: 'var(--accent)',
              }}
            >
              <Settings2 className="h-3.5 w-3.5" />
              <span>配置 Key / 双电脑</span>
            </button>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => onUpdate({ttsMode: 'gemini'})}
              className="flex flex-col items-start rounded-xl px-3 py-2.5 text-left active:scale-[0.99]"
              style={{
                backgroundColor: isGemini ? 'var(--accent)' : 'var(--bg-elevated)',
                color: isGemini ? 'var(--accent-fg)' : 'var(--text-primary)',
                border: isGemini ? '1px solid var(--accent)' : '1px solid var(--border-subtle)',
              }}
            >
              <div className="flex items-center gap-1.5 text-xs font-semibold">
                <Zap className="h-3.5 w-3.5 shrink-0" />
                <span>Gemini 极速免费</span>
              </div>
              <span
                className="mt-0.5 text-[10px]"
                style={{
                  color: isGemini ? 'var(--accent-fg)' : 'var(--text-muted)',
                  opacity: isGemini ? 0.92 : 1,
                }}
              >
                {hasGeminiKey ? '已填 Key · 3.8 Lite 最快' : '未填免费 Key（点上方配置）'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => onUpdate({ttsMode: 'gptsovits'})}
              className="flex flex-col items-start rounded-xl px-3 py-2.5 text-left active:scale-[0.99]"
              style={{
                backgroundColor: !isGemini ? 'var(--accent)' : 'var(--bg-elevated)',
                color: !isGemini ? 'var(--accent-fg)' : 'var(--text-primary)',
                border: !isGemini ? '1px solid var(--accent)' : '1px solid var(--border-subtle)',
              }}
            >
              <div className="flex items-center gap-1.5 text-xs font-semibold">
                <Cpu className="h-3.5 w-3.5 shrink-0" />
                <span>双电脑后端 / 本地</span>
              </div>
              <span
                className="mt-0.5 text-[10px]"
                style={{
                  color: !isGemini ? 'var(--accent-fg)' : 'var(--text-muted)',
                  opacity: !isGemini ? 0.92 : 1,
                }}
              >
                {pcStatusLabel}
              </span>
            </button>
          </div>
        </section>

        {/* Playback Speed */}
        <section>
          <div className="mb-2 flex items-center justify-between text-xs">
            <span className="font-semibold" style={{color: 'var(--text-secondary)'}}>
              朗读语速
            </span>
            <span className="tabular-nums font-semibold" style={{color: 'var(--accent)'}}>
              {settings.playbackRate}x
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

        {/* Mode 1: Gemini Voices */}
        {isGemini ? (
          <section className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div
                className="grid flex-1 grid-cols-3 gap-1 rounded-xl p-1"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  border: '1px solid var(--border-subtle)',
                }}
              >
                {(
                  [
                    {id: 'builtin', label: '精选女声'},
                    {id: 'extended', label: `官方库(${extendedVoices.length})`},
                    {id: 'favorites', label: `收藏(${favoriteItems.length})`},
                  ] as const
                ).map((tab) => {
                  const active = voiceTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setVoiceTab(tab.id)}
                      className="min-h-[34px] rounded-lg text-xs font-semibold"
                      style={{
                        backgroundColor: active ? 'var(--bg-elevated)' : 'transparent',
                        color: active ? 'var(--accent)' : 'var(--text-secondary)',
                      }}
                    >
                      {tab.label}
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                onClick={() => void handleLoadExtendedLibrary()}
                disabled={loadingLibrary}
                className="flex min-h-[38px] shrink-0 items-center gap-1 rounded-xl px-2.5 text-xs font-semibold active:opacity-85"
                style={{
                  backgroundColor: 'var(--accent-soft)',
                  color: 'var(--accent)',
                }}
              >
                {loadingLibrary ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <DownloadCloud className="h-3.5 w-3.5" />
                )}
                <span>加载更多官方语音库</span>
              </button>
            </div>

            {libraryError && (
              <div className="rounded-xl p-2.5 text-xs text-[#b43c2f]" style={{backgroundColor: 'var(--bg-surface)'}}>
                {libraryError}
              </div>
            )}

            {voiceTab === 'builtin' && (
              <div className="space-y-2">
                {displayedBuiltin.map((v) => {
                  const isSelected = settings.geminiDirect.prebuiltVoice === v.id;
                  const isFav = favoriteSet.has(v.id);
                  const isPreviewing = previewingVoiceId === v.id;

                  return (
                    <div
                      key={v.id}
                      onClick={() => selectGeminiVoice(v.id, v.label)}
                      className="flex cursor-pointer items-center justify-between gap-2.5 rounded-2xl p-3.5 active:scale-[0.99]"
                      style={{
                        backgroundColor: isSelected ? 'var(--bg-highlight)' : 'var(--bg-surface)',
                        border: isSelected
                          ? '1.5px solid var(--accent)'
                          : '1px solid var(--border-subtle)',
                      }}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-sm font-semibold">{v.label}</span>
                          <span
                            className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium"
                            style={{
                              backgroundColor: 'var(--accent-soft)',
                              color: 'var(--accent)',
                            }}
                          >
                            <Sparkles className="h-2.5 w-2.5" />
                            {v.tag} · {v.ageFeel}
                          </span>
                          {isSelected && (
                            <Check className="h-4 w-4 shrink-0" style={{color: 'var(--accent)'}} />
                          )}
                        </div>
                        <p className="mt-1 text-xs leading-relaxed" style={{color: 'var(--text-secondary)'}}>
                          {v.hint}
                        </p>
                      </div>

                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleFavorite(v.id);
                          }}
                          aria-label="收藏音色"
                          className="flex h-9 w-9 items-center justify-center rounded-xl"
                          style={{color: isFav ? 'var(--accent)' : 'var(--text-muted)'}}
                        >
                          <Star className="h-4 w-4" fill={isFav ? 'currentColor' : 'none'} />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            selectGeminiVoice(v.id, v.label);
                            onPreviewVoice(v.id);
                          }}
                          className="flex min-h-[36px] items-center gap-1 rounded-xl px-2.5 text-xs font-medium"
                          style={{
                            backgroundColor: 'var(--bg-elevated)',
                            color: 'var(--text-primary)',
                            border: '1px solid var(--border-strong)',
                          }}
                        >
                          {isPreviewing ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" style={{color: 'var(--accent)'}} />
                          ) : (
                            <Volume2 className="h-3.5 w-3.5" style={{color: 'var(--accent)'}} />
                          )}
                          <span>试听</span>
                        </button>
                      </div>
                    </div>
                  );
                })}

                <button
                  type="button"
                  onClick={() => setShowAllBuiltin((s) => !s)}
                  className="flex min-h-[36px] w-full items-center justify-center gap-1 rounded-xl text-xs font-medium"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    color: 'var(--text-secondary)',
                  }}
                >
                  {showAllBuiltin ? (
                    <>
                      <ChevronUp className="h-3.5 w-3.5" />
                      <span>收起更多预置女声</span>
                    </>
                  ) : (
                    <>
                      <ChevronDown className="h-3.5 w-3.5" />
                      <span>展开全部 {GEMINI_PREBUILT_VOICES.length} 款预置女声</span>
                    </>
                  )}
                </button>
              </div>
            )}

            {voiceTab === 'extended' && (
              <div className="space-y-2.5">
                {extendedVoices.length === 0 ? (
                  <div
                    className="rounded-2xl p-5 text-center text-xs"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      color: 'var(--text-secondary)',
                    }}
                  >
                    点击右上角「加载更多官方语音库」，即可用你的 Gemini Key 拉取官方中文与多语种女声列表。
                  </div>
                ) : (
                  <>
                    <div className="flex items-center gap-2">
                      <div className="relative flex-1">
                        <Search
                          className="pointer-events-none absolute top-2.5 left-2.5 h-3.5 w-3.5"
                          style={{color: 'var(--text-muted)'}}
                        />
                        <input
                          type="text"
                          placeholder="搜索音色名或风格…"
                          value={searchQuery}
                          onChange={(e) => setSearchQuery(e.target.value)}
                          className="min-h-[34px] w-full rounded-xl pr-3 pl-8 text-xs outline-none"
                          style={{
                            backgroundColor: 'var(--bg-surface)',
                            border: '1px solid var(--border-subtle)',
                          }}
                        />
                      </div>
                      <button
                        type="button"
                        onClick={() => setOnlyChineseExtended((v) => !v)}
                        className="min-h-[34px] shrink-0 rounded-xl px-2.5 text-xs font-medium"
                        style={{
                          backgroundColor: onlyChineseExtended ? 'var(--accent)' : 'var(--bg-surface)',
                          color: onlyChineseExtended ? 'var(--accent-fg)' : 'var(--text-secondary)',
                        }}
                      >
                        {onlyChineseExtended ? '仅中文普通话' : '全部女声'}
                      </button>
                    </div>

                    <div className="max-h-72 space-y-2 overflow-y-auto pr-0.5">
                      {filteredExtended.slice(0, 50).map((ev) => {
                        const isSelected = settings.geminiDirect.prebuiltVoice === ev.id;
                        const isFav = favoriteSet.has(ev.id);
                        const isPreviewing = previewingVoiceId === ev.id;

                        return (
                          <div
                            key={ev.id}
                            onClick={() => selectGeminiVoice(ev.id, ev.displayName)}
                            className="flex cursor-pointer items-center justify-between gap-2 rounded-xl p-3"
                            style={{
                              backgroundColor: isSelected ? 'var(--bg-highlight)' : 'var(--bg-surface)',
                              border: isSelected
                                ? '1.5px solid var(--accent)'
                                : '1px solid var(--border-subtle)',
                            }}
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5">
                                <span className="truncate text-xs font-semibold">{ev.displayName}</span>
                                {ev.languageCode && (
                                  <span
                                    className="rounded px-1.5 py-0.5 text-[10px]"
                                    style={{
                                      backgroundColor: 'var(--accent-soft)',
                                      color: 'var(--accent)',
                                    }}
                                  >
                                    {ev.languageCode}
                                  </span>
                                )}
                              </div>
                              <p className="mt-0.5 truncate text-[11px]" style={{color: 'var(--text-muted)'}}>
                                {ev.description || ev.persona || ev.id}
                              </p>
                            </div>
                            <div className="flex shrink-0 items-center gap-1">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  toggleFavorite(ev.id);
                                }}
                                className="flex h-8 w-8 items-center justify-center rounded-lg"
                                style={{color: isFav ? 'var(--accent)' : 'var(--text-muted)'}}
                              >
                                <Star className="h-3.5 w-3.5" fill={isFav ? 'currentColor' : 'none'} />
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  selectGeminiVoice(ev.id, ev.displayName);
                                  onPreviewVoice(ev.id);
                                }}
                                className="flex min-h-[32px] items-center gap-1 rounded-lg px-2 text-xs"
                                style={{
                                  backgroundColor: 'var(--bg-elevated)',
                                  border: '1px solid var(--border-strong)',
                                }}
                              >
                                {isPreviewing ? (
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                ) : (
                                  <Volume2 className="h-3 w-3" />
                                )}
                                <span>试听</span>
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </>
                )}
              </div>
            )}

            {voiceTab === 'favorites' && (
              <div className="space-y-2">
                {favoriteItems.length === 0 ? (
                  <div
                    className="rounded-2xl p-5 text-center text-xs"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      color: 'var(--text-secondary)',
                    }}
                  >
                    点击音色卡片右侧的星标即可收藏常用女声。
                  </div>
                ) : (
                  favoriteItems.map((item) => {
                    const isSelected = settings.geminiDirect.prebuiltVoice === item.id;
                    const isPreviewing = previewingVoiceId === item.id;
                    return (
                      <div
                        key={item.id}
                        onClick={() => selectGeminiVoice(item.id, item.label)}
                        className="flex cursor-pointer items-center justify-between gap-2.5 rounded-2xl p-3.5"
                        style={{
                          backgroundColor: isSelected ? 'var(--bg-highlight)' : 'var(--bg-surface)',
                          border: isSelected
                            ? '1.5px solid var(--accent)'
                            : '1px solid var(--border-subtle)',
                        }}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="text-sm font-semibold">{item.label}</span>
                            <span
                              className="rounded-full px-2 py-0.5 text-[10px]"
                              style={{
                                backgroundColor: 'var(--accent-soft)',
                                color: 'var(--accent)',
                              }}
                            >
                              {item.tag}
                            </span>
                          </div>
                          <p className="mt-1 text-xs" style={{color: 'var(--text-secondary)'}}>
                            {item.desc}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            selectGeminiVoice(item.id, item.label);
                            onPreviewVoice(item.id);
                          }}
                          className="flex min-h-[36px] shrink-0 items-center gap-1 rounded-xl px-2.5 text-xs font-medium"
                          style={{
                            backgroundColor: 'var(--bg-elevated)',
                            border: '1px solid var(--border-strong)',
                          }}
                        >
                          {isPreviewing ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Volume2 className="h-3.5 w-3.5" />
                          )}
                          <span>试听</span>
                        </button>
                      </div>
                    );
                  })
                )}
              </div>
            )}
          </section>
        ) : (
          /* Mode 2: Dual-PC 1-Tap Switcher + Local GPT-SoVITS Summary Card */
          <section
            className="space-y-3 rounded-2xl p-4"
            style={{
              backgroundColor: 'var(--bg-surface)',
              border: '1px solid var(--border-subtle)',
            }}
          >
            <div className="flex items-center justify-between">
              <span className="text-sm font-semibold">双电脑后端切换（自动无感接力）</span>
              <span
                className="rounded-full px-2.5 py-0.5 text-[11px] font-medium"
                style={{
                  backgroundColor: hasAnyPc ? 'var(--accent-soft)' : 'var(--bg-elevated)',
                  color: hasAnyPc ? 'var(--accent)' : 'var(--text-muted)',
                }}
              >
                {pcStatusLabel}
              </span>
            </div>

            {/* 1-tap PC slot switcher */}
            <div className="grid grid-cols-3 gap-1.5">
              {(
                [
                  {id: 'auto', label: '智能双机'},
                  {id: 'pc1', label: '电脑 1'},
                  {id: 'pc2', label: '电脑 2'},
                ] as Array<{id: ActivePcSlot; label: string}>
              ).map((slot) => {
                const selected = settings.customLocalTts.activePc === slot.id;
                return (
                  <button
                    key={slot.id}
                    type="button"
                    onClick={() => {
                      resetPcFailoverCooldowns();
                      onUpdate({
                        customLocalTts: {
                          ...settings.customLocalTts,
                          activePc: slot.id,
                        },
                      });
                    }}
                    className="min-h-[36px] rounded-xl text-xs font-semibold active:scale-[0.98]"
                    style={{
                      backgroundColor: selected ? 'var(--accent)' : 'var(--bg-elevated)',
                      color: selected ? 'var(--accent-fg)' : 'var(--text-primary)',
                      border: selected
                        ? '1px solid var(--accent)'
                        : '1px solid var(--border-subtle)',
                    }}
                  >
                    {slot.label}
                  </button>
                );
              })}
            </div>

            <div className="space-y-1 text-xs" style={{color: 'var(--text-secondary)'}}>
              <p className="truncate">
                电脑 1：{settings.customLocalTts.endpointUrl || '尚未填写（主力机 Tailscale 网址）'}
              </p>
              <p className="truncate">
                电脑 2：
                {settings.customLocalTts.secondaryEndpointUrl || '尚未填写（备用机 Tailscale 网址）'}
              </p>
              {settings.customLocalTts.refAudioPath && (
                <p className="truncate">参考音频：{settings.customLocalTts.refAudioPath}</p>
              )}
            </div>

            <div className="flex flex-wrap gap-2 pt-1">
              <button
                type="button"
                onClick={onOpenEngineSettings}
                className="flex min-h-[40px] flex-1 items-center justify-center gap-1.5 rounded-xl px-3 text-xs font-semibold"
                style={{
                  backgroundColor: 'var(--accent)',
                  color: 'var(--accent-fg)',
                }}
              >
                <Settings2 className="h-3.5 w-3.5" />
                <span>配置双电脑 / GPT-SoVITS 参数</span>
              </button>

              {hasAnyPc && (
                <button
                  type="button"
                  onClick={() => onPreviewVoice('gptsovits-local')}
                  className="flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl px-3.5 text-xs font-medium"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    color: 'var(--text-primary)',
                    border: '1px solid var(--border-strong)',
                  }}
                >
                  {previewingVoiceId === 'gptsovits-local' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Volume2 className="h-3.5 w-3.5" />
                  )}
                  <span>试听一句</span>
                </button>
              )}
            </div>
          </section>
        )}
      </div>
    </BottomSheet>
  );
};
