/**
 * Split Anything — recursive BSP workspace layout tree.
 *
 * Pure immutable data + operations. No React / Tauri / store imports so it can
 * be unit-tested in isolation and persisted per workspace.
 */

export type SplitDirection = 'row' | 'col';
export type SplitZone = 'left' | 'right' | 'top' | 'bottom' | 'center';
export type SplitLayoutMode =
  | 'focus'
  | 'grid-2x1'
  | 'grid-1x2'
  | 'grid-3x1'
  | 'layout-1-2'
  | 'layout-2-1'
  | 'layout-1-over-2'
  | 'layout-2-over-1'
  | 'grid-2x2';
export type SplitPreset = SplitLayoutMode | 'pair' | 'studio' | 'cockpit';

export interface SplitLayoutSlotRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface SplitLayoutModeSpec {
  id: SplitLayoutMode;
  code: string;
  slotCount: number;
  slots: SplitLayoutSlotRect[];
  /** Whether to show in the drag-to-snap floating bar (multi-pane layouts). */
  snapDock: boolean;
}

export type SplitSurfaceKind =
  | 'primary'
  | 'session'
  | 'browser'
  | 'review'
  | 'swarm'
  | 'scratch'
  | 'job-log'
  | 'file'
  | 'empty';

export interface SplitFileRef {
  path: string;
  basename: string;
  cwd?: string;
}

export interface SplitTab {
  id: string;
  kind: SplitSurfaceKind;
  title?: string;
  url?: string;
  file?: SplitFileRef;
  sessionId?: string;
  workspaceId?: string;
}

export interface SplitLeaf {
  id: string;
  type: 'leaf';
  tabs: SplitTab[];
  activeTabId: string | null;
}

export interface SplitBranch {
  id: string;
  type: 'branch';
  direction: SplitDirection;
  /** Ratio allocated to `first`, clamped to [MIN_RATIO, MAX_RATIO]. */
  ratio: number;
  first: SplitNode;
  second: SplitNode;
}

export type SplitNode = SplitBranch | SplitLeaf;

export interface SplitState {
  root: SplitNode;
  focusedPaneId: string;
  zoomedPaneId: string | null;
  preset: SplitPreset | null;
}

export const SPLIT_RATIO_MIN = 0.16;
export const SPLIT_RATIO_MAX = 0.84;
export const SPLIT_STORAGE_PREFIX = 'ultragamestudio.splitLayout.v1:';
export const SPLIT_LAYOUT_MODES: readonly SplitLayoutModeSpec[] = [
  {
    id: 'focus',
    code: '1×1',
    slotCount: 1,
    slots: [{ x: 0, y: 0, w: 100, h: 100 }],
    snapDock: false,
  },
  {
    id: 'grid-2x1',
    code: '2×1',
    slotCount: 2,
    slots: [
      { x: 0, y: 0, w: 50, h: 100 },
      { x: 50, y: 0, w: 50, h: 100 },
    ],
    snapDock: true,
  },
  {
    id: 'grid-1x2',
    code: '1×2',
    slotCount: 2,
    slots: [
      { x: 0, y: 0, w: 100, h: 50 },
      { x: 0, y: 50, w: 100, h: 50 },
    ],
    snapDock: true,
  },
  {
    id: 'grid-3x1',
    code: '3×1',
    slotCount: 3,
    slots: [
      { x: 0, y: 0, w: 33.333, h: 100 },
      { x: 33.333, y: 0, w: 33.334, h: 100 },
      { x: 66.667, y: 0, w: 33.333, h: 100 },
    ],
    snapDock: true,
  },
  {
    id: 'layout-1-2',
    code: '1+2',
    slotCount: 3,
    slots: [
      { x: 0, y: 0, w: 50, h: 100 },
      { x: 50, y: 0, w: 50, h: 50 },
      { x: 50, y: 50, w: 50, h: 50 },
    ],
    snapDock: true,
  },
  {
    id: 'layout-2-1',
    code: '2+1',
    slotCount: 3,
    slots: [
      { x: 0, y: 0, w: 50, h: 50 },
      { x: 0, y: 50, w: 50, h: 50 },
      { x: 50, y: 0, w: 50, h: 100 },
    ],
    snapDock: true,
  },
  {
    id: 'layout-1-over-2',
    code: '1/2',
    slotCount: 3,
    slots: [
      { x: 0, y: 0, w: 100, h: 50 },
      { x: 0, y: 50, w: 50, h: 50 },
      { x: 50, y: 50, w: 50, h: 50 },
    ],
    snapDock: true,
  },
  {
    id: 'layout-2-over-1',
    code: '2/1',
    slotCount: 3,
    slots: [
      { x: 0, y: 0, w: 50, h: 50 },
      { x: 50, y: 0, w: 50, h: 50 },
      { x: 0, y: 50, w: 100, h: 50 },
    ],
    snapDock: true,
  },
  {
    id: 'grid-2x2',
    code: '2×2',
    slotCount: 4,
    slots: [
      { x: 0, y: 0, w: 50, h: 50 },
      { x: 50, y: 0, w: 50, h: 50 },
      { x: 0, y: 50, w: 50, h: 50 },
      { x: 50, y: 50, w: 50, h: 50 },
    ],
    snapDock: true,
  },
] as const;

