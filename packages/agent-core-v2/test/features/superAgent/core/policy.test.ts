import { describe, expect, it } from 'bun:test';

import type {
  AcceptMode,
  ActorRef,
  Addressed,
  AdmissionRow,
  GateScope,
  Mandate,
  Policy,
  Rule,
  Thread,
  Ticket,
  Trigger,
} from '#/features/superAgent/core/model';
import {
  gate,
  policyOriginOf,
  policyVersion,
  policyWithOrigin,
  revalidate,
  type MandateScope,
  type SuperAgentGateResult,
} from '#/features/superAgent/core/policy';

const SOURCE = 'github';
const ROW = 'issue';

function ref(id: string): ActorRef {
  return { source: SOURCE, id };
}

function makePolicy(
  options: {
    acceptMode?: AcceptMode;
    allowed?: readonly string[];
    bots?: readonly string[];
    admission?: AdmissionRow;
    rules?: readonly Rule[];
  } = {},
): Policy {
  return {
    version: 'v1',
    acceptMode: options.acceptMode ?? 'observe',
    rules: options.rules ?? [],
    sources: {
      [SOURCE]: {
        allowed: (options.allowed ?? ['alice']).map(ref),
        bots: (options.bots ?? ['dependabot']).map(ref),
        admission: { [ROW]: options.admission ?? {} },
      },
    },
  };
}

function makeTrigger(
  options: { human?: boolean; id?: string; addressed?: Addressed | false } = {},
): Trigger {
  return {
    id: 'trigger-1',
    source: SOURCE,
    externalId: 'external-1',
    threadKey: 'issue#1',
    actor: ref(options.id ?? (options.human === false ? 'dependabot' : 'alice')),
    human: options.human ?? true,
    addressed: options.addressed ?? 'mention',
    body: 'please fix the parser',
    receivedAt: 1,
  };
}

function makeThread(
  options: {
    ticketIds?: readonly string[];
    subscriptions?: readonly string[];
    context?: readonly string[];
  } = {},
): Thread {
  return {
    key: 'issue#1',
    source: SOURCE,
    ticketIds: options.ticketIds ?? [],
    subscriptions: options.subscriptions ?? [],
    context: options.context ?? [],
  };
}

function makeScope(options: Partial<GateScope> = {}): GateScope {
  return { listened: true, observed: false, scopeId: ROW, row: ROW, ...options };
}

const NO_TICKETS: readonly Ticket[] = [];
const PARTICIPATING_THREAD = makeThread({ subscriptions: ['ticket-1'] });

function makeTicket(id: string, ended = false): Ticket {
  return {
    id,
    title: 'Fix the parser',
    scope: ROW,
    mandate: {
      id: `mandate-${id}`,
      policyVersion: 'v1',
      scope: ROW,
      strength: 'explicit',
      rules: [],
      actor: ref('alice'),
      source: SOURCE,
      basis: { via: 'addressed' },
    },
    createdAt: 1,
    updatedAt: 1,
    subscriptions: ['issue#1'],
    ...(ended ? { ended: { at: 2, outcome: 'closed' as const, reason: 'done' } } : {}),
  };
}

const LIVE_TICKETS: readonly Ticket[] = [makeTicket('ticket-1')];
const ENDED_TICKETS: readonly Ticket[] = [makeTicket('ticket-1', true)];

interface GateCase {
  readonly name: string;
  readonly policy: Policy;
  readonly trigger: Trigger;
  readonly thread?: Thread;
  readonly tickets?: readonly Ticket[];
  readonly scope?: GateScope;
  readonly expected: SuperAgentGateResult;
}

