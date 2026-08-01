import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { appendContext } from '../contextMemory/stubs';
import { tmpdir } from 'node:os';
import { join } from 'pathe';

import {
  type Message,
  type StreamedMessagePart,
  type ToolCall,
} from '@moonshot-ai/core/llm/message';
import { resolveEndpoint } from '@moonshot-ai/core/llm/endpoint';
import { afterEach, describe, expect, it, test as base, vi } from 'vitest';

import {
  DefaultCompactionStrategy,
} from '#/agent/fullCompaction/strategy';
import {
  fullCompactionAutoCompactionDisabledKey,
  fullCompactionIneffectiveAutoCompactionsKey,
} from '#/agent/fullCompaction/fullCompactionService';
import { IAgentStateService } from '#/agent/state/agentState';
import {
  buildCompactionContinuationText,
  COMPACTION_SUMMARY_PREFIX,
} from '#/agent/contextMemory/compactionHandoff';
import type { SystemTriggerOrigin } from '#/agent/contextMemory/types';
import { makeHookRunner } from '../../features/externalHooks/runner-stub';
import type { IExternalHooksRunnerService } from '#/features/externalHooks/app/externalHooksRunner';
import { MASTER_ENV } from '#/app/flag/flagService';
import { estimateTokensForMessages } from '#/session/tokenCounting/tokens';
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
  findGenerateCallPrefixBreak,
  hostEnvironmentServices,
  createMockProvider,
  permissionModeServices,
  providerHttpError,
  sessionServices,
  testAgent as createTestAgent,
  testkitAgentFixtures,
  type TestkitAgentFixtures,
  type MockProviderResponse,
} from '../../harness';
import { batch, call, held, httpError, say, think, withUsage } from '@moonshot-ai/testkit/model';
import { IFileSystemStorageService } from '#/persistence/interface/storage';
import { InMemoryStorageService } from '#/persistence/backends/memory/inMemoryStorageService';
import { ISessionTokenCountingService } from '#/session/tokenCounting/sessionTokenCounting';
import { renderCompactionInstruction } from '#/agent/fullCompaction/compactionInstruction';
import { IAgentToolSelectAnnouncementsService } from '#/agent/toolSelect/toolSelectAnnouncements';
import { IAgentToolPolicyService } from '#/agent/toolPolicy/toolPolicy';
import { IAgentToolSelectService } from '#/agent/toolSelect/toolSelect';
import {
  IAgentFullCompactionService,
  IModelOAuthTokens,
  ITelemetryService,
  IAgentToolRegistryService,
  DEFAULT_AGENT_PROFILE_NAME,
  DYNAMIC_TOOL_SCHEMA_VARIANT,
  normalizeAgentProfile,
  type ExecutableTool,
  type ResolvedAgentProfile,
  type ToolExecution,
} from '#/index';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import { IWireService } from '#/wire/wire';
import { IAgentTodoService } from '#/features/todo/todoService';
import { IAgentGoalService } from '#/features/goal/goalService';
import { HostFileSystem } from '#/os/backends/node-local/hostFsService';

type GenerateFn = NonNullable<TestAgentOptions['generate']>;

function testAgent(
  ...inputs: readonly (TestAgentServiceOverride | TestAgentOptions)[]
): TestAgentContext {
  const context = createTestAgent(...inputs);
  return context;
}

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
  systemPrompt: (context) =>
    [
      `cwd:${context.cwd ?? ''}`,
      `os:${context.osKind ?? ''}`,
      `shell:${context.shellName ?? ''}:${context.shellPath ?? ''}`,
      `agents:${context.agentsMd ?? ''}`,
      `ls:${context.cwdListing ?? ''}`,
      `extra:${context.additionalDirsInfo ?? ''}`,
    ].join('\n'),
  tools: ['Read', 'Write', 'Skill'],
});

