import { agent as delegate, bash, held, httpError, say, todoList, type ScriptedStep } from '@moonshot-ai/testkit/model';
import { describe, expect, it } from 'vitest';

import { recordingTelemetry, type TelemetryRecord } from '../../app/telemetry/stubs';
import {
  createCommandRunner,
  execEnvServices,
  externalHookServices,
  openTestAgent,
  permissionModeServices,
  telemetryServices,
  useTestkitModel,
  type TestAgentContext,
  type TestAgentServiceOverride,
} from '../../harness';

const model = useTestkitModel();
const STALE = 'The todo list has not been updated in the last';

const open = (...overrides: readonly TestAgentServiceOverride[]) =>
  openTestAgent(
    permissionModeServices('yolo'),
    execEnvServices({ processRunner: createCommandRunner('clean') }),
    ...overrides,
    { model: model() },
  );

let asked = 0;
const prompt = (session: TestAgentContext) =>
  session.rpc.prompt({ input: [{ type: 'text', text: `Request ${++asked}.` }] });

async function ask(session: TestAgentContext, ...steps: ScriptedStep[]): Promise<void> {
  model().script(...steps);
  await prompt(session);
  await session.untilTurnEnd();
}

const results = (lane: 'main' | 'subagent' = 'main') => model().requests(lane).at(-1)!.texts('tool');
const otherWork = (steps: number) => Array.from({ length: steps }, (_, index) => (index % 2 === 0 ? bash('git status') : todoList()));
const reminders = (lane: 'main' | 'subagent' = 'main') =>
  model().requests(lane).map(({ remindersSinceReply }) => remindersSinceReply.filter((text) => text.startsWith(STALE)).length);

describe('the todo list', () => {
  it('keeps what the model wrote until it is replaced or cleared', async () => {
    const session = await open();
    await ask(session, todoList(), todoList([{ title: 'first', status: 'pending' }, { title: 'second', status: 'in_progress' }]), todoList(), say('Planned.'));
    await ask(session, todoList([{ title: 'third', status: 'done' }]), todoList(), todoList([]), todoList(), say('Cleared.'));

    const [empty, , written, , replaced, , cleared] = results();
    expect(empty).toBe('Todo list is empty.');
    expect(written).toBe('Current todo list:\n  [pending] first\n  [in_progress] second');
    expect(replaced).toBe('Current todo list:\n  [done] third');
    expect(cleared).toBe('Todo list is empty.');
    await session.dispose();
  });

  it('is still there after a restart, saved in the form earlier versions read', async () => {
    const session = await open();
    await ask(session, todoList([{ title: 'kept', status: 'in_progress' }]), say('Planned.'));
    const saved = (await session.persistedWireRecords()).filter(({ type }) => type === 'tools.update_store');
    expect(saved).toEqual([
      { type: 'tools.update_store', agentId: 'main', key: 'todo', value: [{ title: 'kept', status: 'in_progress' }], time: expect.any(Number) },
    ]);

    const restarted = await session.resumeFromWire();
    await ask(restarted, todoList(), say('Here it is.'));
    expect(results().at(-1)).toBe('Current todo list:\n  [in_progress] kept');
    await restarted.dispose();
    await session.dispose();
  });

  it('drops damaged items from a saved session and keeps the rest', async () => {
    const session = await open();
    await session.restore([
      { type: 'metadata', protocol_version: '1.5', min_protocol_version: '1.5', created_at: 0 },
      {
        type: 'tools.update_store', agentId: 'main', key: 'todo',
        value: [{ title: 'valid', status: 'done' }, { title: 'missing status' }, { title: 123, status: 'pending' }, 'garbage'],
      },
    ]);
    await ask(session, todoList(), say('Here it is.'));
    expect(results().at(-1)).toBe('Current todo list:\n  [done] valid');
    await session.dispose();
  });

  it('is separate for each agent', async () => {
    const session = await open();
    model().lane('subagent').script(
      todoList(), todoList([{ title: 'sub task', status: 'done' }]), todoList(), say('The delegated work is finished. '.repeat(20)),
    );
    await ask(
      session,
      todoList([{ title: 'main task', status: 'pending' }]),
      delegate({ description: 'Help', prompt: 'Do the delegated work.', subagent_type: 'coder' }),
      todoList(),
      say('Done.'),
    );
    expect(results('subagent')).toEqual([
      'Todo list is empty.', expect.stringContaining('Todo list updated.'), 'Current todo list:\n  [done] sub task',
    ]);
    expect(results().at(-1)).toBe('Current todo list:\n  [pending] main task');
    await session.dispose();
  });
});

