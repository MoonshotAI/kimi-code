import type { Event } from '@moonshot-ai/kimi-code-sdk';

type LegacyType =
  | 'subagent.spawned'
  | 'subagent.started'
  | 'subagent.suspended'
  | 'subagent.completed'
  | 'subagent.failed'
  | 'subagent.cancelled';

export interface SubagentFixturePayload {
  readonly sessionId?: string;
  readonly subagentId: string;
  readonly subagentName?: string;
  readonly parentToolCallId?: string;
  readonly description?: string;
  readonly swarmIndex?: number;
  readonly runInBackground?: boolean;
  readonly model?: string;
  readonly thinkingEffort?: string;
  readonly taskId?: string;
  readonly resultSummary?: string;
  readonly usage?: unknown;
  readonly contextTokens?: number;
  readonly error?: string;
  readonly reason?: string;
  readonly turnId?: number;
  readonly background?: boolean;
  readonly [key: string]: unknown;
}

const asEvent = (event: Record<string, unknown>): Event => event as unknown as Event;

export function subagentEvents(
  type: LegacyType,
  payload: SubagentFixturePayload,
  options: { readonly registry?: Map<string, SubagentFixturePayload>; readonly sessionId?: string } = {},
): Event[] {
  const sessionId = payload.sessionId ?? options.sessionId ?? 'ses-1';
  const id = payload.subagentId;
  const registry = options.registry;
  const known = registry?.get(id);
  const callId = payload.parentToolCallId ?? known?.parentToolCallId;
  const name = payload.subagentName ?? known?.subagentName ?? 'coder';
  const description = payload.description ?? known?.description;
  const swarmIndex = payload.swarmIndex ?? known?.swarmIndex;
  const background = payload.background ?? payload.runInBackground ?? known?.runInBackground ?? known?.background ?? false;
  const turnId = typeof payload.turnId === 'number' ? payload.turnId : 1;
  const taskId = payload.taskId ?? known?.taskId ?? `task-${id}`;
  if (registry !== undefined) {
    registry.set(id, {
      ...known,
      ...payload,
      parentToolCallId: callId,
      subagentName: name,
      description,
      swarmIndex,
      runInBackground: background,
    });
  }

  if (type === 'subagent.spawned') {
    return [asEvent({
      type: 'agent.opened',
      sessionId,
      agentId: id,
      source: 'subagent',
      reopened: false,
      profile: name,
      parentAgentId: 'main',
      parentToolCallId: callId,
      description,
      swarmIndex,
      runInBackground: background,
      model: payload.model,
      thinkingEffort: payload.thinkingEffort,
    })];
  }
  if (type === 'subagent.started') {
    if (callId !== undefined && swarmIndex === undefined && !background) {
      return [toolUpdated(sessionId, callId, id, {
        name,
        description,
        background,
        taskId,
        turnId,
        status: 'running',
      })];
    }
    return [asEvent({
      type: 'turn.started',
      sessionId,
      agentId: id,
      turnId,
      origin: { kind: 'system_trigger', name: 'subagent' },
    })];
  }
  if (type === 'subagent.suspended') {
    return [asEvent({
      type: 'tool.updated',
      sessionId,
      agentId: 'main',
      origin: 'loop',
      turnId,
      toolCallId: callId ?? '',
      taskId,
      status: 'running',
      detached: false,
      fields: {
        swarmSuspended: [{ agentId: id, swarmIndex, reason: payload.reason ?? 'Provider rate limit; requeued.' }],
      },
    })];
  }

  const status = type === 'subagent.completed' ? 'completed' : type === 'subagent.cancelled' ? 'killed' : 'failed';
  const reason = type === 'subagent.failed'
    ? payload.error ?? 'Subagent failed'
    : type === 'subagent.cancelled'
      ? 'Aborted by the user'
      : undefined;
  const events: Event[] = [];
  if (payload.contextTokens !== undefined || payload.usage !== undefined) {
    events.push(asEvent({
      type: 'agent.status.updated',
      sessionId,
      agentId: id,
      contextTokens: payload.contextTokens,
      usage: payload.usage === undefined ? undefined : { total: payload.usage },
    }));
  }
  if (background || swarmIndex !== undefined || callId === undefined) {
    events.push(asEvent({
      type: 'background.task.terminated',
      sessionId,
      agentId: 'main',
      info: {
        taskId,
        kind: 'agent',
        agentId: id,
        subagentType: name,
        parentToolCallId: callId,
        swarmIndex,
        description: description ?? name,
        detached: background,
        status,
        startedAt: 0,
        endedAt: 1,
        resultSummary: payload.resultSummary,
        stopReason: reason,
      },
    }));
    return events;
  }
  const finalStatus = type === 'subagent.completed' ? 'success' : type === 'subagent.cancelled' ? 'aborted' : 'failed';
  events.push(toolUpdated(sessionId, callId, id, {
    name,
    description,
    background,
    taskId,
    turnId,
    status: finalStatus,
    stopReason: reason,
    timedOut: type === 'subagent.failed' && /timed out/i.test(payload.error ?? ''),
  }));
  return events;
}

function toolUpdated(
  sessionId: string,
  callId: string,
  agentId: string,
  init: {
    readonly name: string;
    readonly description?: string;
    readonly background: boolean;
    readonly taskId: string;
    readonly turnId: number;
    readonly status: string;
    readonly stopReason?: string;
    readonly timedOut?: boolean;
  },
): Event {
  return asEvent({
    type: 'tool.updated',
    sessionId,
    agentId: 'main',
    origin: 'loop',
    turnId: init.turnId,
    toolCallId: callId,
    taskId: init.taskId,
    status: init.status,
    detached: init.background,
    fields: {
      task: {
        kind: 'agent',
        description: init.description,
        agentId,
        subagentType: init.name,
        parentToolCallId: callId,
        stopReason: init.stopReason,
        timedOut: init.timedOut === true || undefined,
      },
    },
  });
}

const ownerRegistries = new WeakMap<object, Map<string, SubagentFixturePayload>>();

export function registryFor(owner: object): Map<string, SubagentFixturePayload> {
  let registry = ownerRegistries.get(owner);
  if (registry === undefined) {
    registry = new Map();
    ownerRegistries.set(owner, registry);
  }
  return registry;
}

export function expandSubagentFixture(
  event: Record<string, unknown> & { readonly type: string },
  registry: Map<string, SubagentFixturePayload>,
  sessionId = 'ses-1',
): Event[] {
  if (!event.type.startsWith('subagent.')) return [event as unknown as Event];
  const { type, subagentId, ...rest } = event;
  if (typeof subagentId !== 'string') return [];
  return subagentEvents(type as LegacyType, { subagentId, ...rest }, { registry, sessionId });
}

export type EmittedFixtureEvent = Record<string, unknown> & { readonly type: Event['type'] };

const asEmitted = (events: readonly Event[]): EmittedFixtureEvent[] =>
  events as unknown as EmittedFixtureEvent[];

export function subagentFixtureFor(
  owner: object,
  event: Record<string, unknown>,
  sessionId?: string,
): EmittedFixtureEvent[] {
  return asEmitted(expandSubagentFixture(
    event as Record<string, unknown> & { readonly type: string },
    registryFor(owner),
    sessionId ?? (typeof event['sessionId'] === 'string' ? event['sessionId'] : undefined),
  ));
}

export type { LegacyType };
