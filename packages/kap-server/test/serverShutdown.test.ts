import { readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  IFileSystemStorageService,
  ISessionExportService,
  ISessionManager,
  ProjectFsService,
} from '@moonshot-ai/agent-core-v2';
import { ISessionLockService } from '@moonshot-ai/agent-core-v2/persistence/interface/sessionLock';
import { AGENT_WIRE_RECORD_KEY } from '@moonshot-ai/agent-core-v2/wire/record';
import { deferred } from '@moonshot-ai/testkit/fixtures';
import { agent, bash, held, say } from '@moonshot-ai/testkit/model';
import { kapFixtures, type KapFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, onTestFinished, test as base, vi } from 'vitest';

import { listLiveServerInstances } from '../src/instanceRegistry';
import { type RunningServer, startServer } from '../src/start';
import { PRODUCT_DEFAULT_READ_MODEL } from './helpers/readModel';

const test = base.extend<KapFixtures<RunningServer>>(kapFixtures({
  startServer,
  env: PRODUCT_DEFAULT_READ_MODEL,
  config: { extra: { task: { kill_grace_period_ms: 20_000 } } },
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

test.skipIf(process.platform === 'win32')('closing the server lets a background command finish its cleanup within the grace period', async ({ kap, model }) => {
  const inWorkspace = (name: string) => readFile(join(kap.home.workspace, name), 'utf8');
  const command = `trap 'trap "" TERM; sleep 3; echo done > cleanup; exit 0' TERM; echo up > started; while true; do sleep 0.1; done`;
  model.script(bash({ command, run_in_background: true, description: 'Serve requests' }), say('Started.'));
  const session = await kap.createSession();
  await kap.prompt(session.id, 'Start the server.', { permissionMode: 'yolo' });
  await vi.waitFor(async () => {
    expect(await inWorkspace('started')).toBe('up\n');
    expect((await kap.session(session.id)).last_turn_outcome).toBe('completed');
  });

  await kap.server.close();

  expect(await inWorkspace('cleanup')).toBe('done\n');
});

test('after a restart the model reads that a background subagent stopped because the session closed', async ({ kap, model }) => {
  model.script(agent({ prompt: 'Look around.', description: 'explorer', run_in_background: true }), say('Started.'));
  model.lane('subagent').script(held('thinking', say('Found it.')));
  const session = await kap.createSession();
  await kap.prompt(session.id, 'Explore the project.', { permissionMode: 'yolo' });
  await model.hold('thinking').reached();
  await vi.waitFor(async () => {
    expect((await kap.session(session.id)).last_turn_outcome).toBe('completed');
  });

  await kap.restart();
  model.script(say('It was stopped.'));
  await kap.prompt(session.id, 'What did it find?');
  expect((await kap.waitIdle(session.id)).last_turn_outcome).toBe('completed');
  const seen = model.requests('main').at(-1)!.view.messages.map((message) => message.text).join('\n');
  expect(seen).toContain('explorer was stopped. Reason: Session closed');
});

test('aborts an in-flight session :wait and finishes server.close() promptly with an error envelope', async ({ kap, model }) => {
  model.script(held('reply', say('done')));
  const session = await kap.createSession();
  await kap.prompt(session.id, 'hold this turn');
  await model.hold('reply').reached();

  const waitParked = deferred();
  const sessionManager = kap.server.core.accessor.get(ISessionManager);
  const originalOnWillDelete = sessionManager.onWillDeleteSession?.bind(sessionManager);
  expect(originalOnWillDelete).toBeDefined();
  vi.spyOn(sessionManager, 'onWillDeleteSession').mockImplementation((listener) => {
    waitParked.resolve();
    return originalOnWillDelete!(listener);
  });

  const pendingWait = fetch(`http://127.0.0.1:${kap.server.port}/api/v1/sessions/${session.id}:wait`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${kap.server.authTokenService.getToken()}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ timeout_ms: 60_000 }),
  });

  await waitParked.promise;

  const closing = kap.server.close();
  const res = await pendingWait;
  await closing;

  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({
    code: 50001,
    msg: 'Server is shutting down',
    data: null,
  });
});

test('ends an active workspace fs:suggest NDJSON stream and finishes server.close() promptly', async ({ kap }) => {
  const createdRes = await fetch(`http://127.0.0.1:${kap.server.port}/api/v1/workspaces`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${kap.server.authTokenService.getToken()}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ root: kap.home.workspace }),
  });
  const created = (await createdRes.json()) as { code: number; data: { id: string } };
  expect(created.code).toBe(0);

  let streamSignal: AbortSignal | undefined;
  const streamStarted = deferred();
  const streamSpy = vi.spyOn(ProjectFsService.prototype, 'suggestStream').mockImplementation(
    async function* (_request, signal) {
      streamSignal = signal;
      yield {
        phase: 'preview' as const,
        response: {
          items: [{ path: 'alpha.ts', name: 'alpha.ts', kind: 'file' as const, score: 1, match_positions: [0] }],
          truncated: true,
        },
      };
      streamStarted.resolve();
      await new Promise<void>((resolve) => {
        if (signal?.aborted === true) {
          resolve();
          return;
        }
        signal?.addEventListener('abort', () => resolve(), { once: true });
      });
    },
  );
  onTestFinished(() => streamSpy.mockRestore());

  const response = await fetch(`http://127.0.0.1:${kap.server.port}/api/v1/workspace/fs:suggest`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${kap.server.authTokenService.getToken()}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ workspace: created.data.id, query: 'alpha', stream: true }),
  });
  await streamStarted.promise;

  const closing = kap.server.close();
  const bodyText = await response.text();
  await closing;

  expect(streamSignal?.aborted).toBe(true);
  const events = bodyText.trim().split('\n').map((line) => JSON.parse(line) as { code: number; data: { phase: string } });
  expect(events[0]?.code).toBe(0);
  expect(events[0]?.data.phase).toBe('preview');
});

test('aborts an in-flight session export, cleans up its temp dir, and returns HTTP 500 JSON on server.close()', async ({ kap }) => {
  const session = await kap.createSession();
  const exportService = kap.server.core.accessor.get(ISessionExportService);
  let exportSignal: AbortSignal | undefined;
  const exportStarted = deferred();
  vi.spyOn(exportService, 'export').mockImplementation(async (_request, options) => {
    exportSignal = options?.signal;
    exportStarted.resolve();
    return new Promise<never>((_resolve, reject) => {
      options?.signal?.addEventListener(
        'abort',
        () => reject(options.signal?.reason instanceof Error ? options.signal.reason : new Error('aborted')),
        { once: true },
      );
    });
  });

  const pendingExport = fetch(`http://127.0.0.1:${kap.server.port}/api/v1/sessions/${session.id}/export`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${kap.server.authTokenService.getToken()}`,
      'content-type': 'application/json',
    },
    body: '{}',
  });
  await exportStarted.promise;

  const closing = kap.server.close();
  const res = await pendingExport;
  await closing;

  expect(exportSignal?.aborted).toBe(true);
  expect(res.status).toBe(500);
  expect(await res.json()).toMatchObject({
    code: 50001,
    msg: 'Server is shutting down',
    data: null,
  });
  const prefix = `kimi-session-export-${session.id.replaceAll(/[^A-Za-z0-9_-]/g, '_').slice(0, 48)}-`;
  const leftovers = (await readdir(tmpdir())).filter((name) => name.startsWith(prefix));
  expect(leftovers).toEqual([]);
});
