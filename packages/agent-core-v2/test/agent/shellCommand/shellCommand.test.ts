import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ContextMessage } from '#/agent/contextMemory/types';
import { IAgentEnvironmentService } from '#/agent/environmentBinding/agentEnvironment';
import { LOCAL_ENVIRONMENT_ID } from '#/environment/environment';
import { EnvironmentRegistry } from '#/environment/environmentRegistry';
import { LocalEnvironment } from '#/environment/localEnvironment';
import {
  IAgentLoopService,
  IAgentShellCommandService,
  IAgentToolExecutorService,
  IAgentToolRegistryService,
  IEventBus,
} from '#/index';
import { HostFileSystem } from '#/os/backends/node-local/hostFsService';
import { HostProcessService } from '#/os/backends/node-local/hostProcessService';
import type { IHostEnvironment } from '#/os/interface/hostEnvironment';

import {
  agentService,
  createCommandRunner,
  createTestAgent,
  execEnvServices,
  useTestkitModel,
  type TestAgentContext,
} from '../../harness';

const textOf = (message: ContextMessage): string =>
  message.content.map((part) => (part.type === 'text' ? part.text : '')).join('');

describe('AgentShellCommandService', () => {
  const model = useTestkitModel();
  let ctx: TestAgentContext;
  let context: IAgentLoopService;
  let shell: IAgentShellCommandService;
  const cleanups: Array<() => Promise<void> | void> = [];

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
      try {
        await ctx.dispose();
      } finally {
        for (const cleanup of cleanups.splice(0).toReversed()) {
          await cleanup();
        }
      }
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
    await setup('partial output\n', 0);
    ctx.get(IAgentToolExecutorService).registerHook({
      afterExecute: () => ({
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
      }),
    });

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
    const fakeBash = {
      name: 'Bash',
      description: 'run',
      parameters: { type: 'object', properties: {} },
      resolveExecution: async () => ({
        isError: false as const,
        description: 'run',
        approvalRule: 'Bash',
        execute: async (ctx: {
          onForegroundTaskStart?: (taskId: string) => void;
          onUpdate?: (update: { kind: string; text: string }) => void;
        }) => {
          ctx.onForegroundTaskStart?.('task-9');
          ctx.onUpdate?.({ kind: 'stdout', text: 'hi' });
          return { isError: false, output: 'hi' };
        },
      }),
    };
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

  it.skipIf(process.platform === 'win32')(
    'keeps backgrounded grandchildren free of SIGPIPE/EPIPE after a foreground shell command returns',
    async () => {
      const workDir = await mkdtemp(join(tmpdir(), 'kimi-shell-command-sigpipe-'));
      cleanups.push(() => rm(workDir, { recursive: true, force: true }));
      const pidFile = join(workDir, 'grandchild.pid');
      const triggerFile = join(workDir, 'grandchild.trigger');
      const markerFile = join(workDir, 'grandchild.marker.json');
      const scriptPath = join(workDir, 'grandchild.cjs');
      const registry = new EnvironmentRegistry();
      cleanups.push(() => registry.dispose());
      let grandchildPid: number | undefined;

      try {
        await writeFile(
          scriptPath,
          `const fs = require('node:fs');
fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
let writeError = null;
const recordError = (err) => {
  if (err && writeError === null) writeError = err.code || err.message || String(err);
};
process.stdout.on('error', recordError);
process.stderr.on('error', recordError);
const timer = setInterval(() => {
  if (!fs.existsSync(${JSON.stringify(triggerFile)})) return;
  clearInterval(timer);
  try {
    process.stdout.write('grandchild-after-shell-return\\n' + 'x'.repeat(70000) + '\\n', (stdoutErr) => {
      recordError(stdoutErr);
      process.stderr.write('grandchild-stderr-after-shell-return\\n', (stderrErr) => {
        recordError(stderrErr);
        fs.writeFileSync(${JSON.stringify(markerFile)}, JSON.stringify({ ok: writeError === null, error: writeError }));
        process.exit(0);
      });
    });
  } catch (err) {
    recordError(err);
    fs.writeFileSync(${JSON.stringify(markerFile)}, JSON.stringify({ ok: false, error: writeError }));
    process.exit(1);
  }
}, 20);
`,
          'utf8',
        );

        const host: IHostEnvironment = {
          _serviceBrand: undefined,
          osKind: process.platform === 'darwin' ? 'macOS' : 'Linux',
          osArch: process.arch,
          osVersion: 'test',
          shellName: 'bash',
          shellPath: '/bin/bash',
          pathClass: 'posix',
          homeDir: workDir,
          ready: Promise.resolve(),
        };
        const localEnv = new LocalEnvironment(host, new HostFileSystem(), new HostProcessService());
        registry.register(localEnv);
        const binding = { environmentId: LOCAL_ENVIRONMENT_ID } as const;
        const environmentService: IAgentEnvironmentService = {
          _serviceBrand: undefined,
          onDidChange: () => ({ dispose: () => {} }),
          isAvailable: (required = []) => required.every((cap) => localEnv.capabilities.has(cap)),
          inspect: () => registry.inspect(binding),
          acquire: (required) => registry.acquire(binding, required),
          acquireWhenReady: (required) => registry.acquireWhenReady(binding, required),
          workspaceRoots: () => ({ workDir, additionalDirs: [] }),
        };

        ctx = createTestAgent(
          { model: model(), cwd: workDir },
          agentService(IAgentEnvironmentService, environmentService),
        );
        await ctx.restorePersisted();
        shell = ctx.get(IAgentShellCommandService);

        const quoteArg = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`;
        const command = `${quoteArg(process.execPath)} ${quoteArg(scriptPath)} & echo shell-command-done`;
        const result = await shell.run({ command, commandId: 'cmd-sigpipe' });

        expect(result.isError).toBe(false);
        expect(result.backgrounded).toBeUndefined();
        expect(result.stdout).toContain('shell-command-done');

        await vi.waitFor(async () => {
          const raw = await readFile(pidFile, 'utf8').catch(() => '');
          expect(Number(raw.trim())).toBeGreaterThan(0);
        });
        grandchildPid = Number((await readFile(pidFile, 'utf8')).trim());
        expect(() => process.kill(grandchildPid!, 0)).not.toThrow();

        await writeFile(triggerFile, 'go', 'utf8');
        await vi.waitFor(async () => {
          const raw = await readFile(markerFile, 'utf8').catch(() => '');
          expect(raw.length).toBeGreaterThan(0);
        });
        const marker = JSON.parse(await readFile(markerFile, 'utf8')) as {
          readonly ok: boolean;
          readonly error: string | null;
        };
        expect(marker).toEqual({ ok: true, error: null });
      } finally {
        if (grandchildPid !== undefined) {
          try {
            process.kill(grandchildPid, 'SIGKILL');
          } catch {
          }
        }
      }
    },
  );
});
