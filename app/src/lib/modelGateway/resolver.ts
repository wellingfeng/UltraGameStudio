import type { IRGraph, IRNode } from '@/core/ir';
import {
  RUNTIME_ADAPTERS,
  runtimeAdapterLabel,
  type RuntimeAdapterId,
} from '@/lib/adapters';
import {
  canUseProviderDirectTransport,
  getActiveProviderId,
  providerBaseUrlHost,
  usesGeminiGoogleAccount,
  type ProviderKind,
} from '@/lib/apiConfig';
import {
  getCliRuntimeSnapshot,
  isCliAdapterAvailable,
} from '@/lib/cliConfig';
import {
  FREE_CHANNEL_AUTO_ID,
  FREE_CHANNEL_AUTO_MODEL,
  FREE_CHANNEL_PROVIDER_PREFIX,
  freeChannelReady,
  isFreeChannelAutoModel,
} from '@/lib/freeChannels';
import {
  getDefaultGatewaySelection,
  getExplicitActiveGatewaySelection,
  listGatewayProviders,
  preferredGatewayProvider,
  setActiveGatewaySelection,
} from '@/lib/gatewayConfig';
import {
  declaredLevelsFor,
  parseThinkingLevelOverrides,
  resolveThinkingPlan,
  THINKING_LEVEL_DEFAULT_ID,
  thinkingPlanEnv,
} from '@/lib/thinkingLevels';
import { fastModeEnv } from '@/lib/fastMode';
import { splitAgyModelId } from '@/lib/agyModelCatalog';
import { loadThinkingLevelOverrides } from '@/lib/composerStorage';
import { isTauri } from '@/lib/tauri';
import {
  DEFAULT_GATEWAY_SELECTION,
  MODEL_CLASSES,
  type GatewayProvider,
  type GatewayRunOption,
  type GatewaySelection,
  type ModelClass,
  type NodeGatewayOverride,
  type ResolvedGatewayRoute,
} from './types';

// Bare tier words the claude CLI maps to a concrete model on its own. Passing
// these as --model is safe; the CLI resolves them against the active endpoint.
const CLI_TIER_ALIASES = new Set(['sonnet', 'opus', 'haiku']);

const DIRECT_CLAUDE_TIER_MODELS: Record<string, string> = {
  haiku: 'claude-haiku-4-5-20251001',
  sonnet: 'claude-sonnet-4-6',
  opus: 'claude-opus-4-8',
};

/**
 * True only for strings that are safe to pass as a claude CLI `--model` value:
 * a genuine `claude-*` model id, or a bare tier alias the CLI maps. cc-switch
 * route labels such as `kimi-for-coding` are still meaningful as
 * `ANTHROPIC_MODEL`, but should not be sent as a CLI flag.
 */
export function looksLikeClaudeModelId(model: unknown): boolean {
  if (typeof model !== 'string') return false;
  const lower = model.trim().toLowerCase();
  if (!lower) return false;
  return lower.startsWith('claude') || CLI_TIER_ALIASES.has(lower);
}

export function modelClassFromModelId(model: unknown): ModelClass {
  if (typeof model !== 'string') return DEFAULT_GATEWAY_SELECTION.modelClass;
  const lower = model.toLowerCase();
  if (lower.includes('haiku')) return 'haiku';
  if (lower.includes('opus')) return 'opus';
  if (lower.includes('sonnet')) return 'sonnet';
  // A label that names no Claude tier (e.g. a cc-switch plan id like
  // "kimi-for-coding") must NOT be persisted as a modelClass. Default to the
  // standard tier so it never leaks downstream as a --model value.
  return DEFAULT_GATEWAY_SELECTION.modelClass;
}

export function normalizeGatewaySelection(
  value: Partial<GatewaySelection> | null | undefined,
): GatewaySelection {
  const adapter = normalizeAdapter(value?.adapter);
  const systemDefault = value?.systemDefault === true;
  const modelOverride =
    typeof value?.modelOverride === 'string' && value.modelOverride.trim()
      ? value.modelOverride.trim()
      : undefined;
  // 思考深度不进 selectionKey：它是同一次会话内的模型参数，不属于「选哪个渠道/模型」
  // 的身份。写进 key 会让 listGatewayRunOptions 的选项 id 与历史保存值错配。
  const thinkingLevel =
    typeof value?.thinkingLevel === 'string' && value.thinkingLevel.trim()
      ? value.thinkingLevel.trim()
      : undefined;
  const fastModeModels = Array.isArray(value?.fastModeModels)
    ? [...new Set(value.fastModeModels.map((id) => id.trim()).filter(Boolean))]
    : [];
  return {
    adapter,
    modelClass:
      typeof value?.modelClass === 'string' && value.modelClass
        ? value.modelClass
        : DEFAULT_GATEWAY_SELECTION.modelClass,
    ...(modelOverride ? { modelOverride } : {}),
    ...(thinkingLevel ? { thinkingLevel } : {}),
    ...(fastModeModels.length > 0 ? { fastModeModels } : {}),
    ...(systemDefault ? { systemDefault: true } : {}),
    ...(systemDefault
      ? {}
      : {
          providerId: value?.providerId || undefined,
          channelId: value?.channelId || undefined,
        }),
  };
}

