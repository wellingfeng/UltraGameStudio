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
  /** Hosted as a split pane surface instead of a classic side/bottom browser panel. */
  embedded?: boolean;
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

export interface FilePreviewTabsSnapshot {
  tabs: FilePreviewTab[];
  browserTabs: BrowserPreviewTab[];
  tabOrder: string[];
}

interface FilePreviewTabsState extends FilePreviewTabsSnapshot {
  activeId: string | null;
  chatOpen: boolean;
  setPreviewChatOpen: (open: boolean) => void;
  open: (tab: Omit<FilePreviewTab, 'id'>) => void;
  openBrowser: () => void;
  openAgentBrowser: (id: string, url: string, expanded?: boolean) => void;
  ensureEmbeddedBrowser: (id: string, url?: string) => void;
  reattachBrowser: (tab: { url?: string; title?: string; file?: FileRef }) => void;
  openBrowserFiles: (id: string, paths: string[], newTabIfOccupied?: boolean) => void;
  setBrowserLocation: (id: string, url: string, clearFile?: boolean) => void;
  setBrowserTitle: (id: string, title: string) => void;
  closeBrowser: (id: string) => void;
  setBrowserExpanded: (id: string, expanded: boolean) => void;
  select: (id: string | null) => void;
  close: (id: string) => void;
  reorder: (id: string, toIndex: number) => void;
}

export function syncPreviewTabOrder(
  tabs: FilePreviewTab[],
  browserTabs: BrowserPreviewTab[],
  tabOrder: string[] = [],
): string[] {
  const ids = [...tabs.map((tab) => tab.id), ...browserTabs.map((tab) => tab.id)];
  const known = new Set(ids);
  const kept = tabOrder.filter((id) => known.has(id));
  const keptSet = new Set(kept);
  return [...kept, ...ids.filter((id) => !keptSet.has(id))];
}

export function previewTabStripIds(state: Pick<FilePreviewTabsSnapshot, 'tabs' | 'browserTabs'> & {
  tabOrder?: string[];
}): string[] {
  const visible = new Set([
    ...state.tabs.map((tab) => tab.id),
    ...state.browserTabs.filter((tab) => tab.expanded && !tab.embedded).map((tab) => tab.id),
  ]);
  return syncPreviewTabOrder(state.tabs, state.browserTabs, state.tabOrder).filter((id) => visible.has(id));
}

export function reorderPreviewTabOrder(
  tabOrder: string[],
  visibleIds: string[],
  tabId: string,
  toIndex: number,
): string[] {
  const from = visibleIds.indexOf(tabId);
  if (from < 0 || visibleIds.length <= 1) {
    return tabOrder.length ? tabOrder : visibleIds;
  }
  const clamped = Number.isFinite(toIndex)
    ? Math.max(0, Math.min(Math.floor(toIndex), visibleIds.length - 1))
    : from;
  if (from === clamped) {
    return tabOrder.length ? tabOrder : visibleIds;
  }
  const nextVisible = visibleIds.slice();
  const [item] = nextVisible.splice(from, 1);
  nextVisible.splice(clamped, 0, item);
  if (!tabOrder.length) return nextVisible;
  const queue = [...nextVisible];
  const visible = new Set(visibleIds);
  return [...tabOrder.map((id) => (visible.has(id) ? queue.shift()! : id)), ...queue];
}

