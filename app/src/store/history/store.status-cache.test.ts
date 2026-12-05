import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { historyStore, __resetHistorySessionCacheForTests } from './store';
import * as tauri from '@/lib/tauri';
import { invoke } from '@tauri-apps/api/core';
import type { SessionRecord } from './types';
import type { Message } from '../types';
import type { SessionDelta } from './sessionDelta';
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
const ws = 'status-cache-independent';
const path = `workspaces/${ws}/sessions/source.json`;
const bytes = new Map<string, string>();
const writes: {path: string; payload: SessionRecord & Partial<SessionDelta>}[] = [];
let targetMode: 'normal' | 'drop' | 'write-fail' | 'read-fail' | 'bad-json' | 'journal-full' | 'metadata-fail' = 'normal';
const user: Message = { id: 'user-pending', role: 'user', text: 'optimistic only', createdAt: 2 };
const final: Message = { id: 'final-new', role: 'assistant', text: 'new final', createdAt: 3 };
const status = { terminalStatusOnly: true, meta: { runStatus: 'error' as const, unreadCompletion: true } };
// IPC backing simulator: real store/serializer/sessionDelta; journal replay mirrors
// history_journal.rs apply(fields, deleted, upserts, order), not renderer cache.
function applyDelta(previous: SessionRecord, delta: SessionDelta) {
  const next = { ...previous, ...delta.fields, messages: [...previous.messages] };
  for (const key of delta.deleted) delete (next as unknown as Record<string, unknown>)[key];
  for (const message of delta.messages.upserts) {
    const index = next.messages.findIndex((m: Message) => m.id === message.id);
    if (index === -1) next.messages.push(message); else next.messages[index] = message;
  }
  if (delta.messages.order) {
    next.messages = delta.messages.order.map((id: string) => {
      const message = next.messages.find((m: Message) => m.id === id);
      if (!message) throw new Error('journal order message missing');
      return message;
    });
  }
  return next;
}
function durable(): SessionRecord { return JSON.parse(bytes.get(path)!); }
function writeDurable(record: SessionRecord) { bytes.set(path, JSON.stringify(record)); }
async function optimistic() {
  const origin = await historyStore.createSession({ workspaceId: ws, id: 'source', isWorkflow: false, title: 'backing', messages: [] });
  targetMode = 'drop';
  await historyStore.appendMessage(ws, 'source', user);
  targetMode = 'normal';
  expect(durable().messages).toEqual([]);
  expect((await historyStore.getSession(ws, 'source'))!.messages).toEqual([user]);
  writes.length = 0;
  return origin;
}
beforeEach(async () => {
  await historyStore.flush().catch(() => {});
  __resetHistorySessionCacheForTests();
  localStorage.clear(); bytes.clear(); writes.length = 0; targetMode = 'normal';
  vi.spyOn(tauri, 'tauriAvailable').mockReturnValue(true);
  vi.mocked(invoke).mockReset().mockImplementation(async (name: string, args: Parameters<typeof invoke>[1] = {}) => {
    if (Array.isArray(args)) throw new Error('unexpected array history arguments');
    const p = String('relPath' in args ? args.relPath : '');
    if (name === 'history_root') return 'memory://independent-status-cache';
    if (name === 'history_read_json') {
      if (p === path && targetMode === 'read-fail') throw new Error('actual-read-io');
      if (p === path && targetMode === 'bad-json') return '{invalid-json' as never;
      return (bytes.get(p) ?? null) as never;
    }
    if (name === 'history_write_json') {
      const payload = JSON.parse(String('json' in args ? args.json : '')); writes.push({path: p, payload});
      if (p === path && targetMode === 'drop') return undefined as never;
      if (p === path && targetMode === 'write-fail') throw new Error('actual-write-io');
      if (p === path && targetMode === 'journal-full' && payload.__ugsJournal === 1) {
        targetMode = 'normal'; throw new Error('HISTORY_JOURNAL_FULL');
      }
      if (p === `workspaces/${ws}/sessions/index.json` && targetMode === 'metadata-fail') throw new Error('actual-index-io');
      bytes.set(p, JSON.stringify(payload.__ugsJournal === 1 ? applyDelta(JSON.parse(bytes.get(p)!), payload) : payload));
      return undefined as never;
    }
    if (name === 'history_list_dir') {
      const prefix = p + (p ? '/' : '');
      return [...new Set([...bytes.keys()].filter(k => k.startsWith(prefix)).map(k => k.slice(prefix.length).split('/')[0]))] as never;
    }
    if (name === 'history_remove') {
      for (const key of bytes.keys()) if (key === p || key.startsWith(p + '/')) bytes.delete(key);
      return undefined as never;
    }
    throw new Error(`unexpected history command: ${name}`);
  });
});
afterEach(async () => {
  targetMode = 'normal'; await historyStore.flush().catch(() => {});
  __resetHistorySessionCacheForTests(); vi.restoreAllMocks();
});

