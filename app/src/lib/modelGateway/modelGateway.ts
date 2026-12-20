import { primeCliRuntime, resolveCliInvocation } from '@/lib/cliConfig';
import { aiEditViaCli, isTauri } from '@/lib/tauri';
import { canUseProviderDirectTransport } from '@/lib/apiConfig';
import {
  startActiveModelUsage,
  recordModelUsageForRoute,
  usageReportFromCliUsage,
} from '@/lib/usageMeter';
import { completeAnthropic } from './adapters/anthropic';
import { completeOpenAICompatible } from './adapters/openaiCompatible';
import {
  GEMINI_GOOGLE_ACCOUNT_ENV,
  mergeGatewaySelection,
  nodeGatewayOverride,
  resolveGatewayRoute,
} from './resolver';
import type {
  GatewaySelection,
  GatewayTextRequest,
  NodeGatewayOverride,
  ResolvedGatewayRoute,
} from './types';

export async function completeGatewayText(
  request: GatewayTextRequest,
): Promise<string> {
  if (request.forceCli && isTauri()) {
    return completeGatewayTextViaCli(request);
  }

  if (
    request.route.transport === 'anthropic' &&
    canUseProviderDirectTransport(request.route.apiKey, request.route.baseUrl)
  ) {
    try {
      return await completeDirectWithUsage(request, completeAnthropic);
    } catch (error) {
      if (!shouldFallbackDirectFetchToCli(error, request.route)) {
        throw error;
      }
      return completeGatewayTextViaCli(request);
    }
  }
  if (
    request.route.transport === 'openai-compatible' &&
    canUseProviderDirectTransport(request.route.apiKey, request.route.baseUrl)
  ) {
    try {
      return await completeDirectWithUsage(request, completeOpenAICompatible);
    } catch (error) {
      if (!shouldFallbackDirectFetchToCli(error, request.route)) {
        throw error;
      }
      return completeGatewayTextViaCli(request);
    }
  }

  return completeGatewayTextViaCli(request);
}

async function completeDirectWithUsage(
  request: GatewayTextRequest,
  complete: (request: GatewayTextRequest) => Promise<string>,
): Promise<string> {
  const activity = startActiveModelUsage(request.route, Date.now(), `${request.system}\n\n${request.userContent}`);
  try {
    const text = await complete({
      ...request,
      onDelta: (chunk) => {
        activity.onProgress(chunk, false);
        request.onDelta?.(chunk);
      },
      onUsage: (report) => {
        activity.onUsage(report);
        request.onUsage?.(report);
      },
    });
    if (!text.trim()) {
      throw new Error('模型返回了空内容（可能原因：上游鉴权失败、模型不可用、响应被过滤或请求被拦截）。');
    }
    const { report, ...options } = activity.completed(text);
    recordModelUsageForRoute(request.route, report, {
      ...options,
      singleRequest: true,
      context: request.usageContext,
    });
    return text;
  } finally {
    activity.finish();
  }
}

async function completeGatewayTextViaCli(
  request: GatewayTextRequest,
): Promise<string> {
  if (!isTauri()) {
    throw new Error(
      request.route.transport === 'simulator'
        ? 'SIMULATOR_ONLY'
        : 'NO_MODEL_GATEWAY_BACKEND',
    );
  }

  const cli = await resolveCliForRoute(request.route);
  const prompt = `${request.system}\n\n${request.userContent}`;
  const activity = startActiveModelUsage(request.route, Date.now(), prompt);
  try {
    const text = await aiEditViaCli(prompt, request.route.adapter, {
      permission: request.permission ?? 'full',
      cwd: request.cwd,
      model: request.route.model,
      cliCommand: cli.command,
      // Inject the channel's credentials (e.g. a Codex relay key/base url) so the
      // local CLI targets the selected provider. See gatewayRouteEnv (cli branch).
      env: request.route.env,
      timeoutSeconds: request.timeoutSeconds,
      idleTimeoutSeconds: request.idleTimeoutSeconds,
      runId: request.runId,
      skillTools: request.skillTools,
      signal: request.signal,
      onTool: request.onToolEvent,
      onProgress: (chunk) => activity.onProgress(chunk),
      onUsage: (rawUsage) => {
        const report = usageReportFromCliUsage(rawUsage);
        if (!report) return;
        activity.onUsage(report);
        request.onUsage?.(report);
      },
    });
    const { report, ...options } = activity.completed(text);
    recordModelUsageForRoute(request.route, report, { ...options, context: request.usageContext });
    return text;
  } finally {
    activity.finish();
  }
}

