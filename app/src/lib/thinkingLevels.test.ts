import { describe, expect, it, afterEach } from 'vitest';
import {
  isOfficialDeepSeekBaseUrl,
  isSupportedThinkingLevel,
  resolveThinkingChannel,
  resolveThinkingPlan,
  thinkingDefault,
  thinkingLevelOptions,
  thinkingPlanEnv,
} from './thinkingLevels';
import {
  addCachedModels,
  GEMINI_GOOGLE_ACCOUNT_MODEL_CACHE_KEY,
} from './modelLists';

const ids = (source: Parameters<typeof thinkingLevelOptions>[0]) =>
  thinkingLevelOptions(source).map((o) => o.id);

describe('thinking level capability resolver', () => {
  it('exposes the five levels the installed claude CLI accepts', () => {
    expect(ids({ adapter: 'claude-code' })).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ]);
    // CLI 的档位枚举由 CLI 决定，不因「模型 id 是裸 tier 别名」而收缩。
    expect(ids({ adapter: 'claude-code', model: 'sonnet' })).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ]);
  });

  it('exposes measured model_reasoning_effort values for codex by model', () => {
    // 未指定模型：四档交集（所有受测 GPT 模型均接受 low/medium/high/xhigh）。
    expect(ids({ adapter: 'codex' })).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
    ]);
    expect(ids({ adapter: 'codex', model: 'gpt-6-astra' })).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ]);
    expect(ids({ adapter: 'codex', model: 'gpt-5.6-sol' })).toEqual([
      'none',
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ]);
    expect(ids({ adapter: 'codex', model: 'gpt-5.5' })).toEqual([
      'none',
      'low',
      'medium',
      'high',
      'xhigh',
    ]);
  });

  it('exposes the five DeepSeek native levels on the official endpoint', () => {
    expect(
      ids({ adapter: 'deepseek-harness', baseUrl: 'https://api.deepseek.com' }),
    ).toEqual(['off', 'low', 'medium', 'high', 'max']);
    // 空 baseURL = 用 CLI 自身默认端点（官方）。
    expect(ids({ adapter: 'deepseek-harness' })).toEqual([
      'off',
      'low',
      'medium',
      'high',
      'max',
    ]);
  });

  it('still offers levels on a third-party gateway, keyed by the model family', () => {
    const gateway = 'https://ai-gateway.example.com/v1';
    // 未给模型：通用 OpenAI 三档（只有用户主动选档才会过线）。
    expect(ids({ adapter: 'deepseek-harness', baseUrl: gateway })).toEqual([
      'low',
      'medium',
      'high',
    ]);
    // DeepSeek 族：off/low/medium/high/max。
    expect(
      ids({ adapter: 'deepseek-harness', baseUrl: gateway, model: 'deepseek-v4-pro' }),
    ).toEqual(['off', 'low', 'medium', 'high', 'max']);
    // Anthropic 族：low/medium/high。
    expect(
      ids({ adapter: 'deepseek-harness', baseUrl: gateway, model: 'claude-opus-4.8' }),
    ).toEqual(['low', 'medium', 'high']);
    // OpenAI 推理族：minimal/low/medium/high。
    expect(
      ids({ adapter: 'deepseek-harness', baseUrl: gateway, model: 'gpt-5.5' }),
    ).toEqual(['minimal', 'low', 'medium', 'high']);
    // 带 provider 前缀 / 版本标签同样识别。
    expect(
      ids({
        adapter: 'deepseek-harness',
        baseUrl: gateway,
        model: 'deepseek/deepseek-reasoner:free',
      }),
    ).toEqual(['off', 'low', 'medium', 'high', 'max']);
  });

  it('hides the selector only for models that provably do not reason', () => {
    for (const model of ['gpt-4o', 'text-embedding-3-large', 'claude-haiku-4.5', 'whisper-1']) {
      expect(ids({ adapter: 'deepseek-harness', baseUrl: 'https://gw.example.com', model })).toEqual(
        [],
      );
    }
  });

  it('offers levels on HTTP-direct transports instead of hiding them', () => {
    // 直连 Anthropic：思考走原生 thinking 字段。
    expect(
      ids({ adapter: 'claude-code', transport: 'anthropic', model: 'claude-sonnet-4-6' }),
    ).toEqual(['low', 'medium', 'high']);
    // 直连 OpenAI 兼容：思考走 reasoning_effort。
    expect(
      ids({
        adapter: 'deepseek-harness',
        baseUrl: 'https://api.deepseek.com',
        transport: 'openai-compatible',
        model: 'deepseek-v4-pro',
      }),
    ).toEqual(['off', 'low', 'medium', 'high', 'max']);
  });

  it('lets an explicit channel declaration override the family table', () => {
    expect(
      ids({
        adapter: 'deepseek-harness',
        baseUrl: 'https://gw.example.com',
        model: 'mystery-model',
        declaredLevels: ['off', 'ultra'],
        declaredWire: { off: null, ultra: 'ultra' },
      }),
    ).toEqual(['off', 'ultra']);
  });

  it('validates a stored level against the current channel', () => {
    expect(isSupportedThinkingLevel({ adapter: 'codex' }, 'minimal')).toBe(false);
    expect(isSupportedThinkingLevel({ adapter: 'codex' }, 'xhigh')).toBe(true);
    expect(isSupportedThinkingLevel({ adapter: 'codex' }, 'off')).toBe(false);
    expect(
      isSupportedThinkingLevel(
        { adapter: 'deepseek-harness', baseUrl: 'https://api.deepseek.com' },
        'xhigh',
      ),
    ).toBe(false);
    expect(isSupportedThinkingLevel({ adapter: 'codex' }, undefined)).toBe(false);
  });

  it('recognises only official DeepSeek hosts', () => {
    expect(isOfficialDeepSeekBaseUrl('https://api.deepseek.com/v1')).toBe(true);
    expect(isOfficialDeepSeekBaseUrl('https://deepseek.com')).toBe(true);
    expect(isOfficialDeepSeekBaseUrl('')).toBe(true);
    expect(isOfficialDeepSeekBaseUrl('https://ai-gateway.example.com')).toBe(false);
    expect(isOfficialDeepSeekBaseUrl('https://notdeepseek.com')).toBe(false);
  });
});

