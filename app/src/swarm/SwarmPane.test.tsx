import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import SwarmPane from './SwarmPane';
import { pickMemberColor, useSwarmStore } from './useSwarmStore';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('SwarmPane UI', () => {
  const chatKey = 'ws_ui:s1';
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    const store = useSwarmStore.getState();
    store.clearSession(chatKey);
    store.createSession({
      id: 'swarm_ui_1',
      chatSessionKey: chatKey,
      cwd: '/repo',
      task: 'Add stats and dedupe',
      title: 'stats and dedupe packages',
    });
    store.addMembers(chatKey, [
      {
        name: 'stats',
        role: 'author',
        summary: 'implementing internal/stats',
        ownedPaths: ['internal/stats/'],
        readOnly: false,
        color: pickMemberColor(1, 'author'),
        status: 'waiting',
        cliSessionId: 'c1',
        hasRunOnce: true,
        turnCount: 1,
        liveOutput: '',
        logs: [],
        lastActiveAt: Date.now(),
      },
      {
        name: 'verifier',
        role: 'verifier',
        summary: 'running tests and reviewing diffs',
        ownedPaths: [],
        readOnly: true,
        color: pickMemberColor(2, 'verifier'),
        status: 'working',
        cliSessionId: 'c2',
        hasRunOnce: false,
        turnCount: 0,
        liveOutput: 'Running go test ./...',
        logs: [],
        lastActiveAt: Date.now(),
      },
    ]);
    store.addPost(chatKey, {
      from: 'coordinator',
      mentions: ['stats', 'verifier'],
      kind: 'brief',
      body: 'You own `internal/stats/`.',
    });
    store.addPost(chatKey, {
      from: 'stats',
      mentions: ['verifier'],
      kind: 'update',
      body: '`internal/stats` is ready for verification.',
      filesChanged: ['internal/stats/stats.go'],
    });
    store.openPane('board');
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('switches between Board, Members, and Graph tabs and filters posts', () => {
    act(() => {
      root.render(<SwarmPane chatSessionKey={chatKey} />);
    });

    expect(container.textContent).toContain('stats and dedupe packages');
    expect(container.textContent).toContain('is ready for verification.');

    // Filter Board by search query
    const search = container.querySelector<HTMLInputElement>(
      'input[aria-label="Search swarm board"]',
    )!;
    expect(search).toBeTruthy();
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        'value',
      )?.set;
      setter?.call(search, 'You own');
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(container.textContent).not.toContain('is ready for verification.');

    // Switch to Members tab
    const tabs = Array.from(container.querySelectorAll<HTMLButtonElement>('.ugs-swarm-tab'));
    const membersTab = tabs.find((b) => b.textContent?.includes('Members'))!;
    act(() => {
      membersTab.click();
    });
    expect(container.textContent).toContain('Swarm Worker (stats)');
    expect(container.textContent).toContain('Swarm Worker (verifier)');

    // Expand verifier to see live output
    const verifierBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>('.ugs-swarm-member-row'),
    ).find((b) => b.textContent?.includes('Swarm Worker (verifier)'))!;
    act(() => {
      verifierBtn.click();
    });
    expect(container.textContent).toContain('Running go test ./...');

    // Switch to Graph tab
    const graphTab = tabs.find((b) => b.textContent?.trim() === 'Graph')!;
    act(() => {
      graphTab.click();
    });
    expect(
      container.querySelector('svg[aria-label="Swarm communication graph"]'),
    ).toBeTruthy();
    expect(
      container.querySelector('input[aria-label="Timeline scrubber"]'),
    ).toBeTruthy();
  });
});
