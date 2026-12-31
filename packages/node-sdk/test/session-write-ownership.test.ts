import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { useFileWatching } from '@moonshot-ai/testkit/vitest/preset';
import {
  getLiveSessionById,
  IAppendLogStore,
  IFileSystemStorageService,
  ISessionContext,
  ISessionInstructionsProvider,
  ISessionLockService,
  ISessionManager,
  ISessionPermissionModeCoordinator,
} from '@moonshot-ai/agent-core-v2';
import { resetUnexpectedErrorHandler, setUnexpectedErrorHandler } from '@moonshot-ai/agent-core-v2/_base/errors/unexpectedError';
import { AGENT_WIRE_RECORD_KEY } from '@moonshot-ai/agent-core-v2/wire/record';
import { createGitRepository, createTestHome, slashPathOf } from '@moonshot-ai/testkit/fixtures';
import { createFakeModel, say } from '@moonshot-ai/testkit/model';
import { expect, it, onTestFinished, vi } from 'vitest';

import { ErrorCodes, KimiHarness, SDKRpcClientV2, type Session } from '#/index';

import { TEST_IDENTITY } from './test-identity';

useFileWatching();

async function clients() {
  const home = await createTestHome('session-writers');
  onTestFinished(() => home.remove());
  const workDir = await createGitRepository(home.workspace, {
    files: { 'AGENTS.md': 'Project instructions.\n' },
  });
  const globalFile = join(home.dataDir, 'AGENTS.md');
  await writeFile(globalFile, 'Global instructions v1.\n');
  const model = createFakeModel({ checkPromptCache: true, reportCachedTokens: true });
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(model.fetch);
  onTestFinished(async () => {
    fetch.mockRestore();
    await model.close();
  });
  async function connect() {
    const rpc = new SDKRpcClientV2({ homeDir: home.dataDir, identity: TEST_IDENTITY });
    const harness = new KimiHarness(rpc, {
      identity: rpc.identity,
      homeDir: rpc.homeDir,
      configPath: rpc.configPath,
      auth: rpc.auth,
      telemetry: rpc.telemetry,
      ensureConfigFile: () => rpc.ensureConfigFile(),
      onClose: () => rpc.close(),
    });
    onTestFinished(() => harness.close());
    await harness.setConfig({ ...{
      providers: { local: { type: 'kimi', baseUrl: 'https://model.example.test/v1', apiKey: 'sk-test' } },
      models: {
        original: { provider: 'local', model: 'original', maxContextSize: 262144 },
        selected: { provider: 'local', model: 'selected', maxContextSize: 262144 },
      },
      defaultModel: 'original',
    }, promptPrediction: { enabled: false } });
    return { rpc, harness };
  }
  const { rpc, harness: owner } = await connect();
  const { harness: observer, rpc: reader } = await connect();
  const a = await owner.createSession({ workDir });
  const lease = rpc.engineAccessor.get(ISessionLockService).lease(a.id);
  onTestFinished(() => lease.release());
  async function closeOwner() {
    await a.close();
    lease.release();
  }
  return { owner, a, observer, reader, connect, model, globalFile, rpc, lease, closeOwner };
}

function mainScope(client: SDKRpcClientV2, sessionId: string) {
  const live = getLiveSessionById(client.engineAccessor, sessionId)!;
  const scope = live.accessor.get(ISessionContext).scope('agents/main');
  const storage = client.engineAccessor.get(IFileSystemStorageService);
  return {
    async read() {
      const bytes = await storage.read(scope, AGENT_WIRE_RECORD_KEY);
      return new TextDecoder().decode(bytes).trim().split('\n');
    },
    async replace(lines: string[]) {
      await storage.write(scope, AGENT_WIRE_RECORD_KEY, new TextEncoder().encode(lines.join('\n') + '\n'));
    },
  };
}

async function prompt(session: Session, message: string): Promise<void> {
  const ended = Promise.withResolvers<void>();
  const off = session.onEvent((event) => {
    if (event.type === 'turn.ended') ended.resolve();
  });
  try {
    await session.prompt(message);
    await ended.promise;
  } finally {
    off();
  }
}

function holdFirstBinding(rpc: SDKRpcClientV2) {
  const storage = rpc.engineAccessor.get(IFileSystemStorageService);
  const append = storage.append.bind(storage);
  const reached = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const spy = vi.spyOn(storage, 'append').mockImplementation(async (scope, key, data, options) => {
    if (key === AGENT_WIRE_RECORD_KEY && Buffer.from(data).includes('"profile.bind"')) {
      reached.resolve();
      await release.promise;
    }
    await append(scope, key, data, options);
  });
  onTestFinished(() => {
    release.resolve();
    spy.mockRestore();
  });
  return { reached: reached.promise, release: release.resolve };
}

