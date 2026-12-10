import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { access, mkdir, open as openFile, readdir, rename, writeFile } from 'node:fs/promises';
import { createTestHome, deferred, kimiCliCommand, kimiCliEnv, repoPath, TestProcess } from '@moonshot-ai/testkit/fixtures';
import { expect, it, onTestFinished, vi } from 'vitest';
import '#/index';
import { ILogService } from '#/_base/log/log';
import { logSeed, resolveLoggingConfig } from '#/_base/log/logConfig';
import { MarketSourceError, marketDataErrorMessage } from '#/app/marketCards/kimiDatasource';
import { FileMarketCardStore } from '#/app/marketCards/fileMarketCardStore';
import { IConfigService } from '#/app/config/config';
import { bootstrap } from '#/app/bootstrap/bootstrap';
import { IProjectService } from '#/app/project/project';
import { IProjectTrustStore } from '#/project/projectTrust/projectTrustStore';
import { IHostClock } from '#/os/interface/hostClock';
import { IMarketCardService, IMarketDataSource, type MarketDataSource } from '#/app/marketCards/marketCardService';
import type { MarketSecurityBinding, MarketSourceResponse } from '#/app/marketCards/marketCard';
import { stubClientIdentity } from '../bootstrap/stubs';

vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>();
  return { ...fs, open: vi.fn(fs.open) };
});

const binding: MarketSecurityBinding = {
  securityCode: 'EX', marketTimezone: 'Asia/Shanghai', currency: 'CNY', unit: 'share',
  adjustment: 'unadjusted', adapterId: 'example', dataSourceName: 'example', actualSource: 'example',
};
const input = { securityCode: 'EX', requestedDate: '2026-12-07', adjustment: binding.adjustment, idempotencyKey: 'create' };

async function setup(query: MarketDataSource['query']) {
  const home = await createTestHome('market-service');
  const open = () => bootstrap({ homeDir: home.home, clientIdentity: stubClientIdentity }, [
    ...logSeed(resolveLoggingConfig({ homeDir: home.home, env: { KIMI_LOG_LEVEL: 'off' } })),
    [IMarketDataSource, { resolveSecurity: async () => binding, query }],
    [IHostClock, { _serviceBrand: undefined, now: () => new Date('2026-12-07T17:00:00Z'), timeZone: () => 'UTC' }],
  ]).app;
  const apps = [open()];
  const app = apps[0]!;
  onTestFinished(async () => {
    for (const scope of apps.toReversed()) {
      scope.dispose();
      await scope.instantiation.disposeAsync();
    }
    await home.remove();
  });
  const reopen = () => {
    const fresh = open();
    apps.push(fresh);
    return fresh.accessor.get(IMarketCardService);
  };
  const restart = async () => {
    for (const scope of apps.splice(0).toReversed()) {
      scope.dispose();
      await scope.instantiation.disposeAsync();
    }
    return reopen();
  };
  const project = await app.accessor.get(IProjectService).create({ root: home.workspace });
  const trust = app.accessor.get(IProjectTrustStore).forProject(project);
  await trust.trust();
  const service = app.accessor.get(IMarketCardService);
  return { service, workspace: project.id, trust, app, home, project, reopen, restart };
}

