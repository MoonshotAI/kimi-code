import { createDecorator, IInstantiationService, type ServiceIdentifier } from '#/_base/di/instantiation';
import { Disposable } from '#/_base/di/lifecycle';
import { ILogService } from '#/_base/log/log';
import { ISessionIndex } from '#/app/sessionIndex/sessionIndex';
import { ISessionManager } from '#/app/sessionManager/sessionManager';
import { patchSessionMetadata } from '#/project/sessionLifecycle/sessionMetadataPatch';

import { ISessionProjectService } from './projectSession';
import { IProjectStoreService } from './projectStore';
import { FORMER_PROJECT_SESSION_KEY } from './projectTypes';
import { ISessionThreadsService } from './sessionThreads';

const SESSION_PAGE = 200;

export interface IProjectDeletionService {
  readonly _serviceBrand: undefined;
}

export const IProjectDeletionService: ServiceIdentifier<IProjectDeletionService> =
  createDecorator<IProjectDeletionService>('projectDeletionService');

export class ProjectDeletionService extends Disposable implements IProjectDeletionService {
  declare readonly _serviceBrand: undefined;

  constructor(
    @IProjectStoreService store: IProjectStoreService,
    @IInstantiationService private readonly instantiation: IInstantiationService,
    @ILogService private readonly log: ILogService,
  ) {
    super();
    this._register(
      store.registerDeleteParticipant({
        prepare: (projectId) => this.stopAgents(projectId),
        finish: (projectId) => this.releaseSessions(projectId),
      }),
    );
  }

  private async stopAgents(projectId: string): Promise<void> {
    const sessions = this.instantiation.invokeFunction((accessor) => accessor.get(ISessionManager).list());
    await Promise.all(
      sessions
        .filter((session) => session.accessor.get(ISessionProjectService).projectId === projectId)
        .map((session) => session.accessor.get(ISessionThreadsService).stopAll()),
    );
  }

  private async releaseSessions(projectId: string): Promise<void> {
    for (const sessionId of await this.sessionsOf(projectId)) {
      await this.instantiation
        .invokeFunction((accessor) =>
          patchSessionMetadata(accessor, sessionId, (meta) =>
            meta.kimiProjectId === projectId
              ? {
                  kimiProjectId: undefined,
                  custom: { ...meta.custom, [FORMER_PROJECT_SESSION_KEY]: projectId },
                }
              : undefined,
          ),
        )
        .catch((error: unknown) => {
          this.log.warn('could not release a session of a deleted project', {
            projectId,
            sessionId,
            error: error instanceof Error ? error.message : String(error),
          });
        });
    }
  }

  private async sessionsOf(projectId: string): Promise<ReadonlySet<string>> {
    const [live, index] = this.instantiation.invokeFunction(
      (accessor) => [accessor.get(ISessionManager).list(), accessor.get(ISessionIndex)] as const,
    );
    const found = new Set(
      live
        .filter((session) => session.accessor.get(ISessionProjectService).projectId === projectId)
        .map((session) => session.id),
    );
    let before: string | undefined;
    do {
      const page = await index.listRecent({ includeArchived: true, limit: SESSION_PAGE, before });
      for (const item of page.items) if (item.kimiProjectId === projectId) found.add(item.id);
      before = page.nextCursor;
    } while (before !== undefined);
    return found;
  }
}
