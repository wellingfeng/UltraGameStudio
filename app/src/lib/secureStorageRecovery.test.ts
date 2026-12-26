import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  available: false,
  init: vi.fn<() => Promise<void>>(),
  initGw: vi.fn<() => Promise<void>>(),
  initApi: vi.fn<() => Promise<void>>(),
}));

vi.mock('@/lib/secureStorage', () => ({
  initializeSecureStorage: state.init,
  secureStorageAvailable: () => state.available,
}));
vi.mock('@/lib/gatewayConfig', () => ({
  initializeGatewayConfigStore: state.initGw,
}));
vi.mock('@/lib/apiConfig', () => ({
  initializeApiConfigStore: state.initApi,
}));

import {
  SECURE_STORAGE_STATUS_EVENT,
  retrySecureStorageRecovery,
} from './secureStorageRecovery';

beforeEach(() => {
  vi.clearAllMocks();
  state.available = false;
  state.init.mockImplementation(async () => undefined);
  state.initGw.mockResolvedValue(undefined);
  state.initApi.mockResolvedValue(undefined);
});

describe('retrySecureStorageRecovery', () => {
  it('shares concurrent retries and notifies config listeners only when storage recovers', async () => {
    const statusEvents: string[] = [];
    const gwEvents: string[] = [];
    const onStatus = () => statusEvents.push('status');
    const onGw = () => gwEvents.push('gw');
    window.addEventListener(SECURE_STORAGE_STATUS_EVENT, onStatus);
    window.addEventListener('ugs:gateway-config-changed', onGw);
    try {
      state.available = true;
      const p1 = retrySecureStorageRecovery();
      const p2 = retrySecureStorageRecovery();
      expect(p1).toBe(p2);
      await expect(p1).resolves.toBe(true);
      expect(state.init).toHaveBeenCalledTimes(1);
      expect(statusEvents).toHaveLength(1);
      expect(gwEvents).toHaveLength(1);
    } finally {
      window.removeEventListener(SECURE_STORAGE_STATUS_EVENT, onStatus);
      window.removeEventListener('ugs:gateway-config-changed', onGw);
    }
  });

  it('does not dispatch config refresh when keychain remains unavailable and allows a later retry', async () => {
    const gwEvents: string[] = [];
    const onGw = () => gwEvents.push('gw');
    window.addEventListener('ugs:gateway-config-changed', onGw);
    try {
      state.available = false;
      await expect(retrySecureStorageRecovery()).resolves.toBe(false);
      expect(gwEvents).toHaveLength(0);

      state.available = true;
      await expect(retrySecureStorageRecovery()).resolves.toBe(true);
      expect(state.init).toHaveBeenCalledTimes(2);
      expect(gwEvents).toHaveLength(1);
    } finally {
      window.removeEventListener('ugs:gateway-config-changed', onGw);
    }
  });
});