it('same-generation terminal CAS preserves optimistic messages but journal writes no messages', async () => {
  const origin = await optimistic();
  const result = await historyStore.updateSessionIfGeneration(ws, 'source', origin, status);
  expect(result?.record.messages).toEqual([]); // authoritative return stays authoritative
  expect(durable().messages).toEqual([]);
  expect(durable().meta?.runStatus).toBe('error');
  expect((await historyStore.getSession(ws, 'source'))!.messages).toEqual([user]);
  const target = writes.filter(w => w.path === path);
  expect(target).toHaveLength(1);
  expect(target[0].payload.messages).toEqual({upserts: []});
});

it('only status fields are applied to a divergent same-generation optimistic view', async () => {
  const origin = await optimistic();
  targetMode = 'drop';
  await historyStore.updateSession(ws, 'source', { title: 'optimistic title', meta: { composerDraft: 'unsaved draft' } });
  const view = await historyStore.getSession(ws, 'source');
  targetMode = 'normal';
  await historyStore.updateSessionIfGeneration(ws, 'source', origin, status);
  const after = (await historyStore.getSession(ws, 'source'))!;
  expect(after.title).toBe('optimistic title');
  expect(after.meta).toMatchObject({ composerDraft: 'unsaved draft', runStatus: 'error' });
  expect(after.messages).toEqual(view!.messages);
  expect(durable().title).toBe('backing');
  expect(durable().meta?.composerDraft).toBeUndefined();
  expect(durable().messages).toEqual([]);
});

it('a genuine write failure retains the view and reaches flush; explicit retry remains status-only', async () => {
  const origin = await optimistic();
  targetMode = 'write-fail';
  await expect(historyStore.updateSessionIfGeneration(ws, 'source', origin, status)).rejects.toThrow('actual-write-io');
  await expect(historyStore.flush()).rejects.toThrow('actual-write-io');
  expect((await historyStore.getSession(ws, 'source'))!.messages).toEqual([user]);
  expect(durable().meta?.runStatus).toBeUndefined();
  targetMode = 'normal';
  await historyStore.updateSessionIfGeneration(ws, 'source', origin, status);
  expect(durable().messages).toEqual([]);
  expect(durable().meta?.runStatus).toBe('error');
});

it.each(['read-fail', 'bad-json'] as const)('authoritative %s remains an error rather than obsolete success', async (mode) => {
  const origin = await optimistic(); targetMode = mode;
  const operation = historyStore.updateSessionIfGeneration(ws, 'source', origin, status);
  if (mode === 'read-fail') await expect(operation).rejects.toThrow('actual-read-io');
  else await expect(operation).rejects.toBeInstanceOf(SyntaxError);
  await expect(historyStore.flush()).rejects.toThrow();
  expect((await historyStore.getSession(ws, 'source'))!.messages).toEqual([user]);
  expect(writes.filter(w => w.path === path)).toEqual([]);
});

it('maintenance absence behind a hydrated cache never resurrects backing', async () => {
  const origin = await optimistic(); bytes.delete(path);
  expect(await historyStore.updateSessionIfGeneration(ws, 'source', origin, status)).toBeNull();
  expect(bytes.has(path)).toBe(false);
  expect(writes.filter(w => w.path === path)).toEqual([]);
});

