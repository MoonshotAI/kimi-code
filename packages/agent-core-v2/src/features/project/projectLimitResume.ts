import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import { Disposable } from '#/_base/di/lifecycle';
import { ILogService } from '#/_base/log/log';
import { ISessionManager } from '#/app/sessionManager/sessionManager';

import { IProjectStoreService } from './projectStore';

/** Between two sessions that are opened because the limits of their threads have reset. */
const OPEN_GAP_MS = 1_000;
const MAX_TIMER_MS = 2 ** 31 - 1;

/**
 * Opens the chat of a project whose threads may go on after a usage limit, at the time they may.
 * An open chat needs no help: its threads have timers of their own.
 */
export interface IProjectLimitResumeService {
  readonly _serviceBrand: undefined;

  /** Called once by a server; a program that opens a single session does not call it. */
  start(): Promise<void>;
}

export const IProjectLimitResumeService: ServiceIdentifier<IProjectLimitResumeService> =
  createDecorator<IProjectLimitResumeService>('projectLimitResumeService');

export class ProjectLimitResumeService extends Disposable implements IProjectLimitResumeService {
  declare readonly _serviceBrand: undefined;

  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private opening: Promise<void> = Promise.resolve();
  private started = false;
  private disposed = false;

  constructor(
    @IProjectStoreService private readonly store: IProjectStoreService,
    @ISessionManager private readonly sessions: ISessionManager,
    @ILogService private readonly log: ILogService,
  ) {
    super();
    this._register({
      dispose: () => {
        this.disposed = true;
        for (const timer of this.timers.values()) clearTimeout(timer);
        this.timers.clear();
      },
    });
  }

  async start(): Promise<void> {
    if (this.started || this.disposed) return;
    this.started = true;
    this._register(
      this.store.onDidChangeProject(({ projectId, areas }) => {
        if (areas.includes('meta')) void this.schedule(projectId);
      }),
    );
    for (const { id } of await this.store.list()) await this.schedule(id);
  }

  private async schedule(projectId: string): Promise<void> {
    const resetsAt = await this.resetOfClosedChat(projectId);
    clearTimeout(this.timers.get(projectId));
    this.timers.delete(projectId);
    if (resetsAt === undefined || this.disposed) return;
    const timer = setTimeout(
      () => {
        this.timers.delete(projectId);
        this.opening = this.opening.then(() => this.open(projectId));
      },
      Math.min(Math.max(0, resetsAt - Date.now()), MAX_TIMER_MS),
    );
    timer.unref?.();
    this.timers.set(projectId, timer);
  }

  private async open(projectId: string): Promise<void> {
    const resetsAt = await this.resetOfClosedChat(projectId);
    if (resetsAt === undefined || this.disposed) return;
    if (resetsAt > Date.now()) {
      await this.schedule(projectId);
      return;
    }
    const sessionId = (await this.store.get(projectId).catch(() => undefined))?.coordinatorSessionId;
    if (sessionId === undefined || this.disposed) return;
    await this.sessions.resume(sessionId).catch((error: unknown) => {
      this.warn('could not open a project whose usage limit has reset', projectId, error);
    });
    await new Promise<void>((resolve) => {
      setTimeout(resolve, OPEN_GAP_MS).unref?.();
    });
  }

  private async resetOfClosedChat(projectId: string): Promise<number | undefined> {
    try {
      const project = await this.store.get(projectId);
      const sessionId = project?.coordinatorSessionId;
      if (project?.continueAfterLimitReset !== true || project.archivedAt !== undefined) return undefined;
      if (sessionId === undefined || this.sessions.get(sessionId) !== undefined) return undefined;
      return await this.store.usageLimitResetsAt(projectId);
    } catch (error) {
      this.warn('could not read when the usage limit of a project resets', projectId, error);
      return undefined;
    }
  }

  private warn(message: string, projectId: string, error: unknown): void {
    this.log.warn(message, { projectId, error: error instanceof Error ? error.message : String(error) });
  }
}