export const SPLIT_PRESETS: SplitPreset[] = [
  ...SPLIT_LAYOUT_MODES.map((item) => item.id),
  'pair',
  'studio',
  'cockpit',
];

export function getSplitLayoutModeSpec(mode: SplitLayoutMode): SplitLayoutModeSpec {
  return SPLIT_LAYOUT_MODES.find((item) => item.id === mode) ?? SPLIT_LAYOUT_MODES[0]!;
}
const SURFACE_KINDS: SplitSurfaceKind[] = [
  'primary', 'session', 'browser', 'review', 'swarm', 'scratch', 'job-log', 'file', 'empty',
];

let splitSequence = 0;

export function splitId(prefix = 'split'): string {
  splitSequence += 1;
  return `${prefix}-${Date.now().toString(36)}-${splitSequence.toString(36)}`;
}

export function clampSplitRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) return 0.5;
  return Math.max(SPLIT_RATIO_MIN, Math.min(SPLIT_RATIO_MAX, ratio));
}

export function makeSplitTab(kind: SplitSurfaceKind, patch: Partial<SplitTab> = {}): SplitTab {
  return { id: splitId('tab'), kind, ...patch };
}

export function makeSplitLeaf(tabs: SplitTab[], activeTabId?: string | null, id = splitId('pane')): SplitLeaf {
  const nextTabs = tabs.length > 0 ? tabs : [makeSplitTab('empty')];
  return {
    id,
    type: 'leaf',
    tabs: nextTabs,
    activeTabId: activeTabId && nextTabs.some((tab) => tab.id === activeTabId)
      ? activeTabId
      : nextTabs[0]!.id,
  };
}

function makeBranch(
  direction: SplitDirection,
  ratio: number,
  first: SplitNode,
  second: SplitNode,
  id = splitId('branch'),
): SplitBranch {
  return { id, type: 'branch', direction, ratio: clampSplitRatio(ratio), first, second };
}

export function makeDefaultSplitState(): SplitState {
  const leaf = makeSplitLeaf([makeSplitTab('primary')]);
  return { root: leaf, focusedPaneId: leaf.id, zoomedPaneId: null, preset: 'focus' };
}

function buildModeTree(mode: SplitLayoutMode, slots: SplitLeaf[]): SplitNode {
  const at = (index: number): SplitLeaf => slots[index] ?? makeSplitLeaf([makeSplitTab('empty')]);
  switch (mode) {
    case 'grid-2x1':
      return makeBranch('row', 0.5, at(0), at(1));
    case 'grid-1x2':
      return makeBranch('col', 0.5, at(0), at(1));
    case 'grid-3x1':
      return makeBranch('row', 1 / 3, at(0), makeBranch('row', 0.5, at(1), at(2)));
    case 'layout-1-2':
      return makeBranch('row', 0.5, at(0), makeBranch('col', 0.5, at(1), at(2)));
    case 'layout-2-1':
      return makeBranch('row', 0.5, makeBranch('col', 0.5, at(0), at(1)), at(2));
    case 'layout-1-over-2':
      return makeBranch('col', 0.5, at(0), makeBranch('row', 0.5, at(1), at(2)));
    case 'layout-2-over-1':
      return makeBranch('col', 0.5, makeBranch('row', 0.5, at(0), at(1)), at(2));
    case 'grid-2x2':
      return makeBranch(
        'col',
        0.5,
        makeBranch('row', 0.5, at(0), at(1)),
        makeBranch('row', 0.5, at(2), at(3)),
      );
    case 'focus':
    default:
      return at(0);
  }
}

