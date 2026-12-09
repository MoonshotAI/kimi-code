import { afterEach, describe, expect, it, mock } from 'bun:test';

import {
  IFlagService,
  ISuperAgentService,
  SUPERAGENT_FLAG_ID,
  type Scope,
  type SuperAgentServiceStatus,
  type SuperAgentSourceView,
  type SuperAgentSpaceView,
  type SuperAgentStatus,
  type SuperAgentTicketView,
} from '@moonshot-ai/agent-core-v2';
import Fastify, { type FastifyInstance } from 'fastify';

import {
  formatSuperAgentSnapshotEvent,
  registerSuperAgentRoutes,
  resolveSuperAgentService,
  SUPERAGENT_SNAPSHOT_EVENT,
  SUPERAGENT_SNAPSHOT_INTERVAL_MS,
  SUPERAGENT_SNAPSHOT_TICKET_LIMIT,
  superAgentSnapshotPayload,
} from '../src/routes/superagent';

interface Envelope<T> {
  code: number;
  msg: string;
  data: T;
  request_id: string;
}

const status: SuperAgentServiceStatus = {
  workspaceId: 'ws-1',
  started: true,
  paused: false,
  policyVersion: 'v1',
  acceptMode: 'observe',
  setup: { ready: false, problems: [{ code: 'empty_allowlist', detail: 'no sender is allowed', setting: 'superagent.allowed' }] },
  tickets: { open: 2, ended: 1, attention: 1, review: 1, working: 0, idle: 0 },
  evaluations: 0,
  effects: 1,
  sources: 2,
  health: { ok: true, errors: 0 },
  lastEventSeq: 12,
  updatedAt: 99,
};

const reviewTicket: SuperAgentTicketView = {
  ticket: {
    id: 't1',
    title: 'Fix the flaky checkout test',
    scope: 'repo',
    mandate: {
      id: 'm1',
      policyVersion: 'v1',
      scope: 'repo',
      strength: 'explicit',
      rules: ['fix'],
      actor: { source: 'github', id: 'alice', name: 'Alice' },
      source: 'github',
      basis: { via: 'addressed', addressed: 'mention' },
    },
    createdAt: 10,
    updatedAt: 20,
    subscriptions: ['gh:owner/repo#1'],
    assignment: {
      id: 'a1',
      workerSessionId: 'superagent-worker-t1',
      state: 'running',
      startedAt: 11,
    },
    latestReport: { state: 'ready', summary: 'PR #7 is open', at: 19 },
  },
  stage: { stage: 'person', action: 'review' },
};

const blockedTicket: SuperAgentTicketView = {
  ticket: {
    id: 't2',
    title: 'Bump the docs dependency',
    scope: 'repo',
    mandate: {
      id: 'm2',
      policyVersion: 'v1',
      scope: 'repo',
      strength: 'inferred',
      rules: [],
      actor: { source: 'inbox', id: 'bob' },
      source: 'inbox',
      basis: { via: 'followup' },
    },
    createdAt: 30,
    updatedAt: 40,
    subscriptions: [],
    attention: { id: 'at1', question: 'Which major version?', since: 41, status: 'pending' },
    latestReport: {
      state: 'blocked',
      summary: 'needs a decision',
      question: 'Which major version?',
      at: 40,
    },
  },
  stage: { stage: 'person', action: 'answer' },
};

const sources: SuperAgentSourceView[] = [
  { id: 'inbox', kind: 'local-inbox', enabled: true, failures: 0 },
  {
    id: 'github',
    kind: 'github',
    enabled: true,
    failures: 2,
    lastPolledAt: 55,
    lastError: 'rate limited',
    cursor: { since: '2026-01-01T00:00:00Z' },
  },
];

const spaces: SuperAgentSpaceView[] = [
  {
    space: {
      id: 'space_1',
      name: 'Research',
      goal: 'map the parser',
      projects: ['packages/parser'],
      context: 'use the RFCs',
      contextRevision: 'c2',
      createdAt: 1,
      updatedAt: 2,
    },
    counts: { open: 1, ended: 0 },
  },
];

const evaluations = {
  'evaluation-1': {
    id: 'evaluation-1',
    threadKey: 'gh:owner/repo#1',
    triggerIds: ['trigger-1'],
    state: 'decided' as const,
    decision: { kind: 'ignore' as const, reason: 'observed', wouldAccept: true },
  },
  'evaluation-2': {
    id: 'evaluation-2',
    threadKey: 'gh:owner/repo#2',
    triggerIds: ['trigger-2'],
    state: 'decided' as const,
    decision: { kind: 'ignore' as const, reason: 'noRuleMatched' },
  },
  'evaluation-3': {
    id: 'evaluation-3',
    threadKey: 'gh:owner/repo#3',
    triggerIds: ['trigger-3'],
    state: 'queued' as const,
  },
};

const policy = {
  version: 'v1',
  acceptMode: 'observe' as const,
  rules: [{ id: 'fix', name: 'Fix bugs', enabled: true, instruction: 'Fix reported bugs' }],
  sources: {
    github: {
      allowed: [{ source: 'github', id: 'alice', name: 'Alice' }],
      bots: [{ source: 'github', id: 'kimi-bot' }],
      admission: {
        'owner/repo': { listedUnaddressed: 'inferred' as const, unlistedAddressed: 'ignore' as const },
      },
    },
  },
};

