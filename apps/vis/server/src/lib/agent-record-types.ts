import type { ContentPart, Message, ToolCall } from '@moonshot-ai/core/llm/message';
import type { TokenUsage } from '@moonshot-ai/core/llm/usage';

export interface CronTask {
  readonly id: string;
  readonly cron: string;
  readonly prompt: string;
  readonly createdAt: number;
  readonly recurring?: boolean;
  readonly lastFiredAt?: number;
  readonly tags?: Readonly<Record<string, string>>;
}

export type BackgroundTaskStatus = 'running' | 'completed' | 'failed' | 'timed_out' | 'killed' | 'lost';

interface BackgroundTaskInfoBase {
  readonly taskId: string;
  readonly description: string;
  readonly status: BackgroundTaskStatus;
  readonly detached?: boolean;
  readonly startedAt: number;
  readonly endedAt: number | null;
  readonly stopReason?: string;
  readonly terminalNotificationSuppressed?: boolean;
  readonly resumeReminded?: boolean;
  readonly timeoutMs?: number;
}

export interface ProcessBackgroundTaskInfo extends BackgroundTaskInfoBase {
  readonly kind: 'process';
  readonly command: string;
  readonly pid: number;
  readonly exitCode: number | null;
  readonly outputMayGrow?: boolean;
  readonly stopCode?: string;
  readonly parentToolCallId?: string;
}

export interface AgentBackgroundTaskInfo extends BackgroundTaskInfoBase {
  readonly kind: 'agent';
  readonly agentId?: string;
  readonly subagentType?: string;
  readonly parentToolCallId?: string;
  readonly model?: string;
  readonly thinkingEffort?: string;
  readonly stopCode?: string;
}

export interface QuestionBackgroundTaskInfo extends BackgroundTaskInfoBase {
  readonly kind: 'question';
  readonly questionCount: number;
  readonly toolCallId?: string;
}

export type BackgroundTaskInfo = ProcessBackgroundTaskInfo | AgentBackgroundTaskInfo | QuestionBackgroundTaskInfo;

export type { ContentPart, Message, TokenUsage, ToolCall };
export type { ContentPart as CoreContentPart } from '@moonshot-ai/core/llm/message';

export type PermissionMode = 'manual' | 'yolo' | 'auto';

export interface PromptOrigin {
  readonly kind: string;
  readonly [key: string]: unknown;
}

export type ContextMessage = Message & {
  readonly origin?: PromptOrigin;
  readonly id?: string;
  readonly isError?: boolean;
  readonly note?: string;
  readonly partial?: boolean;
};

export type LoopRecordedEvent =
  | { readonly type: 'step.begin'; readonly uuid: string; readonly turnId: string; readonly step: number; readonly [key: string]: string | number | boolean | null | undefined }
  | {
      readonly type: 'step.end';
      readonly uuid: string;
      readonly turnId: string;
      readonly step: number;
      readonly finishReason?: string;
      readonly providerFinishReason?: string;
      readonly rawFinishReason?: string;
      readonly usage?: TokenUsage;
      readonly llmFirstTokenLatencyMs?: number;
      readonly llmStreamDurationMs?: number;
      readonly llmRequestBuildMs?: number;
      readonly llmServerFirstTokenMs?: number;
      readonly llmServerDecodeMs?: number;
      readonly llmClientConsumeMs?: number;
      readonly llmClientBlockedMs?: number;
      readonly [key: string]: unknown;
    }
  | {
      readonly type: 'content.part';
      readonly uuid: string;
      readonly turnId: string;
      readonly step: number;
      readonly stepUuid: string;
      readonly block?: number;
      readonly part: ContentPart;
      readonly startedAt?: number;
      readonly durationMs?: number;
      readonly [key: string]: unknown;
    }
  | {
      readonly type: 'tool.call';
      readonly uuid: string;
      readonly turnId: string;
      readonly step: number;
      readonly stepUuid: string;
      readonly toolCallId: string;
      readonly name: string;
      readonly args?: unknown;
      readonly display?: unknown;
      readonly [key: string]: unknown;
    }
  | {
      readonly type: 'tool.result';
      readonly parentUuid?: string;
      readonly toolCallId: string;
      readonly result: {
        readonly output: string | ContentPart[];
        readonly isError?: boolean;
        readonly note?: string;
        readonly message?: string;
        readonly [key: string]: unknown;
      };
      readonly [key: string]: unknown;
    };