describe('a reminder about the todo list', () => {
  it('comes after ten steps without an update, and again ten steps later', async () => {
    const session = await open();
    await ask(session, todoList([{ title: 'write tests', status: 'pending' }]), ...otherWork(21), say('Still on it.'));
    expect(reminders()).toEqual(Array.from({ length: 23 }, (_, index) => (index === 11 || index === 21 ? 1 : 0)));
    expect(model().requests('main')[11]!.remindersSinceReply).toEqual([
      expect.stringMatching(/^The todo list has not been updated in the last 10 steps \(0\/1 done, none in_progress\).*1\. \[pending\] write tests$/s),
    ]);
    await session.dispose();
  });

  it.each([
    ['is empty', []],
    ['has no open item', [{ title: 'write tests', status: 'done' }]],
  ] as const)('does not come when the list %s', async (_, todos) => {
    const session = await open();
    await ask(session, todoList(todos), ...otherWork(11), say('Done.'));
    expect(reminders()).toEqual(Array.from({ length: 13 }, () => 0));
    await session.dispose();
  });

  it('does not come to a subagent', async () => {
    const session = await open();
    model().lane('subagent').script(
      todoList([{ title: 'sub task', status: 'pending' }]), ...otherWork(11), say('The delegated work is finished. '.repeat(20)),
    );
    await ask(session, delegate({ description: 'Help', prompt: 'Do the delegated work.', subagent_type: 'coder' }), say('Done.'));
    expect(reminders('subagent')).toEqual(Array.from({ length: 13 }, () => 0));
    await session.dispose();
  });
});

it('telemetry tells how each turn left the todo list', async () => {
  const records: TelemetryRecord[] = [];
  let blockNext = false;
  const session = await open(
    telemetryServices(recordingTelemetry(records)),
    externalHookServices({
      trigger: async (event) => {
        if (!blockNext || event !== 'UserPromptSubmit') return [];
        blockNext = false;
        return [{ action: 'block', reason: 'Not now.' }];
      },
      triggerBlock: async () => undefined,
      fireAndForgetTrigger: async () => [],
    }),
  );
  const of = (name: string) => records.filter(({ event }) => event === name).map(({ properties }) => properties);

  await ask(session, say('Nothing to track.'));
  await ask(
    session,
    todoList([{ title: 'parse config', status: 'done' }, { title: 'update callers', status: 'in_progress' }]),
    ...otherWork(10),
    say('Working.'),
  );
  model().script(held('cancelled', say('Streaming before the cancel.'), 1));
  await prompt(session);
  await model().hold('cancelled').reached();
  await session.rpc.cancel({});
  await session.untilTurnEnd();
  await ask(session, httpError(400, { message: 'Bad request.' }));

  blockNext = true;
  await prompt(session);
  model().script(held('after the blocked prompt', todoList([])), say('Cleared.'));
  await prompt(session);
  await model().hold('after the blocked prompt').reached();
  session.newEvents();
  model().hold('after the blocked prompt').release();
  await session.untilTurnEnd();
  await ask(session, say('Nothing left.'));

  expect(of('todo_reminder_shown')).toEqual([
    expect.objectContaining({ turn_id: 1, steps_since_write: 10, item_count: 2, open_count: 1 }),
  ]);
  expect(of('todo_turn_ended')).toEqual([
    expect.objectContaining({ turn_id: 1, reason: 'completed', item_count: 2, open_count: 1, updated_in_turn: true }),
    expect.objectContaining({ turn_id: 2, reason: 'cancelled', item_count: 2, open_count: 1, updated_in_turn: false }),
    expect.objectContaining({ reason: 'failed', item_count: 2, open_count: 1, updated_in_turn: false }),
    expect.objectContaining({ reason: 'completed', item_count: 0, open_count: 0, updated_in_turn: true }),
  ]);
  await session.dispose();
});
