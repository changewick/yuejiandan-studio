import React, {useEffect, useState} from 'react';
import QRCode from 'qrcode';
import {Check, Copy, Download, PlusSquare, Share, Smartphone, WifiOff} from 'lucide-react';
import {useOnlineStatus, usePWAInstall} from '../hooks/usePWAInstall';
import {BottomSheet} from './BottomSheet';

interface PWAInstallControlProps {
  compact?: boolean;
}

export const PWAInstallControl: React.FC<PWAInstallControlProps> = ({compact = false}) => {
  const {isInstallable, isInstalled, isIOS, install} = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);
  const [copied, setCopied] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);

  const appUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}${window.location.pathname}`
      : '';

  useEffect(() => {
    if (!showIOSGuide || !appUrl) return;
    let active = true;
    QRCode.toDataURL(appUrl, {
      width: 192,
      margin: 2,
      color: {
        dark: '#1F1D1A',
        light: '#FFFFFF',
      },
    })
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch(() => {
        if (active) setQrDataUrl(null);
      });
    return () => {
      active = false;
    };
  }, [showIOSGuide, appUrl]);

  // Already running as an installed Home Screen standalone app
  if (isInstalled) return null;

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(appUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2200);
    } catch {
      // ignore clipboard errors
    }
  };

  const handlePrimaryClick = async () => {
    if (isInstallable) {
      const ok = await install();
      if (!ok) setShowIOSGuide(true);
    } else {
      setShowIOSGuide(true);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={handlePrimaryClick}
        className="flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-xl px-3 text-xs font-medium whitespace-nowrap transition-colors active:scale-[0.98]"
        style={{
          backgroundColor: 'var(--accent-soft)',
          color: 'var(--accent)',
        }}
      >
        {isInstallable ? (
          <Download className="h-3.5 w-3.5 shrink-0" />
        ) : (
          <Smartphone className="h-3.5 w-3.5 shrink-0" />
        )}
        <span>{compact ? '装到手机' : '添加到 iPhone 主屏幕'}</span>
      </button>

      <BottomSheet
        open={showIOSGuide}
        onClose={() => setShowIOSGuide(false)}
        title="如何安装到苹果手机（iPhone）"
        subtitle="扫码或复制网址，3 步变成独立全屏 App 图标"
      >
        <div className="space-y-4">
          {/* Direct QR code & URL card for instant phone handoff */}
          {!isIOS && qrDataUrl && (
            <div
              className="flex flex-col items-center rounded-2xl p-4 text-center"
              style={{
                backgroundColor: 'var(--bg-surface)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              <div className="rounded-xl bg-white p-2 shadow-sm">
                <img
                  src={qrDataUrl}
                  alt="用苹果手机相机扫描打开清韵听书"
                  className="h-36 w-36"
                />
              </div>
              <p className="mt-2.5 text-xs font-medium" style={{color: 'var(--text-primary)'}}>
                用 iPhone 自带相机扫描上方二维码，直接跳转 Safari 打开
              </p>
              <p
                className="mt-1 max-w-full truncate text-[11px]"
                style={{color: 'var(--text-muted)'}}
              >
                {appUrl}
              </p>
              <button
                type="button"
                onClick={handleCopyLink}
                className="mt-2.5 flex min-h-[38px] items-center gap-1.5 rounded-lg px-3.5 text-xs font-medium"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  border: '1px solid var(--border-subtle)',
                  color: 'var(--accent)',
                }}
              >
                {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                <span>{copied ? '已复制本应用网址' : '一键复制网址'}</span>
              </button>
            </div>
          )}

          <div className="space-y-3">
            {/* Step 1 */}
            <div
              className="flex items-start gap-3.5 rounded-2xl p-3.5"
              style={{
                backgroundColor: 'var(--bg-surface)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              <div
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-semibold tabular-nums"
                style={{backgroundColor: 'var(--accent)', color: 'var(--accent-fg)'}}
              >
                1
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold">用 iPhone 的 Safari 浏览器打开本网址</p>
                <p className="mt-1 text-xs leading-relaxed" style={{color: 'var(--text-secondary)'}}>
                  请使用苹果自带的 <strong>Safari</strong> 打开（如果从微信发给自己，请点右上角选「在默认浏览器中打开」）。
                </p>
                {isIOS && (
                  <button
                    type="button"
                    onClick={handleCopyLink}
                    className="mt-2.5 flex min-h-[38px] items-center gap-1.5 rounded-lg px-3 text-xs font-medium"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      border: '1px solid var(--border-subtle)',
                      color: 'var(--accent)',
                    }}
                  >
                    {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                    <span>{copied ? '已复制当前网址' : '复制本应用网址'}</span>
                  </button>
                )}
              </div>
            </div>

            {/* Step 2 */}
            <div
              className="flex items-start gap-3.5 rounded-2xl p-3.5"
              style={{
                backgroundColor: 'var(--bg-surface)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              <div
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-semibold tabular-nums"
                style={{backgroundColor: 'var(--accent)', color: 'var(--accent-fg)'}}
              >
                2
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <p className="text-sm font-semibold">轻点 Safari 底部「分享」按钮</p>
                  <Share className="h-4 w-4 shrink-0" style={{color: 'var(--accent)'}} />
                </div>
                <p className="mt-1 text-xs leading-relaxed" style={{color: 'var(--text-secondary)'}}>
                  在屏幕正下方工具栏中间，找到带向上箭头的方框图标并点击。
                </p>
              </div>
            </div>

            {/* Step 3 */}
            <div
              className="flex items-start gap-3.5 rounded-2xl p-3.5"
              style={{
                backgroundColor: 'var(--bg-surface)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              <div
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-semibold tabular-nums"
                style={{backgroundColor: 'var(--accent)', color: 'var(--accent-fg)'}}
              >
                3
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <p className="text-sm font-semibold">选择「添加到主屏幕」</p>
                  <PlusSquare className="h-4 w-4 shrink-0" style={{color: 'var(--accent)'}} />
                </div>
                <p className="mt-1 text-xs leading-relaxed" style={{color: 'var(--text-secondary)'}}>
                  向上滑动弹出菜单，点 <strong>「添加到主屏幕」</strong> 再点右上角 <strong>「添加」</strong>。之后从桌面打开即为独立全屏 App，无浏览器地址栏，支持熄屏听书控制。
                </p>
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setShowIOSGuide(false)}
            className="min-h-[46px] w-full rounded-xl text-sm font-medium"
            style={{
              backgroundColor: 'var(--accent)',
              color: 'var(--accent-fg)',
            }}
          >
            我知道了
          </button>
        </div>
      </BottomSheet>
    </>
  );
};

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();
  if (isOnline) return null;

  return (
    <div
      className="fixed top-14 left-1/2 z-50 flex -translate-x-1/2 items-center gap-2 rounded-full px-3.5 py-1.5 text-xs font-medium shadow-md"
      style={{
        backgroundColor: 'var(--bg-elevated)',
        color: 'var(--text-primary)',
        border: '1px solid var(--border-strong)',
      }}
    >
      <WifiOff className="h-3.5 w-3.5 shrink-0" style={{color: 'var(--accent)'}} />
      <span className="whitespace-nowrap">当前处于离线状态 · 已缓存的音频段落仍可继续收听</span>
    </div>
  );
};
