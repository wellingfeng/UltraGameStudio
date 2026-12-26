import { create } from 'zustand';
import type { FileRef } from '@/components/ai/lib/filePath';
import { previewLocalFile } from '@/lib/tauri';
import { useFilePreviewTabs } from '@/store/filePreviewTabs';
import { requestProjectRightPanelFilePreview } from '@/panels/projectRightPanelEvents';

export type FilePreviewMode = 'lightbox' | 'sidebar' | 'main';

export interface FilePreviewTarget {
  ref: FileRef;
  cwd?: string;
  previewFile?: typeof previewLocalFile;
  diffEnabled?: boolean;
  canOpenExternally?: boolean;
}

interface FilePreviewLightboxState {
  target: FilePreviewTarget | null;
  /** 窗口过窄放不下右侧边栏时，用右侧浮层承接“右侧预览”。 */
  sidebarFallback: boolean;
  surfaceSwitch: ((surface: 'chat') => void) | null;
  open: (target: FilePreviewTarget) => void;
  openSidebarFallback: (target: FilePreviewTarget) => void;
  close: () => void;
  registerSurfaceSwitch: (switcher: ((surface: 'chat') => void) | null) => void;
}

export const useFilePreviewLightbox = create<FilePreviewLightboxState>((set) => ({
  target: null,
  sidebarFallback: false,
  surfaceSwitch: null,
  open: (target) => set({ target, sidebarFallback: false }),
  openSidebarFallback: (target) => set({ target, sidebarFallback: true }),
  close: () => set({ target: null, sidebarFallback: false }),
  registerSurfaceSwitch: (surfaceSwitch) => set({ surfaceSwitch }),
}));

function switchSurfaceToChat(): void {
  useFilePreviewLightbox.getState().surfaceSwitch?.('chat');
}

export function openFilePreviewMode(mode: FilePreviewMode, target: FilePreviewTarget): void {
  const store = useFilePreviewLightbox.getState();
  if (mode === 'lightbox') {
    useFilePreviewTabs.getState().select(null);
    store.open(target);
    switchSurfaceToChat();
    return;
  }
  if (mode === 'sidebar') {
    const handled = requestProjectRightPanelFilePreview({
      ref: target.ref,
      cwd: target.cwd,
      lock: true,
    });
    useFilePreviewTabs.getState().select(null);
    switchSurfaceToChat();
    if (handled) {
      store.close();
    } else {
      store.openSidebarFallback(target);
    }
    return;
  }
  store.close();
  useFilePreviewTabs.getState().open({
    ref: target.ref,
    cwd: target.cwd,
    previewFile: target.previewFile ?? previewLocalFile,
    diffEnabled: target.diffEnabled ?? false,
    canOpenExternally: target.canOpenExternally ?? true,
  });
  switchSurfaceToChat();
}
