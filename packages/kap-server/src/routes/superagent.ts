import type { ServerResponse } from 'node:http';

import {
  describeSuperAgentError,
  ErrorCodes,
  IFlagService,
  isError2,
  ISuperAgentService,
  SUPERAGENT_FLAG_ID,
  type Scope,
  type SuperAgentHealthReport,
  type SuperAgentPollSummary,
  type SuperAgentServiceStatus,
  type SuperAgentSourceView,
  type SuperAgentSpaceView,
  type SuperAgentStatus,
  type SuperAgentTicketView,
} from '@moonshot-ai/agent-core-v2';
import { z } from 'zod';

import { errEnvelope, okEnvelope } from '../envelope';
import { requestLog } from '../lib/requestLog';
import { buildErrorEnvelopeSchema, defineRoute } from '../middleware/defineRoute';
import { openApiDocumentJsonSchema } from '../middleware/schema';
import { ErrorCode } from '../protocol/error-codes';
import { booleanQueryParam } from '../protocol/query-params';
import { type ActionTable, dispatchAction } from './action-dispatch';
import { parseActionSuffix } from './action-suffix';

type Ticket = SuperAgentTicketView['ticket'];
type Stage = SuperAgentTicketView['stage'];
type EnginePolicy = Parameters<ISuperAgentService['updatePolicy']>[0];

const TICKET_STAGE_VALUES = ['ended', 'person', 'working', 'idle'] as const;
const TICKET_ACTION_VALUES = [
  'delivery',
  'answer',
  'review',
  'blocked',
  'failed',
  'queued',
] as const;
const ACCEPT_MODE_VALUES = ['off', 'observe', 'auto'] as const;
const ADMISSION_VALUES = ['ignore', 'inferred', 'explicit'] as const;
const ADMISSION_CELL_VALUES = [
  'listedUnaddressed',
  'unlistedAddressed',
  'unlistedUnaddressed',
] as const;
const REPORT_STATE_VALUES = [
  'progress',
  'waiting',
  'ready',
  'blocked',
  'failed',
  'dropped',
] as const;
const OUTCOME_VALUES = ['completed', 'stopped', 'merged', 'closed', 'dropped'] as const;
const BASIS_VIA_VALUES = ['addressed', 'followup', 'admission', 'bot'] as const;
const POLL_OUTCOME_VALUES = ['polled', 'paused', 'disabled', 'unknown'] as const;
const SETUP_PROBLEM_CODES = [
  'empty_allowlist',
  'no_enabled_rules',
  'github_token_missing',
  'feishu_secret_missing',
] as const;

interface SuperAgentRouteReply {
  send(payload: unknown): unknown;
  readonly raw?: ServerResponse;
  hijack?(): void;
  getHeader?(name: string): string | number | readonly string[] | undefined;
}

interface SuperAgentRouteHost {
  get(
    path: string,
    options: { preHandler: unknown[]; schema?: Record<string, unknown> },
    handler: (
      req: { id: string; query: unknown; params: unknown },
      reply: SuperAgentRouteReply,
    ) => Promise<void> | void,
  ): unknown;
  post(
    path: string,
    options: { preHandler: unknown[]; schema?: Record<string, unknown> },
    handler: (
      req: { id: string; body: unknown; params: unknown },
      reply: { send(payload: unknown): unknown },
    ) => Promise<void> | void,
  ): unknown;
  patch(
    path: string,
    options: { preHandler: unknown[]; schema?: Record<string, unknown> },
    handler: (
      req: { id: string; body: unknown; params: unknown },
      reply: { send(payload: unknown): unknown },
    ) => Promise<void> | void,
  ): unknown;
}

export interface SuperAgentRouteOptions {
  readonly resolveService: () => ISuperAgentService | undefined;
  readonly snapshotIntervalMs?: number;
}

export function resolveSuperAgentService(core: Scope): ISuperAgentService | undefined {
  if (!core.accessor.get(IFlagService).enabled(SUPERAGENT_FLAG_ID)) return undefined;
  return core.accessor.get(ISuperAgentService);
}

export interface SuperAgentStartLogger {
  warn(bindings: Record<string, unknown>, message: string): void;
}

export function startSuperAgentInBackground(
  service: ISuperAgentService,
  logger: SuperAgentStartLogger,
): Promise<void> {
  return Promise.resolve()
    .then(() => service.start())
    .catch((error: unknown) => {
      logger.warn(
        { err: error instanceof Error ? error.message : String(error) },
        'superagent failed to start; every superagent route retries the start, so the runtime comes up once a project is available',
      );
    });
}

const actorSchema = z.object({
  source: z.string(),
  id: z.string(),
  name: z.string().optional(),
});

const mandateSchema = z.object({
  id: z.string(),
  policy_version: z.string(),
  scope: z.string(),
  strength: z.enum(['explicit', 'inferred']),
  rules: z.array(z.string()),
  actor: actorSchema,
  source: z.string(),
  basis: z.object({
    via: z.enum(BASIS_VIA_VALUES),
    scope: z.string().optional(),
    row: z.string().optional(),
    cell: z.enum(ADMISSION_CELL_VALUES).optional(),
    sender: z.string().optional(),
    addressed: z.enum(['mention', 'direct']).optional(),
    observation: z.object({ mode: z.enum(ACCEPT_MODE_VALUES) }).optional(),
  }),
});

const pullRequestSchema = z.object({
  repo: z.string(),
  number: z.number().int(),
});

const reportSchema = z.object({
  state: z.enum(REPORT_STATE_VALUES),
  summary: z.string(),
  question: z.string().optional(),
  at: z.number(),
  pull_request: pullRequestSchema.optional(),
});

const assignmentSchema = z.object({
  id: z.string(),
  worker_session_id: z.string(),
  state: z.enum(['pending', 'running', 'ended']),
  started_at: z.number().optional(),
  ended_at: z.number().optional(),
});

const attentionSchema = z.object({
  id: z.string(),
  question: z.string(),
  since: z.number(),
  status: z.enum(['pending', 'answered', 'expired']),
  answer: z.string().optional(),
  expires_at: z.number().optional(),
});

const ticketSchema = z.object({
  id: z.string(),
  title: z.string(),
  scope: z.string(),
  space_id: z.string().optional(),
  stage: z.enum(TICKET_STAGE_VALUES),
  action: z.enum(TICKET_ACTION_VALUES).optional(),
  created_at: z.number(),
  updated_at: z.number(),
  mandate: mandateSchema,
  assignment: assignmentSchema.optional(),
  latest_report: reportSchema.optional(),
  pull_request: pullRequestSchema.optional(),
  attention: attentionSchema.optional(),
  delivery_error: z.string().optional(),
  last_human_input_at: z.number().optional(),
  ended: z
    .object({ at: z.number(), outcome: z.enum(OUTCOME_VALUES), reason: z.string() })
    .optional(),
  subscriptions: z.array(z.string()),
});

const sourceSchema = z.object({
  id: z.string(),
  kind: z.string(),
  enabled: z.boolean(),
  failures: z.number().int(),
  last_polled_at: z.number().optional(),
  last_error: z.string().optional(),
  cursor: z.record(z.string(), z.unknown()).optional(),
});