function makeService() {
  const calls = {
    filters: [] as unknown[],
    stop: [] as [string, string | undefined][],
    retry: [] as string[],
    resume: [] as string[],
    answer: [] as [string, string, string | undefined][],
    pause: 0,
    resumeAll: 0,
    poll: [] as string[],
    policies: [] as unknown[],
    policyResets: 0,
    starts: 0,
    spaceCreates: [] as unknown[],
    spaceUpdates: [] as [string, unknown][],
    spaceContextWrites: [] as [string, string, string][],
  };
  const tickets = [reviewTicket, blockedTicket];
  const service = {
    workspace: { workspaceId: 'ws-1', root: '/repo' },
    runtime: {
      snapshot: () => ({ evaluations }),
    },
    start: () => Promise.resolve(),
    ensureStarted: () => {
      calls.starts += 1;
      return Promise.resolve();
    },
    stop: () => Promise.resolve(),
    status: () => status,
    tickets: (filter: unknown) => {
      calls.filters.push(filter);
      return tickets;
    },
    ticket: (ticketId: string) => tickets.find((view) => view.ticket.id === ticketId),
    sources: () => sources,
    spaces: () => spaces,
    createSpace: (input: { name: string }) => {
      calls.spaceCreates.push(input);
      if (input.name === 'Duplicate') {
        return Promise.resolve({ status: 'refused' as const, reason: 'duplicate' as const });
      }
      return Promise.resolve({ status: 'created' as const, space: spaces[0]!.space });
    },
    updateSpace: (spaceId: string, input: unknown) => {
      calls.spaceUpdates.push([spaceId, input]);
      if (spaceId === 'missing') {
        return Promise.resolve({ status: 'refused' as const, reason: 'unknown' as const });
      }
      return Promise.resolve({ status: 'updated' as const, space: spaces[0]!.space });
    },
    writeSpaceContext: (spaceId: string, context: string, revision: string) => {
      calls.spaceContextWrites.push([spaceId, context, revision]);
      if (revision === 'stale') {
        return Promise.resolve({ status: 'refused' as const, reason: 'revision' as const });
      }
      return Promise.resolve({
        status: 'written' as const,
        context,
        revision: 'c3',
      });
    },
    health: () => ({
      ok: false,
      entries: [
        { key: 'source:github', state: 'error' as const, detail: 'rate limited', at: 60 },
      ],
    }),
    policy: () => policy,
    updatePolicy: (next: unknown) => {
      calls.policies.push(next);
      return Promise.resolve({ version: 'v2', affected: ['t1'], evaluations: 3 });
    },
    resetPolicy: () => {
      calls.policyResets += 1;
      return Promise.resolve({ version: 'v1', affected: [], evaluations: 0 });
    },
    pause: () => {
      calls.pause += 1;
      return Promise.resolve();
    },
    resume: () => {
      calls.resumeAll += 1;
      return Promise.resolve();
    },
    stopTicket: (ticketId: string, reason?: string) => {
      calls.stop.push([ticketId, reason]);
      return Promise.resolve(true);
    },
    retryTicket: (ticketId: string) => {
      calls.retry.push(ticketId);
      return Promise.resolve(true);
    },
    resumeTicket: (ticketId: string) => {
      calls.resume.push(ticketId);
      return Promise.resolve(true);
    },
    answerAttention: (ticketId: string, answer: string, attentionId?: string) => {
      calls.answer.push([ticketId, answer, attentionId]);
      return Promise.resolve(true);
    },
    intake: () => Promise.resolve({ outcome: 'ignored' as const }),
    pollSource: (sourceId: string) => {
      calls.poll.push(sourceId);
      if (sourceId === 'missing') {
        return Promise.resolve({
          sourceId,
          outcome: 'unknown' as const,
          triggers: 0,
          issues: 0,
          failures: 0,
        });
      }
      return Promise.resolve({
        sourceId,
        outcome: 'polled' as const,
        triggers: 2,
        issues: 1,
        failures: 0,
      });
    },
    drain: () =>
      Promise.resolve({ processed: 0, submitted: 0, retried: 0, deferred: 0, failed: 0 }),
  };
  return { service: service as unknown as ISuperAgentService, calls };
}

const apps: FastifyInstance[] = [];

function makeApp(service: ISuperAgentService | undefined): Promise<FastifyInstance> {
  return makeAppWithResolver(() => service);
}

async function makeAppWithResolver(
  resolveService: () => ISuperAgentService | undefined,
  snapshotIntervalMs?: number,
): Promise<FastifyInstance> {
  const app = Fastify();
  app.setValidatorCompiler(() => () => true);
  app.setSerializerCompiler(() => (data) => JSON.stringify(data));
  await app.register(
    (apiV1) => {
      registerSuperAgentRoutes(apiV1 as never, { resolveService, snapshotIntervalMs });
    },
    { prefix: '/api/v1' },
  );
  await app.ready();
  apps.push(app);
  return app;
}

afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
});

function envelope<T>(response: { json(): unknown }): Envelope<T> {
  return response.json() as Envelope<T>;
}