it('publishes a complete first snapshot, coalesces refresh, and preserves evidence after failures', async () => {
  const held = deferred();
  let mode = 'first';
  const query = vi.fn<MarketDataSource['query']>(async (_workspace, _binding, tradeDate, dir) => {
    if (mode === 'held') await held.promise;
    if (mode === 'error') throw new Error('Example provider failure');
    const close = mode === 'first' ? '128.40' : '129.80';
    const rawCsv = Buffer.from('security,close\nEX,' + close);
    await writeFile(join(dir, 'example.csv'), rawCsv);
    const record = { ...binding, tradeDate, close, finalized: mode !== 'invalid' };
    return {
      rawCsv, responseText: 'example response', queryParameters: { tradeDate },
      candidates: mode === 'empty' ? [] : [{ ...record, evidence: Object.fromEntries(Object.keys(record).map(
        (field) => [field, { kind: 'record', reference: field }],
      )) }],
    };
  });
  const { workspace, service, reopen, restart } = await setup(query);
  const first = await service.create(workspace, input);
  const { cardId } = first.card;
  const current = () => service.get(workspace, cardId);
  await vi.waitFor(async () => expect((await current()).lastSuccess?.quote.close).toBe('128.40'));
  mode = 'held';
  const next = await service.refresh(workspace, cardId, { idempotencyKey: 'refresh' });
  expect(next.card.lastAttempt?.requestedDate).toBe('2026-12-08');
  const other = await reopen().refresh(workspace, cardId, { idempotencyKey: 'another' });
  expect(other.runId).toBe(next.runId);
  held.resolve();
  await vi.waitFor(async () => expect((await current()).lastSuccess?.quote.close).toBe('129.80'));
  const table = await service.readArtifact(workspace, cardId, next.runId, 'table');
  expect(Buffer.from(table.bytes).toString()).toContain('129.80');
  for (mode of ['empty', 'invalid', 'error']) {
    await service.refresh(workspace, cardId, { idempotencyKey: mode });
    await vi.waitFor(async () => expect((await current()).lastAttempt?.state).toBe(mode));
    expect((await current()).lastSuccess?.runId).toBe(next.runId);
    expect(await service.readArtifact(workspace, cardId, next.runId, 'table')).toEqual(table);
  }
  expect((await service.refresh(workspace, cardId, { idempotencyKey: 'refresh' })).runId).toBe(next.runId);
  const restarted = await restart();
  for (const idempotencyKey of ['refresh', 'another']) {
    expect((await restarted.refresh(workspace, cardId, { idempotencyKey })).runId).toBe(next.runId);
  }
  expect(query).toHaveBeenCalledTimes(5);
});

it('interrupts accepted work at shutdown even when the source ignores cancellation', async () => {
  const late = deferred<MarketSourceResponse>();
  const entered = deferred();
  const { service, workspace, app, reopen } = await setup(async () => {
    entered.resolve();
    return late.promise;
  });
  const accepted = await service.create(workspace, input);
  await entered.promise;
  app.dispose();
  await app.instantiation.disposeAsync();
  late.resolve({ candidates: [], queryParameters: {}, rawCsv: new Uint8Array(), responseText: 'late' });
  expect((await reopen().getRun(workspace, accepted.card.cardId, accepted.runId)).state).toBe('interrupted');
});

it('checks effective trust on changes and rebinds it to the new primary directory', async () => {
  const late = deferred<MarketSourceResponse>();
  const entered = deferred();
  const { service, workspace, trust, app, home } = await setup(async () => {
    entered.resolve();
    return late.promise;
  });
  await trust.untrust();
  await expect(service.create(workspace, input)).rejects.toThrow(/not trusted/);
  const config = app.accessor.get(IConfigService);
  await config.set('workspace', { requireTrust: false });
  const accepted = await service.create(workspace, input);
  await entered.promise;
  await trust.trust();
  await trust.untrust();
  expect((await service.getRun(workspace, accepted.card.cardId, accepted.runId)).state).toBe('running');
  await trust.trust();
  await config.set('workspace', { requireTrust: true });
  const projects = app.accessor.get(IProjectService);
  const root = join(home.root, 'new-primary');
  await mkdir(root);
  await projects.update(workspace, { additionalDirs: [root] });
  const moved = await projects.setPrimary(workspace, root);
  if (!moved) throw new Error('Workspace not found');
  await app.accessor.get(IProjectTrustStore).forProject(moved).untrust();
  await vi.waitFor(async () => expect((await service.getRun(workspace, accepted.card.cardId, accepted.runId)).error).toMatch(/trust/i));
  late.resolve({ candidates: [], queryParameters: {}, rawCsv: new Uint8Array(), responseText: 'late' });
  expect((await service.get(workspace, accepted.card.cardId)).lastAttempt?.state).toBe('error');
});

