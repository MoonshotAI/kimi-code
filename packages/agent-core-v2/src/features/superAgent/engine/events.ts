import type {
  Attention,
  Decision,
  Effect,
  Evaluation,
  HealthEntry,
  Policy,
  Space,
  Ticket,
  WorkingStateEntry,
} from '../core/model';
import type { JournalEvent } from '../store/journal';
import type { SeenTriggerEntry } from '../store/state';
import {
  parseAttentionRecord,
  parseDecisionRecord,
  parseEffectRecord,
  parseEvaluationRecord,
  parseHealthRecord,
  parsePolicyRecord,
  parseSourceRecord,
  parseSpaceRecord,
  parseTicketRecord,
  parseWorkingStateRecord,
  pullRequestOutcomeOf,
  rememberSeenTriggers,
  seenTriggerEntriesOf,
  SuperAgentStateError,
  type PullRequestOutcome,
  type SourceState,
  type SuperAgentState,
} from '../store/state';

export type SuperAgentEngineEvent =
  | { readonly type: 'source.recorded'; readonly source: SourceState }
  | { readonly type: 'source.polled'; readonly source: SourceState }
  | { readonly type: 'source.failed'; readonly source: SourceState }
  | { readonly type: 'source.cursor'; readonly source: SourceState }
  | { readonly type: 'trigger.remembered'; readonly triggers: readonly SeenTriggerEntry[] }
  | { readonly type: 'policy.updated'; readonly policy: Policy }
  | { readonly type: 'evaluation.queued'; readonly evaluation: Evaluation; readonly effect: Effect }
  | { readonly type: 'evaluation.batched'; readonly evaluation: Evaluation; readonly effect: Effect }
  | {
      readonly type: 'evaluation.started';
      readonly evaluationId: string;
      readonly deadlineAt: number;
    }
  | { readonly type: 'evaluation.requeued'; readonly evaluationId: string }
  | {
      readonly type: 'evaluation.decided';
      readonly evaluationId: string;
      readonly decision: Decision;
    }
  | { readonly type: 'evaluation.removed'; readonly evaluationId: string }
  | {
      readonly type: 'ticket.accepted';
      readonly ticket: Ticket;
      readonly evaluationId?: string;
      readonly decision: Decision;
      readonly effects: readonly Effect[];
    }
  | {
      readonly type: 'ticket.updated';
      readonly ticket: Ticket;
      readonly effects?: readonly Effect[];
    }
  | { readonly type: 'ticket.removed'; readonly ticketId: string }
  | {
      readonly type: 'pull_request.outcome';
      readonly ticketId: string;
      readonly outcome?: PullRequestOutcome;
    }
  | { readonly type: 'attention.opened'; readonly attention: Attention }
  | { readonly type: 'attention.answered'; readonly attention: Attention }
  | { readonly type: 'attention.expired'; readonly attention: Attention }
  | { readonly type: 'attention.removed'; readonly attentionId: string }
  | { readonly type: 'working_state.updated'; readonly entry: WorkingStateEntry }
  | { readonly type: 'space.updated'; readonly space: Space }
  | { readonly type: 'effect.updated'; readonly effect: Effect }
  | { readonly type: 'effect.removed'; readonly effectId: string }
  | { readonly type: 'health.updated'; readonly entry: HealthEntry }
  | { readonly type: 'health.removed'; readonly key: string };

export type SuperAgentEngineEventType = SuperAgentEngineEvent['type'];

const REQUIRED_KEYS: Readonly<Record<SuperAgentEngineEventType, readonly string[]>> = {
  'source.recorded': ['source'],
  'source.polled': ['source'],
  'source.failed': ['source'],
  'source.cursor': ['source'],
  'trigger.remembered': ['triggers'],
  'policy.updated': ['policy'],
  'evaluation.queued': ['evaluation', 'effect'],
  'evaluation.batched': ['evaluation', 'effect'],
  'evaluation.started': ['evaluationId', 'deadlineAt'],
  'evaluation.requeued': ['evaluationId'],
  'evaluation.decided': ['evaluationId', 'decision'],
  'evaluation.removed': ['evaluationId'],
  'ticket.accepted': ['ticket', 'decision', 'effects'],
  'ticket.updated': ['ticket'],
  'ticket.removed': ['ticketId'],
  'pull_request.outcome': ['ticketId'],
  'attention.opened': ['attention'],
  'attention.answered': ['attention'],
  'attention.expired': ['attention'],
  'attention.removed': ['attentionId'],
  'working_state.updated': ['entry'],
  'space.updated': ['space'],
  'effect.updated': ['effect'],
  'effect.removed': ['effectId'],
  'health.updated': ['entry'],
  'health.removed': ['key'],
};

const EVENT_TYPES: ReadonlySet<string> = new Set(Object.keys(REQUIRED_KEYS));

function requireNonEmpty(value: unknown, path: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new SuperAgentStateError('corrupt', `${path} must be a non-empty string`);
  }
  return value;
}

function requireFinite(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new SuperAgentStateError('corrupt', `${path} must be a finite number`);
  }
  return value;
}

