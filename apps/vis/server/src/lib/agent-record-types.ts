// apps/vis/server/src/lib/agent-record-types.ts
// Single source of truth: engine shapes come from agent-core-v2 directly.
// Do NOT add local interfaces that duplicate upstream shapes — the only
// exceptions are the legacy records below, which v2 never writes but old
// (v1-written / pre-migration) wires still contain on disk.

export type {
  ContextMessage,
  LoopRecordedEvent,
  Message,
  ContentPart,
  ToolCall,
  TokenUsage,
  PermissionMode,
  PromptOrigin,
  CronTask,
} from '@moonshot-ai/agent-core-v2';
export { WIRE_PROTOCOL_VERSION } from '@moonshot-ai/agent-core-v2/wire/migration/migration';
export type {
  AgentTaskInfo as BackgroundTaskInfo,
  AgentTaskStatus as BackgroundTaskStatus,
} from '@moonshot-ai/agent-core-v2';
export type { SubagentTaskInfo as AgentBackgroundTaskInfo } from '@moonshot-ai/agent-core-v2';
export type { ProcessTaskInfo as ProcessBackgroundTaskInfo } from '@moonshot-ai/agent-core-v2/agent/tools/os/bash/process-task';
export type { QuestionTaskInfo as QuestionBackgroundTaskInfo } from '@moonshot-ai/agent-core-v2/agent/tools/ask-user-question/question-background-task';

import type {
  AgentTaskInfo as BackgroundTaskInfo,
  ContentPart,
  CronAddPayload,
  CronCursorPayload,
  CronDeletePayload,
  CronTask,
  ExportSessionManifest,
  FileHistoryCheckpointed,
  FileHistoryTracked,
  Forked,
  FullCompactionBegin,
  FullCompactionCancel,
  FullCompactionComplete,
  GoalClear,
  GoalCreate,
  GoalUpdate,
  InteractionRequestEvent,
  InteractionResolvedEvent,
  InterruptionCancellationRequested,
  InterruptionReminderRecorded,
  LlmRequest,
  LlmToolsSnapshot,
  McpServerFailed,
  McpServerFailureResolved,
  McpToolsDiscovered,
  PlanModeCancel,
  PlanModeEnter,
  PlanModeExit,
  PlanRevision,
  PluginSessionStartEvent,
  PromptAborted,
  PromptCompleted,
  PromptSteered,
  SubagentCancelled,
  SubagentCompleted,
  SubagentFailed,
  SubagentSpawned,
  SubagentStarted,
  SpecModeCancel,
  SpecModeEnter,
  SpecModeExit,
  SpecRevision,
  TaskStarted,
  TaskTerminated,
  TaskWaitDelivered,
  TokenCountingMeasured,
  TokenCountingRebased,
  TokenCountingTruncated,
  TokenCountingTurnRecorded,
  ToolsRegisterUserTool,
  ToolsSettled,
  ToolsUnregisterUserTool,
} from '@moonshot-ai/agent-core-v2';
import type { ChangeNotifierSnapshotEvent } from '@moonshot-ai/agent-core-v2/agent/changeNotifier/changeNotifierOps';
import type {
  ContextAppendLoopEvent,
  ContextAppendMessage,
  ContextApplyCompactionPayload,
  ContextClear,
  ContextUndo,
} from '@moonshot-ai/agent-core-v2/agent/contextMemory/contextEvents';
import type { PermissionSetMode } from '@moonshot-ai/agent-core-v2/agent/permissionMode/permissionModeOps';
import type { PermissionRecordApprovalResult, PermissionRulesAdd } from '@moonshot-ai/agent-core-v2/agent/permissionRules/permissionRulesOps';
import type {
  ConfigUpdate,
  ProfileBind,
  ToolsResetActiveTools,
  ToolsSetActiveTools,
} from '@moonshot-ai/agent-core-v2/agent/profile/profileOps';
import type {
  ToolSelectInitialized,
  ToolSelectToolsChanged,
} from '@moonshot-ai/agent-core-v2/agent/toolSelect/toolSelectOps';
import type { EnvironmentSetBinding } from '@moonshot-ai/agent-core-v2/agent/environmentBinding/environmentBindingOps';
import type { TurnCancel, TurnEnded, TurnPrompt, TurnSteer } from '@moonshot-ai/agent-core-v2/contract';
import type { TurnStepInterrupted, TurnStepRetrying } from '@moonshot-ai/agent-core-v2/contract';
import type { UsageRecord } from '@moonshot-ai/agent-core-v2/contract';
import type {
  HelloWorldModeEnter,
  HelloWorldModeExit,
  HelloWorldRunUpdated,
} from '@moonshot-ai/agent-core-v2/contract';
import type { SwarmModeEnter, SwarmModeExit } from '@moonshot-ai/agent-core-v2/features/swarm/swarmOps';
import type { TowerModeEnter, TowerModeExit } from '@moonshot-ai/agent-core-v2/features/tower/towerOps';
import type { ToolsUpdateStore } from '@moonshot-ai/agent-core-v2/features/todo/todoOps';

