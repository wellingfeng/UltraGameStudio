import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { listen } from '@tauri-apps/api/event';
import { ExternalLink, FileText, Globe2, X } from 'lucide-react';
import { displayFileRefPath } from './lib/filePath';
import {
  browserTabLabel,
  previewTabStripIds,
  useFilePreviewTabs,
  type BrowserPreviewTab,
  type FilePreviewTab,
} from '@/store/filePreviewTabs';
import { fileSource } from '@/components/temporaryChat/context';
import TemporaryChatFrame from '@/components/temporaryChat/TemporaryChatFrame';
import { PreviewChatResizeHandle, usePreviewChatWidth } from '@/components/temporaryChat/PreviewChatResize';
import {
  clearDetachedTabDrag,
  hoverDetachedTabDrag,
  openDetachedPreviewWindow,
  type PreviewWindowReattachEvent,
} from '@/lib/previewWindow';
import { previewLocalFile, tauriAvailable } from '@/lib/tauri';
import FilePreviewDrawer from './FilePreviewDrawer';
import './FilePreviewTabs.css';

const DRAG_ACTIVATION_PX = 6;
const DETACH_VERTICAL_THRESHOLD_PX = 36;
const DOCK_HOVER_POLL_MS = 60;

export function shouldDetachPreviewTabDrag(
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

type DragTarget =
  | { kind: 'file'; tab: FilePreviewTab; label: string }
  | { kind: 'browser'; tab: BrowserPreviewTab; label: string };

interface ActiveTabDrag {
  target: DragTarget;
  pointerId: number;
  startX: number;
  startY: number;
  clientX: number;
  clientY: number;
  active: boolean;
  willDetach: boolean;
  dockingTarget: boolean;
  reorderIndex: number | null;
  lastHoverPollAt: number;
  captureElement: HTMLElement | null;
}

export function FilePreviewTabs({ children }: { children: ReactNode }) {
  const tabs = useFilePreviewTabs((state) => state.tabs);
  const activeId = useFilePreviewTabs((state) => state.activeId);
  const select = useFilePreviewTabs((state) => state.select);
  const close = useFilePreviewTabs((state) => state.close);
  const browserTabs = useFilePreviewTabs((state) => state.browserTabs);
  const closeBrowser = useFilePreviewTabs((state) => state.closeBrowser);
  const tabOrder = useFilePreviewTabs((state) => state.tabOrder) ?? [];
  const reorder = useFilePreviewTabs((state) => state.reorder);
  const listRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<ActiveTabDrag | null>(null);
  const suppressClickIdRef = useRef<string | null>(null);
  const [dragVisual, setDragVisual] = useState<{
    id: string;
    kind: 'file' | 'browser';
    label: string;
    x: number;
    y: number;
    willDetach: boolean;
    dockingTarget: boolean;
    reorderIndex: number | null;
  } | null>(null);
  const desktop = tauriAvailable();
  const stripIds = previewTabStripIds({ tabs, browserTabs, tabOrder });

  const computeReorderIndex = useCallback((clientX: number): number | null => {
    const strip = listRef.current;
    if (!strip) return null;
    const tabElements = Array.from(strip.querySelectorAll<HTMLElement>('.ugs-preview-file-tab'));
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
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [activeId]);

  useEffect(() => {
    if (!desktop) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listen<PreviewWindowReattachEvent>('ugs:preview-window-reattach', ({ payload }) => {
      if (disposed) return;
      const item = payload?.payload;
      if (!item) return;
      if (item.kind === 'file') {
        useFilePreviewTabs.getState().open({
          ref: item.ref,
          cwd: item.cwd,
          previewFile: previewLocalFile,
          diffEnabled: item.diffEnabled,
          canOpenExternally: item.canOpenExternally,
        });
      } else if (item.kind === 'browser') {
        useFilePreviewTabs.getState().reattachBrowser({
          url: item.url,
          title: item.title,
          file: item.file,
        });
      }
    })
      .then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [desktop]);

  const detachFileTab = useCallback(
    async (tab: FilePreviewTab, useCursorPosition: boolean) => {
      if (!desktop) return;
      try {
        await openDetachedPreviewWindow({
          dedupeKey: tab.id,
          title: tab.ref.basename,
          useCursorPosition,
          payload: {
            kind: 'file',
            ref: tab.ref,
            cwd: tab.cwd,
            diffEnabled: tab.diffEnabled,
            canOpenExternally: tab.canOpenExternally,
          },
        });
        useFilePreviewTabs.getState().close(tab.id);
      } catch (reason) {
        console.error('Detach file preview tab failed', reason);
      }
    },
    [desktop],
  );

  const detachBrowserTab = useCallback(
    async (tab: BrowserPreviewTab, useCursorPosition: boolean) => {
      if (!desktop) return;
      const label = browserTabLabel(tab);
      try {
        await openDetachedPreviewWindow({
          dedupeKey: `browser:${tab.id}`,
          title: label,
          useCursorPosition,
          payload: {
            kind: 'browser',
            url: tab.url,
            title: tab.title,
            file: tab.file,
          },
        });
        useFilePreviewTabs.getState().closeBrowser(tab.id);
      } catch (reason) {
        console.error('Detach browser preview tab failed', reason);
      }
    },
    [desktop],
  );

  const clearDrag = useCallback(() => {
    const current = dragRef.current;
    if (current?.captureElement && current.active) {
      try {
        current.captureElement.releasePointerCapture(current.pointerId);
      } catch {
        // Ignore if capture was already released.
      }
    }
    const hadHover = Boolean(current?.willDetach);
    dragRef.current = null;
    setDragVisual(null);
    if (hadHover && desktop) {
      void clearDetachedTabDrag('main').catch(() => {});
    }
  }, [desktop]);

  useEffect(() => {
    const onPointerMove = (event: PointerEvent) => {
      const current = dragRef.current;
      if (!current || event.pointerId !== current.pointerId) return;
      const dx = event.clientX - current.startX;
      const dy = event.clientY - current.startY;
      if (!current.active) {
        if (Math.hypot(dx, dy) < DRAG_ACTIVATION_PX) return;
        current.active = true;
        try {
          current.captureElement?.setPointerCapture(current.pointerId);
        } catch {
          // Ignore environments that do not support pointer capture.
        }
      }
      current.clientX = event.clientX;
      current.clientY = event.clientY;
      const prevWillDetach = current.willDetach;
      current.willDetach = desktop && shouldDetachPreviewTabDrag(
        current.startY,
        event.clientX,
        event.clientY,
        window.innerWidth,
        window.innerHeight,
      );
      current.reorderIndex = current.willDetach ? null : computeReorderIndex(event.clientX);
      if (current.willDetach && desktop) {
        const now = Date.now();
        if (now - current.lastHoverPollAt >= DOCK_HOVER_POLL_MS) {
          current.lastHoverPollAt = now;
          const activeTabId = current.target.tab.id;
          void hoverDetachedTabDrag('main', current.target.label)
            .then((targetId) => {
              if (dragRef.current && dragRef.current.target.tab.id === activeTabId) {
                dragRef.current.dockingTarget = Boolean(targetId);
                setDragVisual((prev) =>
                  prev && prev.id === activeTabId
                    ? { ...prev, dockingTarget: Boolean(targetId) }
                    : prev,
                );
              }
            })
            .catch(() => {});
        }
      } else if (prevWillDetach && !current.willDetach && desktop) {
        current.dockingTarget = false;
        void clearDetachedTabDrag('main').catch(() => {});
      }
      setDragVisual({
        id: current.target.tab.id,
        kind: current.target.kind,
        label: current.target.label,
        x: Math.min(Math.max(event.clientX, 12), Math.max(12, window.innerWidth - 12)),
        y: Math.min(Math.max(event.clientY, 12), Math.max(12, window.innerHeight - 12)),
        willDetach: current.willDetach,
        dockingTarget: current.dockingTarget,
        reorderIndex: current.reorderIndex,
      });
    };

    const onPointerUp = (event: PointerEvent) => {
      const current = dragRef.current;
      if (!current || event.pointerId !== current.pointerId) return;
      const shouldDetach =
        desktop &&
        current.active &&
        shouldDetachPreviewTabDrag(
          current.startY,
          event.clientX,
          event.clientY,
          window.innerWidth,
          window.innerHeight,
        );
      const reorderIndex = current.active && !shouldDetach ? computeReorderIndex(event.clientX) : null;
      const wasActive = current.active;
      const target = current.target;
      clearDrag();
      if (wasActive) {
        suppressClickIdRef.current = target.tab.id;
        window.setTimeout(() => {
          if (suppressClickIdRef.current === target.tab.id) {
            suppressClickIdRef.current = null;
          }
        }, 0);
      }
      if (shouldDetach) {
        if (target.kind === 'file') {
          void detachFileTab(target.tab, true);
        } else {
          void detachBrowserTab(target.tab, true);
        }
      } else if (reorderIndex !== null) {
        reorder(target.tab.id, reorderIndex);
      }
    };

    const onPointerCancel = (event: PointerEvent) => {
      if (dragRef.current && event.pointerId === dragRef.current.pointerId) {
        clearDrag();
      }
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && dragRef.current) {
        clearDrag();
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
  }, [clearDrag, computeReorderIndex, desktop, detachBrowserTab, detachFileTab, reorder]);

  const startTabDrag = (event: ReactPointerEvent<HTMLElement>, target: DragTarget) => {
    if (event.button !== 0) return;
    dragRef.current = {
      target,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      clientX: event.clientX,
      clientY: event.clientY,
      active: false,
      willDetach: false,
      dockingTarget: false,
      reorderIndex: null,
      lastHoverPollAt: 0,
      captureElement: event.currentTarget,
    };
  };

  return <>
    <div ref={listRef} className="ugs-preview-tabs" role="tablist" aria-label="会话与文件预览"
      data-tauri-drag-region="false"
      data-file-preview-ignore-outside-pointer="true"
      onDoubleClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]'));
        const current = items.findIndex((item) => item.contains(document.activeElement));
        const index = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
          : (current + (event.key === 'ArrowRight' ? 1 : -1) + items.length) % items.length;
        event.preventDefault();
        items[index]?.focus();
        items[index]?.click();
      }}>
      <div className="ugs-preview-chat-tab" role="tab" aria-label="会话信息流" aria-selected={!activeId}
        tabIndex={activeId ? -1 : 0}
        onClickCapture={(event) => {
          if (activeId) { event.stopPropagation(); select(null); }
        }}
        onClick={() => select(null)}
        onKeyDown={(event) => {
          if (event.target === event.currentTarget && ['Enter', ' '].includes(event.key)) {
            event.preventDefault(); select(null);
          }
        }}>
        {children}
      </div>
      {stripIds.map((id, index) => {
        const fileTab = tabs.find((tab) => tab.id === id);
        const browserTab = fileTab ? undefined : browserTabs.find((tab) => tab.id === id);
        if (!fileTab && !browserTab) return null;
        const dragging = dragVisual?.id === id;
        const dropTarget = Boolean(
          dragVisual &&
          !dragVisual.willDetach &&
          dragVisual.reorderIndex === index &&
          dragVisual.id !== id,
        );
        if (fileTab) {
          const pathTitle = displayFileRefPath(fileTab.ref, fileTab.cwd);
          return <div key={fileTab.id} className="ugs-preview-file-tab" data-active={fileTab.id === activeId}
            data-dragging={dragging || undefined} data-drop-target={dropTarget || undefined}>
            <button type="button" role="tab" aria-selected={fileTab.id === activeId} tabIndex={fileTab.id === activeId ? 0 : -1}
              title={pathTitle}
              onPointerDown={(event) => startTabDrag(event, { kind: 'file', tab: fileTab, label: fileTab.ref.basename })}
              onClick={() => {
                if (suppressClickIdRef.current === fileTab.id) {
                  suppressClickIdRef.current = null;
                  return;
                }
                select(fileTab.id);
              }}>
              <FileText size={13} aria-hidden="true" /><span>{fileTab.ref.basename}</span>
            </button>
            {desktop && (
              <button type="button" className="ugs-preview-tab-detach" aria-label={`在独立窗口打开：${fileTab.ref.basename}`}
                title="在独立窗口打开" onClick={() => { void detachFileTab(fileTab, false); }}>
                <ExternalLink size={11} />
              </button>
            )}
            <button type="button" className="ugs-preview-tab-close" aria-label={`关闭预览：${fileTab.ref.basename}`}
              title="关闭预览" onClick={() => close(fileTab.id)}><X size={12} /></button>
          </div>;
        }
        const label = browserTabLabel(browserTab!);
        return <div key={browserTab!.id} className="ugs-preview-file-tab" data-active={activeId === browserTab!.id}
          data-dragging={dragging || undefined} data-drop-target={dropTarget || undefined}>
          <button type="button" role="tab" aria-label={label} aria-selected={activeId === browserTab!.id}
            tabIndex={activeId === browserTab!.id ? 0 : -1}
            title={label}
            onPointerDown={(event) => startTabDrag(event, { kind: 'browser', tab: browserTab!, label })}
            onClick={() => {
              if (suppressClickIdRef.current === browserTab!.id) {
                suppressClickIdRef.current = null;
                return;
              }
              select(browserTab!.id);
            }}>
            <Globe2 size={13} aria-hidden="true" /><span>{label}</span>
          </button>
          {desktop && (
            <button type="button" className="ugs-preview-tab-detach" aria-label={`在独立窗口打开：${label}`}
              title="在独立窗口打开" onClick={() => { void detachBrowserTab(browserTab!, false); }}>
              <ExternalLink size={11} />
            </button>
          )}
          <button type="button" className="ugs-preview-tab-close" aria-label={`关闭预览：${label}`}
            title="关闭预览" onClick={() => closeBrowser(browserTab!.id)}><X size={12} /></button>
        </div>;
      })}
    </div>
    {dragVisual && typeof document !== 'undefined' && createPortal(
      <div
        className="ugs-preview-tab-drag-ghost"
        data-detach={dragVisual.willDetach}
        style={{ left: `${dragVisual.x}px`, top: `${dragVisual.y}px` }}
        aria-live="polite"
      >
        {dragVisual.kind === 'browser' ? <Globe2 size={13} aria-hidden="true" /> : <FileText size={13} aria-hidden="true" />}
        <span className="ugs-preview-tab-drag-label">{dragVisual.label}</span>
        <span className="ugs-preview-tab-drag-hint">
          {dragVisual.dockingTarget
            ? '松开以停靠到目标窗口'
            : dragVisual.willDetach
              ? '松开以在独立窗口打开'
              : desktop
                ? '左右拖动排序，向下或向窗口外拖动弹出'
                : '松开以调整顺序'}
        </span>
      </div>,
      document.body,
    )}
  </>;
}

export function MainFilePreview() {
  const tabs = useFilePreviewTabs((state) => state.tabs);
  const activeId = useFilePreviewTabs((state) => state.activeId);
  const close = useFilePreviewTabs((state) => state.close);
  const chatOpen = useFilePreviewTabs((state) => state.chatOpen);
  const setChatOpen = useFilePreviewTabs((state) => state.setPreviewChatOpen);
  const { width: chatWidth, resize: setChatWidth } = usePreviewChatWidth();
  const active = tabs.find((tab) => tab.id === activeId);
  if (!tabs.length) return null;
  return <div className="ugs-main-file-preview" hidden={!active} role="tabpanel" aria-label={`文件预览：${active?.ref.basename ?? ''}`}>
    {tabs.map((tab) => <MainFilePreviewContent key={tab.id}
      tab={tab} active={tab.id === activeId} chatOpen={chatOpen} chatWidth={chatWidth} onResizeChat={setChatWidth}
      onOpenChat={() => setChatOpen(true)} onCloseChat={() => setChatOpen(false)} onClose={() => close(tab.id)} />)}
  </div>;
}

function MainFilePreviewContent({ tab, active, chatOpen, chatWidth, onResizeChat, onOpenChat, onCloseChat, onClose }: {
  tab: FilePreviewTab; active: boolean; chatOpen: boolean;
  chatWidth: number | null; onResizeChat: (width: number) => void;
  onOpenChat: () => void; onCloseChat: () => void; onClose: () => void;
}) {
  const [chatStarted, setChatStarted] = useState(false);
  useEffect(() => {
    if (active && chatOpen) setChatStarted(true);
  }, [active, chatOpen]);
  return <div className="ugs-main-file-preview-content" hidden={!active}>
    <FilePreviewDrawer refData={tab.ref} cwd={tab.cwd} previewFile={tab.previewFile}
      diffEnabled={tab.diffEnabled} canOpenExternally={tab.canOpenExternally}
      variant="main" active={active} onOpenChat={onOpenChat} onClose={onClose} />
    {(chatStarted || (active && chatOpen)) && <section className="ugs-preview-chat" hidden={!chatOpen}
      data-resized={chatWidth !== null}
      style={chatWidth === null ? undefined : { '--ugs-preview-chat-width': `${Math.max(0, chatWidth)}px` } as CSSProperties}
      aria-label={`文件随手聊：${tab.ref.basename}`}>
      <PreviewChatResizeHandle onResize={onResizeChat} />
      <div className="ugs-preview-chat-heading">
        <span className="ugs-preview-chat-mark" aria-hidden="true">✦</span><span>随手聊</span>
        <button type="button" aria-label="关闭文件随手聊" title="关闭随手聊" onClick={onCloseChat}><X size={15} /></button>
      </div>
      <TemporaryChatFrame source={fileSource(tab.ref, tab.cwd)} title={`文件随手聊：${tab.ref.basename}`} fileTab />
    </section>}
  </div>;
}