it('continues both turns after opening a session before its first journal record', async () => {
  const { a, observer, model, closeOwner } = await clients();
  const b = await observer.resumeSession({ id: a.id });
  await expect(b.prompt('blocked')).rejects.toMatchObject({ code: ErrorCodes.SESSION_OCCUPIED });
  model.lane('main').script(say('First reply.'), say('Second reply.'));
  await prompt(a, 'First question.');
  await closeOwner();
  await prompt(b, 'Second question.');
  const requests = model.requests('main');
  expect(requests).toHaveLength(2);
  expect(requests[1]!.texts('user')).toContain('First question.');
  expect(requests[1]!.texts('assistant')).toContain('First reply.');
  expect(requests[1]!.texts('user')).toContain('Second question.');
  model.verify();
});

it('sends after taking over a session it opened while the other client held it', async () => {
  const { a, observer, model, closeOwner } = await clients();
  const b = await observer.resumeSession({ id: a.id });
  await expect(b.prompt('blocked')).rejects.toMatchObject({ code: ErrorCodes.SESSION_OCCUPIED });
  model.lane('main').script(say('First reply.'), say('Second reply.'));
  await prompt(a, 'First question.');
  await closeOwner();
  expect(await b.takeOverLock()).toMatchObject({ status: 'accepted' });
  await prompt(b, 'Second question.');
  const requests = model.requests('main');
  expect(requests).toHaveLength(2);
  expect(requests[1]!.texts('user')).toContain('First question.');
  expect(requests[1]!.texts('user')).toContain('Second question.');
  model.verify();
});

it('lets the client that handed a session over take it back and send', async () => {
  const { a, observer, model, rpc } = await clients();
  model.lane('main').script(say('First reply.'), say('Second reply.'), say('Third reply.'));
  await prompt(a, 'First question.');
  const b = await observer.resumeSession({ id: a.id });
  expect(await b.takeOverLock()).toMatchObject({ status: 'accepted' });
  await prompt(b, 'Second question.');
  await b.close();
  await expect(a.prompt('blocked')).rejects.toMatchObject({ code: ErrorCodes.SESSION_OCCUPIED });
  expect(await a.takeOverLock()).toMatchObject({ status: 'accepted' });
  await prompt(a, 'Third question.');
  expect(rpc.engineAccessor.get(ISessionLockService).held(a.id)).toBe(true);
  expect(model.requests('main')[2]!.texts('user')).toEqual(expect.arrayContaining(['First question.', 'Second question.', 'Third question.']));
  model.verify();
});

function isAgentsMdPathUpdate(text: string, file: string): boolean {
  return (
    text.includes('AGENTS.md file(s) may have changed. Read them for the latest instructions:') &&
    text.includes(`- ${slashPathOf(file)}`)
  );
}

async function released(client: SDKRpcClientV2, sessionId: string): Promise<void> {
  const locks = client.engineAccessor.get(ISessionLockService);
  await vi.waitFor(() => {
    locks.release(sessionId);
    expect(locks.held(sessionId)).toBe(false);
  });
}

async function takeOverWhileAThirdClientTries(resume?: () => Promise<never>) {
  const { a, observer, rpc, reader, connect, model, lease } = await clients();
  model.script(say('First reply.'), say('Second reply.'));
  await prompt(a, 'First question.');
  lease.release();
  await released(rpc, a.id);
  const b = await observer.resumeSession({ id: a.id });
  await released(reader, a.id);
  await prompt(a, 'Second question.');
  await released(rpc, a.id);
  const locks = (await connect()).rpc.engineAccessor.get(ISessionLockService);
  const manager = reader.engineAccessor.get(ISessionManager);
  const original = manager.resume.bind(manager);
  const taken: boolean[] = [];
  const spy = vi.spyOn(manager, 'resume').mockImplementation(async (id, options) => {
    taken.push(locks.tryHold(id));
    return resume === undefined ? original(id, options) : resume();
  });
  onTestFinished(() => spy.mockRestore());
  return { b, id: a.id, locks, taken, model };
}

