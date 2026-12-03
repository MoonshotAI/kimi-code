import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'pathe';

import { deferred, ONE_PIXEL_PNG_BASE64 } from '@moonshot-ai/testkit/fixtures';
import { batch, call, say, type ViewTool } from '@moonshot-ai/testkit/model';
import { modelFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { describe, expect, it, vi } from 'vitest';

import { IInstantiationService } from '#/_base/di/instantiation';
import {
  resetUnexpectedErrorHandler,
  setUnexpectedErrorHandler,
} from '#/_base/errors/unexpectedError';
import {
  WIRE_PROTOCOL_VERSION,
  IAgentGoalService,
  ISessionContext,
  type WireRecord,
  type PromptOrigin,
} from '#/index';
import { IAgentPlanService } from '#/features/plan/plan';
import { IAgentLoopService } from '#/agent/loop/loop';
import { READ_MEDIA_MERGED_FLAG_ID } from '#/agent/tools/os/read/flag';
import { IReadTool } from '#/agent/tools/os/read/read';
import { IFlagService } from '#/app/flag/flag';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import type { ExecutableToolResult } from '#/tool/toolContract';
import { turnKey } from '#/agent/loop/turnOps';
import { InMemoryStorageService } from '#/persistence/backends/memory/inMemoryStorageService';
import { IAtomicDocumentStore } from '#/persistence/interface/atomicDocumentStore';
import { IFileSystemStorageService } from '#/persistence/interface/storage';
import { drainSessionMetadataWrites } from '#/session/sessionMetadata/sessionMetadataService';
import {
  createAgentTaskPersistence,
  taskHistoryRecords,
} from '../agent/task/stubs';
import { createFakeHostFs, createFakeProcessRunner } from '../tools/fixtures/fake-exec';
import { shapeTool, toolResultCombinations } from '../harness/toolResultShapes';
import { recordingTelemetry, type TelemetryRecord } from '../app/telemetry/stubs';
import {
  type TestAgentContext,
  appService,
  DEFAULT_TEST_SYSTEM_PROMPT,
  InMemoryWireRecordPersistence,
  createTestAgent,
  execEnvServices,
  homeDirServices,
  permissionModeServices,
  permissionRulesServices,
  testAgent,
  testkitAgentFixtures,
  type TestkitAgentFixtures,
} from '../harness';

const READ_MEDIA_MERGED = {
  initialConfig: { experimental: { cli: { [READ_MEDIA_MERGED_FLAG_ID]: true } } },
} as const;

const MOCK_PROVIDER = {
  type: 'kimi',
  apiKey: 'test-key',
  model: 'mock-model',
} as const;

function turnCurrentId(ctx: ReturnType<typeof testAgent>): number {
  return ctx.agentState.get(turnKey).nextTurnId - 1;
}

describe('Agent resume', () => {
  it('does not append metadata when resuming records that include legacy app version', async () => {
    const persistence = new RecordingAgentPersistence([
      {
        type: 'metadata',
        protocol_version: WIRE_PROTOCOL_VERSION,
        created_at: 1,
        app_version: '0.0.1-old',
      } as unknown as WireRecord,
      {
        type: 'turn.prompt',
        input: [{ type: 'text', text: 'old prompt' }],
        origin: { kind: 'user' },
      } as unknown as WireRecord,
    ]);
    const ctx = testAgent({ persistence, autoConfigure: false });

    await ctx.restorePersisted();

    expect(persistence.appended).toEqual([]);
    expect(persistence.records.filter((record) => record.type === 'metadata')).toHaveLength(1);
  });

  it('does not reconstruct an event-point interruption after restore', async () => {
    const persistence = new RecordingAgentPersistence([
      resumeProfileRecord(),
      {
        type: 'context.append_message',
        message: {
          role: 'user',
          content: [{ type: 'text', text: 'Hello' }],
          toolCalls: [],
          origin: { kind: 'user' },
        },
      },
      {
        type: 'turn.prompt',
        input: [{ type: 'text', text: 'Hello' }],
        origin: { kind: 'user' },
      },
      {
        type: 'context.append_loop_event',
        event: { type: 'step.begin', uuid: 'step-0', turnId: '0', step: 1 },
      },
      {
        type: 'context.append_loop_event',
        event: {
          type: 'content.part',
          uuid: 'part-0',
          turnId: '0',
          step: 1,
          stepUuid: 'step-0',
          part: { type: 'text', text: 'partial answer' },
        },
      },
      { type: 'turn.cancel', turnId: 0, target: 'active', reason: 'user_cancelled' },
    ] as unknown as WireRecord[]);
    const ctx = testAgent({ persistence, autoConfigure: false });

    try {
      await ctx.restorePersisted();

      expect(ctx.context.history()).not.toContainEqual(
        expect.objectContaining({ origin: { kind: 'injection', variant: 'interruption' } }),
      );
      ctx.mockNextResponse({ type: 'text', text: 'Fresh response after resume.' });
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Fresh prompt after resume' }] });
      await ctx.untilTurnEnd();
      expect(ctx.context.history()).not.toContainEqual(
        expect.objectContaining({
          role: 'user',
          origin: { kind: 'injection', variant: 'interruption' },
        }),
      );
      expect(persistence.appended).not.toContainEqual(
        expect.objectContaining({
          type: 'context.append_message',
          message: expect.objectContaining({
            origin: { kind: 'injection', variant: 'interruption' },
          }),
        }),
      );

      await ctx.expectResumeMatches();
    } finally {
      await ctx.dispose();
    }
  });

  it('resumes a journal that stops mid-turn without any turn-closing record', async () => {
    const persistence = new RecordingAgentPersistence([
      resumeProfileRecord(),
      contextAppendRecord(0, [{ role: 'user', text: 'dangling turn', origin: { kind: 'user' } }]),
      turnPromptRecord(0, { kind: 'user' }),
      {
        type: 'context.append_loop_event',
        event: { type: 'step.begin', uuid: 'step-0', turnId: '0', step: 1 },
      },
    ] as unknown as WireRecord[]);
    const ctx = testAgent({ persistence, autoConfigure: false });

    try {
      await ctx.restorePersisted();

      expect(ctx.llmCalls).toHaveLength(0);
      expect(turnCurrentId(ctx)).toBe(0);

      ctx.mockNextResponse({ type: 'text', text: 'Fresh response after resume.' });
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Fresh prompt after resume' }] });
      await ctx.untilTurnEnd();

      expect(findRpcEvent(ctx.allEvents, 'turn.started')?.args).toMatchObject({ turnId: 1 });
      expect(findRpcEvent(ctx.allEvents, 'turn.ended')?.args).toMatchObject({
        turnId: 1,
        reason: 'completed',
      });
      expect(findRpcEvent(ctx.allEvents, 'error')).toBeUndefined();
      await ctx.expectResumeMatches();
    } finally {
      await ctx.dispose();
    }
  });

  it('closes a restored open tool call with an interrupted result before the next prompt', async () => {
    const persistence = new RecordingAgentPersistence([
      resumeProfileRecord(),
      contextAppendRecord(0, [{ role: 'user', text: 'Run lookup', origin: { kind: 'user' } }]),
      turnPromptRecord(0, { kind: 'user' }),
      {
        type: 'context.append_loop_event',
        event: { type: 'step.begin', uuid: 'step-0', turnId: '0', step: 1 },
      },
      {
        type: 'context.append_loop_event',
        event: {
          type: 'tool.call',
          uuid: 'call-0',
          turnId: '0',
          step: 1,
          stepUuid: 'step-0',
          toolCallId: 'call_open',
          name: 'Lookup',
          args: { query: 'moon' },
        },
      },
    ] as unknown as WireRecord[]);
    const ctx = testAgent({ persistence, autoConfigure: false });

    try {
      await ctx.restorePersisted();

      expect(ctx.llmCalls).toHaveLength(0);

      ctx.mockNextResponse({ type: 'text', text: 'Fresh response after resume.' });
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Fresh prompt after resume' }] });
      await ctx.untilTurnEnd();

      expect(findRpcEvent(ctx.allEvents, 'error')).toBeUndefined();
      expect(ctx.llmInputs()).toMatchInlineSnapshot(`
        call 1:
          system: <system-prompt>
          tools: Agent, AgentSwarm, AskUserQuestion, Bash, CreateGoal, CronCreate, CronDelete, CronList, Edit, ExitPlanMode, FetchURL, GetGoal, Glob, Grep, Read, SetGoalBudget, Skill, TaskList, TaskOutput, TaskStop, TodoList, UpdateGoal, Write
          messages:
            user: text "Run lookup"
            assistant: []  calls call_open:Lookup { "query": "moon" }
            tool[call_open]: text "<system>ERROR: Tool execution failed.</system>\\nTool execution was interrupted before its result was recorded. Do not assume the tool completed successfully."
            user: text "Fresh prompt after resume"
            user: text <date-reminder>
      `);
      await ctx.expectResumeMatches();
    } finally {
      await ctx.dispose();
    }
  });

  it('does not reconcile a legacy interruption whose delivery was recorded', async () => {
    const persistence = new RecordingAgentPersistence([
      resumeProfileRecord(),
      {
        type: 'context.append_message',
        message: {
          role: 'user',
          content: [{ type: 'text', text: 'Hello' }],
          toolCalls: [],
          origin: { kind: 'user' },
        },
      },
      {
        type: 'turn.prompt',
        input: [{ type: 'text', text: 'Hello' }],
        origin: { kind: 'user' },
      },
      { type: 'turn.cancel', turnId: 0, target: 'active', reason: 'user_cancelled' },
      { type: 'interruptionReminder.recorded', turnId: 0 },
    ] as unknown as WireRecord[]);
    const ctx = testAgent({ persistence, autoConfigure: false });

    try {
      await ctx.restorePersisted();
      ctx.mockNextResponse({ type: 'text', text: 'Fresh response after resume.' });
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Fresh prompt after resume' }] });
      await ctx.untilTurnEnd();

      expect(ctx.context.history()).not.toContainEqual(
        expect.objectContaining({ origin: { kind: 'injection', variant: 'interruption' } }),
      );
    } finally {
      await ctx.dispose();
    }
  });

  it('persists prompt terminal events as durable records so replays can reconcile the queue', async () => {
    const persistence = new RecordingAgentPersistence([resumeProfileRecord()]);
    const ctx = testAgent({ persistence, autoConfigure: false });

    try {
      await ctx.restorePersisted();
      ctx.mockNextResponse({ type: 'text', text: 'done' });
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'hello' }] });
      await ctx.untilTurnEnd();

      await vi.waitFor(() => {
        const types = persistence.appended.map((record) => record.type);
        expect(types).toContain('prompt.completed');
      });
    } finally {
      await ctx.dispose();
    }
  });

  it('replays persisted records without restarting turns, compactions, plan turns, or tools', async () => {
    const persistence = new RecordingAgentPersistence(resumeHistory() as unknown as WireRecord[]);
    const execWithEnv = vi.fn().mockRejectedValue(new Error('Bash should not execute on resume'));
    const ctx = testAgent(
      execEnvServices({
        hostFs: createFakeHostFs({ readText: vi.fn().mockResolvedValue('') }),
        processRunner: createFakeProcessRunner({ spawn: execWithEnv }),
      }),
      { autoConfigure: false, persistence },
    );

    await ctx.restorePersisted();
    const plan = await ctx.get(IAgentPlanService).status();
    expect(plan?.path).toContain('resume-plan');
    expect(ctx.newEvents()).toMatchInlineSnapshot(`[emit] agent.status.updated   { "time": "<time>", "agentId": "main", "model": "mock-model", "thinkingEffort": "off", "maxContextTokens": 1000000 }`);
    expect(ctx.llmCalls).toHaveLength(0);
    expect(execWithEnv).not.toHaveBeenCalled();
    expect(persistence.appended).toEqual([]);
    await ctx.expectResumeMatches();

    ctx.mockNextResponse({ type: 'text', text: 'Fresh response after resume.' });
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Fresh prompt after resume' }] });
    await ctx.untilTurnEnd();

    expect(findRpcEvent(ctx.allEvents, 'turn.started')?.args).toMatchObject({
      turnId: 1,
    });
    expect(findRpcEvent(ctx.allEvents, 'turn.ended')?.args).toMatchObject({
      turnId: 1,
      reason: 'completed',
    });
    expect(findRpcEvent(ctx.allEvents, 'error')).toBeUndefined();
    expect(execWithEnv).not.toHaveBeenCalled();
    expect(ctx.llmInputs()).toMatchInlineSnapshot(`
      call 1:
        system: <system-prompt>
        tools: Bash
        messages:
          user: text "Historical compacted summary."
          user: text "Fresh prompt after resume"
          user: text <date-reminder>
          user: text <plan-mode-reminder>
    `);
  });

  it('allocates monotonically increasing turnIds across multiple historical turns on resume', async () => {
    const persistence = new RecordingAgentPersistence(multiTurnResumeHistory() as unknown as WireRecord[]);
    const ctx = testAgent({ persistence, autoConfigure: false });

    await ctx.restorePersisted();

    expect(turnCurrentId(ctx)).toBe(1);

    ctx.mockNextResponse({ type: 'text', text: 'Fresh response.' });
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Fresh prompt' }] });
    await ctx.untilTurnEnd();

    expect(findRpcEvent(ctx.allEvents, 'turn.started')?.args).toMatchObject({ turnId: 2 });
    expect(findRpcEvent(ctx.allEvents, 'turn.ended')?.args).toMatchObject({
      turnId: 2,
      reason: 'completed',
    });
  });

  it('restores the turn counter past goal-continuation turns that have no turn.prompt record', async () => {
    const persistence = new RecordingAgentPersistence(goalContinuationResumeHistory() as unknown as WireRecord[]);
    const ctx = testAgent({ persistence, autoConfigure: false });

    await ctx.restorePersisted();

    expect(turnCurrentId(ctx)).toBe(2);

    ctx.mockNextResponse({ type: 'text', text: 'Fresh response after goal resume.' });
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Fresh prompt after goal' }] });
    await ctx.untilTurnEnd();

    expect(findRpcEvent(ctx.allEvents, 'turn.started')?.args).toMatchObject({ turnId: 3 });
    expect(findRpcEvent(ctx.allEvents, 'turn.ended')?.args).toMatchObject({
      turnId: 3,
      reason: 'completed',
    });
  });

  it('keeps turnIds monotonic across repeated resume cycles', async () => {
    const persistence = new RecordingAgentPersistence(multiTurnResumeHistory() as unknown as WireRecord[]);
    const ctx = testAgent({ persistence, autoConfigure: false });

    await ctx.restorePersisted();
    ctx.mockNextResponse({ type: 'text', text: 'Response in cycle 1.' });
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Prompt in cycle 1' }] });
    await ctx.untilTurnEnd();
    expect(turnCurrentId(ctx)).toBe(2);

    const persistence2 = new RecordingAgentPersistence(persistence.records as unknown as WireRecord[]);
    const ctx2 = testAgent({ persistence: persistence2, autoConfigure: false });

    await ctx2.restorePersisted();
    expect(turnCurrentId(ctx2)).toBe(2);

    ctx2.mockNextResponse({ type: 'text', text: 'Response in cycle 2.' });
    await ctx2.rpc.prompt({ input: [{ type: 'text', text: 'Prompt in cycle 2' }] });
    await ctx2.untilTurnEnd();

    expect(findRpcEvent(ctx2.allEvents, 'turn.started')?.args).toMatchObject({ turnId: 3 });
    expect(findRpcEvent(ctx2.allEvents, 'turn.ended')?.args).toMatchObject({
      turnId: 3,
      reason: 'completed',
    });
  });

  it('offers the same tools on the first request after resume as before it', async () => {
    const persistence = new RecordingAgentPersistence([]);
    const live = testAgent({ persistence, autoConfigure: false });
    live.configure({
      modelCapabilities: {
        image_in: true,
        video_in: false,
        audio_in: false,
        thinking: false,
        tool_use: true,
        maxContextSize: 0,
      },
    });
    live.mockNextResponse({ type: 'text', text: 'Response before resume.' });
    await live.rpc.prompt({ input: [{ type: 'text', text: 'Prompt before resume' }] });
    await live.untilTurnEnd();
    const liveTools = live.llmCalls.at(-1)!.tools.map((tool) => tool.name);
    expect(liveTools).toContain('ReadMediaFile');

    const resumed = testAgent({
      persistence: new RecordingAgentPersistence(persistence.records as unknown as WireRecord[]),
      autoConfigure: false,
      initialConfig: live.kimiConfig,
    });
    await resumed.restorePersisted();
    resumed.mockNextResponse({ type: 'text', text: 'Response after resume.' });
    await resumed.rpc.prompt({ input: [{ type: 'text', text: 'Prompt after resume' }] });
    await resumed.untilTurnEnd();

    expect(resumed.llmCalls[0]!.tools.map((tool) => tool.name)).toEqual(liveTools);
    await live.dispose();
    await resumed.dispose();
  });

  it('keeps a merged session merged when read_media_merged is turned off before resume', async (context) => {
    const cwd = await mkdtemp(join(tmpdir(), 'kimi-read-media-merged-resume-'));
    await writeFile(join(cwd, 'pixel.png'), Buffer.from(ONE_PIXEL_PNG_BASE64, 'base64'));
    const persistence = new RecordingAgentPersistence([]);
    const storage = new InMemoryStorageService();
    try {
      const liveFixtures = testkitAgentFixtures(
        READ_MEDIA_MERGED,
        appService(IFileSystemStorageService, storage),
        { persistence, autoConfigure: false, cwd },
      );
      await liveFixtures.model(context, async (model) => {
        let liveConfig: TestAgentContext['kimiConfig'] | undefined;
        await liveFixtures.agent({ model }, async (live) => {
          live.skipResumeCheck('the test resumes the session explicitly with read_media_merged turned off');
          live.configure({
            modelCapabilities: {
              image_in: true,
              video_in: false,
              audio_in: false,
              thinking: false,
              tool_use: true,
              maxContextSize: 0,
            },
          });
          model.script(call('Read', { path: 'pixel.png' }), say('Seen before resume.'));
          await live.rpc.prompt({ input: [{ type: 'text', text: 'Open the image' }] });
          await live.untilTurnEnd();
          const liveTools = model.requests('main')[0]!.view.tools;
          expect(liveTools.map((tool) => tool.name)).not.toContain('ReadMediaFile');
          expect(liveTools.find((tool) => tool.name === 'Read')?.description).toContain('image');
          liveConfig = live.kimiConfig;
        });

        const resumedFixtures = testkitAgentFixtures(
          appService(IFileSystemStorageService, storage),
          {
            persistence,
            autoConfigure: false,
            cwd,
            initialConfig: { ...liveConfig, experimental: { cli: { [READ_MEDIA_MERGED_FLAG_ID]: false } } },
          },
        );
        await resumedFixtures.agent({ model }, async (resumed) => {
          await resumed.restorePersisted();
          model.script(call('Read', { path: 'pixel.png' }), say('Seen after resume.'));
          await resumed.rpc.prompt({ input: [{ type: 'text', text: 'Open it again' }] });
          await resumed.untilTurnEnd();

          const requests = model.requests('main');
          const tools = requests[2]!.view.tools;
          expect(tools.map((tool) => tool.name)).not.toContain('ReadMediaFile');
          expect(tools.find((tool) => tool.name === 'Read')?.description).toContain('image');
          expect(
            requests[3]!.view.messages.some(
              (message) =>
                message.role === 'tool' &&
                message.parts.some((part) => part.type === 'image'),
            ),
          ).toBe(true);
          const injections = resumed.context
            .history()
            .filter((message) => message.origin?.kind === 'injection');
          expect(
            injections.some(
              (message) =>
                message.origin?.kind === 'injection' &&
                (message.origin.variant === 'tool_update_pending' ||
                  message.origin.variant === 'loadable-tools'),
            ),
          ).toBe(false);
        });
      });
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });

  it('ignores mid-session read_media_merged toggles for the session and its subagents', async (context) => {
    const fixtures = testkitAgentFixtures({ autoConfigure: false });
    await fixtures.model(context, async (model) => {
      await fixtures.agent({ model }, async (ctx) => {
        ctx.configure({
          modelCapabilities: {
            image_in: true,
            video_in: false,
            audio_in: false,
            thinking: false,
            tool_use: true,
            maxContextSize: 0,
          },
        });
        model.script(say('First turn.'));
        await ctx.rpc.prompt({ input: [{ type: 'text', text: 'First prompt' }] });
        await ctx.untilTurnEnd();
        expect(model.requests('main')[0]!.view.tools.map((tool) => tool.name)).toContain('ReadMediaFile');

        ctx.get(IFlagService).setConfigOverrides({ [READ_MEDIA_MERGED_FLAG_ID]: true });
        model.script(say('Second turn.'));
        await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Second prompt' }] });
        await ctx.untilTurnEnd();

        const secondTools = model.requests('main')[1]!.view.tools;
        expect(secondTools.map((tool) => tool.name)).toContain('ReadMediaFile');
        expect(secondTools.find((tool) => tool.name === 'Read')?.description).toContain('ReadMediaFile');
        expect(
          ctx.context
            .history()
            .some(
              (message) =>
                message.origin?.kind === 'injection' &&
                message.origin.variant === 'tool_update_pending',
            ),
        ).toBe(false);

        const lifecycle = ctx.get(IAgentLifecycleService);
        const childContext = await lifecycle.create({
          agentId: 'child-after-toggle',
          binding: { profile: 'coder', model: ctx.context.data().modelAlias! },
        });
        const child = lifecycle.handleOf(childContext.agentId)!;
        expect(child.accessor.get(IAgentToolRegistryService).resolve('ReadMediaFile')).toBeDefined();
        expect(child.accessor.get(IReadTool).description).toContain('ReadMediaFile');
      });
    });
  });

  it('keeps legacy Read and ReadMediaFile when resuming a legacy session with read_media_merged enabled', async (context) => {
    const cwd = await mkdtemp(join(tmpdir(), 'kimi-read-media-legacy-resume-'));
    await writeFile(join(cwd, 'pixel.png'), Buffer.from(ONE_PIXEL_PNG_BASE64, 'base64'));
    const persistence = new RecordingAgentPersistence([]);
    const storage = new InMemoryStorageService();
    try {
      const liveFixtures = testkitAgentFixtures(
        appService(IFileSystemStorageService, storage),
        { persistence, autoConfigure: false, cwd },
      );
      await liveFixtures.model(context, async (model) => {
        let liveConfig: TestAgentContext['kimiConfig'] | undefined;
        let liveTools: readonly ViewTool[] = [];
        await liveFixtures.agent({ model }, async (live) => {
          live.skipResumeCheck('the test resumes the session explicitly with read_media_merged enabled');
          live.configure({
            modelCapabilities: {
              image_in: true,
              video_in: false,
              audio_in: false,
              thinking: false,
              tool_use: true,
              maxContextSize: 0,
            },
          });
          model.script(call('ReadMediaFile', { path: 'pixel.png' }), say('Seen before resume.'));
          await live.rpc.prompt({ input: [{ type: 'text', text: 'Open the image' }] });
          await live.untilTurnEnd();
          liveTools = model.requests('main')[0]!.view.tools;
          expect(liveTools.map((tool) => tool.name)).toContain('ReadMediaFile');
          liveConfig = live.kimiConfig;
        });

        const resumedFixtures = testkitAgentFixtures(
          appService(IFileSystemStorageService, storage),
          {
            persistence,
            autoConfigure: false,
            cwd,
            initialConfig: { ...liveConfig, experimental: { cli: { [READ_MEDIA_MERGED_FLAG_ID]: true } } },
          },
        );
        await resumedFixtures.agent({ model }, async (resumed) => {
          await resumed.restorePersisted();
          model.script(
            call('Read', { path: 'pixel.png' }),
            call('ReadMediaFile', { path: 'pixel.png' }),
            say('Still using ReadMediaFile.'),
          );
          await resumed.rpc.prompt({ input: [{ type: 'text', text: 'Open it again' }] });
          await resumed.untilTurnEnd();

          const requests = model.requests('main');
          expect(requests[2]!.view.tools).toEqual(liveTools);
          expect(JSON.stringify(requests[3]!.view.messages)).toContain(
            'use ReadMediaFile for image and video files',
          );
          expect(
            requests[4]!.view.messages.some(
              (message) =>
                message.role === 'tool' &&
                message.parts.some((part) => part.type === 'image'),
            ),
          ).toBe(true);
          expect(
            resumed.context
              .history()
              .some(
                (message) =>
                  message.origin?.kind === 'injection' &&
                  (message.origin.variant === 'tool_update_pending' ||
                    message.origin.variant === 'loadable-tools' ||
                    message.origin.variant === 'media_capability'),
              ),
          ).toBe(false);
        });
      });
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });

  it('emits a media capability reminder when switching between vision and text-only models', async (context) => {
    const fixtures = testkitAgentFixtures(READ_MEDIA_MERGED, {
      autoConfigure: false,
      initialConfig: {
        defaultModel: 'vision',
        providers: {
          'test-provider': {
            type: 'kimi',
            baseUrl: 'https://api.example.com/v1',
            apiKey: 'YOUR_API_KEY',
          },
        },
        models: {
          vision: {
            provider: 'test-provider',
            model: 'vision-model',
            maxContextSize: 128_000,
            capabilities: ['image_in', 'video_in'],
          },
          textOnly: {
            provider: 'test-provider',
            model: 'text-model',
            maxContextSize: 128_000,
            capabilities: [],
          },
        },
      },
    });
    await fixtures.model(context, async (model) => {
      await fixtures.agent({ model }, async (ctx) => {
        await ctx.get(IAgentLoopService).setModel('vision');
        model.script(say('Vision turn.'));
        await ctx.rpc.prompt({ input: [{ type: 'text', text: 'First turn' }] });
        await ctx.untilTurnEnd();
        expect(
          ctx.context
            .history()
            .some((m) => m.origin?.kind === 'injection' && m.origin.variant === 'media_capability'),
        ).toBe(false);

        await ctx.get(IAgentLoopService).setModel('textOnly');
        model.script(say('Text-only turn.'));
        await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Second turn' }] });
        await ctx.untilTurnEnd();

        const afterDowngrade = ctx.context
          .history()
          .filter((m) => m.origin?.kind === 'injection' && m.origin.variant === 'media_capability');
        expect(afterDowngrade).toHaveLength(1);
        expect(JSON.stringify(afterDowngrade[0])).toContain('does not support image or video input');

        await ctx.get(IAgentLoopService).setModel('vision');
        model.script(say('Back to vision.'));
        await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Third turn' }] });
        await ctx.untilTurnEnd();

        const afterUpgrade = ctx.context
          .history()
          .filter((m) => m.origin?.kind === 'injection' && m.origin.variant === 'media_capability');
        expect(afterUpgrade).toHaveLength(2);
        expect(JSON.stringify(afterUpgrade[1])).toContain('supports both image and video input');
      });
    });
  });

  it('emits a media capability reminder when restoring prior media under a text-only model', async (context) => {
    const mergedRecords: WireRecord[] = [
      {
        ...resumeProfileRecord(),
        modelAlias: 'textOnly',
        profileName: 'agent',
      } as unknown as WireRecord,
      {
        type: 'tool_select.initialized',
        agentId: 'main',
        tools: [
          {
            name: 'Read',
            description: 'Read a UTF-8 text file, an image, or a video file.',
            parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
            source: 'builtin',
            origin: 'initial',
          },
        ],
      } as unknown as WireRecord,
      {
        type: 'context.append_message',
        message: {
          role: 'user',
          content: [
            { type: 'text', text: 'Look at this image' },
            { type: 'image_url', imageUrl: { url: 'data:image/png;base64,iVBORw0KGgo=' } },
          ],
          toolCalls: [],
          origin: { kind: 'user' },
        },
      } as unknown as WireRecord,
      contextAppendRecord(1, [{ role: 'assistant', text: 'I see the image.' }]),
    ];
    const fixtures = testkitAgentFixtures(READ_MEDIA_MERGED, {
      persistence: new RecordingAgentPersistence(mergedRecords),
      autoConfigure: false,
      initialConfig: {
        defaultModel: 'textOnly',
        providers: {
          'test-provider': {
            type: 'kimi',
            baseUrl: 'https://api.example.com/v1',
            apiKey: 'YOUR_API_KEY',
          },
        },
        models: {
          textOnly: {
            provider: 'test-provider',
            model: 'text-model',
            maxContextSize: 128_000,
            capabilities: [],
          },
        },
      },
    });
    await fixtures.model(context, async (model) => {
      await fixtures.agent({ model }, async (ctx) => {
        await ctx.restorePersisted();
        const capabilityReminders = () =>
          ctx.context
            .history()
            .filter((m) => m.origin?.kind === 'injection' && m.origin.variant === 'media_capability');

        model.script(say('Resumed text-only turn.'));
        await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Continue' }] });
        await ctx.untilTurnEnd();

        expect(capabilityReminders()).toHaveLength(1);
        expect(JSON.stringify(capabilityReminders()[0])).toContain(
          'does not support image or video input',
        );

        model.script(say('Second text-only turn.'));
        await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Continue again' }] });
        await ctx.untilTurnEnd();
        expect(capabilityReminders()).toHaveLength(1);
      });
    });
  });

  it('restores a cancelled queued-turn gap before allocating the next turn', async () => {
    const persistence = new RecordingAgentPersistence([
      resumeProfileRecord(),
      {
        type: 'turn.prompt',
        input: [{ type: 'text', text: 'Historical prompt' }],
        origin: { kind: 'user' },
      },
      {
        type: 'context.append_message',
        message: {
          role: 'user',
          content: [{ type: 'text', text: 'Historical prompt' }],
          toolCalls: [],
          origin: { kind: 'user' },
        },
      },
      {
        type: 'context.append_loop_event',
        event: { type: 'step.begin', uuid: 'historical-step', turnId: '0' },
      },
      {
        type: 'context.append_loop_event',
        event: { type: 'step.end', uuid: 'historical-step', turnId: '0' },
      },
      { type: 'turn.cancel', turnId: 1, target: 'queued' },
      { type: 'agent.turn.started', turnId: 99, queueItemId: 'ignored' },
      {
        type: 'agent.message.appended',
        message: {
          message: { role: 'user', content: [{ type: 'text', text: 'ignored agent history' }] },
          meta: {},
        },
      },
    ] as WireRecord[]);
    const ctx = testAgent({ persistence, autoConfigure: false });

    await ctx.restorePersisted();
    expect(JSON.stringify(ctx.context.history())).not.toContain('ignored agent history');
    ctx.mockNextResponse({ type: 'text', text: 'Fresh response.' });
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Fresh prompt' }] });
    await ctx.untilTurnEnd();

    expect(findRpcEvent(ctx.allEvents, 'turn.started')?.args).toMatchObject({ turnId: 2 });
  });

  it('projects restored pending tool results before later user messages', async () => {
    const persistence = new RecordingAgentPersistence([
      resumeProfileRecord(),
      {
        type: 'context.append_message',
        message: {
          role: 'user',
          content: [{ type: 'text', text: 'Run lookup' }],
          toolCalls: [],
          origin: { kind: 'user' },
        },
      },
      {
        type: 'turn.prompt',
        input: [],
        origin: { kind: 'user' },
      },
      {
        type: 'context.append_message',
        message: {
          role: 'assistant',
          content: [],
          toolCalls: [
            {
              type: 'function',
              id: 'call_lookup',
              name: 'Lookup',
              arguments: JSON.stringify({ query: 'moon' }),
            },
          ],
        },
      },
      {
        type: 'context.append_message',
        message: {
          role: 'user',
          content: [{ type: 'text', text: 'Follow-up recorded before result' }],
          toolCalls: [],
          origin: { kind: 'user' },
        },
      },
      {
        type: 'context.append_message',
        message: {
          role: 'tool',
          content: [{ type: 'text', text: 'lookup result' }],
          toolCalls: [],
          toolCallId: 'call_lookup',
        },
      },
    ] as unknown as WireRecord[]);
    const ctx = testAgent({ persistence, autoConfigure: false });

    await ctx.restorePersisted();

    expect(ctx.context.history().map((message) => message.role)).toEqual([
      'user',
      'assistant',
      'user',
      'tool',
    ]);
    expect(ctx.project().map((message) => message.role)).toEqual([
      'user',
      'assistant',
      'tool',
      'user',
    ]);
    expect(textContent(ctx.project()[2])).toBe('lookup result');
    expect(textContent(ctx.project()[3])).toBe('Follow-up recorded before result');
    expect(persistence.appended).toEqual([]);
    await ctx.expectResumeMatches();
  });

  it('replays inline skill reminders after pending tool results before the next prompt', async () => {
    const persistence = new RecordingAgentPersistence(resumeDeferredSystemReminderHistory() as unknown as WireRecord[]);
    const ctx = testAgent({ persistence, autoConfigure: false });

    await ctx.restorePersisted();

    expect(ctx.context.history().map((message) => message.role)).toEqual([
      'user',
      'assistant',
      'tool',
      'tool',
      'user',
    ]);
    expect(ctx.context.history()[4]?.content).toEqual([
      {
        type: 'text',
        text: '<system-reminder>\nresume skill body\n</system-reminder>',
      },
    ]);

    ctx.mockNextResponse({ type: 'text', text: 'Fresh response after deferred resume.' });
    await ctx.rpc.prompt({
      input: [{ type: 'text', text: 'Fresh prompt after deferred resume' }],
    });
    await ctx.untilTurnEnd();

    expect(ctx.llmInputs()).toMatchInlineSnapshot(`
      call 1:
        system: <system-prompt>
        tools: Agent, AgentSwarm, AskUserQuestion, Bash, CreateGoal, CronCreate, CronDelete, CronList, Edit, ExitPlanMode, FetchURL, GetGoal, Glob, Grep, Read, SetGoalBudget, Skill, TaskList, TaskOutput, TaskStop, TodoList, UpdateGoal, Write
        messages:
          user: text "Historical prompt before skill"
          assistant: []  calls call_resume_write:Write { "path": "result.txt" }, call_resume_skill:Skill { "skill": "review" }
          tool[call_resume_write]: text "wrote file"
          tool[call_resume_skill]: text "skill loaded"
          user: text "<system-reminder>\\nresume skill body\\n</system-reminder>"
          user: text "Fresh prompt after deferred resume"
          user: text <date-reminder>
    `);
    await ctx.expectResumeMatches();
  });

  it('applies wire migrations while replaying persisted records', async () => {
    const persistence = new RecordingAgentPersistence([
      {
        type: 'metadata',
        protocol_version: '1.0',
        created_at: 1,
      },
      {
        type: 'context.append_message',
        message: {
          role: 'assistant',
          content: [],
          toolCalls: [
            {
              type: 'function',
              id: 'call_legacy_bash',
              function: {
                name: 'Bash',
                arguments: '{"command":"pwd"}',
              },
            },
          ],
        },
      },
    ] as unknown as WireRecord[]);
    const ctx = testAgent({ persistence, autoConfigure: false });

    await ctx.restorePersisted();

    const message = ctx.context.history()[0];
    if (message?.role !== 'assistant') throw new Error('expected assistant message');
    const toolCall = message.toolCalls[0] as
      | { name?: string; arguments?: string | null; function?: unknown }
      | undefined;
    expect(toolCall).toMatchObject({
      name: 'Bash',
      arguments: '{"command":"pwd"}',
    });
    expect(toolCall?.function).toBeUndefined();
  });

  it('keeps delivered task notifications indexed after compaction replay', async () => {
    const origin = {
      kind: 'task',
      taskId: 'agent-seen0000',
      status: 'completed',
      notificationId: 'task:agent-seen0000:completed',
    } as const;
    const persistence = new RecordingAgentPersistence([
      {
        type: 'metadata',
        protocol_version: '1.4',
        created_at: 1,
      },
      {
        type: 'context.append_message',
        message: {
          role: 'user',
          content: [{ type: 'text', text: 'already delivered task notification' }],
          toolCalls: [],
          origin,
        },
      },
      {
        type: 'context.apply_compaction',
        summary: 'Compacted delivered notification.',
        compactedCount: 1,
        tokensBefore: 10,
        tokensAfter: 3,
      },
      ...taskHistoryRecords([{
        taskId: 'agent-seen0000',
        kind: 'agent',
        description: 'already delivered',
        startedAt: 1_700_000_000,
        endedAt: 1_700_000_010,
        status: 'completed',
      }]),
    ] as unknown as WireRecord[]);
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-bg-resume-delivered-'));
    const ctx = testAgent(homeDirServices(homeDir), { autoConfigure: false, persistence });
    try {
      const backgroundPersistence = createAgentTaskPersistence(homeDir);
      await backgroundPersistence.appendTaskOutput(
        'agent-seen0000',
        'already delivered summary',
      );
      await ctx.restorePersisted();

      expect(ctx.get(IAgentLoopService).snapshot().hasPendingRequests).toBe(false);
      expect(
        ctx.context.history().some((message) => message.origin?.kind === 'task'),
      ).toBe(false);
    } finally {
      await ctx.dispose();
      await rm(homeDir, { recursive: true, force: true });
    }
  });

  it('projects restored compactions into replay records', async () => {
    const persistence = new RecordingAgentPersistence([
      {
        type: 'metadata',
        protocol_version: '1.4',
        created_at: 1,
      },
      {
        type: 'context.append_message',
        message: {
          role: 'user',
          content: [{ type: 'text', text: 'Historical prompt before compaction' }],
          toolCalls: [],
          origin: { kind: 'user' },
        },
      },
      {
        type: 'full_compaction.begin',
        source: 'manual',
        instruction: 'preserve implementation notes',
      },
      {
        type: 'full_compaction.complete',
      },
      {
        type: 'context.apply_compaction',
        summary: 'Compacted implementation notes.',
        compactedCount: 1,
        tokensBefore: 120,
        tokensAfter: 24,
      },
    ] as unknown as WireRecord[]);
    const ctx = testAgent({ persistence, autoConfigure: false });

    await ctx.restorePersisted();

    expect(ctx.context.history()).toEqual([
      expect.objectContaining({
        role: 'user',
        content: [{ type: 'text', text: 'Compacted implementation notes.' }],
        origin: { kind: 'compaction_summary' },
      }),
    ]);
  });


  it('persists undelivered restored background notifications during resume', async () => {
    const persistence = new RecordingAgentPersistence([
      {
        type: 'metadata',
        protocol_version: '1.4',
        created_at: 1,
      },
      ...taskHistoryRecords([{
        taskId: 'agent-new00000',
        kind: 'agent',
        description: 'newly delivered',
        startedAt: 1_700_000_000,
        endedAt: 1_700_000_010,
        status: 'completed',
      }]),
      {
        type: 'turn.prompt',
        input: [{ type: 'text', text: 'Historical prompt' }],
        origin: { kind: 'user' },
      },
    ] as unknown as WireRecord[]);
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-bg-resume-undelivered-'));
    const ctx = testAgent(homeDirServices(homeDir), { autoConfigure: false, persistence });
    const writeStarted = deferred();
    const releaseWrite = deferred();
    const lifecycle: string[] = [];
    let closing: Promise<void> | undefined;
    try {
      const backgroundPersistence = createAgentTaskPersistence(homeDir);
      await backgroundPersistence.appendTaskOutput('agent-new00000', 'newly delivered summary');
      const steer = vi.spyOn(ctx.get(IAgentLoopService), 'steer');

      await ctx.restorePersisted();

      const documents = ctx.get(IAtomicDocumentStore);
      const set = documents.set.bind(documents);
      const { metaScope } = ctx.get(ISessionContext);
      vi.spyOn(documents, 'set').mockImplementation(async (scope, key, value) => {
        if (scope === metaScope && key === 'state.json' && (value as { lastTurnReason?: string }).lastTurnReason !== undefined) {
          writeStarted.resolve();
          await releaseWrite.promise;
          await set(scope, key, value);
          lifecycle.push('metadata persisted');
          return;
        }
        await set(scope, key, value);
      });

      expect(steer).not.toHaveBeenCalled();
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Fresh prompt' }] });
      await ctx.untilTurnEnd();
      expect(
        ctx.context.history().some(
          (message) =>
            message.origin?.kind === 'task' &&
            message.origin.taskId === 'agent-new00000',
        ),
      ).toBe(true);
      expect(persistence.appended).toContainEqual(
        expect.objectContaining({
          type: 'context.append_message',
          message: expect.objectContaining({
            origin: {
              kind: 'task',
              taskId: 'agent-new00000',
              status: 'completed',
              notificationId: 'task:agent-new00000:completed',
            },
          }),
        }),
      );

      await writeStarted.promise;
      const agentDisposed = deferred();
      const agentServices = ctx.get(IInstantiationService);
      const disposeAgent = agentServices.disposeAsync.bind(agentServices);
      vi.spyOn(agentServices, 'disposeAsync').mockImplementationOnce(async () => {
        await disposeAgent();
        agentDisposed.resolve();
      });
      closing = ctx.dispose().then(() => {
        lifecycle.push('disposed');
      });
      await Promise.race([agentDisposed.promise, closing]);
      releaseWrite.resolve();
      await closing;
      await drainSessionMetadataWrites();
      expect(lifecycle).toContain('metadata persisted');
      expect(lifecycle.at(-1)).toBe('disposed');
    } finally {
      releaseWrite.resolve();
      await (closing ?? ctx.dispose());
      await drainSessionMetadataWrites();
      await rm(homeDir, { recursive: true, force: true });
    }
  });


  it('drops an orphan tool result whose call was never recorded', async () => {
    const persistence = new RecordingAgentPersistence([
      {
        type: 'context.append_message',
        message: {
          role: 'user',
          content: [{ type: 'text', text: 'Hi' }],
          toolCalls: [],
          origin: { kind: 'user' },
        },
      },
      {
        type: 'turn.prompt',
        input: [],
        origin: { kind: 'user' },
      },
      {
        type: 'context.append_message',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'Hello.' }],
          toolCalls: [],
        },
      },
      {
        type: 'context.append_message',
        message: {
          role: 'tool',
          content: [{ type: 'text', text: 'orphaned' }],
          toolCalls: [],
          toolCallId: 'call_ghost',
        },
      },
    ] as unknown as WireRecord[]);
    const ctx = testAgent({ persistence, autoConfigure: false });

    await ctx.restorePersisted();

    expect(ctx.context.history().map((message) => message.role)).toEqual([
      'user',
      'assistant',
      'tool',
    ]);
    expect(ctx.project().map((message) => message.role)).toEqual(['user', 'assistant']);
    expect(ctx.project().some((message) => message.role === 'tool')).toBe(false);
    await ctx.expectResumeMatches();
  });

  it('rebuilds goal completion replay cards without adding model-visible context', async () => {
    const persistence = new RecordingAgentPersistence([
      {
        type: 'metadata',
        protocol_version: WIRE_PROTOCOL_VERSION,
        created_at: 1,
      },
      {
        type: 'goal.create',
        goalId: 'goal-1',
        objective: 'ship work',
      },
      {
        type: 'goal.update',
        status: 'complete',
        reason: 'all tests passed',
        turnsUsed: 2,
        tokensUsed: 1200,
        wallClockMs: 65_000,
        actor: 'model',
      },
    ] as unknown as WireRecord[]);
    const ctx = testAgent({ persistence, autoConfigure: false });

    await ctx.restorePersisted();

    expect(ctx.context.history()).toHaveLength(0);
  });

  it('restores an envelope-less active goal without charging offline time', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(6_000);
    const persistence = new RecordingAgentPersistence(
      [
        {
          type: 'goal.create',
          goalId: 'goal-1',
          objective: 'ship work',
          time: 100,
        },
        {
          type: 'goal.update',
          status: 'paused',
          wallClockMs: 2_000,
          actor: 'user',
          time: 500,
        },
        {
          type: 'goal.update',
          status: 'active',
          budgetLimits: { wallClockBudgetMs: 6_000 },
          actor: 'user',
          time: 1_000,
        },
      ] as unknown as WireRecord[],
      false,
    );
    const ctx = testAgent({ persistence, autoConfigure: false });

    try {
      await ctx.restorePersisted();

      const goal = ctx.get(IAgentGoalService).getGoal().goal;
      expect(goal).toMatchObject({
        status: 'paused',
        wallClockMs: 2_000,
        budget: {
          wallClockBudgetReached: false,
          remainingWallClockMs: 4_000,
          overBudget: false,
        },
      });
      expect(persistence.appended).toEqual([
        expect.objectContaining({
          type: 'goal.update',
          status: 'paused',
          reason: 'Paused after agent resume',
          wallClockMs: 2_000,
        }),
      ]);
      expect(persistence.rewritten).toContainEqual(
        expect.objectContaining({
          type: 'goal.update',
          status: 'active',
          wallClockResumedAt: 1_000,
        }),
      );
    } finally {
      now.mockRestore();
      await ctx.dispose();
    }
  });

  it('restores persisted elapsed time from a 1.3 checkpoint without charging offline time', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(6_000);
    const persistence = new RecordingAgentPersistence([
      {
        type: 'metadata',
        protocol_version: '1.3',
        created_at: 1,
      },
      {
        type: 'goal.create',
        goalId: 'goal-1',
        objective: 'ship work',
        time: 1_000,
      },
      {
        type: 'goal.account_usage',
        goalId: 'goal-1',
        wallClockMs: 3_000,
        time: 4_000,
      },
    ] as unknown as WireRecord[]);
    const ctx = testAgent({ persistence, autoConfigure: false });

    try {
      await ctx.restorePersisted();

      expect(ctx.get(IAgentGoalService).getGoal().goal).toMatchObject({
        status: 'paused',
        wallClockMs: 3_000,
      });
      expect(persistence.appended).toEqual([
        expect.objectContaining({
          type: 'goal.update',
          status: 'paused',
          wallClockMs: 3_000,
        }),
      ]);
      expect(persistence.rewritten).toContainEqual(
        expect.objectContaining({
          type: 'goal.update',
          wallClockMs: 3_000,
          wallClockResumedAt: 4_000,
        }),
      );
    } finally {
      now.mockRestore();
      await ctx.dispose();
    }
  });

  it('restores context after undo and removes undone messages from replay', async () => {
    const persistence = new RecordingAgentPersistence([
      {
        type: 'metadata',
        protocol_version: '1.4',
        created_at: 1,
      },
      {
        type: 'context.append_message',
        message: {
          role: 'user',
          content: [{ type: 'text', text: 'first prompt' }],
          toolCalls: [],
          origin: { kind: 'user' },
        },
      },
      {
        type: 'context.append_loop_event',
        event: {
          type: 'step.begin',
          uuid: 'step-1',
          turnId: '0',
          step: 1,
        },
      },
      {
        type: 'context.append_loop_event',
        event: {
          type: 'content.part',
          uuid: 'part-1',
          turnId: '0',
          step: 1,
          stepUuid: 'step-1',
          part: { type: 'text', text: 'first response' },
        },
      },
      {
        type: 'context.append_loop_event',
        event: {
          type: 'step.end',
          uuid: 'step-1',
          turnId: '0',
          step: 1,
        },
      },
      {
        type: 'context.append_message',
        message: {
          role: 'user',
          content: [{ type: 'text', text: 'second prompt' }],
          toolCalls: [],
          origin: { kind: 'user' },
        },
      },
      {
        type: 'context.append_loop_event',
        event: {
          type: 'step.begin',
          uuid: 'step-2',
          turnId: '1',
          step: 1,
        },
      },
      {
        type: 'context.append_loop_event',
        event: {
          type: 'content.part',
          uuid: 'part-2',
          turnId: '1',
          step: 1,
          stepUuid: 'step-2',
          part: { type: 'text', text: 'second response' },
        },
      },
      {
        type: 'context.append_loop_event',
        event: {
          type: 'step.end',
          uuid: 'step-2',
          turnId: '1',
          step: 1,
        },
      },
      {
        type: 'agent.switched',
        agentId: 'main',
        branch: 'b1',
        reason: 'undo',
        base: { branch: 'main', line: 1 },
        turns: 1,
        time: 3,
      },
      {
        type: 'agent.switched',
        agentId: 'main',
        branch: 'b1',
        reason: 'undo',
        base: { branch: 'main', line: 5 },
        turns: 1,
        legacyUndoLine: 12,
        time: 3,
      },
      { type: 'context.undo', count: 1 },
      { type: 'context.undone', agentId: 'main', turns: 1, time: 3 },
      {
        type: 'context.append_message',
        message: {
          role: 'user',
          content: [{ type: 'text', text: 'third prompt' }],
          toolCalls: [],
          origin: { kind: 'user' },
        },
      },
      {
        type: 'agent.switched',
        agentId: 'main',
        reason: 'undo',
        turns: 1,
        time: 4,
      },
    ] as unknown as WireRecord[]);
    const ctx = testAgent({ persistence, autoConfigure: false });

    const unexpected: unknown[] = [];
    setUnexpectedErrorHandler((error) => unexpected.push(error));
    try {
      await ctx.restorePersisted();

      expect(ctx.context.history()).toHaveLength(3);
      expect(ctx.context.history()[0]?.role).toBe('user');
      expect(ctx.context.history()[1]?.role).toBe('assistant');
      expect(ctx.context.history()[2]?.role).toBe('user');
      const skipped = unexpected.filter(
        (error) => (error as { code?: unknown }).code === 'wire.unknown_record',
      );
      expect(skipped.map((error) => (error as Error).message)).toEqual([
        'Malformed agent.switched record ignored during tree projection',
        "Duplicate agent.switched branch 'b1' ignored during tree projection",
      ]);
    } finally {
      resetUnexpectedErrorHandler();
    }
  });

  it('skips a fractional undo record on resume without corrupting checkpointed state', async () => {
    const unexpected: unknown[] = [];
    setUnexpectedErrorHandler((error) => unexpected.push(error));
    const persistence = new RecordingAgentPersistence([
      {
        type: 'metadata',
        protocol_version: '1.4',
        created_at: 1,
      },
      {
        type: 'context.append_message',
        message: {
          role: 'user',
          content: [{ type: 'text', text: 'keep me' }],
          toolCalls: [],
          origin: { kind: 'user' },
        },
      },
      { type: 'context.undo', count: 0.5 },
    ] as unknown as WireRecord[]);
    const ctx = testAgent({ persistence, autoConfigure: false });

    try {
      await ctx.restorePersisted();

      expect(ctx.context.history()).toHaveLength(1);
      await expect(ctx.get(IAgentPlanService).status()).resolves.toBeNull();
      const malformed = unexpected.filter((error) =>
        String((error as Error).message).includes('Malformed wire record'),
      );
      expect(malformed).toHaveLength(1);
      expect(malformed[0]).toMatchObject({
        code: 'wire.unknown_record',
        details: { type: 'context.undo', index: 1 },
      });
    } finally {
      try {
        await ctx.dispose();
      } finally {
        resetUnexpectedErrorHandler();
      }
    }
  });
});