/** A wire record with v2's literal `type` discriminant restored. v2 declares
 *  records as Event2 class + payload interface mergings whose `type` field is
 *  the widened `string`; intersecting with the literal keeps the union below
 *  discriminated. `time` stays optional because pre-1.5 wires may lack it. */
type WireRecordOf<T extends string, E> = E extends unknown
  ? Omit<E, 'type' | 'time' | 'serialize'> & { readonly type: T; readonly time?: number }
  : never;

/** v1-only durable record: dropped from v2 (`token_counting.*` carries the
 *  context-window fill now), but old wires still contain it. */
export interface ContextUpdateTokenCountRecord {
  readonly type: 'context.update_token_count';
  readonly tokenCount: number;
  readonly time?: number;
}

/** Fork durable record: micro-compaction truncates the context prefix. Emitted
 *  by the v2 engine
 *  (`agent-core-v2/src/agent/microCompaction/microCompactionOps.ts`). */
export interface MicroCompactionApplyRecord {
  readonly type: 'micro_compaction.apply';
  readonly cutoff: number;
  readonly time?: number;
}

/** Fork durable record: micro-compaction clamped its cutoff to the model
 *  window. Emitted by the v2 engine
 *  (`agent-core-v2/src/agent/microCompaction/microCompactionOps.ts`). */
export interface MicroCompactionClampRecord {
  readonly type: 'micro_compaction.clamp';
  readonly maxCutoff: number;
  readonly time?: number;
}

/** Fork-only durable record: a prediction fast-path replaces a recorded guess
 *  with the precise tool result in place (the tool-call entry's output is
 *  overwritten rather than appended as a new record). agent-core-v2 does not
 *  declare this record kind, but fork-written wires still contain it. */
export interface ContextReplaceToolResultRecord {
  readonly type: 'context.replace_tool_result';
  readonly toolCallId: string;
  readonly result: {
    readonly output: string | readonly ContentPart[];
    readonly isError?: boolean;
    readonly note?: string;
  };
}

/** v2-dropped durable record: removed with the staleGuard feature, but old
 *  wires still contain it. */
export interface StaleGuardRecordedRecord {
  readonly type: 'staleGuard.recorded';
  readonly path: string;
  readonly mtimeMs: number;
  readonly time?: number;
}

/** v2-dropped durable record: removed with the staleGuard feature, but old
 *  wires still contain it. */
export interface StaleGuardClearedRecord {
  readonly type: 'staleGuard.cleared';
  readonly time?: number;
}

/** v2-dropped durable record: removed with the loop-side prompt admission
 *  facility, but old wires still contain it. */
export interface PromptAcceptedRecord {
  readonly type: 'prompt.accepted';
  readonly agentId: string;
  readonly promptId: string;
  readonly content?: unknown;
  readonly time?: number;
}

/** The wire file header record. Declared locally (rather than via v2's
 *  `WireMetadataRecord`) so the union member keeps concrete field types —
 *  the upstream interface carries an index signature that would widen
 *  `protocol_version` / `created_at` to `unknown`. */
export interface WireMetadataHeader {
  readonly type: 'metadata';
  readonly protocol_version: string;
  readonly created_at: number;
  readonly time?: number;
}

