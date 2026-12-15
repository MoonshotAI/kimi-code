import { toDisposable } from '#/_base/di/lifecycle';
import { Service } from '#/_base/di/service';
import { toErrorMessage } from '#/_base/errors/errorMessage';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { defineState } from '#/state/state';
export { abortedToolOutput } from '#/_base/utils/abort';
import { createControlledPromise } from '@antfu/utils';
import { createToolExecutorHookRegistry } from '@moonshot-ai/core/hook/tool-executor/registry';

import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentStateService } from '#/agent/state/agentState';
import { IAgentTaskOutputService } from '#/agent/task/taskOutput';
import {
  IAgentToolRegistryService,
  type ToolRegistryChange,
} from '#/agent/toolRegistry/toolRegistry';
import { IAgentToolResultTruncationService } from '#/agent/toolResultTruncation/toolResultTruncation';
import type { ToolCallEvent } from '#/app/telemetry/events';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import {
  LegacyExecutableToolAdapter,
  legacyToolDurationMs,
  ToolExecutor,
  type LegacyToolAgentContext,
  type LegacyToolPreparation,
  type ToolExecutionEvent,
} from '#/tool/executor';
import { isConcurrencySafe, type ExecutableTool } from '#/tool/toolContract';

import { BeforeToolExecuteEmitter } from './beforeToolExecuteEvent';
import { legacyExecutionContext, legacyStartingDecision } from './legacyHooks';
import {
  IAgentToolExecutorService,
  type AgentToolExecutionHandler,
  type AgentToolExecutor,
  type AgentToolHook,
  type ToolCallDupType,
} from './toolExecutor';
import { ToolCallStarted, ToolUpdated, ToolResultEvent } from './toolExecutorEvents';
import { ToolScheduler } from './toolScheduler';

export const toolExecutorToolCallDupTypesKey = defineState<Map<string, ToolCallDupType>>(
  'toolExecutor.toolCallDupTypes',
  () => new Map(),
);
export const toolExecutorDupTypeTurnIdKey = defineState<number | undefined>(
  'toolExecutor.dupTypeTurnId',
  () => undefined as number | undefined,
);

interface AdapterEntry {
  readonly tool: ExecutableTool;
  readonly adapter: LegacyExecutableToolAdapter;
}

interface LeaseTicket {
  readonly taskId: string;
  readonly batch: SchedulerBatch;
  readonly leased: ReturnType<typeof createControlledPromise<() => void>>;
  concurrencySafe: boolean;
  signal?: AbortSignal;
  abortListener?: () => void;
  ready: boolean;
  done: boolean;
}

interface SchedulerBatch {
  readonly scheduler: ToolScheduler<void>;
  readonly tickets: LeaseTicket[];
  handlers: number;
}

export class AgentToolExecutorService extends Service implements IAgentToolExecutorService {
  declare readonly _serviceBrand: undefined;
  readonly executor: AgentToolExecutor;

  private readonly hooks: AgentToolHook[] = [];
  private readonly legacyStarting = new BeforeToolExecuteEmitter();
  private readonly adapters = new Map<string, AdapterEntry>();
  private readonly batches = new Map<string, SchedulerBatch>();
  private readonly batchByTask = new Map<string, string>();
  private readonly leases = new Map<string, () => void>();
  private readonly tickets = new Map<string, LeaseTicket>();
  private readonly liveHandlers = new Map<string, AgentToolExecutionHandler>();
  private readonly unsettledHandlers = new Set<AgentToolExecutionHandler>();
  private readonly taskIdsByCall = new Map<string, string[]>();
  private readonly announced = new WeakSet<object>();
  private readonly completed = new WeakSet<object>();

