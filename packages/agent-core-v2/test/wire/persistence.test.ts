import { randomBytes } from 'node:crypto';
import { mkdir, open, readFile, rename, rm, writeFile, type FileHandle } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'pathe';

import { afterEach, describe, expect, it } from 'vitest';

import { DisposableStore } from '#/_base/di/lifecycle';
import { TestInstantiationService } from '#/_base/di/test';
import {
  WIRE_PROTOCOL_VERSION,
  IFileSystemStorageService,
  IAppendLogStore,
  type WireRecord,
} from '#/index';
import { IWireService } from '#/wire/wire';
import { WireService } from '#/wire/wireService';
import type { IAgentBlobService } from '#/agent/blob/agentBlobService';
import { noopTelemetryService } from '#/app/telemetry/telemetry';
import { FileStorageService } from '#/persistence/backends/node-fs/fileStorageService';
import { sessionOccupiedError, ISessionLockService } from '#/persistence/interface/sessionLock';
import { InMemorySessionLockService } from '#/persistence/backends/memory/sessionLockService';
import { InMemoryStorageService } from '#/persistence/backends/memory/inMemoryStorageService';

import { registerAppendLogStore } from '../persistence/appendLog';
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
  registerAppendLogStore(ix);
  return ix.get(IAppendLogStore);
}

