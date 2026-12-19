import type { GatewaySelection } from '@/core/ir';
import {
  completeGatewayText,
  resolveCliGatewayRoute,
  resolveGatewayRoute,
} from '@/lib/modelGateway';
import { aiEditViaCli, isTauri } from '@/lib/tauri';
import {
  ensureFreeProxy,
  isFreeChannelSelection,
} from '@/lib/freeChannels';
import {
  buildCoordinatorPlanPrompt,
  buildCoordinatorSummaryPrompt,
  buildWorkerTurnPrompt,
  extractMentionedFiles,
  extractMentions,
  parseCoordinatorPlan,
} from './swarmProtocol';
import type { SwarmMember, SwarmSession } from './types';
import { pickMemberColor, useSwarmStore } from './useSwarmStore';

export interface SwarmTurnRequest {
  member: SwarmMember;
  system: string;
  prompt: string;
  cwd: string;
  readOnly: boolean;
  selection: GatewaySelection;
  signal: AbortSignal;
  onDelta?: (chunk: string) => void;
}

export interface SwarmTurnResult {
  text: string;
  modelLabel?: string;
}

export type SwarmModelExecutor = (req: SwarmTurnRequest) => Promise<SwarmTurnResult>;

export interface StartSwarmOptions {
  chatSessionKey: string;
  task: string;
  cwd: string;
  locale: 'zh-CN' | 'en-US';
  selection: GatewaySelection;
  /** Optional custom executor (used by unit tests). */
  executor?: SwarmModelExecutor;
  /** Optional callback to post coordinator updates into the main chat stream. */
  onMainChatUpdate?: (message: string, phase: 'started' | 'completed' | 'error' | 'stopped') => void;
  /** Max fix loops when verifier mentions an author for rework. Default 2. */
  maxFixRounds?: number;
}

interface ActiveSwarmController {
  sessionId: string;
  rootAbort: AbortController;
  memberAborts: Map<string, AbortController>;
  selection: GatewaySelection;
  locale: 'zh-CN' | 'en-US';
  executor: SwarmModelExecutor;
}

const activeControllers = new Map<string, ActiveSwarmController>();

function makeId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Default executor backed by UGS's configured channel (CLI coding agent or direct HTTP).
 * Workers use CLI with their own `cliSessionId` when running inside Tauri so they can
 * read/edit files and run real verification commands in `cwd`.
 */
export const defaultSwarmExecutor: SwarmModelExecutor = async (req) => {
  const { member, system, prompt, cwd, readOnly, selection, signal, onDelta } = req;

  if (isFreeChannelSelection(selection)) {
    await ensureFreeProxy().catch(() => undefined);
  }

  // Coordinator planning/summary can use direct gateway when available; workers in Tauri prefer CLI.
  const preferCli = isTauri() && member.role !== 'coordinator';

  if (preferCli) {
    const cliRoute = await resolveCliGatewayRoute(selection);
    const fullPrompt = `${system}\n\n${prompt}`;
    const text = await aiEditViaCli(fullPrompt, cliRoute.adapter, {
      cwd: cwd || undefined,
      model: cliRoute.model,
      cliCommand: cliRoute.cliCommand,
      env: cliRoute.env,
      permission: readOnly ? 'read-only' : 'full',
      sessionId: member.cliSessionId,
      resume: member.hasRunOnce,
      signal,
      onProgress: (chunk) => onDelta?.(chunk),
    });
    return {
      text: text.trim(),
      modelLabel: cliRoute.model || cliRoute.label || cliRoute.adapter,
    };
  }

  const route = resolveGatewayRoute({
    version: 1,
    nodes: [],
    edges: [],
    meta: {
      gateway: {
        defaults: selection,
      },
    },
  });

  const text = await completeGatewayText({
    route,
    system,
    userContent: prompt,
    cwd: cwd || undefined,
    permission: readOnly ? 'read-only' : 'full',
    signal,
    onDelta,
  });

  return {
    text: text.trim(),
    modelLabel: route.model || route.label || route.adapter,
  };
};

function createMemberAbort(controller: ActiveSwarmController, memberName: string): AbortController {
  const prev = controller.memberAborts.get(memberName);
  if (prev) prev.abort();
  const child = new AbortController();
  const onRootAbort = () => child.abort();
  if (controller.rootAbort.signal.aborted) {
    child.abort();
  } else {
    controller.rootAbort.signal.addEventListener('abort', onRootAbort, { once: true });
  }
  controller.memberAborts.set(memberName, child);
  return child;
}