export function systemDefaultGatewaySelection(
  adapterValue: unknown,
): GatewaySelection {
  return {
    adapter: normalizeAdapter(adapterValue),
    modelClass: 'default',
    systemDefault: true,
  };
}

export function workflowGatewaySelection(
  workflow: IRGraph,
  legacyModel?: string,
): GatewaySelection {
  const current = getExplicitActiveGatewaySelection();
  if (current) {
    return normalizeGatewaySelection({
      ...current,
      modelClass: current.modelClass || modelClassFromModelId(legacyModel),
    });
  }

  const defaults = workflow.meta.gateway?.defaults;
  if (defaults) return normalizeGatewaySelection(defaults);
  const active = getDefaultGatewaySelection();
  return normalizeGatewaySelection({
    ...active,
    adapter: normalizeAdapter(workflow.meta.adapter ?? active.adapter),
    modelClass: active.modelClass ?? modelClassFromModelId(legacyModel),
  });
}

/**
 * Resolve the workflow's own preferred selection, preferring the workflow's
 * pinned defaults and only falling back to the current global/default choice
 * when the workflow has never been pinned.
 */
export function workflowDefaultGatewaySelection(
  workflow: IRGraph,
  legacyModel?: string,
): GatewaySelection {
  const defaults = workflow.meta.gateway?.defaults;
  if (defaults) {
    return normalizeGatewaySelection({
      ...defaults,
      modelClass: defaults.modelClass || modelClassFromModelId(legacyModel),
    });
  }

  const active = getExplicitActiveGatewaySelection() ?? getDefaultGatewaySelection();
  return normalizeGatewaySelection({
    ...active,
    adapter: normalizeAdapter(workflow.meta.adapter ?? active.adapter),
    modelClass: active.modelClass ?? modelClassFromModelId(legacyModel),
  });
}

export function withWorkflowGatewaySelection(
  workflow: IRGraph,
  selection: GatewaySelection,
): IRGraph {
  const normalized = normalizeGatewaySelection(selection);
  setActiveGatewaySelection(normalized);
  return {
    ...workflow,
    meta: {
      ...workflow.meta,
      adapter: normalized.adapter,
      gateway: {
        ...(workflow.meta.gateway ?? {}),
        defaults: normalized,
      },
    },
  };
}

/**
 * Drop the workflow's pinned gateway defaults so model resolution falls back to
 * the Settings-active provider. Pairs with clearActiveGatewaySelection() to put
 * the composer into the "inherit global selection" state.
 */
export function withoutWorkflowGatewayDefaults(workflow: IRGraph): IRGraph {
  if (!workflow.meta.gateway?.defaults && workflow.meta.adapter === undefined) {
    return workflow;
  }
  const meta = { ...workflow.meta };
  delete meta.adapter;
  if (meta.gateway) {
    const gateway = { ...meta.gateway };
    delete gateway.defaults;
    meta.gateway = gateway;
  }
  return { ...workflow, meta };
}

export function normalizeGatewayWorkflow(
  workflow: IRGraph,
  legacyModel?: string,
): IRGraph {
  const defaults = workflowGatewaySelection(workflow, legacyModel);
  let changed = !workflow.meta.gateway?.defaults;
  const nodes = workflow.nodes.map((node) => {
    const normalized = normalizeGatewayParams(node.params);
    if (normalized === node.params) return node;
    changed = true;
    return { ...node, params: normalized };
  });
  if (!changed && workflow.meta.adapter === defaults.adapter) return workflow;
  return {
    ...workflow,
    meta: {
      ...workflow.meta,
      adapter: defaults.adapter,
      gateway: {
        ...(workflow.meta.gateway ?? {}),
        defaults,
      },
    },
    nodes,
  };
}

function normalizeGatewayParams(
  params: Record<string, unknown>,
): Record<string, unknown> {
  let next: Record<string, unknown> | null = null;
  const ensureNext = () => {
    next ??= { ...params };
    return next;
  };

  if (params.model === 'sonnet' && !hasGatewayObject(params.gateway)) {
    delete ensureNext().model;
  }

  for (const key of ['branches', 'stages'] as const) {
    const value = (next ?? params)[key];
    const normalized = normalizeGatewaySpecList(value);
    if (normalized !== value) ensureNext()[key] = normalized;
  }

  return next ?? params;
}

function normalizeGatewaySpecList(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  let next: unknown[] | null = null;
  value.forEach((item, index) => {
    if (
      typeof item !== 'object' ||
      item === null ||
      Array.isArray(item) ||
      (item as Record<string, unknown>).model !== 'sonnet' ||
      hasGatewayObject((item as Record<string, unknown>).gateway)
    ) {
      return;
    }
    next ??= [...value];
    const spec = { ...(item as Record<string, unknown>) };
    delete spec.model;
    next[index] = spec;
  });
  return next ?? value;
}

function hasGatewayObject(value: unknown): boolean {
  return typeof value === 'object' && value !== null;
}

