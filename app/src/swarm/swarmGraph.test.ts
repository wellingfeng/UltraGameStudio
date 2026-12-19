import { describe, expect, it } from 'vitest';
import { buildSwarmGraphSnapshot, formatSwarmDuration } from './swarmGraph';
import type { SwarmSession } from './types';

function makeSession(): SwarmSession {
  const base = 1_700_000_000_000;
  return {
    id: 'swarm_1',
    chatSessionKey: 'ws:s1',
    cwd: '/repo',
    title: 'stats and dedupe packages',
    task: 'Add stats and dedupe',
    status: 'running',
    createdAt: base,
    updatedAt: base + 389_000,
    lastReadSeq: 0,
    members: [
      {
        name: 'coordinator',
        role: 'coordinator',
        summary: 'Coordinator',
        ownedPaths: [],
        readOnly: true,
        color: '#f59e0b',
        status: 'waiting',
        cliSessionId: 'c1',
        hasRunOnce: true,
        turnCount: 1,
        liveOutput: '',
        logs: [],
        lastActiveAt: base,
      },
      {
        name: 'stats',
        role: 'author',
        summary: 'Stats pkg',
        ownedPaths: ['internal/stats/'],
        readOnly: false,
        color: '#a855f7',
        status: 'waiting',
        cliSessionId: 'c2',
        hasRunOnce: true,
        turnCount: 1,
        liveOutput: '',
        logs: [],
        lastActiveAt: base,
      },
      {
        name: 'dedupe',
        role: 'author',
        summary: 'Dedupe pkg',
        ownedPaths: ['internal/dedupe/'],
        readOnly: false,
        color: '#22c55e',
        status: 'waiting',
        cliSessionId: 'c3',
        hasRunOnce: true,
        turnCount: 1,
        liveOutput: '',
        logs: [],
        lastActiveAt: base,
      },
      {
        name: 'verifier',
        role: 'verifier',
        summary: 'Verifier',
        ownedPaths: [],
        readOnly: true,
        color: '#38bdf8',
        status: 'waiting',
        cliSessionId: 'c4',
        hasRunOnce: false,
        turnCount: 0,
        liveOutput: '',
        logs: [],
        lastActiveAt: base,
      },
      {
        name: 'monitor',
        role: 'monitor',
        summary: 'Monitor',
        ownedPaths: [],
        readOnly: true,
        color: '#fb7185',
        status: 'waiting',
        cliSessionId: 'c5',
        hasRunOnce: false,
        turnCount: 0,
        liveOutput: '',
        logs: [],
        lastActiveAt: base,
      },
    ],
    posts: [
      {
        id: 'p1',
        seq: 1,
        timestamp: base,
        from: 'coordinator',
        mentions: ['stats', 'verifier'],
        isBroadcast: false,
        kind: 'brief',
        body: 'Stats brief',
      },
      {
        id: 'p2',
        seq: 2,
        timestamp: base + 60_000,
        from: 'stats',
        mentions: ['verifier'],
        isBroadcast: false,
        kind: 'update',
        body: 'Stats ready',
      },
      {
        id: 'p3',
        seq: 3,
        timestamp: base + 120_000,
        from: 'coordinator',
        mentions: ['all'],
        isBroadcast: true,
        kind: 'summary',
        body: '@all done',
      },
    ],
  };
}

describe('swarmGraph', () => {
  it('formats elapsed durations cleanly', () => {
    expect(formatSwarmDuration(45_000)).toBe('45s');
    expect(formatSwarmDuration(389_000)).toBe('6m 29s');
  });

  it('builds edges, hides inactive nodes, and expands @all broadcasts', () => {
    const session = makeSession();

    const compact = buildSwarmGraphSnapshot({
      session,
      visibleCount: 2,
      hideInactive: true,
      expandAll: false,
    });
    expect(compact.nodes.map((n) => n.name)).toEqual([
      'coordinator',
      'stats',
      'verifier',
    ]);
    expect(compact.edges).toHaveLength(3);
    expect(compact.durationLabel).toBe('1m 0s');

    const expanded = buildSwarmGraphSnapshot({
      session,
      visibleCount: 3,
      hideInactive: false,
      expandAll: true,
    });
    expect(expanded.allBroadcastCount).toBe(1);
    expect(expanded.edges.filter((e) => e.viaAll)).toHaveLength(4);
  });
});
