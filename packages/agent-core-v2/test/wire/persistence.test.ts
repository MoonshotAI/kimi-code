import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'pathe';

import { afterEach, describe, expect, it } from 'vitest';

import { SyncDescriptor } from '#/_base/di/descriptors';
import { DisposableStore } from '#/_base/di/lifecycle';
import { TestInstantiationService } from '#/_base/di/test';
import {
  AppendLogStore,
  WIRE_PROTOCOL_VERSION,
  IFileSystemStorageService,
  IAppendLogStore,
  type WireRecord,
} from '#/index';
import { IWireService } from '#/wire/wire';
import { noopTelemetryService } from '#/app/telemetry/telemetry';
import { FileStorageService } from '#/persistence/backends/node-fs/fileStorageService';
import { sessionOccupiedError, ISessionLockService } from '#/persistence/interface/sessionLock';
import { InMemorySessionLockService } from '#/persistence/backends/memory/sessionLockService';
import { InMemoryStorageService } from '#/persistence/backends/memory/inMemoryStorageService';

import { noopLogger, registerTestAgentWire } from './stubs';

const cleanups: string[] = [];
const disposables: DisposableStore[] = [];
const SCOPE = 'wire-test';
const KEY = 'wire.jsonl';

afterEach(async () => {
  for (const store of disposables.splice(0)) {
    store.dispose();
  }
  for (const dir of cleanups.splice(0)) {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

async function makeDir(prefix: string): Promise<string> {
  const dir = join(tmpdir(), `${prefix}-${randomBytes(6).toString('hex')}`);
  await mkdir(dir, { recursive: true });
  cleanups.push(dir);
  return dir;
}

async function readLines(path: string): Promise<string[]> {
  const raw = await readFile(path, 'utf8');
  return raw.split('\n').filter((line) => line.length > 0);
}

function createAppendLogHarness(storage: IFileSystemStorageService): IAppendLogStore {
  const disposable = new DisposableStore();
  disposables.push(disposable);

  const ix = disposable.add(new TestInstantiationService());
  ix.stub(IFileSystemStorageService, storage);
  ix.set(IAppendLogStore, new SyncDescriptor(AppendLogStore));
  return ix.get(IAppendLogStore);
}

function createAgentWireHarness(
  log: IAppendLogStore,
  storage?: IFileSystemStorageService,
  locks?: ISessionLockService,
): IWireService {
  const disposable = new DisposableStore();
  disposables.push(disposable);

  const ix = disposable.add(new TestInstantiationService());
  if (locks !== undefined) ix.stub(ISessionLockService, locks);
  return registerTestAgentWire(ix, SCOPE, {
    log,
    storage,
    logger: noopLogger,
    telemetry: noopTelemetryService,
  });
}

async function createFileAppendLogHarness(): Promise<{
  readonly dir: string;
  readonly log: IAppendLogStore;
  readonly storage: IFileSystemStorageService;
}> {
  const dir = await makeDir('wire-jsonl-test');
  const storage = new FileStorageService(dir);
  return {
    dir,
    log: createAppendLogHarness(storage),
    storage,
  };
}

async function collect<R>(log: IAppendLogStore, scope = SCOPE, key = KEY): Promise<R[]> {
  const records: R[] = [];
  for await (const record of log.read<R>(scope, key)) {
    records.push(record);
  }
  return records;
}

async function drainJournal(svc: IWireService): Promise<WireRecord[]> {
  const records: WireRecord[] = [];
  for await (const record of svc.readJournal()) {
    records.push(record);
  }
  return records;
}

describe('AppendLogStore file persistence', () => {
  it('writes only the appended record', async () => {
    const { dir, log } = await createFileAppendLogHarness();

    log.append(SCOPE, KEY, {
      type: 'turn.prompt',
      input: [{ type: 'text', text: 'hello' }],
      origin: { kind: 'user' },
    });
    await log.close();

    const lines = await readLines(join(dir, SCOPE, KEY));
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!)['type']).toBe('turn.prompt');
  });

  it('appends to an existing file without injecting records', async () => {
    const dir = await makeDir('wire-jsonl-test');
    const first = createAppendLogHarness(new FileStorageService(dir));
    first.append(SCOPE, KEY, {
      type: 'turn.prompt',
      input: [{ type: 'text', text: 'one' }],
      origin: { kind: 'user' },
    });
    await first.close();

    const second = createAppendLogHarness(new FileStorageService(dir));
    second.append(SCOPE, KEY, {
      type: 'turn.prompt',
      input: [{ type: 'text', text: 'two' }],
      origin: { kind: 'user' },
    });
    await second.close();

    const lines = await readLines(join(dir, SCOPE, KEY));
    expect(lines).toHaveLength(2);
    expect(lines.map((line) => JSON.parse(line)['type'])).toEqual([
      'turn.prompt',
      'turn.prompt',
    ]);
  });

  it('returns appended metadata records from read() output', async () => {
    const { log } = await createFileAppendLogHarness();
    log.append(SCOPE, KEY, {
      type: 'metadata',
      protocol_version: WIRE_PROTOCOL_VERSION,
      created_at: 1,
    });
    log.append(SCOPE, KEY, {
      type: 'turn.prompt',
      input: [{ type: 'text', text: 'hi' }],
      origin: { kind: 'user' },
    });
    await log.close();

    const records = await collect<WireRecord>(log);
    expect(records).toHaveLength(2);
    expect(records[0]).toMatchObject({
      type: 'metadata',
      protocol_version: WIRE_PROTOCOL_VERSION,
    });
    expect(records[1]!.type).toBe('turn.prompt');
  });

  it('rewrites records from the beginning and then appends after them', async () => {
    const { dir, log } = await createFileAppendLogHarness();
    log.append(SCOPE, KEY, {
      type: 'turn.prompt',
      input: [{ type: 'text', text: 'old' }],
      origin: { kind: 'user' },
    });
    await log.flush();
    await log.rewrite(SCOPE, KEY, [
      {
        type: 'metadata',
        protocol_version: WIRE_PROTOCOL_VERSION,
        created_at: 1,
      },
      {
        type: 'turn.prompt',
        input: [{ type: 'text', text: 'new' }],
        origin: { kind: 'user' },
      },
    ]);
    log.append(SCOPE, KEY, {
      type: 'turn.prompt',
      input: [{ type: 'text', text: 'later' }],
      origin: { kind: 'user' },
    });
    await log.flush();

    const lines = await readLines(join(dir, SCOPE, KEY));
    expect(lines.map((line) => JSON.parse(line)['type'])).toEqual([
      'metadata',
      'turn.prompt',
      'turn.prompt',
    ]);
    expect(JSON.parse(lines[1]!)['input'][0]['text']).toBe('new');
    expect(JSON.parse(lines[2]!)['input'][0]['text']).toBe('later');
  });

  it('rewrites already flushed records from the beginning', async () => {
    const { dir, log } = await createFileAppendLogHarness();
    log.append(SCOPE, KEY, {
      type: 'turn.prompt',
      input: [{ type: 'text', text: 'old' }],
      origin: { kind: 'user' },
    });
    await log.flush();

    await log.rewrite(SCOPE, KEY, [
      {
        type: 'metadata',
        protocol_version: WIRE_PROTOCOL_VERSION,
        created_at: 1,
      },
      {
        type: 'turn.prompt',
        input: [{ type: 'text', text: 'new' }],
        origin: { kind: 'user' },
      },
    ]);
    await log.flush();

    const lines = await readLines(join(dir, SCOPE, KEY));
    expect(lines.map((line) => JSON.parse(line)['type'])).toEqual([
      'metadata',
      'turn.prompt',
    ]);
    expect(JSON.parse(lines[1]!)['input'][0]['text']).toBe('new');
  });

  it('flushes pending records on close', async () => {
    const { dir, log } = await createFileAppendLogHarness();

    log.append(SCOPE, KEY, {
      type: 'turn.prompt',
      input: [{ type: 'text', text: 'late' }],
      origin: { kind: 'user' },
    });
    await log.close();

    const lines = await readLines(join(dir, SCOPE, KEY));
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!)['type']).toBe('turn.prompt');
  });

  it('propagates write failures from flush', async () => {
    const dir = await makeDir('wire-jsonl-test');
    await mkdir(join(dir, SCOPE, KEY), { recursive: true });
    const log = createAppendLogHarness(new FileStorageService(dir));

    log.append(SCOPE, KEY, {
      type: 'turn.prompt',
      input: [{ type: 'text', text: 'first' }],
      origin: { kind: 'user' },
    });

    await expect(log.flush()).rejects.toBeInstanceOf(Error);
  });
});

