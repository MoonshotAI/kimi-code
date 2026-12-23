import { BugIndicatingError } from '#/_base/errors/errors';
import { onUnexpectedError } from '#/_base/errors/unexpectedError';
import { Service } from '#/_base/di/service';
import { ILogService } from '#/_base/log/log';
import { IAgentBlobService, type PendingBlob } from '#/agent/blob/agentBlobService';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import type { ContentPart, Message } from '@moonshot-ai/core/llm/message';
import type { AppendLogSpan } from '@moonshot-ai/core/store/append-log';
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
import { createLoopProjection } from '#/agent/loop/journal';
import { createUndoProjection } from '#/agent/undo/turnUndo';
import { ReplayIndex, type ReplayKind, type RuntimeSnapshots, useReplayView } from './replaySource';
import { BLOCK_LINES, WireSpans, type WireSpanView } from './wireSpans';
import { WireWindow } from './wireWindow';
import { markWireTurnClockOnly } from './turnInput';
import { coldProjection } from './coldProjection';
import { repairWireJournal } from './repair';
import {
  activeChain,
  activeRanges,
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

interface PreparedAppend {
  readonly persistent: WireRecord;
  readonly runtime: WireRecord;
  readonly blobs: readonly PendingBlob[];
}

interface JournalScan {
  readonly spans: WireSpans | undefined;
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
  private spans: WireSpans | undefined;
  private window = new WireWindow();
  private epoch = 0;
  private prefix: readonly Entry<WireReplicaRecord>[] | undefined;
  private lines = 0;
  private lastClearLine: number | undefined;
  private readonly agentId: string;
  private readonly writeBuffer: WriteTask[] = [];
  private writeDrain: Promise<void> | undefined;
  private lastWriteError: Error | undefined;
  private treeSnapshot: WireTree | undefined;
  private pendingSwitch = false;
  private readonly replica: MutableReplica<WireReplicaRecord> = createReplica<WireReplicaRecord>();
  private replicaRevision = 0;
  private runtime?: {
    through: number;
    loop: ReturnType<typeof createLoopProjection>;
    undo: ReturnType<typeof createUndoProjection>;
  };
  private readonly projections = new Map<'loop' | 'undo', { fold: unknown; value: unknown }>();
  private replayIndex: ReplayIndex;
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
    this.replayIndex = new ReplayIndex(this.agentId);
    this.spans = this.createSpans();
    this._register(this.log.acquire(this.wireScope, AGENT_WIRE_RECORD_KEY));
    this._register(
      this.log.bindWriteGuard(this.wireScope, AGENT_WIRE_RECORD_KEY, () =>
        !this.observing && this.sessionLocks.tryHold(this.sessionContext.sessionId),
      ),
    );
  }

  get retiredThrough(): number {
    return this.window.through;
  }

  get readOnly(): boolean {
    return this.observing;
  }

  openReadOnly(): Promise<void> {
    this.observing = true;
    return this.open();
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
      for (const item of concurrent) this.persistAppend(item);
      throw error;
    } finally {
      this.appendsDuringScan = undefined;
    }
    if (rescan) this.writeBuffer.length = 0;
    this.window = new WireWindow();
    this.runtime = undefined;
    this.epoch++;
    this.spans = scan.spans;
    this.replica.reset(scan.entries);
    this.replicaRevision += 1;
    this.clearCaches();
    this.replayIndex = new ReplayIndex(this.agentId);
    this.lines = scan.lines;
    this.lastClearLine = scan.lastClearLine;
    const switches: WireLine[] = [];
    for (const entry of scan.entries) {
      const { record, line } = runtimeLineOf(entry);
      this.replayIndex.append(record, line);
      if (record.type === AGENT_SWITCHED_TYPE) switches.push({ record, line });
    }
    this.updateTreeSnapshot(switches, this.lines);
    if (scan.rewriteRecords !== undefined && !this.observing) {
      this.enqueueWrite({
        kind: 'rewrite',
        records: scan.rewriteRecords,
        truncation: scan.truncation,
      });
    }
    this.opened = true;
    for (const item of [...deferred, ...concurrent]) {
      this.appendOpened(item);
    }
    if (scan.rewriteRecords !== undefined) {
      await this.waitForWrites();
    }
  }

  private createSpans(): WireSpans | undefined {
    return this.journalPath() === undefined ? undefined : new WireSpans();
  }

  spanView(): WireSpanView | undefined {
    if (this.pendingSwitch) {
      if (this.window.through && !this.prefix) return undefined;
      this.updateTreeSnapshot(this.runtimeLines(), this.lines);
    }
    return this.spans?.view(this.replicaRevision, this.journalRef.branch, (revision) => {
      if (revision.generation !== this.replicaRevision || revision.branch !== this.journalRef.branch) return false;
      try {
        const disk = this.storage.revisionSync?.(this.wireScope, AGENT_WIRE_RECORD_KEY);
        return disk?.revision === revision.file && disk.size === revision.size;
      } catch {
        return false;
      }
    });
  }

  async ensureOpened(): Promise<void> {
    if (this.opened && !this.externallyModified()) return;
    await this.open();
  }

  private clearCaches(): void {
    this.restoreChainsCache = undefined;
    this.restorableChainCache = undefined;
    this.journalChainCache = undefined;
    this.projections.clear();
  }

  private retirementGuard: (() => boolean) | undefined;

  bindRetirementGuard(guard: () => boolean): { dispose(): void } {
    this.retirementGuard = guard;
    return { dispose: () => { if (this.retirementGuard === guard) this.retirementGuard = undefined; } };
  }

  private buildRuntime() {
    return {
      loop: createLoopProjection(this.readLoopChain()),
      undo: createUndoProjection(this.readHumanJournal()),
      through: this.lines,
    };
  }

  needsReplayForAppend(record: WireRecord): boolean {
    return this.runtime?.loop.requiresReplay({ record, line: this.lines + 1 }) ?? false;
  }

  confirmPublished({ view, throughSeq }: { view: WireSpanView; throughSeq: number }, runtimeReadyThrough = this.lines): number {
    const previous = this.window.through;
    if (Math.min(throughSeq, runtimeReadyThrough) < previous + BLOCK_LINES || throughSeq > this.lines ||
        !this.opened || this.observing || this.openPromise || this.pendingSwitch ||
        this.writeBuffer.length || this.writeDrain || this.lastWriteError ||
        !this.spans?.owns(view) || !view.current() || this.externallyModified() ||
        !this.sessionLocks.tryHold(this.sessionContext.sessionId) ||
        !this.retirementGuard?.() || !view.current()) return previous;
    const runtime = this.runtime ?? this.buildRuntime();
    if (!view.current()) return previous;
    const ready = Math.min(runtimeReadyThrough, runtime.through);
    const cut = this.window.retire(this.spans.durableThrough, throughSeq, ready);
    if (cut > previous) {
      this.runtime = runtime;
      this.replica.reset(this.replica.entries().filter((entry) => entry.seq > cut));
      this.clearCaches();
      this.replayIndex.releaseUsage();
    }
    return cut;
  }

  private completeEntries(): readonly Entry<WireReplicaRecord>[] {
    if (!this.window.through) return this.replica.entries();
    if (!this.prefix) throw new BugIndicatingError('Complete wire history requires a replay view');
    return this.prefix.concat(this.replica.entries());
  }

  private async withHistory<T>(run: () => T, signal?: AbortSignal): Promise<T> {
    const release = this.window.pin();
    const epoch = this.epoch;
    try {
      if (!this.window.through) return run();
      const spans = this.spans;
      if (!spans || spans.durableThrough < this.window.through) throw new Error('Missing durable wire prefix');
      const prefix: Entry<WireReplicaRecord>[] = [];
      for await (const block of this.window.blocks(this.storage, this.wireScope, spans, signal)) {
        for (const { record, line } of block) prefix.push(toReplicaEntry(record, line));
      }
      signal?.throwIfAborted();
      if (epoch !== this.epoch || this.openPromise || this.externallyModified() || spans.durableThrough < this.window.through) {
        throw new Error('Wire journal changed during replay');
      }
      this.prefix = prefix;
      try {
        return run();
      } finally {
        this.prefix = undefined;
        this.clearCaches();
      }
    } finally {
      release();
    }
  }

  private runtimeLines(): WireLine[] {
    return this.completeEntries().map(runtimeLineOf);
  }

  private updateTreeSnapshot(entries: readonly WireLine[], lastLine: number): WireTree {
    const tree = parseTree(entries, lastLine);
    this.treeSnapshot = tree;
    this.pendingSwitch = false;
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
    this.appendOpened(prepared);
  }

  private appendOpened(item: PreparedAppend): void {
    const runtime = this.runtime;
    const record = item.runtime;
    const rebuild = runtime && (record.type === AGENT_SWITCHED_TYPE || this.needsReplayForAppend(record));
    if (rebuild && !this.prefix) throw new BugIndicatingError('Historical change requires a replay view');
    const line = this.lines + 1;
    if (runtime && !rebuild) {
      const human = isHumanRecordType(record.type);
      if ((human || isLoopProfileRecordType(record.type)) && record.type !== 'context.undone' &&
          !(record.type === 'context.undo' && this.treeSnapshot?.pairedLegacyUndoLines.has(line))) {
        runtime.loop.append({ record, line });
      }
      if (human) runtime.undo.append({ record, line });
      runtime.through = line;
    }
    this.lines = line;
    this.replica.append(toReplicaEntry(item.persistent, this.lines, item.runtime));
    if (rebuild) {
      if (record.type === AGENT_SWITCHED_TYPE) this.updateTreeSnapshot(this.runtimeLines(), this.lines);
      this.runtime = this.buildRuntime();
    }
    this.replicaRevision += 1;
    this.clearCaches();
    this.replayIndex.append(item.runtime, line);
    if (item.persistent.type === 'context.clear') this.lastClearLine = this.lines;
    if (item.persistent.type === AGENT_SWITCHED_TYPE) {
      this.epoch++;
      this.pendingSwitch = true;
    }
    if (this.appendsDuringScan !== undefined) this.appendsDuringScan.push(item);
    else this.persistAppend(item);
  }

  private persistAppend(item: PreparedAppend): void {
    if (this.observing) return;
    if (item.blobs.length === 0 && this.writeBuffer.length === 0) {
      this.log.append(this.wireScope, AGENT_WIRE_RECORD_KEY, item.persistent, {
        onError: onUnexpectedError,
        onCommit: this.spans?.commit,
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
        onCommit: this.spans?.commit,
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

  async *stream(kind: ReplayKind, signal?: AbortSignal): AsyncIterable<WireLine> {
    signal?.throwIfAborted();
    await this.ensureOpened();
    signal?.throwIfAborted();
    const release = this.window.pin();
    const epoch = this.epoch;
    const cold = this.window.through > 0;
    try {
      const check = () => {
        signal?.throwIfAborted();
        if (cold && epoch !== this.epoch) throw new Error('Wire journal changed during replay');
      };
      check();
      if (cold && (kind === 'active' || kind === 'restorable')) {
        const tail = this.replica.entries();
        const spans = this.spans;
        if (!spans || spans.durableThrough < this.window.through) throw new Error('Missing durable wire prefix');
        const tree = this.treeSnapshot!;
        const ranges = activeRanges(tree);
        ranges.at(-1)!.ceil = this.lines;
        const active = (line: number) => ranges.some(range => line >= range.floor && line <= range.ceil);
        const { prompts, injections } = this.replayIndex;
        const surviving = new Set<string>();
        if (kind === 'restorable' && tree.edges.length) {
          for (const [line, id] of prompts) if (id !== undefined && active(line)) surviving.add(id);
        }
        const include = (line: number) => {
          if (active(line)) return true;
          if (kind === 'active') return false;
          const owner = injections.get(line);
          return prompts.has(line) || (injections.has(line) && (owner === undefined || surviving.has(owner)));
        };
        const select = (rows: WireLine[]) => rows.filter(({ record, line }) => {
          if (record.type === AGENT_SWITCHED_TYPE) return false;
          if (kind === 'active') return true;
          if (record.type === 'context.undone') return false;
          return record.type !== 'context.undo' || !tree.pairedLegacyUndoLines.has(line);
        }).map(row => row.record.type === 'turn.prompt' && !active(row.line)
          ? { line: row.line, record: markWireTurnClockOnly(row.record) } : row);
        const { window, storage, wireScope } = this;
        const validate = () => {
          check();
          if (this.externallyModified()) throw new Error('Wire journal changed during replay');
        };
        const blocks = async function* () {
          for await (const block of window.blocks(storage, wireScope, spans, signal, include)) {
            validate();
            yield select(block.map(({ record, line }) => ({ record: fromPersistentWireRecord(record), line })));
          }
          yield select(tail.filter(entry => include(entry.seq)).map(runtimeLineOf));
        };
        for await (const row of coldProjection(blocks, this.replayIndex.hasSteer)) {
          check();
          yield row;
        }
      } else if (kind === 'raw' || kind === 'journal') {
        const tail = this.replica.entries();
        if (cold) {
          const spans = this.spans;
          if (!spans || spans.durableThrough < this.window.through) throw new Error('Missing durable wire prefix');
          for await (const block of this.window.blocks(this.storage, this.wireScope, spans, signal)) {
            if (this.externallyModified()) throw new Error('Wire journal changed during replay');
            for (const entry of block) {
              check();
              yield kind === 'raw' ? entry : { line: entry.line, record: fromPersistentWireRecord(entry.record) };
            }
          }
        }
        for (const entry of tail) {
          check();
          yield kind === 'raw' ? { record: entry.event.persistent, line: entry.seq } : runtimeLineOf(entry);
        }
      } else {
        const snapshot = this.completeEntries();
        const entries = snapshot.map(runtimeLineOf);
        const tree = parseTree(entries, snapshot.at(-1)?.seq ?? 0);
        const chain = kind === 'active' ? activeChain(entries, tree) : restorableChain(entries, tree);
        const indexes: number[] = [];
        const records = normalizeLegacyTurnSteerRecords(chain.map(({ record }) => record), indexes);
        for (const [i, record] of records.entries()) {
          check();
          yield { record, line: chain[indexes[i]!]!.line };
        }
      }
      check();
      if (cold && this.externallyModified()) throw new Error('Wire journal changed during replay');
    } finally {
      release();
    }
  }

  async withReplayView<T>(run: (view: WireRestoreChains) => T): Promise<T> {
    await this.ensureOpened();
    return this.withHistory(() => useReplayView(this.readRestoreChains(), run));
  }

  project<K extends keyof RuntimeSnapshots>(kind: K, fold: (lines: readonly WireLine[]) => RuntimeSnapshots[K]): RuntimeSnapshots[K] {
    const cached = this.projections.get(kind);
    if (cached?.fold === fold) return cached.value as RuntimeSnapshots[K];
    const value = this.runtime
      ? this.runtime[kind].snapshot() as RuntimeSnapshots[K]
      : fold(kind === 'loop' ? this.readLoopChain() : this.readHumanJournal());
    this.projections.set(kind, { fold, value });
    return value;
  }

  async *readJournal(): AsyncIterable<WireRecord> {
    for await (const { record } of this.stream('raw')) yield record;
  }

  get journalRef(): AgentJournalRef {
    return { tree: this.wireScope, branch: this.treeSnapshot?.activeBranch ?? MAIN_BRANCH };
  }

  append(record: WireRecord, dehydrate?: RecordDehydrator): void {
    this.appendRecord(record, dehydrate);
  }

  async *read(): AsyncIterable<WireRecord> {
    for await (const { record } of this.stream('active')) yield record;
  }

  readRaw(): AsyncIterable<WireRecord> {
    return this.readJournal();
  }

  readHumanChain(): readonly WireLine[] {
    const entries = this.completeEntries()
      .filter((entry) => isHumanRecordType(entry.event.type))
      .map(runtimeLineOf);
    const tree = parseTree(entries, this.lines);
    return restorableChain(entries, tree);
  }

  readLoopChain(): readonly WireLine[] {
    if (!this.opened) {
      throw new BugIndicatingError('WireService.readLoopChain() requires open() first');
    }
    const entries = this.completeEntries()
      .filter((entry) => isHumanRecordType(entry.event.type) || isLoopProfileRecordType(entry.event.type))
      .map(runtimeLineOf);
    const tree = parseTree(entries, this.lines);
    return restorableChain(entries, tree);
  }

  readHumanJournal(): readonly WireLine[] {
    return this.completeEntries()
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

  readJournalChain(types?: ReadonlySet<string>): readonly WireRecord[] {
    if (!this.opened) {
      throw new BugIndicatingError('WireService.readJournalChain() requires open() first');
    }
    if (types !== undefined) {
      const selected = this.replayIndex.journal(types);
      if (selected !== undefined) return selected;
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
    const delivered = new Set(this.replayIndex.delivered);
    const entries: WireLine[] = [];
    const lines = this.lines;
    const collect = (record: WireRecord, line: number) => {
      if (record.type === AGENT_SWITCHED_TYPE || record.type.startsWith('task.')) entries.push({ record, line });
    };
    const release = this.window.pin();
    try {
      const tail = this.replica.entries();
      if (this.window.through) {
        const spans = this.spans;
        const epoch = this.epoch;
        if (!spans || spans.durableThrough < this.window.through) throw new Error('Missing durable wire prefix');
        for await (const block of this.window.blocks(this.storage, this.wireScope, spans)) {
          if (epoch !== this.epoch || this.externallyModified()) throw new Error('Wire journal changed during replay');
          for (const { record, line } of block) collect(record, line);
        }
      }
      for (const entry of tail) collect(entry.event.persistent, entry.seq);
    } finally {
      release();
    }
    const tree = parseTree(entries, lines);
    return {
      delivered,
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
    const { records, result } = await this.withHistory(() => this.appendSwitch(input));
    await this.flush();
    await this.assertSwitchTripleAppended(records, result.edgeLine);
    return result;
  }

  private appendSwitch(input: SwitchBranchInput): { records: UndoSwitchRecords; result: SwitchedBranch } {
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
    this.updateTreeSnapshot(this.runtimeLines(), this.lines);
    return { records, result: { branch, base, edgeLine, forkLine } };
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
    const spans = this.createSpans();
    let span: AppendLogSpan | undefined;
    let rawLine = 0;
    const source = this.log.read<WireRecord>(this.wireScope, AGENT_WIRE_RECORD_KEY, {
      adoptRevision: true,
      onSpan: spans && ((value) => { span = value; }),
      onScanned: spans && ((disk, lines, terminated) => spans.scanned(disk, rawLine, lines, terminated)),
      onTruncate: (info) => {
        truncation = info;
      },
    });
    let migrations: readonly WireMigration[] = [];
    let needsRewrite = false;
    let newerWireVersion = false;
    let recordIndex = 0;
    let hasRecords = false;
    let lastClearRaw: number | undefined;
    let lastClearIndex: number | undefined;
    const scanned: Entry<WireReplicaRecord>[] = [];
    const push = (persistent: WireRecord, runtime: WireRecord, line: number): void => {
      scanned.push(toReplicaEntry(persistent, line, runtime));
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
      if (span !== undefined) spans?.add(rawLine, span);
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
    if (needsRewrite && !newerWireVersion && scanned[0]?.event.type === 'metadata') {
      const stamped = { ...scanned[0].event.persistent, min_protocol_version: WIRE_MIN_READER_VERSION };
      scanned[0] = toReplicaEntry(stamped, 1, fromPersistentWireRecord(stamped));
    }

    const compacted = needsRewrite || truncation !== undefined;
    if (compacted) {
      for (const [i, entry] of scanned.entries()) {
        if (entry.seq !== i + 1) scanned[i] = { ...entry, seq: i + 1 };
      }
    }
    return {
      entries: scanned,
      spans: compacted ? this.createSpans() : spans,
      lines: compacted ? scanned.length : rawLine,
      lastClearLine: compacted ? lastClearIndex : lastClearRaw,
      rewriteRecords: compacted ? scanned.map((item) => item.event.persistent) : undefined,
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
      onCommit: this.spans?.commit,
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
        { onCommit: this.spans?.commit },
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
    this.lastWriteError = undefined;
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