function parseEffects(value: unknown, path: string): readonly Effect[] {
  if (!Array.isArray(value)) throw new SuperAgentStateError('corrupt', `${path} must be an array`);
  return value.map((entry, index) => parseEffectRecord(entry, `${path}[${String(index)}]`));
}

function validateEngineEvent(event: SuperAgentEngineEvent): SuperAgentEngineEvent {
  switch (event.type) {
    case 'source.recorded':
    case 'source.polled':
    case 'source.failed':
    case 'source.cursor':
      return { type: event.type, source: parseSourceRecord(event.source, 'source') };
    case 'trigger.remembered':
      return {
        type: event.type,
        triggers: seenTriggerEntriesOf(event.triggers, 'triggers'),
      };
    case 'policy.updated':
      return { type: event.type, policy: parsePolicyRecord(event.policy, 'policy') };
    case 'evaluation.queued':
    case 'evaluation.batched':
      return {
        type: event.type,
        evaluation: parseEvaluationRecord(event.evaluation, 'evaluation'),
        effect: parseEffectRecord(event.effect, 'effect'),
      };
    case 'evaluation.started':
      return {
        type: event.type,
        evaluationId: requireNonEmpty(event.evaluationId, 'evaluationId'),
        deadlineAt: requireFinite(event.deadlineAt, 'deadlineAt'),
      };
    case 'evaluation.requeued':
      return { type: event.type, evaluationId: requireNonEmpty(event.evaluationId, 'evaluationId') };
    case 'evaluation.decided':
      return {
        type: event.type,
        evaluationId: requireNonEmpty(event.evaluationId, 'evaluationId'),
        decision: parseDecisionRecord(event.decision, 'decision'),
      };
    case 'evaluation.removed':
      return { type: event.type, evaluationId: requireNonEmpty(event.evaluationId, 'evaluationId') };
    case 'ticket.accepted':
      return {
        type: event.type,
        ticket: parseTicketRecord(event.ticket, 'ticket'),
        ...(event.evaluationId === undefined
          ? {}
          : { evaluationId: requireNonEmpty(event.evaluationId, 'evaluationId') }),
        decision: parseDecisionRecord(event.decision, 'decision'),
        effects: parseEffects(event.effects, 'effects'),
      };
    case 'ticket.updated': {
      const effects = event.effects;
      return {
        type: event.type,
        ticket: parseTicketRecord(event.ticket, 'ticket'),
        ...(effects === undefined ? {} : { effects: parseEffects(effects, 'effects') }),
      };
    }
    case 'ticket.removed':
      return { type: event.type, ticketId: requireNonEmpty(event.ticketId, 'ticketId') };
    case 'pull_request.outcome': {
      const outcome = event.outcome;
      return {
        type: event.type,
        ticketId: requireNonEmpty(event.ticketId, 'ticketId'),
        ...(outcome === undefined
          ? {}
          : { outcome: pullRequestOutcomeOf(outcome, 'outcome') }),
      };
    }
    case 'attention.opened':
    case 'attention.answered':
    case 'attention.expired':
      return { type: event.type, attention: parseAttentionRecord(event.attention, 'attention') };
    case 'attention.removed':
      return { type: event.type, attentionId: requireNonEmpty(event.attentionId, 'attentionId') };
    case 'working_state.updated':
      return {
        type: event.type,
        entry: parseWorkingStateRecord(event.entry, 'workingState'),
      };
    case 'space.updated':
      return { type: event.type, space: parseSpaceRecord(event.space, 'space') };
    case 'effect.updated':
      return { type: event.type, effect: parseEffectRecord(event.effect, 'effect') };
    case 'effect.removed':
      return { type: event.type, effectId: requireNonEmpty(event.effectId, 'effectId') };
    case 'health.updated':
      return { type: event.type, entry: parseHealthRecord(event.entry, 'health') };
    case 'health.removed':
      return { type: event.type, key: requireNonEmpty(event.key, 'key') };
  }
}

export function encodeEngineEvent(
  event: SuperAgentEngineEvent,
): Readonly<Record<string, unknown>> {
  const payload: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(event)) {
    if (key === 'type' || value === undefined) continue;
    payload[key] = value;
  }
  return payload;
}

export function decodeEngineEvent(
  type: string,
  payload: Readonly<Record<string, unknown>>,
): SuperAgentEngineEvent | undefined {
  if (!EVENT_TYPES.has(type)) return undefined;
  const required = REQUIRED_KEYS[type as SuperAgentEngineEventType];
  for (const key of required) {
    if (payload[key] === undefined) return undefined;
  }
  try {
    return validateEngineEvent({ ...payload, type } as SuperAgentEngineEvent);
  } catch (error) {
    if (error instanceof SuperAgentStateError) return undefined;
    throw error;
  }
}

function putEffect(state: SuperAgentState, effect: Effect): SuperAgentState {
  return { ...state, effects: { ...state.effects, [effect.id]: effect } };
}

function putEffects(state: SuperAgentState, effects: readonly Effect[]): SuperAgentState {
  if (effects.length === 0) return state;
  const next = { ...state.effects };
  for (const effect of effects) next[effect.id] = effect;
  return { ...state, effects: next };
}

