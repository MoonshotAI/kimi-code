import { describe, expect, it, mock } from 'bun:test';

import type { ISuperAgentService, ServicesAccessor } from '@moonshot-ai/agent-core-v2';
import type { Policy } from '@moonshot-ai/agent-core-v2/features/superAgent/core/model';

import { t } from '#/i18n';
import { SuperAgentApiError, type SuperAgentClient } from '#/tui/commands/superagent';
import {
  createInProcessSuperAgentClient,
  engineAccessorOf,
  SuperAgentRuntimeHost,
} from '#/tui/controllers/superagent-runtime';
import { SUPERAGENT_DAEMON_ORIGIN, SUPERAGENT_IN_PROCESS_ORIGIN } from '#/tui/constant/superagent';

const policy: Policy = {
  version: 'v1',
  acceptMode: 'observe',
  rules: [{ id: 'fix', name: 'Fix bugs', enabled: true, instruction: 'Fix reported bugs' }],
  sources: {
    github: {
      allowed: [{ source: 'github', id: 'alice', name: 'Alice' }],
      bots: [],
      admission: { issue: { unlistedAddressed: 'inferred' } },
    },
  },
};

interface FakeServiceState {
  starts: number;
  stops: number;
  updates: Policy[];
  actions: string[];
  filters: ({ attentionOnly?: boolean } | undefined)[];
  ticketIds: string[];
  polls: string[];
  resets: number;
  paused: number;
  resumed: number;
  startError: unknown;
}

function makeService(overrides: { root?: string; startError?: unknown } = {}): {
  service: ISuperAgentService;
  state: FakeServiceState;
} {
  const state: FakeServiceState = {
    starts: 0,
    stops: 0,
    updates: [],
    actions: [],
    filters: [],
    ticketIds: [],
    polls: [],
    resets: 0,
    paused: 0,
    resumed: 0,
    startError: overrides.startError,
  };
  const view = {
    ticket: {
      id: 't1',
      title: 'Fix the flaky checkout test',
      scope: 'repo',
      createdAt: 1,
      updatedAt: 2,
      subscriptions: [],
      mandate: {
        id: 'm1',
        policyVersion: 'v1',
        scope: 'repo',
        strength: 'explicit',
        rules: ['fix'],
        actor: { source: 'github', id: 'alice' },
        source: 'github',
        basis: { via: 'addressed' },
      },
      assignment: {
        id: 'a1',
        workerSessionId: 'superagent-worker-t1',
        state: 'running',
      },
      attention: {
        id: 'att-1',
        question: 'Which major version?',
        since: 1,
        status: 'pending',
      },
    },
    stage: { stage: 'person', action: 'review' },
  };
  const service = {
    workspace: { workspaceId: 'ws-1', root: overrides.root ?? '/repo' },
    resolveWorkspace: () =>
      Promise.resolve({ workspaceId: 'ws-1', root: overrides.root ?? '/repo' }),
    start: () => {
      state.starts += 1;
      return state.startError === undefined
        ? Promise.resolve()
        : Promise.reject(state.startError);
    },
    stop: () => {
      state.stops += 1;
      return Promise.resolve();
    },
    status: () => ({
      workspaceId: 'ws-1',
      started: true,
      paused: false,
      policyVersion: 'v1',
      acceptMode: 'observe',
      setup: {
        ready: false,
        problems: [
          { code: 'empty_allowlist', detail: 'no sender is allowed', setting: 'superagent.allowed' },
        ],
      },
      tickets: { open: 2, ended: 1, attention: 1, review: 1, working: 0, idle: 0 },
      evaluations: 0,
      effects: 0,
      sources: 1,
      health: { ok: false, errors: 1 },
      lastEventSeq: 7,
      updatedAt: 1_700_000_000_000,
    }),
    tickets: (filter?: { attentionOnly?: boolean }) => {
      state.filters.push(filter);
      return [view];
    },
    ticket: (ticketId: string) => {
      state.ticketIds.push(ticketId);
      return ticketId === view.ticket.id ? view : undefined;
    },
    pollSource: (sourceId: string) => {
      state.polls.push(sourceId);
      return Promise.resolve({
        sourceId,
        outcome: 'polled',
        triggers: 1,
        issues: 0,
        failures: 0,
      });
    },
    sources: () => [
      { id: 'inbox', kind: 'local-inbox', enabled: true, failures: 0 },
      { id: 'github', kind: 'github', enabled: false, failures: 2, lastError: 'rate limited' },
    ],
    health: () => ({
      ok: false,
      entries: [{ key: 'store', state: 'error', detail: 'corrupt', at: 5 }],
    }),
    policy: () => policy,
    updatePolicy: (next: Policy) => {
      state.updates.push(next);
      return Promise.resolve({ version: 'v2', affected: [], evaluations: 0 });
    },
    resetPolicy: () => {
      state.resets += 1;
      return Promise.resolve({ version: 'v1', affected: [], evaluations: 0 });
    },
    runtime: {
      snapshot: () => ({
        evaluations: {
          'evaluation-1': {
            id: 'evaluation-1',
            threadKey: 'gh:owner/repo#1',
            triggerIds: ['trigger-1'],
            state: 'decided',
            decision: { kind: 'ignore', reason: 'observed', wouldAccept: true },
          },
          'evaluation-2': {
            id: 'evaluation-2',
            threadKey: 'gh:owner/repo#2',
            triggerIds: ['trigger-2'],
            state: 'decided',
            decision: { kind: 'ignore', reason: 'noRuleMatched' },
          },
          'evaluation-3': {
            id: 'evaluation-3',
            threadKey: 'gh:owner/repo#3',
            triggerIds: ['trigger-3'],
            state: 'decided',
            decision: { kind: 'accept', reason: 'matched', title: 'T', scope: 'repo', rules: ['fix'] },
          },
        },
      }),
    },
    stopTicket: (ticketId: string) => {
      state.actions.push(`stop:${ticketId}`);
      return Promise.resolve(true);
    },
    retryTicket: (ticketId: string) => {
      state.actions.push(`retry:${ticketId}`);
      return Promise.resolve(true);
    },
    resumeTicket: (ticketId: string) => {
      state.actions.push(`resume:${ticketId}`);
      return Promise.resolve(true);
    },
    answerAttention: (ticketId: string, answer: string) => {
      state.actions.push(`answer:${ticketId}:${answer}`);
      return Promise.resolve(true);
    },
    pause: () => {
      state.paused += 1;
      return Promise.resolve();
    },
    resume: () => {
      state.resumed += 1;
      return Promise.resolve();
    },
  };
  return { service: service as unknown as ISuperAgentService, state };
}