export function nodeGatewayOverride(
  nodeOrParams: IRNode | Record<string, unknown>,
): NodeGatewayOverride | undefined {
  const rawParams = 'params' in nodeOrParams ? nodeOrParams.params : nodeOrParams;
  const params =
    typeof rawParams === 'object' && rawParams !== null
      ? (rawParams as Record<string, unknown>)
      : {};
  const rawGateway = params.gateway;
  const gateway =
    typeof rawGateway === 'object' && rawGateway !== null
      ? (rawGateway as Record<string, unknown>)
      : {};
  const override: NodeGatewayOverride = {};
  if (typeof gateway.modelClass === 'string') {
    override.modelClass = gateway.modelClass;
  }
  if (typeof gateway.providerId === 'string') {
    override.providerId = gateway.providerId || undefined;
  }
  if (typeof gateway.channelId === 'string') {
    override.channelId = gateway.channelId || undefined;
  }
  if (!override.modelClass && typeof params.model === 'string') {
    override.modelClass = modelClassFromModelId(params.model);
  }
  return Object.values(override).some(Boolean) ? override : undefined;
}

export function nodeParamsWithGatewayOverride(
  params: Record<string, unknown>,
  override: NodeGatewayOverride | null,
): Record<string, unknown> {
  const next = { ...params };
  delete next.model;
  delete next.gateway;

  const gateway = compactNodeGatewayOverride(override);
  if (!gateway) return next;

  return {
    ...next,
    ...(gateway.modelClass ? { model: gateway.modelClass } : {}),
    gateway,
  };
}

export function mergeGatewaySelection(
  global: GatewaySelection,
  override?: NodeGatewayOverride,
): GatewaySelection {
  if (!override) return normalizeGatewaySelection(global);
  const hasProviderOverride =
    override.providerId !== undefined || override.channelId !== undefined;
  const providerId =
    override.providerId !== undefined
      ? override.providerId
      : override.channelId
        ? undefined
        : global.providerId;
  return normalizeGatewaySelection({
    ...global,
    modelClass: override.modelClass ?? global.modelClass,
    modelOverride: override.modelClass ? undefined : global.modelOverride,
    providerId,
    channelId: override.channelId ?? global.channelId,
    systemDefault: hasProviderOverride ? undefined : global.systemDefault,
  });
}

export function resolveGatewayRoute(
  workflow: IRGraph,
  override?: NodeGatewayOverride,
): ResolvedGatewayRoute {
  const workflowSelection = workflowDefaultGatewaySelection(workflow);
  const selection = mergeGatewaySelection(workflowSelection, override);
  const source: ResolvedGatewayRoute['source'] = override ? 'node' : 'global';
  if (selection.systemDefault) {
    return cliFallbackRoute(selection, source);
  }
  const providers = listGatewayProviders();
  const provider = resolveProvider(providers, selection);
  const channel = provider
    ? selection.channelId
      ? provider.channels.find(
          (candidate) => candidate.id === selection.channelId,
        )
      : provider.channels[0]
    : undefined;

  if (!provider || !channel) {
    return cliFallbackRoute(selection, source);
  }

  // 所有 Gemini CLI 渠道统一走 Antigravity CLI（`agy`），思考深度通过
  // `--effort` 下发（Rust 侧读取 UGS_THINKING_LEVEL 追加 `--effort`）。
  // `--model <base>-<level>` 与 `--effort` 同时传会被 agy 判为冲突，因此选中
  // 档位时 `--model` 必须保持基础模型 id；Google 账号旧配置里带档位后缀的
  // modelOverride 先归一化为「基础模型 + thinkingLevel」，不丢历史状态。
  const geminiAgyCliChannel =
    provider.adapter === 'gemini' && channel.route.transport === 'cli';
  const googleAccountChannel =
    geminiAgyCliChannel &&
    usesGeminiGoogleAccount({
      kind: provider.adapter,
      apiKey: channel.apiKey ?? '',
      baseUrl: channel.route.baseUrl ?? channel.baseUrl ?? '',
    });
  const routeSelection = googleAccountChannel
    ? normalizeAgyGoogleAccountSelection(selection)
    : selection;
  let model = resolveChannelModel(provider, channel, routeSelection);
  if (geminiAgyCliChannel && model) {
    const level = routeSelection.thinkingLevel;
    if (level && level !== THINKING_LEVEL_DEFAULT_ID) {
      model = splitAgyModelId(model).base;
    }
  }
  const baseUrl = (channel.route.baseUrl ?? channel.baseUrl ?? '').trim();
  const apiKey = (channel.apiKey ?? '').trim();
  const route: ResolvedGatewayRoute = {
    selection: {
      ...routeSelection,
      providerId: provider.id,
      channelId: channel.id,
    },
    adapter: provider.adapter,
    modelClass: routeSelection.modelClass,
    model,
    providerId: provider.id,
    providerName: provider.name,
    channelId: channel.id,
    channelName: channel.name,
    transport: channel.route.transport,
    mode:
      channel.route.transport === 'anthropic' ||
      channel.route.transport === 'openai-compatible'
        ? 'direct'
        : 'cli',
    apiKey,
    baseUrl,
    label: `${runtimeAdapterLabel(provider.adapter)} · ${provider.name} · ${channel.name} · ${routeSelection.modelClass}`,
    source,
  };
  const env = gatewayRouteEnv({
    ...route,
    thinkingLevel: routeSelection.thinkingLevel,
    declaredLevels: declaredThinkingLevelsFor(model),
    fastModeModels: routeSelection.fastModeModels,
  });
  return env ? { ...route, env } : route;
}

