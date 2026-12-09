import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import {
  link,
  open as openFile,
  mkdir,
  cp,
  readdir,
  readFile,
  rename,
  rmdir,
  symlink,
  unlink,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import { createTestHome, deferred } from '@moonshot-ai/testkit/fixtures';
import { expect, it, onTestFinished, vi } from 'vitest';
import lockfile from 'proper-lockfile';
import { syncDir } from '@moonshot-ai/core/utils/fs';
import { serializeMarketTable } from '#/app/marketCards/marketCardData';
import type { MarketQuote, MarketSecurityBinding } from '#/app/marketCards/marketCard';
import type { Project } from '#/app/project/project';
import {
  FileMarketCardStore,
  MarketCardBusyError,
  type MarketCardTransaction,
} from '#/app/marketCards/fileMarketCardStore';

vi.mock('@moonshot-ai/core/utils/fs', async (original) => {
  const fs = await original<typeof import('@moonshot-ai/core/utils/fs')>();
  return { ...fs, syncDir: vi.fn(fs.syncDir) };
});
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>();
  return { ...fs, link: vi.fn(fs.link), open: vi.fn(fs.open), readFile: vi.fn(fs.readFile) };
});
const binding: MarketSecurityBinding = {
  securityCode: 'EX',
  marketTimezone: 'UTC',
  currency: 'USD',
  unit: 'share',
  adjustment: 'unadjusted',
  adapterId: 'adapter',
  dataSourceName: 'source',
  actualSource: 'feed',
};
const input = {
  securityCode: 'EX',
  adjustment: binding.adjustment,
  requestedDate: '2026-01-02',
  idempotencyKey: 'one',
};
async function setup() {
  const home = await createTestHome('market-store');
  onTestFinished(() => home.remove());
  const root = join(home.workspace, '行情 卡');
  await mkdir(root);
  let project: Project = {
    id: 'ws',
    root,
    additionalDirs: [],
    kind: 'managed',
    name: 'Market',
    createdAt: 0,
    lastOpenedAt: 0,
  };
  const projects = { get: async (id: string) => (id === project.id ? project : undefined) };
  const open = () => new FileMarketCardStore(projects, join(home.home, 'locks'));
  return {
    home,
    project,
    open,
    store: open(),
    update: (patch: Partial<Project>) => {
      project = { ...project, ...patch };
    },
  };
}

it('restores the same card and rejects a different request for its creation key', async () => {
  const { store, open } = await setup();
  const card = await store.create('ws', input, binding);
  expect(await open().list('ws')).toEqual([card]);
  expect(await open().get('ws', card.cardId)).toEqual(card);
  expect(await open().create('ws', { ...input, title: undefined }, binding)).toEqual(card);
  await expect(store.create('ws', { ...input, requestedDate: '2026-01-03' }, binding)).rejects.toThrow(/conflict/i);
});

it('serializes refresh across independent stores and recovers the abandoned run', async () => {
  const { store, open } = await setup();
  const { cardId } = await store.create('ws', input, binding);
  const other = open();
  const run = await store.withLock('ws', cardId, async (tx) => {
    const { run } = await tx.start({
      ...start(),
      idempotencyKey: 'refresh',
      queryParameters: {},
    });
    expect((await other.get('ws', cardId)).lastAttempt).toEqual(run);
    await expect(other.withLock('ws', cardId, async () => true)).rejects.toBeInstanceOf(MarketCardBusyError);
    return run;
  });
  await other.withLock('ws', cardId, (tx) =>
    tx.finish({
      runId: run.runId,
      finishedAt: new Date().toISOString(),
      state: 'interrupted',
      error: 'Stopped',
      queryParameters: {},
    })
  );
  expect(await store.getRun('ws', cardId, run.runId)).toMatchObject({ state: 'interrupted' });
});

