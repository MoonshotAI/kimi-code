
import type { AppProjectMessageReport, AppTask, SessionPlan } from '../api/types';
import type { ConversationContinuation, ConversationRequestDebug, ModelContextSource, ModelContextTool } from '../conversation/types';
import type { SessionDisplayStatus } from '../lib/sessionDisplayStatus';
import type { SessionEnvironmentKind } from '../lib/sessionWorktree';

export interface FileData {
  path: string;
  content: string;
  encoding: 'utf-8' | 'base64';
  mime: string;
  languageId?: string;
  isBinary: boolean;
  size: number;
  lineCount?: number;
  truncated?: boolean;
}

export const FILE_PREVIEW_MAX_BYTES = 10_485_760;

export interface FileItem {
  path: string;
  name: string;
  kind?: 'file' | 'directory' | 'symlink';
  matchPositions?: number[];
}

export interface Session {
  id: string;
  title: string;
  time: string;
  status: SessionDisplayStatus;
  busy: boolean;
  unread: boolean;
  approvals: number;
  questions: number;
  pendingInteraction?: 'none' | 'approval' | 'question';
  lastTurnReason?: 'completed' | 'cancelled' | 'failed';
  updatedAt?: string;
  lastPrompt?: string;
  workspaceId?: string;
  projectId?: string;
  workspaceName?: string;
  hostId?: string;
  pinned?: boolean;
  archived?: boolean;
  cwd?: string;
  cwdLabel?: string;
  pullRequest?: { number: number; state: 'open' | 'closed' | 'merged'; url: string } | null;
  environment?: Exclude<SessionEnvironmentKind, 'local'>;
}

export interface WorkspaceView {
  id: string;
  name: string;
  root: string;
  hostId?: string;
  shortPath: string;
  additionalDirs: string[];
  sessionCount: number;
}

export interface WorkspaceGroup {
  workspace: WorkspaceView;
  sessions: Session[];
  hasMore: boolean;
  loadingMore: boolean;
  initialCount: number;
  pinnedCount: number;
}

export type PinnedEntry =
  | { key: string; kind: 'workspace'; group: WorkspaceGroup }
  | { key: string; kind: 'session'; session: Session };

export type WorkspaceScope = 'current' | 'all';

export type ToolStatus = 'ok' | 'running' | 'error' | 'cancelled';

export interface McpAuthRequest {
  serverName: string;
  waitId: string;
  authorizationUrl: string;
  expiresAt: number;
}

export type McpAuthCard =
  | { phase: 'waiting'; serverName: string; request: McpAuthRequest }
  | { phase: 'approval' | 'preparing' | 'unavailable' | 'reconnecting' | 'connected' | 'failed' | 'cancelled' | 'expired' | 'reconnectFailed'; serverName: string };

export interface ToolCall {
  mcpAuth?: McpAuthCard;
  id: string;
  name: string;
  arg: string;
  status: ToolStatus;
  agentId?: string;
  startedAt?: string;
  timing?: string;
  output?: string[];
  resultText?: string;
  note?: string;
  media?: ToolMedia;
  defaultExpanded?: boolean;
  planPath?: string;
  plan?: SessionPlan;
}

export interface ToolMedia {
  kind: 'image' | 'video' | 'audio';
  url: string;
  path?: string;
  name?: string;
  mimeType?: string;
  bytes?: number;
  dimensions?: string;
  fileId?: string;
  sessionId?: string;
}

export interface OpenMediaRequest {
  media: ToolMedia;
  originImg?: HTMLImageElement | null;
  images?: ToolMedia[];
  imageIndex?: number;
}

export type AgentPhase = 'queued' | 'working' | 'suspended' | 'completed' | 'failed' | 'cancelled';

export interface AgentMember {
  id: string;
  toolCallId?: string;
  name: string;
  kind?: AppTask['kind'];
  subagentType?: string;
  model?: string;
  thinkingEffort?: string;
  phase: AgentPhase;
  status: 'running' | 'completed' | 'failed' | 'cancelled';
  prompt?: string;
  outputLines?: string[];
  outputLoading?: boolean;
  outputUnavailable?: boolean;
  text?: string;
  suspendedReason?: string;
  swarmIndex?: number;
}

export interface DiffViewLine {
  type: 'add' | 'del' | 'context' | 'hunk';
  text: string;
  oldNo?: number;
  newNo?: number;
}

export type ApprovalBlock = (
  | { kind: 'diff'; path: string; diff: DiffViewLine[] }
  | { kind: 'shell'; command: string; cwd?: string; danger?: string }
  | { kind: 'file'; path: string; content: string; language?: string }
  | { kind: 'fileop'; op: string; path: string; detail?: string; tool?: string }
  | { kind: 'url'; method?: string; url: string }
  | { kind: 'search'; query: string; scope?: string }
  | { kind: 'invocation'; target: 'skill' | 'agent'; name: string; description?: string }
  | { kind: 'goal'; objective: string; completionCriterion?: string }
  | { kind: 'todo'; items: { title: string; status: string }[] }
  | {
      kind: 'plan_review';
      plan: string;
      path?: string;
      options?: { label: string; description?: string }[];
    }
  | { kind: 'browser'; input: Record<string, unknown> }
  | { kind: 'generic'; summary: string }
) & {
  review?: {
    outcome: 'escalated' | 'failed';
    risk?: 'low' | 'medium' | 'high';
    reason: string;
  };
};

export interface TurnCompactionError {
  code: string;
  message: string;
  statusCode?: number;
  requestId?: string;
}

export type TurnRole = 'user' | 'assistant' | 'compaction' | 'cron' | 'goal' | 'project_message';