function getLiveSession(chatSessionKey: string, sessionId: string): SwarmSession | null {
  const session = useSwarmStore.getState().getSession(chatSessionKey);
  if (!session || session.id !== sessionId) return null;
  return session;
}

async function runSingleWorkerTurn(params: {
  chatSessionKey: string;
  sessionId: string;
  memberName: string;
  directive: string;
  refSeq?: number;
  controller: ActiveSwarmController;
}): Promise<{ text: string; mentions: string[]; postSeq?: number } | null> {
  const { chatSessionKey, sessionId, memberName, directive, refSeq, controller } = params;
  const store = useSwarmStore.getState();
  const session = getLiveSession(chatSessionKey, sessionId);
  if (!session || controller.rootAbort.signal.aborted) return null;

  const member = session.members.find((m) => m.name === memberName);
  if (!member || member.status === 'killed') return null;

  const memberAbort = createMemberAbort(controller, memberName);
  store.setMemberStatus(chatSessionKey, memberName, 'working', { clearLiveOutput: true });
  store.appendMemberLog(chatSessionKey, memberName, {
    direction: 'input',
    text: directive,
  });

  const allMemberNames = session.members.map((m) => m.name);
  const prompt = buildWorkerTurnPrompt({
    member,
    task: session.task,
    cwd: session.cwd,
    boardPosts: session.posts,
    allMemberNames,
    directive,
  });

  try {
    const result = await controller.executor({
      member,
      system: `You are @${member.name} (${member.role}) in a collaborative Swarm.`,
      prompt,
      cwd: session.cwd,
      readOnly: member.readOnly,
      selection: controller.selection,
      signal: memberAbort.signal,
      onDelta: (chunk) => {
        useSwarmStore.getState().appendMemberLiveOutput(chatSessionKey, memberName, chunk);
      },
    });

    if (memberAbort.signal.aborted || controller.rootAbort.signal.aborted) {
      return null;
    }

    const latest = getLiveSession(chatSessionKey, sessionId);
    if (!latest) return null;

    const text = result.text || `Completed turn for @${memberName}.`;
    const knownNames = latest.members.map((m) => m.name);
    let mentions = extractMentions(text, knownNames);
    if (mentions.length === 0) {
      if (member.role === 'author' && knownNames.includes('verifier')) {
        mentions = ['verifier'];
      } else if (member.role === 'verifier') {
        mentions = ['coordinator'];
      }
    }
    const filesChanged = extractMentionedFiles(text);

    useSwarmStore.getState().updateMember(chatSessionKey, memberName, (m) => ({
      ...m,
      status: 'waiting',
      hasRunOnce: true,
      turnCount: m.turnCount + 1,
      liveOutput: '',
      modelLabel: result.modelLabel ?? m.modelLabel,
      error: undefined,
    }));
    useSwarmStore.getState().appendMemberLog(chatSessionKey, memberName, {
      direction: 'output',
      text,
    });

    const post = useSwarmStore.getState().addPost(chatSessionKey, {
      from: memberName,
      mentions,
      isBroadcast: mentions.includes('all'),
      kind: member.role === 'verifier' ? 'verification' : 'update',
      body: text,
      filesChanged: filesChanged.length > 0 ? filesChanged : undefined,
      refSeq,
    });

    return { text, mentions, postSeq: post?.seq };
  } catch (err) {
    if (memberAbort.signal.aborted || controller.rootAbort.signal.aborted) {
      return null;
    }
    const msg = err instanceof Error ? err.message : String(err);
    useSwarmStore.getState().setMemberStatus(chatSessionKey, memberName, 'error', {
      error: msg,
      clearLiveOutput: true,
    });
    useSwarmStore.getState().appendMemberLog(chatSessionKey, memberName, {
      direction: 'system',
      text: `Error: ${msg}`,
    });
    useSwarmStore.getState().addPost(chatSessionKey, {
      from: memberName,
      mentions: ['coordinator'],
      kind: 'error',
      body: `Encountered an error while running: ${msg}`,
      refSeq,
    });
    return null;
  }
}

function formatCoordinatorLaunchSummary(
  title: string,
  cwd: string,
  workers: SwarmMember[],
  locale: 'zh-CN' | 'en-US',
): string {
  const bullets = workers
    .map((w) => `- \`${w.name}\` — ${w.summary}`)
    .join('\n');
  if (locale === 'zh-CN') {
    return `已启动 **${title}** Swarm${cwd ? `（\`${cwd}\`）` : ''}，已分配以下独立 Worker：\n\n${bullets}\n\n待 \`verifier\` 完成检查与测试后将自动汇报结果。`;
  }
  return `I have started the **${title}** swarm${cwd ? ` in \`${cwd}\`` : ''} with dedicated workers:\n\n${bullets}\n\nI'll report back once \`verifier\` completes the review and test run.`;
}

