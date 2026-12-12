import { describe, expect, it } from 'vitest';
import {
  fastModeEnv,
  fastModeHttpBody,
  fastModeIsOn,
  fastModeWire,
  toggleFastModeModel,
} from '@/lib/fastMode';

describe('fast mode capability', () => {
  it('shows a switch only for models with a documented fast tier on a channel that can send it', () => {
    expect(fastModeWire({ adapter: 'codex', transport: 'cli', model: 'gpt-6.2-sol' })).toBe('codex-config');
    expect(fastModeWire({ adapter: 'codex', transport: 'cli', model: 'gpt-5.5' })).toBe('codex-config');
    expect(fastModeWire({ adapter: 'codex', transport: 'cli', model: 'Hy4' })).toBeNull();
    expect(fastModeWire({ adapter: 'codex', transport: 'cli', model: 'MiniMax-M3' })).toBeNull();
    expect(fastModeWire({ adapter: 'codex', transport: 'cli', model: 'claude-haiku-4-5' })).toBeNull();
    expect(fastModeWire({ adapter: 'claude-code', transport: 'cli', model: 'claude-opus-5.5' })).toBe('claude-settings');
    expect(fastModeWire({ adapter: 'claude-code', transport: 'cli', model: 'claude-opus-5' })).toBe('claude-settings');
    expect(fastModeWire({ adapter: 'claude-code', transport: 'cli', model: 'claude-haiku-4.5' })).toBeNull();
    expect(fastModeWire({ adapter: 'claude-code', transport: 'anthropic', model: 'claude-fable-5-2' })).toBe('anthropic-speed');
    expect(fastModeWire({ adapter: 'codex', transport: 'openai-compatible', model: 'gpt-6-astra' })).toBe('openai-service-tier');
    expect(fastModeWire({ adapter: 'gemini', transport: 'cli', model: 'gemini-4-neon' })).toBeNull();
  });

  it('emits the CLI flag only when that model was switched on', () => {
    const off = fastModeEnv({
      adapter: 'codex',
      transport: 'cli',
      model: 'gpt-6.2-sol',
      fastModeModels: ['gpt-6-astra'],
    });
    expect(off).toEqual({});
    const on = fastModeEnv({
      adapter: 'codex',
      transport: 'cli',
      model: 'gpt-6.2-sol',
      fastModeModels: toggleFastModeModel(undefined, 'gpt-6.2-sol', true),
    });
    expect(on).toEqual({ UGS_FAST_MODE: '1' });
    expect(fastModeIsOn(['gpt-6.2-sol'], 'openai/gpt-6.2-sol')).toBe(true);
  });

  it('writes the provider body field for direct HTTP', () => {
    expect(fastModeHttpBody({
      adapter: 'codex',
      transport: 'openai-compatible',
      model: 'gpt-5.6-sol',
      fastModeModels: ['gpt-5.6-sol'],
    })).toEqual({ service_tier: 'fast' });
    expect(fastModeHttpBody({
      adapter: 'claude-code',
      transport: 'anthropic',
      model: 'claude-mythos-5.2',
      fastModeModels: ['claude-mythos-5.2'],
    })).toEqual({ speed: 'fast' });
    expect(fastModeHttpBody({
      adapter: 'codex',
      transport: 'openai-compatible',
      model: 'Hy3',
      fastModeModels: ['Hy3'],
    })).toBeNull();
  });
});