function start() {
  return {
    runId: randomUUID(),
    startedAt: new Date().toISOString(),
    state: 'running' as const,
    idempotencyKey: 'query',
    requestedDate: input.requestedDate,
    queryParameters: {},
  };
}
const quote: MarketQuote = {
  securityCode: binding.securityCode,
  tradeDate: input.requestedDate,
  close: '12.30',
  currency: binding.currency,
  unit: binding.unit,
  adjustment: binding.adjustment,
  actualSource: binding.actualSource,
  finalized: true,
};
const table = { fileName: 'table.csv', mimeType: 'text/csv', bytes: serializeMarketTable(quote) };
const raw = { fileName: 'raw.csv', mimeType: 'text/csv', bytes: Buffer.from('code,close\nEX,12.30') };
const response = { fileName: 'response.txt', mimeType: 'text/plain', bytes: Buffer.from('ok') };
const artifacts = { table, raw, response };
function success(runId: string) {
  return {
    runId,
    state: 'success' as const,
    finishedAt: new Date().toISOString(),
    queryParameters: {},
    quote,
    artifacts,
  };
}
function interrupted(runId: string) {
  return {
    runId,
    state: 'interrupted' as const,
    finishedAt: new Date().toISOString(),
    queryParameters: {},
    error: 'Service stopped',
  };
}
async function seeded() {
  const fixture = await setup();
  const { cardId } = await fixture.store.create('ws', input, binding);
  const dir = join(fixture.project.root, '.kimi', 'market-cards', cardId);
  return { ...fixture, cardId, dir };
}
it('preserves the original successful quote and evidence across an invalid refresh', async () => {
  const { store, cardId, open } = await seeded();
  const good = await store.withLock('ws', cardId, async (tx) =>
    tx.finish(success((await tx.start(start())).run.runId))
  );
  const next = await store.withLock('ws', cardId, async (tx) => {
    const { run } = await tx.start(start());
    return tx.finish({
      ...interrupted(run.runId),
      state: 'invalid',
      error: 'Currency mismatch',
      artifacts: { raw, response },
    });
  });
  expect(next.lastSuccess).toEqual({
    runId: good.lastAttempt?.runId,
    refreshedAt: good.lastAttempt?.finishedAt,
    quote,
  });
  expect(await open().getRun('ws', cardId, good.lastAttempt!.runId)).toEqual(good.lastAttempt);
  expect((await store.readArtifact('ws', cardId, good.lastAttempt!.runId, 'table')).bytes).toEqual(
    Buffer.from(table.bytes)
  );
  expect(await store.readArtifact('ws', cardId, next.lastAttempt!.runId, 'raw')).toEqual(raw);
  await expect(store.readArtifact('ws', cardId, next.lastAttempt!.runId, 'table')).rejects.toThrow(/not published/);
});
it('ignores temporary revisions and exposes a corrupt latest snapshot without hiding healthy cards', async () => {
  const { store, cardId, dir } = await seeded();
  const healthy = await store.create('ws', { ...input, idempotencyKey: 'two' }, binding);
  await writeFile(join(dir, 'revisions', '.tmp-unfinished'), 'broken');
  const good = await store.withLock('ws', cardId, async (tx) =>
    tx.finish(success((await tx.start(start())).run.runId))
  );
  const runDir = join(dir, 'runs', good.lastSuccess!.runId);
  const publication = (await readdir(runDir)).find((name) => !['output', 'request.json'].includes(name))!;
  const file = join(runDir, publication, 'table');
  await unlink(file);
  expect(await store.get('ws', cardId)).toMatchObject({ integrityError: expect.any(String) });
  expect(await store.get('ws', cardId)).not.toHaveProperty('lastSuccess');
  await writeFile(file, table.bytes);
  const versions = (await readdir(join(dir, 'revisions'))).filter((name) => name.endsWith('.json')).toSorted();
  await writeFile(join(dir, 'revisions', versions.at(-1)!), 'broken');
  expect(await store.list('ws')).toEqual(
    expect.arrayContaining([healthy, expect.objectContaining({ cardId, integrityError: expect.any(String) })])
  );
  expect(await readFile(file)).toEqual(Buffer.from(table.bytes));
  await writeFile(join(dir, 'identity.json'), 'broken');
  expect(await store.get('ws', cardId)).not.toHaveProperty('identity');
});
it('keeps incomplete output private and recovers without retrying the failed finish', async () => {
  const { store, cardId, dir } = await seeded();
  const good = await store.withLock('ws', cardId, async (tx) =>
    tx.finish(success((await tx.start(start())).run.runId))
  );
  await store.withLock('ws', cardId, async (tx) => {
    const { run } = await tx.start(start());
    await expect(
      tx.finish({
        ...success(run.runId),
        artifacts: { ...artifacts, table: { ...table, bytes: Buffer.from('wrong') } },
      })
    ).rejects.toThrow(/table differs/);
    expect((await store.get('ws', cardId)).lastSuccess).toEqual(good.lastSuccess);
    expect(await store.getRun('ws', cardId, run.runId)).toEqual(run);
    await expect(store.readArtifact('ws', cardId, run.runId, 'raw')).rejects.toThrow(/not published/);
    expect(await readdir(join(dir, 'runs', run.runId))).toHaveLength(3);
  });
  await store.withLock('ws', cardId, (tx) => tx.finish(interrupted(tx.view.lastAttempt!.runId)));
});
it('recognizes root aliases, directory membership changes, foreign workspaces and duplicate packages', async () => {
  const { store, cardId, project, home, dir, update } = await seeded();
  const next = join(home.workspace, '第二');
  const alias = join(home.workspace, 'alias');
  await mkdir(next);
  await symlink(project.root, alias, 'junction');
  update({ root: next, additionalDirs: [project.root, alias] });
  expect(await store.list('ws')).toHaveLength(1);
  expect((await store.create('ws', input, binding)).cardId).toBe(cardId);
  update({ additionalDirs: [] });
  expect(await store.list('ws')).toEqual([]);
  update({ additionalDirs: [project.root], id: 'new' });
  expect(await store.list('new')).toEqual([]);
  update({ id: 'ws' });
  await cp(dir, join(next, '.kimi', 'market-cards', cardId), { recursive: true });
  expect((await store.get('ws', cardId)).integrityError).toMatch(/Conflicting/);
});
it.each(['removed', 'replaced', 'parent-replaced'])(
  'keeps healthy cards and evidence readable when an additional directory is %s',
  async (unavailable) => {
    const { store, cardId, home, open, update } = await seeded();
    const parent = join(home.workspace, 'additional');
    const additional = unavailable === 'parent-replaced' ? join(parent, 'child') : parent;
    await mkdir(additional, { recursive: true });
    update({ additionalDirs: [additional] });
    const good = await store.withLock('ws', cardId, async (tx) =>
      tx.finish(success((await tx.start(start())).run.runId))
    );
    await rmdir(additional);
    if (unavailable === 'parent-replaced') await rmdir(parent);
    if (unavailable !== 'removed') await writeFile(parent, 'replacement');

    const restored = open();
    expect(await restored.list('ws')).toEqual([good]);
    expect(await restored.get('ws', cardId)).toEqual(good);
    expect(await restored.getRun('ws', cardId, good.lastAttempt!.runId)).toEqual(good.lastAttempt);
    expect(await restored.readArtifact('ws', cardId, good.lastAttempt!.runId, 'raw')).toEqual(raw);
  }
);
it('does not redirect card creation to an additional directory when the primary root is missing', async () => {
  const { store, home, project, update } = await seeded();
  update({ root: join(home.workspace, 'missing'), additionalDirs: [project.root] });
  await expect(store.create('ws', { ...input, idempotencyKey: 'two' }, binding)).rejects.toMatchObject({
    code: 'ENOENT',
  });
  expect(await readdir(join(project.root, '.kimi', 'market-cards'))).toHaveLength(1);
});
it.each(['missing', 'file'])('refuses creation while an attached directory is %s and restores the original creation key', async (state) => {
  const { store, open, project, home, update } = await seeded();
  const original = (await store.list('ws'))[0]!;
  const next = join(home.workspace, 'next');
  const offline = join(home.workspace, 'offline');
  await mkdir(next);
  update({ root: next, additionalDirs: [project.root] });
  const healthy = await store.create('ws', { ...input, idempotencyKey: 'healthy' }, binding);
  await rename(project.root, offline);
  if (state === 'file') await writeFile(project.root, 'replacement');
  try {
    expect(await open().list('ws')).toEqual([healthy]);
    await expect(open().create('ws', input, binding)).rejects.toThrow(/directory.*unavailable/i);
    expect(await readdir(join(next, '.kimi', 'market-cards'))).toEqual([healthy.cardId]);
  } finally {
    if (state === 'file') await unlink(project.root);
    await rename(offline, project.root);
  }
  expect(await open().create('ws', input, binding)).toEqual(original);
  expect(await open().list('ws')).toEqual([original, healthy]);
});
it('rechecks attached directory availability after preparation while holding the creation lock', async () => {
  const { store, open, project, home, update } = await setup();
  const additional = join(home.workspace, 'additional');
  const offline = join(home.workspace, 'offline');
  await mkdir(additional);
  update({ additionalDirs: [additional] });
  const publication = {
    signal: new AbortController().signal,
    verify: async () => {
      await rename(additional, offline);
      await expect(open().create('ws', input, binding)).rejects.toBeInstanceOf(MarketCardBusyError);
    },
  };
  try {
    await expect(store.create('ws', input, binding, publication)).rejects.toThrow(/directory.*unavailable/i);
    expect(await readdir(join(project.root, '.kimi', 'market-cards'))).toEqual([]);
  } finally {
    await rename(offline, additional);
  }
  const card = await store.create('ws', input, binding);
  expect(await store.list('ws')).toEqual([card]);
});
it('rejects a changed directory set before publishing instead of duplicating a newly attached creation key', async () => {
  const { store, project, home, update } = await seeded();
  const original = (await store.list('ws'))[0]!;
  const next = join(home.workspace, 'next');
  await mkdir(next);
  update({ root: next });
  const publication = {
    signal: new AbortController().signal,
    verify: async () => { update({ additionalDirs: [project.root] }); },
  };
  await expect(store.create('ws', input, binding, publication)).rejects.toThrow(/directories changed/i);
  expect(await readdir(join(next, '.kimi', 'market-cards'))).toEqual([]);
  expect(await store.create('ws', input, binding)).toEqual(original);
  expect(await store.list('ws')).toEqual([original]);
});
it('rejects directories attached during the final creation scan', async () => {
  const { store, project, home, update } = await seeded();
  const original = (await store.list('ws'))[0]!;
  const next = join(home.workspace, 'next');
  await mkdir(next);
  update({ root: next });
  const healthy = await store.create('ws', { ...input, idempotencyKey: 'healthy' }, binding);
  const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  const identityPath = await fs.realpath(join(next, '.kimi', 'market-cards', healthy.cardId, 'identity.json'));
  let publishing = false;
  let attached = false;
  vi.mocked(readFile).mockImplementation(async (path, options) => {
    if (publishing && path === identityPath) {
      update({ additionalDirs: [project.root] });
      attached = true;
    }
    return fs.readFile(path, options);
  });
  try {
    await expect(store.create('ws', input, binding, {
      signal: new AbortController().signal,
      verify: async () => { publishing = true; },
    })).rejects.toThrow(/directories changed/i);
  } finally {
    vi.mocked(readFile).mockImplementation(fs.readFile);
  }
  expect(attached).toBe(true);
  expect(await readdir(join(next, '.kimi', 'market-cards'))).toEqual([healthy.cardId]);
  expect(await store.create('ws', input, binding)).toEqual(original);
  expect(await store.list('ws')).toEqual([original, healthy]);
});
it.each(['file', 'symlink'])(
  'still rejects unsafe market card storage in an additional directory (%s)',
  async (unsafe) => {
    const { store, home, project, update } = await seeded();
    const additional = join(home.workspace, 'additional');
    await mkdir(additional);
    if (unsafe === 'file') await writeFile(join(additional, '.kimi'), 'invalid');
    else await symlink(join(project.root, '.kimi'), join(additional, '.kimi'), 'junction');
    update({ additionalDirs: [additional] });
    await expect(store.list('ws')).rejects.toThrow(/Unsafe market card directory/);
  }
);
it('rejects unsafe ids and stored symlinks', async () => {
  const { store, cardId, dir, home } = await seeded();
  await expect(store.get('ws', '../escape')).rejects.toThrow();
  await expect(store.getRun('ws', cardId, '..\\escape')).rejects.toThrow();
  const identity = join(dir, 'identity.json');
  const external = join(home.workspace, 'external.json');
  await writeFile(external, await readFile(identity));
  await unlink(identity);
  await symlink(external, identity);
  expect((await store.get('ws', cardId)).integrityError).toMatch(/Unsafe/);
});
it('checks workspace membership before starting and before publishing', async () => {
  const { store, cardId, update, project, home } = await seeded();
  await store.withLock('ws', cardId, async (tx) => {
    update({ id: 'removed' });
    await expect(tx.start(start())).rejects.toThrow(/Workspace not found/);
  });
  update({ id: 'ws' });
  await store.withLock('ws', cardId, async (tx) => {
    const { run } = await tx.start(start());
    update({ root: home.home });
    await expect(tx.finish(success(run.runId))).rejects.toThrow(/not found/);
    update({ root: project.root });
    expect(await store.getRun('ws', cardId, run.runId)).toEqual(run);
  });
});
it('refuses fresh orphan locks and recovers stale locks on disk', async () => {
  const { store, cardId, dir } = await seeded();
  await mkdir(dir + '.lock');
  await expect(store.withLock('ws', cardId, async () => true)).rejects.toBeInstanceOf(MarketCardBusyError);
  await utimes(dir + '.lock', new Date(0), new Date(0));
  expect(await store.withLock('ws', cardId, () => lockfile.check(dir))).toBe(true);
  expect(await lockfile.check(dir)).toBe(false);
});
it('aborts after a real lock heartbeat detects removal and leaves a replacement owner intact', async () => {
  const { store, cardId, dir, open } = await seeded();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const replacement = open();
  const ready = deferred<MarketCardTransaction>();
  const resume = deferred();
  const stale = store.withLock('ws', cardId, async (tx) => {
    const { run } = await tx.start(start());
    ready.resolve(tx);
    await resume.promise;
    return tx.finish(success(run.runId));
  });
  const tx = await ready.promise;
  const lost = deferred();
  tx.signal.addEventListener('abort', () => lost.resolve(), { once: true });
  await rmdir(dir + '.lock');
  await vi.advanceTimersByTimeAsync(2000);
  await lost.promise;
  await replacement.withLock('ws', cardId, async (current) => {
    await current.finish(interrupted(current.view.lastAttempt!.runId));
    const rejected = expect(stale).rejects.toThrow(/lease lost/);
    resume.resolve();
    await rejected;
    expect(await lockfile.check(dir)).toBe(true);
    expect((await replacement.get('ws', cardId)).lastAttempt?.state).toBe('interrupted');
  });
  await expect(tx.start(start())).rejects.toThrow(/lease lost/);
});

