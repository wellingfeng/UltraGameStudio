import { useEffect, useMemo, useState } from 'react';
import { ChevronLeft, Pause, Play, SkipBack } from 'lucide-react';
import { buildSwarmGraphSnapshot, type SwarmGraphEdge, type SwarmGraphNode } from './swarmGraph';
import type { SwarmSession } from './types';

interface SwarmGraphTabProps {
  session: SwarmSession;
  onSelectNode?: (memberName: string) => void;
}

const SPEEDS = [1, 2, 5] as const;

function curvedEdgePath(
  from: SwarmGraphNode,
  to: SwarmGraphNode,
  hasReverse: boolean,
): { d: string; labelX: number; labelY: number } {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dist = Math.hypot(dx, dy) || 1;
  const ux = dx / dist;
  const uy = dy / dist;

  // Shorten endpoints so arrows land neatly on node pill edges
  const startOffset = 34;
  const endOffset = 38;
  const sx = from.x + ux * startOffset;
  const sy = from.y + uy * startOffset;
  const ex = to.x - ux * endOffset;
  const ey = to.y - uy * endOffset;

  // Perpendicular curve offset
  const curve = hasReverse ? 28 : 16;
  const nx = -uy;
  const ny = ux;
  const cx = (sx + ex) / 2 + nx * curve;
  const cy = (sy + ey) / 2 + ny * curve;

  // Midpoint on quadratic bezier t=0.5
  const labelX = 0.25 * sx + 0.5 * cx + 0.25 * ex;
  const labelY = 0.25 * sy + 0.5 * cy + 0.25 * ey;

  return {
    d: `M ${sx.toFixed(1)} ${sy.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${ex.toFixed(1)} ${ey.toFixed(1)}`,
    labelX,
    labelY,
  };
}

