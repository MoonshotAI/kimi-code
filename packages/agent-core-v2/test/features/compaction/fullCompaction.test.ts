import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

vi.mock('#/agent/profile/context', async (importOriginal) => {
  const actual = await importOriginal<typeof import('#/agent/profile/context')>();
  return {
    ...actual,
    loadAgentsMdDetailed: async () => ({ content: '', warning: undefined, paths: [], files: new Map() }),
  };
});


import { appendContext } from '../../agent/contextMemory/stubs';
import { hostPathClass } from '../../mcpCore/stubs';
import { tmpdir } from 'node:os';
import { resolve as nativeResolve } from 'node:path';
import { join } from 'pathe';

import { createAssistantMessage, createSystemMessage, createUserMessage, type Message, type SettledAssistantMessage } from '@moonshot-ai/core/llm/message';

import { emptyUsage, type TokenUsage } from '@moonshot-ai/core/llm/usage';
import type { FullLoopLlmRequester } from '@moonshot-ai/core/loop/request';
import { userCancellationReason } from '#/_base/utils/abort';
import { afterEach, describe, expect, it, test as base, vi } from 'vitest';

import { compactionRequestBudget } from '#/features/compaction/compactionBudget';
import { projectCompactionBoundaryMessages } from '#/features/compaction/compactionBoundary';
import {
  COMPACTION_TOOL_RESULT_STUB,
  planCompactionCut,
  POST_COMPACT_PRESERVED_TAIL_NOTE,
  shrinkCompactionHistoryAfterOverflow,
  fullCompactionActiveTurnIdKey,
  fullCompactionConsecutiveOverflowCompactionsKey,
  fullCompactionLastCompactedTokenCountKey,
  fullCompactionObservedMaxContextTokensByModelKey,
} from '#/features/compaction/fullCompactionService';
import { DEFAULT_COMPACTION_CONFIG } from '#/features/compaction/strategy';
import type { LoopEmitted } from '@moonshot-ai/core/loop/index';
import { AgentLoopEvent } from '#/agent/loop/agentLoopEvent';
import { stubTurnFacts } from '../../agent/loop/turnFactsStub';
import { IEventBus } from '#/app/event/eventBus';
import { IAgentStateService } from '#/agent/state/agentState';
import {
  buildCompactionContinuationText,
  COMPACTION_SUMMARY_PREFIX,
} from '#/agent/contextMemory/compactionHandoff';
import type { SystemTriggerOrigin, PromptOrigin } from '#/agent/contextMemory/types';
import { makeHookRunner } from '../../features/externalHooks/runner-stub';
import type { IExternalHooksRunnerService } from '#/features/externalHooks/app/externalHooksRunner';
import { MASTER_ENV } from '#/app/flag/experimentalConfig';
import { estimateMessagesTokens as estimateTokensForMessages } from '@moonshot-ai/core/llm/context-usage';
import { recordingTelemetry, type TelemetryRecord } from '../../app/telemetry/stubs';
import {
  type TestAgentContext,
  type TestAgentOptions,
  type TestAgentServiceOverride,
  agentService,
  appService,
  appServices,
  createCommandRunner,
  execEnvServices,
  lastModelInput,
  modelInputs,
  hostEnvironmentServices,
  permissionModeServices,
  sessionServices,
  openTestAgent,
  testkitAgentFixtures,
  useTestkitModel,
  useTestkitModels,
  type TestkitAgentFixtures,
} from '../../harness';
import {
  batch,
  call,
  disconnect,
  finishWith,
  held,
  httpError,
  networkError,
  reply,
  say,
  think,
  thinkSigned,
  withUsage,
  type FakeModel,
  type ModelRequest,
} from '@moonshot-ai/testkit/model';
import { IFileSystemStorageService } from '#/persistence/interface/storage';
import { InMemoryStorageService } from '#/persistence/backends/memory/inMemoryStorageService';
import { ISessionTokenCountingService } from '#/features/tokenCounting/session/sessionTokenCounting';
import { renderCompactionInstruction } from '#/features/compaction/compactionInstruction';
import { IAgentToolSelectAnnouncementsService } from '#/features/toolSelect/toolSelectAnnouncements';
import { IAgentToolSelectService } from '#/features/toolSelect/toolSelect';
import {
  IAgentFullCompactionService,
  IModelOAuthTokens,
  ITelemetryService,
  IAgentToolRegistryService,
  DYNAMIC_TOOL_SCHEMA_VARIANT,
  normalizeAgentProfile,
  type ResolvedAgentProfile,
} from '#/index';
import type { AgentCoreTool } from '#/agent/toolExecutor/toolExecutor';
import { failedToolReturn } from '#/agent/toolExecutor/toolPrepared';
import { stubNativeTool } from '../../tools/fixtures/execute-tool';
import { IAgentLoopService } from '#/agent/loop/loop';
import { ISessionActivityView } from '#/session/sessionActivity/sessionActivity';
import { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import { IWireService } from '#/wire/wire';
import { IAgentTodoService } from '#/features/todo/todoService';
import { IAgentGoalService } from '#/features/goal/goalService';
import { HostFileSystem } from '#/os/backends/node-local/hostFsService';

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
const SNAPSHOT_VISIBLE_TOOLS = [
  'Agent',
  'AgentSwarm',
  'CronCreate',
  'CronDelete',
  'CronList',
  'EnterPlanMode',
  'ExitPlanMode',
] as const;
const LARGE_MCP_TOOL = 'mcp__srv__large';
const EXACT_COMPACTION_PROFILE: ResolvedAgentProfile = normalizeAgentProfile({
  name: 'exact-compaction-refresh',
  systemPrompt: (context) => `cwd:${context.cwd ?? ''}`,
  tools: ['Read', 'Write', 'Skill'],
});

describe('compaction request budget', () => {
  const usage: TokenUsage = { inputOther: 800, inputCacheRead: 100, inputCacheCreation: 0, output: 100 };
  const input = (overrides: Partial<Parameters<typeof compactionRequestBudget>[0]> = {}) => ({
    anchorUsage: usage as TokenUsage | undefined,
    toolStubTokens: 0,
    instructionTokens: 14,
    estimatedRequestTokens: 21_000,
    maxTokens: 10_000,
    droppedCount: 0,
    ...overrides,
  });

  it('counts the anchor, tool stubs and instruction once without padding the input', () => {
    const args = input({ toolStubTokens: 30 });
    expect(compactionRequestBudget(args)).toEqual({ estimatedTokens: 21_000, usedTokens: 1_044 });
    expect(compactionRequestBudget(args).usedTokens).toBe(1_044);
    expect(args.estimatedRequestTokens).toBe(21_000);
  });

  it('uses measured usage as a lower bound for overflow detection', () => {
    expect(compactionRequestBudget(input({ estimatedRequestTokens: 500 }))).toEqual({
      estimatedTokens: 1_014,
      usedTokens: 1_014,
    });
  });

  it('excludes anchor output tokens when includeAnchorOutput is false', () => {
    expect(compactionRequestBudget(input({ includeAnchorOutput: false })).usedTokens).toBe(914);
  });

  it('uses numeric grand totals when cache read details are unreported', () => {
    expect(compactionRequestBudget(input({
      anchorUsage: { inputOther: 800, inputCacheCreation: 0, output: 100 },
    })).usedTokens).toBe(914);
  });

  it('uses the shrunk prefix estimate after overflow shrink instead of the pre-shrink anchor', () => {
    expect(compactionRequestBudget(input({ droppedCount: 2, estimatedRequestTokens: 4_000 })).usedTokens).toBe(4_000);
  });

  it.each([
    ['missing', undefined],
    ['empty', { inputOther: 0, inputCacheRead: 0, inputCacheCreation: 0, output: 0 }],
    ['non-finite', { ...usage, output: Infinity }],
    ['invalid', { ...usage, inputOther: Number.NaN }],
  ] as const)('falls back to the estimated request size with %s anchor usage', (_label, anchorUsage) => {
    expect(compactionRequestBudget(input({ anchorUsage })).usedTokens).toBe(21_000);
  });

  it('keeps exhausted windows anchored to measured usage', () => {
    expect(compactionRequestBudget(input({
      anchorUsage: { ...usage, inputOther: 10_000 },
    })).usedTokens).toBe(10_214);
  });

  it('returns undefined when the configured window or fallback estimate is unavailable', () => {
    for (const maxTokens of [0, Number.NaN, Infinity, -1]) {
      expect(compactionRequestBudget(input({ maxTokens })).usedTokens).toBeUndefined();
    }
    for (const estimatedRequestTokens of [Number.NaN, Infinity]) {
      expect(compactionRequestBudget(input({ anchorUsage: undefined, estimatedRequestTokens })).usedTokens).toBeUndefined();
    }
  });
});

describe('compaction cut point', () => {
  const usage: TokenUsage = { inputOther: 100, output: 20, inputCacheCreation: 0 };
  const zeroUsage: TokenUsage = { inputOther: 0, output: 0, inputCacheCreation: 0 };
  const assistant = (text: string, extra: Partial<Extract<Message, { role: 'assistant' }>> = {}): Message => ({
    role: 'assistant',
    content: [{ type: 'text', text }],
    toolCalls: [],
    ...extra,
  });
  const stub = (toolCallId: string) => ({
    role: 'tool' as const,
    toolCallId,
    content: [{ type: 'text' as const, text: COMPACTION_TOOL_RESULT_STUB }],
  });
  const toolStep = (stepUsage?: TokenUsage): Message[] => [
    createUserMessage('u2'),
    assistant('', {
      ...(stepUsage === undefined ? {} : { attributes: { usage: stepUsage } }),
      toolCalls: [
        { type: 'function', id: 'c1', name: 'Lookup', arguments: '{}' },
        { type: 'function', id: 'c2', name: 'Lookup', arguments: '{}' },
      ],
    }),
    { role: 'tool', toolCallId: 'c1', content: [{ type: 'text', text: 'r1' }] },
    { role: 'tool', toolCallId: 'c2', content: [{ type: 'text', text: 'r2' }] },
  ];

  it('includes the latest usage-anchored assistant reply in a single-turn history', () => {
    const history: Message[] = [createUserMessage('u1'), assistant('a1', { attributes: { usage } })];
    const cut = planCompactionCut(history);
    expect(cut).toMatchObject({ anchorIndex: 1, latestUsageIndex: 1, preserveLatestStep: false, compactedCount: 2 });
    expect(cut.summaryPrefix).toHaveLength(2);
    expect(cut.toolStubs).toEqual([]);
  });

  it('excludes the latest closed step and its tool results from the summary', () => {
    const history: Message[] = [
      createUserMessage('u1'),
      assistant('a1', { attributes: { usage } }),
      ...toolStep(usage),
      createUserMessage('pending u3'),
    ];
    const cut = planCompactionCut(history);
    expect(cut).toMatchObject({ anchorIndex: 3, latestUsageIndex: 3, preserveLatestStep: true, compactedCount: 3 });
    expect(cut.summaryPrefix).toEqual(history.slice(0, 3));
    expect(cut.toolStubs).toEqual([]);
    expect(history.slice(cut.compactedCount).map((message) => message.role)).toEqual(['assistant', 'tool', 'tool', 'user']);
  });

  it('excludes ineligible tool exchanges from verbatim retention', () => {
    const history: Message[] = [
      createUserMessage('u1'),
      assistant('a1', { attributes: { usage } }),
      ...toolStep(usage),
      createUserMessage('pending u3'),
    ];
    const expectedStubs = [stub('c1'), stub('c2')];
    const cases: [string, Message[], Parameters<typeof planCompactionCut>[1], number][] = [
      ['unloaded dynamic tool', history, { hasUnloadedDynamicToolCall: true }, 6],
      ['no earlier assistant step', history.slice(2), undefined, 4],
      ['dangling tool calls', history, { hasDanglingToolCalls: true }, 6],
      ['unanswered tool call', [...history.slice(0, 5), createUserMessage('pending u3')], undefined, 5],
    ];
    for (const [name, input, options, compactedCount] of cases) {
      const cut = planCompactionCut(input, options);
      expect({ name, preserveLatestStep: cut.preserveLatestStep, compactedCount: cut.compactedCount, toolStubs: cut.toolStubs })
        .toEqual({ name, preserveLatestStep: false, compactedCount, toolStubs: expectedStubs });
    }
  });

  it('distinguishes the last committed assistant from the last valid usage', () => {
    const partial = assistant('', { attributes: { partial: true, usage } });
    const zeroUsageHistory: Message[] = [
      createUserMessage('u1'),
      assistant('a1', { attributes: { usage } }),
      createUserMessage('u2'),
      assistant('a2', { attributes: { usage: zeroUsage } }),
    ];
    expect(planCompactionCut(zeroUsageHistory)).toMatchObject({
      anchorIndex: 3, latestUsageIndex: 1, preserveLatestStep: true, compactedCount: 3,
    });
    expect(planCompactionCut([...zeroUsageHistory, partial])).toMatchObject({
      anchorIndex: 3, latestUsageIndex: 1, preserveLatestStep: false, compactedCount: 4,
    });

    const noUsageHistory: Message[] = [createUserMessage('u1'), assistant('a1', { attributes: { usage: zeroUsage } }), ...toolStep(zeroUsage)];
    const preserved = planCompactionCut(noUsageHistory);
    expect(preserved).toMatchObject({ anchorIndex: 3, latestUsageIndex: -1, preserveLatestStep: true, compactedCount: 3 });
    expect(preserved.summaryPrefix).toEqual(noUsageHistory.slice(0, 3));
    expect(preserved.toolStubs).toEqual([]);

    const cut = planCompactionCut([...noUsageHistory, partial]);
    expect(cut).toMatchObject({ anchorIndex: 3, latestUsageIndex: -1, preserveLatestStep: false, compactedCount: 6 });
    expect(cut.summaryPrefix).toEqual(noUsageHistory.slice(0, 4));
    expect(cut.toolStubs).toEqual([stub('c1'), stub('c2')]);
  });

  it('summarizes through the committed assistant and stubs its tool results when no assistant carries positive usage on a single-step history', () => {
    const history: Message[] = [createUserMessage('u1'), assistant('a1')];
    const cut = planCompactionCut(history);
    expect(cut).toMatchObject({ anchorIndex: 1, latestUsageIndex: -1, preserveLatestStep: false, compactedCount: 2 });
    expect(cut.summaryPrefix).toHaveLength(2);

    const toolHistory: Message[] = [createUserMessage('u1'), ...toolStep().slice(1)];
    const toolCut = planCompactionCut(toolHistory);
    expect(toolCut).toMatchObject({ anchorIndex: 1, latestUsageIndex: -1, preserveLatestStep: false, compactedCount: 4 });
    expect(toolCut.summaryPrefix).toEqual(toolHistory.slice(0, 2));
    expect(toolCut.toolStubs).toEqual([stub('c1'), stub('c2')]);
  });

});

describe('FullCompaction', () => {
  const model = useTestkitModel();

  it.each(['trailing', 'carried'])('omits a step with an oversized %s tool schema without resummarizing', async (location) => {
    const ctx = await openTestAgent({ model: model() });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: { ...CATALOGUED_MODEL_CAPABILITIES, maxContextSize: 32_768 },
    });
    const usage: TokenUsage = { inputOther: 100, output: 20, inputCacheCreation: 0 };
    const schemaMessage = createSystemMessage(
      [],
      { origin: { kind: 'injection', variant: DYNAMIC_TOOL_SCHEMA_VARIANT } as PromptOrigin },
      [{
        name: LARGE_MCP_TOOL,
        description: `Huge schema ${'d '.repeat(35_000)}`,
        parameters: { type: 'object', properties: { query: { type: 'string' } } },
      }],
    );
    const callStep = (id: string, name: string): Message[] => [
      {
        role: 'assistant',
        content: [{ type: 'text', text: `calling ${name}` }],
        toolCalls: [{ type: 'function', id, name, arguments: '{}' }],
        attributes: { usage },
      },
      { role: 'tool', toolCallId: id, content: [{ type: 'text', text: 'ok' }] },
    ];
    const leading: Message[] = [
      createUserMessage('u1', { origin: { kind: 'user' } }),
      { role: 'assistant', content: [{ type: 'text', text: 'earlier' }], toolCalls: [], attributes: { usage } },
      createUserMessage('load huge tool', { origin: { kind: 'user' } }),
    ];

    const trailing = [...leading, ...callStep('call_sel', 'select_tools'), schemaMessage];
    const history = location === 'trailing' ? trailing : [...trailing, ...callStep('call_huge', LARGE_MCP_TOOL)];
    appendContext(ctx.context, ...history);
    model().lane('compaction').script(say('Task summary.'));
    const completed = ctx.once('compaction.completed');
    await ctx.rpc.beginCompaction({});
    await completed;
    expect(model().requests('compaction')).toHaveLength(1);
    expect(ctx.context.messages().some((entry) => entry.role === 'assistant')).toBe(false);
    await ctx.expectResumeMatches();
  });

  it('runs manual compaction and applies the compacted context', async () => {
    const records: TelemetryRecord[] = [];
    const ctx = await openTestAgent({ model: model(), telemetry: recordingTelemetry(records) });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
      tools: SNAPSHOT_VISIBLE_TOOLS,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendExchange(2, 'old user two', 'old assistant two', 40);
    ctx.appendExchange(3, 'recent user three', 'recent assistant three', 120);
    expect(ctx.context.loop.state.gated).toBe(true);
    const compacted = new Promise<void>((resolve) => {
      ctx.emitter.once('full_compaction.complete', () => {
        resolve();
      });
    });
    const completed = ctx.once('compaction.completed');

    model().lane('compaction').script(withUsage({ input: 1215, output: 8 }, say('Compacted summary.')));
    await ctx.rpc.beginCompaction({ instruction: 'Keep the important test facts.' });
    await compacted;
    await completed;

    const events = ctx.newEvents();
    expect(countEvents(events, 'context.append_message')).toBeGreaterThanOrEqual(6);
    expect(countEvents(events, 'context.apply_compaction')).toBeGreaterThanOrEqual(1);
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: '[wire]', event: 'full_compaction.begin' }),
        expect.objectContaining({ type: '[rpc]', event: 'compaction.started' }),
        expect.objectContaining({ type: '[wire]', event: 'full_compaction.complete' }),
        expect.objectContaining({ type: '[rpc]', event: 'compaction.completed' }),
      ]),
    );
    type WireCompleteEvent = {
      type: '[wire]';
      event: 'full_compaction.complete';
      args: Record<string, unknown>;
    };
    const completeEvent = events.find((event): event is WireCompleteEvent => {
      if (event === null || typeof event !== 'object') return false;
      const candidate = event as { type?: unknown; event?: unknown };
      return candidate.type === '[wire]' && candidate.event === 'full_compaction.complete';
    });
    expect(completeEvent?.args).toEqual({ agentId: 'main', time: '<time>' });
    expect(lastModelInput(model())).toMatchInlineSnapshot(`
      system: <system-prompt>
      tools: Agent, AgentSwarm, CronCreate, CronDelete, CronList, ExitPlanMode
      messages:
        user: text "old user one"
        assistant: text "old assistant one"
        user: text "old user two"
        assistant: text "old assistant two"
        user: text "recent user three"
        user: text <compaction-instruction>
    `);
    expect(ctx.compactHistory()).toEqual([
      { role: 'user', text: 'old user one' },
      { role: 'user', text: 'old user two' },
      { role: 'user', text: 'recent user three' },
      {
        role: 'user',
        text: expect.stringContaining('Compacted summary.'),
      },
      { role: 'assistant', text: 'recent assistant three' },
      { role: 'user', text: buildCompactionContinuationText() },
    ]);
    expect(ctx.context.messages().at(-3)?.content[0]).toMatchObject({
      type: 'text',
      text: expect.stringContaining(POST_COMPACT_PRESERVED_TAIL_NOTE),
    });
    expect(ctx.context.messages().at(-2)).toMatchObject({
      role: 'assistant',
    });
    expect(ctx.tokenCounting.get().measured).toBe(0);
    expect(ctx.context.messages().at(-1)).toMatchObject({
      role: 'user',
      attributes: expect.objectContaining({
        origin: { kind: 'injection', variant: 'compaction_continuation' },
      }),
    });
    expect(events).toContainEqual(expect.objectContaining({
      event: 'usage.record',
      args: expect.objectContaining({
        usageScope: 'session',
        usage: expect.objectContaining({ inputOther: 1215, output: 8 }),
      }),
    }));
    expect(records).toContainEqual({
      event: 'compaction_finished',
      properties: expect.objectContaining({
        agent_id: 'main',
        source: 'manual',
        tokens_before: expect.any(Number),
        tokens_after: expect.any(Number),
        duration_ms: expect.any(Number),
        compacted_count: 5,
        retry_count: 0,
        thinking_effort: 'off',
        input_tokens: 1215,
        output_tokens: 8,
        input_cache_read: 0,
        input_cache_creation: 0,
      }),
    });
    await ctx.expectResumeMatches();
  });

  async function runLookupExchangeCompaction(options: { readonly withPriorTurn: boolean }) {
    const ctx = await openTestAgent(
      {
        model: model(),
        initialConfig: { loopControl: { compactionTriggerRatio: 0.4, reservedContextSize: 0 } },
      },
      permissionModeServices('yolo'),
    );
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: { ...CATALOGUED_MODEL_CAPABILITIES, maxContextSize: 200_000 },
    });
    const models = (ctx as unknown as MutableKimiConfig).kimiConfig.models;
    models![CATALOGUED_PROVIDER.model] = { ...models![CATALOGUED_PROVIDER.model]!, maxOutputSize: 180_000 };
    ctx.notifyModelConfigChanged();
    ctx.get(IAgentToolRegistryService).register(stubNativeTool<{ query: string }>({
      name: 'Lookup',
      description: 'Look up a short test value.',
      parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
      execute: ({ args }) => ({ output: `lookup-result-${args.query}` }),
    }));
    let history: readonly Message[] = [];
    const capture = ctx.get(IAgentFullCompactionService).onWillCompact(() => {
      history = ctx.context.messages();
    });
    try {
      if (options.withPriorTurn) {
        model().script(say('first reply'));
        await ctx.rpc.prompt({ input: [{ type: 'text', text: 'first question' }] });
        await ctx.untilTurnEnd();
      }
      model().script(
        withUsage(
          { input: 84_800, output: 200 },
          batch(
            call('Lookup', { query: 'one' }, { id: 'call_one' }),
            call('Lookup', { query: 'two' }, { id: 'call_two' }),
          ),
        ),
        say('Recovered after tool exchange compaction.'),
      );
      model().lane('compaction').script(say('Closed tool exchange summary.'));
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'run both lookups' }] });
      const events = await ctx.untilTurnEnd();

      const anchor = history.findLast((message) => message.role === 'assistant')!;
      const toolResults = history.slice(history.indexOf(anchor) + 1);
      const [compactionCall] = model().requests('compaction');
      const retryRequest = model().requests('main').at(-1)!;
      expect(toolResults.map((message) => message.role)).toEqual(['tool', 'tool']);
      expect(maxCompletionTokens(compactionCall)).toBe(180_000);
      expect(events).toContainEqual(
        expect.objectContaining({
          event: 'compaction.completed',
          args: expect.objectContaining({
            result: expect.objectContaining({ compactedCount: options.withPriorTurn ? 3 : 4, tokensBefore: 85_000 }),
          }),
        }),
      );
      await ctx.expectResumeMatches();
      return { compactionCall: compactionCall!, retryRequest };
    } finally {
      capture.dispose();
    }
  }

  it('preserves the latest closed tool exchange verbatim after the summary on a multi-step history', async () => {
    const { compactionCall, retryRequest } = await runLookupExchangeCompaction({ withPriorTurn: true });

    expect(compactionCall.view.messages.map((message) => message.role)).toEqual(['user', 'assistant', 'user', 'user']);
    expect(sentTexts(compactionCall).some((text) => text.includes('lookup-result'))).toBe(false);
    expect(retryRequest.view.messages.map((message) => message.role)).toEqual([
      'user',
      'user',
      'user',
      'assistant',
      'tool',
      'tool',
      'user',
    ]);
    expect(sentTexts(retryRequest).some((text) => text.includes('Closed tool exchange summary.'))).toBe(true);
    expect(sentTexts(retryRequest).some((text) => text.includes(POST_COMPACT_PRESERVED_TAIL_NOTE))).toBe(true);
    expect(sentTexts(retryRequest).some((text) => text.includes('lookup-result-one'))).toBe(true);
    expect(sentTexts(retryRequest).some((text) => text.includes('lookup-result-two'))).toBe(true);
  });

  it('stubs the latest assistant tool results in the summary request and compacts through the closed exchange when no earlier step exists', async () => {
    const { compactionCall, retryRequest } = await runLookupExchangeCompaction({ withPriorTurn: false });

    expect(compactionCall.view.messages.map((message) => message.role)).toEqual(['user', 'assistant', 'tool', 'tool', 'user']);
    const summaryToolTexts = compactionCall.view.messages
      .filter((message) => message.role === 'tool')
      .flatMap((message) => message.parts.map((part) => (part.type === 'text' ? part.text : '')));
    expect(summaryToolTexts).toEqual([COMPACTION_TOOL_RESULT_STUB, COMPACTION_TOOL_RESULT_STUB]);
    expect(sentTexts(compactionCall).some((text) => text.includes('lookup-result'))).toBe(false);
    expect(retryRequest.view.messages.map((message) => message.role)).toEqual(['user', 'user', 'user']);
    expect(sentTexts(retryRequest).some((text) => text.includes('Closed tool exchange summary.'))).toBe(true);
  });

  it('recovers from main-request overflow caused by large concurrent tool results without squeezing the summary budget', async () => {
    const maxContextTokens = 262_144;
    const largeToolOutput = `LARGE-TOOL-PAYLOAD-${'x'.repeat(40_000)}`;
    const ctx = await openTestAgent({ model: model() }, permissionModeServices('yolo'));
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: { ...CATALOGUED_MODEL_CAPABILITIES, maxContextSize: maxContextTokens },
    });
    const readBigTool = stubNativeTool<{ path: string }>({
      name: 'ReadBig',
      description: 'Read a large test payload.',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string' } },
        required: ['path'],
        additionalProperties: false,
      },
      execute: () => ({ output: largeToolOutput }),
    });
    ctx.get(IAgentToolRegistryService).register(readBigTool);

    model().script(
      withUsage({ input: 60_000, output: 100 }, say('first reply')),
      withUsage(
        { input: 199_800, output: 200 },
        batch(
          call('ReadBig', { path: 'a.txt' }, { id: 'call_a' }),
          call('ReadBig', { path: 'b.txt' }, { id: 'call_b' }),
        ),
      ),
      httpError(400, { message: 'Context length exceeded', requestId: 'req-large-tools-main' }),
      say('Recovered after large tool overflow.'),
    );
    model().lane('compaction').script(say('Summary without large tool payloads.'));

    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'first question' }] });
    await ctx.untilTurnEnd();
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'read both large files' }] });
    const events = await ctx.untilTurnEnd();

    const compactions = model().requests('compaction');
    expect(compactions).toHaveLength(1);
    const summaryRequest = compactions[0]!;
    expect(summaryRequest.view.messages.map((message) => message.role)).toEqual([
      'user',
      'assistant',
      'user',
      'user',
    ]);
    expect(sentTexts(summaryRequest).some((text) => text.includes('LARGE-TOOL-PAYLOAD-'))).toBe(false);
    expect(maxCompletionTokens(summaryRequest)).toBeGreaterThan(32_000);
    expect(events).toContainEqual(
      expect.objectContaining({
        event: 'compaction.completed',
        args: expect.objectContaining({
          result: expect.objectContaining({ compactedCount: 3, tokensBefore: 200_000 }),
        }),
      }),
    );
    const lastMain = model().requests('main').at(-1)!;
    expect(sentTexts(lastMain).some((text) => text.includes('Summary without large tool payloads.'))).toBe(true);
    expect(sentTexts(lastMain).some((text) => text.includes('LARGE-TOOL-PAYLOAD-'))).toBe(true);
    const lastAssistant = ctx.context.messages().findLast((message) => message.role === 'assistant');
    expect(lastAssistant?.content.map((part) => (part.type === 'text' ? part.text : '')).join('')).toBe('Recovered after large tool overflow.');
    await ctx.expectResumeMatches();
  });

  it('recovers from a near-window length-truncated thinking-only main response without blind retries', async () => {
    const maxContextTokens = 262_144;
    const largeToolOutput = `LARGE-TOOL-PAYLOAD-${'x'.repeat(40_000)}`;
    const ctx = await openTestAgent({ model: model() }, permissionModeServices('yolo'));
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: { ...CATALOGUED_MODEL_CAPABILITIES, maxContextSize: maxContextTokens },
    });
    const readBigTool = stubNativeTool<{ path: string }>({
      name: 'ReadBig',
      description: 'Read a large test payload.',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string' } },
        required: ['path'],
        additionalProperties: false,
      },
      execute: () => ({ output: largeToolOutput }),
    });
    ctx.get(IAgentToolRegistryService).register(readBigTool);

    model().script(
      withUsage({ input: 60_000, output: 100 }, say('first reply')),
      withUsage(
        { input: 199_800, output: 200 },
        batch(
          call('ReadBig', { path: 'a.txt' }, { id: 'call_a' }),
          call('ReadBig', { path: 'b.txt' }, { id: 'call_b' }),
        ),
      ),
      withUsage(
        { input: 261_958, output: 185 },
        finishWith({ raw: 'length' }, think('squeezed reasoning')),
      ),
      say('Recovered after near-window length truncation.'),
    );
    model().expectCacheBreak('compaction summarizes the prefix and keeps the large trailing tool step after the main response stops at the window limit', { at: 'history' });
    model().lane('compaction').script(say('Summary without large tool payloads.'));

    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'first question' }] });
    await ctx.untilTurnEnd();
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'read both large files' }] });
    const events = await ctx.untilTurnEnd();

    expect(model().requests('main')).toHaveLength(4);
    const compactions = model().requests('compaction');
    expect(compactions).toHaveLength(1);
    const summaryRequest = compactions[0]!;
    expect(sentTexts(summaryRequest).some((text) => text.includes('LARGE-TOOL-PAYLOAD-'))).toBe(false);
    expect(summaryRequest.view.messages.some((message) => message.role === 'tool')).toBe(false);
    expect(maxCompletionTokens(summaryRequest)).toBeGreaterThan(1);
    expect(events).toContainEqual(
      expect.objectContaining({
        event: 'compaction.completed',
        args: expect.objectContaining({
          result: expect.objectContaining({ compactedCount: 3, tokensBefore: 200_000 }),
        }),
      }),
    );
    const lastMain = model().requests('main').at(-1)!;
    expect(sentTexts(lastMain).some((text) => text.includes('Summary without large tool payloads.'))).toBe(true);
    expect(sentTexts(lastMain).some((text) => text.includes('LARGE-TOOL-PAYLOAD-'))).toBe(true);
    const lastAssistant = ctx.context.messages().findLast((message) => message.role === 'assistant');
    expect(lastAssistant?.content.map((part) => (part.type === 'text' ? part.text : '')).join('')).toBe('Recovered after near-window length truncation.');
    await ctx.expectResumeMatches();
  });

  it('drops to K = 0 on a second overflow compaction when no earlier assistant remains in the prefix', async () => {
    const ctx = await openTestAgent({ model: model() }, permissionModeServices('yolo'));
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: { ...CATALOGUED_MODEL_CAPABILITIES, maxContextSize: 262_144 },
    });
    ctx.get(IAgentToolRegistryService).register(stubNativeTool<{ path: string }>({
      name: 'LookupSmall',
      description: 'Read a moderate test payload.',
      parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
      execute: ({ args }) => ({ output: `moderate-payload-${args.path}` }),
    }));

    model().script(
      withUsage({ input: 60_000, output: 100 }, say('first reply')),
      withUsage({ input: 199_800, output: 200 }, call('LookupSmall', { path: 'a.txt' }, { id: 'call_mod_a' })),
      httpError(400, { message: 'Context length exceeded', requestId: 'req-overflow-1' }),
      httpError(400, { message: 'Context length exceeded', requestId: 'req-overflow-2' }),
      say('Recovered after second overflow compaction.'),
    );
    model().lane('compaction').script(
      say('First overflow summary preserving latest step.'),
      say('Second overflow summary compacting through latest step.'),
    );

    const observedOverflowCounts: number[] = [];
    const sub = ctx.get(IAgentFullCompactionService).onWillCompact(() => {
      observedOverflowCounts.push(
        ctx.get(IAgentStateService).get(fullCompactionConsecutiveOverflowCompactionsKey),
      );
    });
    try {
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'first question' }] });
      await ctx.untilTurnEnd();
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'read moderate file' }] });
      await ctx.untilTurnEnd();
    } finally {
      sub.dispose();
    }

    expect(observedOverflowCounts).toEqual([1, 2]);
    expect(ctx.get(IAgentStateService).get(fullCompactionConsecutiveOverflowCompactionsKey)).toBe(0);
    const compactions = model().requests('compaction');
    expect(compactions).toHaveLength(2);
    expect(compactions[0]!.view.messages.some((message) => message.role === 'tool')).toBe(false);
    expect(sentTexts(model().requests('main')[3]!).some((text) => text.includes('moderate-payload-a.txt'))).toBe(true);
    expect(
      compactions[1]!.view.messages.filter((message) => message.role === 'tool').map((message) => message.text),
    ).toEqual([COMPACTION_TOOL_RESULT_STUB]);
    expect(sentTexts(compactions[1]!).some((text) => text.includes('moderate-payload-a.txt'))).toBe(false);
    const finalMain = sentTexts(model().requests('main').at(-1)!);
    expect(finalMain.some((text) => text.includes('Second overflow summary compacting through latest step.'))).toBe(true);
    expect(finalMain.some((text) => text.includes('moderate-payload-a.txt'))).toBe(false);
    await ctx.expectResumeMatches();
  });

  it('keeps a length-truncated thinking-only response as empty_response when the window still has 1000 tokens left', async () => {
    const maxContextTokens = 262_144;
    const ctx = await openTestAgent({
      model: model(),
      initialConfig: { providers: {}, loopControl: { maxAttemptsPerStep: 1 } },
    });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: { ...CATALOGUED_MODEL_CAPABILITIES, maxContextSize: maxContextTokens },
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    model().script(
      withUsage(
        { input: 261_100, output: 44 },
        finishWith({ raw: 'length' }, think('reasoning within the remaining window')),
      ),
    );

    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'continue' }] });
    await ctx.untilTurnEnd();

    expect(model().requests('main')).toHaveLength(1);
    expect(model().requests('compaction')).toHaveLength(0);
  });

  it('shrinks and compacts a single-turn history after the provider rejects the first summary attempt', async () => {
    const ctx = await openTestAgent({ model: model() });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    model().script(withUsage({ input: 2_000, output: 20 }, say('old assistant one')));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'old user one' }] });
    await ctx.untilTurnEnd();
    model().expectCacheBreak('the provider rejected the compaction as too long, and the retry leaves out the oldest message', { at: 'history' });
    model().lane('compaction').script(
      httpError(400, { message: 'Context length exceeded', requestId: 'req-single-turn-shrink' }),
      say('Single-turn shrunk summary.'),
    );
    const completed = ctx.once('compaction.completed');

    await ctx.rpc.beginCompaction({});
    await completed;

    const requests = model().requests('compaction');
    expect(requests.map((request) => request.view.messages.map((message) => message.role))).toEqual([
      ['user', 'assistant', 'user'],
      ['assistant', 'user'],
    ]);
    expect(ctx.allEvents).toContainEqual(
      expect.objectContaining({
        event: 'compaction.completed',
        args: expect.objectContaining({
          result: expect.objectContaining({ compactedCount: 2, droppedCount: 1 }),
        }),
      }),
    );
    expect(ctx.compactHistory()).toEqual([
      { role: 'user', text: 'old user one' },
      { role: 'user', text: `${COMPACTION_SUMMARY_PREFIX}\nSingle-turn shrunk summary.` },
      { role: 'user', text: buildCompactionContinuationText() },
    ]);
    await ctx.expectResumeMatches();
  });

  it('keeps the first user message verbatim across compactions and omits oversized later ones whole', async () => {
    const firstPrompt = `First user prompt start ${'a'.repeat(40_000)} first-user-prompt-end-sentinel`;
    const middlePrompt = `Middle user prompt start ${'b'.repeat(80_000)} middle-user-prompt-end-sentinel`;
    const recentPrompt = 'Recent user prompt verbatim.';
    const ctx = await openTestAgent({ model: model() });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
      tools: SNAPSHOT_VISIBLE_TOOLS,
    });
    ctx.appendExchange(1, firstPrompt, 'first reply', 12_000);
    ctx.appendExchange(2, middlePrompt, 'middle reply', 32_000);
    ctx.appendExchange(3, recentPrompt, 'recent reply', 33_000);

    const compacted = ctx.once('full_compaction.complete');
    const completed = ctx.once('compaction.completed');
    model().lane('compaction').script(say('Summary covering the first and middle prompts.'));
    await ctx.rpc.beginCompaction({});
    await compacted;
    await completed;

    model().script(say('Answer after compaction.'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Continue after compaction.' }] });
    await ctx.untilTurnEnd();

    const [compactionRequest, followUpRequest] = model().requests();
    expect(sentTexts(compactionRequest)).toEqual(
      expect.arrayContaining([firstPrompt, middlePrompt, recentPrompt]),
    );

    const followUpTexts = sentTexts(followUpRequest);
    expect(followUpTexts[0]).toBe(firstPrompt);
    expect(followUpTexts).not.toContain(middlePrompt);
    expect(
      followUpTexts.some(
        (text) => text.includes('middle-user-prompt-end-sentinel') && text !== middlePrompt,
      ),
    ).toBe(false);
    expect(followUpTexts).toContain(recentPrompt);
    expect(followUpTexts).toContain('Continue after compaction.');
    expect(
      followUpTexts.some((text) => text.includes('Summary covering the first and middle prompts.')),
    ).toBe(true);

    const compactedAgain = ctx.once('full_compaction.complete');
    const completedAgain = ctx.once('compaction.completed');
    model().lane('compaction').script(say('Second summary.'));
    await ctx.rpc.beginCompaction({});
    await compactedAgain;
    await completedAgain;

    model().script(say('Answer after second compaction.'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Continue again.' }] });
    await ctx.untilTurnEnd();

    expect(sentTexts(model().requests().at(-1))[0]).toBe(firstPrompt);
    await ctx.expectResumeMatches();
  });

  it('holds the loop quiescence lease for the full manual compaction', async () => {
    const ctx = await openTestAgent({ model: model() });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 80);
    let release!: () => void;
    const canCompact = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started!: () => void;
    const compactionStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const hook = ctx.get(IAgentFullCompactionService).onWillCompact(async () => {
      started();
      await canCompact;
    });
    model().lane('compaction').script(say('Compacted summary.'));

    await ctx.restorePersisted();
    ctx.context.flushReminders();
    expect(ctx.get(IAgentFullCompactionService).begin({ source: 'manual' })).toBe(true);
    await compactionStarted;
    expect(ctx.get(IAgentLoopService).loop.tryAcquireHold('quiescence')).toBeUndefined();

    release();
    await ctx.get(IAgentFullCompactionService).compacting?.promise;
    const lease = ctx.get(IAgentLoopService).loop.tryAcquireHold('quiescence');
    expect(lease).toBeDefined();
    lease?.dispose();
    hook.dispose();
  });

  it('keeps the active profile system prompt frozen after compaction without resetting active tools', async () => {
    const homeDir = mkdtempSync(join(tmpdir(), 'kimi-compact-refresh-home-'));
    const workDir = mkdtempSync(join(tmpdir(), 'kimi-compact-refresh-work-'));
    try {
      writeFileSync(join(workDir, 'AGENTS.md'), 'old project instructions', 'utf-8');
      const ctx = await openTestAgent(
        { model: model() },
        execEnvServices({ hostFs: new HostFileSystem() }),
        hostEnvironmentServices(homeDir, hostPathClass),
        { autoConfigure: false, cwd: workDir },
      );
      ctx.configureRuntimeModel(CATALOGUED_PROVIDER, CATALOGUED_MODEL_CAPABILITIES);
      const profile = ctx.get(IAgentLoopService);
      await profile.applyProfile(EXACT_COMPACTION_PROFILE);
      profile.update({ activeToolNames: ['Read'] });

      const before = profile.data().systemPrompt;
      expect(before).toBe(exactCompactionPrompt(workDir));

      writeFileSync(join(workDir, 'AGENTS.md'), 'new project instructions', 'utf-8');
      ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
      ctx.appendExchange(2, 'recent user two', 'recent assistant two', 80);
      const completed = ctx.once('compaction.completed');

      model().lane('compaction').script(say('Compacted summary.'));
      await ctx.rpc.beginCompaction({});
      await completed;

      expect(profile.data().systemPrompt).toBe(before);
      expect(profile.getActiveToolNames()).toEqual(['Read']);
    } finally {
      rmSync(homeDir, { recursive: true, force: true });
      rmSync(workDir, { recursive: true, force: true });
    }
  });

  it('rejects a manual compaction while a turn is active', async () => {
    const ctx = await openTestAgent({ model: model() }, execEnvServices({ processRunner: createCommandRunner('should-not-run') }));
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
      tools: ['Bash'],
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    model().script(
      reply(say('I will wait for approval.'), call('Bash', { command: 'printf should-not-run', timeout: 60 }, { id: 'call_bash' })),
    );

    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Start the active turn' }] });
    const approval = await ctx.takeApprovalRequest();
    expect(ctx.get(IAgentLoopService).snapshot().activeTurnId).toBeDefined();

    await expect(ctx.rpc.beginCompaction({})).rejects.toMatchObject({
      code: 'compaction.unable',
      message: 'Cannot compact while a turn is active. Wait for it to finish, then retry.',
    });
    const events = ctx.newEvents();
    expect(eventIndex(events, 'full_compaction.begin')).toBe(-1);
    expect(eventIndex(events, 'compaction.started')).toBe(-1);
    expect(ctx.get(IAgentFullCompactionService).compacting).toBeNull();
    expect(model().requests()).toHaveLength(1);

    model().script(say('Turn done.'));
    approval.respond({ decision: 'rejected', selectedLabel: 'reject' });
    await ctx.untilTurnEnd();
    expect(ctx.get(IAgentLoopService).snapshot().activeTurnId).toBeUndefined();
  });

  it('projects the compacted prefix before sending the summary request', async () => {
    const ctx = await openTestAgent({ model: model() });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
      tools: SNAPSHOT_VISIBLE_TOOLS,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    await ctx.dispatch({
      type: 'context.append_message',
      message: { role: 'assistant', content: [], toolCalls: [] },
    });
    ctx.appendExchange(3, 'old user two', 'old assistant two', 40);
    const compacted = new Promise<void>((resolve) => {
      ctx.emitter.once('full_compaction.complete', () => {
        resolve();
      });
    });

    model().lane('compaction').script(say('Compacted summary.'));
    await ctx.rpc.beginCompaction({ instruction: 'Keep the important test facts.' });
    await compacted;

    const [compactionCall] = model().requests();
    expect(compactionCall?.view.messages.map((message) => message.role)).toEqual([
      'user',
      'assistant',
      'user',
      'user',
    ]);
    expect(
      compactionCall?.view.messages.some(
        (message) =>
          message.role === 'assistant' &&
          message.parts.length === 0 &&
          message.reasoning === undefined &&
          message.calls.length === 0,
      ),
    ).toBe(false);
  });

  it('force-refreshes OAuth credentials on compaction 401 and treats replay 401 as provider auth error', async () => {
    const tokenCalls: Array<boolean | undefined> = [];
    const oauthOptions = oauthTestAgentOptions(async (options) => {
      tokenCalls.push(options?.force);
      return options?.force === true ? 'forced-refresh-token' : 'fresh-token';
    });
    const unauthorized = httpError(401, {
      message: 'Unauthorized',
      requestId: 'req-compact-401',
      body: { error: { code: 401, message: 'Unauthorized', requestId: 'req-compact-401' } },
    });
    model().script(unauthorized, unauthorized, say('Recovered compacted summary.'));
    const ctx = await openTestAgent({ model: model() }, oauthOptions.services, {
      initialConfig: oauthOptions.initialConfig,
    });
    ctx.configure();
    await ctx.rpc.setModel({ model: 'kimi-code' });
    ctx.newEvents();
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 80);
    const outcome = ctx.onceAny(['full_compaction.complete', 'error']);

    await ctx.rpc.beginCompaction({});

    expect(await outcome).toBe('error');
    expect(ctx.newEvents()).toContainEqual(
      expect.objectContaining({
        event: 'error',
        args: expect.objectContaining({
          code: 'provider.auth_error',
          details: expect.objectContaining({
            statusCode: 401,
            requestId: 'req-compact-401',
          }),
        }),
      }),
    );
    expect(model().requests().map((request) => request.headers['x-goog-api-key'])).toEqual(['fresh-token', 'forced-refresh-token']);
    expect(tokenCalls.filter((force) => force === true)).toHaveLength(1);
    expect(ctx.compactHistory()).toEqual([
      { role: 'user', text: 'old user one' },
      { role: 'assistant', text: 'old assistant one' },
      { role: 'user', text: 'recent user two' },
      { role: 'assistant', text: 'recent assistant two' },
    ]);

    const retryOutcome = ctx.onceAny(['full_compaction.complete', 'error']);
    const completed = ctx.once('compaction.completed');

    await ctx.rpc.beginCompaction({});

    expect(await retryOutcome).toBe('full_compaction.complete');
    await completed;
    expect(model().requests().map((request) => request.headers['x-goog-api-key'])).toEqual(['fresh-token', 'forced-refresh-token', 'fresh-token']);
    expect(tokenCalls.filter((force) => force === true)).toHaveLength(1);
    expect(ctx.compactHistory()).toEqual([
      { role: 'user', text: 'old user one' },
      { role: 'user', text: 'recent user two' },
      {
        role: 'user',
        text: expect.stringContaining('Recovered compacted summary.'),
      },
      { role: 'assistant', text: 'recent assistant two' },
      { role: 'user', text: buildCompactionContinuationText() },
    ]);
    await ctx.expectResumeMatches();
  });

  it('fires PreCompact and PostCompact hooks from the compaction module', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kimi-compact-hooks-'));
    const hookLog = join(dir, 'hooks.jsonl');
    const hookCommand = hookPayloadLoggerCommand(hookLog);
    const ctx = await openTestAgent({
      model: model(),
      hookEngine: makeHookRunner(
        [
          { event: 'PreCompact', matcher: 'auto', command: hookCommand, timeout: 5 },
          { event: 'PostCompact', matcher: 'auto', command: hookCommand, timeout: 5 },
        ],
        { cwd: dir },
      ),
      cwd: dir,
    });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
      tools: SNAPSHOT_VISIBLE_TOOLS,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendExchange(2, 'old user two', 'old assistant two', 40);
    ctx.appendExchange(3, 'recent user three', 'recent assistant three', 120);
    const compacted = ctx.once('full_compaction.complete');

    model().lane('compaction').script(say('Compacted summary.'));
    await ctx.restorePersisted();
    ctx.context.flushReminders();
    ctx.get(IAgentFullCompactionService).begin({ source: 'auto', instruction: undefined });
    await compacted;
    await vi.waitFor(() => {
      expect(readHookPayloads(hookLog).map((payload) => payload['hook_event_name'])).toEqual([
        'PreCompact',
        'PostCompact',
      ]);
    });

    const [pre, post] = readHookPayloads(hookLog);
    expect(pre).toMatchObject({
      hook_event_name: 'PreCompact',
      session_id: 'test-session',
      cwd: dir,
      trigger: 'auto',
      token_count: expect.any(Number),
    });
    expect(post).toMatchObject({
      hook_event_name: 'PostCompact',
      session_id: 'test-session',
      cwd: dir,
      trigger: 'auto',
      estimated_token_count: ctx.tokenCounting.statusSize(),
    });
  });

  it('cancels while waiting for a PreCompact hook', async () => {
    let preCompactSignal: AbortSignal | undefined;
    const trigger = vi.fn(
      async (_event: string, args?: { signal?: AbortSignal }) => {
        preCompactSignal = args?.signal;
        await new Promise<void>((resolve) => {
          args?.signal?.addEventListener(
            'abort',
            () => {
              resolve();
            },
            { once: true },
          );
        });
        return [];
      },
    );
    const ctx = await openTestAgent({ model: model(), hookEngine: { trigger } as unknown as IExternalHooksRunnerService });

    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
      tools: SNAPSHOT_VISIBLE_TOOLS,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 80);

    void ctx.rpc.beginCompaction({ instruction: undefined });
    await vi.waitFor(() => {
      expect(preCompactSignal).toBeInstanceOf(AbortSignal);
    });
    const canceled = ctx.once('compaction.cancelled');
    void ctx.rpc.cancelCompaction({});
    await canceled;

    expect(trigger).toHaveBeenCalledWith(
      'PreCompact',
      expect.objectContaining({
        matcherValue: 'manual',
        inputData: expect.objectContaining({ trigger: 'manual' }),
      }),
    );
    expect(preCompactSignal?.aborted).toBe(true);
    expect(model().requests()).toHaveLength(0);
  });

  it('reports compaction retry_count after a retryable generation failure recovers', async () => {
    const records: TelemetryRecord[] = [];
    model().lane('compaction').script(
      networkError(),
      { ...say('Recovered compacted summary.'), headers: { 'x-trace-id': 'trace-compact-1' } },
    );
    const ctx = await openTestAgent({ model: model(), telemetry: recordingTelemetry(records) });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 80);
    const compacted = ctx.once('full_compaction.complete');
    const completed = ctx.once('compaction.completed');

    await ctx.rpc.beginCompaction({});
    await compacted;
    await completed;

    expect(model().requests().length).toBe(2);
    expect(records).toContainEqual({
      event: 'compaction_finished',
      properties: expect.objectContaining({
        source: 'manual',
        tokens_before: expect.any(Number),
        retry_count: 1,
        request_id: 'trace-compact-1',
      }),
    });
    await ctx.expectResumeMatches();
  });

  it('retries any compaction request error indefinitely when KIMI_CODE_INFINITE_RETRY is set', async () => {
    vi.stubEnv('KIMI_CODE_INFINITE_RETRY', '1');
    model().lane('compaction').script(
      httpError(400, { message: 'endpoint broken', retryAfterMs: 1 }),
      httpError(404, { message: 'model not found', retryAfterMs: 1 }),
      say('Recovered compacted summary.'),
    );
    const ctx = await openTestAgent({ model: model() });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 80);
    const compacted = ctx.once('full_compaction.complete');
    const completed = ctx.once('compaction.completed');

    await ctx.rpc.beginCompaction({});
    await compacted;
    await completed;

    expect(model().requests().length).toBe(3);
    await ctx.expectResumeMatches();
  });

  it('discards the previous correction and allows one fresh correction after shrinking history', async () => {
    const ctx = await openTestAgent({ model: model() });
    ctx.configure({ provider: CATALOGUED_PROVIDER, modelCapabilities: CATALOGUED_MODEL_CAPABILITIES });
    ctx.appendExchange(1, 'old user', 'old assistant', 20);
    ctx.appendExchange(2, 'recent user', 'recent assistant', 80);
    model().lane('compaction').script(
      say('<summary> </summary>'),
      httpError(400, { message: 'Context length exceeded' }),
      say('<summary> </summary>'),
      say('<summary>Recovered.</summary>'),
    );

    const completed = ctx.once('compaction.completed');
    await ctx.rpc.beginCompaction({});
    await completed;

    const requests = model().requests('compaction');
    expect(requests).toHaveLength(4);
    const correction = 'did not contain a valid <summary>';
    expect(requests.map(request => sentTexts(request).filter(text => text.includes(correction)).length))
      .toEqual([0, 1, 0, 1]);
    await ctx.expectResumeMatches();
  });

  it('lets context overflow reach compaction shrink instead of retrying when KIMI_CODE_INFINITE_RETRY is set', async () => {
    vi.stubEnv('KIMI_CODE_INFINITE_RETRY', '1');
    model().lane('compaction').script(httpError(400, { message: 'context length exceeded' }), say('Recovered compacted summary.'));
    const ctx = await openTestAgent({ model: model() });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 80);
    const compacted = ctx.once('full_compaction.complete');
    const completed = ctx.once('compaction.completed');

    await ctx.rpc.beginCompaction({});
    await compacted;
    await completed;

    expect(model().requests().length).toBe(2);
    await ctx.expectResumeMatches();
  });

  it('recovers from an image-format rejection with a media-stripped resend', async () => {
    model().lane('compaction').script(
      httpError(400, { message: 'unsupported image format: image/avif' }),
      say('Recovered compacted summary.'),
    );
    const ctx = await openTestAgent({ model: model() });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendRichToolExchange();
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 80);
    const compacted = ctx.once('full_compaction.complete');
    const completed = ctx.once('compaction.completed');

    await ctx.rpc.beginCompaction({});
    await compacted;
    await completed;

    expect(model().requests().length).toBe(2);
    expect(countRequestMedia(model().request(0))).toBeGreaterThan(0);
    expect(countRequestMedia(model().request(1))).toBe(0);
    await ctx.expectResumeMatches();
  });

  it('recovers from a request-body 413 with a media-degraded resend', async () => {
    model().lane('compaction').script(httpError(413, { message: 'Request Entity Too Large' }), say('Recovered compacted summary.'));
    const ctx = await openTestAgent({ model: model() });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendRichToolExchange();
    ctx.appendRichToolExchange();
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 80);
    const compacted = ctx.once('full_compaction.complete');
    const completed = ctx.once('compaction.completed');

    await ctx.rpc.beginCompaction({});
    await compacted;
    await completed;

    expect(model().requests().length).toBe(2);
    expect(countRequestMedia(model().request(0))).toBeGreaterThan(2);
    expect(countRequestMedia(model().request(1))).toBeLessThanOrEqual(2);
    await ctx.expectResumeMatches();
  });

  it('retries compaction responses with empty summaries on the same history before applying context', async () => {
    vi.useFakeTimers();
    model().lane('compaction').script(held('first-response', say('')), say('   \n'), say('Recovered compacted summary.'));
    const ctx = await openTestAgent({ model: model() });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 80);
    const compacted = ctx.once('full_compaction.complete');
    const completed = ctx.once('compaction.completed');

    await ctx.rpc.beginCompaction({});
    await model().hold('first-response').reached();
    model().hold('first-response').release();
    await vi.advanceTimersByTimeAsync(10_000);
    await compacted;
    await completed;

    const inputs = model().requests().map(requestHistorySnapshot);

    expect(model().requests().length).toBe(3);
    expect(inputs[1]).toEqual(inputs[0]);
    expect(inputs[2]).toEqual(inputs[0]);
    expect(ctx.compactHistory()).toEqual([
      { role: 'user', text: 'old user one' },
      { role: 'user', text: 'recent user two' },
      {
        role: 'user',
        text: `${COMPACTION_SUMMARY_PREFIX}\nRecovered compacted summary.\n\n${POST_COMPACT_PRESERVED_TAIL_NOTE}`,
      },
      { role: 'assistant', text: 'recent assistant two' },
      { role: 'user', text: buildCompactionContinuationText() },
    ]);
    expect(
      ctx.allEvents.filter((event) => event.event === 'compaction.completed'),
    ).toEqual([
      expect.objectContaining({
        args: expect.objectContaining({
          result: expect.objectContaining({
            summary: expect.stringContaining('Recovered compacted summary.'),
          }),
        }),
      }),
    ]);
    vi.useRealTimers();
    await ctx.expectResumeMatches();
  });

  it('retries the same history when the model returns only thinking content', async () => {
    vi.useFakeTimers();
    model().lane('compaction').script(
      held('first-response', finishWith(null, withUsage(null, think('Reasoning about the summary but never writing it...')))),
      withUsage(null, say('Recovered compacted summary.')),
    );
    const ctx = await openTestAgent({ model: model() });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 80);
    const compacted = ctx.once('full_compaction.complete');
    const completed = ctx.once('compaction.completed');

    await ctx.rpc.beginCompaction({});
    await model().hold('first-response').reached();
    model().hold('first-response').release();
    await vi.advanceTimersByTimeAsync(10_000);
    await compacted;
    await completed;

    const inputs = model().requests().map(requestHistorySnapshot);

    expect(inputs).toHaveLength(2);
    expect(inputs[1]).toEqual(inputs[0]);
    expect(ctx.compactHistory()).toEqual([
      { role: 'user', text: 'old user one' },
      { role: 'user', text: 'recent user two' },
      {
        role: 'user',
        text: `${COMPACTION_SUMMARY_PREFIX}\nRecovered compacted summary.\n\n${POST_COMPACT_PRESERVED_TAIL_NOTE}`,
      },
      { role: 'assistant', text: 'recent assistant two' },
      { role: 'user', text: buildCompactionContinuationText() },
    ]);
    vi.useRealTimers();
    await ctx.expectResumeMatches();
  });

  it('reduces the compacted prefix and retries when compaction receives plain 413', async () => {
    vi.useFakeTimers();
    model().lane('compaction').script(
      held('first-response', httpError(413, { message: 'Request Entity Too Large', requestId: 'req-compact-plain-413' })),
      say('Recovered compacted summary.'),
    );
    const ctx = await openTestAgent({ model: model() });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: {
        ...CATALOGUED_MODEL_CAPABILITIES,
        maxContextSize: 20_000,
      },
    });
    ctx.appendExchange(1, 'old user one', `old assistant one ${'x'.repeat(45_000)}`, 20);
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 80);
    const compacted = ctx.once('full_compaction.complete');
    const completed = ctx.once('compaction.completed');

    await ctx.rpc.beginCompaction({});
    await model().hold('first-response').reached();
    model().hold('first-response').release();
    await vi.advanceTimersByTimeAsync(10_000);
    await compacted;
    await completed;

    const inputs = model().requests().map(requestHistorySnapshot);

    expect(inputs).toHaveLength(2);
    expect(inputs[1]!.length).toBeLessThan(inputs[0]!.length);
    const compactedHistory = ctx.compactHistory();
    expect(compactedHistory.some((message) => message.text.includes('old assistant one'))).toBe(false);
    expect(compactedHistory.some((message) => message.text.includes('Recovered compacted summary.'))).toBe(true);
    vi.useRealTimers();
    await ctx.expectResumeMatches();
  });

  it('fails after exhausting retries when the model only ever returns thinking content', async () => {
    vi.useFakeTimers();
    const records: TelemetryRecord[] = [];
    const thinkingOnly = finishWith(null, withUsage(null, think('Still only thinking, no summary produced.')));
    model().lane('compaction').script(held('first-response', thinkingOnly), thinkingOnly, thinkingOnly, thinkingOnly, thinkingOnly);
    const ctx = await openTestAgent({ model: model(), telemetry: recordingTelemetry(records) });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 80);
    const failed = ctx.once('error');

    await ctx.rpc.beginCompaction({});
    await model().hold('first-response').reached();
    model().hold('first-response').release();
    await vi.advanceTimersByTimeAsync(60_000);
    await failed;

    const inputs = model().requests().map(requestHistorySnapshot);

    expect(inputs).toHaveLength(5);
    expect(new Set(inputs.map((input) => JSON.stringify(input))).size).toBe(1);
    expect(records).toContainEqual({
      event: 'compaction_failed',
      properties: expect.objectContaining({
        source: 'manual',
        retry_count: 4,
        error_type: 'APIEmptyResponseError',
      }),
    });
    expect(ctx.compactHistory()).toEqual([
      { role: 'user', text: 'old user one' },
      { role: 'assistant', text: 'old assistant one' },
      { role: 'user', text: 'recent user two' },
      { role: 'assistant', text: 'recent assistant two' },
    ]);
  });

  it('fails fast without shrinking when the provider filters the compaction response', async () => {
    model().lane('compaction').script(finishWith('filtered', withUsage(null, think('Filtered while reasoning about the summary.'))));
    const ctx = await openTestAgent({ model: model() });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 80);
    const failed = ctx.once('error');

    await ctx.rpc.beginCompaction({});
    await failed;

    const inputs = model().requests().map(requestHistorySnapshot);

    expect(inputs).toHaveLength(1);
    expect(ctx.compactHistory()).toEqual([
      { role: 'user', text: 'old user one' },
      { role: 'assistant', text: 'old assistant one' },
      { role: 'user', text: 'recent user two' },
      { role: 'assistant', text: 'recent assistant two' },
    ]);
  });

  it('fails the compaction instead of compacting an empty history when overflow shrink drops everything', async () => {
    model().lane('compaction').script(httpError(400, { message: 'Context length exceeded', requestId: 'req-shrink-empty' }));
    const ctx = await openTestAgent({ model: model() });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    ctx.appendExchange(1, 'small user one', `small assistant one ${'X'.repeat(400_000)}`, 20);
    const failed = ctx.once('error');

    await ctx.rpc.beginCompaction({});
    await failed;

    expect(model().requests().length).toBe(1);
    expect(ctx.context.messages()).toHaveLength(2);
  });

  it('waits before retrying compaction generation after a retryable failure', async () => {
    vi.useFakeTimers();
    model().lane('compaction').script(held('first-response', networkError()), say('Recovered compacted summary.'));
    const ctx = await openTestAgent({ model: model() });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 80);
    const compacted = ctx.once('full_compaction.complete');

    await ctx.rpc.beginCompaction({});
    await model().hold('first-response').reached();
    model().hold('first-response').release();
    await vi.advanceTimersByTimeAsync(299);

    expect(model().requests().length).toBe(1);

    await vi.advanceTimersByTimeAsync(10_000);
    await compacted;

    expect(model().requests().length).toBe(2);
    vi.useRealTimers();
    await ctx.expectResumeMatches();
  });

  it('cancels retry backoff without retaining the failed compaction request id', async () => {
    vi.useFakeTimers();
    const records: TelemetryRecord[] = [];
    model().lane('compaction').script(held('first-response', httpError(429, { message: 'rate limited', traceId: 'trace-compact-retry' })));
    const ctx = await openTestAgent({ model: model(), telemetry: recordingTelemetry(records) });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 80);
    const cancelled = ctx.once('compaction.cancelled');

    await ctx.rpc.beginCompaction({});
    await model().hold('first-response').reached();
    model().hold('first-response').release();
    const fullCompaction = ctx.get(IAgentFullCompactionService);
    expect(fullCompaction.compacting?.requestId).toBeUndefined();

    void ctx.rpc.cancelCompaction({});
    await cancelled;
    await vi.advanceTimersByTimeAsync(10_000);

    expect(model().requests().length).toBe(1);
    expect(records).toContainEqual({
      event: 'cancel',
      properties: {
        agent_id: 'main',
        from: 'compacting',
        mode: 'agent',
        model: 'kimi-code',
        protocol: 'openai',
        provider_type: 'kimi',
      },
    });
    vi.useRealTimers();
    await ctx.expectResumeMatches();
  });

  it('cancels the compaction lifecycle when manual compaction generation fails', async () => {
    vi.useFakeTimers();
    const records: TelemetryRecord[] = [];
    model().lane('compaction').script(
      held('first-response', networkError()),
      networkError(),
      networkError(),
      networkError(),
      networkError(),
    );
    const ctx = await openTestAgent({ model: model(), telemetry: recordingTelemetry(records) });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 80);
    const failed = ctx.once('error');

    await ctx.rpc.beginCompaction({});
    await model().hold('first-response').reached();
    model().hold('first-response').release();
    await vi.advanceTimersByTimeAsync(60_000);
    await failed;

    const events = ctx.newEvents();
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: '[wire]', event: 'full_compaction.cancel' }),
        expect.objectContaining({ type: '[rpc]', event: 'compaction.cancelled' }),
        expect.objectContaining({ type: '[rpc]', event: 'error' }),
      ]),
    );
    expect(eventIndex(events, 'compaction.cancelled')).toBeLessThan(eventIndex(events, 'error'));
    expect(events).toContainEqual(
      expect.objectContaining({
        type: '[wire]',
        event: 'full_compaction.cancel',
        args: expect.objectContaining({
          error: expect.objectContaining({
            code: 'compaction.failed',
            message: expect.stringContaining('fetch failed'),
          }),
        }),
      }),
    );
    expect(ctx.compactHistory()).toEqual([
      { role: 'user', text: 'old user one' },
      { role: 'assistant', text: 'old assistant one' },
      { role: 'user', text: 'recent user two' },
      { role: 'assistant', text: 'recent assistant two' },
    ]);
    expect(records).toContainEqual({
      event: 'compaction_failed',
      properties: expect.objectContaining({
        agent_id: 'main',
        source: 'manual',
        tokens_before: expect.any(Number),
        duration_ms: expect.any(Number),
        round: 1,
        retry_count: 4,
        error_type: 'APIConnectionError',
      }),
    });
    expect(
      records.find((record) => record.event === 'compaction_failed')?.properties,
    ).not.toHaveProperty('tokens_after');
    vi.useRealTimers();
    await ctx.expectResumeMatches();
  });

  it('attaches the failed request id to compaction_failed', async () => {
    const records: TelemetryRecord[] = [];
    model().lane('compaction').script(httpError(400, { message: 'Bad request', traceId: 'trace-compact-fail' }));
    const ctx = await openTestAgent({ model: model(), telemetry: recordingTelemetry(records) });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 80);
    const failed = ctx.once('error');

    await ctx.rpc.beginCompaction({});
    await failed;

    expect(records).toContainEqual({
      event: 'compaction_failed',
      properties: expect.objectContaining({
        source: 'manual',
        error_type: 'APIStatusError',
        request_id: 'trace-compact-fail',
      }),
    });
    expect(records).toContainEqual({
      event: 'api_error',
      properties: expect.objectContaining({
        request_kind: 'full_compaction',
        request_id: 'trace-compact-fail',
      }),
    });
    await ctx.expectResumeMatches();
  });

  it('attributes compaction_failed to the in-flight request id on a mid-stream failure', async () => {
    vi.useFakeTimers();
    const records: TelemetryRecord[] = [];
    const brokenSummary = { ...disconnect(say('partial summary')), headers: { 'x-trace-id': 'trace-mid-stream' } };
    model().lane('compaction').script(held('first-response', brokenSummary), brokenSummary, brokenSummary, brokenSummary, brokenSummary);
    const ctx = await openTestAgent({ model: model(), telemetry: recordingTelemetry(records) });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 80);
    ctx.get(ITelemetryService).setContext({ request_id: 'trace-turn-1' });
    const failed = ctx.once('error');

    await ctx.rpc.beginCompaction({});
    await model().hold('first-response').reached();
    model().hold('first-response').release();
    await vi.advanceTimersByTimeAsync(60_000);
    await failed;

    const apiError = records.find((record) => record.event === 'api_error');
    expect(apiError?.properties?.['request_id']).toBe('trace-mid-stream');
    expect(records).toContainEqual({
      event: 'compaction_failed',
      properties: expect.objectContaining({
        source: 'manual',
        request_id: 'trace-mid-stream',
      }),
    });
    expect(ctx.get(ITelemetryService).getContext().request_id).toBe('trace-turn-1');
    vi.useRealTimers();
    await ctx.expectResumeMatches();
  });

  it('fails a blocked turn when auto compaction generation fails', async () => {
    model().lane('compaction').script(httpError(400, { message: 'Bad request' }));
    const ctx = await openTestAgent({ model: model() });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: { ...CATALOGUED_MODEL_CAPABILITIES, maxContextSize: 14 },
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 13);

    const errored = ctx.once('error');
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'x'.repeat(40) }] });
    const events = await ctx.untilTurnEnd();
    await errored;

    expect(model().requests().length).toBe(1);
    expect(events).not.toContainEqual(expect.objectContaining({ event: 'error' }));
    expect(events).toContainEqual(
      expect.objectContaining({
        type: '[wire]',
        event: 'full_compaction.cancel',
        args: expect.not.objectContaining({ error: expect.anything() }),
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        type: '[wire]',
        event: 'turn.ended',
        args: expect.objectContaining({
          turnId: 0,
          reason: 'failed',
          error: expect.objectContaining({
            code: 'compaction.failed',
            message: 'APIStatusError: Bad request',
          }),
        }),
      }),
    );
    const errorEvents = (ctx.newEvents() as readonly { event?: string }[]).filter(
      (entry) => entry.event === 'error',
    );
    expect(errorEvents).toHaveLength(1);
    expect(errorEvents[0]).toMatchObject({
      event: 'error',
      args: expect.objectContaining({
        code: 'compaction.failed',
        message: 'APIStatusError: Bad request',
      }),
    });
    await ctx.expectResumeMatches();
  });

  it('aborts an in-flight compaction when the agent is disposed', async () => {
    model().lane('compaction').script(held('in-flight-compaction', say('Never delivered.')));
    const ctx = await openTestAgent({ model: model() });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 80);

    const pending = ctx.rpc.beginCompaction({}).catch(() => {});
    await model().hold('in-flight-compaction').reached();
    await ctx.dispose();

    expect(model().request(0).state).toBe('aborted');
    await pending;
  });

  it('does not apply a summary that arrives after the compaction was cancelled', async () => {
    model().lane('compaction').script(held('late-summary', withUsage(null, say('Late summary.'))));
    const ctx = await openTestAgent({ model: model() });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 80);

    await ctx.rpc.beginCompaction({});
    await model().hold('late-summary').reached();
    const fullCompaction = ctx.get(IAgentFullCompactionService);
    const task = fullCompaction.compacting;
    expect(task).not.toBeNull();
    fullCompaction.cancel();
    model().hold('late-summary').release();
    await task?.promise.catch(() => undefined);

    expect(countEvents(ctx.newEvents(), 'context.apply_compaction')).toBe(0);
    expect(ctx.compactHistory()).toEqual([
      { role: 'user', text: 'old user one' },
      { role: 'assistant', text: 'old assistant one' },
      { role: 'user', text: 'recent user two' },
      { role: 'assistant', text: 'recent assistant two' },
    ]);
  });

  it('fails a truncated compaction without retrying when the window left room for the summary', async () => {
    model().lane('compaction').script(finishWith('truncated', say('Partial summary.')));
    const ctx = await openTestAgent({ model: model() });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 80);
    const failed = ctx.once('error');

    await ctx.rpc.beginCompaction({});
    await failed;

    expect(model().requests().length).toBe(1);
    expect(ctx.newEvents()).toContainEqual(
      expect.objectContaining({
        event: 'error',
        args: expect.objectContaining({
          code: 'compaction.failed',
          message:
            'CompactionTruncatedError: Compaction response was truncated before producing a complete summary.',
          name: 'Error2',
        }),
      }),
    );
    await ctx.expectResumeMatches();
  });

  it('reports compaction retry_count when retryable generation failures are exhausted', async () => {
    vi.useFakeTimers();
    const records: TelemetryRecord[] = [];
    model().lane('compaction').script(
      held('first-response', networkError()),
      networkError(),
      networkError(),
      networkError(),
      networkError(),
    );
    const ctx = await openTestAgent({ model: model(), telemetry: recordingTelemetry(records) });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 80);
    const failed = ctx.once('error');

    await ctx.rpc.beginCompaction({});
    await model().hold('first-response').reached();
    model().hold('first-response').release();
    await vi.advanceTimersByTimeAsync(60_000);
    await failed;

    expect(model().requests().length).toBe(5);
    expect(records).toContainEqual({
      event: 'compaction_failed',
      properties: expect.objectContaining({
        source: 'manual',
        tokens_before: expect.any(Number),
        duration_ms: expect.any(Number),
        retry_count: 4,
        error_type: 'APIConnectionError',
      }),
    });
    vi.useRealTimers();
    await ctx.expectResumeMatches();
  });

  it('leaves the history intact without resummarizing when the summary and preserved step exceed the window', async () => {
    const ctx = await openTestAgent({ model: model(), initialConfig: { providers: {} } });
    await ctx.restorePersisted();
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: { ...CATALOGUED_MODEL_CAPABILITIES, maxContextSize: 262_144 },
    });
    const latest = `latest reply ${'r'.repeat(280_000)}`;
    ctx.appendExchange(1, 't'.repeat(240_000), 'started', 85_000);
    ctx.appendExchange(2, 'continue', latest, 185_000);
    const before = ctx.context.messages();
    model().lane('compaction').script(say('s'.repeat(240_000)));
    const failed = ctx.once('error');
    await ctx.rpc.beginCompaction({});
    await failed;
    expect(ctx.newEvents()).toContainEqual(expect.objectContaining({
      event: 'error',
      args: expect.objectContaining({ message: expect.stringContaining('exceed the context window') }),
    }));

    const summaries = model().requests('compaction');
    expect(summaries).toHaveLength(1);
    expect(summaries[0]!.texts('assistant')).not.toContain(latest);
    expect(ctx.context.messages()).toEqual(before);
    await ctx.expectResumeMatches();
  });

  it.each([1, 2])('keeps the original history if the summary alone exceeds the window with %i allowed attempts', async (attempts) => {
    const ctx = await openTestAgent({
      model: model(),
      initialConfig: { providers: {}, loopControl: { compactionMaxAttempts: attempts } },
    });
    await ctx.restorePersisted();
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: { ...CATALOGUED_MODEL_CAPABILITIES, maxContextSize: 32_768 },
    });
    ctx.appendExchange(1, 'task', 'started', 20);
    ctx.appendExchange(2, 'continue', 'latest reply', 80);
    const before = ctx.context.messages();
    model().lane('compaction').script(say('s'.repeat(95_000)));
    const failed = ctx.once('error');
    await ctx.rpc.beginCompaction({});
    await failed;
    expect(model().requests('compaction')).toHaveLength(1);
    expect(ctx.context.messages()).toEqual(before);
  });

  it('honors loopControl.compactionMaxAttempts for retryable generation failures', async () => {
    vi.useFakeTimers();
    const records: TelemetryRecord[] = [];
    model().lane('compaction').script(held('first-response', networkError()), networkError());
    const ctx = await openTestAgent({
      model: model(),
      telemetry: recordingTelemetry(records),
      initialConfig: {
        providers: {},
        loopControl: { compactionMaxAttempts: 2 },
      },
    });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 80);
    const failed = ctx.once('error');

    await ctx.rpc.beginCompaction({});
    await model().hold('first-response').reached();
    model().hold('first-response').release();
    await vi.advanceTimersByTimeAsync(60_000);
    await failed;

    expect(model().requests().length).toBe(2);
    expect(records).toContainEqual({
      event: 'compaction_failed',
      properties: expect.objectContaining({
        source: 'manual',
        retry_count: 1,
        error_type: 'APIConnectionError',
      }),
    });
    vi.useRealTimers();
    await ctx.expectResumeMatches();
  });

  it('counts requests across recovery paths against compactionMaxAttempts', async () => {
    vi.useFakeTimers();
    model().lane('compaction').script(held('first-response', networkError()), finishWith('truncated', say('Partial summary.')));
    const ctx = await openTestAgent({
      model: model(),
      initialConfig: {
        providers: {},
        loopControl: { compactionMaxAttempts: 2 },
      },
    });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 80);
    const failed = ctx.once('error');

    await ctx.rpc.beginCompaction({});
    await model().hold('first-response').reached();
    model().hold('first-response').release();
    await vi.advanceTimersByTimeAsync(60_000);
    await failed;

    expect(model().requests().length).toBe(2);
    vi.useRealTimers();
    await ctx.expectResumeMatches();
  });

  it('renders rich compacted history without dropping non-text context', async () => {
    const ctx = await openTestAgent({ model: model() });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendRichToolExchange();
    const compacted = new Promise<void>((resolve) => {
      ctx.emitter.once('full_compaction.complete', () => {
        resolve();
      });
    });

    model().lane('compaction').script(say('Rich summary.'));
    const completed = ctx.once('compaction.completed');
    await ctx.rpc.beginCompaction({});
    await compacted;
    await completed;

    await ctx.expectResumeMatches();
  });

  it('closes an unresolved tool exchange in the compaction prompt with a synthetic result', async () => {
    const ctx = await openTestAgent({ model: model() });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
      tools: SNAPSHOT_VISIBLE_TOOLS,
    });
    ctx.appendTurnExchange('old user one', 'old assistant one');
    ctx.appendPartiallyResolvedParallelToolExchange();
    const compacted = ctx.once('full_compaction.complete');
    const completed = ctx.once('compaction.completed');

    model().lane('compaction').script(say('Compacted before open tools.'));
    await ctx.rpc.beginCompaction({ instruction: 'Keep stable facts.' });
    await compacted;
    await completed;

    expect(lastModelInput(model())).toMatchInlineSnapshot(`
      system: <system-prompt>
      tools: Agent, AgentSwarm, CronCreate, CronDelete, CronList, ExitPlanMode
      messages:
        user: text "old user one"
        assistant: text "old assistant one"
        user: text "run both tools"
        assistant: []  calls call_open_one:LookupOne { "query": "one" }, call_open_two:LookupTwo { "query": "two" }
        tool[call_open_one]: text "one result"
        tool[call_open_two]: text "Tool result is not available in the current context. Do not assume the tool completed successfully."
        user: text <compaction-instruction>
    `);
    expect(ctx.context.messages().map((message) => message.role)).toEqual([
      'user',
      'user',
      'user',
      'user',
    ]);
    await ctx.dispatch({
      type: 'context.append_loop_event',
      event: {
        type: 'tool.result',
        parentUuid: 'call_open_two',
        toolCallId: 'call_open_two',
        result: { output: 'two result' },
      },
    });
    expect(ctx.context.messages().map((message) => message.role)).toEqual([
      'user',
      'user',
      'user',
      'user',
    ]);
    await ctx.expectResumeMatches();
  });

  const testkitTest = base.extend<TestkitAgentFixtures>(testkitAgentFixtures(permissionModeServices('yolo')));

  testkitTest(
    'resets turn-scoped state before step.starting and clears activeTurnId at core turn.ended',
    async ({ agent: ctx, model }) => {
      ctx.configure({ modelCapabilities: CATALOGUED_MODEL_CAPABILITIES });
      ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
      ctx.appendExchange(2, 'recent user two', 'recent assistant two', 950_000);

      model.lane('compaction').script(say('Auto compacted summary.'));
      model.script(say('First turn answer.'));
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'First turn' }] });
      await ctx.untilTurnEnd();

      const states = ctx.get(IAgentStateService);
      const floorAfterFirstTurn = states.get(fullCompactionLastCompactedTokenCountKey);
      expect(floorAfterFirstTurn).not.toBeNull();
      expect(states.get(fullCompactionActiveTurnIdKey)).toBeUndefined();

      const observations: Array<{
        readonly point: string;
        readonly floor: number | null;
        readonly activeTurnId: number | undefined;
      }> = [];
      const record = (point: string): void => {
        observations.push({
          point,
          floor: states.get(fullCompactionLastCompactedTokenCountKey),
          activeTurnId: states.get(fullCompactionActiveTurnIdKey),
        });
      };
      const subscription = ctx.get(IEventBus).subscribe(AgentLoopEvent, (envelope) => {
        const { event } = envelope;
        if (event.type !== 'turn.started' && event.type !== 'step.started' && event.type !== 'turn.ended') return;
        if (event.turnId !== 1) return;
        record(`core.${event.type}`);
      });
      const hook = ctx.get(IAgentLoopService).addLoopHook({
        id: 'test-observe',
        point: 'step.starting',
        hook: (hookCtx) => {
          if (hookCtx.turnId === 1) record('step.starting');
        },
      });
      try {
        model.script(say('Second turn answer.'));
        await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Second turn' }] });
        await ctx.untilTurnEnd();
      } finally {
        subscription.dispose();
        hook.dispose();
      }

      expect(observations).toEqual([
        { point: 'core.turn.started', floor: floorAfterFirstTurn, activeTurnId: undefined },
        { point: 'step.starting', floor: null, activeTurnId: 1 },
        { point: 'core.step.started', floor: null, activeTurnId: 1 },
        { point: 'core.turn.ended', floor: null, activeTurnId: undefined },
      ]);
      await ctx.expectResumeMatches();
    },
  );

  testkitTest(
    'resets on promptOnly core turns and ignores gate-blocked or unannounced-cancelled core turns',
    async ({ agent: ctx }) => {
      const states = ctx.get(IAgentStateService);
      const bus = ctx.get(IEventBus);
      const endedTurns = new Map<number, ReturnType<typeof stubTurnFacts>>();
      const emit = (event: LoopEmitted): void => {
        if (event.type === 'turn.started') {
          endedTurns.set(event.turnId, stubTurnFacts(event));
        } else if (event.type === 'turn.ended') {
          const prior = endedTurns.get(event.turnId);
          if (prior !== undefined) {
            const startBlocked = event.outcome.type === 'blocked' && event.outcome.at === 'turn.starting';
            endedTurns.set(event.turnId, { ...prior, startBlocked, gatePassed: !startBlocked && event.outcome.type !== 'aborted' });
          }
        }
        const turn = 'turnId' in event ? endedTurns.get(event.turnId) : undefined;
        bus.publish(new AgentLoopEvent({ agentId: 'main', event, ...(turn === undefined ? {} : { turn }) }));
      };
      states.set(fullCompactionLastCompactedTokenCountKey, 123);
      states.set(fullCompactionConsecutiveOverflowCompactionsKey, 1);
      states.set(fullCompactionActiveTurnIdKey, 7);

      emit({ type: 'turn.started', promptIds: [], turnId: 0, trigger: 'normal' });
      emit({
        type: 'turn.ended',
        turnId: 0,
        outcome: { type: 'blocked', at: 'turn.starting', cause: { by: 'gate', reason: 'blocked' } },
      });
      emit({ type: 'turn.ended', turnId: 1, outcome: { type: 'aborted' } });

      expect(states.get(fullCompactionLastCompactedTokenCountKey)).toBe(123);
      expect(states.get(fullCompactionConsecutiveOverflowCompactionsKey)).toBe(1);
      expect(states.get(fullCompactionActiveTurnIdKey)).toBe(7);

      emit({ type: 'turn.started', promptIds: [], turnId: 2, trigger: 'notify', promptOnly: true });
      expect(states.get(fullCompactionLastCompactedTokenCountKey)).toBeNull();
      expect(states.get(fullCompactionConsecutiveOverflowCompactionsKey)).toBe(0);
      expect(states.get(fullCompactionActiveTurnIdKey)).toBe(7);

      emit({ type: 'turn.ended', turnId: 2, outcome: { type: 'done' } });
      expect(states.get(fullCompactionActiveTurnIdKey)).toBeUndefined();
    },
  );

  testkitTest(
    'sends turn and compaction requests the same paired history for a failed turn with unanswered tool calls',
    async ({ agent: ctx, model }) => {
      const lookupTool = stubNativeTool<{ query: string }>({
        name: 'Lookup',
        description: 'Look up a short test value.',
        parameters: {
          type: 'object',
          properties: { query: { type: 'string' } },
          required: ['query'],
          additionalProperties: false,
        },
        execute: () => ({ output: 'lookup-result' }),
      });
      ctx.get(IAgentToolRegistryService).register(lookupTool);
      const hook = ctx.get(IAgentToolExecutorService).registerHook({
        beforeExecute: () => {
          throw new Error('beforeExecute blew up');
        },
      });
      try {
        model.script(call('Lookup', { query: 'moon' }, { id: 'call_dangling', text: 'I will call Lookup.' }));
        await ctx.rpc.prompt({ input: [{ type: 'text', text: 'run lookup' }] });
        await ctx.untilTurnEnd();
      } finally {
        hook.dispose();
      }

      const loop = ctx.get(IAgentLoopService);
      const raw = loop.rawHistory();
      expect(raw.map((message) => message.role)).toEqual(['user', 'assistant']);
      const rawAssistant = raw[1];
      expect(rawAssistant?.role === 'assistant' ? rawAssistant.toolCalls.map((toolCall) => toolCall.id) : []).toEqual([
        'call_dangling',
      ]);
      const projectedAssistant = loop.messages().find((message) => message.role === 'assistant');
      expect(projectedAssistant?.role === 'assistant' ? projectedAssistant.toolCalls : []).toEqual([]);
      const previewAssistant = loop.previewRequestContent().messages.find((message) => message.role === 'assistant');
      expect(previewAssistant?.role === 'assistant' ? previewAssistant.toolCalls : []).toEqual([]);

      model.script(say('turn two ok'));
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'continue' }] });
      await ctx.untilTurnEnd();

      model.lane('compaction').script(say('Summary after failed turn.'));
      const compacted = ctx.once('full_compaction.complete');
      const completed = ctx.once('compaction.completed');
      await ctx.rpc.beginCompaction({});
      await compacted;
      await completed;

      const turnRequest = model.requests('main')[1]!;
      const compactionRequest = model.requests('compaction')[0]!;
      for (const request of [turnRequest, compactionRequest]) {
        const messages = request.view.messages;
        const assistantIndex = messages.findIndex((message) => message.role === 'assistant');
        expect(messages[assistantIndex]).toMatchObject({
          role: 'assistant',
          text: 'I will call Lookup.',
          calls: [],
        });
        expect(messages[assistantIndex + 1]).toMatchObject({ role: 'user', text: 'continue' });
        expect(messages.some((message) => message.role === 'tool' && message.callId === 'call_dangling')).toBe(false);
      }
      expect(compactionRequest.view.messages.slice(0, turnRequest.view.messages.length)).toEqual(
        turnRequest.view.messages,
      );
      expect(sentTexts(compactionRequest)).not.toContain('turn two ok');
      expect(ctx.context.messages().some((message) => message.role === 'assistant' && messageText(message) === 'turn two ok')).toBe(true);
      await ctx.expectResumeMatches();
    },
  );

  function findEventArgs(
    events: ReturnType<TestAgentContext['newEvents']>,
    type: string,
  ): Record<string, unknown> | undefined {
    const match = events.find((event) => {
      if (typeof event !== 'object' || event === null) return false;
      return (event as { readonly event?: unknown }).event === type;
    });
    return (match as { readonly args?: Record<string, unknown> } | undefined)?.args;
  }

  function expectedEstimatedCompactionTokensAfter(ctx: TestAgentContext): number {
    expect(ctx.tokenCounting.get().measured).toBe(0);
    return ctx.tokenCounting.statusSize();
  }

  testkitTest.for([
    {
      label: 'discarded think blocks with thinking enabled',
      thinkingLevel: 'high' as const,
      expectedEffort: 'high',
      step: () =>
        withUsage(
          { input: 50_000, output: 8_000 },
          think('Extended reasoning discarded from the compacted context.', say('Concise summary.')),
        ),
    },
    {
      label: 'hidden reasoning output tokens when thinking is enabled without think blocks',
      thinkingLevel: 'high' as const,
      expectedEffort: 'high',
      step: () => withUsage({ input: 50_000, output: 8_000 }, say('Concise summary.')),
    },
    {
      label: 'discarded think blocks even when thinking level is off',
      thinkingLevel: 'off' as const,
      expectedEffort: 'off',
      step: () =>
        withUsage(
          { input: 50_000, output: 8_000 },
          think('Unsolicited gateway reasoning block.', say('Concise summary.')),
        ),
    },
  ])(
    'excludes reasoning output tokens from tokensAfter ($label)',
    async ({ label: _label, thinkingLevel, expectedEffort, step }, { agent: ctx, model }) => {
      ctx.configure({ modelCapabilities: CATALOGUED_MODEL_CAPABILITIES });
      ctx.get(IAgentLoopService).update({ thinkingLevel });
      const track2 = vi.spyOn(ctx.get(ITelemetryService), 'track2');
      ctx.appendExchange(1, 'old user one', 'old assistant one', 20_000);
      ctx.appendExchange(2, 'recent user two', 'recent assistant two', 50_000);

      model.lane('compaction').script(step());
      const compacted = ctx.once('full_compaction.complete');
      const completed = ctx.once('compaction.completed');
      await ctx.rpc.beginCompaction({});
      await compacted;
      await completed;

      const events = ctx.newEvents();
      const completedArgs = findEventArgs(events, 'compaction.completed');
      const applyArgs = findEventArgs(events, 'context.apply_compaction');
      const tokensAfter = (completedArgs?.['result'] as { tokensAfter: number } | undefined)?.tokensAfter;
      const expectedTokensAfter = expectedEstimatedCompactionTokensAfter(ctx);
      expect(tokensAfter).toBeDefined();
      expect(tokensAfter).toBe(expectedTokensAfter);
      expect(tokensAfter).toBe(ctx.tokenCounting.statusSize());
      expect(tokensAfter).toBe(
        ctx.tokenCounting.requestSize({
          systemPrompt: ctx.get(IAgentLoopService).getSystemPrompt(),
          tools: ctx.get(IAgentLoopService).previewRequestContent().tools.filter((tool) => tool.deferred !== true),
          messages: ctx.context.messages(),
        }),
      );
      expect(applyArgs?.['summaryOutputTokens']).toBeUndefined();
      expect(applyArgs?.['anchorInputTokens']).toBeUndefined();
      expect(track2).toHaveBeenCalledWith(
        'compaction_finished',
        expect.objectContaining({
          tokens_after: expectedTokensAfter,
          output_tokens: 8_000,
          thinking_effort: expectedEffort,
        }),
      );
      await ctx.expectResumeMatches();
    },
  );

  testkitTest(
    'estimates summary text when thinking is off and provider omits usage',
    async ({ agent: ctx, model }) => {
      ctx.configure({ modelCapabilities: CATALOGUED_MODEL_CAPABILITIES });
      ctx.appendExchange(1, 'old user one', 'old assistant one', 20_000);
      ctx.appendExchange(2, 'recent user two', 'recent assistant two', 50_000);

      model.lane('compaction').script(withUsage(null, say('Concise summary.')));
      const compacted = ctx.once('full_compaction.complete');
      const completed = ctx.once('compaction.completed');
      await ctx.rpc.beginCompaction({});
      await compacted;
      await completed;

      const events = ctx.newEvents();
      const completedArgs = findEventArgs(events, 'compaction.completed');
      const applyArgs = findEventArgs(events, 'context.apply_compaction');
      const tokensAfter = (completedArgs?.['result'] as { tokensAfter: number } | undefined)?.tokensAfter;
      expect(tokensAfter).toBe(expectedEstimatedCompactionTokensAfter(ctx));
      expect(tokensAfter).toBe(ctx.tokenCounting.statusSize());
      expect(applyArgs?.['summaryOutputTokens']).toBeUndefined();
      await ctx.expectResumeMatches();
    },
  );

  testkitTest(
    'records measured summary output tokens while projecting tokensAfter from the compacted history when thinking is off',
    async ({ agent: ctx, model }) => {
      // The Kimi models people use never turn thinking off, so this one has another name.
      ctx.configure({ provider: CATALOGUED_PROVIDER, modelCapabilities: CATALOGUED_MODEL_CAPABILITIES });
      ctx.appendExchange(1, 'old user one', 'old assistant one', 20_000);
      ctx.appendExchange(2, 'recent user two', 'recent assistant two', 50_000);

      model.lane('compaction').script(
        withUsage({ input: 50_000, output: 600 }, say('Concise summary.')),
      );
      const compacted = ctx.once('full_compaction.complete');
      const completed = ctx.once('compaction.completed');
      await ctx.rpc.beginCompaction({});
      await compacted;
      await completed;

      const applyArgs = findEventArgs(ctx.newEvents(), 'context.apply_compaction');
      const summaryOutputTokens = applyArgs?.['summaryOutputTokens'] as number;
      expect(summaryOutputTokens).toBeGreaterThanOrEqual(600);
      expect(applyArgs?.['tokensAfter']).toBe(expectedEstimatedCompactionTokensAfter(ctx));
      expect(applyArgs?.['tokensAfter']).toBe(ctx.tokenCounting.statusSize());
      await ctx.expectResumeMatches();
    },
  );

  testkitTest(
    'renders one identical wall time header for tool results across turn, compaction and resume',
    async ({ agent: ctx, model }) => {
      ctx.get(IAgentToolRegistryService).register(stubNativeTool({
        name: 'mcp__test__run',
        description: 'Run a short test task.',
        parameters: { type: 'object', properties: {}, additionalProperties: false },
        execute: () => ({ output: 'run-result' }),
      }));
      ctx.get(IAgentToolRegistryService).register(stubNativeTool<{ url: string }>({
        name: 'mcp__test__fetch',
        description: 'Fetch a short test page.',
        parameters: {
          type: 'object',
          properties: { url: { type: 'string' } },
          required: ['url'],
          additionalProperties: false,
        },
        prepare: () => ({
          type: 'synthetic',
          prepared: { approvalRule: 'mcp__test__fetch' },
          result: failedToolReturn('fetch-result'),
        }),
        execute: () => ({ output: 'fetch-result', isError: true }),
      }));
      model.script(
        batch(
          call('mcp__test__run', {}, { id: 'call_run', text: 'I will run both tools.' }),
          call('mcp__test__fetch', { url: 'https://example.com' }, { id: 'call_fetch' }),
        ),
      );
      model.script(say('turn one done'));
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'run the tools' }] });
      await ctx.untilTurnEnd();

      const loop = ctx.get(IAgentLoopService);
      const liveMessages = loop.previewRequestContent().messages;
      const runMessage = liveMessages.find(
        (message) => message.role === 'tool' && message.toolCallId === 'call_run',
      );
      const runDurationMs = runMessage?.role === 'tool' ? runMessage.attributes?.durationMs : undefined;
      expect(runDurationMs).toBeTypeOf('number');
      const runHeader = `Wall time: ${((runDurationMs ?? 0) / 1000).toFixed(3)} seconds`;
      const fetchMessage = liveMessages.find(
        (message) => message.role === 'tool' && message.toolCallId === 'call_fetch',
      );
      expect(fetchMessage?.role === 'tool' ? fetchMessage.attributes?.durationMs : undefined).toBe(0);

      model.script(say('turn two ok'));
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'continue' }] });
      await ctx.untilTurnEnd();

      model.lane('compaction').script(say('Summary with durations.'));
      const compacted = ctx.once('full_compaction.complete');
      const completed = ctx.once('compaction.completed');
      await ctx.rpc.beginCompaction({});
      await compacted;
      await completed;

      const liveStepRequest = model.requests('main')[1]!;
      const turnRequest = model.requests('main')[2]!;
      const compactionRequest = model.requests('compaction')[0]!;
      for (const request of [liveStepRequest, turnRequest, compactionRequest]) {
        const runText = request.view.messages.find(
          (message) => message.role === 'tool' && message.callId === 'call_run',
        )?.text ?? '';
        expect(runText).toContain(`${runHeader}\n`);
        expect(runText.match(/Wall time: /g)).toHaveLength(1);
        const fetchText = request.view.messages.find(
          (message) => message.role === 'tool' && message.callId === 'call_fetch',
        )?.text ?? '';
        expect(fetchText).toContain('Wall time: 0.000 seconds\n');
        expect(fetchText.match(/Wall time: /g)).toHaveLength(1);
      }
      expect(turnRequest.view.messages.slice(0, liveStepRequest.view.messages.length)).toEqual(
        liveStepRequest.view.messages,
      );
      expect(compactionRequest.view.messages.slice(0, turnRequest.view.messages.length)).toEqual(
        turnRequest.view.messages,
      );
      await ctx.expectResumeMatches();
    },
  );

  it('keeps messages appended while compacting an unchanged prefix', async () => {
    const ctx = await openTestAgent({ model: model() });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
      tools: SNAPSHOT_VISIBLE_TOOLS,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 80);
    const compacted = ctx.once('full_compaction.complete');
    const completed = ctx.once('compaction.completed');

    model().lane('compaction').script(say('Compacted prefix.'));
    await ctx.rpc.beginCompaction({});
    ctx.appendUserMessage([{ type: 'text', text: 'new user while compacting' }]);
    await compacted;
    await completed;

    const events = ctx.newEvents();
    expect(countEvents(events, 'context.append_message')).toBeGreaterThanOrEqual(5);
    expect(countEvents(events, 'context.apply_compaction')).toBeGreaterThanOrEqual(1);
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: '[wire]', event: 'full_compaction.begin' }),
        expect.objectContaining({ type: '[wire]', event: 'full_compaction.complete' }),
        expect.objectContaining({ type: '[rpc]', event: 'compaction.completed' }),
      ]),
    );
    expect(lastModelInput(model())).toMatchInlineSnapshot(`
      system: <system-prompt>
      tools: Agent, AgentSwarm, CronCreate, CronDelete, CronList, ExitPlanMode
      messages:
        user: text "old user one"
        assistant: text "old assistant one"
        user: text "recent user two"
        user: text <compaction-instruction>
    `);
    expect(ctx.compactHistory()).toMatchInlineSnapshot(`
      [
        {
          "role": "user",
          "text": "old user one",
        },
        {
          "role": "user",
          "text": "recent user two",
        },
        {
          "role": "user",
          "text": "The conversation so far has been compacted to free up context. What follows is your own working summary of this task — use it to continue your train of thought rather than starting over. Do not redo work it reports as done or re-run checks it reports as passed; check anything it marks as unverified before relying on it. Any user messages earlier in this context are preserved verbatim from the compacted conversation; where a system-reminder note among them marks an omitted middle section, the user messages it replaced are covered by this summary. The summary records which earlier requests were already addressed; do not re-ask for information it contains. It preserves conclusions, not live tool state. Re-establish transient state (open files, command statuses, background work) with your tools rather than trusting values that may predate it. Where a kept message is newer than the summary, follow the newer message. If something you need is genuinely missing, recover it with tools or ask the user; do not guess.
      Compacted prefix.

      The messages after this summary are the most recent step from before compaction, kept verbatim. The summary excludes this step. Check its results before repeating any action.",
        },
        {
          "role": "assistant",
          "text": "recent assistant two",
        },
        {
          "role": "user",
          "text": "new user while compacting",
        },
      ]
    `);
    await ctx.expectResumeMatches();
  });

  it('cancels a manual compaction when an assistant exchange is appended while compacting', async () => {
    const ctx = await openTestAgent({ model: model() });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: {
        ...CATALOGUED_MODEL_CAPABILITIES,
        maxContextSize: 4_000,
      },
    });
    ctx.appendExchange(
      1,
      `old user one ${'u'.repeat(14_000)}`,
      `old assistant one ${'a'.repeat(14_000)}`,
      6_000,
    );
    const firstSummary = `large manual summary ${'x'.repeat(14_000)}`;
    model().lane('compaction').script(say(firstSummary));
    const cancelled = ctx.once('compaction.cancelled');
    await ctx.rpc.beginCompaction({});
    ctx.appendExchange(2, 'new user while compacting', 'new assistant while compacting', 6_000);
    await cancelled;

    const events = ctx.newEvents();
    expect(countEvents(events, 'full_compaction.cancel')).toBe(1);
    expect(countEvents(events, 'compaction.started')).toBe(1);
    expect(countEvents(events, 'compaction.completed')).toBe(0);
    expect(model().requests()).toHaveLength(1);
    const [firstCompactionCall] = model().requests();
    expect(sentTexts(firstCompactionCall)).not.toContain('new user while compacting');
    expect(ctx.compactHistory()).toEqual([
      {
        role: 'user',
        text: `old user one ${'u'.repeat(14_000)}`,
      },
      {
        role: 'assistant',
        text: `old assistant one ${'a'.repeat(14_000)}`,
      },
      {
        role: 'user',
        text: 'new user while compacting',
      },
      {
        role: 'assistant',
        text: 'new assistant while compacting',
      },
    ]);
    await ctx.expectResumeMatches();
  });

  it('auto-compacts over-window context by shrinking after the provider rejects the full history', async () => {
    const maxContextTokens = 22_000;
    model().lane('compaction').script(
      httpError(400, { message: 'Context length exceeded', requestId: 'req-over-window' }),
      say('Auto summary.'),
    );
    const ctx = await openTestAgent({ model: model() });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      tools: SNAPSHOT_VISIBLE_TOOLS,
      modelCapabilities: {
        ...CATALOGUED_MODEL_CAPABILITIES,
        maxContextSize: maxContextTokens,
      },
    });
    for (let i = 1; i <= 22; i++) {
      ctx.appendAssistantTextWithUsage(
        i,
        `history chunk ${String(i)} ${'x'.repeat(7_200)}`,
        i * 1_850,
      );
    }
    const completed = ctx.once('compaction.completed');

    await ctx.restorePersisted();
    ctx.context.flushReminders();
    const initialTokens = estimateTokensForMessages(ctx.context.messages());
    ctx.get(IAgentFullCompactionService).begin({ source: 'auto', instruction: undefined });
    await completed;
    await ctx.wire.flush();

    const events = ctx.newEvents();
    const compactionHistories = model().requests('compaction').map(sentTexts);

    expect(initialTokens).toBeGreaterThan(maxContextTokens);
    expect(countEvents(events, 'full_compaction.complete')).toBe(1);
    expect(countEvents(events, 'compaction.completed')).toBe(1);
    expect(compactionHistories).toHaveLength(2);
    expect(compactionHistories[0]!.some((text) => text.includes('history chunk 1 '))).toBe(true);
    expect(compactionHistories[0]!.some((text) => text.includes('history chunk 21'))).toBe(true);
    expect(compactionHistories[0]!.some((text) => text.includes('history chunk 22'))).toBe(false);
    expect(compactionHistories[1]!.some((text) => text.includes('history chunk 1 '))).toBe(false);
    expect(compactionHistories[1]!.some((text) => text.includes('history chunk 20'))).toBe(true);
    expect(compactionHistories[1]!.some((text) => text.includes('history chunk 21'))).toBe(true);
    expect(compactionHistories[1]!.some((text) => text.includes('history chunk 22'))).toBe(false);
    expect(ctx.compactHistory().filter((message) => message.role === 'assistant')).toEqual([
      { role: 'assistant', text: expect.stringContaining('history chunk 22') },
    ]);
    expect(ctx.compactHistory().at(-1)?.text).toBe(buildCompactionContinuationText());
    expect(ctx.contextData().tokenCount).toBeLessThan(maxContextTokens * 0.85);
    await ctx.expectResumeMatches();
  });

  it('compacts and answers after a switch to a Kimi model whose window is too small for the conversation', async () => {
    model().lane('compaction').script(
      httpError(401, { message: 'k3-256k supports only 256K context.' }),
      say('Summary after the switch.'),
    );
    model().script(say('Answer after the switch.'));
    const ctx = await openTestAgent({ model: model() });
    ctx.configure({
      provider: { type: 'kimi', apiKey: 'test-key', baseUrl: 'https://api.example/v1', model: 'k3-256k' },
      modelCapabilities: { ...CATALOGUED_MODEL_CAPABILITIES, maxContextSize: 262_144 },
    });
    ctx.appendExchange(1, 'one', `first ${'a'.repeat(400_000)}`, 100_000);
    ctx.appendExchange(2, 'two', `second ${'b'.repeat(400_000)}`, 200_000);
    ctx.appendExchange(3, 'three', `third ${'c'.repeat(400_000)}`, 321_792);

    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Continue.' }] });
    const events = await ctx.untilTurnEnd();

    expect(events).toContainEqual(
      expect.objectContaining({ event: 'turn.ended', args: expect.objectContaining({ reason: 'completed' }) }),
    );
    expect(countEvents(events, 'compaction.completed')).toBe(1);
    const [rejected, retried] = model().requests('compaction').map((request) => request.view.messages.length);
    expect(retried).toBeLessThan(rejected!);
  });

  it('cancels when the compacted prefix changes before completion', async () => {
    const ctx = await openTestAgent({ model: model() });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
      tools: SNAPSHOT_VISIBLE_TOOLS,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 80);
    const canceled = ctx.once('full_compaction.cancel');

    model().lane('compaction').script(say('Stale summary.'));
    await ctx.rpc.beginCompaction({});
    await ctx.rpc.clearContext({});
    await canceled;

    const events = ctx.newEvents();
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: '[wire]', event: 'full_compaction.begin' }),
        expect.objectContaining({ type: '[wire]', event: 'context.clear' }),
        expect.objectContaining({ type: '[wire]', event: 'full_compaction.cancel' }),
        expect.objectContaining({ type: '[rpc]', event: 'compaction.cancelled' }),
      ]),
    );
    expect(eventIndex(events, 'full_compaction.begin')).toBeLessThan(
      eventIndex(events, 'context.clear'),
    );
    expect(eventIndex(events, 'context.clear')).toBeLessThan(
      eventIndex(events, 'full_compaction.cancel'),
    );
    expect(countEvents(events, 'context.apply_compaction')).toBe(0);
    expect(countEvents(events, 'full_compaction.complete')).toBe(0);
    expect(lastModelInput(model())).toMatchInlineSnapshot(`
      system: <system-prompt>
      tools: Agent, AgentSwarm, CronCreate, CronDelete, CronList, ExitPlanMode
      messages:
        user: text "old user one"
        assistant: text "old assistant one"
        user: text "recent user two"
        user: text <compaction-instruction>
    `);
    expect(ctx.compactHistory()).toMatchInlineSnapshot(`[]`);
    await ctx.expectResumeMatches();
  });

  it('keeps an injection appended during the summary request', async () => {
    let ctx!: TestAgentContext;
    model().lane('compaction').script(held('injection-during-compaction', say('Compacted summary.')));
    ctx = await openTestAgent({ model: model() });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
      tools: SNAPSHOT_VISIBLE_TOOLS,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    const completed = ctx.once('compaction.completed');

    await ctx.rpc.beginCompaction({});
    await model().hold('injection-during-compaction').reached();
    ctx.appendSystemReminder('RACE-NOTIFY-OUTPUT', { kind: 'injection', variant: 'race-notification' });
    model().hold('injection-during-compaction').release();
    await completed;

    const events = ctx.newEvents();
    expect(countEvents(events, 'full_compaction.complete')).toBe(1);
    expect(countEvents(events, 'full_compaction.cancel')).toBe(0);
    expect(ctx.context.messages().at(-1)?.attributes?.origin).toEqual({
      kind: 'injection',
      variant: 'race-notification',
    });
    expect(ctx.context.messages().at(-2)?.attributes?.origin).toEqual({
      kind: 'injection',
      variant: 'compaction_continuation',
    });
    expect(ctx.compactHistory().map((entry) => entry.text).join('\n')).toContain(
      'Compacted summary.',
    );
    await ctx.expectResumeMatches();
  });

  it('completes when the request-time reconcile injects a tool update reminder', async () => {
    const ctx = await openTestAgent({ model: model() });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
      tools: [...SNAPSHOT_VISIBLE_TOOLS, 'mcp__demo__alpha'],
    });
    await ctx.restorePersisted();
    const registry = ctx.get(IAgentToolRegistryService);
    registry.register(mcpTool('mcp__demo__alpha', {}), { source: 'mcp' });
    await ctx.get(IAgentToolSelectService).prepareForRequest();
    registry.unregister('mcp__demo__alpha');
    registry.register(
      mcpTool('mcp__demo__alpha', { type: 'object', properties: { query: { type: 'string' } } }),
      { source: 'mcp' },
    );
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    const completed = ctx.once('compaction.completed');
    model().lane('compaction').script(say('Compacted summary.'));

    await ctx.rpc.beginCompaction({});
    await completed;

    const events = ctx.newEvents();
    expect(countEvents(events, 'full_compaction.complete')).toBe(1);
    expect(countEvents(events, 'full_compaction.cancel')).toBe(0);
    expect(ctx.context.messages().at(-1)?.attributes?.origin).toMatchObject({
      kind: 'injection',
      variant: 'tool_update_pending',
    });
    expect(ctx.compactHistory().at(-1)?.text).toContain(
      'Tool "mcp__demo__alpha" has an update',
    );
    await ctx.expectResumeMatches();
  });

  it('blocks the turn until auto compaction finishes', async () => {
    const records: TelemetryRecord[] = [];
    const ctx = await openTestAgent({ model: model(), telemetry: recordingTelemetry(records) });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
      tools: SNAPSHOT_VISIBLE_TOOLS,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 100);
    ctx.appendExchange(2, 'old user two', 'old assistant two', 200);
    ctx.appendExchange(3, 'recent user three', 'recent assistant three', 950_000);

    model().lane('compaction').script(say('Auto compacted summary.'));
    model().script(say('I can answer after compaction.'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Answer after compacting' }] });

    const events = await ctx.untilTurnEnd();
    const stepStartedIndex = events.findIndex((event) => {
      const entry = event as { event?: string; args?: { event?: { type?: string } } };
      return entry.event === 'agent.loop.event' && entry.args?.event?.type === 'step.started';
    });
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: '[wire]', event: 'context.append_message' }),
        expect.objectContaining({ type: '[wire]', event: 'turn.prompt' }),
        expect.objectContaining({ type: '[wire]', event: 'full_compaction.begin' }),
        expect.objectContaining({ type: '[rpc]', event: 'compaction.blocked' }),
        expect.objectContaining({ type: '[wire]', event: 'full_compaction.complete' }),
        expect.objectContaining({ type: '[wire]', event: 'turn.ended' }),
      ]),
    );
    expect(stepStartedIndex).toBeGreaterThanOrEqual(0);
    expect(eventIndex(events, 'turn.prompt')).toBeLessThan(
      eventIndex(events, 'full_compaction.begin'),
    );
    expect(eventIndex(events, 'full_compaction.begin')).toBeLessThan(
      eventIndex(events, 'full_compaction.complete'),
    );
    expect(eventIndex(events, 'compaction.blocked')).toBeLessThan(
      eventIndex(events, 'full_compaction.complete'),
    );
    expect(eventIndex(events, 'full_compaction.complete')).toBeLessThan(stepStartedIndex);
    expect(eventIndex(events, 'full_compaction.complete')).toBeLessThan(
      eventIndex(events, 'turn.ended'),
    );
    expect(modelInputs(model())).toMatchInlineSnapshot(`
      call 1:
        system: <system-prompt>
        tools: Agent, AgentSwarm, CronCreate, CronDelete, CronList, ExitPlanMode
        messages:
          user: text "old user one"
          assistant: text "old assistant one"
          user: text "old user two"
          assistant: text "old assistant two"
          user: text "recent user three"
          user: text <compaction-instruction>

      call 2:
        messages:
          user: text "old user one"
          user: text "old user two"
          user: text "recent user three"
          user: text "The conversation so far has been compacted to free up context. What follows is your own working summary of this task — use it to continue your train of thought rather than starting over. Do not redo work it reports as done or re-run checks it reports as passed; check anything it marks as unverified before relying on it. Any user messages earlier in this context are preserved verbatim from the compacted conversation; where a system-reminder note among them marks an omitted middle section, the user messages it replaced are covered by this summary. The summary records which earlier requests were already addressed; do not re-ask for information it contains. It preserves conclusions, not live tool state. Re-establish transient state (open files, command statuses, background work) with your tools rather than trusting values that may predate it. Where a kept message is newer than the summary, follow the newer message. If something you need is genuinely missing, recover it with tools or ask the user; do not guess.\\nAuto compacted summary.\\n\\nThe messages after this summary are the most recent step from before compaction, kept verbatim. The summary excludes this step. Check its results before repeating any action."
          assistant: text "recent assistant three"
          user: text "Answer after compacting"
    `);
    expect(records).toContainEqual({
      event: 'compaction_finished',
      properties: expect.objectContaining({
        source: 'auto',
        tokens_before: expect.any(Number),
        tokens_after: expect.any(Number),
        compacted_count: 5,
        retry_count: 0,
      }),
    });
    await ctx.expectResumeMatches();
  });

  it('attributes background auto compaction to the turn that started it', async () => {
    const records: TelemetryRecord[] = [];
    let ctx!: TestAgentContext;
    model().script(say('Turn response.'), held('follow-up', say('Follow-up response.')));
    model().lane('compaction').script(held('background-compaction', say('Background compacted summary.')));
    ctx = await openTestAgent({
      model: model(),
      telemetry: recordingTelemetry(records),
    });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
      tools: SNAPSHOT_VISIBLE_TOOLS,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 80);
    let compactionStarted = false;
    ctx.get(IAgentLoopService).addLoopHook({
      id: 'test-auto-compaction',
      point: 'step.stopping',
      blocking: false,
      hook: () => {
        if (compactionStarted) return;
        if (!ctx.get(IAgentFullCompactionService).begin({ source: 'auto' })) {
          throw new Error('Expected auto compaction to start');
        }
        compactionStarted = true;
      },
    });

    const turnEnded = ctx.untilTurnEnd();
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Start background compaction' }] });
    await model().hold('background-compaction').reached();
    await turnEnded;

    const followUpBlocked = ctx.once('compaction.blocked');
    const followUpEnded = ctx.untilTurnEnd();
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Follow up while compacting' }] });
    await followUpBlocked;
    ctx.newEvents();
    const compactionCompleted = ctx.once('compaction.completed');
    model().hold('background-compaction').release();
    await compactionCompleted;
    await model().hold('follow-up').reached();
    model().hold('follow-up').release();
    const events = await followUpEnded;

    expect(records).toContainEqual({
      event: 'compaction_finished',
      properties: expect.objectContaining({
        agent_id: 'main',
        turn_id: 0,
        source: 'auto',
      }),
    });
    expect(model().requests().length).toBe(3);
    const applyCompactionIndex = eventIndex(events, 'context.apply_compaction');
    const completedIndex = events.findIndex(
      (event, index) => index > applyCompactionIndex && (event as { event?: unknown }).event === 'compaction.completed',
    );
    expect(applyCompactionIndex).toBeGreaterThanOrEqual(0);
    expect(completedIndex).toBeGreaterThan(applyCompactionIndex);
    await ctx.expectResumeMatches();
  });

  const earlyCompactionTest = base.extend<TestkitAgentFixtures>(
    testkitAgentFixtures({ initialConfig: { loopControl: { compactionTriggerRatio: 0.5 } } }),
  );

  earlyCompactionTest(
    'waits for an auto compaction started below the block ratio before requesting the step',
    async ({ agent: ctx, model }) => {
      ctx.appendExchange(1, 'old user one', 'old assistant one', 600_000);
      model.lane('compaction').script(held('early-summary', say('Early compacted summary.')));
      model.script(say('Answer after compacting.'));
      const blocked = ctx.once('compaction.blocked');
      const turnEnded = ctx.untilTurnEnd();

      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Answer after compacting' }] });
      await model.hold('early-summary').reached();
      await Promise.race([blocked, model.waitForRequest((request) => request.lane === 'main')]);
      const mainRequestsDuringCompaction = model.requests('main').length;
      model.hold('early-summary').release();
      const events = await turnEnded;

      expect(mainRequestsDuringCompaction).toBe(0);
      expect(countEvents(events, 'full_compaction.cancel')).toBe(0);
      expect(eventIndex(events, 'context.apply_compaction')).toBeGreaterThanOrEqual(0);
      expect(events).toContainEqual(
        expect.objectContaining({
          event: 'turn.ended',
          args: expect.objectContaining({ turnId: 0, reason: 'completed' }),
        }),
      );
      expect(model.requests('main').map((request) => request.view.messages.map((message) => message.text))).toEqual([
        expect.arrayContaining([expect.stringContaining('Early compacted summary.')]),
      ]);
      await ctx.expectResumeMatches();
    },
  );

  earlyCompactionTest(
    'compacts again instead of cancelling the turn when the compaction it waits for is discarded',
    async ({ agent: ctx, model }) => {
      ctx.appendExchange(1, 'old user one', 'old assistant one', 100_000);
      model.lane('compaction').script(held('stale-summary', say('Stale summary.')), say('Fresh summary.'));
      model.script(withUsage({ input: 900_000, output: 1 }, say('First turn answer.')), say('Continued the goal.'));
      const firstTurnEnded = ctx.untilTurnEnd();
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Start the goal' }] });
      await firstTurnEnded;
      await model.hold('stale-summary').reached();

      const blocked = ctx.once('compaction.blocked');
      const continuationEnded = ctx.untilTurnEnd();
      const goalContinuation: SystemTriggerOrigin = { kind: 'system_trigger', name: 'goal_continuation' };
      ctx.get(IAgentLoopService).submit({
        role: 'user',
        content: [{ type: 'text', text: 'Continue toward the active goal.' }],
        attributes: { origin: goalContinuation },
      });
      await blocked;
      model.hold('stale-summary').release();
      const events = await continuationEnded;

      expect(events).toContainEqual(
        expect.objectContaining({
          event: 'turn.ended',
          args: expect.objectContaining({ turnId: 1, reason: 'completed' }),
        }),
      );
      expect(countEvents(events, 'context.apply_compaction')).toBe(1);
      expect(model.requests('compaction')).toHaveLength(2);
      const continuationTexts = model.requests('main').at(-1)?.view.messages.map((message) => message.text) ?? [];
      expect(continuationTexts).toEqual(expect.arrayContaining([expect.stringContaining('Fresh summary.')]));
      expect(continuationTexts.some((text) => text.includes('Stale summary.'))).toBe(false);
      await ctx.expectResumeMatches();
    },
  );

  it('keeps a deferred system reminder behind an unresolved tool exchange across compaction', async () => {
    const ctx = await openTestAgent({ model: model() });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    await ctx.restorePersisted();
    ctx.appendUnresolvedToolExchange(0);
    ctx.appendSystemReminder('host note', {
      kind: 'injection',
      variant: 'host',
    });

    expect(ctx.context.messages().map((m) => m.role)).toEqual([
      'user',
      'assistant',
      'user',
      'assistant',
      'user',
    ]);
    expect(ctx.project().map((m) => m.role)).toEqual([
      'user',
      'assistant',
      'user',
      'assistant',
      'tool',
      'tool',
      'user',
    ]);

    const compacted = ctx.once('full_compaction.complete');
    model().lane('compaction').script(say('Compacted with open tools.'));
    await ctx.rpc.beginCompaction({});
    await compacted;

    const compactedRoles = ['user', 'user', 'user', 'assistant', 'user'];
    expect(ctx.context.messages().map((m) => m.role)).toEqual(compactedRoles);
    expect(ctx.context.messages()[1]?.attributes?.origin).toEqual({ kind: 'compaction_summary' });
    expect(ctx.context.messages().at(-1)?.attributes?.origin).toEqual({ kind: 'injection', variant: 'host' });
    expect(ctx.project().map((m) => m.role)).toEqual([
      'user',
      'user',
      'user',
      'assistant',
      'tool',
      'tool',
      'user',
    ]);

    await ctx.dispatch({
      type: 'context.append_loop_event',
      event: {
        type: 'tool.result',
        parentUuid: 'call_unresolved_one',
        toolCallId: 'call_unresolved_one',
        result: { output: 'one result' },
      },
    });
    await ctx.dispatch({
      type: 'context.append_loop_event',
      event: {
        type: 'tool.result',
        parentUuid: 'call_unresolved_two',
        toolCallId: 'call_unresolved_two',
        result: { output: 'two result' },
      },
    });
    expect(ctx.context.messages().map((m) => m.role)).toEqual(compactedRoles);
  });

  it('keeps a deferred system reminder behind a partially resolved tool exchange across compaction', async () => {
    const ctx = await openTestAgent({ model: model() });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    await ctx.restorePersisted();
    ctx.appendUnresolvedToolExchange(1);
    ctx.appendSystemReminder('host note', {
      kind: 'injection',
      variant: 'host',
    });

    expect(ctx.context.messages().map((m) => m.role)).toEqual([
      'user',
      'assistant',
      'user',
      'assistant',
      'tool',
      'user',
    ]);
    expect(ctx.project().map((m) => m.role)).toEqual([
      'user',
      'assistant',
      'user',
      'assistant',
      'tool',
      'tool',
      'user',
    ]);

    const compacted = ctx.once('full_compaction.complete');
    model().lane('compaction').script(say('Compacted with partial tools.'));
    await ctx.rpc.beginCompaction({});
    await compacted;

    const compactedRoles = ['user', 'user', 'user', 'assistant', 'tool', 'user'];
    expect(ctx.context.messages().map((m) => m.role)).toEqual(compactedRoles);
    expect(ctx.context.messages()[1]?.attributes?.origin).toEqual({ kind: 'compaction_summary' });
    expect(ctx.context.messages().at(-1)?.attributes?.origin).toEqual({ kind: 'injection', variant: 'host' });
    expect(ctx.project().map((m) => m.role)).toEqual([
      'user',
      'user',
      'user',
      'assistant',
      'tool',
      'tool',
      'user',
    ]);

    await ctx.dispatch({
      type: 'context.append_loop_event',
      event: {
        type: 'tool.result',
        parentUuid: 'call_unresolved_two',
        toolCallId: 'call_unresolved_two',
        result: { output: 'two result' },
      },
    });
    expect(ctx.context.messages().map((m) => m.role)).toEqual(compactedRoles);
  });

  it('compacts a single user message and keeps it ahead of the summary', async () => {
    const ctx = await openTestAgent({ model: model() });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    ctx.appendUserMessage([{ type: 'text', text: 'only pending user' }]);
    const compacted = ctx.once('full_compaction.complete');
    const completed = ctx.once('compaction.completed');

    model().lane('compaction').script(say('Single message summary.'));
    await ctx.rpc.beginCompaction({});
    await compacted;
    await completed;

    expect(model().requests()).toHaveLength(1);
    expect(ctx.compactHistory()).toEqual([
      { role: 'user', text: 'only pending user' },
      {
        role: 'user',
        text: `${COMPACTION_SUMMARY_PREFIX}\nSingle message summary.`,
      },
      { role: 'user', text: buildCompactionContinuationText() },
    ]);
    await ctx.expectResumeMatches();
  });

  it('manual compaction can run after a previous single-message compaction', async () => {
    const ctx = await openTestAgent({ model: model() });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });

    ctx.appendUserMessage([{ type: 'text', text: 'only pending user' }]);
    model().lane('compaction').script(say('Single message summary.'));
    await ctx.rpc.beginCompaction({});
    await ctx.once('compaction.completed');

    ctx.clearContext();
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 80);
    const compacted = ctx.once('full_compaction.complete');
    const completed = ctx.once('compaction.completed');

    model().lane('compaction').script(say('Compacted after single-message compact.'));
    await ctx.rpc.beginCompaction({});
    await compacted;
    await completed;

    expect(model().requests()).toHaveLength(2);
    expect(ctx.compactHistory()).toEqual([
      { role: 'user', text: 'old user one' },
      { role: 'user', text: 'recent user two' },
      {
        role: 'user',
        text: expect.stringContaining('Compacted after single-message compact.'),
      },
      { role: 'assistant', text: 'recent assistant two' },
      { role: 'user', text: buildCompactionContinuationText() },
    ]);
    await ctx.expectResumeMatches();
  });

  it('rejects manual compaction with compaction.unable when history is empty', async () => {
    const ctx = await openTestAgent({ model: model() });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });

    await expect(ctx.rpc.beginCompaction({})).rejects.toMatchObject({
      code: 'compaction.unable',
    });
    expect(model().requests()).toHaveLength(0);
    await ctx.expectResumeMatches();
  });

  it('does not auto compact small contexts when reserved size exceeds the model window', async () => {
    const ctx = await openTestAgent({
      model: model(),
      initialConfig: {
        providers: {},
        loopControl: { reservedContextSize: 50_000 },
      },
    });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: {
        ...CATALOGUED_MODEL_CAPABILITIES,
        maxContextSize: 32_000,
      },
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 1_000);

    model().script(say('I can answer without reserved compaction.'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'small prompt' }] });
    const events = await ctx.untilTurnEnd();

    expect(eventIndex(events, 'compaction.started')).toBe(-1);
    expect(model().requests()).toHaveLength(1);
    expect(sentTexts(model().requests()[0])).toContain('old assistant one');
    expect(model().requests()[0]?.view.messages.at(-1)?.text).toBe('small prompt');
    await ctx.expectResumeMatches();
  });

  it('does not trigger auto compaction from a deferred loaded MCP schema', async () => {
    vi.stubEnv(MASTER_ENV, '1');
    const ctx = await openTestAgent(
      { model: model() },
      agentService(IAgentToolSelectAnnouncementsService, { _serviceBrand: undefined }),
      {
        initialConfig: {
          providers: {},
          loopControl: { reservedContextSize: 0 },
        },
      },
    );
    const parameters = {
      type: 'object',
      properties: {
        payload: {
          type: 'string',
          description: 'x'.repeat(40_000),
        },
      },
    };
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: {
        ...CATALOGUED_MODEL_CAPABILITIES,
        maxContextSize: 2_000,
        dynamically_loaded_tools: true,
      },
      tools: [LARGE_MCP_TOOL],
    });
    const registration = ctx
      .get(IAgentToolRegistryService)
      .register(mcpTool(LARGE_MCP_TOOL, parameters), { source: 'mcp', disclosure: 'deferred' });
    try {
      appendContext(ctx.context,{
        role: 'system',
        content: [],
        tools: [
          {
            name: LARGE_MCP_TOOL,
            description: `${LARGE_MCP_TOOL} desc`,
            parameters,
          },
        ],
        origin: { kind: 'injection', variant: DYNAMIC_TOOL_SCHEMA_VARIANT },
      });
      ctx.appendExchange(1, 'old user one', 'old assistant one', 20);

      model().script(say('Answered without tool-schema compaction.'));
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'small prompt' }] });
      const events = await ctx.untilTurnEnd();

      expect(eventIndex(events, 'compaction.started')).toBe(-1);
      expect(model().requests()).toHaveLength(1);
      expect(model().requests()[0]?.view.messages.at(-1)?.text).toBe('small prompt');
    } finally {
      registration.dispose();
    }
  });

  it('triggers auto compaction when the latest assistant usage crosses the reserved threshold', async () => {
    const ctx = await openTestAgent({
      model: model(),
      initialConfig: {
        providers: {},
        loopControl: { reservedContextSize: 65_536 },
      },
    });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: {
        ...CATALOGUED_MODEL_CAPABILITIES,
        maxContextSize: 262_144,
      },
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 196_608);

    model().lane('compaction').script(say('Reserved compacted summary.'));
    model().script(say('I can answer after reserved compaction.'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'x'.repeat(440) }] });
    await ctx.untilTurnEnd();

    expect(model().requests()).toHaveLength(2);
    const [compactionCall, answerCall] = model().requests();
    expect(compactionCall?.view.messages.at(-1)?.text).toContain('Create a handoff summary for the');
    expect(
      sentTexts(answerCall).some((text) => text.includes('Reserved compacted summary.')),
    ).toBe(true);
    await ctx.expectResumeMatches();
  });

  it('keeps a pending user prompt verbatim after the summary when it fits the post-compaction budget', async () => {
    const ctx = await openTestAgent({
      model: model(),
      initialConfig: { providers: {}, loopControl: { reservedContextSize: 8_000 } },
    });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: {
        ...CATALOGUED_MODEL_CAPABILITIES,
        maxContextSize: 40_000,
      },
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 33_000);
    const pendingPrompt = `keep-this-pending-verbatim:${'x'.repeat(1_800)}`;

    model().lane('compaction').script(say('Fitting prompt summary.'));
    model().script(say('I can answer the pending prompt.'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: pendingPrompt }] });
    await ctx.untilTurnEnd();

    expect(model().requests()).toHaveLength(2);
    const [compactionCall, answerCall] = model().requests();
    expect(sentTexts(compactionCall).some((text) => text.includes('keep-this-pending-verbatim'))).toBe(false);
    expect(answerCall?.view.messages[0]?.text).toBe('old user one');
    expect(answerCall?.view.messages[1]?.text).toContain('Fitting prompt summary.');
    expect(answerCall?.view.messages.at(-1)?.text).toBe(pendingPrompt);
    await ctx.expectResumeMatches();
  });

  it('bounds an oversized pending user prompt to the post-compaction waterline with an explicit excerpt notice', async () => {
    const ctx = await openTestAgent({
      model: model(),
      initialConfig: { providers: {}, loopControl: { compactionTriggerRatio: 0.85, reservedContextSize: 0 } },
    });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: {
        ...CATALOGUED_MODEL_CAPABILITIES,
        maxContextSize: 8_000,
      },
      tools: ['Read'],
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 6_800);
    const oversizedPrompt = `keep-this-pending-bounded:${'x'.repeat(20_000)}:TAIL_END`;

    model().lane('compaction').script(say('Oversized prompt summary.'));
    model().script(say('I can answer the oversized prompt.'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: oversizedPrompt }] });
    const events = await ctx.untilTurnEnd();

    expect(model().requests()).toHaveLength(2);
    const [compactionCall, answerCall] = model().requests();
    expect(sentTexts(compactionCall).some((text) => text.includes('keep-this-pending-bounded'))).toBe(false);
    expect(answerCall?.view.messages.map((message) => message.role)).toEqual(['user', 'user', 'user']);
    expect(answerCall?.view.messages[0]?.text).toBe('old user one');
    expect(answerCall?.view.messages[1]?.text).toContain('Oversized prompt summary.');
    const trimmed = answerCall?.view.messages[2]?.text ?? '';
    expect(trimmed).toContain('keep-this-pending-bounded:');
    expect(trimmed).toContain(':TAIL_END');
    expect(trimmed).toContain('Treat this as an excerpt, not the complete input');
    expect(trimmed.length).toBeLessThan(oversizedPrompt.length);
    expect(eventIndex(events, 'compaction.completed')).toBeGreaterThanOrEqual(0);
    expect(ctx.get(IAgentStateService).get(fullCompactionLastCompactedTokenCountKey)).toBeLessThanOrEqual(6_800);
    await ctx.expectResumeMatches();
  });

  it('recovers from provider context overflow caused by an oversized pending prompt in a single compaction', async () => {
    const ctx = await openTestAgent({
      model: model(),
      initialConfig: { providers: {}, loopControl: { compactionTriggerRatio: 0.85, reservedContextSize: 0 } },
    });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: {
        ...CATALOGUED_MODEL_CAPABILITIES,
        maxContextSize: 8_000,
      },
      tools: ['Read'],
    });
    model().script(withUsage({ input: 1_000, output: 100 }, say('first reply')));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'first-turn-anchor' }] });
    await ctx.untilTurnEnd();

    const hugePrompt = `BEGIN_LOG ${'y'.repeat(30_000)} END_LOG`;
    model().script(
      httpError(400, { message: 'Context length exceeded', requestId: 'req-huge-tail-overflow' }),
      say('Recovered from huge tail.'),
    );
    model().lane('compaction').script(say('Summary before huge tail.'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: hugePrompt }] });
    const events = await ctx.untilTurnEnd();

    expect(model().requests('compaction')).toHaveLength(1);
    expect(model().requests('main')).toHaveLength(3);
    const recovered = model().requests('main').at(-1)!;
    expect(recovered.view.messages[0]?.text).toBe('first-turn-anchor');
    expect(sentTexts(recovered).some((text) => text.includes('Summary before huge tail.'))).toBe(true);
    const lastText = recovered.view.messages.at(-1)?.text ?? '';
    expect(lastText).toContain('BEGIN_LOG');
    expect(lastText).toContain('END_LOG');
    expect(lastText).toContain('Treat this as an excerpt, not the complete input');
    expect(eventIndex(events, 'turn.ended')).toBeGreaterThanOrEqual(0);
    expect(events).toContainEqual(
      expect.objectContaining({
        event: 'turn.ended',
        args: expect.objectContaining({ reason: 'completed' }),
      }),
    );
    await ctx.expectResumeMatches();
  });

  it('exempts injections that arrive during a budget-trimming compaction and replays identically', async () => {
    const ctx = await openTestAgent({
      model: model(),
      initialConfig: { providers: {}, loopControl: { compactionTriggerRatio: 0.6, reservedContextSize: 4_000 } },
    });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: {
        ...CATALOGUED_MODEL_CAPABILITIES,
        maxContextSize: 20_000,
      },
      tools: SNAPSHOT_VISIBLE_TOOLS,
    });
    ctx.appendExchange(1, 'first-anchor', 'first reply', 5_000);
    ctx.appendExchange(1, `middle ${'m'.repeat(20_000)}`, 'middle reply', 13_000);
    model().lane('compaction').script(held('trimming-compaction', say('Trimmed summary.')));
    const completed = ctx.once('compaction.completed');

    await ctx.rpc.beginCompaction({});
    await model().hold('trimming-compaction').reached();
    ctx.appendSystemReminder('LATE-EXEMPT-NOTIFICATION', { kind: 'injection', variant: 'race-notification' });
    model().hold('trimming-compaction').release();
    await completed;

    const history = ctx.context.messages();
    expect(history[0]?.content).toEqual([{ type: 'text', text: 'first-anchor' }]);
    expect(history.at(-1)?.attributes?.origin).toEqual({ kind: 'injection', variant: 'race-notification' });
    expect(history.at(-1)?.content).toEqual([{ type: 'text', text: '<system-reminder>\nLATE-EXEMPT-NOTIFICATION\n</system-reminder>' }]);
    expect(history.map((message) => message.content.map((part) => part.type === 'text' ? part.text : '').join('')).join('\n')).not.toContain('middle mmm');
    expect(ctx.get(IAgentStateService).get(fullCompactionLastCompactedTokenCountKey)).toBeLessThanOrEqual(12_000);
    await ctx.expectResumeMatches();
  });

  it('does not trigger auto compaction from pending tokens below the latest assistant usage threshold', async () => {
    const ctx = await openTestAgent({ model: model() });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: {
        ...CATALOGUED_MODEL_CAPABILITIES,
        maxContextSize: 1_000_000,
      },
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 840_000);
    const pendingPrompt = `ratio-pending-verbatim:${'x'.repeat(60_000)}`;

    model().script(say('I can answer the ratio pending prompt.'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: pendingPrompt }] });
    await ctx.untilTurnEnd();

    expect(model().requests('compaction')).toHaveLength(0);
    expect(model().requests()).toHaveLength(1);
    expect(
      sentTexts(model().request(0)).some((text) => text.includes('ratio-pending-verbatim')),
    ).toBe(true);

    await ctx.expectResumeMatches();
  });

  it('compacts and retries when provider context overflow follows an earlier LLM retry', async () => {
    model().script(
      httpError(429, { message: 'first attempt rate limited', requestId: 'req-first-429', retryAfterMs: 1 }),
      httpError(400, { message: 'Context length exceeded', requestId: 'req-context-overflow' }),
      say('Recovered after overflow compaction.'),
    );
    model().lane('compaction').script(say('Overflow compacted summary.'));
    const ctx = await openTestAgent({ model: model() });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.newEvents();

    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Retry after provider overflow' }] });
    const events = await ctx.untilTurnEnd();

    const inputs = model().requests().map(requestHistorySnapshot);

    expect(model().requests().length).toBe(4);
    expect(events).toContainEqual(
      expect.objectContaining({
        event: 'compaction.started',
        args: expect.objectContaining({ trigger: 'auto' }),
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        event: 'compaction.completed',
        args: expect.objectContaining({
          result: expect.objectContaining({
            summary: 'Overflow compacted summary.',
            compactedCount: 2,
          }),
        }),
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        event: 'turn.ended',
        args: expect.objectContaining({ turnId: 0, reason: 'completed' }),
      }),
    );
    expect(inputs).toMatchInlineSnapshot(`
      [
        [
          "user: old user one",
          "assistant: old assistant one",
          "user: Retry after provider overflow",
        ],
        [
          "user: old user one",
          "assistant: old assistant one",
          "user: Retry after provider overflow",
        ],
        [
          "user: old user one",
          "assistant: old assistant one",
          "user: You are about to run out of context. Create a handoff summary for the
      model that will resume this conversation after the earlier conversation is
      cleared.

      --- This message is a direct task, not part of the above conversation ---

      CRITICAL: Respond with TEXT ONLY wrapped in <summary>...</summary> tags. Do NOT call any tools — tool calls are disabled during compaction and will be rejected. Even if the last message above is an unanswered user question or an unfinished step, do NOT answer or execute it; your only job right now is to summarize the conversation state.

      Do not impose rigid section headings; let the shape follow the task. Write it
      in the same language the conversation has been using — do not switch to English
      just because these instructions happen to be in English.

      Make the summary self-sufficient: the next turn will see only the preserved
      messages (earlier user inputs and, when it fits, the most recent assistant step
      with its tool results kept verbatim after your summary) and this summary — every
      other assistant message, tool call, and tool result above will be gone. Summarize
      only what you see above. Any step kept verbatim has been left out of this
      request. Treat omitted tool results as unknown. In your own words, preserve:

      - What the latest request is actually asking for: your reading of its intent and
        any ambiguity you have already resolved — not a re-transcription, since what
        fits is kept verbatim in the preserved messages. But those kept messages are
        size-capped, so a long request is truncated there: if the latest request is
        large (a big paste or file), preserve the parts at risk of being dropped —
        above all the actual ask. If several requests are in play, say which one governs
        the next move, and re-quote any still-relevant earlier request that may have
        scrolled out of the kept messages.
      - The instructions and constraints in force (user preferences, project rules,
        environment and tooling limits), keeping decisions you have already settled
        (what you chose and why) separate from questions still open, so you neither
        silently reopen a closed choice nor treat an undecided point as decided.
      - What has actually been done across the conversation (including earlier
        completed requests and any prior summary above), at high fidelity: keep the
        exact commands that were run, the exact file paths touched, and whether each
        succeeded or failed — and the results themselves, not just the commands: the
        concrete values returned, the key lines or error text, the schema or signature
        a lookup revealed, since re-running to recover them may be slow or impossible.
        Keep only the final working version of any code; drop intermediate attempts
        and already-resolved errors.
      - What you still don't know: context the next step depends on that this
        conversation never established — files or paths referenced but not yet read,
        schemas or APIs assumed but unseen, questions the user has not answered. Name
        these gaps so the next turn goes and checks them instead of assuming.
      - The forward plan — and this is the moment to invest in it. Right now you
        hold more context on this task than you ever will again; the next turn
        resumes with less, so the plan you commit here is the one it will follow.
        Give the exact next command or tool call, but don't stop at the next step:
        set out the remaining sequence to finish, the decisions you have already
        made for those upcoming steps (so the next turn doesn't reopen them), the
        obstacles or edge cases you can already foresee and how you mean to handle
        them, and any work you can commit to now — the exact patch or query you
        already know you will produce. Anything you settle here is one less thing the
        next turn must rediscover.

      This conversation's event log stays on disk and a recovery pointer is appended below this summary automatically, so you need not reproduce long outputs verbatim — keep exact identifiers, key values and error lines, and name anything the next turn should look up.

      Your TODO list is re-attached automatically below this summary from its live
      source, so do not transcribe it — copying it wastes space and can contradict the
      live version. What that list cannot hold is the reasoning between tasks — why one
      was reordered or dropped, or a decision on one that constrains another — so
      record that instead.

      Be honest about uncertainty. If an earlier step claimed something was done but
      was never verified (tests "passing", a fix "working", a file "created"), say so
      plainly and treat it as unverified rather than fact — re-check before relying
      on it. Likewise, if the code a check covers changed after it passed, mark that
      result as unverified.

      Keep the summary proportional to the conversation: a long session warrants
      detail, while a trivial exchange needs only a sentence or two.

      Wrap your entire handoff summary inside <summary>...</summary> tags and output nothing outside those tags. Respond with text only — do NOT call any tools; you already have everything you need in the conversation history.",
        ],
        [
          "user: old user one",
          "user: The conversation so far has been compacted to free up context. What follows is your own working summary of this task — use it to continue your train of thought rather than starting over. Do not redo work it reports as done or re-run checks it reports as passed; check anything it marks as unverified before relying on it. Any user messages earlier in this context are preserved verbatim from the compacted conversation; where a system-reminder note among them marks an omitted middle section, the user messages it replaced are covered by this summary. The summary records which earlier requests were already addressed; do not re-ask for information it contains. It preserves conclusions, not live tool state. Re-establish transient state (open files, command statuses, background work) with your tools rather than trusting values that may predate it. Where a kept message is newer than the summary, follow the newer message. If something you need is genuinely missing, recover it with tools or ask the user; do not guess.
      Overflow compacted summary.",
          "user: Retry after provider overflow",
        ],
      ]
    `);
    await ctx.expectResumeMatches();
  });

  it('recovers from compaction-request overflow under the measured token-counting strategy', async () => {
    model().script(
      httpError(400, { message: 'Context length exceeded', requestId: 'req-measured-overflow' }),
      say('Recovered under measured.'),
    );
    model().lane('compaction').script(
      httpError(400, { message: 'Context length exceeded', requestId: 'req-measured-shrink' }),
      say('Measured-strategy compacted summary.'),
    );
    const ctx = await openTestAgent({
      model: model(),
      initialConfig: {
        providers: {},
        tokenCounting: { strategy: 'measured' },
      },
    });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    ctx.appendExchange(1, 'old user zero', 'old assistant zero', 20);
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.newEvents();

    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Retry after measured overflow' }] });
    const events = await ctx.untilTurnEnd();

    const compactionInputLengths = model().requests('compaction').map((request) => request.view.messages.length);

    expect(model().requests().length).toBe(4);
    expect(compactionInputLengths).toHaveLength(2);
    expect(compactionInputLengths[1]!).toBeLessThan(compactionInputLengths[0]!);
    expect(events).toContainEqual(
      expect.objectContaining({
        event: 'compaction.completed',
        args: expect.objectContaining({
          result: expect.objectContaining({
            summary: 'Measured-strategy compacted summary.',
          }),
        }),
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        event: 'turn.ended',
        args: expect.objectContaining({ turnId: 0, reason: 'completed' }),
      }),
    );
    await ctx.expectResumeMatches();
  });

  it('remembers the observed provider context window after overflow', async () => {
    model().script(
      httpError(400, { message: 'Context length exceeded', requestId: 'req-observed-window' }),
      say('Recovered after observed overflow.'),
      say('Answered after observed-window precompaction.'),
    );
    model().lane('compaction').script(say('Observed recovery summary.'), say('Observed preemptive summary.'));
    const ctx = await openTestAgent({ model: model() });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: {
        ...CATALOGUED_MODEL_CAPABILITIES,
        maxContextSize: 200_000,
      },
      tools: SNAPSHOT_VISIBLE_TOOLS,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.newEvents();

    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'learn observed window' }] });
    await ctx.untilTurnEnd();
    expect(model().requests().length).toBe(3);

    ctx.appendExchange(2, 'near observed user', 'near observed assistant', 120_000);
    ctx.newEvents();
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'use observed window' }] });
    const events = await ctx.untilTurnEnd();

    expect(model().requests().length).toBe(5);
    expect(eventIndex(events, 'turn.step.started')).toBeLessThan(
      eventIndex(events, 'compaction.started'),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        event: 'compaction.completed',
        args: expect.objectContaining({
          result: expect.objectContaining({
            summary: 'Observed preemptive summary.',
          }),
        }),
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        event: 'turn.ended',
        args: expect.objectContaining({ turnId: 1, reason: 'completed' }),
      }),
    );
    await ctx.expectResumeMatches();
  });

  it('triggers preemptive compaction against the declared input cap, not the total window', async () => {
    model().script(say('Answered after input-cap compaction.'));
    model().lane('compaction').script(say('Preemptive summary under the input cap.'));
    const ctx = await openTestAgent({ model: model() });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: {
        ...CATALOGUED_MODEL_CAPABILITIES,
        maxContextSize: 200_000,
        maxInputSize: 150_000,
      },
      tools: SNAPSHOT_VISIBLE_TOOLS,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 160_000);
    ctx.newEvents();

    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'continue' }] });
    const events = await ctx.untilTurnEnd();

    expect(model().requests().length).toBe(2);
    expect(events).toContainEqual(
      expect.objectContaining({ event: 'compaction.started' }),
    );
  });

  it('honors the observed provider window over a declared input cap', async () => {
    model().script(
      httpError(400, { message: 'Context length exceeded', requestId: 'req-observed-window' }),
      say('Recovered after observed overflow.'),
      say('Answered after observed-window precompaction.'),
    );
    model().lane('compaction').script(say('Observed recovery summary.'), say('Observed preemptive summary.'));
    const ctx = await openTestAgent({ model: model() });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: {
        ...CATALOGUED_MODEL_CAPABILITIES,
        maxContextSize: 200_000,
        maxInputSize: 150_000,
      },
      tools: SNAPSHOT_VISIBLE_TOOLS,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.newEvents();

    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'learn observed window' }] });
    await ctx.untilTurnEnd();
    expect(model().requests().length).toBe(3);

    ctx.appendExchange(2, 'near observed user', 'near observed assistant', 120_000);
    ctx.newEvents();
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'use observed window' }] });
    const events = await ctx.untilTurnEnd();

    expect(model().requests().length).toBe(5);
    expect(eventIndex(events, 'turn.step.started')).toBeLessThan(
      eventIndex(events, 'compaction.started'),
    );
  });

  it('recovers from plain 413 when estimated request is over effective max', async () => {
    model().lane('compaction').script(
      httpError(413, { message: 'Request Entity Too Large', requestId: 'req-plain-413' }),
      say('Plain 413 compacted summary.'),
    );
    model().script(
      httpError(413, { message: 'Request Entity Too Large', requestId: 'req-main-plain-413' }),
      say('Recovered after plain 413 compaction.'),
    );
    const ctx = await openTestAgent({ model: model() });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: {
        ...CATALOGUED_MODEL_CAPABILITIES,
        maxContextSize: 200_000,
      },
    });
    ctx.appendExchange(1, 'old user zero', 'old assistant zero', 120_000);
    ctx.appendExchange(1, 'old user one', 'old assistant one', 120_000);
    ctx.newEvents();

    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Retry after plain 413' }] });
    const events = await ctx.untilTurnEnd();

    expect(model().requests().length).toBe(4);
    expect(events).toContainEqual(
      expect.objectContaining({
        event: 'compaction.started',
        args: expect.objectContaining({ trigger: 'auto' }),
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        event: 'compaction.completed',
        args: expect.objectContaining({
          result: expect.objectContaining({
            summary: 'Plain 413 compacted summary.',
            compactedCount: 3,
            droppedCount: 1,
          }),
        }),
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        event: 'turn.ended',
        args: expect.objectContaining({ turnId: 0, reason: 'completed' }),
      }),
    );
    await ctx.expectResumeMatches();
  });

  it('gives up after three compactions when the model keeps rejecting the context', async () => {
    const rejected = () => httpError(400, { message: 'context length exceeded', code: 'context_length_exceeded' });
    model().script(rejected(), rejected(), rejected(), rejected());
    model().lane('compaction').script(say('One.'), say('Two.'), say('Three.'));
    const ctx = await openTestAgent({ model: model() });
    ctx.configure({ provider: CATALOGUED_PROVIDER, modelCapabilities: CATALOGUED_MODEL_CAPABILITIES });
    ctx.appendExchange(1, 'old user', 'old assistant', 1000);
    ctx.newEvents();

    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Go on' }] });
    const events = await ctx.untilTurnEnd();

    expect(events.filter((entry) => (entry as { event?: unknown }).event === 'compaction.completed')).toHaveLength(3);
    expect(events).toContainEqual(
      expect.objectContaining({
        event: 'turn.ended',
        args: expect.objectContaining({ reason: 'failed', error: expect.objectContaining({ code: 'context.overflow' }) }),
      }),
    );
  });

  it('does not compact plain 413 when estimated request is small', async () => {
    model().script(httpError(413, { message: 'Request Entity Too Large', requestId: 'req-small-413' }));
    const ctx = await openTestAgent({ model: model() });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: {
        ...CATALOGUED_MODEL_CAPABILITIES,
        maxContextSize: 200_000,
      },
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.newEvents();

    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'small prompt' }] });
    const events = await ctx.untilTurnEnd();

    expect(eventIndex(events, 'compaction.started')).toBe(-1);
    expect(events).toContainEqual(
      expect.objectContaining({
        event: 'turn.ended',
        args: expect.objectContaining({ turnId: 0, reason: 'failed' }),
      }),
    );
    await ctx.expectResumeMatches();
  });

  it('does not reset the step budget after provider context overflow compaction', async () => {
    model().script(httpError(400, { message: 'Context length exceeded', requestId: 'req-budget-overflow' }));
    model().lane('compaction').script(say('Budget compacted summary.'));
    const ctx = await openTestAgent({
      model: model(),
      initialConfig: {
        providers: {},
        loopControl: { maxStepsPerTurn: 1 },
      },
    });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.newEvents();

    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Retry after provider overflow' }] });
    const events = await ctx.untilTurnEnd();

    expect(model().requests().length).toBe(2);
    expect(events).toContainEqual(
      expect.objectContaining({
        event: 'turn.ended',
        args: expect.objectContaining({
          reason: 'failed',
          error: expect.objectContaining({
            code: 'loop.max_steps_exceeded',
            details: expect.objectContaining({
              maxSteps: 1,
            }),
          }),
        }),
      }),
    );
    await ctx.expectResumeMatches();
  });

  it('preserves thinking effort when compacting after provider context overflow', async () => {
    const records: TelemetryRecord[] = [];
    model().script(
      httpError(400, { message: 'Context length exceeded', requestId: 'req-thinking-context-overflow' }),
      say('Recovered after thinking compaction.'),
    );
    model().lane('compaction').script(say('Thinking compacted summary.'));
    const ctx = await openTestAgent({ model: model(), telemetry: recordingTelemetry(records) });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    ctx.get(IAgentLoopService).update({ thinkingLevel: 'high' });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.newEvents();

    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Retry with thinking preserved' }] });
    await ctx.untilTurnEnd();

    const thinkingEfforts = model().requests().map((request) => (request.body as { thinking: { type: string } }).thinking.type);

    expect(model().requests().length).toBe(3);
    expect(thinkingEfforts).toEqual(['enabled', 'enabled', 'enabled']);
    expect(records).toContainEqual({
      event: 'compaction_finished',
      properties: expect.objectContaining({
        agent_id: 'main',
        turn_id: expect.any(Number),
        source: 'auto',
        thinking_effort: 'on',
      }),
    });
  });

  it('compacts provider overflow when model context size is unknown', async () => {
    model().script(
      httpError(400, { message: 'Context length exceeded', requestId: 'req-unknown-context' }),
      say('Recovered with unknown context size.'),
    );
    model().lane('compaction').script(say('Unknown window compacted summary.'));
    const ctx = await openTestAgent({ model: model() });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    const modelResolver = ctx.modelResolver;
    if (modelResolver === undefined) throw new Error('Expected model provider');
    const get = modelResolver.get.bind(modelResolver);
    modelResolver.get = (id: string) => {
      const resolved = get(id);
      Object.defineProperty(resolved.spec, 'capability', { value: undefined });
      return resolved;
    };
    expect(ctx.get(IAgentLoopService).data().modelCapabilities.max_context_tokens).toBe(0);
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.newEvents();

    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Retry without known model window' }] });
    const events = await ctx.untilTurnEnd();

    const compactionMaxCompletionTokens = model().requests('compaction').map(maxCompletionTokens);

    expect(model().requests().length).toBe(3);
    expect(compactionMaxCompletionTokens).toEqual([128 * 1024]);
    expect(events).toContainEqual(
      expect.objectContaining({
        event: 'compaction.started',
        args: expect.objectContaining({ trigger: 'auto' }),
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        event: 'compaction.completed',
        args: expect.objectContaining({
          result: expect.objectContaining({
            summary: 'Unknown window compacted summary.',
            compactedCount: 2,
          }),
        }),
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        event: 'turn.ended',
        args: expect.objectContaining({ turnId: 0, reason: 'completed' }),
      }),
    );
  });

  it('honors completion budget env hard caps during compaction', async () => {
    vi.stubEnv('KIMI_MODEL_MAX_COMPLETION_TOKENS', '8192');
    model().script(httpError(400, { message: 'Context length exceeded', requestId: 'req-hard-cap' }), say('Recovered with hard cap.'));
    model().lane('compaction').script(say('Hard cap compacted summary.'));
    const ctx = await openTestAgent({ model: model() });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.newEvents();

    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Retry with hard cap' }] });
    await ctx.untilTurnEnd();

    const compactionMaxCompletionTokens = model().requests('compaction').map(maxCompletionTokens);

    expect(model().requests().length).toBe(3);
    expect(compactionMaxCompletionTokens).toEqual([8192]);
  });

  it.each(['0', '-1'])(
    'honors completion budget env opt-out (%s) during compaction',
    async (maxCompletionTokens) => {
      vi.stubEnv('KIMI_MODEL_MAX_COMPLETION_TOKENS', maxCompletionTokens);
      model().script(httpError(400, { message: 'Context length exceeded', requestId: 'req-opt-out' }), say('Recovered with opt-out.'));
      model().lane('compaction').script(say('Opt-out compacted summary.'));
      const ctx = await openTestAgent({ model: model() });
      ctx.configure({
        provider: CATALOGUED_PROVIDER,
        modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
      });
      ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
      ctx.newEvents();

      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Retry with opt-out' }] });
      await ctx.untilTurnEnd();

      expect(model().requests().length).toBe(3);
      expect(model().requests('compaction').map((request) => (request.body as { max_completion_tokens?: number }).max_completion_tokens)).toEqual([undefined]);
    },
  );

  it('honors maxOutputSize from model config during compaction', async () => {
    model().script(httpError(400, { message: 'Context length exceeded', requestId: 'req-max-output' }), say('Recovered with max output.'));
    model().lane('compaction').script(say('Max output compacted summary.'));
    const ctx = await openTestAgent({ model: model() });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    const models = (ctx as unknown as MutableKimiConfig).kimiConfig.models;
    models![CATALOGUED_PROVIDER.model] = {
      ...models![CATALOGUED_PROVIDER.model]!,
      maxOutputSize: 64_000,
    };
    ctx.notifyModelConfigChanged();
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.newEvents();

    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Retry with max output' }] });
    await ctx.untilTurnEnd();

    const compactionMaxCompletionTokens = model().requests('compaction').map(maxCompletionTokens);

    expect(model().requests().length).toBe(3);
    expect(compactionMaxCompletionTokens).toEqual([64_000]);
  });

  it('uses default 128k hardCap when maxOutputSize is not configured', async () => {
    model().script(
      httpError(400, { message: 'Context length exceeded', requestId: 'req-default-cap' }),
      say('Recovered with default cap.'),
    );
    model().lane('compaction').script(say('Default cap compacted summary.'));
    const ctx = await openTestAgent({ model: model() });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.newEvents();

    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Retry with default cap' }] });
    await ctx.untilTurnEnd();

    const compactionMaxCompletionTokens = model().requests('compaction').map(maxCompletionTokens);

    expect(model().requests().length).toBe(3);
    expect(compactionMaxCompletionTokens).toEqual([128 * 1024]);
  });

  it('ignores filtered assistant placeholders when checking the retained overflow suffix', async () => {
    model().lane('compaction').script(
      httpError(400, { message: 'Context length exceeded', requestId: 'req-placeholder-boundary' }),
      say('Placeholder compacted summary.'),
    );
    model().script(say('Recovered after ignoring the placeholder.'));
    const ctx = await openTestAgent({
      model: model(),
      initialConfig: { loopControl: { reservedContextSize: 262_144 - 19_000 } },
    });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: {
        ...CATALOGUED_MODEL_CAPABILITIES,
        maxContextSize: 262_144,
      },
    });
    ctx.appendExchange(1, 'old user zero', 'old assistant zero', 18_800);
    ctx.appendExchange(2, 'old user one', 'old assistant one', 20_000);
    const promptThatFitsWithoutPlaceholder = 'x'.repeat(40);
    ctx.newEvents();

    await ctx.rpc.prompt({ input: [{ type: 'text', text: promptThatFitsWithoutPlaceholder }] });
    const events = await ctx.untilTurnEnd();

    const inputs = model().requests().map(requestHistorySnapshot);

    expect(model().requests().length).toBe(3);
    expect(events).toContainEqual(
      expect.objectContaining({
        event: 'compaction.started',
        args: expect.objectContaining({ trigger: 'auto' }),
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        event: 'compaction.completed',
        args: expect.objectContaining({
          result: expect.objectContaining({
            summary: 'Placeholder compacted summary.',
            compactedCount: 4,
            droppedCount: 2,
          }),
        }),
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        event: 'turn.ended',
        args: expect.objectContaining({ turnId: 0, reason: 'completed' }),
      }),
    );
    expect(inputs).toMatchInlineSnapshot(`
      [
        [
          "user: old user zero",
          "assistant: old assistant zero",
          "user: old user one",
          "assistant: old assistant one",
          "user: You are about to run out of context. Create a handoff summary for the
      model that will resume this conversation after the earlier conversation is
      cleared.

      --- This message is a direct task, not part of the above conversation ---

      CRITICAL: Respond with TEXT ONLY wrapped in <summary>...</summary> tags. Do NOT call any tools — tool calls are disabled during compaction and will be rejected. Even if the last message above is an unanswered user question or an unfinished step, do NOT answer or execute it; your only job right now is to summarize the conversation state.

      Do not impose rigid section headings; let the shape follow the task. Write it
      in the same language the conversation has been using — do not switch to English
      just because these instructions happen to be in English.

      Make the summary self-sufficient: the next turn will see only the preserved
      messages (earlier user inputs and, when it fits, the most recent assistant step
      with its tool results kept verbatim after your summary) and this summary — every
      other assistant message, tool call, and tool result above will be gone. Summarize
      only what you see above. Any step kept verbatim has been left out of this
      request. Treat omitted tool results as unknown. In your own words, preserve:

      - What the latest request is actually asking for: your reading of its intent and
        any ambiguity you have already resolved — not a re-transcription, since what
        fits is kept verbatim in the preserved messages. But those kept messages are
        size-capped, so a long request is truncated there: if the latest request is
        large (a big paste or file), preserve the parts at risk of being dropped —
        above all the actual ask. If several requests are in play, say which one governs
        the next move, and re-quote any still-relevant earlier request that may have
        scrolled out of the kept messages.
      - The instructions and constraints in force (user preferences, project rules,
        environment and tooling limits), keeping decisions you have already settled
        (what you chose and why) separate from questions still open, so you neither
        silently reopen a closed choice nor treat an undecided point as decided.
      - What has actually been done across the conversation (including earlier
        completed requests and any prior summary above), at high fidelity: keep the
        exact commands that were run, the exact file paths touched, and whether each
        succeeded or failed — and the results themselves, not just the commands: the
        concrete values returned, the key lines or error text, the schema or signature
        a lookup revealed, since re-running to recover them may be slow or impossible.
        Keep only the final working version of any code; drop intermediate attempts
        and already-resolved errors.
      - What you still don't know: context the next step depends on that this
        conversation never established — files or paths referenced but not yet read,
        schemas or APIs assumed but unseen, questions the user has not answered. Name
        these gaps so the next turn goes and checks them instead of assuming.
      - The forward plan — and this is the moment to invest in it. Right now you
        hold more context on this task than you ever will again; the next turn
        resumes with less, so the plan you commit here is the one it will follow.
        Give the exact next command or tool call, but don't stop at the next step:
        set out the remaining sequence to finish, the decisions you have already
        made for those upcoming steps (so the next turn doesn't reopen them), the
        obstacles or edge cases you can already foresee and how you mean to handle
        them, and any work you can commit to now — the exact patch or query you
        already know you will produce. Anything you settle here is one less thing the
        next turn must rediscover.

      This conversation's event log stays on disk and a recovery pointer is appended below this summary automatically, so you need not reproduce long outputs verbatim — keep exact identifiers, key values and error lines, and name anything the next turn should look up.

      Your TODO list is re-attached automatically below this summary from its live
      source, so do not transcribe it — copying it wastes space and can contradict the
      live version. What that list cannot hold is the reasoning between tasks — why one
      was reordered or dropped, or a decision on one that constrains another — so
      record that instead.

      Be honest about uncertainty. If an earlier step claimed something was done but
      was never verified (tests "passing", a fix "working", a file "created"), say so
      plainly and treat it as unverified rather than fact — re-check before relying
      on it. Likewise, if the code a check covers changed after it passed, mark that
      result as unverified.

      Keep the summary proportional to the conversation: a long session warrants
      detail, while a trivial exchange needs only a sentence or two.

      Wrap your entire handoff summary inside <summary>...</summary> tags and output nothing outside those tags. Respond with text only — do NOT call any tools; you already have everything you need in the conversation history.",
        ],
        [
          "user: old user one",
          "assistant: old assistant one",
          "user: You are about to run out of context. Create a handoff summary for the
      model that will resume this conversation after the earlier conversation is
      cleared.

      --- This message is a direct task, not part of the above conversation ---

      CRITICAL: Respond with TEXT ONLY wrapped in <summary>...</summary> tags. Do NOT call any tools — tool calls are disabled during compaction and will be rejected. Even if the last message above is an unanswered user question or an unfinished step, do NOT answer or execute it; your only job right now is to summarize the conversation state.

      Do not impose rigid section headings; let the shape follow the task. Write it
      in the same language the conversation has been using — do not switch to English
      just because these instructions happen to be in English.

      Make the summary self-sufficient: the next turn will see only the preserved
      messages (earlier user inputs and, when it fits, the most recent assistant step
      with its tool results kept verbatim after your summary) and this summary — every
      other assistant message, tool call, and tool result above will be gone. Summarize
      only what you see above. Any step kept verbatim has been left out of this
      request. Treat omitted tool results as unknown. In your own words, preserve:

      - What the latest request is actually asking for: your reading of its intent and
        any ambiguity you have already resolved — not a re-transcription, since what
        fits is kept verbatim in the preserved messages. But those kept messages are
        size-capped, so a long request is truncated there: if the latest request is
        large (a big paste or file), preserve the parts at risk of being dropped —
        above all the actual ask. If several requests are in play, say which one governs
        the next move, and re-quote any still-relevant earlier request that may have
        scrolled out of the kept messages.
      - The instructions and constraints in force (user preferences, project rules,
        environment and tooling limits), keeping decisions you have already settled
        (what you chose and why) separate from questions still open, so you neither
        silently reopen a closed choice nor treat an undecided point as decided.
      - What has actually been done across the conversation (including earlier
        completed requests and any prior summary above), at high fidelity: keep the
        exact commands that were run, the exact file paths touched, and whether each
        succeeded or failed — and the results themselves, not just the commands: the
        concrete values returned, the key lines or error text, the schema or signature
        a lookup revealed, since re-running to recover them may be slow or impossible.
        Keep only the final working version of any code; drop intermediate attempts
        and already-resolved errors.
      - What you still don't know: context the next step depends on that this
        conversation never established — files or paths referenced but not yet read,
        schemas or APIs assumed but unseen, questions the user has not answered. Name
        these gaps so the next turn goes and checks them instead of assuming.
      - The forward plan — and this is the moment to invest in it. Right now you
        hold more context on this task than you ever will again; the next turn
        resumes with less, so the plan you commit here is the one it will follow.
        Give the exact next command or tool call, but don't stop at the next step:
        set out the remaining sequence to finish, the decisions you have already
        made for those upcoming steps (so the next turn doesn't reopen them), the
        obstacles or edge cases you can already foresee and how you mean to handle
        them, and any work you can commit to now — the exact patch or query you
        already know you will produce. Anything you settle here is one less thing the
        next turn must rediscover.

      This conversation's event log stays on disk and a recovery pointer is appended below this summary automatically, so you need not reproduce long outputs verbatim — keep exact identifiers, key values and error lines, and name anything the next turn should look up.

      Your TODO list is re-attached automatically below this summary from its live
      source, so do not transcribe it — copying it wastes space and can contradict the
      live version. What that list cannot hold is the reasoning between tasks — why one
      was reordered or dropped, or a decision on one that constrains another — so
      record that instead.

      Be honest about uncertainty. If an earlier step claimed something was done but
      was never verified (tests "passing", a fix "working", a file "created"), say so
      plainly and treat it as unverified rather than fact — re-check before relying
      on it. Likewise, if the code a check covers changed after it passed, mark that
      result as unverified.

      Keep the summary proportional to the conversation: a long session warrants
      detail, while a trivial exchange needs only a sentence or two.

      Wrap your entire handoff summary inside <summary>...</summary> tags and output nothing outside those tags. Respond with text only — do NOT call any tools; you already have everything you need in the conversation history.",
        ],
        [
          "user: old user zero",
          "user: old user one",
          "user: The conversation so far has been compacted to free up context. What follows is your own working summary of this task — use it to continue your train of thought rather than starting over. Do not redo work it reports as done or re-run checks it reports as passed; check anything it marks as unverified before relying on it. Any user messages earlier in this context are preserved verbatim from the compacted conversation; where a system-reminder note among them marks an omitted middle section, the user messages it replaced are covered by this summary. The summary records which earlier requests were already addressed; do not re-ask for information it contains. It preserves conclusions, not live tool state. Re-establish transient state (open files, command statuses, background work) with your tools rather than trusting values that may predate it. Where a kept message is newer than the summary, follow the newer message. If something you need is genuinely missing, recover it with tools or ask the user; do not guess.
      Placeholder compacted summary.",
          "user: xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
        ],
      ]
    `);
  });

  it('appends the todo list to the compaction summary', async () => {
    const todos = [
      { title: 'Fix the auth bug', status: 'in_progress' },
      { title: 'Add tests', status: 'pending' },
    ] as const;
    const ctx = await openTestAgent({ model: model() });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    await ctx.get(IAgentTodoService).replace(todos);
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 80);

    const compacted = new Promise<void>((resolve) => {
      ctx.emitter.once('full_compaction.complete', () => {
        resolve();
      });
    });
    const completed = ctx.once('compaction.completed');

    model().lane('compaction').script(say('Compacted summary.'));
    await ctx.rpc.beginCompaction({});
    await compacted;
    await completed;

    const history = ctx.compactHistory();
    expect(history).toHaveLength(5);
    expect(history[0]).toMatchObject({
      role: 'user',
      text: 'old user one',
    });
    expect(history[1]).toMatchObject({
      role: 'user',
      text: 'recent user two',
    });
    expect(history[2]).toMatchObject({
      role: 'user',
      text: expect.stringContaining(
        'Compacted summary.\n\n## TODO List\n  [in_progress] Fix the auth bug\n  [pending] Add tests',
      ),
    });
    expect(history[3]).toMatchObject({
      role: 'assistant',
      text: 'recent assistant two',
    });
    expect(history[4]).toMatchObject({
      role: 'user',
      text: buildCompactionContinuationText(),
    });
    expect(ctx.context.messages().at(-3)?.content[0]).toMatchObject({
      type: 'text',
      text: expect.stringContaining('The conversation so far has been compacted'),
    });
    expect(ctx.context.messages().at(-1)).toMatchObject({
      role: 'user',
      attributes: expect.objectContaining({
        origin: { kind: 'injection', variant: 'compaction_continuation' },
      }),
    });
    await ctx.expectResumeMatches();
  });

  it('fails without applying compaction when the summary requester returns an empty summary', async () => {
    const ctx = await openTestAgent({ model: model() });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    await ctx.get(IAgentTodoService).replace([{ title: 'Keep pending follow-up', status: 'in_progress' }]);
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 80);

    const invalidMessage = createAssistantMessage([{ type: 'text', text: '<summary>   </summary>' }], []) as SettledAssistantMessage;
    let generateCalls = 0;
    const nonCompliantRequester: FullLoopLlmRequester = {
      with: (() => nonCompliantRequester) as FullLoopLlmRequester['with'],
      request: () => {
        throw new Error('request() is not used by compaction');
      },
      generate: async () => {
        generateCalls += 1;
        return {
          type: 'done',
          message: invalidMessage,
          usage: emptyUsage(),
          finish: { finishReason: 'completed' as const, rawFinishReason: 'end_turn' },
        };
      },
    };
    const spy = vi.spyOn(ctx.get(IAgentLoopService), 'requester', 'get').mockReturnValue(nonCompliantRequester);
    const service = ctx.get(IAgentFullCompactionService);
    const failed = ctx.once('error');
    try {
      await ctx.rpc.beginCompaction({});
      await failed;
      await service.settled();
    } finally {
      spy.mockRestore();
    }

    expect(generateCalls).toBe(1);
    expect(ctx.allEvents.filter((event) => event.event === 'context.apply_compaction')).toEqual([]);
    expect(ctx.compactHistory()).toEqual([
      { role: 'user', text: 'old user one' },
      { role: 'assistant', text: 'old assistant one' },
      { role: 'user', text: 'recent user two' },
      { role: 'assistant', text: 'recent assistant two' },
    ]);
    expect(ctx.compactHistory().some((entry) => entry.text.includes('## TODO List'))).toBe(false);
  });
});