function makeRestClient(): SuperAgentClient {
  return {
    origin: 'http://127.0.0.1:58627',
    status: () => Promise.reject(new Error('rest status not used')),
    listTickets: () => Promise.resolve([]),
    listSpaces: () => Promise.resolve([]),
    ticket: () => Promise.reject(new Error('rest ticket not used')),
    listSources: () => Promise.resolve([]),
    pollSource: () => Promise.reject(new Error('rest poll not used')),
    health: () => Promise.resolve({ ok: true, entries: [] }),
    policy: () => Promise.resolve({ version: 'v1', accept_mode: 'observe', rules: [], sources: {} }),
    updatePolicy: () =>
      Promise.resolve({ version: 'v2', accept_mode: 'observe', rules: [], sources: {} }),
    resetPolicy: () =>
      Promise.resolve({ version: 'v1', accept_mode: 'observe', rules: [], sources: {} }),
    listEvaluations: () => Promise.resolve([]),
    stopTicket: () => Promise.resolve(true),
    retryTicket: () => Promise.resolve(true),
    resumeTicket: () => Promise.resolve(true),
    answerTicket: () => Promise.resolve(true),
    pause: () => Promise.resolve(),
    resume: () => Promise.resolve(),
  };
}

function harnessWith(service: ISuperAgentService): unknown {
  return { engineAccessor: { get: () => service } };
}