export interface ExportSessionManifest {
  readonly sessionId?: string;
  readonly workspaceDir?: string;
  readonly kimiCodeVersion?: string;
  readonly wireProtocolVersion?: string;
  readonly os?: string;
  readonly nodejsVersion?: string;
  readonly installSource?: string;
  readonly sessionFirstActivity?: string;
  readonly sessionLastActivity?: string;
  readonly exportedAt?: string;
  readonly desktopLogPath?: string;
  readonly webLogPath?: string;
  readonly desktopVersion?: string;
  readonly shellEnv?: unknown;
  readonly [key: string]: unknown;
}

export type DiagnosticRecord<T extends string> = {
  readonly type: T;
  readonly time?: number;
  readonly agentId?: string;
  readonly event?: LoopRecordedEvent;
  readonly message?: ContextMessage;
  readonly input?: ContentPart[];
  readonly content?: ContentPart[];
  readonly protocol_version?: string;
  readonly created_at?: number;
  readonly agentsMdFiles?: Readonly<Record<string, string>> | null;
  readonly skillsHash?: string | null;
  readonly subagentNames?: readonly string[] | null;
  readonly models?: Readonly<Record<string, unknown>>;
  readonly activeToolNames?: readonly string[];
  readonly names?: readonly string[];
  readonly authorization?: readonly unknown[];
  readonly callDecisions?: Readonly<Record<string, unknown>>;
  readonly toolName?: string;
  readonly toolCallId?: string;
  readonly decision?: string;
  readonly scope?: string;
  readonly result?: {
    readonly decision?: string;
    readonly scope?: string;
    readonly selectedLabel?: string;
    readonly feedback?: string;
    readonly [key: string]: unknown;
  };
  readonly sessionApprovalRule?: string;
  readonly selectedLabel?: string;
  readonly feedback?: string;
  readonly serverName?: string;
  readonly transport?: string;
  readonly error?: string;
  readonly enabledNames?: readonly string[];
  readonly collisions?: readonly string[];
  readonly added?: readonly string[];
  readonly removed?: readonly string[];
  readonly stopReason?: string;
  readonly durationMs?: number;
  readonly info?: BackgroundTaskInfo;
  readonly name?: string;
  readonly key?: string;
  readonly value?: unknown;
  readonly risk?: string;
  readonly action?: string;
  readonly turnId?: number;
  readonly step?: number;
  readonly source?: string;
  readonly instruction?: string;
  readonly kind?: string;
  readonly thinkingKeep?: string | number;
  readonly droppedCount?: number;
  readonly resolution?: string;
  readonly promptId?: string;
  readonly keys?: readonly string[];
  readonly swarmIndex?: number;
  readonly subagentId?: string;
  readonly subagentName?: string;
  readonly resultSummary?: string;
  readonly environmentId?: string;
  readonly cwd?: string;
  readonly path?: string;
  readonly version?: number;
  readonly length?: number;
  readonly projection?: string;
  readonly provider?: string;
  readonly temperature?: number;
  readonly topP?: number;
  readonly maxTokens?: number;
  readonly reasoningEffort?: string;
  readonly maxOutputTokens?: number;
  readonly continuation?: string;
  readonly nextAttempt?: number;
  readonly maxAttempts?: number;
  readonly errorName?: string;
  readonly errorMessage?: string;
  readonly bytes?: number;
  readonly toolsHash?: string;
  readonly systemPromptHash?: string;
  readonly turnStep?: string;
  readonly attempt?: number;
  readonly messageCount?: number;
  readonly betaApi?: string | number | boolean;
  readonly protocol?: string;
  readonly modelPool?: { readonly models: Readonly<Record<string, unknown>> } | null;
  readonly origin?: PromptOrigin;
  readonly summary?: unknown;
  readonly contextSummary?: string;
  readonly compactedCount?: number;
  readonly count?: number;
  readonly keptUserMessageCount?: number;
  readonly legacyTail?: boolean;
  readonly tokensBefore?: number;
  readonly tokensAfter?: number;
  readonly tokenCount?: number;
  readonly tokens?: number;
  readonly usageScope?: 'session' | 'turn' | 'prediction';
  readonly usage?: TokenUsage;
  readonly model?: string;
  readonly environmentDisclosure?: { readonly cwd: string };
  readonly modelAlias?: string;
  readonly profileName?: string;
  readonly thinkingEffort?: string;
  readonly thinkingLevel?: string;
  readonly systemPrompt?: string;
  readonly mode?: PermissionMode;
  readonly id?: string;
  readonly cutoff?: number;
  readonly goalId?: string;
  readonly objective?: string;
  readonly completionCriterion?: string;
  readonly status?: string;
  readonly actor?: string;
  readonly reason?: string;
  readonly tokensUsed?: number;
  readonly turnsUsed?: number;
  readonly wallClockMs?: number;
  readonly trigger?: string;
  readonly tools?: ReadonlyArray<{ readonly name: string; readonly [key: string]: unknown }>;
  readonly hash?: string;
  readonly task?: CronTask;
  readonly ids?: unknown;
  readonly lastFiredAt?: unknown;
  readonly [key: string]: unknown;
};

