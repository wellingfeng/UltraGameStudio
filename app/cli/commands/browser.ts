import { resolve } from 'node:path';
import { CliError } from '../utils/fs';

export interface BrowserOptions {
  id?: string;
  out?: string;
  expanded?: boolean;
  clear?: boolean;
  noClear?: boolean;
  limit?: string;
  timeout?: string;
  text?: string;
  waitMs?: string;
  bridgeUrl?: string;
  bridgeToken?: string;
  format?: string;
  json?: boolean;
}

interface BridgeResponse {
  ok: boolean;
  error?: string;
  browserId?: string;
  defaultBrowserId?: string | null;
  browsers?: Array<{ browserId: string; url: string }>;
  data?: unknown;
}

function resolveBridgeConfig(opts: BrowserOptions): { baseUrl: string; token: string } {
  const baseUrl = (opts.bridgeUrl || process.env.UGS_BROWSER_BRIDGE_URL || '').trim().replace(/\/+$/, '');
  const token = (opts.bridgeToken || process.env.UGS_BROWSER_BRIDGE_TOKEN || '').trim();
  if (!baseUrl || !token) {
    throw new CliError(
      '未检测到 UGS 内置浏览器控制桥（缺少 UGS_BROWSER_BRIDGE_URL / UGS_BROWSER_BRIDGE_TOKEN）。请在 UGS 会话中运行，或通过 --bridge-url / --bridge-token 指定。',
      2,
    );
  }
  return { baseUrl, token };
}

async function callBridge(
  opts: BrowserOptions,
  method: 'GET' | 'POST',
  path: string,
  body?: Record<string, unknown>,
): Promise<BridgeResponse> {
  const { baseUrl, token } = resolveBridgeConfig(opts);
  const url = `${baseUrl}${path}`;
  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}),
      },
      body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined,
    });
  } catch (error) {
    throw new CliError(
      `无法连接 UGS 内置浏览器控制桥 (${baseUrl}): ${error instanceof Error ? error.message : String(error)}`,
      1,
    );
  }

  const raw = await response.text();
  let parsed: BridgeResponse;
  try {
    parsed = JSON.parse(raw) as BridgeResponse;
  } catch {
    throw new CliError(`控制桥返回非 JSON 响应 (HTTP ${response.status}): ${raw.slice(0, 200)}`, 1);
  }
  if (!response.ok || !parsed.ok) {
    throw new CliError(parsed.error || `控制桥请求失败 (HTTP ${response.status})`, 1);
  }
  return parsed;
}

function parseIntOption(raw: string | undefined, fallback: number, name: string): number {
  if (raw === undefined || raw === '') return fallback;
  const value = Number.parseInt(raw, 10);
  if (!Number.isFinite(value) || value < 0) {
    throw new CliError(`参数 ${name} 必须为非负整数`, 2);
  }
  return value;
}

function writeOutput(payload: unknown, opts: BrowserOptions): void {
  const format = opts.json ? 'json' : (opts.format || 'json').toLowerCase();
  if (format === 'text' && typeof payload === 'string') {
    process.stdout.write(`${payload}\n`);
    return;
  }
  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
}

