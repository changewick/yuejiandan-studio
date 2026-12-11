import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  Bookmark,
  BookOpen,
  ChevronUp,
  Download,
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
  SlidersHorizontal,
} from 'lucide-react';
import {BottomSheet} from './components/BottomSheet';
import {BookshelfPanel} from './components/BookshelfPanel';
import {OfflineIndicator} from './components/IOSInstallModal';
import {ImportSheet} from './components/ImportSheet';
import {SettingsSheet, type SettingsTab} from './components/SettingsSheet';
import {VoiceSheet} from './components/VoiceSheet';
import {EYE_CARE_THEMES, READER_FONTS} from './data/voices';
import {type PlaybackStatus, useAudioReader} from './hooks/useAudioReader';
import type {BookDocument, ReaderSettings} from './types/reader';
import {parseScreenplayParagraph} from './utils/scriptParser';
import {
  loadActiveBookId,
  loadBooks,
  loadProgressMap,
  loadSettings,
  saveActiveBookId,
  saveBooks,
  saveProgressMap,
  saveSettings,
} from './utils/storage';
import {estimateListeningMinutes} from './utils/textParser';

const LONG_BOOK_WINDOW_THRESHOLD = 50;
const WINDOW_BACKWARD_PAD = 25;
const WINDOW_FORWARD_PAD = 40;
const WINDOW_EXPAND_STEP = 40;

interface ParagraphItemProps {
  index: number;
  text: string;
  totalParagraphs: number;
  isSelected: boolean;
  status: PlaybackStatus;
  isBookmarked: boolean;
  isExporting: boolean;
  scriptMode: boolean;
  showControls: boolean;
  setRef: (index: number, el: HTMLDivElement | null) => void;
  onParagraphClick: (index: number) => void;
  onPlayOrPause: (index: number) => void;
  onToggleBookmark: (index: number) => void;
  onExportAudio: () => void;
}

const ParagraphItem = React.memo<ParagraphItemProps>(
  ({
    index,
    text,
    totalParagraphs,
    isSelected,
    status,
    isBookmarked,
    isExporting,
    scriptMode,
    showControls,
    setRef,
    onParagraphClick,
    onPlayOrPause,
    onToggleBookmark,
    onExportAudio,
  }) => {
    const handleRef = useCallback(
      (el: HTMLDivElement | null) => {
        setRef(index, el);
      },
      [index, setRef],
    );

    const parsed = useMemo(
      () => (scriptMode ? parseScreenplayParagraph(text) : null),
      [scriptMode, text],
    );

    const isActivelyReading = isSelected && (status === 'playing' || status === 'loading');

    return (
      <div
        ref={handleRef}
        onClick={() => onParagraphClick(index)}
        className="reader-paragraph-item group relative cursor-pointer rounded-2xl px-3.5 py-2.5 sm:px-4"
        style={{
          backgroundColor: isSelected ? 'var(--bg-highlight)' : 'transparent',
          border: isSelected
            ? '1px solid var(--bg-highlight-ring)'
            : '1px solid transparent',
        }}
      >
        {/* Minimal 1-line micro-bar shown only on the currently selected paragraph */}
        {isSelected && showControls && (
          <div
            className="mb-2 flex items-center justify-between gap-2 text-xs"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => onPlayOrPause(index)}
                className="flex min-h-[30px] items-center gap-1.5 rounded-lg px-2.5 font-medium whitespace-nowrap active:opacity-90"
                style={{
                  backgroundColor: 'var(--accent)',
                  color: 'var(--accent-fg)',
                }}
              >
                {status === 'loading' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : status === 'playing' ? (
                  <Pause className="h-3.5 w-3.5" />
                ) : (
                  <Play className="h-3.5 w-3.5" />
                )}
                <span>
                  {status === 'loading'
                    ? '合成中…'
                    : isActivelyReading
                      ? '暂停'
                      : '朗读此段'}
                </span>
              </button>

              <span className="tabular-nums text-[11px]" style={{color: 'var(--text-muted)'}}>
                第 {index + 1} / {totalParagraphs} 段
              </span>
            </div>

            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => onToggleBookmark(index)}
                aria-label={isBookmarked ? '取消书签' : '添加书签'}
                className="flex min-h-[32px] min-w-[32px] items-center justify-center rounded-lg"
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
                onClick={onExportAudio}
                disabled={isExporting}
                aria-label="下载本段音频"
                title="下载本段音频"
                className="flex min-h-[32px] min-w-[32px] items-center justify-center rounded-lg disabled:opacity-40"
                style={{color: 'var(--text-muted)'}}
              >
                {isExporting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Download className="h-3.5 w-3.5" />
                )}
              </button>
            </div>
          </div>
        )}

        <p
          className="reader-prose"
          style={{
            color: 'var(--text-primary)',
            opacity: status === 'playing' && !isSelected ? 0.75 : 1,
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
                  >
                    {seg.text}
                  </span>
                ) : (
                  <React.Fragment key={sIdx}>{seg.text}</React.Fragment>
                ),
              )
            : text}
        </p>
      </div>
    );
  },
);

