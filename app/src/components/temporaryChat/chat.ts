import { Channel, invoke } from '@tauri-apps/api/core';
import { loadThinkingLevelsEnabled } from '@/lib/composerStorage';
import { authorizeDroppedPaths } from '@/lib/droppedPathAccess';
import { t } from '@/lib/i18n';
import { THINKING_LEVEL_DEFAULT_ID, thinkingLevelLabelKey } from '@/lib/thinkingLevels';
import {
  isTemporaryChatVisualsEnabled,
  loadTemporaryChatModels,
  loadTemporaryChatSettings,
  saveTemporaryChatSettings,
  TEMPORARY_CHAT_SETTINGS_CHANGED,
  temporaryChatModelIndex,
  temporaryChatThinking,
  temporaryChatThinkingOptions,
  temporaryChatThinkingSource,
  temporaryChatVisualTheme,
  type ChatModel,
  type TemporaryChatModelSelection,
  type TemporaryChatThinking,
  type TemporaryChatVisualTheme,
} from '@/lib/temporaryChatSettings';
import type { ChatContext, ContextSource } from './context';
import { collectTemporaryChatInputEntries, selectInputRecommendations, type InputHistoryEntry } from './inputRecommendations';
import { chatSessions, type ChatSession, type ChatSessions } from './sessions';
import { useStore } from '@/store/useStore';

export type { ChatModel } from '@/lib/temporaryChatSettings';
export type ChatTurn = { user: string; assistant: string; status: 'running' | 'done' | 'stopped' | 'error'; error?: string; progress?: string };
export type ChatEvent = { type: 'delta'; text: string } | { type: 'status'; label: string } | { type: 'done' } | { type: 'error'; message: string };
export type ChatRequest = { requestId: string; providerId: string; model: string; messages: { role: string; content: string }[]; context?: { text: string; image?: { mime: string; base64: string } }; thinking?: TemporaryChatThinking; projectRoot?: string; extraPaths?: string[]; replyPreferences?: string; interactiveVisuals?: boolean };
export type ChatState = {
  models: ChatModel[]; selected: number; turns: ChatTurn[]; busy: boolean; status: string; error: string;
  thinkingOptions: { id: string; label: string }[][]; thinkingLevel?: string; showThinking: boolean;
  sessions: Pick<ChatSession, 'id' | 'title' | 'updatedAt'>[]; sessionId: string; scrollTop?: number; storageError: string; historyLoading: boolean;
  recommendations: string[];
  interactiveVisuals: boolean;
  visualTheme: TemporaryChatVisualTheme;
  reference?: { label: string; status: 'loading' | 'ready' | 'error'; note?: string };
};
export interface ChatPort {
  models(): Promise<ChatModel[]>;
  start(request: ChatRequest, onEvent: (event: ChatEvent) => void): Promise<void>;
  cancel(requestId: string): Promise<void>;
  projectRoot?(): string | undefined;
  extraWorkspacePaths?(): string[];
}
const nativePort: ChatPort = {
  models: loadTemporaryChatModels,
  projectRoot: () => {
    const { composer, activeWorkspaceId, workspaces } = useStore.getState();
    return composer.workspace.trim() || workspaces.find(item => item.id === activeWorkspaceId)?.path?.trim();
  },
  extraWorkspacePaths: () => {
    const { composer } = useStore.getState();
    return composer.workspaceFolders.map((path) => path.trim()).filter(Boolean);
  },
  start: (request, onEvent) => {
    const channel = new Channel<ChatEvent>();
    channel.onmessage = onEvent;
    return invoke('temporary_chat_start', { request, onEvent: channel });
  },
  cancel: (requestId) => invoke('temporary_chat_cancel', { requestId }),
};

type Active = { id: string; group: ChatSessions; session: ChatSession; turn: ChatTurn; started: Promise<void>; since: number; lastEventAt: number };
// 长时间没有任何流式事件视为渠道静默卡死：后端不再有网络活动时前端不会收到
// 终态事件，看门狗保证界面最终落到可重试的错误态。任何事件都会重置计时。
const SILENCE_TIMEOUT_MS = 180_000;
// 发送给模型的历史轮次上限（界面仍保留全部记录），避免长对话每次重传全量历史拖慢首字延迟。
const MAX_HISTORY_TURNS = 10;

