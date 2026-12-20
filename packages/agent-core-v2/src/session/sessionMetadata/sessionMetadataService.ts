import { Service } from '#/_base/di/service';
import { Emitter, type Event } from '#/_base/event';
import { ILogService } from '#/_base/log/log';
import { Error2, ErrorCodes } from '#/errors';
import { defineState } from '#/state/state';
import { ISessionIndexMirror } from '#/app/sessionIndex/sessionIndex';
import { buildSessionSummary } from '#/app/sessionIndex/sessionIndexSource';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { initialVisibility, parseClientKind, parseVisibility, type VisibilityClientKind } from '#/app/clientKind/clientKind';
import { IProjectService } from '#/app/project/project';
import { sessionIndexLine } from '#/app/project/projectAlias';
import { IAppendLogStore } from '#/persistence/interface/appendLogStore';
import { IAtomicDocumentStore } from '#/persistence/interface/atomicDocumentStore';
import { ISessionLockService } from '#/persistence/interface/sessionLock';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { ISessionStateService } from '#/session/state/sessionState';
import { ISessionProjectInfo } from '#/session/projectInfo/projectInfo';
import { normalizeSessionDirs, resolveEffectiveWorkspaceRoots } from '#/session/workspaceContext/workspaceRoots';
import { LOCAL_ENVIRONMENT_ID, type EnvironmentBinding } from '#/environment/environment';

import {
  ISessionMetadata,
  SESSION_META_VERSION,
  type AgentMeta,
  type SessionMeta,
  type SessionMetadataChangedEvent,
  type SessionMetaPatch,
  type SessionTitleKind,
} from './sessionMetadata';
import type { SessionSnapshot } from '#/session/sessionSnapshot/sessionSnapshot';
import { titleFromPromptMetadataText } from '#/agent/prompt/promptMetadataText';
import { isUntitled } from './promptMetadata';

const META_KEY = 'state.json';

const pendingWrites = new Set<Promise<void>>();

export async function drainSessionMetadataWrites(): Promise<void> {
  await Promise.all(pendingWrites);
}

function trackPendingWrite(write: Promise<unknown>): Promise<void> {
  const tracked = write.then(
    () => undefined,
    () => undefined,
  );
  pendingWrites.add(tracked);
  void tracked.finally(() => pendingWrites.delete(tracked));
  return tracked;
}

export const sessionMetadataDataKey = defineState<SessionMeta | undefined>(
  'sessionMetadata.data',
  () => undefined,
);

export class SessionMetadata extends Service implements ISessionMetadata {
  declare readonly _serviceBrand: undefined;

  private disposed = false;
  readonly ready: Promise<void>;
  readonly onDidChangeMetadata: Event<SessionMetadataChangedEvent>;

  private readonly _onDidChangeMetadata = this._register(
    new Emitter<SessionMetadataChangedEvent>(),
  );
  private readonly scope: string;
  private updateQueue: Promise<void> = Promise.resolve();
  private refreshBeforeWrite = true;
  private pendingPromptMetadata: { readonly lastPrompt: string | undefined; readonly updatedAt: number } | undefined;

  constructor(
    @ISessionStateService private readonly states: ISessionStateService,
    @ISessionContext private readonly ctx: ISessionContext,
    @IAtomicDocumentStore private readonly store: IAtomicDocumentStore,
    @ILogService private readonly log: ILogService,
    @ISessionIndexMirror private readonly mirror: ISessionIndexMirror,
    @ISessionLockService private readonly sessionLocks: ISessionLockService,
    @ISessionProjectInfo private readonly projectInfo: ISessionProjectInfo,
    @IBootstrapService private readonly bootstrap: IBootstrapService,
    @ITelemetryService private readonly telemetry: ITelemetryService,
    @IProjectService private readonly projects: IProjectService,
    @IAppendLogStore private readonly appendLogStore: IAppendLogStore,
  ) {
    super();
    this._register({
      dispose: () => {
        this.disposed = true;
      },
    });
    this._register(
      this.sessionLocks.onDidHold((event) => {
        if (event.sessionId === this.ctx.sessionId) this.refreshBeforeWrite = true;
      }),
    );
    this.states.contributeState(sessionMetadataDataKey);
    this._register(
      this.projectInfo.onDidChange(() => {
        if (this.states.get(sessionMetadataDataKey) !== undefined) this.mirrorToReadModel();
      }),
    );
    this.scope = ctx.metaScope;
    this.onDidChangeMetadata = this._onDidChangeMetadata.event;
    this.ready = this.load();
    void trackPendingWrite(this.ready);
  }

