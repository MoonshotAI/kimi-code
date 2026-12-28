import { describe, expect, it, vi } from 'vitest';

vi.mock('#/agent/profile/context', async (importOriginal) => {
  const actual = await importOriginal<typeof import('#/agent/profile/context')>();
  return {
    ...actual,
    loadAgentsMdDetailed: async () => ({
      content: '',
      warning: undefined,
      paths: [],
      files: new Map(),
    }),
  };
});

import { buildCompactionLiveSuffixNoteText } from '#/agent/contextMemory/compactionHandoff';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentStateService } from '#/agent/state/agentState';
import { IAgentConversationUndoService } from '#/agent/undo/undo';
import { MASTER_ENV } from '#/app/flag/experimentalConfig';
import { IFlagService } from '#/app/flag/flag';
import { fullCompactionWireRangesKey } from '#/features/compaction/compactionOps';
import {
  ASYNC_COMPACTION_FLAG_ENV,
  ASYNC_COMPACTION_FLAG_ID,
} from '#/features/compaction/flag';
import {
  IAgentFullCompactionService,
  IAgentTodoService,
  IAgentToolRegistryService,
} from '#/index';
import { IWireService } from '#/wire/wire';
import {
  call,
  held,
  say,
  withUsage,
  type ModelRequest,
} from '@moonshot-ai/testkit/model';

import { recordingTelemetry, type TelemetryRecord } from '../../app/telemetry/stubs';
import {
  openTestAgent,
  permissionModeServices,
  useTestkitModel,
  type TestAgentContext,
} from '../../harness';
import { stubNativeTool } from '../../tools/fixtures/execute-tool';

const CATALOGUED_PROVIDER = {
  type: 'kimi',
  apiKey: 'test-key',
  baseUrl: 'https://api.example/v1',
  model: 'kimi-code',
} as const;

const WINDOW_100K_CAPABILITIES = {
  image_in: true,
  video_in: true,
  audio_in: false,
  thinking: true,
  tool_use: true,
  maxContextSize: 100_000,
} as const;

function sentTexts(request: ModelRequest | undefined): string[] {
  if (request === undefined) return [];
  return request.view.messages
    .map((message) => message.text)
    .filter((text): text is string => typeof text === 'string' && text.length > 0);
}

