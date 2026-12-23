import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { closeSessionById, getLiveSessionById, IAgentLifecycleService } from '@moonshot-ai/agent-core-v2';
import { agent, bash, held, httpError, say } from '@moonshot-ai/testkit/model';
import { kapFixtures, type KapFixtures } from '@moonshot-ai/testkit/vitest';
import { describe, expect, test as base } from 'vitest';

import { ErrorCode } from '../src/protocol/error-codes';
import { type RunningServer, startServer } from '../src/start';
import { PRODUCT_DEFAULT_READ_MODEL } from './helpers/readModel';

const test = base.extend<KapFixtures<RunningServer>>(kapFixtures({ startServer, env: PRODUCT_DEFAULT_READ_MODEL }));

type Kap = KapFixtures<RunningServer>['kap'];

async function closeSession(kap: Kap, sessionId: string): Promise<void> {
  await closeSessionById(kap.server.core.accessor, sessionId);
  expect(getLiveSessionById(kap.server.core.accessor, sessionId)).toBeUndefined();
}

async function spawnChild(kap: Kap, sessionId: string): Promise<string> {
  await kap.prompt(sessionId, 'delegate this');
  await kap.waitIdle(sessionId);
  const call = (await kap.turns(sessionId)).flatMap((turn) => turn.items).find((item) => item.type === 'tool_call' && item['name'] === 'Agent');
  const refs = call!['agent_refs'] as readonly { readonly agent_id: string }[];
  return refs[0]!.agent_id;
}

describe('actions on a session that does not exist', () => {
  test('answer session-not-found and leave the other sessions alone', async ({ kap }) => {
    const session = await kap.createSession({ title: 'Kept' });
    const actions: readonly [string, object][] = [
      ['archive', {}],
      ['btw', {}],
      ['cancel', {}],
      ['compact', {}],
      ['continue', {}],
      ['fork', {}],
      ['reload', {}],
      ['restore', {}],
      ['takeover', {}],
      ['undo', { turn_id: 'turn_1' }],
      ['wait', { timeout_ms: 0 }],
    ];
    const codes = await Promise.all(actions.map(async ([action, body]) => {
      const response = await kap.rest.raw(`/api/v1/sessions/session_missing:${action}`, { body });
      return [action, ((await response.json()) as { code: number }).code];
    }));
    expect(codes).toEqual(actions.map(([action]) => [action, ErrorCode.SESSION_NOT_FOUND]));
    expect(await kap.session(session.id)).toMatchObject({ id: session.id, title: 'Kept', archived: false });
  });
});

describe('cancelling', () => {
  test('answers that nothing was running when the session is not open, and does not open it', async ({ kap, model }) => {
    model.script(agent({ prompt: 'look around', description: 'child' }), say('delegated'));
    model.lane('subagent').script(say('looked'));
    const session = await kap.createSession();
    const childId = await spawnChild(kap, session.id);
    await closeSession(kap, session.id);

    expect(await kap.cancel(session.id)).toEqual({ cancelled: false });
    expect(await kap.cancel(session.id, { includeBackground: true })).toEqual({ cancelled: false });
    expect(await kap.cancel(session.id, { agentId: childId })).toEqual({ cancelled: false });
    await expect(kap.cancel(session.id, { agentId: 'agent-404' })).rejects.toMatchObject({ message: expect.stringContaining('agent-404') });
    expect(getLiveSessionById(kap.server.core.accessor, session.id)).toBeUndefined();
  });

  test('tells a subagent that has not been loaded since the restart apart from one that never existed', async ({ kap, model }) => {
    model.script(agent({ prompt: 'look around', description: 'child' }), say('delegated'));
    model.lane('subagent').script(say('looked'));
    const session = await kap.createSession();
    const childId = await spawnChild(kap, session.id);
    await kap.restart();
    await kap.turns(session.id);
    const live = getLiveSessionById(kap.server.core.accessor, session.id);
    expect(live?.accessor.get(IAgentLifecycleService).handleOf(childId)).toBeUndefined();

    expect(await kap.cancel(session.id, { agentId: childId, includeBackground: true })).toEqual({ cancelled: false });
    await expect(kap.cancel(session.id, { agentId: 'agent-404' })).rejects.toMatchObject({ message: expect.stringContaining('agent-404') });
  });
});