/**
 * 用户在设置里手写的档位覆盖规则（`模型匹配=档位列表`）命中的档位集合。
 * 私有网关的档位词汇千差万别，这里给一条不改代码就能纠正的逃生门。
 */
function declaredThinkingLevelsFor(model?: string): string[] | undefined {
  return declaredLevelsFor(
    model,
    parseThinkingLevelOverrides(loadThinkingLevelOverrides()),
  );
}

export function listGatewayRunOptions(): GatewayRunOption[] {
  const providers = listGatewayProviders();
  const options: GatewayRunOption[] = [];
  const cliRuntime = getCliRuntimeSnapshot();

  for (const adapter of RUNTIME_ADAPTERS) {
    const selection = {
      adapter: adapter.id,
      modelClass: 'default',
      systemDefault: true,
    };
    options.push({
      id: selectionKey(selection),
      label: runtimeAdapterLabel(adapter.id),
      hint: 'System default',
      selection,
      transport: 'cli',
      channelName: 'System CLI',
    });
  }

  for (const provider of providers) {
    for (const channel of provider.channels) {
      if (!gatewayChannelAvailable(provider, channel)) continue;
      if (provider.adapter === 'claude-code') {
        // Claude exposes three model tiers; surface one option per tier.
        for (const modelClass of MODEL_CLASSES) {
          const selection = {
            adapter: provider.adapter,
            modelClass: modelClass.id,
            providerId: provider.id,
            channelId: channel.id,
          };
          options.push({
            id: selectionKey(selection),
            label: `${provider.name} · ${channel.name} · ${modelClass.label}`,
            hint: gatewayChannelHint(provider, channel),
            selection,
            transport: channel.route.transport,
            providerName: provider.name,
            channelName: channel.name,
          });
        }
      } else {
        // Codex / Gemini have no Claude-style tiers — one option per channel,
        // using the channel's own model (e.g. gpt-5.5).
        const model = (channel.model ?? channel.route.model ?? '').trim();
        const selection = {
          adapter: provider.adapter,
          modelClass: model || 'default',
          providerId: provider.id,
          channelId: channel.id,
        };
        options.push({
          id: selectionKey(selection),
          label: `${provider.name} · ${channel.name}`,
          hint: gatewayChannelHint(provider, channel),
          selection,
          transport: channel.route.transport,
          providerName: provider.name,
          channelName: channel.name,
        });
      }
    }
  }

  const cliCandidates = cliRuntime.candidates.filter(
    (candidate) => candidate.status === 'available',
  );
  for (const candidate of cliCandidates) {
    const adapter = normalizeAdapter(candidate.adapter);
    const channelName =
      candidate.source === 'custom' ? 'Custom CLI' : 'System CLI';
    if (adapter === 'claude-code') {
      for (const modelClass of MODEL_CLASSES) {
        const selection = {
          adapter,
          modelClass: modelClass.id,
          channelId: candidate.id,
        };
        options.push({
          id: selectionKey(selection),
          label: `${runtimeAdapterLabel(adapter)} · ${candidate.command} · ${modelClass.label}`,
          hint: candidate.path ?? candidate.command,
          selection,
          transport: 'cli',
          channelName,
        });
      }
    } else {
      // Codex / Gemini system CLI: one entry; the model comes from the CLI's
      // own config, so no Claude tier is shown.
      const selection = { adapter, modelClass: 'default', channelId: candidate.id };
      options.push({
        id: selectionKey(selection),
        label: `${runtimeAdapterLabel(adapter)} · ${candidate.command}`,
        hint: candidate.path ?? candidate.command,
        selection,
        transport: 'cli',
        channelName,
      });
    }
  }

  return options;
}

function compactNodeGatewayOverride(
  override: NodeGatewayOverride | null,
): NodeGatewayOverride | undefined {
  if (!override) return undefined;
  const gateway: NodeGatewayOverride = {
    ...(override.modelClass ? { modelClass: override.modelClass } : {}),
    ...(override.providerId ? { providerId: override.providerId } : {}),
    ...(override.channelId ? { channelId: override.channelId } : {}),
  };
  return Object.values(gateway).some(Boolean) ? gateway : undefined;
}

export function selectionKey(selection: GatewaySelection): string {
  return [
    selection.adapter,
    selection.modelClass,
    selection.providerId ?? '',
    selection.channelId ?? '',
    selection.systemDefault ? 'system' : '',
    selection.modelOverride ?? '',
  ].join('|');
}

export function bestAvailableSelection(
  current: GatewaySelection,
  options: GatewayRunOption[],
): GatewaySelection {
  const currentKey = selectionKey(current);
  return (
    options.find((option) => option.id === currentKey)?.selection ??
    options.find((option) => option.selection.adapter === current.adapter)
      ?.selection ??
    options[0]?.selection ??
    current
  );
}

export function selectionFromKey(key: string): GatewaySelection | null {
  const [
    adapter,
    modelClass,
    providerId,
    channelId,
    systemDefault,
    modelOverride,
  ] =
    key.split('|');
  if (!adapter || !modelClass) return null;
  return normalizeGatewaySelection({
    adapter: normalizeAdapter(adapter),
    modelClass,
    modelOverride: modelOverride || undefined,
    providerId: providerId || undefined,
    channelId: channelId || undefined,
    systemDefault: systemDefault === 'system' || systemDefault === 'true',
  });
}