it('shares the workspace creation lock during a primary switch', async () => {
  const { home, project, update, store } = await setup();
  const next = join(home.workspace, 'next');
  await mkdir(next);
  const ready = deferred();
  const resume = deferred();
  const slow = new FileMarketCardStore(
    {
      get: async () => {
        ready.resolve();
        await resume.promise;
        return project;
      },
    },
    join(home.home, 'locks')
  );
  const creating = slow.create('ws', input, binding);
  await ready.promise;
  update({ root: next, additionalDirs: [project.root] });
  await expect(store.create('ws', input, binding)).rejects.toBeInstanceOf(MarketCardBusyError);
  resume.resolve();
  const card = await creating;
  expect(await store.create('ws', input, binding)).toEqual(card);
  expect(await store.list('ws')).toEqual([card]);
});
it('retrieves prior keys after later runs using only committed states', async () => {
  const { store, cardId } = await seeded();
  const first = await store.withLock('ws', cardId, async (tx) =>
    tx.finish(success((await tx.start(start())).run.runId))
  );
  await store.withLock('ws', cardId, async (tx) =>
    tx.finish(interrupted((await tx.start({ ...start(), idempotencyKey: 'next' })).run.runId))
  );
  await store.withLock('ws', cardId, async (tx) => {
    expect(await tx.getRunByIdempotencyKey('query')).toEqual(first.lastAttempt);
    expect(await tx.getRunByIdempotencyKey('next')).toEqual(tx.view.lastAttempt);
    expect(await tx.getRunByIdempotencyKey('unknown')).toBeUndefined();
  });
});
it('reports unsupported hard links and never replaces a competing next revision', async () => {
  const { store, cardId, dir } = await seeded();
  const real = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  vi.mocked(link).mockImplementationOnce(async () => {
    throw Object.assign(new Error('Unsupported'), { code: 'ENOTSUP' });
  });
  await expect(store.withLock('ws', cardId, (tx) => tx.start(start()))).rejects.toThrow(/hard link/);
  expect((await store.get('ws', cardId)).lastAttempt).toBeUndefined();
  const next = join(dir, 'revisions', '0000000000000003.json');
  await store.withLock('ws', cardId, async (tx) => {
    const { run } = await tx.start(start());
    vi.mocked(link).mockImplementation(async (from, to) => {
      if (String(to) === next || String(to).endsWith(join('revisions', '0000000000000003.json')))
        await writeFile(to, 'competing', { flag: 'wx' });
      return real.link(from, to);
    });
    try {
      await expect(tx.finish(success(run.runId))).rejects.toThrow(/publication conflict/i);
    } finally {
      vi.mocked(link).mockImplementation(real.link);
    }
  });
  expect(await readFile(next, 'utf8')).toBe('competing');
});
it('does not publish a revision after losing its lease during fsync', async () => {
  const { store, cardId, dir } = await seeded();
  const real = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const fsync = deferred();
  const resume = deferred();
  const lost = deferred();
  const finishing = store.withLock('ws', cardId, async (tx) => {
    const { run } = await tx.start(start());
    tx.signal.addEventListener('abort', () => lost.resolve(), { once: true });
    vi.mocked(openFile).mockImplementation(async (path, ...options) => {
      const handle = await real.open(path, ...options);
      if (String(path).includes(join('revisions', '.tmp-'))) {
        const sync = handle.sync.bind(handle);
        handle.sync = async () => {
          await sync();
          fsync.resolve();
          await resume.promise;
        };
      }
      return handle;
    });
    try {
      return await tx.finish(success(run.runId));
    } finally {
      vi.mocked(openFile).mockImplementation(real.open);
    }
  });
  await fsync.promise;
  await rmdir(dir + '.lock');
  await vi.advanceTimersByTimeAsync(2000);
  await lost.promise;
  const rejected = expect(finishing).rejects.toThrow(/lease lost/);
  resume.resolve();
  await rejected;
  expect((await readdir(join(dir, 'revisions'))).toSorted()).toEqual([
    '0000000000000001.json',
    '0000000000000002.json',
  ]);
  expect((await store.get('ws', cardId)).lastAttempt?.state).toBe('running');
});

