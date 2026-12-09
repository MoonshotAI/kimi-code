import type {
  AcceptMode,
  ActorRef,
  Admission,
  AdmissionRow,
  Assignment,
  Attention,
  Decision,
  Effect,
  Evaluation,
  HealthEntry,
  Mandate,
  MandateBasis,
  Policy,
  PullRequestRef,
  Report,
  Rule,
  SourcePolicy,
  Space,
  Strength,
  Ticket,
  TicketEnd,
  WorkingStateEntry,
  WorkingStateKind,
  WorkingStateScope,
  WorkingStateStatus,
} from '../core/model';
import { policyVersion } from '../core/policy';

export const SUPERAGENT_SCHEMA_VERSION = 3;
export const SUPERAGENT_SEEN_TRIGGER_LIMIT = 4_096;

export type SourceCursor = Readonly<Record<string, unknown>>;

export interface SeenTrigger {
  readonly at: number;
}

export interface SourceState {
  readonly id: string;
  readonly kind: string;
  readonly config: Readonly<Record<string, unknown>>;
  readonly cursor?: SourceCursor;
  readonly enabled: boolean;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly lastPolledAt?: number;
  readonly failures: number;
  readonly lastError?: string;
}

export interface SuperAgentState {
  readonly schemaVersion: number;
  readonly sources: Readonly<Record<string, SourceState>>;
  readonly policy: Policy;
  readonly seenTriggers: Readonly<Record<string, SeenTrigger>>;
  readonly tickets: Readonly<Record<string, Ticket>>;
  readonly spaces: Readonly<Record<string, Space>>;
  readonly evaluations: Readonly<Record<string, Evaluation>>;
  readonly attentions: Readonly<Record<string, Attention>>;
  readonly workingState: Readonly<Record<string, WorkingStateEntry>>;
  readonly effects: Readonly<Record<string, Effect>>;
  readonly pullRequestOutcomes: Readonly<Record<string, PullRequestOutcome>>;
  readonly health: Readonly<Record<string, HealthEntry>>;
  readonly lastEventSeq: number;
}

export interface PullRequestOutcome {
  readonly state: 'merged' | 'closed';
  readonly at: number;
  readonly reason?: string;
  readonly pullRequest?: PullRequestRef;
}

export type SuperAgentStateErrorCode = 'corrupt' | 'incompatible';

export class SuperAgentStateError extends Error {
  readonly code: SuperAgentStateErrorCode;

  constructor(code: SuperAgentStateErrorCode, message: string) {
    super(message);
    this.name = 'SuperAgentStateError';
    this.code = code;
  }
}

export const DEFAULT_SUPERAGENT_POLICY: Policy = Object.freeze({
  version: policyVersion({ acceptMode: 'observe', rules: [], sources: {} }),
  acceptMode: 'observe',
  rules: [],
  sources: {},
});

export function createInitialState(policy: Policy = DEFAULT_SUPERAGENT_POLICY): SuperAgentState {
  return {
    schemaVersion: SUPERAGENT_SCHEMA_VERSION,
    sources: {},
    policy,
    seenTriggers: {},
    tickets: {},
    spaces: {},
    evaluations: {},
    attentions: {},
    workingState: {},
    effects: {},
    pullRequestOutcomes: {},
    health: {},
    lastEventSeq: 0,
  };
}

export interface SourceStateInit {
  readonly id: string;
  readonly kind: string;
  readonly config: Readonly<Record<string, unknown>>;
  readonly cursor?: SourceCursor;
  readonly enabled?: boolean;
  readonly now: number;
}

export function createSourceState(init: SourceStateInit): SourceState {
  return {
    id: init.id,
    kind: init.kind,
    config: init.config,
    ...(init.cursor === undefined ? {} : { cursor: init.cursor }),
    enabled: init.enabled ?? true,
    createdAt: init.now,
    updatedAt: init.now,
    failures: 0,
  };
}