it('rejects creation retries while the former primary is offline and reuses the original card after it returns', async () => {
  const query = vi.fn<MarketDataSource['query']>(async () => ({
    rawCsv: new Uint8Array(), responseText: '', candidates: [], queryParameters: {},
  }));
  const { service, workspace, app, home, project } = await setup(query);
  const first = await service.create(workspace, input);
  await vi.waitFor(async () => expect((await service.getRun(workspace, first.card.cardId, first.runId)).state).toBe('empty'));
  const projects = app.accessor.get(IProjectService);
  const next = join(home.root, 'next');
  const offline = join(home.root, 'offline');
  await mkdir(next);
  await projects.update(workspace, { additionalDirs: [next] });
  const moved = await projects.setPrimary(workspace, next);
  if (!moved) throw new Error('Workspace not found');
  await app.accessor.get(IProjectTrustStore).forProject(moved).trust();
  const healthy = await service.create(workspace, { ...input, idempotencyKey: 'healthy' });
  await vi.waitFor(async () => expect((await service.getRun(workspace, healthy.card.cardId, healthy.runId)).state).toBe('empty'));
  const resolve = vi.spyOn(app.accessor.get(IMarketDataSource), 'resolveSecurity');
  await rename(project.root, offline);
  try {
    expect((await service.list(workspace)).map(card => card.cardId)).toEqual([healthy.card.cardId]);
    const rejected = await service.create(workspace, input).then(() => undefined, (error: unknown) => error);
    expect(marketDataErrorMessage(rejected)).toMatch(/directory.*unavailable/i);
    expect(resolve).not.toHaveBeenCalled();
    expect(query).toHaveBeenCalledTimes(2);
    const cardsDir = join(next, '.kimi', 'market-cards');
    await vi.waitFor(async () => expect(access(join(cardsDir, `${healthy.card.cardId}.lock`))).rejects.toMatchObject({ code: 'ENOENT' }));
    expect(await readdir(cardsDir)).toEqual([healthy.card.cardId]);
  } finally {
    resolve.mockRestore();
    await rename(offline, project.root);
  }
  expect((await service.create(workspace, input)).card.cardId).toBe(first.card.cardId);
  expect((await service.list(workspace)).map(card => card.cardId)).toEqual([first.card.cardId, healthy.card.cardId].toSorted());
  expect(query).toHaveBeenCalledTimes(2);
});

it('rechecks creation roots after security resolution instead of saving with incomplete deduplication', async () => {
  const query = vi.fn<MarketDataSource['query']>(async () => ({
    rawCsv: new Uint8Array(), responseText: '', candidates: [], queryParameters: {},
  }));
  const { service, workspace, app, home } = await setup(query);
  const additional = join(home.root, 'additional');
  const offline = join(home.root, 'offline');
  await mkdir(additional);
  await app.accessor.get(IProjectService).update(workspace, { additionalDirs: [additional] });
  const resolve = vi.spyOn(app.accessor.get(IMarketDataSource), 'resolveSecurity').mockImplementationOnce(async () => {
    await rename(additional, offline);
    return binding;
  });
  try {
    const rejected = await service.create(workspace, input).then(() => undefined, (error: unknown) => error);
    expect(marketDataErrorMessage(rejected)).toMatch(/directory.*unavailable/i);
    expect(await service.list(workspace)).toEqual([]);
    expect(query).not.toHaveBeenCalled();
  } finally {
    resolve.mockRestore();
    await rename(offline, additional);
  }
});

it('fences a late result after the run deadline and keeps the business parameters', async () => {
  const late = deferred<MarketSourceResponse>();
  const entered = deferred();
  const { service, workspace } = await setup(async () => {
    entered.resolve();
    return late.promise;
  });
  const timeout = new AbortController();
  const original = AbortSignal.timeout.bind(AbortSignal);
  const timer = vi.spyOn(AbortSignal, 'timeout').mockImplementation((limit) => limit === 120_000 ? timeout.signal : original(limit));
  onTestFinished(() => timer.mockRestore());
  const { card, runId } = await service.create(workspace, input);
  await entered.promise;
  timeout.abort(new Error('Query expired'));
  const read = () => service.getRun(workspace, card.cardId, runId);
  await vi.waitFor(async () => expect((await read()).state).toBe('error'));
  late.resolve({ candidates: [], queryParameters: {}, rawCsv: new Uint8Array(), responseText: 'late' });
  expect(await read()).toMatchObject({
    state: 'error', error: 'Market query timed out', queryParameters: {
      securityCode: input.securityCode, adjustment: input.adjustment, requestedDate: input.requestedDate,
    },
  });
});