const spaceSchema = z.object({
  id: z.string(),
  name: z.string(),
  goal: z.string().optional(),
  projects: z.array(z.string()).optional(),
  context: z.string().optional(),
  context_revision: z.string().optional(),
  created_at: z.number(),
  updated_at: z.number(),
});

const spaceViewSchema = z.object({
  space: spaceSchema,
  counts: z.object({ open: z.number().int(), ended: z.number().int() }),
});

const setupSchema = z.object({
  ready: z.boolean(),
  problems: z.array(
    z.object({
      code: z.enum(SETUP_PROBLEM_CODES),
      detail: z.string(),
      setting: z.string(),
    }),
  ),
});

const statusSchema = z.object({
  workspace_id: z.string(),
  started: z.boolean(),
  paused: z.boolean(),
  policy_version: z.string(),
  accept_mode: z.enum(ACCEPT_MODE_VALUES),
  setup: setupSchema,
  tickets: z.object({
    open: z.number().int(),
    ended: z.number().int(),
    attention: z.number().int(),
    review: z.number().int(),
    working: z.number().int(),
    idle: z.number().int(),
  }),
  evaluations: z.number().int(),
  effects: z.number().int(),
  sources: z.number().int(),
  health: z.object({ ok: z.boolean(), errors: z.number().int() }),
  last_event_seq: z.number().int(),
  updated_at: z.number(),
  last_error: z.string().optional(),
});

const healthSchema = z.object({
  ok: z.boolean(),
  entries: z.array(
    z.object({
      key: z.string(),
      state: z.enum(['ready', 'error']),
      detail: z.string(),
      at: z.number(),
    }),
  ),
});

const policySourcePolicySchema = z.object({
  allowed: z.array(actorSchema),
  bots: z.array(actorSchema),
  admission: z.record(
    z.string(),
    z.object({
      listed_unaddressed: z.enum(['ignore', 'inferred']).optional(),
      unlisted_addressed: z.enum(ADMISSION_VALUES).optional(),
      unlisted_unaddressed: z.enum(['ignore', 'inferred']).optional(),
    }),
  ),
});

const policyRuleSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  enabled: z.boolean(),
  instruction: z.string().min(1),
});

const policySchema = z.object({
  version: z.string(),
  accept_mode: z.enum(ACCEPT_MODE_VALUES),
  rules: z.array(policyRuleSchema),
  sources: z.record(z.string(), policySourcePolicySchema),
});

const pollSummarySchema = z.object({
  source_id: z.string(),
  outcome: z.enum(POLL_OUTCOME_VALUES),
  triggers: z.number().int(),
  issues: z.number().int(),
  failures: z.number().int(),
  error: z.string().optional(),
});

const EVALUATION_DECISION_VALUES = ['accept', 'attach', 'stop', 'ignore', 'unavailable'] as const;
const EVALUATION_DECISION_FILTER_VALUES = ['all', 'would_accept', ...EVALUATION_DECISION_VALUES] as const;

const evaluationDecisionSchema = z.object({
  kind: z.enum(EVALUATION_DECISION_VALUES),
  reason: z.string(),
  would_accept: z.boolean().optional(),
  title: z.string().optional(),
  scope: z.string().optional(),
  rules: z.array(z.string()).optional(),
});

const evaluationSchema = z.object({
  id: z.string(),
  thread_key: z.string(),
  trigger_ids: z.array(z.string()),
  state: z.enum(['queued', 'running', 'decided']),
  decision: evaluationDecisionSchema.optional(),
});

const listEvaluationsQuerySchema = z
  .object({
    decision: z.enum(EVALUATION_DECISION_FILTER_VALUES).optional(),
    limit: z.coerce.number().int().min(1).max(200).optional(),
  })
  .strict();

const ticketTailParamsSchema = z.object({ tail: z.string().min(1) });
const sourceTailParamsSchema = z.object({ tail: z.string().min(1) });

const listTicketsQuerySchema = z
  .object({
    state: z.enum(TICKET_STAGE_VALUES).optional(),
    action: z.enum(TICKET_ACTION_VALUES).optional(),
    attention_only: booleanQueryParam,
    space_id: z.string().min(1).optional(),
    limit: z.coerce.number().int().min(1).max(200).optional(),
  })
  .strict();

const stopTicketRequestSchema = z.object({ reason: z.string().min(1).optional() }).strict();
const retryTicketRequestSchema = z.object({}).strict();
const resumeTicketRequestSchema = z.object({}).strict();

const createSpaceRequestSchema = z
  .object({
    name: z.string().min(1).max(80),
    goal: z.string().max(500).optional(),
    projects: z.array(z.string().min(1).max(200)).max(20).optional(),
    context: z.string().max(4_000).optional(),
  })
  .strict();

const updateSpaceRequestSchema = z
  .object({
    name: z.string().min(1).max(80).optional(),
    goal: z.string().max(500).optional(),
    projects: z.array(z.string().min(1).max(200)).max(20).optional(),
    context: z.string().max(4_000).optional(),
  })
  .strict()
  .refine(
    (value) =>
      value.name !== undefined ||
      value.goal !== undefined ||
      value.projects !== undefined ||
      value.context !== undefined,
    { message: 'at least one of name, goal, projects or context is required' },
  );

const writeSpaceContextRequestSchema = z
  .object({ context: z.string().max(4_000), revision: z.string().min(1) })
  .strict();
const answerTicketRequestSchema = z
  .object({ answer: z.string().min(1), attention_id: z.string().min(1).optional() })
  .strict();

const ticketActionRequestSchema = z.preprocess(
  (value) => (value === undefined ? {} : value),
  z
    .object({
      reason: z.string().min(1).optional(),
      answer: z.string().min(1).optional(),
      attention_id: z.string().min(1).optional(),
    })
    .strict(),
);

const patchPolicyRequestSchema = z
  .object({
    accept_mode: z.enum(ACCEPT_MODE_VALUES).optional(),
    rules: z.array(policyRuleSchema).optional(),
    sources: z.record(z.string(), policySourcePolicySchema).optional(),
  })
  .strict();

function stageActionOf(stage: Stage): (typeof TICKET_ACTION_VALUES)[number] | undefined {
  return 'action' in stage ? stage.action : undefined;
}

function actorWire(actor: Ticket['mandate']['actor']) {
  return {
    source: actor.source,
    id: actor.id,
    ...(actor.name === undefined ? {} : { name: actor.name }),
  };
}

function mandateWire(mandate: Ticket['mandate']) {
  return {
    id: mandate.id,
    policy_version: mandate.policyVersion,
    scope: mandate.scope,
    strength: mandate.strength,
    rules: [...mandate.rules],
    actor: actorWire(mandate.actor),
    source: mandate.source,
    basis: {
      via: mandate.basis.via,
      ...(mandate.basis.scope === undefined ? {} : { scope: mandate.basis.scope }),
      ...(mandate.basis.row === undefined ? {} : { row: mandate.basis.row }),
      ...(mandate.basis.cell === undefined ? {} : { cell: mandate.basis.cell }),
      ...(mandate.basis.sender === undefined ? {} : { sender: mandate.basis.sender }),
      ...(mandate.basis.addressed === undefined ? {} : { addressed: mandate.basis.addressed }),
      ...(mandate.basis.observation === undefined
        ? {}
        : { observation: { mode: mandate.basis.observation.mode } }),
    },
  };
}