const ACCEPT_MODES = ['off', 'observe', 'auto'] as const;
const STRENGTHS = ['explicit', 'inferred'] as const;
const ADDRESSED_VALUES = ['mention', 'direct'] as const;
const ADMISSION_VALUES = ['ignore', 'inferred', 'explicit'] as const;
const INFERENCE_ADMISSIONS = ['ignore', 'inferred'] as const;
const BASIS_CELLS = ['listedUnaddressed', 'unlistedAddressed', 'unlistedUnaddressed'] as const;
const MANDATE_VIAS = ['addressed', 'followup', 'admission', 'bot', 'operator'] as const;
const REPORT_STATES = ['progress', 'waiting', 'ready', 'blocked', 'failed', 'dropped'] as const;
const ATTENTION_STATUSES = ['pending', 'answered', 'expired'] as const;
const ASSIGNMENT_STATES = ['pending', 'running', 'ended'] as const;
const TICKET_OUTCOMES = ['completed', 'stopped', 'merged', 'closed', 'dropped'] as const;
const EFFECT_KINDS = ['assess', 'launch', 'deliver', 'reply', 'notify', 'resume'] as const;
const EVALUATION_STATES = ['queued', 'running', 'decided'] as const;
const DECISION_KINDS = ['accept', 'stop', 'attach', 'ignore', 'unavailable'] as const;
const HEALTH_STATES = ['ready', 'error'] as const;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function corrupt(detail: string): SuperAgentStateError {
  return new SuperAgentStateError('corrupt', detail);
}

function nonEmptyString(value: unknown, path: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw corrupt(`${path} must be a non-empty string`);
  }
  return value;
}

function stringOf(value: unknown, path: string): string {
  if (typeof value !== 'string') throw corrupt(`${path} must be a string`);
  return value;
}

function optionalString(value: unknown, path: string): string | undefined {
  return value === undefined ? undefined : stringOf(value, path);
}

function finiteNumber(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw corrupt(`${path} must be a finite number`);
  }
  return value;
}

function optionalNumber(value: unknown, path: string): number | undefined {
  return value === undefined ? undefined : finiteNumber(value, path);
}

function positiveInteger(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw corrupt(`${path} must be a positive integer`);
  }
  return value;
}

function nonNegativeInteger(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw corrupt(`${path} must be a non-negative integer`);
  }
  return value;
}

function booleanOf(value: unknown, path: string): boolean {
  if (typeof value !== 'boolean') throw corrupt(`${path} must be a boolean`);
  return value;
}

function enumOf<const T extends string>(
  value: unknown,
  path: string,
  values: readonly T[],
): T {
  if (typeof value !== 'string' || !values.includes(value as T)) {
    throw corrupt(`${path} must be one of ${values.join(', ')}`);
  }
  return value as T;
}