describe('FullCompaction context recovery pointer', () => {
  const newModel = useTestkitModels();
  const JOURNAL_HOME = '/home/user/.kimi-code';

  interface ApplyCompactionArgs {
    readonly summary?: string;
    readonly contextSummary?: string;
    readonly wireLines?: { readonly start: number; readonly end: number };
  }

  function locatedStorage(base: string): IFileSystemStorageService {
    const memory = new InMemoryStorageService();
    return new Proxy(memory, {
      get(target, property, receiver) {
        if (property === 'pathFor') {
          return (scope: string, key: string) => `${base}/${scope}/${key}`;
        }
        const value = Reflect.get(target, property, receiver) as unknown;
        return typeof value === 'function'
          ? (value as (...args: unknown[]) => unknown).bind(target)
          : value;
      },
    }) as unknown as IFileSystemStorageService;
  }

  async function recoveryAgent(
    ...inputs: readonly (TestAgentServiceOverride | TestAgentOptions)[]
  ) {
    const model = newModel();
    const ctx = await openTestAgent({ model }, ...inputs);
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
      tools: SNAPSHOT_VISIBLE_TOOLS,
    });
    return { ctx, model };
  }

  async function compactOnce(ctx: TestAgentContext, model: FakeModel, summary: string): Promise<void> {
    const completed = ctx.once('compaction.completed');
    model.lane('compaction').script(say(summary));
    await ctx.rpc.beginCompaction({});
    await completed;
  }

  function noteText(ctx: TestAgentContext): string {
    const part = ctx.context
      .messages()
      .findLast((message) => message.attributes?.origin?.kind === 'compaction_summary')?.content[0];
    return part?.type === 'text' ? part.text : '';
  }

  function applyCompactionRecords(ctx: TestAgentContext): ApplyCompactionArgs[] {
    return ctx.newEvents().flatMap((event) => {
      if (event === null || typeof event !== 'object') return [];
      const candidate = event as { type?: unknown; event?: unknown; args?: unknown };
      if (candidate.type !== '[wire]' || candidate.event !== 'context.apply_compaction') return [];
      return [candidate.args as ApplyCompactionArgs];
    });
  }

  it('appends the journal location and window line ranges to the model-facing note', async () => {
    const { ctx, model } = await recoveryAgent(appService(IFileSystemStorageService, locatedStorage(JOURNAL_HOME)));
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 40);

    await compactOnce(ctx, model, 'Compacted summary.');

    const [record] = applyCompactionRecords(ctx);
    expect(record?.wireLines).toEqual({ start: 1, end: expect.any(Number) });
    const end = record!.wireLines!.end;
    expect(end).toBeGreaterThan(1);
    const note = noteText(ctx);
    expect(note).toContain('Compacted summary.');
    expect(note).toContain('## Context Recovery');
    expect(note).toContain(`${JOURNAL_HOME}/`);
    expect(note).toContain('/wire.jsonl');
    expect(note).toContain(`window 1: lines 1–${String(end)}   ← the conversation this note summarizes`);
    expect(note).toContain(`window 2 (the one you are in now) starts at line ${String(end + 1)}`);
    expect(note).toContain('context.append_loop_event');
    expect(record?.summary).not.toContain('Context Recovery');
    expect(record?.contextSummary).toContain('Context Recovery');
    await ctx.expectResumeMatches();
  });

  it('lists every earlier window after repeated compactions', async () => {
    const { ctx, model } = await recoveryAgent(appService(IFileSystemStorageService, locatedStorage(JOURNAL_HOME)));
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    await compactOnce(ctx, model, 'First summary.');
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 40);
    await compactOnce(ctx, model, 'Second summary.');

    const [first, second] = applyCompactionRecords(ctx);
    const firstLines = first!.wireLines!;
    const secondLines = second!.wireLines!;
    expect(secondLines.start).toBe(firstLines.end + 1);
    expect(secondLines.end).toBeGreaterThan(secondLines.start);
    const note = noteText(ctx);
    expect(note).toContain(`window 1: lines 1–${String(firstLines.end)}\n`);
    expect(note).not.toContain(`window 1: lines 1–${String(firstLines.end)}   ←`);
    expect(note).toContain(
      `window 2: lines ${String(secondLines.start)}–${String(secondLines.end)}   ← the conversation this note summarizes`,
    );
    expect(note).toContain(`window 3 (the one you are in now) starts at line ${String(secondLines.end + 1)}`);
    await ctx.expectResumeMatches();
  });

  it('renders recovery windows over a journal carrying undo switch edges', async () => {
    const { ctx, model } = await recoveryAgent(appService(IFileSystemStorageService, locatedStorage(JOURNAL_HOME)));
    await ctx.restorePersisted();
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendTurnExchange('doomed user two', 'doomed assistant two', 40);
    await ctx.rpc.undoHistory({ count: 1 });
    ctx.appendExchange(3, 'recent user three', 'recent assistant three', 40);

    await compactOnce(ctx, model, 'Summary after undo.');

    const [record] = applyCompactionRecords(ctx);
    expect(record?.wireLines).toEqual({ start: 1, end: expect.any(Number) });
    const note = noteText(ctx);
    expect(note).toContain('## Context Recovery');
    expect(note).not.toContain('doomed user two');
    await ctx.expectResumeMatches();
  });

  it('records window line ranges but omits the pointer when the journal has no on-disk path', async () => {
    const { ctx, model } = await recoveryAgent();
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 40);

    await compactOnce(ctx, model, 'Compacted summary.');

    const [record] = applyCompactionRecords(ctx);
    expect(record?.wireLines).toEqual({ start: 1, end: expect.any(Number) });
    expect(noteText(ctx)).not.toContain('Context Recovery');
    expect(record?.contextSummary).not.toContain('Context Recovery');
  });

  it('starts the window after the latest context.clear record', async () => {
    const { ctx, model } = await recoveryAgent(appService(IFileSystemStorageService, locatedStorage(JOURNAL_HOME)));
    await ctx.restorePersisted();
    ctx.appendExchange(1, 'discarded user one', 'discarded assistant one', 20);
    ctx.clearContext();
    ctx.appendExchange(2, 'post-clear user two', 'post-clear assistant two', 40);

    await compactOnce(ctx, model, 'Post-clear summary.');

    const wire = ctx.get(IWireService);
    await wire.flush();
    let line = 0;
    let clearLine = 0;
    for await (const record of wire.readJournal()) {
      line += 1;
      if (record.type === 'context.clear') clearLine = line;
    }
    expect(clearLine).toBeGreaterThan(1);
    const [record] = applyCompactionRecords(ctx);
    expect(record?.wireLines?.start).toBe(clearLine + 1);
    expect(record!.wireLines!.end).toBeGreaterThan(clearLine);
    const note = noteText(ctx);
    expect(note).toContain(`window 1: lines ${String(clearLine + 1)}–`);
    expect(note).not.toContain('window 1: lines 1–');
  });

  it('counts the appended recovery footer into the compacted token floor', async () => {
    const withFooter = await recoveryAgent(
      appService(IFileSystemStorageService, locatedStorage(JOURNAL_HOME)),
    );
    const bare = await recoveryAgent();
    for (const { ctx, model } of [withFooter, bare]) {
      ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
      ctx.appendExchange(2, 'recent user two', 'recent assistant two', 40);
      await compactOnce(ctx, model, 'Compacted summary.');
    }

    const [footerRecord] = applyCompactionRecords(withFooter.ctx);
    const contextSummary = footerRecord!.contextSummary!;
    const footer = contextSummary.slice(contextSummary.indexOf('## Context Recovery'));
    expect(footer.length).toBeGreaterThan(0);
    const withFooterTokens = withFooter.ctx.tokenCounting.get().size;
    const bareTokens = bare.ctx.tokenCounting.get().size;
    const summaryOf = (ctx: TestAgentContext) =>
      ctx.context.messages().find((message) => message.attributes?.origin?.kind === 'compaction_summary')!;
    const summaryDelta =
      withFooter.ctx.get(ISessionTokenCountingService).estimateMessage(summaryOf(withFooter.ctx)) -
      bare.ctx.get(ISessionTokenCountingService).estimateMessage(summaryOf(bare.ctx));
    expect(withFooterTokens - bareTokens).toBe(summaryDelta);
    expect(summaryDelta).toBeGreaterThanOrEqual(
      withFooter.ctx.get(ISessionTokenCountingService).estimateText(footer),
    );
    expect(summaryDelta).toBeLessThanOrEqual(
      withFooter.ctx.get(ISessionTokenCountingService).estimateText(footer) + 1,
    );
  });

  it('tells the summarizer a recovery pointer follows the summary', () => {
    const withPointer = renderCompactionInstruction({});
    const withCustom = renderCompactionInstruction({ customInstruction: ' keep the API facts ' });

    expect(withPointer).toContain('a recovery pointer is appended below this summary automatically');
    expect(withPointer).toContain('one less thing the\n  next turn must rediscover.\n\nThis conversation');
    expect(withPointer).toContain('including earlier\n  completed requests and any prior summary above');
    expect(withPointer).not.toContain('omit anything that does not change the next');
    expect(withPointer).not.toContain('nearly finished exchange needs only a');
    expect(withPointer).not.toContain('format for the final answer');
    expect(withPointer).not.toContain('${');
    expect(withCustom).toContain('Optional user instruction:\nkeep the API facts');
  });
});

