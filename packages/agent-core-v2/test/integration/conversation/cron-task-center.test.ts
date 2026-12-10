import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { createTestHome, deferred, ONE_PIXEL_PNG_BASE64, solidPng } from '@moonshot-ai/testkit/fixtures';
import { call, held, httpError, say } from '@moonshot-ai/testkit/model';
import { expect, test as base, vi } from 'vitest';

import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentTaskOutputService } from '#/agent/task/taskOutput';
import { IAgentTaskService } from '#/agent/task/task';
import { StorageError, StorageErrors } from '#/persistence/interface/storage';
import { IAgentMediaResolverService } from '#/agent/media/mediaResolver';
import { ISessionMediaStore } from '#/agent/media/sessionMediaStore';
import { mcpResultToExecutableOutput } from '#/agent/mcp/output';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { shapeTool } from '../../harness/toolResultShapes';
import { IWireService } from '#/wire/wire';
import { CoreLoopEvent } from '#/agent/loop/coreLoopEvent';
import { IEventBus } from '#/app/event/eventBus';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { CronExecutionFinished, CronExecutionHandingOff, CronExecutionObserved } from '#/features/cron/cronExecutionOps';
import { IAgentCronService } from '#/features/cron/cronService';
import { IAgentSwarmService } from '#/features/swarm/agent/swarm';
import { SwarmMemberTasks } from '#/features/swarm/session/swarmMemberTask';
import { sessionService, createCommandRunner, execEnvServices, createTestAgent, InMemoryWireRecordPersistence, swarmServices, testkitAgentFixtures, type TestAgentContext, type TestkitAgentFixtures } from '../../harness';

const test = base.extend<TestkitAgentFixtures & { clockFile: string }>({
  ...testkitAgentFixtures(),
  clockFile: async ({ agent }, use) => {
    const home = await createTestHome('cron-task-center');
    const file = join(home.workspace, 'clock');
    try {
      writeFileSync(file, '1800000000000');
      agent.kimiConfig = {
        ...agent.kimiConfig,
        cron: { clock: `file:${file}`, manualTick: true, noJitter: true },
      };
      await agent.restorePersisted();
      await agent.rpc.setPermission({ mode: 'yolo' });
      await use(file);
    } finally {
      await home.remove();
    }
  },
});

test('does not process the second scheduled prompt before the first settles', async ({ agent, model, clockFile }) => {
  model.script(
    call('CronCreate', { cron: '* * * * *', prompt: 'first', recurring: false }),
    call('CronCreate', { cron: '* * * * *', prompt: 'second', recurring: false }),
    say('scheduled'), held('first', say('first done')), held('second', say('second done')),
  );
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'schedule two runs' }] });
  await agent.untilTurnEnd();
  const cron = agent.get(IAgentCronService);
  writeFileSync(clockFile, '1800000060000');
  await cron.tick();
  await model.hold('first').reached();
  expect([...cron.getExecutionState().executions.values()].map((run) => run.state)).toEqual(['running', 'queued']);
  model.hold('first').release();
  await model.hold('second').reached();
  expect([...cron.getExecutionState().executions.values()].map((run) => run.state)).toEqual(['finished', 'running']);
  model.hold('second').release();
  await agent.untilTurnEnd();
});

test('keeps the scheduled occurrence after a manual run', async ({ agent, model, clockFile }) => {
  model.script(call('CronCreate', { cron: '* * * * *', prompt: 'check', recurring: false }),
    say('scheduled'), held('manual', say('manual done')), held('scheduled', say('scheduled done')));
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'schedule one run' }] });
  await agent.untilTurnEnd();
  const cron = agent.get(IAgentCronService);
  const [task] = cron.list();
  const manual = await cron.requestRun(task!.id, { idempotencyKey: 'request' });
  await model.hold('manual').reached();
  expect(cron.getTask(task!.id)).toEqual(task);
  await expect(cron.requestRun(task!.id, { idempotencyKey: 'another' })).rejects.toThrow(/unresolved/);
  writeFileSync(clockFile, '1800000060000');
  model.hold('manual').release();
  await model.hold('scheduled').reached();
  const retry = await cron.requestRun(task!.id, { idempotencyKey: 'request' });
  expect(retry.executionId).toBe(manual.executionId);
  expect(cron.getTask(task!.id)).toBeUndefined();
  expect([...cron.getExecutionState().executions.values()][1]?.executionId).not.toBe(manual.executionId);
  model.hold('scheduled').release();
  await agent.untilTurnEnd();
});

test('cancel wins before handoff and preserves a running execution', async ({ agent, model, clockFile }) => {
  model.script(
    call('CronCreate', { cron: '* * * * *', prompt: 'first', recurring: true }),
    call('CronCreate', { cron: '* * * * *', prompt: 'second', recurring: true }),
    say('scheduled'), held('first', say('first done')),
  );
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'schedule tasks' }] });
  await agent.untilTurnEnd();
  const cron = agent.get(IAgentCronService);
  writeFileSync(clockFile, '1800000060000');
  await cron.tick();
  await model.hold('first').reached();
  const [first, second] = [...cron.getExecutionState().executions.values()];
  await cron.cancelSchedule(first!.taskId);
  await cron.cancelSchedule(second!.taskId);
  expect(cron.getExecutionState().executions.get(first!.executionId)?.state).toBe('running');
  expect(cron.getExecutionState().executions.get(second!.executionId)?.state).toBe('cancelled');
  model.hold('first').release();
  await agent.untilTurnEnd();
  expect(model.requests()).toHaveLength(4);
});

