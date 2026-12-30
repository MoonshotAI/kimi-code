import { mkdir, readFile } from 'node:fs/promises';
import { PassThrough, Readable } from 'node:stream';

import { DEFAULT_TASK_STOP_GRACE_MS } from '@moonshot-ai/core/task/control';
import { deferred } from '@moonshot-ai/testkit/fixtures';
import { bash, read, say, taskOutput } from '@moonshot-ai/testkit/model';
import { homeFixtures, modelFixtures, type HomeFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base, vi } from 'vitest';

import { ToolUpdated } from '#/agent/toolExecutor/toolExecutorEvents';
import { ISessionEventBus } from '#/app/event/eventBus';
import { DEFAULT_TOOL_RESULT_MAX_CHARS, DEFAULT_TOOL_RESULT_MAX_RETAINED_CHARS } from '#/tool/toolContract';

import { execEnvServices, homeDirServices, openTestAgent, permissionModeServices, realHostServices } from '../../harness';

type Fixtures = HomeFixtures & ModelFixtures;
const test = base.extend<Fixtures>({ ...homeFixtures(), ...modelFixtures() });

async function runBuild(
  { testHome, model }: Fixtures,
  status: 'success' | 'failure' | 'stopped' | 'abandoned',
  log: string,
  mode: 'foreground' | 'background' | 'unwritable' = 'foreground',
) {
  const background = mode === 'background';
  const stopped = status === 'stopped' || status === 'abandoned';
  const ready = deferred<string>();
  const stopping = deferred();
  const exit = deferred<number>();
  const agent = await openTestAgent(
    { cwd: testHome.workspace, model },
    homeDirServices(testHome.dataDir),
    permissionModeServices('yolo'),
    await realHostServices(),
    execEnvServices({
      processRunner: {
        spawn: async (_command, _args, options) => {
          const stdout = Readable.from([log]);
          if (mode === 'unwritable') {
            await mkdir(options!.outputFile!, { recursive: true });
            stdout.once('end', () => ready.resolve(''));
          }
          return {
            _serviceBrand: undefined,
            stdin: new PassThrough(),
            stdout,
            stderr: Readable.from([]),
            pid: 42,
            exitCode: null,
            wait: () => exit.promise,
            kill: async () => {
              stopping.resolve();
              if (status === 'stopped') exit.resolve(143);
            },
            dispose: () => {},
          };
        },
      },
    }),
  );
  const sub = agent.get(ISessionEventBus).subscribe(ToolUpdated, event => {
    if (event.output?.text.endsWith('diagnostic at the end\n')) ready.resolve(event.taskId);
  });
  try {
    model.script(bash({ command: 'build', description: 'Build the project', run_in_background: background }));
    if (background) model.script(say('Started.'), say('Stopped.'));
    if (!stopped) model.script(say('Checked.'));
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'Build the project.' }] });
    const taskId = await ready.promise;
    if (background) await agent.untilTurnEnd();
    const ended = agent.untilTurnEnd();
    if (stopped) {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const cancel = background ? agent.rpc.stopTask({ taskId }) : agent.rpc.cancel({});
      await stopping.promise;
      if (status === 'abandoned') await vi.advanceTimersByTimeAsync(DEFAULT_TASK_STOP_GRACE_MS);
      await cancel;
      vi.useRealTimers();
    } else {
      exit.resolve(status === 'success' ? 0 : 7);
    }
    await ended;
    exit.resolve(143);
    return agent;
  } catch (error) {
    vi.useRealTimers();
    exit.resolve(143);
    await agent.dispose();
    throw error;
  } finally {
    sub.dispose();
  }
}

test.for(['success', 'failure', 'stopped', 'abandoned'] as const)(
  'a long foreground log remains readable from the model history after %s',
  async (status, { model, testHome }) => {
    const limit = status === 'abandoned' ? DEFAULT_TOOL_RESULT_MAX_RETAINED_CHARS : DEFAULT_TOOL_RESULT_MAX_CHARS;
    const line = 'build step'.padEnd(999, '.') + '\n';
    const log = line.repeat(Math.ceil(limit / line.length)) + 'diagnostic at the end\n';
    const agent = await runBuild({ model, testHome }, status, log);
    try {
      const resumed = await agent.resumeFromWire();
      try {
        model.script(say('Found the log.'));
        await resumed.rpc.prompt({ input: [{ type: 'text', text: 'Find the saved log.' }] });
        await resumed.untilTurnEnd();
        const result = model.requests('main').at(-1)!.texts('tool').at(-1)!;
        expect(result.length).toBeLessThan(DEFAULT_TOOL_RESULT_MAX_CHARS);
        expect(result).toContain('Use Read');
        expect(result).not.toContain('Use TaskOutput');
        const path = /^output_path: (.+)$/m.exec(result)?.[1];
        expect(path).toMatch(/[/\\]tasks[/\\]bash-[^/\\]+[/\\]output\.log$/);
        expect(await readFile(path!, 'utf8')).toBe(log);
        model.script(read({ path: path!, line_offset: -2, n_lines: 2 }), say('Verified.'));
        await resumed.rpc.prompt({ input: [{ type: 'text', text: 'Read the saved log.' }] });
        await resumed.untilTurnEnd();
        expect(model.requests('main').at(-1)!.texts('tool').at(-1)).toContain('diagnostic at the end');
      } finally {
        await resumed.dispose();
      }
    } finally {
      await agent.dispose();
    }
  },
);

