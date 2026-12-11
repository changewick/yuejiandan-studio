import {useCallback, useEffect, useRef, useState} from 'react';
import {DEFAULT_AUDITION_TEXT} from '../data/voices';
import type {BookDocument, ReaderSettings} from '../types/reader';
import {
  buildAudioCacheKey,
  getCachedAudio,
  putCachedAudio,
} from '../utils/audioCache';
import {parseScreenplayParagraph} from '../utils/scriptParser';
import {
  isAbortError,
  synthesizeGeminiDirect,
  synthesizeGptSovits,
} from '../utils/ttsClient';

export type PlaybackStatus = 'idle' | 'loading' | 'playing' | 'paused';

interface UseAudioReaderOptions {
  book: BookDocument;
  initialParagraphIndex: number;
  settings: ReaderSettings;
  onParagraphChange: (index: number) => void;
}

// Tiny silent WAV data URI used synchronously inside user gesture to unlock iOS Safari audio
const SILENT_WAV_DATA_URI =
  'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';

const MEMORY_CACHE_LIMIT = 24;

interface SynthOpts {
  ttsMode: ReaderSettings['ttsMode'];
  pitchOffset: number;
  scriptMode: boolean;
  geminiDirect: ReaderSettings['geminiDirect'];
  customLocalTts: ReaderSettings['customLocalTts'];
}

function buildSynthCacheKey(rawText: string, opts: SynthOpts): string {
  const usingGptSovits = opts.ttsMode === 'gptsovits';
  const engineTag = usingGptSovits
    ? 'gptsovits-direct'
    : `gemini-direct:${opts.geminiDirect.model}`;

  const voiceKey = usingGptSovits
    ? [
        opts.customLocalTts.endpointUrl.trim(),
        opts.customLocalTts.refAudioPath.trim(),
        opts.customLocalTts.promptText.trim(),
        opts.customLocalTts.promptLang,
        opts.customLocalTts.textLang,
        `script:${opts.scriptMode ? '1' : '0'}`,
      ].join('|')
    : [
        opts.geminiDirect.prebuiltVoice,
        opts.geminiDirect.stylePrompt.trim(),
        `script:${opts.scriptMode ? '1' : '0'}`,
      ].join('|');

  return buildAudioCacheKey({
    engine: engineTag,
    voiceId: voiceKey,
    rate: 1.0,
    pitch: usingGptSovits ? 0 : opts.pitchOffset,
    text: rawText,
  });
}

