import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DisposableStore } from '#/_base/di/lifecycle';
import { SyncDescriptor } from '#/_base/di/descriptors';
import { TestInstantiationService } from '#/_base/di/test';
import { resetUnexpectedErrorHandler, setUnexpectedErrorHandler } from '#/_base/errors/unexpectedError';
import { ILogService, type LogPayload } from '#/_base/log/log';
import { IAgentBlobService } from '#/agent/blob/agentBlobService';
import { ITelemetryService, noopTelemetryService } from '#/app/telemetry/telemetry';
import type { ContentPart } from '@moonshot-ai/core/llm/message';
import { toCoreMessage } from '#human/message';
import { toLlmMessage, type Message as LegacyMessage } from '#/wire/message';
import { AppendLogStore } from '#/persistence/backends/node-fs/appendLogStore';
import { InMemoryStorageService } from '#/persistence/backends/memory/inMemoryStorageService';
import { IAppendLogStore } from '#/persistence/interface/appendLogStore';
import { ISessionLockService } from '#/persistence/interface/sessionLock';
import { IFileSystemStorageService, StorageError, StorageErrors } from '#/persistence/interface/storage';
import { WIRE_MIN_READER_VERSION, WIRE_PROTOCOL_VERSION } from '#/wire/migration/migration';
import { wireJournalBackupKey } from '#/wire/repair';
import { WireError, WireErrors } from '#/wire/errors';
import { IWireService } from '#/wire/wire';
import { AGENT_WIRE_RECORD_KEY, createWireMetadataRecord, type WireRecord } from '#/wire/record';
import type { WireService } from '#/wire/wireService';
import { normalizeLegacyTurnSteerRecords } from '#/wire/human';
import { WireTurnClock } from '#/wire/turnClock';

import { recordingWireLog, registerTestAgentWire, testWireScope, noopLogger } from './stubs';

const SCOPE = 'wire';
const KEY = 'journal-test';

let disposables: DisposableStore;
let ix: TestInstantiationService;
let wire: IWireService;
let log: IAppendLogStore;
let storage: InMemoryStorageService;

beforeEach(() => {
  disposables = new DisposableStore();
  ix = disposables.add(new TestInstantiationService());
  storage = new InMemoryStorageService();
  ix.set(ILogService, noopLogger);
  ix.stub(IFileSystemStorageService, storage);
  ix.set(IAppendLogStore, new SyncDescriptor(AppendLogStore));
  log = ix.get(IAppendLogStore);
  wire = registerTestAgentWire(ix, testWireScope(SCOPE, KEY), {
    log,
    storage,
    logger: noopLogger,
    telemetry: noopTelemetryService,
  });
});

afterEach(() => disposables.dispose());

async function readRecords(
  target: IAppendLogStore = log,
  scope = SCOPE,
  key = KEY,
): Promise<WireRecord[]> {
  const out: WireRecord[] = [];
  for await (const record of target.read<WireRecord>(testWireScope(scope, key), AGENT_WIRE_RECORD_KEY)) {
    out.push(record);
  }
  return out;
}

async function collect(journal: AsyncIterable<WireRecord>): Promise<WireRecord[]> {
  const out: WireRecord[] = [];
  for await (const record of journal) {
    out.push(record);
  }
  return out;
}

function wireOverLog(
  stubLog: IAppendLogStore,
  key: string,
  dependencies: { blob?: IAgentBlobService; storage?: IFileSystemStorageService; telemetry?: ITelemetryService } = {},
): IWireService {
  const stubIx = disposables.add(new TestInstantiationService());
  return registerTestAgentWire(stubIx, testWireScope(SCOPE, key), { log: stubLog, logger: noopLogger, ...dependencies });
}

describe('WireService seal', () => {
  it('writes the metadata envelope once and ignores repeated calls', async () => {
    await wire.seal();
    await wire.seal();

    expect(await readRecords()).toEqual([
      {
        type: 'metadata',
        protocol_version: WIRE_PROTOCOL_VERSION,
        min_protocol_version: WIRE_MIN_READER_VERSION,
        created_at: expect.any(Number),
      },
    ]);
  });

  it('does not seal a journal that already has records', async () => {
    log.append(testWireScope(SCOPE, KEY), AGENT_WIRE_RECORD_KEY, {
      type: 'wire.test.existing',
      time: 1,
    });
    await log.flush();

    await wire.seal();

    expect(await readRecords()).toEqual([{ type: 'wire.test.existing', time: 1 }]);
  });
});

describe('WireService read-only promotion', () => {
  it('buffers observing appends after the metadata envelope and persists them in order once writable', async () => {
    const observing = wire as WireService;
    await observing.openReadOnly();
    expect(observing.readOnly).toBe(true);
    expect(await readRecords()).toEqual([]);

    observing.appendRecord({ type: 'wire.test.profile', time: 1 });
    expect(await readRecords()).toEqual([]);

    ix.get(ISessionLockService).hold('test-session');
    observing.markWritable();
    expect(observing.readOnly).toBe(false);
    observing.appendRecord({ type: 'wire.test.prompt', time: 2 });
    await observing.flush();

    const expectedTypes = ['metadata', 'wire.test.profile', 'wire.test.prompt'];
    expect((await readRecords()).map((record) => record.type)).toEqual(expectedTypes);
    const fresh = wireOverLog(log, KEY);
    expect((await collect(fresh.readJournal())).map((record) => record.type)).toEqual(expectedTypes);
  });

  it('refuses promotion and rescans without stale buffered records when externally modified', async () => {
    const observing = wire as WireService;
    await observing.openReadOnly();
    observing.appendRecord({ type: 'wire.test.local-only', time: 1 });

    const external = `${JSON.stringify(createWireMetadataRecord())}\n${JSON.stringify({ type: 'wire.test.remote', time: 2 })}\n`;
    await storage.write(testWireScope(SCOPE, KEY), AGENT_WIRE_RECORD_KEY, new TextEncoder().encode(external));
    expect(observing.externallyModified()).toBe(true);

    ix.get(ISessionLockService).hold('test-session');
    observing.markWritable();
    expect(observing.readOnly).toBe(true);

    await observing.open();
    expect((await collect(observing.readJournal())).map((record) => record.type)).toEqual(['metadata', 'wire.test.remote']);
  });
});

