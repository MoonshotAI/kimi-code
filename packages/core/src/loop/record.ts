import type { Message, UserMessage } from '#/llm/message';
import type { Event, Projection } from '#/store/projection';
import type { UnfinishedTurn } from './contract/command';
import type { LoopEmitted } from './contract/emitted';
import type { LoopProfile } from './contract/profile';
import { type TurnOutcome } from './contract/outcome';
import { trailingCalls } from './state';

const recordTypes = [
  'turn.starting',
  'turn.started',
  'turn.resumed',
  'turn.ended',
  'step.starting',
  'step.started',
  'step.ended',
  'message.appended',
  'context.settled',
  'system_prompt.settled',
  'tools.settled',
  'tool.started',
  'tool.ended',
  'tool.async_ended',
  'hook.failed',
  'llm.ended',
  'llm.retry',
  'llm.notice',
] as const;

export type LoopRecordType = (typeof recordTypes)[number];

export type LoopRecord = Extract<LoopEmitted, { type: LoopRecordType }>;

const recorded: ReadonlySet<string> = new Set(recordTypes);

function toJson(value: unknown, ancestors: Set<object>): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value !== 'object' || ancestors.has(value)) return undefined;
  if (value instanceof Error) return { name: value.name, message: value.message };
  const { toJSON } = value as { toJSON?: unknown };
  if (typeof toJSON === 'function') return toJson(toJSON.call(value), ancestors);
  ancestors.add(value);
  const json = Array.isArray(value)
    ? value.map((item) => toJson(item, ancestors) ?? null)
    : Object.fromEntries(
        Object.entries(value).flatMap(([key, item]) => {
          const converted = toJson(item, ancestors);
          return converted === undefined ? [] : [[key, converted]];
        }),
      );
  ancestors.delete(value);
  return json;
}

export function toLoopRecord(event: LoopEmitted): LoopRecord | undefined {
  return recorded.has(event.type) ? (toJson(event, new Set()) as LoopRecord) : undefined;
}

export function isLoopRecord(event: Event): event is LoopRecord {
  return recorded.has(event.type);
}

export interface TurnPosition {
  readonly turnId: number;
  readonly start: number;
  readonly end?: number;
  readonly outcome?: TurnOutcome;
}

export interface LoopRecordState {
  readonly profile: LoopProfile;
  readonly messages: readonly Message[];
  readonly nextTurnId: number;
  readonly turns: readonly TurnPosition[];
  readonly unfinished?: UnfinishedTurn;
  readonly notify: readonly UserMessage[];
  readonly danglingToolCallIds: ReadonlySet<string>;
}

const NO_DANGLING_TOOL_CALLS: ReadonlySet<string> = new Set<string>();

function withUnfinished(state: LoopRecordState, unfinished: UnfinishedTurn | undefined): LoopRecordState {
  const { unfinished: _, ...rest } = state;
  return unfinished === undefined ? rest : { ...rest, unfinished };
}

function taskOf(message: UserMessage): string | undefined {
  return message.attributes?.toolCallId;
}

function withTask(notify: readonly UserMessage[], toolCallId: string, message: UserMessage): UserMessage[] {
  return [...notify.filter((item) => taskOf(item) !== toolCallId), message];
}

type AppendedRecord = Extract<LoopRecord, { type: 'message.appended' }>;

function appended(state: LoopRecordState, event: AppendedRecord): LoopRecordState {
  if (event.blocked === true) return state;
  const current = state.unfinished;
  const unfinished = current?.turnId === event.turnId ? { ...current, appended: true as const } : current;
  const consumed = event.source !== 'tool' && event.message.role === 'user' ? taskOf(event.message) : undefined;
  const notify = consumed === undefined
    ? state.notify
    : state.notify.filter((item) => taskOf(item) !== consumed);
  return withUnfinished({ ...state, messages: [...state.messages, event.message], notify }, unfinished);
}

export function loopProjection(): Projection<LoopRecordState, LoopRecord> {
  return {
    initial: () => ({ profile: {}, messages: [], nextTurnId: 0, turns: [], notify: [], danglingToolCallIds: NO_DANGLING_TOOL_CALLS }),
    reduce: (state, { seq, event }) => {
      switch (event.type) {
        case 'message.appended':
          return appended(state, event);
        case 'context.settled':
          return { ...state, messages: event.messages, danglingToolCallIds: NO_DANGLING_TOOL_CALLS };
        case 'system_prompt.settled':
          return { ...state, profile: { ...state.profile, systemPrompt: event.systemPrompt } };
        case 'tools.settled':
          return { ...state, profile: { ...state.profile, tools: event.tools } };
        case 'tool.async_ended':
          return { ...state, notify: withTask(state.notify, event.toolCallId, event.message) };
        case 'hook.failed':
        case 'turn.starting':
          return { ...state, nextTurnId: Math.max(state.nextTurnId, event.turnId + 1) };
        case 'turn.started':
          return {
            ...state,
            nextTurnId: Math.max(state.nextTurnId, event.turnId + 1),
            turns: [...state.turns, { turnId: event.turnId, start: seq }],
            unfinished: {
              turnId: event.turnId,
              trigger: event.trigger,
              step: 0,
              stepUnfinished: false,
              appended: false,
              ...(event.promptOnly === true ? { promptOnly: true } : {}),
            },
          };
        case 'step.started':
          return state.unfinished?.turnId === event.turnId
            ? { ...state, unfinished: { ...state.unfinished, step: event.step, stepUnfinished: true } }
            : state;
        case 'step.ended':
          return state.unfinished?.turnId === event.turnId
            ? { ...state, unfinished: { ...state.unfinished, stepUnfinished: false } }
            : state;
        case 'turn.ended': {
          const index = state.turns.findLastIndex((turn) => turn.turnId === event.turnId);
          const next = withUnfinished(
            {
              ...state,
              nextTurnId: Math.max(state.nextTurnId, event.turnId + 1),
              turns: state.turns.map((turn, i) => (i === index ? { ...turn, end: seq, outcome: event.outcome } : turn)),
            },
            state.unfinished?.turnId === event.turnId ? undefined : state.unfinished,
          );
          if (event.outcome.type !== 'failed' && event.outcome.type !== 'aborted') return next;
          const { unresolved } = trailingCalls(next.messages);
          if (unresolved.length === 0) return next;
          const danglingToolCallIds = new Set(next.danglingToolCallIds);
          for (const call of unresolved) danglingToolCallIds.add(call.id);
          return { ...next, danglingToolCallIds };
        }
        default:
          return state;
      }
    },
  };
}
