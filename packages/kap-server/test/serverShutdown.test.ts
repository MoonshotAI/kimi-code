import { IFileSystemStorageService } from '@moonshot-ai/agent-core-v2';
import { ISessionLockService } from '@moonshot-ai/agent-core-v2/persistence/interface/sessionLock';
import { AGENT_WIRE_RECORD_KEY } from '@moonshot-ai/agent-core-v2/wire/record';
import { deferred } from '@moonshot-ai/testkit/fixtures';
import { held, say } from '@moonshot-ai/testkit/model';
import { kapFixtures, type KapFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, onTestFinished, test as base, vi } from 'vitest';

import { listLiveServerInstances } from '../src/instanceRegistry';
import { type RunningServer, startServer } from '../src/start';
import { PRODUCT_DEFAULT_READ_MODEL } from './helpers/readModel';

const test = base.extend<KapFixtures<RunningServer>>(kapFixtures({
  startServer,
  env: PRODUCT_DEFAULT_READ_MODEL,
  serverOptions: { skipInstanceRegistry: false },
}));

test('a newer version may stop an idle server, but not one that runs a turn or has a client connected', async ({ kap, model }) => {
  const stopIfIdle = () => kap.rest.post('/api/v1/shutdown?if_idle=true');
  const running = async () => (await listLiveServerInstances(kap.home.dataDir)).length;
  model.script(held('reply', say('done')));
  const session = await kap.createSession();
  await kap.prompt(session.id, 'work on it');
  await model.hold('reply').reached();
  expect(await stopIfIdle()).toEqual({ ok: false });

  model.hold('reply').release();
  expect((await kap.waitIdle(session.id)).last_turn_outcome).toBe('completed');
  const socket = await kap.connect();
  expect(await stopIfIdle()).toEqual({ ok: false });
  expect((await kap.session(session.id)).activity).toBe('idle');
  expect(await running()).toBe(1);

  await socket.close();
  await vi.waitFor(async () => {
    expect(await stopIfIdle()).toEqual({ ok: true });
  });
  await vi.waitFor(async () => {
    expect(await running()).toBe(0);
  });
  await expect(kap.session(session.id)).rejects.toThrow('fetch failed');
});

test('stops at once when asked without a condition, even while a turn is running', async ({ kap, model }) => {
  model.script(held('reply', say('never finished')));
  const session = await kap.createSession();
  await kap.prompt(session.id, 'work on it');
  await model.hold('reply').reached();

  expect(await kap.rest.post('/api/v1/shutdown')).toEqual({ ok: true });
  await vi.waitFor(async () => {
    expect(await listLiveServerInstances(kap.home.dataDir)).toEqual([]);
  });
  await expect(kap.session(session.id)).rejects.toThrow('fetch failed');
});

test('leaves a session writable for the next server in the same process when it closes in the middle of saving a turn', async ({ kap, model }) => {
  model.lane('main').script(say('First reply.'), say('Second reply.'));
  const session = await kap.createSession();
  const { accessor } = kap.server.core;
  const storage = accessor.get(IFileSystemStorageService);
  const locks = accessor.get(ISessionLockService);
  const append = storage.append.bind(storage);
  const saving = deferred();
  const disk = deferred();
  vi.spyOn(storage, 'append').mockImplementation(async (scope, key, data, options) => {
    if (key === AGENT_WIRE_RECORD_KEY) {
      saving.resolve();
      await disk.promise;
    }
    await append(scope, key, data, options);
  });
  await kap.prompt(session.id, 'First question.');
  await saving.promise;
  await vi.waitFor(() => {
    expect(model.requests('main')).toHaveLength(1);
  });

  const restarted = kap.restart();
  await vi.waitFor(() => {
    expect(locks.held(session.id)).toBe(false);
  });
  disk.resolve();
  await restarted;

  await kap.prompt(session.id, 'Second question.');
  expect((await kap.waitIdle(session.id)).last_turn_outcome).toBe('completed');
});

test('a turn whose end cannot be saved leaves no unhandled rejection behind, and closing the server still works', async ({ kap, model }) => {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown): void => {
    unhandled.push(reason);
  };
  process.on('unhandledRejection', onUnhandled);
  onTestFinished(() => {
    process.off('unhandledRejection', onUnhandled);
  });
  const reported = vi.spyOn(console, 'error').mockImplementation(() => {});
  const diskFull = new Error('no space left on device');
  const storage = kap.server.core.accessor.get(IFileSystemStorageService);
  const append = storage.append.bind(storage);
  vi.spyOn(storage, 'append').mockImplementation(async (scope, key, data, options) => {
    if (key === AGENT_WIRE_RECORD_KEY && new TextDecoder().decode(data).includes('"turn.ended"')) throw diskFull;
    await append(scope, key, data, options);
  });
  model.script(say('Answered.'));
  const session = await kap.createSession();
  await kap.prompt(session.id, 'Answer me.');
  await vi.waitFor(() => {
    expect(reported).toHaveBeenCalledWith('[unexpected]', diskFull);
  });

  await kap.server.close();
  expect(unhandled).toEqual([]);
});
