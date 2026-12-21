import React, {useCallback, useEffect, useRef, useState} from 'react';
import {ClipboardPaste, FileText, Loader2, Play, Upload, X} from 'lucide-react';
import type {BookDocument} from '../types/reader';
import {hasScreenplayCues} from '../utils/scriptParser';
import {
  detectDialect,
  estimateListeningMinutes,
  extractTitleFromText,
  parseTextInBackground,
} from '../utils/textParser';
import {BottomSheet} from './BottomSheet';

interface ImportSheetProps {
  open: boolean;
  onUnlockAudio: () => void;
  onImport: (book: BookDocument, options?: {autoPlay?: boolean; enableScriptMode?: boolean}) => void;
  onClose: () => void;
}

function isAbortErrorLike(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && (err as {name?: string}).name === 'AbortError');
}

export const ImportSheet: React.FC<ImportSheetProps> = ({
  open,
  onUnlockAudio,
  onImport,
  onClose,
}) => {
  const [title, setTitle] = useState('');
  const [charCount, setCharCount] = useState(0);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [isParsing, setIsParsing] = useState(false);
  const [parseProgress, setParseProgress] = useState(0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  // Uncontrolled textarea + rAF counter + Web Worker / incremental splitting = zero lag on 50,000+ chars
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const countRafRef = useRef<number | null>(null);
  const parseAbortRef = useRef<AbortController | null>(null);

  const abortActiveParse = useCallback(() => {
    if (parseAbortRef.current) {
      parseAbortRef.current.abort();
      parseAbortRef.current = null;
    }
  }, []);

  const cancelParsing = useCallback(() => {
    abortActiveParse();
    setIsParsing(false);
    setParseProgress(0);
    setStatusNotice('已取消导入解析。');
  }, [abortActiveParse]);

  const handleClose = useCallback(() => {
    abortActiveParse();
    setIsParsing(false);
    setParseProgress(0);
    onClose();
  }, [abortActiveParse, onClose]);

  useEffect(() => {
    return () => {
      abortActiveParse();
      if (countRafRef.current !== null) {
        window.cancelAnimationFrame(countRafRef.current);
      }
    };
  }, [abortActiveParse]);

  const handleTextareaInput = () => {
    if (countRafRef.current !== null) return;
    countRafRef.current = window.requestAnimationFrame(() => {
      countRafRef.current = null;
      setCharCount(textareaRef.current?.value.length ?? 0);
    });
  };

  const resetForm = () => {
    if (countRafRef.current !== null) {
      window.cancelAnimationFrame(countRafRef.current);
      countRafRef.current = null;
    }
    setTitle('');
    setCharCount(0);
    setParseProgress(0);
    setStatusNotice(null);
    if (textareaRef.current) {
      textareaRef.current.value = '';
    }
  };

  const createBookFromRawAsync = async (
    rawText: string,
    signal: AbortSignal,
    customTitle?: string,
  ): Promise<{book: BookDocument; detectedScript: boolean} | null> => {
    const segs = await parseTextInBackground(rawText, {
      signal,
      onProgress: (pct) => {
        if (!signal.aborted) {
          setParseProgress(pct);
        }
      },
    });
    if (segs.length === 0) return null;
    let totalChars = 0;
    for (let i = 0; i < segs.length; i++) {
      totalChars += segs[i].length;
    }
    const detectedScript = hasScreenplayCues(rawText.slice(0, 6000));

    return {
      detectedScript,
      book: {
        id: `user-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        title: customTitle?.trim() || extractTitleFromText(rawText),
        author: detectedScript ? '导入剧本' : '我的长文',
        dialect: detectDialect(rawText),
        paragraphs: segs,
        paragraphCount: segs.length,
        contentLoaded: true,
        charCount: totalChars,
        lastParagraphIndex: 0,
        bookmarks: [],
        createdAt: Date.now(),
      },
    };
  };

  const handleClipboardPasteAndPlay = async () => {
    if (isParsing) return;
    onUnlockAudio();
    setStatusNotice(null);

    if (!navigator.clipboard?.readText) {
      setStatusNotice('当前浏览器不支持自动读剪贴板，请长按下方文本框粘贴后点「导入并朗读」。');
      textareaRef.current?.focus();
      return;
    }

    const controller = new AbortController();
    try {
      const clipText = (await navigator.clipboard.readText()).trim();
      if (!clipText) {
        setStatusNotice('剪贴板里暂时没有文字，请先复制文章或小说章节后再试。');
        return;
      }

      abortActiveParse();
      parseAbortRef.current = controller;
      setIsParsing(true);
      setParseProgress(0);

      const result = await createBookFromRawAsync(clipText, controller.signal, title);
      if (controller.signal.aborted) return;
      if (!result) {
        setStatusNotice('剪贴板内容为空白，无法生成段落。');
        return;
      }

      onImport(result.book, {
        autoPlay: true,
        enableScriptMode: result.detectedScript ? true : undefined,
      });
      resetForm();
      onClose();
    } catch (err) {
      if (isAbortErrorLike(err) || controller.signal.aborted) return;
      setStatusNotice('iOS 提示未授予剪贴板权限，请轻点下方文本框直接粘贴，再点「导入并朗读」。');
      textareaRef.current?.focus();
    } finally {
      if (parseAbortRef.current === controller) {
        parseAbortRef.current = null;
      }
      setIsParsing(false);
      setParseProgress(0);
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setStatusNotice(null);

    try {
      const buffer = await file.arrayBuffer();
      let decoded = new TextDecoder('utf-8', {fatal: false}).decode(buffer);
      const replacementCount = (decoded.match(/\uFFFD/g) ?? []).length;
      if (replacementCount > 8) {
        try {
          decoded = new TextDecoder('gbk').decode(buffer);
        } catch {
          // keep UTF-8
        }
      }

      const baseName = file.name.replace(/\.(txt|md|markdown)$/i, '');
      if (!title.trim()) setTitle(baseName);
      if (textareaRef.current) {
        textareaRef.current.value = decoded;
      }
      setCharCount(decoded.length);
    } catch {
      setStatusNotice('文件读取失败，请确认文件为 TXT 或 Markdown 文本格式。');
    } finally {
      e.target.value = '';
    }
  };

  const submitBook = async (autoPlay: boolean) => {
    if (isParsing) return;
    if (autoPlay) onUnlockAudio();
    const rawText = textareaRef.current?.value ?? '';
    if (!rawText.trim()) {
      setStatusNotice('请先粘贴或选择要朗读的文字内容。');
      return;
    }

    abortActiveParse();
    const controller = new AbortController();
    parseAbortRef.current = controller;
    setIsParsing(true);
    setParseProgress(0);
    setStatusNotice(null);

    try {
      const result = await createBookFromRawAsync(rawText, controller.signal, title);
      if (controller.signal.aborted) return;
      if (!result) {
        setStatusNotice('文本内容为空白，请检查后重试。');
        return;
      }
      onImport(result.book, {
        autoPlay,
        enableScriptMode: result.detectedScript ? true : undefined,
      });
      resetForm();
      onClose();
    } catch (err) {
      if (isAbortErrorLike(err) || controller.signal.aborted) return;
      setStatusNotice(err instanceof Error ? err.message : '文本解析失败，请重试。');
    } finally {
      if (parseAbortRef.current === controller) {
        parseAbortRef.current = null;
      }
      setIsParsing(false);
      setParseProgress(0);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void submitBook(true);
  };

  const estMinutes = charCount > 0 ? estimateListeningMinutes(charCount) : 0;

  return (
    <BottomSheet
      open={open}
      onClose={handleClose}
      title="极速导入长文或小说"
      subtitle="支持 5,000～100,000 字后台解析 · 原文完整保留不删改 · 自动存入 IndexedDB"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <button
          type="button"
          disabled={isParsing}
          onClick={() => void handleClipboardPasteAndPlay()}
          className="flex min-h-[50px] w-full items-center justify-center gap-2 rounded-2xl px-4 text-sm font-semibold shadow-sm active:scale-[0.98] disabled:opacity-55"
          style={{
            backgroundColor: 'var(--accent)',
            color: 'var(--accent-fg)',
          }}
        >
          {isParsing ? (
            <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
          ) : (
            <ClipboardPaste className="h-4 w-4 shrink-0" />
          )}
          <span>{isParsing ? `正在切分长文… ${parseProgress}%` : '一键粘贴剪贴板并立刻朗读'}</span>
        </button>

        {isParsing && (
          <div
            className="rounded-xl px-3.5 py-2.5"
            style={{
              backgroundColor: 'var(--bg-surface)',
              border: '1px solid var(--border-subtle)',
            }}
          >
            <div className="mb-1.5 flex items-center justify-between text-xs">
              <span style={{color: 'var(--text-secondary)'}}>
                后台解析进度：{parseProgress}%
              </span>
              <button
                type="button"
                onClick={cancelParsing}
                className="inline-flex items-center gap-1 rounded-lg px-2 py-0.5 font-medium"
                style={{color: 'var(--accent)'}}
              >
                <X className="h-3.5 w-3.5" />
                <span>取消解析</span>
              </button>
            </div>
            <div
              className="h-1.5 w-full overflow-hidden rounded-full"
              style={{backgroundColor: 'var(--border-subtle)'}}
            >
              <div
                className="h-full transition-all duration-150"
                style={{
                  width: `${Math.max(4, parseProgress)}%`,
                  backgroundColor: 'var(--accent)',
                }}
              />
            </div>
          </div>
        )}

        <div>
          <input
            ref={fileInputRef}
            type="file"
            accept=".txt,.md,.markdown,text/plain,text/markdown"
            onChange={handleFileChange}
            className="hidden"
          />
          <button
            type="button"
            disabled={isParsing}
            onClick={() => fileInputRef.current?.click()}
            className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-2xl px-4 py-2 text-xs font-medium disabled:opacity-55 sm:text-sm"
            style={{
              backgroundColor: 'var(--bg-surface)',
              border: '1px dashed var(--border-strong)',
              color: 'var(--text-primary)',
            }}
          >
            <Upload className="h-4 w-4 shrink-0" style={{color: 'var(--accent)'}} />
            <span>从手机文件导入整本 TXT / Markdown</span>
          </button>
        </div>

        {statusNotice && (
          <p
            className="rounded-xl px-3.5 py-2.5 text-xs leading-relaxed"
            style={{
              backgroundColor: 'var(--bg-surface)',
              border: '1px solid var(--border-strong)',
              color: 'var(--text-secondary)',
            }}
          >
            {statusNotice}
          </p>
        )}

        <div>
          <label
            htmlFor="import-book-title"
            className="mb-1 block text-xs font-medium"
            style={{color: 'var(--text-secondary)'}}
          >
            标题（留空自动提取首行）
          </label>
          <input
            id="import-book-title"
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="例如：长篇小说第一章"
            className="w-full rounded-xl px-3.5 py-2.5 text-sm outline-none"
            style={{
              backgroundColor: 'var(--bg-surface)',
              border: '1px solid var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          />
        </div>

        <div>
          <div className="mb-1 flex items-center justify-between">
            <label
              htmlFor="import-book-content"
              className="text-xs font-medium"
              style={{color: 'var(--text-secondary)'}}
            >
              或长按下方直接粘贴正文
            </label>
            <span className="tabular-nums text-xs" style={{color: 'var(--text-muted)'}}>
              {charCount.toLocaleString()} 字{estMinutes > 0 ? ` · 约 ${estMinutes} 分钟` : ''}
            </span>
          </div>
          <textarea
            id="import-book-content"
            ref={textareaRef}
            rows={7}
            defaultValue=""
            onInput={handleTextareaInput}
            placeholder="粘贴几千到几万字的小说、文章或带（轻叹）（停顿）的剧本…"
            className="w-full resize-none rounded-2xl p-3.5 text-sm leading-relaxed outline-none"
            style={{
              backgroundColor: 'var(--bg-surface)',
              border: '1px solid var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          />
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <button
            type="button"
            disabled={isParsing || charCount === 0}
            onClick={() => void submitBook(false)}
            className="flex min-h-[46px] items-center justify-center gap-1.5 rounded-xl text-xs font-medium disabled:opacity-45 sm:text-sm"
            style={{
              backgroundColor: 'var(--bg-surface)',
              border: '1px solid var(--border-strong)',
              color: 'var(--text-primary)',
            }}
          >
            <FileText className="h-4 w-4" />
            <span>{isParsing ? `解析中 ${parseProgress}%` : '加入书架'}</span>
          </button>

          <button
            type="submit"
            disabled={isParsing || charCount === 0}
            className="flex min-h-[46px] items-center justify-center gap-1.5 rounded-xl text-xs font-semibold active:scale-[0.98] disabled:opacity-45 sm:text-sm"
            style={{
              backgroundColor: 'var(--accent)',
              color: 'var(--accent-fg)',
            }}
          >
            {isParsing ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Play className="h-4 w-4" />
            )}
            <span>{isParsing ? `解析中 ${parseProgress}%` : '导入并朗读'}</span>
          </button>
        </div>
      </form>
    </BottomSheet>
  );
};
