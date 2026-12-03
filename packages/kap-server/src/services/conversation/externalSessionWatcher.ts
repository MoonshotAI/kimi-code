import { watch, type FSWatcher } from 'node:fs';
import { stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

import {
  AGENT_WIRE_RECORD_KEY,
  ErrorCodes,
  IBootstrapService,
  ISessionIndex,
  ISessionLockService,
  MAIN_AGENT_ID,
  flattenChain,
  getLiveSessionById,
  ILogService,
  sessionOccupiedError,
  type IDisposable,
  type Scope,
  type SessionLockHolder,
  type WireRecord,
} from '@moonshot-ai/agent-core-v2';

import type {
  ConversationTurn,
  ConversationTurnsPage,
} from '../../protocol/conversation';
import type { SessionPendingInteraction } from '../../protocol/session';
import { WireRecordCache, type WireRecordSnapshot } from '../transcript/wireCache';
import {
  applyConversationRecord,
  createConversationState,
  endTurn,
  openTurn,
  settleOrphanTurns,
  COMPLETED,
  type ConversationState,
  type FeedbackTurnAttribution,
} from './conversationFold';
import {
  diffConversationTurns,
  sliceConversationPage,
  type ConversationEvent,
} from './conversationFeedHelpers';

const POLL_INTERVAL_MS = 450;

function isMissingFileError(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT';
}

function holderIdentity(holder: SessionLockHolder): string {
  return `${holder.pid}:${holder.token}`;
}

function holderOnlyFacts(holder: SessionLockHolder): ExternalSessionFacts {
  return {
    busy: false,
    mainTurnActive: false,
    pendingInteraction: 'none',
    externalHolder: toExternalLockFacts(holder),
  };
}

export interface ExternalLockFacts {
  readonly clientIdentity: string;
  readonly clientDisplayName?: string;
  readonly pid: number;
}

export interface ExternalSessionFacts {
  readonly busy: boolean;
  readonly mainTurnActive: boolean;
  readonly pendingInteraction: SessionPendingInteraction;
  readonly lastTurnReason?: 'completed' | 'cancelled' | 'failed';
  readonly externalHolder: ExternalLockFacts;
  readonly activeWireTurnId?: number;
}

export interface ExternalFeedStateEvent {
  readonly sessionId: string;
  readonly facts: ExternalSessionFacts | undefined;
}

export interface ConversationFeedLike extends IDisposable {
  readonly ready: Promise<ConversationFeedLike>;
  turns(): readonly ConversationTurn[];
  hasTrailingRejectedPrompt(): boolean;
  latestPromptId(): string | undefined;
  feedbackTurn(turnId: string, replyId?: string): FeedbackTurnAttribution | undefined;
  subscribe(listener: (event: ConversationEvent) => void): IDisposable;
  page(before: number | undefined, limit: number): Promise<ConversationTurnsPage>;
  undo(turnId: string): Promise<readonly string[]>;
}

export class ExternalConversationFeed implements ConversationFeedLike {
  readonly ready: Promise<ConversationFeedLike>;
  private state: ConversationState;
  private sent: readonly ConversationTurn[] = [];
  private readonly sentById = new Map<string, ConversationTurn>();
  private readonly listeners = new Set<(event: ConversationEvent) => void>();
  private readonly watchers: FSWatcher[] = [];
  private pollTimer: ReturnType<typeof setInterval> | undefined;
  private disposed = false;
  private started = false;
  private syncing = false;
  private pendingSync = false;
  private lastGeneration = -1;
  private lastRevision = -1;
  private lastRecordCount = -1;
  private lastHolderAlive = true;
  private lastHolderKey = '';
  private lastFactsKey = '';
  private queue: Promise<void> = Promise.resolve();

  constructor(
    private readonly watcher: ExternalSessionWatcher,
    readonly sessionId: string,
    readonly agentId: string,
    private readonly wirePath: string,
    private readonly lockPath: string,
  ) {
    this.state = createConversationState(
      agentId,
      undefined,
      process.env['KIMI_CODE_DEBUG'] === '1',
    );
    this.ready = this.initialSync().then(
      () => this,
      (error: unknown) => {
        this.dispose();
        throw error;
      },
    );
  }

  turns(): readonly ConversationTurn[] {
    return this.sent;
  }

  hasTrailingRejectedPrompt(): boolean {
    return this.state.trailingRejectedPrompt;
  }

  latestPromptId(): string | undefined {
    return this.state.latestPromptId;
  }

  feedbackTurn(): FeedbackTurnAttribution | undefined {
    return undefined;
  }

  subscribe(listener: (event: ConversationEvent) => void): IDisposable {
    if (this.disposed) return { dispose: () => {} };
    this.listeners.add(listener);
    this.ensureWatchStarted();
    return {
      dispose: () => {
        this.listeners.delete(listener);
        if (this.listeners.size === 0) this.stopWatch();
      },
    };
  }

  page(before: number | undefined, limit: number): Promise<ConversationTurnsPage> {
    return sliceConversationPage(this.sent, before, limit, (turn) => Promise.resolve(turn));
  }

  undo(): Promise<readonly string[]> {
    const holder = this.watcher.inspectExternalHolder(this.sessionId);
    return Promise.reject(sessionOccupiedError(this.sessionId, holder));
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.pendingSync = false;
    this.stopWatch();
    this.listeners.clear();
  }

  refresh(): void {
    if (this.disposed || !this.started) return;
    this.scheduleSync();
  }

  private async initialSync(): Promise<void> {
    await this.performSync(false);
    this.sent = this.state.turns;
    this.sentById.clear();
    for (const turn of this.sent) this.sentById.set(turn.turn_id, turn);
    this.started = true;
    if (this.listeners.size > 0) this.ensureWatchStarted();
  }

  private scheduleSync(): void {
    if (this.disposed) return;
    if (this.syncing) {
      this.pendingSync = true;
      return;
    }
    this.syncing = true;
    this.queue = this.runSyncStep(this.queue);
  }

  private async runSyncStep(prev: Promise<void>): Promise<void> {
    await prev;
    try {
      await this.performSync(true);
    } catch (error) {
      this.watcher.logWarn('external conversation sync failed', {
        sessionId: this.sessionId,
        agentId: this.agentId,
        error,
      });
    }
    this.syncing = false;
    if (this.pendingSync && !this.disposed) {
      this.pendingSync = false;
      this.scheduleSync();
    }
  }

  private async performSync(emitDiff: boolean): Promise<void> {
    if (this.disposed) return;
    const holder = this.watcher.inspectExternalHolder(this.sessionId);
    const holderAlive = holder !== undefined;
    const holderKey = holder === undefined ? '' : holderIdentity(holder);
    let snapshot: WireRecordSnapshot | undefined;
    let readFailed = false;
    try {
      snapshot = await this.watcher.readSnapshot(this.wirePath);
    } catch (error) {
      if (!isMissingFileError(error)) {
        readFailed = true;
        this.watcher.logWarn('external session wire read failed; keeping the last snapshot', {
          sessionId: this.sessionId,
          agentId: this.agentId,
          error,
        });
      }
    }
    if (this.disposed) return;

    const prevAlive = this.lastHolderAlive;
    if (readFailed) {
      this.lastHolderAlive = holderAlive;
      this.lastHolderKey = holderKey;
      if (prevAlive && !holderAlive) this.watcher.notifyLockReleased(this.sessionId);
      return;
    }

    const generation = snapshot?.generation ?? -1;
    const revision = snapshot?.revision ?? -1;
    const count = snapshot?.records.length ?? 0;
    const changed =
      generation !== this.lastGeneration ||
      revision !== this.lastRevision ||
      count !== this.lastRecordCount ||
      holderAlive !== this.lastHolderAlive ||
      holderKey !== this.lastHolderKey;
    if (!changed) return;

    this.lastGeneration = generation;
    this.lastRevision = revision;
    this.lastRecordCount = count;
    this.lastHolderAlive = holderAlive;
    this.lastHolderKey = holderKey;

    this.state = foldConversationFromRecords(
      snapshot?.records ?? [],
      this.agentId,
      holderAlive,
    );

    const facts = holder === undefined ? undefined : deriveExternalFacts(this.state, holder);
    this.watcher.updateCachedFacts(this.sessionId, facts);

    if (emitDiff) {
      this.sent = this.state.turns;
      diffConversationTurns(this.sentById, this.sent, (event) => {
        this.emit(event);
      });
      const factsKey = factsKeyOf(facts);
      if (factsKey !== this.lastFactsKey) {
        this.lastFactsKey = factsKey;
        this.watcher.notifyStateChanged(this.sessionId, facts);
      }
    } else {
      this.lastFactsKey = factsKeyOf(facts);
    }
    if (prevAlive && !holderAlive) this.watcher.notifyLockReleased(this.sessionId);
  }

  private ensureWatchStarted(): void {
    if (this.disposed || this.watchers.length > 0 || this.pollTimer !== undefined) return;
    this.attachFsWatcher(dirname(this.wirePath), basename(this.wirePath));
    this.attachFsWatcher(dirname(this.lockPath), basename(this.lockPath));
    this.pollTimer = setInterval(() => {
      this.scheduleSync();
    }, POLL_INTERVAL_MS);
    this.pollTimer.unref?.();
  }

  private attachFsWatcher(dir: string, targetName: string): void {
    try {
      const watcher = watch(dir, (_event, filename) => {
        if (filename !== null && filename !== undefined && filename !== targetName) {
          return;
        }
        this.scheduleSync();
      });
      watcher.on('error', (error) => {
        this.watcher.logWarn('external session file watch failed', {
          sessionId: this.sessionId,
          error,
        });
      });
      this.watchers.push(watcher);
    } catch (error) {
      if (!isMissingFileError(error)) {
        this.watcher.logWarn('external session file watch could not start', {
          sessionId: this.sessionId,
          error,
        });
      }
    }
  }

  private stopWatch(): void {
    if (this.pollTimer !== undefined) {
      clearInterval(this.pollTimer);
      this.pollTimer = undefined;
    }
    for (const watcher of this.watchers.splice(0)) {
      try {
        watcher.close();
      } catch {}
    }
  }

  private emit(event: ConversationEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch (error) {
        this.watcher.logWarn('external conversation listener failed', {
          sessionId: this.sessionId,
          agentId: this.agentId,
          error,
        });
      }
    }
  }
}