describe('thinking channel routing', () => {
  it('routes by transport first, adapter second', () => {
    expect(resolveThinkingChannel({ adapter: 'claude-code' })).toBe('cli-claude-effort');
    expect(resolveThinkingChannel({ adapter: 'codex' })).toBe('cli-codex-effort');
    expect(resolveThinkingChannel({ adapter: 'claude-code', transport: 'anthropic' })).toBe(
      'http-anthropic',
    );
    expect(
      resolveThinkingChannel({ adapter: 'deepseek-harness', transport: 'openai-compatible' }),
    ).toBe('http-openai');
    expect(
      resolveThinkingChannel({ adapter: 'deepseek-harness', baseUrl: 'https://api.deepseek.com' }),
    ).toBe('dsh-deepseek-native');
    expect(
      resolveThinkingChannel({ adapter: 'deepseek-harness', baseUrl: 'https://gw.example.com' }),
    ).toBe('dsh-pi-ai');
    expect(resolveThinkingChannel({ adapter: 'kimi' })).toBe('cli-kimi-effort');
    expect(resolveThinkingChannel({ adapter: 'grok' })).toBe('cli-grok-effort');
    expect(resolveThinkingChannel({ adapter: 'zcode' })).toBe('cli-zcode-effort');
    expect(resolveThinkingChannel({ adapter: 'minimax' })).toBe('cli-minimax-effort');
    // CLI 渠道若显式切到 HTTP 直连，仍按直连协议解析。
    expect(resolveThinkingChannel({ adapter: 'kimi', transport: 'openai-compatible' })).toBe(
      'http-openai',
    );
  });
});

