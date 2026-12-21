import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {DEFAULT_AUDITION_TEXT} from '../data/voices';
import type {BookDocument, ReaderSettings} from '../types/reader';
import {
  buildAudioCacheKey,
  getCachedAudio,
  onAudioCacheCleared,
  putCachedAudioBackground,
} from '../utils/audioCache';
import {analyzeParagraphInContext} from '../utils/narrativeAnalyzer';
import {
  recordCacheOutcome,
  recordFirstPlayLatency,
  recordPrefetchDone,
  recordTransitionGap,
} from '../utils/perfMonitor';
import {parseScreenplayParagraph} from '../utils/scriptParser';
import {splitParagraphForFastStart} from '../utils/ttsChunker';
import {
  ContentBlockedError,
  isAbortError,
  MissingEngineConfigError,
  normalizeGptSovitsText,
  RateLimitError,
  synthesizeGeminiDirect,
  synthesizeGptSovits,
  triggerPcBackgroundPrefetch,
} from '../utils/ttsClient';

export type PlaybackStatus =
  | 'idle'
  | 'loading'
  | 'playing'
  | 'paused'
  | 'buffering'
  | 'error'
  | 'completed';

interface UseAudioReaderOptions {
  book: BookDocument;
  settings: ReaderSettings;
  onParagraphChange: (index: number) => void;
}

type RequestRole = 'playback' | 'prefetch' | 'export';

interface InFlightAudioRequest {
  promise: Promise<Blob>;
  roles: Set<RequestRole>;
  controller: AbortController;
}

interface PrefetchTarget {
  text: string;
  cacheKey: string;
  priority: 1 | 2;
  contextualStyle: string;
}

interface ActiveChunkState {
  bookId: string;
  paragraphIndex: number;
  chunks: string[];
  chunkIndex: number;
}

const SILENT_WAV_DATA_URI =
  'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';

const MEMORY_CACHE_LIMIT = 36;
const MEMORY_CACHE_MAX_BYTES = 20 * 1024 * 1024;
const PREFETCH_SCAN_LIMIT = 8;
const RATE_LIMIT_PREFETCH_COOLDOWN_MS = 25_000;
const GEMINI_PREFETCH_PACE_MS = 650;
const WARMUP_DEBOUNCE_MS = 450;
const MAX_AUTO_429_RETRIES = 4;
const FOREGROUND_TRANSIENT_BACKOFF_MS = 750;
const PREFETCH_TRANSIENT_BACKOFF_MS = 900;

function isTransientRetryableError(err: unknown): boolean {
  if (!err) return false;
  if (
    isAbortError(err) ||
    err instanceof MissingEngineConfigError ||
    err instanceof ContentBlockedError ||
    err instanceof RateLimitError
  ) {
    return false;
  }
  const msg = err instanceof Error ? err.message : String(err);
  if (/API Key 无效|无权限|Safari 不允许|没有可朗读/.test(msg)) {
    return false;
  }
  return true;
}

export function isEngineConfigured(s: ReaderSettings): boolean {
  if (s.ttsMode === 'gptsovits') {
    return (
      s.customLocalTts.endpointUrl.trim().length > 0 ||
      s.customLocalTts.secondaryEndpointUrl.trim().length > 0
    );
  }
  return s.geminiDirect.apiKey.trim().length > 0;
}

function getPrefetchLookaheadCount(_s: ReaderSettings): number {
  return 2;
}

function getPrefetchConcurrency(s: ReaderSettings): number {
  return s.ttsMode === 'gptsovits' ? 2 : 1;
}

function computeSynthesisCacheKey(
  rawText: string,
  effectiveScriptMode: boolean,
  s: ReaderSettings,
  overrideGeminiVoice?: string,
  contextualStyle = '',
  bookDialect: BookDocument['dialect'] = 'mandarin',
): string {
  const emotionKey = [s.geminiDirect.stylePrompt.trim(), contextualStyle.trim()]
    .filter(Boolean)
    .join('；');

  if (s.ttsMode === 'gptsovits') {
    const endpointHint = `${s.customLocalTts.activePc}:${s.customLocalTts.endpointUrl.trim()}|${s.customLocalTts.secondaryEndpointUrl.trim()}`;
    const localRefAndPrompt = `${s.geminiDirect.prebuiltVoice}|${s.customLocalTts.refAudioPath.trim()}|${s.customLocalTts.promptLang || 'zh'}|${s.customLocalTts.promptText.trim()}`;
    return buildAudioCacheKey({
      engine: `pc-backend:${s.geminiDirect.model}`,
      provider: 'pc-backend',
      model: s.geminiDirect.model,
      voiceId: localRefAndPrompt,
      language: `${s.customLocalTts.textLang || 'zh'}:${bookDialect}`,
      emotion: emotionKey,
      speakerId: endpointHint,
      scriptMode: effectiveScriptMode,
      outputFormat: 'wav',
      rate: 1.0,
      pitch: 0,
      text: rawText,
    });
  }

  const voice = (overrideGeminiVoice || s.geminiDirect.prebuiltVoice || 'Leda').trim();
  return buildAudioCacheKey({
    engine: `gemini:${s.geminiDirect.model}`,
    provider: 'gemini',
    model: s.geminiDirect.model,
    voiceId: voice,
    language: bookDialect === 'cantonese' ? 'yue-HK' : 'zh-CN',
    emotion: emotionKey,
    scriptMode: effectiveScriptMode,
    outputFormat: 'wav',
    rate: 1.0,
    pitch: s.pitchOffset,
    text: rawText,
  });
}