afterEach(() => {
  vi.useRealTimers();
});

function eventIndex(events: ReturnType<TestAgentContext['newEvents']>, type: string): number {
  return events.findIndex((event) => {
    if (typeof event !== 'object' || event === null) return false;
    return (event as { readonly event?: unknown }).event === type;
  });
}

function countEvents(events: ReturnType<TestAgentContext['newEvents']>, type: string): number {
  return events.filter((event) => {
    if (typeof event !== 'object' || event === null) return false;
    return (event as { readonly event?: unknown }).event === type;
  }).length;
}

function exactCompactionPrompt(workDir: string): string {
  return `cwd:${nativeResolve(workDir)}`;
}


function oauthTestAgentOptions(
  getAccessToken: (options?: { readonly force?: boolean }) => Promise<string>,
): {
  readonly initialConfig: TestAgentOptions['initialConfig'];
  readonly services: TestAgentServiceOverride;
} {
  return {
    initialConfig: {
      defaultModel: 'kimi-code',
      providers: {
        'managed:kimi-code': {
          type: 'google-genai',
          baseUrl: 'https://api.example/v1',
          oauth: { storage: 'file', key: 'oauth/kimi-code' },
        },
      },
      models: {
        'kimi-code': {
          provider: 'managed:kimi-code',
          model: 'kimi-for-coding',
          maxContextSize: 1_000_000,
        },
      },
    },
    services: appServices((reg) => {
      reg.defineInstance(IModelOAuthTokens, {
        _serviceBrand: undefined,
        hasCachedAccessToken: () => Promise.resolve(true),
        getAccessToken: (_provider, _oauthRef, options) =>
          getAccessToken(options?.force === true ? { force: true } : undefined),
      } satisfies IModelOAuthTokens);
    }),
  };
}