function stringsOf(value: unknown, path: string): readonly string[] {
  if (!Array.isArray(value)) throw corrupt(`${path} must be an array`);
  return value.map((entry, index) => stringOf(entry, `${path}[${String(index)}]`));
}

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function optionalFinite(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function recordOf<T>(value: unknown, field: string): Readonly<Record<string, T>> {
  if (value === undefined) return {};
  if (!isRecord(value)) throw corrupt(`${field} must be an object`);
  for (const [key, entry] of Object.entries(value)) {
    if (!isRecord(entry)) throw corrupt(`${field}.${key} must be an object`);
  }
  return value as Readonly<Record<string, T>>;
}

function keyedRecordsOf<T>(
  value: unknown,
  field: string,
  parse: (entry: unknown, path: string) => T,
  keyOf: (record: T) => string,
): Readonly<Record<string, T>> {
  if (value === undefined) return {};
  if (!isRecord(value)) throw corrupt(`${field} must be an object`);
  const records: Record<string, T> = {};
  for (const [key, entry] of Object.entries(value)) {
    const record = parse(entry, `${field}.${key}`);
    const recordKey = keyOf(record);
    if (recordKey !== key) {
      throw corrupt(`${field}.${key} must be keyed by its id ${recordKey}`);
    }
    records[key] = record;
  }
  return records;
}

function actorOf(value: unknown, path: string): ActorRef {
  if (!isRecord(value)) throw corrupt(`${path} must be an object`);
  const name = optionalString(value['name'], `${path}.name`);
  return {
    source: stringOf(value['source'], `${path}.source`),
    id: stringOf(value['id'], `${path}.id`),
    ...(name === undefined ? {} : { name }),
  };
}

function rulesOf(value: unknown, path: string): readonly Rule[] {
  if (!Array.isArray(value)) throw corrupt(`${path} must be an array`);
  return value.map((entry, index) => {
    const pathOfRule = `${path}[${String(index)}]`;
    if (!isRecord(entry)) throw corrupt(`${pathOfRule} must be an object`);
    return {
      id: nonEmptyString(entry['id'], `${pathOfRule}.id`),
      name: stringOf(entry['name'], `${pathOfRule}.name`),
      enabled: booleanOf(entry['enabled'], `${pathOfRule}.enabled`),
      instruction: stringOf(entry['instruction'], `${pathOfRule}.instruction`),
    };
  });
}

function admissionRowOf(value: unknown, path: string): AdmissionRow {
  if (!isRecord(value)) throw corrupt(`${path} must be an object`);
  const listedUnaddressed =
    value['listedUnaddressed'] === undefined
      ? undefined
      : enumOf(value['listedUnaddressed'], `${path}.listedUnaddressed`, INFERENCE_ADMISSIONS);
  const unlistedAddressed =
    value['unlistedAddressed'] === undefined
      ? undefined
      : enumOf<Admission>(value['unlistedAddressed'], `${path}.unlistedAddressed`, ADMISSION_VALUES);
  const unlistedUnaddressed =
    value['unlistedUnaddressed'] === undefined
      ? undefined
      : enumOf(
          value['unlistedUnaddressed'],
          `${path}.unlistedUnaddressed`,
          INFERENCE_ADMISSIONS,
        );
  return {
    ...(listedUnaddressed === undefined ? {} : { listedUnaddressed }),
    ...(unlistedAddressed === undefined ? {} : { unlistedAddressed }),
    ...(unlistedUnaddressed === undefined ? {} : { unlistedUnaddressed }),
  };
}

function sourcePolicyOf(value: unknown, path: string): SourcePolicy {
  if (!isRecord(value)) throw corrupt(`${path} must be an object`);
  const allowed = value['allowed'];
  const bots = value['bots'];
  const admission = value['admission'];
  if (!Array.isArray(allowed)) throw corrupt(`${path}.allowed must be an array`);
  if (!Array.isArray(bots)) throw corrupt(`${path}.bots must be an array`);
  if (!isRecord(admission)) throw corrupt(`${path}.admission must be an object`);
  const rows: Record<string, AdmissionRow> = {};
  for (const [row, entry] of Object.entries(admission)) {
    rows[row] = admissionRowOf(entry, `${path}.admission.${row}`);
  }
  return {
    allowed: allowed.map((entry, index) => actorOf(entry, `${path}.allowed[${String(index)}]`)),
    bots: bots.map((entry, index) => actorOf(entry, `${path}.bots[${String(index)}]`)),
    admission: rows,
  };
}

export function parsePolicyRecord(value: unknown, path = 'policy'): Policy {
  if (!isRecord(value)) throw corrupt(`${path} must be an object`);
  const acceptMode = enumOf<AcceptMode>(value['acceptMode'], `${path}.acceptMode`, ACCEPT_MODES);
  const version = nonEmptyString(value['version'], `${path}.version`);
  const sources = value['sources'];
  if (!isRecord(sources)) throw corrupt(`${path}.sources must be an object`);
  const parsedSources: Record<string, SourcePolicy> = {};
  for (const [key, entry] of Object.entries(sources)) {
    parsedSources[key] = sourcePolicyOf(entry, `${path}.sources.${key}`);
  }
  return {
    version,
    acceptMode,
    rules: rulesOf(value['rules'], `${path}.rules`),
    sources: parsedSources,
  };
}

export function parseSourceRecord(value: unknown, path: string, id?: string): SourceState {
  if (!isRecord(value)) throw corrupt(`${path} must be an object`);
  const config = value['config'];
  if (config !== undefined && !isRecord(config)) throw corrupt(`${path}.config must be an object`);
  const cursor = value['cursor'];
  if (cursor !== undefined && !isRecord(cursor)) throw corrupt(`${path}.cursor must be an object`);
  const lastPolledAt = optionalFinite(value['lastPolledAt']);
  const lastError = value['lastError'];
  return {
    id: id ?? nonEmptyString(value['id'], `${path}.id`),
    kind: nonEmptyString(value['kind'], `${path}.kind`),
    config: isRecord(config) ? config : {},
    ...(isRecord(cursor) ? { cursor } : {}),
    enabled: value['enabled'] !== false,
    createdAt: finiteOr(value['createdAt'], 0),
    updatedAt: finiteOr(value['updatedAt'], 0),
    ...(lastPolledAt === undefined ? {} : { lastPolledAt }),
    failures: Math.max(0, Math.trunc(finiteOr(value['failures'], 0))),
    ...(typeof lastError === 'string' ? { lastError } : {}),
  };
}

function sourcesOf(value: unknown): Readonly<Record<string, SourceState>> {
  const record = recordOf(value, 'sources');
  const sources: Record<string, SourceState> = {};
  for (const [id, entry] of Object.entries(record)) {
    sources[id] = parseSourceRecord(entry, `sources.${id}`, id);
  }
  return sources;
}

function mandateBasisOf(value: unknown, path: string): MandateBasis {
  if (!isRecord(value)) throw corrupt(`${path} must be an object`);
  const via = enumOf(value['via'], `${path}.via`, MANDATE_VIAS);
  const scope = optionalString(value['scope'], `${path}.scope`);
  const row = optionalString(value['row'], `${path}.row`);
  const cell =
    value['cell'] === undefined ? undefined : enumOf(value['cell'], `${path}.cell`, BASIS_CELLS);
  const sender = optionalString(value['sender'], `${path}.sender`);
  const addressed =
    value['addressed'] === undefined
      ? undefined
      : enumOf(value['addressed'], `${path}.addressed`, ADDRESSED_VALUES);
  const observation = value['observation'];
  let parsedObservation: { readonly mode: AcceptMode } | undefined;
  if (observation !== undefined) {
    if (!isRecord(observation)) throw corrupt(`${path}.observation must be an object`);
    parsedObservation = {
      mode: enumOf<AcceptMode>(
        observation['mode'],
        `${path}.observation.mode`,
        ACCEPT_MODES,
      ),
    };
  }
  return {
    via,
    ...(scope === undefined ? {} : { scope }),
    ...(row === undefined ? {} : { row }),
    ...(cell === undefined ? {} : { cell }),
    ...(sender === undefined ? {} : { sender }),
    ...(addressed === undefined ? {} : { addressed }),
    ...(parsedObservation === undefined ? {} : { observation: parsedObservation }),
  };
}

function mandateOf(value: unknown, path: string): Mandate {
  if (!isRecord(value)) throw corrupt(`${path} must be an object`);
  return {
    id: nonEmptyString(value['id'], `${path}.id`),
    policyVersion: stringOf(value['policyVersion'], `${path}.policyVersion`),
    scope: stringOf(value['scope'], `${path}.scope`),
    strength: enumOf<Strength>(value['strength'], `${path}.strength`, STRENGTHS),
    rules: stringsOf(value['rules'], `${path}.rules`),
    actor: actorOf(value['actor'], `${path}.actor`),
    source: nonEmptyString(value['source'], `${path}.source`),
    basis: mandateBasisOf(value['basis'], `${path}.basis`),
  };
}

function pullRequestOf(value: unknown, path: string): PullRequestRef {
  if (!isRecord(value)) throw corrupt(`${path} must be an object`);
  return {
    repo: nonEmptyString(value['repo'], `${path}.repo`),
    number: positiveInteger(value['number'], `${path}.number`),
  };
}

function reportOf(value: unknown, path: string): Report {
  if (!isRecord(value)) throw corrupt(`${path} must be an object`);
  const question = optionalString(value['question'], `${path}.question`);
  const pullRequest = value['pullRequest'];
  return {
    state: enumOf(value['state'], `${path}.state`, REPORT_STATES),
    summary: stringOf(value['summary'], `${path}.summary`),
    ...(question === undefined ? {} : { question }),
    ...(pullRequest === undefined
      ? {}
      : { pullRequest: pullRequestOf(pullRequest, `${path}.pullRequest`) }),
    at: finiteNumber(value['at'], `${path}.at`),
  };
}

export function parseAttentionRecord(value: unknown, path = 'attention'): Attention {
  if (!isRecord(value)) throw corrupt(`${path} must be an object`);
  const answer = optionalString(value['answer'], `${path}.answer`);
  const followUps = value['followUps'];
  const expiresAt = optionalNumber(value['expiresAt'], `${path}.expiresAt`);
  return {
    id: nonEmptyString(value['id'], `${path}.id`),
    question: stringOf(value['question'], `${path}.question`),
    since: finiteNumber(value['since'], `${path}.since`),
    status: enumOf(value['status'], `${path}.status`, ATTENTION_STATUSES),
    ...(answer === undefined ? {} : { answer }),
    ...(followUps === undefined ? {} : { followUps: stringsOf(followUps, `${path}.followUps`) }),
    ...(expiresAt === undefined ? {} : { expiresAt }),
  };
}

const WORKING_STATE_KINDS = ['correction', 'constraint', 'open_question'] as const;
const WORKING_STATE_STATUSES = ['active', 'superseded', 'closed'] as const;

function workingStateScopeOf(value: unknown, path: string): WorkingStateScope {
  if (!isRecord(value)) throw corrupt(`${path} must be an object`);
  const kind = value['kind'];
  if (kind === 'global') return { kind: 'global' };
  if (kind === 'thread') {
    return { kind: 'thread', threadKey: nonEmptyString(value['threadKey'], `${path}.threadKey`) };
  }
  if (kind === 'ticket') {
    return { kind: 'ticket', ticketId: nonEmptyString(value['ticketId'], `${path}.ticketId`) };
  }
  if (kind === 'space') {
    return { kind: 'space', spaceId: nonEmptyString(value['spaceId'], `${path}.spaceId`) };
  }
  throw corrupt(`${path}.kind must be global, thread, ticket or space`);
}

export function parseWorkingStateRecord(
  value: unknown,
  path = 'workingState',
): WorkingStateEntry {
  if (!isRecord(value)) throw corrupt(`${path} must be an object`);
  const replaces = optionalString(value['replaces'], `${path}.replaces`);
  const expiresAt = optionalNumber(value['expiresAt'], `${path}.expiresAt`);
  return {
    id: nonEmptyString(value['id'], `${path}.id`),
    kind: enumOf<WorkingStateKind>(value['kind'], `${path}.kind`, WORKING_STATE_KINDS),
    scope: workingStateScopeOf(value['scope'], `${path}.scope`),
    text: stringOf(value['text'], `${path}.text`),
    ...(replaces === undefined ? {} : { replaces }),
    status: enumOf<WorkingStateStatus>(value['status'], `${path}.status`, WORKING_STATE_STATUSES),
    createdAt: finiteNumber(value['createdAt'], `${path}.createdAt`),
    updatedAt: finiteNumber(value['updatedAt'], `${path}.updatedAt`),
    ...(expiresAt === undefined ? {} : { expiresAt }),
  };
}

function assignmentOf(value: unknown, path: string): Assignment {
  if (!isRecord(value)) throw corrupt(`${path} must be an object`);
  const startedAt = optionalNumber(value['startedAt'], `${path}.startedAt`);
  const endedAt = optionalNumber(value['endedAt'], `${path}.endedAt`);
  return {
    id: nonEmptyString(value['id'], `${path}.id`),
    workerSessionId: stringOf(value['workerSessionId'], `${path}.workerSessionId`),
    state: enumOf(value['state'], `${path}.state`, ASSIGNMENT_STATES),
    ...(startedAt === undefined ? {} : { startedAt }),
    ...(endedAt === undefined ? {} : { endedAt }),
  };
}

function ticketEndOf(value: unknown, path: string): TicketEnd {
  if (!isRecord(value)) throw corrupt(`${path} must be an object`);
  return {
    at: finiteNumber(value['at'], `${path}.at`),
    outcome: enumOf(value['outcome'], `${path}.outcome`, TICKET_OUTCOMES),
    reason: stringOf(value['reason'], `${path}.reason`),
  };
}

const PULL_REQUEST_OUTCOMES = ['merged', 'closed'] as const;

export function pullRequestOutcomeOf(value: unknown, path: string): PullRequestOutcome {
  if (!isRecord(value)) throw corrupt(`${path} must be an object`);
  const reason = optionalString(value['reason'], `${path}.reason`);
  const pullRequest = value['pullRequest'];
  return {
    state: enumOf(value['state'], `${path}.state`, PULL_REQUEST_OUTCOMES),
    at: finiteNumber(value['at'], `${path}.at`),
    ...(reason === undefined ? {} : { reason }),
    ...(pullRequest === undefined
      ? {}
      : { pullRequest: pullRequestOf(pullRequest, `${path}.pullRequest`) }),
  };
}

export function pullRequestOutcomesOf(
  value: unknown,
): Readonly<Record<string, PullRequestOutcome>> {
  if (value === undefined) return {};
  if (!isRecord(value)) throw corrupt('pullRequestOutcomes must be an object');
  const outcomes: Record<string, PullRequestOutcome> = {};
  for (const [ticketId, entry] of Object.entries(value)) {
    outcomes[ticketId] = pullRequestOutcomeOf(entry, `pullRequestOutcomes.${ticketId}`);
  }
  return outcomes;
}

export interface SeenTriggerEntry {
  readonly key: string;
  readonly at: number;
}

export function seenTriggerEntriesOf(value: unknown, path: string): readonly SeenTriggerEntry[] {
  if (!Array.isArray(value)) throw corrupt(`${path} must be an array`);
  return value.map((entry, index) => {
    if (!isRecord(entry)) throw corrupt(`${path}[${String(index)}] must be an object`);
    return {
      key: nonEmptyString(entry['key'], `${path}[${String(index)}].key`),
      at: finiteNumber(entry['at'], `${path}[${String(index)}].at`),
    };
  });
}

export function seenTriggersOf(value: unknown): Readonly<Record<string, SeenTrigger>> {
  if (value === undefined) return {};
  if (!isRecord(value)) throw corrupt('seenTriggers must be an object');
  const triggers: Record<string, SeenTrigger> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (key.length === 0) throw corrupt('seenTriggers must not carry an empty key');
    if (!isRecord(entry)) throw corrupt(`seenTriggers.${key} must be an object`);
    triggers[key] = { at: finiteNumber(entry['at'], `seenTriggers.${key}.at`) };
  }
  return triggers;
}