it('keeps the lock while it reads a taken-over session again', async () => {
  const { b, taken, model } = await takeOverWhileAThirdClientTries();
  expect(await b.takeOverLock()).toMatchObject({ status: 'accepted' });
  model.script(say('Third reply.'));
  await prompt(b, 'Third question.');
  expect(taken.length).toBeGreaterThan(0);
  expect(taken).not.toContain(true);
  expect(model.requests('main')[2]!.texts('user')).toEqual(expect.arrayContaining(['First question.', 'Second question.', 'Third question.']));
  model.verify();
});

it('frees the lock when reading a taken-over session again fails', async () => {
  const { b, id, locks, taken, model } = await takeOverWhileAThirdClientTries(async () => {
    throw new Error('unreadable');
  });
  // The session is read again by the takeover itself when it was opened read-only, and by the next prompt otherwise.
  await expect(b.takeOverLock().then((taken) => {
    expect(taken).toMatchObject({ status: 'accepted' });
    return b.prompt('Third question.');
  })).rejects.toThrow('unreadable');
  expect(model.requests('main')).toHaveLength(2);
  model.verify();
  expect(taken.length).toBeGreaterThan(0);
  expect(taken).not.toContain(true);
  expect(locks.tryHold(id)).toBe(true);
});

it.each(['reload', 'move', 'passive close'] as const)(
  'keeps the first committed prefix and reports just the real instruction change after %s',
  async (scenario) => {
    const { a, owner, observer, connect, globalFile, model, rpc, closeOwner } = await clients();
    const binding = holdFirstBinding(rpc);
    model.lane('main').script(say('First reply.'), say('Second reply.'));
    await Promise.all([prompt(a, 'First question.'), binding.reached]);
    await writeFile(globalFile, 'Global instructions v2.\n');
    const b = await observer.resumeSession({ id: a.id });
    binding.release();
    const cwd = scenario === 'move'
      ? (await owner.createWorktree({ cwd: a.workDir, name: 'move-session' })).cwd
      : a.workDir;
    if (scenario === 'move') await a.moveSession(cwd);
    await closeOwner();
    if (scenario === 'passive close') await b.close();
    const next = scenario === 'passive close'
      ? await (await connect()).harness.resumeSession({ id: a.id })
      : b;
    await prompt(next, 'Continue.');
    expect(next.workDir).toBe(cwd);
    const requests = model.requests('main');
    expect(requests).toHaveLength(2);
    expect(requests[0]!.texts('system').join('')).not.toContain('Global instructions v1.');
    expect(requests[1]!.texts('system')).toEqual(requests[0]!.texts('system'));
    const user = requests[1]!.texts('user');
    expect(user.filter((text) => text.includes('has moved from'))).toHaveLength(scenario === 'move' ? 1 : 0);
    expect(user.filter((text) => isAgentsMdPathUpdate(text, globalFile))).toHaveLength(1);
    expect(user.join('\n')).not.toContain('Global instructions v2.');
    expect(user.join('\n')).not.toContain('AGENTS.md (deleted)');
    expect(requests[1]!.texts('assistant')).toContain('First reply.');
    model.verify();
  },
);

it('retains the model selected after the writer releases a stale session, even on immediate close', async () => {
  const { a, observer, connect, model, rpc, globalFile, closeOwner } = await clients();
  const binding = holdFirstBinding(rpc);
  model.lane('main').script(say('First reply.'), say('Second reply.'));
  await Promise.all([prompt(a, 'First question.'), binding.reached]);
  await writeFile(globalFile, 'Global instructions v2.\n');
  const b = await observer.resumeSession({ id: a.id });
  binding.release();
  await closeOwner();
  await b.setModel('selected');
  await b.close();
  const c = await (await connect()).harness.resumeSession({ id: a.id });
  expect((await c.getStatus()).model).toBe('selected');
  await prompt(c, 'Continue.');
  const requests = model.requests('main');
  expect(requests).toHaveLength(2);
  expect(requests[1]!.view.model).toBe('selected');
  expect(requests[1]!.texts('system')).toEqual(requests[0]!.texts('system'));
  model.verify();
});

it('rebuilds the first binding after a reader becomes the writer and discloses latest AGENTS.md via reminder', async () => {
  const { a, observer, model, globalFile, closeOwner } = await clients();
  const b = await observer.resumeSession({ id: a.id });
  await writeFile(globalFile, 'Latest instructions.\n');
  await closeOwner();
  model.lane('main').script(say('Reply.'));
  await prompt(b, 'Start.');
  expect(model.requests('main')[0]!.texts('system').join('')).not.toContain('Latest instructions.');
  expect(model.requests('main')[0]!.texts('user').join('\n')).toContain('Latest instructions.');
  model.verify();
});

