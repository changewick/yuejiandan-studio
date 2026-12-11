import React from 'react';
import {WifiOff} from 'lucide-react';
import {useOnlineStatus} from '../hooks/usePWAInstall';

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