/**
 * Start a brand new `/swarm` orchestration in `chatSessionKey`.
 * Completely standalone from `/studio`.
 */
export async function startSwarm(options: StartSwarmOptions): Promise<SwarmSession> {
  const {
    chatSessionKey,
    task,
    cwd,
    locale,
    selection,
    executor = defaultSwarmExecutor,
    onMainChatUpdate,
    maxFixRounds = 2,
  } = options;

  // Stop any previous running swarm in this chat session.
  stopSwarm(chatSessionKey);

  const sessionId = makeId('swarm');
  const rootAbort = new AbortController();
  const controller: ActiveSwarmController = {
    sessionId,
    rootAbort,
    memberAborts: new Map(),
    selection,
    locale,
    executor,
  };
  activeControllers.set(chatSessionKey, controller);

  const store = useSwarmStore.getState();
  const initialSession = store.createSession({
    id: sessionId,
    chatSessionKey,
    cwd,
    task,
    coordinatorModelLabel: selection.modelOverride || selection.adapter,
  });

  // Run orchestration asynchronously so caller can immediately render Swarm UI.
  void (async () => {
    try {
      const coordMember = useSwarmStore
        .getState()
        .getSession(chatSessionKey)
        ?.members.find((m) => m.name === 'coordinator');
      if (!coordMember) return;

      // 1. Coordinator plans the swarm
      const planPrompt = buildCoordinatorPlanPrompt(task, cwd, locale);
      const planResult = await executor({
        member: coordMember,
        system: 'You are a precise Swarm Coordinator. Return valid JSON only.',
        prompt: planPrompt,
        cwd,
        readOnly: true,
        selection,
        signal: rootAbort.signal,
        onDelta: (chunk) => {
          useSwarmStore.getState().appendMemberLiveOutput(chatSessionKey, 'coordinator', chunk);
        },
      });

      if (rootAbort.signal.aborted) return;

      const plan = parseCoordinatorPlan(planResult.text, task, cwd);
      const now = Date.now();
      const workerMembers: SwarmMember[] = plan.workers.map((spec, idx) => ({
        name: spec.name,
        role: spec.role,
        summary: spec.summary,
        ownedPaths: spec.ownedPaths,
        readOnly: spec.readOnly,
        color: pickMemberColor(idx + 1, spec.role),
        status: 'waiting',
        modelLabel: planResult.modelLabel || selection.modelOverride || selection.adapter,
        cliSessionId: makeId(`swarm_cli_${spec.name}`),
        hasRunOnce: false,
        turnCount: 0,
        liveOutput: '',
        logs: [],
        lastActiveAt: now,
      }));

      const s = useSwarmStore.getState();
      s.setSessionStatus(chatSessionKey, 'running', { title: plan.title });
      s.updateMember(chatSessionKey, 'coordinator', (m) => ({
        ...m,
        status: 'waiting',
        hasRunOnce: true,
        turnCount: m.turnCount + 1,
        liveOutput: '',
        modelLabel: planResult.modelLabel ?? m.modelLabel,
      }));
      s.appendMemberLog(chatSessionKey, 'coordinator', {
        direction: 'output',
        text: `Planned "${plan.title}" with ${workerMembers.length} workers: ${workerMembers.map((w) => `@${w.name}`).join(', ')}`,
      });
      s.addMembers(chatSessionKey, workerMembers);

      // 2. Post public briefs on the Shared Board (#1, #2, ...)
      const nonMonitorNames = workerMembers
        .filter((w) => w.role !== 'monitor')
        .map((w) => w.name);

      const briefSeqByWorker = new Map<string, number>();
      for (const spec of plan.workers) {
        const mentions =
          spec.role === 'monitor'
            ? [spec.name]
            : Array.from(new Set([spec.name, ...nonMonitorNames]));
        const post = useSwarmStore.getState().addPost(chatSessionKey, {
          from: 'coordinator',
          mentions,
          kind: 'brief',
          body: spec.brief,
        });
        if (post) briefSeqByWorker.set(spec.name, post.seq);
      }

      onMainChatUpdate?.(
        formatCoordinatorLaunchSummary(plan.title, cwd, workerMembers, locale),
        'started',
      );

      // 3. Execute all author workers concurrently
      const authors = plan.workers.filter((w) => w.role === 'author');
      const authorResults = await Promise.allSettled(
        authors.map((spec) =>
          runSingleWorkerTurn({
            chatSessionKey,
            sessionId,
            memberName: spec.name,
            directive: spec.brief,
            refSeq: briefSeqByWorker.get(spec.name),
            controller,
          }),
        ),
      );

      if (rootAbort.signal.aborted) return;

      // Monitor checks if any author errored
      const monitorSpec = plan.workers.find((w) => w.role === 'monitor');
      const failedAuthors = authors.filter((_, idx) => {
        const r = authorResults[idx];
        return r.status === 'rejected' || r.value === null;
      });
      if (monitorSpec && failedAuthors.length > 0) {
        useSwarmStore.getState().addPost(chatSessionKey, {
          from: monitorSpec.name,
          mentions: ['coordinator'],
          kind: 'monitor',
          body: `Detected ${failedAuthors.length} author worker(s) that did not complete cleanly: ${failedAuthors.map((a) => `@${a.name}`).join(', ')}. Proceeding to verification with available outputs.`,
        });
      }

      // 4. Verification + bounded fix loop
      const verifierSpec = plan.workers.find((w) => w.role === 'verifier');
      if (verifierSpec && !rootAbort.signal.aborted) {
        const authorNameSet = new Set(authors.map((a) => a.name));
        for (let round = 0; round <= maxFixRounds; round += 1) {
          if (rootAbort.signal.aborted) return;
          const vRes = await runSingleWorkerTurn({
            chatSessionKey,
            sessionId,
            memberName: verifierSpec.name,
            directive:
              round === 0
                ? verifierSpec.brief
                : 'Authors have posted updates after your review. Re-verify the diffs and re-run checks, then report to @coordinator (or mention an author if blocking issues remain).',
            refSeq: briefSeqByWorker.get(verifierSpec.name),
            controller,
          });
          if (!vRes || rootAbort.signal.aborted) break;

          // If verifier explicitly mentioned author worker(s) and NOT coordinator, trigger fix turn.
          const authorsToFix = vRes.mentions.filter((m) => authorNameSet.has(m));
          const approved = vRes.mentions.includes('coordinator') && authorsToFix.length === 0;
          if (approved || authorsToFix.length === 0 || round >= maxFixRounds) {
            break;
          }

          await Promise.allSettled(
            authorsToFix.map((authorName) =>
              runSingleWorkerTurn({
                chatSessionKey,
                sessionId,
                memberName: authorName,
                directive: `Address the review feedback posted by @${verifierSpec.name} in #${vRes.postSeq ?? ''}, then report back to @${verifierSpec.name}.`,
                refSeq: vRes.postSeq,
                controller,
              }),
            ),
          );
        }
      }

      if (rootAbort.signal.aborted) return;

      // 5. Coordinator final synthesis
      const latestSession = getLiveSession(chatSessionKey, sessionId);
      if (!latestSession) return;

      const latestCoord = latestSession.members.find((m) => m.name === 'coordinator');
      if (!latestCoord) return;

      useSwarmStore.getState().setMemberStatus(chatSessionKey, 'coordinator', 'working', {
        clearLiveOutput: true,
      });
      const summaryPrompt = buildCoordinatorSummaryPrompt({
        title: latestSession.title,
        task: latestSession.task,
        members: latestSession.members,
        boardPosts: latestSession.posts,
        locale,
      });

      const summaryResult = await executor({
        member: latestCoord,
        system: 'You are the Swarm Coordinator writing the final summary for the user.',
        prompt: summaryPrompt,
        cwd,
        readOnly: true,
        selection,
        signal: rootAbort.signal,
        onDelta: (chunk) => {
          useSwarmStore.getState().appendMemberLiveOutput(chatSessionKey, 'coordinator', chunk);
        },
      });

      if (rootAbort.signal.aborted) return;

      const finalSummary = summaryResult.text.trim();
      useSwarmStore.getState().addPost(chatSessionKey, {
        from: 'coordinator',
        mentions: ['all'],
        isBroadcast: true,
        kind: 'summary',
        body: finalSummary,
      });

      // Mark all active non-error members done
      const afterSummary = getLiveSession(chatSessionKey, sessionId);
      if (afterSummary) {
        for (const m of afterSummary.members) {
          if (m.status === 'working' || m.status === 'waiting') {
            useSwarmStore.getState().setMemberStatus(chatSessionKey, m.name, 'done', {
              clearLiveOutput: true,
            });
          }
        }
      }
      useSwarmStore.getState().setSessionStatus(chatSessionKey, 'completed', {
        finalSummary,
      });
      onMainChatUpdate?.(finalSummary, 'completed');
    } catch (err) {
      if (rootAbort.signal.aborted) return;
      const msg = err instanceof Error ? err.message : String(err);
      useSwarmStore.getState().setMemberStatus(chatSessionKey, 'coordinator', 'error', {
        error: msg,
        clearLiveOutput: true,
      });
      useSwarmStore.getState().setSessionStatus(chatSessionKey, 'error', { error: msg });
      useSwarmStore.getState().addPost(chatSessionKey, {
        from: 'coordinator',
        mentions: [],
        kind: 'error',
        body: `Swarm failed: ${msg}`,
      });
      onMainChatUpdate?.(msg, 'error');
    } finally {
      if (activeControllers.get(chatSessionKey)?.sessionId === sessionId) {
        activeControllers.delete(chatSessionKey);
      }
    }
  })();

  return initialSession;
}