export function useAudioReader({
  book,
  initialParagraphIndex,
  settings,
  onParagraphChange,
}: UseAudioReaderOptions) {
  const [status, setStatus] = useState<PlaybackStatus>('idle');
  const [activeParagraph, setActiveParagraph] = useState<number>(initialParagraphIndex);
  const [error, setError] = useState<string | null>(null);
  const [sleepMinutesRemaining, setSleepMinutesRemaining] = useState<number | null>(null);
  const [previewingVoiceId, setPreviewingVoiceId] = useState<string | null>(null);
  const [isExporting, setIsExporting] = useState(false);

  // Singleton HTMLAudioElement reused across every paragraph for uninterrupted iPhone Safari playback
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const currentObjectUrlRef = useRef<string | null>(null);
  const playbackSessionRef = useRef<number>(0);
  const pauseTimerRef = useRef<number | null>(null);
  const sleepDeadlineRef = useRef<number | null>(null);
  const prevBookIdRef = useRef<string>(book.id);

  // Separate AbortControllers so voice audition switching and paragraph jumping cancel stale fetches cleanly
  const playAbortRef = useRef<AbortController | null>(null);
  const previewAbortRef = useRef<AbortController | null>(null);
  const prefetchAbortRef = useRef<AbortController | null>(null);
  const prefetchCacheKeyRef = useRef<string | null>(null);

  // Fast L1 in-memory blob cache + deduplicated in-flight request map
  const memoryBlobCacheRef = useRef<Map<string, Blob>>(new Map());
  const inFlightRequestsRef = useRef<Map<string, Promise<Blob>>>(new Map());

  const settingsRef = useRef(settings);
  const bookRef = useRef(book);
  const activeParagraphRef = useRef(activeParagraph);

  settingsRef.current = settings;
  bookRef.current = book;
  activeParagraphRef.current = activeParagraph;

  // Initialize or return singleton HTMLAudioElement
  const getAudioElement = useCallback((): HTMLAudioElement => {
    if (!audioRef.current) {
      const el = new Audio();
      el.preload = 'auto';
      (el as HTMLAudioElement & {playsInline?: boolean}).playsInline = true;
      el.preservesPitch = true;
      audioRef.current = el;
    }
    return audioRef.current;
  }, []);

  // Must be invoked synchronously inside a user tap/click handler on iPhone Safari
  const unlockAudioForIOS = useCallback(() => {
    const el = getAudioElement();
    if (el.paused && !el.src) {
      el.src = SILENT_WAV_DATA_URI;
      el.play()
        .then(() => {
          if (el.src === SILENT_WAV_DATA_URI) {
            el.pause();
          }
        })
        .catch(() => {
          // Ignore unlock rejection
        });
    }
  }, [getAudioElement]);

  // Real-time playbackRate update without re-synthesizing audio
  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.playbackRate = settings.playbackRate;
      audioRef.current.preservesPitch = true;
    }
  }, [settings.playbackRate]);

  const clearPauseTimer = useCallback(() => {
    if (pauseTimerRef.current !== null) {
      window.clearTimeout(pauseTimerRef.current);
      pauseTimerRef.current = null;
    }
  }, []);

  const abortAllRequests = useCallback(() => {
    playAbortRef.current?.abort();
    playAbortRef.current = null;
    previewAbortRef.current?.abort();
    previewAbortRef.current = null;
    prefetchAbortRef.current?.abort();
    prefetchAbortRef.current = null;
    prefetchCacheKeyRef.current = null;
  }, []);

  const stopAllPlayback = useCallback(() => {
    playbackSessionRef.current += 1;
    clearPauseTimer();
    abortAllRequests();
    if (audioRef.current) {
      audioRef.current.onended = null;
      audioRef.current.onerror = null;
      audioRef.current.pause();
      try {
        audioRef.current.currentTime = 0;
      } catch {
        // ignore if media not seekable
      }
    }
    setPreviewingVoiceId(null);
    setStatus('idle');
  }, [abortAllRequests, clearPauseTimer]);

  // Reset active paragraph only when switching between different books manually
  useEffect(() => {
    if (prevBookIdRef.current !== book.id) {
      prevBookIdRef.current = book.id;
      const safeIdx = Math.min(
        Math.max(0, initialParagraphIndex),
        Math.max(0, book.paragraphs.length - 1),
      );
      setActiveParagraph(safeIdx);
      setError(null);
    }
  }, [book.id, book.paragraphs.length, initialParagraphIndex]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      stopAllPlayback();
      if (currentObjectUrlRef.current) {
        URL.revokeObjectURL(currentObjectUrlRef.current);
        currentObjectUrlRef.current = null;
      }
    };
  }, [stopAllPlayback]);

  const putMemoryCache = useCallback((key: string, blob: Blob) => {
    const cache = memoryBlobCacheRef.current;
    if (cache.has(key)) {
      cache.delete(key);
    }
    cache.set(key, blob);
    if (cache.size > MEMORY_CACHE_LIMIT) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey) cache.delete(oldestKey);
    }
  }, []);

  // Core deduplicated audio synthesis fetcher (L1 Memory -> L2 IndexedDB -> Direct Browser Fetch)
  const fetchParagraphAudioBlob = useCallback(
    async (
      rawText: string,
      opts: SynthOpts,
      signal?: AbortSignal,
    ): Promise<Blob> => {
      const cacheKey = buildSynthCacheKey(rawText, opts);

      // 1. Instant L1 Memory Cache hit (<1ms)
      const memHit = memoryBlobCacheRef.current.get(cacheKey);
      if (memHit) return memHit;

      // 2. Join existing in-flight request when cacheKey matches
      const existingFlight = inFlightRequestsRef.current.get(cacheKey);
      if (existingFlight) return existingFlight;

      const usingGptSovits = opts.ttsMode === 'gptsovits';

      const promise = (async () => {
        // 3. Persistent L2 IndexedDB cache hit
        const dbHit = await getCachedAudio(cacheKey);
        if (dbHit) {
          putMemoryCache(cacheKey, dbHit);
          return dbHit;
        }

        const blob = usingGptSovits
          ? await synthesizeGptSovits({
              text: rawText,
              scriptMode: opts.scriptMode,
              config: opts.customLocalTts,
              signal,
            })
          : await synthesizeGeminiDirect({
              text: rawText,
              pitchOffset: opts.pitchOffset,
              scriptMode: opts.scriptMode,
              geminiDirect: opts.geminiDirect,
              signal,
            });

        putMemoryCache(cacheKey, blob);
        await putCachedAudio(cacheKey, blob);
        return blob;
      })();

      inFlightRequestsRef.current.set(cacheKey, promise);
      try {
        return await promise;
      } finally {
        inFlightRequestsRef.current.delete(cacheKey);
      }
    },
    [putMemoryCache],
  );

  // Serial 1-paragraph lookahead prefetcher invoked ONLY AFTER current paragraph starts playing
  const prefetchNext = useCallback(
    (currentBook: BookDocument, nextIndex: number) => {
      const currentSettings = settingsRef.current;

      if (currentSettings.ttsMode === 'gemini' && !currentSettings.geminiDirect.apiKey.trim()) {
        return;
      }
      if (
        currentSettings.ttsMode === 'gptsovits' &&
        !currentSettings.customLocalTts.endpointUrl.trim()
      ) {
        return;
      }
      if (nextIndex < 0 || nextIndex >= currentBook.paragraphs.length) return;

      const text = currentBook.paragraphs[nextIndex]?.trim();
      if (!text) return;

      if (currentSettings.scriptMode) {
        const parsed = parseScreenplayParagraph(text);
        if (parsed.pauseOnlyMs > 0) return;
      }

      const opts: SynthOpts = {
        ttsMode: currentSettings.ttsMode,
        pitchOffset: currentSettings.pitchOffset,
        scriptMode: currentSettings.scriptMode,
        geminiDirect: currentSettings.geminiDirect,
        customLocalTts: currentSettings.customLocalTts,
      };
      const key = buildSynthCacheKey(text, opts);

      prefetchAbortRef.current?.abort();
      const controller = new AbortController();
      prefetchAbortRef.current = controller;
      prefetchCacheKeyRef.current = key;

      void fetchParagraphAudioBlob(text, opts, controller.signal).catch(() => {
        // Ignore prefetch / abort errors quietly
      });
    },
    [fetchParagraphAudioBlob],
  );

  // Play a specific paragraph index (optionally targeting a newly imported BookDocument directly)
  const playParagraph = useCallback(
    async (index: number, overrideBook?: BookDocument, overrideScriptMode?: boolean) => {
      const targetBook = overrideBook ?? bookRef.current;
      const currentSettings = settingsRef.current;
      const effectiveScriptMode =
        overrideScriptMode !== undefined ? overrideScriptMode : currentSettings.scriptMode;

      if (overrideBook) {
        bookRef.current = overrideBook;
        prevBookIdRef.current = overrideBook.id;
      }

      if (index < 0 || index >= targetBook.paragraphs.length) {
        setStatus('idle');
        return;
      }

      const rawText = targetBook.paragraphs[index]?.trim() ?? '';
      if (!rawText) {
        if (index + 1 < targetBook.paragraphs.length) {
          void playParagraph(index + 1, targetBook, effectiveScriptMode);
        } else {
          setStatus('idle');
        }
        return;
      }

      playbackSessionRef.current += 1;
      const sessionId = playbackSessionRef.current;
      clearPauseTimer();
      previewAbortRef.current?.abort();
      previewAbortRef.current = null;
      playAbortRef.current?.abort();

      if (audioRef.current) {
        audioRef.current.onended = null;
        audioRef.current.onerror = null;
        audioRef.current.pause();
      }

      setPreviewingVoiceId(null);
      setError(null);
      setActiveParagraph(index);
      onParagraphChange(index);

      const isGptSovits = currentSettings.ttsMode === 'gptsovits';
      const activeVoiceLabel =
        currentSettings.geminiDirect.voiceDisplayName ||
        currentSettings.geminiDirect.prebuiltVoice;

      // Sync iPhone Lock Screen & Control Center metadata
      if (typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
        try {
          navigator.mediaSession.metadata = new MediaMetadata({
            title: targetBook.title,
            artist: isGptSovits
              ? '本地 GPT-SoVITS 朗读'
              : `${activeVoiceLabel} · Gemini TTS`,
            album: '清韵听书',
            artwork: [
              {src: `${import.meta.env.BASE_URL}pwa-192x192.png`, sizes: '192x192', type: 'image/png'},
              {src: `${import.meta.env.BASE_URL}pwa-512x512.png`, sizes: '512x512', type: 'image/png'},
            ],
          });
        } catch {
          // ignore
        }
      }

      // Handle pure stage-direction pause paragraphs gracefully in Screenplay Mode
      if (effectiveScriptMode) {
        const parsed = parseScreenplayParagraph(rawText);
        if (parsed.pauseOnlyMs > 0) {
          setStatus('playing');
          pauseTimerRef.current = window.setTimeout(() => {
            if (playbackSessionRef.current !== sessionId) return;
            if (index + 1 < targetBook.paragraphs.length) {
              void playParagraph(index + 1, targetBook, effectiveScriptMode);
            } else {
              setStatus('idle');
            }
          }, parsed.pauseOnlyMs);
          return;
        }
      }

      const opts: SynthOpts = {
        ttsMode: currentSettings.ttsMode,
        pitchOffset: currentSettings.pitchOffset,
        scriptMode: effectiveScriptMode,
        geminiDirect: currentSettings.geminiDirect,
        customLocalTts: currentSettings.customLocalTts,
      };
      const targetCacheKey = buildSynthCacheKey(rawText, opts);

      // Abort unrelated prefetch so the requested paragraph gets full mobile bandwidth
      if (prefetchCacheKeyRef.current && prefetchCacheKeyRef.current !== targetCacheKey) {
        prefetchAbortRef.current?.abort();
        prefetchAbortRef.current = null;
        prefetchCacheKeyRef.current = null;
      }

      const controller = new AbortController();
      playAbortRef.current = controller;

      unlockAudioForIOS();
      setStatus('loading');

      try {
        const blob = await fetchParagraphAudioBlob(rawText, opts, controller.signal);

        if (playbackSessionRef.current !== sessionId) return;

        // Reuse the exact same unlocked singleton HTMLAudioElement for seamless iOS Safari playback
        const audio = getAudioElement();
        const prevUrl = currentObjectUrlRef.current;
        const nextUrl = URL.createObjectURL(blob);
        currentObjectUrlRef.current = nextUrl;

        audio.src = nextUrl;
        audio.playbackRate = settingsRef.current.playbackRate;
        audio.preservesPitch = true;

        audio.onended = () => {
          if (playbackSessionRef.current !== sessionId) return;
          if (index + 1 < bookRef.current.paragraphs.length) {
            void playParagraph(index + 1);
          } else {
            setStatus('idle');
          }
        };

        audio.onerror = () => {
          if (playbackSessionRef.current !== sessionId) return;
          setError('音频播放异常，请点击重试。');
          setStatus('idle');
        };

        await audio.play();

        if (prevUrl) {
          URL.revokeObjectURL(prevUrl);
        }

        if (playbackSessionRef.current !== sessionId) return;
        setStatus('playing');

        // Start serial 1-paragraph prefetch ONLY after current audio has started playing
        prefetchNext(targetBook, index + 1);
      } catch (err) {
        if (playbackSessionRef.current !== sessionId || isAbortError(err)) {
          return;
        }
        const msg =
          err instanceof Error
            ? err.message
            : '语音合成失败，请检查网络或「设置 → 引擎与 Key」后重试。';
        setError(msg);
        setStatus('idle');
      }
    },
    [
      clearPauseTimer,
      fetchParagraphAudioBlob,
      getAudioElement,
      onParagraphChange,
      prefetchNext,
      unlockAudioForIOS,
    ],
  );

  const togglePlayPause = useCallback(() => {
    if (status === 'playing') {
      clearPauseTimer();
      prefetchAbortRef.current?.abort();
      if (audioRef.current) {
        audioRef.current.pause();
      }
      setStatus('paused');
      return;
    }

    if (status === 'paused') {
      if (
        audioRef.current &&
        audioRef.current.src &&
        audioRef.current.src !== SILENT_WAV_DATA_URI
      ) {
        audioRef.current
          .play()
          .then(() => {
            setStatus('playing');
            prefetchNext(bookRef.current, activeParagraphRef.current + 1);
          })
          .catch(() => void playParagraph(activeParagraphRef.current));
      } else {
        void playParagraph(activeParagraphRef.current);
      }
      return;
    }

    if (status === 'loading') {
      stopAllPlayback();
      return;
    }

    unlockAudioForIOS();
    void playParagraph(activeParagraphRef.current);
  }, [clearPauseTimer, playParagraph, prefetchNext, status, stopAllPlayback, unlockAudioForIOS]);

  const prevParagraph = useCallback(() => {
    const target = Math.max(0, activeParagraphRef.current - 1);
    if (status === 'playing' || status === 'loading') {
      unlockAudioForIOS();
      void playParagraph(target);
    } else {
      setActiveParagraph(target);
      onParagraphChange(target);
    }
  }, [onParagraphChange, playParagraph, status, unlockAudioForIOS]);

  const nextParagraph = useCallback(() => {
    const maxIdx = Math.max(0, bookRef.current.paragraphs.length - 1);
    const target = Math.min(maxIdx, activeParagraphRef.current + 1);
    if (status === 'playing' || status === 'loading') {
      unlockAudioForIOS();
      void playParagraph(target);
    } else {
      setActiveParagraph(target);
      onParagraphChange(target);
    }
  }, [onParagraphChange, playParagraph, status, unlockAudioForIOS]);

  // Bind iOS Lock Screen media session controls
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.playbackState =
        status === 'playing' ? 'playing' : status === 'paused' ? 'paused' : 'none';
      navigator.mediaSession.setActionHandler('play', () => togglePlayPause());
      navigator.mediaSession.setActionHandler('pause', () => togglePlayPause());
      navigator.mediaSession.setActionHandler('previoustrack', () => prevParagraph());
      navigator.mediaSession.setActionHandler('nexttrack', () => nextParagraph());
    } catch {
      // ignore unsupported handlers
    }
  }, [nextParagraph, prevParagraph, status, togglePlayPause]);

  // Sleep timer countdown
  const setSleepTimer = useCallback((minutes: number | null) => {
    if (!minutes) {
      sleepDeadlineRef.current = null;
      setSleepMinutesRemaining(null);
      return;
    }
    sleepDeadlineRef.current = Date.now() + minutes * 60_000;
    setSleepMinutesRemaining(minutes);
  }, []);

  useEffect(() => {
    if (sleepDeadlineRef.current === null) return;
    const interval = window.setInterval(() => {
      if (sleepDeadlineRef.current === null) return;
      const diffMs = sleepDeadlineRef.current - Date.now();
      if (diffMs <= 0) {
        sleepDeadlineRef.current = null;
        setSleepMinutesRemaining(null);
        stopAllPlayback();
      } else {
        setSleepMinutesRemaining(Math.ceil(diffMs / 60_000));
      }
    }, 5000);
    return () => window.clearInterval(interval);
  }, [sleepMinutesRemaining, stopAllPlayback]);

  // Audition any voice with instant cancellation of any previous audition request + persistent cache
  const previewVoice = useCallback(
    async (voiceId: string) => {
      const isGptSovitsTest = voiceId === 'gptsovits-preview';
      stopAllPlayback();
      unlockAudioForIOS();
      setError(null);
      setPreviewingVoiceId(voiceId);

      const controller = new AbortController();
      previewAbortRef.current = controller;

      const sessionId = playbackSessionRef.current;
      const currentSettings = settingsRef.current;

      try {
        const sampleText = isGptSovitsTest
          ? '你好，这是本地语音连接测试，听到这句说明设置成功。'
          : DEFAULT_AUDITION_TEXT;

        const blob = await fetchParagraphAudioBlob(
          sampleText,
          {
            ttsMode: isGptSovitsTest ? 'gptsovits' : 'gemini',
            pitchOffset: currentSettings.pitchOffset,
            scriptMode: false,
            geminiDirect: {
              ...currentSettings.geminiDirect,
              prebuiltVoice: isGptSovitsTest
                ? currentSettings.geminiDirect.prebuiltVoice
                : voiceId,
            },
            customLocalTts: currentSettings.customLocalTts,
          },
          controller.signal,
        );

        if (playbackSessionRef.current !== sessionId || controller.signal.aborted) {
          return;
        }

        const audio = getAudioElement();
        const prevUrl = currentObjectUrlRef.current;
        const nextUrl = URL.createObjectURL(blob);
        currentObjectUrlRef.current = nextUrl;

        audio.src = nextUrl;
        audio.playbackRate = currentSettings.playbackRate;
        audio.preservesPitch = true;
        audio.onended = () => setPreviewingVoiceId(null);
        audio.onerror = () => setPreviewingVoiceId(null);

        await audio.play();
        if (prevUrl) URL.revokeObjectURL(prevUrl);
      } catch (err) {
        if (controller.signal.aborted || isAbortError(err)) {
          return;
        }
        if (playbackSessionRef.current === sessionId) {
          setPreviewingVoiceId(null);
          setError(err instanceof Error ? err.message : '音色试听失败，请重试');
        }
      }
    },
    [fetchParagraphAudioBlob, getAudioElement, stopAllPlayback, unlockAudioForIOS],
  );

  // Export current paragraph audio file (WAV) for offline listening on iPhone
  const exportCurrentAudio = useCallback(async () => {
    const currentBook = bookRef.current;
    const currentSettings = settingsRef.current;

    setIsExporting(true);
    setError(null);
    try {
      const textToExport =
        currentBook.paragraphs[activeParagraphRef.current] ?? currentBook.paragraphs[0];
      if (!textToExport) return;

      const blob = await fetchParagraphAudioBlob(textToExport, {
        ttsMode: currentSettings.ttsMode,
        pitchOffset: currentSettings.pitchOffset,
        scriptMode: currentSettings.scriptMode,
        geminiDirect: currentSettings.geminiDirect,
        customLocalTts: currentSettings.customLocalTts,
      });

      const ext = blob.type.includes('mpeg') ? 'mp3' : 'wav';
      const downloadUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = downloadUrl;
      const label =
        currentSettings.ttsMode === 'gptsovits'
          ? 'GPT-SoVITS'
          : currentSettings.geminiDirect.voiceDisplayName ||
            currentSettings.geminiDirect.prebuiltVoice;
      a.download = `${currentBook.title.slice(0, 16)}-第${activeParagraphRef.current + 1}段-${label}.${ext}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(downloadUrl), 4000);
    } catch (err) {
      if (!isAbortError(err)) {
        setError(err instanceof Error ? err.message : '导出音频失败');
      }
    } finally {
      setIsExporting(false);
    }
  }, [fetchParagraphAudioBlob]);

  return {
    status,
    activeParagraph,
    error,
    clearError: () => setError(null),
    sleepMinutesRemaining,
    previewingVoiceId,
    isExporting,
    unlockAudioForIOS,
    playParagraph,
    togglePlayPause,
    stopAllPlayback,
    prevParagraph,
    nextParagraph,
    setSleepTimer,
    previewVoice,
    exportCurrentAudio,
    selectParagraphWithoutPlay: (index: number) => {
      setActiveParagraph(index);
      onParagraphChange(index);
    },
  };
}