export type KnownRecordType =
  | 'metadata'
  | 'auto_review.ancestry_recorded'
  | 'auto_review.decision'
  | 'changeNotifier.snapshot'
  | 'config.update'
  | 'context.append_loop_event'
  | 'context.append_message'
  | 'context.apply_compaction'
  | 'context.clear'
  | 'context.undo'
  | 'cron.add'
  | 'cron.cursor'
  | 'cron.delete'
  | 'file_history.checkpoint'
  | 'file_history.tracked'
  | 'forked'
  | 'full_compaction.begin'
  | 'full_compaction.cancel'
  | 'full_compaction.complete'
  | 'goal.clear'
  | 'goal.create'
  | 'goal.update'
  | 'interaction.request'
  | 'interaction.resolved'
  | 'interruptionReminder.recorded'
  | 'interruptionReminder.requested'
  | 'llm.request'
  | 'llm.tools_snapshot'
  | 'mcp.server_failed'
  | 'mcp.server_failure_resolved'
  | 'mcp.tools_discovered'
  | 'tool_select.initialized'
  | 'tool_select.tools_changed'
  | 'permission.record_approval_result'
  | 'permission.set_mode'
  | 'plan_mode.cancel'
  | 'plan_mode.enter'
  | 'plan_mode.exit'
  | 'plan.revision'
  | 'plugin.session_start'
  | 'profile.bind'
  | 'prompt.aborted'
  | 'prompt.accepted'
  | 'prompt.completed'
  | 'prompt.steered'
  | 'environment.set_binding'
  | 'subagent.cancelled'
  | 'subagent.completed'
  | 'subagent.failed'
  | 'subagent.spawned'
  | 'subagent.started'
  | 'swarm_mode.enter'
  | 'swarm_mode.exit'
  | 'task.started'
  | 'task.terminated'
  | 'task.waitDelivered'
  | 'token_counting.measured'
  | 'token_counting.rebased'
  | 'token_counting.truncated'
  | 'token_counting.turn_recorded'
  | 'tools.register_user_tool'
  | 'tools.reset_active_tools'
  | 'tools.set_active_tools'
  | 'tools.settled'
  | 'tools.unregister_user_tool'
  | 'tools.update_store'
  | 'tower_mode.enter'
  | 'tower_mode.exit'
  | 'turn.cancel'
  | 'turn.ended'
  | 'turn.prompt'
  | 'turn.steer'
  | 'turn.step.interrupted'
  | 'turn.step.retrying'
  | 'usage.record'
  | 'context.update_token_count'
  | 'micro_compaction.apply'
  | 'staleGuard.recorded'
  | 'staleGuard.cleared';

