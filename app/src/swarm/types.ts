export type SwarmMemberRole = 'coordinator' | 'author' | 'verifier' | 'monitor';

export type SwarmMemberStatus =
  | 'idle'
  | 'working'
  | 'waiting'
  | 'done'
  | 'error'
  | 'killed';

export type SwarmSessionStatus =
  | 'planning'
  | 'running'
  | 'completed'
  | 'stopped'
  | 'error';

export type SwarmPostKind =
  | 'brief'
  | 'update'
  | 'verification'
  | 'steer'
  | 'monitor'
  | 'summary'
  | 'error';

export interface SwarmMemberLogEntry {
  id: string;
  timestamp: number;
  direction: 'input' | 'output' | 'system';
  text: string;
}

export interface SwarmMember {
  /** Roster name, e.g. "coordinator", "stats", "dedupe", "verifier", "monitor". */
  name: string;
  role: SwarmMemberRole;
  /** Short description of what this member owns. */
  summary: string;
  /** File/directory ownership boundaries (informational + prompt contract). */
  ownedPaths: string[];
  /** Read-only flag (true for verifier & monitor). */
  readOnly: boolean;
  /** Accent color hex for avatar & graph node. */
  color: string;
  status: SwarmMemberStatus;
  /** Model label shown in Members tab. */
  modelLabel?: string;
  /** Independent CLI session id so this worker keeps warm context across wakeups. */
  cliSessionId: string;
  /** Whether the worker has already run at least one turn (for `--resume`). */
  hasRunOnce: boolean;
  /** Number of turns executed by this member. */
  turnCount: number;
  /** Live streaming chunk while status === 'working'. */
  liveOutput: string;
  /** Detailed per-member transcript entries. */
  logs: SwarmMemberLogEntry[];
  /** Last activity timestamp (ms). */
  lastActiveAt: number;
  /** Last error message if status === 'error'. */
  error?: string;
}

export interface SwarmPost {
  id: string;
  /** 1-based monotonic sequence number (#1, #2, ...). */
  seq: number;
  timestamp: number;
  /** Roster name of sender ("coordinator", "stats", "user", etc.). */
  from: string;
  /** Parsed @mentions (roster names or "all"). Empty if no mention. */
  mentions: string[];
  /** True when the post explicitly contains @all. */
  isBroadcast: boolean;
  kind: SwarmPostKind;
  body: string;
  /** Optional files added/modified mentioned in the post. */
  filesChanged?: string[];
  /** Optional reference to an earlier post seq (e.g. ref #1). */
  refSeq?: number;
}

export interface SwarmSession {
  id: string;
  /** Bound UGS chat session key (workspaceId:sessionId or sessionId). */
  chatSessionKey: string;
  /** Workspace root path where this swarm operates. */
  cwd: string;
  /** Short title shown in the Swarm Pane header (e.g. "stats and dedupe packages"). */
  title: string;
  /** Original user task after `/swarm`. */
  task: string;
  status: SwarmSessionStatus;
  createdAt: number;
  updatedAt: number;
  completedAt?: number;
  /** Ordered list of members (coordinator first, then authors, verifier, monitor). */
  members: SwarmMember[];
  /** Chronological shared message board posts. */
  posts: SwarmPost[];
  /** Highest post seq already seen by the user (for the "New" divider). */
  lastReadSeq: number;
  /** Final coordinator summary posted back to the main chat. */
  finalSummary?: string;
  /** Error message if the swarm failed at top level. */
  error?: string;
}

export type SwarmPaneTab = 'board' | 'members' | 'graph';

export interface SwarmPlanWorkerSpec {
  name: string;
  role: 'author' | 'verifier' | 'monitor';
  summary: string;
  ownedPaths: string[];
  readOnly: boolean;
  brief: string;
}

export interface SwarmPlan {
  title: string;
  coordinatorIntro: string;
  workers: SwarmPlanWorkerSpec[];
}
