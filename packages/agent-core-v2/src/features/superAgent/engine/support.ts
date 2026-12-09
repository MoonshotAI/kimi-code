import { formatVerdictEvidenceLines } from '../bunny/verdict';
import { renderBoundedSpaceContext, renderBoundedWorkingState } from '../bunny/spaceTidy';
import type {
  Attention,
  Effect,
  GateScope,
  MandateBasis,
  Policy,
  PullRequestRef,
  Report,
  Space,
  Strength,
  Thread,
  Ticket,
  Trigger,
  WorkingStateEntry,
} from '../core/model';
import type { MandateScope } from '../core/policy';
import { allowedSender, listedBot } from '../core/policy';
import { ticketStage } from '../core/stage';
import { SourceSendError } from '../sources/kind';
import type { SourceState } from '../store/state';
import { SUPERAGENT_SEEN_TRIGGER_LIMIT } from '../store/state';
import type {
  SuperAgentSessionHost,
  SuperAgentSettings,
  SuperAgentSourceInfo,
} from './ports';

export interface AssessPayload {
  readonly evaluationId: string;
  readonly threadKey: string;
  readonly strength: Strength;
  readonly triggers: readonly Trigger[];
  readonly scope: GateScope;
  readonly basis: MandateBasis;
}

export const ROUTER_HEALTH_KEY = 'router';
export const JOURNAL_HEALTH_KEY = 'journal';
export const ENGINE_HEALTH_KEY = 'engine';
export const TITLE_LIMIT = 72;

export function resolveSettings(
  options: {
    readonly workspaceId: string;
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
    readonly dedupeLimit?: number;
    readonly sourceStaleMs?: number;
    readonly workerInactiveMs?: number;
    readonly attentionTtlMs?: number;
    readonly maxEndedTickets?: number;
    readonly maxDecidedEvaluations?: number;
    readonly maxAttentions?: number;
    readonly maxHealthEntries?: number;
    readonly healthRetentionMs?: number;
  },
  defaults: SuperAgentSettings,
): SuperAgentSettings {
  return {
    workspaceId: options.workspaceId,
    maxWorkers: Math.max(1, options.maxWorkers ?? defaults.maxWorkers),
    reviewReady: options.reviewReady ?? defaults.reviewReady,
    maxEvaluationAttempts: Math.max(1, options.maxEvaluationAttempts ?? defaults.maxEvaluationAttempts),
    maxEffectAttempts: Math.max(1, options.maxEffectAttempts ?? defaults.maxEffectAttempts),
    maxReplyAttempts: Math.max(1, options.maxReplyAttempts ?? defaults.maxReplyAttempts),
    evaluationTimeoutMs: Math.max(1, options.evaluationTimeoutMs ?? defaults.evaluationTimeoutMs),
    busyRetryMs: Math.max(1, options.busyRetryMs ?? defaults.busyRetryMs),
    slotRetryMs: Math.max(1, options.slotRetryMs ?? defaults.slotRetryMs),
    effectBaseDelayMs: Math.max(1, options.effectBaseDelayMs ?? defaults.effectBaseDelayMs),
    effectMaxDelayMs: Math.max(1, options.effectMaxDelayMs ?? defaults.effectMaxDelayMs),
    replyBaseDelayMs: Math.max(1, options.replyBaseDelayMs ?? defaults.replyBaseDelayMs),
    replyMaxDelayMs: Math.max(1, options.replyMaxDelayMs ?? defaults.replyMaxDelayMs),
    dedupeLimit: Math.min(
      SUPERAGENT_SEEN_TRIGGER_LIMIT,
      Math.max(1, options.dedupeLimit ?? defaults.dedupeLimit),
    ),
    sourceStaleMs: Math.max(1, options.sourceStaleMs ?? defaults.sourceStaleMs),
    workerInactiveMs: Math.max(1, options.workerInactiveMs ?? defaults.workerInactiveMs),
    attentionTtlMs: Math.max(1, options.attentionTtlMs ?? defaults.attentionTtlMs),
    maxEndedTickets: Math.max(0, options.maxEndedTickets ?? defaults.maxEndedTickets),
    maxDecidedEvaluations: Math.max(
      0,
      options.maxDecidedEvaluations ?? defaults.maxDecidedEvaluations,
    ),
    maxAttentions: Math.max(0, options.maxAttentions ?? defaults.maxAttentions),
    maxHealthEntries: Math.max(0, options.maxHealthEntries ?? defaults.maxHealthEntries),
    healthRetentionMs: Math.max(0, options.healthRetentionMs ?? defaults.healthRetentionMs),
  };
}

