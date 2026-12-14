import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import type {
  FsDiffResponse,
  FsGitStatusResponse,
  FsPullRequest,
  FsPullRequestLookup,
  FsScopedDiffResponse,
  GitRevisionChangesRequest,
  GitRevisionChangesResponse,
  GitScopedDiffOptions,
  GitStatusOptions,
} from '#/app/git/git';

export interface IProjectGitService {
  readonly _serviceBrand: undefined;

  status(pathFilter?: ReadonlySet<string>): Promise<FsGitStatusResponse>;
  statusAt(cwd: string, options?: GitStatusOptions): Promise<FsGitStatusResponse>;
  pullRequestAt(cwd: string): Promise<FsPullRequest | null>;
  pullRequestLookupAt(cwd: string): Promise<FsPullRequestLookup>;
  diff(relPath: string, absPath: string): Promise<FsDiffResponse>;
  diffAt(cwd: string, relPath: string, absPath: string): Promise<FsDiffResponse>;
  revisionChangesAt?(cwd: string, req: GitRevisionChangesRequest): Promise<GitRevisionChangesResponse>;
  scopedDiffAt?(cwd: string, options: GitScopedDiffOptions): Promise<FsScopedDiffResponse>;
}

export const IProjectGitService: ServiceIdentifier<IProjectGitService> =
  createDecorator<IProjectGitService>('workspaceGitService');
