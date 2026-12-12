/**
 * Topic-tree derivation for the sidebar.
 *
 * A "topic" is not a separate entity: it is simply a session without a parent.
 * Children hang off a session through `parentSessionId`, always inside the same
 * workspace bucket. Nothing here mutates or persists state — callers pass the
 * current session list and receive a derived forest, so the tree can never drift
 * away from the records it was built from.
 */

import type { Session } from './types';

/** Root is depth 0, so three rendered levels means depth 2 is the last child. */
export const MAX_SESSION_TREE_DEPTH = 2;

export interface SessionForestNode {
  session: Session;
  /** 0 for topic roots, 1 for children, 2 for grandchildren. */
  depth: number;
  children: SessionForestNode[];
}

export interface SessionForestRow {
  node: SessionForestNode;
  hasChildren: boolean;
  collapsed: boolean;
}

export interface BuildSessionForestOptions {
  /** Deepest allowed depth; deeper children are promoted to roots. */
  maxDepth?: number;
}

function sameWorkspace(a: Session, b: Session): boolean {
  // Sessions loaded from the flat legacy list may lack a workspace id, but when
  // both sides name a workspace they must match: a topic never spans buckets.
  if (!a.workspaceId || !b.workspaceId) return true;
  return a.workspaceId === b.workspaceId;
}

/**
 * Resolve the effective parent for every session, dropping missing targets,
 * self-parenting and cross-workspace edges. A session whose parent chain loops
 * back to itself has that edge cut so the rest of the tree stays renderable.
 */
function resolveParentIds(
  sessions: Session[],
  byId: Map<string, Session>,
): Map<string, string> {
  const parentOf = new Map<string, string>();
  for (const session of sessions) {
    const parentId = session.parentSessionId;
    if (!parentId || parentId === session.id) continue;
    const parent = byId.get(parentId);
    if (!parent || !sameWorkspace(session, parent)) continue;
    parentOf.set(session.id, parentId);
  }

  for (const session of sessions) {
    const seen = new Set<string>();
    let current = parentOf.get(session.id);
    while (current) {
      if (current === session.id) {
        parentOf.delete(session.id);
        break;
      }
      if (seen.has(current)) {
        // Reached a cycle this start node is not part of; the cycle's own
        // members cut their edge when the loop reaches them.
        break;
      }
      seen.add(current);
      current = parentOf.get(current);
    }
  }
  return parentOf;
}

/**
 * Build the topic forest. Both root and sibling order follow the input order:
 * callers sort the flat session list first (newest activity on top), so a topic
 * subtree reads exactly like the flat list instead of keeping its own
 * creation-time order. Invalid edges never throw: the affected session simply
 * becomes a root.
 */
export function buildSessionForest(
  sessions: Session[],
  options: BuildSessionForestOptions = {},
): SessionForestNode[] {
  const maxDepth = Math.max(0, options.maxDepth ?? MAX_SESSION_TREE_DEPTH);
  const byId = new Map<string, Session>();
  for (const session of sessions) {
    if (!byId.has(session.id)) byId.set(session.id, session);
  }

  const parentOf = resolveParentIds(sessions, byId);
  const childrenOf = new Map<string, Session[]>();
  const rootSessions: Session[] = [];
  for (const session of sessions) {
    const parentId = parentOf.get(session.id);
    if (!parentId) {
      rootSessions.push(session);
      continue;
    }
    const siblings = childrenOf.get(parentId);
    if (siblings) siblings.push(session);
    else childrenOf.set(parentId, [session]);
  }
  const visited = new Set<string>();
  const buildNode = (session: Session, depth: number): SessionForestNode => {
    visited.add(session.id);
    const node: SessionForestNode = { session, depth, children: [] };
    if (depth >= maxDepth) return node;
    for (const child of childrenOf.get(session.id) ?? []) {
      if (visited.has(child.id)) continue;
      node.children.push(buildNode(child, depth + 1));
    }
    return node;
  };

  const roots = rootSessions.map((session) => buildNode(session, 0));
  // Sessions whose edge was cut by the depth clamp become roots themselves,
  // keeping their own subtrees instead of being dropped from the sidebar.
  for (const session of sessions) {
    if (visited.has(session.id)) continue;
    roots.push(buildNode(session, 0));
  }
  return roots;
}

/**
 * Latest timestamp per session, where a session inherits the newest timestamp
 * anywhere in its subtree. Sorting roots by this value floats a topic with a
 * recently active child above quieter topics, matching how the flat list
 * already surfaces that child near the top. Cycles and invalid edges simply
 * stop propagation instead of throwing.
 */
