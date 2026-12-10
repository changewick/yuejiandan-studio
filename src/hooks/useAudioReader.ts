import {useCallback, useEffect, useRef, useState} from 'react';
import {getVoiceById} from '../data/voices';
import type {BookDocument, ReaderSettings} from '../types/reader';
import {
  buildAudioCacheKey,
  getCachedAudio,
  putCachedAudio,
} from '../utils/audioCache';
import {parseScreenplayParagraph} from '../utils/scriptParser';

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

  // Core deduplicated audio synthesis fetcher (L1 Memory -> L2 IndexedDB -> Network)
  // NEVER falls back to window.speechSynthesis
  const fetchParagraphAudioBlob = useCallback(
    async (
      rawText: string,
      opts: {
        voiceId: string;
        pitchOffset: number;
        scriptMode: boolean;
        customLocalTts: ReaderSettings['customLocalTts'];
      },
    ): Promise<Blob> => {
      const customUrl = opts.customLocalTts.endpointUrl.trim();
      const usingLocalCustom = customUrl.length > 0;

      const engineTag = usingLocalCustom ? 'local-custom-tts' : 'gemini-3.8-flash-tts';
      const voiceKey = usingLocalCustom
        ? `${customUrl}|${opts.customLocalTts.model}|${opts.customLocalTts.voice}`
        : `${opts.voiceId}|script:${opts.scriptMode ? '1' : '0'}`;

      const cacheKey = buildAudioCacheKey({
        engine: engineTag,
        voiceId: voiceKey,
        rate: 1.0, // Speed is applied cleanly in real time on HTMLAudioElement
        pitch: opts.pitchOffset,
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

        let blob: Blob;

        if (usingLocalCustom) {
          // Optional user-configured local GPU TTS endpoint (OpenAI-compatible /v1/audio/speech)
          let textForLocal = rawText;
          if (opts.scriptMode) {
            const parsed = parseScreenplayParagraph(rawText);
            if (parsed.hasCues) {
              textForLocal = parsed.spokenText.replace(/<(breath|laugh|gasp)>/gi, '').trim();
            }
          }

          const res = await fetch(customUrl, {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({
              model: opts.customLocalTts.model.trim() || 'kokoro',
              input: textForLocal,
              voice: opts.customLocalTts.voice.trim() || 'zf_xiaoxiao',
              response_format: 'wav',
            }),
          });

          if (!res.ok) {
            const errBody = await res.text().catch(() => '');
            throw new Error(
              `自定义本地 TTS 返回错误 (${res.status})：${errBody.slice(0, 80) || '请检查本地服务是否已启动及 CORS 设置'}`,
            );
          }

          blob = await res.blob();
          if (!blob.size) {
            throw new Error('自定义本地 TTS 返回了空音频');
          }
        } else {
          // Primary engine: Gemini 3.8 Flash TTS via server-side /api/tts proxy
          const res = await fetch('/api/tts', {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({
              text: rawText,
              voiceId: opts.voiceId,
              pitchOffset: opts.pitchOffset,
              scriptMode: opts.scriptMode,
            }),
          });

          if (!res.ok) {
            let msg = 'Gemini 3.8 Flash TTS 语音合成失败';
            try {
              const data = (await res.json()) as {error?: string};
              if (data?.error) msg = data.error;
            } catch {
              // ignore
            }
            throw new Error(msg);
          }

          blob = await res.blob();
          if (!blob.size) {
            throw new Error('未收到有效音频数据，请重试');
          }
        }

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
            voiceId: currentSettings.voiceId,
            pitchOffset: currentSettings.pitchOffset,
            scriptMode: currentSettings.scriptMode,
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
      const isCustomLocal = currentSettings.customLocalTts.endpointUrl.trim().length > 0;

      // Sync iPhone Lock Screen & Control Center metadata
      if (typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
        try {
          navigator.mediaSession.metadata = new MediaMetadata({
            title: targetBook.title,
            artist: isCustomLocal
              ? `本地 TTS · ${currentSettings.customLocalTts.voice || '自定义'}`
              : `${voice.name} · Gemini 3.8 Flash TTS`,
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
          voiceId: voice.id,
          pitchOffset: currentSettings.pitchOffset,
          scriptMode: effectiveScriptMode,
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
            : 'Gemini 3.8 Flash TTS 语音合成失败，请检查网络后重试。';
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

  // Audition any Gemini Voice Design persona inside the Voice Picker drawer
  const previewVoice = useCallback(
    async (voiceId: string) => {
      const voice = getVoiceById(voiceId);
      stopAllPlayback();
      unlockAudioForIOS();
      setError(null);
      setPreviewingVoiceId(voiceId);

      const sessionId = playbackSessionRef.current;
      const currentSettings = settingsRef.current;

      try {
        const blob = await fetchParagraphAudioBlob(voice.sampleText, {
          voiceId: voice.id,
          pitchOffset: currentSettings.pitchOffset,
          scriptMode: true,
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
        voiceId: voice.id,
        pitchOffset: currentSettings.pitchOffset,
        scriptMode: currentSettings.scriptMode,
        customLocalTts: currentSettings.customLocalTts,
      });

      const ext = blob.type.includes('mpeg') ? 'mp3' : 'wav';
      const downloadUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = downloadUrl;
      a.download = `${currentBook.title.slice(0, 16)}-第${activeParagraphRef.current + 1}段-${voice.name}.${ext}`;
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