describe('WireService appendRecord', () => {
  it('appends flat records without a dehydrator', async () => {
    const media: ContentPart[] = [
      { type: 'image_url', imageUrl: { url: 'data:image/png;base64,AAA' } },
      { type: 'audio_url', audioUrl: { url: 'https://example.com/a.mp3' } },
      { type: 'video_url', videoUrl: { url: 'ms://video-1', id: 'video-1' } },
    ];
    const records: WireRecord[] = [
      { type: 'turn.prompt', input: media, origin: { kind: 'user' }, time: 10 },
      { type: 'turn.steer', input: media, origin: { kind: 'user' }, time: 11 },
      { type: 'prompt.steered', content: media, time: 12 },
    ];
    for (const record of records) wire.appendRecord(record);

    expect(await readRecords()).toEqual(records);
    expect((await collect(wire.read())).slice(1)).toEqual(normalizeLegacyTurnSteerRecords(records));
  });

  it('dehydrates synchronously into the replica while physical writes wait on the blob gate', async () => {
    const offloaded: unknown[][] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const blob: IAgentBlobService = {
      _serviceBrand: undefined,
      dehydrateParts: (parts) => {
        offloaded.push([...parts]);
        return {
          parts: parts.map((part) => ({ type: 'blob_ref', part })) as unknown as ContentPart[],
          blobs: [{ hash: 'h1', data: new Uint8Array([1]) }],
        };
      },
      writeBlobs: () => gate,
      loadParts: async (parts) => parts,
      isBlobRef: () => false,
    };
    const records: WireRecord[] = [];
    const withBlob = wireOverLog(recordingWireLog(records), 'blob', { blob });
    await withBlob.seal();
    await withBlob.open();
    const expected = {
      type: 'wire.test.blob',
      parts: [{ type: 'blob_ref', part: { type: 'text', text: 'x' } }],
      time: 1,
    };

    withBlob.appendRecord(
      { type: 'wire.test.blob', parts: [{ type: 'text', text: 'x' }], time: 1 },
      (record, transform) => ({
        ...record,
        parts: transform(record['parts'] as readonly unknown[]),
      }),
    );
    withBlob.appendRecord({ type: 'wire.test.plain', time: 2 });

    expect(offloaded).toEqual([[{ type: 'text', text: 'x' }]]);
    expect(withBlob.readRestoreChains().journal.slice(1)).toEqual([
      expected,
      { type: 'wire.test.plain', time: 2 },
    ]);
    expect(withBlob.lineCount()).toBe(3);
    expect(records).toHaveLength(1);

    release();
    await withBlob.flush();
    expect(records.slice(1)).toEqual([expected, { type: 'wire.test.plain', time: 2 }]);
  });

  it('retains concurrent appends in the replica and on disk when a replica rescan fails', async () => {
    const records: WireRecord[] = [];
    const base = recordingWireLog(records);
    let entered!: () => void;
    const gateEntered = new Promise<void>((resolve) => { entered = resolve; });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let failRead = false;
    const gated: IAppendLogStore = {
      ...base,
      read: async function* <R>(scope: string, key: string, options?: Parameters<IAppendLogStore['read']>[2]) {
        if (failRead) {
          failRead = false;
          entered();
          await gate;
          throw new Error('transient read failure');
        }
        yield* base.read<R>(scope, key, options);
      },
    };
    const stub = wireOverLog(gated, 'scan-failure');
    await stub.seal();
    await stub.open();
    stub.appendRecord({ type: 'wire.test.before', time: 1 });

    failRead = true;
    const reopen = stub.open();
    await gateEntered;
    stub.appendRecord({ type: 'wire.test.during', time: 2 });
    release();
    await expect(reopen).rejects.toThrow('transient read failure');

    const expectedTypes = ['metadata', 'wire.test.before', 'wire.test.during'];
    expect(stub.readRestoreChains().journal.map((record) => record.type)).toEqual(expectedTypes);
    expect(records.map((record) => record.type)).toEqual(expectedTypes);

    await stub.open();
    expect(stub.readRestoreChains().journal.map((record) => record.type)).toEqual(expectedTypes);
  });

  it('retains a failed blob write at the head of the write buffer and retries it on flush', async () => {
    let fail = true;
    let writes = 0;
    const blob: IAgentBlobService = {
      _serviceBrand: undefined,
      dehydrateParts: (parts) => ({
        parts: parts.map((part) => ({ type: 'blob_ref', part })) as unknown as ContentPart[],
        blobs: [{ hash: 'h1', data: new Uint8Array([1, 2, 3]) }],
      }),
      writeBlobs: async () => {
        writes += 1;
        if (fail) throw new Error('blob disk full');
      },
      loadParts: async (parts) => parts,
      isBlobRef: () => false,
    };
    const records: WireRecord[] = [];
    const stub = wireOverLog(recordingWireLog(records), 'blob-retry', { blob });
    await stub.seal();
    await stub.open();

    const unexpected: unknown[] = [];
    setUnexpectedErrorHandler((error) => unexpected.push(error));
    try {
      stub.appendRecord(
        { type: 'wire.test.blob', parts: [{ type: 'text', text: 'x' }], time: 1 },
        (record, transform) => ({
          ...record,
          parts: transform(record['parts'] as readonly unknown[]),
        }),
      );
      stub.appendRecord({ type: 'wire.test.after', time: 2 });
      await expect(stub.flush()).rejects.toThrow('blob disk full');

      expect(records).toHaveLength(1);
      expect(stub.lineCount()).toBe(3);
      expect(stub.readRestoreChains().journal.map((record) => record.type)).toEqual([
        'metadata',
        'wire.test.blob',
        'wire.test.after',
      ]);

      fail = false;
      await stub.flush();
      expect(writes).toBeGreaterThanOrEqual(2);
      expect(records.map((record) => record.type)).toEqual([
        'metadata',
        'wire.test.blob',
        'wire.test.after',
      ]);
      expect(unexpected.length).toBeGreaterThanOrEqual(1);
    } finally {
      resetUnexpectedErrorHandler();
    }
  });

  it('retains failed line writes in the append log and flushes them in replica order on retry', async () => {
    await wire.seal();
    await wire.open();
    const originalAppend = storage.append.bind(storage);
    let fail = true;
    storage.append = async (scope, key, data, options) => {
      if (fail) throw new Error('line disk full');
      return originalAppend(scope, key, data, options);
    };

    wire.appendRecord({ type: 'wire.test.a', time: 1 });
    await expect(wire.flush()).rejects.toThrow('line disk full');
    expect(wire.lineCount()).toBe(2);

    fail = false;
    wire.appendRecord({ type: 'wire.test.b', time: 2 });
    await wire.flush();

    const onDisk = await readRecords();
    expect(onDisk.map((record) => record.type)).toEqual(['metadata', 'wire.test.a', 'wire.test.b']);
    expect(wire.readRestoreChains().journal).toEqual(onDisk);
    expect(wire.nextSeq()).toBe(4);
  });

  it('latches storage failure instead of retrying when on-disk bytes diverge during append recovery', async () => {
    await wire.seal();
    await wire.open();
    const originalAppend = storage.append.bind(storage);
    let tamper = true;
    storage.append = async (scope, key, data, options) => {
      if (tamper) {
        tamper = false;
        await originalAppend(scope, key, new TextEncoder().encode('{"type":"other.writer"}\n'), options);
        throw new Error('interrupted write');
      }
      return originalAppend(scope, key, data, options);
    };

    wire.appendRecord({ type: 'wire.test.mine', time: 1 });
    await expect(wire.flush()).rejects.toThrow('interrupted write');
    await expect(wire.flush()).rejects.toMatchObject({
      code: StorageErrors.codes.STORAGE_CORRUPTED,
    });
    await expect(wire.flush()).rejects.toMatchObject({
      code: StorageErrors.codes.STORAGE_CORRUPTED,
    });
  });
});

