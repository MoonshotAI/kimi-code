
import type { ToolMedia } from '../client/types';
import type { ConversationFrame, ConversationTurnsPage } from '../conversation/types';
import type { RcDeviceList } from '../lib/rcDevicesApi';
import type { UiPreferenceOperation } from '@moonshot-ai/kimi-code-product/ui-preferences';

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

export type AppNoticePosition = 'top-center' | 'top-right' | 'bottom-center' | 'bottom-right';

export interface AppNoticeDetail {
  label: string;
  value: string;
}

export interface AppNoticeCopyLink {
  label: string;
  copiedLabel: string;
  url: string;
}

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

export interface ExternalSessionOwner {
  readonly clientIdentity: string;
  readonly clientDisplayName?: string;
  readonly pid: number;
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
  parentSessionId?: string;
  pullRequest?: { number: number; state: 'open' | 'closed' | 'merged'; url: string } | null;
  hostId?: string;
  externalOwner?: ExternalSessionOwner;
}

export type SessionActivity = 'idle' | 'turn' | 'background';

export type SessionsSort = 'updated_at_desc' | 'updated_at_asc' | 'created_at_desc';

export interface GitStatusEntry {
  branch: string;
  ahead: number;
  behind: number;
  entries: Record<string, string>;
  additions: number;
  deletions: number;
  pullRequest: { number: number; state: string; url: string } | null;
}

