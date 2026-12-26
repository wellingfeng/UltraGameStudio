/**
 * CLI-side executable discovery + model-flag gating. A faithful Node port of
 * `src-tauri/src/cli_runtime.rs` (`adapter_binary`, `should_pass_model`, the
 * PATH / PATHEXT scan) and `lib/modelGateway/resolver.ts`
 * (`looksLikeClaudeModelId`). No tauri / react / zustand: pure `node:fs` +
 * `node:path` + `process.env`.
 *
 * Resolution order for a CLI binary (highest priority first):
 *   1. explicit override (`cliCommand` arg — an absolute path or a bare name)
 *   2. `UGS_<ADAPTER>_PATH` env var (e.g. UGS_CLAUDE_PATH / UGS_CODEX_PATH)
 *   3. config-file `adapters.<adapter>.path` (passed in by the caller)
 *   4. official Codex/Grok runtime (`CODEX_CLI_PATH` / `~/.grok/bin/agent-host`)
 *   5. PATH scan for the adapter's default binary name (+ PATHEXT on Windows)
 */
import { chmodSync, copyFileSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';

const IS_WINDOWS = process.platform === 'win32';

/** Map an adapter id to its default executable name (mirrors adapter_binary). */
export function adapterBinary(adapter: string): string {
  switch (adapter) {
    case 'claude-code':
    case 'claude':
      return 'claude';
    case 'codex':
      return 'codex';
    case 'gemini':
      return 'gemini';
    case 'grok':
      return 'grok';
    case 'minimax':
    case 'mcode':
      return 'mcode';
    default:
      return adapter;
  }
}

/** Map an adapter id to its wire protocol (mirrors adapter_protocol). */
export function adapterProtocol(adapter: string): 'claude' | 'codex' | 'gemini' | string {
  switch (adapter) {
    case 'claude-code':
    case 'claude':
      return 'claude';
    case 'codex':
      return 'codex';
    case 'gemini':
      return 'gemini';
    case 'grok':
      return 'grok';
    case 'minimax':
    case 'mcode':
      return 'minimax';
    default:
      return adapter;
  }
}

/**
 * Whether a model id/label is safe to forward as the CLI's `--model` flag.
 * Mirrors `should_pass_model` in cli_runtime.rs exactly:
 *   - grok: pass real ids, including subscription third-party ids (`claude-*`,
 *     `gpt-*`, `gemini-*`). Reject bare Claude Code tier aliases.
 *   - codex/gemini: reject Claude tiers + `claude-*` ids, pass real upstream ids.
 *   - claude-code: only genuine `claude*` ids or the bare tier aliases.
 */
export function shouldPassModel(adapter: string, model: string | undefined): boolean {
  const m = (model ?? '').trim();
  if (!m) return false;
  const lower = m.toLowerCase();
  const protocol = adapterProtocol(adapter);
  if (protocol === 'grok') {
    return lower !== 'haiku' && lower !== 'sonnet' && lower !== 'opus';
  }
  if (protocol === 'codex' || protocol === 'gemini') {
    return (
      lower !== 'haiku' &&
      lower !== 'sonnet' &&
      lower !== 'opus' &&
      !lower.startsWith('claude-')
    );
  }
  if (protocol === 'minimax') {
    // mcode --model only accepts provider/model[#variant].
    return (
      lower.includes('/') &&
      lower !== 'haiku' &&
      lower !== 'sonnet' &&
      lower !== 'opus' &&
      !lower.startsWith('claude-')
    );
  }
  // claude-code: forward real Claude ids or the bare tier aliases the CLI maps.
  return (
    lower === 'haiku' || lower === 'sonnet' || lower === 'opus' || lower.startsWith('claude')
  );
}

function looksLikePath(raw: string): boolean {
  return raw.includes('/') || raw.includes('\\') || isAbsolute(raw);
}

function isExecutableFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function userHomeDir(): string {
  return process.env.USERPROFILE?.trim() || process.env.HOME?.trim() || homedir();
}

/**
 * Best-effort self-heal for Bun-installed Claude Code after an interrupted
 * auto-update leaves the package bin missing and only `claude(.exe).old.*`
 * remains. The PATH shim still exists, but Bun exits before Claude starts.
 */
export function repairClaudeBunInstall(homeDir: string = userHomeDir()): boolean {
  const home = homeDir.trim();
  if (!home) return false;

  const binDir = join(
    home,
    '.bun',
    'install',
    'global',
    'node_modules',
    '@anthropic-ai',
    'claude-code',
    'bin',
  );

  for (const targetName of ['claude.exe', 'claude']) {
    const target = join(binDir, targetName);
    if (isExecutableFile(target)) return false;

    const prefix = `${targetName}.old.`;
    let newest: { path: string; mtimeMs: number } | null = null;
    try {
      for (const name of readdirSync(binDir)) {
        if (!name.startsWith(prefix)) continue;
        const path = join(binDir, name);
        const stat = statSync(path);
        if (!stat.isFile()) continue;
        if (!newest || stat.mtimeMs > newest.mtimeMs) {
          newest = { path, mtimeMs: stat.mtimeMs };
        }
      }
    } catch {
      return false;
    }

    if (newest) {
      try {
        copyFileSync(newest.path, target);
        chmodSync(target, statSync(newest.path).mode);
        return true;
      } catch {
        return false;
      }
    }
  }

  return false;
}

/** Windows PATHEXT variants for a bare command (e.g. claude -> claude.CMD …). */
function pathextVariants(command: string): string[] {
  const pathext =
    process.env.PATHEXT && process.env.PATHEXT.trim()
      ? process.env.PATHEXT
      : '.COM;.EXE;.BAT;.CMD';
  const exts = pathext
    .split(';')
    .map((e) => e.trim())
    .filter(Boolean);
  return exts.map((ext) => `${command}${ext}`);
}

/** Scan PATH (and PATHEXT on Windows) for `command`. Returns the full path or null. */
function searchPath(command: string): string | null {
  const pathVar = process.env.PATH ?? process.env.Path ?? '';
  if (!pathVar) return null;
  const variants =
    IS_WINDOWS && !/\.[a-z0-9]+$/i.test(command)
      ? // An npm global install ships an extensionless POSIX shim next to the
        // `.cmd`/`.ps1` launchers. Windows cannot execute that file (Node:
        // ENOENT, CreateProcess: %1 is not a valid Win32 application), so the
        // PATHEXT launchers must win; the bare name stays as a last resort.
        [...pathextVariants(command), command]
      : [command];
  for (const dir of pathVar.split(delimiter)) {
    if (!dir) continue;
    for (const variant of variants) {
      const candidate = join(dir, variant);
      if (isExecutableFile(candidate)) return candidate;
    }
  }
  return null;
}

function preferredCodexPath(): string | null {
  const configured = process.env.CODEX_CLI_PATH?.trim();
  if (configured && isExecutableFile(configured)) return configured;

  const configPath = join(
    process.env.CODEX_HOME?.trim() || join(userHomeDir(), '.codex'),
    'config.toml',
  );
  try {
    const text = readFileSync(configPath, 'utf8');
    const match = text.match(/CODEX_CLI_PATH\s*=\s*(['"])(.*?)\1/);
    const path = match?.[2]?.trim();
    if (path && isExecutableFile(path)) return path;
  } catch {
    /* use the installed runtime fallback */
  }

  if (IS_WINDOWS) {
    const root = process.env.LOCALAPPDATA?.trim();
    if (root) {
      try {
        const paths = readdirSync(join(root, 'OpenAI', 'Codex', 'bin'))
          .map((name) => join(root, 'OpenAI', 'Codex', 'bin', name, 'codex.exe'))
          .filter(isExecutableFile)
          .sort()
          .reverse();
        return paths[0] ?? null;
      } catch {
        /* use PATH below */
      }
    }
  }
  return null;
}

/** Resolve a bare command or path to an executable file path, or null. */
export function resolveCommand(command: string): string | null {
  if (looksLikePath(command)) {
    return isExecutableFile(command) ? command : null;
  }
  if (command.toLowerCase() === 'codex') {
    return preferredCodexPath() ?? searchPath(command);
  }
  if (command.toLowerCase() === 'grok') {
    return preferredGrokPath() ?? searchPath(command);
  }
  return searchPath(command);
}

/** Grok unified 2.x entry point (`agent-host`), with legacy 1.x fallback. */
function preferredGrokPath(): string | null {
  // GROK_HOME is the config root (default ~/.grok), not the user home.
  const root = process.env.GROK_HOME?.trim() || join(userHomeDir(), '.grok');
  const names = IS_WINDOWS ? ['agent-host.exe', 'grok.exe'] : ['agent-host', 'grok'];
  for (const name of names) {
    const candidate = join(root, 'bin', name);
    if (isExecutableFile(candidate)) return candidate;
  }
  return null;
}

export interface WhichCliOptions {
  /** Explicit per-call override (path or bare name) — wins over everything. */
  cliCommand?: string;
  /** Config-file `adapters.<adapter>.path`. */
  configPath?: string;
}

/**
 * Locate the executable for an adapter. Returns the command string to spawn
 * (an absolute path when discoverable, otherwise the bare binary name so spawn
 * can still resolve it). Honors override > UGS_<ADAPTER>_PATH > config > PATH.
 */
export function whichCli(adapter: string, opts: WhichCliOptions = {}): string {
  const override = opts.cliCommand?.trim();
  if (override) {
    return resolveCommand(override) ?? override;
  }

  const envKey = `UGS_${adapterEnvName(adapter)}_PATH`;
  const envPath = process.env[envKey]?.trim();
  if (envPath) {
    return resolveCommand(envPath) ?? envPath;
  }

  const configPath = opts.configPath?.trim();
  if (configPath) {
    return resolveCommand(configPath) ?? configPath;
  }

  const binary = adapterBinary(adapter);
  return resolveCommand(binary) ?? binary;
}

/** Whether an adapter's CLI can be located on this machine right now. */
export function isCliAvailable(adapter: string, opts: WhichCliOptions = {}): boolean {
  const resolved = whichCli(adapter, opts);
  // A bare name that didn't resolve to a path is "maybe": probe PATH.
  if (looksLikePath(resolved)) return isExecutableFile(resolved);
  return resolveCommand(resolved) != null;
}

function adapterEnvName(adapter: string): string {
  return adapterBinary(adapter).toUpperCase().replace(/[^A-Z0-9]+/g, '_');
}
