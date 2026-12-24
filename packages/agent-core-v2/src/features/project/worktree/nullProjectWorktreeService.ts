import { ref, type LiveRef } from '#/_base/di/instantiation';
import { Event } from '#/_base/event';
import { ISessionManager } from '#/app/sessionManager/sessionManager';
import { Error2, ErrorCodes, NotImplementedError } from '#/errors';
import { ISessionContext } from '#/session/sessionContext/sessionContext';

import type {
  AcquireWorktreeInput,
  AcquireWorktreeResult,
  IProjectWorktreeService,
  ProjectFreeSpacePlan,
  ProjectMergePreview,
  ProjectMergeResult,
  ProjectRepoInfo,
  ProjectScriptKind,
  ProjectScriptState,
  ProjectWorktreeCapability,
  ProjectWorktreeRecord,
  ProjectWorktreeRemoval,
  WorktreeLossCheck,
} from '../projectWorktrees';

export class NullProjectWorktreeService implements IProjectWorktreeService {
  declare readonly _serviceBrand: undefined;

  readonly onDidChange = Event.None as Event<{ projectId: string }>;

  constructor(@ref(ISessionManager) private readonly sessions: LiveRef<ISessionManager>) {}

  async repoInfo(_projectId: string): Promise<ProjectRepoInfo> {
    return { isRepo: false, dirtyFiles: 0 };
  }

  async acquire(input: AcquireWorktreeInput): Promise<AcquireWorktreeResult> {
    const session = this.sessions.current?.get(input.sessionId);
    if (session === undefined) {
      throw new Error2(ErrorCodes.SESSION_NOT_FOUND, `Session "${input.sessionId}" is not open`);
    }
    return {
      kind: 'ready',
      workspace: { kind: 'main', path: session.accessor.get(ISessionContext).cwd },
      notes: [],
    };
  }

  async release(_threadId: string): Promise<ProjectWorktreeRecord | undefined> {
    return undefined;
  }

  async list(_projectId: string): Promise<readonly ProjectWorktreeRecord[]> {
    return [];
  }

  async ownerOf(_path: string): Promise<undefined> {
    return undefined;
  }

  async inspect(
    _projectId: string,
    _worktreeIds: readonly string[],
  ): Promise<readonly WorktreeLossCheck[]> {
    return [];
  }

  async remove(
    _projectId: string,
    _worktreeIds: readonly string[],
  ): Promise<readonly ProjectWorktreeRemoval[]> {
    return [];
  }

  async leaveOnBranch(_projectId: string, _worktreeIds: readonly string[]): Promise<void> {}

  async mergePreview(_projectId: string): Promise<ProjectMergePreview> {
    return { targetBranch: '', mainFolderDirtyFiles: [], items: [] };
  }

  async merge(
    _projectId: string,
    _threadIds: readonly string[],
  ): Promise<readonly ProjectMergeResult[]> {
    throw new NotImplementedError('IProjectWorktreeService.merge');
  }

  async freeSpacePlan(_projectId: string): Promise<ProjectFreeSpacePlan> {
    return { freeBytes: 0, low: false, groups: [] };
  }

  async recover(_projectId: string): Promise<void> {}

  async scripts(_projectId: string): Promise<readonly ProjectScriptState[]> {
    return [];
  }

  async writeScript(
    _projectId: string,
    _kind: ProjectScriptKind,
    _content: string,
  ): Promise<ProjectScriptState> {
    throw new NotImplementedError('IProjectWorktreeService.writeScript');
  }

  async approveScript(
    _projectId: string,
    _kind: ProjectScriptKind,
    _sha256: string,
  ): Promise<ProjectScriptState> {
    throw new NotImplementedError('IProjectWorktreeService.approveScript');
  }

  async initRepo(_projectId: string): Promise<void> {
    throw new NotImplementedError('IProjectWorktreeService.initRepo');
  }

  capabilities(): readonly ProjectWorktreeCapability[] {
    return [];
  }

  async usersOfMainFolder(
    _sessionId: string,
  ): Promise<readonly { readonly threadId: string; readonly title: string }[]> {
    return [];
  }
}
