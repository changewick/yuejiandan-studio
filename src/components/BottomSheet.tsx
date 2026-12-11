import React, {useEffect} from 'react';
import {X} from 'lucide-react';

interface BottomSheetProps {
  open: boolean;
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: React.ReactNode;
}

export const BottomSheet: React.FC<BottomSheetProps> = ({
  open,
  title,
  subtitle,
  onClose,
  children,
}) => {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = prevOverflow;
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      {/* Solid translucent backdrop (no backdrop-blur for 60fps iOS Safari scrolling) */}
      <div
        className="fixed inset-0 bg-black/45"
        onClick={onClose}
      />

      {/* Sheet Container */}
      <div
        className="relative z-10 flex max-h-[88dvh] w-full flex-col rounded-t-3xl sm:max-h-[84vh] sm:max-w-lg sm:rounded-2xl"
        style={{
          backgroundColor: 'var(--bg-elevated)',
          color: 'var(--text-primary)',
          border: '1px solid var(--border-subtle)',
          boxShadow: 'var(--shadow-soft)',
        }}
      >
        {/* Mobile grab handle */}
        <div className="flex justify-center pt-3 pb-1 sm:hidden">
          <div
            className="h-1 w-10 rounded-full"
            style={{backgroundColor: 'var(--border-strong)'}}
          />
        </div>

        {/* Header */}
        <div
          className="flex items-center justify-between gap-4 px-5 py-3 sm:px-6 sm:py-4"
          style={{borderBottom: '1px solid var(--border-subtle)'}}
        >
          <div className="min-w-0">
            <h2 className="truncate text-base font-semibold tracking-tight">
              {title}
            </h2>
            {subtitle && (
              <p
                className="mt-0.5 truncate text-xs"
                style={{color: 'var(--text-muted)'}}
              >
                {subtitle}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭弹窗"
            className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-full active:opacity-80"
            style={{
              backgroundColor: 'var(--bg-surface)',
              color: 'var(--text-secondary)',
            }}
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Scrollable body with overscroll-contain for iOS */}
        <div className="pb-safe overscroll-contain overflow-y-auto px-5 py-4 sm:px-6 sm:py-5">
          {children}
        </div>
      </div>
    </div>
  );
};
