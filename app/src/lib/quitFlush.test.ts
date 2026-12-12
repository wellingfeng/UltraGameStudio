import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  flushGenerationSettings: vi.fn(async () => undefined),
  flushRemoteProfileWrites: vi.fn(async () => undefined),
  flushSecureStorage: vi.fn(async () => undefined),
  flushSecretsToLocalStorageFallback: vi.fn(),
  flushComposerDraftPersist: vi.fn(async () => undefined),
  flushChatPersistenceForQuit: vi.fn(async () => undefined),
  invoke: vi.fn(async (_name: string, _args?: unknown): Promise<void> => {
    void _name;
    void _args;
  }),
  isTauri: vi.fn(() => true),
  listen: vi.fn(async (event: string, handler: () => void) => {
    void event;
    void handler;
    return () => undefined;
  }),
}));

vi.mock('@/lib/generationSettingsStore', () => ({
  flushGenerationSettings: mocks.flushGenerationSettings,
}));
vi.mock('@/lib/settingsProfile', () => ({
  flushRemoteProfileWrites: mocks.flushRemoteProfileWrites,
}));
vi.mock('@/lib/secureStorage', () => ({
  flushSecureStorage: mocks.flushSecureStorage,
  flushSecretsToLocalStorageFallback:
    mocks.flushSecretsToLocalStorageFallback,
}));
vi.mock('@/lib/tauri', () => ({
  isTauri: mocks.isTauri,
}));
vi.mock('@/store/composerDraftPersistence', () => ({
  flushComposerDraftPersist: mocks.flushComposerDraftPersist,
}));
vi.mock('@/store/useStore', () => ({
  flushChatPersistenceForQuit: mocks.flushChatPersistenceForQuit,
}));
vi.mock('@tauri-apps/api/event', () => ({
  listen: mocks.listen,
}));
vi.mock('@tauri-apps/api/core', () => ({
  invoke: mocks.invoke,
}));

import { installQuitFlushHandler, resetQuitFlushForTests } from './quitFlush';

function getBeforeQuitListener(): (() => void) | undefined {
  const call = mocks.listen.mock.calls.find(
    ([event]) => event === 'ugs:before-quit',
  );
  return call?.[1] as (() => void) | undefined;
}