test('delivers a queued manual run after the schedule is cancelled', async ({ agent, model, clockFile }) => {
  expect(clockFile).toBeTruthy();
  model.script(call('CronCreate', { cron: '* * * * *', prompt: 'manual after cancel', recurring: false }),
    say('scheduled'), held('user', say('user done')), held('manual', say('manual done')));
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'schedule one run' }] });
  await agent.untilTurnEnd();
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'another question' }] });
  await model.hold('user').reached();
  const cron = agent.get(IAgentCronService);
  const [task] = cron.list();
  const manual = await cron.requestRun(task!.id, { idempotencyKey: 'request' });
  await cron.cancelSchedule(task!.id);
  expect(cron.getExecutionState().executions.get(manual.executionId)?.state).toBe('queued');
  model.hold('user').release();
  await model.hold('manual').reached();
  expect(model.requests().at(-1)?.texts('user').at(-1)).toContain('manual after cancel');
  model.hold('manual').release();
  await agent.untilTurnEnd();
});

test('honors cancellation submitted while the first due intent is being recorded', async ({ agent, model, clockFile }) => {
  model.script(call('CronCreate', { cron: '* * * * *', prompt: 'cancel me', recurring: false }), say('scheduled'));
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'schedule one run' }] });
  await agent.untilTurnEnd();
  const cron = agent.get(IAgentCronService);
  const [task] = cron.list();
  writeFileSync(clockFile, '1800000060000');
  await Promise.all([cron.tick(), cron.cancelSchedule(task!.id)]);
  expect([...cron.getExecutionState().executions.values()]).toMatchObject([{ state: 'cancelled' }]);
  expect(model.requests()).toHaveLength(2);
});

test('attributes the cron answer before later user and notification inputs are consumed', async ({ agent, model, clockFile }) => {
  model.script(call('CronCreate', { cron: '* * * * *', prompt: 'run report', recurring: false }), say('scheduled'), say('interleaved input handled'), held('last competing request', say('final response')));
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'schedule one run' }] });
  await agent.untilTurnEnd();
  const loop = agent.get(IAgentLoopService);
  const cron = agent.get(IAgentCronService);
  const finished = deferred();
  const terminal = agent.dispatcher.onDidDispatch(CronExecutionFinished, () => { finished.resolve(); });
  const subscription = agent.get(IEventBus).subscribe(CoreLoopEvent, ({ event }) => {
    if (event.type === 'prompt.notified' && event.message.attributes?.origin?.kind === 'cron_job') {
      loop.notify({ role: 'user', content: [{ type: 'text', text: 'other notification' }] });
      loop.submit({ role: 'user', content: [{ type: 'text', text: 'ordinary user question' }] });
    }
  });
  try {
    writeFileSync(clockFile, '1800000060000');
    await cron.tick();
    await model.hold('last competing request').reached();
    const texts = model.requests().flatMap((request) => request.texts('user'));
    expect(texts).toContain('ordinary user question');
    expect(texts).toContain('other notification');
    model.hold('last competing request').release();
    await finished.promise;
    await loop.settled();
    const [execution] = [...cron.getExecutionState().executions.values()];
    expect(execution?.state).toBe('finished');
    const history = agent.get(IWireService).readRestoreChains().journal;
    const prompt = history.find((record) => record.type === 'turn.prompt' && record['promptId'] === execution?.promptId);
    expect(execution?.turnIds).toEqual([String(prompt?.['turnId'])]);
    expect(execution?.resultRefs).toContainEqual({ kind: 'session', turnId: String(prompt?.['turnId']) });
    expect(model.requests()[2]?.texts('user')).toEqual(['schedule one run', expect.stringContaining('run report')]);
    expect(model.requests()[3]?.texts('user').slice(-2)).toEqual(['ordinary user question', 'other notification']);
  } finally {
    subscription.dispose();
    terminal.dispose();
  }
});

test('advances a recurring schedule across consecutive periods', async ({ agent, model, clockFile }) => {
  model.script(
    call('CronCreate', { cron: '* * * * *', prompt: 'report' }),
    say('scheduled'),
    say('first'),
    say('second')
  );
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'schedule' }] });
  await agent.untilTurnEnd();
  const cron = agent.get(IAgentCronService);
  const done = deferred();
  agent.dispatcher.onDidDispatch(CronExecutionFinished, () => done.resolve());
  writeFileSync(clockFile, '1800000060000');
  await cron.tick();
  await done.promise;
  const secondDone = deferred();
  agent.dispatcher.onDidDispatch(CronExecutionFinished, () => secondDone.resolve());
  writeFileSync(clockFile, '1800000120000');
  await cron.tick();
  await secondDone.promise;
  expect([...cron.getExecutionState().executions.values()].map((execution) => execution.scheduledAt)).toEqual([
    1800000060000, 1800000120000,
  ]);
  expect(model.requests()).toHaveLength(4);
});

test('finishes the current cron turn when a normal user request queues behind it', async ({
  agent,
  model,
  clockFile,
}) => {
  model.script(
    call('CronCreate', { cron: '* * * * *', prompt: 'report' }),
    say('scheduled'),
    held('report', say('fully done')),
    say('user reply')
  );
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'schedule' }] });
  await agent.untilTurnEnd();
  const cron = agent.get(IAgentCronService);
  const done = deferred();
  agent.dispatcher.onDidDispatch(CronExecutionFinished, () => done.resolve());
  writeFileSync(clockFile, '1800000060000');
  await cron.tick();
  await model.hold('report').reached();
  agent
    .get(IAgentLoopService)
    .submit({ role: 'user', content: [{ type: 'text', text: 'unrelated next question' }] });
  model.hold('report').release();
  await done.promise;
  expect([...cron.getExecutionState().executions.values()][0]?.state).toBe('finished');
});

