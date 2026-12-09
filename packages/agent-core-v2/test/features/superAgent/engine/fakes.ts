import type { Assessment, AssessmentDirection } from '#/features/superAgent/core/assessment';
import type {
  AcceptMode,
  AdmissionRow,
  Addressed,
  ActorRef,
  Policy,
  Rule,
  Trigger,
} from '#/features/superAgent/core/model';
import { SuperAgentEngine } from '#/features/superAgent/engine/engine';
import type {
  SuperAgentClock,
  SuperAgentIds,
  SuperAgentSessionHost,
  SuperAgentSessionRef,
  SuperAgentSourceDefinition,
  SuperAgentSourceHost,
  SuperAgentSourcePollRequest,
  SuperAgentSourceSendRequest,
  SuperAgentSubmitOrigin,
  SuperAgentWorkerRequest,
} from '#/features/superAgent/engine/ports';
import type { SourcePollResult, SourceSendResult } from '#/features/superAgent/sources/kind';
import type { JournalEvent } from '#/features/superAgent/store/journal';
import { createInitialState, type SuperAgentState } from '#/features/superAgent/store/state';
import type { SuperAgentStore } from '#/features/superAgent/store/store';

export const WORKSPACE = 'ws-1';
export const SOURCE = 'inbox';

export class FakeStore implements SuperAgentStore {
  readonly dir = 'fake-superagent-store';
  readonly journal: JournalEvent[] = [];
  readonly saves: SuperAgentState[] = [];
  private state: SuperAgentState;
  private seq = 0;
  closed = false;
  failSaves = 0;

  constructor(state: SuperAgentState = createInitialState()) {
    this.state = state;
    this.saves.push(state);
  }

  load(): Promise<{
    readonly state: SuperAgentState;
    readonly replayed: readonly JournalEvent[];
    readonly tornTail: boolean;
  }> {
    return Promise.resolve({
      state: this.state,
      replayed: this.journal.filter((event) => event.seq > this.state.lastEventSeq),
      tornTail: false,
    });
  }

  save(state: SuperAgentState): Promise<void> {
    if (this.failSaves > 0) {
      this.failSaves -= 1;
      return Promise.reject(new Error('state write failed'));
    }
    this.state = state;
    this.saves.push(state);
    return Promise.resolve();
  }

  appendEvent(
    type: string,
    payload: Readonly<Record<string, unknown>> = {},
  ): Promise<JournalEvent> {
    this.seq += 1;
    const event: JournalEvent = { seq: this.seq, at: 0, type, payload };
    this.journal.push(event);
    return Promise.resolve(event);
  }

  close(): Promise<void> {
    this.closed = true;
    return Promise.resolve();
  }

  current(): SuperAgentState {
    return this.state;
  }

  restorePreviousSave(): void {
    const index = Math.max(0, this.saves.length - 2);
    this.state = this.saves[index] as SuperAgentState;
  }
}

export interface FakeSubmit {
  readonly sessionId: string;
  readonly text: string;
  readonly origin: SuperAgentSubmitOrigin;
}

export class FakeSessions implements SuperAgentSessionHost {
  readonly submits: FakeSubmit[] = [];
  readonly notifications: { readonly sessionId: string; readonly text: string }[] = [];
  readonly resumes: string[] = [];
  readonly closed: string[] = [];
  readonly workers: SuperAgentWorkerRequest[] = [];
  readonly busy = new Set<string>();
  readonly reaped = new Set<string>();
  routerEnsures = 0;
  submitError: Error | undefined;
  workerError: Error | undefined;
  routerError: Error | undefined;
  readonly routerSessionId = 'router-main';

  routerSession(): string {
    return `${this.routerSessionId}:${WORKSPACE}`;
  }

  ensureRouter(): Promise<SuperAgentSessionRef> {
    if (this.routerError !== undefined) return Promise.reject(this.routerError);
    this.routerEnsures += 1;
    return Promise.resolve({
      sessionId: this.routerSession(),
      created: this.routerEnsures === 1,
    });
  }

