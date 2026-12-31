import { appendFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'pathe';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { IAgentEnvironmentService } from '#/agent/environmentBinding/agentEnvironment';
import { IReadTool } from '#/features/files/tools/read/read';
import { IHostFileSystem } from '#/os/interface/hostFileSystem';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { ExternalFileBody } from '@moonshot-ai/core/tool/output-store';
import { createMapFs, stubPlanEnvironment } from '../../features/plan/stubs';
import { IAgentTaskService, type AgentTaskInfo } from '#/features/task/agent/task';
import { TaskOutputTool } from '#/features/task/tools/task-output/taskOutputTool';
import { FileStorageService } from '#/persistence/backends/node-fs/fileStorageService';
import { AgentTaskOutputService } from '#/features/task/agent/taskOutput';
import type { ProcessTaskInfo } from '#/features/task/agent/types';
import { ILogService } from '#/_base/log/log';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import {
  AgentTaskRequestService,
  AgentTaskService,
  type IAgentTaskHistoryService,
} from '#/features/task/agent/taskService';
import {
  createAgentTaskPersistence,
  createTaskChannel,
  startControlledTask,
  taskHistoryRecords,
  type TaskChannel,
} from './stubs';
import { agentService, homeDirServices, hostEnvironmentServices, openTestAgent, taskServices } from '../../harness';
import { hostPathClass } from '../../mcpCore/stubs';
import {
  executeTool,
  runNativeTool,
  stubNativeTool,
  toolResultText,
  type TestNativeToolContext,
} from '../../tools/fixtures/execute-tool';

const loopStub = { history: () => [] };
const reminderStub = { register: () => ({ dispose: () => {} }) };

interface TaskServiceFixture {
  readonly channel: TaskChannel;
  readonly manager: IAgentTaskService;
  readonly persistence: ReturnType<typeof createAgentTaskPersistence>;
}

function createTaskService(homedir: string): TaskServiceFixture {
  const persistence = createAgentTaskPersistence(homedir);
  const channel = createTaskChannel({ persistence });
  return { channel, manager: channel.service, persistence };
}

function restoredTaskService(channel: TaskChannel, infos: readonly AgentTaskInfo[]) {
  const reduced = new AgentTaskService('main');
  reduced.restore(taskHistoryRecords(infos));
  const history: IAgentTaskHistoryService = {
    _serviceBrand: undefined,
    getTask: (taskId) => reduced.get(taskId),
    list: (activeOnly, limit) => reduced.list(activeOnly, limit),
    values: () => reduced.values(),
    reconcile: async () => {},
  };
  return {
    history,
    manager: new AgentTaskRequestService(channel.toolExecutor, history, channel.outputs, loopStub as never, reminderStub as never),
  };
}

async function registerProcess(channel: TaskChannel, output: string, description: string): Promise<string> {
  const task = await startControlledTask(channel, {
    description,
    output,
    completion: Promise.resolve(''),
  });
  return task.handler.taskId;
}

function toolContext<Input>(toolCallId: string, args: Input): TestNativeToolContext<Input> {
  return { turnId: 0, toolCallId, args, signal: new AbortController().signal };
}

function outputString(result: { readonly output: string | readonly unknown[] }): string {
  return typeof result.output === 'string' ? result.output : JSON.stringify(result.output);
}

async function waitForOutput(manager: IAgentTaskService, taskId: string, expected: string): Promise<void> {
  for (let i = 0; i < 20; i++) {
    const output = await manager.readOutput(taskId);
    if (output.includes(expected)) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`Timed out waiting for output: ${expected}`);
}

describe('AgentTaskService — readOutput / getOutputSnapshot', () => {
  let sessionDir: string;
  let fixture: TaskServiceFixture;
  let manager: IAgentTaskService;
  let persistence: ReturnType<typeof createAgentTaskPersistence>;

  beforeEach(() => {
    sessionDir = mkdtempSync(join(tmpdir(), 'bpm-output-'));
    fixture = createTaskService(sessionDir);
    manager = fixture.manager;
    persistence = fixture.persistence;
  });

  afterEach(() => {
    rmSync(sessionDir, { recursive: true, force: true });
  });

  it('catches up a direct file watch if the writer closes before the first tail is delivered', async () => {
    const id = 'bash-watch002';
    const writer = persistence.openExternalFile(id);
    const path = persistence.taskOutputPhysicalPath(id);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, '始');
    let cursor: number | undefined;
    const chunks: [string, number][] = [];
    const stop = persistence.followTaskOutput(id, () => cursor, (text, offset) => chunks.push([text, offset]));
    try {
      const first = await persistence.readTaskOutputTail(id, 16);
      writeFileSync(path, '尾', { flag: 'a' });
      await writer.close();
      cursor = first!.offset + first!.data.byteLength;
      await vi.waitFor(() => expect(chunks).toEqual([['尾', 3]]));
    } finally {
      stop();
    }
  });

  it.each(['ordinary', 'external'])('keeps early readers through the last %s write and releases the log after unwatch', async (mode) => {
    const service = new AgentTaskOutputService(
      new FileStorageService(sessionDir),
      { sessionDir, scope: () => 'session' } as unknown as ISessionContext,
      { agentId: 'main', scope: () => 'agent' } as unknown as IAgentScopeContext,
      undefined,
      { error: vi.fn() } as unknown as ILogService,
    );
    const id = 'bash-watch001';
    const first: [string, number][] = [];
    const second: [string, number][] = [];
    const stopFirst = service.followTaskOutput(id, 0, (text, offset) => first.push([text, offset]));
    const stopSecond = service.followTaskOutput(id, () => 0, (text, offset) => second.push([text, offset]));
    const path = service.taskOutputPhysicalPath(id);
    const writer = mode === 'external' ? service.openExternalFile(id) : service.open(id);
    if (mode === 'external') {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, '始');
      await writer.drain?.();
    } else {
      writer.append('始');
    }
    stopFirst();
    stopFirst();
    if (mode === 'external') writeFileSync(path, '尾', { flag: 'a' });
    else writer.append('尾');
    await writer.close();
    stopSecond();
    expect(first).toEqual([['始', 0]]);
    expect(second).toEqual([['始', 0], ['尾', 3]]);
    writeFileSync(path, 'replacement');
    const next = service.open(id);
    expect(next.append('!')).toBe(11);
    await next.close();
    expect((await service.readTaskOutputSnapshot(id, 20))?.preview).toBe('replacement!');
  });

  it('getOutputSnapshot returns output.log path when persisted output exists', async () => {
    const taskId = await registerProcess(fixture.channel, 'hello\n', 'demo');

    await waitForOutput(manager, taskId, 'hello');
    const snapshot = await manager.getOutputSnapshot(taskId, 1_000);
    await manager.wait(taskId);

    expect(snapshot.outputPath).toBeDefined();
    expect(snapshot.outputPath).toContain(sessionDir);
    expect(snapshot.outputPath).toContain(taskId);
    expect(snapshot.outputPath!.endsWith('output.log')).toBe(true);
    expect(snapshot.fullOutputAvailable).toBe(true);
  });

  it('reads the actual server-local fallback under a remote binding without exposing unrelated host files', async () => {
    const remoteFiles = new Map<string, string>();
    const remoteFs = createMapFs(remoteFiles, {
      mkdir: async () => { throw new Error('remote offline'); },
      writeText: async () => { throw new Error('remote offline'); },
      appendText: async () => { throw new Error('remote offline'); },
    });
    const environment = stubPlanEnvironment({ fs: remoteFs, tempDir: '/remote/tmp' });
    const remoteCtx = await openTestAgent([
      homeDirServices(join(sessionDir, 'remote-home')),
      hostEnvironmentServices(join(sessionDir, 'remote-home'), hostPathClass),
      taskServices(),
      agentService(IAgentEnvironmentService, environment),
    ]);
    const remoteFixture = createTaskService(join(sessionDir, 'remote-home'));
    const remoteManager = remoteFixture.manager;
    try {
      const id = await registerProcess(remoteFixture.channel, 'retained local output\n', 'demo');
      await remoteManager.wait(id);
      const snapshot = await remoteManager.getOutputSnapshot(id, 1_000);
      expect(snapshot.outputPath).toBe(join(remoteCtx.get(ISessionContext).sessionDir, 'agents', 'main', 'tasks', id, 'output.log'));
      const acquire = vi.spyOn(environment, 'acquire').mockImplementation(() => { throw new Error('remote disconnected'); });
      const read = remoteCtx.get(IReadTool);
      const result = await executeTool(read, toolContext('read_local_fallback', { path: snapshot.outputPath! }));
      expect(result.outcome.type).toBe('success');
      expect(toolResultText(result)).toContain('retained local output');
      expect(acquire).not.toHaveBeenCalled();
      acquire.mockRestore();
      const current = remoteCtx.get(ISessionContext).sessionDir;
      const unrelated = [
        join(current, 'private.txt'),
        join(current, 'agents', 'another-agent', 'tasks', id, 'output.log'),
        join(current, '..', 'another-session', 'agents', 'main', 'tasks', id, 'output.log'),
      ];
      const host = remoteCtx.get(IHostFileSystem);
      for (const path of unrelated) {
        await host.mkdir(path.slice(0, path.lastIndexOf('/')), { recursive: true });
        await host.writeText(path, 'host secret');
        remoteFiles.set(path, 'remote counterpart');
        const other = await executeTool(read, toolContext('read_not_local', { path }));
        expect(other.outcome.type).toBe('success');
        expect(toolResultText(other)).toContain('remote counterpart');
        expect(toolResultText(other)).not.toContain('host secret');
      }
    } finally {
      await remoteCtx.dispose();
    }
  });

  it('getOutputSnapshot truncates large persisted output to a tail preview with paging metadata', async () => {
    const head = 'HEAD-MARKER\n';
    const tail = 'TAIL-MARKER\n';
    const output = head + 'x'.repeat(200 * 1024) + tail;
    const taskId = await registerProcess(fixture.channel, output, 'large');

    await manager.wait(taskId);
    const snapshot = await manager.getOutputSnapshot(taskId, 32 * 1024);

    expect(snapshot.outputPath).toBeDefined();
    expect(snapshot.outputSizeBytes).toBe(Buffer.byteLength(output));
    expect(snapshot.previewBytes).toBe(32 * 1024);
    expect(snapshot.truncated).toBe(true);
    expect(snapshot.fullOutputAvailable).toBe(true);
    expect(snapshot.preview).toContain(tail);
    expect(snapshot.preview).not.toContain(head);
  });

  it('getOutputSnapshot returns empty content without creating a log for a silent task', async () => {
    const taskId = await registerProcess(fixture.channel, '', 'silent task');

    await manager.wait(taskId);
    const snapshot = await manager.getOutputSnapshot(taskId, 1_000);

    expect(snapshot.preview).toBe('');
    expect(snapshot.outputSizeBytes).toBe(0);
    expect(existsSync(persistence.taskOutputFile(taskId))).toBe(false);
  });

  it('getOutputSnapshot returns an empty snapshot for unknown task ids', async () => {
    await expect(manager.getOutputSnapshot('bash-deadbeef', 1_000)).resolves.toEqual({
      outputSizeBytes: 0,
      previewBytes: 0,
      truncated: false,
      fullOutputAvailable: false,
      preview: '',
    });
  });

  it('readOutput returns live ring-buffer content while task is in memory', async () => {
    const taskId = await registerProcess(fixture.channel, 'live content\n', 'demo');

    await waitForOutput(manager, taskId, 'live content');

    expect(await manager.readOutput(taskId)).toContain('live content');
    await manager.wait(taskId);
  });

  it('readOutput keeps earlier live chunks when more output is persisted', async () => {
    const taskId = await registerProcess(fixture.channel, 'ring-only\n', 'demo');

    await waitForOutput(manager, taskId, 'ring-only');
    await manager.wait(taskId);
    await persistence.appendTaskOutput(taskId, 'disk-only\n');

    const output = await manager.readOutput(taskId);
    expect(output).toContain('ring-only');
    expect(output).toContain('disk-only');
  });

  it('readOutput falls back to disk for historical tasks', async () => {
    const taskId = await registerProcess(fixture.channel, 'persisted line\n', 'demo');
    await waitForOutput(manager, taskId, 'persisted line');
    const info = await manager.wait(taskId);
    if (info === undefined) throw new Error('missing completed task');

    const freshFixture = createTaskService(sessionDir);
    const fresh = restoredTaskService(freshFixture.channel, [info]).manager;

    expect(await fresh.readOutput(taskId)).toContain('persisted line');
  });

  it('TaskOutputTool reads persisted output for a historical task loaded after restart', async () => {
    const taskId = await registerProcess(fixture.channel, 'persisted output\n', 'persist output test');
    await waitForOutput(manager, taskId, 'persisted output');
    const info = await manager.wait(taskId);
    if (info === undefined) throw new Error('missing completed task');

    const freshFixture = createTaskService(sessionDir);
    const fresh = restoredTaskService(freshFixture.channel, [info]);
    const result = await runNativeTool(
      new TaskOutputTool(
        freshFixture.channel.toolExecutor,
        fresh.manager,
        { track2: () => {} } as never,
        { getGoal: () => ({ goal: null }) } as never,
        { agentId: 'main' } as never,
      ),
      toolContext('task_output_restored', { task_id: taskId }),
    );
    const output = outputString(result);

    expect(result.isError ?? false).toBe(false);
    expect(output).toContain('status: completed');
    expect(output).toContain('output_path:');
    expect(output).toContain('persisted output');

    const logPath = freshFixture.channel.outputs.taskOutputPhysicalPath(taskId);
    const emoji = Buffer.from('🙂', 'utf8');
    appendFileSync(logPath, emoji.subarray(0, 2));
    const partial = await fresh.manager.readIncrementalOutput(taskId);
    expect(partial).toBeDefined();
    expect(partial!.newOutput).not.toContain('\uFFFD');
    expect(partial!.newOutput).toBe('');

    appendFileSync(logPath, emoji.subarray(2));
    appendFileSync(logPath, Buffer.from(' done\n', 'utf8'));
    const completed = await fresh.manager.readIncrementalOutput(taskId);
    expect(completed).toBeDefined();
    expect(completed!.newOutput).toBe('🙂 done\n');
    expect(completed!.newOutput).not.toContain('\uFFFD');
    expect(completed!.oldOutput).toContain('persisted output');
  });

  it('counts the full unread prefix as omitted on the first incremental read of a large persisted log', async () => {
    const taskId = await registerProcess(fixture.channel, 'seed\n', 'large persisted log');
    await waitForOutput(manager, taskId, 'seed');
    const info = await manager.wait(taskId);
    if (info === undefined) throw new Error('missing completed task');

    const freshFixture = createTaskService(sessionDir);
    const fresh = restoredTaskService(freshFixture.channel, [info]);
    const logPath = freshFixture.channel.outputs.taskOutputPhysicalPath(taskId);
    const totalBytes = 100 * 1024;
    writeFileSync(logPath, `${'x'.repeat(totalBytes - 5)}TAIL\n`);

    const first = await fresh.manager.readIncrementalOutput(taskId);
    expect(first).toBeDefined();
    expect(first!.newStartBytes).toBe(totalBytes - 32 * 1024);
    expect(first!.omittedBytes).toBe(totalBytes - 32 * 1024);
    expect(first!.newOutput).toContain('TAIL\n');
  });

  it('keeps the first line of an unfinished agent result when the saved log has no notice', async () => {
    const taskId = 'agent-saved001';
    const finding = 'checkout.ts:73: total mismatch';
    const restored = restoredTaskService(fixture.channel, [{
      taskId, kind: 'agent', status: 'lost', description: 'Investigate checkout', startedAt: 0, endedAt: 1,
    }]);
    await persistence.appendTaskOutput(taskId, finding + 'x'.repeat(32 * 1024));
    const tool = new TaskOutputTool(
      fixture.channel.toolExecutor, restored.manager,
      { track2: () => {} } as never,
      { getGoal: () => ({ goal: null }) } as never,
      { agentId: 'main' } as never,
    );
    const output = outputString(await runNativeTool(tool, toolContext('saved_agent', { task_id: taskId })));
    expect(output).toContain(finding);
    expect(output).toContain('[partial output]');
  });

  it('counts the omitted bytes up to the first complete character of a new preview', async () => {
    const prefix = 'build started\n错';
    const tail = '误\n' + 'x'.repeat(32 * 1024 - 6) + '\n';
    const taskId = await registerProcess(fixture.channel, prefix + tail, 'compiler diagnostics');
    await manager.wait(taskId);

    const first = await manager.readIncrementalOutput(taskId);
    expect(first?.newOutput).toBe(tail);
    expect(first?.newStartBytes).toBe(Buffer.byteLength(prefix));
    expect(first?.omittedBytes).toBe(Buffer.byteLength(prefix));
    expect(first?.oldOutput).toBe('');
    expect(first?.cursorBytes).toBe(Buffer.byteLength(prefix + tail));
  });

  it('does not invent characters when the prior output starts outside the retained bytes', async () => {
    const taskId = await registerProcess(fixture.channel, '构建中', 'build');
    await manager.wait(taskId);
    await manager.readIncrementalOutput(taskId);
    const log = fixture.channel.outputs.taskOutputPhysicalPath(taskId);
    // Leave just the last two bytes of the previous character in the tail buffer.
    const appended = '编译中'.repeat(4096) + '完成';
    appendFileSync(log, appended);
    const next = await manager.readIncrementalOutput(taskId);
    expect(next?.oldOutput).toBe('');
    expect(next?.newOutput).not.toContain('\uFFFD');
    expect(next?.newOutput).toMatch(/完成$/);
    expect(next?.omittedBytes).toBe(4 * 1024 + 8);
    expect(next?.newOutputBytes).toBe(Buffer.byteLength(appended) - (4 * 1024 + 8));
  });

  it('handler observation reports contiguous UTF-8 byte offsets', async () => {
    const chunks: { offset: number; text: string }[] = [];
    const output = '  VITE ready\n  ➜  Local: http://localhost:5173/\n';
    const controlled = await startControlledTask(fixture.channel, {
      description: 'dev server',
      completion: Promise.resolve(''),
    });
    const unobserve = controlled.handler.observe((event) => {
      if (event.type === 'output') chunks.push({ offset: event.offset, text: event.text });
    });
    controlled.write(output);
    controlled.resolve('');
    const taskId = controlled.handler.taskId;

    await manager.wait(taskId);
    unobserve();

    expect(chunks.map((chunk) => chunk.text).join('')).toBe(output);
    let expectedOffset = 0;
    for (const chunk of chunks) {
      expect(chunk.offset).toBe(expectedOffset);
      expectedOffset += Buffer.byteLength(chunk.text, 'utf-8');
    }
    expect(expectedOffset).toBe(Buffer.byteLength(output, 'utf-8'));
  });

  it('readOutputTail returns the persisted tail bytes with their offset', async () => {
    const output = 'HEAD\n' + 'x'.repeat(200 * 1024) + '➜ TAIL\n';
    const taskId = await registerProcess(fixture.channel, output, 'large');

    await manager.wait(taskId);
    const tail = await manager.readOutputTail(taskId, 4096);

    const total = Buffer.byteLength(output, 'utf-8');
    expect(tail.offset).toBe(total - 4096);
    expect(tail.data.byteLength).toBe(4096);
    expect(Buffer.from(tail.data).toString('utf-8').endsWith('➜ TAIL\n')).toBe(true);
  });

  it('readOutputTail returns the complete tail for short output', async () => {
    const taskId = await registerProcess(fixture.channel, 'short ➜ line\n', 'demo');

    await waitForOutput(manager, taskId, 'short');
    const tail = await manager.readOutputTail(taskId, 4096);

    expect(tail.offset).toBe(0);
    expect(Buffer.from(tail.data).toString('utf-8')).toBe('short ➜ line\n');
    await manager.wait(taskId);
  });

  it('readOutputTail returns nothing for unknown task ids', async () => {
    const tail = await manager.readOutputTail('bash-deadbeef', 4096);

    expect(tail.offset).toBe(0);
    expect(tail.data.byteLength).toBe(0);
  });

  it('readOutput respects tail length', async () => {
    const taskId = await registerProcess(fixture.channel, 'aaaaa-bbbbb-ccccc-ddddd', 'demo');

    await waitForOutput(manager, taskId, 'ddddd');

    expect(await manager.readOutput(taskId, 5)).toBe('ddddd');
    await manager.wait(taskId);
  });

  it('readOutput returns the full output for a nonpositive tail', async () => {
    const taskId = await registerProcess(fixture.channel, 'aaaaa-bbbbb-ccccc-ddddd', 'demo');

    await waitForOutput(manager, taskId, 'ddddd');

    const full = await manager.readOutput(taskId);
    expect(await manager.readOutput(taskId, 0)).toBe(full);
    expect(await manager.readOutput(taskId, -7)).toBe(full);
    await manager.wait(taskId);
  });

  it('readOutput does not split a surrogate pair at the tail boundary', async () => {
    const emoji = String.fromCodePoint(0x1f600);
    const taskId = await registerProcess(fixture.channel, `aaaaa-bbbbb-${emoji}cc`, 'demo');

    await waitForOutput(manager, taskId, 'cc');

    expect(await manager.readOutput(taskId, 3)).toBe('cc');
    expect(await manager.readOutput(taskId, 2)).toBe('cc');
    expect(await manager.readOutput(taskId, 4)).toBe(`${emoji}cc`);
    await manager.wait(taskId);
  });

  it('readOutput reads a bounded async tail window for a live external-file task', async () => {
    const emoji = String.fromCodePoint(0x1f600);
    const payload = `HEAD\n${'x'.repeat(2 * 1024 * 1024)}${'世界'.repeat(1500)}${emoji}cc`;
    const live = await startExternalFileTask(fixture, payload);
    const previewSpy = vi.spyOn(ExternalFileBody.prototype, 'preview');
    const probe = await open(live.logPath, 'r');
    const proto = Object.getPrototypeOf(probe) as { read: (...args: unknown[]) => Promise<unknown> };
    await probe.close();
    const readSpy = vi.spyOn(proto, 'read');
    try {
      expect(await manager.readOutput(live.taskId, 2)).toBe('cc');
      expect(await manager.readOutput(live.taskId, 3)).toBe('cc');
      expect(await manager.readOutput(live.taskId, 4)).toBe(`${emoji}cc`);
      expect(await manager.readOutput(live.taskId, 100)).toBe(`${'世界'.repeat(48)}${emoji}cc`);
      expect(await manager.readOutput(live.taskId, 101)).toBe(`界${'世界'.repeat(48)}${emoji}cc`);
      expect(previewSpy).not.toHaveBeenCalled();
      const lengths = readSpy.mock.calls.map((call) => Number(call[2]));
      expect(lengths.length).toBeGreaterThan(0);
      expect(Math.max(...lengths)).toBeLessThanOrEqual(101 * 3 + 3);
    } finally {
      previewSpy.mockRestore();
      readSpy.mockRestore();
      live.release();
      await manager.wait(live.taskId);
    }
  });

  it('readOutput reads persisted output for a foreground task whose handler was released', async () => {
    const output = 'foreground-only output 世界😀\n';
    const taskId = await registerProcess(fixture.channel, output, 'foreground');
    await manager.wait(taskId);
    fixture.channel.toolExecutor.release(taskId);

    expect(manager.getTask(taskId)).toBeUndefined();
    expect(await manager.readOutput(taskId, 4)).toBe('界😀\n');
    expect(await manager.readOutput(taskId)).toBe(output);
    const tail = await manager.readOutputTail(taskId, 64);
    expect(Buffer.from(tail.data).toString('utf8')).toBe(output);
  });

  it('readOutput without a positive tail reads a live external-file task asynchronously', async () => {
    const payload = 'alpha\nbeta 世界😀\n';
    const live = await startExternalFileTask(fixture, payload);
    const previewSpy = vi.spyOn(ExternalFileBody.prototype, 'preview');
    const probe = await open(live.logPath, 'r');
    const proto = Object.getPrototypeOf(probe) as { read: (...args: unknown[]) => Promise<unknown> };
    await probe.close();
    const readSpy = vi.spyOn(proto, 'read');
    try {
      expect(await manager.readOutput(live.taskId)).toBe(payload);
      expect(await manager.readOutput(live.taskId, 0)).toBe(payload);
      expect(previewSpy).not.toHaveBeenCalled();
      expect(readSpy).toHaveBeenCalled();
    } finally {
      previewSpy.mockRestore();
      readSpy.mockRestore();
      live.release();
      await manager.wait(live.taskId);
    }
  });
});

