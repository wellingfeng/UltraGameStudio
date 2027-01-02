import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import {
  Columns2,
  Equal,
  FileDiff,
  Globe2,
  Grid2X2,
  LayoutGrid,
  Maximize2,
  MessageSquare,
  Minimize2,
  Network,
  Plus,
  Rows2,
  Sparkles,
  Terminal,
  X,
} from 'lucide-react';
import type { GatewaySelection } from '@/core/ir';
import { useMainSurface } from '@/components/MainSurface';
import { setBrowserOverlayOpen } from '@/lib/browserOverlay';
import { getExplicitActiveGatewaySelection } from '@/lib/gatewayConfig';
import {
  beginPointerSplitDrag,
  clearSplitDragData,
  getSplitDragPayload,
  hasSplitDragData,
  readSplitDragPayload,
  setSplitDragData,
  subscribeSplitPointerDrag,
  type SplitPointerDragState,
} from '@/lib/splitDrag';
import {
  clearProjectFileDragData,
  hasProjectFileDragData,
  projectFilePathsFromDataTransfer,
  setProjectFileDragAccepted,
} from '@/lib/projectFileDrag';
import type { Locale } from '@/lib/i18n';
import type { SplitI18nKey } from '@/lib/splitI18n';
import { splitTranslator } from '@/lib/splitI18n';
import { splitSurfaceIcon } from '@/lib/splitSurfaceIcons';
import { tauriAvailable } from '@/lib/tauri';
import {
  browserTabLabel,
  useFilePreviewTabs,
  type BrowserPreviewTab,
} from '@/store/filePreviewTabs';
import {
  activateTab,
  addTab,
  applyPreset,
  arrangeSplitLayout,
  clampSplitRatio,
  closePane,
  closeTab,
  collectBrowserTabIds,
  collectLeaves,
  containsPane,
  dropTabIntoLayoutSlot,
  equalizeSplit,
  findFirstTabOfKind,
  findLeaf,
  findTab,
  focusPane,
  getSplitLayoutModeSpec,
  isDefaultSinglePane,
  loadSplitState,
  makeSplitTab,
  moveTab,
  moveTabToNewPane,
  saveSplitState,
  setBranchRatio,
  splitPane,
  toggleZoomPane,
  updateTab,
  zoomPane,
  type SplitBranch,
  type SplitDirection,
  type SplitLayoutMode,
  type SplitLeaf,
  type SplitNode,
  type SplitPreset,
  type SplitState,
  type SplitSurfaceKind,
  type SplitTab,
  type SplitZone,
} from '@/store/splitLayout';
import { useSplitLayoutBridge } from '@/lib/splitLayoutBridge';
import { sessionLiveStatus, useStore } from '@/store/useStore';
import SplitCommandPalette, { type SplitCommand } from './SplitCommandPalette';
import {
  LAYOUT_MODE_KEYWORDS,
  LAYOUT_MODE_LABEL_KEY,
  SplitLayoutGlyph,
  SplitLayoutPopover,
  SplitSnapDock,
  type SnapDropHint,
} from './SplitLayoutPicker';
import SplitSurface, { type SplitTranslate } from './SplitSurfaces';
import './split.css';

type DropHint = { paneId: string; zone: SplitZone; label?: string };

interface SplitTreeContext {
  state: SplitState;
  t: SplitTranslate;
  locale: Locale;
  leafCount: number;
  isDefaultSingle: boolean;
  primaryTitle: string;
  primaryLive: string | null;
  sessionTitles: Record<string, string>;
  workspacePath: string;
  chatSessionKey: string;
  selection?: GatewaySelection;
  dropHint: DropHint | null;
  renderPrimary: (active: boolean) => ReactNode;
  onFocusPane: (paneId: string) => void;
  onActivateTab: (paneId: string, tabId: string) => void;
  onCloseTab: (paneId: string, tabId: string) => void;
  onClosePane: (paneId: string) => void;
  onAddEmptyTab: (paneId: string) => void;
  onSplitPane: (paneId: string, direction: SplitDirection) => void;
  onToggleZoom: (paneId: string) => void;
  onSelectLayoutMode: (mode: SplitLayoutMode) => void;
  onEqualize: () => void;
  onRatio: (branchId: string, ratio: number) => void;
  onOpenSurface: (paneId: string, kind: SplitSurfaceKind) => void;
  onPickFile: (paneId: string) => void;
  onOpenFile: (paneId: string, path: string, basename: string, cwd?: string) => void;
  onOpenInPrimary: (sessionId: string, workspaceId?: string) => void;
  onLeafDragOver: (event: ReactDragEvent<HTMLElement>, paneId: string) => void;
  onLeafDragLeave: (event: ReactDragEvent<HTMLElement>, paneId: string) => void;
  onLeafDrop: (event: ReactDragEvent<HTMLElement>, paneId: string) => void;
  onTabDragStart: () => void;
  onTabDragEnd: () => void;
  showToast: (message: string) => void;
}

const ZONE_LABEL_KEY: Record<SplitZone, SplitI18nKey> = {
  left: 'zoneLeft',
  right: 'zoneRight',
  top: 'zoneTop',
  bottom: 'zoneBottom',
  center: 'zoneCenter',
};

const PRESET_LABEL_KEY: Record<SplitPreset, SplitI18nKey> = {
  focus: 'presetFocus',
  'grid-2x1': 'mode2x1',
  'grid-1x2': 'mode1x2',
  'grid-3x1': 'mode3x1',
  'layout-1-2': 'mode1Plus2',
  'layout-2-1': 'mode2Plus1',
  'layout-1-over-2': 'mode1Over2',
  'layout-2-over-1': 'mode2Over1',
  'grid-2x2': 'mode2x2',
  pair: 'presetPair',
  studio: 'presetStudio',
  cockpit: 'presetCockpit',
};

const LAYOUT_MODE_CMD_KEY: Record<Exclude<SplitLayoutMode, 'focus'>, SplitI18nKey> = {
  'grid-2x1': 'cmdMode2x1',
  'grid-1x2': 'cmdMode1x2',
  'grid-3x1': 'cmdMode3x1',
  'layout-1-2': 'cmdMode1Plus2',
  'layout-2-1': 'cmdMode2Plus1',
  'layout-1-over-2': 'cmdMode1Over2',
  'layout-2-over-1': 'cmdMode2Over1',
  'grid-2x2': 'cmdMode2x2',
};

function findSnapDropTargetAtPoint(clientX: number, clientY: number): SnapDropHint | null {
  if (typeof document === 'undefined') return null;

  const parseSlot = (element: Element | null): SnapDropHint | null => {
    const slotEl = element?.closest?.<HTMLElement>('.ugs-split-snap-slot[data-snap-mode][data-snap-slot]') ?? null;
    if (!slotEl) return null;
    const mode = slotEl.dataset.snapMode as SplitLayoutMode | undefined;
    const slotIndex = Number(slotEl.dataset.snapSlot);
    if (!mode || !Number.isInteger(slotIndex) || slotIndex < 0) return null;
    return { mode, slotIndex };
  };

  if (typeof document.elementsFromPoint === 'function') {
    const stack = document.elementsFromPoint(clientX, clientY);
    for (const el of stack) {
      const hit = parseSlot(el);
      if (hit) return hit;
    }
  }

  const slots = Array.from(document.querySelectorAll<HTMLElement>('.ugs-split-snap-slot[data-snap-mode][data-snap-slot]'));
  for (const slotEl of slots) {
    const rect = slotEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    if (clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom) {
      return parseSlot(slotEl);
    }
  }

  return null;
}

function detectSplitDropZone(rect: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>, clientX: number, clientY: number): SplitZone {
  if (!rect.width || !rect.height) return 'center';
  const rx = (clientX - rect.left) / rect.width;
  const ry = (clientY - rect.top) / rect.height;
  if (rx < 0.26) return 'left';
  if (rx > 0.74) return 'right';
  if (ry < 0.26) return 'top';
  if (ry > 0.74) return 'bottom';
  return 'center';
}

