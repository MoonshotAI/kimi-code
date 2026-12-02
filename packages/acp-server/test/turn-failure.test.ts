import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { SessionNotification } from '@agentclientprotocol/sdk';
import { mergeKimiConfig, writeKimiConfig, type KimiConfig } from '@moonshot-ai/testkit/fixtures';
import { agent, fakeModelConfig, finishWith, held, httpError, read, say } from '@moonshot-ai/testkit/model';
import {
  homeFixtures,
  modelFixtures,
  useNetworkGuard,
  type HomeFixtures,
  type ModelFixtures,
} from '@moonshot-ai/testkit/vitest';
import { describe, expect, test as base, vi } from 'vitest';

import { AcpSession } from '../src/session';
import { createTestClient, type TestClient } from './_helpers/acpClient';

useNetworkGuard();
type Fixtures = HomeFixtures & ModelFixtures;
const test = base.extend<Fixtures>({ ...homeFixtures(), ...modelFixtures() });

async function inAcpSession(
  fixtures: Fixtures,
  config: KimiConfig,
  run: (client: TestClient, sessionId: string) => Promise<void>,
): Promise<void> {
  await fixtures.model.listen();
  await writeKimiConfig(fixtures.testHome.dataDir, mergeKimiConfig(fakeModelConfig(fixtures.model), config));
  const client = await createTestClient({ homeDir: fixtures.testHome.dataDir });
  try {
    await client.send('initialize', { protocolVersion: 1, clientCapabilities: {} });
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

test('keeps session/prompt open when a background task finishes mid-turn and steers into a continuation turn', { timeout: 30_000 }, async ({ model, testHome }) => {
  const finished = 'The background count finished mid-turn: 42 files.';
  const notes = join(testHome.workspace, 'notes.txt');
  await writeFile(notes, 'Mid-turn notes.\n');
  model.script(
    agent({ prompt: 'Count the files.', description: 'Count files', run_in_background: true }),
    held('mid-turn-step', read(notes)),
    held('continuation-reply', say(finished)),
  );
  model.lane('subagent').script(held('bg-count', say('42 files')));

  await inAcpSession({ model, testHome }, {}, async (client, sessionId) => {
    let settled = false;
    const firstPrompt = promptAnswer(client, sessionId, 'Count files in background and read notes.').then((res) => {
      settled = true;
      return res;
    });

    await model.hold('mid-turn-step').reached();
    await model.hold('bg-count').reached();
    model.hold('bg-count').release();
    await new Promise((resolve) => setTimeout(resolve, 150));
    model.hold('mid-turn-step').release();

    await model.hold('continuation-reply').reached();
    expect(settled).toBe(false);
    expect(await promptAnswer(client, sessionId, 'Overlapping prompt.')).toMatchObject({
      error: { code: -32600, data: { code: 'turn.agent_busy' } },
    });

    model.hold('continuation-reply').release();
    expect(await firstPrompt).toEqual({ result: { stopReason: 'end_turn' } });
    expect(agentText(client, sessionId)).toBe(finished);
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
      agentStartedTurnId?: number;
      onTurnEnded(event: unknown): void;
    };
    Object.assign(session as unknown as Record<string, unknown>, {
      sessionId: 'session-test',
      skills: [],
      hostCommands: [],
      pendingPromptAborts: new Set(),
      terminalsAwaitingCall: [],
      conn: { sessionUpdate: async () => {} },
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
        internals.agentStartedTurnId = turnId;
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

describe('a turn that ends with continuation: "turn"', () => {
  function continuationSession() {
    const cancels: unknown[] = [];
    const updates: SessionNotification[] = [];
    let launch: ((launched: { readonly turn_id: number }) => void) | undefined;
    const listeners = new Map<string, Array<(event: unknown) => void>>();
    const session = Object.create(AcpSession.prototype) as AcpSession;
    const internals = session as unknown as {
      driver?: { turnId?: number };
      agentStartedTurnId?: number;
      onTurnEnded(event: unknown): void;
      dispatchTurnEvent(turnId: number, dispatch: () => void): void;
      onAssistantDelta(event: unknown): void;
    };
    const emitEvent = (name: string, payload: unknown): void => {
      for (const listener of listeners.get(name) ?? []) listener(payload);
    };
    Object.assign(session as unknown as Record<string, unknown>, {
      sessionId: 'session-cont',
      skills: [],
      hostCommands: [],
      pendingPromptAborts: new Set(),
      terminalsAwaitingCall: [],
      subscriptions: [],
      modeChangesInFlight: 0,
      currentModelId: '',
      currentThinkingLevel: 'off',
      currentModeId: 'default',
      conn: {
        sessionUpdate: async (notification: SessionNotification) => {
          updates.push(notification);
        },
      },
      klient: { global: { kosong: { listModels: async () => [] } } },
      acpConnection: { onTerminalCreated: () => () => {} },
      session: {
        events: { on: () => ({ dispose: () => {} }) },
        skills: { list: async () => [] },
      },
      agent: {
        events: {
          on: (name: string, listener: (event: unknown) => void) => {
            const list = listeners.get(name) ?? [];
            list.push(listener);
            listeners.set(name, list);
            return { dispose: () => {} };
          },
        },
        getModel: async () => 'fake',
        getThinking: async () => 'off',
        prompt: () =>
          new Promise<{ readonly turn_id: number }>((resolve) => {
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
      updates,
      internals,
      emitEvent,
      promptSent: () => launch !== undefined,
      launch: (launched: { readonly turn_id: number }) => {
        if (launch === undefined) throw new Error('the session has not launched a turn yet');
        launch(launched);
      },
    };
  }

  test('keeps session/prompt open across continuation: "turn" and streams the continuation turn under the same prompt', async () => {
    const editor = continuationSession();
    await editor.session.init();

    let settled = false;
    const answer = editor.session.prompt([{ type: 'text', text: 'Run background task.' }]).then((res) => {
      settled = true;
      return res;
    });
    await vi.waitFor(() => {
      expect(editor.promptSent()).toBe(true);
    });
    editor.launch({ turn_id: 1 });
    await vi.waitFor(() => {
      expect(editor.internals.driver?.turnId).toBe(1);
    });

    editor.emitEvent('assistant.delta', { turnId: 1, delta: 'Part 1. ' });
    editor.emitEvent('turn.ended', { turnId: 1, reason: 'completed', continuation: 'turn' });

    await Promise.resolve();
    expect(settled).toBe(false);

    editor.emitEvent('turn.started', { turnId: 2, origin: { kind: 'task' } });
    expect(editor.internals.agentStartedTurnId).toBeUndefined();
    expect(editor.internals.driver?.turnId).toBe(2);

    editor.emitEvent('assistant.delta', { turnId: 2, delta: 'Part 2.' });
    editor.emitEvent('turn.ended', { turnId: 2, reason: 'completed', continuation: 'none' });

    await expect(answer).resolves.toEqual({ stopReason: 'end_turn' });
    const text = editor.updates
      .filter((u) => u.update.sessionUpdate === 'agent_message_chunk')
      .map((u) => (u.update as { content?: { text?: string } }).content?.text ?? '')
      .join('');
    expect(text).toBe('Part 1. Part 2.');
  });

  test('cancels the continuation turn when cancel arrives during handoff', async () => {
    const editor = continuationSession();
    await editor.session.init();

    const answer = editor.session.prompt([{ type: 'text', text: 'Run background task.' }]);
    await vi.waitFor(() => {
      expect(editor.promptSent()).toBe(true);
    });
    editor.launch({ turn_id: 1 });
    await vi.waitFor(() => {
      expect(editor.internals.driver?.turnId).toBe(1);
    });

    editor.emitEvent('turn.ended', { turnId: 1, reason: 'completed', continuation: 'turn' });
    editor.session.cancel();
    editor.emitEvent('turn.started', { turnId: 2, origin: { kind: 'task' } });
    expect(editor.cancels).toContainEqual({ turnId: 2 });

    editor.emitEvent('turn.ended', {
      turnId: 2,
      reason: 'failed',
      error: { code: 'turn.cancelled', message: 'Cancelled.' },
    });
    await expect(answer).resolves.toEqual({ stopReason: 'cancelled' });
  });
});