describe('wire record append-log persistence', () => {
  it('can be backed by the same IAppendLogStore contract as file persistence', async () => {
    const storage = new InMemoryStorageService();
    const log = createAppendLogHarness(storage);

    log.append<WireRecord>(SCOPE, KEY, {
      type: 'turn.prompt',
      input: [{ type: 'text', text: 'one' }],
      origin: { kind: 'user' },
    });
    await log.flush();
    await log.rewrite<WireRecord>(SCOPE, KEY, [
      {
        type: 'metadata',
        protocol_version: WIRE_PROTOCOL_VERSION,
        created_at: 1,
      },
    ]);

    expect(await collect<WireRecord>(log)).toEqual([
      {
        type: 'metadata',
        protocol_version: WIRE_PROTOCOL_VERSION,
        created_at: 1,
      },
    ]);
  });
});

describe('WireService seal', () => {
  it('appends the metadata envelope to an empty log', async () => {
    const { dir, log } = await createFileAppendLogHarness();
    const svc = createAgentWireHarness(log);

    await svc.seal();
    await log.close();

    const lines = await readLines(join(dir, SCOPE, KEY));
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!)).toMatchObject({
      type: 'metadata',
      protocol_version: WIRE_PROTOCOL_VERSION,
    });
  });

  it('is a no-op on a non-empty log', async () => {
    const { dir, log } = await createFileAppendLogHarness();
    log.append(SCOPE, KEY, {
      type: 'turn.prompt',
      input: [{ type: 'text', text: 'existing' }],
      origin: { kind: 'user' },
    });
    await log.flush();
    const svc = createAgentWireHarness(log);

    await svc.seal();
    await log.close();

    const lines = await readLines(join(dir, SCOPE, KEY));
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!)['type']).toBe('turn.prompt');
  });

  it('seals only once across repeated calls', async () => {
    const { dir, log } = await createFileAppendLogHarness();
    const svc = createAgentWireHarness(log);

    await svc.seal();
    await svc.seal();
    await log.close();

    const lines = await readLines(join(dir, SCOPE, KEY));
    expect(lines).toHaveLength(1);
  });

  it('journal read after seal keeps the sealed log untouched', async () => {
    const { dir, log } = await createFileAppendLogHarness();
    const svc = createAgentWireHarness(log);

    await svc.seal();
    await drainJournal(svc);
    await log.close();

    const lines = await readLines(join(dir, SCOPE, KEY));
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!)).toMatchObject({
      type: 'metadata',
      protocol_version: WIRE_PROTOCOL_VERSION,
    });
  });
});

