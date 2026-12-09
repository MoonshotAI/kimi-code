import { readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { createTestHome, deferred, type TestHome } from '@moonshot-ai/testkit/fixtures';
import { call, held, reply, say } from '@moonshot-ai/testkit/model';
import { expect, test as base, vi } from 'vitest';

import { encodeWorkDirKey } from '#/_base/utils/workdir-slug';
import { IAgentLoopService } from '#/agent/loop/loop';
import { DEFAULT_AGENT_PROFILE_NAME } from '#/app/agentProfileCatalog/agentProfileCatalog';
import { FileMarketCardStore } from '#/app/marketCards/fileMarketCardStore';
import type { MarketSecurityBinding } from '#/app/marketCards/marketCard';
import { IMarketCardService, IMarketDataSource, type MarketDataSource } from '#/app/marketCards/marketCardService';
import { IProjectService } from '#/app/project/project';
import { IHostClock } from '#/os/interface/hostClock';
import { IProjectTrustStore } from '#/project/projectTrust/projectTrustStore';
import { ISessionContext, makeSessionContext } from '#/session/sessionContext/sessionContext';
import { appServices, homeDirServices, MOCK_PROVIDER, sessionService, testkitAgentFixtures, type TestkitAgentFixtures } from '../../harness';

const input = {
  security_code: 'EX',
  requested_date: '2026-12-07',
  adjustment: 'unadjusted',
  title: 'Example close',
} as const;
const binding: MarketSecurityBinding = {
  securityCode: input.security_code,
  adjustment: input.adjustment,
  marketTimezone: 'Asia/Shanghai',
  currency: 'CNY',
  unit: 'share',
  adapterId: 'example',
  dataSourceName: 'example',
  actualSource: 'example',
};
const source: MarketDataSource = {
  resolveSecurity: async () => binding,
  query: async (_workspaceId, resolved, tradeDate, outputDir) => {
    const rawCsv = Buffer.from('security,close\nEX,128.40\n');
    await writeFile(join(outputDir, 'example.csv'), rawCsv);
    const record = { ...resolved, tradeDate, close: '128.40', finalized: true };
    return {
      rawCsv,
      responseText: 'Example closing price',
      queryParameters: { tradeDate },
      candidates: [{ ...record, evidence: Object.fromEntries(Object.keys(record).map(
        (field) => [field, { kind: 'record', reference: field }],
      )) }],
    };
  },
};

const sessionId = 'test-session';
const test = base.extend<TestkitAgentFixtures & { home: TestHome }>({
  ...testkitAgentFixtures(),
  home: async ({ model: _model }, use) => {
    const home = await createTestHome('market-card-tool');
    try {
      await use(home);
    } finally {
      await home.remove();
    }
  },
  agent: async ({ home, model }, use) => {
    const workspaceId = encodeWorkDirKey(home.workspace);
    const sessionScope = `sessions/${workspaceId}/${sessionId}`;
    const fixtures = testkitAgentFixtures(
      { autoConfigure: false, cwd: home.workspace },
      homeDirServices(home.dataDir),
      sessionService(ISessionContext, makeSessionContext({
        sessionId,
        workspaceId,
        cwd: home.workspace,
        sessionScope,
        sessionDir: join(home.dataDir, sessionScope),
      })),
      appServices((reg) => reg.defineInstance(IMarketDataSource, source)),
    );
    await fixtures.agent({ model }, async (agent) => {
      const project = await agent.get(IProjectService).reviveImplicit(workspaceId, home.workspace);
      await agent.get(IProjectTrustStore).forProject(project).trust();
      await agent.get(IAgentLoopService).bindProfile({ profile: DEFAULT_AGENT_PROFILE_NAME, model: MOCK_PROVIDER.model });
      await use(agent);
    });
  },
});
const toolName = 'CreateMarketCard';
const toolCallId = 'call_market_card';
const prompt = { input: [{ type: 'text' as const, text: 'Save my market card.' }] };

test('does not save a card when its conversation is cancelled during security resolution', async ({ agent, model, home }) => {
  const service = agent.get(IMarketCardService);
  const workspaceId = agent.get(ISessionContext).workspaceId;
  const resolving = deferred();
  const resolved = deferred<MarketSecurityBinding>();
  const settled = deferred();
  const create = service.create.bind(service);
  const creation = vi.spyOn(service, 'create').mockImplementation((...args) => create(...args).finally(settled.resolve));
  const security = vi.spyOn(source, 'resolveSecurity').mockImplementationOnce(async () => {
    resolving.resolve();
    return resolved.promise;
  });
  const query = vi.spyOn(source, 'query');
  try {
    await agent.rpc.setPermission({ mode: 'yolo' });
    model.script(reply(call(toolName, input, { id: toolCallId })));
    await agent.rpc.prompt(prompt);
    await resolving.promise;
    const ended = agent.untilTurnEnd();
    await agent.rpc.cancel({});
    await ended;
    resolved.resolve(binding);
    await settled.promise;

    await expect(service.list(workspaceId)).resolves.toEqual([]);
    await expect(stat(join(home.workspace, '.kimi', 'market-cards'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(query).not.toHaveBeenCalled();
  } finally {
    resolved.resolve(binding);
    creation.mockRestore();
    security.mockRestore();
    query.mockRestore();
  }
});

test('does not start a refresh when its conversation is cancelled before admission', async ({ agent, model }) => {
  const service = agent.get(IMarketCardService);
  const workspaceId = agent.get(ISessionContext).workspaceId;
  const existing = await service.create(workspaceId, {
    securityCode: input.security_code, requestedDate: input.requested_date, adjustment: input.adjustment,
    idempotencyKey: 'before-cancelled-refresh',
  });
  const { cardId } = existing.card;
  await vi.waitFor(async () => expect((await service.get(workspaceId, cardId)).lastSuccess?.runId).toBe(existing.runId));
  const entered = deferred();
  const release = deferred();
  const find = FileMarketCardStore.prototype.getRunByIdempotencyKey;
  const lookup = vi.spyOn(FileMarketCardStore.prototype, 'getRunByIdempotencyKey').mockImplementationOnce(async function (this: FileMarketCardStore, ...args) {
    entered.resolve();
    await release.promise;
    return find.apply(this, args);
  });
  const query = vi.spyOn(source, 'query');
  try {
    await agent.rpc.setPermission({ mode: 'yolo' });
    model.script(reply(call('RefreshMarketCard', { card_id: cardId })));
    await agent.rpc.prompt(prompt);
    await entered.promise;
    const ended = agent.untilTurnEnd();
    await agent.rpc.cancel({});
    await ended;
    release.resolve();
    await service.refresh(workspaceId, cardId, { idempotencyKey: 'before-cancelled-refresh' });

    expect((await service.get(workspaceId, cardId)).lastAttempt?.runId).toBe(existing.runId);
    expect(query).not.toHaveBeenCalled();
  } finally {
    release.resolve();
    lookup.mockRestore();
    query.mockRestore();
  }
});

for (const tool of ['CreateMarketCard', 'RefreshMarketCard']) {
  test(`keeps an accepted ${tool} query running after its conversation is cancelled`, async ({ agent, model }) => {
    const service = agent.get(IMarketCardService);
    const workspaceId = agent.get(ISessionContext).workspaceId;
    let cardId: string | undefined;
    if (tool === 'RefreshMarketCard') {
      const existing = await service.create(workspaceId, {
        securityCode: input.security_code, requestedDate: input.requested_date, adjustment: input.adjustment,
        idempotencyKey: 'before-cancelled-turn',
      });
      cardId = existing.card.cardId;
      await vi.waitUntil(async () => (await service.get(workspaceId, existing.card.cardId)).lastSuccess?.runId === existing.runId);
    }
    const release = deferred();
    const query = source.query;
    let querySignal: AbortSignal | undefined;
    const reading = vi.spyOn(source, 'query').mockImplementationOnce(async (...args) => {
      querySignal = args[4];
      await release.promise;
      return query(...args);
    });
    try {
      await agent.rpc.setPermission({ mode: 'yolo' });
      model.script(reply(call(tool, tool === 'CreateMarketCard' ? input : { card_id: cardId })), held('accepted-card', say('Accepted.'), 1));
      await agent.rpc.prompt(prompt);
      await model.hold('accepted-card').reached();
      const [accepted] = await service.list(workspaceId);
      expect(accepted?.lastAttempt?.state).toBe('running');
      const ended = agent.untilTurnEnd();
      await agent.rpc.cancel({});
      model.hold('accepted-card').release();
      await ended;
      expect(querySignal?.aborted).toBe(false);
      release.resolve();
      await vi.waitFor(async () => expect((await service.get(workspaceId, accepted!.cardId)).lastSuccess?.runId).toBe(accepted?.lastAttempt?.runId));
    } finally {
      release.resolve();
      reading.mockRestore();
    }
  });
}

test('refreshes the saved card through an approved conversation tool and replays its artifact reference', async ({ agent, model }) => {
  const workspaceId = agent.get(ISessionContext).workspaceId;
  const service = agent.get(IMarketCardService);
  const saved = await service.create(workspaceId, {
    securityCode: input.security_code,
    requestedDate: input.requested_date,
    adjustment: input.adjustment,
    title: input.title,
    sourceSessionId: sessionId,
    idempotencyKey: 'before-refresh',
  });
  await vi.waitFor(async () => {
    expect((await service.get(workspaceId, saved.card.cardId)).lastSuccess?.runId).toBe(saved.runId);
  });
  vi.spyOn(agent.get(IHostClock), 'now').mockReturnValue(new Date('2026-12-08T17:00:00Z'));
  await agent.rpc.setPermission({ mode: 'manual' });
  model.script(reply(call('RefreshMarketCard', { card_id: saved.card.cardId }, { id: 'refresh_market_card' })), say('Refresh started.'));
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'Refresh my saved market card.' }] });
  const approval = await agent.takeApprovalRequest();
  expect(model.requests('main')[0]?.view.tools.map(({ name }) => name)).toContain('RefreshMarketCard');
  expect(approval.events).toContainEqual(expect.objectContaining({
    event: 'permission.approval.requested',
    args: expect.objectContaining({ toolName: 'RefreshMarketCard' }),
  }));
  expect((await service.get(workspaceId, saved.card.cardId)).lastAttempt?.runId).toBe(saved.runId);
  approval.respond({ decision: 'approved', selectedLabel: 'approve' });
  await agent.untilTurnEnd();
  const refreshed = await service.get(workspaceId, saved.card.cardId);
  expect(refreshed.identity).toEqual(saved.card.identity);
  expect(refreshed.lastAttempt?.requestedDate).toBe('2026-12-09');
  expect(refreshed.lastAttempt?.runId).not.toBe(saved.runId);
  const reference = JSON.stringify({
    schema_version: 1,
    kind: 'market_card',
    workspace_id: workspaceId,
    card_id: saved.card.cardId,
    run_id: refreshed.lastAttempt?.runId,
    title: input.title,
  });
  expect(model.requests('main')[1]?.texts('tool')).toEqual([reference]);
  await vi.waitFor(async () => {
    expect((await service.get(workspaceId, saved.card.cardId)).lastSuccess?.runId).toBe(refreshed.lastAttempt?.runId);
  });
  const resumed = await agent.resumeFromWire();
  try {
    expect((await resumed.rpc.getContext({})).history).toContainEqual(expect.objectContaining({
      role: 'tool',
      toolCallId: 'refresh_market_card',
      content: [{ type: 'text', text: reference }],
    }));
  } finally {
    await resumed.dispose();
  }
  await expect(service.list(workspaceId)).resolves.toHaveLength(1);
});

