import React, {useRef, useState} from 'react';
import {ClipboardPaste, FileText, Play, Upload} from 'lucide-react';
import type {BookDocument} from '../types/reader';
import {hasScreenplayCues} from '../utils/scriptParser';
import {
  detectDialect,
  estimateListeningMinutes,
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
  const [charCount, setCharCount] = useState(0);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  // Uncontrolled textarea avoids React re-render & regex splitting lag when pasting 5,000+ chars on iPhone
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const resetForm = () => {
    setTitle('');
    setCharCount(0);
    setStatusNotice(null);
    if (textareaRef.current) {
      textareaRef.current.value = '';
    }
  };

  const createBookFromRaw = (rawText: string, customTitle?: string): BookDocument | null => {
    const segs = splitIntoParagraphs(rawText);
    if (segs.length === 0) return null;
    const totalChars = segs.reduce((acc, p) => acc + p.length, 0);

    return {
      id: `user-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      title: customTitle?.trim() || extractTitleFromText(rawText),
      author: hasScreenplayCues(rawText) ? '导入剧本' : '我的文稿',
      dialect: detectDialect(rawText),
      paragraphs: segs,
      charCount: totalChars,
      lastParagraphIndex: 0,
      bookmarks: [],
      createdAt: Date.now(),
    };
  };

  // One-tap paste from clipboard and immediately start TTS playback
  const handleClipboardPasteAndPlay = async () => {
    onUnlockAudio();
    setStatusNotice(null);

    if (!navigator.clipboard?.readText) {
      setStatusNotice('当前浏览器暂不支持自动读取剪贴板，请直接长按下方文本框粘贴后点击「导入并朗读」。');
      textareaRef.current?.focus();
      return;
    }

    try {
      const clipText = (await navigator.clipboard.readText()).trim();
      if (!clipText) {
        setStatusNotice('剪贴板里暂时没有文字，请先复制文章或剧本后再试。');
        return;
      }

      const newBook = createBookFromRaw(clipText, title);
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
      setStatusNotice('iOS 提示未授予剪贴板权限，请轻点下方文本框直接粘贴，然后点「导入并朗读」。');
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
      if (textareaRef.current) {
        textareaRef.current.value = decoded;
      }
      setCharCount(decoded.trim().length);
    } catch {
      setStatusNotice('文件读取失败，请确认文件为 TXT 或 Markdown 文本格式。');
    } finally {
      e.target.value = '';
    }
  };

  const submitBook = (autoPlay: boolean) => {
    if (autoPlay) onUnlockAudio();
    const rawText = textareaRef.current?.value ?? '';
    const newBook = createBookFromRaw(rawText, title);
    if (!newBook) {
      setStatusNotice('请先粘贴或导入要朗读的文字内容。');
      return;
    }
    const detectedScript = hasScreenplayCues(rawText);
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

  const estMinutes = charCount > 0 ? estimateListeningMinutes(charCount) : 0;

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title="快速导入长文或剧本"
      subtitle="支持 5,000～50,000 字零卡顿导入，自动切分短句加速出声"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {/* Highlighted 1-tap Clipboard Paste & Play CTA */}
        <button
          type="button"
          onClick={() => void handleClipboardPasteAndPlay()}
          className="flex min-h-[50px] w-full items-center justify-center gap-2 rounded-2xl px-4 text-sm font-semibold shadow-sm active:scale-[0.98]"
          style={{
            backgroundColor: 'var(--accent)',
            color: 'var(--accent-fg)',
          }}
        >
          <ClipboardPaste className="h-4 w-4 shrink-0" />
          <span>一键粘贴剪贴板并立刻朗读</span>
        </button>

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
            className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-2xl px-4 py-2 text-xs font-medium sm:text-sm"
            style={{
              backgroundColor: 'var(--bg-surface)',
              border: '1px dashed var(--border-strong)',
              color: 'var(--text-primary)',
            }}
          >
            <Upload className="h-4 w-4 shrink-0" style={{color: 'var(--accent)'}} />
            <span>从文件导入 TXT / Markdown</span>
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

        {/* Optional single-line Title */}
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
            placeholder="例如：小说第一章 / 睡前散文"
            className="w-full rounded-xl px-3.5 py-2.5 text-sm outline-none"
            style={{
              backgroundColor: 'var(--bg-surface)',
              border: '1px solid var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          />
        </div>

        {/* Uncontrolled Text Body for zero-lag 5,000+ char paste on mobile Safari */}
        <div>
          <div className="mb-1 flex items-center justify-between">
            <label
              htmlFor="import-book-content"
              className="text-xs font-medium"
              style={{color: 'var(--text-secondary)'}}
            >
              或直接长按下方粘贴（支持 5000+ 字秒导）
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
            onInput={(e) => setCharCount(e.currentTarget.value.trim().length)}
            placeholder="在这里直接粘贴小说、长文或带（轻叹）（停顿）情绪提示的剧本…"
            className="w-full resize-none rounded-2xl p-3.5 text-sm leading-relaxed outline-none"
            style={{
              backgroundColor: 'var(--bg-surface)',
              border: '1px solid var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          />
        </div>

        {/* Submit buttons */}
        <div className="grid grid-cols-2 gap-2.5">
          <button
            type="button"
            disabled={charCount === 0}
            onClick={() => submitBook(false)}
            className="flex min-h-[46px] items-center justify-center gap-1.5 rounded-xl text-xs font-medium disabled:opacity-45 sm:text-sm"
            style={{
              backgroundColor: 'var(--bg-surface)',
              border: '1px solid var(--border-strong)',
              color: 'var(--text-primary)',
            }}
          >
            <FileText className="h-4 w-4" />
            <span>加入书架</span>
          </button>

          <button
            type="submit"
            disabled={charCount === 0}
            className="flex min-h-[46px] items-center justify-center gap-1.5 rounded-xl text-xs font-semibold active:scale-[0.98] disabled:opacity-45 sm:text-sm"
            style={{
              backgroundColor: 'var(--accent)',
              color: 'var(--accent-fg)',
            }}
          >
            <Play className="h-4 w-4" />
            <span>导入并朗读</span>
          </button>
        </div>
      </form>
    </BottomSheet>
  );
};