function ticketWire(view: SuperAgentTicketView) {
  const ticket = view.ticket;
  const action = stageActionOf(view.stage);
  return {
    id: ticket.id,
    title: ticket.title,
    scope: ticket.scope,
    ...(ticket.spaceId === undefined ? {} : { space_id: ticket.spaceId }),
    stage: view.stage.stage,
    ...(action === undefined ? {} : { action }),
    created_at: ticket.createdAt,
    updated_at: ticket.updatedAt,
    mandate: mandateWire(ticket.mandate),
    ...(ticket.assignment === undefined
      ? {}
      : {
          assignment: {
            id: ticket.assignment.id,
            worker_session_id: ticket.assignment.workerSessionId,
            state: ticket.assignment.state,
            ...(ticket.assignment.startedAt === undefined
              ? {}
              : { started_at: ticket.assignment.startedAt }),
            ...(ticket.assignment.endedAt === undefined
              ? {}
              : { ended_at: ticket.assignment.endedAt }),
          },
        }),
    ...(ticket.latestReport === undefined
      ? {}
      : {
          latest_report: {
            state: ticket.latestReport.state,
            summary: ticket.latestReport.summary,
            ...(ticket.latestReport.question === undefined
              ? {}
              : { question: ticket.latestReport.question }),
            at: ticket.latestReport.at,
            ...(ticket.latestReport.pullRequest === undefined
              ? {}
              : { pull_request: ticket.latestReport.pullRequest }),
          },
        }),
    ...(ticket.pullRequest === undefined ? {} : { pull_request: ticket.pullRequest }),
    ...(ticket.attention === undefined
      ? {}
      : {
          attention: {
            id: ticket.attention.id,
            question: ticket.attention.question,
            since: ticket.attention.since,
            status: ticket.attention.status,
            ...(ticket.attention.answer === undefined ? {} : { answer: ticket.attention.answer }),
            ...(ticket.attention.expiresAt === undefined
              ? {}
              : { expires_at: ticket.attention.expiresAt }),
          },
        }),
    ...(ticket.deliveryError === undefined ? {} : { delivery_error: ticket.deliveryError }),
    ...(ticket.lastHumanInputAt === undefined
      ? {}
      : { last_human_input_at: ticket.lastHumanInputAt }),
    ...(ticket.ended === undefined
      ? {}
      : { ended: { at: ticket.ended.at, outcome: ticket.ended.outcome, reason: ticket.ended.reason } }),
    subscriptions: [...ticket.subscriptions],
  };
}

function spaceWire(space: SuperAgentSpaceView['space']) {
  return {
    id: space.id,
    name: space.name,
    ...(space.goal === undefined ? {} : { goal: space.goal }),
    ...(space.projects === undefined ? {} : { projects: [...space.projects] }),
    ...(space.context === undefined ? {} : { context: space.context }),
    ...(space.contextRevision === undefined
      ? {}
      : { context_revision: space.contextRevision }),
    created_at: space.createdAt,
    updated_at: space.updatedAt,
  };
}

function spaceViewWire(view: SuperAgentSpaceView) {
  return {
    space: spaceWire(view.space),
    counts: { open: view.counts.open, ended: view.counts.ended },
  };
}

function sourceWire(source: SuperAgentSourceView) {
  return {
    id: source.id,
    kind: source.kind,
    enabled: source.enabled,
    failures: source.failures,
    ...(source.lastPolledAt === undefined ? {} : { last_polled_at: source.lastPolledAt }),
    ...(source.lastError === undefined ? {} : { last_error: source.lastError }),
    ...(source.cursor === undefined ? {} : { cursor: { ...source.cursor } }),
  };
}

function statusWire(status: SuperAgentServiceStatus) {
  return {
    workspace_id: status.workspaceId,
    started: status.started,
    paused: status.paused,
    policy_version: status.policyVersion,
    accept_mode: status.acceptMode,
    setup: {
      ready: status.setup.ready,
      problems: status.setup.problems.map((problem) => ({
        code: problem.code,
        detail: problem.detail,
        setting: problem.setting,
      })),
    },
    tickets: {
      open: status.tickets.open,
      ended: status.tickets.ended,
      attention: status.tickets.attention,
      review: status.tickets.review,
      working: status.tickets.working,
      idle: status.tickets.idle,
    },
    evaluations: status.evaluations,
    effects: status.effects,
    sources: status.sources,
    health: { ok: status.health.ok, errors: status.health.errors },
    last_event_seq: status.lastEventSeq,
    updated_at: status.updatedAt,
    ...(status.lastError === undefined ? {} : { last_error: status.lastError }),
  };
}

function healthWire(report: SuperAgentHealthReport) {
  return {
    ok: report.ok,
    entries: report.entries.map((entry) => ({
      key: entry.key,
      state: entry.state,
      detail: entry.detail,
      at: entry.at,
    })),
  };
}

function pollWire(summary: SuperAgentPollSummary) {
  return {
    source_id: summary.sourceId,
    outcome: summary.outcome,
    triggers: summary.triggers,
    issues: summary.issues,
    failures: summary.failures,
    ...(summary.error === undefined ? {} : { error: summary.error }),
  };
}

export const SUPERAGENT_SNAPSHOT_EVENT = 'superagent.snapshot';
export const SUPERAGENT_SNAPSHOT_INTERVAL_MS = 1_000;
export const SUPERAGENT_SNAPSHOT_TICKET_LIMIT = 100;

type SnapshotStatusWire = ReturnType<typeof statusWire>;
type SnapshotHealthWire = ReturnType<typeof healthWire>;
type SnapshotSourceState = 'ready' | 'error' | 'disabled';
type SnapshotTicketAction = (typeof TICKET_ACTION_VALUES)[number];

export interface SuperAgentSnapshotTicket {
  readonly id: string;
  readonly title: string;
  readonly stage: Stage['stage'];
  readonly action?: SnapshotTicketAction;
  readonly worker_session_id?: string;
  readonly attention_id?: string;
  readonly attention_question?: string;
}

export interface SuperAgentSnapshotSource {
  readonly id: string;
  readonly state: SnapshotSourceState;
  readonly failures: number;
}

export interface SuperAgentSnapshotPayload {
  readonly generated_at: number;
  readonly status: SnapshotStatusWire;
  readonly policy: {
    readonly version: string;
    readonly accept_mode: SuperAgentStatus['acceptMode'];
  };
  readonly tickets: readonly SuperAgentSnapshotTicket[];
  readonly sources: readonly SuperAgentSnapshotSource[];
  readonly health: SnapshotHealthWire;
}

export interface SuperAgentSnapshotReader {
  status(): SuperAgentServiceStatus;
  tickets(): readonly SuperAgentTicketView[];
  sources(): readonly SuperAgentSourceView[];
  health(): SuperAgentHealthReport;
}

