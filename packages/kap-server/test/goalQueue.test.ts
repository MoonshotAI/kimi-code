import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  ErrorCodes,
  getLiveSessionById,
  IModelCatalog,
  ISessionContext,
  type ScopeSeed,
} from '@moonshot-ai/agent-core-v2';
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';

import { ErrorCode } from '../src/protocol/error-codes';
import type { GoalQueueResponse } from '../src/protocol/rest-goalQueue';
import {
  appendGoalQueueItem,
  goalQueuePath,
  MAX_GOAL_QUEUE_OBJECTIVE_LENGTH,
  readGoalQueue,
  restoreGoalQueueItem,
} from '../src/services/goalQueue/goalQueueStore';
import { type RunningServer, startServer } from '../src/start';
import { authHeaders } from './helpers/auth';
import { TEST_HOST_IDENTITY } from './helpers/hostIdentity';

interface Envelope<T> {
  code: number;
  msg: string;
  data: T;
}

interface QueueFileShape {
  version: number;
  goals: Array<{ id: string; objective: string; createdAt: string; updatedAt: string }>;
}

function rejectionOf(work: Promise<unknown>): Promise<unknown> {
  return work.then(
    () => undefined,
    (error: unknown) => error,
  );
}

describe('goal queue store', () => {
  let dir: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'kimi-goal-queue-store-'));
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('reads an empty queue when the file does not exist', async () => {
    expect(await readGoalQueue(join(dir, 'missing'))).toEqual({ goals: [] });
  });

  it('writes the version-1 camelCase file the TUI store reads', async () => {
    const sessionDir = join(dir, 'shape');
    const snapshot = await appendGoalQueueItem(sessionDir, { objective: '  ship it  ' });
    expect(snapshot.goals).toHaveLength(1);
    expect(snapshot.goals[0]!.objective).toBe('ship it');

    const raw = JSON.parse(await readFile(goalQueuePath(sessionDir), 'utf-8')) as QueueFileShape;
    expect(raw.version).toBe(1);
    expect(raw.goals).toHaveLength(1);
    const goal = raw.goals[0]!;
    expect(Object.keys(goal).toSorted()).toEqual(['createdAt', 'id', 'objective', 'updatedAt']);
    for (const value of Object.values(goal)) {
      expect(typeof value).toBe('string');
      expect(value.length).toBeGreaterThan(0);
    }
  });

  it('rejects an empty and an over-long objective with the goal error codes', async () => {
    const sessionDir = join(dir, 'limits');
    expect(await rejectionOf(appendGoalQueueItem(sessionDir, { objective: '   ' }))).toMatchObject({
      code: ErrorCodes.GOAL_OBJECTIVE_EMPTY,
    });
    expect(
      await rejectionOf(
        appendGoalQueueItem(sessionDir, {
          objective: 'x'.repeat(MAX_GOAL_QUEUE_OBJECTIVE_LENGTH + 1),
        }),
      ),
    ).toMatchObject({ code: ErrorCodes.GOAL_OBJECTIVE_TOO_LONG });
    expect(await readGoalQueue(sessionDir)).toEqual({ goals: [] });
  });

  it('drops only the corrupted entries and keeps the rest', async () => {
    const sessionDir = join(dir, 'corrupt');
    await appendGoalQueueItem(sessionDir, { objective: 'kept' });
    const path = goalQueuePath(sessionDir);
    const raw = JSON.parse(await readFile(path, 'utf-8')) as QueueFileShape;
    await writeFile(
      path,
      JSON.stringify({ version: 1, goals: [...raw.goals, { id: 'broken' }] }),
      'utf-8',
    );
    const snapshot = await readGoalQueue(sessionDir);
    expect(snapshot.goals.map((goal) => goal.objective)).toEqual(['kept']);
  });

  it('refuses an unsupported version without overwriting the file', async () => {
    const sessionDir = join(dir, 'version');
    const path = goalQueuePath(sessionDir);
    await appendGoalQueueItem(sessionDir, { objective: 'first' });
    const original = await readFile(path, 'utf-8');
    await writeFile(path, JSON.stringify({ version: 2, goals: [] }), 'utf-8');
    expect(await rejectionOf(readGoalQueue(sessionDir))).toMatchObject({
      code: ErrorCodes.CONFIG_INVALID,
    });
    await writeFile(path, original, 'utf-8');
    expect((await readGoalQueue(sessionDir)).goals.map((goal) => goal.objective)).toEqual(['first']);
  });

  it('restores a removed goal at the head without duplicating it', async () => {
    const sessionDir = join(dir, 'restore');
    await appendGoalQueueItem(sessionDir, { objective: 'second' });
    const first = (await appendGoalQueueItem(sessionDir, { objective: 'third' })).goals[0]!;
    const restored = await restoreGoalQueueItem(sessionDir, first);
    expect(restored.goals.map((goal) => goal.objective)).toEqual(['second', 'third']);
    const again = await restoreGoalQueueItem(sessionDir, first);
    expect(again.goals).toHaveLength(2);
  });

  it('holds a restored objective to the same invariant as every other mutator', async () => {
    const sessionDir = join(dir, 'restore-invariant');
    const blank = { id: 'blank', objective: '   ', createdAt: 'x', updatedAt: 'x' };
    const overLong = {
      id: 'long',
      objective: 'x'.repeat(MAX_GOAL_QUEUE_OBJECTIVE_LENGTH + 1),
      createdAt: 'x',
      updatedAt: 'x',
    };
    expect(await rejectionOf(restoreGoalQueueItem(sessionDir, blank))).toMatchObject({
      code: ErrorCodes.GOAL_OBJECTIVE_EMPTY,
    });
    expect(await rejectionOf(restoreGoalQueueItem(sessionDir, overLong))).toMatchObject({
      code: ErrorCodes.GOAL_OBJECTIVE_TOO_LONG,
    });
    expect(await readGoalQueue(sessionDir)).toEqual({ goals: [] });

    const padded = { id: 'padded', objective: '  kept  ', createdAt: 'x', updatedAt: 'x' };
    const snapshot = await restoreGoalQueueItem(sessionDir, padded);
    expect(snapshot.goals.map((goal) => goal.objective)).toEqual(['kept']);
  });
});

