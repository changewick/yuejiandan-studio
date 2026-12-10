import React, {useRef, useState} from 'react';
import {ClipboardPaste, FileText, Play, Upload} from 'lucide-react';
import type {BookDocument, Dialect} from '../types/reader';
import {hasScreenplayCues} from '../utils/scriptParser';
import {
  detectDialect,
  extractTitleFromText,
  splitIntoParagraphs,
} from '../utils/textParser';
import {BottomSheet} from './BottomSheet';

interface ImportSheetProps {
  open: boolean;
  onUnlockAudio: () => void;
  onImport: (book: BookDocument, options?: {autoPlay?: boolean; enableScriptMode?: boolean}) => void;
  onClose: () => void;
}

export const ImportSheet: React.FC<ImportSheetProps> = ({
  open,
  onUnlockAudio,
  onImport,
  onClose,
}) => {
  const [title, setTitle] = useState('');
  const [author, setAuthor] = useState('');
  const [content, setContent] = useState('');
  const [dialect, setDialect] = useState<Dialect>('mandarin');
  const [dialectManual, setDialectManual] = useState(false);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const paragraphs = splitIntoParagraphs(content);
  const charCount = paragraphs.reduce((acc, p) => acc + p.length, 0);

  const handleContentChange = (val: string) => {
    setContent(val);
    setStatusNotice(null);
    if (!dialectManual && val.trim().length > 10) {
      setDialect(detectDialect(val));
    }
  };

  const resetForm = () => {
    setTitle('');
    setAuthor('');
    setContent('');
    setDialectManual(false);
    setStatusNotice(null);
  };

  const createBookFromRaw = (rawText: string, customTitle?: string, customAuthor?: string, chosenDialect?: Dialect): BookDocument | null => {
    const segs = splitIntoParagraphs(rawText);
    if (segs.length === 0) return null;
    const totalChars = segs.reduce((acc, p) => acc + p.length, 0);
    const detected = chosenDialect ?? detectDialect(rawText);

    return {
      id: `user-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      title: customTitle?.trim() || extractTitleFromText(rawText),
      author: customAuthor?.trim() || (hasScreenplayCues(rawText) ? '粘贴剧本' : '我的导入文稿'),
      dialect: detected,
      paragraphs: segs,
      charCount: totalChars,
      lastParagraphIndex: 0,
      bookmarks: [],
      createdAt: Date.now(),
    };
  };

  // One-tap paste from clipboard and immediately start Gemini TTS playback
  const handleClipboardPasteAndPlay = async () => {
    // Synchronously unlock iPhone Safari audio inside direct tap gesture before awaiting clipboard
    onUnlockAudio();
    setStatusNotice(null);

    if (!navigator.clipboard?.readText) {
      setStatusNotice('当前浏览器暂不支持自动读取剪贴板，请直接长按下方输入框粘贴后点击「立刻朗读」。');
      textareaRef.current?.focus();
      return;
    }

    try {
      const clipText = (await navigator.clipboard.readText()).trim();
      if (!clipText) {
        setStatusNotice('剪贴板里暂时没有文字，请先复制剧本或文章后再试。');
        return;
      }

      const newBook = createBookFromRaw(clipText);
      if (!newBook) {
        setStatusNotice('剪贴板内容为空白，无法生成朗读段落。');
        return;
      }

      const detectedScript = hasScreenplayCues(clipText);
      onImport(newBook, {
        autoPlay: true,
        enableScriptMode: detectedScript ? true : undefined,
      });
      resetForm();
      onClose();
    } catch {
      setStatusNotice('iOS 提示未授予剪贴板权限，请轻点下方文本框粘贴后点击「加入并立刻朗读」。');
      textareaRef.current?.focus();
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
          // keep UTF-8 decode
        }
      }

      const baseName = file.name.replace(/\.(txt|md|markdown)$/i, '');
      if (!title.trim()) setTitle(baseName);
      handleContentChange(decoded);
    } catch {
      setStatusNotice('文件读取失败，请确认文件为 TXT 或 Markdown 文本格式。');
    } finally {
      e.target.value = '';
    }
  };

  const submitBook = (autoPlay: boolean) => {
    if (autoPlay) onUnlockAudio();
    const newBook = createBookFromRaw(content, title, author, dialect);
    if (!newBook) return;
    const detectedScript = hasScreenplayCues(content);
    onImport(newBook, {
      autoPlay,
      enableScriptMode: detectedScript ? true : undefined,
    });
    resetForm();
    onClose();
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    submitBook(true);
  };

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title="导入文字或剧本"
      subtitle="从聊天里复制剧本后可一键粘贴并立刻朗读"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {/* Highlighted 1-tap Clipboard Paste & Play CTA */}
        <button
          type="button"
          onClick={() => void handleClipboardPasteAndPlay()}
          className="flex min-h-[52px] w-full items-center justify-center gap-2 rounded-2xl px-4 text-sm font-semibold shadow-sm transition-transform active:scale-[0.98]"
          style={{
            backgroundColor: 'var(--accent)',
            color: 'var(--accent-fg)',
          }}
        >
          <ClipboardPaste className="h-4 w-4 shrink-0" />
          <span>一键粘贴剪贴板并立刻朗读</span>
        </button>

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

        {/* Local TXT/MD file upload trigger */}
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
            onClick={() => fileInputRef.current?.click()}
            className="flex min-h-[46px] w-full items-center justify-center gap-2 rounded-2xl px-4 py-2.5 text-xs font-medium transition-colors sm:text-sm"
            style={{
              backgroundColor: 'var(--bg-surface)',
              border: '1px dashed var(--border-strong)',
              color: 'var(--text-primary)',
            }}
          >
            <Upload className="h-4 w-4 shrink-0" style={{color: 'var(--accent)'}} />
            <span>从 iPhone 文件 / 电脑导入 TXT 或 Markdown</span>
          </button>
        </div>

        {/* Title & Author */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-medium" style={{color: 'var(--text-secondary)'}}>
              标题（留空将自动提取首行）
            </label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="例如：深夜剧本片段"
              className="w-full rounded-xl px-3.5 py-2.5 text-sm outline-none"
              style={{
                backgroundColor: 'var(--bg-surface)',
                border: '1px solid var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium" style={{color: 'var(--text-secondary)'}}>
              作者或来源（可选）
            </label>
            <input
              type="text"
              value={author}
              onChange={(e) => setAuthor(e.target.value)}
              placeholder="例如：伴读剧本"
              className="w-full rounded-xl px-3.5 py-2.5 text-sm outline-none"
              style={{
                backgroundColor: 'var(--bg-surface)',
                border: '1px solid var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            />
          </div>
        </div>

        {/* Recommended Dialect */}
        <div>
          <label className="mb-1.5 block text-xs font-medium" style={{color: 'var(--text-secondary)'}}>
            默认朗读语言
          </label>
          <div
            className="grid grid-cols-2 gap-1 rounded-xl p-1"
            style={{backgroundColor: 'var(--bg-surface)'}}
          >
            {(
              [
                {id: 'mandarin', label: '普通话女声'},
                {id: 'cantonese', label: '粤语女声（广东话）'},
              ] as const
            ).map((item) => {
              const active = dialect === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setDialect(item.id);
                    setDialectManual(true);
                  }}
                  className="min-h-[40px] rounded-lg text-xs font-medium transition-colors"
                  style={{
                    backgroundColor: active ? 'var(--bg-elevated)' : 'transparent',
                    color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
                    boxShadow: active ? '0 1px 4px rgba(0,0,0,0.08)' : 'none',
                  }}
                >
                  {item.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Text body */}
        <div>
          <div className="mb-1 flex items-center justify-between">
            <label className="text-xs font-medium" style={{color: 'var(--text-secondary)'}}>
              正文内容（支持（轻叹）、（低声）、（停顿）等剧本情绪提示）
            </label>
            <span className="tabular-nums text-xs" style={{color: 'var(--text-muted)'}}>
              {paragraphs.length} 段 · {charCount.toLocaleString()} 字
            </span>
          </div>
          <textarea
            ref={textareaRef}
            rows={6}
            value={content}
            onChange={(e) => handleContentChange(e.target.value)}
            placeholder="在这里粘贴你想听的剧本、散文或小说章节，如：（轻叹）忙完这一整天，先歇一会儿吧…"
            className="w-full resize-none rounded-2xl p-3.5 text-sm leading-relaxed outline-none"
            style={{
              backgroundColor: 'var(--bg-surface)',
              border: '1px solid var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          />
        </div>

        {/* Manual submit buttons */}
        <div className="grid grid-cols-2 gap-2.5">
          <button
            type="button"
            disabled={paragraphs.length === 0}
            onClick={() => submitBook(false)}
            className="flex min-h-[46px] items-center justify-center gap-1.5 rounded-xl text-xs font-medium transition-colors disabled:opacity-45 sm:text-sm"
            style={{
              backgroundColor: 'var(--bg-surface)',
              border: '1px solid var(--border-strong)',
              color: 'var(--text-primary)',
            }}
          >
            <FileText className="h-4 w-4" />
            <span>仅加入书架</span>
          </button>

          <button
            type="submit"
            disabled={paragraphs.length === 0}
            className="flex min-h-[46px] items-center justify-center gap-1.5 rounded-xl text-xs font-semibold transition-transform active:scale-[0.98] disabled:opacity-45 sm:text-sm"
            style={{
              backgroundColor: 'var(--accent)',
              color: 'var(--accent-fg)',
            }}
          >
            <Play className="h-4 w-4" />
            <span>加入并立刻朗读</span>
          </button>
        </div>
      </form>
    </BottomSheet>
  );
};