describe('WireService readJournal', () => {
  it('normalizes legacy plan revision paths and rewrites them as keys', async () => {
    const telemetryRecords: { event: string; properties: unknown }[] = [];
    const telemetry = {
      ...noopTelemetryService,
      track2: (event: string, properties: unknown) => telemetryRecords.push({ event, properties }),
    } as unknown as ITelemetryService;
    const seeded: WireRecord[] = [
      { type: 'metadata', protocol_version: WIRE_PROTOCOL_VERSION, created_at: 1 },
      { type: 'wire.test.before', value: 1, time: 2 },
      {
        type: 'plan.revision',
        id: 'plan-1',
        version: 1,
        path: 'sessions/source/session-1/agents/test-agent/plan/plan-1/v1.md',
        sha256: 'sha',
        bytes: 3,
        time: 2,
      },
      { type: 'wire.test.after', value: 2, time: 3 },
    ];
    const stubLog = recordingWireLog(seeded);
    const stub = wireOverLog(stubLog, 'legacy-plan', { telemetry });

    expect(await collect(stub.readJournal())).toEqual([
      {
        type: 'metadata',
        protocol_version: WIRE_PROTOCOL_VERSION,
        min_protocol_version: WIRE_MIN_READER_VERSION,
        created_at: 1,
      },
      { type: 'wire.test.before', value: 1, time: 2 },
      {
        type: 'plan.revision',
        id: 'plan-1',
        version: 1,
        key: 'plan/plan-1/v1.md',
        sha256: 'sha',
        bytes: 3,
        time: 2,
      },
      { type: 'wire.test.after', value: 2, time: 3 },
    ]);
    expect(telemetryRecords).toEqual([
      {
        event: 'wire_plan_revision_migrated',
        properties: {
          record_type: 'plan.revision',
          legacy_field: 'path',
          migration_outcome: 'migrated',
        },
      },
    ]);
    expect(await readRecords(stubLog, SCOPE, 'legacy-plan')).toEqual([
      seeded[0],
      { type: 'wire.test.before', value: 1, time: 2 },
      {
        type: 'plan.revision',
        id: 'plan-1',
        version: 1,
        key: 'plan/plan-1/v1.md',
        sha256: 'sha',
        bytes: 3,
        time: 2,
      },
      { type: 'wire.test.after', value: 2, time: 3 },
    ]);
  });

  it('skips unsafe legacy plan revision paths and reports the migration outcome', async () => {
    const telemetryRecords: { event: string; properties: unknown }[] = [];
    const telemetry = {
      ...noopTelemetryService,
      track2: (event: string, properties: unknown) => telemetryRecords.push({ event, properties }),
    } as unknown as ITelemetryService;
    const stub = wireOverLog(
      recordingWireLog([
        { type: 'metadata', protocol_version: WIRE_PROTOCOL_VERSION, created_at: 1 },
        {
          type: 'plan.revision',
          id: 'plan-1',
          version: 1,
          path: 'sessions/source/session-1/agents/other-agent/plan/plan-1/v1.md',
          sha256: 'sha',
          bytes: 3,
        },
      ]),
      'unsafe-legacy-plan',
      { telemetry },
    );

    expect(await collect(stub.readJournal())).toEqual([
      { type: 'metadata', protocol_version: WIRE_PROTOCOL_VERSION, created_at: 1 },
    ]);
    expect(telemetryRecords).toContainEqual({
      event: 'wire_plan_revision_migrated',
      properties: {
        record_type: 'plan.revision',
        legacy_field: 'path',
        migration_outcome: 'skipped',
      },
    });
  });

  it('bootstraps the metadata envelope onto an empty journal', async () => {
    const envelope = {
      type: 'metadata',
      protocol_version: WIRE_PROTOCOL_VERSION,
      min_protocol_version: WIRE_MIN_READER_VERSION,
      created_at: expect.any(Number),
    };
    expect(await collect(wire.readJournal())).toEqual([envelope]);
    expect(await readRecords()).toEqual([envelope]);
  });

  it('heals an envelope-less legacy journal through the v1.4 to v1.5 migration', async () => {
    log.append(testWireScope(SCOPE, KEY), AGENT_WIRE_RECORD_KEY, {
      type: 'goal.create',
      goalId: 'g1',
      objective: 'legacy',
      time: 7,
    });
    await log.flush();

    const yielded = await collect(wire.readJournal());

    expect(yielded).toEqual([
      {
        type: 'metadata',
        protocol_version: WIRE_PROTOCOL_VERSION,
        min_protocol_version: WIRE_MIN_READER_VERSION,
        created_at: expect.any(Number),
      },
      {
        type: 'goal.create',
        goalId: 'g1',
        objective: 'legacy',
        time: 7,
        wallClockResumedAt: 7,
      },
    ]);
    expect(await readRecords()).toEqual(yielded);
  });

  it('migrates a v1.4 journal and rewrites it at the current protocol version', async () => {
    log.append(testWireScope(SCOPE, KEY), AGENT_WIRE_RECORD_KEY, {
      type: 'metadata',
      protocol_version: '1.4',
      created_at: 1,
    });
    log.append(testWireScope(SCOPE, KEY), AGENT_WIRE_RECORD_KEY, {
      type: 'goal.create',
      goalId: 'g1',
      time: 9,
    });
    await log.flush();

    const yielded = await collect(wire.readJournal());

    expect(yielded).toEqual([
      {
        type: 'metadata',
        protocol_version: WIRE_PROTOCOL_VERSION,
        min_protocol_version: WIRE_MIN_READER_VERSION,
        created_at: 1,
      },
      { type: 'goal.create', goalId: 'g1', time: 9, wallClockResumedAt: 9 },
    ]);
    expect(await readRecords()).toEqual(yielded);
  });

  it('reads a current-version journal without rewriting it', async () => {
    const seeded: WireRecord[] = [
      { type: 'metadata', protocol_version: WIRE_PROTOCOL_VERSION, created_at: 1 },
      { type: 'wire.test.current', value: 1, time: 2 },
    ];
    let rewrites = 0;
    const counting = recordingWireLog(seeded);
    const rewrite = counting.rewrite.bind(counting);
    counting.rewrite = async (scope, key, next) => {
      rewrites += 1;
      return rewrite(scope, key, next);
    };
    const stub = wireOverLog(counting, 'current');

    expect(await collect(stub.readJournal())).toEqual(seeded);
    expect(rewrites).toBe(0);

    const journal = stub;
    expect(await collect(journal.readRaw())).toEqual(seeded);
    expect(await collect(journal.read())).toEqual(seeded);
    expect(journal.journalRef).toEqual({ tree: testWireScope(SCOPE, 'current'), branch: 'main' });
    expect(journal.branches()).toEqual(['main']);
    expect(journal.nextSeq()).toBe(3);
    expect(rewrites).toBe(0);
  });

  it('reads a newer-version journal without stamping or rewriting it', async () => {
    const seeded: WireRecord[] = [
      { type: 'metadata', protocol_version: '9.9', created_at: 1 },
      { type: 'wire.test.newer', value: 1, time: 2 },
    ];
    let rewrites = 0;
    const counting = recordingWireLog(seeded);
    const rewrite = counting.rewrite.bind(counting);
    counting.rewrite = async (scope, key, next) => {
      rewrites += 1;
      return rewrite(scope, key, next);
    };
    const stub = wireOverLog(counting, 'newer');

    expect(await collect(stub.readJournal())).toEqual(seeded);
    expect(rewrites).toBe(0);
  });

  it('leaves legacy plan revision paths untouched in a newer-version journal', async () => {
    const telemetryRecords: { event: string; properties: unknown }[] = [];
    const telemetry = {
      ...noopTelemetryService,
      track2: (event: string, properties: unknown) => telemetryRecords.push({ event, properties }),
    } as unknown as ITelemetryService;
    const seeded: WireRecord[] = [
      { type: 'metadata', protocol_version: '9.9', created_at: 1 },
      {
        type: 'plan.revision',
        id: 'plan-1',
        version: 1,
        path: 'sessions/source/session-1/agents/test-agent/plan/plan-1/v1.md',
        sha256: 'sha',
        bytes: 3,
        time: 2,
      },
    ];
    let rewrites = 0;
    const counting = recordingWireLog(seeded);
    const rewrite = counting.rewrite.bind(counting);
    counting.rewrite = async (scope, key, next) => {
      rewrites += 1;
      return rewrite(scope, key, next);
    };
    const stub = wireOverLog(counting, 'newer-legacy-plan', { telemetry });

    expect(await collect(stub.readJournal())).toEqual(seeded);
    expect(rewrites).toBe(0);
    expect(telemetryRecords).toEqual([]);
  });

  it('rejects a malformed metadata envelope as corrupted storage', async () => {
    const stub = wireOverLog(
      recordingWireLog([{ type: 'metadata' }]),
      'malformed-metadata',
    );

    const failure = await collect(stub.readJournal()).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(StorageError);
    expect(failure).toMatchObject({
      code: StorageErrors.codes.STORAGE_CORRUPTED,
    });

    const invalidMin = wireOverLog(
      recordingWireLog([
        {
          type: 'metadata',
          protocol_version: WIRE_PROTOCOL_VERSION,
          min_protocol_version: 'next',
          created_at: 1,
        },
      ]),
      'malformed-min-metadata',
    );
    const minFailure = await collect(invalidMin.readJournal()).catch((error: unknown) => error);
    expect(minFailure).toBeInstanceOf(StorageError);
    expect(minFailure).toMatchObject({ code: StorageErrors.codes.STORAGE_CORRUPTED });
  });

  it('skips malformed lines and reports them through onUnexpectedError', async () => {
    const seeded: WireRecord[] = [
      'garbage' as unknown as WireRecord,
      { type: 'metadata', protocol_version: WIRE_PROTOCOL_VERSION, created_at: 1 },
      42 as unknown as WireRecord,
      null as unknown as WireRecord,
      [] as unknown as WireRecord,
      { type: 'wire.test.ok', time: 3 },
    ];
    const stub = wireOverLog(recordingWireLog(seeded), 'malformed-lines');

    const unexpected: unknown[] = [];
    setUnexpectedErrorHandler((error) => unexpected.push(error));
    try {
      const yielded = await collect(stub.readJournal());

      expect(yielded).toEqual([
        { type: 'metadata', protocol_version: WIRE_PROTOCOL_VERSION, created_at: 1 },
        { type: 'wire.test.ok', time: 3 },
      ]);
      expect(unexpected).toEqual([0, 1, 2, 3].map((index) => expect.objectContaining({
        code: 'wire.unknown_record',
        details: { type: undefined, index },
      })));
    } finally {
      resetUnexpectedErrorHandler();
    }
  });

  it('throws when the journal version has no migration path', async () => {
    const stub = wireOverLog(
      recordingWireLog([{ type: 'metadata', protocol_version: '0.9', created_at: 1 }]),
      'no-migration',
    );

    await expect(collect(stub.readJournal())).rejects.toThrow(
      'Missing wire migration for version 0.9',
    );
  });
});