type MutableKimiConfig = {
  kimiConfig: {
    models?: Record<string, { maxOutputSize?: number }>;
  };
};

function textMessage(role: 'user' | 'assistant', text: string): Message {
  return role === 'assistant'
    ? { role, content: [{ type: 'text', text }], toolCalls: [] }
    : { role, content: [{ type: 'text', text }] };
}

function mcpTool(
  name: string,
  parameters: Record<string, unknown>,
): AgentCoreTool<Record<string, unknown>> {
  return stubNativeTool<Record<string, unknown>>({
    name,
    description: `${name} desc`,
    parameters,
    execute: () => ({ output: 'mcp ok' }),
  });
}

function countRequestMedia(request: ModelRequest): number {
  return request.view.messages.reduce(
    (count, message) => count + message.parts.filter((part) => part.type === 'image' || part.type === 'video').length,
    0,
  );
}

function requestHistorySnapshot(request: ModelRequest): string[] {
  return request.view.messages.map((message) => `${message.role}: ${normalizeInputText(message.text)}`);
}

function sentTexts(request: { readonly view: { readonly messages: readonly { readonly text: string }[] } } | undefined): string[] {
  return request?.view.messages.map((message) => message.text) ?? [];
}

function maxCompletionTokens(request: { readonly body: unknown } | undefined): number {
  const value = (request?.body as { readonly max_completion_tokens?: unknown } | undefined)?.max_completion_tokens;
  if (typeof value !== 'number') throw new Error(`expected max_completion_tokens in the request body, got ${JSON.stringify(value)}`);
  return value;
}