test('reads the entire released foreground log by task id after reopening the session', async ({ model, testHome }) => {
  const log = 'first line\n' + '日志\n'.repeat(DEFAULT_TOOL_RESULT_MAX_CHARS / 2) + 'diagnostic at the end\n';
  const agent = await runBuild({ model, testHome }, 'success', log);
  try {
    const result = model.requests('main').at(-1)!.texts('tool').at(-1)!;
    const taskId = /[/\\]tasks[/\\](bash-[a-z0-9]+)[/\\]output\.log/.exec(result)?.[1];
    if (!taskId) throw new Error('Missing task log path');
    const resumed = await agent.resumeFromWire();
    try {
      expect(await resumed.rpc.getTaskOutput({ taskId })).toBe(log);
      expect(await resumed.rpc.getTaskOutput({ taskId, tail: 22 })).toBe('diagnostic at the end\n');
    } finally {
      await resumed.dispose();
    }
  } finally {
    await agent.dispose();
  }
});

test('the first TaskOutput keeps a build failure just before the new window without claiming it was seen', async ({ model, testHome }) => {
  const omitted = 'build starting\n';
  const context = 'checkout.ts:73: total mismatch\n' + 'step passed\n'.repeat(19);
  const tail = 'diagnostic at the end\n'.padStart(32 * 1024, '.');
  const log = omitted + context + tail;
  const agent = await runBuild({ model, testHome }, 'stopped', log, 'background');
  try {
    const [task] = await agent.rpc.getTasks({ activeOnly: false });
    model.script(taskOutput(task!.taskId), say('Found the failure.'));
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'Check the build.' }] });
    await agent.untilTurnEnd();

    const result = model.requests('main').at(-1)!.texts('tool').at(-1)!;
    expect(result).toContain(context.trimEnd());
    expect(result).not.toContain(omitted.trimEnd());
    expect(result).not.toContain('[old_output]');
    expect(result).not.toContain('already seen');
    expect(result).toContain(`[note: ${omitted.length} bytes omitted`);
    expect(result).toContain(`[earlier_context] (bytes ${omitted.length}..${omitted.length + context.length})`);
    expect(result).toContain(`[new_output] (bytes ${log.length - tail.length}..${log.length}, new since last check)\n${tail.trimEnd()}`);
    expect(await agent.rpc.getTaskOutput({ taskId: task!.taskId })).toBe(log);
  } finally {
    await agent.dispose();
  }
});

test.for(['stopped', 'abandoned'] as const)(
  'a background completion distinguishes a final log from a snapshot after %s',
  async (status, { model, testHome }) => {
    const agent = await runBuild({ model, testHome }, status, 'diagnostic at the end\n', 'background');
    try {
      const notice = model.requests('main').at(-1)!.texts('user').join('\n');
      expect(notice).toContain('diagnostic at the end');
      expect(notice.includes('Complete task output:')).toBe(status === 'stopped');
      expect(notice.includes('may still')).toBe(status === 'abandoned');
      expect(notice.includes('<output-file')).toBe(status === 'abandoned');
    } finally {
      await agent.dispose();
    }
  },
);

test('a failed task log write falls back to a readable copy instead of publishing a broken path', async ({ model, testHome }) => {
  const log = 'build step\n'.repeat(6000) + 'diagnostic at the end\n';
  const agent = await runBuild({ model, testHome }, 'abandoned', log, 'unwritable');
  try {
    model.script(say('Checked.'));
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'Check that log.' }] });
    await agent.untilTurnEnd();
    const result = model.requests('main').at(-1)!.texts('tool').at(-1)!;
    const path = /^output_path: (.+)$/m.exec(result)?.[1];
    expect(path).toMatch(/[/\\]tasks[/\\]bash-result-[^/\\]+[/\\]output\.log$/);
    expect(await readFile(path!, 'utf8')).toBe(log);
  } finally {
    await agent.dispose();
  }
});
