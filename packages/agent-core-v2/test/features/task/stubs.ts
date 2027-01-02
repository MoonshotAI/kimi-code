import { join } from 'pathe';

import type { IHostFileSystem } from '#/os/interface/hostFileSystem';
import {
  AgentTaskPersistence,
  type AgentTaskInfo,
  IAgentTaskService,
} from '#/features/task/agent/task';
import { TaskStarted, TaskTerminated } from '#/features/task/agent/taskOps';
import { FileStorageService } from '#/persistence/backends/node-fs/fileStorageService';
import type { WireRecord } from '#/wire/record';
import { call, say, type FakeModel } from '@moonshot-ai/testkit/model';
import type { TestAgentContext } from '../../harness';
import { IAgentToolExecutorService, type AgentToolContext, type AgentToolHook } from '#/agent/toolExecutor/toolExecutor';
import { IAgentPermissionGate } from '#/features/permission/agent/permissionGate/permissionGate';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { IAgentLoopService } from '#/agent/loop/loop';
import type { BashInput } from '#/features/bash/tools/bash';
import type { SubagentToolInput } from '#/features/subagent/tools/agent/agent';
import { toolExecutorHook } from '../../harness/toolHooks';
import { memoryOutputStore } from '@moonshot-ai/core/tool/output-store';
import { ToolExecutor as HandlerToolExecutor } from '@moonshot-ai/core/tool/tool-executor';
import type { ToolExecutionHandler, ToolOutputStore, ToolPreparation } from '@moonshot-ai/core/tool/types';
import { AgentTaskRequestService, AgentTaskService } from '#/features/task/agent/taskService';
import { INLINE_OUTPUT_BYTES, createTaskCompletionEntry, IAgentTaskOutputService } from '#/features/task/agent/taskOutput';
import { failedToolReturn } from '#/agent/toolExecutor/toolPrepared';
import type { AgentToolResultData } from '#/agent/toolExecutor/toolResult';
import {
  stubNativeTool,
  type StubNativeToolDefinition,
  type StubNativeToolPrepared,
} from '../../tools/fixtures/execute-tool';

let bashTaskSequence = 0;
let agentTaskSequence = 0;
const TASK_TOOLS = ['TaskList', 'TaskOutput', 'TaskStop'];

function ensureActiveTools(ctx: TestAgentContext, names: readonly string[]): void {
  const active = ctx.get(IAgentLoopService).data().activeToolNames;
  if (active === undefined || names.every((name) => active.includes(name))) return;
  ctx.get(IAgentLoopService).update({ activeToolNames: [...new Set([...active, ...names])] });
}

export function startBashTask(ctx: TestAgentContext, args: BashInput) {
  ensureActiveTools(ctx, ['Bash', ...TASK_TOOLS]);
  const toolCallId = `bash-task-${String(++bashTaskSequence)}`;
  fixtureCalls(ctx).permitted.add(toolCallId);
  return ctx.get(IAgentToolExecutorService).executor.execute({
    type: 'function',
    id: toolCallId,
    name: 'Bash',
    arguments: JSON.stringify(args),
  }, { origin: 'loop', turnId: 0 });
}

export function startAgentTask(ctx: TestAgentContext, args: SubagentToolInput) {
  ensureActiveTools(ctx, ['Agent', ...TASK_TOOLS]);
  return ctx.get(IAgentToolExecutorService).executor.execute({
    type: 'function',
    id: `agent-task-${String(++agentTaskSequence)}`,
    name: 'Agent',
    arguments: JSON.stringify(args),
  }, { origin: 'loop', turnId: 0 });
}

let loopTaskSequence = 0;

interface FixtureCalls {
  readonly permitted: Set<string>;
  readonly created: Map<string, (handler: ToolExecutionHandler) => void>;
}

const fixtureCallsByContext = new WeakMap<TestAgentContext, FixtureCalls>();

