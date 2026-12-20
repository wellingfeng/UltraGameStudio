import { useSyncExternalStore } from 'react';

// 桌面端内置浏览器是 Tauri 原生子 WebView，始终位于主窗口 HTML 之上。
// 需要显示在浏览器之上的 HTML 浮层（例如标题栏下拉面板）在打开期间登记于此，
// 让浏览器面板可以暂时用快照替代原生 WebView。
const openOverlays = new Set<string>();
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

export function setBrowserOverlayOpen(id: string, open: boolean): void {
  const changed = open ? !openOverlays.has(id) : openOverlays.has(id);
  if (!changed) return;
  if (open) openOverlays.add(id);
  else openOverlays.delete(id);
  emit();
}

export function isBrowserOverlayOpen(): boolean {
  return openOverlays.size > 0;
}

export function resetBrowserOverlaysForTests(): void {
  if (!openOverlays.size) return;
  openOverlays.clear();
  emit();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function getServerSnapshot(): boolean {
  return false;
}

export function useBrowserOverlayOpen(): boolean {
  return useSyncExternalStore(subscribe, isBrowserOverlayOpen, getServerSnapshot);
}
