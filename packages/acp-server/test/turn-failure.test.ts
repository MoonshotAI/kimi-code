import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { ClientCapabilities, SessionNotification } from '@agentclientprotocol/sdk';
import {
  CoreLoopEvent,
  getLiveSessionById,
  IAgentGoalService,
  IAgentLifecycleService,
  IAgentLoopService,
  IEventBus,
  MAIN_AGENT_ID,
  MAX_IMAGE_EDGE_PX,
} from '@moonshot-ai/agent-core-v2';
import { deferred, mergeKimiConfig, writeKimiConfig, type KimiConfig } from '@moonshot-ai/testkit/fixtures';
import { agent, call, createGoal, exitPlanMode, fakeModelConfig, finishWith, held, httpError, read, say, updateGoal, write, writePlan } from '@moonshot-ai/testkit/model';
import {
  homeFixtures,
  modelFixtures,
  useNetworkGuard,
  type HomeFixtures,
  type ModelFixtures,
} from '@moonshot-ai/testkit/vitest';
import { describe, expect, test as base, vi } from 'vitest';

import { retryingToSessionUpdate } from '../src/events-map';
import { AcpSession } from '../src/session';
import { createTestClient, type TestClient } from './_helpers/acpClient';

useNetworkGuard();
type Fixtures = HomeFixtures & ModelFixtures;
const test = base.extend<Fixtures>({ ...homeFixtures(), ...modelFixtures() });

async function inAcpSession(
  fixtures: Fixtures,
  config: KimiConfig,
  run: (client: TestClient, sessionId: string) => Promise<void>,
  clientCapabilities: ClientCapabilities = {},
): Promise<void> {
  await fixtures.model.listen();
  await writeKimiConfig(fixtures.testHome.dataDir, mergeKimiConfig(fakeModelConfig(fixtures.model), config));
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

test('cancels a running goal continuation on session/cancel, stops further automatic continuations, and answers the next prompt', { timeout: 30_000 }, async ({ model, testHome }) => {
  model.script(
    createGoal('Inspect the repository.'),
    say('Goal started.'),
    say('Inspected the first directory.'),
    held('second-continuation', say('Inspected the second directory.')),
    say('2 + 2 is 4.'),
    say('Ready for the next request.'),
  );

  await inAcpSession({ model, testHome }, {}, async (client, sessionId) => {
    client.onRequest('session/request_permission', () => ({
      outcome: { outcome: 'selected', optionId: 'approve_once' },
    }));

    const ended = { result: { stopReason: 'end_turn' } };
    expect(await promptAnswer(client, sessionId, 'Set a goal to inspect the repository.')).toEqual(ended);

    const secondContinuation = model.hold('second-continuation');
    await secondContinuation.reached();
    await expect.poll(() => agentText(client, sessionId)).toBe('Goal started.Inspected the first directory.');

    client.notify('session/cancel', { sessionId });
    const followUp = promptAnswer(client, sessionId, 'Stop and answer: what is 2 + 2?');

    try {
      await expect.poll(() => model.requests('main')[3]?.state, { timeout: 5_000 }).toBe('aborted');
    } finally {
      secondContinuation.release();
    }

    expect(await followUp).toEqual(ended);
    expect(agentText(client, sessionId)).toBe('Goal started.Inspected the first directory.2 + 2 is 4.');

    const live = getLiveSessionById(client.server.core.accessor, sessionId)!;
    const goalService = live.accessor.get(IAgentLifecycleService).handleOf(MAIN_AGENT_ID)!.accessor.get(IAgentGoalService);
    expect(goalService.getGoal().goal).toMatchObject({
      status: 'paused',
      terminalReason: 'Paused after interruption',
    });

    const answered = model.requests('main')[4];
    expect(answered?.userTextsSinceReply.at(-1)).toBe('Stop and answer: what is 2 + 2?');
    expect(answered?.remindersSinceReply.join('\n')).toContain('There is a goal, currently paused (Paused after interruption).');

    expect(await promptAnswer(client, sessionId, 'Are you waiting for instructions?')).toEqual(ended);
    expect(agentText(client, sessionId)).toBe(
      'Goal started.Inspected the first directory.2 + 2 is 4.Ready for the next request.',
    );
    expect(model.requests('main').map((request) => request.state)).toEqual([
      'finished',
      'finished',
      'finished',
      'aborted',
      'finished',
      'finished',
    ]);
  });

  const dataFiles = await readdir(testHome.dataDir, { recursive: true });
  const wirePath = dataFiles.find((file) => file.endsWith('wire.jsonl'));
  expect(wirePath).toBeDefined();
  const wireRecords = (await readFile(join(testHome.dataDir, wirePath!), 'utf8'))
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as { type?: string; reason?: string });
  expect(wireRecords).toContainEqual(expect.objectContaining({
    type: 'turn.cancel',
    reason: 'user_cancelled',
  }));
});