export class TemporaryChat {
  private settings = loadTemporaryChatSettings();
  state: ChatState = {
    models: [], selected: -1, thinkingOptions: [], showThinking: loadThinkingLevelsEnabled(),
    turns: [], busy: false, status: '正在读取渠道…', error: '', sessions: [], sessionId: '',
    storageError: '', historyLoading: false, recommendations: [],
    interactiveVisuals: isTemporaryChatVisualsEnabled(this.settings),
    visualTheme: temporaryChatVisualTheme(this.settings),
  };
  private group: ChatSessions;
  private unsubscribe: () => void;
  private sourceKey?: string;
  private source?: ContextSource;
  private active = new Set<Active>();
  private disposed = false;
  private loading = false;
  private modelLoadError = '';
  private modelOverride?: TemporaryChatModelSelection & { thinkingLevel?: string };
  private readonly onSettingsChanged = () => {
    this.settings = loadTemporaryChatSettings();
    this.updateThinkingOptions();
    this.sync();
  };
  private readonly onCatalogChanged = () => {
    void this.refresh();
  };
  private context?: ChatContext;
  private grantedPaths = new Set<string>();
  private referenceVersion = 0;
  private syncTimer?: ReturnType<typeof setTimeout>;
  private watchdogTimer?: ReturnType<typeof setInterval>;
  private recommendationEntries: InputHistoryEntry[] = [];
  private recommendationPoolVersion = 0;
  private recommendationLoadSeq = 0;
  private recommendationCacheKey = '';

  constructor(private changed: (state: ChatState) => void, private port = nativePort, source?: ContextSource) {
    this.sourceKey = source?.key;
    this.source = source;
    this.group = chatSessions(source?.key);
    this.state.sessionId = this.group.selectedId;
    this.unsubscribe = this.group.subscribe(throttled => throttled ? this.scheduleSync() : this.sync());
    window.addEventListener(TEMPORARY_CHAT_SETTINGS_CHANGED, this.onSettingsChanged);
    window.addEventListener('ugs:gateway-config-changed', this.onCatalogChanged);
    window.addEventListener('ugs:model-list-changed', this.onCatalogChanged);
    this.sync();
    void this.loadRecommendationPool();
    if (source) void this.loadContext(source);
  }

  setSource(source?: ContextSource) {
    if (source?.key === this.sourceKey && source?.key) return;
    this.unsubscribe();
    this.sourceKey = source?.key;
    this.source = source;
    this.group = chatSessions(source?.key);
    this.state.sessionId = this.group.selectedId;
    this.unsubscribe = this.group.subscribe(throttled => throttled ? this.scheduleSync() : this.sync());
    ++this.referenceVersion;
    this.context = undefined;
    this.state.reference = undefined;
    this.sync();
    void this.loadRecommendationPool();
    if (source) void this.loadContext(source);
  }

  private async loadRecommendationPool() {
    const seq = ++this.recommendationLoadSeq;
    try {
      const entries = await collectTemporaryChatInputEntries([this.group]);
      if (this.disposed || seq !== this.recommendationLoadSeq) return;
      this.recommendationEntries = entries;
      this.recommendationPoolVersion++;
      this.recommendationCacheKey = '';
      const session = this.group.sessions.find(s => s.id === this.state.sessionId) ?? this.group.sessions[0];
      const next = session
        ? selectInputRecommendations(entries, { excludeTexts: session.turns.map(turn => turn.user) })
        : [];
      if (next.length !== this.state.recommendations.length || next.some((item, i) => item !== this.state.recommendations[i])) this.sync();
    } catch { /* Cold start or unavailable storage keeps the last known recommendations. */ }
  }

