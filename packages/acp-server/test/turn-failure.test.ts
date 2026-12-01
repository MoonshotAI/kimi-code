import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'bun:test';
import {
  createFixtureContext,
  homeFixtures,
  modelFixtures,
  poll,
  type HomeFixtures,
  type ModelFixtures,
} from '@moonshot-ai/testkit/bun';
import { writeKimiConfig } from '@moonshot-ai/testkit/fixtures';
import { fakeModelConfig, finishWith, httpError, read, say } from '@moonshot-ai/testkit/model';

import { AcpSession } from '../src/session';
import { createTestClient, type TestClient } from './_helpers/acpClient';

type Fixtures = HomeFixtures & ModelFixtures;
const home = homeFixtures();
const modelFixturesDefinition = modelFixtures();

function test(name: string, run: (fixtures: Fixtures) => Promise<void>, timeout = 30_000): void {
  it(
    name,
    async () => {
      const handle = createFixtureContext(name);
      try {
        await home.testHome(handle.context, async (testHome) => {
          await modelFixturesDefinition.model(handle.context, async (model) => {
            await run({ testHome, model });
          });
        });
      } catch (error) {
        await handle.runFailureHooks(error);
        throw error;
      }
    },
    timeout,
  );
}

async function inAcpSession(
  fixtures: Fixtures,
  loopControl: Readonly<Record<string, number>>,
  run: (client: TestClient, sessionId: string) => Promise<void>,
): Promise<void> {
  await fixtures.model.listen();
  await writeKimiConfig(fixtures.testHome.dataDir, { ...fakeModelConfig(fixtures.model), loopControl });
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
  test('answers with the error when a model request fails, and takes the next prompt', async ({ model, testHome }) => {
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

  test('answers with the error when a turn runs out of steps', async ({ model, testHome }) => {
    const notes = join(testHome.workspace, 'notes.txt');
    await writeFile(notes, 'Step one.\n');
    model.script(read(notes));
    await inAcpSession({ model, testHome }, { max_steps_per_turn: 1 }, async (client, sessionId) => {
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

  test('answers with auth_required when the model service rejects the credentials', async ({ model, testHome }) => {
    model.script(httpError(401, { message: 'The credentials were rejected.' }));
    await inAcpSession({ model, testHome }, {}, async (client, sessionId) => {
      expect(await promptAnswer(client, sessionId, 'Hello.')).toMatchObject({
        error: { code: -32000, message: expect.stringContaining('The credentials were rejected.') },
      });
    });
  });

  test('ends with refusal when the model service filters the response', async ({ model, testHome }) => {
    model.script(finishWith('filtered', say('Partial.')));
    await inAcpSession({ model, testHome }, {}, async (client, sessionId) => {
      expect(await promptAnswer(client, sessionId, 'Hello.')).toMatchObject({
        result: { stopReason: 'refusal' },
      });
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
    launch(launched: Launched): void;
    turnId(): number | undefined;
    endTurnWithFailure(turnId: number): void;
  } {
    const cancels: unknown[] = [];
    let launch: ((launched: Launched) => void) | undefined;
    const session = Object.create(AcpSession.prototype) as AcpSession;
    const internals = session as unknown as {
      driver?: { turnId?: number };
      onTurnEnded(event: unknown): void;
    };
    Object.assign(session as unknown as Record<string, unknown>, {
      sessionId: 'session-test',
      skills: [],
      hostCommands: [],
      pendingPromptAborts: new Set(),
      toolCallStreamArgs: new Map(),
      toolLocations: new Map(),
      bashCallsAwaitingTerminal: new Map(),
      terminalBackedCalls: new Map(),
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
    await poll(() => {
      expect(editor.promptSent()).toBe(true);
    });
    editor.session.cancel();
    editor.launch({ turn_id: 7 });
    await poll(() => {
      expect(editor.turnId()).toBe(7);
    });
    expect(editor.cancels).toEqual([undefined, { turnId: 7 }]);
    editor.endTurnWithFailure(7);

    await expect(answer).resolves.toEqual({ stopReason: 'cancelled' });
  });

  test('ends with cancelled when the cancel arrived while the turn was running', async () => {
    const editor = cancellableSession();
    const answer = editor.session.prompt([{ type: 'text', text: 'Hello.' }]);
    await poll(() => {
      expect(editor.promptSent()).toBe(true);
    });
    editor.launch({ turn_id: 7 });
    await poll(() => {
      expect(editor.turnId()).toBe(7);
    });
    editor.session.cancel();
    expect(editor.cancels).toEqual([{ turnId: 7 }]);
    editor.endTurnWithFailure(7);

    await expect(answer).resolves.toEqual({ stopReason: 'cancelled' });
  });
});
