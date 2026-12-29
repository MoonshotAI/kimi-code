
import type { ToolMedia } from '../client/types';
import type { AppNoticeCopyLink, AppNoticeDetail, AppNoticePosition } from '../contracts';
import type { ConversationFrame, ConversationTurnsPage } from '../conversation/types';
import type { RcDeviceList } from '../lib/rcDevicesApi';
import type {
  FetchProviderModelsInput,
  FetchProviderModelsResult,
} from '@moonshot-ai/kimi-code-product/provider-models';
import type { UiPreferenceOperation } from '@moonshot-ai/kimi-code-product/ui-preferences';

export type {
  FetchedProviderModel,
  FetchModelsErrorKind,
  FetchProviderModelsInput,
  FetchProviderModelsResult,
} from '@moonshot-ai/kimi-code-product/provider-models';
export type {
  DesktopAnnouncement,
  DesktopAnnouncementButton,
  DesktopAnnouncementText,
} from '@moonshot-ai/kimi-code-product/resource-configs';

export interface AppUiPreferences {
  readonly revision: number;
  readonly values: Record<string, unknown>;
}

export interface AgentRef {
  readonly agentId: string;
  readonly role?: 'child' | 'member';
}

export interface Page<T> {
  items: T[];
  hasMore: boolean;
}

export interface PageRequest {
  beforeId?: string;
  afterId?: string;
  pageSize?: number;
}

export type AppNoticeSeverity = 'info' | 'success' | 'warning' | 'error';

export interface AppNotice {
  severity: AppNoticeSeverity;
  title: string;
  message?: string;
  details?: AppNoticeDetail[];
  copyLink?: AppNoticeCopyLink;
  position?: AppNoticePosition;
  persistent?: boolean;
}

export type AppWarning = string | AppNotice;

export interface AppTurnError {
  code?: string;
  message?: string;
  name?: string;
  retryable?: boolean;
  statusCode?: number;
  requestId?: string;
  providerErrorCode?: string;
  endReason?: string;
}

export interface AppTurnRetry {
  failedAttempt: number;
  nextAttempt: number;
  maxAttempts: number;
  delayMs: number;
  errorName?: string;
  errorMessage?: string;
  statusCode?: number;
}

export interface AppSessionUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  totalCostUsd: number;
  contextTokens: number;
  contextLimit: number;
  turnCount: number;
}

export type AppClientKind = 'desktop' | 'desktop/rc' | 'cli' | 'cli/web' | 'cli/rc' | 'vscode' | 'acp';

export type AppVisibilityClientKind = 'desktop' | 'cli' | 'vscode' | 'acp';

export interface AppSessionLockHolder {
  pid: number;
  hostname: string;
  clientIdentity: string;
  clientDisplayName?: string;
  startedAt: number;
}

export interface AppSessionAccess {
  writable: boolean;
  holder?: AppSessionLockHolder;
}

export interface AppTakeoverBackgroundTask {
  taskId: string;
  toolName?: string;
  description?: string;
  startedAt?: number;
}

export interface AppTakeoverSessionResponse {
  takenOver: boolean;
  status: 'accepted' | 'already_writable' | 'declined' | 'timeout' | 'cancelled';
  reason?: 'busy' | 'background_tasks' | 'compacting' | 'awaiting_interaction' | 'flush_failed' | 'quiescence_timeout';
  backgroundTasks?: AppTakeoverBackgroundTask[];
  holder?: AppSessionLockHolder;
}

export interface AppSession {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  busy: boolean;
  mainTurnActive?: boolean;
  pendingInteraction?: 'none' | 'approval' | 'question';
  lastTurnReason?: 'completed' | 'cancelled' | 'failed';
  archived: boolean;
  archivedAt?: string;
  lastPrompt?: string;
  cwd: string;
  model: string;
  usage: AppSessionUsage;
  messageCount: number;
  workspaceId?: string;
  projectId?: string;
  parentSessionId?: string;
  pullRequest?: { number: number; state: 'open' | 'closed' | 'merged'; url: string } | null;
  hostId?: string;
  worktree?: AppSessionWorktree;
  clientKind?: AppClientKind;
  visibility?: readonly AppVisibilityClientKind[];
  sessionAccess?: AppSessionAccess;
}

export interface AppWorktreeBase {
  ref: string;
  remote: boolean;
  commit?: string;
}

export interface AppWorktreeSetupRequest {
  sourceBranch: string;
  includeLocalChanges?: boolean;
  useRemote?: boolean;
}

export type AppWorktreeSetupStepKind = 'fetch' | 'prune' | 'create' | 'changes' | 'include';

export type AppWorktreeSetupStepState = 'pending' | 'running' | 'done' | 'failed' | 'stopped' | 'skipped';

export interface AppWorktreeSetupStep {
  kind: AppWorktreeSetupStepKind;
  state: AppWorktreeSetupStepState;
  ref?: string;
  command?: string;
  output?: string;
  timedOut?: boolean;
}

export type AppWorktreeSetupFailureKind =
  | 'fetch_failed'
  | 'fetch_timeout'
  | 'conflict'
  | 'disk_full'
  | 'create_failed';

export interface AppWorktreeSetupFailure {
  kind: AppWorktreeSetupFailureKind;
  remoteRef?: string;
  conflictFiles?: string[];
  timeoutSeconds?: number;
}

export type AppWorktreeSetupStatus =
  | 'running'
  | 'ready'
  | 'failed'
  | 'stopped'
  | 'local';

export interface AppWorktreeSetup {
  status: AppWorktreeSetupStatus;
  purpose: 'create' | 'recreate';
  request: AppWorktreeSetupRequest;
  steps: AppWorktreeSetupStep[];
  commandsRan: number;
  startedAt: string;
  endedAt?: string;
  stoppedStep?: AppWorktreeSetupStepKind;
  failure?: AppWorktreeSetupFailure;
}

export interface AppSessionWorktree {
  path?: string;
  branch?: string;
  base?: AppWorktreeBase;
  includedLocalChanges?: boolean;
  missing?: boolean;
  branchMissing?: boolean;
  setup: AppWorktreeSetup;
  heldPrompt?: AppWorktreeHeldPrompt;
}

export interface AppWorktreeHeldPrompt {
  promptId: string;
  kind: 'prompt' | 'skill';
  createdAt: string;
  content: AppMessageContent[];
  skill?: AppSkillRef;
  skills?: AppSkillRef[];
  metadata?: Record<string, unknown>;
  failure?: { code: number; msg: string };
}

export interface AppSkillRef {
  name: string;
  path?: string;
  args?: string;
}

export interface AppWorktreeSessionRef {
  id: string;
  title: string;
  archived: boolean;
  busy: boolean;
}

export type AppWorktreeSizeStatus = 'pending' | 'measuring' | 'ready' | 'failed';

export interface AppWorktree {
  path: string;
  name: string;
  repoRoot: string;
  workspaceId?: string;
  workspaceName?: string;
  branch?: string;
  origin: 'product' | 'external';
  sizeBytes?: number;
  sizeStatus?: AppWorktreeSizeStatus;
  sessions: AppWorktreeSessionRef[];
  project?: AppWorktreeProject;
}

export interface AppWorktreeProject {
  id: string;
  name: string;
  archived: boolean;
  deleted: boolean;
  worktreeId: string;
  state: AppProjectWorktreeState;
  threadId?: string;
  threadTitle?: string;
}

export interface AppWorktreeRisk {
  path: string;
  branch?: string;
  uncommittedFiles: number;
  unpushedCommits: number;
  sessions: AppWorktreeSessionRef[];
}

export type AppGitBranchRemoteSource = 'upstream' | 'same_name';

export interface AppGitBranch {
  name: string;
  committedAt: string;
  remoteRef?: string;
  remote?: string;
  remoteSource?: AppGitBranchRemoteSource;
}

export type WorktreeUnavailableReason =
  | 'loading'
  | 'remote_host'
  | 'not_git_repo'
  | 'repo_subdirectory'
  | 'invalid_git_metadata'
  | 'empty_repo'
  | 'git_unavailable'
  | 'git_check_failed'
  | 'repo_check_failed'
  | 'request_failed';

export interface WorkspaceGitBranches {
  isRepo: boolean;
  headBranch?: string;
  dirty: boolean;
  remotes: string[];
  branches: AppGitBranch[];
  worktreeUnavailableReason?: WorktreeUnavailableReason;
}

export interface WorktreeList {
  items: AppWorktree[];
  totalSizeBytes?: number;
}

export interface WorktreeInspection {
  items: AppWorktreeRisk[];
  errors: Record<string, GitBatchError>;
}

export interface RemoveWorktreeInput {
  path: string;
  deleteBranch?: boolean;
  batchCount?: number;
}

export interface RemoveWorktreeResult {
  removed: true;
  branchDeleted: boolean;
}

export type WorktreeRemoveFailureReason = 'in_use' | 'session_busy' | 'unknown';

export interface WorktreeRemoveFailure {
  reason: WorktreeRemoveFailureReason;
  output: string;
}

export interface WorktreeLookup {
  repoRoot: string;
  branch?: string;
  workspace?: AppWorkspace;
  sessionCount: number;
}

export type SessionWorktreeAction =
  | 'retry'
  | 'cancel'
  | 'useLocal'
  | 'recreate';

export interface SessionWorktreeRetryInput {
  includeLocalChanges?: boolean;
  useRemote?: boolean;
}

export interface DeleteSessionInput {
  removeWorktree?: boolean;
  deleteBranch?: boolean;
}

export type DeleteSessionWorktreeOutcomeKind = 'removed' | 'kept_in_use' | 'missing' | 'failed';

export interface DeleteSessionWorktreeOutcome {
  outcome: DeleteSessionWorktreeOutcomeKind;
  branchDeleted?: boolean;
  otherSessions?: number;
  reason?: WorktreeRemoveFailureReason;
  output?: string;
}

export interface DeleteSessionResult {
  deleted: true;
  worktree?: DeleteSessionWorktreeOutcome;
}

export type SessionActivity = 'idle' | 'turn' | 'background';

export type SessionsSort = 'updated_at_desc' | 'updated_at_asc' | 'created_at_desc';

export type PullRequestStatus = 'found' | 'none' | 'unavailable' | 'failed';

export const GIT_CHANGE_SCOPES = ['uncommitted', 'staged', 'unstaged', 'commit', 'branch'] as const;
export type GitChangeScope = (typeof GIT_CHANGE_SCOPES)[number];

export const GIT_FILE_STATUS_CODES = [
  'modified',
  'added',
  'deleted',
  'renamed',
  'copied',
  'typechange',
  'untracked',
  'conflicted',
  'unchanged',
] as const;
export type GitFileStatusCode = (typeof GIT_FILE_STATUS_CODES)[number];

export interface GitLineStats {
  additions: number;
  deletions: number;
  binary?: boolean;
}

export interface GitFileChange {
  path: string;
  indexStatus: GitFileStatusCode;
  worktreeStatus: GitFileStatusCode;
  renamedFrom?: string;
  stagedStats?: GitLineStats;
  unstagedStats?: GitLineStats;
  uncommittedStats?: GitLineStats;
}

export interface GitRepoOperation {
  kind: 'rebase' | 'merge' | 'cherry-pick' | 'revert' | 'bisect';
  step?: number;
  total?: number;
  onto?: string;
}

export interface GitCommitSummary {
  sha: string;
  shortSha: string;
  parents: string[];
  author: string;
  email: string;
  date: string;
  subject: string;
  body: string;
  local: boolean;
}

export interface GitRefSummary {
  name: string;
  fullName: string;
  kind: 'local' | 'remote';
  sha: string;
  upstream?: string;
  isHead?: boolean;
}

export interface GitRevisionChanges {
  files: GitFileChange[];
  additions: number;
  deletions: number;
  commit?: GitCommitSummary;
  mergeBase?: string;
  base?: string;
}

export interface GitRevisionQuery {
  scope: 'commit' | 'branch';
  ref?: string;
  base?: string;
}

export interface GitStatusEntry {
  branch: string;
  ahead: number;
  behind: number;
  entries: Record<string, string>;
  additions: number;
  deletions: number;
  pullRequest: { number: number; state: string; url: string } | null;
  upstream?: string;
  head?: string;
  detached?: boolean;
  statsError?: string;
  pullRequestStatus?: PullRequestStatus;
  pullRequestError?: string;
  files?: GitFileChange[];
  operation?: GitRepoOperation | null;
  commits?: GitCommitSummary[];
  refs?: GitRefSummary[];
  defaultBranch?: string;
  revision?: GitRevisionChanges;
}

export interface PullRequestResult {
  pullRequest: GitStatusEntry['pullRequest'];
  status?: PullRequestStatus;
  error?: string;
}

export interface GitStatusQuery {
  root?: string;
  agentId?: string;
  paths?: string[];
  includePullRequest?: boolean;
  includeUntracked?: boolean;
  includeFileDetails?: boolean;
  includeRepoOperation?: boolean;
  commitLimit?: number;
  includeRefs?: boolean;
  revision?: GitRevisionQuery;
}

export interface GitBatchError {
  code: number;
  msg: string;
}

export interface GitStatusBatchResult {
  results: Record<string, GitStatusEntry>;
  errors: Record<string, GitBatchError>;
}

export interface PullRequestBatchResult {
  results: Record<string, GitStatusEntry['pullRequest']>;
  statuses: Record<string, { status?: PullRequestStatus; error?: string }>;
  errors: Record<string, GitBatchError>;
}

export interface ListSessionsInput extends PageRequest {
  workspaceId?: string;
  workspaceIds?: string[];
  busy?: boolean;
  activities?: SessionActivity[];
  updatedAfter?: string;
  updatedBefore?: string;
  archived?: boolean | 'all';
  hasPrompt?: boolean;
  query?: string;
  localOnly?: boolean;
  excludeProjectChats?: boolean;
  sort?: SessionsSort;
  include?: 'git';
  pageToken?: string;
  page?: number;
}

export interface SessionsPage extends Page<AppSession> {
  nextPageToken: string | null;
  total: number;
  unavailableHosts?: string[];
}

export interface SessionGroup {
  workspaceId: string;
  sessions: AppSession[];
  total: number;
}

export interface SessionGroupsPage {
  groups: SessionGroup[];
  hasMore: boolean;
  nextPageToken: string | null;
  total: number;
  unavailableHosts?: string[];
}

export interface ListSessionGroupsInput {
  groupPageSize?: number;
  hasPrompt?: boolean;
  workspaceIds?: string[];
  busy?: boolean;
  activities?: SessionActivity[];
  archived?: boolean | 'all';
  sort?: SessionsSort;
  include?: 'git';
  pageSize?: number;
  pageToken?: string;
  page?: number;
}

export interface SessionIdProjection {
  id: string;
  archived: boolean;
  host_id?: string;
}

