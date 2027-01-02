import {
  useState,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type CSSProperties,
} from 'react';
import {
  AlarmClock,
  Bot as BotGlyph,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  GitBranch,
  Layers,
  List,
  ListTree,
  Download,
  FolderOpen,
  MoreHorizontal,
  MessageCircle,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Search,
  Settings as SettingsGlyph,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import StatusIndicator, { type StatusTone } from '@/components/StatusIndicator';
import SessionTitle from '@/components/SessionTitle';
import WorkspaceListSelect from '@/components/WorkspaceListSelect';
// import RemoteWorkspaceDialog from '@/components/RemoteWorkspaceDialog';
import RemoteWorkspaceStatusBadge, {
  remoteWorkspaceConnectionDotClassName,
  remoteWorkspaceConnectionLabel,
} from '@/components/RemoteWorkspaceStatusBadge';
import { cn } from '@/lib/cn';
import { copyConversationText, exportConversationText } from '@/lib/conversationActions';
import { serializeConversation } from '@/panels/aidock/search';
import {
  getCliUpdateSnapshot,
  subscribeCliUpdateStatus,
} from '@/lib/cliUpdateStatus';
import { pickFolder } from '@/lib/folderPicker';
import {
  isRemoteWorkspacePath,
} from '@/lib/remoteWorkspace';
import {
  REMOTE_WORKSPACE_STATUS_CHECK_INTERVAL_MS,
  checkRemoteWorkspaceConnection,
  type RemoteWorkspaceConnectionState,
} from '@/lib/remoteWorkspaceStatus';
import {
  uniqueWorkspaceHistory,
  workspacePathKey,
} from '@/lib/workspaceHistory';
import { beginPointerSplitDrag } from '@/lib/splitDrag';
import { historyStore } from '@/store/history/store';
import { searchSessionIdsIndexed } from '@/lib/sessionIndex';
import type { SessionReader } from '@/lib/sessionSearch';
import {
  sessionLiveStatus,
  getSessionConversationMessages,
  useStore,
  workflowDeleteProtectionReason,
  workflowSessionKeyId,
  type WorkflowDeleteProtectionReason,
} from '@/store/useStore';
import type { ScheduledTaskConfig, Session } from '@/store/types';
import {
  MAX_SESSION_TREE_DEPTH,
  buildSessionForest,
  pruneSessionForest,
  sessionSubtreeSortTimestamps,
  type SessionForestNode,
  type SessionForestRow,
} from '@/store/sessionForest';
import {
  DEFAULT_WORKSPACE_ID,
  HISTORY_ROOT_DIR,
  type WorkspaceSummary,
} from '@/store/history/types';
import type { Locale } from '@/lib/i18n';
import {
  projectHealth,
  projectSettingsFromMetadata,
  type ProjectHealthTone,
} from '@/lib/projectSettings';
import {
  openWorkspaceDirectory,
  scanProjectEnvironment,
  listCachedAssets,
  tauriAvailable,
  type ProjectEnvironmentScan,
} from '@/lib/tauri';
import { useResizableWidth } from '@/lib/useResizableWidth';
import { useAutoHideScroll } from '@/hooks/useAutoHideScroll';
import { t, tArgs } from '@/lib/i18n';
import {
  assetMatchesWorkspace,
  isOutputAsset,
  getAssets,
  subscribeAssets,
  mergeCachedAssetsFromDisk,
} from '@/lib/downloadRegistry';
import SettingsModal from './SettingsModal';
import ProjectSettingsModal from './ProjectSettingsModal';
import ScheduledTaskDialog from './ScheduledTaskDialog';
import { useMainSurface } from '@/components/MainSurface';
import { scheduleText, scheduledTaskCountText } from '@/lib/scheduledTaskI18n';
import { collectScheduledSessions } from '@/lib/scheduledTaskSessions';
import {
  getBotsSnapshot,
  needsYouCount,
  selectBot,
  subscribeBots,
} from '@/lib/bots/store';

/**
 * CONTRACT: default export, no props. Left session rail.
 *
 * Top  : primary action — "+ New Session".
 * Bottom: session history list, sourced from the store; clicking switches the
 *         active session context.
 *
 * Mirrors design.html §06 "Left · 会话栏".
 */

function formatTime(ts: number): string {
  const d = new Date(ts);
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  const hhmm = `${String(d.getHours()).padStart(2, '0')}:${String(
    d.getMinutes(),
  ).padStart(2, '0')}`;
  if (sameDay) return hhmm;
  return `${d.getMonth() + 1}/${d.getDate()} ${hhmm}`;
}

const WORKFLOW_HISTORY_PAGE_SIZE = 10;
const WORKSPACE_HEADER_VISIBLE_PATHS = 2;
/**
 * A topic with more children than this shows only a preview plus an overflow
 * toggle; the full list is one click away but no longer floods the rail.
 */
const TOPIC_CHILD_PREVIEW_COUNT = 10;

/**
 * A rendered tree line: either a real session row or the overflow toggle
 * pinned under an over-long child list.
 */
type TopicTreeRow =
  | { kind: 'session'; row: SessionForestRow }
  | {
      kind: 'childOverflow';
      parentId: string;
      depth: number;
      hiddenCount: number;
      expanded: boolean;
    };
const MAX_SESSION_RENAME_LENGTH = 80;
const SESSION_VIEW_STORAGE_KEY = 'ultragamestudio.sidebarSessionView.v1';

type SessionViewMode = 'tree' | 'flat';

/** Tree is the default; an explicit flat choice survives restarts. */
function readSessionViewMode(): SessionViewMode {
  try {
    return window.localStorage.getItem(SESSION_VIEW_STORAGE_KEY) === 'flat'
      ? 'flat'
      : 'tree';
  } catch {
    return 'tree';
  }
}
type ProjectScanCacheEntry = {
  path: string;
  scan: ProjectEnvironmentScan | null;
};

function workspaceHeaderPaths(workspace: WorkspaceSummary): string[] {
  return uniqueWorkspaceHistory([
    workspace.path,
    ...projectSettingsFromMetadata(workspace.metadata).folders,
  ]);
}

function sessionSortTimestamp(session: Session): number {
  return session.lastUserMessageAt ?? session.createdAt;
}

function sortHistorySessions(
  sessions: Session[],
  workspaceId: string | null,
  liveState: Parameters<typeof sessionLiveStatus>[1],
  draftSessionKeys: ReadonlySet<string>,
  sortTimestamps?: ReadonlyMap<string, number>,
): Session[] {
  const timestampOf = (session: Session): number =>
    sortTimestamps?.get(session.id) ?? sessionSortTimestamp(session);
  const liveRanks = new Map(
    sessions.map((session) => [
      session.id,
      sessionLiveStatus({ workspaceId, sessionId: session.id }, liveState) === null ? 1 : 0,
    ]),
  );
  // A session whose composer still holds unsent text ("editing" in the UI) keeps
  // the pencil status; it should sit right below live/pinned rows instead of
  // falling back to its last-message timestamp.
  const draftRanks = new Map(
    sessions.map((session) => [
      session.id,
      draftSessionKeys.has(workflowSessionKeyId({ workspaceId, sessionId: session.id })) ? 0 : 1,
    ]),
  );
  return sessions.filter((session) => !session.scheduledTask).sort((a, b) => {
    const liveDiff = (liveRanks.get(a.id) ?? 1) - (liveRanks.get(b.id) ?? 1);
    if (liveDiff !== 0) return liveDiff;
    const pinDiff = Number(b.pinned === true) - Number(a.pinned === true);
    if (pinDiff !== 0) return pinDiff;
    const draftDiff = (draftRanks.get(a.id) ?? 1) - (draftRanks.get(b.id) ?? 1);
    if (draftDiff !== 0) return draftDiff;
    return timestampOf(b) - timestampOf(a) || a.id.localeCompare(b.id);
  });
}

function workspaceGroupSortTimestamp(
  sessions: Session[],
  workspace: WorkspaceSummary,
): number {
  return sessions.reduce((latest, session) => Math.max(latest, sessionSortTimestamp(session)), 0) || workspace.updatedAt;
}

function clampPercent(percent: number | null | undefined): number | null {
  if (percent == null || !Number.isFinite(percent)) return null;
  return Math.min(100, Math.max(0, Math.round(percent)));
}

function runningProgressLabel(
  locale: Locale,
  percent: number | null | undefined,
): string {
  const clamped = clampPercent(percent);
  if (clamped == null) {
    return locale === 'en-US'
      ? 'Running, progress unknown'
      : '正在运行，进度未知';
  }
  return locale === 'en-US'
    ? `Running, progress ${clamped}%`
    : `正在运行，进度 ${clamped}%`;
}

function historyStatusLabel(
  locale: Locale,
  status: StatusTone | null,
  percent: number | null | undefined,
): string | undefined {
  if (!status) return undefined;
  if (status === 'running') return runningProgressLabel(locale, percent);
  if (status === 'waiting') return t(locale, 'sidebar.waitingInput');
  if (status === 'thinking') return t(locale, 'sidebar.thinking');
  if (status === 'unrun') return t(locale, 'sidebar.unrun');
  if (status === 'draft') return t(locale, 'sidebar.hasDraft');
  if (status === 'successUnread') return t(locale, 'sidebar.completedUnread');
  if (status === 'success') return t(locale, 'sidebar.completed');
  if (status === 'interrupted') return t(locale, 'sidebar.interrupted');
  return t(locale, 'sidebar.failed');
}

function historyStatusTone(
  session: Pick<Session, 'isWorkflow' | 'simple' | 'runStatus' | 'unreadCompletion'>,
  liveStatus: ReturnType<typeof sessionLiveStatus>,
  hasDraft = false,
): StatusTone | null {
  if (liveStatus === 'running') return 'running';
  if (liveStatus === 'waiting') return 'waiting';
  if (liveStatus === 'aiEditing') return 'thinking';
  // An unsent composer draft outranks the static run-result dot so the user can
  // spot sessions still holding text they have not sent.
  if (hasDraft) return 'draft';
  if (session.runStatus === 'success') {
    return session.unreadCompletion === true ? 'successUnread' : 'success';
  }
  if (session.runStatus === 'error') return 'failed';
  if (session.runStatus === 'interrupted') return 'interrupted';
  return session.isWorkflow && !session.simple ? 'unrun' : null;
}

function projectStatusClassName(tone: ProjectHealthTone): string {
  // Ring instead of a literal rgba() glow: the old shadows were hardcoded samples
  // of Tailwind's palette, so they never matched the themed status colors.
  if (tone === 'connected') return 'bg-status-success ring-2 ring-status-success/20';
  if (tone === 'failed') return 'bg-status-error ring-2 ring-status-error/20';
  if (tone === 'configured') return 'bg-status-warning ring-2 ring-status-warning/20';
  if (tone === 'detected') return 'bg-status-info ring-2 ring-status-info/20';
  return 'bg-fg-faint/40';
}

function deleteProtectionLabel(
  locale: Locale,
  reason: WorkflowDeleteProtectionReason,
): string | null {
  if (reason === 'running') return t(locale, 'sidebar.deleteBlockedRunning');
  if (reason === 'waiting') return t(locale, 'sidebar.deleteBlockedWaiting');
  if (reason === 'aiEditing') return t(locale, 'sidebar.deleteBlockedAiEditing');
  return null;
}

function historySessionForProtection(
  sessionId: string,
  workspaceId: string | null,
  sessions: Session[],
  sessionTree: Record<string, Session[]>,
): Pick<Session, 'id' | 'pinned'> {
  const source = workspaceId ? sessionTree[workspaceId] ?? sessions : sessions;
  return (
    source.find((session) => session.id === sessionId) ?? {
      id: sessionId,
    }
  );
}

function sessionMatchesSearch(
  session: Session,
  workspace: Pick<WorkspaceSummary, 'name' | 'path'> | undefined,
  query: string,
  fullTextMatchIds: Set<string> | null,
): boolean {
  if (!query) return true;

  // Summary fields (title / last-message preview / workspace identity) match
  // instantly without loading message bodies.
  if (
    [session.title, session.preview, workspace?.name, workspace?.path].some(
      (value) => value?.toLowerCase().includes(query) ?? false,
    )
  ) {
    return true;
  }

  // Full-text matches resolve asynchronously; `null` means "still searching".
  return fullTextMatchIds?.has(session.id) ?? false;
}

const sidebarTextButtonClassName =
  'group flex w-full items-center gap-3 rounded-sm px-3 py-2 text-left text-sm text-fg-dim transition-colors hover:text-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent/60 disabled:cursor-not-allowed disabled:opacity-40';

const sidebarPrimaryButtonClassName =
  'group flex min-h-8 w-full items-center gap-2.5 rounded-md bg-transparent px-3 py-1.5 text-left text-sm font-normal text-fg-dim transition-colors hover:bg-panel-2/50 hover:text-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent/60 disabled:cursor-not-allowed disabled:opacity-40';

function historySessionLightStyle(sessionKeyId: string): CSSProperties {
  // Stable per-session timing: list updates must not re-roll the animation.
  let seed = 2166136261;
  for (let index = 0; index < sessionKeyId.length; index += 1) {
    seed = Math.imul(seed ^ sessionKeyId.charCodeAt(index), 16777619) >>> 0;
  }
  // Spread similar IDs across the full phase range instead of clustering them.
  seed = Math.imul(seed ^ (seed >>> 16), 0x85ebca6b) >>> 0;
  seed = Math.imul(seed ^ (seed >>> 13), 0xc2b2ae35) >>> 0;
  seed = (seed ^ (seed >>> 16)) >>> 0;
  const duration = 2300 + (seed % 1101);
  const phase = ((seed >>> 16) + 0.5) / 65536;
  return {
    '--ugs-session-light-duration': `${duration}ms`,
    '--ugs-session-light-delay': `${-(duration * phase).toFixed(2)}ms`,
  } as CSSProperties;
}

function historySessionRowClassName(
  active: boolean,
  status: StatusTone | null,
  descendantLive = false,
): string {
  const selfLive = status === 'running' || status === 'thinking';
  return cn(
    'ugs-sidebar-session group flex h-[30px] w-full min-w-0 items-center gap-1.5 rounded px-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent/60',
    active
      ? 'ugs-sidebar-session--selected bg-panel-2 text-fg'
      : 'bg-transparent text-fg-dim hover:bg-panel-2/45 hover:text-fg',
    selfLive && 'ugs-sidebar-session--live',
    descendantLive && !selfLive && 'ugs-sidebar-session--descendant-live',
    'disabled:cursor-not-allowed disabled:opacity-50',
  );
}

function historySessionEditRowClassName(
  active: boolean,
  status: StatusTone | null,
  descendantLive = false,
): string {
  const selfLive = status === 'running' || status === 'thinking';
  return cn(
    'ugs-sidebar-session ugs-sidebar-session--editing group flex w-full flex-col items-start gap-1 rounded-md px-3 py-2 text-left transition-colors',
    active
      ? 'ugs-sidebar-session--selected bg-panel-2 text-fg'
      : 'bg-transparent text-fg-dim hover:bg-panel-2/45 hover:text-fg',
    selfLive && 'ugs-sidebar-session--live',
    descendantLive && !selfLive && 'ugs-sidebar-session--descendant-live',
  );
}

/** Live descendants (running or AI-editing) anywhere below this topic node. */
function liveDescendantCount(
  node: SessionForestNode,
  workspaceId: string | null,
  liveState: Parameters<typeof sessionLiveStatus>[1],
): number {
  let count = 0;
  for (const child of node.children) {
    const status = sessionLiveStatus(
      { workspaceId, sessionId: child.session.id },
      liveState,
    );
    if (status === 'running' || status === 'aiEditing') count += 1;
    count += liveDescendantCount(child, workspaceId, liveState);
  }
  return count;
}

function HistorySessionContent({
  session,
  status,
  label,
  percent,
  locale,
  childCount = 0,
  liveChildCount = 0,
  originLabel,
}: {
  session: Session;
  status: StatusTone | null;
  label?: string;
  percent?: number | null;
  locale: Locale;
  childCount?: number;
  /** Live descendants (running / AI-editing); shown as live/total on the badge. */
  liveChildCount?: number;
  originLabel?: string;
}) {
  const timestamp = session.updatedAt ?? session.createdAt;
  const time = formatTime(timestamp);
  // Older sessions need only a date in the row; the tooltip keeps the full time.
  const compactTime = time.includes(' ') ? time.split(' ')[0] : time;
  const progress = status === 'running' ? clampPercent(percent) : null;
  const details = [session.title, time, label,
    session.contextCompressed ? '上下文已压缩' : undefined, session.preview,
  ].filter(Boolean).join('\n');

  return (
    <span
      className="ugs-sidebar-meta flex w-full min-w-0 items-center gap-1.5 text-[11px] leading-4 text-inherit"
      data-session-status={status ?? 'none'}
      title={details}
    >
      <StatusIndicator label={label} tone={status} className="shrink-0" />
      {session.contextCompressed === true ? (
        <span role="img" aria-label="上下文已压缩" title="上下文已压缩"
          data-context-compressed="true" className="shrink-0 text-status-info">
          <Layers size={12} strokeWidth={1.8} aria-hidden="true" />
        </span>
      ) : null}
      {session.pinned === true && (
        <Pin size={12} aria-label={t(locale, 'sidebar.pinnedBadge')} className="shrink-0 text-accent" />
      )}
      <FavoriteMarker favorite={session.favorite === true} locale={locale} />
      <ScheduledTaskMarker scheduledTask={session.scheduledTask} locale={locale} />
      {originLabel ? (
        <span
          className="flex shrink-0 items-center text-accent-2"
          title={originLabel}
          aria-label={originLabel}
          data-topic-origin={session.topicOrigin?.kind}
        >
          <GitBranch size={11} strokeWidth={1.8} aria-hidden="true" />
        </span>
      ) : null}
      <SessionTitle title={session.title} />
      {childCount > 0 ? (
        <span
          className={cn(
            'shrink-0 rounded bg-panel-2 px-1 text-[11px] leading-4 tabular-nums',
            liveChildCount > 0 ? 'text-status-running' : 'text-fg-faint',
          )}
          title={
            liveChildCount > 0
              ? tArgs(locale, 'sidebar.topicChildLiveBadge', {
                  running: liveChildCount,
                  total: childCount,
                })
              : t(locale, 'sidebar.topicChildBadge')
          }
        >
          {liveChildCount > 0 ? `${liveChildCount}/${childCount}` : childCount}
        </span>
      ) : null}
      {progress != null ? (
        <span className="ugs-sidebar-session-summary shrink-0 tabular-nums">{progress}%</span>
      ) : null}
      <time dateTime={new Date(timestamp).toISOString()} title={time} className="shrink-0 tabular-nums text-fg-faint">
        {compactTime}
      </time>
    </span>
  );
}

function FavoriteMarker({
  favorite,
  locale,
}: {
  favorite: boolean;
  locale: Locale;
}) {
  if (!favorite) return null;
  return (
    <Star
      size={12}
      aria-label={t(locale, 'sidebar.favoriteBadge')}
      className="shrink-0 fill-accent text-accent"
    />
  );
}

function ScheduledTaskMarker({
  scheduledTask,
  locale,
}: {
  scheduledTask?: ScheduledTaskConfig;
  locale: Locale;
}) {
  if (!scheduledTask?.enabled) return null;
  return (
    <AlarmClock
      size={12}
      aria-label={t(locale, 'sidebar.scheduleBadge')}
      className="shrink-0 text-accent-2"
    />
  );
}

export default function Sidebar({
  projectScoped = false,
}: {
  projectScoped?: boolean;
}) {
  const locale = useStore((s) => s.locale);
  const assetCenterEnabled = useStore((s) => s.assetCenterEnabled);
  const sessions = useStore((s) => s.sessions);
  const historyReady = useStore((s) => s.historyReady);
  const historyError = useStore((s) => s.historyError);
  const historyRootPath = useStore((s) => s.historyRootPath);
  const workspaces = useStore((s) => s.workspaces);
  const sessionTree = useStore((s) => s.sessionTree);
  const activeWorkspaceId = useStore((s) => s.activeWorkspaceId);
  const selectedWorkspaceIdRaw = useStore((s) => s.selectedWorkspaceId);
  // The top switcher follows an explicit, navigation-only selection that does
  // NOT change when the user opens a session in another workspace. Fall back to
  // the active workspace before history init populates it.
  const selectedWorkspaceId = selectedWorkspaceIdRaw ?? activeWorkspaceId;
  const scopedWorkspaceId = projectScoped ? selectedWorkspaceId : null;
  const activeSessionId = useStore((s) => s.activeSessionId);
  const composerDraft = useStore((s) => s.composerDraft);
  const composerDrafts = useStore((s) => s.composerDrafts);
  const runningSessions = useStore((s) => s.runningSessions);
  const runningSessionProgress = useStore((s) => s.runningSessionProgress);
  const aiEditingSessions = useStore((s) => s.aiEditingSessions);
  const chattingSessions = useStore((s) => s.chattingSessions);
  const waitingInputSessions = useStore((s) => s.waitingInputSessions);
  const jobSessions = useStore((s) => s.jobSessions);
  const jobSessionProgress = useStore((s) => s.jobSessionProgress);
  const newSession = useStore((s) => s.newSession);
  const createTopicChildSession = useStore((s) => s.createTopicChildSession);
  const setSessionTopicParent = useStore((s) => s.setSessionTopicParent);
  const setWorkspace = useStore((s) => s.setWorkspace);
  const selectSession = useStore((s) => s.selectSession);
  const deleteSession = useStore((s) => s.deleteSession);
  const deleteWorkspaceHistory = useStore((s) => s.deleteWorkspaceHistory);
  const assets = useSyncExternalStore(subscribeAssets, getAssets);
  const cliUpdate = useSyncExternalStore(
    subscribeCliUpdateStatus,
    getCliUpdateSnapshot,
  );
  const renameWorkflowSession = useStore((s) => s.renameWorkflowSession);
  const setSessionPinned = useStore((s) => s.setSessionPinned);
  const setWorkflowFavoriteSession = useStore(
    (s) => s.setWorkflowFavoriteSession,
  );
  const setWorkflowScheduledTaskSession = useStore(
    (s) => s.setWorkflowScheduledTaskSession,
  );
  const [settingsOpen, setSettingsOpen] = useState(false);
  const { surface, setSurface } = useMainSurface();
  const botsSnapshot = useSyncExternalStore(subscribeBots, getBotsSnapshot);
  const totalNeedsYou = botsSnapshot.bots.reduce((count, bot) => count + needsYouCount(bot), 0);
  const [projectSettingsWorkspace, setProjectSettingsWorkspace] =
    useState<WorkspaceSummary | null>(null);
  const [projectScanCache, setProjectScanCache] = useState<
    Record<string, ProjectScanCacheEntry>
  >({});
  const [remoteConnectionStates, setRemoteConnectionStates] = useState<
    Record<string, RemoteWorkspaceConnectionState>
  >({});
  const [workspaceLimits, setWorkspaceLimits] = useState<Record<string, number>>({});
  const [collapsedWorkspaces, setCollapsedWorkspaces] = useState<
    Record<string, boolean>
  >({});
  const [sessionViewMode, setSessionViewMode] =
    useState<SessionViewMode>(readSessionViewMode);
  const [collapsedTopics, setCollapsedTopics] = useState<Set<string>>(
    () => new Set(),
  );
  const [expandedChildLists, setExpandedChildLists] = useState<Set<string>>(
    () => new Set(),
  );
  const [flatLimit, setFlatLimit] = useState(WORKFLOW_HISTORY_PAGE_SIZE);
  const [searchQuery, setSearchQuery] = useState('');
  const [fullTextMatches, setFullTextMatches] = useState<{
    query: string;
    ids: Set<string>;
  } | null>(null);
  const scopedAssets = useMemo(
    () =>
      assets.filter((asset) =>
        isOutputAsset(asset) && assetMatchesWorkspace(asset, activeWorkspaceId),
      ),
    [activeWorkspaceId, assets],
  );
  const assetTotalCount = scopedAssets.length;
  const assetActiveCount = scopedAssets.filter(
    (asset) => asset.status === 'pending',
  ).length;
  const remoteWorkspaceTargets = useMemo(
    () =>
      workspaces
        .filter((workspace) => isRemoteWorkspacePath(workspace.path))
        .map((workspace) => ({
          workspaceId: workspace.id,
          path: workspace.path,
        })),
    [workspaces],
  );

  // Keep the asset-center badge fresh even when its modal is closed. The
  // registry is otherwise only hydrated from disk when the artifacts page mounts,
  // which is why the count used to read 0 until the panel was opened. We poll
  // on a relaxed interval (not real-time, but no longer indefinitely stale).
  const assetBadgeCwd = useMemo(() => {
    const activeWorkspace = activeWorkspaceId
      ? workspaces.find((workspace) => workspace.id === activeWorkspaceId)
      : null;
    return activeWorkspace?.path?.trim() || null;
  }, [activeWorkspaceId, workspaces]);

  useEffect(() => {
    if (!assetCenterEnabled || !tauriAvailable()) return;
    let cancelled = false;
    const refresh = () => {
      void listCachedAssets(assetBadgeCwd)
        .then((files) => {
          if (!cancelled) mergeCachedAssetsFromDisk(files, activeWorkspaceId);
        })
        .catch(() => {});
    };
    refresh();
    const timer = window.setInterval(refresh, 15000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [activeWorkspaceId, assetBadgeCwd, assetCenterEnabled]);

  useEffect(() => {
    if (!assetCenterEnabled && surface === 'artifacts') setSurface('chat');
  }, [assetCenterEnabled, surface, setSurface]);

  useEffect(() => {
    if (remoteWorkspaceTargets.length === 0) {
      setRemoteConnectionStates({});
      return;
    }

    let cancelled = false;
    const controller = new AbortController();
    const targetIds = new Set(
      remoteWorkspaceTargets.map((target) => target.workspaceId),
    );

    setRemoteConnectionStates((prev) => {
      const next: Record<string, RemoteWorkspaceConnectionState> = {};
      for (const target of remoteWorkspaceTargets) {
        next[target.workspaceId] =
          prev[target.workspaceId] ?? {
            status: 'checking',
            checkedAt: Date.now(),
          };
      }
      return next;
    });

    const refresh = () => {
      for (const target of remoteWorkspaceTargets) {
        void checkRemoteWorkspaceConnection(target.path, controller.signal)
          .then((result) => {
            if (cancelled || !targetIds.has(target.workspaceId)) return;
            setRemoteConnectionStates((prev) => ({
              ...prev,
              [target.workspaceId]: result,
            }));
          })
          .catch((err) => {
            if (cancelled || !targetIds.has(target.workspaceId)) return;
            setRemoteConnectionStates((prev) => ({
              ...prev,
              [target.workspaceId]: {
                status: 'failed',
                detail: err instanceof Error ? err.message : String(err),
                checkedAt: Date.now(),
              },
            }));
          });
      }
    };

    refresh();
    const timer = window.setInterval(
      refresh,
      REMOTE_WORKSPACE_STATUS_CHECK_INTERVAL_MS,
    );
    return () => {
      cancelled = true;
      controller.abort();
      window.clearInterval(timer);
    };
  }, [remoteWorkspaceTargets]);

  // ── Context menu for session actions ─────────────────────────────────────
  type MenuState =
    | null
    | {
        x: number;
        y: number;
        sessionId: string;
        workspaceId: string | null;
        title: string;
        isWorkflow: boolean;
        simple: boolean;
        favorite: boolean;
        scheduledTask?: ScheduledTaskConfig;
        parentSessionId?: string | null;
      };
  const [menu, setMenu] = useState<MenuState>(null);
  const [scheduleDialog, setScheduleDialog] = useState<{
    sessionId: string;
    workspaceId: string | null;
    title: string;
    scheduledTask?: ScheduledTaskConfig;
  } | null>(null);
  const [renaming, setRenaming] = useState<{
    sessionId: string;
    workspaceId: string | null;
    originalTitle: string;
  } | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [renameError, setRenameError] = useState<string | null>(null);
  const [renameSaving, setRenameSaving] = useState(false);
  const [workspaceMenu, setWorkspaceMenu] = useState<{
    x: number;
    y: number;
    workspace: WorkspaceSummary;
  } | null>(null);
  const [workspaceRemoveConfirm, setWorkspaceRemoveConfirm] =
    useState<WorkspaceSummary | null>(null);
  // 云端项目已退役：保留原代码，不再执行。
  //   const [remoteDialog, setRemoteDialog] = useState<{
  //     existing: RemoteWorkspaceConfig | null;
  //   } | null>(null);

  const menuDeleteProtectionReason = useMemo(() => {
    if (!menu) return null;
    const targetWorkspaceId = menu.workspaceId ?? activeWorkspaceId ?? null;
    const session = historySessionForProtection(
      menu.sessionId,
      targetWorkspaceId,
      sessions,
      sessionTree,
    );
    return workflowDeleteProtectionReason(session, targetWorkspaceId, {
      runningSessions,
      aiEditingSessions,
      chattingSessions,
    });
  }, [
    activeWorkspaceId,
    aiEditingSessions,
    chattingSessions,
    menu,
    runningSessions,
    sessions,
    sessionTree,
  ]);

  const workspaceMenuDeleteDisabledReason = useMemo(() => {
    if (!workspaceMenu) return null;
    const hasLiveSession = [
      ...runningSessions,
      ...aiEditingSessions,
      ...chattingSessions,
    ].some((sessionKey) => sessionKey.workspaceId === workspaceMenu.workspace.id);
    return hasLiveSession
      ? t(locale, 'sidebar.removeWorkspaceHistoryBlocked')
      : null;
  }, [
    aiEditingSessions,
    chattingSessions,
    locale,
    runningSessions,
    workspaceMenu,
  ]);

  const onSessionContextMenu = useCallback(
    (
      event: React.MouseEvent,
      sessionId: string,
      workspaceId: string | null,
      title: string,
      isWorkflow: boolean,
      simple: boolean,
      favorite: boolean,
      scheduledTask?: ScheduledTaskConfig,
      parentSessionId?: string | null,
    ) => {
      event.preventDefault();
      event.stopPropagation();
      const aside = event.currentTarget.closest('aside');
      if (!aside) return;
      const rect = aside.getBoundingClientRect();
      setWorkspaceMenu(null);
      setMenu({
        x: event.clientX - rect.left,
        y: event.clientY - rect.top,
        sessionId,
        workspaceId,
        title,
        isWorkflow,
        simple,
        favorite,
        scheduledTask,
        parentSessionId,
      });
    },
    [],
  );

  const openWorkspaceMenu = useCallback(
    (event: React.MouseEvent, workspace: WorkspaceSummary) => {
      const aside = event.currentTarget.closest('aside');
      if (!aside) return;
      const rect = aside.getBoundingClientRect();
      setMenu(null);
      setWorkspaceMenu({
        x: event.clientX - rect.left,
        y: event.clientY - rect.top,
        workspace,
      });
    },
    [],
  );

  const onWorkspaceContextMenu = useCallback(
    (event: React.MouseEvent, workspace: WorkspaceSummary) => {
      event.preventDefault();
      event.stopPropagation();
      openWorkspaceMenu(event, workspace);
    },
    [openWorkspaceMenu],
  );

  const onWorkspaceMoreClick = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>, workspace: WorkspaceSummary) => {
      event.preventDefault();
      event.stopPropagation();
      openWorkspaceMenu(event, workspace);
    },
    [openWorkspaceMenu],
  );

  const handleOpenWorkspaceDirectory = useCallback((path: string) => {
    const trimmed = path.trim();
    setWorkspaceMenu(null);
    if (!trimmed || isRemoteWorkspacePath(trimmed)) return;
    void openWorkspaceDirectory(trimmed).then((opened) => {
      if (!opened && typeof window !== 'undefined') {
        window.alert(t(locale, 'sidebar.cannotOpenBrowser'));
      }
    });
  }, [locale]);

  const handleOpenWorkspaceSettings = useCallback(() => {
    if (!workspaceMenu) return;
    setProjectSettingsWorkspace(workspaceMenu.workspace);
    setWorkspaceMenu(null);
  }, [workspaceMenu]);

  const handleRemoveWorkspaceHistory = useCallback(() => {
    if (!workspaceMenu) return;
    if (workspaceMenuDeleteDisabledReason) {
      window.alert(workspaceMenuDeleteDisabledReason);
      setWorkspaceMenu(null);
      return;
    }
    const { workspace } = workspaceMenu;
    setWorkspaceMenu(null);
    setWorkspaceRemoveConfirm(workspace);
  }, [workspaceMenu, workspaceMenuDeleteDisabledReason]);

  const handleCancelRemoveWorkspaceHistory = useCallback(() => {
    setWorkspaceRemoveConfirm(null);
  }, []);

  const handleConfirmRemoveWorkspaceHistory = useCallback(() => {
    if (!workspaceRemoveConfirm) return;
    const state = useStore.getState();
    const hasLiveSession = [
      ...state.runningSessions,
      ...state.aiEditingSessions,
      ...state.chattingSessions,
    ].some((sessionKey) => sessionKey.workspaceId === workspaceRemoveConfirm.id);
    if (hasLiveSession) {
      window.alert(t(locale, 'sidebar.removeWorkspaceHistoryBlocked'));
      setWorkspaceRemoveConfirm(null);
      return;
    }
    deleteWorkspaceHistory(workspaceRemoveConfirm.id);
    setWorkspaceRemoveConfirm(null);
  }, [deleteWorkspaceHistory, locale, workspaceRemoveConfirm]);

  const menuTopicChildCount = useMemo(() => {
    if (!menu) return 0;
    const targetWorkspaceId = menu.workspaceId ?? activeWorkspaceId ?? null;
    const list = targetWorkspaceId
      ? sessionTree[targetWorkspaceId] ?? []
      : sessions;
    const descendants = new Set<string>([menu.sessionId]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const item of list) {
        if (
          item.parentSessionId &&
          descendants.has(item.parentSessionId) &&
          !descendants.has(item.id)
        ) {
          descendants.add(item.id);
          changed = true;
        }
      }
    }
    descendants.delete(menu.sessionId);
    return descendants.size;
  }, [activeWorkspaceId, menu, sessionTree, sessions]);

  const handleDelete = useCallback(() => {
    if (!menu) return;
    const targetSessionId = menu.sessionId;
    const targetWorkspaceMenuId = menu.workspaceId;
    const targetTitle = menu.title;
    const state = useStore.getState();
    const targetWorkspaceId =
      targetWorkspaceMenuId ?? state.activeWorkspaceId ?? null;
    const session = historySessionForProtection(
      targetSessionId,
      targetWorkspaceId,
      state.sessions,
      state.sessionTree,
    );
    const protectionReason = workflowDeleteProtectionReason(
      session,
      targetWorkspaceId,
      state,
    );
    const protectionMessage = deleteProtectionLabel(locale, protectionReason);
    if (protectionMessage) {
      window.alert(protectionMessage);
      setMenu(null);
      return;
    }

    // Children are independent records: deleting a topic releases them as new
    // roots instead of cascading, so one click can never wipe a whole tree.
    const confirmed = window.confirm(
      menuTopicChildCount > 0
        ? tArgs(locale, 'sidebar.deleteTopicConfirm', {
            title: targetTitle,
            count: menuTopicChildCount,
          })
        : t(locale, 'sidebar.deleteConfirm').replace('{title}', targetTitle),
    );
    if (confirmed) {
      deleteSession(targetSessionId, targetWorkspaceMenuId ?? undefined);
      if (
        renaming?.sessionId === targetSessionId &&
        renaming.workspaceId === targetWorkspaceMenuId
      ) {
        setRenaming(null);
        setRenameDraft('');
        setRenameError(null);
        setRenameSaving(false);
      }
    }
    setMenu(null);
  }, [menu, locale, menuTopicChildCount, deleteSession, renaming]);

  const menuPinned = menu
    ? historySessionForProtection(
        menu.sessionId,
        menu.workspaceId ?? activeWorkspaceId ?? null,
        sessions,
        sessionTree,
      )?.pinned === true
    : false;

  const handleTogglePinned = useCallback(() => {
    if (!menu) return;
    void setSessionPinned(
      menu.sessionId,
      menu.workspaceId ?? activeWorkspaceId,
      !menuPinned,
    );
    setMenu(null);
  }, [menu, menuPinned, activeWorkspaceId, setSessionPinned]);

  const handleCreateChildSession = useCallback(
    async (session: Session, workspaceId: string | null, depth: number) => {
      if (!workspaceId) return;
      if (depth >= MAX_SESSION_TREE_DEPTH) {
        window.alert(t(locale, 'sidebar.topicDepthLimit'));
        return;
      }
      setSearchQuery('');
      const childId = await createTopicChildSession(session.id, workspaceId);
      if (!childId) {
        window.alert(t(locale, 'sidebar.topicUpdateFailed'));
        return;
      }
      setSurface('chat');
    },
    [createTopicChildSession, locale, setSurface],
  );

  const handlePromoteToTopic = useCallback(async () => {
    if (!menu?.parentSessionId) return;
    const workspaceId = menu.workspaceId ?? activeWorkspaceId ?? null;
    const sessionId = menu.sessionId;
    setMenu(null);
    const ok = await setSessionTopicParent(sessionId, workspaceId, null);
    if (!ok) window.alert(t(locale, 'sidebar.topicUpdateFailed'));
  }, [activeWorkspaceId, locale, menu, setSessionTopicParent]);

  const toggleTopicCollapsed = useCallback((sessionId: string) => {
    setCollapsedTopics((prev) => {
      const next = new Set(prev);
      if (next.has(sessionId)) next.delete(sessionId);
      else next.add(sessionId);
      return next;
    });
  }, []);

  const toggleChildListExpanded = useCallback((sessionId: string) => {
    setExpandedChildLists((prev) => {
      const next = new Set(prev);
      if (next.has(sessionId)) next.delete(sessionId);
      else next.add(sessionId);
      return next;
    });
  }, []);

  const toggleSessionViewMode = useCallback(() => {
    setSessionViewMode((mode) => (mode === 'tree' ? 'flat' : 'tree'));
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem(SESSION_VIEW_STORAGE_KEY, sessionViewMode);
    } catch {
      // Storage can be unavailable (private mode); the view still works for
      // this session, it just won't be remembered.
    }
  }, [sessionViewMode]);

  const handleToggleFavorite = useCallback(() => {
    if (!menu) return;
    void setWorkflowFavoriteSession(
      menu.sessionId,
      menu.workspaceId,
      !menu.favorite,
    );
    setMenu(null);
  }, [menu, setWorkflowFavoriteSession]);

  const handleOpenSchedule = useCallback(() => {
    if (!menu?.favorite) return;
    setScheduleDialog({
      sessionId: menu.sessionId,
      workspaceId: menu.workspaceId,
      title: menu.title,
      scheduledTask: menu.scheduledTask,
    });
    setMenu(null);
  }, [menu]);

  const handleSaveSchedule = useCallback(
    async (scheduledTask: ScheduledTaskConfig) => {
      if (!scheduleDialog) return;
      await setWorkflowScheduledTaskSession(
        scheduleDialog.sessionId,
        scheduleDialog.workspaceId,
        scheduledTask,
      );
      setScheduleDialog((current) =>
        current
          ? {
              ...current,
              scheduledTask,
            }
          : current,
      );
    },
    [scheduleDialog, setWorkflowScheduledTaskSession],
  );

  const handleDeleteSchedule = useCallback(async () => {
    if (!scheduleDialog) return;
    await setWorkflowScheduledTaskSession(
      scheduleDialog.sessionId,
      scheduleDialog.workspaceId,
      null,
    );
    setScheduleDialog((current) =>
      current ? { ...current, scheduledTask: undefined } : current,
    );
  }, [scheduleDialog, setWorkflowScheduledTaskSession]);

  const handleStartRename = useCallback(() => {
    if (!menu) return;
    setRenaming({
      sessionId: menu.sessionId,
      workspaceId: menu.workspaceId,
      originalTitle: menu.title,
    });
    setRenameDraft(menu.title);
    setRenameError(null);
    setRenameSaving(false);
    setMenu(null);
  }, [menu]);

  const cancelRename = useCallback(() => {
    if (renameSaving) return;
    setRenaming(null);
    setRenameDraft('');
    setRenameError(null);
  }, [renameSaving]);

  const saveRename = useCallback(
    async (
      session: Session,
      workspaceId: string | null,
      siblingSessions: Session[],
    ) => {
      if (
        !renaming ||
        renameSaving ||
        renaming.sessionId !== session.id ||
        renaming.workspaceId !== workspaceId
      ) {
        return;
      }

      const trimmed = renameDraft.trim();
      if (!trimmed) {
        setRenameError(t(locale, 'sidebar.renameErrorEmpty'));
        return;
      }
      if (trimmed.length > MAX_SESSION_RENAME_LENGTH) {
        setRenameError(t(locale, 'sidebar.renameErrorTooLong'));
        return;
      }
      if (trimmed === renaming.originalTitle.trim()) {
        cancelRename();
        return;
      }
      const duplicate = siblingSessions.some(
        (item) =>
          item.id !== session.id &&
          item.title.trim() === trimmed,
      );
      if (duplicate) {
        setRenameError(t(locale, 'sidebar.renameErrorDuplicate'));
        return;
      }

      setRenameSaving(true);
      setRenameError(null);
      try {
        await renameWorkflowSession(session.id, workspaceId, trimmed);
        setRenaming(null);
        setRenameDraft('');
      } catch {
        setRenameError(t(locale, 'sidebar.renameErrorSave'));
      } finally {
        setRenameSaving(false);
      }
    },
    [
      cancelRename,
      locale,
      renameDraft,
      renameSaving,
      renameWorkflowSession,
      renaming,
    ],
  );

  /** Close the context menu on Escape. */
  useEffect(() => {
    if (!menu && !workspaceMenu && !workspaceRemoveConfirm) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMenu(null);
        setWorkspaceMenu(null);
        setWorkspaceRemoveConfirm(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [menu, workspaceMenu, workspaceRemoveConfirm]);

  useEffect(() => {
    const targets = workspaces.filter((workspace) => {
      const path = workspace.path?.trim();
      if (!path) return false;
      if (isRemoteWorkspacePath(path)) return false;
      return projectScanCache[workspace.id]?.path !== path;
    });
    if (targets.length === 0) return;

    let cancelled = false;
    setProjectScanCache((prev) => {
      const next = { ...prev };
      for (const workspace of targets) {
        next[workspace.id] = { path: workspace.path.trim(), scan: null };
      }
      return next;
    });
    for (const workspace of targets) {
      const path = workspace.path.trim();
      void scanProjectEnvironment(path)
        .then((scan) => {
          if (cancelled) return;
          setProjectScanCache((prev) => ({
            ...prev,
            [workspace.id]: { path, scan },
          }));
        })
        .catch(() => {
          if (cancelled) return;
          setProjectScanCache((prev) => ({
            ...prev,
            [workspace.id]: { path, scan: null },
          }));
        });
    }

    return () => {
      cancelled = true;
    };
  }, [projectScanCache, workspaces]);

  const handleProjectWorkspaceUpdated = useCallback(
    (updated: WorkspaceSummary) => {
      setProjectSettingsWorkspace((current) =>
        current?.id === updated.id ? updated : current,
      );
    },
    [],
  );

  const handleBrowseLocalWorkspace = useCallback(async () => {
    const path = await pickFolder(t(locale, 'workspace.chooseFolder'));
    if (!path) return;
    const key = workspacePathKey(path);
    const existing = useStore
      .getState()
      .workspaces.find(
        (workspace) =>
          workspace.path && workspacePathKey(workspace.path) === key,
      );
    if (existing) {
      window.alert(
        t(locale, 'workspaceList.alreadyExists').replace(
          '{name}',
          existing.name,
        ),
      );
    }
    setWorkspace(path);
  }, [locale, setWorkspace]);

  // Open the cloud-project dialog. With a path, edits that existing remote
  // project; without one, creates a new remote project.
  // 云端项目已退役：保留原代码，不再执行。
  //   const handleOpenRemoteDialog = useCallback((existingPath?: string) => {
  //     const id = existingPath ? remoteWorkspaceIdFromPath(existingPath) : '';
  //     setRemoteDialog({ existing: id ? getRemoteWorkspace(id) : null });
  //   }, []);
  //
  //   // After saving a remote project, register/select it like any workspace; its
  //   // synthetic remote://<id> path flows through the normal selection path.
  //   const handleRemoteSaved = useCallback(
  //     (remotePath: string, config: RemoteWorkspaceConfig) => {
  //       setWorkspace(remotePath);
  //       void historyStore
  //         .resolveWorkspaceByPath(remotePath)
  //         .then((ws) => historyStore.renameWorkspace(ws.id, config.label))
  //         .catch(() => {
  //           /* naming is best-effort */
  //         });
  //     },
  //     [setWorkspace],
  //   );

  const loadMoreWorkspace = useCallback((workspaceId: string) => {
    setWorkspaceLimits((prev) => ({
      ...prev,
      [workspaceId]:
        (prev[workspaceId] ?? WORKFLOW_HISTORY_PAGE_SIZE) +
        WORKFLOW_HISTORY_PAGE_SIZE,
    }));
  }, []);

  const collapseWorkspace = useCallback((workspaceId: string) => {
    setWorkspaceLimits((prev) => ({
      ...prev,
      [workspaceId]: Math.max(
        WORKFLOW_HISTORY_PAGE_SIZE,
        (prev[workspaceId] ?? WORKFLOW_HISTORY_PAGE_SIZE) -
          WORKFLOW_HISTORY_PAGE_SIZE,
      ),
    }));
  }, []);

  const toggleWorkspaceCollapsed = useCallback((workspaceId: string) => {
    setCollapsedWorkspaces((prev) => ({
      ...prev,
      [workspaceId]: !prev[workspaceId],
    }));
  }, []);

  const loadMoreFlat = useCallback(() => {
    setFlatLimit((prev) => prev + WORKFLOW_HISTORY_PAGE_SIZE);
  }, []);

  const collapseFlat = useCallback(() => {
    setFlatLimit((prev) =>
      Math.max(WORKFLOW_HISTORY_PAGE_SIZE, prev - WORKFLOW_HISTORY_PAGE_SIZE),
    );
  }, []);

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const isSearching = normalizedQuery.length > 0;
  const sidebarLiveState = useMemo(
    () => ({
      runningSessions,
      aiEditingSessions,
      chattingSessions,
      waitingInputSessions,
      jobSessions,
    }),
    [
      aiEditingSessions,
      chattingSessions,
      jobSessions,
      runningSessions,
      waitingInputSessions,
    ],
  );
  const scheduledSessions = useMemo(
    () => collectScheduledSessions(sessions, sessionTree, activeWorkspaceId),
    [sessions, sessionTree, activeWorkspaceId],
  );
  const { running: scheduledRunning, completed: scheduledCompleted } = useMemo(() => {
    let running = 0;
    let completed = 0;
    for (const { session, workspaceId } of scheduledSessions) {
      if (sessionLiveStatus({ workspaceId, sessionId: session.id }, sidebarLiveState)) running++;
      else if (session.runStatus === 'success') completed++;
    }
    return { running, completed };
  }, [scheduledSessions, sidebarLiveState]);

  // Session keys whose composer still holds unsent text. The active session's
  // draft lives in `composerDraft` (only flushed into `composerDrafts` on
  // switch), so override its key with the live value to stay current.
  const draftSessionKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const [key, value] of Object.entries(composerDrafts ?? {})) {
      if (typeof value === 'string' && value.trim().length > 0) keys.add(key);
    }
    const activeKey = workflowSessionKeyId({
      workspaceId: activeWorkspaceId ?? null,
      sessionId: activeSessionId ?? null,
    });
    if ((composerDraft ?? '').trim().length > 0) keys.add(activeKey);
    else keys.delete(activeKey);
    return keys;
  }, [composerDraft, composerDrafts, activeWorkspaceId, activeSessionId]);

  const scopedWorkspaces = useMemo(
    () =>
      scopedWorkspaceId
        ? workspaces.filter((workspace) => workspace.id === scopedWorkspaceId)
        : workspaces,
    [scopedWorkspaceId, workspaces],
  );

  // Workspace ids to full-text search against the typed query. A project-scoped
  // sidebar searches only that workspace; otherwise every workspace is searched.
  const searchWorkspaceIds = useMemo(
    () =>
      (scopedWorkspaces.length > 0 ? scopedWorkspaces : workspaces).map(
        (workspace) => workspace.id,
      ),
    [scopedWorkspaces, workspaces],
  );

  // Full-text (title + every message body) results are async. Keep them keyed to
  // the query so a fresh keystroke never flashes the previous query's matches;
  // `null` means "still resolving" for the current query.
  const resolvedFullTextIds =
    fullTextMatches?.query === normalizedQuery ? fullTextMatches.ids : null;
  const searchPending = isSearching && resolvedFullTextIds === null;

  useEffect(() => {
    if (!normalizedQuery) {
      setFullTextMatches(null);
      return;
    }
    if (searchWorkspaceIds.length === 0) {
      // No workspaces to search (legacy flat history): fall back to the
      // summary-only matcher rather than hanging in a pending state.
      setFullTextMatches({ query: normalizedQuery, ids: new Set() });
      return;
    }
    let cancelled = false;
    const reader: SessionReader = {
      listSessions: (workspaceId) =>
        historyStore.listSessions(workspaceId).then((rows) =>
          rows.map((row) => ({
            sessionId: row.sessionId ?? row.id,
            title: row.title,
            updatedAt:
              typeof row.updatedAt === 'number'
                ? row.updatedAt
                : Date.parse(String(row.updatedAt)) || 0,
          })),
        ),
      getSession: (workspaceId, sessionId) =>
        historyStore
          .getSession(workspaceId, sessionId)
          .then((record) => (record ? { messages: record.messages } : null)),
    };
    const timer = window.setTimeout(async () => {
      const ids = new Set<string>();
      for (const workspaceId of searchWorkspaceIds) {
        if (cancelled) return;
        const matches = await searchSessionIdsIndexed(
          reader,
          workspaceId,
          normalizedQuery,
        ).catch(() => new Set<string>());
        if (cancelled) return;
        for (const id of matches) ids.add(id);
      }
      if (!cancelled) setFullTextMatches({ query: normalizedQuery, ids });
    }, 200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [normalizedQuery, searchWorkspaceIds]);

  const totalTreeSessions = useMemo(
    () =>
      scopedWorkspaces.reduce(
        (count, workspace) => count + (sessionTree[workspace.id]?.length ?? 0),
        0,
      ),
    [scopedWorkspaces, sessionTree],
  );

  const historyFlatSessions = useMemo(
    () =>
      sortHistorySessions(sessions, null, sidebarLiveState, draftSessionKeys),
    [sessions, sidebarLiveState, draftSessionKeys],
  );

  const hasHistory =
    scopedWorkspaces.length > 0 ? totalTreeSessions > 0 : sessions.length > 0;
  const showHistorySearch = !historyReady || hasHistory || isSearching;
  const isHistoryEmpty = historyReady && !hasHistory;

  useEffect(() => {
    if (isHistoryEmpty && searchQuery.length > 0) {
      setSearchQuery('');
    }
  }, [isHistoryEmpty, searchQuery.length]);

  const filteredWorkspaces = useMemo(
    () =>
      scopedWorkspaces
        .map((workspace) => {
          const treeSessions = sessionTree[workspace.id] ?? [];
          // A topic ranks by the newest activity anywhere in its subtree, so a
          // parent whose child was touched today floats above stale topics.
          const tabSessions = sortHistorySessions(
            treeSessions,
            workspace.id,
            sidebarLiveState,
            draftSessionKeys,
            sessionSubtreeSortTimestamps(treeSessions, sessionSortTimestamp),
          );
          // Build before filtering: pruning keeps the ancestor chain of a
          // matching child, which a pre-filtered list could no longer supply.
          const forest = buildSessionForest(tabSessions);
          const matchedForest = normalizedQuery
            ? pruneSessionForest(forest, (session) =>
                sessionMatchesSearch(
                  session,
                  workspace,
                  normalizedQuery,
                  resolvedFullTextIds,
                ),
              )
            : forest;
          return {
            workspace,
            tabSessions,
            forest: matchedForest,
            sessions: normalizedQuery
              ? tabSessions.filter((session) =>
                  sessionMatchesSearch(
                    session,
                    workspace,
                    normalizedQuery,
                    resolvedFullTextIds,
                  ),
                )
              : tabSessions,
          };
        })
        .filter((group) => {
          if (normalizedQuery) return group.sessions.length > 0;
          return group.tabSessions.length > 0;
        })
        .sort((a, b) => {
          const pinDiff =
            Number(b.sessions.some((session) => session.pinned === true)) -
            Number(a.sessions.some((session) => session.pinned === true));
          if (pinDiff !== 0) return pinDiff;
          // Explicit workspace switches (top-left switcher / group header)
          // move that group to the top. Session clicks keep selectedWorkspaceId,
          // so opening or running a session never reorders groups.
          const selectedDiff =
            (a.workspace.id === selectedWorkspaceId ? 0 : 1) -
            (b.workspace.id === selectedWorkspaceId ? 0 : 1);
          if (selectedDiff !== 0) return selectedDiff;
          const timeDiff =
            workspaceGroupSortTimestamp(b.sessions, b.workspace) -
            workspaceGroupSortTimestamp(a.sessions, a.workspace);
          if (timeDiff !== 0) return timeDiff;
          return a.workspace.id.localeCompare(b.workspace.id);
        }),
    [
      selectedWorkspaceId,
      normalizedQuery,
      resolvedFullTextIds,
      scopedWorkspaces,
      sessionTree,
      sidebarLiveState,
      draftSessionKeys,
    ],
  );

  const filteredFlatSessions = useMemo(
    () =>
      normalizedQuery
        ? historyFlatSessions.filter((session) =>
            sessionMatchesSearch(
              session,
              undefined,
              normalizedQuery,
              resolvedFullTextIds,
            ),
          )
        : historyFlatSessions,
    [normalizedQuery, resolvedFullTextIds, historyFlatSessions],
  );

  // Legacy flat history (no workspace buckets) still gets a tree when its
  // records carry parent ids; pruning behaves exactly like the grouped path.
  const historyForest = useMemo(
    () => buildSessionForest(historyFlatSessions),
    [historyFlatSessions],
  );
  const filteredFlatForest = useMemo(
    () =>
      normalizedQuery
        ? pruneSessionForest(historyForest, (session) =>
            sessionMatchesSearch(
              session,
              undefined,
              normalizedQuery,
              resolvedFullTextIds,
            ),
          )
        : historyForest,
    [historyForest, normalizedQuery, resolvedFullTextIds],
  );

  const isTopicCollapsed = useCallback(
    (sessionId: string) =>
      !isSearching && collapsedTopics.has(sessionId),
    [collapsedTopics, isSearching],
  );

  /**
   * One history row, shared by the topic tree, the flat list and the legacy
   * no-workspace list. `depth` only controls indentation; the status dot and
   * click target stay identical at every level.
   */
  function renderSessionRow({
    session,
    workspaceId,
    depth,
    siblingSessions,
    childCount,
    liveChildCount,
    hasChildren,
    collapsed,
    allowDerive,
  }: {
    session: Session;
    workspaceId: string | null;
    depth: number;
    siblingSessions: Session[];
    childCount: number;
    liveChildCount: number;
    hasChildren: boolean;
    collapsed: boolean;
    allowDerive: boolean;
  }) {
    const active =
      session.id === activeSessionId &&
      (workspaceId === null || workspaceId === activeWorkspaceId);
    const sessionKey = { workspaceId, sessionId: session.id };
    const liveStatus = sessionLiveStatus(sessionKey, sidebarLiveState);
    const status = historyStatusTone(
      session,
      liveStatus,
      draftSessionKeys.has(workflowSessionKeyId(sessionKey)),
    );
    const sessionKeyId = workflowSessionKeyId(sessionKey);
    const runProgress =
      runningSessionProgress[sessionKeyId] ??
      jobSessionProgress[sessionKeyId];
    const statusLabel = historyStatusLabel(
      locale,
      status,
      runProgress?.percent,
    );
    const isRenaming =
      renaming?.sessionId === session.id &&
      renaming.workspaceId === workspaceId;
    const originLabel = session.topicOrigin
      ? t(
          locale,
          session.topicOrigin.kind === 'branch'
            ? 'sidebar.branchOrigin'
            : session.topicOrigin.kind === 'digest'
              ? 'sidebar.digestOrigin'
              : 'sidebar.forkOrigin',
        )
      : undefined;
    const openContextMenu = (event: React.MouseEvent) =>
      onSessionContextMenu(
        event,
        session.id,
        workspaceId,
        session.title,
        session.isWorkflow,
        session.simple === true,
        session.favorite === true,
        session.scheduledTask,
        session.parentSessionId ?? null,
      );

    return (
      <li key={`${workspaceId ?? 'flat'}:${session.id}`} className="min-w-0">
        <div
          className={cn(
            'group/topic flex min-w-0 items-center',
            depth > 0 && 'border-l border-border-soft pl-1',
          )}
          style={depth > 0 ? { marginLeft: (depth - 1) * 14 } : undefined}
          data-session-depth={depth}
        >
          {hasChildren ? (
            <button
              type="button"
              aria-expanded={!collapsed}
              aria-label={t(
                locale,
                collapsed ? 'sidebar.expandTopic' : 'sidebar.collapseTopic',
              )}
              title={t(
                locale,
                collapsed ? 'sidebar.expandTopic' : 'sidebar.collapseTopic',
              )}
              onClick={(event) => {
                event.stopPropagation();
                toggleTopicCollapsed(session.id);
              }}
              className="ugs-control ugs-control--icon flex h-6 w-4 shrink-0 items-center justify-center rounded text-fg-faint transition-colors hover:text-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent/60"
            >
              {collapsed ? (
                <ChevronRight size={11} aria-hidden="true" />
              ) : (
                <ChevronDown size={11} aria-hidden="true" />
              )}
            </button>
          ) : (
            <span className="h-6 w-4 shrink-0" aria-hidden="true" />
          )}
          <div className="relative min-w-0 flex-1">
            {isRenaming ? (
              <div
                onContextMenu={openContextMenu}
                className={historySessionEditRowClassName(
                  active,
                  status,
                  liveChildCount > 0,
                )}
                style={historySessionLightStyle(sessionKeyId)}
              >
                <span className="grid w-full grid-cols-[minmax(0,1fr)_var(--ugs-status-slot-size)] items-center gap-1.5">
                  <input
                    autoFocus
                    aria-label={t(locale, 'sidebar.renameSession')}
                    value={renameDraft}
                    disabled={renameSaving}
                    onFocus={(e) => e.currentTarget.select()}
                    onChange={(e) => {
                      setRenameDraft(e.target.value);
                      setRenameError(null);
                    }}
                    onClick={(e) => e.stopPropagation()}
                    onKeyDown={(e) => {
                      e.stopPropagation();
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void saveRename(
                          session,
                          workspaceId,
                          siblingSessions,
                        );
                      }
                      if (e.key === 'Escape') {
                        e.preventDefault();
                        cancelRename();
                      }
                    }}
                    className="min-w-0 rounded border border-border bg-panel px-1.5 py-0.5 text-sm text-fg outline-none transition-colors focus:border-accent disabled:cursor-wait disabled:opacity-60"
                  />
                  <StatusIndicator label={statusLabel} tone={status} />
                </span>
                <span className="flex w-full items-center gap-1">
                  <button
                    type="button"
                    disabled={renameSaving}
                    onClick={(e) => {
                      e.stopPropagation();
                      void saveRename(session, workspaceId, siblingSessions);
                    }}
                    className="rounded border border-accent/40 bg-accent/15 px-2 py-0.5 text-[11px] text-accent transition-colors hover:bg-accent/25 disabled:cursor-wait disabled:opacity-60"
                  >
                    {t(locale, 'sidebar.renameSave')}
                  </button>
                  <button
                    type="button"
                    disabled={renameSaving}
                    onClick={(e) => {
                      e.stopPropagation();
                      cancelRename();
                    }}
                    className="rounded border border-border px-2 py-0.5 text-[11px] text-fg-faint transition-colors hover:border-accent hover:text-accent disabled:cursor-wait disabled:opacity-60"
                  >
                    {t(locale, 'sidebar.renameCancel')}
                  </button>
                </span>
                {renameError && (
                  <span className="text-[11px] leading-snug text-status-error">
                    {renameError}
                  </span>
                )}
              </div>
            ) : (
              <button
                type="button"
                data-session-id={session.id}
                aria-current={active ? 'true' : undefined}
                onPointerDown={(event) => {
                  beginPointerSplitDrag(
                    event,
                    {
                      kind: 'session',
                      sessionId: session.id,
                      workspaceId: workspaceId ?? undefined,
                      title: session.title,
                    },
                    { label: session.title },
                  );
                }}
                onClick={() => {
                  setSurface('chat');
                  selectSession(session.id, workspaceId ?? undefined);
                }}
                onContextMenu={openContextMenu}
                className={historySessionRowClassName(
                  active,
                  status,
                  liveChildCount > 0,
                )}
                style={historySessionLightStyle(sessionKeyId)}
              >
                <HistorySessionContent
                  session={session}
                  status={status}
                  label={statusLabel}
                  percent={runProgress?.percent}
                  locale={locale}
                  childCount={childCount}
                  liveChildCount={liveChildCount}
                  originLabel={originLabel}
                />
              </button>
            )}
            {allowDerive && !isRenaming ? (
              <button
                type="button"
                aria-label={t(locale, 'sidebar.newChildSession')}
                title={t(locale, 'sidebar.newChildSession')}
                onClick={(event) => {
                  event.stopPropagation();
                  void handleCreateChildSession(session, workspaceId, depth);
                }}
                className="ugs-control ugs-control--icon pointer-events-none absolute right-0.5 top-1/2 z-10 flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded bg-panel-2 text-fg-dim opacity-0 shadow-sm transition-opacity hover:text-accent focus-visible:pointer-events-auto focus-visible:opacity-100 group-hover/topic:pointer-events-auto group-hover/topic:opacity-100"
              >
                <Plus size={12} aria-hidden="true" />
              </button>
            ) : null}
          </div>
        </div>
      </li>
    );
  }

  /**
   * The overflow toggle under an over-long child list. Deliberately smaller
   * and greyer than the topic chevron: it only paginates siblings, it does
   * not collapse the subtree, so it must read as a secondary control.
   */
  function renderChildOverflowRow({
    parentId,
    depth,
    hiddenCount,
    expanded,
  }: {
    parentId: string;
    depth: number;
    hiddenCount: number;
    expanded: boolean;
  }) {
    const label = expanded
      ? t(locale, 'sidebar.collapseChildList')
      : tArgs(locale, 'sidebar.expandChildList', { count: hiddenCount });
    return (
      <li key={`child-overflow:${parentId}`} className="min-w-0">
        <div
          className={cn(
            'flex min-w-0 items-center',
            depth > 0 && 'border-l border-border-soft pl-1',
          )}
          style={depth > 0 ? { marginLeft: (depth - 1) * 14 } : undefined}
        >
          <button
            type="button"
            aria-expanded={expanded}
            aria-label={label}
            title={label}
            onClick={(event) => {
              event.stopPropagation();
              toggleChildListExpanded(parentId);
            }}
            className="ugs-control flex h-5 min-w-0 flex-1 items-center gap-1 rounded px-1 text-[11px] text-fg-faint opacity-70 transition-opacity hover:text-fg-dim hover:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent/60"
          >
            {expanded ? (
              <ChevronDown size={9} aria-hidden="true" className="shrink-0" />
            ) : (
              <ChevronRight size={9} aria-hidden="true" className="shrink-0" />
            )}
            <span className="truncate">{label}</span>
          </button>
        </div>
      </li>
    );
  }

  function renderForestRows(
    roots: SessionForestNode[],
    workspaceId: string | null,
    siblingSessions: Session[],
  ) {
    const flattenWithOverflow = (root: SessionForestNode): TopicTreeRow[] => {
      const rows: TopicTreeRow[] = [];
      const visit = (node: SessionForestNode) => {
        const hasChildren = node.children.length > 0;
        const collapsed = hasChildren && isTopicCollapsed(node.session.id);
        rows.push({ kind: 'session', row: { node, hasChildren, collapsed } });
        if (collapsed) return;
        const overflowed =
          node.children.length > TOPIC_CHILD_PREVIEW_COUNT &&
          !expandedChildLists.has(node.session.id);
        const visibleChildren = overflowed
          ? node.children.slice(0, TOPIC_CHILD_PREVIEW_COUNT)
          : node.children;
        for (const child of visibleChildren) visit(child);
        if (node.children.length > TOPIC_CHILD_PREVIEW_COUNT) {
          rows.push({
            kind: 'childOverflow',
            parentId: node.session.id,
            depth: node.depth + 1,
            hiddenCount: node.children.length - TOPIC_CHILD_PREVIEW_COUNT,
            expanded: !overflowed,
          });
        }
      };
      visit(root);
      return rows;
    };
    return roots.flatMap((root) =>
      flattenWithOverflow(root).map((item) => {
        if (item.kind === 'childOverflow') {
          return renderChildOverflowRow(item);
        }
        const row = item.row;
        return renderSessionRow({
          session: row.node.session,
          workspaceId,
          depth: row.node.depth,
          siblingSessions,
          childCount: row.node.children.length,
          liveChildCount: liveDescendantCount(
            row.node,
            workspaceId,
            sidebarLiveState,
          ),
          hasChildren: row.hasChildren,
          collapsed: row.collapsed,
          allowDerive: row.node.depth < MAX_SESSION_TREE_DEPTH,
        });
      }),
    );
  }

  const totalMatchedSessions =
    scopedWorkspaces.length > 0
      ? filteredWorkspaces.reduce(
          (count, group) => count + group.sessions.length,
          0,
        )
      : filteredFlatSessions.length;

  const firstSearchMatch = useMemo(() => {
    if (!isSearching) return null;
    if (scopedWorkspaces.length > 0) {
      const firstGroup = filteredWorkspaces.find(
        (group) => group.sessions.length > 0,
      );
      const firstSession = firstGroup?.sessions[0];
      return firstGroup && firstSession
        ? { sessionId: firstSession.id, workspaceId: firstGroup.workspace.id }
        : null;
    }

    const firstSession = filteredFlatSessions[0];
    return firstSession
      ? { sessionId: firstSession.id, workspaceId: undefined }
      : null;
  }, [
    filteredFlatSessions,
    filteredWorkspaces,
    isSearching,
    scopedWorkspaces.length,
  ]);

  const handleSearchKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLInputElement>) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        if (searchQuery.length > 0) {
          setSearchQuery('');
        } else {
          event.currentTarget.blur();
        }
        return;
      }

      if (event.key === 'Enter' && firstSearchMatch) {
        event.preventDefault();
        setSurface('chat');
        selectSession(firstSearchMatch.sessionId, firstSearchMatch.workspaceId);
      }
    },
    [firstSearchMatch, searchQuery.length, selectSession, setSurface],
  );

  const { width, onResizeStart } = useResizableWidth({
    storageKey: 'ultragamestudio.sidebarWidth.v1',
    defaultWidth: 240,
    min: 180,
    max: 480,
    edge: 'right',
  });
  const historyScrollRef = useAutoHideScroll<HTMLDivElement>();
  const flatPageTotal =
    sessionViewMode === 'tree'
      ? filteredFlatForest.length
      : filteredFlatSessions.length;
  const showFlatCollapse =
    !isSearching &&
    flatLimit > WORKFLOW_HISTORY_PAGE_SIZE &&
    Math.min(flatLimit, flatPageTotal) >
      WORKFLOW_HISTORY_PAGE_SIZE;
  const showFlatLoadMore =
    !isSearching && flatPageTotal > flatLimit;

  return (
    <aside
      className="ugs-sidebar relative flex h-full shrink-0 flex-col border-r border-border bg-panel"
      style={{ width }}
    >
      {/* Resize handle — right edge, drag horizontally. */}
      <div
        onMouseDown={onResizeStart}
        title={t(locale, 'common.resizeWidth')}
        className="group absolute -right-1 top-0 bottom-0 z-20 flex w-2 cursor-col-resize items-center justify-center"
      >
        <div className="h-full w-0.5 bg-transparent transition-colors group-hover:bg-accent/40" />
      </div>

      {/* Brand */}
      <div className="ugs-sidebar-brand flex items-center gap-2 px-4 pt-4 pb-1">
        <span className="text-accent-2">◆</span>
        <span className="text-sm font-semibold tracking-tight text-fg">
          UltraGameStudio
        </span>
      </div>

      {!projectScoped && (
        <div className="px-3 pt-1 pb-0.5">
          <WorkspaceListSelect
            workspaces={workspaces}
            activeWorkspaceId={selectedWorkspaceId}
            locale={locale}
            onSelect={setWorkspace}
            onBrowseLocal={() => {
              void handleBrowseLocalWorkspace();
            }}
            // onAddRemote={handleOpenRemoteDialog} // 云端项目已退役。
            remoteConnectionStates={remoteConnectionStates}
          />
        </div>
      )}

      {/* Primary actions */}
      <nav aria-label="常用入口" className="mt-1 flex flex-col gap-0.5 px-2 pb-3 pt-2">
        <button
          type="button"
          onClick={() => { setSurface('chat'); newSession(); }}
          className={sidebarPrimaryButtonClassName}
        >
          <Plus size={16} className="shrink-0 text-fg-faint transition-colors group-hover:text-fg-dim" />
          <span>{t(locale, 'sidebar.newSession')}</span>
        </button>
        <button type="button" onClick={() => setSurface('message-platforms')} aria-current={surface === 'message-platforms' ? 'page' : undefined} className={`${sidebarPrimaryButtonClassName} ${surface === 'message-platforms' ? 'bg-panel-2 text-fg' : ''}`}>
          <MessageCircle size={16} className="shrink-0 text-fg-faint transition-colors group-hover:text-fg-dim" />
          <span>消息平台</span>
        </button>
        <button type="button" onClick={() => setSurface('bots')} aria-current={surface === 'bots' ? 'page' : undefined} className={`${sidebarPrimaryButtonClassName} ${surface === 'bots' ? 'bg-panel-2 text-fg' : ''}`}>
          <BotGlyph size={16} className="shrink-0 text-fg-faint transition-colors group-hover:text-fg-dim" />
          <span className="min-w-0 flex-1 truncate">Bots</span>
          {botsSnapshot.enabled && totalNeedsYou > 0 && (
            <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-accent px-1 text-[10px] font-medium text-white" aria-label={`${totalNeedsYou} 项需要你`}>
              {totalNeedsYou}
            </span>
          )}
        </button>
        <button type="button" onClick={() => setSurface('scheduled-tasks')} aria-current={surface === 'scheduled-tasks' ? 'page' : undefined} className={`${sidebarPrimaryButtonClassName} ${surface === 'scheduled-tasks' ? 'bg-panel-2 text-fg' : ''}`}>
          <AlarmClock size={16} className="shrink-0 text-fg-faint transition-colors group-hover:text-fg-dim" aria-hidden="true" />
          <span className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-0.5">
            <span>{scheduleText(locale, 'title')}</span>
            <span className="text-[11px] leading-4 tabular-nums text-fg-faint" aria-live="polite" aria-atomic="true">
              <span className={cn('whitespace-nowrap', scheduledRunning > 0 && 'text-accent')}>{scheduledTaskCountText(locale, 'runningCount', scheduledRunning)}</span>
              {' · '}
              <span className="whitespace-nowrap">{scheduledTaskCountText(locale, 'completedCount', scheduledCompleted)}</span>
            </span>
          </span>
        </button>
        {assetCenterEnabled && (
          <button
            type="button"
            onClick={() => setSurface('artifacts')}
            aria-current={surface === 'artifacts' ? 'page' : undefined}
            title={t(locale, 'downloads.openHint')}
            className={`${sidebarPrimaryButtonClassName} ${surface === 'artifacts' ? 'bg-panel-2 text-fg' : ''}`}
          >
            <Download size={16} className="shrink-0 text-fg-faint transition-colors group-hover:text-fg-dim" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate">{t(locale, 'downloads.open')}</span>
            <span className={`ml-auto shrink-0 text-[11px] leading-4 tabular-nums ${assetActiveCount > 0 ? 'text-accent' : 'text-fg-faint'}`}>
              {assetTotalCount} {t(locale, 'downloads.countUnit')} · {assetActiveCount} {t(locale, 'downloads.activeShort')}
            </span>
          </button>
        )}
      </nav>

      {/* Bots quick list */}
      {botsSnapshot.enabled && botsSnapshot.bots.length > 0 && (
        <div className="mb-1 px-2">
          <div className="mb-1 flex items-center justify-between px-2 text-[11px] font-medium text-fg-faint">
            <button type="button" className="hover:text-fg-dim" onClick={() => setSurface('bots')}>
              Bots · {botsSnapshot.bots.length}
            </button>
            <button
              type="button"
              className="rounded p-0.5 hover:bg-panel-2 hover:text-fg-dim"
              onClick={() => setSurface('bots')}
              aria-label="打开 Bots"
              title="打开 Bots"
            >
              <Plus size={12} />
            </button>
          </div>
          <div className="max-h-[152px] space-y-0.5 overflow-y-auto">
            {[...botsSnapshot.bots]
              .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || b.createdAt - a.createdAt)
              .slice(0, 6)
              .map((bot) => {
                const count = needsYouCount(bot);
                return (
                  <button
                    key={bot.id}
                    type="button"
                    onClick={() => {
                      selectBot(bot.id);
                      setSurface('bots');
                    }}
                    className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs text-fg-dim hover:bg-panel-2/50 hover:text-fg"
                  >
                    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded bg-panel-2 text-[9px] font-semibold text-fg-dim">
                      {bot.mascot || bot.name.slice(0, 2)}
                    </span>
                    <span className="min-w-0 flex-1 truncate">{bot.name}</span>
                    {count > 0 && (
                      <span className="rounded-full bg-accent px-1.5 text-[10px] font-medium text-white">{count}</span>
                    )}
                  </button>
                );
              })}
          </div>
        </div>
      )}

      {/* Session history */}
      <div className="flex min-h-0 flex-1 flex-col px-2 pb-3">
        {showHistorySearch && (
          <div className="flex items-center gap-1 px-2 pb-2">
            <div className="relative min-w-0 flex-1">
              <Search
                size={13}
                className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-fg-faint"
              />
              <input
                type="search"
                aria-label={t(locale, 'sidebar.searchPlaceholder')}
                value={searchQuery}
                disabled={!historyReady}
                placeholder={
                  historyReady
                    ? t(locale, 'sidebar.searchPlaceholder')
                    : t(locale, 'sidebar.searchLoading')
                }
                onChange={(event) => setSearchQuery(event.target.value)}
                onKeyDown={handleSearchKeyDown}
                spellCheck={false}
                className="ugs-history-search-input h-8 w-full min-w-0 appearance-none rounded-md border border-transparent bg-panel-2/40 pl-7 pr-7 text-[13px] text-fg outline-none transition-colors placeholder:text-fg-faint focus:border-border-soft focus:bg-panel-2/60 disabled:cursor-wait disabled:opacity-60"
              />
              {searchQuery.length > 0 && (
                <button
                  type="button"
                  aria-label={t(locale, 'sidebar.searchClear')}
                  title={t(locale, 'sidebar.searchClear')}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => setSearchQuery('')}
                  className="absolute right-1 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded text-fg-faint transition-colors hover:bg-border-soft hover:text-fg"
                >
                  <X size={12} />
                </button>
              )}
            </div>
            <button
              type="button"
              aria-label={t(
                locale,
                sessionViewMode === 'tree'
                  ? 'sidebar.switchToFlatView'
                  : 'sidebar.switchToTreeView',
              )}
              title={t(
                locale,
                sessionViewMode === 'tree'
                  ? 'sidebar.switchToFlatView'
                  : 'sidebar.switchToTreeView',
              )}
              aria-pressed={sessionViewMode === 'tree'}
              onClick={toggleSessionViewMode}
              className={cn(
                'ugs-control ugs-control--icon flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-transparent text-fg-faint transition-colors hover:bg-panel-2/60 hover:text-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent/60',
                sessionViewMode === 'tree' && 'bg-panel-2/40 text-fg-dim',
              )}
            >
              {sessionViewMode === 'tree' ? (
                <ListTree size={15} aria-hidden="true" />
              ) : (
                <List size={15} aria-hidden="true" />
              )}
            </button>
          </div>
        )}
        <div ref={historyScrollRef} className="min-h-0 flex-1 overflow-y-auto ugs-autohide-scroll">
          {!historyReady ? (
            <div
              role="status"
              aria-live="polite"
              className="px-2 py-3 text-xs text-fg-faint"
            >
              <div className="flex items-center gap-2 text-fg-dim">
                <span
                  aria-hidden="true"
                  className="h-3 w-3 animate-spin rounded-full border border-border border-t-accent"
                />
                <span>{t(locale, 'sidebar.searchLoading')}</span>
              </div>
            </div>
          ) : historyError ? (
            <div
              role="alert"
              aria-live="polite"
              className="px-2 py-3 text-xs text-fg-faint"
            >
              <div className="text-fg-dim">
                {t(locale, 'sidebar.historyLoadFailed')}
              </div>
              <div className="mt-1 break-words">{historyError}</div>
            </div>
          ) : isHistoryEmpty ? (
            <div
              role="status"
              aria-live="polite"
              className="px-2 py-3 text-xs text-fg-faint"
            >
              {t(locale, 'sidebar.emptySessions')}
            </div>
          ) : isSearching && totalMatchedSessions === 0 ? (
            searchPending ? (
              <div
                role="status"
                aria-live="polite"
                className="px-2 py-3 text-xs text-fg-faint"
              >
                <div className="flex items-center gap-2 text-fg-dim">
                  <span
                    aria-hidden="true"
                    className="h-3 w-3 animate-spin rounded-full border border-border border-t-accent"
                  />
                  <span>{t(locale, 'sidebar.searchLoading')}</span>
                </div>
              </div>
            ) : (
              <div
                role="status"
                aria-live="polite"
                className="px-2 py-3 text-xs text-fg-faint"
              >
                <div className="text-fg-dim">
                  {t(locale, 'sidebar.searchNoResults')}
                </div>
                <div className="mt-1">
                  {t(locale, 'sidebar.searchNoResultsHint')}
                </div>
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="mt-2 rounded-md border border-border px-2 py-1 text-xs text-fg-dim transition-colors hover:border-accent hover:text-accent"
                >
                  {t(locale, 'sidebar.searchClear')}
                </button>
              </div>
            )
          ) : scopedWorkspaces.length > 0 ? (
            <ul className="flex flex-col gap-2">
              {filteredWorkspaces.map(({ workspace, sessions: list, tabSessions, forest }) => {
                const fullList = tabSessions;
                const currentLimit =
                  workspaceLimits[workspace.id] ?? WORKFLOW_HISTORY_PAGE_SIZE;
                const workspaceCollapsed =
                  !isSearching && collapsedWorkspaces[workspace.id] === true;
                // Paging counts topic roots, not every child: a topic must never
                // be split across the "load more" boundary.
                const visibleRoots = isSearching
                  ? forest
                  : forest.slice(0, currentLimit);
                const visibleList = isSearching
                  ? list
                  : list.slice(0, currentLimit);
                const workspacePageTotal =
                  sessionViewMode === 'tree' ? forest.length : list.length;
                const showWorkspaceCollapse =
                  !isSearching &&
                  currentLimit > WORKFLOW_HISTORY_PAGE_SIZE &&
                  Math.min(currentLimit, workspacePageTotal) >
                    WORKFLOW_HISTORY_PAGE_SIZE;
                const showWorkspaceLoadMore =
                  !isSearching && workspacePageTotal > currentLimit;
                const workspaceActive = workspace.id === activeWorkspaceId;
                const isRemoteWorkspace = isRemoteWorkspacePath(workspace.path);
                const remoteConnectionState = isRemoteWorkspace
                  ? remoteConnectionStates[workspace.id]
                  : undefined;
                const remoteConnectionStatus =
                  remoteConnectionState?.status ?? 'checking';
                const remoteConnectionLabel = isRemoteWorkspace
                  ? remoteWorkspaceConnectionLabel(
                      locale,
                      remoteConnectionStatus,
                    )
                  : '';
                const remoteConnectionTitle =
                  remoteConnectionState?.detail && remoteConnectionLabel
                    ? `${remoteConnectionLabel}：${remoteConnectionState.detail}`
                    : remoteConnectionLabel;
                const projectScan = projectScanCache[workspace.id]?.scan;
                const projectState = projectHealth(workspace, projectScan);
                const headerPaths = workspaceHeaderPaths(workspace);
                const visibleHeaderPaths = headerPaths.slice(
                  0,
                  WORKSPACE_HEADER_VISIBLE_PATHS,
                );
                const hiddenHeaderPaths = headerPaths.slice(
                  WORKSPACE_HEADER_VISIBLE_PATHS,
                );
                return (
                  <li key={workspace.id} className="flex flex-col gap-1.5">
                    <div
                      onContextMenu={(e) => onWorkspaceContextMenu(e, workspace)}
                      className={
                        'ugs-sidebar-workspace group/ws grid w-full grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-1.5 rounded-md px-2.5 py-1.5 transition-colors ' +
                        (workspaceActive
                          ? 'bg-panel-2'
                          : 'bg-panel hover:bg-panel-2/60')
                      }
                    >
                      <button
                        type="button"
                        aria-expanded={!workspaceCollapsed}
                        aria-label={workspaceCollapsed ? t(locale, 'sidebar.expandWorkspaceSessions') : t(locale, 'sidebar.collapseWorkspaceSessions')}
                        title={workspaceCollapsed ? t(locale, 'sidebar.expandWorkspaceSessions') : t(locale, 'sidebar.collapseWorkspaceSessions')}
                        onClick={() => toggleWorkspaceCollapsed(workspace.id)}
                        className="ugs-control ugs-control--icon flex h-6 w-6 shrink-0 items-center justify-center rounded text-fg-faint transition-colors hover:bg-border-soft hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                      >
                        {workspaceCollapsed ? (
                          <ChevronRight size={12} aria-hidden="true" />
                        ) : (
                          <ChevronDown size={12} aria-hidden="true" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => setWorkspace(workspace.path)}
                        title={
                          headerPaths.length > 0
                            ? headerPaths.join('\n')
                            : workspace.name
                        }
                        className="min-w-0 text-left"
                      >
                        <div className="flex min-w-0 items-center gap-2 text-[13px] font-semibold leading-5 text-fg">
                          <span
                            className={cn(
                              'h-2 w-2 shrink-0 rounded-full',
                              isRemoteWorkspace
                                ? remoteWorkspaceConnectionDotClassName(
                                    remoteConnectionStatus,
                                  )
                                : projectStatusClassName(projectState.tone),
                            )}
                            title={
                              isRemoteWorkspace
                                ? remoteConnectionTitle
                                : `${projectState.label}：${projectState.detail}`
                            }
                            aria-label={
                              isRemoteWorkspace
                                ? remoteConnectionLabel
                                : projectState.label
                            }
                          />
                          <span className="min-w-0 flex-1 truncate" title={workspace.name}>
                            {workspace.name}
                          </span>
                          {isRemoteWorkspace && (
                            <RemoteWorkspaceStatusBadge
                              state={remoteConnectionState}
                              locale={locale}
                              className="max-w-[5.75rem]"
                            />
                          )}
                        </div>
                        {visibleHeaderPaths.length > 0 && (
                          <div className="ugs-sidebar-meta mt-0.5 flex min-w-0 flex-col gap-0.5 pl-4 font-mono text-[11px] leading-4 text-fg-dim">
                            {visibleHeaderPaths.map((path) => (
                              <span
                                key={workspacePathKey(path)}
                                className="truncate"
                                title={path}
                              >
                                {path}
                              </span>
                            ))}
                            {hiddenHeaderPaths.length > 0 && (
                              <span
                                className="truncate"
                                title={hiddenHeaderPaths.join('\n')}
                              >
                                ...
                              </span>
                            )}
                          </div>
                        )}
                      </button>
                      <div className="flex h-6 shrink-0 items-center gap-1 self-center">
                        <span className="inline-flex h-5 min-w-6 items-center justify-center rounded border border-border-soft bg-bg-alt px-1.5 text-[11px] font-medium leading-none tabular-nums text-fg-dim">
                          {fullList.length}
                        </span>
                        <button
                          type="button"
                          title={t(locale, 'sidebar.moreWorkspaceActions')}
                          aria-label={t(locale, 'sidebar.moreWorkspaceActions')}
                          onClick={(e) => onWorkspaceMoreClick(e, workspace)}
                          className="ugs-control ugs-control--icon flex h-6 w-6 shrink-0 items-center justify-center rounded text-fg-faint transition-colors hover:bg-border-soft hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                        >
                          <MoreHorizontal size={14} aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                    {workspaceCollapsed ? null : list.length === 0 ? (
                      <div className="px-6 py-1 text-xs text-fg-faint">
                        {t(locale, 'sidebar.emptySessions')}
                      </div>
                    ) : (
                      <ul className="flex flex-col gap-0.5">
                        {sessionViewMode === 'tree'
                          ? renderForestRows(visibleRoots, workspace.id, fullList)
                          : visibleList.map((session) =>
                              renderSessionRow({
                                session,
                                workspaceId: workspace.id,
                                depth: 0,
                                siblingSessions: fullList,
                                childCount: 0,
                                liveChildCount: 0,
                                hasChildren: false,
                                collapsed: false,
                                allowDerive: false,
                              }),
                            )}
                        {(showWorkspaceCollapse ||
                          showWorkspaceLoadMore) && (
                            <li className="flex items-center gap-1 px-2 py-1">
                              {showWorkspaceCollapse && (
                                <button
                                  type="button"
                                  onClick={() => collapseWorkspace(workspace.id)}
                                  className="flex-1 whitespace-nowrap rounded-md px-2 py-1.5 text-center text-sm text-fg-dim transition-colors hover:bg-border-soft hover:text-fg"
                                >
                                  {t(locale, 'sidebar.collapse')}
                                </button>
                              )}
                              {showWorkspaceLoadMore && (
                                <button
                                  type="button"
                                  onClick={() => loadMoreWorkspace(workspace.id)}
                                  className="flex-1 whitespace-nowrap rounded-md px-2 py-1.5 text-center text-sm text-fg-dim transition-colors hover:bg-border-soft hover:text-fg"
                                >
                                  {t(locale, 'sidebar.loadMore')}
                                </button>
                              )}
                            </li>
                          )}
                      </ul>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : (
            <ul className="flex flex-col gap-0.5">
              {sessionViewMode === 'tree'
                ? renderForestRows(
                    isSearching
                      ? filteredFlatForest
                      : filteredFlatForest.slice(0, flatLimit),
                    null,
                    sessions,
                  )
                : filteredFlatSessions
                    .slice(0, isSearching ? filteredFlatSessions.length : flatLimit)
                    .map((session) =>
                      renderSessionRow({
                        session,
                        workspaceId: null,
                        depth: 0,
                        siblingSessions: sessions,
                        childCount: 0,
                        liveChildCount: 0,
                        hasChildren: false,
                        collapsed: false,
                        allowDerive: false,
                      }),
                    )}
              {(showFlatCollapse || showFlatLoadMore) && (
                <li className="flex items-center gap-1 px-2 py-1">
                  {showFlatCollapse && (
                    <button
                      type="button"
                      onClick={collapseFlat}
                      className="flex-1 whitespace-nowrap rounded-md px-2 py-1.5 text-center text-sm text-fg-dim transition-colors hover:bg-border-soft hover:text-fg"
                    >
                      {t(locale, 'sidebar.collapse')}
                    </button>
                  )}
                  {showFlatLoadMore && (
                    <button
                      type="button"
                      onClick={loadMoreFlat}
                      className="flex-1 whitespace-nowrap rounded-md px-2 py-1.5 text-center text-sm text-fg-dim transition-colors hover:bg-border-soft hover:text-fg"
                    >
                      {t(locale, 'sidebar.loadMore')}
                    </button>
                  )}
                </li>
              )}
            </ul>
          )}
        </div>
      </div>

      <div className="flex flex-col gap-1 p-3">
        <button
          type="button"
          onClick={() => setSettingsOpen(true)}
          title={t(locale, 'settings.openHint')}
          className={cn(sidebarTextButtonClassName, 'relative')}
        >
          <span className="relative shrink-0">
            <SettingsGlyph
              size={17}
              className="text-fg-faint group-hover:text-fg"
              aria-hidden="true"
            />
            {cliUpdate.hasUnseenUpdate && (
              <span
                className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-status-error ring-2 ring-panel"
                aria-hidden="true"
              />
            )}
          </span>
          <span>{t(locale, 'settings.open')}</span>
          {cliUpdate.hasUnseenUpdate && (
            <span className="sr-only">{t(locale, 'settings.cliUpdate.badgeHint')}</span>
          )}
        </button>
      </div>

      {settingsOpen && (
        <SettingsModal onClose={() => setSettingsOpen(false)} />
      )}

      {projectSettingsWorkspace && (
        <ProjectSettingsModal
          workspace={projectSettingsWorkspace}
          onWorkspaceUpdated={handleProjectWorkspaceUpdated}
          onClose={() => setProjectSettingsWorkspace(null)}
        />
      )}

      {menu && (
        <SessionContextMenu
          key={`${menu.workspaceId ?? activeWorkspaceId}:${menu.sessionId}`}
          x={menu.x}
          y={menu.y}
          locale={locale}
          sessionId={menu.sessionId}
          title={menu.title}
          workspaceId={menu.workspaceId ?? activeWorkspaceId}
          historyRootPath={historyRootPath}
          isPinned={menuPinned}
          onTogglePinned={handleTogglePinned}
          canFavorite={true}
          isFavorite={menu.favorite}
          canSchedule={menu.favorite}
          canRename={true}
          canPromote={Boolean(menu.parentSessionId)}
          deleteDisabledReason={deleteProtectionLabel(
            locale,
            menuDeleteProtectionReason,
          )}
          onToggleFavorite={handleToggleFavorite}
          onSchedule={handleOpenSchedule}
          onRename={handleStartRename}
          onPromote={handlePromoteToTopic}
          onDelete={handleDelete}
          onClose={() => setMenu(null)}
        />
      )}
      {workspaceMenu && (
        <WorkspaceContextMenu
          x={workspaceMenu.x}
          y={workspaceMenu.y}
          locale={locale}
          directoryItems={workspaceHeaderPaths(workspaceMenu.workspace).map(
            (path) => ({
              path,
              disabled: isRemoteWorkspacePath(path),
            }),
          )}
          onOpenDirectory={handleOpenWorkspaceDirectory}
          onOpenSettings={handleOpenWorkspaceSettings}
          onRemoveHistory={handleRemoveWorkspaceHistory}
          removeDisabledReason={workspaceMenuDeleteDisabledReason}
          onClose={() => setWorkspaceMenu(null)}
        />
      )}
      {workspaceRemoveConfirm && (
        <WorkspaceRemoveHistoryDialog
          workspace={workspaceRemoveConfirm}
          locale={locale}
          onCancel={handleCancelRemoveWorkspaceHistory}
          onConfirm={handleConfirmRemoveWorkspaceHistory}
        />
      )}
      {/* 云端项目已退役：保留原入口代码，不再挂载。
      {remoteDialog && (
        <RemoteWorkspaceDialog
          locale={locale}
          existing={remoteDialog.existing}
          onClose={() => setRemoteDialog(null)}
          onSaved={handleRemoteSaved}
        />
      )}
      */}
      {scheduleDialog && (
        <ScheduledTaskDialog
          locale={locale}
          title={scheduleDialog.title}
          initialTask={scheduleDialog.scheduledTask}
          onSave={handleSaveSchedule}
          onDelete={handleDeleteSchedule}
          onClose={() => setScheduleDialog(null)}
        />
      )}
    </aside>
  );
}

function WorkspaceRemoveHistoryDialog({
  workspace,
  locale,
  onCancel,
  onConfirm,
}: {
  workspace: WorkspaceSummary;
  locale: Locale;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const messageLines = t(locale, 'sidebar.removeWorkspaceHistoryConfirm')
    .replace('{name}', workspace.name)
    .replace('{path}', workspace.path)
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  const [title, ...descriptionLines] = messageLines;
  const hasWorkspacePath = workspace.path.trim().length > 0;

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/60 p-4"
      onClick={onCancel}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="workspace-remove-history-title"
        aria-describedby="workspace-remove-history-description"
        className="w-[min(420px,calc(100vw-2rem))] overflow-hidden rounded-lg border border-border bg-panel shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="border-b border-border-soft bg-bg-alt px-5 py-4">
          <div className="flex items-start gap-3">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-status-error/15 text-status-error">
              <Trash2 size={18} strokeWidth={2.2} />
            </span>
            <div className="min-w-0 flex-1">
              <h2
                id="workspace-remove-history-title"
                className="text-base font-semibold text-fg"
              >
                {title}
              </h2>
            </div>
            <button
              type="button"
              onClick={onCancel}
              title={t(locale, 'common.close')}
              aria-label={t(locale, 'common.close')}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-border bg-panel-2 text-fg-faint transition-colors hover:border-accent hover:text-fg"
            >
              <X size={15} strokeWidth={2.2} />
            </button>
          </div>
        </header>
        <div
          id="workspace-remove-history-description"
          className="space-y-2 px-5 py-4 text-sm leading-relaxed text-fg-dim"
        >
          {descriptionLines.map((line) => (
            <p
              key={line}
              className={
                hasWorkspacePath && line.includes(workspace.path)
                  ? 'break-all font-mono text-xs text-fg-faint'
                  : undefined
              }
            >
              {line}
            </p>
          ))}
        </div>
        <footer className="flex justify-end gap-2 border-t border-border-soft bg-bg-alt px-5 py-3">
          <button
            type="button"
            autoFocus
            onClick={onCancel}
            className="rounded-md border border-border bg-panel-2 px-3 py-1.5 text-sm text-fg-dim transition-colors hover:border-accent hover:text-fg"
          >
            {t(locale, 'common.cancel')}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="rounded-md border border-status-error/50 bg-status-error/15 px-3 py-1.5 text-sm font-semibold text-status-error transition-colors hover:bg-status-error/25"
          >
            {t(locale, 'sidebar.removeWorkspaceHistoryConfirmAction')}
          </button>
        </footer>
      </div>
    </div>
  );
}

function WorkspaceContextMenu({
  x,
  y,
  locale,
  directoryItems,
  onOpenDirectory,
  onOpenSettings,
  onRemoveHistory,
  removeDisabledReason,
  onClose,
}: {
  x: number;
  y: number;
  locale: Locale;
  directoryItems: Array<{ path: string; disabled: boolean }>;
  onOpenDirectory: (path: string) => void;
  onOpenSettings: () => void;
  onRemoveHistory: () => void;
  removeDisabledReason: string | null;
  onClose: () => void;
}) {
  const openDirectoryLabel = t(locale, 'sidebar.openWorkspaceDirectory');
  const showDirectoryPath = directoryItems.length > 1;
  const directoryButtonClassName =
    'flex w-full max-w-[360px] items-start gap-2 px-3 py-2 text-left text-sm text-fg-dim transition-colors hover:bg-panel-2 hover:text-fg disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent disabled:hover:text-fg-dim';

  return (
    <>
      <div
        className="fixed inset-0 z-30"
        onClick={onClose}
        onContextMenu={(e) => {
          e.preventDefault();
          onClose();
        }}
      />
      <div
        className="absolute z-40 min-w-[196px] overflow-hidden rounded-md border border-border bg-panel shadow-2xl"
        style={{ left: x, top: y }}
      >
        {directoryItems.length > 0 ? (
          directoryItems.map((item) => (
            <button
              key={item.path}
              type="button"
              disabled={item.disabled}
              title={item.path}
              aria-label={
                showDirectoryPath
                  ? `${openDirectoryLabel}: ${item.path}`
                  : openDirectoryLabel
              }
              onClick={() => onOpenDirectory(item.path)}
              className={directoryButtonClassName}
            >
              <FolderOpen size={13} className="mt-0.5 shrink-0 text-fg-faint" />
              <span className="min-w-0 flex-1">
                <span className="block truncate">{openDirectoryLabel}</span>
                {showDirectoryPath && (
                  <span className="mt-0.5 block max-w-[300px] truncate text-xs text-fg-faint">
                    {item.path}
                  </span>
                )}
              </span>
            </button>
          ))
        ) : (
          <button
            type="button"
            disabled
            className={directoryButtonClassName}
          >
            <FolderOpen size={13} className="mt-0.5 shrink-0 text-fg-faint" />
            <span>{openDirectoryLabel}</span>
          </button>
        )}
        <button
          type="button"
          onClick={onOpenSettings}
          className="flex w-full items-center gap-2 whitespace-nowrap px-3 py-2 text-left text-sm text-fg-dim transition-colors hover:bg-panel-2 hover:text-fg"
        >
          <SettingsGlyph size={13} className="shrink-0 text-fg-faint" />
          <span>{t(locale, 'sidebar.projectSettings')}</span>
        </button>
        <button
          type="button"
          disabled={removeDisabledReason != null}
          title={removeDisabledReason ?? undefined}
          onClick={onRemoveHistory}
          className="flex w-full items-center gap-2 whitespace-nowrap border-t border-border-soft px-3 py-2 text-left text-sm text-status-error transition-colors hover:bg-panel-2 hover:text-status-error disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent disabled:hover:text-status-error"
        >
          <Trash2 size={13} className="shrink-0 text-status-error/80" />
          <span>{t(locale, 'sidebar.removeWorkspaceHistory')}</span>
        </button>
      </div>
    </>
  );
}

/**
 * Right-click context menu for a session entry.
 * Positioned relative to the Sidebar so it stays inside the rail.
 */
function SessionContextMenu({
  x,
  y,
  locale,
  sessionId,
  title,
  workspaceId,
  historyRootPath,
  isPinned,
  onTogglePinned,
  canFavorite,
  isFavorite,
  canSchedule,
  canRename,
  canPromote,
  deleteDisabledReason,
  onToggleFavorite,
  onSchedule,
  onRename,
  onPromote,
  onDelete,
  onClose,
}: {
  x: number;
  y: number;
  locale: Locale;
  sessionId: string;
  title: string;
  workspaceId: string | null;
  historyRootPath: string | null;
  isPinned: boolean;
  onTogglePinned: () => void;
  canFavorite: boolean;
  isFavorite: boolean;
  canSchedule: boolean;
  canRename: boolean;
  canPromote: boolean;
  deleteDisabledReason: string | null;
  onToggleFavorite: () => void;
  onSchedule: () => void;
  onRename: () => void;
  onPromote: () => void;
  onDelete: () => void;
  onClose: () => void;
}) {
  const [copiedSessionId, setCopiedSessionId] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionStatus, setActionStatus] = useState<{ kind: 'done' | 'error'; text: string } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const element = menuRef.current;
    if (!element) return;
    element.style.transform = '';
    const rect = element.getBoundingClientRect();
    const dx = Math.min(0, window.innerWidth - rect.right - 8);
    const dy = Math.min(0, window.innerHeight - rect.bottom - 8);
    element.style.transform = `translate(${dx}px, ${dy}px)`;
  }, [x, y, actionStatus, canSchedule]);

  useEffect(() => {
    if (actionStatus?.kind !== 'done') return;
    const timer = window.setTimeout(onClose, 1200);
    return () => window.clearTimeout(timer);
  }, [actionStatus, onClose]);

  const runConversationAction = useCallback(async (action: 'copy' | 'export') => {
    setActionBusy(true);
    setActionStatus(null);
    try {
      const messages = await getSessionConversationMessages(workspaceId, sessionId);
      if (messages.every((message) => message.localOnly)) {
        setActionStatus({ kind: 'error', text: t(locale, 'dock.conversationEmpty') });
        return;
      }
      const text = serializeConversation(messages);
      if (action === 'copy') {
        await copyConversationText(text);
        setActionStatus({ kind: 'done', text: t(locale, 'dock.conversationCopied') });
      } else if (await exportConversationText(text, title || t(locale, 'dock.newSession'))) {
        setActionStatus({ kind: 'done', text: t(locale, 'dock.conversationExported') });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setActionStatus({ kind: 'error', text: `${t(locale, 'sidebar.conversationActionFailed')}: ${message}` });
    } finally {
      setActionBusy(false);
    }
  }, [locale, sessionId, title, workspaceId]);

  const copySessionLocation = useCallback(async () => {
    const resolvedWorkspaceId = workspaceId ?? DEFAULT_WORKSPACE_ID;
    const relativePath = `workspaces/${resolvedWorkspaceId}/sessions/${sessionId}.json`;
    const root =
      historyRootPath && !historyRootPath.startsWith('localStorage://')
        ? historyRootPath
        : HISTORY_ROOT_DIR;
    const text = [
      `Session ID: ${sessionId}`,
      `Workspace ID: ${resolvedWorkspaceId}`,
      `File: ${root}/${relativePath}`,
    ].join('\n');
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        try {
          ta.select();
          document.execCommand('copy');
        } finally {
          if (ta.parentNode) ta.parentNode.removeChild(ta);
        }
      }
      setCopiedSessionId(true);
      window.setTimeout(() => {
        setCopiedSessionId(false);
        onClose();
      }, 1200);
    } catch {
      onClose();
    }
  }, [historyRootPath, onClose, sessionId, workspaceId]);

  return (
    <>
      {/* Backdrop catches the next click anywhere and dismisses the menu. */}
      <div
        className="fixed inset-0 z-30"
        onClick={onClose}
        onContextMenu={(e) => {
          e.preventDefault();
          onClose();
        }}
      />
      <div
        ref={menuRef}
        className="absolute z-40 max-h-[calc(100vh-16px)] min-w-[140px] overflow-y-auto rounded-md border border-border bg-panel shadow-2xl"
        style={{ left: x, top: y }}
      >
        <button
          type="button"
          onClick={onTogglePinned}
          className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-fg-dim transition-colors hover:bg-panel-2 hover:text-fg"
        >
          {isPinned ? <PinOff size={13} className="text-accent" /> : <Pin size={13} className="text-fg-faint" />}
          <span>{t(locale, isPinned ? 'sidebar.unpinSession' : 'sidebar.pinSession')}</span>
        </button>
        {canFavorite && (
          <button
            type="button"
            onClick={onToggleFavorite}
            className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-fg-dim transition-colors hover:bg-panel-2 hover:text-fg"
          >
            <Star
              size={13}
              className={
                isFavorite
                  ? 'fill-accent text-accent'
                  : 'text-fg-faint'
              }
            />
            <span>
              {t(
                locale,
                isFavorite
                  ? 'sidebar.unfavoriteSession'
                  : 'sidebar.favoriteSession',
              )}
            </span>
          </button>
        )}
        {canSchedule && (
          <button
            type="button"
            onClick={onSchedule}
            className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-fg-dim transition-colors hover:bg-panel-2 hover:text-fg"
          >
            <AlarmClock
              size={13}
              className="text-fg-faint"
            />
            <span>{t(locale, 'sidebar.scheduleTask')}</span>
          </button>
        )}
        {canRename && (
          <button
            type="button"
            onClick={onRename}
            className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-fg-dim transition-colors hover:bg-panel-2 hover:text-fg"
          >
            <Pencil size={13} className="text-fg-faint" />
            <span>{t(locale, 'sidebar.renameSession')}</span>
          </button>
        )}
        {canPromote && (
          <button
            type="button"
            onClick={onPromote}
            className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-fg-dim transition-colors hover:bg-panel-2 hover:text-fg"
          >
            <GitBranch size={13} className="text-fg-faint" />
            <span>{t(locale, 'sidebar.promoteToTopic')}</span>
          </button>
        )}
        <button
          type="button"
          disabled={actionBusy}
          onClick={() => void runConversationAction('copy')}
          className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-fg-dim transition-colors hover:bg-panel-2 hover:text-fg disabled:opacity-50"
        >
          <Copy size={13} className="text-fg-faint" />
          <span>{t(locale, 'sidebar.copyConversation')}</span>
        </button>
        <button
          type="button"
          disabled={actionBusy}
          onClick={() => void runConversationAction('export')}
          className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-fg-dim transition-colors hover:bg-panel-2 hover:text-fg disabled:opacity-50"
        >
          <Download size={13} className="text-fg-faint" />
          <span>{t(locale, 'sidebar.exportConversation')}</span>
        </button>
        <button
          type="button"
          onClick={() => void copySessionLocation()}
          className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-fg-dim transition-colors hover:bg-panel-2 hover:text-fg"
        >
          {copiedSessionId ? (
            <Check size={13} className="text-accent-2" />
          ) : (
            <Copy size={13} className="text-fg-faint" />
          )}
          <span>
            {copiedSessionId
              ? t(locale, 'chat.copied')
              : t(locale, 'sidebar.copySessionLocation')}
          </span>
        </button>
        <button
          type="button"
          disabled={deleteDisabledReason != null}
          title={deleteDisabledReason ?? undefined}
          onClick={onDelete}
          className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-fg-dim transition-colors hover:bg-panel-2 hover:text-fg disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent disabled:hover:text-fg-dim"
        >
          <Trash2 size={13} className="text-fg-faint" />
          <span>{t(locale, 'sidebar.deleteSession')}</span>
        </button>
        {actionStatus && (
          <div role="status" className={`max-w-[220px] px-3 py-2 text-xs ${actionStatus.kind === 'error' ? 'text-accent-3' : 'text-accent-2'}`}>
            {actionStatus.text}
          </div>
        )}
      </div>
    </>
  );
}
