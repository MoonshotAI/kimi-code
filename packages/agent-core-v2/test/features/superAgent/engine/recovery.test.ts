import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { SuperAgentEngine } from '#/features/superAgent/engine/engine';
import { createInitialState } from '#/features/superAgent/store/state';
import {
  SUPERAGENT_CORRUPT_HEALTH_KEY,
  SUPERAGENT_CORRUPT_STATE_PREFIX,
  SUPERAGENT_STATE_FILE,
  createSuperAgentStore,
  type SuperAgentStore,
} from '#/features/superAgent/store/store';

import {
  FakeClock,
  FakeIds,
  FakeSessions,
  FakeSources,
  WORKSPACE,
  makePolicy,
  makeTrigger,
  sourceDefinition,
} from './fakes';

const dirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'superagent-recovery-'));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function newEngine(store: SuperAgentStore, sessions: FakeSessions = new FakeSessions()) {
  return new SuperAgentEngine({
    workspaceId: WORKSPACE,
    store,
    sessions,
    sources: new FakeSources([sourceDefinition()]),
    clock: new FakeClock(),
    ids: new FakeIds(),
    policy: makePolicy(),
  });
}

describe('superagent engine corrupt state recovery', () => {
  it('rebuilds the engine state from the journal after state.json is corrupted', async () => {
    const dir = await tempDir();
    const store = createSuperAgentStore({ dir });
    const first = newEngine(store);
    await first.start();
    const intake = await first.intake(makeTrigger());
    expect(intake.outcome).toBe('accepted');
    const ticketId = intake.ticketId as string;
    await first.stop();
    await store.close();

    await writeFile(join(dir, SUPERAGENT_STATE_FILE), '{"schemaVersion":1,');

    const reopened = createSuperAgentStore({ dir });
    const sessions = new FakeSessions();
    const engine = newEngine(reopened, sessions);
    await engine.start();

    expect(engine.snapshot().tickets[ticketId]?.title).toBe('please fix the parser');
    expect(engine.snapshot().health[SUPERAGENT_CORRUPT_HEALTH_KEY]?.state).toBe('error');
    const names = await readdir(dir);
    expect(names.some((name) => name.startsWith(SUPERAGENT_CORRUPT_STATE_PREFIX))).toBe(true);

    await engine.drainEffects(1_000);
    expect(sessions.submits).toHaveLength(1);
    await engine.stop();
    await reopened.close();
  });

  it('starts from an empty state when the corrupt file holds a malformed ticket', async () => {
    const dir = await tempDir();
    const malformed = {
      ...createInitialState(),
      tickets: {
        ticket_1: {
          id: 'ticket_1',
          title: 'please fix the parser',
          scope: 'issue#1',
          mandate: {},
          createdAt: 1,
          updatedAt: 1,
          subscriptions: 'issue#1',
        },
      },
    };
    await writeFile(join(dir, SUPERAGENT_STATE_FILE), JSON.stringify(malformed));

    const store = createSuperAgentStore({ dir });
    const engine = newEngine(store);
    await engine.start();

    expect(engine.snapshot().tickets).toEqual({});
    expect(engine.snapshot().health[SUPERAGENT_CORRUPT_HEALTH_KEY]?.state).toBe('error');
    expect((await engine.intake(makeTrigger())).outcome).toBe('accepted');
    const names = await readdir(dir);
    expect(names.some((name) => name.startsWith(SUPERAGENT_CORRUPT_STATE_PREFIX))).toBe(true);

    await engine.stop();
    await store.close();
  });
});