  private get data(): SessionMeta {
    return this.states.get(sessionMetadataDataKey) as SessionMeta;
  }

  private set data(value: SessionMeta) {
    this.states.set(sessionMetadataDataKey, value);
  }

  async read(): Promise<SessionMeta> {
    await this.ready;
    return this.data;
  }

  async update(
    patch: SessionMetaPatch,
    opts?: { readonly touchUpdatedAt?: boolean },
  ): Promise<void> {
    return this.enqueueUpdate(async () => {
      if (!(await this.prepareWrite())) return;
      const { snapshot: _ignored, ...safePatch } = patch as SessionMetaPatch & {
        readonly snapshot?: unknown;
      };
      await this.applyUpdate(safePatch, opts);
    });
  }

  private async prepareWrite(): Promise<boolean> {
    await this.ready;
    if (this.disposed) return false;
    this.sessionLocks.hold(this.ctx.sessionId);
    if (this.refreshBeforeWrite) {
      this.refreshBeforeWrite = false;
      const existing = await this.store.get<SessionMeta>(this.scope, META_KEY);
      if (existing !== undefined) {
        this.data = normalizeSessionMeta(existing, this.ctx.sessionId);
      }
    }
    return !this.disposed;
  }

  async updateSnapshot(snapshot: SessionSnapshot): Promise<void> {
    return this.enqueueUpdate(async () => {
      if (!(await this.prepareWrite())) return;
      await this.applyUpdate({ snapshot }, { touchUpdatedAt: false });
    });
  }

  private async applyUpdate(
    patch: SessionMetaPatch & { readonly snapshot?: SessionSnapshot },
    opts?: { readonly touchUpdatedAt?: boolean },
  ): Promise<boolean> {
    const lease = this.sessionLocks.lease(this.ctx.sessionId);
    try {
      const updatedAt =
        patch.updatedAt ?? (opts?.touchUpdatedAt === false ? this.data.updatedAt : Date.now());
      this.data = normalizeSessionDirs({ ...this.data, ...patch, updatedAt });
      await this.store.set(this.scope, META_KEY, encodeSessionMeta(this.data));
      if (this.disposed) return false;
      this.mirrorToReadModel();
      this._onDidChangeMetadata.fire({
        changed: Object.keys(patch) as (keyof SessionMeta)[],
      });
      return true;
    } finally {
      lease.release();
    }
  }

  async setTitle(title: string): Promise<void> {
    await this.enqueueUpdate(async () => {
      if (!(await this.prepareWrite())) return;
      const renamed = title.trim().length > 0 && title !== this.data.title;
      const applied = await this.applyUpdate(
        { title, titleKind: 'custom' },
        { touchUpdatedAt: false },
      );
      if (applied && renamed) this.telemetry.track2('session_renamed');
    });
  }

  async setGeneratedTitleIfUncustomized(
    title: string,
    opts?: { force?: boolean },
  ): Promise<boolean> {
    return this.enqueueUpdate(async () => {
      if (!(await this.prepareWrite())) return false;
      if (opts?.force !== true && this.data.titleKind === 'custom') return false;
      return this.applyUpdate({ title, titleKind: 'generated' }, { touchUpdatedAt: false });
    });
  }

