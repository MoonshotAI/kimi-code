import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ulid } from 'ulid';
import { describe, expect, it, vi } from 'vitest';

import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { IAgentCronService } from '#/features/cron/cronService';
import { CronCursor } from '#/features/cron/cronOps';
import type { WireRecord } from '#/wire/record';

import {
  InMemoryWireRecordPersistence,
  openTestAgent,
  type TestAgentContext,
  type TestAgentOptions,
} from '../../harness';

vi.mock('ulid', async (importOriginal) => {
  const actual = await importOriginal<typeof import('ulid')>();
  return { ...actual, ulid: vi.fn(actual.ulid) };
});

async function bootCronContext(options: TestAgentOptions = {}): Promise<TestAgentContext> {
  const ctx = await openTestAgent(options);
  ctx.kimiConfig = {
    ...ctx.kimiConfig,
    cron: { debug: false, noJitter: true, noStale: false, disabled: false, manualTick: true },
  };
  return ctx;
}

async function restoreCronRecords(records: readonly WireRecord[]): Promise<TestAgentContext> {
  const ctx = await bootCronContext();
  ctx.get(IAgentCronService).list();
  await ctx.restore(records);
  return ctx;
}

describe('session cron wire persistence', () => {
  it('preserves ended task history when a generated ID collides', async () => {
    const ctx = await restoreCronRecords([]);
    try {
      const cron = ctx.get(IAgentCronService);
      const previous = cron.addTask({ cron: '* * * * *', prompt: 'previous' });
      cron.removeTasks([previous.id]);
      await ctx.dispatcher.flush();
      vi.mocked(ulid).mockReturnValueOnce(previous.id);
      const next = cron.addTask({ cron: '* * * * *', prompt: 'next' });
      expect(next.id).not.toBe(previous.id);
      expect(cron.getExecutionState().tasks.get(previous.id)?.task.prompt).toBe('previous');
    } finally {
      await ctx.dispose();
    }
  });

  it('writes cron ops as durable wire records and rebuilds the task table on replay', async () => {
    const persistence = new InMemoryWireRecordPersistence();
    const first = await bootCronContext({ persistence });
    try {
      await first.restorePersisted();

      const cron = first.get(IAgentCronService);
      const kept = cron.addTask({ cron: '0 9 * * *', prompt: 'keep', recurring: true });
      const dropped = cron.addTask({ cron: '0 10 * * *', prompt: 'drop', recurring: true });
      cron.removeTasks([dropped.id]);
      await first.dispatcher.dispatch(new CronCursor({ id: kept.id, lastFiredAt: 1234 }));
      await first.dispatcher.flush();

      const types = persistence.records.map((record) => record.type);
      expect(types).toContain('cron.add');
      expect(types).toContain('cron.delete');
      expect(types).toContain('cron.cursor');
    } finally {
      await first.dispose();
    }

    const second = await bootCronContext({
      persistence: new InMemoryWireRecordPersistence(persistence.records),
    });
    try {
      await second.restorePersisted();

      const resumed = second.get(IAgentCronService);
      const rebuilt = resumed.list();
      expect(rebuilt).toHaveLength(1);
      expect(rebuilt[0]).toMatchObject({
        cron: '0 9 * * *',
        prompt: 'keep',
        recurring: true,
        lastFiredAt: 1234,
      });
    } finally {
      await second.dispose();
    }
  });

  it('clears inherited tasks at the fork record and delivers the fork-cleared reminder exactly once', async () => {
    const addRecord = (id: string, prompt: string): WireRecord => ({
      type: 'cron.add',
      task: { id, cron: '0 9 * * *', prompt, createdAt: 1000, recurring: true },
    });

    const withInherited = await restoreCronRecords([
      addRecord('seed-inherited', 'inherited'),
      { type: 'forked' },
    ]);
    try {
      expect(withInherited.get(IAgentCronService).list()).toEqual([]);
      const reminder = withInherited.get(IAgentLoopService).history().at(-1);
      expect(reminder?.origin).toEqual({ kind: 'injection', variant: 'cron_fork_cleared' });
      const text = JSON.stringify(reminder?.content);
      expect(text).toContain('This fork does not have any scheduled cron tasks.');
      expect(text).toContain('Tasks from the source session continue to run in the source session.');
    } finally {
      await withInherited.dispose();
    }

    const noTasks = await restoreCronRecords([{ type: 'forked' }]);
    try {
      expect(noTasks.get(IAgentCronService).list()).toEqual([]);
      expect(noTasks.get(IAgentLoopService).history()).toEqual([]);
    } finally {
      await noTasks.dispose();
    }

    const recreated = await restoreCronRecords([
      addRecord('seed-inherited', 'inherited'),
      { type: 'forked' },
      addRecord('seed-recreated', 'recreated'),
    ]);
    try {
      expect(recreated.get(IAgentCronService).list().map((task) => task.prompt)).toEqual([
        'recreated',
      ]);
    } finally {
      await recreated.dispose();
    }

    const delivered = await restoreCronRecords([
      addRecord('seed-inherited', 'inherited'),
      { type: 'forked' },
      {
        type: 'context.append_message',
        message: {
          role: 'user',
          content: [{ type: 'text', text: '<system-reminder>\nfork cleared\n</system-reminder>' }],
          toolCalls: [],
          origin: { kind: 'injection', variant: 'cron_fork_cleared' },
        },
      },
    ]);
    try {
      expect(delivered.get(IAgentLoopService).history()).toHaveLength(1);
    } finally {
      await delivered.dispose();
    }
  });

  it('activates effects once after restore and cleans them up on close', async () => {
    const ctx = await bootCronContext();
    const registry = ctx.get(IAgentToolRegistryService);
    let disposed = false;
    try {
      expect(registry.listReferences().filter((tool) => tool.name.startsWith('Cron'))).toEqual([
        { name: 'CronCreate', source: 'builtin' },
        { name: 'CronDelete', source: 'builtin' },
        { name: 'CronList', source: 'builtin' },
      ]);
      await expect(ctx.get(IAgentCronService).tick()).rejects.toThrow('not restored');

      await ctx.restorePersisted();

      await expect(ctx.get(IAgentCronService).tick()).resolves.toBeUndefined();

      await ctx.dispose();
      disposed = true;

      expect(() => ctx.get(IAgentCronService)).toThrow();
    } finally {
      if (!disposed) await ctx.dispose();
    }
  });

  it('stops the poll timer on dispose without unhandled rejections', async () => {
    const clockDir = mkdtempSync(join(tmpdir(), 'kimi-cron-dispose-'));
    const frozenClockFile = join(clockDir, 'clock.txt');
    writeFileSync(frozenClockFile, String(Date.UTC(2026, 0, 1, 0, 0, 30)));
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    const ctx = await openTestAgent();
    ctx.kimiConfig = {
      ...ctx.kimiConfig,
      cron: {
        debug: false,
        noJitter: true,
        noStale: false,
        disabled: false,
        manualTick: false,
        pollIntervalMs: 10,
        clock: `file:${frozenClockFile}`,
      },
    };
    let disposed = false;
    try {
      await ctx.restorePersisted();
      const cron = ctx.get(IAgentCronService);
      cron.addTask({ cron: '* * * * *', prompt: 'poll me', recurring: true });
      await new Promise((resolve) => setTimeout(resolve, 50));
      await ctx.dispose();
      disposed = true;
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
      if (!disposed) await ctx.dispose();
      rmSync(clockDir, { recursive: true, force: true });
    }
  });
});

