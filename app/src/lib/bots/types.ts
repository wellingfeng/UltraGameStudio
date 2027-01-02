/**
 * UGS Bots domain model.
 *
 * A bot is a named persona with a Markdown soul, Markdown memory, skills,
 * connectors, automations and a list of work items. Bots run on the local UGS
 * agent runtime, reusing the normal session/history engine.
 */

export type BotTemplateCategory =
  | 'coding'
  | 'releases'
  | 'support'
  | 'planning'
  | 'ops'
  | 'personal';

export type BotConnectorId =
  | 'telegram'
  | 'feishu'
  | 'imessage'
  | 'slack'
  | 'discord'
  | 'github'
  | 'linear'
  | 'google'
  | 'webhooks';

export type BotEventSource =
  | 'github'
  | 'linear'
  | 'slack'
  | 'discord'
  | 'telegram'
  | 'feishu'
  | 'imessage'
  | 'google'
  | 'calendar'
  | 'webhooks';

export type BotAutomationKind = 'schedule' | 'event';

export interface BotAutomation {
  id: string;
  kind: BotAutomationKind;
  name: string;
  enabled: boolean;
  prompt: string;
  /** Schedule fields (five-field cron). */
  cron?: string;
  when?: string;
  what?: string;
  /** Event fields. */
  source?: BotEventSource;
  event?: string;
  lastRunAt?: number;
  lastError?: string;
  updatedAt: number;
}

export type BotItemStatus =
  | 'needs_you'
  | 'in_progress'
  | 'waiting'
  | 'planned'
  | 'closed';

export interface BotItem {
  id: string;
  title: string;
  detail?: string;
  status: BotItemStatus;
  source?: string;
  workspaceId?: string;
  sessionId?: string;
  automationId?: string;
  createdAt: number;
  updatedAt: number;
}

export interface BotChat {
  id: string;
  title: string;
  kind: 'home' | 'chat';
  sessionId: string;
  createdAt: number;
  updatedAt: number;
}

export interface BotConnectorConfig {
  id: BotConnectorId;
  enabled: boolean;
  handle: string;
  /** Extra connector-specific values (token, channel, repo, label, ...). */
  fields?: Record<string, string>;
  addedAt: number;
}

export interface BotSettings {
  useWorkerAgents: boolean;
  trackItems: boolean;
}

export interface Bot {
  id: string;
  name: string;
  purpose: string;
  mascot: string;
  templateId?: string;
  workspaceId?: string;
  soul: string;
  memory: string;
  skills: string[];
  connectors: BotConnectorConfig[];
  automations: BotAutomation[];
  items: BotItem[];
  chats: BotChat[];
  homeChatId: string;
  settings: BotSettings;
  enabled: boolean;
  pinned?: boolean;
  createdAt: number;
  updatedAt: number;
  lastRunAt?: number;
  lastError?: string;
}

export interface BotTemplateSchedule {
  id: string;
  when: string;
  what: string;
  cron: string;
  prompt: string;
}

export interface BotTemplateEvent {
  id: string;
  name: string;
  source: BotEventSource;
  event: string;
  prompt: string;
}

export interface BotTemplate {
  id: string;
  category: BotTemplateCategory;
  name: string;
  line: string;
  firstChat: string;
  mascot: string;
  watches: string;
  does: string;
  reports: string;
  connectors: readonly BotConnectorId[];
  schedules: readonly BotTemplateSchedule[];
  events: readonly BotTemplateEvent[];
  skills: readonly string[];
  needsSetup?: string;
  example: readonly [string, string];
}

export interface BotsState {
  version: 1;
  enabled: boolean;
  useWorkerAgents: boolean;
  trackItems: boolean;
  bots: Bot[];
  folders: BotFolder[];
  selectedBotId?: string;
  activeChatByBot: Record<string, string>;
  updatedAt: number;
}

export interface BotFolder {
  id: string;
  name: string;
  icon?: string;
  botIds: string[];
}

export interface CreateBotInput {
  name: string;
  purpose: string;
  mascot?: string;
  workspaceId?: string;
  templateId?: string;
}
