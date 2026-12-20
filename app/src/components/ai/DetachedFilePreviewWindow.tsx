import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { Copy, FileText, Globe2, Loader2, Minus, PanelTop, Square, X } from 'lucide-react';
import {
  beginDetachedWindowDrag,
  clearDetachedTabDrag,
  closeDetachedPreviewTab,
  dropDetachedTab,
  finishDetachedWindowDrag,
  getDetachedPreviewState,
  hoverDetachedTabDrag,
  reattachDetachedPreviewWindow,
  reorderDetachedPreviewTab,
  selectDetachedPreviewTab,
  type DetachedPreviewPayload,
  type DetachedPreviewTab,
  type PreviewDockTargetEvent,
  type PreviewWindowState,
} from '@/lib/previewWindow';
import { previewLocalFile, tauriAvailable } from '@/lib/tauri';
import { displayFileRefPath } from './lib/filePath';
import FilePreviewDrawer from './FilePreviewDrawer';
import BrowserPane from '@/components/floatingTools/BrowserPane';
import { fileSource } from '@/components/temporaryChat/context';
import TemporaryChatFrame from '@/components/temporaryChat/TemporaryChatFrame';
import { PreviewChatResizeHandle, usePreviewChatWidth } from '@/components/temporaryChat/PreviewChatResize';
import './FilePreviewTabs.css';
import './DetachedFilePreviewWindow.css';

const RESIZE_DIRECTIONS = [
  'North',
  'NorthEast',
  'East',
  'SouthEast',
  'South',
  'SouthWest',
  'West',
  'NorthWest',
] as const;

type ResizeDirection = (typeof RESIZE_DIRECTIONS)[number];

const DRAG_ACTIVATION_PX = 6;
const DETACH_VERTICAL_THRESHOLD_PX = 34;
const HOVER_POLL_INTERVAL_MS = 55;

export function shouldExtractDetachedTab(
  startY: number,
  clientX: number,
  clientY: number,
  viewportWidth: number,
  viewportHeight: number,
): boolean {
  return (
    Math.abs(clientY - startY) >= DETACH_VERTICAL_THRESHOLD_PX ||
    clientX < 0 ||
    clientX > viewportWidth ||
    clientY < 0 ||
    clientY > viewportHeight
  );
}

function payloadTitle(payload: DetachedPreviewPayload | null): string {
  if (!payload) return '预览';
  if (payload.kind === 'file') {
    return payload.ref.basename || payload.ref.path || '文件预览';
  }
  return payload.file?.basename || payload.title?.trim() || payload.url?.trim() || '浏览器预览';
}

function payloadSubtitle(payload: DetachedPreviewPayload | null): string {
  if (!payload) return '';
  if (payload.kind === 'file') {
    return displayFileRefPath(payload.ref, payload.cwd);
  }
  return payload.file?.path || payload.url || '';
}

interface ActiveDetachedTabDrag {
  tab: DetachedPreviewTab;
  pointerId: number;
  startX: number;
  startY: number;
  active: boolean;
  mode: 'pending' | 'tab' | 'window';
  willExtract: boolean;
  hoverTargetId: string | null;
  reorderIndex: number | null;
  captureElement: HTMLElement | null;
  lastHoverPollAt: number;
}

