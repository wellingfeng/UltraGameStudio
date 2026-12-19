import { useEffect, useMemo, useState } from 'react';
import { Filter, Search, Send } from 'lucide-react';
import type { SwarmPost, SwarmSession } from './types';

interface SwarmBoardTabProps {
  session: SwarmSession;
  filterMember: string | null;
  onFilterMemberChange: (member: string | null) => void;
  onMarkRead: () => void;
  onSendPost: (text: string) => void;
}

function formatTime(ts: number): string {
  try {
    return new Date(ts).toLocaleTimeString([], {
      hour: 'numeric',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

function renderInlineCodeText(text: string): React.ReactNode {
  const parts = text.split(/(`[^`]+`)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('`') && part.endsWith('`') && part.length >= 2) {
      return (
        <code key={idx} className="ugs-swarm-inline-code">
          {part.slice(1, -1)}
        </code>
      );
    }
    return <span key={idx}>{part}</span>;
  });
}

export default function SwarmBoardTab({
  session,
  filterMember,
  onFilterMemberChange,
  onMarkRead,
  onSendPost,
}: SwarmBoardTabProps) {
  const [query, setQuery] = useState('');
  const [showFilterBar, setShowFilterBar] = useState(Boolean(filterMember));
  const [draft, setDraft] = useState('');

  const colorByName = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of session.members) map.set(m.name, m.color);
    map.set('user', '#60a5fa');
    return map;
  }, [session.members]);

  const filteredPosts = useMemo(() => {
    const q = query.trim().toLowerCase();
    return session.posts.filter((post) => {
      if (filterMember) {
        const involves =
          post.from === filterMember ||
          post.mentions.includes(filterMember) ||
          post.isBroadcast;
        if (!involves) return false;
      }
      if (!q) return true;
      return (
        post.body.toLowerCase().includes(q) ||
        post.from.toLowerCase().includes(q) ||
        post.mentions.some((m) => m.toLowerCase().includes(q)) ||
        (post.filesChanged?.some((f) => f.toLowerCase().includes(q)) ?? false)
      );
    });
  }, [session.posts, query, filterMember]);

  // Mark board read after user views it briefly
  useEffect(() => {
    const timer = window.setTimeout(() => onMarkRead(), 1500);
    return () => window.clearTimeout(timer);
  }, [session.posts.length, onMarkRead]);

  const firstUnreadIndex = useMemo(() => {
    if (session.lastReadSeq <= 0) return -1;
    return filteredPosts.findIndex((p) => p.seq > session.lastReadSeq);
  }, [filteredPosts, session.lastReadSeq]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = draft.trim();
    if (!trimmed) return;
    onSendPost(trimmed);
    setDraft('');
  };

  return (
    <div className="ugs-swarm-body">
      <div className="ugs-swarm-board-toolbar">
        <div className="ugs-swarm-search-wrap">
          <Search size={14} className="ugs-swarm-search-icon" />
          <input
            type="text"
            className="ugs-swarm-search-input"
            placeholder="Search"
            aria-label="Search swarm board"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <button
          type="button"
          className="ugs-swarm-icon-btn"
          title="Filter by member"
          aria-label="Filter by member"
          onClick={() => setShowFilterBar((prev) => !prev)}
        >
          <Filter size={14} />
        </button>
      </div>

      {(showFilterBar || filterMember) && (
        <div className="ugs-swarm-filter-chips">
          <button
            type="button"
            className="ugs-swarm-chip"
            data-active={filterMember === null}
            onClick={() => onFilterMemberChange(null)}
          >
            All
          </button>
          {session.members.map((m) => (
            <button
              key={m.name}
              type="button"
              className="ugs-swarm-chip"
              data-active={filterMember === m.name}
              onClick={() =>
                onFilterMemberChange(filterMember === m.name ? null : m.name)
              }
            >
              @{m.name}
            </button>
          ))}
        </div>
      )}

      <div className="ugs-swarm-board-list">
        {filteredPosts.length === 0 ? (
          <div style={{ padding: '24px 12px', textAlign: 'center', opacity: 0.65 }}>
            {session.status === 'planning'
              ? 'Coordinator is planning the swarm...'
              : 'No board messages match the current filter.'}
          </div>
        ) : (
          filteredPosts.map((post: SwarmPost, idx: number) => {
            const isUnread = session.lastReadSeq > 0 && post.seq > session.lastReadSeq;
            const avatarColor = colorByName.get(post.from) ?? '#94a3b8';
            return (
              <div key={post.id}>
                {idx === firstUnreadIndex && (
                  <div className="ugs-swarm-new-divider">New</div>
                )}
                <article
                  className="ugs-swarm-post-card"
                  data-unread={isUnread}
                >
                  <div
                    className="ugs-swarm-avatar"
                    style={{ backgroundColor: avatarColor }}
                    aria-hidden="true"
                  >
                    {post.from.slice(0, 2).toUpperCase()}
                  </div>
                  <div className="ugs-swarm-post-main">
                    <div className="ugs-swarm-post-meta">
                      <div className="ugs-swarm-post-route">
                        <span className="ugs-swarm-sender">@{post.from}</span>
                        {post.mentions.length > 0 && (
                          <>
                            <span className="ugs-swarm-mentions">→</span>
                            <span className="ugs-swarm-mentions">
                              {post.mentions.map((m) => `@${m}`).join(' ')}
                            </span>
                          </>
                        )}
                      </div>
                      <span className="ugs-swarm-post-seq">
                        #{post.seq} · {formatTime(post.timestamp)}
                      </span>
                    </div>
                    <div className="ugs-swarm-post-body">
                      {renderInlineCodeText(post.body)}
                    </div>
                    {post.filesChanged && post.filesChanged.length > 0 && (
                      <div className="ugs-swarm-files-row">
                        {post.filesChanged.map((file) => (
                          <span key={file} className="ugs-swarm-file-chip">
                            {file}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </article>
              </div>
            );
          })
        )}
      </div>

      <form className="ugs-swarm-composer" onSubmit={handleSubmit}>
        <input
          type="text"
          className="ugs-swarm-composer-input"
          placeholder="@verifier or @all post to board..."
          aria-label="Post to swarm board"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />
        <button
          type="submit"
          className="ugs-swarm-send-btn"
          disabled={!draft.trim()}
        >
          <Send size={13} />
        </button>
      </form>
    </div>
  );
}