function fixtureCalls(ctx: TestAgentContext): FixtureCalls {
  const existing = fixtureCallsByContext.get(ctx);
  if (existing !== undefined) return existing;
  const calls: FixtureCalls = { permitted: new Set(), created: new Map() };
  fixtureCallsByContext.set(ctx, calls);
  ctx.get(IAgentPermissionGate).registerAuthorization((context) =>
    calls.permitted.has(context.call.id) ? { kind: 'approve', final: true } : undefined,
  );
  ctx.get(IAgentToolExecutorService).registerHook({
    observe: (event) => {
      if (event.type === 'created') calls.created.get(event.call.id)?.(event.handler);
    },
  });
  return calls;
}

async function startRegisteredTaskInLoop(
  ctx: TestAgentContext,
  model: FakeModel,
  name: string,
  args: { readonly run_in_background?: boolean; readonly background?: boolean },
): Promise<{ readonly handler: ToolExecutionHandler }> {
  ensureActiveTools(ctx, [name, ...TASK_TOOLS]);
  const toolCallId = `loop-task-${String(++loopTaskSequence)}`;
  const calls = fixtureCalls(ctx);
  calls.permitted.add(toolCallId);
  const created = new Promise<{ readonly handler: ToolExecutionHandler }>((resolve) => {
    calls.created.set(toolCallId, (handler) => resolve({ handler }));
  });
  model.script(call(name, args, { id: toolCallId }), say(`${name} started`));
  await ctx.rpc.prompt({ input: [{ type: 'text', text: `start ${name}` }] });
  const live = await Promise.race([created, ctx.get(IAgentLoopService).settled().then(() => undefined)]);
  if (live === undefined) throw new Error(`${name} did not start`);
  if (args.run_in_background === true || args.background === true) await ctx.get(IAgentLoopService).settled();
  return live;
}

export function startBashTaskInLoop(ctx: TestAgentContext, model: FakeModel, args: BashInput) {
  return startRegisteredTaskInLoop(ctx, model, 'Bash', args);
}

export function startAgentTaskInLoop(ctx: TestAgentContext, model: FakeModel, args: SubagentToolInput) {
  return startRegisteredTaskInLoop(ctx, model, 'Agent', args);
}

export function startQuestionTaskInLoop(
  ctx: TestAgentContext,
  model: FakeModel,
  args: { readonly questions: readonly unknown[]; readonly background?: boolean },
) {
  return startRegisteredTaskInLoop(ctx, model, 'AskUserQuestion', args);
}

export const TASK_TEST_SESSION_SCOPE = 'sessions/test-workspace/test-session';

export const TASK_TEST_AGENT_SCOPE = `${TASK_TEST_SESSION_SCOPE}/agents/main`;

export function createAgentTaskPersistence(homedir: string): AgentTaskPersistence {
  const storage = new FileStorageService(homedir);
  return new AgentTaskPersistence(
    join(homedir, TASK_TEST_AGENT_SCOPE),
    TASK_TEST_AGENT_SCOPE,
    storage,
  );
}

export function taskHistoryRecords(
  infos: readonly AgentTaskInfo[],
  agentId = 'main',
): WireRecord[] {
  return infos.flatMap((info) => {
    const started = {
      type: TaskStarted.type,
      agentId,
      info: { ...info, status: 'running', endedAt: null },
    } as unknown as WireRecord;
    if (info.status === 'running') return [started];
    return [
      started,
      { type: TaskTerminated.type, agentId, info } as unknown as WireRecord,
    ];
  });
}

export async function restoreTaskHistory(
  ctx: { restore(records: readonly WireRecord[]): Promise<void> },
  infos: readonly AgentTaskInfo[],
  agentId = 'main',
  preceding: readonly WireRecord[] = [],
): Promise<void> {
  await ctx.restore([...preceding, ...taskHistoryRecords(infos, agentId)]);
}

export interface RecordingAppendWrite {
  readonly path: string;
  readonly data: string;
}