function findSplitDropTargetAtPoint(clientX: number, clientY: number): { paneId: string; zone: SplitZone } | null {
  if (typeof document === 'undefined') return null;

  const resolveLeaf = (element: Element | null): HTMLElement | null => {
    const leaf = element?.closest?.<HTMLElement>('.ugs-split-leaf[data-pane-id]') ?? null;
    if (!leaf) return null;
    const rect = leaf.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return leaf;
  };

  let targetLeaf: HTMLElement | null = null;
  if (typeof document.elementsFromPoint === 'function') {
    const stack = document.elementsFromPoint(clientX, clientY);
    for (const el of stack) {
      const candidate = resolveLeaf(el);
      if (candidate) {
        targetLeaf = candidate;
        break;
      }
    }
  }

  if (!targetLeaf) {
    const leaves = Array.from(document.querySelectorAll<HTMLElement>('.ugs-split-leaf[data-pane-id]'));
    for (const leaf of leaves) {
      const rect = leaf.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue;
      if (clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom) {
        targetLeaf = leaf;
        break;
      }
    }
  }

  if (!targetLeaf) return null;
  const paneId = targetLeaf.dataset.paneId;
  if (!paneId) return null;
  const zone = detectSplitDropZone(targetLeaf.getBoundingClientRect(), clientX, clientY);
  return { paneId, zone };
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

function zoneToDirection(zone: Exclude<SplitZone, 'center'>): { direction: SplitDirection; before: boolean } {
  if (zone === 'left') return { direction: 'row', before: true };
  if (zone === 'right') return { direction: 'row', before: false };
  if (zone === 'top') return { direction: 'col', before: true };
  return { direction: 'col', before: false };
}

function splitTabTitle(tab: SplitTab, ctx: Pick<SplitTreeContext, 't' | 'primaryTitle' | 'locale' | 'sessionTitles'>): string {
  if (tab.kind === 'primary') return ctx.primaryTitle || ctx.t('surfacePrimary');
  if (tab.kind === 'session') {
    return ctx.sessionTitles[tab.sessionId ?? ''] || tab.title?.trim() || ctx.t('surfaceSession');
  }
  if (tab.kind === 'browser') {
    const source: BrowserPreviewTab = { id: tab.id, expanded: true, url: tab.url, title: tab.title };
    const label = browserTabLabel(source);
    return label || ctx.t('surfaceBrowser');
  }
  if (tab.kind === 'review') return ctx.t('surfaceReview');
  if (tab.kind === 'swarm') return ctx.t('surfaceSwarm');
  if (tab.kind === 'scratch') return ctx.t('surfaceScratch');
  if (tab.kind === 'job-log') return ctx.t('surfaceJobLog');
  if (tab.kind === 'file') return tab.file?.basename || tab.title || ctx.t('surfaceFile');
  return ctx.t('surfaceEmpty');
}

function SplitNodeView({ node, ctx, hiddenByZoom = false }: {
  node: SplitNode;
  ctx: SplitTreeContext;
  hiddenByZoom?: boolean;
}) {
  if (node.type === 'branch') {
    return <SplitBranchView node={node} ctx={ctx} hiddenByZoom={hiddenByZoom} />;
  }
  return <SplitLeafView leaf={node} ctx={ctx} hiddenByZoom={hiddenByZoom} />;
}

function SplitBranchView({ node, ctx, hiddenByZoom }: {
  node: SplitBranch;
  ctx: SplitTreeContext;
  hiddenByZoom: boolean;
}) {
  const [previewRatio, setPreviewRatio] = useState<number | null>(null);
  const zoomedId = hiddenByZoom ? null : ctx.state.zoomedPaneId;
  const zoomInFirst = zoomedId ? containsPane(node.first, zoomedId) : false;
  const zoomInSecond = zoomedId && !zoomInFirst ? containsPane(node.second, zoomedId) : false;
  const zoomed = Boolean(zoomedId && (zoomInFirst || zoomInSecond));

  if (zoomed) {
    const showFirst = zoomInFirst;
    return <div className={`ugs-split-branch ugs-split-branch--${node.direction}`} data-branch-id={node.id}>
      <div className="ugs-split-slot" data-zoom-hidden={showFirst ? undefined : 'true'}
        style={showFirst ? { flex: '1 1 0%' } : undefined}>
        <SplitNodeView node={node.first} ctx={ctx} hiddenByZoom={!showFirst} />
      </div>
      <div className="ugs-split-slot" data-zoom-hidden={showFirst ? 'true' : undefined}
        style={!showFirst ? { flex: '1 1 0%' } : undefined}>
        <SplitNodeView node={node.second} ctx={ctx} hiddenByZoom={showFirst} />
      </div>
    </div>;
  }

  const ratio = previewRatio ?? node.ratio;
  return <div className={`ugs-split-branch ugs-split-branch--${node.direction}`} data-branch-id={node.id}>
    <div className="ugs-split-slot" style={{ flex: `${ratio} 1 0%` }}>
      <SplitNodeView node={node.first} ctx={ctx} hiddenByZoom={hiddenByZoom} />
    </div>
    {!hiddenByZoom && <SplitHandle
      direction={node.direction}
      ratio={ratio}
      title={ctx.t('equalizeTip')}
      onPreview={setPreviewRatio}
      onCommit={(next) => {
        setPreviewRatio(null);
        ctx.onRatio(node.id, next);
      }}
      onReset={() => {
        setPreviewRatio(null);
        ctx.onRatio(node.id, 0.5);
        ctx.showToast(ctx.t('equalized'));
      }}
    />}
    <div className="ugs-split-slot" style={{ flex: `${1 - ratio} 1 0%` }}>
      <SplitNodeView node={node.second} ctx={ctx} hiddenByZoom={hiddenByZoom} />
    </div>
  </div>;
}

function SplitHandle({ direction, ratio, title, onPreview, onCommit, onReset }: {
  direction: SplitDirection;
  ratio: number;
  title: string;
  onPreview: (ratio: number) => void;
  onCommit: (ratio: number) => void;
  onReset: () => void;
}) {
  const cleanupRef = useRef<(() => void) | null>(null);
  const [dragging, setDragging] = useState(false);
  useEffect(() => () => cleanupRef.current?.(), []);
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const handleEl = event.currentTarget;
    const pointerId = event.pointerId;
    const branchEl = handleEl.parentElement;
    if (!branchEl) return;
    const rect = branchEl.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    let last = ratio;
    setDragging(true);
    const root = document.documentElement;
    root.classList.add('ugs-split-resizing');
    root.dataset.splitResize = direction;
    setBrowserOverlayOpen('split-resize', true);
    // Capture the pointer so dragging keeps streaming moves when the cursor
    // crosses embedded iframes (browser / quick chat previews).
    try { handleEl.setPointerCapture(pointerId); } catch { /* capture unavailable */ }
    const onMove = (moveEvent: PointerEvent) => {
      const isRow = direction === 'row';
      const position = isRow
        ? (moveEvent.clientX - rect.left) / rect.width
        : (moveEvent.clientY - rect.top) / rect.height;
      last = clampSplitRatio(position);
      onPreview(last);
    };
    const finish = () => {
      cleanup();
      onCommit(last);
    };
    const cleanup = () => {
      try {
        if (handleEl.hasPointerCapture(pointerId)) handleEl.releasePointerCapture(pointerId);
      } catch { /* ignore */ }
      root.classList.remove('ugs-split-resizing');
      delete root.dataset.splitResize;
      setBrowserOverlayOpen('split-resize', false);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      window.removeEventListener('blur', finish);
      cleanupRef.current = null;
      setDragging(false);
    };
    cleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
    window.addEventListener('blur', finish);
  };
  return <div
    className="ugs-split-handle"
    data-direction={direction}
    data-dragging={dragging ? 'true' : undefined}
    role="separator"
    aria-orientation={direction === 'row' ? 'vertical' : 'horizontal'}
    title={title}
    onPointerDown={onPointerDown}
    onDoubleClick={(event) => {
      event.preventDefault();
      onReset();
    }}
  >
    <span className="ugs-split-handle-grip" aria-hidden="true" />
  </div>;
}