describe('WireService migration rewrite', () => {
  async function seedLegacyLog(storage: InMemoryStorageService): Promise<IAppendLogStore> {
    const log = createAppendLogHarness(storage);
    log.append<WireRecord>(SCOPE, KEY, {
      type: 'metadata',
      protocol_version: '1.0',
      created_at: 1,
    });
    log.append<WireRecord>(SCOPE, KEY, {
      type: 'turn.prompt',
      input: [{ type: 'text', text: 'hi' }],
      origin: { kind: 'user' },
    });
    await log.flush();
    return log;
  }

  it('journal read resolves only after the migration rewrite is durable', async () => {
    const storage = new InMemoryStorageService();
    const log = await seedLegacyLog(storage);
    let markWriteStarted!: () => void;
    const writeStarted = new Promise<void>((resolve) => {
      markWriteStarted = resolve;
    });
    let releaseWrite!: () => void;
    const writeGate = new Promise<void>((resolve) => {
      releaseWrite = resolve;
    });
    const originalWrite = storage.write.bind(storage);
    storage.write = async (...args) => {
      markWriteStarted();
      await writeGate;
      return originalWrite(...args);
    };

    const svc = createAgentWireHarness(log);
    let drained = false;
    const journalPromise = drainJournal(svc).then(() => {
      drained = true;
    });
    await writeStarted;
    expect(drained).toBe(false);

    releaseWrite();
    await journalPromise;

    const records = await collect<WireRecord>(log);
    expect(records[0]).toMatchObject({
      type: 'metadata',
      protocol_version: WIRE_PROTOCOL_VERSION,
    });
  });

  it('does not report external modification when an own record lands while restore chains are read', async () => {
    const { dir, log, storage } = await createFileAppendLogHarness();
    const svc = createAgentWireHarness(log, storage);
    await svc.seal();
    await svc.flush();
    await svc.readRestoreChains();

    const originalReadStream = storage.readStream.bind(storage);
    storage.readStream = async function* (scope, key, range) {
      yield* originalReadStream(scope, key, range);
      svc.appendRecord({
        type: 'mcp.server_failed',
        agentId: 'main',
        serverName: 'slow-server',
        transport: 'http',
        error: 'MCP server slow-server is not enabled',
      });
      await svc.flush();
    };

    const chains = await svc.readRestoreChains();

    expect(svc.externallyModified()).toBe(false);
    expect(chains.journal.at(-1)).toMatchObject({ type: 'metadata' });
    expect(await readLines(join(dir, SCOPE, KEY))).toHaveLength(2);
  });

  it('completes a deferred migration before appending', async () => {
    const storage = new InMemoryStorageService();
    const log = await seedLegacyLog(storage);
    const locks = new InMemorySessionLockService();
    const hold = locks.hold.bind(locks);
    let occupied = true;
    locks.hold = (sessionId) => {
      if (occupied) throw sessionOccupiedError(sessionId);
      hold(sessionId);
    };
    const svc = createAgentWireHarness(log, storage, locks);

    await drainJournal(svc);
    expect((await collect<WireRecord>(log))[0]).toMatchObject({ protocol_version: '1.0' });

    svc.appendRecord({
      type: 'turn.prompt',
      input: [{ type: 'text', text: 'blocked' }],
      origin: { kind: 'user' },
    });
    await svc.drainPersisted();
    await expect(svc.flush()).rejects.toThrow('Wire journal migration did not complete');
    expect(await collect<WireRecord>(log)).toHaveLength(2);

    occupied = false;
    svc.appendRecord({
      type: 'turn.prompt',
      input: [{ type: 'text', text: 'after' }],
      origin: { kind: 'user' },
    });
    await svc.drainPersisted();
    await log.flush();

    const records = await collect<WireRecord>(log);
    expect(records[0]).toMatchObject({
      type: 'metadata',
      protocol_version: WIRE_PROTOCOL_VERSION,
    });
    expect(records.at(-1)).toMatchObject({ type: 'turn.prompt' });
    await expect(drainJournal(svc)).resolves.toHaveLength(3);
  });

  it('journal read propagates a migration rewrite failure', async () => {
    const storage = new InMemoryStorageService();
    const log = await seedLegacyLog(storage);
    storage.write = async () => {
      throw new Error('disk full');
    };

    const svc = createAgentWireHarness(log);

    await expect(drainJournal(svc)).rejects.toThrow('disk full');
  });
});

