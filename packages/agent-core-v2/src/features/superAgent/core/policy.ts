import { createHash } from 'node:crypto';

import type {
  Admission,
  AdmissionRow,
  ActorRef,
  GateReason,
  GateScope,
  Mandate,
  MandateBasis,
  Policy,
  Strength,
  Thread,
  Ticket,
  Trigger,
} from './model';

export type AdmissionCell = keyof AdmissionRow;

export const ADMISSION_DEFAULTS: Readonly<Record<AdmissionCell, Admission>> = {
  listedUnaddressed: 'inferred',
  unlistedAddressed: 'ignore',
  unlistedUnaddressed: 'ignore',
};

const STRENGTH: Readonly<Record<Admission, number>> = {
  ignore: 0,
  inferred: 1,
  explicit: 2,
};

export interface MandateScope {
  readonly listened: boolean;
  readonly row?: string;
  readonly allowed: boolean;
  readonly botAllowed: boolean;
  readonly enabledRules: ReadonlySet<string>;
}

export type GateResultAdmissible = {
  readonly admissible: true;
  readonly strength: Strength;
  readonly basis: MandateBasis;
};

export type GateResultRefused = {
  readonly admissible: false;
  readonly reason: GateReason;
};

export type SuperAgentGateResult = GateResultAdmissible | GateResultRefused;

function sameName(left: string, right: string): boolean {
  return left.toLowerCase() === right.toLowerCase();
}

export function sameActor(left: ActorRef, right: ActorRef): boolean {
  return left.source === right.source && sameName(left.id, right.id);
}

export function allowedSender(policy: Policy, actor: ActorRef): boolean {
  return policy.sources[actor.source]?.allowed.some((entry) => sameName(entry.id, actor.id)) ?? false;
}

export function listedBot(policy: Policy, actor: ActorRef): boolean {
  return policy.sources[actor.source]?.bots.some((entry) => sameName(entry.id, actor.id)) ?? false;
}

export function admissionOf(
  policy: Policy,
  source: string,
  row: string | undefined,
  cell: AdmissionCell,
): Admission {
  const value = row === undefined ? undefined : policy.sources[source]?.admission[row]?.[cell];
  return value ?? ADMISSION_DEFAULTS[cell];
}

function participating(thread: Thread, tickets: readonly Ticket[]): boolean {
  const members = new Set([...thread.subscriptions, ...thread.ticketIds]);
  return tickets.some(
    (ticket) =>
      ticket.ended === undefined && members.has(ticket.id) && !thread.context.includes(ticket.id),
  );
}

function refused(reason: GateReason): GateResultRefused {
  return { admissible: false, reason };
}

function admissible(strength: Strength, basis: MandateBasis): GateResultAdmissible {
  return { admissible: true, strength, basis };
}

function recordedScope(trigger: Trigger, scope: GateScope): Pick<MandateBasis, 'scope' | 'row'> {
  return {
    scope: scope.scopeId,
    row: scope.row,
  };
}

function machineGate(policy: Policy, trigger: Trigger, scope: GateScope): SuperAgentGateResult {
  const bot = trigger.actor.id.length > 0 ? listedBot(policy, trigger.actor) : false;
  if (trigger.actor.id.length > 0 && !bot) return refused('not_human');
  if (!scope.listened || !(trigger.addressed !== false || scope.observed)) return refused('not_human');
  if (bot) {
    if (policy.acceptMode === 'off') return refused('admission_ignored');
    return admissible('inferred', {
      ...recordedScope(trigger, scope),
      via: 'bot',
      sender: trigger.actor.id,
      addressed: trigger.addressed === false ? undefined : trigger.addressed,
      observation: { mode: policy.acceptMode },
    });
  }
  const admission = admissionOf(policy, trigger.source, scope.row, 'unlistedUnaddressed');
  if (admission !== 'inferred' || policy.acceptMode === 'off') return refused('admission_ignored');
  return admissible('inferred', {
    ...recordedScope(trigger, scope),
    via: 'admission',
    cell: 'unlistedUnaddressed',
    observation: { mode: policy.acceptMode },
  });
}