function snapshotTicketOf(view: SuperAgentTicketView): SuperAgentSnapshotTicket {
  const ticket = view.ticket;
  const action = stageActionOf(view.stage);
  const attention = ticket.attention;
  return {
    id: ticket.id,
    title: ticket.title,
    stage: view.stage.stage,
    ...(action === undefined ? {} : { action }),
    ...(ticket.assignment === undefined
      ? {}
      : { worker_session_id: ticket.assignment.workerSessionId }),
    ...(attention === undefined || attention.status !== 'pending'
      ? {}
      : { attention_id: attention.id, attention_question: attention.question }),
  };
}

function snapshotSourceOf(source: SuperAgentSourceView): SuperAgentSnapshotSource {
  return {
    id: source.id,
    state: !source.enabled ? 'disabled' : source.lastError === undefined ? 'ready' : 'error',
    failures: source.failures,
  };
}

export function superAgentSnapshotPayload(
  reader: SuperAgentSnapshotReader,
  generatedAt: number,
): SuperAgentSnapshotPayload {
  const status = reader.status();
  return {
    generated_at: generatedAt,
    status: statusWire(status),
    policy: { version: status.policyVersion, accept_mode: status.acceptMode },
    tickets: reader
      .tickets()
      .filter((view) => view.stage.stage !== 'ended')
      .slice(0, SUPERAGENT_SNAPSHOT_TICKET_LIMIT)
      .map(snapshotTicketOf),
    sources: reader.sources().map(snapshotSourceOf),
    health: healthWire(reader.health()),
  };
}

export function formatSuperAgentSnapshotEvent(payload: SuperAgentSnapshotPayload): string {
  return `event: ${SUPERAGENT_SNAPSHOT_EVENT}\ndata: ${JSON.stringify(payload)}\n\n`;
}

const SUPERAGENT_EVENTS_ERROR_JSON_SCHEMA = {
  oneOf: [
    openApiDocumentJsonSchema(
      buildErrorEnvelopeSchema(ErrorCode.SUPERAGENT_UNAVAILABLE),
      'output',
    ),
    openApiDocumentJsonSchema(buildErrorEnvelopeSchema(ErrorCode.INTERNAL_ERROR), 'output'),
  ],
};

type SnapshotEvaluation =
  ReturnType<ISuperAgentService['runtime']['snapshot']>['evaluations'][string];

type EvaluationDecision = NonNullable<SnapshotEvaluation['decision']>;
type EvaluationDecisionFilter = (typeof EVALUATION_DECISION_FILTER_VALUES)[number];

function evaluationDecisionWire(decision: EvaluationDecision) {
  const base = { kind: decision.kind, reason: decision.reason };
  if (decision.kind === 'accept') {
    return { ...base, title: decision.title, scope: decision.scope, rules: [...decision.rules] };
  }
  if (decision.kind === 'ignore') {
    return {
      ...base,
      ...(decision.wouldAccept === undefined ? {} : { would_accept: decision.wouldAccept }),
    };
  }
  return base;
}

function evaluationWire(evaluation: SnapshotEvaluation) {
  return {
    id: evaluation.id,
    thread_key: evaluation.threadKey,
    trigger_ids: [...evaluation.triggerIds],
    state: evaluation.state,
    ...(evaluation.decision === undefined
      ? {}
      : { decision: evaluationDecisionWire(evaluation.decision) }),
  };
}

function evaluationMatches(
  evaluation: SnapshotEvaluation,
  filter: EvaluationDecisionFilter,
): boolean {
  if (filter === 'all') return true;
  const decision = evaluation.decision;
  if (filter === 'would_accept') {
    return decision?.kind === 'ignore' && decision.wouldAccept === true;
  }
  return decision?.kind === filter;
}

type PolicyWire = z.infer<typeof policySchema>;
type AdmissionRowWire = PolicyWire['sources'][string]['admission'][string];
type AdmissionRow = {
  listedUnaddressed?: 'ignore' | 'inferred';
  unlistedAddressed?: (typeof ADMISSION_VALUES)[number];
  unlistedUnaddressed?: 'ignore' | 'inferred';
};

function admissionToWire(cell: AdmissionRow): AdmissionRowWire {
  return {
    ...(cell.listedUnaddressed === undefined ? {} : { listed_unaddressed: cell.listedUnaddressed }),
    ...(cell.unlistedAddressed === undefined
      ? {}
      : { unlisted_addressed: cell.unlistedAddressed }),
    ...(cell.unlistedUnaddressed === undefined
      ? {}
      : { unlisted_unaddressed: cell.unlistedUnaddressed }),
  };
}

function admissionFromWire(cell: AdmissionRowWire): AdmissionRow {
  return {
    ...(cell.listed_unaddressed === undefined
      ? {}
      : { listedUnaddressed: cell.listed_unaddressed }),
    ...(cell.unlisted_addressed === undefined
      ? {}
      : { unlistedAddressed: cell.unlisted_addressed }),
    ...(cell.unlisted_unaddressed === undefined
      ? {}
      : { unlistedUnaddressed: cell.unlisted_unaddressed }),
  };
}

function sourcePoliciesToWire(policy: EnginePolicy): PolicyWire['sources'] {
  const sources: PolicyWire['sources'] = {};
  for (const [id, source] of Object.entries(policy.sources)) {
    const admission: PolicyWire['sources'][string]['admission'] = {};
    for (const [row, cell] of Object.entries(source.admission)) {
      admission[row] = admissionToWire(cell);
    }
    sources[id] = {
      allowed: source.allowed.map(actorWire),
      bots: source.bots.map(actorWire),
      admission,
    };
  }
  return sources;
}

function policyToWire(policy: EnginePolicy): PolicyWire {
  return {
    version: policy.version,
    accept_mode: policy.acceptMode,
    rules: policy.rules.map((rule) => ({
      id: rule.id,
      name: rule.name,
      enabled: rule.enabled,
      instruction: rule.instruction,
    })),
    sources: sourcePoliciesToWire(policy),
  };
}

function wireToPolicy(wire: PolicyWire): EnginePolicy {
  const sources: Record<
    string,
    {
      allowed: Ticket['mandate']['actor'][];
      bots: Ticket['mandate']['actor'][];
      admission: Record<string, AdmissionRow>;
    }
  > = {};
  for (const [id, source] of Object.entries(wire.sources)) {
    const admission: Record<string, AdmissionRow> = {};
    for (const [row, cell] of Object.entries(source.admission)) {
      admission[row] = admissionFromWire(cell);
    }
    sources[id] = { allowed: source.allowed, bots: source.bots, admission };
  }
  return {
    version: wire.version,
    acceptMode: wire.accept_mode,
    rules: wire.rules,
    sources,
  };
}

type TicketAction = 'stop' | 'retry' | 'resume' | 'answer';

type TicketActionExtra = {
  readonly service: ISuperAgentService;
  readonly requestId: string;
  readonly reply: { send(payload: unknown): unknown };
};

function ticketActionBody<T extends z.ZodTypeAny>(schema: T, body: unknown): z.infer<T> {
  return schema.parse(body);
}

function ticketNotFound(ctx: TicketActionExtra & { readonly id: string }): void {
  ctx.reply.send(
    errEnvelope(
      ErrorCode.SUPERAGENT_TICKET_NOT_FOUND,
      `superagent ticket ${ctx.id} does not exist`,
      ctx.requestId,
    ),
  );
}