describe('WireService corruption repair', () => {
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const BACKUP_KEY = wireJournalBackupKey(AGENT_WIRE_RECORD_KEY);

  interface RepairCapture {
    readonly warnings: Array<{ message: string; payload?: unknown }>;
    readonly events: Array<{ name: string; payload: unknown }>;
  }

  function wireWithCapture(key: string, capture: RepairCapture): IWireService {
    const logger: ILogService = {
      _serviceBrand: undefined,
      level: 'off',
      error: () => {},
      warn: (message, payload) => capture.warnings.push({ message, payload }),
      info: () => {},
      debug: () => {},
      child: () => logger,
      setLevel: () => {},
      flush: async () => {},
    };
    const telemetry: ITelemetryService = {
      ...noopTelemetryService,
      track2: ((name: string, payload: unknown) => {
        capture.events.push({ name, payload });
      }) as ITelemetryService['track2'],
    };
    const localIx = disposables.add(new TestInstantiationService());
    return registerTestAgentWire(localIx, testWireScope(SCOPE, key), {
      log,
      storage,
      logger,
      telemetry,
    });
  }

  async function rawBytes(key = AGENT_WIRE_RECORD_KEY): Promise<string | undefined> {
    const bytes = await storage.read(testWireScope(SCOPE, KEY), key);
    return bytes === undefined ? undefined : dec.decode(bytes);
  }

  async function seedCorrupt(raw: string): Promise<void> {
    await storage.write(testWireScope(SCOPE, KEY), AGENT_WIRE_RECORD_KEY, enc.encode(raw));
  }

  function currentMetadata(createdAt = 1): string {
    return JSON.stringify({
      type: 'metadata',
      protocol_version: WIRE_PROTOCOL_VERSION,
      created_at: createdAt,
      min_protocol_version: WIRE_MIN_READER_VERSION,
    });
  }

  it('heals a torn final line, keeps the valid prefix, and backs up the original bytes', async () => {
    const valid = `${currentMetadata()}\n${JSON.stringify({ type: 'wire.test.ok', time: 3 })}\n`;
    const torn = `${JSON.stringify({ type: 'wire.test.torn', time: 4 }).slice(0, 12)}`;
    await seedCorrupt(valid + torn);

    const yielded = await collect(wire.readJournal());

    expect(yielded).toEqual([
      {
        type: 'metadata',
        protocol_version: WIRE_PROTOCOL_VERSION,
        min_protocol_version: WIRE_MIN_READER_VERSION,
        created_at: 1,
      },
      { type: 'wire.test.ok', time: 3 },
    ]);
    expect(await rawBytes()).toBe(valid);
    expect(await rawBytes(BACKUP_KEY)).toBe(valid + torn);
    expect(await collect(wire.readJournal())).toEqual(yielded);
  });

  it('truncates at a corrupted middle line, dropping later valid lines', async () => {
    const edge = {
      type: 'agent.switched',
      agentId: 'test-agent',
      branch: 'b1',
      reason: 'undo',
      base: { branch: 'main', line: 2 },
      turns: 1,
      legacyUndoLine: 4,
      time: 2,
    };
    const prefix = `${currentMetadata()}\n${JSON.stringify({ type: 'wire.test.a', time: 1 })}\n${JSON.stringify(edge)}\n`;
    const raw = `${prefix}GARBAGE\n${JSON.stringify({ type: 'wire.test.b', time: 2 })}\n`;
    await seedCorrupt(raw);

    const yielded = await collect(wire.readJournal());

    expect(yielded).toEqual([
      {
        type: 'metadata',
        protocol_version: WIRE_PROTOCOL_VERSION,
        min_protocol_version: WIRE_MIN_READER_VERSION,
        created_at: 1,
      },
      { type: 'wire.test.a', time: 1 },
      edge,
    ]);
    expect(await rawBytes()).toBe(prefix);
    expect(await rawBytes(BACKUP_KEY)).toBe(raw);

    const journal = wire;
    expect(await collect(journal.read())).toEqual([
      {
        type: 'metadata',
        protocol_version: WIRE_PROTOCOL_VERSION,
        min_protocol_version: WIRE_MIN_READER_VERSION,
        created_at: 1,
      },
      { type: 'wire.test.a', time: 1 },
    ]);
    expect(journal.journalRef.branch).toBe('b1');
  });

  it('keeps the first backup when the journal corrupts again after a repair', async () => {
    const first = `${currentMetadata()}\nGARBAGE-1\n`;
    await seedCorrupt(first);
    await collect(wire.readJournal());
    const second = `${currentMetadata()}\nGARBAGE-2\n`;
    await seedCorrupt(second);

    await collect(wire.readJournal());

    expect(await rawBytes(BACKUP_KEY)).toBe(first);
  });

  it('repairs through the migration rewrite path when corruption meets an old version', async () => {
    const legacy = `${JSON.stringify({ type: 'metadata', protocol_version: '1.4', created_at: 1 })}\n`;
    const raw = `${legacy}${JSON.stringify({ type: 'wire.test.legacy', time: 9 })}\nGARBAGE\n`;
    await seedCorrupt(raw);

    const yielded = await collect(wire.readJournal());

    expect(yielded).toEqual([
      {
        type: 'metadata',
        protocol_version: WIRE_PROTOCOL_VERSION,
        min_protocol_version: WIRE_MIN_READER_VERSION,
        created_at: 1,
      },
      { type: 'wire.test.legacy', time: 9 },
    ]);
    expect(await rawBytes()).toBe(
      `${currentMetadata()}\n${JSON.stringify({ type: 'wire.test.legacy', time: 9 })}\n`,
    );
    expect(await rawBytes(BACKUP_KEY)).toBe(raw);
  });

  it('repairs a corrupted journal that also carries a migratable legacy plan revision', async () => {
    const legacyPlan = JSON.stringify({
      type: 'plan.revision',
      id: 'plan-1',
      version: 1,
      path: 'sessions/source/session-1/agents/test-agent/plan/plan-1/v1.md',
      sha256: 'sha',
      bytes: 3,
      time: 2,
    });
    const raw = `${currentMetadata()}\n${legacyPlan}\nGARBAGE\n${JSON.stringify({ type: 'wire.test.dropped', time: 3 })}\n`;
    await seedCorrupt(raw);

    const yielded = await collect(wire.readJournal());

    expect(yielded).toEqual([
      {
        type: 'metadata',
        protocol_version: WIRE_PROTOCOL_VERSION,
        min_protocol_version: WIRE_MIN_READER_VERSION,
        created_at: 1,
      },
      {
        type: 'plan.revision',
        id: 'plan-1',
        version: 1,
        sha256: 'sha',
        bytes: 3,
        time: 2,
        key: 'plan/plan-1/v1.md',
      },
    ]);
    expect(await rawBytes()).toBe(
      `${currentMetadata()}\n${JSON.stringify({
        type: 'plan.revision',
        id: 'plan-1',
        version: 1,
        sha256: 'sha',
        bytes: 3,
        time: 2,
        key: 'plan/plan-1/v1.md',
      })}\n`,
    );
    expect(await rawBytes(BACKUP_KEY)).toBe(raw);
  });

  it('reports a corrupted middle line through a warn log and the wire_repair event', async () => {
    const capture: RepairCapture = { warnings: [], events: [] };
    const svc = wireWithCapture(KEY, capture);
    const prefix = `${currentMetadata()}\n${JSON.stringify({ type: 'wire.test.a', time: 1 })}\n`;
    const raw = `${prefix}GARBAGE\n${JSON.stringify({ type: 'wire.test.b', time: 2 })}\n`;
    await seedCorrupt(raw);

    await collect(svc.readJournal());

    expect(capture.warnings).toHaveLength(1);
    expect(capture.warnings[0]!.message).toBe(
      'corrupted wire journal truncated to its valid prefix',
    );
    expect(capture.warnings[0]!.payload).toMatchObject({
      lineNumber: 3,
      reason: 'corrupted',
      outcome: 'repaired',
      droppedCount: 2,
      backupCreated: true,
    });
    expect(capture.events).toEqual([
      {
        name: 'wire_repair',
        payload: {
          kind: 'corrupted',
          outcome: 'repaired',
          dropped_count: 2,
          backup_created: true,
        },
      },
    ]);
  });

  it('reports a torn tail as truncation through the wire_repair event', async () => {
    const capture: RepairCapture = { warnings: [], events: [] };
    const svc = wireWithCapture(KEY, capture);
    const raw = `${currentMetadata()}\n${JSON.stringify({ type: 'wire.test.a' }).slice(0, 10)}`;
    await seedCorrupt(raw);

    await collect(svc.readJournal());

    expect(capture.events).toEqual([
      {
        name: 'wire_repair',
        payload: {
          kind: 'truncated',
          outcome: 'repaired',
          dropped_count: 1,
          backup_created: true,
        },
      },
    ]);
  });

  it('keeps restoring from the valid prefix when the on-disk repair itself fails', async () => {
    const capture: RepairCapture = { warnings: [], events: [] };
    const svc = wireWithCapture(KEY, capture);
    const prefix = `${currentMetadata()}\n`;
    const raw = `${prefix}GARBAGE\n`;
    await seedCorrupt(raw);
    const originalWrite = storage.write.bind(storage);
    storage.write = async (scope, key, data, options) => {
      if (key === AGENT_WIRE_RECORD_KEY) throw new Error('disk full');
      return originalWrite(scope, key, data, options);
    };

    const yielded = await collect(svc.readJournal());

    expect(yielded).toEqual([
      {
        type: 'metadata',
        protocol_version: WIRE_PROTOCOL_VERSION,
        min_protocol_version: WIRE_MIN_READER_VERSION,
        created_at: 1,
      },
    ]);
    expect(capture.events).toEqual([
      {
        name: 'wire_repair',
        payload: {
          kind: 'corrupted',
          outcome: 'failed',
          dropped_count: 1,
          backup_created: true,
        },
      },
    ]);
  });

  it('retries a failed repair before the next append and heals the journal first', async () => {
    const capture: RepairCapture = { warnings: [], events: [] };
    const svc = wireWithCapture(KEY, capture);
    const prefix = `${currentMetadata()}\n`;
    const raw = `${prefix}GARBAGE\n`;
    await seedCorrupt(raw);
    const originalWrite = storage.write.bind(storage);
    storage.write = async (scope, key, data, options) => {
      if (key === AGENT_WIRE_RECORD_KEY) throw new Error('disk full');
      return originalWrite(scope, key, data, options);
    };
    await collect(svc.readJournal());
    storage.write = originalWrite;

    svc.appendRecord({ type: 'wire.test.new', time: 7 });
    await svc.flush();

    expect(await rawBytes()).toBe(`${prefix}${JSON.stringify({ type: 'wire.test.new', time: 7 })}\n`);
    expect(await rawBytes(BACKUP_KEY)).toBe(raw);
    expect(await collect(svc.readJournal())).toEqual([
      {
        type: 'metadata',
        protocol_version: WIRE_PROTOCOL_VERSION,
        min_protocol_version: WIRE_MIN_READER_VERSION,
        created_at: 1,
      },
      { type: 'wire.test.new', time: 7 },
    ]);
    expect(capture.events).toEqual([
      {
        name: 'wire_repair',
        payload: {
          kind: 'corrupted',
          outcome: 'failed',
          dropped_count: 1,
          backup_created: true,
        },
      },
      {
        name: 'wire_repair',
        payload: {
          kind: 'corrupted',
          outcome: 'repaired',
          dropped_count: 1,
          backup_created: false,
        },
      },
    ]);
  });

  it('refuses to append behind the corrupted tail while a failed repair keeps failing', async () => {
    const capture: RepairCapture = { warnings: [], events: [] };
    const svc = wireWithCapture(KEY, capture);
    const prefix = `${currentMetadata()}\n`;
    const raw = `${prefix}GARBAGE\n`;
    await seedCorrupt(raw);
    const originalWrite = storage.write.bind(storage);
    storage.write = async (scope, key, data, options) => {
      if (key === AGENT_WIRE_RECORD_KEY) throw new Error('disk full');
      return originalWrite(scope, key, data, options);
    };
    await collect(svc.readJournal());

    const unexpected: unknown[] = [];
    setUnexpectedErrorHandler((error) => unexpected.push(error));
    try {
      svc.appendRecord({ type: 'wire.test.doomed', time: 8 });
      await expect(svc.flush()).rejects.toThrow('Wire journal repair did not complete');

      expect(await rawBytes()).toBe(raw);
      expect(unexpected).toHaveLength(1);
      expect(unexpected[0]).toBeInstanceOf(WireError);
      expect((unexpected[0] as WireError).code).toBe(WireErrors.codes.RECORDS_WRITE_FAILED);
      expect(capture.events).toEqual([
        {
          name: 'wire_repair',
          payload: {
            kind: 'corrupted',
            outcome: 'failed',
            dropped_count: 1,
            backup_created: true,
          },
        },
        {
          name: 'wire_repair',
          payload: {
            kind: 'corrupted',
            outcome: 'failed',
            dropped_count: 1,
            backup_created: false,
          },
        },
      ]);
    } finally {
      resetUnexpectedErrorHandler();
    }
  });

  it('retains the record in the replica when repair fails and persists it once a later flush heals the journal', async () => {
    const capture: RepairCapture = { warnings: [], events: [] };
    const svc = wireWithCapture(KEY, capture);
    const prefix = `${currentMetadata()}\n`;
    const raw = `${prefix}GARBAGE\n`;
    await seedCorrupt(raw);
    const originalWrite = storage.write.bind(storage);
    let fail = true;
    storage.write = async (scope, key, data, options) => {
      if (fail && key === BACKUP_KEY) throw new Error('disk full');
      return originalWrite(scope, key, data, options);
    };
    await collect(svc.readJournal());

    const unexpected: unknown[] = [];
    setUnexpectedErrorHandler((error) => unexpected.push(error));
    try {
      svc.appendRecord({ type: 'wire.test.kept', time: 9 });
      await expect(svc.flush()).rejects.toThrow('Wire journal repair did not complete');

      expect(await rawBytes()).toBe(raw);
      expect(svc.lineCount()).toBe(2);
      expect(svc.readRestoreChains().journal.at(-1)).toEqual({ type: 'wire.test.kept', time: 9 });
      expect(unexpected).toHaveLength(1);
      expect(capture.events).toHaveLength(2);

      fail = false;
      await svc.flush();
      expect(await rawBytes()).toBe(`${prefix}${JSON.stringify({ type: 'wire.test.kept', time: 9 })}\n`);
      expect(capture.events.at(-1)).toEqual({
        name: 'wire_repair',
        payload: {
          kind: 'corrupted',
          outcome: 'repaired',
          dropped_count: 1,
          backup_created: true,
        },
      });
    } finally {
      resetUnexpectedErrorHandler();
    }
  });
});