describe('WireService with two clients on one journal', () => {
  function promptRecord(text: string): WireRecord {
    return { type: 'turn.prompt', input: [{ type: 'text', text }], origin: { kind: 'user' } };
  }

  async function promptTextsOnDisk(dir: string): Promise<string[]> {
    const records = (await readLines(join(dir, SCOPE, KEY))).map(
      (line) => JSON.parse(line) as { type: string; input?: Array<{ text?: string }> },
    );
    return records
      .filter((record) => record.type === 'turn.prompt')
      .map((record) => record.input?.[0]?.text ?? '');
  }

  async function heldBackByAnotherClient(): Promise<{
    readonly dir: string;
    readonly owner: IWireService;
    readonly client: IWireService;
    readonly ownerReleasesSession: () => void;
    readonly closeClient: () => Promise<void>;
  }> {
    const dir = await makeDir('wire-two-clients');
    const ownerStorage = new FileStorageService(dir);
    const owner = createAgentWireHarness(createAppendLogHarness(ownerStorage), ownerStorage);
    await owner.seal();
    await owner.flush();

    const storage = new FileStorageService(dir);
    const log = createAppendLogHarness(storage);
    const locks = new InMemorySessionLockService();
    const hold = locks.hold.bind(locks);
    let occupied = true;
    locks.hold = (sessionId) => {
      if (occupied) throw sessionOccupiedError(sessionId);
      hold(sessionId);
    };
    const clientScope = new DisposableStore();
    disposables.push(clientScope);
    const ix = clientScope.add(new TestInstantiationService());
    ix.stub(ISessionLockService, locks);
    const client = registerTestAgentWire(ix, SCOPE, {
      log,
      storage,
      logger: noopLogger,
      telemetry: noopTelemetryService,
    });
    await drainJournal(client);
    client.appendRecord(promptRecord('held back by the client'));
    await client.flush();
    expect(await promptTextsOnDisk(dir)).toEqual([]);
    return {
      dir,
      owner,
      client,
      ownerReleasesSession: () => {
        occupied = false;
      },
      closeClient: async () => {
        clientScope.dispose();
        await log.drainRetirements();
      },
    };
  }

  const persistHeldBackRecords = {
    'flushing the open client': (clients: { client: IWireService }) => clients.client.flush(),
    'closing the client': (clients: { closeClient: () => Promise<void> }) => clients.closeClient(),
  };

  it.each(Object.entries(persistHeldBackRecords))(
    'drops held-back records on %s once the session owner changed the journal',
    async (_label, persist) => {
      const clients = await heldBackByAnotherClient();

      clients.owner.appendRecord(promptRecord('written by the owner'));
      await clients.owner.flush();
      clients.ownerReleasesSession();
      await persist(clients);

      expect(await promptTextsOnDisk(clients.dir)).toEqual(['written by the owner']);
    },
  );

  it.each(Object.entries(persistHeldBackRecords))(
    'appends held-back records on %s once the session owner releases it unchanged',
    async (_label, persist) => {
      const clients = await heldBackByAnotherClient();

      clients.ownerReleasesSession();
      await persist(clients);

      expect(await promptTextsOnDisk(clients.dir)).toEqual(['held back by the client']);
    },
  );
});

