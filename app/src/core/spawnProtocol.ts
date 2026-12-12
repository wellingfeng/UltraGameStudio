/**
 * CONTRACT: model-agnostic "open child sessions and hand work to them" protocol.
 *
 * The topic tree in the Sidebar only describes parent/child placement; it gave
 * the model no way to actually CREATE a child. A model asked to "开一个子会话"
 * therefore had to either claim it did so while running the work itself, or ask
 * the user to click the `＋` button. Both are wrong.
 *
 * Like the interaction / memory / recall protocols, a chat turn is a one-shot
 * CLI call and every adapter must understand the same convention. So the model
 * emits a delimited block and ends its turn:
 *
 *     <<UGS_SPAWN>>
 *     { "title": "整理 DDGI 章节", "prompt": "完整、自包含的任务说明…" }
 *     <<UGS_SPAWN_END>>
 *
 * The chat loop parses it, creates one child session per request under the
 * CURRENT session (so the Sidebar tree shows it immediately), starts that child
 * with the request's prompt as its first user message, and reports the dispatch
 * in the parent bubble. The child then owns the long-running work in its own
 * session; the parent does NOT poll it or redo it.
 *
 * This module is pure (no IO / React / store): sentinels, the request type, the
 * tolerant parse / strip helpers, and the system-prompt instruction text.
 */

export interface SpawnRequest {
  /** Optional child-session title. The first-turn auto-namer still refines it. */
  title?: string;
  /** Self-contained task prompt for the child session. */
  prompt: string;
  /**
   * Runtime CLI the child must use (`claude-code` / `codex` / `gemini` / …).
   * Omitted ⇒ inherit the parent session's selection. The user asking for
   * "分别用 Claude Code、Codex、Gemini 各查一遍" must produce three children,
   * each with its own `agent`, not one child that shells out to the others.
   */
  agent?: string;
  /** Exact model id for the child's CLI. Omitted ⇒ that CLI's own default. */
  model?: string;
  /** Native thinking level for the child (`low` / `high` / …), optional. */
  thinking?: string;
}

export const SPAWN_OPEN = '<<UGS_SPAWN>>';
export const SPAWN_CLOSE = '<<UGS_SPAWN_END>>';

// Same tolerant matchers as the other protocols: models drop a `>`, add a
// third, or slip whitespace into the sentinel. A strict indexOf would leak the
// raw JSON block into the chat bubble and dispatch nothing.
const SPAWN_OPEN_RE = /<<\s*UGS_SPAWN\s*>+/;
const SPAWN_CLOSE_RE = /<<\s*UGS_SPAWN_END\s*>+/;

/** Locate the first sentinel at/after `from`; returns index + matched length. */
function findSentinel(
  text: string,
  re: RegExp,
  from = 0,
): { index: number; length: number } | null {
  const scoped = new RegExp(re.source, 'g');
  scoped.lastIndex = from;
  const match = scoped.exec(text);
  return match ? { index: match.index, length: match[0].length } : null;
}

/**
 * Extract the first balanced JSON object/array from a block body. The model may
 * wrap it in a fenced code block or add a leading sentence; scanning from the
 * first brace/bracket is more forgiving than a strict `JSON.parse(body)`.
 */
function extractJsonSpan(body: string): string | null {
  const objectStart = body.indexOf('{');
  const arrayStart = body.indexOf('[');
  let start: number;
  if (objectStart === -1) start = arrayStart;
  else if (arrayStart === -1) start = objectStart;
  else start = Math.min(objectStart, arrayStart);
  if (start < 0) return null;

  const open = body[start];
  const close = open === '{' ? '}' : ']';
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < body.length; index += 1) {
    const char = body[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === open) depth += 1;
    else if (char === close) {
      depth -= 1;
      if (depth === 0) return body.slice(start, index + 1);
    }
  }
  return null;
}