function putTicket(state: SuperAgentState, ticket: Ticket): SuperAgentState {
  return { ...state, tickets: { ...state.tickets, [ticket.id]: ticket } };
}

function removeRecord<T>(
  records: Readonly<Record<string, T>>,
  key: string,
): Readonly<Record<string, T>> {
  if (records[key] === undefined) return records;
  const next = { ...records };
  delete next[key];
  return next;
}

function decide(
  state: SuperAgentState,
  evaluationId: string,
  decision: Decision,
): SuperAgentState {
  const evaluation = state.evaluations[evaluationId];
  if (evaluation === undefined) return state;
  return {
    ...state,
    evaluations: {
      ...state.evaluations,
      [evaluationId]: { ...evaluation, state: 'decided', decision },
    },
  };
}

function dropEffect(state: SuperAgentState, effectId: string): SuperAgentState {
  if (state.effects[effectId] === undefined) return state;
  const effects = { ...state.effects };
  delete effects[effectId];
  return { ...state, effects };
}

export function reduceEngineEvent(
  state: SuperAgentState,
  event: SuperAgentEngineEvent,
): SuperAgentState {
  switch (event.type) {
    case 'source.recorded':
    case 'source.polled':
    case 'source.failed':
    case 'source.cursor':
      return { ...state, sources: { ...state.sources, [event.source.id]: event.source } };
    case 'trigger.remembered':
      return {
        ...state,
        seenTriggers: rememberSeenTriggers(state.seenTriggers, event.triggers),
      };
    case 'policy.updated':
      return { ...state, policy: event.policy };
    case 'evaluation.queued':
    case 'evaluation.batched':
      return putEffect(
        {
          ...state,
          evaluations: { ...state.evaluations, [event.evaluation.id]: event.evaluation },
        },
        event.effect,
      );
    case 'evaluation.started': {
      const evaluation = state.evaluations[event.evaluationId];
      if (evaluation === undefined) return state;
      return {
        ...state,
        evaluations: {
          ...state.evaluations,
          [event.evaluationId]: {
            ...evaluation,
            state: 'running',
            deadlineAt: event.deadlineAt,
          },
        },
      };
    }
    case 'evaluation.requeued': {
      const evaluation = state.evaluations[event.evaluationId];
      if (evaluation === undefined) return state;
      const next: Evaluation = { ...evaluation, state: 'queued' };
      return {
        ...state,
        evaluations: {
          ...state.evaluations,
          [event.evaluationId]: { ...next, deadlineAt: undefined, decision: undefined },
        },
      };
    }
    case 'evaluation.decided':
      return decide(state, event.evaluationId, event.decision);
    case 'evaluation.removed':
      return {
        ...state,
        evaluations: removeRecord(state.evaluations, event.evaluationId),
      };
    case 'ticket.accepted': {
      const decided =
        event.evaluationId === undefined
          ? state
          : decide(state, event.evaluationId, event.decision);
      return putEffects(putTicket(decided, event.ticket), event.effects);
    }
    case 'ticket.updated':
      return putEffects(putTicket(state, event.ticket), event.effects ?? []);
    case 'ticket.removed':
      return { ...state, tickets: removeRecord(state.tickets, event.ticketId) };
    case 'pull_request.outcome': {
      const outcomes = { ...state.pullRequestOutcomes };
      if (event.outcome === undefined) delete outcomes[event.ticketId];
      else outcomes[event.ticketId] = event.outcome;
      return { ...state, pullRequestOutcomes: outcomes };
    }
    case 'attention.opened':
    case 'attention.answered':
    case 'attention.expired':
      return {
        ...state,
        attentions: { ...state.attentions, [event.attention.id]: event.attention },
      };
    case 'attention.removed':
      return { ...state, attentions: removeRecord(state.attentions, event.attentionId) };
    case 'working_state.updated':
      return {
        ...state,
        workingState: { ...state.workingState, [event.entry.id]: event.entry },
      };
    case 'space.updated':
      return { ...state, spaces: { ...state.spaces, [event.space.id]: event.space } };
    case 'effect.updated':
      return putEffect(state, event.effect);
    case 'effect.removed':
      return dropEffect(state, event.effectId);
    case 'health.updated':
      return { ...state, health: { ...state.health, [event.entry.key]: event.entry } };
    case 'health.removed':
      return { ...state, health: removeRecord(state.health, event.key) };
  }
}

export interface SuperAgentReplayResult {
  readonly state: SuperAgentState;
  readonly applied: number;
  readonly skipped: readonly number[];
}

export function replayEngineEvents(
  state: SuperAgentState,
  frames: readonly JournalEvent[],
): SuperAgentReplayResult {
  let next = state;
  let applied = 0;
  const skipped: number[] = [];
  for (const frame of frames) {
    const event = decodeEngineEvent(frame.type, frame.payload);
    if (event === undefined) {
      skipped.push(frame.seq);
      continue;
    }
    next = reduceEngineEvent(next, event);
    next = { ...next, lastEventSeq: Math.max(next.lastEventSeq, frame.seq) };
    applied += 1;
  }
  return { state: next, applied, skipped };
}