const NOTE = '<system>The change is applied; there is no need to Read the file back to check it.</system>';
const TRUNCATED_NOTE = '<system>Output truncated.</system>';
const SHAPE_TOOL = 'Shape';
const TIMED_TOOL = 'mcp__probe__timed';
const DENIED_TOOL = 'mcp__probe__denied';

const SHAPES: Readonly<Record<string, ExecutableToolResult>> = {
  text: { output: 'plain output' },
  withNote: { output: 'Wrote 8 bytes to out.txt', note: NOTE },
  failedWithNote: { output: 'Permission denied: out.txt', isError: true, note: NOTE },
  emptyWithNote: { output: '', note: NOTE },
  empty: { output: '' },
  partsWithNote: { output: [{ type: 'text', text: 'first part' }, { type: 'text', text: 'second part' }], note: NOTE },
  failed: { output: 'the tool failed', isError: true },
  truncated: { output: 'the start of a long output', truncated: true, note: TRUNCATED_NOTE },
  imageWithNote: {
    output: [
      { type: 'text', text: 'here is the picture' },
      { type: 'image_url', imageUrl: { url: `data:image/png;base64,${ONE_PIXEL_PNG_BASE64}` } },
    ],
    note: '<system>Image compressed.</system>',
  },
};

const testWithShapes = it.extend<TestkitAgentFixtures>(
  testkitAgentFixtures(
    permissionModeServices('yolo'),
    permissionRulesServices([{ decision: 'deny', scope: 'user', pattern: DENIED_TOOL, reason: 'This test denies it.' }]),
  ),
);