  private updateRecommendations(session: ChatSession) {
    const key = `${session.id}\n${session.turns.length}\n${session.turns.at(-1)?.user ?? ''}\n${this.recommendationPoolVersion}`;
    if (key === this.recommendationCacheKey) return;
    this.recommendationCacheKey = key;
    this.state.recommendations = selectInputRecommendations(this.recommendationEntries, {
      excludeTexts: session.turns.map(turn => turn.user),
    });
  }

  private scheduleSync() {
    if (this.disposed || this.syncTimer) return;
    this.syncTimer = setTimeout(() => {
      this.syncTimer = undefined;
      this.sync();
    }, 40);
  }

  private clearSyncTimer() {
    if (!this.syncTimer) return;
    clearTimeout(this.syncTimer);
    this.syncTimer = undefined;
  }

  private ensureWatchdog() {
    if (this.watchdogTimer || this.disposed) return;
    this.watchdogTimer = setInterval(() => this.tick(), 1000);
  }

  private clearWatchdog() {
    if (!this.watchdogTimer) return;
    clearInterval(this.watchdogTimer);
    this.watchdogTimer = undefined;
  }

  private tick() {
    if (this.disposed || !this.active.size) { this.clearWatchdog(); return; }
    const now = Date.now();
    let expired = false;
    for (const active of [...this.active]) {
      if (now - active.lastEventAt <= SILENCE_TIMEOUT_MS) continue;
      this.active.delete(active);
      active.group.running.delete(active.session.id);
      active.turn.progress = undefined;
      active.turn.status = 'error';
      active.turn.error = '渠道 3 分钟没有任何响应，已自动停止，请重试或更换渠道';
      active.session.updatedAt = now;
      active.group.notify(true);
      void active.started.then(() => this.port.cancel(active.id)).catch(() => {});
      expired = true;
    }
    // 每秒刷新一次状态行，让「已等待 N 秒」保持跳动，证明界面还活着。
    if (!expired) this.sync();
  }

  private sync() {
    this.clearSyncTimer();
    const group = this.group;
    let session = group.sessions.find(s => s.id === this.state.sessionId);
    if (!session) { session = group.sessions.find(s => s.id === group.selectedId) ?? group.sessions[0]; this.state.sessionId = session.id; }
    this.state.sessions = group.sessions.map(({ id, title, updatedAt }) => ({ id, title, updatedAt }));
    this.state.turns = session.turns;
    this.state.scrollTop = session.scrollTop;
    this.state.busy = group.running.has(session.id);
    this.state.storageError = group.storageError;
    this.state.historyLoading = group.loading;
    this.state.interactiveVisuals = isTemporaryChatVisualsEnabled(this.settings);
    this.state.visualTheme = temporaryChatVisualTheme(this.settings);
    if (!this.state.busy) {
      this.state.showThinking = loadThinkingLevelsEnabled();
      const models = this.state.models;
      const manual = this.modelOverride ? temporaryChatModelIndex(models, this.modelOverride) : -1;
      const defaultIndex = temporaryChatModelIndex(models, this.settings.defaultModel);
      this.state.selected = manual >= 0 ? manual : defaultIndex;
      const level = manual >= 0 ? this.modelOverride?.thinkingLevel : undefined;
      const preference = level ?? (this.state.selected === defaultIndex ? this.settings.thinkingLevel : undefined);
      this.state.thinkingLevel = this.state.thinkingOptions[this.state.selected]?.some(({ id }) => id === preference) ? preference : undefined;
      this.state.error = this.modelLoadError ||
        (models.length && this.state.selected < 0 ? '设置中的默认模型已不可用，请在此处选择模型或修改随手聊设置。' : '');
    }
    const last = session.turns.at(-1);
    if (group.loading) this.state.status = '正在读取随手聊历史…';
    else if (this.state.busy) {
      const active = [...this.active].find(item => item.session.id === session.id);
      const wait = active ? Math.floor((Date.now() - active.since) / 1000) : 0;
      this.state.status = last?.progress ||
        (last?.assistant ? '正在回复…' : wait >= 5 ? `正在思考…（已等待 ${wait} 秒）` : '正在思考…');
    }
    else if (last?.status === 'stopped') this.state.status = '已停止';
    else if (last?.status === 'error') this.state.status = '回答失败，可重试';
    else if (this.state.models.length && this.state.selected < 0) this.state.status = '请选择模型';
    else if (this.state.models.length) this.state.status = last ? '可以继续追问' : '可以开始聊天';
    this.updateRecommendations(session);
    this.publish();
  }