export default function SwarmGraphTab({
  session,
  onSelectNode,
}: SwarmGraphTabProps) {
  const totalPosts = session.posts.length;
  const [live, setLive] = useState(true);
  const [cursor, setCursor] = useState(totalPosts);
  const [playing, setPlaying] = useState(false);
  const [hideInactive, setHideInactive] = useState(false);
  const [expandAll, setExpandAll] = useState(false);
  const [evenPacing, setEvenPacing] = useState(true);
  const [speedIndex, setSpeedIndex] = useState(0);

  const speed = SPEEDS[speedIndex];
  const effectiveCursor = live ? totalPosts : Math.min(cursor, totalPosts);

  useEffect(() => {
    if (live) {
      setCursor(totalPosts);
    }
  }, [live, totalPosts]);

  useEffect(() => {
    if (!playing) return;
    if (effectiveCursor >= totalPosts) {
      setPlaying(false);
      setLive(true);
      return;
    }
    const baseMs = evenPacing ? 900 : 650;
    const interval = window.setInterval(() => {
      setCursor((prev) => {
        if (prev + 1 >= totalPosts) {
          setPlaying(false);
          setLive(true);
          return totalPosts;
        }
        return prev + 1;
      });
    }, Math.max(150, Math.round(baseMs / speed)));
    return () => window.clearInterval(interval);
  }, [playing, effectiveCursor, totalPosts, evenPacing, speed]);

  const snapshot = useMemo(
    () =>
      buildSwarmGraphSnapshot({
        session,
        visibleCount: effectiveCursor,
        hideInactive,
        expandAll,
      }),
    [session, effectiveCursor, hideInactive, expandAll],
  );

  const nodeByName = useMemo(() => {
    const map = new Map<string, SwarmGraphNode>();
    for (const n of snapshot.nodes) map.set(n.name, n);
    return map;
  }, [snapshot.nodes]);

  const reverseEdgeSet = useMemo(() => {
    const set = new Set<string>();
    for (const e of snapshot.edges) set.add(`${e.from}->${e.to}`);
    return set;
  }, [snapshot.edges]);

  const handleTogglePlay = () => {
    if (totalPosts === 0) return;
    if (playing) {
      setPlaying(false);
      return;
    }
    if (effectiveCursor >= totalPosts) {
      setLive(false);
      setCursor(1);
    } else {
      setLive(false);
    }
    setPlaying(true);
  };

  return (
    <div className="ugs-swarm-graph-wrap">
      <div className="ugs-swarm-playback-bar">
        <button
          type="button"
          className="ugs-swarm-icon-btn"
          title="Reset timeline"
          aria-label="Reset timeline"
          onClick={() => {
            setPlaying(false);
            setLive(false);
            setCursor(0);
          }}
        >
          <SkipBack size={14} />
        </button>
        <button
          type="button"
          className="ugs-swarm-icon-btn"
          title="Step back"
          aria-label="Step back"
          onClick={() => {
            setPlaying(false);
            setLive(false);
            setCursor(Math.max(0, effectiveCursor - 1));
          }}
        >
          <ChevronLeft size={14} />
        </button>
        <button
          type="button"
          className="ugs-swarm-icon-btn"
          title={playing ? 'Pause replay' : 'Play replay'}
          aria-label={playing ? 'Pause replay' : 'Play replay'}
          onClick={handleTogglePlay}
        >
          {playing ? <Pause size={14} /> : <Play size={14} />}
        </button>

        <input
          type="range"
          className="ugs-swarm-slider"
          min={0}
          max={Math.max(1, totalPosts)}
          value={effectiveCursor}
          aria-label="Timeline scrubber"
          onChange={(e) => {
            const val = Number(e.target.value);
            setPlaying(false);
            setCursor(val);
            setLive(val >= totalPosts);
          }}
        />

        <button
          type="button"
          className="ugs-swarm-live-pill"
          data-live={live}
          onClick={() => {
            setPlaying(false);
            setLive(true);
            setCursor(totalPosts);
          }}
          style={{ border: 'none', cursor: 'pointer' }}
        >
          <span className="ugs-swarm-live-dot" />
          Live
        </button>
      </div>

      <div className="ugs-swarm-graph-controls">
        <span>
          <strong>{snapshot.visiblePostCount} posts</strong> over {snapshot.durationLabel}
        </span>

        <div className="ugs-swarm-toggle-group">
          <label className="ugs-swarm-toggle-label">
            <input
              type="checkbox"
              checked={hideInactive}
              onChange={(e) => setHideInactive(e.target.checked)}
            />
            Hide inactive
          </label>
          <label className="ugs-swarm-toggle-label">
            <input
              type="checkbox"
              checked={expandAll}
              onChange={(e) => setExpandAll(e.target.checked)}
            />
            Expand @all
          </label>
          <label className="ugs-swarm-toggle-label">
            <input
              type="checkbox"
              checked={evenPacing}
              onChange={(e) => setEvenPacing(e.target.checked)}
            />
            Even pacing
          </label>
          <button
            type="button"
            className="ugs-swarm-speed-btn"
            onClick={() => setSpeedIndex((i) => (i + 1) % SPEEDS.length)}
            title="Playback speed"
          >
            {speed}x
          </button>
        </div>
      </div>

      <div className="ugs-swarm-svg-stage">
        <svg
          viewBox="0 0 520 310"
          width="100%"
          height="100%"
          role="img"
          aria-label="Swarm communication graph"
        >
          <defs>
            <marker
              id="ugs-swarm-arrow"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1.5 L 10 5 L 0 8.5 z" fill="#94a3b8" />
            </marker>
            <marker
              id="ugs-swarm-arrow-active"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1.5 L 10 5 L 0 8.5 z" fill="#e2e8f0" />
            </marker>
          </defs>

          {/* Directed edges */}
          {snapshot.edges.map((edge: SwarmGraphEdge) => {
            const from = nodeByName.get(edge.from);
            const to = nodeByName.get(edge.to);
            if (!from || !to) return null;
            const hasReverse = reverseEdgeSet.has(`${edge.to}->${edge.from}`);
            const { d, labelX, labelY } = curvedEdgePath(from, to, hasReverse);
            const strokeWidth = Math.min(5, 1.3 + edge.count * 0.65);

            return (
              <g key={edge.id}>
                <path
                  d={d}
                  fill="none"
                  stroke={edge.isLatest ? '#e2e8f0' : '#64748b'}
                  strokeWidth={strokeWidth}
                  strokeDasharray={edge.viaAll ? '5 4' : undefined}
                  strokeOpacity={edge.isLatest ? 0.92 : 0.65}
                  markerEnd={
                    edge.isLatest
                      ? 'url(#ugs-swarm-arrow-active)'
                      : 'url(#ugs-swarm-arrow)'
                  }
                />
                {edge.count > 1 && (
                  <text
                    x={labelX}
                    y={labelY - 4}
                    textAnchor="middle"
                    fill="#94a3b8"
                    fontSize="11"
                    fontWeight="600"
                  >
                    {edge.count}
                  </text>
                )}
              </g>
            );
          })}

          {/* Member pill nodes */}
          {snapshot.nodes.map((node) => {
            const pillW = Math.max(88, node.name.length * 8 + 38);
            const pillH = 30;
            return (
              <g
                key={node.name}
                transform={`translate(${node.x}, ${node.y})`}
                style={{ cursor: 'pointer' }}
                onClick={() => onSelectNode?.(node.name)}
              >
                <rect
                  x={-pillW / 2}
                  y={-pillH / 2}
                  width={pillW}
                  height={pillH}
                  rx={15}
                  fill="#181b23"
                  stroke={
                    node.status === 'working'
                      ? '#60a5fa'
                      : node.active
                        ? 'rgba(226,232,240,0.45)'
                        : 'rgba(148,163,184,0.22)'
                  }
                  strokeWidth={node.status === 'working' ? 1.8 : 1.2}
                  strokeDasharray={node.postedWithNoMention ? '4 3' : undefined}
                />
                <circle
                  cx={-pillW / 2 + 14}
                  cy={0}
                  r={3.5}
                  fill={node.status === 'working' ? '#60a5fa' : 'none'}
                  stroke={node.color}
                  strokeWidth={1.6}
                />
                <text
                  x={4}
                  y={4}
                  textAnchor="middle"
                  fill="#e2e8f0"
                  fontSize="12"
                  fontWeight={node.role === 'coordinator' ? '600' : '500'}
                >
                  {node.name}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      <div className="ugs-swarm-legend">
        <span>— @mention, width = count</span>
        <span>-- via @all</span>
        <span>◌ posted with no mention</span>
        {snapshot.allBroadcastCount > 0 && (
          <span>
            @all {snapshot.allBroadcastCount} @all post(s), drawn by Expand @all
          </span>
        )}
      </div>
    </div>
  );
}