const gateCases: readonly GateCase[] = [
  {
    name: 'admits an allowed sender that addresses the agent',
    policy: makePolicy(),
    trigger: makeTrigger({ addressed: 'mention' }),
    expected: {
      admissible: true,
      strength: 'explicit',
      basis: { via: 'addressed', scope: ROW, row: ROW, sender: 'alice', addressed: 'mention' },
    },
  },
  {
    name: 'admits an unlisted sender through an explicit admission cell',
    policy: makePolicy({ admission: { unlistedAddressed: 'explicit' } }),
    trigger: makeTrigger({ id: 'mallory', addressed: 'mention' }),
    expected: {
      admissible: true,
      strength: 'explicit',
      basis: {
        via: 'admission',
        scope: ROW,
        row: ROW,
        cell: 'unlistedAddressed',
        addressed: 'mention',
      },
    },
  },
  {
    name: 'refuses an unlisted addressed sender with the default admission',
    policy: makePolicy(),
    trigger: makeTrigger({ id: 'mallory', addressed: 'mention' }),
    expected: { admissible: false, reason: 'not_a_member' },
  },
  {
    name: 'treats a listed follow-up on a participating thread as explicit',
    policy: makePolicy(),
    trigger: makeTrigger({ addressed: false }),
    thread: PARTICIPATING_THREAD,
    tickets: LIVE_TICKETS,
    scope: makeScope({ observed: true }),
    expected: {
      admissible: true,
      strength: 'explicit',
      basis: { via: 'followup', scope: ROW, row: ROW, sender: 'alice' },
    },
  },
  {
    name: 'refuses an unlisted follow-up in observe mode',
    policy: makePolicy({ acceptMode: 'observe' }),
    trigger: makeTrigger({ id: 'mallory', addressed: 'mention' }),
    thread: PARTICIPATING_THREAD,
    tickets: LIVE_TICKETS,
    expected: { admissible: false, reason: 'not_a_member' },
  },
  {
    name: 'treats an unlisted follow-up as inferred in auto mode',
    policy: makePolicy({ acceptMode: 'auto' }),
    trigger: makeTrigger({ id: 'mallory', addressed: 'mention' }),
    thread: PARTICIPATING_THREAD,
    tickets: LIVE_TICKETS,
    expected: {
      admissible: true,
      strength: 'inferred',
      basis: { via: 'followup', scope: ROW, row: ROW },
    },
  },
  {
    name: 'keeps an unlisted follow-up on an admission cell that grants it',
    policy: makePolicy({ acceptMode: 'observe', admission: { unlistedAddressed: 'inferred' } }),
    trigger: makeTrigger({ id: 'mallory', addressed: 'mention' }),
    thread: PARTICIPATING_THREAD,
    tickets: LIVE_TICKETS,
    expected: {
      admissible: true,
      strength: 'inferred',
      basis: {
        via: 'admission',
        scope: ROW,
        row: ROW,
        cell: 'unlistedAddressed',
        addressed: 'mention',
        observation: { mode: 'observe' },
      },
    },
  },
  {
    name: 'does not treat an unlisted direct message as a follow-up',
    policy: makePolicy({ acceptMode: 'observe' }),
    trigger: makeTrigger({ id: 'mallory', addressed: 'direct' }),
    thread: PARTICIPATING_THREAD,
    tickets: LIVE_TICKETS,
    expected: { admissible: false, reason: 'not_a_member' },
  },
  {
    name: 'refuses an inferred follow-up in off mode',
    policy: makePolicy({ acceptMode: 'off' }),
    trigger: makeTrigger({ id: 'mallory', addressed: 'mention' }),
    thread: PARTICIPATING_THREAD,
    tickets: LIVE_TICKETS,
    expected: { admissible: false, reason: 'not_a_member' },
  },
  {
    name: 'does not treat a thread as participating once its ticket ended',
    policy: makePolicy({ acceptMode: 'observe' }),
    trigger: makeTrigger({ addressed: false }),
    thread: PARTICIPATING_THREAD,
    tickets: ENDED_TICKETS,
    scope: makeScope({ observed: true }),
    expected: {
      admissible: true,
      strength: 'inferred',
      basis: {
        via: 'admission',
        scope: ROW,
        row: ROW,
        cell: 'listedUnaddressed',
        addressed: undefined,
        sender: 'alice',
        observation: { mode: 'observe' },
      },
    },
  },
  {
    name: 'admits a listed bot as inferred',
    policy: makePolicy({ acceptMode: 'observe' }),
    trigger: makeTrigger({ human: false, id: 'dependabot', addressed: 'mention' }),
    expected: {
      admissible: true,
      strength: 'inferred',
      basis: {
        via: 'bot',
        scope: ROW,
        row: ROW,
        sender: 'dependabot',
        addressed: 'mention',
        observation: { mode: 'observe' },
      },
    },
  },
  {
    name: 'refuses a listed bot in off mode',
    policy: makePolicy({ acceptMode: 'off' }),
    trigger: makeTrigger({ human: false, id: 'dependabot', addressed: 'mention' }),
    expected: { admissible: false, reason: 'admission_ignored' },
  },
  {
    name: 'admits a listed unaddressed sender through the inferred admission default',
    policy: makePolicy(),
    trigger: makeTrigger({ addressed: false }),
    scope: makeScope({ observed: true }),
    expected: {
      admissible: true,
      strength: 'inferred',
      basis: {
        via: 'admission',
        scope: ROW,
        row: ROW,
        cell: 'listedUnaddressed',
        addressed: undefined,
        sender: 'alice',
        observation: { mode: 'observe' },
      },
    },
  },
  {
    name: 'admits the inferred admission default in auto mode',
    policy: makePolicy({ acceptMode: 'auto' }),
    trigger: makeTrigger({ addressed: false }),
    scope: makeScope({ observed: true }),
    expected: {
      admissible: true,
      strength: 'inferred',
      basis: {
        via: 'admission',
        scope: ROW,
        row: ROW,
        cell: 'listedUnaddressed',
        addressed: undefined,
        sender: 'alice',
        observation: { mode: 'auto' },
      },
    },
  },
  {
    name: 'refuses the inferred admission default in off mode',
    policy: makePolicy({ acceptMode: 'off' }),
    trigger: makeTrigger({ addressed: false }),
    scope: makeScope({ observed: true }),
    expected: { admissible: false, reason: 'no_mention' },
  },
  {
    name: 'refuses an unaddressed message the scope does not observe',
    policy: makePolicy(),
    trigger: makeTrigger({ addressed: false }),
    expected: { admissible: false, reason: 'no_mention' },
  },
  {
    name: 'honours an admission cell that turns a listed sender down',
    policy: makePolicy({ admission: { listedUnaddressed: 'ignore' } }),
    trigger: makeTrigger({ addressed: false }),
    scope: makeScope({ observed: true }),
    expected: { admissible: false, reason: 'admission_ignored' },
  },
];

