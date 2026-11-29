import { afterEach, expect, it, vi } from 'vitest';
import { simpleBlueprint } from '@/core/defaultBlueprint';
import { historyStore, __resetHistorySessionCacheForTests } from '@/store/history/store';
import { activeRuns, activeAiEdits, aiEditSnapshots } from '@/store/channelRegistry';
import { flushChatPersistenceForQuit, useStore } from '@/store/useStore';
import { estimateRetainedHistoryBytes } from '@/store/history/payloadBudget';
import type { Message } from '@/store/types';
import type { RunChannel } from '@/store/channelTypes';

const mocks = vi.hoisted(() => ({
  invoke: vi.fn<(name: string) => Promise<void>>().mockResolvedValue(undefined),
  listen: vi.fn<(name: string, handler: () => void) => Promise<() => void>>().mockResolvedValue(() => {}),
}));
vi.mock('@/lib/tauri', async (original) => ({ ...(await original()), isTauri: () => true, tauriAvailable: () => false }));
vi.mock('@tauri-apps/api/event', () => ({ listen: mocks.listen }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ confirm: async () => true }));
vi.mock('@/lib/secureStorage', async (original) => ({ ...(await original()), flushSecureStorage: async () => {}, flushSecretsToLocalStorageFallback: () => {} }));
vi.mock('@/lib/generationSettingsStore', async (original) => ({ ...(await original()), flushGenerationSettings: async () => {} }));
vi.mock('@/lib/settingsProfile', async (original) => ({ ...(await original()), flushRemoteProfileWrites: async () => {} }));
vi.mock('@/lib/apiConfig', async (original) => ({ ...(await original()), flushApiConfigDiskWrites: async () => {} }));
vi.mock('@/lib/gatewayConfig', async (original) => ({ ...(await original()), flushGatewayConfigDiskWrites: async () => {} }));
vi.mock('@/lib/composerStorage', async (original) => ({ ...(await original()), flushPersonalInstructionsDiskWrites: async () => {} }));
vi.mock('@/lib/downloadRegistry', async (original) => ({ ...(await original()), flushAssetIndex: async () => {} }));
vi.mock('@/components/temporaryChat/sessions', async (original) => ({ ...(await original()), flushTemporaryChatSessions: async () => {} }));

import { installQuitFlushHandler, resetQuitFlushForTests } from './quitFlush';

function oldMessages(): Message[] {
  return Array.from({ length: 2400 }, (_, index) => ({ id: `old-${index}`, role: 'user', text: 'retained history', createdAt: index + 1 }));
}
const storageKey = (id: string) => `ultragamestudio.history.v1:workspaces/__default__/sessions/${id}.json`;

afterEach(async () => {
  vi.restoreAllMocks();
  activeRuns.clear(); activeAiEdits.clear(); aiEditSnapshots.clear();
  await flushChatPersistenceForQuit().catch(() => {});
  await historyStore.flush().catch(() => {});
  __resetHistorySessionCacheForTests();
  resetQuitFlushForTests();
});

it('tray quit saves a valid large workflow without counting its original history twice', async () => {
  resetQuitFlushForTests();
  vi.clearAllMocks();
  await historyStore.ready();
  const id = 'quit-large-origin';
  const workflow = simpleBlueprint('Large origin fixture');
  const old = oldMessages();
  await historyStore.createSession({ workspaceId: '__default__', id, isWorkflow: true, workflow, messages: old });
  // Independently loaded origin and current messages have equal bytes but not
  // equal references, as happens after a native history read.
  const messages: Message[] = [...structuredClone(old), { id: 'final', role: 'assistant', text: 'exact final reply', createdAt: 3000 }];
  expect(() => estimateRetainedHistoryBytes({ patch: { messages }, reconciliation: { originMessages: old } }))
    .toThrow('HISTORY_PAYLOAD_COMPLEXITY');
  expect(estimateRetainedHistoryBytes({ messages, workflow })).toBeGreaterThan(0);
  useStore.setState({ activeWorkspaceId: 'other', activeSessionId: 'other', messages: [] });
  const channel: RunChannel = { key: `__default__::${id}`, workspaceId: '__default__', sessionId: id,
    cancelled: false, workflow, config: {}, cliRunIds: new Set(), messages,
    runState: {}, runOutputs: { node: 'final output' }, failedNodeId: null, error: null };
  activeRuns.set(channel.key, channel);
  const alert = vi.spyOn(window, 'alert').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  await installQuitFlushHandler();
  mocks.listen.mock.calls.find(([name]) => name === 'ugs:before-quit')![1]();
  await vi.waitFor(() => expect(mocks.invoke.mock.calls.some(([name]) => name === 'ugs_quit_flush_done' || name === 'ugs_quit_cancel')).toBe(true));
  expect(mocks.invoke).toHaveBeenCalledWith('ugs_quit_flush_done');
  expect(mocks.invoke).not.toHaveBeenCalledWith('ugs_quit_cancel');
  expect(alert).not.toHaveBeenCalled();
  const saved = JSON.parse(localStorage.getItem(storageKey(id))!);
  expect(saved.messages.slice(0, messages.length)).toEqual(messages);
  expect(saved.messages.slice(messages.length)).toEqual([
    expect.objectContaining({ role: 'assistant', text: expect.stringContaining('运行已中止（退出前保存）') }),
  ]);
  expect(saved.workflow.meta.run.status).toBe('interrupted');
  __resetHistorySessionCacheForTests();
  expect((await historyStore.getSessionForGeneration('__default__', id))?.messages).toEqual(saved.messages);
});

