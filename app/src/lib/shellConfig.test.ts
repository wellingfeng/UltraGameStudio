import { beforeEach, describe, expect, it } from 'vitest';
import { getRunShell, RUN_SHELL_STORAGE, runShellPayload, setRunShell } from './shellConfig';

describe('shellConfig platform filtering', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('keeps cmd and powershell choices on Windows', () => {
    setRunShell({ kind: 'powershell' }, 'Win32');
    expect(getRunShell('Win32')).toEqual({ kind: 'powershell' });
    expect(runShellPayload('Win32')).toEqual({ kind: 'powershell' });
  });

  it('falls back to direct on macOS for stored or stale Windows shells', () => {
    window.localStorage.setItem(RUN_SHELL_STORAGE, JSON.stringify({ kind: 'cmd' }));
    expect(getRunShell('MacIntel')).toEqual({ kind: 'direct' });
    expect(runShellPayload('MacIntel')).toBeNull();
    window.localStorage.setItem(RUN_SHELL_STORAGE, JSON.stringify({ kind: 'powershell' }));
    expect(getRunShell('MacIntel')).toEqual({ kind: 'direct' });
  });

  it('never writes cmd or powershell choices to storage on macOS', () => {
    const descriptor = Object.getOwnPropertyDescriptor(window.navigator, 'platform');
    Object.defineProperty(window.navigator, 'platform', { value: 'MacIntel', configurable: true });
    try {
      setRunShell({ kind: 'powershell' });
      expect(getRunShell()).toEqual({ kind: 'direct' });
      expect(runShellPayload()).toBeNull();
    } finally {
      if (descriptor) Object.defineProperty(window.navigator, 'platform', descriptor);
    }
  });

  it('allows custom POSIX login shells on macOS', () => {
    window.localStorage.setItem(RUN_SHELL_STORAGE, JSON.stringify({ kind: 'custom', path: '/bin/zsh' }));
    expect(getRunShell('MacIntel')).toEqual({ kind: 'custom', path: '/bin/zsh' });
    expect(runShellPayload('MacIntel')).toEqual({ kind: 'custom', path: '/bin/zsh' });
  });
});
