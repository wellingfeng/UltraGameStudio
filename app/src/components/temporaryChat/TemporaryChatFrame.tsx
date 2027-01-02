import { useEffect, useRef, useState } from 'react';
import { savePastedClipboardMedia } from '@/lib/clipboardMedia';
import {
  PROJECT_FILE_DRAG_END_EVENT,
  PROJECT_FILE_DRAG_MOVE_EVENT,
  type ProjectFileDragEndDetail,
  type ProjectFileDragMoveDetail,
} from '@/lib/projectFileDrag';
import { tauriAvailable } from '@/lib/tauri';
import { useStore } from '@/store/useStore';
import { TemporaryChat, handleChatAction } from './chat';
import { observeCurrentSource, type ContextSource } from './context';
import { temporaryChatDocument, TEMPORARY_CHAT_PERMISSIONS, TEMPORARY_CHAT_SANDBOX } from './document';
import TemporaryChatVisualModal, { type ExpandedVisualPayload } from './TemporaryChatVisualModal';
import type { TemporaryChatVisualTheme, TemporaryChatVisualUiState } from './visuals';
import {
  nativePointInsideElement,
  postTemporaryChatDropActive,
  postTemporaryChatDroppedPaths,
  temporaryChatFramePointInsideFrame,
} from './fileDrop';
import { useTemporaryChatSendShortcut } from './useTemporaryChatSendShortcut';

