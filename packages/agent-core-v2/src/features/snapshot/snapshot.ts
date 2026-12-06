import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import type {
  ISnapshotStore,
  SnapshotAgentMark,
  SnapshotRecord,
  SnapshotWriteMode,
} from '#/session/snapshot/snapshotStore';
import type { ToolInputDisplay } from '#/tool/toolInputDisplay';

export * from '#/session/snapshot/snapshotStore';

export interface SnapshotTarget {
  readonly path: string;
  readonly tool: string;
  readonly mode: SnapshotWriteMode;
}

function writeModeOf(args: unknown): string | undefined {
  if (typeof args !== 'object' || args === null) return undefined;
  const mode = (args as { mode?: unknown }).mode;
  return typeof mode === 'string' ? mode : undefined;
}

export function resolveSnapshotTarget(
  display: ToolInputDisplay | undefined,
  args: unknown,
): SnapshotTarget | undefined {
  if (display === undefined || display.kind !== 'file_io') return undefined;
  if (display.operation === 'edit') {
    return { path: display.path, tool: display.operation, mode: 'edit' };
  }
  if (display.operation !== 'write') return undefined;
  if (writeModeOf(args) === 'append') return undefined;
  return { path: display.path, tool: display.operation, mode: 'overwrite' };
}

export const SNAPSHOT_PRUNE_MAX_PER_PATH = 100;
export const SNAPSHOT_PRUNE_MAX_BYTES_PER_PATH = 64 * 1024 * 1024;
export const SNAPSHOT_PRUNE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
export const SNAPSHOT_PRUNE_MIN_OBJECT_AGE_MS = 60 * 1000;
export const SNAPSHOT_PRUNE_INTERVAL_MS = 60 * 60 * 1000;

export interface ISnapshotService {
  readonly _serviceBrand: undefined;

  readonly store: ISnapshotStore;
  list(path: string): Promise<readonly SnapshotRecord[]>;
}

export const ISnapshotService: ServiceIdentifier<ISnapshotService> =
  createDecorator<ISnapshotService>('snapshotService');

export interface SnapshotChoice {
  readonly hash?: string;
  readonly previous?: boolean;
}

export function pickSnapshot(
  records: readonly SnapshotRecord[],
  choice: SnapshotChoice = {},
): SnapshotRecord | undefined {
  const wanted = choice.hash;
  if (wanted !== undefined) {
    const exact = records.find((record) => record.hash === wanted || record.id === wanted);
    if (exact !== undefined) return exact;
    const matches = records.filter(
      (record) => record.hash.startsWith(wanted) || record.id.startsWith(wanted),
    );
    return matches.length === 1 ? matches[0] : undefined;
  }
  if (choice.previous === true) return records.find((record) => record.hash !== '');
  return records.find((record) => record.hash !== '') ?? records[0];
}

export function isSnapshotRecord(value: unknown): value is SnapshotRecord {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Partial<Record<keyof SnapshotRecord, unknown>>;
  return (
    typeof record['id'] === 'string' &&
    typeof record['path'] === 'string' &&
    typeof record['hash'] === 'string' &&
    typeof record['size'] === 'number' &&
    typeof record['at'] === 'string' &&
    typeof record['tool'] === 'string' &&
    (record['mode'] === 'overwrite' || record['mode'] === 'edit')
  );
}

export function isSnapshotAgentMark(value: unknown): value is SnapshotAgentMark {
  if (typeof value !== 'object' || value === null) return false;
  const mark = value as Partial<Record<keyof SnapshotAgentMark, unknown>>;
  return (
    typeof mark['agentId'] === 'string' &&
    typeof mark['sessionId'] === 'string' &&
    typeof mark['at'] === 'string' &&
    typeof mark['cwd'] === 'string'
  );
}
