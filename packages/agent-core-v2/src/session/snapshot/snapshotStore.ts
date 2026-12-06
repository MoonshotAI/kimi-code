export const SNAPSHOT_RECORD_VERSION = 1;
export const SNAPSHOT_MAX_BYTES = 4 * 1024 * 1024;
export const SNAPSHOT_DIR_NAME = 'snapshots';

export type SnapshotWriteMode = 'overwrite' | 'edit';
export type SnapshotSkipReason = 'max-size' | 'unreadable';

export interface SnapshotRecord {
  readonly version: number;
  readonly id: string;
  readonly path: string;
  readonly hash: string;
  readonly size: number;
  readonly mtimeMs?: number;
  readonly at: string;
  readonly tool: string;
  readonly mode: SnapshotWriteMode;
  readonly sessionId?: string;
  readonly agentId?: string;
  readonly previousId?: string;
  readonly skipped?: SnapshotSkipReason;
  readonly afterHash?: string;
  readonly afterSize?: number;
}

export interface SnapshotRecordInput {
  readonly path: string;
  readonly at: Date;
  readonly tool: string;
  readonly mode: SnapshotWriteMode;
  readonly size: number;
  readonly mtimeMs?: number;
  readonly bytes?: Uint8Array;
  readonly sessionId?: string;
  readonly agentId?: string;
  readonly skipped?: SnapshotSkipReason;
}

export interface SnapshotAgentMark {
  readonly version: number;
  readonly agentId: string;
  readonly sessionId: string;
  readonly at: string;
  readonly cwd: string;
  readonly parentAgentId?: string;
  readonly profileName?: string;
  readonly swarmIndex?: number;
}

export interface SnapshotAgentMarkInput {
  readonly agentId: string;
  readonly sessionId: string;
  readonly at: Date;
  readonly cwd: string;
  readonly parentAgentId?: string;
  readonly profileName?: string;
  readonly swarmIndex?: number;
}

export interface SnapshotPruneOptions {
  readonly now: Date;
  readonly maxPerPath: number;
  readonly maxBytesPerPath: number;
  readonly maxAgeMs: number;
  readonly minObjectAgeMs: number;
}

export interface SnapshotPruneResult {
  readonly recordsRemoved: number;
  readonly objectsRemoved: number;
  readonly agentMarksRemoved: number;
}

export interface ISnapshotStore {
  readonly _serviceBrand: undefined;

  record(input: SnapshotRecordInput): Promise<SnapshotRecord>;
  complete(
    path: string,
    id: string,
    after: { readonly hash: string; readonly size: number },
  ): Promise<boolean>;
  remove(path: string, id: string): Promise<boolean>;
  list(path: string): Promise<readonly SnapshotRecord[]>;
  content(hash: string): Promise<Uint8Array | undefined>;
  markAgent(input: SnapshotAgentMarkInput): Promise<void>;
  agents(sessionId: string): Promise<readonly SnapshotAgentMark[]>;
  prune(options: SnapshotPruneOptions): Promise<SnapshotPruneResult>;
}