export interface ListSessionIdsInput {
  workspaceIds?: string[];
  busy?: boolean;
  activities?: SessionActivity[];
  updatedAfter?: string;
  updatedBefore?: string;
  archived?: boolean | 'all';
  hasPrompt?: boolean;
  excludeProjectChats?: boolean;
  sort?: SessionsSort;
  pageSize?: number;
  pageToken?: string;
  page?: number;
}

export interface SessionIdsPage {
  items: SessionIdProjection[];
  hasMore: boolean;
  nextPageToken: string | null;
  total: number;
  unavailableHosts?: string[];
}

export interface BatchSessionResult {
  id: string;
  ok: boolean;
  error?: { code: number; message: string };
}

export interface BatchSessionResponse {
  results: BatchSessionResult[];
  succeeded: number;
  failed: number;
}

export interface AppImportableSession {
  id: string;
  title?: string;
  clientKind?: AppClientKind;
  workspaceId: string;
  cwd?: string;
  updatedAt: string;
  archived: boolean;
}

export interface AppImportableSessionGroup {
  key: string;
  cwd?: string;
  workspaceId: string;
  total: number;
  items: AppImportableSession[];
}

export interface AppImportableSessionsPage {
  total: number;
  groups: AppImportableSessionGroup[];
  nextCursor?: string;
}

export interface ListImportableSessionsOptions {
  target: AppVisibilityClientKind;
  clientKinds?: AppClientKind[];
  q?: string;
  sessionId?: string;
  limit?: number;
  cursor?: string;
}

export interface AppWorkspace {
  id: string;
  root: string;
  hostId?: string;
  name: string;
  kind: 'managed' | 'implicit';
  additionalDirs: string[];
  lastOpenedAt?: string;
  sessionCount: number;
  clientKind?: AppClientKind;
  visibility?: readonly AppVisibilityClientKind[];
}

export interface FsBrowseEntry {
  name: string;
  path: string;
  isDir: boolean;
}

export interface FsBrowseResult {
  path: string;
  parent: string | null;
  entries: FsBrowseEntry[];
}

export type AppMessageRole = 'user' | 'assistant' | 'tool' | 'system';

export type AppMessageContent =
  | { type: 'text'; text: string; final?: boolean }
  | {
      type: 'toolUse';
      toolCallId: string;
      toolName: string;
      input: unknown;
      outputLines?: string[];
      agentRefs?: readonly AgentRef[];
    }
  | {
      type: 'toolResult';
      toolCallId: string;
      output: unknown;
      isError?: boolean;
      interrupted?: boolean;
      media?: ToolMedia;
    }
  | { type: 'image'; source: ImageSource; name?: string }
  | { type: 'video'; source: ImageSource; name?: string }
  | { type: 'file'; fileId: string; name: string; mediaType: string; size: number }
  | {
      type: 'thinking';
      thinking: string;
      signature?: string;
      startedAt?: string;
      durationMs?: number;
    }
  | { type: 'unknown'; raw: unknown };

export type ImageSource =
  | { kind: 'url'; url: string }
  | { kind: 'base64'; mediaType: string; data: string }
  | { kind: 'file'; fileId: string }
  | { kind: 'sessionMedia'; fileId: string };

export type AppSkillAttachment = Extract<AppMessageContent, { type: 'text' | 'image' | 'video' | 'file' }>;

export interface AppSkillActivationOptions {
  metadata?: Record<string, unknown>;
  skillPath?: string;
  promptId?: string;
  agentId?: string;
}

export interface AppMessage {
  id: string;
  sessionId: string;
  role: AppMessageRole;
  content: AppMessageContent[];
  createdAt: string;
  promptId?: string;
  daemonTurnId?: number;
  daemonTurnState?: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
  userMessageId?: string;
  parentMessageId?: string;
  durationMs?: number;
  endedAt?: string;
  metadata?: Record<string, unknown>;
}

export type ThinkingLevel = 'off' | 'on' | (string & {});

export type PromptDelivery = 'queue' | 'steer';
export type PromptAcceptance = 'turn' | 'steer' | 'queue';

export interface PromptSubmission {
  promptId: string;
  delivery?: PromptDelivery;
  content: AppMessageContent[];
  metadata?: Record<string, unknown>;
  agentId?: string;
  model?: string;
  thinking?: ThinkingLevel;
  permissionMode?: 'manual' | 'auto' | 'yolo';
  planMode?: boolean;
  swarmMode?: boolean;
  goalObjective?: string;
  goalControl?: 'pause' | 'resume' | 'cancel' | 'edit';
  skills?: AppSkillRef[];
}

export interface PromptSubmitResult {
  promptId: string;
  userMessageId: string;
  origin?: unknown;
  status?: 'queued';
  submitted?: boolean;
  aborted?: true;
  acceptedAs?: PromptAcceptance;
}

export interface AppQueuedInput {
  promptId: string;
  content: AppMessageContent[];
  skills?: AppSkillRef[];
  clientMetadata?: Record<string, unknown>;
  createdAt: string;
  steer?: 'checking' | 'refused';
}

export type ApprovalDecision = 'approved' | 'rejected' | 'cancelled';

export type InteractionOutcome = ApprovalDecision | 'answered' | 'dismissed';

export interface InteractionRespondResult {
  outcome: InteractionOutcome;
  endedAt: string;
}

export interface ApprovalResponse {
  decision: ApprovalDecision;
  scope?: 'session';
  feedback?: string;
  selectedLabel?: string;
}

export interface ApprovalReviewDetail {
  outcome: 'escalated' | 'failed';
  risk?: 'low' | 'medium' | 'high';
  reason: string;
}

export interface AppApprovalRequest {
  approvalId: string;
  sessionId: string;
  agentId?: string;
  threadId?: string;
  turnId?: number;
  toolCallId: string;
  toolName: string;
  action: string;
  display: unknown;
  approvalDetail?: ApprovalReviewDetail;
}

export interface QuestionOption {
  id: string;
  label: string;
  description?: string;
  recommended?: boolean;
}

export interface QuestionItem {
  id: string;
  question: string;
  header?: string;
  body?: string;
  options: QuestionOption[];
  multiSelect?: boolean;
  allowOther?: boolean;
  otherLabel?: string;
  otherDescription?: string;
  folderTrust?: { path: string; shown: string; thread: string };
}

export interface AppQuestionRequest {
  questionId: string;
  sessionId: string;
  agentId?: string;
  threadId?: string;
  turnId?: number;
  toolCallId?: string;
  questions: QuestionItem[];
}

export interface AppSessionInteractions {
  approvals: AppApprovalRequest[];
  questions: AppQuestionRequest[];
}

export type QuestionAnswer =
  | { kind: 'single'; optionId: string }
  | { kind: 'multi'; optionIds: string[] }
  | { kind: 'other'; text: string }
  | { kind: 'multiWithOther'; optionIds: string[]; otherText: string }
  | { kind: 'skipped' };

export interface QuestionResponse {
  answers: Record<string, QuestionAnswer>;
  method?: 'enter' | 'space' | 'number_key' | 'click';
  note?: string;
}

export type AppTaskStatus = 'running' | 'completed' | 'failed' | 'cancelled';
export type AppSubagentPhase = 'queued' | 'working' | 'suspended' | 'completed' | 'failed' | 'cancelled';

export interface AppTask {
  id: string;
  agentId?: string;
  sessionId: string;
  kind: 'subagent' | 'bash' | 'tool';
  description: string;
  status: AppTaskStatus;
  command?: string;
  createdAt: string;
  startedAt?: string;
  completedAt?: string;
  outputLines?: string[];
  text?: string;
  subagentPhase?: AppSubagentPhase;
  subagentType?: string;
  model?: string;
  thinkingEffort?: string;
  parentToolCallId?: string;
  suspendedReason?: string;
  swarmIndex?: number;
  runInBackground?: boolean;
}

export interface SessionTask {
  readonly taskId: string;
  readonly kind: 'shell' | 'subagent' | 'other';
  readonly state: 'running' | 'completed' | 'failed' | 'timed_out' | 'killed' | 'lost';
  readonly phase?: 'working' | 'suspended';
  readonly detached: boolean;
  readonly description?: string;
  readonly agentId?: string;
  readonly parentToolCallId?: string;
  readonly swarmIndex?: number;
  readonly command?: string;
  readonly startedAt?: string;
  readonly endedAt?: string;
  readonly resultSummary?: string;
  readonly stateReason?: string;
  readonly model?: string;
  readonly thinkingEffort?: string;
}

export type AppSessionRatingSurvey = 'session' | 'long_context';

export type AppSessionRatingResponse = 'bad' | 'fine' | 'good';

export interface AppSessionRatingOffer {
  appearanceId: string;
  survey: AppSessionRatingSurvey;
}

export type AppSessionRatingView =
  | { phase: 'closed' }
  | (AppSessionRatingOffer & { phase: 'open' })
  | (AppSessionRatingOffer & { phase: 'pending' | 'thanks'; response: AppSessionRatingResponse });

export type AppSessionRatingReport =
  | { op: 'shown' | 'abandon'; appearanceId: string }
  | { op: 'respond'; appearanceId: string; response: AppSessionRatingResponse | 'dismissed' };

export interface PendingCompaction {
  promptId: string;
  instruction?: string;
}

export interface AppAgentState {
  status: 'idle' | 'running' | 'ended';
  compacting: boolean;
  compactingStartedAt?: number;
  pendingCompaction?: PendingCompaction;
  model?: string;
  thinking?: string;
  permissionMode?: 'manual' | 'yolo' | 'auto';
  planMode: boolean;
  swarmMode: boolean;
  towerMode: boolean;
  pluginDevMode?: boolean;
  profileRevision?: number;
}

export interface AppSessionProfileUpdate {
  session: AppSession;
  agent?: AppAgentState;
}

export interface UpdateSessionInput {
  title?: string;
  cwd?: string;
  model?: string;
  permissionMode?: string;
  planMode?: boolean;
  swarmMode?: boolean;
  towerMode?: boolean;
  towerBase?: string;
  pluginDevMode?: boolean;
  goalObjective?: string;
  goalControl?: 'pause' | 'resume' | 'cancel' | 'edit';
  thinking?: string;
}

export interface AppAgentUsage {
  contextTokens: number;
  contextLimit?: number;
}

export interface AppTodoItem {
  title: string;
  status: 'pending' | 'in_progress' | 'done';
}

export type AppGoalStatus = 'active' | 'paused' | 'blocked' | 'complete';

export const GOAL_OBJECTIVE_MAX_LENGTH = 4000;

export interface AppGoal {
  goalId: string;
  objective: string;
  completionCriterion?: string;
  status: AppGoalStatus;
  turnsUsed: number;
  tokensUsed: number;
  wallClockMs: number;
  terminalReason?: string;
  budget: {
    tokenBudget: number | null;
    remainingTokens: number | null;
    turnBudget: number | null;
    remainingTurns: number | null;
    wallClockBudgetMs: number | null;
    remainingWallClockMs: number | null;
    overBudget: boolean;
  };
}

export type SessionPlanReviewState = 'pending' | 'approved' | 'rejected' | 'cancelled';

export interface SessionPlanReview {
  state: SessionPlanReviewState;
  selectedOption?: string;
  feedback?: string;
}

export interface SessionPlan {
  toolCallId: string;
  plan: string;
  path?: string;
  review: SessionPlanReview;
}

export interface TurnFileHistoryChange {
  path: string;
  status: 'added' | 'modified' | 'deleted';
  additions: number;
  deletions: number;
  binary?: boolean;
  oversize?: boolean;
}

export interface TurnFileHistoryContent {
  version: number;
  content?: string;
  binary?: boolean;
}

export type FsKind = 'file' | 'directory' | 'symlink';

export interface SuggestFilesResult {
  items: Array<{
    path: string;
    name: string;
    kind: FsKind;
    score: number;
    matchPositions: number[];
  }>;
  truncated: boolean;
}

export interface SuggestFilesOptions {
  signal?: AbortSignal;
  onPreview?: (result: SuggestFilesResult) => void;
}

export interface FsEntry {
  path: string;
  name: string;
  kind: FsKind;
  size?: number;
  modifiedAt: string;
  etag?: string;
  mime?: string;
  languageId?: string;
  isBinary?: boolean;
  isDirectory?: boolean;
  isSymlinkTo?: string;
  gitStatus?: string;
  childCount?: number;
}

export type AppEvent =
  | { type: 'sessionCreated'; session: AppSession }
  | { type: 'workspaceCreated'; workspace: AppWorkspace }
  | { type: 'workspaceUpdated'; workspace: AppWorkspace }
  | { type: 'workspaceDeleted'; workspaceId: string; root: string }
  | { type: 'sessionDeleted'; sessionId: string }
  | { type: 'sessionArchived'; sessionId: string; workspaceId?: string }
  | { type: 'sessionRestored'; sessionId: string }
  | {
      type: 'sessionWorkChanged';
      sessionId: string;
      busy: boolean;
      mainTurnActive?: boolean;
      pendingInteraction?: 'none' | 'approval' | 'question';
      lastTurnReason?: 'completed' | 'cancelled' | 'failed';
      session?: AppSession;
    }
  | { type: 'sessionMetaUpdated'; sessionId: string; title?: string; lastPrompt?: string }
  | {
      type: 'sessionAccessChanged';
      sessionId: string;
      writable: boolean;
      reason?: 'takeover' | 'released' | 'acquired';
      holder?: AppSessionLockHolder;
    }
  | { type: 'approvalRequested'; sessionId: string; approval: AppApprovalRequest }
  | { type: 'questionRequested'; sessionId: string; question: AppQuestionRequest }
  | { type: 'interactionEnded'; sessionId: string; interactionId: string; kind: 'approval' | 'question'; outcome: InteractionOutcome; feedback?: string; selectedLabel?: string }
  | { type: 'interactionsReset'; sessionId: string }
  | { type: 'configChanged'; changedFields: string[]; config: AppConfig; warnings?: readonly { domain?: string; message: string }[] }
  | { type: 'pluginsChanged' }
  | { type: 'capabilityChanged'; capabilityId: string; install: AppCapabilityInstallProgress }
  | { type: 'hostsChanged'; hosts: AppHost[] }
  | { type: 'uiPreferencesChanged'; revision: number; changed: Record<string, unknown> }
  | { type: 'projectUpdated'; projectId: string; areas: AppProjectChangeArea[]; updatedAt?: string }
  | { type: 'sessionThreadsUpdated'; sessionId: string; threadId?: string; threads?: AppProjectThread[] }
  | {
      type: 'modelCatalogChanged';
      changed: { providerId: string; providerName: string; added: number; removed: number }[];
      unchanged: string[];
      failed: { provider: string; reason: string }[];
    }
  | { type: 'unknown'; raw: unknown };

export interface AgentTurnsQuery {
  beforeOrdinal?: number;
  pageSize?: number;
  debugContext?: boolean;
}