it('large reconciliation still excludes a changed message deleted before its queued write', async () => {
  await historyStore.ready();
  const id = 'large-reconciliation-deletion';
  const old = oldMessages();
  const origin = await historyStore.createSession({ workspaceId: '__default__', id, isWorkflow: false, messages: old });
  const changed = { ...old[0], text: 'must not resurrect', editedAt: 4000 };
  const added: Message = { id: 'new', role: 'assistant', text: 'preserve final', createdAt: 4001 };
  const deletion = historyStore.updateSession('__default__', id, { messages: old.slice(1) });
  const result = historyStore.updateSessionIfGeneration('__default__', id, origin,
    { messages: [changed, ...structuredClone(old.slice(1)), added], mergeMessages: true }, { originMessages: old });
  await deletion;
  await expect(result).resolves.toMatchObject({ messages: [added] });
  const saved = JSON.parse(localStorage.getItem(storageKey(id))!);
  expect(saved.messages).toEqual([...old.slice(1), added]);
});

it('rejects unsafe original history before comparison and reports it through the quit barrier', async () => {
  await historyStore.ready();
  const id = 'unsafe-reconciliation-origin';
  const origin = await historyStore.createSession({ workspaceId: '__default__', id, isWorkflow: false });
  let reads = 0;
  const original: Message = { id: 'unsafe', role: 'user', createdAt: 1, get text() { reads++; return 'unsafe'; } };
  const added: Message = { id: 'new', role: 'assistant', text: 'not written', createdAt: 2 };
  await expect(historyStore.updateSessionIfGeneration('__default__', id, origin,
    { messages: [added], mergeMessages: true }, { originMessages: [original] })).rejects.toThrow('HISTORY_PAYLOAD_UNSUPPORTED');
  expect(reads).toBe(0);
  await expect(historyStore.flush()).rejects.toThrow('HISTORY_PAYLOAD_UNSUPPORTED');
  expect(JSON.parse(localStorage.getItem(storageKey(id))!).messages).toEqual([]);
});

it('never calls an inherited array filter getter during reconciliation preparation', async () => {
  const old: Message = { id: 'old', role: 'user', text: 'original', createdAt: 1 };
  const origin = await historyStore.createSession({ workspaceId: '__default__', id: 'safe-prototype-preparation', isWorkflow: false, messages: [old] });
  const bytes = localStorage.getItem(storageKey(origin.id));
  const filter = Object.getOwnPropertyDescriptor(Array.prototype, 'filter')!;
  let reads = 0;
  let result: ReturnType<typeof historyStore.updateSessionIfGeneration>;
  try {
    Object.defineProperty(Array.prototype, 'filter', { configurable: true, enumerable: false,
      get() { reads++; return filter.value; } });
    result = historyStore.updateSessionIfGeneration('__default__', origin.id,
      { ...origin, generation: 'obsolete' },
      { messages: [structuredClone(old)], mergeMessages: true }, { originMessages: [old] });
  } finally { Object.defineProperty(Array.prototype, 'filter', filter); }
  await expect(result!).resolves.toBeNull();
  expect(reads).toBe(0);
  expect(localStorage.getItem(storageKey(origin.id))).toBe(bytes);
});

it('does not stringify large escaped messages before bounded queue admission', async () => {
  const origin = await historyStore.createSession({ workspaceId: '__default__', id: 'safe-comparison-budget', isWorkflow: false });
  const old: Message = { id: 'old', role: 'assistant', text: '\u0000'.repeat(6_000_000), createdAt: 1 };
  const next = { ...old };
  const patch = { messages: [next], mergeMessages: true };
  const reconciliation = { originMessages: [old] };
  expect(estimateRetainedHistoryBytes(patch)).toBeLessThan(32 * 1024 * 1024);
  expect(estimateRetainedHistoryBytes(reconciliation)).toBeLessThan(32 * 1024 * 1024);
  const stringify = JSON.stringify;
  let comparisonCalls = 0;
  let result: ReturnType<typeof historyStore.updateSessionIfGeneration>;
  try {
    vi.spyOn(JSON, 'stringify').mockImplementation((value, replacer, space) => {
      if (value === old || value === next) comparisonCalls++;
      return stringify(value, replacer, space);
    });
    result = historyStore.updateSessionIfGeneration('__default__', origin.id,
      { ...origin, generation: 'obsolete' }, patch, reconciliation, { terminal: true });
  } finally { JSON.stringify = stringify; }
  await expect(result!).resolves.toBeNull();
  expect(comparisonCalls).toBe(0);
});

it('ignores JSON-invisible symbol getters when preparing a patch', async () => {
  const origin = await historyStore.createSession({ workspaceId: '__default__', id: 'safe-symbol-preparation', isWorkflow: false });
  const bytes = localStorage.getItem(storageKey(origin.id));
  let reads = 0;
  const patch = { messages: [], mergeMessages: true };
  Object.defineProperty(patch, Symbol.iterator, { enumerable: true, configurable: true,
    get() { reads++; return undefined; } });
  expect(estimateRetainedHistoryBytes(patch)).toBeGreaterThan(0);
  expect(reads).toBe(0);
  const result = historyStore.updateSessionIfGeneration('__default__', origin.id,
    { ...origin, generation: 'obsolete' }, patch, { originMessages: [] });
  const beforeReturn = reads;
  await expect(result).resolves.toBeNull();
  expect(beforeReturn).toBe(0);
  expect(reads).toBe(0);
  expect(localStorage.getItem(storageKey(origin.id))).toBe(bytes);
});
