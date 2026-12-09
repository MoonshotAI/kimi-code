import { isAbsolute, relative, resolve } from 'node:path';

import type {
  ISuperAgentService,
  ServicesAccessor,
  SuperAgentHealthReport,
  SuperAgentServiceStatus,
  SuperAgentSourceView,
  SuperAgentSpaceView,
  SuperAgentTicketView,
} from '@moonshot-ai/agent-core-v2';
import type {
  ActorRef,
  AdmissionRow,
  Decision,
  Evaluation,
  Policy,
  SourcePolicy,
} from '@moonshot-ai/agent-core-v2/features/superAgent/core/model';

import { t } from '#/i18n';

import {
  createSuperAgentClient as createRestSuperAgentClient,
  SuperAgentApiError,
  type SuperAgentClient,
  type SuperAgentEvaluationDecisionWire,
  type SuperAgentEvaluationFilter,
  type SuperAgentEvaluationWire,
  type SuperAgentHealthWire,
  type SuperAgentPolicyAdmissionCellWire,
  type SuperAgentPolicyPatch,
  type SuperAgentPolicySourceWire,
  type SuperAgentPolicyWire,
  type SuperAgentSourceWire,
  type SuperAgentSpaceWire,
  type SuperAgentStatusWire,
  type SuperAgentTicketFilter,
  type SuperAgentTicketWire,
} from '../commands/superagent';
import { SUPERAGENT_IN_PROCESS_ORIGIN, SUPERAGENT_LOCKED_CODE } from '../constant/superagent';
import {
  openSuperAgentDaemon,
  type SuperAgentDaemonHandle,
  type SuperAgentDaemonOptions,
} from './superagent-daemon';

const DEFAULT_EVALUATION_LIMIT = 20;
const BLOCKED_RETRY_MS = 30_000;

function stageActionOf(stage: SuperAgentTicketView['stage']): string | undefined {
  return 'action' in stage ? stage.action : undefined;
}

function ticketWire(view: SuperAgentTicketView): SuperAgentTicketWire {
  const ticket = view.ticket;
  const action = stageActionOf(view.stage);
  return {
    id: ticket.id,
    title: ticket.title,
    scope: ticket.scope,
    ...(ticket.spaceId === undefined ? {} : { space_id: ticket.spaceId }),
    stage: view.stage.stage,
    ...(action === undefined ? {} : { action }),
    attention:
      ticket.attention === undefined
        ? undefined
        : {
            id: ticket.attention.id,
            question: ticket.attention.question,
            status: ticket.attention.status,
            ...(ticket.attention.expiresAt === undefined
              ? {}
              : { expires_at: ticket.attention.expiresAt }),
          },
    assignment:
      ticket.assignment === undefined
        ? undefined
        : { worker_session_id: ticket.assignment.workerSessionId },
    created_at: ticket.createdAt,
    updated_at: ticket.updatedAt,
    mandate: {
      id: ticket.mandate.id,
      policy_version: ticket.mandate.policyVersion,
      scope: ticket.mandate.scope,
      strength: ticket.mandate.strength,
      rules: [...ticket.mandate.rules],
      actor: {
        source: ticket.mandate.actor.source,
        id: ticket.mandate.actor.id,
        ...(ticket.mandate.actor.name === undefined
          ? {}
          : { name: ticket.mandate.actor.name }),
      },
      source: ticket.mandate.source,
      basis: { via: ticket.mandate.basis.via },
    },
    ...(ticket.latestReport === undefined
      ? {}
      : {
          latest_report: {
            state: ticket.latestReport.state,
            summary: ticket.latestReport.summary,
            at: ticket.latestReport.at,
            ...(ticket.latestReport.question === undefined
              ? {}
              : { question: ticket.latestReport.question }),
            ...(ticket.latestReport.pullRequest === undefined
              ? {}
              : { pull_request: { ...ticket.latestReport.pullRequest } }),
          },
        }),
    ...(ticket.pullRequest === undefined
      ? {}
      : { pull_request: { repo: ticket.pullRequest.repo, number: ticket.pullRequest.number } }),
    ...(ticket.deliveryError === undefined ? {} : { delivery_error: ticket.deliveryError }),
    ...(ticket.ended === undefined
      ? {}
      : {
          ended: {
            at: ticket.ended.at,
            outcome: ticket.ended.outcome,
            reason: ticket.ended.reason,
          },
        }),
  };
}