export interface KimiEventHandlers {
  onEvent(event: AppEvent, meta: KimiEventMeta): void;
  onError(code: number, msg: string, fatal: boolean): void;
  onConnectionChange(connected: boolean, hostId?: string): void;
  onConversation?(sessionId: string, agentId: string, frame: ConversationFrame): void;
  onConversationFailed?(sessionId: string, code: number, msg: string): void;
  onTaskList?(sessionId: string, agentId: string, tasks: readonly SessionTask[]): void;
  onTask?(sessionId: string, agentId: string, task: SessionTask): void;
  onAgentState?(sessionId: string, agentId: string, state: AppAgentState): void;
  onAgentUsage?(sessionId: string, agentId: string, usage: AppAgentUsage): void;
  onAgentGoal?(sessionId: string, agentId: string, goal: AppGoal | null): void;
  onAgentTodos?(sessionId: string, agentId: string, todos: readonly AppTodoItem[]): void;
  onAgentQueue?(
    sessionId: string,
    agentId: string,
    inputs: readonly AppQueuedInput[],
    canceledPromptIds?: readonly string[],
  ): void;
  onTaskOutput?(sessionId: string, agentId: string, taskId: string, offset: number, text: string): void;
  onTaskOutputFailed?(sessionId: string, agentId: string, taskId: string): void;
}

export interface KimiEventMeta {
  sessionId: string;
  hostId?: string;
}

export interface TaskCommandResult {
  code: number;
  msg?: string;
}

export type PluginWsHookEventType =
  | 'PreToolUse'
  | 'PostToolUse'
  | 'PostToolUseFailure'
  | 'PermissionRequest'
  | 'PermissionResult'
  | 'UserPromptSubmit'
  | 'UserPromptQueued'
  | 'TurnStarted'
  | 'Stop'
  | 'StopFailure'
  | 'Interrupt'
  | 'SessionStart'
  | 'SessionEnd'
  | 'SessionHeartbeat'
  | 'SubagentStart'
  | 'SubagentStop'
  | 'TaskStarted'
  | 'PreCompact'
  | 'PostCompact'
  | 'Notification'
  | 'PostToolBatch'
  | 'CwdChanged';

export interface PluginWsToolRegisterInput {
  pluginId: string;
  sessionId?: string;
  name: string;
  overwrite?: boolean;
  disclosure?: 'inline' | 'deferred';
  description: string;
  parameters: Record<string, unknown>;
  hasPresent?: boolean;
  hasTitle?: boolean;
  title?: string;
  titleTemplate?: string;
}

export interface PluginWsToolUnregisterInput {
  pluginId: string;
  sessionId?: string;
  name: string;
}

export interface PluginWsToolCallFrame {
  callId: string;
  pluginId: string;
  toolName: string;
  args: Record<string, unknown>;
  sessionId: string;
  agentId: string;
}

export interface PluginWsToolResultInput {
  callId: string;
  output?: string | Array<Record<string, unknown>>;
  result?: unknown;
  isError?: boolean;
  error?: string;
}

export interface PluginWsHookRegisterInput {
  hookId: string;
  pluginId: string;
  sessionId?: string;
  event: PluginWsHookEventType;
  matcher?: string;
}

export interface PluginWsHookUnregisterInput {
  hookId: string;
}

export interface PluginWsHookInvokeFrame {
  callId: string;
  hookId: string;
  pluginId: string;
  event: PluginWsHookEventType;
  sessionId?: string;
  payload: Record<string, unknown>;
}

export interface PluginWsHookResultInput {
  callId: string;
  result?: Record<string, unknown> | null;
  error?: string;
}

export interface PluginWsBridgeHandlers {
  onToolCall(frame: PluginWsToolCallFrame): void;
  onHookInvoke(frame: PluginWsHookInvokeFrame): void;
  onReconnected?(): void;
  onPluginsChanged?(): void;
}

export interface KimiEventConnection {
  subscribeConversation(sessionId: string, agentId: string): void;
  unsubscribeConversation(sessionId: string, agentIds?: string[]): void;
  setDebugContext(enabled: boolean): void;
  watchTaskOutput(sessionId: string, agentId: string, taskId: string): void;
  unwatchTaskOutput(sessionId: string, agentId: string, taskId: string): void;
  stopTask(sessionId: string, agentId: string, taskId: string): Promise<TaskCommandResult>;
  backgroundTask(sessionId: string, agentId: string, taskId: string): Promise<TaskCommandResult>;
  registerPluginTool?(input: PluginWsToolRegisterInput): Promise<TaskCommandResult>;
  unregisterPluginTool?(input: PluginWsToolUnregisterInput): Promise<TaskCommandResult>;
  sendPluginToolResult?(input: PluginWsToolResultInput): void;
  registerPluginHook?(input: PluginWsHookRegisterInput): Promise<TaskCommandResult>;
  unregisterPluginHook?(input: PluginWsHookUnregisterInput): Promise<TaskCommandResult>;
  sendPluginHookResult?(input: PluginWsHookResultInput): void;
  setPluginBridgeHandlers?(handlers: PluginWsBridgeHandlers | null): void;
  health(): { connected: boolean; open: boolean; stale: boolean };
  reconnect(): void;
  close(): void;
}

export interface AppModel {
  id: string;
  provider: string;
  model: string;
  displayName?: string;
  maxContextSize: number;
  capabilities?: string[];
  supportEfforts?: readonly string[];
  defaultEffort?: string;
  fold?: boolean;
  upgrade?: AppModelUpgrade;
}

export interface AppModelUpgrade {
  model: string;
  retirementAt?: string;
}

export interface AppProvider {
  id: string;
  displayName?: string;
  type: string;
  baseUrl?: string;
  defaultModel?: string;
  hasApiKey: boolean;
  status: 'connected' | 'error' | 'unconfigured';
  models?: string[];
  registry?: AppProviderRegistryRef;
}

export interface AppProviderRegistryRef {
  id: string;
  url: string;
  excluded: string[];
}

export interface AppProviderDetail extends AppProvider {
  apiKey?: string;
}

export interface ProviderRefreshResult {
  changed: Array<{
    providerId: string;
    providerName: string;
    added: number;
    removed: number;
  }>;
  unchanged: string[];
  failed: Array<{ provider: string; reason: string }>;
}

export type ProviderModelProtocol = 'anthropic' | 'openai' | 'openai_responses';

export interface AddProviderModelInput {
  model: string;
  maxContextSize: number;
  displayName?: string;
  capabilities?: string[];
  protocol?: ProviderModelProtocol;
  maxOutputSize?: number;
  supportEfforts?: string[];
  offEffort?: string;
  adaptiveThinking?: boolean;
}

export interface AddProviderInput {
  id?: string;
  displayName?: string;
  type: string;
  apiKey?: string;
  baseUrl?: string;
  defaultModel?: string;
  models?: AddProviderModelInput[];
}

export interface DeleteProviderResult {
  deleted: string;
}

export interface UpdateProviderInput {
  displayName?: string;
  type: string;
  apiKey?: string;
  baseUrl?: string;
  defaultModel?: string;
  models: AddProviderModelInput[];
}

export interface UpdateProviderResult {
  provider: AppProvider;
}

export interface AppCatalogModel {
  id: string;
  name?: string;
  maxContextSize: number;
  capabilities?: string[];
  reasoning: boolean;
  maxOutputSize?: number;
  supportEfforts?: string[];
  offEffort?: string;
}

export interface AppCatalogProvider {
  id: string;
  name: string;
  wireType: string | null;
  baseUrl: string | null;
  guessed: boolean;
  needsBaseUrl: boolean;
  rejected: boolean;
  rejectReason: string | null;
  envKey: string | null;
  models: AppCatalogModel[];
}

export interface ImportCatalogProviderInput {
  catalogId: string;
  apiKey?: string;
  baseUrl?: string;
  id?: string;
  displayName?: string;
}

export interface ImportCatalogProviderResult {
  provider: AppProvider;
  modelsImported: number;
}

export interface ImportCustomRegistryInput {
  url: string;
  apiKey?: string;
}

export interface ImportCustomRegistryResult {
  providers: AppProvider[];
  modelsImported: number;
}

export interface AppConfigProvider {
  type: string;
  baseUrl?: string;
  defaultModel?: string;
  hasApiKey: boolean;
}

export interface AppHostDefinition {
  host: string;
  identityFile?: string;
  remoteBin?: string;
  name?: string;
  enabled?: boolean;
}

export type AppHostConnectFailure =
  | 'host_not_found'
  | 'connection_refused'
  | 'host_unreachable'
  | 'connect_timeout'
  | 'authentication_failed'
  | 'host_key_changed'
  | 'executor_not_found'
  | 'executor_outdated'
  | 'remote_busy'
  | 'remote_start_failed'
  | 'unknown';

export interface AppHost extends AppHostDefinition {
  id: string;
  status: 'pending' | 'connecting' | 'ready' | 'disconnected';
  remoteVersion?: string;
  connectError?: string;
  connectFailure?: AppHostConnectFailure;
}

export interface AppHostTestResult {
  connected: boolean;
  remoteVersion?: string;
  connectError?: string;
  connectFailure?: AppHostConnectFailure;
}

export interface AppSshConfigHost {
  alias: string;
  hostName?: string;
  user?: string;
  port?: number;
}

export interface AppSshConfigHosts {
  configPath: string;
  exists: boolean;
  hosts: AppSshConfigHost[];
}

export interface AppProviderCopyResult {
  providers: string[];
}

export interface SecondaryModelEntryObject {
  description?: string;
  effort?: string;
}

export type SecondaryModelEntry = string | SecondaryModelEntryObject;

export interface SecondaryModelConfigPatch {
  models?: Record<string, SecondaryModelEntry | null> | null;
  followMain?: boolean | null;
  providers?: string[] | null;
  rule?: string | null;
}

export type ExperimentalProfile = 'cli' | 'desktop';

export interface AppExperimentalConfig {
  cli?: Record<string, boolean>;
  desktop?: Record<string, boolean>;
}

export interface AppConfig {
  providers: Record<string, AppConfigProvider>;
  defaultProvider?: string;
  defaultModel?: string;
  secondaryModel?: {
    models?: Record<string, SecondaryModelEntry>;
    force?: boolean;
    followMain?: boolean;
    providers?: string[];
    rule?: string;
  } | null;
  autoReview?: {
    model?: string;
    effort?: string;
    timeoutMs?: number;
  };
  promptPrediction?: {
    enabled?: boolean;
  };
  models?: Record<string, unknown>;
  thinking?: { enabled?: boolean; effort?: string };
  planMode?: boolean;
  yolo?: boolean;
  defaultPermissionMode?: string;
  defaultPlanMode?: boolean;
  autoSessionTitle?: boolean;
  permission?: unknown;
  hooks?: unknown[];
  services?: unknown;
  mergeAllAvailableSkills?: boolean;
  extraSkillDirs?: string[];
  loopControl?: unknown;
  background?: unknown;
  experimental?: AppExperimentalConfig;
  telemetry?: boolean;
  disableFeedbackSurvey?: boolean;
  updateChannel?: 'latest' | 'canary' | 'stable';
  raw?: Record<string, unknown>;
  warnings?: readonly { domain?: string; message: string }[];
}

export type AppConfigPatch = Omit<Partial<AppConfig>, 'secondaryModel'> & {
  secondaryModel?: SecondaryModelConfigPatch | null;
};

export interface EditableTextFile {
  path: string;
  content: string;
  revision: string | null;
}

export interface AppSkill {
  name: string;
  description: string;
  path: string;
  source: string;
  workspaceDir?: string;
}

export type AppSkillEntrySource = 'custom' | 'plugin' | 'builtin';

export type AppSkillEntryScope = 'global' | 'project';

export interface AppSkillOverride {
  source: AppSkillEntrySource;
  scope?: AppSkillEntryScope;
  projectId?: string;
  plugin?: { id: string; name: string };
}

export interface AppSkillEntry {
  name: string;
  description: string;
  source: AppSkillEntrySource;
  scope: AppSkillEntryScope;
  path?: string;
  projectId?: string;
  projectDir?: string;
  plugin?: { id: string; name: string };
  enabled: boolean;
  toggleable: boolean;
  type?: string;
  overriddenBy?: AppSkillOverride;
}

export interface AppSkillEntriesQuery {
  sources?: readonly AppSkillEntrySource[];
  scopes?: readonly AppSkillEntryScope[];
  projectId?: string;
}

export type AppSkillFileTarget =
  | { path: string; builtin?: never }
  | { builtin: string; path?: never };

export interface AppSkillFileEntry {
  path: string;
  kind: 'file' | 'directory';
}

export interface AppSkillFileContent {
  path: string;
  content: string;
  encoding: 'utf-8' | 'base64';
  isBinary: boolean;
  size: number;
}

export type AppCapabilityId = 'kimi-cu' | 'kimi-webbridge';

export type AppCapabilityReadiness = 'not_installed' | 'partial' | 'ready' | 'unsupported';

export interface AppCapabilityStep {
  id: string;
  state: 'ok' | 'missing' | 'failed';
  detail?: string;
  optional?: boolean;
}

export interface AppCapabilityInstallProgress {
  running: boolean;
  step?: string;
  percent?: number;
  error?: string;
  note?: string;
  confirmationRequired?: 'stop-processes';
}

export interface AppCapabilityInstallOptions {
  stopRunningProcesses?: boolean;
}

export type AppCapabilityUnsupportedReason =
  | { code: 'macos' }
  | { code: 'macos-version'; minVersion: string }
  | { code: 'windows-x64' }
  | { code: 'platform' };

export interface AppCapabilityStatus {
  id: string;
  pluginId?: string;
  displayName: string;
  description: string;
  supported: boolean;
  unsupportedReason?: AppCapabilityUnsupportedReason;
  state: AppCapabilityReadiness;
  version?: string;
  steps: AppCapabilityStep[];
  install: AppCapabilityInstallProgress;
}

export type AppPluginSource = 'local-path' | 'zip-url' | 'github' | 'git';

export type AppPluginOrigin = 'marketplace' | 'custom' | 'unknown';

export type AppPluginTrustLevel = 'sandbox' | 'local-process';

export type AppPluginSandboxPermission =
  | 'clipboardRead'
  | 'clipboardWrite'
  | 'downloads'
  | 'media'
  | 'openExternal';

export type AppPluginPermissionScope =
  | 'session:read'
  | 'session:write'
  | 'session:interactions'
  | 'workspace:read'
  | 'workspace:files'
  | 'workspace:git'
  | 'workspace:sessions'
  | 'workspace:all'
  | 'tools:register'
  | 'hooks:register'
  | 'commands:register'
  | 'mentions:register'
  | 'providers:register'
  | 'plugins:manage';

