import { randomUUID } from 'node:crypto';

import { join } from 'pathe';
import type { z } from 'zod';

import { IInstantiationService } from '#/_base/di/instantiation';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { agentTaskInfo } from '#/agent/task/handler';
import { TaskStarted, TaskTerminated } from '#/agent/task/taskOps';
import { IAgentToolExecutorService, type AgentToolExecutionHandler } from '#/agent/toolExecutor/toolExecutor';
import { IAgentToolResultTruncationService } from '#/agent/toolResultTruncation/toolResultTruncation';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { ITowerRateLimitService } from '#/features/tower/towerRateLimit';
import { IAgentTowerService, TOWER_SANDBOX_OP_METADATA, TOWER_WORKER_PROFILE } from '#/features/tower/tower';
import { IFileSystemStorageService } from '#/persistence/interface/storage';
import { IAgentLifecycleService, MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { isToolDetachAck, LegacyExecutableToolAdapter } from '#/tool/executor';
import { toInputJsonSchema } from '#/tool/input-schema';
import {
  ToolAccesses,
  type ExecutableTool,
  type ExecutableToolContext,
  type ExecutableToolResult,
  type ToolExecution,
} from '#/tool/toolContract';

import {
  runTowerSandbox,
  TOWER_EXEC_DEFAULT_TIMEOUT_MS,
  TOWER_EXEC_MAX_OUTPUT_CHARS,
  TOWER_EXEC_MAX_SPILL_CHARS,
  TOWER_EXEC_SYNC_TIMEOUT_MS,
  type TowerSandboxSpill,
} from './sandbox';
import {
  TowerCompleteInputSchema,
  TowerFindingInputSchema,
  TowerGateReadInputSchema,
  TowerInboxAckInputSchema,
  TowerInboxListInputSchema,
  TowerInitInputSchema,
  TowerMergeInputSchema,
  TowerMissionInputSchema,
  TowerPlanInputSchema,
  TowerRebaseInputSchema,
  TowerReviewInputSchema,
  TowerSendInputSchema,
  TowerSpawnInputSchema,
  TowerStateReadInputSchema,
  TowerTeardownInputSchema,
  TowerWorkerTranscriptInputSchema,
} from './schemas';
import { TowerMergeOp, TowerRebaseOp } from './ops/integration';
import { TowerCompleteOp, TowerReviewOp, TowerSendOp } from './ops/messaging';
import { TowerSpawnOp } from './ops/spawn';
import { TowerFindingOp, TowerMissionOp } from './ops/tracking';
import { TowerInitOp, TowerPlanOp, TowerTeardownOp } from './ops/workspace';
import { readTowerGate, readTowerMissions, readTowerStatus } from './ops/statusReader';
import { readTowerWorkerTranscript } from './ops/transcript';
import {
  callerName,
  newTowerStore,
  runTowerTool,
  TOWER_MODE_USER_ENABLED_ONLY,
} from './ops/support';
import DESCRIPTION from './exec.md?raw';
import WORKER_DESCRIPTION from './worker-exec.md?raw';
import {
  ITowerExecTool,
  TOWER_EXEC_TOOL_NAME,
  TowerExecToolInputSchema,
  type TowerExecToolInput,
} from './exec';

const MAX_TOWER_EXEC_OPS = 64;
const MAIN_READ_METHODS = [
  'status',
  'missions',
  'gate',
  'worker.transcript',
  'inbox.list',
  'inbox.ack',
] as const;
const WORKER_READ_METHODS = ['status', 'missions', 'inbox.list', 'inbox.ack'] as const;
const PROGRESS_ACTIONS: ReadonlySet<string> = new Set([
  'plan',
  'spawn',
  'merge',
  'rebase',
  'teardown',
  'send',
  'review',
  'finding',
]);
const PASSIVE_READ_METHODS: ReadonlySet<string> = new Set([
  'status',
  'missions',
  'gate',
  'worker.transcript',
  'inbox.list',
]);
type ReadMethod = (typeof MAIN_READ_METHODS)[number];

interface ActionDefinition {
  readonly method: string;
  readonly toolName: string;
  readonly schema: z.ZodType;
  readonly create: (instantiation: IInstantiationService) => ExecutableTool;
}

interface ActionBinding {
  readonly toolName: string;
  readonly schema: z.ZodType;
}

const SHARED_ACTIONS: readonly ActionDefinition[] = [
  { method: 'review', toolName: 'TowerReview', schema: TowerReviewInputSchema, create: (ix) => ix.createInstance(TowerReviewOp) },
  { method: 'send', toolName: 'TowerSend', schema: TowerSendInputSchema, create: (ix) => ix.createInstance(TowerSendOp) },
  { method: 'finding', toolName: 'TowerFinding', schema: TowerFindingInputSchema, create: (ix) => ix.createInstance(TowerFindingOp) },
  { method: 'mission', toolName: 'TowerMission', schema: TowerMissionInputSchema, create: (ix) => ix.createInstance(TowerMissionOp) },
];

const MAIN_ACTIONS: readonly ActionDefinition[] = [
  { method: 'init', toolName: 'TowerInit', schema: TowerInitInputSchema, create: (ix) => ix.createInstance(TowerInitOp) },
  { method: 'plan', toolName: 'TowerPlan', schema: TowerPlanInputSchema, create: (ix) => ix.createInstance(TowerPlanOp) },
  { method: 'spawn', toolName: 'TowerSpawn', schema: TowerSpawnInputSchema, create: (ix) => ix.createInstance(TowerSpawnOp) },
  { method: 'merge', toolName: 'TowerMerge', schema: TowerMergeInputSchema, create: (ix) => ix.createInstance(TowerMergeOp) },
  { method: 'rebase', toolName: 'TowerRebase', schema: TowerRebaseInputSchema, create: (ix) => ix.createInstance(TowerRebaseOp) },
  { method: 'teardown', toolName: 'TowerTeardown', schema: TowerTeardownInputSchema, create: (ix) => ix.createInstance(TowerTeardownOp) },
  ...SHARED_ACTIONS,
];

const WORKER_ACTIONS: readonly ActionDefinition[] = [
  { method: 'complete', toolName: 'TowerComplete', schema: TowerCompleteInputSchema, create: (ix) => ix.createInstance(TowerCompleteOp) },
  ...SHARED_ACTIONS,
];

interface TowerActionOutcome {
  readonly ok: boolean;
  readonly detached?: boolean;
  readonly output: string;
  readonly fields: Readonly<Record<string, unknown>>;
}

function parseTowerInput<T>(method: string, schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input ?? {});
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('; ');
    throw new TypeError(`invalid arguments for tower.${method}: ${detail}`);
  }
  return parsed.data;
}

