export const SPLIT_TAB_MIME = 'application/x-ugs-split-tab';
export const SPLIT_SESSION_MIME = 'application/x-ugs-split-session';

export type SplitDragPayload =
  | { kind: 'tab'; paneId: string; tabId: string; title?: string }
  | { kind: 'session'; sessionId: string; workspaceId?: string; title?: string };

export interface SplitPointerDragState {
  payload: SplitDragPayload;
  label: string;
  clientX: number;
  clientY: number;
}

export type SplitPointerDragEvent =
  | { type: 'start'; state: SplitPointerDragState }
  | { type: 'move'; state: SplitPointerDragState }
  | { type: 'drop'; state: SplitPointerDragState }
  | { type: 'cancel' };

type SplitPointerDragListener = (event: SplitPointerDragEvent) => void;

const POINTER_DRAG_THRESHOLD_PX = 6;
const SUPPRESS_CLICK_TIMEOUT_MS = 120;

let activeSplitDrag: SplitDragPayload | null = null;
let activePointerDrag: SplitPointerDragState | null = null;
let activeCleanup: (() => void) | null = null;
let activeSuppressClickCleanup: (() => void) | null = null;
const pointerListeners = new Set<SplitPointerDragListener>();

function emitPointerDrag(event: SplitPointerDragEvent): void {
  for (const listener of Array.from(pointerListeners)) {
    try {
      listener(event);
    } catch {
      /* keep other listeners running */
    }
  }
}

export function subscribeSplitPointerDrag(listener: SplitPointerDragListener): () => void {
  pointerListeners.add(listener);
  return () => {
    pointerListeners.delete(listener);
  };
}

export function getActiveSplitPointerDrag(): SplitPointerDragState | null {
  return activePointerDrag;
}

export function cancelSplitPointerDrag(): void {
  if (!activeCleanup) return;
  const cleanup = activeCleanup;
  activeCleanup = null;
  const wasDragging = activePointerDrag !== null;
  activePointerDrag = null;
  activeSplitDrag = null;
  cleanup();
  if (wasDragging) emitPointerDrag({ type: 'cancel' });
}

function suppressNextClickOnce(originTarget: EventTarget | null): void {
  if (typeof window === 'undefined') return;
  activeSuppressClickCleanup?.();
  const originNode = originTarget instanceof Node ? originTarget : null;
  let cleared = false;
  const cleanup = () => {
    if (cleared) return;
    cleared = true;
    if (activeSuppressClickCleanup === cleanup) activeSuppressClickCleanup = null;
    window.removeEventListener('click', blockClick, true);
    window.clearTimeout(timer);
  };
  const blockClick = (clickEvent: MouseEvent) => {
    const clickTarget = clickEvent.target instanceof Node ? clickEvent.target : null;
    if (originNode && clickTarget && clickTarget !== originNode && !originNode.contains(clickTarget)) {
      cleanup();
      return;
    }
    clickEvent.preventDefault();
    clickEvent.stopPropagation();
    clickEvent.stopImmediatePropagation?.();
    cleanup();
  };
  activeSuppressClickCleanup = cleanup;
  window.addEventListener('click', blockClick, true);
  const timer = window.setTimeout(cleanup, SUPPRESS_CLICK_TIMEOUT_MS);
}

/**
 * Starts a pointer-driven split drag.
 *
 * Uses Pointer Events instead of HTML5 `draggable` so same-window session and
 * tab dragging works reliably inside Tauri WebView2 even when native OS file
 * drop (`dragDropEnabled: true`) intercepts Windows OLE IDropTarget.
 */