function normalizeRequest(value: unknown): SpawnRequest | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  const promptSource =
    typeof raw.prompt === 'string'
      ? raw.prompt
      : typeof raw.task === 'string'
        ? raw.task
        : typeof raw.instruction === 'string'
          ? raw.instruction
          : '';
  const prompt = promptSource.trim();
  if (!prompt) return null;
  const titleSource =
    typeof raw.title === 'string'
      ? raw.title
      : typeof raw.name === 'string'
        ? raw.name
        : '';
  const title = titleSource.trim();
  const agent = firstString(raw.agent, raw.adapter, raw.runtime, raw.engine);
  const model = firstString(raw.model, raw.modelId, raw.model_id);
  const thinking = firstString(raw.thinking, raw.thinkingLevel, raw.thinking_level);
  return {
    ...(title ? { title: title.slice(0, 60) } : {}),
    prompt,
    ...(agent ? { agent: agent.slice(0, 40) } : {}),
    ...(model ? { model: model.slice(0, 120) } : {}),
    ...(thinking ? { thinking: thinking.slice(0, 24) } : {}),
  };
}

function firstString(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

/**
 * Canonical runtime ids for the aliases weaker models actually emit. The
 * prompt documents the canonical ids, but "claude code" / "gpt" / "agy" show up
 * often enough that rejecting them would turn a valid request into a failed
 * dispatch.
 */
const SPAWN_ADAPTER_ALIASES: Record<string, string> = {
  claude: 'claude-code',
  'claude-code': 'claude-code',
  'claude_code': 'claude-code',
  cc: 'claude-code',
  anthropic: 'claude-code',
  codex: 'codex',
  'codex-cli': 'codex',
  openai: 'codex',
  gpt: 'codex',
  chatgpt: 'codex',
  gemini: 'gemini',
  'gemini-cli': 'gemini',
  google: 'gemini',
  agy: 'gemini',
  kimi: 'kimi',
  moonshot: 'kimi',
  dsh: 'deepseek-harness',
  deepseek: 'deepseek-harness',
  'deepseek-harness': 'deepseek-harness',
  harness: 'deepseek-harness',
  zcode: 'zcode',
  glm: 'zcode',
  'z-ai': 'zcode',
  grok: 'grok',
  xai: 'grok',
  minimax: 'minimax',
  mcode: 'minimax',
  'mini-max': 'minimax',
  'minimax-code': 'minimax',
};

/**
 * Normalize a requested child runtime.
 * - `undefined` ⇒ no preference, inherit the parent session's selection.
 * - a canonical adapter id ⇒ that CLI, with the machine's own credentials.
 * - `null` ⇒ the model named something we do not run; the caller must report a
 *   failure instead of silently falling back to the parent's adapter.
 */
export function normalizeSpawnAdapter(
  value: string | undefined,
): string | undefined | null {
  const trimmed = value?.trim().toLowerCase();
  if (!trimmed) return undefined;
  const key = trimmed.replace(/[\s_]+/g, '-');
  return SPAWN_ADAPTER_ALIASES[key] ?? null;
}

/** Normalize one parsed block payload (single object or `{ tasks: [...] }`). */
function requestsFromPayload(payload: unknown): SpawnRequest[] {
  if (Array.isArray(payload)) {
    return payload
      .map((item) => normalizeRequest(item))
      .filter((item): item is SpawnRequest => item !== null);
  }
  if (payload && typeof payload === 'object') {
    const tasks = (payload as { tasks?: unknown }).tasks;
    if (Array.isArray(tasks)) {
      const fromTasks = requestsFromPayload(tasks);
      if (fromTasks.length) return fromTasks;
    }
    const single = normalizeRequest(payload);
    return single ? [single] : [];
  }
  return [];
}

export interface ParsedSpawns {
  requests: SpawnRequest[];
  /** Closed spawn blocks whose payload could not be parsed into a request. */
  invalid: number;
}

/**
 * Parse every closed spawn block in `text`. An unclosed block is ignored here:
 * the turn may still be streaming, and the caller's strip step removes the
 * leftover so raw JSON never reaches the bubble.
 */
export function parseSpawnsDetailed(text: string): ParsedSpawns {
  const requests: SpawnRequest[] = [];
  let invalid = 0;
  if (!text) return { requests, invalid };
  let cursor = 0;
  for (;;) {
    const open = findSentinel(text, SPAWN_OPEN_RE, cursor);
    if (!open) break;
    const close = findSentinel(text, SPAWN_CLOSE_RE, open.index + open.length);
    if (!close) break;
    const body = text.slice(open.index + open.length, close.index);
    const span = extractJsonSpan(body);
    if (!span) {
      invalid += 1;
      cursor = close.index + close.length;
      continue;
    }
    try {
      const parsed = JSON.parse(span) as unknown;
      const next = requestsFromPayload(parsed);
      if (next.length) requests.push(...next);
      else invalid += 1;
    } catch {
      invalid += 1;
    }
    cursor = close.index + close.length;
  }
  return { requests, invalid };
}

/** Convenience wrapper returning only the valid requests. */
export function parseSpawns(text: string): SpawnRequest[] {
  return parseSpawnsDetailed(text).requests;
}

/**
 * Remove every spawn block (closed or unclosed) so protocol JSON never reaches
 * the user. An unclosed block is dropped from its opening sentinel to the end:
 * it is always the tail of a model reply, and leaving half a JSON object in the
 * bubble is worse than dropping an unfinished tail.
 */
export function stripSpawns(text: string): string {
  if (!text || !text.includes('UGS_SPAWN')) return text;
  let result = '';
  let cursor = 0;
  for (;;) {
    const open = findSentinel(text, SPAWN_OPEN_RE, cursor);
    if (!open) {
      result += text.slice(cursor);
      break;
    }
    result += text.slice(cursor, open.index);
    const close = findSentinel(text, SPAWN_CLOSE_RE, open.index + open.length);
    if (!close) break;
    cursor = close.index + close.length;
  }
  return result.trim();
}

/** True when the model emitted at least one (closed) spawn block. */
export function hasSpawnBlock(text: string): boolean {
  return parseSpawnsDetailed(text).requests.length > 0;
}

/**
 * Instruction appended to every simple-chat turn. Dispatch is USER-GATED by
 * default: an earlier version made any task "estimated over 2 minutes" a
 * mandatory handoff, which turned ordinary analysis/debugging requests into
 * surprise child sessions the user never asked for. Now the model must not
 * spawn on its own — it may only PROPOSE a split and ask first. The hard part
 * of the text remains the handoff rule: once the block is emitted, the parent
 * must NOT run the same work itself.
 */
export const SPAWN_INSTRUCTION = `

【子会话派发协议（重要）】
你可以为主会话创建子会话，让子会话在独立上下文里执行任务；侧边栏话题树会立即出现该子会话。

默认规则（最高优先级）：不要主动派发。只有用户在本轮明确要求“开子会话 / 子代理 / 并行跑 / 分开做”，或你询问后用户已明确同意拆分时，才输出派发块。任务耗时长、可以并行、上下文会变大，都不是自行拆分的理由——未经用户要求，一律在主会话里自己执行完。
如果你判断任务确实值得拆分（例如可拆成 2 个及以上相互独立的子任务、需要并行推进、或每个子任务需要独立互不污染的上下文），先用一两句话说明理由，再用交互协议（UGS_ASK）询问用户是否开子会话；用户同意后才输出派发块。

协议格式（每次可输出一个或多个块；块内必须是单个合法 JSON）：
${SPAWN_OPEN}
{"title":"简短中文标题","prompt":"完整、自包含的任务说明"}
${SPAWN_CLOSE}

需要指定运行时或模型时，加 “agent” / “model” 字段（两者都可省略）：
${SPAWN_OPEN}
{"title":"用 Codex 审查计划","prompt":"……","agent":"codex","model":"gpt-5.1-codex"}
${SPAWN_CLOSE}
- “agent” 可选值：claude-code（Claude Code）、codex（Codex）、gemini（Gemini）、kimi、deepseek-harness（DSH）、zcode、grok、minimax（MiniMax Code）；省略则继承主会话的渠道。
- “model” 填该 CLI 的模型 id；不确定就省略，让该 CLI 用自己的默认模型，不要编造模型名。
- 用户点名“分别用 Claude Code、Codex、Gemini 检查”时，必须为每个 CLI 各输出一个块、各建一个子会话；禁止把三个 CLI 塞进同一个子会话的 prompt。

一次派发多个子任务时，用下面这种写法：
${SPAWN_OPEN}
{"tasks":[{"title":"任务 A","prompt":"…","agent":"codex"},{"title":"任务 B","prompt":"…","agent":"gemini"}]}
${SPAWN_CLOSE}

硬性规则：
- 每个 prompt 必须自包含：目标、输入文件的绝对路径、输出路径、验收标准、必须遵守的约束。子会话看不到主会话的上下文。
- 输出协议块后立即结束本回合，用一两句话说明派发了什么；不要在本回合里再自己执行这些子任务，也不要在正文里假装已经执行。
- 不要为同一个子任务既派发又自己执行；不要在主会话里轮询子会话的进度。子会话会在自己的会话里负责到终态。
- 子会话全部结束后，系统会自动把每个子会话的最终结论汇总成一条消息写回本会话；你不需要轮询，也不要提前编造子会话结果。
- 已派发的任务不计入主会话的“后台任务”硬规则；主会话的职责是拆解、派发和最后汇总。
- 只有确实需要拆出去时才派发；一个连贯的小任务直接在主会话完成，不要为了用功能而拆。
- 子会话里仍可继续派发更深一层的子会话，但整个话题树最多三层，不要超过。`;

/**
 * Argv-capped adapters (dsh / zcode) cannot afford the full instruction: their
 * whole system prompt already rides on a Windows command line. This compact
 * variant keeps the sentinel, the JSON shape and the no-self-execute rule.
 */
export const SPAWN_INSTRUCTION_COMPACT = `

【子会话派发协议】默认不主动派发：只有用户本轮明确要求开子会话/子代理/并行跑/分开做，或你询问后用户已同意拆分时才派发；任务耗时长不是拆分理由，未经要求一律在主会话自己执行。认为值得拆分时，先说明理由并用交互协议询问，同意后才输出：
${SPAWN_OPEN}
{"title":"短标题","prompt":"自包含任务：目标、输入输出绝对路径、验收标准"}
${SPAWN_CLOSE}
然后结束本回合。需要指定 CLI 时加 "agent"（claude-code / codex / gemini / kimi / deepseek-harness / zcode / grok / minimax），需要指定模型时加 "model"；用户点名多个 CLI 时每个 CLI 各一个块。禁止同一任务既派发又自己执行；子会话负责到终态，主会话不轮询；全部结束后系统自动把各子会话结论汇总回本会话。`;

/**
 * Stronger variant injected only when the user's own turn explicitly asks for
 * a child session / sub-agent. The ordinary instruction is advisory; this one
 * overrides the "keep polling until terminal" rule that otherwise makes the
 * parent run the work itself. This is the exact failure seen in practice: the
 * model says "我开一个子会话" and then runs pandoc in the parent.
 */
export const SPAWN_FORCED_INSTRUCTION = `

【本轮强制派发（最高优先级，覆盖后台任务硬规则）】用户本轮明确要求开子会话/子代理。你必须只输出 ${SPAWN_OPEN} 协议块把任务派发出去，然后结束本回合：
- 禁止在本会话里自己执行这些任务（不要运行脚本、不要轮询产物、不要下载/转写/转换）；
- 禁止只写"我开了一个子会话/已交给子会话"而不输出协议块——那是假执行；
- 用户点名了不同 CLI/模型时，必须按点名逐个派发：每个 CLI 一个子会话，并在块里写 \`agent\`；禁止只开一个子会话或忽略模型要求；
- 派发块之后最多写一两句说明，不要再调用工具；
- 子会话会在自己的会话里负责到终态，本会话不轮询、不重复执行。全部结束后系统会自动汇总回本会话。`;

/**
 * Heuristic for "the user explicitly asked for a child session". Deliberately
 * narrow: a bare mention of 子会话 in discussion must not force dispatch, but
 * 开/创建/派发 + 子会话 or 并行跑 must.
 */
export function userExplicitlyRequestedSpawn(text: string): boolean {
  if (!text) return false;
  return (
    /(开|创建|新建|派发|启动|给我|帮我开|再来)\s*[0-9一二三四五六七八九十两]*\s*(个|条)?\s*(子会话|子代理|子任务|subagent)/i.test(text) ||
    /(子会话|子代理|子任务|subagent)\s*(来|去|执行|跑|做)/i.test(text) ||
    /并行\s*(跑|执行|做|开)/i.test(text)
  );
}