describe('server-v2 /api/v1/sessions/{sid}/goal-queue', () => {
  let server: RunningServer | undefined;
  let home: string | undefined;
  let base: string;

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), 'kimi-server-goal-queue-'));
    const modelCatalog: IModelCatalog = {
      _serviceBrand: undefined,
      get: () => {
        throw new Error('modelCatalog.get not exercised in this test');
      },
      getRequester: () => {
        throw new Error('modelCatalog.getRequester not exercised in this test');
      },
      generate: () => {
        throw new Error('modelCatalog.generate not exercised in this test');
      },
      ping: () => {
        throw new Error('modelCatalog.ping not exercised in this test');
      },
      findByName: () => [],
      listModels: () => Promise.resolve([]),
      listProviders: () => Promise.resolve([]),
      getProvider: () => {
        throw new Error('modelCatalog.getProvider not exercised in this test');
      },
      setDefaultModel: () => {
        throw new Error('modelCatalog.setDefaultModel not exercised in this test');
      },
    };
    const seeds: ScopeSeed = [[IModelCatalog, modelCatalog]];
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home,
      logLevel: 'silent',
      seeds,
    });
    base = `http://127.0.0.1:${server.port}`;
  });

  afterAll(async () => {
    if (server !== undefined) {
      await server.close();
      server = undefined;
    }
    if (home !== undefined) {
      await rm(home, { recursive: true, force: true });
      home = undefined;
    }
  });

  async function call<T>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<{ status: number; body: Envelope<T> }> {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: authHeaders(
        server as RunningServer,
        body === undefined ? {} : { 'content-type': 'application/json' },
      ),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    } as never);
    return { status: res.status, body: (await res.json()) as Envelope<T> };
  }

  async function createSession(): Promise<string> {
    const res = await call<{ id: string }>('POST', '/api/v1/sessions', {
      metadata: { cwd: home as string },
    });
    expect(res.body.code).toBe(0);
    return res.body.data.id;
  }

  function sessionDirOf(sessionId: string): string {
    const session = getLiveSessionById(server!.core.accessor, sessionId);
    if (session === undefined) throw new Error(`session ${sessionId} is not live`);
    return session.accessor.get(ISessionContext).sessionDir;
  }

  it('serves an empty queue, then appends, reorders, edits and deletes', async () => {
    const sessionId = await createSession();
    const root = `/api/v1/sessions/${sessionId}/goal-queue`;

    const empty = await call<GoalQueueResponse>('GET', root);
    expect(empty.body.code).toBe(0);
    expect(empty.body.data.goals).toEqual([]);

    const first = await call<GoalQueueResponse>('POST', root, { objective: 'first' });
    expect(first.body.code).toBe(0);
    const second = await call<GoalQueueResponse>('POST', root, { objective: 'second' });
    expect(second.body.data.goals.map((goal) => goal.objective)).toEqual(['first', 'second']);

    const [firstId, secondId] = second.body.data.goals.map((goal) => goal.id);
    expect(typeof firstId).toBe('string');
    expect(typeof secondId).toBe('string');

    const moved = await call<GoalQueueResponse>('POST', `${root}/${secondId}:move`, {
      direction: 'up',
    });
    expect(moved.body.data.goals.map((goal) => goal.objective)).toEqual(['second', 'first']);

    const noop = await call<GoalQueueResponse>('POST', `${root}/${secondId}:move`, {
      direction: 'up',
    });
    expect(noop.body.data.goals.map((goal) => goal.objective)).toEqual(['second', 'first']);

    const edited = await call<GoalQueueResponse>('PATCH', `${root}/${firstId}`, {
      objective: 'first edited',
    });
    expect(edited.body.data.goals.map((goal) => goal.objective)).toEqual([
      'second',
      'first edited',
    ]);

    const deleted = await call<GoalQueueResponse>('DELETE', `${root}/${secondId}`);
    expect(deleted.body.data.goals.map((goal) => goal.objective)).toEqual(['first edited']);

    const onDisk = JSON.parse(
      await readFile(goalQueuePath(sessionDirOf(sessionId)), 'utf-8'),
    ) as QueueFileShape;
    expect(onDisk.version).toBe(1);
    expect(onDisk.goals.map((goal) => goal.objective)).toEqual(['first edited']);
  });

  it('answers the goal error codes the clients localize', async () => {
    const sessionId = await createSession();
    const root = `/api/v1/sessions/${sessionId}/goal-queue`;

    const empty = await call<GoalQueueResponse>('POST', root, { objective: '   ' });
    expect(empty.body.code).toBe(ErrorCode.GOAL_OBJECTIVE_EMPTY);

    const tooLong = await call<GoalQueueResponse>('POST', root, {
      objective: 'x'.repeat(MAX_GOAL_QUEUE_OBJECTIVE_LENGTH + 1),
    });
    expect(tooLong.body.code).toBe(ErrorCode.GOAL_OBJECTIVE_TOO_LONG);

    const unknown = await call<GoalQueueResponse>('DELETE', `${root}/does-not-exist`);
    expect(unknown.body.code).toBe(ErrorCode.GOAL_NOT_FOUND);

    const badDirection = await call<GoalQueueResponse>('POST', `${root}/does-not-exist:move`, {
      direction: 'sideways',
    });
    expect(badDirection.body.code).toBe(ErrorCode.VALIDATION_FAILED);

    const unknownKey = await call<GoalQueueResponse>('POST', root, {
      objective: 'ok',
      extra: true,
    });
    expect(unknownKey.body.code).toBe(ErrorCode.VALIDATION_FAILED);

    expect((await call<GoalQueueResponse>('GET', root)).body.data.goals).toEqual([]);
  });

  it('puts a dequeued goal back at the head without duplicating it', async () => {
    const sessionId = await createSession();
    const root = `/api/v1/sessions/${sessionId}/goal-queue`;

    const first = await call<GoalQueueResponse>('POST', root, { objective: 'first' });
    const head = first.body.data.goals[0]!;
    await call<GoalQueueResponse>('POST', root, { objective: 'second' });
    await call<GoalQueueResponse>('DELETE', `${root}/${head.id}`);
    expect(
      (await call<GoalQueueResponse>('GET', root)).body.data.goals.map((goal) => goal.objective),
    ).toEqual(['second']);

    const restored = await call<GoalQueueResponse>('POST', `${root}:restore`, {
      id: head.id,
      objective: head.objective,
      created_at: head.created_at,
      updated_at: head.updated_at,
    });
    expect(restored.body.code).toBe(0);
    expect(restored.body.data.goals.map((goal) => goal.objective)).toEqual(['first', 'second']);

    const again = await call<GoalQueueResponse>('POST', `${root}:restore`, {
      id: head.id,
      objective: head.objective,
      created_at: head.created_at,
      updated_at: head.updated_at,
    });
    expect(again.body.data.goals).toHaveLength(2);

    const badBody = await call<GoalQueueResponse>('POST', `${root}:restore`, {
      id: head.id,
      objective: head.objective,
    });
    expect(badBody.body.code).toBe(ErrorCode.VALIDATION_FAILED);

    const blank = await call<GoalQueueResponse>('POST', `${root}:restore`, {
      id: 'blank',
      objective: '   ',
      created_at: head.created_at,
      updated_at: head.updated_at,
    });
    expect(blank.body.code).toBe(ErrorCode.GOAL_OBJECTIVE_EMPTY);

    const overLong = await call<GoalQueueResponse>('POST', `${root}:restore`, {
      id: 'long',
      objective: 'x'.repeat(MAX_GOAL_QUEUE_OBJECTIVE_LENGTH + 1),
      created_at: head.created_at,
      updated_at: head.updated_at,
    });
    expect(overLong.body.code).toBe(ErrorCode.GOAL_OBJECTIVE_TOO_LONG);
    expect(
      (await call<GoalQueueResponse>('GET', root)).body.data.goals.map((goal) => goal.objective),
    ).toEqual(['first', 'second']);
  });

  it('reports an unknown session instead of inventing a queue', async () => {
    const res = await call<GoalQueueResponse>('GET', '/api/v1/sessions/does-not-exist/goal-queue');
    expect(res.body.code).toBe(ErrorCode.SESSION_NOT_FOUND);
  });
});