export default function DetachedFilePreviewWindow({ id }: { id: string }) {
  const [windowState, setWindowState] = useState<PreviewWindowState | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [maximized, setMaximized] = useState(false);
  const [focused, setFocused] = useState(true);
  const [dockTarget, setDockTarget] = useState<PreviewDockTargetEvent | null>(null);
  const [chatOpen, setChatOpen] = useState(false);
  const { width: chatWidth, resize: setChatWidth } = usePreviewChatWidth();
  const [dragVisual, setDragVisual] = useState<{
    tabId: string;
    kind: 'file' | 'browser';
    label: string;
    x: number;
    y: number;
    willExtract: boolean;
    dockingIntoWindow: boolean;
    reorderIndex: number | null;
  } | null>(null);

  const tabStripRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<ActiveDetachedTabDrag | null>(null);
  const suppressClickTabIdRef = useRef<string | null>(null);
  const windowStateRef = useRef<PreviewWindowState | null>(null);
  windowStateRef.current = windowState;

  const desktop = tauriAvailable();
  const nativeMac = desktop && /Mac/i.test(navigator.platform);

  const runWindowAction = useCallback((action: () => Promise<unknown>) => {
    void action().catch((reason: unknown) => {
      console.error('Detached preview window action failed', reason);
    });
  }, []);

  const syncDocumentTitle = useCallback(
    (state: PreviewWindowState | null) => {
      if (!state) return;
      const active =
        state.tabs.find((tab) => tab.tabId === state.activeTabId) ?? state.tabs[0] ?? null;
      const title = active?.title || payloadTitle(active?.payload ?? null);
      document.title = `${title} - UltraGameStudio`;
      if (desktop) {
        void getCurrentWindow().setTitle(title).catch(() => {});
      }
    },
    [desktop],
  );

  useEffect(() => {
    let disposed = false;
    if (!id.trim()) {
      setError('缺少预览窗口标识');
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    void getDetachedPreviewState(id)
      .then((state) => {
        if (disposed) return;
        setWindowState(state);
        setLoading(false);
        syncDocumentTitle(state);
      })
      .catch((reason: unknown) => {
        if (disposed) return;
        setError(reason instanceof Error ? reason.message : String(reason));
        setLoading(false);
      });
    return () => {
      disposed = true;
    };
  }, [id, syncDocumentTitle]);

  useEffect(() => {
    if (!desktop) return;
    let disposed = false;
    const unlisten: Array<() => void> = [];
    const subscribe = async (promise: Promise<() => void>) => {
      const stop = await promise;
      if (disposed) stop();
      else unlisten.push(stop);
    };

    const win = getCurrentWindow();
    const refreshMaximized = async () => {
      const value = await win.isMaximized();
      if (!disposed) setMaximized(value);
    };

    void Promise.all([
      refreshMaximized(),
      win.isFocused().then((value) => {
        if (!disposed) setFocused(value);
      }),
      subscribe(win.onResized(() => { void refreshMaximized().catch(() => {}); })),
      subscribe(win.onFocusChanged(({ payload: isFocused }) => setFocused(isFocused))),
      subscribe(
        listen<PreviewWindowState>('ugs:preview-window-state', ({ payload }) => {
          if (disposed || !payload || payload.id !== id) return;
          setWindowState(payload);
          setLoading(false);
          setError('');
          syncDocumentTitle(payload);
        }),
      ),
      subscribe(
        listen<PreviewDockTargetEvent>('ugs:preview-dock-target', ({ payload }) => {
          if (disposed) return;
          setDockTarget(payload?.active ? payload : null);
        }),
      ),
    ]).catch(() => {});

    return () => {
      disposed = true;
      unlisten.forEach((stop) => stop());
    };
  }, [desktop, id, syncDocumentTitle]);

  useEffect(() => {
    tabStripRef.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [windowState?.activeTabId, windowState?.tabs.length]);

  const startNativeWindowDrag = useCallback(() => {
    if (!desktop || nativeMac) return;
    runWindowAction(async () => {
      await beginDetachedWindowDrag(id);
      try {
        await getCurrentWindow().startDragging();
      } finally {
        await finishDetachedWindowDrag(id);
      }
    });
  }, [desktop, id, nativeMac, runWindowAction]);

  const onTitleMouseDown = (event: MouseEvent<HTMLDivElement>) => {
    if (!desktop || nativeMac || event.defaultPrevented || event.button !== 0) return;
    const target = event.target instanceof Element ? event.target : null;
    if (!target || target.closest('button, input, a, [data-no-drag="true"]')) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.detail === 2) {
      runWindowAction(() => getCurrentWindow().toggleMaximize());
      return;
    }
    startNativeWindowDrag();
  };

  const onResizeMouseDown = (event: MouseEvent<HTMLDivElement>, direction: ResizeDirection) => {
    if (!desktop || nativeMac || maximized || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    runWindowAction(() => getCurrentWindow().startResizeDragging(direction));
  };

  const closeWindow = useCallback(() => {
    if (!desktop) return;
    runWindowAction(() => getCurrentWindow().close());
  }, [desktop, runWindowAction]);

  const selectTab = useCallback(
    (tabId: string) => {
      if (!desktop || !id) return;
      setWindowState((prev) => (prev ? { ...prev, activeTabId: tabId } : prev));
      runWindowAction(async () => {
        const next = await selectDetachedPreviewTab(id, tabId);
        setWindowState(next);
        syncDocumentTitle(next);
      });
    },
    [desktop, id, runWindowAction, syncDocumentTitle],
  );

  const closeTab = useCallback(
    (tabId: string) => {
      if (!desktop || !id) return;
      runWindowAction(async () => {
        const next = await closeDetachedPreviewTab(id, tabId);
        if (next) {
          setWindowState(next);
          syncDocumentTitle(next);
        }
      });
    },
    [desktop, id, runWindowAction, syncDocumentTitle],
  );

  const reattachActiveToMain = useCallback(() => {
    if (!desktop || !id) return;
    const activeTabId = windowStateRef.current?.activeTabId;
    runWindowAction(() => reattachDetachedPreviewWindow(id, activeTabId));
  }, [desktop, id, runWindowAction]);

  const clearTabDrag = useCallback(
    (notifyBackend: boolean) => {
      const current = dragRef.current;
      if (current?.captureElement && current.active && current.mode === 'tab') {
        try {
          current.captureElement.releasePointerCapture(current.pointerId);
        } catch {
          // Ignore if capture was already released.
        }
      }
      dragRef.current = null;
      setDragVisual(null);
      if (notifyBackend && desktop && id) {
        void clearDetachedTabDrag(id).catch(() => {});
      }
    },
    [desktop, id],
  );

  const computeReorderIndex = useCallback((clientX: number): number | null => {
    const strip = tabStripRef.current;
    if (!strip) return null;
    const tabElements = Array.from(strip.querySelectorAll<HTMLElement>('.ugs-detached-tab'));
    if (tabElements.length <= 1) return null;
    for (let index = 0; index < tabElements.length; index += 1) {
      const rect = tabElements[index].getBoundingClientRect();
      if (clientX < rect.left + rect.width * 0.5) {
        return index;
      }
    }
    return tabElements.length - 1;
  }, []);

  useEffect(() => {
    const onPointerMove = (event: PointerEvent) => {
      const current = dragRef.current;
      if (!current || event.pointerId !== current.pointerId) return;
      const dx = event.clientX - current.startX;
      const dy = event.clientY - current.startY;
      if (!current.active) {
        if (Math.hypot(dx, dy) < DRAG_ACTIVATION_PX) return;
        current.active = true;
        const tabCount = windowStateRef.current?.tabs.length ?? 1;
        if (tabCount <= 1 && !nativeMac) {
          // Single-tab window: dragging the sole tab drags the whole window so it can dock onto another window.
          current.mode = 'window';
          dragRef.current = null;
          setDragVisual(null);
          suppressClickTabIdRef.current = current.tab.tabId;
          window.setTimeout(() => {
            if (suppressClickTabIdRef.current === current.tab.tabId) {
              suppressClickTabIdRef.current = null;
            }
          }, 0);
          startNativeWindowDrag();
          return;
        }
        current.mode = 'tab';
        try {
          current.captureElement?.setPointerCapture(current.pointerId);
        } catch {
          // Ignore environments that do not support pointer capture.
        }
      }
      if (current.mode !== 'tab') return;

      const willExtract = shouldExtractDetachedTab(
        current.startY,
        event.clientX,
        event.clientY,
        window.innerWidth,
        window.innerHeight,
      );
      current.willExtract = willExtract;
      current.reorderIndex = willExtract ? null : computeReorderIndex(event.clientX);

      const now = Date.now();
      if (willExtract && now - current.lastHoverPollAt >= HOVER_POLL_INTERVAL_MS) {
        current.lastHoverPollAt = now;
        const dragSeqTabId = current.tab.tabId;
        void hoverDetachedTabDrag(id, current.tab.title)
          .then((targetId) => {
            if (dragRef.current && dragRef.current.tab.tabId === dragSeqTabId) {
              dragRef.current.hoverTargetId = targetId;
              setDragVisual((prev) =>
                prev && prev.tabId === dragSeqTabId
                  ? { ...prev, dockingIntoWindow: Boolean(targetId) }
                  : prev,
              );
            }
          })
          .catch(() => {});
      } else if (!willExtract && current.hoverTargetId) {
        current.hoverTargetId = null;
        void clearDetachedTabDrag(id).catch(() => {});
      }

      setDragVisual({
        tabId: current.tab.tabId,
        kind: current.tab.payload.kind,
        label: current.tab.title,
        x: Math.min(Math.max(event.clientX, 12), Math.max(12, window.innerWidth - 12)),
        y: Math.min(Math.max(event.clientY, 12), Math.max(12, window.innerHeight - 12)),
        willExtract,
        dockingIntoWindow: Boolean(current.hoverTargetId),
        reorderIndex: current.reorderIndex,
      });
    };

    const onPointerUp = (event: PointerEvent) => {
      const current = dragRef.current;
      if (!current || event.pointerId !== current.pointerId) return;
      const wasTabDrag = current.active && current.mode === 'tab';
      const tab = current.tab;
      const willExtract =
        wasTabDrag &&
        shouldExtractDetachedTab(
          current.startY,
          event.clientX,
          event.clientY,
          window.innerWidth,
          window.innerHeight,
        );
      const reorderIndex = wasTabDrag && !willExtract ? computeReorderIndex(event.clientX) : null;

      clearTabDrag(!willExtract);
      if (wasTabDrag) {
        suppressClickTabIdRef.current = tab.tabId;
        window.setTimeout(() => {
          if (suppressClickTabIdRef.current === tab.tabId) {
            suppressClickTabIdRef.current = null;
          }
        }, 0);
      }

      if (willExtract) {
        runWindowAction(() => dropDetachedTab(id, tab.tabId, true));
      } else if (reorderIndex !== null) {
        runWindowAction(async () => {
          const next = await reorderDetachedPreviewTab(id, tab.tabId, reorderIndex);
          setWindowState(next);
        });
      }
    };

    const onPointerCancel = (event: PointerEvent) => {
      if (dragRef.current && event.pointerId === dragRef.current.pointerId) {
        clearTabDrag(true);
      }
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && dragRef.current) {
        clearTabDrag(true);
      }
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerCancel);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [clearTabDrag, computeReorderIndex, id, nativeMac, runWindowAction, startNativeWindowDrag]);

  const startTabPointerDrag = (
    event: ReactPointerEvent<HTMLButtonElement>,
    tab: DetachedPreviewTab,
  ) => {
    if (!desktop || event.button !== 0) return;
    dragRef.current = {
      tab,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      active: false,
      mode: 'pending',
      willExtract: false,
      hoverTargetId: null,
      reorderIndex: null,
      captureElement: event.currentTarget,
      lastHoverPollAt: 0,
    };
  };

  const tabs = windowState?.tabs ?? [];
  const activeTabId = windowState?.activeTabId ?? tabs[0]?.tabId ?? '';
  const hasMultipleTabs = tabs.length > 1;

  return (
    <div
      className="ugs-detached-preview"
      data-focused={focused}
      data-maximized={maximized}
      data-dock-target={Boolean(dockTarget?.active)}
    >
      {desktop && !nativeMac && !maximized && RESIZE_DIRECTIONS.map((direction) => (
        <div
          key={direction}
          className={`ugs-detached-preview-resize resize-${direction.toLowerCase()}`}
          data-resize-direction={direction}
          onMouseDown={(event) => onResizeMouseDown(event, direction)}
        />
      ))}

      <header
        className="ugs-detached-preview-titlebar"
        data-tauri-drag-region
        onMouseDown={onTitleMouseDown}
      >
        <div
          ref={tabStripRef}
          className="ugs-detached-tab-strip"
          role="tablist"
          aria-label="独立预览标签栏"
          onDoubleClick={(event) => event.stopPropagation()}
          onKeyDown={(event) => {
            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
            const items = Array.from(
              event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]'),
            );
            if (!items.length) return;
            const current = items.findIndex((item) => item.contains(document.activeElement));
            const index =
              event.key === 'Home'
                ? 0
                : event.key === 'End'
                  ? items.length - 1
                  : (current + (event.key === 'ArrowRight' ? 1 : -1) + items.length) % items.length;
            event.preventDefault();
            items[index]?.focus();
            items[index]?.click();
          }}
        >
          {tabs.map((tab, index) => {
            const isActive = tab.tabId === activeTabId;
            const isDragging = dragVisual?.tabId === tab.tabId;
            const isReorderTarget =
              dragVisual !== null &&
              !dragVisual.willExtract &&
              dragVisual.reorderIndex === index &&
              dragVisual.tabId !== tab.tabId;
            const subtitle = payloadSubtitle(tab.payload);
            const titleText = tab.title || payloadTitle(tab.payload);
            return (
              <div
                key={tab.tabId}
                className="ugs-detached-tab"
                data-active={isActive}
                data-dragging={isDragging || undefined}
                data-drop-target={isReorderTarget || undefined}
                onMouseDown={(event) => {
                  if (event.button === 1) {
                    event.preventDefault();
                    closeTab(tab.tabId);
                  }
                }}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  tabIndex={isActive ? 0 : -1}
                  title={subtitle || titleText}
                  onPointerDown={(event) => startTabPointerDrag(event, tab)}
                  onClick={() => {
                    if (suppressClickTabIdRef.current === tab.tabId) {
                      suppressClickTabIdRef.current = null;
                      return;
                    }
                    selectTab(tab.tabId);
                  }}
                >
                  {tab.payload.kind === 'browser' ? (
                    <Globe2 size={13} aria-hidden="true" />
                  ) : (
                    <FileText size={13} aria-hidden="true" />
                  )}
                  <span>{titleText}</span>
                </button>
                <button
                  type="button"
                  className="ugs-detached-tab-close"
                  aria-label={`关闭标签：${titleText}`}
                  title="关闭标签"
                  onClick={() => closeTab(tab.tabId)}
                >
                  <X size={12} />
                </button>
              </div>
            );
          })}
          <div className="ugs-detached-titlebar-spacer" data-tauri-drag-region />
        </div>

        <div className="ugs-detached-preview-actions">
          {desktop && (
            <button
              type="button"
              className="ugs-detached-preview-reattach"
              title={hasMultipleTabs ? '将当前标签移回 UltraGameStudio 主窗口' : '移回 UltraGameStudio 主窗口'}
              aria-label="移回主窗口"
              onClick={reattachActiveToMain}
            >
              <PanelTop size={13} aria-hidden="true" />
              <span>移回主窗口</span>
            </button>
          )}
          {desktop && !nativeMac && (
            <div className="ugs-detached-preview-controls" aria-label="窗口控制">
              <button
                type="button"
                aria-label="最小化"
                title="最小化"
                onClick={() => runWindowAction(() => getCurrentWindow().minimize())}
              >
                <Minus size={14} strokeWidth={1.5} />
              </button>
              <button
                type="button"
                aria-label={maximized ? '还原窗口' : '最大化'}
                title={maximized ? '还原窗口' : '最大化'}
                onClick={() => runWindowAction(() => getCurrentWindow().toggleMaximize())}
              >
                {maximized ? <Copy size={12} strokeWidth={1.5} /> : <Square size={12} strokeWidth={1.5} />}
              </button>
              <button
                type="button"
                className="ugs-detached-preview-close"
                aria-label="关闭窗口"
                title="关闭窗口"
                onClick={closeWindow}
              >
                <X size={16} strokeWidth={1.5} />
              </button>
            </div>
          )}
        </div>
      </header>

      {dockTarget?.active && (
        <div className="ugs-detached-dock-banner" role="status" aria-live="polite">
          <span>
            {dockTarget.tabCount > 1
              ? `松开以停靠 ${dockTarget.tabCount} 个标签页到此窗口`
              : `松开以停靠「${dockTarget.sourceTitle || '预览标签'}」到此窗口`}
          </span>
        </div>
      )}

      <main className="ugs-detached-preview-body">
        {loading && (
          <div className="ugs-detached-preview-state">
            <Loader2 size={20} className="spin" />
            <span>正在加载预览...</span>
          </div>
        )}
        {!loading && error && (
          <div className="ugs-detached-preview-state ugs-detached-preview-error" role="alert">
            <span>{error}</span>
          </div>
        )}
        {!loading &&
          !error &&
          tabs.map((tab) => {
            const isActive = tab.tabId === activeTabId;
            if (tab.payload.kind === 'file') {
              return (
                <DetachedFileTabPane
                  key={tab.tabId}
                  tab={tab}
                  payload={tab.payload}
                  active={isActive}
                  chatOpen={chatOpen}
                  chatWidth={chatWidth}
                  onResizeChat={setChatWidth}
                  onOpenChat={() => setChatOpen(true)}
                  onCloseChat={() => setChatOpen(false)}
                  onClose={() => closeTab(tab.tabId)}
                />
              );
            }
            return (
              <div
                key={tab.tabId}
                className="ugs-detached-tab-pane"
                role="tabpanel"
                aria-label={`浏览器预览：${tab.title}`}
                hidden={!isActive}
              >
                <BrowserPane
                  browserId={tab.payload.browserId || `detached-${id}-${tab.tabId}`}
                  expanded
                  visible={isActive}
                  file={tab.payload.file}
                  initialUrl={tab.payload.url}
                  hideExpandToggle
                  onExpandedChange={() => {}}
                  onClose={() => closeTab(tab.tabId)}
                />
              </div>
            );
          })}
      </main>

      {dragVisual &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="ugs-detached-tab-drag-ghost"
            data-extract={dragVisual.willExtract}
            data-docking={dragVisual.dockingIntoWindow}
            style={{ left: `${dragVisual.x}px`, top: `${dragVisual.y}px` }}
            aria-live="polite"
          >
            {dragVisual.kind === 'browser' ? (
              <Globe2 size={13} aria-hidden="true" />
            ) : (
              <FileText size={13} aria-hidden="true" />
            )}
            <span className="ugs-detached-tab-drag-label">{dragVisual.label}</span>
            <span className="ugs-detached-tab-drag-hint">
              {dragVisual.dockingIntoWindow
                ? '松开以停靠到目标窗口'
                : dragVisual.willExtract
                  ? '松开以拆分为独立窗口'
                  : '左右拖动排序，拖出可停靠或拆分'}
            </span>
          </div>,
          document.body,
        )}
    </div>
  );
}