export interface GitStatusQuery {
  root?: string;
  paths?: string[];
  includePullRequest?: boolean;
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

export interface AppWorkspace {
  id: string;
  root: string;
  hostId?: string;
  name: string;
  kind: 'managed' | 'implicit';
  additionalDirs: string[];
  lastOpenedAt?: string;
  sessionCount: number;
}

export interface AppWorktree {
  path: string;
  name: string;
  head?: string;
  branch?: string;
  missing: boolean;
  managed: boolean;
}

export interface AppWorktreeListing {
  repoRoot: string;
  currentCheckoutRoot: string;
  bare: boolean;
  repoBranch?: string;
  repoHead?: string;
  worktrees: AppWorktree[];
}

export interface AppCreatedWorktree {
  worktree: AppWorktree;
  repoRoot: string;
  sourceRoot: string;
  cwd: string;
  cwdFallback: boolean;
  copiedFiles: string[];
  sourceDirty: boolean;
}

export interface AppWorktreeRemovalCheck {
  path: string;
  missing: boolean;
  branch?: string;
  uncommittedFiles: number;
  uniqueCommits: number;
  openSessionIds: string[];
  closedSessionCount: number;
  hasSubmodules?: boolean;
  locked?: boolean;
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

export interface PromptSubmission {
  promptId?: string;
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
  skills?: { name: string; path?: string; args?: string }[];
}

export interface PromptSubmitResult {
  promptId: string;
  userMessageId: string;
  origin?: unknown;
  status?: 'running' | 'queued' | 'failed';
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

export interface AppApprovalRequest {
  approvalId: string;
  sessionId: string;
  agentId?: string;
  turnId?: number;
  toolCallId: string;
  toolName: string;
  action: string;
  display: unknown;
}

export interface QuestionOption {
  id: string;
  label: string;
  description?: string;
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
}

export interface AppQuestionRequest {
  questionId: string;
  sessionId: string;
  agentId?: string;
  turnId?: number;
  toolCallId?: string;
  questions: QuestionItem[];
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

export interface AppAgentState {
  status: 'idle' | 'running' | 'ended';
  compacting: boolean;
  model?: string;
  thinking?: string;
  permissionMode?: 'manual' | 'yolo' | 'auto';
  planMode: boolean;
  specMode?: boolean;
  specGoal?: {
    phase: 'implementing' | 'verifying' | 'blocked' | 'complete';
    round: number;
  };
  swarmMode: boolean;
  helloWorldMode?: boolean;
  towerMode: boolean;
  planModeAvailable?: boolean;
  swarmModeAvailable?: boolean;
  towerModeAvailable?: boolean;
  goalModeAvailable?: boolean;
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

export type AppLocale = 'en' | 'zh';

export type AppGoalQueueMoveDirection = 'up' | 'down';

export interface AppUpcomingGoal {
  id: string;
  objective: string;
  createdAt: string;
  updatedAt: string;
}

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
      externalOwner?: ExternalSessionOwner | null;
      session?: AppSession;
    }
  | { type: 'sessionMetaUpdated'; sessionId: string; title?: string; lastPrompt?: string }
  | { type: 'approvalRequested'; sessionId: string; approval: AppApprovalRequest }
  | { type: 'questionRequested'; sessionId: string; question: AppQuestionRequest }
  | { type: 'interactionEnded'; sessionId: string; interactionId: string; kind: 'approval' | 'question'; outcome: InteractionOutcome; feedback?: string; selectedLabel?: string }
  | { type: 'interactionsReset'; sessionId: string }
  | { type: 'configChanged'; changedFields: string[]; config: AppConfig; warnings?: readonly { domain?: string; message: string }[] }
  | { type: 'pluginsChanged' }
  | { type: 'capabilityChanged'; capabilityId: string; install: AppCapabilityInstallProgress }
  | { type: 'hostsChanged'; hosts: AppHost[] }
  | { type: 'uiPreferencesChanged'; revision: number; changed: Record<string, unknown> }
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
}

export interface KimiEventHandlers {
  onEvent(event: AppEvent, meta: KimiEventMeta): void;
  onError(code: number, msg: string, fatal: boolean): void;
  onConnectionChange(connected: boolean): void;
  onConversation?(sessionId: string, agentId: string, frame: ConversationFrame): void;
  onConversationFailed?(sessionId: string, code: number, msg: string): void;
  onTaskList?(sessionId: string, agentId: string, tasks: readonly SessionTask[]): void;
  onTask?(sessionId: string, agentId: string, task: SessionTask): void;
  onAgentState?(sessionId: string, agentId: string, state: AppAgentState): void;
  onAgentUsage?(sessionId: string, agentId: string, usage: AppAgentUsage): void;
  onAgentGoal?(sessionId: string, agentId: string, goal: AppGoal | null): void;
  onAgentTodos?(sessionId: string, agentId: string, todos: readonly AppTodoItem[]): void;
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

export interface KimiEventConnection {
  subscribeConversation(sessionId: string, agentId: string): void;
  unsubscribeConversation(sessionId: string, agentIds?: string[]): void;
  watchTaskOutput(sessionId: string, agentId: string, taskId: string): void;
  unwatchTaskOutput(sessionId: string, agentId: string, taskId: string): void;
  stopTask(sessionId: string, agentId: string, taskId: string): Promise<TaskCommandResult>;
  backgroundTask(sessionId: string, agentId: string, taskId: string): Promise<TaskCommandResult>;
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
}

export interface AppProvider {
  id: string;
  displayName?: string;
  type: string;
  baseUrl?: string;
  defaultModel?: string;
  apiKeyEnv?: string;
  customHeaders?: Record<string, string>;
  env?: Record<string, string>;
  hasApiKey: boolean;
  status: 'connected' | 'error' | 'unconfigured';
  models?: string[];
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
  baseUrl?: string;
  maxInputSize?: number;
  maxOutputSize?: number;
  supportEfforts?: string[];
  defaultEffort?: string;
  offEffort?: string;
  adaptiveThinking?: boolean;
}

export interface AddProviderInput {
  id?: string;
  displayName?: string;
  type: string;
  apiKey?: string;
  apiKeyEnv?: string;
  customHeaders?: Record<string, string>;
  env?: Record<string, string>;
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
  apiKeyEnv?: string;
  customHeaders?: Record<string, string>;
  env?: Record<string, string>;
  baseUrl?: string;
  defaultModel?: string | null;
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

export interface AppToolsConfig {
  enabled?: string[];
  disabled?: string[];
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
    model?: string;
    defaultModel?: string;
    models?: Record<string, string>;
    force?: boolean;
    defaultEffort?: string;
  } | null;
  tools?: AppToolsConfig;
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
  promptOptimizer?: { timeoutMs?: number; effort?: string };
  advisor?: { enabled?: boolean; model?: string; effort?: string; timeoutMs?: number };
  github?: { token?: string };
  telemetry?: boolean;
  disableFeedbackSurvey?: boolean;
  raw?: Record<string, unknown>;
  warnings?: readonly { domain?: string; message: string }[];
}

export interface AppToolCatalogEntry {
  name: string;
  source: 'builtin' | 'skill' | 'mcp';
}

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

export interface AppCapabilityStatus {
  id: string;
  pluginId?: string;
  displayName: string;
  description: string;
  supported: boolean;
  state: AppCapabilityReadiness;
  version?: string;
  steps: AppCapabilityStep[];
  install: AppCapabilityInstallProgress;
}

export type AppPluginSource = 'local-path' | 'zip-url' | 'github';

export type AppPluginOrigin = 'marketplace' | 'custom' | 'unknown';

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
  hasErrors: boolean;
  managed?: boolean;
  source: AppPluginSource;
  originalSource?: string;
  origin: AppPluginOrigin;
  installedAt: string;
  catalogId?: string;
}

export interface AppPluginSkillInfo {
  name: string;
  displayName?: string;
  description?: string;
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

export interface AppPluginCapabilities {
  skills: AppPluginSkillInfo[];
  mcpServers: AppPluginMcpServerInfo[];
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
  billing?: string;
}

export interface AppSessionWarning {
  code: string;
  message: string;
  severity: 'info' | 'warning' | 'error';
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
    session_id?: string;
    client?: 'desktop' | 'web';
    upload_session?: boolean;
    upload_logs?: boolean;
  }
  | { kind: 'turn'; session_id: string; turn_id: string; reply_id: string; rating: 'up' | 'down'; client?: 'desktop' | 'web' };

export type UpdateFeedbackInput =
  | { kind: 'details'; reasons: string[]; content?: string; upload_session?: boolean }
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
  stage: 'experimental' | 'beta' | 'ga';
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
  createSession(input: { title?: string; cwd?: string; model?: string; workspaceId?: string; planMode?: boolean }): Promise<AppSession>;
  getSession(sessionId: string, options?: ReadRequestOptions): Promise<AppSession>;
  updateSession(sessionId: string, input: { title?: string; cwd?: string; model?: string; permissionMode?: string; planMode?: boolean; specMode?: boolean; swarmMode?: boolean; helloWorldMode?: boolean | { enabled: boolean; trigger?: 'manual' | 'task'; task?: string }; towerMode?: boolean; towerBase?: string; goalObjective?: string; goalControl?: 'pause' | 'resume' | 'cancel' | 'edit'; thinking?: string }): Promise<AppSession>;
  evaluateSessionRating(sessionId: string, turnId: string): Promise<AppSessionRatingOffer | null>;
  reportSessionRating(sessionId: string, report: AppSessionRatingReport): Promise<void>;
  createFeedback(input: CreateFeedbackInput): Promise<{ feedback_id: number }>;
  updateFeedback(feedbackId: number, input: UpdateFeedbackInput, sessionId?: string): Promise<{ feedback_id: number }>;
  uploadFeedbackAttachment(feedbackId: number, input: FeedbackAttachmentInput, signal?: AbortSignal): Promise<{ upload_id: number }>;
  uploadFeedbackSession(feedbackId: number, sessionId: string, signal?: AbortSignal, globalFeedback?: { hostId?: string }): Promise<{ upload_id: number }>;
  getTurnFileChanges(
    sessionId: string,
    turnNumber: number,
    options?: ReadRequestOptions,
  ): Promise<TurnFileHistoryChange[] | 'unrecorded'>;
  getTurnFileContent(
    sessionId: string,
    turnNumber: number,
    path: string,
    phase?: 'start' | 'end',
  ): Promise<TurnFileHistoryContent | null>;
  getSessionWarnings(sessionId: string, options?: ReadRequestOptions): Promise<AppSessionWarning[]>;
  archiveSession(sessionId: string): Promise<{ archived: true }>;
  restoreSession(sessionId: string): Promise<AppSession>;
  reloadSession(sessionId: string): Promise<AppSession>;
  takeoverSessionLock(sessionId: string): Promise<void>;
  deleteSession(sessionId: string): Promise<{ deleted: true }>;
  archiveSessions(ids: string[]): Promise<BatchSessionResponse>;
  restoreSessions(ids: string[]): Promise<BatchSessionResponse>;
  getAgentTurns(
    sessionId: string,
    agentId: string,
    input?: AgentTurnsQuery,
    options?: ReadRequestOptions,
  ): Promise<ConversationTurnsPage>;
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
  exportSession(
    sessionId: string,
    webLog?: string,
    options?: { desktop?: boolean },
  ): Promise<{ blob: Blob; fileName: string }>;
  submitPrompt(sessionId: string, input: PromptSubmission): Promise<PromptSubmitResult>;
  steerPrompt(sessionId: string, input: PromptSubmission): Promise<PromptSubmitResult>;
  steerPrompts(sessionId: string, promptIds: string[]): Promise<{ steered: boolean; promptIds: string[] }>;
  abortPrompt(sessionId: string, promptId: string): Promise<{ aborted: boolean }>;
  cancelSession(sessionId: string, options?: { agentId?: string; includeBackground?: boolean }): Promise<{ cancelled: boolean }>;
  compactSession(sessionId: string, instruction?: string): Promise<void>;
  undoSession(sessionId: string, turnId: string, agentId?: string): Promise<readonly string[]>;
  generateSessionTitle(
    sessionId: string,
    input?: { force?: boolean; source?: 'user_prompts' | 'first_turn' | 'digest' },
  ): Promise<string | null>;
  forkSession(sessionId: string, input?: { title?: string; turnIndex?: number }): Promise<AppSession>;
  startBtw(sessionId: string): Promise<{ agentId: string }>;
  closeAgent(sessionId: string, agentId: string): Promise<{ closed: true }>;
  predictNextPrompt(sessionId: string, input: { predictionId: string; expectedTurnId: number }): Promise<string | null>;
  cancelPromptPrediction(sessionId: string, predictionId: string, reason?: PromptPredictionCancelReason): Promise<boolean>;
  respondApproval(sessionId: string, approvalId: string, response: ApprovalResponse): Promise<InteractionRespondResult>;
  respondQuestion(sessionId: string, questionId: string, response: QuestionResponse): Promise<InteractionRespondResult>;
  dismissQuestion(sessionId: string, questionId: string): Promise<InteractionRespondResult>;
  listToolCatalog(): Promise<AppToolCatalogEntry[]>;
  listSkills(sessionId: string, options?: ReadRequestOptions): Promise<AppSkill[]>;
  listSkillsForWorkspace(workspaceId: string, options?: ReadRequestOptions): Promise<AppSkill[]>;
  activateSkill(sessionId: string, skillName: string, args?: string, attachments?: AppSkillAttachment[], options?: AppSkillActivationOptions): Promise<{ activated: true; skillName: string }>;
  listCapabilities(): Promise<AppCapabilityStatus[]>;
  getCapability(capabilityId: string): Promise<AppCapabilityStatus>;
  installCapability(capabilityId: string, options?: AppCapabilityInstallOptions): Promise<AppCapabilityStatus>;
  requestCapabilityPermissions(capabilityId: string): Promise<AppCapabilityStatus>;
  listPlugins(): Promise<AppPluginSummary[]>;
  getPluginInfo(pluginId: string, locale?: string): Promise<AppPluginCapabilities>;
  previewPlugin(input: { marketplaceId: string; expectedVersion?: string; expectedSha256?: string; locale?: string }): Promise<AppPluginCapabilities>;
  listPluginMarketplace(): Promise<AppPluginMarketplaceEntry[]>;
  installPlugin(input: string | { marketplaceId: string; expectedVersion?: string; expectedSha256?: string }): Promise<AppPluginSummary>;
  setPluginEnabled(pluginId: string, enabled: boolean): Promise<{ ok: true }>;
  removePlugin(pluginId: string): Promise<{ ok: true }>;
  getMcpAuthStatuses(options?: { cwd?: string }): Promise<AppMcpAuthStatus[]>;
  inspectMcpAuthStatuses(locators: AppMcpServerLocator[], options?: { cwd?: string }): Promise<AppMcpAuthStatus[]>;
  beginMcpAuth(locator: AppMcpServerLocator, options?: { cwd?: string }): Promise<AppMcpAuthBeginResult>;
  completeMcpAuth(input: { flowId: string; timeoutMs?: number; signal?: AbortSignal }): Promise<null>;
  cancelMcpAuth(flowId: string): Promise<null>;
  resetMcpAuth(locator: AppMcpServerLocator, options?: { cwd?: string }): Promise<null>;
  listDirectory(sessionId: string, input: { path?: string; depth?: number; includeGitStatus?: boolean; showHidden?: boolean; allowIgnoredGlobs?: string[]; allowExternalSymlinks?: boolean }): Promise<{ items: FsEntry[]; childrenByPath?: Record<string, FsEntry[]>; truncated: boolean }>;
  listWorkspaceDirectory(workspace: string, input: { path?: string; depth?: number; showHidden?: boolean; allowIgnoredGlobs?: string[]; allowExternalSymlinks?: boolean }): Promise<{ items: FsEntry[]; childrenByPath?: Record<string, FsEntry[]>; truncated: boolean }>;
  readFile(sessionId: string, input: { path: string; offset?: number; length?: number; allowExternalSymlinks?: boolean }): Promise<{ path: string; content: string; encoding: 'utf-8' | 'base64'; size: number; truncated: boolean; etag: string; mime: string; languageId?: string; lineCount?: number; isBinary: boolean }>;
  searchFiles(workspace: string, input: { query: string; limit?: number }, opts?: { signal?: AbortSignal }): Promise<{ items: Array<{ path: string; name: string; kind: FsKind; score: number; matchPositions: number[] }>; truncated: boolean }>;
  suggestFiles(workspace: string, input: { query: string; limit?: number; showHidden?: boolean }, opts?: { signal?: AbortSignal }): Promise<{ items: Array<{ path: string; name: string; kind: FsKind; score: number; matchPositions: number[] }>; truncated: boolean }>;
  suggestFilesAtRoots(roots: readonly string[], input: { query: string; limit?: number; showHidden?: boolean }, opts?: { signal?: AbortSignal }): Promise<{ items: Array<{ path: string; name: string; kind: FsKind; score: number; matchPositions: number[] }>; truncated: boolean }>;
  grepFiles(sessionId: string, input: { pattern: string; regex?: boolean; caseSensitive?: boolean }): Promise<{ files: Array<{ path: string; matches: Array<{ line: number; col: number; text: string; before: string[]; after: string[] }> }>; filesScanned: number; truncated: boolean; elapsedMs: number }>;
  getGitStatus(sessionId: string, input?: GitStatusQuery, options?: ReadRequestOptions): Promise<GitStatusEntry>;
  getPullRequest(sessionId: string, input?: { root?: string }, options?: ReadRequestOptions): Promise<GitStatusEntry['pullRequest']>;
  getGitStatusBatch(sessionId: string, input: { roots: string[]; includePullRequest?: boolean }, options?: ReadRequestOptions): Promise<GitStatusBatchResult>;
  getPullRequestBatch(sessionId: string, input: { roots: string[] }, options?: ReadRequestOptions): Promise<PullRequestBatchResult>;
  getFileDiff(sessionId: string, path: string, input?: { root?: string }, options?: ReadRequestOptions): Promise<{ path: string; diff: string; truncated: boolean }>;
  getFileDownloadUrl(sessionId: string, path: string, opts?: { allowExternalSymlinks?: boolean }): string;
  downloadSessionFile(sessionId: string, path: string, opts?: { prefixBytes?: number; allowExternalSymlinks?: boolean }): Promise<Blob>;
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
  listWorktrees(workspaceId: string): Promise<AppWorktreeListing>;
  createWorktree(
    workspaceId: string,
    input: { name?: string; base?: string; branch?: string },
  ): Promise<AppCreatedWorktree>;
  inspectWorktreeRemoval(
    workspaceId: string,
    input: { path: string; deleteBranch?: boolean; excludeSessionId?: string },
  ): Promise<AppWorktreeRemovalCheck>;
  removeWorktree(
    workspaceId: string,
    input: {
      path: string;
      deleteBranch?: boolean;
      excludeSessionId?: string;
      discard: 'all' | { uncommittedFiles: number; uniqueCommits: number };
      force?: boolean;
    },
  ): Promise<{ deleted: true }>;
  moveSession(sessionId: string, workDir: string): Promise<AppSession>;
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
  refreshProvider(id: string): Promise<ProviderRefreshResult>;
  refreshAllProviders(): Promise<ProviderRefreshResult>;
  refreshOAuthProviderModels(): Promise<ProviderRefreshResult>;
  listCatalogProviders(): Promise<AppCatalogProvider[]>;
  getCatalogProvider(catalogId: string): Promise<AppCatalogProvider>;
  importCatalogProvider(input: ImportCatalogProviderInput): Promise<ImportCatalogProviderResult>;
  importCustomRegistry(input: ImportCustomRegistryInput): Promise<ImportCustomRegistryResult>;

