import { stat } from 'node:fs/promises';
import { join } from 'pathe';

import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import { Disposable } from '#/_base/di/lifecycle';
import { ILogService } from '#/_base/log/log';
import { IGitService } from '#/app/git/git';
import { ISessionWorkspaceContext } from '#/session/workspaceContext/workspaceContext';

import { ISessionProjectService } from './projectSession';
import { IProjectStoreService } from './projectStore';
import type { ProjectThreadRecord, ThreadMainFolderChanges } from './projectTypes';
import { changesNothing } from './threadOverview';

const MAX_REPORTED_FILES = 50;
const STAT_BATCH = 32;

export interface ISessionMainFolderWatch {
  readonly _serviceBrand: undefined;

  turnStarted(thread: ProjectThreadRecord): Promise<void>;
  turnEnded(thread: ProjectThreadRecord): Promise<ThreadMainFolderChanges | undefined>;
}

export const ISessionMainFolderWatch: ServiceIdentifier<ISessionMainFolderWatch> =
  createDecorator<ISessionMainFolderWatch>('sessionMainFolderWatch');

interface WatchedTurn {
  readonly before: Promise<Snapshot | undefined>;
  attributable: boolean;
}

interface Snapshot {
  readonly folder: string;
  readonly files: ReadonlyMap<string, string>;
}

export class SessionMainFolderWatch extends Disposable implements ISessionMainFolderWatch {
  declare readonly _serviceBrand: undefined;

  private readonly watched = new Map<string, WatchedTurn>();
  private readonly mainFolderWriters = new Set<string>();

  constructor(
    @ISessionProjectService private readonly sessionProject: ISessionProjectService,
    @IProjectStoreService private readonly store: IProjectStoreService,
    @ISessionWorkspaceContext private readonly workspaceCtx: ISessionWorkspaceContext,
    @IGitService private readonly git: IGitService,
    @ILogService private readonly log: ILogService,
  ) {
    super();
  }

  async turnStarted(thread: ProjectThreadRecord): Promise<void> {
    this.watched.delete(thread.id);
    this.mainFolderWriters.delete(thread.id);
    if (!mustLeaveMainFolderAlone(thread)) {
      this.mainFolderWriters.add(thread.id);
      for (const turn of this.watched.values()) turn.attributable = false;
      return;
    }
    const turn: WatchedTurn = {
      before: this.snapshot(),
      attributable: this.mainFolderWriters.size === 0,
    };
    this.watched.set(thread.id, turn);
    await turn.before;
  }

  async turnEnded(thread: ProjectThreadRecord): Promise<ThreadMainFolderChanges | undefined> {
    this.mainFolderWriters.delete(thread.id);
    const turn = this.watched.get(thread.id);
    this.watched.delete(thread.id);
    if (turn === undefined || !turn.attributable) return undefined;
    const before = await turn.before;
    if (before === undefined) return undefined;
    const after = await this.snapshot();
    if (after === undefined || after.folder !== before.folder) return undefined;
    const changed = [...new Set([...before.files.keys(), ...after.files.keys()])]
      .filter((file) => before.files.get(file) !== after.files.get(file))
      .toSorted();
    if (changed.length === 0) return undefined;
    return { files: changed.slice(0, MAX_REPORTED_FILES), at: Date.now() };
  }

  private async snapshot(): Promise<Snapshot | undefined> {
    const projectId = this.sessionProject.projectId;
    if (projectId === undefined) return undefined;
    try {
      const folder = (await this.store.get(projectId))?.workspacePath ?? this.workspaceCtx.workDir;
      if ((await this.git.findWorkTree(folder)) === null) return undefined;
      const status = await this.git.status(folder, { includeStats: false, scopeToCwd: true });
      const entries = Object.entries(status.entries);
      const files = new Map<string, string>();
      for (let index = 0; index < entries.length; index += STAT_BATCH) {
        await Promise.all(
          entries.slice(index, index + STAT_BATCH).map(async ([file, state]) => {
            const info = await stat(join(folder, file)).catch(() => undefined);
            const size = info === undefined || info.isDirectory() ? 0 : info.size;
            files.set(file, `${state}:${String(info?.mtimeMs ?? 0)}:${String(size)}`);
          }),
        );
      }
      return { folder, files };
    } catch (error) {
      this.log.debug('main folder status is unavailable', {
        projectId,
        error: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    }
  }
}

/** A thread in a worktree, and one whose role may change nothing, should not change the main folder. */
function mustLeaveMainFolderAlone(thread: ProjectThreadRecord): boolean {
  return thread.workspace?.kind === 'worktree' || changesNothing(thread);
}