export function makePresetSplitState(preset: SplitPreset): SplitState {
  const leaf = (kinds: SplitSurfaceKind[]): SplitLeaf => {
    const tabs = kinds.map((kind) => makeSplitTab(kind));
    return makeSplitLeaf(tabs);
  };

  if (preset === 'pair') {
    const first = leaf(['primary']);
    const second = leaf(['browser', 'review']);
    const root = makeBranch('row', 0.52, first, second);
    return { root, focusedPaneId: first.id, zoomedPaneId: null, preset };
  }

  if (preset === 'studio') {
    const first = leaf(['primary', 'review']);
    const topRight = leaf(['browser', 'swarm']);
    const bottomRight = leaf(['job-log', 'scratch']);
    const root = makeBranch('row', 0.48, first, makeBranch('col', 0.54, topRight, bottomRight));
    return { root, focusedPaneId: first.id, zoomedPaneId: null, preset };
  }

  if (preset === 'cockpit') {
    const firstTop = leaf(['primary']);
    const firstBottom = leaf(['scratch']);
    const secondTop = leaf(['browser', 'review']);
    const secondBottom = leaf(['job-log', 'swarm']);
    const root = makeBranch(
      'row',
      0.5,
      makeBranch('col', 0.55, firstTop, firstBottom),
      makeBranch('col', 0.58, secondTop, secondBottom),
    );
    return { root, focusedPaneId: firstTop.id, zoomedPaneId: null, preset };
  }

  if (preset === 'focus') {
    const first = leaf(['primary']);
    return { root: first, focusedPaneId: first.id, zoomedPaneId: null, preset: 'focus' };
  }

  const spec = getSplitLayoutModeSpec(preset);
  const slotLeaves: SplitLeaf[] = Array.from({ length: spec.slotCount }, (_, index) =>
    index === 0 ? leaf(['primary']) : leaf(['empty']),
  );
  const root = buildModeTree(preset, slotLeaves);
  return { root, focusedPaneId: slotLeaves[0]!.id, zoomedPaneId: null, preset };
}

export function isDefaultSinglePane(state: SplitState): boolean {
  return (
    state.root.type === 'leaf' &&
    state.root.tabs.length === 1 &&
    state.root.tabs[0]?.kind === 'primary'
  );
}

export function collectLeaves(node: SplitNode, out: SplitLeaf[] = []): SplitLeaf[] {
  if (node.type === 'leaf') {
    out.push(node);
    return out;
  }
  collectLeaves(node.first, out);
  collectLeaves(node.second, out);
  return out;
}

export function findLeaf(node: SplitNode, paneId: string): SplitLeaf | null {
  if (node.type === 'leaf') return node.id === paneId ? node : null;
  return findLeaf(node.first, paneId) ?? findLeaf(node.second, paneId);
}

export function containsPane(node: SplitNode, paneId: string): boolean {
  if (node.type === 'leaf') return node.id === paneId;
  return containsPane(node.first, paneId) || containsPane(node.second, paneId);
}

export function findTab(
  node: SplitNode,
  tabId: string,
): { paneId: string; tab: SplitTab; index: number } | null {
  if (node.type === 'leaf') {
    const index = node.tabs.findIndex((tab) => tab.id === tabId);
    return index >= 0 ? { paneId: node.id, tab: node.tabs[index]!, index } : null;
  }
  return findTab(node.first, tabId) ?? findTab(node.second, tabId);
}

export function findFirstTabOfKind(
  node: SplitNode,
  kind: SplitSurfaceKind,
): { paneId: string; tab: SplitTab } | null {
  if (node.type === 'leaf') {
    const tab = node.tabs.find((item) => item.kind === kind);
    return tab ? { paneId: node.id, tab } : null;
  }
  return findFirstTabOfKind(node.first, kind) ?? findFirstTabOfKind(node.second, kind);
}

export function collectBrowserTabIds(node: SplitNode, out: string[] = []): string[] {
  if (node.type === 'leaf') {
    for (const tab of node.tabs) {
      if (tab.kind === 'browser') out.push(tab.id);
    }
    return out;
  }
  collectBrowserTabIds(node.first, out);
  collectBrowserTabIds(node.second, out);
  return out;
}

export function countSplitTabs(node: SplitNode): number {
  if (node.type === 'leaf') return node.tabs.length;
  return countSplitTabs(node.first) + countSplitTabs(node.second);
}

function updateLeaf(root: SplitNode, paneId: string, updater: (leaf: SplitLeaf) => SplitLeaf): SplitNode {
  if (root.type === 'leaf') return root.id === paneId ? updater(root) : root;
  const first = updateLeaf(root.first, paneId, updater);
  const second = updateLeaf(root.second, paneId, updater);
  return first === root.first && second === root.second ? root : { ...root, first, second };
}

function removePaneFromRoot(root: SplitNode, paneId: string): SplitNode | null {
  if (root.type === 'leaf') return root.id === paneId ? null : root;
  if (containsPane(root.first, paneId)) {
    const nextFirst = removePaneFromRoot(root.first, paneId);
    return nextFirst === null ? root.second : { ...root, first: nextFirst };
  }
  if (containsPane(root.second, paneId)) {
    const nextSecond = removePaneFromRoot(root.second, paneId);
    return nextSecond === null ? root.first : { ...root, second: nextSecond };
  }
  return root;
}