export function rememberSeenTriggers(
  current: Readonly<Record<string, SeenTrigger>>,
  added: readonly SeenTriggerEntry[],
  limit: number = SUPERAGENT_SEEN_TRIGGER_LIMIT,
): Readonly<Record<string, SeenTrigger>> {
  if (added.length === 0) return current;
  const merged = new Map(Object.entries(current));
  for (const entry of added) {
    merged.delete(entry.key);
    merged.set(entry.key, { at: entry.at });
  }
  if (merged.size <= limit) return Object.fromEntries(merged);
  const evicted = [...merged.entries()]
    .toSorted((left, right) => left[1].at - right[1].at || left[0].localeCompare(right[0]))
    .slice(0, merged.size - limit)
    .map(([key]) => key);
  for (const key of evicted) merged.delete(key);
  return Object.fromEntries(merged);
}

export function parseSpaceRecord(value: unknown, path = 'space'): Space {
  if (!isRecord(value)) throw corrupt(`${path} must be an object`);
  const goal = optionalString(value['goal'], `${path}.goal`);
  const projects = value['projects'];
  const context = optionalString(value['context'], `${path}.context`);
  return {
    id: nonEmptyString(value['id'], `${path}.id`),
    name: nonEmptyString(value['name'], `${path}.name`),
    ...(goal === undefined ? {} : { goal }),
    ...(projects === undefined ? {} : { projects: stringsOf(projects, `${path}.projects`) }),
    ...(context === undefined ? {} : { context }),
    createdAt: finiteNumber(value['createdAt'], `${path}.createdAt`),
    updatedAt: finiteNumber(value['updatedAt'], `${path}.updatedAt`),
  };
}