const testWithModel = it.extend<ModelFixtures>(modelFixtures({ reportCachedTokens: true }));

function promptCacheProbes(records: readonly TelemetryRecord[]): readonly Record<string, unknown>[] {
  return records.filter((record) => record.event === 'prompt_cache_probe').map((record) => record.properties ?? {});
}

function shapeCall(id: string, name: string, shape: string) {
  return call(name, { shape }, { id });
}

describe('the first request after a resume', () => {
  testWithShapes('carries every kind of tool result exactly as the live session sent it', async ({ agent, model }) => {
    const registry = agent.get(IAgentToolRegistryService);
    registry.register(shapeTool(SHAPE_TOOL, SHAPES));
    registry.register(shapeTool(TIMED_TOOL, { withNote: { output: 'timed output', note: TRUNCATED_NOTE }, text: { output: 'timed output' } }));
    registry.register(shapeTool(DENIED_TOOL, {}));
    await agent.restorePersisted();
    model.script(
      ...[...Object.keys(SHAPES), 'crash'].map((shape, index) => shapeCall(`call_${String(index)}`, SHAPE_TOOL, shape)),
      shapeCall('call_denied', DENIED_TOOL, 'text'),
      batch(
        shapeCall('call_timed_note', TIMED_TOOL, 'withNote'),
        shapeCall('call_timed_text', TIMED_TOOL, 'text'),
        shapeCall('call_batch_note', SHAPE_TOOL, 'withNote'),
      ),
      say('Every shape came back.'),
    );
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'Return every shape.' }] });
    await agent.untilTurnEnd();

    expect(model.requests('main').at(-1)?.texts('tool').join('\n')).toContain('Wrote 8 bytes to out.txt');
    await agent.expectResumeMatches();
  });

  testWithShapes('keeps a parallel batch in the order the model sent it when one of its calls is denied', async ({ agent, model }) => {
    const registry = agent.get(IAgentToolRegistryService);
    registry.register(shapeTool(SHAPE_TOOL, SHAPES));
    registry.register(shapeTool(TIMED_TOOL, { text: { output: 'timed output' } }));
    registry.register(shapeTool(DENIED_TOOL, {}));
    await agent.restorePersisted();
    model.script(
      batch(
        shapeCall('call_first', TIMED_TOOL, 'text'),
        shapeCall('call_denied', DENIED_TOOL, 'text'),
        shapeCall('call_last', SHAPE_TOOL, 'withNote'),
      ),
      say('The batch came back.'),
    );
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'Run the batch.' }] });
    await agent.untilTurnEnd();

    expect(model.requests('main').at(-1)?.texts('tool').join('\n')).toContain('was denied by permission rule');
    await agent.expectResumeMatches();
  });

  testWithShapes('carries every combination of output, note, error and wall time exactly as the live session sent it', async ({ agent, model }) => {
    const combinations = toolResultCombinations();
    const registry = agent.get(IAgentToolRegistryService);
    registry.register(shapeTool(SHAPE_TOOL, combinations));
    registry.register(shapeTool(TIMED_TOOL, combinations));
    await agent.restorePersisted();
    const shapes = Object.keys(combinations);
    model.script(
      ...shapes.map((shape, index) => shapeCall(`call_${String(index)}`, SHAPE_TOOL, shape)),
      ...shapes.map((shape, index) => shapeCall(`call_timed_${String(index)}`, TIMED_TOOL, shape)),
      say('Every combination came back.'),
    );
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'Return every combination.' }] });
    await agent.untilTurnEnd();

    expect(model.requests('main').at(-1)?.view.messages.filter((message) => message.role === 'tool')).toHaveLength(shapes.length * 2);
    await agent.expectResumeMatches();
  });

  testWithShapes('keeps every combination of tool result on the prefix when the resumed session compacts', async ({ agent, model }) => {
    const combinations = toolResultCombinations();
    agent.get(IAgentToolRegistryService).register(shapeTool(SHAPE_TOOL, combinations));
    await agent.restorePersisted();
    const shapes = Object.keys(combinations);
    model.script(
      ...shapes.map((shape, index) => shapeCall(`call_${String(index)}`, SHAPE_TOOL, shape)),
      say('Every combination came back.'),
    );
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'Return every combination.' }] });
    await agent.untilTurnEnd();

    const resumed = await agent.resumeFromWire();
    try {
      model.lane('compaction').script(say('Summary of every combination.'));
      const compacted = resumed.once('compaction.completed');
      await resumed.rpc.beginCompaction({});
      await compacted;
    } finally {
      await resumed.dispose();
    }

    expect(model.requests('compaction')).toHaveLength(1);
  });

  testWithModel('reports how much of the prompt cache it reads, once per resume', async ({ model }) => {
    const persistence = new RecordingAgentPersistence([]);
    const liveTelemetry: TelemetryRecord[] = [];
    const live = createTestAgent({ model, persistence, telemetry: recordingTelemetry(liveTelemetry) });
    const beforeFirstRequest = Date.now();
    try {
      model.script(say('The plan is ready.'));
      await live.rpc.prompt({ input: [{ type: 'text', text: 'Plan the trip.' }] });
      await live.untilTurnEnd();
    } finally {
      await live.dispose();
    }

    const resumedTelemetry: TelemetryRecord[] = [];
    const resumed = createTestAgent({
      model,
      persistence: new RecordingAgentPersistence(persistence.records),
      telemetry: recordingTelemetry(resumedTelemetry),
    });
    try {
      await resumed.restorePersisted();
      model.script(say('The hotel is booked.'), say('The train is booked.'));
      await resumed.rpc.prompt({ input: [{ type: 'text', text: 'Book the hotel.' }] });
      await resumed.untilTurnEnd();
      await resumed.rpc.prompt({ input: [{ type: 'text', text: 'Book the train.' }] });
      await resumed.untilTurnEnd();
    } finally {
      await resumed.dispose();
    }

    expect(promptCacheProbes(liveTelemetry)).toEqual([]);
    const probes = promptCacheProbes(resumedTelemetry);
    expect(probes).toHaveLength(1);
    expect(probes[0]).toMatchObject({ source: 'resume', turn_id: 1 });
    expect(probes[0]?.['input_cache_read']).toBeGreaterThan(0);
    expect(probes[0]?.['gap_ms']).toBeGreaterThanOrEqual(0);
    expect(probes[0]?.['gap_ms']).toBeLessThanOrEqual(Date.now() - beforeFirstRequest);
  });
});