export const GEMINI_GOOGLE_ACCOUNT_ENV = 'UGS_GEMINI_GOOGLE_ACCOUNT';

export function gatewayRouteEnv(
  route: Pick<
    ResolvedGatewayRoute,
    'transport' | 'adapter' | 'providerId' | 'apiKey' | 'baseUrl' | 'model'
  > & { thinkingLevel?: string; declaredLevels?: string[]; fastModeModels?: string[] },
): Record<string, string> | undefined {
  const env: Record<string, string> = {};
  // 思考深度是一个渠道无关的会话参数：具体映射成哪个 flag / 配置项由下游
  // 按**协议通道**决定（claude-code → `--effort`、codex →
  // `-c model_reasoning_effort`、dsh → native/pi-ai 覆盖层字段）。这里只把
  // 「用户选中的档位」解析成一份完整计划（`thinkingLevels.resolveThinkingPlan`），
  // 再序列化成 `UGS_THINKING_PLAN` 交给 Rust 侧机械落地 —— 族判定（哪个模型
  // 支持哪几档、每档过线怎么拼写）只在前端这一处发生，Rust 不做第二套判断。
  //
  // 解析器还会再校验一次：会话中途换渠道/换模型后，上一个渠道的档位（例如
  // claude-code 的 `xhigh`）对新渠道可能非法，绝对不能原样下发。
  const thinkingPlan = resolveThinkingPlan(
    {
      adapter: route.adapter,
      baseUrl: route.baseUrl,
      model: route.model,
      transport: route.transport,
      declaredLevels: route.declaredLevels,
      googleAccount:
        route.adapter === 'gemini' &&
        route.transport === 'cli' &&
        usesGeminiGoogleAccount({
          kind: route.adapter,
          apiKey: route.apiKey,
          baseUrl: route.baseUrl,
        }),
    },
    route.thinkingLevel,
  );
  if (thinkingPlan) Object.assign(env, thinkingPlanEnv(thinkingPlan));
  Object.assign(env, fastModeEnv({
    adapter: route.adapter,
    transport: route.transport,
    model: route.model,
    fastModeModels: route.fastModeModels,
  }));
  if (route.adapter === 'gemini') {
    if (
      route.providerId && route.transport === 'cli' &&
      usesGeminiGoogleAccount({ kind: route.adapter, apiKey: route.apiKey, baseUrl: route.baseUrl })
    ) {
      env[GEMINI_GOOGLE_ACCOUNT_ENV] = '1';
    }
    // route.env is consumed ONLY by the CLI subprocess path (aiEditViaCli) —
    // including the direct→cli network-failure fallback in modelGateway.ts.
    // The openai-compatible HTTP fetcher reads route.apiKey/baseUrl directly,
    // so always export GEMINI_* here regardless of transport: the CLI fallback
    // needs them, and the HTTP path ignores them.
    if (route.apiKey) {
      env.GEMINI_API_KEY = route.apiKey;
      env.GOOGLE_API_KEY = route.apiKey;
    }
    if (route.baseUrl) env.GOOGLE_GEMINI_BASE_URL = route.baseUrl;
  } else if (route.adapter === 'deepseek-harness') {
    // A direct-compatible DeepSeek channel can still be forced through dsh
    // when the session needs project MCP. Build dsh's env from the adapter,
    // not the channel transport, so that fallback never receives OPENAI_*.
    if (route.apiKey) env.DEEPSEEK_API_KEY = route.apiKey;
    if (route.baseUrl) env.DEEPSEEK_BASE_URL = route.baseUrl;
    if (route.model) env.UGS_DSH_MODEL = route.model;
  } else if (route.transport === 'anthropic') {
    if (route.apiKey) {
      env.ANTHROPIC_API_KEY = route.apiKey;
      env.ANTHROPIC_AUTH_TOKEN = route.apiKey;
    }
    if (route.baseUrl) env.ANTHROPIC_BASE_URL = route.baseUrl;
    if (route.model) env.ANTHROPIC_MODEL = route.model;
  } else if (route.transport === 'openai-compatible') {
    if (route.apiKey) env.OPENAI_API_KEY = route.apiKey;
    if (route.baseUrl) env.OPENAI_BASE_URL = route.baseUrl;
    if (route.model) env.OPENAI_MODEL = route.model;
  } else if (route.transport === 'cli') {
    // CLI adapters read credentials from their own config or env. Inject the
    // selected channel's key + base url so imported cc-switch providers target
    // the same relay/model without re-running cc-switch.
    if (route.adapter === 'claude-code') {
      if (route.apiKey) {
        env.ANTHROPIC_API_KEY = route.apiKey;
        env.ANTHROPIC_AUTH_TOKEN = route.apiKey;
      }
      if (route.baseUrl) env.ANTHROPIC_BASE_URL = route.baseUrl;
      if (route.model) env.ANTHROPIC_MODEL = route.model;
      // Private launcher capability. Never infer CLI behavior from a user URL.
      if (route.providerId?.startsWith(FREE_CHANNEL_PROVIDER_PREFIX)) {
        env.UGS_CLAUDE_BARE = '1';
      }
    } else if (route.adapter === 'codex') {
      if (route.apiKey) env.OPENAI_API_KEY = route.apiKey;
      if (route.baseUrl) env.OPENAI_BASE_URL = route.baseUrl;
    } else if (route.adapter === 'zcode') {
      // ZCode reads its provider + model from `~/.zcode/cli/config.json`
      // (provider.zai + model.main), never from env vars directly. The Rust
      // host merges the channel's key/base url/model into that config file
      // before spawning (see `ensure_zcode_user_config` in lib.rs), so carry
      // them through dedicated env vars here — a channel configured with a key
      // must not silently run without it.
      if (route.apiKey) env.ZCODE_API_KEY = route.apiKey;
      if (route.baseUrl) env.ZCODE_BASE_URL = route.baseUrl;
      if (route.model) env.ZCODE_MODEL = route.model;
    } else if (route.adapter === 'kimi') {
      // Kimi Code CLI (>= 0.38) synthesises an in-memory provider/model from
      // env vars instead of requiring `/login` or a hand-written config.toml.
      // The active overlay (applyEnvModelConfig) keys off KIMI_MODEL_NAME and
      // requires KIMI_MODEL_API_KEY — plain KIMI_API_KEY is NOT read by it
      // (that one leaves the synth provider with "no credential configured").
      // So inject the channel's model + key + base url as a set; without BOTH
      // model and key the CLI falls back to its own login state
      // (~/.kimi-code/config.toml). KIMI_MODEL_BASE_URL defaults to
      // https://api.moonshot.ai/v1 when omitted, so a cn/relay endpoint must
      // be carried through explicitly.
      if (route.apiKey && route.model) {
        env.KIMI_MODEL_API_KEY = route.apiKey;
        env.KIMI_MODEL_NAME = route.model;
        if (route.baseUrl) {
          env.KIMI_MODEL_BASE_URL = normalizeKimiBaseUrl(route.baseUrl);
        }
      }
    } else if (route.adapter === 'grok') {
      // grok (`@xai-official/grok`) reads its xAI credential from `XAI_API_KEY`.
      // 自定义网关（baseUrl 非空）还需要 `/v1` 形式的 models_base_url 与隔离的
      // GROK_HOME config.toml（Rust 侧据 UGS_GROK_CUSTOM_BASE_URL 生成），否则
      // grok 会因模型目录缺少 reasoning_efforts 忽略 --reasoning-effort，或拿
      // OAuth session token 打第三方网关导致 401。
      if (route.apiKey) env.XAI_API_KEY = route.apiKey;
      if (route.baseUrl) {
        const modelsBaseUrl = normalizeGrokBaseUrl(route.baseUrl);
        env.GROK_MODELS_BASE_URL = modelsBaseUrl;
        env.UGS_GROK_CUSTOM_BASE_URL = modelsBaseUrl;
      }
    } else if (route.adapter === 'minimax') {
      // mcode reads a configured provider key from `MCODE_PROVIDER_API_KEY`
      // when the provider was saved with that env name. Login sessions ignore
      // it. The model id rides `--model` only in `provider/model` form.
      if (route.apiKey) {
        env.MCODE_PROVIDER_API_KEY = route.apiKey;
        env.MINIMAX_API_KEY = route.apiKey;
        env.UGS_MCODE_API_KEY = route.apiKey;
      }
      if (route.baseUrl) env.UGS_MCODE_BASE_URL = route.baseUrl;
      if (route.model) env.UGS_MCODE_MODEL = route.model;
    }
  }
  return Object.keys(env).length > 0 ? env : undefined;
}

function normalizeKimiBaseUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim();
  if (!trimmed) return trimmed;
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    if ((host === 'api.kimi.com' || host === 'api.kimi.ai') && cleanPath === '/coding') {
      parsed.pathname = '/coding/v1';
      return parsed.toString().replace(/\/+$/, '');
    }
    if ((host === 'api.moonshot.cn' || host === 'api.moonshot.ai') && cleanPath === '') {
      parsed.pathname = '/v1';
      return parsed.toString().replace(/\/+$/, '');
    }
  } catch {
    // Keep non-URL inputs untouched.
  }
  return trimmed;
}

/** Grok CLI 自定义网关 base_url / models_base_url 需要带 `/v1`（裸域名补 `/v1`，已有路径保留）。 */
function normalizeGrokBaseUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim();
  if (!trimmed) return trimmed;
  try {
    const parsed = new URL(trimmed);
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    if (cleanPath === '') {
      parsed.pathname = '/v1';
      return parsed.toString().replace(/\/+$/, '');
    }
  } catch {
    // Keep non-URL inputs untouched.
  }
  return trimmed.replace(/\/+$/, '');
}

function normalizeKnownProviderModel(
  baseUrl: string | undefined,
  model: string | undefined,
): string | undefined {
  const trimmed = model?.trim();
  if (!trimmed) return undefined;

  const host = providerBaseUrlHost(baseUrl ?? '').toLowerCase();
  const lower = trimmed.toLowerCase();
  if (host.includes('integrate.api.nvidia.com')) {
    if (!trimmed.includes('/') && lower.includes('nemotron')) {
      return `nvidia/${lower}`;
    }
  }
  if (host.includes('openrouter.ai')) {
    if (/^glm-\d/i.test(trimmed)) return `z-ai/${lower}`;
    if (lower.startsWith('z-ai/glm-')) return lower;
  }
  if (host.includes('fireworks.ai')) {
    if (!trimmed.includes('/') && lower.startsWith('llama-')) {
      return `accounts/fireworks/models/${lower}`;
    }
  }
  if (
    host.includes('opencode.ai') ||
    host.includes('z.ai') ||
    host.includes('bigmodel.cn')
  ) {
    if (/^glm-\d/i.test(trimmed)) return lower;
  }
  return trimmed;
}

