import { listGatewayProviders } from '@/lib/gatewayConfig';
import { normalizeGatewaySelection } from '@/lib/modelGateway/resolver';
import type { GatewaySelection } from '@/lib/modelGateway/types';
import {
  projectSettingsFromMetadata,
  type ProjectCodingChannelSettings,
  type ProjectSettings,
} from '@/lib/projectSettings';
import type { HistoryMetadata } from '@/store/history/types';

/**
 * Build the composer gateway selection pinned by the project's coding-channel
 * setting. Mirrors the composer's own channel+model pick (`providerSelection`
 * in AIDock): the concrete model id rides in both modelClass and modelOverride
 * so direct and CLI routes resolve the same model. Returns null when the
 * project follows the global setting or the pinned channel no longer exists.
 */
export function projectCodingGatewaySelection(
  settings: Pick<ProjectSettings, 'codingChannel'>,
): GatewaySelection | null {
  const coding: ProjectCodingChannelSettings | null = settings.codingChannel;
  if (!coding) return null;
  const provider = listGatewayProviders().find(
    (item) => item.id === coding.providerId,
  );
  if (!provider) return null;
  const channel =
    provider.channels.find(
      (item) =>
        (item.model ?? item.route.model ?? '').trim().toLowerCase() ===
        coding.model.toLowerCase(),
    ) ?? provider.channels[0];
  return normalizeGatewaySelection({
    adapter: provider.adapter,
    modelClass: coding.model,
    providerId: provider.id,
    channelId: channel?.id,
    modelOverride: coding.model,
    thinkingLevel: coding.thinkingLevel,
  });
}

export function projectCodingGatewaySelectionFromMetadata(
  metadata?: HistoryMetadata,
): GatewaySelection | null {
  return projectCodingGatewaySelection(projectSettingsFromMetadata(metadata));
}