  applyPromptMetadata(lastPrompt: string | undefined): SessionMetaPatch | undefined {
    if (this.disposed || this.states.get(sessionMetadataDataKey) === undefined) return undefined;
    const updatedAt = Date.now();
    const patch = promptMetadataPatch(this.data, lastPrompt);
    this.data = normalizeSessionDirs({ ...this.data, ...patch, updatedAt });
    this.pendingPromptMetadata = { lastPrompt, updatedAt };
    this.mirrorToReadModel();
    this._onDidChangeMetadata.fire({ changed: Object.keys(patch) as (keyof SessionMeta)[] });
    void this.persistPromptMetadata().catch((error: unknown) => {
      this.log.warn('session prompt metadata persistence failed', {
        sessionId: this.ctx.sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    });
    return patch;
  }

  private persistPromptMetadata(): Promise<void> {
    return this.enqueueUpdate(async () => {
      if (!(await this.prepareWrite())) return;
      const lease = this.sessionLocks.lease(this.ctx.sessionId);
      try {
        const pending = this.pendingPromptMetadata;
        if (pending !== undefined) {
          this.data = normalizeSessionDirs({
            ...this.data,
            ...promptMetadataPatch(this.data, pending.lastPrompt),
            updatedAt: Math.max(this.data.updatedAt, pending.updatedAt),
          });
          this.mirrorToReadModel();
        }
        await this.store.set(this.scope, META_KEY, encodeSessionMeta(this.data));
      } finally {
        lease.release();
      }
    });
  }

  async addVisibleClients(clientKinds: readonly VisibilityClientKind[]): Promise<readonly VisibilityClientKind[] | undefined> {
    return this.enqueueUpdate(async () => {
      if (clientKinds.length === 0) return undefined;
      if (!(await this.prepareWrite())) return undefined;
      await this.projects.addVisibleClients(this.ctx.workspaceId, clientKinds);
      const current = this.data.visibility;
      if (current === undefined) return undefined;
      const merged = [...new Set([...current, ...clientKinds])];
      if (merged.length === current.length) return undefined;
      const lease = this.sessionLocks.lease(this.ctx.sessionId);
      try {
        this.data = { ...this.data, visibility: merged };
        await this.store.set(this.scope, META_KEY, encodeSessionMeta(this.data));
        if (this.disposed) return undefined;
        this.mirrorToReadModel();
        const workDir = this.data.cwd ?? this.ctx.cwd;
        const projectRoot = (await this.projects.get(this.ctx.workspaceId))?.root ?? workDir;
        this.appendLogStore.append(
          '',
          'session_index.jsonl',
          sessionIndexLine(
            {
              sessionId: this.ctx.sessionId,
              sessionDir: this.ctx.sessionDir,
              workDir,
              clientKind: this.data.clientKind,
              visibility: merged,
            },
            projectRoot,
          ),
        );
        await this.appendLogStore.flush();
        this._onDidChangeMetadata.fire({ changed: ['visibility'] });
        return merged;
      } finally {
        lease.release();
      }
    });
  }

  async setArchived(archived: boolean): Promise<void> {
    await this.update(
      archived ? { archived: true, archivedAt: Date.now() } : { archived: false, archivedAt: undefined },
      { touchUpdatedAt: false },
    );
  }

  async registerAgent(agentId: string, meta: AgentMeta): Promise<void> {
    return this.enqueueUpdate(async () => {
      await this.ready;
      const existing = this.data.agents?.[agentId];
      if (existing !== undefined && agentMetaEquals(existing, meta)) return;
      if (!this.sessionLocks.tryHold(this.ctx.sessionId)) {
        this.log.warn(
          'session metadata agent registration skipped; session is in use by another client',
          { sessionId: this.ctx.sessionId, agentId },
        );
        return;
      }
      if (!(await this.prepareWrite())) return;
      await this.applyUpdate(
        { agents: { ...this.data.agents, [agentId]: meta } },
        { touchUpdatedAt: false },
      );
    });
  }

  async unregisterAgent(agentId: string): Promise<void> {
    return this.enqueueUpdate(async () => {
      await this.ready;
      if (this.disposed) {
        throw new Error2(ErrorCodes.SESSION_STALE, `session ${this.ctx.sessionId} metadata is disposed`);
      }
      if (this.data.agents?.[agentId] === undefined) return;
      if (!(await this.prepareWrite())) {
        throw new Error2(ErrorCodes.SESSION_STALE, `session ${this.ctx.sessionId} metadata is disposed`);
      }
      if (this.data.agents?.[agentId] === undefined) return;
      const { [agentId]: _removed, ...rest } = this.data.agents;
      await this.applyUpdate(
        { agents: Object.keys(rest).length === 0 ? undefined : rest },
        { touchUpdatedAt: false },
      );
    });
  }

  private enqueueUpdate<T>(work: () => Promise<T>): Promise<T> {
    const run = this.updateQueue.then(work, work);
    this.updateQueue = trackPendingWrite(run);
    return run;
  }

  get effectiveCwd(): string {
    if (this.data.environmentId !== undefined && this.data.environmentId !== LOCAL_ENVIRONMENT_ID) {
      return this.ctx.cwd;
    }
    const binding: EnvironmentBinding = {
      environmentId: this.data.environmentId ?? LOCAL_ENVIRONMENT_ID,
      cwd: this.data.environmentCwd,
    };
    return resolveEffectiveWorkspaceRoots(this.ctx, binding, this.projectInfo).workDir;
  }

  private mirrorToReadModel(): void {
    try {
      this.mirror.record(
        buildSessionSummary({
          id: this.data.id,
          projectId: this.ctx.workspaceId,
          cwd: this.effectiveCwd,
          environmentId: this.data.environmentId,
          environmentCwd: this.data.environmentCwd,
          title: this.data.title,
          lastPrompt: this.data.lastPrompt,
          createdAt: this.data.createdAt,
          updatedAt: this.data.updatedAt,
          archived: this.data.archived === true,
          archivedAt: this.data.archivedAt,
          custom: this.data.custom,
          lastTurnReason: this.data.lastTurnReason,
          clientKind: this.data.clientKind,
          visibility: this.data.visibility,
          kimiProjectId: this.data.kimiProjectId,
        }),
      );
    } catch (error) {
      this.log.warn('session index mirror record failed; the read model heals by reconciliation', {
        sessionId: this.ctx.sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async load(): Promise<void> {
    const existing = await this.store.get<SessionMeta>(this.scope, META_KEY);
    if (existing !== undefined) {
      this.data = normalizeSessionMeta(existing, this.ctx.sessionId);
      if (
        this.data.agents === undefined ||
        this.data.custom === undefined ||
        sessionMetaTitleNeedsMigration(existing, this.data)
      ) {
        this.data = {
          ...this.data,
          agents: this.data.agents ?? {},
          custom: this.data.custom ?? {},
        };
        if (this.sessionLocks.tryHold(this.ctx.sessionId)) {
          await this.store.set(this.scope, META_KEY, encodeSessionMeta(this.data));
        }
      }
      return;
    }
    const now = Date.now();
    const clientKind = this.ctx.clientKind ?? this.bootstrap.clientKind;
    const visibility = initialVisibility(clientKind);
    this.data = {
      id: this.ctx.sessionId,
      version: SESSION_META_VERSION,
      cwd: this.ctx.cwd,
      createdAt: now,
      updatedAt: now,
      archived: false,
      agents: {},
      custom: {},
      clientKind,
      visibility,
    };
    if (this.sessionLocks.tryHold(this.ctx.sessionId)) {
      await this.store.set(this.scope, META_KEY, encodeSessionMeta(this.data));
    }
    this.mirrorToReadModel();
    this.log.debug('session metadata created', { sessionId: this.ctx.sessionId });
  }
}

function agentMetaEquals(a: AgentMeta, b: AgentMeta): boolean {
  return (
    a.homedir === b.homedir &&
    a.type === b.type &&
    (a.parentAgentId ?? null) === (b.parentAgentId ?? null) &&
    a.forkedFrom === b.forkedFrom &&
    a.swarmItem === b.swarmItem &&
    recordEquals(a.labels, b.labels)
  );
}

function recordEquals(a: AgentMeta['labels'], b: AgentMeta['labels']): boolean {
  const entriesA = Object.entries(a ?? {});
  const entriesB = Object.entries(b ?? {});
  return (
    entriesA.length === entriesB.length && entriesA.every(([key, value]) => b?.[key] === value)
  );
}

function promptMetadataPatch(meta: SessionMeta, lastPrompt: string | undefined): SessionMetaPatch {
  if (lastPrompt === undefined || meta.titleKind === 'custom' || !isUntitled(meta.title)) {
    return { lastPrompt };
  }
  return { lastPrompt, title: titleFromPromptMetadataText(lastPrompt), titleKind: 'replaceable' };
}

export function normalizeSessionMeta(raw: SessionMeta, sessionId: string): SessionMeta {
  const legacy = raw as unknown as LegacySessionMeta;
  const normalizedTitle = normalizeSessionTitle(legacy);
  const {
    createdAt: legacyCreatedAt,
    updatedAt: legacyUpdatedAt,
    workDir: legacyWorkDir,
    titleSource: _legacyTitleSource,
    isCustomTitle: _legacyIsCustomTitle,
    customTitle: _legacyCustomTitle,
    ...clean
  } = legacy;
  const cwd =
    clean.cwd ?? (typeof legacyWorkDir === 'string' && legacyWorkDir.length > 0
      ? legacyWorkDir
      : undefined);
  const { title, titleKind } = normalizedTitle;
  return normalizeSessionDirs({
    ...clean,
    id: clean.version === SESSION_META_VERSION ? clean.id : sessionId,
    version: SESSION_META_VERSION,
    cwd,
    title,
    titleKind,
    createdAt: toEpochMs(legacyCreatedAt),
    updatedAt: toEpochMs(legacyUpdatedAt),
    archived: clean.archived === true,
    clientKind: parseClientKind(clean.clientKind),
    visibility: parseVisibility(clean.visibility),
    kimiProjectId: typeof clean.kimiProjectId === 'string' && clean.kimiProjectId.length > 0 ? clean.kimiProjectId : undefined,
  });
}

type LegacySessionMeta = Omit<SessionMeta, 'createdAt' | 'updatedAt'> & {
  readonly createdAt?: unknown;
  readonly updatedAt?: unknown;
  readonly workDir?: unknown;
  readonly titleSource?: unknown;
  readonly isCustomTitle?: unknown;
  readonly customTitle?: unknown;
};

function normalizeSessionTitle(
  raw: LegacySessionMeta,
): Pick<SessionMeta, 'title' | 'titleKind'> {
  const title = typeof raw.title === 'string' ? raw.title : undefined;
  if (title !== undefined && raw.isCustomTitle === true) {
    return { title, titleKind: 'custom' };
  }
  if (title !== undefined && isSessionTitleKind(raw.titleKind)) {
    return { title, titleKind: raw.titleKind };
  }
  if (title !== undefined && raw.isCustomTitle === false) {
    return { title, titleKind: 'replaceable' };
  }
  if (typeof raw.customTitle === 'string') {
    return { title: raw.customTitle, titleKind: 'custom' };
  }
  return title === undefined ? {} : { title, titleKind: 'replaceable' };
}

function isSessionTitleKind(value: unknown): value is SessionTitleKind {
  return value === 'replaceable' || value === 'generated' || value === 'custom';
}

type PersistedSessionMeta = SessionMeta & { readonly isCustomTitle: boolean };

export function encodeSessionMeta(meta: SessionMeta): PersistedSessionMeta {
  return { ...meta, isCustomTitle: meta.titleKind === 'custom' };
}

function sessionMetaTitleNeedsMigration(raw: SessionMeta, normalized: SessionMeta): boolean {
  const record = raw as unknown as Record<string, unknown>;
  return (
    raw.title !== normalized.title ||
    raw.titleKind !== normalized.titleKind ||
    record['isCustomTitle'] !== (normalized.titleKind === 'custom') ||
    Object.hasOwn(record, 'titleSource') ||
    Object.hasOwn(record, 'customTitle')
  );
}

export function toEpochMs(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return 0;
}
