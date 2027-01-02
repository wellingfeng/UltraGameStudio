import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultComposer } from '@/store/sampleSessions';
import { useFilePreviewTabs } from '@/store/filePreviewTabs';
import { useStore } from '@/store/useStore';
import { beginPointerSplitDrag, cancelSplitPointerDrag, clearSplitDragData, setSplitDragData } from '@/lib/splitDrag';
import { SplitLayoutButton } from './SplitLayoutPicker';
import SplitWorkspace from './SplitWorkspace';

vi.mock('@/components/floatingTools/BrowserPane', () => ({
  default: ({ browserId, visible, initialUrl }: { browserId: string; visible?: boolean; initialUrl?: string }) =>
    <div data-ugs-browser-panel={browserId} data-visible={visible ? 'true' : 'false'} data-url={initialUrl ?? ''}>浏览器表面</div>,
}));
vi.mock('@/panels/WorkspaceReviewPane', () => ({
  default: () => <div data-testid="review-surface">审阅表面</div>,
}));
vi.mock('@/swarm/SwarmPane', () => ({
  default: () => <div data-testid="swarm-surface">Swarm 表面</div>,
}));
vi.mock('@/components/temporaryChat/TemporaryChatFrame', () => ({
  default: ({ title }: { title: string }) => <div data-testid="scratch-surface">{title}</div>,
}));
vi.mock('@/components/ai/FilePreviewDrawer', () => ({
  default: ({ refData }: { refData?: { basename: string } }) => <div data-testid="file-surface">{refData?.basename}</div>,
}));
vi.mock('./SessionChatSurface', () => ({
  default: ({ tab, onOpenInPrimary }: {
    tab: { sessionId?: string; title?: string; workspaceId?: string };
    onOpenInPrimary?: (sessionId: string, workspaceId?: string) => void;
  }) => (
    <div data-testid="session-surface" data-session-id={tab.sessionId}>
      <span>{tab.title || tab.sessionId}</span>
      <button
        type="button"
        data-testid={`open-primary-${tab.sessionId}`}
        onClick={() => onOpenInPrimary?.(tab.sessionId ?? '', tab.workspaceId)}
      >
        在主会话中打开
      </button>
    </div>
  ),
}));

let host: HTMLDivElement;
let root: Root;

function fakeDataTransfer() {
  const store = new Map<string, string>();
  return {
    types: [] as string[],
    getData: (type: string) => store.get(type) ?? '',
    setData: (type: string, value: string) => {
      store.set(type, value);
    },
    effectAllowed: 'none',
    dropEffect: 'none',
  };
}

async function renderWorkspace() {
  await act(async () => root.render(
    <SplitWorkspace renderPrimary={(active) => <div data-testid="primary-surface" data-active={active ? 'true' : 'false'}>主会话内容</div>} />,
  ));
}

async function click(element: Element | null) {
  expect(element, 'click target').not.toBeNull();
  await act(async () => {
    element!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
}

async function press(key: string, init: KeyboardEventInit = {}) {
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
  });
}

async function applyPreset(query: string, matchText: string) {
  await press('k', { ctrlKey: true });
  const palette = host.ownerDocument.querySelector<HTMLElement>('[data-testid="split-command-palette"]');
  expect(palette).not.toBeNull();
  const input = palette!.querySelector<HTMLInputElement>('input')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, query);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const row = Array.from(palette!.querySelectorAll<HTMLElement>('.ugs-split-palette-row'))
    .find((item) => item.textContent?.includes(matchText));
  await click(row ?? null);
  expect(host.ownerDocument.querySelector('[data-testid="split-command-palette"]')).toBeNull();
}