function statusWire(status: SuperAgentServiceStatus): SuperAgentStatusWire {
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
    health: { ok: status.health.ok, errors: status.health.errors },
  };
}

function spaceWire(view: SuperAgentSpaceView): SuperAgentSpaceWire {
  const space = view.space;
  return {
    id: space.id,
    name: space.name,
    ...(space.goal === undefined ? {} : { goal: space.goal }),
    ...(space.projects === undefined ? {} : { projects: [...space.projects] }),
    ...(space.context === undefined ? {} : { context: space.context }),
    ...(space.contextRevision === undefined
      ? {}
      : { context_revision: space.contextRevision }),
    open: view.counts.open,
    ended: view.counts.ended,
  };
}

function sourceWire(source: SuperAgentSourceView): SuperAgentSourceWire {
  return {
    id: source.id,
    kind: source.kind,
    enabled: source.enabled,
    failures: source.failures,
    last_error: source.lastError,
  };
}

function healthWire(report: SuperAgentHealthReport): SuperAgentHealthWire {
  return {
    ok: report.ok,
    entries: report.entries.map((entry) => ({
      key: entry.key,
      state: entry.state,
      detail: entry.detail,
    })),
  };
}

function actorWire(actor: ActorRef) {
  return { source: actor.source, id: actor.id, name: actor.name };
}

function admissionToWire(cell: AdmissionRow): SuperAgentPolicyAdmissionCellWire {
  return {
    listed_unaddressed: cell.listedUnaddressed,
    unlisted_addressed: cell.unlistedAddressed,
    unlisted_unaddressed: cell.unlistedUnaddressed,
  };
}

function admissionFromWire(cell: SuperAgentPolicyAdmissionCellWire): AdmissionRow {
  return {
    listedUnaddressed: cell.listed_unaddressed,
    unlistedAddressed: cell.unlisted_addressed,
    unlistedUnaddressed: cell.unlisted_unaddressed,
  };
}

function policyToWire(policy: Policy): SuperAgentPolicyWire {
  const sources: Record<string, SuperAgentPolicySourceWire> = {};
  for (const [id, source] of Object.entries(policy.sources)) {
    const admission: Record<string, SuperAgentPolicyAdmissionCellWire> = {};
    for (const [row, cell] of Object.entries(source.admission)) {
      admission[row] = admissionToWire(cell);
    }
    sources[id] = {
      allowed: source.allowed.map(actorWire),
      bots: source.bots.map(actorWire),
      admission,
    };
  }
  return {
    version: policy.version,
    accept_mode: policy.acceptMode,
    rules: policy.rules.map((rule) => ({
      id: rule.id,
      name: rule.name,
      enabled: rule.enabled,
      instruction: rule.instruction,
    })),
    sources,
  };
}

function policyFromPatch(current: Policy, patch: SuperAgentPolicyPatch): Policy {
  const base = policyToWire(current);
  const rules = patch.rules ?? base.rules;
  const sources: Record<string, SourcePolicy> = {};
  for (const [id, source] of Object.entries(patch.sources ?? base.sources)) {
    const admission: Record<string, AdmissionRow> = {};
    for (const [row, cell] of Object.entries(source.admission ?? {})) {
      admission[row] = admissionFromWire(cell);
    }
    sources[id] = {
      allowed: (source.allowed ?? []).map((actor) => ({
        source: actor.source,
        id: actor.id,
        name: actor.name,
      })),
      bots: (source.bots ?? []).map((actor) => ({
        source: actor.source,
        id: actor.id,
        name: actor.name,
      })),
      admission,
    };
  }
  return {
    version: current.version,
    acceptMode: (patch.accept_mode ?? base.accept_mode) as Policy['acceptMode'],
    rules: rules.map((rule) => ({
      id: rule.id,
      name: rule.name,
      enabled: rule.enabled,
      instruction: rule.instruction,
    })),
    sources,
  };
}