function withTabOrder<T extends Partial<Pick<FilePreviewTabsState, 'tabs' | 'browserTabs'>>>(
  state: FilePreviewTabsSnapshot,
  patch: T,
): T & { tabOrder: string[] } {
  return {
    ...patch,
    tabOrder: syncPreviewTabOrder(
      patch.tabs ?? state.tabs,
      patch.browserTabs ?? state.browserTabs,
      state.tabOrder,
    ),
  };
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
  tabOrder: [],
  chatOpen: false,
  setPreviewChatOpen: (chatOpen) => set({ chatOpen }),
  open: (tab) => set((state) => {
    const path = normalizePreviewPath(displayFileRefPath(tab.ref, tab.cwd));
    const id = JSON.stringify(['file', path]);
    const next = { ...tab, id };
    return {
      ...withTabOrder(state, {
        tabs: state.tabs.some((item) => item.id === id)
          ? state.tabs.map((item) => item.id === id ? next : item)
          : [...state.tabs, next],
      }),
      activeId: id,
    };
  }),
  openBrowser: () => set((state) => {
    const id = newBrowserId();
    return {
      ...withTabOrder(state, {
        browserTabs: [...state.browserTabs.map((tab) => tab.expanded || tab.embedded ? tab : { ...tab, expanded: true }),
          { id, expanded: true }],
      }),
      activeId: id,
    };
  }),
  openAgentBrowser: (id, url, expanded = false) => set((state) => {
    const exists = state.browserTabs.some((tab) => tab.id === id);
    const nextTabs = exists
      ? state.browserTabs.map((tab) => {
        if (tab.id === id) return { ...tab, expanded, url, title: '', file: undefined };
        return !expanded && !tab.expanded && !tab.embedded ? { ...tab, expanded: true } : tab;
      })
      : [
        ...state.browserTabs.map((tab) => (!expanded && !tab.expanded && !tab.embedded ? { ...tab, expanded: true } : tab)),
        { id, expanded, url },
      ];
    const activeExpandedBrowser = nextTabs.some((tab) => tab.expanded && tab.id === state.activeId);
    return {
      ...withTabOrder(state, { browserTabs: nextTabs }),
      activeId: expanded ? id : activeExpandedBrowser ? null : state.activeId,
    };
  }),
  ensureEmbeddedBrowser: (id, url) => set((state) => {
    const existing = state.browserTabs.find((tab) => tab.id === id);
    if (existing) {
      if (!existing.embedded) return state;
      if (url && !existing.url && !existing.file) {
        return { browserTabs: state.browserTabs.map((tab) => tab.id === id ? { ...tab, url } : tab) };
      }
      return state;
    }
    return {
      ...withTabOrder(state, {
        browserTabs: [...state.browserTabs, { id, expanded: false, embedded: true, url: url || undefined }],
      }),
    };
  }),
  reattachBrowser: (tab) => set((state) => {
    const id = newBrowserId();
    return {
      ...withTabOrder(state, {
        browserTabs: [
          ...state.browserTabs.map((item) => item.expanded || item.embedded ? item : { ...item, expanded: true }),
          { id, expanded: true, url: tab.url, title: tab.title, file: tab.file },
        ],
      }),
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
    if (target.embedded) {
      // An embedded split browser owns exactly one surface tab; drop/pick a file
      // replaces its current preview instead of creating orphan tabs.
      return {
        browserTabs: state.browserTabs.map((tab) => tab.id === id
          ? { ...tab, file: files[0], url: undefined, title: undefined } : tab),
      };
    }

    const reuse = !newTabIfOccupied || (!target.url && !target.file);
    const added = files.slice(reuse ? 1 : 0).map((file) => ({ id: newBrowserId(), expanded: true, file }));
    return {
      ...withTabOrder(state, {
        browserTabs: [...state.browserTabs.map((tab) => {
          if (reuse && tab.id === id) tab = { ...tab, file: files[0], url: undefined, title: undefined };
          return added.length > 0 && !tab.expanded && !tab.embedded ? { ...tab, expanded: true } : tab;
        }), ...added],
      }),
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
    const next = [...browserTabs].reverse().find((item) => item.expanded && !item.embedded);
    return {
      ...withTabOrder(state, { browserTabs }),
      chatOpen: state.chatOpen && Boolean(state.tabs.length || next),
      activeId: state.activeId === id ? next?.id ?? null : state.activeId,
    };
  }),
  setBrowserExpanded: (id, expanded) => set((state) => {
    const target = state.browserTabs.find((item) => item.id === id);
    if (!target || target.embedded) return state;
    return {
      ...withTabOrder(state, {
        browserTabs: state.browserTabs.map((tab) => tab.id === id ? { ...tab, expanded }
          : !expanded && !tab.expanded && !tab.embedded ? { ...tab, expanded: true } : tab),
      }),
      activeId: expanded ? id : state.activeId === id ? null : state.activeId,
    };
  }),
  select: (activeId) => set({ activeId }),
  close: (id) => set((state) => {
    if (!state.tabs.some((item) => item.id === id)) return state;
    const tabs = state.tabs.filter((item) => item.id !== id);
    return {
      ...withTabOrder(state, { tabs }),
      chatOpen: state.chatOpen && (tabs.length > 0 || state.browserTabs.some((item) => item.expanded)),
      activeId: state.activeId === id ? null : state.activeId,
    };
  }),
  reorder: (id, toIndex) => set((state) => {
    const tabOrder = syncPreviewTabOrder(state.tabs, state.browserTabs, state.tabOrder);
    const visibleIds = previewTabStripIds({ ...state, tabOrder });
    const nextOrder = reorderPreviewTabOrder(tabOrder, visibleIds, id, toIndex);
    if (nextOrder === tabOrder || nextOrder.every((item, index) => item === tabOrder[index])) {
      return state;
    }
    return { tabOrder: nextOrder };
  }),
}));