function shouldFallbackDirectFetchToCli(
  error: unknown,
  route: ResolvedGatewayRoute,
): boolean {
  if (!isTauri()) return false;
  if (route.transport !== 'anthropic' && route.transport !== 'openai-compatible') {
    return false;
  }
  if (!route.apiKey && !route.baseUrl) return false;
  if (error instanceof TypeError) return true;
  const message = error instanceof Error ? error.message : String(error);
  return (
    message === 'Failed to fetch' ||
    message.includes('NetworkError') ||
    message.includes('Load failed') ||
    /protocol_not_supported|does not support chat completions|不支持\s+chat completions/i.test(
      message,
    )
  );
}

export { nodeGatewayOverride };

export function applyGatewayOverride(
  selection: GatewaySelection,
  override?: NodeGatewayOverride,
): GatewaySelection {
  return mergeGatewaySelection(selection, override);
}

export function resolveDirectGatewayRoute(
  selection: GatewaySelection,
): ResolvedGatewayRoute | null {
  const route = resolveGatewayRoute(selectionWorkflow(selection));
  if (
    (route.transport === 'anthropic' ||
      route.transport === 'openai-compatible') &&
    canUseProviderDirectTransport(route.apiKey, route.baseUrl)
  ) {
    return route;
  }
  return null;
}

/**
 * Alias kept for readability at review call sites: resolves a route for an
 * EXPLICIT selection (e.g. the memory-review model pin) rather than the
 * current global active selection. Same direct/CLI split as the base
 * function; `resolveCliGatewayRoute(selection)` already takes an explicit
 * selection so only the direct variant is mirrored here.
 */
export const resolveDirectGatewayRouteForSelection = resolveDirectGatewayRoute;

export async function resolveCliGatewayRoute(
  selection: GatewaySelection,
  requireAvailable = false,
): Promise<ResolvedGatewayRoute & { cliCommand: string }> {
  const route = resolveGatewayRoute(selectionWorkflow(selection));
  const cli = await resolveCliForRoute(route);
  if (requireAvailable && cli.status !== 'ready') {
    throw new Error('没有可用的编程命令行模型。');
  }
  return { ...route, cliCommand: cli.command };
}

async function resolveCliForRoute(route: ResolvedGatewayRoute) {
  if (route.env?.[GEMINI_GOOGLE_ACCOUNT_ENV] === '1') {
    // The desktop launcher resolves agy independently of the API Gemini CLI.
    return { command: 'agy', status: 'ready' as const };
  }
  if (route.channelId) {
    const runtime = await primeCliRuntime();
    const candidate = runtime.candidates.find(
      (item) =>
        item.id === route.channelId &&
        item.adapter === route.adapter &&
        item.status === 'available',
    );
    if (candidate) {
      return {
        adapter: route.adapter,
        command: candidate.path ?? candidate.command,
        status: 'ready' as const,
        source: candidate.source,
        candidate,
      };
    }
  }

  const cli = await resolveCliInvocation(route.adapter);
  if (cli.status === 'invalid') {
    throw new Error(cli.error ?? 'CLI 路径不可用，请重新选择。');
  }
  return cli;
}

function selectionWorkflow(selection: GatewaySelection) {
  return {
    version: 1,
    meta: {
      adapter: selection.adapter,
      gateway: { defaults: selection },
    },
    nodes: [],
    edges: [],
  };
}