it('reads executions while the flag is off', async () => {
  const restored = await restoreCronRecords([
    { type: 'cron.add', task: { id: 'task', cron: '* * * * *', prompt: 'hello', createdAt: 1 } },
    { type: 'cron.execution_queued', executionId: 'execution', taskId: 'task', trigger: 'scheduled',
      requestedAt: 2, scheduledAt: 2, occurrenceEnd: 2, coalescedCount: 1, promptId: 'prompt', idempotencyKey: 'occurrence' },
    { type: 'cron.execution_handing_off', executionId: 'execution', handedOffAt: 3 },
  ]);
  try {
    expect(restored.get(IAgentCronService).getExecutionState().executions.get('execution')?.state).toBe('needs_review');
  } finally {
    await restored.dispose();
  }
});

it('reconciles a consumed one-shot before starting the timer after restart', async () => {
  const persistence = new InMemoryWireRecordPersistence([
    { type: 'cron.add', task: { id: 'task', cron: '* * * * *', prompt: 'hello', createdAt: 1, recurring: false } },
    { type: 'cron.execution_queued', executionId: 'execution', taskId: 'task', trigger: 'scheduled',
      requestedAt: 2, scheduledAt: 2, occurrenceEnd: 2, coalescedCount: 1, promptId: 'prompt', idempotencyKey: 'occurrence' },
    { type: 'cron.execution_handing_off', executionId: 'execution', handedOffAt: 3 },
    { type: 'turn.prompt', agentId: 'main', turnId: 1, promptId: 'prompt', trigger: 'notify', input: [],
      origin: { kind: 'cron_job', jobId: 'task', executionId: 'execution', trigger: 'scheduled' } },
    { type: 'turn.ended', agentId: 'main', turnId: 1, reason: 'completed',
      modelSteps: [{ step: 1, role: 'step', model: 'example', provider: 'example', isKfc: false }] },
  ]);
  const ctx = await bootCronContext({ persistence });
  try {
    const cron = ctx.get(IAgentCronService);
    await ctx.restorePersisted();
    expect(cron.getExecutionState().executions.get('execution')).toMatchObject({ state: 'finished', turnIds: ['1'] });
    expect(cron.getExecutionState().tasks.get('task')?.planState).toBe('one_shot_fired');
    expect(cron.list()).toEqual([]);
    await cron.tick();
    expect(cron.getExecutionState().executions.size).toBe(1);
  } finally {
    await ctx.dispose();
  }
});

