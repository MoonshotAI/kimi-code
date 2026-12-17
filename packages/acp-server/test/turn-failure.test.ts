import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { ClientCapabilities, SessionNotification } from '@agentclientprotocol/sdk';
import {
  getLiveSessionById,
  IAgentLifecycleService,
  IAgentLoopService,
  MAIN_AGENT_ID,
  MAX_IMAGE_EDGE_PX,
  type PromptWaitMode,
  type PromptWaitOptions,
} from '@moonshot-ai/agent-core-v2';
import { deferred, gate, mergeKimiConfig, writeKimiConfig, type KimiConfig } from '@moonshot-ai/testkit/fixtures';
import { agent, fakeModelConfig, finishWith, held, httpError, read, say } from '@moonshot-ai/testkit/model';
import {
  homeFixtures,
  modelFixtures,
  useNetworkGuard,
  type HomeFixtures,
  type ModelFixtures,
} from '@moonshot-ai/testkit/vitest';
import { describe, expect, test as base, vi } from 'vitest';

import { retryingToSessionUpdate } from '../src/events-map';
import { AcpSession, type AcpSessionOptions } from '../src/session';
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
    const originalWaitPrompt = loop.waitPrompt.bind(loop) as (
      id: string,
      mode: PromptWaitMode,
      options?: PromptWaitOptions,
    ) => Promise<unknown>;
    const launchReached = deferred();
    const releaseLaunch = gate();
    let held = false;
    const spy = vi.spyOn(loop, 'waitPrompt').mockImplementation(((
      id: string,
      mode: PromptWaitMode,
      options?: PromptWaitOptions,
    ) => {
      if (held || mode !== 'launched') return originalWaitPrompt(id, mode, options);
      held = true;
      return (async () => {
        const turn = await originalWaitPrompt(id, mode, options);
        launchReached.resolve();
        await releaseLaunch.wait();
        return turn;
      })();
    }) as typeof loop.waitPrompt);

    try {
      const pending = promptAnswer(client, sessionId, 'Describe the parser.');
      await launchReached.promise;
      for (const text of ['Run the first goal step.', 'Run the second goal step.']) {
        loop.notify({
          message: {
            role: 'user',
            content: [{ type: 'text', text }],
            origin: { kind: 'system_trigger', name: 'goal_continuation' },
          },
        });
      }
      await vi.waitFor(() => {
        expect(model.requests('main').map((request) => request.state)).toEqual(['finished', 'finished', 'finished']);
        expect(loop.snapshot()).toMatchObject({ state: 'idle', hasPendingRequests: false });
      });
      releaseLaunch.open();
      expect(await pending).toEqual({ result: { stopReason: 'end_turn' } });
      await expect.poll(() => updatesOf(client, sessionId, 'usage_update')).toHaveLength(3);
      expect(agentText(client, sessionId)).toBe(answer + firstContinuation + secondContinuation);
    } finally {
      releaseLaunch.open();
      spy.mockRestore();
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
  interface Launched {
    readonly turn_id: number;
  }

  function cancellableSession(): {
    readonly session: AcpSession;
    readonly cancels: unknown[];
    promptSent(): boolean;
    startTaskNotification(turnId: number): void;
    launch(launched: Launched): void;
    turnId(): number | undefined;
    endTurnWithFailure(turnId: number): void;
  } {
    const cancels: unknown[] = [];
    let launch: ((launched: Launched) => void) | undefined;
    const session = Object.create(AcpSession.prototype) as AcpSession;
    const internals = session as unknown as {
      driver?: { turnId?: number };
      agentStartedTurnIds: Set<number>;
      onTurnEnded(event: unknown): void;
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
        prompt: () =>
          new Promise<Launched>((resolve) => {
            launch = resolve;
          }),
        cancel: async (target?: unknown) => {
          cancels.push(target);
        },
      },
    });
    return {
      session,
      cancels,
      promptSent: () => launch !== undefined,
      startTaskNotification: (turnId) => {
        internals.agentStartedTurnIds.add(turnId);
      },
      launch: (launched) => {
        if (launch === undefined) throw new Error('the session has not launched a turn yet');
        launch(launched);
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
    editor.launch({ turn_id: 7 });
    await vi.waitFor(() => {
      expect(editor.turnId()).toBe(7);
    });
    expect(editor.cancels).toEqual([undefined, { turnId: 7 }]);
    editor.endTurnWithFailure(7);

    await expect(answer).resolves.toEqual({ stopReason: 'cancelled' });
  });

  test('ends with cancelled when the cancel arrived while the turn was running', async () => {
    const editor = cancellableSession();
    const answer = editor.session.prompt([{ type: 'text', text: 'Hello.' }]);
    await vi.waitFor(() => {
      expect(editor.promptSent()).toBe(true);
    });
    editor.launch({ turn_id: 7 });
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
    editor.launch({ turn_id: 8 });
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
    say(turnId: number, text: string): void;
    endTurn(turnId: number): void;
    agentText(): string;
  }> {
    const updates: SessionNotification[] = [];
    const agentListeners = new Map<string, (event: unknown) => void>();
    const busListeners: Array<(envelope: { event: unknown }) => void> = [];
    const unsubscribed = { dispose: () => {} };
    let launch: ((launched: { turn_id: number }) => void) | undefined;
    let rejectLaunch: ((error: unknown) => void) | undefined;
    const agent = {
      events: {
        on: (name: string, listener: (event: unknown) => void) => {
          agentListeners.set(name, listener);
          return unsubscribed;
        },
      },
      prompt: () =>
        new Promise<{ turn_id: number }>((resolve, reject) => {
          launch = resolve;
          rejectLaunch = reject;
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
      {
        elicitationForm: false,
        resolveMainAgentBus: () => ({
          subscribe: (_event: unknown, listener: (envelope: { event: unknown }) => void) => {
            busListeners.push(listener);
            return unsubscribed;
          },
        }) as unknown as ReturnType<AcpSessionOptions['resolveMainAgentBus']>,
      },
    );
    await session.init();
    const agentEvent = (name: string, event: unknown) => {
      agentListeners.get(name)?.(event);
    };
    return {
      session,
      promptSent: () => launch !== undefined,
      launch: (turnId) => {
        if (launch === undefined) throw new Error('the session has not launched a turn yet');
        launch({ turn_id: turnId });
      },
      rejectLaunch: (error) => {
        if (rejectLaunch === undefined) throw new Error('the session has not launched a turn yet');
        rejectLaunch(error);
      },
      startTurn: (turnId, origin) => {
        agentEvent('turn.started', { turnId, origin });
      },
      say: (turnId, text) => {
        for (const listener of busListeners) {
          listener({ event: { type: 'llm.delta.part', turnId, step: 1, block: 0, part: { type: 'text', text } } });
        }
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

    editor.startTurn(1, { kind: 'user' });
    editor.say(1, 'The parser reads tokens.');
    editor.endTurn(1);
    editor.startTurn(2, { kind: 'system_trigger', name: 'stop_hook' });
    editor.say(2, 'I touched no files.');
    expect(editor.agentText()).toBe('');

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

  test('does not patch a previously cancelled compaction to failed when a later turn hits an auth error', async () => {
    const updates: SessionNotification[] = [];
    const agentListeners = new Map<string, (event: unknown) => void>();
    const unsubscribed = { dispose: () => {} };
    const agent = {
      events: {
        on: (name: string, listener: (event: unknown) => void) => {
          agentListeners.set(name, listener);
          return unsubscribed;
        },
      },
      prompt: async () => ({ turn_id: 1 }),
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
      {
        compactionUpdates: true,
        resolveMainAgentBus: () => ({
          subscribe: () => unsubscribed,
        }) as unknown as ReturnType<AcpSessionOptions['resolveMainAgentBus']>,
      },
    );
    await session.init();

    const emit = (name: string, event: unknown) => agentListeners.get(name)?.(event);
    const compactionUpdates = () =>
      updates
        .map((n) => n.update)
        .filter((u) => u.sessionUpdate === 'compaction_update');

    emit('compaction.started', { trigger: 'manual' });
    emit('compaction.cancelled', {});
    expect(compactionUpdates()).toHaveLength(2);
    expect(compactionUpdates()[1]).toMatchObject({ status: 'cancelled' });

    emit('turn.started', { turnId: 2, origin: { kind: 'user' } });
    emit('error', { code: 'provider.auth_error', message: 'token expired' });
    expect(compactionUpdates()).toHaveLength(2);

    emit('compaction.started', { trigger: 'manual' });
    emit('compaction.cancelled', {});
    emit('error', { code: 'provider.auth_error', message: 'compaction auth expired' });
    expect(compactionUpdates()).toHaveLength(5);
    expect(compactionUpdates().at(-1)).toMatchObject({
      status: 'failed',
      error: 'compaction auth expired',
    });
  });

  test('returns promptRequired on steer when only an agent-started turn is active and buffers early steered continuation events in FIFO order', async () => {
    const updates: SessionNotification[] = [];
    const agentListeners = new Map<string, (event: unknown) => void>();
    const busListeners: Array<(envelope: { event: unknown }) => void> = [];
    const unsubscribed = { dispose: () => {} };
    let launchPrompt: ((launched: { turn_id: number }) => void) | undefined;
    const steerResolvers: Array<(result: { turn_id: number; steered: boolean; state: string; prompt_id: string; created_at: string }) => void> = [];
    const steerPromptIds: string[] = [];
    const agent = {
      events: {
        on: (name: string, listener: (event: unknown) => void) => {
          agentListeners.set(name, listener);
          return unsubscribed;
        },
      },
      prompt: () =>
        new Promise<{ turn_id: number }>((resolve) => {
          launchPrompt = resolve;
        }),
      steer: (input: { promptId: string }) =>
        new Promise<{ turn_id: number; steered: boolean; state: string; prompt_id: string; created_at: string }>((resolve) => {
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
      {
        elicitationForm: false,
        resolveMainAgentBus: () => ({
          subscribe: (_event: unknown, listener: (envelope: { event: unknown }) => void) => {
            busListeners.push(listener);
            return unsubscribed;
          },
        }) as unknown as ReturnType<AcpSessionOptions['resolveMainAgentBus']>,
      },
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
    launchPrompt!({ turn_id: 1 });
    agentEvent('turn.started', { turnId: 1, origin: { kind: 'user' } });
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

    steerResolvers[0]!({ turn_id: 2, steered: true, state: 'running', prompt_id: steerPromptIds[0]!, created_at: '' });
    steerResolvers[1]!({ turn_id: 3, steered: true, state: 'running', prompt_id: steerPromptIds[1]!, created_at: '' });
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
      const unsubscribed = { dispose: () => {} };
      const launchResolvers: Array<(launched: { turn_id: number }) => void> = [];
      const steerResolvers: Array<(result: { turn_id: number; steered: boolean; state: string; prompt_id: string; created_at: string }) => void> = [];
      const steerPromptIds: string[] = [];
      const cancels: unknown[] = [];
      const agent = {
        events: {
          on: (name: string, listener: (event: unknown) => void) => {
            agentListeners.set(name, listener);
            return unsubscribed;
          },
        },
        prompt: () =>
          new Promise<{ turn_id: number }>((resolve) => {
            launchResolvers.push(resolve);
          }),
        steer: (input: { promptId: string }) =>
          new Promise<{ turn_id: number; steered: boolean; state: string; prompt_id: string; created_at: string }>((resolve) => {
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
        {
          elicitationForm: false,
          resolveMainAgentBus: () =>
            ({ subscribe: () => unsubscribed }) as unknown as ReturnType<AcpSessionOptions['resolveMainAgentBus']>,
        },
      );
      await session.init();
      return {
        session,
        launchResolvers,
        steerResolvers,
        steerPromptIds,
        cancels,
        agentEvent: (name: string, event: unknown) => agentListeners.get(name)?.(event),
      };
    };

    const h1 = await createHarness();
    const prompt1 = h1.session.prompt([{ type: 'text', text: 'First prompt' }]);
    await vi.waitFor(() => expect(h1.launchResolvers).toHaveLength(1));
    h1.launchResolvers[0]!({ turn_id: 1 });
    h1.agentEvent('turn.started', { turnId: 1, origin: { kind: 'user' } });

    const steer1 = h1.session.steer([{ type: 'text', text: 'Steer 1' }]);
    await vi.waitFor(() => expect(h1.steerPromptIds).toHaveLength(1));
    h1.agentEvent('turn.started', { turnId: 2, origin: { kind: 'user' }, promptId: h1.steerPromptIds[0] });
    h1.agentEvent('turn.ended', { turnId: 1, reason: 'completed', continuation: 'turn' });
    h1.agentEvent('turn.ended', { turnId: 2, reason: 'completed', continuation: 'none' });
    await expect(prompt1).resolves.toEqual({ stopReason: 'end_turn' });

    const prompt2 = h1.session.prompt([{ type: 'text', text: 'Second prompt' }]);
    await vi.waitFor(() => expect(h1.launchResolvers).toHaveLength(2));
    h1.launchResolvers[1]!({ turn_id: 3 });
    h1.agentEvent('turn.started', { turnId: 3, origin: { kind: 'user' } });

    h1.steerResolvers[0]!({ turn_id: 2, steered: true, state: 'running', prompt_id: h1.steerPromptIds[0]!, created_at: '' });
    await expect(steer1).resolves.toEqual({ outcome: 'injected' });

    h1.agentEvent('turn.ended', { turnId: 3, reason: 'completed', continuation: 'turn' });
    await expect(prompt2).resolves.toEqual({ stopReason: 'end_turn' });

    const prompt3 = h1.session.prompt([{ type: 'text', text: 'Third prompt' }]);
    await vi.waitFor(() => expect(h1.launchResolvers).toHaveLength(3));
    h1.launchResolvers[2]!({ turn_id: 4 });
    h1.agentEvent('turn.started', { turnId: 4, origin: { kind: 'user' } });
    const steer3 = h1.session.steer([{ type: 'text', text: 'Steer before cancel' }]);
    await vi.waitFor(() => expect(h1.steerPromptIds).toHaveLength(2));
    h1.agentEvent('turn.started', { turnId: 5, origin: { kind: 'user' }, promptId: h1.steerPromptIds[1] });

    h1.session.cancel();
    expect(h1.cancels).toEqual(expect.arrayContaining([{ turnId: 4 }, { turnId: 5 }]));
    h1.agentEvent('turn.ended', { turnId: 4, reason: 'cancelled', continuation: 'none' });
    await expect(prompt3).resolves.toEqual({ stopReason: 'cancelled' });
    h1.steerResolvers[1]!({ turn_id: 5, steered: false, state: 'queued', prompt_id: h1.steerPromptIds[1]!, created_at: '' });
    await expect(steer3).resolves.toEqual({ outcome: 'promptRequired', reason: 'noRunningTurn' });

    const h2 = await createHarness();
    const p = h2.session.prompt([{ type: 'text', text: 'Resumed prompt' }]);
    await vi.waitFor(() => expect(h2.launchResolvers).toHaveLength(1));
    h2.launchResolvers[0]!({ turn_id: 10 });
    const s = h2.session.steer([{ type: 'text', text: 'Resumed steer' }]);
    await vi.waitFor(() => expect(h2.steerPromptIds).toHaveLength(1));
    expect(h2.steerPromptIds[0]).not.toBe(h1.steerPromptIds[0]);
    expect(h2.steerPromptIds[0]).toMatch(/^acp-steer-/);
    h2.steerResolvers[0]!({ turn_id: 11, steered: true, state: 'running', prompt_id: h2.steerPromptIds[0]!, created_at: '' });
    await expect(s).resolves.toEqual({ outcome: 'injected' });
    h2.agentEvent('turn.ended', { turnId: 10, reason: 'completed', continuation: 'turn' });
    h2.agentEvent('turn.ended', { turnId: 11, reason: 'completed', continuation: 'none' });
    await expect(p).resolves.toEqual({ stopReason: 'end_turn' });
  });

  test('adopts or cancels engine idle-fallback steers and cleans up steered turns on failure', async () => {
    type SteerResultStub = {
      turn_id?: number;
      steered: boolean;
      state: 'running' | 'queued' | 'blocked';
      prompt_id: string;
      created_at: string;
    };
    const createHarness = async () => {
      const updates: SessionNotification[] = [];
      const agentListeners = new Map<string, (event: unknown) => void>();
      const busListeners: Array<(envelope: { event: unknown }) => void> = [];
      const unsubscribed = { dispose: () => {} };
      const launchResolvers: Array<(launched: { turn_id: number }) => void> = [];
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
        prompt: () =>
          new Promise<{ turn_id: number }>((resolve) => {
            launchResolvers.push(resolve);
          }),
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
        {
          elicitationForm: false,
          resolveMainAgentBus: () => ({
            subscribe: (_event: unknown, listener: (envelope: { event: unknown }) => void) => {
              busListeners.push(listener);
              return unsubscribed;
            },
          }) as unknown as ReturnType<AcpSessionOptions['resolveMainAgentBus']>,
        },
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
          launchResolvers.shift()!({ turn_id: turnId });
          agentListeners.get('turn.started')?.({ turnId, origin: { kind: 'user' } });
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
    h1.steerResolvers[0]!({ turn_id: 2, steered: false, state: 'running', prompt_id: h1.steerPromptIds[0]!, created_at: '' });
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
    h2.steerResolvers[0]!({ turn_id: 11, steered: false, state: 'running', prompt_id: h2.steerPromptIds[0]!, created_at: '' });
    await expect(s2).resolves.toEqual({ outcome: 'promptRequired', reason: 'noRunningTurn' });
    expect(h2.cancels).toContainEqual({ turnId: 11 });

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
    h4.steerResolvers[0]!({ turn_id: 31, steered: true, state: 'running', prompt_id: h4.steerPromptIds[0]!, created_at: '' });
    await expect(s4).resolves.toEqual({ outcome: 'injected' });
  });
});
