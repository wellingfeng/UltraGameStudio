import {
  initializeSecureStorage,
  secureStorageAvailable,
} from '@/lib/secureStorage';
import { initializeGatewayConfigStore } from '@/lib/gatewayConfig';
import { initializeApiConfigStore } from '@/lib/apiConfig';

export const SECURE_STORAGE_STATUS_EVENT = 'ugs:secure-storage-status-changed';

let activeRetry: Promise<boolean> | null = null;

export function notifySecureStorageStatusChanged(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(SECURE_STORAGE_STATUS_EVENT));
  }
}

export function retrySecureStorageRecovery(): Promise<boolean> {
  if (activeRetry) return activeRetry;
  const task = (async () => {
    try {
      await initializeSecureStorage();
    } catch (error) {
      console.warn('[secureStorage] retry initialization failed', error);
    }
    const available = secureStorageAvailable();
    if (available) {
      await Promise.allSettled([
        initializeGatewayConfigStore(),
        initializeApiConfigStore(),
      ]);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new Event('ugs:gateway-config-changed'));
      }
    }
    notifySecureStorageStatusChanged();
    return available;
  })();
  activeRetry = task;
  void task.finally(() => {
    if (activeRetry === task) activeRetry = null;
  });
  return task;
}