  constructor(
    @IAgentToolRegistryService
    private readonly registry: IAgentToolRegistryService,
    @IAgentToolResultTruncationService
    private readonly truncation: IAgentToolResultTruncationService,
    @IEventDispatcher private readonly dispatcher: IEventDispatcher,
    @ITelemetryService private readonly telemetry: ITelemetryService,
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @IAgentTaskOutputService
    private readonly taskOutputs: IAgentTaskOutputService,
    @IAgentStateService private readonly states: IAgentStateService,
  ) {
    super();
    this.states.contributeState(toolExecutorToolCallDupTypesKey);
    this.states.contributeState(toolExecutorDupTypeTurnIdKey);
    const resetHook: AgentToolHook = {
      starting: (context) => {
        if (context.context.turnId !== this.dupTypeTurnId) {
          this.dupTypeTurnId = context.context.turnId;
          this.toolCallDupTypes.clear();
        }
      },
    };
    const legacyHook: AgentToolHook = {
      starting: async (context) => {
        const decision = await this.legacyStarting.fireBeforeExecute(
          legacyExecutionContext(context),
        );
        return legacyStartingDecision(context, decision);
      },
    };
    const internalHook: AgentToolHook = {
      beforeExecute: async (context) => {
        if (context.prepared.kind !== 'execute') return;
        const ticket = this.tickets.get(context.taskId);
        if (ticket === undefined) return;
        ticket.concurrencySafe = isConcurrencySafe(context.prepared.execution);
        ticket.signal = context.signal;
        ticket.ready = true;
        if (context.signal.aborted) {
          this.settleTicket(context.taskId, context.signal.reason);
        } else {
          ticket.abortListener = () => this.settleTicket(context.taskId, context.signal.reason);
          context.signal.addEventListener('abort', ticket.abortListener, {
            once: true,
          });
          this.drainBatch(ticket.batch);
        }
        const release = await ticket.leased;
        this.tickets.delete(context.taskId);
        this.leases.set(context.taskId, release);
        context.prepared.onExecuted = () => {
          this.leases.get(context.taskId)?.();
          this.leases.delete(context.taskId);
        };
      },
      observe: (event) => this.observe(event),
    };
    const hooks = this.hooks;
    this.executor = new ToolExecutor([], {
      outputStore: this.taskOutputs,
      get hook() {
        const registry = createToolExecutorHookRegistry<
          LegacyToolAgentContext,
          LegacyToolPreparation
        >();
        for (const hook of [resetHook, legacyHook, ...hooks, internalHook]) {
          if (hook.validating !== undefined)
            registry.addToolHook({
              point: 'validating',
              hook: hook.validating.bind(hook),
            });
          if (hook.starting !== undefined)
            registry.addToolHook({
              point: 'starting',
              hook: hook.starting.bind(hook),
            });
          if (hook.permitting !== undefined)
            registry.addToolHook({
              point: 'permitting',
              hook: hook.permitting.bind(hook),
            });
          if (hook.beforeExecute !== undefined) {
            registry.addToolHook({
              point: 'beforeExecute',
              hook: hook.beforeExecute.bind(hook),
            });
          }
          if (hook.afterExecute !== undefined) {
            registry.addToolHook({
              point: 'afterExecute',
              hook: hook.afterExecute.bind(hook),
            });
          }
          if (hook.observe !== undefined)
            registry.addToolHook({
              point: 'observe',
              hook: hook.observe.bind(hook),
            });
        }
        return registry.hook;
      },
    });
    for (const reference of registry.listReferences()) {
      const tool = registry.resolve(reference.name);
      if (tool !== undefined) this.registerTool(tool);
    }
    this._register(this.legacyStarting);
    this._register(registry.onDidChange((change) => this.registryChanged(change)));
  }

  private get toolCallDupTypes(): Map<string, ToolCallDupType> {
    return this.states.get(toolExecutorToolCallDupTypesKey);
  }

  private get dupTypeTurnId(): number | undefined {
    return this.states.get(toolExecutorDupTypeTurnIdKey);
  }

  private set dupTypeTurnId(value: number | undefined) {
    this.states.set(toolExecutorDupTypeTurnIdKey, value);
  }

  registerHook(hook: AgentToolHook) {
    this.hooks.push(hook);
    return toDisposable(() => {
      const index = this.hooks.indexOf(hook);
      if (index >= 0) this.hooks.splice(index, 1);
    });
  }

  registerLegacyStarting(listener: Parameters<BeforeToolExecuteEmitter['event']>[0]) {
    return this.legacyStarting.event(listener);
  }

  handlers(): readonly AgentToolExecutionHandler[] {
    return [...this.liveHandlers.values()];
  }

  async settled(): Promise<void> {
    while (this.unsettledHandlers.size > 0) {
      const handlers = Array.from(this.unsettledHandlers);
      await Promise.allSettled(handlers.map((handler) => handler.wait()));
    }
  }

  handler(taskId: string): AgentToolExecutionHandler | undefined {
    return this.liveHandlers.get(taskId);
  }