export interface ProjectMessageTurnData {
  messageId?: string;
  fromAgentId: string;
  fromLabel?: string;
  summary?: string;
  delivery?: 'turn' | 'steer';
  forwarded?: boolean;
  note?: string;
  pending?: boolean;
  report?: AppProjectMessageReport;
  recipients?: string[];
}

export interface FilePreviewRequest {
  path: string;
  line?: number;
  content?: string;
  urlSuffix?: string;
  assumed?: boolean;
}

export interface CronTurnData {
  jobId?: string;
  cron?: string;
  recurring?: boolean;
  coalescedCount?: number;
  stale?: boolean;
  missedCount?: number;
}

export interface TaskNotification {
  id: string;
  type: string;
  sourceKind: string;
  sourceId: string;
  agentId?: string;
  title: string;
  severity: string;
  body: string;
  outputFile?: { path: string; bytes?: number };
  outputPreview?: { text: string; bytes?: number; truncated?: boolean };
  questionAnswer?: { answers: Record<string, string | true>; note: string };
  raw: string;
  createdAt?: string;
}

export interface ContextCue {
  readonly id: string;
  readonly kind: ModelContextSource | 'command' | 'note';
  readonly name?: string;
  readonly path?: string;
  readonly text: string;
  readonly tools?: readonly ModelContextTool[];
}

export type TurnBlock = (
  | { kind: 'text'; text: string; final?: boolean }
  | {
      kind: 'thinking';
      thinking: string;
      startedAt?: string;
      durationMs?: number;
    }
  | { kind: 'tool'; tool: ToolCall }
  | { kind: 'notification'; notification: TaskNotification }
  | { kind: 'context'; cue: ContextCue }
) & { streaming?: boolean; debug?: readonly ConversationRequestDebug[] };

export interface TurnAttachment {
  kind: 'image' | 'video' | 'file';
  url: string;
  fileId?: string;
  sessionId?: string;
  name?: string;
  mediaType?: string;
  size?: number;
  mediaOrdinal?: number;
}

export interface ChatTurn {
  id: string;
  clientMetadata?: readonly Readonly<Record<string, unknown>>[];
  sessionId?: string;
  role: TurnRole;
  no: number;
  text: string;
  undoTurnId?: string;
  sourceTurnId?: string;
  sourceReplyId?: string;
  steered?: boolean;
  steerPhase?: 'sending' | 'accepted' | 'injected';
  promptIds?: readonly string[];
  thinking?: string;
  tools?: ToolCall[];
  blocks?: TurnBlock[];
  approval?: ApprovalBlock;
  approvalId?: string;
  daemonTurnId?: number;
  forkTurnIndex?: number;
  daemonTurnState?: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
  daemonTurnContinuation?: ConversationContinuation;
  attachments?: TurnAttachment[];
  inlineAttachments?: TurnAttachment[];
  compaction?: { trigger?: 'manual' | 'auto'; tokensBefore?: number; tokensAfter?: number; error?: TurnCompactionError };
  createdAt?: string;
  endedAt?: string;
  durationMs?: number;
  skillActivation?: { name: string; path?: string; args?: string };
  skillActivations?: { name: string; path?: string; args?: string }[];
  pluginCommand?: { pluginId: string; commandName: string; args?: string };
  cron?: CronTurnData;
  projectMessage?: ProjectMessageTurnData;
  goalContinuation?: boolean;
  contextBefore?: readonly ContextCue[];
  contextAfter?: readonly ContextCue[];
}

export interface TodoView {
  title: string;
  status: 'pending' | 'in_progress' | 'done';
}

export type TaskState = 'run' | 'done' | 'fail' | 'cancelled';

export interface TaskItem {
  id: string;
  agentId?: string;
  name: string;
  kind: string;
  state: TaskState;
  timing: string;
  durationMs?: number;
  meta?: string;
  output?: string[];
  runInBackground?: boolean;
  parentToolCallId?: string;
  swarmIndex?: number;
  completedAt?: string;
  createdAt?: string;
  model?: string;
  thinkingEffort?: string;
}

export interface ConversationStatus {
  model: string;
  modelId: string;
  ctxUsed: number;
  ctxMax: number;
  permission?: 'manual' | 'auto' | 'yolo';
  branch: string;
  cwd: string;
  isGitRepo: boolean;
}

export interface ActivationBadges {
  plan: boolean;
  goal: { status: string; turnsUsed: number; elapsedMs: number } | null;
  swarm: { done: number; total: number } | null;
}

export interface QueuedPromptView {
  id: string;
  snapshot?: unknown;
  text: string;
  attachmentCount: number;
  attachments?: TurnAttachment[];
  editText?: string;
  editable?: boolean;
  sending?: boolean;
}

export interface UIQuestion {
  questionId: string;
  sessionId: string;
  agentId?: string;
  toolCallId?: string;
  questions: {
    id: string;
    question: string;
    header?: string;
    body?: string;
    options: { id: string; label: string; description?: string; recommended?: boolean }[];
    multiSelect?: boolean;
    allowOther?: boolean;
    otherLabel?: string;
    otherDescription?: string;
    folderTrust?: { path: string; shown: string; thread: string };
  }[];
}

export type ActivityState =
  | 'idle'
  | 'running'
  | 'awaiting-approval'
  | 'awaiting-question';

export type ConnectionState = 'connecting' | 'connected' | 'disconnected';

export type PermissionMode = 'manual' | 'auto' | 'yolo';

export interface TurnFileChange {
  path: string;
  added: number;
  removed: number;
  binary?: boolean;
  oversize?: boolean;
  status?: string;
  daemonTurnId?: number;
}