function DetachedFileTabPane({
  tab,
  payload,
  active,
  chatOpen,
  chatWidth,
  onResizeChat,
  onOpenChat,
  onCloseChat,
  onClose,
}: {
  tab: DetachedPreviewTab;
  payload: Extract<DetachedPreviewPayload, { kind: 'file' }>;
  active: boolean;
  chatOpen: boolean;
  chatWidth: number | null;
  onResizeChat: (width: number) => void;
  onOpenChat: () => void;
  onCloseChat: () => void;
  onClose: () => void;
}) {
  const [chatStarted, setChatStarted] = useState(false);
  useEffect(() => {
    if (active && chatOpen) setChatStarted(true);
  }, [active, chatOpen]);

  return (
    <div
      className="ugs-detached-tab-pane"
      role="tabpanel"
      aria-label={`文件预览：${tab.title}`}
      hidden={!active}
    >
      <FilePreviewDrawer
        refData={payload.ref}
        cwd={payload.cwd}
        previewFile={previewLocalFile}
        diffEnabled={payload.diffEnabled}
        canOpenExternally={payload.canOpenExternally}
        variant="main"
        active={active}
        onOpenChat={onOpenChat}
        onClose={onClose}
      />
      {(chatStarted || (active && chatOpen)) && (
        <section
          className="ugs-preview-chat"
          hidden={!chatOpen}
          data-resized={chatWidth !== null}
          style={
            chatWidth === null
              ? undefined
              : ({ '--ugs-preview-chat-width': `${Math.max(0, chatWidth)}px` } as CSSProperties)
          }
          aria-label={`文件随手聊：${payload.ref.basename}`}
        >
          <PreviewChatResizeHandle onResize={onResizeChat} />
          <div className="ugs-preview-chat-heading">
            <span className="ugs-preview-chat-mark" aria-hidden="true">✦</span>
            <span>随手聊</span>
            <button
              type="button"
              aria-label="关闭文件随手聊"
              title="关闭随手聊"
              onClick={onCloseChat}
            >
              <X size={15} />
            </button>
          </div>
          <TemporaryChatFrame
            source={fileSource(payload.ref, payload.cwd)}
            title={`文件随手聊：${payload.ref.basename}`}
            fileTab
          />
        </section>
      )}
    </div>
  );
}