async function startExternalFileTask(
  fixture: TaskServiceFixture,
  payload: string,
): Promise<{ readonly taskId: string; readonly logPath: string; readonly release: () => void }> {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let markReady!: (taskId: string) => void;
  const ready = new Promise<string>((resolve) => { markReady = resolve; });
  const toolCallId = `external-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const tool = stubNativeTool({
    name: 'ExternalFileTask',
    description: 'External file task',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    prepared: {
      approvalRule: 'ExternalFileTask',
      stop: () => release(),
    },
    execute: async (ctx) => {
      ctx.useOutputFile();
      ctx.set({
        task: { kind: 'question', description: 'external file', questionCount: 1, toolCallId: ctx.call.id },
      });
      const logPath = fixture.persistence.taskOutputPhysicalPath(ctx.taskId);
      mkdirSync(dirname(logPath), { recursive: true });
      writeFileSync(logPath, payload);
      ctx.detach('detached');
      markReady(ctx.taskId);
      await gate;
      return { output: '' };
    },
  });
  fixture.channel.raw.addExecute(tool);
  const handler = fixture.channel.raw.execute({
    type: 'function',
    id: toolCallId,
    name: 'ExternalFileTask',
    arguments: '{}',
  }, { origin: 'loop', turnId: 0 });
  fixture.channel.handlers.set(handler.taskId, handler);
  const taskId = await ready;
  return { taskId, logPath: fixture.persistence.taskOutputPhysicalPath(taskId), release };
}


describe('completion notification inline output', () => {
  const taskId = 'bash-a1b2c3d4';
  const cases: ReadonlyArray<{
    readonly label: string;
    readonly payload: string;
    readonly contains: readonly string[];
    readonly absent: readonly string[];
  }> = [
    {
      label: 'small text',
      payload: 'small result value\n',
      contains: ['<output-preview', 'truncated="false"', 'small result value'],
      absent: ['<output-file', 'Read the output file'],
    },
    {
      label: 'xml special chars',
      payload: 'a < b & c\n',
      contains: ['<output-preview', 'a &lt; b &amp; c'],
      absent: ['<output-file'],
    },
    {
      label: 'exactly 2048 bytes',
      payload: 'x'.repeat(2_048),
      contains: ['<output-preview'],
      absent: ['<output-file'],
    },
    {
      label: '2049 bytes',
      payload: 'x'.repeat(2_049),
      contains: ['<output-file'],
      absent: ['<output-preview', 'x'.repeat(64)],
    },
    {
      label: 'multibyte text over 2048 bytes',
      payload: '字'.repeat(683),
      contains: ['<output-file'],
      absent: ['<output-preview', '字字'],
    },
    {
      label: 'empty output',
      payload: '',
      contains: ['task.completed'],
      absent: ['<output-preview'],
    },
  ];

  it.each(cases)('$label chooses inline vs file for completion notification', async ({ payload, contains, absent }) => {
    const dir = mkdtempSync(join(tmpdir(), 'task-notify-inline-'));
    try {
      const service = new AgentTaskOutputService(
        new FileStorageService(dir),
        { sessionDir: dir, scope: () => 'session' } as unknown as ISessionContext,
        { agentId: 'main', scope: () => 'agent' } as unknown as IAgentScopeContext,
        undefined,
        { error: vi.fn() } as unknown as ILogService,
      );
      await service.appendTaskOutput(taskId, payload);
      const info: ProcessTaskInfo = {
        kind: 'process',
        taskId,
        description: 'test task',
        status: 'completed',
        detached: true,
        startedAt: 100,
        endedAt: 200,
        command: 'echo test',
        pid: 42,
        exitCode: 0,
        parentToolCallId: 'call-1',
      };
      const entry = await service.createCompletion(info, 'call-1');
      const text = entry.content.map((part) => ('text' in part ? part.text : '')).join('');
      expect(text).toContain('task.completed');
      expect(contains.every((snippet) => text.includes(snippet))).toBe(true);
      expect(absent.every((snippet) => !text.includes(snippet))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