export function recordingAppendFs(writes: RecordingAppendWrite[]): IHostFileSystem {
  return {
    mkdir: async () => {},
    writeText: async (path: string, data: string) => {
      writes.push({ path, data });
    },
    appendText: async (path: string, data: string) => {
      writes.push({ path, data });
    },
  } as unknown as IHostFileSystem;
}

export interface TaskChannel {
  readonly service: IAgentTaskService;
  readonly toolExecutor: IAgentToolExecutorService;
  readonly history: ConstructorParameters<typeof AgentTaskRequestService>[1];
  readonly raw: HandlerToolExecutor<AgentToolContext>;
  readonly outputs: IAgentTaskOutputService;
  readonly handlers: Map<string, ToolExecutionHandler>;
  readonly tasks: Map<string, ToolExecutionHandler>;
  readonly persisted: Set<string>;
}

export const channelsByService = new WeakMap<IAgentTaskService, TaskChannel>();
export const channelsByTool = new WeakMap<object, TaskChannel>();

export function createTaskChannel(
  options: {
    readonly outputPersistenceAvailable?: boolean;
    readonly persistence?: AgentTaskPersistence;
  } = {},
): TaskChannel {
  const persistence = options.outputPersistenceAvailable === false
    ? undefined
    : options.persistence ?? createAgentTaskPersistence(`/tmp/kimi-bash-task-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  const store: ToolOutputStore = persistence ?? memoryOutputStore();
  const handlers = new Map<string, ToolExecutionHandler>();
  const hooks: AgentToolHook[] = [];
  const raw = new HandlerToolExecutor<AgentToolContext>([], {
    outputStore: store,
    get hook() {
      return toolExecutorHook(hooks);
    },
  });
  const reduced = new AgentTaskService('main');
  const history = {
    _serviceBrand: undefined,
    getTask: (taskId: string) => reduced.get(taskId),
    list: (activeOnly: boolean, limit?: number) => reduced.list(activeOnly, limit),
    values: () => reduced.values(),
    reconcile: async () => {},
  };
  const toolExecutor = {
    executor: raw,
    handlers: () => [...handlers.values()],
    handler: (taskId: string) => handlers.get(taskId),
    handlerForCall: (toolCallId: string) => [...handlers.values()].find((handler) => handler.snapshot().id === toolCallId),
    release: (taskId: string) => {
      handlers.delete(taskId);
    },
    registerHook: (hook: AgentToolHook) => {
      hooks.push(hook);
      return {
        dispose: () => {
          const index = hooks.indexOf(hook);
          if (index >= 0) hooks.splice(index, 1);
        },
      };
    },
    recordDupType: () => {},
  } as unknown as IAgentToolExecutorService;
  const outputs: IAgentTaskOutputService = {
    _serviceBrand: undefined,
    open: (taskId) => store.open(taskId),
    openExternalFile: (taskId) => store.openExternalFile?.(taskId) ?? store.open(taskId),
    taskOutputPhysicalPath: (taskId) => persistence?.taskOutputPhysicalPath(taskId) ?? `/tmp/${taskId}/output.log`,
    appendTaskOutput: async (taskId, chunk) => {
      if (persistence !== undefined) {
        await persistence.appendTaskOutput(taskId, chunk);
        return;
      }
      const output = store.open(taskId);
      output.append(chunk);
      await output.flush();
    },
    writeTaskOutput: async (taskId, text) => {
      if (persistence !== undefined) return persistence.writeTaskOutput(taskId, text);
      const output = store.open(taskId);
      output.append(text);
      await output.flush();
      return `/tmp/${taskId}/output.log`;
    },
    readTaskOutputSnapshot: async (taskId, maxPreviewBytes) => {
      if (persistence !== undefined) return persistence.readTaskOutputSnapshot(taskId, maxPreviewBytes);
      const output = handlers.get(taskId)?.output(maxPreviewBytes);
      if (output === undefined) return undefined;
      return {
        outputPath: output.path ?? '',
        outputSizeBytes: output.totalBytes,
        previewBytes: Buffer.byteLength(output.preview),
        truncated: output.truncated,
        preview: output.preview,
      };
    },
    readTaskOutputTail: async (taskId, maxBytes) => {
      if (persistence !== undefined) return persistence.readTaskOutputTail(taskId, maxBytes);
      const output = handlers.get(taskId)?.output(maxBytes);
      if (output === undefined) return undefined;
      const data = Buffer.from(output.preview, 'utf-8');
      return { offset: output.totalBytes - data.byteLength, data };
    },
    followTaskOutput: (taskId, startOffset, listener) => {
      if (persistence !== undefined) return persistence.followTaskOutput(taskId, startOffset, listener);
      const output = store.open(taskId);
      if (output.follow !== undefined) return output.follow(startOffset, listener);
      return output.onAppend?.((chunk, offset) => {
        if (typeof startOffset !== 'number' || offset >= startOffset) listener(chunk, offset);
      }) ?? (() => {});
    },
    createCompletion: async (info, toolCallId) => {
      const output = handlers.get(info.taskId)?.output(info.kind === 'question' ? 16_000 : INLINE_OUTPUT_BYTES);
      const persisted = output === undefined ? await outputs.readTaskOutputSnapshot(info.taskId, INLINE_OUTPUT_BYTES) : undefined;
      const snapshot = output === undefined
        ? {
            ...(persisted ?? {
              outputPath: '',
              outputSizeBytes: 0,
              previewBytes: 0,
              truncated: false,
              preview: '',
            }),
            fullOutputAvailable: persistence !== undefined && persisted !== undefined,
          }
        : {
            outputPath: output.path,
            outputSizeBytes: output.totalBytes,
            previewBytes: Buffer.byteLength(output.preview),
            truncated: output.truncated,
            fullOutputAvailable: output.path !== undefined,
            preview: output.preview,
          };
      return createTaskCompletionEntry(info, toolCallId, snapshot);
    },
  };
  const service = new AgentTaskRequestService(toolExecutor, history, outputs, { history: () => [] } as never, { register: () => ({ dispose: () => {} }) } as never);
  const channel: TaskChannel = {
    service,
    toolExecutor,
    history,
    raw,
    outputs,
    handlers,
    tasks: handlers,
    get persisted() {
      return new Set([...handlers.values()].flatMap((handler) => handler.output().path === undefined ? [] : [handler.taskId]));
    },
  };
  channelsByService.set(service, channel);
  return channel;
}

export interface ControlledTaskOptions {
  readonly description?: string;
  readonly output?: string | readonly string[];
  readonly completion?: Promise<string | AgentToolResultData>;
  readonly detached?: boolean;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

let controlledTaskSequence = 0;

export interface ControlledTask {
  readonly handler: ToolExecutionHandler;
  readonly resolve: (value: string | AgentToolResultData) => void;
  readonly reject: (error: unknown) => void;
  readonly write: (chunk: string) => void;
}

interface ControlledOutput {
  write(chunk: string): void;
}

const CONTROLLED_TASK_TOOL = 'ControlledTask';

function controlledTaskDefinition(
  options: ControlledTaskOptions,
  toolCallId: string,
  controller: AbortController,
  completion: Promise<string | AgentToolResultData>,
  output: ControlledOutput,
  onStarted?: (taskId: string) => void,
): ControlledCall {
  const description = options.description ?? 'controlled task';
  const prepared: StubNativeToolPrepared = {
    approvalRule: CONTROLLED_TASK_TOOL,
    stop: ({ reason }) => {
      controller.abort(reason);
    },
  };
  const run: StubNativeToolDefinition<unknown>['execute'] = async (ctx) => {
    output.write = (chunk) => ctx.write(chunk);
    ctx.set({
      task: {
        kind: 'question',
        description,
        questionCount: 1,
        toolCallId,
        timeoutMs: options.timeoutMs,
      },
    });
    onStarted?.(ctx.taskId);
    if (options.detached !== false) {
      const text = `task_id: ${ctx.taskId}`;
      ctx.onDetach(() => ({ content: [{ type: 'text', text }] }));
      ctx.detach(text);
    }
    for (const chunk of options.output === undefined
      ? []
      : typeof options.output === 'string'
        ? [options.output]
        : options.output) {
      ctx.write(chunk);
    }
    let timedOut = false;
    const timeout = options.timeoutMs === undefined ? undefined : setTimeout(() => {
      timedOut = true;
      controller.abort('Timed out');
    }, options.timeoutMs);
    timeout?.unref?.();
    const onAbort = (): void => controller.abort(ctx.signal.reason);
    if (ctx.signal.aborted) onAbort();
    else ctx.signal.addEventListener('abort', onAbort, { once: true });
    const onExternalAbort = (): void => controller.abort(options.signal?.reason);
    if (options.signal?.aborted === true) onExternalAbort();
    else options.signal?.addEventListener('abort', onExternalAbort, { once: true });
    try {
      const result = await raceWithAbort(completion, controller.signal);
      const normalized = typeof result === 'string' ? { output: result } : result;
      const text = typeof normalized.output === 'string'
        ? normalized.output
        : JSON.stringify(normalized.output);
      if (text.length > 0) ctx.write(text);
      ctx.set({
        task: {
          kind: 'question',
          description,
          questionCount: 1,
          toolCallId,
          timeoutMs: options.timeoutMs,
          timedOut: timedOut || undefined,
          stopReason: normalized.isError === true ? text : undefined,
        },
      });
      return normalized;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      ctx.set({
        task: {
          kind: 'question',
          description,
          questionCount: 1,
          toolCallId,
          timeoutMs: options.timeoutMs,
          timedOut: timedOut || undefined,
          stopReason: message,
        },
      });
      return { output: message, isError: true };
    } finally {
      if (timeout !== undefined) clearTimeout(timeout);
      ctx.signal.removeEventListener('abort', onAbort);
      options.signal?.removeEventListener('abort', onExternalAbort);
    }
  };
  return { prepared, run };
}

function controlledCompletion(options: ControlledTaskOptions): {
  readonly promise: Promise<string | AgentToolResultData>;
  readonly resolve: (value: string | AgentToolResultData) => void;
  readonly reject: (error: unknown) => void;
} {
  let resolve: (value: string | AgentToolResultData) => void = () => {};
  let reject: (error: unknown) => void = () => {};
  const promise = options.completion ?? new Promise<string | AgentToolResultData>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

export async function startControlledTask(
  channel: TaskChannel,
  options: ControlledTaskOptions = {},
): Promise<ControlledTask> {
  const completion = controlledCompletion(options);
  const controller = new AbortController();
  const toolCallId = `controlled-${String(++controlledTaskSequence)}`;
  const output: ControlledOutput = {
    write: () => {
      throw new Error('controlled task output is not initialized');
    },
  };
  const call = controlledTaskDefinition(options, toolCallId, controller, completion.promise, output);
  channel.raw.addExecute(stubNativeTool({
    name: CONTROLLED_TASK_TOOL,
    description: 'Controlled task',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    prepared: call.prepared,
    execute: call.run,
  }));
  const handler = channel.raw.execute({
    type: 'function',
    id: toolCallId,
    name: 'ControlledTask',
    arguments: '{}',
  }, { origin: 'loop', turnId: 0 });
  channel.handlers.set(handler.taskId, handler);
  for (let attempt = 0; attempt < 50 && handler.snapshot().fields['task'] === undefined; attempt++) {
    await Promise.resolve();
  }
  if (handler.snapshot().fields['task'] === undefined) throw new Error('controlled task fields did not initialize');
  return {
    handler,
    resolve: completion.resolve,
    reject: completion.reject,
    write: (chunk) => output.write(chunk),
  };
}

interface ControlledCall {
  readonly prepared: StubNativeToolPrepared;
  readonly run: StubNativeToolDefinition<unknown>['execute'];
}

const controlledCalls = new WeakMap<TestAgentContext, Map<string, ControlledCall>>();

export function installControlledTask(ctx: TestAgentContext): void {
  if (controlledCalls.has(ctx)) return;
  if (ctx.loopStarted) throw new Error('installControlledTask must run before the agent loop starts');
  const calls = new Map<string, ControlledCall>();
  controlledCalls.set(ctx, calls);
  fixtureCalls(ctx);
  ctx.get(IAgentToolRegistryService).register(stubNativeTool<{ key: string }>({
    name: CONTROLLED_TASK_TOOL,
    description: 'Controlled task',
    parameters: {
      type: 'object',
      properties: { key: { type: 'string' } },
      required: ['key'],
      additionalProperties: false,
    },
    prepare: ({ args }): ToolPreparation<StubNativeToolPrepared> => {
      const call = calls.get(args.key);
      if (call !== undefined) return { type: 'execute', prepared: call.prepared };
      return {
        type: 'synthetic',
        prepared: { approvalRule: CONTROLLED_TASK_TOOL },
        result: failedToolReturn(`unknown controlled task ${args.key}`),
      };
    },
    execute: (ctx) => {
      const call = calls.get(ctx.args.key);
      if (call === undefined) return { output: `unknown controlled task ${ctx.args.key}`, isError: true };
      return call.run(ctx as unknown as Parameters<StubNativeToolDefinition<unknown>['execute']>[0]);
    },
  }));
  ensureActiveTools(ctx, [CONTROLLED_TASK_TOOL, ...TASK_TOOLS]);
}

export async function startControlledTaskInLoop(
  ctx: TestAgentContext,
  model: FakeModel,
  options: ControlledTaskOptions = {},
): Promise<ControlledTask> {
  installControlledTask(ctx);
  ensureActiveTools(ctx, [CONTROLLED_TASK_TOOL, ...TASK_TOOLS]);
  const completion = controlledCompletion(options);
  const controller = new AbortController();
  const toolCallId = `controlled-${String(++controlledTaskSequence)}`;
  const output: ControlledOutput = {
    write: () => {
      throw new Error('controlled task output is not initialized');
    },
  };
  let started: (live: { readonly handler: ToolExecutionHandler }) => void = () => {};
  const handlerStarted = new Promise<{ readonly handler: ToolExecutionHandler }>((resolve) => {
    started = resolve;
  });
  const controlled = controlledTaskDefinition(options, toolCallId, controller, completion.promise, output, (taskId) => {
    const handler = ctx.get(IAgentToolExecutorService).handler(taskId);
    if (handler !== undefined) started({ handler });
  });
  controlledCalls.get(ctx)!.set(toolCallId, controlled);
  fixtureCalls(ctx).permitted.add(toolCallId);
  model.script(call(CONTROLLED_TASK_TOOL, { key: toolCallId }, { id: toolCallId }), say('controlled task started'));
  await ctx.rpc.prompt({ input: [{ type: 'text', text: 'start controlled task' }] });
  const live = await Promise.race([
    handlerStarted,
    ctx.get(IAgentLoopService).settled().then(() => undefined),
  ]);
  if (live === undefined) throw new Error('controlled task did not start');
  const { handler } = live;
  if (options.detached !== false) await ctx.get(IAgentLoopService).settled();
  return {
    handler,
    resolve: completion.resolve,
    reject: completion.reject,
    write: (chunk) => output.write(chunk),
  };
}

async function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) throw signal.reason;
  let rejectAbort: (reason: unknown) => void = () => {};
  const aborted = new Promise<never>((_, reject) => {
    rejectAbort = reject;
  });
  const listener = (): void => rejectAbort(signal.reason);
  signal.addEventListener('abort', listener, { once: true });
  try {
    return await Promise.race([promise, aborted]);
  } finally {
    signal.removeEventListener('abort', listener);
  }
}