describe('resolveSuperAgentService', () => {
  function fakeCore(
    enabled: (id: string) => boolean,
    service?: ISuperAgentService,
  ): { core: Scope; resolved: unknown[] } {
    const resolved: unknown[] = [];
    const core = {
      accessor: {
        get: (id: unknown) => {
          resolved.push(id);
          if (id === IFlagService) return { enabled };
          if (id === ISuperAgentService) {
            if (service === undefined) throw new Error('superagent service is not registered');
            return service;
          }
          throw new Error('unexpected service');
        },
      },
    } as unknown as Scope;
    return { core, resolved };
  }

  it('returns undefined without resolving the service when the flag is off', () => {
    const enabled = mock((_id: string) => false);
    const { core, resolved } = fakeCore(enabled);
    expect(resolveSuperAgentService(core)).toBeUndefined();
    expect(enabled).toHaveBeenCalledWith(SUPERAGENT_FLAG_ID);
    expect(resolved).toEqual([IFlagService]);
  });

  it('resolves the service when the flag is on', () => {
    const { service } = makeService();
    const { core } = fakeCore(() => true, service);
    expect(resolveSuperAgentService(core)).toBe(service);
  });

  it('answers 40423 when the resolver throws', async () => {
    const app = await makeAppWithResolver(() => {
      throw new Error('role not registered');
    });
    const res = await app.inject({ method: 'GET', url: '/api/v1/superagent/status' });
    expect(envelope<null>(res).code).toBe(40423);
  });
});

describe('GET /api/v1/superagent/status', () => {
  it('maps the runtime status to snake_case', async () => {
    const { service } = makeService();
    const app = await makeApp(service);
    const res = await app.inject({ method: 'GET', url: '/api/v1/superagent/status' });
    expect(res.statusCode).toBe(200);
    const body = envelope<Record<string, unknown>>(res);
    expect(body.code).toBe(0);
    expect(body.data).toMatchObject({
      workspace_id: 'ws-1',
      started: true,
      paused: false,
      policy_version: 'v1',
      accept_mode: 'observe',
      setup: {
        ready: false,
        problems: [
          {
            code: 'empty_allowlist',
            detail: 'no sender is allowed',
            setting: 'superagent.allowed',
          },
        ],
      },
      tickets: { open: 2, ended: 1, attention: 1, review: 1, working: 0, idle: 0 },
      evaluations: 0,
      effects: 1,
      sources: 2,
      health: { ok: true, errors: 0 },
      last_event_seq: 12,
      updated_at: 99,
    });
    expect(body.data).not.toHaveProperty('workspaceId');
  });

  it('answers a stable code instead of crashing when the service is absent', async () => {
    const app = await makeApp(undefined);
    const res = await app.inject({ method: 'GET', url: '/api/v1/superagent/status' });
    const body = envelope<null>(res);
    expect(body.code).toBe(40423);
    expect(body.data).toBeNull();
    expect(body.msg).toContain('superagent is not enabled');
  });

  it('answers a stable code on an internal failure', async () => {
    const { service } = makeService();
    service.status = () => {
      throw new Error('store unavailable');
    };
    const app = await makeApp(service);
    const res = await app.inject({ method: 'GET', url: '/api/v1/superagent/status' });
    const body = envelope<null>(res);
    expect(body.code).toBe(50001);
    expect(body.msg).toContain('store unavailable');
  });
});

describe('superagent start retry', () => {
  it('starts the runtime before a status read', async () => {
    const { service, calls } = makeService();
    const app = await makeApp(service);
    const res = await app.inject({ method: 'GET', url: '/api/v1/superagent/status' });
    expect(envelope<Record<string, unknown>>(res).code).toBe(0);
    expect(calls.starts).toBe(1);
  });

  it('answers status with started=false when the runtime cannot start', async () => {
    const { service, calls } = makeService();
    service.ensureStarted = () => {
      calls.starts += 1;
      return Promise.reject(new Error('superagent.no_workspace: no project yet'));
    };
    service.status = () => ({ ...status, started: false });
    const app = await makeApp(service);
    const res = await app.inject({ method: 'GET', url: '/api/v1/superagent/status' });
    expect(res.statusCode).toBe(200);
    const body = envelope<Record<string, unknown>>(res);
    expect(body.code).toBe(0);
    expect(body.data).toMatchObject({ started: false });
    expect(calls.starts).toBe(1);
  });

  it('retries the start on a later request after a failure', async () => {
    const { service, calls } = makeService();
    let started = false;
    service.ensureStarted = () => {
      calls.starts += 1;
      if (calls.starts === 1) {
        return Promise.reject(new Error('superagent.no_workspace: no project yet'));
      }
      started = true;
      return Promise.resolve();
    };
    service.status = () => ({ ...status, started });
    const app = await makeApp(service);

    const first = envelope<Record<string, unknown>>(
      await app.inject({ method: 'GET', url: '/api/v1/superagent/status' }),
    );
    const second = envelope<Record<string, unknown>>(
      await app.inject({ method: 'GET', url: '/api/v1/superagent/status' }),
    );

    expect(first.data).toMatchObject({ started: false });
    expect(second.data).toMatchObject({ started: true });
    expect(calls.starts).toBe(2);
  });

  it('answers 50001 on a runtime route while the start keeps failing', async () => {
    const { service, calls } = makeService();
    service.ensureStarted = () =>
      Promise.reject(new Error('superagent.no_workspace: no project yet'));
    const app = await makeApp(service);
    const res = await app.inject({ method: 'GET', url: '/api/v1/superagent/tickets' });
    const body = envelope<null>(res);
    expect(body.code).toBe(50001);
    expect(body.msg).toContain('superagent.no_workspace');
    expect(calls.filters).toEqual([]);
  });
});

