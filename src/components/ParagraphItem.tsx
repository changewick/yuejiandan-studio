import React, {useCallback, useMemo} from 'react';
import {Bookmark, Download, Loader2, Pause, Play} from 'lucide-react';
import type {PlaybackStatus} from '../hooks/useAudioReader';
import {recordParagraphItemRender} from '../utils/perfMonitor';
import {parseScreenplayParagraph} from '../utils/scriptParser';

export interface ParagraphItemProps {
  index: number;
  text: string;
  isSelected: boolean;
  /** Only reflects live audio status when `isSelected` is true; otherwise `'idle'` to isolate non-active items. */
  selectedStatus: PlaybackStatus;
  isBookmarked: boolean;
  showInlineBar: boolean;
  totalParagraphs: number;
  scriptMode: boolean;
  isExporting: boolean;
  onSelect: (index: number) => void;
  onInlinePlayToggle: (index: number) => void;
  onToggleBookmark: (index: number) => void;
  onExportAudio: () => void;
  onRegisterRef: (index: number, el: HTMLDivElement | null) => void;
}

const ParagraphItemInner: React.FC<ParagraphItemProps> = ({
  index,
  text,
  isSelected,
  selectedStatus,
  isBookmarked,
  showInlineBar,
  totalParagraphs,
  scriptMode,
  isExporting,
  onSelect,
  onInlinePlayToggle,
  onToggleBookmark,
  onExportAudio,
  onRegisterRef,
}) => {
  recordParagraphItemRender();

  const parsed = useMemo(
    () => (scriptMode ? parseScreenplayParagraph(text) : null),
    [scriptMode, text],
  );

  const setNodeRef = useCallback(
    (el: HTMLDivElement | null) => {
      onRegisterRef(index, el);
    },
    [index, onRegisterRef],
  );

  const handleContainerClick = useCallback(() => {
    onSelect(index);
  }, [index, onSelect]);

  const handleStopPropagation = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
  }, []);

  const handlePlayClick = useCallback(() => {
    onInlinePlayToggle(index);
  }, [index, onInlinePlayToggle]);

  const handleBookmarkClick = useCallback(() => {
    onToggleBookmark(index);
  }, [index, onToggleBookmark]);

  return (
    <div
      ref={setNodeRef}
      onClick={handleContainerClick}
      className="reader-paragraph-item group relative cursor-pointer rounded-2xl px-3.5 py-2.5 sm:px-4"
      style={{
        backgroundColor: isSelected ? 'var(--bg-highlight)' : 'transparent',
        border: isSelected
          ? '1px solid var(--bg-highlight-ring)'
          : '1px solid transparent',
      }}
    >
      {showInlineBar && (
        <div
          className="mb-2 flex items-center justify-between gap-2 text-xs"
          onClick={handleStopPropagation}
        >
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handlePlayClick}
              className="flex min-h-[30px] items-center gap-1.5 rounded-lg px-2.5 font-medium whitespace-nowrap active:opacity-90"
              style={{
                backgroundColor: 'var(--accent)',
                color: 'var(--accent-fg)',
              }}
            >
              {selectedStatus === 'loading' || selectedStatus === 'buffering' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : selectedStatus === 'playing' ? (
                <Pause className="h-3.5 w-3.5" />
              ) : (
                <Play className="h-3.5 w-3.5" />
              )}
              <span>
                {selectedStatus === 'loading'
                  ? '合成中…'
                  : selectedStatus === 'buffering'
                    ? '缓冲中…'
                    : selectedStatus === 'playing'
                      ? '暂停'
                      : selectedStatus === 'error'
                        ? '重试朗读'
                        : selectedStatus === 'completed'
                          ? '已读完'
                          : '从本段朗读'}
              </span>
            </button>

            <span className="tabular-nums text-[11px]" style={{color: 'var(--text-muted)'}}>
              第 {index + 1} / {totalParagraphs} 段
            </span>
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={handleBookmarkClick}
              aria-label={isBookmarked ? '取消书签' : '添加书签'}
              className="flex min-h-[32px] min-w-[32px] items-center justify-center rounded-lg"
              style={{
                color: isBookmarked ? 'var(--accent)' : 'var(--text-muted)',
              }}
            >
              <Bookmark
                className="h-3.5 w-3.5"
                fill={isBookmarked ? 'currentColor' : 'none'}
              />
            </button>

            <button
              type="button"
              onClick={onExportAudio}
              disabled={isExporting}
              aria-label="下载本段音频"
              title="导出本段音频"
              className="flex min-h-[32px] min-w-[32px] items-center justify-center rounded-lg disabled:opacity-40"
              style={{color: 'var(--text-muted)'}}
            >
              {isExporting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
            </button>
          </div>
        </div>
      )}

      <p className="reader-prose" style={{color: 'var(--text-primary)'}}>
        {parsed && parsed.hasCues
          ? parsed.segments.map((seg, sIdx) =>
              seg.isCue ? (
                <span
                  key={sIdx}
                  className="italic"
                  style={{
                    color: 'var(--text-muted)',
                    fontSize: '0.88em',
                  }}
                >
                  {seg.text}
                </span>
              ) : (
                <React.Fragment key={sIdx}>{seg.text}</React.Fragment>
              ),
            )
          : text}
      </p>
    </div>
  );
};

export const ParagraphItem = React.memo(ParagraphItemInner);
ParagraphItem.displayName = 'ParagraphItem';
