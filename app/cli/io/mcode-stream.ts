/**
 * MiniMax Code (`mcode exec --output-format stream-json`) argv and event parser.
 * Mirrors `src-tauri/src/mcode_stream.rs`. The prompt is JSON on stdin.
 */

export interface McodeStep {
  progress: string;
  output?: string;
  error?: string;
  usage?: Record<string, number>;
  tool?: { id: string; name: string; status: 'running' | 'done'; subject: string };
  finished: boolean;
}

export function permissionPolicy(permission: string | undefined): 'smart' | 'full' | 'off' {
  if (permission === 'readonly') return 'off';
  if (permission === 'ask') return 'smart';
  return 'full';
}

export function execArgs(options: {
  cwd?: string;
  model?: string;
  effort?: string;
  permission?: string;
}): string[] {
  const args = [
    'exec',
    '--output-format=stream-json',
    '--input=-',
    '--input-format=json',
    '--prompt-mode=coding',
    `--permission=${permissionPolicy(options.permission)}`,
  ];
  const model = options.model?.trim();
  if (model) args.push(`--model=${model}`);
  const effort = options.effort?.trim();
  if (effort) args.push(`--effort=${effort}`);
  const cwd = options.cwd?.trim();
  if (cwd) args.push(`--cwd=${cwd}`);
  return args;
}

export function stdinBody(prompt: string): string {
  return `${JSON.stringify({ prompt })}\n`;
}

export class McodeParser {
  private inThink = false;
  private requestingSent = false;
  private readonly seen = new Map<string, string>();

  pushLine(line: string): McodeStep | undefined {
    const text = line.trim();
    if (!text) return undefined;
    try {
      return this.push(JSON.parse(text) as Record<string, unknown>);
    } catch {
      return undefined;
    }
  }

  push(event: Record<string, unknown>): McodeStep {
    const kind = typeof event.type === 'string' ? event.type : '';
    if (kind === 'turn.started') {
      if (this.requestingSent) return emptyStep();
      this.requestingSent = true;
      return { ...emptyStep(), progress: '⏳ 正在请求模型…\n' };
    }
    if (kind === 'item.started' || kind === 'item.updated' || kind === 'item.completed') {
      return this.onItem(kind, isRecord(event.item) ? event.item : {});
    }
    if (kind === 'turn.completed') {
      return { ...emptyStep(), usage: usageJson(event.usage) };
    }
    if (kind === 'turn.failed') {
      return {
        ...emptyStep(),
        error: failureText(event.error, 'MiniMax Code 本轮失败'),
        usage: usageJson(event.usage),
        finished: true,
      };
    }
    if (kind === 'exec.completed') {
      return this.onCompleted(isRecord(event.result) ? event.result : {});
    }
    return emptyStep();
  }

  private onItem(eventType: string, item: Record<string, unknown>): McodeStep {
    const id = typeof item.id === 'string' ? item.id : '';
    const kind = typeof item.type === 'string' ? item.type : '';
    if (kind === 'agent_message' || kind === 'reasoning') {
      const piece = this.takeText(id, item);
      if (!piece) return emptyStep();
      let progress = '';
      if (kind === 'reasoning') {
        if (!this.inThink) {
          progress += '<think>';
          this.inThink = true;
        }
        progress += piece;
        if (eventType === 'item.completed' && this.inThink) {
          progress += '</think>';
          this.inThink = false;
        }
      } else {
        if (this.inThink) {
          progress += '</think>';
          this.inThink = false;
        }
        progress += piece;
      }
      return { ...emptyStep(), progress };
    }
    if (kind === 'tool_call' && eventType !== 'item.updated') {
      return { ...emptyStep(), tool: toolPatch(item, eventType === 'item.completed') };
    }
    return emptyStep();
  }

  private onCompleted(result: Record<string, unknown>): McodeStep {
    let progress = '';
    if (this.inThink) {
      progress += '</think>';
      this.inThink = false;
    }
    const status = typeof result.status === 'string' ? result.status : '';
    const output = outputText(result.output);
    return {
      progress,
      output,
      error: status === 'succeeded' ? undefined : failureText(result.error, `MiniMax Code 本轮未成功（${status}）`),
      usage: usageJson(result.usage),
      finished: true,
    };
  }

  private takeText(id: string, item: Record<string, unknown>): string {
    if (typeof item.contentDelta === 'string' && item.contentDelta) {
      this.seen.set(id, `${this.seen.get(id) ?? ''}${item.contentDelta}`);
      return item.contentDelta;
    }
    if (typeof item.content !== 'string' || !item.content) return '';
    const prev = this.seen.get(id) ?? '';
    if (item.content.startsWith(prev)) {
      const suffix = item.content.slice(prev.length);
      if (!suffix) return '';
      this.seen.set(id, item.content);
      return suffix;
    }
    this.seen.set(id, item.content);
    return item.content;
  }
}

function emptyStep(): McodeStep {
  return { progress: '', finished: false };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function outputText(value: unknown): string | undefined {
  if (typeof value === 'string') return value.trim() ? value : undefined;
  if (value == null) return undefined;
  return JSON.stringify(value);
}

function failureText(error: unknown, fallback: string): string {
  if (isRecord(error) && typeof error.message === 'string' && error.message.trim()) {
    return error.message.trim();
  }
  return fallback;
}

function usageJson(usage: unknown): Record<string, number> | undefined {
  if (!isRecord(usage)) return undefined;
  const out: Record<string, number> = {};
  copyCount(usage, 'inputTokens', out, 'input_tokens');
  copyCount(usage, 'outputTokens', out, 'output_tokens');
  copyCount(usage, 'totalTokens', out, 'total_tokens');
  copyCount(usage, 'reasoningTokens', out, 'reasoning_tokens');
  copyCount(usage, 'cacheReadTokens', out, 'cached_input_tokens');
  copyCount(usage, 'cacheWriteTokens', out, 'cacheCreationInputTokens');
  return Object.keys(out).length > 0 ? out : undefined;
}

function copyCount(
  usage: Record<string, unknown>,
  from: string,
  out: Record<string, number>,
  to: string,
): void {
  const value = usage[from];
  if (typeof value === 'number' && Number.isFinite(value)) out[to] = value;
}

function toolPatch(
  item: Record<string, unknown>,
  done: boolean,
): McodeStep['tool'] {
  const call = isRecord(item.toolCall) ? item.toolCall : {};
  const id = typeof call.id === 'string' && call.id
    ? call.id
    : typeof item.id === 'string' && item.id
      ? item.id
      : 'mcode-tool';
  const name = typeof call.name === 'string' && call.name ? call.name : 'tool';
  return {
    id,
    name,
    status: done ? 'done' : 'running',
    subject: toolSubject(call.input),
  };
}

function toolSubject(input: unknown): string {
  if (typeof input === 'string') return truncate(input, 160);
  if (!isRecord(input)) return input == null ? '' : truncate(JSON.stringify(input), 160);
  for (const key of ['command', 'cmd', 'path', 'file_path', 'filePath', 'query', 'pattern']) {
    const value = input[key];
    if (typeof value === 'string') return truncate(value, 160);
  }
  return truncate(JSON.stringify(input), 160);
}

function truncate(text: string, maxChars: number): string {
  const chars = Array.from(text);
  return chars.length > maxChars ? `${chars.slice(0, maxChars).join('')}…` : text;
}