test('keeps cron attribution when a system reminder is appended', async ({ agent, model, clockFile }) => {
  model.script(call('CronCreate', { cron: '* * * * *', prompt: 'report' }), say('scheduled'), say('fully done'));
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'schedule' }] });
  await agent.untilTurnEnd();
  const cron = agent.get(IAgentCronService);
  const done = deferred();
  agent.dispatcher.onDidDispatch(CronExecutionFinished, () => done.resolve());
  agent.get(IEventBus).subscribe(CoreLoopEvent, ({ event }) => {
    if (event.type === 'turn.started' && event.message?.attributes?.origin?.kind === 'cron_job')
      agent
        .get(IAgentLoopService)
        .remind({
          role: 'user',
          content: [{ type: 'text', text: 'system reminder' }],
          attributes: { origin: { kind: 'injection' } },
        });
  });
  writeFileSync(clockFile, '1800000060000');
  await cron.tick();
  await done.promise;
  expect([...cron.getExecutionState().executions.values()][0]?.state).toBe('finished');
});

test('releases the handoff position after a transient persistence failure', async ({ agent, model, clockFile }) => {
  model.script(call('CronCreate', { cron: '* * * * *', prompt: 'first', recurring: false }),
    call('CronCreate', { cron: '* * * * *', prompt: 'second', recurring: false }), say('scheduled'), held('recovered second', say('second completed')));
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'schedule two runs' }] });
  await agent.untilTurnEnd();
  const cron = agent.get(IAgentCronService);
  const original = agent.dispatcher.flush.bind(agent.dispatcher);
  const rejected = deferred();
  let fail = true;
  const flush = vi.spyOn(agent.dispatcher, 'flush').mockImplementation(async () => {
    if (fail && [...cron.getExecutionState().executions.values()].some((entry) => entry.state === 'handing_off')) {
      fail = false;
      rejected.resolve();
      throw new Error('Storage temporarily unavailable');
    }
    await original();
  });
  try {
    writeFileSync(clockFile, '1800000060000');
    await cron.tick();
    await rejected.promise;
    await cron.tick();
    expect([...cron.getExecutionState().executions.values()][0]?.state).toBe('needs_review');
    await model.hold('recovered second').reached();
    expect(model.requests().at(-1)?.texts('user').at(-1)).toContain('second');
    model.hold('recovered second').release();
    await agent.get(IAgentLoopService).settled();
  } finally {
    flush.mockRestore();
  }
});

test.for(['scheduled', 'manual'] as const)('drains a retained %s execution and journals later periods despite the retired flag being off', async (trigger, { model, agent }) => {
  vi.stubEnv('KIMI_CODE_EXPERIMENTAL_WORKSPACE_TASK_CENTER', '0');
  const start = 1_800_000_000_000;
  const due = start + 60_000;
  const home = await createTestHome('cron-retired-flag');
  const file = join(home.workspace, 'clock');
  await agent.restorePersisted();
  const persistence = new InMemoryWireRecordPersistence([
    ...agent.get(IWireService).readRestoreChains().journal,
    { type: 'cron.add', task: { id: 'task', cron: '* * * * *', prompt: 'retained report', createdAt: start } },
    { type: 'cron.execution_queued', executionId: 'retained', taskId: 'task', trigger, requestedAt: start,
      promptId: 'retained-prompt', idempotencyKey: 'key',
      ...(trigger === 'scheduled' ? { scheduledAt: due, occurrenceEnd: due, coalescedCount: 1 } : {}) },
  ]);
  const ctx = createTestAgent({ model, persistence });
  try {
    writeFileSync(file, String(trigger === 'scheduled' ? due : start));
    ctx.kimiConfig = { ...ctx.kimiConfig, cron: { clock: `file:${file}`, manualTick: true, noJitter: true } };
    const cron = ctx.get(IAgentCronService);
    const done = deferred();
    ctx.dispatcher.onDidDispatch(CronExecutionFinished, () => done.resolve());
    model.script(say('retained done'), held('next', say('next done')));
    await ctx.restorePersisted();
    await done.promise;
    expect(cron.getExecutionState().executions.get('retained')).toMatchObject({ state: 'finished', promptId: 'retained-prompt' });
    const next = trigger === 'scheduled' ? due + 60_000 : due;
    writeFileSync(file, String(next));
    await cron.tick();
    await model.hold('next').reached();
    expect(cron.getTask('task')?.lastFiredAt).toBe(next);
    expect([...cron.getExecutionState().executions.values()]).toMatchObject([
      { executionId: 'retained', state: 'finished' }, { trigger: 'scheduled', state: 'running' },
    ]);
    expect(model.requests()).toHaveLength(2);
    model.hold('next').release();
    await ctx.get(IAgentLoopService).settled();
  } finally {
    await ctx.dispose();
    await home.remove();
  }
});

test.for(['failed', 'finished', 'interrupted'] as const)(
  'recovers an attributable %s execution while a user prompt queues',
  async (wanted, { agent, model, clockFile }) => {
    model.script(
      call('CronCreate', { cron: '* * * * *', prompt: 'report' }),
      say('scheduled'),
      held('report', wanted === 'failed' ? httpError(400) : say('fully done')),
      say('user reply'),
    );
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'schedule' }] });
    await agent.untilTurnEnd();
    const cron = agent.get(IAgentCronService);
    const done = deferred();
    agent.dispatcher.onDidDispatch(CronExecutionFinished, () => done.resolve());
    writeFileSync(clockFile, '1800000060000');
    await cron.tick();
    await model.hold('report').reached();
    agent
      .get(IAgentLoopService)
      .submit({ role: 'user', content: [{ type: 'text', text: 'unrelated next question' }] });
    if (wanted === 'interrupted')
      agent
        .get(IAgentLoopService)
        .cancel({ promptId: [...cron.getExecutionState().executions.values()][0]!.promptId }, undefined, {
          continue: true,
        });
    model.hold('report').release();
    await done.promise;
    await agent.get(IAgentLoopService).settled();
    const journal = agent.get(IWireService).readRestoreChains().journal;
    const cut = journal.findIndex((record) => record.type === CronExecutionFinished.type);
    expect(cut).toBeGreaterThan(0);
    const restored = createTestAgent({ persistence: new InMemoryWireRecordPersistence(journal.slice(0, cut)) });
    try {
      restored.kimiConfig = { ...restored.kimiConfig, cron: { manualTick: true, noJitter: true } };
      const recovered = restored.get(IAgentCronService);
      await restored.restorePersisted();
      expect({
        live: [...cron.getExecutionState().executions.values()][0]?.state,
        restored: [...recovered.getExecutionState().executions.values()][0]?.state,
      }).toEqual({ live: wanted, restored: wanted });
    } finally {
      await restored.dispose();
    }
  },
);

