import { isAbsolute } from 'node:path';

import { Event } from '#/_base/event';
import type { Scope } from '#/_base/di/scope';
import { encodeWorkDirKey, sameDir } from '#/_base/utils/workdir-slug';
import { IEnvironmentService } from '#/app/environment/environment';
import { IGitService } from '#/app/git/git';
import { isNonDirectory } from '#/app/project/implicitProject';
import { IProjectService, type Project } from '#/app/project/project';
import { getLiveSessionById } from '#/app/sessionManager/sessionLookup';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import {
  LOCAL_ENVIRONMENT_ID,
  type EnvironmentCapability,
  type EnvironmentLease,
} from '#/environment/environment';
import { Error2, ErrorCodes } from '#/errors';
import { IHostFileSystem } from '#/os/interface/hostFileSystem';
import type { IProjectFsService } from '#/project/projectFs/fs';
import { ProjectFsService } from '#/project/projectFs/fsService';
import { ProjectGitService } from '#/project/projectGit/projectGitService';
import { ISessionWorkdir } from '#/session/workdir/workdir';

/**
 * A file service together with the environment lease that keeps it usable.
 * Whoever acquires one disposes `lease` when done.
 */
export interface FsScope {
  readonly fs: IProjectFsService;
  readonly hostFs: IHostFileSystem;
  readonly environmentId: string;
  readonly lease: EnvironmentLease;
}

export interface FsRoots {
  readonly workDir: string;
  readonly additionalDirs: readonly string[];
}

/** The files of a live session, in the environment the session runs in. */
export function acquireSessionFs(
  core: Scope,
  sessionId: string,
  required: readonly EnvironmentCapability[],
): FsScope {
  const session = getLiveSessionById(core.accessor, sessionId);
  if (session === undefined) throw new Error2(ErrorCodes.SESSION_NOT_FOUND, `session ${sessionId} does not exist`);
  const workdir = session.accessor.get(ISessionWorkdir);
  const lease = core.accessor.get(IEnvironmentService).acquire({ environmentId: workdir.environmentId }, required);
  return { fs: workdir.fs, hostFs: lease.environment.fs!, lease, environmentId: workdir.environmentId };
}

/** The files under a set of local directories, with no session or workspace behind them. */
export function acquireLocalRootedFs(
  core: Scope,
  workspaceId: string,
  roots: FsRoots,
  required: readonly EnvironmentCapability[],
): FsScope {
  const environments = core.accessor.get(IEnvironmentService);
  const lease = environments.acquire({ environmentId: LOCAL_ENVIRONMENT_ID }, required);
  try {
    const hostFs = lease.environment.fs!;
    const context = { workspaceId, cwd: roots.workDir };
    const git = new ProjectGitService(
      { primary: roots.workDir },
      { current: core.accessor.get(IGitService), onDidChange: Event.None as Event<void> },
    );
    const fs = new ProjectFsService(
      context,
      { primary: roots.workDir, additionalDirs: roots.additionalDirs },
      hostFs,
      environments,
      core.accessor.get(ITelemetryService),
      git,
    );
    return { fs, hostFs, lease, environmentId: LOCAL_ENVIRONMENT_ID };
  } catch (error) {
    lease.dispose();
    throw error;
  }
}

/**
 * The files of a workspace named by id, or of an absolute directory served in
 * place without registering a workspace. `undefined` when `ref` is neither.
 */
export async function resolveWorkspaceFs(
  core: Scope,
  ref: string,
  required: readonly EnvironmentCapability[],
): Promise<FsScope | undefined> {
  const workspaces = core.accessor.get(IProjectService);
  let ws: Pick<Project, 'id' | 'root' | 'additionalDirs'> | undefined = await workspaces.get(ref);
  if (ws === undefined) {
    if (!isAbsolute(ref) || (await isNonDirectory(core.accessor.get(IHostFileSystem), ref))) return undefined;
    ws = (await workspaces.list()).find((entry) => entry.kind === 'implicit' && sameDir(entry.root, ref)) ??
      { id: encodeWorkDirKey(ref), root: ref, additionalDirs: [] };
  }
  return acquireLocalRootedFs(core, ws.id, { workDir: ws.root, additionalDirs: ws.additionalDirs }, required);
}
