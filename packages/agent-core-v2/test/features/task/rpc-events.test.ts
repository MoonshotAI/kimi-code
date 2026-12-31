import type { PromptOrigin } from '#/agent/contextMemory/types';
import { PassThrough, Readable } from 'node:stream';
import type { Writable } from 'node:stream';
import { join } from 'pathe';

import { createFakeModel, say, type FakeModel } from '@moonshot-ai/testkit/model';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { IHostProcess } from '#/os/interface/hostProcess';
import { type AgentTaskInfo, IAgentTaskService } from '#/features/task/agent/task';
import { ContextAppendMessage } from '#/agent/contextMemory/contextFoldEvents';
import { IEventBus } from '#/app/event/eventBus';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentConversationUndoService } from '#/agent/undo/undo';
import { ErrorCodes } from '#/errors';
import { ITaskStopTool } from '#/features/task/tools/task-stop/task-stop';
import { IAgentTaskOutputService, createTaskCompletionEntry, emptyOutputSnapshot } from '#/features/task/agent/taskOutput';
import { sessionOccupiedError } from '#/persistence/interface/sessionLock';
import { ISessionRunGate } from '#/session/sessionActivity/sessionRunGate';
import { interactions } from '#/human/interaction/facade';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { ISessionSubagentService } from '#/features/subagent/session/subagent';
import type { WireRecord } from '#/wire/record';
import {
  InMemoryWireRecordPersistence,
  execEnvServices,
  openTestAgent,
  sessionService,
  taskServices,
  type TestAgentContext,
  type TestAgentInput,
} from '../../harness';
import { submitPromptTurn } from '../../agent/loop/stubs';
import { runNativeTool as executeTool } from '../../tools/fixtures/execute-tool';
import {
  restoreTaskHistory,
  startAgentTaskInLoop,
  taskHistoryRecords,
  startBashTaskInLoop,
  startControlledTaskInLoop,
  startQuestionTaskInLoop,
  type ControlledTask,
  type ControlledTaskOptions,
} from './stubs';

const trackedAgents = new Map<TestAgentContext, FakeModel>();
async function trackedAgent(...inputs: readonly TestAgentInput[]): Promise<TestAgentContext> {
  const model = createFakeModel();
  const ctx = await openTestAgent(...inputs, { model });
  trackedAgents.set(ctx, model);
  return ctx;
}

function modelOf(ctx: TestAgentContext): FakeModel {
  const model = trackedAgents.get(ctx);
  if (model === undefined) throw new Error('modelOf() only knows agents created by trackedAgent()');
  return model;
}