describe('AsyncCompaction (beta)', () => {
  const model = useTestkitModel();

  async function openAsyncAgent(
    options: {
      records?: TelemetryRecord[];
      enabled?: boolean;
      maxContextSize?: number;
      onLookup?: (query: string) => Promise<string> | string;
    } = {},
  ): Promise<TestAgentContext> {
    const ctx = await openTestAgent(
      {
        model: model(),
        ...(options.records === undefined
          ? {}
          : { telemetry: recordingTelemetry(options.records) }),
        initialConfig: {
          providers: {},
          loopControl: { compactionTriggerRatio: 0.85, reservedContextSize: 0 },
        },
      },
      permissionModeServices('yolo'),
    );
    const lookupTool = stubNativeTool<{ query: string }>({
      name: 'Lookup',
      description: 'Look up a short test value.',
      parameters: {
        type: 'object',
        properties: { query: { type: 'string' } },
        required: ['query'],
      },
      execute: async ({ args }) => ({
        output:
          options.onLookup === undefined
            ? `lookup:${args.query}`
            : await options.onLookup(args.query),
      }),
    });
    ctx.get(IAgentToolRegistryService).register(lookupTool);
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: {
        ...WINDOW_100K_CAPABILITIES,
        ...(options.maxContextSize === undefined
          ? {}
          : { maxContextSize: options.maxContextSize }),
      },
    });
    if (options.enabled !== false) {
      ctx.get(IFlagService).setConfigOverrides({ [ASYNC_COMPACTION_FLAG_ID]: true });
    }
    return ctx;
  }

  it('registers async_compaction as an immediate beta flag and aborts in-flight precompute when disabled', async () => {
    const records: TelemetryRecord[] = [];
    const ctx = await openAsyncAgent({ records, enabled: false });
    const flags = ctx.get(IFlagService);

    expect(flags.enabled(ASYNC_COMPACTION_FLAG_ID)).toBe(false);
    expect(flags.explain(ASYNC_COMPACTION_FLAG_ID)).toMatchObject({
      id: ASYNC_COMPACTION_FLAG_ID,
      env: ASYNC_COMPACTION_FLAG_ENV,
      stage: 'beta',
      effectTiming: 'immediate',
      enabled: false,
    });

    vi.stubEnv(MASTER_ENV, '1');
    expect(flags.enabled(ASYNC_COMPACTION_FLAG_ID)).toBe(true);
    vi.unstubAllEnvs();

    vi.stubEnv(ASYNC_COMPACTION_FLAG_ENV, '1');
    expect(flags.enabled(ASYNC_COMPACTION_FLAG_ID)).toBe(true);
    vi.unstubAllEnvs();

    flags.setConfigOverrides({ [ASYNC_COMPACTION_FLAG_ID]: true });
    model().script(withUsage({ input: 75_000, output: 1_000 }, say('Warm anchor near limit.')));
    model()
      .lane('compaction')
      .script(held('flag-toggle-precompute', say('Unused precomputed summary.')));

    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Warm up context' }] });
    await ctx.untilTurnEnd();
    await model().hold('flag-toggle-precompute').reached();

    flags.setConfigOverrides({ [ASYNC_COMPACTION_FLAG_ID]: false });
    model().hold('flag-toggle-precompute').release();

    expect(records).toContainEqual({
      event: 'compaction_precompute_discarded',
      properties: expect.objectContaining({
        agent_id: 'main',
        reason: 'flag_disabled',
        status: 'pending',
        tokens_before: 76_000,
      }),
    });
  });

  it('starts background precompute without marking compaction busy, emitting CompactionStarted, or blocking /undo', async () => {
    const records: TelemetryRecord[] = [];
    const ctx = await openAsyncAgent({ records });
    const compaction = ctx.get(IAgentFullCompactionService);
    const loop = ctx.get(IAgentLoopService);
    const undo = ctx.get(IAgentConversationUndoService);

    model().script(
      withUsage({ input: 75_000, output: 1_000 }, say('First turn reply near threshold.')),
    );
    model()
      .lane('compaction')
      .script(held('bg-undo-precompute', say('Summary that will be undone.')));

    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Prompt before undo' }] });
    const turnEvents = await ctx.untilTurnEnd();
    await model().hold('bg-undo-precompute').reached();

    expect(compaction.compacting).toBeNull();
    expect(compaction.busy).toBe(false);
    await expect(compaction.settled()).resolves.toBeUndefined();
    await expect(loop.settled()).resolves.toMatchObject({ type: 'completed' });
    expect(
      turnEvents.some((entry) => (entry as { event?: unknown }).event === 'compaction.started'),
    ).toBe(false);
    expect(
      turnEvents.some((entry) => (entry as { event?: unknown }).event === 'full_compaction.begin'),
    ).toBe(false);

    const undoneTurns = await undo.undo(1);
    expect(undoneTurns).toBe(1);
    model().hold('bg-undo-precompute').release();

    expect(ctx.context.history()).toHaveLength(0);
    expect(records).toContainEqual({
      event: 'compaction_precompute_discarded',
      properties: expect.objectContaining({
        agent_id: 'main',
        reason: 'context_undo',
        status: 'pending',
      }),
    });
  });

  it('holds precomputed summary while below block threshold, then swaps in 0ms with live suffix, temporal note, fresh TODOs, and snapshot wireLines', async () => {
    const records: TelemetryRecord[] = [];
    let releaseToolStep2 = (): void => {};
    const step2Gate = new Promise<void>((resolve) => {
      releaseToolStep2 = resolve;
    });
    const ctx = await openAsyncAgent({
      records,
      onLookup: async (query) => {
        if (query === 'step-2-live') await step2Gate;
        return `lookup:${query}`;
      },
    });
    await ctx.restorePersisted();

    const todo = ctx.get(IAgentTodoService);
    await todo.replace([{ title: 'Old task before precompute', status: 'done' }]);

    model()
      .lane('compaction')
      .script(
        held(
          'precompute-step1',
          withUsage({ input: 76_100, output: 300 }, say('Summary through step 1.')),
        ),
      );
    model().script(
      withUsage(
        { input: 75_000, output: 1_000 },
        call('Lookup', { query: 'step-1' }, { id: 'call_step_1', text: 'Running step 1.' }),
      ),
      withUsage(
        { input: 85_000, output: 1_000 },
        call(
          'Lookup',
          { query: 'step-2-live' },
          { id: 'call_step_2', text: 'Running step 2 while precomputing.' },
        ),
      ),
      withUsage({ input: 12_000, output: 100 }, say('Final answer after 0ms swap.')),
    );

    const turnPromise = (async () => {
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Execute multi-step investigation' }] });
      return ctx.untilTurnEnd();
    })();

    await model().hold('precompute-step1').reached();
    await vi.waitFor(() => {
      expect(model().requests('main')).toHaveLength(2);
    });
    const wireLineBeforeStep2Finish = ctx.get(IWireService).lineCount();

    await todo.replace([{ title: 'Fresh task updated during step 2', status: 'in_progress' }]);
    model().hold('precompute-step1').release();
    await vi.waitFor(() => {
      expect(model().requests('compaction')).toHaveLength(1);
    });
    releaseToolStep2();

    const events = await turnPromise;
    expect(events).toContainEqual(
      expect.objectContaining({
        event: 'compaction.completed',
      }),
    );
    expect(model().requests('compaction')).toHaveLength(1);
    expect(model().requests('main')).toHaveLength(3);

    const postSwapRequest = model().requests('main')[2]!;
    const postSwapTexts = sentTexts(postSwapRequest).join('\n');
    expect(postSwapTexts).toContain('Summary through step 1.');
    expect(postSwapTexts).toContain('Fresh task updated during step 2');
    expect(postSwapTexts).not.toContain('Old task before precompute');
    expect(postSwapTexts).toContain(buildCompactionLiveSuffixNoteText());
    expect(postSwapTexts).toContain('Running step 2 while precomputing.');
    expect(postSwapTexts).toContain('lookup:step-2-live');

    const wireRanges = ctx.get(IAgentStateService).get(fullCompactionWireRangesKey);
    expect(wireRanges).toHaveLength(1);
    const firstRange = wireRanges[0]!;
    expect(firstRange.end).toBeLessThanOrEqual(wireLineBeforeStep2Finish);
    await ctx.get(IWireService).flush();
    expect(firstRange.end).toBeLessThan(ctx.get(IWireService).lineCount());

    expect(records).toContainEqual({
      event: 'compaction_finished',
      properties: expect.objectContaining({
        agent_id: 'main',
        source: 'auto',
        precomputed: true,
        precompute_wait_ms: 0,
        live_suffix_tokens: expect.any(Number),
      }),
    });

    await ctx.expectResumeMatches();
  });

  it('joins an in-flight precompute without issuing a duplicate compaction LLM call when shouldBlock arrives early', async () => {
    const records: TelemetryRecord[] = [];
    const ctx = await openAsyncAgent({ records });
    const compaction = ctx.get(IAgentFullCompactionService);

    model()
      .lane('compaction')
      .script(held('inflight-precompute', say('Joined in-flight summary.')));
    model().script(
      withUsage(
        { input: 75_000, output: 1_000 },
        call('Lookup', { query: 'first' }, { id: 'call_join_1', text: 'Step 1.' }),
      ),
      withUsage(
        { input: 88_000, output: 1_000 },
        call('Lookup', { query: 'second' }, { id: 'call_join_2', text: 'Step 2 crosses block.' }),
      ),
      withUsage(
        { input: 10_000, output: 100 },
        say('Completed after joining in-flight precompute.'),
      ),
    );

    const turnPromise = (async () => {
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Run two steps quickly' }] });
      return ctx.untilTurnEnd();
    })();

    await model().hold('inflight-precompute').reached();
    await vi.waitFor(() => {
      expect(compaction.compacting).not.toBeNull();
    });
    expect(model().requests('compaction')).toHaveLength(1);

    model().hold('inflight-precompute').release();
    const events = await turnPromise;

    expect(model().requests('compaction')).toHaveLength(1);
    expect(events).toContainEqual(expect.objectContaining({ event: 'compaction.completed' }));
    expect(records).toContainEqual({
      event: 'compaction_finished',
      properties: expect.objectContaining({
        precomputed: true,
        precompute_wait_ms: expect.any(Number),
      }),
    });
    await ctx.expectResumeMatches();
  });

  it('discards precomputed summary as tail_too_long when live suffix exceeds maxLiveSuffixTokens and falls back to full compaction', async () => {
    const records: TelemetryRecord[] = [];
    const ctx = await openAsyncAgent({ records });

    model()
      .lane('compaction')
      .script(
        say('Stale precomputed summary before huge jump.'),
        say('Fresh background precompute after huge step.'),
      );
    model().script(
      withUsage({ input: 75_000, output: 1_000 }, say('Turn 1 near threshold.')),
      withUsage({ input: 112_000, output: 1_000 }, say('Turn 2 jumped by 37k tokens.')),
      withUsage({ input: 15_000, output: 100 }, say('Turn 3 after fresh full compaction.')),
    );

    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Turn 1' }] });
    await ctx.untilTurnEnd();
    await vi.waitFor(() => {
      expect(model().requests('compaction')).toHaveLength(1);
    });

    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Turn 2 huge tool output' }] });
    await ctx.untilTurnEnd();
    await vi.waitFor(() => {
      expect(model().requests('compaction')).toHaveLength(2);
    });

    expect(records).toContainEqual({
      event: 'compaction_precompute_discarded',
      properties: expect.objectContaining({
        reason: 'tail_too_long',
        status: 'ready',
      }),
    });

    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Turn 3' }] });
    await ctx.untilTurnEnd();

    expect(model().requests('compaction')).toHaveLength(2);
    const postFreshTexts = sentTexts(model().requests('main')[2]).join('\n');
    expect(postFreshTexts).toContain('Fresh background precompute after huge step.');
    expect(postFreshTexts).not.toContain('Stale precomputed summary before huge jump.');
    await ctx.expectResumeMatches();
  });

  it('skips background precompute on cold seeded history until a live step warms the prompt cache', async () => {
    const records: TelemetryRecord[] = [];
    const ctx = await openAsyncAgent({ records });
    ctx.appendExchange(1, 'cold seeded user', 'cold seeded assistant', 76_000);

    model()
      .lane('compaction')
      .script(say('Precomputed only after live warm response.'));
    model().script(withUsage({ input: 76_500, output: 500 }, say('Warm live reply.')));

    expect(model().requests('compaction')).toHaveLength(0);

    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Live turn warms cache' }] });
    await ctx.untilTurnEnd();
    await vi.waitFor(() => {
      expect(model().requests('compaction')).toHaveLength(1);
    });
  });

  it('reuses ready precompute in 0ms for plain manual /compact but discards and re-summarizes for /compact with custom instruction', async () => {
    const records: TelemetryRecord[] = [];
    const ctx = await openAsyncAgent({ records });
    const compaction = ctx.get(IAgentFullCompactionService);

    model().lane('compaction').script(say('Ready background summary for manual compact.'));
    model().script(withUsage({ input: 75_000, output: 1_000 }, say('Turn 1 warm reply.')));

    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Turn 1 before plain /compact' }] });
    await ctx.untilTurnEnd();
    await vi.waitFor(() => {
      expect(model().requests('compaction')).toHaveLength(1);
    });

    const completedPlain = ctx.once('compaction.completed');
    compaction.submitManual();
    await completedPlain;

    expect(model().requests('compaction')).toHaveLength(1);
    expect(records).toContainEqual({
      event: 'compaction_finished',
      properties: expect.objectContaining({
        source: 'manual',
        precomputed: true,
        precompute_wait_ms: 0,
      }),
    });

    model()
      .lane('compaction')
      .script(
        say('Second ready background summary.'),
        say('Focused custom instruction summary.'),
      );
    model().script(withUsage({ input: 75_000, output: 1_000 }, say('Turn 2 warm reply.')));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Turn 2 before focused /compact' }] });
    await ctx.untilTurnEnd();
    await vi.waitFor(() => {
      expect(model().requests('compaction')).toHaveLength(2);
    });

    const completedCustom = ctx.once('compaction.completed');
    compaction.submitManual({ instruction: 'Focus strictly on auth token Refresh errors.' });
    await completedCustom;

    expect(model().requests('compaction')).toHaveLength(3);
    expect(sentTexts(model().requests('compaction')[2]).join('\n')).toContain(
      'Focus strictly on auth token Refresh errors.',
    );
    expect(records).toContainEqual({
      event: 'compaction_precompute_discarded',
      properties: expect.objectContaining({
        reason: 'manual_instruction',
        status: 'ready',
      }),
    });
    await ctx.expectResumeMatches();
  });

  it('does not fire false cache_break_detected when background precompute completes out-of-order with concurrent foreground steps', async () => {
    const records: TelemetryRecord[] = [];
    let releaseStep3 = (): void => {};
    const step3Gate = new Promise<void>((resolve) => {
      releaseStep3 = resolve;
    });
    const ctx = await openAsyncAgent({
      records,
      onLookup: async (query) => {
        if (query === 's2') await step3Gate;
        return `gated:${query}`;
      },
    });

    model()
      .lane('compaction')
      .script(
        held(
          'concurrent-cache-precompute',
          withUsage(
            { input: 300, cacheRead: 75_500, output: 4_500 },
            say('Concurrent precompute summary.'),
          ),
        ),
      );
    model().script(
      withUsage(
        { input: 5_000, cacheRead: 70_000, output: 1_000 },
        call('Lookup', { query: 's1' }, { id: 'c1', text: 's1' }),
      ),
      withUsage(
        { input: 4_500, cacheRead: 76_000, output: 1_500 },
        call('Lookup', { query: 's2' }, { id: 'c2', text: 's2' }),
      ),
      withUsage(
        { input: 1_000, cacheRead: 82_000, output: 200 },
        say('s3 done cleanly without false cache break.'),
      ),
    );

    const turnPromise = (async () => {
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Check cache break isolation' }] });
      return ctx.untilTurnEnd();
    })();

    await model().hold('concurrent-cache-precompute').reached();
    await vi.waitFor(() => {
      expect(model().requests('main')).toHaveLength(2);
    });

    model().hold('concurrent-cache-precompute').release();
    await vi.waitFor(() => {
      expect(model().requests('compaction')).toHaveLength(1);
    });
    releaseStep3();

    await turnPromise;
    const cacheBreakEvents = records.filter((record) => record.event === 'cache_break_detected');
    expect(cacheBreakEvents).toEqual([]);
  });
});
