import { createHash } from 'node:crypto';

import {
  Error2,
  ErrorCodes,
  IProjectWorktreeService,
  type ProjectFreeSpacePlan,
  type ProjectMergePreview,
  type ProjectMergeResult,
  type ProjectRepoInfo,
  type ProjectScriptKind,
  type ProjectScriptState,
  type ProjectWorktreeCapability,
  type ProjectWorktreeForgotten,
  type ProjectWorktreeRecord,
  type ProjectWorktreeRemoval,
  type WorktreeLossCheck,
} from '@moonshot-ai/agent-core-v2';
import { onTestFinished, vi } from 'vitest';

import type { RunningServer } from '../../src/start';

export function worktreeRecord(
  projectId: string,
  patch: Partial<ProjectWorktreeRecord> & Pick<ProjectWorktreeRecord, 'id'>,
): ProjectWorktreeRecord {
  return {
    projectId,
    path: `/worktrees/${patch.id}`,
    repoRoot: '/repo',
    name: patch.id,
    branch: `kimi/${patch.id}`,
    branchCreatedByApp: true,
    baseRef: 'main',
    baseCommit: 'a'.repeat(40),
    targetBranch: 'main',
    state: 'in_use',
    createdAt: Date.UTC(2026, 0, 1),
    updatedAt: Date.UTC(2026, 0, 2),
    ...patch,
  };
}

export function lossCheck(worktreeId: string, patch: Partial<WorktreeLossCheck> = {}): WorktreeLossCheck {
  return {
    worktreeId,
    checked: true,
    uncommittedFiles: [],
    unmergedCommits: 0,
    mergeInProgress: false,
    submoduleWork: false,
    inUse: false,
    ...patch,
  };
}

export class FakeProjectWorktreeService {
  capabilityList: readonly ProjectWorktreeCapability[] = ['scripts', 'reuse', 'merge', 'space'];
  repo: ProjectRepoInfo = { isRepo: true, repoRoot: '/repo', headBranch: 'main', dirtyFiles: 0 };
  records: ProjectWorktreeRecord[] = [];
  losses = new Map<string, WorktreeLossCheck>();
  preview: ProjectMergePreview = { targetBranch: 'main', mainFolderDirtyFiles: [], items: [] };
  mergeResults: readonly ProjectMergeResult[] = [];
  plan: ProjectFreeSpacePlan = { freeBytes: 10 * 1024 ** 3, low: false, groups: [] };
  readonly scriptContents = new Map<ProjectScriptKind, string>();
  readonly approved = new Map<ProjectScriptKind, string>();

  capabilities(): readonly ProjectWorktreeCapability[] {
    return this.capabilityList;
  }

  async repoInfo(_projectId: string): Promise<ProjectRepoInfo> {
    return this.repo;
  }

  async initRepo(_projectId: string): Promise<void> {
    this.repo = { isRepo: true, repoRoot: '/repo', dirtyFiles: 0, unavailableReason: 'no_commits' };
  }

  async list(projectId: string): Promise<readonly ProjectWorktreeRecord[]> {
    return this.records.filter((record) => record.projectId === projectId);
  }

  async inspect(projectId: string, ids: readonly string[]): Promise<readonly WorktreeLossCheck[]> {
    const known = await this.list(projectId);
    return known.filter(({ id }) => ids.includes(id)).map(({ id }) => this.losses.get(id) ?? lossCheck(id));
  }

  async remove(
    projectId: string,
    ids: readonly string[],
    options: { readonly allow: 'nothing' | 'unmerged' | 'files'; readonly saveCopies?: boolean },
  ): Promise<readonly ProjectWorktreeRemoval[]> {
    const checks = await this.inspect(projectId, ids);
    return checks.map(({ worktreeId, uncommittedFiles, unmergedCommits }) => {
      if (uncommittedFiles.length > 0 && options.allow !== 'files') {
        return { worktreeId, removed: false, error: 'uncommitted files' };
      }
      if (unmergedCommits > 0 && options.allow === 'nothing') {
        return { worktreeId, removed: false, error: 'unmerged commits' };
      }
      this.records = this.records.filter(({ id }) => id !== worktreeId);
      return { worktreeId, removed: true, ...(options.saveCopies === true ? { savedTo: `/saved/${worktreeId}` } : {}) };
    });
  }

