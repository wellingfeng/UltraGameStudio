import { afterEach, describe, expect, it } from 'vitest';
import {
  SPLIT_LAYOUT_MODES,
  activateTab,
  addTab,
  applyPreset,
  arrangeSplitLayout,
  closePane,
  closeTab,
  collectLeaves,
  countSplitTabs,
  dropTabIntoLayoutSlot,
  equalizeSplit,
  findFirstTabOfKind,
  findLeaf,
  findTab,
  focusPane,
  isDefaultSinglePane,
  loadSplitState,
  makeDefaultSplitState,
  makePresetSplitState,
  makeSplitTab,
  moveTab,
  moveTabToNewPane,
  saveSplitState,
  sanitizeSplitState,
  setBranchRatio,
  splitPane,
  splitStorageKey,
  toggleZoomPane,
  updateTab,
  zoomPane,
  type SplitBranch,
  type SplitLayoutMode,
  type SplitLeaf,
  type SplitState,
} from './splitLayout';

afterEach(() => {
  window.localStorage.clear();
});

function leaves(state: SplitState): SplitLeaf[] {
  return collectLeaves(state.root);
}

function branchesOf(node: SplitState['root']): SplitBranch[] {
  if (node.type === 'leaf') return [];
  return [node, ...branchesOf(node.first), ...branchesOf(node.second)];
}

describe('splitLayout presets', () => {
  it('defaults to one focused primary pane', () => {
    const state = makeDefaultSplitState();
    expect(isDefaultSinglePane(state)).toBe(true);
    const leaf = leaves(state)[0]!;
    expect(leaf.tabs.map((tab) => tab.kind)).toEqual(['primary']);
    expect(state.focusedPaneId).toBe(leaf.id);
    expect(state.zoomedPaneId).toBeNull();
  });

  it('builds pair / studio / cockpit presets with exactly one primary tab each', () => {
    const expectations = { pair: 2, studio: 3, cockpit: 4 } as const;
    for (const [preset, count] of Object.entries(expectations) as Array<[keyof typeof expectations, number]>) {
      const state = makePresetSplitState(preset);
      const list = leaves(state);
      expect(list).toHaveLength(count);
      expect(isDefaultSinglePane(state)).toBe(false);
      const tabs = list.flatMap((leaf) => leaf.tabs);
      expect(tabs.filter((tab) => tab.kind === 'primary')).toHaveLength(1);
      expect(tabs.filter((tab) => tab.kind === 'browser')).toHaveLength(1);
      expect(new Set(tabs.map((tab) => tab.id)).size).toBe(tabs.length);
      expect(new Set(list.map((leaf) => leaf.id)).size).toBe(list.length);
      expect(state.preset).toBe(preset);
      expect(list.some((leaf) => leaf.id === state.focusedPaneId)).toBe(true);
    }
  });

  it('re-applying a preset resets ratios, zoom and focus', () => {
    let state = makePresetSplitState('cockpit');
    state = zoomPane(state, state.focusedPaneId);
    const branch = branchesOf(state.root)[0]!;
    state = setBranchRatio(state, branch.id, 0.8);
    state = applyPreset(state, 'pair');
    expect(leaves(state)).toHaveLength(2);
    expect(state.zoomedPaneId).toBeNull();
    expect((state.root as SplitBranch).ratio).toBe(0.52);
  });
});

