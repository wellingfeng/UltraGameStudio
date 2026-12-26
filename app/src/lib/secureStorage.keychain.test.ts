import { beforeEach, describe, expect, it, vi } from 'vitest';

const backend = vi.hoisted(() => ({
  values: new Map<string, string>(),
  getMany: vi.fn<(names: string[]) => Promise<Record<string, string>>>(),
  set: vi.fn<(name: string, value: string) => Promise<void>>(),
  delete: vi.fn<(name: string) => Promise<void>>(),
}));

vi.mock('@/lib/tauri', () => ({
  isTauri: () => true,
  secureSecretGetMany: backend.getMany,
  secureSecretSet: backend.set,
  secureSecretDelete: backend.delete,
}));

import * as secure from './secureStorage';

const primary = secure.PROVIDER_API_KEYS_SECRET;
const gateway = secure.GATEWAY_CHANNEL_API_KEYS_SECRET;

beforeEach(() => {
  vi.resetAllMocks();
  window.localStorage.clear();
  backend.values.clear();
  backend.getMany.mockImplementation(async (names) =>
    Object.fromEntries(names.flatMap((name) => {
      const value = backend.values.get(name);
      return value === undefined ? [] : [[name, value]];
    })),
  );
  backend.set.mockResolvedValue(undefined);
  backend.delete.mockResolvedValue(undefined);
  secure.resetSecureStorageForTests();
});

describe('isKeychainInteractionError', () => {
  it('recognizes macOS keyring cancellation, auth, and storage-access failures', () => {
    expect(secure.isKeychainInteractionError(new Error(
      '读取系统安全存储失败: Platform secure storage failure: User canceled the operation. (-128)',
    ))).toBe(true);
    expect(secure.isKeychainInteractionError(
      '读取系统安全存储失败: Platform secure storage failure: OSStatus -25293',
    )).toBe(true);
    expect(secure.isKeychainInteractionError(
      '读取系统安全存储失败: Couldn\'t access platform secure storage: errSecInteractionNotAllowed',
    )).toBe(true);
    expect(secure.isKeychainInteractionError(
      '读取系统安全存储失败: 用户已取消操作。',
    )).toBe(true);
  });

  it('does not misclassify encoding corruption, parameter errors, or Windows DPAPI errors', () => {
    expect(secure.isKeychainInteractionError(
      '读取系统安全存储失败: Password cannot be UTF-8 encoded',
    )).toBe(false);
    expect(secure.isKeychainInteractionError(
      'Attribute target is invalid: unknown domain',
    )).toBe(false);
    expect(secure.isKeychainInteractionError(
      '读取本地安全存储失败: 拒绝访问。 (os error 5)',
    )).toBe(false);
    expect(secure.isKeychainInteractionError(
      'fixture: missing credential chunk',
    )).toBe(false);
    expect(secure.isKeychainInteractionError(new Error('code -1280 overflow'))).toBe(false);
  });
});

describe('secure storage keychain prompt fan-out protection', () => {
  it('does not retry per key when batch read fails with a keychain authorization cancellation', async () => {
    backend.getMany.mockRejectedValueOnce(new Error(
      '读取系统安全存储失败: Platform secure storage failure: User canceled the operation. (-128)',
    ));

    await secure.initializeSecureStorage();

    expect(backend.getMany).toHaveBeenCalledTimes(1);
    expect(secure.secureStorageAvailable()).toBe(false);
  });

  it('stops sequential per-key retries as soon as a keychain interaction error occurs', async () => {
    backend.getMany.mockImplementation(async (names) => {
      if (names.length > 1) {
        throw new Error('fixture: missing credential chunk');
      }
      if (names[0] === primary) {
        throw new Error('读取系统安全存储失败: Platform secure storage failure: -25308 interaction not allowed');
      }
      return Object.fromEntries(names.flatMap((name) => {
        const value = backend.values.get(name);
        return value === undefined ? [] : [[name, value]];
      }));
    });
    backend.values.set(gateway, JSON.stringify({ '["configured","default"]': 'fixture-key' }));

    await secure.initializeSecureStorage();

    expect(backend.getMany).toHaveBeenCalledTimes(2);
    expect(backend.getMany).toHaveBeenNthCalledWith(2, [primary]);
    expect(secure.secureStorageAvailable()).toBe(false);
  });

  it('retries non-interaction failures strictly sequentially and keeps healthy secrets', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    backend.values.set(gateway, JSON.stringify({ '["configured","default"]': 'fixture-key' }));
    backend.getMany.mockImplementation(async (names) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        await new Promise((resolve) => setTimeout(resolve, 2));
        if (names.includes(primary)) {
          throw new Error('fixture: missing credential chunk');
        }
        return Object.fromEntries(names.flatMap((name) => {
          const value = backend.values.get(name);
          return value === undefined ? [] : [[name, value]];
        }));
      } finally {
        inFlight -= 1;
      }
    });

    await secure.initializeSecureStorage();

    expect(maxInFlight).toBe(1);
    expect(backend.getMany.mock.calls.filter(([names]) => names.length === 1)).toHaveLength(6);
    expect(secure.readSecureRecord(gateway)).toEqual({ '["configured","default"]': 'fixture-key' });
    expect(secure.secureStorageAvailable()).toBe(false);
  });
});