it('does not repeat an already recorded occurrence after disabling the flag', async () => {
  const initial = 1_800_000_000_000;
  const due = initial + 60_000;
  const records: WireRecord[] = [
    { type: 'cron.add', task: { id: 'task', cron: '* * * * *', prompt: 'already handed off', createdAt: initial } },
    { type: 'cron.execution_queued', executionId: 'execution', taskId: 'task', trigger: 'scheduled',
      requestedAt: due, scheduledAt: due, occurrenceEnd: due, coalescedCount: 1, promptId: 'prompt', idempotencyKey: String(due) },
    { type: 'cron.execution_handing_off', executionId: 'execution', handedOffAt: due },
  ];
  const ctx = await bootCronContext({ persistence: new InMemoryWireRecordPersistence(records) });
  const dir = mkdtempSync(join(tmpdir(), 'cron-rollback-'));
  try {
    const clock = join(dir, 'clock');
    writeFileSync(clock, String(due + 60_000));
    ctx.kimiConfig = { ...ctx.kimiConfig, cron: { manualTick: true, noJitter: true, clock: `file:${clock}` } };
    const cron = ctx.get(IAgentCronService);
    await ctx.restorePersisted();
    expect(cron.getNextFireForTask('task')).toBe(due);
    expect(cron.now()).toBeGreaterThan(due);
    await cron.tick();
    expect(cron.getTask('task')?.lastFiredAt).toBeUndefined();
    expect(cron.getExecutionState().executions.get('execution')?.state).toBe('needs_review');
    expect(ctx.get(IAgentLoopService).history().filter((message) => message.origin?.kind === 'cron_job')).toEqual([]);
  } finally {
    await ctx.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('continues a recorded queued occurrence after disabling the flag', async () => {
  const t = 1800000000000;
  const p = new InMemoryWireRecordPersistence([
    { type: 'cron.add', task: { id: 'task', cron: '* * * * *', prompt: 'report', createdAt: t } },
    {
      type: 'cron.execution_queued',
      executionId: 'execution',
      taskId: 'task',
      trigger: 'scheduled',
      requestedAt: t + 60000,
      scheduledAt: t + 60000,
      occurrenceEnd: t + 60000,
      coalescedCount: 1,
      promptId: 'prompt',
      idempotencyKey: String(t + 60000),
    },
  ]);
  const ctx = await bootCronContext({ persistence: p });
  const root = mkdtempSync(join(tmpdir(), 'review-known-'));
  const file = join(root, 'clock');
  writeFileSync(file, String(t + 120000));
  ctx.kimiConfig = { ...ctx.kimiConfig, cron: { manualTick: true, noJitter: true, clock: 'file:' + file } };
  const cron = ctx.get(IAgentCronService);
  try {
    await ctx.restorePersisted();
    await cron.tick();
    expect(cron.getExecutionState().executions.get('execution')?.state).not.toBe('queued');
  } finally {
    await ctx.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});

it.each(['failed', 'cancelled'])('keeps a competing %s turn uncertain after restore', async (reason) => {
  const persistence = new InMemoryWireRecordPersistence([
    { type: 'cron.add', task: { id: 'task', cron: '* * * * *', prompt: 'hello', createdAt: 1 } },
    { type: 'cron.execution_queued', executionId: 'execution', taskId: 'task', trigger: 'manual',
      requestedAt: 2, promptId: 'prompt', idempotencyKey: 'request' },
    { type: 'cron.execution_handing_off', executionId: 'execution', handedOffAt: 3 },
    { type: 'turn.prompt', agentId: 'main', turnId: 1, promptId: 'prompt', input: [],
      origin: { kind: 'cron_job', executionId: 'execution', jobId: 'task' } },
    { type: 'turn.steer', agentId: 'main', turnId: 1, input: [{ type: 'text', text: 'other' }], origin: { kind: 'user' } },
    { type: 'turn.ended', agentId: 'main', turnId: 1, reason },
  ]);
  const ctx = await bootCronContext({ persistence });
  try {
    const cron = ctx.get(IAgentCronService);
    await ctx.restorePersisted();
    expect(cron.getExecutionState().executions.get('execution')?.state).toBe('needs_review');
  } finally {
    await ctx.dispose();
  }
});

it.each([
  ['tool_calls', 'needs_review'],
  ['prompt_only', 'needs_review'],
])('recovers a continuing turn with stop reason %s as %s', async (stopReason, state) => {
  const ctx = await bootCronContext({ persistence: new InMemoryWireRecordPersistence([
    { type: 'cron.add', task: { id: 'task', cron: '* * * * *', prompt: 'hello', createdAt: 1 } },
    { type: 'cron.execution_queued', executionId: 'execution', taskId: 'task', trigger: 'manual',
      requestedAt: 2, promptId: 'prompt', idempotencyKey: 'request' },
    { type: 'cron.execution_handing_off', executionId: 'execution', handedOffAt: 3 },
    { type: 'turn.prompt', agentId: 'main', turnId: 1, promptId: 'prompt', input: [],
      origin: { kind: 'cron_job', executionId: 'execution', jobId: 'task' } },
    { type: 'turn.ended', agentId: 'main', turnId: 1, reason: 'completed', stopReason, continuation: 'turn',
      modelSteps: [{ step: 1, role: 'step', model: 'example', provider: 'example', isKfc: false }] },
  ]) });
  try {
    const cron = ctx.get(IAgentCronService);
    await ctx.restorePersisted();
    expect(cron.getExecutionState().executions.get('execution')?.state).toBe(state);
  } finally {
    await ctx.dispose();
  }
});
