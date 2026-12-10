import React, {useEffect, useState} from 'react';
import {
  Check,
  Clock,
  Drama,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Server,
  Sparkles,
  Trash2,
  Volume2,
} from 'lucide-react';
import {
  GEMINI_PREBUILT_VOICES,
  GEMINI_TTS_MODELS,
  VOICE_PROFILES,
} from '../data/voices';
import type {
  Dialect,
  GptSovitsLang,
  ReaderSettings,
} from '../types/reader';
import {clearAudioCache, getAudioCacheStats} from '../utils/audioCache';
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
  const [dialectFilter, setDialectFilter] = useState<'all' | Dialect>('all');
  const [showApiKey, setShowApiKey] = useState(false);
  const [cacheStats, setCacheStats] = useState<{count: number; bytes: number}>({count: 0, bytes: 0});
  const [clearingCache, setClearingCache] = useState(false);

  useEffect(() => {
    if (!open) return;
    getAudioCacheStats().then(setCacheStats);
  }, [open]);

  const filteredVoices =
    dialectFilter === 'all'
      ? VOICE_PROFILES
      : VOICE_PROFILES.filter((v) => v.dialect === dialectFilter);

  const isGeminiMode = settings.ttsMode === 'gemini';
  const hasGeminiKey = settings.geminiDirect.apiKey.trim().length > 0;
  const hasGptSovitsUrl = settings.customLocalTts.endpointUrl.trim().length > 0;

  const handleClearCache = async () => {
    setClearingCache(true);
    await clearAudioCache();
    setCacheStats({count: 0, bytes: 0});
    setClearingCache(false);
  };

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title="语音设置与朗读引擎"
      subtitle={
        isGeminiMode
          ? `纯前端直连 · ${settings.geminiDirect.model} (${settings.geminiDirect.prebuiltVoice})`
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
                <label
                  htmlFor="gemini-tts-model"
                  className="mb-1.5 block text-xs font-medium"
                  style={{color: 'var(--text-secondary)'}}
                >
                  TTS 语音模型
                </label>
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

              {/* Prebuilt Female Voice Selector (Aoede / Kore / Leda / Zephyr) */}
              <div>
                <div className="mb-1.5 flex items-baseline justify-between">
                  <span className="text-xs font-medium" style={{color: 'var(--text-secondary)'}}>
                    免费预置女声声底
                  </span>
                  <span className="text-[11px]" style={{color: 'var(--text-muted)'}}>
                    支持 iOS Safari 自动转 WAV 播放
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {GEMINI_PREBUILT_VOICES.map((pv) => {
                    const active = settings.geminiDirect.prebuiltVoice === pv.id;
                    return (
                      <button
                        key={pv.id}
                        type="button"
                        onClick={() =>
                          onUpdate({
                            geminiDirect: {...settings.geminiDirect, prebuiltVoice: pv.id},
                          })
                        }
                        className="min-h-[48px] rounded-xl px-2.5 py-2 text-left transition-colors"
                        style={{
                          backgroundColor: active ? 'var(--accent)' : 'var(--bg-elevated)',
                          color: active ? 'var(--accent-fg)' : 'var(--text-primary)',
                          border: active
                            ? '1px solid var(--accent)'
                            : '1px solid var(--border-subtle)',
                        }}
                      >
                        <div className="text-xs font-semibold leading-tight">{pv.label}</div>
                        <div
                          className="mt-0.5 text-[10px] leading-tight"
                          style={{
                            color: active ? 'var(--accent-fg)' : 'var(--text-muted)',
                            opacity: active ? 0.9 : 1,
                          }}
                        >
                          {pv.tag}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            </section>

            {/* Gemini Voice Style Personas */}
            <section>
              <div className="mb-3 flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold">朗读风格预设（可试听）</h3>
                <div
                  className="flex items-center gap-1 rounded-lg p-0.5"
                  style={{backgroundColor: 'var(--bg-surface)'}}
                >
                  {(
                    [
                      {id: 'all', label: '全部'},
                      {id: 'mandarin', label: '普通话'},
                      {id: 'cantonese', label: '粤语'},
                    ] as const
                  ).map((tab) => {
                    const active = dialectFilter === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setDialectFilter(tab.id)}
                        className="min-h-[34px] rounded-md px-2.5 text-xs font-medium whitespace-nowrap transition-colors"
                        style={{
                          backgroundColor: active ? 'var(--bg-elevated)' : 'transparent',
                          color: active ? 'var(--text-primary)' : 'var(--text-muted)',
                        }}
                      >
                        {tab.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-2.5">
                {filteredVoices.map((voice) => {
                  const selected = settings.voiceId === voice.id;
                  const isPreviewing = previewingVoiceId === voice.id;
                  return (
                    <div
                      key={voice.id}
                      className="flex items-center justify-between gap-3 rounded-2xl p-3.5 transition-colors"
                      style={{
                        backgroundColor: selected ? 'var(--accent-soft)' : 'var(--bg-surface)',
                        border: selected
                          ? '1.5px solid var(--accent)'
                          : '1px solid var(--border-subtle)',
                      }}
                    >
                      <button
                        type="button"
                        onClick={() =>
                          onUpdate({
                            voiceId: voice.id,
                            geminiDirect: {
                              ...settings.geminiDirect,
                              prebuiltVoice: voice.defaultPrebuiltVoice,
                            },
                          })
                        }
                        className="min-w-0 flex-1 text-left"
                      >
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                          <span className="text-sm font-semibold">{voice.name}</span>
                          <span className="text-xs" style={{color: 'var(--text-muted)'}}>
                            {voice.subtitle} · 推荐 {voice.defaultPrebuiltVoice}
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
                          {voice.description}
                        </p>
                      </button>

                      <button
                        type="button"
                        onClick={() => onPreviewVoice(voice.id)}
                        className="flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-xl px-3 text-xs font-medium whitespace-nowrap transition-opacity active:scale-[0.97]"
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
                  );
                })}
              </div>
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
              <span>醇厚御姐</span>
              <span>默认</span>
              <span>轻盈清亮</span>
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