describe('createInProcessSuperAgentClient', () => {
  it('mirrors the REST wire shapes', async () => {
    const { service, state } = makeService();
    const client = createInProcessSuperAgentClient(service);

    expect(client.origin).toBe(SUPERAGENT_IN_PROCESS_ORIGIN);
    expect(await client.status()).toEqual({
      workspace_id: 'ws-1',
      started: true,
      paused: false,
      policy_version: 'v1',
      accept_mode: 'observe',
      setup: {
        ready: false,
        problems: [
          { code: 'empty_allowlist', detail: 'no sender is allowed', setting: 'superagent.allowed' },
        ],
      },
      tickets: { open: 2, ended: 1, attention: 1, review: 1, working: 0, idle: 0 },
      health: { ok: false, errors: 1 },
    });
    expect(await client.listTickets()).toEqual([
      {
        id: 't1',
        title: 'Fix the flaky checkout test',
        scope: 'repo',
        stage: 'person',
        action: 'review',
        attention: { id: 'att-1', question: 'Which major version?', status: 'pending' },
        assignment: { worker_session_id: 'superagent-worker-t1' },
        created_at: 1,
        updated_at: 2,
        mandate: {
          id: 'm1',
          policy_version: 'v1',
          scope: 'repo',
          strength: 'explicit',
          rules: ['fix'],
          actor: { source: 'github', id: 'alice' },
          source: 'github',
          basis: { via: 'addressed' },
        },
      },
    ]);
    await client.listTickets({ attentionOnly: true });
    expect(state.filters).toEqual([{ attentionOnly: false }, { attentionOnly: true }]);
    expect(await client.listSources()).toEqual([
      { id: 'inbox', kind: 'local-inbox', enabled: true, failures: 0, last_error: undefined },
      {
        id: 'github',
        kind: 'github',
        enabled: false,
        failures: 2,
        last_error: 'rate limited',
      },
    ]);
    expect(await client.health()).toEqual({
      ok: false,
      entries: [{ key: 'store', state: 'error', detail: 'corrupt' }],
    });
    expect(await client.policy()).toEqual({
      version: 'v1',
      accept_mode: 'observe',
      rules: [{ id: 'fix', name: 'Fix bugs', enabled: true, instruction: 'Fix reported bugs' }],
      sources: {
        github: {
          allowed: [{ source: 'github', id: 'alice', name: 'Alice' }],
          bots: [],
          admission: { issue: { unlisted_addressed: 'inferred' } },
        },
      },
    });
  });

  it('reads one ticket, polls a source and resets the policy', async () => {
    const { service, state } = makeService();
    const client = createInProcessSuperAgentClient(service);

    const ticket = await client.ticket('t1');
    expect(ticket.id).toBe('t1');
    expect(ticket.mandate?.strength).toBe('explicit');
    expect(state.ticketIds).toEqual(['t1']);

    await expect(client.ticket('missing')).rejects.toBeInstanceOf(SuperAgentApiError);

    expect(await client.pollSource('inbox')).toEqual({
      source_id: 'inbox',
      outcome: 'polled',
      triggers: 1,
      issues: 0,
      failures: 0,
    });
    expect(state.polls).toEqual(['inbox']);

    await client.resetPolicy();
    expect(state.resets).toBe(1);
  });

  it('mirrors the evaluation filter and ordering', async () => {
    const { service } = makeService();
    const client = createInProcessSuperAgentClient(service);

    expect(await client.listEvaluations({ decision: 'would_accept', limit: 20 })).toEqual([
      {
        id: 'evaluation-1',
        thread_key: 'gh:owner/repo#1',
        trigger_ids: ['trigger-1'],
        state: 'decided',
        decision: { kind: 'ignore', reason: 'observed', would_accept: true },
      },
    ]);
    const all = await client.listEvaluations();
    expect(all.map((evaluation) => evaluation.id)).toEqual([
      'evaluation-3',
      'evaluation-2',
      'evaluation-1',
    ]);
    expect(all[0]?.decision).toEqual({
      kind: 'accept',
      reason: 'matched',
      title: 'T',
      scope: 'repo',
      rules: ['fix'],
    });
  });

  it('merges a policy patch onto the current policy and forwards actions', async () => {
    const { service, state } = makeService();
    const client = createInProcessSuperAgentClient(service);

    await client.updatePolicy({
      accept_mode: 'auto',
      sources: {
        github: {
          allowed: [{ source: 'github', id: 'carol' }],
          bots: [],
          admission: { issue: { listed_unaddressed: 'inferred' } },
        },
      },
    });
    expect(state.updates).toEqual([
      {
        version: 'v1',
        acceptMode: 'auto',
        rules: [{ id: 'fix', name: 'Fix bugs', enabled: true, instruction: 'Fix reported bugs' }],
        sources: {
          github: {
            allowed: [{ source: 'github', id: 'carol', name: undefined }],
            bots: [],
            admission: { issue: { listedUnaddressed: 'inferred' } },
          },
        },
      },
    ]);

    await client.stopTicket('t1');
    await client.retryTicket('t2');
    await client.resumeTicket('t3');
    await client.answerTicket('t4', 'v2');
    await client.pause();
    await client.resume();
    expect(state.actions).toEqual(['stop:t1', 'retry:t2', 'resume:t3', 'answer:t4:v2']);
    expect(state.paused).toBe(1);
    expect(state.resumed).toBe(1);
  });
});