describe('FullCompaction', () => {
  it('keeps oversized trailing user messages as recent', () => {
    const strategy = testCompactionStrategy();
    const single = [
      textMessage('user', 'old user'),
      textMessage('assistant', 'old assistant'),
      textMessage('user', `pending user ${'x'.repeat(1_200)}`),
    ];
    expect(strategy.computeCompactCount(single, 'auto')).toBe(2);

    const consecutive = [
      textMessage('user', 'old user'),
      textMessage('assistant', 'old assistant'),
      textMessage('user', `pending user one ${'x'.repeat(1_200)}`),
      textMessage('user', `pending user two ${'x'.repeat(1_200)}`),
    ];
    expect(strategy.computeCompactCount(consecutive, 'auto')).toBe(2);
  });

  it('backs off overflow compaction by at least five percent of the context window', () => {
    const strategy = testCompactionStrategy(1_000);
    const messages = [
      textMessage('user', 'old user'),
      textMessage('assistant', 'old assistant'),
      ...Array.from({ length: 20 }, () => [
        textMessage('user', 'continue'),
        textMessage('assistant', ''),
      ]).flat(),
    ];

    const reduced = strategy.reduceCompactOnOverflow(messages);
    const removed = messages.slice(reduced);

    expect(reduced).toBeGreaterThan(0);
    expect(estimateTokensForMessages(removed)).toBeGreaterThanOrEqual(50);
  });

  it('runs manual compaction and applies the compacted context', async () => {
    const records: TelemetryRecord[] = [];
    const ctx = testAgent({ telemetry: recordingTelemetry(records) });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
      tools: SNAPSHOT_VISIBLE_TOOLS,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendExchange(2, 'old user two', 'old assistant two', 40);
    ctx.appendExchange(3, 'recent user three', 'recent assistant three', 120);
    expect(ctx.context.started).toBe(false);
    const compacted = new Promise<void>((resolve) => {
      ctx.emitter.once('full_compaction.complete', () => {
        resolve();
      });
    });
    const completed = ctx.once('compaction.completed');

    ctx.mockNextResponse({ type: 'text', text: 'Compacted summary.' });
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
    expect(ctx.lastLlmInput()).toMatchInlineSnapshot(`
      system: <system-prompt>
      tools: Agent, AgentSwarm, CronCreate, CronDelete, CronList, ExitPlanMode
      messages:
        user: text "old user one"
        assistant: text "old assistant one"
        user: text "old user two"
        assistant: text "old assistant two"
        user: text "recent user three"
        assistant: text "recent assistant three"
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
      { role: 'user', text: buildCompactionContinuationText() },
    ]);
    expect(ctx.context.history().at(-2)?.content[0]).toMatchObject({
      type: 'text',
      text: expect.stringContaining('The conversation so far has been compacted'),
    });
    expect(ctx.context.history().at(-1)).toMatchObject({
      role: 'user',
      origin: { kind: 'injection', variant: 'compaction_continuation' },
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
        compacted_count: 6,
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

  it('holds the loop quiescence lease for the full manual compaction', async () => {
    const ctx = testAgent();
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
    const hook = ctx.get(IAgentFullCompactionService).hooks.onWillCompact.register(
      'test-quiescence',
      async (_task, next) => {
        started();
        await canCompact;
        await next();
      },
    );
    ctx.mockNextResponse({ type: 'text', text: 'Compacted summary.' });

    await ctx.restorePersisted();
    ctx.context.flushReminders();
    expect(ctx.get(IAgentFullCompactionService).begin({ source: 'manual' })).toBe(true);
    await compactionStarted;
    expect(ctx.get(IAgentLoopService).tryAcquireQuiescence()).toBeUndefined();

    release();
    await ctx.get(IAgentFullCompactionService).compacting?.promise;
    const lease = ctx.get(IAgentLoopService).tryAcquireQuiescence();
    expect(lease).toBeDefined();
    lease?.dispose();
    hook.dispose();
  });

  it('keeps the active profile system prompt frozen after compaction without resetting active tools', async () => {
    const homeDir = mkdtempSync(join(tmpdir(), 'kimi-compact-refresh-home-'));
    const workDir = mkdtempSync(join(tmpdir(), 'kimi-compact-refresh-work-'));
    try {
      writeFileSync(join(workDir, 'AGENTS.md'), 'old project instructions', 'utf-8');
      const ctx = testAgent(
        execEnvServices({ hostFs: new HostFileSystem() }),
        hostEnvironmentServices(homeDir),
        { autoConfigure: false, cwd: workDir },
      );
      ctx.configureRuntimeModel(CATALOGUED_PROVIDER, CATALOGUED_MODEL_CAPABILITIES);
      const profile = ctx.get(IAgentLoopService);
      await profile.applyProfile(EXACT_COMPACTION_PROFILE);
      profile.update({ activeToolNames: ['Read'] });

      const before = profile.data().systemPrompt;
      expect(before).toBe(exactCompactionPrompt(workDir, 'old project instructions'));

      writeFileSync(join(workDir, 'AGENTS.md'), 'new project instructions', 'utf-8');
      ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
      ctx.appendExchange(2, 'recent user two', 'recent assistant two', 80);
      const completed = ctx.once('compaction.completed');

      ctx.mockNextResponse({ type: 'text', text: 'Compacted summary.' });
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
    const ctx = testAgent(execEnvServices({ processRunner: createCommandRunner('should-not-run') }));
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
      tools: ['Bash'],
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.mockNextResponse({ type: 'text', text: 'I will wait for approval.' }, bashCall());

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
    expect(ctx.llmCalls).toHaveLength(1);

    ctx.mockNextResponse({ type: 'text', text: 'Turn done.' });
    approval.respond({ decision: 'rejected', selectedLabel: 'reject' });
    await ctx.untilTurnEnd();
    expect(ctx.get(IAgentLoopService).snapshot().activeTurnId).toBeUndefined();
  });

  it('projects the compacted prefix before sending the summary request', async () => {
    const ctx = testAgent();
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

    ctx.mockNextResponse({ type: 'text', text: 'Compacted summary.' });
    await ctx.rpc.beginCompaction({ instruction: 'Keep the important test facts.' });
    await compacted;

    const [compactionCall] = ctx.llmCalls;
    expect(compactionCall?.history.map((message) => message.role)).toEqual([
      'user',
      'assistant',
      'user',
      'assistant',
      'user',
    ]);
    expect(
      compactionCall?.history.some(
        (message) =>
          message.role === 'assistant' &&
          message.content.length === 0 &&
          message.toolCalls.length === 0,
      ),
    ).toBe(false);
  });

  it('force-refreshes OAuth credentials on compaction 401 and treats replay 401 as provider auth error', async () => {
    const tokenCalls: Array<boolean | undefined> = [];
    const authKeys: string[] = [];
    const oauthOptions = oauthTestAgentOptions(async (options) => {
      tokenCalls.push(options?.force);
      return options?.force === true ? 'forced-refresh-token' : 'fresh-token';
    });
    const generate: GenerateFn = createMockProvider(async (request) => {
      const endpoint = await resolveEndpoint(request.endpoint);
      authKeys.push(endpoint.apiKey ?? '<missing>');
      if (authKeys.length <= 2) {
        return providerHttpError(401, 'Unauthorized', { requestId: 'req-compact-401' });
      }
      return textResult('Recovered compacted summary.');
    });
    const ctx = testAgent(oauthOptions.services, {
      initialConfig: oauthOptions.initialConfig,
      generate,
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
    expect(authKeys).toEqual(['fresh-token', 'forced-refresh-token']);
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
    expect(authKeys).toEqual(['fresh-token', 'forced-refresh-token', 'fresh-token']);
    expect(tokenCalls.filter((force) => force === true)).toHaveLength(1);
    expect(ctx.compactHistory()).toEqual([
      { role: 'user', text: 'old user one' },
      { role: 'user', text: 'recent user two' },
      {
        role: 'user',
        text: expect.stringContaining('Recovered compacted summary.'),
      },
      { role: 'user', text: buildCompactionContinuationText() },
    ]);
    await ctx.expectResumeMatches();
  });

  it('fires PreCompact and PostCompact hooks from the compaction module', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kimi-compact-hooks-'));
    const hookLog = join(dir, 'hooks.jsonl');
    const hookCommand = hookPayloadLoggerCommand(hookLog);
    const ctx = testAgent({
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

    ctx.mockNextResponse({ type: 'text', text: 'Compacted summary.' });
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
      estimated_token_count: ctx.contextData().tokenCount,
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
    const ctx = testAgent({ hookEngine: { trigger } as unknown as IExternalHooksRunnerService });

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
    expect(ctx.llmCalls).toHaveLength(0);
  });

  it('reports compaction retry_count after a retryable generation failure recovers', async () => {
    const records: TelemetryRecord[] = [];
    let attempts = 0;
    const generate: GenerateFn = createMockProvider(async () => {
      attempts += 1;
      if (attempts === 1) {
        throw new Error('socket hang up');
      }
      return textResult('Recovered compacted summary.', 'trace-compact-1');
    });
    const ctx = testAgent({ generate, telemetry: recordingTelemetry(records) });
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

    expect(attempts).toBe(2);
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
    let attempts = 0;
    const generate: GenerateFn = createMockProvider(async () => {
      attempts += 1;
      if (attempts === 1) return providerHttpError(400, 'endpoint broken', { retryAfterMs: 1 })
      if (attempts === 2) return providerHttpError(404, 'model not found', { retryAfterMs: 1 })
      return textResult('Recovered compacted summary.');
    });
    const ctx = testAgent({ generate });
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

    expect(attempts).toBe(3);
    await ctx.expectResumeMatches();
  });

  it('lets context overflow reach compaction shrink instead of retrying when KIMI_CODE_INFINITE_RETRY is set', async () => {
    vi.stubEnv('KIMI_CODE_INFINITE_RETRY', '1');
    let attempts = 0;
    const generate: GenerateFn = createMockProvider(async () => {
      attempts += 1;
      if (attempts === 1) return providerHttpError(400, 'context length exceeded')
      return textResult('Recovered compacted summary.');
    });
    const ctx = testAgent({ generate });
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

    expect(attempts).toBe(2);
    await ctx.expectResumeMatches();
  });

  it('recovers from an image-format rejection with a media-stripped resend', async () => {
    let attempts = 0;
    let sawMedia = false;
    let sawStrippedResend = false;
    const generate: GenerateFn = createMockProvider(async (request, _signal) => {
      const history = [...request.content.messages];
      attempts += 1;
      const hasMedia = history.some((message) =>
        message.content.some((part) => part.type === 'image_url' || part.type === 'video_url'),
      );
      if (hasMedia) {
        sawMedia = true;
        return providerHttpError(400, 'unsupported image format: image/avif')
      }
      sawStrippedResend = true;
      return textResult('Recovered compacted summary.');
    });
    const ctx = testAgent({ generate });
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

    expect(attempts).toBe(2);
    expect(sawMedia).toBe(true);
    expect(sawStrippedResend).toBe(true);
    await ctx.expectResumeMatches();
  });

  it('recovers from a request-body 413 with a media-degraded resend', async () => {
    let attempts = 0;
    let sawFullMedia = false;
    let sawDegradedResend = false;
    const generate: GenerateFn = createMockProvider(async (request, _signal) => {
      const history = [...request.content.messages];
      attempts += 1;
      const mediaCount = history.reduce(
        (count, message) =>
          count +
          message.content.filter((part) => part.type === 'image_url' || part.type === 'video_url')
            .length,
        0,
      );
      if (mediaCount > 2) {
        sawFullMedia = true;
        return providerHttpError(413, 'Request Entity Too Large')
      }
      sawDegradedResend = true;
      return textResult('Recovered compacted summary.');
    });
    const ctx = testAgent({ generate });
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

    expect(attempts).toBe(2);
    expect(sawFullMedia).toBe(true);
    expect(sawDegradedResend).toBe(true);
    await ctx.expectResumeMatches();
  });

  it('retries compaction responses with empty summaries on the same history before applying context', async () => {
    vi.useFakeTimers();
    const firstEmptySummary = deferred<void>();
    const inputs: string[][] = [];
    let attempts = 0;
    const generate: GenerateFn = createMockProvider(async (request) => {
      attempts += 1;
      inputs.push(inputHistorySnapshot(request.content.messages));
      if (attempts <= 2) {
        if (attempts === 1) firstEmptySummary.resolve();
        return textResult(attempts === 1 ? '' : '   \n');
      }
      return textResult('Recovered compacted summary.');
    });
    const ctx = testAgent({ generate });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 80);
    const compacted = ctx.once('full_compaction.complete');
    const completed = ctx.once('compaction.completed');

    await ctx.rpc.beginCompaction({});
    await firstEmptySummary.promise;
    await vi.advanceTimersByTimeAsync(10_000);
    await compacted;
    await completed;

    expect(attempts).toBe(3);
    expect(inputs[1]).toEqual(inputs[0]);
    expect(inputs[2]).toEqual(inputs[0]);
    expect(ctx.compactHistory()).toEqual([
      { role: 'user', text: 'old user one' },
      { role: 'user', text: 'recent user two' },
      { role: 'user', text: `${COMPACTION_SUMMARY_PREFIX}\nRecovered compacted summary.` },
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
    const firstThinkOnly = deferred<void>();
    const inputs: string[][] = [];
    let attempt = 0;
    const generate: GenerateFn = createMockProvider(async (request) => {
      attempt += 1;
      inputs.push(inputHistorySnapshot(request.content.messages));
      if (attempt === 1) {
        firstThinkOnly.resolve();
        return {
          parts: [{ type: 'think', think: 'Reasoning about the summary but never writing it...' }],
          usage: null,
          finishReason: null,
        };
      }
      return {
        parts: [{ type: 'text', text: 'Recovered compacted summary.' }],
        usage: null,
        finishReason: 'completed',
      };
    });
    const ctx = testAgent({ generate });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 80);
    const compacted = ctx.once('full_compaction.complete');
    const completed = ctx.once('compaction.completed');

    await ctx.rpc.beginCompaction({});
    await firstThinkOnly.promise;
    await vi.advanceTimersByTimeAsync(10_000);
    await compacted;
    await completed;

    expect(inputs).toHaveLength(2);
    expect(inputs[1]).toEqual(inputs[0]);
    expect(ctx.compactHistory()).toEqual([
      { role: 'user', text: 'old user one' },
      { role: 'user', text: 'recent user two' },
      { role: 'user', text: `${COMPACTION_SUMMARY_PREFIX}\nRecovered compacted summary.` },
      { role: 'user', text: buildCompactionContinuationText() },
    ]);
    vi.useRealTimers();
    await ctx.expectResumeMatches();
  });

  it('reduces the compacted prefix and retries when compaction receives plain 413', async () => {
    vi.useFakeTimers();
    const firstAttemptFailed = deferred<void>();
    let attempts = 0;
    const inputs: string[][] = [];
    const generate: GenerateFn = createMockProvider(async (request, _signal) => {
      const history = [...request.content.messages];
      attempts += 1;
      inputs.push(inputHistorySnapshot(history));
      if (attempts === 1) {
        firstAttemptFailed.resolve();
        return providerHttpError(413, 'Request Entity Too Large', { requestId: 'req-compact-plain-413' })
      }
      return textResult('Recovered compacted summary.');
    });
    const ctx = testAgent({ generate });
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
    await firstAttemptFailed.promise;
    await vi.advanceTimersByTimeAsync(10_000);
    await compacted;
    await completed;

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
    const inputs: string[][] = [];
    const firstResponse = deferred<void>();
    let attempt = 0;
    const generate: GenerateFn = createMockProvider(async (request) => {
      attempt += 1;
      inputs.push(inputHistorySnapshot(request.content.messages));
      if (attempt === 1) {
        firstResponse.resolve();
      }
      return {
        parts: [{ type: 'think', think: 'Still only thinking, no summary produced.' }],
        usage: null,
        finishReason: null,
      };
    });
    const ctx = testAgent({ generate, telemetry: recordingTelemetry(records) });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 80);
    const failed = ctx.once('error');

    await ctx.rpc.beginCompaction({});
    await firstResponse.promise;
    await vi.advanceTimersByTimeAsync(60_000);
    await failed;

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
    const inputs: string[][] = [];
    const generate: GenerateFn = createMockProvider(async (request) => {
      inputs.push(inputHistorySnapshot(request.content.messages));
      return {
        parts: [{ type: 'think', think: 'Filtered while reasoning about the summary.' }],
        usage: null,
        finishReason: 'filtered',
        rawFinishReason: 'content_filter',
      };
    });
    const ctx = testAgent({ generate });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 80);
    const failed = ctx.once('error');

    await ctx.rpc.beginCompaction({});
    await failed;

    expect(inputs).toHaveLength(1);
    expect(ctx.compactHistory()).toEqual([
      { role: 'user', text: 'old user one' },
      { role: 'assistant', text: 'old assistant one' },
      { role: 'user', text: 'recent user two' },
      { role: 'assistant', text: 'recent assistant two' },
    ]);
  });

  it('fails the compaction instead of compacting an empty history when overflow shrink drops everything', async () => {
    let calls = 0;
    const generate: GenerateFn = createMockProvider(async () => {
      calls += 1;
      if (calls === 1) {
        return providerHttpError(400, 'Context length exceeded', { requestId: 'req-shrink-empty' })
      }
      return textResult('Groundless summary.');
    });
    const ctx = testAgent({ generate });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    ctx.appendExchange(1, 'small user one', 'small assistant one', 20);
    appendContext(ctx.context,{
      role: 'user',
      content: [{ type: 'text', text: 'X'.repeat(400_000) }],
    });
    const failed = ctx.once('error');

    await ctx.rpc.beginCompaction({});
    await failed;

    expect(calls).toBe(1);
    expect(ctx.context.history()).toHaveLength(3);
  });

  it('waits before retrying compaction generation after a retryable failure', async () => {
    vi.useFakeTimers();
    const firstAttemptFailed = deferred<void>();
    let attempts = 0;
    const generate: GenerateFn = createMockProvider(async () => {
      attempts += 1;
      if (attempts === 1) {
        firstAttemptFailed.resolve();
        throw new Error('socket hang up');
      }
      return textResult('Recovered compacted summary.');
    });
    const ctx = testAgent({ generate });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 80);
    const compacted = ctx.once('full_compaction.complete');

    await ctx.rpc.beginCompaction({});
    await firstAttemptFailed.promise;
    await vi.advanceTimersByTimeAsync(299);

    expect(attempts).toBe(1);

    await vi.advanceTimersByTimeAsync(10_000);
    await compacted;

    expect(attempts).toBe(2);
    vi.useRealTimers();
    await ctx.expectResumeMatches();
  });

  it('cancels retry backoff without retaining the failed compaction request id', async () => {
    vi.useFakeTimers();
    const records: TelemetryRecord[] = [];
    const firstAttemptFailed = deferred<void>();
    let attempts = 0;
    const generate: GenerateFn = createMockProvider(async () => {
      attempts += 1;
      if (attempts === 1) {
        firstAttemptFailed.resolve();
      }
      return providerHttpError(429, 'rate limited', { traceId: 'trace-compact-retry' });
    });
    const ctx = testAgent({ generate, telemetry: recordingTelemetry(records) });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 80);
    const cancelled = ctx.once('compaction.cancelled');

    await ctx.rpc.beginCompaction({});
    await firstAttemptFailed.promise;
    const fullCompaction = ctx.get(IAgentFullCompactionService);
    expect(fullCompaction.compacting?.requestId).toBeUndefined();

    void ctx.rpc.cancelCompaction({});
    await cancelled;
    await vi.advanceTimersByTimeAsync(10_000);

    expect(attempts).toBe(1);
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
    const firstAttemptFailed = deferred<void>();
    const generate: GenerateFn = createMockProvider(async () => {
      firstAttemptFailed.resolve();
      throw new Error('compaction exploded');
    });
    const ctx = testAgent({ generate, telemetry: recordingTelemetry(records) });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 80);
    const failed = ctx.once('error');

    await ctx.rpc.beginCompaction({});
    await firstAttemptFailed.promise;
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
            message: expect.stringContaining('compaction exploded'),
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
    const generate: GenerateFn = createMockProvider(async () => {
      return providerHttpError(400, 'Bad request', { traceId: 'trace-compact-fail' });
    });
    const ctx = testAgent({ generate, telemetry: recordingTelemetry(records) });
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
    const firstAttemptFailed = deferred<void>();
    const generate: GenerateFn = createMockProvider(async () => {
      firstAttemptFailed.resolve();
      return {
        parts: [{ type: 'text', text: 'partial summary' }],
        error: new Error('stream reset'),
        requestId: 'trace-mid-stream',
      };
    });
    const ctx = testAgent({ generate, telemetry: recordingTelemetry(records) });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 80);
    ctx.get(ITelemetryService).setContext({ request_id: 'trace-turn-1' });
    const failed = ctx.once('error');

    await ctx.rpc.beginCompaction({});
    await firstAttemptFailed.promise;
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
    let attempts = 0;
    const generate: GenerateFn = createMockProvider(async () => {
      attempts += 1;
      return providerHttpError(400, 'Bad request')
    });
    const ctx = testAgent({ generate });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: { ...CATALOGUED_MODEL_CAPABILITIES, maxContextSize: 14 },
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 1);

    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'x'.repeat(40) }] });
    const events = await ctx.untilTurnEnd();

    expect(attempts).toBe(1);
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
        event: 'turn.ended',
        args: expect.objectContaining({
          turnId: 0,
          reason: 'failed',
          error: expect.objectContaining({
            code: 'compaction.failed',
            message: 'APIStatusError: Bad request',
          }),
          interruptReason: 'error',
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
    const started = deferred<void>();
    let signal: AbortSignal | undefined;
    const generate: GenerateFn = createMockProvider(async (request, requestSignal) => {
      const options = {
        signal: requestSignal,
        cacheKey: request.model.cacheKey,
        sampling: request.model.sampling,
        thinking: request.model.thinking,
        maxOutputTokens: request.model.maxOutputTokens,
        maxContextSize: request.model.spec.maxContextSize,
        usedTokens: request.content.usedTokens,
      };
      signal = options.signal;
      started.resolve();
      return new Promise(() => {});
    });
    const ctx = testAgent({ generate });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 80);

    const pending = ctx.rpc.beginCompaction({}).catch(() => {});
    await started.promise;
    await ctx.dispose();

    expect(signal?.aborted).toBe(true);
    await pending;
  });

  it('does not apply a summary that arrives after the compaction was cancelled', async () => {
    const started = deferred<void>();
    const release = deferred<void>();
    const generate = createMockProvider(async () => {
      started.resolve();
      await release.promise;
      return {
        id: null,
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'Late summary.' }],
          toolCalls: [],
        },
        usage: null,
        finishReason: 'completed',
        rawFinishReason: 'stop',
      };
    });
    const ctx = testAgent({ generate });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 80);

    await ctx.rpc.beginCompaction({});
    await started.promise;
    const fullCompaction = ctx.get(IAgentFullCompactionService);
    const task = fullCompaction.compacting;
    expect(task).not.toBeNull();
    fullCompaction.cancel();
    release.resolve();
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
    let attempts = 0;
    const generate: GenerateFn = createMockProvider(async () => {
      attempts += 1;
      return {
        ...textResult('Partial summary.'),
        finishReason: 'truncated',
        rawFinishReason: 'length',
      };
    });
    const ctx = testAgent({ generate });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 80);
    const failed = ctx.once('error');

    await ctx.rpc.beginCompaction({});
    await failed;

    expect(attempts).toBe(1);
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
    const firstAttemptFailed = deferred<void>();
    let attempts = 0;
    const generate: GenerateFn = createMockProvider(async () => {
      attempts += 1;
      if (attempts === 1) {
        firstAttemptFailed.resolve();
      }
      throw new Error('socket hang up');
    });
    const ctx = testAgent({ generate, telemetry: recordingTelemetry(records) });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 80);
    const failed = ctx.once('error');

    await ctx.rpc.beginCompaction({});
    await firstAttemptFailed.promise;
    await vi.advanceTimersByTimeAsync(60_000);
    await failed;

    expect(attempts).toBe(5);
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

  it('honors loopControl.compactionMaxAttempts for retryable generation failures', async () => {
    vi.useFakeTimers();
    const records: TelemetryRecord[] = [];
    const firstAttemptFailed = deferred<void>();
    let attempts = 0;
    const generate: GenerateFn = createMockProvider(async () => {
      attempts += 1;
      if (attempts === 1) {
        firstAttemptFailed.resolve();
      }
      throw new Error('socket hang up');
    });
    const ctx = testAgent({
      generate,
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
    await firstAttemptFailed.promise;
    await vi.advanceTimersByTimeAsync(60_000);
    await failed;

    expect(attempts).toBe(2);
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
    const firstAttemptFailed = deferred<void>();
    let attempts = 0;
    const generate: GenerateFn = createMockProvider(async () => {
      attempts += 1;
      if (attempts === 1) {
        firstAttemptFailed.resolve();
        throw new Error('socket hang up');
      }
      return {
        ...textResult('Partial summary.'),
        finishReason: 'truncated',
        rawFinishReason: 'length',
      };
    });
    const ctx = testAgent({
      generate,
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
    await firstAttemptFailed.promise;
    await vi.advanceTimersByTimeAsync(60_000);
    await failed;

    expect(attempts).toBe(2);
    vi.useRealTimers();
    await ctx.expectResumeMatches();
  });

  it('renders rich compacted history without dropping non-text context', async () => {
    const ctx = testAgent();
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

    ctx.mockNextResponse({ type: 'text', text: 'Rich summary.' });
    const completed = ctx.once('compaction.completed');
    await ctx.rpc.beginCompaction({});
    await compacted;
    await completed;

    await ctx.expectResumeMatches();
  });

  it('closes an unresolved tool exchange in the compaction prompt with a synthetic result', async () => {
    const ctx = testAgent();
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
      tools: SNAPSHOT_VISIBLE_TOOLS,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendPartiallyResolvedParallelToolExchange();
    const compacted = ctx.once('full_compaction.complete');
    const completed = ctx.once('compaction.completed');

    ctx.mockNextResponse({ type: 'text', text: 'Compacted before open tools.' });
    await ctx.rpc.beginCompaction({ instruction: 'Keep stable facts.' });
    await compacted;
    await completed;

    expect(ctx.lastLlmInput()).toMatchInlineSnapshot(`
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
    expect(ctx.context.history().map((message) => message.role)).toEqual([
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
    expect(ctx.context.history().map((message) => message.role)).toEqual([
      'user',
      'user',
      'user',
      'user',
    ]);
    await ctx.expectResumeMatches();
  });

  const testkitTest = base.extend<TestkitAgentFixtures>(testkitAgentFixtures(permissionModeServices('yolo')));

  testkitTest(
    'sends turn and compaction requests the same paired history for a failed turn with unanswered tool calls',
    async ({ agent: ctx, model }) => {
      const lookupTool: ExecutableTool<{ query: string }> = {
        name: 'Lookup',
        description: 'Look up a short test value.',
        parameters: {
          type: 'object',
          properties: { query: { type: 'string' } },
          required: ['query'],
          additionalProperties: false,
        },
        resolveExecution: () => ({
          approvalRule: 'Lookup',
          execute: async () => ({ output: 'lookup-result' }),
        }),
      };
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
      const projectedAssistant = loop.history().find((message) => message.role === 'assistant');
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

  function expectedEstimatedCompactionTokensAfter(
    ctx: TestAgentContext,
    contextSummary: string,
  ): number {
    const tokenCounting = ctx.get(ISessionTokenCountingService);
    const requestOverhead = tokenCounting.requestSize({
      systemPrompt: ctx.context.getSystemPrompt(),
      tools: ctx
        .get(IAgentToolSelectService)
        .defaultTools()
        .filter((tool) => tool.deferred !== true),
      messages: [],
    });
    const nonSummaryMessages = ctx.context
      .history()
      .filter((message) => message.origin?.kind !== 'compaction_summary');
    return (
      requestOverhead +
      tokenCounting.estimateText(contextSummary) +
      tokenCounting.estimateMessages(nonSummaryMessages)
    );
  }

  testkitTest.for([
    {
      label: 'discarded think blocks with thinking enabled',
      thinkingLevel: 'high' as const,
      expectedEffort: 'on',
      step: () =>
        withUsage(
          { input: 50_000, output: 8_000 },
          think('Extended reasoning discarded from the compacted context.', say('Concise summary.')),
        ),
    },
    {
      label: 'hidden reasoning output tokens when thinking is enabled without think blocks',
      thinkingLevel: 'high' as const,
      expectedEffort: 'on',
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
      if (thinkingLevel !== 'off') {
        ctx.get(IAgentLoopService).update({ thinkingLevel });
      }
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
      const contextSummary = applyArgs?.['contextSummary'] as string;
      const expectedTokensAfter = expectedEstimatedCompactionTokensAfter(ctx, contextSummary);
      expect(tokensAfter).toBe(expectedTokensAfter);
      expect(tokensAfter).toBe(ctx.tokenCounting.get().size);
      expect(applyArgs?.['summaryOutputTokens']).toBeUndefined();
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
      const contextSummary = applyArgs?.['contextSummary'] as string;
      expect(tokensAfter).toBe(expectedEstimatedCompactionTokensAfter(ctx, contextSummary));
      expect(applyArgs?.['summaryOutputTokens']).toBeUndefined();
      await ctx.expectResumeMatches();
    },
  );

  testkitTest(
    'uses measured summary output tokens when thinking is off and response has no think blocks',
    async ({ agent: ctx, model }) => {
      ctx.configure({ modelCapabilities: CATALOGUED_MODEL_CAPABILITIES });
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
      expect(applyArgs?.['summaryOutputTokens']).toBeGreaterThanOrEqual(600);
      await ctx.expectResumeMatches();
    },
  );

  testkitTest(
    'renders one identical wall time header for tool results across turn, compaction and resume',
    async ({ agent: ctx, model }) => {
      ctx.get(IAgentToolRegistryService).register({
        name: 'mcp__test__run',
        description: 'Run a short test task.',
        parameters: { type: 'object', properties: {}, additionalProperties: false },
        resolveExecution: () => ({
          approvalRule: 'mcp__test__run',
          execute: async () => ({ output: 'run-result' }),
        }),
      } satisfies ExecutableTool);
      ctx.get(IAgentToolRegistryService).register({
        name: 'mcp__test__fetch',
        description: 'Fetch a short test page.',
        parameters: {
          type: 'object',
          properties: { url: { type: 'string' } },
          required: ['url'],
          additionalProperties: false,
        },
        resolveExecution: () => ({ output: 'fetch-result', isError: true }),
      } satisfies ExecutableTool);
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
    const ctx = testAgent();
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
      tools: SNAPSHOT_VISIBLE_TOOLS,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 80);
    const compacted = ctx.once('full_compaction.complete');
    const completed = ctx.once('compaction.completed');

    ctx.mockNextResponse({ type: 'text', text: 'Compacted prefix.' });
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
    expect(ctx.lastLlmInput()).toMatchInlineSnapshot(`
      system: <system-prompt>
      tools: Agent, AgentSwarm, CronCreate, CronDelete, CronList, ExitPlanMode
      messages:
        user: text "old user one"
        assistant: text "old assistant one"
        user: text "recent user two"
        assistant: text "recent assistant two"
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
          "text": "new user while compacting",
        },
        {
          "role": "user",
          "text": "The conversation so far has been compacted to free up context. What follows is your own working summary of this task — use it to continue your train of thought rather than starting over. Do not redo work it reports as done or re-run checks it reports as passed; check anything it marks as unverified before relying on it. Any user messages earlier in this context are preserved verbatim from the compacted conversation; where a system-reminder note among them marks an omitted middle section, the user messages it replaced are covered by this summary. The summary records which earlier requests were already addressed.
      Compacted prefix.",
        },
        {
          "role": "user",
          "text": "<system-reminder>
      Context compaction is complete — continue the work that was in progress when it began.
      </system-reminder>",
        },
      ]
    `);
    await ctx.expectResumeMatches();
  });

  it('cancels a manual compaction when an assistant exchange is appended while compacting', async () => {
    const ctx = testAgent();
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
    ctx.mockNextResponse({ type: 'text', text: firstSummary });
    const cancelled = ctx.once('compaction.cancelled');
    await ctx.rpc.beginCompaction({});
    ctx.appendExchange(2, 'new user while compacting', 'new assistant while compacting', 6_000);
    await cancelled;

    const events = ctx.newEvents();
    expect(countEvents(events, 'full_compaction.cancel')).toBe(1);
    expect(countEvents(events, 'compaction.started')).toBe(1);
    expect(countEvents(events, 'compaction.completed')).toBe(0);
    expect(ctx.llmCalls).toHaveLength(1);
    const [firstCompactionCall] = ctx.llmCalls;
    expect(firstCompactionCall?.history.map(messageText)).not.toContain('new user while compacting');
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
    const compactionHistories: string[][] = [];
    const generate: GenerateFn = createMockProvider(async (request) => {
      compactionHistories.push(request.content.messages.map(messageText));
      if (compactionHistories.length === 1) {
        return providerHttpError(400, 'Context length exceeded', { requestId: 'req-over-window' });
      }
      return textResult('Auto summary.');
    });
    const ctx = testAgent({ generate });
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
    const initialTokens = estimateTokensForMessages(ctx.context.history());
    ctx.get(IAgentFullCompactionService).begin({ source: 'auto', instruction: undefined });
    await completed;
    await ctx.wire.flush();

    const events = ctx.newEvents();
    expect(initialTokens).toBeGreaterThan(maxContextTokens);
    expect(countEvents(events, 'full_compaction.complete')).toBe(1);
    expect(countEvents(events, 'compaction.completed')).toBe(1);
    expect(compactionHistories).toHaveLength(2);
    expect(compactionHistories[0]!.some((text) => text.includes('history chunk 1 '))).toBe(true);
    expect(compactionHistories[1]!.some((text) => text.includes('history chunk 1 '))).toBe(false);
    expect(compactionHistories[1]!.some((text) => text.includes('history chunk 22'))).toBe(true);
    expect(ctx.contextData().tokenCount).toBeLessThan(maxContextTokens * 0.85);
    await ctx.expectResumeMatches();
  });

  it('cancels when the compacted prefix changes before completion', async () => {
    const ctx = testAgent();
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
      tools: SNAPSHOT_VISIBLE_TOOLS,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 80);
    const canceled = ctx.once('full_compaction.cancel');

    ctx.mockNextResponse({ type: 'text', text: 'Stale summary.' });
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
    expect(ctx.lastLlmInput()).toMatchInlineSnapshot(`
      system: <system-prompt>
      tools: Agent, AgentSwarm, CronCreate, CronDelete, CronList, ExitPlanMode
      messages:
        user: text "old user one"
        assistant: text "old assistant one"
        user: text "recent user two"
        assistant: text "recent assistant two"
        user: text <compaction-instruction>
    `);
    expect(ctx.compactHistory()).toMatchInlineSnapshot(`[]`);
    await ctx.expectResumeMatches();
  });

  it('keeps an injection appended during the summary request', async () => {
    let ctx!: TestAgentContext;
    const generate: GenerateFn = createMockProvider(async () => {
      ctx.appendSystemReminder('RACE-NOTIFY-OUTPUT', {
        kind: 'injection',
        variant: 'race-notification',
      });
      return textResult('Compacted summary.');
    });
    ctx = testAgent({ generate });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
      tools: SNAPSHOT_VISIBLE_TOOLS,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    const completed = ctx.once('compaction.completed');

    await ctx.rpc.beginCompaction({});
    await completed;

    const events = ctx.newEvents();
    expect(countEvents(events, 'full_compaction.complete')).toBe(1);
    expect(countEvents(events, 'full_compaction.cancel')).toBe(0);
    expect(ctx.context.history().at(-1)?.origin).toEqual({
      kind: 'injection',
      variant: 'race-notification',
    });
    expect(ctx.context.history().at(-2)?.origin).toEqual({
      kind: 'injection',
      variant: 'compaction_continuation',
    });
    expect(ctx.compactHistory().map((entry) => entry.text).join('\n')).toContain(
      'Compacted summary.',
    );
    await ctx.expectResumeMatches();
  });

  it('completes when the request-time reconcile injects a tool update reminder', async () => {
    const ctx = testAgent();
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
      { ...mcpTool('mcp__demo__alpha', {}), description: 'mcp__demo__alpha desc v2' },
      { source: 'mcp' },
    );
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    const completed = ctx.once('compaction.completed');
    ctx.mockNextResponse({ type: 'text', text: 'Compacted summary.' });

    await ctx.rpc.beginCompaction({});
    await completed;

    const events = ctx.newEvents();
    expect(countEvents(events, 'full_compaction.complete')).toBe(1);
    expect(countEvents(events, 'full_compaction.cancel')).toBe(0);
    expect(ctx.context.history().at(-1)?.origin).toMatchObject({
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
    const ctx = testAgent({ telemetry: recordingTelemetry(records) });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
      tools: SNAPSHOT_VISIBLE_TOOLS,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 100);
    ctx.appendExchange(2, 'old user two', 'old assistant two', 200);
    ctx.appendExchange(3, 'recent user three', 'recent assistant three', 950_000);

    ctx.mockNextResponse({ type: 'text', text: 'Auto compacted summary.' });
    ctx.mockNextResponse({ type: 'text', text: 'I can answer after compaction.' });
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Answer after compacting' }] });

    const events = await ctx.untilTurnEnd();
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: '[wire]', event: 'context.append_message' }),
        expect.objectContaining({ type: '[wire]', event: 'turn.prompt' }),
        expect.objectContaining({ type: '[rpc]', event: 'turn.started' }),
        expect.objectContaining({ type: '[wire]', event: 'full_compaction.begin' }),
        expect.objectContaining({ type: '[rpc]', event: 'compaction.blocked' }),
        expect.objectContaining({ type: '[wire]', event: 'full_compaction.complete' }),
        expect.objectContaining({ type: '[rpc]', event: 'turn.step.started' }),
        expect.objectContaining({ type: '[rpc]', event: 'turn.ended' }),
      ]),
    );
    expect(eventIndex(events, 'turn.prompt')).toBeLessThan(
      eventIndex(events, 'full_compaction.begin'),
    );
    expect(eventIndex(events, 'full_compaction.begin')).toBeLessThan(
      eventIndex(events, 'full_compaction.complete'),
    );
    expect(eventIndex(events, 'compaction.blocked')).toBeLessThan(
      eventIndex(events, 'full_compaction.complete'),
    );
    expect(eventIndex(events, 'turn.step.started')).toBeLessThan(
      eventIndex(events, 'full_compaction.begin'),
    );
    expect(eventIndex(events, 'full_compaction.complete')).toBeLessThan(
      eventIndex(events, 'turn.ended'),
    );
    expect(ctx.llmInputs()).toMatchInlineSnapshot(`
      call 1:
        system: <system-prompt>
        tools: Agent, AgentSwarm, CronCreate, CronDelete, CronList, ExitPlanMode
        messages:
          user: text "old user one"
          assistant: text "old assistant one"
          user: text "old user two"
          assistant: text "old assistant two"
          user: text "recent user three"
          assistant: text "recent assistant three"
          user: text "Answer after compacting"
          user: text <compaction-instruction>

      call 2:
        messages:
          user: text "old user one"
          user: text "old user two"
          user: text "recent user three"
          user: text "Answer after compacting"
          user: text "The conversation so far has been compacted to free up context. What follows is your own working summary of this task — use it to continue your train of thought rather than starting over. Do not redo work it reports as done or re-run checks it reports as passed; check anything it marks as unverified before relying on it. Any user messages earlier in this context are preserved verbatim from the compacted conversation; where a system-reminder note among them marks an omitted middle section, the user messages it replaced are covered by this summary. The summary records which earlier requests were already addressed.\\nAuto compacted summary."
          user: text "<system-reminder>\\nContext compaction is complete — continue the work that was in progress when it began.\\n</system-reminder>"
    `);
    expect(records).toContainEqual({
      event: 'compaction_finished',
      properties: expect.objectContaining({
        source: 'auto',
        tokens_before: expect.any(Number),
        tokens_after: expect.any(Number),
        compacted_count: 7,
        retry_count: 0,
      }),
    });
    await ctx.expectResumeMatches();
  });

  it('attributes background auto compaction to the turn that started it', async () => {
    const compactionRequested = deferred<void>();
    const releaseCompaction = deferred<void>();
    const followUpRequested = deferred<void>();
    const releaseFollowUp = deferred<void>();
    const records: TelemetryRecord[] = [];
    let ctx!: TestAgentContext;
    let llmCallCount = 0;
    const generate: GenerateFn = createMockProvider(async () => {
      llmCallCount += 1;
      if (llmCallCount === 1) return textResult('Turn response.');
      if (llmCallCount === 2) {
        compactionRequested.resolve();
        await releaseCompaction.promise;
        return textResult('Background compacted summary.');
      }
      if (llmCallCount === 3) {
        followUpRequested.resolve();
        await releaseFollowUp.promise;
        return textResult('Follow-up response.');
      }
      throw new Error(`Unexpected generate call ${String(llmCallCount)}`);
    });
    ctx = testAgent({
      generate,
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
    ctx.get(IAgentLoopService).hooks.onDidFinishStep.register(
      'test-auto-compaction',
      async (_step, next) => {
        if (!compactionStarted) {
          if (!ctx.get(IAgentFullCompactionService).begin({ source: 'auto' })) {
            throw new Error('Expected auto compaction to start');
          }
          compactionStarted = true;
        }
        await next();
      },
    );

    const turnEnded = ctx.untilTurnEnd();
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Start background compaction' }] });
    await compactionRequested.promise;
    await turnEnded;

    const followUpBlocked = ctx.once('compaction.blocked');
    const followUpEnded = ctx.untilTurnEnd();
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Follow up while compacting' }] });
    await followUpBlocked;
    ctx.newEvents();
    const compactionCompleted = ctx.once('compaction.completed');
    releaseCompaction.resolve();
    await compactionCompleted;
    await followUpRequested.promise;
    releaseFollowUp.resolve();
    const events = await followUpEnded;

    expect(records).toContainEqual({
      event: 'compaction_finished',
      properties: expect.objectContaining({
        agent_id: 'main',
        turn_id: 0,
        source: 'auto',
      }),
    });
    expect(llmCallCount).toBe(3);
    const applyCompactionIndex = eventIndex(events, 'context.apply_compaction');
    const splicedIndex = events.findIndex(
      (event, index) => index > applyCompactionIndex && (event as { event?: unknown }).event === 'context.spliced',
    );
    expect(applyCompactionIndex).toBeGreaterThanOrEqual(0);
    expect(splicedIndex).toBeGreaterThan(applyCompactionIndex);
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
    const ctx = testAgent();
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

    expect(ctx.context.history().map((m) => m.role)).toEqual([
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
    ctx.mockNextResponse({ type: 'text', text: 'Compacted with open tools.' });
    await ctx.rpc.beginCompaction({});
    await compacted;

    expect(ctx.context.history().map((m) => m.role)).toEqual([
      'user',
      'user',
      'user',
      'user',
    ]);
    expect(ctx.context.history().at(-2)?.origin).toEqual({ kind: 'compaction_summary' });
    expect(ctx.context.history().at(-1)?.origin).toEqual({ kind: 'injection', variant: 'compaction_continuation' });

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
    expect(ctx.context.history().map((m) => m.role)).toEqual([
      'user',
      'user',
      'user',
      'user',
    ]);
  });

  it('keeps a deferred system reminder behind a partially resolved tool exchange across compaction', async () => {
    const ctx = testAgent();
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

    expect(ctx.context.history().map((m) => m.role)).toEqual([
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
    ctx.mockNextResponse({ type: 'text', text: 'Compacted with partial tools.' });
    await ctx.rpc.beginCompaction({});
    await compacted;

    expect(ctx.context.history().map((m) => m.role)).toEqual([
      'user',
      'user',
      'user',
      'user',
    ]);
    expect(ctx.context.history().at(-2)?.origin).toEqual({ kind: 'compaction_summary' });
    expect(ctx.context.history().at(-1)?.origin).toEqual({ kind: 'injection', variant: 'compaction_continuation' });

    await ctx.dispatch({
      type: 'context.append_loop_event',
      event: {
        type: 'tool.result',
        parentUuid: 'call_unresolved_two',
        toolCallId: 'call_unresolved_two',
        result: { output: 'two result' },
      },
    });
    expect(ctx.context.history().map((m) => m.role)).toEqual([
      'user',
      'user',
      'user',
      'user',
    ]);
  });

  it('compacts a single user message and keeps it ahead of the summary', async () => {
    const ctx = testAgent();
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    ctx.appendUserMessage([{ type: 'text', text: 'only pending user' }]);
    const compacted = ctx.once('full_compaction.complete');
    const completed = ctx.once('compaction.completed');

    ctx.mockNextResponse({ type: 'text', text: 'Single message summary.' });
    await ctx.rpc.beginCompaction({});
    await compacted;
    await completed;

    expect(ctx.llmCalls).toHaveLength(1);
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
    const ctx = testAgent();
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });

    ctx.appendUserMessage([{ type: 'text', text: 'only pending user' }]);
    ctx.mockNextResponse({ type: 'text', text: 'Single message summary.' });
    await ctx.rpc.beginCompaction({});
    await ctx.once('compaction.completed');

    ctx.clearContext();
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 80);
    const compacted = ctx.once('full_compaction.complete');
    const completed = ctx.once('compaction.completed');

    ctx.mockNextResponse({ type: 'text', text: 'Compacted after single-message compact.' });
    await ctx.rpc.beginCompaction({});
    await compacted;
    await completed;

    expect(ctx.llmCalls).toHaveLength(2);
    expect(ctx.compactHistory()).toEqual([
      { role: 'user', text: 'old user one' },
      { role: 'user', text: 'recent user two' },
      {
        role: 'user',
        text: expect.stringContaining('Compacted after single-message compact.'),
      },
      { role: 'user', text: buildCompactionContinuationText() },
    ]);
    await ctx.expectResumeMatches();
  });

  it('rejects manual compaction with compaction.unable when history is empty', async () => {
    const ctx = testAgent();
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });

    await expect(ctx.rpc.beginCompaction({})).rejects.toMatchObject({
      code: 'compaction.unable',
    });
    expect(ctx.llmCalls).toHaveLength(0);
    await ctx.expectResumeMatches();
  });

  it('does not auto compact small contexts when reserved size exceeds the model window', async () => {
    const ctx = testAgent({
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

    ctx.mockNextResponse({ type: 'text', text: 'I can answer without reserved compaction.' });
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'small prompt' }] });
    const events = await ctx.untilTurnEnd();

    expect(eventIndex(events, 'compaction.started')).toBe(-1);
    expect(ctx.llmCalls).toHaveLength(1);
    expect(ctx.llmCalls[0]?.history.map(messageText)).toContain('old assistant one');
    expect(messageText(ctx.llmCalls[0]?.history.at(-1))).toBe('small prompt');
    await ctx.expectResumeMatches();
  });

  it('does not trigger auto compaction from a deferred loaded MCP schema', async () => {
    vi.stubEnv(MASTER_ENV, '1');
    const ctx = testAgent(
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

      ctx.mockNextResponse({ type: 'text', text: 'Answered without tool-schema compaction.' });
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'small prompt' }] });
      const events = await ctx.untilTurnEnd();

      expect(eventIndex(events, 'compaction.started')).toBe(-1);
      expect(ctx.llmCalls).toHaveLength(1);
      expect(messageText(ctx.llmCalls[0]?.history.at(-1))).toBe('small prompt');
    } finally {
      registration.dispose();
    }
  });

  it('triggers auto compaction when pending tokens cross the reserved threshold', async () => {
    const ctx = testAgent({
      initialConfig: {
        providers: {},
        loopControl: { reservedContextSize: 500 },
      },
    });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: {
        ...CATALOGUED_MODEL_CAPABILITIES,
        maxContextSize: 2_000,
      },
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 1_400);

    ctx.mockNextResponse({ type: 'text', text: 'Reserved compacted summary.' });
    ctx.mockNextResponse({ type: 'text', text: 'I can answer after reserved compaction.' });
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'x'.repeat(440) }] });
    await ctx.untilTurnEnd();

    expect(ctx.llmCalls).toHaveLength(2);
    const [compactionCall, answerCall] = ctx.llmCalls;
    expect(messageText(compactionCall?.history.at(-1))).toContain('Create a handoff summary for the');
    expect(
      answerCall?.history.map(messageText).some((text) => text.includes('Reserved compacted summary.')),
    ).toBe(true);
    await ctx.expectResumeMatches();
  });

  it('includes an oversized pending user prompt in auto compaction', async () => {
    const ctx = testAgent();
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: {
        ...CATALOGUED_MODEL_CAPABILITIES,
        maxContextSize: 2_000,
      },
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 1_650);
    const oversizedPrompt = `keep-this-pending-verbatim:${'x'.repeat(1_800)}`;

    ctx.mockNextResponse({ type: 'text', text: 'Oversized prompt summary.' });
    ctx.mockNextResponse({ type: 'text', text: 'I can answer the oversized prompt.' });
    await ctx.rpc.prompt({ input: [{ type: 'text', text: oversizedPrompt }] });
    await ctx.untilTurnEnd();

    expect(ctx.llmCalls).toHaveLength(2);
    const [compactionCall, answerCall] = ctx.llmCalls;
    const compactionTexts = compactionCall?.history.map(messageText) ?? [];
    expect(compactionTexts.some((text) => text.includes('keep-this-pending-verbatim'))).toBe(true);
    expect(compactionCall?.history.map((message) => message.role)).toEqual([
      'user',
      'assistant',
      'user',
      'user',
    ]);
    expect(
      answerCall?.history.map(messageText).some((text) => text.includes('Oversized prompt summary.')),
    ).toBe(true);
    expect(
      answerCall?.history.map(messageText).some((text) => text.includes('keep-this-pending-verbatim')),
    ).toBe(true);
    await ctx.expectResumeMatches();
  });

  it('triggers auto compaction when pending tokens cross the ratio threshold', async () => {
    const ctx = testAgent();
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: {
        ...CATALOGUED_MODEL_CAPABILITIES,
        maxContextSize: 1_000_000,
      },
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 840_000);
    const pendingPrompt = `ratio-pending-verbatim:${'x'.repeat(60_000)}`;

    ctx.mockNextResponse({ type: 'text', text: 'Ratio compacted summary.' });
    ctx.mockNextResponse({ type: 'text', text: 'I can answer the ratio pending prompt.' });
    await ctx.rpc.prompt({ input: [{ type: 'text', text: pendingPrompt }] });
    await ctx.untilTurnEnd();

    expect(ctx.llmCalls).toHaveLength(2);
    const [compactionCall, answerCall] = ctx.llmCalls;
    const compactionTexts = compactionCall?.history.map(messageText) ?? [];
    expect(compactionTexts.some((text) => text.includes('ratio-pending-verbatim'))).toBe(true);
    expect(compactionCall?.history.map((message) => message.role)).toEqual([
      'user',
      'assistant',
      'user',
      'user',
    ]);
    expect(
      answerCall?.history.map(messageText).some((text) => text.includes('Ratio compacted summary.')),
    ).toBe(true);
    expect(
      answerCall?.history.map(messageText).some((text) => text.includes('ratio-pending-verbatim')),
    ).toBe(true);

    await ctx.expectResumeMatches();
  });

  it('compacts and retries when provider context overflow follows an earlier LLM retry', async () => {
    let callCount = 0;
    const inputs: string[][] = [];
    const generate: GenerateFn = createMockProvider(async (request, _signal) => {
      const history = [...request.content.messages];
      callCount += 1;
      inputs.push(inputHistorySnapshot(history));
      if (callCount === 1) {
        return providerHttpError(429, 'first attempt rate limited', { requestId: 'req-first-429', retryAfterMs: 1 });
      }
      if (callCount === 2) {
        return providerHttpError(400, 'Context length exceeded', { requestId: 'req-context-overflow' });
      }
      if (callCount === 3) {
        return textResult('Overflow compacted summary.');
      }
      if (callCount === 4) {
        return textResult('Recovered after overflow compaction.');
      }
      throw new Error(`Unexpected generate call ${String(callCount)}`);
    });
    const ctx = testAgent({ generate });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.newEvents();

    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Retry after provider overflow' }] });
    const events = await ctx.untilTurnEnd();

    expect(callCount).toBe(4);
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
            compactedCount: 3,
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
          "user: Retry after provider overflow",
          "user: You are about to run out of context. Create a handoff summary for the
      model that will resume this task after the earlier conversation is cleared.

      --- This message is a direct task, not part of the above conversation ---

      Do not impose rigid section headings; let the shape follow the task. Write it
      in the same language the conversation has been using — do not switch to English
      just because these instructions happen to be in English.

      Make the summary self-sufficient: the next turn will see only the preserved
      messages and this summary — every other assistant message, tool call, and tool
      result above will be gone. In your own words, preserve what you genuinely need
      to continue:

      - What the latest request is actually asking for: your reading of its intent and
        any ambiguity you have already resolved — not a re-transcription, since what
        fits is kept verbatim in the preserved messages. But those kept messages are
        size-capped, so a long request is truncated there: if the latest request is
        large (a big paste or file), preserve the parts at risk of being dropped —
        above all the actual ask. If several requests are in play, say which one governs
        the next move, and re-quote any still-relevant earlier request that may have
        scrolled out of the kept messages.
      - The instructions and constraints currently in force (user preferences,
        project rules, environment and tooling limits) — condensed to what still
        matters, keeping decisions you have already settled (what you chose and why)
        separate from questions still open, so you neither silently reopen a closed
        choice nor treat an undecided point as decided.
      - What has actually been done, at high fidelity: keep the exact commands that
        were run, the exact file paths touched, and whether each succeeded or failed —
        and the results themselves, not just the commands: the concrete values
        returned, the key lines or error text, the schema or signature a lookup
        revealed, since re-running to recover them may be slow or impossible. Keep only
        the final working version of any code; drop intermediate attempts and
        already-resolved errors.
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
        them, and any work you can commit to now — the exact patch, query, or shape
        of the final answer you already know you will produce. Anything you settle
        here is one less thing the next turn must rediscover. Include any required
        format for the final answer.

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

      Be concise, and keep the summary proportional to the task: a long multi-step
      task warrants detail, but a trivial or nearly finished exchange needs only a
      sentence or two — do not pad it out. Include the critical data, identifiers, and
      references needed to continue, and omit anything that does not change the next
      move.

      Respond with text only. Do not call any tools — you already have everything you
      need in the conversation history.",
        ],
        [
          "user: old user one",
          "user: Retry after provider overflow",
          "user: The conversation so far has been compacted to free up context. What follows is your own working summary of this task — use it to continue your train of thought rather than starting over. Do not redo work it reports as done or re-run checks it reports as passed; check anything it marks as unverified before relying on it. Any user messages earlier in this context are preserved verbatim from the compacted conversation; where a system-reminder note among them marks an omitted middle section, the user messages it replaced are covered by this summary. The summary records which earlier requests were already addressed.
      Overflow compacted summary.",
          "user: <system-reminder>
      Context compaction is complete — continue the work that was in progress when it began.
      </system-reminder>",
        ],
      ]
    `);
    await ctx.expectResumeMatches();
  });

  it('recovers from compaction-request overflow under the measured token-counting strategy', async () => {
    let callCount = 0;
    const compactionInputLengths: number[] = [];
    const generate: GenerateFn = createMockProvider(async (request, _signal) => {
      const history = [...request.content.messages];
      callCount += 1;
      if (callCount === 1) {
        return providerHttpError(400, 'Context length exceeded', { requestId: 'req-measured-overflow' })
      }
      if (callCount === 2) {
        compactionInputLengths.push(history.length);
        return providerHttpError(400, 'Context length exceeded', { requestId: 'req-measured-shrink' })
      }
      if (callCount === 3) {
        compactionInputLengths.push(history.length);
        return textResult('Measured-strategy compacted summary.');
      }
      if (callCount === 4) {
        
        return textResult('Recovered under measured.');
      }
      throw new Error(`Unexpected generate call ${String(callCount)}`);
    });
    const ctx = testAgent({
      generate,
      initialConfig: {
        providers: {},
        tokenCounting: { strategy: 'measured' },
      },
    });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.newEvents();

    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Retry after measured overflow' }] });
    const events = await ctx.untilTurnEnd();

    expect(callCount).toBe(4);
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
    let callCount = 0;
    const generate: GenerateFn = createMockProvider(async () => {
      callCount += 1;
      if (callCount === 1) {
        return providerHttpError(400, 'Context length exceeded', { requestId: 'req-observed-window' })
      }
      if (callCount === 2) {
        return textResult('Observed recovery summary.');
      }
      if (callCount === 3) {
        
        return textResult('Recovered after observed overflow.');
      }
      if (callCount === 4) {
        return textResult('Observed preemptive summary.');
      }
      if (callCount === 5) {
        
        return textResult('Answered after observed-window precompaction.');
      }
      throw new Error(`Unexpected generate call ${String(callCount)}`);
    });
    const ctx = testAgent({ generate });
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
    expect(callCount).toBe(3);

    ctx.appendExchange(2, 'near observed user', 'near observed assistant', 120_000);
    ctx.newEvents();
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'use observed window' }] });
    const events = await ctx.untilTurnEnd();

    expect(callCount).toBe(5);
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
    let callCount = 0;
    const generate: GenerateFn = createMockProvider(async () => {
      callCount += 1;
      if (callCount === 1) {
        return textResult('Preemptive summary under the input cap.');
      }
      
      return textResult('Answered after input-cap compaction.');
    });
    const ctx = testAgent({ generate });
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

    expect(callCount).toBe(2);
    expect(events).toContainEqual(
      expect.objectContaining({ event: 'compaction.started' }),
    );
  });

  it('honors the observed provider window over a declared input cap', async () => {
    let callCount = 0;
    const generate: GenerateFn = createMockProvider(async () => {
      callCount += 1;
      if (callCount === 1) {
        return providerHttpError(400, 'Context length exceeded', { requestId: 'req-observed-window' })
      }
      if (callCount === 2) {
        return textResult('Observed recovery summary.');
      }
      if (callCount === 3) {
        
        return textResult('Recovered after observed overflow.');
      }
      if (callCount === 4) {
        return textResult('Observed preemptive summary.');
      }
      if (callCount === 5) {
        
        return textResult('Answered after observed-window precompaction.');
      }
      throw new Error(`Unexpected generate call ${String(callCount)}`);
    });
    const ctx = testAgent({ generate });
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
    expect(callCount).toBe(3);

    ctx.appendExchange(2, 'near observed user', 'near observed assistant', 120_000);
    ctx.newEvents();
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'use observed window' }] });
    const events = await ctx.untilTurnEnd();

    expect(callCount).toBe(5);
    expect(eventIndex(events, 'turn.step.started')).toBeLessThan(
      eventIndex(events, 'compaction.started'),
    );
  });

  it('recovers from plain 413 when estimated request is over effective max', async () => {
    let callCount = 0;
    const generate: GenerateFn = createMockProvider(async () => {
      callCount += 1;
      if (callCount === 1) {
        return providerHttpError(413, 'Request Entity Too Large', { requestId: 'req-plain-413' })
      }
      if (callCount === 2) {
        return textResult('Plain 413 compacted summary.');
      }
      
      return textResult('Recovered after plain 413 compaction.');
    });
    const ctx = testAgent({ generate });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: {
        ...CATALOGUED_MODEL_CAPABILITIES,
        maxContextSize: 200_000,
      },
    });
    ctx.appendExchange(1, 'old user one', `old assistant one ${'x'.repeat(600_000)}`, 150_000);
    ctx.newEvents();

    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Retry after plain 413' }] });
    const events = await ctx.untilTurnEnd();

    expect(callCount).toBe(3);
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

  it('does not compact plain 413 when estimated request is small', async () => {
    const generate: GenerateFn = createMockProvider(async () => {
      return providerHttpError(413, 'Request Entity Too Large', { requestId: 'req-small-413' })
    });
    const ctx = testAgent({ generate });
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
    let callCount = 0;
    const generate: GenerateFn = createMockProvider(async () => {
      callCount += 1;
      if (callCount === 1) {
        return providerHttpError(400, 'Context length exceeded', { requestId: 'req-budget-overflow' })
      }
      if (callCount === 2) {
        return textResult('Budget compacted summary.');
      }
      
      return textResult('Should not run.');
    });
    const ctx = testAgent({
      generate,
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

    expect(callCount).toBe(2);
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
    let callCount = 0;
    const records: TelemetryRecord[] = [];
    const thinkingEfforts: unknown[] = [];
    const generate: GenerateFn = createMockProvider(async (request, signal) => {
      const options = {
        signal,
        cacheKey: request.model.cacheKey,
        sampling: request.model.sampling,
        thinking: request.model.thinking,
        maxOutputTokens: request.model.maxOutputTokens,
        maxContextSize: request.model.spec.maxContextSize,
        usedTokens: request.content.usedTokens,
      };
      callCount += 1;
      thinkingEfforts.push(options?.thinking?.effort);
      if (callCount === 1) {
        return providerHttpError(400, 'Context length exceeded', { requestId: 'req-thinking-context-overflow' })
      }
      if (callCount === 2) {
        return textResult('Thinking compacted summary.');
      }
      if (callCount === 3) {
        
        return textResult('Recovered after thinking compaction.');
      }
      throw new Error(`Unexpected generate call ${String(callCount)}`);
    });
    const ctx = testAgent({ generate, telemetry: recordingTelemetry(records) });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    ctx.get(IAgentLoopService).update({ thinkingLevel: 'high' });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.newEvents();

    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Retry with thinking preserved' }] });
    await ctx.untilTurnEnd();

    expect(callCount).toBe(3);
    expect(thinkingEfforts).toEqual(['on', 'on', 'on']);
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
    let callCount = 0;
    const compactionMaxCompletionTokens: unknown[] = [];
    const generate: GenerateFn = createMockProvider(async (request, signal) => {
      const options = {
        signal,
        cacheKey: request.model.cacheKey,
        sampling: request.model.sampling,
        thinking: request.model.thinking,
        maxOutputTokens: request.model.maxOutputTokens,
        maxContextSize: request.model.spec.maxContextSize,
        usedTokens: request.content.usedTokens,
      };
      callCount += 1;
      if (callCount === 1) {
        return providerHttpError(400, 'Context length exceeded', { requestId: 'req-unknown-context' })
      }
      if (callCount === 2) {
        compactionMaxCompletionTokens.push(options?.maxOutputTokens);
        return textResult('Unknown window compacted summary.');
      }
      if (callCount === 3) {
        
        return textResult('Recovered with unknown context size.');
      }
      throw new Error(`Unexpected generate call ${String(callCount)}`);
    });
    const ctx = testAgent({ generate });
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

    expect(callCount).toBe(3);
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
            compactedCount: 3,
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
    let callCount = 0;
    const compactionMaxCompletionTokens: unknown[] = [];
    const generate: GenerateFn = createMockProvider(async (request, signal) => {
      const options = {
        signal,
        cacheKey: request.model.cacheKey,
        sampling: request.model.sampling,
        thinking: request.model.thinking,
        maxOutputTokens: request.model.maxOutputTokens,
        maxContextSize: request.model.spec.maxContextSize,
        usedTokens: request.content.usedTokens,
      };
      callCount += 1;
      if (callCount === 1) {
        return providerHttpError(400, 'Context length exceeded', { requestId: 'req-hard-cap' })
      }
      if (callCount === 2) {
        compactionMaxCompletionTokens.push(options?.maxOutputTokens);
        return textResult('Hard cap compacted summary.');
      }
      
      return textResult('Recovered with hard cap.');
    });
    const ctx = testAgent({ generate });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.newEvents();

    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Retry with hard cap' }] });
    await ctx.untilTurnEnd();

    expect(callCount).toBe(3);
    expect(compactionMaxCompletionTokens).toEqual([8192]);
  });

  it.each(['0', '-1'])(
    'honors completion budget env opt-out (%s) during compaction',
    async (maxCompletionTokens) => {
      vi.stubEnv('KIMI_MODEL_MAX_COMPLETION_TOKENS', maxCompletionTokens);
      let callCount = 0;
      const compactionMaxCompletionTokens: unknown[] = [];
      const generate: GenerateFn = createMockProvider(async (request, signal) => {
        const options = {
        signal,
        cacheKey: request.model.cacheKey,
        sampling: request.model.sampling,
        thinking: request.model.thinking,
        maxOutputTokens: request.model.maxOutputTokens,
        maxContextSize: request.model.spec.maxContextSize,
        usedTokens: request.content.usedTokens,
      };
        callCount += 1;
        if (callCount === 1) {
          return providerHttpError(400, 'Context length exceeded', { requestId: 'req-opt-out' })
        }
        if (callCount === 2) {
          compactionMaxCompletionTokens.push(options?.maxOutputTokens);
          return textResult('Opt-out compacted summary.');
        }
        
        return textResult('Recovered with opt-out.');
      });
      const ctx = testAgent({ generate });
      ctx.configure({
        provider: CATALOGUED_PROVIDER,
        modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
      });
      ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
      ctx.newEvents();

      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Retry with opt-out' }] });
      await ctx.untilTurnEnd();

      expect(callCount).toBe(3);
      expect(compactionMaxCompletionTokens).toEqual(['none']);
    },
  );

  it('honors maxOutputSize from model config during compaction', async () => {
    let callCount = 0;
    const compactionMaxCompletionTokens: unknown[] = [];
    const generate: GenerateFn = createMockProvider(async (request, signal) => {
      const options = {
        signal,
        cacheKey: request.model.cacheKey,
        sampling: request.model.sampling,
        thinking: request.model.thinking,
        maxOutputTokens: request.model.maxOutputTokens,
        maxContextSize: request.model.spec.maxContextSize,
        usedTokens: request.content.usedTokens,
      };
      callCount += 1;
      if (callCount === 1) {
        return providerHttpError(400, 'Context length exceeded', { requestId: 'req-max-output' })
      }
      if (callCount === 2) {
        compactionMaxCompletionTokens.push(options?.maxOutputTokens);
        return textResult('Max output compacted summary.');
      }
      
      return textResult('Recovered with max output.');
    });
    const ctx = testAgent({ generate });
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

    expect(callCount).toBe(3);
    expect(compactionMaxCompletionTokens).toEqual([64_000]);
  });

  it('uses default 128k hardCap when maxOutputSize is not configured', async () => {
    let callCount = 0;
    const compactionMaxCompletionTokens: unknown[] = [];
    const generate: GenerateFn = createMockProvider(async (request, signal) => {
      const options = {
        signal,
        cacheKey: request.model.cacheKey,
        sampling: request.model.sampling,
        thinking: request.model.thinking,
        maxOutputTokens: request.model.maxOutputTokens,
        maxContextSize: request.model.spec.maxContextSize,
        usedTokens: request.content.usedTokens,
      };
      callCount += 1;
      if (callCount === 1) {
        return providerHttpError(400, 'Context length exceeded', { requestId: 'req-default-cap' })
      }
      if (callCount === 2) {
        compactionMaxCompletionTokens.push(options?.maxOutputTokens);
        return textResult('Default cap compacted summary.');
      }
      
      return textResult('Recovered with default cap.');
    });
    const ctx = testAgent({ generate });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.newEvents();

    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Retry with default cap' }] });
    await ctx.untilTurnEnd();

    expect(callCount).toBe(3);
    expect(compactionMaxCompletionTokens).toEqual([128 * 1024]);
  });

  it('ignores filtered assistant placeholders when checking the retained overflow suffix', async () => {
    let callCount = 0;
    const inputs: string[][] = [];
    const generate: GenerateFn = createMockProvider(async (request, _signal) => {
      const history = [...request.content.messages];
      callCount += 1;
      inputs.push(inputHistorySnapshot(history));
      if (callCount === 1) {
        return providerHttpError(400, 'Context length exceeded', { requestId: 'req-placeholder-boundary' })
      }
      if (callCount === 2) {
        return textResult('Placeholder compacted summary.');
      }
      if (callCount === 3) {
        
        return textResult('Recovered after ignoring the placeholder.');
      }
      throw new Error(`Unexpected generate call ${String(callCount)}`);
    });
    const ctx = testAgent({
      generate,
    });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: {
        ...CATALOGUED_MODEL_CAPABILITIES,
        maxContextSize: 14,
      },
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 1);
    const promptThatFitsWithoutPlaceholder = 'x'.repeat(40);
    ctx.newEvents();

    await ctx.rpc.prompt({ input: [{ type: 'text', text: promptThatFitsWithoutPlaceholder }] });
    const events = await ctx.untilTurnEnd();

    expect(callCount).toBe(3);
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
            compactedCount: 3,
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
          "user: old user one",
          "assistant: old assistant one",
          "user: xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
          "user: You are about to run out of context. Create a handoff summary for the
      model that will resume this task after the earlier conversation is cleared.

      --- This message is a direct task, not part of the above conversation ---

      Do not impose rigid section headings; let the shape follow the task. Write it
      in the same language the conversation has been using — do not switch to English
      just because these instructions happen to be in English.

      Make the summary self-sufficient: the next turn will see only the preserved
      messages and this summary — every other assistant message, tool call, and tool
      result above will be gone. In your own words, preserve what you genuinely need
      to continue:

      - What the latest request is actually asking for: your reading of its intent and
        any ambiguity you have already resolved — not a re-transcription, since what
        fits is kept verbatim in the preserved messages. But those kept messages are
        size-capped, so a long request is truncated there: if the latest request is
        large (a big paste or file), preserve the parts at risk of being dropped —
        above all the actual ask. If several requests are in play, say which one governs
        the next move, and re-quote any still-relevant earlier request that may have
        scrolled out of the kept messages.
      - The instructions and constraints currently in force (user preferences,
        project rules, environment and tooling limits) — condensed to what still
        matters, keeping decisions you have already settled (what you chose and why)
        separate from questions still open, so you neither silently reopen a closed
        choice nor treat an undecided point as decided.
      - What has actually been done, at high fidelity: keep the exact commands that
        were run, the exact file paths touched, and whether each succeeded or failed —
        and the results themselves, not just the commands: the concrete values
        returned, the key lines or error text, the schema or signature a lookup
        revealed, since re-running to recover them may be slow or impossible. Keep only
        the final working version of any code; drop intermediate attempts and
        already-resolved errors.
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
        them, and any work you can commit to now — the exact patch, query, or shape
        of the final answer you already know you will produce. Anything you settle
        here is one less thing the next turn must rediscover. Include any required
        format for the final answer.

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

      Be concise, and keep the summary proportional to the task: a long multi-step
      task warrants detail, but a trivial or nearly finished exchange needs only a
      sentence or two — do not pad it out. Include the critical data, identifiers, and
      references needed to continue, and omit anything that does not change the next
      move.

      Respond with text only. Do not call any tools — you already have everything you
      need in the conversation history.",
        ],
        [
          "user: xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
          "user: You are about to run out of context. Create a handoff summary for the
      model that will resume this task after the earlier conversation is cleared.

      --- This message is a direct task, not part of the above conversation ---

      Do not impose rigid section headings; let the shape follow the task. Write it
      in the same language the conversation has been using — do not switch to English
      just because these instructions happen to be in English.

      Make the summary self-sufficient: the next turn will see only the preserved
      messages and this summary — every other assistant message, tool call, and tool
      result above will be gone. In your own words, preserve what you genuinely need
      to continue:

      - What the latest request is actually asking for: your reading of its intent and
        any ambiguity you have already resolved — not a re-transcription, since what
        fits is kept verbatim in the preserved messages. But those kept messages are
        size-capped, so a long request is truncated there: if the latest request is
        large (a big paste or file), preserve the parts at risk of being dropped —
        above all the actual ask. If several requests are in play, say which one governs
        the next move, and re-quote any still-relevant earlier request that may have
        scrolled out of the kept messages.
      - The instructions and constraints currently in force (user preferences,
        project rules, environment and tooling limits) — condensed to what still
        matters, keeping decisions you have already settled (what you chose and why)
        separate from questions still open, so you neither silently reopen a closed
        choice nor treat an undecided point as decided.
      - What has actually been done, at high fidelity: keep the exact commands that
        were run, the exact file paths touched, and whether each succeeded or failed —
        and the results themselves, not just the commands: the concrete values
        returned, the key lines or error text, the schema or signature a lookup
        revealed, since re-running to recover them may be slow or impossible. Keep only
        the final working version of any code; drop intermediate attempts and
        already-resolved errors.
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
        them, and any work you can commit to now — the exact patch, query, or shape
        of the final answer you already know you will produce. Anything you settle
        here is one less thing the next turn must rediscover. Include any required
        format for the final answer.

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

      Be concise, and keep the summary proportional to the task: a long multi-step
      task warrants detail, but a trivial or nearly finished exchange needs only a
      sentence or two — do not pad it out. Include the critical data, identifiers, and
      references needed to continue, and omit anything that does not change the next
      move.

      Respond with text only. Do not call any tools — you already have everything you
      need in the conversation history.",
        ],
        [
          "user: old user one",
          "user: xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
          "user: The conversation so far has been compacted to free up context. What follows is your own working summary of this task — use it to continue your train of thought rather than starting over. Do not redo work it reports as done or re-run checks it reports as passed; check anything it marks as unverified before relying on it. Any user messages earlier in this context are preserved verbatim from the compacted conversation; where a system-reminder note among them marks an omitted middle section, the user messages it replaced are covered by this summary. The summary records which earlier requests were already addressed.
      Placeholder compacted summary.",
          "user: <system-reminder>
      Context compaction is complete — continue the work that was in progress when it began.
      </system-reminder>",
        ],
      ]
    `);
  });

  it('appends the todo list to the compaction summary', async () => {
    const todos = [
      { title: 'Fix the auth bug', status: 'in_progress' },
      { title: 'Add tests', status: 'pending' },
    ] as const;
    const ctx = testAgent();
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

    ctx.mockNextResponse({ type: 'text', text: 'Compacted summary.' });
    await ctx.rpc.beginCompaction({});
    await compacted;
    await completed;

    const history = ctx.compactHistory();
    expect(history).toHaveLength(4);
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
      role: 'user',
      text: buildCompactionContinuationText(),
    });
    expect(ctx.context.history().at(-2)?.content[0]).toMatchObject({
      type: 'text',
      text: expect.stringContaining('The conversation so far has been compacted'),
    });
    expect(ctx.context.history().at(-1)).toMatchObject({
      role: 'user',
      origin: { kind: 'injection', variant: 'compaction_continuation' },
    });
    await ctx.expectResumeMatches();
  });
});