export default function App() {
  const [books, setBooks] = useState<BookDocument[]>(() => loadBooks());
  const [activeBookId, setActiveBookId] = useState<string>(() => loadActiveBookId(books));
  const [progressMap, setProgressMap] = useState<Record<string, number>>(() => loadProgressMap());
  const [settings, setSettings] = useState<ReaderSettings>(() => loadSettings());

  // Pure reading mode hides top header and bottom dock for zero-distraction reading
  const [pureMode, setPureMode] = useState(false);

  // Clean bottom sheets
  const [shelfOpen, setShelfOpen] = useState(false);
  const [voiceSheetOpen, setVoiceSheetOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsTab>('appearance');
  const [importSheetOpen, setImportSheetOpen] = useState(false);

  const paragraphRefs = useRef<Record<number, HTMLDivElement | null>>({});
  const loadMoreSentinelRef = useRef<HTMLDivElement | null>(null);
  const booksMountedRef = useRef(false);
  const progressMountedRef = useRef(false);

  const activeBook = useMemo(
    () => books.find((b) => b.id === activeBookId) ?? books[0],
    [books, activeBookId],
  );

  const initialParagraphForActiveBook = useMemo(() => {
    const p = progressMap[activeBook.id] ?? activeBook.lastParagraphIndex ?? 0;
    return Math.min(Math.max(0, p), Math.max(0, activeBook.paragraphs.length - 1));
  }, [activeBook.id, activeBook.lastParagraphIndex, activeBook.paragraphs.length, progressMap]);

  // Windowed range for long texts (5,000+ chars) so mobile Safari keeps 60fps
  const [windowRange, setWindowRange] = useState<{start: number; end: number}>(() => {
    const total = activeBook.paragraphs.length;
    if (total <= LONG_BOOK_WINDOW_THRESHOLD) {
      return {start: 0, end: total};
    }
    const start = Math.max(0, initialParagraphForActiveBook - WINDOW_BACKWARD_PAD);
    const end = Math.min(total, start + WINDOW_BACKWARD_PAD + WINDOW_FORWARD_PAD);
    return {start, end};
  });

  const usingGptSovits = settings.ttsMode === 'gptsovits';
  const activeGeminiVoiceName =
    settings.geminiDirect.voiceDisplayName || settings.geminiDirect.prebuiltVoice;
  const needsEngineConfig = usingGptSovits
    ? settings.customLocalTts.endpointUrl.trim().length === 0
    : settings.geminiDirect.apiKey.trim().length === 0;

  // Persist books only when books array itself changes (import / delete / bookmark)
  useEffect(() => {
    if (!booksMountedRef.current) {
      booksMountedRef.current = true;
      return;
    }
    saveBooks(books);
  }, [books]);

  // Persist lightweight reading progress map debounced (never serializes 5,000-char book bodies!)
  useEffect(() => {
    if (!progressMountedRef.current) {
      progressMountedRef.current = true;
      return;
    }
    const timer = window.setTimeout(() => {
      saveProgressMap(progressMap);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [progressMap]);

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
      setProgressMap((prev) => {
        if (prev[activeBook.id] === paragraphIndex) return prev;
        return {...prev, [activeBook.id]: paragraphIndex};
      });
    },
    [activeBook.id],
  );

  const audio = useAudioReader({
    book: activeBook,
    initialParagraphIndex: initialParagraphForActiveBook,
    settings,
    onParagraphChange: handleParagraphProgress,
  });

  // Reset rendered window cleanly when switching books
  const prevBookForWindowRef = useRef(activeBook.id);
  useEffect(() => {
    if (prevBookForWindowRef.current !== activeBook.id) {
      prevBookForWindowRef.current = activeBook.id;
      paragraphRefs.current = {};
      const total = activeBook.paragraphs.length;
      if (total <= LONG_BOOK_WINDOW_THRESHOLD) {
        setWindowRange({start: 0, end: total});
      } else {
        const start = Math.max(0, initialParagraphForActiveBook - WINDOW_BACKWARD_PAD);
        const end = Math.min(total, start + WINDOW_BACKWARD_PAD + WINDOW_FORWARD_PAD);
        setWindowRange({start, end});
      }
    }
  }, [activeBook.id, activeBook.paragraphs.length, initialParagraphForActiveBook]);

  // Keep rendered window covering activeParagraph when advancing or jumping via bookmark
  useEffect(() => {
    const total = activeBook.paragraphs.length;
    if (total <= LONG_BOOK_WINDOW_THRESHOLD) {
      if (windowRange.start !== 0 || windowRange.end !== total) {
        setWindowRange({start: 0, end: total});
      }
      return;
    }

    if (
      audio.activeParagraph < windowRange.start ||
      audio.activeParagraph >= windowRange.end - 4
    ) {
      setWindowRange((prev) => {
        const nextStart =
          audio.activeParagraph < prev.start
            ? Math.max(0, audio.activeParagraph - WINDOW_BACKWARD_PAD)
            : prev.start;
        const nextEnd = Math.min(
          total,
          Math.max(prev.end, audio.activeParagraph + WINDOW_FORWARD_PAD),
        );
        if (nextStart === prev.start && nextEnd === prev.end) return prev;
        return {start: nextStart, end: nextEnd};
      });
    }
  }, [activeBook.paragraphs.length, audio.activeParagraph, windowRange.end, windowRange.start]);

  // Progressive forward expansion via IntersectionObserver when scrolling down long texts
  useEffect(() => {
    const sentinel = loadMoreSentinelRef.current;
    if (!sentinel) return;
    if (windowRange.end >= activeBook.paragraphs.length) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setWindowRange((prev) => ({
            ...prev,
            end: Math.min(activeBook.paragraphs.length, prev.end + WINDOW_EXPAND_STEP),
          }));
        }
      },
      {rootMargin: '400px 0px'},
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [activeBook.paragraphs.length, windowRange.end]);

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

  const openSettingsTab = useCallback((tab: SettingsTab) => {
    setSettingsInitialTab(tab);
    setSettingsOpen(true);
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

      if (nextScriptMode !== settings.scriptMode) {
        setSettings((prev) => ({...prev, scriptMode: nextScriptMode}));
      }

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
      window.requestAnimationFrame(() => {
        const targetEl = paragraphRefs.current[paragraphIndex];
        if (targetEl) {
          targetEl.scrollIntoView({behavior: 'smooth', block: 'center'});
        }
      });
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

  const handlePlayOrPauseParagraph = useCallback(
    (index: number) => {
      audio.unlockAudioForIOS();
      if (index === audio.activeParagraph && (audio.status === 'playing' || audio.status === 'loading')) {
        audio.togglePlayPause();
      } else {
        void audio.playParagraph(index);
      }
    },
    [audio],
  );

  const setParagraphRef = useCallback((index: number, el: HTMLDivElement | null) => {
    if (el) {
      paragraphRefs.current[index] = el;
    } else {
      delete paragraphRefs.current[index];
    }
  }, []);

  const bookmarkSet = useMemo(() => new Set(activeBook.bookmarks), [activeBook.bookmarks]);

  const totalParagraphs = Math.max(1, activeBook.paragraphs.length);
  const progressPct = Math.round(((audio.activeParagraph + 1) / totalParagraphs) * 100);
  const estMinutes = estimateListeningMinutes(activeBook.charCount, settings.playbackRate);
  const isCurrentBookmarked = bookmarkSet.has(audio.activeParagraph);
  const visibleParagraphs = useMemo(
    () => activeBook.paragraphs.slice(windowRange.start, windowRange.end),
    [activeBook.paragraphs, windowRange.start, windowRange.end],
  );

  const rateText = `${settings.playbackRate.toFixed(2).replace(/\.00$/, '.0')}x`;

  return (
    <div
      className="flex min-h-dvh w-full flex-col"
      style={{backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)'}}
    >
      <OfflineIndicator />

      {/* =====================================================================
          Top Navigation Bar — Clean 52px iOS-safe sticky header (3 clear actions)
         ===================================================================== */}
      <header
        className="pt-safe fixed top-0 right-0 left-0 z-30"
        style={{
          backgroundColor: 'var(--bg-glass)',
          borderBottom: '1px solid var(--border-subtle)',
          transform: pureMode ? 'translateY(-100%)' : 'translateY(0)',
          opacity: pureMode ? 0 : 1,
          pointerEvents: pureMode ? 'none' : 'auto',
        }}
      >
        <div className="mx-auto flex h-[52px] max-w-7xl items-center justify-between gap-2 px-3 sm:gap-3 sm:px-6">
          {/* Left: Mobile Bookshelf + Brand / Active Title */}
          <div className="flex min-w-0 items-center gap-1.5 sm:gap-2">
            <button
              type="button"
              onClick={() => setShelfOpen(true)}
              aria-label="打开书架"
              className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl lg:hidden"
              style={{color: 'var(--text-primary)'}}
            >
              <BookOpen className="h-5 w-5" />
            </button>
            <span
              className="truncate text-base font-semibold tracking-tight whitespace-nowrap"
              style={{fontFamily: 'var(--reader-font-family)'}}
            >
              清韵听书
            </span>
          </div>

          {/* Center: Active Book Title (tablet & desktop) */}
          <div className="hidden min-w-0 flex-1 justify-center md:flex">
            <span
              className="max-w-md truncate text-sm font-medium"
              style={{color: 'var(--text-secondary)'}}
            >
              {activeBook.title}
            </span>
          </div>

          {/* Right: Import CTA + Pure Reading Mode */}
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => setImportSheetOpen(true)}
              aria-label="导入文字"
              className="flex min-h-[38px] items-center gap-1 rounded-xl px-3 text-xs font-semibold whitespace-nowrap active:scale-[0.98]"
              style={{
                backgroundColor: 'var(--accent)',
                color: 'var(--accent-fg)',
              }}
            >
              <Plus className="h-3.5 w-3.5 shrink-0" />
              <span>导入</span>
            </button>

            <button
              type="button"
              onClick={() => setPureMode(true)}
              aria-label="进入纯净阅读模式"
              title="纯净阅读模式（点击正文可随时恢复控制栏）"
              className="flex min-h-[38px] min-w-[38px] items-center justify-center rounded-xl"
              style={{
                backgroundColor: 'var(--bg-surface)',
                color: 'var(--text-secondary)',
              }}
            >
              <EyeOff className="h-4 w-4" />
            </button>
          </div>
        </div>
      </header>

      {/* =====================================================================
          Main Workspace: Desktop 2-Column Studio / Mobile Full Reading Canvas
         ===================================================================== */}
      <div className="mx-auto flex w-full max-w-7xl flex-1 pt-[52px]">
        {/* Desktop Quiet Left Sidebar */}
        <aside
          className="hidden shrink-0 lg:block"
          style={{
            width: pureMode ? '0px' : '300px',
            opacity: pureMode ? 0 : 1,
            overflow: 'hidden',
            borderRight: pureMode ? 'none' : '1px solid var(--border-subtle)',
          }}
        >
          <div className="sticky top-[52px] h-[calc(100dvh-52px)] w-[300px] p-5">
            <BookshelfPanel
              books={books}
              activeBookId={activeBook.id}
              progressMap={progressMap}
              playbackRate={settings.playbackRate}
              onSelectBook={handleSelectBook}
              onJumpToBookmark={handleJumpToBookmark}
              onDeleteBook={handleDeleteBook}
              onOpenImport={() => setImportSheetOpen(true)}
            />
          </div>
        </aside>

        {/* Central Pure Reading Canvas */}
        <main className="flex-1 px-5 pt-5 pb-36 sm:px-10 sm:pt-8 md:px-16">
          <article className="mx-auto max-w-[66ch]">
            {/* Book Header */}
            <header className="mb-6">
              <div className="flex items-start justify-between gap-4">
                <h1
                  className="text-2xl leading-snug font-semibold tracking-tight sm:text-3xl"
                  style={{
                    fontFamily: 'var(--reader-font-family)',
                  }}
                >
                  {activeBook.title}
                </h1>

                <button
                  type="button"
                  onClick={() => handleToggleBookmark(audio.activeParagraph)}
                  aria-label={isCurrentBookmarked ? '取消当前段落书签' : '为当前段落添加书签'}
                  className="flex min-h-[42px] min-w-[42px] shrink-0 items-center justify-center rounded-full"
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

              <div
                className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs"
                style={{color: 'var(--text-muted)'}}
              >
                <span className="tabular-nums">{activeBook.charCount.toLocaleString()} 字</span>
                <span aria-hidden="true">·</span>
                <span className="tabular-nums">约听 {estMinutes} 分钟</span>
                <span aria-hidden="true">·</span>
                <span className="tabular-nums">
                  {audio.activeParagraph + 1} / {totalParagraphs} 段
                </span>
                {settings.scriptMode && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span style={{color: 'var(--accent)'}}>剧本演绎开</span>
                  </>
                )}
              </div>

              {/* Clear First-Run Setup Banner if API Key / Local Endpoint is missing */}
              {needsEngineConfig && !pureMode && (
                <div
                  className="mt-4 flex flex-wrap items-center justify-between gap-2.5 rounded-2xl px-4 py-3 text-xs"
                  style={{
                    backgroundColor: 'var(--accent-soft)',
                    border: '1px solid var(--bg-highlight-ring)',
                  }}
                >
                  <div className="min-w-0 leading-relaxed" style={{color: 'var(--text-primary)'}}>
                    {usingGptSovits
                      ? '还差一步：请填写本地 GPT-SoVITS 接口地址（/tts）即可开始朗读'
                      : '还差一步：填入你的免费 Gemini API Key（AIza...），即可试听女声与朗读'}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <button
                      type="button"
                      onClick={() => openSettingsTab('app')}
                      className="min-h-[34px] rounded-xl px-2.5 font-medium whitespace-nowrap"
                      style={{
                        backgroundColor: 'var(--bg-elevated)',
                        border: '1px solid var(--border-subtle)',
                        color: 'var(--text-secondary)',
                      }}
                    >
                      装到桌面
                    </button>
                    <button
                      type="button"
                      onClick={() => openSettingsTab('engine')}
                      className="min-h-[34px] rounded-xl px-3 font-semibold whitespace-nowrap"
                      style={{
                        backgroundColor: 'var(--accent)',
                        color: 'var(--accent-fg)',
                      }}
                    >
                      {usingGptSovits ? '填写地址' : '立即配置 Key'}
                    </button>
                  </div>
                </div>
              )}

              <div
                className="mt-5 h-px w-full"
                style={{backgroundColor: 'var(--border-subtle)'}}
              />
            </header>

            {/* Error Banner */}
            {audio.error && (
              <div
                role="alert"
                className="mb-5 flex flex-col gap-3 rounded-2xl p-4 text-xs sm:flex-row sm:items-center sm:justify-between"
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
                    className="flex min-h-[36px] items-center gap-1 rounded-lg px-3 font-medium whitespace-nowrap"
                    style={{
                      backgroundColor: 'var(--accent)',
                      color: 'var(--accent-fg)',
                    }}
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>重试</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => openSettingsTab('engine')}
                    className="min-h-[36px] rounded-lg px-3 font-medium whitespace-nowrap"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      border: '1px solid var(--border-subtle)',
                      color: 'var(--text-secondary)',
                    }}
                  >
                    检查设置
                  </button>
                </div>
              </div>
            )}

            {/* Backward window expand control for long texts */}
            {windowRange.start > 0 && (
              <div className="mb-4 flex justify-center">
                <button
                  type="button"
                  onClick={() =>
                    setWindowRange((prev) => ({
                      ...prev,
                      start: Math.max(0, prev.start - WINDOW_EXPAND_STEP),
                    }))
                  }
                  className="flex min-h-[38px] items-center gap-1.5 rounded-full px-4 text-xs font-medium"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    border: '1px solid var(--border-subtle)',
                    color: 'var(--text-secondary)',
                  }}
                >
                  <ChevronUp className="h-3.5 w-3.5" />
                  <span>加载前面段落（还有 {windowRange.start} 段）</span>
                </button>
              </div>
            )}

            {/* Windowed Memoized Paragraphs */}
            <div className="space-y-3">
              {visibleParagraphs.map((para, offset) => {
                const idx = windowRange.start + offset;
                return (
                  <ParagraphItem
                    key={`${activeBook.id}-${idx}`}
                    index={idx}
                    text={para}
                    totalParagraphs={totalParagraphs}
                    isSelected={idx === audio.activeParagraph}
                    status={idx === audio.activeParagraph ? audio.status : 'idle'}
                    isBookmarked={bookmarkSet.has(idx)}
                    isExporting={audio.isExporting}
                    scriptMode={settings.scriptMode}
                    showControls={!pureMode}
                    setRef={setParagraphRef}
                    onParagraphClick={handleParagraphClick}
                    onPlayOrPause={handlePlayOrPauseParagraph}
                    onToggleBookmark={handleToggleBookmark}
                    onExportAudio={() => void audio.exportCurrentAudio()}
                  />
                );
              })}
            </div>

            {/* Progressive forward sentinel & button for long texts */}
            {windowRange.end < activeBook.paragraphs.length && (
              <div ref={loadMoreSentinelRef} className="mt-6 flex justify-center">
                <button
                  type="button"
                  onClick={() =>
                    setWindowRange((prev) => ({
                      ...prev,
                      end: Math.min(activeBook.paragraphs.length, prev.end + WINDOW_EXPAND_STEP),
                    }))
                  }
                  className="min-h-[40px] rounded-full px-5 text-xs font-medium"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    border: '1px solid var(--border-subtle)',
                    color: 'var(--text-secondary)',
                  }}
                >
                  继续展开后文（还有 {activeBook.paragraphs.length - windowRange.end} 段）
                </button>
              </div>
            )}

            {/* Quiet end-of-chapter ornament */}
            {windowRange.end >= activeBook.paragraphs.length && (
              <footer
                className="mt-12 pt-6 text-center text-xs"
                style={{
                  borderTop: '1px solid var(--border-subtle)',
                  color: 'var(--text-muted)',
                }}
              >
                <p>全篇完 · 轻点当前段落可随时切换纯净阅读模式</p>
              </footer>
            )}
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
            className="mb-3 flex min-h-[40px] items-center gap-1.5 rounded-full px-4 text-xs font-medium"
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
              className="h-full"
              style={{
                width: `${progressPct}%`,
                backgroundColor: 'var(--accent)',
              }}
            />
          </div>
        </div>
      )}

      {/* =====================================================================
          Bottom Floating Acoustic Dock — Clean 3-Zone Thumb Ergonomics
          [ 换声 ]       [ 上一段  ▶  下一段 ]       [ 设置 ]
         ===================================================================== */}
      <div
        className="pb-safe fixed right-0 bottom-0 left-0 z-30"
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
            className="h-full"
            style={{width: `${progressPct}%`, backgroundColor: 'var(--accent)'}}
          />
        </div>

        <div className="mx-auto flex h-[64px] max-w-4xl items-center justify-between gap-2 px-3 sm:px-6">
          {/* Left: Voice Switcher Trigger (换声专区) */}
          <button
            type="button"
            onClick={() => setVoiceSheetOpen(true)}
            aria-label="切换声音与语速"
            className="flex min-h-[44px] min-w-0 max-w-[34%] items-center gap-2 rounded-xl px-2.5 text-left active:scale-[0.98] sm:max-w-[220px]"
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
                {usingGptSovits ? 'GPT-SoVITS' : activeGeminiVoiceName}
              </div>
              <div
                className="truncate text-[10px] leading-tight tabular-nums"
                style={{color: 'var(--text-muted)'}}
              >
                换声 · {rateText}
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
              className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full disabled:opacity-35"
              style={{color: 'var(--text-primary)'}}
            >
              <SkipBack className="h-5 w-5" />
            </button>

            <button
              type="button"
              onClick={audio.togglePlayPause}
              aria-label={audio.status === 'playing' ? '暂停朗读' : '开始朗读'}
              className="flex h-[48px] w-[48px] items-center justify-center rounded-full shadow-md active:scale-95"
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
              className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full disabled:opacity-35"
              style={{color: 'var(--text-primary)'}}
            >
              <SkipForward className="h-5 w-5" />
            </button>
          </div>

          {/* Right: Unified Settings Hub */}
          <button
            type="button"
            onClick={() => openSettingsTab(needsEngineConfig ? 'engine' : 'appearance')}
            aria-label="打开设置中心"
            className="flex min-h-[44px] min-w-[44px] items-center justify-center gap-1.5 rounded-xl px-3 text-xs font-semibold active:scale-[0.98]"
            style={{
              backgroundColor: 'var(--bg-surface)',
              border: '1px solid var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          >
            <SlidersHorizontal className="h-4 w-4 shrink-0" />
            <span className="whitespace-nowrap">设置</span>
          </button>
        </div>
      </div>

      {/* =====================================================================
          Drawers & Bottom Sheets
         ===================================================================== */}
      <BottomSheet
        open={shelfOpen}
        onClose={() => setShelfOpen(false)}
        title="我的书架"
        subtitle="长文秒切短段 · 阅读进度自动保存"
      >
        <BookshelfPanel
          books={books}
          activeBookId={activeBook.id}
          progressMap={progressMap}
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

      <VoiceSheet
        open={voiceSheetOpen}
        settings={settings}
        previewingVoiceId={audio.previewingVoiceId}
        onUpdate={updateSettings}
        onPreviewVoice={(id) => void audio.previewVoice(id)}
        onOpenEngineSettings={() => openSettingsTab('engine')}
        onClose={() => setVoiceSheetOpen(false)}
      />

      <SettingsSheet
        open={settingsOpen}
        initialTab={settingsInitialTab}
        settings={settings}
        sleepMinutesRemaining={audio.sleepMinutesRemaining}
        previewingVoiceId={audio.previewingVoiceId}
        onUpdate={updateSettings}
        onPreviewVoice={(id) => void audio.previewVoice(id)}
        onSetSleepTimer={audio.setSleepTimer}
        onClose={() => setSettingsOpen(false)}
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