test('delivers a follow-up prompt sent directly during a running goal continuation by pausing automatic continuations until resumed', { timeout: 30_000 }, async ({ model, testHome }) => {
  model.script(
    createGoal('Audit every module.'),
    say('Starting audit.'),
    held('continuing', say('Auditing module B.')),
    say('4.'),
    updateGoal('active'),
    say('Resuming audit.'),
    updateGoal('complete'),
    say('Audit complete.'),
  );

  await inAcpSession({ model, testHome }, { defaultPermissionMode: 'auto' }, async (client, sessionId) => {
    const ended = { result: { stopReason: 'end_turn' } };
    expect(await promptAnswer(client, sessionId, 'Audit every module.')).toEqual(ended);

    const continuing = model.hold('continuing');
    await continuing.reached();

    const interruptPrompt = promptAnswer(client, sessionId, 'Hold on: what is 2 + 2?');
    try {
      await expect.poll(() => model.requests('main')[2]?.state, { timeout: 5_000 }).toBe('aborted');
    } finally {
      continuing.release();
    }

    expect(await interruptPrompt).toEqual(ended);
    expect(agentText(client, sessionId)).toBe('Starting audit.4.');

    const live = getLiveSessionById(client.server.core.accessor, sessionId)!;
    const goalService = live.accessor.get(IAgentLifecycleService).handleOf(MAIN_AGENT_ID)!.accessor.get(IAgentGoalService);
    expect(goalService.getGoal().goal).toMatchObject({
      status: 'paused',
      terminalReason: 'Paused after interruption',
    });

    expect(await promptAnswer(client, sessionId, 'Resume the goal and finish the audit.')).toEqual(ended);
    await expect.poll(() => agentText(client, sessionId), { timeout: 5_000 }).toBe(
      'Starting audit.4.Resuming audit.Audit complete.',
    );
    expect(goalService.getGoal().goal).toBeNull();
  });
});

test('accepts session/prompt and session/cancel in the gap while the next goal continuation is queued before its turn starts', { timeout: 30_000 }, async ({ model, testHome }) => {
  model.script(
    createGoal('Validate the workspace.'),
    held('first-starter', say('Started validation.')),
    say('Answered in the gap.'),
    createGoal('Check the configuration.'),
    held('second-starter', say('Started configuration check.')),
    say('Idle after gap cancel.'),
  );

  await inAcpSession({ model, testHome }, { defaultPermissionMode: 'auto' }, async (client, firstSessionId) => {
    const ended = { result: { stopReason: 'end_turn' } };
    const { sessionId: secondSessionId } = await client.send('session/new', {
      cwd: testHome.workspace,
      mcpServers: [],
    }) as { sessionId: string };

    const parkAtContinuationGap = async (sessionId: string, holdName: string, promptText: string) => {
      const prompt = promptAnswer(client, sessionId, promptText);
      const starterHold = model.hold(holdName);
      await starterHold.reached();
      const live = getLiveSessionById(client.server.core.accessor, sessionId)!;
      const main = live.accessor.get(IAgentLifecycleService).handleOf(MAIN_AGENT_ID)!;
      const loop = main.accessor.get(IAgentLoopService);
      const goalService = main.accessor.get(IAgentGoalService);
      const gate = loop.acquireGate();
      expect(gate).toBeDefined();
      starterHold.release();
      expect(await prompt).toEqual(ended);
      await vi.waitFor(() => {
        expect(goalService.getGoal().goal?.status).toBe('active');
        expect(loop.snapshot().queue).toHaveLength(1);
      });
      return { gate: gate!, loop, goalService };
    };

    const firstGap = await parkAtContinuationGap(firstSessionId, 'first-starter', 'Start workspace validation.');
    try {
      const gapPrompt = promptAnswer(client, firstSessionId, 'Answer in the gap.');
      await vi.waitFor(() => {
        expect(firstGap.goalService.getGoal().goal?.status).toBe('paused');
      });
      firstGap.gate.dispose();
      expect(await gapPrompt).toEqual(ended);
    } finally {
      firstGap.gate.dispose();
    }
    expect(agentText(client, firstSessionId)).toBe('Started validation.Answered in the gap.');

    const secondGap = await parkAtContinuationGap(secondSessionId, 'second-starter', 'Start configuration check.');
    try {
      client.notify('session/cancel', { sessionId: secondSessionId });
      await vi.waitFor(() => {
        expect(secondGap.goalService.getGoal().goal?.status).toBe('paused');
        expect(secondGap.loop.snapshot().queue).toHaveLength(0);
      });
    } finally {
      secondGap.gate.dispose();
    }
    expect(await promptAnswer(client, secondSessionId, 'Are you idle now?')).toEqual(ended);
    expect(agentText(client, secondSessionId)).toBe('Started configuration check.Idle after gap cancel.');
    expect(model.requests('main')).toHaveLength(6);
  });
});

