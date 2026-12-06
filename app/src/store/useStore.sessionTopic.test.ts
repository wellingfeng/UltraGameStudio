import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { historyStore } from './history/store';
import { useStore } from './useStore';
import type { Session } from './types';

const workspaceId = 'topic-store-workspace';
const root: Session = {
  id: 'topic-a',
  workspaceId,
  title: '根',
  createdAt: 1,
  isWorkflow: false,
};
const child: Session = {
  id: 'topic-b',
  workspaceId,
  parentSessionId: root.id,
  topicOrigin: { kind: 'fork' },
  title: '子',
  createdAt: 2,
  isWorkflow: false,
};
const grandchild: Session = {
  id: 'topic-c',
  workspaceId,
  parentSessionId: child.id,
  title: '孙',
  createdAt: 3,
  isWorkflow: false,
};

function setSessions(sessions: Session[]) {
  useStore.setState({
    historyReady: true,
    activeWorkspaceId: workspaceId,
    sessions,
    sessionTree: { [workspaceId]: sessions },
  });
}

beforeEach(() => {
  setSessions([root, child, grandchild]);
});

afterEach(() => {
  vi.restoreAllMocks();
});

it('promotes a child to a root and persists the cleared parent', async () => {
  const update = vi
    .spyOn(historyStore, 'updateSession')
    .mockResolvedValue({} as never);

  const ok = await useStore
    .getState()
    .setSessionTopicParent(child.id, workspaceId, null);

  expect(ok).toBe(true);
  expect(update).toHaveBeenCalledWith(
    workspaceId,
    child.id,
    expect.objectContaining({
      meta: { parentSessionId: null, topicOrigin: null },
      preserveUpdatedAt: true,
    }),
  );
  const state = useStore.getState();
  expect(
    state.sessions.find((item) => item.id === child.id)?.parentSessionId,
  ).toBeNull();
  expect(
    state.sessionTree[workspaceId].find((item) => item.id === child.id)
      ?.parentSessionId,
  ).toBeNull();
});

it('rejects a re-parent that would create a cycle', async () => {
  const update = vi
    .spyOn(historyStore, 'updateSession')
    .mockResolvedValue({} as never);

  const ok = await useStore
    .getState()
    .setSessionTopicParent(root.id, workspaceId, grandchild.id);

  expect(ok).toBe(false);
  expect(update).not.toHaveBeenCalled();
  expect(
    useStore.getState().sessions.find((item) => item.id === root.id)
      ?.parentSessionId,
  ).toBeUndefined();
});

it('rejects a fourth level', async () => {
  const extra: Session = {
    id: 'topic-d',
    workspaceId,
    title: '第四层',
    createdAt: 4,
    isWorkflow: false,
  };
  setSessions([root, child, grandchild, extra]);
  const update = vi
    .spyOn(historyStore, 'updateSession')
    .mockResolvedValue({} as never);

  const ok = await useStore
    .getState()
    .setSessionTopicParent(extra.id, workspaceId, grandchild.id);

  expect(ok).toBe(false);
  expect(update).not.toHaveBeenCalled();
  expect(
    useStore.getState().sessions.find((item) => item.id === extra.id)
      ?.parentSessionId,
  ).toBeUndefined();
});

it('rejects a missing parent and leaves memory untouched', async () => {
  const update = vi
    .spyOn(historyStore, 'updateSession')
    .mockResolvedValue({} as never);

  const ok = await useStore
    .getState()
    .setSessionTopicParent(child.id, workspaceId, 'missing-parent');

  expect(ok).toBe(false);
  expect(update).not.toHaveBeenCalled();
});