/**
 * User posts a steer message to the Board targeting `@memberName` (or `@all`)
 * and immediately wakes the target worker(s) with their warm session context.
 */
export async function steerSwarm(params: {
  chatSessionKey: string;
  body: string;
  targetMember?: string;
  selection?: GatewaySelection;
  executor?: SwarmModelExecutor;
}): Promise<void> {
  const { chatSessionKey, body, targetMember, selection, executor } = params;
  const trimmed = body.trim();
  if (!trimmed) return;

  const session = useSwarmStore.getState().getSession(chatSessionKey);
  if (!session) return;

  const knownNames = session.members.map((m) => m.name);
  const parsedMentions = extractMentions(trimmed, knownNames);
  const mentions =
    parsedMentions.length > 0
      ? parsedMentions
      : targetMember
        ? [targetMember]
        : ['coordinator'];

  const isBroadcast = mentions.includes('all');
  const post = useSwarmStore.getState().addPost(chatSessionKey, {
    from: 'user',
    mentions,
    isBroadcast,
    kind: 'steer',
    body: trimmed,
  });

  const targets = isBroadcast
    ? session.members
        .filter((m) => m.role !== 'coordinator' && m.role !== 'monitor' && m.status !== 'killed')
        .map((m) => m.name)
    : mentions.filter((name) => knownNames.includes(name));

  if (targets.length === 0) return;

  let controller = activeControllers.get(chatSessionKey);
  if (!controller) {
    controller = {
      sessionId: session.id,
      rootAbort: new AbortController(),
      memberAborts: new Map(),
      selection: selection ?? { adapter: 'claude-code', modelClass: 'balanced' },
      locale: 'zh-CN',
      executor: executor ?? defaultSwarmExecutor,
    };
    activeControllers.set(chatSessionKey, controller);
  }
  const activeController = controller;

  if (session.status !== 'running') {
    useSwarmStore.getState().setSessionStatus(chatSessionKey, 'running');
  }

  await Promise.allSettled(
    targets.map((name) =>
      runSingleWorkerTurn({
        chatSessionKey,
        sessionId: session.id,
        memberName: name,
        directive: `User steered you on the board (#${post?.seq ?? ''}): ${trimmed}`,
        refSeq: post?.seq,
        controller: activeController,
      }),
    ),
  );
}

export function stopSwarmMember(chatSessionKey: string, memberName: string): void {
  const controller = activeControllers.get(chatSessionKey);
  controller?.memberAborts.get(memberName)?.abort();
  controller?.memberAborts.delete(memberName);
  useSwarmStore.getState().setMemberStatus(chatSessionKey, memberName, 'killed', {
    clearLiveOutput: true,
  });
}

export function stopSwarm(chatSessionKey: string): void {
  const controller = activeControllers.get(chatSessionKey);
  if (controller) {
    controller.rootAbort.abort();
    activeControllers.delete(chatSessionKey);
  }
  const session = useSwarmStore.getState().getSession(chatSessionKey);
  if (!session) return;
  if (session.status === 'planning' || session.status === 'running') {
    for (const m of session.members) {
      if (m.status === 'working') {
        useSwarmStore.getState().setMemberStatus(chatSessionKey, m.name, 'waiting', {
          clearLiveOutput: true,
        });
      }
    }
    useSwarmStore.getState().setSessionStatus(chatSessionKey, 'stopped');
  }
}