export class ExternalSessionWatcher implements IDisposable {
  private readonly cache = new WireRecordCache({ maxEntries: 64 });
  private readonly feeds = new Map<string, ExternalConversationFeed>();
  private readonly cachedFacts = new Map<
    string,
    { readonly facts: ExternalSessionFacts; readonly wireMtimeMs: number; readonly wireSize: number }
  >();
  private readonly stateListeners = new Set<(event: ExternalFeedStateEvent) => void>();
  private readonly releaseListeners = new Set<(sessionId: string) => void>();
  private disposed = false;

  constructor(
    private readonly core: Scope,
    private readonly homeDirOverride?: string,
  ) {}

  homeDir(): string | undefined {
    if (this.homeDirOverride !== undefined) return this.homeDirOverride;
    try {
      return this.core.accessor.get(IBootstrapService).homeDir;
    } catch {
      return undefined;
    }
  }

  logWarn(message: string, details: Record<string, unknown>): void {
    try {
      this.core.accessor.get(ILogService).warn(message, details);
    } catch {
      return;
    }
  }

  inspectExternalHolder(sessionId: string): SessionLockHolder | undefined {
    if (getLiveSessionById(this.core.accessor, sessionId) !== undefined) return undefined;
    try {
      const locks = this.core.accessor.get(ISessionLockService);
      if (locks.held(sessionId)) return undefined;
      return locks.inspect?.(sessionId);
    } catch (error) {
      this.logWarn('external session lock inspection failed', { sessionId, error });
      return undefined;
    }
  }

