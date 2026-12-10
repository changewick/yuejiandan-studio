import {useCallback, useEffect, useRef, useState} from 'react';
import {getVoiceById} from '../data/voices';
import type {BookDocument, ReaderSettings} from '../types/reader';
import {
  buildAudioCacheKey,
  getCachedAudio,
  putCachedAudio,
} from '../utils/audioCache';
import {parseScreenplayParagraph} from '../utils/scriptParser';
import {synthesizeGeminiDirect, synthesizeGptSovits} from '../utils/ttsClient';

export type PlaybackStatus = 'idle' | 'loading' | 'playing' | 'paused';

interface UseAudioReaderOptions {
  book: BookDocument;
  settings: ReaderSettings;
  onParagraphChange: (index: number) => void;
}

// Tiny silent WAV data URI used synchronously inside user gesture to unlock iOS Safari audio
const SILENT_WAV_DATA_URI =
  'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';

const MEMORY_CACHE_LIMIT = 24;

export function useAudioReader({book, settings, onParagraphChange}: UseAudioReaderOptions) {
  const [status, setStatus] = useState<PlaybackStatus>('idle');
  const [activeParagraph, setActiveParagraph] = useState<number>(book.lastParagraphIndex ?? 0);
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

  // Fast L1 in-memory blob cache + deduplicated in-flight request map for instant 2-paragraph lookahead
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
          // Only pause if nothing else has started playing on this element yet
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

  const stopAllPlayback = useCallback(() => {
    playbackSessionRef.current += 1;
    clearPauseTimer();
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
  }, [clearPauseTimer]);

  // Reset active paragraph only when switching between different books manually
  useEffect(() => {
    if (prevBookIdRef.current !== book.id) {
      prevBookIdRef.current = book.id;
      const safeIdx = Math.min(
        Math.max(0, book.lastParagraphIndex ?? 0),
        Math.max(0, book.paragraphs.length - 1),
      );
      setActiveParagraph(safeIdx);
      setError(null);
    }
  }, [book.id, book.lastParagraphIndex, book.paragraphs.length]);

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
  // NEVER falls back to window.speechSynthesis and NEVER relies on /api/tts
  const fetchParagraphAudioBlob = useCallback(
    async (
      rawText: string,
      opts: {
        ttsMode: ReaderSettings['ttsMode'];
        voiceId: string;
        pitchOffset: number;
        scriptMode: boolean;
        geminiDirect: ReaderSettings['geminiDirect'];
        customLocalTts: ReaderSettings['customLocalTts'];
      },
    ): Promise<Blob> => {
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
            opts.voiceId,
            opts.geminiDirect.prebuiltVoice,
            `script:${opts.scriptMode ? '1' : '0'}`,
          ].join('|');

      const cacheKey = buildAudioCacheKey({
        engine: engineTag,
        voiceId: voiceKey,
        rate: 1.0, // Speed is applied cleanly in real time on HTMLAudioElement
        pitch: usingGptSovits ? 0 : opts.pitchOffset,
        text: rawText,
      });

      // 1. Instant L1 Memory Cache hit (<1ms)
      const memHit = memoryBlobCacheRef.current.get(cacheKey);
      if (memHit) return memHit;

      // 2. Join existing in-flight prefetch request instead of duplicating network calls
      const existingFlight = inFlightRequestsRef.current.get(cacheKey);
      if (existingFlight) return existingFlight;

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
            })
          : await synthesizeGeminiDirect({
              text: rawText,
              voiceId: opts.voiceId,
              pitchOffset: opts.pitchOffset,
              scriptMode: opts.scriptMode,
              geminiDirect: opts.geminiDirect,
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

  // Concurrent 2-paragraph lookahead prefetcher (N+1 and N+2) for zero-stutter gapless playback
  const prefetchAhead = useCallback(
    (currentBook: BookDocument, currentIndex: number) => {
      const currentSettings = settingsRef.current;

      // Avoid noisy background prefetch requests when credentials/endpoints are not yet configured
      if (currentSettings.ttsMode === 'gemini' && !currentSettings.geminiDirect.apiKey.trim()) {
        return;
      }
      if (
        currentSettings.ttsMode === 'gptsovits' &&
        !currentSettings.customLocalTts.endpointUrl.trim()
      ) {
        return;
      }

      const targets = [currentIndex + 1, currentIndex + 2].filter(
        (idx) => idx >= 0 && idx < currentBook.paragraphs.length,
      );

      if (targets.length === 0) return;

      void Promise.allSettled(
        targets.map((idx) => {
          const text = currentBook.paragraphs[idx]?.trim();
          if (!text) return Promise.resolve();
          if (currentSettings.scriptMode) {
            const parsed = parseScreenplayParagraph(text);
            if (parsed.pauseOnlyMs > 0) return Promise.resolve();
          }
          return fetchParagraphAudioBlob(text, {
            ttsMode: currentSettings.ttsMode,
            voiceId: currentSettings.voiceId,
            pitchOffset: currentSettings.pitchOffset,
            scriptMode: currentSettings.scriptMode,
            geminiDirect: currentSettings.geminiDirect,
            customLocalTts: currentSettings.customLocalTts,
          });
        }),
      );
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

      if (audioRef.current) {
        audioRef.current.onended = null;
        audioRef.current.onerror = null;
        audioRef.current.pause();
      }

      setPreviewingVoiceId(null);
      setError(null);
      setActiveParagraph(index);
      onParagraphChange(index);

      const voice = getVoiceById(currentSettings.voiceId);
      const isGptSovits = currentSettings.ttsMode === 'gptsovits';

      // Sync iPhone Lock Screen & Control Center metadata
      if (typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
        try {
          navigator.mediaSession.metadata = new MediaMetadata({
            title: targetBook.title,
            artist: isGptSovits
              ? '本地 GPT-SoVITS 朗读'
              : `${voice.name} · Gemini (${currentSettings.geminiDirect.prebuiltVoice})`,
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

      // Immediately start concurrent prefetch for N+1 and N+2 while loading/playing N
      prefetchAhead(targetBook, index);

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

      unlockAudioForIOS();
      setStatus('loading');

      try {
        const blob = await fetchParagraphAudioBlob(rawText, {
          ttsMode: currentSettings.ttsMode,
          voiceId: voice.id,
          pitchOffset: currentSettings.pitchOffset,
          scriptMode: effectiveScriptMode,
          geminiDirect: currentSettings.geminiDirect,
          customLocalTts: currentSettings.customLocalTts,
        });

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

        // Revoke old blob URL only AFTER new audio starts playing so iOS Safari never drops session
        if (prevUrl) {
          URL.revokeObjectURL(prevUrl);
        }

        if (playbackSessionRef.current !== sessionId) return;
        setStatus('playing');

        // Keep 2-paragraph lookahead window topped up
        prefetchAhead(targetBook, index);
      } catch (err) {
        if (playbackSessionRef.current !== sessionId) return;
        const msg =
          err instanceof Error
            ? err.message
            : '语音合成失败，请检查网络或「语音设置」后重试。';
        setError(msg);
        setStatus('idle');
      }
    },
    [
      clearPauseTimer,
      fetchParagraphAudioBlob,
      getAudioElement,
      onParagraphChange,
      prefetchAhead,
      unlockAudioForIOS,
    ],
  );

  const togglePlayPause = useCallback(() => {
    if (status === 'playing') {
      clearPauseTimer();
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
          .then(() => setStatus('playing'))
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
  }, [clearPauseTimer, playParagraph, status, stopAllPlayback, unlockAudioForIOS]);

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

  // Audition Gemini persona or GPT-SoVITS local endpoint inside the Voice Picker drawer
  const previewVoice = useCallback(
    async (voiceId: string) => {
      const isGptSovitsTest = voiceId === 'gptsovits-preview';
      const voice = getVoiceById(voiceId);
      stopAllPlayback();
      unlockAudioForIOS();
      setError(null);
      setPreviewingVoiceId(voiceId);

      const sessionId = playbackSessionRef.current;
      const currentSettings = settingsRef.current;

      try {
        const sampleText = isGptSovitsTest
          ? '你好，这是清韵听书本地 GPT-SoVITS 语音连接测试，听到这句话说明配置已经成功。'
          : voice.sampleText;

        const blob = await fetchParagraphAudioBlob(sampleText, {
          ttsMode: isGptSovitsTest ? 'gptsovits' : 'gemini',
          voiceId: voice.id,
          pitchOffset: currentSettings.pitchOffset,
          scriptMode: !isGptSovitsTest,
          geminiDirect: currentSettings.geminiDirect,
          customLocalTts: currentSettings.customLocalTts,
        });
        if (playbackSessionRef.current !== sessionId) return;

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
        setPreviewingVoiceId(null);
        setError(err instanceof Error ? err.message : '音色试听失败，请重试');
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
      const voice = getVoiceById(currentSettings.voiceId);
      const textToExport =
        currentBook.paragraphs[activeParagraphRef.current] ?? currentBook.paragraphs[0];
      if (!textToExport) return;

      const blob = await fetchParagraphAudioBlob(textToExport, {
        ttsMode: currentSettings.ttsMode,
        voiceId: voice.id,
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
          : `${voice.name}-${currentSettings.geminiDirect.prebuiltVoice}`;
      a.download = `${currentBook.title.slice(0, 16)}-第${activeParagraphRef.current + 1}段-${label}.${ext}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(downloadUrl), 4000);
    } catch (err) {
      setError(err instanceof Error ? err.message : '导出音频失败');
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
