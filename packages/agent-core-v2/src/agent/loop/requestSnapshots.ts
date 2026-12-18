import { applyContextCompactionRecord } from '#/agent/contextMemory/contextOps';
import { foldAppendMessage, foldLoopEvent, foldSettle, type LoopRecordedEvent } from '#/agent/contextMemory/loopEventFold';
import type { ContextMessage } from '#/agent/contextMemory/types';
import type { ProfileBindingSnapshot } from '#/agent/profile/profile';
import { EMPTY_LOOP_PROFILE, reduceLoopConfigUpdate, reduceLoopProfileBind } from '#/agent/profile/profileOps';
import { normalizeLegacyTurnSteerRecords } from '#/wire/human';
import type { WireRecord } from '#/wire/record';
import type { Message, ToolDescription } from '@moonshot-ai/core/llm/message';
import type { TokenUsage } from '@moonshot-ai/core/llm/usage';
import { pairedRequestMessages } from '@moonshot-ai/core/loop/index';

import { historyFromContextPreservingToolNotes } from './history';
import { contextRecordsAfterUndo } from './journal';
import { LlmToolsSnapshot } from './llmRequestOps';
import { ToolsSettled } from './turnOps';

export type LoopRequestSnapshotStatus = 'in_flight' | 'completed' | 'failed' | 'aborted';

export type LoopRequestStepEnd = Extract<LoopRecordedEvent, { type: 'step.end' }>;

export interface LoopRequestSnapshot {
  readonly kind: 'turn' | 'compaction';
  readonly id: string;
  readonly status: LoopRequestSnapshotStatus;
  readonly attempt: number;
  readonly turnId?: number;
  readonly step?: number;
  readonly startedAt?: number;
  readonly finishedAt?: number;
  readonly profile?: ProfileBindingSnapshot;
  readonly tools: readonly ToolDescription[];
  readonly toolsFromRequest: boolean;
  readonly messages: readonly Message[];
  readonly end?: LoopRequestStepEnd;
  readonly reply?: Message;
  readonly usage?: TokenUsage;
  readonly modelAlias?: string;
  readonly error?: LoopRequestSnapshotError;
}

export interface LoopRequestSnapshotError {
  readonly code?: string;
  readonly message: string;
}

type Draft = { -readonly [K in keyof LoopRequestSnapshot]: LoopRequestSnapshot[K] };

const requestMessageCache = new WeakMap<ContextMessage, Message>();

function requestMessageOf(entry: ContextMessage): Message {
  const cached = requestMessageCache.get(entry);
  if (cached !== undefined) return cached;
  const message = historyFromContextPreservingToolNotes([entry])[0]!;
  requestMessageCache.set(entry, message);
  return message;
}

function requestMessagesOf(context: readonly ContextMessage[]): readonly Message[] {
  return pairedRequestMessages(foldSettle(context).map(requestMessageOf));
}

function newReplyOf(context: readonly ContextMessage[], sentCount: number): Message | undefined {
  for (let index = context.length - 1; index >= sentCount; index -= 1) {
    if (context[index]!.role === 'assistant') return requestMessageOf(context[index]!);
  }
  return undefined;
}

function statusOfEnd(end: LoopRequestStepEnd): LoopRequestSnapshotStatus {
  if (end.finishReason === 'error') return 'failed';
  if (end.finishReason === 'interrupted') return 'aborted';
  return 'completed';
}

function turnIdOf(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const parsed = Number.parseInt(value, 10);
  return Number.isInteger(parsed) ? parsed : undefined;
}

function timeOf(record: WireRecord): number | undefined {
  const time = record['time'];
  return typeof time === 'number' ? time : undefined;
}