export function triggerKeyOf(trigger: Trigger): string {
  return `${trigger.source}\u0000${trigger.externalId}`;
}

export function threadEffectKey(threadKey: string): string {
  return `thread:${threadKey}`;
}

export function ticketEffectKey(ticketId: string): string {
  return `ticket:${ticketId}`;
}

export function backoffDelay(attempts: number, baseMs: number, maxMs: number): number {
  const exponent = Math.min(Math.max(0, attempts - 1), 20);
  return Math.min(baseMs * 2 ** exponent, maxMs);
}

export function clip(text: string, limit: number): string {
  const normalized = text.replaceAll(/\s+/g, ' ').trim();
  return normalized.length <= limit ? normalized : normalized.slice(0, limit).trimEnd();
}

export function titleOf(body: string): string {
  const firstLine = body.split('\n').find((line) => line.trim().length > 0) ?? body;
  return clip(firstLine, TITLE_LIMIT);
}

export function strongOf(triggers: readonly Trigger[]): Trigger | undefined {
  return triggers.find((trigger) => trigger.addressed === 'direct') ?? triggers.at(-1);
}

export function strengthRank(strength: Strength): number {
  return strength === 'explicit' ? 2 : 1;
}

export function strongestStrength(left: Strength, right: Strength): Strength {
  return strengthRank(left) >= strengthRank(right) ? left : right;
}

export function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

const BASIS_VIAS: ReadonlySet<string> = new Set([
  'addressed',
  'followup',
  'admission',
  'bot',
  'operator',
]);

function isTrigger(value: unknown): value is Trigger {
  if (!isRecord(value)) return false;
  const actor = value['actor'];
  return (
    typeof value['id'] === 'string' &&
    typeof value['source'] === 'string' &&
    typeof value['externalId'] === 'string' &&
    typeof value['threadKey'] === 'string' &&
    typeof value['body'] === 'string' &&
    typeof value['human'] === 'boolean' &&
    typeof value['receivedAt'] === 'number' &&
    isRecord(actor) &&
    typeof actor['source'] === 'string' &&
    typeof actor['id'] === 'string'
  );
}

function isGateScope(value: unknown): value is GateScope {
  if (!isRecord(value)) return false;
  return typeof value['listened'] === 'boolean' && typeof value['observed'] === 'boolean';
}

function isMandateBasis(value: unknown): value is MandateBasis {
  if (!isRecord(value)) return false;
  const via = value['via'];
  return typeof via === 'string' && BASIS_VIAS.has(via);
}

export function assessPayloadOf(effect: Effect): AssessPayload | undefined {
  if (effect.kind !== 'assess') return undefined;
  const evaluationId = effect.payload['evaluationId'];
  const threadKey = effect.payload['threadKey'];
  const strength = effect.payload['strength'];
  const triggers = effect.payload['triggers'];
  const scope = effect.payload['scope'];
  const basis = effect.payload['basis'];
  if (typeof evaluationId !== 'string' || evaluationId.length === 0) return undefined;
  if (typeof threadKey !== 'string' || threadKey.length === 0) return undefined;
  if (strength !== 'explicit' && strength !== 'inferred') return undefined;
  if (!Array.isArray(triggers) || triggers.length === 0 || !triggers.every(isTrigger)) {
    return undefined;
  }
  if (!isGateScope(scope) || !isMandateBasis(basis)) return undefined;
  return { evaluationId, threadKey, strength, triggers, scope, basis };
}