export class TowerExecTool implements ITowerExecTool {
  declare readonly _serviceBrand: undefined;
  readonly name = TOWER_EXEC_TOOL_NAME;
  readonly description: string;
  readonly parameters: Record<string, unknown> = toInputJsonSchema(TowerExecToolInputSchema);

  private get isWorker(): boolean {
    return this.scopeContext.agentId !== MAIN_AGENT_ID;
  }

  private readonly readMethods: readonly string[];
  private readonly methods: readonly string[];
  private readonly actions = new Map<string, ActionBinding>();

  constructor(
    @IAgentTowerService private readonly tower: IAgentTowerService,
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @ISessionContext private readonly sessionContext: ISessionContext,
    @IAgentToolExecutorService private readonly toolExecutor: IAgentToolExecutorService,
    @ITowerRateLimitService private readonly rateLimit: ITowerRateLimitService,
    @IAgentLoopService private readonly loop: IAgentLoopService,
    @IAgentToolResultTruncationService private readonly truncation: IAgentToolResultTruncationService,
    @IAgentLifecycleService private readonly agentLifecycle: IAgentLifecycleService,
    @IEventDispatcher private readonly dispatcher: IEventDispatcher,
    @IBootstrapService private readonly bootstrap: IBootstrapService,
    @IFileSystemStorageService private readonly storage: IFileSystemStorageService,
    @IInstantiationService instantiation: IInstantiationService,
  ) {
    const worker = this.isWorker;
    this.description = worker ? WORKER_DESCRIPTION : DESCRIPTION;
    this.readMethods = worker ? WORKER_READ_METHODS : MAIN_READ_METHODS;
    const actionDefs = worker ? WORKER_ACTIONS : MAIN_ACTIONS;
    for (const { method, toolName, schema, create } of actionDefs) {
      this.actions.set(method, { toolName, schema });
      const adapter = new LegacyExecutableToolAdapter(create(instantiation), (input) =>
        this.truncation.truncateForModel(input),
      );
      this.toolExecutor.executor.addExecute(adapter);
    }
    this.methods = [...this.readMethods, ...this.actions.keys()];
  }

  resolveExecution(args: TowerExecToolInput): ToolExecution {
    if (this.isWorker && this.loop.data().profileName !== TOWER_WORKER_PROFILE) {
      return {
        output: 'TowerExec is only available to the tower main agent and tower workers.',
        isError: true,
      };
    }
    return {
      description: 'Running tower orchestration script',
      accesses: ToolAccesses.none(),
      approvalRule: this.name,
      execute: (ctx) => runTowerTool(() => this.run(args, ctx)),
    };
  }