  async hasExternalSession(sessionId: string): Promise<boolean> {
    if (this.disposed) return false;
    if (this.inspectExternalHolder(sessionId) === undefined) return false;
    const resolved = await this.resolvePaths(sessionId, MAIN_AGENT_ID);
    return resolved !== undefined;
  }

  async openFeed(sessionId: string, agentId: string): Promise<ExternalConversationFeed | undefined> {
    if (this.disposed) return undefined;
    const holder = this.inspectExternalHolder(sessionId);
    if (holder === undefined) return undefined;
    const paths = await this.resolvePaths(sessionId, agentId);
    if (paths === undefined) return undefined;
    const key = feedKey(sessionId, agentId);
    const existing = this.feeds.get(key);
    if (existing !== undefined) {
      await existing.ready;
      if (this.feeds.get(key) !== existing) return undefined;
      if (this.inspectExternalHolder(sessionId) === undefined) {
        this.discardFeed(key, existing);
        return;
      }
      existing.refresh();
      return existing;
    }
    const feed = new ExternalConversationFeed(
      this,
      sessionId,
      agentId,
      paths.wirePath,
      paths.lockPath,
    );
    this.feeds.set(key, feed);
    try {
      await feed.ready;
    } catch (error) {
      if (this.feeds.get(key) === feed) this.feeds.delete(key);
      throw error;
    }
    if (this.inspectExternalHolder(sessionId) === undefined) {
      this.discardFeed(key, feed);
      return;
    }
    return feed;
  }

