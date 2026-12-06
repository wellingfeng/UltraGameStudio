import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import Sidebar from '@/panels/Sidebar';
import { historyStore } from '@/store/history/store';
import { useStore } from '@/store/useStore';
import type { Session } from '@/store/types';

const workspaceId = 'topic-workspace';
const rootSession: Session = {
  id: 'topic-root',
  workspaceId,
  title: '话题根',
  createdAt: 1,
  updatedAt: 500,
  isWorkflow: false,
};
const childSession: Session = {
  id: 'topic-child',
  workspaceId,
  title: '子会话甲',
  parentSessionId: 'topic-root',
  topicOrigin: { kind: 'fork' },
  createdAt: 2,
  updatedAt: 400,
  isWorkflow: false,
};
const grandchildSession: Session = {
  id: 'topic-grandchild',
  workspaceId,
  title: '孙会话乙',
  parentSessionId: 'topic-child',
  topicOrigin: { kind: 'branch', messageId: 'm1' },
  createdAt: 3,
  updatedAt: 300,
  isWorkflow: false,
};

let root: Root | undefined;
const originalCreateTopicChildSession =
  useStore.getState().createTopicChildSession;

async function setup() {
  window.localStorage.clear();
  const workspace = {
    id: workspaceId,
    path: 'E:/topic-test',
    name: '话题测试',
    updatedAt: 500,
    sessionCount: 3,
  };
  useStore.setState({
    historyReady: true,
    locale: 'zh-CN',
    activeWorkspaceId: workspaceId,
    selectedWorkspaceId: workspaceId,
    activeSessionId: rootSession.id,
    workspaces: [workspace],
    sessions: [rootSession, childSession, grandchildSession],
    sessionTree: {
      [workspaceId]: [rootSession, childSession, grandchildSession],
    },
    messages: [],
    composerDraft: '',
    composerDrafts: {},
    chattingSessions: [],
    runningSessions: [],
    aiEditingSessions: [],
    waitingInputSessions: [],
    jobSessions: [],
  });
  vi.spyOn(historyStore, 'patchConfig').mockResolvedValue({} as never);
  vi.spyOn(historyStore, 'listSessions').mockResolvedValue([]);
  const container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root!.render(<Sidebar />));
  return container;
}

function depths(container: HTMLElement): number[] {
  return [...container.querySelectorAll<HTMLElement>('[data-session-depth]')]
    .map((element) => Number(element.dataset.sessionDepth));
}

function findButton(container: HTMLElement, label: string): HTMLButtonElement {
  const button = [...container.querySelectorAll('button')].find(
    (item) => item.getAttribute('aria-label') === label,
  );
  expect(button, `button ${label}`).toBeTruthy();
  return button as HTMLButtonElement;
}

async function click(element: HTMLElement) {
  await act(async () => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await Promise.resolve();
  });
}

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  useStore.setState({ createTopicChildSession: originalCreateTopicChildSession });
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

it('renders topics as an indented tree by default', async () => {
  const container = await setup();
  expect(depths(container)).toEqual([0, 1, 2]);
  expect(container.textContent).toContain('子会话甲');
  expect(container.textContent).toContain('孙会话乙');
  expect(
    container.querySelector('[data-topic-origin="fork"]'),
  ).toBeTruthy();
  expect(
    container.querySelector('[data-topic-origin="branch"]'),
  ).toBeTruthy();
});

it('collapses and expands a topic subtree', async () => {
  const container = await setup();
  await click(findButton(container, '收起话题'));
  expect(depths(container)).toEqual([0]);
  expect(container.textContent).not.toContain('子会话甲');
  await click(findButton(container, '展开话题'));
  expect(depths(container)).toEqual([0, 1, 2]);
});

it('derives an empty child from the topic row', async () => {
  const container = await setup();
  const createChild = vi.fn(async () => 'new-child');
  await act(async () => {
    useStore.setState({ createTopicChildSession: createChild });
  });
  await click(findButton(container, '新建子会话'));
  expect(createChild).toHaveBeenCalledWith('topic-root', workspaceId);
});

it('switches to a flat list and remembers the choice', async () => {
  const container = await setup();
  await click(findButton(container, '切换为平铺视图'));
  expect(depths(container)).toEqual([0, 0, 0]);
  expect(
    window.localStorage.getItem('ultragamestudio.sidebarSessionView.v1'),
  ).toBe('flat');
  await click(findButton(container, '切换为树形视图'));
  expect(depths(container)).toEqual([0, 1, 2]);
});

it('keeps the parent chain when a child matches the search', async () => {
  const container = await setup();
  const input = container.querySelector<HTMLInputElement>(
    'input[aria-label="搜索会话"]',
  );
  expect(input).toBeTruthy();
  Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    'value',
  )!.set!.call(input, '子会话甲');
  await act(async () => {
    input!.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(container.textContent).toContain('话题根');
  expect(container.textContent).toContain('子会话甲');
  expect(depths(container)).toEqual([0, 1, 2]);
});
