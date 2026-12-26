import { useEffect, useState } from 'react';
import { isTauri } from '@/lib/tauri';
import { secureStorageAvailable } from '@/lib/secureStorage';
import {
  SECURE_STORAGE_STATUS_EVENT,
  retrySecureStorageRecovery,
} from '@/lib/secureStorageRecovery';

export function SecureStorageBanner({ locale }: { locale: string }) {
  const [available, setAvailable] = useState(() => secureStorageAvailable());
  const [busy, setBusy] = useState(false);
  const isZh = locale.toLowerCase().startsWith('zh');

  useEffect(() => {
    const refresh = () => setAvailable(secureStorageAvailable());
    refresh();
    window.addEventListener(SECURE_STORAGE_STATUS_EVENT, refresh);
    return () => window.removeEventListener(SECURE_STORAGE_STATUS_EVENT, refresh);
  }, []);

  if (!isTauri() || available) return null;

  const handleRetry = () => {
    if (busy) return;
    setBusy(true);
    void retrySecureStorageRecovery()
      .then((ok) => setAvailable(ok))
      .finally(() => setBusy(false));
  };

  return (
    <div
      role="alert"
      data-testid="secure-storage-banner"
      className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded border border-status-warning px-3 py-2 text-xs text-fg"
    >
      <span>
        {isZh
          ? '系统钥匙串未能读取（授权被取消、锁定或超时）。为保护已有密钥，已暂时阻止密钥覆盖写入。'
          : 'System keychain could not be read (access denied, locked, or timed out). Secret overwrites are paused to protect existing keys.'}
      </span>
      <button
        type="button"
        onClick={handleRetry}
        disabled={busy}
        className="rounded border border-border px-2 py-1 text-xs text-fg transition-colors hover:border-accent disabled:opacity-60"
      >
        {busy
          ? (isZh ? '正在重试…' : 'Retrying…')
          : (isZh ? '重试钥匙串读取' : 'Retry keychain access')}
      </button>
    </div>
  );
}