function SplitDropOverlay({ zone, label, t }: { zone: SplitZone; label?: string; t: SplitTranslate }) {
  return <div className="ugs-split-drop-overlay" aria-hidden="true">
    <div className="ugs-split-drop-preview" data-zone={zone}>
      <span>{label ? `${t(ZONE_LABEL_KEY[zone])} · ${label}` : t(ZONE_LABEL_KEY[zone])}</span>
    </div>
  </div>;
}

function SessionTabStatusDot({ tab }: { tab: SplitTab }) {
  const live = useStore((s) => tab.sessionId
    ? sessionLiveStatus({ workspaceId: tab.workspaceId ?? null, sessionId: tab.sessionId }, s)
    : null);
  if (!live) return null;
  return <span className="ugs-split-tab-status" data-live={live === 'waiting' ? 'waiting' : 'running'} aria-hidden="true" />;
}

function leafIsEmptyPlaceholder(state: SplitState, paneId: string): boolean {
  const leaf = findLeaf(state.root, paneId);
  return Boolean(leaf && leaf.tabs.length === 1 && leaf.tabs[0]?.kind === 'empty');
}

function findSessionTabLocation(state: SplitState, sessionId: string): { paneId: string; tabId: string } | null {
  for (const leaf of collectLeaves(state.root)) {
    const found = leaf.tabs.find((tab) => tab.kind === 'session' && tab.sessionId === sessionId);
    if (found) return { paneId: leaf.id, tabId: found.id };
  }
  return null;
}