export type AppPluginProviderEffort = 'off' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type AppPluginProviderCapability = 'thinking' | 'always_thinking' | 'image_in' | 'video_in';
export type AppPluginProviderHttpProtocol = 'openai' | 'openai_responses' | 'anthropic' | 'google-genai';

export interface AppPluginProviderAcpTransport {
  kind: 'acp';
  command: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  scrubEnv?: string[];
}

export interface AppPluginProviderBackendTransport {
  kind: 'backend';
  method: string;
  params?: Record<string, unknown>;
}

export interface AppPluginProviderHttpTransport {
  kind: 'http';
  protocol: AppPluginProviderHttpProtocol;
  baseUrl: string;
  apiKey?: string;
  headers?: Record<string, string>;
}

export interface AppPluginProviderModelSpec {
  id: string;
  name?: string;
  wireModel?: string;
  maxContextSize?: number;
  capabilities?: AppPluginProviderCapability[];
  supportEfforts?: AppPluginProviderEffort[];
  defaultEffort?: AppPluginProviderEffort;
  effortWireModels?: Partial<Record<AppPluginProviderEffort, string>>;
}

export interface AppRegisterPluginProviderInput {
  id: string;
  name: string;
  transport:
    | AppPluginProviderAcpTransport
    | AppPluginProviderBackendTransport
    | AppPluginProviderHttpTransport;
  models: AppPluginProviderModelSpec[];
}

export interface AppRegisterPluginProviderResult {
  providerId: string;
  modelIds: string[];
}

export type AppPluginUiKimiPermission = AppPluginPermissionScope;

export interface AppPluginUiPermissions {
  network?: string[];
  sandbox?: AppPluginSandboxPermission[];
  scopes?: AppPluginPermissionScope[];
}

export type AppPluginUiSettingType = 'string' | 'number' | 'boolean' | 'select' | 'secret';

export interface AppPluginUiSettingOption {
  label: string;
  value: string;
}

export interface AppPluginUiSetting {
  key: string;
  title: string;
  description?: string;
  type: AppPluginUiSettingType;
  default?: string | number | boolean;
  options?: AppPluginUiSettingOption[];
}

export interface AppPluginContributedPage {
  id: string;
  title: string;
  icon?: string;
  url?: string;
}

export interface AppPluginContributedPanel {
  id: string;
  title: string;
  icon?: string;
  url?: string;
  expandable?: boolean;
  keepAlive?: boolean;
}

export interface AppPluginContributedSessionCard {
  id: string;
  title: string;
  url?: string;
  order?: number;
  collapsed?: boolean;
}

export interface AppPluginContributedMarketplace {
  id: string;
  title: string;
  url: string;
  page?: string;
}

export interface AppExportedPluginPackage {
  pluginId: string;
  version: string;
  fileName: string;
  zipBase64: string;
  sizeBytes: number;
}

export interface AppPluginStaticAgentInfo {
  name: string;
  description: string;
}

export interface AppPluginUiManifest {
  apiVersion?: number;
  main?: string;
  entryPath?: string;
  displayName?: string;
  icon?: string;
  activationEvents?: string[];
  pages?: AppPluginContributedPage[];
  panels?: AppPluginContributedPanel[];
  sessionCards?: AppPluginContributedSessionCard[];
  marketplaces?: AppPluginContributedMarketplace[];
  permissions?: AppPluginUiPermissions;
  settings?: AppPluginUiSetting[];
  trustLevel?: AppPluginTrustLevel;
}

export interface AppPluginUiGovernance {
  pluginId: string;
  trustLevel: AppPluginTrustLevel;
  localProcessTrusted: boolean;
  declaredPermissions: AppPluginUiPermissions;
  grantedPermissions: AppPluginUiPermissions;
  pendingPermissions: AppPluginUiPermissions;
  hasPendingPermissions: boolean;
  disabledCapabilities: string[];
  effectivePermissions: AppPluginUiPermissions;
  scopeMode: 'all' | 'workspace';
  enabledWorkspaceIds: string[];
  settingsSchema: AppPluginUiSetting[];
  settings: Record<string, unknown>;
  secretSetKeys: string[];
  dataDirBytes: number;
}

export interface AppPluginListState {
  plugins: AppPluginSummary[];
  uiPluginsEnabled: boolean;
  hostVersion?: string;
}

export type AppPluginInstallInput =
  | string
  | {
      source: string;
      grantPermissions?: boolean;
      trustLocalProcess?: boolean;
    }
  | {
      marketplaceId: string;
      expectedVersion?: string;
      expectedSha256?: string;
      grantPermissions?: boolean;
      trustLocalProcess?: boolean;
    };

export interface AppPluginGovernancePatch {
  approvePermissions?: boolean;
  grantedPermissions?: AppPluginUiPermissions;
  localProcessTrusted?: boolean;
  disabledCapabilities?: string[];
  scopeMode?: 'all' | 'workspace';
  enabledWorkspaceIds?: string[];
}

export type AppPluginDiagnosticLogKind =
  | 'runtime-error'
  | 'permission-denied'
  | 'permission-unapproved'
  | 'permission-undeclared'
  | 'network-blocked'
  | 'crash'
  | 'timeout';

export interface AppPluginDiagnosticReportInput {
  kind: AppPluginDiagnosticLogKind;
  message: string;
  timestamp?: string;
}

export interface AppPluginMcpToolCallResult {
  content: Array<Record<string, unknown>>;
  isError: boolean;
  structuredContent?: unknown;
}

export type AppPluginNetFetchRedirect = 'follow' | 'manual' | 'error';

export interface AppPluginNetFetchInput {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  bodyBase64?: string;
  timeoutMs?: number;
  redirect?: AppPluginNetFetchRedirect;
  signal?: AbortSignal;
}

export interface AppPluginNetFetchResult {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  bodyText: string;
  bodyBase64?: string;
  redirected?: boolean;
}

export interface AppPluginFsEntry {
  name: string;
  path: string;
  isDirectory: boolean;
  size: number;
  updatedAt: string;
}

export interface AppPluginWorkspaceGitEntry {
  path: string;
  status: string;
  staged: boolean;
  indexStatus?: string;
  worktreeStatus?: string;
  renamedFrom?: string;
}

export interface AppPluginWorkspaceGitStatus {
  cwd: string;
  branch: string;
  headSha: string | null;
  ahead: number;
  behind: number;
  detached: boolean;
  clean: boolean;
  upstream?: string;
  entries: AppPluginWorkspaceGitEntry[];
}

export interface AppPluginWorkspaceGitStatusInput {
  workspaceId?: string;
  sessionId?: string;
  cwd?: string;
}

export interface AppPluginWorkspaceListFilesInput {
  workspaceId?: string;
  sessionId?: string;
  subPath?: string;
  glob?: string;
  maxEntries?: number;
  includeHidden?: boolean;
}

export interface AppPluginWorkspaceListFilesResult {
  files: string[];
  truncated: boolean;
}

export interface AppPluginWorkspaceReadTextInput {
  workspaceId?: string;
  sessionId?: string;
  path: string;
  maxBytes?: number;
}

export interface AppPluginWorkspaceReadTextResult {
  path: string;
  content: string;
  sizeBytes: number;
}

export interface AppPluginDiagnostic {
  severity: 'error' | 'warn' | 'info';
  message: string;
}

export interface AppPluginSummary {
  id: string;
  displayName: string;
  description?: string;
  shortDescription?: string;
  longDescription?: string;
  version?: string;
  enabled: boolean;
  state: 'ok' | 'error';
  skillCount: number;
  mcpServerCount: number;
  enabledMcpServerCount: number;
  hookCount: number;
  commandCount: number;
  hasBackend?: boolean;
  hasErrors: boolean;
  diagnostics?: readonly AppPluginDiagnostic[];
  managed?: boolean;
  source: AppPluginSource;
  originalSource?: string;
  origin: AppPluginOrigin;
  installedAt: string;
  updatedAt?: string;
  locallyModified?: boolean;
  catalogId?: string;
  staticAgents?: AppPluginStaticAgentInfo[];
  icon?: string;
  trustLevel?: AppPluginTrustLevel;
  engineCompatible?: boolean;
  engineRequired?: string;
  hostVersion?: string;
  assetToken?: string;
  ui?: AppPluginUiManifest;
  uiGovernance?: AppPluginUiGovernance;
  interfaceLocales?: Record<string, Record<string, unknown>>;
}

export interface AppPluginSkillInfo {
  name: string;
  displayName?: string;
  description?: string;
}

export interface AppPluginHookInfo {
  event: string;
  matcher?: string;
  command: string;
  timeout?: number;
}

export interface AppPluginMcpServerInfo {
  name: string;
  displayName?: string;
  description?: string;
  iconUrl?: string;
  runtimeName: string;
  enabled: boolean;
  transport: 'stdio' | 'http' | 'sse';
  command?: string;
  args?: string[];
  cwd?: string;
  url?: string;
  envKeys?: string[];
  headerKeys?: string[];
}

export interface AppPluginBackendInfo {
  entry: string;
  enabled: boolean;
  envKeys?: string[];
}

export interface AppPluginPreviewTarget {
  id: string;
  displayName: string;
  version?: string;
  description?: string;
  icon?: string;
  hookCount: number;
  hasBackend?: boolean;
}

export type AppPluginPreviewInput =
  | {
      marketplaceId: string;
      expectedVersion?: string;
      expectedSha256?: string;
      locale?: string;
    }
  | {
      source: string;
      locale?: string;
    };

export interface AppPluginCapabilities {
  target?: AppPluginPreviewTarget;
  skills: AppPluginSkillInfo[];
  mcpServers: AppPluginMcpServerInfo[];
  hooks?: AppPluginHookInfo[];
  backend?: AppPluginBackendInfo;
  staticAgents?: AppPluginStaticAgentInfo[];
  trustLevel?: AppPluginTrustLevel;
  ui?: AppPluginUiManifest;
  uiGovernance?: AppPluginUiGovernance;
}

export type AppMcpAuthState =
  | 'not-applicable'
  | 'bearer-token'
  | 'oauth-required'
  | 'oauth-authorized'
  | 'oauth-expired'
  | 'unavailable';

export interface AppMcpAuthStatus {
  name: string;
  authStatus: AppMcpAuthState;
}

export type AppMcpServerLocator =
  | { source: 'global'; name: string }
  | { source: 'plugin'; pluginId: string; serverName: string };

export type AppMcpEntrySource = 'custom' | 'plugin' | 'managed';

export type AppMcpEntryScope = 'global' | 'project';

export type AppMcpEntryTransport = 'stdio' | 'http' | 'sse';

export type AppMcpEntryConfig = Readonly<Record<string, unknown>>;

export interface AppMcpOverride {
  source: 'managed';
}

export interface AppMcpEntry {
  name: string;
  source: AppMcpEntrySource;
  scope: AppMcpEntryScope;
  configPath?: string;
  projectId?: string;
  projectDir?: string;
  plugin?: { id: string; name: string };
  description?: string;
  transport: AppMcpEntryTransport;
  summary: string;
  enabled: boolean;
  editable: boolean;
  managed: boolean;
  overriddenBy?: AppMcpOverride;
}

export interface AppMcpEntriesQuery {
  sources?: readonly AppMcpEntrySource[];
  scopes?: readonly AppMcpEntryScope[];
  projectId?: string;
}

export type AppMcpEditTarget =
  | { scope: 'global' }
  | { scope: 'project'; projectId: string };

export interface AppMcpEntryContent {
  name: string;
  scope: AppMcpEntryScope;
  configPath: string;
  entry: AppMcpEntryConfig;
}

export type AppMcpParseErrorCode =
  | 'invalid-json'
  | 'empty'
  | 'missing-name'
  | 'missing-field'
  | 'unknown-type'
  | 'unsupported-type'
  | 'invalid-value';

export interface AppMcpParsedServer {
  name: string;
  transport: AppMcpEntryTransport;
  entry: AppMcpEntryConfig;
}

export interface AppMcpParseError {
  server?: string;
  code: AppMcpParseErrorCode;
  field?: string;
  message: string;
}

export interface AppMcpParseResult {
  servers: AppMcpParsedServer[];
  errors: AppMcpParseError[];
}

export interface AppMcpTestResult {
  status: 'connected' | 'needs-auth' | 'failed';
  message: string;
  toolCount?: number;
}

export interface AppMcpServerConflict {
  name: string;
  source: AppMcpEntrySource;
  scope: AppMcpEntryScope;
  configPath?: string;
  projectId?: string;
}

export type AppMcpAuthBeginResult =
  | { status: 'authorization-required'; flowId: string; authorizationUrl: string }
  | { status: 'already-authorized' };

export type AppPluginTier = 'official' | 'curated' | 'third-party';

export interface AppPluginMarketplaceEntry {
  id: string;
  tier: AppPluginTier;
  displayName: string;
  description?: string;
  shortDescription?: string;
  longDescription?: string;
  cliDescription?: string;
  homepage?: string;
  keywords?: string[];
  version?: string;
  sha256sum?: string;
  source: string;
  capabilityId?: string;
  installed?: { version?: string; enabled: boolean };
  updateAvailable?: boolean;
  iconUrl?: string;
  defaultLocale?: string;
  locale?: Record<string, unknown>;
  platforms?: string[];
  distribution?: {
    category?: string;
    region?: string;
    defaultInstall?: boolean;
    weight?: number;
    userLevel?: unknown;
  };
  billing?: unknown;
}

export interface AppCustomPluginMarketplaceEntry {
  id: string;
  displayName: string;
  shortDescription?: string;
  longDescription?: string;
  version?: string;
  iconUrl?: string;
  homepage?: string;
  shareUrl?: string;
  sha256sum?: string;
  installSource: string;
}

export interface AppCustomPluginMarketplace {
  id: string;
  pluginId: string;
  title: string;
  url: string;
  entries: AppCustomPluginMarketplaceEntry[];
  error?: string;
}

export interface AppSessionWarning {
  code: string;
  message: string;
  severity: 'info' | 'warning' | 'error';
  details?: {
    project_paths: string[];
    session_paths: string[];
  };
}

export interface MediaBlobOptions {
  prefixBytes?: number;
  signal?: AbortSignal;
  cache?: RequestCache;
}

export interface ReadRequestOptions {
  background?: boolean;
  signal?: AbortSignal;
}

export type CreateFeedbackInput =
  | {
    kind: 'global';
    source: 'user_menu' | 'sidebar' | 'command' | 'menu';
    category: 'bug' | 'suggestion' | 'other';
    content: string;
    contact?: string;
    session_id?: string;
    client?: 'desktop' | 'web';
    upload_session?: boolean;
    upload_logs?: boolean;
  }
  | { kind: 'turn'; session_id: string; turn_id: string; reply_id: string; rating: 'up' | 'down'; client?: 'desktop' | 'web' };

export type UpdateFeedbackInput =
  | { kind: 'details'; reasons: string[]; content?: string; contact?: string; upload_session?: boolean }
  | { kind: 'cancel' };