function messageText(message: Message | undefined): string {
  return message?.content.map((part) => (part.type === 'text' ? part.text : '')).join('') ?? '';
}

function hookPayloadLoggerCommand(logPath: string): string {
  const scriptPath = `${logPath}.cjs`;
  const script = [
    "const fs = require('node:fs');",
    "let input = '';",
    "process.stdin.on('data', (chunk) => { input += chunk; });",
    "process.stdin.on('end', () => {",
    `  fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify(JSON.parse(input)) + '\\n');`,
    '});',
  ].join('');
  writeFileSync(scriptPath, script);
  return `${JSON.stringify(process.execPath)} ${JSON.stringify(scriptPath)}`;
}

function readHookPayloads(logPath: string): Array<Record<string, unknown>> {
  if (!existsSync(logPath)) return [];
  const text = readFileSync(logPath, 'utf-8').trim();
  if (text.length === 0) return [];
  return text.split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
}

function normalizeInputText(text: string): string {
  return text.includes('first-person handoff note') ? '<compaction-instruction>' : text;
}

describe('prompt deferral during full compaction', () => {
  const model = useTestkitModel();

  it('defers a prompt submitted mid-compaction and replays it after completion', async () => {
    model().lane('compaction').script(held('deferred-compaction', say('Compacted summary.')));
    model().script(say('Deferred turn reply.'));
    const ctx = await openTestAgent({ model: model() });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 80);
    const completed = ctx.once('compaction.completed');

    await ctx.rpc.beginCompaction({});
    await model().hold('deferred-compaction').reached();
    const launch = await ctx.rpc.prompt({
      input: [{ type: 'text', text: 'deferred prompt' }],
    });
    expect(launch.acceptedAs).toBe('queue');

    model().hold('deferred-compaction').release();
    await completed;
    const events = await ctx.untilTurnEnd();

    expect(countEvents(events, 'compaction.cancelled')).toBe(0);
    expect(countEvents(events, 'compaction.completed')).toBe(1);
    expect(events).toContainEqual(
      expect.objectContaining({
        event: 'turn.ended',
        args: expect.objectContaining({ reason: 'completed' }),
      }),
    );
    expect(model().requests().length).toBe(2);
    const turnHistory = sentTexts(model().requests().at(-1));
    expect(turnHistory.some((text) => text.includes('Compacted summary.'))).toBe(true);
    expect(turnHistory).toContain('deferred prompt');
    await ctx.expectResumeMatches();
  });

  it('replays a prompt deferred during compaction after the compaction fails', async () => {
    model().lane('compaction').script(held('deferred-compaction', httpError(400, { message: 'compaction exploded' })));
    model().script(say('Recovered turn reply.'));
    const ctx = await openTestAgent({ model: model() });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 80);
    const cancelled = ctx.once('compaction.cancelled');

    await ctx.rpc.beginCompaction({});
    await model().hold('deferred-compaction').reached();
    const launch = await ctx.rpc.prompt({
      input: [{ type: 'text', text: 'deferred prompt' }],
    });
    expect(launch.acceptedAs).toBe('queue');

    model().hold('deferred-compaction').release();
    await cancelled;
    const events = await ctx.untilTurnEnd();

    expect(countEvents(events, 'compaction.completed')).toBe(0);
    expect(events).toContainEqual(
      expect.objectContaining({
        event: 'turn.ended',
        args: expect.objectContaining({ reason: 'completed' }),
      }),
    );
    expect(model().requests().length).toBe(2);
    const turnHistory = sentTexts(model().requests().at(-1));
    expect(turnHistory).toContain('deferred prompt');
    expect(turnHistory.some((text) => text.includes('Compacted'))).toBe(false);
    await ctx.expectResumeMatches();
  });
});

