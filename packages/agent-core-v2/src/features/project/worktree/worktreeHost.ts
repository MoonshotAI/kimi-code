import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';

import { currentProcessLiveness, processStampAlive } from '#/_base/utils/processLiveness';
import { Error2, ErrorCodes } from '#/errors';
import type { IWorktreeService } from '#/features/worktree/app/worktree';

import type { KimiProjectMeta, ProjectWorktreeSettings } from '../projectTypes';
import type { ProjectWorktreeOperation, ProjectWorktreeRecord } from '../projectWorktrees';
import type { LossCheckOptions, LossReport } from './lossCheck';
import type { ProjectGit } from './projectGit';
import type { ProjectScripts } from './projectScripts';
import type { WorktreeRecords } from './worktreeRecords';

export const DEFAULT_WORKTREE_SETTINGS: ProjectWorktreeSettings = {
  mode: 'coordinator',
  reuse: true,
  maxSpares: 5,
  spareTtlDays: 7,
};

export type ReportOptions = Pick<LossCheckOptions, 'ignoreDeletions' | 'mainCopiesAreHarmless' | 'at'>;

export interface WorktreeHost {
  readonly git: ProjectGit;
  readonly records: WorktreeRecords;
  readonly worktrees: IWorktreeService;
  readonly scriptFiles: ProjectScripts;
  readonly operations: Set<string>;
  now(): number;
  isClosing(): boolean;
  requireProject(projectId: string): Promise<KimiProjectMeta>;
  mainFolder(meta: KimiProjectMeta, sessionId?: string): string | undefined;
  report(record: ProjectWorktreeRecord, options?: ReportOptions): Promise<LossReport>;
  looksIntact(record: ProjectWorktreeRecord): Promise<boolean>;
  usedByOthers(record: ProjectWorktreeRecord): Promise<boolean>;
  warn(message: string, error: unknown): void;
}

export function settingsOf(meta: KimiProjectMeta): ProjectWorktreeSettings {
  return { ...DEFAULT_WORKTREE_SETTINGS, ...meta.worktree };
}

const activeOperations = new Set<string>();

export function operationAlive(operation: ProjectWorktreeOperation | undefined): boolean {
  if (operation === undefined) return false;
  if (activeOperations.has(operation.token)) return true;
  if (operation.pid === process.pid && operation.hostname === hostname()) return false;
  return processStampAlive(operation);
}

export function startOperation(
  host: Pick<WorktreeHost, 'operations'>,
  kind: ProjectWorktreeOperation['kind'],
  extra: Pick<ProjectWorktreeOperation, 'removal' | 'createdBranch' | 'startCommits' | 'trash' | 'discarded'> = {},
): ProjectWorktreeOperation {
  const token = randomUUID();
  const liveness = currentProcessLiveness();
  activeOperations.add(token);
  host.operations.add(token);
  return {
    token,
    kind,
    pid: process.pid,
    hostname: hostname(),
    startedAt: Math.round(performance.timeOrigin),
    ...(liveness === undefined ? {} : { liveness }),
    ...extra,
  };
}

export function endOperation(operation: ProjectWorktreeOperation): void {
  activeOperations.delete(operation.token);
}

export function abandonOperations(host: Pick<WorktreeHost, 'operations'>): void {
  for (const token of host.operations) activeOperations.delete(token);
}

export function worktreeBusy(record: ProjectWorktreeRecord): Error2 {
  return new Error2(
    ErrorCodes.WORKTREE_IN_USE,
    `The worktree ${record.name} is being changed by another operation. Try again in a moment.`,
    { details: { worktreeId: record.id, path: record.path } },
  );
}

export function worktreeNotFound(worktreeId: string): Error2 {
  return new Error2(ErrorCodes.PROJECT_WORKTREE_NOT_FOUND, `Worktree "${worktreeId}" does not exist.`, {
    details: { worktreeId },
  });
}

export type RecordPatch = {
  readonly [K in keyof ProjectWorktreeRecord]?: ProjectWorktreeRecord[K] | undefined;
};

export function patchRecord(record: ProjectWorktreeRecord, patch: RecordPatch, now: number): ProjectWorktreeRecord {
  const merged = Object.entries({ ...record, updatedAt: now, ...patch }).filter(([, value]) => value !== undefined);
  return Object.fromEntries(merged) as unknown as ProjectWorktreeRecord;
}

export async function claimRecord(
  host: WorktreeHost,
  projectId: string,
  worktreeId: string,
  operation: ProjectWorktreeOperation,
  claim: (record: ProjectWorktreeRecord) => RecordPatch | Error,
): Promise<ProjectWorktreeRecord> {
  return host.records.mutate(projectId, (records) => {
    const record = records.find((candidate) => candidate.id === worktreeId);
    if (record === undefined) throw worktreeNotFound(worktreeId);
    if (operationAlive(record.operation)) throw worktreeBusy(record);
    const patch = claim(record);
    if (patch instanceof Error) throw patch;
    const claimed = patchRecord(record, { ...patch, operation }, host.now());
    return { records: records.map((candidate) => (candidate === record ? claimed : candidate)), result: claimed };
  });
}

export async function updateClaimed(
  host: WorktreeHost,
  projectId: string,
  claimed: ProjectWorktreeRecord,
  patch: RecordPatch,
  conflicts?: (other: ProjectWorktreeRecord) => boolean,
): Promise<ProjectWorktreeRecord> {
  return host.records.mutate(projectId, (records) => {
    const record = records.find((candidate) => candidate.id === claimed.id);
    if (record === undefined || record.operation?.token !== claimed.operation?.token) throw worktreeBusy(claimed);
    const conflict = records.find((other) => other !== record && conflicts?.(other) === true);
    if (conflict !== undefined) throw worktreeBusy(conflict);
    const next = patchRecord(record, patch, host.now());
    return { records: records.map((candidate) => (candidate === record ? next : candidate)), result: next };
  });
}

export async function dropRecord(host: WorktreeHost, projectId: string, worktreeId: string): Promise<void> {
  await host.records.mutate(projectId, (records) => ({
    records: records.filter((record) => record.id !== worktreeId),
    result: undefined,
  }));
}
