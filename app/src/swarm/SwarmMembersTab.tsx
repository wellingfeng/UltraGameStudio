import { useState } from 'react';
import { Send, Square } from 'lucide-react';
import type { SwarmMember, SwarmSession } from './types';

interface SwarmMembersTabProps {
  session: SwarmSession;
  selectedMemberName: string | null;
  onSelectMember: (name: string | null) => void;
  onSteerMember: (memberName: string, instruction: string) => void;
  onStopMember: (memberName: string) => void;
}

export default function SwarmMembersTab({
  session,
  selectedMemberName,
  onSelectMember,
  onSteerMember,
  onStopMember,
}: SwarmMembersTabProps) {
  const [drafts, setDrafts] = useState<Record<string, string>>({});

  const subagents = session.members.filter((m) => m.role !== 'coordinator');
  const coordinator = session.members.find((m) => m.role === 'coordinator');

  const renderMemberCard = (member: SwarmMember, label: string) => {
    const expanded = selectedMemberName === member.name;
    const draft = drafts[member.name] ?? '';

    const handleSend = (e: React.FormEvent) => {
      e.preventDefault();
      const trimmed = draft.trim();
      if (!trimmed) return;
      onSteerMember(member.name, trimmed);
      setDrafts((prev) => ({ ...prev, [member.name]: '' }));
    };

    return (
      <div
        key={member.name}
        className="ugs-swarm-member-card"
        data-selected={expanded}
      >
        <button
          type="button"
          className="ugs-swarm-member-row"
          onClick={() => onSelectMember(expanded ? null : member.name)}
        >
          <div className="ugs-swarm-member-left">
            <span
              className="ugs-swarm-dots-icon"
              style={{ color: member.color }}
              aria-hidden="true"
            >
              <span />
              <span />
              <span />
              <span />
            </span>
            <div style={{ minWidth: 0 }}>
              <div className="ugs-swarm-member-title">{label}</div>
              <div className="ugs-swarm-member-sub">
                {member.summary}
                {member.modelLabel ? ` · ${member.modelLabel}` : ''}
              </div>
            </div>
          </div>
          <span className="ugs-swarm-status-badge" data-status={member.status}>
            {member.status}
          </span>
        </button>

        {expanded && (
          <div className="ugs-swarm-member-detail">
            {member.ownedPaths.length > 0 && (
              <div className="ugs-swarm-files-row">
                {member.ownedPaths.map((p) => (
                  <span key={p} className="ugs-swarm-file-chip">
                    {p}
                  </span>
                ))}
              </div>
            )}

            <div className="ugs-swarm-member-logs">
              {member.logs.map((entry) => (
                <div
                  key={entry.id}
                  className="ugs-swarm-log-item"
                  data-dir={entry.direction}
                >
                  {entry.text}
                </div>
              ))}
              {member.liveOutput && (
                <div className="ugs-swarm-log-item" data-dir="output">
                  {member.liveOutput}
                </div>
              )}
              {member.logs.length === 0 && !member.liveOutput && (
                <div style={{ opacity: 0.6, fontSize: 12 }}>
                  Waiting for assignment...
                </div>
              )}
            </div>

            <form
              onSubmit={handleSend}
              style={{ display: 'flex', alignItems: 'center', gap: 6 }}
            >
              <input
                type="text"
                className="ugs-swarm-composer-input"
                placeholder={`Steer @${member.name}...`}
                aria-label={`Steer ${member.name}`}
                value={draft}
                onChange={(e) =>
                  setDrafts((prev) => ({ ...prev, [member.name]: e.target.value }))
                }
              />
              <button
                type="submit"
                className="ugs-swarm-send-btn"
                disabled={!draft.trim() || member.status === 'killed'}
              >
                <Send size={13} />
              </button>
              {member.status === 'working' && (
                <button
                  type="button"
                  className="ugs-swarm-icon-btn"
                  title={`Stop @${member.name}`}
                  aria-label={`Stop ${member.name}`}
                  onClick={() => onStopMember(member.name)}
                >
                  <Square size={13} />
                </button>
              )}
            </form>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="ugs-swarm-body">
      <div className="ugs-swarm-members-list">
        <div className="ugs-swarm-section-title">
          <span>Subagents</span>
          <span className="ugs-swarm-section-badge">{subagents.length}</span>
        </div>
        {subagents.map((m) =>
          renderMemberCard(m, `Swarm Worker (${m.name})`),
        )}

        {coordinator && (
          <>
            <div className="ugs-swarm-section-title" style={{ marginTop: 8 }}>
              <span>Coordinator</span>
            </div>
            {renderMemberCard(coordinator, 'Coordinator (coordinator)')}
          </>
        )}
      </div>
    </div>
  );
}
