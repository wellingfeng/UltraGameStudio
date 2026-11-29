import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  flushGenerationSettings,
  initializeGenerationSettingsStore,
  readSettingsRaw,
  resetGenerationSettingsStoreForTests,
  settingsProfileIdForRemoteWorkspace,
  writeSettingsRaw,
} from '@/lib/generationSettingsStore';

const REL_PATH = 'settings/imageGeneration.v1.json';
const LEGACY_KEY = 'ultragamestudio.imageGeneration.v1';

it('writes consecutive Quick Chat defaults to disk in edit order', async () => {
  const relPath = 'settings/temporaryChat.v1.json';
  const key = 'ultragamestudio.temporaryChat.v1';
  let releaseFirst!: () => void;
  const first = new Promise<void>((resolve) => { releaseFirst = resolve; });
  const invoke = vi.fn(async (_command, { json }) => {
    if (json === '{"thinkingLevel":"high"}') await first;
  });
  vi.stubGlobal('__TAURI_INTERNALS__', { invoke });
  try {
    writeSettingsRaw(relPath, key, '{"thinkingLevel":"high"}');
    writeSettingsRaw(relPath, key, '{"thinkingLevel":"max"}');
    await vi.waitFor(() => expect(invoke).toHaveBeenCalled());
    expect(invoke).toHaveBeenCalledTimes(1);
    releaseFirst();
    await flushGenerationSettings();
    expect(invoke).toHaveBeenLastCalledWith('history_write_json', { relPath, json: '{"thinkingLevel":"max"}' }, undefined);
  } finally {
    releaseFirst();
    await flushGenerationSettings();
    resetGenerationSettingsStoreForTests();
    window.localStorage.removeItem(key);
    vi.unstubAllGlobals();
  }
});

// In the vitest/jsdom environment tauriAvailable() is false, so the store
// behaves as the browser fallback: everything goes through localStorage.
describe('generationSettingsStore (browser fallback)', () => {
  beforeEach(() => {
    window.localStorage.clear();
    resetGenerationSettingsStoreForTests();
  });
  afterEach(() => {
    window.localStorage.clear();
    resetGenerationSettingsStoreForTests();
  });

  it('writeSettingsRaw persists to localStorage and readSettingsRaw reads it back', () => {
    const ok = writeSettingsRaw(REL_PATH, LEGACY_KEY, '{"hello":"world"}');
    expect(ok).toBe(true);
    expect(window.localStorage.getItem(LEGACY_KEY)).toBe('{"hello":"world"}');
    expect(readSettingsRaw(REL_PATH, LEGACY_KEY)).toBe('{"hello":"world"}');
  });

  it('readSettingsRaw returns null when nothing is stored', () => {
    expect(readSettingsRaw(REL_PATH, LEGACY_KEY)).toBeNull();
  });

  it('initializeGenerationSettingsStore is a no-op in the browser (reads still hit localStorage)', async () => {
    window.localStorage.setItem(LEGACY_KEY, '{"seed":1}');
    await initializeGenerationSettingsStore();
    expect(readSettingsRaw(REL_PATH, LEGACY_KEY)).toBe('{"seed":1}');
  });

  it('keeps remote profile writes separate from the local shared profile', () => {
    const profileId = settingsProfileIdForRemoteWorkspace('rw_cloud')!;

    expect(writeSettingsRaw(REL_PATH, LEGACY_KEY, '{"scope":"local"}')).toBe(true);
    expect(
      writeSettingsRaw(
        REL_PATH,
        LEGACY_KEY,
        '{"scope":"remote"}',
        { profileId },
      ),
    ).toBe(true);

    expect(readSettingsRaw(REL_PATH, LEGACY_KEY)).toBe('{"scope":"local"}');
    expect(readSettingsRaw(REL_PATH, LEGACY_KEY, { profileId })).toBe(
      '{"scope":"remote"}',
    );
    expect(window.localStorage.getItem(LEGACY_KEY)).toBe('{"scope":"local"}');
    expect(window.localStorage.getItem('ultragamestudio.settingsProfiles.v1')).toContain(
      profileId,
    );
  });

  it('writeSettingsRaw returns false when localStorage.setItem throws (quota)', () => {
    // jsdom routes setItem through Storage.prototype, so spy there.
    const spy = vi
      .spyOn(Storage.prototype, 'setItem')
      .mockImplementation(() => {
        throw new DOMException('quota', 'QuotaExceededError');
      });
    try {
      const ok = writeSettingsRaw(REL_PATH, LEGACY_KEY, '{"x":1}');
      expect(ok).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });
});