  ensureWorker(ticket: SuperAgentWorkerRequest): Promise<SuperAgentSessionRef> {
    if (this.workerError !== undefined) return Promise.reject(this.workerError);
    this.workers.push(ticket);
    this.reaped.delete(`worker-${ticket.ticketId}`);
    return Promise.resolve({ sessionId: `worker-${ticket.ticketId}`, created: true });
  }

  submit(sessionId: string, text: string, origin: SuperAgentSubmitOrigin): Promise<void> {
    if (this.submitError !== undefined) return Promise.reject(this.submitError);
    if (this.reaped.has(sessionId)) {
      return Promise.reject(new Error('superagent.session_unavailable'));
    }
    this.submits.push({ sessionId, text, origin });
    return Promise.resolve();
  }

  notify(sessionId: string, text: string): Promise<void> {
    if (this.reaped.has(sessionId)) {
      return Promise.reject(new Error('superagent.session_unavailable'));
    }
    this.notifications.push({ sessionId, text });
    return Promise.resolve();
  }

  isBusy(sessionId: string): Promise<boolean> {
    return Promise.resolve(this.busy.has(sessionId));
  }

  resume(sessionId: string): Promise<void> {
    this.resumes.push(sessionId);
    this.reaped.delete(sessionId);
    return Promise.resolve();
  }

  closeWorker(sessionId: string): Promise<void> {
    this.closed.push(sessionId);
    return Promise.resolve();
  }

  submittedOf(kind: SuperAgentSubmitOrigin['kind']): readonly FakeSubmit[] {
    return this.submits.filter((submit) => submit.origin.kind === kind);
  }
}

export class FakeSources implements SuperAgentSourceHost {
  readonly polls: SuperAgentSourcePollRequest[] = [];
  readonly sends: SuperAgentSourceSendRequest[] = [];
  readonly results: SourcePollResult[] = [];
  readonly sendResults: (SourceSendResult | Error)[] = [];
  pollError: Error | undefined;

  constructor(private readonly definitions: readonly SuperAgentSourceDefinition[] = []) {}

  list(): readonly SuperAgentSourceDefinition[] {
    return this.definitions;
  }

  poll(request: SuperAgentSourcePollRequest): Promise<SourcePollResult> {
    this.polls.push(request);
    if (this.pollError !== undefined) return Promise.reject(this.pollError);
    const next = this.results.shift();
    if (next !== undefined) return Promise.resolve(next);
    return Promise.resolve({
      triggers: [],
      cursor: request.source.cursor ?? {},
      issues: [],
      polledAt: request.now,
    });
  }

  send(request: SuperAgentSourceSendRequest): Promise<SourceSendResult> {
    this.sends.push(request);
    const next = this.sendResults.shift();
    if (next instanceof Error) return Promise.reject(next);
    return Promise.resolve(
      next ?? { externalId: `sent-${String(this.sends.length)}`, duplicate: false, at: request.now },
    );
  }
}

export class FakeClock implements SuperAgentClock {
  private time: number;

  constructor(start = 1_000) {
    this.time = start;
  }

  now(): number {
    return this.time;
  }

  advance(ms: number): number {
    this.time += ms;
    return this.time;
  }

  set(time: number): void {
    this.time = time;
  }
}

export class FakeIds implements SuperAgentIds {
  private readonly counts = new Map<string, number>();

  next(prefix: string): string {
    const next = (this.counts.get(prefix) ?? 0) + 1;
    this.counts.set(prefix, next);
    return `${prefix}_${String(next)}`;
  }

  seed(ids: Iterable<string>): void {
    for (const id of ids) {
      const index = id.lastIndexOf('_');
      if (index < 0) continue;
      const suffix = Number(id.slice(index + 1));
      if (!Number.isSafeInteger(suffix)) continue;
      const prefix = id.slice(0, index);
      this.counts.set(prefix, Math.max(this.counts.get(prefix) ?? 0, suffix));
    }
  }
}

export interface EngineHarness {
  readonly engine: SuperAgentEngine;
  readonly store: FakeStore;
  readonly sessions: FakeSessions;
  readonly sources: FakeSources;
  readonly clock: FakeClock;
  readonly ids: FakeIds;
}