describe('WireService flush', () => {
  it('waits for pending blob writes in the write buffer before resolving', async () => {
    const records: WireRecord[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const blob: IAgentBlobService = {
      _serviceBrand: undefined,
      dehydrateParts: (parts) => ({ parts, blobs: [{ hash: 'h1', data: new Uint8Array([1]) }] }),
      writeBlobs: () => gate,
      loadParts: async (parts) => parts,
      isBlobRef: () => false,
    };
    const stub = wireOverLog(recordingWireLog(records), 'flush', { blob });
    await stub.seal();
    await stub.open();

    stub.appendRecord({ type: 'wire.test.gated', time: 1 }, (record, transform) => {
      transform([]);
      return record;
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(records).toHaveLength(1);

    let flushed = false;
    const flushPromise = stub.flush().then(() => {
      flushed = true;
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(flushed).toBe(false);

    release();
    await flushPromise;
    expect(flushed).toBe(true);
    expect(records.slice(1)).toEqual([{ type: 'wire.test.gated', time: 1 }]);
  });
});

describe('WireService journal location', () => {
  it('counts journal lines across appends and a fresh read-back', async () => {
    await wire.seal();
    wire.appendRecord({ type: 'wire.test.one', time: 1 });
    wire.appendRecord({ type: 'wire.test.two', time: 2 });
    await wire.flush();

    expect(wire.lineCount()).toBe(3);

    const reopened = wireOverLog(log, KEY);
    expect(reopened.lineCount()).toBe(0);
    await collect(reopened.readJournal());

    expect(reopened.lineCount()).toBe(3);
    reopened.appendRecord({ type: 'wire.test.three', time: 3 });
    await reopened.flush();
    expect(reopened.lineCount()).toBe(4);
  });

  it('reports no journal path when the storage has no on-disk location', () => {
    expect(wire.journalPath()).toBeUndefined();
  });

  it('tracks the latest context.clear line across appends and reads', async () => {
    await wire.seal();
    wire.appendRecord({ type: 'wire.test.one', time: 1 });
    expect(wire.lastContextClearLine()).toBeUndefined();
    wire.appendRecord({ type: 'context.clear', time: 2 });
    wire.appendRecord({ type: 'wire.test.two', time: 3 });
    await wire.flush();

    expect(wire.lastContextClearLine()).toBe(3);

    const reopened = wireOverLog(log, KEY);
    expect(reopened.lastContextClearLine()).toBeUndefined();
    await collect(reopened.readJournal());
    expect(reopened.lastContextClearLine()).toBe(3);
  });

  it('reports the on-disk journal path resolved by the storage layer', () => {
    const locatedStorage: IFileSystemStorageService = Object.assign(Object.create(storage), {
      pathFor: (scope: string, key: string) => `/home/user/.kimi-code/${scope}/${key}`,
    }) as IFileSystemStorageService;
    const located = wireOverLog(log, 'located', { storage: locatedStorage });

    expect(located.journalPath()).toBe(
      `/home/user/.kimi-code/${testWireScope(SCOPE, 'located')}/${AGENT_WIRE_RECORD_KEY}`,
    );
  });
});

describe('WireService tree projection', () => {
  function userPrompt(text: string, id: string) {
    return {
      role: 'user',
      content: [{ type: 'text', text }],
      toolCalls: [],
      origin: { kind: 'user' },
      id,
    };
  }

  function turnPrompt(text: string, promptId: string, turnId: number): WireRecord {
    return {
      type: 'turn.prompt',
      input: [{ type: 'text', text }],
      origin: { kind: 'user' },
      promptId,
      turnId,
      trigger: 'normal',
      time: turnId,
    };
  }

  it('writes the undo switch triple with paired physical line numbers after re-reading a rewritten journal', async () => {
    const enc = new TextEncoder();
    const seed = [
      JSON.stringify(turnPrompt('first', 'p1', 0)),
      JSON.stringify({ type: 'context.append_message', message: userPrompt('first', 'p1'), time: 1 }),
      JSON.stringify({
        type: 'context.append_message',
        message: { role: 'assistant', content: [{ type: 'text', text: 'answer' }], toolCalls: [] },
        time: 2,
      }),
      JSON.stringify(turnPrompt('second', 'p2', 1)),
      JSON.stringify({ type: 'context.append_message', message: userPrompt('second', 'p2'), time: 3 }),
    ];
    await storage.write(testWireScope(SCOPE, KEY), AGENT_WIRE_RECORD_KEY, enc.encode(`${seed.join('\n')}\n`));

    const switched = await wire.switchBranch({ turns: 1 });

    expect(switched).toEqual({
      branch: 'b1',
      base: { branch: 'main', line: 4 },
      edgeLine: 7,
      forkLine: 4,
    });
    const onDisk = await readRecords();
    expect(onDisk.slice(6)).toEqual([
      {
        type: 'agent.switched',
        agentId: 'test-agent',
        branch: 'b1',
        reason: 'undo',
        base: { branch: 'main', line: 4 },
        turns: 1,
        legacyUndoLine: 8,
        time: expect.any(Number),
      },
      { type: 'context.undo', agentId: 'test-agent', count: 1, time: expect.any(Number) },
      { type: 'context.undone', agentId: 'test-agent', turns: 1, time: expect.any(Number) },
    ]);
    expect(wire.lineCount()).toBe(9);
    expect(wire.journalRef).toEqual({ tree: testWireScope(SCOPE, KEY), branch: 'b1' });
    expect(wire.branches()).toEqual(['main', 'b1']);
    expect(wire.nextSeq()).toBe(10);

    expect(await collect(wire.read())).toEqual([
      ...onDisk.slice(0, 4).map((record) => {
        if (record.type !== 'context.append_message') return record;
        const message = record['message'] as LegacyMessage & { id?: string; origin?: unknown };
        return {
          ...record,
          message: {
            ...toCoreMessage(toLlmMessage(message)),
            id: message.id,
            origin: message.origin,
          },
        };
      }),
      onDisk[7]!,
      onDisk[8]!,
    ]);
    expect(await collect(wire.readRaw())).toEqual(onDisk);

    await expect(wire.switchBranch({ turns: 2 })).rejects.toMatchObject({
      reason: 'insufficient',
    });
    expect(wire.lineCount()).toBe(9);

    wire.appendRecord({
      type: 'context.apply_compaction',
      summary: 'compacted',
      compactedCount: 2,
      tokensBefore: 10,
      time: 4,
    });
    await wire.flush();
    await expect(wire.switchBranch({ turns: 1 })).rejects.toMatchObject({
      reason: 'compaction_boundary',
    });
    expect(wire.lineCount()).toBe(10);
    expect(await readRecords()).toHaveLength(10);
  });

  it('walks nested switch edges to compute the active chain', async () => {
    const seeded: WireRecord[] = [
      { type: 'metadata', protocol_version: WIRE_PROTOCOL_VERSION, created_at: 1 },
      { type: 'wire.test.one', time: 1 },
      { type: 'wire.test.two', time: 2 },
      {
        type: 'agent.switched',
        agentId: 'test-agent',
        branch: 'b1',
        reason: 'undo',
        base: { branch: 'main', line: 2 },
        turns: 1,
        legacyUndoLine: 5,
        time: 3,
      },
      { type: 'context.undo', agentId: 'test-agent', count: 1, time: 3 },
      { type: 'context.undone', agentId: 'test-agent', turns: 1, time: 3 },
      { type: 'wire.test.three', time: 4 },
      {
        type: 'agent.switched',
        agentId: 'test-agent',
        branch: 'b2',
        reason: 'undo',
        base: { branch: 'b1', line: 7 },
        turns: 1,
        legacyUndoLine: 9,
        time: 5,
      },
      { type: 'context.undo', agentId: 'test-agent', count: 1, time: 5 },
      { type: 'context.undone', agentId: 'test-agent', turns: 1, time: 5 },
      { type: 'wire.test.four', time: 6 },
    ];
    const stub = wireOverLog(recordingWireLog(seeded), 'tree');
    const journal = stub;

    expect(await collect(journal.readRaw())).toEqual(seeded);
    expect(await collect(journal.read())).toEqual([
      seeded[0]!,
      seeded[1]!,
      seeded[4]!,
      seeded[5]!,
      seeded[6]!,
      seeded[8]!,
      seeded[9]!,
      seeded[10]!,
    ]);
    expect(journal.journalRef.branch).toBe('b2');
    expect(journal.branches()).toEqual(['main', 'b1', 'b2']);
    expect(journal.nextSeq()).toBe(12);
  });

  it('places the branch switch after a record appended during the open scan, then rejects when the switch triple is interleaved', async () => {
    const records: WireRecord[] = [
      { type: 'metadata', protocol_version: WIRE_PROTOCOL_VERSION, created_at: 1 },
      turnPrompt('first', 'p1', 0),
      { type: 'context.append_message', message: userPrompt('first', 'p1'), time: 1 },
      {
        type: 'context.append_message',
        message: { role: 'assistant', content: [{ type: 'text', text: 'answer' }], toolCalls: [] },
        time: 2,
      },
    ];
    let concurrent: IWireService | undefined;
    let reads = 0;
    const log = recordingWireLog(records);
    const baseRead = log.read.bind(log);
    log.read = function <R>(): AsyncIterable<R> {
      reads += 1;
      const interfere = reads === 1;
      const snapshot = baseRead<R>(SCOPE, KEY);
      return (async function* () {
        try {
          yield* snapshot;
        } finally {
          if (interfere) {
            concurrent!.appendRecord({ type: 'wire.test.concurrent', time: 9 });
          }
        }
      })();
    };
    concurrent = wireOverLog(log, 'concurrent');

    const switched = await concurrent.switchBranch({ turns: 1 });

    expect(switched).toMatchObject({ branch: 'b1', base: { branch: 'main', line: 1 }, forkLine: 1 });
    expect(records[4]).toEqual({ type: 'wire.test.concurrent', time: 9 });
    expect(records[5]?.type).toBe('agent.switched');
    expect((await collect(concurrent.readJournal())).at(4)).toEqual({ type: 'wire.test.concurrent', time: 9 });
    concurrent.readRestoreChains();
    expect(reads).toBe(2);

    const tailRecords: WireRecord[] = [
      { type: 'metadata', protocol_version: WIRE_PROTOCOL_VERSION, created_at: 1 },
      turnPrompt('first', 'p1', 0),
      { type: 'context.append_message', message: userPrompt('first', 'p1'), time: 1 },
      {
        type: 'context.append_message',
        message: { role: 'assistant', content: [{ type: 'text', text: 'answer' }], toolCalls: [] },
        time: 2,
      },
    ];
    const tailLog = recordingWireLog(tailRecords);
    const baseAppend = tailLog.append.bind(tailLog);
    tailLog.append = (scope, key, record, options) => {
      if ((record as WireRecord).type === 'context.undo') {
        baseAppend(scope, key, { type: 'wire.test.interleaved', time: 9 }, options);
      }
      baseAppend(scope, key, record, options);
    };
    const tail = wireOverLog(tailLog, 'tail');

    await expect(tail.switchBranch({ turns: 1 })).rejects.toMatchObject({
      code: WireErrors.codes.RECORDS_WRITE_FAILED,
    });
    expect(tailRecords.map((record) => record.type)).toEqual([
      'metadata',
      'turn.prompt',
      'context.append_message',
      'context.append_message',
      'agent.switched',
      'wire.test.interleaved',
      'context.undo',
      'context.undone',
    ]);
  });

  function oneTurnJournal(): WireRecord[] {
    return [
      { type: 'metadata', protocol_version: WIRE_PROTOCOL_VERSION, created_at: 1 },
      turnPrompt('first', 'p1', 0),
      { type: 'context.append_message', message: userPrompt('first', 'p1'), time: 1 },
      {
        type: 'context.append_message',
        message: { role: 'assistant', content: [{ type: 'text', text: 'answer' }], toolCalls: [] },
        time: 2,
      },
    ];
  }

  function wireWritingMidRead(
    records: WireRecord[],
    key: string,
    write: (wire: IWireService) => void,
  ): IWireService {
    let written = false;
    const log = recordingWireLog(records);
    log.read = function <R>(): AsyncIterable<R> {
      const snapshot = [...records];
      return (async function* () {
        for (const [index, record] of snapshot.entries()) {
          yield record as R;
          if (index === 1 && !written) {
            written = true;
            write(wire);
          }
        }
      })();
    };
    const wire = wireOverLog(log, key);
    return wire;
  }

  it.each([
    { kind: 'written at once', write: (wire: IWireService) => wire.appendRecord({ type: 'wire.test.concurrent', time: 9 }) },
    {
      kind: 'synchronously dehydrated',
      write: (wire: IWireService) => wire.appendRecord({ type: 'wire.test.concurrent', time: 9 }, (record) => record),
    },
  ])('places the undo records after a record $kind in the middle of the undo read', async ({ write }) => {
    const records = oneTurnJournal();
    const wire = wireWritingMidRead(records, 'mid-read', write);

    const switched = await wire.switchBranch({ turns: 1 });

    expect(records.map((record) => record.type)).toEqual([
      'metadata',
      'turn.prompt',
      'context.append_message',
      'context.append_message',
      'wire.test.concurrent',
      'agent.switched',
      'context.undo',
      'context.undone',
    ]);
    expect(switched).toMatchObject({ edgeLine: 6, forkLine: 1 });
    expect(records[5]).toMatchObject({ type: 'agent.switched', legacyUndoLine: 7 });
    expect(wire.lineCount()).toBe(8);
  });

  it('keeps the undo when another record is written right after the undo records', async () => {
    const records = oneTurnJournal();
    const log = recordingWireLog(records);
    let written = false;
    log.flushLog = async () => {
      if (written || records.at(-1)?.type !== 'context.undone') return;
      written = true;
      wire.appendRecord({ type: 'wire.test.after', time: 9 });
    };
    const wire = wireOverLog(log, 'after-triple');

    const switched = await wire.switchBranch({ turns: 1 });

    expect(switched).toMatchObject({ edgeLine: 5, forkLine: 1 });
    expect(records.map((record) => record.type)).toEqual([
      'metadata',
      'turn.prompt',
      'context.append_message',
      'context.append_message',
      'agent.switched',
      'context.undo',
      'context.undone',
      'wire.test.after',
    ]);
    expect(wire.lineCount()).toBe(8);
  });
});

describe('WireService readRestoreChains', () => {
  it('returns restorable and journal chains from a single read with shared record identity', async () => {
    const seeded: WireRecord[] = [
      { type: 'metadata', protocol_version: WIRE_PROTOCOL_VERSION, created_at: 1 },
      { type: 'wire.test.one', time: 1 },
      { type: 'wire.test.two', time: 2 },
      {
        type: 'agent.switched',
        agentId: 'test-agent',
        branch: 'b1',
        reason: 'undo',
        base: { branch: 'main', line: 2 },
        turns: 1,
        legacyUndoLine: 5,
        time: 3,
      },
      { type: 'context.undo', agentId: 'test-agent', count: 1, time: 3 },
      { type: 'context.undone', agentId: 'test-agent', turns: 1, time: 3 },
      { type: 'wire.test.three', time: 4 },
    ];
    const stub = wireOverLog(recordingWireLog(seeded), 'restore-chains');
    await stub.open();

    const chains = stub.readRestoreChains();

    expect(chains.journal).toEqual(seeded);
    expect(chains.restorable).toEqual([seeded[0]!, seeded[1]!, seeded[6]!]);
    for (const record of chains.restorable) {
      expect(chains.journal).toContain(record);
    }
    expect(stub.readRestoreChains()).toBe(chains);
    expect(await collect(stub.readJournal())).toEqual(chains.journal);
    expect(stub.journalRef.branch).toBe('b1');

    stub.appendRecord({ type: 'wire.test.after', time: 5 });
    const next = stub.readRestoreChains();
    expect(next).not.toBe(chains);
    expect(next.journal.at(-1)).toEqual({ type: 'wire.test.after', time: 5 });
    expect(next.restorable.at(-1)).toEqual({ type: 'wire.test.after', time: 5 });
  });

  it('bootstraps the metadata envelope onto an empty journal', async () => {
    await wire.open();
    const chains = wire.readRestoreChains();

    const envelope = {
      type: 'metadata',
      protocol_version: WIRE_PROTOCOL_VERSION,
      min_protocol_version: WIRE_MIN_READER_VERSION,
      created_at: expect.any(Number),
    };
    expect(chains).toEqual({ restorable: [envelope], journal: [envelope] });
    expect(await readRecords()).toEqual([envelope]);
  });

  it('requires open before synchronous restore chain reads', () => {
    expect(() => wire.readRestoreChains()).toThrow('requires open() first');
  });
});

describe('WireService readTaskRestore', () => {
  it('materializes only task records from a single scan and excludes switched-out branches', async () => {
    const largeText = 'x'.repeat(256 * 1024);
    const seeded: WireRecord[] = [
      { type: 'metadata', protocol_version: WIRE_PROTOCOL_VERSION, created_at: 1 },
      {
        type: 'context.append_message',
        agentId: 'main',
        message: { role: 'tool', toolCallId: 'call-1', content: [{ type: 'text', text: largeText }] },
      },
      {
        type: 'task.started',
        agentId: 'main',
        info: { taskId: 'task-undone', kind: 'process', status: 'running', startedAt: 1, endedAt: null },
      },
      {
        type: 'agent.switched',
        agentId: 'main',
        branch: 'b1',
        reason: 'undo',
        base: { branch: 'main', line: 2 },
        turns: 1,
        legacyUndoLine: 5,
        time: 3,
      },
      { type: 'context.undo', agentId: 'main', count: 1, time: 3 },
      { type: 'context.undone', agentId: 'main', turns: 1, time: 3 },
      {
        type: 'context.append_loop_event',
        agentId: 'main',
        event: { type: 'content.part', turnId: '1', step: 1, part: { type: 'text', text: largeText } },
      },
      {
        type: 'task.waitDelivered',
        agentId: 'main',
        keys: ['task-live\0completed\0task:task-live:completed'],
      },
    ];
    const base = recordingWireLog(seeded);
    let reads = 0;
    const counted: IAppendLogStore = {
      ...base,
      read: (...args: Parameters<IAppendLogStore['read']>) => {
        reads++;
        return base.read(...args);
      },
    };
    const stub = wireOverLog(counted, 'task-restore');

    const first = await stub.readTaskRestore();
    const second = await stub.readTaskRestore();

    expect(second).toEqual(first);
    expect(reads).toBe(1);
    expect(first.journal.map((record) => record.type)).toEqual([
      'task.started',
      'task.waitDelivered',
    ]);
    expect(first.restorable).toEqual([seeded[7]!]);
    expect(JSON.stringify(first)).not.toContain(largeText);

    stub.appendRecord({ type: 'config.update', agentId: 'main', thinking: 'high' });
    expect(await stub.readTaskRestore()).toEqual(first);
    expect(reads).toBe(1);

    stub.appendRecord({
      type: 'task.terminated',
      agentId: 'main',
      info: { taskId: 'task-next', kind: 'process', status: 'completed', startedAt: 1, endedAt: 2, exitCode: 0 },
    });
    const afterAppend = await stub.readTaskRestore();

    expect(reads).toBe(1);
    expect(afterAppend.journal.map((record) => record.type)).toEqual([
      'task.started',
      'task.waitDelivered',
      'task.terminated',
    ]);
    expect(afterAppend.restorable.map((record) => record.type)).toEqual([
      'task.waitDelivered',
      'task.terminated',
    ]);
  });

  it('keeps a task record appended during the open scan without re-reading the log', async () => {
    const seeded: WireRecord[] = [
      { type: 'metadata', protocol_version: WIRE_PROTOCOL_VERSION, created_at: 1 },
      { type: 'wire.test.payload', text: 'y'.repeat(64 * 1024) },
    ];
    const base = recordingWireLog(seeded);
    let reads = 0;
    let injected = false;
    const racing: IAppendLogStore = {
      ...base,
      read: async function* <R>() {
        reads++;
        const snapshot = [...seeded];
        for (const record of snapshot) {
          yield record as R;
          if (injected) continue;
          injected = true;
          stub.appendRecord({
            type: 'task.waitDelivered',
            agentId: 'main',
            keys: ['task-race\0completed\0task:task-race:completed'],
          });
        }
      },
    };
    const stub = wireOverLog(racing, 'task-restore-race');

    const chains = await stub.readTaskRestore();
    const cached = await stub.readTaskRestore();

    expect(reads).toBe(1);
    expect(cached).toEqual(chains);
    expect(chains.restorable).toEqual([
      {
        type: 'task.waitDelivered',
        agentId: 'main',
        keys: ['task-race\0completed\0task:task-race:completed'],
      },
    ]);
    expect(stub.lineCount()).toBe(3);
    expect(stub.readRestoreChains().journal.at(-1)?.type).toBe('task.waitDelivered');
    expect(reads).toBe(1);
  });
});

describe('WireTurnClock', () => {
  it('preserves explicit prompt ids and retracted slot reuse when no steer expansion occurred', () => {
    const clock = new WireTurnClock();
    expect(clock.assignPrompt(2)).toBe(2);
    clock.cancelQueued(3);
    expect(clock.nextTurnId).toBe(4);
    expect(clock.assignPrompt(4)).toBe(4);
    expect(clock.assignPrompt()).toBe(5);
    expect(clock.assignPrompt(5)).toBe(5);
    expect(clock.nextTurnId).toBe(6);

    clock.cancelQueued(6);
    expect(clock.assignPrompt(6)).toBe(6);
    expect(clock.nextTurnId).toBe(7);
  });

  it('clamps explicit prompt ids behind steer-expanded turns unless they are unconsumed retracted slots', () => {
    const clock = new WireTurnClock();
    clock.cancelQueued(0);
    expect(clock.assignPrompt(0)).toBe(0);
    expect(clock.assignSteer()).toBe(1);
    expect(clock.assignSteer()).toBe(2);
    expect(clock.nextTurnId).toBe(3);
    expect(clock.assignPrompt(1)).toBe(3);
    expect(clock.nextTurnId).toBe(4);

    clock.cancelQueued(4);
    expect(clock.assignPrompt(4)).toBe(4);
    expect(clock.nextTurnId).toBe(5);
    expect(clock.assignPrompt(4)).toBe(5);
    expect(clock.nextTurnId).toBe(6);
  });

  it('expires an unconsumed retracted slot once a later turn takes the next id', () => {
    const clock = new WireTurnClock();
    clock.assignSteer();
    clock.cancelQueued(1);
    expect(clock.assignPrompt(2)).toBe(2);
    expect(clock.assignPrompt(1)).toBe(3);
  });
});

describe('normalizeLegacyTurnSteerRecords turn clock', () => {
  const prompt = (text: string, turnId: number): WireRecord => ({
    type: 'turn.prompt',
    agentId: 'main',
    turnId,
    input: [{ type: 'text', text }],
    origin: { kind: 'user' },
  });
  const steer = (text: string, turnId: number): WireRecord => ({
    type: 'turn.steer',
    agentId: 'main',
    turnId,
    input: [{ type: 'text', text }],
    origin: { kind: 'user' },
  });
  const ended = (turnId: number): WireRecord => ({ type: 'turn.ended', agentId: 'main', turnId, reason: 'completed' });
  const promptIds = (records: readonly WireRecord[]) =>
    records.filter((record) => record.type === 'turn.prompt').map((record) => [
      (record['input'] as [{ text: string }])[0]!.text,
      record['turnId'],
    ]);

  it('clamps explicit prompts after legacy steer expansion', () => {
    const normalized = normalizeLegacyTurnSteerRecords([
      prompt('first', 0),
      steer('user steer', 0),
      steer('skill steer', 0),
      ended(0),
      prompt('second', 1),
      ended(1),
    ]);
    expect(promptIds(normalized)).toEqual([
      ['first', 0],
      ['user steer', 1],
      ['skill steer', 2],
      ['second', 3],
    ]);
    expect(normalized.filter((record) => record.type === 'turn.ended').map((record) => record['turnId'])).toEqual([0, 1, 2, 3]);
  });

  it('reuses a retracted turn once across steers and clamps the following prompt', () => {
    const normalized = normalizeLegacyTurnSteerRecords([
      { type: 'turn.cancel', agentId: 'main', turnId: 0, target: 'queued' },
      prompt('reused zero', 0),
      steer('steer one', 0),
      steer('steer two', 0),
      ended(0),
      prompt('clamped next', 1),
      ended(1),
      { type: 'turn.cancel', agentId: 'main', turnId: 4, target: 'queued' },
      prompt('reused four', 4),
      ended(4),
      prompt('tail', 5),
      ended(5),
    ]);
    expect(promptIds(normalized)).toEqual([
      ['reused zero', 0],
      ['steer one', 1],
      ['steer two', 2],
      ['clamped next', 3],
      ['reused four', 4],
      ['tail', 5],
    ]);
  });

  it('clamps orphan steers without advancing the clock twice', () => {
    const normalized = normalizeLegacyTurnSteerRecords([
      steer('orphan', 5),
      ended(5),
      prompt('next', 6),
      ended(6),
    ]);
    expect(promptIds(normalized)).toEqual([
      ['orphan', 5],
      ['next', 6],
    ]);
  });
});

describe('WireService load report', () => {
  const enc = new TextEncoder();

  afterEach(() => {
    vi.useRealTimers();
  });

  function recordingLogger(): { readonly infos: Array<{ message: string; payload: LogPayload }>; readonly logger: ILogService } {
    const infos: Array<{ message: string; payload: LogPayload }> = [];
    const logger: ILogService = {
      ...noopLogger,
      info: (message, payload) => {
        infos.push({ message, payload });
      },
    };
    return { infos, logger };
  }

  function journalOf(textBytes: number, count: number): Uint8Array {
    const lines = [
      JSON.stringify({
        type: 'metadata',
        protocol_version: WIRE_PROTOCOL_VERSION,
        min_protocol_version: WIRE_MIN_READER_VERSION,
        created_at: 1,
      }),
    ];
    for (let index = 0; index < count; index++) {
      lines.push(JSON.stringify({ type: 'wire.test.load', text: 'x'.repeat(textBytes), time: index + 2 }));
    }
    return enc.encode(`${lines.join('\n')}\n`);
  }

  function wireWithLogger(key: string, logger: ILogService, stubLog: IAppendLogStore = log): IWireService {
    const stubIx = disposables.add(new TestInstantiationService());
    return registerTestAgentWire(stubIx, testWireScope(SCOPE, key), {
      log: stubLog,
      storage,
      logger,
      telemetry: noopTelemetryService,
      agentId: 'agent-7',
    });
  }

  it('logs the size, record count and heap use when a large journal is loaded into memory', async () => {
    const journal = journalOf(1024 * 1024, 9);
    await storage.write(testWireScope(SCOPE, 'large'), AGENT_WIRE_RECORD_KEY, journal);
    const { infos, logger } = recordingLogger();
    const large = wireWithLogger('large', logger);

    await large.open();

    expect(large.journalBytes?.()).toBe(journal.byteLength);
    expect(infos).toEqual([
      {
        message: 'wire journal loaded into memory',
        payload: {
          agentId: 'agent-7',
          bytes: journal.byteLength,
          records: 10,
          durationMs: expect.any(Number),
          heapUsedBeforeBytes: expect.any(Number),
          heapUsedAfterBytes: expect.any(Number),
        },
      },
    ]);
  });

  it('stays quiet for a small journal that loads quickly', async () => {
    await storage.write(testWireScope(SCOPE, 'small'), AGENT_WIRE_RECORD_KEY, journalOf(64, 9));
    const { infos, logger } = recordingLogger();

    await wireWithLogger('small', logger).open();

    expect(infos).toEqual([]);
  });

  it('logs a small journal that takes a second or more to load', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    await storage.write(testWireScope(SCOPE, 'slow'), AGENT_WIRE_RECORD_KEY, journalOf(64, 9));
    const slowLog = ix.createInstance(AppendLogStore);
    const baseRead = slowLog.read.bind(slowLog);
    slowLog.read = function <R>(scope: string, key: string, options?: Parameters<IAppendLogStore['read']>[2]): AsyncIterable<R> {
      const records = baseRead<R>(scope, key, options);
      return (async function* () {
        yield* records;
        vi.setSystemTime(Date.now() + 1_000);
      })();
    };
    const { infos, logger } = recordingLogger();

    await wireWithLogger('slow', logger, slowLog).open();

    expect(infos).toMatchObject([
      { message: 'wire journal loaded into memory', payload: { agentId: 'agent-7', records: 10, durationMs: 1_000 } },
    ]);
  });
});