  async forget(projectId: string, ids: readonly string[]): Promise<readonly ProjectWorktreeForgotten[]> {
    const known = await this.list(projectId);
    return ids.map((worktreeId) => {
      const record = known.find(({ id }) => id === worktreeId);
      if (record?.attention !== 'broken') return { worktreeId, forgotten: false, error: 'not broken' };
      this.records = this.records.filter((other) => other !== record);
      return { worktreeId, forgotten: true, path: record.path };
    });
  }

  async leaveOnBranch(_projectId: string, ids: readonly string[]): Promise<void> {
    this.records = this.records.map((record) =>
      ids.includes(record.id) ? { ...record, leftOnBranch: true } : record,
    );
  }

  async mergePreview(_projectId: string, threadIds?: readonly string[]): Promise<ProjectMergePreview> {
    if (threadIds === undefined) return this.preview;
    return { ...this.preview, items: this.preview.items.filter(({ threadId }) => threadIds.includes(threadId)) };
  }

  async merge(_projectId: string, threadIds: readonly string[]): Promise<readonly ProjectMergeResult[]> {
    return this.mergeResults.filter(({ threadId }) => threadIds.includes(threadId));
  }

  async freeSpacePlan(_projectId: string): Promise<ProjectFreeSpacePlan> {
    return this.plan;
  }

  async scripts(_projectId: string): Promise<readonly ProjectScriptState[]> {
    return [this.scriptState('setup'), this.scriptState('cleanup')];
  }

  async writeScript(_projectId: string, kind: ProjectScriptKind, content: string): Promise<ProjectScriptState> {
    this.scriptContents.set(kind, content);
    return this.scriptState(kind);
  }

  async approveScript(_projectId: string, kind: ProjectScriptKind, sha256: string): Promise<ProjectScriptState> {
    if (this.scriptState(kind).sha256 !== sha256) {
      throw new Error2(ErrorCodes.PROJECT_SCRIPT_CHANGED, `the ${kind} script changed after it was reviewed`);
    }
    this.approved.set(kind, this.scriptContents.get(kind)!);
    return this.scriptState(kind);
  }

  private scriptState(kind: ProjectScriptKind): ProjectScriptState {
    const content = this.scriptContents.get(kind);
    const approved = this.approved.get(kind);
    return {
      kind,
      content: content ?? '',
      path: `/project/${kind}.sh`,
      status: content === undefined ? 'none' : content === approved ? 'approved' : 'needs_review',
      ...(content === undefined ? {} : { sha256: sha256Of(content) }),
      ...(approved === undefined
        ? {}
        : { approvedSha256: sha256Of(approved), approvedContent: approved, approvedAt: Date.UTC(2026, 0, 3) }),
    };
  }
}

export function sha256Of(content: string): string {
  return createHash('sha256').update(content).digest('hex');
}

const FAKED = [
  'capabilities',
  'repoInfo',
  'initRepo',
  'list',
  'inspect',
  'remove',
  'forget',
  'leaveOnBranch',
  'mergePreview',
  'merge',
  'freeSpacePlan',
  'scripts',
  'writeScript',
  'approveScript',
] as const satisfies readonly (keyof IProjectWorktreeService & keyof FakeProjectWorktreeService)[];

export function useFakeProjectWorktrees(server: RunningServer): FakeProjectWorktreeService {
  const fake = new FakeProjectWorktreeService();
  const service = server.core.accessor.get(IProjectWorktreeService) as unknown as Record<
    string,
    (...args: unknown[]) => unknown
  >;
  const target = fake as unknown as typeof service;
  for (const method of FAKED) {
    const spy = vi.spyOn(service, method).mockImplementation((...args) => target[method]!(...args));
    onTestFinished(() => {
      spy.mockRestore();
    });
  }
  return fake;
}