it('reports an occupied session before accepting an edit and never applies the rejected edit on close', async () => {
  const { a, observer, connect, reader, model, closeOwner } = await clients();
  const b = await observer.resumeSession({ id: a.id });
  const before = await b.getStatus();
  const occupied = { code: ErrorCodes.SESSION_OCCUPIED };
  await expect(b.setModel('selected')).rejects.toMatchObject(occupied);
  await expect(b.setPermission('yolo')).rejects.toMatchObject(occupied);
  await expect(b.setThinking('off')).rejects.toMatchObject(occupied);
  await expect(b.importContext('Uncommitted.', 'test')).rejects.toMatchObject(occupied);
  const live = getLiveSessionById(reader.engineAccessor, a.id)!;
  expect(() => live.accessor.get(ISessionPermissionModeCoordinator).broadcast('yolo')).toThrow(
    expect.objectContaining(occupied),
  );
  expect(await b.getStatus()).toMatchObject({ model: before.model, permission: before.permission });
  await b.close();
  model.lane('main').script(say('Reply.'));
  await prompt(a, 'Start.');
  await closeOwner();
  const c = await (await connect()).harness.resumeSession({ id: a.id });
  expect(await c.getStatus()).toMatchObject({ model: 'original', permission: before.permission });
  expect(JSON.stringify(await c.getContext())).not.toContain('Uncommitted.');
  model.verify();
});

it('persists each accepted change once before returning and retains it across another writer', async () => {
  const { a, observer, connect, reader, model, closeOwner } = await clients();
  const b = await observer.resumeSession({ id: a.id });
  model.lane('main').script(say('First reply.'), say('Second reply.'));
  await prompt(a, 'Start.');
  await closeOwner();
  await b.setModel('selected');
  const lines = await mainScope(reader, a.id).read();
  const records = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
  expect(records.filter((event) => event['type'] === 'config.update' && event['modelAlias'] === 'selected')).toHaveLength(1);
  await b.setPermission('auto');
  await b.importContext('Keep this note.', 'test');
  await b.close();
  const c = await (await connect()).harness.resumeSession({ id: a.id });
  expect(await c.getStatus()).toMatchObject({ model: 'selected', permission: 'auto' });
  await prompt(c, 'Continue.');
  const next = model.requests('main')[1]!;
  expect(next.view.model).toBe('selected');
  expect(next.texts('user').filter((text) => text.includes('Keep this note.'))).toHaveLength(1);
  model.verify();
});

it('discloses a changed global AGENTS.md exactly once across resume and subsequent turns', async () => {
  const { a, observer, connect, model, globalFile, closeOwner } = await clients();
  model.lane('main').script(say('First.'), say('Second.'), say('Third.'));
  await prompt(a, 'Start.');
  await closeOwner();
  await writeFile(globalFile, 'Updated instructions.\n');

  const b = await observer.resumeSession({ id: a.id });
  await prompt(b, 'Continue.');
  await b.close();

  const c = await (await connect()).harness.resumeSession({ id: a.id });
  await prompt(c, 'Finish.');

  const requests = model.requests('main');
  expect(requests).toHaveLength(3);
  const updatedCounts = requests.map(
    (request) => request.texts('user').filter((text) => isAgentsMdPathUpdate(text, globalFile)).length,
  );
  expect(updatedCounts).toEqual([0, 1, 1]);
  for (const request of requests) {
    expect(request.texts('user').join('\n')).not.toContain('Updated instructions.');
  }
  const initialCounts = requests.map(
    (request) =>
      request.texts('user').join('\n').split('Global instructions v1.').length - 1,
  );
  expect(initialCounts).toEqual([1, 1, 1]);
  model.verify();
});