function evaluationDecisionWire(decision: Decision): SuperAgentEvaluationDecisionWire {
  if (decision.kind === 'accept') {
    return {
      kind: decision.kind,
      reason: decision.reason,
      title: decision.title,
      scope: decision.scope,
      rules: [...decision.rules],
    };
  }
  if (decision.kind === 'ignore') {
    return { kind: decision.kind, reason: decision.reason, would_accept: decision.wouldAccept };
  }
  return { kind: decision.kind, reason: decision.reason };
}

function evaluationWire(evaluation: Evaluation): SuperAgentEvaluationWire {
  return {
    id: evaluation.id,
    thread_key: evaluation.threadKey,
    trigger_ids: [...evaluation.triggerIds],
    state: evaluation.state,
    decision:
      evaluation.decision === undefined ? undefined : evaluationDecisionWire(evaluation.decision),
  };
}

function evaluationMatches(
  evaluation: Evaluation,
  filter: NonNullable<SuperAgentEvaluationFilter['decision']>,
): boolean {
  if (filter === 'all') return true;
  const decision = evaluation.decision;
  if (filter === 'would_accept') {
    return decision?.kind === 'ignore' && decision.wouldAccept === true;
  }
  return decision?.kind === filter;
}

export function createInProcessSuperAgentClient(service: ISuperAgentService): SuperAgentClient {
  return {
    origin: SUPERAGENT_IN_PROCESS_ORIGIN,
    status: () => Promise.resolve(statusWire(service.status())),
    listTickets: (filter: SuperAgentTicketFilter = {}) =>
      Promise.resolve(
        service
          .tickets({
            ...(filter.state === undefined ? {} : { stage: filter.state }),
            ...(filter.action === undefined ? {} : { action: filter.action }),
            attentionOnly: filter.attentionOnly === true,
            ...(filter.limit === undefined ? {} : { limit: filter.limit }),
          })
          .map(ticketWire),
      ),
    listSpaces: () => Promise.resolve(service.spaces().map(spaceWire)),
    ticket: (ticketId) => {
      const view = service.ticket(ticketId);
      if (view === undefined) {
        return Promise.reject(
          new SuperAgentApiError(40424, t('tui.superagent.ticketNotFound', { id: ticketId })),
        );
      }
      return Promise.resolve(ticketWire(view));
    },
    listSources: () => Promise.resolve(service.sources().map(sourceWire)),
    pollSource: async (sourceId) => {
      const summary = await service.pollSource(sourceId);
      return {
        source_id: summary.sourceId,
        outcome: summary.outcome,
        triggers: summary.triggers,
        issues: summary.issues,
        failures: summary.failures,
        ...(summary.error === undefined ? {} : { error: summary.error }),
      };
    },
    health: () => Promise.resolve(healthWire(service.health())),
    policy: () => Promise.resolve(policyToWire(service.policy())),
    updatePolicy: async (patch) => {
      await service.updatePolicy(policyFromPatch(service.policy(), patch));
      return policyToWire(service.policy());
    },
    resetPolicy: async () => {
      await service.resetPolicy();
      return policyToWire(service.policy());
    },
    listEvaluations: (filter: SuperAgentEvaluationFilter = {}) => {
      const decision = filter.decision ?? 'all';
      const limit = filter.limit ?? DEFAULT_EVALUATION_LIMIT;
      return Promise.resolve(
        Object.values(service.runtime.snapshot().evaluations)
          .filter((evaluation) => evaluationMatches(evaluation, decision))
          .slice(-limit)
          .toReversed()
          .map(evaluationWire),
      );
    },
    stopTicket: (ticketId) => service.stopTicket(ticketId),
    retryTicket: (ticketId) => service.retryTicket(ticketId),
    resumeTicket: (ticketId) => service.resumeTicket(ticketId),
    answerTicket: (ticketId, answer, attentionId) =>
      service.answerAttention(ticketId, answer, attentionId),
    pause: () => service.pause(),
    resume: () => service.resume(),
  };
}