export type AgentRecord = {
  [K in KnownRecordType]:
    K extends 'context.append_loop_event'
      ? DiagnosticRecord<K> & { readonly event: LoopRecordedEvent }
      : K extends 'turn.prompt' | 'turn.steer'
        ? DiagnosticRecord<K> & { readonly input: ContentPart[]; readonly origin: PromptOrigin }
        : K extends 'usage.record'
          ? DiagnosticRecord<K> & { readonly usage: TokenUsage }
          : K extends 'tools.settled' | 'llm.tools_snapshot' | 'mcp.tools_discovered' | 'tool_select.initialized' | 'tool_select.tools_changed'
            ? DiagnosticRecord<K> & {
                readonly tools: ReadonlyArray<{ readonly name: string; readonly [key: string]: unknown }>;
                readonly hash: string;
              } & (K extends 'mcp.tools_discovered'
                ? { readonly enabledNames: readonly string[] }
                : K extends 'tool_select.tools_changed'
                  ? { readonly added: readonly string[]; readonly removed: readonly string[] }
                  : unknown)
            : K extends 'cron.add'
              ? DiagnosticRecord<K> & { readonly task: CronTask }
              : K extends 'cron.delete'
                ? DiagnosticRecord<K> & { readonly ids: string[] }
                : K extends 'cron.cursor'
                  ? DiagnosticRecord<K> & { readonly id: string; readonly lastFiredAt: number }
                  : K extends 'turn.ended'
                    ? DiagnosticRecord<K> & {
                        readonly turnId: number;
                        readonly reason: 'completed' | 'cancelled' | 'failed' | 'blocked';
                      }
                    : K extends 'context.update_token_count'
                      ? DiagnosticRecord<K> & { readonly tokenCount: number }
                      : K extends 'token_counting.measured' | 'token_counting.truncated' | 'token_counting.rebased' | 'token_counting.turn_recorded'
                        ? DiagnosticRecord<K> & { readonly tokens: number }
                        : K extends 'profile.bind'
                          ? DiagnosticRecord<K> & { readonly thinkingEffort: string; readonly systemPrompt: string }
                          : K extends 'plan_mode.enter'
                            ? DiagnosticRecord<K> & { readonly id: string }
                            : K extends 'metadata'
                              ? DiagnosticRecord<K> & { readonly protocol_version: string; readonly created_at: number }
                              : K extends 'context.append_message'
                                ? DiagnosticRecord<K> & { readonly message: ContextMessage }
                                : K extends 'tools.set_active_tools' | 'tools.reset_active_tools'
                                  ? DiagnosticRecord<K> & { readonly names: readonly string[] }
                                  : K extends 'auto_review.ancestry_recorded'
                                    ? DiagnosticRecord<K> & { readonly authorization: readonly unknown[]; readonly callDecisions: Readonly<Record<string, unknown>> }
                                    : K extends 'auto_review.decision'
                                      ? DiagnosticRecord<K> & { readonly toolName: string; readonly toolCallId: string; readonly decision: string }
                                      : K extends 'permission.record_approval_result'
                                        ? DiagnosticRecord<K> & {
                                            readonly toolCallId: string;
                                            readonly result: {
                                              readonly decision: string;
                                              readonly scope?: string;
                                              readonly selectedLabel?: string;
                                              readonly feedback?: string;
                                              readonly [key: string]: unknown;
                                            };
                                          }
                                        : K extends 'task.started' | 'task.terminated'
                                          ? DiagnosticRecord<K> & { readonly info: BackgroundTaskInfo }
                                          : K extends 'task.waitDelivered'
                                            ? DiagnosticRecord<K> & { readonly keys: readonly string[] }
                                            : K extends 'prompt.steered'
                                              ? DiagnosticRecord<K> & { readonly content: ContentPart[] }
                                              : K extends 'full_compaction.begin'
                                                ? DiagnosticRecord<K> & { readonly source: string }
                                                : DiagnosticRecord<K>;
}[KnownRecordType];

export interface ProjectedMessage {
  lineNo: number;
  time?: number;
  source: 'append_message' | 'compaction_summary' | 'undo' | 'clear';
  message: ContextMessage;
  toolStepUuids: string[];
  undo?: { count: number; removedMessageCount: number };
  compaction?: { compactedCount: number; tokensBefore?: number; tokensAfter?: number };
}

