import { listLiveServerInstances } from '@moonshot-ai/kap-server';

import { t } from '#/i18n';
import { tryResolveServerToken } from '#/cli/sub/web/shared';
import { getDataDir } from '#/utils/paths';

import {
  SuperAgentPanelComponent,
  type SuperAgentHealthRow,
  type SuperAgentPanelProps,
  type SuperAgentPolicyRow,
  type SuperAgentPolicySourceRow,
  type SuperAgentSourceRow,
  type SuperAgentSpaceRow,
  type SuperAgentStatusRow,
  type SuperAgentTab,
  type SuperAgentTicketRow,
  type SuperAgentWouldAcceptRow,
} from '../components/dialogs/superagent-panel';
import { SUPERAGENT_IN_PROCESS_ORIGIN } from '../constant/superagent';
import { formatErrorMessage } from '../utils/event-payload';
import { beginScreenTakeover, endScreenTakeover } from '../utils/screen-takeover';
import type { SlashCommandHost } from './dispatch';

const API_PREFIX = '/api/v1/superagent';
const PROBE_TIMEOUT_MS = 5_000;
const PROBE_CANDIDATES = 2;
const REQUEST_TIMEOUT_MS = 10_000;

export interface SuperAgentSetupProblemWire {
  readonly code: string;
  readonly detail: string;
  readonly setting: string;
}

export interface SuperAgentStatusWire {
  readonly workspace_id: string;
  readonly started: boolean;
  readonly paused: boolean;
  readonly policy_version: string;
  readonly accept_mode: string;
  readonly setup: {
    readonly ready: boolean;
    readonly problems: readonly SuperAgentSetupProblemWire[];
  };
  readonly tickets: {
    readonly open: number;
    readonly ended: number;
    readonly attention: number;
    readonly review: number;
    readonly working: number;
    readonly idle: number;
  };
  readonly health: { readonly ok: boolean; readonly errors: number };
}

export interface SuperAgentTicketMandateWire {
  readonly id: string;
  readonly policy_version: string;
  readonly scope: string;
  readonly strength: string;
  readonly rules: readonly string[];
  readonly actor: { readonly source: string; readonly id: string; readonly name?: string };
  readonly source: string;
  readonly basis: { readonly via: string };
}

export interface SuperAgentTicketReportWire {
  readonly state: string;
  readonly summary: string;
  readonly question?: string;
  readonly at: number;
  readonly pull_request?: { readonly repo: string; readonly number: number };
}

export interface SuperAgentTicketWire {
  readonly id: string;
  readonly title: string;
  readonly scope?: string;
  readonly space_id?: string;
  readonly stage: string;
  readonly action?: string;
  readonly attention?: {
    readonly id?: string;
    readonly question: string;
    readonly status?: string;
    readonly expires_at?: number;
  };
  readonly assignment?: { readonly worker_session_id: string };
  readonly created_at?: number;
  readonly updated_at?: number;
  readonly mandate?: SuperAgentTicketMandateWire;
  readonly latest_report?: SuperAgentTicketReportWire;
  readonly pull_request?: { readonly repo: string; readonly number: number };
  readonly delivery_error?: string;
  readonly ended?: { readonly at: number; readonly outcome: string; readonly reason: string };
}

export interface SuperAgentSpaceWire {
  readonly id: string;
  readonly name: string;
  readonly goal?: string;
  readonly projects?: readonly string[];
  readonly context?: string;
  readonly context_revision?: string;
  readonly open: number;
  readonly ended: number;
}

export interface SuperAgentSourceWire {
  readonly id: string;
  readonly kind: string;
  readonly enabled: boolean;
  readonly failures: number;
  readonly last_error?: string;
}

export interface SuperAgentHealthEntryWire {
  readonly key: string;
  readonly state: 'ready' | 'error';
  readonly detail: string;
}

export interface SuperAgentHealthWire {
  readonly ok: boolean;
  readonly entries: readonly SuperAgentHealthEntryWire[];
}

export interface SuperAgentPolicyWire {
  readonly version: string;
  readonly accept_mode: string;
  readonly rules: readonly SuperAgentPolicyRuleWire[];
  readonly sources: Readonly<Record<string, SuperAgentPolicySourceWire>>;
}

export interface SuperAgentPolicyRuleWire {
  readonly id: string;
  readonly name: string;
  readonly enabled: boolean;
  readonly instruction: string;
}

export interface SuperAgentPolicyActorWire {
  readonly source: string;
  readonly id: string;
  readonly name?: string;
}

export interface SuperAgentPolicySourceWire {
  readonly allowed?: readonly SuperAgentPolicyActorWire[];
  readonly bots?: readonly SuperAgentPolicyActorWire[];
  readonly admission?: Readonly<Record<string, SuperAgentPolicyAdmissionCellWire>>;
}

export interface SuperAgentPolicyAdmissionCellWire {
  readonly listed_unaddressed?: 'ignore' | 'inferred';
  readonly unlisted_addressed?: 'ignore' | 'inferred' | 'explicit';
  readonly unlisted_unaddressed?: 'ignore' | 'inferred';
}