for (const scenario of ['rejected', 'plan', 'injected workspace', 'unknown card'] as const) {
  test(`does not publish a refresh artifact for ${scenario}`, async ({ agent, model }) => {
    const workspaceId = agent.get(ISessionContext).workspaceId;
    const service = agent.get(IMarketCardService);
    const saved = await service.create(workspaceId, {
      securityCode: input.security_code,
      requestedDate: input.requested_date,
      adjustment: input.adjustment,
      idempotencyKey: 'before-invalid-refresh',
    });
    await vi.waitFor(async () => {
      expect((await service.get(workspaceId, saved.card.cardId)).lastSuccess?.runId).toBe(saved.runId);
    });
    await agent.rpc.setPermission({ mode: scenario === 'rejected' ? 'manual' : 'yolo' });
    if (scenario === 'plan') await agent.rpc.enterPlan({});
    const args = {
      card_id: scenario === 'unknown card' ? '00000000-0000-4000-8000-000000000001' : saved.card.cardId,
      ...(scenario === 'injected workspace' ? { workspace_id: 'another-workspace' } : {}),
    };
    model.script(reply(call('RefreshMarketCard', args, { invalid: scenario === 'injected workspace' })), say('Could not refresh.'));
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'Refresh the card.' }] });
    if (scenario === 'rejected') await agent.untilApproval(false);
    await agent.untilTurnEnd();
    const result = model.requests('main')[1]?.texts('tool').join('\n');
    expect(result).toContain({
      rejected: 'rejected',
      plan: 'ExitPlanMode',
      'injected workspace': 'Invalid',
      'unknown card': 'could not be refreshed',
    }[scenario]);
    expect(result).not.toContain('"kind":"market_card"');
    expect((await service.get(workspaceId, saved.card.cardId)).lastAttempt?.runId).toBe(saved.runId);
    await expect(service.list(workspaceId)).resolves.toHaveLength(1);
  });
}