describe('WireService corruption repair on disk', () => {
  async function seedCorruptJournal(dir: string, raw: string): Promise<void> {
    await mkdir(join(dir, SCOPE), { recursive: true });
    await writeFile(join(dir, SCOPE, KEY), raw);
  }

  it('restores from the valid prefix and heals the file with a byte-identical backup', async () => {
    const { dir, log, storage } = await createFileAppendLogHarness();
    const metadata = JSON.stringify({
      type: 'metadata',
      protocol_version: WIRE_PROTOCOL_VERSION,
      created_at: 1,
    });
    const kept = JSON.stringify({ type: 'wire.test.kept', time: 2 });
    const raw = `${metadata}\n${kept}\nGARBAGE\n${JSON.stringify({ type: 'wire.test.dropped', time: 3 })}\n`;
    await seedCorruptJournal(dir, raw);
    const svc = createAgentWireHarness(log, storage);

    const yielded = await drainJournal(svc);
    await log.close();

    expect(yielded).toEqual([
      { type: 'metadata', protocol_version: WIRE_PROTOCOL_VERSION, created_at: 1 },
      { type: 'wire.test.kept', time: 2 },
    ]);
    expect(await readFile(join(dir, SCOPE, KEY), 'utf8')).toBe(`${metadata}\n${kept}\n`);
    expect(await readFile(join(dir, SCOPE, `${KEY}.bak`), 'utf8')).toBe(raw);
  });

  it('heals a torn final line left by a disk-full crash', async () => {
    const { dir, log, storage } = await createFileAppendLogHarness();
    const metadata = JSON.stringify({
      type: 'metadata',
      protocol_version: WIRE_PROTOCOL_VERSION,
      created_at: 1,
    });
    const kept = JSON.stringify({ type: 'wire.test.kept', time: 2 });
    const torn = JSON.stringify({ type: 'wire.test.torn', time: 3 }).slice(0, 12);
    await seedCorruptJournal(dir, `${metadata}\n${kept}\n${torn}`);
    const svc = createAgentWireHarness(log, storage);

    const yielded = await drainJournal(svc);
    await log.close();

    expect(yielded).toEqual([
      { type: 'metadata', protocol_version: WIRE_PROTOCOL_VERSION, created_at: 1 },
      { type: 'wire.test.kept', time: 2 },
    ]);
    expect(await readFile(join(dir, SCOPE, KEY), 'utf8')).toBe(`${metadata}\n${kept}\n`);
    expect(await readFile(join(dir, SCOPE, `${KEY}.bak`), 'utf8')).toBe(
      `${metadata}\n${kept}\n${torn}`,
    );
  });
});