describe('GET /api/v1/superagent/tickets', () => {
  it('passes the state filter and maps every ticket field', async () => {
    const { service, calls } = makeService();
    const app = await makeApp(service);
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/superagent/tickets?state=person&limit=1',
    });
    const body = envelope<{ tickets: Record<string, unknown>[] }>(res);
    expect(body.code).toBe(0);
    expect(calls.filters).toEqual([{ stage: 'person', limit: 1 }]);
    expect(body.data.tickets).toHaveLength(2);
    const [first, second] = body.data.tickets;
    expect(first).toMatchObject({
      id: 't1',
      title: 'Fix the flaky checkout test',
      stage: 'person',
      action: 'review',
      created_at: 10,
      updated_at: 20,
      mandate: {
        id: 'm1',
        policy_version: 'v1',
        strength: 'explicit',
        actor: { source: 'github', id: 'alice', name: 'Alice' },
        basis: { via: 'addressed', addressed: 'mention' },
      },
      assignment: { id: 'a1', worker_session_id: 'superagent-worker-t1', state: 'running' },
      latest_report: { state: 'ready', summary: 'PR #7 is open', at: 19 },
    });
    expect(second).toMatchObject({
      id: 't2',
      action: 'answer',
      attention: { id: 'at1', status: 'pending' },
      subscriptions: [],
    });
    expect(first).not.toHaveProperty('workerSessionId');
  });

  it('rejects an unknown state value', async () => {
    const { service } = makeService();
    const app = await makeApp(service);
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/superagent/tickets?state=exploded',
    });
    const body = envelope<null>(res);
    expect(body.code).toBe(40001);
  });

  it('rejects an unknown query key', async () => {
    const { service } = makeService();
    const app = await makeApp(service);
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/superagent/tickets?stage=person',
    });
    const body = envelope<null>(res);
    expect(body.code).toBe(40001);
  });

  it('passes the space filter through to the service', async () => {
    const { service, calls } = makeService();
    const app = await makeApp(service);
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/superagent/tickets?space_id=space_1',
    });
    expect(res.statusCode).toBe(200);
    expect(calls.filters).toEqual([{ spaceId: 'space_1' }]);
  });
});

describe('GET /api/v1/superagent/spaces', () => {
  it('maps spaces with their counts and context revision', async () => {
    const { service } = makeService();
    const app = await makeApp(service);
    const res = await app.inject({ method: 'GET', url: '/api/v1/superagent/spaces' });
    const body = envelope<{ spaces: Record<string, unknown>[] }>(res);
    expect(body.code).toBe(0);
    expect(body.data.spaces).toEqual([
      {
        space: {
          id: 'space_1',
          name: 'Research',
          goal: 'map the parser',
          projects: ['packages/parser'],
          context: 'use the RFCs',
          context_revision: 'c2',
          created_at: 1,
          updated_at: 2,
        },
        counts: { open: 1, ended: 0 },
      },
    ]);
  });
});

describe('POST /api/v1/superagent/spaces', () => {
  it('creates a space and returns it', async () => {
    const { service, calls } = makeService();
    const app = await makeApp(service);
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/superagent/spaces',
      payload: { name: 'Research' },
    });
    const body = envelope<{ space: Record<string, unknown> }>(res);
    expect(body.code).toBe(0);
    expect(calls.spaceCreates).toEqual([{ name: 'Research' }]);
    expect(body.data.space).toMatchObject({ id: 'space_1', name: 'Research' });
  });

  it('maps a duplicate name to validation failed', async () => {
    const { service } = makeService();
    const app = await makeApp(service);
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/superagent/spaces',
      payload: { name: 'Duplicate' },
    });
    const body = envelope<null>(res);
    expect(body.code).toBe(40001);
  });
});

describe('PATCH /api/v1/superagent/spaces/{id}', () => {
  it('updates a space and answers 40426 for an unknown one', async () => {
    const { service, calls } = makeService();
    const app = await makeApp(service);
    const updated = await app.inject({
      method: 'PATCH',
      url: '/api/v1/superagent/spaces/space_1',
      payload: { goal: 'new goal' },
    });
    expect(envelope(updated).code).toBe(0);
    expect(calls.spaceUpdates).toEqual([['space_1', { goal: 'new goal' }]]);

    const missing = await app.inject({
      method: 'PATCH',
      url: '/api/v1/superagent/spaces/missing',
      payload: { goal: 'new goal' },
    });
    expect(envelope(missing).code).toBe(40426);
  });
});

describe('POST /api/v1/superagent/spaces/{id}/context', () => {
  it('writes the context and maps a stale revision to 40903', async () => {
    const { service, calls } = makeService();
    const app = await makeApp(service);
    const written = await app.inject({
      method: 'POST',
      url: '/api/v1/superagent/spaces/space_1/context',
      payload: { context: 'v2', revision: 'c2' },
    });
    const body = envelope<{ context: string; revision: string }>(written);
    expect(body.code).toBe(0);
    expect(body.data).toEqual({ context: 'v2', revision: 'c3' });
    expect(calls.spaceContextWrites).toEqual([['space_1', 'v2', 'c2']]);

    const stale = await app.inject({
      method: 'POST',
      url: '/api/v1/superagent/spaces/space_1/context',
      payload: { context: 'v3', revision: 'stale' },
    });
    expect(envelope(stale).code).toBe(40903);
  });
});

