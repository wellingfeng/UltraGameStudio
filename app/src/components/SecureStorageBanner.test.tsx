import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  tauri: true,
  available: false,
  retry: vi.fn<() => Promise<boolean>>(),
}));

vi.mock('@/lib/tauri', () => ({
  isTauri: () => state.tauri,
}));
vi.mock('@/lib/secureStorage', () => ({
  secureStorageAvailable: () => state.available,
}));
vi.mock('@/lib/secureStorageRecovery', () => ({
  SECURE_STORAGE_STATUS_EVENT: 'ugs:secure-storage-status-changed',
  retrySecureStorageRecovery: state.retry,
}));

import { SecureStorageBanner } from './SecureStorageBanner';

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.clearAllMocks();
  state.tauri = true;
  state.available = false;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe('SecureStorageBanner', () => {
  it('renders nothing outside Tauri or when secure storage is healthy', async () => {
    state.available = true;
    await act(async () => root.render(<SecureStorageBanner locale="zh-CN" />));
    expect(host.innerHTML).toBe('');

    state.available = false;
    state.tauri = false;
    await act(async () => root.render(<SecureStorageBanner locale="zh-CN" />));
    expect(host.innerHTML).toBe('');
  });

  it('shows a Chinese alert in Tauri when keychain is unreadable and retries on click', async () => {
    state.retry.mockImplementation(async () => {
      state.available = true;
      window.dispatchEvent(new Event('ugs:secure-storage-status-changed'));
      return true;
    });
    await act(async () => root.render(<SecureStorageBanner locale="zh-CN" />));
    expect(host.querySelector('[role="alert"]')).not.toBeNull();

    const button = host.querySelector('button')!;
    await act(async () => {
      button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(state.retry).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });
});