  private async loadContext(source: ContextSource) {
    const version = ++this.referenceVersion;
    this.state.reference = { label: source.label, status: 'loading' };
    this.publish();
    try {
      const context = await source.load();
      if (this.disposed || version !== this.referenceVersion) return;
      if (!context) { this.state.reference = undefined; this.publish(); return; }
      this.context = context;
      this.state.reference = { label: context.label, status: 'ready', note: context.note };
    } catch (error) {
      if (this.disposed || version !== this.referenceVersion) return;
      this.state.reference = { label: source.label, status: 'error', note: error instanceof Error ? error.message : String(error) };
    }
    this.publish();
  }
  // Live sources refresh silently before each send; a failed refresh keeps the last good snapshot.
  private async refreshLiveContext(source: ContextSource) {
    const version = this.referenceVersion;
    try {
      const context = await source.load();
      if (this.disposed || version !== this.referenceVersion || !context) return;
      this.context = context;
      this.state.reference = { label: context.label, status: 'ready', note: context.note };
      this.publish();
      return context;
    } catch { /* Keep the previous snapshot. */ }
  }
  removeContext() { if (this.state.busy) return; this.source = undefined; ++this.referenceVersion; this.context = undefined; this.state.reference = undefined; this.publish(); }
  grantPaths(paths: unknown) {
    if (!Array.isArray(paths)) return;
    const valid = paths
      .map((path) => (typeof path === 'string' ? path.trim() : ''))
      .filter((path) => path && path.length <= 4096);
    if (!valid.length) return;
    for (const path of valid) this.grantedPaths.add(path);
    void authorizeDroppedPaths(valid);
  }
  publish() { if (!this.disposed) this.changed(structuredClone(this.state)); }
  async refresh() {
    if (this.state.busy || this.loading || this.disposed) return;
    this.loading = true;
    try {
      const models = await this.port.models();
      if (this.disposed) return;
      this.state.models = models;
      this.updateThinkingOptions();
      this.modelLoadError = models.length ? '' : '没有可用渠道，请在设置中配置 API 地址、密钥和模型，再点刷新。';
      this.state.status = models.length ? '可以开始聊天' : '需要配置渠道';
    } catch (error) {
      if (!this.disposed) { this.modelLoadError = typeof error === 'string' ? error : '无法读取渠道，请在桌面版中重试'; this.state.status = '渠道读取失败'; }
    } finally { this.loading = false; this.sync(); }
  }
  private updateThinkingOptions() {
    this.state.thinkingOptions = this.state.models.map(model => temporaryChatThinkingOptions(model).map(({ id }) => {
      const key = thinkingLevelLabelKey(id);
      return { id, label: key ? t('zh-CN', key) : id };
    }));
  }
  select(index: number, level?: string) {
    const model = this.state.models[index];
    if (this.state.busy || !Number.isInteger(index) || !model) return;
    if (level !== undefined && level !== THINKING_LEVEL_DEFAULT_ID && !this.state.thinkingOptions[index]?.some(({ id }) => id === level)) return;
    this.modelOverride = { providerId: model.providerId, model: model.model, thinkingLevel: level ?? (index === this.state.selected ? this.state.thinkingLevel : undefined) };
    this.modelLoadError = '';
    this.sync();
  }
  selectModel(providerId: string, model: string, level?: string) {
    this.select(temporaryChatModelIndex(this.state.models, { providerId, model }), level);
  }
  selectProvider(providerId: string) {
    if (this.state.models[this.state.selected]?.providerId === providerId) return;
    const preferred = temporaryChatModelIndex(this.state.models, this.settings.defaultModel);
    const index = this.state.models[preferred]?.providerId === providerId
      ? preferred : this.state.models.findIndex(model => model.providerId === providerId);
    this.select(index);
  }
  selectSession(id: string) {
    if (!this.group.sessions.some(s => s.id === id)) return;
    this.state.sessionId = id;
    this.group.select(id);
  }
  newSession() {
    const id = this.group.create();
    this.modelOverride = undefined;
    this.state.sessionId = id;
    this.sync();
    void this.loadRecommendationPool();
  }
  deleteSession(id: string) { this.group.delete(id); }
  setScrollPosition(id: string, position: number) { this.group.setScrollPosition(id, position); }
  setInteractiveVisuals(enabled: boolean) {
    const next = { ...this.settings, interactiveVisuals: enabled };
    this.settings = next;
    saveTemporaryChatSettings(next);
    this.sync();
  }
  setVisualTheme(theme: TemporaryChatVisualTheme) {
    const normalized: TemporaryChatVisualTheme = theme === 'dark' ? 'dark' : 'paper';
    const next = { ...this.settings, visualTheme: normalized };
    this.settings = next;
    saveTemporaryChatSettings(next);
    this.sync();
  }
  send(text: string, retry = false) {
    const model = this.state.models[this.state.selected];
    const group = this.group;
    const session = group.sessions.find(s => s.id === this.state.sessionId);
    if (this.disposed || group.loading || !session || group.running.has(session.id) || (this.state.reference && this.state.reference.status !== 'ready') || !model || typeof text !== 'string' || !text.trim() || text.length > 20000) return;
    const projectRoot = this.source?.cwd?.trim() || this.port.projectRoot?.();
    const extraPaths = [...new Set([
      ...(this.port.extraWorkspacePaths?.() ?? []),
      ...this.grantedPaths,
    ].map((path) => path.trim()).filter(Boolean))];
    const replyPreferences = this.settings.replyPreferences.trim();
    const snapshot = this.context;
    const live = this.source?.live ? this.source : undefined;
    const thinking = this.state.thinkingLevel
      ? temporaryChatThinking(temporaryChatThinkingSource(model), this.state.thinkingLevel) : undefined;
    if (retry) session.turns.pop();
    const history = session.turns.filter(t => (t.status === 'done' || t.status === 'stopped') && t.assistant.trim()).slice(-MAX_HISTORY_TURNS);
    const messages = history.flatMap(t => [{ role: 'user', content: t.user }, { role: 'assistant', content: t.assistant }]);
    messages.push({ role: 'user', content: text.trim() });
    const turn: ChatTurn = { user: text.trim(), assistant: '', status: 'running' };
    session.turns.push(turn);
    if (session.title === '新会话' && session.turns.length === 1) session.title = text.trim().replace(/\s+/g, ' ').slice(0, 40);
    session.updatedAt = Date.now();
    const active: Active = { id: crypto.randomUUID(), group, session, turn, started: Promise.resolve(), since: Date.now(), lastEventAt: Date.now() };
    const stop = () => this.stopActive(active);
    this.active.add(active);
    group.running.set(session.id, { stop });
    group.notify(true);
    this.ensureWatchdog();
    const start = (shared = snapshot) => {
      const context = shared ? { text: shared.text, image: shared.image } : undefined;
      return this.port.start({
        requestId: active.id, providerId: model.providerId, model: model.model, messages,
        ...(context ? { context } : {}), ...(thinking ? { thinking } : {}), ...(projectRoot ? { projectRoot } : {}),
        ...(extraPaths.length ? { extraPaths } : {}),
        ...(replyPreferences ? { replyPreferences } : {}),
        ...(this.state.interactiveVisuals ? {} : { interactiveVisuals: false }),
      }, onEvent);
    };
    const onEvent = (event: ChatEvent) => {
      if (!this.active.has(active)) return;
      active.lastEventAt = Date.now();
      if (event.type === 'delta') {
        const hadProgress = !!turn.progress;
        turn.progress = undefined;
        turn.assistant += event.text;
        group.notify(false, !hadProgress);
      } else if (event.type === 'status') {
        turn.progress = event.label;
        group.notify();
      } else {
        this.active.delete(active); group.running.delete(session.id);
        turn.progress = undefined;
        turn.status = event.type === 'done' ? 'done' : 'error';
        turn.error = event.type === 'error' ? event.message : undefined;
        session.updatedAt = Date.now(); group.notify(true);
        void this.loadRecommendationPool();
      }
    };
    const started = live
      ? this.refreshLiveContext(live).then(context => this.active.has(active) ? start(context) : undefined)
      : start();
    active.started = started.catch(error => {
      if (!this.active.has(active)) return;
      this.active.delete(active); group.running.delete(session.id); turn.progress = undefined; turn.status = 'error';
      turn.error = typeof error === 'string' ? error : '聊天请求失败，请重试';
      session.updatedAt = Date.now(); group.notify(true);
    });
  }
  retry() {
    const turn = this.state.turns.at(-1);
    if (turn && (turn.status === 'error' || turn.status === 'stopped')) this.send(turn.user, true);
  }
  private stopActive(active: Active) {
    if (!this.active.delete(active)) return;
    active.group.running.delete(active.session.id); active.turn.progress = undefined; active.turn.status = 'stopped';
    active.session.updatedAt = Date.now(); active.group.notify(true);
    // Cancel only after IPC admission, including when the owner window closes.
    void active.started.then(() => this.port.cancel(active.id)).catch(() => {});
  }
  stop() { this.group.running.get(this.state.sessionId)?.stop(); }
  dispose() {
    this.disposed = true;
    ++this.recommendationLoadSeq;
    this.clearSyncTimer();
    this.clearWatchdog();
    this.unsubscribe();
    window.removeEventListener(TEMPORARY_CHAT_SETTINGS_CHANGED, this.onSettingsChanged);
    window.removeEventListener('ugs:gateway-config-changed', this.onCatalogChanged);
    window.removeEventListener('ugs:model-list-changed', this.onCatalogChanged);
    for (const active of this.active) this.stopActive(active);
  }
}