it('joins the active disk owner, then recovers an orphan before a new explicitly requested query', async () => {
  const query = vi.fn<MarketDataSource['query']>(async () => ({
    rawCsv: new Uint8Array(), candidates: [], responseText: '', queryParameters: {},
  }));
  const { service, workspace, home, app } = await setup(query);
  const store = new FileMarketCardStore(app.accessor.get(IProjectService), join(home.home, 'market-card-locks'));
  const card = await store.create(workspace, input, binding);
  const legacy = {
    runId: randomUUID(), idempotencyKey: 'legacy', requestedDate: input.requestedDate, startedAt: new Date().toISOString(),
    state: 'running' as const, queryParameters: {},
  };
  const held = deferred();
  const started = deferred();
  const owner = store.withLock(workspace, card.cardId, async (tx) => {
    await tx.start(legacy);
    started.resolve();
    await held.promise;
  });
  await started.promise;
  expect((await service.refresh(workspace, card.cardId, { idempotencyKey: 'concurrent' })).runId).toBe(legacy.runId);
  held.resolve();
  await owner;
  const fresh = await service.refresh(workspace, card.cardId, { idempotencyKey: 'fresh' });
  expect(fresh.runId).not.toBe(legacy.runId);
  expect((await service.getRun(workspace, card.cardId, legacy.runId)).state).toBe('interrupted');
  await vi.waitFor(async () => expect((await service.getRun(workspace, card.cardId, fresh.runId)).state).toBe('empty'));
  expect(query).toHaveBeenCalledTimes(1);
});

it('exposes redacted source error evidence and plugin trace IDs through the persisted run', async () => {
  const { service, workspace } = await setup(async () => {
    throw new MarketSourceError('Datasource tool returned an error', {
      pluginToolCallId: 'example-call', providerRequestId: 'example-request', responseText: 'Sanitized datasource failure',
    });
  });
  const { card, runId } = await service.create(workspace, input);
  await vi.waitFor(async () => expect((await service.getRun(workspace, card.cardId, runId)).state).toBe('error'));
  expect(await service.getRun(workspace, card.cardId, runId)).toMatchObject({
    pluginToolCallId: 'example-call', providerRequestId: 'example-request', queryParameters: { securityCode: 'EX' },
  });
  const evidence = await service.readArtifact(workspace, card.cardId, runId, 'response');
  expect(Buffer.from(evidence.bytes).toString()).toBe('Sanitized datasource failure');
});

it('redacts unclassified source errors before recording the failed run', async () => {
  const { service, workspace } = await setup(async () => {
    throw new Error('/private/example/path?token=example-secret');
  });
  const { card, runId } = await service.create(workspace, input);
  const read = () => service.getRun(workspace, card.cardId, runId);
  await vi.waitFor(async () => expect((await read()).state).toBe('error'));
  expect((await read()).error).toBe('Market query failed');
  await expect(service.readArtifact(workspace, card.cardId, runId, 'response')).rejects.toThrow(/not published/);
});

it('records a sanitized persistence failure for accepted work when an artifact cannot be written', async () => {
  const { service, workspace, app } = await setup(async () => ({
    rawCsv: new Uint8Array(32 * 1024 * 1024 + 1), responseText: 'example', candidates: [], queryParameters: {},
  }));
  const log = vi.spyOn(app.accessor.get(ILogService), 'error');
  const { card, runId } = await service.create(workspace, input);
  await vi.waitFor(async () => expect(await service.getRun(workspace, card.cardId, runId)).toMatchObject({
    state: 'error', error: 'Market result could not be saved',
  }));
  expect(log).toHaveBeenCalledWith('Market result could not be saved', { runId });
});

