import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  Bookmark,
  BookOpen,
  Download,
  Drama,
  Eye,
  EyeOff,
  Headphones,
  Loader2,
  Pause,
  Play,
  Plus,
  RotateCcw,
  SkipBack,
  SkipForward,
  Sparkles,
  Type as TypeIcon,
} from 'lucide-react';
import {BottomSheet} from './components/BottomSheet';
import {BookshelfPanel} from './components/BookshelfPanel';
import {ImportSheet} from './components/ImportSheet';
import {OfflineIndicator, PWAInstallControl} from './components/IOSInstallModal';
import {TypographySheet} from './components/TypographySheet';
import {VoiceSheet} from './components/VoiceSheet';
import {EYE_CARE_THEMES, getVoiceById, READER_FONTS} from './data/voices';
import {useAudioReader} from './hooks/useAudioReader';
import type {BookDocument, ReaderSettings} from './types/reader';
import {parseScreenplayParagraph} from './utils/scriptParser';
import {
  loadActiveBookId,
  loadBooks,
  loadSettings,
  saveActiveBookId,
  saveBooks,
  saveSettings,
} from './utils/storage';
import {estimateListeningMinutes} from './utils/textParser';

export default function App() {
  const [books, setBooks] = useState<BookDocument[]>(() => loadBooks());
  const [activeBookId, setActiveBookId] = useState<string>(() => loadActiveBookId(loadBooks()));
  const [settings, setSettings] = useState<ReaderSettings>(() => loadSettings());

  // Pure reading mode hides top header and bottom acoustic dock for zero-distraction reading
  const [pureMode, setPureMode] = useState(false);

  // Bottom sheets / mobile drawers
  const [shelfOpen, setShelfOpen] = useState(false);
  const [voiceSheetOpen, setVoiceSheetOpen] = useState(false);
  const [typographySheetOpen, setTypographySheetOpen] = useState(false);
  const [importSheetOpen, setImportSheetOpen] = useState(false);

  const paragraphRefs = useRef<Array<HTMLDivElement | null>>([]);

  const activeBook = useMemo(
    () => books.find((b) => b.id === activeBookId) ?? books[0],
    [books, activeBookId],
  );

  const activeVoice = useMemo(() => getVoiceById(settings.voiceId), [settings.voiceId]);
  const usingGptSovits = settings.ttsMode === 'gptsovits';

  // Persist books, activeBookId, and settings
  useEffect(() => {
    saveBooks(books);
  }, [books]);

  useEffect(() => {
    saveActiveBookId(activeBook.id);
  }, [activeBook.id]);

  useEffect(() => {
    saveSettings(settings);
  }, [settings]);

  // Apply Eye-Care Theme, Dark Class, Typography CSS Vars, and iOS Status Bar Meta
  useEffect(() => {
    const root = document.documentElement;
    const themeMeta = EYE_CARE_THEMES.find((t) => t.id === settings.theme) ?? EYE_CARE_THEMES[0];
    const fontMeta = READER_FONTS.find((f) => f.id === settings.font) ?? READER_FONTS[0];

    root.setAttribute('data-theme', themeMeta.id);
    root.classList.toggle('dark', themeMeta.isDark);
    root.style.setProperty('--reader-font-family', fontMeta.family);
    root.style.setProperty('--reader-font-size', `${settings.fontSize}px`);
    root.style.setProperty('--reader-line-height', String(settings.lineHeight));

    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', themeMeta.themeColor);
    }
    const metaStatus = document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]');
    if (metaStatus) {
      metaStatus.setAttribute('content', themeMeta.statusBarStyle);
    }
  }, [settings.theme, settings.font, settings.fontSize, settings.lineHeight]);

  const handleParagraphProgress = useCallback(
    (paragraphIndex: number) => {
      setBooks((prev) =>
        prev.map((b) =>
          b.id === activeBook.id ? {...b, lastParagraphIndex: paragraphIndex} : b,
        ),
      );
    },
    [activeBook.id],
  );

  const audio = useAudioReader({
    book: activeBook,
    settings,
    onParagraphChange: handleParagraphProgress,
  });

  // Smoothly keep active reading paragraph comfortably centered while listening
  useEffect(() => {
    if (!settings.autoScroll) return;
    if (audio.status !== 'playing' && audio.status !== 'loading') return;
    const targetEl = paragraphRefs.current[audio.activeParagraph];
    if (targetEl) {
      targetEl.scrollIntoView({behavior: 'smooth', block: 'center'});
    }
  }, [audio.activeParagraph, audio.status, settings.autoScroll]);

  const updateSettings = useCallback((patch: Partial<ReaderSettings>) => {
    setSettings((prev) => ({...prev, ...patch}));
  }, []);

  const handleSelectBook = useCallback(
    (bookId: string) => {
      audio.stopAllPlayback();
      setActiveBookId(bookId);
      setShelfOpen(false);
      window.scrollTo({top: 0, behavior: 'smooth'});
    },
    [audio],
  );

  const handleImportBook = useCallback(
    (
      newBook: BookDocument,
      options?: {autoPlay?: boolean; enableScriptMode?: boolean},
    ) => {
      setBooks((prev) => [newBook, ...prev]);
      setActiveBookId(newBook.id);

      const nextScriptMode =
        options?.enableScriptMode !== undefined
          ? options.enableScriptMode
          : settings.scriptMode;

      setSettings((prev) => {
        const currentVoice = getVoiceById(prev.voiceId);
        let nextVoiceId = prev.voiceId;
        if (newBook.dialect === 'cantonese' && currentVoice.dialect !== 'cantonese') {
          nextVoiceId = 'gemini-cantonese-yujie';
        } else if (newBook.dialect === 'mandarin' && currentVoice.dialect !== 'mandarin') {
          nextVoiceId = 'gemini-intellectual-yujie';
        }
        return {
          ...prev,
          voiceId: nextVoiceId,
          scriptMode: nextScriptMode,
        };
      });

      window.scrollTo({top: 0, behavior: 'smooth'});

      if (options?.autoPlay) {
        void audio.playParagraph(0, newBook, nextScriptMode);
      } else {
        audio.stopAllPlayback();
      }
    },
    [audio, settings.scriptMode],
  );

  const handleDeleteBook = useCallback(
    (bookId: string) => {
      setBooks((prev) => {
        const next = prev.filter((b) => b.id !== bookId);
        if (bookId === activeBookId && next.length > 0) {
          audio.stopAllPlayback();
          setActiveBookId(next[0].id);
        }
        return next;
      });
    },
    [activeBookId, audio],
  );

  const handleToggleBookmark = useCallback(
    (paragraphIndex: number) => {
      setBooks((prev) =>
        prev.map((b) => {
          if (b.id !== activeBook.id) return b;
          const exists = b.bookmarks.includes(paragraphIndex);
          const nextBookmarks = exists
            ? b.bookmarks.filter((i) => i !== paragraphIndex)
            : [...b.bookmarks, paragraphIndex].sort((a, c) => a - c);
          return {...b, bookmarks: nextBookmarks};
        }),
      );
    },
    [activeBook.id],
  );

  const handleJumpToBookmark = useCallback(
    (paragraphIndex: number) => {
      setShelfOpen(false);
      audio.selectParagraphWithoutPlay(paragraphIndex);
      const targetEl = paragraphRefs.current[paragraphIndex];
      if (targetEl) {
        targetEl.scrollIntoView({behavior: 'smooth', block: 'center'});
      }
    },
    [audio],
  );

  const handleParagraphClick = useCallback(
    (index: number) => {
      if (audio.status === 'playing' || audio.status === 'loading') {
        if (index === audio.activeParagraph) {
          setPureMode((v) => !v);
        } else {
          audio.unlockAudioForIOS();
          void audio.playParagraph(index);
        }
        return;
      }

      if (index === audio.activeParagraph) {
        setPureMode((v) => !v);
      } else {
        audio.selectParagraphWithoutPlay(index);
      }
    },
    [audio],
  );

  const dialectMismatch =
    !usingGptSovits && activeBook.dialect !== activeVoice.dialect;

  const recommendedVoiceForBook =
    activeBook.dialect === 'cantonese'
      ? {id: 'gemini-cantonese-yujie', label: '温润粤韵御姐'}
      : {id: 'gemini-intellectual-yujie', label: '知性温柔御姐'};

  const totalParagraphs = Math.max(1, activeBook.paragraphs.length);
  const progressPct = Math.round(((audio.activeParagraph + 1) / totalParagraphs) * 100);
  const estMinutes = estimateListeningMinutes(activeBook.charCount, settings.playbackRate);
  const isCurrentBookmarked = activeBook.bookmarks.includes(audio.activeParagraph);

  return (
    <div
      className="flex min-h-dvh w-full flex-col"
      style={{backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)'}}
    >
      <OfflineIndicator />

      {/* =====================================================================
          Top Navigation Bar — Compact 54px iOS-safe sticky header
         ===================================================================== */}
      <header
        className="pt-safe fixed top-0 right-0 left-0 z-30 backdrop-blur-md transition-all duration-200"
        style={{
          backgroundColor: 'var(--bg-glass)',
          borderBottom: '1px solid var(--border-subtle)',
          transform: pureMode ? 'translateY(-100%)' : 'translateY(0)',
          opacity: pureMode ? 0 : 1,
          pointerEvents: pureMode ? 'none' : 'auto',
        }}
      >
        <div className="mx-auto flex h-[54px] max-w-7xl items-center justify-between gap-2 px-3 sm:gap-3 sm:px-6">
          {/* Left: Brand & Mobile Bookshelf Trigger */}
          <div className="flex min-w-0 items-center gap-1.5 sm:gap-2">
            <button
              type="button"
              onClick={() => setShelfOpen(true)}
              aria-label="打开书架"
              className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl transition-colors lg:hidden"
              style={{color: 'var(--text-primary)'}}
            >
              <BookOpen className="h-5 w-5" />
            </button>
            <span
              className="truncate text-base font-semibold tracking-tight whitespace-nowrap"
              style={{fontFamily: '"Noto Serif SC", "Songti SC", serif'}}
            >
              清韵听书
            </span>
          </div>

          {/* Center: Current book title (desktop & tablet) */}
          <div className="hidden min-w-0 flex-1 justify-center md:flex">
            <span
              className="max-w-md truncate text-sm font-medium"
              style={{color: 'var(--text-secondary)'}}
            >
              {activeBook.title}
            </span>
          </div>

          {/* Right: Functional controls */}
          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            {/* Quick Screenplay Mode Toggle */}
            <button
              type="button"
              onClick={() => updateSettings({scriptMode: !settings.scriptMode})}
              aria-pressed={settings.scriptMode}
              title="剧本模式：自动演绎括号中的（轻叹）（低声）（停顿）情绪，不念括号文字"
              className="flex min-h-[40px] items-center gap-1.5 rounded-xl px-2.5 text-xs font-medium whitespace-nowrap transition-colors active:scale-[0.98]"
              style={{
                backgroundColor: settings.scriptMode ? 'var(--accent-soft)' : 'var(--bg-surface)',
                color: settings.scriptMode ? 'var(--accent)' : 'var(--text-secondary)',
                border: settings.scriptMode
                  ? '1px solid var(--bg-highlight-ring)'
                  : '1px solid transparent',
              }}
            >
              <Drama className="h-3.5 w-3.5 shrink-0" />
              <span>剧本{settings.scriptMode ? '开' : '关'}</span>
            </button>

            <PWAInstallControl compact />

            <button
              type="button"
              onClick={() => setImportSheetOpen(true)}
              aria-label="导入文字"
              className="flex min-h-[40px] min-w-[40px] items-center justify-center rounded-xl transition-colors sm:px-3"
              style={{
                backgroundColor: 'var(--bg-surface)',
                color: 'var(--text-primary)',
              }}
            >
              <Plus className="h-4 w-4 shrink-0" />
              <span className="ml-1.5 hidden text-xs font-medium whitespace-nowrap sm:inline">
                导入文字
              </span>
            </button>

            <button
              type="button"
              onClick={() => setPureMode(true)}
              aria-label="进入纯净阅读模式"
              title="纯净阅读模式（点击正文可随时恢复工具栏）"
              className="flex min-h-[40px] min-w-[40px] items-center justify-center rounded-xl transition-colors"
              style={{color: 'var(--text-secondary)'}}
            >
              <EyeOff className="h-4 w-4" />
            </button>
          </div>
        </div>
      </header>

      {/* =====================================================================
          Main Workspace: Desktop 2-Column Editorial Studio / Mobile Full Canvas
         ===================================================================== */}
      <div className="mx-auto flex w-full max-w-7xl flex-1 pt-[54px]">
        {/* Desktop Quiet Left Sidebar */}
        <aside
          className="hidden shrink-0 transition-all duration-200 lg:block"
          style={{
            width: pureMode ? '0px' : '300px',
            opacity: pureMode ? 0 : 1,
            overflow: 'hidden',
            borderRight: pureMode ? 'none' : '1px solid var(--border-subtle)',
          }}
        >
          <div className="sticky top-[54px] h-[calc(100dvh-54px)] w-[300px] p-5">
            <BookshelfPanel
              books={books}
              activeBookId={activeBook.id}
              playbackRate={settings.playbackRate}
              onSelectBook={handleSelectBook}
              onJumpToBookmark={handleJumpToBookmark}
              onDeleteBook={handleDeleteBook}
              onOpenImport={() => setImportSheetOpen(true)}
            />
          </div>
        </aside>

        {/* Central Pure Reading Canvas */}
        <main className="flex-1 px-5 pt-6 pb-36 sm:px-10 sm:pt-10 md:px-16">
          <article className="mx-auto max-w-[66ch]">
            {/* Book Header */}
            <header className="mb-8">
              <div className="flex items-start justify-between gap-4">
                <h1
                  className="text-2xl leading-snug font-semibold tracking-tight sm:text-3xl"
                  style={{
                    fontFamily: 'var(--reader-font-family)',
                    textWrap: 'balance',
                  }}
                >
                  {activeBook.title}
                </h1>

                <button
                  type="button"
                  onClick={() => handleToggleBookmark(audio.activeParagraph)}
                  aria-label={isCurrentBookmarked ? '取消当前段落书签' : '为当前段落添加书签'}
                  className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-full transition-colors"
                  style={{
                    backgroundColor: isCurrentBookmarked ? 'var(--accent-soft)' : 'transparent',
                    color: isCurrentBookmarked ? 'var(--accent)' : 'var(--text-muted)',
                  }}
                >
                  <Bookmark
                    className="h-5 w-5"
                    fill={isCurrentBookmarked ? 'currentColor' : 'none'}
                  />
                </button>
              </div>

              {/* Clean unboxed editorial metadata */}
              <div
                className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs"
                style={{color: 'var(--text-muted)'}}
              >
                <span>{activeBook.author}</span>
                <span aria-hidden="true">·</span>
                <span>{activeBook.dialect === 'cantonese' ? '粤语读物' : '普通话读物'}</span>
                <span aria-hidden="true">·</span>
                <span className="tabular-nums">{activeBook.charCount.toLocaleString()} 字</span>
                <span aria-hidden="true">·</span>
                <span className="tabular-nums">约听 {estMinutes} 分钟</span>
                {settings.scriptMode && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span style={{color: 'var(--accent)'}}>剧本情绪演绎已开启</span>
                  </>
                )}
              </div>

              {/* 1-tap Dialect Match Suggestion */}
              {dialectMismatch && !pureMode && (
                <div
                  className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl px-3.5 py-2.5 text-xs"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    border: '1px solid var(--border-subtle)',
                  }}
                >
                  <span style={{color: 'var(--text-secondary)'}}>
                    当前文章为{activeBook.dialect === 'cantonese' ? '粤语' : '普通话'}，推荐切换对应女声朗读
                  </span>
                  <button
                    type="button"
                    onClick={() => updateSettings({voiceId: recommendedVoiceForBook.id})}
                    className="flex min-h-[34px] items-center gap-1 rounded-lg px-2.5 font-medium whitespace-nowrap"
                    style={{
                      backgroundColor: 'var(--accent)',
                      color: 'var(--accent-fg)',
                    }}
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    <span>切换为 {recommendedVoiceForBook.label}</span>
                  </button>
                </div>
              )}

              <div
                className="mt-6 h-px w-full"
                style={{backgroundColor: 'var(--border-subtle)'}}
              />
            </header>

            {/* Error Banner (No speechSynthesis fallback — clear retry & voice config recovery) */}
            {audio.error && (
              <div
                role="alert"
                className="mb-6 flex flex-col gap-3 rounded-2xl p-4 text-xs sm:flex-row sm:items-center sm:justify-between"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  border: '1px solid var(--border-strong)',
                  color: 'var(--text-primary)',
                }}
              >
                <span className="leading-relaxed">{audio.error}</span>
                <div className="flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      audio.unlockAudioForIOS();
                      void audio.playParagraph(audio.activeParagraph);
                    }}
                    className="flex min-h-[38px] items-center gap-1 rounded-lg px-3 font-medium whitespace-nowrap"
                    style={{
                      backgroundColor: 'var(--accent)',
                      color: 'var(--accent-fg)',
                    }}
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>重试合成</span>
                  </button>
                  {usingGptSovits ? (
                    <button
                      type="button"
                      onClick={() => {
                        updateSettings({ttsMode: 'gemini'});
                        audio.clearError();
                      }}
                      className="min-h-[38px] rounded-lg px-3 font-medium whitespace-nowrap"
                      style={{
                        backgroundColor: 'var(--bg-elevated)',
                        border: '1px solid var(--border-subtle)',
                        color: 'var(--text-secondary)',
                      }}
                    >
                      切回 Gemini 直连
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setVoiceSheetOpen(true)}
                      className="min-h-[38px] rounded-lg px-3 font-medium whitespace-nowrap"
                      style={{
                        backgroundColor: 'var(--bg-elevated)',
                        border: '1px solid var(--border-subtle)',
                        color: 'var(--text-secondary)',
                      }}
                    >
                      打开语音设置
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Reading Paragraphs */}
            <div className="space-y-4">
              {activeBook.paragraphs.map((para, idx) => {
                const isSelected = idx === audio.activeParagraph;
                const isActivelyReading =
                  isSelected && (audio.status === 'playing' || audio.status === 'loading');
                const isBookmarked = activeBook.bookmarks.includes(idx);
                const parsed = settings.scriptMode ? parseScreenplayParagraph(para) : null;

                return (
                  <div
                    key={`${activeBook.id}-${idx}`}
                    ref={(el) => {
                      paragraphRefs.current[idx] = el;
                    }}
                    onClick={() => handleParagraphClick(idx)}
                    className="group relative cursor-pointer rounded-2xl px-3.5 py-3 transition-colors duration-200 sm:px-4"
                    style={{
                      backgroundColor: isSelected ? 'var(--bg-highlight)' : 'transparent',
                      border: isSelected
                        ? '1px solid var(--bg-highlight-ring)'
                        : '1px solid transparent',
                    }}
                  >
                    {/* Subtle inline action bar for the currently focused paragraph */}
                    {isSelected && !pureMode && (
                      <div
                        className="mb-2 flex items-center justify-between gap-2 text-xs"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              audio.unlockAudioForIOS();
                              if (isActivelyReading) {
                                audio.togglePlayPause();
                              } else {
                                void audio.playParagraph(idx);
                              }
                            }}
                            className="flex min-h-[32px] items-center gap-1.5 rounded-lg px-2.5 font-medium whitespace-nowrap transition-opacity hover:opacity-90"
                            style={{
                              backgroundColor: 'var(--accent)',
                              color: 'var(--accent-fg)',
                            }}
                          >
                            {audio.status === 'loading' ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : audio.status === 'playing' ? (
                              <Pause className="h-3.5 w-3.5" />
                            ) : (
                              <Play className="h-3.5 w-3.5" />
                            )}
                            <span>
                              {audio.status === 'loading'
                                ? usingGptSovits
                                  ? 'GPT-SoVITS 合成中…'
                                  : 'Gemini 合成中…'
                                : audio.status === 'playing'
                                  ? '正在朗读'
                                  : '从本段朗读'}
                            </span>
                          </button>

                          <span
                            className="tabular-nums text-[11px]"
                            style={{color: 'var(--text-muted)'}}
                          >
                            第 {idx + 1} / {totalParagraphs} 段
                          </span>
                        </div>

                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => handleToggleBookmark(idx)}
                            aria-label="切换书签"
                            className="flex min-h-[34px] min-w-[34px] items-center justify-center rounded-lg transition-colors"
                            style={{
                              color: isBookmarked ? 'var(--accent)' : 'var(--text-muted)',
                            }}
                          >
                            <Bookmark
                              className="h-3.5 w-3.5"
                              fill={isBookmarked ? 'currentColor' : 'none'}
                            />
                          </button>

                          <button
                            type="button"
                            onClick={() => void audio.exportCurrentAudio()}
                            disabled={audio.isExporting}
                            aria-label="下载本段音频"
                            title="导出本段 WAV 女声音频离线收听"
                            className="flex min-h-[34px] min-w-[34px] items-center justify-center rounded-lg transition-colors disabled:opacity-40"
                            style={{color: 'var(--text-muted)'}}
                          >
                            {audio.isExporting ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Download className="h-3.5 w-3.5" />
                            )}
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Paragraph Prose (visually softens parenthetical cues in Screenplay Mode) */}
                    <p
                      className="reader-prose"
                      style={{
                        color: 'var(--text-primary)',
                        opacity: audio.status === 'playing' && !isSelected ? 0.72 : 1,
                        transition: 'opacity 200ms ease',
                      }}
                    >
                      {parsed && parsed.hasCues
                        ? parsed.segments.map((seg, sIdx) =>
                            seg.isCue ? (
                              <span
                                key={sIdx}
                                className="italic"
                                style={{
                                  color: 'var(--text-muted)',
                                  fontSize: '0.88em',
                                }}
                                title="剧本情绪提示：朗读时将转化为语气与停顿，不念出字面"
                              >
                                {seg.text}
                              </span>
                            ) : (
                              <React.Fragment key={sIdx}>{seg.text}</React.Fragment>
                            ),
                          )
                        : para}
                    </p>
                  </div>
                );
              })}
            </div>

            {/* Quiet end-of-chapter ornament */}
            <footer
              className="mt-14 pt-6 text-center text-xs"
              style={{
                borderTop: '1px solid var(--border-subtle)',
                color: 'var(--text-muted)',
              }}
            >
              <p>全篇完 · 轻点当前段落可随时切换纯净阅读模式</p>
            </footer>
          </article>
        </main>
      </div>

      {/* =====================================================================
          Pure Mode Subtle Exit Strip & Ultra-Thin Reading Progress Bar
         ===================================================================== */}
      {pureMode && (
        <div className="pb-safe fixed right-0 bottom-0 left-0 z-30 flex flex-col items-center">
          <button
            type="button"
            onClick={() => setPureMode(false)}
            className="mb-3 flex min-h-[40px] items-center gap-1.5 rounded-full px-4 text-xs font-medium backdrop-blur-md transition-opacity hover:opacity-100"
            style={{
              backgroundColor: 'var(--bg-glass)',
              border: '1px solid var(--border-subtle)',
              color: 'var(--text-secondary)',
              boxShadow: 'var(--shadow-soft)',
            }}
          >
            <Eye className="h-3.5 w-3.5" />
            <span>显示控制栏</span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">{progressPct}%</span>
          </button>
          <div className="h-0.5 w-full" style={{backgroundColor: 'var(--border-subtle)'}}>
            <div
              className="h-full transition-all duration-300"
              style={{
                width: `${progressPct}%`,
                backgroundColor: 'var(--accent)',
              }}
            />
          </div>
        </div>
      )}

      {/* =====================================================================
          Bottom Floating Acoustic Control Dock (Thumb-Zone Ergonomics)
         ===================================================================== */}
      <div
        className="pb-safe fixed right-0 bottom-0 left-0 z-30 backdrop-blur-md transition-all duration-200"
        style={{
          backgroundColor: 'var(--bg-glass)',
          borderTop: '1px solid var(--border-subtle)',
          transform: pureMode ? 'translateY(105%)' : 'translateY(0)',
          opacity: pureMode ? 0 : 1,
          pointerEvents: pureMode ? 'none' : 'auto',
        }}
      >
        {/* Ultra-thin top progress hairline */}
        <div className="h-[2px] w-full" style={{backgroundColor: 'var(--border-subtle)'}}>
          <div
            className="h-full transition-all duration-300"
            style={{width: `${progressPct}%`, backgroundColor: 'var(--accent)'}}
          />
        </div>

        <div className="mx-auto flex h-[64px] max-w-4xl items-center justify-between gap-2 px-3 sm:px-6">
          {/* Left: Voice Picker Trigger */}
          <button
            type="button"
            onClick={() => setVoiceSheetOpen(true)}
            className="flex min-h-[44px] min-w-0 max-w-[38%] items-center gap-2 rounded-xl px-2.5 text-left transition-colors active:scale-[0.98] sm:max-w-[230px]"
            style={{
              backgroundColor: 'var(--bg-surface)',
              border: '1px solid var(--border-subtle)',
            }}
          >
            {audio.status === 'playing' ? (
              <div className="flex h-4 w-4 shrink-0 items-center justify-center gap-[2px]">
                <span
                  className="voice-bar h-3 w-[2.5px] rounded-full"
                  style={{backgroundColor: 'var(--accent)', animationDelay: '0ms'}}
                />
                <span
                  className="voice-bar h-4 w-[2.5px] rounded-full"
                  style={{backgroundColor: 'var(--accent)', animationDelay: '180ms'}}
                />
                <span
                  className="voice-bar h-2.5 w-[2.5px] rounded-full"
                  style={{backgroundColor: 'var(--accent)', animationDelay: '340ms'}}
                />
              </div>
            ) : (
              <Headphones className="h-4 w-4 shrink-0" style={{color: 'var(--accent)'}} />
            )}

            <div className="min-w-0">
              <div className="truncate text-xs font-semibold leading-tight">
                {usingGptSovits
                  ? '本地 GPT-SoVITS'
                  : `${activeVoice.name} · ${settings.geminiDirect.prebuiltVoice}`}
              </div>
              <div
                className="truncate text-[10px] leading-tight"
                style={{color: 'var(--text-muted)'}}
              >
                {usingGptSovits
                  ? settings.customLocalTts.endpointUrl.trim()
                    ? '自定义 /tts 直连'
                    : '未配置接口地址'
                  : settings.geminiDirect.apiKey.trim()
                    ? `Gemini 直连 · ${activeVoice.dialect === 'cantonese' ? '粤语' : '普通话'}`
                    : '点击填入 Gemini Key'}
              </div>
            </div>
          </button>

          {/* Center: Transport Controls */}
          <div className="flex items-center gap-1 sm:gap-2">
            <button
              type="button"
              onClick={audio.prevParagraph}
              disabled={audio.activeParagraph <= 0}
              aria-label="上一段"
              className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full transition-opacity disabled:opacity-35"
              style={{color: 'var(--text-primary)'}}
            >
              <SkipBack className="h-5 w-5" />
            </button>

            <button
              type="button"
              onClick={audio.togglePlayPause}
              aria-label={audio.status === 'playing' ? '暂停朗读' : '开始朗读'}
              className="flex h-[48px] w-[48px] items-center justify-center rounded-full shadow-md transition-transform active:scale-95"
              style={{
                backgroundColor: 'var(--accent)',
                color: 'var(--accent-fg)',
              }}
            >
              {audio.status === 'loading' ? (
                <Loader2 className="h-5 w-5 animate-spin" />
              ) : audio.status === 'playing' ? (
                <Pause className="h-5 w-5" />
              ) : (
                <Play className="ml-0.5 h-5 w-5" />
              )}
            </button>

            <button
              type="button"
              onClick={audio.nextParagraph}
              disabled={audio.activeParagraph >= activeBook.paragraphs.length - 1}
              aria-label="下一段"
              className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full transition-opacity disabled:opacity-35"
              style={{color: 'var(--text-primary)'}}
            >
              <SkipForward className="h-5 w-5" />
            </button>
          </div>

          {/* Right: Speed / Sleep badge & Typography-EyeCare Trigger */}
          <div className="flex items-center gap-1 sm:gap-1.5">
            <button
              type="button"
              onClick={() => setVoiceSheetOpen(true)}
              aria-label="调整语速与定时"
              className="hidden min-h-[44px] items-center rounded-xl px-2.5 text-xs font-medium tabular-nums sm:flex"
              style={{
                backgroundColor: 'var(--bg-surface)',
                color: 'var(--text-secondary)',
              }}
            >
              {settings.playbackRate}x
              {audio.sleepMinutesRemaining !== null && ` · ${audio.sleepMinutesRemaining}分`}
            </button>

            <button
              type="button"
              onClick={() => setTypographySheetOpen(true)}
              aria-label="字体与护眼配色设置"
              className="flex min-h-[44px] min-w-[44px] items-center justify-center gap-1 rounded-xl px-2.5 text-xs font-semibold transition-colors active:scale-[0.98]"
              style={{
                backgroundColor: 'var(--bg-surface)',
                border: '1px solid var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            >
              <TypeIcon className="h-4 w-4" />
              <span className="hidden whitespace-nowrap sm:inline">字体配色</span>
            </button>
          </div>
        </div>
      </div>

      {/* =====================================================================
          Mobile Bookshelf Drawer & Settings Bottom Sheets
         ===================================================================== */}
      <BottomSheet
        open={shelfOpen}
        onClose={() => setShelfOpen(false)}
        title="我的书架"
        subtitle="支持剧本情绪朗读、普通话与粤语读物、进度自动保存"
      >
        <BookshelfPanel
          books={books}
          activeBookId={activeBook.id}
          playbackRate={settings.playbackRate}
          onSelectBook={handleSelectBook}
          onJumpToBookmark={handleJumpToBookmark}
          onDeleteBook={handleDeleteBook}
          onOpenImport={() => {
            setShelfOpen(false);
            setImportSheetOpen(true);
          }}
        />
      </BottomSheet>

      <TypographySheet
        open={typographySheetOpen}
        settings={settings}
        onUpdate={updateSettings}
        onClose={() => setTypographySheetOpen(false)}
      />

      <VoiceSheet
        open={voiceSheetOpen}
        settings={settings}
        sleepMinutesRemaining={audio.sleepMinutesRemaining}
        previewingVoiceId={audio.previewingVoiceId}
        onUpdate={updateSettings}
        onPreviewVoice={(id) => void audio.previewVoice(id)}
        onSetSleepTimer={audio.setSleepTimer}
        onClose={() => setVoiceSheetOpen(false)}
      />

      <ImportSheet
        open={importSheetOpen}
        onUnlockAudio={audio.unlockAudioForIOS}
        onImport={handleImportBook}
        onClose={() => setImportSheetOpen(false)}
      />
    </div>
  );
}