test('keeps ownership when a later notification queues before the cron model request', async ({ agent, model, clockFile }) => {
  model.script(call('CronCreate', { cron: '* * * * *', prompt: 'produce original report', recurring: false }),
    say('scheduled'), say('report done'), held('other', say('other done')));
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'schedule' }] });
  await agent.untilTurnEnd();
  const loop = agent.get(IAgentLoopService);
  const cron = agent.get(IAgentCronService);
  const done = deferred();
  agent.dispatcher.onDidDispatch(CronExecutionFinished, () => done.resolve());
  const subscription = agent.get(IEventBus).subscribe(CoreLoopEvent, ({ event }) => {
    if (event.type === 'turn.started' && event.message?.attributes?.origin?.kind === 'cron_job') {
      loop.notify({ role: 'user', content: [{ type: 'text', text: 'next unrelated notification' }] });
    }
  });
  try {
    writeFileSync(clockFile, '1800000060000');
    await cron.tick();
    await model.hold('other').reached();
    expect(model.requests()[2]?.texts('user').at(-1)).toContain('produce original report');
    expect(model.requests()[3]?.texts('user').at(-1)).toBe('next unrelated notification');
    model.hold('other').release();
    await done.promise;
    expect([...cron.getExecutionState().executions.values()][0]?.state).toBe('finished');
  } finally {
    subscription.dispose();
  }
});

test('keeps a prompt-only cron turn uncertain when the next notification consumes its history', async ({ agent, model, clockFile }) => {
  model.script(call('CronCreate', { cron: '* * * * *', prompt: 'queued cron report', recurring: false }),
    say('scheduled'), held('intervening', say('user answer')), held('other owner', say('notification answer')));
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'schedule' }] });
  await agent.untilTurnEnd();
  const cron = agent.get(IAgentCronService);
  const loop = agent.get(IAgentLoopService);
  const done = deferred();
  agent.dispatcher.onDidDispatch(CronExecutionFinished, () => done.resolve());
  agent.dispatcher.onDidCommit(CronExecutionHandingOff, () => {
    loop.submit({ role: 'user', content: [{ type: 'text', text: 'ordinary user opening' }] });
  });
  let promptOnlyTurn: number | undefined;
  const subscription = agent.get(IEventBus).subscribe(CoreLoopEvent, ({ event }) => {
    if (event.type === 'prompt.notified' && event.message.attributes?.origin?.kind === 'cron_job') {
      loop.notify({ role: 'user', content: [{ type: 'text', text: 'other notification' }] });
    }
    if (event.type === 'turn.started' && event.promptOnly && event.message?.attributes?.origin?.kind === 'cron_job') {
      promptOnlyTurn = event.turnId;
    }
  });
  try {
    writeFileSync(clockFile, '1800000060000');
    await cron.tick();
    await model.hold('intervening').reached();
    model.hold('intervening').release();
    await model.hold('other owner').reached();
    model.hold('other owner').release();
    await done.promise;
    await loop.settled();
    expect(promptOnlyTurn).toBeDefined();
    expect(model.requests()[3]?.texts('user').slice(-2)).toEqual([expect.stringContaining('queued cron report'), 'other notification']);
    const [execution] = [...cron.getExecutionState().executions.values()];
    expect(execution).toMatchObject({ state: 'needs_review', turnIds: [String(promptOnlyTurn)] });
    const journal = agent.get(IWireService).readRestoreChains().journal;
    const cut = journal.findIndex((record) => record.type === CronExecutionFinished.type);
    expect(cut).toBeGreaterThan(0);
    const restored = createTestAgent({ persistence: new InMemoryWireRecordPersistence(journal.slice(0, cut)) });
    try {
      restored.kimiConfig = { ...restored.kimiConfig, cron: { manualTick: true } };
      const restoredCron = restored.get(IAgentCronService);
      await restored.restorePersisted();
      expect(restoredCron.getExecutionState().executions.get(execution!.executionId)?.state).toBe('needs_review');
    } finally {
      await restored.dispose();
    }
  } finally {
    subscription.dispose();
  }
});

function heldProcessRunner(exit: { promise: Promise<number> }) {
  const runner = createCommandRunner('done');
  const spawn = runner.spawn.bind(runner);
  runner.spawn = async (...args) => {
    const process = await spawn(...args);
    if (!args[1]?.some((arg) => arg.includes('hold-cron-job'))) return process;
    let exitCode: number | null = null;
    return { ...process, get exitCode() { return exitCode; }, wait: async () => {
      exitCode = await exit.promise;
      return exitCode;
    } };
  };
  return runner;
}