export interface FeedbackAttachmentInput {
  kind: 'media' | 'diagnostics';
  file: Blob;
  fileName: string;
}

export interface RemoteControlStatus {
  enabled: boolean;
  state: 'off' | 'starting' | 'on' | 'stopping';
  url?: string;
  device_id?: string;
  device_name?: string;
  error?: string;
  conflict?: {
    pid: number;
    local_origin: string;
    device_id: string;
    url: string;
    started_at: number;
  };
}

export interface ServerExperimentalBeta {
  profile: ExperimentalProfile;
  enabled: boolean;
  source: 'env' | 'config' | 'default';
  env: string;
  configValue?: boolean;
}

export interface ServerExperimentalFeature {
  id: string;
  title: string;
  description: string;
  stage: 'experimental' | 'beta' | 'canary' | 'ga';
  effectTiming: 'immediate' | 'next-session' | 'restart';
  env: string;
  enabled: boolean;
  active: boolean;
  source: 'env' | 'master-env' | 'beta-config' | 'config' | 'default';
  configValue?: boolean;
}

export interface ServerMeta {
  protocolVersion: string;
  serverVersion: string;
  serverId: string;
  startedAt: string;
  homeDir: string;
  capabilities: Record<string, boolean>;
  openInApps: string[];
  dangerousBypassAuth: boolean;
  experimentalFlags: Record<string, boolean>;
  experimentalBeta?: ServerExperimentalBeta;
  experimentalFeatures?: ServerExperimentalFeature[];
  backend: 'v1' | 'v2';
  webTitle: string;
}

export type PromptPredictionCancelReason =
  | 'input'
  | 'escape'
  | 'new_turn'
  | 'session'
  | 'dialog'
  | 'queue'
  | 'submit'
  | 'visibility'
  | 'shutdown';

export interface KimiWebApi {
  dispose(): void;
  getHealth(): Promise<{ status: 'ok'; uptimeSec: number }>;
  getMeta(): Promise<ServerMeta>;
  getRemoteControlStatus(): Promise<RemoteControlStatus>;
  setRemoteControlEnabled(enabled: boolean): Promise<RemoteControlStatus>;
  listRemoteControlDevices(): Promise<RcDeviceList>;
  renameRemoteControlDevice(deviceId: string, alias: string): Promise<void>;
  deactivateRemoteControlDevice(deviceId: string): Promise<void>;
  deleteRemoteControlDevice(deviceId: string): Promise<void>;
  listSessions(input?: ListSessionsInput, options?: ReadRequestOptions): Promise<SessionsPage>;
  listSessionIds(input?: ListSessionIdsInput): Promise<SessionIdsPage>;
  listSessionGroups(input?: ListSessionGroupsInput, options?: ReadRequestOptions): Promise<SessionGroupsPage>;
  createSession(input: { waitForPromptOnRecovery?: boolean; title?: string; cwd?: string; model?: string; workspaceId?: string; projectId?: string; planMode?: boolean; hidden?: boolean; tools?: 'none' | 'default'; worktree?: AppWorktreeSetupRequest; agentProfileId?: string }): Promise<AppSession>;
  getSession(sessionId: string, options?: ReadRequestOptions): Promise<AppSession>;
  updateSession(sessionId: string, input: UpdateSessionInput): Promise<AppSessionProfileUpdate>;
  evaluateSessionRating(sessionId: string, turnId: string): Promise<AppSessionRatingOffer | null>;
  reportSessionRating(sessionId: string, report: AppSessionRatingReport): Promise<void>;
  createFeedback(input: CreateFeedbackInput): Promise<{ feedback_id: number }>;
  updateFeedback(feedbackId: number, input: UpdateFeedbackInput, sessionId?: string): Promise<{ feedback_id: number }>;
  uploadFeedbackAttachment(feedbackId: number, input: FeedbackAttachmentInput, signal?: AbortSignal): Promise<{ upload_id: number }>;
  uploadFeedbackSession(feedbackId: number, sessionId: string, signal?: AbortSignal, globalFeedback?: { hostId?: string }): Promise<{ upload_id: number }>;
  getTurnFileChanges(
    sessionId: string,
    turnNumber: number,
    options?: ReadRequestOptions & { agentId?: string },
  ): Promise<TurnFileHistoryChange[] | 'unrecorded'>;
  getTurnFileContent(
    sessionId: string,
    turnNumber: number,
    path: string,
    phase?: 'start' | 'end',
    agentId?: string,
  ): Promise<TurnFileHistoryContent | null>;
  getSessionWarnings(sessionId: string, options?: ReadRequestOptions): Promise<AppSessionWarning[]>;
  archiveSession(sessionId: string): Promise<{ archived: true }>;
  restoreSession(sessionId: string): Promise<AppSession>;
  reloadSession(sessionId: string): Promise<AppSession>;
  takeoverSessionLock(
    sessionId: string,
    options?: { mode?: 'graceful' | 'kill_background' | 'cancel' },
  ): Promise<AppTakeoverSessionResponse>;
  deleteSession(sessionId: string, input?: DeleteSessionInput): Promise<DeleteSessionResult>;
  sessionWorktreeAction(sessionId: string, action: SessionWorktreeAction, input?: SessionWorktreeRetryInput): Promise<AppSession>;
  archiveSessions(ids: string[]): Promise<BatchSessionResponse>;
  restoreSessions(ids: string[]): Promise<BatchSessionResponse>;
  listImportableSessions(options: ListImportableSessionsOptions): Promise<AppImportableSessionsPage>;
  importSessions(ids: string[], target: AppVisibilityClientKind): Promise<BatchSessionResponse>;
  getAgentTurns(
    sessionId: string,
    agentId: string,
    input?: AgentTurnsQuery,
    options?: ReadRequestOptions,
  ): Promise<ConversationTurnsPage>;
  exportSession(
    sessionId: string,
    webLog?: string,
    options?: { desktop?: boolean },
  ): Promise<{ blob: Blob; fileName: string }>;
  submitPrompt(sessionId: string, input: PromptSubmission): Promise<PromptSubmitResult>;
  steerPrompts(sessionId: string, promptIds: string[]): Promise<{ steered: boolean; promptIds: string[] }>;
  abortPrompt(sessionId: string, promptId: string): Promise<{ aborted: boolean }>;
  abortQueuedPrompt(sessionId: string, agentId: string, promptId: string): Promise<{ aborted: boolean }>;
  moveQueuedPrompt(sessionId: string, agentId: string, promptId: string, beforePromptId?: string): Promise<void>;
  cancelSession(sessionId: string, options?: { agentId?: string; includeBackground?: boolean }): Promise<{ cancelled: boolean }>;
  continueSession(sessionId: string): Promise<{ continued: true }>;
  compactSession(sessionId: string, instruction?: string, agentId?: string): Promise<{ acceptedAs: 'compact' | 'queue'; promptId: string }>;
  undoSession(sessionId: string, turnId: string, agentId?: string): Promise<readonly string[]>;
  generateSessionTitle(
    sessionId: string,
    input?: { force?: boolean; source?: 'user_prompts' | 'first_turn' | 'digest' },
  ): Promise<string | null>;
  forkSession(sessionId: string, input?: { title?: string; turnIndex?: number }): Promise<AppSession>;
  startBtw(sessionId: string): Promise<{ agentId: string }>;
  closeAgent(sessionId: string, agentId: string): Promise<{ closed: true }>;
  predictNextPrompt(sessionId: string, input: { predictionId: string; expectedTurnId?: number }): Promise<string | null>;
  cancelPromptPrediction(sessionId: string, predictionId: string, reason?: PromptPredictionCancelReason): Promise<boolean>;
  respondApproval(sessionId: string, approvalId: string, response: ApprovalResponse): Promise<InteractionRespondResult>;
  respondQuestion(sessionId: string, questionId: string, response: QuestionResponse): Promise<InteractionRespondResult>;
  dismissQuestion(sessionId: string, questionId: string): Promise<InteractionRespondResult>;
  listInteractions(sessionId: string): Promise<AppSessionInteractions>;
  listSkills(sessionId: string, options?: ReadRequestOptions): Promise<AppSkill[]>;
  listSkillsForWorkspace(workspaceId: string, options?: ReadRequestOptions): Promise<AppSkill[]>;
  listSkillEntries(query?: AppSkillEntriesQuery, options?: ReadRequestOptions): Promise<AppSkillEntry[]>;
  setSkillEntryEnabled(path: string, enabled: boolean): Promise<AppSkillEntry>;
  deleteSkillEntry(path: string): Promise<{ ok: true }>;
  listSkillFiles(target: AppSkillFileTarget): Promise<AppSkillFileEntry[]>;
  readSkillFile(target: AppSkillFileTarget, file: string): Promise<AppSkillFileContent>;
  activateSkill(sessionId: string, skillName: string, args?: string, attachments?: AppSkillAttachment[], options?: AppSkillActivationOptions): Promise<{ activated: true; skillName: string }>;
  listCapabilities(): Promise<AppCapabilityStatus[]>;
  getCapability(capabilityId: string): Promise<AppCapabilityStatus>;
  installCapability(capabilityId: string, options?: AppCapabilityInstallOptions): Promise<AppCapabilityStatus>;
  requestCapabilityPermissions(capabilityId: string): Promise<AppCapabilityStatus>;
  listPlugins(): Promise<AppPluginSummary[]>;
  listPluginsState(options?: { installedOnly?: boolean; locale?: string }): Promise<AppPluginListState>;
  getPluginInfo(pluginId: string, locale?: string): Promise<AppPluginCapabilities>;
  previewPlugin(input: AppPluginPreviewInput): Promise<AppPluginCapabilities>;
  listPluginMarketplace(): Promise<AppPluginMarketplaceEntry[]>;
  listCustomPluginMarketplaces?(locale?: string): Promise<AppCustomPluginMarketplace[]>;
  installPlugin(input: AppPluginInstallInput, options?: { overwrite?: boolean }): Promise<AppPluginSummary>;
  setPluginEnabled(pluginId: string, enabled: boolean): Promise<{ ok: true }>;
  removePlugin(pluginId: string, options?: { deleteData?: boolean }): Promise<{ ok: true }>;
  reloadPlugin?(pluginId: string): Promise<{ ok: true }>;
  getPluginGovernance(pluginId: string): Promise<AppPluginUiGovernance>;
  updatePluginGovernance(pluginId: string, patch: AppPluginGovernancePatch): Promise<AppPluginUiGovernance>;
  updatePluginSettings(pluginId: string, values: Record<string, unknown>): Promise<AppPluginUiGovernance>;
  resolvePluginSettings(pluginId: string): Promise<{ pluginId: string; settings: Record<string, unknown> }>;
  listPluginKvKeys(pluginId: string, options?: { workspaceId?: string }): Promise<{ namespace: string; keys: string[] }>;
  getPluginKvValue(pluginId: string, key: string, options?: { workspaceId?: string }): Promise<{ key: string; value: unknown }>;
  setPluginKvValue(pluginId: string, key: string, value: unknown, options?: { workspaceId?: string }): Promise<{ ok: true }>;
  deletePluginKvValue(pluginId: string, key: string, options?: { workspaceId?: string }): Promise<{ ok: true }>;
  pluginFsRead(
    pluginId: string,
    input: { path: string; encoding?: 'utf8' | 'base64'; workspaceId?: string },
  ): Promise<{ content: string; encoding: 'utf8' | 'base64' }>;
  pluginFsWrite(
    pluginId: string,
    input: { path: string; content: string; encoding?: 'utf8' | 'base64'; workspaceId?: string },
  ): Promise<{ ok: true; dataDirBytes: number }>;
  pluginFsList(
    pluginId: string,
    input?: { path?: string; workspaceId?: string },
  ): Promise<{ entries: AppPluginFsEntry[] }>;
  pluginFsDelete(
    pluginId: string,
    input: { path: string; recursive?: boolean; workspaceId?: string },
  ): Promise<{ ok: true; dataDirBytes: number }>;
  pluginWorktreeCheckMerged(
    pluginId: string,
    input: { path: string; baseRef?: string },
  ): Promise<{ merged: boolean; dirty: boolean }>;
  pluginWorkspaceGitStatus(
    pluginId: string,
    input?: AppPluginWorkspaceGitStatusInput,
  ): Promise<AppPluginWorkspaceGitStatus>;
  pluginWorkspaceListFiles(
    pluginId: string,
    input?: AppPluginWorkspaceListFilesInput,
  ): Promise<AppPluginWorkspaceListFilesResult>;
  pluginWorkspaceReadText(
    pluginId: string,
    input: AppPluginWorkspaceReadTextInput,
  ): Promise<AppPluginWorkspaceReadTextResult>;
  reportPluginDiagnostic(
    pluginId: string,
    input: AppPluginDiagnosticReportInput,
  ): Promise<{ ok: true }>;
  callPluginMcpTool(
    pluginId: string,
    serverName: string,
    toolName: string,
    args?: Record<string, unknown>,
  ): Promise<AppPluginMcpToolCallResult>;
  callPluginBackend?(
    pluginId: string,
    method: string,
    args?: unknown,
    options?: {
      hasArgs?: boolean;
      sessionId?: string;
      timeoutMs?: number;
      signal?: AbortSignal;
    },
  ): Promise<{ result: unknown }>;
  registerPluginProvider?(
    pluginId: string,
    input: AppRegisterPluginProviderInput,
  ): Promise<AppRegisterPluginProviderResult>;
  unregisterPluginProvider?(
    pluginId: string,
    providerId: string,
  ): Promise<{ ok: true; removed: boolean }>;
  pluginNetFetch(
    pluginId: string,
    input: AppPluginNetFetchInput,
  ): Promise<AppPluginNetFetchResult>;
  exportPluginPackage?(pluginId: string): Promise<AppExportedPluginPackage>;
  getPluginAssetUrl(assetToken: string, assetPath: string): string;
  reloadPlugins(): Promise<{ ok: true }>;
  getMcpAuthStatuses(options?: { cwd?: string }): Promise<AppMcpAuthStatus[]>;
  inspectMcpAuthStatuses(locators: AppMcpServerLocator[], options?: { cwd?: string }): Promise<AppMcpAuthStatus[]>;
  beginMcpAuth(locator: AppMcpServerLocator, options?: { cwd?: string }): Promise<AppMcpAuthBeginResult>;
  completeMcpAuth(input: { flowId: string; timeoutMs?: number; signal?: AbortSignal }): Promise<null>;
  cancelMcpAuth(flowId: string): Promise<null>;
  resetMcpAuth(locator: AppMcpServerLocator, options?: { cwd?: string }): Promise<null>;
  listMcpEntries(query?: AppMcpEntriesQuery, options?: ReadRequestOptions): Promise<AppMcpEntry[]>;
  readMcpEntry(target: AppMcpEditTarget, name: string): Promise<AppMcpEntryContent>;
  parseMcpEntries(text: string, options?: ReadRequestOptions): Promise<AppMcpParseResult>;
  testMcpEntry(
    name: string,
    entry: AppMcpEntryConfig,
    target?: AppMcpEditTarget,
    options?: ReadRequestOptions,
  ): Promise<AppMcpTestResult>;
  saveMcpEntries(
    target: AppMcpEditTarget,
    mode: 'create' | 'update',
    servers: readonly { name: string; entry: AppMcpEntryConfig }[],
    options?: { overwrite?: boolean },
  ): Promise<AppMcpEntry[]>;
  setMcpEntryEnabled(target: AppMcpEditTarget, name: string, enabled: boolean): Promise<AppMcpEntry>;
  deleteMcpEntry(target: AppMcpEditTarget, name: string): Promise<{ ok: true }>;
  listDirectory(sessionId: string, input: { path?: string; depth?: number; includeGitStatus?: boolean; showHidden?: boolean; allowIgnoredGlobs?: string[]; allowExternalSymlinks?: boolean }): Promise<{ items: FsEntry[]; childrenByPath?: Record<string, FsEntry[]>; truncated: boolean }>;
  listWorkspaceDirectory(workspace: string, input: { path?: string; depth?: number; showHidden?: boolean; allowIgnoredGlobs?: string[]; allowExternalSymlinks?: boolean }): Promise<{ items: FsEntry[]; childrenByPath?: Record<string, FsEntry[]>; truncated: boolean }>;
  readFile(sessionId: string, input: { path: string; offset?: number; length?: number; allowExternalSymlinks?: boolean }): Promise<{ path: string; content: string; encoding: 'utf-8' | 'base64'; size: number; truncated: boolean; etag: string; mime: string; languageId?: string; lineCount?: number; isBinary: boolean }>;
  searchFiles(workspace: string, input: { query: string; limit?: number }, opts?: { signal?: AbortSignal }): Promise<SuggestFilesResult>;
  suggestFiles(workspace: string, input: { query: string; limit?: number; showHidden?: boolean }, opts?: SuggestFilesOptions): Promise<SuggestFilesResult>;
  suggestFilesAtRoots(roots: readonly string[], input: { query: string; limit?: number; showHidden?: boolean }, opts?: SuggestFilesOptions): Promise<SuggestFilesResult>;
  getGitStatus(sessionId: string, input?: GitStatusQuery, options?: ReadRequestOptions): Promise<GitStatusEntry>;
  getPullRequest(sessionId: string, input?: { root?: string }, options?: ReadRequestOptions): Promise<PullRequestResult>;
  getGitStatusBatch(sessionId: string, input: { roots: string[]; agentId?: string; includePullRequest?: boolean; includeUntracked?: boolean }, options?: ReadRequestOptions): Promise<GitStatusBatchResult>;
  getPullRequestBatch(sessionId: string, input: { roots: string[] }, options?: ReadRequestOptions): Promise<PullRequestBatchResult>;
  getFileDiff(
    sessionId: string,
    path: string,
    input?: { root?: string; agentId?: string; scope?: GitChangeScope; ref?: string; base?: string; contextLines?: number; originalPath?: string },
    options?: ReadRequestOptions,
  ): Promise<{ path: string; diff: string; truncated: boolean; binary?: boolean }>;
  getFileDownloadUrl(sessionId: string, path: string, opts?: { allowExternalSymlinks?: boolean }): string;
  downloadSessionFile(sessionId: string, path: string, opts?: { prefixBytes?: number; maxBytes?: number; allowExternalSymlinks?: boolean }): Promise<Blob>;
  openFile(sessionId: string, input: { path: string; line?: number }): Promise<{ opened: true }>;
  revealFile(sessionId: string, input: { path: string }): Promise<{ revealed: true }>;
  openInApp(sessionId: string, appId: string, path: string, line?: number): Promise<void>;
  connectEvents(handlers: KimiEventHandlers): KimiEventConnection;