describe('GET /api/v1/superagent/tickets/{id}', () => {
  it('returns one ticket', async () => {
    const { service } = makeService();
    const app = await makeApp(service);
    const res = await app.inject({ method: 'GET', url: '/api/v1/superagent/tickets/t2' });
    const body = envelope<{ ticket: Record<string, unknown> }>(res);
    expect(body.code).toBe(0);
    expect(body.data.ticket).toMatchObject({ id: 't2', title: 'Bump the docs dependency' });
  });

  it('answers 40424 for an unknown ticket', async () => {
    const { service } = makeService();
    const app = await makeApp(service);
    const res = await app.inject({ method: 'GET', url: '/api/v1/superagent/tickets/nope' });
    const body = envelope<null>(res);
    expect(body.code).toBe(40424);
  });
});

describe('POST /api/v1/superagent/tickets/{id}:action', () => {
  it('stops a ticket with its reason', async () => {
    const { service, calls } = makeService();
    const app = await makeApp(service);
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/superagent/tickets/t1:stop',
      payload: { reason: 'taken over by a person' },
    });
    const body = envelope<{ applied: boolean }>(res);
    expect(body.code).toBe(0);
    expect(body.data).toEqual({ applied: true });
    expect(calls.stop).toEqual([['t1', 'taken over by a person']]);
  });

  it('stops a ticket without a body', async () => {
    const { service, calls } = makeService();
    const app = await makeApp(service);
    const res = await app.inject({ method: 'POST', url: '/api/v1/superagent/tickets/t1:stop' });
    const body = envelope<{ applied: boolean }>(res);
    expect(body.code).toBe(0);
    expect(calls.stop).toEqual([['t1', undefined]]);
  });

  it('retries and resumes a ticket', async () => {
    const { service, calls } = makeService();
    const app = await makeApp(service);
    const retry = await app.inject({ method: 'POST', url: '/api/v1/superagent/tickets/t2:retry' });
    expect(envelope<{ applied: boolean }>(retry).data).toEqual({ applied: true });
    const resume = await app.inject({ method: 'POST', url: '/api/v1/superagent/tickets/t2:resume' });
    expect(envelope<{ applied: boolean }>(resume).data).toEqual({ applied: true });
    expect(calls.retry).toEqual(['t2']);
    expect(calls.resume).toEqual(['t2']);
  });

  it('answers a pending attention', async () => {
    const { service, calls } = makeService();
    const app = await makeApp(service);
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/superagent/tickets/t2:answer',
      payload: { answer: 'v2' },
    });
    const body = envelope<{ applied: boolean }>(res);
    expect(body.code).toBe(0);
    expect(calls.answer).toEqual([['t2', 'v2', undefined]]);
  });

  it('forwards attention_id when answering a pending attention', async () => {
    const { service, calls } = makeService();
    const app = await makeApp(service);
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/superagent/tickets/t2:answer',
      payload: { answer: 'v2', attention_id: 'at1' },
    });
    const body = envelope<{ applied: boolean }>(res);
    expect(body.code).toBe(0);
    expect(calls.answer).toEqual([['t2', 'v2', 'at1']]);
  });

  it('rejects an empty answer', async () => {
    const { service, calls } = makeService();
    const app = await makeApp(service);
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/superagent/tickets/t2:answer',
      payload: { answer: '' },
    });
    expect(envelope<null>(res).code).toBe(40001);
    expect(calls.answer).toEqual([]);
  });

  it('rejects an answer action without an answer field', async () => {
    const { service, calls } = makeService();
    const app = await makeApp(service);
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/superagent/tickets/t2:answer',
      payload: {},
    });
    expect(envelope<null>(res).code).toBe(40001);
    expect(calls.answer).toEqual([]);
  });

  it('rejects an unknown action suffix', async () => {
    const { service } = makeService();
    const app = await makeApp(service);
    const res = await app.inject({ method: 'POST', url: '/api/v1/superagent/tickets/t1:explode' });
    const body = envelope<null>(res);
    expect(body.code).toBe(40001);
    expect(body.msg).toContain('unsupported action');
  });

  it('rejects an unknown body key', async () => {
    const { service, calls } = makeService();
    const app = await makeApp(service);
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/superagent/tickets/t1:stop',
      payload: { why: 'typo' },
    });
    expect(envelope<null>(res).code).toBe(40001);
    expect(calls.stop).toEqual([]);
  });
});