function normalizeFocus(state: SplitState): SplitState {
  const leaves = collectLeaves(state.root);
  if (leaves.length === 0) {
    const leaf = makeSplitLeaf([makeSplitTab('empty')]);
    return { root: leaf, focusedPaneId: leaf.id, zoomedPaneId: null, preset: state.preset };
  }
  const focusedPaneId = leaves.some((leaf) => leaf.id === state.focusedPaneId)
    ? state.focusedPaneId
    : leaves[0]!.id;
  const zoomedPaneId = state.zoomedPaneId && leaves.some((leaf) => leaf.id === state.zoomedPaneId)
    ? state.zoomedPaneId
    : null;
  return { ...state, focusedPaneId, zoomedPaneId };
}

export function focusPane(state: SplitState, paneId: string): SplitState {
  if (!findLeaf(state.root, paneId) || state.focusedPaneId === paneId) return state;
  return { ...state, focusedPaneId: paneId };
}

export function zoomPane(state: SplitState, paneId: string | null): SplitState {
  if (paneId !== null && !findLeaf(state.root, paneId)) return state;
  if (state.zoomedPaneId === paneId) return state;
  return { ...state, zoomedPaneId: paneId, focusedPaneId: paneId ?? state.focusedPaneId };
}

export function toggleZoomPane(state: SplitState, paneId: string = state.focusedPaneId): SplitState {
  return zoomPane(state, state.zoomedPaneId === paneId ? null : paneId);
}

export function setBranchRatio(state: SplitState, branchId: string, ratio: number): SplitState {
  const nextRatio = clampSplitRatio(ratio);
  const patch = (node: SplitNode): SplitNode => {
    if (node.type === 'leaf') return node;
    if (node.id === branchId) {
      return node.ratio === nextRatio ? node : { ...node, ratio: nextRatio };
    }
    const first = patch(node.first);
    const second = patch(node.second);
    return first === node.first && second === node.second ? node : { ...node, first, second };
  };
  const root = patch(state.root);
  return root === state.root ? state : { ...state, root, preset: null };
}

function axisWeight(node: SplitNode, direction: SplitDirection): number {
  if (node.type === 'leaf' || node.direction !== direction) return 1;
  return axisWeight(node.first, direction) + axisWeight(node.second, direction);
}

export function equalizeSplit(state: SplitState): SplitState {
  const patch = (node: SplitNode): SplitNode => {
    if (node.type === 'leaf') return node;
    const first = patch(node.first);
    const second = patch(node.second);
    const leftWeight = axisWeight(first, node.direction);
    const rightWeight = axisWeight(second, node.direction);
    const ratio = clampSplitRatio(leftWeight / (leftWeight + rightWeight));
    return { ...node, ratio, first, second };
  };
  return { ...state, root: patch(state.root), preset: null };
}

export function splitPane(
  state: SplitState,
  paneId: string,
  direction: SplitDirection,
  newTabs: SplitTab[] = [makeSplitTab('empty')],
  placeBefore = false,
): SplitState {
  const target = findLeaf(state.root, paneId);
  if (!target) return state;
  const freshLeaf = makeSplitLeaf(newTabs);
  const replace = (node: SplitNode): SplitNode => {
    if (node.type === 'leaf') {
      if (node.id !== paneId) return node;
      return placeBefore
        ? makeBranch(direction, 0.5, freshLeaf, node)
        : makeBranch(direction, 0.5, node, freshLeaf);
    }
    const first = replace(node.first);
    const second = replace(node.second);
    return first === node.first && second === node.second ? node : { ...node, first, second };
  };
  return normalizeFocus({
    ...state,
    root: replace(state.root),
    focusedPaneId: freshLeaf.id,
    zoomedPaneId: null,
    preset: null,
  });
}

export function closePane(state: SplitState, paneId: string): SplitState {
  const leaves = collectLeaves(state.root);
  if (leaves.length <= 1) {
    if (!leaves.some((leaf) => leaf.id === paneId)) return state;
    const fresh = makeSplitLeaf([makeSplitTab('empty')]);
    return { root: fresh, focusedPaneId: fresh.id, zoomedPaneId: null, preset: null };
  }
  const root = removePaneFromRoot(state.root, paneId);
  if (!root) return makeDefaultSplitState();
  return normalizeFocus({ ...state, root, zoomedPaneId: state.zoomedPaneId === paneId ? null : state.zoomedPaneId, preset: null });
}

export function closeTab(state: SplitState, paneId: string, tabId: string): SplitState {
  const leaf = findLeaf(state.root, paneId);
  if (!leaf) return state;
  const index = leaf.tabs.findIndex((tab) => tab.id === tabId);
  if (index < 0) return state;
  if (leaf.tabs.length <= 1) return closePane(state, paneId);
  const tabs = leaf.tabs.filter((tab) => tab.id !== tabId);
  const nextActive = leaf.activeTabId === tabId
    ? tabs[Math.min(index, tabs.length - 1)]!.id
    : leaf.activeTabId;
  const root = updateLeaf(state.root, paneId, (current) => ({ ...current, tabs, activeTabId: nextActive }));
  return normalizeFocus({ ...state, root, preset: null });
}