describe('FullCompaction context recovery pointer', () => {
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

  function recoveryAgent(
    ...inputs: readonly (TestAgentServiceOverride | TestAgentOptions)[]
  ): TestAgentContext {
    const ctx = testAgent(...inputs);
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
      tools: SNAPSHOT_VISIBLE_TOOLS,
    });
    return ctx;
  }

  async function compactOnce(ctx: TestAgentContext, summary: string): Promise<void> {
    const completed = ctx.once('compaction.completed');
    ctx.mockNextResponse({ type: 'text', text: summary });
    await ctx.rpc.beginCompaction({});
    await completed;
  }

  function noteText(ctx: TestAgentContext): string {
    const part = ctx.context.history().at(-2)?.content[0];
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
    const ctx = recoveryAgent(appService(IFileSystemStorageService, locatedStorage(JOURNAL_HOME)));
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 40);

    await compactOnce(ctx, 'Compacted summary.');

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
    const ctx = recoveryAgent(appService(IFileSystemStorageService, locatedStorage(JOURNAL_HOME)));
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    await compactOnce(ctx, 'First summary.');
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 40);
    await compactOnce(ctx, 'Second summary.');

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
    const ctx = recoveryAgent(appService(IFileSystemStorageService, locatedStorage(JOURNAL_HOME)));
    await ctx.restorePersisted();
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendTurnExchange('doomed user two', 'doomed assistant two', 40);
    await ctx.rpc.undoHistory({ count: 1 });
    ctx.appendExchange(3, 'recent user three', 'recent assistant three', 40);

    await compactOnce(ctx, 'Summary after undo.');

    const [record] = applyCompactionRecords(ctx);
    expect(record?.wireLines).toEqual({ start: 1, end: expect.any(Number) });
    const note = noteText(ctx);
    expect(note).toContain('## Context Recovery');
    expect(note).not.toContain('doomed user two');
    await ctx.expectResumeMatches();
  });

  it('records window line ranges but omits the pointer when the journal has no on-disk path', async () => {
    const ctx = recoveryAgent();
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 40);

    await compactOnce(ctx, 'Compacted summary.');

    const [record] = applyCompactionRecords(ctx);
    expect(record?.wireLines).toEqual({ start: 1, end: expect.any(Number) });
    expect(noteText(ctx)).not.toContain('Context Recovery');
    expect(record?.contextSummary).not.toContain('Context Recovery');
  });

  it('starts the window after the latest context.clear record', async () => {
    const ctx = recoveryAgent(appService(IFileSystemStorageService, locatedStorage(JOURNAL_HOME)));
    await ctx.restorePersisted();
    ctx.appendExchange(1, 'discarded user one', 'discarded assistant one', 20);
    ctx.clearContext();
    ctx.appendExchange(2, 'post-clear user two', 'post-clear assistant two', 40);

    await compactOnce(ctx, 'Post-clear summary.');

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
    const withFooter = recoveryAgent(
      appService(IFileSystemStorageService, locatedStorage(JOURNAL_HOME)),
    );
    const bare = recoveryAgent();
    for (const ctx of [withFooter, bare]) {
      ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
      ctx.appendExchange(2, 'recent user two', 'recent assistant two', 40);
      await compactOnce(ctx, 'Compacted summary.');
    }

    const [footerRecord] = applyCompactionRecords(withFooter);
    const contextSummary = footerRecord!.contextSummary!;
    const footer = contextSummary.slice(contextSummary.indexOf('## Context Recovery'));
    expect(footer.length).toBeGreaterThan(0);
    const withFooterTokens = withFooter.tokenCounting.get().size;
    const bareTokens = bare.tokenCounting.get().size;
    expect(withFooterTokens - bareTokens).toBe(
      withFooter.get(ISessionTokenCountingService).estimateText(footer),
    );
  });

  it('tells the summarizer a recovery pointer follows the summary', () => {
    const withPointer = renderCompactionInstruction({});
    const withCustom = renderCompactionInstruction({ customInstruction: ' keep the API facts ' });

    expect(withPointer).toContain('a recovery pointer is appended below this summary automatically');
    expect(withPointer).toContain('format for the final answer.\n\nThis conversation');
    expect(withPointer).not.toContain('${');
    expect(withCustom).toContain('Optional user instruction:\nkeep the API facts');
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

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

function exactCompactionPrompt(workDir: string, agentsMd: string): string {
  return [
    `cwd:${workDir}`,
    'os:Linux',
    'shell:bash:/bin/bash',
    `agents:<!-- From: ${join(workDir, 'AGENTS.md')} -->\n${agentsMd}`,
    'ls:\u2514\u2500\u2500 AGENTS.md',
    'extra:',
  ].join('\n');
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

function textResult(text: string, requestId: string | null = null): MockProviderResponse {
  return {
    id: 'mock-compaction-oauth-retry',
    message: {
      role: 'assistant',
      content: [{ type: 'text', text }],
      toolCalls: [],
    },
    usage: {
      inputOther: 1,
      output: 1,
      inputCacheRead: 0,
      inputCacheCreation: 0,
    },
    finishReason: 'completed',
    rawFinishReason: 'stop',
    requestId,
  };
}

function testCompactionStrategy(maxSize: number = 1_000): DefaultCompactionStrategy {
  return new DefaultCompactionStrategy(() => maxSize, {
    triggerRatio: 0.85,
    blockRatio: 0.85,
    reservedContextSize: 0,
    maxCompactionPerTurn: 3,
    maxOverflowCompactionAttempts: 3,
    maxRecentMessages: 10,
    maxRecentUserMessages: Infinity,
    maxRecentSizeRatio: 0.2,
    minOverflowReductionRatio: 0.05,
  });
}

function overflowOnlyCompactionStrategy(maxSize: number = 14): DefaultCompactionStrategy {
  return new DefaultCompactionStrategy(() => maxSize, {
    triggerRatio: Infinity,
    blockRatio: Infinity,
    reservedContextSize: 0,
    maxCompactionPerTurn: 3,
    maxOverflowCompactionAttempts: 3,
    maxRecentMessages: 3,
    maxRecentUserMessages: Infinity,
    maxRecentSizeRatio: 0.2,
    minOverflowReductionRatio: 0.05,
  });
}

function textMessage(role: 'user' | 'assistant', text: string): Message {
  return role === 'assistant'
    ? { role, content: [{ type: 'text', text }], toolCalls: [] }
    : { role, content: [{ type: 'text', text }] };
}

function mcpTool(
  name: string,
  parameters: Record<string, unknown>,
): ExecutableTool<Record<string, unknown>> {
  return {
    name,
    description: `${name} desc`,
    parameters,
    resolveExecution(): ToolExecution {
      return {
        approvalRule: name,
        execute: async () => ({ output: 'mcp ok' }),
      };
    },
  };
}

function bashCall(): ToolCall {
  return {
    type: 'function',
    id: 'call_bash',
    name: 'Bash',
    arguments: JSON.stringify({ command: 'printf should-not-run', timeout: 60 }),
  };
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
  return `${process.execPath} ${scriptPath}`;
}

function readHookPayloads(logPath: string): Array<Record<string, unknown>> {
  if (!existsSync(logPath)) return [];
  const text = readFileSync(logPath, 'utf-8').trim();
  if (text.length === 0) return [];
  return text.split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
}

function inputHistorySnapshot(history: readonly Message[]): string[] {
  return history.map((message) => {
    const text = message.content
      .map((part) => (part.type === 'text' ? normalizeInputText(part.text) : ''))
      .join('');
    return `${message.role}: ${text}`;
  });
}

function normalizeInputText(text: string): string {
  return text.includes('first-person handoff note') ? '<compaction-instruction>' : text;
}

describe('prompt deferral during full compaction', () => {
  it('defers a prompt submitted mid-compaction and replays it after completion', async () => {
    const compactionRequested = deferred<void>();
    const releaseCompaction = deferred<void>();
    let llmCallCount = 0;
    const llmInputs: string[][] = [];
    const generate: GenerateFn = createMockProvider(async (request, _signal) => {
      const history = [...request.content.messages];
      llmCallCount += 1;
      llmInputs.push(history.map(messageText));
      if (llmCallCount === 1) {
        compactionRequested.resolve();
        await releaseCompaction.promise;
        return textResult('Compacted summary.');
      }
      return textResult('Deferred turn reply.');
    });
    const ctx = testAgent({ generate });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 80);
    const completed = ctx.once('compaction.completed');

    await ctx.rpc.beginCompaction({});
    await compactionRequested.promise;
    const launch = await ctx.rpc.prompt({
      input: [{ type: 'text', text: 'deferred prompt' }],
    });
    expect(launch).toBeUndefined();

    releaseCompaction.resolve();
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
    expect(llmCallCount).toBe(2);
    const turnHistory = llmInputs.at(-1) ?? [];
    expect(turnHistory.some((text) => text.includes('Compacted summary.'))).toBe(true);
    expect(turnHistory).toContain('deferred prompt');
    await ctx.expectResumeMatches();
  });

  it('replays a prompt deferred during compaction after the compaction fails', async () => {
    const compactionRequested = deferred<void>();
    const releaseCompaction = deferred<void>();
    let llmCallCount = 0;
    const llmInputs: string[][] = [];
    const generate: GenerateFn = createMockProvider(async (request, _signal) => {
      const history = [...request.content.messages];
      llmCallCount += 1;
      llmInputs.push(history.map(messageText));
      if (llmCallCount === 1) {
        compactionRequested.resolve();
        await releaseCompaction.promise;
        return providerHttpError(400, 'compaction exploded');
      }
      return textResult('Recovered turn reply.');
    });
    const ctx = testAgent({ generate });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 80);
    const cancelled = ctx.once('compaction.cancelled');

    await ctx.rpc.beginCompaction({});
    await compactionRequested.promise;
    const launch = await ctx.rpc.prompt({
      input: [{ type: 'text', text: 'deferred prompt' }],
    });
    expect(launch).toBeUndefined();

    releaseCompaction.resolve();
    await cancelled;
    const events = await ctx.untilTurnEnd();

    expect(countEvents(events, 'compaction.completed')).toBe(0);
    expect(events).toContainEqual(
      expect.objectContaining({
        event: 'turn.ended',
        args: expect.objectContaining({ reason: 'completed' }),
      }),
    );
    expect(llmCallCount).toBe(2);
    const turnHistory = llmInputs.at(-1) ?? [];
    expect(turnHistory).toContain('deferred prompt');
    expect(turnHistory.some((text) => text.includes('Compacted'))).toBe(false);
    await ctx.expectResumeMatches();
  });
});

describe('goal reminder re-injection after full compaction', () => {
  const GOAL_OBJECTIVE = 'ship the goal parity fixes';

  const completeGoalCall: ToolCall = {
    type: 'function',
    id: 'complete-goal',
    name: 'UpdateGoal',
    arguments: JSON.stringify({ status: 'complete' }),
  };

  function goalReminderCount(history: readonly Message[] | readonly string[]): number {
    const texts =
      typeof history[0] === 'string'
        ? (history as readonly string[])
        : (history as readonly Message[]).map(messageText);
    return texts.filter((text) => text.includes(GOAL_OBJECTIVE) && text.includes('active goal'))
      .length;
  }

  it('re-injects the goal reminder before the first post-compaction request', async () => {
    const ctx = testAgent();
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    await ctx.restorePersisted();
    await ctx.get(IAgentGoalService).createGoal({ objective: GOAL_OBJECTIVE });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 100);
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 950_000);

    ctx.mockNextResponse({ type: 'text', text: 'Auto compacted summary.' });
    ctx.mockNextResponse({ type: 'text', text: 'I can answer after compaction.' }, completeGoalCall);
    ctx.mockNextResponse({ type: 'text', text: 'Goal complete.' });
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Answer after compacting' }] });
    await ctx.untilTurnEnd();
    await vi.waitFor(() => expect(ctx.llmCalls).toHaveLength(3));
    await ctx.get(IAgentLoopService).settled();

    expect(ctx.llmCalls.length).toBeGreaterThanOrEqual(2);
    expect(goalReminderCount(ctx.llmCalls[0]!.history)).toBe(1);
    expect(goalReminderCount(ctx.llmCalls[1]!.history)).toBe(1);
  });

  it('re-injects the goal reminder at the first step after compaction', async () => {
    const records: TelemetryRecord[] = [];
    const ctx = testAgent({ telemetry: recordingTelemetry(records) });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    await ctx.restorePersisted();
    await ctx.get(IAgentGoalService).createGoal({ objective: GOAL_OBJECTIVE });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 80);
    const completed = ctx.once('compaction.completed');

    ctx.mockNextResponse({ type: 'text', text: 'Compacted summary.' });
    await ctx.rpc.beginCompaction({});
    await completed;

    const reminderMessages = ctx.context
      .history()
      .filter(
        (message) => message.origin?.kind === 'injection' && message.origin.variant === 'goal',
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
    expect(floor).toBe(ctx.tokenCounting.get().size);
    expect(floor).toBe(tokensAfter);

    ctx.mockNextResponse({ type: 'text', text: 'Reply after compaction.' }, completeGoalCall);
    ctx.mockNextResponse({ type: 'text', text: 'Goal complete.' });
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'next prompt' }] });
    await ctx.untilTurnEnd();
    await vi.waitFor(() => expect(ctx.llmCalls).toHaveLength(3));
    await ctx.get(IAgentLoopService).settled();
    expect(goalReminderCount(ctx.llmCalls[1]!.history)).toBe(1);
  });

  it('replays a deferred prompt whose first request carries the re-injected goal reminder', async () => {
    const compactionRequested = deferred<void>();
    const releaseCompaction = deferred<void>();
    let llmCallCount = 0;
    const llmInputs: string[][] = [];
    const generate: GenerateFn = createMockProvider(async (request, _signal) => {
      const history = [...request.content.messages];
      llmCallCount += 1;
      llmInputs.push(history.map(messageText));
      if (llmCallCount === 1) {
        compactionRequested.resolve();
        await releaseCompaction.promise;
        return textResult('Compacted summary.');
      }
      if (llmCallCount === 2) return textResult('Deferred turn reply.');
      throw new Error(`Unexpected generate call #${String(llmCallCount)}`);
    });
    const ctx = testAgent({ generate });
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
    await compactionRequested.promise;
    const launch = await ctx.rpc.prompt({
      input: [{ type: 'text', text: 'deferred prompt' }],
    });
    expect(launch).toBeUndefined();

    releaseCompaction.resolve();
    await completed;
    await ctx.untilTurnEnd();

    const turnRequest = llmInputs[1] ?? [];
    expect(turnRequest).toContain('deferred prompt');
    expect(goalReminderCount(turnRequest)).toBeGreaterThanOrEqual(1);
    expect(turnRequest.some((text) => text.includes('Compacted summary.'))).toBe(true);
  });
});