describe('installQuitFlushHandler', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetQuitFlushForTests();
    mocks.isTauri.mockReturnValue(true);
    mocks.listen.mockResolvedValue(() => undefined);
    mocks.flushSecureStorage.mockResolvedValue(undefined);
    mocks.flushChatPersistenceForQuit.mockResolvedValue(undefined);
  });

  it('flushes secrets before allowing tray quit', async () => {
    await installQuitFlushHandler();
    expect(mocks.listen).toHaveBeenCalledWith(
      'ugs:before-quit',
      expect.any(Function),
    );

    const listener = getBeforeQuitListener();
    expect(listener).toBeTypeOf('function');
    listener?.();

    // The handler defers to an async IIFE (it awaits the running-session
    // guard first), so the secrets flush lands a tick later — assert it inside
    // waitFor rather than synchronously.
    await vi.waitFor(() => {
      expect(mocks.flushSecretsToLocalStorageFallback).toHaveBeenCalledOnce();
    });
    await vi.waitFor(() => {
      expect(mocks.invoke).toHaveBeenCalledWith('ugs_quit_flush_done');
    });
    expect(mocks.flushSecureStorage).toHaveBeenCalledOnce();
    expect(mocks.flushGenerationSettings).toHaveBeenCalledOnce();
    expect(mocks.flushRemoteProfileWrites).toHaveBeenCalledOnce();
    await vi.waitFor(() => {
      expect(mocks.flushComposerDraftPersist).toHaveBeenCalledOnce();
    });
  });

  it('waits for keychain writes before allowing tray quit', async () => {
    let resolveWrite: (() => void) | undefined;
    let writeStartedResolve!: () => void;
    const writeStarted = new Promise<void>((resolve) => {
      writeStartedResolve = resolve;
    });
    const writeGate = new Promise<void>((resolve) => {
      resolveWrite = resolve;
    });
    mocks.flushSecureStorage.mockImplementation(async () => {
      writeStartedResolve();
      await writeGate;
    });
    await installQuitFlushHandler();
    const listener = getBeforeQuitListener();
    expect(listener).toBeTypeOf('function');

    listener?.();
    await writeStarted;
    await Promise.resolve();
    expect(mocks.invoke).not.toHaveBeenCalledWith('ugs_quit_flush_done');

    resolveWrite?.();
    await vi.waitFor(() => {
      expect(mocks.invoke).toHaveBeenCalledWith('ugs_quit_flush_done');
    });
  });

  it('proceeds with tray quit when a keychain write fails', async () => {
    const alert = vi.spyOn(window, 'alert').mockImplementation(() => undefined);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      mocks.flushSecureStorage.mockRejectedValueOnce(new Error('credential write failed'));
      await installQuitFlushHandler();
      getBeforeQuitListener()?.();
      await vi.waitFor(() => {
        expect(mocks.invoke).toHaveBeenCalledWith('ugs_quit_flush_done');
      });
      // 落盘失败只记日志：不取消退出、不弹窗。
      expect(mocks.invoke).not.toHaveBeenCalledWith('ugs_quit_cancel');
      expect(alert).not.toHaveBeenCalled();
      expect(error).toHaveBeenCalledWith(
        expect.stringContaining('[quitFlush]'),
        expect.anything(),
      );
    } finally {
      alert.mockRestore();
      error.mockRestore();
    }
  });

  it('proceeds with tray quit when the pending composer draft cannot be saved', async () => {
    const alert = vi.spyOn(window, 'alert').mockImplementation(() => undefined);
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      mocks.flushComposerDraftPersist.mockRejectedValueOnce(new Error('draft write failed'));
      await installQuitFlushHandler();
      getBeforeQuitListener()?.();
      await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('ugs_quit_flush_done'));
      expect(mocks.invoke).not.toHaveBeenCalledWith('ugs_quit_cancel');
      expect(alert).not.toHaveBeenCalled();
      expect(log).toHaveBeenCalledWith(
        expect.stringContaining('[quitFlush]'),
        expect.stringContaining('draft write failed'),
      );
    } finally {
      alert.mockRestore();
      log.mockRestore();
    }
  });

  it('restores the window without alerting when the host cannot acknowledge quit completion', async () => {
    const alert = vi.spyOn(window, 'alert').mockImplementation(() => undefined);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      mocks.invoke.mockImplementation(async (name: string) => {
        if (name === 'ugs_quit_flush_done') throw new Error('host unavailable');
      });
      await installQuitFlushHandler();
      getBeforeQuitListener()?.();
      await vi.waitFor(() => {
        expect(mocks.invoke).toHaveBeenCalledWith('ugs_quit_cancel');
      });
      expect(alert).not.toHaveBeenCalled();
      expect(error).toHaveBeenCalledWith(
        expect.stringContaining('[quitFlush]'),
        expect.anything(),
      );
    } finally {
      alert.mockRestore();
      error.mockRestore();
    }
  });

  it('does not signal quit completion while a flush is pending', async () => {
    await installQuitFlushHandler();
    const listener = getBeforeQuitListener();
    expect(listener).toBeTypeOf('function');

    let gateResolve!: () => void;
    const gate = new Promise<void>((resolve) => {
      gateResolve = resolve;
    });
    mocks.flushSecureStorage.mockImplementation(async () => {
      await gate;
    });

    listener?.();
    await Promise.resolve();
    expect(mocks.invoke).not.toHaveBeenCalledWith('ugs_quit_flush_done');
    gateResolve();
    await vi.waitFor(() => {
      expect(mocks.invoke).toHaveBeenCalledWith('ugs_quit_flush_done');
    });
  });
});