test('activates a slash skill during a running goal continuation while rejecting a concurrent second prompt', { timeout: 30_000 }, async ({ model, testHome }) => {
  model.script(
    createGoal('Review the build scripts.'),
    say('Started script review.'),
    held('skill-interrupted', say('Checking another script.')),
    held('skill-reply', say('Drafted the revised objective.')),
  );

  await inAcpSession({ model, testHome }, { defaultPermissionMode: 'auto' }, async (client, sessionId) => {
    const ended = { result: { stopReason: 'end_turn' } };
    await client.waitForSessionUpdate('available_commands_update', 10_000);
    expect(await promptAnswer(client, sessionId, 'Review the build scripts.')).toEqual(ended);

    const interrupted = model.hold('skill-interrupted');
    await interrupted.reached();

    const skillPrompt = promptAnswer(client, sessionId, '/write-goal refine the scope');
    const overlapping = promptAnswer(client, sessionId, 'Overlapping prompt.');
    expect(await overlapping).toMatchObject({
      error: { code: -32600, data: { code: 'turn.agent_busy' } },
    });

    try {
      await expect.poll(() => model.requests('main')[2]?.state, { timeout: 5_000 }).toBe('aborted');
    } finally {
      interrupted.release();
    }

    const skillReply = model.hold('skill-reply');
    await skillReply.reached();
    skillReply.release();
    expect(await skillPrompt).toEqual(ended);
    expect(agentText(client, sessionId)).toBe('Started script review.Drafted the revised objective.');
    expect(model.requests('main')[3]?.rawBody).toContain('write-goal');
    expect(model.requests('main')[3]?.rawBody).not.toContain('Overlapping prompt.');
  });
});

test('drops late output and accepts a new prompt when a notification is aborted before its first step', async ({ model, testHome }) => {
  model.script(say('Fresh answer.'));
  await inAcpSession({ model, testHome }, {}, async (client, sessionId) => {
    const live = getLiveSessionById(client.server.core.accessor, sessionId)!;
    const bus = live.accessor.get(IAgentLifecycleService).handleOf(MAIN_AGENT_ID)!.accessor.get(IEventBus);
    const emit = (event: CoreLoopEvent['event']) => bus.publish(new CoreLoopEvent({ agentId: MAIN_AGENT_ID, event }));
    const turnId = 42;
    emit({ type: 'turn.started', turnId, trigger: 'notify', promptIds: ['wake'], message: { role: 'user', content: [] } });
    emit({ type: 'turn.ended', turnId, promptIds: ['wake'], outcome: { type: 'aborted' } });
    emit({ type: 'llm.delta.part', turnId, step: 1, part: { type: 'text', text: 'Stale reply.' } });

    expect(await promptAnswer(client, sessionId, 'Ready?')).toEqual({ result: { stopReason: 'end_turn' } });
    expect(agentText(client, sessionId)).toBe('Fresh answer.');
  });
});