test('asks before saving a market card and retains the same reference when the session resumes', async ({ agent, model, home }) => {
  expect(agent.get(IAgentLoopService).getActiveToolNames()).toContain(toolName);
  await agent.rpc.setPermission({ mode: 'manual' });
  const workspaceId = agent.get(ISessionContext).workspaceId;
  const service = agent.get(IMarketCardService);
  model.script(reply(call(toolName, input, { id: toolCallId })), say('Saved.'));
  await agent.rpc.prompt(prompt);

  const approval = await agent.takeApprovalRequest();
  expect(model.requests('main')[0]?.view.tools.map(({ name }) => name)).toContain(toolName);
  expect(approval.events).toContainEqual(expect.objectContaining({
    event: 'permission.approval.requested',
    args: expect.objectContaining({
      toolName,
      display: {
        kind: 'generic',
        summary: 'Save a market card for EX on 2026-12-07',
        detail: input,
      },
    }),
  }));
  await expect(service.list(workspaceId)).resolves.toEqual([]);
  await expect(stat(join(home.workspace, '.kimi', 'market-cards'))).rejects.toMatchObject({ code: 'ENOENT' });
  approval.respond({ decision: 'approved', selectedLabel: 'approve' });
  await agent.untilTurnEnd();

  const [card] = await service.list(workspaceId);
  expect(card?.identity?.sourceSessionId).toBe(sessionId);
  const reference = JSON.stringify({
    schema_version: 1,
    kind: 'market_card',
    workspace_id: workspaceId,
    card_id: card?.cardId,
    run_id: card?.lastAttempt?.runId,
    title: input.title,
  });
  expect(model.requests('main')[1]?.texts('tool')).toEqual([reference]);
  const identityFile = join(home.workspace, '.kimi', 'market-cards', card!.cardId, 'identity.json');
  expect(JSON.parse(await readFile(identityFile, 'utf8'))).toMatchObject({
    cardId: card!.cardId,
    workspaceId,
    title: input.title,
    sourceSessionId: sessionId,
  });
  await vi.waitFor(async () => {
    const saved = await service.get(workspaceId, card!.cardId);
    expect(saved.lastSuccess?.runId).toBe(card?.lastAttempt?.runId);
  });

  const resumed = await agent.resumeFromWire();
  try {
    expect((await resumed.rpc.getContext({})).history).toContainEqual(expect.objectContaining({
      role: 'tool',
      toolCallId,
      content: [{ type: 'text', text: reference }],
    }));
    model.script(say('I remember the saved card.'));
    await resumed.rpc.prompt({ input: [{ type: 'text', text: 'Which card did I save?' }] });
    await resumed.untilTurnEnd();
    expect(model.requests('main')[2]?.texts('tool')).toEqual([reference]);
    await expect(service.list(workspaceId)).resolves.toHaveLength(1);
  } finally {
    await resumed.dispose();
  }
});