export interface HarnessOptions {
  readonly policy?: Policy;
  readonly definitions?: readonly SuperAgentSourceDefinition[];
  readonly store?: FakeStore;
  readonly sessions?: FakeSessions;
  readonly sources?: FakeSources;
  readonly clock?: FakeClock;
  readonly ids?: FakeIds;
  readonly useDefaultIds?: boolean;
  readonly maxWorkers?: number;
  readonly reviewReady?: boolean;
  readonly maxEvaluationAttempts?: number;
  readonly maxEffectAttempts?: number;
  readonly maxReplyAttempts?: number;
  readonly evaluationTimeoutMs?: number;
  readonly busyRetryMs?: number;
  readonly slotRetryMs?: number;
  readonly effectBaseDelayMs?: number;
  readonly effectMaxDelayMs?: number;
  readonly replyBaseDelayMs?: number;
  readonly replyMaxDelayMs?: number;
  readonly sourceStaleMs?: number;
  readonly workerInactiveMs?: number;
  readonly attentionTtlMs?: number;
  readonly maxEndedTickets?: number;
  readonly maxDecidedEvaluations?: number;
  readonly maxAttentions?: number;
  readonly maxHealthEntries?: number;
  readonly healthRetentionMs?: number;
  readonly autoStart?: boolean;
}

export function sourceDefinition(
  id: string = SOURCE,
  kind = 'local-inbox',
): SuperAgentSourceDefinition {
  return { id, kind, config: { dir: '/tmp/superagent-inbox' } };
}

export async function startEngine(options: HarnessOptions = {}): Promise<EngineHarness> {
  const store = options.store ?? new FakeStore();
  const sessions = options.sessions ?? new FakeSessions();
  const sources =
    options.sources ?? new FakeSources(options.definitions ?? [sourceDefinition()]);
  const clock = options.clock ?? new FakeClock();
  const ids = options.ids ?? new FakeIds();
  const engine = new SuperAgentEngine({
    workspaceId: WORKSPACE,
    store,
    sessions,
    sources,
    clock,
    ...(options.useDefaultIds === true ? {} : { ids }),
    ...(options.policy === undefined ? {} : { policy: options.policy }),
    ...(options.maxWorkers === undefined ? {} : { maxWorkers: options.maxWorkers }),
    ...(options.reviewReady === undefined ? {} : { reviewReady: options.reviewReady }),
    ...(options.maxEvaluationAttempts === undefined
      ? {}
      : { maxEvaluationAttempts: options.maxEvaluationAttempts }),
    ...(options.maxEffectAttempts === undefined
      ? {}
      : { maxEffectAttempts: options.maxEffectAttempts }),
    ...(options.maxReplyAttempts === undefined
      ? {}
      : { maxReplyAttempts: options.maxReplyAttempts }),
    ...(options.evaluationTimeoutMs === undefined
      ? {}
      : { evaluationTimeoutMs: options.evaluationTimeoutMs }),
    ...(options.busyRetryMs === undefined ? {} : { busyRetryMs: options.busyRetryMs }),
    ...(options.slotRetryMs === undefined ? {} : { slotRetryMs: options.slotRetryMs }),
    ...(options.effectBaseDelayMs === undefined
      ? {}
      : { effectBaseDelayMs: options.effectBaseDelayMs }),
    ...(options.effectMaxDelayMs === undefined
      ? {}
      : { effectMaxDelayMs: options.effectMaxDelayMs }),
    ...(options.replyBaseDelayMs === undefined
      ? {}
      : { replyBaseDelayMs: options.replyBaseDelayMs }),
    ...(options.replyMaxDelayMs === undefined
      ? {}
      : { replyMaxDelayMs: options.replyMaxDelayMs }),
    ...(options.sourceStaleMs === undefined ? {} : { sourceStaleMs: options.sourceStaleMs }),
    ...(options.workerInactiveMs === undefined
      ? {}
      : { workerInactiveMs: options.workerInactiveMs }),
    ...(options.attentionTtlMs === undefined ? {} : { attentionTtlMs: options.attentionTtlMs }),
    ...(options.maxEndedTickets === undefined ? {} : { maxEndedTickets: options.maxEndedTickets }),
    ...(options.maxDecidedEvaluations === undefined
      ? {}
      : { maxDecidedEvaluations: options.maxDecidedEvaluations }),
    ...(options.maxAttentions === undefined ? {} : { maxAttentions: options.maxAttentions }),
    ...(options.maxHealthEntries === undefined
      ? {}
      : { maxHealthEntries: options.maxHealthEntries }),
    ...(options.healthRetentionMs === undefined
      ? {}
      : { healthRetentionMs: options.healthRetentionMs }),
  });
  if (options.autoStart !== false) await engine.start();
  return { engine, store, sessions, sources, clock, ids };
}