async function dropSession(
  leaf: HTMLElement,
  sessionId: string,
  zone: 'left' | 'right' | 'top' | 'bottom' | 'center',
  title?: string,
  workspaceId?: string,
) {
  const dt = fakeDataTransfer();
  setSplitDragData(dt as unknown as DataTransfer, {
    kind: 'session',
    sessionId,
    ...(workspaceId ? { workspaceId } : {}),
    ...(title ? { title } : {}),
  });
  const rect = { left: 0, top: 0, width: 1000, height: 600, right: 1000, bottom: 600, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
  vi.spyOn(leaf, 'getBoundingClientRect').mockReturnValue(rect);
  const point = zone === 'right'
    ? { x: 920, y: 300 }
    : zone === 'left'
      ? { x: 80, y: 300 }
      : zone === 'bottom'
        ? { x: 500, y: 540 }
        : zone === 'top'
          ? { x: 500, y: 60 }
          : { x: 500, y: 300 };
  const dragEvent = (type: string) => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: point.x, clientY: point.y });
    Object.defineProperty(event, 'dataTransfer', { value: dt });
    return event;
  };
  await act(async () => {
    leaf.dispatchEvent(dragEvent('dragover'));
  });
  expect(host.querySelector('.ugs-split-drop-preview')?.getAttribute('data-zone')).toBe(zone);
  await act(async () => {
    leaf.dispatchEvent(dragEvent('drop'));
  });
  clearSplitDragData();
}

function sessionTabs(): HTMLElement[] {
  return Array.from(host.querySelectorAll<HTMLElement>('.ugs-split-tab[data-kind="session"]'));
}

function leaves(): HTMLElement[] {
  return Array.from(host.querySelectorAll<HTMLElement>('.ugs-split-leaf'));
}

beforeEach(async () => {
  window.localStorage.clear();
  clearSplitDragData();
  useFilePreviewTabs.setState(useFilePreviewTabs.getInitialState());
  useStore.setState({
    locale: 'zh-CN',
    activeWorkspaceId: null,
    activeSessionId: 's1',
    sessions: [
      { id: 's1', workspaceId: 'ws1', title: '主会话S1', createdAt: 1, isWorkflow: false },
      { id: 'sA', workspaceId: 'ws1', title: '会话A', createdAt: 2, isWorkflow: false },
      { id: 'sB', workspaceId: 'ws1', title: '会话B', createdAt: 3, isWorkflow: false },
    ],
    workspaces: [
      { id: 'ws1', path: 'E:/Game', name: 'Game', updatedAt: 1, sessionCount: 3, lastActiveSessionId: 's1' },
    ],
    messages: [],
    composer: { ...defaultComposer, workspace: 'E:/Game', workspaceFolders: [] },
    aiEditingSessions: [],
    chattingSessions: [],
    runningSessions: [],
    waitingInputSessions: [],
    jobSessions: [],
    jobDetails: [],
  });
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await renderWorkspace();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  clearSplitDragData();
  useFilePreviewTabs.setState(useFilePreviewTabs.getInitialState());
  window.localStorage.clear();
});

