import { ref, type LiveRef } from '#/_base/di/instantiation';
import {
  type FsDiffResponse,
  type FsGitStatusResponse,
  type FsPullRequest,
  type FsPullRequestLookup,
  type FsScopedDiffResponse,
  type GitRevisionChangesRequest,
  type GitRevisionChangesResponse,
  type GitScopedDiffOptions,
  type GitStatusOptions,
  IGitService,
} from '#/app/git/git';
import { Error2, ErrorCodes } from '#/errors';
import { IProjectDirs } from '#/project/projectDirs/projectDirs';

import { IProjectGitService } from './projectGit';

export class ProjectGitService implements IProjectGitService {
  declare readonly _serviceBrand: undefined;

  constructor(
    @IProjectDirs private readonly dirs: Pick<IProjectDirs, 'primary'>,
    @ref(IGitService) private readonly git: LiveRef<IGitService>,
  ) {}

  status(pathFilter?: ReadonlySet<string>): Promise<FsGitStatusResponse> {
    return this.git.current!.status(this.dirs.primary, { pathFilter });
  }

  statusAt(cwd: string, options?: GitStatusOptions): Promise<FsGitStatusResponse> {
    return this.git.current!.status(cwd, options);
  }

  pullRequestAt(cwd: string): Promise<FsPullRequest | null> {
    return this.git.current!.pullRequest(cwd);
  }

  pullRequestLookupAt(cwd: string): Promise<FsPullRequestLookup> {
    return this.git.current!.pullRequestLookup(cwd);
  }

  diff(relPath: string, absPath: string): Promise<FsDiffResponse> {
    return this.git.current!.diff(this.dirs.primary, relPath, absPath);
  }

  diffAt(cwd: string, relPath: string, absPath: string): Promise<FsDiffResponse> {
    return this.git.current!.diff(cwd, relPath, absPath);
  }

  revisionChangesAt(cwd: string, req: GitRevisionChangesRequest): Promise<GitRevisionChangesResponse> {
    const git = this.git.current!;
    if (git.revisionChanges === undefined) {
      throw new Error2(ErrorCodes.FS_GIT_UNAVAILABLE, `git revision queries are unavailable at ${cwd}`, {
        details: { cwd },
      });
    }
    return git.revisionChanges(cwd, req);
  }

  scopedDiffAt(cwd: string, options: GitScopedDiffOptions): Promise<FsScopedDiffResponse> {
    const git = this.git.current!;
    if (git.scopedDiff === undefined) {
      throw new Error2(ErrorCodes.FS_GIT_UNAVAILABLE, `git scoped diff is unavailable at ${cwd}`, {
        details: { cwd },
      });
    }
    return git.scopedDiff(cwd, options);
  }
}