  private async run(
    args: TowerExecToolInput,
    ctx: ExecutableToolContext,
  ): Promise<ExecutableToolResult> {
    if (!this.isWorker && !this.tower.isActive) {
      return { output: TOWER_MODE_USER_ENABLED_ONLY, isError: true };
    }
    const inflight = new Set<AgentToolExecutionHandler>();
    const callerStep = (ctx as ExecutableToolContext & { readonly step?: number }).step;
    const step = callerStep === undefined ? -1 : -(callerStep + 1);
    let ops = 0;
    let sequence = 0;

    const dispatch = async (method: string, argsJson: string): Promise<string | undefined> => {
      ops += 1;
      if (ops > MAX_TOWER_EXEC_OPS) {
        throw new Error(`tower exec exceeded the operation budget (${String(MAX_TOWER_EXEC_OPS)} calls)`);
      }
      const callArgs = JSON.parse(argsJson) as unknown[];
      if (this.readMethods.includes(method)) {
        const value = await this.read(method as ReadMethod, callArgs[0]);
        return value === undefined ? undefined : JSON.stringify(value);
      }
      const action = this.actions.get(method);
      if (action === undefined) {
        throw new Error(`unknown or disallowed tower api method: ${method}`);
      }
      const payload = parseTowerInput(method, action.schema, callArgs[0]);
      const outcome = await this.callActionTool(
        action.toolName,
        payload,
        ctx,
        step,
        inflight,
        () => {
          sequence += 1;
          return `${ctx.toolCallId}:${String(sequence)}`;
        },
      );
      if (
        !this.isWorker &&
        outcome.ok &&
        (PROGRESS_ACTIONS.has(method) ||
          (method === 'mission' &&
            typeof payload === 'object' &&
            payload !== null &&
            Object.keys(payload).some((key) => key !== 'id')))
      ) {
        this.tower.noteProgress();
      }
      return JSON.stringify(outcome);
    };

    const interruptedStops: Promise<unknown>[] = [];
    const result = await runTowerSandbox({
      code: args.code,
      methods: this.methods,
      dispatch,
      isReadOnly: (method) => PASSIVE_READ_METHODS.has(method),
      signal: ctx.signal,
      budget: {
        timeoutMs: args.timeout_ms ?? TOWER_EXEC_DEFAULT_TIMEOUT_MS,
        syncTimeoutMs: TOWER_EXEC_SYNC_TIMEOUT_MS,
        maxOutputChars: TOWER_EXEC_MAX_OUTPUT_CHARS,
        maxSpillChars: TOWER_EXEC_MAX_SPILL_CHARS,
      },
      onInterrupt: (reason) => {
        for (const handler of inflight) {
          interruptedStops.push(handler.stop(reason).catch(() => {}));
        }
      },
    });
    await Promise.all(interruptedStops);

    const sections: string[] = [];
    if (result.stdout.length > 0) sections.push(result.stdout);
    if (result.returnValue !== undefined) sections.push(`return: ${result.returnValue}`);
    if (result.errorMessage !== undefined) sections.push(`Error: ${result.errorMessage}`);
    if (sections.length === 0) sections.push('(no output)');
    if (result.spill !== undefined) {
      const pointer = await this.saveSpill(result.spill, ctx.toolCallId);
      if (pointer !== undefined) sections.push(pointer);
    }
    return {
      output: sections.join('\n\n'),
      isError: result.isError,
      truncated: result.truncated || undefined,
    };
  }

  private async saveSpill(spill: TowerSandboxSpill, toolCallId: string): Promise<string | undefined> {
    try {
      const scope = this.scopeContext.scope('tool-results');
      const stem = `TowerExec-${toolCallId}`
        .replaceAll(/[^a-zA-Z0-9._-]+/g, '_')
        .replaceAll(/^_+|_+$/g, '')
        .slice(0, 80);
      const key = `${stem || 'TowerExec'}-${randomUUID()}.txt`;
      await this.storage.write(scope, key, new TextEncoder().encode(spill.text), { atomic: true });
      const outputPath = join(this.bootstrap.homeDir, scope, key);
      const summary = spill.complete
        ? `Full output (${String(spill.totalChars)} chars) saved to: ${outputPath}`
        : `Output exceeded the ${String(TOWER_EXEC_MAX_SPILL_CHARS)}-char spill limit; the first ${String(spill.text.length)} chars (of ${String(spill.totalChars)}) were saved to: ${outputPath}`;
      return `[${summary} — use Read or Grep on that path to inspect the rest.]`;
    } catch {
      return undefined;
    }
  }