export function collectLoopRequestSnapshots(input: readonly WireRecord[]): readonly LoopRequestSnapshot[] {
  const records = contextRecordsAfterUndo(normalizeLegacyTurnSteerRecords(input));
  const snapshots: Draft[] = [];
  let context: readonly ContextMessage[] = [];
  let profile: ProfileBindingSnapshot | undefined;
  let tools: readonly ToolDescription[] = [];
  let requesting: { readonly event: LoopRecordedEvent; readonly draft: Draft } | undefined;
  let compaction: Draft | undefined;
  let compactions = 0;

  for (const record of records) {
    switch (record.type) {
      case 'profile.bind':
        profile = reduceLoopProfileBind(profile, record as never);
        break;
      case 'config.update':
        profile = reduceLoopConfigUpdate(profile ?? EMPTY_LOOP_PROFILE, record as never);
        break;
      case 'tools.settled': {
        const parsed = ToolsSettled.schema.safeParse(record);
        if (parsed.success) tools = parsed.data.tools;
        break;
      }
      case 'llm.tools_snapshot': {
        const parsed = LlmToolsSnapshot.schema.safeParse(record);
        if (!parsed.success) break;
        tools = parsed.data.tools;
        const owner = requesting?.draft ?? compaction;
        if (owner !== undefined && !owner.toolsFromRequest) {
          owner.tools = tools;
          owner.toolsFromRequest = true;
        }
        break;
      }
      case 'usage.record': {
        const scope = record['usageScope'];
        const owner = scope === 'session' ? compaction : scope === 'prediction' ? undefined : requesting?.draft;
        if (owner === undefined || owner.usage !== undefined) break;
        owner.usage = record['usage'] as TokenUsage;
        if (typeof record['model'] === 'string') owner.modelAlias = record['model'];
        break;
      }
      case 'context.append_message':
        context = foldAppendMessage(context, record['message'] as ContextMessage);
        break;
      case 'context.append_loop_event': {
        const event = record['event'] as LoopRecordedEvent;
        if (event.type === 'step.begin') {
          const turnId = turnIdOf(event.turnId);
          const previous = snapshots.at(-1);
          const retry = previous !== undefined && previous.kind === 'turn' && previous.end === undefined &&
            previous.turnId === turnId && previous.step === event.step;
          const draft: Draft = {
            kind: 'turn',
            id: event.uuid,
            status: 'in_flight',
            attempt: retry ? previous.attempt + 1 : 1,
            ...(turnId === undefined ? {} : { turnId }),
            ...(event.step === undefined ? {} : { step: event.step }),
            ...(timeOf(record) === undefined ? {} : { startedAt: timeOf(record) }),
            ...(profile === undefined ? {} : { profile }),
            tools,
            toolsFromRequest: false,
            messages: requestMessagesOf(context),
          };
          if (retry) snapshots[snapshots.length - 1] = draft;
          else snapshots.push(draft);
          requesting = { event, draft };
        }
        context = foldLoopEvent(context, event);
        if (event.type === 'step.end') {
          const draft = requesting?.draft.id === event.uuid ? requesting.draft : snapshots.find((entry) => entry.id === event.uuid);
          if (draft !== undefined) {
            draft.end = event;
            draft.status = statusOfEnd(event);
            const finishedAt = timeOf(record);
            if (finishedAt !== undefined) draft.finishedAt = finishedAt;
            const reply = newReplyOf(context, draft.messages.length);
            if (reply !== undefined) draft.reply = reply;
          }
          requesting = undefined;
        }
        break;
      }
      case 'full_compaction.begin': {
        compactions += 1;
        compaction = {
          kind: 'compaction',
          id: `compaction-${compactions}`,
          status: 'in_flight',
          attempt: 1,
          ...(timeOf(record) === undefined ? {} : { startedAt: timeOf(record) }),
          ...(profile === undefined ? {} : { profile }),
          tools,
          toolsFromRequest: false,
          messages: requestMessagesOf(context),
        };
        snapshots.push(compaction);
        break;
      }
      case 'full_compaction.complete':
      case 'full_compaction.cancel':
        if (compaction !== undefined) {
          compaction.status = record.type === 'full_compaction.complete' ? 'completed' : 'aborted';
          const finishedAt = timeOf(record);
          if (finishedAt !== undefined) compaction.finishedAt = finishedAt;
        }
        compaction = undefined;
        break;
      case 'context.apply_compaction':
        context = applyContextCompactionRecord(
          context,
          record as unknown as Parameters<typeof applyContextCompactionRecord>[1],
        );
        if (requesting !== undefined) context = foldLoopEvent(context, requesting.event);
        break;
      case 'turn.ended': {
        const error = record['error'] as { readonly code?: unknown; readonly message?: unknown } | undefined;
        if (record['reason'] !== 'failed' || typeof error?.message !== 'string') break;
        const owner = snapshots.findLast((entry) => entry.kind === 'turn' && entry.turnId === record['turnId']);
        if (owner !== undefined) {
          owner.error = { ...(typeof error.code === 'string' ? { code: error.code } : {}), message: error.message };
        }
        break;
      }
      case 'context.clear':
        context = [];
        requesting = undefined;
        snapshots.length = 0;
        break;
    }
  }
  return snapshots;
}