describe('thinking plan', () => {
  it('builds a pi-ai plan with efforts and wire format', () => {
    const plan = resolveThinkingPlan(
      { adapter: 'deepseek-harness', baseUrl: 'https://gw.example.com', model: 'deepseek-v4-pro' },
      'high',
    );
    expect(plan?.channel).toBe('dsh-pi-ai');
    expect(plan?.wire).toBe('high');
    expect(plan?.thinkingFormat).toBe('deepseek');
    expect(plan?.efforts).toEqual({
      off: null,
      low: 'low',
      medium: 'medium',
      high: 'high',
      max: 'max',
    });
    expect(plan?.openaiBody).toEqual({ reasoning_effort: 'high' });
  });

  it('maps "thinking off" to the family-specific off body', () => {
    const plan = resolveThinkingPlan(
      { adapter: 'deepseek-harness', baseUrl: 'https://gw.example.com', model: 'deepseek-v4-pro' },
      'off',
    );
    expect(plan?.wire).toBeNull();
    expect(plan?.openaiBody).toEqual({ thinking: { type: 'disabled' } });
    expect(plan?.anthropicThinking).toEqual({ type: 'disabled' });
  });

  it('maps anthropic budgets and OpenAI reasoning_effort spellings', () => {
    const anthropic = resolveThinkingPlan(
      { adapter: 'claude-code', transport: 'anthropic', model: 'claude-sonnet-4-6' },
      'high',
    );
    expect(anthropic?.anthropicThinking).toEqual({ type: 'enabled', budget_tokens: 16384 });
    expect(anthropic?.openaiBody).toEqual({ reasoning_effort: 'high' });

    const openai = resolveThinkingPlan(
      { adapter: 'deepseek-harness', transport: 'openai-compatible', model: 'gpt-5.5' },
      'minimal',
    );
    expect(openai?.openaiBody).toEqual({ reasoning_effort: 'minimal' });
  });

  it('refuses a level the current channel does not offer', () => {
    expect(
      resolveThinkingPlan({ adapter: 'deepseek-harness', baseUrl: 'https://api.deepseek.com' }, 'xhigh'),
    ).toBeNull();
    expect(resolveThinkingPlan({ adapter: 'kimi' }, 'medium')).toBeNull();
    expect(resolveThinkingPlan({ adapter: 'kimi', model: 'k3.1-pro' }, 'off')).toBeNull();
    expect(resolveThinkingPlan({ adapter: 'kimi', model: 'k3.1-pro' }, 'high')?.wire).toBe('high');
    expect(resolveThinkingPlan({ adapter: 'codex' }, undefined)).toBeNull();
  });

  it('serialises into the env pair Rust consumes', () => {
    const plan = resolveThinkingPlan({ adapter: 'codex' }, 'xhigh');
    expect(thinkingPlanEnv(plan)).toEqual({
      UGS_THINKING_LEVEL: 'xhigh',
      UGS_THINKING_PLAN: JSON.stringify(plan),
    });
    expect(thinkingPlanEnv(null)).toEqual({});
  });
});

describe('default thinking level', () => {
  it('resolves the claude CLI per-model default_effort', () => {
    // 依据：本机 claude 模型目录的 default_effort 字段（具名条目）。
    expect(thinkingDefault({ adapter: 'claude-code', model: 'claude-sonnet-5' })).toEqual({
      level: 'high',
      hintKey: 'dock.thinkingDefaultModel',
    });
    expect(thinkingDefault({ adapter: 'claude-code', model: 'claude-opus-4-7' }).level).toBe(
      'xhigh',
    );
    // 点号拼写的模型 id 与目录的横线写法等价。
    expect(thinkingDefault({ adapter: 'claude-code', model: 'claude-opus-4.7' }).level).toBe(
      'xhigh',
    );
    expect(thinkingDefault({ adapter: 'claude-code', model: 'claude-opus-5-5' }).level).toBe(
      'medium',
    );
    // 带 provider 前缀同样命中。
    expect(
      thinkingDefault({ adapter: 'claude-code', model: 'anthropic/claude-opus-4-8' }).level,
    ).toBe('high');
  });

  it('does not invent a default for bare tier aliases or unknown models', () => {
    // 裸别名映射到哪个版本由 CLI 决定 —— 宁可说「由 CLI 决定」也不猜。
    expect(thinkingDefault({ adapter: 'claude-code', model: 'sonnet' })).toEqual({
      level: null,
      hintKey: 'dock.thinkingDefaultCli',
    });
    expect(thinkingDefault({ adapter: 'claude-code', model: 'mystery-model' }).level).toBeNull();
  });

  it('names the real owner of the default on every other channel', () => {
    expect(thinkingDefault({ adapter: 'codex' })).toEqual({
      level: null,
      hintKey: 'dock.thinkingDefaultCodex',
    });
    expect(
      thinkingDefault({ adapter: 'deepseek-harness', baseUrl: 'https://api.deepseek.com' }).hintKey,
    ).toBe('dock.thinkingDefaultDeepseek');
    // 第三方网关：pi-ai 未声明档位时模型默认不推理。
    expect(
      thinkingDefault({ adapter: 'deepseek-harness', baseUrl: 'https://gw.example.com' }).hintKey,
    ).toBe('dock.thinkingDefaultGateway');
    expect(
      thinkingDefault({ adapter: 'claude-code', transport: 'anthropic' }).hintKey,
    ).toBe('dock.thinkingDefaultEndpoint');
  });
});