describe('waiting for a session', () => {
  test('returns the current state at once for a session that is not open', async ({ kap, model }) => {
    model.script(say('done'));
    const session = await kap.createSession({ title: 'Closed one' });
    await kap.prompt(session.id, 'hello');
    await kap.waitIdle(session.id);
    await closeSession(kap, session.id);

    const waited = await kap.wait(session.id, 30_000);
    expect(waited).toMatchObject({
      timed_out: false,
      pending_interactions: [],
      session: { id: session.id, title: 'Closed one', cwd: session.cwd, workspace_root: session['workspace_root'], activity: 'idle', last_turn_outcome: 'completed' },
    });
    expect(getLiveSessionById(kap.server.core.accessor, session.id)).toBeUndefined();
  });

  test('with a zero timeout reports a running turn without waiting for it', async ({ kap, model }) => {
    model.script(held('reply', say('done')));
    const session = await kap.createSession();
    await kap.prompt(session.id, 'hello');
    await model.hold('reply').reached();
    expect(await kap.wait(session.id, 0)).toMatchObject({ timed_out: true, session: { activity: 'turn' } });
    model.hold('reply').release();
    await kap.waitIdle(session.id);
    expect(await kap.wait(session.id, 0)).toMatchObject({ timed_out: false, session: { activity: 'idle' } });
  });

  const afterwards = {
    archive: (kap: Kap, id: string) => expect(kap.session(id)).resolves.toMatchObject({ archived: true, activity: 'idle' }),
    delete: (kap: Kap, id: string) => expect(kap.session(id)).rejects.toMatchObject({ code: ErrorCode.SESSION_NOT_FOUND }),
  };
  for (const action of ['archive', 'delete'] as const) {
    test(`ends as soon as another client asks to ${action} the session that is running a turn`, async ({ kap, model }) => {
      model.script(held('reply', say('never shown')));
      const session = await kap.createSession();
      await kap.prompt(session.id, 'hello');
      await model.hold('reply').reached();
      expect((await kap.wait(session.id, 50)).timed_out).toBe(true);
      const waiting = kap.wait(session.id, 60_000);
      await kap.rest.post(`/api/v1/sessions/${session.id}:${action}`);
      expect(await waiting).toMatchObject({ timed_out: false, pending_interactions: [], session: { id: session.id } });
      await afterwards[action](kap, session.id);
    });
  }
});

describe('continuing', () => {
  test('refuses a session that has nothing interrupted, and sends the model nothing', async ({ kap, model }) => {
    const session = await kap.createSession();
    const resume = () => kap.rest.post(`/api/v1/sessions/${session.id}:continue`);
    await expect(resume()).rejects.toMatchObject({ code: ErrorCode.TURN_NOT_CONTINUABLE });
    model.script(say('answered'));
    await kap.prompt(session.id, 'hello');
    await kap.waitIdle(session.id);
    await expect(resume()).rejects.toMatchObject({ code: ErrorCode.TURN_NOT_CONTINUABLE });
    expect(model.requests('main')).toHaveLength(1);
  });

  test('refuses while a turn is running and picks up after that turn failed', async ({ kap, model }) => {
    model.script(held('failure', httpError(400, { message: 'synthetic upstream error' })), say('picked up'));
    const session = await kap.createSession();
    const resume = () => kap.rest.post(`/api/v1/sessions/${session.id}:continue`);
    await kap.prompt(session.id, 'do the work');
    await model.hold('failure').reached();
    await expect(resume()).rejects.toMatchObject({ code: ErrorCode.SESSION_BUSY });
    model.hold('failure').release();
    expect((await kap.waitIdle(session.id)).last_turn_outcome).toBe('failed');
    await expect(resume()).resolves.toEqual({ continued: true });
    expect((await kap.waitIdle(session.id)).last_turn_outcome).toBe('completed');
    expect(model.requests('main')).toHaveLength(2);
    expect(model.request(1).texts('user').filter((text) => text === 'do the work')).toHaveLength(1);
  });

  test('reopens a closed session to continue the turn the user interrupted there', async ({ kap, model }) => {
    const marker = join(kap.home.workspace, 'started');
    model.script(bash('touch started; sleep 30'), say('finished the rest'));
    const session = await kap.createSession();
    await kap.prompt(session.id, 'run it', { permissionMode: 'yolo' });
    await expect.poll(() => readFile(marker, 'utf8').catch(() => undefined)).toBe('');
    expect(await kap.cancel(session.id)).toEqual({ cancelled: true });
    await kap.waitIdle(session.id);
    await closeSession(kap, session.id);
    await writeFile(marker, 'again');

    await expect(kap.rest.post(`/api/v1/sessions/${session.id}:continue`)).resolves.toEqual({ continued: true });
    expect((await kap.waitIdle(session.id)).last_turn_outcome).toBe('completed');
    expect(await readFile(marker, 'utf8')).toBe('again');
    expect((await kap.turns(session.id)).map((turn) => turn['outcome'])).toEqual(['interrupted', 'completed']);
  });
});

describe('acting on prompts', () => {
  test('rejects unknown prompts and unsupported actions without touching the queue', async ({ kap, model }) => {
    model.script(held('reply', say('first')), say('second'));
    const session = await kap.createSession();
    await kap.prompt(session.id, 'first question', { promptId: 'first' });
    await model.hold('reply').reached();
    await kap.prompt(session.id, 'second question', { promptId: 'second' });
    const path = `/api/v1/sessions/${session.id}`;
    for (const [url, body, code] of [
      [`${path}/prompts:steer`, { prompt_ids: ['missing'] }, ErrorCode.PROMPT_NOT_FOUND],
      [`${path}/prompts/second:retry`, {}, ErrorCode.VALIDATION_FAILED],
      [`${path}/agents/main/queue/second:pause`, {}, ErrorCode.VALIDATION_FAILED],
      [`${path}/agents/main/queue/missing:abort`, {}, ErrorCode.PROMPT_NOT_FOUND],
      [`${path}/agents/main/queue/missing:move`, { before_prompt_id: 'second' }, ErrorCode.PROMPT_NOT_FOUND],
    ] as const) {
      await expect(kap.rest.post(url, body), url).rejects.toMatchObject({ code });
    }
    expect((await kap.prompts(session.id)).queued.map((item) => item.prompt_id)).toEqual(['second']);
    model.hold('reply').release();
    await kap.waitIdle(session.id);
    expect(model.requests('main')).toHaveLength(2);
  });
});