export function gate(
  policy: Policy,
  trigger: Trigger,
  thread: Thread,
  tickets: readonly Ticket[],
  scope: GateScope,
): SuperAgentGateResult {
  if (!trigger.human) return machineGate(policy, trigger, scope);
  const allowed = allowedSender(policy, trigger.actor);
  const addressed = trigger.addressed !== false;
  const cell: AdmissionCell = allowed
    ? 'listedUnaddressed'
    : addressed
      ? 'unlistedAddressed'
      : 'unlistedUnaddressed';
  const receivable = addressed || (scope.listened && scope.observed);
  const admission = receivable ? admissionOf(policy, trigger.source, scope.row, cell) : 'ignore';
  const recorded = {
    ...recordedScope(trigger, scope),
    ...(allowed ? { sender: trigger.actor.id } : {}),
  };
  if (allowed && addressed) {
    return admissible('explicit', {
      ...recorded,
      via: 'addressed',
      addressed: trigger.addressed,
    });
  }
  if (admission === 'explicit') {
    return admissible('explicit', {
      ...recorded,
      via: 'admission',
      cell,
      addressed: trigger.addressed === false ? undefined : trigger.addressed,
    });
  }
  if (
    !(trigger.addressed === 'direct' && !allowed) &&
    (allowed || policy.acceptMode === 'auto') &&
    participating(thread, tickets)
  ) {
    return admissible(allowed ? 'explicit' : 'inferred', {
      ...recorded,
      via: 'followup',
    });
  }
  if (admission === 'inferred' && policy.acceptMode !== 'off') {
    return admissible('inferred', {
      ...recorded,
      via: 'admission',
      cell,
      addressed: trigger.addressed === false ? undefined : trigger.addressed,
      observation: { mode: policy.acceptMode },
    });
  }
  if (!allowed) return refused('not_a_member');
  if (receivable && admission === 'ignore') return refused('admission_ignored');
  return refused('no_mention');
}

function rulesOn(rules: readonly string[] | undefined, enabled: ReadonlySet<string>): boolean {
  return (rules ?? []).every((id) => enabled.has(id));
}

export function revalidate(policy: Policy, mandate: Mandate, scope: MandateScope): boolean {
  if (mandate.basis.via === 'operator') return true;
  if (!scope.listened) return false;
  if (mandate.basis.via === 'followup') {
    if (mandate.strength === 'explicit') return scope.allowed;
    return policy.acceptMode === 'auto' && rulesOn(mandate.rules, scope.enabledRules);
  }
  if (mandate.basis.via === 'bot' && !scope.botAllowed) return false;
  if (mandate.basis.via === 'admission') {
    const cell = mandate.basis.cell;
    if (cell === undefined) return false;
    if (cell === 'unlistedAddressed' && scope.allowed) return true;
    const effective: AdmissionCell =
      cell === 'unlistedUnaddressed' && scope.allowed ? 'listedUnaddressed' : cell;
    if (effective === 'listedUnaddressed' && !scope.allowed) return false;
    const admission = admissionOf(policy, mandate.source, scope.row, effective);
    if (STRENGTH[admission] < STRENGTH[mandate.strength]) return false;
    if (mandate.strength === 'explicit') return true;
  } else if (mandate.basis.via !== 'bot' && !scope.allowed) {
    return false;
  }
  if (
    (mandate.basis.via === 'admission' || mandate.basis.via === 'bot') &&
    mandate.basis.observation !== undefined
  ) {
    return policy.acceptMode === 'auto' && rulesOn(mandate.rules, scope.enabledRules);
  }
  return true;
}

const POLICY_VERSION_DIGEST_LENGTH = 16;

export function policyVersion(policy: Omit<Policy, 'version'>): string {
  const content = JSON.stringify({
    acceptMode: policy.acceptMode,
    rules: policy.rules,
    sources: policy.sources,
  });
  return createHash('sha256').update(content).digest('hex').slice(0, POLICY_VERSION_DIGEST_LENGTH);
}

export type PolicyOrigin = 'config' | 'api';

const POLICY_ORIGIN_PREFIX: Readonly<Record<PolicyOrigin, string>> = {
  config: 'config@',
  api: 'api@',
};

export function policyWithOrigin(policy: Omit<Policy, 'version'>, origin: PolicyOrigin): Policy {
  return { ...policy, version: `${POLICY_ORIGIN_PREFIX[origin]}${policyVersion(policy)}` };
}

export function policyOriginOf(policy: Policy): PolicyOrigin | undefined {
  if (policy.version.startsWith(POLICY_ORIGIN_PREFIX.config)) return 'config';
  if (policy.version.startsWith(POLICY_ORIGIN_PREFIX.api)) return 'api';
  return undefined;
}