describe('gate', () => {
  for (const testCase of gateCases) {
    it(testCase.name, () => {
      const result = gate(
        testCase.policy,
        testCase.trigger,
        testCase.thread ?? makeThread(),
        testCase.tickets ?? NO_TICKETS,
        testCase.scope ?? makeScope(),
      );
      expect(result).toEqual(testCase.expected);
    });
  }

  it('does not admit inferred candidates from an unlistened source', () => {
    const bot = gate(
      makePolicy(),
      makeTrigger({ human: false, id: 'dependabot', addressed: 'mention' }),
      makeThread(),
      NO_TICKETS,
      makeScope({ listened: false }),
    );
    expect(bot.admissible).toBe(false);

    const sender = gate(
      makePolicy(),
      makeTrigger({ addressed: false }),
      makeThread(),
      NO_TICKETS,
      makeScope({ listened: false, observed: true }),
    );
    expect(sender.admissible).toBe(false);
  });

  it('refuses an anonymous machine trigger', () => {
    const result = gate(
      makePolicy(),
      makeTrigger({ human: false, id: '', addressed: 'mention' }),
      makeThread(),
      NO_TICKETS,
      makeScope(),
    );
    expect(result.admissible).toBe(false);
  });
});

function makeMandate(overrides: Partial<Mandate> = {}): Mandate {
  return {
    id: 'mandate-1',
    policyVersion: 'v1',
    scope: ROW,
    strength: 'inferred',
    rules: ['fix-parser'],
    actor: ref('alice'),
    source: SOURCE,
    basis: { via: 'addressed' },
    ...overrides,
  };
}

function makeMandateScope(overrides: Partial<MandateScope> = {}): MandateScope {
  return {
    listened: true,
    row: ROW,
    allowed: true,
    botAllowed: false,
    enabledRules: new Set(['fix-parser']),
    ...overrides,
  };
}

interface RevalidateCase {
  readonly name: string;
  readonly policy: Policy;
  readonly mandate: Mandate;
  readonly scope: MandateScope;
  readonly expected: boolean;
}