/**
 * The wire record union vis projects: every durable record kind v2 can write
 * (the wire-manifest inventory) plus the v1-only legacy kinds above, which
 * survive in old wires unchanged (the migration chain never drops records).
 * The union keeps the context projector's exhaustiveness check covering every
 * record a wire file can hold.
 */
export type AgentRecord =
  | WireMetadataHeader
  | WireRecordOf<'changeNotifier.snapshot', ChangeNotifierSnapshotEvent>
  | WireRecordOf<'config.update', ConfigUpdate>
  | WireRecordOf<'context.append_loop_event', ContextAppendLoopEvent>
  | WireRecordOf<'context.append_message', ContextAppendMessage>
  | WireRecordOf<'context.apply_compaction', ContextApplyCompactionPayload>
  | WireRecordOf<'context.clear', ContextClear>
  | WireRecordOf<'context.undo', ContextUndo>
  | WireRecordOf<'cron.add', CronAddPayload>
  | WireRecordOf<'cron.cursor', CronCursorPayload>
  | WireRecordOf<'cron.delete', CronDeletePayload>
  | WireRecordOf<'environment.set_binding', EnvironmentSetBinding>
  | WireRecordOf<'file_history.checkpoint', FileHistoryCheckpointed>
  | WireRecordOf<'file_history.tracked', FileHistoryTracked>
  | WireRecordOf<'forked', Forked>
  | WireRecordOf<'full_compaction.begin', FullCompactionBegin>
  | WireRecordOf<'full_compaction.cancel', FullCompactionCancel>
  | WireRecordOf<'full_compaction.complete', FullCompactionComplete>
  | WireRecordOf<'goal.clear', GoalClear>
  | WireRecordOf<'goal.create', GoalCreate>
  | WireRecordOf<'goal.update', GoalUpdate>
  | WireRecordOf<'hello_world_mode.enter', HelloWorldModeEnter>
  | WireRecordOf<'hello_world_mode.exit', HelloWorldModeExit>
  | WireRecordOf<'hello_world_run.updated', HelloWorldRunUpdated>
  | WireRecordOf<'interaction.request', InteractionRequestEvent>
  | WireRecordOf<'interaction.resolved', InteractionResolvedEvent>
  | WireRecordOf<'interruptionReminder.recorded', InterruptionReminderRecorded>
  | WireRecordOf<'interruptionReminder.requested', InterruptionCancellationRequested>
  | WireRecordOf<'llm.request', LlmRequest>
  | WireRecordOf<'llm.tools_snapshot', LlmToolsSnapshot>
  | WireRecordOf<'mcp.server_failed', McpServerFailed>
  | WireRecordOf<'mcp.server_failure_resolved', McpServerFailureResolved>
  | WireRecordOf<'mcp.tools_discovered', McpToolsDiscovered>
  | WireRecordOf<'permission.record_approval_result', PermissionRecordApprovalResult>
  | WireRecordOf<'permission.rules.add', PermissionRulesAdd>
  | WireRecordOf<'permission.set_mode', PermissionSetMode>
  | WireRecordOf<'plan_mode.cancel', PlanModeCancel>
  | WireRecordOf<'plan_mode.enter', PlanModeEnter>
  | WireRecordOf<'plan_mode.exit', PlanModeExit>
  | WireRecordOf<'plan.revision', PlanRevision>
  | WireRecordOf<'plugin.session_start', PluginSessionStartEvent>
  | WireRecordOf<'profile.bind', ProfileBind>
  | WireRecordOf<'prompt.aborted', PromptAborted>
  | PromptAcceptedRecord
  | WireRecordOf<'prompt.completed', PromptCompleted>
  | WireRecordOf<'prompt.steered', PromptSteered>
  | WireRecordOf<'environment.set_binding', EnvironmentSetBinding>
  | WireRecordOf<'subagent.cancelled', SubagentCancelled>
  | WireRecordOf<'subagent.completed', SubagentCompleted>
  | WireRecordOf<'subagent.failed', SubagentFailed>
  | WireRecordOf<'subagent.spawned', SubagentSpawned>
  | WireRecordOf<'subagent.started', SubagentStarted>
  | WireRecordOf<'swarm_mode.enter', SwarmModeEnter>
  | WireRecordOf<'swarm_mode.exit', SwarmModeExit>
  | WireRecordOf<'spec_mode.cancel', SpecModeCancel>
  | WireRecordOf<'spec_mode.enter', SpecModeEnter>
  | WireRecordOf<'spec_mode.exit', SpecModeExit>
  | WireRecordOf<'spec.revision', SpecRevision>
  | WireRecordOf<'task.started', TaskStarted>
  | WireRecordOf<'task.terminated', TaskTerminated>
  | WireRecordOf<'task.waitDelivered', TaskWaitDelivered>
  | WireRecordOf<'token_counting.measured', TokenCountingMeasured>
  | WireRecordOf<'token_counting.rebased', TokenCountingRebased>
  | WireRecordOf<'token_counting.truncated', TokenCountingTruncated>
  | WireRecordOf<'token_counting.turn_recorded', TokenCountingTurnRecorded>
  | WireRecordOf<'tool_select.initialized', ToolSelectInitialized>
  | WireRecordOf<'tool_select.tools_changed', ToolSelectToolsChanged>
  | WireRecordOf<'tools.register_user_tool', ToolsRegisterUserTool>
  | WireRecordOf<'tools.reset_active_tools', ToolsResetActiveTools>
  | WireRecordOf<'tools.set_active_tools', ToolsSetActiveTools>
  | WireRecordOf<'tools.settled', ToolsSettled>
  | WireRecordOf<'tools.unregister_user_tool', ToolsUnregisterUserTool>
  | WireRecordOf<'tools.update_store', ToolsUpdateStore>
  | WireRecordOf<'tower_mode.enter', TowerModeEnter>
  | WireRecordOf<'tower_mode.exit', TowerModeExit>
  | WireRecordOf<'turn.cancel', TurnCancel>
  | WireRecordOf<'turn.ended', TurnEnded>
  | WireRecordOf<'turn.prompt', TurnPrompt>
  | WireRecordOf<'turn.steer', TurnSteer>
  | WireRecordOf<'turn.step.interrupted', TurnStepInterrupted>
  | WireRecordOf<'turn.step.retrying', TurnStepRetrying>
  | WireRecordOf<'usage.record', UsageRecord>
  | ContextUpdateTokenCountRecord
  | MicroCompactionApplyRecord
  | MicroCompactionClampRecord
  | ContextReplaceToolResultRecord
  | StaleGuardRecordedRecord
  | StaleGuardClearedRecord;