it.each(['trust', 'shutdown', 'deadline'])('retains the previous quote when %s changes during final revision fsync', async (condition) => {
  let close = '128.40';
  const sourceGate = deferred();
  const { service, workspace, app, trust, reopen } = await setup(async (_workspace, _binding, tradeDate) => {
    if (close === '129.80') await sourceGate.promise;
    const record = { ...binding, tradeDate, close, finalized: true };
    return {
      rawCsv: Buffer.from(close), responseText: 'ok', queryParameters: {}, candidates: [{
        ...record, evidence: Object.fromEntries(Object.keys(record).map((key) => [key, { kind: 'record', reference: key }])),
      }],
    };
  });
  const first = await service.create(workspace, input);
  const { cardId } = first.card;
  await vi.waitFor(async () => expect((await service.get(workspace, cardId)).lastSuccess?.runId).toBe(first.runId));
  const timeout = new AbortController();
  const originalTimeout = AbortSignal.timeout.bind(AbortSignal);
  const shuttingDown = deferred();
  const timer = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
    if (ms === 10_000) shuttingDown.resolve();
    return ms === 120_000 ? timeout.signal : originalTimeout(ms);
  });
  onTestFinished(() => timer.mockRestore());
  close = '129.80';
  const second = await service.refresh(workspace, cardId, { idempotencyKey: 'next' });
  const syncing = deferred();
  const resume = deferred();
  const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  vi.mocked(openFile).mockImplementation(async (path, ...options) => {
    const file = await fs.open(path, ...options);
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
    sourceGate.resolve();
    await syncing.promise;
    let closed: Promise<void> | undefined;
    if (condition === 'trust') await trust.untrust();
    if (condition === 'deadline') timeout.abort();
    if (condition === 'shutdown') {
      app.dispose();
      closed = app.instantiation.disposeAsync();
      await shuttingDown.promise;
    }
    resume.resolve();
    await closed;
    const reader = condition === 'shutdown' ? reopen() : service;
    await vi.waitFor(async () => expect((await reader.getRun(workspace, cardId, second.runId)).state)
      .toBe(condition === 'shutdown' ? 'interrupted' : 'error'));
    expect((await reader.get(workspace, cardId)).lastSuccess?.runId).toBe(first.runId);
    await expect(reader.readArtifact(workspace, cardId, second.runId, 'table')).rejects.toThrow(/not published/);
  } finally {
    resume.resolve();
    vi.mocked(openFile).mockImplementation(fs.open);
  }
});

it('logs a terminal write failure that cannot be recovered until disk writes resume', async () => {
  const gate = deferred();
  const { service, workspace, app, restart } = await setup(async () => {
    await gate.promise;
    return { rawCsv: new Uint8Array(), responseText: 'ok', candidates: [], queryParameters: {} };
  });
  const log = vi.spyOn(app.accessor.get(ILogService), 'error');
  const { card, runId } = await service.create(workspace, input);
  const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  vi.mocked(openFile).mockImplementation(async (path, ...options) => {
    if (String(path).includes(join('revisions', '.tmp-'))) throw new Error('/example/private/token=example');
    return fs.open(path, ...options);
  });
  try {
    gate.resolve();
    await vi.waitFor(() => expect(log).toHaveBeenCalledWith('Accepted market run could not finish', { runId }));
    expect(JSON.stringify(log.mock.calls)).not.toContain('/example/private');
  } finally {
    vi.mocked(openFile).mockImplementation(fs.open);
  }
  const reader = await restart();
  expect((await reader.getRun(workspace, card.cardId, runId)).state).toBe('interrupted');
});