it('recovers a journal cut before reminder delivery and discloses a later change without loss or duplication', async () => {
  const { a, rpc, observer, connect, reader, model, globalFile, closeOwner } = await clients();
  await a.getStatus();
  await rpc.engineAccessor.get(IAppendLogStore).flush();
  const journal = mainScope(rpc, a.id);
  model.lane('main').script(say('First.'), say('Second.'), say('After cut.'), say('After later edit.'));
  await prompt(a, 'Start.');
  await rpc.engineAccessor.get(IAppendLogStore).flush();
  const afterFirstLines = await journal.read();
  const instructions = getLiveSessionById(rpc.engineAccessor, a.id)!.accessor.get(ISessionInstructionsProvider);
  const watched = new Promise<void>((resolve) => {
    const sub = instructions.onDidChange(() => {
      sub.dispose();
      resolve();
    });
  });
  await writeFile(globalFile, 'Updated instructions.\n');
  await watched;
  await prompt(a, 'Second.');

  await closeOwner();
  await journal.replace(afterFirstLines);
  model.expectCacheBreak('journal cut rewinds history', { at: 'history' });

  const b = await observer.resumeSession({ id: a.id });
  await prompt(b, 'Continue.');
  await reader.engineAccessor.get(IAppendLogStore).flush();
  await b.close();
  await reader.engineAccessor.get(IAppendLogStore).flush();

  await writeFile(globalFile, 'Changed again.\n');
  const c = await (await connect()).harness.resumeSession({ id: a.id });
  await prompt(c, 'Finish.');

  const requests = model.requests('main');
  expect(requests).toHaveLength(4);
  const occurrences = (index: number, needle: string) =>
    requests[index]!.texts('user').join('\n').split(needle).length - 1;
  const pathUpdates = (index: number) =>
    requests[index]!.texts('user').filter((text) => isAgentsMdPathUpdate(text, globalFile)).length;
  expect(occurrences(0, 'Global instructions v1.')).toBe(1);
  expect(pathUpdates(0)).toBe(0);
  expect(pathUpdates(1)).toBe(1);
  expect(occurrences(1, 'Updated instructions.')).toBe(0);
  expect(pathUpdates(2)).toBe(1);
  expect(occurrences(2, 'Updated instructions.')).toBe(0);
  expect(occurrences(2, 'Changed again.')).toBe(0);
  expect(pathUpdates(3)).toBe(2);
  expect(occurrences(3, 'Changed again.')).toBe(0);
  expect(occurrences(3, 'Updated instructions.')).toBe(0);
  model.verify();
});

it('rejects a failed model save and records a subsequently confirmed selection just once', async () => {
  const { a, rpc, observer, closeOwner, model } = await clients();
  await a.getStatus();
  await rpc.engineAccessor.get(IAppendLogStore).flush();
  const journal = mainScope(rpc, a.id);
  const storage = rpc.engineAccessor.get(IFileSystemStorageService);
  const append = storage.append.bind(storage);
  const failure = new Error('model selection storage failure');
  const errors: unknown[] = [];
  const spy = vi.spyOn(storage, 'append').mockImplementation(async (scope, key, data, options) => {
    if (key === AGENT_WIRE_RECORD_KEY && Buffer.from(data).includes('"config.update"')) throw failure;
    await append(scope, key, data, options);
  });
  setUnexpectedErrorHandler((error) => errors.push(error));
  try {
    await expect(a.setModel('selected')).rejects.toThrow(failure.message);
    expect((await journal.read()).some((line) => line.includes('"config.update"'))).toBe(false);
  } finally {
    resetUnexpectedErrorHandler();
    spy.mockRestore();
  }
  expect(errors).toEqual([failure]);
  await a.setModel('selected');
  const lines = await journal.read();
  expect(lines.filter((line) => line.includes('"config.update"') && line.includes('"selected"'))).toHaveLength(1);
  await closeOwner();
  const b = await observer.resumeSession({ id: a.id });
  expect((await b.getStatus()).model).toBe('selected');
  model.verify();
});

it('hands over a writable session via negotiated takeover and keeps the old client from writing while the new owner holds the lock', async () => {
  const { a, owner, observer, rpc, reader, closeOwner, model } = await clients();
  await a.getStatus();
  await rpc.engineAccessor.get(IAppendLogStore).flush();
  const journal = mainScope(rpc, a.id);
  const before = await journal.read();
  const b = await observer.resumeSession({ id: a.id });
  const taken = await b.takeOverLock();
  expect(taken.status).toBe('accepted');
  expect(rpc.engineAccessor.get(ISessionLockService).held(a.id)).toBe(false);
  expect(rpc.engineAccessor.get(ISessionLockService).tryHold(a.id)).toBe(false);
  expect(reader.engineAccessor.get(ISessionLockService).held(a.id)).toBe(true);
  const lease = reader.engineAccessor.get(ISessionLockService).lease(a.id);
  try {
    await expect(a.setModel('selected')).rejects.toMatchObject({ code: ErrorCodes.SESSION_OCCUPIED });
    await a.close();
    const aReopened = await owner.resumeSession({ id: a.id });
    await expect(aReopened.setModel('selected')).rejects.toMatchObject({ code: ErrorCodes.SESSION_OCCUPIED });
    await aReopened.close();
    expect(await journal.read()).toEqual(before);
  } finally {
    lease.release();
  }
  void closeOwner;
  model.verify();
});
