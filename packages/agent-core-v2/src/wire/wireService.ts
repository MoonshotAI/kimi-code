import { BugIndicatingError } from '#/_base/errors/errors';
import { onUnexpectedError } from '#/_base/errors/unexpectedError';
import { Service } from '#/_base/di/service';
import { ILogService } from '#/_base/log/log';
import { IAgentBlobService, type PendingBlob } from '#/agent/blob/agentBlobService';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import type { ContentPart, Message } from '@moonshot-ai/core/llm/message';
import type { Entry } from '@moonshot-ai/core/store/projection';
import { createReplica, type MutableReplica } from '@moonshot-ai/core/store/replica';
import {
  fromCoreMessage,
  fromCorePart,
  historyRecordFromPersistent,
  historyRecordToPersistent,
  toCoreMessage,
  toCorePart,
  type ContentPart as LegacyContentPart,
} from '#human/message';
import {
  fromLlmMessage,
  toLlmMessage,
  type Message as LegacyContractMessage,
} from '#/wire/message';
import {
  type AppendLogTruncation,
  IAppendLogStore,
} from '#/persistence/interface/appendLogStore';
import { IFileSystemStorageService, StorageError, StorageErrors } from '#/persistence/interface/storage';
import { ISessionLockService } from '#/persistence/interface/sessionLock';
import { ISessionContext } from '#/session/sessionContext/sessionContext';

import { IWireService, type WireRestoreChains, type WireTaskRestore } from './wire';
import { WireError, WireErrors } from './errors';
import { HUMAN_AGENT_DOMAIN, humanEventType, isHumanRecordType, normalizeLegacyTurnSteerRecords } from './human';
import {
  type AgentJournalRef,
  type IAgentJournal,
  type SwitchedBranch,
  type SwitchBranchInput,
} from './journal';
import { repairWireJournal } from './repair';
import {
  activeChain,
  AGENT_SWITCHED_TYPE,
  branchForLine,
  buildUndoSwitchRecords,
  computeForkLine,
  MAIN_BRANCH,
  parseTree,
  restorableChain,
  type UndoSwitchRecords,
  type WireLine,
  type WireTree,
} from './tree';
import {
  WIRE_MIN_READER_VERSION,
  WIRE_PROTOCOL_VERSION,
  assertWireReaderVersion,
  isNewerWireVersion,
  migrateV1_4ToV1_5,
  migrateWireRecord,
  resolveWireMigrations,
  type WireMigration,
} from './migration/migration';
import {
  AGENT_WIRE_RECORD_KEY,
  createWireMetadataRecord,
  extractLegacyPlanRevisionKey,
  isWireRecord,
  isWireMetadataRecord,
  type RecordDehydrator,
  type WireRecord,
} from './record';

const LARGE_JOURNAL_BYTES = 8 * 1024 * 1024;
const SLOW_JOURNAL_LOAD_MS = 1_000;

interface PreparedAppend {
  readonly persistent: WireRecord;
  readonly runtime: WireRecord;
  readonly blobs: readonly PendingBlob[];
}

interface ScannedRecord {
  readonly persistent: WireRecord;
  readonly runtime: WireRecord;
  readonly rawLine: number;
}

interface JournalScan {
  readonly entries: Entry<WireReplicaRecord>[];
  readonly lines: number;
  readonly lastClearLine: number | undefined;
  readonly rewriteRecords: WireRecord[] | undefined;
  readonly truncation: AppendLogTruncation | undefined;
}

type WriteTask =
  | { readonly kind: 'rewrite'; readonly records: WireRecord[]; readonly truncation?: AppendLogTruncation }
  | { readonly kind: 'append'; readonly item: PreparedAppend };

export class WireService extends Service implements IWireService, IAgentJournal {
  declare readonly _serviceBrand: undefined;

  private readonly wireScope: string;
  private lines = 0;
  private lastClearLine: number | undefined;
  private readonly agentId: string;
  private readonly writeBuffer: WriteTask[] = [];
  private writeDrain: Promise<void> | undefined;
  private lastWriteError: Error | undefined;
  private treeSnapshot: WireTree | undefined;
  private readonly replica: MutableReplica<WireReplicaRecord> = createReplica<WireReplicaRecord>();
  private replicaRevision = 0;
  private restoreChainsCache:
    | { readonly revision: number; readonly chains: WireRestoreChains }
    | undefined;
  private restorableChainCache:
    | { readonly revision: number; readonly records: readonly WireRecord[] }
    | undefined;
  private journalChainCache:
    | { readonly revision: number; readonly records: readonly WireRecord[] }
    | undefined;
  private opened = false;
  private observing = false;
  private readonly unpersistedWhileObserving: PreparedAppend[] = [];
  private deferredRewrite: { readonly records: WireRecord[]; readonly truncation?: AppendLogTruncation } | undefined;
  private openPromise: Promise<void> | undefined;
  private appendsDuringScan: PreparedAppend[] | undefined;
  private readonly reportedDiagnostics = new Set<string>();