function collectPrefetchTargets(
  book: BookDocument,
  anchorIndex: number,
  effectiveScriptMode: boolean,
  settings: ReaderSettings,
  lookaheadLimit: number,
  excludeKey?: string,
  extraHeadTexts?: string[],
  anchorContextualStyle = '',
): PrefetchTarget[] {
  const targets: PrefetchTarget[] = [];
  const seenKeys = new Set<string>();
  if (excludeKey) seenKeys.add(excludeKey);

  if (extraHeadTexts && extraHeadTexts.length > 0) {
    for (const raw of extraHeadTexts) {
      if (targets.length >= lookaheadLimit) break;
      const text = raw.trim();
      if (!text) continue;
      const cacheKey = computeSynthesisCacheKey(
        text,
        effectiveScriptMode,
        settings,
        undefined,
        anchorContextualStyle,
        book.dialect,
      );
      if (seenKeys.has(cacheKey)) continue;
      seenKeys.add(cacheKey);
      targets.push({
        text,
        cacheKey,
        priority: targets.length === 0 ? 1 : 2,
        contextualStyle: anchorContextualStyle,
      });
    }
  }

  const maxIndex = Math.min(book.paragraphs.length - 1, anchorIndex + PREFETCH_SCAN_LIMIT);
  for (let idx = anchorIndex + 1; idx <= maxIndex && targets.length < lookaheadLimit; idx++) {
    const text = book.paragraphs[idx]?.trim();
    if (!text) continue;
    if (effectiveScriptMode) {
      const parsed = parseScreenplayParagraph(text);
      if (parsed.pauseOnlyMs > 0) continue;
    }
    const ctxStyle = analyzeParagraphInContext(book.paragraphs, idx).contextualStyle;
    const cacheKey = computeSynthesisCacheKey(
      text,
      effectiveScriptMode,
      settings,
      undefined,
      ctxStyle,
      book.dialect,
    );
    if (seenKeys.has(cacheKey)) continue;
    seenKeys.add(cacheKey);
    targets.push({
      text,
      cacheKey,
      priority: targets.length === 0 ? 1 : 2,
      contextualStyle: ctxStyle,
    });
  }

  return targets;
}

