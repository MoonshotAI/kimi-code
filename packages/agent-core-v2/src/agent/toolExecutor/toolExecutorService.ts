import { Service } from '#/_base/di/service';
import { IInstantiationService, type ServiceIdentifier, type ServicesAccessor } from '#/_base/di/instantiation';
import { toErrorMessage } from '#/_base/errors/errorMessage';
import { toDisposable, type IDisposable } from '#/_base/di/lifecycle';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { defineState } from '#/state/state';
export { abortedToolOutput } from '#/_base/utils/abort';
import type { DeprecatedToolCalledEvent, ToolCallEvent } from '#/app/telemetry/events';
import { IPluginService } from '#/features/plugin/app/plugin';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentStateService } from '#/agent/state/agentState';
import { IAgentToolRegistryService, type ToolRegistryChange } from '#/agent/toolRegistry/toolRegistry';
import { buildBashSleepExecutedEvent } from '#/agent/tools/os/bash/bashSleep';
import { IAgentTaskOutputService } from '#/features/task/agent/taskOutput';
import { mcpToolServerOf, sanitizeMcpNamePart } from '#/mcpCore/tool-naming';
import { ISessionMcpHandle } from '#/features/mcp/session/sessionMcpHandle';
import { isConcurrencySafe, isMcpToolName, type AnyNativeExecutableTool } from '#/tool/toolContract';
import {
  createToolExecutorHookRegistry,
  type ToolExecutorHookMap,
  type ToolExecutorHookRegistry,
} from '@moonshot-ai/core/hook/tool-executor/registry';
import type { HookImplementerRegistration } from '@moonshot-ai/core/hook/registry';
import { createControlledPromise } from '@antfu/utils';
import { ToolExecutor } from '@moonshot-ai/core/tool/tool-executor';
import type { ToolExecutionEvent, ToolExecutorHook } from '@moonshot-ai/core/tool/types';

import {
  IAgentToolExecutorService,
  type AgentToolArgsRewriteHook,
  type AgentToolContext,
  type AgentToolExecutionHandler,
  type AgentToolExecutor,
  type AgentToolFields,
  type AgentToolHook,
  type AgentToolPermitHook,
  type AgentToolResultSettleHook,
  type ToolCallDupType,
} from './toolExecutor';
import { ToolCallStarted, ToolUpdated, ToolResultEvent } from './toolExecutorEvents';
import { splitSettledToolContent, type ToolOutputContent } from './toolResult';
import {
  isSyntheticToolResult,
  progressToolFields,
  settledToolNote,
  telemetryToolDurationMs,
  toolExecutionMetadata,
  type AgentToolPreparation,
} from './toolPrepared';
import { ToolScheduler } from './toolScheduler';

