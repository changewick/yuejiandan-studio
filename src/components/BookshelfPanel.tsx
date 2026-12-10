import React, {useState} from 'react';
import {Bookmark, BookOpen, Plus, Trash2} from 'lucide-react';
import type {BookDocument, Dialect} from '../types/reader';
import {estimateListeningMinutes} from '../utils/textParser';

interface BookshelfPanelProps {
  books: BookDocument[];
  activeBookId: string;
  playbackRate: number;
  onSelectBook: (bookId: string) => void;
  onJumpToBookmark: (paragraphIndex: number) => void;
  onDeleteBook: (bookId: string) => void;
  onOpenImport: () => void;
}

export const BookshelfPanel: React.FC<BookshelfPanelProps> = ({
  books,
  activeBookId,
  playbackRate,
  onSelectBook,
  onJumpToBookmark,
  onDeleteBook,
  onOpenImport,
}) => {
  const [filter, setFilter] = useState<'all' | Dialect>('all');

  const filteredBooks =
    filter === 'all' ? books : books.filter((b) => b.dialect === filter);

  const activeBook = books.find((b) => b.id === activeBookId);

  return (
    <div className="flex h-full flex-col">
      {/* Import CTA */}
      <button
        type="button"
        onClick={onOpenImport}
        className="flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl px-4 text-sm font-medium transition-transform active:scale-[0.98]"
        style={{
          backgroundColor: 'var(--accent)',
          color: 'var(--accent-fg)',
        }}
      >
        <Plus className="h-4 w-4" />
        <span>粘贴文字或导入 TXT</span>
      </button>

      {/* Filter tabs */}
      <div
        className="mt-4 grid grid-cols-3 gap-1 rounded-xl p-1"
        style={{backgroundColor: 'var(--bg-surface)'}}
      >
        {(
          [
            {id: 'all', label: `全部 (${books.length})`},
            {id: 'mandarin', label: '普通话'},
            {id: 'cantonese', label: '粤语'},
          ] as const
        ).map((tab) => {
          const active = filter === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilter(tab.id)}
              className="min-h-[36px] rounded-lg px-2 text-xs font-medium whitespace-nowrap transition-colors"
              style={{
                backgroundColor: active ? 'var(--bg-elevated)' : 'transparent',
                color: active ? 'var(--text-primary)' : 'var(--text-muted)',
                boxShadow: active ? '0 1px 3px rgba(0,0,0,0.06)' : 'none',
              }}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Book list */}
      <div className="mt-4 flex-1 space-y-1.5 overflow-y-auto pr-0.5">
        {filteredBooks.length === 0 ? (
          <div
            className="rounded-2xl px-4 py-8 text-center text-xs"
            style={{
              backgroundColor: 'var(--bg-surface)',
              color: 'var(--text-muted)',
            }}
          >
            当前分类暂无文稿，点击上方按钮粘贴或导入。
          </div>
        ) : (
          filteredBooks.map((book) => {
            const isActive = book.id === activeBookId;
            const mins = estimateListeningMinutes(book.charCount, playbackRate);
            const progressPct =
              book.paragraphs.length > 0
                ? Math.round(((book.lastParagraphIndex + 1) / book.paragraphs.length) * 100)
                : 0;

            return (
              <div
                key={book.id}
                className="group relative flex items-start justify-between gap-2 rounded-2xl p-3 transition-colors"
                style={{
                  backgroundColor: isActive ? 'var(--accent-soft)' : 'transparent',
                  border: isActive
                    ? '1px solid var(--bg-highlight-ring)'
                    : '1px solid transparent',
                }}
              >
                <button
                  type="button"
                  onClick={() => onSelectBook(book.id)}
                  className="min-w-0 flex-1 text-left"
                >
                  <div className="flex items-center gap-2">
                    <BookOpen
                      className="h-4 w-4 shrink-0"
                      style={{color: isActive ? 'var(--accent)' : 'var(--text-muted)'}}
                    />
                    <span
                      className="truncate text-sm font-semibold"
                      style={{color: 'var(--text-primary)'}}
                    >
                      {book.title}
                    </span>
                  </div>

                  {/* Unboxed clean metadata with typographic separators */}
                  <div
                    className="mt-1.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 pl-6 text-xs"
                    style={{color: 'var(--text-muted)'}}
                  >
                    <span>{book.dialect === 'cantonese' ? '粤语' : '普通话'}</span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">约 {mins} 分钟</span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">{progressPct}%</span>
                    {book.bookmarks.length > 0 && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums">{book.bookmarks.length} 书签</span>
                      </>
                    )}
                  </div>
                </button>

                {!book.isBuiltIn && (
                  <button
                    type="button"
                    onClick={() => onDeleteBook(book.id)}
                    aria-label={`删除 ${book.title}`}
                    className="flex min-h-[38px] min-w-[38px] shrink-0 items-center justify-center rounded-lg opacity-70 transition-opacity hover:opacity-100"
                    style={{color: 'var(--text-muted)'}}
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Bookmarks for active book */}
      {activeBook && activeBook.bookmarks.length > 0 && (
        <div
          className="mt-4 pt-3.5"
          style={{borderTop: '1px solid var(--border-subtle)'}}
        >
          <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold" style={{color: 'var(--text-secondary)'}}>
            <Bookmark className="h-3.5 w-3.5" style={{color: 'var(--accent)'}} />
            <span>本文书签</span>
          </div>
          <div className="max-h-36 space-y-1 overflow-y-auto">
            {activeBook.bookmarks.map((idx) => {
              const snippet = activeBook.paragraphs[idx] ?? '';
              return (
                <button
                  key={idx}
                  type="button"
                  onClick={() => onJumpToBookmark(idx)}
                  className="flex w-full items-baseline gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors hover:opacity-80"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    color: 'var(--text-secondary)',
                  }}
                >
                  <span className="shrink-0 font-medium tabular-nums" style={{color: 'var(--accent)'}}>
                    第 {idx + 1} 段
                  </span>
                  <span className="truncate">{snippet}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
