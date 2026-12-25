import { setImmediate as yieldToEventLoop } from 'node:timers/promises';

import {
  createDecorator,
  IInstantiationService,
  type ServiceIdentifier,
  type ServicesAccessor,
} from '#/_base/di/instantiation';
import { Disposable } from '#/_base/di/lifecycle';
import { ILogService } from '#/_base/log/log';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { PROJECT_CHAT_VISIBILITY, visibilityMask, type VisibilityFields } from '#/app/clientKind/clientKind';
import { IEventService } from '#/app/event/event';
import { IProjectService } from '#/app/project/project';
import { markProjectChatLines } from '#/app/project/projectAlias';
import { IProjectAliases } from '#/app/projectAliases/projectAliases';
import { ISessionIndex, ISessionIndexMirror, type SessionSummary } from '#/app/sessionIndex/sessionIndex';
import {
  listProjectIds,
  listSessionIds,
  mapBounded,
  readSessionSummary,
  statSessionStateFile,
} from '#/app/sessionIndex/sessionIndexSource';
import { getLiveSessionById } from '#/app/sessionManager/sessionLookup';
import { isError2, SessionErrors } from '#/errors';
import { IAppendLogStore } from '#/persistence/interface/appendLogStore';
import { IAtomicDocumentStore } from '#/persistence/interface/atomicDocumentStore';
import { IFileSystemStorageService } from '#/persistence/interface/storage';
import { patchSessionMetadata } from '#/project/sessionLifecycle/sessionMetadataPatch';
import { SessionMetaUpdated } from '#/session/sessionMetadata/sessionMetaEvents';
import { trackPendingWrite } from '#/session/sessionMetadata/sessionMetadataService';

import { IProjectStoreService } from './projectStore';

const START_DELAY_MS = 2_000;
const RETRY_DELAY_MS = 10 * 60_000;
const READ_CONCURRENCY = 8;
const READ_BATCH = 100;
/** A session file older than the first project cannot name one; the margin is for clocks that disagree. */
const AGE_MARGIN_MS = 24 * 60 * 60_000;

/**
 * Gives the chats that an earlier version stored without the project chat mark that mark, and also their
 * folders when these hold nothing else, so that releases without Tower Projects stop listing them.
 */
export interface IProjectChatMarksService {
  readonly _serviceBrand: undefined;

  /** Called once by a server: marks in the background, and again later when a chat was in use elsewhere. */
  start(): void;
  /** Resolves to the number of chats left out because another process has them open. */
  markAll(): Promise<number>;
}

export const IProjectChatMarksService: ServiceIdentifier<IProjectChatMarksService> =
  createDecorator<IProjectChatMarksService>('projectChatMarksService');

type SessionState = 'chat' | 'inUse' | 'other';

function isMarked(fields: VisibilityFields): boolean {
  return visibilityMask(fields.visibility) === visibilityMask(PROJECT_CHAT_VISIBILITY);
}

export class ProjectChatMarksService extends Disposable implements IProjectChatMarksService {
  declare readonly _serviceBrand: undefined;

  private readonly services: ServicesAccessor;
  private readonly sessionsScope: string;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;

  constructor(
    @IProjectStoreService private readonly store: IProjectStoreService,
    @IProjectService private readonly folders: IProjectService,
    @IProjectAliases private readonly aliases: IProjectAliases,
    @ISessionIndex private readonly index: ISessionIndex,
    @ISessionIndexMirror private readonly mirror: ISessionIndexMirror,
    @IFileSystemStorageService private readonly storage: IFileSystemStorageService,
    @IAtomicDocumentStore private readonly docs: IAtomicDocumentStore,
    @IAppendLogStore private readonly appendLogs: IAppendLogStore,
    @IEventService private readonly events: IEventService,
    @ILogService private readonly log: ILogService,
    @IBootstrapService bootstrap: IBootstrapService,
    @IInstantiationService instantiation: IInstantiationService,
  ) {
    super();
    this.sessionsScope = bootstrap.scope('sessions');
    this.services = {
      get: (id) => instantiation.invokeFunction((accessor) => accessor.get(id)),
    } as ServicesAccessor;
    this._register({
      dispose: () => {
        this.disposed = true;
        clearTimeout(this.timer);
      },
    });
  }

  start(): void {
    if (this.timer === undefined) this.schedule(START_DELAY_MS);
  }

  private schedule(delayMs: number): void {
    if (this.disposed) return;
    this.timer = setTimeout(() => {
      const run = this.markAll().then(
        (inUse) => {
          if (inUse > 0) this.schedule(RETRY_DELAY_MS);
        },
        (error: unknown) => this.log.warn('could not mark the chats of projects', { error: String(error) }),
      );
      void trackPendingWrite(run);
    }, delayMs);
    this.timer.unref?.();
  }