  constructor(
    @IAgentScopeContext scopeContext: IAgentScopeContext,
    @IAppendLogStore private readonly log: IAppendLogStore,
    @IAgentBlobService private readonly blobService: IAgentBlobService,
    @IFileSystemStorageService private readonly storage: IFileSystemStorageService,
    @ILogService private readonly logger: ILogService,
    @ITelemetryService private readonly telemetry: ITelemetryService,
    @ISessionLockService private readonly sessionLocks: ISessionLockService,
    @ISessionContext private readonly sessionContext: ISessionContext,
  ) {
    super();
    this.wireScope = scopeContext.scope();
    this.agentId = scopeContext.agentId;
    this._register(this.log.acquire(this.wireScope, AGENT_WIRE_RECORD_KEY));
    this._register(
      this.log.bindWriteGuard(this.wireScope, AGENT_WIRE_RECORD_KEY, () =>
        !this.observing && this.sessionLocks.tryHold(this.sessionContext.sessionId),
      ),
    );
  }

  get readOnly(): boolean {
    return this.observing;
  }

  openReadOnly(): Promise<void> {
    this.observing = true;
    return this.open();
  }

  markWritable(): void {
    if (!this.observing) return;
    if (!this.sessionLocks.held(this.sessionContext.sessionId) || this.externallyModified()) return;
    this.observing = false;
    if (this.deferredRewrite !== undefined) {
      const rewrite = this.deferredRewrite;
      this.deferredRewrite = undefined;
      this.enqueueWrite({
        kind: 'rewrite',
        records: rewrite.records,
        ...(rewrite.truncation === undefined ? {} : { truncation: rewrite.truncation }),
      });
    }
    for (const item of this.unpersistedWhileObserving.splice(0)) {
      this.enqueueWrite({ kind: 'append', item });
    }
  }

  beginClose(): void {
    this.observing ||= !this.sessionLocks.tryHold(this.sessionContext.sessionId) || this.externallyModified();
  }

  async seal(): Promise<void> {
    await this.waitForWrites();
    const tolerate = { onTruncate: () => {} };
    for await (const _record of this.log.read(this.wireScope, AGENT_WIRE_RECORD_KEY, tolerate)) {
      return;
    }
    this.appendRecord(createWireMetadataRecord());
    await this.flush();
  }

  async open(): Promise<void> {
    if (this.openPromise !== undefined) return this.openPromise;
    const pending = this.scanIntoReplica();
    this.openPromise = pending;
    try {
      await pending;
    } finally {
      if (this.openPromise === pending) this.openPromise = undefined;
    }
  }

  private async scanIntoReplica(): Promise<void> {
    await this.waitForWrites();
    const startedAt = Date.now();
    const heapUsedBeforeBytes = process.memoryUsage().heapUsed;
    const rescan = this.writeBuffer.length > 0 && this.externallyModified();
    if (!rescan) {
      await this.drainWriteBuffer();
    }
    const deferred: PreparedAppend[] = [];
    const concurrent: PreparedAppend[] = [];
    this.appendsDuringScan = concurrent;
    let scan: JournalScan;
    try {
      if (rescan) {
        for (const task of this.writeBuffer) {
          if (task.kind !== 'append') continue;
          if (task.item.blobs.length > 0) await this.blobService.writeBlobs(task.item.blobs);
          deferred.push({ ...task.item, blobs: [] });
        }
      }
      scan = await this.readStableEntries();
    } catch (error) {
      for (const item of concurrent) this.appendOpened(item);
      throw error;
    } finally {
      this.appendsDuringScan = undefined;
    }
    if (rescan) this.writeBuffer.length = 0;
    this.replica.reset(scan.entries);
    this.unpersistedWhileObserving.length = 0;
    this.replicaRevision += 1;
    this.lines = scan.lines;
    this.lastClearLine = scan.lastClearLine;
    this.updateTreeSnapshot(scan.entries.map(runtimeLineOf), this.lines);
    if (scan.rewriteRecords !== undefined) {
      if (this.observing) {
        this.deferredRewrite = {
          records: scan.rewriteRecords,
          ...(scan.truncation === undefined ? {} : { truncation: scan.truncation }),
        };
      } else {
        this.deferredRewrite = undefined;
        this.enqueueWrite({
          kind: 'rewrite',
          records: scan.rewriteRecords,
          truncation: scan.truncation,
        });
      }
    } else {
      this.deferredRewrite = undefined;
    }
    this.opened = true;
    if (this.observing && this.lines === 0 && scan.rewriteRecords === undefined) {
      this.appendRecord(createWireMetadataRecord());
    }
    for (const item of [...deferred, ...concurrent]) {
      this.appendOpened(item);
    }
    if (scan.rewriteRecords !== undefined) {
      await this.waitForWrites();
    }
    this.reportLargeLoad(startedAt, heapUsedBeforeBytes);
  }