function SplitLeafView({ leaf, ctx, hiddenByZoom }: {
  leaf: SplitLeaf;
  ctx: SplitTreeContext;
  hiddenByZoom: boolean;
}) {
  const focused = ctx.state.focusedPaneId === leaf.id;
  const zoomed = ctx.state.zoomedPaneId === leaf.id;
  const activeTabId = leaf.activeTabId ?? leaf.tabs[0]?.id ?? null;
  const [visitedTabs, setVisitedTabs] = useState<Set<string>>(() => new Set(
    leaf.tabs
      .filter((tab) => tab.kind === 'primary' || tab.kind === 'browser' || tab.id === activeTabId)
      .map((tab) => tab.id),
  ));
  useEffect(() => {
    setVisitedTabs(new Set(
      leaf.tabs
        .filter((tab) => tab.kind === 'primary' || tab.kind === 'browser' || tab.id === activeTabId)
        .map((tab) => tab.id),
    ));
    // Reset only when the leaf identity itself changes (workspace/preset swap).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leaf.id]);
  useEffect(() => {
    if (!activeTabId) return;
    setVisitedTabs((previous) => previous.has(activeTabId) ? previous : new Set(previous).add(activeTabId));
  }, [activeTabId]);
  const showHeader = !(ctx.isDefaultSingle && leaf.tabs.length === 1 && leaf.tabs[0]?.kind === 'primary');
  const canCloseTab = !(leaf.tabs.length === 1 && ctx.leafCount === 1);
  const dropHint = ctx.dropHint?.paneId === leaf.id ? ctx.dropHint : null;
  const [layoutMenuOpen, setLayoutMenuOpen] = useState(false);
  const layoutBtnRef = useRef<HTMLButtonElement>(null);

  return <article
    className="ugs-split-leaf"
    data-pane-id={leaf.id}
    data-focused={focused ? 'true' : 'false'}
    data-zoomed={zoomed ? 'true' : 'false'}
    data-chrome={showHeader ? 'true' : 'false'}
    onPointerDownCapture={() => ctx.onFocusPane(leaf.id)}
    onDragOver={(event) => ctx.onLeafDragOver(event, leaf.id)}
    onDragLeave={(event) => ctx.onLeafDragLeave(event, leaf.id)}
    onDrop={(event) => ctx.onLeafDrop(event, leaf.id)}
  >
    {showHeader && <header className="ugs-split-pane-header">
      <div className="ugs-split-tabs" role="tablist" aria-label={ctx.t('panesAria')}>
        {leaf.tabs.map((tab) => {
          const label = splitTabTitle(tab, ctx);
          const active = tab.id === activeTabId;
          const draggable = tab.kind !== 'empty';
          return <div
            key={tab.id}
            role="tab"
            tabIndex={active ? 0 : -1}
            aria-selected={active}
            className="ugs-split-tab"
            data-active={active ? 'true' : 'false'}
            data-kind={tab.kind}
            data-tab-id={tab.id}
            title={draggable ? ctx.t('dragTabAria', { title: label }) : label}
            onPointerDown={(event) => {
              if (!draggable) return;
              if (event.target instanceof HTMLElement && event.target.closest('.ugs-split-tab-close')) return;
              beginPointerSplitDrag(
                event,
                { kind: 'tab', paneId: leaf.id, tabId: tab.id, title: label },
                { label },
              );
            }}
            onClick={() => ctx.onActivateTab(leaf.id, tab.id)}
            onKeyDown={(event) => {
              if (event.target !== event.currentTarget) return;
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                ctx.onActivateTab(leaf.id, tab.id);
              }
            }}
            onDragStart={(event) => {
              if (!draggable) {
                event.preventDefault();
                return;
              }
              setSplitDragData(event.dataTransfer, { kind: 'tab', paneId: leaf.id, tabId: tab.id });
              ctx.onTabDragStart();
            }}
            onDragEnd={() => ctx.onTabDragEnd()}
          >
            <span className="ugs-split-tab-icon" aria-hidden="true">{splitSurfaceIcon(tab.kind)}</span>
            {tab.kind === 'primary' && ctx.primaryLive && (
              <span className="ugs-split-tab-status" data-live={ctx.primaryLive === 'waiting' ? 'waiting' : 'running'} aria-hidden="true" />
            )}
            {tab.kind === 'session' && <SessionTabStatusDot tab={tab} />}
            <span className="ugs-split-tab-label">{label}</span>
            {canCloseTab && (
              <button
                type="button"
                className="ugs-split-tab-close"
                aria-label={`${ctx.t('closeTab')}：${label}`}
                title={ctx.t('closeTab')}
                onClick={(event) => {
                  event.stopPropagation();
                  ctx.onCloseTab(leaf.id, tab.id);
                }}
              >
                <X size={11} />
              </button>
            )}
          </div>;
        })}
      </div>
      <div className="ugs-split-pane-actions">
        <button type="button" className="ugs-split-pane-action" title={ctx.t('addTab')} aria-label={ctx.t('addTab')}
          onClick={(event) => { event.stopPropagation(); ctx.onAddEmptyTab(leaf.id); }}>
          <Plus size={13} />
        </button>
        <button type="button" className="ugs-split-pane-action" title={ctx.t('splitRightTip')} aria-label={ctx.t('splitRight')}
          onClick={(event) => { event.stopPropagation(); ctx.onSplitPane(leaf.id, 'row'); }}>
          <Columns2 size={13} />
        </button>
        <button type="button" className="ugs-split-pane-action" title={ctx.t('splitDownTip')} aria-label={ctx.t('splitDown')}
          onClick={(event) => { event.stopPropagation(); ctx.onSplitPane(leaf.id, 'col'); }}>
          <Rows2 size={13} />
        </button>
        <button
          ref={layoutBtnRef}
          type="button"
          className="ugs-split-pane-action"
          data-active={layoutMenuOpen ? 'true' : undefined}
          title={ctx.t('layoutPickerTip')}
          aria-label={ctx.t('layoutPickerTitle')}
          aria-haspopup="dialog"
          aria-expanded={layoutMenuOpen}
          onClick={(event) => {
            event.stopPropagation();
            setLayoutMenuOpen((open) => !open);
          }}
        >
          <LayoutGrid size={13} />
        </button>
        <SplitLayoutPopover
          open={layoutMenuOpen}
          anchorEl={layoutBtnRef.current}
          currentPreset={ctx.state.preset}
          leafCount={ctx.leafCount}
          isDefaultSingle={ctx.isDefaultSingle}
          t={ctx.t}
          onSelect={ctx.onSelectLayoutMode}
          onEqualize={ctx.onEqualize}
          onClose={() => setLayoutMenuOpen(false)}
        />
        {ctx.leafCount > 1 && (
          <button type="button" className="ugs-split-pane-action" data-active={zoomed ? 'true' : undefined}
            title={zoomed ? ctx.t('restoreZoomTip') : ctx.t('zoomPane')}
            aria-label={zoomed ? ctx.t('restoreZoomTip') : ctx.t('zoomPane')}
            onClick={(event) => { event.stopPropagation(); ctx.onToggleZoom(leaf.id); }}>
            {zoomed ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
          </button>
        )}
        <button type="button" className="ugs-split-pane-action ugs-split-pane-action--danger" title={ctx.t('closePane')} aria-label={ctx.t('closePane')}
          onClick={(event) => { event.stopPropagation(); ctx.onClosePane(leaf.id); }}>
          <X size={13} />
        </button>
      </div>
    </header>}
    <div className="ugs-split-pane-body">
      {leaf.tabs.map((tab) => {
        const tabActive = tab.id === activeTabId;
        const surfaceActive = tabActive && !hiddenByZoom;
        const shouldMount = tabActive || tab.kind === 'primary' || tab.kind === 'browser' || visitedTabs.has(tab.id);
        return <div key={tab.id} className="ugs-split-tab-panel" hidden={!tabActive} data-kind={tab.kind}>
          {shouldMount && <SplitSurface
            tab={tab}
            paneId={leaf.id}
            active={surfaceActive}
            locale={ctx.locale}
            t={ctx.t}
            workspacePath={ctx.workspacePath}
            chatSessionKey={ctx.chatSessionKey}
            selection={ctx.selection}
            renderPrimary={ctx.renderPrimary}
            onOpenSurface={ctx.onOpenSurface}
            onPickFile={ctx.onPickFile}
            onOpenFile={ctx.onOpenFile}
            onOpenInPrimary={ctx.onOpenInPrimary}
            onCloseTab={() => ctx.onCloseTab(leaf.id, tab.id)}
          />}
        </div>;
      })}
    </div>
    {dropHint && <SplitDropOverlay zone={dropHint.zone} label={dropHint.label} t={ctx.t} />}
  </article>;
}

export default function SplitWorkspace({ renderPrimary }: {
  renderPrimary: (active: boolean) => ReactNode;
}) {
  const locale = useStore((state) => state.locale);
  const t = useMemo(() => splitTranslator(locale), [locale]);
  const { setSurface } = useMainSurface();
  const workspaceId = useStore((state) => state.activeWorkspaceId);
  const composerWorkspace = useStore((state) => state.composer.workspace);
  const workspaces = useStore((state) => state.workspaces);
  const activeSessionId = useStore((state) => state.activeSessionId);
  const sessions = useStore((state) => state.sessions);
  const liveStatus = useStore((state) => activeSessionId
    ? sessionLiveStatus({ workspaceId: workspaceId ?? '', sessionId: activeSessionId }, state)
    : null);
  const workspaceKey = workspaceId || composerWorkspace || 'default';
  const workspacePath = useMemo(() => {
    const active = workspaces.find((workspace) => workspace.id === workspaceId)?.path?.trim();
    return composerWorkspace.trim() || active || '';
  }, [workspaceId, workspaces, composerWorkspace]);
  const chatSessionKey = `${workspaceId ?? ''}:${activeSessionId ?? ''}`;
  const selection = getExplicitActiveGatewaySelection() ?? undefined;
  const primaryTitle = sessions.find((session) => session.id === activeSessionId)?.title?.trim() || '';
  const sessionTitles = useMemo(() => {
    const map: Record<string, string> = {};
    for (const session of sessions) {
      if (session.title) map[session.id] = session.title;
    }
    return map;
  }, [sessions]);

  const [state, setState] = useState<SplitState>(() => loadSplitState(workspaceKey));
  const stateRef = useRef(state);
  stateRef.current = state;
  const workspacePathRef = useRef(workspacePath);
  workspacePathRef.current = workspacePath;
  const lastWorkspaceKeyRef = useRef(workspaceKey);
  const skipPersistRef = useRef(false);

  useEffect(() => {
    if (lastWorkspaceKeyRef.current === workspaceKey) return;
    lastWorkspaceKeyRef.current = workspaceKey;
    const current = stateRef.current;
    const next = loadSplitState(workspaceKey);
    // The default single-pane layout is shared by every workspace: keep the
    // mounted primary surface alive (no DOM/WebView remount) when both sides are
    // the untouched default.
    if (isDefaultSinglePane(current) && isDefaultSinglePane(next)) {
      saveSplitState(workspaceKey, current);
      return;
    }
    skipPersistRef.current = true;
    setState(next);
  }, [workspaceKey]);

  useEffect(() => {
    if (lastWorkspaceKeyRef.current !== workspaceKey) return;
    if (skipPersistRef.current) {
      skipPersistRef.current = false;
      return;
    }
    saveSplitState(workspaceKey, state);
  }, [state, workspaceKey]);

  const update = useCallback((updater: (current: SplitState) => SplitState) => {
    setState((current) => {
      const next = updater(current);
      return next === current ? current : next;
    });
  }, []);

  const [dropHint, setDropHint] = useState<DropHint | null>(null);
  const [snapHint, setSnapHint] = useState<SnapDropHint | null>(null);
  const [html5SplitDragging, setHtml5SplitDragging] = useState(false);
  const [pointerDrag, setPointerDrag] = useState<SplitPointerDragState | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<number | undefined>(undefined);
  const showToast = useCallback((message: string) => {
    setToast(message);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2400);
  }, []);
  useEffect(() => () => window.clearTimeout(toastTimer.current), []);

  const [paletteOpen, setPaletteOpen] = useState(false);
  const paletteOpenRef = useRef(paletteOpen);
  paletteOpenRef.current = paletteOpen;

  // Keep embedded browser store entries in sync with the tree, and close
  // entries whose tree tab was removed.
  const browserIds = useMemo(() => collectBrowserTabIds(state.root), [state.root]);
  const browserIdsKey = browserIds.join('\u0000');
  useEffect(() => {
    const previews = useFilePreviewTabs.getState();
    const used = new Set(browserIdsKey ? browserIdsKey.split('\u0000') : []);
    for (const tab of previews.browserTabs) {
      if (tab.embedded && !used.has(tab.id)) previews.closeBrowser(tab.id);
    }
  }, [browserIdsKey]);

  useEffect(() => {
    return useFilePreviewTabs.subscribe((previews, previous) => {
      if (previews.browserTabs === previous.browserTabs) return;
      const embedded = previews.browserTabs.filter((tab) => tab.embedded);
      if (embedded.length === 0) return;
      update((current) => {
        let next = current;
        for (const browser of embedded) {
          const existing = findTab(next.root, browser.id);
          if (!existing || existing.tab.kind !== 'browser') continue;
          const patch: Partial<Omit<SplitTab, 'id'>> = {};
          if (browser.url && browser.url !== existing.tab.url) patch.url = browser.url;
          const title = browser.title?.trim();
          if (title && title !== existing.tab.title) patch.title = title;
          if (Object.keys(patch).length > 0) next = updateTab(next, browser.id, patch);
        }
        return next;
      });
    });
  }, [update]);

  const isDefaultSingle = isDefaultSinglePane(state);
  const leaves = collectLeaves(state.root);
  const leafCount = leaves.length;

  const focusPaneById = useCallback((paneId: string) => {
    update((current) => focusPane(current, paneId));
  }, [update]);

  const openFileTabInPane = useCallback((paneId: string, path: string, basename: string, cwd?: string) => {
    const tab = makeSplitTab('file', {
      title: basename,
      file: { path, basename, cwd: cwd?.trim() || workspacePathRef.current || undefined },
    });
    update((current) => addTab(current, paneId, tab));
  }, [update]);

  const pickFileForPane = useCallback(async (paneId: string) => {
    if (!tauriAvailable()) {
      showToast(splitTranslator(useStore.getState().locale)('fileUnavailable'));
      return;
    }
    const translate = splitTranslator(useStore.getState().locale);
    try {
      const { open } = await import('@tauri-apps/plugin-dialog');
      const picked = await open({ multiple: false, directory: false, title: translate('chooseFile') });
      if (typeof picked !== 'string' || !picked.trim()) return;
      const path = picked.trim();
      const basename = path.split(/[\\/]/).filter(Boolean).pop() || path;
      openFileTabInPane(paneId, path, basename, workspacePathRef.current || undefined);
    } catch (reason) {
      showToast(translate('fileOpenFailed', { message: reason instanceof Error ? reason.message : String(reason) }));
    }
  }, [openFileTabInPane, showToast]);

  const openSurfaceInPane = useCallback((paneId: string, kind: SplitSurfaceKind) => {
    if (kind === 'file') {
      void pickFileForPane(paneId);
      return;
    }
    if (kind === 'primary') {
      const current = stateRef.current;
      const existing = findFirstTabOfKind(current.root, 'primary');
      if (existing) {
        update((next) => {
          const targetLeaf = findLeaf(next.root, paneId);
          let updated = next;
          if (targetLeaf && targetLeaf.id !== existing.paneId &&
            targetLeaf.tabs.length === 1 && targetLeaf.tabs[0]?.kind === 'empty') {
            updated = closePane(updated, targetLeaf.id);
          }
          return focusPane(activateTab(updated, existing.paneId, existing.tab.id), existing.paneId);
        });
        return;
      }
    }
    const tab = makeSplitTab(kind);
    update((current) => addTab(current, paneId, tab));
  }, [pickFileForPane, update]);

  const addEmptyTabToPane = useCallback((paneId: string) => {
    const tab = makeSplitTab('empty');
    update((current) => addTab(current, paneId, tab, { replaceEmpty: false }));
  }, [update]);

  const splitPaneById = useCallback((paneId: string, direction: SplitDirection) => {
    update((current) => splitPane(current, paneId, direction));
  }, [update]);

  const splitFocused = useCallback((direction: SplitDirection) => {
    update((current) => splitPane(current, current.focusedPaneId, direction));
  }, [update]);

  const applyPresetLayout = useCallback((preset: SplitPreset) => {
    update((current) => applyPreset(current, preset));
    showToast(t('presetApplied', { name: t(PRESET_LABEL_KEY[preset]) }));
  }, [showToast, t, update]);

  const selectLayoutMode = useCallback((mode: SplitLayoutMode) => {
    update((current) => arrangeSplitLayout(current, mode));
    showToast(t('presetApplied', { name: t(LAYOUT_MODE_LABEL_KEY[mode]) }));
  }, [showToast, t, update]);

  const equalizeAll = useCallback(() => {
    update((current) => equalizeSplit(current));
    showToast(t('equalized'));
  }, [showToast, t, update]);

  useEffect(() => {
    useSplitLayoutBridge.getState().sync({
      currentPreset: state.preset,
      leafCount,
      isDefaultSingle,
      selectMode: selectLayoutMode,
      equalize: equalizeAll,
    });
  }, [equalizeAll, isDefaultSingle, leafCount, selectLayoutMode, state.preset]);

  useEffect(() => () => {
    useSplitLayoutBridge.getState().clear();
  }, []);

  const restoreZoom = useCallback(() => {
    update((current) => zoomPane(current, null));
  }, [update]);

  const closeTabById = useCallback((paneId: string, tabId: string) => {
    update((current) => closeTab(current, paneId, tabId));
  }, [update]);

  const closePaneById = useCallback((paneId: string) => {
    update((current) => closePane(current, paneId));
  }, [update]);

  const activateTabById = useCallback((paneId: string, tabId: string) => {
    update((current) => activateTab(current, paneId, tabId));
  }, [update]);

  const toggleZoomById = useCallback((paneId: string) => {
    const current = stateRef.current;
    if (collectLeaves(current.root).length <= 1) return;
    update((next) => toggleZoomPane(next, paneId));
  }, [update]);

  const setRatioById = useCallback((branchId: string, ratio: number) => {
    update((current) => setBranchRatio(current, branchId, ratio));
  }, [update]);

  const tabDragStart = useCallback(() => {
    document.documentElement.classList.add('ugs-split-dragging');
    setBrowserOverlayOpen('split-drag', true);
    setHtml5SplitDragging(true);
  }, []);
  const tabDragEnd = useCallback(() => {
    clearSplitDragData();
    document.documentElement.classList.remove('ugs-split-dragging');
    setBrowserOverlayOpen('split-drag', false);
    setHtml5SplitDragging(false);
    setDropHint(null);
    setSnapHint(null);
  }, []);

  useEffect(() => {
    const start = (event: DragEvent) => {
      const dataTransfer = event.dataTransfer;
      if (!dataTransfer) return;
      if (hasSplitDragData(dataTransfer)) {
        document.documentElement.classList.add('ugs-split-dragging');
        setBrowserOverlayOpen('split-drag', true);
        setHtml5SplitDragging(true);
      } else if (hasProjectFileDragData(dataTransfer)) {
        setBrowserOverlayOpen('split-drag', true);
      }
    };
    const end = () => {
      clearSplitDragData();
      document.documentElement.classList.remove('ugs-split-dragging');
      setBrowserOverlayOpen('split-drag', false);
      setHtml5SplitDragging(false);
      setDropHint(null);
      setSnapHint(null);
    };
    window.addEventListener('dragstart', start);
    window.addEventListener('dragend', end);
    window.addEventListener('drop', end);
    return () => {
      window.removeEventListener('dragstart', start);
      window.removeEventListener('dragend', end);
      window.removeEventListener('drop', end);
      document.documentElement.classList.remove('ugs-split-dragging');
      setBrowserOverlayOpen('split-drag', false);
    };
  }, []);

  const handleTabDrop = useCallback((targetPaneId: string, zone: SplitZone, sourcePaneId: string, tabId: string) => {
    if (zone === 'center') {
      update((current) => moveTab(current, sourcePaneId, tabId, targetPaneId));
      return;
    }
    const { direction, before } = zoneToDirection(zone);
    update((current) => moveTabToNewPane(current, sourcePaneId, tabId, targetPaneId, direction, before));
  }, [update]);

  const handleProjectFileDrop = useCallback((paneId: string, zone: SplitZone, paths: string[]) => {
    const cwd = workspacePathRef.current || undefined;
    const tabs = paths.map((rawPath) => {
      const path = rawPath.trim();
      const basename = path.split(/[\\/]/).filter(Boolean).pop() || path;
      return makeSplitTab('file', { title: basename, file: { path, basename, cwd } });
    }).filter((tab) => tab.file?.path);
    if (tabs.length === 0) return;
    if (zone === 'center') {
      update((current) => {
        let next = current;
        for (const tab of tabs) next = addTab(next, paneId, tab);
        return next;
      });
      return;
    }
    const { direction, before } = zoneToDirection(zone);
    update((current) => splitPane(current, paneId, direction, tabs, before));
  }, [update]);

  const handleSessionDrop = useCallback((paneId: string, zone: SplitZone, sessionId: string, workspaceIdHint?: string, title?: string) => {
    if (!sessionId) return;
    const storeState = useStore.getState();
    const summary = storeState.sessions.find((item) => item.id === sessionId);
    const resolvedWs = workspaceIdHint || summary?.workspaceId || undefined;
    const cleanTitle = title?.trim() || summary?.title?.trim() || undefined;
    const snapshot = stateRef.current;
    if (!findLeaf(snapshot.root, paneId)) return;
    const existing = findSessionTabLocation(snapshot, sessionId);
    const targetPureEmpty = leafIsEmptyPlaceholder(snapshot, paneId);
    const merge = zone === 'center' || targetPureEmpty;
    const makeSessionTab = () => makeSplitTab('session', {
      sessionId,
      ...(resolvedWs ? { workspaceId: resolvedWs } : {}),
      ...(cleanTitle ? { title: cleanTitle } : {}),
    });

    update((current) => {
      if (merge) {
        if (existing && existing.paneId === paneId) {
          return focusPane(activateTab(current, paneId, existing.tabId), paneId);
        }
        if (existing) return moveTab(current, existing.paneId, existing.tabId, paneId);
        return addTab(current, paneId, makeSessionTab());
      }
      const edge = zone as Exclude<SplitZone, 'center'>;
      const { direction, before } = zoneToDirection(edge);
      if (existing) {
        if (existing.paneId === paneId) {
          const leaf = findLeaf(current.root, paneId);
          if (!leaf || leaf.tabs.length <= 1) {
            return splitPane(current, paneId, direction, [makeSessionTab()], before);
          }
        }
        return moveTabToNewPane(current, existing.paneId, existing.tabId, paneId, direction, before);
      }
      return splitPane(current, paneId, direction, [makeSessionTab()], before);
    });
    showToast(t(merge ? 'sessionDropMerge' : 'sessionDropSplit', { title: cleanTitle || t('surfaceSession') }));
  }, [showToast, t, update]);

  const handleSnapSlotDropPayload = useCallback((
    mode: SplitLayoutMode,
    slotIndex: number,
    payload: { kind: 'tab'; paneId: string; tabId: string; title?: string }
      | { kind: 'session'; sessionId: string; workspaceId?: string; title?: string },
  ) => {
    if (payload.kind === 'tab') {
      update((current) => dropTabIntoLayoutSlot(current, mode, slotIndex, {
        type: 'existing-tab',
        sourcePaneId: payload.paneId,
        tabId: payload.tabId,
      }));
      showToast(t('presetApplied', { name: t(LAYOUT_MODE_LABEL_KEY[mode]) }));
      return;
    }
    if (!payload.sessionId) return;
    const storeState = useStore.getState();
    const summary = storeState.sessions.find((item) => item.id === payload.sessionId);
    const resolvedWs = payload.workspaceId || summary?.workspaceId || undefined;
    const cleanTitle = payload.title?.trim() || summary?.title?.trim() || undefined;

    update((current) => {
      const existing = findSessionTabLocation(current, payload.sessionId);
      if (existing) {
        return dropTabIntoLayoutSlot(current, mode, slotIndex, {
          type: 'existing-tab',
          sourcePaneId: existing.paneId,
          tabId: existing.tabId,
        });
      }
      const tab = makeSplitTab('session', {
        sessionId: payload.sessionId,
        ...(resolvedWs ? { workspaceId: resolvedWs } : {}),
        ...(cleanTitle ? { title: cleanTitle } : {}),
      });
      return dropTabIntoLayoutSlot(current, mode, slotIndex, { type: 'new-tab', tab });
    });
    showToast(t('snapApplied', {
      name: t(LAYOUT_MODE_LABEL_KEY[mode]),
      title: cleanTitle || t('surfaceSession'),
    }));
  }, [showToast, t, update]);

  const handleSnapSlotDragOver = useCallback((
    event: ReactDragEvent<HTMLDivElement>,
    mode: SplitLayoutMode,
    slotIndex: number,
  ) => {
    if (!hasSplitDragData(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    try { event.dataTransfer.dropEffect = 'move'; } catch { /* restricted */ }
    setDropHint(null);
    setSnapHint((previous) => previous?.mode === mode && previous.slotIndex === slotIndex
      ? previous
      : { mode, slotIndex });
  }, []);

  const handleSnapSlotHtml5Drop = useCallback((
    event: ReactDragEvent<HTMLDivElement>,
    mode: SplitLayoutMode,
    slotIndex: number,
  ) => {
    if (!hasSplitDragData(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    const payload = readSplitDragPayload(event.dataTransfer);
    clearSplitDragData();
    setHtml5SplitDragging(false);
    setDropHint(null);
    setSnapHint(null);
    document.documentElement.classList.remove('ugs-split-dragging');
    setBrowserOverlayOpen('split-drag', false);
    if (!payload) return;
    handleSnapSlotDropPayload(mode, slotIndex, payload);
  }, [handleSnapSlotDropPayload]);

  const handleLeafDragOver = useCallback((event: ReactDragEvent<HTMLElement>, paneId: string) => {
    if (event.defaultPrevented) return;
    const dataTransfer = event.dataTransfer;
    const isSplit = hasSplitDragData(dataTransfer);
    const isFile = !isSplit && hasProjectFileDragData(dataTransfer);
    if (!isSplit && !isFile) return;
    event.preventDefault();
    if (isFile) {
      try { dataTransfer.dropEffect = 'copy'; } catch { /* restricted */ }
      setProjectFileDragAccepted(true);
    } else {
      try { dataTransfer.dropEffect = 'move'; } catch { /* restricted */ }
    }
    setBrowserOverlayOpen('split-drag', true);
    const payload = isSplit ? getSplitDragPayload() : null;
    const label = payload?.kind === 'session' ? payload.title?.trim() || undefined : undefined;
    const zone = detectSplitDropZone(event.currentTarget.getBoundingClientRect(), event.clientX, event.clientY);
    setDropHint((previous) => previous?.paneId === paneId && previous.zone === zone && previous.label === label
      ? previous
      : { paneId, zone, ...(label ? { label } : {}) });
    setSnapHint((previous) => previous ? null : previous);
  }, []);

  const handleLeafDragLeave = useCallback((event: ReactDragEvent<HTMLElement>, paneId: string) => {
    const related = event.relatedTarget as Node | null;
    if (related && event.currentTarget.contains(related)) return;
    setDropHint((previous) => previous?.paneId === paneId ? null : previous);
  }, []);

  const handleLeafDrop = useCallback((event: ReactDragEvent<HTMLElement>, paneId: string) => {
    if (event.defaultPrevented) return;
    const dataTransfer = event.dataTransfer;
    const splitPayload = hasSplitDragData(dataTransfer) ? readSplitDragPayload(dataTransfer) : null;
    const isFile = !splitPayload && hasProjectFileDragData(dataTransfer);
    if (!splitPayload && !isFile) return;
    event.preventDefault();
    const zone = detectSplitDropZone(event.currentTarget.getBoundingClientRect(), event.clientX, event.clientY);
    const paths = isFile ? projectFilePathsFromDataTransfer(dataTransfer) : [];
    clearSplitDragData();
    if (isFile) {
      clearProjectFileDragData();
      setProjectFileDragAccepted(false);
    }
    setDropHint(null);
    document.documentElement.classList.remove('ugs-split-dragging');
    setBrowserOverlayOpen('split-drag', false);
    if (splitPayload?.kind === 'tab') {
      handleTabDrop(paneId, zone, splitPayload.paneId, splitPayload.tabId);
    } else if (splitPayload?.kind === 'session') {
      handleSessionDrop(paneId, zone, splitPayload.sessionId, splitPayload.workspaceId, splitPayload.title);
    } else if (paths.length > 0) {
      handleProjectFileDrop(paneId, zone, paths);
    }
  }, [handleProjectFileDrop, handleSessionDrop, handleTabDrop]);

  useEffect(() => {
    const syncPointerHint = (dragState: SplitPointerDragState) => {
      const snapTarget = findSnapDropTargetAtPoint(dragState.clientX, dragState.clientY);
      if (snapTarget) {
        setSnapHint((previous) => previous?.mode === snapTarget.mode && previous.slotIndex === snapTarget.slotIndex
          ? previous
          : snapTarget);
        setDropHint((previous) => previous ? null : previous);
        return;
      }
      setSnapHint((previous) => previous ? null : previous);
      const target = findSplitDropTargetAtPoint(dragState.clientX, dragState.clientY);
      if (!target) {
        setDropHint((previous) => previous ? null : previous);
        return;
      }
      const label = dragState.payload.kind === 'session'
        ? dragState.payload.title?.trim() || dragState.label || undefined
        : undefined;
      setDropHint((previous) => previous?.paneId === target.paneId && previous.zone === target.zone && previous.label === label
        ? previous
        : { paneId: target.paneId, zone: target.zone, ...(label ? { label } : {}) });
    };

    const unsubscribe = subscribeSplitPointerDrag((event) => {
      if (event.type === 'start') {
        document.documentElement.classList.add('ugs-split-dragging');
        setBrowserOverlayOpen('split-drag', true);
        setPointerDrag(event.state);
        syncPointerHint(event.state);
        return;
      }
      if (event.type === 'move') {
        setPointerDrag(event.state);
        syncPointerHint(event.state);
        return;
      }
      if (event.type === 'cancel') {
        document.documentElement.classList.remove('ugs-split-dragging');
        setBrowserOverlayOpen('split-drag', false);
        setPointerDrag(null);
        setDropHint(null);
        setSnapHint(null);
        return;
      }
      // drop
      const snapTarget = findSnapDropTargetAtPoint(event.state.clientX, event.state.clientY);
      const target = snapTarget ? null : findSplitDropTargetAtPoint(event.state.clientX, event.state.clientY);
      document.documentElement.classList.remove('ugs-split-dragging');
      setBrowserOverlayOpen('split-drag', false);
      setPointerDrag(null);
      setDropHint(null);
      setSnapHint(null);
      const { payload } = event.state;
      if (snapTarget) {
        handleSnapSlotDropPayload(snapTarget.mode, snapTarget.slotIndex, payload);
        return;
      }
      if (!target) return;
      if (payload.kind === 'tab') {
        handleTabDrop(target.paneId, target.zone, payload.paneId, payload.tabId);
      } else if (payload.kind === 'session') {
        handleSessionDrop(target.paneId, target.zone, payload.sessionId, payload.workspaceId, payload.title);
      }
    });
    return () => {
      unsubscribe();
      document.documentElement.classList.remove('ugs-split-dragging');
      setBrowserOverlayOpen('split-drag', false);
    };
  }, [handleSessionDrop, handleSnapSlotDropPayload, handleTabDrop]);

  const openSessionInPrimary = useCallback((sessionId: string, targetWorkspaceId?: string) => {
    if (!sessionId) return;
    setSurface('chat');
    useStore.getState().selectSession(sessionId, targetWorkspaceId);
    update((current) => {
      const existing = findFirstTabOfKind(current.root, 'primary');
      if (existing) {
        return focusPane(activateTab(current, existing.paneId, existing.tab.id), existing.paneId);
      }
      return addTab(current, current.focusedPaneId, makeSplitTab('primary'));
    });
  }, [setSurface, update]);

  const focusPrimary = useCallback(() => {
    const current = stateRef.current;
    const existing = findFirstTabOfKind(current.root, 'primary');
    if (!existing) {
      update((next) => addTab(next, next.focusedPaneId, makeSplitTab('primary')));
      return;
    }
    update((next) => focusPane(activateTab(next, existing.paneId, existing.tab.id), existing.paneId));
  }, [update]);

  const openTabInFocused = useCallback((kind: SplitSurfaceKind) => {
    update((current) => addTab(current, current.focusedPaneId, makeSplitTab(kind)));
  }, [update]);

  const splitFocusedWith = useCallback((kind: SplitSurfaceKind) => {
    update((current) => splitPane(current, current.focusedPaneId, 'row', [makeSplitTab(kind)]));
  }, [update]);

  const resetLayout = useCallback(() => {
    update((current) => applyPreset(current, 'focus'));
    showToast(t('resetDone'));
  }, [showToast, t, update]);

  const commands = useMemo<SplitCommand[]>(() => {
    const modeCommands: SplitCommand[] = (Object.keys(LAYOUT_MODE_CMD_KEY) as Array<Exclude<SplitLayoutMode, 'focus'>>).map((mode) => ({
      id: `mode-${mode}`,
      name: t(LAYOUT_MODE_CMD_KEY[mode]),
      category: t('paletteCategoryLayout'),
      keywords: LAYOUT_MODE_KEYWORDS[mode],
      icon: <SplitLayoutGlyph mode={mode} width={16} height={12} />,
      run: () => selectLayoutMode(mode),
    }));
    return [
      { id: 'split-right', name: t('cmdSplitRight'), category: t('paletteCategorySplit'), shortcut: 'Ctrl+\\', icon: <Columns2 size={13} />, run: () => splitFocused('row') },
      { id: 'split-down', name: t('cmdSplitDown'), category: t('paletteCategorySplit'), shortcut: 'Ctrl+Shift+\\', icon: <Rows2 size={13} />, run: () => splitFocused('col') },
      { id: 'zoom', name: t('cmdZoom'), category: t('paletteCategoryView'), shortcut: 'Ctrl+Shift+Z', icon: <Maximize2 size={13} />, run: () => toggleZoomById(stateRef.current.focusedPaneId) },
      { id: 'equalize', name: t('cmdEqualize'), category: t('paletteCategoryLayout'), icon: <Equal size={13} />, run: equalizeAll },
      { id: 'reset', name: t('cmdReset'), category: t('paletteCategoryLayout'), keywords: LAYOUT_MODE_KEYWORDS.focus, icon: <SplitLayoutGlyph mode="focus" width={16} height={12} />, run: resetLayout },
      ...modeCommands,
      { id: 'preset-focus', name: t('cmdPresetFocus'), category: t('paletteCategoryPreset'), keywords: LAYOUT_MODE_KEYWORDS.focus, icon: <Maximize2 size={13} />, run: () => applyPresetLayout('focus') },
      { id: 'preset-pair', name: t('cmdPresetPair'), category: t('paletteCategoryPreset'), icon: <Columns2 size={13} />, run: () => applyPresetLayout('pair') },
      { id: 'preset-studio', name: t('cmdPresetStudio'), category: t('paletteCategoryPreset'), icon: <LayoutGrid size={13} />, run: () => applyPresetLayout('studio') },
      { id: 'preset-cockpit', name: t('cmdPresetCockpit'), category: t('paletteCategoryPreset'), icon: <Grid2X2 size={13} />, run: () => applyPresetLayout('cockpit') },
      { id: 'focus-primary', name: t('cmdFocusPrimary'), category: t('paletteCategoryAgent'), icon: <MessageSquare size={13} />, run: focusPrimary },
      { id: 'open-browser', name: t('cmdOpenBrowser'), category: t('paletteCategoryNew'), icon: <Globe2 size={13} />, run: () => splitFocusedWith('browser') },
      { id: 'open-review', name: t('cmdOpenReview'), category: t('paletteCategoryNew'), icon: <FileDiff size={13} />, run: () => splitFocusedWith('review') },
      { id: 'open-swarm', name: t('cmdOpenSwarm'), category: t('paletteCategoryNew'), icon: <Network size={13} />, run: () => splitFocusedWith('swarm') },
      { id: 'open-scratch', name: t('cmdOpenScratch'), category: t('paletteCategoryNew'), icon: <Sparkles size={13} />, run: () => splitFocusedWith('scratch') },
      { id: 'open-joblog', name: t('cmdOpenJobLog'), category: t('paletteCategoryNew'), icon: <Terminal size={13} />, run: () => splitFocusedWith('job-log') },
      { id: 'new-browser', name: t('cmdNewBrowser'), category: t('paletteCategoryNew'), icon: <Globe2 size={13} />, run: () => openTabInFocused('browser') },
      { id: 'new-review', name: t('cmdNewReview'), category: t('paletteCategoryNew'), icon: <FileDiff size={13} />, run: () => openTabInFocused('review') },
      { id: 'new-scratch', name: t('cmdNewScratch'), category: t('paletteCategoryNew'), icon: <Sparkles size={13} />, run: () => openTabInFocused('scratch') },
    ];
  }, [applyPresetLayout, equalizeAll, focusPrimary, openTabInFocused, resetLayout, selectLayoutMode, splitFocused, splitFocusedWith, t, toggleZoomById]);

  // Keyboard shortcuts: split, zoom, directional focus, palette, close tab.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const ctrl = event.ctrlKey || event.metaKey;
      if (paletteOpenRef.current) {
        if (event.key === 'Escape') {
          event.preventDefault();
          setPaletteOpen(false);
        } else if (ctrl && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'k') {
          event.preventDefault();
          setPaletteOpen(false);
        }
        return;
      }
      if (ctrl && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'k') {
        if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
        event.preventDefault();
        setPaletteOpen(true);
        return;
      }
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      const editable = isEditableTarget(event.target);
      const isBackslash = event.code === 'Backslash' || event.key === '\\' || event.key === '|';
      if (ctrl && isBackslash) {
        event.preventDefault();
        update((current) => splitPane(current, current.focusedPaneId, event.shiftKey ? 'col' : 'row'));
        return;
      }
      if (ctrl && event.shiftKey && event.key.toLowerCase() === 'z' && !editable) {
        const current = stateRef.current;
        if (collectLeaves(current.root).length <= 1) return;
        event.preventDefault();
        update((next) => toggleZoomPane(next, next.focusedPaneId));
        return;
      }
      if (ctrl && !event.shiftKey && event.key.toLowerCase() === 'w' && !editable) {
        const current = stateRef.current;
        const leaf = findLeaf(current.root, current.focusedPaneId);
        if (!leaf || !leaf.activeTabId) return;
        if (isDefaultSinglePane(current)) return;
        if (leaf.tabs.length === 1 && collectLeaves(current.root).length === 1) return;
        event.preventDefault();
        update((next) => closeTab(next, next.focusedPaneId, leaf.activeTabId!));
        return;
      }
      if (event.altKey && !ctrl && !event.shiftKey && !editable) {
        const direction = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' }[event.key];
        if (!direction) return;
        const current = stateRef.current;
        const leafEls = Array.from(document.querySelectorAll<HTMLElement>('.ugs-split-leaf'));
        const currentEl = leafEls.find((element) => element.dataset.paneId === current.focusedPaneId);
        if (!currentEl) return;
        const currentRect = currentEl.getBoundingClientRect();
        if (!currentRect.width && !currentRect.height) return;
        const currentCenter = { x: currentRect.left + currentRect.width / 2, y: currentRect.top + currentRect.height / 2 };
        let best: { paneId: string; score: number } | null = null;
        for (const element of leafEls) {
          const paneId = element.dataset.paneId;
          if (!paneId || paneId === current.focusedPaneId) continue;
          const rect = element.getBoundingClientRect();
          if (!rect.width || !rect.height) continue;
          const center = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
          const dx = center.x - currentCenter.x;
          const dy = center.y - currentCenter.y;
          const inDirection =
            (direction === 'left' && dx < -4) ||
            (direction === 'right' && dx > 4) ||
            (direction === 'up' && dy < -4) ||
            (direction === 'down' && dy > 4);
          if (!inDirection) continue;
          const primary = direction === 'left' || direction === 'right' ? Math.abs(dx) : Math.abs(dy);
          const secondary = direction === 'left' || direction === 'right' ? Math.abs(dy) : Math.abs(dx);
          const score = primary + secondary * 2;
          if (!best || score < best.score) best = { paneId, score };
        }
        if (best) {
          event.preventDefault();
          focusPaneById(best.paneId);
        }
        return;
      }
      if (event.key === 'Escape' && !editable) {
        const current = stateRef.current;
        if (current.zoomedPaneId) {
          event.preventDefault();
          update((next) => zoomPane(next, null));
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [focusPaneById, update]);

  const ctx: SplitTreeContext = {
    state,
    t,
    locale,
    leafCount,
    isDefaultSingle,
    primaryTitle,
    primaryLive: liveStatus,
    sessionTitles,
    workspacePath,
    chatSessionKey,
    selection,
    dropHint,
    renderPrimary,
    onFocusPane: focusPaneById,
    onActivateTab: activateTabById,
    onCloseTab: closeTabById,
    onClosePane: closePaneById,
    onAddEmptyTab: addEmptyTabToPane,
    onSplitPane: splitPaneById,
    onToggleZoom: toggleZoomById,
    onSelectLayoutMode: selectLayoutMode,
    onEqualize: equalizeAll,
    onRatio: setRatioById,
    onOpenSurface: openSurfaceInPane,
    onPickFile: (paneId) => { void pickFileForPane(paneId); },
    onOpenFile: openFileTabInPane,
    onOpenInPrimary: openSessionInPrimary,
    onLeafDragOver: handleLeafDragOver,
    onLeafDragLeave: handleLeafDragLeave,
    onLeafDrop: handleLeafDrop,
    onTabDragStart: tabDragStart,
    onTabDragEnd: tabDragEnd,
    showToast,
  };

  return <section
    className="ugs-split-workspace"
    aria-label={t('panesAria')}
    data-single={isDefaultSingle ? 'true' : 'false'}
    data-zoomed={state.zoomedPaneId ? 'true' : 'false'}
  >
    <div className={`ugs-split-canvas${isDefaultSingle ? ' is-single' : ''}`}>
      {state.zoomedPaneId && leafCount > 1 && (
        <div className="ugs-split-zoom-banner" role="status">
          <Maximize2 size={13} aria-hidden="true" />
          <span>{t('zoomBanner')}</span>
          <button type="button" onClick={restoreZoom}>{t('restoreLayout')}</button>
        </div>
      )}
      {(pointerDrag !== null || html5SplitDragging) && (
        <SplitSnapDock
          activeHint={snapHint}
          t={t}
          onSlotDragOver={handleSnapSlotDragOver}
          onSlotDrop={handleSnapSlotHtml5Drop}
        />
      )}
      <div className="ugs-split-tree">
        <SplitNodeView node={state.root} ctx={ctx} />
      </div>
    </div>
    <SplitCommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} commands={commands} t={t} />
    {pointerDrag && (() => {
      const vw = typeof window !== 'undefined' ? window.innerWidth : 1440;
      const vh = typeof window !== 'undefined' ? window.innerHeight : 900;
      const ghostX = Math.max(8, Math.min(pointerDrag.clientX + 14, vw - 290));
      const ghostY = pointerDrag.clientY + 52 > vh
        ? Math.max(8, pointerDrag.clientY - 44)
        : Math.max(8, pointerDrag.clientY + 14);
      const ghostZoneLabel = snapHint
        ? t('snapSlotHint', { code: getSplitLayoutModeSpec(snapHint.mode).code, index: snapHint.slotIndex + 1 })
        : dropHint
          ? t(ZONE_LABEL_KEY[dropHint.zone])
          : t('dragGhostHint');
      return (
        <div
          className="ugs-split-drag-ghost"
          data-testid="split-drag-ghost"
          data-active-zone={snapHint ? `snap:${snapHint.mode}:${snapHint.slotIndex}` : (dropHint?.zone ?? 'none')}
          style={{ transform: `translate3d(${Math.round(ghostX)}px, ${Math.round(ghostY)}px, 0)` }}
          aria-hidden="true"
        >
          <span className="ugs-split-drag-ghost-icon">
            {pointerDrag.payload.kind === 'session' ? <MessageSquare size={12} /> : <Columns2 size={12} />}
          </span>
          <span className="ugs-split-drag-ghost-title">
            {pointerDrag.label || (pointerDrag.payload.kind === 'session' ? t('surfaceSession') : t('toolbarBadge'))}
          </span>
          <span className="ugs-split-drag-ghost-zone">
            {ghostZoneLabel}
          </span>
        </div>
      );
    })()}
    {toast && <div className="ugs-split-toast" role="status" aria-live="polite">{toast}</div>}
  </section>;
}