test.for([false, true])('recovers a completed synchronous swarm and accepts later manual and scheduled runs (prior misclassification=%s)', async (misclassified, { model }) => {
  const home = await createTestHome('cron-swarm-recovery');
  const clock = join(home.workspace, 'clock');
  writeFileSync(clock, '1800000000000');
  const cronConfig = { clock: 'file:' + clock, manualTick: true, noJitter: true };
  const agent: TestAgentContext = createTestAgent({ model }, swarmServices(async ({ callerAgentId, tasks }) => {
    const members = new SwarmMemberTasks(agent.dispatcher, callerAgentId, tasks);
    return tasks.map((task, index) => {
      const agentId = `member-${index + 1}`;
      members.started(task, { agentId, profileName: task.profileName, completion: Promise.resolve({ result: 'Reviewed.' }) });
      const result = { task, agentId, status: 'completed' as const, result: 'Reviewed.' };
      members.settled(result);
      return result;
    });
  }));
  try {
    agent.configure({});
    agent.kimiConfig = { ...agent.kimiConfig, cron: cronConfig };
    await agent.restorePersisted();
    await agent.rpc.setPermission({ mode: 'yolo' });
    agent.get(IAgentSwarmService).enter('manual');
    model.script(call('AgentSwarm', {
      description: 'Review files', prompt_template: 'Review {{item}}', items: ['src/a.ts', 'src/b.ts'], subagent_type: 'explore',
    }, { id: 'review-files' }), say('All members completed.'));
    const cron = agent.get(IAgentCronService);
    const task = cron.addTask({ cron: '* * * * *', prompt: 'Review the project files.', recurring: true });
    const run = await cron.requestRun(task.id, { idempotencyKey: 'swarm' });
    await vi.waitFor(() => expect(cron.getExecutionState().executions.get(run.executionId)?.state).toBe('finished'));
    const journal = agent.get(IWireService).readRestoreChains().journal;
    const cut = journal.findIndex((entry) => entry.type === CronExecutionFinished.type && entry['executionId'] === run.executionId);
    expect(cut).toBeGreaterThan(0);
    const persisted = journal.slice(0, cut);
    expect(persisted).toContainEqual(expect.objectContaining({ type: 'turn.ended', reason: 'completed' }));
    expect(persisted.filter((entry) => entry.type === 'task.started').map((entry) => entry['info'])).toEqual([
      expect.objectContaining({ taskId: 'member-1', detached: false, parentToolCallId: 'review-files' }),
      expect.objectContaining({ taskId: 'member-2', detached: false, parentToolCallId: 'review-files' }),
    ]);
    expect(persisted.filter((entry) => entry.type === 'task.terminated').map((entry) => entry['info'])).toEqual([
      expect.objectContaining({ taskId: 'member-1', status: 'completed', detached: false }),
      expect.objectContaining({ taskId: 'member-2', status: 'completed', detached: false }),
    ]);
    const inherited = misclassified ? [
      { kind: 'background' as const, taskId: 'member-1' }, { kind: 'background' as const, taskId: 'member-2' },
    ] : [];
    if (misclassified) persisted.push({
      type: CronExecutionObserved.type, agentId: 'main', executionId: run.executionId,
      state: 'waiting_result', resultRefs: inherited,
    });
    const restored = createTestAgent({ model, persistence: new InMemoryWireRecordPersistence(persisted) });
    try {
      restored.kimiConfig = { ...restored.kimiConfig, cron: cronConfig };
      await restored.restorePersisted();
      const recovered = restored.get(IAgentCronService);
      expect(recovered.getExecutionState().executions.get(run.executionId)).toMatchObject({
        state: 'finished', resultRefs: [...cron.getExecutionState().executions.get(run.executionId)!.resultRefs, ...inherited],
      });
      model.script(say('Manual review completed.'), say('Scheduled review completed.'));
      const manual = await recovered.requestRun(task.id, { idempotencyKey: 'next-manual' });
      await vi.waitFor(() => expect(recovered.getExecutionState().executions.get(manual.executionId)?.state).toBe('finished'));
      writeFileSync(clock, '1800000060000');
      await recovered.tick();
      await vi.waitFor(() => expect([...recovered.getExecutionState().executions.values()]).toMatchObject([
        { executionId: run.executionId, state: 'finished' },
        { executionId: manual.executionId, state: 'finished' },
        { trigger: 'scheduled', state: 'finished' },
      ]));
    } finally {
      await restored.dispose();
    }
  } finally {
    await agent.dispose();
    await home.remove();
  }
});

test.for(['notify', 'suppress'] as const)('tracks the result notice of a detached process and leaves the idle session available (%s)', async (delivery, { model }) => {
  const exit = deferred<number>();
  const releaseNotice = deferred();
  const runner = heldProcessRunner(exit);
  const agent = createTestAgent({ model }, execEnvServices({ processRunner: runner }));
  try {
    agent.configure({});
    await agent.restorePersisted();
    await agent.rpc.setPermission({ mode: 'yolo' });
    const cron = agent.get(IAgentCronService);
    const first = cron.addTask({ cron: '0 0 * * *', prompt: 'Run a process.' });
    const second = cron.addTask({ cron: '0 0 * * *', prompt: 'Other work.' });
    model.script(call('Bash', { command: 'hold-cron-job', description: 'Wait', run_in_background: true }, { id: 'start-process' }), say('Started.'), say('Other done.'), ...(delivery === 'notify' ? [say('Process done.')] : []));
    const run = await cron.requestRun(first.id, { idempotencyKey: 'start' });
    const current = () => cron.getExecutionState().executions.get(run.executionId);
    await vi.waitFor(() => expect(current()?.state).toBe('waiting_result'));
    const other = await cron.requestRun(second.id, { idempotencyKey: 'second' });
    await vi.waitFor(() => expect(cron.getExecutionState().executions.get(other.executionId)?.state).toBe('finished'));
    expect(current()?.state).toBe('waiting_result');
    const taskId = current()?.resultRefs.find((ref) => ref.kind === 'background')?.taskId;
    if (!taskId) throw new Error('Missing process reference');
    if (delivery === 'suppress') agent.get(IAgentLoopService).suppressTaskNotifications([taskId]);
    const outputs = agent.get(IAgentTaskOutputService);
    const completion = outputs.createCompletion.bind(outputs);
    const makingNotice = deferred();
    vi.spyOn(outputs, 'createCompletion').mockImplementationOnce(async (...args) => {
      makingNotice.resolve();
      await releaseNotice.promise;
      return completion(...args);
    });
    const tasks = agent.get(IAgentTaskService);
    const get = tasks.getTask.bind(tasks);
    const terminalRead = deferred();
    vi.spyOn(tasks, 'getTask').mockImplementation((id) => {
      const task = get(id);
      if (task?.status === 'completed') terminalRead.resolve();
      return task;
    });
    exit.resolve(0);
    await makingNotice.promise;
    await terminalRead.promise;
    await cron.tick();
    expect(current()?.state).toBe('waiting_result');
    releaseNotice.resolve();
    await vi.waitFor(() => expect(current()?.state).toBe('finished'), { timeout: 4000 });
    expect(current()?.resultRefs.filter((ref) => ref.kind === 'session')).toHaveLength(delivery === 'notify' ? 2 : 1);
    expect(current()?.toolCallIds).toEqual(['start-process']);
    const journal = agent.get(IWireService).readRestoreChains().journal;
    const cut = journal.findIndex((entry) => entry.type === CronExecutionFinished.type && entry['executionId'] === run.executionId);
    expect(cut).toBeGreaterThan(0);
    const terminated = journal.findIndex((entry) => entry.type === 'task.terminated');
    expect(terminated).toBeGreaterThan(0);
    for (const [name, keys, expected] of [
      ['before delivery', [], 'waiting_result'],
      ['another status', [`${taskId}\0failed\0task:${taskId}:failed`], 'waiting_result'],
      ['explicit delivery', [`${taskId}\0completed\0task:${taskId}:completed`], 'finished'],
    ] as const) {
      const records = journal.slice(0, terminated + 1);
      if (keys.length) records.push({ type: 'task.waitDelivered', agentId: 'main', keys });
      const early = createTestAgent({ persistence: new InMemoryWireRecordPersistence(records) });
      try {
        await early.restorePersisted();
        expect(early.get(IAgentCronService).getExecutionState().executions.get(run.executionId)?.state, name).toBe(delivery === 'suppress' ? 'finished' : expected);
      } finally {
        await early.dispose();
      }
    }
    const restored = createTestAgent({ persistence: new InMemoryWireRecordPersistence(journal.slice(0, cut)) });
    try {
      await restored.restorePersisted();
      expect(restored.get(IAgentCronService).getExecutionState().executions.get(run.executionId)).toMatchObject({
        state: 'finished', resultRefs: current()?.resultRefs, turnIds: current()?.turnIds,
      });
    } finally {
      await restored.dispose();
    }
  } finally {
    releaseNotice.resolve();
    exit.resolve(0);
    await agent.dispose();
  }
});

