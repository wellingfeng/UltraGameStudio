import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import {
  ArrowLeft,
  Bot as BotGlyph,
  Pin,
  PinOff,
  Plus,
  Search,
  Settings as SettingsGlyph,
  Sparkles,
  X,
} from 'lucide-react';
import { useStore } from '@/store/useStore';
import type { WorkspaceSummary } from '@/store/history/types';
import {
  createBot,
  deleteBot,
  getBotsSnapshot,
  needsYouCount,
  selectBot,
  setActiveBotChat,
  setBotPinned,
  setBotsEnabled,
  setBotsGlobalSettings,
  subscribeBots,
  templateForBot,
} from '@/lib/bots/store';
import {
  BOT_TEMPLATE_CATEGORIES,
  BOT_TEMPLATES,
  templateCategoryName,
} from '@/lib/bots/templates';
import type { Bot, BotTemplate, BotTemplateCategory } from '@/lib/bots/types';
import {
  BotAutomationsTab,
  BotChatTab,
  BotConnectorsTab,
  BotHomeTab,
  BotMemoryTab,
  BotSettingsTab,
} from './BotsPanelTabs';
import './BotsPanel.css';

type BotTab = 'home' | 'chat' | 'connectors' | 'automations' | 'memory' | 'settings';

const TABS: { id: BotTab; label: string }[] = [
  { id: 'home', label: '主页' },
  { id: 'chat', label: '对话' },
  { id: 'connectors', label: '连接器' },
  { id: 'automations', label: '自动化' },
  { id: 'memory', label: '记忆' },
  { id: 'settings', label: '设置' },
];

const MASCOT_COLORS = ['#4c8dff', '#8b5cf6', '#22c55e', '#f59e0b', '#ec4899', '#06b6d4', '#ef4444'];

function mascotColor(mascot: string): string {
  let hash = 0;
  for (const char of mascot) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return MASCOT_COLORS[hash % MASCOT_COLORS.length];
}

function BotAvatar({ bot, size = 'md' }: { bot: Pick<Bot, 'mascot' | 'name'>; size?: 'sm' | 'md' | 'lg' }) {
  const dimension = size === 'sm' ? 'h-6 w-6 text-[10px]' : size === 'lg' ? 'h-10 w-10 text-sm' : 'h-8 w-8 text-xs';
  return (
    <span
      className={`flex ${dimension} shrink-0 items-center justify-center rounded-lg font-semibold text-white`}
      style={{ background: mascotColor(bot.mascot) }}
      aria-hidden="true"
    >
      {bot.mascot || bot.name.slice(0, 2)}
    </span>
  );
}