function adapterToProviderKind(adapter: string): ProviderKind {
  if (adapter === 'codex') return 'codex';
  if (adapter === 'gemini') return 'gemini';
  if (adapter === 'kimi') return 'kimi';
  if (adapter === 'deepseek-harness') return 'deepseek-harness';
  if (adapter === 'zcode') return 'zcode';
  if (adapter === 'grok') return 'grok';
  if (adapter === 'minimax') return 'minimax';
  return 'anthropic';
}

function resolveProvider(
  providers: GatewayProvider[],
  selection: GatewaySelection,
): GatewayProvider | undefined {
  const adapter = normalizeAdapter(selection.adapter);
  if (selection.providerId) {
    const selected = providers.find(
      (provider) => provider.id === selection.providerId,
    );
    if (selected && selected.adapter === adapter) {
      if (selected.id.startsWith(FREE_CHANNEL_PROVIDER_PREFIX)) {
        const freeId = selected.id.slice(FREE_CHANNEL_PROVIDER_PREFIX.length);
        if (!freeChannelReady(freeId)) return undefined;
      }
      return selected;
    }
  }
  // No (or stale) channel pinned → fall back to the category default, then
  // prefer any CLI-backed provider for the adapter before taking the first
  // remaining match. This keeps cc-switch imports on the local runtime.
  const activeId = getActiveProviderId(
    adapterToProviderKind(adapter),
  );
  if (activeId) {
    const active = providers.find((provider) => provider.id === activeId);
    if (active && active.adapter === adapter) return active;
  }
  return preferredGatewayProvider(providers, adapter);
}

function gatewayChannelAvailable(
  provider: GatewayProvider,
  channel: GatewayProvider['channels'][number],
): boolean {
  const transport = channel.route.transport;
  if (transport === 'anthropic' || transport === 'openai-compatible') {
    const apiKey = (channel.apiKey ?? '').trim();
    const baseUrl = (channel.route.baseUrl ?? channel.baseUrl ?? '').trim();
    return canUseProviderDirectTransport(apiKey, baseUrl);
  }
  if (transport === 'cli') {
    if (usesGeminiGoogleAccount({ kind: provider.adapter, apiKey: channel.apiKey, baseUrl: channel.route.baseUrl ?? channel.baseUrl })) {
      return isTauri();
    }
    if (!isCliAdapterAvailable(provider.adapter, getCliRuntimeSnapshot())) {
      return false;
    }
    // freecc:* synthetic providers reuse the claude-code CLI transport but
    // carry only a placeholder apiKey ('freecc'); their real upstream key lives
    // in localStorage. Gate them on freeChannelReady so a channel with no key
    // (or a local channel) is only "available" when it can actually be reached
    // through the proxy — otherwise the run 404s with no clear remediation.
    if (provider.id.startsWith(FREE_CHANNEL_PROVIDER_PREFIX)) {
      return freeChannelReady(
        provider.id.slice(FREE_CHANNEL_PROVIDER_PREFIX.length),
      );
    }
    return true;
  }
  return false;
}

function gatewayChannelHint(
  provider: GatewayProvider,
  channel: GatewayProvider['channels'][number],
): string {
  const transport = channel.route.transport;
  if (transport === 'anthropic' || transport === 'openai-compatible') {
    const baseUrl = channel.route.baseUrl ?? channel.baseUrl ?? '';
    return `${transport === 'anthropic' ? 'Anthropic API' : 'OpenAI-compatible'} · ${providerBaseUrlHost(baseUrl)}`;
  }
  if (transport === 'cli') {
    const baseUrl = channel.route.baseUrl ?? channel.baseUrl ?? '';
    if (usesGeminiGoogleAccount({ kind: provider.adapter, apiKey: channel.apiKey, baseUrl })) {
      return 'Google Antigravity';
    }
    const host = baseUrl.trim() ? ` · ${providerBaseUrlHost(baseUrl)}` : '';
    return `${runtimeAdapterLabel(provider.adapter)} CLI${host}`;
  }
  return transport;
}