describe('turn-boundary manual compaction', () => {
  const model = useTestkitModel();
  const requestTexts = (requests: readonly Parameters<typeof sentTexts>[0][]): string[] =>
    requests.flatMap((request) => sentTexts(request));

  async function openConfiguredAgent(compactionTriggerRatio?: number) {
    const ctx = await openTestAgent({
      model: model(),
      ...(compactionTriggerRatio === undefined ? {} : { initialConfig: { loopControl: { compactionTriggerRatio } } }),
    });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    return ctx;
  }

  it('runs a scheduled compaction right after the active turn and before reordered queued prompts without transient idle', async () => {
    model().script(
      held('hold-a', say('reply A')),
      say('reply C'),
      say('reply B'),
    );
    model().lane('compaction').script(say('Summary after A.'));
    const ctx = await openConfiguredAgent();
    const compaction = ctx.get(IAgentFullCompactionService);
    const loop = ctx.get(IAgentLoopService);
    const activity = ctx.get(ISessionActivityView);
    const busyStates: boolean[] = [];
    const dispose = activity.onDidChange(({ state }) => busyStates.push(state.busy));
    try {
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Prompt A' }], promptId: 'p_a' });
      await model().hold('hold-a').reached();

      expect(compaction.submitManual({ promptId: 'p_compact' })).toEqual({ promptId: 'p_compact', acceptedAs: 'queue' });
      expect(compaction.pendingManual).toEqual({ promptId: 'p_compact' });
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Prompt B' }], promptId: 'p_b' });
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Prompt C' }], promptId: 'p_c' });
      expect(loop.moveQueued('p_c', 'p_b')).toBe(true);
      expect(loop.loop.state.inbox.normal.map((entry) => entry.attributes?.promptId)).toEqual(['p_c', 'p_b']);

      let settledEarly = true;
      const settled = loop.settled().then(() => {
        settledEarly = false;
      });
      model().hold('hold-a').release();
      await settled;

      expect(settledEarly).toBe(false);
      expect(busyStates.length).toBeGreaterThan(0);
      expect(busyStates.slice(0, -1)).not.toContain(false);
      expect(busyStates.at(-1)).toBe(false);
      expect(activity.state().busy).toBe(false);
      expect(compaction.pendingManual).toBeNull();

      const compactionRequests = model().requests('compaction');
      expect(compactionRequests).toHaveLength(1);
      expect(requestTexts(compactionRequests).some((text) => text.includes('Prompt A'))).toBe(true);
      expect(requestTexts(compactionRequests).some((text) => text.includes('Prompt B') || text.includes('Prompt C'))).toBe(false);

      const mainRequests = model().requests('main');
      expect(mainRequests).toHaveLength(3);
      expect(sentTexts(mainRequests[1]).at(-1)).toBe('Prompt C');
      expect(sentTexts(mainRequests[1]).some((text) => text.includes('Summary after A.'))).toBe(true);
      expect(sentTexts(mainRequests[2]).at(-1)).toBe('Prompt B');
      await ctx.expectResumeMatches();
    } finally {
      model().hold('hold-a').release();
      dispose.dispose();
    }
  });

  it('deduplicates scheduled requests, updates the instruction, and rejects new requests once running', async () => {
    model().script(held('hold-dup', say('reply A')));
    model().lane('compaction').script(held('hold-compact', say('Focused summary.')));
    const ctx = await openConfiguredAgent();
    const compaction = ctx.get(IAgentFullCompactionService);
    const loop = ctx.get(IAgentLoopService);
    try {
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Prompt A' }], promptId: 'p_a' });
      await model().hold('hold-dup').reached();

      expect(compaction.submitManual({ promptId: 'p_dup' })).toEqual({ promptId: 'p_dup', acceptedAs: 'queue' });
      expect(compaction.submitManual({ promptId: 'p_dup_again' })).toEqual({ promptId: 'p_dup', acceptedAs: 'queue' });
      expect(compaction.submitManual({ instruction: 'Keep database schema' })).toEqual({ promptId: 'p_dup', acceptedAs: 'queue' });
      expect(compaction.pendingManual).toEqual({ promptId: 'p_dup', instruction: 'Keep database schema' });

      model().hold('hold-dup').release();
      await model().hold('hold-compact').reached();
      expect(compaction.pendingManual).toBeNull();
      expect(() => compaction.submitManual({})).toThrow(/already running/);

      model().hold('hold-compact').release();
      await loop.settled();
      const requests = model().requests('compaction');
      expect(requests).toHaveLength(1);
      expect(requestTexts(requests).some((text) => text.includes('Keep database schema'))).toBe(true);
      await ctx.expectResumeMatches();
    } finally {
      model().hold('hold-dup').release();
      model().hold('hold-compact').release();
    }
  });

  it('cancels a scheduled compaction by prompt_id without disturbing the active turn or queued prompts', async () => {
    model().script(held('hold-cancel-sched', say('reply A')), say('reply B'));
    const ctx = await openConfiguredAgent();
    const compaction = ctx.get(IAgentFullCompactionService);
    const loop = ctx.get(IAgentLoopService);
    try {
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Prompt A' }], promptId: 'p_a' });
      await model().hold('hold-cancel-sched').reached();
      compaction.submitManual({ promptId: 'p_sched' });
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Prompt B' }], promptId: 'p_b' });

      expect(loop.cancel({ promptId: 'p_sched' })).toBe(true);
      expect(compaction.pendingManual).toBeNull();
      expect(loop.loop.state.inbox.normal.map((entry) => entry.attributes?.promptId)).toEqual(['p_b']);

      model().hold('hold-cancel-sched').release();
      await loop.settled();
      expect(model().requests('compaction')).toHaveLength(0);
      expect(model().requests('main')).toHaveLength(2);
      await ctx.expectResumeMatches();
    } finally {
      model().hold('hold-cancel-sched').release();
    }
  });

  it('continues with the scheduled compaction and queued prompts after Esc cancels the active turn', async () => {
    model().script(held('hold-esc-turn', say('unused')), say('reply B'));
    model().lane('compaction').script(say('Summary after Esc.'));
    const ctx = await openConfiguredAgent();
    const compaction = ctx.get(IAgentFullCompactionService);
    const loop = ctx.get(IAgentLoopService);
    try {
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Prompt A' }], promptId: 'p_a' });
      await model().hold('hold-esc-turn').reached();
      compaction.submitManual({ promptId: 'p_esc_compact' });
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Prompt B' }], promptId: 'p_b' });

      await ctx.rpc.cancel({});
      await loop.settled();

      expect(model().requests('compaction')).toHaveLength(1);
      const mainRequests = model().requests('main');
      expect(mainRequests).toHaveLength(2);
      expect(sentTexts(mainRequests[1]).at(-1)).toBe('Prompt B');
      expect(sentTexts(mainRequests[1]).some((text) => text.includes('Summary after Esc.'))).toBe(true);
      await ctx.expectResumeMatches();
    } finally {
      model().hold('hold-esc-turn').release();
    }
  });

  it('cancels a running scheduled compaction on Esc ahead of queued prompts and still runs the queue', async () => {
    model().script(held('hold-esc-cmp-turn', say('reply A')), say('reply B'));
    model().lane('compaction').script(held('hold-running-compact', say('unused summary')));
    const ctx = await openConfiguredAgent();
    const compaction = ctx.get(IAgentFullCompactionService);
    const loop = ctx.get(IAgentLoopService);
    try {
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Prompt A' }], promptId: 'p_a' });
      await model().hold('hold-esc-cmp-turn').reached();
      compaction.submitManual({ promptId: 'p_running_compact' });
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Prompt B' }], promptId: 'p_b' });

      const cancelled = ctx.once('compaction.cancelled');
      model().hold('hold-esc-cmp-turn').release();
      await model().hold('hold-running-compact').reached();

      await ctx.rpc.cancel({});
      await cancelled;
      model().hold('hold-running-compact').release();
      await loop.settled();

      expect(countEvents(ctx.newEvents(), 'compaction.completed')).toBe(0);
      expect(loop.loop.state.inbox.normal).toEqual([]);
      const mainRequests = model().requests('main');
      expect(mainRequests).toHaveLength(2);
      expect(sentTexts(mainRequests[1]).at(-1)).toBe('Prompt B');
      expect(sentTexts(mainRequests[1]).some((text) => text.includes('unused summary'))).toBe(false);
      await ctx.expectResumeMatches();
    } finally {
      model().hold('hold-esc-cmp-turn').release();
      model().hold('hold-running-compact').release();
    }
  });

  it('is settled only once a cancelled compaction no longer blocks the next prompt', async () => {
    model().script(say('reply A'));
    model().lane('compaction').script(say('unused summary'));
    const ctx = await openConfiguredAgent();
    const compaction = ctx.get(IAgentFullCompactionService);
    const loop = ctx.get(IAgentLoopService);
    const wire = ctx.get(IWireService);
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Prompt A' }] });
    await loop.settled();
    let finishWriting = (): void => {};
    const written = new Promise<void>((resolve) => { finishWriting = resolve; });
    const flush = vi.spyOn(wire, 'flush').mockImplementationOnce(() => written);
    const settled = vi.fn();
    try {
      compaction.submitManual();
      await vi.waitFor(() => { expect(flush).toHaveBeenCalled(); });

      compaction.cancel();
      const waiting = compaction.settled().then(settled);
      await Promise.resolve();

      expect(loop.canDispatchImmediately()).toBe(false);
      expect(settled).not.toHaveBeenCalled();
      finishWriting();
      await waiting;
      expect(loop.canDispatchImmediately()).toBe(true);
    } finally {
      finishWriting();
      flush.mockRestore();
    }
  });

  it('runs a manual compaction queued in the same millisecond as an earlier auto completion', async () => {
    const ctx = await openConfiguredAgent();
    const compaction = ctx.get(IAgentFullCompactionService);
    const loop = ctx.get(IAgentLoopService);
    ctx.appendExchange(1, 'seed user', 'seed assistant', 50);
    await ctx.restorePersisted();
    model().lane('compaction').script(say('Earlier auto summary.'), say('New manual summary.'));
    model().script(held('later-turn', say('New reply.')));
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    try {
      compaction.begin({ source: 'auto' });
      await compaction.settled();
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'New prompt' }] });
      await model().hold('later-turn').reached();
      expect(compaction.submitManual().acceptedAs).toBe('queue');
      model().hold('later-turn').release();
      await loop.settled();

      expect(model().requests('compaction')).toHaveLength(2);
      expect(sentTexts(model().requests('compaction')[1])).toContain('New reply.');
      await ctx.expectResumeMatches();
    } finally {
      clock.mockRestore();
      model().hold('later-turn').release();
    }
  });

  it('keeps a queued instruction when automatic compaction completes during the same turn', async () => {
    const ctx = await openConfiguredAgent(0.5);
    const compaction = ctx.get(IAgentFullCompactionService);
    const loop = ctx.get(IAgentLoopService);
    ctx.appendExchange(1, 'seed user', 'seed assistant', 50);
    await ctx.restorePersisted();
    model().script(withUsage({ input: 140_000, output: 10 }, held('before-auto', say('Reply.'))));
    model().lane('compaction').script(say('Auto summary.'), say('Focused summary.'));
    try {
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Prompt' }] });
      await model().hold('before-auto').reached();
      compaction.submitManual({ instruction: 'Keep the schema' });
      model().hold('before-auto').release();
      await loop.settled();

      const requests = model().requests('compaction');
      expect(requests).toHaveLength(2);
      expect(sentTexts(requests[0]).at(-1)).not.toContain('Keep the schema');
      expect(sentTexts(requests[1]).at(-1)).toContain('Keep the schema');
      await ctx.expectResumeMatches();
    } finally {
      model().hold('before-auto').release();
    }
  });

  it('skips a scheduled plain compaction when the active turn already auto-compacted', async () => {
    model().script(
      withUsage({ input: 140_000, output: 10 }, held('hold-auto', say('reply A'))),
      say('reply B'),
    );
    model().lane('compaction').script(say('Auto summary.'));
    const ctx = await openConfiguredAgent(0.5);
    const compaction = ctx.get(IAgentFullCompactionService);
    const loop = ctx.get(IAgentLoopService);
    try {
      ctx.appendExchange(1, 'seed user', 'seed assistant', 50);
      await ctx.restorePersisted();
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Prompt A' }], promptId: 'p_a' });
      await model().hold('hold-auto').reached();
      compaction.submitManual({ promptId: 'p_plain' });
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Prompt B' }], promptId: 'p_b' });

      model().hold('hold-auto').release();
      await loop.settled();

      expect(model().requests('compaction')).toHaveLength(1);
      expect(countEvents(ctx.newEvents(), 'compaction.completed')).toBe(1);
      expect(requestTexts(model().requests('compaction')).some((text) => text.includes('Prompt B'))).toBe(false);
      expect(compaction.pendingManual).toBeNull();
      expect(model().requests('main')).toHaveLength(2);
      expect(sentTexts(model().requests('main')[1]).some((text) => text.includes('Auto summary.'))).toBe(true);
      await ctx.expectResumeMatches();
    } finally {
      model().hold('hold-auto').release();
    }
  });
});

describe('goal reminder re-injection after full compaction', () => {
  const GOAL_OBJECTIVE = 'ship the goal parity fixes';
  const model = useTestkitModel();
  const completeGoalCall = call('UpdateGoal', { status: 'complete' }, { id: 'complete-goal' });

  function goalReminderCount(texts: readonly string[]): number {
    return texts.filter((text) => text.includes(GOAL_OBJECTIVE) && text.includes('active goal'))
      .length;
  }

  it('keeps exactly one goal reminder in the first post-compaction request', async () => {
    const ctx = await openTestAgent({ model: model() });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    await ctx.restorePersisted();
    await ctx.get(IAgentGoalService).createGoal({ objective: GOAL_OBJECTIVE });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 100);
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 950_000);

    model().lane('compaction').script(say('Auto compacted summary.'));
    model().script(reply(say('I can answer after compaction.'), completeGoalCall), say('Goal complete.'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Answer after compacting' }] });
    await ctx.untilTurnEnd();
    await vi.waitFor(() => expect(model().requests()).toHaveLength(3));
    await ctx.get(IAgentLoopService).settled();

    expect(model().requests().length).toBeGreaterThanOrEqual(2);
    expect(goalReminderCount(sentTexts(model().requests()[0]))).toBe(0);
    expect(goalReminderCount(sentTexts(model().requests()[1]))).toBe(1);
  });

  it('re-injects the goal reminder at the first step after compaction', async () => {
    const records: TelemetryRecord[] = [];
    const ctx = await openTestAgent({ telemetry: recordingTelemetry(records), model: model() });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    await ctx.restorePersisted();
    await ctx.get(IAgentGoalService).createGoal({ objective: GOAL_OBJECTIVE });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 80);
    const completed = ctx.once('compaction.completed');

    model().lane('compaction').script(say('Compacted summary.'));
    await ctx.rpc.beginCompaction({});
    await completed;

    const reminderMessages = ctx.context
      .messages()
      .filter(
        (message) => {
          const origin = message.attributes?.origin;
          return origin?.kind === 'injection' && (origin as Extract<PromptOrigin, { kind: 'injection' }>).variant === 'goal';
        },
      );
    expect(reminderMessages).toHaveLength(0);

    const tokensAfter = records.find((record) => record.event === 'compaction_finished')
      ?.properties?.['tokens_after'];
    expect(typeof tokensAfter).toBe('number');
    const floor = (
      ctx.get(IAgentFullCompactionService) as unknown as {
        lastCompactedTokenCount: number | null;
      }
    ).lastCompactedTokenCount;
    expect(floor).toBe(ctx.tokenCounting.statusSize());
    expect(floor).toBe(tokensAfter);

    model().script(reply(say('Reply after compaction.'), completeGoalCall), say('Goal complete.'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'next prompt' }] });
    await ctx.untilTurnEnd();
    await vi.waitFor(() => expect(model().requests()).toHaveLength(3));
    await ctx.get(IAgentLoopService).settled();
    expect(goalReminderCount(sentTexts(model().requests()[1]))).toBe(1);
  });

  it('replays a deferred prompt whose first request carries the re-injected goal reminder', async () => {
    model().lane('compaction').script(held('deferred-compaction', say('Compacted summary.')));
    model().script(say('Deferred turn reply.'));
    const ctx = await openTestAgent({ model: model() });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    await ctx.restorePersisted();
    await ctx.get(IAgentGoalService).createGoal({ objective: GOAL_OBJECTIVE });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 80);
    const completed = ctx.once('compaction.completed');

    await ctx.rpc.beginCompaction({});
    const compaction = model().hold('deferred-compaction');
    await compaction.reached();
    const launch = await ctx.rpc.prompt({
      input: [{ type: 'text', text: 'deferred prompt' }],
    });
    expect(launch.acceptedAs).toBe('queue');

    compaction.release();
    await completed;
    await ctx.untilTurnEnd();

    const turnRequest = sentTexts(model().requests()[1]);
    expect(turnRequest).toContain('deferred prompt');
    expect(goalReminderCount(turnRequest)).toBeGreaterThanOrEqual(1);
    expect(turnRequest.some((text) => text.includes('Compacted summary.'))).toBe(true);
  });
});