  private async read(method: ReadMethod, input: unknown): Promise<unknown> {
    if (method === 'status') {
      const options = parseTowerInput(method, TowerStateReadInputSchema, input);
      return readTowerStatus({
        active: this.isWorker ? true : this.tower.isActive,
        cwd: this.sessionContext.cwd,
        agentId: this.scopeContext.agentId,
        toolExecutor: this.toolExecutor,
        concurrency: () => this.rateLimit.snapshot(),
        includeClosed: options.include_closed,
        ...(this.isWorker ? {} : { autoWakes: this.tower.autoWakeState() }),
      });
    }
    if (method === 'missions') {
      const options = parseTowerInput(method, TowerStateReadInputSchema, input);
      return readTowerMissions({
        cwd: this.sessionContext.cwd,
        agentId: this.scopeContext.agentId,
        includeClosed: options.include_closed,
      });
    }
    if (method === 'gate') {
      if (this.isWorker) throw new Error('tower.gate is only available to the main agent');
      const options = parseTowerInput(method, TowerGateReadInputSchema, input);
      return readTowerGate({
        cwd: this.sessionContext.cwd,
        toolExecutor: this.toolExecutor,
        missionId: options.mission_id,
      });
    }
    if (method === 'worker.transcript') {
      if (this.isWorker) {
        throw new Error('tower.worker.transcript is only available to the main agent');
      }
      const options = parseTowerInput(method, TowerWorkerTranscriptInputSchema, input);
      return readTowerWorkerTranscript({
        store: newTowerStore(this.sessionContext),
        agentLifecycle: this.agentLifecycle,
        agentId: options.agent_id,
        turns: options.turns ?? 2,
        offset: options.offset ?? 0,
      });
    }
    const store = newTowerStore(this.sessionContext);
    const state = await store.load();
    const caller = callerName(this.scopeContext.agentId, store, state);
    if (method === 'inbox.list') {
      const options = parseTowerInput(method, TowerInboxListInputSchema, input);
      const limit = options.limit ?? 20;
      return options.include_read === true
        ? store.readInbox(caller, limit)
        : store.readUnreadInbox(caller, limit);
    }
    const options = parseTowerInput(method, TowerInboxAckInputSchema, input);
    const remaining = await store.ackInbox(caller, options.message_ids);
    if (!this.isWorker && options.message_ids.length > 0) this.tower.noteProgress();
    return { remaining };
  }

  private async callActionTool(
    toolName: string,
    payload: unknown,
    ctx: ExecutableToolContext,
    step: number | undefined,
    inflight: Set<AgentToolExecutionHandler>,
    nextCallId: () => string,
  ): Promise<TowerActionOutcome> {
    const handler: AgentToolExecutionHandler = this.toolExecutor.executor.execute(
      {
        type: 'function',
        id: nextCallId(),
        name: toolName,
        arguments: JSON.stringify(payload),
      },
      {
        origin: 'loop',
        turnId: ctx.turnId,
        ...(step === undefined ? {} : { step }),
        taskId: ctx.taskId,
        trace: ctx.trace,
        steerSignal: ctx.steerSignal,
        remind: ctx.remind,
        metadata: TOWER_SANDBOX_OP_METADATA,
      },
    );
    inflight.add(handler);
    void handler
      .wait()
      .catch(() => {})
      .finally(() => {
        this.toolExecutor.release(handler.taskId);
      });
    try {
      const response = await handler;
      const output = response.content
        .map((part) => (part.type === 'text' ? part.text : ''))
        .join('');
      if (isToolDetachAck(response)) {
        if (handler.snapshot().fields.task !== undefined) {
          void this.dispatcher.dispatch(
            new TaskStarted({
              agentId: this.scopeContext.agentId,
              info: {
                ...agentTaskInfo(handler),
                status: 'running',
                endedAt: null,
                terminalNotificationSuppressed: true,
              },
            }),
          );
          void handler
            .wait()
            .catch(() => {})
            .finally(() => {
              if (handler.snapshot().fields.task === undefined) return;
              void this.dispatcher.dispatch(
                new TaskTerminated({
                  agentId: this.scopeContext.agentId,
                  info: { ...agentTaskInfo(handler), terminalNotificationSuppressed: true },
                }),
              );
            });
        }
        return { ok: true, detached: true, output, fields: handler.snapshot().fields };
      }
      return {
        ok: response.outcome.type === 'success',
        output,
        fields: handler.snapshot().fields,
      };
    } finally {
      inflight.delete(handler);
    }
  }
}
