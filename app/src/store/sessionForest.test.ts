import { describe, expect, it } from 'vitest';
import type { Session } from './types';
import {
  MAX_SESSION_TREE_DEPTH,
  buildSessionForest,
  countSessionForest,
  findSessionForestNode,
  flattenSessionForest,
  pruneSessionForest,
  sessionSubtreeHeight,
  sessionSubtreeSortTimestamps,
  sessionTreeDepth,
  wouldCreateSessionCycle,
} from './sessionForest';

function session(
  id: string,
  overrides: Partial<Session> = {},
): Session {
  return {
    id,
    workspaceId: 'ws',
    title: id,
    createdAt: 1,
    isWorkflow: false,
    ...overrides,
  };
}

describe('buildSessionForest', () => {
  it('keeps legacy sessions without a parent as roots in input order', () => {
    const forest = buildSessionForest([
      session('b', { createdAt: 2 }),
      session('a', { createdAt: 1 }),
    ]);
    expect(forest.map((node) => node.session.id)).toEqual(['b', 'a']);
    expect(forest.every((node) => node.depth === 0)).toBe(true);
  });

  it('keeps siblings in caller order so a subtree matches the flat list', () => {
    // The sidebar sorts sessions newest-first before building the forest; the
    // tree must not re-sort children back to oldest-first.
    const forest = buildSessionForest([
      session('root', { createdAt: 3 }),
      session('late', { createdAt: 20, parentSessionId: 'root' }),
      session('early', { createdAt: 10, parentSessionId: 'root' }),
      session('grandchild', { createdAt: 30, parentSessionId: 'early' }),
    ]);

    expect(forest).toHaveLength(1);
    expect(forest[0].session.id).toBe('root');
    expect(forest[0].children.map((node) => node.session.id)).toEqual([
      'late',
      'early',
    ]);
    expect(forest[0].children[0].depth).toBe(1);
    expect(forest[0].children[1].children[0].session.id).toBe('grandchild');
    expect(forest[0].children[1].children[0].depth).toBe(2);
  });

  it('promotes sessions with a missing parent to roots', () => {
    const forest = buildSessionForest([
      session('orphan', { parentSessionId: 'deleted' }),
    ]);
    expect(forest.map((node) => node.session.id)).toEqual(['orphan']);
    expect(forest[0].depth).toBe(0);
  });

  it('refuses a parent in a different workspace', () => {
    const forest = buildSessionForest([
      session('root', { workspaceId: 'ws-a' }),
      session('child', { workspaceId: 'ws-b', parentSessionId: 'root' }),
    ]);
    expect(forest.map((node) => node.session.id)).toEqual(['root', 'child']);
  });

  it('breaks self-parenting', () => {
    const forest = buildSessionForest([
      session('loop', { parentSessionId: 'loop' }),
      session('other'),
    ]);
    expect(forest.map((node) => node.session.id)).toEqual(['loop', 'other']);
    expect(forest[0].children).toEqual([]);
  });

  it('breaks two-session cycles without dropping sessions', () => {
    const forest = buildSessionForest([
      session('a', { parentSessionId: 'b' }),
      session('b', { parentSessionId: 'a' }),
      session('c'),
    ]);
    expect(countSessionForest(forest)).toBe(3);
    expect(forest).toHaveLength(2);
    expect(forest.map((node) => node.session.id)).toEqual(['a', 'c']);
    expect(forest[0].children.map((node) => node.session.id)).toEqual(['b']);
  });

  it('clamps depth and promotes the overflow session to a root', () => {
    const forest = buildSessionForest([
      session('a'),
      session('b', { parentSessionId: 'a' }),
      session('c', { parentSessionId: 'b' }),
      session('d', { parentSessionId: 'c' }),
    ]);

    expect(MAX_SESSION_TREE_DEPTH).toBe(2);
    expect(forest.map((node) => node.session.id)).toEqual(['a', 'd']);
    const a = forest[0];
    expect(a.children[0].session.id).toBe('b');
    expect(a.children[0].children[0].session.id).toBe('c');
    expect(forest[1].depth).toBe(0);
  });

  it('finds nodes and reports child counts', () => {
    const forest = buildSessionForest([
      session('root'),
      session('child', { parentSessionId: 'root' }),
    ]);
    expect(findSessionForestNode(forest, 'child')?.session.id).toBe('child');
    expect(findSessionForestNode(forest, 'missing')).toBeNull();
    expect(forest[0].children).toHaveLength(1);
  });
});