describe('GET and PATCH /api/v1/superagent/policy', () => {
  it('reads the policy as snake_case', async () => {
    const { service } = makeService();
    const app = await makeApp(service);
    const res = await app.inject({ method: 'GET', url: '/api/v1/superagent/policy' });
    const body = envelope<{ policy: Record<string, unknown> }>(res);
    expect(body.code).toBe(0);
    expect(body.data.policy).toMatchObject({
      version: 'v1',
      accept_mode: 'observe',
      rules: [{ id: 'fix', name: 'Fix bugs', enabled: true, instruction: 'Fix reported bugs' }],
      sources: {
        github: {
          allowed: [{ source: 'github', id: 'alice', name: 'Alice' }],
          bots: [{ source: 'github', id: 'kimi-bot' }],
          admission: {
            'owner/repo': { listed_unaddressed: 'inferred', unlisted_addressed: 'ignore' },
          },
        },
      },
    });
  });

  it('patches the accept mode and keeps the rest of the policy', async () => {
    const { service, calls } = makeService();
    const app = await makeApp(service);
    const res = await app.inject({
      method: 'PATCH',
      url: '/api/v1/superagent/policy',
      payload: { accept_mode: 'auto' },
    });
    const body = envelope<{ version: string; affected: string[]; evaluations: number }>(res);
    expect(body.code).toBe(0);
    expect(body.data).toMatchObject({ version: 'v2', affected: ['t1'], evaluations: 3 });
    expect(calls.policies).toHaveLength(1);
    const next = calls.policies[0] as {
      acceptMode: string;
      rules: unknown[];
      sources: Record<string, { admission: Record<string, unknown> }>;
    };
    expect(next.acceptMode).toBe('auto');
    expect(next.rules).toHaveLength(1);
    expect(next.sources['github']?.admission['owner/repo']).toEqual({
      listedUnaddressed: 'inferred',
      unlistedAddressed: 'ignore',
    });
  });

  it('rejects an unknown patch key', async () => {
    const { service, calls } = makeService();
    const app = await makeApp(service);
    const res = await app.inject({
      method: 'PATCH',
      url: '/api/v1/superagent/policy',
      payload: { acceptMode: 'auto' },
    });
    expect(envelope<null>(res).code).toBe(40001);
    expect(calls.policies).toEqual([]);
  });
});

describe('POST /api/v1/superagent/policy:reset', () => {
  it('resets the policy and answers the config policy', async () => {
    const { service, calls } = makeService();
    const app = await makeApp(service);
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/superagent/policy:reset',
    });
    const body = envelope<{
      policy: { version: string; accept_mode: string };
      version: string;
      affected: string[];
      evaluations: number;
    }>(res);

    expect(res.statusCode).toBe(200);
    expect(body.code).toBe(0);
    expect(calls.policyResets).toBe(1);
    expect(body.data.version).toBe('v1');
    expect(body.data.policy).toMatchObject({ version: 'v1', accept_mode: 'observe' });
    expect(body.data.affected).toEqual([]);
    expect(body.data.evaluations).toBe(0);
  });

  it('answers 40423 when superagent is not enabled', async () => {
    const app = await makeApp(undefined);
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/superagent/policy:reset',
    });
    expect(envelope<null>(res).code).toBe(40423);
  });
});

describe('POST /api/v1/superagent/pause and /resume', () => {
  it('pauses and resumes the runtime', async () => {
    const { service, calls } = makeService();
    const app = await makeApp(service);
    const paused = await app.inject({ method: 'POST', url: '/api/v1/superagent/pause' });
    expect(envelope<{ paused: boolean }>(paused).data).toEqual({ paused: true });
    const resumed = await app.inject({ method: 'POST', url: '/api/v1/superagent/resume' });
    expect(envelope<{ paused: boolean }>(resumed).data).toEqual({ paused: false });
    expect(calls.pause).toBe(1);
    expect(calls.resumeAll).toBe(1);
  });
});

describe('GET /api/v1/superagent/sources and poll', () => {
  it('lists sources with their cursor', async () => {
    const { service } = makeService();
    const app = await makeApp(service);
    const res = await app.inject({ method: 'GET', url: '/api/v1/superagent/sources' });
    const body = envelope<{ sources: Record<string, unknown>[] }>(res);
    expect(body.code).toBe(0);
    expect(body.data.sources).toEqual([
      { id: 'inbox', kind: 'local-inbox', enabled: true, failures: 0 },
      {
        id: 'github',
        kind: 'github',
        enabled: true,
        failures: 2,
        last_polled_at: 55,
        last_error: 'rate limited',
        cursor: { since: '2026-01-01T00:00:00Z' },
      },
    ]);
  });

  it('polls one source', async () => {
    const { service, calls } = makeService();
    const app = await makeApp(service);
    const res = await app.inject({ method: 'POST', url: '/api/v1/superagent/sources/inbox:poll' });
    const body = envelope<Record<string, unknown>>(res);
    expect(body.code).toBe(0);
    expect(body.data).toEqual({
      source_id: 'inbox',
      outcome: 'polled',
      triggers: 2,
      issues: 1,
      failures: 0,
    });
    expect(calls.poll).toEqual(['inbox']);
  });

  it('answers 40425 for an unknown source', async () => {
    const { service } = makeService();
    const app = await makeApp(service);
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/superagent/sources/missing:poll',
    });
    expect(envelope<null>(res).code).toBe(40425);
  });

  it('rejects a poll without the action suffix', async () => {
    const { service } = makeService();
    const app = await makeApp(service);
    const res = await app.inject({ method: 'POST', url: '/api/v1/superagent/sources/inbox' });
    expect(envelope<null>(res).code).toBe(40001);
  });
});