test('streams a background task notification between editor prompts', { timeout: 30_000 }, async ({ model, testHome }) => {
  const started = 'Started the count in the background.';
  const finished = 'The background count is done: 42 files.';
  const next = 'Here is the next answer.';
  const overlapping = 'Send a prompt while the report is running.';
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
    expect(await promptAnswer(client, sessionId, overlapping)).toMatchObject({
      error: { code: -32600, data: { code: 'turn.agent_busy' } },
    });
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
    expect(model.requests('main').map((request) => request.texts('user').join('\n')).join('\n')).not.toContain(overlapping);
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
  function cancellableSession(): {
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
      terminalsAwaitingCall: [],
      conn: { sessionUpdate: async () => {} },
      imageLimits: { maxEdgePx: () => MAX_IMAGE_EDGE_PX },
      klient: { global: { kosong: { listModels: async () => [] } } },
      agent: {
        prompt: (input: { promptId?: string }) => {
          sentPromptId = input.promptId;
          return Promise.resolve({ prompt_id: input.promptId, submitted: true, accepted_as: 'turn' });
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

  test('does not cancel a task notification while the editor prompt has no assigned turn', async () => {
    const editor = cancellableSession();
    const answer = editor.session.prompt([{ type: 'text', text: 'Hello.' }]);
    await vi.waitFor(() => {
      expect(editor.promptSent()).toBe(true);
    });
    editor.startTaskNotification(7);
    editor.session.cancel();
    expect(editor.cancels).toEqual([]);

    editor.endTurnWithFailure(7);
    editor.startTurn(8);
    await vi.waitFor(() => {
      expect(editor.turnId()).toBe(8);
    });
    expect(editor.cancels).toEqual([{ turnId: 8 }]);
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
  }> {
    const updates: SessionNotification[] = [];
    const agentListeners = new Map<string, (event: unknown) => void>();
    const busListeners: Array<(envelope: { event: unknown }) => void> = [];
    const unsubscribed = { dispose: () => {} };
    let launch: ((launched: unknown) => void) | undefined;
    let rejectLaunch: ((error: unknown) => void) | undefined;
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
      { session: () => handle, global: { kosong: { listModels: async () => [] } } } as unknown as SessionArgs[1],
      'session-test',
      { onTerminalCreated: () => () => {} } as unknown as SessionArgs[3],
      false,
      undefined,
      () => ({
        subscribe: (_event: unknown, listener: (envelope: { event: unknown }) => void) => {
          busListeners.push(listener);
          return unsubscribed;
        },
      }) as unknown as ReturnType<SessionArgs[6]>,
    );
    await session.init();
    const agentEvent = (name: string, event: unknown) => {
      agentListeners.get(name)?.(event);
    };
    const emitBus = (event: unknown) => {
      for (const listener of busListeners) listener({ event });
    };
    return {
      session,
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
        emitBus({ type: 'turn.started', turnId, promptIds: [sentPromptId] });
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
      { session: () => handle, global: { kosong: { listModels: async () => [] } } } as unknown as SessionArgs[1],
      'session-test',
      { onTerminalCreated: () => () => {} } as unknown as SessionArgs[3],
      false,
      undefined,
      () => ({
        subscribe: (_event: unknown, listener: (envelope: { event: unknown }) => void) => {
          busListeners.push(listener);
          return unsubscribed;
        },
      }) as unknown as ReturnType<SessionArgs[6]>,
    );
    await session.init();
    const agentEvent = (name: string, event: unknown) => {
      agentListeners.get(name)?.(event);
    };
    const say = (turnId: number, text: string) => {
      for (const listener of busListeners) {
        listener({ event: { type: 'llm.delta.part', turnId, step: 1, block: 0, part: { type: 'text', text } } });
      }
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
        { session: () => handle, global: { kosong: { listModels: async () => [] } } } as unknown as SessionArgs[1],
        'session-test',
        { onTerminalCreated: () => () => {} } as unknown as SessionArgs[3],
        false,
        undefined,
        () => ({
          subscribe: (_event: unknown, listener: (envelope: { event: unknown }) => void) => {
            busListeners.push(listener);
            return unsubscribed;
          },
        }) as unknown as ReturnType<SessionArgs[6]>,
      );
      await session.init();
      const agentEvent = (name: string, event: unknown) => agentListeners.get(name)?.(event);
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
        { session: () => handle, global: { kosong: { listModels: async () => [] } } } as unknown as SessionArgs[1],
        'session-test',
        { onTerminalCreated: () => () => {} } as unknown as SessionArgs[3],
        false,
        undefined,
        () => ({
          subscribe: (_event: unknown, listener: (envelope: { event: unknown }) => void) => {
            busListeners.push(listener);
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
          agentListeners.get('turn.started')?.({ turnId, origin: { kind: 'user' }, promptId: sentPromptId });
          for (const listener of busListeners) listener({ event: { type: 'turn.started', turnId, promptIds: [sentPromptId!] } });
          return { answer };
        },
        say: (turnId: number, text: string) => {
          for (const listener of busListeners) {
            listener({ event: { type: 'llm.delta.part', turnId, step: 1, block: 0, part: { type: 'text', text } } });
          }
        },
        agentEvent: (name: string, event: unknown) => agentListeners.get(name)?.(event),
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
});
