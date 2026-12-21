import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Eye,
  EyeOff,
  Headphones,
  Loader2,
  Pause,
  Play,
  Plus,
  Settings2,
  SkipBack,
  SkipForward,
  X,
  Zap,
} from 'lucide-react';
import {BottomSheet} from './components/BottomSheet';
import {BookshelfPanel} from './components/BookshelfPanel';
import {DevPerfPanel} from './components/DevPerfPanel';
import {OfflineIndicator} from './components/IOSInstallModal';
import {ImportSheet} from './components/ImportSheet';
import {ParagraphItem} from './components/ParagraphItem';
import {SettingsSheet, type SettingsTab} from './components/SettingsSheet';
import {VoiceSheet} from './components/VoiceSheet';
import {EYE_CARE_THEMES, READER_FONTS} from './data/voices';
import {isEngineConfigured, useAudioReader} from './hooks/useAudioReader';
import type {BookDocument, ReaderSettings} from './types/reader';
import {PERF_ENABLED, recordDomParagraphCount} from './utils/perfMonitor';
import {
  consumeLocalEndpointBinding,
  flushPendingLegacyMigration,
  hydrateBookParagraphs,
  loadActiveBookId,
  loadBooks,
  loadSettings,
  persistBookContent,
  removeBookContent,
  saveActiveBookId,
  saveBookProgressImmediate,
  saveBookProgressThrottled,
  saveBooksMeta,
  saveSettings,
} from './utils/storage';
import {estimateListeningMinutes} from './utils/textParser';

const WINDOW_MAX_SIZE = 66;
const WINDOW_HALF = 33;
const WINDOW_SHIFT_STEP = 28;
const USER_SCROLL_GRACE_MS = 4000;
const OFFICIAL_STANDALONE_URL = 'https://changewick.github.io/yuejiandan-studio/';

function computeCenteredWindow(centerIndex: number, total: number): {start: number; end: number} {
  if (total <= WINDOW_MAX_SIZE) {
    return {start: 0, end: total};
  }
  const start = Math.max(
    0,
    Math.min(centerIndex - WINDOW_HALF, total - WINDOW_MAX_SIZE),
  );
  return {start, end: Math.min(total, start + WINDOW_MAX_SIZE)};
}