class RecordingAgentPersistence extends InMemoryWireRecordPersistence {
  readonly appended: WireRecord[] = [];
  rewritten: readonly WireRecord[] | undefined;

  constructor(events: readonly WireRecord[], addMetadata = true) {
    super(addMetadata ? withMetadata(events) : events);
  }

  override append(input: WireRecord): void {
    this.appended.push(input);
    super.append(input);
  }

  override rewrite(records: readonly WireRecord[]): void {
    this.rewritten = records;
    super.rewrite(records);
  }
}

function withMetadata(events: readonly WireRecord[]): readonly WireRecord[] {
  if (events.length === 0 || events[0]?.type === 'metadata') return events;
  return [
    {
      type: 'metadata',
      protocol_version: WIRE_PROTOCOL_VERSION,
      created_at: 1,
    },
    ...events,
  ];
}

function textContent(
  message:
    | { readonly content: readonly { readonly type: string; readonly text?: string }[] }
    | undefined,
): string {
  return (
    message?.content
      .map((part) => (part.type === 'text' && typeof part.text === 'string' ? part.text : ''))
      .join('') ?? ''
  );
}

function resumeHistory(): WireRecord[] {
  return [
    {
      type: 'metadata',
      protocol_version: '1.4',
      created_at: 1,
    },
    resumeProfileRecord(),
    {
      type: 'tools.set_active_tools',
      names: ['Bash'],
    },
    {
      type: 'permission.set_mode',
      mode: 'yolo',
    },
    {
      type: 'turn.prompt',
      input: [{ type: 'text', text: 'Historical prompt' }],
      origin: { kind: 'user' },
    },
    {
      type: 'context.append_message',
      message: {
        role: 'user',
        content: [{ type: 'text', text: 'Historical prompt' }],
        toolCalls: [],
        origin: { kind: 'user' },
      },
    },
    {
      type: 'context.append_loop_event',
      event: {
        type: 'step.begin',
        uuid: 'resume-step',
        turnId: '0',
        step: 1,
      },
    },
    {
      type: 'context.append_loop_event',
      event: {
        type: 'content.part',
        uuid: 'resume-content',
        turnId: '0',
        step: 1,
        stepUuid: 'resume-step',
        part: { type: 'text', text: 'Historical assistant text.' },
      },
    },
    {
      type: 'context.append_loop_event',
      event: {
        type: 'tool.call',
        uuid: 'resume-tool-call',
        turnId: '0',
        step: 1,
        stepUuid: 'resume-step',
        toolCallId: 'call_resume_bash',
        name: 'Bash',
        args: { command: 'printf should-not-rerun', timeout: 60 },
      },
    },
    {
      type: 'context.append_loop_event',
      event: {
        type: 'tool.result',
        parentUuid: 'resume-tool-call',
        toolCallId: 'call_resume_bash',
        result: { output: 'already ran' },
      },
    },
    {
      type: 'context.append_loop_event',
      event: {
        type: 'step.end',
        uuid: 'resume-step',
        turnId: '0',
        step: 1,
        usage: {
          inputOther: 10,
          output: 2,
          inputCacheRead: 0,
          inputCacheCreation: 0,
        },
        finishReason: 'tool_calls',
      },
    },
    {
      type: 'usage.record',
      model: 'mock-model',
      usage: {
        inputOther: 10,
        output: 2,
        inputCacheRead: 0,
        inputCacheCreation: 0,
      },
    },
    {
      type: 'full_compaction.begin',
      source: 'auto',
    },
    {
      type: 'full_compaction.complete',
    },
    {
      type: 'context.apply_compaction',
      summary: 'Historical compacted summary.',
      compactedCount: 3,
      tokensBefore: 12,
      tokensAfter: 4,
    },
    {
      type: 'plan_mode.enter',
      id: 'resume-plan',
    },
  ] as unknown as WireRecord[];
}