test('records only current-session media from the scheduled tool output live and after replay', async ({ agent, model }) => {
  const store = agent.get(ISessionMediaStore);
  const published = await mcpResultToExecutableOutput({ isError: false, content: [{ type: 'image', mimeType: 'image/png', data: ONE_PIXEL_PNG_BASE64 }] }, 'mcp__example__image', { attachmentStore: store });
  if (!Array.isArray(published.output)) throw new Error('Expected MCP image output');
  const image = published.output.find((part) => part.type === 'image_url');
  if (!image) throw new Error('Expected MCP image reference');
  const other = createTestAgent();
  let foreign: string;
  try {
    const otherStore = other.get(ISessionMediaStore);
    foreign = await otherStore.put({ bytes: Buffer.from(ONE_PIXEL_PNG_BASE64, 'base64'), mimeType: 'image/png', filename: 'other.png' });
    expect(await otherStore.get(foreign)).toBeDefined();
    expect(await store.get(foreign)).toBeUndefined();
  } finally {
    await other.dispose();
  }
  const media = { ...published, output: [...published.output, { type: 'image_url' as const, imageUrl: { url: foreign } }, { type: 'image_url' as const, imageUrl: { url: 'https://example.test/image.png' } }] };
  const tool = shapeTool('MediaEvidence', { media });
  agent.get(IAgentToolRegistryService).register(tool);
  await agent.restorePersisted();
  await agent.rpc.setPermission({ mode: 'yolo' });
  const cron = agent.get(IAgentCronService);
  const task = cron.addTask({ cron: '0 0 * * *', prompt: 'Read media' });
  model.script(call(tool.name, { shape: 'media' }), say('Received.'));
  const run = await cron.requestRun(task.id, { idempotencyKey: 'media' });
  await vi.waitFor(() => expect(cron.getExecutionState().executions.get(run.executionId)?.state).toBe('finished'));
  expect(model.requests().at(-1)?.view.messages.some((message) => message.role === 'tool')).toBe(true);
  const files = [{ kind: 'file', artifactId: image.imageUrl.url.slice('kimi-file://'.length) }];
  const journal = agent.get(IWireService).readRestoreChains().journal;
  const records = journal.filter((entry) => entry.type !== 'cron.execution_finished' && entry.type !== 'cron.execution_observed');
  const live = cron.getExecutionState().executions.get(run.executionId)?.resultRefs.filter((ref) => ref.kind === 'file');
  expect(live).toEqual(files);
  for (const parent of ['recorded', 'unrelated']) {
    const replay = records.map((entry) => {
      const event = entry['event'];
      if (parent === 'unrelated' && entry.type === 'context.append_loop_event' && typeof event === 'object' && event !== null &&
        'type' in event && event.type === 'tool.result') return { ...entry, event: { ...event, parentUuid: 'unrelated' } };
      return entry;
    });
    const restored = createTestAgent({ persistence: new InMemoryWireRecordPersistence(replay) }, sessionService(ISessionMediaStore, store));
    try {
      await restored.restorePersisted();
      const refs = restored.get(IAgentCronService).getExecutionState().executions.get(run.executionId)?.resultRefs;
      expect(refs?.filter((ref) => ref.kind === 'file')).toEqual(parent === 'recorded' ? files : []);
    } finally {
      await restored.dispose();
    }
  }
});