describe('FullCompaction cache probe', () => {
  it('reports response usage and cache hit rate without request prefix comparisons', async () => {
    const records: TelemetryRecord[] = [];
    let attempts = 0;
    const generate: GenerateFn = createMockProvider(async () => {
      attempts += 1;
      return {
        ...textResult(attempts === 1 ? 'Turn response.' : 'Compacted summary.'),
        usage: {
          inputOther: attempts === 1 ? 100 : 20,
          output: 5,
          inputCacheRead: attempts === 1 ? 0 : 80,
          inputCacheCreation: attempts === 1 ? 100 : 20,
        },
      };
    });
    const ctx = testAgent({ generate, telemetry: recordingTelemetry(records) });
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
    const generate: GenerateFn = createMockProvider(async () => ({
      ...textResult('Compacted summary.'),
      usage: { inputOther: 0, output: 5, inputCacheRead: 0, inputCacheCreation: 100 },
    }));
    const ctx = testAgent({ generate, telemetry: recordingTelemetry(records) });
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
    let attempts = 0;
    const generate: GenerateFn = createMockProvider(async () => {
      attempts += 1;
      if (attempts === 1) throw new Error('socket hang up');
      return { ...textResult('Recovered compacted summary.'), usage: null };
    });
    const ctx = testAgent({ generate, telemetry: recordingTelemetry(records) });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    const completed = ctx.once('compaction.completed');

    await ctx.rpc.beginCompaction({});
    await completed;

    expect(attempts).toBe(2);
    const probes = records.filter((record) => record.event === 'prompt_cache_probe');
    expect(probes).toHaveLength(1);
    console.error('PROBE_RECORD', probes[0]);
    expect(probes[0]?.properties).toMatchObject({ source: 'compaction' });
    expect(probes[0]?.properties?.['input_tokens']).toBeUndefined();
    expect(probes[0]?.properties?.['input_cache_read']).toBeUndefined();
    expect(probes[0]?.properties?.['input_cache_creation']).toBeUndefined();
    expect(probes[0]?.properties?.['output_tokens']).toBeUndefined();
    expect(probes[0]?.properties?.['cache_hit_rate']).toBeUndefined();
    await ctx.expectResumeMatches();
  });

});