describe('splitLayout mutations', () => {
  it('splits the focused pane right/down and focuses the new leaf', () => {
    const initial = makeDefaultSplitState();
    const rootLeaf = leaves(initial)[0]!;
    const right = splitPane(initial, rootLeaf.id, 'row');
    expect(right.root.type).toBe('branch');
    if (right.root.type === 'branch') {
      expect(right.root.direction).toBe('row');
      expect(right.root.ratio).toBe(0.5);
      expect(right.root.first).toBe(rootLeaf);
    }
    const newPane = leaves(right).find((leaf) => leaf.id !== rootLeaf.id)!;
    expect(newPane.tabs.map((tab) => tab.kind)).toEqual(['empty']);
    expect(right.focusedPaneId).toBe(newPane.id);
    expect(right.zoomedPaneId).toBeNull();

    const down = splitPane(right, rootLeaf.id, 'col', [makeSplitTab('browser')], true);
    const rootBranch = down.root as SplitBranch;
    expect(rootBranch.direction).toBe('row');
    const nestedBranch = rootBranch.first as SplitBranch;
    expect(nestedBranch.type).toBe('branch');
    expect(nestedBranch.direction).toBe('col');
    expect((nestedBranch.first as SplitLeaf).tabs.map((tab) => tab.kind)).toEqual(['browser']);
    expect(leaves(down)).toHaveLength(3);
  });

  it('closes a tab by activating its neighbor and collapses an empty pane', () => {
    let state = makeDefaultSplitState();
    const primaryLeaf = leaves(state)[0]!;
    const secondTab = makeSplitTab('browser');
    state = addTab(state, primaryLeaf.id, secondTab);
    expect(leaves(state)[0]!.tabs).toHaveLength(2);
    state = activateTab(state, primaryLeaf.id, secondTab.id);
    state = closeTab(state, primaryLeaf.id, secondTab.id);
    const leaf = leaves(state)[0]!;
    expect(leaf.tabs.map((tab) => tab.kind)).toEqual(['primary']);
    expect(leaf.activeTabId).toBe(leaf.tabs[0]!.id);

    const otherPane = leaves(splitPane(state, leaf.id, 'row'))[1]!;
    state = closePane(state, otherPane.id);
    expect(leaves(state)).toHaveLength(1);
    expect(state.focusedPaneId).toBe(leaf.id);
  });

  it('keeps a placeholder pane after closing the only tab', () => {
    let state = makeDefaultSplitState();
    const leaf = leaves(state)[0]!;
    state = closeTab(state, leaf.id, leaf.tabs[0]!.id);
    expect(leaves(state)).toHaveLength(1);
    expect(leaves(state)[0]!.tabs.map((tab) => tab.kind)).toEqual(['empty']);
    expect(state.focusedPaneId).toBe(leaves(state)[0]!.id);
  });

  it('moves tabs between panes, collapsing the source when its last tab leaves', () => {
    let state = makePresetSplitState('pair');
    const [first, second] = leaves(state);
    const browser = second!.tabs.find((tab) => tab.kind === 'browser')!;
    const review = second!.tabs.find((tab) => tab.kind === 'review')!;
    state = closeTab(state, second!.id, review.id);
    state = moveTab(state, second!.id, browser.id, first!.id);
    expect(leaves(state)).toHaveLength(1);
    expect(leaves(state)[0]!.tabs.map((tab) => tab.kind)).toEqual(['primary', 'browser']);
    expect(leaves(state)[0]!.activeTabId).toBe(browser.id);
    expect(findTab(state.root, browser.id)?.paneId).toBe(first!.id);
  });

  it('moves a tab into a newly split pane in the requested direction and order', () => {
    let state = makePresetSplitState('pair');
    const [first, second] = leaves(state);
    const review = second!.tabs.find((tab) => tab.kind === 'review')!;
    state = moveTabToNewPane(state, second!.id, review.id, first!.id, 'col', true);
    const list = leaves(state);
    expect(list).toHaveLength(3);
    const newLeaf = list.find((leaf) => leaf.tabs.some((tab) => tab.id === review.id))!;
    expect(newLeaf.tabs).toHaveLength(1);
    expect(state.focusedPaneId).toBe(newLeaf.id);
    expect(findTab(state.root, review.id)?.paneId).toBe(newLeaf.id);
  });

  it('splits a single-tab pane even when dropping its tab onto its own edge', () => {
    let state = makePresetSplitState('pair');
    const second = leaves(state)[1]!;
    const browser = second!.tabs.find((tab) => tab.kind === 'browser')!;
    // Leave only the browser tab in the second pane before dropping it on itself.
    state = closeTab(state, second!.id, second!.tabs.find((tab) => tab.kind === 'review')!.id);
    const target = leaves(state).find((leaf) => leaf.id === second!.id)!;
    state = moveTabToNewPane(state, target.id, browser.id, target.id, 'row', false);
    const list = leaves(state);
    expect(list).toHaveLength(3);
    expect(list.some((leaf) => leaf.tabs.length === 1 && leaf.tabs[0]?.id === browser.id)).toBe(true);
    expect(list.some((leaf) => leaf.id === target.id && leaf.tabs[0]?.kind === 'empty')).toBe(true);
  });

  it('clamps ratios, equalizes all branches and updates tab payloads', () => {
    let state = makePresetSplitState('cockpit');
    const branches = branchesOf(state.root);
    expect(branches).toHaveLength(3);
    state = setBranchRatio(state, branches[0]!.id, 0.99);
    expect((state.root as SplitBranch).ratio).toBe(0.84);
    state = setBranchRatio(state, branches[0]!.id, 0.01);
    expect((state.root as SplitBranch).ratio).toBe(0.16);
    state = setBranchRatio(state, branches[0]!.id, 0.7);
    state = equalizeSplit(state);
    expect(branchesOf(state.root).every((item) => item.ratio === 0.5)).toBe(true);

    const browser = findFirstTabOfKind(state.root, 'browser')!;
    state = updateTab(state, browser.tab.id, { title: 'Starlight preview', url: 'http://localhost:5189' });
    expect(findTab(state.root, browser.tab.id)?.tab).toMatchObject({
      title: 'Starlight preview',
      url: 'http://localhost:5189',
    });
  });

  it('focuses panes, toggles zoom without destroying the tree, and restores focus', () => {
    let state = makePresetSplitState('studio');
    const list = leaves(state);
    const target = list[2]!;
    state = focusPane(state, target.id);
    expect(state.focusedPaneId).toBe(target.id);
    state = toggleZoomPane(state, target.id);
    expect(state.zoomedPaneId).toBe(target.id);
    expect(leaves(state)).toHaveLength(3);
    expect(countSplitTabs(state.root)).toBeGreaterThanOrEqual(6);
    state = zoomPane(state, null);
    expect(state.zoomedPaneId).toBeNull();
    expect(findLeaf(state.root, target.id)).not.toBeNull();
  });
});

