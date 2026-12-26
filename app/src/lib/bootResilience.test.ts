import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BOOT_SPLASH_MARKER,
  promiseWithTimeout,
  renderBootError,
  renderBootSplash,
  runInitializersSettled,
} from './bootResilience';

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe('boot resilience helpers', () => {
  it('renders an immediate splash, updates the delayed hint, and cleans up timer', () => {
    vi.useFakeTimers();
    const root = document.createElement('div');
    document.body.appendChild(root);
    const cleanup = renderBootSplash(root, 'zh-CN', 5000);
    expect(root.querySelector(`[${BOOT_SPLASH_MARKER}]`)).not.toBeNull();
    expect(root.textContent).toContain('正在启动 UltraGameStudio');

    vi.advanceTimersByTime(5001);
    expect(root.textContent).toContain('钥匙串授权框');
    cleanup();
  });

  it('resolves timeout outcome without rejecting the underlying task or clearing result later', async () => {
    vi.useFakeTimers();
    let release!: (v: string) => void;
    const slow = new Promise<string>((resolve) => { release = resolve; });
    const raced = promiseWithTimeout(slow, 1000);
    let outcome: unknown;
    void raced.then((r) => { outcome = r; });
    vi.advanceTimersByTime(1001);
    await raced;
    expect(outcome).toEqual({ timedOut: true });
    release('done');
  });

  it('returns the real value when task settles before timeout', async () => {
    await expect(promiseWithTimeout(Promise.resolve(42), 1000)).resolves.toEqual({
      timedOut: false,
      value: 42,
    });
  });

  it('settles all initializers even if one rejects', async () => {
    const second = vi.fn().mockResolvedValue(undefined);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      await runInitializersSettled('test', [
        () => Promise.reject(new Error('disk denied')),
        second,
      ]);
      expect(second).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });

  it('renders a visible error box with a working retry button instead of a blank root', () => {
    const root = document.createElement('div');
    document.body.appendChild(root);
    const onRetry = vi.fn();
    renderBootError(root, new Error('chunk load failed'), onRetry);
    expect(root.textContent).toContain('启动失败');
    expect(root.textContent).toContain('chunk load failed');
    root.querySelector('button')?.click();
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