  private reportLargeLoad(startedAt: number, heapUsedBeforeBytes: number): void {
    const durationMs = Date.now() - startedAt;
    const bytes = this.journalBytes() ?? 0;
    if (bytes < LARGE_JOURNAL_BYTES && durationMs < SLOW_JOURNAL_LOAD_MS) return;
    this.logger.info('wire journal loaded into memory', {
      agentId: this.agentId,
      bytes,
      records: this.lines,
      durationMs,
      heapUsedBeforeBytes,
      heapUsedAfterBytes: process.memoryUsage().heapUsed,
    });
  }

  async ensureOpened(): Promise<void> {
    if (this.opened && !this.externallyModified()) return;
    await this.open();
  }

  private runtimeLines(): WireLine[] {
    return this.replica.entries().map(runtimeLineOf);
  }

  private updateTreeSnapshot(entries: readonly WireLine[], lastLine: number): WireTree {
    const tree = parseTree(entries, lastLine);
    this.treeSnapshot = tree;
    this.reportTreeDiagnostics(tree);
    return tree;
  }

  appendRecord(record: WireRecord, dehydrate?: RecordDehydrator): void {
    const blobs: PendingBlob[] = [];
    const output = dehydrate === undefined
      ? record
      : dehydrate(record, (parts) => {
        const dehydrated = this.blobService.dehydrateParts(parts as readonly ContentPart[]);
        blobs.push(...dehydrated.blobs);
        return dehydrated.parts;
      });
    const prepared: PreparedAppend = {
      persistent: toPersistentWireRecord(output),
      runtime: output,
      blobs,
    };
    if (this.appendsDuringScan !== undefined) {
      this.appendsDuringScan.push(prepared);
      return;
    }
    this.appendOpened(prepared);
  }

  private appendOpened(item: PreparedAppend): void {
    this.lines += 1;
    this.replica.append(toReplicaEntry(item.persistent, this.lines, item.runtime));
    this.replicaRevision += 1;
    if (item.persistent.type === 'context.clear') this.lastClearLine = this.lines;
    if (this.observing) {
      this.unpersistedWhileObserving.push(item);
      return;
    }
    if (item.blobs.length === 0 && this.writeBuffer.length === 0) {
      this.log.append(this.wireScope, AGENT_WIRE_RECORD_KEY, item.persistent, {
        onError: onUnexpectedError,
      });
      return;
    }
    this.enqueueWrite({ kind: 'append', item });
  }

  private enqueueWrite(task: WriteTask): void {
    this.writeBuffer.push(task);
    this.kickWrites();
  }

  private kickWrites(): void {
    if (this.writeDrain !== undefined || this.writeBuffer.length === 0) return;
    this.writeDrain = (async () => {
      try {
        while (this.writeBuffer.length > 0) {
          const head = this.writeBuffer[0]!;
          if (!await this.runWriteTask(head)) break;
          if (this.writeBuffer[0] === head) this.writeBuffer.shift();
        }
      } catch (error) {
        this.lastWriteError = error instanceof Error ? error : new Error(String(error), { cause: error });
        this.logger.error('wire append failed', { agentId: this.agentId, error });
        try {
          onUnexpectedError(error);
        } catch {}
      } finally {
        this.writeDrain = undefined;
      }
    })();
  }

  private async runWriteTask(task: WriteTask): Promise<boolean> {
    if (task.kind === 'append') {
      if (this.externallyModified()) return false;
      if (task.item.blobs.length > 0) await this.blobService.writeBlobs(task.item.blobs);
      if (this.externallyModified()) return false;
      this.log.append(this.wireScope, AGENT_WIRE_RECORD_KEY, task.item.persistent, {
        onError: onUnexpectedError,
      });
    } else if (task.truncation !== undefined) {
      await this.repairJournal(task.records, task.truncation);
    } else {
      await this.rewriteJournal(task.records);
    }
    return true;
  }