export function activateTab(state: SplitState, paneId: string, tabId: string): SplitState {
  const leaf = findLeaf(state.root, paneId);
  if (!leaf || !leaf.tabs.some((tab) => tab.id === tabId)) return state;
  const tabChanged = leaf.activeTabId !== tabId;
  const root = tabChanged
    ? updateLeaf(state.root, paneId, (current) => ({ ...current, activeTabId: tabId }))
    : state.root;
  const focused = state.focusedPaneId === paneId ? state : { ...state, focusedPaneId: paneId };
  return tabChanged || focused !== state ? { ...focused, root, zoomedPaneId: null } : state;
}

export function addTab(
  state: SplitState,
  paneId: string,
  tab: SplitTab,
  options: { activate?: boolean; replaceEmpty?: boolean } = {},
): SplitState {
  const leaf = findLeaf(state.root, paneId);
  if (!leaf) return state;
  const activate = options.activate !== false;
  const replaceEmpty = options.replaceEmpty !== false &&
    leaf.tabs.length === 1 && leaf.tabs[0]?.kind === 'empty';
  const tabs = replaceEmpty ? [tab] : [...leaf.tabs, tab];
  const activeTabId = activate ? tab.id : leaf.activeTabId;
  const root = updateLeaf(state.root, paneId, (current) => ({ ...current, tabs, activeTabId }));
  return { ...state, root, focusedPaneId: paneId, zoomedPaneId: null, preset: null };
}

export function updateTab(
  state: SplitState,
  tabId: string,
  patch: Partial<Omit<SplitTab, 'id'>>,
): SplitState {
  let changed = false;
  const patchNode = (node: SplitNode): SplitNode => {
    if (node.type === 'leaf') {
      let leafChanged = false;
      const tabs = node.tabs.map((tab) => {
        if (tab.id !== tabId) return tab;
        const next = { ...tab, ...patch };
        if (
          next.kind === tab.kind &&
          next.title === tab.title &&
          next.url === tab.url &&
          next.sessionId === tab.sessionId &&
          next.workspaceId === tab.workspaceId &&
          next.file?.path === tab.file?.path &&
          next.file?.basename === tab.file?.basename &&
          next.file?.cwd === tab.file?.cwd
        ) {
          return tab;
        }
        leafChanged = true;
        return next;
      });
      if (!leafChanged) return node;
      changed = true;
      return { ...node, tabs };
    }
    const first = patchNode(node.first);
    const second = patchNode(node.second);
    return first === node.first && second === node.second ? node : { ...node, first, second };
  };
  const root = patchNode(state.root);
  return changed ? { ...state, root } : state;
}

export function moveTab(
  state: SplitState,
  sourcePaneId: string,
  tabId: string,
  targetPaneId: string,
): SplitState {
  if (sourcePaneId === targetPaneId) return state;
  const source = findLeaf(state.root, sourcePaneId);
  const target = findLeaf(state.root, targetPaneId);
  if (!source || !target) return state;
  const index = source.tabs.findIndex((tab) => tab.id === tabId);
  if (index < 0) return state;
  const tab = source.tabs[index]!;

  let root: SplitNode;
  if (source.tabs.length > 1) {
    const tabs = source.tabs.filter((item) => item.id !== tabId);
    const activeTabId = source.activeTabId === tabId
      ? tabs[Math.min(index, tabs.length - 1)]!.id
      : source.activeTabId;
    root = updateLeaf(state.root, sourcePaneId, (leaf) => ({ ...leaf, tabs, activeTabId }));
  } else {
    const withoutSource = removePaneFromRoot(state.root, sourcePaneId);
    root = withoutSource ?? makeSplitLeaf([makeSplitTab('empty')]);
  }

  if (!findLeaf(root, targetPaneId)) return state;
  root = updateLeaf(root, targetPaneId, (leaf) => {
    const replaceEmpty = leaf.tabs.length === 1 && leaf.tabs[0]?.kind === 'empty';
    const tabs = replaceEmpty ? [tab] : [...leaf.tabs, tab];
    return { ...leaf, tabs, activeTabId: tab.id };
  });
  return normalizeFocus({
    ...state,
    root,
    focusedPaneId: targetPaneId,
    zoomedPaneId: null,
    preset: null,
  });
}

