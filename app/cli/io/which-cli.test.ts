import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  adapterBinary,
  adapterProtocol,
  repairClaudeBunInstall,
  resolveCommand,
  shouldPassModel,
} from './which-cli';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ugs-which-cli-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('grok adapter mapping', () => {
  it('maps grok to the grok binary and protocol', () => {
    expect(adapterBinary('grok')).toBe('grok');
    expect(adapterProtocol('grok')).toBe('grok');
  });

  it('passes subscription model ids but rejects bare Claude tier aliases', () => {
    expect(shouldPassModel('grok', 'grok-4.6')).toBe(true);
    expect(shouldPassModel('grok', 'grok-4.5')).toBe(true);
    expect(shouldPassModel('grok', 'claude-opus-5-5')).toBe(true);
    expect(shouldPassModel('grok', 'claude-3-5-sonnet')).toBe(true);
    expect(shouldPassModel('grok', 'gpt-6.2-sol')).toBe(true);
    expect(shouldPassModel('grok', 'gemini-4-neon')).toBe(true);
    expect(shouldPassModel('grok', 'opus')).toBe(false);
    expect(shouldPassModel('grok', 'sonnet')).toBe(false);
    expect(shouldPassModel('grok', 'haiku')).toBe(false);
  });

  it('maps minimax to mcode and only forwards provider/model ids', () => {
    expect(adapterBinary('minimax')).toBe('mcode');
    expect(adapterBinary('mcode')).toBe('mcode');
    expect(adapterProtocol('minimax')).toBe('minimax');
    expect(adapterProtocol('mcode')).toBe('minimax');
    expect(shouldPassModel('minimax', 'minimax/MiniMax-M3')).toBe(true);
    expect(shouldPassModel('mcode', 'minimax_oauth/MiniMax-M2.7#high')).toBe(true);
    expect(shouldPassModel('minimax', 'MiniMax-M3')).toBe(false);
    expect(shouldPassModel('minimax', 'sonnet')).toBe(false);
    expect(shouldPassModel('minimax', 'claude-opus-4-8')).toBe(false);
    expect(shouldPassModel('minimax', '   ')).toBe(false);
  });
});

describe('grok executable selection', () => {
  it('uses the unified agent-host binary and falls back to legacy grok', () => {
    const binDir = join(dir, 'bin');
    const extension = process.platform === 'win32' ? '.exe' : '';
    const unified = join(binDir, `agent-host${extension}`);
    const legacy = join(binDir, `grok${extension}`);
    mkdirSync(binDir, { recursive: true });
    writeFileSync(unified, 'unified', 'utf8');
    writeFileSync(legacy, 'legacy', 'utf8');
    const previous = process.env.GROK_HOME;
    process.env.GROK_HOME = dir;
    try {
      expect(resolveCommand('grok')).toBe(unified);
      rmSync(unified);
      expect(resolveCommand('grok')).toBe(legacy);
    } finally {
      if (previous == null) delete process.env.GROK_HOME;
      else process.env.GROK_HOME = previous;
    }
  });
});

describe('codex executable selection', () => {
  it('honors the official Codex runtime before PATH', () => {
    const binary = join(dir, 'official-codex.exe');
    writeFileSync(binary, 'codex', 'utf8');
    const previous = process.env.CODEX_CLI_PATH;
    process.env.CODEX_CLI_PATH = binary;
    try {
      expect(resolveCommand('codex')).toBe(binary);
    } finally {
      if (previous == null) delete process.env.CODEX_CLI_PATH;
      else process.env.CODEX_CLI_PATH = previous;
    }
  });
});

describe('repairClaudeBunInstall', () => {
  it('restores the newest renamed Bun Claude binary when the package bin is missing', () => {
    const binDir = join(
      dir,
      '.bun',
      'install',
      'global',
      'node_modules',
      '@anthropic-ai',
      'claude-code',
      'bin',
    );
    const older = join(binDir, 'claude.exe.old.1000');
    const newer = join(binDir, 'claude.exe.old.2000');
    mkdirSync(binDir, { recursive: true });
    writeFileSync(older, 'old', 'utf8');
    writeFileSync(newer, 'new', 'utf8');
    const oldDate = new Date('2026-01-01T00:00:00Z');
    const newDate = new Date('2026-01-02T00:00:00Z');
    utimesSync(older, oldDate, oldDate);
    utimesSync(newer, newDate, newDate);

    expect(repairClaudeBunInstall(dir)).toBe(true);

    const restored = join(binDir, 'claude.exe');
    expect(existsSync(restored)).toBe(true);
    expect(readFileSync(restored, 'utf8')).toBe('new');
  });

  it('does nothing when the Bun package binary already exists', () => {
    const binDir = join(
      dir,
      '.bun',
      'install',
      'global',
      'node_modules',
      '@anthropic-ai',
      'claude-code',
      'bin',
    );
    const target = join(binDir, 'claude.exe');
    const old = join(binDir, 'claude.exe.old.2000');
    mkdirSync(binDir, { recursive: true });
    writeFileSync(target, 'healthy', 'utf8');
    writeFileSync(old, 'old', 'utf8');

    expect(repairClaudeBunInstall(dir)).toBe(false);
    expect(readFileSync(target, 'utf8')).toBe('healthy');
  });
});