describe('pruneSessionForest', () => {
  const forest = buildSessionForest([
    session('root-a'),
    session('child-a', { parentSessionId: 'root-a', createdAt: 2 }),
    session('root-b'),
  ]);

  it('keeps the ancestor chain of a matching child', () => {
    const pruned = pruneSessionForest(forest, (item) => item.id === 'child-a');
    expect(pruned.map((node) => node.session.id)).toEqual(['root-a']);
    expect(pruned[0].children.map((node) => node.session.id)).toEqual([
      'child-a',
    ]);
  });

  it('keeps the whole subtree when a root matches', () => {
    const pruned = pruneSessionForest(forest, (item) => item.id === 'root-a');
    expect(pruned).toHaveLength(1);
    expect(pruned[0].children).toHaveLength(1);
  });

  it('drops branches with no match', () => {
    const pruned = pruneSessionForest(forest, (item) => item.id === 'root-b');
    expect(pruned.map((node) => node.session.id)).toEqual(['root-b']);
  });
});

describe('flattenSessionForest', () => {
  const forest = buildSessionForest([
    session('root'),
    session('child', { parentSessionId: 'root', createdAt: 2 }),
    session('grandchild', { parentSessionId: 'child', createdAt: 3 }),
    session('sibling'),
  ]);

  it('emits depth-first rows', () => {
    const rows = flattenSessionForest(forest, () => false);
    expect(rows.map((row) => row.node.session.id)).toEqual([
      'root',
      'child',
      'grandchild',
      'sibling',
    ]);
    expect(rows[0]).toMatchObject({ hasChildren: true, collapsed: false });
    expect(rows[2]).toMatchObject({ hasChildren: false, collapsed: false });
  });

  it('keeps a collapsed header but hides its subtree', () => {
    const rows = flattenSessionForest(forest, (id) => id === 'root');
    expect(rows.map((row) => row.node.session.id)).toEqual(['root', 'sibling']);
    expect(rows[0].collapsed).toBe(true);
  });

  it('ignores collapse state on leaves', () => {
    const rows = flattenSessionForest(forest, () => true);
    expect(rows.map((row) => row.node.session.id)).toEqual(['root', 'sibling']);
    expect(rows[1].collapsed).toBe(false);
  });
});

describe('tree edit guards', () => {
  const sessions = [
    session('a'),
    session('b', { parentSessionId: 'a' }),
    session('c', { parentSessionId: 'b' }),
  ];

  it('detects cycles when re-parenting', () => {
    expect(wouldCreateSessionCycle(sessions, 'a', 'c')).toBe(true);
    expect(wouldCreateSessionCycle(sessions, 'a', 'a')).toBe(true);
    expect(wouldCreateSessionCycle(sessions, 'c', 'a')).toBe(false);
    expect(wouldCreateSessionCycle(sessions, 'a', 'missing')).toBe(false);
  });

  it('measures depth and subtree height', () => {
    expect(sessionTreeDepth(sessions, 'a')).toBe(0);
    expect(sessionTreeDepth(sessions, 'c')).toBe(2);
    expect(sessionSubtreeHeight(sessions, 'a')).toBe(2);
    expect(sessionSubtreeHeight(sessions, 'c')).toBe(0);
  });
});

describe('sessionSubtreeSortTimestamps', () => {
  const byCreatedAt = (item: Session): number => item.createdAt;

  it('bubbles the newest child timestamp up to the root', () => {
    const timestamps = sessionSubtreeSortTimestamps(
      [
        session('root', { createdAt: 5 }),
        session('child', { parentSessionId: 'root', createdAt: 50 }),
        session('grandchild', { parentSessionId: 'child', createdAt: 90 }),
        session('other', { createdAt: 30 }),
      ],
      byCreatedAt,
    );
    expect(timestamps.get('root')).toBe(90);
    expect(timestamps.get('child')).toBe(90);
    expect(timestamps.get('grandchild')).toBe(90);
    expect(timestamps.get('other')).toBe(30);
  });

  it('keeps the parent timestamp when it is newer than every child', () => {
    const timestamps = sessionSubtreeSortTimestamps(
      [
        session('root', { createdAt: 100 }),
        session('child', { parentSessionId: 'root', createdAt: 10 }),
      ],
      byCreatedAt,
    );
    expect(timestamps.get('root')).toBe(100);
    expect(timestamps.get('child')).toBe(10);
  });

  it('ignores missing parents and cross-workspace edges', () => {
    const timestamps = sessionSubtreeSortTimestamps(
      [
        session('root', { createdAt: 1 }),
        session('orphan', { parentSessionId: 'missing', createdAt: 50 }),
        session('alien', {
          parentSessionId: 'root',
          workspaceId: 'other-ws',
          createdAt: 70,
        }),
      ],
      byCreatedAt,
    );
    expect(timestamps.get('root')).toBe(1);
    expect(timestamps.get('orphan')).toBe(50);
    expect(timestamps.get('alien')).toBe(70);
  });

  it('does not hang on parent cycles', () => {
    const timestamps = sessionSubtreeSortTimestamps(
      [
        session('a', { parentSessionId: 'b', createdAt: 1 }),
        session('b', { parentSessionId: 'a', createdAt: 2 }),
      ],
      byCreatedAt,
    );
    expect(timestamps.get('a')).toBe(2);
    expect(timestamps.get('b')).toBe(2);
  });
});