export function ticketIdOf(effect: Effect): string | undefined {
  const ticketId = effect.payload['ticketId'];
  return typeof ticketId === 'string' && ticketId.length > 0 ? ticketId : undefined;
}

const PULL_REQUEST_REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

function isPullRequestRepo(value: string): boolean {
  return PULL_REQUEST_REPO.test(value) && !value.includes('..');
}

function pullRequestText(
  text: string,
): { readonly repo?: string; readonly number: number } | undefined {
  const url = /^https?:\/\/github\.com\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)(?:[/?#]\S*)?$/i.exec(text);
  if (url !== null) return { repo: `${url[1]}/${url[2]}`, number: Number(url[3]) };
  const slug = /^([^/\s#]+)\/([^/\s#]+)#(\d+)$/.exec(text);
  if (slug !== null) return { repo: `${slug[1]}/${slug[2]}`, number: Number(slug[3]) };
  const bare = /^#?(\d+)$/.exec(text);
  if (bare !== null) return { number: Number(bare[1]) };
  return undefined;
}

export function pullRequestThreadKey(ref: PullRequestRef): string {
  return `${ref.repo}#${String(ref.number)}`;
}

export function normalizePullRequestRef(
  value: unknown,
  fallbackRepo: string | undefined,
): PullRequestRef {
  let repo: string | undefined;
  let number: unknown;
  if (typeof value === 'string') {
    const parsed = pullRequestText(value.trim());
    if (parsed === undefined) {
      throw new Error(
        'expected a pull request number, "owner/name#123" or a GitHub pull request URL',
      );
    }
    repo = parsed.repo;
    number = parsed.number;
  } else if (isRecord(value)) {
    const candidate = value['repo'];
    if (candidate !== undefined) {
      if (typeof candidate !== 'string') throw new Error('"repo" must be a string');
      const trimmed = candidate.trim();
      repo = trimmed.length === 0 ? undefined : trimmed;
    }
    number = value['number'];
  } else {
    throw new Error('expected a pull request object with a number, or a URL string');
  }
  if (typeof number !== 'number' || !Number.isSafeInteger(number) || number <= 0) {
    throw new Error('"number" must be a positive integer');
  }
  if (repo !== undefined && !isPullRequestRepo(repo)) {
    throw new Error('"repo" must be "owner/name"');
  }
  const resolved = repo ?? fallbackRepo;
  if (resolved === undefined || !isPullRequestRepo(resolved)) {
    throw new Error(
      'the pull request repository must be "owner/name", in the reference or in the source config',
    );
  }
  return { repo: resolved, number };
}

export function isRetryableFailure(error: unknown): boolean {
  return !(error instanceof SourceSendError) || error.retryable;
}

export function isPermanentWorkerFailure(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { readonly permanent?: unknown }).permanent === true
  );
}

export function retryAfterOf(error: unknown): number | undefined {
  return error instanceof SourceSendError ? error.retryAfterMs : undefined;
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function sourceInfoOf(source: SourceState): SuperAgentSourceInfo {
  return {
    id: source.id,
    kind: source.kind,
    config: source.config,
    ...(source.cursor === undefined ? {} : { cursor: source.cursor }),
    enabled: source.enabled,
  };
}

export function healthKeyOf(kind: 'source' | 'worker' | 'effect', id: string): string {
  return `${kind}:${id}`;
}

export function mandateScopeOf(policy: Policy, ticket: Ticket, listened: boolean): MandateScope {
  return {
    listened,
    ...(ticket.mandate.basis.row === undefined ? {} : { row: ticket.mandate.basis.row }),
    allowed: allowedSender(policy, ticket.mandate.actor),
    botAllowed: listedBot(policy, ticket.mandate.actor),
    enabledRules: new Set(policy.rules.filter((rule) => rule.enabled).map((rule) => rule.id)),
  };
}

export function threadOf(threadKey: string, source: string, tickets: readonly Ticket[]): Thread {
  return {
    key: threadKey,
    source,
    ticketIds: tickets.map((ticket) => ticket.id),
    subscriptions: tickets.map((ticket) => ticket.id),
    context: [],
  };
}

export function ticketsOnThread(
  tickets: Readonly<Record<string, Ticket>>,
  threadKey: string,
): readonly Ticket[] {
  return Object.values(tickets)
    .filter((ticket) => ticket.subscriptions.includes(threadKey))
    .toSorted((left, right) =>
      left.createdAt === right.createdAt
        ? left.id.localeCompare(right.id)
        : left.createdAt - right.createdAt,
    );
}

export function runningWorkers(tickets: Readonly<Record<string, Ticket>>): number {
  return Object.values(tickets).filter(
    (ticket) =>
      ticket.ended === undefined &&
      ticket.assignment?.state === 'running' &&
      ticketStage(ticket).stage === 'working',
  ).length;
}

export function liveTicketOn(
  tickets: Readonly<Record<string, Ticket>>,
  threadKey: string,
): Ticket | undefined {
  return ticketsOnThread(tickets, threadKey).findLast(
    (ticket) => ticket.ended === undefined,
  );
}

export function renderRules(policy: Policy): string {
  const enabled = policy.rules.filter((rule) => rule.enabled);
  if (enabled.length === 0) return '- (no rules enabled)';
  return enabled.map((rule) => `- ${rule.id} (${rule.name}): ${rule.instruction}`).join('\n');
}

export interface CandidateInput {
  readonly evaluationId: string;
  readonly threadKey: string;
  readonly source: string;
  readonly strength: Strength;
  readonly policy: Policy;
  readonly scope: GateScope;
  readonly triggers: readonly Trigger[];
  readonly tickets: readonly Ticket[];
}

function renderThreadTickets(tickets: readonly Ticket[]): string {
  if (tickets.length === 0) return '- (no tickets on this thread)';
  return tickets
    .map((ticket) => {
      const state = ticket.ended === undefined ? 'open' : `ended as ${ticket.ended.outcome}`;
      const report =
        ticket.latestReport === undefined ? 'no report' : `last report ${ticket.latestReport.state}`;
      return `- ${ticket.id} (${state}, ${report}): ${clip(ticket.title, TITLE_LIMIT)}`;
    })
    .join('\n');
}

export function renderCandidate(input: CandidateInput): string {
  const messages = input.triggers
    .map((trigger, index) => {
      const addressed = trigger.addressed === false ? 'not addressed' : trigger.addressed;
      return `[${String(index + 1)}] ${trigger.actor.id} (${addressed}) at ${new Date(trigger.receivedAt).toISOString()}:\n${trigger.body}`;
    })
    .join('\n\n');
  return [
    `Super Agent candidate ${input.evaluationId}`,
    `thread: ${input.threadKey}`,
    `source: ${input.source}`,
    `strength: ${input.strength}`,
    `policy: ${input.policy.version} (mode ${input.policy.acceptMode})`,
    `scope: ${input.scope.row ?? 'general'}`,
    'enabled rules:',
    renderRules(input.policy),
    'tickets on this thread:',
    renderThreadTickets(input.tickets),
    'messages:',
    messages,
    `Judge every enabled rule exactly once and answer for ${input.evaluationId} with SuperAgentRoute: accept takes the work, attach sends the message to a ticket it names, ignore declines, unavailable means the candidate could not be read. Acceptance needs settled direction and intent evidence.`,
  ].join('\n');
}

export function renderFollowUpNotice(ticket: Ticket, trigger: Trigger): string {
  return [
    `Super Agent follow-up on ticket ${ticket.id} (${clip(ticket.title, TITLE_LIMIT)})`,
    `thread: ${trigger.threadKey}`,
    `${trigger.actor.id} wrote:`,
    trigger.body,
    `The executor of ${ticket.id} owns this message and decides what it means. You may only stop ${ticket.id} with SuperAgentStop when the person asked to stop the work, and only a person on the allowlist or the person who holds the mandate can ask; otherwise do nothing and end the turn.`,
  ].join('\n');
}

export interface AssignmentInput {
  readonly ticket: Ticket;
  readonly threadKey: string;
  readonly request: string;
  readonly workingState?: readonly WorkingStateEntry[];
  readonly space?: Space;
}

export function workingStateFor(
  entries: Readonly<Record<string, WorkingStateEntry>>,
  ticket: Ticket,
  threadKey: string,
  now: number,
): readonly WorkingStateEntry[] {
  return Object.values(entries)
    .filter((entry) => entry.status === 'active')
    .filter((entry) => entry.expiresAt === undefined || entry.expiresAt > now)
    .filter(
      (entry) =>
        entry.scope.kind === 'global' ||
        (entry.scope.kind === 'ticket' && entry.scope.ticketId === ticket.id) ||
        (entry.scope.kind === 'thread' &&
          (entry.scope.threadKey === threadKey ||
            ticket.subscriptions.includes(entry.scope.threadKey))) ||
        (entry.scope.kind === 'space' &&
          ticket.spaceId !== undefined &&
          entry.scope.spaceId === ticket.spaceId),
    )
    .toSorted(
      (left, right) =>
        left.createdAt - right.createdAt || left.id.localeCompare(right.id),
    );
}

export function renderWorkingState(entries: readonly WorkingStateEntry[]): string | undefined {
  return renderBoundedWorkingState(entries);
}

export function renderSpaceContext(space: Space | undefined): string | undefined {
  return renderBoundedSpaceContext(space);
}

export function renderAssignment(input: AssignmentInput): string {
  const ticket = input.ticket;
  const workingState = renderWorkingState(input.workingState ?? []);
  const space = renderSpaceContext(input.space);
  return [
    `Ticket ${ticket.id}: ${ticket.title}`,
    `scope: ${ticket.scope}`,
    ...(space === undefined ? [] : [space]),
    `mandate: ${ticket.mandate.id} (${ticket.mandate.strength}, policy ${ticket.mandate.policyVersion})`,
    `requested by: ${ticket.mandate.actor.id} via ${ticket.mandate.basis.via}`,
    `thread: ${input.threadKey}`,
    ...(workingState === undefined ? [] : ['', workingState]),
    'You work in your own worktree and cannot ask the person directly. Stop at a real boundary and call SuperAgentReport with state progress, waiting, ready, blocked, failed or dropped; blocked and failed need one concrete question.',
    '---',
    input.request,
  ].join('\n');
}

export function renderDelivery(trigger: Trigger, threadKey: string): string {
  return `New message from ${trigger.actor.id} on ${threadKey}:\n${trigger.body}`;
}

export function renderAnswer(ticket: Ticket, attention: Attention, answer: string): string {
  return [
    `The person answered the pending question ${attention.id}.`,
    answer,
    '',
    `Continue ticket ${ticket.id} under mandate ${ticket.mandate.id}.`,
  ].join('\n');
}

export function renderAttentionFollowUp(ticket: Ticket, attention: Attention, text: string): string {
  return [
    `The person followed up on ticket ${ticket.id} after question ${attention.id} was settled.`,
    text,
    '',
    `Continue ticket ${ticket.id} under mandate ${ticket.mandate.id}.`,
  ].join('\n');
}

export function renderResume(ticket: Ticket, note: string): string {
  return [`Resume ticket ${ticket.id}: ${ticket.title}`, note].join('\n');
}

export function withPendingInputs(text: string, pending: readonly string[] | undefined): string {
  if (pending === undefined || pending.length === 0) return text;
  return [text, 'Messages received while the person was answering:', ...pending].join('\n\n');
}

export const RECOVERY_NOTE =
  'The host restarted while this assignment was running. Resume from the current worktree state, do not redo finished work, and report the current status.';

export function renderPolicyNotice(policy: Policy, ticket: Ticket): string {
  return [
    `Policy ${policy.version} no longer covers ticket ${ticket.id}'s mandate ${ticket.mandate.id}.`,
    'The live mandate is not revoked, but it is revalidated before any resume. Do not start new work under it; report blocked if you cannot continue.',
  ].join('\n');
}

export function renderReportReply(ticket: Ticket, report: Report): string {
  const summary = clip(report.summary, 1_000);
  if (report.state === 'blocked') {
    return `Ticket ${ticket.id} (${ticket.title}) needs a decision: ${report.question ?? summary}`;
  }
  if (report.state === 'failed') {
    return `Ticket ${ticket.id} (${ticket.title}) failed: ${report.question ?? summary}`;
  }
  if (report.state === 'dropped') {
    return `Ticket ${ticket.id} (${ticket.title}) was dropped: ${summary}`;
  }
  if (report.state === 'waiting') {
    return `Ticket ${ticket.id} (${ticket.title}) is waiting: ${summary}`;
  }
  return `Ticket ${ticket.id} (${ticket.title}) is ready for review: ${summary}`;
}

export function renderCoordinatorNotice(ticket: Ticket, report: Report): string {
  const lines = [
    `Super Agent ticket ${ticket.id} (${clip(ticket.title, TITLE_LIMIT)}) reported ${report.state}.`,
    `summary: ${clip(report.summary, 1_000)}`,
  ];
  if (report.question !== undefined) lines.push(`question: ${report.question}`);
  lines.push(...formatVerdictEvidenceLines(report.evidence));
  lines.push(
    `Read ${ticket.id} with SuperAgentRead for the report history and the worktree diff.`,
  );
  return lines.join('\n');
}

export const REPORT_HISTORY_LIMIT = 20;

export function appendReportHistory(
  history: readonly Report[] | undefined,
  report: Report,
): readonly Report[] {
  const next = [...(history ?? []), report];
  return next.length <= REPORT_HISTORY_LIMIT
    ? next
    : next.slice(next.length - REPORT_HISTORY_LIMIT);
}

export function renderCloseReply(ticket: Ticket, outcome: string, reason: string): string {
  return `Ticket ${ticket.id} (${ticket.title}) ended as ${outcome}: ${clip(reason, 1_000)}`;
}

export function renderPullRequestEnd(
  threadKey: string,
  state: 'merged' | 'closed',
  reason?: string,
): string {
  const outcome = reason ?? (state === 'merged' ? 'merged' : 'closed without merging');
  return `the pull request ${threadKey} was ${outcome}`;
}

export function renderInactiveWorkerQuestion(ticketId: string, inactiveMs: number): string {
  const minutes = Math.max(1, Math.round(inactiveMs / 60_000));
  return `The worker for ticket ${ticketId} has been inactive for ${String(minutes)} minutes; retry or stop?`;
}

export async function workerSessionOf(
  sessions: SuperAgentSessionHost,
  ticket: Ticket,
  recovered: boolean,
): Promise<string> {
  const assignment = ticket.assignment;
  const ref = await sessions.ensureWorker({
    ticketId: ticket.id,
    assignmentId: assignment?.id ?? '',
    title: ticket.title,
    scope: ticket.scope,
    mandateId: ticket.mandate.id,
    threadKey: ticket.subscriptions[0],
    ...(assignment?.workerSessionId === undefined || assignment.workerSessionId.length === 0
      ? {}
      : { previousSessionId: assignment.workerSessionId }),
    recovered,
  });
  return ref.sessionId;
}