describe('SplitWorkspace', () => {
  it('defaults to the untouched primary pane without a toolbar and splits into an empty launcher', async () => {
    expect(leaves()).toHaveLength(1);
    expect(host.querySelector('[data-testid="primary-surface"]')).not.toBeNull();
    expect(host.querySelector('.ugs-split-pane-header')).toBeNull();
    expect(host.querySelector('[data-testid="split-toolbar"]')).toBeNull();
    expect(host.querySelector('.ugs-split-toolbar')).toBeNull();
    expect(host.querySelector('.ugs-split-workspace')?.firstElementChild?.classList.contains('ugs-split-canvas')).toBe(true);

    await press('\\', { ctrlKey: true });
    expect(leaves()).toHaveLength(2);
    expect(host.querySelector('.ugs-split-pane-header')).not.toBeNull();
    expect(host.querySelector('.ugs-split-surface-empty')).not.toBeNull();
    expect(host.querySelector<HTMLInputElement>('.ugs-split-launcher-search input')).not.toBeNull();
    expect(host.querySelector('[data-testid="split-toolbar"]')).toBeNull();

    const browserCard = host.querySelector<HTMLElement>('.ugs-split-launcher-card[data-kind="browser"]');
    await click(browserCard);
    expect(host.querySelector('[data-ugs-browser-panel]')).not.toBeNull();
    expect(host.querySelector('.ugs-split-surface-empty')).toBeNull();
    expect(host.querySelectorAll('.ugs-split-tabs [role="tab"]')).toHaveLength(2);
    expect(host.querySelector<HTMLElement>('[data-ugs-browser-panel]')?.dataset.visible).toBe('true');
  });

  it('applies presets from the command palette and switches tabs within a pane', async () => {
    await applyPreset('双栏', '双栏对比');
    expect(leaves()).toHaveLength(2);
    expect(host.querySelector('[data-testid="primary-surface"]')).not.toBeNull();
    const browser = host.querySelector<HTMLElement>('[data-ugs-browser-panel]')!;
    expect(browser.dataset.visible).toBe('true');
    // Heavy inactive surfaces are lazy-mounted; once visited they stay mounted hidden.
    expect(host.querySelector('[data-testid="review-surface"]')).toBeNull();

    const tabs = Array.from(host.querySelectorAll<HTMLElement>('.ugs-split-tabs .ugs-split-tab'));
    const reviewTab = tabs.find((tab) => tab.dataset.kind === 'review')!;
    await click(reviewTab);
    expect(reviewTab.dataset.active).toBe('true');
    const reviewPanel = host.querySelector<HTMLElement>('[data-testid="review-surface"]')!.closest<HTMLElement>('.ugs-split-tab-panel')!;
    expect(reviewPanel.hidden).toBe(false);
    expect(host.querySelector<HTMLElement>('[data-ugs-browser-panel]')?.closest<HTMLElement>('.ugs-split-tab-panel')?.hidden).toBe(true);

    await applyPreset('主从三屏', '主从三屏');
    expect(leaves()).toHaveLength(3);
    expect(host.querySelector('[data-testid="scratch-surface"]')).toBeNull();
    const scratchTab = Array.from(host.querySelectorAll<HTMLElement>('.ugs-split-tab')).find((tab) => tab.dataset.kind === 'scratch')!;
    await click(scratchTab);
    expect(host.querySelector('[data-testid="scratch-surface"]')).not.toBeNull();
    expect(host.querySelector('.ugs-split-workspace')?.getAttribute('data-single')).toBe('false');
  });

  it('zooms the focused pane without destroying the tree and restores with Esc', async () => {
    await applyPreset('双栏', '双栏对比');
    const focusedLeaf = leaves().find((leaf) => leaf.dataset.focused === 'true')!;
    const zoomButton = focusedLeaf.querySelector<HTMLElement>('[aria-label="聚焦缩放此窗格 (Ctrl+Shift+Z)"]');
    await click(zoomButton);
    expect(host.querySelector('.ugs-split-zoom-banner')).not.toBeNull();
    expect(host.querySelectorAll('.ugs-split-slot[data-zoom-hidden="true"]')).toHaveLength(1);
    expect(leaves()).toHaveLength(2);

    await press('Escape');
    expect(host.querySelector('.ugs-split-zoom-banner')).toBeNull();
    expect(host.querySelectorAll('.ugs-split-slot[data-zoom-hidden="true"]')).toHaveLength(0);
  });

  it('supports Ctrl+\\ split, Ctrl+K command palette and search execution', async () => {
    await press('\\', { ctrlKey: true });
    expect(leaves()).toHaveLength(2);

    await press('k', { ctrlKey: true });
    const palette = host.ownerDocument.querySelector<HTMLElement>('[data-testid="split-command-palette"]');
    expect(palette).not.toBeNull();
    const input = palette!.querySelector<HTMLInputElement>('input')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '驾驶舱');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const rows = Array.from(palette!.querySelectorAll<HTMLElement>('.ugs-split-palette-row'));
    expect(rows.length).toBeGreaterThan(0);
    expect(rows[0]!.textContent).toContain('四屏多任务驾驶舱');
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    expect(host.ownerDocument.querySelector('[data-testid="split-command-palette"]')).toBeNull();
    expect(leaves()).toHaveLength(4);
  });

  it('drops a dragged tab on the right edge to create a new pane', async () => {
    await applyPreset('双栏', '双栏对比');
    const [firstLeaf, secondLeaf] = leaves();
    const sourcePaneId = secondLeaf!.dataset.paneId!;
    const targetPaneId = firstLeaf!.dataset.paneId!;
    const reviewTab = Array.from(secondLeaf!.querySelectorAll<HTMLElement>('.ugs-split-tab'))
      .find((tab) => tab.dataset.kind === 'review')!;
    expect(reviewTab).not.toBeUndefined();
    const targetTabId = reviewTab.dataset.tabId!;
    expect(targetTabId).toBeTruthy();
    const dt = fakeDataTransfer();
    setSplitDragData(dt as unknown as DataTransfer, { kind: 'tab', paneId: sourcePaneId, tabId: targetTabId });
    const rect = { left: 0, top: 0, width: 1000, height: 600, right: 1000, bottom: 600, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
    vi.spyOn(firstLeaf!, 'getBoundingClientRect').mockReturnValue(rect);
    const dragEvent = (type: string, x: number, y: number) => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y });
      Object.defineProperty(event, 'dataTransfer', { value: dt });
      return event;
    };
    await act(async () => {
      firstLeaf!.dispatchEvent(dragEvent('dragover', 920, 300));
    });
    expect(host.querySelector('.ugs-split-drop-preview')?.getAttribute('data-zone')).toBe('right');
    await act(async () => {
      firstLeaf!.dispatchEvent(dragEvent('drop', 920, 300));
    });
    expect(leaves()).toHaveLength(3);
    expect(host.querySelector('.ugs-split-drop-preview')).toBeNull();
    const newReviewPane = leaves().find((leaf) => leaf.textContent?.includes('审阅表面'));
    expect(newReviewPane).not.toBeUndefined();
    expect(newReviewPane!.dataset.focused).toBe('true');
    expect(targetPaneId).not.toBeUndefined();
  });

  it('splits a dragged sidebar session into an independent pane without changing global active session', async () => {
    await dropSession(leaves()[0]!, 'sA', 'right', '会话A', 'ws1');
    expect(leaves()).toHaveLength(2);
    expect(host.querySelector('[data-testid="split-toolbar"]')).toBeNull();
    expect(sessionTabs()).toHaveLength(1);
    expect(sessionTabs()[0]!.textContent).toContain('会话A');
    const sessionSurface = host.querySelector<HTMLElement>('[data-testid="session-surface"][data-session-id="sA"]')!;
    expect(sessionSurface).not.toBeNull();
    expect(sessionSurface.closest<HTMLElement>('.ugs-split-tab-panel')?.hidden).toBe(false);
    expect(useStore.getState().activeSessionId).toBe('s1');
    expect(host.querySelector('[data-testid="primary-surface"]')).not.toBeNull();
  });

  it('merges center-dropped sessions into tabs and moves existing session tabs instead of duplicating', async () => {
    await dropSession(leaves()[0]!, 'sA', 'right', '会话A', 'ws1');
    expect(leaves()).toHaveLength(2);

    const primaryLeaf = leaves().find((leaf) => leaf.querySelector('[data-testid="primary-surface"]'))!;
    await dropSession(primaryLeaf, 'sB', 'center', '会话B', 'ws1');
    expect(leaves()).toHaveLength(2);
    expect(primaryLeaf.querySelectorAll('.ugs-split-tab')).toHaveLength(2);
    expect(sessionTabs()).toHaveLength(2);
    expect(primaryLeaf.querySelector<HTMLElement>('[data-testid="session-surface"][data-session-id="sB"]')).not.toBeNull();

    const paneWithA = leaves().find((leaf) => leaf.querySelector('[data-testid="session-surface"][data-session-id="sA"]'))!;
    await dropSession(leaves()[0]!, 'sA', 'left', '会话A', 'ws1');
    expect(leaves()).toHaveLength(2);
    expect(sessionTabs()).toHaveLength(2);
    expect(paneWithA).toBeDefined();
    expect(sessionTabs().filter((tab) => tab.textContent?.includes('会话A'))).toHaveLength(1);
    expect(host.querySelector<HTMLElement>('[data-testid="session-surface"][data-session-id="sA"]')).not.toBeNull();
  });

  it('fills an empty launcher pane directly instead of splitting around it', async () => {
    await press('\\', { ctrlKey: true });
    expect(leaves()).toHaveLength(2);
    const emptyLeaf = leaves().find((leaf) => leaf.querySelector('.ugs-split-surface-empty'))!;
    await dropSession(emptyLeaf, 'sA', 'right', '会话A', 'ws1');
    expect(leaves()).toHaveLength(2);
    expect(emptyLeaf.querySelector('.ugs-split-surface-empty')).toBeNull();
    expect(emptyLeaf.querySelector('[data-testid="session-surface"][data-session-id="sA"]')).not.toBeNull();
  });

  it('opens a session in the primary pane via onOpenInPrimary', async () => {
    useStore.setState({ activeWorkspaceId: 'ws1' });
    await renderWorkspace();
    await dropSession(leaves()[0]!, 'sA', 'right', '会话A', 'ws1');
    expect(leaves()).toHaveLength(2);
    await click(host.querySelector('[data-testid="open-primary-sA"]'));
    expect(useStore.getState().activeSessionId).toBe('sA');
    const primaryTab = Array.from(host.querySelectorAll<HTMLElement>('.ugs-split-tab')).find((tab) => tab.dataset.kind === 'primary');
    expect(primaryTab?.dataset.active).toBe('true');
    expect(host.querySelector<HTMLElement>('[data-testid="primary-surface"]')?.dataset.active).toBe('true');
  });

  it('persists layout per workspace and restores it on remount', async () => {
    await applyPreset('驾驶舱', '驾驶舱');
    expect(leaves()).toHaveLength(4);
    const saved = window.localStorage.getItem('ultragamestudio.splitLayout.v1:E:/Game');
    expect(saved).toContain('"preset":"cockpit"');

    await act(async () => root.unmount());
    root = createRoot(host);
    await renderWorkspace();
    expect(leaves()).toHaveLength(4);
    expect(host.querySelector('[data-testid="split-toolbar"]')).toBeNull();
  });

  it('supports pointer-driven session drag with floating ghost and 5-zone drop', async () => {
    const makePointer = (type: string, init: MouseEventInit & { pointerId: number }) => {
      const ev = new MouseEvent(type, init);
      Object.defineProperty(ev, 'pointerId', { value: init.pointerId });
      return ev;
    };
    const targetLeaf = leaves()[0]!;
    Object.defineProperty(targetLeaf, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ left: 260, top: 40, width: 1000, height: 700, right: 1260, bottom: 740, x: 260, y: 40, toJSON: () => ({}) }),
    });

    await act(async () => {
      beginPointerSplitDrag(
        { button: 0, pointerId: 1, clientX: 120, clientY: 180 },
        { kind: 'session', sessionId: 'sA', workspaceId: 'ws1', title: '会话A' },
        { label: '会话A' },
      );
      window.dispatchEvent(makePointer('pointermove', { bubbles: true, pointerId: 1, clientX: 122, clientY: 181 }));
    });
    expect(host.querySelector('[data-testid="split-drag-ghost"]')).toBeNull();

    await act(async () => {
      window.dispatchEvent(makePointer('pointermove', { bubbles: true, pointerId: 1, clientX: 1180, clientY: 360 }));
    });
    const ghost = host.querySelector<HTMLElement>('[data-testid="split-drag-ghost"]');
    expect(ghost).not.toBeNull();
    expect(ghost?.textContent).toContain('会话A');
    expect(ghost?.dataset.activeZone).toBe('right');
    expect(document.documentElement.classList.contains('ugs-split-dragging')).toBe(true);
    expect(targetLeaf.querySelector('.ugs-split-drop-preview')?.getAttribute('data-zone')).toBe('right');

    await act(async () => {
      window.dispatchEvent(makePointer('pointerup', { bubbles: true, pointerId: 1, clientX: 1180, clientY: 360 }));
    });
    expect(host.querySelector('[data-testid="split-drag-ghost"]')).toBeNull();
    expect(document.documentElement.classList.contains('ugs-split-dragging')).toBe(false);
    expect(leaves()).toHaveLength(2);
    expect(host.querySelector('[data-testid="session-surface"][data-session-id="sA"]')).not.toBeNull();
    expect(useStore.getState().activeSessionId).toBe('s1');

    // Escape cancels an active pointer drag cleanly without modifying panes.
    await act(async () => {
      beginPointerSplitDrag(
        { button: 0, pointerId: 2, clientX: 120, clientY: 220 },
        { kind: 'session', sessionId: 'sB', workspaceId: 'ws1', title: '会话B' },
        { label: '会话B' },
      );
      window.dispatchEvent(makePointer('pointermove', { bubbles: true, pointerId: 2, clientX: 1180, clientY: 660 }));
    });
    expect(host.querySelector('[data-testid="split-drag-ghost"]')).not.toBeNull();
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(host.querySelector('[data-testid="split-drag-ghost"]')).toBeNull();
    expect(leaves()).toHaveLength(2);
    cancelSplitPointerDrag();
  });

  it('supports pointer-driven tab dragging between panes', async () => {
    const makePointer = (type: string, init: MouseEventInit & { pointerId: number }) => {
      const ev = new MouseEvent(type, init);
      Object.defineProperty(ev, 'pointerId', { value: init.pointerId });
      return ev;
    };
    await dropSession(leaves()[0]!, 'sA', 'right', '会话A', 'ws1');
    expect(leaves()).toHaveLength(2);
    const [leftLeaf, rightLeaf] = leaves();
    Object.defineProperty(leftLeaf!, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ left: 260, top: 40, width: 500, height: 700, right: 760, bottom: 740, x: 260, y: 40, toJSON: () => ({}) }),
    });
    Object.defineProperty(rightLeaf!, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ left: 766, top: 40, width: 500, height: 700, right: 1266, bottom: 740, x: 766, y: 40, toJSON: () => ({}) }),
    });

    const tab = rightLeaf!.querySelector<HTMLElement>('.ugs-split-tab[data-kind="session"]')!;
    await act(async () => {
      tab.dispatchEvent(makePointer('pointerdown', { bubbles: true, button: 0, pointerId: 3, clientX: 820, clientY: 56 }));
      window.dispatchEvent(makePointer('pointermove', { bubbles: true, pointerId: 3, clientX: 510, clientY: 360 }));
      window.dispatchEvent(makePointer('pointerup', { bubbles: true, pointerId: 3, clientX: 510, clientY: 360 }));
    });

    expect(leaves()).toHaveLength(1);
    expect(leaves()[0]!.querySelectorAll('.ugs-split-tab')).toHaveLength(2);
  });

  it('reveals drag-only Snap Layout dock and snaps dragged session directly into 1+2 / 2+1 / 3x1 / 2x2 slots', async () => {
    const makePointer = (type: string, init: MouseEventInit & { pointerId: number }) => {
      const ev = new MouseEvent(type, init);
      Object.defineProperty(ev, 'pointerId', { value: init.pointerId });
      return ev;
    };

    // At rest, snap dock is completely absent.
    expect(host.querySelector('[data-testid="split-snap-dock"]')).toBeNull();

    // Start pointer-dragging session A.
    await act(async () => {
      beginPointerSplitDrag(
        { button: 0, pointerId: 10, clientX: 100, clientY: 200 },
        { kind: 'session', sessionId: 'sA', workspaceId: 'ws1', title: '会话A' },
        { label: '会话A' },
      );
      window.dispatchEvent(makePointer('pointermove', { bubbles: true, pointerId: 10, clientX: 400, clientY: 80 }));
    });

    const dock = host.querySelector<HTMLElement>('[data-testid="split-snap-dock"]');
    expect(dock).not.toBeNull();
    // Contains 2x1, 1x2, 3x1, 1+2, 2+1, 1/2, 2/1, 2x2 cards.
    for (const mode of ['grid-2x1', 'grid-1x2', 'grid-3x1', 'layout-1-2', 'layout-2-1', 'layout-1-over-2', 'layout-2-over-1', 'grid-2x2']) {
      expect(dock!.querySelector(`[data-snap-card="${mode}"]`)).not.toBeNull();
    }

    // Mock bounding rect on 1+2 slot 1 (top-right) and hover + release on it.
    const slot1Plus2 = dock!.querySelector<HTMLElement>('.ugs-split-snap-slot[data-snap-mode="layout-1-2"][data-snap-slot="1"]')!;
    expect(slot1Plus2).not.toBeNull();
    Object.defineProperty(slot1Plus2, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ left: 600, top: 20, width: 28, height: 18, right: 628, bottom: 38, x: 600, y: 20, toJSON: () => ({}) }),
    });

    await act(async () => {
      window.dispatchEvent(makePointer('pointermove', { bubbles: true, pointerId: 10, clientX: 614, clientY: 28 }));
    });
    expect(slot1Plus2.dataset.active).toBe('true');
    expect(host.querySelector('[data-testid="split-drag-ghost"]')?.textContent).toContain('1+2');

    await act(async () => {
      window.dispatchEvent(makePointer('pointerup', { bubbles: true, pointerId: 10, clientX: 614, clientY: 28 }));
    });
    expect(host.querySelector('[data-testid="split-snap-dock"]')).toBeNull();
    const after1Plus2 = leaves();
    expect(after1Plus2).toHaveLength(3);
    expect(after1Plus2[0]!.querySelector('[data-testid="primary-surface"]')).not.toBeNull();
    expect(after1Plus2[1]!.querySelector('[data-testid="session-surface"][data-session-id="sA"]')).not.toBeNull();
    expect(after1Plus2[2]!.querySelector('.ugs-split-surface-empty')).not.toBeNull();

    // Drag session B directly into 2+1 slot 2 (right big) while keeping primary + sA on the left.
    await act(async () => {
      beginPointerSplitDrag(
        { button: 0, pointerId: 11, clientX: 100, clientY: 240 },
        { kind: 'session', sessionId: 'sB', workspaceId: 'ws1', title: '会话B' },
        { label: '会话B' },
      );
      window.dispatchEvent(makePointer('pointermove', { bubbles: true, pointerId: 11, clientX: 420, clientY: 80 }));
    });
    const slot2Plus1 = host.querySelector<HTMLElement>('.ugs-split-snap-slot[data-snap-mode="layout-2-1"][data-snap-slot="2"]')!;
    Object.defineProperty(slot2Plus1, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ left: 680, top: 20, width: 28, height: 34, right: 708, bottom: 54, x: 680, y: 20, toJSON: () => ({}) }),
    });
    await act(async () => {
      window.dispatchEvent(makePointer('pointermove', { bubbles: true, pointerId: 11, clientX: 694, clientY: 36 }));
      window.dispatchEvent(makePointer('pointerup', { bubbles: true, pointerId: 11, clientX: 694, clientY: 36 }));
    });
    const after2Plus1 = leaves();
    expect(after2Plus1).toHaveLength(3);
    expect(after2Plus1[0]!.querySelector('[data-testid="primary-surface"]')).not.toBeNull();
    expect(after2Plus1[1]!.querySelector('[data-testid="session-surface"][data-session-id="sA"]')).not.toBeNull();
    expect(after2Plus1[2]!.querySelector('[data-testid="session-surface"][data-session-id="sB"]')).not.toBeNull();
  });

  it('switches among 2x1, 3x1, 2x2 and 1x1 via SplitLayoutButton popover and Ctrl+K while preserving sessions', async () => {
    await act(async () => root.render(
      <>
        <SplitLayoutButton />
        <SplitWorkspace renderPrimary={(active) => <div data-testid="primary-surface" data-active={active ? 'true' : 'false'}>主会话内容</div>} />
      </>,
    ));

    await dropSession(leaves()[0]!, 'sA', 'right', '会话A', 'ws1');
    expect(leaves()).toHaveLength(2);

    // Open popover via titlebar SplitLayoutButton and switch to 3x1.
    await click(host.querySelector('[data-testid="split-layout-trigger"]'));
    const popover = host.ownerDocument.querySelector<HTMLElement>('[data-testid="split-layout-popover"]');
    expect(popover).not.toBeNull();
    expect(popover!.querySelectorAll('[data-layout-mode]')).toHaveLength(9);

    await click(popover!.querySelector('[data-layout-mode="grid-3x1"]'));
    expect(host.ownerDocument.querySelector('[data-testid="split-layout-popover"]')).toBeNull();
    expect(leaves()).toHaveLength(3);
    expect(host.querySelector('[data-testid="session-surface"][data-session-id="sA"]')).not.toBeNull();

    // Switch to 2x2 via Ctrl+K command palette searching "2x2".
    await applyPreset('2x2', '2×2');
    expect(leaves()).toHaveLength(4);
    expect(host.querySelector('[data-testid="primary-surface"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="session-surface"][data-session-id="sA"]')).not.toBeNull();
  });
});