  private async drainWriteBuffer(): Promise<void> {
    this.kickWrites();
    await this.waitForWrites();
    if (this.writeBuffer.length === 0) return;
    throw this.lastWriteError ?? new WireError(
      WireErrors.codes.RECORDS_WRITE_FAILED,
      'Wire journal has unflushed records',
      { details: { scope: this.wireScope, key: AGENT_WIRE_RECORD_KEY } },
    );
  }

  private async waitForWrites(): Promise<void> {
    while (this.writeDrain !== undefined) {
      await this.writeDrain;
    }
  }

  async *readJournal(): AsyncIterable<WireRecord> {
    await this.ensureOpened();
    for (const entry of this.replica.entries()) {
      yield entry.event.persistent;
    }
  }

  get journalRef(): AgentJournalRef {
    return { tree: this.wireScope, branch: this.treeSnapshot?.activeBranch ?? MAIN_BRANCH };
  }

  append(record: WireRecord, dehydrate?: RecordDehydrator): void {
    this.appendRecord(record, dehydrate);
  }

  async *read(): AsyncIterable<WireRecord> {
    await this.ensureOpened();
    const entries = this.runtimeLines();
    const tree = this.updateTreeSnapshot(entries, entries.at(-1)?.line ?? 0);
    const records = activeChain(entries, tree).map(({ record }) => record);
    for (const record of normalizeLegacyTurnSteerRecords(records)) yield record;
  }

  readRaw(): AsyncIterable<WireRecord> {
    return this.readJournal();
  }

  readHumanChain(): readonly WireLine[] {
    const entries = this.replica.entries()
      .filter((entry) => isHumanRecordType(entry.event.type))
      .map(runtimeLineOf);
    const tree = parseTree(entries, this.lines);
    return restorableChain(entries, tree);
  }

  readLoopChain(): readonly WireLine[] {
    if (!this.opened) {
      throw new BugIndicatingError('WireService.readLoopChain() requires open() first');
    }
    const entries = this.replica.entries()
      .filter((entry) => isHumanRecordType(entry.event.type) || isLoopProfileRecordType(entry.event.type))
      .map(runtimeLineOf);
    const tree = parseTree(entries, this.lines);
    return restorableChain(entries, tree);
  }

  readHumanJournal(): readonly WireLine[] {
    return this.replica.entries()
      .filter((entry) => isHumanRecordType(entry.event.type))
      .map(runtimeLineOf);
  }

  readRestoreChains(): WireRestoreChains {
    if (this.restoreChainsCache?.revision === this.replicaRevision) {
      return this.restoreChainsCache.chains;
    }
    const chains: WireRestoreChains = {
      restorable: this.readRestorableChain(),
      journal: this.readJournalChain(),
    };
    this.restoreChainsCache = { revision: this.replicaRevision, chains };
    return chains;
  }

  readRestorableChain(): readonly WireRecord[] {
    if (!this.opened) {
      throw new BugIndicatingError('WireService.readRestorableChain() requires open() first');
    }
    if (this.restorableChainCache?.revision === this.replicaRevision) {
      return this.restorableChainCache.records;
    }
    const entries = this.runtimeLines();
    const tree = this.updateTreeSnapshot(entries, entries.at(-1)?.line ?? 0);
    const records = normalizeLegacyTurnSteerRecords(restorableChain(entries, tree).map(({ record }) => record));
    this.restorableChainCache = { revision: this.replicaRevision, records };
    return records;
  }

  readJournalChain(): readonly WireRecord[] {
    if (!this.opened) {
      throw new BugIndicatingError('WireService.readJournalChain() requires open() first');
    }
    if (this.journalChainCache?.revision === this.replicaRevision) {
      return this.journalChainCache.records;
    }
    const records = this.runtimeLines().map(({ record }) => record);
    this.journalChainCache = { revision: this.replicaRevision, records };
    return records;
  }

  async readTaskRestore(): Promise<WireTaskRestore> {
    await this.ensureOpened();
    const entries: WireLine[] = [];
    for (const entry of this.replica.entries()) {
      const record = entry.event.persistent;
      if (record.type !== AGENT_SWITCHED_TYPE && !record.type.startsWith('task.')) continue;
      entries.push({ record, line: entry.seq });
    }
    const tree = parseTree(entries, this.lines);
    return {
      restorable: restorableChain(entries, tree).map(({ record }) => record),
      journal: entries.flatMap(({ record }) => (record.type === AGENT_SWITCHED_TYPE ? [] : [record])),
    };
  }