describe('splitLayout sanitize & persistence', () => {
  it('repairs malformed persisted trees, clamps ratios and keeps one primary tab', () => {
    const state = sanitizeSplitState({
      root: {
        id: 'b', type: 'branch', direction: 'weird', ratio: 4,
        first: {
          id: 'p1', type: 'leaf', activeTabId: 'missing',
          tabs: [
            { id: 't1', kind: 'primary', title: '主会话' },
            { id: 't2', kind: 'file', file: { path: '' } },
          ],
        },
        second: {
          id: 'p2', type: 'leaf',
          tabs: [{ id: 't3', kind: 'primary' }, { id: 't4', kind: 'browser', url: 'https://example.com' }],
        },
      },
      focusedPaneId: 'missing',
      zoomedPaneId: 'missing',
      preset: 'nope',
    });
    expect(state.root.type).toBe('branch');
    if (state.root.type === 'branch') {
      expect(state.root.direction).toBe('row');
      expect(state.root.ratio).toBe(0.84);
    }
    const list = leaves(state);
    expect(list).toHaveLength(2);
    expect(list[0]!.activeTabId).toBe('t1');
    expect(list[0]!.tabs.map((tab) => tab.kind)).toEqual(['primary', 'empty']);
    expect(list[1]!.tabs.map((tab) => tab.kind)).toEqual(['browser']);
    expect(state.focusedPaneId).toBe('p1');
    expect(state.zoomedPaneId).toBeNull();
    expect(state.preset).toBeNull();
  });

  it('falls back to the default layout for corrupted storage', () => {
    window.localStorage.setItem(splitStorageKey('w'), '{not-json');
    expect(isDefaultSinglePane(loadSplitState('w'))).toBe(true);
    expect(isDefaultSinglePane(sanitizeSplitState('nope'))).toBe(true);
    expect(isDefaultSinglePane(sanitizeSplitState({ root: null }))).toBe(true);
  });

  it('round-trips layouts per workspace key', () => {
    const studio = makePresetSplitState('studio');
    saveSplitState('workspace-a', studio);
    saveSplitState('workspace-b', makePresetSplitState('pair'));
    const loadedA = loadSplitState('workspace-a');
    const loadedB = loadSplitState('workspace-b');
    expect(leaves(loadedA)).toHaveLength(3);
    expect(loadedA.preset).toBe('studio');
    expect(leaves(loadedB)).toHaveLength(2);
    expect(loadedB.preset).toBe('pair');
    expect(loadedA.focusedPaneId).toBe(studio.focusedPaneId);
  });

  it('sanitizes session tabs by requiring sessionId while keeping multiple distinct sessions', () => {
    const state = sanitizeSplitState({
      root: {
        id: 'b', type: 'branch', direction: 'row', ratio: 0.5,
        first: {
          id: 'p1', type: 'leaf',
          tabs: [
            { id: 't1', kind: 'session', sessionId: ' sA ', workspaceId: ' ws1 ', title: ' 会话A ' },
            { id: 't2', kind: 'session' },
          ],
        },
        second: {
          id: 'p2', type: 'leaf',
          tabs: [
            { id: 't3', kind: 'primary' },
            { id: 't4', kind: 'primary' },
            { id: 't5', kind: 'session', sessionId: 'sB' },
          ],
        },
      },
      focusedPaneId: 'p2',
    });
    const list = leaves(state);
    expect(list).toHaveLength(2);
    expect(list[0]!.tabs).toHaveLength(2);
    expect(list[0]!.tabs[0]).toMatchObject({ id: 't1', kind: 'session', sessionId: 'sA', workspaceId: 'ws1', title: '会话A' });
    expect(list[0]!.tabs[1]).toMatchObject({ id: 't2', kind: 'empty' });
    expect(list[1]!.tabs.map((tab) => tab.kind)).toEqual(['primary', 'session']);
    expect(list[1]!.tabs[1]).toMatchObject({ id: 't5', kind: 'session', sessionId: 'sB' });

    saveSplitState('session-ws', state);
    const restored = loadSplitState('session-ws');
    expect(collectLeaves(restored.root)[0]!.tabs[0]).toMatchObject({ kind: 'session', sessionId: 'sA', workspaceId: 'ws1' });
    const updated = updateTab(restored, 't5', { sessionId: 'sC', workspaceId: 'ws2' });
    expect(updated).toBeDefined();
    expect(findTab(updated.root, 't5')?.tab).toMatchObject({ sessionId: 'sC', workspaceId: 'ws2' });
  });
});