test('keeps a previously bound default profile’s tool list after restoring the session', async ({ agent, model }) => {
  const loop = agent.get(IAgentLoopService);
  const snapshot = loop.bindingSnapshot();
  const activeToolNames = snapshot.activeToolNames!.filter((name) => name !== toolName);
  await loop.applyBindingSnapshot({ ...snapshot, activeToolNames });

  const resumed = await agent.resumeFromWire();
  try {
    const profile = resumed.get(IAgentLoopService).bindingSnapshot();
    expect(profile.profileName).toBe(DEFAULT_AGENT_PROFILE_NAME);
    expect(profile.activeToolNames).toEqual(activeToolNames);
    model.script(say('Ready.'));
    await resumed.rpc.prompt({ input: [{ type: 'text', text: 'Hello again.' }] });
    await resumed.untilTurnEnd();
    expect(model.requests('main')[0]?.view.tools.map(({ name }) => name)).not.toContain(toolName);
  } finally {
    await resumed.dispose();
  }
});

for (const { scenario, args, expected, plan, reject } of [
  { scenario: 'rejected approval', args: input, expected: 'rejected', plan: false, reject: true },
  { scenario: 'Plan mode', args: input, expected: 'ExitPlanMode', plan: true, reject: false },
  { scenario: 'an impossible date', args: { ...input, requested_date: '2026-02-30' }, expected: 'Invalid', plan: false, reject: false },
  { scenario: 'an injected workspace ID', args: { ...input, workspace_id: 'another-workspace' }, expected: 'Invalid', plan: false, reject: false },
]) {
  test(`leaves the workspace untouched after ${scenario}`, async ({ agent, model, home }) => {
    await agent.rpc.setPermission({ mode: reject ? 'manual' : 'yolo' });
    if (plan) await agent.rpc.enterPlan({});
    model.script(reply(call(toolName, args, { id: toolCallId, invalid: 'workspace_id' in args })), say('Could not save.'));
    await agent.rpc.prompt(prompt);
    if (reject) await agent.untilApproval(false);
    await agent.untilTurnEnd();

    const result = model.requests('main')[1]?.texts('tool').join('\n');
    expect(result).toContain(expected);
    expect(result).not.toContain('"kind":"market_card"');
    await expect(agent.get(IMarketCardService).list(agent.get(ISessionContext).workspaceId)).resolves.toEqual([]);
    await expect(stat(join(home.workspace, '.kimi', 'market-cards'))).rejects.toMatchObject({ code: 'ENOENT' });
  });
}