  async switchBranch(input: SwitchBranchInput): Promise<SwitchedBranch> {
    await this.ensureOpened();
    await this.drainPersisted();
    if (this.writeBuffer.length > 0) await this.flush();
    if (this.externallyModified()) {
      await this.open();
      if (this.writeBuffer.length > 0) await this.flush();
    }
    const entries = this.runtimeLines();
    const tree = this.updateTreeSnapshot(entries, this.lines);
    const forkLine = computeForkLine(
      activeChain(entries, tree),
      tree.pairedLegacyUndoLines,
      input.turns,
    );
    const base = { branch: branchForLine(tree, forkLine), line: forkLine };
    const branch = `b${tree.edges.length + 1}`;
    const edgeLine = this.lines + 1;
    const records = buildUndoSwitchRecords({
      agentId: this.agentId,
      branch,
      reason: input.reason ?? 'undo',
      base,
      turns: input.turns,
      edgeLine,
      fromTurnId: input.fromTurnId,
      time: Date.now(),
    });
    this.appendRecord(records.switched);
    this.appendRecord(records.legacyUndo);
    this.appendRecord(records.undone);
    await this.flush();
    await this.assertSwitchTripleAppended(records, edgeLine);
    this.updateTreeSnapshot(this.runtimeLines(), this.lines);
    return { branch, base, edgeLine, forkLine };
  }

  private async assertSwitchTripleAppended(
    records: UndoSwitchRecords,
    edgeLine: number,
  ): Promise<void> {
    const expected = [records.switched, records.legacyUndo, records.undone];
    const placed: WireRecord[] = [];
    let total = 0;
    const tolerate = { onTruncate: () => {} };
    for await (const record of this.log.read<WireRecord>(
      this.wireScope,
      AGENT_WIRE_RECORD_KEY,
      tolerate,
    )) {
      total += 1;
      if (total >= edgeLine && total < edgeLine + expected.length) placed.push(record);
    }
    const matches =
      placed.length === expected.length &&
      placed.every((record, index) => recordsMatch(record, expected[index]!));
    if (matches) return;
    throw new WireError(
      WireErrors.codes.RECORDS_WRITE_FAILED,
      'Wire journal changed while the undo switch triple was appended',
      { details: { scope: this.wireScope, lines: total, edgeLine } },
    );
  }

  private reportTreeDiagnostics(tree: WireTree): void {
    for (const line of tree.diagnostics.malformedSwitchLines) {
      const key = `line:${String(line)}`;
      if (this.reportedDiagnostics.has(key)) continue;
      this.reportedDiagnostics.add(key);
      onUnexpectedError(
        new WireError(
          WireErrors.codes.WIRE_UNKNOWN_RECORD,
          'Malformed agent.switched record ignored during tree projection',
          { details: { scope: this.wireScope, type: AGENT_SWITCHED_TYPE, line } },
        ),
      );
    }
    for (const branch of tree.diagnostics.duplicateBranches) {
      const key = `branch:${branch}`;
      if (this.reportedDiagnostics.has(key)) continue;
      this.reportedDiagnostics.add(key);
      onUnexpectedError(
        new WireError(
          WireErrors.codes.WIRE_UNKNOWN_RECORD,
          `Duplicate agent.switched branch '${branch}' ignored during tree projection`,
          { details: { scope: this.wireScope, type: AGENT_SWITCHED_TYPE, branch } },
        ),
      );
    }
  }

  branches(): readonly string[] {
    const tree = this.treeSnapshot;
    if (tree === undefined) return [MAIN_BRANCH];
    return tree.segments.map((segment) => segment.branch);
  }

  nextSeq(): number {
    return this.lines + 1;
  }

  settled(): Promise<void> {
    return this.drainPersisted();
  }

