import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Check,
  Clock,
  Loader2,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Send,
  Trash2,
  X,
} from 'lucide-react';
import { historyStore } from '@/store/history/store';
import { getAiEditViewSource } from '@/store/channelRegistry';
import { sessionLiveStatus, useStore } from '@/store/useStore';
import type { Message } from '@/store/types';
import { botSessionId, templateForBot } from '@/lib/bots/store';
import {
  addBotAutomation,
  addBotConnector,
  appendBotMemory,
  botMarkdownFiles,
  createBotChat,
  removeBotAutomation,
  removeBotConnector,
  removeBotItem,
  itemStatusLabel,
  updateBot,
  updateBotAutomation,
  updateBotConnector,
  updateBotItem,
  updateBotSettings,
} from '@/lib/bots/store';
import {
  BOT_CONNECTORS,
  connectorHowToAsk,
  connectorMeta,
  defaultHandleForBot,
} from '@/lib/bots/connectors';
import { describeBotAutomation, eventSourceLabel, nextBotScheduleRun } from '@/lib/bots/automations';
import { extractBotMemory, stripBotPromptContext } from '@/lib/bots/prompt';
import { runBotAutomation, runBotTurn } from '@/lib/bots/runner';
import { templateCategoryName } from '@/lib/bots/templates';
import {
  type Bot,
  type BotAutomation,
  type BotAutomationKind,
  type BotEventSource,
  type BotItem,
  type BotItemStatus,
} from '@/lib/bots/types';
import MessageContent from '@/components/ai/MessageContent';

const inputClass =
  'w-full rounded-md border border-border bg-bg px-3 py-2 text-sm text-fg outline-none focus:border-accent placeholder:text-fg-faint';
const buttonClass =
  'inline-flex items-center justify-center gap-1.5 rounded-md border border-border bg-panel-2 px-3 py-1.5 text-xs text-fg-dim hover:border-accent hover:text-fg disabled:cursor-not-allowed disabled:opacity-50';
const primaryButtonClass =
  'inline-flex items-center justify-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-white hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50';
const dangerButtonClass =
  'inline-flex items-center justify-center gap-1.5 rounded-md border border-status-error/40 bg-status-error/10 px-3 py-1.5 text-xs text-status-error hover:border-status-error disabled:cursor-not-allowed disabled:opacity-50';