function CreateBotDialog({
  template,
  workspaces,
  activeWorkspaceId,
  onClose,
  onCreated,
  onBrowseTemplates,
}: {
  template?: BotTemplate;
  workspaces: WorkspaceSummary[];
  activeWorkspaceId: string | null;
  onClose: () => void;
  onCreated: (bot: Bot) => void;
  onBrowseTemplates: () => void;
}) {
  const [name, setName] = useState(template?.name ?? '');
  const [purpose, setPurpose] = useState(template?.line ?? '');
  const [workspaceId, setWorkspaceId] = useState(activeWorkspaceId ?? workspaces[0]?.id ?? '');
  const [mascot, setMascot] = useState(template?.mascot ?? 'B1');
  const [error, setError] = useState('');
  const submit = () => {
    if (!name.trim()) {
      setError('请填写 Bot 名称。');
      return;
    }
    const bot = createBot({
      name: name.trim(),
      purpose: purpose.trim(),
      mascot,
      workspaceId: workspaceId || undefined,
      templateId: template?.id,
    });
    onCreated(bot);
  };
  return (
    <div className="fixed inset-0 z-[85] flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal="true" aria-label="新建 Bot">
      <div className="w-full max-w-lg rounded-xl border border-border bg-panel p-5 shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-medium text-fg">{template ? `从模板创建：${template.name}` : '新建 Bot'}</h2>
            <p className="mt-1 text-xs text-fg-faint">
              {template ? template.line : '描述它的职责；之后可以在对话和记忆里继续教会它。'}
            </p>
          </div>
          <button type="button" className="rounded p-1 text-fg-faint hover:text-fg" onClick={onClose} aria-label="关闭新建 Bot">
            <X size={15} />
          </button>
        </div>
        <div className="mt-4 space-y-3">
          <label className="block text-xs text-fg-dim">
            Bot 名称
            <input
              className="mt-1 w-full rounded-md border border-border bg-bg px-3 py-2 text-sm text-fg outline-none focus:border-accent"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="例如：Scout"
              autoFocus
            />
          </label>
          <label className="block text-xs text-fg-dim">
            它是谁、做什么
            <textarea
              className="mt-1 min-h-[72px] w-full resize-y rounded-md border border-border bg-bg px-3 py-2 text-sm text-fg outline-none focus:border-accent"
              value={purpose}
              onChange={(event) => setPurpose(event.target.value)}
              placeholder="一句话描述它的工作"
            />
          </label>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-xs text-fg-dim">
              运行项目
              <select
                className="mt-1 w-full rounded-md border border-border bg-bg px-3 py-2 text-sm text-fg outline-none focus:border-accent"
                value={workspaceId}
                onChange={(event) => setWorkspaceId(event.target.value)}
              >
                <option value="">跟随当前项目</option>
                {workspaces.map((workspace) => (
                  <option key={workspace.id} value={workspace.id}>{workspace.name}</option>
                ))}
              </select>
            </label>
            <label className="block text-xs text-fg-dim">
              头像标识
              <select
                className="mt-1 w-full rounded-md border border-border bg-bg px-3 py-2 text-sm text-fg outline-none focus:border-accent"
                value={mascot}
                onChange={(event) => setMascot(event.target.value)}
              >
                {['B1', 'D1', 'E1', 'F1', 'G1', 'H1', 'H2', 'I1', 'J1', 'K2', 'L2', 'M1', 'N1', 'O1', 'P3', 'Q1', 'R3', 'S2', 'T1'].map((item) => (
                  <option key={item} value={item}>{item}</option>
                ))}
              </select>
            </label>
          </div>
          {template && (
            <div className="rounded-lg border border-border-soft bg-bg/50 p-3 text-xs text-fg-dim">
              <p>将携带：{template.skills.length} 个技能、{template.schedules.length} 个定时自动化、{template.events.length} 个事件自动化、{template.connectors.length} 个连接器（均默认关闭，可在面板中启用）。</p>
              <p className="mt-1 text-fg-faint">关注：{template.watches}</p>
              <p className="mt-0.5 text-fg-faint">汇报：{template.reports}</p>
            </div>
          )}
          {error && <p role="alert" className="text-xs text-status-error">{error}</p>}
        </div>
        <div className="mt-5 flex items-center justify-between gap-2">
          {!template ? (
            <button type="button" className="inline-flex items-center gap-1.5 text-xs text-fg-dim hover:text-fg" onClick={onBrowseTemplates}>
              <Sparkles size={13} /> 浏览 {BOT_TEMPLATES.length} 个模板
            </button>
          ) : <span />}
          <div className="flex items-center gap-2">
            <button type="button" className="rounded-md border border-border bg-panel-2 px-3 py-1.5 text-xs text-fg-dim hover:text-fg" onClick={onClose}>
              取消
            </button>
            <button type="button" className="rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-white hover:opacity-90" onClick={submit}>
              创建 Bot
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function TemplatesDialog({
  onClose,
  onUseTemplate,
}: {
  onClose: () => void;
  onUseTemplate: (template: BotTemplate) => void;
}) {
  const [category, setCategory] = useState<'all' | BotTemplateCategory>('all');
  const [query, setQuery] = useState('');
  const search = query.trim().toLowerCase();
  const shown = useMemo(
    () =>
      BOT_TEMPLATES.filter((template) => {
        if (category !== 'all' && template.category !== category) return false;
        if (!search) return true;
        return `${template.name} ${template.line} ${template.watches} ${template.does} ${template.id}`
          .toLowerCase()
          .includes(search);
      }),
    [category, search],
  );
  return (
    <div className="fixed inset-0 z-[85] flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal="true" aria-label="浏览 Bot 模板">
      <div className="flex max-h-[88vh] w-full max-w-5xl flex-col rounded-xl border border-border bg-panel shadow-2xl">
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-border-soft p-5">
          <div>
            <h2 className="text-base font-medium text-fg">浏览模板</h2>
            <p className="mt-1 text-xs text-fg-faint">
              参考 Orca Bots 的 {BOT_TEMPLATES.length} 个内置模板。模板自带的自动化与连接器默认关闭，首次对话后再按需启用。
            </p>
          </div>
          <button type="button" className="rounded p-1 text-fg-faint hover:text-fg" onClick={onClose} aria-label="关闭模板浏览">
            <X size={15} />
          </button>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border-soft px-5 py-3">
          <label className="relative min-w-[180px] flex-1">
            <Search size={13} className="pointer-events-none absolute left-2.5 top-2.5 text-fg-faint" />
            <input
              type="search"
              aria-label="搜索模板"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索模板名称、关注内容或工作…"
              className="h-8 w-full rounded-md border border-border bg-bg pl-8 pr-3 text-xs text-fg outline-none focus:border-accent"
            />
          </label>
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              className={`rounded-full border px-2.5 py-1 text-xs ${category === 'all' ? 'border-accent bg-panel-2 text-fg' : 'border-border text-fg-dim'}`}
              onClick={() => setCategory('all')}
            >
              全部 {BOT_TEMPLATES.length}
            </button>
            {BOT_TEMPLATE_CATEGORIES.map((entry) => (
              <button
                key={entry.id}
                type="button"
                className={`rounded-full border px-2.5 py-1 text-xs ${category === entry.id ? 'border-accent bg-panel-2 text-fg' : 'border-border text-fg-dim'}`}
                onClick={() => setCategory(entry.id)}
              >
                {entry.name}
              </button>
            ))}
          </div>
        </div>
        <div className="grid min-h-0 flex-1 gap-3 overflow-y-auto p-5 md:grid-cols-2 xl:grid-cols-3">
          {shown.length === 0 && <p className="text-sm text-fg-faint">没有匹配的模板。</p>}
          {shown.map((template) => (
            <article key={template.id} className="flex flex-col rounded-lg border border-border-soft bg-bg/40 p-3.5" data-ugs-bot-template={template.id}>
              <div className="flex items-start justify-between gap-2">
                <h3 className="text-sm font-medium text-fg">{template.name}</h3>
                <span className="shrink-0 rounded-full border border-border-soft px-2 py-0.5 text-[10px] text-fg-faint">
                  {templateCategoryName(template.category)}
                </span>
              </div>
              <p className="mt-1.5 text-xs text-fg-dim">{template.line}</p>
              <p className="mt-2 text-xs text-fg-faint"><span className="text-fg-dim">关注：</span>{template.watches}</p>
              <p className="mt-1 text-xs text-fg-faint"><span className="text-fg-dim">做法：</span>{template.does}</p>
              <p className="mt-1 text-xs text-fg-faint"><span className="text-fg-dim">汇报：</span>{template.reports}</p>
              <div className="mt-2 flex flex-wrap gap-1">
                {template.connectors.map((id) => (
                  <span key={id} className="rounded border border-border-soft px-1.5 py-0.5 text-[10px] text-fg-faint">{id}</span>
                ))}
                {template.schedules.length > 0 && (
                  <span className="rounded border border-border-soft px-1.5 py-0.5 text-[10px] text-fg-faint">{template.schedules.length} 个定时</span>
                )}
                {template.events.length > 0 && (
                  <span className="rounded border border-border-soft px-1.5 py-0.5 text-[10px] text-fg-faint">{template.events.length} 个事件</span>
                )}
              </div>
              <div className="mt-2 flex-1 rounded-md border border-dashed border-border-soft p-2 text-[11px] text-fg-faint">
                <p>{template.example[0]}</p>
                <p className="mt-0.5">{template.example[1]}</p>
              </div>
              <button
                type="button"
                className="mt-3 rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-white hover:opacity-90"
                onClick={() => onUseTemplate(template)}
              >
                用此模板创建
              </button>
            </article>
          ))}
        </div>
      </div>
    </div>
  );
}

function GlobalSettingsDialog({
  onClose,
}: {
  onClose: () => void;
}) {
  const snapshot = useSyncExternalStore(subscribeBots, getBotsSnapshot);
  return (
    <div className="fixed inset-0 z-[85] flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal="true" aria-label="Bots 设置">
      <div className="w-full max-w-md rounded-xl border border-border bg-panel p-5 shadow-2xl">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-medium text-fg">Bots 设置</h2>
          <button type="button" className="rounded p-1 text-fg-faint hover:text-fg" onClick={onClose} aria-label="关闭 Bots 设置">
            <X size={15} />
          </button>
        </div>
        <div className="mt-4 space-y-3 text-sm text-fg-dim">
          <label className="flex items-start gap-3 rounded-lg border border-border-soft bg-bg/40 p-3">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={snapshot.enabled}
              onChange={(event) => setBotsEnabled(event.target.checked)}
            />
            <span>
              <span className="block text-fg">启用 Bots</span>
              <span className="mt-0.5 block text-xs text-fg-faint">关闭后会隐藏 Bot 入口，并暂停新消息与自动化运行；文件夹、记忆和对话仍保留。</span>
            </span>
          </label>
          <label className="flex items-start gap-3 rounded-lg border border-border-soft bg-bg/40 p-3">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={snapshot.useWorkerAgents}
              onChange={(event) => setBotsGlobalSettings({ useWorkerAgents: event.target.checked })}
            />
            <span>
              <span className="block text-fg">默认将代码工作交给子代理 / 工作区</span>
              <span className="mt-0.5 block text-xs text-fg-faint">新创建的 Bot 默认使用该选项；可以在单个 Bot 的设置里覆盖。</span>
            </span>
          </label>
          <label className="flex items-start gap-3 rounded-lg border border-border-soft bg-bg/40 p-3">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={snapshot.trackItems}
              onChange={(event) => setBotsGlobalSettings({ trackItems: event.target.checked })}
            />
            <span>
              <span className="block text-fg">默认跟踪任务与问题</span>
              <span className="mt-0.5 block text-xs text-fg-faint">自动化运行和等待你回复的对话会生成事项，显示在 Bot 主页的「需要你 / 进行中」。</span>
            </span>
          </label>
        </div>
        <div className="mt-5 flex justify-end">
          <button type="button" className="rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-white hover:opacity-90" onClick={onClose}>
            完成
          </button>
        </div>
      </div>
    </div>
  );
}

export default function BotsPanel({ onClose }: { onClose: () => void }) {
  const snapshot = useSyncExternalStore(subscribeBots, getBotsSnapshot);
  const workspaces = useStore((s) => s.workspaces);
  const activeWorkspaceId = useStore((s) => s.activeWorkspaceId);
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState<BotTab>('home');
  const [createOpen, setCreateOpen] = useState(false);
  const [createTemplate, setCreateTemplate] = useState<BotTemplate | undefined>();
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const selected =
    snapshot.bots.find((bot) => bot.id === snapshot.selectedBotId) ?? snapshot.bots[0];
  const search = query.trim().toLowerCase();
  const bots = useMemo(() => {
    const filtered = snapshot.bots.filter((bot) =>
      `${bot.name} ${bot.purpose} ${bot.templateId ?? ''}`.toLowerCase().includes(search),
    );
    return [...filtered].sort(
      (a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || b.createdAt - a.createdAt,
    );
  }, [snapshot.bots, search]);

  useEffect(() => {
    if (!snapshot.selectedBotId && snapshot.bots[0]) selectBot(snapshot.bots[0].id);
  }, [snapshot.selectedBotId, snapshot.bots]);

  const openCreate = (template?: BotTemplate) => {
    setCreateTemplate(template);
    setCreateOpen(true);
  };

  const chatId = selected
    ? snapshot.activeChatByBot[selected.id] ?? selected.homeChatId
    : '';
  const template = templateForBot(selected);

  return (
    <section
      aria-labelledby="bots-title"
      data-ugs-bots
      className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-bg outline-none"
    >
      <header className="flex shrink-0 flex-wrap items-center gap-2.5 border-b border-border-soft px-5 py-3">
        <BotGlyph size={16} className="text-fg-dim" />
        <h2 id="bots-title" className="text-sm font-medium text-fg">Bots</h2>
        <span className="hidden text-xs text-fg-faint sm:block">
          在 Slack、飞书、GitHub、Linear 或日程中给你的编码代理派活
        </span>
        <div className="flex-1" />
        <button
          type="button"
          onClick={() => setTemplatesOpen(true)}
          className="inline-flex items-center gap-1.5 rounded-md border border-border bg-panel-2 px-2.5 py-1.5 text-xs text-fg-dim hover:border-accent hover:text-fg"
        >
          <Sparkles size={13} /> 浏览模板
        </button>
        <button
          type="button"
          onClick={() => openCreate()}
          className="inline-flex items-center gap-1.5 rounded-md bg-accent px-2.5 py-1.5 text-xs font-medium text-white hover:opacity-90"
        >
          <Plus size={13} /> 新建 Bot
        </button>
        <button
          type="button"
          onClick={() => setSettingsOpen(true)}
          className="rounded-md border border-border bg-panel-2 p-1.5 text-fg-dim hover:border-accent hover:text-fg"
          aria-label="Bots 设置"
        >
          <SettingsGlyph size={14} />
        </button>
        <button
          type="button"
          onClick={onClose}
          className="inline-flex items-center gap-1.5 rounded px-2 py-1 text-xs text-fg-faint hover:bg-panel-2 hover:text-fg"
          aria-label="返回对话"
        >
          <ArrowLeft size={14} /> 返回对话
        </button>
      </header>
      {!snapshot.enabled && (
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-status-error/30 bg-status-error/10 px-5 py-2 text-xs text-status-error">
          <span>Bots 已关闭：新消息与自动化已暂停。</span>
          <button type="button" className="underline" onClick={() => setBotsEnabled(true)}>重新启用</button>
        </div>
      )}
      <div className="flex min-h-0 flex-1">
        <aside className="flex w-60 shrink-0 flex-col border-r border-border-soft bg-panel/20">
          <div className="shrink-0 p-2.5">
            <label className="relative block">
              <Search size={13} className="pointer-events-none absolute left-2.5 top-2.5 text-fg-faint" />
              <input
                type="search"
                aria-label="搜索 Bot"
                placeholder="搜索 Bot…"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                className="h-8 w-full rounded-md border border-transparent bg-panel-2/40 pl-8 pr-2 text-xs text-fg outline-none placeholder:text-fg-faint focus:border-border"
              />
            </label>
          </div>
          <div className="min-h-0 flex-1 space-y-1 overflow-y-auto px-2 pb-2">
            {bots.length === 0 && snapshot.bots.length > 0 && (
              <p className="px-2 py-3 text-xs text-fg-faint">没有匹配的 Bot。</p>
            )}
            {snapshot.bots.length === 0 && (
              <p className="px-2 py-3 text-xs text-fg-faint">还没有 Bot。点击上方「新建 Bot」或从模板开始。</p>
            )}
            {bots.map((bot) => {
              const count = needsYouCount(bot);
              const active = selected?.id === bot.id;
              return (
                <div
                  key={bot.id}
                  className={`group flex items-center gap-2 rounded-lg border px-2 py-2 ${
                    active ? 'border-border bg-panel-2/70' : 'border-transparent hover:bg-panel-2/40'
                  }`}
                >
                  <button
                    type="button"
                    className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                    onClick={() => {
                      selectBot(bot.id);
                      setTab('home');
                    }}
                    aria-current={active ? 'page' : undefined}
                    data-ugs-bot-row={bot.id}
                  >
                    <BotAvatar bot={bot} size="sm" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-xs font-medium text-fg">{bot.name}</span>
                      <span className="block truncate text-[11px] text-fg-faint">{bot.purpose}</span>
                    </span>
                    {count > 0 && (
                      <span className="shrink-0 rounded-full bg-accent px-1.5 py-0.5 text-[10px] font-medium text-white" aria-label={`${count} 项需要你`}>
                        {count}
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    className="rounded p-1 text-fg-faint opacity-0 hover:text-fg group-hover:opacity-100"
                    onClick={() => setBotPinned(bot.id, !bot.pinned)}
                    aria-label={bot.pinned ? `取消置顶 ${bot.name}` : `置顶 ${bot.name}`}
                    title={bot.pinned ? '取消置顶' : '置顶'}
                  >
                    {bot.pinned ? <PinOff size={12} /> : <Pin size={12} />}
                  </button>
                </div>
              );
            })}
          </div>
          <div className="shrink-0 border-t border-border-soft px-3 py-2 text-[11px] text-fg-faint">
            {snapshot.bots.length} 个 Bot · {BOT_TEMPLATES.length} 个模板
          </div>
        </aside>
        <main className="flex min-h-0 min-w-0 flex-1 flex-col p-4">
          {!selected ? (
            <div className="flex min-h-0 flex-1 flex-col items-center justify-center text-center">
              <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-border bg-panel-2/50">
                <BotGlyph size={26} className="text-accent" />
              </div>
              <h3 className="mt-4 text-lg font-medium text-fg">让 Bot 替你接活</h3>
              <p className="mt-2 max-w-md text-sm text-fg-dim">
                在 Slack、飞书、GitHub、Linear 或日程里请求一个 Bot 修 Bug，回来看到已测试的改动。它运行在你自己的 UGS 与本地 Agent 上，人设和记忆都是可读可改的 Markdown。
              </p>
              <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={() => openCreate()}
                  className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3.5 py-2 text-sm font-medium text-white hover:opacity-90"
                >
                  <Plus size={15} /> 创建第一个 Bot
                </button>
                <button
                  type="button"
                  onClick={() => setTemplatesOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-md border border-border bg-panel-2 px-3.5 py-2 text-sm text-fg-dim hover:border-accent hover:text-fg"
                >
                  <Sparkles size={15} /> 浏览 {BOT_TEMPLATES.length} 个模板
                </button>
              </div>
              <div className="mt-8 grid max-w-2xl gap-2 text-left text-xs text-fg-faint sm:grid-cols-3">
                <div className="rounded-lg border border-border-soft bg-panel/30 p-3">
                  <p className="font-medium text-fg-dim">像同事一样派活</p>
                  <p className="mt-1">连接器决定在哪里提问，自动化和日程决定何时运行。</p>
                </div>
                <div className="rounded-lg border border-border-soft bg-panel/30 p-3">
                  <p className="font-medium text-fg-dim">主页事项</p>
                  <p className="mt-1">Needs you、进行中、等待中和已关闭的事项集中查看。</p>
                </div>
                <div className="rounded-lg border border-border-soft bg-panel/30 p-3">
                  <p className="font-medium text-fg-dim">Markdown 记忆</p>
                  <p className="mt-1">SOUL.md 与 MEMORY.md 可读、可改、随每次运行带入。</p>
                </div>
              </div>
            </div>
          ) : (
            <>
              <div className="flex shrink-0 flex-wrap items-start gap-3 border-b border-border-soft pb-3">
                <BotAvatar bot={selected} size="lg" />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-base font-medium text-fg">{selected.name}</h3>
                    {selected.templateId && (
                      <span className="rounded-full border border-border-soft px-2 py-0.5 text-[10px] text-fg-faint">
                        {template ? `${template.name} · ${templateCategoryName(template.category)}` : selected.templateId}
                      </span>
                    )}
                    {!selected.enabled && (
                      <span className="rounded-full border border-status-error/40 px-2 py-0.5 text-[10px] text-status-error">已停用</span>
                    )}
                  </div>
                  <p className="mt-1 text-xs text-fg-dim">{selected.purpose}</p>
                </div>
                <div className="flex flex-wrap gap-1">
                  {TABS.map((entry) => (
                    <button
                      key={entry.id}
                      type="button"
                      onClick={() => setTab(entry.id)}
                      aria-selected={tab === entry.id}
                      className={`rounded-md border px-2.5 py-1 text-xs ${
                        tab === entry.id
                          ? 'border-accent/60 bg-panel-2 text-fg'
                          : 'border-transparent text-fg-dim hover:bg-panel-2/50 hover:text-fg'
                      }`}
                    >
                      {entry.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="flex min-h-0 flex-1 flex-col pt-4">
                {tab === 'home' && (
                  <BotHomeTab
                    bot={selected}
                    onOpenTab={(next) => setTab(next === 'automations' ? 'automations' : 'connectors')}
                    onOpenChat={() => setTab('chat')}
                  />
                )}
                {tab === 'chat' && (
                  <BotChatTab
                    bot={selected}
                    chatId={chatId}
                    onSelectChat={(id) => setActiveBotChat(selected.id, id)}
                  />
                )}
                {tab === 'connectors' && <BotConnectorsTab bot={selected} />}
                {tab === 'automations' && <BotAutomationsTab bot={selected} />}
                {tab === 'memory' && <BotMemoryTab key={selected.id} bot={selected} />}
                {tab === 'settings' && (
                  <BotSettingsTab
                    key={selected.id}
                    bot={selected}
                    onDelete={() => {
                      if (window.confirm(`确定删除 Bot「${selected.name}」吗？它的记忆、自动化和事项记录会被移除。`)) {
                        deleteBot(selected.id);
                        setTab('home');
                      }
                    }}
                  />
                )}
              </div>
            </>
          )}
        </main>
      </div>
      {createOpen && (
        <CreateBotDialog
          template={createTemplate}
          workspaces={workspaces}
          activeWorkspaceId={activeWorkspaceId}
          onClose={() => setCreateOpen(false)}
          onCreated={() => {
            setCreateOpen(false);
            setTab('home');
          }}
          onBrowseTemplates={() => {
            setCreateOpen(false);
            setTemplatesOpen(true);
          }}
        />
      )}
      {templatesOpen && (
        <TemplatesDialog
          onClose={() => setTemplatesOpen(false)}
          onUseTemplate={(nextTemplate) => {
            setTemplatesOpen(false);
            openCreate(nextTemplate);
          }}
        />
      )}
      {settingsOpen && <GlobalSettingsDialog onClose={() => setSettingsOpen(false)} />}
    </section>
  );
}