  async markAll(): Promise<number> {
    const projects = await this.store.list();
    if (projects.length === 0) return 0;
    const since = Math.min(...projects.map((project) => project.createdAt)) - AGE_MARGIN_MS;
    const deleted = new Map<string, Promise<boolean>>();
    const wasDeleted = (projectId: string): Promise<boolean> => {
      const known = deleted.get(projectId) ?? this.store.wasDeleted(projectId);
      deleted.set(projectId, known);
      return known;
    };
    const roots = new Map((await this.folders.list()).map((folder) => [folder.id, folder.root]));
    const chats = new Set<string>();
    const chatFolders = new Map<string, number>();
    const mixedFolders = new Set<string>();
    let inUse = 0;
    for (const folderId of await listProjectIds(this.storage, this.sessionsScope)) {
      const sessionIds = await listSessionIds(this.storage, this.sessionsScope, folderId);
      for (let start = 0; start < sessionIds.length; start += READ_BATCH) {
        if (this.disposed) return 0;
        await mapBounded(sessionIds.slice(start, start + READ_BATCH), READ_CONCURRENCY, async (sessionId) => {
          const summary = await this.readSince(folderId, sessionId, roots.get(folderId), since);
          if (summary === undefined) return;
          const state =
            summary === 'older' || summary.kimiProjectId === undefined || (await wasDeleted(summary.kimiProjectId))
              ? 'other'
              : await this.mark(summary);
          if (state === 'chat') chats.add(sessionId);
          else mixedFolders.add(folderId);
          if (state === 'inUse') inUse += 1;
        });
        await yieldToEventLoop();
      }
      if (!mixedFolders.has(folderId)) chatFolders.set(folderId, sessionIds.length);
    }
    if (this.disposed || chats.size === 0) return inUse;
    await markProjectChatLines({ storage: this.storage, appendLogs: this.appendLogs }, chats);
    await this.markFolders(chatFolders, mixedFolders, chats);
    return inUse;
  }

  private async readSince(
    folderId: string,
    sessionId: string,
    root: string | undefined,
    since: number,
  ): Promise<SessionSummary | 'older' | undefined> {
    const stat = await statSessionStateFile(this.storage, this.sessionsScope, folderId, sessionId);
    if (stat === undefined) return undefined;
    if (stat.mtimeMs < since) return 'older';
    return readSessionSummary(this.docs, this.sessionsScope, folderId, sessionId, root);
  }

  private async mark(summary: SessionSummary): Promise<SessionState> {
    try {
      const row = await this.index.get(summary.id);
      if (!isMarked(summary)) {
        const marked = await patchSessionMetadata(this.services, summary.id, (meta) =>
          meta.kimiProjectId === undefined ? undefined : {},
        );
        if (marked === undefined) return 'other';
        if (!isMarked(marked)) return 'inUse';
      } else if (
        (row === undefined || !isMarked(row) || row.kimiProjectId === undefined) &&
        getLiveSessionById(this.services, summary.id) === undefined
      ) {
        this.mirror.record(summary);
      }
      if (row !== undefined && row.kimiProjectId === undefined) this.announce(summary.id);
      return 'chat';
    } catch (error) {
      if (isError2(error) && error.code === SessionErrors.codes.SESSION_OCCUPIED) return 'inUse';
      this.log.warn('could not mark a chat of a project', { sessionId: summary.id, error: String(error) });
      return 'other';
    }
  }

  /** Clients that were shown the chat as an ordinary session learn its project. */
  private announce(sessionId: string): void {
    this.events.publish(new SessionMetaUpdated({ payload: { agentId: 'main', sessionId, patch: {} } }));
  }

  private async markFolders(
    chatFolders: ReadonlyMap<string, number>,
    mixedFolders: ReadonlySet<string>,
    chats: ReadonlySet<string>,
  ): Promise<void> {
    const marked: string[] = [];
    for (const folder of await this.folders.list()) {
      const ids = await this.aliases.resolveAliasIds(folder.id);
      if (ids.some((id) => mixedFolders.has(id))) continue;
      const sessions = await Promise.all(ids.map((id) => listSessionIds(this.storage, this.sessionsScope, id)));
      // Sessions may have been created or deleted since the folder was read; the next start looks again.
      const unchanged = ids.every((id, index) => sessions[index]!.length === (chatFolders.get(id) ?? 0));
      if (unchanged && sessions.flat().some((id) => chats.has(id))) marked.push(...ids);
    }
    if (marked.length > 0) await this.folders.markProjectChatFolders(marked);
  }
}