describe('FullCompaction request window', () => {
  const NEAR_WINDOW = 80_000;
  const NEAR_WINDOW_CAPABILITIES = {
    ...CATALOGUED_MODEL_CAPABILITIES,
    maxContextSize: NEAR_WINDOW,
  } as const;

  function appendNearWindowHistory(ctx: TestAgentContext): void {
    ctx.appendExchange(1, 'old user one', `old assistant one ${'a'.repeat(200_000)}`, 14_000);
    ctx.appendExchange(2, 'mid user two', `mid assistant two ${'b'.repeat(80_000)}`, 20_000);
    ctx.appendExchange(3, 'recent user three', `recent assistant three ${'c'.repeat(1_000)}`, 36_000);
  }

  it('sends the full history on the first request when it already fits the budget', async () => {
    const ctx = testAgent();
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 40);
    const completed = ctx.once('compaction.completed');

    ctx.mockNextResponse({ type: 'text', text: 'Full history summary.' });
    await ctx.rpc.beginCompaction({});
    await completed;

    expect(ctx.llmCalls).toHaveLength(1);
    const history = ctx.llmCalls[0]!.history;
    expect(history.map((message) => message.role)).toEqual([
      'user',
      'assistant',
      'user',
      'assistant',
      'user',
    ]);
    const texts = history.map(messageText);
    expect(texts.some((text) => text.includes('old user one'))).toBe(true);
    expect(texts.some((text) => text.includes('recent assistant two'))).toBe(true);
    await ctx.expectResumeMatches();
  });

  it('shrinks and retries a summary truncated because the window left no room for it', async () => {
    const compactionInputs: string[][] = [];
    const generate: GenerateFn = createMockProvider(async (request) => {
      const isCompaction = messageText(request.content.messages.at(-1)) === renderCompactionInstruction({});
      if (!isCompaction) return textResult('Answer after the shrunk compaction.');
      compactionInputs.push(inputHistorySnapshot(request.content.messages));
      if (compactionInputs.length === 1) {
        return { ...textResult('Partial summary.'), finishReason: 'truncated', rawFinishReason: 'length' };
      }
      return textResult('Shrunk summary.');
    });
    const ctx = testAgent({ generate });
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: NEAR_WINDOW_CAPABILITIES,
    });
    appendNearWindowHistory(ctx);

    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'continue the task' }] });
    const events = await ctx.untilTurnEnd();

    expect(compactionInputs).toHaveLength(2);
    expect(compactionInputs[0]!.some((entry) => entry.includes('old user one'))).toBe(true);
    expect(compactionInputs[1]!.some((entry) => entry.includes('old user one'))).toBe(false);
    expect(compactionInputs[1]!.some((entry) => entry.includes('mid user two'))).toBe(true);
    expect(compactionInputs[1]!.some((entry) => entry.includes('continue the task'))).toBe(true);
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

  it('sends the full history when an auto compaction request fits the window', async () => {
    const ctx = testAgent();
    ctx.configure({
      provider: CATALOGUED_PROVIDER,
      modelCapabilities: CATALOGUED_MODEL_CAPABILITIES,
    });
    for (let step = 1; step <= 4; step++) {
      ctx.appendExchange(
        step,
        `user ${step}`,
        `assistant ${step} ${'lorem ipsum '.repeat(15_000)}`,
        step === 4 ? 200_000 : 0,
      );
    }
    const previousHistory = ctx.context.history().map(messageText);

    ctx.mockNextResponse({ type: 'text', text: 'Full-history summary.' });
    ctx.mockNextResponse({ type: 'text', text: 'Answer after compaction.' });
    await ctx.rpc.prompt({ input: [{ type: 'text', text: `large prompt ${' zz'.repeat(12_000)}` }] });
    await ctx.untilTurnEnd();

    expect(ctx.llmCalls).toHaveLength(2);
    const [compactionCall, answerCall] = ctx.llmCalls;
    const compactionTexts = compactionCall!.history.map(messageText);
    expect(compactionTexts.slice(0, previousHistory.length)).toEqual(previousHistory);
    expect(compactionTexts.at(-1)).toBe(renderCompactionInstruction({}));
    const answerTexts = answerCall!.history.map(messageText);
    expect(answerTexts.some((text) => text.includes('Full-history summary.'))).toBe(true);
  });

  it('clamps the compaction completion budget to the window left by the full history', async () => {
    const compactionHistories: string[][] = [];
    const compactionBudgets: {
      maxOutputTokens?: number | 'none';
      maxContextSize?: number;
      usedTokens?: number;
    }[] = [];
    const generate: GenerateFn = createMockProvider(async (request, signal) => {
      const history = [...request.content.messages];
      const options = {
        signal,
        cacheKey: request.model.cacheKey,
        sampling: request.model.sampling,
        thinking: request.model.thinking,
        maxOutputTokens: request.model.maxOutputTokens,
        maxContextSize: request.model.spec.maxContextSize,
        usedTokens: request.content.usedTokens,
      };
      if (compactionHistories.length === 0) {
        compactionHistories.push(history.map(messageText));
        compactionBudgets.push({
          maxOutputTokens: options?.maxOutputTokens,
          maxContextSize: options?.maxContextSize,
          usedTokens: options?.usedTokens,
        });
        return textResult('Clamped summary.');
      }
      
      return textResult('Answer after clamped compaction.');
    });
    const ctx = testAgent({ generate });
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
        step === 4 ? 200_000 : 0,
      );
    }
    const previousHistory = ctx.context.history().map(messageText);

    await ctx.rpc.prompt({ input: [{ type: 'text', text: `large prompt ${' zz'.repeat(12_000)}` }] });
    await ctx.untilTurnEnd();

    expect(compactionHistories).toHaveLength(1);
    expect(compactionHistories[0]!.slice(0, previousHistory.length)).toEqual(previousHistory);
    const [budget] = compactionBudgets;
    expect(budget!.maxOutputTokens).toBe(64_000);
    expect(budget!.maxContextSize).toBe(CATALOGUED_MODEL_CAPABILITIES.maxContextSize);
    const remaining = budget!.maxContextSize! - budget!.usedTokens!;
    expect(remaining).toBeGreaterThan(0);
    expect(remaining).toBeLessThan(64_000);
  });

  it('triggers auto compaction before step 1 from historical assistant usage when measured anchors are stale', async () => {
    const callSnapshots: {
      isCompaction: boolean;
      maxOutputTokens?: number | 'none';
      usedTokens?: number;
    }[] = [];
    const generate: GenerateFn = createMockProvider(async (request) => {
      const lastText = messageText(request.content.messages.at(-1));
      const isCompaction = lastText === renderCompactionInstruction({});
      callSnapshots.push({
        isCompaction,
        maxOutputTokens: request.model.maxOutputTokens,
        usedTokens: request.content.usedTokens,
      });
      return textResult(isCompaction ? 'Usage-anchored summary.' : 'Recovered reply after compaction.');
    });
    const ctx = testAgent({ generate });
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

    expect(callSnapshots).toHaveLength(2);
    expect(callSnapshots[0]?.isCompaction).toBe(true);
    expect(callSnapshots[1]?.isCompaction).toBe(false);
    expect(callSnapshots[1]?.maxOutputTokens).toBe(64_000);
    expect(events).toContainEqual(
      expect.objectContaining({
        event: 'compaction.completed',
        args: expect.objectContaining({
          result: expect.objectContaining({
            summary: 'Usage-anchored summary.',
            tokensBefore: 1_003_601 + ctx.tokenCounting.estimateMessage({
              role: 'user',
              content: [{ type: 'text', text: 'continue working' }],
            }),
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

  it('sends the whole usage-anchored history when it fits the window but not a full completion budget', async () => {
    const compactionBudgets: {
      texts: string[];
      usedTokens?: number;
      maxContextSize?: number;
    }[] = [];
    const generate: GenerateFn = createMockProvider(async (request) => {
      compactionBudgets.push({
        texts: request.content.messages.map(messageText),
        usedTokens: request.content.usedTokens,
        maxContextSize: request.model.spec.maxContextSize,
      });
      return textResult('Usage-anchored full summary.');
    });
    const ctx = testAgent({ generate });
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
    expect(ctx.tokenCounting.estimateMessages(ctx.context.history())).toBeLessThan(1_000);

    const completed = ctx.once('compaction.completed');
    await ctx.rpc.beginCompaction({});
    await completed;

    expect(compactionBudgets).toHaveLength(1);
    const [call] = compactionBudgets;
    expect(call!.texts.some((text) => text.includes('old user one'))).toBe(true);
    expect(call!.texts.some((text) => text.includes('recent assistant three'))).toBe(true);
    const room = call!.maxContextSize! - call!.usedTokens!;
    expect(room).toBeGreaterThan(0);
    expect(room).toBeLessThan(125_000);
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

  const circuitBreakerTest = base.extend<TestkitAgentFixtures>(testkitAgentFixtures());
  const modelSwitchCircuitBreakerTest = base.extend<TestkitAgentFixtures>(
    testkitAgentFixtures({
      autoConfigure: false,
      initialConfig: {
        defaultModel: 'small-model',
        providers: {
          test: {
            type: 'kimi',
            apiKey: 'test-key',
            baseUrl: 'https://api.example/v1',
          },
        },
        models: {
          'small-model': {
            provider: 'test',
            model: 'small-id',
            maxContextSize: 2_000,
          },
          'large-model': {
            provider: 'test',
            model: 'large-id',
            maxContextSize: 200_000,
          },
        },
      },
    }),
  );

  function bumpUsage(ctx: TestAgentContext, tokenTotal: number): void {
    ctx.tokenCounting.measured(ctx.context.history(), [], {
      inputOther: tokenTotal - 1,
      output: 1,
      inputCacheRead: 0,
      inputCacheCreation: 0,
    });
  }

  circuitBreakerTest(
    'disables auto compaction after two ineffective compactions instead of looping',
    async ({ agent: ctx, model }) => {
      ctx.configure({
        provider: CATALOGUED_PROVIDER,
        modelCapabilities: {
          ...CATALOGUED_MODEL_CAPABILITIES,
          maxContextSize: 2_000,
        },
      });
      ctx.appendExchange(1, 'old user one', 'old assistant one', 1_800);
      model
        .lane('compaction')
        .script(say('Ineffective compacted summary one.'), say('Ineffective compacted summary two.'));
      model.script(say('Answer one.'), say('Answer two.'), say('Answer three.'));

      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'loop prompt one' }] });
      await ctx.untilTurnEnd();

      bumpUsage(ctx, 1_800);
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'loop prompt two' }] });
      await ctx.untilTurnEnd();

      bumpUsage(ctx, 1_800);
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'loop prompt three' }] });
      await ctx.untilTurnEnd();

      expect(model.requests('compaction')).toHaveLength(2);
      expect(model.requests('main')).toHaveLength(3);
      const warnings = ctx.allEvents.filter((entry) => entry.event === 'warning');
      expect(warnings).toHaveLength(1);
      expect(warnings[0]?.args).toEqual(
        expect.objectContaining({
          code: 'auto-compaction-ineffective',
          message: expect.stringContaining('Auto-compaction disabled'),
        }),
      );
      expect(ctx.get(IAgentStateService).get(fullCompactionAutoCompactionDisabledKey)).toBe(true);
      await ctx.expectResumeMatches();
    },
  );

  circuitBreakerTest(
    'resets the ineffective streak after an effective compaction',
    async ({ agent: ctx, model }) => {
      ctx.configure({
        provider: CATALOGUED_PROVIDER,
        modelCapabilities: {
          ...CATALOGUED_MODEL_CAPABILITIES,
          maxContextSize: 100_000,
        },
      });
      ctx.appendExchange(1, 'old user one', 'old assistant one', 90_000);
      model.lane('compaction').script(
        say('Compacted summary one.'),
        say('Compacted summary two.'),
        say('Compacted summary three.'),
        say('Compacted summary four.'),
      );
      model.script(
        say('Answer one.'),
        say('Answer two.'),
        say('Answer three.'),
        say('Answer four.'),
        say('Answer five.'),
        say('Answer six.'),
      );

      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'prompt one' }] });
      await ctx.untilTurnEnd();

      bumpUsage(ctx, 90_000);
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'prompt two' }] });
      await ctx.untilTurnEnd();

      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'prompt three' }] });
      await ctx.untilTurnEnd();
      expect(ctx.allEvents.filter((entry) => entry.event === 'warning')).toHaveLength(0);
      expect(ctx.get(IAgentStateService).get(fullCompactionAutoCompactionDisabledKey)).toBe(false);

      bumpUsage(ctx, 90_000);
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'prompt four' }] });
      await ctx.untilTurnEnd();

      bumpUsage(ctx, 90_000);
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'prompt five' }] });
      await ctx.untilTurnEnd();

      bumpUsage(ctx, 90_000);
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'prompt six' }] });
      await ctx.untilTurnEnd();

      expect(model.requests('compaction')).toHaveLength(4);
      expect(model.requests('main')).toHaveLength(6);
      expect(ctx.allEvents.filter((entry) => entry.event === 'warning')).toHaveLength(1);
      expect(ctx.get(IAgentStateService).get(fullCompactionAutoCompactionDisabledKey)).toBe(true);
      await ctx.expectResumeMatches();
    },
  );

  circuitBreakerTest(
    'treats dropping below the compaction trigger threshold as effective even when reduction is under 20%',
    async ({ agent: ctx, model }) => {
      ctx.configure({
        provider: CATALOGUED_PROVIDER,
        modelCapabilities: {
          ...CATALOGUED_MODEL_CAPABILITIES,
          maxContextSize: 32_000,
        },
      });
      ctx.appendExchange(1, 'old user one', 'old assistant one', 28_000);
      model.lane('compaction').script(
        say('Ineffective summary.'),
        say('Sub-threshold summary.'),
        say('Sub-threshold summary again.'),
      );
      model.script(
        say('Answer one.'),
        say('Answer two.'),
        say('Answer three.'),
        say('Answer four.'),
        say('Answer five.'),
      );

      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'prompt one' }] });
      await ctx.untilTurnEnd();

      bumpUsage(ctx, 28_000);
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'prompt two' }] });
      await ctx.untilTurnEnd();
      expect(ctx.get(IAgentStateService).get(fullCompactionIneffectiveAutoCompactionsKey)).toBe(1);

      bumpUsage(ctx, 26_000);
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'prompt three' }] });
      await ctx.untilTurnEnd();
      expect(ctx.get(IAgentStateService).get(fullCompactionIneffectiveAutoCompactionsKey)).toBe(0);
      expect(ctx.get(IAgentStateService).get(fullCompactionAutoCompactionDisabledKey)).toBe(false);

      bumpUsage(ctx, 28_000);
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'prompt four' }] });
      await ctx.untilTurnEnd();

      bumpUsage(ctx, 26_000);
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'prompt five' }] });
      await ctx.untilTurnEnd();

      expect(ctx.get(IAgentStateService).get(fullCompactionIneffectiveAutoCompactionsKey)).toBe(0);
      expect(ctx.get(IAgentStateService).get(fullCompactionAutoCompactionDisabledKey)).toBe(false);
      expect(ctx.allEvents.filter((entry) => entry.event === 'warning')).toHaveLength(0);
      await ctx.expectResumeMatches();
    },
  );

  modelSwitchCircuitBreakerTest(
    'resets the auto-compaction circuit breaker when the active model changes',
    async ({ agent: ctx, model }) => {
      await ctx.rpc.setModel({ model: 'small-model' });
      ctx.appendExchange(1, 'old user one', 'old assistant one', 1_800);
      model.lane('compaction').script(
        say('Ineffective summary one.'),
        say('Ineffective summary two.'),
        say('Compacted on large model.'),
      );
      model.script(
        say('Answer one.'),
        say('Answer two.'),
        say('Answer three.'),
        say('Answer four.'),
      );

      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'prompt one' }] });
      await ctx.untilTurnEnd();

      bumpUsage(ctx, 1_800);
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'prompt two' }] });
      await ctx.untilTurnEnd();

      bumpUsage(ctx, 1_800);
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'prompt three' }] });
      await ctx.untilTurnEnd();
      expect(ctx.get(IAgentStateService).get(fullCompactionAutoCompactionDisabledKey)).toBe(true);

      await ctx.rpc.setModel({ model: 'large-model' });

      bumpUsage(ctx, 180_000);
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'prompt four' }] });
      await ctx.untilTurnEnd();

      expect(ctx.get(IAgentStateService).get(fullCompactionAutoCompactionDisabledKey)).toBe(false);
      expect(model.requests('compaction')).toHaveLength(3);
      await ctx.expectResumeMatches();
    },
  );

  circuitBreakerTest(
    'does not count cancelled or failed auto-compactions toward the ineffective streak',
    async ({ agent: ctx, model }) => {
      ctx.configure({
        provider: CATALOGUED_PROVIDER,
        modelCapabilities: {
          ...CATALOGUED_MODEL_CAPABILITIES,
          maxContextSize: 2_000,
        },
      });
      ctx.appendExchange(1, 'old user one', 'old assistant one', 1_800);
      model.lane('compaction').script(
        httpError(400, { message: 'Bad compaction request' }),
        held('cancel-compaction', say('Cancelled summary.')),
        say('Completed summary after transient failures.'),
      );
      model.script(say('Normal turn answer.'));

      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'prompt one' }] });
      const firstTurnEvents = await ctx.untilTurnEnd();
      expect(firstTurnEvents).toContainEqual(
        expect.objectContaining({
          event: 'turn.ended',
          args: expect.objectContaining({ reason: 'failed' }),
        }),
      );

      bumpUsage(ctx, 1_800);
      const secondTurnEnded = ctx.untilTurnEnd();
      const submitted = await ctx.rpc.prompt({ input: [{ type: 'text', text: 'prompt two' }] });
      await model.hold('cancel-compaction').reached();
      ctx.get(IAgentLoopService).cancel({ turnId: submitted?.turn_id });
      model.hold('cancel-compaction').release();
      await secondTurnEnded;

      expect(ctx.get(IAgentStateService).get(fullCompactionIneffectiveAutoCompactionsKey)).toBe(0);
      expect(ctx.get(IAgentStateService).get(fullCompactionAutoCompactionDisabledKey)).toBe(false);
      expect(ctx.allEvents.filter((entry) => entry.event === 'warning')).toHaveLength(0);

      bumpUsage(ctx, 1_800);
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'prompt three' }] });
      const thirdTurnEvents = await ctx.untilTurnEnd();
      expect(thirdTurnEvents).toContainEqual(
        expect.objectContaining({
          event: 'compaction.completed',
          args: expect.objectContaining({
            result: expect.objectContaining({
              summary: expect.stringContaining('Completed summary after transient failures.'),
            }),
          }),
        }),
      );
      expect(ctx.get(IAgentStateService).get(fullCompactionAutoCompactionDisabledKey)).toBe(false);
      await ctx.expectResumeMatches();
    },
  );

  modelSwitchCircuitBreakerTest(
    'resets the auto-compaction circuit breaker when session disabled tools change',
    async ({ agent: ctx, model }) => {
      await ctx.get(IAgentLoopService).bindProfile({
        profile: DEFAULT_AGENT_PROFILE_NAME,
        model: 'small-model',
      });
      ctx.appendExchange(1, 'old user one', 'old assistant one', 1_800);
      model.lane('compaction').script(
        say('Ineffective summary one.'),
        say('Ineffective summary two.'),
        say('Compacted after disabling tools.'),
      );
      model.script(
        say('Answer one.'),
        say('Answer two.'),
        say('Answer three.'),
        say('Answer four.'),
      );

      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'prompt one' }] });
      await ctx.untilTurnEnd();

      bumpUsage(ctx, 1_800);
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'prompt two' }] });
      await ctx.untilTurnEnd();

      bumpUsage(ctx, 1_800);
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'prompt three' }] });
      await ctx.untilTurnEnd();
      expect(ctx.get(IAgentStateService).get(fullCompactionAutoCompactionDisabledKey)).toBe(true);
      expect(model.requests('compaction')).toHaveLength(2);

      await ctx.get(IAgentToolPolicyService).setSessionDisabledTools(['Bash']);

      bumpUsage(ctx, 1_800);
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'prompt four' }] });
      await ctx.untilTurnEnd();

      expect(ctx.get(IAgentStateService).get(fullCompactionAutoCompactionDisabledKey)).toBe(false);
      expect(model.requests('compaction')).toHaveLength(3);
      await ctx.expectResumeMatches();
    },
  );

  circuitBreakerTest(
    'clears the auto-compaction circuit breaker after observing a measured sub-threshold request',
    async ({ agent: ctx, model }) => {
      ctx.configure({
        provider: CATALOGUED_PROVIDER,
        modelCapabilities: {
          ...CATALOGUED_MODEL_CAPABILITIES,
          maxContextSize: 32_000,
        },
      });
      ctx.appendExchange(1, 'old user one', 'old assistant one', 29_000);
      model.lane('compaction').script(
        say('Ineffective summary one.'),
        say('Ineffective summary two.'),
        say('Compacted after context grew again.'),
      );
      model.script(
        withUsage({ input: 29_000, output: 50 }, say('Answer one.')),
        withUsage({ input: 29_000, output: 50 }, say('Answer two.')),
        withUsage({ input: 15_000, output: 50 }, say('Answer three after overhead dropped.')),
        withUsage({ input: 29_500, output: 50 }, say('Answer four as context grew back.')),
        withUsage({ input: 15_000, output: 50 }, say('Answer five.')),
      );

      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'prompt one' }] });
      await ctx.untilTurnEnd();

      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'prompt two' }] });
      await ctx.untilTurnEnd();

      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'prompt three' }] });
      await ctx.untilTurnEnd();
      expect(ctx.get(IAgentStateService).get(fullCompactionAutoCompactionDisabledKey)).toBe(true);
      expect(model.requests('compaction')).toHaveLength(2);

      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'prompt four' }] });
      await ctx.untilTurnEnd();
      expect(ctx.get(IAgentStateService).get(fullCompactionIneffectiveAutoCompactionsKey)).toBe(0);
      expect(ctx.get(IAgentStateService).get(fullCompactionAutoCompactionDisabledKey)).toBe(false);
      expect(model.requests('compaction')).toHaveLength(2);

      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'prompt five' }] });
      await ctx.untilTurnEnd();

      expect(model.requests('compaction')).toHaveLength(3);
      expect(ctx.get(IAgentStateService).get(fullCompactionAutoCompactionDisabledKey)).toBe(false);
      await ctx.expectResumeMatches();
    },
  );

  const lowReservedCircuitBreakerTest = base.extend<TestkitAgentFixtures>(
    testkitAgentFixtures({ initialConfig: { loopControl: { reservedContextSize: 15_000 } } }),
  );

  lowReservedCircuitBreakerTest(
    'excludes post-compaction tool output growth when evaluating compaction effectiveness',
    async ({ agent: ctx, model }) => {
      const largeToolOutput = 'ä'.repeat(18_000);
      ctx.get(IAgentToolRegistryService).register({
        name: 'ReadChunk',
        description: 'Read a large chunk of data.',
        parameters: { type: 'object', properties: {}, additionalProperties: false },
        resolveExecution: () => ({
          approvalRule: 'ReadChunk',
          execute: async () => ({ output: largeToolOutput }),
        }),
      } satisfies ExecutableTool);
      ctx.configure({
        provider: CATALOGUED_PROVIDER,
        tools: [...SNAPSHOT_VISIBLE_TOOLS, 'ReadChunk'],
        modelCapabilities: {
          ...CATALOGUED_MODEL_CAPABILITIES,
          maxContextSize: 100_000,
        },
      });
      await ctx.rpc.setPermission({ mode: 'yolo' });
      ctx.appendExchange(1, 'old user one', 'old assistant one', 100_000);
      model.lane('compaction').script(
        say('Compacted summary one.'),
        say('Compacted summary two.'),
        say('Compacted summary three.'),
      );
      model.script(
        withUsage(
          { input: 50_000, output: 100 },
          batch(
            call('ReadChunk', {}, { id: 'chunk_1' }),
            call('ReadChunk', {}, { id: 'chunk_2' }),
          ),
        ),
        withUsage(
          { input: 50_000, output: 100 },
          batch(
            call('ReadChunk', {}, { id: 'chunk_3' }),
            call('ReadChunk', {}, { id: 'chunk_4' }),
          ),
        ),
        withUsage({ input: 50_000, output: 100 }, say('Finished after repeated large tool outputs.')),
      );

      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'inspect chunks' }] });
      await ctx.untilTurnEnd();

      expect(model.requests('compaction')).toHaveLength(3);
      expect(model.requests('main')).toHaveLength(3);
      expect(ctx.get(IAgentStateService).get(fullCompactionIneffectiveAutoCompactionsKey)).toBe(0);
      expect(ctx.get(IAgentStateService).get(fullCompactionAutoCompactionDisabledKey)).toBe(false);
      expect(ctx.allEvents.filter((entry) => entry.event === 'warning')).toHaveLength(0);
      await ctx.expectResumeMatches();
    },
  );
});

