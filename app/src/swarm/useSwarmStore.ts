import { create } from 'zustand';
import type {
  SwarmMember,
  SwarmMemberLogEntry,
  SwarmMemberStatus,
  SwarmPaneTab,
  SwarmPost,
  SwarmPostKind,
  SwarmSession,
  SwarmSessionStatus,
} from './types';

const SWARM_STORAGE_KEY = 'ultragamestudio.swarm.sessions.v1';
const MAX_PERSISTED_SESSIONS = 24;
const MAX_LOGS_PER_MEMBER = 60;

export const SWARM_MEMBER_PALETTE = [
  '#f59e0b', // coordinator amber
  '#a855f7', // purple
  '#22c55e', // green
  '#38bdf8', // sky
  '#fb7185', // rose
  '#14b8a6', // teal
  '#f97316', // orange
  '#818cf8', // indigo
];

export function pickMemberColor(index: number, role?: SwarmMember['role']): string {
  if (role === 'coordinator') return SWARM_MEMBER_PALETTE[0];
  return SWARM_MEMBER_PALETTE[(index % (SWARM_MEMBER_PALETTE.length - 1)) + 1];
}

function loadPersistedSessions(): Record<string, SwarmSession> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(SWARM_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, SwarmSession>;
    if (!parsed || typeof parsed !== 'object') return {};
    // On reload, any previously running session/member becomes stopped/waiting so UI never hangs.
    const normalized: Record<string, SwarmSession> = {};
    for (const [key, session] of Object.entries(parsed)) {
      if (!session || typeof session !== 'object' || !session.id) continue;
      const wasActive = session.status === 'planning' || session.status === 'running';
      normalized[key] = {
        ...session,
        status: wasActive ? 'stopped' : session.status,
        members: Array.isArray(session.members)
          ? session.members.map((m) => ({
              ...m,
              status: m.status === 'working' ? 'waiting' : m.status,
              liveOutput: '',
            }))
          : [],
        posts: Array.isArray(session.posts) ? session.posts : [],
      };
    }
    return normalized;
  } catch {
    return {};
  }
}