it.each(['create replay', 'refresh replay'])('rejects %s and a queued refresh on trust loss without waiting for disk', async (route) => {
  const query = vi.fn<MarketDataSource['query']>(async () => ({
    rawCsv: new Uint8Array(), responseText: 'ok', candidates: [], queryParameters: {},
  }));
  const { service, workspace, trust, home, app } = await setup(query);
  const first = await service.create(workspace, input);
  const { cardId } = first.card;
  await vi.waitFor(async () => expect((await service.getRun(workspace, cardId, first.runId)).state).toBe('empty'));
  const entered = deferred();
  const release = deferred();
  const find = FileMarketCardStore.prototype.getRunByIdempotencyKey;
  const lookup = vi.spyOn(FileMarketCardStore.prototype, 'getRunByIdempotencyKey').mockImplementationOnce(async function (this: FileMarketCardStore, ...args) {
    entered.resolve();
    await release.promise;
    return find.apply(this, args);
  });
  const record = (request: Promise<unknown>) => request.then(() => 'accepted', (error: unknown) =>
    error instanceof Error ? error.message : 'unknown');
  const replay = record(route === 'create replay' ? service.create(workspace, input) :
    service.refresh(workspace, cardId, { idempotencyKey: input.idempotencyKey }));
  try {
    await entered.promise;
    const checking = vi.spyOn(app.accessor.get(IProjectTrustStore), 'forProject');
    const queued = record(service.refresh(workspace, cardId, { idempotencyKey: 'queued' }));
    await vi.waitFor(() => expect(checking).toHaveBeenCalled());
    await trust.untrust();
    const observed = vi.fn();
    void Promise.all([replay, queued]).then(observed);
    await vi.waitFor(() => expect(observed).toHaveBeenCalledWith(['Workspace trust revoked', 'Workspace trust revoked']));
    release.resolve();
    await trust.trust();
    await service.refresh(workspace, cardId, { idempotencyKey: input.idempotencyKey });
    const store = new FileMarketCardStore(app.accessor.get(IProjectService), join(home.home, 'market-card-locks'));
    expect(await store.getRunByIdempotencyKey(workspace, cardId, 'queued')).toBeUndefined();
    expect(query).toHaveBeenCalledTimes(1);
  } finally {
    release.resolve();
    lookup.mockRestore();
  }
});

it('cancels pending admission and queued refresh without waiting for a blocked lookup or publishing new runs', async () => {
  const query = vi.fn<MarketDataSource['query']>(async () => ({
    rawCsv: new Uint8Array(), responseText: '', candidates: [], queryParameters: {},
  }));
  const { service, workspace, app, home } = await setup(query);
  const first = await service.create(workspace, input);
  const { cardId } = first.card;
  await vi.waitFor(async () => expect((await service.getRun(workspace, cardId, first.runId)).state).toBe('empty'));
  const entered = deferred();
  const release = deferred();
  const find = FileMarketCardStore.prototype.getRunByIdempotencyKey;
  const lookup = vi.spyOn(FileMarketCardStore.prototype, 'getRunByIdempotencyKey').mockImplementationOnce(async function (this: FileMarketCardStore, ...args) {
    entered.resolve();
    await release.promise;
    return find.apply(this, args);
  });
  const cancellation = new AbortController();
  const outcome = (request: Promise<unknown>) => request.then(() => 'accepted', (error: unknown) => error);
  const pending = outcome(service.refresh(workspace, cardId, { idempotencyKey: 'pending' }, cancellation.signal));
  try {
    await entered.promise;
    const checking = vi.spyOn(app.accessor.get(IProjectTrustStore), 'forProject');
    const queued = outcome(service.refresh(workspace, cardId, { idempotencyKey: 'queued' }, cancellation.signal));
    await vi.waitFor(() => expect(checking).toHaveBeenCalled());
    cancellation.abort(new Error('Caller cancelled'));
    expect(await pending).toMatchObject({ message: 'Caller cancelled' });
    expect(await queued).toMatchObject({ message: 'Caller cancelled' });
    release.resolve();
    await service.refresh(workspace, cardId, { idempotencyKey: input.idempotencyKey });
    const store = new FileMarketCardStore(app.accessor.get(IProjectService), join(home.home, 'market-card-locks'));
    expect(await store.getRunByIdempotencyKey(workspace, cardId, 'pending')).toBeUndefined();
    expect(await store.getRunByIdempotencyKey(workspace, cardId, 'queued')).toBeUndefined();
    expect((await service.get(workspace, cardId)).lastAttempt?.runId).toBe(first.runId);
    expect(query).toHaveBeenCalledTimes(1);
  } finally {
    release.resolve();
    lookup.mockRestore();
  }
});

