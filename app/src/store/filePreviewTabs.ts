import { create } from 'zustand';
import { displayFileRefPath, type FileRef } from '@/components/ai/lib/filePath';
import type { LocalFilePreview } from '@/lib/tauri';

export interface FilePreviewTab {
  id: string;
  ref: FileRef;
  cwd?: string;
  previewFile: (path: string, opts?: { cwd?: string }) => Promise<LocalFilePreview>;
  diffEnabled: boolean;
  canOpenExternally: boolean;
}

export function normalizePreviewPath(path: string): string {
  const normalized = path.trim().replace(/\\/g, '/').replace(/\/+$/, '');
  return /^[A-Za-z]:\//.test(normalized) ? normalized.toLowerCase() : normalized;
}

export interface BrowserPreviewTab {
  id: string;
  expanded: boolean;
  url?: string;
  title?: string;
  file?: FileRef;
}

export function browserTabLabel(tab: BrowserPreviewTab): string {
  if (tab.file) return tab.file.basename;
  const title = tab.title?.trim();
  if (title) return title;
  const address = tab.url?.trim();
  if (!address) return '浏览器';
  try {
    const url = new URL(address);
    if (url.protocol !== 'file:') return url.host || address;
    const name = url.pathname.split('/').filter(Boolean).pop();
    if (name) {
      try { return decodeURIComponent(name); } catch { return name; }
    }
    return url.host || address;
  } catch {
    return address.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || address;
  }
}

interface FilePreviewTabsState {
  tabs: FilePreviewTab[];
  activeId: string | null;
  browserTabs: BrowserPreviewTab[];
  chatOpen: boolean;
  setPreviewChatOpen: (open: boolean) => void;
  open: (tab: Omit<FilePreviewTab, 'id'>) => void;
  openBrowser: () => void;
  reattachBrowser: (tab: { url?: string; title?: string; file?: FileRef }) => void;
  openBrowserFiles: (id: string, paths: string[], newTabIfOccupied?: boolean) => void;
  setBrowserLocation: (id: string, url: string, clearFile?: boolean) => void;
  setBrowserTitle: (id: string, title: string) => void;
  closeBrowser: (id: string) => void;
  setBrowserExpanded: (id: string, expanded: boolean) => void;
  select: (id: string | null) => void;
  close: (id: string) => void;
}

// Preview tabs and selection are shared across workspaces and conversations.
let browserSequence = 0;
function newBrowserId(): string {
  return `${Date.now().toString(36)}-${++browserSequence}`;
}

export const useFilePreviewTabs = create<FilePreviewTabsState>((set) => ({
  tabs: [],
  activeId: null,
  browserTabs: [],
  chatOpen: false,
  setPreviewChatOpen: (chatOpen) => set({ chatOpen }),
  open: (tab) => set((state) => {
    const path = normalizePreviewPath(displayFileRefPath(tab.ref, tab.cwd));
    const id = JSON.stringify(['file', path]);
    const next = { ...tab, id };
    return {
      tabs: state.tabs.some((item) => item.id === id)
        ? state.tabs.map((item) => item.id === id ? next : item)
        : [...state.tabs, next],
      activeId: id,
    };
  }),
  openBrowser: () => set((state) => {
    const id = newBrowserId();
    return {
      browserTabs: [...state.browserTabs.map((tab) => tab.expanded ? tab : { ...tab, expanded: true }),
        { id, expanded: true }],
      activeId: id,
    };
  }),
  reattachBrowser: (tab) => set((state) => {
    const id = newBrowserId();
    return {
      browserTabs: [
        ...state.browserTabs.map((item) => item.expanded ? item : { ...item, expanded: true }),
        { id, expanded: true, url: tab.url, title: tab.title, file: tab.file },
      ],
      activeId: id,
    };
  }),
  openBrowserFiles: (id, paths, newTabIfOccupied = true) => set((state) => {
    const target = state.browserTabs.find((tab) => tab.id === id);
    const files = paths.flatMap((path) => {
      const basename = path.split(/[\\/]/).pop();
      return basename ? [{ path, basename }] : [];
    });
    if (!target || files.length === 0) return state;

    const reuse = !newTabIfOccupied || (!target.url && !target.file);
    const added = files.slice(reuse ? 1 : 0).map((file) => ({ id: newBrowserId(), expanded: true, file }));
    return {
      browserTabs: [...state.browserTabs.map((tab) => {
        if (reuse && tab.id === id) tab = { ...tab, file: files[0], url: undefined, title: undefined };
        return added.length > 0 && !tab.expanded ? { ...tab, expanded: true } : tab;
      }), ...added],
      activeId: added.at(-1)?.id ?? (target.expanded ? id : state.activeId),
    };
  }),
  setBrowserLocation: (id, url, clearFile = false) => set((state) => {
    const tab = state.browserTabs.find((item) => item.id === id);
    if (!tab || (tab.file && !clearFile) || (tab.url === url && !tab.file)) return state;
    return { browserTabs: state.browserTabs.map((item) => item.id === id
      ? { ...item, url, title: '', file: clearFile ? undefined : item.file } : item) };
  }),
  setBrowserTitle: (id, title) => set((state) => {
    const tab = state.browserTabs.find((item) => item.id === id);
    const normalized = title.replace(/\s+/g, ' ').trim();
    if (!tab || tab.file || tab.title === normalized) return state;
    return { browserTabs: state.browserTabs.map((item) => item.id === id ? { ...item, title: normalized } : item) };
  }),
  closeBrowser: (id) => set((state) => {
    if (!state.browserTabs.some((item) => item.id === id)) return state;
    const browserTabs = state.browserTabs.filter((item) => item.id !== id);
    const next = [...browserTabs].reverse().find((item) => item.expanded);
    return {
      browserTabs,
      chatOpen: state.chatOpen && Boolean(state.tabs.length || next),
      activeId: state.activeId === id ? next?.id ?? null : state.activeId,
    };
  }),
  setBrowserExpanded: (id, expanded) => set((state) => {
    if (!state.browserTabs.some((item) => item.id === id)) return state;
    return {
      browserTabs: state.browserTabs.map((tab) => tab.id === id ? { ...tab, expanded }
        : !expanded && !tab.expanded ? { ...tab, expanded: true } : tab),
      activeId: expanded ? id : state.activeId === id ? null : state.activeId,
    };
  }),
  select: (activeId) => set({ activeId }),
  close: (id) => set((state) => {
    if (!state.tabs.some((item) => item.id === id)) return state;
    const tabs = state.tabs.filter((item) => item.id !== id);
    return {
      tabs,
      chatOpen: state.chatOpen && (tabs.length > 0 || state.browserTabs.some((item) => item.expanded)),
      activeId: state.activeId === id ? null : state.activeId,
    };
  }),
}));