export function handleChatAction(chat: TemporaryChat, data: unknown) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return;
  const action = data as Record<string, unknown>;
  if (action.scope !== 'ugs-temporary-chat' || typeof action.type !== 'string') return;
  switch (action.type) {
    case 'ready': chat.publish(); void chat.refresh(); break;
    case 'refresh': void chat.refresh(); break;
    case 'send': if (typeof action.text === 'string') chat.send(action.text); break;
    case 'stop': chat.stop(); break;
    case 'retry': chat.retry(); break;
    case 'select': if (typeof action.providerId === 'string' && typeof action.model === 'string' && (action.level === undefined || typeof action.level === 'string')) chat.selectModel(action.providerId, action.model, action.level); break;
    case 'select-provider': if (typeof action.providerId === 'string') chat.selectProvider(action.providerId); break;
    case 'new-session': chat.newSession(); break;
    case 'select-session': if (typeof action.id === 'string') chat.selectSession(action.id); break;
    case 'scroll': if (typeof action.id === 'string' && typeof action.position === 'number') chat.setScrollPosition(action.id, action.position); break;
    case 'delete-session': if (typeof action.id === 'string') chat.deleteSession(action.id); break;
    case 'remove-context': chat.removeContext(); break;
    case 'paths-dropped': chat.grantPaths(action.paths); break;
    case 'set-interactive-visuals': if (typeof action.enabled === 'boolean') chat.setInteractiveVisuals(action.enabled); break;
    case 'set-visual-theme': if (action.theme === 'paper' || action.theme === 'dark') chat.setVisualTheme(action.theme); break;
    case 'open-url': if (typeof action.url === 'string' && action.url.length <= 8192 && /^https?:\/\//i.test(action.url)) void invoke('open_external', { url: action.url }).catch(() => {}); break;
  }
}