it('keeps a published identity but does not admit its first query after cancellation', async () => {
  const query = vi.fn<MarketDataSource['query']>(async () => ({
    rawCsv: new Uint8Array(), responseText: '', candidates: [], queryParameters: {},
  }));
  const { service, workspace, app, home } = await setup(query);
  const cancellation = new AbortController();
  const originalCreate = FileMarketCardStore.prototype.create;
  const creation = vi.spyOn(FileMarketCardStore.prototype, 'create').mockImplementationOnce(async function (this: FileMarketCardStore, ...args) {
    const card = await originalCreate.apply(this, args);
    cancellation.abort(new Error('Caller cancelled'));
    return card;
  });
  try {
    await expect(service.create(workspace, input, cancellation.signal)).rejects.toThrow('Caller cancelled');
    const store = new FileMarketCardStore(app.accessor.get(IProjectService), join(home.home, 'market-card-locks'));
    const cards = await service.list(workspace);
    expect(cards).toHaveLength(1);
    const card = cards[0]!;
    expect(card.identity).toMatchObject({ creationKey: input.idempotencyKey, binding });
    expect(card.lastAttempt).toBeUndefined();
    expect(await store.getRunByIdempotencyKey(workspace, card.cardId, input.idempotencyKey)).toBeUndefined();
    expect(query).not.toHaveBeenCalled();
  } finally {
    creation.mockRestore();
  }
});

it('does not publish a refresh cancelled while its admission revision is being prepared', async () => {
  const query = vi.fn<MarketDataSource['query']>(async () => ({
    rawCsv: new Uint8Array(), responseText: '', candidates: [], queryParameters: {},
  }));
  const { service, workspace, app, home } = await setup(query);
  const first = await service.create(workspace, input);
  const { cardId } = first.card;
  await vi.waitFor(async () => expect((await service.getRun(workspace, cardId, first.runId)).state).toBe('empty'));
  const cancellation = new AbortController();
  const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  vi.mocked(openFile).mockImplementation(async (path, ...options) => {
    if (String(path).includes(join('revisions', '.tmp-'))) cancellation.abort(new Error('Caller cancelled'));
    return fs.open(path, ...options);
  });
  try {
    await expect(service.refresh(workspace, cardId, { idempotencyKey: 'cancelled' }, cancellation.signal)).rejects.toThrow('Caller cancelled');
    await service.refresh(workspace, cardId, { idempotencyKey: input.idempotencyKey });
    const store = new FileMarketCardStore(app.accessor.get(IProjectService), join(home.home, 'market-card-locks'));
    expect(await store.getRunByIdempotencyKey(workspace, cardId, 'cancelled')).toBeUndefined();
    expect((await service.get(workspace, cardId)).lastAttempt?.runId).toBe(first.runId);
    expect(query).toHaveBeenCalledTimes(1);
  } finally {
    vi.mocked(openFile).mockImplementation(fs.open);
  }
});

