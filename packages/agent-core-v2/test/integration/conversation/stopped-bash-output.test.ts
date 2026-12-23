import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { PassThrough, Readable } from 'node:stream';

import { DEFAULT_TASK_STOP_GRACE_MS } from '@moonshot-ai/core/task/control';
import { deferred } from '@moonshot-ai/testkit/fixtures';
import { bash, say } from '@moonshot-ai/testkit/model';
import { modelFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base, vi } from 'vitest';

import { ISessionEventBus } from '#/app/event/eventBus';
import { ToolResultEvent, ToolUpdated } from '#/agent/toolExecutor/toolExecutorEvents';
import type { IHostProcessService } from '#/os/interface/hostProcess';

import { execEnvServices, permissionModeServices, testkitAgentFixtures } from '../../harness';

const test = base.extend<ModelFixtures>(modelFixtures());

async function stopCommand(
  model: ModelFixtures['model'],
  text: string,
  transport: 'file' | 'pipe' = 'pipe',
  exitOnStop = false,
) {
  const ready = deferred();
  const stopped = deferred();
  const exit = deferred<number>();
  const processRunner: IHostProcessService = {
    _serviceBrand: undefined,
    async spawn(_command, _args, options) {
      const outputFile = transport === 'file' ? options?.outputFile : undefined;
      if (transport === 'file') {
        if (!outputFile) throw new Error('Expected a direct output file');
        await mkdir(dirname(outputFile), { recursive: true });
        await writeFile(outputFile, text);
      }
      return {
        _serviceBrand: undefined,
        stdin: new PassThrough(),
        stdout: Readable.from(outputFile ? [] : [text]),
        stderr: Readable.from([]),
        outputFile,
        pid: 42,
        exitCode: null,
        wait: () => {
          if (!text) ready.resolve();
          return exit.promise;
        },
        kill: async () => {
          stopped.resolve();
          if (exitOnStop) exit.resolve(143);
        },
        dispose: () => {},
      };
    },
  };
  const fixtures = testkitAgentFixtures(execEnvServices({ processRunner }), permissionModeServices('yolo'));
  const results: unknown[] = [];
  await fixtures.agent({ model }, async (agent) => {
    const bus = agent.get(ISessionEventBus);
    const subscription = bus.subscribe(ToolUpdated, (event) => {
      if (event.output?.text.endsWith('ready\n')) ready.resolve();
    });
    const completed = bus.subscribe(ToolResultEvent, (event) => results.push(event.output));
    try {
      model.script(bash('run-tests'), say('Done.'));
      await agent.rpc.prompt({ input: [{ type: 'text', text: 'Run the tests.' }] });
      await ready.promise;
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const ended = agent.untilTurnEnd();
      const cancel = agent.rpc.cancel({});
      await stopped.promise;
      if (!exitOnStop) await vi.advanceTimersByTimeAsync(DEFAULT_TASK_STOP_GRACE_MS);
      await cancel;
      expect(await ended).toContainEqual(expect.objectContaining({
        event: 'turn.ended', args: expect.objectContaining({ reason: 'cancelled' }),
      }));
      vi.useRealTimers();
      exit.resolve(143);
      await agent.rpc.prompt({ input: [{ type: 'text', text: 'What did the command print?' }] });
      await agent.untilTurnEnd();
      expect(model.requests('main')).toHaveLength(2);
      expect(results).toHaveLength(1);
      expect(results[0]).toBeTypeOf('string');
      expect(model.requests('main')[1]!.texts('tool')).toEqual([expect.stringContaining(String(results[0]))]);
    } finally {
      completed.dispose();
      subscription.dispose();
      exit.resolve(143);
      vi.useRealTimers();
    }
  });
  return String(results[0]);
}

test.for(['file', 'pipe'] as const)('keeps %s output for the user and the next prompt when a stopped command exits late', async (transport, { model }) => {
  const result = await stopCommand(model, 'first line\nready\n', transport);
  expect(result).toContain('first line\nready\n');
  expect(result).toContain('manually interrupted');
});

test('uses the command’s own result when it finishes stopping in time', async ({ model }) => {
  const result = await stopCommand(model, 'ready\n', 'pipe', true);
  expect(result).toBe('ready\nInterrupted by user');
});

test('a silent command that exits late still reports the interruption', async ({ model }) => {
  expect(await stopCommand(model, '')).toContain('manually interrupted');
});

test('a large interrupted result stays bounded and points to the saved output', async ({ model }) => {
  const result = await stopCommand(model, 'first line\n' + 'a full line\n'.repeat(5_000) + 'ready\n');
  expect(result).toContain('first line');
  expect(result).toContain('ready');
  expect(result).toContain('manually interrupted');
  expect(result).toContain('output_path:');
  expect(result.length).toBeLessThan(50_000);
});
