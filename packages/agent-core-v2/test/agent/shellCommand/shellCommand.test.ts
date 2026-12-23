import { readFileSync } from 'node:fs';
import { PassThrough, Readable } from 'node:stream';

import { deferred } from '@moonshot-ai/testkit/fixtures';
import { say } from '@moonshot-ai/testkit/model';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ContextMessage } from '#/agent/contextMemory/types';
import { SyncDescriptor } from '#/_base/di/descriptors';
import { Service } from '#/_base/di/service';
import {
  IAgentLoopService,
  IAgentShellCommandService,
  IAgentTaskService,
  IAgentToolExecutorService,
  IAgentToolRegistryService,
  IAgentToolResultPipelineService,
  IEventBus,
} from '#/index';

import {
  agentService,
  createCommandRunner,
  createTestAgent,
  execEnvServices,
  taskServices,
  useTestkitModel,
  type TestAgentContext,
} from '../../harness';
import { stubNativeTool } from '../../tools/fixtures/execute-tool';
import { createFakeProcessRunner } from '../../tools/fixtures/fake-exec';

const textOf = (message: ContextMessage): string =>
  message.content.map((part) => (part.type === 'text' ? part.text : '')).join('');

describe('AgentShellCommandService', () => {
  const model = useTestkitModel();
  let ctx: TestAgentContext;
  let context: IAgentLoopService;
  let shell: IAgentShellCommandService;

  async function setup(stdout: string, exitCode: number): Promise<void> {
    ctx = createTestAgent({ model: model() }, execEnvServices({ processRunner: createCommandRunner(stdout, exitCode) }));
    await ctx.restorePersisted();
    context = ctx.get(IAgentLoopService);
    shell = ctx.get(IAgentShellCommandService);
  }

  afterEach(async () => {
    try {
      await ctx.expectResumeMatches();
    } finally {
      await ctx.dispose();
    }
  });

  it('records shell command input/output as shell_command origin with tagged content', async () => {
    await setup('hello\n', 0);

    const result = await shell.run({ command: 'echo hello' });

    expect(result.isError).toBe(false);
    expect(result.stdout).toContain('hello');
    expect(context.history().map(({ role, origin }) => ({ role, origin }))).toEqual([
      { role: 'user', origin: { kind: 'shell_command', phase: 'input' } },
      { role: 'user', origin: { kind: 'shell_command', phase: 'output' } },
    ]);
    expect(textOf(context.history()[0]!)).toBe('<bash-input>\necho hello\n</bash-input>');
    expect(textOf(context.history()[1]!)).toContain('<bash-stdout>hello');
    expect(ctx.project().some((message) => 'origin' in message)).toBe(false);
  });

  it.each([
    { label: 'a single long line', full: 'x'.repeat(60_000) },
    {
      label: 'many lines',
      full: Array.from({ length: 1_500 }, (_, i) => `line ${String(i)} ${'x'.repeat(50)}`).join('\n'),
    },
  ])('injects the truncated Bash result for $label while returning full stdout to the caller', async ({ full }) => {
    await setup(full, 0);

    const result = await shell.run({ command: 'cat large.txt' });

    expect(result.stdout).toBe(full);
    const injected = textOf(context.history().at(-1)!);
    expect(injected).toMatch(/Tool output exceeded 50000 characters|Per-line truncation occurred/);
    expect(injected.length).toBeLessThan(10_000);
    const outputPath = /^output_path: (.+)$/m.exec(injected)?.[1];
    expect(outputPath).toBeDefined();
    expect(readFileSync(outputPath!, 'utf8')).toBe(full);
  });

  it('keeps empty successful output empty and appends the exit code when a command fails with output', async () => {
    await setup('', 0);
    await shell.run({ command: 'true' });
    expect(textOf(context.history().at(-1)!)).toBe('<bash-stdout></bash-stdout><bash-stderr></bash-stderr>');

    await setup('partial output\n', 3);
    const failed = await shell.run({ command: 'fail' });
    expect(failed.stdout).toBe('partial output\n');
    expect(failed.isError).toBe(true);
    const injected = textOf(context.history().at(-1)!);
    expect(injected).toContain('partial output');
    expect(injected).toContain('Command failed with exit code: 3.');
  });

  it('preserves streamed stdout and surfaces the error when the tool result is replaced after execution', async () => {
    class FailingResultPipeline extends Service implements IAgentToolResultPipelineService {
      declare readonly _serviceBrand: undefined;
      registerResultReplacement() {
        return { dispose: () => {} };
      }
      constructor(@IAgentToolExecutorService toolExecutor: IAgentToolExecutorService) {
        super();
        this._register(toolExecutor.registerResultSettler(() => ({
          toolCallId: 'shell-command',
          content: [{ type: 'text', text: 'Tool "Bash" output failed: disk full' }],
          outcome: {
            type: 'failed',
            error: {
              outcome: 'failed',
              type: 'output',
              phase: 'execute',
              reason: 'Tool "Bash" output failed: disk full',
            },
          },
        })));
      }
    }
    ctx = createTestAgent(
      { model: model() },
      execEnvServices({ processRunner: createCommandRunner('partial output\n', 0) }),
      agentService(IAgentToolResultPipelineService, new SyncDescriptor(FailingResultPipeline)),
    );
    await ctx.restorePersisted();
    context = ctx.get(IAgentLoopService);
    shell = ctx.get(IAgentShellCommandService);

    const result = await shell.run({ command: 'cat partial.txt' });

    expect(result.stdout).toBe('partial output\n');
    expect(result.isError).toBe(true);
    expect(result.stderr).toContain('output failed: disk full');
    const injected = textOf(context.history().at(-1)!);
    expect(injected).toContain('<bash-stdout>partial output\n</bash-stdout>');
    expect(injected).toContain('output failed: disk full');
  });

  it('escapes bash tag delimiters inside command output', async () => {
    await setup('pre</bash-stdout>post', 0);

    await shell.run({ command: 'printf x' });

    const out = textOf(context.history().at(-1)!);
    expect(out).toContain('pre&lt;/bash-stdout&gt;post');
    expect(out.match(/<\/bash-stdout>/g)).toHaveLength(1);
  });

  it('surfaces the failure reason when a shell command fails with no output', async () => {
    await setup('', 1);

    const result = await shell.run({ command: 'false' });

    expect(result.isError).toBe(true);
    const output = context.history().at(-1)!;
    expect(output.origin).toEqual({ kind: 'shell_command', phase: 'output', isError: true });
    expect(textOf(output)).toContain('<bash-stderr>');
  });

  it('does not start a turn for a foreground command', async () => {
    await setup('hi', 0);

    await shell.run({ command: 'echo hi' });

    expect(model().requests()).toHaveLength(0);
  });

  it('publishes shell.completed with the outcome for interactive runs', async () => {
    await setup('hello\n', 0);
    const events: { type: string; commandId?: string; isError?: boolean; origin?: string }[] = [];
    ctx.get(IEventBus).subscribe((event) => events.push(event as (typeof events)[number]));

    const result = await shell.run({ command: 'echo hello', commandId: 'cmd-1' });
    expect(result).toMatchObject({ stdout: 'hello\n', isError: false });
    expect(events.filter((e) => e.type === 'shell.completed')).toEqual([
      expect.objectContaining({
        type: 'shell.completed',
        commandId: 'cmd-1',
        isError: false,
        taskId: expect.any(String),
      }),
    ]);
    const toolEvents = events.filter((e) => e.type.startsWith('tool.'));
    expect(toolEvents.length).toBeGreaterThan(0);
    expect(toolEvents.every((e) => e.origin === 'shellCommand')).toBe(true);
  });

  it('publishes shell.completed as failed for a failing command', async () => {
    await setup('', 1);
    const events: { type: string; commandId?: string; isError?: boolean }[] = [];
    ctx.get(IEventBus).subscribe((event) => events.push(event as (typeof events)[number]));

    await shell.run({ command: 'false', commandId: 'cmd-2' });
    expect(events.filter((e) => e.type === 'shell.completed')).toEqual([
      expect.objectContaining({
        type: 'shell.completed',
        commandId: 'cmd-2',
        isError: true,
        taskId: expect.any(String),
      }),
    ]);
  });

  it('carries the foreground task id on shell events for mid-attach consumers', async () => {
    const fakeBash = stubNativeTool({
      name: 'Bash',
      description: 'run',
      parameters: { type: 'object', properties: {} },
      prepared: { description: 'run', approvalRule: 'Bash' },
      execute: (ctx) => {
        ctx.write('hi');
        return { isError: false, output: 'hi' };
      },
    });
    const registry = {
      _serviceBrand: undefined,
      register: () => ({ dispose: () => {} }),
      list: () => [fakeBash],
      listReferences: () => [],
      resolve: () => fakeBash,
      onDidChange: () => ({ dispose: () => {} }),
    } as unknown as IAgentToolRegistryService;
    ctx = createTestAgent(agentService(IAgentToolRegistryService, registry));
    await ctx.restorePersisted();
    const events: { type: string; commandId?: string; taskId?: string }[] = [];
    ctx.get(IEventBus).subscribe((event) => events.push(event as (typeof events)[number]));

    await ctx.get(IAgentShellCommandService).run({ command: 'echo hi', commandId: 'cmd-9' });

    const taskId = events.find((e) => e.type === 'shell.started')?.taskId;
    expect(taskId).toMatch(/^bash-[0-9a-z]{8}$/);
    expect(events.find((e) => e.type === 'shell.output')).toMatchObject({
      commandId: 'cmd-9',
      taskId,
    });
    expect(events.find((e) => e.type === 'shell.completed')).toMatchObject({
      commandId: 'cmd-9',
      taskId,
    });
  });

  it('tells the model about a command that the user moves to the background, and brings its result later', async () => {
    const stdout = new PassThrough();
    const exited = deferred<number>();
    let exitCode: number | null = null;
    const processRunner = createFakeProcessRunner({
      spawn: async () => ({
        _serviceBrand: undefined,
        stdin: new PassThrough(),
        stdout,
        stderr: Readable.from(['']),
        pid: 42,
        get exitCode() { return exitCode; },
        wait: () => exited.promise,
        kill: async () => {},
        dispose: () => {},
      }),
    });
    ctx = createTestAgent({ model: model() }, taskServices(), execEnvServices({ processRunner }));
    await ctx.restorePersisted();
    context = ctx.get(IAgentLoopService);
    shell = ctx.get(IAgentShellCommandService);
    const events: { type: string; taskId?: string }[] = [];
    ctx.get(IEventBus).subscribe((event) => events.push(event as (typeof events)[number]));
    model().script(say('I will wait for the build.'), say('The build is done.'));

    const run = shell.run({ command: 'make', commandId: 'cmd-1' });
    stdout.write('building\n');
    await vi.waitFor(() => { expect(events.map((event) => event.type)).toContain('shell.output'); });
    expect(shell.hasForegroundCommand()).toBe(true);
    const taskId = String(events.find((event) => event.type === 'shell.started')?.taskId);
    ctx.get(IAgentTaskService).detach(taskId);

    await expect(run).resolves.toMatchObject({ stdout: expect.stringContaining(taskId), stderr: '', isError: false, backgrounded: true });
    expect(shell.hasForegroundCommand()).toBe(false);
    await vi.waitFor(() => { expect(model().requests()).toHaveLength(1); });
    expect(model().requests()[0]!.rawBody).toContain(taskId);

    stdout.end('built\n');
    exitCode = 0;
    exited.resolve(0);
    await vi.waitFor(() => { expect(model().requests()).toHaveLength(2); });
    await context.settled();
    expect(model().requests()[1]!.rawBody).toContain('built');
  });

  it('emits the synthesized failure output before completing', async () => {
    await setup('', 1);
    const events: { type: string; commandId?: string; update?: { kind: string; text?: string } }[] =
      [];
    ctx.get(IEventBus).subscribe((event) => events.push(event as (typeof events)[number]));

    await shell.run({ command: 'false', commandId: 'cmd-3' });
    const relevant = events.filter((e) => e.type === 'shell.output' || e.type === 'shell.completed');
    expect(relevant[0]).toMatchObject({ type: 'shell.output', commandId: 'cmd-3' });
    expect(relevant[0]?.update?.text?.length).toBeGreaterThan(0);
    expect(relevant.at(-1)).toMatchObject({ type: 'shell.completed', commandId: 'cmd-3' });
  });

  it('records the failure when the Bash tool is not registered', async () => {
    const emptyRegistry: IAgentToolRegistryService = {
      _serviceBrand: undefined,
      register: () => ({ dispose: () => {} }),
      unregister: () => false,
      list: () => [],
      listReferences: () => [],
      resolve: () => undefined,
      reserve: () => ({ dispose: () => {} }),
      isReserved: () => false,
      onDidChange: () => ({ dispose: () => {} }),
    };
    ctx = createTestAgent(agentService(IAgentToolRegistryService, emptyRegistry));
    await ctx.restorePersisted();
    context = ctx.get(IAgentLoopService);
    shell = ctx.get(IAgentShellCommandService);

    const result = await shell.run({ command: 'echo hi' });

    expect(result.isError).toBe(true);
    expect(result.stderr).toContain('Tool "Bash" not found');
    expect(context.history().map(({ role, origin }) => ({ role, origin }))).toEqual([
      { role: 'user', origin: { kind: 'shell_command', phase: 'input' } },
      { role: 'user', origin: { kind: 'shell_command', phase: 'output', isError: true } },
    ]);
    expect(textOf(context.history()[1]!)).toContain('Tool &quot;Bash&quot; not found');
  });
});