describe('GET /api/v1/superagent/evaluations', () => {
  it('returns only would-accept decisions by default filter', async () => {
    const { service } = makeService();
    const app = await makeApp(service);
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/superagent/evaluations?decision=would_accept',
    });
    const body = envelope<{ evaluations: Record<string, unknown>[] }>(res);
    expect(body.code).toBe(0);
    expect(body.data.evaluations).toEqual([
      {
        id: 'evaluation-1',
        thread_key: 'gh:owner/repo#1',
        trigger_ids: ['trigger-1'],
        state: 'decided',
        decision: { kind: 'ignore', reason: 'observed', would_accept: true },
      },
    ]);
  });

  it('lists every evaluation newest first and honours the limit', async () => {
    const { service } = makeService();
    const app = await makeApp(service);
    const all = envelope<{ evaluations: Record<string, unknown>[] }>(
      await app.inject({ method: 'GET', url: '/api/v1/superagent/evaluations' }),
    );
    expect(all.data.evaluations.map((entry) => entry['id'])).toEqual([
      'evaluation-3',
      'evaluation-2',
      'evaluation-1',
    ]);
    const limited = envelope<{ evaluations: Record<string, unknown>[] }>(
      await app.inject({ method: 'GET', url: '/api/v1/superagent/evaluations?limit=2' }),
    );
    expect(limited.data.evaluations.map((entry) => entry['id'])).toEqual([
      'evaluation-3',
      'evaluation-2',
    ]);
  });

  it('maps an accept decision with its title, scope and rules', async () => {
    const accepted = {
      'evaluation-4': {
        id: 'evaluation-4',
        threadKey: 'gh:owner/repo#4',
        triggerIds: [],
        state: 'decided' as const,
        decision: {
          kind: 'accept' as const,
          title: 'Fix the build',
          scope: 'repo',
          reason: 'explicit request',
          rules: ['fix'],
        },
      },
    };
    const { service } = makeService();
    (service as unknown as { runtime: unknown }).runtime = {
      snapshot: () => ({ evaluations: accepted }),
    };
    const app = await makeApp(service);
    const body = envelope<{ evaluations: Record<string, unknown>[] }>(
      await app.inject({ method: 'GET', url: '/api/v1/superagent/evaluations?decision=accept' }),
    );
    expect(body.data.evaluations).toEqual([
      {
        id: 'evaluation-4',
        thread_key: 'gh:owner/repo#4',
        trigger_ids: [],
        state: 'decided',
        decision: {
          kind: 'accept',
          reason: 'explicit request',
          title: 'Fix the build',
          scope: 'repo',
          rules: ['fix'],
        },
      },
    ]);
  });

  it('rejects an unknown decision filter and an unknown query key', async () => {
    const { service } = makeService();
    const app = await makeApp(service);
    const badFilter = await app.inject({
      method: 'GET',
      url: '/api/v1/superagent/evaluations?decision=maybe',
    });
    expect(envelope<null>(badFilter).code).toBe(40001);
    const badKey = await app.inject({
      method: 'GET',
      url: '/api/v1/superagent/evaluations?state=decided',
    });
    expect(envelope<null>(badKey).code).toBe(40001);
  });

  it('answers the stable unavailable code when the service is absent', async () => {
    const app = await makeApp(undefined);
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/superagent/evaluations?decision=would_accept',
    });
    expect(envelope<null>(res).code).toBe(40423);
  });
});

describe('GET /api/v1/superagent/health', () => {
  it('reports health entries', async () => {
    const { service } = makeService();
    const app = await makeApp(service);
    const res = await app.inject({ method: 'GET', url: '/api/v1/superagent/health' });
    const body = envelope<{ ok: boolean; entries: Record<string, unknown>[] }>(res);
    expect(body.code).toBe(0);
    expect(body.data).toEqual({
      ok: false,
      entries: [{ key: 'source:github', state: 'error', detail: 'rate limited', at: 60 }],
    });
  });
});

