/**
 * 快速模式（Fast）：同一模型的加速档，不是换一个更小的模型。
 *
 * 只登记有公开接口或本机目录证据的模型。没有证据的模型不显示开关，也不下发字段。
 *
 * - OpenAI / Codex：`service_tier: "fast"`。本机 Codex 0.172 `model/list`
 *   （2026-12-07）里，下列模型的 `serviceTiers` 名称是 Fast（目录 id 为
 *   `priority`），`additionalSpeedTiers` 含 `fast`。Codex 配置键是
 *   `service_tier = "fast"`，由 CLI 映射到目录档。
 *   https://developers.openai.com/api/docs/guides/fast-mode
 * - Anthropic：`speed: "fast"`。Claude Code 无头运行用 `--settings` 的
 *   `fastMode: true`。
 *   https://platform.claude.com/docs/en/build-with-claude/fast-mode
 */
import type { GatewaySelection } from '@/core/ir';
import { normalizeModelId } from '@/lib/thinkingLevels';

const OPENAI_FAST_IDS = [
  'gpt-6.2-sol',
  'gpt-6.2-astra',
  'gpt-6.1-terra',
  'gpt-6.1-sol',
  'gpt-6-astra',
  'gpt-6-sol',
  'gpt-6-luna',
  'gpt-5.6-sol',
  'gpt-5.6-terra',
  'gpt-5.6-luna',
  'gpt-5.5',
] as const;

/** 长 id 在前，避免 `claude-opus-5` 的前缀误吞 `claude-opus-5-5`。 */
const ANTHROPIC_FAST_IDS = [
  'claude-fable-5-2',
  'claude-fable-5.2',
  'claude-mythos-5-2',
  'claude-mythos-5.2',
  'claude-opus-5-5',
  'claude-opus-5.5',
  'claude-opus-5',
] as const;

export type FastModeWire =
  | 'codex-config'
  | 'openai-service-tier'
  | 'anthropic-speed'
  | 'claude-settings';

export interface FastModeSource {
  adapter: string;
  transport?: string;
  model?: string;
  fastModeModels?: readonly string[];
}

export function fastModelKey(model: string | undefined): string {
  return normalizeModelId(model).replace(/\./g, '-');
}

function listed(model: string | undefined, ids: readonly string[]): boolean {
  const key = fastModelKey(model);
  if (!key) return false;
  return ids.some((id) => {
    const base = fastModelKey(id);
    return key === base || new RegExp(`^${base}-\\d{4}`).test(key);
  });
}

export function isOpenAIFastModel(model: string | undefined): boolean {
  return listed(model, OPENAI_FAST_IDS);
}

export function isAnthropicFastModel(model: string | undefined): boolean {
  return listed(model, ANTHROPIC_FAST_IDS);
}

/**
 * 当前渠道真正能把快速模式送出去时，返回过线方式；否则返回 null（不显示开关）。
 */
export function fastModeWire(source: FastModeSource): FastModeWire | null {
  const transport = source.transport ?? 'cli';
  if (isOpenAIFastModel(source.model)) {
    if (transport === 'openai-compatible') return 'openai-service-tier';
    if (transport === 'cli' && source.adapter === 'codex') return 'codex-config';
    return null;
  }
  if (isAnthropicFastModel(source.model)) {
    if (transport === 'anthropic') return 'anthropic-speed';
    if (transport === 'cli' && source.adapter === 'claude-code') return 'claude-settings';
    return null;
  }
  return null;
}

export function fastModeIsOn(
  models: readonly string[] | undefined,
  model: string | undefined,
): boolean {
  const key = fastModelKey(model);
  if (!key) return false;
  return (models ?? []).some((id) => fastModelKey(id) === key);
}

export function toggleFastModeModel(
  models: readonly string[] | undefined,
  model: string,
  on: boolean,
): string[] {
  const key = fastModelKey(model);
  const kept = (models ?? []).filter((id) => fastModelKey(id) !== key);
  return on ? [...kept, model] : kept;
}

/** CLI 子进程只认这一个环境变量；HTTP 直连由适配器自己写请求体。 */
export function fastModeEnv(source: FastModeSource): Record<string, string> {
  const wire = fastModeWire(source);
  if (wire !== 'codex-config' && wire !== 'claude-settings') return {};
  if (!fastModeIsOn(source.fastModeModels, source.model)) return {};
  return { UGS_FAST_MODE: '1' };
}

/** OpenAI / Anthropic 直连请求体要合并的字段。不支持时返回 null。 */
export function fastModeHttpBody(
  source: FastModeSource,
): Record<string, unknown> | null {
  if (!fastModeIsOn(source.fastModeModels, source.model)) return null;
  const wire = fastModeWire(source);
  if (wire === 'openai-service-tier') return { service_tier: 'fast' };
  if (wire === 'anthropic-speed') return { speed: 'fast' };
  return null;
}

export function fastModeSourceFromSelection(
  selection: Pick<GatewaySelection, 'adapter' | 'fastModeModels'>,
  model: string | undefined,
  transport: string | undefined,
): FastModeSource {
  return {
    adapter: selection.adapter,
    transport,
    model,
    fastModeModels: selection.fastModeModels,
  };
}
