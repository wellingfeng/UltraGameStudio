import type { SwarmMember, SwarmPlan, SwarmPlanWorkerSpec, SwarmPost } from './types';

const VALID_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,23}$/;
const RESERVED_NAMES = new Set(['all', 'coordinator', 'user']);

export function sanitizeWorkerName(raw: string, fallback: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/^@+/, '')
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
  if (!cleaned || RESERVED_NAMES.has(cleaned) || !VALID_NAME_RE.test(cleaned)) {
    return fallback;
  }
  return cleaned;
}

/**
 * Extract `@mentions` from board post text.
 * Matches `@name` tokens (excluding emails like `foo@bar.com`).
 */
export function extractMentions(text: string, knownNames?: Iterable<string>): string[] {
  const known = knownNames ? new Set(Array.from(knownNames, (n) => n.toLowerCase())) : null;
  const found: string[] = [];
  const seen = new Set<string>();
  const re = /(?:^|[\s([{"'，。：；、])@([a-z0-9][a-z0-9_-]{0,23})\b/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    const name = match[1].toLowerCase();
    if (seen.has(name)) continue;
    if (known && name !== 'all' && !known.has(name)) continue;
    seen.add(name);
    found.push(name);
  }
  return found;
}

/**
 * Extract file paths heuristically from a worker's report (e.g. "Files added: `a.ts`, `b.ts`").
 */
export function extractMentionedFiles(text: string): string[] {
  const files = new Set<string>();
  const codeRe = /`([a-zA-Z0-9_./\\-]+\.[a-zA-Z0-9]{1,8})`/g;
  let match: RegExpExecArray | null;
  while ((match = codeRe.exec(text)) !== null) {
    const candidate = match[1];
    if (candidate.includes('/') || candidate.includes('\\') || /\.(ts|tsx|js|jsx|go|rs|py|cs|cpp|h|gd|json|md|css|html)$/i.test(candidate)) {
      files.add(candidate);
    }
  }
  return Array.from(files).slice(0, 12);
}

/**
 * Parse a JSON block from coordinator LLM output, tolerating markdown fences or surrounding prose.
 */
export function extractJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  const candidate = fenced ? fenced[1].trim() : trimmed;

  const tryParse = (str: string): Record<string, unknown> | null => {
    try {
      const parsed = JSON.parse(str);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  };

  const direct = tryParse(candidate);
  if (direct) return direct;

  const firstBrace = candidate.indexOf('{');
  const lastBrace = candidate.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    return tryParse(candidate.slice(firstBrace, lastBrace + 1));
  }
  return null;
}

/**
 * Build the prompt asking the Coordinator to decompose a `/swarm` task into parallel workers.
 */
export function buildCoordinatorPlanPrompt(task: string, cwd: string, locale: 'zh-CN' | 'en-US'): string {
  const langHint =
    locale === 'zh-CN'
      ? 'Use concise Chinese (with code/file names in English) for summaries and briefs, unless the user prompt is in English.'
      : 'Use concise English for summaries and briefs.';
  return `You are the Coordinator of a multi-agent Swarm working in workspace: ${cwd || '(current workspace)'}.

User request:
${task}

Your job is to decompose this task into clean, non-overlapping parallel workers so they can work concurrently without editing the same files, plus a read-only verifier and a lightweight stall monitor.

Rules:
1. Create 1 to 4 focused "author" workers with short lowercase names (e.g. "stats", "dedupe", "ui", "backend", "tests"). Each author must have clear file/directory ownership so authors never step on each other.
2. Always include 1 "verifier" worker (name: "verifier", readOnly: true) that waits for all authors to finish, inspects diffs, and runs tests/checks.
3. Always include 1 "monitor" worker (name: "monitor", readOnly: true) that watches the board for stalls.
4. Keep every brief crisp and actionable: specify exact files/paths owned, concrete deliverables, and what "done" looks like.
5. ${langHint}

Output ONLY a valid JSON object matching this exact schema (no extra commentary):
\`\`\`json
{
  "title": "short 3-6 word swarm title",
  "coordinatorIntro": "1-2 sentence overview of the swarm plan",
  "workers": [
    {
      "name": "worker-name",
      "role": "author",
      "summary": "short 1-line summary of what this worker owns",
      "ownedPaths": ["path/or/dir/"],
      "readOnly": false,
      "brief": "Detailed assignment posted on the board for this worker."
    },
    {
      "name": "verifier",
      "role": "verifier",
      "summary": "waiting for authors to finish, then running tests and reviewing diffs",
      "ownedPaths": [],
      "readOnly": true,
      "brief": "You are the read-only verifier for ${cwd || 'this workspace'}. Do NOT create, edit, or delete files. Review diffs and run relevant tests/checks once authors report ready."
    },
    {
      "name": "monitor",
      "role": "monitor",
      "summary": "watching the board to prevent stalls",
      "ownedPaths": [],
      "readOnly": true,
      "brief": "You are this swarm's stall monitor. Watch for stuck or failing workers and post only to break a stall."
    }
  ]
}
\`\`\``;
}

/**
 * Parse coordinator JSON output into a normalized SwarmPlan, with safe fallback if parsing fails.
 */
export function parseCoordinatorPlan(raw: string, task: string, cwd: string): SwarmPlan {
  const parsed = extractJsonObject(raw);
  const fallbackTitle = task.trim().replace(/\s+/g, ' ').slice(0, 44) || 'Swarm Task';

  if (!parsed || !Array.isArray(parsed.workers) || parsed.workers.length === 0) {
    return buildFallbackPlan(task, cwd, fallbackTitle);
  }

  const usedNames = new Set<string>();
  const workers: SwarmPlanWorkerSpec[] = [];

  for (let i = 0; i < parsed.workers.length; i += 1) {
    const item = parsed.workers[i] as Record<string, unknown>;
    if (!item || typeof item !== 'object') continue;
    const rawRole = String(item.role ?? 'author').toLowerCase();
    const role: SwarmPlanWorkerSpec['role'] =
      rawRole === 'verifier' ? 'verifier' : rawRole === 'monitor' ? 'monitor' : 'author';

    const baseFallback =
      role === 'verifier' ? 'verifier' : role === 'monitor' ? 'monitor' : `worker-${i + 1}`;
    let name = sanitizeWorkerName(String(item.name ?? baseFallback), baseFallback);
    if (usedNames.has(name)) {
      let suffix = 2;
      while (usedNames.has(`${name}-${suffix}`)) suffix += 1;
      name = `${name}-${suffix}`;
    }
    usedNames.add(name);

    const ownedPaths = Array.isArray(item.ownedPaths)
      ? item.ownedPaths.map((p) => String(p).trim()).filter(Boolean)
      : [];

    workers.push({
      name,
      role,
      summary: String(item.summary ?? '').trim() || `Handles ${name}`,
      ownedPaths,
      readOnly: role === 'verifier' || role === 'monitor' ? true : Boolean(item.readOnly),
      brief: String(item.brief ?? item.summary ?? task).trim(),
    });
  }

  // Ensure at least one author, one verifier, and one monitor exist.
  if (!workers.some((w) => w.role === 'author')) {
    workers.unshift({
      name: usedNames.has('builder') ? 'author-1' : 'builder',
      role: 'author',
      summary: `Implementing requested changes for ${fallbackTitle}`,
      ownedPaths: [],
      readOnly: false,
      brief: `Implement the requested task in ${cwd || 'the workspace'}:\n${task}`,
    });
  }
  if (!workers.some((w) => w.role === 'verifier')) {
    workers.push({
      name: 'verifier',
      role: 'verifier',
      summary: 'Running checks and reviewing diffs once authors finish',
      ownedPaths: [],
      readOnly: true,
      brief: `You are the read-only verifier for ${cwd || 'this workspace'}. Do NOT create, edit, or delete files. Review all diffs and run relevant tests/checks.`,
    });
  }
  if (!workers.some((w) => w.role === 'monitor')) {
    workers.push({
      name: 'monitor',
      role: 'monitor',
      summary: 'Watching the board to prevent stalls',
      ownedPaths: [],
      readOnly: true,
      brief: 'You are this swarm stall monitor. Post only when a worker stalls or needs intervention.',
    });
  }

  // Keep order: authors first, then verifier, then monitor.
  const ordered = [
    ...workers.filter((w) => w.role === 'author'),
    ...workers.filter((w) => w.role === 'verifier'),
    ...workers.filter((w) => w.role === 'monitor'),
  ];

  return {
    title: String(parsed.title ?? '').trim() || fallbackTitle,
    coordinatorIntro:
      String(parsed.coordinatorIntro ?? '').trim() ||
      `Started the ${fallbackTitle} swarm with dedicated workers.`,
    workers: ordered,
  };
}

function buildFallbackPlan(task: string, cwd: string, title: string): SwarmPlan {
  return {
    title,
    coordinatorIntro: `Started the ${title} swarm in ${cwd || 'workspace'} with dedicated workers.`,
    workers: [
      {
        name: 'builder',
        role: 'author',
        summary: 'Implementing the requested changes and tests',
        ownedPaths: [],
        readOnly: false,
        brief: `You own the implementation for: ${task}\nWorkspace: ${cwd || '(current workspace)'}. Implement cleanly, add tests where appropriate, and report back to @verifier with the list of files changed.`,
      },
      {
        name: 'verifier',
        role: 'verifier',
        summary: 'Reviewing diffs and running verification checks',
        ownedPaths: [],
        readOnly: true,
        brief: `You are the read-only verifier for ${cwd || 'this workspace'}. Do NOT create, edit, or delete files. Review all diffs, run relevant tests/typechecks, and report back to @coordinator (or @builder if fixes are needed).`,
      },
      {
        name: 'monitor',
        role: 'monitor',
        summary: 'Watching the board to prevent stalls',
        ownedPaths: [],
        readOnly: true,
        brief: 'You are this swarm stall monitor. Post only to break a stall.',
      },
    ],
  };
}

/**
 * Format recent board posts as compact context for a worker turn.
 */
export function formatBoardContext(posts: SwarmPost[], limit = 14): string {
  const recent = posts.slice(-limit);
  if (recent.length === 0) return '(Board is empty)';
  return recent
    .map((p) => {
      const to = p.mentions.length > 0 ? ` -> ${p.mentions.map((m) => `@${m}`).join(' ')}` : '';
      const files =
        p.filesChanged && p.filesChanged.length > 0
          ? `\nFiles: ${p.filesChanged.join(', ')}`
          : '';
      return `[#${p.seq}] @${p.from}${to}:\n${p.body}${files}`;
    })
    .join('\n\n');
}

export function buildWorkerTurnPrompt(params: {
  member: SwarmMember;
  task: string;
  cwd: string;
  boardPosts: SwarmPost[];
  allMemberNames: string[];
  directive: string;
}): string {
  const { member, task, cwd, boardPosts, allMemberNames, directive } = params;
  const roster = allMemberNames.map((n) => `@${n}`).join(', ');
  const owned =
    member.ownedPaths.length > 0
      ? `Owned paths: ${member.ownedPaths.join(', ')}`
      : 'Owned paths: as specified in your brief';

  const roleConstraint = member.readOnly
    ? 'STRICT RULE: You are READ-ONLY. Do NOT create, edit, or delete any files. Only inspect code, diffs, and run verification/test commands.'
    : 'Stay strictly within your owned files/scope so you do not conflict with sibling workers.';

  const handoffGuidance =
    member.role === 'verifier'
      ? 'If all checks pass, start your board reply with `@coordinator` and summarize tests run and diff review. If fixes are required, mention the responsible `@worker` clearly with exact issues to fix.'
      : 'When finished, start your board reply with `@verifier` (referencing your brief #seq if known) and list every file added or modified in backticks.';

  return `You are Swarm Worker @${member.name} (role: ${member.role}) working in workspace: ${cwd || '(current workspace)'}.
Swarm roster: ${roster}
Overall task: ${task}
${owned}
${roleConstraint}

Recent Shared Board messages:
${formatBoardContext(boardPosts)}

Current instruction for @${member.name}:
${directive}

Output format:
Write a concise, factual board update directly addressed to the right teammate(s).
${handoffGuidance}`;
}

export function buildCoordinatorSummaryPrompt(params: {
  title: string;
  task: string;
  members: SwarmMember[];
  boardPosts: SwarmPost[];
  locale: 'zh-CN' | 'en-US';
}): string {
  const { title, task, members, boardPosts, locale } = params;
  const lang = locale === 'zh-CN' ? 'Chinese' : 'English';
  const memberLines = members
    .filter((m) => m.role !== 'coordinator')
    .map((m) => `- @${m.name} (${m.role}, status: ${m.status}): ${m.summary}`)
    .join('\n');

  return `You are the Coordinator of the "${title}" swarm.
Original request: ${task}

Team roster:
${memberLines}

Full Shared Board history:
${formatBoardContext(boardPosts, 30)}

Write a clear, structured final report in ${lang} for the user summarizing:
1. What each author worker implemented (with key files/symbols).
2. What @verifier checked and the verification outcome.
3. Any remaining gaps or follow-ups (if any).
Be concise and accurate—only report work actually evidenced on the board.`;
}
