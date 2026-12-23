import type { Message } from '#/wire/message';
import type { ContextMessageTiming, PromptOrigin } from '#/agent/contextMemory/types';
import type { ToolInputDisplay } from '#/tool/toolInputDisplay';
import type { TokenUsage } from '@moonshot-ai/core/llm/usage';
import { basename, normalize } from 'pathe';

import {
  assertWireReaderVersion,
  WIRE_MIN_READER_VERSION,
  WIRE_PROTOCOL_VERSION,
} from './migration/migration';

export type PersistentContextMessage = Message & {
  readonly id?: string;
  readonly providerMessageId?: string;
  readonly origin?: PromptOrigin | undefined;
  readonly isError?: boolean;
  readonly toolCallDisplays?: Record<string, ToolInputDisplay>;
  readonly note?: string;
  readonly usage?: TokenUsage;
  readonly llmTiming?: ContextMessageTiming;
  readonly durationMs?: number;
};

export const AGENT_WIRE_RECORD_KEY = 'wire.jsonl';

export function isWireJournalPath(path: string, sessionsDir: string): boolean {
  const normalized = normalize(path);
  return normalized.startsWith(`${normalize(sessionsDir)}/`) && basename(normalized) === AGENT_WIRE_RECORD_KEY;
}

export type SyncPartsTransformer = (parts: readonly unknown[]) => readonly unknown[];

export type RecordDehydrator = (
  record: WireRecord,
  transform: SyncPartsTransformer,
) => WireRecord;

export interface WireLineRange {
  readonly start: number;
  readonly end: number;
}

export interface WireRecord {
  readonly type: string;
  readonly time?: number;
  readonly [key: string]: unknown;
}

export interface WireMetadataRecord extends WireRecord {
  readonly type: 'metadata';
  readonly protocol_version: string;
  readonly min_protocol_version?: string;
  readonly created_at: number;
}

export function isWireRecord(record: unknown): record is WireRecord {
  return (
    record !== null &&
    typeof record === 'object' &&
    !Array.isArray(record) &&
    typeof (record as { type?: unknown }).type === 'string'
  );
}

export function createWireMetadataRecord(now = Date.now()): WireMetadataRecord {
  return {
    type: 'metadata',
    protocol_version: WIRE_PROTOCOL_VERSION,
    created_at: now,
    min_protocol_version: WIRE_MIN_READER_VERSION,
  };
}

export function isWireMetadataRecord(record: WireRecord): record is WireMetadataRecord {
  const minReaderVersion = record['min_protocol_version'];
  return (
    record.type === 'metadata' &&
    typeof record['protocol_version'] === 'string' &&
    typeof record['created_at'] === 'number' &&
    (minReaderVersion === undefined ||
      (typeof minReaderVersion === 'string' && /^\d+(\.\d+)*$/.test(minReaderVersion)))
  );
}

export function assertWireRecordsReaderVersion(records: readonly WireRecord[]): void {
  const first = records[0];
  if (first?.type !== 'metadata') return;
  if (!isWireMetadataRecord(first)) {
    throw new Error('Agent wire metadata is malformed');
  }
  assertWireReaderVersion(first.min_protocol_version);
}

export function extractLegacyPlanRevisionKey(path: string, agentId: string): string | undefined {
  if (path.includes('\\')) return undefined;
  const segments = path.split('/');
  if (
    segments.length < 8 ||
    segments[0] !== 'sessions' ||
    segments[3] !== 'agents' ||
    segments[4] !== agentId ||
    segments.slice(1, 3).some((segment) => segment.length === 0 || segment === '.' || segment === '..')
  ) {
    return undefined;
  }
  const key = segments.slice(5).join('/');
  return /^plan\/[^/]+\/v[0-9]+\.md$/.test(key) ? key : undefined;
}