// The frame and controller live together so hidden file tabs keep their own conversation.
export default function TemporaryChatFrame({ source, title, hidden = false, fileTab = false, followSource = false, updateSource = false }: {
  source?: ContextSource; title: string; hidden?: boolean; fileTab?: boolean; followSource?: boolean; updateSource?: boolean;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const syncSendShortcut = useTemporaryChatSendShortcut(frame);
  const initialSource = useRef(source);
  const pasteCwd = useRef(source?.cwd);
  const controllerRef = useRef<TemporaryChat | null>(null);
  const [document] = useState(() => temporaryChatDocument({ fileTab, pasteImages: tauriAvailable(), hostExpand: true }));
  const [expandedVisual, setExpandedVisual] = useState<ExpandedVisualPayload | null>(null);

  useEffect(() => {
    const controller = new TemporaryChat(state => frame.current?.contentWindow?.postMessage({ scope: 'ugs-temporary-chat', type: 'state', state }, '*'), undefined, initialSource.current);
    controllerRef.current = controller;
    let disposed = false;
    const receive = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow) return;
      const action = event.data;
      if (action?.scope === 'ugs-temporary-chat' && action.type === 'expand-visual') {
        if (typeof action.raw === 'string' && action.raw.length > 0 && action.raw.length <= 65536) {
          const theme: TemporaryChatVisualTheme = action.theme === 'dark' ? 'dark' : 'paper';
          const uiState = action.uiState && typeof action.uiState === 'object' && !Array.isArray(action.uiState)
            ? (action.uiState as TemporaryChatVisualUiState) : undefined;
          setExpandedVisual({ raw: action.raw, uiState, theme });
        }
        return;
      }
      if (action?.scope === 'ugs-temporary-chat' && action.type === 'paste-images') {
        if (!tauriAvailable() || !Number.isSafeInteger(action.id) || !Array.isArray(action.files) || !action.files.length ||
          !action.files.every((file: unknown) => file instanceof File && (!file.type || file.type.startsWith('image/')))) return;
        const cwd = pasteCwd.current || useStore.getState().composer.workspace;
        void Promise.allSettled((action.files as File[]).map(file => savePastedClipboardMedia(file, cwd))).then(results => {
          if (disposed || event.source !== frame.current?.contentWindow) return;
          const paths = results.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
          const failure = results.find(result => result.status === 'rejected');
          const error = failure ? `${results.length === 1 ? '截图保存失败' : '有截图保存失败'}：${failure.reason instanceof Error ? failure.reason.message : String(failure.reason)}` : '';
          frame.current?.contentWindow?.postMessage({ scope: 'ugs-temporary-chat', type: 'paste-result', id: action.id, paths, error }, '*');
        });
        return;
      }
      handleChatAction(controller, action);
    };
    window.addEventListener('message', receive);
    const stopObserving = followSource ? observeCurrentSource(next => {
      pasteCwd.current = next?.cwd;
      controller.setSource(next);
    }) : undefined;
    void controller.refresh();
    return () => { disposed = true; stopObserving?.(); window.removeEventListener('message', receive); controllerRef.current = null; controller.dispose(); };
  }, [followSource]);

  useEffect(() => {
    if (!updateSource) return;
    pasteCwd.current = source?.cwd;
    controllerRef.current?.setSource(source);
  }, [updateSource, source?.key, source?.cwd]);

  useEffect(() => {
    let disposed = false;
    let unlistenNative: (() => void) | undefined;
    let dropActive = false;
    const setDropActive = (active: boolean) => {
      if (active === dropActive) return;
      dropActive = active;
      postTemporaryChatDropActive(frame.current, active);
    };
    const acceptNativeDrop = (paths: string[]) => {
      setDropActive(false);
      postTemporaryChatDroppedPaths(frame.current, paths);
    };
    const onProjectDragMove = (event: Event) => {
      const detail = (event as CustomEvent<ProjectFileDragMoveDetail>).detail;
      if (!detail?.paths?.length) return;
      setDropActive(temporaryChatFramePointInsideFrame(frame.current, detail));
    };
    const onProjectDragEnd = (event: Event) => {
      const detail = (event as CustomEvent<ProjectFileDragEndDetail>).detail;
      const inside = !!detail?.paths?.length && temporaryChatFramePointInsideFrame(frame.current, detail);
      setDropActive(false);
      if (inside) postTemporaryChatDroppedPaths(frame.current, detail.paths);
    };
    window.addEventListener(PROJECT_FILE_DRAG_MOVE_EVENT, onProjectDragMove);
    window.addEventListener(PROJECT_FILE_DRAG_END_EVENT, onProjectDragEnd);
    if (tauriAvailable()) {
      void import('@tauri-apps/api/webview').then(({ getCurrentWebview }) =>
        getCurrentWebview().onDragDropEvent(({ payload }) => {
          if (disposed) return;
          const iframe = frame.current;
          if (!iframe || iframe.hidden) return;
          if (payload.type === 'leave') {
            setDropActive(false);
            return;
          }
          const inside = nativePointInsideElement(iframe, payload.position);
          if (payload.type === 'enter' || payload.type === 'over') {
            setDropActive(inside);
            return;
          }
          if (payload.type === 'drop') {
            setDropActive(false);
            if (inside && payload.paths.length) acceptNativeDrop(payload.paths);
          }
        }),
      ).then((stop) => {
        if (disposed) stop();
        else unlistenNative = stop;
      }).catch(() => undefined);
    }
    return () => {
      disposed = true;
      window.removeEventListener(PROJECT_FILE_DRAG_MOVE_EVENT, onProjectDragMove);
      window.removeEventListener(PROJECT_FILE_DRAG_END_EVENT, onProjectDragEnd);
      unlistenNative?.();
    };
  }, []);

  return <>
    <iframe ref={frame} title={title} srcDoc={document} onLoad={syncSendShortcut}
      sandbox={TEMPORARY_CHAT_SANDBOX} allow={TEMPORARY_CHAT_PERMISSIONS} referrerPolicy="no-referrer"
      hidden={hidden} />
    <TemporaryChatVisualModal
      payload={expandedVisual}
      onClose={() => setExpandedVisual(null)}
      onToggleTheme={(next) => {
        controllerRef.current?.setVisualTheme(next);
        setExpandedVisual((current) => current ? { ...current, theme: next } : null);
      }}
    />
  </>;
}