export function parseTicketRecord(value: unknown, path = 'ticket'): Ticket {
  if (!isRecord(value)) throw corrupt(`${path} must be an object`);
  const assignment = value['assignment'];
  const latestReport = value['latestReport'];
  const reportHistory = value['reportHistory'];
  const dispatchSessionId = optionalString(value['dispatchSessionId'], `${path}.dispatchSessionId`);
  const spaceId = optionalString(value['spaceId'], `${path}.spaceId`);
  const pullRequest = value['pullRequest'];
  const attention = value['attention'];
  const pendingInputs = value['pendingInputs'];
  const deliveryError = optionalString(value['deliveryError'], `${path}.deliveryError`);
  const lastHumanInputAt = optionalNumber(value['lastHumanInputAt'], `${path}.lastHumanInputAt`);
  const ended = value['ended'];
  return {
    id: nonEmptyString(value['id'], `${path}.id`),
    title: stringOf(value['title'], `${path}.title`),
    scope: stringOf(value['scope'], `${path}.scope`),
    mandate: mandateOf(value['mandate'], `${path}.mandate`),
    createdAt: finiteNumber(value['createdAt'], `${path}.createdAt`),
    updatedAt: finiteNumber(value['updatedAt'], `${path}.updatedAt`),
    subscriptions: stringsOf(value['subscriptions'], `${path}.subscriptions`),
    ...(assignment === undefined
      ? {}
      : { assignment: assignmentOf(assignment, `${path}.assignment`) }),
    ...(latestReport === undefined
      ? {}
      : { latestReport: reportOf(latestReport, `${path}.latestReport`) }),
    ...(reportHistory === undefined
      ? {}
      : {
          reportHistory: Array.isArray(reportHistory)
            ? reportHistory.map((entry, index) =>
                reportOf(entry, `${path}.reportHistory[${String(index)}]`),
              )
            : [],
        }),
    ...(dispatchSessionId === undefined ? {} : { dispatchSessionId }),
    ...(spaceId === undefined ? {} : { spaceId }),
    ...(pullRequest === undefined
      ? {}
      : { pullRequest: pullRequestOf(pullRequest, `${path}.pullRequest`) }),
    ...(attention === undefined
      ? {}
      : { attention: parseAttentionRecord(attention, `${path}.attention`) }),
    ...(pendingInputs === undefined
      ? {}
      : { pendingInputs: stringsOf(pendingInputs, `${path}.pendingInputs`) }),
    ...(deliveryError === undefined ? {} : { deliveryError }),
    ...(lastHumanInputAt === undefined ? {} : { lastHumanInputAt }),
    ...(ended === undefined ? {} : { ended: ticketEndOf(ended, `${path}.ended`) }),
  };
}

