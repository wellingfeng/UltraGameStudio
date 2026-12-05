import { useEffect, useRef, useState } from 'react';
import { savePastedClipboardMedia } from '@/lib/clipboardMedia';
import { tauriAvailable } from '@/lib/tauri';
import { useStore } from '@/store/useStore';
import { TemporaryChat, handleChatAction } from './chat';
import { observeCurrentSource, type ContextSource } from './context';
import { temporaryChatDocument, TEMPORARY_CHAT_PERMISSIONS, TEMPORARY_CHAT_SANDBOX } from './document';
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
  const [document] = useState(() => temporaryChatDocument({ fileTab, pasteImages: tauriAvailable() }));

  useEffect(() => {
    const controller = new TemporaryChat(state => frame.current?.contentWindow?.postMessage({ scope: 'ugs-temporary-chat', type: 'state', state }, '*'), undefined, initialSource.current);
    controllerRef.current = controller;
    let disposed = false;
    const receive = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow) return;
      const action = event.data;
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

  return <iframe ref={frame} title={title} srcDoc={document} onLoad={syncSendShortcut}
    sandbox={TEMPORARY_CHAT_SANDBOX} allow={TEMPORARY_CHAT_PERMISSIONS} referrerPolicy="no-referrer"
    hidden={hidden} />;
}