function resumeDeferredSystemReminderHistory(): WireRecord[] {
  return [
    resumeProfileRecord(),
    {
      type: 'context.append_message',
      message: {
        role: 'user',
        content: [{ type: 'text', text: 'Historical prompt before skill' }],
        toolCalls: [],
        origin: { kind: 'user' },
      },
    },
    {
      type: 'turn.prompt',
      input: [],
      origin: { kind: 'user' },
    },
    {
      type: 'context.append_message',
      message: {
        role: 'assistant',
        content: [],
        toolCalls: [
          {
            type: 'function',
            id: 'call_resume_write',
            name: 'Write',
            arguments: JSON.stringify({ path: 'result.txt' }),
          },
          {
            type: 'function',
            id: 'call_resume_skill',
            name: 'Skill',
            arguments: JSON.stringify({ skill: 'review' }),
          },
        ],
      },
    },
    {
      type: 'context.append_message',
      message: {
        role: 'tool',
        content: [{ type: 'text', text: 'wrote file' }],
        toolCalls: [],
        toolCallId: 'call_resume_write',
      },
    },
    {
      type: 'context.append_message',
      message: {
        role: 'tool',
        content: [{ type: 'text', text: 'skill loaded' }],
        toolCalls: [],
        toolCallId: 'call_resume_skill',
      },
    },
    {
      type: 'context.append_message',
      message: {
        role: 'user',
        content: [
          {
            type: 'text',
            text: '<system-reminder>\nresume skill body\n</system-reminder>',
          },
        ],
        toolCalls: [],
        origin: {
          kind: 'skill_activation',
          activationId: 'act_resume_skill',
          skillName: 'review',
          trigger: 'model-tool',
        },
      },
    },
  ] as unknown as WireRecord[];
}

