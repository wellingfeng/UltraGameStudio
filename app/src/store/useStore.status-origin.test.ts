import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { __resetHistorySessionCacheForTests, historyStore } from './history/store';
import { __resetSimpleChatRuntimeForTests, flushChatPersistenceForQuit, syncAndPersistSessionRunStatus, useStore } from './useStore';
import { activeAiEdits, activeRuns, aiEditSnapshots } from './channelRegistry';
import { installQuitFlushHandler, resetQuitFlushForTests } from '@/lib/quitFlush';

const host = vi.hoisted(() => ({
  invoke: vi.fn<(name: string) => Promise<void>>().mockResolvedValue(undefined),
  listen: vi.fn<(name: string, handler: () => void) => Promise<() => void>>().mockResolvedValue(() => {}),
}));
vi.mock('@/lib/tauri', async original => ({ ...(await original()), isTauri: () => true, tauriAvailable: () => false }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: host.invoke }));
vi.mock('@tauri-apps/api/event', () => ({ listen: host.listen }));
vi.mock('@/lib/secureStorage', async original => ({ ...(await original()), flushSecureStorage: async () => {}, flushSecretsToLocalStorageFallback: () => {} }));
vi.mock('@/lib/generationSettingsStore', async original => ({ ...(await original()), flushGenerationSettings: async () => {} }));
vi.mock('@/lib/settingsProfile', async original => ({ ...(await original()), flushRemoteProfileWrites: async () => {} }));
vi.mock('@/lib/apiConfig', async original => ({ ...(await original()), flushApiConfigDiskWrites: async () => {} }));
vi.mock('@/lib/gatewayConfig', async original => ({ ...(await original()), flushGatewayConfigDiskWrites: async () => {} }));
vi.mock('@/lib/composerStorage', async original => ({ ...(await original()), flushPersonalInstructionsDiskWrites: async () => {} }));
vi.mock('@/lib/downloadRegistry', async original => ({ ...(await original()), flushAssetIndex: async () => {} }));
vi.mock('@/components/temporaryChat/sessions', async original => ({ ...(await original()), flushTemporaryChatSessions: async () => {} }));
vi.mock('@/store/composerDraftPersistence', async original => ({ ...(await original()), flushComposerDraftPersist: async () => {} }));

const ws = '__default__';
const storageKey = (id: string) => `ultragamestudio.history.v1:workspaces/${ws}/sessions/${id}.json`;
const settleBackground = () => new Promise(resolve => setTimeout(resolve, 20));
beforeEach(async () => {
  __resetSimpleChatRuntimeForTests();
  activeRuns.clear(); activeAiEdits.clear(); aiEditSnapshots.clear();
  __resetHistorySessionCacheForTests(); resetQuitFlushForTests(); vi.clearAllMocks();
  useStore.setState({ activeWorkspaceId: 'other', activeSessionId: 'other', messages: [] });
  await historyStore.ready();
});
afterEach(async () => {
  __resetSimpleChatRuntimeForTests();
  await historyStore.flush().catch(() => {});
  __resetHistorySessionCacheForTests(); resetQuitFlushForTests(); vi.restoreAllMocks();
});

it('tray quit retires an absent status target and durably saves a surviving target', async () => {
  const missing = 'b5de3683-6a8f-4b30-8ce7-89848ca263e1', kept = 'status-origin-kept';
  await historyStore.createSession({ workspaceId: ws, id: kept, isWorkflow: false, meta: { runStatus: 'running' } });
  const alert = vi.spyOn(window, 'alert').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  syncAndPersistSessionRunStatus({ workspaceId: ws, sessionId: missing }, 'success');
  syncAndPersistSessionRunStatus({ workspaceId: ws, sessionId: kept }, 'success');
  await settleBackground();
  await installQuitFlushHandler();
  host.listen.mock.calls.find(([name]) => name === 'ugs:before-quit')![1]();
  await vi.waitFor(() => expect(host.invoke.mock.calls.some(([name]) => name === 'ugs_quit_flush_done' || name === 'ugs_quit_cancel')).toBe(true));
  expect(host.invoke).toHaveBeenCalledWith('ugs_quit_flush_done');
  expect(host.invoke).not.toHaveBeenCalledWith('ugs_quit_cancel');
  expect(alert).not.toHaveBeenCalled();
  expect(localStorage.getItem(storageKey(missing))).toBeNull();
  expect(JSON.parse(localStorage.getItem(storageKey(kept))!).meta.runStatus).toBe('success');
});

it.each(['deleted', 'replacement'] as const)('retires a captured failed status after its original incarnation is %s', async kind => {
  const id = `status-origin-${kind}`;
  const record = await historyStore.createSession({ workspaceId: ws, id, isWorkflow: false, meta: { runStatus: 'running' } });
  const setItem = Storage.prototype.setItem;
  const writer = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
    if (key === storageKey(id)) throw new Error('status backing temporarily unavailable');
    setItem.call(this, key, value);
  });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  syncAndPersistSessionRunStatus({ workspaceId: ws, sessionId: id }, 'success');
  await settleBackground();
  await expect(historyStore.flush()).rejects.toThrow('status backing temporarily unavailable');
  writer.mockRestore();
  // Maintenance removes backing behind a warm cache. A same-clock replacement
  // proves timestamp-only checks cannot protect the original status obligation.
  if (kind === 'deleted') localStorage.removeItem(storageKey(id));
  else localStorage.setItem(storageKey(id), JSON.stringify({ ...record, generation: 'replacement-generation', meta: { runStatus: 'error' } }));
  const before = localStorage.getItem(storageKey(id));
  await flushChatPersistenceForQuit();
  await flushChatPersistenceForQuit();
  expect(localStorage.getItem(storageKey(id))).toBe(before);
});

it('keeps an initial origin read failure visible instead of binding the old status to a later replacement', async () => {
  const id = 'status-origin-unknown';
  await historyStore.createSession({ workspaceId: ws, id, isWorkflow: false, meta: { runStatus: 'running' } });
  __resetHistorySessionCacheForTests();
  const getItem = Storage.prototype.getItem;
  const reader = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, key) {
    if (key === storageKey(id)) throw new Error('status origin read unavailable');
    return getItem.call(this, key);
  });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  syncAndPersistSessionRunStatus({ workspaceId: ws, sessionId: id }, 'success');
  await settleBackground();
  await expect(flushChatPersistenceForQuit()).rejects.toThrow('status origin read unavailable');
  reader.mockRestore();
  const old = JSON.parse(localStorage.getItem(storageKey(id))!);
  localStorage.setItem(storageKey(id), JSON.stringify({ ...old, generation: 'replacement-generation', meta: { runStatus: 'error' } }));
  const before = localStorage.getItem(storageKey(id));
  await expect(flushChatPersistenceForQuit()).rejects.toThrow('status origin read unavailable');
  expect(localStorage.getItem(storageKey(id))).toBe(before);
});
