import { invoke } from '@tauri-apps/api/core';
import type { FileRef } from '@/components/ai/lib/filePath';
import { tauriAvailable } from '@/lib/tauri';

export type DetachedPreviewPayload =
  | {
      kind: 'file';
      ref: FileRef;
      cwd?: string;
      diffEnabled: boolean;
      canOpenExternally: boolean;
    }
  | {
      kind: 'browser';
      url?: string;
      title?: string;
      file?: FileRef;
      browserId?: string;
    };

export interface DetachedPreviewTab {
  tabId: string;
  dedupeKey?: string;
  title: string;
  payload: DetachedPreviewPayload;
}

export interface PreviewWindowState {
  id: string;
  tabs: DetachedPreviewTab[];
  activeTabId: string;
}

export interface PreviewDockTargetEvent {
  active: boolean;
  sourceWindowId?: string;
  sourceTitle?: string;
  tabCount: number;
}

export interface OpenPreviewWindowRequest {
  payload: DetachedPreviewPayload;
  dedupeKey?: string;
  title?: string;
  useCursorPosition?: boolean;
}

export interface PreviewWindowReattachEvent {
  id: string;
  payload: DetachedPreviewPayload;
}

export async function openDetachedPreviewWindow(
  request: OpenPreviewWindowRequest,
): Promise<string> {
  if (!tauriAvailable()) {
    throw new Error('仅桌面端支持弹出独立预览窗口');
  }
  return invoke<string>('preview_window_open', { request });
}

export async function getDetachedPreviewPayload(
  id: string,
): Promise<DetachedPreviewPayload> {
  return invoke<DetachedPreviewPayload>('preview_window_get_payload', { id });
}

export async function getDetachedPreviewState(
  id: string,
): Promise<PreviewWindowState> {
  return invoke<PreviewWindowState>('preview_window_get_state', { id });
}

export async function selectDetachedPreviewTab(
  id: string,
  tabId: string,
): Promise<PreviewWindowState> {
  return invoke<PreviewWindowState>('preview_window_select_tab', { id, tabId });
}

export async function closeDetachedPreviewTab(
  id: string,
  tabId: string,
): Promise<PreviewWindowState | null> {
  return invoke<PreviewWindowState | null>('preview_window_close_tab', { id, tabId });
}

export async function reorderDetachedPreviewTab(
  id: string,
  tabId: string,
  toIndex: number,
): Promise<PreviewWindowState> {
  return invoke<PreviewWindowState>('preview_window_reorder_tab', { id, tabId, toIndex });
}

export async function reattachDetachedPreviewWindow(
  id: string,
  tabId?: string,
): Promise<void> {
  await invoke('preview_window_reattach', { id, tabId });
}

export async function beginDetachedWindowDrag(id: string): Promise<void> {
  await invoke('preview_window_begin_drag', { id });
}

export async function finishDetachedWindowDrag(id: string): Promise<boolean> {
  return invoke<boolean>('preview_window_finish_drag', { id });
}

export async function hoverDetachedTabDrag(
  sourceId: string,
  title: string,
): Promise<string | null> {
  return invoke<string | null>('preview_window_tab_drag_hover', { sourceId, title });
}

export async function clearDetachedTabDrag(sourceId: string): Promise<void> {
  await invoke('preview_window_tab_drag_clear', { sourceId });
}

export async function dropDetachedTab(
  sourceId: string,
  tabId: string,
  detachIfOutside: boolean,
): Promise<'docked' | 'detached' | 'none'> {
  return invoke<'docked' | 'detached' | 'none'>('preview_window_drop_tab', {
    sourceId,
    tabId,
    detachIfOutside,
  });
}
