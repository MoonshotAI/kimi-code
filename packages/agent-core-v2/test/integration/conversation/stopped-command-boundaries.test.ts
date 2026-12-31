import { PassThrough, Readable } from 'node:stream';

import { abortedToolOutput } from '@moonshot-ai/core/utils/abort';
import { DEFAULT_TASK_STOP_GRACE_MS } from '@moonshot-ai/core/task/control';
import { deferred } from '@moonshot-ai/testkit/fixtures';
import { bash, say } from '@moonshot-ai/testkit/model';
import { modelFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base, vi } from 'vitest';

import { userCancellationReason } from '#/_base/utils/abort';
import { escapeXml } from '#/_base/utils/xml-escape';
import type { RunShellCommandResult } from '#/features/bash/shellCommand/shellCommand';
import { ToolResultEvent, ToolUpdated } from '#/agent/toolExecutor/toolExecutorEvents';
import { ISessionEventBus } from '#/app/event/eventBus';
import { IAgentTaskService } from '#/features/task/agent/task';
import { DEFAULT_TOOL_RESULT_MAX_RETAINED_CHARS } from '#/tool/toolContract';

import { execEnvServices, permissionModeServices, testkitAgentFixtures } from '../../harness';

const test = base.extend<ModelFixtures>(modelFixtures());

async function runStopped(
  model: ModelFixtures['model'],
  entry: 'shell' | 'turn' | 'task' | 'shutdown',
  output: string,
  timely = false,
) {
  const seen = deferred<string>();
  const stopping = deferred();
  const exit = deferred<number>();
  const fixtures = testkitAgentFixtures(
    permissionModeServices('yolo'),
    execEnvServices({
      processRunner: {
        spawn: async () => ({
          _serviceBrand: undefined,
          stdin: new PassThrough(),
          stdout: Readable.from([output]),
          stderr: Readable.from([]),
          pid: 42,
          exitCode: null,
          wait: () => exit.promise,
          kill: async () => {
            stopping.resolve();
            if (timely) exit.resolve(143);
          },
          dispose: () => {},
        }),
      },
    }),
  );
  const results: unknown[] = [];
  let shellResult: RunShellCommandResult | undefined;
  let text = '';
  await fixtures.agent({ model }, async (agent) => {
    const bus = agent.get(ISessionEventBus);
    const completed = bus.subscribe(ToolResultEvent, (event) => results.push(event.output));
    const sub = bus.subscribe(ToolUpdated, (event) => {
      if (event.output?.text.endsWith('ready\n')) seen.resolve(event.taskId);
    });
    try {
      const manual = entry === 'shell';
      if (!manual) model.script(bash('run-tests'));
      if (entry === 'task' || entry === 'shutdown') model.script(say('Done.'));
      const commandId = 'check-output';
      const shell = manual ? agent.rpc.runShellCommand({ command: 'run-tests', commandId }) : undefined;
      if (!manual) await agent.rpc.prompt({ input: [{ type: 'text', text: 'Run tests.' }] });
      const taskId = await seen.promise;
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const end = manual ? shell : agent.untilTurnEnd();
      const stop = () => {
        if (manual) return agent.rpc.cancelShellCommand({ commandId });
        if (entry === 'task') return agent.get(IAgentTaskService).stopByUser(taskId);
        if (entry === 'shutdown') return agent.get(IAgentTaskService).stop(taskId, 'Session closed');
        return agent.rpc.cancel({});
      };
      const cancel = stop();
      await stopping.promise;
      if (!timely) await vi.advanceTimersByTimeAsync(DEFAULT_TASK_STOP_GRACE_MS);
      await cancel;
      vi.useRealTimers();
      await end;
      exit.resolve(143);
      model.script(say('Checked.'));
      await agent.rpc.prompt({ input: [{ type: 'text', text: 'What did the command print?' }] });
      await agent.untilTurnEnd();
      const request = model.requests('main').at(-1)!;
      text = request.texts(manual ? 'user' : 'tool').join('\n');
      shellResult = await shell;
    } finally {
      completed.dispose();
      sub.dispose();
      exit.resolve(143);
      vi.useRealTimers();
    }
  });
  return { text, results, shellResult };
}

test.for(['timely', 'delayed'] as const)('an interrupted shell sends stdout once with a %s exit', async (exit, { model }) => {
  const { text, results, shellResult } = await runStopped(model, 'shell', 'ready\n', exit === 'timely');
  expect(results).toEqual([expect.stringContaining('ready\n')]);
  expect(shellResult?.isError).toBe(true);
  expect(shellResult?.stdout).toBe('ready\n');
  expect(shellResult?.stderr).toBe(
    exit === 'timely' ? 'Interrupted by user' : abortedToolOutput('Bash', userCancellationReason()),
  );
  expect(text.split('ready\n')).toHaveLength(2);
});

test('an interrupted build keeps its stop notice when the output fills the retention limit', async ({ model }) => {
  const line = 'x'.repeat(999) + '\n';
  const tail = 'ready\n';
  const size = DEFAULT_TOOL_RESULT_MAX_RETAINED_CHARS;
  const output = line.repeat(Math.ceil(size / line.length)).slice(0, size - tail.length) + tail;
  const { text, results } = await runStopped(model, 'turn', output);
  expect(results).toEqual([expect.stringContaining(abortedToolOutput('Bash', userCancellationReason()))]);
  expect(text).toContain('ready');
  expect(text.split(abortedToolOutput('Bash', userCancellationReason()))).toHaveLength(2);
});

test('stopping a foreground task by id keeps its output and the original stop reason', async ({ model }) => {
  const { text, results } = await runStopped(model, 'task', 'ready\n');
  expect(results).toEqual([expect.stringContaining('ready\n')]);
  expect(text.split('ready\n')).toHaveLength(2);
  expect(text).toContain(userCancellationReason().message);
});

test('an unrelated shutdown reason does not opt into user interruption handling', async ({ model }) => {
  const { text } = await runStopped(model, 'shutdown', 'ready\n');
  expect(text).toContain('Session closed');
  expect(text).not.toContain('ready');
});

test('a stopped task keeps the current notice after a long log that quotes a previous stop', async ({ model }) => {
  const reason = userCancellationReason().message;
  const previous = `Previous status: ${reason}\n${reason}\n`;
  const tail = '\nready\n';
  const output = previous.padEnd(50_001 - tail.length, 'x') + tail;
  const { results, text } = await runStopped(model, 'task', output);
  expect(results).toHaveLength(1);
  for (const message of [String(results[0]), text]) {
    expect(message).toContain(previous);
    expect(message).toContain('ready\n');
    expect(message.slice(message.indexOf('ready\n'))).toContain(`\n${reason}`);
    expect(message.split(reason)).toHaveLength(4);
  }
});

test.for(['timely', 'delayed'] as const)('an interrupted shell keeps the full %s stream out of history', async (exit, { model }) => {
  const output = 'build step\n'.repeat(6000) + 'ready\n';
  const { text, shellResult } = await runStopped(model, 'shell', output, exit === 'timely');
  expect(shellResult?.stdout).toBe(output);
  expect(text.length).toBeLessThan(50_000);
  expect(text).toContain('output_path: ');
  const reason = escapeXml(shellResult!.stderr);
  expect(text).toContain(`<bash-stderr>${reason}</bash-stderr>`);
  expect(text.split(reason)).toHaveLength(2);
});