const ticketActions: ActionTable<TicketAction, TicketActionExtra> = {
  stop: {
    body: stopTicketRequestSchema,
    handle: async (ctx) => {
      if (ctx.service.ticket(ctx.id) === undefined) {
        ticketNotFound(ctx);
        return;
      }
      const body = ticketActionBody(stopTicketRequestSchema, ctx.body);
      const applied = await ctx.service.stopTicket(ctx.id, body.reason);
      ctx.reply.send(okEnvelope({ applied }, ctx.requestId));
    },
  },
  retry: {
    body: retryTicketRequestSchema,
    handle: async (ctx) => {
      if (ctx.service.ticket(ctx.id) === undefined) {
        ticketNotFound(ctx);
        return;
      }
      const applied = await ctx.service.retryTicket(ctx.id);
      ctx.reply.send(okEnvelope({ applied }, ctx.requestId));
    },
  },
  resume: {
    body: resumeTicketRequestSchema,
    handle: async (ctx) => {
      if (ctx.service.ticket(ctx.id) === undefined) {
        ticketNotFound(ctx);
        return;
      }
      const applied = await ctx.service.resumeTicket(ctx.id);
      ctx.reply.send(okEnvelope({ applied }, ctx.requestId));
    },
  },
  answer: {
    body: answerTicketRequestSchema,
    handle: async (ctx) => {
      if (ctx.service.ticket(ctx.id) === undefined) {
        ticketNotFound(ctx);
        return;
      }
      const body = ticketActionBody(answerTicketRequestSchema, ctx.body);
      const applied = await ctx.service.answerAttention(ctx.id, body.answer, body.attention_id);
      ctx.reply.send(okEnvelope({ applied }, ctx.requestId));
    },
  },
};