/** Extract one record kind from the union. */
export type AgentRecordOf<K extends AgentRecord['type']> = Extract<
  AgentRecord,
  { readonly type: K }
>;

/**
 * `manifest.json` shape inside a `/export-debug-zip` bundle. Structural
 * current engine manifest with every field optional because the bundle may
 * come from another machine or an older kimi-code version.
 */
export type ImportManifest = Partial<ExportSessionManifest>;

/** vis-side bookkeeping for one imported bundle, written to
 *  `imported/<importId>/import-meta.json`. */
export interface ImportInfo {
  /** vis-generated id (`imp_…`); also the session id the UI addresses. */
  importId: string;
  /** ISO time the zip was imported into vis. */
  importedAt: string;
  /** Original uploaded file name, when known. */
  originalName: string | null;
  /** Parsed `manifest.json`, when present and readable. */
  manifest: ImportManifest | null;
}

// ── vis-only DTOs ──────────────────────────────────────────────────────────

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

export type SessionHealth = 'ok' | 'broken_state' | 'broken_main_wire' | 'missing_main_wire';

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
  /** True for sessions imported from a debug zip (under `<home>/imported/`). */
  imported: boolean;
  /** Export/import provenance for imported sessions; null for local ones. */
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
  /** Per-item swarm work label persisted by the engine for swarm-spawned
   *  sub-agents (`AgentMeta.swarmItem`, or `AgentMeta.labels.swarmItem` on
   *  v2-written sessions). `null` when the agent is not a swarm item or when
   *  the value cannot be recovered (e.g. disk-only inventory of a session
   *  with a corrupt `state.json`). */
  swarmItem: string | null;
}