describe('FullCompaction cache probe', () => {
  const model = useTestkitModel();

  it('reports response usage and cache hit rate without request prefix comparisons', async () => {
    const records: TelemetryRecord[] = [];
    model().script(withUsage({ input: 100, output: 5, cacheRead: 0, cacheWrite: 100 }, say('Turn response.')));
    model().lane('compaction').script(withUsage({ input: 20, output: 5, cacheRead: 80, cacheWrite: 20 }, say('Compacted summary.')));
    const ctx = await openTestAgent({ model: model(), telemetry: recordingTelemetry(records) });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Start the conversation' }] });
    await ctx.untilTurnEnd();
    const completed = ctx.once('compaction.completed');

    await ctx.rpc.beginCompaction({});
    await completed;

    const probes = records.filter((record) => record.event === 'prompt_cache_probe');
    expect(probes).toHaveLength(1);
    expect(probes[0]?.properties).toMatchObject({
      source: 'compaction',
      provider_type: 'kimi',
      protocol: 'openai',
      input_tokens: 120,
      input_cache_read: 80,
      input_cache_creation: 0,
      output_tokens: 5,
      cache_hit_rate: 80 / 120,
    });
    expect(probes[0]?.properties?.['turn_id']).toBeUndefined();
    expect(probes[0]?.properties?.['tools_match']).toBeUndefined();
    expect(probes[0]?.properties?.['system_prompt_match']).toBeUndefined();
    expect(probes[0]?.properties?.['history_prefix_match']).toBeUndefined();
    await ctx.expectResumeMatches();
  });

  it('does not count cache creation as a cache hit', async () => {
    const records: TelemetryRecord[] = [];
    model().lane('compaction').script(withUsage({ input: 0, output: 5, cacheRead: 0, cacheWrite: 100 }, say('Compacted summary.')));
    const ctx = await openTestAgent({ model: model(), telemetry: recordingTelemetry(records) });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    const completed = ctx.once('compaction.completed');

    await ctx.rpc.beginCompaction({});
    await completed;

    const probes = records.filter((record) => record.event === 'prompt_cache_probe');
    expect(probes).toHaveLength(1);
    expect(probes[0]?.properties).toMatchObject({
      source: 'compaction',
      input_tokens: 100,
      input_cache_read: 0,
      input_cache_creation: 0,
      cache_hit_rate: 0,
    });
    await ctx.expectResumeMatches();
  });

  it('reports unknown usage for the first successful response after a network failure', async () => {
    const records: TelemetryRecord[] = [];
    model().lane('compaction').script(networkError(), withUsage(null, say('Recovered compacted summary.')));
    const ctx = await openTestAgent({ model: model(), telemetry: recordingTelemetry(records) });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    const completed = ctx.once('compaction.completed');

    await ctx.rpc.beginCompaction({});
    await completed;

    expect(model().requests().length).toBe(2);
    const probes = records.filter((record) => record.event === 'prompt_cache_probe');
    expect(probes).toHaveLength(1);
    expect(probes[0]?.properties).toMatchObject({ source: 'compaction' });
    expect(probes[0]?.properties?.['input_tokens']).toBeUndefined();
    expect(probes[0]?.properties?.['input_cache_read']).toBeUndefined();
    expect(probes[0]?.properties?.['input_cache_creation']).toBeUndefined();
    expect(probes[0]?.properties?.['output_tokens']).toBeUndefined();
    expect(probes[0]?.properties?.['cache_hit_rate']).toBeUndefined();
    await ctx.expectResumeMatches();
  });

});

describe('Responses compaction request window', () => {
  const model = useTestkitModel({
    roleOf: ({ view }) =>
      view.messages.at(-1)?.text.includes('Create a handoff summary for the') ? 'compaction' : undefined,
  });

  const provider = { ...CATALOGUED_PROVIDER, type: 'openai_responses', model: 'gpt-test' } as const;
  const modelCapabilities = { ...CATALOGUED_MODEL_CAPABILITIES, maxContextSize: 80_000 };

  it('leaves the history intact without sending a request when the instruction alone exceeds the window', async () => {
    const ctx = await openTestAgent({ model: model(), initialConfig: { providers: {} } });
    await ctx.restorePersisted();
    ctx.configure({ provider, modelCapabilities: { ...modelCapabilities, maxContextSize: 1024 } });
    ctx.appendExchange(1, 'Last question', 'Last reply', 100);
    const before = ctx.context.messages();
    const failed = ctx.once('error');
    await ctx.rpc.beginCompaction({});
    await failed;

    expect(model().requests()).toHaveLength(0);
    expect(ctx.context.messages()).toEqual(before);
  });

  it('stops after a remote overflow when the fixed tool definitions alone exceed the retry window', async () => {
    const ctx = await openTestAgent({ model: model(), initialConfig: { providers: {} } });
    await ctx.restorePersisted();
    ctx.get(IAgentToolRegistryService).register(stubNativeTool({
      name: 'LargeSchema',
      description: 'tool description '.repeat(6_000),
      parameters: { type: 'object', properties: {} },
      execute: () => ({ output: 'ok' }),
    }));
    ctx.configure({ provider, modelCapabilities: { ...modelCapabilities, maxContextSize: 16_000 }, tools: ['LargeSchema'] });
    ctx.appendExchange(1, 'Earlier question', 'Earlier reply', 6_000);
    ctx.appendExchange(2, 'Last question', 'Last reply', 12_000);
    const before = ctx.context.messages();
    model().lane('compaction').script(httpError(400, { message: 'Context length exceeded' }));

    const failed = ctx.once('error');
    await ctx.rpc.beginCompaction({});
    await failed;

    expect(model().requests()).toHaveLength(1);
    expect(ctx.context.messages()).toEqual(before);
  });

  it('shrinks an over-budget Responses summary before using the only allowed request', async () => {
    const ctx = await openTestAgent({
      model: model(),
      initialConfig: { providers: {}, loopControl: { compactionMaxAttempts: 1 } },
    });
    ctx.configure({ provider, modelCapabilities });
    ctx.appendExchange(1, 'Earlier question', 'Earlier reply', 22_000);
    ctx.appendExchange(2, 'Keep this recent question', 'A long reply', 82_000);
    appendContext(
      ctx.context,
      createUserMessage('Last question'),
      {
        role: 'assistant',
        content: [{ type: 'text', text: 'Last reply' }],
        toolCalls: [],
        usage: { inputOther: 20_000, inputCacheRead: 70_000, inputCacheCreation: 0, output: 1_000 },
      },
    );
    model().lane('compaction').script(say('<summary>Ready to continue.</summary>'));
    model().script(say('Continued.'));

    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Continue.' }] });
    const events = await ctx.untilTurnEnd();

    const requests = model().requests('compaction');
    expect(requests).toHaveLength(1);
    expect((requests[0]!.body as { max_output_tokens: number }).max_output_tokens).toBeGreaterThanOrEqual(16);
    expect(sentTexts(requests[0])).not.toContain('Earlier question');
    expect(sentTexts(requests[0])).toContain('Keep this recent question');
    expect(sentTexts(requests[0])).toContain('Last question');
    expect(ctx.get(IAgentStateService).get(fullCompactionObservedMaxContextTokensByModelKey).size).toBe(0);
    expect(events).toContainEqual(expect.objectContaining({ event: 'compaction.completed' }));
    expect(events).toContainEqual(
      expect.objectContaining({ event: 'turn.ended', args: expect.objectContaining({ reason: 'completed' }) }),
    );
  });
});

describe('FullCompaction request window', () => {
  const model = useTestkitModel();
  const NEAR_WINDOW = 80_000;
  const NEAR_WINDOW_CAPABILITIES = {
    ...CATALOGUED_MODEL_CAPABILITIES,
    maxContextSize: NEAR_WINDOW,
  } as const;

  function appendNearWindowHistory(ctx: TestAgentContext): void {
    ctx.appendExchange(1, 'old user one', `old assistant one ${'a'.repeat(200_000)}`, 14_000);
    ctx.appendExchange(2, 'mid user two', `mid assistant two ${'b'.repeat(80_000)}`, 20_000);
    ctx.appendExchange(3, 'recent user three', `recent assistant three ${'c'.repeat(1_000)}`, 70_000);
  }

  it('sends the full history on the first request when it already fits the budget', async () => {
    const ctx = await openTestAgent({ model: model() });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 40);
    const completed = ctx.once('compaction.completed');

    model().lane('compaction').script(say('Full history summary.'));
    await ctx.rpc.beginCompaction({});
    await completed;

    expect(model().requests()).toHaveLength(1);
    const messages = model().requests()[0]!.view.messages;
    expect(messages.map((message) => message.role)).toEqual([
      'user',
      'assistant',
      'user',
      'user',
    ]);
    const texts = sentTexts(model().requests()[0]);
    expect(texts.some((text) => text.includes('old user one'))).toBe(true);
    expect(texts.some((text) => text.includes('old assistant one'))).toBe(true);
    expect(texts.some((text) => text.includes('recent user two'))).toBe(true);
    expect(texts.some((text) => text.includes('recent assistant two'))).toBe(false);
    expect(ctx.compactHistory().some((entry) => entry.role === 'assistant' && entry.text === 'recent assistant two')).toBe(true);
    await ctx.expectResumeMatches();
  });

  it('shrinks and retries a summary truncated because the window left no room for it', async () => {
    model().lane('compaction').script(finishWith('truncated', say('Partial summary.')), say('Shrunk summary.'));
    model().script(say('Answer after the shrunk compaction.'));
    const ctx = await openTestAgent({ model: model() });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: NEAR_WINDOW_CAPABILITIES,
    });
    appendNearWindowHistory(ctx);

    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'continue the task' }] });
    const events = await ctx.untilTurnEnd();

    const compactionInputs = model().requests('compaction').map(sentTexts);
    expect(compactionInputs).toHaveLength(2);
    expect(compactionInputs[0]!.some((entry) => entry.includes('old user one'))).toBe(true);
    expect(compactionInputs[1]!.some((entry) => entry.includes('old user one'))).toBe(false);
    expect(compactionInputs[1]!.some((entry) => entry.includes('mid user two'))).toBe(true);
    expect(compactionInputs[1]!.some((entry) => entry.includes('recent user three'))).toBe(true);
    expect(compactionInputs[0]!.some((entry) => entry.includes('mid assistant two'))).toBe(true);
    expect(compactionInputs[1]!.some((entry) => entry.includes('mid assistant two'))).toBe(true);
    expect(compactionInputs[0]!.some((entry) => entry.includes('recent assistant three'))).toBe(false);
    expect(compactionInputs[1]!.some((entry) => entry.includes('recent assistant three'))).toBe(false);
    expect(sentTexts(model().requests('main').at(-1)).some((entry) => entry.includes('recent assistant three'))).toBe(true);
    expect(compactionInputs.flat().some((entry) => entry.includes('continue the task'))).toBe(false);
    expect(events).toContainEqual(
      expect.objectContaining({
        event: 'compaction.completed',
        args: expect.objectContaining({
          result: expect.objectContaining({ summary: expect.stringContaining('Shrunk summary.') }),
        }),
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        event: 'turn.ended',
        args: expect.objectContaining({ reason: 'completed' }),
      }),
    );
    await ctx.expectResumeMatches();
  });

  it('shrinks and retries when a window-squeezed summary stops after thinking without text', async () => {
    model().lane('compaction').script(
      finishWith('truncated', think('Reasoning until the squeezed output budget runs out.')),
      say('Shrunk summary after thinking-only truncation.'),
    );
    model().script(say('Answer after the shrunk compaction.'));
    const ctx = await openTestAgent({ model: model() });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: NEAR_WINDOW_CAPABILITIES,
    });
    appendNearWindowHistory(ctx);

    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'continue the task' }] });
    const events = await ctx.untilTurnEnd();

    const compactions = model().requests('compaction');
    expect(compactions).toHaveLength(2);
    expect(sentTexts(compactions[0]!).some((entry) => entry.includes('old user one'))).toBe(true);
    expect(sentTexts(compactions[1]!).some((entry) => entry.includes('old user one'))).toBe(false);
    expect(sentTexts(compactions[1]!).some((entry) => entry.includes('recent user three'))).toBe(true);
    expect(events).toContainEqual(
      expect.objectContaining({
        event: 'compaction.completed',
        args: expect.objectContaining({
          result: expect.objectContaining({
            summary: expect.stringContaining('Shrunk summary after thinking-only truncation.'),
            droppedCount: expect.any(Number),
          }),
        }),
      }),
    );
    await ctx.expectResumeMatches();
  });

  it('preserves the latest step verbatim when an auto compaction request fits the window', async () => {
    const ctx = await openTestAgent({ model: model() });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    for (let step = 1; step <= 4; step++) {
      ctx.appendExchange(
        step,
        `user ${step}`,
        `assistant ${step} ${'lorem ipsum '.repeat(15_000)}`,
        step === 4 ? 220_000 : 0,
      );
    }

    model().lane('compaction').script(say('Full-history summary.'));
    model().script(say('Answer after compaction.'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: `large prompt ${' zz'.repeat(12_000)}` }] });
    await ctx.untilTurnEnd();

    expect(model().requests()).toHaveLength(2);
    const [compactionCall, answerCall] = model().requests();
    const compactionTexts = sentTexts(compactionCall);
    expect(compactionTexts).toHaveLength(8);
    expect(compactionTexts[0]).toBe('user 1');
    expect(compactionTexts.some((text) => text.startsWith('assistant 3 lorem'))).toBe(true);
    expect(compactionTexts.some((text) => text.startsWith('assistant 4 lorem'))).toBe(false);
    expect(compactionTexts.at(-1)).toBe(renderCompactionInstruction({}));
    const answerTexts = sentTexts(answerCall);
    expect(answerTexts.some((text) => text.includes('Full-history summary.'))).toBe(true);
    expect(answerTexts.some((text) => text.includes('assistant 4 lorem'))).toBe(true);
  });

  it('sends the configured compaction budget to kimi without shrinking it to the remaining window', async () => {
    model().lane('compaction').script(say('Full-budget summary.'));
    model().script(say('Answer after full-budget compaction.'));
    const ctx = await openTestAgent({ model: model() });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    const models = (ctx as unknown as MutableKimiConfig).kimiConfig.models;
    models![CATALOGUED_PROVIDER.model] = {
      ...models![CATALOGUED_PROVIDER.model]!,
      maxOutputSize: 64_000,
    };
    ctx.notifyModelConfigChanged();
    for (let step = 1; step <= 4; step++) {
      ctx.appendExchange(
        step,
        `user ${step}`,
        `assistant ${step} ${'lorem ipsum '.repeat(15_000)}`,
        step === 4 ? 220_000 : 0,
      );
    }
    const previousHistory = ctx.context.messages().map(messageText);

    await ctx.rpc.prompt({ input: [{ type: 'text', text: `large prompt ${' zz'.repeat(12_000)}` }] });
    await ctx.untilTurnEnd();

    const compactions = model().requests('compaction');
    expect(compactions).toHaveLength(1);
    expect(sentTexts(compactions[0]).slice(0, previousHistory.length)).toEqual(previousHistory);
    expect(maxCompletionTokens(compactions[0])).toBe(64_000);
  });

  it('triggers auto compaction before step 1 from historical assistant usage when measured anchors are stale', async () => {
    model().lane('compaction').script(say('Usage-anchored summary.'));
    model().script(say('Recovered reply after compaction.'));
    const ctx = await openTestAgent({ model: model() });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: {
        ...CATALOGUED_MODEL_CAPABILITIES,
        maxContextSize: 1_000_000,
      },
    });
    const models = (ctx as unknown as MutableKimiConfig).kimiConfig.models;
    models![CATALOGUED_PROVIDER.model] = {
      ...models![CATALOGUED_PROVIDER.model]!,
      maxOutputSize: 64_000,
    };
    ctx.notifyModelConfigChanged();

    appendContext(
      ctx.context,
      { role: 'user', content: [{ type: 'text', text: 'first short question' }], origin: { kind: 'user' } },
      {
        role: 'assistant',
        content: [{ type: 'text', text: 'first short answer' }],
        toolCalls: [],
        usage: {
          inputOther: 3_600,
          output: 1,
          inputCacheRead: 1_000_000,
          inputCacheCreation: 0,
        },
      },
    );
    expect(ctx.tokenCounting.get().size).toBeLessThan(1_000);

    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'continue working' }] });
    const events = await ctx.untilTurnEnd();

    expect(model().requests().map((request) => request.lane)).toEqual(['compaction', 'main']);
    expect(maxCompletionTokens(model().requests('main')[0])).toBe(64_000);
    expect(events).toContainEqual(
      expect.objectContaining({
        event: 'compaction.completed',
        args: expect.objectContaining({
          result: expect.objectContaining({
            summary: 'Usage-anchored summary.',
            tokensBefore: 1_003_601,
          }),
        }),
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        event: 'turn.ended',
        args: expect.objectContaining({ reason: 'completed' }),
      }),
    );
  });

  it('sends the whole usage-anchored history with the full completion budget to kimi', async () => {
    model().lane('compaction').script(say('Usage-anchored full summary.'));
    const ctx = await openTestAgent({ model: model() });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: {
        ...CATALOGUED_MODEL_CAPABILITIES,
        maxContextSize: 1_000_000,
      },
    });
    appendContext(
      ctx.context,
      { role: 'user', content: [{ type: 'text', text: 'old user one' }], origin: { kind: 'user' } },
      {
        role: 'assistant',
        content: [{ type: 'text', text: 'old assistant one' }],
        toolCalls: [],
        usage: { inputOther: 50_000, output: 100, inputCacheRead: 299_900, inputCacheCreation: 0 },
      },
      { role: 'user', content: [{ type: 'text', text: 'mid user two' }], origin: { kind: 'user' } },
      {
        role: 'assistant',
        content: [{ type: 'text', text: 'mid assistant two' }],
        toolCalls: [],
        usage: { inputOther: 30_000, output: 100, inputCacheRead: 649_900, inputCacheCreation: 0 },
      },
      { role: 'user', content: [{ type: 'text', text: 'recent user three' }], origin: { kind: 'user' } },
      {
        role: 'assistant',
        content: [{ type: 'text', text: 'recent assistant three' }],
        toolCalls: [],
        usage: { inputOther: 23_501, output: 100, inputCacheRead: 880_000, inputCacheCreation: 0 },
      },
    );
    expect(ctx.tokenCounting.estimateMessages(ctx.context.messages())).toBeLessThan(1_000);

    const completed = ctx.once('compaction.completed');
    await ctx.rpc.beginCompaction({});
    await completed;

    expect(model().requests()).toHaveLength(1);
    const texts = sentTexts(model().requests()[0]);
    expect(texts.some((text) => text.includes('old user one'))).toBe(true);
    expect(texts.some((text) => text.includes('mid assistant two'))).toBe(true);
    expect(texts.some((text) => text.includes('recent user three'))).toBe(true);
    expect(texts.some((text) => text.includes('recent assistant three'))).toBe(false);
    expect(ctx.compactHistory().some((entry) => entry.role === 'assistant' && entry.text === 'recent assistant three')).toBe(true);
    expect(maxCompletionTokens(model().requests()[0])).toBe(131_072);
    const events = ctx.newEvents();
    expect(events).toContainEqual(
      expect.objectContaining({
        event: 'compaction.completed',
        args: expect.objectContaining({
          result: expect.objectContaining({ tokensBefore: 903_601 }),
        }),
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        event: 'compaction.completed',
        args: expect.objectContaining({
          result: expect.not.objectContaining({ droppedCount: expect.anything() }),
        }),
      }),
    );
  });
});

describe('FullCompaction prompt-cache prefix', () => {
  const model = useTestkitModel();
  const DEFERRED_TOOL = 'mcp__srv__deferred';
  const AUTO_COMPACTION_HEADROOM = 2_000;
  const TOOL_SELECT_SCENARIOS = [
    { label: 'tool select disabled', toolSelect: false, loadSchema: false },
    { label: 'a deferred tool announced', toolSelect: true, loadSchema: false },
    { label: 'a deferred tool schema loaded', toolSelect: true, loadSchema: true },
  ] as const;
  const MEDIA_SCENARIOS = ['none', 'media-degraded', 'media-stripped'] as const;
  const CASES = (['manual', 'auto'] as const).flatMap((trigger) =>
    TOOL_SELECT_SCENARIOS.flatMap((scenario) =>
      MEDIA_SCENARIOS.map((media) => ({ trigger, ...scenario, media })),
    ),
  );

  async function runFirstTurn(
    toolSelect: boolean,
    loadSchema: boolean,
    media: (typeof MEDIA_SCENARIOS)[number],
  ): Promise<TestAgentContext> {
    const ctx = await openTestAgent({
      model: model(),
      initialConfig: { providers: {}, loopControl: { reservedContextSize: 0 } },
    });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: { ...CATALOGUED_MODEL_CAPABILITIES, dynamically_loaded_tools: toolSelect },
    });
    await ctx.restorePersisted();
    await ctx.rpc.setPermission({ mode: 'yolo' });
    ctx.get(IAgentToolRegistryService).register(
      mcpTool(DEFERRED_TOOL, { type: 'object', properties: { query: { type: 'string' } } }),
      { source: 'mcp', disclosure: 'deferred' },
    );
    if (media !== 'none') {
      ctx.appendRichToolExchange();
      ctx.appendRichToolExchange('inspect this image again');
      model().script(
        media === 'media-degraded'
          ? httpError(413, { message: 'Request Entity Too Large' })
          : httpError(400, { message: 'unsupported image format: image/avif is not supported' }),
      );
    }
    if (loadSchema) {
      model().script(call('select_tools', { names: [DEFERRED_TOOL] }, { id: 'call_select' }));
    }
    model().script(say('Ready.'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'use the deferred tool' }] });
    await ctx.untilTurnEnd();
    return ctx;
  }

  it.each(CASES)(
    'keeps the $trigger compaction request a prefix extension with $label and $media',
    async ({ trigger, toolSelect, loadSchema, media }) => {
      const ctx = await runFirstTurn(toolSelect, loadSchema, media);
      const loopCalls = model().requests().length;
      const lastLoopCall = model().requests().at(-1)!;
      const progressive = lastLoopCall.view.messages.some((message) =>
        message.text.includes('Use the select_tools tool'),
      );
      expect(progressive).toBe(toolSelect);
      const lastMessages = (lastLoopCall.body as {
        readonly messages: readonly { readonly role: string; readonly tools?: unknown }[];
      }).messages;
      expect(
        lastMessages.some((message) => message.role === 'system' && message.tools !== undefined),
      ).toBe(loadSchema);
      expect(loopCalls).toBe((loadSchema ? 2 : 1) + (media === 'none' ? 0 : 1));
      if (media !== 'none') {
        expect(countRequestMedia(model().requests()[0]!)).toBeGreaterThan(2);
        expect(countRequestMedia(lastLoopCall)).toBe(media === 'media-degraded' ? 2 : 0);
      }

      model().lane('compaction').script(say('Prefix summary.'));
      if (trigger === 'manual') {
        const completed = ctx.once('compaction.completed');
        await ctx.rpc.beginCompaction({});
        await completed;
      } else {
        ctx.kimiConfig = {
          ...ctx.kimiConfig,
          loopControl: {
            reservedContextSize:
              CATALOGUED_MODEL_CAPABILITIES.maxContextSize - AUTO_COMPACTION_HEADROOM,
          },
        };
        const largePrompt = `large prompt ${'x'.repeat(AUTO_COMPACTION_HEADROOM * 6)}`;
        model().script(say('Answered after compaction.'));
        await ctx.rpc.prompt({ input: [{ type: 'text', text: largePrompt }] });
        await ctx.untilTurnEnd();
      }

      const compactionCall = model().requests()[loopCalls]!;
      expect(compactionCall.view.messages.at(-1)?.text).toBe(renderCompactionInstruction({}));
      expect(compactionCall.view.system).toBe(lastLoopCall.view.system);
      expect(compactionCall.view.tools).toEqual(lastLoopCall.view.tools);
      const compactionMessages = (compactionCall.body as { readonly messages: readonly unknown[] }).messages;
      expect(compactionMessages.slice(0, lastMessages.length)).toEqual(lastMessages);
      expect(compactionMessages.length).toBeGreaterThan(lastMessages.length);
    },
  );

  it('skips automatic compaction for aborted steps and preserves it for normal steps', async () => {
    const ctx = await openTestAgent({ model: model(), initialConfig: { loopControl: { compactionTriggerRatio: 0.5 } } });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    await ctx.restorePersisted();
    const compaction = ctx.get(IAgentFullCompactionService) as IAgentFullCompactionService & {
      strategy: { shouldCompact: () => boolean };
    };
    const shouldCompact = vi.spyOn(compaction.strategy, 'shouldCompact').mockReturnValue(false);
    const begin = vi.spyOn(compaction, 'begin').mockReturnValue(true);
    const loop = ctx.get(IAgentLoopService);

    model().script(held('aborted-step', say('unused')));
    const firstEnded = ctx.untilTurnEnd();
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'abort this step' }] });
    await model().hold('aborted-step').reached();
    shouldCompact.mockClear();
    shouldCompact.mockReturnValue(true);
    expect(loop.cancel(undefined, userCancellationReason())).toBe(true);
    await firstEnded;
    expect(begin).not.toHaveBeenCalled();
    expect(shouldCompact).not.toHaveBeenCalled();

    shouldCompact.mockReturnValue(false);
    model().script(held('normal-step', say('done')));
    const secondEnded = ctx.untilTurnEnd();
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'finish this step' }] });
    await model().hold('normal-step').reached();
    shouldCompact.mockClear();
    shouldCompact.mockReturnValue(true);
    model().hold('normal-step').release();
    await secondEnded;
    expect(shouldCompact).toHaveBeenCalledOnce();
    expect(begin).toHaveBeenCalledOnce();
    expect(begin).toHaveBeenCalledWith({ source: 'auto' });
  });
});