export interface SuperAgentPolicyPatch {
  readonly accept_mode?: string;
  readonly rules?: readonly SuperAgentPolicyRuleWire[];
  readonly sources?: Readonly<Record<string, SuperAgentPolicySourceWire>>;
}

export interface SuperAgentEvaluationDecisionWire {
  readonly kind: string;
  readonly reason: string;
  readonly would_accept?: boolean;
  readonly title?: string;
  readonly scope?: string;
  readonly rules?: readonly string[];
}

export interface SuperAgentEvaluationWire {
  readonly id: string;
  readonly thread_key: string;
  readonly trigger_ids: readonly string[];
  readonly state: string;
  readonly decision?: SuperAgentEvaluationDecisionWire;
}

export interface SuperAgentTicketFilter {
  readonly attentionOnly?: boolean;
  readonly state?: 'ended' | 'person' | 'working' | 'idle';
  readonly action?: 'delivery' | 'answer' | 'review' | 'blocked' | 'failed' | 'queued';
  readonly limit?: number;
}

export interface SuperAgentPollSummaryWire {
  readonly source_id: string;
  readonly outcome: 'polled' | 'paused' | 'disabled' | 'unknown';
  readonly triggers: number;
  readonly issues: number;
  readonly failures: number;
  readonly error?: string;
}

export interface SuperAgentEvaluationFilter {
  readonly decision?: 'all' | 'would_accept' | 'accept' | 'attach' | 'ignore' | 'stop' | 'unavailable';
  readonly limit?: number;
}

export class SuperAgentApiError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
    this.name = 'SuperAgentApiError';
  }
}

export interface SuperAgentClient {
  readonly origin: string;
  status(): Promise<SuperAgentStatusWire>;
  listTickets(filter?: SuperAgentTicketFilter): Promise<readonly SuperAgentTicketWire[]>;
  listSpaces(): Promise<readonly SuperAgentSpaceWire[]>;
  ticket(ticketId: string): Promise<SuperAgentTicketWire>;
  listSources(): Promise<readonly SuperAgentSourceWire[]>;
  pollSource(sourceId: string): Promise<SuperAgentPollSummaryWire>;
  health(): Promise<SuperAgentHealthWire>;
  policy(): Promise<SuperAgentPolicyWire>;
  updatePolicy(patch: SuperAgentPolicyPatch): Promise<SuperAgentPolicyWire>;
  resetPolicy(): Promise<SuperAgentPolicyWire>;
  listEvaluations(
    filter?: SuperAgentEvaluationFilter,
  ): Promise<readonly SuperAgentEvaluationWire[]>;
  stopTicket(ticketId: string): Promise<boolean>;
  retryTicket(ticketId: string): Promise<boolean>;
  resumeTicket(ticketId: string): Promise<boolean>;
  answerTicket(ticketId: string, answer: string, attentionId?: string): Promise<boolean>;
  pause(): Promise<void>;
  resume(): Promise<void>;
}

interface Envelope<T> {
  readonly code: number;
  readonly msg: string;
  readonly data: T | null;
}

function isEnvelope(value: unknown): value is Envelope<unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as { code?: unknown; msg?: unknown };
  return typeof candidate.code === 'number' && typeof candidate.msg === 'string';
}

function httpFailureMessage(status: number, body: unknown): string {
  const message =
    typeof body === 'object' && body !== null ? (body as { message?: unknown }).message : undefined;
  return typeof message === 'string' && message.length > 0 ? message : `HTTP ${status}`;
}

function isTimeoutError(error: unknown): boolean {
  return error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
}

function timeoutMessage(timeoutMs: number): string {
  return t('tui.superagent.requestTimeout', { seconds: String(timeoutMs / 1000) });
}