function resumeProfileRecord(): WireRecord {
  return {
    type: 'profile.bind',
    modelAlias: MOCK_PROVIDER.model,
    systemPrompt: DEFAULT_TEST_SYSTEM_PROMPT,
    thinkingEffort: 'off',
    disallowedTools: [],
  } as unknown as WireRecord;
}

function contextAppendRecord(
  _start: number,
  messages: readonly {
    readonly role: 'user' | 'assistant';
    readonly text: string;
    readonly origin?: PromptOrigin;
  }[],
): WireRecord {
  const message = messages[0]!;
  return {
    type: 'context.append_message',
    message: {
      role: message.role,
      content: [{ type: 'text', text: message.text }],
      toolCalls: [],
      origin: message.origin,
    },
  } as unknown as WireRecord;
}

function turnPromptRecord(_turnId: number, origin: PromptOrigin): WireRecord {
  return {
    type: 'turn.prompt',
    input: [],
    origin,
  } as unknown as WireRecord;
}

function canonicalPromptedTurn(
  turnId: number,
  promptText: string,
  responseText: string,
  start: number,
): WireRecord[] {
  const origin: PromptOrigin = { kind: 'user' };
  return [
    contextAppendRecord(start, [{ role: 'user', text: promptText, origin }]),
    turnPromptRecord(turnId, origin),
    contextAppendRecord(start + 1, [{ role: 'assistant', text: responseText }]),
  ];
}

