import { describe, expect, it, vi } from 'vitest';

import { say } from '@moonshot-ai/testkit/model';

import { useTestkitModel, openTestAgent } from '../../harness';
import { IAgentFullCompactionService } from '#/features/compaction/fullCompaction';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IWireService } from '#/wire/wire';
import { COMPACTION_SUMMARY_PREFIX } from '#/agent/contextMemory/compactionHandoff';

const CATALOGUED_PROVIDER = {
  type: 'kimi',
  apiKey: 'test-key',
  baseUrl: 'https://api.example/v1',
  model: 'kimi-code',
} as const;
const CATALOGUED_MODEL_CAPABILITIES = {
  image_in: true,
  video_in: true,
  audio_in: false,
  thinking: true,
  tool_use: true,
  maxContextSize: 256_000,
} as const;

describe('compaction editable-boundary apply', () => {
  const model = useTestkitModel();

  it('does not apply a summary while in turn.starting and applies it at the step.starting boundary keeping the new prompt', async () => {
    model().lane('compaction').script(say('Summary of earlier context.'));
    model().script(say('Main reply after compaction.'));
    const ctx = await openTestAgent({ model: model() });
    let releaseTurnStarting!: () => void;
    let triggered = false;
    try {
      ctx.configure({
        provider: CATALOGUED_PROVIDER,
        modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
      });
      ctx.appendExchange(1, 'earlier question', 'earlier answer', 100);

      const loop = ctx.get(IAgentLoopService);
      const compaction = ctx.get(IAgentFullCompactionService);
      let enterTurnStarting!: () => void;
      const turnStarting = new Promise<void>((resolve) => {
        enterTurnStarting = resolve;
      });
      const hookRegistration = loop.addLoopHook({
        id: 'start-auto-in-turn-starting',
        point: 'turn.starting',
        hook: () => {
          if (triggered) return undefined;
          triggered = true;
          if (!compaction.begin({ source: 'auto' })) {
            throw new Error('Expected auto compaction to start');
          }
          enterTurnStarting();
          return new Promise<void>((release) => {
            releaseTurnStarting = release;
          });
        },
      });

      await Promise.all([
        ctx.rpc.prompt({ input: [{ type: 'text', text: 'prompt after cut' }] }),
        turnStarting,
      ]);

      await vi.waitFor(() => {
        expect(model().requests('compaction').at(0)?.settledAt).not.toBeUndefined();
      });

      expect(compaction.compacting).not.toBeNull();
      expect(ctx.allEvents.filter((event) => event.event === 'context.apply_compaction')).toHaveLength(0);
      const beforeApply = loop.rawHistory().map((entry) => JSON.stringify(entry.content)).join('|');
      expect(beforeApply).toContain('earlier answer');
      expect(beforeApply).not.toContain(COMPACTION_SUMMARY_PREFIX);

      const turnEnded = ctx.untilTurnEnd();
      releaseTurnStarting();
      await turnEnded;
      await compaction.settled();

      expect(compaction.compacting).toBeNull();
      expect(compaction.busy).toBe(false);

      const appliedTexts = loop.rawHistory().map((entry) => JSON.stringify(entry.content)).join('|');
      expect(appliedTexts).toContain('Summary of earlier context.');
      expect(appliedTexts).not.toContain('earlier answer');
      expect(appliedTexts).toContain('prompt after cut');

      const mainRequests = model().requests('main');
      expect(mainRequests.length).toBeGreaterThan(0);
      const mainRequestBody = JSON.stringify(mainRequests.at(-1)!.rawBody);
      expect(mainRequestBody).toContain('Summary of earlier context.');
      expect(mainRequestBody).toContain('prompt after cut');
      expect(mainRequestBody).not.toContain('earlier answer');

      expect(ctx.allEvents.filter((event) => event.event === 'context.apply_compaction')).toHaveLength(1);
      await ctx.get(IWireService).flush();
      const wireRecords = ctx.get(IWireService).readLoopChain().map((line) => line.record);
      expect(wireRecords.filter((record) => record['type'] === 'context.apply_compaction')).toHaveLength(1);

      hookRegistration.dispose();
      await ctx.expectResumeMatches();
    } finally {
      releaseTurnStarting?.();
      await ctx.dispose();
    }
  });
});