export const toolExecutorToolCallDupTypesKey = defineState<Map<string, ToolCallDupType>>(
  'toolExecutor.toolCallDupTypes',
  () => new Map(),
);
export const toolExecutorDupTypeTurnIdKey = defineState<number | undefined>(
  'toolExecutor.dupTypeTurnId',
  () => undefined as number | undefined,
);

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

  private readonly hookRegistry: ToolExecutorHookRegistry<AgentToolContext, AgentToolPreparation>;
  private hookSeq = 0;
  private readonly tools = new Map<string, AnyNativeExecutableTool>();
  private readonly retiredTools = new Set<string>();
  private readonly batches = new Map<string, SchedulerBatch>();
  private readonly batchByTask = new Map<string, string>();
  private readonly tickets = new Map<string, LeaseTicket>();
  private readonly liveHandlers = new Map<string, AgentToolExecutionHandler>();
  private readonly taskIdsByCall = new Map<string, string[]>();
  private readonly announced = new WeakSet<object>();
  private readonly completed = new WeakSet<object>();

  constructor(
    @IAgentToolRegistryService private readonly registry: IAgentToolRegistryService,
    @IEventDispatcher private readonly dispatcher: IEventDispatcher,
    @ITelemetryService private readonly telemetry: ITelemetryService,
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @IAgentTaskOutputService private readonly taskOutputs: IAgentTaskOutputService,
    @IAgentStateService private readonly states: IAgentStateService,
    @IInstantiationService private readonly instantiation: IInstantiationService,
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
    const internalHook: AgentToolHook = {
      beforeExecute: async (context) => {
        if (this.retiredTools.has(context.call.name)) {
          const properties: DeprecatedToolCalledEvent = {
            turn_id: context.context.turnId,
            tool_call_id: context.call.id,
            tool_name: context.call.name,
            request_id: context.context.trace?.requestId,
          };
          this.telemetry.track2('deprecated_tool_called', properties);
        }
        const execution = toolExecutionMetadata(context.prepared, context.call.name);
        if (execution === undefined) return;
        const ticket = this.tickets.get(context.taskId);
        if (ticket === undefined) return;
        ticket.concurrencySafe = isConcurrencySafe(execution);
        ticket.signal = context.signal;
        ticket.ready = true;
        if (context.signal.aborted) {
          this.settleTicket(context.taskId, context.signal.reason);
        } else {
          ticket.abortListener = () => this.settleTicket(context.taskId, context.signal.reason);
          context.signal.addEventListener('abort', ticket.abortListener, { once: true });
          this.drainBatch(ticket.batch);
        }
        const release = await ticket.leased;
        this.tickets.delete(context.taskId);
        context.defer(release);
      },
      observe: (event) => this.observe(event),
    };
    this.hookRegistry = createToolExecutorHookRegistry<AgentToolContext, AgentToolPreparation>();
    this.mountHook('toolExecutor:reset', resetHook);
    const participants = this.hookRegistry.hook;
    const persistentHook: ToolExecutorHook<AgentToolContext, AgentToolPreparation> = {
      validating: (context) => participants.validating?.(context),
      starting: (context) => participants.starting?.(context),
      permitting: (context) => participants.permitting?.(context),
      beforeExecute: async (context) => {
        await participants.beforeExecute?.(context);
        await internalHook.beforeExecute?.(context);
      },
      confirming: (context) => participants.confirming?.(context),
      afterExecute: (context) => participants.afterExecute?.(context),
      observe: (event) => {
        participants.observe?.(event);
        internalHook.observe?.(event);
      },
    };
    this.executor = new ToolExecutor([], {
      outputStore: this.taskOutputs,
      hook: persistentHook,
    });
    for (const reference of registry.listReferences()) {
      const tool = registry.resolve(reference.name);
      if (tool !== undefined) this.registerTool(tool);
    }
    this._register(registry.onDidChange((change) => this.registryChanged(change)));
  }

  private mountHook(id: string, hook: AgentToolHook): void {
    const registry = this.hookRegistry;
    if (hook.validating !== undefined) registry.addToolHook({ id, point: 'validating', hook: hook.validating.bind(hook) });
    if (hook.starting !== undefined) registry.addToolHook({ id, point: 'starting', hook: hook.starting.bind(hook) });
    if (hook.beforeExecute !== undefined) {
      registry.addToolHook({ id, point: 'beforeExecute', hook: hook.beforeExecute.bind(hook) });
    }
    if (hook.observe !== undefined) registry.addToolHook({ id, point: 'observe', hook: hook.observe.bind(hook) });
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

  registerHook(hook: AgentToolHook): IDisposable {
    const id = `toolExecutor:hook:${++this.hookSeq}`;
    this.mountHook(id, hook);
    return toDisposable(() => {
      this.hookRegistry.remove(id);
    });
  }

  registerArgumentRewriter(hook: AgentToolArgsRewriteHook): IDisposable {
    return this.mountImplementer({ point: 'validating', hook });
  }

  registerPermitting(hook: AgentToolPermitHook): IDisposable {
    return this.mountImplementer({ point: 'permitting', hook });
  }

  registerConfirming(hook: AgentToolPermitHook): IDisposable {
    const id = `toolExecutor:confirm:${++this.hookSeq}`;
    this.hookRegistry.addToolHook({ id, point: 'confirming', hook });
    return toDisposable(() => {
      this.hookRegistry.remove(id);
    });
  }

  registerResultSettler(hook: AgentToolResultSettleHook): IDisposable {
    return this.mountImplementer({ point: 'afterExecute', hook });
  }

  registerRetiredTool(tool: AnyNativeExecutableTool): IDisposable {
    this.retiredTools.add(tool.name);
    this.registerTool(tool);
    return toDisposable(() => {
      if (this.tools.get(tool.name) !== tool) return;
      this.executor.removeExecute(tool);
      this.tools.delete(tool.name);
      this.retiredTools.delete(tool.name);
    });
  }

  private mountImplementer(
    registration: HookImplementerRegistration<
      ToolExecutorHookMap<AgentToolContext, AgentToolPreparation>
    >,
  ): IDisposable {
    const id = `toolExecutor:implementer:${++this.hookSeq}`;
    this.hookRegistry.addToolImplementer({ ...registration, id });
    return toDisposable(() => {
      this.hookRegistry.remove(id);
    });
  }

  handlers(): readonly AgentToolExecutionHandler[] {
    return [...this.liveHandlers.values()];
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
    handler.release();
    this.settleTicket(taskId);
    const key = this.batchByTask.get(taskId);
    this.batchByTask.delete(taskId);
    if (key === undefined) return;
    const batch = this.batches.get(key);
    if (batch === undefined) return;
    batch.handlers -= 1;
    if (batch.handlers === 0) this.batches.delete(key);
  }

  private batch(turnId: number, step: number | undefined, taskId: string): { readonly key: string; readonly batch: SchedulerBatch } {
    const key = `${turnId}:${step ?? taskId}`;
    let batch = this.batches.get(key);
    if (batch === undefined) {
      batch = { scheduler: new ToolScheduler<void>(), tickets: [], handlers: 0 };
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
        (error: unknown) => ticket.leased.reject(error instanceof Error ? error : new Error(toErrorMessage(error))),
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
    const error = reason instanceof Error
      ? reason
      : new Error(reason === undefined ? `Tool "${taskId}" ended before execution` : toErrorMessage(reason));
    ticket.leased.reject(error);
    this.drainBatch(ticket.batch);
  }

  recordDupType(toolCallId: string, dupType: ToolCallDupType): void {
    this.toolCallDupTypes.set(toolCallId, dupType);
  }

  private registerTool(tool: AnyNativeExecutableTool): void {
    this.tools.set(tool.name, tool);
    this.executor.addExecute(tool);
  }

  private registryChanged(change: ToolRegistryChange): void {
    const current = this.tools.get(change.tool.name);
    if (change.type === 'unregistered') {
      if (current !== change.tool) return;
      this.executor.removeExecute(current);
      this.tools.delete(change.tool.name);
      return;
    }
    this.registerTool(change.tool);
  }

  private observe(
    event: ToolExecutionEvent<AgentToolFields, AgentToolPreparation, AgentToolContext>,
  ): void {
    const { handler } = event;
    if (event.type === 'created') {
      this.liveHandlers.set(handler.taskId, handler);
      const ids = this.taskIdsByCall.get(event.call.id) ?? [];
      ids.push(handler.taskId);
      this.taskIdsByCall.set(event.call.id, ids);
      const { key, batch } = this.batch(event.context.turnId, event.context.step, handler.taskId);
      batch.handlers += 1;
      this.batchByTask.set(handler.taskId, key);
      const leased = createControlledPromise<() => void>();
      void leased.catch(() => undefined);
      const ticket: LeaseTicket = { taskId: handler.taskId, batch, leased, concurrencySafe: false, ready: false, done: false };
      batch.tickets.push(ticket);
      this.tickets.set(handler.taskId, ticket);
      void handler.wait().catch(() => this.release(handler.taskId));
      return;
    }
    this.announce(event);
    if (!this.announced.has(handler)) return;
    const snapshot = handler.snapshot();
    void this.dispatcher.dispatch(new ToolUpdated({
      agentId: this.scopeContext.agentId,
      origin: event.context.origin,
      turnId: event.context.turnId,
      toolCallId: event.call.id,
      taskId: handler.taskId,
      status: snapshot.status,
      detached: snapshot.detached,
      fields: progressToolFields(snapshot.fields),
      output: event.type === 'output' ? { offset: event.offset, text: event.text } : undefined,
    }));
    if (event.type === 'output') return;
    const status = snapshot.status;
    if (status !== 'success' && status !== 'failed' && status !== 'aborted') return;
    if (this.completed.has(handler)) return;
    this.completed.add(handler);
    this.settleTicket(handler.taskId);
    const settled = snapshot.result;
    const output = settled === undefined
      ? snapshot.error?.reason ?? ''
      : splitSettledToolContent(settled, settledToolNote(snapshot)).output;
    const outcome = snapshot.error?.outcome ?? 'success';
    void this.dispatcher.dispatch(new ToolResultEvent({
      agentId: this.scopeContext.agentId,
      origin: event.context.origin,
      turnId: event.context.turnId,
      toolCallId: event.call.id,
      output,
      isError: outcome === 'success' ? undefined : true,
      synthetic: settled !== undefined && isSyntheticToolResult(snapshot, settled) ? true : undefined,
    }));
    this.track(event, outcome);
    this.trackBashSleep(event, output);
  }

  private trackBashSleep(
    event: ToolExecutionEvent<AgentToolFields, AgentToolPreparation, AgentToolContext>,
    output: ToolOutputContent,
  ): void {
    if (event.call.name !== 'Bash') return;
    const properties = buildBashSleepExecutedEvent({
      args: event.handler.snapshot().args,
      turn_id: event.context.turnId,
      tool_call_id: event.call.id,
      request_id: event.context.trace?.requestId,
      output,
    });
    if (properties === undefined) return;
    this.telemetry.track2('bash_command_executed', properties);
  }

  private announce(
    event: ToolExecutionEvent<AgentToolFields, AgentToolPreparation, AgentToolContext>,
  ): void {
    if (this.announced.has(event.handler)) return;
    const snapshot = event.handler.snapshot();
    const ready = snapshot.phase === 'execute' ||
      snapshot.status === 'failed' ||
      snapshot.status === 'aborted' ||
      snapshot.status === 'success';
    if (!ready) return;
    this.announced.add(event.handler);
    const prepared = snapshot.prepared;
    const execution = prepared === undefined ? undefined : toolExecutionMetadata(prepared, event.call.name);
    void this.dispatcher.dispatch(new ToolCallStarted({
      agentId: this.scopeContext.agentId,
      origin: event.context.origin,
      turnId: event.context.turnId,
      toolCallId: event.call.id,
      name: event.call.name,
      args: snapshot.args,
      description: execution?.description,
      display: execution?.display,
    }));
  }

  private mcpAttribution(toolName: string): Pick<ToolCallEvent, 'mcp_name' | 'plugin_id' | 'origin'> {
    if (!isMcpToolName(toolName)) return {};
    return this.instantiation.invokeFunction((accessor) => {
      const known = tryGetService(accessor, ISessionMcpHandle)
        ?.connectionManager.list()
        .map((entry) => entry.name)
        .find((name) => toolName.startsWith(`mcp__${sanitizeMcpNamePart(name)}__`));
      const mcpName = mcpToolServerOf(this.registry.resolve(toolName)) ??
        known ??
        /^mcp__(.+?)__/.exec(toolName)?.[1];
      if (mcpName === undefined || mcpName === '') return {};
      const pluginId = /^plugin-([^:]+):/.exec(mcpName)?.[1];
      if (pluginId === undefined) return { mcp_name: mcpName, origin: 'custom' };
      const origin = tryGetService(accessor, IPluginService)?.pluginOrigin(pluginId);
      return { mcp_name: mcpName, plugin_id: pluginId, ...(origin === undefined ? {} : { origin }) };
    });
  }

  private track(
    event: ToolExecutionEvent<AgentToolFields, AgentToolPreparation, AgentToolContext>,
    outcome: 'success' | 'failed' | 'aborted',
  ): void {
    const snapshot = event.handler.snapshot();
    const properties: ToolCallEvent = {
      turn_id: event.context.turnId,
      tool_call_id: event.call.id,
      tool_name: event.call.name,
      outcome: outcome === 'success' ? 'success' : 'error',
      duration_ms: telemetryToolDurationMs(snapshot),
      dup_type: this.toolCallDupTypes.get(event.call.id) ?? 'normal',
      request_id: event.context.trace?.requestId,
      ...this.mcpAttribution(event.call.name),
    };
    this.toolCallDupTypes.delete(event.call.id);
    if (outcome !== 'success') properties['error_type'] = 'error';
    this.telemetry.track2('tool_call', properties);
  }
}

function tryGetService<T>(accessor: ServicesAccessor, id: ServiceIdentifier<T>): T | undefined {
  try {
    return accessor.get(id);
  } catch {
    return undefined;
  }
}