test.for(['approved', 'rejected'] as const)('recovers the %s decision on the background notification turn', async (decision, { model }) => {
  const exit = deferred<number>();
  const agent = createTestAgent({ model }, execEnvServices({ processRunner: heldProcessRunner(exit) }));
  try {
    agent.configure({});
    await agent.restorePersisted();
    await agent.rpc.setPermission({ mode: 'yolo' });
    const cron = agent.get(IAgentCronService);
    const task = cron.addTask({ cron: '0 0 * * *', prompt: 'Create a report when the process completes.' });
    model.script(call('Bash', { command: 'hold-cron-job', description: 'Wait', run_in_background: true }), say('Started.'),
      call('Bash', { command: 'example-report', description: 'Generate the report' }, { id: 'report' }), say('Processed.'));
    const run = await cron.requestRun(task.id, { idempotencyKey: 'report' });
    const current = () => cron.getExecutionState().executions.get(run.executionId);
    await vi.waitFor(() => expect(current()?.state).toBe('waiting_result'));
    await agent.rpc.setPermission({ mode: 'manual' });
    exit.resolve(0);
    const approval = await agent.takeApprovalRequest();
    await vi.waitFor(() => expect(current()?.state).toBe('waiting_approval'));
    approval.respond({ decision, selectedLabel: decision });
    const expected = decision === 'approved' ? { state: 'finished' } : { state: 'failed', failureKind: 'permission' };
    await vi.waitFor(() => expect(current()).toMatchObject(expected));
    const journal = agent.get(IWireService).readRestoreChains().journal;
    const waiting = journal.findLastIndex((entry) => entry.type === 'cron.execution_observed' && entry['state'] === 'waiting_approval');
    expect(waiting).toBeGreaterThan(0);
    expect(current()?.turnIds).toHaveLength(2);
    const records = journal.filter((entry, index) => index <= waiting || !entry.type.startsWith('cron.execution_'));
    for (const marker of ['current', 'legacy', 'wrong-call', 'wrong-turn']) {
      const replay = records.map((entry) => {
        if (entry.type !== 'cron.execution_observed' || entry['state'] !== 'waiting_approval') return entry;
        if (marker === 'legacy') {
          const { turnIds: _turnIds, ...legacy } = entry;
          return legacy;
        }
        if (marker === 'wrong-call') return { ...entry, toolCallIds: ['unknown-call'] };
        if (marker === 'wrong-turn') return { ...entry, turnIds: [current()?.turnIds[0]] };
        return entry;
      });
      const restored = createTestAgent({ persistence: new InMemoryWireRecordPersistence(replay) });
      try {
        await restored.restorePersisted();
        expect(restored.get(IAgentCronService).getExecutionState().executions.get(run.executionId), marker).toMatchObject(
          marker === 'current' || marker === 'legacy' ? expected : { state: 'needs_review' },
        );
      } finally {
        await restored.dispose();
      }
    }
  } finally {
    exit.resolve(0);
    await agent.dispose();
  }
});

test.for(['answered', 'rejected'])('isolates a damaged attachment from verified evidence and other executions during replay (%s)', async (decision, { agent, model }) => {
  const store = agent.get(ISessionMediaStore);
  const published = await mcpResultToExecutableOutput({ isError: false, content: [
    { type: 'image', mimeType: 'image/png', data: solidPng(2, 1).toString('base64') },
    { type: 'image', mimeType: 'image/png', data: ONE_PIXEL_PNG_BASE64 },
  ] }, 'mcp__example__images', { attachmentStore: store });
  if (!Array.isArray(published.output)) throw new Error('Missing MCP output');
  const [damaged, image] = published.output.filter((part) => part.type === 'image_url');
  if (!damaged || !image) throw new Error('Missing image references');
  const tool = shapeTool('MediaEvidence', { result: published });
  const open = store.open.bind(store);
  const resolver = vi.spyOn(agent.get(IAgentMediaResolverService), 'resolve').mockImplementation(async (messages) => messages);
  const metadata = vi.spyOn(store, 'open').mockImplementation((id) => {
    if (damaged.imageUrl.url === `kimi-file://${id}`) throw new StorageError(StorageErrors.codes.STORAGE_DECODE_FAILED, 'private-metadata-path');
    return open(id);
  });
  agent.get(IAgentToolRegistryService).register(tool);
  await agent.restorePersisted();
  await agent.rpc.setPermission({ mode: 'yolo' });
  const cron = agent.get(IAgentCronService);
  const first = cron.addTask({ cron: '0 0 * * *', prompt: 'Read attachments' });
  const second = cron.addTask({ cron: '0 0 * * *', prompt: 'Answer separately' });
  model.script(call(tool.name, { shape: 'result' }),
    ...(decision === 'rejected' ? [held('report', call('Bash', { command: 'example-report', description: 'Generate a report' }, { id: 'report' }))] : []),
    say('Read.'), say('Other answer.'));
  const media = await cron.requestRun(first.id, { idempotencyKey: 'media' });
  if (decision === 'rejected') {
    await model.hold('report').reached();
    await agent.rpc.setPermission({ mode: 'manual' });
    model.hold('report').release();
    await agent.untilApproval(false);
  }
  const other = await cron.requestRun(second.id, { idempotencyKey: 'other' });
  await vi.waitFor(() => expect(cron.getExecutionState().executions.get(other.executionId)?.state).toBe('finished'));
  const check = (service: IAgentCronService) => {
    const run = service.getExecutionState().executions.get(media.executionId);
    return { state: run?.state, failureKind: run?.failureKind, files: run?.resultRefs.filter((ref) => ref.kind === 'file'),
      privateDetails: JSON.stringify(run).includes('private-metadata-path'), other: service.getExecutionState().executions.get(other.executionId)?.state };
  };
  const expected = {
    state: decision === 'rejected' ? 'failed' : 'needs_review',
    failureKind: decision === 'rejected' ? 'permission' : undefined,
    files: [{ kind: 'file', artifactId: image.imageUrl.url.slice('kimi-file://'.length) }],
    privateDetails: false, other: 'finished',
  };
  const journal = agent.get(IWireService).readRestoreChains().journal;
  const turns = cron.getExecutionState().executions.get(media.executionId)?.turnIds;
  expect(turns).toHaveLength(1);
  const rejection = expect.objectContaining({ turnId: Number(turns?.[0]), result: expect.objectContaining({ decision: 'rejected' }) });
  const decisions = journal.filter((entry) => entry.type === 'permission.record_approval_result' && entry['toolCallId'] === 'report');
  expect(decisions).toEqual(decision === 'rejected' ? [rejection] : []);
  const records = journal.filter((entry) => entry.type !== 'cron.execution_finished' &&
    (entry.type !== 'cron.execution_observed' || entry['state'] === 'waiting_approval'));
  const restored = createTestAgent({ persistence: new InMemoryWireRecordPersistence(records) }, sessionService(ISessionMediaStore, store));
  try {
    expect.soft(check(cron)).toEqual(expected);
    await restored.restorePersisted();
    expect(check(restored.get(IAgentCronService))).toEqual(expected);
  } finally {
    metadata.mockRestore();
    resolver.mockRestore();
    await restored.dispose();
  }
});