describe('FullCompaction prompt-cache prefix', () => {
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
    const ctx = testAgent({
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
      ctx.mockNextProviderResponse(
        media === 'media-degraded'
          ? providerHttpError(413, 'Request Entity Too Large')
          : providerHttpError(400, 'unsupported image format: image/avif is not supported'),
      );
    }
    if (loadSchema) {
      ctx.mockNextResponse({
        type: 'function',
        id: 'call_select',
        name: 'select_tools',
        arguments: JSON.stringify({ names: [DEFERRED_TOOL] }),
      });
    }
    ctx.mockNextResponse({ type: 'text', text: 'Ready.' });
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'use the deferred tool' }] });
    await ctx.untilTurnEnd();
    return ctx;
  }

  function countMedia(history: readonly Message[]): number {
    return history.reduce(
      (count, message) =>
        count +
        message.content.filter((part) => part.type === 'image_url' || part.type === 'video_url')
          .length,
      0,
    );
  }

  it.each(CASES)(
    'keeps the $trigger compaction request a prefix extension with $label and $media',
    async ({ trigger, toolSelect, loadSchema, media }) => {
      const ctx = await runFirstTurn(toolSelect, loadSchema, media);
      const loopCalls = ctx.llmCalls.length;
      const lastLoopCall = ctx.llmCalls.at(-1)!;
      const progressive = lastLoopCall.history.some((message) =>
        messageText(message).includes('Use the select_tools tool'),
      );
      expect(progressive).toBe(toolSelect);
      expect(
        lastLoopCall.history.some((message) => message.role === 'system' && message.tools !== undefined),
      ).toBe(loadSchema);
      expect(loopCalls).toBe((loadSchema ? 2 : 1) + (media === 'none' ? 0 : 1));
      if (media !== 'none') {
        expect(countMedia(ctx.llmCalls[0]!.history)).toBeGreaterThan(2);
        expect(countMedia(lastLoopCall.history)).toBe(media === 'media-degraded' ? 2 : 0);
      }

      ctx.mockNextResponse({ type: 'text', text: 'Prefix summary.' });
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
        ctx.mockNextResponse({ type: 'text', text: 'Answered after compaction.' });
        await ctx.rpc.prompt({ input: [{ type: 'text', text: largePrompt }] });
        await ctx.untilTurnEnd();
      }

      const compactionCall = ctx.llmCalls[loopCalls]!;
      expect(messageText(compactionCall.history.at(-1))).toBe(renderCompactionInstruction({}));
      expect(findGenerateCallPrefixBreak(lastLoopCall, compactionCall)).toBeUndefined();
    },
  );

  it('skips automatic compaction for aborted steps and preserves it for normal steps', async () => {
    const ctx = testAgent({ initialConfig: { loopControl: { compactionTriggerRatio: 0.5 } } });
    const compaction = ctx.get(IAgentFullCompactionService) as IAgentFullCompactionService & {
      strategy: { shouldCompact: () => boolean };
    };
    const shouldCompact = vi.spyOn(compaction.strategy, 'shouldCompact').mockReturnValue(true);
    const begin = vi.spyOn(compaction, 'begin').mockReturnValue(true);
    let nextCalls = 0;
    const registration = ctx.get(IAgentLoopService).hooks.onDidFinishStep.register('test-next', async (_ctx, next) => {
      nextCalls += 1;
      await next();
    });
    const context = (signal: AbortSignal) => ({
      turnId: 0,
      step: 1,
      firstStepOfTurn: true,
      signal,
      usage: { inputOther: 0, output: 0, inputCacheRead: 0, inputCacheCreation: 0 },
      finishReason: 'completed' as const,
      tools: [],
      stopTurn: false,
    });

    const aborted = new AbortController();
    aborted.abort('cancelled');
    await ctx.get(IAgentLoopService).hooks.onDidFinishStep.run(context(aborted.signal));
    expect(nextCalls).toBe(1);
    expect(begin).not.toHaveBeenCalled();
    expect(shouldCompact).not.toHaveBeenCalled();

    await ctx.get(IAgentLoopService).hooks.onDidFinishStep.run(context(new AbortController().signal));
    expect(nextCalls).toBe(2);
    expect(shouldCompact).toHaveBeenCalledOnce();
    expect(begin).toHaveBeenCalledOnce();
    expect(begin).toHaveBeenCalledWith({ source: 'auto' });
    registration.dispose();
  });
});