export default function App() {
  const [books, setBooks] = useState<BookDocument[]>(() => loadBooks());
  const [activeBookId, setActiveBookId] = useState<string>(() => loadActiveBookId(books));
  const [settings, setSettings] = useState<ReaderSettings>(() => loadSettings());

  const [pureMode, setPureMode] = useState(false);
  const [shelfOpen, setShelfOpen] = useState(false);
  const [voiceSheetOpen, setVoiceSheetOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsTab>('engine');
  const [importSheetOpen, setImportSheetOpen] = useState(false);
  const [bindToast, setBindToast] = useState<string | null>(null);

  const [isHydratingBook, setIsHydratingBook] = useState(false);
  const [isInIframe] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    try {
      return window.self !== window.top;
    } catch {
      return true;
    }
  });
  const [isWeChatBrowser] = useState<boolean>(() => {
    if (typeof navigator === 'undefined') return false;
    return /MicroMessenger/i.test(navigator.userAgent);
  });
  const [dismissedIframeBanner, setDismissedIframeBanner] = useState(false);

  const paragraphRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const scrollAnchorRef = useRef<{index: number; top: number} | null>(null);
  const lastUserTouchAtRef = useRef<number>(0);
  const saveMetaTimerRef = useRef<number | null>(null);
  const saveSettingsTimerRef = useRef<number | null>(null);

  useEffect(() => {
    void flushPendingLegacyMigration();
    const bound = consumeLocalEndpointBinding(settings);
    if (bound) {
      setSettings(bound.nextSettings);
      setBindToast(bound.message);
      const timer = window.setTimeout(() => setBindToast(null), 5500);
      return () => window.clearTimeout(timer);
    }
    return undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const activeBook = useMemo(
    () => books.find((b) => b.id === activeBookId) ?? books[0],
    [books, activeBookId],
  );

  // Hydrate full paragraphs from IndexedDB when selecting an imported long book
  useEffect(() => {
    if (!activeBook || activeBook.contentLoaded) return;
    let cancelled = false;
    setIsHydratingBook(true);

    void hydrateBookParagraphs(activeBook.id).then((paragraphs) => {
      if (cancelled) return;
      setIsHydratingBook(false);
      if (paragraphs && paragraphs.length > 0) {
        setBooks((prev) =>
          prev.map((b) =>
            b.id === activeBook.id
              ? {
                  ...b,
                  paragraphs,
                  paragraphCount: paragraphs.length,
                  contentLoaded: true,
                }
              : b,
          ),
        );
      }
    });

    return () => {
      cancelled = true;
    };
  }, [activeBook]);

  // Apply eye-care theme & native reader typography tokens
  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute('data-theme', settings.theme);
    const themeMeta =
      EYE_CARE_THEMES.find((t) => t.id === settings.theme) ?? EYE_CARE_THEMES[0];
    if (themeMeta.isDark) {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    const fontMeta =
      READER_FONTS.find((f) => f.id === settings.font) ?? READER_FONTS[0];
    root.style.setProperty('--reader-font-family', fontMeta.family);
    root.style.setProperty('--reader-font-size', `${settings.fontSize}px`);
    root.style.setProperty('--reader-line-height', String(settings.lineHeight));

    const metaThemeTag = document.querySelector('meta[name="theme-color"]');
    if (metaThemeTag) {
      metaThemeTag.setAttribute('content', themeMeta.themeColor);
    }
  }, [settings.theme, settings.font, settings.fontSize, settings.lineHeight]);

  const booksRef = useRef(books);
  booksRef.current = books;
  const activeBookIdRef = useRef(activeBookId);
  activeBookIdRef.current = activeBookId;
  const liveProgressRef = useRef<Record<string, number>>({});

  // Debounced lightweight metadata persistence + immediate flush on page hide/exit
  useEffect(() => {
    if (saveMetaTimerRef.current !== null) {
      window.clearTimeout(saveMetaTimerRef.current);
    }
    saveMetaTimerRef.current = window.setTimeout(() => {
      saveMetaTimerRef.current = null;
      saveBooksMeta(booksRef.current, liveProgressRef.current);
    }, 350);

    return () => {
      if (saveMetaTimerRef.current !== null) {
        window.clearTimeout(saveMetaTimerRef.current);
        saveMetaTimerRef.current = null;
      }
    };
  }, [books]);

  useEffect(() => {
    const flushMeta = () => {
      if (saveMetaTimerRef.current !== null) {
        window.clearTimeout(saveMetaTimerRef.current);
        saveMetaTimerRef.current = null;
      }
      saveBooksMeta(booksRef.current, liveProgressRef.current);
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') flushMeta();
    };
    window.addEventListener('pagehide', flushMeta);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('pagehide', flushMeta);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, []);

  const syncLiveProgressToBooksState = useCallback(() => {
    const snapshot = liveProgressRef.current;
    const bookIds = Object.keys(snapshot);
    if (bookIds.length === 0) return;

    for (const id of bookIds) {
      saveBookProgressImmediate(id, snapshot[id]);
    }

    setBooks((prev) => {
      let changed = false;
      const next = prev.map((b) => {
        const liveIdx = snapshot[b.id];
        if (typeof liveIdx === 'number' && b.lastParagraphIndex !== liveIdx) {
          changed = true;
          return {...b, lastParagraphIndex: liveIdx};
        }
        return b;
      });
      return changed ? next : prev;
    });
  }, []);

  const updateSettings = useCallback((patch: Partial<ReaderSettings>) => {
    setSettings((prev) => {
      const next = {...prev, ...patch};
      if (saveSettingsTimerRef.current !== null) {
        window.clearTimeout(saveSettingsTimerRef.current);
      }
      saveSettingsTimerRef.current = window.setTimeout(() => {
        saveSettingsTimerRef.current = null;
        saveSettings(next);
      }, 220);
      return next;
    });
  }, []);

  useEffect(() => {
    const markTouch = () => {
      lastUserTouchAtRef.current = Date.now();
    };
    window.addEventListener('touchstart', markTouch, {passive: true});
    window.addEventListener('touchmove', markTouch, {passive: true});
    window.addEventListener('wheel', markTouch, {passive: true});
    return () => {
      window.removeEventListener('touchstart', markTouch);
      window.removeEventListener('touchmove', markTouch);
      window.removeEventListener('wheel', markTouch);
    };
  }, []);

  // High-frequency progress updates stay in memory + throttled storage write without mutating `books` array
  const handleParagraphProgressChange = useCallback((nextIndex: number) => {
    const bookId = activeBookIdRef.current;
    liveProgressRef.current[bookId] = nextIndex;
    saveBookProgressThrottled(bookId, nextIndex);
  }, []);

  const audio = useAudioReader({
    book: activeBook,
    settings,
    onParagraphChange: handleParagraphProgressChange,
  });

  const audioLatestRef = useRef(audio);
  audioLatestRef.current = audio;

  // Flush throttled progress and sync books state on low-frequency lifecycle milestones
  useEffect(() => {
    if (audio.status === 'paused' || audio.status === 'completed' || audio.status === 'error') {
      syncLiveProgressToBooksState();
    }
  }, [audio.status, syncLiveProgressToBooksState]);

  const totalParagraphs = activeBook.paragraphs.length;

  const [windowRange, setWindowRange] = useState<{start: number; end: number}>(() =>
    computeCenteredWindow(activeBook.lastParagraphIndex ?? 0, totalParagraphs),
  );

  useEffect(() => {
    const resumeIdx = liveProgressRef.current[activeBook.id] ?? activeBook.lastParagraphIndex ?? 0;
    setWindowRange(computeCenteredWindow(resumeIdx, activeBook.paragraphs.length));
  }, [activeBook.id, activeBook.contentLoaded, activeBook.paragraphs.length]);

  const captureViewportAnchor = useCallback(() => {
    const vh = window.innerHeight;
    for (const [idx, el] of paragraphRefs.current.entries()) {
      const rect = el.getBoundingClientRect();
      if (rect.bottom > 56 && rect.top < vh - 80) {
        scrollAnchorRef.current = {index: idx, top: rect.top};
        return;
      }
    }
  }, []);

  useLayoutEffect(() => {
    const anchor = scrollAnchorRef.current;
    if (!anchor) return;
    scrollAnchorRef.current = null;
    const el = paragraphRefs.current.get(anchor.index);
    if (el) {
      const delta = el.getBoundingClientRect().top - anchor.top;
      if (Math.abs(delta) > 1) {
        window.scrollBy(0, delta);
      }
    }
  }, [windowRange.start, windowRange.end]);

  useEffect(() => {
    if (totalParagraphs === 0) return;
    const idx = audio.activeParagraph;

    if (idx < windowRange.start + 4 || idx >= windowRange.end - 4) {
      const nextWin = computeCenteredWindow(idx, totalParagraphs);
      if (nextWin.start !== windowRange.start || nextWin.end !== windowRange.end) {
        setWindowRange(nextWin);
      }
    }

    if (!settings.autoScroll) return;
    if (Date.now() - lastUserTouchAtRef.current < USER_SCROLL_GRACE_MS) return;

    const timer = window.setTimeout(() => {
      const el = paragraphRefs.current.get(idx);
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const topSafe = 96;
      const bottomSafe = window.innerHeight - 160;
      if (rect.top < topSafe || rect.bottom > bottomSafe) {
        el.scrollIntoView({behavior: 'smooth', block: 'center'});
      }
    }, 60);

    return () => window.clearTimeout(timer);
  }, [
    audio.activeParagraph,
    settings.autoScroll,
    totalParagraphs,
    windowRange.end,
    windowRange.start,
  ]);

  const visibleParagraphs = useMemo(
    () => activeBook.paragraphs.slice(windowRange.start, windowRange.end),
    [activeBook.paragraphs, windowRange.end, windowRange.start],
  );

  useEffect(() => {
    recordDomParagraphCount(visibleParagraphs.length);
  }, [visibleParagraphs.length]);

  const shiftWindowUp = useCallback(() => {
    if (windowRange.start <= 0) return;
    captureViewportAnchor();
    const nextStart = Math.max(0, windowRange.start - WINDOW_SHIFT_STEP);
    const nextEnd = Math.min(totalParagraphs, nextStart + WINDOW_MAX_SIZE);
    setWindowRange({start: nextStart, end: nextEnd});
  }, [captureViewportAnchor, totalParagraphs, windowRange.start]);

  const shiftWindowDown = useCallback(() => {
    if (windowRange.end >= totalParagraphs) return;
    captureViewportAnchor();
    const nextEnd = Math.min(totalParagraphs, windowRange.end + WINDOW_SHIFT_STEP);
    const nextStart = Math.max(0, nextEnd - WINDOW_MAX_SIZE);
    setWindowRange({start: nextStart, end: nextEnd});
  }, [captureViewportAnchor, totalParagraphs, windowRange.end]);

  const registerParagraphRef = useCallback((index: number, el: HTMLDivElement | null) => {
    if (el) {
      paragraphRefs.current.set(index, el);
    } else {
      paragraphRefs.current.delete(index);
    }
  }, []);

  const bookmarkSet = useMemo(() => new Set(activeBook.bookmarks), [activeBook.bookmarks]);

  const handleParagraphSelect = useCallback((index: number) => {
    const a = audioLatestRef.current;
    if (a.activeParagraph === index) {
      a.togglePlayPause();
    } else if (a.status === 'playing' || a.status === 'loading' || a.status === 'buffering') {
      a.unlockAudioForIOS();
      void a.playParagraph(index);
    } else {
      a.selectParagraphWithoutPlay(index);
    }
  }, []);

  const handleInlinePlayToggle = useCallback((index: number) => {
    const a = audioLatestRef.current;
    if (
      a.activeParagraph === index &&
      (a.status === 'playing' || a.status === 'loading' || a.status === 'buffering')
    ) {
      a.togglePlayPause();
    } else {
      a.unlockAudioForIOS();
      void a.playParagraph(index);
    }
  }, []);

  const handleExportAudio = useCallback(() => {
    void audioLatestRef.current.exportCurrentAudio();
  }, []);

  const handleToggleBookmark = useCallback((index: number) => {
    const currentId = activeBookIdRef.current;
    setBooks((prev) =>
      prev.map((b) => {
        if (b.id !== currentId) return b;
        const exists = b.bookmarks.includes(index);
        const nextBookmarks = exists
          ? b.bookmarks.filter((i) => i !== index)
          : [...b.bookmarks, index].sort((x, y) => x - y);
        const nextSnippets = {...(b.bookmarkSnippets ?? {})};
        if (exists) {
          delete nextSnippets[index];
        } else if (b.paragraphs[index]) {
          nextSnippets[index] = b.paragraphs[index].slice(0, 48);
        }
        return {
          ...b,
          bookmarks: nextBookmarks,
          bookmarkSnippets: nextSnippets,
        };
      }),
    );
  }, []);

  const handleSelectBook = useCallback(
    (bookId: string) => {
      syncLiveProgressToBooksState();
      setActiveBookId(bookId);
      saveActiveBookId(bookId);
      setShelfOpen(false);
      window.scrollTo({top: 0});
    },
    [syncLiveProgressToBooksState],
  );

  const handleJumpToBookmark = useCallback(
    (paragraphIndex: number) => {
      setShelfOpen(false);
      setWindowRange(computeCenteredWindow(paragraphIndex, totalParagraphs));
      audioLatestRef.current.selectParagraphWithoutPlay(paragraphIndex);
      window.setTimeout(() => {
        paragraphRefs.current
          .get(paragraphIndex)
          ?.scrollIntoView({behavior: 'smooth', block: 'center'});
      }, 80);
    },
    [totalParagraphs],
  );

  const handleDeleteBook = useCallback(
    (bookId: string) => {
      removeBookContent(bookId);
      delete liveProgressRef.current[bookId];
      setBooks((prev) => {
        const remaining = prev.filter((b) => b.id !== bookId);
        if (activeBookId === bookId && remaining[0]) {
          setActiveBookId(remaining[0].id);
          saveActiveBookId(remaining[0].id);
        }
        return remaining;
      });
    },
    [activeBookId],
  );

  const handleImportBook = useCallback(
    (
      newBook: BookDocument,
      options?: {autoPlay?: boolean; enableScriptMode?: boolean},
    ) => {
      syncLiveProgressToBooksState();
      const hydratedBook: BookDocument = {
        ...newBook,
        paragraphCount: newBook.paragraphs.length,
        contentLoaded: true,
      };
      void persistBookContent(hydratedBook);

      setBooks((prev) => [hydratedBook, ...prev]);
      setActiveBookId(hydratedBook.id);
      saveActiveBookId(hydratedBook.id);
      setWindowRange(computeCenteredWindow(0, hydratedBook.paragraphs.length));

      if (options?.enableScriptMode && !settings.scriptMode) {
        updateSettings({scriptMode: true});
      }

      window.scrollTo({top: 0});

      if (options?.autoPlay) {
        const effectiveScript = options.enableScriptMode ? true : settings.scriptMode;
        void audioLatestRef.current.playParagraph(0, hydratedBook, effectiveScript);
      }
    },
    [settings.scriptMode, syncLiveProgressToBooksState, updateSettings],
  );

  const openEngineSettings = useCallback(() => {
    setVoiceSheetOpen(false);
    setSettingsInitialTab('engine');
    setSettingsOpen(true);
  }, []);

  const engineConfigured = isEngineConfigured(settings);
  const currentVoiceTitle =
    settings.ttsMode === 'gptsovits'
      ? settings.customLocalTts.activePc === 'pc2'
        ? '电脑 2（备机）'
        : settings.customLocalTts.activePc === 'pc1'
          ? '电脑 1（主机）'
          : '双电脑后端'
      : settings.geminiDirect.voiceDisplayName || settings.geminiDirect.prebuiltVoice;
  const currentEngineSub =
    settings.ttsMode === 'gptsovits'
      ? engineConfigured
        ? `智能双机接力 · ${settings.geminiDirect.voiceDisplayName || settings.geminiDirect.prebuiltVoice}`
        : '点此填入电脑 1 / 电脑 2 网址'
      : engineConfigured
        ? settings.geminiDirect.model === 'gemini-3.8-flash-lite-tts'
          ? 'Gemini 3.8 Lite · 极速免费'
          : 'Gemini 免费直连'
        : '点此填免费 Gemini Key';

  const displayTotalParagraphs = activeBook.paragraphCount ?? totalParagraphs;
  const progressPercent =
    displayTotalParagraphs > 0
      ? Math.min(100, Math.round(((audio.activeParagraph + 1) / displayTotalParagraphs) * 100))
      : 0;
  const estimatedMinutes = estimateListeningMinutes(activeBook.charCount, settings.playbackRate);

  return (
    <div
      className="min-h-[100dvh] transition-colors duration-200"
      style={{
        backgroundColor: 'var(--bg-canvas)',
        color: 'var(--text-primary)',
      }}
    >
      <OfflineIndicator />

      {/* Top Navigation Bar */}
      {!pureMode ? (
        <header
          className="pt-safe sticky top-0 z-30"
          style={{
            backgroundColor: 'var(--bg-glass)',
            borderBottom: '1px solid var(--border-subtle)',
          }}
        >
          <div className="mx-auto flex h-14 max-w-2xl items-center justify-between gap-2 px-3.5 sm:px-5">
            <button
              type="button"
              onClick={() => {
                syncLiveProgressToBooksState();
                setShelfOpen(true);
              }}
              className="flex min-h-[42px] min-w-0 items-center gap-2 rounded-xl px-2.5 py-1.5 text-left active:opacity-80"
              style={{backgroundColor: 'var(--bg-surface)'}}
            >
              <BookOpen className="h-4 w-4 shrink-0" style={{color: 'var(--accent)'}} />
              <div className="min-w-0">
                <div className="truncate text-sm font-semibold leading-tight">
                  {activeBook.title}
                </div>
                <div className="truncate text-[10px]" style={{color: 'var(--text-muted)'}}>
                  书架 · 共 {books.length} 本 · 约 {estimatedMinutes} 分钟
                </div>
              </div>
            </button>

            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => setImportSheetOpen(true)}
                aria-label="导入文字"
                className="flex min-h-[40px] items-center gap-1 rounded-xl px-3 text-xs font-semibold active:scale-[0.98]"
                style={{
                  backgroundColor: 'var(--accent)',
                  color: 'var(--accent-fg)',
                }}
              >
                <Plus className="h-4 w-4" />
                <span>导入</span>
              </button>

              <button
                type="button"
                onClick={() => setPureMode(true)}
                aria-label="进入沉浸阅读"
                className="flex min-h-[40px] min-w-[40px] items-center justify-center rounded-xl active:opacity-80"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  color: 'var(--text-secondary)',
                }}
              >
                <Eye className="h-4 w-4" />
              </button>

              <button
                type="button"
                onClick={() => {
                  setSettingsInitialTab('engine');
                  setSettingsOpen(true);
                }}
                aria-label="设置"
                className="relative flex min-h-[40px] items-center gap-1 rounded-xl px-2.5 text-xs font-medium active:opacity-80"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  color: 'var(--text-primary)',
                }}
              >
                <Settings2 className="h-4 w-4" style={{color: 'var(--accent)'}} />
                <span className="hidden sm:inline">设置</span>
                <span
                  className="h-2 w-2 rounded-full"
                  style={{
                    backgroundColor: engineConfigured ? '#1f9d55' : '#d97706',
                  }}
                />
              </button>
            </div>
          </div>
        </header>
      ) : (
        <button
          type="button"
          onClick={() => setPureMode(false)}
          aria-label="退出沉浸模式"
          className="fixed top-4 right-4 z-30 flex min-h-[38px] items-center gap-1.5 rounded-full px-3 text-xs font-medium shadow-md"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            color: 'var(--text-secondary)',
            border: '1px solid var(--border-strong)',
          }}
        >
          <EyeOff className="h-3.5 w-3.5" />
          <span>显示控制栏</span>
        </button>
      )}

      {/* Floating Toasts: Tailscale QR Binding & Auto-Buffer */}
      {(bindToast || audio.rateLimitNotice) && (
        <div className="pointer-events-none fixed top-16 right-0 left-0 z-40 mx-auto flex max-w-md flex-col gap-2 px-4">
          {bindToast && (
            <div
              className="pointer-events-auto flex items-center justify-between gap-2 rounded-2xl px-3.5 py-2.5 text-xs font-medium shadow-lg"
              style={{
                backgroundColor: '#176b3a',
                color: '#ffffff',
              }}
            >
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <span>{bindToast}</span>
              </div>
              <button type="button" onClick={() => setBindToast(null)} aria-label="关闭提示">
                <X className="h-4 w-4" />
              </button>
            </div>
          )}

          {audio.rateLimitNotice && (
            <div
              className="pointer-events-auto flex items-center gap-2 rounded-2xl px-3.5 py-2.5 text-xs font-medium shadow-md"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                color: 'var(--text-primary)',
                border: '1px solid var(--accent)',
              }}
            >
              <Loader2 className="h-4 w-4 shrink-0 animate-spin" style={{color: 'var(--accent)'}} />
              <span>{audio.rateLimitNotice}</span>
            </div>
          )}
        </div>
      )}

      {/* Main Reading Canvas */}
      <main className="mx-auto max-w-2xl px-3.5 pt-4 pb-36 sm:px-6">
        {isWeChatBrowser && (
          <div
            className="mb-3 rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed"
            style={{
              backgroundColor: '#FEF3C7',
              color: '#92400E',
              border: '1px solid #F59E0B',
            }}
          >
            <strong>提示：</strong>当前在微信内打开，建议点右上角 <strong>「···」➔「在默认浏览器 (Safari) 中打开」</strong>，速度更快且可添加到手机主屏幕。
          </div>
        )}

        {isInIframe && !dismissedIframeBanner && (
          <div
            className="mb-3 flex items-center justify-between gap-2 rounded-2xl px-3.5 py-2.5 text-xs"
            style={{
              backgroundColor: 'var(--bg-surface)',
              border: '1px solid var(--border-strong)',
            }}
          >
            <span style={{color: 'var(--text-secondary)'}}>
              建议在 Safari 打开独立全屏极速版（可添加到主屏幕）
            </span>
            <div className="flex shrink-0 items-center gap-1.5">
              <a
                href={OFFICIAL_STANDALONE_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-1 rounded-lg px-2.5 py-1.5 font-semibold"
                style={{
                  backgroundColor: 'var(--accent)',
                  color: 'var(--accent-fg)',
                }}
              >
                <span>Safari 打开</span>
                <ExternalLink className="h-3 w-3" />
              </a>
              <button
                type="button"
                onClick={() => setDismissedIframeBanner(true)}
                aria-label="关闭横幅"
                style={{color: 'var(--text-muted)'}}
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>
        )}

        {!engineConfigured && (
          <div
            onClick={openEngineSettings}
            className="mb-4 flex cursor-pointer items-center justify-between gap-3 rounded-2xl p-3.5 active:scale-[0.99]"
            style={{
              backgroundColor: 'var(--bg-highlight)',
              border: '1px solid var(--bg-highlight-ring)',
            }}
          >
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-xs font-semibold">
                <Zap className="h-4 w-4 shrink-0" style={{color: 'var(--accent)'}} />
                <span>
                  {settings.ttsMode === 'gptsovits'
                    ? '尚未填写双电脑后端 / Tailscale 地址'
                    : '一步填入免费 Gemini API Key 即可极速听书'}
                </span>
              </div>
              <p className="mt-0.5 text-[11px]" style={{color: 'var(--text-secondary)'}}>
                默认启用最快的 Gemini 3.8 Flash-Lite 免费模型，也可随时切到双电脑 Tailscale 接力模式
              </p>
            </div>
            <span
              className="shrink-0 rounded-xl px-3 py-1.5 text-xs font-semibold"
              style={{
                backgroundColor: 'var(--accent)',
                color: 'var(--accent-fg)',
              }}
            >
              去配置
            </span>
          </div>
        )}

        {audio.error && (
          <div
            className="mb-4 flex items-start justify-between gap-2.5 rounded-2xl p-3.5 text-xs"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              border: '1px solid #c94a38',
            }}
          >
            <div className="flex items-start gap-2">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#c94a38]" />
              <div className="space-y-1.5">
                <p className="leading-relaxed">{audio.error}</p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={openEngineSettings}
                    className="rounded-lg px-2.5 py-1 font-semibold"
                    style={{
                      backgroundColor: 'var(--accent)',
                      color: 'var(--accent-fg)',
                    }}
                  >
                    语音引擎设置
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      audio.unlockAudioForIOS();
                      void audio.playParagraph(audio.activeParagraph);
                    }}
                    className="rounded-lg px-2.5 py-1 font-medium"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    重试本段
                  </button>
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={audio.clearError}
              aria-label="关闭提示"
              style={{color: 'var(--text-muted)'}}
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        {/* Book Title Heading */}
        <div className="mb-4 px-3">
          <h1 className="text-xl font-bold tracking-tight sm:text-2xl">{activeBook.title}</h1>
          <div
            className="mt-1 flex flex-wrap items-center gap-2 text-xs"
            style={{color: 'var(--text-muted)'}}
          >
            <span>{(activeBook.charCount / 1000).toFixed(1)}k 字</span>
            <span>·</span>
            <span>共 {displayTotalParagraphs} 段</span>
            <span>·</span>
            <span>进度 {progressPercent}%</span>
          </div>
        </div>

        {isHydratingBook && totalParagraphs === 0 ? (
          <div
            className="flex items-center justify-center gap-2 py-16 text-xs"
            style={{color: 'var(--text-muted)'}}
          >
            <Loader2 className="h-4 w-4 animate-spin" style={{color: 'var(--accent)'}} />
            <span>正在极速载入长文内容…</span>
          </div>
        ) : (
          <div className="space-y-1.5">
            {windowRange.start > 0 && (
              <div className="py-2 text-center">
                <button
                  type="button"
                  onClick={shiftWindowUp}
                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full px-4 text-xs font-medium active:opacity-80"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    color: 'var(--text-secondary)',
                    border: '1px solid var(--border-subtle)',
                  }}
                >
                  <ChevronUp className="h-3.5 w-3.5" />
                  <span>查看前文（已折叠前 {windowRange.start} 段保持流畅）</span>
                </button>
              </div>
            )}

            {visibleParagraphs.map((text, offset) => {
              const absIndex = windowRange.start + offset;
              const isSelected = absIndex === audio.activeParagraph;
              return (
                <ParagraphItem
                  key={absIndex}
                  index={absIndex}
                  text={text}
                  isSelected={isSelected}
                  selectedStatus={isSelected ? audio.status : 'idle'}
                  isBookmarked={bookmarkSet.has(absIndex)}
                  showInlineBar={isSelected && !pureMode}
                  totalParagraphs={totalParagraphs}
                  scriptMode={settings.scriptMode}
                  isExporting={isSelected ? audio.isExporting : false}
                  onSelect={handleParagraphSelect}
                  onInlinePlayToggle={handleInlinePlayToggle}
                  onToggleBookmark={handleToggleBookmark}
                  onExportAudio={handleExportAudio}
                  onRegisterRef={registerParagraphRef}
                />
              );
            })}

            {windowRange.end < totalParagraphs && (
              <div className="py-3 text-center">
                <button
                  type="button"
                  onClick={shiftWindowDown}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-full px-4 text-xs font-medium active:opacity-80"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    color: 'var(--text-secondary)',
                    border: '1px solid var(--border-subtle)',
                  }}
                >
                  <ChevronDown className="h-3.5 w-3.5" />
                  <span>继续向下浏览（后方还有 {totalParagraphs - windowRange.end} 段）</span>
                </button>
              </div>
            )}
          </div>
        )}
      </main>

      {/* Bottom Floating Playback Dock */}
      {!pureMode && (
        <div className="pb-safe pointer-events-none fixed right-0 bottom-0 left-0 z-30 px-3 pb-3 sm:px-5">
          <div
            className="pointer-events-auto mx-auto flex max-w-xl items-center justify-between gap-2 rounded-2xl px-3.5 py-2.5"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              border: '1px solid var(--border-strong)',
              boxShadow: 'var(--shadow-soft)',
            }}
          >
            <button
              type="button"
              onClick={() => setVoiceSheetOpen(true)}
              className="flex min-h-[44px] min-w-0 flex-1 items-center gap-2.5 rounded-xl px-2.5 py-1 text-left active:opacity-80"
              style={{backgroundColor: 'var(--bg-surface)'}}
            >
              <div
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg"
                style={{
                  backgroundColor: 'var(--accent-soft)',
                  color: 'var(--accent)',
                }}
              >
                {audio.status === 'playing' ? (
                  <div className="flex h-3.5 items-center gap-0.5">
                    <span
                      className="voice-bar h-full w-0.5 rounded-full"
                      style={{backgroundColor: 'var(--accent)', animationDelay: '0ms'}}
                    />
                    <span
                      className="voice-bar h-full w-0.5 rounded-full"
                      style={{backgroundColor: 'var(--accent)', animationDelay: '180ms'}}
                    />
                    <span
                      className="voice-bar h-full w-0.5 rounded-full"
                      style={{backgroundColor: 'var(--accent)', animationDelay: '340ms'}}
                    />
                  </div>
                ) : (
                  <Headphones className="h-4 w-4" />
                )}
              </div>

              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className="truncate text-xs font-semibold">{currentVoiceTitle}</span>
                  <span
                    className="shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-medium"
                    style={{
                      backgroundColor: 'var(--accent-soft)',
                      color: 'var(--accent)',
                    }}
                  >
                    {settings.playbackRate}x
                  </span>
                </div>
                <div className="truncate text-[10px]" style={{color: 'var(--text-muted)'}}>
                  {currentEngineSub}
                </div>
              </div>
            </button>

            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={audio.prevParagraph}
                disabled={audio.activeParagraph <= 0}
                aria-label="上一段"
                className="flex min-h-[42px] min-w-[40px] items-center justify-center rounded-xl disabled:opacity-35 active:opacity-80"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  color: 'var(--text-primary)',
                }}
              >
                <SkipBack className="h-4 w-4" />
              </button>

              <button
                type="button"
                onClick={audio.togglePlayPause}
                aria-label={audio.status === 'playing' ? '暂停朗读' : '开始朗读'}
                className="flex min-h-[46px] min-w-[54px] items-center justify-center rounded-xl font-semibold active:scale-[0.97]"
                style={{
                  backgroundColor: 'var(--accent)',
                  color: 'var(--accent-fg)',
                }}
              >
                {audio.status === 'loading' || audio.status === 'buffering' ? (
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
                disabled={audio.activeParagraph >= Math.max(0, totalParagraphs - 1)}
                aria-label="下一段"
                className="flex min-h-[42px] min-w-[40px] items-center justify-center rounded-xl disabled:opacity-35 active:opacity-80"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  color: 'var(--text-primary)',
                }}
              >
                <SkipForward className="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>
      )}

      <BottomSheet
        open={shelfOpen}
        title="我的书架与书签"
        subtitle="长文正文存放在本地高速数据库，秒开不卡顿"
        onClose={() => setShelfOpen(false)}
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

      <VoiceSheet
        open={voiceSheetOpen}
        settings={settings}
        previewingVoiceId={audio.previewingVoiceId}
        onUpdate={updateSettings}
        onPreviewVoice={(vId) => void audio.previewVoice(vId)}
        onOpenEngineSettings={openEngineSettings}
        onClose={() => setVoiceSheetOpen(false)}
      />

      <SettingsSheet
        open={settingsOpen}
        initialTab={settingsInitialTab}
        settings={settings}
        sleepMinutesRemaining={audio.sleepMinutesRemaining}
        previewingVoiceId={audio.previewingVoiceId}
        onUpdate={updateSettings}
        onPreviewVoice={(vId) => void audio.previewVoice(vId)}
        onSetSleepTimer={audio.setSleepTimer}
        onClose={() => setSettingsOpen(false)}
      />

      <ImportSheet
        open={importSheetOpen}
        onUnlockAudio={audio.unlockAudioForIOS}
        onImport={handleImportBook}
        onClose={() => setImportSheetOpen(false)}
      />

      {PERF_ENABLED && <DevPerfPanel />}
    </div>
  );
}
