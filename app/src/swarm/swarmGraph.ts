import type { SwarmMember, SwarmPost, SwarmSession } from './types';

export interface SwarmGraphNode {
  name: string;
  role: SwarmMember['role'];
  color: string;
  status: SwarmMember['status'];
  x: number;
  y: number;
  postCount: number;
  active: boolean;
  /** True if this node has posted at least one message with no @mention. */
  postedWithNoMention: boolean;
}

export interface SwarmGraphEdge {
  id: string;
  from: string;
  to: string;
  count: number;
  viaAll: boolean;
  /** True when the latest visible post in playback traversed this edge. */
  isLatest: boolean;
}

export interface SwarmGraphSnapshot {
  nodes: SwarmGraphNode[];
  edges: SwarmGraphEdge[];
  visiblePostCount: number;
  totalPostCount: number;
  allBroadcastCount: number;
  durationLabel: string;
}

export function formatSwarmDuration(ms: number): string {
  const safe = Math.max(0, Math.floor(ms / 1000));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  if (mins <= 0) return `${secs}s`;
  return `${mins}m ${secs}s`;
}

/**
 * Compute deterministic node positions:
 * - `coordinator` pinned at top-center
 * - remaining members arranged on an ellipse below it
 */
function layoutNodes(
  members: SwarmMember[],
  width: number,
  height: number,
): Map<string, { x: number; y: number }> {
  const coords = new Map<string, { x: number; y: number }>();
  const cx = width / 2;
  const topY = Math.max(54, height * 0.18);

  const coord = members.find((m) => m.name === 'coordinator');
  const others = members.filter((m) => m.name !== 'coordinator');

  if (coord) {
    coords.set(coord.name, { x: cx, y: topY });
  }

  if (others.length === 0) return coords;

  if (others.length === 1) {
    coords.set(others[0].name, { x: cx, y: height * 0.68 });
    return coords;
  }

  if (others.length === 2) {
    coords.set(others[0].name, { x: width * 0.24, y: height * 0.64 });
    coords.set(others[1].name, { x: width * 0.76, y: height * 0.64 });
    return coords;
  }

  if (others.length === 3) {
    // Match the classic diamond/triangle layout (left, right, bottom-center)
    coords.set(others[0].name, { x: width * 0.2, y: height * 0.54 });
    coords.set(others[1].name, { x: width * 0.8, y: height * 0.54 });
    coords.set(others[2].name, { x: cx, y: height * 0.84 });
    return coords;
  }

  const rx = Math.max(120, width * 0.34);
  const ry = Math.max(75, height * 0.32);
  const cy = height * 0.56;
  for (let i = 0; i < others.length; i += 1) {
    // Spread from left to right along the lower arc
    const angle = Math.PI - (i / (others.length - 1)) * Math.PI;
    coords.set(others[i].name, {
      x: cx + Math.cos(angle) * rx,
      y: cy + Math.sin(angle) * ry * 0.9,
    });
  }
  return coords;
}

export function buildSwarmGraphSnapshot(params: {
  session: SwarmSession;
  /** Number of posts to include from the start (for timeline playback). */
  visibleCount: number;
  hideInactive: boolean;
  expandAll: boolean;
  width?: number;
  height?: number;
}): SwarmGraphSnapshot {
  const {
    session,
    visibleCount,
    hideInactive,
    expandAll,
    width = 520,
    height = 310,
  } = params;

  const totalPostCount = session.posts.length;
  const clampedCount = Math.max(0, Math.min(visibleCount, totalPostCount));
  const visiblePosts: SwarmPost[] = session.posts.slice(0, clampedCount);

  const postCountByMember = new Map<string, number>();
  const participated = new Set<string>();
  const noMentionSenders = new Set<string>();
  let allBroadcastCount = 0;

  const directEdgeMap = new Map<string, { from: string; to: string; count: number; isLatest: boolean }>();
  const allEdgeMap = new Map<string, { from: string; to: string; count: number; isLatest: boolean }>();

  const memberNames = new Set(session.members.map((m) => m.name));

  visiblePosts.forEach((post, index) => {
    const isLatest = index === visiblePosts.length - 1;
    const fromKnown = memberNames.has(post.from);
    if (fromKnown) {
      participated.add(post.from);
      postCountByMember.set(post.from, (postCountByMember.get(post.from) ?? 0) + 1);
    }

    if (post.isBroadcast || post.mentions.includes('all')) {
      allBroadcastCount += 1;
      if (expandAll && fromKnown) {
        for (const m of session.members) {
          if (m.name === post.from) continue;
          participated.add(m.name);
          const key = `${post.from}->${m.name}`;
          const prev = allEdgeMap.get(key);
          allEdgeMap.set(key, {
            from: post.from,
            to: m.name,
            count: (prev?.count ?? 0) + 1,
            isLatest: Boolean(prev?.isLatest || isLatest),
          });
        }
      }
      return;
    }

    const validTargets = post.mentions.filter((t) => t !== post.from && memberNames.has(t));
    if (validTargets.length === 0) {
      if (fromKnown) noMentionSenders.add(post.from);
      return;
    }

    if (!fromKnown) return;
    for (const to of validTargets) {
      participated.add(to);
      const key = `${post.from}->${to}`;
      const prev = directEdgeMap.get(key);
      directEdgeMap.set(key, {
        from: post.from,
        to,
        count: (prev?.count ?? 0) + 1,
        isLatest: Boolean(prev?.isLatest || isLatest),
      });
    }
  });

  const membersToRender = hideInactive
    ? session.members.filter((m) => participated.has(m.name) || m.name === 'coordinator')
    : session.members;

  const coords = layoutNodes(membersToRender, width, height);
  const renderedNames = new Set(membersToRender.map((m) => m.name));

  const nodes: SwarmGraphNode[] = membersToRender.map((m) => {
    const pos = coords.get(m.name) ?? { x: width / 2, y: height / 2 };
    return {
      name: m.name,
      role: m.role,
      color: m.color,
      status: m.status,
      x: pos.x,
      y: pos.y,
      postCount: postCountByMember.get(m.name) ?? 0,
      active: participated.has(m.name) || m.status === 'working',
      postedWithNoMention: noMentionSenders.has(m.name),
    };
  });

  const edges: SwarmGraphEdge[] = [];
  for (const [key, item] of directEdgeMap.entries()) {
    if (!renderedNames.has(item.from) || !renderedNames.has(item.to)) continue;
    edges.push({
      id: `direct:${key}`,
      from: item.from,
      to: item.to,
      count: item.count,
      viaAll: false,
      isLatest: item.isLatest,
    });
  }
  if (expandAll) {
    for (const [key, item] of allEdgeMap.entries()) {
      if (!renderedNames.has(item.from) || !renderedNames.has(item.to)) continue;
      edges.push({
        id: `all:${key}`,
        from: item.from,
        to: item.to,
        count: item.count,
        viaAll: true,
        isLatest: item.isLatest,
      });
    }
  }

  const firstTs = visiblePosts[0]?.timestamp ?? session.createdAt;
  const lastTs = visiblePosts[visiblePosts.length - 1]?.timestamp ?? firstTs;
  const durationLabel = formatSwarmDuration(Math.max(0, lastTs - firstTs));

  return {
    nodes,
    edges,
    visiblePostCount: visiblePosts.length,
    totalPostCount,
    allBroadcastCount,
    durationLabel,
  };
}