export interface UsageTotals {
  byScope: { session: TokenUsage; turn: TokenUsage; prediction: TokenUsage };
  byModel: Record<string, TokenUsage>;
}

export interface ConfigSnapshot {
  cwd?: string;
  modelAlias?: string;
  profileName?: string;
  thinkingEffort?: string;
  systemPrompt?: string;
}

export interface GoalSnapshot {
  goalId: string;
  objective: string;
  completionCriterion?: string;
  status?: string;
  actor?: string;
  reason?: string;
  tokensUsed?: number;
  turnsUsed?: number;
  wallClockMs?: number;
}

export interface ContextProjection {
  messages: ProjectedMessage[];
  usage: UsageTotals;
  contextTokens: number;
  config: ConfigSnapshot;
  permission: { mode: PermissionMode | null };
  planMode: { active: boolean; id?: string };
  goal: GoalSnapshot | null;
  swarm: { active: boolean; trigger?: string };
}

export type AgentRecordOf<K extends AgentRecord['type']> = Extract<
  AgentRecord,
  { readonly type: K }
>;

export type ImportManifest = Partial<ExportSessionManifest>;

export interface ImportInfo {
  importId: string;
  importedAt: string;
  originalName: string | null;
  manifest: ImportManifest | null;
}

export interface ApiError {
  error: string;
  code:
    | 'NOT_FOUND'
    | 'BAD_REQUEST'
    | 'UNAUTHORIZED'
    | 'READ_ERROR'
    | 'PARSE_ERROR'
    | 'DELETE_ERROR';
}

export type SessionHealth =
  | 'ok'
  | 'broken_state'
  | 'broken_main_wire'
  | 'missing_main_wire';

export interface SessionSummary {
  sessionId: string;
  sessionDir: string;
  workDir: string;
  title: string | null;
  lastPrompt: string | null;
  isCustomTitle: boolean;
  createdAt: number;
  updatedAt: number;
  agentCount: number;
  mainAgentExists: boolean;
  mainWireRecordCount: number;
  wireProtocolVersion: string | null;
  health: SessionHealth;
  imported: boolean;
  importMeta: ImportInfo | null;
}

export interface AgentInfo {
  agentId: string;
  type: 'main' | 'sub' | 'independent';
  parentAgentId: string | null;
  profileName: string | null;
  homedir: string;
  wireExists: boolean;
  wireRecordCount: number;
  wireProtocolVersion: string | null;
  swarmItem: string | null;
}

export interface SessionDetail {
  sessionId: string;
  sessionDir: string;
  workDir: string;
  state: unknown;
  agents: AgentInfo[];
  imported: boolean;
  importMeta: ImportInfo | null;
}

export interface WireEntry {
  lineNo: number;
  data: AgentRecord;
  raw: unknown;
}

export interface WireResponse {
  sessionId: string;
  agentId: string;
  protocolVersion: string;
  metadata: { protocolVersion: string; createdAt: number };
  records: readonly WireEntry[];
  warnings: string[];
}

export interface AgentNode extends AgentInfo {
  children: AgentNode[];
}

export interface AgentTreeResponse {
  sessionId: string;
  tree: AgentNode[];
}

export interface BackgroundTaskEntry {
  task: BackgroundTaskInfo;
  agentId: string;
  outputSizeBytes: number;
  outputExists: boolean;
}

export interface BackgroundTasksResponse {
  sessionId: string;
  tasks: BackgroundTaskEntry[];
}

export interface TaskOutputResponse {
  sessionId: string;
  taskId: string;
  offset: number;
  nextOffset: number;
  size: number;
  content: string;
  eof: boolean;
}

export interface CronTasksResponse {
  sessionId: string;
  cron: CronTask[];
}

export interface ImportResult {
  sessionId: string;
  importMeta: ImportInfo;
}

export interface LogLine {
  lineNo: number;
  time: string | null;
  level: string | null;
  message: string | null;
  fields: Record<string, string>;
  raw: string;
}

export interface LogsResponse {
  sessionId: string;
  which: 'session' | 'global';
  available: { session: boolean; global: boolean };
  lines: LogLine[];
  truncated: boolean;
}
