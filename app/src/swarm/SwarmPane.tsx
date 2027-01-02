import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { Square, X } from 'lucide-react';
import type { GatewaySelection } from '@/core/ir';
import SwarmBoardTab from './SwarmBoardTab';
import SwarmMembersTab from './SwarmMembersTab';
import SwarmGraphTab from './SwarmGraphTab';
import { steerSwarm, stopSwarm, stopSwarmMember } from './swarmEngine';
import { useSwarmStore } from './useSwarmStore';
import './swarm.css';

const SWARM_PANE_WIDTH_KEY = 'ultragamestudio.swarmPaneWidth.v1';

interface SwarmPaneProps {
  chatSessionKey: string;
  selection?: GatewaySelection;
  embedded?: boolean;
}

function loadSavedWidth(): number | null {
  try {
    const raw = window.localStorage.getItem(SWARM_PANE_WIDTH_KEY);
    if (!raw) return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed >= 340 && parsed <= 960 ? parsed : null;
  } catch {
    return null;
  }
}

export default function SwarmPane({ chatSessionKey, selection, embedded = false }: SwarmPaneProps) {
  const paneOpen = useSwarmStore((s) => s.paneOpen);
  const activeTab = useSwarmStore((s) => s.activeTab);
  const selectedMemberName = useSwarmStore((s) => s.selectedMemberName);
  const boardFilterMember = useSwarmStore((s) => s.boardFilterMember);
  const session = useSwarmStore((s) => s.sessionsByChatKey[chatSessionKey]);

  const closePane = useSwarmStore((s) => s.closePane);
  const setActiveTab = useSwarmStore((s) => s.setActiveTab);
  const selectMember = useSwarmStore((s) => s.selectMember);
  const setBoardFilterMember = useSwarmStore((s) => s.setBoardFilterMember);
  const markBoardRead = useSwarmStore((s) => s.markBoardRead);

  const [width, setWidth] = useState<number | null>(() => loadSavedWidth());
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<{ startX: number; startWidth: number } | null>(null);

  useEffect(() => {
    if (!dragging) return;
    const onMove = (e: MouseEvent) => {
      if (!dragRef.current) return;
      const delta = dragRef.current.startX - e.clientX;
      const next = Math.max(340, Math.min(920, dragRef.current.startWidth + delta));
      setWidth(next);
    };
    const onUp = () => {
      setDragging(false);
      dragRef.current = null;
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [dragging]);

  useEffect(() => {
    if (width === null) return;
    try {
      window.localStorage.setItem(SWARM_PANE_WIDTH_KEY, String(width));
    } catch {
      /* ignore */
    }
  }, [width]);

  const handleMarkRead = useCallback(() => {
    markBoardRead(chatSessionKey);
  }, [chatSessionKey, markBoardRead]);

  if (!session || (!paneOpen && !embedded)) return null;

  const isLive = session.status === 'planning' || session.status === 'running';
  const subagentCount = session.members.filter((m) => m.role !== 'coordinator').length;

  return (
    <aside
      className={`ugs-swarm-pane${embedded ? ' ugs-swarm-pane--embedded' : ''}`}
      aria-label="Swarm UI"
      data-testid="swarm-pane"
      style={
        embedded || width === null
          ? undefined
          : ({ '--ugs-swarm-pane-width': `${width}px` } as CSSProperties)
      }
    >
      {!embedded && (
        <div
          className="ugs-swarm-resize-handle"
          data-dragging={dragging}
          onMouseDown={(e) => {
            const paneEl = e.currentTarget.parentElement;
            dragRef.current = {
              startX: e.clientX,
              startWidth: paneEl ? paneEl.getBoundingClientRect().width : 460,
            };
            setDragging(true);
          }}
        />
      )}

      <header className="ugs-swarm-header">
        <div className="ugs-swarm-title-group">
          <span className="ugs-swarm-title" title={session.title}>
            {session.title}
          </span>
        </div>

        <div className="ugs-swarm-header-actions">
          <span className="ugs-swarm-live-pill" data-live={isLive}>
            <span className="ugs-swarm-live-dot" />
            {isLive ? 'Live' : session.status}
          </span>
          {isLive && (
            <button
              type="button"
              className="ugs-swarm-icon-btn"
              title="Stop swarm"
              aria-label="Stop swarm"
              onClick={() => stopSwarm(chatSessionKey)}
            >
              <Square size={13} />
            </button>
          )}
          {!embedded && (
            <button
              type="button"
              className="ugs-swarm-icon-btn"
              title="Close Swarm UI"
              aria-label="Close Swarm UI"
              onClick={closePane}
            >
              <X size={15} />
            </button>
          )}
        </div>
      </header>

      <nav className="ugs-swarm-tabs" aria-label="Swarm tabs">
        <button
          type="button"
          className="ugs-swarm-tab"
          data-active={activeTab === 'board'}
          onClick={() => setActiveTab('board')}
        >
          Board <span className="ugs-swarm-tab-count">{session.posts.length}</span>
        </button>
        <button
          type="button"
          className="ugs-swarm-tab"
          data-active={activeTab === 'members'}
          onClick={() => setActiveTab('members')}
        >
          Members <span className="ugs-swarm-tab-count">{subagentCount}</span>
        </button>
        <button
          type="button"
          className="ugs-swarm-tab"
          data-active={activeTab === 'graph'}
          onClick={() => setActiveTab('graph')}
        >
          Graph
        </button>
      </nav>

      {activeTab === 'board' && (
        <SwarmBoardTab
          session={session}
          filterMember={boardFilterMember}
          onFilterMemberChange={setBoardFilterMember}
          onMarkRead={handleMarkRead}
          onSendPost={(text) => {
            void steerSwarm({
              chatSessionKey,
              body: text,
              selection,
            });
          }}
        />
      )}

      {activeTab === 'members' && (
        <SwarmMembersTab
          session={session}
          selectedMemberName={selectedMemberName}
          onSelectMember={selectMember}
          onSteerMember={(memberName, instruction) => {
            void steerSwarm({
              chatSessionKey,
              body: instruction,
              targetMember: memberName,
              selection,
            });
          }}
          onStopMember={(memberName) => stopSwarmMember(chatSessionKey, memberName)}
        />
      )}

      {activeTab === 'graph' && (
        <SwarmGraphTab
          session={session}
          onSelectNode={(memberName) => {
            selectMember(memberName);
            setActiveTab('members');
          }}
        />
      )}
    </aside>
  );
}