  uploadFile(input: { file: Blob; name?: string; hostId?: string; onProgress?: (loaded: number, total: number) => void; signal?: AbortSignal }): Promise<{ id: string; name: string; mediaType: string; size: number }>;
  getFileUrl(fileId: string): string;
  getFileBlob(fileId: string, options?: MediaBlobOptions): Promise<Blob>;
  getSessionMediaUrl(sessionId: string, fileId: string): string;
  getSessionMediaBlob(sessionId: string, fileId: string, options?: MediaBlobOptions): Promise<Blob>;

  readHostFileContent(path: string): Promise<{ path: string; content: string; encoding: 'utf-8' | 'base64'; mime: string; isBinary: boolean; size: number }>;
  downloadHostFile(path: string, opts?: { prefixBytes?: number }): Promise<Blob>;

  getConfig(): Promise<AppConfig>;
  setConfig(patch: Partial<AppConfig>): Promise<AppConfig>;
  readHostTextFile(path: string): Promise<EditableTextFile>;
  writeHostTextFile(
    path: string,
    content: string,
    revision: string | null,
  ): Promise<{ revision: string }>;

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
  getOAuthRegion(): Promise<OAuthRegion | null>;
  getClientConfig(name: string, options?: ReadRequestOptions): Promise<unknown>;