export async function runBrowser(
  action: string,
  arg1?: string,
  arg2?: string,
  opts: BrowserOptions = {},
): Promise<number> {
  const cmd = (action || '').trim().toLowerCase();
  const browserId = opts.id?.trim() || undefined;

  switch (cmd) {
    case 'health': {
      const res = await callBridge(opts, 'GET', '/health');
      writeOutput(res, opts);
      return 0;
    }
    case 'state':
    case 'list': {
      const res = await callBridge(opts, 'GET', '/state');
      writeOutput(
        {
          defaultBrowserId: res.defaultBrowserId ?? null,
          browsers: res.browsers ?? [],
        },
        opts,
      );
      return 0;
    }
    case 'open':
    case 'goto':
    case 'navigate': {
      if (!arg1?.trim()) {
        throw new CliError('用法: ugs browser open <url> [--id <id>] [--expanded]', 2);
      }
      const waitMs = parseIntOption(opts.waitMs, 6000, '--wait-ms');
      const res = await callBridge(opts, 'POST', '/open', {
        url: arg1.trim(),
        browserId,
        expanded: Boolean(opts.expanded),
        waitMs,
      });
      writeOutput(res.data, opts);
      return 0;
    }
    case 'close': {
      const res = await callBridge(opts, 'POST', '/close', { browserId });
      writeOutput(res.data, opts);
      return 0;
    }
    case 'reload':
    case 'back':
    case 'forward': {
      const res = await callBridge(opts, 'POST', '/action', { browserId, action: cmd });
      writeOutput(res.data, opts);
      return 0;
    }
    case 'text':
    case 'context': {
      const res = await callBridge(opts, 'POST', '/text', { browserId });
      writeOutput(res.data, opts);
      return 0;
    }
    case 'eval':
    case 'js': {
      if (!arg1?.trim()) {
        throw new CliError('用法: ugs browser eval "<js表达式>" [--id <id>]', 2);
      }
      const res = await callBridge(opts, 'POST', '/eval', { browserId, script: arg1 });
      writeOutput(res.data, opts);
      return 0;
    }
    case 'click': {
      if (!arg1?.trim()) {
        throw new CliError('用法: ugs browser click "<CSS选择器>" [--id <id>]', 2);
      }
      const res = await callBridge(opts, 'POST', '/click', { browserId, selector: arg1 });
      writeOutput(res.data, opts);
      return 0;
    }
    case 'fill':
    case 'type': {
      if (!arg1?.trim() || arg2 === undefined) {
        throw new CliError('用法: ugs browser fill "<CSS选择器>" "<输入值>" [--no-clear] [--id <id>]', 2);
      }
      const res = await callBridge(opts, 'POST', '/fill', {
        browserId,
        selector: arg1,
        value: arg2,
        clear: !opts.noClear,
      });
      writeOutput(res.data, opts);
      return 0;
    }
    case 'wait': {
      const selector = arg1?.trim() || undefined;
      const text = opts.text ?? arg2;
      if (!selector && !text) {
        throw new CliError('用法: ugs browser wait "<CSS选择器>" [--text "<文本>"] [--timeout 5000]', 2);
      }
      const timeoutMs = parseIntOption(opts.timeout, 5000, '--timeout');
      const res = await callBridge(opts, 'POST', '/wait', {
        browserId,
        selector,
        text,
        timeoutMs,
      });
      writeOutput(res.data, opts);
      return 0;
    }
    case 'screenshot':
    case 'shot': {
      const rawOut = opts.out?.trim() || arg1?.trim();
      const out = rawOut ? resolve(rawOut) : undefined;
      const res = await callBridge(opts, 'POST', '/screenshot', { browserId, out });
      writeOutput(res.data, opts);
      return 0;
    }
    case 'console':
    case 'logs': {
      const limit = parseIntOption(opts.limit, 100, '--limit');
      const res = await callBridge(opts, 'POST', '/console', {
        browserId,
        clear: Boolean(opts.clear),
        limit,
      });
      writeOutput(res.data, opts);
      return 0;
    }
    case 'cdp': {
      if (!arg1?.trim()) {
        throw new CliError('用法: ugs browser cdp "<method>" [paramsJson] [--id <id>]', 2);
      }
      let params: unknown = {};
      if (arg2?.trim()) {
        try {
          params = JSON.parse(arg2);
        } catch (error) {
          throw new CliError(
            `CDP params 不是合法 JSON: ${error instanceof Error ? error.message : String(error)}`,
            2,
          );
        }
      }
      const res = await callBridge(opts, 'POST', '/cdp', {
        browserId,
        method: arg1.trim(),
        params,
      });
      writeOutput(res.data, opts);
      return 0;
    }
    default:
      throw new CliError(
        `不支持的 browser 子命令: "${action}"。可用：open | state | text | eval | click | fill | wait | screenshot | console | cdp | reload | back | forward | close`,
        2,
      );
  }
}