  handlerForCall(toolCallId: string): AgentToolExecutionHandler | undefined {
    const ids = this.taskIdsByCall.get(toolCallId);
    const taskId = ids?.at(-1);
    return taskId === undefined ? undefined : this.liveHandlers.get(taskId);
  }

  release(taskId: string): void {
    const handler = this.liveHandlers.get(taskId);
    if (handler === undefined) return;
    this.liveHandlers.delete(taskId);
    const callId = handler.snapshot().id;
    const ids = this.taskIdsByCall.get(callId);
    if (ids !== undefined) {
      const remaining = ids.filter((id) => id !== taskId);
      if (remaining.length === 0) this.taskIdsByCall.delete(callId);
      else this.taskIdsByCall.set(callId, remaining);
    }
    this.leases.get(taskId)?.();
    this.leases.delete(taskId);
    this.settleTicket(taskId);
    const key = this.batchByTask.get(taskId);
    this.batchByTask.delete(taskId);
    if (key === undefined) return;
    const batch = this.batches.get(key);
    if (batch === undefined) return;
    batch.handlers -= 1;
    if (batch.handlers === 0) this.batches.delete(key);
  }

  private batch(
    turnId: number,
    step: number | undefined,
    taskId: string,
  ): { readonly key: string; readonly batch: SchedulerBatch } {
    const key = `${turnId}:${step ?? taskId}`;
    let batch = this.batches.get(key);
    if (batch === undefined) {
      batch = {
        scheduler: new ToolScheduler<void>(),
        tickets: [],
        handlers: 0,
      };
      this.batches.set(key, batch);
    }
    return { key, batch };
  }

  private drainBatch(batch: SchedulerBatch): void {
    while (batch.tickets.length > 0) {
      const ticket = batch.tickets[0]!;
      if (!ticket.done && !ticket.ready) return;
      batch.tickets.shift();
      if (ticket.done) continue;
      if (ticket.signal !== undefined && ticket.abortListener !== undefined) {
        ticket.signal.removeEventListener('abort', ticket.abortListener);
        ticket.abortListener = undefined;
      }
      void batch.scheduler.lease(ticket.concurrencySafe, ticket.signal).then(
        (release) => ticket.leased.resolve(release),
        (error: unknown) =>
          ticket.leased.reject(error instanceof Error ? error : new Error(toErrorMessage(error))),
      );
    }
  }

  private settleTicket(taskId: string, reason?: unknown): void {
    const ticket = this.tickets.get(taskId);
    if (ticket === undefined) return;
    this.tickets.delete(taskId);
    if (ticket.signal !== undefined && ticket.abortListener !== undefined) {
      ticket.signal.removeEventListener('abort', ticket.abortListener);
      ticket.abortListener = undefined;
    }
    if (ticket.done) return;
    ticket.done = true;
    const error =
      reason instanceof Error
        ? reason
        : new Error(
            reason === undefined
              ? `Tool "${taskId}" ended before execution`
              : toErrorMessage(reason),
          );
    ticket.leased.reject(error);
    this.drainBatch(ticket.batch);
  }

  recordDupType(toolCallId: string, dupType: ToolCallDupType): void {
    this.toolCallDupTypes.set(toolCallId, dupType);
  }

  private registerTool(tool: ExecutableTool): void {
    const adapter = new LegacyExecutableToolAdapter(tool, (input) =>
      this.truncation.truncateForModel(input),
    );
    this.adapters.set(tool.name, { tool, adapter });
    this.executor.addExecute(adapter);
  }

  private registryChanged(change: ToolRegistryChange): void {
    const current = this.adapters.get(change.tool.name);
    if (change.type === 'unregistered') {
      if (current?.tool !== change.tool) return;
      this.executor.removeExecute(current.adapter);
      this.adapters.delete(change.tool.name);
      return;
    }
    this.registerTool(change.tool);
  }