  getUiPreferences(): Promise<AppUiPreferences>;
  patchUiPreferences(
    ops: readonly UiPreferenceOperation[],
    clientId: string,
  ): Promise<{ revision: number; changed: Record<string, unknown> }>;
  importUiPreferences(
    values: Readonly<Record<string, unknown>>,
    clientId: string,
  ): Promise<{ revision: number; imported: string[]; skipped: string[] }>;
  getSessionSpec(sessionId: string): Promise<AppSpecStatus>;
  resumeSessionSpec(sessionId: string): Promise<AppSpecStatus>;
  getSessionTowerStatus(sessionId: string): Promise<AppTowerStatus>;
  getSessionGoalQueue(sessionId: string): Promise<AppUpcomingGoal[]>;
  appendSessionGoalQueueItem(sessionId: string, objective: string): Promise<AppUpcomingGoal[]>;
  updateSessionGoalQueueItem(
    sessionId: string,
    goalId: string,
    objective: string,
  ): Promise<AppUpcomingGoal[]>;
  removeSessionGoalQueueItem(sessionId: string, goalId: string): Promise<AppUpcomingGoal[]>;
  moveSessionGoalQueueItem(
    sessionId: string,
    goalId: string,
    direction: AppGoalQueueMoveDirection,
  ): Promise<AppUpcomingGoal[]>;
  restoreSessionGoalQueueItem(
    sessionId: string,
    goal: AppUpcomingGoal,
  ): Promise<AppUpcomingGoal[]>;
  getEngineLocale(): Promise<AppLocale>;
  setEngineLocale(locale: AppLocale): Promise<AppLocale>;
  getSessionHelloWorld(sessionId: string): Promise<AppHelloWorldStatus>;
  advanceSessionHelloWorld(
    sessionId: string,
    stage: AppHelloWorldStage | 'next',
  ): Promise<AppHelloWorldStatus>;
  waiveSessionHelloWorld(
    sessionId: string,
    item: AppHelloWorldRunItemId,
  ): Promise<AppHelloWorldStatus>;
  clearPlan(sessionId: string): Promise<{ cleared: true }>;
  initSession(sessionId: string): Promise<{ initialized: true }>;
  exportSessionMarkdown(sessionId: string): Promise<{ markdown: string; filename: string }>;
  optimizePrompt(
    sessionId: string,
    input: { text: string; recentTurns?: string[]; timeoutMs?: number; thinking?: string },
  ): Promise<{ prompt: string }>;
  listSessionOperations(sessionId: string, limit?: number): Promise<AppOperationRecord[]>;
  undoSessionOperation(sessionId: string): Promise<AppOperationRecord>;
  redoSessionOperation(sessionId: string): Promise<AppOperationRecord>;
  restoreSessionOperation(sessionId: string, targetId: string): Promise<AppOperationRecord>;
  listPluginCommands(): Promise<AppPluginCommand[]>;
  activatePluginCommand(
    sessionId: string,
    input: { pluginId: string; commandName: string; args?: string },
  ): Promise<{ activated: true }>;
  listImportCandidates(): Promise<AppImportCandidatesResult>;
  importSessions(input?: { sessionIds?: string[]; days?: number }): Promise<AppImportSessionsReport>;
  addWorkspaceDir(
    workspaceId: string,
    input: { path: string; persist?: boolean },
  ): Promise<AppAddDirResult>;

