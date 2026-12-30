import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';

import {
  bootstrap,
  drainQueryStoreDisposals,
  drainSessionIndexMirror,
  IAgentLifecycleService,
  IAgentLoopService,
  IAppendLogStore,
  IConfigService,
  IEventBus,
  ISessionManager,
  logSeed,
  resolveLoggingConfig,
  MAIN_AGENT_ID,
  type AgentLoopBusEvent,
  type IAgentScopeHandle,
  type ISessionScopeHandle,
  type PromptOrigin,
  type Scope,
} from '@moonshot-ai/agent-core-v2';
import { createFakeModel, say, type FakeModel } from '@moonshot-ai/testkit/model';
import { removeDirectory } from '@moonshot-ai/testkit/fixtures';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SessionRatingHost } from '#/session-rating/node/index';

type LoopEventInput = {
  [E in AgentLoopBusEvent as E['type']]: Omit<E, 'agentId' | 'time'>;
}[AgentLoopBusEvent['type']];

let home: string;
let core: Scope;
let host: SessionRatingHost | undefined;
let model: FakeModel;
let now: number;
let records: Readonly<Record<string, unknown>>[];

beforeEach(async () => {
  model = createFakeModel();
  await model.listen();
  home = await mkdtemp(join(tmpdir(), 'rating-host-'));
  await writeFile(join(home, 'config.toml'), `default_model = "stub"

[providers.stub]
type = "openai"
base_url = "${model.baseUrl}"
api_key = "test-model-key"

[models.stub]
provider = "stub"
model = "stub"
max_context_size = 100000

[prompt_prediction]
enabled = false
`);
  core = bootstrap({
    homeDir: home,
    osHomeDir: home,
    cwd: home,
    env: {
      KIMI_CODE_MODEL_CATALOG_REFRESH_ON_START: '0',
      KIMI_CODE_MODEL_CATALOG_REFRESH_INTERVAL_MS: '0',
    },
    clientIdentity: { productName: 'test-host', version: '0.0.0-test', platform: 'test' },
  }, logSeed(resolveLoggingConfig({ homeDir: home, env: {} }))).app;
  await core.accessor.get(IConfigService).ready;
  now = 0;
  records = [];
  vi.spyOn(performance, 'now').mockImplementation(() => now);
});

afterEach(async () => {
  host?.dispose();
  host = undefined;
  for (const session of core.accessor.get(ISessionManager).list()) {
    await core.accessor.get(ISessionManager).close(session.id);
  }
  core.dispose();
  await drainSessionIndexMirror();
  await drainQueryStoreDisposals();
  vi.restoreAllMocks();
  try {
    model.verify();
  } finally {
    await model.close();
  }
  await removeDirectory(home);
});

function startHost(): SessionRatingHost {
  host = new SessionRatingHost(core, {
    telemetryDisabled: () => false,
    preview: true,
    log: (message, properties) => {
      if (message === 'session rating preview event') records.push(properties);
    },
  });
  return host;
}

async function mainAgent(session: ISessionScopeHandle): Promise<IAgentScopeHandle> {
  const agents = session.accessor.get(IAgentLifecycleService);
  if (agents.get(MAIN_AGENT_ID) === undefined) await agents.create({ agentId: MAIN_AGENT_ID });
  const agent = agents.handleOf(MAIN_AGENT_ID);
  if (agent === undefined) throw new Error('missing main agent');
  return agent;
}

async function completeTurn(agent: IAgentScopeHandle): Promise<void> {
  model.script(say('rating reply'));
  const loop = agent.accessor.get(IAgentLoopService);
  await loop.ready();
  loop.submit({ role: 'user', content: [{ type: 'text', text: 'rate this turn' }] });
  await loop.settled();
  await setImmediate();
  now += 2000;
}

function show(rating: SessionRatingHost, sessionId: string): void {
  const offer = rating.evaluate(sessionId);
  if (offer === undefined) throw new Error('expected a rating offer');
  rating.report(sessionId, { type: 'shown', appearanceId: offer.appearanceId });
}

