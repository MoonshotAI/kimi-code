import { lstat, readdir } from 'node:fs/promises';

import { dirname, join } from 'pathe';

import { isError2 } from '#/errors';
import { isDiskFullErrorText } from '#/features/worktree/app/worktreeTelemetry';

import type { ThreadWaitReason } from '../projectTypes';
import type { ProjectFreeSpacePlan, ProjectWorktreeRecord } from '../projectWorktrees';
import { unmergedCommits, type LossReport } from './lossCheck';
import { operationAlive, patchRecord, type WorktreeHost } from './worktreeHost';
import { oldestFirst, removeSpare } from './worktreeReuse';
import { exists } from './worktreeSubmodules';

const MIN_FREE_BYTES = 2 * 1024 ** 3;
const STAT_BATCH = 64;

type SpaceGroup = ProjectFreeSpacePlan['groups'][number]['kind'];

export interface SpaceHost extends WorktreeHost {
  readFreeBytes(path: string): Promise<number>;
}

export async function planFreeSpace(
  host: SpaceHost,
  projectId: string,
  dir: string,
): Promise<ProjectFreeSpacePlan> {
  const groups = new Map<SpaceGroup, { ids: string[]; bytes: number }>();
  for (const record of await host.records.read(projectId)) {
    if (record.state === 'in_use' || record.state === 'preparing' || operationAlive(record.operation)) continue;
    const report = await host.report(record);
    const kind = groupOf(record, report);
    if (kind === undefined || report.lockedByOthers || (await host.usedByOthers(record))) continue;
    const group = groups.get(kind) ?? { ids: [], bytes: 0 };
    group.ids.push(record.id);
    group.bytes += report.folder === 'ok' ? (record.sizeBytes ?? (await measure(host, record))) : 0;
    groups.set(kind, group);
  }
  const freeBytes = await readFree(host, dir);
  return {
    freeBytes,
    low: freeBytes < neededBytes(await host.records.read(projectId)),
    groups: (['nothing', 'unmerged', 'files'] as const).flatMap((kind) => {
      const group = groups.get(kind);
      return group === undefined ? [] : [{ kind, worktreeIds: group.ids, bytes: group.bytes }];
    }),
  };
}

function groupOf(record: ProjectWorktreeRecord, report: LossReport): SpaceGroup | undefined {
  if (!report.checked || report.submoduleWork) return undefined;
  if (report.files.length > 0 || report.mergeInProgress) return 'files';
  return unmergedCommits(report, record) > 0 ? 'unmerged' : 'nothing';
}

export async function makeRoom(
  host: SpaceHost,
  projectId: string,
  dir: string,
): Promise<ThreadWaitReason | undefined> {
  for (;;) {
    const records = await host.records.read(projectId);
    const needed = neededBytes(records);
    if ((await readFree(host, dir)) >= needed) return undefined;
    let removed = false;
    for (const spare of oldestFirst(records)) {
      removed = await removeSpare(host, projectId, spare);
      if (removed) break;
    }
    if (!removed) return { kind: 'disk', neededBytes: needed };
  }
}

export function isDiskFull(error: unknown): boolean {
  if ((error as NodeJS.ErrnoException | undefined)?.code === 'ENOSPC') return true;
  const stderr = isError2(error) ? error.details?.['stderr'] : undefined;
  return isDiskFullErrorText(typeof stderr === 'string' ? stderr : error instanceof Error ? error.message : '');
}

export async function measure(host: WorktreeHost, record: ProjectWorktreeRecord): Promise<number> {
  const sizeBytes = await folderSize(record.path);
  await host.records.mutate(record.projectId, (records) => ({
    records: records.map((candidate) =>
      candidate.id === record.id && candidate.releasedAt === record.releasedAt
        ? patchRecord(candidate, { sizeBytes, updatedAt: candidate.updatedAt }, host.now())
        : candidate,
    ),
    result: undefined,
  }));
  return sizeBytes;
}

function neededBytes(records: readonly ProjectWorktreeRecord[]): number {
  return Math.max(MIN_FREE_BYTES, ...records.map((record) => 2 * (record.sizeBytes ?? 0)));
}

async function readFree(host: SpaceHost, dir: string): Promise<number> {
  let existing = dir;
  while (!(await exists(existing)) && dirname(existing) !== existing) existing = dirname(existing);
  return host.readFreeBytes(existing);
}

async function folderSize(root: string): Promise<number> {
  let total = 0;
  const pending = [root];
  while (pending.length > 0) {
    const directory = pending.pop()!;
    const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
    for (let start = 0; start < entries.length; start += STAT_BATCH) {
      const batch = entries.slice(start, start + STAT_BATCH);
      const sizes = await Promise.all(
        batch.map(async (entry) => {
          const path = join(directory, entry.name);
          if (entry.isDirectory()) {
            pending.push(path);
            return 0;
          }
          const stat = await lstat(path).catch(() => undefined);
          return stat === undefined || stat.nlink > 1 ? 0 : (stat.blocks ?? Math.ceil(stat.size / 512)) * 512;
        }),
      );
      total += sizes.reduce((sum, size) => sum + size, 0);
    }
  }
  return total;
}
