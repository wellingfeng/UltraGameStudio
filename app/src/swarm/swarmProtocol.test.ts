import { describe, expect, it } from 'vitest';
import {
  extractMentionedFiles,
  extractMentions,
  parseCoordinatorPlan,
  sanitizeWorkerName,
} from './swarmProtocol';

describe('swarmProtocol', () => {
  it('extracts valid @mentions and ignores email addresses', () => {
    const text =
      'Hey @stats and @dedupe, please notify @verifier when ready. Contact foo@bar.com or @unknown.';
    expect(extractMentions(text, ['stats', 'dedupe', 'verifier'])).toEqual([
      'stats',
      'dedupe',
      'verifier',
    ]);
    expect(extractMentions('@all please pause', ['stats'])).toEqual(['all']);
  });

  it('sanitizes worker names and rejects reserved names', () => {
    expect(sanitizeWorkerName('@Stats_Pkg!', 'worker-1')).toBe('stats_pkg');
    expect(sanitizeWorkerName('coordinator', 'worker-1')).toBe('worker-1');
    expect(sanitizeWorkerName('all', 'worker-1')).toBe('worker-1');
  });

  it('extracts mentioned code file paths from backticks', () => {
    const body =
      'Files added: `internal/stats/stats.go`, `internal/stats/stats_test.go`, and `README.md`. Ignore `go test`.';
    expect(extractMentionedFiles(body)).toEqual([
      'internal/stats/stats.go',
      'internal/stats/stats_test.go',
      'README.md',
    ]);
  });

  it('parses fenced coordinator JSON and ensures verifier + monitor exist', () => {
    const raw = `Here is the plan:
\`\`\`json
{
  "title": "stats and dedupe packages",
  "coordinatorIntro": "Split into two parallel packages.",
  "workers": [
    {
      "name": "stats",
      "role": "author",
      "summary": "implementing internal/stats",
      "ownedPaths": ["internal/stats/"],
      "readOnly": false,
      "brief": "You own internal/stats/."
    },
    {
      "name": "dedupe",
      "role": "author",
      "summary": "implementing internal/dedupe",
      "ownedPaths": ["internal/dedupe/"],
      "readOnly": false,
      "brief": "You own internal/dedupe/."
    }
  ]
}
\`\`\``;

    const plan = parseCoordinatorPlan(raw, 'Add stats and dedupe', '/repo');
    expect(plan.title).toBe('stats and dedupe packages');
    expect(plan.workers.map((w) => w.name)).toEqual([
      'stats',
      'dedupe',
      'verifier',
      'monitor',
    ]);
    expect(plan.workers.find((w) => w.name === 'verifier')?.readOnly).toBe(true);
  });

  it('falls back gracefully on invalid JSON', () => {
    const plan = parseCoordinatorPlan('not json at all', 'Fix physics', '/game');
    expect(plan.workers.some((w) => w.role === 'author')).toBe(true);
    expect(plan.workers.some((w) => w.role === 'verifier')).toBe(true);
    expect(plan.workers.some((w) => w.role === 'monitor')).toBe(true);
  });
});
