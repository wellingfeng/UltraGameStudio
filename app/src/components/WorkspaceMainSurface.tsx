import { useCallback, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { X } from 'lucide-react';
import AIDock from '@/panels/AIDock';
import MessagePlatformsPanel from '@/panels/MessagePlatformsPanel';
import ScheduledTasksPanel from '@/panels/ScheduledTasksPanel';
import ArtifactsPanel from '@/panels/DownloadsModal';
import BotsPanel from '@/panels/BotsPanel';
import { useStore } from '@/store/useStore';
import { useFilePreviewTabs } from '@/store/filePreviewTabs';
import { sessionSource } from '@/components/temporaryChat/context';
import { PreviewChatResizeHandle, usePreviewChatWidth } from '@/components/temporaryChat/PreviewChatResize';
import TemporaryChatFrame from '@/components/temporaryChat/TemporaryChatFrame';
import SwarmPane from '@/swarm/SwarmPane';
import { getExplicitActiveGatewaySelection } from '@/lib/gatewayConfig';
import { useMainSurface } from './MainSurface';

const SESSION_CHAT_OPEN_PREFIX = 'ultragamestudio.sessionChatOpen.v1:';
const SESSION_CHAT_WIDTH_KEY = 'ultragamestudio.sessionChatWidth.v1';

type SessionChatTarget = { sessionId: string; workspace: string };

function wasSessionChatOpen(key: string): boolean {
  try { return window.localStorage.getItem(key) === 'true'; }
  catch { return false; }
}

export default function WorkspaceMainSurface() {
  const locale = useStore((s) => s.locale);
  const assetCenterEnabled = useStore((s) => s.assetCenterEnabled);
  const { surface, setSurface } = useMainSurface();
  const returnToChat = useCallback(() => setSurface('chat'), [setSurface]);
  const sessionId = useStore((s) => s.activeSessionId);
  const workspaceId = useStore((s) => s.activeWorkspaceId);
  const workspace = useStore((s) => s.composer?.workspace ?? '');
  const panelKey = sessionId ? SESSION_CHAT_OPEN_PREFIX + JSON.stringify([workspaceId, sessionId]) : null;
  const swarmSessionKey = `${workspaceId ?? ''}:${sessionId ?? ''}`;
  const activeGatewaySelection = getExplicitActiveGatewaySelection();
  const [sessionChats, setSessionChats] = useState(() => new Map<string, SessionChatTarget | null>());
  const { width, resize } = usePreviewChatWidth(SESSION_CHAT_WIDTH_KEY);
  const activeChatOpen = Boolean(panelKey && sessionChats.get(panelKey));
  const activePreviewId = useFilePreviewTabs((s) => s.activeId);
  const previewChatOpen = useFilePreviewTabs((s) => s.chatOpen);
  const setPreviewChatOpen = useFilePreviewTabs((s) => s.setPreviewChatOpen);
  const previewActive = Boolean(activePreviewId);
  const previousPreviewActive = useRef(previewActive);

  useLayoutEffect(() => {
    if (!panelKey || !sessionId) return;
    setSessionChats((previous) => {
      const target = previous.get(panelKey);
      if (target === null || target?.workspace === workspace) return previous;
      if (!target && !wasSessionChatOpen(panelKey)) return previous;
      return new Map(previous).set(panelKey, { sessionId, workspace });
    });
  }, [panelKey, sessionId, workspace]);

  function setSessionChat(key: string, target: SessionChatTarget | null) {
    setSessionChats((previous) => new Map(previous).set(key, target));
    try {
      if (target) window.localStorage.setItem(key, 'true');
      else window.localStorage.removeItem(key);
    } catch { /* Keep the current state in memory when storage is unavailable. */ }
  }

  // 右侧随手聊跟随主区域切换：会话随手聊与文件/网页随手聊各自保留内容，但开关状态随激活视图转移。
  useLayoutEffect(() => {
    const wasPreviewActive = previousPreviewActive.current;
    previousPreviewActive.current = previewActive;
    if (previewActive === wasPreviewActive) return;
    if (previewActive) {
      if (activeChatOpen) setPreviewChatOpen(true);
      return;
    }
    if (previewChatOpen && panelKey && sessionId) {
      setSessionChat(panelKey, { sessionId, workspace });
    }
  }, [previewActive, activeChatOpen, previewChatOpen, panelKey, sessionId, workspace, setPreviewChatOpen]);

  return <>
    {/* Keep drafts, previews and running turns mounted while viewing platform settings. */}
    <div hidden={surface !== 'chat'} className="h-full min-h-0 [&:not([hidden])]:flex" data-ugs-chat-surface>
      <div className="min-w-0 flex-1">
        <AIDock layout="chat" onOpenSessionChat={panelKey && sessionId && !activeChatOpen
          ? () => setSessionChat(panelKey, { sessionId, workspace }) : undefined} />
      </div>
      {/* Keep an open frame alive while another session is selected. */}
      {Array.from(sessionChats, ([key, target]) => target && <aside key={key} className="ugs-preview-chat"
        hidden={key !== panelKey || previewActive} aria-label="会话随手聊" data-resized={width !== null}
        data-file-preview-ignore-outside-pointer="true"
        style={width === null ? undefined : { '--ugs-preview-chat-width': `${width}px` } as CSSProperties}>
        <PreviewChatResizeHandle onResize={resize} storageKey={SESSION_CHAT_WIDTH_KEY} />
        <div className="ugs-preview-chat-heading">
          <span className="ugs-preview-chat-mark" aria-hidden="true">✦</span><span>会话随手聊</span>
          <button type="button" aria-label="关闭会话随手聊" title="关闭随手聊" onClick={() => setSessionChat(key, null)}>
            <X size={15} />
          </button>
        </div>
        <TemporaryChatFrame source={sessionSource(target.sessionId, target.workspace)} title="会话随手聊" updateSource />
      </aside>)}
      <SwarmPane chatSessionKey={swarmSessionKey} selection={activeGatewaySelection ?? undefined} />
    </div>
    {surface === 'message-platforms' && <MessagePlatformsPanel onClose={returnToChat} />}
    {surface === 'scheduled-tasks' && <ScheduledTasksPanel locale={locale} onClose={returnToChat} />}
    {surface === 'artifacts' && assetCenterEnabled && <ArtifactsPanel locale={locale} onClose={returnToChat} />}
    {surface === 'bots' && <BotsPanel onClose={returnToChat} />}
  </>;
}