test('only the final scheduled handoff asks to renew a monthly task', async ({ agent, model, clockFile }) => {
  const telemetry = vi.spyOn(agent.get(ITelemetryService), 'track2');
  model.script(call('CronCreate', { cron: '0 9 1 * *', prompt: 'monthly report', recurring: true }),
    say('scheduled'), say('extra report'), say('final report'));
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'schedule a monthly report' }] });
  await agent.untilTurnEnd();
  const cron = agent.get(IAgentCronService);
  const [task] = cron.list();
  writeFileSync(clockFile, String(task!.createdAt + 8 * 86400000));
  const extra = deferred();
  agent.dispatcher.onDidDispatch(CronExecutionFinished, () => extra.resolve());
  await cron.requestRun(task!.id, { idempotencyKey: 'extra' });
  await extra.promise;
  expect(cron.getTask(task!.id)).toEqual(task);
  const final = deferred();
  agent.dispatcher.onDidDispatch(CronExecutionFinished, () => final.resolve());
  writeFileSync(clockFile, String(new Date(2027, 1, 1, 9).getTime()));
  await cron.tick();
  await final.promise;
  expect(cron.getTask(task!.id)).toBeUndefined();
  expect(model.requests()[3]?.texts('user').at(-1)).toContain('stale="true"');
  expect(model.requests()[2]?.texts('user').at(-1)).not.toContain('stale="true"');
  expect(telemetry.mock.calls.filter(([event]) => event === 'cron_deleted')).toEqual([
    ['cron_deleted', { task_id: task!.id, agent_id: undefined }],
  ]);
});

test.for(['manual', 'scheduled'] as const)('restores the renewal signal only for a final scheduled queued handoff (%s)', async (trigger, { agent, model, clockFile }) => {
  const createdAt = 1_800_000_000_000;
  const now = createdAt + 8 * 86400000;
  const ctx = createTestAgent({ model, persistence: new InMemoryWireRecordPersistence([
    ...agent.get(IWireService).readRestoreChains().journal,
    { type: 'cron.add', task: { id: 'monthly', cron: '0 9 1 * *', prompt: 'retained report', createdAt } },
    { type: 'cron.execution_queued', taskId: 'monthly', executionId: 'run', trigger, requestedAt: now, idempotencyKey: 'key', promptId: 'p',
      ...(trigger === 'scheduled' ? { scheduledAt: now, occurrenceEnd: now, coalescedCount: 1 } : {}) },
  ]) });
  try {
    writeFileSync(clockFile, String(now));
    ctx.kimiConfig = { ...ctx.kimiConfig, cron: { clock: 'file:' + clockFile, manualTick: true, noJitter: true } };
    const done = deferred();
    ctx.dispatcher.onDidDispatch(CronExecutionFinished, () => done.resolve());
    model.script(say('report ready'));
    await ctx.restorePersisted();
    await done.promise;
    expect(ctx.get(IAgentCronService).list()).toHaveLength(trigger === 'manual' ? 1 : 0);
    expect(model.requests()[0]?.texts('user').at(-1)?.includes('stale="true"')).toBe(trigger === 'scheduled');
  } finally { await ctx.dispose(); }
});

test('delivers one due occurrence when manual compaction releases the original session', async ({ agent, model, clockFile }) => {
  model.script(call('CronCreate', { cron: '* * * * *', prompt: 'Report after compaction.', recurring: false }), say('Reminder saved.'), say('Report complete.'));
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'Save this reminder.' }] });
  await agent.untilTurnEnd();
  const cron = agent.get(IAgentCronService);
  const [task] = cron.list();
  model.lane('compaction').script(held('summary', say('Saved reminder context.')));
  const compacted = agent.once('compaction.completed');
  await agent.rpc.beginCompaction({});
  const gate = model.hold('summary');
  await gate.reached();
  const finished = deferred();
  const listener = agent.dispatcher.onDidDispatch(CronExecutionFinished, () => finished.resolve());
  try {
    writeFileSync(clockFile, String(cron.getNextFireForTask(task!.id)));
    await cron.tick();
    expect(model.requests('main')).toHaveLength(2);
    gate.release();
    await compacted;
    await finished.promise;
    const runs = [...cron.getExecutionState().executions.values()];
    expect(runs).toHaveLength(1);
    const run = runs[0]!;
    expect(run).toMatchObject({ taskId: task!.id, trigger: 'scheduled', state: 'finished' });
    const history = agent.get(IWireService).readRestoreChains().journal;
    const prompts = history.filter(record => record.type === 'turn.prompt' && record['promptId'] === run.promptId);
    expect(prompts).toHaveLength(1);
    expect(run.turnIds).toEqual([String(prompts[0]!['turnId'])]);
    expect(model.requests('main')).toHaveLength(3);
    expect(model.requests('main').at(-1)?.texts('user').at(-1)).toContain('Report after compaction.');
  } finally {
    gate.release();
    listener.dispose();
  }
});