describe('splitLayout geometric modes (2x1, 1x2, 3x1, 1+2, 2+1, 1/2, 2/1, 2x2)', () => {
  it('builds every geometric layout mode with exact structure and ratios', () => {
    const expectedSlots: Record<SplitLayoutMode, number> = {
      focus: 1,
      'grid-2x1': 2,
      'grid-1x2': 2,
      'grid-3x1': 3,
      'layout-1-2': 3,
      'layout-2-1': 3,
      'layout-1-over-2': 3,
      'layout-2-over-1': 3,
      'grid-2x2': 4,
    };
    expect(SPLIT_LAYOUT_MODES.map((m) => m.id)).toEqual(Object.keys(expectedSlots));

    for (const [mode, count] of Object.entries(expectedSlots) as Array<[SplitLayoutMode, number]>) {
      const state = makePresetSplitState(mode);
      expect(leaves(state)).toHaveLength(count);
      expect(state.preset).toBe(mode);
      saveSplitState(`mode-${mode}`, state);
      const restored = loadSplitState(`mode-${mode}`);
      expect(restored.preset).toBe(mode);
      expect(leaves(restored)).toHaveLength(count);
    }

    // Verify 3x1 exact equal thirds and weighted equalize.
    const threeCols = makePresetSplitState('grid-3x1');
    const root3 = threeCols.root as SplitBranch;
    expect(root3.direction).toBe('row');
    expect(root3.ratio).toBeCloseTo(1 / 3, 5);
    expect((root3.second as SplitBranch).direction).toBe('row');
    expect((root3.second as SplitBranch).ratio).toBeCloseTo(0.5, 5);
    const skewed = setBranchRatio(threeCols, root3.id, 0.7);
    const equalized = equalizeSplit(skewed);
    expect((equalized.root as SplitBranch).ratio).toBeCloseTo(1 / 3, 5);
    expect(((equalized.root as SplitBranch).second as SplitBranch).ratio).toBeCloseTo(0.5, 5);

    // Verify 1+2 (left 1, right 2 stacked) vs 2+1 (left 2 stacked, right 1).
    const onePlusTwo = makePresetSplitState('layout-1-2').root as SplitBranch;
    expect(onePlusTwo.direction).toBe('row');
    expect(onePlusTwo.first.type).toBe('leaf');
    expect(onePlusTwo.second.type).toBe('branch');
    expect((onePlusTwo.second as SplitBranch).direction).toBe('col');

    const twoPlusOne = makePresetSplitState('layout-2-1').root as SplitBranch;
    expect(twoPlusOne.direction).toBe('row');
    expect(twoPlusOne.first.type).toBe('branch');
    expect((twoPlusOne.first as SplitBranch).direction).toBe('col');
    expect(twoPlusOne.second.type).toBe('leaf');

    // Verify 2x2 four-grid reading order.
    const grid2x2 = makePresetSplitState('grid-2x2').root as SplitBranch;
    expect(grid2x2.direction).toBe('col');
    expect((grid2x2.first as SplitBranch).direction).toBe('row');
    expect((grid2x2.second as SplitBranch).direction).toBe('row');
  });

  it('arrangeSplitLayout preserves existing pane IDs when expanding and merges overflow without loss when shrinking', () => {
    let state = makeDefaultSplitState();
    const primaryLeafId = leaves(state)[0]!.id;
    state = splitPane(state, primaryLeafId, 'row', [makeSplitTab('session', { sessionId: 'sA', title: 'A' })]);
    const sessionALeafId = leaves(state)[1]!.id;

    // Expand 2 panes -> 3x1: keeps both existing leaf IDs and adds one empty launcher pane.
    state = arrangeSplitLayout(state, 'grid-3x1');
    expect(state.preset).toBe('grid-3x1');
    const three = leaves(state);
    expect(three).toHaveLength(3);
    expect(three[0]!.id).toBe(primaryLeafId);
    expect(three[1]!.id).toBe(sessionALeafId);
    expect(three[2]!.tabs[0]?.kind).toBe('empty');

    // Expand to 2x2 with a 3rd session added first -> 4 panes, 1 empty.
    state = addTab(state, three[2]!.id, makeSplitTab('session', { sessionId: 'sB', title: 'B' }));
    state = arrangeSplitLayout(state, 'grid-2x2');
    expect(leaves(state)).toHaveLength(4);
    expect(leaves(state)[0]!.id).toBe(primaryLeafId);
    expect(leaves(state)[1]!.id).toBe(sessionALeafId);
    expect(leaves(state)[2]!.tabs[0]?.sessionId).toBe('sB');
    expect(leaves(state)[3]!.tabs[0]?.kind).toBe('empty');

    // Shrink 4 panes (3 non-empty) -> 2x1: merges sB into slot 1 alongside sA, nothing lost.
    state = arrangeSplitLayout(state, 'grid-2x1');
    const two = leaves(state);
    expect(two).toHaveLength(2);
    expect(two[0]!.id).toBe(primaryLeafId);
    expect(two[1]!.tabs.map((tab) => tab.sessionId)).toEqual(['sA', 'sB']);

    // Returning from primary + empty panes to focus cleanly restores single untouched pane.
    const emptyExpanded = arrangeSplitLayout(makeDefaultSplitState(), 'grid-2x2');
    expect(leaves(emptyExpanded)).toHaveLength(4);
    const backToFocus = arrangeSplitLayout(emptyExpanded, 'focus');
    expect(isDefaultSinglePane(backToFocus)).toBe(true);
  });

  it('dropTabIntoLayoutSlot places dragged session into the chosen slot and preserves other panes', () => {
    const initial = makeDefaultSplitState();
    const primaryLeafId = leaves(initial)[0]!.id;

    // Drop session A into 1+2 slot 1 (top-right).
    let state = dropTabIntoLayoutSlot(initial, 'layout-1-2', 1, {
      type: 'new-tab',
      tab: makeSplitTab('session', { sessionId: 'sA', title: 'A' }),
    });
    expect(state.preset).toBe('layout-1-2');
    let list = leaves(state);
    expect(list).toHaveLength(3);
    expect(list[0]!.id).toBe(primaryLeafId);
    expect(list[1]!.tabs[0]?.sessionId).toBe('sA');
    expect(list[2]!.tabs[0]?.kind).toBe('empty');
    expect(state.focusedPaneId).toBe(list[1]!.id);

    // Drop session B into 2+1 slot 2 (right big): preserves primary & sA on the left two slots.
    state = dropTabIntoLayoutSlot(state, 'layout-2-1', 2, {
      type: 'new-tab',
      tab: makeSplitTab('session', { sessionId: 'sB', title: 'B' }),
    });
    list = leaves(state);
    expect(list).toHaveLength(3);
    expect(list[0]!.id).toBe(primaryLeafId);
    expect(list[1]!.tabs[0]?.sessionId).toBe('sA');
    expect(list[2]!.tabs[0]?.sessionId).toBe('sB');
    expect(state.focusedPaneId).toBe(list[2]!.id);

    // Relocate existing sA tab into 2x2 slot 3 (bottom-right) without duplicating.
    const tabAId = list[1]!.tabs[0]!.id;
    state = dropTabIntoLayoutSlot(state, 'grid-2x2', 3, {
      type: 'existing-tab',
      sourcePaneId: list[1]!.id,
      tabId: tabAId,
    });
    list = leaves(state);
    expect(list).toHaveLength(4);
    expect(list[0]!.id).toBe(primaryLeafId);
    expect(list[1]!.tabs[0]?.sessionId).toBe('sB');
    expect(list[2]!.tabs[0]?.kind).toBe('empty');
    expect(list[3]!.tabs[0]?.id).toBe(tabAId);
    expect(list.flatMap((l) => l.tabs).filter((tab) => tab.sessionId === 'sA')).toHaveLength(1);
  });
});