describe('cli-agy-effort (Antigravity CLI：Google 账号与非 Google 账号)', () => {
  const seedCatalog = () =>
    addCachedModels(GEMINI_GOOGLE_ACCOUNT_MODEL_CACHE_KEY, [
      'claude-opus-5-5-low',
      'claude-opus-5-5-medium',
      'claude-opus-5-5-high',
      'gemini-4-neon-low',
      'gemini-4-neon-medium',
      'gemini-4-neon-high',
      'gemini-4-neon-xhigh',
      'gemini-pro-orchestrator',
    ]);

  afterEach(() => {
    window.localStorage.clear();
  });

  it('routes every Gemini CLI channel to agy and keeps HTTP direct unchanged', () => {
    expect(
      resolveThinkingChannel({ adapter: 'gemini', googleAccount: true }),
    ).toBe('cli-agy-effort');
    // Gemini CLI 已废弃：API key / 中转网关的 gemini CLI 渠道也统一走 agy。
    expect(resolveThinkingChannel({ adapter: 'gemini' })).toBe('cli-agy-effort');
    expect(
      resolveThinkingChannel({ adapter: 'gemini', googleAccount: false, transport: 'cli' }),
    ).toBe('cli-agy-effort');
    // 非 CLI 的直连协议仍走各自的 HTTP 通道。
    expect(
      resolveThinkingChannel({ adapter: 'gemini', transport: 'openai-compatible' }),
    ).toBe('http-openai');
    expect(
      resolveThinkingChannel({ adapter: 'gemini', transport: 'anthropic' }),
    ).toBe('http-anthropic');
  });

  it('derives levels from the catalog variants of the base model', () => {
    seedCatalog();
    expect(
      ids({ adapter: 'gemini', googleAccount: true, model: 'claude-opus-5-5' }),
    ).toEqual(['low', 'medium', 'high']);
    // 带后缀的旧 id 同样命中同一组变体。
    expect(
      ids({ adapter: 'gemini', googleAccount: true, model: 'claude-opus-5-5-low' }),
    ).toEqual(['low', 'medium', 'high']);
    expect(
      ids({ adapter: 'gemini', googleAccount: true, model: 'gemini-4-neon' }),
    ).toEqual(['low', 'medium', 'high', 'xhigh']);
    // 无变体的模型与目录未缓存时不虚构档位。
    expect(
      ids({ adapter: 'gemini', googleAccount: true, model: 'gemini-pro-orchestrator' }),
    ).toEqual([]);
    window.localStorage.clear();
    expect(
      ids({ adapter: 'gemini', googleAccount: true, model: 'claude-opus-5-5' }),
    ).toEqual([]);
  });

  it('resolves a plan whose wire spelling stays the raw level id', () => {
    seedCatalog();
    const plan = resolveThinkingPlan(
      { adapter: 'gemini', googleAccount: true, model: 'claude-opus-5-5' },
      'high',
    );
    expect(plan?.channel).toBe('cli-agy-effort');
    expect(plan?.wire).toBe('high');
    expect(thinkingPlanEnv(plan).UGS_THINKING_LEVEL).toBe('high');
    // 目录里不存在的档位不下发。
    expect(
      resolveThinkingPlan(
        { adapter: 'gemini', googleAccount: true, model: 'claude-opus-5-5' },
        'xhigh',
      ),
    ).toBeNull();
  });

  it('names the agy default honestly', () => {
    expect(
      thinkingDefault({ adapter: 'gemini', googleAccount: true }),
    ).toEqual({ level: null, hintKey: 'dock.thinkingDefaultAgy' });
  });

  it('offers measured levels for non-Google agy Gemini models', () => {
    const source = (model?: string) => ({
      adapter: 'gemini',
      googleAccount: false,
      transport: 'cli',
      baseUrl: 'https://ai-gateway.kurogames.com',
      model,
    });
    expect(ids(source('gemini-4-neon'))).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
    ]);
    // Kuro 拒绝 max，即使 agy 本地放行 helium 的 max 也不展示。
    expect(ids(source('gemini-helium'))).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
    ]);
    expect(ids(source('gemini-3.8-flash'))).toEqual(['low', 'medium', 'high']);
    expect(ids(source('gemini-3.7-flash'))).toEqual(['low', 'medium', 'high']);
    // 非推理生图模型不展示；未指定模型给通用三档。
    expect(ids(source('gemini-3.1-flash-image'))).toEqual([]);
    expect(ids(source(undefined))).toEqual(['low', 'medium', 'high']);

    const neonPlan = resolveThinkingPlan(source('gemini-4-neon'), 'xhigh');
    expect(neonPlan).toMatchObject({
      channel: 'cli-agy-effort',
      level: 'xhigh',
      wire: 'xhigh',
    });
    expect(thinkingPlanEnv(neonPlan).UGS_THINKING_LEVEL).toBe('xhigh');
    // 超出该模型实测集合的档位不下发。
    expect(resolveThinkingPlan(source('gemini-4-neon'), 'max')).toBeNull();
    expect(resolveThinkingPlan(source('gemini-3.8-flash'), 'xhigh')).toBeNull();

    // 设置里的手写档位覆盖仍然优先生效。
    expect(
      ids({ ...source('gemini-4-neon'), declaredLevels: ['low', 'high', 'max'] }),
    ).toEqual(['low', 'high', 'max']);
  });
});