function canonicalContinuationTurn(
  turnId: number,
  responseText: string,
  start: number,
): WireRecord[] {
  return [
    turnPromptRecord(turnId, { kind: 'system_trigger', name: 'goal_continuation' }),
    contextAppendRecord(start, [{ role: 'assistant', text: responseText }]),
  ];
}

function loopEventsForTurn(turnId: string, responseText: string): WireRecord[] {
  return [
    {
      type: 'context.append_loop_event',
      event: { type: 'step.begin', uuid: `step-${turnId}`, turnId, step: 1 },
    },
    {
      type: 'context.append_loop_event',
      event: {
        type: 'content.part',
        uuid: `content-${turnId}`,
        turnId,
        step: 1,
        stepUuid: `step-${turnId}`,
        part: { type: 'text', text: responseText },
      },
    },
    {
      type: 'context.append_loop_event',
      event: {
        type: 'step.end',
        uuid: `step-${turnId}`,
        turnId,
        step: 1,
        usage: { inputOther: 5, output: 2, inputCacheRead: 0, inputCacheCreation: 0 },
        finishReason: 'completed',
      },
    },
    {
      type: 'usage.record',
      model: MOCK_PROVIDER.model,
      usage: { inputOther: 5, output: 2, inputCacheRead: 0, inputCacheCreation: 0 },
    },
  ] as unknown as WireRecord[];
}

function multiTurnResumeHistory(): WireRecord[] {
  return [
    resumeProfileRecord(),
    ...canonicalPromptedTurn(0, 'First historical prompt', 'First historical response.', 0),
    ...canonicalPromptedTurn(1, 'Second historical prompt', 'Second historical response.', 2),
  ];
}

function goalContinuationResumeHistory(): WireRecord[] {
  return [
    resumeProfileRecord(),
    ...canonicalPromptedTurn(0, 'Goal prompt', 'Starting the goal.', 0),
    ...canonicalContinuationTurn(1, 'Continuation turn one.', 2),
    ...canonicalContinuationTurn(2, 'Continuation turn two.', 3),
  ];
}


function findRpcEvent(
  ctxEvents: readonly { type: string; event: string; args: unknown }[],
  event: string,
) {
  return ctxEvents.find((entry) => entry.type === '[rpc]' && entry.event === event);
}