export function parseEffectRecord(value: unknown, path = 'effect'): Effect {
  if (!isRecord(value)) throw corrupt(`${path} must be an object`);
  const payload = value['payload'];
  if (!isRecord(payload)) throw corrupt(`${path}.payload must be an object`);
  const lastError = optionalString(value['lastError'], `${path}.lastError`);
  return {
    id: nonEmptyString(value['id'], `${path}.id`),
    kind: enumOf(value['kind'], `${path}.kind`, EFFECT_KINDS),
    key: nonEmptyString(value['key'], `${path}.key`),
    payload,
    attempts: nonNegativeInteger(value['attempts'], `${path}.attempts`),
    dueAt: finiteNumber(value['dueAt'], `${path}.dueAt`),
    ...(lastError === undefined ? {} : { lastError }),
  };
}

export function parseDecisionRecord(value: unknown, path = 'decision'): Decision {
  if (!isRecord(value)) throw corrupt(`${path} must be an object`);
  const kind = enumOf(value['kind'], `${path}.kind`, DECISION_KINDS);
  if (kind === 'accept') {
    return {
      kind,
      title: stringOf(value['title'], `${path}.title`),
      scope: stringOf(value['scope'], `${path}.scope`),
      reason: stringOf(value['reason'], `${path}.reason`),
      rules: stringsOf(value['rules'], `${path}.rules`),
    };
  }
  if (kind === 'attach') {
    return {
      kind,
      ticketId: nonEmptyString(value['ticketId'], `${path}.ticketId`),
      reason: stringOf(value['reason'], `${path}.reason`),
    };
  }
  if (kind === 'ignore') {
    const wouldAccept = value['wouldAccept'];
    return {
      kind,
      reason: stringOf(value['reason'], `${path}.reason`),
      ...(wouldAccept === undefined
        ? {}
        : { wouldAccept: booleanOf(wouldAccept, `${path}.wouldAccept`) }),
    };
  }
  return { kind, reason: stringOf(value['reason'], `${path}.reason`) };
}

