import { afterEach, beforeEach, describe, expect, it } from 'bun:test';

import { createControlledPromise } from '@antfu/utils';
import { basename } from 'pathe';

import {
  resetUnexpectedErrorHandler,
  setUnexpectedErrorHandler,
} from '#/_base/errors/unexpectedError';
import type { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import type { IEventService } from '#/app/event/event';
import type { ITelemetryService } from '#/app/telemetry/telemetry';
import { InMemorySkillCatalog } from '#/features/skill/catalog/registry';
import { summarizeSkill } from '#/features/skill/catalog/types';
import type { ISessionSkillCatalog } from '#/features/skill/session/skillCatalog';
import { AgentSkillService, IAgentSkillService } from '#/features/skill/skillService';
import {
  ISkillTool,
  MAX_SKILL_QUERY_DEPTH,
  NestedSkillTooDeepError,
  SkillToolInputSchema,
} from '#/features/skill/tools/skill';
import { SkillTool } from '#/features/skill/tools/skillTool';
import { IFileSystemStorageService } from '#/persistence/interface/storage';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import type { ISessionMetadata } from '#/session/sessionMetadata/sessionMetadata';
import type { IEventDispatcher } from '#/state/eventDispatcher';
import { DEFAULT_TOOL_RESULT_MAX_CHARS } from '#/tool/toolContract';
import type { LlmRequester } from '#human/llm/requester/requester';
import { waitForAssertion } from '#test/helpers/waitFor';

import {
  createTestAgent,
  InMemoryWireRecordPersistence,
  skillServices,
  type TestAgentContext,
} from '../../harness';
import { executeTool } from '../../tools/fixtures/execute-tool';
import { stubSkill } from './catalog/stubs';

type GenerateFn = LlmRequester;

const COMMIT_SKILL = stubSkill('commit', {
  description: 'commit changes',
  path: '/skills/commit/SKILL.md',
  dir: '/skills/commit',
  content: '# Commit',
  metadata: {},
  source: 'user',
});

function catalogWithCommit(): InMemorySkillCatalog {
  const skills = new InMemorySkillCatalog();
  skills.register(COMMIT_SKILL);
  return skills;
}

describe('AgentSkillService', () => {
  let ctx: TestAgentContext;

  afterEach(async () => {
    await ctx.dispose();
  });

  it('activate prompts with the rendered skill for a known skill', async () => {
    ctx = createTestAgent(skillServices(catalogWithCommit()));
    ctx.mockNextResponse({ type: 'text', text: 'done' });

    const launched = await ctx.get(IAgentSkillService).activate({ name: 'commit' });
    expect(launched.turn_id).toBe(0);
    await ctx.untilTurnEnd();

    const activation = ctx.context.get().find((m) => m.origin?.kind === 'skill_activation');
    expect(activation?.role).toBe('user');
    expect(activation?.origin).toMatchObject({
      kind: 'skill_activation',
      skillName: 'commit',
    });
  });

  it('activate throws for an unknown skill', async () => {
    ctx = createTestAgent(skillServices(catalogWithCommit()));

    await expect(ctx.get(IAgentSkillService).activate({ name: 'missing' })).rejects.toThrow(
      /not found/i,
    );
  });

  it('activate waits for the catalog to be ready before resolving', async () => {
    let resolveReady!: () => void;
    const ready = new Promise<void>((resolve) => {
      resolveReady = resolve;
    });
    const skills = catalogWithCommit();
    ctx = createTestAgent(
      skillServices({
        _serviceBrand: undefined,
        catalog: skills,
        ready,
        onDidChange: () => ({ dispose: () => {} }),
        load: async () => {},
        reload: async () => {},
        list: async () => skills.listSkills().map(summarizeSkill),
      }),
    );
    ctx.mockNextResponse({ type: 'text', text: 'done' });

    let finished = false;
    const activation = ctx
      .get(IAgentSkillService)
      .activate({ name: 'commit' })
      .then(() => {
        finished = true;
      });

    await Promise.resolve();
    expect(finished).toBe(false);

    resolveReady();
    await activation;

    expect(finished).toBe(true);
    await ctx.untilTurnEnd();
    expect(ctx.context.get().some((m) => m.origin?.kind === 'skill_activation')).toBe(true);
  });
});

describe('SkillTool', () => {
  let ctx: TestAgentContext;
  let skills: InMemorySkillCatalog;

  beforeEach(() => {
    skills = catalogWithCommit();
    ctx = createTestAgent(skillServices(skills));
  });

  afterEach(async () => {
    await ctx.dispose();
  });

  function toolContext(args: { readonly skill: string; readonly args?: string }) {
    return {
      turnId: 0,
      toolCallId: 'call_skill',
      args,
      signal: new AbortController().signal,
    };
  }

  function makeTool(depth?: number): SkillTool {
    const tool = ctx.get(ISkillTool) as SkillTool;
    return depth === undefined ? tool : tool.withInitialQueryDepth(depth);
  }

  it('exposes metadata and schema for model-invoked skills', () => {
    const tool = makeTool();

    expect(tool.name).toBe('Skill');
    expect(tool.parameters).toMatchObject({
      type: 'object',
      required: ['skill'],
      additionalProperties: false,
      properties: {
        skill: { type: 'string' },
        args: { type: 'string' },
      },
    });
    expect(SkillToolInputSchema.safeParse({ skill: 'commit' }).success).toBe(true);
    expect(SkillToolInputSchema.safeParse({ skill: 'commit', args: '-m fix' }).success).toBe(true);
    expect(SkillToolInputSchema.safeParse({}).success).toBe(false);
  });

  it('renders arguments and session context through the model-tool path', async () => {
    skills.register(
      stubSkill('rename-session', {
        content: 'Run "$ARGUMENTS" with "${KIMI_SESSION_ID}"',
      }),
    );

    const result = await executeTool(
      makeTool(),
      toolContext({ skill: 'rename-session', args: 'Tokenizer Myths' }),
    );
    const part = result.delivery?.message.content[0];
    const text = part?.type === 'text' ? part.text : '';
    const sessionId = ctx.get(ISessionContext).sessionId;

    expect(text).toContain(`Run "Tokenizer Myths" with "${sessionId}"`);
    expect(text).not.toContain('${KIMI_SESSION_ID}');
    expect(text).toContain('dir="/skills/rename-session"');
    expect(text).not.toContain('Tool output exceeded');
  });

  it('returns a tool error when the skill is unknown', async () => {
    const result = await executeTool(makeTool(), toolContext({ skill: 'missing' }));

    expect(result).toMatchObject({
      isError: true,
      output: 'Skill "missing" not found in the current skill listing.',
    });
  });

  it('rejects skills that disable model invocation', async () => {
    skills.register(stubSkill('private', { metadata: { disableModelInvocation: true } }));

    const result = await executeTool(makeTool(), toolContext({ skill: 'private' }));

    expect(result).toMatchObject({
      isError: true,
      output: 'Skill "private" can only be triggered by the user (model invocation is disabled).',
    });
  });

  it('rejects non-inline skill types in the current v1 runtime', async () => {
    skills.register(stubSkill('flow-only', { metadata: { type: 'flow' } }));

    const result = await executeTool(makeTool(), toolContext({ skill: 'flow-only' }));

    expect(result).toMatchObject({
      isError: true,
      output: 'Skill "flow-only" is not an inline skill and cannot be invoked by the model in v1.',
    });
  });

  it('loads inline skills through the model-tool wrapper and truncates oversized content', async () => {
    const bulk = `${'x'.repeat(99)}\n`.repeat(Math.ceil(DEFAULT_TOOL_RESULT_MAX_CHARS / 100) + 1);
    const skillContent = `HEAD_MARKER\n${bulk}TAIL_MARKER`;
    const renderedSkillContent = `${skillContent}\n\nARGUMENTS: src/app.ts`;
    skills.register(stubSkill('oversized', { content: skillContent }));

    const result = await executeTool(
      makeTool(),
      toolContext({ skill: 'oversized', args: 'src/app.ts' }),
    );

    expect(result).toMatchObject({
      output: 'Skill "oversized" loaded inline. Follow its instructions.',
    });
    expect(result.output).not.toContain('HEAD_MARKER');
    expect(ctx.context.get()).toHaveLength(0);
    expect(result.delivery?.kind).toBe('steer');
    expect(result.delivery?.message.origin).toMatchObject({
      kind: 'skill_activation',
      skillName: 'oversized',
      trigger: 'model-tool',
    });
    const reminderPart = result.delivery?.message.content[0];
    const reminderText = reminderPart?.type === 'text' ? reminderPart.text : '';
    expect(reminderPart?.type).toBe('text');
    expect(reminderText).toContain(
      '<skill-loaded name="oversized" trigger="model-tool" source="user" dir="/skills/oversized" args="src/app.ts">',
    );
    expect(reminderText).toContain('Tool output exceeded 50000 characters');
    expect(reminderText).toContain('tool_call_id: call_skill');
    expect(reminderText).toContain('HEAD_MARKER');
    expect(reminderText).toContain('TAIL_MARKER');
    expect(reminderText).toContain('ARGUMENTS: src/app.ts');
    expect(reminderText.length).toBeLessThan(DEFAULT_TOOL_RESULT_MAX_CHARS);

    const outputPath = /^output_path: (.+)$/m.exec(reminderText)?.[1];
    expect(outputPath).toBeDefined();
    if (outputPath === undefined) throw new Error('expected a spill output path');
    const storage = ctx.get(IFileSystemStorageService);
    const scope = ctx.get(IAgentScopeContext).scope('tool-results');
    const saved = await storage.read(scope, basename(outputPath));
    expect(saved).toBeDefined();
    if (saved === undefined) throw new Error('expected saved skill content');
    expect(new TextDecoder().decode(saved)).toBe(renderedSkillContent);
  });

  it('honors initialQueryDepth as an alias for queryDepth', async () => {
    const nested = await executeTool(makeTool(2), toolContext({ skill: 'commit' }));
    const root = await executeTool(makeTool(0), toolContext({ skill: 'commit' }));

    expect(ctx.context.get()).toHaveLength(0);
    expect(nested.delivery?.message.origin).toMatchObject({
      kind: 'skill_activation',
      trigger: 'nested-skill',
    });
    expect(root.delivery?.message.origin).toMatchObject({
      kind: 'skill_activation',
      trigger: 'model-tool',
    });
  });

  it('throws a structured recursion error when nested skill invocation is too deep', async () => {
    await expect(
      executeTool(makeTool(MAX_SKILL_QUERY_DEPTH), toolContext({ skill: 'commit' })),
    ).rejects.toBeInstanceOf(NestedSkillTooDeepError);
    expect(ctx.context.get()).toHaveLength(0);
  });
});

describe('AgentSkillService busy delivery (harness)', () => {
  let ctx: TestAgentContext;

  afterEach(async () => {
    await ctx.dispose();
  });

  it('steers the activation into the running turn and launches a new one when idle', async () => {
    const catalog = new InMemorySkillCatalog();
    catalog.register(
      stubSkill('tower', {
        content: 'Tower mission: $ARGUMENTS',
        metadata: {},
      }),
    );

    const gate = createControlledPromise<void>();
    let generateCalls = 0;
    const generate: GenerateFn = {
      generate: async (_config, _content, control) => {
        generateCalls += 1;
        const n = generateCalls;
        control.onEvent?.({ type: 'llm.sent' });
        if (n === 1) await gate;
        control.signal.throwIfAborted();
        const text = `response-${String(n)}`;
        control.onEvent?.({ type: 'llm.streaming.part', part: { type: 'text', text } });
        control.onEvent?.({
          type: 'llm.streaming.usage',
          usage: { inputOther: 1, output: 1, inputCacheRead: 0, inputCacheCreation: 0 },
        });
        control.onEvent?.({
          type: 'llm.streaming.finish',
          finish: { finishReason: 'completed', rawFinishReason: 'stop' },
        });
        control.onEvent?.({ type: 'llm.streaming.message_id', messageId: `mock-${String(n)}` });
        control.onEvent?.({ type: 'llm.done' });
      },
    };

    const persistence = new InMemoryWireRecordPersistence();
    ctx = createTestAgent(skillServices(catalog), { generate, persistence });

    const promptPromise = ctx.rpc.prompt({ input: [{ type: 'text', text: 'start' }] });
    await waitForAssertion(() => {
      expect(generateCalls).toBe(1);
    });

    const busyResult = await ctx
      .get(IAgentSkillService)
      .activate({ name: 'tower', args: 'mission-1' });
    expect(busyResult.turn_id).toBe(0);
    expect(generateCalls).toBe(1);

    gate.resolve();
    await promptPromise;
    await ctx.untilTurnEnd();

    const idleResult = await ctx
      .get(IAgentSkillService)
      .activate({ name: 'tower', args: 'mission-2' });
    expect(idleResult.turn_id).toBe(1);
    await ctx.untilTurnEnd();
    expect(generateCalls).toBe(3);

    const activations = ctx
      .contextData()
      .history.filter((m) => m.role === 'user' && m.origin?.kind === 'skill_activation');
    expect(
      activations.map((m) => (m.origin?.kind === 'skill_activation' ? m.origin.skillArgs : '')),
    ).toEqual(['mission-1', 'mission-2']);

    const types = persistence.records.map((record) => record.type);
    expect(types.filter((type) => type === 'turn.prompt')).toHaveLength(2);
    expect(types.filter((type) => type === 'turn.steer')).toHaveLength(1);
    const steer = persistence.records.find((record) => record.type === 'turn.steer');
    expect(steer).toMatchObject({ origin: { kind: 'skill_activation', skillArgs: 'mission-1' } });
  });

  it('resets nesting depth for each user activation in the same running turn', async () => {
    const catalog = new InMemorySkillCatalog();
    catalog.register(stubSkill('tower'));
    const gate = createControlledPromise<void>();
    let generateCalls = 0;
    const generate: GenerateFn = {
      generate: async (_config, _content, control) => {
        generateCalls += 1;
        control.onEvent?.({ type: 'llm.sent' });
        await gate;
        control.signal.throwIfAborted();
        control.onEvent?.({ type: 'llm.streaming.part', part: { type: 'text', text: 'done' } });
        control.onEvent?.({ type: 'llm.streaming.finish', finish: { finishReason: 'completed', rawFinishReason: 'stop' } });
        control.onEvent?.({ type: 'llm.streaming.message_id', messageId: 'mock-depth-reset' });
        control.onEvent?.({ type: 'llm.done' });
      },
    };
    ctx = createTestAgent(skillServices(catalog), { generate });
    const promptPromise = ctx.rpc.prompt({ input: [{ type: 'text', text: 'start' }] });
    await waitForAssertion(() => { expect(generateCalls).toBe(1); });
    const service = ctx.get(IAgentSkillService);

    await service.activate({ name: 'tower', args: 'one' });
    await service.activate({ name: 'tower', args: 'two' });
    await service.activate({ name: 'tower', args: 'three' });

    expect(service.modelToolContext()).toEqual({ queryDepth: 1, workspaceDir: undefined });
    gate.resolve();
    await promptPromise;
    await ctx.untilTurnEnd();
  });
});

describe('AgentSkillService fire-and-forget', () => {
  function makeService(
    dispatcher: { dispatch: () => Promise<void> },
    loop: { snapshot: () => unknown; submit: () => { id: string }; promptHandle: () => unknown },
  ): AgentSkillService {
    return new AgentSkillService(
      {
        _serviceBrand: undefined,
        catalog: catalogWithCommit(),
        ready: Promise.resolve(),
      } as unknown as ISessionSkillCatalog,
      loop as unknown as IAgentLoopService,
      {} as unknown as ISessionMetadata,
      {} as unknown as IEventService,
      { sessionId: 'session-test' } as unknown as ISessionContext,
      { track2: () => undefined } as unknown as ITelemetryService,
      dispatcher as unknown as IEventDispatcher,
      { agentContext: { agentId: 'sub' } } as unknown as IAgentScopeContext,
    );
  }

  const idleLoop = {
    snapshot: () => ({ state: 'idle', activeTurnId: undefined, queue: [] }),
    submit: () => ({ id: 'prompt-1' }),
    promptHandle: () => undefined,
  };

  it('reports a failing activation dispatch instead of letting the rejection escape', async () => {
    const service = makeService(
      { dispatch: () => Promise.reject(new Error('dispatch failed')) },
      idleLoop,
    );
    const reported: unknown[] = [];
    setUnexpectedErrorHandler((error) => {
      reported.push(error);
    });
    try {
      service.recordModelToolActivation({
        kind: 'skill_activation',
        activationId: 'activation-1',
        skillName: 'commit',
        trigger: 'model-tool',
        skillPath: COMMIT_SKILL.path,
        skillSource: 'user',
      });
      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(reported).toHaveLength(1);
      expect((reported[0] as Error).message).toBe('dispatch failed');
    } finally {
      resetUnexpectedErrorHandler();
    }
  });

  it('reports a failing queued launch instead of letting the rejection escape', async () => {
    const service = makeService(
      { dispatch: () => Promise.resolve() },
      {
        snapshot: () => ({ state: 'running', activeTurnId: 7, queue: [], paused: false }),
        submit: () => ({ id: 'prompt-1' }),
        promptHandle: () => ({
          launched: Promise.reject(new Error('launch failed')),
          completion: new Promise(() => undefined),
          createdAt: '2026-01-01T00:00:00.000Z',
          state: 'queued',
        }),
      },
    );
    const reported: unknown[] = [];
    setUnexpectedErrorHandler((error) => {
      reported.push(error);
    });
    try {
      const result = await service.promptWithSkills({
        input: [{ type: 'text', text: 'go' }],
        skills: [{ name: 'commit' }],
      });
      expect(result.state).toBe('queued');
      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(reported).toHaveLength(1);
      expect((reported[0] as Error).message).toBe('launch failed');
    } finally {
      resetUnexpectedErrorHandler();
    }
  });
});