  listMcpServers(cwd?: string): Promise<AppMcpManagedServer[]>;
  getMcpServer(name: string, cwd?: string): Promise<AppMcpManagedServer>;
  addMcpServer(input: AppMcpServerCreateInput, cwd?: string): Promise<AppMcpManagedServer>;
  updateMcpServer(
    name: string,
    input: AppMcpServerUpdateInput,
    cwd?: string,
  ): Promise<AppMcpManagedServer>;
  removeMcpServer(name: string, cwd?: string): Promise<{ removed: boolean }>;
  testMcpServer(input: {
    name?: string;
    server?: AppMcpServerCreateInput;
    cwd?: string;
  }): Promise<AppMcpServerTestResult>;
  inspectMcpServers(input?: {
    targets?: AppMcpServerLocator[];
    cwd?: string;
  }): Promise<AppMcpServerInspection[]>;

  listCronTasks(sessionId: string): Promise<AppCronTask[]>;
  createCronTask(
    sessionId: string,
    input: { cron: string; prompt: string; recurring?: boolean },
  ): Promise<AppCronTask>;
  deleteCronTask(sessionId: string, taskId: string): Promise<{ deleted: boolean }>;

  getSuperAgentStatus(): Promise<AppSuperAgentStatus>;
  getSuperAgentHealth(): Promise<AppSuperAgentHealth>;
  listSuperAgentTickets(input?: {
    state?: string;
    action?: string;
    attentionOnly?: boolean;
    limit?: number;
  }): Promise<AppSuperAgentTicket[]>;
  getSuperAgentTicket(id: string): Promise<AppSuperAgentTicket>;
  runSuperAgentTicketAction(
    id: string,
    action: 'stop' | 'retry' | 'resume' | 'answer',
    body?: { answer?: string; attention_id?: string },
  ): Promise<{ applied: boolean }>;
  getSuperAgentPolicy(): Promise<AppSuperAgentPolicy>;
  updateSuperAgentPolicy(policy: Record<string, unknown>): Promise<AppSuperAgentPolicy>;
  resetSuperAgentPolicy(): Promise<AppSuperAgentPolicy>;
  listSuperAgentEvaluations(input?: {
    decision?: string;
    limit?: number;
  }): Promise<AppSuperAgentEvaluation[]>;
  pauseSuperAgent(): Promise<{ paused: boolean }>;
  resumeSuperAgent(): Promise<{ paused: boolean }>;
  listSuperAgentSources(): Promise<AppSuperAgentSource[]>;
  pollSuperAgentSource(id: string): Promise<Record<string, unknown>>;
  connectSuperAgentEvents?(handlers: SuperAgentSocketHandlers): SuperAgentSocketConnection;
}

export type AppSpecStage = 'specify' | 'plan' | 'tasks' | 'implement';

export interface AppSpecData {
  id: string;
  dir: string;
  files: Record<string, string>;
  progress: string;
  missing: Array<'requirements.md' | 'design.md' | 'tasks.md'>;
  complete: boolean;
  stage: AppSpecStage;
}

export interface AppSpecRun {
  phase: 'implementing' | 'verifying' | 'complete' | 'blocked' | 'cancelled';
  round: number;
  blockedKind?:
    | 'budget'
    | 'verifier_error'
    | 'contract_tamper'
    | 'spec_defect'
    | 'impossible'
    | 'other';
  blockedReason?: string;
  lastVerdict?: { ok: boolean; reason: string; missing: string[] };
}

export interface AppSpecStatus {
  active: boolean;
  spec: AppSpecData | null;
  run?: AppSpecRun | null;
}

export interface AppTowerStatus {
  status: string;
}

export type AppHelloWorldStage =
  | 'requirements'
  | 'design'
  | 'implement'
  | 'test'
  | 'review'
  | 'docs'
  | 'deliver';

export type AppHelloWorldRunItemId =
  | 'requirements-approved'
  | 'design-written'
  | 'tasks-complete'
  | 'tests-green'
  | 'review-done'
  | 'docs-updated'
  | 'changeset-ready';

export interface AppHelloWorldRunState {
  stage: AppHelloWorldStage;
  task?: string;
  items: Array<{ id: AppHelloWorldRunItemId; done: boolean; evidence?: string }>;
  waivers: AppHelloWorldRunItemId[];
}

export interface AppHelloWorldStatus {
  active: boolean;
  run: AppHelloWorldRunState | null;
}

export interface AppOperationRecord {
  version: number;
  id: string;
  parents: string[];
  beforeViewId?: string;
  viewId: string;
  kind: 'capture' | 'undo' | 'redo' | 'restore';
  targetId?: string;
  at: string;
  description: string;
  nonce: string;
  origin?: {
    sessionId?: string;
    agentId?: string;
    turnId?: number;
    toolCallId?: string;
    toolName?: string;
  };
}

export interface AppPluginCommand {
  pluginId: string;
  name: string;
  description: string;
}

export interface AppImportCandidate {
  sessionId: string;
  source: 'claude-code' | 'codex';
  sourceId: string;
  path: string;
  cwd: string;
  modifiedAt: number;
}

export interface AppImportCandidatesResult {
  candidates: AppImportCandidate[];
  alreadyImported: number;
  missingFolder: number;
}

export interface AppImportSessionsReport {
  imported: string[];
  alreadyImported: number;
  missingFolder: number;
  inUse: number;
  empty: number;
  unsupported: number;
  failed: Array<{ path: string; message: string }>;
}

export interface AppAddDirResult {
  projectRoot: string;
  configPath: string;
  additionalDirs: string[];
  persisted: boolean;
}

export type AppMcpServerUpdateInput =
  | {
      transport: 'stdio';
      command: string;
      args?: string[];
      env?: Record<string, string>;
      cwd?: string;
    }
  | {
      transport: 'http';
      url: string;
      headers?: Record<string, string>;
    }
  | {
      transport: 'sse';
      url: string;
      headers?: Record<string, string>;
    };

export type AppMcpServerCreateInput = AppMcpServerUpdateInput & { name: string };

export interface AppMcpManagedServer {
  name: string;
  config: Record<string, unknown>;
  source: 'global' | 'plugin' | 'caller';
  origin: string;
  mutable: boolean;
  plugin?: { id: string; name: string };
}

export interface AppMcpServerTestResult {
  success: boolean;
  output: string;
}

export interface AppMcpServerInspection {
  serverId: string;
  locator: AppMcpServerLocator;
  runtimeName: string;
  canonicalUrl?: string;
  origin: 'global' | 'plugin' | 'caller';
  config: Record<string, unknown>;
  enabled: boolean;
  editable: boolean;
  authStatus: AppMcpAuthState;
  checkedAt?: number;
  error?: string;
}

export interface AppCronTask {
  id: string;
  cron: string;
  humanSchedule?: string;
  prompt: string;
  createdAt: number;
  recurring?: boolean;
  lastFiredAt?: number;
  nextFireAt?: number | null;
}

export interface AppSuperAgentStatus {
  workspace_id: string;
  started: boolean;
  paused: boolean;
  policy_version: string;
  accept_mode: 'off' | 'observe' | 'auto';
  setup: {
    ready: boolean;
    problems: Array<{ code: string; detail: string; setting: string }>;
  };
  tickets: {
    open: number;
    ended: number;
    attention: number;
    review: number;
    working: number;
    idle: number;
  };
  evaluations: number;
  effects: number;
  sources: number;
  health: { ok: boolean; errors: number };
  last_event_seq: number;
  updated_at: number;
  last_error?: string;
}

export interface AppSuperAgentHealth {
  ok: boolean;
  entries: Array<{ key: string; state: 'ready' | 'error'; detail: string; at: number }>;
}

export interface AppSuperAgentTicket {
  id: string;
  title: string;
  scope: string;
  stage: 'ended' | 'person' | 'working' | 'idle';
  action?: string;
  created_at: number;
  updated_at: number;
  mandate: Record<string, unknown>;
  assignment?: { id: string; worker_session_id: string; state: string; started_at?: number; ended_at?: number };
  latest_report?: { state: string; summary: string; question?: string; at: number };
  attention?: { id: string; question: string; since: number; status: string; answer?: string };
  delivery_error?: string;
  ended?: { at: number; outcome: string; reason: string };
}

export interface AppSuperAgentPolicy {
  version: string;
  accept_mode: 'off' | 'observe' | 'auto';
  rules: Array<{ id: string; name: string; enabled: boolean; instruction: string }>;
  sources: Record<string, unknown>;
}

export interface AppSuperAgentSource {
  id: string;
  kind: string;
  enabled: boolean;
  failures: number;
  last_polled_at?: number;
  last_error?: string;
  cursor?: Record<string, unknown>;
}

export interface AppSuperAgentEvaluation {
  id: string;
  thread_key: string;
  trigger_ids: string[];
  state: 'queued' | 'running' | 'decided';
  decision?: {
    kind: string;
    reason: string;
    would_accept?: boolean;
    title?: string;
    scope?: string;
    rules?: string[];
  };
  [key: string]: unknown;
}

export interface AppSuperAgentAttentionEvent {
  attention_id: string;
  ticket_id: string;
  title: string;
  question: string;
}

export interface AppSuperAgentSnapshot {
  generated_at: number;
  status: AppSuperAgentStatus;
  policy: { version: string; accept_mode: AppSuperAgentStatus['accept_mode'] };
  tickets: Array<{
    id: string;
    title: string;
    stage: AppSuperAgentTicket['stage'];
    action?: string;
    worker_session_id?: string;
    attention_id?: string;
    attention_question?: string;
  }>;
  sources: Array<{ id: string; state: 'ready' | 'error' | 'disabled'; failures: number }>;
  health: AppSuperAgentHealth;
}

export interface SuperAgentSocketHandlers {
  onSnapshot?(snapshot: AppSuperAgentSnapshot): void;
  onAttention?(attention: AppSuperAgentAttentionEvent): void;
  onUnavailable?(code: number): void;
  onError?(error: unknown): void;
}

export interface SuperAgentSocketConnection {
  close(): void;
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
  | {
      readonly kind: 'error';
      readonly message: string;
      readonly status?: number;
      readonly errorCode?: string;
    };

export type ManagedWorkspaceSwitchResult =
  | {
      readonly kind: 'ok';
      readonly provider: string;
      readonly target: ManagedWorkspaceTarget;
      readonly warning?: string;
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