async function disposeTrackedAgents(): Promise<void> {
  const agents = [...trackedAgents].toReversed();
  trackedAgents.clear();
  try {
    for (const [ctx] of agents) await ctx.dispose();
    for (const [, model] of agents) model.verify();
  } finally {
    await Promise.all(agents.map(([, model]) => model.close()));
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function controllableProcess() {
  const stdout = new PassThrough();
  let resolveWait!: (code: number) => void;
  const waitPromise = new Promise<number>((resolve) => {
    resolveWait = resolve;
  });
  let currentExitCode: number | null = null;
  const proc: IHostProcess = {
    _serviceBrand: undefined,
    stdin: { write: vi.fn(), end: vi.fn() } as unknown as Writable,
    stdout,
    stderr: Readable.from([]),
    pid: 30001,
    get exitCode() {
      return currentExitCode;
    },
    wait: () => waitPromise,
    kill: vi.fn(async () => {
      if (currentExitCode !== null) return;
      currentExitCode = 143;
      stdout.destroy();
      resolveWait(143);
    }) as unknown as IHostProcess['kill'],
    dispose: vi.fn().mockResolvedValue(undefined) as IHostProcess['dispose'],
  };
  return {
    proc,
    write: (text: string) => stdout.write(text),
    finish: (exitCode: number) => {
      currentExitCode = exitCode;
      stdout.end();
      resolveWait(exitCode);
    },
  };
}

async function processContext(proc: IHostProcess): Promise<TestAgentContext> {
  return trackedAgent(execEnvServices({ processRunner: { spawn: async () => proc } }));
}

async function agentContext(
  completion: Promise<{ readonly result: string }>,
  partialOutput = '',
): Promise<TestAgentContext> {
  const ctx = await trackedAgent();
  vi.spyOn(ctx.get(ISessionSubagentService), 'run').mockImplementation(async (agent) => ({
    agentId: agent.agentId,
    completion: completion.then(({ result }) => ({ summary: result })),
    partialOutput: () => partialOutput,
  }));
  return ctx;
}

function startAgent(ctx: TestAgentContext, description: string) {
  return startAgentTaskInLoop(ctx, modelOf(ctx), {
    description,
    prompt: description,
    run_in_background: true,
  });
}

function startControlled(ctx: TestAgentContext, options: ControlledTaskOptions = {}) {
  return startControlledTaskInLoop(ctx, modelOf(ctx), options);
}

function taskNotifications(ctx: TestAgentContext, taskId?: string) {
  return ctx.context.messages().filter((message) =>
    {
                                         const origin = message.attributes?.origin;
                                         return origin?.kind === 'task' && (taskId === undefined || (origin as Extract<PromptOrigin, { kind: 'task' }>).taskId === taskId);
                                       }
  );
}

function liveTaskChanges(ctx: TestAgentContext): AgentTaskInfo[] {
  const changes: AgentTaskInfo[] = [];
  ctx.get(IAgentTaskService).onDidChangeTask((info) => changes.push(info));
  return changes;
}

async function drain(ctx: TestAgentContext, taskId: string): Promise<void> {
  await vi.waitFor(() => expect(taskNotifications(ctx, taskId)).toHaveLength(1), { timeout: 3000 });
  await ctx.get(IAgentLoopService).settled();
}

async function completeControlled(
  ctx: TestAgentContext,
  task: ControlledTask,
  output = '',
): Promise<void> {
  modelOf(ctx).script(say('notification ack'));
  task.resolve(output);
  await task.handler.wait();
  await drain(ctx, task.handler.taskId);
}

function processInfo(overrides: Partial<Extract<AgentTaskInfo, { kind: 'process' }>> = {}) {
  return {
    taskId: 'bash-done0000',
    kind: 'process',
    command: 'echo done',
    description: 'process done',
    pid: 4242,
    startedAt: 1,
    endedAt: 2,
    exitCode: 0,
    status: 'completed',
    detached: true,
    ...overrides,
  } as Extract<AgentTaskInfo, { kind: 'process' }>;
}

function agentInfo(overrides: Partial<Extract<AgentTaskInfo, { kind: 'agent' }>> = {}) {
  return {
    taskId: 'agent-done0000',
    kind: 'agent',
    agentId: 'agent-child',
    description: 'agent done',
    subagentType: 'coder',
    startedAt: 1,
    endedAt: 2,
    status: 'completed',
    detached: true,
    ...overrides,
  } as Extract<AgentTaskInfo, { kind: 'agent' }>;
}

const QUESTION_INPUT = {
  questions: [{
    question: 'Which database?',
    header: 'Storage',
    options: [
      { label: 'Postgres', description: 'Relational' },
      { label: 'SQLite', description: 'Embedded' },
    ],
    multi_select: false,
  }],
  background: true,
};

function recordInfo(record: WireRecord, key: 'taskId' | 'status'): unknown {
  return (record['info'] as Record<string, unknown> | undefined)?.[key];
}

function controlQuestions(ctx: TestAgentContext) {
  const sessionId = ctx.get(ISessionContext).sessionId;
  const pending = new Set<string>();
  const scan = (): void => {
    for (const request of interactions.findAll({ kind: 'question', resolved: false, tags: { sessionId } })) {
      pending.add(request.id);
    }
  };
  const subscription = interactions.onDidChangePending(scan);
  scan();
  return {
    answer(result: unknown) {
      for (const id of pending) interactions.respond(id, result);
      pending.clear();
    },
    dispose() {
      subscription();
      interactions.purgeSession(sessionId);
    },
  };
}

describe('AgentTaskService — event emission', () => {
  afterEach(async () => {
    vi.useRealTimers();
    await disposeTrackedAgents();
  });

  it('emits process task changes and persists only detached tasks', async () => {
    const sh = controllableProcess();
    const ctx = await processContext(sh.proc);
    const changes = liveTaskChanges(ctx);
    const { handler } = await startBashTaskInLoop(ctx, modelOf(ctx), { command: 'echo', description: 'process', run_in_background: false });
    await vi.waitFor(() => expect(changes).toHaveLength(1));
    expect(changes[0]).toMatchObject({
      taskId: handler.taskId,
      status: 'running',
      detached: false,
      parentToolCallId: handler.snapshot().id,
    });
    let records = await ctx.persistedWireRecords();
    expect(records.filter((record) => record.type === 'task.started' && recordInfo(record, 'taskId') === handler.taskId)).toEqual([]);
    expect(records.filter((record) => record.type === 'task.terminated' && recordInfo(record, 'taskId') === handler.taskId)).toEqual([]);

    sh.write('output only\n');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(changes).toHaveLength(1);
    ctx.get(IAgentTaskService).detach(handler.taskId);
    await vi.waitFor(() => expect(changes).toHaveLength(2));
    expect(changes[1]).toMatchObject({ status: 'running', detached: true });
    records = await ctx.persistedWireRecords();
    expect(records.filter((record) => record.type === 'task.started' && recordInfo(record, 'taskId') === handler.taskId)).toHaveLength(1);

    modelOf(ctx).script(say('done'));
    sh.finish(0);
    await handler.wait();
    await vi.waitFor(() => expect(changes.at(-1)).toMatchObject({ status: 'completed', detached: true }));
    const delivered = changes.length;
    await drain(ctx, handler.taskId);
    expect(changes).toHaveLength(delivered);
    records = await ctx.persistedWireRecords();
    expect(records.filter((record) => record.type === 'task.terminated' && recordInfo(record, 'taskId') === handler.taskId)).toHaveLength(1);

    const backgroundSh = controllableProcess();
    const backgroundCtx = await processContext(backgroundSh.proc);
    const backgroundChanges = liveTaskChanges(backgroundCtx);
    const background = await startBashTaskInLoop(backgroundCtx, modelOf(backgroundCtx), { command: 'echo', description: 'background', run_in_background: true });
    await vi.waitFor(() => expect(backgroundChanges).toHaveLength(1));
    expect(backgroundChanges[0]).toMatchObject({ status: 'running', detached: true });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(backgroundChanges).toHaveLength(1);
    modelOf(backgroundCtx).script(say('done'));
    backgroundSh.finish(0);
    await background.handler.wait();
    await drain(backgroundCtx, background.handler.taskId);
  });

  it('emits agent task changes and persists only detached tasks', async () => {
    const completion = deferred<{ result: string }>();
    const ctx = await agentContext(completion.promise);
    const changes = liveTaskChanges(ctx);
    const { handler } = await startAgentTaskInLoop(ctx, modelOf(ctx), {
      description: 'agent work',
      prompt: 'agent work',
      run_in_background: false,
    });
    await vi.waitFor(() => expect(changes).toHaveLength(1));
    expect(changes[0]).toMatchObject({
      taskId: handler.taskId,
      status: 'running',
      detached: false,
      parentToolCallId: handler.snapshot().id,
    });
    let records = await ctx.persistedWireRecords();
    expect(records.filter((record) => record.type === 'task.started' && recordInfo(record, 'taskId') === handler.taskId)).toEqual([]);
    expect(records.filter((record) => record.type === 'task.terminated' && recordInfo(record, 'taskId') === handler.taskId)).toEqual([]);

    ctx.get(IAgentTaskService).detach(handler.taskId);
    await vi.waitFor(() => expect(changes).toHaveLength(2));
    expect(changes[1]).toMatchObject({ status: 'running', detached: true });
    records = await ctx.persistedWireRecords();
    expect(records.filter((record) => record.type === 'task.started' && recordInfo(record, 'taskId') === handler.taskId)).toHaveLength(1);

    modelOf(ctx).script(say('done'));
    completion.resolve({ result: 'done' });
    await handler.wait();
    await vi.waitFor(() => expect(changes.at(-1)).toMatchObject({ status: 'completed', detached: true }));
    const delivered = changes.length;
    await drain(ctx, handler.taskId);
    expect(changes).toHaveLength(delivered);
    records = await ctx.persistedWireRecords();
    expect(records.filter((record) => record.type === 'task.terminated' && recordInfo(record, 'taskId') === handler.taskId)).toHaveLength(1);

    const backgroundCompletion = deferred<{ result: string }>();
    const backgroundCtx = await agentContext(backgroundCompletion.promise);
    const backgroundChanges = liveTaskChanges(backgroundCtx);
    const background = await startAgent(backgroundCtx, 'background agent');
    await vi.waitFor(() => expect(backgroundChanges).toHaveLength(1));
    expect(backgroundChanges[0]).toMatchObject({ status: 'running', detached: true });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(backgroundChanges).toHaveLength(1);
    modelOf(backgroundCtx).script(say('done'));
    backgroundCompletion.resolve({ result: 'done' });
    await background.handler.wait();
    await drain(backgroundCtx, background.handler.taskId);
  });

  it('tracks natural exit telemetry with one terminal record', async () => {
    const sh = controllableProcess();
    const ctx = await processContext(sh.proc);
    const { handler } = await startBashTaskInLoop(ctx, modelOf(ctx), { command: 'echo', description: 'process', run_in_background: true });
    modelOf(ctx).script(say('done'));
    sh.write('done\n');
    sh.finish(0);
    await handler.wait();
    await drain(ctx, handler.taskId);
    const records = await ctx.persistedWireRecords();
    expect(records.filter((record) => record.type === 'task.terminated' && recordInfo(record, 'taskId') === handler.taskId)).toHaveLength(1);
    expect(records.at(-1)).toBeDefined();
  });

  it('tracks failed and timed-out terminal statuses', async () => {
    const failedProcess = controllableProcess();
    const failedCtx = await processContext(failedProcess.proc);
    const { handler: failed } = await startBashTaskInLoop(failedCtx, modelOf(failedCtx), { command: 'false', description: 'failed', run_in_background: true });
    modelOf(failedCtx).script(say('failure acknowledged'));
    failedProcess.finish(1);
    await failed.wait();
    await drain(failedCtx, failed.taskId);
    const timedCtx = await trackedAgent();
    const timedStart = startControlled(timedCtx, { timeoutMs: 0 });
    modelOf(timedCtx).script(say('timeout acknowledged'));
    const timed = await timedStart;
    await timed.handler.wait();
    await drain(timedCtx, timed.handler.taskId);
    expect((await failedCtx.persistedWireRecords()).some((record) => record.type === 'task.terminated' && recordInfo(record, 'status') === 'failed')).toBe(true);
    expect((await timedCtx.persistedWireRecords()).some((record) => record.type === 'task.terminated' && recordInfo(record, 'status') === 'timed_out')).toBe(true);
  });

  it('stops a task with one terminal record', async () => {
    const ctx = await trackedAgent();
    const task = await startControlled(ctx);
    modelOf(ctx).script(say('stop acknowledged'));
    await ctx.get(IAgentTaskService).stop(task.handler.taskId, 'stop now');
    await drain(ctx, task.handler.taskId);
    const records = await ctx.persistedWireRecords();
    expect(records.filter((record) => record.type === 'task.terminated' && recordInfo(record, 'taskId') === task.handler.taskId)).toHaveLength(1);
  });

  it('marks restored running history lost without dispatching task.terminated', async () => {
    const ctx = await trackedAgent(taskServices());
    const running = agentInfo({ status: 'running', endedAt: null });
    await restoreTaskHistory(ctx, [running]);
    await drain(ctx, running.taskId);
    expect(modelOf(ctx).requests()).toEqual([]);
    expect(ctx.get(IAgentTaskService).getTask(running.taskId)?.status).toBe('lost');
    expect((await ctx.persistedWireRecords()).filter((record) => record.type === 'task.terminated')).toEqual([]);
  });
});

describe('AgentTaskService — notification delivery', () => {
  afterEach(async () => {
    await disposeTrackedAgents();
  });

  it('delivers completed agent task notifications through an auto-launched turn', async () => {
    const completion = deferred<{ result: string }>();
    const ctx = await agentContext(completion.promise);
    const { handler } = await startAgent(ctx, 'inspect repository');
    modelOf(ctx).script(say('notification ack'));
    completion.resolve({ result: 'final agent output' });
    await handler.wait();
    await drain(ctx, handler.taskId);
    const agentNotice = JSON.stringify(taskNotifications(ctx, handler.taskId));
    expect(agentNotice).toContain('<output-preview');
    expect(agentNotice).not.toContain('<output-file');
    expect(await ctx.get(IAgentTaskService).readOutput(handler.taskId)).toContain('final agent output');
  });

  it('inlines the answer in completed question task notifications', async () => {
    const ctx = await trackedAgent();
    const questions = controlQuestions(ctx);
    try {
      const { handler } = await startQuestionTaskInLoop(ctx, modelOf(ctx), QUESTION_INPUT);
      modelOf(ctx).script(say('notification ack'));
      questions.answer({ Postgres: true });
      await handler.wait();
      await drain(ctx, handler.taskId);
      expect(JSON.stringify(taskNotifications(ctx, handler.taskId))).toContain('Postgres');
      expect(JSON.stringify(taskNotifications(ctx, handler.taskId))).toContain('answers');
    } finally {
      questions.dispose();
    }
  });

  it('reports a dismissed question task without an output file', async () => {
    const ctx = await trackedAgent();
    const questions = controlQuestions(ctx);
    try {
      const { handler } = await startQuestionTaskInLoop(ctx, modelOf(ctx), QUESTION_INPUT);
      modelOf(ctx).script(say('notification ack'));
      questions.answer(null);
      await handler.wait();
      await drain(ctx, handler.taskId);
      const text = JSON.stringify(taskNotifications(ctx, handler.taskId));
      expect(text).toContain('dismissed');
      expect(text).not.toContain('output-file');
    } finally {
      questions.dispose();
    }
  });

  it('keeps the generic wording for question output that is not an answer payload', async () => {
    const ctx = await trackedAgent();
    const task = await startControlled(ctx);
    await completeControlled(ctx, task, 'not an answer payload');
    expect(JSON.stringify(taskNotifications(ctx, task.handler.taskId))).toContain('not an answer payload');
  });

  it('reports a failed question task with its reason and no answer block', async () => {
    const ctx = await trackedAgent();
    const completion = deferred<never>();
    const task = await startControlled(ctx, { completion: completion.promise });
    completion.reject(new Error('question failed'));
    modelOf(ctx).script(say('notification ack'));
    await task.handler.wait();
    await drain(ctx, task.handler.taskId);
    const text = JSON.stringify(taskNotifications(ctx, task.handler.taskId));
    expect(text).toContain('question failed');
    expect(text).not.toContain('[answers]');
  });

  it('enqueues completed process task notifications into the turn flow', async () => {
    const sh = controllableProcess();
    const ctx = await processContext(sh.proc);
    const { handler } = await startBashTaskInLoop(ctx, modelOf(ctx), { command: 'echo', description: 'process', run_in_background: true });
    modelOf(ctx).script(say('notification ack'));
    sh.write('process output\n');
    sh.finish(0);
    await handler.wait();
    await drain(ctx, handler.taskId);
    const processNotice = JSON.stringify(taskNotifications(ctx, handler.taskId));
    expect(processNotice).toContain('<output-preview');
    expect(processNotice).not.toContain('<output-file');
    expect(await ctx.get(IAgentTaskService).readOutput(handler.taskId)).toContain('process output');
  });

  it('enqueues stopped process task notifications into the turn flow', async () => {
    const sh = controllableProcess();
    const ctx = await processContext(sh.proc);
    const { handler } = await startBashTaskInLoop(ctx, modelOf(ctx), { command: 'sleep', description: 'process', run_in_background: true });
    modelOf(ctx).script(say('notification ack'));
    await ctx.get(IAgentTaskService).stop(handler.taskId, 'stop now');
    await drain(ctx, handler.taskId);
    expect(JSON.stringify(taskNotifications(ctx, handler.taskId))).toContain(handler.taskId);
  });

  it('TaskStopTool does not suppress the real terminal notification', async () => {
    const ctx = await trackedAgent();
    const task = await startControlled(ctx);
    modelOf(ctx).script(say('notification ack'));
    const result = await executeTool(ctx.get(ITaskStopTool), {
      turnId: 0,
      toolCallId: 'stop-call',
      args: { task_id: task.handler.taskId, reason: 'model requested stop' },
      signal: new AbortController().signal,
    });
    expect(result.isError ?? false).toBe(false);
    await drain(ctx, task.handler.taskId);
    expect(taskNotifications(ctx, task.handler.taskId)).toHaveLength(1);
  });

  it('TaskStopTool persists stop reason across reload', async () => {
    const ctx = await trackedAgent();
    const task = await startControlled(ctx);
    await executeTool(ctx.get(ITaskStopTool), {
      turnId: 0,
      toolCallId: 'stop-call',
      args: { task_id: task.handler.taskId, reason: 'persist this reason' },
      signal: new AbortController().signal,
    });
    await completeControlled(ctx, task);
    expect(JSON.stringify(await ctx.persistedWireRecords())).toContain('persist this reason');
    await ctx.expectResumeMatches();
  });

  it('TaskStopTool returns only stop status while partial output remains readable', async () => {
    const ctx = await trackedAgent();
    const task = await startControlled(ctx);
    task.write('partial agent output');
    const result = await executeTool(ctx.get(ITaskStopTool), {
      turnId: 0,
      toolCallId: 'stop-call',
      args: { task_id: task.handler.taskId },
      signal: new AbortController().signal,
    });
    expect(JSON.stringify(result)).not.toContain('partial agent output');
    await completeControlled(ctx, task);
    expect(await ctx.get(IAgentTaskService).readOutput(task.handler.taskId)).toContain('partial agent output');
  });

  it('TaskStopTool reports no text when a stopped agent task wrote none', async () => {
    const ctx = await trackedAgent();
    const task = await startControlled(ctx);
    await executeTool(ctx.get(ITaskStopTool), {
      turnId: 0,
      toolCallId: 'stop-call',
      args: { task_id: task.handler.taskId },
      signal: new AbortController().signal,
    });
    await completeControlled(ctx, task);
    expect(await ctx.get(IAgentTaskService).readOutput(task.handler.taskId)).toBe('');
  });

  it('TaskStopTool keeps the full result when the agent completes before the stop lands', async () => {
    const ctx = await trackedAgent();
    const task = await startControlled(ctx, { completion: Promise.resolve('complete result') });
    await task.handler.wait();
    const info = await ctx.get(IAgentTaskService).stop(task.handler.taskId);
    expect(info?.status).toBe('completed');
    await completeControlled(ctx, task);
    expect(JSON.stringify(taskNotifications(ctx, task.handler.taskId))).toContain('complete result');
  });

  it('keeps a stopped agent task partial output readable after reload', async () => {
    const ctx = await trackedAgent();
    const task = await startControlled(ctx);
    task.write('persisted partial output');
    await ctx.get(IAgentTaskService).stop(task.handler.taskId);
    await completeControlled(ctx, task);
    await ctx.expectResumeMatches();
    expect(await ctx.get(IAgentTaskService).readOutput(task.handler.taskId)).toContain('persisted partial output');
  });

  it('starts an occupied loop when no recovery work is pending and rejects new prompts', async () => {
    const info = { ...agentInfo(), terminalNotificationSuppressed: true };
    const records = taskHistoryRecords([info]);
    const ctx = await trackedAgent(
      taskServices(),
      sessionService(ISessionRunGate, {
        _serviceBrand: undefined,
        begin: () => {
          throw sessionOccupiedError('test-session');
        },
        tryAcquire: () => undefined,
        acquire: () => {
          throw sessionOccupiedError('test-session');
        },
        inFlightCount: () => 0,
      }),
      { persistence: new InMemoryWireRecordPersistence(records) },
    );
    await ctx.wire.open();
    const loop = ctx.get(IAgentLoopService);
    const createCompletion = vi.spyOn(ctx.get(IAgentTaskOutputService), 'createCompletion');
    await loop.ready();
    expect(createCompletion).not.toHaveBeenCalled();
    expect(modelOf(ctx).requests()).toEqual([]);
    expect(taskNotifications(ctx, info.taskId)).toEqual([]);
    expect((await ctx.persistedWireRecords()).filter((record) => record.type === 'turn.prompt')).toEqual([]);
    await expect(async () => loop.submit({
      role: 'user',
      content: [{ type: 'text', text: 'continue' }],
      attributes: { promptId: 'occupied-prompt', origin: { kind: 'user' } },
    })).rejects.toMatchObject({ code: ErrorCodes.SESSION_OCCUPIED });
    expect((await ctx.persistedWireRecords()).filter((record) => record.type === 'turn.prompt')).toEqual([]);
  });

  it('starts an occupied loop read-only when a running background task is restored as lost', async () => {
    const info = agentInfo({ status: 'running', endedAt: null });
    const records = taskHistoryRecords([info]);
    const ctx = await trackedAgent(
      taskServices(),
      sessionService(ISessionRunGate, {
        _serviceBrand: undefined,
        begin: () => {
          throw sessionOccupiedError('test-session');
        },
        tryAcquire: () => undefined,
        acquire: () => {
          throw sessionOccupiedError('test-session');
        },
        inFlightCount: () => 0,
      }),
      { persistence: new InMemoryWireRecordPersistence(records) },
    );
    await ctx.wire.open();
    const loop = ctx.get(IAgentLoopService);
    const createCompletion = vi.spyOn(ctx.get(IAgentTaskOutputService), 'createCompletion');
    await loop.ready();
    await loop.settled();
    expect(createCompletion).not.toHaveBeenCalled();
    expect(modelOf(ctx).requests()).toEqual([]);
    expect(taskNotifications(ctx, info.taskId)).toEqual([]);
    expect((await ctx.persistedWireRecords()).filter((record) => record.type === 'turn.prompt')).toEqual([]);
    await expect(async () => loop.submit({
      role: 'user',
      content: [{ type: 'text', text: 'continue' }],
      attributes: { promptId: 'occupied-prompt', origin: { kind: 'user' } },
    })).rejects.toMatchObject({ code: ErrorCodes.SESSION_OCCUPIED });
  });

  it('starts an occupied loop read-only after a prompt-only crash and replays notifications once when reloaded with the lock', async () => {
    const info = agentInfo();
    const notificationId = `task:${info.taskId}:${info.status}`;
    const crashCtx = await trackedAgent(taskServices());
    await restoreTaskHistory(crashCtx, [info], 'main', [{
      type: 'turn.prompt',
      agentId: 'main',
      origin: {
        kind: 'task', taskId: info.taskId, status: info.status, notificationId,
      },
      promptId: notificationId,
      turnId: 0,
      trigger: 'notify',
      input: [{ type: 'text', text: 'notification prompt' }],
    } as unknown as WireRecord]);
    await crashCtx.get(IAgentLoopService).settled();
    expect(modelOf(crashCtx).requests()).toEqual([]);
    expect(taskNotifications(crashCtx, info.taskId)).toHaveLength(1);
    expect(JSON.stringify(taskNotifications(crashCtx, info.taskId))).toContain('<notification');

    const seeded = await trackedAgent(taskServices());
    await seeded.restorePersisted();
    const records = [
      ...await seeded.persistedWireRecords(),
      ...taskHistoryRecords([info]),
    ];
    const readOnlyCtx = await trackedAgent(
      taskServices(),
      sessionService(ISessionRunGate, {
        _serviceBrand: undefined,
        begin: () => {
          throw sessionOccupiedError('test-session');
        },
        tryAcquire: () => undefined,
        acquire: () => {
          throw sessionOccupiedError('test-session');
        },
        inFlightCount: () => 0,
      }),
      { persistence: new InMemoryWireRecordPersistence(records) },
    );
    await readOnlyCtx.wire.open();
    const readOnlyLoop = readOnlyCtx.get(IAgentLoopService);
    const readOnlyCreateCompletion = vi.spyOn(readOnlyCtx.get(IAgentTaskOutputService), 'createCompletion');

    await readOnlyCtx.restorePersisted();
    await readOnlyLoop.settled();
    expect(readOnlyCreateCompletion).not.toHaveBeenCalled();
    expect(taskNotifications(readOnlyCtx, info.taskId)).toEqual([]);
    expect(modelOf(readOnlyCtx).requests()).toEqual([]);
    expect((await readOnlyCtx.persistedWireRecords()).filter((record) => record.type === 'turn.prompt')).toEqual([]);
    await expect(async () => readOnlyLoop.submit({
      role: 'user',
      content: [{ type: 'text', text: 'blocked' }],
      attributes: { promptId: 'blocked-prompt', origin: { kind: 'user' } },
    })).rejects.toMatchObject({ code: ErrorCodes.SESSION_OCCUPIED });
    expect((await readOnlyCtx.persistedWireRecords()).filter((record) => record.type === 'turn.prompt')).toEqual([]);

    const release = vi.fn();
    const reloadedCtx = await trackedAgent(
      taskServices(),
      sessionService(ISessionRunGate, {
        _serviceBrand: undefined,
        begin: () => {},
        tryAcquire: () => ({ sessionId: 'test-session', release }),
        acquire: () => ({ sessionId: 'test-session', release }),
        inFlightCount: () => 0,
      }),
      { persistence: new InMemoryWireRecordPersistence(records) },
    );
    await reloadedCtx.wire.open();
    const reloadedLoop = reloadedCtx.get(IAgentLoopService);
    const createCompletion = vi.spyOn(reloadedCtx.get(IAgentTaskOutputService), 'createCompletion');
    await reloadedCtx.restorePersisted();

    await reloadedLoop.settled();
    await reloadedLoop.ready();
    await reloadedLoop.settled();

    expect(createCompletion).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledTimes(1);
    expect(release.mock.invocationCallOrder[0]).toBeGreaterThan(createCompletion.mock.invocationCallOrder[0]!);
    expect(modelOf(reloadedCtx).requests()).toEqual([]);
    expect(taskNotifications(reloadedCtx, info.taskId)).toHaveLength(1);
    expect(JSON.stringify(taskNotifications(reloadedCtx, info.taskId))).toContain('<notification');
    expect((await reloadedCtx.persistedWireRecords()).filter((record) =>
      record.type === 'turn.prompt' &&
      (record['origin'] as { kind?: string } | undefined)?.kind === 'task'
    )).toHaveLength(1);
    expect((await reloadedCtx.persistedWireRecords()).filter((record) =>
      record.type === 'turn.ended' && record['stopReason'] === 'prompt_only'
    )).toHaveLength(1);
    expect((await reloadedCtx.persistedWireRecords()).filter((record) =>
      record.type === 'context.append_message' &&
      ((record['message'] as { origin?: { kind?: string } } | undefined)?.origin?.kind === 'task')
    )).toHaveLength(1);
  });

  it('replays restored terminal process task notifications when undelivered', async () => {
    const ctx = await trackedAgent(taskServices());
    const outputPath = join(
      ctx.get(ISessionContext).sessionDir,
      'agents',
      ctx.get(IAgentScopeContext).agentId,
      'tasks',
      'bash-done0000',
      'output.log',
    );
    await ctx.get(IAgentTaskOutputService).appendTaskOutput('bash-done0000', 'x'.repeat(3_000));
    await restoreTaskHistory(ctx, [processInfo()]);
    await ctx.get(IAgentLoopService).settled();
    expect(modelOf(ctx).requests()).toEqual([]);
    const text = JSON.stringify(taskNotifications(ctx, 'bash-done0000'));
    expect(taskNotifications(ctx, 'bash-done0000')).toHaveLength(1);
    expect(text).toContain('Background process completed');
    expect(text).toContain('<output-file');
    expect(text).toContain(outputPath);
    expect(text).not.toContain('restored shell output');
  });

  it('references persisted output larger than 2 KiB via output-file instead of inlining it', async () => {
    const ctx = await trackedAgent(taskServices());
    await ctx.get(IAgentTaskOutputService).appendTaskOutput('bash-done0000', 'x'.repeat(2_049));
    await restoreTaskHistory(ctx, [processInfo()]);
    await ctx.get(IAgentLoopService).settled();
    expect(modelOf(ctx).requests()).toEqual([]);
    const text = JSON.stringify(taskNotifications(ctx, 'bash-done0000'));
    expect(text).toContain('<output-file');
    expect(text).not.toContain('x'.repeat(64));
  });

  it('does not replay restored notifications already present in history', async () => {
    const ctx = await trackedAgent(taskServices());
    const info = processInfo();
    const preceding = [{
      type: 'context.append_message',
      message: {
        role: 'user',
        content: [{ type: 'text', text: 'already delivered' }],
        toolCalls: [],
        origin: {
          kind: 'task', taskId: info.taskId, status: 'completed', notificationId: `task:${info.taskId}:completed`,
        },
      },
    } as unknown as WireRecord];
    await restoreTaskHistory(ctx, [info], 'main', preceding);
    ctx.get(IAgentLoopService).flushReminders();
    expect(taskNotifications(ctx, info.taskId)).toHaveLength(1);
  });

  it('does not re-deliver a terminal task notification removed by undo when output is unavailable', async () => {
    const ctx = await trackedAgent();
    const task = await startControlled(ctx);
    await completeControlled(ctx, task);
    await ctx.get(IAgentConversationUndoService).undo(1);
    await ctx.get(IAgentLoopService).settled();
    expect(taskNotifications(ctx, task.handler.taskId)).toHaveLength(0);
    expect(taskNotifications(ctx)).toHaveLength(0);
  });

  it('preserves a queued notification when undo rejects an active turn', async () => {
    const ctx = await trackedAgent();
    const loop = ctx.get(IAgentLoopService);
    const task = await startControlled(ctx);
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    let release!: () => void;
    const canFinish = new Promise<void>((resolve) => {
      release = resolve;
    });
    const hook = loop.addLoopHook({
      id: 'test-notification-undo',
      point: 'step.starting',
      hook: async () => {
        markStarted();
        await canFinish;
      },
    });
    try {
      ctx.appendTurnExchange('kept prompt', 'kept answer');
      const { turn: active } = await submitPromptTurn(loop, {
        role: 'user',
        content: [{ type: 'text', text: 'remove me' }],
        attributes: { origin: { kind: 'user' } },
      });
      await started;
      task.resolve('done');
      await task.handler.wait();
      expect(loop.snapshot().hasPendingRequests).toBe(true);
      expect(taskNotifications(ctx, task.handler.taskId)).toEqual([]);

      await expect(ctx.get(IAgentConversationUndoService).undo(1)).rejects.toMatchObject({
        code: ErrorCodes.SESSION_BUSY,
        details: { reason: 'loop' },
      });
      expect(active.signal.aborted).toBe(false);

      modelOf(ctx).script(say('notification acknowledged'));
      release();
      await expect(active.result).resolves.toMatchObject({ type: 'completed' });
      await drain(ctx, task.handler.taskId);
    } finally {
      release();
      hook.dispose();
    }
  });

  it('does not double-notify newly lost restored agent tasks', async () => {
    const ctx = await trackedAgent(taskServices());
    const running = agentInfo({ status: 'running', endedAt: null });
    await restoreTaskHistory(ctx, [running]);
    await drain(ctx, running.taskId);
    await ctx.restore(await ctx.persistedWireRecords());
    await drain(ctx, running.taskId);
    expect(modelOf(ctx).requests()).toEqual([]);
    expect((await ctx.persistedWireRecords()).filter((record) => record.type === 'task.terminated')).toEqual([]);
  });

  it('does not repeat a restored lost-task notification already present in history', async () => {
    const ctx = await trackedAgent(taskServices());
    const info = agentInfo({ status: 'lost' });
    const preceding = [{
      type: 'context.append_message',
      message: {
        role: 'user',
        content: [{ type: 'text', text: '<notification>agent done lost.</notification>' }],
        toolCalls: [],
        origin: {
          kind: 'task', taskId: info.taskId, status: 'lost', notificationId: `task:${info.taskId}:lost`,
        },
      },
    } as unknown as WireRecord];
    await restoreTaskHistory(ctx, [info], 'main', preceding);
    await ctx.get(IAgentLoopService).settled();
    await restoreTaskHistory(ctx, [info], 'main', preceding);
    expect(taskNotifications(ctx, info.taskId)).toHaveLength(1);
  });

  it('does not duplicate a delivered legacy lost-task notification', async () => {
    const ctx = await trackedAgent(taskServices());
    const info = agentInfo({ status: 'lost' });
    const preceding = [{
      type: 'context.append_message',
      message: {
        role: 'user',
        content: [{ type: 'text', text: '<notification>agent done lost.</notification>' }],
        toolCalls: [],
        origin: {
          kind: 'task', taskId: info.taskId, status: 'lost', notificationId: `task:${info.taskId}:lost`,
        },
      },
    } as unknown as WireRecord];
    await restoreTaskHistory(ctx, [info], 'main', preceding);
    expect(taskNotifications(ctx, info.taskId)).toHaveLength(1);
  });

  it('restores a lost notification without synthesizing task termination', async () => {
    const ctx = await trackedAgent(taskServices());
    const running = agentInfo({ status: 'running', endedAt: null });
    await restoreTaskHistory(ctx, [running]);
    await drain(ctx, running.taskId);
    expect(modelOf(ctx).requests()).toEqual([]);
    expect((await ctx.persistedWireRecords()).filter((record) => record.type === 'task.terminated')).toEqual([]);
  });

  it('emits an observable append when an agent task notification is delivered', async () => {
    const ctx = await trackedAgent();
    const appended: unknown[] = [];
    ctx.get(IEventBus).subscribe(ContextAppendMessage, (event) => {
      if (event.message.origin?.kind === 'task') appended.push(event);
    });
    const task = await startControlled(ctx);
    await completeControlled(ctx, task);
    expect(appended).toHaveLength(1);
    expect(JSON.stringify(appended[0])).toContain(task.handler.taskId);
  });

  it('does not let an append subscriber failure interrupt notification delivery', async () => {
    const ctx = await trackedAgent();
    ctx.get(IEventBus).subscribe(ContextAppendMessage, () => {
      throw new Error('append subscriber failed');
    });
    const task = await startControlled(ctx);
    await completeControlled(ctx, task);
    expect(taskNotifications(ctx, task.handler.taskId)).toHaveLength(1);
  });

  it('emits observable appends for process task notifications', async () => {
    const sh = controllableProcess();
    const ctx = await processContext(sh.proc);
    const appended: unknown[] = [];
    ctx.get(IEventBus).subscribe(ContextAppendMessage, (event) => {
      if (event.message.origin?.kind === 'task') appended.push(event);
    });
    const { handler } = await startBashTaskInLoop(ctx, modelOf(ctx), { command: 'echo', description: 'done', run_in_background: true });
    modelOf(ctx).script(say('notification ack'));
    sh.finish(0);
    await handler.wait();
    await drain(ctx, handler.taskId);
    expect(appended).toHaveLength(1);
    expect(JSON.stringify(appended[0])).toContain(handler.taskId);
  });
});

describe('AgentTaskService — agent recovery notification bodies', () => {
  it('failed agent task body includes resume instructions with the correct agent_id', () => {
    const entry = createTaskCompletionEntry(
      agentInfo({ status: 'failed', stopReason: 'subagent crashed', agentId: 'agent-7' }),
      'call-agent',
      emptyOutputSnapshot(),
    );
    const text = entry.content.map((part) => part.type === 'text' ? part.text : '').join('');
    expect(text).toContain('agent_id="agent-7"');
    expect(text).toMatch(/Agent\(resume="agent-7"/);
    expect(text).toMatch(/agent_id.*NOT source_id|source_id.*NOT agent_id/);
  });

  it('completed agent task body does not add resume instructions', () => {
    const entry = createTaskCompletionEntry(
      agentInfo({ agentId: 'agent-8' }),
      'call-agent',
      emptyOutputSnapshot(),
    );
    const text = entry.content.map((part) => part.type === 'text' ? part.text : '').join('');
    expect(text).toContain('agent_id="agent-8"');
    expect(text).not.toMatch(/Agent\(resume="agent-8"/);
  });

  it('process task body never mentions resume', () => {
    const info = processInfo({ status: 'failed', exitCode: 1 });
    const entry = createTaskCompletionEntry(info, 'call-process', emptyOutputSnapshot());
    const text = entry.content.map((part) => part.type === 'text' ? part.text : '').join('');
    expect(text).not.toContain('agent_id=');
    expect(text).not.toMatch(/Agent\(resume=/);
    expect(text).toContain(`source_id="${info.taskId}"`);
  });
});