export function beginPointerSplitDrag(
  event: {
    button: number;
    pointerId: number;
    clientX: number;
    clientY: number;
    currentTarget?: EventTarget | null;
    target?: EventTarget | null;
    ctrlKey?: boolean;
    metaKey?: boolean;
    altKey?: boolean;
    shiftKey?: boolean;
  },
  payload: SplitDragPayload,
  options?: { label?: string },
): void {
  if (typeof window === 'undefined') return;
  if (event.button !== 0) return;
  if (event.ctrlKey || event.metaKey || event.altKey) return;

  cancelSplitPointerDrag();

  const originTarget = event.currentTarget ?? event.target ?? null;
  const pointerId = event.pointerId;
  const startX = event.clientX;
  const startY = event.clientY;
  const label = options?.label?.trim() || payload.title?.trim() || '';
  let dragging = false;

  const removeListeners = () => {
    window.removeEventListener('pointermove', onPointerMove, true);
    window.removeEventListener('pointerup', onPointerUp, true);
    window.removeEventListener('pointercancel', onPointerCancel, true);
    window.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener('blur', onBlur);
  };

  const finishCancel = () => {
    const wasDragging = dragging;
    dragging = false;
    activeCleanup = null;
    activePointerDrag = null;
    activeSplitDrag = null;
    removeListeners();
    if (wasDragging) emitPointerDrag({ type: 'cancel' });
  };

  const onPointerMove = (moveEvent: PointerEvent) => {
    if (moveEvent.pointerId !== pointerId) return;
    if (!dragging) {
      const distance = Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY);
      if (distance < POINTER_DRAG_THRESHOLD_PX) return;
      dragging = true;
      activeSplitDrag = payload;
      try {
        window.getSelection()?.removeAllRanges();
      } catch {
        /* ignore selection clear failures */
      }
      activePointerDrag = {
        payload,
        label,
        clientX: moveEvent.clientX,
        clientY: moveEvent.clientY,
      };
      emitPointerDrag({ type: 'start', state: activePointerDrag });
      return;
    }

    moveEvent.preventDefault();
    activePointerDrag = {
      payload,
      label,
      clientX: moveEvent.clientX,
      clientY: moveEvent.clientY,
    };
    emitPointerDrag({ type: 'move', state: activePointerDrag });
  };

  const onPointerUp = (upEvent: PointerEvent) => {
    if (upEvent.pointerId !== pointerId) return;
    const wasDragging = dragging;
    const finalState: SplitPointerDragState | null = wasDragging
      ? {
          payload,
          label,
          clientX: upEvent.clientX,
          clientY: upEvent.clientY,
        }
      : null;
    dragging = false;
    activeCleanup = null;
    activePointerDrag = null;
    activeSplitDrag = null;
    removeListeners();
    if (finalState) {
      suppressNextClickOnce(originTarget);
      emitPointerDrag({ type: 'drop', state: finalState });
    }
  };

  const onPointerCancel = (cancelEvent: PointerEvent) => {
    if (cancelEvent.pointerId !== pointerId) return;
    finishCancel();
  };

  const onKeyDown = (keyEvent: KeyboardEvent) => {
    if (keyEvent.key !== 'Escape') return;
    if (dragging) {
      keyEvent.preventDefault();
      keyEvent.stopPropagation();
    }
    finishCancel();
  };

  const onBlur = () => {
    finishCancel();
  };

  activeCleanup = removeListeners;
  window.addEventListener('pointermove', onPointerMove, true);
  window.addEventListener('pointerup', onPointerUp, true);
  window.addEventListener('pointercancel', onPointerCancel, true);
  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('blur', onBlur);
}

export function setSplitDragData(dataTransfer: DataTransfer | null | undefined, payload: SplitDragPayload): void {
  activeSplitDrag = payload;
  if (!dataTransfer) return;
  try {
    dataTransfer.effectAllowed = 'move';
  } catch {
    /* restricted DataTransfer during dragstart */
  }
  const mime = payload.kind === 'tab' ? SPLIT_TAB_MIME : SPLIT_SESSION_MIME;
  try {
    dataTransfer.setData(mime, JSON.stringify(payload));
  } catch {
    /* restricted DataTransfer: the in-memory payload keeps same-window drags working */
  }
  try {
    if (dataTransfer.setData) dataTransfer.setData('text/plain', payload.kind === 'session' ? (payload.title ?? '') : '');
  } catch {
    /* best-effort fallback */
  }
}

export function getSplitDragPayload(): SplitDragPayload | null {
  return activeSplitDrag;
}

export function hasSplitDragData(dataTransfer: DataTransfer | null | undefined): boolean {
  if (activeSplitDrag) return true;
  if (!dataTransfer) return false;
  try {
    const types = Array.from(dataTransfer.types ?? []);
    return types.includes(SPLIT_TAB_MIME) || types.includes(SPLIT_SESSION_MIME);
  } catch {
    return false;
  }
}

export function readSplitDragPayload(dataTransfer: DataTransfer | null | undefined): SplitDragPayload | null {
  if (activeSplitDrag) return activeSplitDrag;
  if (!dataTransfer) return null;
  for (const [mime, kind] of [
    [SPLIT_TAB_MIME, 'tab'],
    [SPLIT_SESSION_MIME, 'session'],
  ] as const) {
    try {
      const raw = dataTransfer.getData(mime);
      if (!raw) continue;
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (kind === 'tab' && typeof parsed.paneId === 'string' && typeof parsed.tabId === 'string') {
        return { kind, paneId: parsed.paneId, tabId: parsed.tabId };
      }
      if (kind === 'session' && typeof parsed.sessionId === 'string') {
        return {
          kind,
          sessionId: parsed.sessionId,
          workspaceId: typeof parsed.workspaceId === 'string' ? parsed.workspaceId : undefined,
          title: typeof parsed.title === 'string' ? parsed.title : undefined,
        };
      }
    } catch {
      /* try the next type */
    }
  }
  return null;
}

export function clearSplitDragData(): void {
  activeSplitDrag = null;
  activeSuppressClickCleanup?.();
}