function persistSessions(sessionsByChatKey: Record<string, SwarmSession>): void {
  if (typeof window === 'undefined') return;
  try {
    const entries = Object.entries(sessionsByChatKey)
      .sort((a, b) => (b[1].updatedAt ?? 0) - (a[1].updatedAt ?? 0))
      .slice(0, MAX_PERSISTED_SESSIONS);
    const trimmed = Object.fromEntries(
      entries.map(([key, session]) => [
        key,
        {
          ...session,
          members: session.members.map((m) => ({
            ...m,
            liveOutput: '',
            logs: m.logs.slice(-MAX_LOGS_PER_MEMBER),
          })),
        },
      ]),
    );
    window.localStorage.setItem(SWARM_STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    /* ignore storage quota errors */
  }
}

export interface SwarmStoreState {
  /** Active/latest SwarmSession keyed by UGS chat session key. */
  sessionsByChatKey: Record<string, SwarmSession>;
  /** Whether the right-hand Swarm UI pane is currently open. */
  paneOpen: boolean;
  /** Currently active tab inside the Swarm UI pane. */
  activeTab: SwarmPaneTab;
  /** Optional member selected in Members tab or clicked from Graph. */
  selectedMemberName: string | null;
  /** Optional member filter in Board tab. */
  boardFilterMember: string | null;

  openPane: (tab?: SwarmPaneTab) => void;
  closePane: () => void;
  setActiveTab: (tab: SwarmPaneTab) => void;
  selectMember: (name: string | null) => void;
  setBoardFilterMember: (name: string | null) => void;

  createSession: (params: {
    id: string;
    chatSessionKey: string;
    cwd: string;
    task: string;
    title?: string;
    coordinatorModelLabel?: string;
  }) => SwarmSession;
  getSession: (chatSessionKey: string) => SwarmSession | undefined;
  updateSession: (
    chatSessionKey: string,
    updater: (session: SwarmSession) => SwarmSession,
  ) => void;
  setSessionStatus: (
    chatSessionKey: string,
    status: SwarmSessionStatus,
    extra?: { title?: string; finalSummary?: string; error?: string },
  ) => void;
  addMembers: (chatSessionKey: string, members: SwarmMember[]) => void;
  updateMember: (
    chatSessionKey: string,
    memberName: string,
    updater: (member: SwarmMember) => SwarmMember,
  ) => void;
  setMemberStatus: (
    chatSessionKey: string,
    memberName: string,
    status: SwarmMemberStatus,
    extra?: { error?: string; clearLiveOutput?: boolean; hasRunOnce?: boolean; incrementTurn?: boolean },
  ) => void;
  appendMemberLiveOutput: (
    chatSessionKey: string,
    memberName: string,
    chunk: string,
  ) => void;
  appendMemberLog: (
    chatSessionKey: string,
    memberName: string,
    entry: Omit<SwarmMemberLogEntry, 'id' | 'timestamp'> & { timestamp?: number },
  ) => void;
  addPost: (
    chatSessionKey: string,
    post: {
      from: string;
      mentions: string[];
      isBroadcast?: boolean;
      kind: SwarmPostKind;
      body: string;
      filesChanged?: string[];
      refSeq?: number;
      timestamp?: number;
    },
  ) => SwarmPost | null;
  markBoardRead: (chatSessionKey: string) => void;
  seedDemoSession: (chatSessionKey: string, cwd?: string) => SwarmSession;
  clearSession: (chatSessionKey: string) => void;
}

function makeId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export const useSwarmStore = create<SwarmStoreState>((set, get) => ({
  sessionsByChatKey: loadPersistedSessions(),
  paneOpen: false,
  activeTab: 'board',
  selectedMemberName: null,
  boardFilterMember: null,

  openPane: (tab) =>
    set((state) => ({
      paneOpen: true,
      activeTab: tab ?? state.activeTab,
    })),

  closePane: () => set({ paneOpen: false }),

  setActiveTab: (tab) => set({ activeTab: tab }),

  selectMember: (name) => set({ selectedMemberName: name }),

  setBoardFilterMember: (name) => set({ boardFilterMember: name }),

  createSession: ({ id, chatSessionKey, cwd, task, title, coordinatorModelLabel }) => {
    const now = Date.now();
    const coordinator: SwarmMember = {
      name: 'coordinator',
      role: 'coordinator',
      summary: 'Breaks down the task, assigns workers, and synthesizes results.',
      ownedPaths: [],
      readOnly: true,
      color: pickMemberColor(0, 'coordinator'),
      status: 'working',
      modelLabel: coordinatorModelLabel,
      cliSessionId: makeId('swarm_cli_coord'),
      hasRunOnce: false,
      turnCount: 0,
      liveOutput: '',
      logs: [
        {
          id: makeId('log'),
          timestamp: now,
          direction: 'input',
          text: task,
        },
      ],
      lastActiveAt: now,
    };

    const session: SwarmSession = {
      id,
      chatSessionKey,
      cwd,
      title: title?.trim() || task.trim().slice(0, 48) || 'Swarm Session',
      task,
      status: 'planning',
      createdAt: now,
      updatedAt: now,
      members: [coordinator],
      posts: [],
      lastReadSeq: 0,
    };

    set((state) => {
      const next = { ...state.sessionsByChatKey, [chatSessionKey]: session };
      persistSessions(next);
      return {
        sessionsByChatKey: next,
        paneOpen: true,
        activeTab: 'board',
        selectedMemberName: null,
        boardFilterMember: null,
      };
    });
    return session;
  },

  getSession: (chatSessionKey) => get().sessionsByChatKey[chatSessionKey],

  updateSession: (chatSessionKey, updater) => {
    set((state) => {
      const current = state.sessionsByChatKey[chatSessionKey];
      if (!current) return state;
      const updated = { ...updater(current), updatedAt: Date.now() };
      const next = { ...state.sessionsByChatKey, [chatSessionKey]: updated };
      persistSessions(next);
      return { sessionsByChatKey: next };
    });
  },

  setSessionStatus: (chatSessionKey, status, extra) => {
    get().updateSession(chatSessionKey, (session) => ({
      ...session,
      status,
      title: extra?.title ?? session.title,
      finalSummary: extra?.finalSummary ?? session.finalSummary,
      error: extra?.error ?? (status === 'error' ? session.error : undefined),
      completedAt:
        status === 'completed' || status === 'stopped' || status === 'error'
          ? Date.now()
          : session.completedAt,
    }));
  },

  addMembers: (chatSessionKey, members) => {
    get().updateSession(chatSessionKey, (session) => {
      const existingNames = new Set(session.members.map((m) => m.name));
      const toAdd = members.filter((m) => !existingNames.has(m.name));
      if (toAdd.length === 0) return session;
      return {
        ...session,
        members: [...session.members, ...toAdd],
      };
    });
  },

  updateMember: (chatSessionKey, memberName, updater) => {
    get().updateSession(chatSessionKey, (session) => ({
      ...session,
      members: session.members.map((m) =>
        m.name === memberName ? updater(m) : m,
      ),
    }));
  },

  setMemberStatus: (chatSessionKey, memberName, status, extra) => {
    const now = Date.now();
    get().updateMember(chatSessionKey, memberName, (m) => ({
      ...m,
      status,
      lastActiveAt: now,
      error: extra?.error !== undefined ? extra.error : status === 'error' ? m.error : undefined,
      liveOutput: extra?.clearLiveOutput ? '' : m.liveOutput,
      hasRunOnce: extra?.hasRunOnce ?? m.hasRunOnce,
      turnCount: extra?.incrementTurn ? m.turnCount + 1 : m.turnCount,
    }));
  },

  appendMemberLiveOutput: (chatSessionKey, memberName, chunk) => {
    if (!chunk) return;
    // Live output is high-frequency; update memory without thrashing localStorage.
    set((state) => {
      const session = state.sessionsByChatKey[chatSessionKey];
      if (!session) return state;
      const now = Date.now();
      return {
        sessionsByChatKey: {
          ...state.sessionsByChatKey,
          [chatSessionKey]: {
            ...session,
            updatedAt: now,
            members: session.members.map((m) =>
              m.name === memberName
                ? {
                    ...m,
                    liveOutput: (m.liveOutput + chunk).slice(-8000),
                    lastActiveAt: now,
                  }
                : m,
            ),
          },
        },
      };
    });
  },

  appendMemberLog: (chatSessionKey, memberName, entry) => {
    const now = entry.timestamp ?? Date.now();
    get().updateMember(chatSessionKey, memberName, (m) => ({
      ...m,
      lastActiveAt: now,
      logs: [
        ...m.logs.slice(-(MAX_LOGS_PER_MEMBER - 1)),
        {
          id: makeId('log'),
          timestamp: now,
          direction: entry.direction,
          text: entry.text,
        },
      ],
    }));
  },

  addPost: (chatSessionKey, postInput) => {
    const current = get().sessionsByChatKey[chatSessionKey];
    if (!current) return null;
    const seq = (current.posts[current.posts.length - 1]?.seq ?? 0) + 1;
    const post: SwarmPost = {
      id: makeId('post'),
      seq,
      timestamp: postInput.timestamp ?? Date.now(),
      from: postInput.from,
      mentions: Array.from(new Set(postInput.mentions.filter(Boolean))),
      isBroadcast:
        postInput.isBroadcast ?? postInput.mentions.includes('all'),
      kind: postInput.kind,
      body: postInput.body.trim(),
      filesChanged: postInput.filesChanged?.filter(Boolean),
      refSeq: postInput.refSeq,
    };
    get().updateSession(chatSessionKey, (session) => ({
      ...session,
      posts: [...session.posts, post],
    }));
    return post;
  },

  markBoardRead: (chatSessionKey) => {
    const current = get().sessionsByChatKey[chatSessionKey];
    if (!current) return;
    const latestSeq = current.posts[current.posts.length - 1]?.seq ?? 0;
    if (latestSeq <= current.lastReadSeq) return;
    get().updateSession(chatSessionKey, (session) => ({
      ...session,
      lastReadSeq: latestSeq,
    }));
  },

  seedDemoSession: (chatSessionKey, cwd = '') => {
    const base = Date.now() - 389_000;
    const session: SwarmSession = {
      id: makeId('swarm_demo'),
      chatSessionKey,
      cwd,
      title: 'stats and dedupe packages',
      task: 'Add an internal/stats package and an internal/dedupe package with table-driven tests and verifier review.',
      status: 'running',
      createdAt: base,
      updatedAt: base + 389_000,
      lastReadSeq: 4,
      members: [
        {
          name: 'coordinator',
          role: 'coordinator',
          summary: 'Breaks down the task, assigns workers, and synthesizes results.',
          ownedPaths: [],
          readOnly: true,
          color: pickMemberColor(0, 'coordinator'),
          status: 'waiting',
          modelLabel: 'claude-sonnet',
          cliSessionId: makeId('demo_coord'),
          hasRunOnce: true,
          turnCount: 1,
          liveOutput: '',
          logs: [
            {
              id: makeId('log'),
              timestamp: base,
              direction: 'output',
              text: 'Planned "stats and dedupe packages" with 4 workers: @stats, @dedupe, @verifier, @monitor',
            },
          ],
          lastActiveAt: base,
        },
        {
          name: 'stats',
          role: 'author',
          summary: 'implementing internal/stats (ByTag and ByDomain bookmark counters)',
          ownedPaths: ['internal/stats/stats.go', 'internal/stats/stats_test.go'],
          readOnly: false,
          color: pickMemberColor(1, 'author'),
          status: 'done',
          modelLabel: 'claude-sonnet',
          cliSessionId: makeId('demo_stats'),
          hasRunOnce: true,
          turnCount: 1,
          liveOutput: '',
          logs: [
            {
              id: makeId('log'),
              timestamp: base + 240_000,
              direction: 'output',
              text: 'Implemented ByTag and ByDomain with table-driven tests in internal/stats/.',
            },
          ],
          lastActiveAt: base + 240_000,
        },
        {
          name: 'dedupe',
          role: 'author',
          summary: 'implementing internal/dedupe (URL normalization and duplicate groups)',
          ownedPaths: ['internal/dedupe/dedupe.go', 'internal/dedupe/dedupe_test.go'],
          readOnly: false,
          color: pickMemberColor(2, 'author'),
          status: 'done',
          modelLabel: 'claude-sonnet',
          cliSessionId: makeId('demo_dedupe'),
          hasRunOnce: true,
          turnCount: 1,
          liveOutput: '',
          logs: [
            {
              id: makeId('log'),
              timestamp: base + 300_000,
              direction: 'output',
              text: 'Implemented Normalize and Find with 39 table-driven subtests in internal/dedupe/.',
            },
          ],
          lastActiveAt: base + 300_000,
        },
        {
          name: 'verifier',
          role: 'verifier',
          summary: 'running go test ./... and reviewing all diffs',
          ownedPaths: [],
          readOnly: true,
          color: pickMemberColor(3, 'verifier'),
          status: 'working',
          modelLabel: 'claude-sonnet',
          cliSessionId: makeId('demo_verifier'),
          hasRunOnce: true,
          turnCount: 1,
          liveOutput: 'Running go test -count=1 -v ./...\nPASS ok internal/stats (0.14s)\nPASS ok internal/dedupe (0.19s)',
          logs: [
            {
              id: makeId('log'),
              timestamp: base + 320_000,
              direction: 'input',
              text: 'Verify internal/stats and internal/dedupe diffs and run go test ./... and go vet ./...',
            },
          ],
          lastActiveAt: base + 389_000,
        },
        {
          name: 'monitor',
          role: 'monitor',
          summary: 'watching the board to prevent stalls',
          ownedPaths: [],
          readOnly: true,
          color: pickMemberColor(4, 'monitor'),
          status: 'waiting',
          modelLabel: 'claude-sonnet',
          cliSessionId: makeId('demo_monitor'),
          hasRunOnce: false,
          turnCount: 0,
          liveOutput: '',
          logs: [],
          lastActiveAt: base,
        },
      ],
      posts: [
        {
          id: makeId('post'),
          seq: 1,
          timestamp: base,
          from: 'coordinator',
          mentions: ['dedupe', 'stats', 'verifier'],
          isBroadcast: false,
          kind: 'brief',
          body: 'You own `internal/stats/` (`internal/stats/stats.go` and `internal/stats/stats_test.go`). Implement `ByTag` and `ByDomain` with table-driven tests.',
        },
        {
          id: makeId('post'),
          seq: 2,
          timestamp: base + 5_000,
          from: 'coordinator',
          mentions: ['dedupe', 'stats', 'verifier'],
          isBroadcast: false,
          kind: 'brief',
          body: 'You own `internal/dedupe/` (`internal/dedupe/dedupe.go` and `internal/dedupe/dedupe_test.go`). Implement URL normalization and duplicate group detection.',
        },
        {
          id: makeId('post'),
          seq: 3,
          timestamp: base + 10_000,
          from: 'coordinator',
          mentions: ['dedupe', 'stats', 'verifier'],
          isBroadcast: false,
          kind: 'brief',
          body: 'You are the read-only verifier. Do NOT create, edit, or delete any files. Wait for both authors, then run `go test ./...` and `go vet ./...`.',
        },
        {
          id: makeId('post'),
          seq: 4,
          timestamp: base + 15_000,
          from: 'coordinator',
          mentions: ['monitor'],
          isBroadcast: false,
          kind: 'brief',
          body: 'You are this swarm stall monitor. Post only to break a stall.',
        },
        {
          id: makeId('post'),
          seq: 5,
          timestamp: base + 240_000,
          from: 'stats',
          mentions: ['verifier'],
          isBroadcast: false,
          kind: 'update',
          body: '`internal/stats` is ready for verification (ref #1).',
          filesChanged: ['internal/stats/stats.go', 'internal/stats/stats_test.go'],
          refSeq: 1,
        },
        {
          id: makeId('post'),
          seq: 6,
          timestamp: base + 300_000,
          from: 'dedupe',
          mentions: ['verifier'],
          isBroadcast: false,
          kind: 'update',
          body: '`internal/dedupe` is ready for verification (ref #2).',
          filesChanged: ['internal/dedupe/dedupe.go', 'internal/dedupe/dedupe_test.go'],
          refSeq: 2,
        },
      ],
    };
    set((state) => {
      const next = { ...state.sessionsByChatKey, [chatSessionKey]: session };
      persistSessions(next);
      return {
        sessionsByChatKey: next,
        paneOpen: true,
        activeTab: 'board',
        selectedMemberName: null,
        boardFilterMember: null,
      };
    });
    return session;
  },

  clearSession: (chatSessionKey) => {
    set((state) => {
      const next = { ...state.sessionsByChatKey };
      delete next[chatSessionKey];
      persistSessions(next);
      return { sessionsByChatKey: next };
    });
  },
}));
