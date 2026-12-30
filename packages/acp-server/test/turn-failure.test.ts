import { access, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { ClientCapabilities, SessionNotification } from '@agentclientprotocol/sdk';
import {
  AgentLoopEvent,
  getLiveSessionById,
  IAgentLifecycleService,
  IAgentLoopService,
  IEventBus,
  MAIN_AGENT_ID,
  MAX_IMAGE_EDGE_PX,
} from '@moonshot-ai/agent-core-v2';
import { deferred, mergeKimiConfig, nodeShellCommand, writeKimiConfig, type KimiConfig } from '@moonshot-ai/testkit/fixtures';
import { agent, bash, batch, call, createGoal, exitPlanMode, fakeModelConfig, finishWith, held, httpError, read, say, updateGoal, write, writePlan, type ReplyStep } from '@moonshot-ai/testkit/model';
import {
  homeFixtures,
  modelFixtures,
  useNetworkGuard,
  type HomeFixtures,
  type ModelFixtures,
} from '@moonshot-ai/testkit/vitest';
import { createLoop, loopProjection, toLoopRecord, type LoopEmitted as CoreLoopEmitted, type LoopEmitted, type TurnOutcome } from '@moonshot-ai/core/loop/index';
import { createUserMessage } from '@moonshot-ai/core/llm/message';
import { ToolExecutor } from '@moonshot-ai/core/tool/tool-executor';
import { deferred as coreDeferred, done as coreDone, fullRequester } from '../../core/test/loop/helpers';
import { describe, expect, test as base, vi } from 'vitest';

import { retryingToSessionUpdate } from '../src/events-map';
import { AcpSession } from '../src/session';
import { createTestClient, type TestClient } from './_helpers/acpClient';

useNetworkGuard();

function emitAgentEvent(
  listeners: ReadonlyMap<string, (event: unknown) => void>,
  name: string,
  payload: unknown,
): void {
  const loop = (event: LoopEmitted): void => {
    listeners.get('agent.loop.event')?.({
      type: 'agent.loop.event',
      agentId: 'main',
      time: Date.now(),
      event,
    });
  };
  if (name === 'turn.started') {
    const { turnId, origin, promptId } = payload as { turnId: number; origin?: { kind: string }; promptId?: string };
    const promptIds = promptId === undefined ? [] : [promptId];
    const originField = origin === undefined ? {} : { origin };
    loop({ type: 'turn.starting', turnId, trigger: 'normal', ...originField, promptIds });
    loop({ type: 'turn.started', turnId, trigger: 'normal', ...originField, promptIds });
    loop({
      type: 'message.appended',
      turnId,
      source: 'normal',
      ...(promptId === undefined ? {} : { promptId }),
      message: {
        role: 'user',
        content: [{ type: 'text', text: origin !== undefined && origin.kind !== 'user' ? 'agent turn' : 'prompt' }],
        attributes: { ...(promptId === undefined ? {} : { promptId }), ...originField },
      },
    });
    return;
  }
  if (name === 'turn.ended') {
    const { turnId, reason, error, continuation } = payload as {
      turnId: number;
      reason: 'completed' | 'cancelled' | 'failed' | 'blocked';
      error?: { code: string; message: string };
      continuation?: 'turn' | 'background' | 'none';
    };
    const outcome: TurnOutcome = reason === 'completed'
      ? { type: 'done' }
      : reason === 'cancelled'
        ? { type: 'aborted', reason: 'user' }
        : reason === 'blocked'
          ? { type: 'blocked', at: 'turn.starting', cause: { by: 'hook', reason: 'blocked', message: error?.message } }
          : { type: 'failed', error: Object.assign(new Error(error?.message ?? 'failed'), { code: error?.code ?? 'internal' }) };
    loop({ type: 'turn.ended', turnId, outcome, promptIds: [], ...(continuation === undefined ? {} : { continuation }) });
    return;
  }
  if (name === 'prompt.canceled') {
    loop({ type: 'prompt.canceled', ...(payload as { promptId: string; canceled: boolean }) });
    return;
  }
  listeners.get(name)?.(payload);
}
type Fixtures = HomeFixtures & ModelFixtures;
const test = base.extend<Fixtures>({ ...homeFixtures(), ...modelFixtures() });

async function inAcpSession(
  fixtures: Fixtures,
  config: KimiConfig,
  run: (client: TestClient, sessionId: string) => Promise<void>,
  clientCapabilities: ClientCapabilities = {},
): Promise<void> {
  await fixtures.model.listen();
  await writeKimiConfig(fixtures.testHome.dataDir,{ ...mergeKimiConfig(fakeModelConfig(fixtures.model), config), promptPrediction: { enabled: false } });
  const client = await createTestClient({ homeDir: fixtures.testHome.dataDir });
  try {
    await client.send('initialize', { protocolVersion: 1, clientCapabilities });
    const { sessionId } = (await client.send('session/new', {
      cwd: fixtures.testHome.workspace,
      mcpServers: [],
    })) as { sessionId: string };
    await run(client, sessionId);
  } finally {
    await client.close();
  }
}

function promptAnswer(client: TestClient, sessionId: string, text: string): Promise<unknown> {
  return client.send('session/prompt', { sessionId, prompt: [{ type: 'text', text }] }).then(
    (result) => ({ result }),
    (error: unknown) => ({ error: JSON.parse((error as Error).message) as unknown }),
  );
}

function agentText(client: TestClient, sessionId: string): string {
  return client
    .sessionUpdates()
    .map(
      (message) =>
        message.params as {
          sessionId: string;
          update: { sessionUpdate: string; content?: { text?: string } };
        },
    )
    .filter(
      (message) =>
        message.sessionId === sessionId && message.update.sessionUpdate === 'agent_message_chunk',
    )
    .map((message) => message.update.content?.text ?? '')
    .join('');
}

function updatesOf(
  client: TestClient,
  sessionId: string,
  kind: string,
): Array<{ sessionUpdate: string; description?: string }> {
  return client
    .sessionUpdates()
    .map(
      (message) =>
        message.params as {
          sessionId: string;
          update: { sessionUpdate: string; description?: string };
        },
    )
    .filter((message) => message.sessionId === sessionId && message.update.sessionUpdate === kind)
    .map((message) => message.update);
}

describe('how session/prompt answers a turn that ended', () => {
  test('answers with the error when a model request fails, and takes the next prompt', { timeout: 30_000 }, async ({ model, testHome }) => {
    model.script(
      httpError(400, { message: 'The model service rejected the request.' }),
      say('Recovered.'),
    );
    await inAcpSession({ model, testHome }, {}, async (client, sessionId) => {
      expect(await promptAnswer(client, sessionId, 'Trigger a failure.')).toMatchObject({
        error: {
          code: -32603,
          message: expect.stringContaining('The model service rejected the request.'),
          data: { code: 'provider.api_error' },
        },
      });
      expect(await promptAnswer(client, sessionId, 'Try again.')).toMatchObject({
        result: { stopReason: 'end_turn' },
      });
      expect(agentText(client, sessionId)).toBe('Recovered.');
    });
    expect(model.requests('main').map((request) => request.state)).toEqual([
      'failed',
      'finished',
    ]);
  });

  test('answers with the error when a turn runs out of steps', { timeout: 30_000 }, async ({ model, testHome }) => {
    const notes = join(testHome.workspace, 'notes.txt');
    await writeFile(notes, 'Step one.\n');
    model.script(read(notes));
    await inAcpSession({ model, testHome }, { loopControl: { max_steps_per_turn: 1 } }, async (client, sessionId) => {
      expect(await promptAnswer(client, sessionId, 'Keep going.')).toMatchObject({
        error: {
          code: -32603,
          message: expect.stringContaining('max_steps_per_turn'),
          data: { code: 'loop.max_steps_exceeded' },
        },
      });
    });
    expect(model.requests('main')).toHaveLength(1);
  });

  test('answers with auth_required when the model service rejects the credentials', { timeout: 30_000 }, async ({ model, testHome }) => {
    model.script(httpError(401, { message: 'The credentials were rejected.' }));
    await inAcpSession({ model, testHome }, {}, async (client, sessionId) => {
      expect(await promptAnswer(client, sessionId, 'Hello.')).toMatchObject({
        error: { code: -32000, message: expect.stringContaining('The credentials were rejected.') },
      });
    });
  });

  test('answers a 403 for a used-up plan with the limit, and only a 403 for missing access with auth_required', { timeout: 30_000 }, async ({ model, testHome }) => {
    const limit = "You've reached your 5-hour usage limit.";
    const access = 'Kimi For Coding is currently only available for Coding Agents.';
    model.script(
      httpError(403, { type: 'access_terminated_error', message: limit }),
      httpError(403, { type: 'access_terminated_error', message: access }),
    );
    await inAcpSession({ model, testHome }, {}, async (client, sessionId) => {
      expect(await promptAnswer(client, sessionId, 'Hello.')).toMatchObject({
        error: { code: -32603, message: limit, data: { code: 'provider.api_error' } },
      });
      expect(await promptAnswer(client, sessionId, 'Hello again.')).toMatchObject({
        error: { code: -32000, message: expect.stringContaining(access) },
      });
    });
    expect(model.requests('main')).toHaveLength(2);
  });

  test('ends with refusal when the model service filters the response', { timeout: 30_000 }, async ({ model, testHome }) => {
    model.script(finishWith('filtered', say('Partial.')));
    await inAcpSession({ model, testHome }, {}, async (client, sessionId) => {
      expect(await promptAnswer(client, sessionId, 'Hello.')).toMatchObject({
        result: { stopReason: 'refusal' },
      });
    });
  });

  test('sends a warning notice when Auto Review is unavailable and falls back', { timeout: 30_000 }, async ({ model, testHome }) => {
    model.script(
      call('Bash', { command: 'mkdir -p .tmp/acp-review' }),
      say('Done.'),
    );
    model.lane('side').script(
      httpError(400, { message: 'prompt is too long', type: 'context_length_exceeded' }),
    );
    await inAcpSession(
      { model, testHome },
      {
        defaultPermissionMode: 'auto',
        extra: { experimental: { cli: { auto_review: true } } },
      },
      async (client, sessionId) => {
        expect(await promptAnswer(client, sessionId, 'Create the directory.')).toEqual({
          result: { stopReason: 'end_turn' },
        });
        expect(updatesOf(client, sessionId, 'notice')).toContainEqual(expect.objectContaining({
          severity: 'warning',
          title: 'Tool approval review unavailable',
          description: expect.stringContaining('Tool approval review is unavailable'),
        }));
        expect(agentText(client, sessionId)).toBe('Done.');
      },
      { session: { notices: {} } },
    );
  });
});

describe('when the editor cannot return a permission decision', () => {
  const ended = { result: { stopReason: 'end_turn' } };
  const failures = [
    { name: 'RPC error', answer: () => { throw new Error('private client detail'); } },
    { name: 'unknown option', answer: () => ({ outcome: { outcome: 'selected', optionId: 'private-option' } }) },
  ];

  for (const { name, answer } of failures) {
    test(`${name} leaves the file untouched and asks again on the next attempt`, async ({ model, testHome }) => {
      const file = { path: 'notes.txt', content: 'Reviewed.' };
      const path = join(testHome.workspace, file.path);
      model.script(write(file), say('Checking.'));
      await inAcpSession({ model, testHome }, { defaultPermissionMode: 'manual' }, async (client, sessionId) => {
        const permission = vi.fn(answer);
        client.onRequest('session/request_permission', permission);
        expect(await promptAnswer(client, sessionId, 'Write the notes.')).toEqual(ended);
        expect(permission).toHaveBeenCalledTimes(1);
        await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' });
        const result = model.requests('main')[1]!.texts('tool').at(-1)!;
        expect(result).toContain('approval failed');
        expect(result).not.toMatch(/user rejected|private/);
        expect(updatesOf(client, sessionId, 'tool_call_update')).toContainEqual(
          expect.objectContaining({ status: 'failed', rawOutput: expect.stringContaining('approval failed') }),
        );
        model.script(write(file), say('Finished.'));
        const approve = vi.fn(() => ({ outcome: { outcome: 'selected', optionId: 'approve_once' } }));
        client.onRequest('session/request_permission', approve);
        expect(await promptAnswer(client, sessionId, 'Try again.')).toEqual(ended);
        expect(approve).toHaveBeenCalledTimes(1);
        expect(await readFile(path, 'utf8')).toBe(file.content);
        expect(model.requests('main')).toHaveLength(4);
        expect(model.requests('main')[2]!.texts('tool')).toContain(result);
      });
    });

    test(`${name} ends plan review without reporting a rejection or leaving Plan mode`, async ({ model, testHome }) => {
      model.script(writePlan('# Check fares\n- Compare ticket prices'), exitPlanMode(), say('Still planning.'));
      await inAcpSession({ model, testHome }, {}, async (client, sessionId) => {
        await client.send('session/set_mode', { sessionId, modeId: 'plan' });
        client.onRequest('session/request_permission', answer);
        expect(await promptAnswer(client, sessionId, 'Plan the fare check.')).toEqual(ended);
        expect(model.requests('main')).toHaveLength(2);
        expect(await promptAnswer(client, sessionId, 'What happened?')).toEqual(ended);
        const followUp = model.requests('main')[2]!;
        expect(followUp.texts('tool').at(-1)).toContain('Plan approval failed. Plan mode remains active.');
        expect(followUp.remindersSinceReply.join(' ')).toContain('Plan mode is active');
      });
    });
  }
});

test('delivers each goal outcome once to its own session after both prompts end', { timeout: 30_000 }, async ({ model, testHome }) => {
  const summary = 'The draft and the signed copy agree.';
  const blocker = 'Which of the two conflicting dates should I use?';
  model.script(
    createGoal('Check the signed copy.'), updateGoal('complete'), held('summary', say(summary)),
    createGoal('Publish on two incompatible dates.'), updateGoal('blocked'), held('blocker', say(blocker)),
  );
  await inAcpSession({ model, testHome }, {}, async (client, first) => {
    const { sessionId: second } = await client.send('session/new', {
      cwd: testHome.workspace, mcpServers: [],
    }) as { sessionId: string };
    expect(second).not.toBe(first);
    client.onRequest('session/request_permission', () => ({
      outcome: { outcome: 'selected', optionId: 'approve_once' },
    }));

    const ended = { result: { stopReason: 'end_turn' } };
    expect(await promptAnswer(client, first, 'Set a goal to check the signed copy.')).toEqual(ended);
    await model.hold('summary').reached();
    expect(await promptAnswer(client, second, 'Set a goal to resolve the publication date.')).toEqual(ended);
    await model.hold('blocker').reached();

    const replies = () => [agentText(client, first), agentText(client, second)];
    const usage = () => [first, second].map((id) => updatesOf(client, id, 'usage_update').length);
    expect(replies()).toEqual(['', '']);
    model.hold('blocker').release();
    try {
      await expect.poll(replies, { timeout: 5_000 }).toEqual(['', blocker]);
    } finally {
      model.hold('summary').release();
    }
    await expect.poll(usage, { timeout: 5_000 }).toEqual([2, 2]);
    expect(replies()).toEqual([summary, blocker]);

    model.script(say('No differences.'), say('I will use Friday.'));
    expect(await promptAnswer(client, first, 'Any differences?')).toEqual(ended);
    expect(await promptAnswer(client, second, 'Use Friday.')).toEqual(ended);
    await expect.poll(usage, { timeout: 5_000 }).toEqual([3, 3]);
    expect(replies()).toEqual([summary + 'No differences.', blocker + 'I will use Friday.']);
    const followUps = model.requests('main').slice(-2);
    expect(followUps.map((request) => request.texts('assistant').filter(Boolean))).toEqual([[summary], [blocker]]);
  });
});

test('drops late output and accepts a new prompt when a notification is aborted before its first step', async ({ model, testHome }) => {
  model.script(say('Fresh answer.'));
  await inAcpSession({ model, testHome }, {}, async (client, sessionId) => {
    const live = getLiveSessionById(client.server.core.accessor, sessionId)!;
    const bus = live.accessor.get(IAgentLifecycleService).handleOf(MAIN_AGENT_ID)!.accessor.get(IEventBus);
    const emit = (event: AgentLoopEvent['event']) => bus.publish(new AgentLoopEvent({ agentId: MAIN_AGENT_ID, event }));
    const turnId = 42;
    emit({ type: 'turn.started', turnId, trigger: 'notify', promptIds: ['wake'] });
    emit({ type: 'message.appended', turnId, source: 'notify', promptId: 'wake', message: { role: 'user', content: [] } });
    emit({ type: 'turn.ended', turnId, outcome: { type: 'aborted' } });
    emit({ type: 'llm.delta.part', turnId, step: 1, part: { type: 'text', text: 'Stale reply.' } });

    expect(await promptAnswer(client, sessionId, 'Ready?')).toEqual({ result: { stopReason: 'end_turn' } });
    expect(agentText(client, sessionId)).toBe('Fresh answer.');
  });
});

test('streams a background task notification between editor prompts', { timeout: 30_000 }, async ({ model, testHome }) => {
  const started = 'Started the count in the background.';
  const finished = 'The background count is done: 42 files.';
  const next = 'Here is the next answer.';
  const notes = join(testHome.workspace, 'notes.txt');
  await writeFile(notes, 'Example notes.\n');
  model.script(
    agent({ prompt: 'Count the files.', description: 'Count files', run_in_background: true }),
    say(started),
    held('report', read(notes, { id: 'notification_read' })),
    say(finished),
    say(next),
  );
  model.lane('subagent').script(held('counting', say('42 files')));

  await inAcpSession({ model, testHome }, {}, async (client, sessionId) => {
    const updates = () => client.sessionUpdates()
      .map(({ params }) => params as SessionNotification)
      .filter((params) => params.sessionId === sessionId)
      .map(({ update }) => update);

    expect(await promptAnswer(client, sessionId, 'Count the files in the background.')).toEqual({
      result: { stopReason: 'end_turn' },
    });
    await model.hold('counting').reached();
    expect(agentText(client, sessionId)).toBe(started);

    model.hold('counting').release();
    await model.hold('report').reached();
    model.hold('report').release();
    await expect.poll(() => agentText(client, sessionId)).toBe(started + finished);
    const readCallId = updates()
      .filter((update) => update.sessionUpdate === 'tool_call')
      .find((update) => update.toolCallId.endsWith(':notification_read'))?.toolCallId;
    expect(readCallId).toBeDefined();
    expect(updates()).toContainEqual(expect.objectContaining({
      sessionUpdate: 'tool_call_update',
      toolCallId: readCallId,
      status: 'completed',
    }));
    expect(model.requests('main')[2]?.texts('user').join('\n')).toContain('type="task.completed"');

    await expect.poll(() => updates().filter((update) => update.sessionUpdate === 'usage_update')).toHaveLength(2);
    expect(await promptAnswer(client, sessionId, 'What is next?')).toEqual({ result: { stopReason: 'end_turn' } });
    expect(agentText(client, sessionId)).toBe(started + finished + next);
  });
});

describe('a prompt sent while the agent works on its own', () => {
  const ended = { result: { stopReason: 'end_turn' } };
  const startReport = async (client: TestClient, model: Fixtures['model'], sessionId: string) => {
    expect(await promptAnswer(client, sessionId, 'Count the files in the background.')).toEqual(ended);
    await model.hold('counting').reached();
    model.hold('counting').release();
    await model.hold('report').reached();
  };
  const scriptReport = (model: Fixtures['model'], ...rest: readonly ReplyStep[]) => {
    model.script(
      agent({ prompt: 'Count the files.', description: 'Count files', run_in_background: true }),
      say('Started.'),
      held('report', say('Counted 42 files.')),
      ...rest,
    );
    model.lane('subagent').script(held('counting', say('42 files')));
  };

  test('waits for the report of a background task, then gets its own answer', { timeout: 30_000 }, async ({ model, testHome }) => {
    scriptReport(model, held('answer', say('The largest is notes.txt.')));
    await inAcpSession({ model, testHome }, {}, async (client, sessionId) => {
      await startReport(client, model, sessionId);
      let settled = false;
      const answer = promptAnswer(client, sessionId, 'Which file is the largest?').finally(() => { settled = true; });
      await client.send('session/set_mode', { sessionId, modeId: 'default' });
      expect(settled).toBe(false);

      model.hold('report').release();
      await model.hold('answer').reached();
      expect(agentText(client, sessionId)).toBe('Started.Counted 42 files.');
      expect(settled).toBe(false);
      model.hold('answer').release();

      expect(await answer).toEqual(ended);
      expect(agentText(client, sessionId)).toBe('Started.Counted 42 files.The largest is notes.txt.');
      expect(model.requests('main').at(-1)!.userTextsSinceReply.join(' ')).toContain('Which file is the largest?');
    });
  });

  test('shows the work of the agent while the prompt waits', { timeout: 30_000 }, async ({ model, testHome }) => {
    const notes = join(testHome.workspace, 'notes.txt');
    await writeFile(notes, 'Example notes.\n');
    model.script(
      agent({ prompt: 'Count the files.', description: 'Count files', run_in_background: true }),
      say('Started.'),
      held('report', read(notes, { id: 'report_read' })),
      held('summary', say('Counted.')),
      say('Next answer.'),
    );
    model.lane('subagent').script(held('counting', say('42 files')));
    await inAcpSession({ model, testHome }, {}, async (client, sessionId) => {
      await startReport(client, model, sessionId);
      const answer = promptAnswer(client, sessionId, 'What is next?');
      await client.send('session/set_mode', { sessionId, modeId: 'default' });
      model.hold('report').release();
      await model.hold('summary').reached();
      await expect.poll(() => updatesOf(client, sessionId, 'tool_call_update')).toContainEqual(
        expect.objectContaining({ toolCallId: expect.stringContaining('report_read'), status: 'completed' }),
      );
      model.hold('summary').release();
      expect(await answer).toEqual(ended);
      expect(agentText(client, sessionId)).toBe('Started.Counted.Next answer.');
    });
  });

  test('cancel stops the turn of the agent and the waiting prompt', { timeout: 30_000 }, async ({ model, testHome }) => {
    scriptReport(model);
    await inAcpSession({ model, testHome }, {}, async (client, sessionId) => {
      await startReport(client, model, sessionId);
      const answer = promptAnswer(client, sessionId, 'Which file is the largest?');
      await client.send('session/set_mode', { sessionId, modeId: 'default' });
      client.notify('session/cancel', { sessionId });
      expect(await answer).toEqual({ result: { stopReason: 'cancelled' } });
      await expect.poll(() => model.requests('main').at(-1)!.state).toBe('aborted');
      const sent = model.requests('main').length;

      model.script(say('Ready.'));
      expect(await promptAnswer(client, sessionId, 'Are you there?')).toEqual(ended);
      expect(model.requests('main')).toHaveLength(sent + 1);
      expect(agentText(client, sessionId)).toBe('Started.Ready.');
    });
  });

  test('an approval the agent needs still reaches the editor', { timeout: 30_000 }, async ({ model, testHome }) => {
    model.script(
      agent({ prompt: 'Count the files.', description: 'Count files', run_in_background: true }),
      say('Started.'),
      held('report', write({ path: 'count.txt', content: '42' })),
      say('Saved.'),
      say('Next answer.'),
    );
    model.lane('subagent').script(held('counting', say('42 files')));
    await inAcpSession({ model, testHome }, { defaultPermissionMode: 'manual' }, async (client, sessionId) => {
      const approve = vi.fn(() => ({ outcome: { outcome: 'selected', optionId: 'approve_once' } }));
      client.onRequest('session/request_permission', approve);
      await startReport(client, model, sessionId);
      const answer = promptAnswer(client, sessionId, 'What is next?');
      await client.send('session/set_mode', { sessionId, modeId: 'default' });
      model.hold('report').release();
      expect(await answer).toEqual(ended);
      expect(approve).toHaveBeenCalledTimes(1);
      expect(await readFile(join(testHome.workspace, 'count.txt'), 'utf8')).toBe('42');
      expect(agentText(client, sessionId)).toBe('Started.Saved.Next answer.');
    });
  });

  test('reopening the session ends the waiting prompt and leaves the agent working', { timeout: 30_000 }, async ({ model, testHome }) => {
    scriptReport(model);
    await inAcpSession({ model, testHome }, {}, async (client, sessionId) => {
      await startReport(client, model, sessionId);
      const answer = promptAnswer(client, sessionId, 'Which file is the largest?');
      await client.send('session/set_mode', { sessionId, modeId: 'default' });
      await client.send('session/load', { sessionId, cwd: testHome.workspace, mcpServers: [] });
      expect(await answer).toEqual({ result: { stopReason: 'cancelled' } });
      const sent = model.requests('main').length;
      model.hold('report').release();
      await expect.poll(() => agentText(client, sessionId)).toContain('Counted 42 files.');

      model.script(say('Ready.'));
      expect(await promptAnswer(client, sessionId, 'Are you there?')).toEqual(ended);
      expect(model.requests('main')).toHaveLength(sent + 1);
      expect(model.requests('main').at(-1)!.userTextsSinceReply.join(' ')).not.toContain('Which file is the largest?');
    });
  });

  test('cancel starts no further report when another background task has finished', { timeout: 30_000 }, async ({ model, testHome }) => {
    model.script(
      batch(
        agent({ prompt: 'Count the files.', description: 'Count files', run_in_background: true }),
        agent({ prompt: 'Count the words.', description: 'Count words', run_in_background: true }),
      ),
      say('Started.'),
      held('report', say('Counted 42 files.')),
    );
    model.lane('subagent').script(held('counting', say('42 files')), held('words', say('900 words')));
    await inAcpSession({ model, testHome }, {}, async (client, sessionId) => {
      const loop = getLiveSessionById(client.server.core.accessor, sessionId)!
        .accessor.get(IAgentLifecycleService).handleOf(MAIN_AGENT_ID)!.accessor.get(IAgentLoopService);
      await startReport(client, model, sessionId);
      const answer = promptAnswer(client, sessionId, 'Which file is the largest?');
      await client.send('session/set_mode', { sessionId, modeId: 'default' });
      model.hold('words').release();
      await expect.poll(() => loop.snapshot().notificationCount).toBe(1);
      const sent = model.requests('main').length;
      client.notify('session/cancel', { sessionId });
      expect(await answer).toEqual({ result: { stopReason: 'cancelled' } });
      await expect.poll(() => loop.snapshot().state).toBe('idle');
      expect(model.requests('main')).toHaveLength(sent);
    });
  });

  test('a message steered while the prompt waits is handed back, and the prompt keeps its answer', { timeout: 30_000 }, async ({ model, testHome }) => {
    scriptReport(model, say('The largest is notes.txt.'));
    await inAcpSession({ model, testHome }, {}, async (client, sessionId) => {
      await startReport(client, model, sessionId);
      const answer = promptAnswer(client, sessionId, 'Which file is the largest?');
      await client.send('session/set_mode', { sessionId, modeId: 'default' });
      expect(await client.send('_session/steering', { sessionId, prompt: [{ type: 'text', text: 'Only text files.' }] })).toEqual({
        outcome: 'promptRequired',
        reason: 'noRunningTurn',
      });
      model.hold('report').release();
      expect(await answer).toEqual(ended);
      expect(agentText(client, sessionId)).toBe('Started.Counted 42 files.The largest is notes.txt.');
    });
  });

  test('withdrawing the waiting prompt request leaves the agent working', { timeout: 30_000 }, async ({ model, testHome }) => {
    scriptReport(model);
    await inAcpSession({ model, testHome }, {}, async (client, sessionId) => {
      await startReport(client, model, sessionId);
      const answer = promptAnswer(client, sessionId, 'Which file is the largest?');
      await client.send('session/set_mode', { sessionId, modeId: 'default' });
      client.cancelRequest('session/prompt');
      expect(await answer).toEqual({ result: { stopReason: 'cancelled' } });
      model.hold('report').release();
      await expect.poll(() => agentText(client, sessionId)).toBe('Started.Counted 42 files.');
    });
  });

  test('a second prompt is still refused while the first one waits', { timeout: 30_000 }, async ({ model, testHome }) => {
    scriptReport(model, say('First answer.'));
    await inAcpSession({ model, testHome }, {}, async (client, sessionId) => {
      await startReport(client, model, sessionId);
      const first = promptAnswer(client, sessionId, 'First question.');
      await client.send('session/set_mode', { sessionId, modeId: 'default' });
      expect(await promptAnswer(client, sessionId, 'Second question.')).toMatchObject({
        error: { code: -32600, data: { code: 'turn.agent_busy' } },
      });
      model.hold('report').release();
      expect(await first).toEqual(ended);
    });
  });

  test('runs between the turns of a goal, which then goes on', { timeout: 30_000 }, async ({ model, testHome }) => {
    model.script(
      createGoal('Check every page.'),
      say('Goal set.'),
      held('page 1', say('Page 1 checked.')),
      say('Page 2 is next.'),
      updateGoal('complete'),
      say('All pages checked.'),
    );
    await inAcpSession({ model, testHome }, {}, async (client, sessionId) => {
      client.onRequest('session/request_permission', () => ({
        outcome: { outcome: 'selected', optionId: 'approve_once' },
      }));
      expect(await promptAnswer(client, sessionId, 'Set a goal to check every page.')).toEqual(ended);
      await model.hold('page 1').reached();
      const answer = promptAnswer(client, sessionId, 'Which page is next?');
      await client.send('session/set_mode', { sessionId, modeId: 'default' });
      model.hold('page 1').release();
      expect(await answer).toEqual(ended);
      await expect.poll(() => agentText(client, sessionId)).toBe(
        'Goal set.Page 1 checked.Page 2 is next.All pages checked.',
      );
      expect(model.requests('main')[3]!.userTextsSinceReply.join(' ')).toContain('Which page is next?');
    });
  });

  test('a skill command is still refused', { timeout: 30_000 }, async ({ model, testHome }) => {
    scriptReport(model, say('Goal noted.'));
    await inAcpSession({ model, testHome }, {}, async (client, sessionId) => {
      await startReport(client, model, sessionId);
      expect(await promptAnswer(client, sessionId, '/write-goal ship it')).toMatchObject({
        error: { code: -32600, data: { code: 'turn.agent_busy' } },
      });
      model.hold('report').release();
      await expect.poll(() => agentText(client, sessionId)).toBe('Started.Counted 42 files.');
      expect(await promptAnswer(client, sessionId, '/write-goal ship it')).toEqual(ended);
    });
  });
});

test('streams the turn a blocking Stop hook continues between editor prompts', { timeout: 30_000 }, async ({ model, testHome }) => {
  const answer = 'The parser reads tokens.';
  const continued = 'I touched no files.';
  const reason = 'Also list the files you touched.';
  const decision = JSON.stringify({ hookSpecificOutput: { permissionDecision: 'deny', permissionDecisionReason: reason } });
  const stopHook = `node -e "console.log(JSON.stringify(${decision.replaceAll('"', "'")}))"`;
  model.script(say(answer), say(continued));

  await inAcpSession({ model, testHome }, { hooks: [{ event: 'Stop', command: stopHook }] }, async (client, sessionId) => {
    const usageUpdates = () => client.sessionUpdates()
      .map(({ params }) => params as SessionNotification)
      .filter((params) => params.sessionId === sessionId && params.update.sessionUpdate === 'usage_update');

    expect(await promptAnswer(client, sessionId, 'Describe the parser.')).toEqual({ result: { stopReason: 'end_turn' } });
    await expect.poll(() => usageUpdates()).toHaveLength(2);
    expect(agentText(client, sessionId)).toBe(answer + continued);
    expect(model.requests('main')).toHaveLength(2);
    expect(model.requests('main')[1]?.userTextsSinceReply.join('\n')).toContain(reason);
  });
});

test('emits usage updates for every queued autonomous turn behind a slow prompt launch', { timeout: 30_000 }, async ({ model, testHome }) => {
  const answer = 'The parser reads tokens.';
  const firstContinuation = 'First goal step.';
  const secondContinuation = 'Second goal step.';
  model.script(say(answer), say(firstContinuation), say(secondContinuation));

  await inAcpSession({ model, testHome }, {}, async (client, sessionId) => {
    const live = getLiveSessionById(client.server.core.accessor, sessionId);
    const loop = live?.accessor.get(IAgentLifecycleService).handleOf(MAIN_AGENT_ID)?.accessor.get(IAgentLoopService);
    expect(loop).toBeDefined();
    if (loop === undefined) return;
    const launchReached = deferred();
    const hook = loop.addLoopHook({
      id: 'test-slow-launch-marker',
      point: 'turn.starting',
      hook: () => {
        launchReached.resolve();
        return undefined;
      },
    });

    try {
      const pending = promptAnswer(client, sessionId, 'Describe the parser.');
      await launchReached.promise;
      await vi.waitFor(() => {
        expect(loop.snapshot()).toMatchObject({ state: 'idle', hasPendingRequests: false });
      });
      for (const text of ['Run the first goal step.', 'Run the second goal step.']) {
        loop.submit({
          role: 'user',
          content: [{ type: 'text', text }],
          attributes: { origin: { kind: 'system_trigger' } },
        });
      }
      await vi.waitFor(() => {
        expect(model.requests('main').map((request) => request.state)).toEqual(['finished', 'finished', 'finished']);
        expect(loop.snapshot()).toMatchObject({ state: 'idle', hasPendingRequests: false });
      });
      expect(await pending).toEqual({ result: { stopReason: 'end_turn' } });
      await expect.poll(() => updatesOf(client, sessionId, 'usage_update')).toHaveLength(3);
      expect(agentText(client, sessionId)).toBe(answer + firstContinuation + secondContinuation);
    } finally {
      hook.dispose();
    }
  });
});

describe('turn.starting hook suspension', () => {
  function mainLoop(client: TestClient, sessionId: string): IAgentLoopService {
    return getLiveSessionById(client.server.core.accessor, sessionId)!
      .accessor.get(IAgentLifecycleService).handleOf(MAIN_AGENT_ID)!.accessor.get(IAgentLoopService);
  }

  function gatedPromptHook(hold: string, checking: string): string {
    return nodeShellCommand(`
      const { existsSync, writeFileSync } = require('node:fs');
      if (existsSync(${JSON.stringify(hold)})) {
        writeFileSync(${JSON.stringify(checking)}, '');
        setInterval(() => { if (!existsSync(${JSON.stringify(hold)})) process.exit(0); }, 20);
      }
    `);
  }

  test('cancels a handed-off continuation turn while its UserPromptSubmit hook is still running', { timeout: 30_000 }, async ({ model, testHome }) => {
    const [hold, checking] = [join(testHome.workspace, 'hold-hook'), join(testHome.workspace, 'hook-checking')];
    model.script(held('first', call('Bash', { command: 'true' }, { id: 'probe' })));
    await inAcpSession(
      { model, testHome },
      { defaultPermissionMode: 'yolo', hooks: [{ event: 'UserPromptSubmit', command: gatedPromptHook(hold, checking) }] },
      async (client, sessionId) => {
        const loop = mainLoop(client, sessionId);
        const answer = promptAnswer(client, sessionId, 'Describe the parser.');
        await model.hold('first').reached();

        await writeFile(hold, '');
        const continuation = loop.submit({
          role: 'user',
          content: [{ type: 'text', text: 'Continue with the follow-up.' }],
          attributes: { origin: { kind: 'user' } },
        });
        loop.notify({
          role: 'user',
          content: [{ type: 'text', text: 'Background task finished.' }],
          attributes: { origin: { kind: 'task' }, promptOnly: true },
        });
        model.hold('first').release();
        await vi.waitFor(() => access(checking));

        client.notify('session/cancel', { sessionId });

        expect(await answer).toEqual({ result: { stopReason: 'cancelled' } });
        await vi.waitFor(() => { expect(loop.snapshot().state).toBe('idle'); }, { timeout: 5_000 });
        expect(loop.promptSnapshot(continuation.id)?.state).toBe('cancelled');
        expect(model.requests('main')).toHaveLength(1);

        await rm(hold);
        model.script(say('Ready.'));
        expect(await promptAnswer(client, sessionId, 'Are you there?')).toEqual({ result: { stopReason: 'end_turn' } });
        expect(model.requests('main')).toHaveLength(2);
        expect(agentText(client, sessionId)).toBe('Ready.');
      },
    );
  });

  test('cancels a Stop-hook agent turn while a turn.starting hook is still running', { timeout: 30_000 }, async ({ model, testHome }) => {
    const decision = JSON.stringify({ hookSpecificOutput: { permissionDecision: 'deny', permissionDecisionReason: 'Keep going.' } });
    const stopHook = `node -e "console.log(JSON.stringify(${decision.replaceAll('"', "'")}))"`;
    model.script(say('First answer.'));
    await inAcpSession({ model, testHome }, { hooks: [{ event: 'Stop', command: stopHook }] }, async (client, sessionId) => {
      const loop = mainLoop(client, sessionId);
      const entered = deferred();
      const aborted = deferred();
      const hook = loop.addLoopHook({
        id: 'test-hold-continuation',
        point: 'turn.starting',
        hook: async (event, signal) => {
          if (event.trigger !== 'notify') return undefined;
          entered.resolve();
          signal.addEventListener('abort', () => aborted.resolve(), { once: true });
          await aborted.promise;
          return undefined;
        },
      });
      try {
        const answer = promptAnswer(client, sessionId, 'Describe the parser.');
        await entered.promise;

        client.notify('session/cancel', { sessionId });

        await vi.waitFor(() => { expect(aborted.settled).toBe(true); }, { timeout: 5_000 });
        await vi.waitFor(() => { expect(loop.snapshot().state).toBe('idle'); }, { timeout: 5_000 });
        expect(await answer).toEqual({ result: { stopReason: 'end_turn' } });
        expect(model.requests('main')).toHaveLength(1);
        expect(agentText(client, sessionId)).toBe('First answer.');
      } finally {
        aborted.resolve();
        hook.dispose();
      }
    });
  });

  test('cancels a normal prompt while its UserPromptSubmit hook is still running', { timeout: 30_000 }, async ({ model, testHome }) => {
    const [hold, checking] = [join(testHome.workspace, 'hold-hook'), join(testHome.workspace, 'hook-checking')];
    await inAcpSession(
      { model, testHome },
      { hooks: [{ event: 'UserPromptSubmit', command: gatedPromptHook(hold, checking) }] },
      async (client, sessionId) => {
        const loop = mainLoop(client, sessionId);
        await writeFile(hold, '');
        const answer = promptAnswer(client, sessionId, 'Never reach the model.');
        await vi.waitFor(() => access(checking));

        client.notify('session/cancel', { sessionId });

        expect(await answer).toEqual({ result: { stopReason: 'cancelled' } });
        await vi.waitFor(() => { expect(loop.snapshot().state).toBe('idle'); }, { timeout: 5_000 });
        expect(model.requests('main')).toHaveLength(0);

        await rm(hold);
        model.script(say('After cancel.'));
        expect(await promptAnswer(client, sessionId, 'Hello.')).toEqual({ result: { stopReason: 'end_turn' } });
        expect(agentText(client, sessionId)).toBe('After cancel.');
      },
    );
  });

  test('cancels an agent-started turn while a turn.starting hook is still running', { timeout: 30_000 }, async ({ model, testHome }) => {
    await inAcpSession({ model, testHome }, {}, async (client, sessionId) => {
      const loop = mainLoop(client, sessionId);
      const entered = deferred();
      const aborted = deferred();
      const hook = loop.addLoopHook({
        id: 'test-hold-agent-turn',
        point: 'turn.starting',
        hook: async (_event, signal) => {
          entered.resolve();
          signal.addEventListener('abort', () => aborted.resolve(), { once: true });
          await aborted.promise;
          return undefined;
        },
      });
      try {
        loop.submit({
          role: 'user',
          content: [{ type: 'text', text: 'Run the autonomous check.' }],
          attributes: { origin: { kind: 'system_trigger' } },
        });
        await entered.promise;

        client.notify('session/cancel', { sessionId });

        await vi.waitFor(() => { expect(aborted.settled).toBe(true); }, { timeout: 5_000 });
        await vi.waitFor(() => { expect(loop.snapshot().state).toBe('idle'); }, { timeout: 5_000 });
        expect(model.requests('main')).toHaveLength(0);

        model.script(say('After cancel.'));
        expect(await promptAnswer(client, sessionId, 'Hello.')).toEqual({ result: { stopReason: 'end_turn' } });
        expect(agentText(client, sessionId)).toBe('After cancel.');
      } finally {
        aborted.resolve();
        hook.dispose();
      }
    });
  });

  test('cancels a background task notification turn while a turn.starting hook is still running', { timeout: 30_000 }, async ({ model, testHome }) => {
    const done = join(testHome.workspace, 'done');
    model.script(
      bash({ command: `until [ -e '${done}' ]; do sleep 0.05; done`, run_in_background: true, description: 'Wait' }),
      say('Started.'),
    );
    await inAcpSession({ model, testHome }, { defaultPermissionMode: 'yolo' }, async (client, sessionId) => {
      const loop = mainLoop(client, sessionId);
      const entered = deferred();
      const aborted = deferred();
      const hook = loop.addLoopHook({
        id: 'test-hold-task-turn',
        point: 'turn.starting',
        hook: async (event, signal) => {
          if (!event.pending.some((item) => item.message.attributes?.origin?.kind === 'task')) return undefined;
          entered.resolve();
          signal.addEventListener('abort', () => aborted.resolve(), { once: true });
          await aborted.promise;
          return undefined;
        },
      });
      try {
        expect(await promptAnswer(client, sessionId, 'Wait in the background.')).toEqual({ result: { stopReason: 'end_turn' } });
        await writeFile(done, '');
        await entered.promise;

        client.notify('session/cancel', { sessionId });

        await vi.waitFor(() => { expect(aborted.settled).toBe(true); }, { timeout: 5_000 });
        await vi.waitFor(() => { expect(loop.snapshot().state).toBe('idle'); }, { timeout: 5_000 });
        expect(model.requests('main')).toHaveLength(2);
        expect(agentText(client, sessionId)).toBe('Started.');
      } finally {
        aborted.resolve();
        hook.dispose();
      }
    });
  });

  test('answers a prompt whose step.starting hook blocks as a refusal without calling the model', { timeout: 30_000 }, async ({ model, testHome }) => {
    await inAcpSession({ model, testHome }, {}, async (client, sessionId) => {
      const loop = mainLoop(client, sessionId);
      const hook = loop.addLoopHook({
        id: 'test-block-step',
        point: 'step.starting',
        hook: () => ({ blocked: { by: 'step' as const, reason: 'blocked', message: 'No steps allowed.' } }),
      });
      try {
        expect(await promptAnswer(client, sessionId, 'Try to run a step.')).toEqual({ result: { stopReason: 'refusal' } });
        expect(model.requests('main')).toHaveLength(0);
      } finally {
        hook.dispose();
      }
    });
  });
});

describe('retry progress notifications', () => {
  test('sends live notices for each retry without adding assistant text', { timeout: 30_000 }, async ({ model, testHome }) => {
    const failure = httpError(429, {
      message: 'The example service is not ready yet.',
      retryAfterSeconds: 1,
    });
    model.script(failure, failure, say('Recovered.'));
    await inAcpSession(
      { model, testHome },
      {},
      async (client, sessionId) => {
        expect(await promptAnswer(client, sessionId, 'Trigger retries.')).toMatchObject({
          result: { stopReason: 'end_turn' },
        });
        const notices = updatesOf(client, sessionId, 'notice');
        expect(notices).toHaveLength(2);
        expect(notices[0]).toMatchObject({
          severity: 'warning',
          title: 'Model request failed; retrying (attempt 2)',
          description: expect.stringContaining('in 1s'),
        });
        expect(notices[0]?.description).toContain('429');
        expect(notices[0]?.description).toContain('The example service is not ready yet.');
        expect(notices[1]).toMatchObject({ title: 'Model request failed; retrying (attempt 3)' });
        expect(agentText(client, sessionId)).toBe('Recovered.');
      },
      { session: { notices: {} } },
    );
    expect(model.requests('main').map((request) => request.state)).toEqual([
      'failed',
      'failed',
      'finished',
    ]);
  });

  test('falls back to an assistant-visible message that stays out of model history', { timeout: 30_000 }, async ({ model, testHome }) => {
    model.script(
      httpError(429, { message: 'The example service is not ready yet.', retryAfterSeconds: 1 }),
      say('Recovered.'),
    );
    await inAcpSession({ model, testHome }, {}, async (client, sessionId) => {
      expect(await promptAnswer(client, sessionId, 'Trigger a retry.')).toMatchObject({
        result: { stopReason: 'end_turn' },
      });
      expect(updatesOf(client, sessionId, 'notice')).toHaveLength(0);
      const text = agentText(client, sessionId);
      expect(text).toContain('Model request failed; retrying (attempt 2)');
      expect(text).toContain('429');
      expect(text).toContain('The example service is not ready yet.');
      expect(text.endsWith('\n\nRecovered.')).toBe(true);
      expect(JSON.stringify(model.requests('main')[1]?.view.messages)).not.toContain(
        'Model request failed; retrying',
      );
    });
  });

  test('does not present an unbounded retry as exceeding a finite maximum', () => {
    const notification = retryingToSessionUpdate(
      'session-test',
      {
        failedAttempt: 10,
        nextAttempt: 11,
        maxAttempts: 10,
        delayMs: 0,
        errorName: 'rate_limit',
        errorMessage: 'Try again.',
        statusCode: 429,
      },
      true,
    );
    expect(notification).toMatchObject({
      update: {
        sessionUpdate: 'notice',
        title: 'Model request failed; retrying (attempt 11)',
        description: expect.stringContaining('immediately'),
      },
    });
  });
});

describe('a turn that fails after the editor asked to cancel it', () => {
  function cancellableSession(launch: Promise<void> = Promise.resolve()): {
    readonly session: AcpSession;
    readonly cancels: unknown[];
    promptSent(): boolean;
    promptId(): string;
    startTaskNotification(turnId: number): void;
    startTurn(turnId: number): void;
    turnId(): number | undefined;
    endTurnWithFailure(turnId: number): void;
  } {
    const cancels: unknown[] = [];
    let sentPromptId: string | undefined;
    const session = Object.create(AcpSession.prototype) as AcpSession;
    const internals = session as unknown as {
      driver?: { turnId?: number };
      agentStartedTurnIds: Set<number>;
      onTurnEnded(event: unknown): void;
      bindCoreTurnPromptIds(turnId: number, promptIds: readonly string[]): void;
    };
    Object.assign(session as unknown as Record<string, unknown>, {
      sessionId: 'session-test',
      skills: [],
      hostCommands: [],
      agentStartedTurnIds: new Set<number>(),
      pendingPromptAborts: new Set(),
      compactionPrompts: new Set(),
      terminalsAwaitingCall: [],
      conn: { sessionUpdate: async () => {} },
      imageLimits: { maxEdgePx: () => MAX_IMAGE_EDGE_PX },
      klient: { global: { kosong: { listModels: async () => [] } } },
      agent: {
        prompt: (input: { promptId?: string }) => {
          sentPromptId = input.promptId;
          return launch.then(() => ({ prompt_id: input.promptId, submitted: true, accepted_as: 'turn' }));
        },
        cancel: async (target?: unknown) => {
          cancels.push(target);
        },
      },
    });
    return {
      session,
      cancels,
      promptSent: () => sentPromptId !== undefined,
      promptId: () => {
        if (sentPromptId === undefined) throw new Error('the session has not launched a turn yet');
        return sentPromptId;
      },
      startTaskNotification: (turnId) => {
        internals.agentStartedTurnIds.add(turnId);
      },
      startTurn: (turnId) => {
        if (sentPromptId === undefined) throw new Error('the session has not launched a turn yet');
        internals.bindCoreTurnPromptIds(turnId, [sentPromptId]);
      },
      turnId: () => internals.driver?.turnId,
      endTurnWithFailure: (turnId) => {
        internals.onTurnEnded({
          turnId,
          reason: 'failed',
          error: { code: 'provider.api_error', message: 'The model service rejected the request.' },
        });
      },
    };
  }

  test('ends with cancelled when the cancel arrived before the turn started', async () => {
    const editor = cancellableSession();
    const answer = editor.session.prompt([{ type: 'text', text: 'Hello.' }]);
    await vi.waitFor(() => {
      expect(editor.promptSent()).toBe(true);
    });
    editor.session.cancel();
    editor.startTurn(7);
    await vi.waitFor(() => {
      expect(editor.turnId()).toBe(7);
    });
    expect(editor.cancels).toEqual([{ promptId: editor.promptId() }, { turnId: 7 }]);
    editor.endTurnWithFailure(7);

    await expect(answer).resolves.toEqual({ stopReason: 'cancelled' });
  });

  test('ends with cancelled when the cancel arrived while the turn was running', async () => {
    const editor = cancellableSession();
    const answer = editor.session.prompt([{ type: 'text', text: 'Hello.' }]);
    await vi.waitFor(() => {
      expect(editor.promptSent()).toBe(true);
    });
    editor.startTurn(7);
    await vi.waitFor(() => {
      expect(editor.turnId()).toBe(7);
    });
    editor.session.cancel();
    expect(editor.cancels).toEqual([{ turnId: 7 }]);
    editor.endTurnWithFailure(7);

    await expect(answer).resolves.toEqual({ stopReason: 'cancelled' });
  });

  test.for([
    ['a cancelled prompt that needs a sign-in', true, Object.assign(new Error('Provider returned 401'), { code: 'provider.auth_error' }), -32000],
    ['an aborted prompt the editor did not cancel', false, new DOMException('This operation was aborted', 'AbortError'), -32603],
  ] as const)('still answers with the error for %s when its launch fails', async ([, cancels, failure, code]) => {
    const launch = deferred();
    const editor = cancellableSession(launch.promise);
    const answer = editor.session.prompt([{ type: 'text', text: 'Hello.' }]);
    await vi.waitFor(() => {
      expect(editor.promptSent()).toBe(true);
    });
    if (cancels) editor.session.cancel();
    launch.reject(failure);

    await expect(answer).rejects.toMatchObject({ code });
  });

  test('cancels a task notification and the editor prompt that has no assigned turn', async () => {
    const editor = cancellableSession();
    const answer = editor.session.prompt([{ type: 'text', text: 'Hello.' }]);
    await vi.waitFor(() => {
      expect(editor.promptSent()).toBe(true);
    });
    editor.startTaskNotification(7);
    editor.session.cancel();
    expect(editor.cancels).toEqual([{ promptId: expect.any(String) }, { turnId: 7 }]);

    editor.endTurnWithFailure(7);
    editor.startTurn(8);
    await vi.waitFor(() => {
      expect(editor.turnId()).toBe(8);
    });
    expect(editor.cancels.at(-1)).toEqual({ turnId: 8 });
    editor.endTurnWithFailure(8);
    await expect(answer).resolves.toEqual({ stopReason: 'cancelled' });
  });
});

describe('a turn the agent starts before the editor prompt learns its turn', () => {
  type SessionArgs = ConstructorParameters<typeof AcpSession>;

  async function sessionWithHeldLaunch(): Promise<{
    readonly session: AcpSession;
    promptSent(): boolean;
    launch(turnId: number): void;
    rejectLaunch(error: unknown): void;
    startTurn(turnId: number, origin: unknown): void;
    startPromptTurn(turnId: number): void;
    endPromptTurn(turnId: number): void;
    say(turnId: number, text: string): void;
    endTurn(turnId: number): void;
    agentText(): string;
    agentEvent(name: string, event: unknown): void;
    createTerminal(terminalId: string, shellCommand: string): void;
    releaseTerminal(terminalId: string): Promise<void> | undefined;
    updates: readonly SessionNotification[];
  }> {
    const updates: SessionNotification[] = [];
    const agentListeners = new Map<string, (event: unknown) => void>();
    const busListeners: Array<(envelope: { event: unknown }) => void> = [];
    const unsubscribed = { dispose: () => {} };
    let launch: ((launched: unknown) => void) | undefined;
    let rejectLaunch: ((error: unknown) => void) | undefined;
    let sentPromptId: string | undefined;
    let terminals: Parameters<SessionArgs[3]['onTerminalCreated']> | undefined;
    const agent = {
      events: {
        on: (name: string, listener: (event: unknown) => void) => {
          agentListeners.set(name, listener);
          return unsubscribed;
        },
      },
      prompt: (input: { promptId?: string }) => {
        sentPromptId = input.promptId;
        return new Promise<unknown>((resolve, reject) => {
          launch = resolve;
          rejectLaunch = reject;
        });
      },
      cancel: async () => {},
      getModel: async () => 'k2',
      getThinking: async () => 'off',
    };
    const handle = {
      agent: () => agent,
      events: { on: () => unsubscribed },
      interactions: { list: async () => [] },
      skills: { list: async () => [] },
    };
    const session = new AcpSession(
      { sessionUpdate: async (notification: SessionNotification) => { updates.push(notification); } } as unknown as SessionArgs[0],
      { session: () => handle, events: { on: () => unsubscribed }, global: { kosong: { listModels: async () => [{ model: 'k2' }] } } } as unknown as SessionArgs[1],
      'session-test',
      { onTerminalCreated: (...listeners: Parameters<SessionArgs[3]['onTerminalCreated']>) => { terminals = listeners; return () => {}; } } as unknown as SessionArgs[3],
      false,
      undefined,
      () => ({
        subscribe: (event: unknown, listener: (envelope: { event: unknown }) => void) => {
          if (event === AgentLoopEvent) busListeners.push(listener);
          return unsubscribed;
        },
      }) as unknown as ReturnType<SessionArgs[6]>,
    );
    await session.init();
    const agentEvent = (name: string, event: unknown) => {
      emitAgentEvent(agentListeners, name, event);
    };
    const emitBus = (event: unknown) => {
      for (const listener of busListeners) listener({ event });
      agentListeners.get('agent.loop.event')?.({ type: 'agent.loop.event', agentId: 'main', time: Date.now(), event });
    };
    return {
      session,
      updates,
      agentEvent,
      createTerminal: (terminalId, shellCommand) => { terminals?.[0]({ sessionId: 'session-test', terminalId, shellCommand }); },
      releaseTerminal: (terminalId) => terminals?.[1]?.(terminalId),
      promptSent: () => launch !== undefined,
      launch: (turnId) => {
        if (launch === undefined) throw new Error('the session has not launched a turn yet');
        launch({ prompt_id: sentPromptId, submitted: true, accepted_as: 'turn', turnId });
      },
      rejectLaunch: (error) => {
        if (rejectLaunch === undefined) throw new Error('the session has not launched a turn yet');
        rejectLaunch(error);
      },
      startTurn: (turnId, origin) => {
        agentEvent('turn.started', { turnId, origin });
      },
      startPromptTurn: (turnId) => {
        if (sentPromptId === undefined) throw new Error('the session has not launched a turn yet');
        agentEvent('turn.started', { turnId, origin: { kind: 'user' }, promptId: sentPromptId });
      },
      endPromptTurn: (turnId) => {
        agentEvent('turn.ended', { turnId, reason: 'completed' });
      },
      say: (turnId, text) => {
        emitBus({ type: 'llm.delta.part', turnId, step: 1, block: 0, part: { type: 'text', text } });
      },
      endTurn: (turnId) => {
        agentEvent('turn.ended', { turnId, reason: 'completed' });
      },
      agentText: () =>
        updates
          .filter(({ update }) => update.sessionUpdate === 'agent_message_chunk')
          .map(({ update }) => (update as { content: { text: string } }).content.text)
          .join(''),
    };
  }

  test('streams the Stop hook continuation after the answer of the prompt it follows', async () => {
    const editor = await sessionWithHeldLaunch();
    const answer = editor.session.prompt([{ type: 'text', text: 'Describe the parser.' }]);
    await vi.waitFor(() => {
      expect(editor.promptSent()).toBe(true);
    });

    editor.startPromptTurn(1);
    editor.say(1, 'The parser reads tokens.');
    editor.endPromptTurn(1);
    editor.startTurn(2, { kind: 'system_trigger', name: 'stop_hook' });
    editor.say(2, 'I touched no files.');

    editor.launch(1);
    await expect(answer).resolves.toEqual({ stopReason: 'end_turn' });
    expect(editor.agentText()).toBe('The parser reads tokens.I touched no files.');

    editor.say(2, ' Done.');
    editor.endTurn(2);
    expect(editor.agentText()).toBe('The parser reads tokens.I touched no files. Done.');
  });

  test('still streams an agent turn queued behind an editor prompt that is rejected', async () => {
    const editor = await sessionWithHeldLaunch();
    const answer = editor.session.prompt([{ type: 'text', text: 'Describe the parser.' }]);
    await vi.waitFor(() => {
      expect(editor.promptSent()).toBe(true);
    });

    editor.say(2, 'The task ');
    editor.startTurn(2, { kind: 'task' });
    editor.say(2, 'finished.');
    expect(editor.agentText()).toBe('');

    editor.rejectLaunch(Object.assign(new Error('another turn is already in progress'), { code: 'turn.agent_busy' }));
    await expect(answer).rejects.toMatchObject({ data: { code: 'turn.agent_busy' } });
    expect(editor.agentText()).toContain('finished.');
  });

  test('returns promptRequired on steer when only an agent-started turn is active and buffers early steered continuation events in FIFO order', async () => {
    const updates: SessionNotification[] = [];
    const agentListeners = new Map<string, (event: unknown) => void>();
    const busListeners: Array<(envelope: { event: unknown }) => void> = [];
    const unsubscribed = { dispose: () => {} };
    let launchPrompt: ((launched: unknown) => void) | undefined;
    let sentPromptId: string | undefined;
    const steerResolvers: Array<(result: { steered: boolean; state: string; prompt_id: string; created_at: string }) => void> = [];
    const steerPromptIds: string[] = [];
    const agent = {
      events: {
        on: (name: string, listener: (event: unknown) => void) => {
          agentListeners.set(name, listener);
          return unsubscribed;
        },
      },
      prompt: (input: { promptId?: string }) => {
        sentPromptId = input.promptId;
        return new Promise<unknown>((resolve) => {
          launchPrompt = resolve;
        });
      },
      steer: (input: { promptId: string }) =>
        new Promise<{ steered: boolean; state: string; prompt_id: string; created_at: string }>((resolve) => {
          steerPromptIds.push(input.promptId);
          steerResolvers.push(resolve);
        }),
      cancel: async () => {},
      getModel: async () => 'k2',
      getThinking: async () => 'off',
    };
    const handle = {
      agent: () => agent,
      events: { on: () => unsubscribed },
      interactions: { list: async () => [] },
      skills: { list: async () => [] },
    };
    const session = new AcpSession(
      { sessionUpdate: async (notification: SessionNotification) => { updates.push(notification); } } as unknown as SessionArgs[0],
      { session: () => handle, events: { on: () => unsubscribed }, global: { kosong: { listModels: async () => [{ model: 'k2' }] } } } as unknown as SessionArgs[1],
      'session-test',
      { onTerminalCreated: () => () => {} } as unknown as SessionArgs[3],
      false,
      undefined,
      () => ({
        subscribe: (event: unknown, listener: (envelope: { event: unknown }) => void) => {
          if (event === AgentLoopEvent) busListeners.push(listener);
          return unsubscribed;
        },
      }) as unknown as ReturnType<SessionArgs[6]>,
    );
    await session.init();
    const agentEvent = (name: string, event: unknown) => {
      emitAgentEvent(agentListeners, name, event);
    };
    const say = (turnId: number, text: string) => {
      const event = { type: 'llm.delta.part', turnId, step: 1, block: 0, part: { type: 'text', text } };
      agentListeners.get('agent.loop.event')?.({ type: 'agent.loop.event', agentId: 'main', time: Date.now(), event });
    };
    const agentText = () =>
      updates
        .filter(({ update }) => update.sessionUpdate === 'agent_message_chunk')
        .map(({ update }) => (update as { content: { text: string } }).content.text)
        .join('');

    agentEvent('turn.started', { turnId: 10, origin: { kind: 'task' } });
    await expect(session.steer([{ type: 'text', text: 'steer background task' }])).resolves.toEqual({
      outcome: 'promptRequired',
      reason: 'noRunningTurn',
    });
    expect(steerPromptIds).toHaveLength(0);
    agentEvent('turn.ended', { turnId: 10, reason: 'completed' });

    const promptAnswer = session.prompt([{ type: 'text', text: 'Start prompt.' }]);
    await vi.waitFor(() => {
      expect(launchPrompt).toBeDefined();
    });
    launchPrompt!({ prompt_id: sentPromptId, submitted: true, accepted_as: 'turn' });
    agentEvent('turn.started', { turnId: 1, origin: { kind: 'user' }, promptId: sentPromptId });
    for (const listener of busListeners) {
      listener({ event: { type: 'turn.started', turnId: 1, promptIds: [sentPromptId!] } });
    }
    say(1, 'First ');

    const steer1 = session.steer([{ type: 'text', text: 'Steer 1' }]);
    const steer2 = session.steer([{ type: 'text', text: 'Steer 2' }]);
    await vi.waitFor(() => {
      expect(steerPromptIds).toHaveLength(2);
    });

    agentEvent('turn.started', { turnId: 2, origin: { kind: 'user' }, promptId: steerPromptIds[0] });
    say(2, 'Second ');
    agentEvent('turn.started', { turnId: 3, origin: { kind: 'user' }, promptId: steerPromptIds[1] });
    say(3, 'Third');
    expect(agentText()).toBe('First ');

    agentEvent('turn.ended', { turnId: 1, reason: 'completed', continuation: 'turn' });
    expect(agentText()).toBe('First Second ');

    steerResolvers[0]!({ steered: true, state: 'running', prompt_id: steerPromptIds[0]!, created_at: '' });
    steerResolvers[1]!({ steered: true, state: 'running', prompt_id: steerPromptIds[1]!, created_at: '' });
    await expect(steer1).resolves.toEqual({ outcome: 'injected' });
    await expect(steer2).resolves.toEqual({ outcome: 'injected' });

    agentEvent('turn.ended', { turnId: 2, reason: 'completed', continuation: 'turn' });
    expect(agentText()).toBe('First Second Third');

    agentEvent('turn.ended', { turnId: 3, reason: 'completed', continuation: 'none' });
    await expect(promptAnswer).resolves.toEqual({ stopReason: 'end_turn' });
  });

  test('lets go of a terminal once the turn fails without a result for its command', async () => {
    const { session, startTurn, agentEvent, createTerminal, releaseTerminal, updates } = await sessionWithHeldLaunch();
    startTurn(7, { kind: 'task' });
    agentEvent('tool.call.started', { turnId: 7, toolCallId: 'call', name: 'Bash', args: { command: 'make' } });
    createTerminal('terminal-1', 'make');
    const released = releaseTerminal('terminal-1');
    expect(released).toBeInstanceOf(Promise);

    agentEvent('turn.ended', { turnId: 7, reason: 'failed' });

    await expect(released).resolves.toBeUndefined();
    expect(updates.at(-1)?.update).toMatchObject({ sessionUpdate: 'tool_call_update', status: 'failed' });
    session.dispose();
  });

  test('releases a terminal at once when the editor never saw its command', async () => {
    const { session, createTerminal, releaseTerminal } = await sessionWithHeldLaunch();
    createTerminal('terminal-1', 'make');

    expect(releaseTerminal('terminal-1')).toBeUndefined();
    session.dispose();
  });

  test('ignores late steer RPC responses for finished turns, uses unique promptIds across sessions, and cancels pending steered turns', async () => {
    const createHarness = async () => {
      const agentListeners = new Map<string, (event: unknown) => void>();
      const busListeners: Array<(envelope: { event: unknown }) => void> = [];
      const unsubscribed = { dispose: () => {} };
      const launchResolvers: Array<(launched: unknown) => void> = [];
      const sentPromptIds: string[] = [];
      const steerResolvers: Array<(result: { steered: boolean; state: string; prompt_id: string; created_at: string }) => void> = [];
      const steerPromptIds: string[] = [];
      const cancels: unknown[] = [];
      const agent = {
        events: {
          on: (name: string, listener: (event: unknown) => void) => {
            agentListeners.set(name, listener);
            return unsubscribed;
          },
        },
        prompt: (input: { promptId?: string }) => {
          sentPromptIds.push(input.promptId!);
          return new Promise<unknown>((resolve) => {
            launchResolvers.push(resolve);
          });
        },
        steer: (input: { promptId: string }) =>
          new Promise<{ steered: boolean; state: string; prompt_id: string; created_at: string }>((resolve) => {
            steerPromptIds.push(input.promptId);
            steerResolvers.push(resolve);
          }),
        cancel: async (target?: unknown) => {
          cancels.push(target);
        },
        getModel: async () => 'k2',
        getThinking: async () => 'off',
      };
      const handle = {
        agent: () => agent,
        events: { on: () => unsubscribed },
        interactions: { list: async () => [] },
        skills: { list: async () => [] },
      };
      const session = new AcpSession(
        { sessionUpdate: async () => {} } as unknown as SessionArgs[0],
        { session: () => handle, events: { on: () => unsubscribed }, global: { kosong: { listModels: async () => [{ model: 'k2' }] } } } as unknown as SessionArgs[1],
        'session-test',
        { onTerminalCreated: () => () => {} } as unknown as SessionArgs[3],
        false,
        undefined,
        () => ({
          subscribe: (event: unknown, listener: (envelope: { event: unknown }) => void) => {
            if (event === AgentLoopEvent) busListeners.push(listener);
            return unsubscribed;
          },
        }) as unknown as ReturnType<SessionArgs[6]>,
      );
      await session.init();
      const agentEvent = (name: string, event: unknown) => emitAgentEvent(agentListeners, name, event);
      return {
        session,
        launchResolvers,
        steerResolvers,
        steerPromptIds,
        cancels,
        agentEvent,
        startPromptTurn: (index: number, turnId: number) => {
          const promptId = sentPromptIds[index]!;
          agentEvent('turn.started', { turnId, origin: { kind: 'user' }, promptId });
          for (const listener of busListeners) listener({ event: { type: 'turn.started', turnId, promptIds: [promptId] } });
        },
      };
    };

    const h1 = await createHarness();
    const prompt1 = h1.session.prompt([{ type: 'text', text: 'First prompt' }]);
    await vi.waitFor(() => expect(h1.launchResolvers).toHaveLength(1));
    h1.launchResolvers[0]!({ submitted: true });
    h1.startPromptTurn(0, 1);

    const steer1 = h1.session.steer([{ type: 'text', text: 'Steer 1' }]);
    await vi.waitFor(() => expect(h1.steerPromptIds).toHaveLength(1));
    h1.agentEvent('turn.started', { turnId: 2, origin: { kind: 'user' }, promptId: h1.steerPromptIds[0] });
    h1.agentEvent('turn.ended', { turnId: 1, reason: 'completed', continuation: 'turn' });
    h1.agentEvent('turn.ended', { turnId: 2, reason: 'completed', continuation: 'none' });
    await expect(prompt1).resolves.toEqual({ stopReason: 'end_turn' });

    const prompt2 = h1.session.prompt([{ type: 'text', text: 'Second prompt' }]);
    await vi.waitFor(() => expect(h1.launchResolvers).toHaveLength(2));
    h1.launchResolvers[1]!({ submitted: true });
    h1.startPromptTurn(1, 3);

    h1.steerResolvers[0]!({ steered: true, state: 'running', prompt_id: h1.steerPromptIds[0]!, created_at: '' });
    await expect(steer1).resolves.toEqual({ outcome: 'injected' });

    h1.agentEvent('turn.ended', { turnId: 3, reason: 'completed', continuation: 'turn' });
    await expect(prompt2).resolves.toEqual({ stopReason: 'end_turn' });

    const prompt3 = h1.session.prompt([{ type: 'text', text: 'Third prompt' }]);
    await vi.waitFor(() => expect(h1.launchResolvers).toHaveLength(3));
    h1.launchResolvers[2]!({ submitted: true });
    h1.startPromptTurn(2, 4);
    const steer3 = h1.session.steer([{ type: 'text', text: 'Steer before cancel' }]);
    await vi.waitFor(() => expect(h1.steerPromptIds).toHaveLength(2));
    h1.agentEvent('turn.started', { turnId: 5, origin: { kind: 'user' }, promptId: h1.steerPromptIds[1] });

    h1.session.cancel();
    expect(h1.cancels).toEqual(expect.arrayContaining([{ turnId: 4 }, { turnId: 5 }]));
    h1.agentEvent('turn.ended', { turnId: 4, reason: 'cancelled', continuation: 'none' });
    await expect(prompt3).resolves.toEqual({ stopReason: 'cancelled' });
    h1.steerResolvers[1]!({ steered: false, state: 'queued', prompt_id: h1.steerPromptIds[1]!, created_at: '' });
    await expect(steer3).resolves.toEqual({ outcome: 'promptRequired', reason: 'noRunningTurn' });

    const h2 = await createHarness();
    const p = h2.session.prompt([{ type: 'text', text: 'Resumed prompt' }]);
    await vi.waitFor(() => expect(h2.launchResolvers).toHaveLength(1));
    h2.launchResolvers[0]!({ submitted: true });
    h2.startPromptTurn(0, 10);
    const s = h2.session.steer([{ type: 'text', text: 'Resumed steer' }]);
    await vi.waitFor(() => expect(h2.steerPromptIds).toHaveLength(1));
    expect(h2.steerPromptIds[0]).not.toBe(h1.steerPromptIds[0]);
    expect(h2.steerPromptIds[0]).toMatch(/^acp-steer-/);
    h2.agentEvent('turn.started', { turnId: 11, origin: { kind: 'user' }, promptId: h2.steerPromptIds[0] });
    h2.steerResolvers[0]!({ steered: true, state: 'running', prompt_id: h2.steerPromptIds[0]!, created_at: '' });
    await expect(s).resolves.toEqual({ outcome: 'injected' });
    h2.agentEvent('turn.ended', { turnId: 10, reason: 'completed', continuation: 'turn' });
    h2.agentEvent('turn.ended', { turnId: 11, reason: 'completed', continuation: 'none' });
    await expect(p).resolves.toEqual({ stopReason: 'end_turn' });
  });

  test('adopts or cancels engine idle-fallback steers and cleans up steered turns on failure', async () => {
    type SteerResultStub = {
      steered: boolean;
      state: 'running' | 'queued';
      prompt_id: string;
      created_at: string;
    };
    const createHarness = async () => {
      const updates: SessionNotification[] = [];
      const agentListeners = new Map<string, (event: unknown) => void>();
      const busListeners: Array<(envelope: { event: unknown }) => void> = [];
      const unsubscribed = { dispose: () => {} };
      const launchResolvers: Array<(launched: unknown) => void> = [];
      let sentPromptId: string | undefined;
      const steerResolvers: Array<(result: SteerResultStub) => void> = [];
      const steerPromptIds: string[] = [];
      const cancels: unknown[] = [];
      const agent = {
        events: {
          on: (name: string, listener: (event: unknown) => void) => {
            agentListeners.set(name, listener);
            return unsubscribed;
          },
        },
        prompt: (input: { promptId?: string }) => {
          sentPromptId = input.promptId;
          return new Promise<unknown>((resolve) => {
            launchResolvers.push(resolve);
          });
        },
        steer: (input: { promptId: string }) =>
          new Promise<SteerResultStub>((resolve) => {
            steerPromptIds.push(input.promptId);
            steerResolvers.push(resolve);
          }),
        cancel: async (target?: unknown) => {
          cancels.push(target);
        },
        getModel: async () => 'k2',
        getThinking: async () => 'off',
      };
      const handle = {
        agent: () => agent,
        events: { on: () => unsubscribed },
        interactions: { list: async () => [] },
        skills: { list: async () => [] },
      };
      const session = new AcpSession(
        { sessionUpdate: async (notification: SessionNotification) => { updates.push(notification); } } as unknown as SessionArgs[0],
        { session: () => handle, events: { on: () => unsubscribed }, global: { kosong: { listModels: async () => [{ model: 'k2' }] } } } as unknown as SessionArgs[1],
        'session-test',
        { onTerminalCreated: () => () => {} } as unknown as SessionArgs[3],
        false,
        undefined,
        () => ({
          subscribe: (event: unknown, listener: (envelope: { event: unknown }) => void) => {
            if (event === AgentLoopEvent) busListeners.push(listener);
            return unsubscribed;
          },
        }) as unknown as ReturnType<SessionArgs[6]>,
      );
      await session.init();
      return {
        session,
        steerResolvers,
        steerPromptIds,
        cancels,
        startPrompt: async (turnId: number) => {
          const answer = session.prompt([{ type: 'text', text: `Prompt ${turnId}` }]);
          await vi.waitFor(() => expect(launchResolvers.length).toBeGreaterThan(0));
          launchResolvers.shift()!({ submitted: true });
          emitAgentEvent(agentListeners, 'turn.started', { turnId, origin: { kind: 'user' }, promptId: sentPromptId });
          return { answer };
        },
        say: (turnId: number, text: string) => {
          const event = { type: 'llm.delta.part', turnId, step: 1, block: 0, part: { type: 'text', text } };
          agentListeners.get('agent.loop.event')?.({ type: 'agent.loop.event', agentId: 'main', time: Date.now(), event });
        },
        agentEvent: (name: string, event: unknown) => emitAgentEvent(agentListeners, name, event),
        agentText: () =>
          updates
            .filter(({ update }) => update.sessionUpdate === 'agent_message_chunk')
            .map(({ update }) => (update as { content: { text: string } }).content.text)
            .join(''),
      };
    };

    const h1 = await createHarness();
    const { answer: p1Answer } = await h1.startPrompt(1);
    let p1Settled = false;
    const p1 = p1Answer.then((res) => {
      p1Settled = true;
      return res;
    });
    const s1 = h1.session.steer([{ type: 'text', text: 'Fallback adopt' }]);
    await vi.waitFor(() => expect(h1.steerPromptIds).toHaveLength(1));
    h1.agentEvent('turn.ended', { turnId: 1, reason: 'completed', continuation: 'none' });
    expect(p1Settled).toBe(false);
    h1.steerResolvers[0]!({ steered: false, state: 'running', prompt_id: h1.steerPromptIds[0]!, created_at: '' });
    await expect(s1).resolves.toEqual({ outcome: 'injected' });
    expect(h1.cancels).toHaveLength(0);
    h1.agentEvent('turn.started', { turnId: 2, origin: { kind: 'user' }, promptId: h1.steerPromptIds[0] });
    h1.say(2, 'Adopted reply');
    h1.agentEvent('turn.ended', { turnId: 2, reason: 'completed', continuation: 'none' });
    await expect(p1).resolves.toEqual({ stopReason: 'end_turn' });
    expect(h1.agentText()).toBe('Adopted reply');

    const h2 = await createHarness();
    const { answer: p2 } = await h2.startPrompt(10);
    const p2Rejected = expect(p2).rejects.toMatchObject({ message: 'boom', data: { code: 'internal' } });
    const s2 = h2.session.steer([{ type: 'text', text: 'Fallback too late' }]);
    await vi.waitFor(() => expect(h2.steerPromptIds).toHaveLength(1));
    h2.agentEvent('turn.ended', {
      turnId: 10,
      reason: 'failed',
      error: { code: 'internal', message: 'boom' },
      continuation: 'none',
    });
    await p2Rejected;
    h2.steerResolvers[0]!({ steered: false, state: 'running', prompt_id: h2.steerPromptIds[0]!, created_at: '' });
    await expect(s2).resolves.toEqual({ outcome: 'promptRequired', reason: 'noRunningTurn' });
    expect(h2.cancels).toContainEqual({ promptId: h2.steerPromptIds[0] });

    const h3 = await createHarness();
    const { answer: p3 } = await h3.startPrompt(20);
    const s3 = h3.session.steer([{ type: 'text', text: 'Fallback queued' }]);
    await vi.waitFor(() => expect(h3.steerPromptIds).toHaveLength(1));
    h3.agentEvent('turn.ended', { turnId: 20, reason: 'completed', continuation: 'none' });
    h3.steerResolvers[0]!({ steered: false, state: 'queued', prompt_id: h3.steerPromptIds[0]!, created_at: '' });
    await expect(s3).resolves.toEqual({ outcome: 'promptRequired', reason: 'noRunningTurn' });
    await expect(p3).resolves.toEqual({ stopReason: 'end_turn' });
    expect(h3.cancels).toContainEqual({ promptId: h3.steerPromptIds[0] });

    const h4 = await createHarness();
    const { answer: p4 } = await h4.startPrompt(30);
    const p4Rejected = expect(p4).rejects.toMatchObject({
      message: 'limit reached',
      data: { code: 'loop.max_steps_exceeded' },
    });
    const s4 = h4.session.steer([{ type: 'text', text: 'Steer before failure' }]);
    await vi.waitFor(() => expect(h4.steerPromptIds).toHaveLength(1));
    h4.agentEvent('turn.started', { turnId: 31, origin: { kind: 'user' }, promptId: h4.steerPromptIds[0] });
    h4.agentEvent('turn.ended', {
      turnId: 30,
      reason: 'failed',
      error: { code: 'loop.max_steps_exceeded', message: 'limit reached' },
      continuation: 'turn',
    });
    await p4Rejected;
    expect(h4.cancels).toContainEqual({ turnId: 31 });
    h4.steerResolvers[0]!({ steered: true, state: 'running', prompt_id: h4.steerPromptIds[0]!, created_at: '' });
    await expect(s4).resolves.toEqual({ outcome: 'injected' });
  });

  test('settles prompt as cancelled when prompt.canceled arrives after turn.started bound driver.turnId', async () => {
    const agentListeners = new Map<string, (event: unknown) => void>();
    const unsubscribed = { dispose: () => {} };
    const launchResolvers: Array<(launched: unknown) => void> = [];
    let sentPromptId: string | undefined;
    const agent = {
      events: {
        on: (name: string, listener: (event: unknown) => void) => {
          agentListeners.set(name, listener);
          return unsubscribed;
        },
      },
      prompt: (input: { promptId?: string }) => {
        sentPromptId = input.promptId;
        return new Promise<unknown>((resolve) => {
          launchResolvers.push(resolve);
        });
      },
      cancel: async () => {},
      getModel: async () => 'k2',
      getThinking: async () => 'off',
    };
    const handle = {
      agent: () => agent,
      events: { on: () => unsubscribed },
      interactions: { list: async () => [] },
      skills: { list: async () => [] },
    };
    const session = new AcpSession(
      { sessionUpdate: async () => {} } as unknown as SessionArgs[0],
      { session: () => handle, events: { on: () => unsubscribed }, global: { kosong: { listModels: async () => [{ model: 'k2' }] } } } as unknown as SessionArgs[1],
      'session-cancel-starting',
      { onTerminalCreated: () => () => {} } as unknown as SessionArgs[3],
      false,
      undefined,
      () => ({ subscribe: () => unsubscribed }) as unknown as ReturnType<SessionArgs[6]>,
    );
    await session.init();

    const answer = session.prompt([{ type: 'text', text: 'Cancel during starting' }]);
    await vi.waitFor(() => expect(launchResolvers).toHaveLength(1));
    launchResolvers[0]!({ submitted: true });
    expect(sentPromptId).toBeDefined();

    emitAgentEvent(agentListeners, 'turn.started', { turnId: 7, origin: { kind: 'user' }, promptId: sentPromptId });
    emitAgentEvent(agentListeners, 'prompt.canceled', { promptId: sentPromptId, canceled: true });
    await expect(answer).resolves.toEqual({ stopReason: 'cancelled' });
  });

  test('settles prompt as cancelled when turn.ended arrives before the starting gate passed', async () => {
    const agentListeners = new Map<string, (event: unknown) => void>();
    const unsubscribed = { dispose: () => {} };
    const launchResolvers: Array<(launched: unknown) => void> = [];
    let sentPromptId: string | undefined;
    const agent = {
      events: {
        on: (name: string, listener: (event: unknown) => void) => {
          agentListeners.set(name, listener);
          return unsubscribed;
        },
      },
      prompt: (input: { promptId?: string }) => {
        sentPromptId = input.promptId;
        return new Promise<unknown>((resolve) => launchResolvers.push(resolve));
      },
      cancel: async () => {},
      getModel: async () => 'k2',
      getThinking: async () => 'off',
    };
    const handle = {
      agent: () => agent,
      events: { on: () => unsubscribed },
      interactions: { list: async () => [] },
      skills: { list: async () => [] },
    };
    const session = new AcpSession(
      { sessionUpdate: async () => {} } as unknown as SessionArgs[0],
      { session: () => handle, events: { on: () => unsubscribed }, global: { kosong: { listModels: async () => [{ model: 'k2' }] } } } as unknown as SessionArgs[1],
      'session-cancel-gate',
      { onTerminalCreated: () => () => {} } as unknown as SessionArgs[3],
      false,
      undefined,
      () => ({ subscribe: () => unsubscribed }) as unknown as ReturnType<SessionArgs[6]>,
    );
    await session.init();

    const answer = session.prompt([{ type: 'text', text: 'Cancel before gate' }]);
    await vi.waitFor(() => expect(launchResolvers).toHaveLength(1));
    launchResolvers[0]!({ submitted: true });
    const promptId = sentPromptId!;
    const emit = (event: LoopEmitted): void => {
      agentListeners.get('agent.loop.event')?.({ type: 'agent.loop.event', agentId: 'main', time: Date.now(), event });
    };
    emit({ type: 'turn.starting', turnId: 8, trigger: 'normal', origin: { kind: 'user' }, promptIds: [promptId] });
    emit({ type: 'turn.started', turnId: 8, trigger: 'normal', origin: { kind: 'user' }, promptIds: [promptId] });
    emit({ type: 'turn.ended', turnId: 8, outcome: { type: 'aborted', reason: 'user' }, promptIds: [promptId] });
    await expect(answer).resolves.toEqual({ stopReason: 'cancelled' });
  });
});

describe('stream-only turn tracking', () => {
  type SessionArgs = ConstructorParameters<typeof AcpSession>;

  async function streamSession() {
    const agentListeners = new Map<string, (event: unknown) => void>();
    const unsubscribed = { dispose: () => {} };
    const launchResolvers: Array<(launched: unknown) => void> = [];
    const cancels: unknown[] = [];
    let sentPromptId: string | undefined;
    const agent = {
      events: {
        on: (name: string, listener: (event: unknown) => void) => {
          agentListeners.set(name, listener);
          return unsubscribed;
        },
      },
      prompt: (input: { promptId?: string }) => {
        sentPromptId = input.promptId;
        return new Promise<unknown>((resolve) => launchResolvers.push(resolve));
      },
      cancel: async (target?: unknown) => {
        cancels.push(target);
      },
      getModel: async () => 'k2',
      getThinking: async () => 'off',
    };
    const handle = {
      agent: () => agent,
      events: { on: () => unsubscribed },
      interactions: { list: async () => [] },
      skills: { list: async () => [] },
    };
    const session = new AcpSession(
      { sessionUpdate: async () => {} } as unknown as SessionArgs[0],
      { session: () => handle, events: { on: () => unsubscribed }, global: { kosong: { listModels: async () => [{ model: 'k2' }] } } } as unknown as SessionArgs[1],
      'session-stream-tracking',
      { onTerminalCreated: () => () => {} } as unknown as SessionArgs[3],
      false,
      undefined,
      () => ({ subscribe: () => unsubscribed }) as unknown as ReturnType<SessionArgs[6]>,
    );
    await session.init();
    const emit = (event: LoopEmitted): void => {
      agentListeners.get('agent.loop.event')?.({ type: 'agent.loop.event', agentId: 'main', time: Date.now(), event });
    };
    const startPrompt = async (turnId: number) => {
      const answer = session.prompt([{ type: 'text', text: 'Track this turn' }]);
      await vi.waitFor(() => expect(launchResolvers).toHaveLength(1));
      launchResolvers.shift()!({ submitted: true });
      const promptId = sentPromptId!;
      emit({ type: 'turn.starting', turnId, trigger: 'normal', origin: { kind: 'user' }, promptIds: [promptId] });
      return { answer, promptId };
    };
    return { session, cancels, emit, startPrompt };
  }

  test('binds a handed-off continuation at turn.starting so cancel aborts it and settles cancelled', async () => {
    const h = await streamSession();
    const { answer, promptId } = await h.startPrompt(8);
    h.emit({ type: 'turn.started', turnId: 8, trigger: 'normal', origin: { kind: 'user' }, promptIds: [promptId] });
    h.emit({ type: 'message.appended', turnId: 8, source: 'normal', promptId, message: { role: 'user', content: [{ type: 'text', text: 'Track this turn' }] } });
    h.emit({ type: 'turn.ended', turnId: 8, outcome: { type: 'done', cause: { by: 'loop', reason: 'notify' } }, promptIds: [promptId], continuation: 'turn' });

    h.emit({ type: 'turn.starting', turnId: 9, trigger: 'notify', origin: { kind: 'system_trigger' }, promptIds: ['notify-prompt'] });
    h.session.cancel();
    expect(h.cancels).toEqual([{ turnId: 9 }]);

    h.emit({ type: 'turn.started', turnId: 9, trigger: 'notify', origin: { kind: 'system_trigger' }, promptIds: ['notify-prompt'] });
    h.emit({ type: 'turn.ended', turnId: 9, outcome: { type: 'aborted', reason: 'user' }, promptIds: ['notify-prompt'] });
    await expect(answer).resolves.toEqual({ stopReason: 'cancelled' });
  });

  test('tracks an agent-started turn from turn.starting so cancel aborts it before the hook finishes', async () => {
    const h = await streamSession();
    h.emit({ type: 'turn.starting', turnId: 3, trigger: 'normal', origin: { kind: 'cron_job' }, promptIds: ['cron-prompt'] });
    h.session.cancel();
    expect(h.cancels).toEqual([{ turnId: 3 }]);
    h.emit({ type: 'turn.started', turnId: 3, trigger: 'normal', origin: { kind: 'cron_job' }, promptIds: ['cron-prompt'] });
    h.emit({ type: 'turn.ended', turnId: 3, outcome: { type: 'aborted', reason: 'user' }, promptIds: ['cron-prompt'] });

    const { answer, promptId } = await h.startPrompt(4);
    h.emit({ type: 'turn.started', turnId: 4, trigger: 'normal', origin: { kind: 'user' }, promptIds: [promptId] });
    h.emit({ type: 'turn.ended', turnId: 4, outcome: { type: 'aborted', reason: 'user' }, promptIds: [promptId] });
    await expect(answer).resolves.toEqual({ stopReason: 'cancelled' });
  });

  test('settles as cancelled rather than refusal when a turn.starting hook block races with cancel', async () => {
    const h = await streamSession();
    const { answer, promptId } = await h.startPrompt(8);
    h.emit({ type: 'turn.started', turnId: 8, trigger: 'normal', startBlocked: true, origin: { kind: 'user' }, promptIds: [promptId] });
    h.session.cancel();
    h.emit({
      type: 'turn.ended',
      turnId: 8,
      outcome: { type: 'blocked', at: 'turn.starting', cause: { by: 'prompt', reason: 'blocked', message: 'Policy.' } },
      promptIds: [promptId],
    });
    await expect(answer).resolves.toEqual({ stopReason: 'cancelled' });
  });

  test('settles as cancelled rather than refusal when a step.starting hook block races with cancel', async () => {
    const h = await streamSession();
    const { answer, promptId } = await h.startPrompt(8);
    h.emit({ type: 'turn.started', turnId: 8, trigger: 'normal', origin: { kind: 'user' }, promptIds: [promptId] });
    h.emit({ type: 'message.appended', turnId: 8, source: 'normal', promptId, message: { role: 'user', content: [{ type: 'text', text: 'Track this turn' }] } });
    h.emit({ type: 'step.starting', turnId: 8, step: 1, stepId: 'step-1' });
    h.emit({ type: 'step.started', turnId: 8, step: 1, stepId: 'step-1', startBlocked: true });
    h.session.cancel();
    h.emit({
      type: 'turn.ended',
      turnId: 8,
      outcome: { type: 'blocked', at: 'step.starting', cause: { by: 'step', reason: 'blocked', message: 'Policy.' } },
      promptIds: [promptId],
    });
    await expect(answer).resolves.toEqual({ stopReason: 'cancelled' });
  });

  test('treats turn.resumed as committed', async () => {
    const h = await streamSession();
    const { answer, promptId } = await h.startPrompt(8);
    h.emit({ type: 'turn.resumed', turnId: 8, step: 1, trigger: 'normal', origin: { kind: 'user' }, promptIds: [promptId] });
    h.emit({ type: 'turn.ended', turnId: 8, outcome: { type: 'done' }, promptIds: [promptId] });
    await expect(answer).resolves.toEqual({ stopReason: 'end_turn' });
  });

  test('binds an unbound driver from the promptIds of a real Core crash-recovered turn.resumed', async () => {
    const h = await streamSession();
    const { answer, promptId } = await h.startPrompt(8);

    const crashEntered = coreDeferred();
    const crashGate = coreDeferred();
    const first = createLoop({
      requester: fullRequester(async () => {
        crashEntered.resolve();
        await crashGate.promise;
        return coreDone('unused');
      }),
      executor: new ToolExecutor([]),
    });
    const firstEvents: CoreLoopEmitted[] = [];
    first.subscribe((event) => firstEvents.push(event));
    first.submit(createUserMessage('recover me', { promptId, origin: { kind: 'user' } }));
    await crashEntered.promise;
    const projection = loopProjection();
    const crashed = firstEvents.reduce((state, event, seq) => {
      const rec = toLoopRecord(event);
      return rec === undefined ? state : projection.reduce(state, { seq, time: 0, event: rec });
    }, projection.initial());
    crashGate.resolve();
    await first.close();

    const recovered = createLoop({
      requester: fullRequester(() => coreDone('resumed')),
      executor: new ToolExecutor([]),
      input: {
        messages: crashed.messages,
        nextTurnId: 9,
        unfinished: { turnId: 8, trigger: 'normal', step: 1, stepUnfinished: true, appended: true },
      },
    });
    let resumed: Extract<CoreLoopEmitted, { type: 'turn.resumed' }> | undefined;
    recovered.subscribe((event) => {
      if (event.type === 'turn.resumed') resumed = event;
    });
    recovered.resume();
    await recovered.waitForIdle();
    await recovered.close();

    expect(resumed).toBeDefined();
    (h.session as unknown as { driver: { turnId?: number } }).driver.turnId = undefined;
    h.emit(resumed!);
    expect((h.session as unknown as { driver: { turnId?: number } }).driver.turnId).toBe(8);

    h.emit({ type: 'turn.ended', turnId: 8, outcome: { type: 'done' }, promptIds: resumed!.promptIds });
    await expect(answer).resolves.toEqual({ stopReason: 'end_turn' });
  });
});
