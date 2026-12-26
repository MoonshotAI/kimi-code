import type { ContextApplyCompactionPayload } from '#/agent/contextMemory/contextEvents';
import { foldBeforeCompaction, resetFold } from '#/agent/contextMemory/loopEventFold';
import type { ContextMessage } from '#/agent/contextMemory/types';
import { ErrorCodes, Error2 } from '#/errors';

import {
  buildContextCompactionShape,
  type ContextCompactionShapeInput,
} from './compactionHandoff';

interface UnknownRecord {
  readonly [key: string]: unknown;
}

export type ContextCompactionRecord = ContextApplyCompactionPayload | UnknownRecord;

export interface ParsedContextCompactionFields {
  readonly summary?: string;
  readonly legacySummaryMessage?: ContextMessage;
  readonly contextSummary?: string;
  readonly compactedCount?: number;
  readonly tokensBefore?: number;
  readonly tokensAfter?: number;
  readonly anchorInputTokens?: number;
  readonly keptUserMessageCount?: number;
  readonly keptHeadUserMessageCount?: number;
  readonly droppedCount?: number;
  readonly legacyTail?: boolean;
  readonly postCompactionBudget?: number;
  readonly protectedTailStart?: number;
  readonly retentionStrategy?: string;
}

export function parseContextCompactionFields(
  record: ContextCompactionRecord,
): ParsedContextCompactionFields {
  const fields = record as UnknownRecord;
  const rawSummary = fields['summary'];
  const contextSummary = readOptionalString(fields, 'contextSummary');
  const legacySummaryMessage = isContextMessage(rawSummary) ? rawSummary : undefined;
  let summary: string | undefined;
  if (typeof rawSummary === 'string') {
    summary = rawSummary;
  } else if (legacySummaryMessage !== undefined) {
    summary = extractMessageText(legacySummaryMessage);
  } else if (Array.isArray((rawSummary as { readonly content?: unknown } | null | undefined)?.content)) {
    summary = extractContentPartsText((rawSummary as { readonly content: readonly unknown[] }).content);
  } else {
    summary = contextSummary;
  }
  const compactedCount =
    readOptionalNumber(fields, 'compactedCount') ?? readOptionalNumber(fields, 'count');
  return {
    summary,
    legacySummaryMessage,
    contextSummary,
    compactedCount,
    tokensBefore: readOptionalNumber(fields, 'tokensBefore'),
    tokensAfter: readOptionalNumber(fields, 'tokensAfter'),
    anchorInputTokens: readOptionalNumber(fields, 'anchorInputTokens'),
    keptUserMessageCount: readOptionalNumber(fields, 'keptUserMessageCount'),
    keptHeadUserMessageCount: readOptionalNumber(fields, 'keptHeadUserMessageCount'),
    droppedCount: readOptionalNumber(fields, 'droppedCount'),
    legacyTail: readOptionalBoolean(fields, 'legacyTail'),
    postCompactionBudget: readOptionalNumber(fields, 'postCompactionBudget'),
    protectedTailStart: readOptionalNumber(fields, 'protectedTailStart'),
    retentionStrategy: readOptionalString(fields, 'retentionStrategy'),
  };
}

export function applyContextCompactionRecord(
  state: readonly ContextMessage[],
  record: ContextCompactionRecord,
): ContextMessage[] {
  const input = readContextCompactionShapeInput(record);
  const result = buildContextCompactionShape(foldBeforeCompaction(state), input);
  return resetFold([...result.messages]) as ContextMessage[];
}

export function readContextCompactionShapeInput(
  record: ContextCompactionRecord,
): ContextCompactionShapeInput {
  const fields = record as UnknownRecord;
  const parsed = parseContextCompactionFields(record);
  if (parsed.summary === undefined) {
    throw new Error2(
      ErrorCodes.STORAGE_DECODE_FAILED,
      'Invalid context.apply_compaction record: missing summary',
      {
        details: {
          recordKeys: Object.keys(record),
          summaryType: typeof fields['summary'],
          contextSummaryType: typeof fields['contextSummary'],
        },
      },
    );
  }
  const compactedCount = readContextCompactedCount(record);
  return {
    summary: parsed.summary,
    legacySummaryMessage: parsed.legacySummaryMessage,
    contextSummary: parsed.contextSummary,
    compactedCount,
    tokensBefore: parsed.tokensBefore ?? 0,
    tokensAfter: parsed.tokensAfter,
    anchorInputTokens: parsed.anchorInputTokens,
    keptUserMessageCount: parsed.keptUserMessageCount,
    keptHeadUserMessageCount: parsed.keptHeadUserMessageCount,
    droppedCount: parsed.droppedCount,
    legacyTail: parsed.legacyTail ?? parsed.keptUserMessageCount === undefined,
    postCompactionBudget: parsed.postCompactionBudget,
    protectedTailStart: parsed.protectedTailStart,
    retentionStrategy: parsed.retentionStrategy,
  };
}

export function readContextCompactedCount(record: ContextCompactionRecord): number {
  const fields = record as UnknownRecord;
  const compactedCount = fields['compactedCount'];
  if (typeof compactedCount === 'number') return compactedCount;
  const legacyCount = fields['count'];
  if (typeof legacyCount === 'number') return legacyCount;
  throw new Error2(
    ErrorCodes.STORAGE_DECODE_FAILED,
    'Invalid context.apply_compaction record: missing compactedCount',
    {
      details: {
        recordKeys: Object.keys(record),
        compactedCountType: typeof compactedCount,
        countType: typeof legacyCount,
      },
    },
  );
}

function readOptionalNumber(record: UnknownRecord, key: string): number | undefined {
  const value = record[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function readOptionalString(record: UnknownRecord, key: string): string | undefined {
  const value = record[key];
  return typeof value === 'string' ? value : undefined;
}

function readOptionalBoolean(record: UnknownRecord, key: string): boolean | undefined {
  const value = record[key];
  return typeof value === 'boolean' ? value : undefined;
}

function extractMessageText(message: ContextMessage): string {
  return extractContentPartsText(message.content);
}

function extractContentPartsText(content: readonly unknown[]): string {
  let text = '';
  for (const part of content) {
    if (part !== null && typeof part === 'object') {
      const typed = part as { readonly type?: unknown; readonly text?: unknown };
      if (typed.type === 'text' && typeof typed.text === 'string') text += typed.text;
    }
  }
  return text;
}

function isContextMessage(value: unknown): value is ContextMessage {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const message = value as { role?: unknown; content?: unknown };
  return typeof message.role === 'string' && Array.isArray(message.content);
}