export function registerSuperAgentRoutes(
  app: SuperAgentRouteHost,
  options: SuperAgentRouteOptions,
): void {
  const serviceFor = (
    req: { id: string },
    reply: { send(payload: unknown): unknown },
  ): ISuperAgentService | undefined => {
    let service: ISuperAgentService | undefined;
    try {
      service = options.resolveService();
    } catch {
      service = undefined;
    }
    if (service === undefined) {
      reply.send(
        errEnvelope(
          ErrorCode.SUPERAGENT_UNAVAILABLE,
          'superagent is not enabled; start the server with the superagent experimental flag',
          req.id,
        ),
      );
    }
    return service;
  };

  const failed = (
    req: { id: string },
    reply: { send(payload: unknown): unknown },
    error: unknown,
  ): void => {
    reply.send(errEnvelope(ErrorCode.INTERNAL_ERROR, describeSuperAgentError(error), req.id));
  };

  const ensureRuntimeStarted = async (
    req: { id: string },
    reply: { send(payload: unknown): unknown },
    service: ISuperAgentService,
  ): Promise<boolean> => {
    try {
      await service.ensureStarted();
      return true;
    } catch (error) {
      failed(req, reply, error);
      return false;
    }
  };

  const missingTicket = (
    req: { id: string },
    reply: { send(payload: unknown): unknown },
    ticketId: string,
  ): void => {
    reply.send(
      errEnvelope(
        ErrorCode.SUPERAGENT_TICKET_NOT_FOUND,
        `superagent ticket ${ticketId} does not exist`,
        req.id,
      ),
    );
  };

  const statusRoute = defineRoute(
    {
      method: 'GET',
      path: '/superagent/status',
      success: { data: statusSchema },
      errors: {
        [ErrorCode.SUPERAGENT_UNAVAILABLE]: {},
        [ErrorCode.INTERNAL_ERROR]: {},
      },
      description: 'Report the superagent runtime status and ticket counts',
      tags: ['superagent'],
      operationId: 'getSuperAgentStatus',
    },
    async (req, reply) => {
      const service = serviceFor(req, reply);
      if (service === undefined) return;
      await service.ensureStarted().catch(() => undefined);
      try {
        reply.send(okEnvelope(statusWire(service.status()), req.id));
      } catch (error) {
        failed(req, reply, error);
      }
    },
  );
  app.get(
    statusRoute.path,
    statusRoute.options,
    statusRoute.handler as Parameters<SuperAgentRouteHost['get']>[2],
  );

  const eventsRoute = defineRoute(
    {
      method: 'GET',
      path: '/superagent/events',
      rawResponse: {
        200: {
          description:
            `Server-Sent Events stream of \`${SUPERAGENT_SNAPSHOT_EVENT}\` frames, one immediately and then once per second, or the standard JSON error envelope when SuperAgent is disabled or the stream cannot start`,
          headers: {
            'cache-control': { type: 'string' },
            connection: { type: 'string' },
          },
          content: {
            'text/event-stream': { schema: { type: 'string' } },
            'application/json': { schema: SUPERAGENT_EVENTS_ERROR_JSON_SCHEMA },
          },
        },
      },
      description:
        'Stream superagent status, open tickets, sources, health, and policy as Server-Sent Events',
      tags: ['superagent'],
      operationId: 'streamSuperAgentEvents',
    },
    async (req, reply) => {
      const service = serviceFor(req, reply);
      if (service === undefined) return;
      const response = reply as unknown as SuperAgentRouteReply;
      if (response.raw === undefined || response.hijack === undefined) {
        reply.send(
          errEnvelope(ErrorCode.INTERNAL_ERROR, 'streaming replies are unavailable', req.id),
        );
        return;
      }
      await service.ensureStarted().catch((error: unknown) => {
        requestLog(req)?.warn(
          { err: error },
          'superagent snapshot stream started before the runtime',
        );
      });

      const raw = response.raw;
      if (raw.destroyed) return;
      response.hijack();
      const corsHeaders: Record<string, string | number | readonly string[]> = {};
      for (const name of [
        'Access-Control-Allow-Origin',
        'Access-Control-Allow-Methods',
        'Access-Control-Allow-Headers',
        'Vary',
      ]) {
        const value = response.getHeader?.(name);
        if (value !== undefined) corsHeaders[name] = value;
      }
      raw.writeHead(200, {
        ...corsHeaders,
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });

      let timer: ReturnType<typeof setInterval> | undefined;
      let closed = false;
      const close = (): void => {
        if (closed) return;
        closed = true;
        if (timer !== undefined) clearInterval(timer);
        raw.off('close', close);
        raw.off('finish', close);
      };
      const writeSnapshot = (): void => {
        if (closed) return;
        if (raw.writableEnded || raw.destroyed) {
          close();
          return;
        }
        try {
          raw.write(
            formatSuperAgentSnapshotEvent(superAgentSnapshotPayload(service, Date.now())),
          );
        } catch (error) {
          requestLog(req)?.error({ err: error }, 'superagent snapshot stream failed');
          close();
          raw.destroy();
        }
      };

      raw.on('close', close);
      raw.on('finish', close);
      writeSnapshot();
      if (!closed) {
        timer = setInterval(
          writeSnapshot,
          options.snapshotIntervalMs ?? SUPERAGENT_SNAPSHOT_INTERVAL_MS,
        );
        timer.unref?.();
      }
    },
  );
  app.get(
    eventsRoute.path,
    eventsRoute.options,
    eventsRoute.handler as Parameters<SuperAgentRouteHost['get']>[2],
  );

  const healthRoute = defineRoute(
    {
      method: 'GET',
      path: '/superagent/health',
      success: { data: healthSchema },
      errors: {
        [ErrorCode.SUPERAGENT_UNAVAILABLE]: {},
        [ErrorCode.INTERNAL_ERROR]: {},
      },
      description: 'Report superagent health entries',
      tags: ['superagent'],
      operationId: 'getSuperAgentHealth',
    },
    async (req, reply) => {
      const service = serviceFor(req, reply);
      if (service === undefined) return;
      if (!(await ensureRuntimeStarted(req, reply, service))) return;
      try {
        reply.send(okEnvelope(healthWire(service.health()), req.id));
      } catch (error) {
        failed(req, reply, error);
      }
    },
  );
  app.get(
    healthRoute.path,
    healthRoute.options,
    healthRoute.handler as Parameters<SuperAgentRouteHost['get']>[2],
  );

  const listTicketsRoute = defineRoute(
    {
      method: 'GET',
      path: '/superagent/tickets',
      querystring: listTicketsQuerySchema,
      success: { data: z.object({ tickets: z.array(ticketSchema) }) },
      errors: {
        [ErrorCode.SUPERAGENT_UNAVAILABLE]: {},
        [ErrorCode.INTERNAL_ERROR]: {},
      },
      description: 'List superagent tickets, optionally filtered by stage or action',
      tags: ['superagent'],
      operationId: 'listSuperAgentTickets',
    },
    async (req, reply) => {
      const service = serviceFor(req, reply);
      if (service === undefined) return;
      if (!(await ensureRuntimeStarted(req, reply, service))) return;
      try {
        const { state, action, attention_only: attentionOnly, space_id: spaceId, limit } = req.query;
        const tickets = service.tickets({
          ...(state === undefined ? {} : { stage: state }),
          ...(action === undefined ? {} : { action }),
          ...(attentionOnly === true ? { attentionOnly: true } : {}),
          ...(spaceId === undefined ? {} : { spaceId }),
          ...(limit === undefined ? {} : { limit }),
        });
        reply.send(okEnvelope({ tickets: tickets.map(ticketWire) }, req.id));
      } catch (error) {
        failed(req, reply, error);
      }
    },
  );
  app.get(
    listTicketsRoute.path,
    listTicketsRoute.options,
    listTicketsRoute.handler as Parameters<SuperAgentRouteHost['get']>[2],
  );

  const listSpacesRoute = defineRoute(
    {
      method: 'GET',
      path: '/superagent/spaces',
      success: { data: z.object({ spaces: z.array(spaceViewSchema) }) },
      errors: {
        [ErrorCode.SUPERAGENT_UNAVAILABLE]: {},
        [ErrorCode.INTERNAL_ERROR]: {},
      },
      description: 'List superagent spaces with open and ended ticket counts',
      tags: ['superagent'],
      operationId: 'listSuperAgentSpaces',
    },
    async (req, reply) => {
      const service = serviceFor(req, reply);
      if (service === undefined) return;
      if (!(await ensureRuntimeStarted(req, reply, service))) return;
      try {
        reply.send(okEnvelope({ spaces: service.spaces().map(spaceViewWire) }, req.id));
      } catch (error) {
        failed(req, reply, error);
      }
    },
  );
  app.get(
    listSpacesRoute.path,
    listSpacesRoute.options,
    listSpacesRoute.handler as Parameters<SuperAgentRouteHost['get']>[2],
  );

  const refuseSpaceWrite = (
    req: { id: string },
    reply: { send(payload: unknown): unknown },
    reason: 'invalid' | 'duplicate' | 'unknown',
  ): void => {
    if (reason === 'unknown') {
      reply.send(
        errEnvelope(ErrorCode.SUPERAGENT_SPACE_NOT_FOUND, 'superagent space does not exist', req.id),
      );
      return;
    }
    reply.send(
      errEnvelope(
        ErrorCode.VALIDATION_FAILED,
        reason === 'duplicate'
          ? 'a superagent space with that name already exists'
          : 'the superagent space request is invalid',
        req.id,
      ),
    );
  };

  const createSpaceRoute = defineRoute(
    {
      method: 'POST',
      path: '/superagent/spaces',
      body: createSpaceRequestSchema,
      success: { data: z.object({ space: spaceSchema }) },
      errors: {
        [ErrorCode.SUPERAGENT_UNAVAILABLE]: {},
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.INTERNAL_ERROR]: {},
      },
      description: 'Create a superagent space',
      tags: ['superagent'],
      operationId: 'createSuperAgentSpace',
    },
    async (req, reply) => {
      const service = serviceFor(req, reply);
      if (service === undefined) return;
      if (!(await ensureRuntimeStarted(req, reply, service))) return;
      try {
        const result = await service.createSpace(req.body);
        if (result.status === 'refused') {
          refuseSpaceWrite(req, reply, result.reason);
          return;
        }
        reply.send(okEnvelope({ space: spaceWire(result.space) }, req.id));
      } catch (error) {
        failed(req, reply, error);
      }
    },
  );
  app.post(
    createSpaceRoute.path,
    createSpaceRoute.options,
    createSpaceRoute.handler as Parameters<SuperAgentRouteHost['post']>[2],
  );

  const updateSpaceRoute = defineRoute(
    {
      method: 'PATCH',
      path: '/superagent/spaces/{id}',
      params: z.object({ id: z.string().min(1) }).strict(),
      body: updateSpaceRequestSchema,
      success: { data: z.object({ space: spaceSchema }) },
      errors: {
        [ErrorCode.SUPERAGENT_UNAVAILABLE]: {},
        [ErrorCode.SUPERAGENT_SPACE_NOT_FOUND]: {},
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.INTERNAL_ERROR]: {},
      },
      description: 'Update a superagent space',
      tags: ['superagent'],
      operationId: 'updateSuperAgentSpace',
    },
    async (req, reply) => {
      const service = serviceFor(req, reply);
      if (service === undefined) return;
      if (!(await ensureRuntimeStarted(req, reply, service))) return;
      try {
        const result = await service.updateSpace(req.params.id, req.body);
        if (result.status === 'refused') {
          refuseSpaceWrite(req, reply, result.reason);
          return;
        }
        reply.send(okEnvelope({ space: spaceWire(result.space) }, req.id));
      } catch (error) {
        failed(req, reply, error);
      }
    },
  );
  app.patch(
    updateSpaceRoute.path,
    updateSpaceRoute.options,
    updateSpaceRoute.handler as Parameters<SuperAgentRouteHost['patch']>[2],
  );

  const writeSpaceContextRoute = defineRoute(
    {
      method: 'POST',
      path: '/superagent/spaces/{id}/context',
      params: z.object({ id: z.string().min(1) }).strict(),
      body: writeSpaceContextRequestSchema,
      success: {
        data: z.object({ context: z.string().optional(), revision: z.string() }),
      },
      errors: {
        [ErrorCode.SUPERAGENT_UNAVAILABLE]: {},
        [ErrorCode.SUPERAGENT_SPACE_NOT_FOUND]: {},
        [ErrorCode.SUPERAGENT_SPACE_REVISION]: {},
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.INTERNAL_ERROR]: {},
      },
      description: 'Write a superagent space context with its expected revision',
      tags: ['superagent'],
      operationId: 'writeSuperAgentSpaceContext',
    },
    async (req, reply) => {
      const service = serviceFor(req, reply);
      if (service === undefined) return;
      if (!(await ensureRuntimeStarted(req, reply, service))) return;
      try {
        const result = await service.writeSpaceContext(
          req.params.id,
          req.body.context,
          req.body.revision,
        );
        if (result.status === 'refused') {
          if (result.reason === 'revision') {
            reply.send(
              errEnvelope(
                ErrorCode.SUPERAGENT_SPACE_REVISION,
                'the space context revision changed; read the context again',
                req.id,
              ),
            );
            return;
          }
          refuseSpaceWrite(req, reply, result.reason);
          return;
        }
        reply.send(
          okEnvelope(
            {
              ...(result.context === undefined ? {} : { context: result.context }),
              revision: result.revision,
            },
            req.id,
          ),
        );
      } catch (error) {
        failed(req, reply, error);
      }
    },
  );
  app.post(
    writeSpaceContextRoute.path,
    writeSpaceContextRoute.options,
    writeSpaceContextRoute.handler as Parameters<SuperAgentRouteHost['post']>[2],
  );

  const getTicketRoute = defineRoute(
    {
      method: 'GET',
      path: '/superagent/tickets/{id}',
      params: z.object({ id: z.string().min(1) }).strict(),
      success: { data: z.object({ ticket: ticketSchema }) },
      errors: {
        [ErrorCode.SUPERAGENT_UNAVAILABLE]: {},
        [ErrorCode.SUPERAGENT_TICKET_NOT_FOUND]: {},
        [ErrorCode.INTERNAL_ERROR]: {},
      },
      description: 'Read one superagent ticket with its current stage',
      tags: ['superagent'],
      operationId: 'getSuperAgentTicket',
    },
    async (req, reply) => {
      const service = serviceFor(req, reply);
      if (service === undefined) return;
      if (!(await ensureRuntimeStarted(req, reply, service))) return;
      try {
        const view = service.ticket(req.params.id);
        if (view === undefined) {
          missingTicket(req, reply, req.params.id);
          return;
        }
        reply.send(okEnvelope({ ticket: ticketWire(view) }, req.id));
      } catch (error) {
        failed(req, reply, error);
      }
    },
  );
  app.get(
    getTicketRoute.path,
    getTicketRoute.options,
    getTicketRoute.handler as Parameters<SuperAgentRouteHost['get']>[2],
  );

  const ticketActionRoute = defineRoute(
    {
      method: 'POST',
      path: '/superagent/tickets/{tail}',
      params: ticketTailParamsSchema,
      body: ticketActionRequestSchema,
      success: { data: z.object({ applied: z.boolean() }) },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.SUPERAGENT_UNAVAILABLE]: {},
        [ErrorCode.SUPERAGENT_TICKET_NOT_FOUND]: {},
        [ErrorCode.INTERNAL_ERROR]: {},
      },
      description:
        'Run a ticket action: stop, retry, resume, or answer the pending attention',
      tags: ['superagent'],
      operationId: 'runSuperAgentTicketAction',
    },
    async (req, reply) => {
      const service = serviceFor(req, reply);
      if (service === undefined) return;
      if (!(await ensureRuntimeStarted(req, reply, service))) return;
      try {
        const dispatched = await dispatchAction({
          tail: req.params.tail,
          actions: ticketActions,
          resourceLabel: 'ticket',
          extra: { service, requestId: req.id, reply },
          body: req.body,
          onUnsupported: (message) => {
            reply.send(errEnvelope(ErrorCode.VALIDATION_FAILED, message, req.id));
          },
        });
        if (!dispatched) return;
      } catch (error) {
        if (isError2(error) && error.code === ErrorCodes.VALIDATION_FAILED) {
          reply.send(errEnvelope(ErrorCode.VALIDATION_FAILED, error.message, req.id));
          return;
        }
        failed(req, reply, error);
      }
    },
  );
  app.post(
    ticketActionRoute.path,
    ticketActionRoute.options,
    ticketActionRoute.handler as Parameters<SuperAgentRouteHost['post']>[2],
  );

  const getPolicyRoute = defineRoute(
    {
      method: 'GET',
      path: '/superagent/policy',
      success: { data: z.object({ policy: policySchema }) },
      errors: {
        [ErrorCode.SUPERAGENT_UNAVAILABLE]: {},
        [ErrorCode.INTERNAL_ERROR]: {},
      },
      description: 'Read the superagent admission policy',
      tags: ['superagent'],
      operationId: 'getSuperAgentPolicy',
    },
    async (req, reply) => {
      const service = serviceFor(req, reply);
      if (service === undefined) return;
      if (!(await ensureRuntimeStarted(req, reply, service))) return;
      try {
        reply.send(okEnvelope({ policy: policyToWire(service.policy()) }, req.id));
      } catch (error) {
        failed(req, reply, error);
      }
    },
  );
  app.get(
    getPolicyRoute.path,
    getPolicyRoute.options,
    getPolicyRoute.handler as Parameters<SuperAgentRouteHost['get']>[2],
  );

  const patchPolicyRoute = defineRoute(
    {
      method: 'PATCH',
      path: '/superagent/policy',
      body: patchPolicyRequestSchema,
      success: {
        data: z.object({
          policy: policySchema,
          version: z.string(),
          affected: z.array(z.string()),
          evaluations: z.number().int(),
        }),
      },
      errors: {
        [ErrorCode.SUPERAGENT_UNAVAILABLE]: {},
        [ErrorCode.INTERNAL_ERROR]: {},
      },
      description: 'Replace the accept mode, rules, or per-source policy of the superagent policy',
      tags: ['superagent'],
      operationId: 'patchSuperAgentPolicy',
    },
    async (req, reply) => {
      const service = serviceFor(req, reply);
      if (service === undefined) return;
      if (!(await ensureRuntimeStarted(req, reply, service))) return;
      try {
        const current = policyToWire(service.policy());
        const policy = wireToPolicy({
          version: current.version,
          accept_mode: req.body.accept_mode ?? current.accept_mode,
          rules: req.body.rules ?? current.rules,
          sources: req.body.sources ?? current.sources,
        });
        const change = await service.updatePolicy(policy);
        reply.send(
          okEnvelope(
            {
              policy: policyToWire(service.policy()),
              version: change.version,
              affected: [...change.affected],
              evaluations: change.evaluations,
            },
            req.id,
          ),
        );
      } catch (error) {
        failed(req, reply, error);
      }
    },
  );
  app.patch(
    patchPolicyRoute.path,
    patchPolicyRoute.options,
    patchPolicyRoute.handler as Parameters<SuperAgentRouteHost['patch']>[2],
  );

  const resetPolicyRoute = defineRoute(
    {
      method: 'POST',
      path: '/superagent/policy::reset',
      success: {
        data: z.object({
          policy: policySchema,
          version: z.string(),
          affected: z.array(z.string()),
          evaluations: z.number().int(),
        }),
      },
      errors: {
        [ErrorCode.SUPERAGENT_UNAVAILABLE]: {},
        [ErrorCode.INTERNAL_ERROR]: {},
      },
      description:
        'Reset the superagent policy to the values from the config file, discarding changes made through PATCH',
      tags: ['superagent'],
      operationId: 'resetSuperAgentPolicy',
    },
    async (req, reply) => {
      const service = serviceFor(req, reply);
      if (service === undefined) return;
      if (!(await ensureRuntimeStarted(req, reply, service))) return;
      try {
        const change = await service.resetPolicy();
        reply.send(
          okEnvelope(
            {
              policy: policyToWire(service.policy()),
              version: change.version,
              affected: [...change.affected],
              evaluations: change.evaluations,
            },
            req.id,
          ),
        );
      } catch (error) {
        failed(req, reply, error);
      }
    },
  );
  app.post(
    resetPolicyRoute.path,
    resetPolicyRoute.options,
    resetPolicyRoute.handler as Parameters<SuperAgentRouteHost['post']>[2],
  );

  const listEvaluationsRoute = defineRoute(
    {
      method: 'GET',
      path: '/superagent/evaluations',
      querystring: listEvaluationsQuerySchema,
      success: { data: z.object({ evaluations: z.array(evaluationSchema) }) },
      errors: {
        [ErrorCode.SUPERAGENT_UNAVAILABLE]: {},
        [ErrorCode.INTERNAL_ERROR]: {},
      },
      description:
        'List recent superagent evaluations, optionally only the decisions that would have been accepted',
      tags: ['superagent'],
      operationId: 'listSuperAgentEvaluations',
    },
    async (req, reply) => {
      const service = serviceFor(req, reply);
      if (service === undefined) return;
      if (!(await ensureRuntimeStarted(req, reply, service))) return;
      try {
        const { decision = 'all', limit = 20 } = req.query;
        const evaluations = Object.values(service.runtime.snapshot().evaluations)
          .filter((evaluation) => evaluationMatches(evaluation, decision))
          .slice(-limit)
          .toReversed()
          .map(evaluationWire);
        reply.send(okEnvelope({ evaluations }, req.id));
      } catch (error) {
        failed(req, reply, error);
      }
    },
  );
  app.get(
    listEvaluationsRoute.path,
    listEvaluationsRoute.options,
    listEvaluationsRoute.handler as Parameters<SuperAgentRouteHost['get']>[2],
  );

  const pauseRoute = defineRoute(
    {
      method: 'POST',
      path: '/superagent/pause',
      success: { data: z.object({ paused: z.boolean() }) },
      errors: {
        [ErrorCode.SUPERAGENT_UNAVAILABLE]: {},
        [ErrorCode.INTERNAL_ERROR]: {},
      },
      description: 'Pause superagent dispatch and new evaluations',
      tags: ['superagent'],
      operationId: 'pauseSuperAgent',
    },
    async (req, reply) => {
      const service = serviceFor(req, reply);
      if (service === undefined) return;
      if (!(await ensureRuntimeStarted(req, reply, service))) return;
      try {
        await service.pause();
        reply.send(okEnvelope({ paused: true }, req.id));
      } catch (error) {
        failed(req, reply, error);
      }
    },
  );
  app.post(
    pauseRoute.path,
    pauseRoute.options,
    pauseRoute.handler as Parameters<SuperAgentRouteHost['post']>[2],
  );

  const resumeRoute = defineRoute(
    {
      method: 'POST',
      path: '/superagent/resume',
      success: { data: z.object({ paused: z.boolean() }) },
      errors: {
        [ErrorCode.SUPERAGENT_UNAVAILABLE]: {},
        [ErrorCode.INTERNAL_ERROR]: {},
      },
      description: 'Resume superagent dispatch and evaluations',
      tags: ['superagent'],
      operationId: 'resumeSuperAgent',
    },
    async (req, reply) => {
      const service = serviceFor(req, reply);
      if (service === undefined) return;
      if (!(await ensureRuntimeStarted(req, reply, service))) return;
      try {
        await service.resume();
        reply.send(okEnvelope({ paused: false }, req.id));
      } catch (error) {
        failed(req, reply, error);
      }
    },
  );
  app.post(
    resumeRoute.path,
    resumeRoute.options,
    resumeRoute.handler as Parameters<SuperAgentRouteHost['post']>[2],
  );

  const sourcesRoute = defineRoute(
    {
      method: 'GET',
      path: '/superagent/sources',
      success: { data: z.object({ sources: z.array(sourceSchema) }) },
      errors: {
        [ErrorCode.SUPERAGENT_UNAVAILABLE]: {},
        [ErrorCode.INTERNAL_ERROR]: {},
      },
      description: 'List superagent event sources and their cursors',
      tags: ['superagent'],
      operationId: 'listSuperAgentSources',
    },
    async (req, reply) => {
      const service = serviceFor(req, reply);
      if (service === undefined) return;
      if (!(await ensureRuntimeStarted(req, reply, service))) return;
      try {
        reply.send(okEnvelope({ sources: service.sources().map(sourceWire) }, req.id));
      } catch (error) {
        failed(req, reply, error);
      }
    },
  );
  app.get(
    sourcesRoute.path,
    sourcesRoute.options,
    sourcesRoute.handler as Parameters<SuperAgentRouteHost['get']>[2],
  );

  const pollSourceRoute = defineRoute(
    {
      method: 'POST',
      path: '/superagent/sources/{tail}',
      params: sourceTailParamsSchema,
      success: { data: pollSummarySchema },
      errors: {
        [ErrorCode.VALIDATION_FAILED]: {},
        [ErrorCode.SUPERAGENT_UNAVAILABLE]: {},
        [ErrorCode.SUPERAGENT_SOURCE_NOT_FOUND]: {},
        [ErrorCode.INTERNAL_ERROR]: {},
      },
      description: 'Poll one superagent event source now',
      tags: ['superagent'],
      operationId: 'pollSuperAgentSource',
    },
    async (req, reply) => {
      const service = serviceFor(req, reply);
      if (service === undefined) return;
      if (!(await ensureRuntimeStarted(req, reply, service))) return;
      try {
        const parsed = parseActionSuffix({
          tail: req.params.tail,
          allowedActions: ['poll'] as const,
          resourceLabel: 'source',
        });
        if (parsed.kind !== 'action') {
          reply.send(
            errEnvelope(
              ErrorCode.VALIDATION_FAILED,
              parsed.kind === 'invalid' ? parsed.reason : 'unsupported action: poll',
              req.id,
            ),
          );
          return;
        }
        const summary = await service.pollSource(parsed.id);
        if (summary.outcome === 'unknown') {
          reply.send(
            errEnvelope(
              ErrorCode.SUPERAGENT_SOURCE_NOT_FOUND,
              `superagent source ${parsed.id} does not exist`,
              req.id,
            ),
          );
          return;
        }
        reply.send(okEnvelope(pollWire(summary), req.id));
      } catch (error) {
        failed(req, reply, error);
      }
    },
  );
  app.post(
    pollSourceRoute.path,
    pollSourceRoute.options,
    pollSourceRoute.handler as Parameters<SuperAgentRouteHost['post']>[2],
  );
}