  private async readStableEntries(): Promise<JournalScan> {
    let truncation: AppendLogTruncation | undefined;
    const source = this.log.read<WireRecord>(this.wireScope, AGENT_WIRE_RECORD_KEY, {
      adoptRevision: true,
      onTruncate: (info) => {
        truncation = info;
      },
    });
    let migrations: readonly WireMigration[] = [];
    let needsRewrite = false;
    let newerWireVersion = false;
    let recordIndex = 0;
    let rawLine = 0;
    let hasRecords = false;
    let lastClearRaw: number | undefined;
    let lastClearIndex: number | undefined;
    const scanned: ScannedRecord[] = [];
    const push = (persistent: WireRecord, runtime: WireRecord, line: number): void => {
      scanned.push({ persistent, runtime, rawLine: line });
      if (persistent.type === 'context.clear') {
        lastClearRaw = line;
        lastClearIndex = scanned.length;
      }
    };

    for await (const candidate of source) {
      rawLine++;
      const sourceRecord: unknown = candidate;
      if (!isWireRecord(sourceRecord)) {
        this.reportSkippedRecord(undefined, recordIndex, true);
        recordIndex++;
        continue;
      }
      if (!hasRecords) {
        hasRecords = true;
        if (sourceRecord.type !== 'metadata') {
          needsRewrite = true;
          migrations = [migrateV1_4ToV1_5];
          const envelope = createWireMetadataRecord();
          push(envelope, fromPersistentWireRecord(envelope), rawLine);
        } else if (!isWireMetadataRecord(sourceRecord)) {
          throw new StorageError(
            StorageErrors.codes.STORAGE_CORRUPTED,
            'Agent wire metadata is malformed',
            { details: { scope: this.wireScope, key: AGENT_WIRE_RECORD_KEY } },
          );
        } else {
          assertWireReaderVersion(sourceRecord.min_protocol_version);
          if (isNewerWireVersion(sourceRecord.protocol_version)) {
            newerWireVersion = true;
          } else {
            migrations = resolveWireMigrations(sourceRecord.protocol_version);
            if (sourceRecord.protocol_version !== WIRE_PROTOCOL_VERSION) {
              needsRewrite = true;
            }
          }
        }
      }

      const migratedRecord = migrateWireRecord(sourceRecord, migrations);
      const record =
        !newerWireVersion && migratedRecord.type === 'metadata'
          ? { ...migratedRecord, protocol_version: WIRE_PROTOCOL_VERSION }
          : migratedRecord;
      const normalized = newerWireVersion
        ? record
        : this.normalizePlanRevisionRecord(record, recordIndex);
      if (
        !newerWireVersion &&
        record.type === 'plan.revision' &&
        normalized !== undefined &&
        'path' in record &&
        !('key' in record)
      ) {
        needsRewrite = true;
      }
      if (normalized === undefined) {
        if (record.type === 'plan.revision') recordIndex++;
        continue;
      }
      const outputRecord =
        needsRewrite && normalized.type === 'metadata'
          ? { ...normalized, min_protocol_version: WIRE_MIN_READER_VERSION }
          : normalized;
      push(outputRecord, fromPersistentWireRecord(outputRecord), rawLine);
      if (outputRecord.type !== 'metadata') {
        recordIndex++;
      }
    }

    if (!hasRecords) {
      needsRewrite = true;
      const envelope = createWireMetadataRecord();
      push(envelope, fromPersistentWireRecord(envelope), 1);
    }
    if (needsRewrite && !newerWireVersion && scanned[0]?.persistent.type === 'metadata') {
      const first = scanned[0];
      const stamped = { ...first.persistent, min_protocol_version: WIRE_MIN_READER_VERSION };
      scanned[0] = { persistent: stamped, runtime: fromPersistentWireRecord(stamped), rawLine: first.rawLine };
    }

    const compacted = needsRewrite || truncation !== undefined;
    const entries = scanned.map((item, index) =>
      toReplicaEntry(item.persistent, compacted ? index + 1 : item.rawLine, item.runtime),
    );
    return {
      entries,
      lines: compacted ? scanned.length : rawLine,
      lastClearLine: compacted ? lastClearIndex : lastClearRaw,
      rewriteRecords: compacted ? scanned.map((item) => item.persistent) : undefined,
      truncation,
    };
  }

  lineCount(): number {
    return this.lines;
  }

  lastContextClearLine(): number | undefined {
    return this.lastClearLine;
  }

  journalPath(): string | undefined {
    return this.storage.pathFor(this.wireScope, AGENT_WIRE_RECORD_KEY);
  }

  journalBytes(): number | undefined {
    return this.storage.sizeSync(this.wireScope, AGENT_WIRE_RECORD_KEY);
  }

  externallyModified(): boolean {
    return this.log.externallyModified(this.wireScope, AGENT_WIRE_RECORD_KEY);
  }