it('recovers a killed refresh owner on read without issuing another query', async () => {
  const query = vi.fn<MarketDataSource['query']>(async (_workspace, _binding, tradeDate) => {
    const record = { ...binding, tradeDate, close: '128.40', finalized: true };
    return {
      rawCsv: Buffer.from('security,close\nEX,128.40'), responseText: 'ok', queryParameters: {},
      candidates: [{ ...record, evidence: Object.fromEntries(Object.keys(record).map((key) => [key, { kind: 'record', reference: key }])) }],
    };
  });
  const { service, workspace, home, reopen } = await setup(query);
  const first = await service.create(workspace, input);
  const { cardId } = first.card;
  await vi.waitFor(async () => expect((await service.get(workspace, cardId)).lastSuccess?.runId).toBe(first.runId));
  const previousTable = await service.readArtifact(workspace, cardId, first.runId, 'table');
  const child = TestProcess.start({
    label: 'market refresh owner',
    command: {
      entry: fileURLToPath(new URL('./refresh-owner.ts', import.meta.url)),
      imports: kimiCliCommand('source').imports,
    },
    cwd: repoPath('packages', 'agent-core-v2'), env: kimiCliEnv(home), logDir: home.root, stdin: true,
    args: [home.home, workspace, cardId],
  });
  try {
    expect(child.pid).not.toBe(process.pid);
    await child.waitForLine((line) => line === 'query started');
    const accepted = await child.waitForLine((line) => line.startsWith('accepted '));
    const runId = accepted.slice('accepted '.length);
    expect((await service.refresh(workspace, cardId, { idempotencyKey: 'contender' })).runId).toBe(runId);
    expect((await service.getRun(workspace, cardId, runId)).state).toBe('running');
    const exit = await child.forceKill();
    expect(process.platform === 'win32' ? exit.code !== 0 : exit.signal === 'SIGKILL').toBe(true);
    const recovered = reopen();
    await vi.waitFor(async () => expect((await recovered.get(workspace, cardId)).lastAttempt).toMatchObject({
      runId, state: 'interrupted',
    }), { timeout: 25_000, interval: 250 });
    expect((await recovered.get(workspace, cardId)).lastSuccess?.runId).toBe(first.runId);
    expect(await recovered.readArtifact(workspace, cardId, first.runId, 'table')).toEqual(previousTable);
    await expect(recovered.readArtifact(workspace, cardId, runId, 'table')).rejects.toThrow(/not published/);
    expect(child.stdoutTail().split('query started')).toHaveLength(2);
    expect(query).toHaveBeenCalledTimes(1);
    expect(await child.networkViolations()).toEqual([]);
  } finally {
    await child.forceKill();
  }
}, 60_000);

it.each(['trust', 'deadline', 'cancellation'])('fences initial creation when %s changes during preparation', async (condition) => {
  const { workspace, service, trust, app, home } = await setup(async () => { throw new Error('unexpected query'); });
  const timeout = new AbortController();
  const cancellation = new AbortController();
  const original = AbortSignal.timeout.bind(AbortSignal);
  const timer = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => ms === 120_000 ? timeout.signal : original(ms));
  const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  const store = new FileMarketCardStore(app.accessor.get(IProjectService), join(home.home, 'market-card-locks'));
  const originalCreate = FileMarketCardStore.prototype.create;
  const finished = deferred();
  const creation = vi.spyOn(FileMarketCardStore.prototype, 'create').mockImplementation(function (this: FileMarketCardStore, ...args) {
    return originalCreate.apply(this, args).finally(() => finished.resolve());
  });
  vi.mocked(openFile).mockImplementation(async (path, ...options) => {
    if (String(path).includes(join('revisions', '.tmp-'))) {
      if (condition === 'trust') await trust.untrust();
      else if (condition === 'cancellation') cancellation.abort();
      else timeout.abort();
    }
    return fs.open(path, ...options);
  });
  try {
    await expect(service.create(workspace, input, cancellation.signal)).rejects.toThrow();
    await finished.promise;
    expect(await store.list(workspace)).toEqual([]);
  } finally {
    vi.mocked(openFile).mockImplementation(fs.open);
    creation.mockRestore();
    timer.mockRestore();
  }
});

it('keeps healthy siblings visible when an orphan cannot be recovered', async () => {
  const { workspace, service, app, home } = await setup(async () => { throw new Error('unexpected query'); });
  const store = new FileMarketCardStore(app.accessor.get(IProjectService), join(home.home, 'market-card-locks'));
  const healthy = await store.create(workspace, input, binding);
  const orphan = await store.create(workspace, { ...input, idempotencyKey: 'other' }, binding);
  await store.withLock(workspace, orphan.cardId, (tx) => tx.start({
    runId: randomUUID(), idempotencyKey: 'orphan', requestedDate: input.requestedDate, startedAt: new Date().toISOString(),
    state: 'running', queryParameters: {},
  }));
  await writeFile(join(home.workspace, '.kimi', 'market-cards', orphan.cardId + '.lock'), 'invalid lock');
  const listed = await service.list(workspace);
  expect(listed).toContainEqual(healthy);
  expect(listed).toContainEqual(expect.objectContaining({ cardId: orphan.cardId, integrityError: expect.stringMatching(/lock/i) }));
  await expect(service.list('absent')).rejects.toThrow();
});