describe('engineAccessorOf', () => {
  it('returns the accessor only for an in-process client', () => {
    expect(engineAccessorOf(undefined)).toBeUndefined();
    expect(engineAccessorOf({})).toBeUndefined();
    expect(engineAccessorOf({ engineAccessor: {} })).toBeUndefined();
    const accessor = { get: () => undefined } as unknown as ServicesAccessor;
    expect(engineAccessorOf({ engineAccessor: accessor })).toBe(accessor);
  });
});

describe('SuperAgentRuntimeHost', () => {
  it('prefers the background host and never starts an in-process runtime', async () => {
    const { service, state } = makeService();
    const rest = makeRestClient();
    const daemonClient: SuperAgentClient = { ...makeRestClient(), origin: SUPERAGENT_DAEMON_ORIGIN };
    let closed = 0;
    const host = new SuperAgentRuntimeHost({
      harness: harnessWith(service),
      workDir: () => '/repo',
      warmConfig: () => Promise.resolve({}),
      createRestClient: () => Promise.resolve(rest),
      flagEnabled: () => true,
      openDaemon: () =>
        Promise.resolve({
          client: daemonClient,
          close: () => {
            closed += 1;
            return Promise.resolve();
          },
        }),
    });

    const client = await host.createClient();

    expect(client.origin).toBe(SUPERAGENT_DAEMON_ORIGIN);
    expect(state.starts).toBe(0);

    await host.stop();
    expect(closed).toBe(1);
    expect(state.stops).toBe(0);
  });

  it('reopens the background host after a transport failure', async () => {
    const { service, state } = makeService();
    const rest = makeRestClient();
    const healthy = makeRestClient();
    let opened = 0;
    let broken = false;
    const daemonClient: SuperAgentClient = {
      ...healthy,
      origin: SUPERAGENT_DAEMON_ORIGIN,
      status: () => {
        if (!broken) return healthy.status();
        const error = new Error('the background host closed the connection');
        Object.defineProperty(error, 'transport', { value: true });
        return Promise.reject(error);
      },
    };
    const host = new SuperAgentRuntimeHost({
      harness: harnessWith(service),
      workDir: () => '/repo',
      warmConfig: () => Promise.resolve({}),
      createRestClient: () => Promise.resolve(rest),
      flagEnabled: () => true,
      openDaemon: () => {
        opened += 1;
        return Promise.resolve({ client: daemonClient, close: () => Promise.resolve() });
      },
    });

    const first = await host.createClient();
    expect(first.origin).toBe(SUPERAGENT_DAEMON_ORIGIN);

    broken = true;
    let failed = false;
    try {
      await first.status();
    } catch {
      failed = true;
    }
    expect(failed).toBe(true);

    broken = false;
    const second = await host.createClient();
    expect(second.origin).toBe(SUPERAGENT_DAEMON_ORIGIN);
    expect(opened).toBe(2);
    expect(state.starts).toBe(0);
  });

  it('falls back to the in-process runtime when the background host is unavailable', async () => {
    const { service, state } = makeService();
    const rest = makeRestClient();
    const host = new SuperAgentRuntimeHost({
      harness: harnessWith(service),
      workDir: () => '/repo',
      warmConfig: () => Promise.resolve({}),
      createRestClient: () => Promise.resolve(rest),
      flagEnabled: () => true,
      openDaemon: () => Promise.resolve(undefined),
    });

    const client = await host.createClient();

    expect(client.origin).toBe(SUPERAGENT_IN_PROCESS_ORIGIN);
    expect(state.starts).toBe(1);
  });

  it('leaves the background host alone when the experiment is off', async () => {
    const { service } = makeService();
    const rest = makeRestClient();
    let opened = 0;
    const host = new SuperAgentRuntimeHost({
      harness: harnessWith(service),
      workDir: () => '/repo',
      warmConfig: () => Promise.resolve({}),
      createRestClient: () => Promise.resolve(rest),
      flagEnabled: () => false,
      openDaemon: () => {
        opened += 1;
        return Promise.resolve(undefined);
      },
    });

    await host.start();

    expect(opened).toBe(0);
  });

  it('starts the in-process runtime once and prefers it over REST', async () => {
    const { service, state } = makeService();
    const rest = makeRestClient();
    const problems: string[] = [];
    const host = new SuperAgentRuntimeHost({
      harness: harnessWith(service),
      workDir: () => '/repo/packages/app',
      warmConfig: () => Promise.resolve({}),
      createRestClient: () => Promise.resolve(rest),
      onProblem: (message) => problems.push(message),
    });

    await host.start();
    const client = await host.createClient();

    expect(state.starts).toBe(1);
    expect(client.origin).toBe(SUPERAGENT_IN_PROCESS_ORIGIN);
    expect(problems).toEqual([]);

    await host.stop();
    expect(state.stops).toBe(1);
  });

  it('resolves the workspace before start when no project instance is live yet', async () => {
    const { service, state } = makeService();
    const rest = makeRestClient();
    const problems: string[] = [];
    let resolved = false;
    Object.defineProperty(service, 'workspace', {
      get: () => {
        if (!resolved) {
          throw new Error(
            'superagent has no workspace yet; start the service or open a repository first (cwd /repo)',
          );
        }
        return { workspaceId: 'ws-1', root: '/repo' };
      },
    });
    (service as unknown as { resolveWorkspace: () => Promise<unknown> }).resolveWorkspace = () => {
      resolved = true;
      return Promise.resolve({ workspaceId: 'ws-1', root: '/repo' });
    };
    const host = new SuperAgentRuntimeHost({
      harness: harnessWith(service),
      workDir: () => '/repo',
      warmConfig: () => Promise.resolve({}),
      createRestClient: () => Promise.resolve(rest),
      onProblem: (message) => problems.push(message),
    });

    const client = await host.createClient();

    expect(client.origin).toBe(SUPERAGENT_IN_PROCESS_ORIGIN);
    expect(state.starts).toBe(1);
    expect(problems).toEqual([]);
  });

  it('falls back to REST when the host has no in-process engine', async () => {
    const rest = makeRestClient();
    const host = new SuperAgentRuntimeHost({
      harness: {},
      workDir: () => '/repo',
      warmConfig: () => Promise.resolve({}),
      createRestClient: () => Promise.resolve(rest),
    });

    expect((await host.createClient()).origin).toBe(rest.origin);
  });

  it('refuses to start a runtime for another project', async () => {
    const { service, state } = makeService({ root: '/other-repo' });
    const rest = makeRestClient();
    const problems: string[] = [];
    const host = new SuperAgentRuntimeHost({
      harness: harnessWith(service),
      workDir: () => '/repo',
      warmConfig: () => Promise.resolve({}),
      createRestClient: () => Promise.resolve(rest),
      onProblem: (message) => problems.push(message),
    });

    const client = await host.createClient();

    expect(state.starts).toBe(0);
    expect(client.origin).toBe(rest.origin);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('/other-repo');
  });

  it('falls back to REST and reports it when another host holds the store lock', async () => {
    const locked = Object.assign(new Error('timed out waiting for the superagent lock'), {
      code: 'superagent.locked',
    });
    const { service, state } = makeService({ startError: locked });
    const rest = makeRestClient();
    const problems: string[] = [];
    const host = new SuperAgentRuntimeHost({
      harness: harnessWith(service),
      workDir: () => '/repo',
      warmConfig: () => Promise.resolve({}),
      createRestClient: () => Promise.resolve(rest),
      onProblem: (message) => problems.push(message),
    });

    expect((await host.createClient()).origin).toBe(rest.origin);
    await host.createClient();

    expect(state.starts).toBe(1);
    expect(problems).toEqual([t('tui.superagent.inProcessLocked')]);
  });

  it('explains why the in-process runtime is unavailable when REST also fails', async () => {
    const { service } = makeService({ startError: new Error('boom') });
    const host = new SuperAgentRuntimeHost({
      harness: harnessWith(service),
      workDir: () => '/repo',
      warmConfig: () => Promise.resolve({}),
      createRestClient: () => Promise.reject(new Error('No running Kimi Code server was found.')),
      onProblem: mock(),
    });

    const attempt = host.createClient();
    await expect(attempt).rejects.toThrow('No running Kimi Code server was found.');
    await expect(attempt).rejects.toThrow('boom');
  });

  it('stops a runtime that finishes starting after teardown', async () => {
    const { service, state } = makeService();
    let release: () => void = () => {};
    let signalStarted: () => void = () => {};
    const started = new Promise<void>((resolve) => {
      signalStarted = () => resolve();
    });
    (service as unknown as { start: () => Promise<void> }).start = () =>
      new Promise<void>((resolve) => {
        state.starts += 1;
        release = () => resolve();
        signalStarted();
      });
    const rest = makeRestClient();
    const host = new SuperAgentRuntimeHost({
      harness: harnessWith(service),
      workDir: () => '/repo',
      warmConfig: () => Promise.resolve({}),
      createRestClient: () => Promise.resolve(rest),
    });

    const pending = host.createClient();
    await started;
    await host.stop();
    release();
    const client = await pending;

    expect(client.origin).toBe(rest.origin);
    expect(state.starts).toBe(1);
    expect(state.stops).toBe(1);
  });
});
