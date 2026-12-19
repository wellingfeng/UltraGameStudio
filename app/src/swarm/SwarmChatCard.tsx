import { Layers, Square } from 'lucide-react';
import { stopSwarm } from './swarmEngine';
import { useSwarmStore } from './useSwarmStore';

interface SwarmChatCardProps {
  chatSessionKey: string;
  locale: 'zh-CN' | 'en-US';
}

export default function SwarmChatCard({
  chatSessionKey,
  locale,
}: SwarmChatCardProps) {
  const session = useSwarmStore((s) => s.sessionsByChatKey[chatSessionKey]);
  const openPane = useSwarmStore((s) => s.openPane);

  if (!session) return null;

  const runningSubagents = session.members.filter(
    (m) => m.role !== 'coordinator' && m.status === 'working',
  ).length;
  const isLive = session.status === 'planning' || session.status === 'running';

  return (
    <div className="ugs-swarm-chat-card" data-testid="swarm-chat-card">
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
        }}
      >
        <button
          type="button"
          className="ugs-swarm-open-btn"
          onClick={() => openPane()}
        >
          <Layers size={14} />
          {locale === 'zh-CN' ? '打开 Swarm UI' : 'Open the Swarm UI'}
        </button>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, whiteSpace: 'nowrap' }}>
          <span style={{ fontSize: 12, opacity: 0.72 }}>
            {runningSubagents > 0
              ? locale === 'zh-CN'
                ? `${runningSubagents} 个子智能体运行中`
                : `${runningSubagents} subagent${runningSubagents === 1 ? '' : 's'} running`
              : locale === 'zh-CN'
                ? `状态：${session.status} · ${session.posts.length} 条消息`
                : `${session.status} · ${session.posts.length} board posts`}
          </span>
          {isLive && (
            <button
              type="button"
              className="ugs-swarm-icon-btn"
              title={locale === 'zh-CN' ? '停止 Swarm' : 'Stop Swarm'}
              aria-label="Stop Swarm"
              onClick={() => stopSwarm(chatSessionKey)}
            >
              <Square size={12} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