interface HarnessWithEngine {
  readonly engineAccessor?: ServicesAccessor;
}

export function engineAccessorOf(harness: unknown): ServicesAccessor | undefined {
  if (typeof harness !== 'object' || harness === null) return undefined;
  const accessor = (harness as HarnessWithEngine).engineAccessor;
  if (typeof accessor !== 'object' || accessor === null) return undefined;
  const get = (accessor as { get?: unknown }).get;
  return typeof get === 'function' ? (accessor as ServicesAccessor) : undefined;
}

function containsDir(root: string, dir: string): boolean {
  if (root.length === 0 || dir.length === 0) return false;
  const rel = relative(resolve(root), resolve(dir));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function errorCodeOf(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface SuperAgentRuntimeHostOptions {
  readonly harness: unknown;
  readonly workDir: () => string;
  readonly warmConfig: () => Promise<unknown>;
  readonly createRestClient?: () => Promise<SuperAgentClient>;
  readonly flagEnabled?: () => boolean;
  readonly openDaemon?: (
    options: SuperAgentDaemonOptions,
  ) => Promise<SuperAgentDaemonHandle | undefined>;
  readonly onProblem?: (message: string) => void;
}

function isTransportFailure(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && (error as { transport?: unknown }).transport === true
  );
}

function droppingDaemonClient(client: SuperAgentClient, drop: () => void): SuperAgentClient {
  return new Proxy(client, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver) as unknown;
      if (typeof value !== 'function') return value;
      return (...args: unknown[]): unknown => {
        const result = (value as (...callArgs: unknown[]) => unknown).apply(target, args);
        if (!(result instanceof Promise)) return result;
        return result.catch((error: unknown) => {
          if (isTransportFailure(error)) drop();
          throw error;
        });
      };
    },
  });
}

export class SuperAgentRuntimeHost {
  private readonly options: SuperAgentRuntimeHostOptions;
  private service: ISuperAgentService | undefined;
  private client: SuperAgentClient | undefined;
  private pending: Promise<SuperAgentClient | undefined> | undefined;
  private daemon: SuperAgentDaemonHandle | undefined;
  private daemonPending: Promise<SuperAgentDaemonHandle | undefined> | undefined;
  private blockedReason: string | undefined;
  private blockedAt = 0;
  private reason: string | undefined;
  private reported = false;
  private disposed = false;

  constructor(options: SuperAgentRuntimeHostOptions) {
    this.options = options;
  }

  async start(): Promise<void> {
    try {
      const daemon = await this.resolveDaemon();
      if (daemon !== undefined) return;
      await this.resolveInProcess();
    } catch (error) {
      this.reason = t('tui.superagent.inProcessStartFailed', { error: messageOf(error) });
      this.report(this.reason);
    }
  }

  async createClient(): Promise<SuperAgentClient> {
    const daemon = await this.resolveDaemon();
    if (daemon !== undefined) return daemon;
    const inProcess = await this.resolveInProcess();
    if (inProcess !== undefined) return inProcess;
    const createRest = this.options.createRestClient ?? createRestSuperAgentClient;
    try {
      return await createRest();
    } catch (error) {
      const reason = this.blockedReason ?? this.reason;
      if (reason === undefined) throw error;
      throw new Error(
        `${messageOf(error)}\n${t('tui.superagent.inProcessUnavailable', { reason })}`,
        { cause: error },
      );
    }
  }

  async stop(): Promise<void> {
    this.disposed = true;
    const daemon = this.daemon;
    this.daemon = undefined;
    this.daemonPending = undefined;
    if (daemon !== undefined) await daemon.close().catch(() => undefined);
    const service = this.service;
    this.service = undefined;
    this.client = undefined;
    this.pending = undefined;
    if (service !== undefined) await service.stop();
  }

