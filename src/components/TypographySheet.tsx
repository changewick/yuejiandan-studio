import React from 'react';
import {Check, Minus, Plus} from 'lucide-react';
import {EYE_CARE_THEMES, READER_FONTS} from '../data/voices';
import type {EyeCareThemeId, ReaderFontId, ReaderSettings} from '../types/reader';
import {BottomSheet} from './BottomSheet';

interface TypographySheetProps {
  open: boolean;
  settings: ReaderSettings;
  onUpdate: (patch: Partial<ReaderSettings>) => void;
  onClose: () => void;
}

export const TypographySheet: React.FC<TypographySheetProps> = ({
  open,
  settings,
  onUpdate,
  onClose,
}) => {
  const activeTheme = EYE_CARE_THEMES.find((t) => t.id === settings.theme) ?? EYE_CARE_THEMES[0];

  const stepFontSize = (delta: number) => {
    const next = Math.min(28, Math.max(16, settings.fontSize + delta));
    onUpdate({fontSize: next});
  };

  const stepLineHeight = (delta: number) => {
    const next = Math.min(2.2, Math.max(1.6, Number((settings.lineHeight + delta).toFixed(1))));
    onUpdate({lineHeight: next});
  };

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title="阅读外观与护眼配色"
      subtitle="实时调节纸面色温、中文书体与排版呼吸感"
    >
      <div className="space-y-6">
        {/* Eye-care color themes */}
        <section>
          <div className="mb-3 flex items-baseline justify-between gap-2">
            <h3 className="text-sm font-semibold">护眼配色模式</h3>
            <span className="text-xs" style={{color: 'var(--text-muted)'}}>
              {activeTheme.hint}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            {EYE_CARE_THEMES.map((theme) => {
              const selected = settings.theme === theme.id;
              return (
                <button
                  key={theme.id}
                  type="button"
                  onClick={() => onUpdate({theme: theme.id as EyeCareThemeId})}
                  className="flex min-h-[68px] flex-col items-start justify-between rounded-xl p-3 text-left transition-transform duration-150 active:scale-[0.98]"
                  style={{
                    backgroundColor: theme.swatchBg,
                    color: theme.swatchText,
                    border: selected
                      ? '2px solid var(--accent)'
                      : `1px solid ${theme.swatchBorder}`,
                  }}
                >
                  <div className="flex w-full items-center justify-between">
                    <span className="text-sm font-medium">{theme.name}</span>
                    {selected && (
                      <Check
                        className="h-4 w-4 shrink-0"
                        style={{color: theme.isDark ? '#C78A68' : '#8C4A32'}}
                      />
                    )}
                  </div>
                  <span
                    className="text-[11px] opacity-75"
                    style={{fontFamily: '"Noto Serif SC", serif'}}
                  >
                    静读护眼
                  </span>
                </button>
              );
            })}
          </div>
        </section>

        {/* Font family switcher */}
        <section>
          <div className="mb-3 flex items-baseline justify-between gap-2">
            <h3 className="text-sm font-semibold">中文字体切换</h3>
            <span className="text-xs" style={{color: 'var(--text-muted)'}}>
              支持 iOS 原生书体无缝呈现
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            {READER_FONTS.map((font) => {
              const selected = settings.font === font.id;
              return (
                <button
                  key={font.id}
                  type="button"
                  onClick={() => onUpdate({font: font.id as ReaderFontId})}
                  className="flex min-h-[74px] flex-col justify-between rounded-xl px-3.5 py-3 text-left transition-colors duration-150 active:scale-[0.99]"
                  style={{
                    backgroundColor: selected ? 'var(--accent-soft)' : 'var(--bg-surface)',
                    border: selected
                      ? '1.5px solid var(--accent)'
                      : '1px solid var(--border-subtle)',
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium" style={{color: 'var(--text-secondary)'}}>
                      {font.name}
                    </span>
                    {selected && (
                      <Check className="h-3.5 w-3.5 shrink-0" style={{color: 'var(--accent)'}} />
                    )}
                  </div>
                  <div
                    className="mt-1 text-lg font-medium tracking-wide"
                    style={{fontFamily: font.family, color: 'var(--text-primary)'}}
                  >
                    {font.preview}
                  </div>
                  <span className="mt-0.5 text-[11px]" style={{color: 'var(--text-muted)'}}>
                    {font.scene}
                  </span>
                </button>
              );
            })}
          </div>
        </section>

        {/* Font size & Line height */}
        <section
          className="space-y-4 rounded-2xl p-4"
          style={{
            backgroundColor: 'var(--bg-surface)',
            border: '1px solid var(--border-subtle)',
          }}
        >
          {/* Font size */}
          <div>
            <div className="mb-2 flex items-center justify-between">
              <span className="text-sm font-medium">字号大小</span>
              <span className="tabular-nums text-xs font-medium" style={{color: 'var(--text-secondary)'}}>
                {settings.fontSize} px
              </span>
            </div>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => stepFontSize(-1)}
                disabled={settings.fontSize <= 16}
                aria-label="减小字号"
                className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl transition-opacity disabled:opacity-40"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  border: '1px solid var(--border-subtle)',
                }}
              >
                <Minus className="h-4 w-4" />
              </button>
              <input
                type="range"
                min={16}
                max={28}
                step={1}
                value={settings.fontSize}
                onChange={(e) => onUpdate({fontSize: Number(e.target.value)})}
                aria-label="字号滑块"
                className="reader-slider flex-1"
              />
              <button
                type="button"
                onClick={() => stepFontSize(1)}
                disabled={settings.fontSize >= 28}
                aria-label="增大字号"
                className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl transition-opacity disabled:opacity-40"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  border: '1px solid var(--border-subtle)',
                }}
              >
                <Plus className="h-4 w-4" />
              </button>
            </div>
          </div>

          <div className="h-px w-full" style={{backgroundColor: 'var(--border-subtle)'}} />

          {/* Line height */}
          <div>
            <div className="mb-2 flex items-center justify-between">
              <span className="text-sm font-medium">行距留白</span>
              <span className="tabular-nums text-xs font-medium" style={{color: 'var(--text-secondary)'}}>
                {settings.lineHeight.toFixed(1)} 倍
              </span>
            </div>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => stepLineHeight(-0.1)}
                disabled={settings.lineHeight <= 1.6}
                aria-label="减小行距"
                className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl transition-opacity disabled:opacity-40"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  border: '1px solid var(--border-subtle)',
                }}
              >
                <Minus className="h-4 w-4" />
              </button>
              <input
                type="range"
                min={1.6}
                max={2.2}
                step={0.1}
                value={settings.lineHeight}
                onChange={(e) => onUpdate({lineHeight: Number(e.target.value)})}
                aria-label="行距滑块"
                className="reader-slider flex-1"
              />
              <button
                type="button"
                onClick={() => stepLineHeight(0.1)}
                disabled={settings.lineHeight >= 2.2}
                aria-label="增大行距"
                className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl transition-opacity disabled:opacity-40"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  border: '1px solid var(--border-subtle)',
                }}
              >
                <Plus className="h-4 w-4" />
              </button>
            </div>
          </div>
        </section>

        {/* Auto-scroll follow toggle */}
        <section
          className="flex items-center justify-between gap-4 rounded-2xl px-4 py-3.5"
          style={{
            backgroundColor: 'var(--bg-surface)',
            border: '1px solid var(--border-subtle)',
          }}
        >
          <div>
            <p className="text-sm font-medium">朗读时自动滚动居中</p>
            <p className="mt-0.5 text-xs" style={{color: 'var(--text-muted)'}}>
              随女声朗读进度平滑跟随当前段落
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={settings.autoScroll}
            onClick={() => onUpdate({autoScroll: !settings.autoScroll})}
            className="relative flex h-7 w-12 shrink-0 items-center rounded-full p-0.5 transition-colors duration-200"
            style={{
              backgroundColor: settings.autoScroll ? 'var(--accent)' : 'var(--border-strong)',
            }}
          >
            <span
              className="block h-6 w-6 rounded-full bg-white shadow-sm transition-transform duration-200"
              style={{
                transform: settings.autoScroll ? 'translateX(20px)' : 'translateX(0px)',
              }}
            />
          </button>
        </section>
      </div>
    </BottomSheet>
  );
};
