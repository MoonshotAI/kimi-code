import { PassThrough, Readable } from 'node:stream';

import { DEFAULT_TASK_STOP_GRACE_MS } from '@moonshot-ai/core/task/control';
import { deferred } from '@moonshot-ai/testkit/fixtures';
import { agent as subagent, bash, reply, say, taskOutput } from '@moonshot-ai/testkit/model';
import { modelFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base, vi } from 'vitest';

import { execEnvServices, MOCK_PROVIDER, permissionModeServices, testkitAgentFixtures } from '../../harness';

const test = base.extend<ModelFixtures>(modelFixtures());
const finding = 'The parser revisits line 37.';

async function stopInvestigation(model: ModelFixtures['model'], background: boolean, text = finding) {
  const started = deferred();
  const stopping = deferred();
  const exit = deferred<number>();
  const fixtures = testkitAgentFixtures(
    permissionModeServices('yolo'),
    execEnvServices({
      processRunner: {
        spawn: async () => ({
          _serviceBrand: undefined,
          pid: 37,
          exitCode: null,
          stdin: new PassThrough(),
          stdout: Readable.from([]),
          stderr: Readable.from([]),
          wait: () => {
            started.resolve();
            return exit.promise;
          },
          kill: async () => stopping.resolve(),
          dispose: () => {},
        }),
      },
    }),
  );
  let parent = '';
  let persisted = '';
  let reopened = '';
  await fixtures.agent({ model }, async (agent) => {
    try {
      await agent.rpc.setModel({ model: MOCK_PROVIDER.model });
      model.script(subagent({
        description: 'Trace the parser',
        prompt: 'Investigate the parser and run the tests.',
        run_in_background: background,
      }));
      if (background) model.script(say('Investigating.'), say('Stopped.'));
      model.lane('subagent').script(reply(say(text), bash('run-tests')));
      await agent.rpc.prompt({ input: [{ type: 'text', text: 'Investigate the parser.' }] });
      await started.promise;
      if (background) await agent.untilTurnEnd();
      const task = (await agent.rpc.getTasks({ activeOnly: true })).find(item => item.kind === 'agent');
      if (!task) throw new Error('Expected a running subagent');
      const ended = agent.untilTurnEnd();
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const cancel = background ? agent.rpc.stopTask({ taskId: task.taskId }) : agent.rpc.cancel({});
      await stopping.promise;
      vi.advanceTimersByTime(DEFAULT_TASK_STOP_GRACE_MS);
      vi.useRealTimers();
      await cancel;
      await ended;
      exit.resolve(143);
      if (background) model.script(taskOutput(task.taskId));
      model.script(say('Checked.'));
      await agent.rpc.prompt({ input: [{ type: 'text', text: 'What did the investigation find?' }] });
      await agent.untilTurnEnd();
      const request = model.requests('main').at(-1)!;
      parent = request.texts('tool').at(-1)!;
      if (background) {
        const resumed = await agent.resumeFromWire();
        try {
          persisted = await resumed.rpc.getTaskOutput({ taskId: task.taskId });
          model.script(taskOutput(task.taskId), say('Checked again.'));
          await resumed.rpc.prompt({ input: [{ type: 'text', text: 'Read the saved investigation.' }] });
          await resumed.untilTurnEnd();
          reopened = model.requests('main').at(-1)!.texts('tool').at(-1)!;
        } finally {
          await resumed.dispose();
        }
      }
    } finally {
      vi.useRealTimers();
      exit.resolve(143);
    }
  });
  return { parent, persisted, reopened };
}

test('a stopped subagent hands its unfinished finding and ID to the parent even while its command is exiting', async ({ model }) => {
  const { parent } = await stopInvestigation(model, false);
  expect(parent).toContain('agent_id: ');
  expect(parent).toContain('stop_reason: cancelled');
  expect(parent).toContain('[partial output]');
  expect(parent.split(finding)).toHaveLength(2);
});

test('a stopped background subagent keeps its finding in TaskOutput and after reopening the session', async ({ model }) => {
  const { parent, persisted } = await stopInvestigation(model, true);
  expect(parent).toContain('[partial output]');
  expect(parent.split(finding)).toHaveLength(2);
  expect(persisted).toContain('[partial output]');
  expect(persisted.split(finding)).toHaveLength(2);
});

test.for([
  { cut: 'inside the notice', chars: 10_890, keepsFinding: true },
  { cut: 'after the finding', chars: 11_400, keepsFinding: true },
  { cut: 'beyond the context window', chars: 16_000, keepsFinding: false },
])('a stopped investigation is marked incomplete once when the preview starts $cut', async ({ chars, keepsFinding }, { model }) => {
  const last = 'Checking the fallback.';
  const text = finding + '\n' + '查'.repeat(chars) + '\n' + last;
  const { parent, persisted, reopened } = await stopInvestigation(model, true, text);

  expect(persisted).toContain(text);
  for (const output of [parent, reopened]) {
    expect(output.split('[partial output]')).toHaveLength(2);
    expect(output.match(/incomplete and unverified/g)).toHaveLength(1);
    expect(output).toContain(last);
    expect(output.includes(finding)).toBe(keepsFinding);
    expect(output.includes('bytes omitted')).toBe(!keepsFinding);
    expect(output).not.toContain('already seen');
    expect(output).not.toContain('\uFFFD');
  }
});