function createAgentWireHarness(
  log: IAppendLogStore,
  storage?: IFileSystemStorageService,
  locks?: ISessionLockService,
  blob?: IAgentBlobService,
): IWireService {
  const disposable = new DisposableStore();
  disposables.push(disposable);

  const ix = disposable.add(new TestInstantiationService());
  if (locks !== undefined) ix.stub(ISessionLockService, locks);
  return registerTestAgentWire(ix, SCOPE, {
    log,
    storage,
    blob,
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

describe('durable wire spans', () => {
  const prompt: WireRecord = { type: 'turn.prompt', input: [{ type: 'text', text: '你好' }], origin: { kind: 'user' } };
  const sameSizeRewrite = (text: string) => {
    const changed = text.replace('你好', '你').replace('你好', '你好好');
    expect(Buffer.byteLength(changed)).toBe(Buffer.byteLength(text));
    expect(changed).not.toBe(text);
    return changed;
  };
  const replaceJournal = async (path: string) => {
    await writeFile(`${path}.swap`, sameSizeRewrite(await readFile(path, 'utf8')));
    await rename(`${path}.swap`, path);
  };

  it('locates committed physical lines and rejects stale views after undo and same-size replacement', async () => {
    const { dir, log, storage } = await createFileAppendLogHarness();
    const svc = createAgentWireHarness(log, storage);
    await svc.seal();
    const path = join(dir, SCOPE, KEY);
    const header = await readFile(path, 'utf8');
    const first = `${header}\r\n${JSON.stringify(prompt)}\r\n`;
    await writeFile(path, first);
    await svc.open();
    const initial = svc.spanView?.();
    expect(initial?.get(2)).toMatchObject({ rawLine: 3, start: Buffer.byteLength(header) + 2, end: Buffer.byteLength(first) });
    svc.appendRecord(prompt);
    expect(initial?.get(2)).toBeUndefined();
    expect(svc.spanView?.()?.get(3)).toBeUndefined();
    await svc.flush();
    const appended = svc.spanView?.();
    const bytes = await readFile(path);
    expect(appended?.get(3)).toMatchObject({ rawLine: 4, start: Buffer.byteLength(first), end: bytes.length });
    await svc.switchBranch({ turns: 1 });
    expect(appended?.get(3)).toBeUndefined();
    const switched = svc.spanView?.();
    expect(switched?.get(2)?.revision.branch).toBe('b1');
    await writeFile(path, (await readFile(path, 'utf8')).replace('你好', '世界'));
    expect(switched?.get(2)).toBeUndefined();
    expect(svc.spanView?.()).toBeUndefined();
  });

  const expectFlushFailure = async (flush: Promise<void>) => {
    await expect(flush).rejects.toBeInstanceOf(Error);
  };
  const expectPartialWrite = async (flush: Promise<void>) => {
    await expectFlushFailure(flush);
    await expect(flush).rejects.toThrow('partial write');
  };

  it.each([
    { mode: 'success', rewrite: true, failFirstSync: false },
    { mode: 'retry', rewrite: true, failFirstSync: true },
    { mode: 'clean retry', rewrite: false, failFirstSync: true },
  ])('only keeps journal spans when the prefix survives sync: $mode', async ({ rewrite, failFirstSync }) => {
    const { dir, log, storage } = await createFileAppendLogHarness();
    const svc = createAgentWireHarness(log, storage);
    await svc.open();
    svc.appendRecord(prompt);
    svc.appendRecord(prompt);
    await svc.flush();
    const path = join(dir, SCOPE, KEY);
    const changed = sameSizeRewrite(await readFile(path, 'utf8'));
    const editor = await open(path, 'r+');
    const proto: FileHandle = Object.getPrototypeOf(editor);
    const sync = proto.sync;
    let synced = false;
    try {
      const { ino } = await editor.stat();
      proto.sync = async function () {
        await sync.call(this);
        if (synced || (await this.stat()).ino !== ino) return;
        synced = true;
        if (rewrite) {
          await editor.write(changed, 0);
          await editor.utimes(1, 1);
        }
        if (failFirstSync) throw new Error('sync failed');
      };
      svc.appendRecord(prompt);
      if (failFirstSync) await expectFlushFailure(svc.flush());
      await svc.flush();
    } finally {
      proto.sync = sync;
      await editor.close();
    }
    expect(synced).toBe(true);
    expect(svc.externallyModified()).toBe(rewrite);
    const view = svc.spanView?.();
    expect(view && view.get(4) !== undefined).toBe(rewrite ? undefined : true);
  });

  it('only locates records on the journal that received the write: after migration', async () => {
    const { dir, log, storage } = await createFileAppendLogHarness();
    const svc = createAgentWireHarness(log, storage);
    const path = join(dir, SCOPE, KEY);
    await log.rewrite(SCOPE, KEY, [prompt, prompt]);
    const write = storage.write.bind(storage);
    storage.write = async (scope, key, bytes, options) => {
      await write(scope, key, bytes, options);
      if (key === KEY) await replaceJournal(path);
    };
    await svc.open();
    await svc.flush();
    expect(svc.spanView?.()).toBeUndefined();
    expect(svc.externallyModified()).toBe(true);
  });

  it.each([
    { when: 'before append', partial: false, replaceAt: 'before append' },
    { when: 'after append', partial: false, replaceAt: 'after append' },
    { when: 'between retries', partial: true, replaceAt: 'between retries' },
    { when: 'normal retry', partial: true, replaceAt: undefined },
  ])('only locates records on the journal that received the write: $when', async ({ partial, replaceAt }) => {
    const { dir, log, storage } = await createFileAppendLogHarness();
    const svc = createAgentWireHarness(log, storage);
    const path = join(dir, SCOPE, KEY);
    await svc.open();
    svc.appendRecord(prompt);
    svc.appendRecord(prompt);
    await svc.flush();
    expect(svc.spanView?.()?.get(2)).toBeDefined();
    const append = storage.append.bind(storage);
    storage.append = async (scope, key, bytes, options) => {
      if (replaceAt === 'before append') await replaceJournal(path);
      await append(scope, key, partial ? bytes.subarray(0, 19) : bytes, options);
      if (partial) throw new Error('partial write');
      if (replaceAt === 'after append') await replaceJournal(path);
    };
    svc.appendRecord(prompt);
    if (partial) {
      await expectPartialWrite(svc.flush());
      storage.append = append;
      if (replaceAt === 'between retries') await replaceJournal(path);
    }
    await svc.flush();
    const view = svc.spanView?.();
    const span = view?.get(4);
    expect(view === undefined).toBe(replaceAt !== undefined);
    expect(svc.externallyModified()).toBe(replaceAt !== undefined);
    expect(span && (await readFile(path)).subarray(span.start, span.end).toString()).toBe(
      replaceAt === undefined ? `${JSON.stringify(prompt)}\n` : undefined,
    );
  });

  it('reads an unterminated tail as an observer and never publishes its local append', async () => {
    const { log, storage, dir } = await createFileAppendLogHarness();
    const svc = createAgentWireHarness(log, storage);
    await svc.seal();
    const path = join(dir, SCOPE, KEY);
    const header = await readFile(path, 'utf8');
    const content = header + JSON.stringify(prompt);
    await writeFile(path, content);
    if (!(svc instanceof WireService)) throw new Error('Expected a file wire');
    await svc.openReadOnly();
    expect(svc.spanView()?.get(2)).toMatchObject({ start: Buffer.byteLength(header), end: Buffer.byteLength(content) });
    svc.appendRecord(prompt);
    await svc.flush();
    expect(svc.spanView()?.get(3)).toBeUndefined();
    expect(await readFile(path, 'utf8')).toBe(content);
  });

  it('reads a concurrent append by exact byte range without rescanning the journal', async () => {
    const { log, storage } = await createFileAppendLogHarness();
    const svc = createAgentWireHarness(log, storage);
    await svc.seal();
    let scans = 0;
    const stream = storage.readStream.bind(storage);
    storage.readStream = async function* (scope, key, range) {
      yield* stream(scope, key, range);
      if (!range && ++scans === 1) svc.appendRecord(prompt);
    };
    await svc.open();
    await svc.flush();
    const chains = svc.readRestoreChains();
    const view = svc.spanView?.();
    const { start, end } = view!.get(2)!;
    const chunks = [];
    for await (const chunk of storage.readStream(SCOPE, KEY, { start, end: end - 1 })) chunks.push(chunk);
    expect(Buffer.concat(chunks).toString()).toBe(`${JSON.stringify(prompt)}\n`);
    expect(view?.current()).toBe(true);
    expect(svc.readRestoreChains()).toBe(chains);
    expect(scans).toBe(1);
  });

  it('binds the view to a directly appended switch before any chain reader runs', async () => {
    const { log, storage } = await createFileAppendLogHarness();
    const svc = createAgentWireHarness(log, storage);
    await svc.open();
    svc.appendRecord({ type: 'agent.switched', branch: 'side', base: { branch: 'main', line: 1 } });
    await svc.flush();
    expect(svc.spanView?.()?.revision.branch).toBe('side');
  });

  it('rejects a mixed batch with a foreign record between local appends', async () => {
    const { log, storage } = await createFileAppendLogHarness();
    const svc = createAgentWireHarness(log, storage);
    await svc.open();
    svc.appendRecord(prompt);
    log.append(SCOPE, KEY, { type: 'context.clear' });
    svc.appendRecord(prompt);
    await svc.flush();
    expect(svc.spanView?.()).toBeUndefined();
    await svc.open();
    expect(svc.spanView?.()?.get(4)?.rawLine).toBe(4);
  });

  it.each(['', 'broken\n'])('locates the rewritten journal after migration or repair: %j', async (tail) => {
    const { dir, log, storage } = await createFileAppendLogHarness();
    const svc = createAgentWireHarness(log, storage);
    await log.rewrite(SCOPE, KEY, [prompt]);
    const path = join(dir, SCOPE, KEY);
    if (tail) await writeFile(path, tail, { flag: 'a' });
    await svc.open();
    const bytes = await readFile(path);
    const view = svc.spanView?.();
    expect(view?.get(2)).toMatchObject({ rawLine: 2, start: bytes.indexOf(10) + 1, end: bytes.length });
    expect(view?.get(3)).toBeUndefined();
    expect(JSON.parse(bytes.subarray(view!.get(2)!.start).toString())).toEqual((await drainJournal(svc))[1]);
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

  it('does not report external modification when an own record lands while the replica is opened', async () => {
    const { dir, log, storage } = await createFileAppendLogHarness();
    const svc = createAgentWireHarness(log, storage);
    await svc.seal();
    await svc.flush();

    let scans = 0;
    const originalReadStream = storage.readStream.bind(storage);
    storage.readStream = async function* (scope, key, range) {
      scans += 1;
      yield* originalReadStream(scope, key, range);
      if (scans > 1) return;
      svc.appendRecord({
        type: 'mcp.server_failed',
        agentId: 'main',
        serverName: 'slow-server',
        transport: 'http',
        error: 'MCP server slow-server is not enabled',
      });
    };

    await svc.open();
    await svc.flush();
    const chains = svc.readRestoreChains();

    expect(svc.externallyModified()).toBe(false);
    expect(chains.journal.map((record) => record.type)).toEqual(['metadata', 'mcp.server_failed']);
    expect(await readLines(join(dir, SCOPE, KEY))).toHaveLength(2);

    const again = svc.readRestoreChains();
    expect(again).toBe(chains);
    expect(scans).toBe(1);
  });

  it('completes a deferred migration before appending and retains records appended while blocked', async () => {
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
    await svc.flush();

    const records = await collect<WireRecord>(log);
    expect(records[0]).toMatchObject({
      type: 'metadata',
      protocol_version: WIRE_PROTOCOL_VERSION,
    });
    expect(records.slice(2).map((record) => (record['input'] as [{ text: string }])[0]!.text)).toEqual([
      'blocked',
      'after',
    ]);
    expect(svc.readRestoreChains().journal).toEqual(records);
    expect(svc.lineCount()).toBe(4);
  });

  it('retains a failed migration rewrite in the write buffer and retries it on flush', async () => {
    const storage = new InMemoryStorageService();
    const log = await seedLegacyLog(storage);
    const originalWrite = storage.write.bind(storage);
    let fail = true;
    storage.write = async (...args) => {
      if (fail) throw new Error('disk full');
      return originalWrite(...args);
    };

    const svc = createAgentWireHarness(log);

    await expect(drainJournal(svc)).resolves.toHaveLength(2);
    await expect(svc.flush()).rejects.toThrow('disk full');

    fail = false;
    await svc.flush();
    expect((await collect<WireRecord>(log))[0]).toMatchObject({
      type: 'metadata',
      protocol_version: WIRE_PROTOCOL_VERSION,
    });
  });

  it('numbers replica entries by migrated lines when an envelope-less v1.4 rewrite is deferred', async () => {
    const { dir, log, storage } = await createFileAppendLogHarness();
    await mkdir(join(dir, SCOPE), { recursive: true });
    const legacyLines = [
      JSON.stringify({ type: 'goal.create', goalId: 'g1', objective: 'legacy', time: 7 }),
      JSON.stringify({ type: 'wire.test.legacy', time: 8 }),
    ];
    await writeFile(join(dir, SCOPE, KEY), `${legacyLines.join('\n')}\n`);
    const locks = new InMemorySessionLockService();
    const hold = locks.hold.bind(locks);
    let occupied = true;
    locks.hold = (sessionId) => {
      if (occupied) throw sessionOccupiedError(sessionId);
      hold(sessionId);
    };
    const svc = createAgentWireHarness(log, storage, locks);

    let scans = 0;
    const originalReadStream = storage.readStream.bind(storage);
    storage.readStream = async function* (scope, key, range) {
      scans += 1;
      yield* originalReadStream(scope, key, range);
    };
    await svc.open();
    expect(scans).toBe(1);
    expect(svc.lineCount()).toBe(3);
    expect(svc.readRestoreChains().journal.map((record) => record.type)).toEqual([
      'metadata',
      'goal.create',
      'wire.test.legacy',
    ]);

    svc.appendRecord({ type: 'wire.test.appended', time: 9 });
    expect(svc.lineCount()).toBe(4);
    await expect(svc.flush()).rejects.toThrow('Wire journal migration did not complete');
    expect(await readLines(join(dir, SCOPE, KEY))).toHaveLength(2);

    occupied = false;
    await svc.flush();
    const onDisk = (await readLines(join(dir, SCOPE, KEY))).map((line) => JSON.parse(line) as WireRecord);
    expect(onDisk.map((record) => record.type)).toEqual([
      'metadata',
      'goal.create',
      'wire.test.legacy',
      'wire.test.appended',
    ]);
    expect(svc.readRestoreChains().journal).toEqual(onDisk);
    expect(scans).toBe(1);
  });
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

describe('WireService replica', () => {
  const metadata = () => ({
    type: 'metadata',
    protocol_version: WIRE_PROTOCOL_VERSION,
    min_protocol_version: WIRE_PROTOCOL_VERSION,
    created_at: 1,
  });
  const prompt = (turnId: number): WireRecord => ({
    type: 'turn.prompt',
    agentId: 'main',
    input: [{ type: 'text', text: `turn ${turnId}` }],
    origin: { kind: 'user' },
    turnId,
    promptId: `p-${turnId}`,
    trigger: 'normal',
    time: turnId + 2,
  });

  it('derives every restore read and live append from the single open scan', async () => {
    const { log, storage } = await createFileAppendLogHarness();
    log.append(SCOPE, KEY, metadata());
    log.append(SCOPE, KEY, prompt(0));
    log.append(SCOPE, KEY, {
      type: 'task.started',
      agentId: 'main',
      info: { taskId: 'bash-1', kind: 'process', status: 'running', startedAt: 1, endedAt: null },
    });
    await log.flush();

    const svc = createAgentWireHarness(log, storage);
    await svc.seal();
    let scans = 0;
    const originalReadStream = storage.readStream.bind(storage);
    storage.readStream = async function* (scope, key, range) {
      scans += 1;
      yield* originalReadStream(scope, key, range);
    };
    await svc.open();
    expect(scans).toBe(1);

    const chains = svc.readRestoreChains();
    expect(chains.journal.map((record) => record.type)).toEqual(['metadata', 'turn.prompt', 'task.started']);
    expect((await svc.readTaskRestore()).journal.map((record) => record.type)).toEqual(['task.started']);
    expect(await drainJournal(svc)).toHaveLength(3);
    expect(svc.readHumanJournal().map(({ line }) => line)).toEqual([2]);
    expect(svc.readLoopChain().map(({ line }) => line)).toEqual([2]);
    expect(svc.readHumanChain().map(({ line }) => line)).toEqual([2]);

    svc.appendRecord(prompt(1));
    svc.appendRecord({
      type: 'task.terminated',
      agentId: 'main',
      info: { taskId: 'bash-1', kind: 'process', status: 'completed', startedAt: 1, endedAt: 2, exitCode: 0 },
    });
    await svc.flush();

    expect((await svc.readTaskRestore()).journal.map((record) => record.type)).toEqual([
      'task.started',
      'task.terminated',
    ]);
    expect(svc.readRestoreChains().restorable.map((record) => record.type)).toEqual([
      'metadata',
      'turn.prompt',
      'task.started',
      'turn.prompt',
      'task.terminated',
    ]);
    expect(scans).toBe(1);

    const switched = await svc.switchBranch({ turns: 1 });
    expect(switched).toMatchObject({ edgeLine: 6, forkLine: 3 });
    expect(scans).toBe(2);
    expect(svc.readRestoreChains().restorable.map((record) => record.type)).toEqual([
      'metadata',
      'turn.prompt',
      'task.started',
      'turn.prompt',
    ]);
    expect((await svc.readTaskRestore()).restorable.map((record) => record.type)).toEqual(['task.started']);
    expect(scans).toBe(2);
  });

  it('reloads the replica once when the journal is externally modified', async () => {
    const { dir, log, storage } = await createFileAppendLogHarness();
    const svc = createAgentWireHarness(log, storage);
    await svc.seal();
    await svc.open();
    svc.appendRecord(prompt(0));
    await svc.flush();

    let scans = 0;
    const originalReadStream = storage.readStream.bind(storage);
    storage.readStream = async function* (scope, key, range) {
      scans += 1;
      yield* originalReadStream(scope, key, range);
    };
    await writeFile(join(dir, SCOPE, KEY), `${JSON.stringify(prompt(1))}\n`, { flag: 'a' });
    expect(svc.externallyModified()).toBe(true);
    expect(svc.readRestoreChains().journal).toHaveLength(2);
    expect(scans).toBe(0);

    await svc.readTaskRestore();
    expect(scans).toBe(1);
    expect(svc.externallyModified()).toBe(false);
    const chains = svc.readRestoreChains();
    expect(chains.journal.map((record) => record.type)).toEqual(['metadata', 'turn.prompt', 'turn.prompt']);
    expect(svc.readHumanJournal().map(({ line }) => line)).toEqual([2, 3]);

    await svc.readTaskRestore();
    expect(svc.readRestoreChains()).toBe(chains);
    expect(scans).toBe(1);
  });

  it('keeps replica line numbers stable when a deferred torn-tail repair completes before an append', async () => {
    const { dir, log, storage } = await createFileAppendLogHarness();
    await mkdir(join(dir, SCOPE), { recursive: true });
    await writeFile(
      join(dir, SCOPE, KEY),
      `${JSON.stringify(metadata())}\n${JSON.stringify(prompt(0))}\nGARBAGE\n`,
    );
    const locks = new InMemorySessionLockService();
    const hold = locks.hold.bind(locks);
    let occupied = true;
    locks.hold = (sessionId) => {
      if (occupied) throw sessionOccupiedError(sessionId);
      hold(sessionId);
    };
    const svc = createAgentWireHarness(log, storage, locks);
    await svc.open();
    expect(await readLines(join(dir, SCOPE, KEY))).toHaveLength(3);

    let scans = 0;
    const originalReadStream = storage.readStream.bind(storage);
    storage.readStream = async function* (scope, key, range) {
      scans += 1;
      yield* originalReadStream(scope, key, range);
    };
    occupied = false;
    svc.appendRecord({ type: 'turn.ended', agentId: 'main', turnId: 0, reason: 'completed', time: 9 });
    await svc.flush();

    expect(await readLines(join(dir, SCOPE, KEY))).toHaveLength(3);
    expect(svc.lineCount()).toBe(3);
    expect(svc.readHumanJournal().map(({ record, line }) => [record.type, line])).toEqual([
      ['turn.prompt', 2],
      ['turn.ended', 3],
    ]);
    expect(svc.readRestoreChains().journal.map((record) => record.type)).toEqual([
      'metadata',
      'turn.prompt',
      'turn.ended',
    ]);
    expect(scans).toBe(0);
  });

  it('retries a failed blob write before rescanning an externally modified journal instead of dropping it from the replica', async () => {
    const { dir, log, storage } = await createFileAppendLogHarness();
    let failBlob = true;
    const blob: IAgentBlobService = {
      _serviceBrand: undefined,
      dehydrateParts: (parts) => ({
        parts,
        blobs: [{ hash: 'h-rescan', data: new Uint8Array([1, 2, 3]) }],
      }),
      writeBlobs: async () => {
        if (failBlob) throw new Error('blob disk full');
      },
      loadParts: async (parts) => parts,
      isBlobRef: () => false,
    };
    const svc = createAgentWireHarness(log, storage, undefined, blob);
    await svc.seal();
    await svc.open();

    svc.appendRecord({ ...prompt(0), parts: [{ type: 'text', text: 'image' }] }, (record, transform) => ({
      ...record,
      parts: transform(record['parts'] as readonly unknown[]),
    }));
    await expect(svc.flush()).rejects.toThrow('blob disk full');
    expect(svc.lineCount()).toBe(2);

    await writeFile(join(dir, SCOPE, KEY), `${JSON.stringify(prompt(99))}\n`, { flag: 'a' });
    expect(svc.externallyModified()).toBe(true);

    let scans = 0;
    const originalReadStream = storage.readStream.bind(storage);
    storage.readStream = async function* (scope, key, range) {
      scans += 1;
      yield* originalReadStream(scope, key, range);
    };

    await expect(svc.readTaskRestore()).rejects.toThrow('blob disk full');
    expect(scans).toBe(0);
    expect(svc.lineCount()).toBe(2);
    expect(svc.readRestoreChains().journal.map((record) => record['turnId'] ?? record.type)).toEqual(['metadata', 0]);

    svc.appendRecord(prompt(1));
    failBlob = false;
    await svc.readTaskRestore();

    expect(scans).toBe(1);
    expect(svc.externallyModified()).toBe(false);
    expect(svc.lineCount()).toBe(4);
    const onDisk = (await collect<WireRecord>(log)).map((record) => record['turnId'] ?? record.type);
    expect(onDisk).toEqual(['metadata', 99, 0, 1]);
    expect(svc.readRestoreChains().journal.map((record) => record['turnId'] ?? record.type)).toEqual(onDisk);
    expect(svc.readHumanJournal().map(({ line }) => line)).toEqual([2, 3, 4]);
  });

  it('replaces a stale deferred migration rewrite on external rescan instead of stacking a second rewrite over buffered appends', async () => {
    const { dir, log, storage } = await createFileAppendLogHarness();
    await mkdir(join(dir, SCOPE), { recursive: true });
    await writeFile(join(dir, SCOPE, KEY), `${JSON.stringify(prompt(0))}\n`);

    const locks = new InMemorySessionLockService();
    const hold = locks.hold.bind(locks);
    let occupied = true;
    locks.hold = (sessionId) => {
      if (occupied) throw sessionOccupiedError(sessionId);
      hold(sessionId);
    };
    const svc = createAgentWireHarness(log, storage, locks);
    await svc.open();
    expect(svc.lineCount()).toBe(2);

    svc.appendRecord(prompt(1));
    await expect(svc.flush()).rejects.toThrow('Wire journal migration did not complete');

    await writeFile(join(dir, SCOPE, KEY), `${JSON.stringify(prompt(99))}\n`, { flag: 'a' });
    expect(svc.externallyModified()).toBe(true);

    let rewrites = 0;
    const originalWrite = storage.write.bind(storage);
    storage.write = async (scope, key, data, options) => {
      if (key === KEY) rewrites += 1;
      return originalWrite(scope, key, data, options);
    };

    await svc.readTaskRestore();
    expect(svc.lineCount()).toBe(4);
    expect(svc.readRestoreChains().journal.map((record) => record['turnId'] ?? record.type)).toEqual(['metadata', 0, 99, 1]);

    occupied = false;
    await svc.flush();

    expect(rewrites).toBe(1);
    expect(svc.externallyModified()).toBe(false);
    expect(svc.lineCount()).toBe(4);
    const onDisk = (await collect<WireRecord>(log)).map((record) => record['turnId'] ?? record.type);
    expect(onDisk).toEqual(['metadata', 0, 99, 1]);
    expect(svc.readRestoreChains().journal.map((record) => record['turnId'] ?? record.type)).toEqual(onDisk);
  });

  it('rescans an externally modified journal after a failed migration write without latching the append log read path', async () => {
    const { dir, log, storage } = await createFileAppendLogHarness();
    await mkdir(join(dir, SCOPE), { recursive: true });
    await writeFile(join(dir, SCOPE, KEY), `${JSON.stringify(prompt(0))}\n`);

    let failWrite = true;
    let rewrites = 0;
    const originalWrite = storage.write.bind(storage);
    storage.write = async (scope, key, data, options) => {
      if (key === KEY) {
        if (failWrite) throw Object.assign(new Error('migration disk full'), { code: 'ENOSPC' });
        rewrites += 1;
      }
      return originalWrite(scope, key, data, options);
    };
    const svc = createAgentWireHarness(log, storage);
    await svc.open();
    expect(svc.lineCount()).toBe(2);

    svc.appendRecord(prompt(1));
    await expect(svc.flush()).rejects.toThrow('migration disk full');

    await writeFile(join(dir, SCOPE, KEY), `${JSON.stringify(prompt(99))}\n`, { flag: 'a' });
    expect(svc.externallyModified()).toBe(true);

    await svc.readTaskRestore();
    expect(svc.lineCount()).toBe(4);
    expect(svc.readRestoreChains().journal.map((record) => record['turnId'] ?? record.type)).toEqual(['metadata', 0, 99, 1]);

    failWrite = false;
    await svc.flush();

    expect(rewrites).toBe(1);
    expect(svc.externallyModified()).toBe(false);
    const onDisk = (await collect<WireRecord>(log)).map((record) => record['turnId'] ?? record.type);
    expect(onDisk).toEqual(['metadata', 0, 99, 1]);
    expect(svc.readRestoreChains().journal.map((record) => record['turnId'] ?? record.type)).toEqual(onDisk);
  });
});