function resolveChannelModel(
  provider: GatewayProvider,
  channel: GatewayProvider['channels'][number],
  selection: GatewaySelection,
): string | undefined {
  const baseUrl = channel.route.baseUrl ?? channel.baseUrl;
  const isFreeAutoProvider =
    provider.id === `${FREE_CHANNEL_PROVIDER_PREFIX}${FREE_CHANNEL_AUTO_ID}`;
  const modelOverride = normalizeKnownProviderModel(
    baseUrl,
    isFreeAutoProvider && isFreeChannelAutoModel(selection.modelOverride)
      ? undefined
      : selection.modelOverride,
  );
  if (modelOverride) return modelOverride;

  const modelClass = isFreeAutoProvider
    ? FREE_CHANNEL_AUTO_MODEL
    : selection.modelClass;
  // litellm-style per-tier maps win: an explicit tier->modelId mapping is a
  // deliberate real model id, so it is always honoured (claude-code included).
  const tierModel =
    channel.route.models?.[modelClass] ?? channel.models?.[modelClass];
  if (tierModel) return normalizeKnownProviderModel(baseUrl, tierModel);

  if (provider.adapter !== 'claude-code') {
    const selectedModel = normalizeKnownProviderModel(baseUrl, modelClass);
    if (
      selectedModel &&
      selectedModel !== 'default' &&
      !CLI_TIER_ALIASES.has(selectedModel)
    ) {
      return selectedModel;
    }
  }

  const channelModel = normalizeKnownProviderModel(
    baseUrl,
    isFreeAutoProvider && isFreeChannelAutoModel(channel.route.model ?? channel.model)
      ? undefined
      : channel.route.model ?? channel.model,
  );

  if (provider.adapter === 'claude-code') {
    if (channelModel) {
      // A channel model from cc-switch may be a relay route label rather than a
      // Claude model id. Preserve it so gatewayRouteEnv can export
      // ANTHROPIC_MODEL and the selected relay/channel is actually used; the
      // Rust launcher still filters non-Claude labels out of the `--model` CLI
      // flag via should_pass_model().
      return channelModel;
    }
    // No channel model configured. For CLI launches the bare tier aliases are
    // safe and useful because the claude CLI maps them. For browser-direct
    // Anthropic calls, map the tier to a concrete model id instead of sending an
    // invalid bare alias like "sonnet".
    if (channel.route.transport === 'cli' && looksLikeClaudeModelId(modelClass)) {
      return modelClass;
    }
    return DIRECT_CLAUDE_TIER_MODELS[modelClass];
  }

  // codex / gemini: their model ids are real upstream ids; pass through.
  return channelModel ?? modelClass;
}

function cliFallbackRoute(
  selection: GatewaySelection,
  source: ResolvedGatewayRoute['source'],
): ResolvedGatewayRoute {
  const adapter = normalizeAdapter(selection.adapter);
  const modelLabel = selection.modelOverride?.trim() || selection.modelClass;
  const model =
    modelLabel === 'default'
      ? undefined
      : adapter === 'claude-code'
      ? // A real claude model id (or a bare tier alias) is safe to pass as
        // `--model`; relay/plan labels are not, so those keep using the CLI's
        // own default instead of leaking a bogus flag.
        looksLikeClaudeModelId(modelLabel)
        ? modelLabel
        : undefined
      : modelLabel;
  // 思考深度也要覆盖「系统默认 CLI」这条无渠道路径，否则用户在 systemDefault
  // 下选的档位会静默丢失。这里只补思考深度这一个变量：该分支历史上不导出任何
  // env（tier 别名之外不注入模型），整条走 gatewayRouteEnv 会顺带带出
  // ANTHROPIC_MODEL 等，改变既有语义。
  const thinkingPlan = resolveThinkingPlan(
    {
      adapter,
      baseUrl: '',
      model,
      transport: 'cli',
      declaredLevels: declaredThinkingLevelsFor(model),
    },
    selection.thinkingLevel,
  );
  const env: Record<string, string> = thinkingPlan ? thinkingPlanEnv(thinkingPlan) : {};
  Object.assign(env, fastModeEnv({
    adapter,
    transport: 'cli',
    model,
    fastModeModels: selection.fastModeModels,
  }));
  return {
    selection: { ...selection, adapter },
    adapter,
    modelClass: selection.modelClass,
    model,
    providerId: selection.providerId,
    channelId: selection.channelId,
    transport: 'cli',
    mode: 'cli',
    label: `${runtimeAdapterLabel(adapter)} CLI · ${
      selection.systemDefault ? 'system default' : modelLabel
    }`,
    source,
    ...(Object.keys(env).length > 0 ? { env } : {}),
  };
}

function normalizeAdapter(value: unknown): RuntimeAdapterId {
  if (
    value === 'codex' ||
    value === 'gemini' ||
    value === 'kimi' ||
    value === 'deepseek-harness' ||
    value === 'zcode' ||
    value === 'grok' ||
    value === 'minimax'
  ) {
    return value;
  }
  return 'claude-code';
}

/**
 * 旧配置兼容：`claude-opus-5-5-medium` 这类带档位后缀的 modelOverride
 * 归一化为「基础模型 + thinkingLevel」。显式设置的 thinkingLevel 优先，
 * 后缀档位只作为缺省回填；下发时由 `--effort` 传档，不再拼回模型 id。
 */
function normalizeAgyGoogleAccountSelection(
  selection: GatewaySelection,
): GatewaySelection {
  const override = selection.modelOverride?.trim();
  if (!override) return selection;
  const { base, effort } = splitAgyModelId(override);
  if (!effort) return selection;
  return {
    ...selection,
    modelOverride: base,
    thinkingLevel: selection.thinkingLevel ?? effort,
  };
}
