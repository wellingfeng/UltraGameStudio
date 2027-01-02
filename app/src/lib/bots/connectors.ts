import type { BotConnectorId, BotEventSource } from './types';

export interface BotConnectorMeta {
  id: BotConnectorId;
  name: string;
  short: string;
  color: string;
  /** How people ask the bot through this connector. */
  howToAsk: string;
  /** Who the bot acts as there. */
  actsAs: string;
  /** Where requests travel. */
  goesThrough: string;
  /** Setup hint shown in the connector card. */
  setup: string;
  /** Extra configuration fields besides the short handle. */
  fields?: { key: string; label: string; placeholder?: string; secret?: boolean }[];
  /** Event source names this connector can produce. */
  eventSources: BotEventSource[];
}

export const BOT_CONNECTORS: readonly BotConnectorMeta[] = [
  {
    id: 'telegram',
    name: 'Telegram',
    short: 'T',
    color: '#229ED9',
    howToAsk: '私信 Bot，或在群组里 @机器人',
    actsAs: 'Bot 自身（独立的 Telegram 机器人）',
    goesThrough: '你的电脑或配对主机',
    setup: '使用 BotFather Token 连接现有机器人，或按引导新建一个。',
    fields: [{ key: 'token', label: 'BotFather Token', placeholder: '123456:ABC...', secret: true }],
    eventSources: ['telegram'],
  },
  {
    id: 'feishu',
    name: '飞书 / Lark',
    short: '飞',
    color: '#4C8DFF',
    howToAsk: '私信 Bot，或在群组里 @机器人',
    actsAs: 'Bot 自身（通过飞书或 Lark 应用）',
    goesThrough: '你的电脑或配对主机',
    setup: '填写应用 App ID / App Secret，并在 UGS「消息平台」中启用飞书连接。',
    fields: [
      { key: 'appId', label: 'App ID', placeholder: 'cli_xxxx' },
      { key: 'appSecret', label: 'App Secret', secret: true },
    ],
    eventSources: ['feishu'],
  },
  {
    id: 'imessage',
    name: 'iMessage',
    short: 'i',
    color: '#34C759',
    howToAsk: '通过 macOS「信息」向 Bot 发消息',
    actsAs: '你的 Messages 地址或独立的机器人地址',
    goesThrough: '运行 Bot 的 Mac',
    setup: '需要 macOS 上的「信息」访问权限。',
    fields: [{ key: 'address', label: 'Messages 地址', placeholder: '+86... 或邮箱' }],
    eventSources: ['imessage'],
  },
  {
    id: 'slack',
    name: 'Slack',
    short: 'S',
    color: '#611F69',
    howToAsk: '在频道 @机器人，或私信它',
    actsAs: 'Bot 自身（每个 Bot 独立的 Slack 应用）',
    goesThrough: '云端转发（需配置 Claude/UGS 云端或本地中继）',
    setup: '为 Bot 配置独立的 Slack 应用，填入 Bot Token 与签名密钥，并选择监听的频道。',
    fields: [
      { key: 'botToken', label: 'Bot Token', placeholder: 'xoxb-...', secret: true },
      { key: 'signingSecret', label: 'Signing Secret', secret: true },
      { key: 'channels', label: '监听频道', placeholder: '#help, #bugs' },
    ],
    eventSources: ['slack'],
  },
  {
    id: 'discord',
    name: 'Discord',
    short: 'D',
    color: '#5865F2',
    howToAsk: '在频道 @Orca / @Bot <handle>，或私信它',
    actsAs: '通过 Bot 自己的名称与头像回复',
    goesThrough: '云端转发或本地中继',
    setup: '填入 Discord Bot Token 与要监听的服务器/频道。',
    fields: [{ key: 'botToken', label: 'Bot Token', secret: true }],
    eventSources: ['discord'],
  },
  {
    id: 'github',
    name: 'GitHub',
    short: 'G',
    color: '#24292F',
    howToAsk: '在 issue 或 PR 中 @机器人',
    actsAs: 'Bot 在其被提问处回复；其他 GitHub 操作使用你的 git 登录',
    goesThrough: '云端转发或本地中继',
    setup: '填写监听仓库与 App/Token 凭据；也可把 GitHub 事件通过事件自动化接入。',
    fields: [
      { key: 'repos', label: '监听仓库', placeholder: 'owner/repo, owner/repo2' },
      { key: 'token', label: 'GitHub Token', placeholder: 'ghp_... / github_pat_...', secret: true },
    ],
    eventSources: ['github'],
  },
  {
    id: 'linear',
    name: 'Linear',
    short: 'L',
    color: '#5E6AD2',
    howToAsk: '在 issue 中 @Orca <handle>，或添加标签 bot:<handle>',
    actsAs: 'Bot 在其被提问处回复；其他 Linear 操作使用你的账号',
    goesThrough: '云端转发或本地中继',
    setup: '填写 Linear API Key、团队与 handle。',
    fields: [
      { key: 'teams', label: '团队', placeholder: 'ENG, DESIGN' },
      { key: 'apiKey', label: 'Linear API Key', secret: true },
    ],
    eventSources: ['linear'],
  },
  {
    id: 'google',
    name: 'Google',
    short: 'G',
    color: '#EA4335',
    howToAsk: '不是提问入口；可基于新邮件、日历事件触发自动化',
    actsAs: '以你的身份访问 Gmail、Calendar、Drive、Docs、Sheets',
    goesThrough: '你的电脑直连 Google',
    setup: '填写要访问的 Google 账号与授权范围（只读时不会发送邮件）。',
    fields: [{ key: 'account', label: 'Google 账号', placeholder: 'you@example.com' }],
    eventSources: ['google', 'calendar'],
  },
  {
    id: 'webhooks',
    name: 'Webhooks',
    short: 'W',
    color: '#8B5CF6',
    howToAsk: '由任何工具或脚本调用 Bot 的 webhook URL 触发自动化',
    actsAs: '无独立身份，只触发自动化',
    goesThrough: '云端转发或本地中继',
    setup: '生成回调地址并配置到你的工具里；事件自动化可用「立即运行」模拟调用。',
    fields: [{ key: 'route', label: '回调路径', placeholder: '/hooks/deploy' }, { key: 'secret', label: '签名密钥', secret: true }],
    eventSources: ['webhooks'],
  },
] as const;

export function connectorMeta(id: BotConnectorId): BotConnectorMeta | undefined {
  return BOT_CONNECTORS.find((connector) => connector.id === id);
}

export function connectorHowToAsk(meta: BotConnectorMeta, handle: string): string {
  const label = handle ? `@${handle}` : '机器人';
  return meta.howToAsk
    .replaceAll('@Orca <handle>', label)
    .replaceAll('@Bot <handle>', label)
    .replaceAll('<handle>', handle || 'handle')
    .replaceAll('@机器人', label)
    .replaceAll('@Bot', label);
}

export function defaultHandleForBot(name: string): string {
  const ascii = name
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
  return ascii || 'bot';
}