function timeLabel(timestamp: number): string {
  return new Date(timestamp).toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function BotChatTab({
  bot,
  chatId,
  onSelectChat,
}: {
  bot: Bot;
  chatId: string;
  onSelectChat: (chatId: string) => void;
}) {
  const workspaces = useStore((s) => s.workspaces);
  const activeWorkspaceId = useStore((s) => s.activeWorkspaceId);
  const [messages, setMessages] = useState<Message[]>([]);
  const [live, setLive] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [input, setInput] = useState('');
  const scroller = useRef<HTMLDivElement>(null);
  const template = templateForBot(bot);
  const workspaceId =
    bot.workspaceId && workspaces.some((workspace) => workspace.id === bot.workspaceId)
      ? bot.workspaceId
      : activeWorkspaceId && workspaces.some((workspace) => workspace.id === activeWorkspaceId)
        ? activeWorkspaceId
        : workspaces[0]?.id;
  const chat = bot.chats.find((entry) => entry.id === chatId) ?? bot.chats[0];
  const sessionId = chat?.sessionId ?? botSessionId(bot.id, chatId);

  useEffect(() => {
    let cancelled = false;
    let loading = false;
    const refresh = async () => {
      if (loading || !workspaceId) return;
      loading = true;
      try {
        const source = getAiEditViewSource(workspaceId, sessionId);
        const record = source ? null : await historyStore.getSession(workspaceId, sessionId);
        if (cancelled) return;
        setMessages(source?.messages ?? record?.messages ?? []);
        setLive(Boolean(sessionLiveStatus({ workspaceId, sessionId }, useStore.getState())));
      } catch (reason) {
        if (!cancelled) setError(String(reason));
      } finally {
        loading = false;
      }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 800);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [workspaceId, sessionId]);

  useEffect(() => {
    if (scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
  }, [messages, busy]);

  const visible = useMemo(
    () =>
      messages
        .filter((message) => !message.localOnly)
        .map((message) => {
          const raw = message.role === 'user' ? stripBotPromptContext(message.text) : message.text;
          const text = message.role === 'assistant' ? extractBotMemory(raw).text : raw;
          return { ...message, text };
        })
        .filter((message) => message.text.trim().length > 0),
    [messages],
  );

  const send = async (text = input) => {
    const trimmed = text.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    setError('');
    setInput('');
    try {
      await runBotTurn(bot.id, trimmed, { chatId: chatId || bot.homeChatId, reason: 'chat' });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  const startTemplate = () => {
    if (!template) return;
    void send(`请按模板说明开始工作：${template.firstChat}`);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-ugs-bot-chat>
      <div className="mb-2 flex shrink-0 flex-wrap items-center gap-1.5">
        {bot.chats.map((entry) => (
          <button
            key={entry.id}
            type="button"
            onClick={() => onSelectChat(entry.id)}
            className={`rounded-md border px-2.5 py-1 text-xs ${
              entry.id === chatId
                ? 'border-accent/60 bg-panel-2 text-fg'
                : 'border-border text-fg-dim hover:text-fg'
            }`}
          >
            {entry.title}
          </button>
        ))}
        <button
          type="button"
          className={buttonClass}
          onClick={() => {
            const created = createBotChat(bot.id, `对话 ${bot.chats.length + 1}`);
            if (created) onSelectChat(created.id);
          }}
        >
          <Plus size={12} />新对话
        </button>
      </div>
      <div
        ref={scroller}
        className="min-h-0 flex-1 space-y-4 overflow-y-auto rounded-lg border border-border-soft bg-bg/40 p-4"
      >
        {visible.length === 0 && (
          <div className="space-y-3 text-sm text-fg-dim">
            <p className="text-fg">
              你好，我是 <span className="font-medium text-fg">{bot.name}</span>。{bot.purpose}
            </p>
            {template ? (
              <div className="rounded-lg border border-border-soft bg-panel/40 p-3">
                <p className="mb-2 text-xs text-fg-faint">模板首次对话说明</p>
                <p>{template.firstChat}</p>
                <div className="mt-3 grid gap-1.5 text-xs text-fg-faint">
                  <span>关注：{template.watches}</span>
                  <span>做法：{template.does}</span>
                  <span>汇报：{template.reports}</span>
                </div>
                <button type="button" className={`${primaryButtonClass} mt-3`} onClick={startTemplate} disabled={busy}>
                  按模板开始
                </button>
              </div>
            ) : (
              <p className="text-xs text-fg-faint">
                在下方输入第一个任务。你也可以在「记忆」里编辑它的人设和长期记忆。
              </p>
            )}
            {template && (
              <div className="rounded-lg border border-dashed border-border-soft p-3 text-xs text-fg-faint">
                <p className="mb-1 font-medium text-fg-dim">输出示例</p>
                <p>{template.example[0]}</p>
                <p className="mt-1">{template.example[1]}</p>
              </div>
            )}
          </div>
        )}
        {visible.map((message) => (
          <div
            key={message.id}
            className={`flex ${message.role === 'user' ? 'justify-end' : 'justify-start'}`}
          >
            <div
              className={`max-w-[88%] rounded-xl border px-3.5 py-2.5 text-sm ${
                message.role === 'user'
                  ? 'border-accent/30 bg-accent/10 text-fg'
                  : 'border-border-soft bg-panel/60 text-fg'
              }`}
            >
              <div className="mb-1 flex items-center gap-2 text-[11px] text-fg-faint">
                <span>{message.role === 'user' ? '你' : bot.name}</span>
                <span>{timeLabel(message.createdAt)}</span>
              </div>
              {message.role === 'assistant' ? (
                <MessageContent
                  text={message.text}
                  streaming={live && message.id === visible[visible.length - 1]?.id}
                  showActions
                />
              ) : (
                <p className="whitespace-pre-wrap">{message.text}</p>
              )}
            </div>
          </div>
        ))}
      </div>
      {error && (
        <p role="alert" className="mt-2 shrink-0 text-xs text-status-error">
          运行失败：{error}
        </p>
      )}
      <div className="mt-3 flex shrink-0 items-end gap-2">
        <textarea
          aria-label="给 Bot 发消息"
          value={input}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              void send();
            }
          }}
          rows={2}
          placeholder={`给 ${bot.name} 发消息…（Enter 发送，Shift+Enter 换行）`}
          className={`${inputClass} min-h-[64px] flex-1 resize-none`}
        />
        <button
          type="button"
          className={`${primaryButtonClass} h-[64px] px-4`}
          onClick={() => void send()}
          disabled={busy || !input.trim()}
          aria-label="发送给 Bot"
        >
          {busy || live ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
          {busy || live ? '运行中' : '发送'}
        </button>
      </div>
      {!workspaceId && (
        <p className="mt-2 text-xs text-status-error">
          当前没有可用项目。请先在左侧选择一个项目，或在这个 Bot 的设置里指定项目。
        </p>
      )}
      {template?.needsSetup && (
        <p className="mt-2 text-xs text-fg-faint">提示：{template.needsSetup}</p>
      )}
    </div>
  );
}

const ITEM_GROUPS: { status: BotItemStatus; title: string; hint: string }[] = [
  { status: 'needs_you', title: '需要你', hint: '等待你回答、批准或处理的请求' },
  { status: 'in_progress', title: '进行中', hint: 'Bot 正在运行的任务' },
  { status: 'waiting', title: '等待中', hint: '等待 CI、评审或外部条件' },
  { status: 'planned', title: '计划中', hint: '已经排期但尚未开始' },
  { status: 'closed', title: '已关闭', hint: '最近完成或关闭的事项' },
];

export function BotHomeTab({
  bot,
  onOpenTab,
  onOpenChat,
}: {
  bot: Bot;
  onOpenTab: (tab: 'automations' | 'connectors') => void;
  onOpenChat: () => void;
}) {
  const now = new Date();
  const itemsByStatus = (status: BotItemStatus): BotItem[] =>
    bot.items.filter((item) => item.status === status);
  return (
    <div className="min-h-0 flex-1 space-y-5 overflow-y-auto pr-1" data-ugs-bot-home>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {ITEM_GROUPS.slice(0, 4).map((group) => (
          <div key={group.status} className="rounded-lg border border-border-soft bg-panel/40 p-3">
            <p className="text-[11px] text-fg-faint">{group.title}</p>
            <p className="mt-1 text-xl font-semibold text-fg">{itemsByStatus(group.status).length}</p>
          </div>
        ))}
      </div>
      {ITEM_GROUPS.map((group) => {
        const items = itemsByStatus(group.status);
        if (items.length === 0) return null;
        return (
          <section key={group.status}>
            <div className="mb-2 flex items-baseline gap-2">
              <h3 className="text-sm font-medium text-fg">{group.title}</h3>
              <span className="text-[11px] text-fg-faint">{group.hint}</span>
            </div>
            <div className="space-y-2">
              {items.map((item) => (
                <article
                  key={item.id}
                  className="rounded-lg border border-border-soft bg-panel/30 p-3"
                  data-ugs-bot-item={item.status}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-sm text-fg">{item.title}</p>
                      {item.detail && (
                        <p className="mt-1 line-clamp-3 whitespace-pre-wrap text-xs text-fg-dim">
                          {item.detail}
                        </p>
                      )}
                      <p className="mt-1.5 text-[11px] text-fg-faint">
                        {itemStatusLabel(item.status)} · {timeLabel(item.updatedAt)}
                        {item.source ? ` · ${item.source}` : ''}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {item.status === 'needs_you' && (
                        <button type="button" className={primaryButtonClass} onClick={onOpenChat}>
                          在对话中回复
                        </button>
                      )}
                      {item.status !== 'closed' && (
                        <button
                          type="button"
                          className={buttonClass}
                          onClick={() => updateBotItem(bot.id, item.id, { status: 'closed' })}
                          title="标记完成"
                          aria-label={`标记完成：${item.title}`}
                        >
                          <Check size={12} />
                        </button>
                      )}
                      <button
                        type="button"
                        className={buttonClass}
                        onClick={() => removeBotItem(bot.id, item.id)}
                        title="删除事项"
                        aria-label={`删除事项：${item.title}`}
                      >
                        <X size={12} />
                      </button>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          </section>
        );
      })}
      {bot.items.length === 0 && (
        <div className="rounded-lg border border-dashed border-border-soft p-4 text-sm text-fg-dim">
          <p>还没有待办或问题。</p>
          <p className="mt-1 text-xs text-fg-faint">
            Bot 运行定时或事件自动化时会在这里生成事项；当它需要你回答或批准时，会进入「需要你」。
          </p>
        </div>
      )}
      <section>
        <div className="mb-2 flex items-center justify-between">
          <h3 className="text-sm font-medium text-fg">自动化</h3>
          <button type="button" className={buttonClass} onClick={() => onOpenTab('automations')}>
            管理自动化
          </button>
        </div>
        {bot.automations.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border-soft p-3 text-xs text-fg-faint">
            还没有自动化。你可以让 Bot 定时汇报，或在事件发生时自动运行。
          </p>
        ) : (
          <div className="space-y-1.5">
            {bot.automations.map((automation) => {
              const next =
                automation.enabled && automation.kind === 'schedule'
                  ? nextBotScheduleRun(automation, now)
                  : null;
              return (
                <div
                  key={automation.id}
                  className="flex items-center justify-between gap-3 rounded-lg border border-border-soft bg-panel/30 px-3 py-2 text-xs"
                >
                  <div className="min-w-0">
                    <p className="truncate text-fg">{automation.name}</p>
                    <p className="mt-0.5 truncate text-fg-faint">
                      {describeBotAutomation(automation)}
                      {next ? ` · 下次 ${timeLabel(next.getTime())}` : ''}
                    </p>
                  </div>
                  <span className={`shrink-0 ${automation.enabled ? 'text-status-success' : 'text-fg-faint'}`}>
                    {automation.enabled ? '已启用' : '未启用'}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </section>
      <section>
        <div className="mb-2 flex items-center justify-between">
          <h3 className="text-sm font-medium text-fg">连接器</h3>
          <button type="button" className={buttonClass} onClick={() => onOpenTab('connectors')}>
            管理连接器
          </button>
        </div>
        {bot.connectors.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border-soft p-3 text-xs text-fg-faint">
            还没有连接器。添加 Slack、飞书、GitHub、Linear 或 Webhooks，让 Bot 在你工作的地方接收请求。
          </p>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {bot.connectors.map((connector) => {
              const meta = connectorMeta(connector.id);
              return (
                <span
                  key={connector.id}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs ${
                    connector.enabled
                      ? 'border-status-success/40 text-fg'
                      : 'border-border-soft text-fg-faint'
                  }`}
                >
                  <span
                    className="flex h-4 w-4 items-center justify-center rounded text-[9px] font-semibold text-white"
                    style={{ background: meta?.color ?? '#555' }}
                  >
                    {meta?.short ?? '?'}
                  </span>
                  {meta?.name ?? connector.id}
                </span>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}

export function BotConnectorsTab({ bot }: { bot: Bot }) {
  const [adding, setAdding] = useState(false);
  const available = BOT_CONNECTORS.filter(
    (meta) => !bot.connectors.some((connector) => connector.id === meta.id),
  );
  return (
    <div className="min-h-0 flex-1 space-y-4 overflow-y-auto pr-1" data-ugs-bot-connectors>
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-medium text-fg">连接器</h3>
          <p className="mt-1 text-xs text-fg-faint">
            连接器决定别人在哪里向 Bot 提问，以及哪些事件可以启动自动化。配置保存在本机；云转发连接器需要接入对应平台凭据。
          </p>
        </div>
        <button type="button" className={primaryButtonClass} onClick={() => setAdding((value) => !value)}>
          <Plus size={12} />
          {adding ? '收起' : '添加连接器'}
        </button>
      </div>
      {adding && (
        <div className="grid gap-2 rounded-lg border border-border-soft bg-panel/40 p-3 sm:grid-cols-2 lg:grid-cols-3">
          {available.length === 0 && <p className="text-xs text-fg-faint">全部连接器都已添加。</p>}
          {available.map((meta) => (
            <button
              key={meta.id}
              type="button"
              className="flex items-center gap-2.5 rounded-lg border border-border-soft bg-bg/50 p-2.5 text-left hover:border-accent"
              onClick={() => {
                addBotConnector(bot.id, meta.id, { handle: defaultHandleForBot(bot.name) });
                setAdding(false);
              }}
            >
              <span
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-xs font-semibold text-white"
                style={{ background: meta.color }}
              >
                {meta.short}
              </span>
              <span className="min-w-0">
                <span className="block text-sm text-fg">{meta.name}</span>
                <span className="block truncate text-[11px] text-fg-faint">{meta.howToAsk}</span>
              </span>
            </button>
          ))}
        </div>
      )}
      {bot.connectors.length === 0 && !adding && (
        <div className="rounded-lg border border-dashed border-border-soft p-4 text-sm text-fg-dim">
          这个 Bot 还没有连接器。添加一个后，可以看到别人如何向它提问，并配置监听频道、仓库或凭据。
        </div>
      )}
      <div className="space-y-3">
        {bot.connectors.map((connector) => {
          const meta = connectorMeta(connector.id);
          if (!meta) return null;
          const howToAsk = connectorHowToAsk(meta, connector.handle);
          return (
            <article key={connector.id} className="rounded-lg border border-border-soft bg-panel/30 p-4">
              <div className="flex flex-wrap items-center gap-3">
                <span
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-sm font-semibold text-white"
                  style={{ background: meta.color }}
                >
                  {meta.short}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-fg">{meta.name}</p>
                  <p className="mt-0.5 text-xs text-fg-dim">
                    <span className="text-fg-faint">如何提问：</span>
                    {howToAsk}
                  </p>
                </div>
                <label className="flex items-center gap-2 text-xs text-fg-dim">
                  <input
                    type="checkbox"
                    checked={connector.enabled}
                    onChange={(event) =>
                      updateBotConnector(bot.id, connector.id, { enabled: event.target.checked })
                    }
                  />
                  启用
                </label>
                <button
                  type="button"
                  className={buttonClass}
                  onClick={() => removeBotConnector(bot.id, connector.id)}
                  aria-label={`移除连接器：${meta.name}`}
                >
                  <Trash2 size={12} />
                </button>
              </div>
              <dl className="mt-3 grid gap-1.5 text-xs text-fg-faint sm:grid-cols-2">
                <div>
                  <dt className="inline text-fg-dim">身份：</dt>
                  <dd className="inline">{meta.actsAs}</dd>
                </div>
                <div>
                  <dt className="inline text-fg-dim">链路：</dt>
                  <dd className="inline">{meta.goesThrough}</dd>
                </div>
              </dl>
              <p className="mt-2 text-xs text-fg-faint">{meta.setup}</p>
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <label className="block text-xs text-fg-dim">
                  短名 / handle
                  <input
                    className={`${inputClass} mt-1 text-xs`}
                    value={connector.handle}
                    onChange={(event) =>
                      updateBotConnector(bot.id, connector.id, { handle: event.target.value })
                    }
                    placeholder="scout"
                  />
                </label>
                {(meta.fields ?? []).map((field) => (
                  <label key={field.key} className="block text-xs text-fg-dim">
                    {field.label}
                    <input
                      type={field.secret ? 'password' : 'text'}
                      className={`${inputClass} mt-1 text-xs`}
                      value={connector.fields?.[field.key] ?? ''}
                      onChange={(event) =>
                        updateBotConnector(bot.id, connector.id, {
                          fields: { ...(connector.fields ?? {}), [field.key]: event.target.value },
                        })
                      }
                      placeholder={field.placeholder}
                      autoComplete="off"
                    />
                  </label>
                ))}
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
}

const EVENT_SOURCES: BotEventSource[] = [
  'github',
  'linear',
  'slack',
  'webhooks',
  'google',
  'calendar',
  'discord',
  'telegram',
  'feishu',
  'imessage',
];

export function BotAutomationsTab({ bot }: { bot: Bot }) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [adding, setAdding] = useState(false);
  const [kind, setKind] = useState<BotAutomationKind>('schedule');
  const [name, setName] = useState('');
  const [cron, setCron] = useState('0 9 * * 1-5');
  const [when, setWhen] = useState('工作日 9:00');
  const [source, setSource] = useState<BotEventSource>('github');
  const [event, setEvent] = useState('issue_opened');
  const [prompt, setPrompt] = useState('');
  const [enabled, setEnabled] = useState(false);

  const runNow = async (automation: BotAutomation) => {
    setBusyId(automation.id);
    setError('');
    try {
      await runBotAutomation(bot.id, automation.id);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusyId(null);
    }
  };

  const create = () => {
    const title = name.trim() || prompt.trim().slice(0, 24) || '未命名自动化';
    if (!prompt.trim()) {
      setError('请填写自动化要执行的指令。');
      return;
    }
    if (kind === 'schedule' && !cron.trim()) {
      setError('请填写 Cron 表达式。');
      return;
    }
    addBotAutomation(bot.id, {
      kind,
      name: title,
      enabled,
      prompt: prompt.trim(),
      ...(kind === 'schedule'
        ? { cron: cron.trim(), when: when.trim() || cron.trim() }
        : { source, event: event.trim() || 'call' }),
    });
    setName('');
    setPrompt('');
    setAdding(false);
    setError('');
  };

  return (
    <div className="min-h-0 flex-1 space-y-4 overflow-y-auto pr-1" data-ugs-bot-automations>
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-medium text-fg">自动化</h3>
          <p className="mt-1 text-xs text-fg-faint">
            定时自动化会按 Cron 在本机运行；事件自动化在对应连接器或集成触发事件时运行。模板自带的自动化默认关闭。
          </p>
        </div>
        <button type="button" className={primaryButtonClass} onClick={() => setAdding((value) => !value)}>
          <Plus size={12} />
          {adding ? '收起' : '新建自动化'}
        </button>
      </div>
      {adding && (
        <div className="space-y-3 rounded-lg border border-border-soft bg-panel/40 p-4">
          <div className="flex gap-2">
            {(['schedule', 'event'] as const).map((option) => (
              <button
                key={option}
                type="button"
                className={`rounded-md border px-3 py-1.5 text-xs ${
                  kind === option ? 'border-accent bg-panel-2 text-fg' : 'border-border text-fg-dim'
                }`}
                onClick={() => setKind(option)}
              >
                {option === 'schedule' ? '定时' : '事件'}
              </button>
            ))}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-xs text-fg-dim">
              名称
              <input className={`${inputClass} mt-1 text-xs`} value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：每天站会摘要" />
            </label>
            {kind === 'schedule' ? (
              <>
                <label className="block text-xs text-fg-dim">
                  Cron 表达式
                  <input className={`${inputClass} mt-1 text-xs`} value={cron} onChange={(e) => setCron(e.target.value)} placeholder="0 9 * * 1-5" />
                </label>
                <label className="block text-xs text-fg-dim">
                  时间说明
                  <input className={`${inputClass} mt-1 text-xs`} value={when} onChange={(e) => setWhen(e.target.value)} placeholder="工作日 9:00" />
                </label>
              </>
            ) : (
              <>
                <label className="block text-xs text-fg-dim">
                  事件来源
                  <select className={`${inputClass} mt-1 text-xs`} value={source} onChange={(e) => setSource(e.target.value as BotEventSource)}>
                    {EVENT_SOURCES.map((item) => (
                      <option key={item} value={item}>{eventSourceLabel(item)}</option>
                    ))}
                  </select>
                </label>
                <label className="block text-xs text-fg-dim">
                  事件名
                  <input className={`${inputClass} mt-1 text-xs`} value={event} onChange={(e) => setEvent(e.target.value)} placeholder="issue_opened / review_requested / call" />
                </label>
              </>
            )}
          </div>
          <label className="block text-xs text-fg-dim">
            执行指令
            <textarea className={`${inputClass} mt-1 min-h-[72px] resize-y text-xs`} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="Bot 每次运行时收到的任务描述" />
          </label>
          <label className="flex items-center gap-2 text-xs text-fg-dim">
            <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
            创建后立即启用
          </label>
          <div className="flex gap-2">
            <button type="button" className={primaryButtonClass} onClick={create}>创建</button>
            <button type="button" className={buttonClass} onClick={() => setAdding(false)}>取消</button>
          </div>
        </div>
      )}
      {error && <p role="alert" className="text-xs text-status-error">{error}</p>}
      {bot.automations.length === 0 && !adding && (
        <div className="rounded-lg border border-dashed border-border-soft p-4 text-sm text-fg-dim">
          还没有自动化。你可以让 Bot 定时汇报，或在事件发生时自动运行。
        </div>
      )}
      <div className="space-y-2.5">
        {bot.automations.map((automation) => {
          const next =
            automation.enabled && automation.kind === 'schedule'
              ? nextBotScheduleRun(automation, new Date())
              : null;
          return (
            <article key={automation.id} className="rounded-lg border border-border-soft bg-panel/30 p-3.5">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-fg">{automation.name}</p>
                  <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-fg-faint">
                    <span className="rounded-full border border-border-soft px-2 py-0.5">
                      {automation.kind === 'schedule' ? '定时' : '事件'}
                    </span>
                    <span>{describeBotAutomation(automation)}</span>
                    {next && <span>下次：{timeLabel(next.getTime())}</span>}
                    {automation.lastRunAt && <span>上次：{timeLabel(automation.lastRunAt)}</span>}
                  </p>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    className={buttonClass}
                    onClick={() =>
                      updateBotAutomation(bot.id, automation.id, { enabled: !automation.enabled })
                    }
                    aria-pressed={automation.enabled}
                  >
                    {automation.enabled ? <Pause size={12} /> : <Play size={12} />}
                    {automation.enabled ? '停用' : '启用'}
                  </button>
                  <button
                    type="button"
                    className={buttonClass}
                    onClick={() => void runNow(automation)}
                    disabled={busyId === automation.id}
                  >
                    {busyId === automation.id ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
                    立即运行
                  </button>
                  <button
                    type="button"
                    className={buttonClass}
                    onClick={() => removeBotAutomation(bot.id, automation.id)}
                    aria-label={`删除自动化：${automation.name}`}
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              </div>
              <p className="mt-2 whitespace-pre-wrap text-xs text-fg-dim">{automation.prompt}</p>
              {automation.lastError && (
                <p className="mt-2 text-xs text-status-error">最近错误：{automation.lastError}</p>
              )}
            </article>
          );
        })}
      </div>
    </div>
  );
}

export function BotMemoryTab({ bot }: { bot: Bot }) {
  const [soul, setSoul] = useState(bot.soul);
  const [memory, setMemory] = useState(bot.memory);
  const [saved, setSaved] = useState(false);
  const template = templateForBot(bot);
  useEffect(() => {
    setSoul(bot.soul);
    setMemory(bot.memory);
  }, [bot.soul, bot.memory]);
  const save = () => {
    updateBot(bot.id, { soul, memory });
    setSaved(true);
  };
  const copyMarkdown = async () => {
    try {
      const files = botMarkdownFiles({ ...bot, soul, memory });
      const text = Object.entries(files)
        .map(([name, content]) => `# ${name}\n\n${content}`)
        .join('\n\n---\n\n');
      await navigator.clipboard.writeText(text);
      setSaved(true);
    } catch {
      /* Clipboard may be unavailable in some webview contexts. */
    }
  };
  return (
    <div className="min-h-0 flex-1 space-y-4 overflow-y-auto pr-1" data-ugs-bot-memory>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-medium text-fg">人设与记忆</h3>
          <p className="mt-1 text-xs text-fg-faint">
            Bot 的 SOUL.md 与 MEMORY.md 是可以直接阅读和修改的 Markdown 文件。每次对话与自动化都会把它们带入上下文。
          </p>
        </div>
        <div className="flex items-center gap-1.5">
          <button type="button" className={buttonClass} onClick={() => void copyMarkdown()}>
            复制 Markdown
          </button>
          <button type="button" className={primaryButtonClass} onClick={save}>
            保存
          </button>
        </div>
      </div>
      {saved && (
        <p className="flex items-center gap-1 text-xs text-status-success">
          <Check size={12} /> 已保存
        </p>
      )}
      {template && (
        <div className="rounded-lg border border-border-soft bg-panel/30 p-3 text-xs text-fg-dim">
          <p>
            模板：<span className="text-fg">{template.name}</span> · {templateCategoryName(template.category)}
          </p>
          <p className="mt-1 text-fg-faint">{template.line}</p>
          {template.skills.length > 0 && (
            <p className="mt-1 text-fg-faint">技能：{template.skills.join('、')}</p>
          )}
          {template.needsSetup && <p className="mt-1 text-fg-faint">需手动设置：{template.needsSetup}</p>}
        </div>
      )}
      <div className="grid gap-4 lg:grid-cols-2">
        <label className="flex min-h-[260px] flex-col text-xs text-fg-dim">
          <span className="mb-1.5 flex items-center gap-1.5 text-fg">
            <BookOpen size={13} /> SOUL.md · 它是谁、做什么、怎么做事
          </span>
          <textarea
            className={`${inputClass} min-h-[280px] flex-1 resize-y font-mono text-xs leading-5`}
            value={soul}
            onChange={(event) => setSoul(event.target.value)}
            spellCheck={false}
          />
        </label>
        <label className="flex min-h-[260px] flex-col text-xs text-fg-dim">
          <span className="mb-1.5 flex items-center gap-1.5 text-fg">
            <Clock size={13} /> MEMORY.md · 它记住的长期事实与偏好
          </span>
          <textarea
            className={`${inputClass} min-h-[280px] flex-1 resize-y font-mono text-xs leading-5`}
            value={memory}
            onChange={(event) => setMemory(event.target.value)}
            spellCheck={false}
          />
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-fg-faint">快速追加一条记忆：</span>
        {['用户偏好：结论先行', '已确认：项目默认中文'].map((line) => (
          <button
            key={line}
            type="button"
            className={buttonClass}
            onClick={() => {
              appendBotMemory(bot.id, [line]);
              setMemory((current) => `${current.trimEnd()}\n- ${line}\n`);
            }}
          >
            + {line}
          </button>
        ))}
      </div>
    </div>
  );
}

const MASCOTS = ['B1', 'D1', 'E1', 'F1', 'G1', 'H1', 'H2', 'I1', 'J1', 'K2', 'L2', 'M1', 'N1', 'O1', 'P3', 'Q1', 'R3', 'S2', 'T1'];

export function BotSettingsTab({
  bot,
  onDelete,
}: {
  bot: Bot;
  onDelete: () => void;
}) {
  const workspaces = useStore((s) => s.workspaces);
  const [name, setName] = useState(bot.name);
  const [purpose, setPurpose] = useState(bot.purpose);
  const [workspaceId, setWorkspaceId] = useState(bot.workspaceId ?? '');
  const [mascot, setMascot] = useState(bot.mascot);
  const [enabled, setEnabled] = useState(bot.enabled);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    setName(bot.name);
    setPurpose(bot.purpose);
    setWorkspaceId(bot.workspaceId ?? '');
    setMascot(bot.mascot);
    setEnabled(bot.enabled);
  }, [bot.name, bot.purpose, bot.workspaceId, bot.mascot, bot.enabled]);
  const save = () => {
    updateBot(bot.id, {
      name: name.trim() || bot.name,
      purpose: purpose.trim(),
      mascot,
      enabled,
      workspaceId: workspaceId || undefined,
    });
    setSaved(true);
  };
  return (
    <div className="min-h-0 flex-1 space-y-4 overflow-y-auto pr-1" data-ugs-bot-settings>
      <h3 className="text-sm font-medium text-fg">Bot 设置</h3>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-xs text-fg-dim">
          名称
          <input className={`${inputClass} mt-1 text-xs`} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="block text-xs text-fg-dim">
          项目
          <select className={`${inputClass} mt-1 text-xs`} value={workspaceId} onChange={(e) => setWorkspaceId(e.target.value)}>
            <option value="">跟随当前项目</option>
            {workspaces.map((workspace) => (
              <option key={workspace.id} value={workspace.id}>{workspace.name}</option>
            ))}
          </select>
        </label>
        <label className="block text-xs text-fg-dim sm:col-span-2">
          它是谁、做什么
          <textarea className={`${inputClass} mt-1 min-h-[72px] resize-y text-xs`} value={purpose} onChange={(e) => setPurpose(e.target.value)} />
        </label>
        <label className="block text-xs text-fg-dim">
          头像标识
          <select className={`${inputClass} mt-1 text-xs`} value={mascot} onChange={(e) => setMascot(e.target.value)}>
            {MASCOTS.map((item) => <option key={item} value={item}>{item}</option>)}
          </select>
        </label>
        <div className="flex flex-col gap-2 pt-5 text-xs text-fg-dim">
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
            Bot 启用
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={bot.settings.useWorkerAgents}
              onChange={(e) => updateBotSettings(bot.id, { useWorkerAgents: e.target.checked })}
            />
            代码工作交给子代理 / 工作区执行
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={bot.settings.trackItems}
              onChange={(e) => updateBotSettings(bot.id, { trackItems: e.target.checked })}
            />
            跟踪任务与问题（显示在主页）
          </label>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={primaryButtonClass} onClick={save}>保存设置</button>
        {saved && (
          <span className="flex items-center gap-1 text-xs text-status-success">
            <Check size={12} /> 已保存
          </span>
        )}
      </div>
      <div className="rounded-lg border border-border-soft bg-panel/30 p-3 text-xs text-fg-faint">
        <p>创建时间：{timeLabel(bot.createdAt)}</p>
        {bot.lastRunAt && <p>最近运行：{timeLabel(bot.lastRunAt)}</p>}
        {bot.lastError && <p className="text-status-error">最近错误：{bot.lastError}</p>}
        <p>模板：{bot.templateId ?? '自定义'}</p>
      </div>
      <div className="rounded-lg border border-status-error/30 bg-status-error/5 p-3">
        <p className="text-xs text-fg-dim">删除 Bot 会移除它的人设、记忆、自动化和事项记录；已有会话仍保留在历史中。</p>
        <button type="button" className={`${dangerButtonClass} mt-2`} onClick={onDelete}>
          <Trash2 size={12} /> 删除 Bot
        </button>
      </div>
    </div>
  );
}
