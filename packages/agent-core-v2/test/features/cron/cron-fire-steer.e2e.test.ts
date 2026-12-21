import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { call, say } from '@moonshot-ai/testkit/model';
import { describe, expect, it as base, vi } from 'vitest';

import type { ContextMessage } from '#/agent/contextMemory/types';
import { IAgentLoopService } from '#/agent/loop/loop';
import type { CronConfig } from '#/features/cron/configSection';
import { IAgentCronService } from '#/features/cron/cronService';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { IWireService } from '#/wire/wire';

import {
  InMemoryWireRecordPersistence,
  openTestAgent,
  testkitAgentFixtures,
  type TestAgentContext,
  type TestkitAgentFixtures,
} from '../../harness';

const it = base.extend<TestkitAgentFixtures>(testkitAgentFixtures());

function textOf(message: ContextMessage): string {
  return message.content.map((part) => (part.type === 'text' ? part.text : '')).join('');
}

describe('cron-fired steer turn context', () => {
  async function withManualCronClock(ctx: TestAgentContext): Promise<string> {
    const dir = mkdtempSync(join(tmpdir(), 'cron-steer-'));
    const clockFile = join(dir, 'clock.txt');
    writeFileSync(clockFile, String(Date.now()));

    const cronConfig: CronConfig = {
      debug: false,
      noJitter: true,
      noStale: false,
      disabled: false,
      manualTick: true,
      clock: `file:${clockFile}`,
    };
    ctx.kimiConfig = { ...ctx.kimiConfig, cron: cronConfig };
    await ctx.restorePersisted();

    await ctx.rpc.setPermission({ mode: 'yolo' });
    return clockFile;
  }

  it('carries earlier tool results into the cron-fired steer turn request', async ({ agent: ctx, model }) => {
    const clockFile = await withManualCronClock(ctx);
    model.script(
      call('CronCreate', { cron: '* * * * *', prompt: 'fire me', recurring: true }, { id: 'call_cron_1' }),
      say('scheduled'),
    );

    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'remind me every minute' }] });
    await ctx.untilTurnEnd();

    const toolMessages = ctx.contextData().history.filter((m) => m.role === 'tool');
    expect(toolMessages).toHaveLength(1);
    const jobId = textOf(toolMessages[0]!).match(/^id: (\S+)$/m)?.[1];
    expect(jobId).toBeDefined();

    model.script(say('cron turn done'));
    writeFileSync(clockFile, String(Date.now() + 120_000));
    await ctx.get(IAgentCronService).tick();
    await ctx.get(IAgentLoopService).settled();

    expect(model.requests()).toHaveLength(3);
    const fireRequest = model.requests().at(-1)!;

    expect(fireRequest.texts('user').at(-1)).toContain('fire me');
    expect(fireRequest.texts('tool').some((text) => text.includes(`id: ${jobId!}`))).toBe(true);
  });

  it('opens a cold-resumed unopened agent to deliver a due cron fire without a user prompt', async ({ model }) => {
    const dir = mkdtempSync(join(tmpdir(), 'cron-cold-resume-'));
    const clockFile = join(dir, 'clock.txt');
    const baseMs = Date.now();
    writeFileSync(clockFile, String(baseMs));
    const seedCron: CronConfig = {
      debug: false,
      noJitter: true,
      noStale: false,
      disabled: false,
      manualTick: true,
      clock: `file:${clockFile}`,
    };
    const pollingCron: CronConfig = { ...seedCron, manualTick: false, pollIntervalMs: 20 };
    const persistence = new InMemoryWireRecordPersistence();

    const seed = await openTestAgent({ persistence, model, autoStart: false, initialConfig: { cron: seedCron } });
    try {
      await seed.restorePersisted();
      seed.get(IAgentCronService).addTask({
        cron: '* * * * *',
        prompt: 'fire after cold resume',
        recurring: true,
      });
      await seed.get(IEventDispatcher).flush();
      await seed.get(IWireService).flush();
    } finally {
      await seed.dispose();
    }

    const cold = await openTestAgent({
      persistence,
      model,
      autoStart: false,
      autoConfigure: false,
      initialConfig: { cron: pollingCron },
    });
    try {
      await cold.dispatcher.restore();
      const loop = cold.get(IAgentLoopService);
      expect(loop.opened).toBe(false);
      expect(cold.get(IAgentCronService).list()).toHaveLength(1);

      model.script(say('woke by cron'));
      writeFileSync(clockFile, String(baseMs + 120_000));

      await vi.waitFor(() => expect(loop.opened).toBe(true));
      await loop.settled();

      expect(model.requests('main')).toHaveLength(1);
      expect(model.requests('main')[0]!.texts('user').at(-1)).toContain('fire after cold resume');
      expect(cold.contextData().history.some((message) => message.origin?.kind === 'cron_job')).toBe(true);
    } finally {
      await cold.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
