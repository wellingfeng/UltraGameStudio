import { describe, expect, it } from 'vitest';
import {
  SPAWN_CLOSE,
  SPAWN_FORCED_INSTRUCTION,
  SPAWN_INSTRUCTION,
  SPAWN_OPEN,
  hasSpawnBlock,
  normalizeSpawnAdapter,
  parseSpawns,
  parseSpawnsDetailed,
  stripSpawns,
  userExplicitlyRequestedSpawn,
} from './spawnProtocol';

const block = (payload: string) => `${SPAWN_OPEN}\n${payload}\n${SPAWN_CLOSE}`;

describe('spawn protocol', () => {
  it('parses one spawn request and keeps title', () => {
    expect(parseSpawns(`正文\n${block('{"title":"整理文档","prompt":"把 A 转成 B"}')}`)).toEqual([
      { title: '整理文档', prompt: '把 A 转成 B' },
    ]);
  });

  it('parses a tasks array and drops empty prompts', () => {
    expect(
      parseSpawns(
        block(
          '{"tasks":[{"title":"A","prompt":"做 A"},{"title":"空","prompt":"   "},{"prompt":"做 B"}]}',
        ),
      ),
    ).toEqual([
      { title: 'A', prompt: '做 A' },
      { prompt: '做 B' },
    ]);
  });

  it('parses multiple blocks in one reply', () => {
    expect(parseSpawns(`${block('{"prompt":"A"}')}\n中间说明\n${block('{"prompt":"B"}')}`)).toEqual([
      { prompt: 'A' },
      { prompt: 'B' },
    ]);
  });

  it('tolerates fumbled sentinels and fenced JSON', () => {
    const fumbled = '<< UGS_SPAWN >>>\n```json\n{"prompt":"fenced"}\n```\n<<UGS_SPAWN_END>>';
    expect(parseSpawns(fumbled)).toEqual([{ prompt: 'fenced' }]);
  });

  it('counts an unparseable closed block as invalid', () => {
    expect(parseSpawnsDetailed(block('{"title":"oops"}'))).toEqual({
      requests: [],
      invalid: 1,
    });
  });

  it('strips closed blocks and never leaks the JSON', () => {
    const text = `先做这个。\n${block('{"prompt":"A"}')}\n然后汇总。`;
    expect(stripSpawns(text)).toBe('先做这个。\n\n然后汇总。');
  });

  it('strips an unclosed trailing block', () => {
    const text = `说明\n${SPAWN_OPEN}\n{"prompt":"半截`;
    expect(stripSpawns(text)).toBe('说明');
  });

  it('reports whether a closed spawn block exists', () => {
    expect(hasSpawnBlock('普通回复')).toBe(false);
    expect(hasSpawnBlock(block('{"prompt":"A"}'))).toBe(true);
    expect(hasSpawnBlock(`${SPAWN_OPEN}{"prompt":"A"}`)).toBe(false);
  });

  it('instruction documents the sentinels and the no-self-execute rule', () => {
    expect(SPAWN_INSTRUCTION).toContain(SPAWN_OPEN);
    expect(SPAWN_INSTRUCTION).toContain(SPAWN_CLOSE);
    expect(SPAWN_INSTRUCTION).toContain('不要在本回合里再自己执行');
    expect(SPAWN_FORCED_INSTRUCTION).toContain('覆盖后台任务硬规则');
  });

  it('detects explicit child-session requests without over-triggering', () => {
    expect(userExplicitlyRequestedSpawn('你开一个子会话，把排版跑完')).toBe(true);
    expect(userExplicitlyRequestedSpawn('帮我开个子代理去下载')).toBe(true);
    expect(userExplicitlyRequestedSpawn('让子会话执行转换')).toBe(true);
    expect(userExplicitlyRequestedSpawn('并行跑这三个任务')).toBe(true);
    expect(userExplicitlyRequestedSpawn('启动3个子会话，分别用claude code、codex、gemini检查')).toBe(true);
    expect(userExplicitlyRequestedSpawn('介绍一下子会话这个功能')).toBe(false);
    expect(userExplicitlyRequestedSpawn('普通问题')).toBe(false);
  });

  it('parses per-child runtime and model fields', () => {
    expect(
      parseSpawns(
        block(
          '{"tasks":[{"title":"Claude","prompt":"审 A","agent":"claude code"},{"title":"Codex","prompt":"审 B","adapter":"Codex","model":"gpt-5.1-codex"},{"title":"Gemini","prompt":"审 C","runtime":"Gemini","thinking":"high"}]}',
        ),
      ),
    ).toEqual([
      { title: 'Claude', prompt: '审 A', agent: 'claude code' },
      { title: 'Codex', prompt: '审 B', agent: 'Codex', model: 'gpt-5.1-codex' },
      { title: 'Gemini', prompt: '审 C', agent: 'Gemini', thinking: 'high' },
    ]);
  });

  it('normalizes runtime aliases and rejects unknown runtimes', () => {
    expect(normalizeSpawnAdapter(undefined)).toBeUndefined();
    expect(normalizeSpawnAdapter('')).toBeUndefined();
    expect(normalizeSpawnAdapter('claude code')).toBe('claude-code');
    expect(normalizeSpawnAdapter('Claude')).toBe('claude-code');
    expect(normalizeSpawnAdapter('cc')).toBe('claude-code');
    expect(normalizeSpawnAdapter('GPT')).toBe('codex');
    expect(normalizeSpawnAdapter('agy')).toBe('gemini');
    expect(normalizeSpawnAdapter('dsh')).toBe('deepseek-harness');
    expect(normalizeSpawnAdapter('glm')).toBe('zcode');
    expect(normalizeSpawnAdapter('mcode')).toBe('minimax');
    expect(normalizeSpawnAdapter('MiniMax Code')).toBe('minimax');
    expect(normalizeSpawnAdapter('unknown-cli')).toBeNull();
  });

  it('documents per-child agent/model and the automatic digest', () => {
    expect(SPAWN_INSTRUCTION).toContain('agent');
    expect(SPAWN_INSTRUCTION).toContain('model');
    expect(SPAWN_INSTRUCTION).toContain('自动');
    expect(SPAWN_FORCED_INSTRUCTION).toContain('每个 CLI 一个子会话');
  });
});