  private discardFeed(key: string, feed: ExternalConversationFeed): void {
    if (this.feeds.get(key) === feed) this.feeds.delete(key);
    feed.dispose();
    this.notifyLockReleased(feed.sessionId);
  }

  dropSession(sessionId: string): void {
    this.cachedFacts.delete(sessionId);
    for (const [key, feed] of this.feeds) {
      if (feed.sessionId !== sessionId) continue;
      this.feeds.delete(key);
      feed.dispose();
    }
  }

  getCachedFacts(sessionId: string): ExternalSessionFacts | undefined {
    if (this.disposed) return undefined;
    const holder = this.inspectExternalHolder(sessionId);
    if (holder === undefined) {
      this.cachedFacts.delete(sessionId);
      return undefined;
    }
    const cached = this.cachedFacts.get(sessionId);
    if (cached === undefined) return holderOnlyFacts(holder);
    return {
      ...cached.facts,
      externalHolder: toExternalLockFacts(holder),
    };
  }

  async resolveFacts(sessionId: string): Promise<ExternalSessionFacts | undefined> {
    if (this.disposed) return undefined;
    const holder = this.inspectExternalHolder(sessionId);
    if (holder === undefined) {
      this.cachedFacts.delete(sessionId);
      return undefined;
    }
    const paths = await this.resolvePaths(sessionId, MAIN_AGENT_ID);
    if (paths === undefined) return holderOnlyFacts(holder);
    let st: Awaited<ReturnType<typeof stat>> | undefined;
    try {
      st = await stat(paths.wirePath);
    } catch (error) {
      if (!isMissingFileError(error)) {
        this.logWarn('external session wire stat failed; keeping the last work state', {
          sessionId,
          error,
        });
        return this.cachedFactsOr(sessionId, holder);
      }
      st = undefined;
    }
    if (st === undefined) this.cachedFacts.delete(sessionId);
    const cached = this.cachedFacts.get(sessionId);
    if (
      cached !== undefined &&
      st !== undefined &&
      cached.wireSize === st.size &&
      cached.wireMtimeMs === st.mtimeMs
    ) {
      return {
        ...cached.facts,
        externalHolder: toExternalLockFacts(holder),
      };
    }
    let snapshot: WireRecordSnapshot | undefined;
    if (st !== undefined) {
      try {
        snapshot = await this.cache.readSnapshot(paths.wirePath);
      } catch (error) {
        if (isMissingFileError(error)) {
          this.cachedFacts.delete(sessionId);
          return holderOnlyFacts(holder);
        }
        this.logWarn('external session wire read failed; keeping the last work state', {
          sessionId,
          error,
        });
        return this.cachedFactsOr(sessionId, holder);
      }
    }
    const state = foldConversationFromRecords(snapshot?.records ?? [], MAIN_AGENT_ID, true);
    const facts = deriveExternalFacts(state, holder);
    if (st !== undefined) {
      this.cachedFacts.set(sessionId, {
        facts,
        wireMtimeMs: st.mtimeMs,
        wireSize: st.size,
      });
    }
    return facts;
  }

