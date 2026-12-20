import { describe, expect, it } from 'vitest';
import {
  agyModelFamily,
  agyModelWithEffort,
  agyVariantLevels,
  collapseAgyModelGroups,
  prettifyAgyModelLabel,
  splitAgyModelId,
  strongestClaudeBaseModel,
} from './agyModelCatalog';

const CATALOG = [
  'gemini-4-neon-low',
  'gemini-4-neon-medium',
  'gemini-4-neon-high',
  'gemini-4-neon-xhigh',
  'gemini-pro-orchestrator',
  'claude-opus-5-5-low',
  'claude-opus-5-5-medium',
  'claude-opus-5-5-high',
  'claude-sonnet-5-5-low',
  'claude-sonnet-5-5-medium',
  'claude-sonnet-5-5-high',
];

describe('splitAgyModelId', () => {
  it('splits the trailing effort suffix from the base model', () => {
    expect(splitAgyModelId('claude-opus-5-5-medium')).toEqual({
      base: 'claude-opus-5-5',
      effort: 'medium',
    });
    expect(splitAgyModelId('gemini-4-neon-xhigh')).toEqual({
      base: 'gemini-4-neon',
      effort: 'xhigh',
    });
  });

  it('keeps ids without a known suffix untouched', () => {
    expect(splitAgyModelId('gemini-pro-orchestrator')).toEqual({
      base: 'gemini-pro-orchestrator',
      effort: null,
    });
    // `high` 出现在中间不算后缀。
    expect(splitAgyModelId('high-end-model')).toEqual({
      base: 'high-end-model',
      effort: null,
    });
  });
});

describe('agyModelFamily', () => {
  it('classifies known families and falls back to other', () => {
    expect(agyModelFamily('claude-opus-5-5-low')).toBe('claude');
    expect(agyModelFamily('gemini-4-neon-high')).toBe('gemini');
    expect(agyModelFamily('gpt-6')).toBe('gpt');
    expect(agyModelFamily('gpt-6.2-sol')).toBe('gpt');
    expect(agyModelFamily('codex')).toBe('gpt');
    expect(agyModelFamily('o4-mini')).toBe('gpt');
    expect(agyModelFamily('grok-4.7')).toBe('grok');
    expect(agyModelFamily('grok-4.7-build-fast')).toBe('grok');
    expect(agyModelFamily('composer-2.5')).toBe('grok');
    expect(agyModelFamily('gemini-pro-orchestrator')).toBe('gemini');
    expect(agyModelFamily('something-else')).toBe('other');
  });
});

describe('agyVariantLevels', () => {
  it('collects catalog variants in canonical order, base or suffixed input alike', () => {
    expect(agyVariantLevels('claude-opus-5-5', CATALOG)).toEqual([
      'low',
      'medium',
      'high',
    ]);
    expect(agyVariantLevels('claude-opus-5-5-high', CATALOG)).toEqual([
      'low',
      'medium',
      'high',
    ]);
    expect(agyVariantLevels('gemini-4-neon', CATALOG)).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
    ]);
  });

  it('returns empty for models without variants instead of inventing levels', () => {
    expect(agyVariantLevels('gemini-pro-orchestrator', CATALOG)).toEqual([]);
    expect(agyVariantLevels(undefined, CATALOG)).toEqual([]);
  });
});

describe('agyModelWithEffort', () => {
  it('maps base + level to the exact catalog id', () => {
    expect(agyModelWithEffort('claude-opus-5-5', 'high', CATALOG)).toBe(
      'claude-opus-5-5-high',
    );
    expect(agyModelWithEffort('claude-opus-5-5', 'xhigh', CATALOG)).toBeNull();
    expect(agyModelWithEffort('gemini-pro-orchestrator', 'high', CATALOG)).toBeNull();
  });
});

describe('collapseAgyModelGroups', () => {
  it('collapses effort variants and sorts families Claude/GPT/Gemini/other', () => {
    const groups = collapseAgyModelGroups([
      ...CATALOG,
      'gpt-6',
      'gpt-6-low',
    ]);
    expect(groups.map((group) => group.id)).toEqual([
      'claude-opus-5-5',
      'claude-sonnet-5-5',
      'gpt-6',
      'gemini-4-neon',
      'gemini-pro-orchestrator',
    ]);
    const opus = groups[0];
    expect(opus.family).toBe('claude');
    expect(opus.label).toBe('Claude Opus 5 5');
    expect(opus.efforts).toEqual(['low', 'medium', 'high']);
    expect(opus.variants.high).toBe('claude-opus-5-5-high');
    const gpt = groups[2];
    expect(gpt.family).toBe('gpt');
    expect(gpt.efforts).toEqual(['low']);
  });

  it('groups grok subscription catalogs with Grok first, then Claude and GPT', () => {
    const groups = collapseAgyModelGroups([
      'grok-4.7',
      'grok-4.7-build-fast',
      'claude-opus-5-5',
      'gpt-6.2-sol',
      'composer-2.5',
    ]);
    expect(groups.map((group) => [group.family, group.id])).toEqual([
      ['grok', 'composer-2.5'],
      ['grok', 'grok-4.7'],
      ['grok', 'grok-4.7-build-fast'],
      ['claude', 'claude-opus-5-5'],
      ['gpt', 'gpt-6.2-sol'],
    ]);
  });
});

describe('strongestClaudeBaseModel', () => {
  it('prefers the opus base and tolerates catalogs without Claude', () => {
    expect(strongestClaudeBaseModel(CATALOG)).toBe('claude-opus-5-5');
    expect(strongestClaudeBaseModel(['gemini-4-neon-low'])).toBeNull();
  });
});

describe('prettifyAgyModelLabel', () => {
  it('capitalizes dash-separated parts', () => {
    expect(prettifyAgyModelLabel('gemini-4-neon')).toBe('Gemini 4 Neon');
  });
});