it('preserves the replacement lock when the first owner loses its acquisition probe', async () => {
  const { store, cardId, dir, open } = await seeded();
  const probe = deferred<() => void>();
  const realUtimes = fs.utimes.bind(fs);
  const pause = vi.spyOn(fs, 'utimes').mockImplementationOnce((path, atime, mtime, done) => {
    realUtimes(path, atime, mtime, (error) => {
      probe.resolve(() => done(error));
    });
  });
  const acquiring = store.withLock('ws', cardId, async () => true);
  const resume = await probe.promise;
  pause.mockRestore();
  await rmdir(dir + '.lock');
  await open().withLock('ws', cardId, async () => {
    const cleanup = vi.spyOn(fs, 'rmdir');
    const cleaned = deferred();
    const realLstat = fs.lstat.bind(fs);
    let inspections = 0;
    const lockFs: { lstat(path: string, done: (error: NodeJS.ErrnoException | null, stat: fs.Stats) => void): void } = fs;
    const inspect = vi.spyOn(lockFs, 'lstat').mockImplementation((path, callback) => {
      const cleaning = ++inspections === 2;
      return realLstat(path, (error, stat) => {
        callback(error, stat);
        if (cleaning) cleaned.resolve();
      });
    });
    try {
      resume();
      await expect(acquiring).rejects.toThrow();
      await cleaned.promise;
      expect(cleanup).not.toHaveBeenCalled();
      await expect(store.withLock('ws', cardId, async () => true)).rejects.toBeInstanceOf(MarketCardBusyError);
    } finally {
      inspect.mockRestore();
      cleanup.mockRestore();
    }
  });
});