export function moveTabToNewPane(
  state: SplitState,
  sourcePaneId: string,
  tabId: string,
  targetPaneId: string,
  direction: SplitDirection,
  placeBefore = false,
): SplitState {
  const source = findLeaf(state.root, sourcePaneId);
  if (!source) return state;
  const index = source.tabs.findIndex((tab) => tab.id === tabId);
  if (index < 0) return state;
  const tab = source.tabs[index]!;

  const leaves = collectLeaves(state.root);
  let root: SplitNode;
  if (source.tabs.length > 1) {
    const tabs = source.tabs.filter((item) => item.id !== tabId);
    const activeTabId = source.activeTabId === tabId
      ? tabs[Math.min(index, tabs.length - 1)]!.id
      : source.activeTabId;
    root = updateLeaf(state.root, sourcePaneId, (leaf) => ({ ...leaf, tabs, activeTabId }));
  } else if (leaves.length > 1 && sourcePaneId !== targetPaneId) {
    root = removePaneFromRoot(state.root, sourcePaneId) ?? state.root;
  } else {
    root = updateLeaf(state.root, sourcePaneId, (leaf) => ({
      ...leaf,
      tabs: [makeSplitTab('empty')],
      activeTabId: null,
    }));
    root = normalizeFocus({ ...state, root }).root;
  }

  const target = findLeaf(root, targetPaneId) ?? findLeaf(root, sourcePaneId);
  if (!target) return state;
  const effectiveTargetId = target.id;
  const freshLeaf = makeSplitLeaf([tab]);
  const replace = (node: SplitNode): SplitNode => {
    if (node.type === 'leaf') {
      if (node.id !== effectiveTargetId) return node;
      return placeBefore
        ? makeBranch(direction, 0.5, freshLeaf, node)
        : makeBranch(direction, 0.5, node, freshLeaf);
    }
    const first = replace(node.first);
    const second = replace(node.second);
    return first === node.first && second === node.second ? node : { ...node, first, second };
  };
  root = replace(root);
  return normalizeFocus({
    ...state,
    root,
    focusedPaneId: freshLeaf.id,
    zoomedPaneId: null,
    preset: null,
  });
}

function isPureEmptyLeaf(leaf: SplitLeaf): boolean {
  return leaf.tabs.length === 1 && leaf.tabs[0]?.kind === 'empty';
}

function mergeLeavesInto(base: SplitLeaf, extras: SplitLeaf[], preferredActiveTabId?: string | null): SplitLeaf {
  const tabs: SplitTab[] = [];
  const seen = new Set<string>();
  for (const leaf of [base, ...extras]) {
    for (const tab of leaf.tabs) {
      if (tab.kind === 'empty' && (tabs.length > 0 || extras.length > 0)) continue;
      if (seen.has(tab.id)) continue;
      seen.add(tab.id);
      tabs.push(tab);
    }
  }
  const finalTabs = tabs.length > 0 ? tabs : [makeSplitTab('empty')];
  const activeTabId = preferredActiveTabId && finalTabs.some((tab) => tab.id === preferredActiveTabId)
    ? preferredActiveTabId
    : base.activeTabId && finalTabs.some((tab) => tab.id === base.activeTabId)
      ? base.activeTabId
      : finalTabs[0]!.id;
  return { ...base, tabs: finalTabs, activeTabId };
}

/**
 * Rearrange the workspace into a geometric layout mode while preserving
 * existing open panes/sessions (no React remount for kept leaves) and filling
 * unused slots with empty launcher panes.
 */
export function arrangeSplitLayout(state: SplitState, mode: SplitLayoutMode): SplitState {
  const spec = getSplitLayoutModeSpec(mode);
  const allLeaves = collectLeaves(state.root);
  const nonEmpty = allLeaves.filter((leaf) => !isPureEmptyLeaf(leaf));
  const existing = nonEmpty.length > 0
    ? nonEmpty
    : [allLeaves[0] ?? makeSplitLeaf([makeSplitTab('primary')])];

  if (spec.slotCount === 1) {
    const focusedLeaf = findLeaf(state.root, state.focusedPaneId);
    const preferredActive = focusedLeaf && !isPureEmptyLeaf(focusedLeaf)
      ? focusedLeaf.activeTabId
      : existing[0]!.activeTabId;
    const merged = existing.length === 1
      ? existing[0]!
      : mergeLeavesInto(existing[0]!, existing.slice(1), preferredActive);
    return {
      root: merged,
      focusedPaneId: merged.id,
      zoomedPaneId: null,
      preset: 'focus',
    };
  }

  const slotLeaves: SplitLeaf[] = [];
  if (existing.length <= spec.slotCount) {
    for (let i = 0; i < spec.slotCount; i += 1) {
      slotLeaves.push(existing[i] ?? makeSplitLeaf([makeSplitTab('empty')]));
    }
  } else {
    for (let i = 0; i < spec.slotCount - 1; i += 1) {
      slotLeaves.push(existing[i]!);
    }
    slotLeaves.push(mergeLeavesInto(existing[spec.slotCount - 1]!, existing.slice(spec.slotCount)));
  }

  const root = buildModeTree(mode, slotLeaves);
  const focusedPaneId = slotLeaves.some((leaf) => leaf.id === state.focusedPaneId)
    ? state.focusedPaneId
    : slotLeaves[0]!.id;
  return { root, focusedPaneId, zoomedPaneId: null, preset: mode };
}