  private observe(event: ToolExecutionEvent<any, any, any>): void {
    const { handler } = event;
    if (event.type === 'created') {
      this.liveHandlers.set(handler.taskId, handler);
      this.unsettledHandlers.add(handler);
      const ids = this.taskIdsByCall.get(event.call.id) ?? [];
      ids.push(handler.taskId);
      this.taskIdsByCall.set(event.call.id, ids);
      const { key, batch } = this.batch(event.context.turnId, event.context.step, handler.taskId);
      batch.handlers += 1;
      this.batchByTask.set(handler.taskId, key);
      const leased = createControlledPromise<() => void>();
      void leased.catch(() => undefined);
      const ticket: LeaseTicket = {
        taskId: handler.taskId,
        batch,
        leased,
        concurrencySafe: false,
        ready: false,
        done: false,
      };
      batch.tickets.push(ticket);
      this.tickets.set(handler.taskId, ticket);
      void handler.wait().then(
        () => {
          this.unsettledHandlers.delete(handler);
        },
        () => {
          this.unsettledHandlers.delete(handler);
          this.release(handler.taskId);
        },
      );
      return;
    }
    this.announce(event);
    if (!this.announced.has(handler)) return;
    const snapshot = handler.snapshot();
    if (event.type === 'change' && snapshot.detached) {
      this.leases.get(handler.taskId)?.();
      this.leases.delete(handler.taskId);
    }
    void this.dispatcher.dispatch(
      new ToolUpdated({
        agentId: this.scopeContext.agentId,
        origin: event.context.origin,
        turnId: event.context.turnId,
        toolCallId: event.call.id,
        taskId: handler.taskId,
        status: snapshot.status,
        detached: snapshot.detached,
        fields: snapshot.fields,
        output: event.type === 'output' ? { offset: event.offset, text: event.text } : undefined,
      }),
    );
    if (event.type === 'output') return;
    const status = snapshot.status;
    if (status !== 'success' && status !== 'failed' && status !== 'aborted') return;
    if (this.completed.has(handler)) return;
    this.completed.add(handler);
    this.leases.get(handler.taskId)?.();
    this.leases.delete(handler.taskId);
    this.settleTicket(handler.taskId);
    const result = this.resultOf(event);
    const outcome = snapshot.error?.outcome ?? 'success';
    void this.dispatcher.dispatch(
      new ToolResultEvent({
        agentId: this.scopeContext.agentId,
        origin: event.context.origin,
        turnId: event.context.turnId,
        toolCallId: event.call.id,
        output: result?.output ?? this.finalContent(event),
        isError: outcome === 'success' ? undefined : true,
        synthetic: snapshot.prepared?.kind === 'synthetic' ? true : undefined,
      }),
    );
    this.track(event, outcome);
  }

  private announce(event: ToolExecutionEvent<any, any, any>): void {
    if (this.announced.has(event.handler)) return;
    const snapshot = event.handler.snapshot();
    const ready =
      snapshot.phase === 'execute' ||
      snapshot.status === 'failed' ||
      snapshot.status === 'aborted' ||
      snapshot.status === 'success';
    if (!ready) return;
    this.announced.add(event.handler);
    const prepared = snapshot.prepared;
    void this.dispatcher.dispatch(
      new ToolCallStarted({
        agentId: this.scopeContext.agentId,
        origin: event.context.origin,
        turnId: event.context.turnId,
        toolCallId: event.call.id,
        name: event.call.name,
        args: snapshot.args,
        description: prepared?.kind === 'execute' ? prepared.description : undefined,
        display: prepared?.kind === 'execute' ? prepared.display : undefined,
      }),
    );
  }

  private resultOf(event: ToolExecutionEvent<any, any, any>) {
    const prepared = event.handler.snapshot().prepared;
    if (prepared?.kind === 'execute') return prepared.result;
    return prepared?.kind === 'synthetic' ? prepared.result : undefined;
  }

  private finalContent(event: ToolExecutionEvent<any, any, any>): string {
    const snapshot = event.handler.snapshot();
    const content = snapshot.result?.content;
    if (content !== undefined && content.every((part) => part.type === 'text')) {
      return content.map((part) => (part.type === 'text' ? part.text : '')).join('');
    }
    return snapshot.error?.reason ?? '';
  }

  private track(
    event: ToolExecutionEvent<any, any, any>,
    outcome: 'success' | 'failed' | 'aborted',
  ): void {
    const snapshot = event.handler.snapshot();
    const properties: ToolCallEvent = {
      turn_id: event.context.turnId,
      tool_call_id: event.call.id,
      tool_name: event.call.name,
      outcome: outcome === 'success' ? 'success' : 'error',
      duration_ms: legacyToolDurationMs(snapshot),
      dup_type: this.toolCallDupTypes.get(event.call.id) ?? 'normal',
      request_id: event.context.trace?.requestId,
    };
    this.toolCallDupTypes.delete(event.call.id);
    if (outcome !== 'success') properties['error_type'] = 'error';
    this.telemetry.track2('tool_call', properties);
  }
}