  listWorkspaces(): Promise<AppWorkspace[]>;
  addWorkspace(input: { root: string; name?: string; additionalDirs?: string[]; idempotencyKey: string; hostId?: string }): Promise<AppWorkspace>;
  updateWorkspace(id: string, input: { name?: string; additionalDirs?: string[] }): Promise<AppWorkspace>;
  setWorkspacePrimary(id: string, path: string): Promise<AppWorkspace>;
  getWorkspaceProjectConfigDirs(root: string): Promise<string[]>;
  deleteWorkspace(id: string): Promise<void>;
  getWorkspaceTrust(workspaceId: string, options?: ReadRequestOptions): Promise<{ trusted: boolean }>;
  trustWorkspace(workspaceId: string): Promise<{ trusted: boolean }>;
  getWorkspaceGitBranches(workspaceId: string, options?: ReadRequestOptions): Promise<WorkspaceGitBranches>;
  listWorktrees(input?: { refreshSizes?: boolean }, options?: ReadRequestOptions): Promise<WorktreeList>;
  inspectWorktrees(paths: string[]): Promise<WorktreeInspection>;
  removeWorktree(input: RemoveWorktreeInput): Promise<RemoveWorktreeResult>;
  lookupWorktree(path: string): Promise<WorktreeLookup | null>;
  enclosingRepoRoot(path: string): Promise<string | null>;
  browseFs(path: string | undefined, signal?: AbortSignal): Promise<FsBrowseResult>;
  listHosts(): Promise<AppHost[]>;
  putHost(id: string, definition: AppHostDefinition): Promise<void>;
  deleteHost(id: string): Promise<void>;
  connectHost(id: string): Promise<AppHost>;
  testHost(definition: AppHostDefinition, opts?: { signal?: AbortSignal }): Promise<AppHostTestResult>;
  listHostSshConfig(): Promise<AppSshConfigHosts>;
  copyProvidersToHost(id: string): Promise<AppProviderCopyResult>;
  getFsHome(): Promise<{ home: string; recentRoots: string[] }>;
  mkdirFs(path: string): Promise<{ path: string }>;

  listModels(): Promise<AppModel[]>;
  listProviders(): Promise<AppProvider[]>;
  getProvider(id: string): Promise<AppProviderDetail>;
  addProvider(input: AddProviderInput): Promise<AppProvider>;
  updateProvider(id: string, input: UpdateProviderInput): Promise<UpdateProviderResult>;
  deleteProvider(id: string): Promise<DeleteProviderResult>;
  deleteProviderRegistry(id: string): Promise<void>;
  refreshProvider(id: string): Promise<ProviderRefreshResult>;
  refreshAllProviders(): Promise<ProviderRefreshResult>;
  refreshOAuthProviderModels(): Promise<ProviderRefreshResult>;
  listCatalogProviders(): Promise<AppCatalogProvider[]>;
  getCatalogProvider(catalogId: string): Promise<AppCatalogProvider>;
  importCatalogProvider(input: ImportCatalogProviderInput): Promise<ImportCatalogProviderResult>;
  importCustomRegistry(input: ImportCustomRegistryInput): Promise<ImportCustomRegistryResult>;
  fetchProviderModels(input: FetchProviderModelsInput): Promise<FetchProviderModelsResult>;

  uploadFile(input: { file: Blob; name?: string; hostId?: string; onProgress?: (loaded: number, total: number) => void; signal?: AbortSignal }): Promise<{ id: string; name: string; mediaType: string; size: number }>;
  getFileUrl(fileId: string): string;
  getFileBlob(fileId: string, options?: MediaBlobOptions): Promise<Blob>;
  getSessionMediaUrl(sessionId: string, fileId: string): string;
  getSessionMediaBlob(sessionId: string, fileId: string, options?: MediaBlobOptions): Promise<Blob>;

  readHostFileContent(path: string): Promise<{ path: string; content: string; encoding: 'utf-8' | 'base64'; mime: string; isBinary: boolean; size: number }>;
  downloadHostFile(path: string, opts?: { prefixBytes?: number; maxBytes?: number }): Promise<Blob>;

  getConfig(): Promise<AppConfig>;
  setConfig(patch: AppConfigPatch): Promise<AppConfig>;
  readHostTextFile(path: string): Promise<EditableTextFile>;
  writeHostTextFile(path: string, content: string, revision: string | null): Promise<{ revision: string }>;

  getAuth(): Promise<AuthResult>;
  startOAuthLogin(region?: OAuthRegion): Promise<OAuthLoginStartResult>;
  pollOAuthLogin(): Promise<{
    flowId: string;
    status: 'pending' | 'authenticated' | 'denied' | 'expired' | 'cancelled';
    resolvedAt?: string;
    errorMessage?: string;
  } | null>;
  cancelOAuthLogin(): Promise<{ cancelled: boolean; status: string }>;
  logout(options?: { readonly reason?: 'revoked' }): Promise<{ loggedOut: boolean }>;
  getUsage(): Promise<ManagedQuotaResult>;
  getUserInfo(): Promise<ManagedUserInfoResult>;
  listManagedWorkspaces(): Promise<ManagedWorkspacesResult>;
  switchManagedWorkspace(target: ManagedWorkspaceTarget): Promise<ManagedWorkspaceSwitchResult>;
  listQuotaResetCards(query?: QuotaResetCardsQuery): Promise<QuotaResetCardsResult>;
  getQuotaResetCardEligibility(
    cardId: string,
    options?: QuotaResetCardActionOptions,
  ): Promise<QuotaResetCardEligibilityResult>;
  useQuotaResetCard(
    cardId: string,
    options?: QuotaResetCardActionOptions,
  ): Promise<QuotaResetCardUseResult>;
  getOAuthRegion(): Promise<OAuthRegion | null>;
  getClientConfig(name: string, options?: ReadRequestOptions): Promise<unknown>;
  getClientConfigs(
    names: readonly string[],
    options?: ReadRequestOptions,
  ): Promise<Record<string, unknown>>;
  getResourceConfigItem(
    name: string,
    clientVersion: string,
    options?: ReadRequestOptions,
  ): Promise<AppResourceConfigItem | null>;
  markResourceConfigItemShown(name: string, id: string): Promise<void>;
  getUiPreferences(): Promise<AppUiPreferences>;
  getUrlMetadata(url: string, options?: { signal?: AbortSignal }): Promise<UrlMetadataResult>;
  patchUiPreferences(
    ops: readonly UiPreferenceOperation[],
    clientId: string,
  ): Promise<{ revision: number; changed: Record<string, unknown> }>;
  importUiPreferences(
    values: Readonly<Record<string, unknown>>,
    clientId: string,
  ): Promise<{ revision: number; imported: string[]; skipped: string[] }>;
  getSessionContextSummary(sessionId: string, agentId?: string, options?: ReadRequestOptions): Promise<SessionContextSummary>;
  getSessionContextItems(
    sessionId: string,
    query?: { agentId?: string; role?: string; roles?: readonly string[]; offset?: number; limit?: number },
    options?: ReadRequestOptions,
  ): Promise<SessionContextItemsResponse>;
  getSessionContextItem(
    sessionId: string,
    itemId: string,
    agentId?: string,
  ): Promise<SessionContextItemDetail>;

  listProjects(options?: ReadRequestOptions & { archived?: 'false' | 'true' | 'all' }): Promise<AppProjectSummary[]>;
  createProject(input: CreateProjectInput): Promise<AppProjectDetail>;
  getProject(projectId: string, options?: ReadRequestOptions): Promise<AppProjectDetail>;
  updateProject(projectId: string, input: UpdateProjectInput): Promise<AppProjectSummary>;
  deleteProject(projectId: string): Promise<{ deleted: true; projectId: string }>;
  updateProjectInstructions(projectId: string, content: string): Promise<{ projectId: string; content: string }>;
  getProjectMemory(projectId: string, file: string, options?: ReadRequestOptions): Promise<AppProjectMemoryDetail>;
  putProjectMemory(projectId: string, file: string, content: string): Promise<AppProjectMemoryEntry>;
  deleteProjectMemory(projectId: string, file: string): Promise<{ deleted: true; file: string }>;
  putProjectRole(projectId: string, roleId: string, input: PutProjectRoleInput): Promise<PutProjectRoleResult>;
  deleteProjectRole(projectId: string, role: string): Promise<{ deleted: true; role: string }>;
  projectTools(projectId: string, options?: ReadRequestOptions): Promise<AppProjectToolServer[]>;
  addProjectFile(projectId: string, input: AddProjectFileInput): Promise<AppProjectFile>;
  checkProjectFileAccess(projectId: string, path: string): Promise<CheckProjectPathAccessResult>;
  grantProjectFileAccess(projectId: string, path: string): Promise<AppProjectSummary>;
  uploadProjectFile(
    projectId: string,
    input: { file: Blob; name?: string; note?: string; signal?: AbortSignal },
  ): Promise<AppProjectFile>;
  deleteProjectFile(projectId: string, fileId: string): Promise<{ deleted: true; fileId: string }>;
  downloadProjectFile(
    projectId: string,
    fileId: string,
    opts?: MediaBlobOptions & { maxBytes?: number; path?: string; head?: number },
  ): Promise<Blob>;
  createProjectSession(projectId: string, input?: CreateProjectSessionInput): Promise<ProjectSessionActionResult>;
  attachProjectSession(projectId: string, input: AttachProjectSessionInput): Promise<ProjectSessionActionResult>;
  listSessionThreads(sessionId: string, options?: ReadRequestOptions): Promise<AppProjectThread[]>;
  listSessionThreadsSnapshot(sessionId: string, options?: ReadRequestOptions): Promise<SessionThreadsSnapshot>;
  createSessionThread(sessionId: string, input: CreateProjectThreadInput): Promise<CreatedProjectThread>;
  updateSessionThread(
    sessionId: string,
    threadId: string,
    input: UpdateProjectThreadInput,
  ): Promise<AppProjectThread>;
  deleteSessionThread(sessionId: string, threadId: string): Promise<DeleteSessionThreadResult>;
  updateProjectFile(projectId: string, fileId: string, input: UpdateProjectFileInput): Promise<AppProjectFile>;
  listProjectFileEntries(projectId: string, fileId: string, path?: string, options?: ReadRequestOptions): Promise<AppProjectFolderEntry[]>;
  searchProjectFiles(projectId: string, q: string, options?: ReadRequestOptions & { limit?: number }): Promise<AppProjectFileSearchHit[]>;
  revokeProjectFileAccess(projectId: string, path: string): Promise<AppProjectSummary>;
  getProjectUsage(projectId: string, options?: ReadRequestOptions): Promise<AppProjectUsage>;
  getProjectDailyUsage(projectId: string, timeZone: string | undefined, options?: ReadRequestOptions): Promise<AppProjectDailyUsage>;
  retryCoordinator(projectId: string): Promise<void>;
  continueSessionThreads(sessionId: string, threadIds?: string[]): Promise<AppProjectThread[]>;
  sendQueuedPromptNow(sessionId: string, agentId: string, promptId: string): Promise<void>;
  sendPendingProjectMessageNow(sessionId: string, messageId: string): Promise<void>;
  getProjectWorktrees(projectId: string, options?: ReadRequestOptions): Promise<AppProjectWorktreeInventory>;
  inspectProjectWorktrees(projectId: string, worktreeIds: string[]): Promise<AppWorktreeLossCheck[]>;
  removeProjectWorktrees(projectId: string, input: RemoveProjectWorktreesInput): Promise<AppProjectWorktreeRemoval[]>;
  forgetProjectWorktrees(projectId: string, worktreeIds: string[]): Promise<AppProjectWorktreeForgetResult[]>;
  leaveProjectWorktreesOnBranch(projectId: string, worktreeIds: string[]): Promise<AppProjectWorktree[]>;
  getProjectMergePreview(projectId: string, threadIds?: string[]): Promise<AppProjectMergePreview>;
  mergeProjectThreads(projectId: string, threadIds: string[]): Promise<AppProjectMergeResult[]>;
  getProjectFreeSpacePlan(projectId: string): Promise<AppProjectFreeSpacePlan>;
  initProjectRepo(projectId: string): Promise<AppProjectRepoInfo>;
  checkProjectClone(input: CheckProjectCloneInput): Promise<AppProjectCloneCheck>;
  startProjectClone(input: StartProjectCloneInput): Promise<AppProjectClone>;
  getProjectClone(cloneId: string): Promise<AppProjectClone>;
  cancelProjectClone(cloneId: string): Promise<AppProjectClone>;
  getProjectScripts(projectId: string): Promise<AppProjectScriptState[]>;
  putProjectScript(projectId: string, kind: AppProjectScriptKind, content: string): Promise<AppProjectScriptState>;
  approveProjectScript(projectId: string, kind: AppProjectScriptKind, sha256: string): Promise<AppProjectScriptState>;
}

