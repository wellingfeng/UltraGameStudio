import { useCallback, useEffect, type RefObject } from 'react';
import {
  describeShortcutBinding,
  loadShortcutSettings,
  subscribeShortcutSettings,
} from '@/lib/keyboardShortcuts';

export function useTemporaryChatSendShortcut(frame: RefObject<HTMLIFrameElement>) {
  const publish = useCallback((settings = loadShortcutSettings()) => {
    const binding = settings['temporary-chat-send'];
    frame.current?.contentWindow?.postMessage({
      scope: 'ugs-temporary-chat',
      type: 'send-shortcut',
      binding,
      label: describeShortcutBinding(binding),
    }, '*');
  }, [frame]);

  useEffect(() => subscribeShortcutSettings(publish), [publish]);
  return () => publish();
}