const revalidateCases: readonly RevalidateCase[] = [
  {
    name: 'refuses a mandate whose sender left the allowlist',
    policy: makePolicy({ acceptMode: 'observe' }),
    mandate: makeMandate({
      strength: 'explicit',
      rules: [],
      basis: { via: 'addressed', sender: 'alice', addressed: 'mention' },
    }),
    scope: makeMandateScope({ allowed: false }),
    expected: false,
  },
  {
    name: 'refuses an inferred follow-up outside auto mode',
    policy: makePolicy({ acceptMode: 'observe' }),
    mandate: makeMandate({ strength: 'inferred', basis: { via: 'followup' } }),
    scope: makeMandateScope(),
    expected: false,
  },
  {
    name: 'refuses an inferred follow-up when the matched rule is disabled',
    policy: makePolicy({ acceptMode: 'auto' }),
    mandate: makeMandate({ strength: 'inferred', basis: { via: 'followup' } }),
    scope: makeMandateScope({ enabledRules: new Set() }),
    expected: false,
  },
  {
    name: 'refuses an explicit follow-up after the sender is removed',
    policy: makePolicy({ acceptMode: 'off' }),
    mandate: makeMandate({
      strength: 'explicit',
      rules: [],
      basis: { via: 'followup', sender: 'alice' },
    }),
    scope: makeMandateScope({ allowed: false }),
    expected: false,
  },
  {
    name: 'keeps an explicit follow-up while the sender stays allowed',
    policy: makePolicy({ acceptMode: 'off' }),
    mandate: makeMandate({
      strength: 'explicit',
      rules: [],
      basis: { via: 'followup', sender: 'alice' },
    }),
    scope: makeMandateScope({ allowed: true }),
    expected: true,
  },
  {
    name: 'refuses an explicit admission mandate after the cell drops to ignore',
    policy: makePolicy({ acceptMode: 'observe', admission: { listedUnaddressed: 'ignore' } }),
    mandate: makeMandate({
      strength: 'explicit',
      rules: [],
      basis: { via: 'admission', cell: 'listedUnaddressed', addressed: 'mention' },
    }),
    scope: makeMandateScope(),
    expected: false,
  },
  {
    name: 'refuses an inferred admission mandate after the cell drops to ignore',
    policy: makePolicy({ acceptMode: 'auto', admission: { listedUnaddressed: 'ignore' } }),
    mandate: makeMandate({
      strength: 'inferred',
      basis: { via: 'admission', cell: 'listedUnaddressed', observation: { mode: 'auto' } },
    }),
    scope: makeMandateScope(),
    expected: false,
  },
  {
    name: 'keeps an inferred admission mandate in auto mode',
    policy: makePolicy({ acceptMode: 'auto' }),
    mandate: makeMandate({
      strength: 'inferred',
      basis: { via: 'admission', cell: 'listedUnaddressed', observation: { mode: 'auto' } },
    }),
    scope: makeMandateScope(),
    expected: true,
  },
  {
    name: 'refuses a bot mandate after the bot leaves the list',
    policy: makePolicy({ acceptMode: 'auto' }),
    mandate: makeMandate({
      strength: 'inferred',
      basis: { via: 'bot', sender: 'dependabot', observation: { mode: 'auto' } },
    }),
    scope: makeMandateScope(),
    expected: false,
  },
  {
    name: 'keeps a bot mandate while the bot stays listed in auto mode',
    policy: makePolicy({ acceptMode: 'auto' }),
    mandate: makeMandate({
      strength: 'inferred',
      basis: { via: 'bot', sender: 'dependabot', observation: { mode: 'auto' } },
    }),
    scope: makeMandateScope({ botAllowed: true }),
    expected: true,
  },
  {
    name: 'refuses every mandate once the source stops listening',
    policy: makePolicy({ acceptMode: 'auto' }),
    mandate: makeMandate({ strength: 'explicit', rules: [], basis: { via: 'addressed' } }),
    scope: makeMandateScope({ listened: false }),
    expected: false,
  },
];

describe('revalidate', () => {
  for (const testCase of revalidateCases) {
    it(testCase.name, () => {
      expect(revalidate(testCase.policy, testCase.mandate, testCase.scope)).toBe(testCase.expected);
    });
  }
});

describe('policy origin', () => {
  it('tags the version with the origin and keeps the content hash', () => {
    const base = makePolicy({
      rules: [{ id: 'r1', name: 'R1', enabled: true, instruction: 'follow r1' }],
    });

    const config = policyWithOrigin(base, 'config');
    const api = policyWithOrigin(base, 'api');

    expect(config.version).toBe(`config@${policyVersion(base)}`);
    expect(api.version).toBe(`api@${policyVersion(base)}`);
    expect(policyOriginOf(config)).toBe('config');
    expect(policyOriginOf(api)).toBe('api');
  });

  it('leaves a legacy version without an origin', () => {
    expect(policyOriginOf(makePolicy())).toBeUndefined();
  });

  it('gives the same origin the same version for the same content', () => {
    const left = policyWithOrigin(makePolicy({ acceptMode: 'auto' }), 'config');
    const right = policyWithOrigin(makePolicy({ acceptMode: 'auto' }), 'config');
    expect(left.version).toBe(right.version);
    expect(policyWithOrigin(makePolicy({ acceptMode: 'off' }), 'config').version).not.toBe(
      left.version,
    );
  });
});

describe('policyVersion', () => {
  it('is a short digest that carries no policy content', () => {
    const rules: readonly Rule[] = [
      { id: 'r1', name: 'R1', enabled: true, instruction: 'follow r1 in secret detail' },
    ];

    const version = policyVersion(makePolicy({ rules }));

    expect(version).toMatch(/^[0-9a-f]{16}$/);
    expect(version).not.toContain('follow r1');
    expect(version).not.toContain('alice');
    expect(policyVersion(makePolicy({ rules }))).toBe(version);
  });

  it('changes when any part of the policy changes', () => {
    const versions = new Set([
      policyVersion(makePolicy()),
      policyVersion(makePolicy({ acceptMode: 'auto' })),
      policyVersion(makePolicy({ allowed: ['bob'] })),
      policyVersion(makePolicy({ bots: [] })),
      policyVersion(makePolicy({ admission: { unlistedAddressed: 'explicit' } })),
      policyVersion(
        makePolicy({
          rules: [{ id: 'r1', name: 'R1', enabled: true, instruction: 'follow r1' }],
        }),
      ),
    ]);

    expect(versions.size).toBe(6);
  });
});