export interface UrlMetadataResult {
  url: string;
  title: string | null;
  siteName: string | null;
}

export type OAuthRegion = 'mainland-cn' | 'global';

export type OAuthLoginStartResult =
  | {
      flowId: string;
      provider: string;
      status: 'pending';
      verificationUri: string;
      verificationUriComplete: string;
      userCode: string;
      expiresIn: number;
      interval: number;
      expiresAt: string;
    }
  | {
      flowId: string;
      provider: string;
      status: 'authenticated';
    };

export interface QuotaEntry {
  usedRatio: number;
  resetAt?: string;
}

export interface ManagedQuota {
  usages: {
    limit5h?: QuotaEntry;
    limit7d?: QuotaEntry;
    monthTotal?: QuotaEntry;
    monthCode?: QuotaEntry;
  };
  extraUsage: BoosterWallet | null;
}

export interface BoosterWallet {
  balanceCents: number;
  totalCents: number;
  monthlyChargeLimitEnabled: boolean;
  monthlyChargeLimitCents: number;
  monthlyUsedCents: number;
  currency: string;
}

export type ManagedQuotaResult =
  | { kind: 'ok'; quota: ManagedQuota }
  | { kind: 'error'; message: string; status?: number; errorCode?: string };

export interface AppResourceConfigItem {
  id: string;
  content: Record<string, unknown>;
}

export interface ManagedUserInfo {
  userId: string;
  nickname: string;
  status: string;
  region: string;
  userLevel: number;
  userLevelName: string;
  domain: number;
  domainName: string;
  goodsVersion?: number;
  globalId?: string;
  bio?: string;
  avatar?: string;
  username?: string;
  email?: string;
  phone?: { countryCode: string; number: string };
  createdTime?: string;
  lastLoginTime?: string;
  workspaceName?: string;
}

export type ManagedUserInfoResult =
  | { kind: 'ok'; userInfo: ManagedUserInfo }
  | { kind: 'error'; message: string; status?: number; errorCode?: string };

export type ManagedWorkspaceTarget =
  | { readonly kind: 'personal' }
  | { readonly kind: 'business'; readonly businessId: string };

export type ManagedWorkspace =
  | {
      readonly kind: 'personal';
      readonly key: string;
      readonly name: string;
      readonly current: boolean;
      readonly disabled: boolean;
      readonly switchable: boolean;
      readonly roles: readonly string[];
    }
  | {
      readonly kind: 'business';
      readonly key: string;
      readonly businessId: string;
      readonly name: string;
      readonly status: string;
      readonly current: boolean;
      readonly disabled: boolean;
      readonly switchable: boolean;
      readonly nickname?: string;
      readonly roles: readonly string[];
    };

export type ManagedWorkspacesResult =
  | { readonly kind: 'ok'; readonly workspaces: readonly ManagedWorkspace[] }
  | { readonly kind: 'error'; readonly message: string; readonly status?: number; readonly errorCode?: string };

export type ManagedWorkspaceSwitchResult =
  | {
      readonly kind: 'ok';
      readonly provider: string;
      readonly target: ManagedWorkspaceTarget;
      readonly warning?: string;
    }
  | { readonly kind: 'error'; readonly message: string; readonly status?: number; readonly errorCode?: string };

export type QuotaResetCardStatus = 'available' | 'used' | 'expired';

export interface QuotaResetCard {
  readonly id: string;
  readonly cardName: string;
  readonly status: QuotaResetCardStatus;
  readonly expiredAt: string;
  readonly usedAt?: string;
}

export type QuotaResetIneligibleReason =
  | 'none'
  | 'not_paid_member'
  | 'no_quota_used'
  | 'card_expired'
  | 'card_used'
  | 'processing'
  | 'unspecified';

export interface QuotaResetCardsQuery {
  readonly pageSize?: number;
  readonly pageToken?: string;
  readonly language?: string;
}

export interface QuotaResetCardActionOptions {
  readonly language?: string;
}

export type QuotaResetCardsResult =
  | {
      readonly kind: 'ok';
      readonly availableCards: readonly QuotaResetCard[];
      readonly historyCards: readonly QuotaResetCard[];
      readonly nextPageToken?: string;
    }
  | {
      readonly kind: 'error';
      readonly message: string;
      readonly status?: number;
      readonly errorCode?: string;
    };

export type QuotaResetCardEligibilityResult =
  | {
      readonly kind: 'ok';
      readonly usable: boolean;
      readonly reason: QuotaResetIneligibleReason;
      readonly isLegacyPlan: boolean;
      readonly resetCode5h: boolean;
      readonly resetCode7d: boolean;
    }
  | {
      readonly kind: 'error';
      readonly message: string;
      readonly status?: number;
      readonly errorCode?: string;
    };

export type QuotaResetCardUseResult =
  | {
      readonly kind: 'ok';
      readonly card: QuotaResetCard;
      readonly quotaRefreshed: boolean;
    }
  | {
      readonly kind: 'error';
      readonly message: string;
      readonly status?: number;
      readonly errorCode?: string;
    };

export const BUSINESS_WORKSPACE_DISABLED_ERROR_CODE = 'business_workspace_disabled';

export function isBusinessMembershipRevokedCode(code: string | undefined): boolean {
  return code === 'REASON_BUSINESS_MEMBER_REMOVED' || code === 'REASON_BUSINESS_MEMBER_DISABLED';
}

export const MANAGED_KIMI_CODE_PROVIDER_ID = 'managed:kimi-code';

export interface SessionContextGroup {
  role: string;
  count: number;
  tokens: number;
}

export interface SessionContextSummary {
  session_id: string;
  agent_id: string;
  captured_at: number;
  model?: string;
  tokens: {
    used: number;
    max?: number;
  };
  groups: SessionContextGroup[];
}

export type SessionContextItemSegment = 'thinking' | 'reply' | 'tool_call';

export interface SessionContextItemSummary {
  id: string;
  role: string;
  segment?: SessionContextItemSegment;
  name?: string;
  sequence?: number;
  preview: string;
  tokens: number;
  has_media: boolean;
}

export interface SessionContextItemsResponse {
  summary: SessionContextSummary;
  tools: SessionContextItemSummary[];
  items: SessionContextItemSummary[];
  total: number;
  has_more: boolean;
}

export interface SessionContextItemPart {
  kind: 'text' | 'think' | 'definition' | 'function' | 'media';
  text?: string;
  name?: string;
  tokens?: number;
  data?: unknown;
}

export interface SessionContextItemDetail {
  id: string;
  role: string;
  segment?: SessionContextItemSegment;
  name?: string;
  sequence?: number;
  tokens: number;
  has_media: boolean;
  parts: SessionContextItemPart[];
  raw: unknown;
}

export interface AuthResult {
  modelsReady: boolean;
  providersCount: number;
  managedProvider: { status: string } | null;
}

export type AppProjectColor =
  | 'blue'
  | 'indigo'
  | 'violet'
  | 'pink'
  | 'rose'
  | 'green'
  | 'teal'
  | 'grey'
  | 'red'
  | 'sky'
  | 'lime'
  | 'yellow'
  | 'amber'
  | 'orange'
  | 'brown'
  | 'slate';

export type AppProjectIconId = string;

export type AppProjectWorktreeMode = 'never' | 'coordinator' | 'always';

export interface AppProjectWorktreeSettings {
  mode: AppProjectWorktreeMode;
  dir?: string;
  reuse: boolean;
  maxSpares: number;
  spareTtlDays: number;
}

export interface AppProjectNotificationSettings {
  enabled: boolean;
  coordinator: boolean;
  threads: 'needs_you' | 'needs_you_or_finished' | 'never';
}

export type AppProjectFileKind = 'file' | 'folder' | 'link' | 'text';

export interface AppProjectFile {
  id: string;
  kind: AppProjectFileKind;
  name: string;
  path: string;
  content?: string;
  size?: number;
  mimeType?: string;
  note?: string;
  missing?: boolean;
  childCount?: number;
  createdAt: string;
  updatedAt: string;
}

export interface AppProjectFolderEntry {
  name: string;
  path: string;
  isDirectory: boolean;
  size?: number;
  mimeType?: string;
  childCount?: number;
  updatedAt: string;
}

export interface AppProjectFileSearchHit {
  fileId: string;
  path?: string;
  name: string;
  isDirectory: boolean;
  size?: number;
  updatedAt: string;
}

export interface UpdateProjectFileInput {
  path?: string;
  name?: string;
  note?: string;
}

export interface AppProjectOutput {
  id: string;
  name: string;
  path: string;
  size: number;
  mimeType?: string;
  threadId?: string;
  updatedAt: string;
}

export interface AppProjectOutcomeEntry {
  id: string;
  name: string;
  path: string;
  kind: 'file' | 'folder';
  note?: string;
  threadId?: string;
  addedAt: string;
  replacedAt?: string;
  copiedFrom?: string;
  writtenAsText?: boolean;
  fileCount?: number;
  size?: number;
  mimeType?: string;
  childCount?: number;
}

export interface AppProjectPin {
  id: string;
  name: string;
  path: string;
  kind: 'file' | 'folder';
  note?: string;
  threadId: string;
  pinnedAt: string;
  size?: number;
  mimeType?: string;
  childCount?: number;
  missing?: boolean;
}

export interface AppProjectMemoryEntry {
  file: string;
  isIndex: boolean;
  size: number;
  updatedAt: string;
  content?: string;
}

export interface AppProjectMemoryDetail {
  file: string;
  content: string;
  isIndex: boolean;
  updatedAt: string;
}

export interface AppProjectRoleModel {
  model: string;
  from?: string;
  to?: string;
}

export type AppProjectToolGroup = 'read' | 'edit' | 'commands' | 'browser' | 'web' | 'helpers';

export interface AppProjectRoleAccess {
  off: AppProjectToolGroup[];
  offTools?: string[];
  servers: Record<string, 'all' | 'none' | string[]>;
  newServers: boolean;
}

export interface AppProjectToolServer {
  name: string;
  status: 'connected' | 'disconnected' | 'needs_auth' | 'failed';
  tools: { name: string; description?: string }[];
}

export interface AppProjectRole {
  id: string;
  name: string;
  file: string;
  description: string;
  whenToUse?: string;
  icon?: AppProjectIconId;
  color?: AppProjectColor;
  tools?: string[];
  disallowedTools?: string[];
  models: AppProjectRoleModel[];
  model?: string;
  thinking?: string;
  access?: AppProjectRoleAccess;
  accessUnreadable?: boolean;
  prompt: string;
  raw: string;
  updatedAt: string;
}

export interface AppRoleFieldChange {
  field: 'name' | 'whenToUse' | 'models' | 'tools' | 'model' | 'thinking' | 'prompt' | 'icon' | 'color';
  before?: string;
  after?: string;
}

export interface PutProjectRoleResult {
  role: AppProjectRole;
  created: boolean;
  changes: AppRoleFieldChange[];
}

export interface AppProjectThreadCounts {
  waitingOnYou: number;
  working: number;
  queued: number;
  idle: number;
  done: number;
  failed: number;
  stopped?: number;
  interrupted?: number;
}

export interface AppProjectPaths {
  rootDir: string;
  filesDir: string;
  memoryDir: string;
  outcomeDir?: string;
  outputsDir: string;
  rolesDir: string;
}

export interface AppProjectSummary {
  id: string;
  name: string;
  description: string;
  icon?: AppProjectIconId;
  color?: AppProjectColor;
  workspaceId?: string;
  workspacePath?: string;
  coordinatorSessionId?: string;
  coordinatorModels: AppProjectRoleModel[];
  coordinatorModel?: string;
  coordinatorThinking?: string;
  defaultThreadModels: AppProjectRoleModel[];
  defaultThreadModel?: string;
  defaultThreadThinking?: string;
  modelSwitches?: AppThreadModelSwitch[];
  waitReason?: AppThreadWaitReason;
  maxConcurrentThreads?: number;
  continueAfterLimitReset?: boolean;
  authorizedPaths?: string[];
  notifications?: AppProjectNotificationSettings;
  worktree?: AppProjectWorktreeSettings;
  archivedAt?: string;
  threadCounts?: AppProjectThreadCounts;
  lastActivityAt: string;
  folderMissing?: boolean;
  recentFinishes: { threadId: string; at: string }[];
  files: AppProjectFile[];
  createdAt: string;
  updatedAt: string;
}

export interface AppProjectDetail extends AppProjectSummary {
  instructions: string;
  memory: AppProjectMemoryEntry[];
  outcome?: AppProjectOutcomeEntry[];
  outputs: AppProjectOutput[];
  pins: AppProjectPin[];
  roles: AppProjectRole[];
  paths: AppProjectPaths;
}

export type AppProjectChangeArea =
  | 'created'
  | 'meta'
  | 'instructions'
  | 'memory'
  | 'files'
  | 'outputs'
  | 'roles'
  | 'deleted'
  | 'threads'
  | 'worktrees'
  | 'scripts'
  | 'usage';