export type LayoutSlotIncoming =
  | { type: 'existing-tab'; sourcePaneId: string; tabId: string }
  | { type: 'new-tab'; tab: SplitTab };

/**
 * Rearrange the workspace into `mode` and place an incoming dragged session or
 * tab directly into `slotIndex`, preserving all other existing panes around it.
 */
export function dropTabIntoLayoutSlot(
  state: SplitState,
  mode: SplitLayoutMode,
  slotIndex: number,
  incoming: LayoutSlotIncoming,
): SplitState {
  const spec = getSplitLayoutModeSpec(mode);
  const targetSlot = Math.max(0, Math.min(spec.slotCount - 1, Math.floor(slotIndex)));

  let draggedTab: SplitTab;
  const remainingLeaves: SplitLeaf[] = [];

  if (incoming.type === 'existing-tab') {
    const source = findLeaf(state.root, incoming.sourcePaneId);
    const found = source?.tabs.find((tab) => tab.id === incoming.tabId);
    if (!source || !found) return state;
    draggedTab = found;
    for (const leaf of collectLeaves(state.root)) {
      if (leaf.id === incoming.sourcePaneId) {
        const nextTabs = leaf.tabs.filter((tab) => tab.id !== incoming.tabId);
        if (nextTabs.length === 0) continue;
        const nextActive = leaf.activeTabId === incoming.tabId
          ? nextTabs[0]!.id
          : leaf.activeTabId;
        const updated: SplitLeaf = { ...leaf, tabs: nextTabs, activeTabId: nextActive };
        if (!isPureEmptyLeaf(updated)) remainingLeaves.push(updated);
      } else if (!isPureEmptyLeaf(leaf)) {
        remainingLeaves.push(leaf);
      }
    }
  } else {
    draggedTab = incoming.tab;
    for (const leaf of collectLeaves(state.root)) {
      if (!isPureEmptyLeaf(leaf)) remainingLeaves.push(leaf);
    }
  }

  if (spec.slotCount === 1) {
    const base = remainingLeaves[0] ?? makeSplitLeaf([draggedTab]);
    const extras = remainingLeaves.length > 0
      ? [...remainingLeaves.slice(1), makeSplitLeaf([draggedTab])]
      : [];
    const merged = extras.length > 0
      ? mergeLeavesInto(base, extras, draggedTab.id)
      : { ...base, activeTabId: draggedTab.id };
    return { root: merged, focusedPaneId: merged.id, zoomedPaneId: null, preset: 'focus' };
  }

  const slotLeaves: Array<SplitLeaf | null> = new Array<SplitLeaf | null>(spec.slotCount).fill(null);
  const targetLeaf = makeSplitLeaf([draggedTab]);
  slotLeaves[targetSlot] = targetLeaf;

  const otherIndices: number[] = [];
  for (let i = 0; i < spec.slotCount; i += 1) {
    if (i !== targetSlot) otherIndices.push(i);
  }

  if (remainingLeaves.length <= otherIndices.length) {
    for (let i = 0; i < otherIndices.length; i += 1) {
      slotLeaves[otherIndices[i]!] = remainingLeaves[i] ?? makeSplitLeaf([makeSplitTab('empty')]);
    }
  } else {
    for (let i = 0; i < otherIndices.length - 1; i += 1) {
      slotLeaves[otherIndices[i]!] = remainingLeaves[i]!;
    }
    const lastOther = otherIndices[otherIndices.length - 1]!;
    slotLeaves[lastOther] = mergeLeavesInto(
      remainingLeaves[otherIndices.length - 1]!,
      remainingLeaves.slice(otherIndices.length),
    );
  }

  const finalSlots = slotLeaves.map((leaf) => leaf ?? makeSplitLeaf([makeSplitTab('empty')]));
  const root = buildModeTree(mode, finalSlots);
  return { root, focusedPaneId: targetLeaf.id, zoomedPaneId: null, preset: mode };
}

export function applyPreset(_state: SplitState, preset: SplitPreset): SplitState {
  return makePresetSplitState(preset);
}