  private async resolveDaemon(): Promise<SuperAgentClient | undefined> {
    if (this.daemon !== undefined) return this.daemonClient(this.daemon);
    if (this.disposed) return undefined;
    if (this.options.flagEnabled?.() !== true) return undefined;
    const open = this.options.openDaemon ?? openSuperAgentDaemon;
    const attempt = this.daemonPending ?? open({ workDir: this.options.workDir });
    this.daemonPending = attempt;
    const handle = await attempt
      .catch(() => undefined)
      .finally(() => {
        if (this.daemonPending === attempt) this.daemonPending = undefined;
      });
    if (handle === undefined) return undefined;
    if (this.disposed) {
      await handle.close().catch(() => undefined);
      return undefined;
    }
    this.daemon = handle;
    return this.daemonClient(handle);
  }

  private daemonClient(handle: SuperAgentDaemonHandle): SuperAgentClient {
    return droppingDaemonClient(handle.client, () => {
      if (this.daemon !== handle) return;
      this.daemon = undefined;
      void handle.close().catch(() => undefined);
    });
  }

  private resolveInProcess(): Promise<SuperAgentClient | undefined> {
    if (this.client !== undefined) return Promise.resolve(this.client);
    if (
      this.blockedReason !== undefined &&
      Date.now() - this.blockedAt < BLOCKED_RETRY_MS
    ) {
      return Promise.resolve(undefined);
    }
    const attempt = this.pending ?? this.startInProcess();
    this.pending = attempt;
    return attempt.finally(() => {
      if (this.pending === attempt) this.pending = undefined;
    });
  }

  private report(reason: string): void {
    if (this.reported) return;
    this.reported = true;
    this.options.onProblem?.(reason);
  }

  private async startInProcess(): Promise<SuperAgentClient | undefined> {
    if (this.disposed) return undefined;
    const accessor = engineAccessorOf(this.options.harness);
    if (accessor === undefined) {
      this.reason = t('tui.superagent.inProcessNoEngine');
      return undefined;
    }
    const { ISuperAgentService } = await import('@moonshot-ai/agent-core-v2/features/superAgent/execution/superAgentService').catch(() => ({ ISuperAgentService: undefined }));
    if (ISuperAgentService === undefined) {
      this.reason = t('tui.superagent.inProcessNoEngine');
      return undefined;
    }
    let service: ISuperAgentService;
    try {
      service = accessor.get(ISuperAgentService);
    } catch {
      this.reason =
        this.options.flagEnabled?.() === true
          ? t('tui.superagent.inProcessRestart')
          : t('tui.superagent.inProcessDisabled');
      return undefined;
    }
    try {
      await this.options.warmConfig();
    } catch (error) {
      this.reason = t('tui.superagent.inProcessStartFailed', { error: messageOf(error) });
      this.report(this.reason);
      return undefined;
    }
    let root: string;
    try {
      root = (await service.resolveWorkspace()).root;
    } catch (error) {
      this.reason = t('tui.superagent.inProcessStartFailed', { error: messageOf(error) });
      this.report(this.reason);
      return undefined;
    }
    if (!containsDir(root, this.options.workDir())) {
      this.reason = t('tui.superagent.inProcessWorkspaceMismatch', { root });
      this.report(this.reason);
      return undefined;
    }
    try {
      await service.start();
    } catch (error) {
      if (errorCodeOf(error) === SUPERAGENT_LOCKED_CODE) {
        this.blockedReason = t('tui.superagent.inProcessLocked');
        this.blockedAt = Date.now();
        this.report(this.blockedReason);
        return undefined;
      }
      this.reason = t('tui.superagent.inProcessStartFailed', { error: messageOf(error) });
      this.report(this.reason);
      return undefined;
    }
    if (this.disposed) {
      await service.stop();
      return undefined;
    }
    this.service = service;
    this.client = createInProcessSuperAgentClient(service);
    this.blockedReason = undefined;
    return this.client;
  }
}