describe('FullCompaction default-threshold invariants', () => {
  const model = useTestkitModel({
    checkPromptCache: true,
    reportCachedTokens: true,
    requirePromptCacheKey: true,
    roleOf: (facts) =>
      facts.view.messages.at(-1)?.text.includes('Create a handoff summary for the')
        ? 'compaction'
        : undefined,
  });

  function expectExtendsMainRequest(previous: ModelRequest, next: ModelRequest): void {
    const difference = model().promptDifference(previous.index, next.index);
    expect(difference === undefined || difference.endsWith(' was added'), difference).toBe(true);
    const before = model().promptCache().find((entry) => entry.request === previous.index);
    const after = model().promptCache().find((entry) => entry.request === next.index);
    expect(after?.break).toBeUndefined();
    expect(after?.reusedTokens).toBeGreaterThanOrEqual(before?.totalTokens ?? 1);
    expect(next.view.system).toBe(previous.view.system);
    expect(next.view.tools).toEqual(previous.view.tools);
  }

  function expectRestartsHistoryOnly(previous: ModelRequest, next: ModelRequest): void {
    expect(next.view.system).toBe(previous.view.system);
    expect(next.view.tools).toEqual(previous.view.tools);
    const entry = model().promptCache().find((candidate) => candidate.request === next.index);
    if (entry?.break === undefined) return;
    expect(entry.break.part).toBe('history');
    expect(entry.explanation).toBe('the history restarts after compaction');
  }

  it('keeps auto and manual compaction cache-safe and below the default waterline on the same model', async () => {
    const window = 262_144;
    const waterline = window * 0.85;
    const ctx = await openTestAgent({ model: model(), initialConfig: { providers: {} } });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: { ...CATALOGUED_MODEL_CAPABILITIES, maxContextSize: window },
      tools: ['Read', 'Write', 'Bash'],
    });
    await ctx.restorePersisted();

    model().script(
      withUsage({ input: 212_100, output: 200 }, say('first reply')),
      withUsage({ input: Math.ceil(waterline), output: 100 }, say('second reply')),
    );
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'FIRST-ANCHOR' }] });
    expect(await ctx.untilTurnEnd()).toContainEqual(expect.objectContaining({ event: 'turn.ended', args: expect.objectContaining({ reason: 'completed' }) }));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: `MIDDLE ${'m'.repeat(160_000)}` }] });
    expect(await ctx.untilTurnEnd()).toContainEqual(expect.objectContaining({ event: 'turn.ended', args: expect.objectContaining({ reason: 'completed' }) }));
    expect(model().requests('compaction')).toHaveLength(0);

    model().lane('compaction').script(say('Auto summary under default thresholds.'));
    model().script(withUsage({ input: 25_000, output: 50 }, say('answered after auto compaction')));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'LATEST-AUTO-QUESTION' }] });
    expect(await ctx.untilTurnEnd()).toContainEqual(expect.objectContaining({ event: 'turn.ended', args: expect.objectContaining({ reason: 'completed' }) }));

    expect(model().requests('compaction')).toHaveLength(1);
    const mainBeforeAuto = model().requests('main')[1]!;
    const autoCompaction = model().requests('compaction')[0]!;
    const mainAfterAuto = model().requests('main')[2]!;
    expectExtendsMainRequest(mainBeforeAuto, autoCompaction);
    expect(sentTexts(autoCompaction).some((text) => text.includes('LATEST-AUTO-QUESTION'))).toBe(false);
    expectRestartsHistoryOnly(mainBeforeAuto, mainAfterAuto);
    const autoTokensAfter = ctx.get(IAgentStateService).get(fullCompactionLastCompactedTokenCountKey);
    expect(autoTokensAfter).not.toBeNull();
    expect(autoTokensAfter!).toBeLessThanOrEqual(waterline);
    expect(mainAfterAuto.view.messages[0]?.text).toBe('FIRST-ANCHOR');
    expect(mainAfterAuto.view.messages.at(-1)?.text).toBe('LATEST-AUTO-QUESTION');

    model().script(withUsage({ input: 26_000, output: 50 }, say('reply before manual compaction')));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'before manual compaction' }] });
    expect(await ctx.untilTurnEnd()).toContainEqual(expect.objectContaining({ event: 'turn.ended', args: expect.objectContaining({ reason: 'completed' }) }));
    expect(model().requests('compaction')).toHaveLength(1);

    const mainBeforeManual = model().requests('main').at(-1)!;
    model().lane('compaction').script(say('Manual summary under default thresholds.'));
    const compacted = ctx.once('compaction.completed');
    await ctx.rpc.beginCompaction({});
    await compacted;

    expect(model().requests('compaction')).toHaveLength(2);
    const manualCompaction = model().requests('compaction')[1]!;
    expectExtendsMainRequest(mainBeforeManual, manualCompaction);
    const manualTokensAfter = ctx.get(IAgentStateService).get(fullCompactionLastCompactedTokenCountKey);
    expect(manualTokensAfter).not.toBeNull();
    expect(manualTokensAfter!).toBeLessThanOrEqual(waterline);
    expect(ctx.context.messages()[0]?.content).toEqual([{ type: 'text', text: 'FIRST-ANCHOR' }]);

    model().script(withUsage({ input: 24_000, output: 50 }, say('reply after manual compaction')));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'after manual compaction' }] });
    expect(await ctx.untilTurnEnd()).toContainEqual(expect.objectContaining({ event: 'turn.ended', args: expect.objectContaining({ reason: 'completed' }) }));
    expect(model().requests('compaction')).toHaveLength(2);
    expectRestartsHistoryOnly(mainBeforeManual, model().requests('main').at(-1)!);
    expect(model().promptCacheProblems()).toEqual([]);
    await ctx.expectResumeMatches();
  });

  it('bounds bulky middle history, a large summary, and an oversized pending prompt inside a small window under default config', async () => {
    const window = 32_768;
    const ratioWaterline = window * DEFAULT_COMPACTION_CONFIG.triggerRatio;
    const ctx = await openTestAgent({ model: model(), initialConfig: { providers: {} } });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: { ...CATALOGUED_MODEL_CAPABILITIES, maxContextSize: window },
      tools: ['Read'],
    });
    await ctx.restorePersisted();

    model().script(
      withUsage({ input: 4_000, output: 100 }, say('first reply')),
      withUsage({ input: 28_000, output: 100 }, say('middle reply')),
    );
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'SMALL-WINDOW-ANCHOR' }] });
    await ctx.untilTurnEnd();
    await ctx.rpc.prompt({ input: [{ type: 'text', text: `BULKY-MIDDLE ${'m'.repeat(100_000)}` }] });
    await ctx.untilTurnEnd();
    expect(model().requests('compaction')).toHaveLength(0);

    model().lane('compaction').script(say(`Detailed summary ${'s '.repeat(3_000)}`));
    model().script(
      withUsage({ input: 20_000, output: 50 }, say('answered trimmed pending input')),
      withUsage({ input: 21_000, output: 50 }, say('follow up without retriggering')),
    );
    const pending = `PENDING_HEAD ${'z'.repeat(100_000)} PENDING_TAIL`;
    await ctx.rpc.prompt({ input: [{ type: 'text', text: pending }] });
    expect(await ctx.untilTurnEnd()).toContainEqual(expect.objectContaining({ event: 'turn.ended', args: expect.objectContaining({ reason: 'completed' }) }));

    expect(model().requests('compaction')).toHaveLength(1);
    const before = model().requests('main')[1]!;
    const compaction = model().requests('compaction')[0]!;
    const recovered = model().requests('main')[2]!;
    expectExtendsMainRequest(before, compaction);
    expect(sentTexts(compaction).some((text) => text.includes('PENDING_HEAD'))).toBe(false);
    expectRestartsHistoryOnly(before, recovered);

    const tokensAfter = ctx.get(IAgentStateService).get(fullCompactionLastCompactedTokenCountKey);
    expect(tokensAfter).not.toBeNull();
    expect(tokensAfter!).toBeLessThan(window);
    expect(tokensAfter!).toBeLessThanOrEqual(ratioWaterline + 2_500);
    expect(recovered.view.messages[0]?.text).toBe('SMALL-WINDOW-ANCHOR');
    const recoveredText = sentTexts(recovered).join('\n');
    expect(recoveredText).not.toContain('BULKY-MIDDLE');
    expect(recoveredText).toContain('PENDING_HEAD');
    expect(recoveredText).toContain('PENDING_TAIL');
    expect(recoveredText).toContain('Treat this as an excerpt, not the complete input');
    expect(recoveredText.length).toBeLessThan(pending.length + 10_000);

    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'follow up' }] });
    expect(await ctx.untilTurnEnd()).toContainEqual(expect.objectContaining({ event: 'turn.ended', args: expect.objectContaining({ reason: 'completed' }) }));
    expect(model().requests('compaction')).toHaveLength(1);
    expect(model().promptCacheProblems()).toEqual([]);
    await ctx.expectResumeMatches();
  });

  it.each(['kimi', 'anthropic', 'openai', 'openai_responses', 'google-genai'] as const)(
    'keeps manual compaction and the next turn cache-safe over the %s provider protocol',
    async (type) => {
      const ctx = await openTestAgent({ model: model(), initialConfig: { providers: {} } });
      ctx.configure({
        provider: { ...CATALOGUED_PROVIDER, type },
        modelCapabilities: { ...CATALOGUED_MODEL_CAPABILITIES, maxContextSize: 262_144 },
        tools: ['Read'],
      });
      await ctx.restorePersisted();

      model().script(withUsage({ input: 12_000, output: 100 }, say('protocol reply')));
      await ctx.rpc.prompt({ input: [{ type: 'text', text: `PROTOCOL-ANCHOR-${type}` }] });
      expect(await ctx.untilTurnEnd()).toContainEqual(expect.objectContaining({ event: 'turn.ended', args: expect.objectContaining({ reason: 'completed' }) }));

      const before = model().requests('main')[0]!;
      model().lane('compaction').script(say(`Summary over ${type}.`));
      const compacted = ctx.once('compaction.completed');
      await ctx.rpc.beginCompaction({});
      await compacted;

      expect(model().requests('compaction')).toHaveLength(1);
      const compaction = model().requests('compaction')[0]!;
      expect(compaction.protocol).toBe(before.protocol);
      expectExtendsMainRequest(before, compaction);

      model().script(withUsage({ input: 8_000, output: 50 }, say('continued after compaction')));
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'continue' }] });
      expect(await ctx.untilTurnEnd()).toContainEqual(expect.objectContaining({ event: 'turn.ended', args: expect.objectContaining({ reason: 'completed' }) }));
      expectRestartsHistoryOnly(before, model().requests('main').at(-1)!);
      expect(model().promptCacheProblems()).toEqual([]);
      await ctx.expectResumeMatches();
    },
  );

  it('summarizes a signed Anthropic tool step before continuing the same turn', async () => {
    const ctx = await openTestAgent({ model: model(), initialConfig: { providers: {} } }, permissionModeServices('yolo'));
    await ctx.restorePersisted();
    ctx.configure({
      provider: { ...CATALOGUED_PROVIDER, type: 'anthropic', model: 'claude-opus-4-5' },
      modelCapabilities: { ...CATALOGUED_MODEL_CAPABILITIES, maxContextSize: 200_000 },
      tools: ['Read'],
    });
    ctx.get(IAgentLoopService).update({ thinkingLevel: 'medium' });
    model().script(
      withUsage({ input: 1_000, output: 60 }, say('ready')),
      withUsage({ input: 170_000, output: 200 },
        thinkSigned('checking', 'sig_step', call('Read', { path: 'package.json' }, { id: 'call_read' }))),
      say('done'),
    );
    model().lane('compaction').script(say('Read package.json.'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'get ready' }] });
    await ctx.untilTurnEnd();
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'read package.json' }] });
    const events = await ctx.untilTurnEnd();

    expect(events).toContainEqual(
      expect.objectContaining({ event: 'turn.ended', args: expect.objectContaining({ reason: 'completed' }) }),
    );
    expect(model().requests('compaction')[0]!.rawBody).toContain('sig_step');
    expect(model().requests('main').at(-1)!.rawBody).not.toContain('call_read');
    await ctx.expectResumeMatches();
  });

  it('counts retained Kimi reasoning in the context and status until the next measured reply', async () => {
    const ctx = await openTestAgent({ model: model(), initialConfig: { providers: {} } });
    await ctx.restorePersisted();
    ctx.configure({ provider: CATALOGUED_PROVIDER, modelCapabilities: CATALOGUED_MODEL_CAPABILITIES, tools: ['Read'] });
    const loop = ctx.get(IAgentLoopService);
    loop.update({ thinkingLevel: 'medium' });
    const reasoning = 'r'.repeat(30_000);
    model().script(
      withUsage({ input: 4_000, output: 60 }, say('first')),
      withUsage({ input: 8_000, output: 11_000 }, think(reasoning, say('answer'))),
      withUsage({ input: 28_800, output: 42 }, say('third')),
    );
    for (const text of ['first question', 'second question']) {
      await ctx.rpc.prompt({ input: [{ type: 'text', text }] });
      await ctx.untilTurnEnd();
    }
    model().lane('compaction').script(say('Earlier work.'));
    const completed = ctx.once('compaction.completed');
    await ctx.rpc.beginCompaction({});
    await completed;

    const expected = estimateTokensForMessages(ctx.context.messages(), { keepThinking: true });
    const prefix = ctx.get(ISessionTokenCountingService).requestSize({
      systemPrompt: loop.getSystemPrompt(),
      tools: loop.previewRequestContent().tools.filter(tool => tool.deferred !== true),
      messages: [],
    });
    expect(ctx.tokenCounting.get()).toEqual({ size: expected, measured: 0, estimated: expected });
    expect(ctx.tokenCounting.statusSize()).toBe(prefix + expected);
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'continue' }] });
    await ctx.untilTurnEnd();
    expect(model().requests('main').at(-1)!.rawBody).toContain(reasoning);
    expect(ctx.tokenCounting.statusSize()).toBe(28_842);
  });

  it('excludes stripped Claude thinking from the context and status after K = 1 compaction', async () => {
    const ctx = await openTestAgent({ model: model(), initialConfig: { providers: {} } });
    await ctx.restorePersisted();
    ctx.configure({
      provider: { ...CATALOGUED_PROVIDER, type: 'anthropic', model: 'claude-opus-4-5' },
      modelCapabilities: { ...CATALOGUED_MODEL_CAPABILITIES, maxContextSize: 200_000 },
      tools: ['Read'],
    });
    const loop = ctx.get(IAgentLoopService);
    loop.update({ thinkingLevel: 'medium' });
    const reasoning = 'r'.repeat(30_000);
    model().script(
      withUsage({ input: 4_000, output: 60 }, thinkSigned('first thought', 'sig_1', say('first'))),
      withUsage({ input: 8_000, output: 11_000 }, thinkSigned(reasoning, 'sig_2', say('answer'))),
      withUsage({ input: 18_000, output: 42 }, thinkSigned('third thought', 'sig_3', say('third'))),
    );
    for (const text of ['first question', 'second question']) {
      await ctx.rpc.prompt({ input: [{ type: 'text', text }] });
      await ctx.untilTurnEnd();
    }
    model().lane('compaction').script(say('Earlier work.'));
    const completed = ctx.once('compaction.completed');
    await ctx.rpc.beginCompaction({});
    await completed;

    const projected = projectCompactionBoundaryMessages(ctx.context.messages());
    const expected = estimateTokensForMessages(projected);
    expect(estimateTokensForMessages(projected, { keepThinking: true }))
      .toBeGreaterThan(expected + 10_000);
    const prefix = ctx.get(ISessionTokenCountingService).requestSize({
      systemPrompt: loop.getSystemPrompt(),
      tools: loop.previewRequestContent().tools.filter(tool => tool.deferred !== true),
      messages: [],
    });
    expect(ctx.tokenCounting.get()).toEqual({ size: expected, measured: 0, estimated: expected });
    expect(ctx.tokenCounting.statusSize()).toBe(prefix + expected);
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'continue' }] });
    await ctx.untilTurnEnd();
    expect(model().requests('main').at(-1)!.rawBody).not.toContain(reasoning);
  });

  it('clears encrypted thinking signatures on retained steps at request time without mutating context memory', async () => {
    const ctx = await openTestAgent({ model: model(), initialConfig: { providers: {} } });
    await ctx.restorePersisted();
    ctx.configure({
      provider: { ...CATALOGUED_PROVIDER, type: 'anthropic', model: 'claude-opus-5-6' },
      modelCapabilities: { ...CATALOGUED_MODEL_CAPABILITIES, maxContextSize: 262_144, thinking: true },
      tools: ['Read'],
    });
    ctx.get(IAgentLoopService).update({ thinkingLevel: 'medium' });

    const prompt = async (text: string) => {
      await ctx.rpc.prompt({ input: [{ type: 'text', text }] });
      await ctx.untilTurnEnd();
    };
    model().script(
      withUsage({ input: 8_000, output: 120 }, thinkSigned('Plan step one.', 'sig_step_1', say('first answer'))),
      withUsage({ input: 12_000, output: 140 }, thinkSigned('Plan step two.', 'sig_step_2', say('preserved answer'))),
    );
    await prompt('turn one');
    await prompt('turn two');

    model().lane('compaction').script(say('Compacted Claude 5.6 summary.'));
    const compacted = ctx.once('compaction.completed');
    await ctx.rpc.beginCompaction({});
    await compacted;

    expect(ctx.context.messages().find((entry) => entry.role === 'assistant')?.content).toEqual([
      { type: 'think', think: 'Plan step two.', encrypted: 'sig_step_2' },
      { type: 'text', text: 'preserved answer' },
    ]);

    model().script(
      withUsage({ input: 9_000, output: 100 }, thinkSigned('Plan step three.', 'sig_step_3', say('after compaction'))),
      withUsage({ input: 9_200, output: 70 }, say('follow-up reply')),
    );
    await prompt('continue after compaction');
    await prompt('follow up');

    const body = model().requests('main').at(-1)!.body as {
      readonly messages: readonly { readonly role: string; readonly content: readonly { readonly type: string; readonly signature?: string }[] }[];
    };
    const signatures = body.messages
      .flatMap((message) => (message.role === 'assistant' ? message.content : []))
      .flatMap((block) => (block.type === 'thinking' ? [block.signature ?? 'missing'] : []));
    expect(signatures).toEqual(['sig_step_3']);
    await ctx.expectResumeMatches();
  });

  it('falls back to K = 0 when Kimi keep = all unsigned thinking on the latest step exceeds the preserved step budget', async () => {
    const ctx = await openTestAgent({ model: model(), initialConfig: { providers: {} } });
    await ctx.restorePersisted();
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: { ...CATALOGUED_MODEL_CAPABILITIES, maxContextSize: 262_144, thinking: true },
      tools: ['Read'],
    });
    ctx.get(IAgentLoopService).update({ thinkingLevel: 'medium' });

    model().script(
      withUsage({ input: 4_000, output: 80 }, think('Short reasoning.', say('first answer'))),
      withUsage({ input: 8_000, output: 20_000 }, think(`deep reasoning ${'r '.repeat(500_000)}`, say('short final answer'))),
    );
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'first prompt' }] });
    await ctx.untilTurnEnd();
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'second prompt' }] });
    await ctx.untilTurnEnd();

    model().lane('compaction').script(say('Compacted huge Kimi reasoning step.'));
    const completed = ctx.once('compaction.completed');
    await ctx.rpc.beginCompaction({});
    await completed;

    const history = ctx.context.messages();
    expect(history.some((entry) => entry.role === 'assistant')).toBe(false);
    const summaryText = history
      .find((entry) => entry.attributes?.origin?.kind === 'compaction_summary')
      ?.content.map((part) => (part.type === 'text' ? part.text : ''))
      .join('') ?? '';
    expect(summaryText).not.toContain(POST_COMPACT_PRESERVED_TAIL_NOTE);
    await ctx.expectResumeMatches();
  });

  it('keeps history intact when shrinking the prefix would leave only orphaned tool results', async () => {
    const ctx = await openTestAgent({ model: model(), initialConfig: { providers: {} } }, permissionModeServices('yolo'));
    ctx.get(IAgentToolRegistryService).register(stubNativeTool<{ path: string }>({
      name: 'ReadHugePrefix',
      description: 'Return a large payload in an earlier step.',
      parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
      execute: () => ({ output: `EARLIER_HUGE_TOOL_RESULT_${'x'.repeat(120_000)}` }),
    }));
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: { ...CATALOGUED_MODEL_CAPABILITIES, maxContextSize: 262_144 },
      tools: ['ReadHugePrefix'],
    });
    await ctx.restorePersisted();

    model().script(
      withUsage({ input: 2_000, output: 60 }, call('ReadHugePrefix', { path: 'big.log' }, { id: 'call_big_prefix' })),
      withUsage({ input: 50_000, output: 40 }, say('Finished reading big.log.')),
    );
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'inspect big.log' }] });
    await ctx.untilTurnEnd();

    const before = ctx.context.messages();
    model().lane('compaction').script(httpError(400, { message: 'Context length exceeded' }));
    const failed = ctx.once('error');
    await ctx.rpc.beginCompaction({});
    await failed;

    const compactions = model().requests('compaction');
    expect(compactions).toHaveLength(1);
    expect(compactions[0]!.texts('assistant')).not.toContain('Finished reading big.log.');
    expect(ctx.context.messages()).toEqual(before);
    await ctx.expectResumeMatches();
  });

  it('carries dynamic tool schemas called by the preserved latest step across K = 1 compaction and restart', async () => {
    const deferredTool = LARGE_MCP_TOOL;
    const ctx = await openTestAgent({
      model: model(),
      initialConfig: { providers: {}, loopControl: { reservedContextSize: 0 } },
    });
    ctx.get(IAgentToolSelectAnnouncementsService);
    ctx.get(IAgentToolRegistryService).register(
      mcpTool(deferredTool, { type: 'object', properties: { query: { type: 'string' } } }),
      { source: 'mcp', disclosure: 'deferred' },
    );
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: { ...CATALOGUED_MODEL_CAPABILITIES, dynamically_loaded_tools: true },
    });
    await ctx.restorePersisted();
    await ctx.rpc.setPermission({ mode: 'yolo' });

    const prompt = async (text: string) => {
      await ctx.rpc.prompt({ input: [{ type: 'text', text }] });
      await ctx.untilTurnEnd();
    };
    model().script(
      withUsage({ input: 5_000, output: 80 }, call('select_tools', { names: [deferredTool] }, { id: 'call_select_1' })),
      withUsage({ input: 6_000, output: 90 }, call(deferredTool, { query: 'alpha' }, { id: 'call_deferred_1', invalid: true })),
      withUsage({ input: 7_000, output: 60 }, say('Alpha loaded and queried.')),
    );
    await prompt('query alpha with the deferred tool');

    ctx.appendUserMessage([{ type: 'text', text: 'compact while preserving the latest tool step' }]);
    appendContext(
      ctx.context,
      {
        role: 'assistant',
        content: [{ type: 'text', text: 'Calling deferred tool once more.' }],
        toolCalls: [{ type: 'function', id: 'call_deferred_preserved', name: deferredTool, arguments: '{}' }],
        usage: { inputOther: 12_000, output: 80, inputCacheRead: 0, inputCacheCreation: 0 },
      },
      { role: 'tool', toolCallId: 'call_deferred_preserved', content: [{ type: 'text', text: 'delta-result' }] },
    );

    model().lane('compaction').script(say('Summary before preserved deferred-tool step.'));
    const completed = ctx.once('compaction.completed');
    await ctx.rpc.beginCompaction({});
    await completed;

    expect(ctx.context.messages().some((entry) => entry.role === 'system')).toBe(false);

    model().script(
      withUsage({ input: 5_000, output: 70 }, call(deferredTool, { query: 'epsilon' }, { id: 'call_deferred_after', invalid: true })),
      withUsage({ input: 5_500, output: 50 }, say('Epsilon succeeded without reloading.')),
    );
    await prompt('call the deferred tool right after compaction');

    const textOf = (id: string) =>
      ctx.context.messages().find((entry) => entry.role === 'tool' && entry.toolCallId === id)
        ?.content.map((part) => (part.type === 'text' ? part.text : '')).join('') ?? '';
    expect(textOf('call_deferred_after')).not.toContain('select_tools');
    expect(textOf('call_deferred_after')).toContain('ok');
    const wireMessages = (model().requests('main').at(-2)!.body as {
      readonly messages: readonly {
        readonly role: string;
        readonly content?: string | readonly { readonly text?: string }[];
        readonly tool_calls?: readonly { readonly id?: string }[];
        readonly tools?: readonly { readonly function?: { readonly name?: string } }[];
      }[];
    }).messages;
    const wireTags = wireMessages.map((m) => {
      const contentText = typeof m.content === 'string'
        ? m.content
        : (m.content ?? []).map((p) => p.text ?? '').join('');
      if (contentText.includes(POST_COMPACT_PRESERVED_TAIL_NOTE)) return 'summary';
      if (m.role === 'system' && m.tools?.some((t) => t.function?.name === deferredTool) === true) return 'carried';
      if (m.role === 'assistant' && m.tool_calls?.some((c) => c.id === 'call_deferred_preserved') === true) return 'preserved';
      return m.role;
    });
    expect(wireTags.indexOf('summary')).toBeGreaterThanOrEqual(0);
    expect(wireTags.indexOf('carried')).toBeGreaterThan(wireTags.indexOf('summary'));
    expect(wireTags.indexOf('preserved')).toBeGreaterThan(wireTags.indexOf('carried'));
    await ctx.expectResumeMatches();
  });

  it('falls back to K = 0 when the latest step calls an unloaded runtime-added dynamic tool', async () => {
    const runtimeTool = 'mcp__late__search';
    const ctx = await openTestAgent({
      model: model(),
      initialConfig: { providers: {}, loopControl: { reservedContextSize: 0 } },
    });
    ctx.get(IAgentToolSelectAnnouncementsService);
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: { ...CATALOGUED_MODEL_CAPABILITIES, dynamically_loaded_tools: true },
    });
    await ctx.restorePersisted();
    await ctx.rpc.setPermission({ mode: 'yolo' });

    model().script(withUsage({ input: 2_000, output: 40 }, say('Initial turn complete.')));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'start session' }] });
    await ctx.untilTurnEnd();

    ctx.get(IAgentToolRegistryService).register(
      mcpTool(runtimeTool, { type: 'object', properties: { query: { type: 'string' } } }),
      { source: 'mcp', disclosure: 'deferred' },
    );
    await ctx.get(IAgentToolSelectService).prepareForRequest();

    ctx.appendUserMessage([{ type: 'text', text: 'try runtime tool without loading' }]);
    appendContext(
      ctx.context,
      {
        role: 'assistant',
        content: [{ type: 'text', text: 'Calling unloaded runtime tool.' }],
        toolCalls: [{ type: 'function', id: 'call_unloaded_runtime', name: runtimeTool, arguments: '{}' }],
        usage: { inputOther: 6_000, output: 50, inputCacheRead: 0, inputCacheCreation: 0 },
      },
      { role: 'tool', toolCallId: 'call_unloaded_runtime', content: [{ type: 'text', text: 'not loaded' }] },
    );

    model().lane('compaction').script(say('Summarized through unloaded runtime tool step.'));
    const completed = ctx.once('compaction.completed');
    await ctx.rpc.beginCompaction({});
    await completed;

    expect(ctx.context.messages().some((entry) => entry.role === 'assistant')).toBe(false);
    expect(ctx.get(IAgentToolSelectService).load([runtimeTool]).toLoad).toEqual([runtimeTool]);
    await ctx.expectResumeMatches();
  });

  it('freezes carried dynamic tool schemas at the compaction snapshot when tools change later', async () => {
    const deferredTool = LARGE_MCP_TOOL;
    const lateTool = 'mcp__late__after_compact';
    const ctx = await openTestAgent({
      model: model(),
      initialConfig: { providers: {}, loopControl: { reservedContextSize: 0 } },
    });
    ctx.get(IAgentToolSelectAnnouncementsService);
    const registry = ctx.get(IAgentToolRegistryService);
    let reg = registry.register(
      mcpTool(deferredTool, { type: 'object', properties: { query: { type: 'string' } } }),
      { source: 'mcp', disclosure: 'deferred' },
    );
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: { ...CATALOGUED_MODEL_CAPABILITIES, dynamically_loaded_tools: true },
    });
    await ctx.restorePersisted();
    await ctx.rpc.setPermission({ mode: 'yolo' });

    const prompt = async (text: string) => {
      await ctx.rpc.prompt({ input: [{ type: 'text', text }] });
      await ctx.untilTurnEnd();
    };
    model().script(
      withUsage({ input: 5_000, output: 80 }, call('select_tools', { names: [deferredTool] }, { id: 'call_sel_v1' })),
      withUsage({ input: 6_000, output: 60 }, say('Loaded v1.')),
    );
    await prompt('load deferred tool');

    ctx.appendUserMessage([{ type: 'text', text: 'run preserved step' }]);
    appendContext(
      ctx.context,
      {
        role: 'assistant',
        content: [{ type: 'text', text: 'Calling v1 and unknown.' }],
        toolCalls: [
          { type: 'function', id: 'call_v1_preserved', name: deferredTool, arguments: '{"query":"v1"}' },
          { type: 'function', id: 'call_unknown_before', name: lateTool, arguments: '{}' },
        ],
        usage: { inputOther: 10_000, output: 80, inputCacheRead: 0, inputCacheCreation: 0 },
      },
      { role: 'tool', toolCallId: 'call_v1_preserved', content: [{ type: 'text', text: 'v1-ok' }] },
      { role: 'tool', toolCallId: 'call_unknown_before', content: [{ type: 'text', text: 'unknown' }] },
    );

    model().lane('compaction').script(say('Summary before v1 preserved step.'));
    const completed = ctx.once('compaction.completed');
    await ctx.rpc.beginCompaction({});
    await completed;

    model().script(withUsage({ input: 5_000, output: 40 }, say('Post-compaction turn one.')));
    await prompt('turn one after compaction');

    reg.dispose();
    reg = registry.register(
      mcpTool(deferredTool, {
        type: 'object',
        properties: { query: { type: 'string' }, limit: { type: 'number' } },
        required: ['query', 'limit'],
      }),
      { source: 'mcp', disclosure: 'deferred' },
    );
    const lateReg = registry.register(
      mcpTool(lateTool, { type: 'object', properties: { id: { type: 'string' } } }),
      { source: 'mcp', disclosure: 'deferred' },
    );
    try {
      model().script(withUsage({ input: 5_400, output: 40 }, say('Post-compaction turn two.')));
      await prompt('turn two after schema update and late registration');

      expect(model().promptCacheProblems()).toEqual([]);
      const lastBody = model().requests('main').at(-1)!.body as {
        readonly messages: readonly {
          readonly role: string;
          readonly tools?: readonly {
            readonly function?: { readonly name?: string; readonly parameters?: Record<string, unknown> };
          }[];
        }[];
      };
      const carriedSystem = lastBody.messages.find((m) => m.role === 'system' && (m.tools?.length ?? 0) > 0);
      expect(carriedSystem?.tools?.map((t) => t.function?.name)).toEqual([deferredTool]);
      expect(carriedSystem?.tools?.[0]?.function?.parameters).toEqual({
        type: 'object',
        properties: { query: { type: 'string' } },
      });
      await ctx.expectResumeMatches();
    } finally {
      reg.dispose();
      lateReg.dispose();
    }
  });

  it('keeps the latest step out of the summary across repeated overflows', async () => {
    const ctx = await openTestAgent({ model: model(), initialConfig: { providers: {} } });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: { ...CATALOGUED_MODEL_CAPABILITIES, maxContextSize: 262_144 },
    });
    await ctx.restorePersisted();

    for (let i = 1; i <= 5; i++) {
      ctx.appendExchange(
        i,
        `user chunk ${i} ${'u '.repeat(14_000)}`,
        `assistant chunk ${i} ${'a '.repeat(14_000)}`,
        i * 25_000,
      );
    }
    ctx.appendExchange(
      6,
      `latest user ${'u '.repeat(4_000)}`,
      `latest step ${'r '.repeat(22_000)}`,
      160_000,
    );

    model().lane('compaction').script(
      httpError(400, { message: 'Context length exceeded' }),
      httpError(400, { message: 'Context length exceeded' }),
      say('Summary after shrinking twice.'),
    );

    const completed = ctx.once('compaction.completed');
    await ctx.rpc.beginCompaction({});
    await completed;

    const compactions = model().requests('compaction');
    expect(compactions).toHaveLength(3);
    for (const request of compactions) {
      expect(sentTexts(request).some((t) => t.includes('latest step'))).toBe(false);
    }
    expect(compactions[1]!.rawBody.length).toBeLessThan(compactions[0]!.rawBody.length);
    expect(compactions[2]!.rawBody.length).toBeLessThan(compactions[1]!.rawBody.length);
    expect(ctx.compactHistory().filter((message) => message.role === 'assistant')).toEqual([
      { role: 'assistant', text: expect.stringContaining('latest step') },
    ]);
    await ctx.expectResumeMatches();
  });

  it('steps down across five fallback ratios so a 1M history converges onto a 128k window within five attempts', async () => {
    const unitMessages = Array.from({ length: 100 }, (_, i) => createUserMessage(`m-${String(i)}`));
    expect(
      [1, 2, 3, 4, 5, 6].map(
        (attempt) => shrinkCompactionHistoryAfterOverflow(unitMessages, () => 10, undefined, attempt).length,
      ),
    ).toEqual([70, 60, 50, 40, 35, 35]);

    const ctx = await openTestAgent({ model: model(), initialConfig: { providers: {} } });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: { ...CATALOGUED_MODEL_CAPABILITIES, maxContextSize: 128_000 },
    });
    await ctx.restorePersisted();

    for (let i = 1; i <= 40; i++) {
      ctx.appendExchange(i, `user ${String(i)}`, `assistant ${String(i)}`, i * 20_000);
    }

    model().lane('compaction').script(
      httpError(400, { message: 'Context length exceeded' }),
      httpError(400, { message: 'Context length exceeded' }),
      httpError(400, { message: 'Context length exceeded' }),
      httpError(400, { message: 'Context length exceeded' }),
      say('Converged onto 128k window.'),
    );

    const completed = ctx.once('compaction.completed');
    await ctx.rpc.beginCompaction({});
    await completed;

    const compactions = model().requests('compaction');
    expect(compactions).toHaveLength(5);
    // 40 exchanges (~780k prefix before the preserved 40th step) shrink via 0.7 -> 0.6 -> 0.5 -> 0.4
    // down to < 10% of the prefix (<= 66k tokens), well inside the 128k target window.
    expect(compactions[4]!.view.messages.length).toBeLessThanOrEqual(9);
    expect(compactions[4]!.view.messages.length).toBeGreaterThanOrEqual(3);
  });
});

describe('FullCompaction degenerate summary validation and recovery', () => {
  const model = useTestkitModel({
    checkPromptCache: true,
    reportCachedTokens: true,
    requirePromptCacheKey: true,
    roleOf: (facts) =>
      facts.view.messages.some((message) => message.text.includes('Create a handoff summary for the'))
        ? 'compaction'
        : undefined,
  });

  it.each(['kimi', 'anthropic', 'openai', 'openai_responses', 'google-genai'] as const)(
    'recovers from a zero-text tool-calling compaction response without breaking the prompt cache over %s',
    async (type) => {
      const ctx = await openTestAgent({ model: model(), initialConfig: { providers: {} } });
      ctx.configure({
        provider: { ...CATALOGUED_PROVIDER, type },
        modelCapabilities: { ...CATALOGUED_MODEL_CAPABILITIES, maxContextSize: 262_144 },
        tools: ['Read'],
      });
      await ctx.restorePersisted();

      model().script(withUsage({ input: 12_000, output: 100 }, say('protocol reply')));
      await ctx.rpc.prompt({ input: [{ type: 'text', text: `PROTOCOL-TOOL-RETRY-${type}` }] });
      await ctx.untilTurnEnd();

      model().lane('compaction').script(
        call('Read', { path: 'main.cpp' }, { id: 'call_zero_text' }),
        say(`Here is the summary:\n\n<summary>\nRecovered summary over ${type}.\n</summary>`),
      );
      const compacted = ctx.once('compaction.completed');
      await ctx.rpc.beginCompaction({});
      await compacted;

      expect(model().requests('compaction')).toHaveLength(2);
      const summaryEntry = ctx.context.messages().find((entry) => entry.attributes?.origin?.kind === 'compaction_summary');
      const summaryText = summaryEntry?.content.map((part) => (part.type === 'text' ? part.text : '')).join('') ?? '';
      expect(summaryText).toContain(`Recovered summary over ${type}.`);
      expect(summaryText).not.toContain('Here is the summary:');
      expect(summaryText).not.toContain('<summary>');

      model().script(withUsage({ input: 8_000, output: 50 }, say('continued after recovered compaction')));
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'continue' }] });
      await ctx.untilTurnEnd();
      expect(model().promptCacheProblems()).toEqual([]);
      await ctx.expectResumeMatches();
    },
  );

  it.each([
    ['empty <summary> block', '<summary>   \n  </summary>'],
    ['empty unclosed <summary> tag', '<summary>   \n'],
    ['empty unclosed <summary> tag after preamble', 'Preamble\n<summary>   \n'],
  ] as const)('rejects an %s and retries once with a corrective user message', async (_label, badReply) => {
    const ctx = await openTestAgent({ model: model() });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
      tools: ['Read'],
    });
    await ctx.restorePersisted();

    model().script(withUsage({ input: 10_000, output: 80 }, say('initial reply')));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'initial question' }] });
    await ctx.untilTurnEnd();

    model().lane('compaction').script(
      say(badReply),
      say('<summary>Valid retried summary.</summary>'),
    );
    const compacted = ctx.once('compaction.completed');
    await ctx.rpc.beginCompaction({});
    await compacted;

    const compactions = model().requests('compaction');
    expect(compactions).toHaveLength(2);
    expect(compactions[1]!.view.messages.slice(-2).map((m) => m.role)).toEqual(['assistant', 'user']);
    expect(compactions[1]!.view.messages.at(-1)!.text).toContain('did not contain a valid <summary>...</summary> block');
    const summaryEntry = ctx.context.messages().find((entry) => entry.attributes?.origin?.kind === 'compaction_summary');
    const summaryText = summaryEntry?.content.map((part) => (part.type === 'text' ? part.text : '')).join('') ?? '';
    expect(summaryText).toContain('Valid retried summary.');
    expect(model().promptCacheProblems()).toEqual([]);
    await ctx.expectResumeMatches();
  });

  it('aborts compaction without wiping history when the model still calls tools on the corrective retry', async () => {
    const records: TelemetryRecord[] = [];
    const ctx = await openTestAgent({ model: model(), telemetry: recordingTelemetry(records) });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
      tools: ['Read'],
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 80);

    model().lane('compaction').script(
      call('Read', { path: 'a.ts' }, { id: 'call_bad_1', text: '我先看一下' }),
      call('Read', { path: 'b.ts' }, { id: 'call_bad_2', text: '再看一下' }),
    );
    const failed = ctx.once('error');
    await ctx.rpc.beginCompaction({});
    await failed;

    expect(model().requests('compaction')).toHaveLength(2);
    expect(records).toContainEqual({
      event: 'compaction_failed',
      properties: expect.objectContaining({
        source: 'manual',
        retry_count: 1,
        error_type: 'CompactionInvalidSummaryError',
      }),
    });
    expect(ctx.compactHistory()).toEqual([
      { role: 'user', text: 'old user one' },
      { role: 'assistant', text: 'old assistant one' },
      { role: 'user', text: 'recent user two' },
      { role: 'assistant', text: 'recent assistant two' },
    ]);
    await ctx.expectResumeMatches();
  });

  it.each([
    ['leading <summary> tag', '<summary>\nStarted writing summary without closing tag'],
    [
      'preamble before standalone <summary> tag',
      'Here is the summary:\n\n<summary>\nStarted writing summary without closing tag',
    ],
  ] as const)(
    'accepts a clean-stop summary with an unclosed %s without retrying',
    async (_label, unclosedReply) => {
      const ctx = await openTestAgent({ model: model() });
      ctx.configure({
        provider: CATALOGUED_PROVIDER,
        modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
        tools: ['Read'],
      });
      await ctx.restorePersisted();

      model().script(withUsage({ input: 10_000, output: 80 }, say('initial reply')));
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'initial question' }] });
      await ctx.untilTurnEnd();

      model().lane('compaction').script(say(unclosedReply));
      const compacted = ctx.once('compaction.completed');
      await ctx.rpc.beginCompaction({});
      await compacted;

      expect(model().requests('compaction')).toHaveLength(1);
      const summaryEntry = ctx.context.messages().find((entry) => entry.attributes?.origin?.kind === 'compaction_summary');
      const summaryText = summaryEntry?.content.map((part) => (part.type === 'text' ? part.text : '')).join('') ?? '';
      expect(summaryText).toContain('Started writing summary without closing tag');
      expect(summaryText).not.toContain('Here is the summary:');
      expect(summaryText).not.toContain('<summary>');

      model().script(withUsage({ input: 8_000, output: 50 }, say('continued after unclosed summary')));
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'continue' }] });
      await ctx.untilTurnEnd();
      expect(model().promptCacheProblems()).toEqual([]);
      await ctx.expectResumeMatches();
    },
  );
});