it.each(['file', 'symlink'])('reports a %s at the lock location as corrupt storage', async (kind) => {
  const { store, cardId, dir, home } = await seeded();
  if (kind === 'file') await writeFile(dir + '.lock', 'unexpected');
  else await symlink(home.workspace, dir + '.lock', 'junction');
  await expect(store.withLock('ws', cardId, async () => true)).rejects.toMatchObject({ code: 'storage.corrupted' });
});

it('rejects a revision restarting a completed run and prohibits recovery writes', async () => {
  const { store, cardId, dir } = await seeded();
  const first = await store.withLock('ws', cardId, async (tx) =>
    tx.finish(success((await tx.start(start())).run.runId))
  );
  await store.withLock('ws', cardId, (tx) => tx.start(start()));
  const revisions = join(dir, 'revisions');
  const paths = (await readdir(revisions)).toSorted().map((name) => join(revisions, name));
  const old = JSON.parse(await readFile(paths[1]!, 'utf8')) as { attempt: unknown };
  const newest = JSON.parse(await readFile(paths[3]!, 'utf8')) as { attempt: unknown };
  await writeFile(paths[3]!, JSON.stringify({ ...newest, attempt: old.attempt }));
  const card = await store.get('ws', cardId);
  expect(card.integrityError).toEqual(expect.any(String));
  expect(card.lastAttempt).toBeUndefined();
  expect(card.lastSuccess).toBeUndefined();
  expect(await store.list('ws')).toEqual([card]);
  const runId = first.lastSuccess!.runId;
  await expect(store.getRun('ws', cardId, runId)).rejects.toMatchObject({ code: 'storage.corrupted' });
  await expect(store.withLock('ws', cardId, (tx) => tx.finish(interrupted(runId)))).rejects.toMatchObject({
    code: 'storage.corrupted',
  });
  expect(await readdir(revisions)).toHaveLength(4);
});

