import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { call, held, say } from '@moonshot-ai/testkit/model';
import { describe, expect, it as base } from 'vitest';

import type { ContextMessage } from '#/agent/contextMemory/types';
import { IAgentLoopService } from '#/agent/loop/loop';
import type { CronConfig } from '#/features/cron/configSection';
import { IAgentCronService } from '#/features/cron/cronService';

import { testkitAgentFixtures, type TestAgentContext, type TestkitAgentFixtures } from '../../harness';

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

    model.script(held('scheduled', say('cron turn done')));
    writeFileSync(clockFile, String(Date.now() + 120_000));
    await ctx.get(IAgentCronService).tick();
    await model.hold('scheduled').reached();
    model.hold('scheduled').release();
    await ctx.get(IAgentLoopService).settled();

    expect(model.requests()).toHaveLength(3);
    const fireRequest = model.requests().at(-1)!;

    expect(fireRequest.texts('user').at(-1)).toContain('fire me');
    expect(fireRequest.texts('tool').some((text) => text.includes(`id: ${jobId!}`))).toBe(true);
  });
});
