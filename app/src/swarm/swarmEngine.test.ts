import { beforeEach, describe, expect, it, vi } from 'vitest';
import { startSwarm, steerSwarm, stopSwarm, type SwarmModelExecutor } from './swarmEngine';
import { useSwarmStore } from './useSwarmStore';

describe('swarmEngine', () => {
  const chatKey = 'ws_test:session_1';

  beforeEach(() => {
    stopSwarm(chatKey);
    useSwarmStore.getState().clearSession(chatKey);
  });

  it('runs coordinator -> parallel authors -> verifier -> fix round -> final summary', async () => {
    let verifierCalls = 0;
    const executor: SwarmModelExecutor = async ({ member }) => {
      if (member.role === 'coordinator' && member.turnCount === 0) {
        return {
          text: JSON.stringify({
            title: 'stats and dedupe',
            coordinatorIntro: 'Two parallel packages.',
            workers: [
              {
                name: 'stats',
                role: 'author',
                summary: 'implements stats',
                ownedPaths: ['internal/stats/'],
                readOnly: false,
                brief: 'Build `internal/stats/stats.go`.',
              },
              {
                name: 'dedupe',
                role: 'author',
                summary: 'implements dedupe',
                ownedPaths: ['internal/dedupe/'],
                readOnly: false,
                brief: 'Build `internal/dedupe/dedupe.go`.',
              },
            ],
          }),
          modelLabel: 'mock-model',
        };
      }
      if (member.name === 'stats') {
        return {
          text: '@verifier `internal/stats/stats.go` is ready.',
          modelLabel: 'mock-model',
        };
      }
      if (member.name === 'dedupe') {
        return {
          text: '@verifier `internal/dedupe/dedupe.go` is ready.',
          modelLabel: 'mock-model',
        };
      }
      if (member.name === 'verifier') {
        verifierCalls += 1;
        if (verifierCalls === 1) {
          return {
            text: '@stats please add edge-case test for empty input.',
            modelLabel: 'mock-model',
          };
        }
        return {
          text: '@coordinator All tests pass and diffs look clean.',
          modelLabel: 'mock-model',
        };
      }
      // Coordinator final summary
      return {
        text: 'Swarm completed: stats and dedupe implemented and verified.',
        modelLabel: 'mock-model',
      };
    };

    const updates: Array<{ phase: string; message: string }> = [];
    await startSwarm({
      chatSessionKey: chatKey,
      task: 'Add stats and dedupe packages',
      cwd: '/repo',
      locale: 'en-US',
      selection: { adapter: 'claude-code', modelClass: 'balanced' },
      executor,
      onMainChatUpdate: (message, phase) => updates.push({ phase, message }),
    });

    await vi.waitFor(() => {
      expect(useSwarmStore.getState().getSession(chatKey)?.status).toBe('completed');
    });

    const session = useSwarmStore.getState().getSession(chatKey)!;
    expect(session.title).toBe('stats and dedupe');
    expect(session.members.map((m) => m.name)).toEqual([
      'coordinator',
      'stats',
      'dedupe',
      'verifier',
      'monitor',
    ]);
    // Verifier ran twice (initial review + re-verify after @stats fix)
    expect(verifierCalls).toBe(2);
    expect(session.members.find((m) => m.name === 'stats')?.turnCount).toBe(2);
    expect(updates.map((u) => u.phase)).toEqual(['started', 'completed']);

    // User steers @verifier directly after completion
    await steerSwarm({
      chatSessionKey: chatKey,
      body: '@verifier also run race detector',
      executor: async () => ({
        text: '@coordinator Race detector passed.',
        modelLabel: 'mock-model',
      }),
    });

    const afterSteer = useSwarmStore.getState().getSession(chatKey)!;
    expect(afterSteer.posts.some((p) => p.from === 'user' && p.mentions.includes('verifier'))).toBe(
      true,
    );
    expect(afterSteer.posts.some((p) => p.from === 'verifier' && p.body.includes('Race detector'))).toBe(
      true,
    );
  });
});