export function useAudioReader({book, settings, onParagraphChange}: UseAudioReaderOptions) {
  const [status, setStatus] = useState<PlaybackStatus>('idle');
  const [activeParagraph, setActiveParagraph] = useState<number>(book.lastParagraphIndex ?? 0);
  const [error, setError] = useState<string | null>(null);
  const [needsEngineConfig, setNeedsEngineConfig] = useState(false);
  const [rateLimitNotice, setRateLimitNotice] = useState<string | null>(null);
  const [sleepMinutesRemaining, setSleepMinutesRemaining] = useState<number | null>(null);
  const [previewingVoiceId, setPreviewingVoiceId] = useState<string | null>(null);
  const [isExporting, setIsExporting] = useState(false);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const currentObjectUrlRef = useRef<string | null>(null);
  const playbackSessionRef = useRef<number>(0);
  const pauseTimerRef = useRef<number | null>(null);
  const retryCountdownIntervalRef = useRef<number | null>(null);
  const sleepDeadlineRef = useRef<number | null>(null);
  const prevBookIdRef = useRef<string>(book.id);

  const memoryBlobCacheRef = useRef<Map<string, Blob>>(new Map());
  const memoryCacheBytesRef = useRef<number>(0);
  const inFlightRequestsRef = useRef<Map<string, InFlightAudioRequest>>(new Map());

  const prefetchEpochRef = useRef<number>(0);
  const prefetchCooldownUntilRef = useRef<number>(0);
  const warmedBookKeysRef = useRef<Set<string>>(new Set());

  const activeChunkStateRef = useRef<ActiveChunkState | null>(null);
  const lastEndedAtRef = useRef<number | null>(null);

  const settingsRef = useRef(settings);
  const bookRef = useRef(book);
  const activeParagraphRef = useRef(activeParagraph);
  const statusRef = useRef(status);
  const onParagraphChangeRef = useRef(onParagraphChange);

  settingsRef.current = settings;
  bookRef.current = book;
  activeParagraphRef.current = activeParagraph;
  statusRef.current = status;
  onParagraphChangeRef.current = onParagraphChange;

  useEffect(() => {
    if (isEngineConfigured(settings) && needsEngineConfig) {
      setNeedsEngineConfig(false);
      setError(null);
    }
  }, [settings, needsEngineConfig]);

  const clearRetryCountdown = useCallback(() => {
    if (retryCountdownIntervalRef.current !== null) {
      window.clearInterval(retryCountdownIntervalRef.current);
      retryCountdownIntervalRef.current = null;
    }
    setRateLimitNotice(null);
  }, []);

  const waitForRateLimitCooldown = useCallback(
    (waitMs: number, sessionId: number, attemptNum: number): Promise<boolean> => {
      clearRetryCountdown();
      const deadline = Date.now() + waitMs;
      const updateBanner = () => {
        const secLeft = Math.max(1, Math.ceil((deadline - Date.now()) / 1000));
        setRateLimitNotice(
          `免费通道限速缓冲中，${secLeft} 秒后自动继续朗读（第 ${attemptNum}/${MAX_AUTO_429_RETRIES} 次自动续读）…`,
        );
      };
      updateBanner();

      return new Promise<boolean>((resolve) => {
        const iv = window.setInterval(() => {
          if (playbackSessionRef.current !== sessionId) {
            window.clearInterval(iv);
            if (retryCountdownIntervalRef.current === iv) {
              retryCountdownIntervalRef.current = null;
            }
            setRateLimitNotice(null);
            resolve(false);
            return;
          }
          if (Date.now() >= deadline) {
            window.clearInterval(iv);
            if (retryCountdownIntervalRef.current === iv) {
              retryCountdownIntervalRef.current = null;
            }
            setRateLimitNotice(null);
            resolve(true);
            return;
          }
          updateBanner();
        }, 500);
        retryCountdownIntervalRef.current = iv;
      });
    },
    [clearRetryCountdown],
  );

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
        .catch(() => {});
    }
  }, [getAudioElement]);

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

  const releaseInFlightRole = useCallback((role: RequestRole, preserveKey?: string | null) => {
    for (const [key, entry] of inFlightRequestsRef.current.entries()) {
      if (key === preserveKey) continue;
      if (entry.roles.delete(role) && entry.roles.size === 0) {
        entry.controller.abort();
      }
    }
  }, []);

  const attachRoleIfInFlight = useCallback((cacheKey: string, role: RequestRole): boolean => {
    const existing = inFlightRequestsRef.current.get(cacheKey);
    if (existing && !existing.controller.signal.aborted) {
      existing.roles.add(role);
      return true;
    }
    return false;
  }, []);

  const cancelPrefetch = useCallback(
    (preserveSingleKey?: string | null) => {
      prefetchEpochRef.current += 1;
      releaseInFlightRole('prefetch', preserveSingleKey);
    },
    [releaseInFlightRole],
  );

  const cancelActivePlaybackRequest = useCallback(
    (preserveKey?: string | null) => {
      releaseInFlightRole('playback', preserveKey);
    },
    [releaseInFlightRole],
  );

  const revokeCurrentObjectUrl = useCallback(() => {
    if (currentObjectUrlRef.current) {
      URL.revokeObjectURL(currentObjectUrlRef.current);
      currentObjectUrlRef.current = null;
    }
  }, []);

  const stopAllPlayback = useCallback(() => {
    playbackSessionRef.current += 1;
    activeChunkStateRef.current = null;
    lastEndedAtRef.current = null;
    clearRetryCountdown();
    clearPauseTimer();
    cancelPrefetch();
    cancelActivePlaybackRequest();
    if (audioRef.current) {
      audioRef.current.onended = null;
      audioRef.current.onerror = null;
      audioRef.current.pause();
      try {
        audioRef.current.currentTime = 0;
      } catch {
        // ignore
      }
      audioRef.current.removeAttribute('src');
    }
    revokeCurrentObjectUrl();
    setPreviewingVoiceId(null);
    setStatus('idle');
  }, [
    cancelActivePlaybackRequest,
    cancelPrefetch,
    clearPauseTimer,
    clearRetryCountdown,
    revokeCurrentObjectUrl,
  ]);

  useEffect(() => {
    return onAudioCacheCleared(() => {
      memoryBlobCacheRef.current.clear();
      memoryCacheBytesRef.current = 0;
      warmedBookKeysRef.current.clear();
    });
  }, []);

  const synthSignature = [
    settings.ttsMode,
    settings.pitchOffset,
    settings.scriptMode ? '1' : '0',
    settings.geminiDirect.apiKey,
    settings.geminiDirect.model,
    settings.geminiDirect.prebuiltVoice,
    settings.geminiDirect.stylePrompt,
    settings.customLocalTts.endpointUrl,
    settings.customLocalTts.secondaryEndpointUrl,
    settings.customLocalTts.activePc,
    settings.customLocalTts.refAudioPath,
    settings.customLocalTts.promptText,
    settings.customLocalTts.promptLang,
    settings.customLocalTts.textLang,
  ].join('|');
  const prevSynthSignatureRef = useRef(synthSignature);

  useEffect(() => {
    const changed = prevSynthSignatureRef.current !== synthSignature;
    prevSynthSignatureRef.current = synthSignature;
    cancelPrefetch();
    if (!changed) return;

    // Never reuse a stale paused audio src from an older voice/engine when the user resumes
    if (statusRef.current === 'paused') {
      activeChunkStateRef.current = null;
      if (audioRef.current) {
        audioRef.current.onended = null;
        audioRef.current.onerror = null;
        audioRef.current.removeAttribute('src');
      }
      revokeCurrentObjectUrl();
    } else if (statusRef.current === 'loading' || statusRef.current === 'buffering') {
      // Immediately replace any in-flight old-voice request with the newly selected voice/engine
      void playParagraphRef.current(activeParagraphRef.current);
    }
  }, [cancelPrefetch, revokeCurrentObjectUrl, synthSignature]);

  useEffect(() => {
    if (prevBookIdRef.current !== book.id) {
      prevBookIdRef.current = book.id;
      stopAllPlayback();
      const total = book.paragraphCount ?? book.paragraphs.length;
      const safeIdx = Math.min(
        Math.max(0, book.lastParagraphIndex ?? 0),
        Math.max(0, total - 1),
      );
      setActiveParagraph(safeIdx);
      setError(null);
      setNeedsEngineConfig(false);
    }
  }, [book.id, book.lastParagraphIndex, book.paragraphCount, book.paragraphs.length, stopAllPlayback]);

  useEffect(() => {
    return () => {
      stopAllPlayback();
    };
  }, [stopAllPlayback]);

  const putMemoryCache = useCallback((key: string, blob: Blob) => {
    const cache = memoryBlobCacheRef.current;
    const prev = cache.get(key);
    if (prev) {
      memoryCacheBytesRef.current = Math.max(0, memoryCacheBytesRef.current - prev.size);
      cache.delete(key);
    }
    cache.set(key, blob);
    memoryCacheBytesRef.current += blob.size;

    while (
      cache.size > MEMORY_CACHE_LIMIT ||
      (cache.size > 1 && memoryCacheBytesRef.current > MEMORY_CACHE_MAX_BYTES)
    ) {
      const oldestKey = cache.keys().next().value;
      if (!oldestKey) break;
      const oldestBlob = cache.get(oldestKey);
      if (oldestBlob) {
        memoryCacheBytesRef.current = Math.max(0, memoryCacheBytesRef.current - oldestBlob.size);
      }
      cache.delete(oldestKey);
    }
  }, []);

  const fetchParagraphAudioBlob = useCallback(
    async (
      rawText: string,
      effectiveScriptMode: boolean,
      role: RequestRole,
      overrideGeminiVoice?: string,
      contextualStyle = '',
    ): Promise<{blob: Blob; fromCache: boolean}> => {
      const currentSettings = settingsRef.current;
      const currentDialect = bookRef.current.dialect;
      const cacheKey = computeSynthesisCacheKey(
        rawText,
        effectiveScriptMode,
        currentSettings,
        overrideGeminiVoice,
        contextualStyle,
        currentDialect,
      );

      const memHit = memoryBlobCacheRef.current.get(cacheKey);
      if (memHit) {
        memoryBlobCacheRef.current.delete(cacheKey);
        memoryBlobCacheRef.current.set(cacheKey, memHit);
        if (role === 'playback') recordCacheOutcome(true);
        return {blob: memHit, fromCache: true};
      }

      const existingFlight = inFlightRequestsRef.current.get(cacheKey);
      if (existingFlight && !existingFlight.controller.signal.aborted) {
        existingFlight.roles.add(role);
        const blob = await existingFlight.promise;
        if (role === 'playback') recordCacheOutcome(false);
        return {blob, fromCache: false};
      }

      const controller = new AbortController();
      let hitL2Cache = false;

      const promise = (async () => {
        const dbHit = await getCachedAudio(cacheKey);
        if (controller.signal.aborted) {
          throw new DOMException('Request aborted', 'AbortError');
        }
        if (dbHit) {
          hitL2Cache = true;
          putMemoryCache(cacheKey, dbHit);
          return dbHit;
        }

        const blob =
          currentSettings.ttsMode === 'gptsovits'
            ? await synthesizeGptSovits({
                text: rawText,
                scriptMode: effectiveScriptMode,
                config: currentSettings.customLocalTts,
                geminiHints: {
                  voice: currentSettings.geminiDirect.prebuiltVoice,
                  model: currentSettings.geminiDirect.model,
                  stylePrompt: currentSettings.geminiDirect.stylePrompt,
                  contextualStyle: contextualStyle || undefined,
                },
                priority: role === 'prefetch' ? 'prefetch' : 'playback',
                signal: controller.signal,
              })
            : await synthesizeGeminiDirect({
                text: rawText,
                pitchOffset: currentSettings.pitchOffset,
                scriptMode: effectiveScriptMode,
                geminiDirect: currentSettings.geminiDirect,
                contextualStyle: contextualStyle || undefined,
                overrideVoiceId: overrideGeminiVoice,
                signal: controller.signal,
              });

        putMemoryCache(cacheKey, blob);
        putCachedAudioBackground(cacheKey, blob);
        return blob;
      })();

      const entry: InFlightAudioRequest = {
        roles: new Set<RequestRole>([role]),
        controller,
        promise,
      };
      inFlightRequestsRef.current.set(cacheKey, entry);

      try {
        const blob = await promise;
        if (role === 'playback') recordCacheOutcome(hitL2Cache);
        return {blob, fromCache: hitL2Cache};
      } finally {
        if (inFlightRequestsRef.current.get(cacheKey) === entry) {
          inFlightRequestsRef.current.delete(cacheKey);
        }
      }
    },
    [putMemoryCache],
  );

  const schedulePrefetch = useCallback(
    (
      currentBook: BookDocument,
      anchorIndex: number,
      sessionId: number,
      effectiveScriptMode: boolean,
      extraHeadTexts?: string[],
      activePlayingKey?: string,
      anchorContextualStyle = '',
    ) => {
      if (Date.now() < prefetchCooldownUntilRef.current) return;

      const currentSettings = settingsRef.current;
      if (!isEngineConfigured(currentSettings)) return;

      // Tell PC backend to silently pre-synthesize the next 18 paragraphs into its local disk cache
      if (currentSettings.ttsMode === 'gptsovits') {
        const upcomingTexts = currentBook.paragraphs
          .slice(anchorIndex + 1, anchorIndex + 19)
          .map((p) => normalizeGptSovitsText(p, effectiveScriptMode))
          .filter(Boolean);
        if (upcomingTexts.length > 0) {
          triggerPcBackgroundPrefetch({
            config: currentSettings.customLocalTts,
            texts: upcomingTexts,
            geminiVoice: currentSettings.geminiDirect.prebuiltVoice,
            geminiModel: currentSettings.geminiDirect.model,
            stylePrompt: currentSettings.geminiDirect.stylePrompt,
          });
        }
      }

      const lookaheadCount = getPrefetchLookaheadCount(currentSettings);
      const currentText = currentBook.paragraphs[anchorIndex]?.trim();
      const excludeKey =
        activePlayingKey ??
        (currentText
          ? computeSynthesisCacheKey(
              currentText,
              effectiveScriptMode,
              currentSettings,
              undefined,
              anchorContextualStyle,
              currentBook.dialect,
            )
          : undefined);

      const targets = collectPrefetchTargets(
        currentBook,
        anchorIndex,
        effectiveScriptMode,
        currentSettings,
        lookaheadCount,
        excludeKey,
        extraHeadTexts,
        anchorContextualStyle,
      );

      if (targets.length === 0) {
        cancelPrefetch();
        return;
      }

      const firstUncachedTarget = targets.find((t) => !memoryBlobCacheRef.current.has(t.cacheKey));
      cancelPrefetch(firstUncachedTarget?.cacheKey ?? null);
      const epoch = prefetchEpochRef.current;
      const concurrency = getPrefetchConcurrency(currentSettings);
      let cursor = 0;

      const isStale = () =>
        prefetchEpochRef.current !== epoch ||
        playbackSessionRef.current !== sessionId ||
        bookRef.current.id !== currentBook.id ||
        statusRef.current === 'paused' ||
        Date.now() < prefetchCooldownUntilRef.current;

      const runWorker = async () => {
        // Gentle pace delay on Gemini Free Tier so background prefetch never triggers burst 429
        if (currentSettings.ttsMode === 'gemini') {
          await new Promise((r) => setTimeout(r, GEMINI_PREFETCH_PACE_MS));
        }

        while (cursor < targets.length) {
          if (isStale()) return;
          const idx = cursor;
          cursor += 1;
          const target = targets[idx];
          const slot: 1 | 2 = target.priority;

          if (memoryBlobCacheRef.current.has(target.cacheKey)) continue;

          const existingFlight = inFlightRequestsRef.current.get(target.cacheKey);
          const hasActiveFlight = Boolean(
            existingFlight && !existingFlight.controller.signal.aborted,
          );
          if (!hasActiveFlight) {
            const dbHit = await getCachedAudio(target.cacheKey);
            if (isStale()) return;
            if (dbHit) {
              putMemoryCache(target.cacheKey, dbHit);
              continue;
            }
          }

          // Playback priority: yield while foreground playback is actively waiting for uncached audio
          while (
            !isStale() &&
            (statusRef.current === 'loading' || statusRef.current === 'buffering')
          ) {
            await new Promise((r) => setTimeout(r, 250));
          }
          if (isStale()) return;

          const t0 = performance.now();
          let succeeded = false;
          for (let attempt = 0; attempt <= 1 && !succeeded; attempt += 1) {
            if (isStale()) return;
            try {
              await fetchParagraphAudioBlob(
                target.text,
                effectiveScriptMode,
                'prefetch',
                undefined,
                target.contextualStyle,
              );
              recordPrefetchDone(slot, performance.now() - t0);
              succeeded = true;
            } catch (err) {
              if (isAbortError(err) || prefetchEpochRef.current !== epoch) return;
              if (err instanceof RateLimitError) {
                prefetchCooldownUntilRef.current = Date.now() + RATE_LIMIT_PREFETCH_COOLDOWN_MS;
                console.warn('[清韵音频] 预加载触发 429 限流，进入退避冷却:', err.message);
                return;
              }
              if (err instanceof ContentBlockedError) {
                console.warn('[清韵音频] 预加载段被第三方审核拦截（跳过该预加载段）:', err.message);
                succeeded = true;
                break;
              }
              if (attempt === 0 && isTransientRetryableError(err)) {
                const backoffMs = PREFETCH_TRANSIENT_BACKOFF_MS * Math.pow(2, attempt);
                console.warn(
                  `[清韵音频] 预加载临时异常，${backoffMs}ms 后退避重试一次:`,
                  err,
                );
                await new Promise((r) => setTimeout(r, backoffMs));
                continue;
              }
              console.warn('[清韵音频] 预加载失败（不影响当前播放）:', err);
              return;
            }
          }
        }
      };

      const workerCount = Math.min(concurrency, targets.length);
      for (let w = 0; w < workerCount; w += 1) {
        void runWorker();
      }
    },
    [cancelPrefetch, fetchParagraphAudioBlob, putMemoryCache],
  );

  const playParagraphRef = useRef<
    (
      index: number,
      overrideBook?: BookDocument,
      overrideScriptMode?: boolean,
      isAutoAdvance?: boolean,
    ) => Promise<void>
  >(async () => {});

  const playChunkAtIndex = useCallback(
    async (
      targetBook: BookDocument,
      paragraphIndex: number,
      chunks: string[],
      chunkIndex: number,
      sessionId: number,
      effectiveScriptMode: boolean,
      userInitiatedStartAt: number | null,
      retryAttempt = 0,
      transientRetryCount = 0,
    ) => {
      const currentSettings = settingsRef.current;
      const chunkText = chunks[chunkIndex]?.trim();
      if (!chunkText) {
        if (chunkIndex + 1 < chunks.length) {
          await playChunkAtIndex(
            targetBook,
            paragraphIndex,
            chunks,
            chunkIndex + 1,
            sessionId,
            effectiveScriptMode,
            userInitiatedStartAt,
          );
        } else if (paragraphIndex + 1 < targetBook.paragraphs.length) {
          void playParagraphRef.current(paragraphIndex + 1, targetBook, effectiveScriptMode, true);
        } else {
          cancelPrefetch();
          setStatus('completed');
        }
        return;
      }

      activeChunkStateRef.current = {
        bookId: targetBook.id,
        paragraphIndex,
        chunks,
        chunkIndex,
      };

      const contextualStyle = analyzeParagraphInContext(
        targetBook.paragraphs,
        paragraphIndex,
      ).contextualStyle;

      const targetCacheKey = computeSynthesisCacheKey(
        chunkText,
        effectiveScriptMode,
        currentSettings,
        undefined,
        contextualStyle,
        targetBook.dialect,
      );
      const remainingChunks = chunks.slice(chunkIndex + 1);

      attachRoleIfInFlight(targetCacheKey, 'playback');
      cancelActivePlaybackRequest(targetCacheKey);

      const isL1Warm = memoryBlobCacheRef.current.has(targetCacheKey);
      if (isL1Warm) {
        const upcoming = collectPrefetchTargets(
          targetBook,
          paragraphIndex,
          effectiveScriptMode,
          currentSettings,
          getPrefetchLookaheadCount(currentSettings),
          targetCacheKey,
          remainingChunks,
          contextualStyle,
        );
        const firstUncached = upcoming.find((t) => !memoryBlobCacheRef.current.has(t.cacheKey));
        cancelPrefetch(firstUncached?.cacheKey ?? null);
      } else {
        cancelPrefetch();
      }

      if (!isL1Warm) {
        setStatus(userInitiatedStartAt === null ? 'buffering' : 'loading');
      } else if (statusRef.current !== 'playing') {
        setStatus('loading');
      }

      let nextUrl: string | null = null;
      let prevUrl: string | null = null;

      try {
        const {blob, fromCache} = await fetchParagraphAudioBlob(
          chunkText,
          effectiveScriptMode,
          'playback',
          undefined,
          contextualStyle,
        );

        if (playbackSessionRef.current !== sessionId) return;
        clearRetryCountdown();

        const audio = getAudioElement();
        prevUrl = currentObjectUrlRef.current;
        nextUrl = URL.createObjectURL(blob);
        currentObjectUrlRef.current = nextUrl;

        audio.src = nextUrl;
        audio.playbackRate = settingsRef.current.playbackRate;
        audio.preservesPitch = true;

        audio.onended = () => {
          if (playbackSessionRef.current !== sessionId) return;
          lastEndedAtRef.current = performance.now();
          if (chunkIndex + 1 < chunks.length) {
            void playChunkAtIndex(
              targetBook,
              paragraphIndex,
              chunks,
              chunkIndex + 1,
              sessionId,
              effectiveScriptMode,
              null,
            );
          } else if (paragraphIndex + 1 < bookRef.current.paragraphs.length) {
            void playParagraphRef.current(paragraphIndex + 1, undefined, undefined, true);
          } else {
            activeChunkStateRef.current = null;
            lastEndedAtRef.current = null;
            cancelPrefetch();
            setStatus('completed');
          }
        };

        audio.onerror = (ev) => {
          if (playbackSessionRef.current !== sessionId) return;
          console.error('[清韵音频] HTMLAudioElement 播放异常:', ev);
          lastEndedAtRef.current = null;
          cancelPrefetch();
          setError('音频播放异常，请点击重试。');
          setStatus('error');
        };

        await audio.play();

        if (lastEndedAtRef.current !== null) {
          recordTransitionGap(performance.now() - lastEndedAtRef.current, fromCache);
          lastEndedAtRef.current = null;
        }
        if (userInitiatedStartAt !== null) {
          recordFirstPlayLatency(performance.now() - userInitiatedStartAt);
        }

        if (prevUrl && prevUrl !== nextUrl) {
          URL.revokeObjectURL(prevUrl);
          prevUrl = null;
        }

        if (playbackSessionRef.current !== sessionId) {
          audio.pause();
          if (currentObjectUrlRef.current === nextUrl) {
            audio.removeAttribute('src');
            currentObjectUrlRef.current = null;
            URL.revokeObjectURL(nextUrl);
          }
          return;
        }

        setStatus('playing');
        schedulePrefetch(
          targetBook,
          paragraphIndex,
          sessionId,
          effectiveScriptMode,
          remainingChunks,
          targetCacheKey,
          contextualStyle,
        );
      } catch (err) {
        if (nextUrl && currentObjectUrlRef.current === nextUrl) {
          if (audioRef.current) audioRef.current.removeAttribute('src');
          currentObjectUrlRef.current = null;
          URL.revokeObjectURL(nextUrl);
        }
        if (prevUrl && prevUrl !== currentObjectUrlRef.current) {
          URL.revokeObjectURL(prevUrl);
        }

        if (playbackSessionRef.current !== sessionId || isAbortError(err)) return;

        // Zero-Disconnect Long-Text Protection: automatically wait & resume on temporary 429!
        if (err instanceof RateLimitError) {
          prefetchCooldownUntilRef.current = Date.now() + RATE_LIMIT_PREFETCH_COOLDOWN_MS;
          if (retryAttempt < MAX_AUTO_429_RETRIES) {
            setStatus('buffering');
            const shouldContinue = await waitForRateLimitCooldown(
              err.retryAfterMs,
              sessionId,
              retryAttempt + 1,
            );
            if (!shouldContinue || playbackSessionRef.current !== sessionId) return;
            await playChunkAtIndex(
              targetBook,
              paragraphIndex,
              chunks,
              chunkIndex,
              sessionId,
              effectiveScriptMode,
              null,
              retryAttempt + 1,
              transientRetryCount,
            );
            return;
          }
        }

        // Transient network / timeout single backoff retry before entering error state
        if (transientRetryCount < 1 && isTransientRetryableError(err)) {
          const backoffMs = FOREGROUND_TRANSIENT_BACKOFF_MS * Math.pow(2, transientRetryCount);
          console.warn(`[清韵音频] 当前段合成临时异常，${backoffMs}ms 后自动退避重试一次:`, err);
          setStatus('buffering');
          await new Promise((r) => setTimeout(r, backoffMs));
          if (playbackSessionRef.current !== sessionId) return;
          await playChunkAtIndex(
            targetBook,
            paragraphIndex,
            chunks,
            chunkIndex,
            sessionId,
            effectiveScriptMode,
            null,
            retryAttempt,
            transientRetryCount + 1,
          );
          return;
        }

        console.error('[清韵音频] 合成或播放失败:', err);
        clearRetryCountdown();
        lastEndedAtRef.current = null;
        cancelPrefetch();
        if (err instanceof MissingEngineConfigError) {
          setNeedsEngineConfig(true);
        }
        setError(
          err instanceof RateLimitError
            ? '今日免费 Gemini API Key 总配额已达上限（Google 每天太平洋时间零点重置），可更换一个免费 Key 或切换至本地 GPT-SoVITS 接口。'
            : err instanceof Error
              ? err.message
              : '语音合成失败，请检查网络或配置后重试。',
        );
        setStatus('error');
      }
    },
    [
      attachRoleIfInFlight,
      cancelActivePlaybackRequest,
      cancelPrefetch,
      clearRetryCountdown,
      fetchParagraphAudioBlob,
      getAudioElement,
      schedulePrefetch,
      waitForRateLimitCooldown,
    ],
  );

  const playParagraph = useCallback(
    async (
      index: number,
      overrideBook?: BookDocument,
      overrideScriptMode?: boolean,
      isAutoAdvance = false,
    ) => {
      const userInitiatedStartAt = isAutoAdvance ? null : performance.now();
      if (!isAutoAdvance) {
        lastEndedAtRef.current = null;
      }

      const targetBook = overrideBook ?? bookRef.current;
      const currentSettings = settingsRef.current;
      const effectiveScriptMode =
        overrideScriptMode !== undefined ? overrideScriptMode : currentSettings.scriptMode;

      // Prevent duplicate concurrent requests when user taps play repeatedly on the same loading paragraph
      if (
        !isAutoAdvance &&
        !overrideBook &&
        (statusRef.current === 'loading' || statusRef.current === 'buffering') &&
        activeParagraphRef.current === index
      ) {
        return;
      }

      if (overrideBook) {
        bookRef.current = overrideBook;
        prevBookIdRef.current = overrideBook.id;
      }

      if (index < 0 || index >= targetBook.paragraphs.length) {
        activeChunkStateRef.current = null;
        cancelPrefetch();
        setStatus('idle');
        return;
      }

      const rawText = targetBook.paragraphs[index]?.trim() ?? '';
      if (!rawText) {
        if (index + 1 < targetBook.paragraphs.length) {
          void playParagraph(index + 1, targetBook, effectiveScriptMode, isAutoAdvance);
        } else {
          activeChunkStateRef.current = null;
          cancelPrefetch();
          setStatus('idle');
        }
        return;
      }

      playbackSessionRef.current += 1;
      const sessionId = playbackSessionRef.current;
      clearRetryCountdown();
      clearPauseTimer();

      if (audioRef.current) {
        audioRef.current.onended = null;
        audioRef.current.onerror = null;
        audioRef.current.pause();
      }

      setPreviewingVoiceId(null);
      setError(null);
      setNeedsEngineConfig(false);
      activeParagraphRef.current = index;
      setActiveParagraph(index);
      onParagraphChangeRef.current(index);

      const voiceLabel =
        currentSettings.ttsMode === 'gptsovits'
          ? '本地 GPT-SoVITS'
          : currentSettings.geminiDirect.voiceDisplayName || currentSettings.geminiDirect.prebuiltVoice;
      const baseUrl = import.meta.env.BASE_URL || '/';

      if (typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
        try {
          navigator.mediaSession.metadata = new MediaMetadata({
            title: targetBook.title,
            artist: `${voiceLabel} · 清韵听书`,
            album: '清韵听书',
            artwork: [
              {src: `${baseUrl}pwa-192x192.png`, sizes: '192x192', type: 'image/png'},
              {src: `${baseUrl}pwa-512x512.png`, sizes: '512x512', type: 'image/png'},
            ],
          });
        } catch {
          // ignore
        }
      }

      if (effectiveScriptMode) {
        const parsed = parseScreenplayParagraph(rawText);
        if (parsed.pauseOnlyMs > 0) {
          activeChunkStateRef.current = null;
          cancelActivePlaybackRequest();
          setStatus('playing');
          schedulePrefetch(targetBook, index, sessionId, effectiveScriptMode);
          pauseTimerRef.current = window.setTimeout(() => {
            if (playbackSessionRef.current !== sessionId) return;
            if (index + 1 < targetBook.paragraphs.length) {
              void playParagraph(index + 1, targetBook, effectiveScriptMode, true);
            } else {
              cancelPrefetch();
              setStatus('idle');
            }
          }, parsed.pauseOnlyMs);
          return;
        }
      }

      unlockAudioForIOS();

      let chunksToPlay: string[] = [rawText];

      if (!isAutoAdvance) {
        const ctxStyle = analyzeParagraphInContext(targetBook.paragraphs, index).contextualStyle;
        const fullCacheKey = computeSynthesisCacheKey(
          rawText,
          effectiveScriptMode,
          currentSettings,
          undefined,
          ctxStyle,
          targetBook.dialect,
        );
        const fullInL1OrFlight =
          memoryBlobCacheRef.current.has(fullCacheKey) ||
          Boolean(
            inFlightRequestsRef.current.get(fullCacheKey) &&
              !inFlightRequestsRef.current.get(fullCacheKey)?.controller.signal.aborted,
          );

        if (!fullInL1OrFlight) {
          const fastChunks = splitParagraphForFastStart(rawText);
          if (fastChunks.length > 1) {
            const firstChunkKey = computeSynthesisCacheKey(
              fastChunks[0],
              effectiveScriptMode,
              currentSettings,
              undefined,
              ctxStyle,
              targetBook.dialect,
            );
            const firstChunkReadyOrInFlight =
              memoryBlobCacheRef.current.has(firstChunkKey) ||
              Boolean(
                inFlightRequestsRef.current.get(firstChunkKey) &&
                  !inFlightRequestsRef.current.get(firstChunkKey)?.controller.signal.aborted,
              );

            if (firstChunkReadyOrInFlight) {
              chunksToPlay = fastChunks;
            } else {
              const fullDbHit = await getCachedAudio(fullCacheKey);
              if (playbackSessionRef.current !== sessionId) return;
              if (fullDbHit) {
                putMemoryCache(fullCacheKey, fullDbHit);
                chunksToPlay = [rawText];
              } else {
                chunksToPlay = fastChunks;
              }
            }
          }
        }
      }

      await playChunkAtIndex(
        targetBook,
        index,
        chunksToPlay,
        0,
        sessionId,
        effectiveScriptMode,
        userInitiatedStartAt,
      );
    },
    [
      cancelActivePlaybackRequest,
      cancelPrefetch,
      clearPauseTimer,
      clearRetryCountdown,
      playChunkAtIndex,
      putMemoryCache,
      schedulePrefetch,
      unlockAudioForIOS,
    ],
  );

  playParagraphRef.current = playParagraph;

  // Silent warmup of first playable segment once per book selection
  useEffect(() => {
    if (!settings.autoWarmup) return;
    if (statusRef.current !== 'idle') return;
    if (book.paragraphs.length === 0) return;
    if (!isEngineConfigured(settings)) return;
    if (Date.now() < prefetchCooldownUntilRef.current) return;

    const startIdx = Math.min(
      Math.max(0, book.lastParagraphIndex ?? 0),
      Math.max(0, book.paragraphs.length - 1),
    );

    let firstPlayableRaw: string | null = null;
    let firstPlayableIdx = startIdx;
    const scanEnd = Math.min(book.paragraphs.length - 1, startIdx + 3);
    for (let i = startIdx; i <= scanEnd; i++) {
      const candidate = book.paragraphs[i]?.trim();
      if (!candidate) continue;
      if (settings.scriptMode) {
        const parsed = parseScreenplayParagraph(candidate);
        if (parsed.pauseOnlyMs > 0) continue;
      }
      firstPlayableRaw = candidate;
      firstPlayableIdx = i;
      break;
    }

    if (!firstPlayableRaw) return;

    const warmupCtxStyle = analyzeParagraphInContext(
      book.paragraphs,
      firstPlayableIdx,
    ).contextualStyle;
    const fastChunks = splitParagraphForFastStart(firstPlayableRaw);
    const warmupText = fastChunks[0];
    const fullKey = computeSynthesisCacheKey(
      firstPlayableRaw,
      settings.scriptMode,
      settings,
      undefined,
      warmupCtxStyle,
      book.dialect,
    );
    const warmupKey = computeSynthesisCacheKey(
      warmupText,
      settings.scriptMode,
      settings,
      undefined,
      warmupCtxStyle,
      book.dialect,
    );
    const bookWarmupId = `${book.id}|${warmupKey}`;

    if (warmedBookKeysRef.current.has(bookWarmupId)) return;
    if (memoryBlobCacheRef.current.has(fullKey) || memoryBlobCacheRef.current.has(warmupKey)) {
      warmedBookKeysRef.current.add(bookWarmupId);
      return;
    }

    let cancelled = false;
    const bookIdAtSchedule = book.id;

    const timer = window.setTimeout(() => {
      if (
        cancelled ||
        statusRef.current !== 'idle' ||
        bookRef.current.id !== bookIdAtSchedule ||
        Date.now() < prefetchCooldownUntilRef.current ||
        inFlightRequestsRef.current.size > 0
      ) {
        return;
      }

      void (async () => {
        const [fullDb, segDb] = await Promise.all([
          getCachedAudio(fullKey),
          warmupKey === fullKey ? Promise.resolve(null) : getCachedAudio(warmupKey),
        ]);

        if (cancelled || statusRef.current !== 'idle' || bookRef.current.id !== bookIdAtSchedule) {
          return;
        }

        if (fullDb) {
          putMemoryCache(fullKey, fullDb);
          warmedBookKeysRef.current.add(bookWarmupId);
          return;
        }
        if (segDb) {
          putMemoryCache(warmupKey, segDb);
          warmedBookKeysRef.current.add(bookWarmupId);
          return;
        }

        if (inFlightRequestsRef.current.size > 0) return;
        if (warmedBookKeysRef.current.size > 40) warmedBookKeysRef.current.clear();
        warmedBookKeysRef.current.add(bookWarmupId);

        try {
          await fetchParagraphAudioBlob(
            warmupText,
            settingsRef.current.scriptMode,
            'prefetch',
            undefined,
            warmupCtxStyle,
          );
        } catch (err) {
          if (err instanceof RateLimitError) {
            prefetchCooldownUntilRef.current = Date.now() + RATE_LIMIT_PREFETCH_COOLDOWN_MS;
          }
        }
      })();
    }, WARMUP_DEBOUNCE_MS);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    book.id,
    book.contentLoaded,
    book.paragraphs.length,
    book.lastParagraphIndex,
    fetchParagraphAudioBlob,
    putMemoryCache,
    settings,
  ]);

  const togglePlayPause = useCallback(() => {
    const currentStatus = statusRef.current;

    if (currentStatus === 'playing') {
      clearRetryCountdown();
      clearPauseTimer();
      cancelPrefetch();
      if (audioRef.current) audioRef.current.pause();
      setStatus('paused');
      return;
    }

    if (currentStatus === 'paused') {
      if (
        audioRef.current &&
        audioRef.current.src &&
        audioRef.current.src !== SILENT_WAV_DATA_URI &&
        !audioRef.current.ended
      ) {
        const resumeSessionId = playbackSessionRef.current;
        audioRef.current
          .play()
          .then(() => {
            if (playbackSessionRef.current !== resumeSessionId) return;
            setStatus('playing');
            const chunkState = activeChunkStateRef.current;
            const remaining =
              chunkState &&
              chunkState.bookId === bookRef.current.id &&
              chunkState.paragraphIndex === activeParagraphRef.current
                ? chunkState.chunks.slice(chunkState.chunkIndex + 1)
                : undefined;
            schedulePrefetch(
              bookRef.current,
              activeParagraphRef.current,
              resumeSessionId,
              settingsRef.current.scriptMode,
              remaining,
            );
          })
          .catch(() => void playParagraph(activeParagraphRef.current));
      } else {
        void playParagraph(activeParagraphRef.current);
      }
      return;
    }

    if (currentStatus === 'loading' || currentStatus === 'buffering') {
      stopAllPlayback();
      return;
    }

    unlockAudioForIOS();
    void playParagraph(activeParagraphRef.current);
  }, [
    cancelPrefetch,
    clearPauseTimer,
    clearRetryCountdown,
    playParagraph,
    schedulePrefetch,
    stopAllPlayback,
    unlockAudioForIOS,
  ]);

  const selectParagraphWithoutPlay = useCallback(
    (index: number) => {
      clearRetryCountdown();
      cancelPrefetch();
      if (statusRef.current === 'paused') {
        stopAllPlayback();
      }
      activeParagraphRef.current = index;
      setActiveParagraph(index);
      onParagraphChangeRef.current(index);
    },
    [cancelPrefetch, clearRetryCountdown, stopAllPlayback],
  );

  const prevParagraph = useCallback(() => {
    const target = Math.max(0, activeParagraphRef.current - 1);
    const currentStatus = statusRef.current;
    if (
      currentStatus === 'playing' ||
      currentStatus === 'loading' ||
      currentStatus === 'buffering'
    ) {
      unlockAudioForIOS();
      void playParagraph(target);
    } else {
      selectParagraphWithoutPlay(target);
    }
  }, [playParagraph, selectParagraphWithoutPlay, unlockAudioForIOS]);

  const nextParagraph = useCallback(() => {
    const maxIdx = Math.max(0, bookRef.current.paragraphs.length - 1);
    const target = Math.min(maxIdx, activeParagraphRef.current + 1);
    const currentStatus = statusRef.current;
    if (
      currentStatus === 'playing' ||
      currentStatus === 'loading' ||
      currentStatus === 'buffering'
    ) {
      unlockAudioForIOS();
      void playParagraph(target);
    } else {
      selectParagraphWithoutPlay(target);
    }
  }, [playParagraph, selectParagraphWithoutPlay, unlockAudioForIOS]);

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
      // ignore
    }
  }, [nextParagraph, prevParagraph, status, togglePlayPause]);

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

  const previewVoice = useCallback(
    async (voiceId: string) => {
      stopAllPlayback();
      unlockAudioForIOS();
      setError(null);
      setNeedsEngineConfig(false);
      setPreviewingVoiceId(voiceId);

      const sessionId = playbackSessionRef.current;
      let nextUrl: string | null = null;
      let prevUrl: string | null = null;

      try {
        const {blob} = await fetchParagraphAudioBlob(
          DEFAULT_AUDITION_TEXT,
          true,
          'playback',
          settingsRef.current.ttsMode === 'gemini' ? voiceId : undefined,
        );
        if (playbackSessionRef.current !== sessionId) return;

        const audio = getAudioElement();
        prevUrl = currentObjectUrlRef.current;
        nextUrl = URL.createObjectURL(blob);
        currentObjectUrlRef.current = nextUrl;

        audio.src = nextUrl;
        audio.playbackRate = settingsRef.current.playbackRate;
        audio.preservesPitch = true;
        audio.onended = () => setPreviewingVoiceId(null);
        audio.onerror = () => setPreviewingVoiceId(null);

        await audio.play();
        if (prevUrl && prevUrl !== nextUrl) {
          URL.revokeObjectURL(prevUrl);
          prevUrl = null;
        }
      } catch (err) {
        if (nextUrl && currentObjectUrlRef.current === nextUrl) {
          if (audioRef.current) audioRef.current.removeAttribute('src');
          currentObjectUrlRef.current = null;
          URL.revokeObjectURL(nextUrl);
        }
        if (prevUrl && prevUrl !== currentObjectUrlRef.current) {
          URL.revokeObjectURL(prevUrl);
        }
        setPreviewingVoiceId(null);
        if (playbackSessionRef.current !== sessionId || isAbortError(err)) return;
        if (err instanceof MissingEngineConfigError) {
          setNeedsEngineConfig(true);
        }
        setError(err instanceof Error ? err.message : '音色试听失败，请检查引擎配置');
      }
    },
    [fetchParagraphAudioBlob, getAudioElement, stopAllPlayback, unlockAudioForIOS],
  );

  const exportCurrentAudio = useCallback(async () => {
    const currentBook = bookRef.current;
    const currentSettings = settingsRef.current;

    setIsExporting(true);
    setError(null);
    setNeedsEngineConfig(false);
    try {
      const textToExport =
        currentBook.paragraphs[activeParagraphRef.current] ?? currentBook.paragraphs[0];
      if (!textToExport) return;

      const {blob} = await fetchParagraphAudioBlob(
        textToExport,
        currentSettings.scriptMode,
        'export',
      );

      const voiceLabel =
        currentSettings.ttsMode === 'gptsovits'
          ? 'GPT-SoVITS'
          : currentSettings.geminiDirect.voiceDisplayName || currentSettings.geminiDirect.prebuiltVoice;
      const ext = blob.type.includes('mpeg') ? 'mp3' : 'wav';
      const downloadUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = downloadUrl;
      a.download = `${currentBook.title.slice(0, 16)}-第${activeParagraphRef.current + 1}段-${voiceLabel}.${ext}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(downloadUrl), 4000);
    } catch (err) {
      if (isAbortError(err)) return;
      if (err instanceof MissingEngineConfigError) {
        setNeedsEngineConfig(true);
      }
      setError(err instanceof Error ? err.message : '导出音频失败');
    } finally {
      setIsExporting(false);
    }
  }, [fetchParagraphAudioBlob]);

  const clearError = useCallback(() => {
    setError(null);
    setNeedsEngineConfig(false);
  }, []);

  return useMemo(
    () => ({
      status,
      activeParagraph,
      rateLimitNotice,
      error,
      needsEngineConfig,
      clearError,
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
      selectParagraphWithoutPlay,
    }),
    [
      activeParagraph,
      clearError,
      error,
      exportCurrentAudio,
      isExporting,
      needsEngineConfig,
      nextParagraph,
      playParagraph,
      prevParagraph,
      previewVoice,
      previewingVoiceId,
      rateLimitNotice,
      selectParagraphWithoutPlay,
      setSleepTimer,
      sleepMinutesRemaining,
      status,
      stopAllPlayback,
      togglePlayPause,
      unlockAudioForIOS,
    ],
  );
}