export interface SessionDetail {
  sessionId: string;
  /** Canonical on-disk session directory. Routes derive agent wire paths
   *  from this rather than the mutable `homedir` field inside `state.json`,
   *  which can drift after fork/rename. */
  sessionDir: string;
  workDir: string;
  state: unknown; // 原样透传，前端按 state.json 真实形状渲染
  agents: AgentInfo[];
  /** True for sessions imported from a debug zip. */
  imported: boolean;
  /** Export/import provenance for imported sessions; null for local ones. */
  importMeta: ImportInfo | null;
}

/** One line of `wire.jsonl` after vis has parsed (and possibly migrated)
 *  it. `lineNo` is internal plumbing — used as a stable React key, for
 *  "jump to line" navigation, and for pairing events — and MUST NOT be
 *  rendered as part of the record body. The detail panel surfaces it via
 *  the row header, not inside the JSON view. */
export interface WireEntry {
  /** 1-indexed line number in the underlying `wire.jsonl` file. */
  lineNo: number;
  /** The record as projected by vis: JSON-parsed AND run through the
   *  upstream migration chain. Every consumer reads from this. */
  data: AgentRecord;
  /** The record exactly as written on disk: `JSON.parse` of the line,
   *  with NO migration and NO vis annotations. Equal to `data` for
   *  current-protocol records; diverges when a migration applied (e.g.
   *  nested `toolCalls[*].function.name` → flat `name` on v1.0 wires).
   *  Used by the detail panel to show "as written vs as projected". */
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

// ── background tasks & cron ─────────────────────────────────────────────────

/** A persisted background task plus vis-derived `output.log` metadata.
 *  `task` is the normalized engine shape; the size/exists fields let the
 *  UI badge how much output a task produced and offer a "view log" affordance
 *  without first fetching the (potentially large) log body. */
export interface BackgroundTaskEntry {
  task: BackgroundTaskInfo;
  /** Which agent persisted this task — tasks live under the spawning agent's
   *  homedir (`<session>/agents/<agentId>/tasks`), not the session root. */
  agentId: string;
  /** Total byte size of the task's `output.log` (0 when absent). */
  outputSizeBytes: number;
  /** Whether an `output.log` file exists for this task. */
  outputExists: boolean;
}

export interface BackgroundTasksResponse {
  sessionId: string;
  tasks: BackgroundTaskEntry[];
}

/** One byte-window of a task's `output.log`. Byte-level (not line-level)
 *  paging mirrors how the log is stored on disk, so arbitrarily large logs
 *  can be paged without loading the whole file. */
export interface TaskOutputResponse {
  sessionId: string;
  taskId: string;
  /** Byte offset this window starts at. */
  offset: number;
  /** Byte offset immediately after this window; pass as the next `offset`
   *  to page forward without drift. */
  nextOffset: number;
  /** Total byte size of the log on disk. */
  size: number;
  /** UTF-8 decoded window content. */
  content: string;
  /** True when this window reaches the end of the log. */
  eof: boolean;
}

export interface CronTasksResponse {
  sessionId: string;
  cron: CronTask[];
}

// ── imported sessions & logs ────────────────────────────────────────────────

/** Result of importing a debug zip. */
export interface ImportResult {
  /** The `imp_…` id the UI uses to address the imported session. */
  sessionId: string;
  importMeta: ImportInfo;
}

/** One parsed line of a diagnostic log. */
export interface LogLine {
  /** 1-indexed line number in the source log. */
  lineNo: number;
  /** ISO timestamp parsed from the line prefix, or null if unparseable. */
  time: string | null;
  /** Log level (INFO / WARN / ERROR / DEBUG / …), uppercased, or null. */
  level: string | null;
  /** The human message between the level and the structured fields. */
  message: string;
  /** Parsed trailing `key=value` fields. */
  fields: Record<string, string>;
  /** The original line, verbatim. */
  raw: string;
}

export interface LogsResponse {
  sessionId: string;
  which: 'session' | 'global';
  /** Which logs exist on disk for this session. */
  available: { session: boolean; global: boolean };
  lines: LogLine[];
  /** True when the log was longer than the served cap and got truncated. */
  truncated: boolean;
}