export function parseEvaluationRecord(value: unknown, path = 'evaluation'): Evaluation {
  if (!isRecord(value)) throw corrupt(`${path} must be an object`);
  const deadlineAt = optionalNumber(value['deadlineAt'], `${path}.deadlineAt`);
  const decision = value['decision'];
  return {
    id: nonEmptyString(value['id'], `${path}.id`),
    threadKey: stringOf(value['threadKey'], `${path}.threadKey`),
    triggerIds: stringsOf(value['triggerIds'], `${path}.triggerIds`),
    state: enumOf(value['state'], `${path}.state`, EVALUATION_STATES),
    ...(deadlineAt === undefined ? {} : { deadlineAt }),
    ...(decision === undefined
      ? {}
      : { decision: parseDecisionRecord(decision, `${path}.decision`) }),
  };
}

export function parseHealthRecord(value: unknown, path = 'health'): HealthEntry {
  if (!isRecord(value)) throw corrupt(`${path} must be an object`);
  return {
    key: nonEmptyString(value['key'], `${path}.key`),
    state: enumOf(value['state'], `${path}.state`, HEALTH_STATES),
    detail: stringOf(value['detail'], `${path}.detail`),
    at: finiteNumber(value['at'], `${path}.at`),
  };
}

export function parseState(raw: unknown): SuperAgentState {
  if (!isRecord(raw)) throw corrupt('state must be a JSON object');
  const version = raw['schemaVersion'] === undefined ? 0 : raw['schemaVersion'];
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 0) {
    throw corrupt('schemaVersion must be a non-negative integer');
  }
  if (version > SUPERAGENT_SCHEMA_VERSION) {
    throw new SuperAgentStateError(
      'incompatible',
      `schemaVersion ${String(version)} is newer than the supported ${String(SUPERAGENT_SCHEMA_VERSION)}`,
    );
  }
  const lastEventSeq = raw['lastEventSeq'] === undefined ? 0 : raw['lastEventSeq'];
  if (typeof lastEventSeq !== 'number' || !Number.isSafeInteger(lastEventSeq) || lastEventSeq < 0) {
    throw corrupt('lastEventSeq must be a non-negative integer');
  }
  const policy = raw['policy'];
  return {
    schemaVersion: SUPERAGENT_SCHEMA_VERSION,
    sources: sourcesOf(raw['sources']),
    policy: policy === undefined ? DEFAULT_SUPERAGENT_POLICY : parsePolicyRecord(policy),
    seenTriggers: seenTriggersOf(raw['seenTriggers']),
    tickets: keyedRecordsOf(raw['tickets'], 'tickets', parseTicketRecord, (ticket) => ticket.id),
    spaces: keyedRecordsOf(raw['spaces'], 'spaces', parseSpaceRecord, (space) => space.id),
    evaluations: keyedRecordsOf(
      raw['evaluations'],
      'evaluations',
      parseEvaluationRecord,
      (evaluation) => evaluation.id,
    ),
    attentions: keyedRecordsOf(
      raw['attentions'],
      'attentions',
      parseAttentionRecord,
      (attention) => attention.id,
    ),
    workingState: keyedRecordsOf(
      raw['workingState'],
      'workingState',
      parseWorkingStateRecord,
      (entry) => entry.id,
    ),
    effects: keyedRecordsOf(raw['effects'], 'effects', parseEffectRecord, (effect) => effect.id),
    pullRequestOutcomes: pullRequestOutcomesOf(raw['pullRequestOutcomes']),
    health: keyedRecordsOf(raw['health'], 'health', parseHealthRecord, (entry) => entry.key),
    lastEventSeq,
  };
}