export interface CreateProjectInput {
  name: string;
  description?: string;
  workspaceId?: string;
  workspacePath?: string;
  defaultThreadModels?: AppProjectRoleModel[];
  defaultThreadModel?: string;
  defaultThreadThinking?: string;
  maxConcurrentThreads?: number;
  coordinatorModels?: AppProjectRoleModel[];
  coordinatorModel?: string;
  coordinatorThinking?: string;
  instructions?: string;
  locale?: string;
}

export interface UpdateProjectInput {
  name?: string;
  description?: string;
  workspaceId?: string | null;
  workspacePath?: string;
  coordinatorSessionId?: string | null;
  defaultThreadModels?: AppProjectRoleModel[];
  defaultThreadModel?: string | null;
  defaultThreadThinking?: string | null;
  maxConcurrentThreads?: number | null;
  icon?: AppProjectIconId | null;
  color?: AppProjectColor | null;
  coordinatorModels?: AppProjectRoleModel[];
  coordinatorModel?: string | null;
  coordinatorThinking?: string | null;
  continueAfterLimitReset?: boolean;
  notifications?: AppProjectNotificationSettings;
  worktree?: Partial<AppProjectWorktreeSettings>;
  archived?: boolean;
}

export interface PutProjectRoleInput {
  name?: string;
  icon?: AppProjectIconId;
  color?: AppProjectColor;
  description?: string;
  whenToUse?: string;
  tools?: string[];
  disallowedTools?: string[];
  models?: AppProjectRoleModel[];
  model?: string;
  thinking?: string;
  access?: AppProjectRoleAccess | null;
  prompt?: string;
  raw?: string;
}

export type AddProjectFileInput =
  | {
      kind: 'file';
      path: string;
      name?: string;
      note?: string;
    }
  | {
      kind: 'folder';
      path: string;
      name?: string;
      note?: string;
    }
  | {
      kind: 'link';
      url: string;
      name?: string;
      note?: string;
    }
  | {
      kind: 'text';
      content: string;
      name?: string;
      note?: string;
    };

export type AppProjectPathAccessStatus =
  | 'granted'
  | 'outside_workspace'
  | 'os_permission_denied'
  | 'not_found';

export interface CheckProjectPathAccessResult {
  status: AppProjectPathAccessStatus;
  resolvedPath: string;
  isDirectory?: boolean;
  reason?: string;
}

export interface CreateProjectSessionInput {
  title?: string;
  workspaceId?: string;
  workspaceRoot?: string;
  setAsPrimary?: boolean;
  locale?: string;
}

export interface AttachProjectSessionInput {
  sessionId: string;
  setAsPrimary?: boolean;
}

export interface AppProjectModelFallback {
  setting: 'coordinator_model' | 'default_thread_model' | 'role_model';
  requested: string;
  used?: string;
  droppedThinking?: string;
}

export interface ProjectSessionActionResult {
  project: AppProjectSummary;
  session: AppSession;
  modelFallback?: AppProjectModelFallback;
}

export type AppProjectThreadStatus =
  | 'working'
  | 'waiting_on_you'
  | 'idle'
  | 'done'
  | 'failed'
  | 'stopped'
  | 'interrupted'
  | 'queued';

export type AppThreadWaitReason =
  | { kind: 'slot' }
  | { kind: 'disk'; neededBytes?: number }
  | { kind: 'usage_limit'; resumeAt?: string }
  | { kind: 'worktree'; step: 'creating' | 'setup' }
  | { kind: 'offline'; retryAt?: string };

export interface AppThreadTurnEnd {
  outcome: 'completed' | 'failed' | 'stopped' | 'interrupted' | 'blocked';
  reason?: string;
  by?: 'user' | 'coordinator' | 'app';
  stepIndex?: number;
  stepCount?: number;
  at: string;
}

export type AppThreadWorkspace =
  | { kind: 'main'; path: string }
  | { kind: 'folder'; path: string }
  | {
      kind: 'worktree';
      worktreeId: string;
      path: string;
      branch?: string;
      baseRef: string;
      baseCommit: string;
      link: 'attached' | 'released' | 'missing';
    };

export interface AppThreadUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheCreation: number;
  turns: number;
  updatedAt: string;
}

export interface AppThreadMainFolderChanges {
  files: string[];
  at: string;
}

export interface AppThreadBrowserState {
  browserId: string;
  url?: string;
  activity?: string;
  control: 'thread' | 'user';
}

export interface AppThreadCompaction {
  id: string;
  state: 'running' | 'done' | 'failed';
  reason?: string;
  at: string;
}

export interface AppProjectUsage {
  threadsDone: number;
  filesMade: number;
  total: AppThreadUsage;
  coordinator: AppThreadUsage;
  threads: {
    sessionId: string;
    threadId: string;
    title: string;
    role?: string;
    roleName?: string;
    status: AppProjectThreadStatus;
    usage: AppThreadUsage;
  }[];
  roles: { role: string | null; roleName?: string; threads: number; usage: AppThreadUsage }[];
}

export interface AppProjectDailyUsage {
  timeZone: string;
  days: { date: string; input: number; output: number; cacheRead: number; cacheCreation: number }[];
}

export interface AppTurnProgressItem {
  content: string;
  status: 'pending' | 'in_progress' | 'completed';
}

export interface AppThreadWrapUp {
  recap: string;
  ask?: string;
  updatedAt: string;
}

export interface AppThreadModelSwitch {
  from: string;
  to: string;
  reason: 'quota' | 'unavailable' | 'failed' | 'restored';
  at: string;
  resetsAt?: string;
}

export type AppThreadPermissionMode = 'yolo' | 'auto';

export interface AppProjectThreadPullRequest {
  url: string;
  kind: 'pr' | 'mr';
  number: number;
  title?: string;
  state: 'open' | 'draft' | 'merged' | 'closed' | null;
}

export interface AppProjectThread {
  id: string;
  title: string;
  brief: string;
  role?: string;
  roleName?: string;
  rolePrompt?: string;
  disallowedTools?: string[];
  status: AppProjectThreadStatus;
  statusNote?: string;
  lastSummary?: string;
  waitReason?: AppThreadWaitReason;
  lastTurn?: AppThreadTurnEnd;
  turnIntro?: string;
  turnProgress?: AppTurnProgressItem[];
  wrapUp?: AppThreadWrapUp;
  model?: string;
  thinking?: string;
  modelSwitches?: AppThreadModelSwitch[];
  permissionMode?: AppThreadPermissionMode;
  effectivePermissionMode: AppThreadPermissionMode;
  workspace?: AppThreadWorkspace;
  mainFolderChanges?: AppThreadMainFolderChanges;
  usage?: AppThreadUsage;
  browser?: AppThreadBrowserState;
  pullRequests?: AppProjectThreadPullRequest[];
  compactions?: AppThreadCompaction[];
  createdAt: string;
  updatedAt: string;
}

export interface CreatedProjectThread extends AppProjectThread {
  modelFallback?: AppProjectModelFallback;
}

export interface AppProjectMessageReport {
  status: AppProjectThreadStatus;
  outcome: AppThreadTurnEnd['outcome'];
  reason?: string;
  stepIndex?: number;
  stepCount?: number;
  turnNumber?: number;
  branch?: string;
  fullContent?: string;
  pins?: AppProjectReportPin[];
}

export interface AppProjectReportPin {
  name: string;
  path: string;
  kind: 'file' | 'folder';
}

export interface AppMainFolderUser {
  threadId: string;
  title: string;
}

export interface AppPendingProjectMessage {
  id: string;
  from: string;
  fromLabel: string;
  to: string;
  targetLabel: string;
  summary: string;
  content: string;
  delivery: 'turn' | 'steer';
  forwarded?: boolean;
  note?: string;
  report?: AppProjectMessageReport;
  recipients?: string[];
  createdAt: string;
}

export interface SessionThreadsSnapshot {
  threads: AppProjectThread[];
  pendingMessages: AppPendingProjectMessage[];
  mainFolderUsers?: AppMainFolderUser[];
  mainFolderOthers?: number;
}

export interface CreateProjectThreadInput {
  title: string;
  brief: string;
  model?: string;
  thinking?: string;
  role?: string;
  rolePrompt?: string;
  disallowedTools?: string[];
  autoStart?: boolean;
  worktree?: boolean;
  base?: string;
  branch?: string;
  includeUncommitted?: boolean;
}

export interface UpdateProjectThreadInput {
  title?: string;
  model?: string;
  thinking?: string;
  role?: string;
  rolePrompt?: string;
  disallowedTools?: string[];
  status?: AppProjectThreadStatus;
  statusNote?: string | null;
  permissionMode?: AppThreadPermissionMode | null;
  action?: 'stop' | 'retry';
  markDone?: boolean;
  reason?: string;
  browser?: AppThreadBrowserState | null;
}

export type AppProjectWorktreeState =
  | 'preparing'
  | 'in_use'
  | 'kept'
  | 'spare'
  | 'attention'
  | 'removing';

export type AppWorktreeKeptReason =
  | 'uncommitted'
  | 'unmerged'
  | 'unchecked'
  | 'merge_in_progress'
  | 'submodule'
  | 'left';

export type AppWorktreeAttention = 'missing' | 'moved' | 'broken' | 'offline';

export type AppProjectWorktreeCapability = 'scripts' | 'reuse' | 'merge' | 'space';

export interface DeleteSessionThreadResult {
  deleted: true;
  threadId: string;
  worktree?: { id: string; state: AppProjectWorktreeState; keptReason?: AppWorktreeKeptReason };
}

export interface AppWorktreeLossCheck {
  worktreeId: string;
  checked: boolean;
  error?: string;
  uncommittedFiles: string[];
  unmergedCommits: number;
  mergeInProgress: boolean;
  submoduleWork: boolean;
  inUse: boolean;
}

export interface AppProjectWorktree {
  id: string;
  projectId: string;
  path: string;
  repoRoot: string;
  name: string;
  branch?: string;
  branchCreatedByApp: boolean;
  baseRef: string;
  baseCommit: string;
  targetBranch: string;
  state: AppProjectWorktreeState;
  sessionId?: string;
  threadId?: string;
  threadTitle?: string;
  lastThreadId?: string;
  lastThreadTitle?: string;
  keptReason?: AppWorktreeKeptReason;
  leftOnBranch?: boolean;
  attention?: AppWorktreeAttention;
  setup?: {
    status: 'ok' | 'failed' | 'skipped';
    scriptSha256?: string;
    exitCode?: number;
    outputTail?: string;
    at: string;
  };
  cleanup?: { status: 'ok' | 'failed'; exitCode?: number; outputTail?: string; at: string };
  includedFiles?: { path: string; sha256: string }[];
  sizeBytes?: number;
  loss?: AppWorktreeLossCheck;
  createdAt: string;
  releasedAt?: string;
  updatedAt: string;
}

export interface AppProjectRepoInfo {
  isRepo: boolean;
  repoRoot?: string;
  headBranch?: string;
  dirtyFiles: number;
  unavailableReason?:
    | 'not_a_repo'
    | 'no_commits'
    | 'nested_in_repo'
    | 'folder_missing'
    | 'git_missing';
}

export type AppProjectCloneFailureReason =
  | 'access'
  | 'offline'
  | 'connection_lost'
  | 'disk_full'
  | 'branch_missing'
  | 'git_missing'
  | 'failed';

export interface AppProjectCloneFailure {
  reason: AppProjectCloneFailureReason;
  message: string;
  command?: string;
}

export interface AppProjectCloneRepository {
  address: string;
  host: string;
  path: string;
  name: string;
  ssh: boolean;
}

export interface AppProjectCloneTarget {
  parent: string;
  name: string;
  path: string;
  renamed: boolean;
}

export interface AppProjectCloneCheck {
  status: 'invalid' | 'found' | 'failed';
  repository?: AppProjectCloneRepository;
  branches: string[];
  defaultBranch?: string;
  branch?: string;
  failure?: AppProjectCloneFailure;
  target?: AppProjectCloneTarget;
  existingFolder?: string;
}

export interface CheckProjectCloneInput {
  address: string;
  parent?: string;
  knownFolders?: string[];
}

export interface StartProjectCloneInput {
  address: string;
  parent: string;
  branch?: string;
}

export interface AppProjectClone {
  id: string;
  status: 'cloning' | 'done' | 'failed' | 'cancelled';
  phase: 'connecting' | 'downloading' | 'writing';
  percent: number;
  receivedBytes?: number;
  path: string;
  repository: AppProjectCloneRepository;
  branch?: string;
  failure?: AppProjectCloneFailure;
}

export interface AppProjectWorktreeInventory {
  repo: AppProjectRepoInfo;
  settings: AppProjectWorktreeSettings;
  defaultDir?: string;
  items: AppProjectWorktree[];
  freeBytes?: number;
  lowDisk: boolean;
  waitingThreads: number;
  readyToMerge: number;
  capabilities: AppProjectWorktreeCapability[];
}

export interface RemoveProjectWorktreesInput {
  worktreeIds: string[];
  allow: 'nothing' | 'unmerged' | 'files';
  saveCopies?: boolean;
}

export interface AppProjectWorktreeRemoval {
  worktreeId: string;
  removed: boolean;
  savedTo?: string;
  error?: string;
}

export interface AppProjectWorktreeForgetResult {
  worktreeId: string;
  forgotten: boolean;
  path?: string;
  error?: string;
}

export interface AppProjectMergePreview {
  targetBranch: string;
  mainFolderDirtyFiles: string[];
  skippedHooks?: string[];
  items: {
    threadId: string;
    title: string;
    worktreeId: string;
    branch: string;
    commits: number;
    filesChanged: number;
    ready: boolean;
    finished?: boolean;
    finishing?: boolean;
    pullRequest?: { number: number; url: string; state: 'open' | 'merged' | 'closed' };
    blockedBy?: 'working' | 'uncommitted' | 'conflict' | 'main_dirty' | 'pull_request';
    conflictFiles?: string[];
    log?: { sha: string; subject: string }[];
  }[];
}

export interface AppProjectMergeResult {
  threadId: string;
  status: 'merged' | 'conflict' | 'blocked' | 'failed';
  conflictFiles?: string[];
  blockedBy?: string;
  error?: string;
  branchDeleted?: boolean;
}

export interface AppProjectFreeSpacePlan {
  freeBytes: number;
  low: boolean;
  groups: { kind: 'nothing' | 'unmerged' | 'files'; worktreeIds: string[]; bytes: number }[];
}

export type AppProjectScriptKind = 'setup' | 'cleanup';

export interface AppProjectScriptState {
  kind: AppProjectScriptKind;
  content: string;
  sha256?: string;
  approvedSha256?: string;
  approvedAt?: string;
  approvedContent?: string;
  status: 'none' | 'approved' | 'needs_review';
  path: string;
  changedAt?: string;
  changedBy?: { threadId: string; title: string };
}