it('separates admission from query completion and publishes the joining key before releasing admission', async () => {
  const { store, open: reopen, cardId, dir } = await seeded();
  const other = reopen();
  const run = start();
  const started = deferred();
  const finish = deferred();
  const owner = store.withLock('ws', cardId, async (tx) => {
    await tx.start(run);
    started.resolve();
    await finish.promise;
    await tx.finish(interrupted(run.runId));
  });
  await started.promise;
  const linking = deferred();
  const permit = deferred();
  const real = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  vi.mocked(link).mockImplementation(async (from, to) => {
    if (String(to).includes(join(dir, 'runs', run.runId, 'accepted'))) {
      linking.resolve();
      await permit.promise;
    }
    await real.link(from, to);
  });
  try {
    const joining = other.withAdmission('ws', cardId, (admission) => admission.joinActive('joined'));
    await linking.promise;
    finish.resolve();
    await owner;
    await expect(store.withAdmission('ws', cardId, (admission) => admission.find('joined')))
      .rejects.toBeInstanceOf(MarketCardBusyError);
    expect(await store.getRunByIdempotencyKey('ws', cardId, 'joined')).toBeUndefined();
    permit.resolve();
    expect((await joining)?.runId).toBe(run.runId);
    expect(await reopen().getRunByIdempotencyKey('ws', cardId, 'joined')).toMatchObject({ runId: run.runId, state: 'interrupted' });
    const aliasDir = join(dir, 'runs', run.runId, 'accepted');
    const [file] = await readdir(aliasDir);
    const alias = JSON.parse(await readFile(join(aliasDir, file!), 'utf8'));
    await writeFile(join(aliasDir, file!), JSON.stringify({ ...alias, requestDigest: '0'.repeat(64) }));
    await expect(store.getRunByIdempotencyKey('ws', cardId, 'joined')).rejects.toThrow(/admission record/);
  } finally {
    permit.resolve();
    finish.resolve();
    vi.mocked(link).mockImplementation(real.link);
  }
});