export function rule(id: string, enabled = true): Rule {
  return { id, name: id.toUpperCase(), enabled, instruction: `follow ${id}` };
}

export function makePolicy(
  options: {
    readonly acceptMode?: AcceptMode;
    readonly allowed?: readonly string[];
    readonly bots?: readonly string[];
    readonly rules?: readonly Rule[];
    readonly admission?: AdmissionRow;
    readonly version?: string;
  } = {},
): Policy {
  const refs = (ids: readonly string[]): readonly ActorRef[] =>
    ids.map((id) => ({ source: SOURCE, id }));
  return {
    version: options.version ?? 'policy-1',
    acceptMode: options.acceptMode ?? 'observe',
    rules: options.rules ?? [],
    sources: {
      [SOURCE]: {
        allowed: refs(options.allowed ?? ['alice']),
        bots: refs(options.bots ?? []),
        admission: { issue: options.admission ?? {} },
      },
    },
  };
}

export function makeTrigger(
  options: {
    readonly externalId?: string;
    readonly threadKey?: string;
    readonly actor?: string;
    readonly human?: boolean;
    readonly addressed?: Addressed | false;
    readonly body?: string;
    readonly source?: string;
    readonly receivedAt?: number;
    readonly kind?: string;
  } = {},
): Trigger {
  const source = options.source ?? SOURCE;
  const externalId = options.externalId ?? 'event-1';
  const actor = options.actor ?? 'alice';
  return {
    id: `${source}:${externalId}`,
    source,
    externalId,
    threadKey: options.threadKey ?? 'issue#1',
    actor: { source, id: actor, name: actor },
    human: options.human ?? true,
    addressed: options.addressed ?? 'direct',
    body: options.body ?? 'please fix the parser',
    receivedAt: options.receivedAt ?? 1_000,
    meta: { kind: options.kind ?? 'issue' },
  };
}

export function makeAssessment(
  options: {
    readonly decision?: 'accept' | 'ignore' | 'unavailable' | 'attach';
    readonly rules?: readonly string[];
    readonly matched?: readonly string[];
    readonly reason?: string;
    readonly title?: string;
    readonly scope?: string;
    readonly intentEvidence?: string;
    readonly ticketId?: string;
    readonly direction?: Partial<AssessmentDirection>;
  } = {},
): Assessment {
  const ruleIds = options.rules ?? ['r1'];
  const matched = new Set(options.matched ?? ruleIds);
  return {
    decision: options.decision ?? 'accept',
    ruleAssessments: ruleIds.map((ruleId) => ({
      ruleId,
      matched: matched.has(ruleId),
      reason: `judged ${ruleId}`,
    })),
    direction: {
      implementationRequested: true,
      targetBasis: 'specified',
      requiresDesignDecision: false,
      evidence: 'the message asks for a parser fix',
      ...options.direction,
    },
    title: options.title ?? 'Fix the parser',
    scope: options.scope ?? 'issue#1',
    reason: options.reason ?? 'the request is actionable',
    intentEvidence: options.intentEvidence ?? 'please fix the parser',
    ...(options.ticketId === undefined ? {} : { ticketId: options.ticketId }),
  };
}