describe('session rating host history', () => {
  it('shares normal session restoration without an extra history read', async () => {
    const manager = core.accessor.get(ISessionManager);
    const session = await manager.create({ workDir: home });
    await completeTurn(await mainAgent(session));
    await manager.close(session.id);
    const read = vi.spyOn(core.accessor.get(IAppendLogStore), 'read');
    const historyReads = (): number => read.mock.calls.filter(
      ([scope, key]) => scope.endsWith('/agents/main') && key === 'wire.jsonl',
    ).length;
    await manager.resume(session.id);
    const baselineReads = historyReads();
    expect(baselineReads).toBeGreaterThan(0);
    await manager.close(session.id);
    read.mockClear();
    const rating = startHost();
    const resumed = await manager.resume(session.id);
    if (resumed === undefined) throw new Error('missing resumed session');
    await completeTurn(await mainAgent(resumed));
    show(rating, session.id);
    expect(records.map((record) => record['user_turn_count'])).toEqual([2]);
    expect(historyReads()).toBe(baselineReads);
  });

  it('counts live turns and restored history before the next offer', async () => {
    const rating = startHost();
    const manager = core.accessor.get(ISessionManager);
    const session = await manager.create({ workDir: home });
    const agent = await mainAgent(session);
    await completeTurn(agent);
    await completeTurn(agent);
    show(rating, session.id);
    await manager.close(session.id);
    const resumed = await manager.resume(session.id);
    if (resumed === undefined) throw new Error('missing resumed session');
    await completeTurn(await mainAgent(resumed));
    show(rating, session.id);
    expect(records.map((record) => record['user_turn_count'])).toEqual([2, 3]);
  });

  it('catches up a host mounted after the agent has already restored', async () => {
    const manager = core.accessor.get(ISessionManager);
    const session = await manager.create({ workDir: home });
    const agent = await mainAgent(session);
    await completeTurn(agent);
    await completeTurn(agent);
    const rating = startHost();
    await completeTurn(agent);
    show(rating, session.id);
    expect(records.map((record) => record['user_turn_count'])).toEqual([3]);
  });

  it('ignores turns cancelled in turn.starting or blocked before step.started', async () => {
    const rating = startHost();
    const manager = core.accessor.get(ISessionManager);
    const session = await manager.create({ workDir: home });
    const agent = await mainAgent(session);
    const loop = agent.accessor.get(IAgentLoopService);
    await loop.ready();

    let releaseStarting!: () => void;
    let markStartingEntered!: () => void;
    const startingEntered = new Promise<void>((resolve) => { markStartingEntered = resolve; });
    const startingGate = new Promise<void>((resolve) => { releaseStarting = resolve; });
    const holdStarting = loop.addLoopHook({
      id: 'rating-hold-starting',
      point: 'turn.starting',
      hook: async () => {
        markStartingEntered();
        await startingGate;
      },
    });
    loop.submit({ role: 'user', content: [{ type: 'text', text: 'cancel me while starting' }] });
    await startingEntered;
    loop.cancel();
    releaseStarting();
    await loop.settled();
    holdStarting.dispose();

    const blockStarting = loop.addLoopHook({
      id: 'rating-block-starting',
      point: 'turn.starting',
      hook: () => ({ type: 'blocked' as const, cause: { by: 'prompt', reason: 'blocked' } }),
    });
    loop.submit({ role: 'user', content: [{ type: 'text', text: 'blocked at turn.starting' }] });
    await loop.settled();
    blockStarting.dispose();

    const blockStep = loop.addLoopHook({
      id: 'rating-block-step',
      point: 'step.starting',
      hook: () => ({ blocked: { by: 'hook', reason: 'blocked' } }),
    });
    loop.submit({ role: 'user', content: [{ type: 'text', text: 'blocked at step.starting' }] });
    await loop.settled();
    blockStep.dispose();

    now += 2000;
    expect(rating.evaluate(session.id)).toBeUndefined();
    expect(model.requests()).toHaveLength(0);

    await completeTurn(agent);
    show(rating, session.id);
    expect(records.map((record) => record['user_turn_count'])).toEqual([1]);
  });

  it('skips turn-started for continue turns while still observing their turn-ended', async () => {
    const rating = startHost();
    const manager = core.accessor.get(ISessionManager);
    const session = await manager.create({ workDir: home });
    const agent = await mainAgent(session);
    const loop = agent.accessor.get(IAgentLoopService);
    await loop.ready();

    model.script(say('first reply'));
    loop.submit({ role: 'user', content: [{ type: 'text', text: 'first question' }] });
    await loop.settled();

    now = 1_500;
    model.script(say('continued reply'));
    loop.loop.continue({ force: true });
    await loop.settled();

    now = 2_100;
    model.script(say('injection reply'));
    loop.notify({
      message: {
        role: 'user',
        content: [{ type: 'text', text: 'background note' }],
        attributes: { origin: { kind: 'injection', variant: 'tower_inbox' } as PromptOrigin },
      },
    });
    await loop.settled();

    now += 2000;
    show(rating, session.id);
    expect(records.map((record) => record['user_turn_count'])).toEqual([1]);

    await completeTurn(agent);
    show(rating, session.id);
    expect(records.map((record) => record['user_turn_count'])).toEqual([1, 2]);
  });

  it('commits resumed turns once and skips turn-started when a resumed turn has continue trigger', async () => {
    const rating = startHost();
    const manager = core.accessor.get(ISessionManager);
    const session = await manager.create({ workDir: home });
    const agent = await mainAgent(session);
    await agent.accessor.get(IAgentLoopService).ready();
    const bus = agent.accessor.get(IEventBus);
    const origin: PromptOrigin = { kind: 'user' };
    const emit = (event: LoopEventInput): void => {
      bus.publish({ ...event, agentId: MAIN_AGENT_ID, time: now } as AgentLoopBusEvent);
    };

    emit({ type: 'turn.resumed', turnId: 1, step: 1, trigger: 'normal', origin, promptIds: ['p1'] });
    emit({ type: 'step.started', turnId: 1, step: 1, stepId: 's1' });
    emit({ type: 'turn.ended', turnId: 1, outcome: { type: 'done' }, promptIds: ['p1'] });
    now += 2000;
    show(rating, session.id);
    expect(records.map((record) => record['user_turn_count'])).toEqual([1]);

    emit({ type: 'turn.resumed', turnId: 2, step: 1, trigger: 'continue', promptIds: [] });
    emit({ type: 'turn.ended', turnId: 2, outcome: { type: 'done' }, promptIds: [] });

    emit({ type: 'turn.starting', turnId: 3, trigger: 'normal', origin, promptIds: ['p3'] });
    emit({ type: 'turn.started', turnId: 3, trigger: 'normal', startBlocked: true, origin, promptIds: ['p3'] });
    emit({
      type: 'turn.ended',
      turnId: 3,
      outcome: { type: 'blocked', at: 'turn.starting', cause: { by: 'prompt', reason: 'blocked' } },
      promptIds: ['p3'],
    });
    emit({ type: 'turn.starting', turnId: 4, trigger: 'normal', origin, promptIds: ['p4'] });
    emit({ type: 'turn.started', turnId: 4, trigger: 'normal', origin, promptIds: ['p4'] });
    emit({ type: 'step.started', turnId: 4, step: 1, stepId: 's4', startBlocked: true });
    emit({
      type: 'turn.ended',
      turnId: 4,
      outcome: { type: 'blocked', at: 'step.starting', cause: { by: 'hook', reason: 'blocked' } },
      promptIds: ['p4'],
    });
    now += 2000;
    expect(rating.evaluate(session.id)).toBeUndefined();

    await completeTurn(agent);
    show(rating, session.id);
    expect(records.map((record) => record['user_turn_count'])).toEqual([1, 2]);
  });
});