export function clearPreset(state: SplitState): SplitState {
  return state.preset === null ? state : { ...state, preset: null };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function sanitizeSplitState(input: unknown): SplitState {
  const seenIds = new Set<string>();
  const uniqueId = (value: unknown, prefix: string): string => {
    const id = typeof value === 'string' && value.trim() ? value.trim() : splitId(prefix);
    if (!seenIds.has(id)) {
      seenIds.add(id);
      return id;
    }
    let next = splitId(prefix);
    while (seenIds.has(next)) next = splitId(prefix);
    seenIds.add(next);
    return next;
  };
  let primarySeen = false;

  const sanitizeTab = (value: unknown): SplitTab | null => {
    if (!isRecord(value)) return null;
    const rawKind = value.kind;
    const kind = typeof rawKind === 'string' && (SURFACE_KINDS as string[]).includes(rawKind)
      ? (rawKind as SplitSurfaceKind)
      : 'empty';
    if (kind === 'primary') {
      if (primarySeen) return null;
      primarySeen = true;
    }
    const id = uniqueId(value.id, 'tab');
    const tab: SplitTab = { id, kind };
    if (typeof value.title === 'string' && value.title.trim()) tab.title = value.title.trim();
    if (typeof value.url === 'string' && value.url.trim()) tab.url = value.url.trim();
    if (isRecord(value.file)) {
      const path = typeof value.file.path === 'string' ? value.file.path.trim() : '';
      if (path) {
        const basename = typeof value.file.basename === 'string' && value.file.basename.trim()
          ? value.file.basename.trim()
          : path.split(/[\\/]/).pop() || path;
        tab.file = { path, basename };
        if (typeof value.file.cwd === 'string' && value.file.cwd.trim()) {
          tab.file.cwd = value.file.cwd.trim();
        }
      } else if (kind === 'file') {
        tab.kind = 'empty';
      }
    } else if (kind === 'file') {
      tab.kind = 'empty';
    }
    if (tab.kind === 'session') {
      const sessionId = typeof value.sessionId === 'string' ? value.sessionId.trim() : '';
      if (!sessionId) {
        tab.kind = 'empty';
      } else {
        tab.sessionId = sessionId;
        if (typeof value.workspaceId === 'string' && value.workspaceId.trim()) {
          tab.workspaceId = value.workspaceId.trim();
        }
      }
    }
    return tab;
  };

  const makeTabOfKind = (kind: SplitSurfaceKind): SplitTab => makeSplitTab(kind);
  const sanitizeNode = (value: unknown): SplitNode => {
    if (isRecord(value) && value.type === 'branch') {
      const direction: SplitDirection = value.direction === 'col' ? 'col' : 'row';
      const ratio = typeof value.ratio === 'number' ? clampSplitRatio(value.ratio) : 0.5;
      return {
        id: uniqueId(value.id, 'branch'),
        type: 'branch',
        direction,
        ratio,
        first: sanitizeNode(value.first),
        second: sanitizeNode(value.second),
      };
    }
    if (isRecord(value) && value.type === 'leaf') {
      const rawTabs = Array.isArray(value.tabs) ? value.tabs : [];
      const tabs = rawTabs.map(sanitizeTab).filter((tab): tab is SplitTab => tab !== null);
      const finalTabs = tabs.length > 0 ? tabs : [makeSplitTab('empty')];
      const activeTabId = typeof value.activeTabId === 'string' &&
        finalTabs.some((tab) => tab.id === value.activeTabId)
        ? value.activeTabId
        : finalTabs[0]!.id;
      return {
        id: uniqueId(value.id, 'pane'),
        type: 'leaf',
        tabs: finalTabs,
        activeTabId,
      };
    }
    let kind: SplitSurfaceKind = 'empty';
    if (!primarySeen) {
      primarySeen = true;
      kind = 'primary';
    }
    const leaf = makeSplitLeaf([makeTabOfKind(kind)]);
    seenIds.add(leaf.id);
    return leaf;
  };

  if (!isRecord(input)) return makeDefaultSplitState();
  const root = sanitizeNode(input.root);
  const leaves = collectLeaves(root);
  const focusId = typeof input.focusedPaneId === 'string' && leaves.some((leaf) => leaf.id === input.focusedPaneId)
    ? input.focusedPaneId
    : leaves[0]!.id;
  const zoomId = typeof input.zoomedPaneId === 'string' && leaves.some((leaf) => leaf.id === input.zoomedPaneId)
    ? input.zoomedPaneId
    : null;
  const preset = typeof input.preset === 'string' && (SPLIT_PRESETS as string[]).includes(input.preset)
    ? (input.preset as SplitPreset)
    : null;
  return { root, focusedPaneId: focusId, zoomedPaneId: zoomId, preset };
}

export function splitStorageKey(workspaceKey: string): string {
  return `${SPLIT_STORAGE_PREFIX}${workspaceKey || 'default'}`;
}

export function loadSplitState(workspaceKey: string): SplitState {
  if (typeof window === 'undefined' || !window.localStorage) return makeDefaultSplitState();
  try {
    const raw = window.localStorage.getItem(splitStorageKey(workspaceKey));
    if (!raw) return makeDefaultSplitState();
    return sanitizeSplitState(JSON.parse(raw));
  } catch {
    return makeDefaultSplitState();
  }
}

export function saveSplitState(workspaceKey: string, state: SplitState): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(splitStorageKey(workspaceKey), JSON.stringify(state));
  } catch {
    /* Storage quota / privacy mode: keep layout in memory. */
  }
}
