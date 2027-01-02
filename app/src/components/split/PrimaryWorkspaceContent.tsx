import { useEffect, useMemo, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import WorkspaceMainSurface from '@/components/WorkspaceMainSurface';
import { useMainSurface } from '@/components/MainSurface';
import { useFilePreviewTabs } from '@/store/filePreviewTabs';
import { PROJECT_RIGHT_PANEL_VISIBILITY_EVENT } from '@/panels/projectRightPanelEvents';
import { hasProjectFileDragData, nativeFileDropTarget } from '@/lib/projectFileDrag';
import { tauriAvailable } from '@/lib/tauri';
import BrowserPane from '@/components/floatingTools/BrowserPane';
import '@/components/floatingTools/floatingTools.css';

/**
 * The existing single-surface workspace (AIDock + classic side browsers + file
 * previews + session scratch). It can be hosted by the default single split
 * pane or by any leaf that carries the `primary` surface tab.
 */
export default function PrimaryWorkspaceContent({ active = true }: { active?: boolean }) {
  const { surface } = useMainSurface();
  const browserTabs = useFilePreviewTabs((state) => state.browserTabs);
  const classicTabs = useMemo(() => browserTabs.filter((tab) => !tab.embedded), [browserTabs]);
  const activePreviewId = useFilePreviewTabs((state) => state.activeId);
  const expandedActive = classicTabs.some((tab) => tab.expanded && tab.id === activePreviewId);
  const [projectDragging, setProjectDragging] = useState(false);

  useEffect(() => {
    const start = (event: DragEvent) => {
      if (event.dataTransfer && hasProjectFileDragData(event.dataTransfer)) setProjectDragging(true);
    };
    const stop = () => setProjectDragging(false);
    window.addEventListener('dragstart', start);
    window.addEventListener('drop', stop, true);
    window.addEventListener('dragend', stop, true);
    return () => {
      window.removeEventListener('dragstart', start);
      window.removeEventListener('drop', stop, true);
      window.removeEventListener('dragend', stop, true);
    };
  }, []);

  useEffect(() => {
    if (!tauriAvailable()) return;
    let disposed = false;
    const openFiles = (panel: HTMLElement | null, paths: string[]) => {
      const id = panel?.dataset.ugsBrowserPanel;
      if (!disposed && id && !panel.hidden) useFilePreviewTabs.getState().openBrowserFiles(id, paths);
    };
    const unlistenMain = import('@tauri-apps/api/webview').then(({ getCurrentWebview }) =>
      getCurrentWebview().onDragDropEvent(({ payload }) => {
        if (payload.type === 'drop') {
          openFiles(nativeFileDropTarget(payload.position)?.closest<HTMLElement>('[data-ugs-browser-panel]') ?? null, payload.paths);
        }
      }),
    ).catch(() => undefined);
    const unlistenPage = listen<{ browserId: string; paths: string[] }>('ugs:browser-file-drop', ({ payload }) => {
      openFiles(document.getElementById(`ugs-floating-browser-${payload.browserId}`), payload.paths);
    }).catch(() => undefined);
    const unlistenAgentOpen = listen<{ browserId: string; url: string; expanded?: boolean }>('ugs:browser-agent-open', ({ payload }) => {
      if (disposed || !payload?.browserId || !payload?.url) return;
      useFilePreviewTabs.getState().openAgentBrowser(payload.browserId, payload.url, Boolean(payload.expanded));
    }).catch(() => undefined);
    const unlistenAgentClose = listen<{ browserId: string }>('ugs:browser-agent-close', ({ payload }) => {
      if (disposed || !payload?.browserId) return;
      useFilePreviewTabs.getState().closeBrowser(payload.browserId);
    }).catch(() => undefined);
    return () => {
      disposed = true;
      void unlistenMain.then((stop) => stop?.());
      void unlistenPage.then((stop) => stop?.());
      void unlistenAgentOpen.then((stop) => stop?.());
      void unlistenAgentClose.then((stop) => stop?.());
    };
  }, []);

  useEffect(() => {
    const onVisibility = (event: Event) => {
      const detail = (event as CustomEvent<{ open: boolean }>).detail;
      if (detail?.open) {
        useFilePreviewTabs.getState().browserTabs.filter((tab) => !tab.expanded && !tab.embedded)
          .forEach((tab) => useFilePreviewTabs.getState().closeBrowser(tab.id));
      }
    };
    window.addEventListener(PROJECT_RIGHT_PANEL_VISIBILITY_EVENT, onVisibility);
    return () => window.removeEventListener(PROJECT_RIGHT_PANEL_VISIBILITY_EVENT, onVisibility);
  }, []);

  useEffect(() => {
    if (surface !== 'chat') {
      useFilePreviewTabs.getState().browserTabs.filter((tab) => !tab.expanded && !tab.embedded)
        .forEach((tab) => useFilePreviewTabs.getState().closeBrowser(tab.id));
    }
  }, [surface]);

  return <div className="ugs-primary-workspace" data-active={active ? 'true' : 'false'}>
    <div className="ugs-workspace-chat-region" hidden={!active}>
      <WorkspaceMainSurface />
    </div>
    {classicTabs.map((tab) => <BrowserPane key={tab.id} browserId={tab.id} expanded={tab.expanded} file={tab.file} initialUrl={tab.url} projectDragging={projectDragging}
      visible={active && surface === 'chat' && (tab.expanded ? activePreviewId === tab.id : !expandedActive)}
      onExpandedChange={(expanded) => useFilePreviewTabs.getState().setBrowserExpanded(tab.id, expanded)}
      onClose={() => useFilePreviewTabs.getState().closeBrowser(tab.id)} />)}
  </div>;
}
