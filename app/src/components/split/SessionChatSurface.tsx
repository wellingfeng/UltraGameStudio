import { useMemo } from 'react';
import { MessageSquare } from 'lucide-react';
import AIDock from '@/panels/AIDock';
import type { SplitTab } from '@/store/splitLayout';
import { useStore } from '@/store/useStore';
import type { SplitTranslate } from './SplitSurfaces';

export interface SessionChatSurfaceProps {
  tab: SplitTab;
  active: boolean;
  t: SplitTranslate;
  onOpenInPrimary: (sessionId: string, workspaceId?: string) => void;
  onOpenFileTab: (path: string, basename: string, cwd?: string) => void;
}

/**
 * Full 1:1 session-bound chat surface for split panes.
 * Renders the exact same AIDock stream and composer bound directly to this
 * pane's workspace/session pair so every split pane has identical composer
 * capabilities (channel/model, thinking, permissions, slash/skill/file/@/$
 * mentions, attachments, session options, voice, queue, and interactions).
 */
export default function SessionChatSurface({
  tab,
  active,
  t,
  onOpenInPrimary,
}: SessionChatSurfaceProps) {
  const sessionId = tab.sessionId ?? '';
  const sessions = useStore((s) => s.sessions);
  const activeWorkspaceId = useStore((s) => s.activeWorkspaceId);

  const workspaceId = useMemo(() => {
    if (tab.workspaceId) return tab.workspaceId;
    const fromSummary = sessions.find((item) => item.id === sessionId)?.workspaceId;
    return fromSummary ?? activeWorkspaceId ?? null;
  }, [activeWorkspaceId, sessionId, sessions, tab.workspaceId]);

  const boundSession = useMemo(
    () => (sessionId ? { workspaceId, sessionId } : null),
    [sessionId, workspaceId],
  );

  if (!boundSession) {
    return (
      <div className="ugs-split-session" data-session-id="" data-surface="session">
        <div className="ugs-split-session-placeholder">
          <MessageSquare size={22} aria-hidden="true" />
          <p>{t('sessionNotFound')}</p>
          <button
            type="button"
            className="ugs-split-session-link-btn"
            onClick={() => onOpenInPrimary(sessionId, workspaceId ?? undefined)}
          >
            {t('sessionOpenInPrimary')}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      className="ugs-split-session ugs-split-session--aidock"
      data-session-id={sessionId}
      data-surface="session"
    >
      <AIDock
        layout="chat"
        boundSession={boundSession}
        paneActive={active}
      />
    </div>
  );
}