  private cachedFactsOr(sessionId: string, holder: SessionLockHolder): ExternalSessionFacts {
    const cached = this.cachedFacts.get(sessionId);
    if (cached === undefined) return holderOnlyFacts(holder);
    return { ...cached.facts, externalHolder: toExternalLockFacts(holder) };
  }

  onDidChangeState(listener: (event: ExternalFeedStateEvent) => void): IDisposable {
    this.stateListeners.add(listener);
    return {
      dispose: () => {
        this.stateListeners.delete(listener);
      },
    };
  }

  onDidReleaseLock(listener: (sessionId: string) => void): IDisposable {
    this.releaseListeners.add(listener);
    return {
      dispose: () => {
        this.releaseListeners.delete(listener);
      },
    };
  }

  readSnapshot(wirePath: string): Promise<WireRecordSnapshot> {
    return this.cache.readSnapshot(wirePath);
  }

  updateCachedFacts(sessionId: string, facts: ExternalSessionFacts | undefined): void {
    if (facts === undefined) {
      this.cachedFacts.delete(sessionId);
      return;
    }
    const existing = this.cachedFacts.get(sessionId);
    this.cachedFacts.set(sessionId, {
      facts,
      wireMtimeMs: existing?.wireMtimeMs ?? 0,
      wireSize: existing?.wireSize ?? -1,
    });
  }

  notifyStateChanged(sessionId: string, facts: ExternalSessionFacts | undefined): void {
    for (const listener of this.stateListeners) {
      try {
        listener({ sessionId, facts });
      } catch (error) {
        this.logWarn('external session state listener failed', { sessionId, error });
      }
    }
  }

  notifyLockReleased(sessionId: string): void {
    this.dropSession(sessionId);
    for (const listener of this.releaseListeners) {
      try {
        listener(sessionId);
      } catch (error) {
        this.logWarn('external session release listener failed', { sessionId, error });
      }
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const feed of this.feeds.values()) feed.dispose();
    this.feeds.clear();
    this.cachedFacts.clear();
    this.stateListeners.clear();
    this.releaseListeners.clear();
  }

  private async resolvePaths(
    sessionId: string,
    agentId: string,
  ): Promise<{ readonly wirePath: string; readonly lockPath: string } | undefined> {
    const homeDir = this.homeDir();
    if (homeDir === undefined) return undefined;
    let summary: Awaited<ReturnType<ISessionIndex['get']>>;
    try {
      summary = await this.core.accessor.get(ISessionIndex).get(sessionId);
    } catch (error) {
      this.logWarn('external session index lookup failed', { sessionId, error });
      return undefined;
    }
    if (summary === undefined) return undefined;
    return {
      wirePath: join(
        homeDir,
        'sessions',
        summary.workspaceId,
        sessionId,
        'agents',
        agentId,
        AGENT_WIRE_RECORD_KEY,
      ),
      lockPath: join(homeDir, 'locks', 'sessions', `${sessionId}.lock`),
    };
  }
}