it('rejects a key accepted by two published runs', async () => {
  const { store, cardId } = await seeded();
  for (const key of ['first', 'second']) {
    await store.withLock('ws', cardId, async (tx) => {
      const { run } = await tx.start({ ...start(), idempotencyKey: key });
      if (key === 'first') await tx.finish(interrupted(run.runId));
    });
  }
  await store.withAdmission('ws', cardId, (admission) => admission.joinActive('third'));
  const view = await store.get('ws', cardId);
  await store.withLock('ws', cardId, (tx) => tx.finish(interrupted(view.lastAttempt!.runId)));
  await store.withLock('ws', cardId, async (tx) => {
    const { run } = await tx.start({ ...start(), idempotencyKey: 'third' });
    await tx.finish(interrupted(run.runId));
  });
  await expect(store.getRunByIdempotencyKey('ws', cardId, 'third')).rejects.toThrow(/more than one run/);
});

it('does not publish a running revision when its admission lease is lost during start', async () => {
  const { store, cardId, dir } = await seeded();
  const real = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  const syncing = deferred();
  const resume = deferred();
  vi.mocked(openFile).mockImplementation(async (path, ...options) => {
    const file = await real.open(path, ...options);
    if (String(path).includes(join('revisions', '.tmp-'))) {
      const sync = file.sync.bind(file);
      file.sync = async () => {
        await sync();
        syncing.resolve();
        await resume.promise;
      };
    }
    return file;
  });
  try {
    const attempt = store.withAdmission('ws', cardId, (admission) =>
      store.withLock('ws', cardId, (tx) => tx.start(start(), admission)));
    await syncing.promise;
    await rmdir(join(dir, 'admission.lock'));
    resume.resolve();
    await expect(attempt).rejects.toThrow(/lease lost/);
    expect((await store.get('ws', cardId)).lastAttempt).toBeUndefined();
  } finally {
    resume.resolve();
    vi.mocked(openFile).mockImplementation(real.open);
  }
});

