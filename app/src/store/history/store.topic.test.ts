import { afterEach, expect, it } from 'vitest';
import { __resetHistorySessionCacheForTests, historyStore } from './store';

afterEach(() => {
  __resetHistorySessionCacheForTests();
  window.localStorage.clear();
});

it('round-trips topic fields through the session index', async () => {
  const record = await historyStore.createSession({
    workspaceId: '__default__',
    id: 'topic-roundtrip',
    isWorkflow: false,
    messages: [],
    meta: {
      parentSessionId: 'parent-id',
      topicOrigin: { kind: 'branch', messageId: 'm9' },
    },
  });

  __resetHistorySessionCacheForTests();
  const summary = (await historyStore.listSessions(record.workspaceId)).find(
    (item) => item.id === record.id,
  );
  expect(summary?.parentSessionId).toBe('parent-id');
  expect(summary?.topicOrigin).toEqual({ kind: 'branch', messageId: 'm9' });

  const full = await historyStore.getSession(record.workspaceId, record.id);
  expect(full?.meta?.parentSessionId).toBe('parent-id');
  expect(full?.meta?.topicOrigin).toEqual({ kind: 'branch', messageId: 'm9' });
});

it('persists promotion back to a topic root', async () => {
  const record = await historyStore.createSession({
    workspaceId: '__default__',
    id: 'topic-promoted',
    isWorkflow: false,
    messages: [],
    meta: { parentSessionId: 'parent-id', topicOrigin: { kind: 'fork' } },
  });

  await historyStore.updateSession(record.workspaceId, record.id, {
    meta: { parentSessionId: null, topicOrigin: null },
    preserveUpdatedAt: true,
  });
  __resetHistorySessionCacheForTests();

  const summary = (await historyStore.listSessions(record.workspaceId)).find(
    (item) => item.id === record.id,
  );
  expect(summary?.parentSessionId).toBeUndefined();
  expect(summary?.topicOrigin).toBeUndefined();
});