export function isSessionOccupiedError2(error: unknown): boolean {
  return (
    error !== null &&
    typeof error === 'object' &&
    'code' in error &&
    (error as { code?: unknown }).code === ErrorCodes.SESSION_OCCUPIED
  );
}

function feedKey(sessionId: string, agentId: string): string {
  return `${sessionId}\0${agentId}`;
}

function toExternalLockFacts(holder: SessionLockHolder): ExternalLockFacts {
  return {
    clientIdentity: holder.clientIdentity,
    clientDisplayName: holder.clientDisplayName,
    pid: holder.pid,
  };
}

function foldConversationFromRecords(
  records: readonly { readonly type: string; readonly [key: string]: unknown }[],
  agentId: string,
  externalAlive: boolean,
): ConversationState {
  const active = flattenChain(records as WireRecord[]);
  const state = createConversationState(
    agentId,
    undefined,
    process.env['KIMI_CODE_DEBUG'] === '1',
  );
  for (const record of active) applyConversationRecord(state, record);
  if (!externalAlive) {
    return settleOrphanTurns(state, {});
  }
  const activeOpen = openTurn(state);
  if (activeOpen === undefined) {
    return settleOrphanTurns(state, {});
  }
  const earlierOrphans = state.turns.some(
    (turn) => turn.status === 'running' && turn.turn_id !== activeOpen.turn_id,
  );
  if (!earlierOrphans) return state;
  const nextState: ConversationState = {
    ...state,
    turns: [...state.turns],
    tools: { ...state.tools },
    provisionalEnds: { ...state.provisionalEnds },
  };
  nextState.turns.forEach((turn, index) => {
    if (turn.status !== 'running' || turn.turn_id === activeOpen.turn_id) return;
    const copy = structuredClone(turn);
    nextState.turns[index] = copy;
    endTurn(
      nextState,
      copy,
      state.recordsTurnEnds ? { outcome: 'interrupted', reason: 'aborted' } : COMPLETED,
      state.clock,
    );
  });
  return {
    ...nextState,
    openTurnId: activeOpen.turn_id,
  };
}

function deriveExternalFacts(
  state: ConversationState,
  holder: SessionLockHolder,
): ExternalSessionFacts {
  const open = openTurn(state);
  const busy =
    open !== undefined ||
    state.pendingPrompt !== undefined ||
    state.awaitingContinuationTurnNumber !== undefined;
  let pendingInteraction: SessionPendingInteraction = 'none';
  for (const toolCallId of Object.values(state.interactions)) {
    const interaction = state.tools[toolCallId]?.interaction;
    if (interaction?.pending !== true) continue;
    if (interaction.kind === 'approval') {
      pendingInteraction = 'approval';
      break;
    }
    if (interaction.kind === 'question') {
      pendingInteraction = 'question';
    }
  }
  const lastEnded = busy
    ? undefined
    : state.turns.findLast((turn) => turn.kind === 'agent' && turn.status === 'ended');
  const lastTurnReason =
    lastEnded === undefined
      ? undefined
      : lastEnded.outcome === 'completed'
        ? 'completed'
        : lastEnded.outcome === 'interrupted'
          ? 'cancelled'
          : lastEnded.outcome === 'failed'
            ? 'failed'
            : undefined;
  return {
    busy,
    mainTurnActive: busy,
    pendingInteraction,
    lastTurnReason,
    externalHolder: toExternalLockFacts(holder),
    activeWireTurnId: open?.turn_number,
  };
}

function factsKeyOf(facts: ExternalSessionFacts | undefined): string {
  if (facts === undefined) return 'none';
  return `${facts.busy}:${facts.pendingInteraction}:${facts.lastTurnReason ?? ''}:${facts.externalHolder.pid}`;
}