export function sessionSubtreeSortTimestamps(
  sessions: Session[],
  timestamp: (session: Session) => number,
): Map<string, number> {
  const byId = new Map(sessions.map((session) => [session.id, session]));
  const childrenOf = new Map<string, Session[]>();
  for (const session of sessions) {
    const parentId = session.parentSessionId;
    if (!parentId || parentId === session.id) continue;
    const parent = byId.get(parentId);
    if (!parent || !sameWorkspace(session, parent)) continue;
    const siblings = childrenOf.get(parentId);
    if (siblings) siblings.push(session);
    else childrenOf.set(parentId, [session]);
  }

  const result = new Map<string, number>();
  const visiting = new Set<string>();
  const visit = (session: Session): number => {
    const cached = result.get(session.id);
    if (cached !== undefined) return cached;
    let latest = timestamp(session);
    if (visiting.has(session.id)) return latest;
    visiting.add(session.id);
    for (const child of childrenOf.get(session.id) ?? []) {
      latest = Math.max(latest, visit(child));
    }
    visiting.delete(session.id);
    result.set(session.id, latest);
    return latest;
  };
  for (const session of sessions) visit(session);
  return result;
}

/**
 * Keep only sessions accepted by `keep`, plus the ancestor chain that makes
 * them reachable. A kept root keeps its whole subtree: searching for a topic
 * should still show the children that explain it.
 */
export function pruneSessionForest(
  nodes: SessionForestNode[],
  keep: (session: Session) => boolean,
): SessionForestNode[] {
  const prune = (node: SessionForestNode): SessionForestNode | null => {
    const selfKept = keep(node.session);
    const children = node.children
      .map(prune)
      .filter((child): child is SessionForestNode => child !== null);
    if (!selfKept && children.length === 0) return null;
    return {
      session: node.session,
      depth: node.depth,
      children: selfKept ? node.children : children,
    };
  };
  return nodes
    .map(prune)
    .filter((node): node is SessionForestNode => node !== null);
}

/** Rows in visual order with collapsed subtrees omitted (the header stays). */
export function flattenSessionForest(
  nodes: SessionForestNode[],
  isCollapsed: (sessionId: string) => boolean,
): SessionForestRow[] {
  const rows: SessionForestRow[] = [];
  const visit = (node: SessionForestNode) => {
    const hasChildren = node.children.length > 0;
    const collapsed = hasChildren && isCollapsed(node.session.id);
    rows.push({ node, hasChildren, collapsed });
    if (collapsed) return;
    for (const child of node.children) visit(child);
  };
  for (const node of nodes) visit(node);
  return rows;
}

export function countSessionForest(nodes: SessionForestNode[]): number {
  let count = 0;
  for (const node of nodes) count += 1 + countSessionForest(node.children);
  return count;
}

export function findSessionForestNode(
  nodes: SessionForestNode[],
  sessionId: string,
): SessionForestNode | null {
  for (const node of nodes) {
    if (node.session.id === sessionId) return node;
    const found = findSessionForestNode(node.children, sessionId);
    if (found) return found;
  }
  return null;
}

/** Number of direct children, used by the topic row badge. */
export function sessionForestChildCount(node: SessionForestNode): number {
  return node.children.length;
}

/**
 * True when attaching `childId` under `parentId` would close a loop. Callers
 * must also check that both sessions exist and share a workspace.
 */
export function wouldCreateSessionCycle(
  sessions: Session[],
  childId: string,
  parentId: string,
): boolean {
  if (childId === parentId) return true;
  const byId = new Map(sessions.map((session) => [session.id, session]));
  const seen = new Set<string>();
  let current: string | undefined = parentId;
  while (current) {
    if (current === childId) return true;
    if (seen.has(current)) return false;
    seen.add(current);
    current = byId.get(current)?.parentSessionId ?? undefined;
  }
  return false;
}

/** Number of edges above `sessionId` (0 = topic root). Stops on cycles. */
export function sessionTreeDepth(
  sessions: Session[],
  sessionId: string,
): number {
  const byId = new Map(sessions.map((session) => [session.id, session]));
  const seen = new Set<string>();
  let depth = 0;
  let current = byId.get(sessionId)?.parentSessionId ?? undefined;
  while (current && !seen.has(current)) {
    seen.add(current);
    depth += 1;
    current = byId.get(current)?.parentSessionId ?? undefined;
  }
  return depth;
}

/** Longest downward edge count from `sessionId` (0 = leaf). Stops on cycles. */
export function sessionSubtreeHeight(
  sessions: Session[],
  sessionId: string,
): number {
  const childrenOf = new Map<string, Session[]>();
  for (const session of sessions) {
    const parentId = session.parentSessionId;
    if (!parentId || parentId === session.id) continue;
    const siblings = childrenOf.get(parentId);
    if (siblings) siblings.push(session);
    else childrenOf.set(parentId, [session]);
  }
  const seen = new Set<string>();
  const visit = (id: string): number => {
    if (seen.has(id)) return 0;
    seen.add(id);
    let height = 0;
    for (const child of childrenOf.get(id) ?? []) {
      height = Math.max(height, visit(child.id) + 1);
    }
    seen.delete(id);
    return height;
  };
  return visit(sessionId);
}