it('hides incomplete creation from readers and permits retry after preparation fails', async () => {
  const { store, open } = await setup();
  const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  let during: Awaited<ReturnType<typeof store.list>> | undefined;
  vi.mocked(link).mockImplementation(async (from, to) => {
    if (String(to).endsWith('0000000000000001.json')) {
      during = await open().list('ws');
      throw new Error('initial revision failed');
    }
    await fs.link(from, to);
  });
  try {
    await expect(store.create('ws', input, binding)).rejects.toThrow();
  } finally {
    vi.mocked(link).mockImplementation(fs.link);
  }
  expect(during).toEqual([]);
  expect(await open().list('ws')).toEqual([]);
  const card = await open().create('ws', input, binding);
  expect(await open().list('ws')).toEqual([card]);
});

it('lists cards in creation order across roots after a primary switch', async () => {
  const { store, project, update, home } = await setup();
  const first = await store.create('ws', input, binding);
  const root = join(home.workspace, 'second');
  await mkdir(root);
  update({ root, additionalDirs: [project.root] });
  const second = await store.create('ws', { ...input, idempotencyKey: 'second' }, binding);
  expect(await store.list('ws')).toEqual([first, second]);
});

it('reads back the published card after its parent directory sync fails', async () => {
  const { store, open, project } = await setup();
  const actual = await vi.importActual<typeof import('@moonshot-ai/core/utils/fs')>('@moonshot-ai/core/utils/fs');
  const parent = join(project.root, '.kimi', 'market-cards');
  vi.mocked(syncDir).mockImplementation(async (dir) => {
    if (dir === parent && (await readdir(parent)).some(name => !name.startsWith('.')))
      throw new Error('published directory sync failed');
    await actual.syncDir(dir);
  });
  try {
    await expect(store.create('ws', input, binding)).rejects.toThrow('published directory sync failed');
  } finally {
    vi.mocked(syncDir).mockImplementation(actual.syncDir);
  }
  const [visible] = await open().list('ws');
  expect(visible?.identity?.creationKey).toBe(input.idempotencyKey);
  expect(await open().create('ws', input, binding)).toEqual(visible);
  expect(await store.list('ws')).toEqual([visible]);
});

it('reads back a finished revision after its directory sync fails', async () => {
  const { store, open, cardId, dir } = await seeded();
  const actual = await vi.importActual<typeof import('@moonshot-ai/core/utils/fs')>('@moonshot-ai/core/utils/fs');
  const run = start();
  await store.withLock('ws', cardId, async tx => {
    await tx.start(run);
    vi.mocked(syncDir).mockImplementation(async (path) => {
      if (path === join(dir, 'revisions')) throw new Error('revision directory sync failed');
      await actual.syncDir(path);
    });
    try {
      await expect(tx.finish(success(run.runId))).rejects.toThrow(/sync already published/);
    } finally {
      vi.mocked(syncDir).mockImplementation(actual.syncDir);
    }
  });
  expect((await open().get('ws', cardId)).lastSuccess?.runId).toBe(run.runId);
  expect((await open().readArtifact('ws', cardId, run.runId, 'raw')).bytes).toEqual(raw.bytes);
});

it('ignores abandoned preparations and preserves a competing destination at publication', async () => {
  const { project, store } = await setup();
  const parent = join(project.root, '.kimi', 'market-cards');
  const abandoned = join(parent, '.prepare-abandoned');
  await mkdir(abandoned, { recursive: true });
  await writeFile(join(abandoned, 'identity.json'), 'partial');
  expect(await store.list('ws')).toEqual([]);
  let destination = '';
  const publication = {
    signal: new AbortController().signal,
    verify: async () => {
      const entries = await readdir(parent);
      const preparing = entries.find(name => name.startsWith('.prepare-') && name !== '.prepare-abandoned');
      if (!preparing) throw new Error('Missing preparation');
      const identity = JSON.parse(await readFile(join(parent, preparing, 'identity.json'), 'utf8')) as { cardId: string };
      destination = join(parent, identity.cardId);
      await mkdir(destination);
    },
  };
  await expect(store.create('ws', input, binding, publication)).rejects.toThrow(/publication conflict/);
  expect(await readdir(destination)).toEqual([]);
  await rmdir(destination);
  const card = await store.create('ws', input, binding);
  expect(await store.list('ws')).toEqual([card]);
});