  private async rewriteJournal(records: WireRecord[]): Promise<void> {
    if (
      !this.sessionLocks.tryHold(this.sessionContext.sessionId) ||
      this.externallyModified()
    ) {
      throw new WireError(
        WireErrors.codes.RECORDS_WRITE_FAILED,
        'Wire journal migration did not complete; record was not appended',
        { details: { scope: this.wireScope, key: AGENT_WIRE_RECORD_KEY } },
      );
    }
    let failure: { readonly error: unknown } | undefined;
    await this.log.rewrite(this.wireScope, AGENT_WIRE_RECORD_KEY, records, {
      onError: (error) => {
        failure = { error };
      },
    });
    if (failure !== undefined) throw failure.error;
  }

  private async repairJournal(records: WireRecord[], truncation: AppendLogTruncation): Promise<void> {
    if (
      this.sessionLocks.tryHold(this.sessionContext.sessionId) &&
      !this.externallyModified()
    ) {
      const outcome = await repairWireJournal(
        {
          appendLog: this.log,
          storage: this.storage,
          log: this.logger,
          telemetry: this.telemetry,
        },
        this.wireScope,
        AGENT_WIRE_RECORD_KEY,
        records,
        truncation,
      );
      if (outcome !== 'failed') return;
    }
    throw new WireError(
      WireErrors.codes.RECORDS_WRITE_FAILED,
      'Wire journal repair did not complete; record was not appended',
      {
        details: {
          scope: this.wireScope,
          key: AGENT_WIRE_RECORD_KEY,
          lineNumber: truncation.lineNumber,
        },
      },
    );
  }

  async drainPersisted(): Promise<void> {
    await this.openPromise;
    await this.waitForWrites();
  }

  async flush(): Promise<void> {
    await this.openPromise;
    await this.drainWriteBuffer();
    await this.log.flushLog(this.wireScope, AGENT_WIRE_RECORD_KEY);
  }

  private normalizePlanRevisionRecord(
    record: WireRecord,
    index: number,
  ): WireRecord | undefined {
    if (record.type !== 'plan.revision' || 'key' in record) return record;
    if (!('path' in record) || typeof record['path'] !== 'string') {
      this.telemetry.track2('wire_plan_revision_migrated', {
        record_type: 'plan.revision',
        legacy_field: 'path',
        migration_outcome: 'skipped',
      });
      this.reportSkippedRecord(record.type, index, true);
      return undefined;
    }
    const key = extractLegacyPlanRevisionKey(record['path'], this.agentId);
    this.telemetry.track2('wire_plan_revision_migrated', {
      record_type: 'plan.revision',
      legacy_field: 'path',
      migration_outcome: key === undefined ? 'skipped' : 'migrated',
    });
    if (key === undefined) {
      this.reportSkippedRecord(record.type, index, true);
      return undefined;
    }
    const { path: _path, ...rest } = record;
    return { ...rest, key };
  }

  private reportSkippedRecord(type: string | undefined, index: number, malformed = false): void {
    onUnexpectedError(
      new WireError(
        WireErrors.codes.WIRE_UNKNOWN_RECORD,
        type === undefined
          ? 'Malformed wire record skipped during restore'
          : malformed
            ? `Malformed wire record type '${type}' skipped during restore`
            : `Unknown wire record type '${type}' skipped during restore`,
        { details: { type, index } },
      ),
    );
  }
}

interface WireReplicaRecord {
  readonly type: string;
  readonly persistent: WireRecord;
  runtime?: WireRecord;
}

function timeOfRecord(record: WireRecord): number {
  const time = record['time'] ?? record['created_at'];
  return typeof time === 'number' ? time : 0;
}

function toReplicaEntry(
  persistent: WireRecord,
  line: number,
  runtime?: WireRecord,
): Entry<WireReplicaRecord> {
  return {
    seq: line,
    time: timeOfRecord(persistent),
    event: { type: persistent.type, persistent, runtime },
  };
}

function runtimeLineOf(entry: Entry<WireReplicaRecord>): WireLine {
  const payload = entry.event;
  const runtime = payload.runtime ?? fromPersistentWireRecord(payload.persistent);
  payload.runtime = runtime;
  return { record: runtime, line: entry.seq };
}

function isLoopProfileRecordType(type: string): boolean {
  return type === 'profile.bind' ||
    type === 'config.update' ||
    type === 'tools.set_active_tools' ||
    type === 'tools.reset_active_tools' ||
    type === 'tools.settled' ||
    type === 'tool_select.initialized';
}

type UnknownRecord = Record<string, unknown>;

const CONTEXT_MESSAGE_FIELDS = [
  'id',
  'providerMessageId',
  'name',
  'origin',
  'isError',
  'partial',
  'toolCallDisplays',
  'note',
  'usage',
  'llmTiming',
  'durationMs',
] as const;

function isUnknownRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function fromPersistentPart(part: unknown): ContentPart {
  return toCorePart(part as LegacyContentPart);
}

function toPersistentContextMessage(message: Message): UnknownRecord {
  const legacy = fromLlmMessage(fromCoreMessage(message));
  const output: UnknownRecord = { ...legacy };
  const source = message as unknown as UnknownRecord;
  for (const key of CONTEXT_MESSAGE_FIELDS) {
    if (source[key] !== undefined) output[key] = source[key];
  }
  return output;
}

function fromPersistentContextMessage(message: unknown): UnknownRecord {
  const source = message as LegacyContractMessage & UnknownRecord;
  const output: UnknownRecord = { ...toCoreMessage(toLlmMessage(source)) };
  for (const key of CONTEXT_MESSAGE_FIELDS) {
    if (source[key] !== undefined) output[key] = source[key];
  }
  return output;
}

function toPersistentLoopEvent(event: unknown): unknown {
  if (!isUnknownRecord(event)) return event;
  if (event['type'] === 'content.part') {
    return { ...event, part: fromCorePart(event['part'] as ContentPart) };
  }
  if (event['type'] === 'tool.result' && isUnknownRecord(event['result'])) {
    const result = event['result'];
    const output = result['output'];
    if (Array.isArray(output)) {
      return {
        ...event,
        result: { ...result, output: output.map((part) => fromCorePart(part as ContentPart)) },
      };
    }
  }
  return event;
}

function fromPersistentLoopEvent(event: unknown): unknown {
  if (!isUnknownRecord(event)) return event;
  if (event['type'] === 'content.part') {
    return { ...event, part: fromPersistentPart(event['part']) };
  }
  if (event['type'] === 'tool.result' && isUnknownRecord(event['result'])) {
    const result = event['result'];
    const output = result['output'];
    if (Array.isArray(output)) {
      return { ...event, result: { ...result, output: output.map(fromPersistentPart) } };
    }
  }
  return event;
}

function toPersistentHistoryMessage(message: Message): UnknownRecord {
  const output = toPersistentContextMessage(message);
  if (!Array.isArray(output['content'])) return output;
  output['content'] = message.content.map((part, index) => {
    const converted = (output['content'] as unknown[])[index];
    return part.type === 'text' && part.contentType !== undefined && isUnknownRecord(converted)
      ? { ...converted, contentType: part.contentType }
      : converted;
  });
  return output;
}

function fromPersistentHistoryMessage(message: unknown): UnknownRecord {
  const output = fromPersistentContextMessage(message);
  if (!isUnknownRecord(message) || !Array.isArray(message['content']) || !Array.isArray(output['content'])) {
    return output;
  }
  output['content'] = (output['content'] as unknown[]).map((part, index) => {
    const source = (message['content'] as unknown[])[index];
    return isUnknownRecord(source) && typeof source['contentType'] === 'string' && isUnknownRecord(part)
      ? { ...part, contentType: source['contentType'] }
      : part;
  });
  return output;
}

export function toPersistentWireRecord(record: WireRecord): WireRecord {
  const humanType = humanEventType(record.type, HUMAN_AGENT_DOMAIN);
  if (humanType !== undefined) {
    return historyRecordToPersistent(humanType, record) as WireRecord;
  }
  if (record.type === 'context.append_message') {
    return {
      ...record,
      message: toPersistentHistoryMessage(record['message'] as Message),
    };
  }
  if (record.type === 'context.append_loop_event') {
    return { ...record, event: toPersistentLoopEvent(record['event']) };
  }
  if (record.type === 'context.apply_compaction' && isUnknownRecord(record['summary'])) {
    return { ...record, summary: toPersistentContextMessage(record['summary'] as unknown as Message) };
  }
  return record;
}

export function fromPersistentWireRecord(record: WireRecord): WireRecord {
  const humanType = humanEventType(record.type, HUMAN_AGENT_DOMAIN);
  if (humanType !== undefined) {
    return historyRecordFromPersistent(humanType, record) as WireRecord;
  }
  if (record.type === 'context.append_message') {
    return { ...record, message: fromPersistentHistoryMessage(record['message']) };
  }
  if (record.type === 'context.append_loop_event') {
    return { ...record, event: fromPersistentLoopEvent(record['event']) };
  }
  if (record.type === 'context.apply_compaction' && isUnknownRecord(record['summary'])) {
    return { ...record, summary: fromPersistentContextMessage(record['summary']) };
  }
  return record;
}

function recordsMatch(a: WireRecord, b: WireRecord): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