describe('CLI thinking levels per model (measured)', () => {
  it('claude-code narrows glm-5.3 to low/high/max and hides non-reasoning models', () => {
    expect(ids({ adapter: 'claude-code', model: 'claude-opus-5' })).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ]);
    expect(ids({ adapter: 'claude-code', model: 'glm-5.3' })).toEqual(['low', 'high', 'max']);
    expect(ids({ adapter: 'claude-code', model: 'glm-5.3-flash' })).toEqual([
      'low',
      'high',
      'max',
    ]);
    expect(ids({ adapter: 'claude-code', model: 'claude-haiku-4-5' })).toEqual([]);
  });

  it('kimi offers off/low/high/max for k3 family and low/high/max for k3.1-pro', () => {
    expect(ids({ adapter: 'kimi', model: 'k3.1-pro' })).toEqual(['low', 'high', 'max']);
    expect(ids({ adapter: 'kimi', model: 'k3.1-pro-highspeed' })).toEqual([
      'low',
      'high',
      'max',
    ]);
    expect(ids({ adapter: 'kimi', model: 'k3.2-flash' })).toEqual(['low', 'high', 'max']);
    expect(ids({ adapter: 'kimi', model: 'k3' })).toEqual(['off', 'low', 'high', 'max']);
    expect(ids({ adapter: 'kimi', model: 'kimi-k3' })).toEqual(['off', 'low', 'high', 'max']);
    const offPlan = resolveThinkingPlan({ adapter: 'kimi', model: 'kimi-k3' }, 'off');
    expect(offPlan?.channel).toBe('cli-kimi-effort');
    expect(offPlan?.wire).toBe('off');
    expect(thinkingPlanEnv(offPlan).UGS_THINKING_LEVEL).toBe('off');
    // 显式覆盖优先于模型表。
    expect(
      ids({ adapter: 'kimi', model: 'MiniMax-M3', declaredLevels: ['low', 'high'] }),
    ).toEqual(['low', 'high']);
  });

  it('grok offers the four effort words grok CLI accepts', () => {
    expect(ids({ adapter: 'grok', model: 'grok-4.6' })).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
    ]);
    expect(ids({ adapter: 'grok', model: 'grok-4.7' })).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
    ]);
    const plan = resolveThinkingPlan({ adapter: 'grok', model: 'grok-4.7' }, 'xhigh');
    expect(plan?.channel).toBe('cli-grok-effort');
    expect(plan?.wire).toBe('xhigh');
  });

  it('zcode maps builtin reasoningLevel values with disabled->off and enabled->enabled', () => {
    expect(ids({ adapter: 'zcode', model: 'glm-5.3-flash' })).toEqual(['low', 'high', 'max']);
    expect(ids({ adapter: 'zcode', model: 'zai/glm-5.3' })).toEqual(['low', 'high', 'max']);
    const glm52 = thinkingLevelOptions({ adapter: 'zcode', model: 'glm-5.2' });
    expect(glm52.map((o) => o.id)).toEqual(['off', 'high', 'max']);
    expect(glm52[0].wire).toBe('disabled');
    const glm51 = thinkingLevelOptions({ adapter: 'zcode', model: 'glm-5.1' });
    expect(glm51.map((o) => o.id)).toEqual(['off', 'enabled']);
    expect(glm51.map((o) => o.wire)).toEqual(['disabled', 'enabled']);
    expect(ids({ adapter: 'zcode', model: 'kimi-k3' })).toEqual(['low', 'high', 'max']);
    // 未命中专属规则的模型落到 zcode-builtin 的 `.*` 开关兜底。
    expect(ids({ adapter: 'zcode', model: 'some-other-model' })).toEqual(['off', 'enabled']);
    expect(ids({ adapter: 'zcode', model: 'text-embedding-3-large' })).toEqual([]);
  });

  it('minimax only offers effort levels on mcode models with effortOptions', () => {
    expect(ids({ adapter: 'minimax', model: 'MiniMax-M4' })).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ]);
    expect(ids({ adapter: 'minimax', model: 'MiniMax-M3' })).toEqual([]);
    expect(ids({ adapter: 'minimax', model: 'MiniMax-M3.1-Flash' })).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ]);
  });
});