it('same-clock replacement rejects the old origin and never restores the mismatched cache', async () => {
  const origin = await optimistic();
  const replacement = { ...durable(), generation: 'replacement-generation', messages: [final] };
  writeDurable(replacement);
  const before = bytes.get(path);
  expect(await historyStore.updateSessionIfGeneration(ws, 'source', origin, status)).toBeNull();
  expect(bytes.get(path)).toBe(before);
  await historyStore.updateSessionIfGeneration(ws, 'source', replacement, status);
  expect((await historyStore.getSession(ws, 'source'))!.messages).toEqual([final]);
  expect(durable().messages).toEqual([final]);
});

it('sourceFingerprint mismatch prevents restoring the same-id same-generation view', async () => {
  await optimistic();
  const replacement = { ...durable(), sourceFingerprint: 'new-fingerprint', messages: [final] };
  writeDurable(replacement);
  await historyStore.updateSessionIfGeneration(ws, 'source', replacement, status);
  expect((await historyStore.getSession(ws, 'source'))!.messages).toEqual([final]);
  expect(durable().messages).toEqual([final]);
});

it('journal-full fallback writes authoritative full bytes without optimistic resurrection', async () => {
  const origin = await optimistic(); targetMode = 'journal-full';
  await historyStore.updateSessionIfGeneration(ws, 'source', origin, status);
  const target = writes.filter(w => w.path === path);
  expect(target).toHaveLength(2);
  expect(target[0].payload.__ugsJournal).toBe(1);
  expect(target[1].payload.__ugsJournal).toBeUndefined();
  expect(target[1].payload.messages).toEqual([]);
  expect(durable().messages).toEqual([]);
  expect((await historyStore.getSession(ws, 'source'))!.messages).toEqual([user]);
});

it('browser full-record fallback writes backing baseline but retains the UI view', async () => {
  const origin = await optimistic();
  localStorage.setItem('ultragamestudio.history.v1:' + path, bytes.get(path)!);
  vi.mocked(tauri.tauriAvailable).mockReturnValue(false);
  await historyStore.updateSessionIfGeneration(ws, 'source', origin, status);
  const record = JSON.parse(localStorage.getItem('ultragamestudio.history.v1:' + path)!);
  expect(record.messages).toEqual([]);
  expect(record.meta.runStatus).toBe('error');
  expect((await historyStore.getSession(ws, 'source'))!.messages).toEqual([user]);
});

it('metadata failure still rejects and preserves the optimistic view after target bytes wrote', async () => {
  const origin = await optimistic(); targetMode = 'metadata-fail';
  await expect(historyStore.updateSessionIfGeneration(ws, 'source', origin, status)).rejects.toThrow('actual-index-io');
  await expect(historyStore.flush()).rejects.toThrow('actual-index-io');
  expect(durable().messages).toEqual([]);
  expect(durable().meta?.runStatus).toBe('error');
  expect((await historyStore.getSession(ws, 'source'))!.messages).toEqual([user]);
});

it('a later ordinary final CAS still rebases on backing and omits maintenance-deleted historical messages', async () => {
  const origin = await optimistic();
  await historyStore.updateSessionIfGeneration(ws, 'source', origin, status);
  await historyStore.updateSessionIfGeneration(ws, 'source', origin, { messages: [user, final], mergeMessages: true }, { originMessages: [user] });
  expect(durable().messages).toEqual([final]);
  expect((await historyStore.getSession(ws, 'source'))!.messages).toEqual([final]);
});

it('invalid terminal message patches remain rejected without losing the view', async () => {
  const origin = await optimistic();
  await expect(historyStore.updateSessionIfGeneration(ws, 'source', origin, { ...status, messages: [final] })).rejects.toThrow('HISTORY_TERMINAL_STATUS_PATCH_INVALID');
  await expect(historyStore.flush()).rejects.toThrow('HISTORY_TERMINAL_STATUS_PATCH_INVALID');
  expect(durable().messages).toEqual([]);
  expect((await historyStore.getSession(ws, 'source'))!.messages).toEqual([user]);
});