describe('superagent snapshot payload', () => {
  it('carries status counts, open tickets, sources, health, and policy', () => {
    const { service } = makeService();
    const payload = superAgentSnapshotPayload(service, 1234);

    expect(payload.generated_at).toBe(1234);
    expect(payload.status).toMatchObject({
      workspace_id: 'ws-1',
      started: true,
      paused: false,
      policy_version: 'v1',
      accept_mode: 'observe',
      tickets: { open: 2, ended: 1, attention: 1, review: 1, working: 0, idle: 0 },
      health: { ok: true, errors: 0 },
      last_event_seq: 12,
      updated_at: 99,
    });
    expect(payload.policy).toEqual({ version: 'v1', accept_mode: 'observe' });
    expect(payload.tickets).toEqual([
      {
        id: 't1',
        title: 'Fix the flaky checkout test',
        stage: 'person',
        action: 'review',
        worker_session_id: 'superagent-worker-t1',
      },
      {
        id: 't2',
        title: 'Bump the docs dependency',
        stage: 'person',
        action: 'answer',
        attention_id: 'at1',
        attention_question: 'Which major version?',
      },
    ]);
    expect(payload.sources).toEqual([
      { id: 'inbox', state: 'ready', failures: 0 },
      { id: 'github', state: 'error', failures: 2 },
    ]);
    expect(payload.health).toEqual({
      ok: false,
      entries: [{ key: 'source:github', state: 'error', detail: 'rate limited', at: 60 }],
    });
  });

  it('keeps only open tickets up to the limit and reports disabled sources', () => {
    const { service } = makeService();
    const views: SuperAgentTicketView[] = Array.from(
      { length: SUPERAGENT_SNAPSHOT_TICKET_LIMIT + 5 },
      (_, index) => ({
        ticket: { ...reviewTicket.ticket, id: `open-${String(index)}`, updatedAt: index },
        stage: { stage: 'person', action: 'review' },
      }),
    );
    const ended: SuperAgentTicketView = {
      ticket: {
        ...reviewTicket.ticket,
        id: 'ended-1',
        ended: { at: 80, outcome: 'completed', reason: 'merged' },
      },
      stage: { stage: 'ended' },
    };
    service.tickets = () => [ended, ...views];
    service.sources = () => [
      { id: 'inbox', kind: 'local-inbox', enabled: true, failures: 0 },
      { id: 'off', kind: 'local-inbox', enabled: false, failures: 3, lastError: 'disabled' },
    ];

    const payload = superAgentSnapshotPayload(service, 10);

    expect(payload.tickets).toHaveLength(SUPERAGENT_SNAPSHOT_TICKET_LIMIT);
    expect(payload.tickets[0]?.id).toBe('open-0');
    expect(payload.tickets.at(-1)?.id).toBe(`open-${String(SUPERAGENT_SNAPSHOT_TICKET_LIMIT - 1)}`);
    expect(payload.tickets.some((ticket) => ticket.id === 'ended-1')).toBe(false);
    expect(payload.sources).toEqual([
      { id: 'inbox', state: 'ready', failures: 0 },
      { id: 'off', state: 'disabled', failures: 3 },
    ]);
  });

  it('formats one named Server-Sent Events frame with the payload as JSON data', () => {
    const { service } = makeService();
    const payload = superAgentSnapshotPayload(service, 1234);
    const frame = formatSuperAgentSnapshotEvent(payload);

    expect(frame.startsWith(`event: ${SUPERAGENT_SNAPSHOT_EVENT}\ndata: `)).toBe(true);
    expect(frame.endsWith('\n\n')).toBe(true);
    const [eventLine, dataLine, ...rest] = frame.slice(0, -2).split('\n');
    expect(eventLine).toBe(`event: ${SUPERAGENT_SNAPSHOT_EVENT}`);
    expect(rest).toEqual([]);
    if (dataLine === undefined) throw new Error('the frame has no data line');
    expect(JSON.parse(dataLine.slice('data: '.length))).toEqual(payload);
  });
});

describe('GET /api/v1/superagent/events', () => {
  it('answers 40423 before switching to SSE when the service is absent', async () => {
    const app = await makeApp(undefined);
    const res = await app.inject({ method: 'GET', url: '/api/v1/superagent/events' });
    const body = envelope<null>(res);
    expect(body.code).toBe(40423);
    expect(body.msg).toContain('superagent is not enabled');
  });

  it('sends the first snapshot frame and stops after the client disconnects', async () => {
    expect(SUPERAGENT_SNAPSHOT_INTERVAL_MS).toBe(1_000);
    const { service } = makeService();
    let statusReads = 0;
    const readStatus = service.status;
    service.status = () => {
      statusReads += 1;
      return readStatus();
    };
    const snapshotIntervalMs = 200;
    const app = await makeAppWithResolver(() => service, snapshotIntervalMs);
    const origin = await app.listen({ host: '127.0.0.1', port: 0 });
    const controller = new AbortController();
    try {
      const response = await fetch(`${origin}/api/v1/superagent/events`, {
        signal: controller.signal,
      });
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain('text/event-stream');
      expect(response.headers.get('cache-control')).toBe('no-cache');
      expect(response.headers.get('connection')).toBe('keep-alive');
      const reader = response.body?.getReader();
      if (reader === undefined) throw new Error('the event stream has no body');
      const decoder = new TextDecoder();
      let text = '';
      while (!text.includes('\n\n')) {
        const chunk = await reader.read();
        if (chunk.done) break;
        text += decoder.decode(chunk.value, { stream: true });
      }
      const frame = text.slice(0, text.indexOf('\n\n'));
      const [eventLine, dataLine] = frame.split('\n');
      expect(eventLine).toBe(`event: ${SUPERAGENT_SNAPSHOT_EVENT}`);
      if (dataLine === undefined) throw new Error('the frame has no data line');
      const payload = JSON.parse(dataLine.slice('data: '.length)) as {
        status: { workspace_id: string; tickets: { open: number } };
        policy: { version: string; accept_mode: string };
        tickets: { id: string }[];
      };
      expect(payload.status).toMatchObject({ workspace_id: 'ws-1', tickets: { open: 2 } });
      expect(payload.policy).toEqual({ version: 'v1', accept_mode: 'observe' });
      expect(payload.tickets.map((ticket) => ticket.id)).toEqual(['t1', 't2']);
      const readsAtDisconnect = statusReads;
      expect(readsAtDisconnect).toBeGreaterThanOrEqual(1);

      controller.abort();
      await reader.cancel().catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, snapshotIntervalMs * 2));
      expect(statusReads).toBe(readsAtDisconnect);
    } finally {
      controller.abort();
    }
  });
});