function isLoopbackHost(host: string): boolean {
  const bare = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
  if (bare.length === 0 || /[\s@/\\?#]/.test(bare)) return false;
  if (bare === 'localhost' || bare === '::1') return true;
  const octets = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(bare);
  if (octets === null) return false;
  const parts = octets.slice(1).map((part) => Number(part));
  return parts.every((part) => part <= 255) && parts[0] === 127;
}

function originOf(host: string, port: number): string | undefined {
  const reachable = host === '0.0.0.0' || host === '::' || host === '' ? '127.0.0.1' : host;
  if (!isLoopbackHost(reachable)) return undefined;
  const literal = reachable.includes(':') ? `[${reachable}]` : reachable;
  return `http://${literal}:${port}`;
}

async function probeSuperAgentOrigin(origin: string, token: string): Promise<boolean> {
  try {
    const response = await fetch(`${origin}${API_PREFIX}/status`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    const body: unknown = await response.json();
    return isEnvelope(body);
  } catch {
    return false;
  }
}

async function selectSuperAgentOrigin(
  origins: readonly string[],
  token: string,
): Promise<string | undefined> {
  const head = origins.slice(0, PROBE_CANDIDATES);
  if (head.length === 0) return undefined;
  return Promise.any(
    head.map(async (origin) => {
      if (!(await probeSuperAgentOrigin(origin, token))) {
        throw new Error('the server does not expose the SuperAgent API');
      }
      return origin;
    }),
  ).catch(() => undefined);
}

export interface SuperAgentClientOptions {
  readonly requestTimeoutMs?: number;
}

export async function createSuperAgentClient(
  options: SuperAgentClientOptions = {},
): Promise<SuperAgentClient> {
  const timeoutMs = options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS;
  const home = getDataDir();
  const token = tryResolveServerToken(home);
  if (token === undefined) throw new Error(t('tui.superagent.noToken'));
  const instances = await listLiveServerInstances(home).catch(() => []);
  const candidates = instances
    .filter((instance) => instance.port > 0)
    .toSorted((left, right) => right.startedAt - left.startedAt)
    .flatMap((instance) => {
      const origin = originOf(instance.host, instance.port);
      return origin === undefined ? [] : [origin];
    });
  if (candidates.length === 0) throw new Error(t('tui.superagent.noServer'));
  const origin = await selectSuperAgentOrigin(candidates, token);
  if (origin === undefined) throw new Error(t('tui.superagent.noSuperAgentHost'));

  const request = async <T>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<T> => {
    const headers: Record<string, string> = { authorization: `Bearer ${token}` };
    if (body !== undefined) headers['content-type'] = 'application/json';
    let response: Response;
    try {
      response = await fetch(`${origin}${API_PREFIX}${path}`, {
        method,
        headers,
        signal: AbortSignal.timeout(timeoutMs),
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch (error) {
      throw new Error(
        isTimeoutError(error)
          ? timeoutMessage(timeoutMs)
          : t('tui.superagent.requestFailed', { error: formatErrorMessage(error) }),
        { cause: error },
      );
    }
    let parsed: unknown;
    try {
      parsed = await response.json();
    } catch (error) {
      throw new Error(
        isTimeoutError(error)
          ? timeoutMessage(timeoutMs)
          : t('tui.superagent.requestFailed', { error: `HTTP ${response.status}` }),
        { cause: error },
      );
    }
    if (!isEnvelope(parsed)) {
      throw new SuperAgentApiError(response.status, httpFailureMessage(response.status, parsed));
    }
    if (parsed.code !== 0) throw new SuperAgentApiError(parsed.code, parsed.msg);
    return parsed.data as T;
  };

  const action = async (ticketId: string, name: string, body?: unknown): Promise<boolean> => {
    const data = await request<{ applied: boolean }>(
      'POST',
      `/tickets/${encodeURIComponent(ticketId)}:${name}`,
      body,
    );
    return data.applied;
  };

  const withQuery = (path: string, params: Record<string, string | number | undefined>): string => {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value === undefined) continue;
      search.set(key, String(value));
    }
    const text = search.toString();
    return text.length === 0 ? path : `${path}?${text}`;
  };

  return {
    origin,
    status: () => request<SuperAgentStatusWire>('GET', '/status'),
    listTickets: async (filter = {}) =>
      (
        await request<{ tickets: SuperAgentTicketWire[] }>(
          'GET',
          withQuery('/tickets', {
            attention_only: filter.attentionOnly === true ? 'true' : undefined,
            state: filter.state,
            action: filter.action,
            limit: filter.limit,
          }),
        )
      ).tickets,
    listSpaces: async () =>
      (await request<{ spaces: SuperAgentSpaceWire[] }>('GET', '/spaces')).spaces,
    ticket: async (ticketId) =>
      (
        await request<{ ticket: SuperAgentTicketWire }>(
          'GET',
          `/tickets/${encodeURIComponent(ticketId)}`,
        )
      ).ticket,
    listSources: async () => (await request<{ sources: SuperAgentSourceWire[] }>('GET', '/sources')).sources,
    pollSource: (sourceId) =>
      request<SuperAgentPollSummaryWire>(
        'POST',
        `/sources/${encodeURIComponent(sourceId)}:poll`,
      ),
    health: () => request<SuperAgentHealthWire>('GET', '/health'),
    policy: async () =>
      (await request<{ policy: SuperAgentPolicyWire }>('GET', '/policy')).policy,
    updatePolicy: async (patch) =>
      (await request<{ policy: SuperAgentPolicyWire }>('PATCH', '/policy', patch)).policy,
    resetPolicy: async () =>
      (await request<{ policy: SuperAgentPolicyWire }>('POST', '/policy::reset')).policy,
    listEvaluations: async (filter = {}) =>
      (
        await request<{ evaluations: SuperAgentEvaluationWire[] }>(
          'GET',
          withQuery('/evaluations', { decision: filter.decision, limit: filter.limit }),
        )
      ).evaluations,
    stopTicket: (ticketId) => action(ticketId, 'stop'),
    retryTicket: (ticketId) => action(ticketId, 'retry'),
    resumeTicket: (ticketId) => action(ticketId, 'resume'),
    answerTicket: (ticketId, answer, attentionId) =>
      action(ticketId, 'answer', {
        answer,
        ...(attentionId === undefined ? {} : { attention_id: attentionId }),
      }),
    pause: async () => {
      await request('POST', '/pause');
    },
    resume: async () => {
      await request('POST', '/resume');
    },
  };
}

export interface SuperAgentCommandDeps {
  readonly createClient?: () => Promise<SuperAgentClient>;
  readonly openPanel?: (host: SlashCommandHost, client: SuperAgentClient) => Promise<void>;
}

function errorMessage(error: unknown): string {
  if (error instanceof SuperAgentApiError) {
    return t('tui.superagent.apiError', { code: error.code, message: error.message });
  }
  return formatErrorMessage(error);
}

function statusDetail(status: SuperAgentStatusWire): string {
  const state = status.paused
    ? t('tui.superagent.statePaused')
    : t('tui.superagent.stateRunning');
  const health = status.health.ok
    ? t('tui.superagent.panel.healthOk')
    : t('tui.superagent.panel.healthErrors', { count: status.health.errors });
  const lines = [
    t('tui.superagent.statusWorkspace', { workspace: status.workspace_id }),
    t('tui.superagent.statusState', { state }),
    t('tui.superagent.statusAcceptMode', { mode: status.accept_mode }),
    t('tui.superagent.statusTickets', {
      open: status.tickets.open,
      review: status.tickets.review,
      attention: status.tickets.attention,
      working: status.tickets.working,
      ended: status.tickets.ended,
    }),
    t('tui.superagent.statusHealth', { health }),
  ];
  if (status.setup.problems.length > 0) {
    lines.push(
      t('tui.superagent.statusSetupWaiting', { count: status.setup.problems.length }),
    );
    for (const problem of status.setup.problems) {
      lines.push(
        t('tui.superagent.statusSetupProblem', {
          code: problem.code,
          detail: problem.detail,
          setting: problem.setting,
        }),
      );
    }
  }
  return lines.join('\n');
}

function ticketLine(ticket: SuperAgentTicketWire, spaceName?: string): string {
  const stage = ticket.action === undefined ? ticket.stage : `${ticket.stage}/${ticket.action}`;
  const line = t('tui.superagent.ticketLine', {
    stage,
    title: ticket.title,
    id: ticket.id,
  });
  return spaceName === undefined ? line : `[${spaceName}] ${line}`;
}

function spaceLine(space: SuperAgentSpaceWire): string {
  return t('tui.superagent.spaceLine', {
    name: space.name,
    id: space.id,
    open: space.open,
    goal: space.goal === undefined ? '' : ` · ${space.goal}`,
  });
}

function ticketDetail(ticket: SuperAgentTicketWire): string {
  const stage = ticket.action === undefined ? ticket.stage : `${ticket.stage}/${ticket.action}`;
  const lines = [t('tui.superagent.ticketDetailStage', { stage })];
  if (ticket.scope !== undefined) {
    lines.push(t('tui.superagent.ticketDetailScope', { scope: ticket.scope }));
  }
  if (ticket.space_id !== undefined) {
    lines.push(t('tui.superagent.ticketDetailSpace', { id: ticket.space_id }));
  }
  if (ticket.mandate !== undefined) {
    lines.push(
      t('tui.superagent.ticketDetailMandate', {
        strength: ticket.mandate.strength,
        actor: ticket.mandate.actor.name ?? ticket.mandate.actor.id,
        rules: ticket.mandate.rules.length === 0 ? '-' : ticket.mandate.rules.join(', '),
      }),
    );
  }
  if (ticket.assignment !== undefined) {
    lines.push(
      t('tui.superagent.ticketDetailWorker', { id: ticket.assignment.worker_session_id }),
    );
  }
  if (ticket.latest_report !== undefined) {
    lines.push(
      t('tui.superagent.ticketDetailReport', {
        state: ticket.latest_report.state,
        summary: ticket.latest_report.summary,
      }),
    );
    if (ticket.latest_report.question !== undefined) {
      lines.push(
        t('tui.superagent.ticketDetailQuestion', { question: ticket.latest_report.question }),
      );
    }
  }
  if (ticket.pull_request !== undefined) {
    lines.push(
      t('tui.superagent.ticketDetailPullRequest', {
        repo: ticket.pull_request.repo,
        number: ticket.pull_request.number,
      }),
    );
  }
  if (ticket.delivery_error !== undefined) {
    lines.push(t('tui.superagent.ticketDetailDeliveryError', { error: ticket.delivery_error }));
  }
  if (ticket.ended !== undefined) {
    lines.push(
      t('tui.superagent.ticketDetailEnded', {
        outcome: ticket.ended.outcome,
        reason: ticket.ended.reason,
      }),
    );
  }
  return lines.join('\n');
}

function sourceLine(source: SuperAgentSourceWire): string {
  const state = source.enabled
    ? t('tui.superagent.sourceEnabled')
    : t('tui.superagent.sourceDisabled');
  const error = source.last_error === undefined ? '' : ` · ${source.last_error}`;
  return t('tui.superagent.sourceLine', {
    id: source.id,
    kind: source.kind,
    state,
    failures: source.failures,
    error,
  });
}

function statusRow(status: SuperAgentStatusWire): SuperAgentStatusRow {
  return {
    workspaceId: status.workspace_id,
    paused: status.paused,
    acceptMode: status.accept_mode,
    policyVersion: status.policy_version,
    setupProblems: status.setup.problems.map((problem) => ({
      code: problem.code,
      detail: problem.detail,
      setting: problem.setting,
    })),
    counts: status.tickets,
    health: status.health,
  };
}

function ticketRow(ticket: SuperAgentTicketWire): SuperAgentTicketRow {
  return {
    id: ticket.id,
    title: ticket.title,
    stage: ticket.stage,
    ...(ticket.action === undefined ? {} : { action: ticket.action }),
    ...(ticket.attention === undefined
      ? {}
      : {
          attention: {
            question: ticket.attention.question,
            ...(ticket.attention.status === undefined ? {} : { status: ticket.attention.status }),
            ...(ticket.attention.expires_at === undefined
              ? {}
              : { expiresAt: ticket.attention.expires_at }),
          },
        }),
    ...(ticket.assignment === undefined
      ? {}
      : { assignment: { workerSessionId: ticket.assignment.worker_session_id } }),
    ...(ticket.scope === undefined ? {} : { scope: ticket.scope }),
    ...(ticket.created_at === undefined ? {} : { createdAt: ticket.created_at }),
    ...(ticket.updated_at === undefined ? {} : { updatedAt: ticket.updated_at }),
    ...(ticket.mandate === undefined
      ? {}
      : {
          mandate: {
            strength: ticket.mandate.strength,
            via: ticket.mandate.basis.via,
            rules: [...ticket.mandate.rules],
            actor: {
              source: ticket.mandate.actor.source,
              id: ticket.mandate.actor.id,
              ...(ticket.mandate.actor.name === undefined
                ? {}
                : { name: ticket.mandate.actor.name }),
            },
          },
        }),
    ...(ticket.latest_report === undefined
      ? {}
      : {
          latestReport: {
            state: ticket.latest_report.state,
            summary: ticket.latest_report.summary,
            at: ticket.latest_report.at,
            ...(ticket.latest_report.question === undefined
              ? {}
              : { question: ticket.latest_report.question }),
          },
        }),
    ...(ticket.pull_request === undefined
      ? {}
      : { pullRequest: { repo: ticket.pull_request.repo, number: ticket.pull_request.number } }),
    ...(ticket.delivery_error === undefined ? {} : { deliveryError: ticket.delivery_error }),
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

function spaceRow(space: SuperAgentSpaceWire): SuperAgentSpaceRow {
  return {
    id: space.id,
    name: space.name,
    ...(space.goal === undefined ? {} : { goal: space.goal }),
    ...(space.projects === undefined ? {} : { projects: space.projects }),
    ...(space.context === undefined ? {} : { context: space.context }),
    ...(space.context_revision === undefined
      ? {}
      : { contextRevision: space.context_revision }),
    open: space.open,
    ended: space.ended,
  };
}

function sourceRow(source: SuperAgentSourceWire): SuperAgentSourceRow {
  return {
    id: source.id,
    kind: source.kind,
    enabled: source.enabled,
    failures: source.failures,
    ...(source.last_error === undefined ? {} : { lastError: source.last_error }),
  };
}

function healthRow(entry: SuperAgentHealthEntryWire): SuperAgentHealthRow {
  return { key: entry.key, state: entry.state, detail: entry.detail };
}

function policyRow(policy: SuperAgentPolicyWire): SuperAgentPolicyRow {
  return {
    version: policy.version,
    acceptMode: policy.accept_mode,
    rules: policy.rules.map((rule) => ({
      id: rule.id,
      name: rule.name,
      enabled: rule.enabled,
      instruction: rule.instruction,
    })),
    sources: Object.entries(policy.sources).map(([sourceId, entry]) => ({
      id: sourceId,
      allowed: (entry.allowed ?? []).map((actor) => actorRow(sourceId, actor)),
      bots: (entry.bots ?? []).map((actor) => actorRow(sourceId, actor)),
      admission: Object.entries(entry.admission ?? {}).map(([row, cell]) => ({
        row,
        ...(cell.listed_unaddressed === undefined
          ? {}
          : { listedUnaddressed: cell.listed_unaddressed }),
        ...(cell.unlisted_addressed === undefined
          ? {}
          : { unlistedAddressed: cell.unlisted_addressed }),
        ...(cell.unlisted_unaddressed === undefined
          ? {}
          : { unlistedUnaddressed: cell.unlisted_unaddressed }),
      })),
    })),
  };
}

function actorRow(sourceId: string, actor: SuperAgentPolicyActorWire) {
  return {
    source: actor.source.length === 0 ? sourceId : actor.source,
    id: actor.id,
    ...(actor.name === undefined ? {} : { name: actor.name }),
  };
}

function binaryAdmission(value: string | undefined): 'ignore' | 'inferred' | undefined {
  return value === 'ignore' || value === 'inferred' ? value : undefined;
}

function fullAdmission(
  value: string | undefined,
): 'ignore' | 'inferred' | 'explicit' | undefined {
  return value === 'ignore' || value === 'inferred' || value === 'explicit' ? value : undefined;
}

function sourcesWire(
  sources: readonly SuperAgentPolicySourceRow[],
): Record<string, SuperAgentPolicySourceWire> {
  const wire: Record<string, SuperAgentPolicySourceWire> = {};
  for (const source of sources) {
    const admission: Record<string, SuperAgentPolicyAdmissionCellWire> = {};
    for (const row of source.admission) {
      const listedUnaddressed = binaryAdmission(row.listedUnaddressed);
      const unlistedAddressed = fullAdmission(row.unlistedAddressed);
      const unlistedUnaddressed = binaryAdmission(row.unlistedUnaddressed);
      admission[row.row] = {
        ...(listedUnaddressed === undefined ? {} : { listed_unaddressed: listedUnaddressed }),
        ...(unlistedAddressed === undefined ? {} : { unlisted_addressed: unlistedAddressed }),
        ...(unlistedUnaddressed === undefined ? {} : { unlisted_unaddressed: unlistedUnaddressed }),
      };
    }
    wire[source.id] = {
      allowed: source.allowed.map((actor) => ({
        source: actor.source,
        id: actor.id,
        ...(actor.name === undefined ? {} : { name: actor.name }),
      })),
      bots: source.bots.map((actor) => ({
        source: actor.source,
        id: actor.id,
        ...(actor.name === undefined ? {} : { name: actor.name }),
      })),
      admission,
    };
  }
  return wire;
}

function wouldAcceptRow(evaluation: SuperAgentEvaluationWire): SuperAgentWouldAcceptRow {
  return {
    id: evaluation.id,
    threadKey: evaluation.thread_key,
    reason: evaluation.decision?.reason ?? '',
  };
}

type PolicyRuleChange = { readonly enabled: boolean } | { readonly instruction: string };

function rulesWithChange(
  policy: SuperAgentPolicyWire,
  ruleId: string,
  change: PolicyRuleChange,
): SuperAgentPolicyRuleWire[] {
  return policy.rules.map((rule) => (rule.id === ruleId ? { ...rule, ...change } : rule));
}

interface PanelData {
  readonly status: SuperAgentStatusWire;
  readonly tickets: readonly SuperAgentTicketWire[];
  readonly spaces: readonly SuperAgentSpaceWire[];
  readonly sources: readonly SuperAgentSourceWire[];
  readonly health: SuperAgentHealthWire;
  readonly policy: SuperAgentPolicyWire;
  readonly evaluations: readonly SuperAgentEvaluationWire[];
}

async function loadPanelData(client: SuperAgentClient): Promise<PanelData> {
  const [status, tickets, spaces, sources, health, policy, evaluations] = await Promise.all([
    client.status(),
    client.listTickets(),
    client.listSpaces(),
    client.listSources(),
    client.health(),
    client.policy(),
    client.listEvaluations({ decision: 'would_accept', limit: 20 }),
  ]);
  return { status, tickets, spaces, sources, health, policy, evaluations };
}

export async function openSuperAgentPanel(
  host: SlashCommandHost,
  client: SuperAgentClient,
): Promise<void> {
  let data = await loadPanelData(client);
  const build = (
    tab: SuperAgentTab,
    flashMessage?: string,
  ): SuperAgentPanelProps => ({
    tab,
    height: host.state.terminal.rows,
    status: statusRow(data.status),
    tickets: data.tickets.map(ticketRow),
    spaces: data.spaces.map(spaceRow),
    sources: data.sources.map(sourceRow),
    health: data.health.entries.map(healthRow),
    policy: policyRow(data.policy),
    wouldAccept: data.evaluations.map(wouldAcceptRow),
    flashMessage,
    onTabChange: (next) => {
      props = { ...props, tab: next, flashMessage: undefined };
      component.setProps(props);
      host.state.ui.requestRender(true);
    },
    onStop: (ticketId) => {
      void act(() => client.stopTicket(ticketId), t('tui.superagent.stopped', { id: ticketId }));
    },
    onRetry: (ticketId) => {
      void act(() => client.retryTicket(ticketId), t('tui.superagent.retried', { id: ticketId }));
    },
    onAnswer: (ticketId, answer) => {
      void act(
        () => client.answerTicket(ticketId, answer),
        t('tui.superagent.answered', { id: ticketId }),
      );
    },
    onOpen: (ticketId) => {
      const ticket = data.tickets.find((entry) => entry.id === ticketId);
      const worker = ticket?.assignment?.worker_session_id;
      props = {
        ...props,
        flashMessage:
          worker === undefined
            ? t('tui.superagent.noWorkerSession', { id: ticketId })
            : t('tui.superagent.workerSession', { id: worker }),
      };
      component.setProps(props);
      host.state.ui.requestRender(true);
    },
    onSetAcceptMode: (mode) => {
      void simpleAct(
        () => client.updatePolicy({ accept_mode: mode }),
        t('tui.superagent.policyModeChanged', { mode }),
      );
    },
    onToggleRule: (ruleId, enabled) => {
      void simpleAct(
        () => client.updatePolicy({ rules: rulesWithChange(data.policy, ruleId, { enabled }) }),
        t('tui.superagent.policyRuleToggled', { id: ruleId }),
      );
    },
    onEditRule: (ruleId, instruction) => {
      void simpleAct(
        () =>
          client.updatePolicy({ rules: rulesWithChange(data.policy, ruleId, { instruction }) }),
        t('tui.superagent.policyRuleEdited', { id: ruleId }),
      );
    },
    onAddRule: (rule) => {
      void simpleAct(
        () => client.updatePolicy({ rules: [...data.policy.rules, rule] }),
        t('tui.superagent.policyRuleAdded', { id: rule.id }),
      );
    },
    onUpdateSources: (sources) => {
      void simpleAct(
        () => client.updatePolicy({ sources: sourcesWire(sources) }),
        t('tui.superagent.policySourcesChanged'),
      );
    },
    onPollSource: (sourceId) => {
      void simpleAct(
        () => client.pollSource(sourceId),
        t('tui.superagent.sourcePolled', { id: sourceId }),
      );
    },
    onResetPolicy: () => {
      void simpleAct(() => client.resetPolicy(), t('tui.superagent.policyReset'));
    },
    onPause: () => {
      void simpleAct(() => client.pause(), t('tui.superagent.paused'));
    },
    onResume: () => {
      void simpleAct(() => client.resume(), t('tui.superagent.resumed'));
    },
    onRefresh: () => {
      void reload();
    },
    onCancel: () => {
      close();
    },
  });
  let props = build('overview');
  const component = new SuperAgentPanelComponent(props);
  const takeover = beginScreenTakeover(host.state.ui, component);
  host.state.ui.setFocus(component);
  host.state.ui.requestRender(true);

  const close = (): void => {
    endScreenTakeover(host.state.ui, takeover);
    host.state.ui.setFocus(host.state.editor);
    host.state.ui.requestRender(true);
  };

  const reload = async (flashMessage?: string): Promise<void> => {
    try {
      const next = await loadPanelData(client);
      data = next;
      props = {
        ...props,
        status: statusRow(next.status),
        tickets: next.tickets.map(ticketRow),
        sources: next.sources.map(sourceRow),
        health: next.health.entries.map(healthRow),
        policy: policyRow(next.policy),
        wouldAccept: next.evaluations.map(wouldAcceptRow),
        flashMessage,
      };
      component.setProps(props);
      host.state.ui.requestRender(true);
    } catch (error) {
      flashError(error);
    }
  };

  const flashError = (error: unknown): void => {
    props = { ...props, flashMessage: errorMessage(error) };
    component.setProps(props);
    host.state.ui.requestRender(true);
  };

  const act = async (run: () => Promise<boolean>, done: string): Promise<void> => {
    try {
      const applied = await run();
      await reload(applied ? done : t('tui.superagent.notApplied'));
    } catch (error) {
      flashError(error);
    }
  };

  const simpleAct = async (run: () => Promise<unknown>, done: string): Promise<void> => {
    try {
      await run();
      await reload(done);
    } catch (error) {
      flashError(error);
    }
  };
}

export async function handleSuperagentCommand(
  host: SlashCommandHost,
  args: string,
  deps: SuperAgentCommandDeps = {},
): Promise<void> {
  const [head = '', ...rest] = args.trim().split(/\s+/);
  const sub = head.toLowerCase();
  const createClient = deps.createClient ?? createSuperAgentClient;

  if (sub === '' || sub === 'status') {
    try {
      const client = await createClient();
      host.showNotice(t('tui.superagent.statusTitle'), statusDetail(await client.status()));
    } catch (error) {
      host.showError(errorMessage(error));
    }
    return;
  }

  if (sub === 'start') {
    try {
      const client = await createClient();
      const status = await client.status();
      host.showNotice(
        client.origin === SUPERAGENT_IN_PROCESS_ORIGIN
          ? t('tui.superagent.runningInProcess')
          : t('tui.superagent.alreadyRunning', { origin: client.origin }),
        statusDetail(status),
      );
    } catch (error) {
      host.showNotice(
        t('tui.superagent.startTitle'),
        `${errorMessage(error)}\n\n${t('tui.superagent.startHint')}`,
      );
    }
    return;
  }

  if (sub === 'stop' && rest[0] === undefined) {
    host.showError(t('tui.superagent.stopUsage'));
    return;
  }

  if (sub === 'ticket' && rest[0] === undefined) {
    host.showError(t('tui.superagent.ticketUsage'));
    return;
  }

  if (sub === 'poll' && rest[0] === undefined) {
    host.showError(t('tui.superagent.pollUsage'));
    return;
  }

  if (sub === 'mode') {
    await applySuperAgentMode(host, rest[0]);
    return;
  }

  if (
    sub !== 'stop' &&
    sub !== 'pause' &&
    sub !== 'resume' &&
    sub !== 'panel' &&
    sub !== 'policy' &&
    sub !== 'sources' &&
    sub !== 'spaces' &&
    sub !== 'tickets' &&
    sub !== 'ticket' &&
    sub !== 'poll'
  ) {
    host.showError(t('tui.superagent.unknownSubcommand', { name: head }));
    host.showStatus(t('tui.superagent.usage'));
    return;
  }

  try {
    const client = await createClient();
    if (sub === 'stop') {
      const ticketId = rest[0] as string;
      const applied = await client.stopTicket(ticketId);
      host.showStatus(
        applied
          ? t('tui.superagent.stopped', { id: ticketId })
          : t('tui.superagent.notApplied'),
      );
      return;
    }
    if (sub === 'pause') {
      await client.pause();
      host.showStatus(t('tui.superagent.paused'));
      return;
    }
    if (sub === 'resume') {
      await client.resume();
      host.showStatus(t('tui.superagent.resumed'));
      return;
    }
    if (sub === 'tickets') {
      const [tickets, spaces] = await Promise.all([
        client.listTickets(),
        client.listSpaces(),
      ]);
      if (tickets.length === 0) {
        host.showStatus(t('tui.superagent.noTickets'));
        return;
      }
      const spaceNames = new Map(spaces.map((space) => [space.id, space.name]));
      host.showNotice(
        t('tui.superagent.ticketsTitle'),
        tickets
          .map((ticket) => {
            const spaceName =
              ticket.space_id === undefined ? undefined : spaceNames.get(ticket.space_id);
            return ticketLine(ticket, spaceName);
          })
          .join('\n'),
      );
      return;
    }
    if (sub === 'spaces') {
      const spaces = await client.listSpaces();
      if (spaces.length === 0) {
        host.showStatus(t('tui.superagent.noSpaces'));
        return;
      }
      host.showNotice(t('tui.superagent.spacesTitle'), spaces.map(spaceLine).join('\n'));
      return;
    }
    if (sub === 'sources') {
      const sources = await client.listSources();
      if (sources.length === 0) {
        host.showStatus(t('tui.superagent.noSources'));
        return;
      }
      host.showNotice(t('tui.superagent.sourcesTitle'), sources.map(sourceLine).join('\n'));
      return;
    }
    if (sub === 'ticket') {
      const ticketId = rest[0] as string;
      const ticket = await client.ticket(ticketId);
      host.showNotice(
        t('tui.superagent.ticketDetailTitle', { id: ticket.id }),
        ticketDetail(ticket),
      );
      return;
    }
    if (sub === 'poll') {
      const sourceId = rest[0] as string;
      const summary = await client.pollSource(sourceId);
      host.showStatus(
        t('tui.superagent.sourcePollSummary', {
          id: summary.source_id,
          outcome: summary.outcome,
          triggers: summary.triggers,
          issues: summary.issues,
        }),
      );
      return;
    }
    if (sub === 'policy') {
      if (rest[0]?.toLowerCase() === 'reset') {
        await client.resetPolicy();
        host.showStatus(t('tui.superagent.policyReset'));
        return;
      }
      const policy = await client.policy();
      const enabled = policy.rules.filter((rule) => rule.enabled).length;
      const names = Object.keys(policy.sources);
      host.showNotice(
        t('tui.superagent.policyTitle'),
        t('tui.superagent.policyBody', {
          version: policy.version,
          mode: policy.accept_mode,
          enabled,
          total: policy.rules.length,
          sources: names.length === 0 ? '-' : names.join(', '),
        }),
      );
      return;
    }
    await (deps.openPanel ?? openSuperAgentPanel)(host, client);
  } catch (error) {
    host.showError(errorMessage(error));
  }
}

async function applySuperAgentMode(host: SlashCommandHost, raw: string | undefined): Promise<void> {
  const action = (raw ?? '').toLowerCase();
  if (action !== 'on' && action !== 'off' && action !== 'status') {
    host.showError(t('tui.superagent.modeUsage'));
    return;
  }
  const session = host.session ?? (await host.ensureSession());
  if (session === undefined) return;
  try {
    if (action === 'status') {
      const status = await session.getStatus();
      host.showStatus(
        status.superagentMode === true ? t('tui.superagent.modeOn') : t('tui.superagent.modeOff'),
      );
      return;
    }
    const enabled = action === 'on';
    const result = await session.setSuperAgentMode(enabled);
    const status = await session.getStatus().catch(() => null);
    const reported = status?.superagentMode;
    if (reported !== undefined && reported !== enabled) {
      host.showError(t('tui.superagent.modeFailed', { reason: result.reason ?? 'unknown' }));
      return;
    }
    host.showNotice(enabled ? t('tui.superagent.modeOn') : t('tui.superagent.modeOff'));
  } catch (error) {
    host.showError(formatErrorMessage(error));
  }
}
