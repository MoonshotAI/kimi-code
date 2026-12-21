import { getMaxListeners } from 'node:events';
import { Readable } from 'node:stream';

import { createUserMessage, type UserMessage } from '@moonshot-ai/core/llm/message';
import type { LlmRequest } from '@moonshot-ai/core/llm/request';
import type { LlmOutcome, LlmRunEvent } from '@moonshot-ai/core/llm/response';
import { contentsOf } from '@moonshot-ai/core/llm/requester';
import type { Loop, LoopEmitted } from '@moonshot-ai/core/loop/index';
import { CoreLoopEvent, onCoreTurnLifecycle } from '#/agent/loop/coreLoopEvent';
import { subscribeLegacyTurnEvents, type ProjectedTurnEvent } from '#/agent/loop/legacyTurnEventProjector';
import type { LlmPolicy } from '@moonshot-ai/core/llm/policy/policy';
import type { LlmRecovery, LlmRecoveryRecord } from '@moonshot-ai/core/llm/policy/recovery';
import {
  call,
  disconnect,
  finishWith,
  held,
  httpError,
  reply,
  say,
  streamError,
  think,
  thinkSigned,
  withResponseId,
  withUsage,
  type ModelRequest,
  type ReplyStep,
  type StepFactory,
} from '@moonshot-ai/testkit/model';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { IDisposable } from '#/_base/di/lifecycle';
import { toErrorMessage } from '#/_base/errors/errorMessage';
import { Event } from '#/_base/event';
import type { AgentLoopRequestObserver, AgentRequestObservation } from '#/agent/loop/requestObservation';
import type { ContextMessage, PromptOrigin } from '#/agent/contextMemory/types';
import type { LoopRecordedEvent } from '#/agent/contextMemory/loopEventFold';
import { IAgentGoalService } from '#/features/goal/goalService';
import { IAgentFullCompactionService } from '#/features/compaction/fullCompaction';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentScopeContext, agentContextOf } from '#/agent/scopeContext/scopeContext';
import type { AgentContext } from '#/agent/agentContext/agentContext';
import {
  IAgentLifecycleService,
  type AgentScopeCreatedEvent,
} from '#/session/agentLifecycle/agentLifecycle';
import { ISessionMetadata } from '#/session/sessionMetadata/sessionMetadata';
import { drainSessionMetadataWrites } from '#/session/sessionMetadata/sessionMetadataService';
import { IAtomicDocumentStore } from '#/persistence/interface/atomicDocumentStore';
import type { ServiceIdentifier } from '#/_base/di/instantiation';
import type { TurnStartedPayload } from '#/agent/loop/turnEvents';
import type { TurnEndedPayload } from '#/agent/loop/turnOps';
import { runAgentTurn } from '#/features/subagent/session/runAgentTurn';
import type { AgentCoreTool } from '#/agent/toolExecutor/toolExecutor';
import { stubNativeTool } from '../../tools/fixtures/execute-tool';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import { IEventBus } from '#/app/event/eventBus';
import { IPluginService } from '#/features/plugin/app/plugin';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { abortedToolOutput, isUserCancellation, userCancellationReason } from '#/_base/utils/abort';
import { IConfigService } from '#/app/config/config';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { ISessionSubagentService } from '#/features/subagent/session/subagent';
import { IFileService } from '#/app/file/fileService';
import { ISessionMediaStore } from '#/agent/media/sessionMediaStore';
import { ISessionUsageService } from '#/features/usage/session/sessionUsage';
import type { ProviderConfig } from '#/features/providerCatalog/catalog/provider/provider';

import {
  InMemoryWireRecordPersistence,
  agentService,
  appService,
  configServices,
  createTestAgent,
  lastModelInput,
  modelInputs,
  openTestAgent,
  permissionModeServices,
  sessionService,
  telemetryServices,
  testkitAgentFixtures,
  useTestkitModel,
  useTestkitModels,
  wireRecordPersistenceServices,
  type TestAgentContext,
  type TestkitAgentFixtures,
} from '../../harness';
import { stubPluginService } from '../../features/plugin/app/stubs';
import { stubBootstrap } from '../../app/bootstrap/stubs';
import { recordingTelemetry, type TelemetryRecord } from '../../app/telemetry/stubs';
import { submitPromptTurn, waitForPrompt } from './stubs';
import { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';

const testWithProvider = it.extend<TestkitAgentFixtures>(testkitAgentFixtures());

type ProjectedOf<T extends ProjectedTurnEvent['type']> = Extract<ProjectedTurnEvent, { type: T }>;

function onProjected<T extends ProjectedTurnEvent['type']>(
  ctx: TestAgentContext,
  type: T,
  handler: (event: ProjectedOf<T>) => void,
): IDisposable {
  const loop = ctx.get(IAgentLoopService);
  return subscribeLegacyTurnEvents(ctx.get(IEventBus), {
    agentId: 'main',
    isTurnEnding: () => loop.snapshot().turn?.ending === true,
    snapshot: () => loop.snapshot(),
    onEvent: (event) => {
      if (event.type === type) handler(event as ProjectedOf<T>);
    },
  });
}

function collectProjected<T extends ProjectedTurnEvent['type']>(
  ctx: TestAgentContext,
  type: T,
): ProjectedOf<T>[] {
  const events: ProjectedOf<T>[] = [];
  onProjected(ctx, type, (event) => events.push(event));
  return events;
}

function wireTurnEnds(events: TestAgentContext['allEvents']): TurnEndedPayload[] {
  return events
    .filter((event) => event.type === '[wire]' && event.event === 'turn.ended')
    .map((event) => event.args as TurnEndedPayload);
}

function committedTurnEnds(events: TestAgentContext['allEvents']): TurnEndedPayload[] {
  return events
    .filter((event) => event.type === '[rpc]' && event.event === 'core.loop.event')
    .map((event) => (event.args as unknown as CoreLoopEvent).committed)
    .filter((committed): committed is TurnEndedPayload => committed !== undefined);
}

function wireStepEnds(events: TestAgentContext['allEvents']): Array<Record<string, unknown>> {
  return events
    .filter((event) => event.type === '[wire]' && event.event === 'context.append_loop_event')
    .map((event) => (event.args as { event?: Record<string, unknown> }).event)
    .filter((event): event is Record<string, unknown> => event?.['type'] === 'step.end');
}

function trackStepReasons(ctx: TestAgentContext): readonly (string | undefined)[] {
  const reasons: (string | undefined)[] = [];
  const observer = (ctx.get(IAgentLoopService) as unknown as {
    observer: AgentLoopRequestObserver;
  }).observer;
  const recordAttempt = observer.recordAttempt.bind(observer);
  vi.spyOn(observer, 'recordAttempt').mockImplementation((observation, request, ledger) => {
    const header = request.endpoint?.headers?.['X-Msh-Client-Metadata'];
    reasons.push(header === undefined ? undefined : JSON.parse(header).step_reason);
    recordAttempt(observation, request, ledger);
  });
  return reasons;
}

describe('Agent loop', () => {
  const model = useTestkitModel();
  const newModel = useTestkitModels();
  let ctx: TestAgentContext;
  let loop: IAgentLoopService;
  let profile: IAgentLoopService;

  beforeEach(async () => {
    ctx = createTestAgent({ model: model() });
    await ctx.open();
    await ctx.restorePersisted();
    loop = ctx.get(IAgentLoopService);
    profile = ctx.get(IAgentLoopService);
  });

  afterEach(async () => {
    try {
      await ctx.expectResumeMatches();
    } finally {
      await ctx.dispose();
    }
  });

  it('runs a text-only agent turn from prompt to completion', async () => {
    profile.update({ activeToolNames: [] });

    model().script(reply(think('<think-1>'), say('<text-1>'), think(''), say('<text-2>')));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Hello' }] });

    expect(await ctx.untilTurnEnd()).toMatchInlineSnapshot(`
      [emit] agent.status.updated        { "time": "<time>", "agentId": "main", "model": "mock-model", "thinkingEffort": "off", "maxContextTokens": 1000000 }
      [wire] tools.set_active_tools      { "agentId": "main", "names": [], "time": "<time>" }
      [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "system_prompt.settled", "systemPrompt": "You are a deterministic test agent." } }
      [emit] prompt.submitted            { "time": "<time>", "agentId": "main", "promptId": "<msg-1>", "userMessageId": "<msg-1>", "status": "running", "content": [ { "type": "text", "text": "Hello" } ], "origin": { "kind": "user" }, "createdAt": "<time>" }
      [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "prompt.submitted", "message": { "role": "user", "content": [ { "type": "text", "text": "Hello" } ], "attributes": { "promptId": "<msg-1>", "origin": { "kind": "user" }, "createdAt": "<time>", "userMessageId": "<msg-1>" } } } }
      [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "turn.started", "turnId": 0, "trigger": "normal", "message": { "role": "user", "content": [ { "type": "text", "text": "Hello" } ], "attributes": { "promptId": "<msg-1>", "origin": { "kind": "user" }, "createdAt": "<time>", "userMessageId": "<msg-1>" } }, "origin": { "kind": "user" }, "promptId": "<msg-1>", "promptIds": [ "<msg-1>" ] } }
      [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "message.appended", "turnId": 0, "source": "normal", "promptId": "<msg-1>", "message": { "role": "user", "content": [ { "type": "text", "text": "Hello" } ], "attributes": { "promptId": "<msg-1>", "origin": { "kind": "user" }, "createdAt": "<time>", "userMessageId": "<msg-1>" } } } }
      [emit] context.spliced             { "time": "<time>", "agentId": "main", "start": 0, "deleteCount": 0, "messages": [ { "role": "user", "content": [ { "type": "text", "text": "Hello" } ], "id": "<msg-1>", "origin": { "kind": "user" } } ] }
      [wire] turn.prompt                 { "agentId": "main", "input": [ { "type": "text", "text": "Hello" } ], "origin": { "kind": "user" }, "promptId": "<msg-1>", "turnId": 0, "trigger": "normal", "time": "<time>" }
      [wire] context.append_message      { "agentId": "main", "message": { "role": "user", "content": [ { "type": "text", "text": "Hello" } ], "toolCalls": [], "id": "<msg-1>", "origin": { "kind": "user" } }, "time": "<time>" }
      [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "step.started", "turnId": 0, "step": 1, "stepId": "<uuid-1>" } }
      [emit] prompt.started              { "time": "<time>", "agentId": "main", "promptId": "<msg-1>" }
      [wire] plugin.session_start        { "agentId": "main", "content": null, "time": "<time>" }
      [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "tools.settled", "tools": [ "Agent", "AgentSwarm", "AskUserQuestion", "Bash", "CreateGoal", "CronCreate", "CronDelete", "CronList", "Edit", "ExitPlanMode", "FetchURL", "GetGoal", "Glob", "Grep", "Read", "ReadMediaFile", "select_tools", "SetGoalBudget", "Skill", "TaskList", "TaskOutput", "TaskStop", "TodoList", "UpdateGoal", "Write" ] } }
      [wire] tools.settled               { "agentId": "main", "tools": [ "Agent", "AgentSwarm", "AskUserQuestion", "Bash", "CreateGoal", "CronCreate", "CronDelete", "CronList", "Edit", "ExitPlanMode", "FetchURL", "GetGoal", "Glob", "Grep", "Read", "ReadMediaFile", "select_tools", "SetGoalBudget", "Skill", "TaskList", "TaskOutput", "TaskStop", "TodoList", "UpdateGoal", "Write" ], "time": "<time>" }
      [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.started", "provider": "openai", "model": "mock-model", "thinkingEffort": "off", "systemPromptHash": "ec9c34379c88babbc468ef2f3e0e08cd2f422c8c4a910664fb8bb394d703a575", "toolsHash": "<tools-hash>", "messageCount": 1, "turnId": 0, "step": 1 } }
      [wire] context.append_loop_event   { "agentId": "main", "event": { "type": "step.begin", "uuid": "<uuid-1>", "turnId": "0", "step": 1 }, "time": "<time>" }
      [wire] tool_select.initialized     { "agentId": "main", "tools": [ "Agent", "AgentSwarm", "AskUserQuestion", "Bash", "CreateGoal", "CronCreate", "CronDelete", "CronList", "Edit", "ExitPlanMode", "FetchURL", "GetGoal", "Glob", "Grep", "Read", "ReadMediaFile", "select_tools", "SetGoalBudget", "Skill", "TaskList", "TaskOutput", "TaskStop", "TodoList", "UpdateGoal", "Write" ], "time": "<time>" }
      [wire] llm.tools_snapshot          { "agentId": "main", "hash": "<tools-hash>", "tools": [ "Agent", "AgentSwarm", "AskUserQuestion", "Bash", "CreateGoal", "CronCreate", "CronDelete", "CronList", "Edit", "ExitPlanMode", "FetchURL", "GetGoal", "Glob", "Grep", "Read", "SetGoalBudget", "Skill", "TaskList", "TaskOutput", "TaskStop", "TodoList", "UpdateGoal", "Write" ], "time": "<time>" }
      [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.requested", "provider": "openai", "model": "mock-model", "thinkingEffort": "off", "systemPromptHash": "ec9c34379c88babbc468ef2f3e0e08cd2f422c8c4a910664fb8bb394d703a575", "toolsHash": "<tools-hash>", "messageCount": 1, "kind": "loop", "modelAlias": "mock-model", "turnStep": "0.1", "attempt": "1", "turnId": 0, "step": 1 } }
      [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.response_header", "headers": { "cache-control": "no-cache", "content-type": "text/event-stream" }, "turnId": 0, "step": 1 } }
      [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.message_id", "messageId": "testkit-0", "turnId": 0, "step": 1 } }
      [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.part", "part": { "type": "think", "think": "<think-1>", "reasoningKey": "reasoning_content" }, "block": 0, "turnId": 0, "step": 1 } }
      [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.part", "part": { "type": "text", "text": "<text-1>" }, "block": 1, "turnId": 0, "step": 1 } }
      [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.part", "part": { "type": "think", "think": "", "reasoningKey": "reasoning_content" }, "turnId": 0, "step": 1 } }
      [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.part", "part": { "type": "text", "text": "<text-2>" }, "block": 1, "turnId": 0, "step": 1 } }
      [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.usage", "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>", "raw": { "prompt_tokens": "<tokens>", "completion_tokens": "<tokens>", "total_tokens": "<tokens>", "cached_tokens": "<tokens>", "prompt_tokens_details": { "cached_tokens": "<tokens>" } } }, "turnId": 0, "step": 1 } }
      [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.finish", "finish": { "finishReason": "completed", "rawFinishReason": "stop" }, "turnId": 0, "step": 1 } }
      [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.timing", "turnId": 0, "step": 1 } }
      [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.ended", "turnId": 0, "step": 1, "outcome": { "type": "done", "message": { "role": "assistant", "content": [ { "type": "think", "think": "<think-1>", "reasoningKey": "reasoning_content" }, { "type": "text", "text": "<text-1><text-2>" } ], "toolCalls": [], "attributes": { "source": "llm", "model": { "provider": "openai", "model": "mock-model" }, "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" }, "headers": { "cache-control": "no-cache", "content-type": "text/event-stream" }, "finish": { "finishReason": "completed", "rawFinishReason": "stop" }, "messageId": "testkit-0" } }, "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" }, "headers": { "cache-control": "no-cache", "content-type": "text/event-stream" }, "finish": { "finishReason": "completed", "rawFinishReason": "stop" }, "messageId": "testkit-0", "timing": {} } } }
      [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "message.appended", "turnId": 0, "step": 1, "source": "llm", "message": { "role": "assistant", "content": [ { "type": "think", "think": "<think-1>", "reasoningKey": "reasoning_content" }, { "type": "text", "text": "<text-1><text-2>" } ], "toolCalls": [], "attributes": { "source": "llm", "model": { "provider": "openai", "model": "mock-model" }, "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" }, "headers": { "cache-control": "no-cache", "content-type": "text/event-stream" }, "finish": { "finishReason": "completed", "rawFinishReason": "stop" }, "messageId": "testkit-0" } } } }
      [emit] context.spliced             { "time": "<time>", "agentId": "main", "start": 1, "deleteCount": 0, "messages": [ { "role": "assistant", "content": [ { "type": "think", "think": "<think-1>", "reasoningKey": "reasoning_content" }, { "type": "text", "text": "<text-1><text-2>" } ], "toolCalls": [], "providerMessageId": "testkit-0", "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" } } ] }
      [wire] context.append_loop_event   { "agentId": "main", "event": { "type": "content.part", "uuid": "<uuid-2>", "turnId": "0", "step": 1, "stepUuid": "<uuid-1>", "block": 0, "part": { "type": "think", "think": "<think-1>", "reasoningKey": "reasoning_content" }, "startedAt": "<time>" }, "time": "<time>" }
      [wire] context.append_loop_event   { "agentId": "main", "event": { "type": "content.part", "uuid": "<uuid-3>", "turnId": "0", "step": 1, "stepUuid": "<uuid-1>", "block": 1, "part": { "type": "text", "text": "<text-1><text-2>" }, "startedAt": "<time>" }, "time": "<time>" }
      [wire] usage.record                { "agentId": "main", "model": "mock-model", "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" }, "usageScope": "turn", "time": "<time>" }
      [emit] agent.status.updated        { "time": "<time>", "agentId": "main", "usage": { "byModel": { "mock-model": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" } }, "total": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" }, "currentTurn": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" } } }
      [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "step.ended", "turnId": 0, "step": 1, "outcome": { "type": "done" }, "timing": {}, "llmTiming": {} } }
      [wire] context.append_loop_event   { "agentId": "main", "event": { "type": "step.end", "uuid": "<uuid-1>", "turnId": "0", "step": 1, "finishReason": "end_turn", "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" }, "messageId": "testkit-0", "providerFinishReason": "completed", "rawFinishReason": "stop", "provider": "openai", "model": "mock-model" }, "time": "<time>" }
      [wire] turn.ended                  { "agentId": "main", "turnId": 0, "reason": "completed", "replyModel": { "provider": "openai", "model": "mock-model" }, "modelSteps": [ { "model": "mock-model", "provider": "openai", "isKfc": false, "step": 1, "role": "step" } ], "continuation": "none", "time": "<time>" }
      [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "turn.ended", "turnId": 0, "outcome": { "type": "done" }, "promptIds": [ "<msg-1>" ], "stopReason": "completed", "origin": { "kind": "user" }, "promptId": "<msg-1>", "continuation": "none" }, "committed": { "type": "turn.ended", "time": "<time>", "agentId": "main", "turnId": 0, "reason": "completed", "replyModel": { "provider": "openai", "model": "mock-model" }, "modelSteps": [ { "model": "mock-model", "provider": "openai", "isKfc": false, "step": 1, "role": "step" } ], "continuation": "none" } }
    `);
    expect(lastModelInput(model())).toMatchInlineSnapshot(`
      system: <system-prompt>
      tools: Agent, AgentSwarm, AskUserQuestion, Bash, CreateGoal, CronCreate, CronDelete, CronList, Edit, ExitPlanMode, FetchURL, GetGoal, Glob, Grep, Read, SetGoalBudget, Skill, TaskList, TaskOutput, TaskStop, TodoList, UpdateGoal, Write
      messages:
        user: text "Hello"
    `);
  });

  it('freezes request config for the turn and refreshes model, thinking, and params on the next turn', async () => {
    const requests: LlmRequest[] = [];
    const telemetryRecords: TelemetryRecord[] = [];
    const endedTurns: ProjectedOf<'turn.ended'>[] = [];
    const pngBytes = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    );
    const usageByCall = [
      { input: 100, output: 10, cacheRead: 10_000, cacheWrite: 0 },
      { input: 150, output: 20, cacheRead: 1_000, cacheWrite: 0 },
      { input: 300, output: 30, cacheRead: 10_000, cacheWrite: 0 },
    ] as const;
    const overrides = { temperature: 0.2, topP: 0.7 };
    let localLoop!: IAgentLoopService;
    let localConfig!: IConfigService;
    const localModel = newModel();
    const selectReply: StepFactory = async (request, { call: index }) => {
      if (index === 0) {
        await localLoop.setModel('second-model');
        localLoop.setThinking('high');
        await localConfig.set('modelOverrides', { temperature: 0.9, topP: 0.4 });
        return withUsage(
          usageByCall[0],
          reply(say('working'), call('Work', {}, { id: 'call-work', invalid: true })),
        );
      }
      const texts = request.texts('user');
      if (
        (texts.includes('derived-message') || texts.includes('operation-derived')) &&
        !texts.includes('recovered-message')
      ) {
        return httpError(503, { message: 'recover comparison' });
      }
      if (texts.includes('operation-error')) {
        return httpError(400, { message: 'operation comparison failure' });
      }
      const usage = usageByCall[index];
      const step = usage === undefined ? say('done') : withUsage(usage, say('done'));
      return index > 2
        ? { ...withResponseId('comparison', step), headers: { 'x-request-id': 'comparison' } }
        : step;
    };
    localModel.route('comparison', () => true).script(...Array.from({ length: 15 }, () => selectReply));
    const firstProvider: ProviderConfig & { readonly type: string } = {
      type: 'kimi',
      apiKey: 'test-key',
      baseUrl: 'https://first.example.test/v1',
      customHeaders: { 'X-Custom': 'first' },
    };
    const secondProvider: ProviderConfig & { readonly type: string } = {
      type: 'openai',
      apiKey: 'test-key',
      baseUrl: 'https://second.example.test/v1',
      customHeaders: { 'X-Custom': 'second' },
    };
    const local = createTestAgent(
      { autoConfigure: false, model: localModel },
      configServices(() => ({
        defaultModel: 'first-model',
        providers: { kimi: firstProvider, other: secondProvider },
        models: {
          'first-model': {
            provider: 'kimi',
            model: 'first-wire-model',
            maxContextSize: 128_000,
            maxOutputSize: 4_096,
            capabilities: ['thinking', 'tool_use', 'image_in'],
            supportEfforts: ['low', 'high'],
            defaultEffort: 'low',
          },
          'second-model': {
            provider: 'other',
            model: 'second-wire-model',
            maxContextSize: 256_000,
            maxOutputSize: 8_192,
            capabilities: ['thinking', 'tool_use'],
            supportEfforts: ['low', 'high'],
            defaultEffort: 'low',
          },
        },
        modelOverrides: overrides,
        loopControl: { maxAttemptsPerStep: 2 },
      })),
      appService(IFileService, {
        _serviceBrand: undefined,
        get: async () => ({
          meta: {
            id: 'f_pixel',
            name: 'pixel.png',
            media_type: 'image/png',
            size: pngBytes.length,
            created_at: '2026-01-01T00:00:00.000Z',
          },
          stream: () => Readable.from(pngBytes),
        }),
      } as unknown as IFileService),
      sessionService(ISessionMediaStore, {
        _serviceBrand: undefined,
        open: async () => undefined,
        resolveDisplayPath: async () => undefined,
        materialize: async () => undefined,
      } as unknown as ISessionMediaStore),
      telemetryServices(recordingTelemetry(telemetryRecords)),
      permissionModeServices('yolo'),
    );
    try {
      await local.restorePersisted();
      onProjected(local, 'turn.ended', (event) => endedTurns.push(event));
      localLoop = local.get(IAgentLoopService);
      localConfig = local.get(IConfigService);
      await localLoop.setModel('first-model');
      localLoop.update({
        activeToolNames: ['Work'],
        systemPrompt: 'turn-system',
        thinkingLevel: 'low',
      });
      local.get(IAgentToolRegistryService).register(stubNativeTool({
  name: 'Work',
  description: 'Run one step.',
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  prepared: { approvalRule: 'Work' },
  execute: async () => ({ output: 'work-result' }),
}));
      const internals = localLoop as unknown as {
        readonly loop?: Loop;
        readonly requesterExecution: { readonly recoveries: { clear(): void } };
        readonly observer: AgentLoopRequestObserver;
      };
      const coreLoop = internals.loop;
      if (coreLoop === undefined) throw new Error('Loop is not started');
      const setRequester = vi.spyOn(coreLoop, 'setRequester');
      const captureAttempt = internals.observer.recordAttempt.bind(internals.observer);
      vi.spyOn(internals.observer, 'recordAttempt').mockImplementation((observation, request, recoveries) => {
        requests.push(request);
        captureAttempt(observation, request, recoveries);
      });

      await local.rpc.prompt({
        input: [
          { type: 'text', text: 'first turn' },
          { type: 'image_url', imageUrl: { url: 'kimi-file://f_pixel', name: 'pixel.png' } },
        ],
      });
      await local.untilTurnEnd();
      expect(setRequester).toHaveBeenCalledTimes(3);
      await local.rpc.prompt({ input: [{ type: 'text', text: 'second turn' }] });
      await local.untilTurnEnd();

      expect(localModel.requests()).toHaveLength(3);
      expect(localModel.requests().map((request) => {
        const body = request.body as {
          model: string; max_tokens?: number; max_completion_tokens?: number; temperature: number; top_p: number;
          thinking?: { effort?: string }; reasoning_effort?: string;
        };
        return {
          name: body.model,
          maxOutputTokens: body.max_completion_tokens ?? body.max_tokens,
          sampling: { temperature: body.temperature, topP: body.top_p },
          thinkingEffort: body.thinking?.effort ?? body.reasoning_effort,
          customHeader: request.headers['x-custom'],
        };
      })).toEqual([
        { name: 'first-wire-model', maxOutputTokens: 4096, sampling: { temperature: 0.2, topP: 0.7 }, thinkingEffort: 'low', customHeader: 'first' },
        { name: 'first-wire-model', maxOutputTokens: 4096, sampling: { temperature: 0.2, topP: 0.7 }, thinkingEffort: 'low', customHeader: 'first' },
        { name: 'second-wire-model', maxOutputTokens: 8192, sampling: { temperature: 0.9, topP: 0.4 }, thinkingEffort: 'high', customHeader: 'second' },
      ]);
      expect(requests).toHaveLength(3);
      expect(requests.map((request) => ({
        name: request.model.spec.name,
        maxOutputTokens: request.model.maxOutputTokens,
        sampling: request.model.sampling,
        thinkingEffort: request.model.thinking?.effort,
        baseUrl: request.endpoint?.baseUrl,
        customHeader: request.endpoint?.headers?.['X-Custom'],
      }))).toEqual([
        {
          name: 'first-wire-model',
          maxOutputTokens: 4_096,
          sampling: { temperature: 0.2, topP: 0.7 },
          thinkingEffort: 'low',
          baseUrl: 'https://first.example.test/v1',
          customHeader: 'first',
        },
        {
          name: 'first-wire-model',
          maxOutputTokens: 4_096,
          sampling: { temperature: 0.2, topP: 0.7 },
          thinkingEffort: 'low',
          baseUrl: 'https://first.example.test/v1',
          customHeader: 'first',
        },
        {
          name: 'second-wire-model',
          maxOutputTokens: 8_192,
          sampling: { temperature: 0.9, topP: 0.4 },
          thinkingEffort: 'high',
          baseUrl: 'https://second.example.test/v1',
          customHeader: 'second',
        },
      ]);
      expect(requests.map((request) => request.protocol.recoveryKey)).toEqual([
        JSON.stringify(['openai', 'kimi', 'openai', false, false]),
        JSON.stringify(['openai', 'kimi', 'openai', false, false]),
        JSON.stringify(['openai', 'openai', 'openai', false, false]),
      ]);
      const firstMetadata = localModel.request(0).headers['x-msh-client-metadata'];
      const secondMetadata = localModel.request(1).headers['x-msh-client-metadata'];
      expect(JSON.parse(firstMetadata!)).toMatchObject({
        agent_role: 'main',
        turn_trigger: 'user',
        step_reason: 'turn_start',
        session_mode: 'interactive',
      });
      expect(JSON.parse(secondMetadata!)).toMatchObject({
        step_reason: 'tool_results',
        session_mode: 'interactive',
      });
      expect(localModel.request(2).headers['x-msh-client-metadata']).toBeUndefined();
      const firstPromptImages = (request: ModelRequest) =>
        request.view.messages[0]?.parts.filter((part) => part.type === 'image') ?? [];
      expect(firstPromptImages(localModel.request(0))).toHaveLength(1);
      expect(firstPromptImages(localModel.request(1))).toHaveLength(1);
      expect(firstPromptImages(localModel.request(2))).toHaveLength(0);
      expect(endedTurns[0]?.modelSteps?.map(({ model, step }) => ({ model, step }))).toEqual([
        { model: 'first-wire-model', step: 1 },
        { model: 'first-wire-model', step: 2 },
      ]);
      expect(endedTurns[1]?.modelSteps?.map(({ model, step }) => ({ model, step }))).toEqual([
        { model: 'second-wire-model', step: 1 },
      ]);
      const usage = local.get(ISessionUsageService).status(local.get(IAgentScopeContext).agentContext);
      expect(usage.byModel).toMatchObject({
        'first-model': { inputOther: 250, output: 30 },
        'second-model': { inputOther: 300, output: 30 },
      });
      const cacheBreaks = telemetryRecords.filter((record) => record.event === 'cache_break_detected');
      expect(cacheBreaks[0]?.properties).toMatchObject({
        turn_id: 0,
        step_no: 2,
        prev_model: 'first-model',
        curr_model: 'first-model',
        prev_effort: 'low',
        curr_effort: 'low',
      });
      const resolvers = requests[0]?.policy?.resolvers;
      const resolved = typeof resolvers === 'function' ? resolvers() : resolvers;
      expect(resolved?.slice(0, 4).map((resolver) => resolver.id)).toEqual([
        'tool-select',
        'agent-media-tools',
        'structure',
        'agent-media',
      ]);

      localLoop.update({ activeToolNames: [], systemPrompt: 'loop-default-system' });
      const raw = coreLoop.baseRequester;
      if (raw === undefined || !('with' in raw)) throw new Error('Expected a full raw requester');
      const observations: AgentRequestObservation[] = [];
      const startObservation = internals.observer.start.bind(internals.observer);
      vi.spyOn(internals.observer, 'start').mockImplementation((request) => {
        const observation = startObservation(request);
        observations.push(observation);
        return observation;
      });
      const observedAttempts: [LlmRequest, readonly LlmRecoveryRecord[]][] = [];
      const attemptOrder: string[] = [];
      const recordAttempt = captureAttempt;
      vi.spyOn(internals.observer, 'recordAttempt').mockImplementation((observation, request, appliedRecoveries) => {
        requests.push(request);
        attemptOrder.push('observer');
        observedAttempts.push([request, appliedRecoveries]);
        recordAttempt(observation, request, appliedRecoveries);
      });
      expect(contentsOf(coreLoop.requester)).toEqual({});
      expect(coreLoop.requester.request({
        content: { messages: [createUserMessage('preview')] },
        profile: { systemPrompt: 'preview-system', tools: [] },
      }).profile?.systemPrompt).toBe('preview-system');

      const events: LlmRunEvent[][] = [[], []];
      const outcomes: LlmOutcome[] = [];
      const loopResolver = { id: 'loop-policy', resolve: async (request: LlmRequest) => request };
      const restResolver = { id: 'rest-policy', resolve: async (request: LlmRequest) => request };
      const derivedRetryable = () => false;
      const restRetryable = () => false;
      const loopRecovery: LlmRecovery = {
        propose: ({ error, appliedRecoveries }) => {
          if (!error.message.includes('recover comparison') || appliedRecoveries.some((recovery) => recovery.strategy === 'loop-policy')) {
            return undefined;
          }
          return {
            strategy: 'loop-policy',
            action: 'append-message',
            rewrite: (request) => ({
              ...request,
              content: {
                ...request.content,
                messages: [...request.content.messages, createUserMessage('recovered-message')],
              },
            }),
          };
        },
      };
      const derivedPolicy: LlmPolicy = {
        retry: { maxAttemptsPerStep: 3 },
        recoveries: [loopRecovery],
        resolvers: [loopResolver],
        retryables: [derivedRetryable],
      };
      const restPolicy: LlmPolicy = {
        retry: { infiniteRetry: false },
        resolvers: [restResolver],
        retryables: [restRetryable],
      };
      const derivedMessages = [
        ...requests[2]!.content.messages,
        createUserMessage('derived-message'),
      ];
      const derivedTools = [...(requests[2]?.profile?.tools ?? [])];
      const turnAttributes = { kind: 'turn_comparison', turnId: 90, step: 1 } as const;
      const derived = coreLoop.requester.with({
        model: { sampling: { temperature: 0.5 } },
        content: { messages: derivedMessages, usedTokens: 456 },
        profile: { systemPrompt: 'turn-system', tools: derivedTools },
        policy: derivedPolicy,
        attributes: turnAttributes,
      });
      expect(contentsOf(derived).model?.sampling).toMatchObject({ temperature: 0.5 });
      const derivedRest = { policy: restPolicy };
      expect(derived.request({}).profile?.systemPrompt).toBe('turn-system');
      const preview = derived.request({ ...derivedRest, profile: { systemPrompt: 'rest-system' } });
      expect(preview.content).toMatchObject({ messages: derivedMessages, usedTokens: 456 });
      expect(preview.profile).toEqual({ systemPrompt: 'rest-system', tools: derivedTools });

      const directRest = {
        model: { sampling: { temperature: 0.5 } },
        content: { messages: derivedMessages, usedTokens: 456 },
        profile: { systemPrompt: 'turn-system', tools: derivedTools },
        attributes: turnAttributes,
        policy: {
          retry: { ...derivedPolicy.retry, ...restPolicy.retry },
          recoveries: [loopRecovery],
          resolvers: [loopResolver, restResolver],
          retryables: [derivedRetryable, restRetryable],
        },
      };
      const callerAttempts: [LlmRequest, readonly LlmRecoveryRecord[]][][] = [[], []];
      const callerRecoverySnapshots: (readonly LlmRecoveryRecord[])[][] = [[], []];
      const runs = [
        () => coreLoop.requester.generate(directRest, {
          signal: new AbortController().signal,
          onAttempt: (request, { appliedRecoveries }) => {
            attemptOrder.push('caller');
            callerAttempts[0]?.push([request, appliedRecoveries]);
            callerRecoverySnapshots[0]?.push([...appliedRecoveries]);
          },
          onEvent: (event) => events[0]?.push(event),
        }),
        () => derived.generate(derivedRest, {
          signal: new AbortController().signal,
          onAttempt: (request, { appliedRecoveries }) => {
            attemptOrder.push('caller');
            callerAttempts[1]?.push([request, appliedRecoveries]);
            callerRecoverySnapshots[1]?.push([...appliedRecoveries]);
          },
          onEvent: (event) => events[1]?.push(event),
        }),
      ];
      for (const run of runs) {
        internals.requesterExecution.recoveries.clear();
        outcomes.push(await run());
      }

      const outcomeValue = (outcome: LlmOutcome) => {
        const { timing: _timing, ...value } = outcome;
        return value;
      };
      expect(outcomeValue(outcomes[1]!)).toEqual(outcomeValue(outcomes[0]!));
      const eventValues = events.map((list) => list.map((event) => {
        if (event.type === 'llm.delta.timing') return { type: event.type };
        return event.type === 'llm.ended'
          ? { ...event, outcome: outcomeValue(event.outcome) }
          : event;
      }));
      expect(eventValues[1]).toEqual(eventValues[0]);
      expect(attemptOrder).toEqual([
        'observer', 'caller', 'observer', 'caller',
        'observer', 'caller', 'observer', 'caller',
      ]);
      expect(callerRecoverySnapshots).toEqual([
        [[], [{ strategy: 'loop-policy', action: 'append-message' }]],
        [[], [{ strategy: 'loop-policy', action: 'append-message' }]],
      ]);
      for (const [index, [request, appliedRecoveries]] of callerAttempts.flat().entries()) {
        expect(observedAttempts[index]?.[0]).toBe(request);
        expect(observedAttempts[index]?.[1]).toBe(appliedRecoveries);
        expect(requests[index + 3]).toBe(request);
      }
      expect(requests).toHaveLength(7);
      expect(localModel.requests()).toHaveLength(7);
      for (const offset of [0, 1]) {
        expect(localModel.request(5 + offset).body).toEqual(localModel.request(3 + offset).body);
      }
      expect(requests[3]?.content).toMatchObject({ messages: derivedMessages, usedTokens: 456 });
      expect(requests[3]?.profile).toEqual({ systemPrompt: 'turn-system', tools: derivedTools });
      expect(requests[4]?.content).toMatchObject({
        messages: [...derivedMessages, createUserMessage('recovered-message')],
        usedTokens: 456,
      });
      expect(requests[5]?.protocol).toMatchObject(requests[3]!.protocol);
      expect(requests[6]?.protocol).toMatchObject(requests[4]!.protocol);
      const endpointValues = requests.slice(3).map((request) => ({
        baseUrl: request.endpoint?.baseUrl,
        defaultBaseUrl: request.endpoint?.defaultBaseUrl,
        headers: request.endpoint?.headers,
        files: request.endpoint?.files,
        hasCredentials: request.endpoint?.credentials !== undefined,
        hasClientFactory: request.endpoint?.clientFactory !== undefined,
        hasFetch: request.endpoint?.fetch !== undefined,
      }));
      expect(endpointValues[2]).toEqual(endpointValues[0]);
      expect(endpointValues[3]).toEqual(endpointValues[1]);
      expect(requests[5]?.model).toMatchObject(requests[3]!.model);
      expect(requests[6]?.model).toMatchObject(requests[4]!.model);
      expect(requests[5]?.content).toMatchObject(requests[3]!.content);
      expect(requests[6]?.content).toMatchObject(requests[4]!.content);
      expect(requests[5]?.profile).toEqual(requests[3]!.profile);
      expect(requests[6]?.profile).toEqual(requests[4]!.profile);
      const resolverIds = requests.slice(3).map((request) => {
        const resolvers = request.policy?.resolvers;
        return (typeof resolvers === 'function' ? resolvers() : resolvers)?.map((resolver) => resolver.id);
      });
      expect(resolverIds).toEqual(Array.from({ length: 4 }, () => [
        'tool-select', 'agent-media-tools', 'structure', 'agent-media', 'agent-request-metadata', 'managed-instructions', 'loop-policy', 'rest-policy',
      ]));
      for (const request of requests.slice(3)) {
        const recoveries = request.policy?.recoveries;
        const resolvedRecoveries = typeof recoveries === 'function' ? recoveries() : recoveries;
        expect(resolvedRecoveries).toHaveLength(4);
        expect(resolvedRecoveries?.[3]).toBe(loopRecovery);
        const retryables = request.policy?.retryables;
        expect(typeof retryables === 'function' ? retryables() : retryables).toEqual([
          derivedRetryable,
          restRetryable,
        ]);
        expect(request.policy?.retry).toEqual({ maxAttemptsPerStep: 3, infiniteRetry: false });
      }
      const observed = observations.map((observation) => ({
        source: observation.source,
        context: {
          model: observation.context.model,
          modelAlias: observation.context.modelAlias,
          thinkingEffort: observation.context.thinkingEffort,
          systemPrompt: observation.context.systemPrompt,
          tools: observation.context.tools,
          messages: observation.context.messages,
          contextRevision: observation.context.contextRevision,
          source: observation.context.source,
          logFields: observation.context.logFields,
        },
        recorded: observation.recorded,
        media: observation.media,
      }));
      expect(observed).toHaveLength(2);
      expect(observed[1]).toEqual(observed[0]);
      expect(observed[0]?.source).toEqual({ type: 'operation', turnId: 90, requestKind: 'turn_comparison' });

      localModel.expectCacheBreak('operation comparison replaces system prompt', { at: 'header' });
      const operationRequestStart = requests.length;
      const operationSource = {
        type: 'operation',
        turnId: 90,
        requestKind: 'operation_comparison',
      } as const;
      const registryRequest = vi.spyOn(local.get(IProviderCatalogService), 'createRequester');
      expect(registryRequest).toHaveBeenCalledTimes(0);
      expect(localLoop.requester).toBe(coreLoop.requester);
      const operationPart = {
        model: { maxOutputTokens: localLoop.resolveMaxOutputTokens(512) },
        attributes: { kind: 'operation_comparison', turnId: 90, promptCacheProbe: 'compaction' } as const,
        policy: { retry: { maxAttemptsPerStep: 1 } },
      };
      const operation = coreLoop.requester.with(operationPart);
      expect(registryRequest).toHaveBeenCalledTimes(0);
      expect(contentsOf(operation).model?.maxOutputTokens).toBe(512);
      const operationMessages = [createUserMessage('operation-derived')];
      const operationDerived = operation.with({
        content: { messages: operationMessages, usedTokens: 457 },
        profile: { systemPrompt: 'operation-system', tools: derivedTools },
        policy: derivedPolicy,
      });
      expect(contentsOf(operation).content).toBeUndefined();
      expect(contentsOf(operationDerived).content).toMatchObject({
        messages: operationMessages,
        usedTokens: 457,
      });
      const operationPreview = operationDerived.request(derivedRest);
      expect(operationPreview.content).toMatchObject({ messages: operationMessages, usedTokens: 457 });
      expect(operationPreview.profile).toEqual({ systemPrompt: 'operation-system', tools: derivedTools });
      expect(operationPreview.model.maxOutputTokens).toBe(512);
      expect(operationPreview.protocol.recoveryKey).toBe(requests[2]?.protocol.recoveryKey);
      expect(operationPreview.endpoint?.baseUrl).toBe('https://second.example.test/v1');
      const liveResolver = { id: 'live-loop-policy', resolve: async (request: LlmRequest) => request };
      const liveRecovery: LlmRecovery = { propose: () => undefined };
      const liveRetryable = () => false;
      const removeLiveResolver = coreLoop.policy.addResolver(liveResolver);
      const removeLiveRecovery = coreLoop.policy.addRecovery(liveRecovery);
      const removeLiveRetryable = coreLoop.policy.addRetryable(liveRetryable);

      attemptOrder.length = 0;
      observedAttempts.length = 0;
      const operationObservationStart = observations.length;
      const operationEvents: LlmRunEvent[][] = [[], []];
      const operationOutcomes: LlmOutcome[] = [];
      const operationAttempts: [LlmRequest, readonly LlmRecoveryRecord[]][][] = [[], []];
      const operationRecoverySnapshots: (readonly LlmRecoveryRecord[])[][] = [[], []];
      const operationUsage: unknown[][] = [[], []];
      const operationDirectRest = {
        ...operationPart,
        content: { messages: operationMessages, usedTokens: 457 },
        profile: { systemPrompt: 'operation-system', tools: derivedTools },
        policy: {
          retry: { ...derivedPolicy.retry, ...restPolicy.retry },
          recoveries: [loopRecovery],
          resolvers: [loopResolver, restResolver],
          retryables: [derivedRetryable, restRetryable],
        },
      };
      const operationRuns = [
        async () => {
          const before = local.allEvents.length;
          const outcome = await coreLoop.requester.generate(operationDirectRest, {
            signal: new AbortController().signal,
            onAttempt: (request, { appliedRecoveries }) => {
              attemptOrder.push('caller');
              operationAttempts[0]?.push([request, appliedRecoveries]);
              operationRecoverySnapshots[0]?.push([...appliedRecoveries]);
            },
            onEvent: (event) => operationEvents[0]?.push(event),
          });
          operationUsage[0] = local.allEvents.slice(before).flatMap((event) => {
            if (event.type !== '[wire]' || event.event !== 'usage.record') return [];
            const args = event.args as { model: unknown; usage: unknown; usageScope: unknown };
            return [{ model: args.model, usage: args.usage, usageScope: args.usageScope }];
          });
          return outcome;
        },
        async () => {
          const before = local.allEvents.length;
          const outcome = await operationDerived.generate(derivedRest, {
            signal: new AbortController().signal,
            onAttempt: (request, { appliedRecoveries }) => {
              attemptOrder.push('caller');
              operationAttempts[1]?.push([request, appliedRecoveries]);
              operationRecoverySnapshots[1]?.push([...appliedRecoveries]);
            },
            onEvent: (event) => operationEvents[1]?.push(event),
          });
          operationUsage[1] = local.allEvents.slice(before).flatMap((event) => {
            if (event.type !== '[wire]' || event.event !== 'usage.record') return [];
            const args = event.args as { model: unknown; usage: unknown; usageScope: unknown };
            return [{ model: args.model, usage: args.usage, usageScope: args.usageScope }];
          });
          return outcome;
        },
      ];
      for (const run of operationRuns) {
        internals.requesterExecution.recoveries.clear();
        operationOutcomes.push(await run());
      }
      expect(registryRequest).toHaveBeenCalledTimes(0);
      registryRequest.mockRestore();
      expect(outcomeValue(operationOutcomes[1]!)).toEqual(outcomeValue(operationOutcomes[0]!));
      const operationEventValues = operationEvents.map((list) => list.map((event) => {
        if (event.type === 'llm.delta.timing') return { type: event.type };
        return event.type === 'llm.ended'
          ? { ...event, outcome: outcomeValue(event.outcome) }
          : event;
      }));
      expect(operationEventValues[1]).toEqual(operationEventValues[0]);
      expect(operationOutcomes.map((outcome) => outcome.requestId)).toEqual(['comparison', 'comparison']);
      expect(operationUsage[1]).toEqual(operationUsage[0]);
      expect(operationUsage[0]).toEqual([
        expect.objectContaining({ usageScope: 'session' }),
      ]);
      expect(attemptOrder).toEqual([
        'observer', 'caller', 'observer', 'caller',
        'observer', 'caller', 'observer', 'caller',
      ]);
      for (const [index, [request, appliedRecoveries]] of operationAttempts.flat().entries()) {
        expect(observedAttempts[index]?.[0]).toBe(request);
        expect(observedAttempts[index]?.[1]).toBe(appliedRecoveries);
        expect(requests[index + operationRequestStart]).toBe(request);
      }
      expect(operationRecoverySnapshots).toEqual([
        [[], [{ strategy: 'loop-policy', action: 'append-message' }]],
        [[], [{ strategy: 'loop-policy', action: 'append-message' }]],
      ]);
      expect(requests).toHaveLength(operationRequestStart + 4);
      expect(localModel.requests()).toHaveLength(operationRequestStart + 4);
      for (const offset of [0, 1]) {
        expect(localModel.request(operationRequestStart + offset + 2).body).toEqual(
          localModel.request(operationRequestStart + offset).body,
        );
        const legacyRequest = requests[operationRequestStart + offset]!;
        const currentRequest = requests[operationRequestStart + offset + 2]!;
        expect(currentRequest.protocol.recoveryKey).toBe(legacyRequest.protocol.recoveryKey);
        const protocolOptions = (request: LlmRequest) => Object.fromEntries(
          Object.entries(request.protocol.options ?? {}).filter(([, value]) => typeof value !== 'function'),
        );
        expect(protocolOptions(currentRequest)).toEqual(protocolOptions(legacyRequest));
        const endpointValue = (request: LlmRequest) => ({
          baseUrl: request.endpoint?.baseUrl,
          defaultBaseUrl: request.endpoint?.defaultBaseUrl,
          headers: request.endpoint?.headers,
          files: request.endpoint?.files,
          hasCredentials: request.endpoint?.credentials !== undefined,
          hasClientFactory: request.endpoint?.clientFactory !== undefined,
          hasFetch: request.endpoint?.fetch !== undefined,
        });
        expect(endpointValue(currentRequest)).toEqual(endpointValue(legacyRequest));
        expect(currentRequest.model).toMatchObject(legacyRequest.model);
        expect(currentRequest.content).toMatchObject(legacyRequest.content);
        expect(currentRequest.profile).toEqual(legacyRequest.profile);
        expect(currentRequest.model.maxOutputTokens).toBe(512);
      }
      expect(requests[operationRequestStart]?.content).toMatchObject({
        messages: operationMessages,
        usedTokens: 457,
      });
      expect(requests[operationRequestStart + 1]?.content).toMatchObject({
        messages: [...operationMessages, createUserMessage('recovered-message')],
        usedTokens: 457,
      });
      const operationResolverIds = requests.slice(operationRequestStart, operationRequestStart + 4).map((request) => {
        const resolvers = request.policy?.resolvers;
        return (typeof resolvers === 'function' ? resolvers() : resolvers)?.map((resolver) => resolver.id);
      });
      expect(operationResolverIds).toEqual(Array.from({ length: 4 }, () => [
        'tool-select', 'agent-media-tools', 'structure', 'agent-media', 'agent-request-metadata', 'managed-instructions',
        'live-loop-policy', 'loop-policy', 'rest-policy',
      ]));
      for (const request of requests.slice(operationRequestStart, operationRequestStart + 4)) {
        const recoveries = request.policy?.recoveries;
        const resolvedRecoveries = typeof recoveries === 'function' ? recoveries() : recoveries;
        expect(resolvedRecoveries?.[3]).toBe(liveRecovery);
        expect(resolvedRecoveries?.[4]).toBe(loopRecovery);
        const retryables = request.policy?.retryables;
        expect(typeof retryables === 'function' ? retryables() : retryables).toEqual([
          liveRetryable,
          derivedRetryable,
          restRetryable,
        ]);
      }
      const operationObserved = observations.slice(operationObservationStart, operationObservationStart + 2).map((observation) => ({
        source: observation.source,
        context: {
          model: observation.context.model,
          modelAlias: observation.context.modelAlias,
          thinkingEffort: observation.context.thinkingEffort,
          systemPrompt: observation.context.systemPrompt,
          tools: observation.context.tools,
          messages: observation.context.messages,
          contextRevision: observation.context.contextRevision,
          promptCacheProbe: observation.context.promptCacheProbe,
          source: observation.context.source,
          logFields: observation.context.logFields,
        },
        recorded: observation.recorded,
        media: observation.media,
      }));
      expect(operationObserved[1]).toEqual(operationObserved[0]);
      expect(operationObserved[0]?.context).toMatchObject({
        promptCacheProbe: 'compaction',
        source: operationSource,
      });
      removeLiveResolver();
      removeLiveRecovery();
      removeLiveRetryable();

      const currentDefault = coreLoop.requester.with({
        attributes: { kind: 'operation_default' },
        policy: { retry: { maxAttemptsPerStep: 1 } },
      });
      const defaultRest = {
        content: { messages: [createUserMessage('default-operation')] },
        profile: {},
      };
      localModel.expectCacheBreak('default operation restores loop system prompt', { at: 'header' });
      const defaultOutcomes = [
        await coreLoop.requester.generate({ ...defaultRest, attributes: { kind: 'operation_default' }, policy: { retry: { maxAttemptsPerStep: 1 } } }, { signal: new AbortController().signal }),
        await currentDefault.generate(defaultRest, { signal: new AbortController().signal }),
      ];
      expect(defaultOutcomes.map((outcome) => outcome.type)).toEqual(['done', 'done']);
      const defaultRequests = requests.slice(operationRequestStart + 4);
      expect(defaultRequests).toHaveLength(2);
      expect(localModel.request(operationRequestStart + 5).body).toEqual(
        localModel.request(operationRequestStart + 4).body,
      );
      expect(defaultRequests[1]?.profile).toEqual(defaultRequests[0]?.profile);
      expect(defaultRequests[1]?.content).toEqual(defaultRequests[0]?.content);
      expect(defaultRequests[0]?.policy?.retry).toEqual({ maxAttemptsPerStep: 1, infiniteRetry: false });
      expect(defaultRequests[1]?.policy?.retry).toEqual({ maxAttemptsPerStep: 1, infiniteRetry: false });

      const currentError = coreLoop.requester.with({
        attributes: { kind: 'operation_error' },
        policy: { retry: { maxAttemptsPerStep: 1 } },
      });
      const errorRest = { content: { messages: [createUserMessage('operation-error')] } };
      const errorOutcomes = [
        await coreLoop.requester.generate({ ...errorRest, attributes: { kind: 'operation_error' }, policy: { retry: { maxAttemptsPerStep: 1 } } }, { signal: new AbortController().signal }),
        await currentError.generate(errorRest, { signal: new AbortController().signal }),
      ];
      const errorValue = (outcome: LlmOutcome) => outcome.type === 'failed'
        ? { type: outcome.type, error: outcome.error, requestId: outcome.requestId }
        : outcome;
      expect(errorOutcomes.map(errorValue)).toEqual([
        { type: 'failed', error: expect.objectContaining({ message: 'operation comparison failure' }) },
        { type: 'failed', error: expect.objectContaining({ message: 'operation comparison failure' }) },
      ]);
      expect(errorValue(errorOutcomes[1]!)).toEqual(errorValue(errorOutcomes[0]!));
      expect(requests).toHaveLength(operationRequestStart + 8);

      const cancelReason = new Error('cancel operation comparison');
      const cancelControllers = [new AbortController(), new AbortController()];
      const currentCancelled = coreLoop.requester.with({
        attributes: { kind: 'operation_default' },
        policy: { retry: { maxAttemptsPerStep: 1 } },
      });
      cancelControllers.forEach((controller) => controller.abort(cancelReason));
      const cancelledOutcomes = [
        await coreLoop.requester.generate({ ...defaultRest, attributes: { kind: 'operation_default' }, policy: { retry: { maxAttemptsPerStep: 1 } } }, { signal: cancelControllers[0]!.signal }),
        await currentCancelled.generate(defaultRest, { signal: cancelControllers[1]!.signal }),
      ];
      expect(cancelledOutcomes).toEqual([
        { type: 'aborted', message: null, usage: undefined },
        { type: 'aborted', message: null, usage: undefined },
      ]);
      expect(cancelledOutcomes[1]).toEqual(cancelledOutcomes[0]);
      expect(requests).toHaveLength(operationRequestStart + 8);
      const settledRequestCount = requests.length;

      const frozenBase = coreLoop.baseRequester;
      local.skipResumeCheck('the test removes the provider of the current model, so neither agent can send a request after it');
      await local.get(IConfigService).replace('providers', { kimi: firstProvider });
      local.get(IProviderCatalogService).resync();
      expect(coreLoop.baseRequester).not.toBe(frozenBase);
      expect(coreLoop.baseRequester).toHaveProperty('with');
      const invalidProviderMessage = 'Provider "other" referenced by model "second-model" is not configured.';
      expect(() => coreLoop.requester.request({})).toThrow(invalidProviderMessage);
      await expect(coreLoop.requester.generate({}, { signal: new AbortController().signal })).rejects.toMatchObject({
        message: expect.stringContaining(invalidProviderMessage),
      });

      await local.rpc.prompt({ input: [{ type: 'text', text: 'must fail explicitly' }] });
      await local.untilTurnEnd();
      const failure = await localLoop.settled();
      expect(failure?.type).toBe('failed');
      if (failure?.type !== 'failed') throw new Error('Expected the next turn to fail');
      expect(failure.error).toMatchObject({
        message: expect.stringContaining(invalidProviderMessage),
      });
      expect(requests).toHaveLength(settledRequestCount);
    } finally {
      await local.dispose();
    }
  });

  it('persists a turn.ended wire record with the end reason and duration', async () => {
    profile.update({ activeToolNames: [] });

    model().script(say('done'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Hello' }] });
    await ctx.untilTurnEnd();

    const record = (await ctx.persistedWireRecords()).find((entry) => entry.type === 'turn.ended');
    expect(record).toMatchObject({ turnId: 0, reason: 'completed' });
    expect(record?.['durationMs']).toEqual(expect.any(Number));
    expect(record?.['time']).toEqual(expect.any(Number));
  });

  it.each([
    { name: 'a completed step', script: () => [say('done')], requestId: undefined },
    { name: 'a step whose request failed', script: () => [httpError(400, { requestId: 'req_example_failed' })], requestId: 'req_example_failed' },
    { name: 'a step retried after a failed attempt', script: () => [httpError(500, { requestId: 'req_example_retried' }), say('done')], requestId: undefined },
  ])('writes on step.end the model and request id that turn.ended attributes to $name', async ({ script, requestId }) => {
    profile.update({ activeToolNames: [] });

    model().script(...script());
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Hello' }] });
    await ctx.untilTurnEnd();

    const records = await ctx.persistedWireRecords();
    const stepEnd = records
      .filter((record) => record.type === 'context.append_loop_event')
      .map((record) => record['event'] as LoopRecordedEvent)
      .find((event) => event.type === 'step.end');
    const modelSteps = records.find((record) => record.type === 'turn.ended')?.['modelSteps'] as TurnEndedPayload['modelSteps'];
    expect(modelSteps).toEqual([expect.objectContaining({ step: 1, role: 'step', provider: 'openai', model: 'mock-model', requestId })]);
    expect(stepEnd).toMatchObject({ step: 1, provider: 'openai', model: 'mock-model' });
    expect(stepEnd?.type === 'step.end' ? stepEnd.requestId : undefined).toBe(requestId);
  });

  it('restores the engine turn clock from the machine journal on resume', async () => {
    profile.update({ activeToolNames: [] });
    model().script(say('first answer'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'first prompt' }] });
    await ctx.untilTurnEnd();

    const records = await ctx.persistedWireRecords();
    expect(records.some((record) => record.type === 'turn.ended')).toBe(true);

    const resumed = createTestAgent(
      { model: model() },
      wireRecordPersistenceServices(new InMemoryWireRecordPersistence(records)),
    );
    try {
      await resumed.restorePersisted();
      const turnIds: number[] = [];
      const subscription = onProjected(resumed, 'turn.started', (event) => turnIds.push(event.turnId));
      model().script(say('second answer'));
      await resumed.rpc.prompt({ input: [{ type: 'text', text: 'second prompt' }] });
      await resumed.untilTurnEnd();
      subscription.dispose();

      expect(turnIds).toEqual([1]);
      const persisted = await resumed.persistedWireRecords();
      expect(
        persisted
          .filter((record) => record.type === 'turn.ended')
          .map((record) => record['turnId']),
      ).toEqual([0, 1]);
    } finally {
      await resumed.dispose();
    }
  });

  it('fails the turn after a filtered step completes', async () => {
    const coreEnds: LoopEmitted[] = [];
    const subscription = ctx.get(IEventBus).subscribe(CoreLoopEvent, (envelope) => {
      if ((envelope.event.type === 'step.ended') || envelope.event.type === 'turn.ended') {
        coreEnds.push(envelope.event);
      }
    });
    model().script(finishWith('filtered', say('blocked')));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Hello' }] });

    expect(await ctx.untilTurnEnd()).toMatchInlineSnapshot(`
      [emit] agent.status.updated        { "time": "<time>", "agentId": "main", "model": "mock-model", "thinkingEffort": "off", "maxContextTokens": 1000000 }
      [emit] prompt.submitted            { "time": "<time>", "agentId": "main", "promptId": "<msg-1>", "userMessageId": "<msg-1>", "status": "running", "content": [ { "type": "text", "text": "Hello" } ], "origin": { "kind": "user" }, "createdAt": "<time>" }
      [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "prompt.submitted", "message": { "role": "user", "content": [ { "type": "text", "text": "Hello" } ], "attributes": { "promptId": "<msg-1>", "origin": { "kind": "user" }, "createdAt": "<time>", "userMessageId": "<msg-1>" } } } }
      [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "turn.started", "turnId": 0, "trigger": "normal", "message": { "role": "user", "content": [ { "type": "text", "text": "Hello" } ], "attributes": { "promptId": "<msg-1>", "origin": { "kind": "user" }, "createdAt": "<time>", "userMessageId": "<msg-1>" } }, "origin": { "kind": "user" }, "promptId": "<msg-1>", "promptIds": [ "<msg-1>" ] } }
      [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "message.appended", "turnId": 0, "source": "normal", "promptId": "<msg-1>", "message": { "role": "user", "content": [ { "type": "text", "text": "Hello" } ], "attributes": { "promptId": "<msg-1>", "origin": { "kind": "user" }, "createdAt": "<time>", "userMessageId": "<msg-1>" } } } }
      [emit] context.spliced             { "time": "<time>", "agentId": "main", "start": 0, "deleteCount": 0, "messages": [ { "role": "user", "content": [ { "type": "text", "text": "Hello" } ], "id": "<msg-1>", "origin": { "kind": "user" } } ] }
      [wire] turn.prompt                 { "agentId": "main", "input": [ { "type": "text", "text": "Hello" } ], "origin": { "kind": "user" }, "promptId": "<msg-1>", "turnId": 0, "trigger": "normal", "time": "<time>" }
      [wire] context.append_message      { "agentId": "main", "message": { "role": "user", "content": [ { "type": "text", "text": "Hello" } ], "toolCalls": [], "id": "<msg-1>", "origin": { "kind": "user" } }, "time": "<time>" }
      [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "step.started", "turnId": 0, "step": 1, "stepId": "<uuid-1>" } }
      [emit] prompt.started              { "time": "<time>", "agentId": "main", "promptId": "<msg-1>" }
      [wire] plugin.session_start        { "agentId": "main", "content": null, "time": "<time>" }
      [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "tools.settled", "tools": [ "Agent", "AgentSwarm", "AskUserQuestion", "Bash", "CreateGoal", "CronCreate", "CronDelete", "CronList", "Edit", "ExitPlanMode", "FetchURL", "GetGoal", "Glob", "Grep", "Read", "ReadMediaFile", "select_tools", "SetGoalBudget", "Skill", "TaskList", "TaskOutput", "TaskStop", "TodoList", "UpdateGoal", "Write" ] } }
      [wire] tools.settled               { "agentId": "main", "tools": [ "Agent", "AgentSwarm", "AskUserQuestion", "Bash", "CreateGoal", "CronCreate", "CronDelete", "CronList", "Edit", "ExitPlanMode", "FetchURL", "GetGoal", "Glob", "Grep", "Read", "ReadMediaFile", "select_tools", "SetGoalBudget", "Skill", "TaskList", "TaskOutput", "TaskStop", "TodoList", "UpdateGoal", "Write" ], "time": "<time>" }
      [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.started", "provider": "openai", "model": "mock-model", "thinkingEffort": "off", "systemPromptHash": "ec9c34379c88babbc468ef2f3e0e08cd2f422c8c4a910664fb8bb394d703a575", "toolsHash": "<tools-hash>", "messageCount": 1, "turnId": 0, "step": 1 } }
      [wire] context.append_loop_event   { "agentId": "main", "event": { "type": "step.begin", "uuid": "<uuid-1>", "turnId": "0", "step": 1 }, "time": "<time>" }
      [wire] tool_select.initialized     { "agentId": "main", "tools": [ "Agent", "AgentSwarm", "AskUserQuestion", "Bash", "CreateGoal", "CronCreate", "CronDelete", "CronList", "Edit", "ExitPlanMode", "FetchURL", "GetGoal", "Glob", "Grep", "Read", "ReadMediaFile", "select_tools", "SetGoalBudget", "Skill", "TaskList", "TaskOutput", "TaskStop", "TodoList", "UpdateGoal", "Write" ], "time": "<time>" }
      [wire] llm.tools_snapshot          { "agentId": "main", "hash": "<tools-hash>", "tools": [ "Agent", "AgentSwarm", "AskUserQuestion", "Bash", "CreateGoal", "CronCreate", "CronDelete", "CronList", "Edit", "ExitPlanMode", "FetchURL", "GetGoal", "Glob", "Grep", "Read", "SetGoalBudget", "Skill", "TaskList", "TaskOutput", "TaskStop", "TodoList", "UpdateGoal", "Write" ], "time": "<time>" }
      [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.requested", "provider": "openai", "model": "mock-model", "thinkingEffort": "off", "systemPromptHash": "ec9c34379c88babbc468ef2f3e0e08cd2f422c8c4a910664fb8bb394d703a575", "toolsHash": "<tools-hash>", "messageCount": 1, "kind": "loop", "modelAlias": "mock-model", "turnStep": "0.1", "attempt": "1", "turnId": 0, "step": 1 } }
      [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.response_header", "headers": { "cache-control": "no-cache", "content-type": "text/event-stream" }, "turnId": 0, "step": 1 } }
      [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.message_id", "messageId": "testkit-0", "turnId": 0, "step": 1 } }
      [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.part", "part": { "type": "text", "text": "blocked" }, "block": 0, "turnId": 0, "step": 1 } }
      [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.usage", "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>", "raw": { "prompt_tokens": "<tokens>", "completion_tokens": "<tokens>", "total_tokens": "<tokens>", "cached_tokens": "<tokens>", "prompt_tokens_details": { "cached_tokens": "<tokens>" } } }, "turnId": 0, "step": 1 } }
      [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.finish", "finish": { "finishReason": "filtered", "rawFinishReason": "content_filter" }, "turnId": 0, "step": 1 } }
      [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.timing", "turnId": 0, "step": 1 } }
      [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "llm.ended", "turnId": 0, "step": 1, "outcome": { "type": "done", "message": { "role": "assistant", "content": [ { "type": "text", "text": "blocked" } ], "toolCalls": [], "attributes": { "source": "llm", "model": { "provider": "openai", "model": "mock-model" }, "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" }, "headers": { "cache-control": "no-cache", "content-type": "text/event-stream" }, "finish": { "finishReason": "filtered", "rawFinishReason": "content_filter" }, "messageId": "testkit-0" } }, "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" }, "headers": { "cache-control": "no-cache", "content-type": "text/event-stream" }, "finish": { "finishReason": "filtered", "rawFinishReason": "content_filter" }, "messageId": "testkit-0", "timing": {} } } }
      [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "message.appended", "turnId": 0, "step": 1, "source": "llm", "message": { "role": "assistant", "content": [ { "type": "text", "text": "blocked" } ], "toolCalls": [], "attributes": { "source": "llm", "model": { "provider": "openai", "model": "mock-model" }, "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" }, "headers": { "cache-control": "no-cache", "content-type": "text/event-stream" }, "finish": { "finishReason": "filtered", "rawFinishReason": "content_filter" }, "messageId": "testkit-0" } } } }
      [emit] context.spliced             { "time": "<time>", "agentId": "main", "start": 1, "deleteCount": 0, "messages": [ { "role": "assistant", "content": [ { "type": "text", "text": "blocked" } ], "toolCalls": [], "providerMessageId": "testkit-0", "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" } } ] }
      [wire] context.append_loop_event   { "agentId": "main", "event": { "type": "content.part", "uuid": "<uuid-2>", "turnId": "0", "step": 1, "stepUuid": "<uuid-1>", "block": 0, "part": { "type": "text", "text": "blocked" }, "startedAt": "<time>" }, "time": "<time>" }
      [wire] usage.record                { "agentId": "main", "model": "mock-model", "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" }, "usageScope": "turn", "time": "<time>" }
      [emit] agent.status.updated        { "time": "<time>", "agentId": "main", "usage": { "byModel": { "mock-model": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" } }, "total": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" }, "currentTurn": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" } } }
      [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "step.ended", "turnId": 0, "step": 1, "outcome": { "type": "done" }, "timing": {}, "llmTiming": {} } }
      [wire] context.append_loop_event   { "agentId": "main", "event": { "type": "step.end", "uuid": "<uuid-1>", "turnId": "0", "step": 1, "finishReason": "filtered", "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" }, "messageId": "testkit-0", "providerFinishReason": "filtered", "rawFinishReason": "content_filter", "provider": "openai", "model": "mock-model" }, "time": "<time>" }
      [wire] turn.ended                  { "agentId": "main", "turnId": 0, "reason": "failed", "error": { "code": "provider.filtered", "message": "Provider safety policy blocked the response.", "name": "ProviderFilteredError", "details": { "finishReason": "filtered" }, "retryable": false }, "replyModel": { "provider": "openai", "model": "mock-model" }, "modelSteps": [ { "model": "mock-model", "provider": "openai", "isKfc": false, "step": 1, "role": "step" } ], "continuation": "none", "time": "<time>" }
      [emit] core.loop.event             { "time": "<time>", "agentId": "main", "event": { "type": "turn.ended", "turnId": 0, "outcome": { "type": "failed", "error": { "code": "provider.filtered", "details": { "finishReason": "filtered" }, "retryable": false, "name": "ProviderFilteredError" } }, "promptIds": [ "<msg-1>" ], "stopReason": "filtered", "origin": { "kind": "user" }, "promptId": "<msg-1>", "continuation": "none" }, "committed": { "type": "turn.ended", "time": "<time>", "agentId": "main", "turnId": 0, "reason": "failed", "error": { "code": "provider.filtered", "message": "Provider safety policy blocked the response.", "name": "ProviderFilteredError", "details": { "finishReason": "filtered" }, "retryable": false }, "interruptReason": "filtered", "replyModel": { "provider": "openai", "model": "mock-model" }, "modelSteps": [ { "model": "mock-model", "provider": "openai", "isKfc": false, "step": 1, "role": "step" } ], "continuation": "none" } }
    `);

    const stepCompleted = ctx.allEvents.find(
      (event) =>
        event.type === '[wire]' &&
        event.event === 'context.append_loop_event' &&
        (event.args as { event?: { type?: string } }).event?.type === 'step.end',
    );

    expect((stepCompleted?.args as { event?: { finishReason?: string } }).event).toMatchObject({
      finishReason: 'filtered',
    });
    subscription.dispose();
    expect(coreEnds).toMatchObject([
      { type: 'step.ended', outcome: { type: 'done' } },
      {
        type: 'turn.ended', promptIds: [expect.any(String)],
        outcome: {
          type: 'failed',
          error: {
            code: 'provider.filtered',
            name: 'ProviderFilteredError',
            message: 'Provider safety policy blocked the response.',
            details: { finishReason: 'filtered' },
            retryable: false,
          },
        },
        stopReason: 'filtered',
      },
    ]);
  });

  testWithProvider('keeps step.stopping stop_turn ahead of a provider filtered finish', async ({ agent, model }) => {
    await agent.restorePersisted();
    const agentLoop = agent.get(IAgentLoopService);
    const hook = agentLoop.addLoopHook({
      id: 'stop-filtered',
      point: 'step.stopping',
      onFailure: 'block',
      hook: () => ({ type: 'done', cause: { by: 'stop-filtered', reason: 'stop_turn', message: 'guard_stop' } }),
    });
    model.script(finishWith('filtered', say('partial')));
    try {
      const { turn } = submitTurn(agentLoop, 'Hello');
      await expect(turn.result).resolves.toEqual({
        type: 'completed',
        steps: 1,
        truncated: false,
        stopReason: 'guard_stop',
      });
      await agent.expectResumeMatches();
    } finally {
      hook.dispose();
    }
  });

  testWithProvider('keeps step.stopping hook failures ahead of a provider filtered finish', async ({ agent, model }) => {
    await agent.restorePersisted();
    const agentLoop = agent.get(IAgentLoopService);
    const hookError = new Error('afterStep exploded');
    const hook = agentLoop.addLoopHook({
      id: 'fail-filtered',
      point: 'step.stopping',
      onFailure: 'block',
      hook: () => {
        throw hookError;
      },
    });
    model.script(finishWith('filtered', say('partial')));
    try {
      const { turn } = submitTurn(agentLoop, 'Hello');
      await expect(turn.result).resolves.toEqual({
        type: 'failed',
        steps: 1,
        error: hookError,
      });
      await agent.expectResumeMatches();
    } finally {
      hook.dispose();
    }
  });

  it('marks a completed turn as truncated when the provider stops at max tokens', async () => {
    profile.update({ activeToolNames: [] });
    model().script(finishWith({ raw: 'length' }, say('partial answer')));

    const { turn } = submitTurn(loop, 'Hello');
    expect(turn).toBeDefined();

    await ctx.untilTurnEnd();
    await expect(turn.result).resolves.toEqual({
      type: 'completed',
      steps: 1,
      truncated: true,
    });

    const stepCompleted = wireStepEnds(ctx.allEvents)[0];
    expect(stepCompleted).toMatchObject({
      finishReason: 'max_tokens',
      providerFinishReason: 'truncated',
      rawFinishReason: 'length',
    });
    const turnEnded = wireTurnEnds(ctx.allEvents)[0];
    expect(turnEnded).toMatchObject({ reason: 'completed' });
  });

  it('stops the turn when provider reports tool_calls without any tool call structure', async () => {
    profile.update({ activeToolNames: [] });
    model().script(finishWith('tool_calls', say('done')));

    const { turn } = submitTurn(loop, 'Hello');
    expect(turn).toBeDefined();

    await ctx.untilTurnEnd();
    await expect(turn.result).resolves.toEqual({
      type: 'completed',
      steps: 1,
      truncated: false,
    });

    const stepCompleted = wireStepEnds(ctx.allEvents)[0];
    expect(stepCompleted).toMatchObject({
      finishReason: 'other',
      providerFinishReason: 'tool_calls',
      rawFinishReason: 'tool_calls',
    });
  });

  it('lets a loop error handler recover a non-context loop error by retrying', async () => {
    profile.update({ activeToolNames: [] });
    const workTool: AgentCoreTool = stubNativeTool({
  name: 'Work',
  description: 'Pretend to work.',
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  prepared: { approvalRule: 'Work' },
  execute: async () => ({ output: 'should never run' }),
});
    ctx.get(IAgentToolRegistryService).register(workTool);
    const seenErrors: Array<{ readonly step: number | undefined; readonly message: string }> = [];

    loop.addLoopHook({
      id: 'test-recover-generate-error',
      point: 'step.stopping',
      onFailure: 'block',
      hook: (hookCtx) => {
        if (hookCtx.draft.type !== 'failed') return undefined;
        seenErrors.push({
          step: hookCtx.step,
          message: toErrorMessage(hookCtx.draft.error),
        });
        if (seenErrors.length !== 1) return undefined;
        model().script(say('Recovered.'));
        return { type: 'continue', cause: { by: 'test-recover-generate-error', reason: 'retry' } };
      },
    });

    model().script(httpError(400, { message: 'Unexpected generate call #1' }));
    const reasons = trackStepReasons(ctx);
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Hello' }] });
    await ctx.untilTurnEnd();

    expect(seenErrors).toEqual([
      { step: 1, message: 'Unexpected generate call #1' },
    ]);
    expect(reasons).toEqual(['turn_start', 'turn_start']);
    expect(ctx.allEvents).toContainEqual(
      expect.objectContaining({
        type: '[wire]',
        event: 'turn.ended',
        args: expect.objectContaining({ reason: 'completed' }),
      }),
    );

    profile.update({ activeToolNames: ['Work'] });
    const beforeExecuteError = new Error('beforeExecute blew up');
    const subscription = ctx.get(IAgentToolExecutorService).registerHook({
      starting: () => {
        throw beforeExecuteError;
      },
    });
    model().script(reply(say('working'), call('Work', {}, { id: 'call-work-1', invalid: true })));

    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'use the tool' }] });
    await ctx.untilTurnEnd();
    subscription.dispose();

    expect(seenErrors).toEqual([
      { step: 1, message: 'Unexpected generate call #1' },
      { step: 1, message: 'beforeExecute blew up' },
    ]);
    expect(ctx.allEvents).toContainEqual(
      expect.objectContaining({
        type: '[wire]',
        event: 'turn.ended',
        args: expect.objectContaining({
          reason: 'failed',
          error: expect.objectContaining({ message: 'beforeExecute blew up' }),
        }),
      }),
    );
    await vi.waitFor(() => {
      expect(ctx.allEvents).toContainEqual(
        expect.objectContaining({
          type: '[wire]',
          event: 'context.append_loop_event',
          args: expect.objectContaining({
            event: expect.objectContaining({ type: 'step.end', finishReason: 'error' }),
          }),
        }),
      );
    });
    expect(
      ctx.allEvents.filter(
        (entry) =>
          entry.type === '[wire]' &&
          entry.event === 'context.append_loop_event' &&
          ['tool.call', 'tool.result'].includes(
            (entry.args as { event?: { type?: string } }).event?.type ?? '',
          ),
      ),
    ).toHaveLength(0);
    expect(
      ctx.allEvents.filter(
        (entry) => entry.type === '[rpc]' && ['tool.call.started', 'tool.result'].includes(entry.event),
      ),
    ).toHaveLength(0);
    expect(ctx.contextData().history.some((message) => message.role === 'tool')).toBe(false);
    expect(
      ctx.contextData().history.every((message) => message.role !== 'assistant' || message.toolCalls.length === 0),
    ).toBe(true);
    expect(model().requests()).toHaveLength(3);
  });

  it('reports an untyped LLM error message without an internal-code prefix', async () => {
    profile.update({ activeToolNames: [] });
    const interrupted = collectProjected(ctx, 'turn.step.interrupted');
    model().script(httpError(400, { message: 'Unexpected generate call #1' }));

    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Hello' }] });
    await ctx.untilTurnEnd();

    expect(interrupted).toContainEqual(
      expect.objectContaining({
        reason: 'error',
        message: 'Unexpected generate call #1',
      }),
    );
  });

  it('keeps attempts isolated when a retried request fails mid-stream', async () => {
    const localModel = newModel();
    const local = await openTestAgent({ model: localModel }, {
      initialConfig: { providers: {}, loopControl: { maxAttemptsPerStep: 2 } },
    });
    try {
      const interrupted = collectProjected(local, 'turn.step.interrupted');
      localModel.script(streamError(withUsage({ input: 7, output: 3 }, say('first attempt partial')), { status: 429, message: 'retry', retryAfterMs: 1 }));
      localModel.script(disconnect(withUsage({ input: 11, output: 5 }, say('final attempt partial')), { afterUsage: true }));

      await local.rpc.prompt({ input: [{ type: 'text', text: 'Hello' }] });
      await local.untilTurnEnd();

      expect(localModel.requests()).toHaveLength(2);
      expect(local.contextData().history).toContainEqual({
        role: 'assistant',
        content: [{ type: 'text', text: 'final attempt partial' }],
        providerMessageId: 'testkit-1',
        toolCalls: [],
        usage: { inputOther: 11, output: 5, inputCacheCreation: 0, inputCacheRead: 0 },
      });
      expect(local.contextData().history).not.toContainEqual({
        role: 'assistant',
        content: [{ type: 'text', text: 'first attempt partial' }],
        providerMessageId: 'testkit-0',
        toolCalls: [],
        usage: { inputOther: 7, output: 3, inputCacheCreation: 0, inputCacheRead: 0 },
      });
      expect(interrupted).toContainEqual(
        expect.objectContaining({ reason: 'error', message: 'terminated' }),
      );
      const endedSteps = (await local.persistedWireRecords()).filter((record) =>
        record.type === 'context.append_loop_event' && (record['event'] as { type?: string }).type === 'step.end',
      );
      expect(endedSteps.map((record) => (record['event'] as { usage?: unknown }).usage)).toMatchObject([
        { inputOther: 11, output: 5 },
      ]);
      const begunSteps = (await local.persistedWireRecords()).filter((record) =>
        record.type === 'context.append_loop_event' && (record['event'] as { type?: string }).type === 'step.begin',
      );
      expect(begunSteps).toHaveLength(1);
      expect((begunSteps[0]!['event'] as { uuid: string }).uuid).toBe((endedSteps[0]!['event'] as { uuid: string }).uuid);

      const cancellingModel = newModel();
      const cancelling = await openTestAgent({ model: cancellingModel }, { initialConfig: { providers: {}, loopControl: { maxAttemptsPerStep: 2 } } });
      try {
        await cancelling.restorePersisted();
        let markRetrying!: () => void;
        const retrying = new Promise<void>((resolve) => {
          markRetrying = resolve;
        });
        onProjected(cancelling, 'turn.step.retrying', () => markRetrying());
        cancellingModel.script(streamError(say('cancel partial'), { status: 429, message: 'retry', retryAfterMs: 60_000 }));
        const { turn } = submitTurn(cancelling.get(IAgentLoopService), 'Cancel during backoff');
        await retrying;
        expect(cancelling.get(IAgentLoopService).snapshot().turn?.retry).toMatchObject({ nextAttempt: 2 });
        turn.cancel(new Error('stop during backoff'));
        await expect(turn.result).resolves.toMatchObject({ type: 'cancelled' });
        const partials = cancelling.contextData().history.filter((message) =>
          message.role === 'assistant' && message.content.some((part) => part.type === 'text' && part.text.includes('cancel partial')),
        );
        expect(partials).toHaveLength(1);
      } finally {
        await cancelling.dispose();
      }
    } finally {
      await local.dispose();
    }
  });

  it('resets streamed output for backoff and recovery retries', async () => {
    for (const failure of [
      { status: 429, message: 'retry', retryAfterMs: 1 },
      { status: 400, message: 'text content blocks must be non-empty' },
    ]) {
      const records: TelemetryRecord[] = [];
      const localModel = newModel();
      const local = await openTestAgent({ model: localModel }, {
        initialConfig: { providers: {}, loopControl: { maxAttemptsPerStep: 2 } },
        telemetry: recordingTelemetry(records),
      });
      try {
        const resets = collectProjected(local, 'turn.step.stream_reset');
        localModel.script(streamError({
          ...say('partial before retry'),
          headers: { 'x-request-id': 'req-failed-attempt', 'x-trace-id': 'req-failed-attempt' },
        }, failure));
        localModel.script(say('completed after retry'));
        await local.rpc.prompt({ input: [{ type: 'text', text: 'Hello' }] });
        await local.untilTurnEnd();

        expect(localModel.requests()).toHaveLength(2);
        expect(resets).toContainEqual(
          expect.objectContaining({ turnId: 0, step: 1 }),
        );
        expect(JSON.stringify(local.contextData().history)).not.toContain('partial before retry');
        expect(JSON.stringify(local.contextData().history)).toContain('completed after retry');
        const ended = committedTurnEnds(local.allEvents)[0];
        expect(ended).toMatchObject({ reason: 'completed', requestId: undefined });
        const record = (await local.persistedWireRecords()).find((entry) => entry.type === 'turn.ended');
        expect(record).not.toHaveProperty('requestId');
        const endedTelemetry = records.find((entry) => entry.event === 'turn_ended');
        expect(endedTelemetry?.properties).toMatchObject({ turn_id: 0, reason: 'completed' });
        expect(endedTelemetry?.properties).not.toHaveProperty('request_id');
      } finally {
        await local.dispose();
      }
    }
  });

  it('does not run step recovery for aborted turns', async () => {
    let called = false;
    loop.addLoopHook({
      id: 'test-abort-not-recoverable',
      point: 'step.stopping',
      onFailure: 'block',
      hook: (event) => {
        if (event.draft.type !== 'failed') return undefined;
        called = true;
        return undefined;
      },
    });
    model().script(held('cancelled', reply(say('unreached'))));
    const { turn } = submitTurn(loop, 'go');
    await model().hold('cancelled').reached();
    expect(model().requests()).toHaveLength(1);
    turn.cancel(new Error('stop'));

    const result = await turn.result;

    expect(result.type).toBe('cancelled');
    expect(called).toBe(false);
  });

  testWithProvider('cancels a prompt while its turn is starting and runs the next queued prompt', async ({ agent, model }) => {
    await agent.restorePersisted();
    const agentLoop = agent.get(IAgentLoopService);
    const entered = deferred();
    const release = deferred();
    const firstPrompt = 'Cancel this prompt.';
    const nextPrompt = 'Keep this prompt.';
    const hook = agentLoop.addLoopHook({
      id: 'hold-starting-prompt',
      point: 'turn.starting',
      hook: async (event) => {
        const hit = event.pending.some((item) => item.kind === 'normal' && item.message.content.some((part) => part.type === 'text' && part.text === firstPrompt));
        if (hit) {
          entered.resolve();
          await release.promise;
        }
        return undefined;
      },
    });
    model.script(say('Here is the reply.'));
    try {
      const starting = submitTurn(agentLoop, firstPrompt).turn;
      await entered.promise;
      const queued = submitTurn(agentLoop, nextPrompt).turn;

      expect(starting.cancel()).toBe(true);
      release.resolve();
      await expect(starting.result).resolves.toMatchObject({ type: 'cancelled' });
      const result = await queued.result;

      expect(model.requests('main').map((request) => request.firstUserText)).toEqual([nextPrompt]);
      expect(result).toMatchObject({ type: 'completed' });
      expect(agentLoop.snapshot()).toMatchObject({ hasPendingRequests: false, queue: [] });
      const records = await agent.persistedWireRecords();
      expect(records.filter((record) => record.type === 'turn.prompt').map((record) => record['input'])).toEqual([
        [{ type: 'text', text: nextPrompt }],
      ]);
      expect(records).toContainEqual(expect.objectContaining({ type: 'turn.cancel', target: 'queued', turnId: 0 }));
      await agent.expectResumeMatches();
    } finally {
      release.resolve();
      hook.dispose();
    }
  });

  testWithProvider('cancels a starting prompt when cancelled without a target', async ({ agent, model }) => {
    await agent.restorePersisted();
    const agentLoop = agent.get(IAgentLoopService);
    const entered = deferred();
    const release = deferred();
    const firstPrompt = 'Cancel this prompt.';
    const nextPrompt = 'Keep this prompt.';
    let hookSignal: AbortSignal | undefined;
    const hook = agentLoop.addLoopHook({
      id: 'hold-starting-prompt',
      point: 'turn.starting',
      hook: async (event, signal) => {
        const hit = event.pending.some((item) => item.kind === 'normal' && item.message.content.some((part) => part.type === 'text' && part.text === firstPrompt));
        if (hit) {
          hookSignal = signal;
          entered.resolve();
          await release.promise;
        }
        return undefined;
      },
    });
    model.script(say('Here is the reply.'));
    try {
      const starting = submitPromptTurn(agentLoop, {
        role: 'user',
        content: [{ type: 'text', text: firstPrompt }],
        attributes: { promptId: 'starting-prompt', origin: { kind: 'user' } },
      }).turn;
      await entered.promise;
      const launched = waitForPrompt(agentLoop, 'starting-prompt', 'launched');

      expect(agentLoop.cancel()).toBe(true);
      expect(hookSignal?.aborted).toBe(true);
      release.resolve();
      await expect(launched).resolves.toBeUndefined();
      await expect(starting.result).resolves.toMatchObject({ type: 'cancelled' });
      await expect(waitForPrompt(agentLoop, 'starting-prompt', 'settled')).resolves.toMatchObject({ state: 'cancelled' });

      const next = submitTurn(agentLoop, nextPrompt).turn;
      await expect(next.result).resolves.toMatchObject({ type: 'completed' });
      expect(next.id).toBe(0);
      expect(model.requests('main').map((request) => request.firstUserText)).toEqual([nextPrompt]);
      const prompts = (await agent.persistedWireRecords()).filter((record) => record.type === 'turn.prompt');
      expect(prompts).toHaveLength(1);
      expect(prompts[0]?.['turnId']).toBe(0);
      await agent.expectResumeMatches();
    } finally {
      release.resolve();
      hook.dispose();
    }
  });

  testWithProvider('cancels a prompt waiting in the core inbox when cancelled without a target', async ({ agent, model }) => {
    await agent.restorePersisted();
    const agentLoop = agent.get(IAgentLoopService);
    const firstPrompt = 'Cancel this prompt.';
    const nextPrompt = 'Keep this prompt.';
    const hold = agentLoop.loop.tryAcquireHold('quiescence');
    expect(hold).toBeDefined();
    model.script(say('Here is the reply.'));
    try {
      const queued = submitPromptTurn(agentLoop, {
        role: 'user',
        content: [{ type: 'text', text: firstPrompt }],
        attributes: { promptId: 'queued-first', origin: { kind: 'user' } },
      }).turn;
      const launched = waitForPrompt(agentLoop, 'queued-first', 'launched');
      expect(agentLoop.loop.state.inbox.normal).toHaveLength(1);

      expect(agentLoop.cancel()).toBe(true);
      await expect(launched).resolves.toBeUndefined();
      await expect(queued.result).resolves.toMatchObject({ type: 'cancelled' });
      await expect(waitForPrompt(agentLoop, 'queued-first', 'settled')).resolves.toMatchObject({ state: 'cancelled' });

      const next = submitTurn(agentLoop, nextPrompt).turn;
      hold?.dispose();
      await expect(next.result).resolves.toMatchObject({ type: 'completed' });
      expect(model.requests('main').map((request) => request.firstUserText)).toEqual([nextPrompt]);
      await agent.expectResumeMatches();
    } finally {
      hold?.dispose();
    }
  });

  testWithProvider('cancels a prompt held by a startup hold when cancelled without a target', async ({ agent, model }) => {
    await agent.restorePersisted();
    const agentLoop = agent.get(IAgentLoopService);
    const gate = agentLoop.acquireGate();
    const firstPrompt = 'Cancel this prompt.';
    const nextPrompt = 'Keep this prompt.';
    model.script(say('Here is the reply.'));

    const { id } = agentLoop.submit({
      role: 'user',
      content: [{ type: 'text', text: firstPrompt }],
      attributes: { promptId: 'startup-queued', origin: { kind: 'user' } },
    });
    expect(agentLoop.loop.state.gated).toBe(true);
    expect(agentLoop.cancel()).toBe(true);
    await expect(waitForPrompt(agentLoop, id, 'launched')).resolves.toBeUndefined();
    await expect(waitForPrompt(agentLoop, id, 'settled')).resolves.toMatchObject({ state: 'cancelled' });
    gate?.dispose();

    const next = agentLoop.submit({ role: 'user', content: [{ type: 'text', text: nextPrompt }], attributes: { promptId: 'after-startup', origin: { kind: 'user' } } });
    expect(next).toMatchObject({ id: 'after-startup', acceptedAs: 'turn' });
    await expect(waitForPrompt(agentLoop, 'after-startup', 'settled')).resolves.toMatchObject({ state: 'completed' });
    expect(model.requests('main').map((request) => request.firstUserText)).toEqual([nextPrompt]);
    await agent.expectResumeMatches();
  });

  testWithProvider('withdraws a steer right after it is sent without interrupting the active turn or reaching the next request', async ({ agent, model }) => {
    await agent.restorePersisted();
    const agentLoop = agent.get(IAgentLoopService);
    const metadata = agent.get(ISessionMetadata);
    model.script(held('first', say('Original answer.')), say('Fresh answer.'));
    agentLoop.submit(userPrompt('Original question.', 'active'));
    await model.hold('first').reached();
    const stall = stallSessionMetadataWrites(agent);
    try {
      const steer = agentLoop.notifyClient({
        role: 'user',
        content: [{ type: 'text', text: 'Withdrawn follow-up.' }],
        attributes: { promptId: 'withdrawn', origin: { kind: 'user' } },
      });
      expect(agentLoop.cancel({ promptId: 'withdrawn' })).toBe(true);
      model.hold('first').release();

      await steer;
      await expect(waitForPrompt(agentLoop, 'active', 'settled')).resolves.toMatchObject({ state: 'completed' });
      expect(agentLoop.promptSnapshot('active')?.turnId).toBe(0);
      await expect(waitForPrompt(agentLoop, 'withdrawn', 'settled')).resolves.toMatchObject({ state: 'cancelled' });
      agentLoop.submit(userPrompt('Fresh question.', 'fresh'));
      await expect(waitForPrompt(agentLoop, 'fresh', 'settled')).resolves.toMatchObject({ state: 'completed' });

      expect(model.requests('main')).toHaveLength(2);
      expect(model.requests('main')[1]?.texts('user')).toContain('Fresh question.');
      expect(model.requests('main')[1]?.texts('user')).not.toContain('Withdrawn follow-up.');
      await expect(metadata.read()).resolves.toMatchObject({ lastPrompt: 'Fresh question.' });
    } finally {
      stall.release();
      model.hold('first').release();
    }
  });

  testWithProvider('keeps the consumed prompt as lastPrompt when a queued prompt is withdrawn before it runs', async ({ agent, model }) => {
    await agent.restorePersisted();
    const agentLoop = agent.get(IAgentLoopService);
    const metadata = agent.get(ISessionMetadata);
    model.script(held('first', say('First answer.')));
    agentLoop.submit(userPrompt('First question.', 'first'));
    await model.hold('first').reached();
    const stall = stallSessionMetadataWrites(agent);
    try {
      expect(agentLoop.submit(userPrompt('Withdrawn queued prompt.', 'queued'))).toMatchObject({ acceptedAs: 'queue' });
      expect(agentLoop.cancel({ promptId: 'queued' })).toBe(true);
      stall.release();
      model.hold('first').release();
      await expect(waitForPrompt(agentLoop, 'first', 'settled')).resolves.toMatchObject({ state: 'completed' });
      await expect(waitForPrompt(agentLoop, 'queued', 'settled')).resolves.toMatchObject({ state: 'cancelled' });
      await drainSessionMetadataWrites();

      await expect(metadata.read()).resolves.toMatchObject({ lastPrompt: 'First question.', title: 'First question.' });
      expect(model.requests('main')).toHaveLength(1);
    } finally {
      stall.release();
      model.hold('first').release();
    }
  });

  testWithProvider('keeps the consumed prompt as lastPrompt when a prompt hook blocks the next prompt', async ({ agent, model }) => {
    await agent.restorePersisted();
    const agentLoop = agent.get(IAgentLoopService);
    const metadata = agent.get(ISessionMetadata);
    model.script(say('Allowed answer.'));
    agentLoop.submit(userPrompt('Allowed prompt.', 'allowed'));
    await expect(waitForPrompt(agentLoop, 'allowed', 'settled')).resolves.toMatchObject({ state: 'completed' });
    const gate = agentLoop.addLoopHook({
      id: 'block-the-next-prompt',
      point: 'turn.starting',
      hook: (event) => event.pending.some((item) => item.message.content.some(
        (part) => part.type === 'text' && part.text === 'Blocked prompt.',
      ))
        ? { type: 'blocked' as const, cause: { by: 'prompt' as const, reason: 'blocked' as const } }
        : undefined,
    });
    try {
      agentLoop.submit(userPrompt('Blocked prompt.', 'blocked'));
      await expect(waitForPrompt(agentLoop, 'blocked', 'settled')).resolves.toMatchObject({ state: 'blocked' });
      await drainSessionMetadataWrites();

      await expect(metadata.read()).resolves.toMatchObject({ lastPrompt: 'Allowed prompt.', title: 'Allowed prompt.' });
      expect(model.requests('main')).toHaveLength(1);
    } finally {
      gate.dispose();
    }
  });

  testWithProvider('runs a forced continue turn without a ledger prompt or synthetic prompt events, and still steers queued input into it', async ({ agent, model }) => {
    await agent.restorePersisted();
    const agentLoop = agent.get(IAgentLoopService);
    model.script(say('First answer.'), held('continued', say('Continued answer.')), say('Steered answer.'));
    agentLoop.submit(userPrompt('First question.', 'first'));
    await expect(waitForPrompt(agentLoop, 'first', 'settled')).resolves.toMatchObject({ state: 'completed' });
    const before = agent.allEvents.length;

    const retried = agentLoop.retry();
    await model.hold('continued').reached();
    expect(agentLoop.snapshot().activePromptId).toBeUndefined();
    expect(agentLoop.submit(userPrompt('Steer into the continuation.', 'steered'))).toMatchObject({ acceptedAs: 'queue' });
    await agentLoop.steer(['steered']);
    model.hold('continued').release();
    await retried;
    await expect(waitForPrompt(agentLoop, 'steered', 'settled')).resolves.toMatchObject({ state: 'completed' });

    const promptRecords = agent.allEvents
      .slice(before)
      .filter((event) => event.type === '[wire]' && event.event.startsWith('prompt.'))
      .map((event) => ({ type: event.event, ...(event.args as { promptId?: string; activePromptId?: string; promptIds?: string[] }) }));
    expect(promptRecords.filter((record) => record.type === 'prompt.completed').map((record) => record.promptId)).toEqual(['steered']);
    const steeredRecord = promptRecords.find((record) => record.type === 'prompt.steered');
    expect(steeredRecord).toMatchObject({ promptIds: ['steered'] });
    expect(steeredRecord).not.toHaveProperty('activePromptId');
    expect(model.requests('main').at(-1)?.texts('user')).toContain('Steer into the continuation.');
  });

  testWithProvider('stops only the active turn on targetless cancel and keeps queued prompts', async ({ agent, model }) => {
    await agent.restorePersisted();
    const agentLoop = agent.get(IAgentLoopService);
    const activePrompt = 'Start the active turn.';
    const queuedPrompt = 'Run the queued turn.';
    model.script(held('active', say('Active reply.')), say('Queued reply.'));

    try {
      const active = submitTurn(agentLoop, activePrompt).turn;
      await model.hold('active').reached();
      agentLoop.submit({ role: 'user', content: [{ type: 'text', text: queuedPrompt }], attributes: { promptId: 'queued-prompt', origin: { kind: 'user' } } });

      expect(agentLoop.cancel()).toBe(true);
      model.hold('active').release();

      await expect(active.result).resolves.toMatchObject({ type: 'cancelled' });
      await expect(waitForPrompt(agentLoop, 'queued-prompt', 'settled')).resolves.toMatchObject({ state: 'completed' });
      expect(model.requests('main')).toHaveLength(2);
      expect(model.requests('main')[1]?.userTextsSinceReply.at(-1)).toBe(queuedPrompt);
      await agent.expectResumeMatches();
    } finally {
      model.hold('active').release();
    }
  });

  testWithProvider('returns false for targetless cancel when idle without affecting later prompts', async ({ agent, model }) => {
    await agent.restorePersisted();
    const agentLoop = agent.get(IAgentLoopService);
    expect(agentLoop.cancel()).toBe(false);
    model.script(say('Here is the reply.'));
    const turn = submitTurn(agentLoop, 'Keep this prompt.').turn;
    await expect(turn.result).resolves.toMatchObject({ type: 'completed' });
    expect(model.requests('main').map((request) => request.firstUserText)).toEqual(['Keep this prompt.']);
  });

  testWithProvider('cancels the turn carrying a materialized steer prompt by promptId', async ({ agent, model }) => {
    await agent.restorePersisted();
    const agentLoop = agent.get(IAgentLoopService);
    model.script(held('first', say('The first step finished.')), held('steered', say('Never sent.')));

    try {
      submitTurn(agentLoop, 'Start the turn.');
      await model.hold('first').reached();
      agentLoop.submit({ role: 'user', content: [{ type: 'text', text: 'Steer this in.' }], attributes: { promptId: 'steer-prompt', origin: { kind: 'user' } } });
      await agentLoop.steer(['steer-prompt']);
      model.hold('first').release();
      await model.hold('steered').reached();
      expect(model.requests('main')[1]?.texts('user')).toContain('Steer this in.');
      expect(agentLoop.promptSnapshot('steer-prompt')?.state).toBe('running');

      expect(agentLoop.cancel({ promptId: 'steer-prompt' })).toBe(true);

      await expect(agentLoop.settled()).resolves.toMatchObject({ type: 'cancelled' });
      await expect(waitForPrompt(agentLoop, 'steer-prompt', 'settled')).resolves.toMatchObject({ state: 'cancelled' });
      expect(() => agentLoop.cancel({ promptId: 'steer-prompt' })).toThrow(expect.objectContaining({ code: 'prompt.not_found' }));
      expect(() => agentLoop.cancel({ promptId: 'unknown-prompt' })).toThrow(expect.objectContaining({ code: 'prompt.not_found' }));
      expect(model.requests('main')).toHaveLength(2);
    } finally {
      model.hold('first').release();
      model.hold('steered').release();
    }
  });

  testWithProvider('queues a prompt submitted while busy and runs it after the active turn', async ({ agent, model }) => {
    await agent.restorePersisted();
    const agentLoop = agent.get(IAgentLoopService);
    const first = 'Start the first turn.';
    const queued = 'Run the queued turn.';
    model.script(held('first', say('The first turn finished.')), say('The queued turn finished.'));

    const firstSub = agentLoop.submit({ role: 'user', content: [{ type: 'text', text: first }], attributes: { origin: { kind: 'user' } } });
    expect(firstSub.acceptedAs).toBe('turn');
    await model.hold('first').reached();

    const queuedSub = agentLoop.submit({ role: 'user', content: [{ type: 'text', text: queued }], attributes: { promptId: 'queued-prompt', origin: { kind: 'user' } } });
    expect(queuedSub).toMatchObject({ id: 'queued-prompt', acceptedAs: 'queue' });
    expect(agentLoop.promptSnapshot('queued-prompt')).toBeDefined();
    expect(model.requests('main')).toHaveLength(1);

    model.hold('first').release();
    await expect(waitForPrompt(agentLoop, 'queued-prompt', 'settled')).resolves.toMatchObject({ state: 'completed' });
    expect(model.requests('main')).toHaveLength(2);
    expect(model.requests('main')[1]?.texts('user')).toContain(queued);
    await agent.expectResumeMatches();
  });

  it('fails with the error handler error when recovery throws', async () => {
    const recoveryError = new Error('recovery failed');
    loop.addLoopHook({
      id: 'test-throw-recovery-error',
      point: 'step.stopping',
      onFailure: 'block',
      hook: (event) => {
        if (event.draft.type !== 'failed') return undefined;
        throw recoveryError;
      },
    });

    model().script(httpError(400, { message: 'Unexpected generate call #1' }));
    const { turn } = submitTurn(loop, 'go');
    const result = await turn.result;

    expect(result.type).toBe('failed');
    if (result.type === 'failed') {
      expect(result.error).toBe(recoveryError);
    }
  });

  it('runs an agent turn through registered tool approval and execution', async () => {
    const lookupCall = call('Lookup', { query: 'moon' }, { id: 'call_lookup', invalid: true });
    const lookupTool: AgentCoreTool<{ query: string }> = stubNativeTool({
  name: 'Lookup',
  description: 'Look up a short test value.',
  parameters: {
        type: 'object',
        properties: {
          query: { type: 'string' },
        },
        required: ['query'],
        additionalProperties: false,
      },
  prepared: { approvalRule: 'Lookup' },
  execute: async () => ({ output: 'lookup-result' }),
});

    const registryRequest = vi.spyOn(ctx.get(IProviderCatalogService), 'createRequester');
    profile.update({ activeToolNames: ['Lookup'] });
    ctx.get(IAgentToolRegistryService).register(lookupTool);
    const reasons = trackStepReasons(ctx);

    model().script(reply(say('I will look it up.'), lookupCall));
    await ctx.rpc.prompt({
      input: [{ type: 'text', text: 'Look up moon' }],
    });
    model().script(say('The lookup result is lookup-result.'));
    expect(await ctx.untilApproval(true)).toMatchInlineSnapshot(`
      [emit] agent.status.updated            { "time": "<time>", "agentId": "main", "model": "mock-model", "thinkingEffort": "off", "maxContextTokens": 1000000 }
      [wire] tools.set_active_tools          { "agentId": "main", "names": [ "Lookup" ], "time": "<time>" }
      [emit] core.loop.event                 { "time": "<time>", "agentId": "main", "event": { "type": "system_prompt.settled", "systemPrompt": "You are a deterministic test agent." } }
      [emit] prompt.submitted                { "time": "<time>", "agentId": "main", "promptId": "<msg-1>", "userMessageId": "<msg-1>", "status": "running", "content": [ { "type": "text", "text": "Look up moon" } ], "origin": { "kind": "user" }, "createdAt": "<time>" }
      [emit] core.loop.event                 { "time": "<time>", "agentId": "main", "event": { "type": "prompt.submitted", "message": { "role": "user", "content": [ { "type": "text", "text": "Look up moon" } ], "attributes": { "promptId": "<msg-1>", "origin": { "kind": "user" }, "createdAt": "<time>", "userMessageId": "<msg-1>" } } } }
      [emit] core.loop.event                 { "time": "<time>", "agentId": "main", "event": { "type": "turn.started", "turnId": 0, "trigger": "normal", "message": { "role": "user", "content": [ { "type": "text", "text": "Look up moon" } ], "attributes": { "promptId": "<msg-1>", "origin": { "kind": "user" }, "createdAt": "<time>", "userMessageId": "<msg-1>" } }, "origin": { "kind": "user" }, "promptId": "<msg-1>", "promptIds": [ "<msg-1>" ] } }
      [emit] core.loop.event                 { "time": "<time>", "agentId": "main", "event": { "type": "message.appended", "turnId": 0, "source": "normal", "promptId": "<msg-1>", "message": { "role": "user", "content": [ { "type": "text", "text": "Look up moon" } ], "attributes": { "promptId": "<msg-1>", "origin": { "kind": "user" }, "createdAt": "<time>", "userMessageId": "<msg-1>" } } } }
      [emit] context.spliced                 { "time": "<time>", "agentId": "main", "start": 0, "deleteCount": 0, "messages": [ { "role": "user", "content": [ { "type": "text", "text": "Look up moon" } ], "id": "<msg-1>", "origin": { "kind": "user" } } ] }
      [wire] turn.prompt                     { "agentId": "main", "input": [ { "type": "text", "text": "Look up moon" } ], "origin": { "kind": "user" }, "promptId": "<msg-1>", "turnId": 0, "trigger": "normal", "time": "<time>" }
      [wire] context.append_message          { "agentId": "main", "message": { "role": "user", "content": [ { "type": "text", "text": "Look up moon" } ], "toolCalls": [], "id": "<msg-1>", "origin": { "kind": "user" } }, "time": "<time>" }
      [emit] core.loop.event                 { "time": "<time>", "agentId": "main", "event": { "type": "step.started", "turnId": 0, "step": 1, "stepId": "<uuid-1>" } }
      [emit] prompt.started                  { "time": "<time>", "agentId": "main", "promptId": "<msg-1>" }
      [wire] plugin.session_start            { "agentId": "main", "content": null, "time": "<time>" }
      [emit] core.loop.event                 { "time": "<time>", "agentId": "main", "event": { "type": "tools.settled", "tools": [ "Agent", "AgentSwarm", "AskUserQuestion", "Bash", "CreateGoal", "CronCreate", "CronDelete", "CronList", "Edit", "ExitPlanMode", "FetchURL", "GetGoal", "Glob", "Grep", "Read", "ReadMediaFile", "select_tools", "SetGoalBudget", "Skill", "TaskList", "TaskOutput", "TaskStop", "TodoList", "UpdateGoal", "Write" ] } }
      [wire] tools.settled                   { "agentId": "main", "tools": [ "Agent", "AgentSwarm", "AskUserQuestion", "Bash", "CreateGoal", "CronCreate", "CronDelete", "CronList", "Edit", "ExitPlanMode", "FetchURL", "GetGoal", "Glob", "Grep", "Read", "ReadMediaFile", "select_tools", "SetGoalBudget", "Skill", "TaskList", "TaskOutput", "TaskStop", "TodoList", "UpdateGoal", "Write" ], "time": "<time>" }
      [emit] core.loop.event                 { "time": "<time>", "agentId": "main", "event": { "type": "llm.started", "provider": "openai", "model": "mock-model", "thinkingEffort": "off", "systemPromptHash": "ec9c34379c88babbc468ef2f3e0e08cd2f422c8c4a910664fb8bb394d703a575", "toolsHash": "<tools-hash>", "messageCount": 1, "turnId": 0, "step": 1 } }
      [wire] context.append_loop_event       { "agentId": "main", "event": { "type": "step.begin", "uuid": "<uuid-1>", "turnId": "0", "step": 1 }, "time": "<time>" }
      [wire] tool_select.initialized         { "agentId": "main", "tools": [ "Agent", "AgentSwarm", "AskUserQuestion", "Bash", "CreateGoal", "CronCreate", "CronDelete", "CronList", "Edit", "ExitPlanMode", "FetchURL", "GetGoal", "Glob", "Grep", "Lookup", "Read", "ReadMediaFile", "select_tools", "SetGoalBudget", "Skill", "TaskList", "TaskOutput", "TaskStop", "TodoList", "UpdateGoal", "Write" ], "time": "<time>" }
      [wire] llm.tools_snapshot              { "agentId": "main", "hash": "<tools-hash>", "tools": [ "Agent", "AgentSwarm", "AskUserQuestion", "Bash", "CreateGoal", "CronCreate", "CronDelete", "CronList", "Edit", "ExitPlanMode", "FetchURL", "GetGoal", "Glob", "Grep", "Read", "SetGoalBudget", "Skill", "TaskList", "TaskOutput", "TaskStop", "TodoList", "UpdateGoal", "Write" ], "time": "<time>" }
      [emit] core.loop.event                 { "time": "<time>", "agentId": "main", "event": { "type": "llm.requested", "provider": "openai", "model": "mock-model", "thinkingEffort": "off", "systemPromptHash": "ec9c34379c88babbc468ef2f3e0e08cd2f422c8c4a910664fb8bb394d703a575", "toolsHash": "<tools-hash>", "messageCount": 1, "kind": "loop", "modelAlias": "mock-model", "turnStep": "0.1", "attempt": "1", "turnId": 0, "step": 1 } }
      [emit] core.loop.event                 { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.response_header", "headers": { "cache-control": "no-cache", "content-type": "text/event-stream" }, "turnId": 0, "step": 1 } }
      [emit] core.loop.event                 { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.message_id", "messageId": "testkit-0", "turnId": 0, "step": 1 } }
      [emit] core.loop.event                 { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.part", "part": { "type": "text", "text": "I will look it up." }, "block": 0, "turnId": 0, "step": 1 } }
      [emit] core.loop.event                 { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.part", "part": { "type": "function", "id": "call_lookup", "name": "Lookup", "arguments": "", "_streamIndex": 0 }, "turnId": 0, "step": 1 } }
      [emit] core.loop.event                 { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.part", "part": { "type": "tool_call_part", "argumentsPart": "{\\"query\\":\\"moon\\"}", "index": 0, "toolCallId": "call_lookup" }, "turnId": 0, "step": 1 } }
      [emit] core.loop.event                 { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.usage", "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>", "raw": { "prompt_tokens": "<tokens>", "completion_tokens": "<tokens>", "total_tokens": "<tokens>", "cached_tokens": "<tokens>", "prompt_tokens_details": { "cached_tokens": "<tokens>" } } }, "turnId": 0, "step": 1 } }
      [emit] core.loop.event                 { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.tool_call_end", "index": 0, "toolCall": { "type": "function", "id": "call_lookup", "name": "Lookup", "arguments": "{\\"query\\":\\"moon\\"}" }, "turnId": 0, "step": 1 } }
      [emit] core.loop.event                 { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.finish", "finish": { "finishReason": "tool_calls", "rawFinishReason": "tool_calls" }, "turnId": 0, "step": 1 } }
      [emit] core.loop.event                 { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.timing", "turnId": 0, "step": 1 } }
      [emit] core.loop.event                 { "time": "<time>", "agentId": "main", "event": { "type": "llm.ended", "turnId": 0, "step": 1, "outcome": { "type": "done", "message": { "role": "assistant", "content": [ { "type": "text", "text": "I will look it up." } ], "toolCalls": [ { "type": "function", "id": "call_lookup", "name": "Lookup", "arguments": "{\\"query\\":\\"moon\\"}" } ], "attributes": { "source": "llm", "model": { "provider": "openai", "model": "mock-model" }, "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" }, "headers": { "cache-control": "no-cache", "content-type": "text/event-stream" }, "finish": { "finishReason": "tool_calls", "rawFinishReason": "tool_calls" }, "messageId": "testkit-0" } }, "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" }, "headers": { "cache-control": "no-cache", "content-type": "text/event-stream" }, "finish": { "finishReason": "tool_calls", "rawFinishReason": "tool_calls" }, "messageId": "testkit-0", "timing": {} } } }
      [emit] core.loop.event                 { "time": "<time>", "agentId": "main", "event": { "type": "message.appended", "turnId": 0, "step": 1, "source": "llm", "message": { "role": "assistant", "content": [ { "type": "text", "text": "I will look it up." } ], "toolCalls": [ { "type": "function", "id": "call_lookup", "name": "Lookup", "arguments": "{\\"query\\":\\"moon\\"}" } ], "attributes": { "source": "llm", "model": { "provider": "openai", "model": "mock-model" }, "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" }, "headers": { "cache-control": "no-cache", "content-type": "text/event-stream" }, "finish": { "finishReason": "tool_calls", "rawFinishReason": "tool_calls" }, "messageId": "testkit-0" } } } }
      [emit] context.spliced                 { "time": "<time>", "agentId": "main", "start": 1, "deleteCount": 0, "messages": [ { "role": "assistant", "content": [ { "type": "text", "text": "I will look it up." } ], "toolCalls": [ { "type": "function", "id": "call_lookup", "name": "Lookup", "arguments": "{\\"query\\":\\"moon\\"}" } ], "providerMessageId": "testkit-0", "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" } } ] }
      [wire] context.append_loop_event       { "agentId": "main", "event": { "type": "content.part", "uuid": "<uuid-2>", "turnId": "0", "step": 1, "stepUuid": "<uuid-1>", "block": 0, "part": { "type": "text", "text": "I will look it up." }, "startedAt": "<time>" }, "time": "<time>" }
      [wire] usage.record                    { "agentId": "main", "model": "mock-model", "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" }, "usageScope": "turn", "time": "<time>" }
      [emit] agent.status.updated            { "time": "<time>", "agentId": "main", "usage": { "byModel": { "mock-model": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" } }, "total": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" }, "currentTurn": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" } } }
      [emit] permission.approval.requested   { "time": "<time>", "id": "<approval-1>", "sessionId": "test-session", "agentId": "main", "turnId": 0, "toolCallId": "call_lookup", "toolName": "Lookup", "action": "Approve Lookup", "display": { "kind": "generic", "summary": "Approve Lookup", "detail": { "query": "moon" } }, "toolInput": { "query": "moon" } }
      [wire] interaction.request             { "agentId": "main", "id": "<approval-1>", "kind": "approval", "toolCallId": "call_lookup", "request": { "id": "<approval-1>", "sessionId": "test-session", "agentId": "main", "turnId": 0, "toolCallId": "call_lookup", "toolName": "Lookup", "action": "Approve Lookup", "display": { "kind": "generic", "summary": "Approve Lookup", "detail": { "query": "moon" } } }, "time": "<time>" }
      [emit] requestApproval                 { "id": "<approval-1>", "turnId": 0, "toolCallId": "call_lookup", "toolName": "Lookup", "action": "Approve Lookup", "display": { "kind": "generic", "summary": "Approve Lookup", "detail": { "query": "moon" } } }
    `);
    expect(lastModelInput(model())).toMatchInlineSnapshot(`
      system: <system-prompt>
      tools: Agent, AgentSwarm, AskUserQuestion, Bash, CreateGoal, CronCreate, CronDelete, CronList, Edit, ExitPlanMode, FetchURL, GetGoal, Glob, Grep, Read, SetGoalBudget, Skill, TaskList, TaskOutput, TaskStop, TodoList, UpdateGoal, Write
      messages:
        user: text "Look up moon"
    `);

    expect(await ctx.untilTurnEnd()).toMatchInlineSnapshot(`
      [wire] interaction.resolved                { "agentId": "main", "id": "<approval-1>", "response": { "decision": "approved", "selectedLabel": "approve" }, "time": "<time>" }
      [emit] permission.approval.resolved        { "time": "<time>", "id": "<approval-1>", "sessionId": "test-session", "agentId": "main", "turnId": 0, "toolCallId": "call_lookup", "toolName": "Lookup", "action": "Approve Lookup", "display": { "kind": "generic", "summary": "Approve Lookup", "detail": { "query": "moon" } }, "toolInput": { "query": "moon" }, "decision": "approved", "selectedLabel": "approve" }
      [wire] permission.record_approval_result   { "turnId": 0, "toolCallId": "call_lookup", "toolName": "Lookup", "action": "Approve Lookup", "result": { "decision": "approved", "selectedLabel": "approve" }, "agentId": "main", "time": "<time>" }
      [emit] tool.call.started                   { "time": "<time>", "agentId": "main", "origin": "loop", "turnId": 0, "toolCallId": "call_lookup", "name": "Lookup", "args": { "query": "moon" } }
      [emit] tool.updated                        { "time": "<time>", "agentId": "main", "origin": "loop", "turnId": 0, "toolCallId": "call_lookup", "taskId": "<taskId>", "status": "running", "detached": false, "fields": {} }
      [emit] core.loop.event                     { "time": "<time>", "agentId": "main", "event": { "type": "tool.started", "taskId": "<taskId>", "turnId": 0, "step": 1, "toolCall": { "type": "function", "id": "call_lookup", "name": "Lookup", "arguments": "{\\"query\\":\\"moon\\"}" }, "args": { "query": "moon" } } }
      [wire] context.append_loop_event           { "agentId": "main", "event": { "type": "tool.call", "uuid": "<uuid-3>", "turnId": "0", "step": 1, "stepUuid": "<uuid-1>", "toolCallId": "call_lookup", "callIndex": 0, "name": "Lookup", "args": { "query": "moon" }, "argsRaw": "{\\"query\\":\\"moon\\"}" }, "time": "<time>" }
      [emit] tool.updated                        { "time": "<time>", "agentId": "main", "origin": "loop", "turnId": 0, "toolCallId": "call_lookup", "taskId": "<taskId>", "status": "running", "detached": false, "fields": {} }
      [emit] tool.updated                        { "time": "<time>", "agentId": "main", "origin": "loop", "turnId": 0, "toolCallId": "call_lookup", "taskId": "<taskId>", "status": "success", "detached": false, "fields": {} }
      [emit] tool.result                         { "time": "<time>", "agentId": "main", "origin": "loop", "turnId": 0, "toolCallId": "call_lookup", "output": "lookup-result" }
      [emit] core.loop.event                     { "time": "<time>", "agentId": "main", "event": { "type": "tool.ended", "taskId": "<taskId>", "turnId": 0, "step": 1, "toolCallId": "call_lookup", "outcome": { "type": "succeeded", "message": { "role": "tool", "content": [ { "type": "text", "text": "lookup-result" } ], "toolCallId": "call_lookup", "attributes": { "source": "tool" } } }, "detached": false, "result": { "output": "lookup-result" } } }
      [wire] context.append_loop_event           { "agentId": "main", "event": { "type": "tool.result", "parentUuid": "<uuid-3>", "toolCallId": "call_lookup", "result": { "output": "lookup-result" } }, "time": "<time>" }
      [emit] core.loop.event                     { "time": "<time>", "agentId": "main", "event": { "type": "message.appended", "turnId": 0, "step": 1, "source": "tool", "message": { "role": "tool", "content": [ { "type": "text", "text": "lookup-result" } ], "toolCallId": "call_lookup", "attributes": { "source": "tool" } } } }
      [emit] context.spliced                     { "time": "<time>", "agentId": "main", "start": 2, "deleteCount": 0, "messages": [ { "role": "tool", "content": [ { "type": "text", "text": "lookup-result" } ], "toolCallId": "call_lookup" } ] }
      [emit] core.loop.event                     { "time": "<time>", "agentId": "main", "event": { "type": "step.ended", "turnId": 0, "step": 1, "outcome": { "type": "continue" }, "timing": {}, "llmTiming": {} } }
      [wire] context.append_loop_event           { "agentId": "main", "event": { "type": "step.end", "uuid": "<uuid-1>", "turnId": "0", "step": 1, "finishReason": "tool_use", "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" }, "messageId": "testkit-0", "providerFinishReason": "tool_calls", "rawFinishReason": "tool_calls", "provider": "openai", "model": "mock-model" }, "time": "<time>" }
      [emit] core.loop.event                     { "time": "<time>", "agentId": "main", "event": { "type": "step.started", "turnId": 0, "step": 2, "stepId": "<uuid-4>" } }
      [emit] core.loop.event                     { "time": "<time>", "agentId": "main", "event": { "type": "llm.started", "provider": "openai", "model": "mock-model", "thinkingEffort": "off", "systemPromptHash": "ec9c34379c88babbc468ef2f3e0e08cd2f422c8c4a910664fb8bb394d703a575", "toolsHash": "<tools-hash>", "messageCount": 3, "turnId": 0, "step": 2 } }
      [wire] context.append_loop_event           { "agentId": "main", "event": { "type": "step.begin", "uuid": "<uuid-4>", "turnId": "0", "step": 2 }, "time": "<time>" }
      [emit] core.loop.event                     { "time": "<time>", "agentId": "main", "event": { "type": "llm.requested", "provider": "openai", "model": "mock-model", "thinkingEffort": "off", "systemPromptHash": "ec9c34379c88babbc468ef2f3e0e08cd2f422c8c4a910664fb8bb394d703a575", "toolsHash": "<tools-hash>", "messageCount": 3, "kind": "loop", "modelAlias": "mock-model", "turnStep": "0.2", "attempt": "1", "turnId": 0, "step": 2 } }
      [emit] core.loop.event                     { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.response_header", "headers": { "cache-control": "no-cache", "content-type": "text/event-stream" }, "turnId": 0, "step": 2 } }
      [emit] core.loop.event                     { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.message_id", "messageId": "testkit-1", "turnId": 0, "step": 2 } }
      [emit] core.loop.event                     { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.part", "part": { "type": "text", "text": "The lookup result is lookup-result." }, "block": 0, "turnId": 0, "step": 2 } }
      [emit] core.loop.event                     { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.usage", "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>", "raw": { "prompt_tokens": "<tokens>", "completion_tokens": "<tokens>", "total_tokens": "<tokens>", "cached_tokens": "<tokens>", "prompt_tokens_details": { "cached_tokens": "<tokens>" } } }, "turnId": 0, "step": 2 } }
      [emit] core.loop.event                     { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.finish", "finish": { "finishReason": "completed", "rawFinishReason": "stop" }, "turnId": 0, "step": 2 } }
      [emit] core.loop.event                     { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.timing", "turnId": 0, "step": 2 } }
      [emit] core.loop.event                     { "time": "<time>", "agentId": "main", "event": { "type": "llm.ended", "turnId": 0, "step": 2, "outcome": { "type": "done", "message": { "role": "assistant", "content": [ { "type": "text", "text": "The lookup result is lookup-result." } ], "toolCalls": [], "attributes": { "source": "llm", "model": { "provider": "openai", "model": "mock-model" }, "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" }, "headers": { "cache-control": "no-cache", "content-type": "text/event-stream" }, "finish": { "finishReason": "completed", "rawFinishReason": "stop" }, "messageId": "testkit-1" } }, "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" }, "headers": { "cache-control": "no-cache", "content-type": "text/event-stream" }, "finish": { "finishReason": "completed", "rawFinishReason": "stop" }, "messageId": "testkit-1", "timing": {} } } }
      [emit] core.loop.event                     { "time": "<time>", "agentId": "main", "event": { "type": "message.appended", "turnId": 0, "step": 2, "source": "llm", "message": { "role": "assistant", "content": [ { "type": "text", "text": "The lookup result is lookup-result." } ], "toolCalls": [], "attributes": { "source": "llm", "model": { "provider": "openai", "model": "mock-model" }, "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" }, "headers": { "cache-control": "no-cache", "content-type": "text/event-stream" }, "finish": { "finishReason": "completed", "rawFinishReason": "stop" }, "messageId": "testkit-1" } } } }
      [emit] context.spliced                     { "time": "<time>", "agentId": "main", "start": 3, "deleteCount": 0, "messages": [ { "role": "assistant", "content": [ { "type": "text", "text": "The lookup result is lookup-result." } ], "toolCalls": [], "providerMessageId": "testkit-1", "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" } } ] }
      [wire] context.append_loop_event           { "agentId": "main", "event": { "type": "content.part", "uuid": "<uuid-5>", "turnId": "0", "step": 2, "stepUuid": "<uuid-4>", "block": 0, "part": { "type": "text", "text": "The lookup result is lookup-result." }, "startedAt": "<time>" }, "time": "<time>" }
      [wire] usage.record                        { "agentId": "main", "model": "mock-model", "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" }, "usageScope": "turn", "time": "<time>" }
      [emit] agent.status.updated                { "time": "<time>", "agentId": "main", "usage": { "byModel": { "mock-model": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" } }, "total": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" }, "currentTurn": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" } } }
      [emit] core.loop.event                     { "time": "<time>", "agentId": "main", "event": { "type": "step.ended", "turnId": 0, "step": 2, "outcome": { "type": "done" }, "timing": {}, "llmTiming": {} } }
      [wire] context.append_loop_event           { "agentId": "main", "event": { "type": "step.end", "uuid": "<uuid-4>", "turnId": "0", "step": 2, "finishReason": "end_turn", "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" }, "messageId": "testkit-1", "providerFinishReason": "completed", "rawFinishReason": "stop", "provider": "openai", "model": "mock-model" }, "time": "<time>" }
      [wire] turn.ended                          { "agentId": "main", "turnId": 0, "reason": "completed", "replyModel": { "provider": "openai", "model": "mock-model" }, "modelSteps": [ { "model": "mock-model", "provider": "openai", "isKfc": false, "step": 1, "role": "step" }, { "model": "mock-model", "provider": "openai", "isKfc": false, "step": 2, "role": "step" } ], "continuation": "none", "time": "<time>" }
      [emit] core.loop.event                     { "time": "<time>", "agentId": "main", "event": { "type": "turn.ended", "turnId": 0, "outcome": { "type": "done" }, "promptIds": [ "<msg-1>" ], "stopReason": "completed", "origin": { "kind": "user" }, "promptId": "<msg-1>", "continuation": "none" }, "committed": { "type": "turn.ended", "time": "<time>", "agentId": "main", "turnId": 0, "reason": "completed", "replyModel": { "provider": "openai", "model": "mock-model" }, "modelSteps": [ { "model": "mock-model", "provider": "openai", "isKfc": false, "step": 1, "role": "step" }, { "model": "mock-model", "provider": "openai", "isKfc": false, "step": 2, "role": "step" } ], "continuation": "none" } }
    `);
    expect(registryRequest).toHaveBeenCalledTimes(1);
    expect(lastModelInput(model())).toMatchInlineSnapshot(`
      messages:
        <last>
        assistant: text "I will look it up."  calls call_lookup:Lookup { "query": "moon" }
        tool[call_lookup]: text "lookup-result"
    `);
    expect(reasons).toEqual(['turn_start', 'tool_results']);
  });

  it('does not abort sibling tools when a parallel batch tool completes first', async () => {
    const localModel = newModel();
    const local = await openTestAgent({ model: localModel }, permissionModeServices('yolo'));
    const slowGate = deferred();
    try {
      const slowStarted = deferred();
      let slowSawAbort: boolean | undefined;
      const fastTool: AgentCoreTool = stubNativeTool({
  name: 'Fast',
  description: 'Return immediately.',
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  prepared: { approvalRule: 'Fast' },
  execute: async () => ({ output: 'fast result' }),
});
      const slowTool: AgentCoreTool = stubNativeTool({
  name: 'Slow',
  description: 'Wait on a gate before returning.',
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  prepared: { approvalRule: 'Slow' },
  execute: async ({ signal }) => {
            slowStarted.resolve();
            await slowGate.promise;
            slowSawAbort = signal.aborted;
            return { output: 'slow result' };
          },
});
      await local.restorePersisted();
      local.get(IAgentLoopService).update({ activeToolNames: ['Fast', 'Slow'] });
      local.get(IAgentToolRegistryService).register(fastTool);
      local.get(IAgentToolRegistryService).register(slowTool);

      localModel.script(reply(say('working'), call('Fast', {}, { id: 'call-fast-1', invalid: true }), call('Slow', {}, { id: 'call-slow-1', invalid: true })));
      localModel.script(say('all done'));

      const toolResults = (): Array<Extract<LoopRecordedEvent, { type: 'tool.result' }>> =>
        local.allEvents
          .filter(
            (entry) => entry.type === '[wire]' && entry.event === 'context.append_loop_event',
          )
          .map((entry) => (entry.args as { event: LoopRecordedEvent }).event)
          .filter(
            (event): event is Extract<LoopRecordedEvent, { type: 'tool.result' }> =>
              event.type === 'tool.result',
          );

      const { turn } = submitTurn(local.get(IAgentLoopService), 'use both tools');
      await slowStarted.promise;
      await vi.waitFor(() => {
        expect(toolResults().some((event) => event.toolCallId === 'call-fast-1')).toBe(true);
      });
      slowGate.resolve();
      await expect(turn.result).resolves.toMatchObject({ type: 'completed' });

      expect(slowSawAbort).toBe(false);
      expect(toolResults().map((event) => event.toolCallId).toSorted()).toEqual([
        'call-fast-1',
        'call-slow-1',
      ]);
      await local.expectResumeMatches();
    } finally {
      slowGate.resolve();
      await local.dispose();
    }
  });

  const itWithTestkit = it.extend<TestkitAgentFixtures>(testkitAgentFixtures(permissionModeServices('yolo')));

  itWithTestkit('preserves raw tool call argument bytes across resume', async ({ agent, model }) => {
    const rawArgs = '{ "query":  "moon", "limit": 1e3 }';
    const lookupTool: AgentCoreTool = stubNativeTool({
  name: 'Lookup',
  description: 'Look up a short test value.',
  parameters: {
        type: 'object',
        properties: {
          query: { type: 'string' },
          limit: { type: 'number' },
        },
        additionalProperties: true,
      },
  prepared: { approvalRule: 'Lookup' },
  execute: async () => ({ output: 'lookup-result' }),
});
    await agent.restorePersisted();
    agent.get(IAgentLoopService).update({ activeToolNames: ['Lookup'] });
    agent.get(IAgentToolRegistryService).register(lookupTool);
    model.script(
      call('Lookup', { query: 'moon', limit: 1000 }, { id: 'call_raw', rawArguments: rawArgs, invalid: true }),
      say('done'),
    );

    const { turn } = submitTurn(agent.get(IAgentLoopService), 'look things up');
    await expect(turn.result).resolves.toMatchObject({ type: 'completed' });

    const toolCalls = agent.allEvents
      .filter((entry) => entry.type === '[wire]' && entry.event === 'context.append_loop_event')
      .map((entry) => (entry.args as { event: LoopRecordedEvent }).event)
      .filter(
        (event): event is Extract<LoopRecordedEvent, { type: 'tool.call' }> =>
          event.type === 'tool.call',
      );
    expect(toolCalls.map((event) => [event.toolCallId, event.argsRaw])).toEqual([
      ['call_raw', rawArgs],
    ]);
    await agent.expectResumeMatches();
  });

  it('forwards the cancellation reason to the signals of running tools', async () => {
    const localModel = newModel();
    const local = await openTestAgent({ model: localModel }, permissionModeServices('yolo'));
    try {
      const started = deferred();
      const signals: AbortSignal[] = [];
      const hangTool: AgentCoreTool = stubNativeTool({
  name: 'Hang',
  description: 'Wait until aborted.',
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  prepared: { approvalRule: 'Hang' },
  execute: ({ signal }) => {
            signals.push(signal);
            started.resolve();
            return new Promise((_, reject) => {
              signal.addEventListener('abort', () => reject(signal.reason), { once: true });
            });
          },
});
      local.get(IAgentLoopService).update({ activeToolNames: ['Hang'] });
      local.get(IAgentToolRegistryService).register(hangTool);
      localModel.script(reply(say('working'), call('Hang', {}, { id: 'call-hang-1' })));

      const loop = local.get(IAgentLoopService);
      await local.restorePersisted();
      const { turn } = submitTurn(loop, 'hang until cancelled');
      await started.promise;

      expect(loop.cancel()).toBe(true);
      await expect(turn.result).resolves.toMatchObject({ type: 'cancelled' });

      expect(signals).toHaveLength(1);
      expect(signals[0]?.aborted).toBe(true);
      expect(isUserCancellation(signals[0]?.reason)).toBe(true);
    } finally {
      await local.dispose();
    }
  });

  it('records the output a stopped tool produced before it was interrupted', async () => {
    const localModel = newModel();
    const local = await openTestAgent({ model: localModel }, permissionModeServices('yolo'));
    try {
      const started = deferred();
      const streamTool: AgentCoreTool = stubNativeTool({
  name: 'Stream',
  description: 'Stream until aborted.',
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  prepared: { approvalRule: 'Stream' },
  execute: ({ signal }) => {
            started.resolve();
            return new Promise((resolve) => {
              signal.addEventListener(
                'abort',
                () => resolve({ output: 'line-1\nInterrupted by user', isError: true }),
                { once: true },
              );
            });
          },
});
      const hangTool: AgentCoreTool = stubNativeTool({
  name: 'Hang',
  description: 'Wait until aborted.',
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  prepared: { approvalRule: 'Hang' },
  execute: ({ signal }) =>
            new Promise((_, reject) => {
              signal.addEventListener('abort', () => reject(signal.reason), { once: true });
            }),
});
      local.get(IAgentLoopService).update({ activeToolNames: ['Stream', 'Hang'] });
      local.get(IAgentToolRegistryService).register(streamTool);
      local.get(IAgentToolRegistryService).register(hangTool);
      localModel.script(reply(say('working'), call('Stream', {}, { id: 'call-stream-1' }), call('Hang', {}, { id: 'call-hang-1' })));

      const loop = local.get(IAgentLoopService);
      await local.restorePersisted();
      const { turn } = submitTurn(loop, 'stream until cancelled');
      await started.promise;
      expect(loop.cancel()).toBe(true);
      await expect(turn.result).resolves.toMatchObject({ type: 'cancelled' });

      const outputs = Object.fromEntries(
        local.allEvents
          .filter((entry) => entry.type === '[wire]' && entry.event === 'context.append_loop_event')
          .map((entry) => (entry.args as { event: LoopRecordedEvent }).event)
          .filter((event): event is Extract<LoopRecordedEvent, { type: 'tool.result' }> => event.type === 'tool.result')
          .map((event) => [event.toolCallId, event.result.output]),
      );
      expect(outputs['call-stream-1']).toBe('line-1\nInterrupted by user');
      expect(outputs['call-hang-1']).toBe(abortedToolOutput('Hang', userCancellationReason()));
    } finally {
      await local.dispose();
    }
  });

  it('preserves tool call extras (Gemini thought_signature) through to context', async () => {
    const sigCall = call('Lookup', { query: 'moon' }, { id: 'call_sig', invalid: true, extras: { thought_signature_b64: 'c2lnbmF0dXJl' } });
    const lookupTool: AgentCoreTool<{ query: string }> = stubNativeTool({
  name: 'Lookup',
  description: 'Look up a short test value.',
  parameters: {
        type: 'object',
        properties: {
          query: { type: 'string' },
        },
        required: ['query'],
        additionalProperties: false,
      },
  prepared: { approvalRule: 'Lookup' },
  execute: async () => ({ output: 'lookup-result' }),
});

    profile.update({ activeToolNames: ['Lookup'] });
    ctx.get(IAgentToolRegistryService).register(lookupTool);

    model().script(reply(say('I will look it up.'), sigCall));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Look up moon' }] });
    model().script(say('The lookup result is lookup-result.'));
    await ctx.untilApproval(true);
    await ctx.untilTurnEnd();

    const assistant = ctx.contextData().history.find((m) => m.role === 'assistant');
    expect(assistant?.toolCalls[0]?.extras).toEqual({ thought_signature_b64: 'c2lnbmF0dXJl' });
  });

  it('lets non-external stop hooks launch follow-up turns more than once', async () => {
    profile.update({ activeToolNames: [] });
    let continuations = 0;
    loop.addLoopHook({
      id: 'test-repeat-stop-continuation',
      point: 'step.stopping',
      blocking: false,
      hook: () => {
        if (continuations >= 2) return;
        continuations += 1;
        loop.notify({
          message: {
            role: 'user',
            content: [{ type: 'text', text: `continue ${continuations}` }],
            origin: { kind: 'system_trigger', name: 'stop_hook' },
          },
        });
      },
    });

    model().script(say('First answer.'));
    model().script(say('Second answer.'));
    model().script(say('Third answer.'));
    const reasons = trackStepReasons(ctx);

    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'hello' }] });
    await loop.settled();

    expect(continuations).toBe(2);
    expect(model().requests()).toHaveLength(3);
    expect(reasons).toEqual(['turn_start', 'turn_start', 'turn_start']);
    const startedSteps = ctx.allEvents
      .filter((event) => event.type === '[rpc]' && event.event === 'core.loop.event')
      .map((event) => (event.args as unknown as CoreLoopEvent).event)
      .filter((event): event is Extract<LoopEmitted, { type: 'step.started' }> => event.type === 'step.started')
      .map((event) => event.step);
    expect(startedSteps).toEqual([1, 1, 1]);
    const retryingSteps = ctx.allEvents
      .filter((event) => event.type === '[rpc]' && event.event === 'core.loop.event')
      .map((event) => (event.args as unknown as CoreLoopEvent).event)
      .filter((event) => event.type === 'llm.retry');
    expect(retryingSteps).toEqual([]);
    expect(ctx.contextData().history).toContainEqual(
      expect.objectContaining({
        role: 'user',
        content: [{ type: 'text', text: 'continue 1' }],
        origin: { kind: 'system_trigger', name: 'stop_hook' },
      }),
    );
    expect(ctx.contextData().history).toContainEqual(
      expect.objectContaining({
        role: 'user',
        content: [{ type: 'text', text: 'continue 2' }],
        origin: { kind: 'system_trigger', name: 'stop_hook' },
      }),
    );
  });

  it('keeps the terminal real 503 after an earlier real 429', async () => {
    const localModel = newModel();
    const local = await openTestAgent({ model: localModel }, {
      initialConfig: { providers: {}, loopControl: { maxAttemptsPerStep: 2 } },
    });
    try {
      const projected: ProjectedTurnEvent[] = [];
      subscribeLegacyTurnEvents(local.get(IEventBus), {
        agentId: 'main',
        onEvent: (event) => projected.push(event),
      });
      localModel.script(httpError(429, { message: 'first attempt rate limited', requestId: 'req-first-429', retryAfterMs: 1, traceId: 'trace-first-429' }));
      localModel.script(httpError(503, { message: 'final attempt unavailable', requestId: 'req-final-503', traceId: 'trace-final-503' }));

      await local.rpc.prompt({ input: [{ type: 'text', text: 'Hello' }] });
      await local.untilTurnEnd();

      const retries = projected.filter(
        (event): event is ProjectedOf<'turn.step.retrying'> => event.type === 'turn.step.retrying',
      );
      expect(retries).toHaveLength(1);
      expect(retries[0]).toMatchObject({
        failedAttempt: 1,
        nextAttempt: 2,
        errorMessage: 'first attempt rate limited',
        statusCode: 429,
      });
      const started = projected.filter(
        (event): event is ProjectedOf<'turn.step.started'> => event.type === 'turn.step.started',
      );
      expect(started.map((event) => event.step)).toEqual([1, 1]);
      expect(started[0]?.stepId).toBe(started[1]?.stepId);
      expect(projected.indexOf(retries[0]!)).toBeLessThan(projected.indexOf(started[1]!));
      const ended = wireTurnEnds(local.allEvents)[0];
      expect(ended).toMatchObject({
        reason: 'failed',
        error: {
          code: 'provider.api_error',
          name: 'APIStatusError',
          message: 'final attempt unavailable',
          details: {
            statusCode: 503,
            requestId: 'req-final-503',
            traceId: 'trace-final-503',
          },
        },
      });
      expect(ended?.requestId).toBe('req-final-503');
      expect(ended?.error?.details).toEqual({
        statusCode: 503,
        requestId: 'req-final-503',
        traceId: 'trace-final-503',
      });
    } finally {
      await local.dispose();
    }
  });

  it('falls back to the status error request id without a trace id or diagnostics', async () => {
    const records: TelemetryRecord[] = [];
    const localModel = newModel();
    const local = await openTestAgent({ model: localModel }, {
      initialConfig: { providers: {}, loopControl: { maxAttemptsPerStep: 1 } },
      telemetry: recordingTelemetry(records),
    });
    try {
      localModel.script(httpError(429, { message: 'rate limited', requestId: 'req-status-429' }));
      await local.rpc.prompt({ input: [{ type: 'text', text: 'Hello' }] });
      await local.untilTurnEnd();

      expect(wireTurnEnds(local.allEvents)[0]).toMatchObject({ reason: 'failed', requestId: 'req-status-429' });
      expect(records).toContainEqual({
        event: 'api_error',
        properties: expect.objectContaining({
          error_type: 'rate_limit',
          request_id: 'req-status-429',
          turn_id: 0,
          step_no: 1,
        }),
      });
    } finally {
      await local.dispose();
    }
  });

  it('raises the abort-listener ceiling on the step signal for parallel tool bursts', async () => {
    profile.update({ activeToolNames: [] });
    model().script(say('answer'));

    let turnSignal: AbortSignal | undefined;
    const capture = loop.addLoopHook({
      id: 'test-capture-turn-controller-signal',
      point: 'step.starting',
      hook: () => {
        turnSignal = (loop as unknown as { turns: { active?: { controller: { signal: AbortSignal } } } }).turns.active?.controller.signal;
        return undefined;
      },
    });
    try {
      loop.submit({ role: 'user', content: [{ type: 'text', text: 'hello' }] });
      await ctx.untilTurnEnd();
      expect(turnSignal).toBeDefined();
      expect(getMaxListeners(turnSignal!)).toBe(64);
    } finally {
      capture.dispose();
    }
  });

  it('ends the turn when a step.stopping hook returns done even though the model requested tool calls', async () => {
    const lookupCall = call('Lookup', { query: 'moon' }, { id: 'call_lookup', invalid: true });
    const lookupTool: AgentCoreTool<{ query: string }> = stubNativeTool({
  name: 'Lookup',
  description: 'Look up a short test value.',
  parameters: {
        type: 'object',
        properties: {
          query: { type: 'string' },
        },
        required: ['query'],
        additionalProperties: false,
      },
  prepared: { approvalRule: 'Lookup' },
  execute: async () => ({ output: 'lookup-result' }),
});
    profile.update({ activeToolNames: ['Lookup'] });
    ctx.get(IAgentToolRegistryService).register(lookupTool);

    const afterSteps: number[] = [];
    loop.addLoopHook({
      id: 'test-stop-turn',
      point: 'step.stopping',
      onFailure: 'block',
      hook: (hookCtx) => {
        afterSteps.push(hookCtx.step);
        return { type: 'done', cause: { by: 'test-stop-turn', reason: 'stop_turn' } };
      },
    });

    model().script(reply(say('I will look it up.'), lookupCall));

    const { turn } = submitTurn(loop, 'Look up moon');
    await ctx.untilApproval(true);
    await ctx.untilTurnEnd();

    expect(afterSteps).toEqual([1]);
    expect(model().requests()).toHaveLength(1);
    await expect(turn!.result).resolves.toEqual({
      type: 'completed',
      steps: 1,
      truncated: false,
    });
  });

  it('tracks a subagent run through a tool-only notify handoff', async () => {
    const lookupCall = call('Lookup', { query: 'moon' }, { id: 'call_lookup', invalid: true });
    const lookupTool: AgentCoreTool<{ query: string }> = stubNativeTool({
  name: 'Lookup',
  description: 'Look up a short test value.',
  parameters: {
        type: 'object',
        properties: { query: { type: 'string' } },
        required: ['query'],
        additionalProperties: false,
      },
  prepared: { approvalRule: 'Lookup' },
  execute: async () => ({ output: 'lookup-result' }),
});
    profile.update({ activeToolNames: ['Lookup'] });
    ctx.get(IAgentToolRegistryService).register(lookupTool);

    loop.addLoopHook({
      id: 'test-notify-handoff',
      point: 'step.stopping',
      blocking: false,
      hook: (hookCtx) => {
        if (hookCtx.turnId === 0) loop.notify();
      },
    });

    model().script(reply(say(''), lookupCall));
    model().script(say('Notify answer.'));

    const run = await runAgentTurn(
      ctx.get(IAgentLifecycleService).handleOf('main')!,
      { kind: 'prompt', prompt: 'hello' },
      { signal: new AbortController().signal },
    );
    const completion = expect(run.completion).resolves.toMatchObject({ summary: 'Notify answer.' });
    await ctx.untilApproval(true);
    await completion;

    expect(model().requests()).toHaveLength(2);
    const turnEnds = wireTurnEnds(ctx.allEvents);
    expect(turnEnds.map((event) => event.continuation)).toEqual([
      'turn',
      'none',
    ]);
    await expect(loop.settled()).resolves.toEqual({
      type: 'completed',
      steps: 1,
      truncated: false,
    });

    const eventOffset = ctx.allEvents.length;
    let followUpSubmitted = false;
    const subscription = onCoreTurnLifecycle(ctx.get(IEventBus), {
      onEnded: (event) => {
        if (event.continuation === undefined || event.continuation === 'turn') return;
        subscription.dispose();
        loop.submit({
          role: 'user',
          content: [{ type: 'text', text: 'submitted from ended' }],
        });
        followUpSubmitted = true;
      },
    });
    model().script(say('First macro answer.'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'start first macro' }] });
    model().script(say('Second macro answer.'));
    await vi.waitFor(() => expect(followUpSubmitted).toBe(true));
    await loop.settled();
    expect(
      wireTurnEnds(ctx.allEvents.slice(eventOffset)).map((event) => event.continuation),
    ).toEqual(['none', 'none']);
    subscription.dispose();
  });

  it('carries a tool stopTurnReason into the completed turn result and turn.ended', async () => {
    const stopCall = call('Stopper', {}, { id: 'call_stop', invalid: true });
    const stopperTool: AgentCoreTool<Record<string, never>> = stubNativeTool({
  name: 'Stopper',
  description: 'Stops the turn with a reason.',
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  prepared: { approvalRule: 'Stopper' },
  execute: async () => ({ output: 'stopped', stopTurn: true, stopTurnReason: 'demo_reason' }),
});
    profile.update({ activeToolNames: ['Stopper'] });
    ctx.get(IAgentToolRegistryService).register(stopperTool);

    model().script(reply(say('Stopping.'), stopCall));

    const { turn } = submitTurn(loop, 'stop');
    await ctx.untilApproval(true);
    await ctx.untilTurnEnd();

    expect(model().requests()).toHaveLength(1);
    await expect(turn!.result).resolves.toEqual({
      type: 'completed',
      steps: 1,
      truncated: false,
      stopReason: 'demo_reason',
    });
    const turnEnded = wireTurnEnds(ctx.allEvents)[0];
    expect(turnEnded).toMatchObject({ reason: 'completed', stopReason: 'demo_reason' });
    const record = (await ctx.persistedWireRecords()).find((entry) => entry.type === 'turn.ended');
    expect(record).toMatchObject({ turnId: 0, reason: 'completed', stopReason: 'demo_reason' });
  });

  it('queues consecutive nextTurn requests in FIFO order without overlapping turns', async () => {
    const events: string[] = [];
    const subscription = subscribeLegacyTurnEvents(ctx.get(IEventBus), {
      agentId: 'main',
      onEvent: (event) => {
        if (event.type === 'turn.started' || event.type === 'turn.ended') {
          events.push(`${event.type}:${event.turnId}`);
        }
      },
    });
    const startedSteps: Array<{ turnId: number; step: number }> = [];
    onProjected(ctx, 'turn.step.started', (event) => {
      startedSteps.push({ turnId: event.turnId, step: event.step });
    });
    model().script(say('one'));
    model().script(say('two'));

    const first = submitTurn(loop, 'first').turn;
    const second = submitTurn(loop, 'second').turn;
    const third = submitTurn(loop, 'third').turn;
    loop.notify();

    await Promise.all([first.result, second.result, third.result]);
    await loop.settled();
    subscription.dispose();

    expect(startedSteps).toMatchObject([
      { turnId: 0, step: 1 },
      { turnId: 3, step: 1 },
    ]);
    expect(first.id).toBe(0);
    expect(second.id).toBe(1);
    expect(third.id).toBe(2);
    await expect(first.result).resolves.toMatchObject({ type: 'completed', steps: 1 });
    await expect(second.result).resolves.toMatchObject({ type: 'completed', steps: 0, stopReason: 'prompt_only' });
    await expect(third.result).resolves.toMatchObject({ type: 'completed', steps: 0, stopReason: 'prompt_only' });
    expect(events).toEqual([
      'turn.started:0',
      'turn.ended:0',
      'turn.started:1',
      'turn.ended:1',
      'turn.started:2',
      'turn.ended:2',
      'turn.started:3',
      'turn.ended:3',
    ]);
    expect(model().requests()).toHaveLength(2);
  });

  it('takes a non-pausing history snapshot while a turn runs to natural completion', async () => {
    let started!: () => void;
    const activeStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    let release!: () => void;
    const canFinish = new Promise<void>((resolve) => {
      release = resolve;
    });
    const hook = loop.addLoopHook({
      id: 'test-quiescence',
      point: 'step.starting',
      hook: async () => {
        started();
        await canFinish;
      },
    });

    const active = submitTurn(loop, 'active').turn;
    await activeStarted;

    expect(loop.loop.tryAcquireHold('quiescence')).toBeUndefined();
    const snapshot = loop.loop.tryAcquireHold('history');
    expect(snapshot).toBeDefined();
    expect(loop.loop.tryAcquireHold('history')).toBeUndefined();
    expect(loop.snapshot().paused).toBe(false);
    expect(active.signal.aborted).toBe(false);

    model().script(say('completed normally'));
    release();
    await expect(active.result).resolves.toMatchObject({ type: 'completed' });
    expect(loop.loop.tryAcquireHold('quiescence')).toBeUndefined();

    snapshot?.dispose();
    const quiescence = loop.loop.tryAcquireHold('quiescence');
    expect(quiescence).toBeDefined();
    quiescence?.dispose();
    hook.dispose();
  });

  it('holds new admissions until an idle quiescence lease is released', async () => {
    const lease = loop.loop.tryAcquireHold('quiescence');
    expect(lease).toBeDefined();
    expect(loop.loop.tryAcquireHold('quiescence')).toBeUndefined();
    const held = submitTurn(loop, 'held').turn;
    let started = false;
    const subscription = onProjected(ctx, 'turn.started', () => {
      started = true;
    });

    await Promise.resolve();
    expect(started).toBe(false);
    expect(held.state).toBe('queued');
    expect(loop.snapshot()).toMatchObject({ state: 'idle', hasPendingRequests: true });

    model().script(say('after undo'));
    lease?.dispose();
    await expect(held.result).resolves.toMatchObject({ type: 'completed' });
    subscription.dispose();

    const parkedModel = newModel();

    const parked = await openTestAgent({ model: parkedModel }, sessionService(IAgentLifecycleService, parkedLifecycleStub()));
    try {
      const parkedLoop = parked.get(IAgentLoopService);
      await parked.restorePersisted();
      const hold = parkedLoop.tryAcquireHold('quiescence');
      const early = submitTurn(parkedLoop, 'early').turn;
      expect(parkedLoop.snapshot()).toMatchObject({ state: 'idle', hasPendingRequests: true });
      expect(parkedModel.requests()).toHaveLength(0);

      const earlyQueueId = parkedLoop.snapshot().queue[0]!.attributes!.promptId!;
      expect(parkedLoop.cancel({ promptId: earlyQueueId }, new Error('not wanted'))).toBe(true);
      await expect(early.result).resolves.toMatchObject({ type: 'cancelled' });
      hold?.dispose();

      const real = submitTurn(parkedLoop, 'real').turn;
      let nudgeConsumed = 0;
      let announceNudgeConsumed!: () => void;
      const nudgeConsumedEvent = new Promise<void>((resolve) => { announceNudgeConsumed = resolve; });
      parkedLoop.notify({
        message: { role: 'user', content: [{ type: 'text', text: 'nudge text' }] },
        onConsume: () => {
          nudgeConsumed += 1;
          announceNudgeConsumed();
        },
      });
      parkedModel.script(say('real answer'));
      await expect(real.result).resolves.toMatchObject({ type: 'completed' });
      await nudgeConsumedEvent;
      expect(nudgeConsumed).toBe(1);
      expect(parkedModel.requests()).toHaveLength(1);
      expect(parked.contextData().history).toContainEqual(
        expect.objectContaining({
          content: [{ type: 'text', text: 'nudge text' }],
        }),
      );
    } finally {
      await parked.dispose();
    }
  });

  it('can abort an admission while quiescence holds it', async () => {
    const lease = loop.loop.tryAcquireHold('quiescence');
    expect(lease).toBeDefined();
    const held = submitTurn(loop, 'held').turn;
    const resumed = submitTurn(loop, 'resumed').turn;

    expect(held.cancel()).toBe(true);
    await expect(held.result).resolves.toMatchObject({ type: 'cancelled', steps: 0 });
    expect(loop.snapshot().hasPendingRequests).toBe(true);

    model().script(say('resumed answer'));
    lease?.dispose();
    await expect(resumed.result).resolves.toMatchObject({ type: 'completed', steps: 1 });
    expect(loop.snapshot().hasPendingRequests).toBe(false);
    expect(loop.snapshot().state).toBe('idle');
  });

  it('preserves explicit queue semantics across programmatic and user cancellation', async () => {
    let releaseRunning!: () => void;
    const running = new Promise<void>((resolve) => {
      releaseRunning = resolve;
    });
    let stepStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      stepStarted = resolve;
    });
    let armed = true;
    loop.addLoopHook({
      id: 'test-turn-cancel-mid-step',
      point: 'step.starting',
      hook: async (_hookCtx, signal) => {
        if (!armed) return;
        armed = false;
        stepStarted();
        await Promise.race([
          running,
          new Promise<void>((_, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason), { once: true });
          }),
        ]);
      },
    });
    model().script(say('after cancellation'));

    const turn = submitTurn(loop, 'start').turn;
    const queued = submitTurn(loop, 'next').turn;
    await started;

    expect(turn.cancel(new Error('skip this turn'))).toBe(true);
    await expect(turn.result).resolves.toMatchObject({ type: 'cancelled' });
    releaseRunning();
    await expect(queued.result).resolves.toMatchObject({ type: 'completed', steps: 1 });

    expect(queued.state).toBe('completed');
    expect(model().requests()).toHaveLength(1);

    const localModel = newModel();

    const local = createTestAgent({ model: localModel }, permissionModeServices('yolo'));
    await local.restorePersisted();
    const localLoop = local.get(IAgentLoopService);
    let releaseActive!: () => void;
    const activeRunning = new Promise<void>((resolve) => {
      releaseActive = resolve;
    });
    let activeStepStarted!: () => void;
    const activeStarted = new Promise<void>((resolve) => {
      activeStepStarted = resolve;
    });
    let blockActive = true;
    localLoop.addLoopHook({
      id: 'test-user-cancel-holds-internal-work',
      point: 'step.starting',
      hook: async (_hookCtx, signal) => {
        if (!blockActive) return;
        blockActive = false;
        activeStepStarted();
        await Promise.race([
          activeRunning,
          new Promise<void>((_, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason), { once: true });
          }),
        ]);
      },
    });
    try {
      const active = submitTurn(localLoop, 'active').turn;
      const skill = submitPromptTurn(localLoop, {
        role: 'user',
        content: [{ type: 'text', text: 'skill continuation' }],
        attributes: { origin: {
          kind: 'skill_activation',
          activationId: 'act_queued',
          skillName: 'queued-skill',
          trigger: 'model-tool',
        } as PromptOrigin },
      }).turn;
      const explicit = submitPromptTurn(localLoop, {
        role: 'user',
        content: [{ type: 'text', text: 'explicitly queued' }],
        attributes: { origin: { kind: 'user' } },
      }).turn;
      await activeStarted;

      localModel.script(say('explicit answer'));
      expect(active.cancel()).toBe(true);
      await expect(active.result).resolves.toMatchObject({ type: 'cancelled' });
      await expect(skill.result).resolves.toMatchObject({ type: 'cancelled', steps: 0 });
      await expect(explicit.result).resolves.toMatchObject({ type: 'completed' });
      expect(localLoop.snapshot().queue).toHaveLength(0);
      expect(localModel.requests()).toHaveLength(1);
    } finally {
      releaseActive();
      await local.dispose();
    }
  });

  it('disposes active and queued turns with all turns settled and never pumps again', async () => {
    let stepStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      stepStarted = resolve;
    });
    loop.addLoopHook({
      id: 'test-dispose-loop',
      point: 'step.starting',
      hook: async (_hookCtx, signal) => {
        stepStarted();
        await new Promise<void>((_, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        });
      },
    });

    const active = submitTurn(loop, 'active').turn;
    const queued = submitTurn(loop, 'queued').turn;
    const queuedExtra = submitTurn(loop, 'queued-extra').turn;
    await started;

    (loop as IAgentLoopService & { dispose(): void }).dispose();

    await expect(active.result).resolves.toMatchObject({ type: 'cancelled' });
    await expect(queued.result).resolves.toMatchObject({ type: 'cancelled', steps: 0 });
    await expect(queuedExtra.result).resolves.toMatchObject({ type: 'cancelled', steps: 0 });
    expect(active.state).toBe('cancelled');
    expect(queued.state).toBe('cancelled');
    expect(model().requests()).toHaveLength(0);
    expect(() => submitTurn(loop, 'rejected')).toThrow();
  });

  it('cancels a queued turn without starting or materializing its initial request', async () => {
    const started: number[] = [];
    const subscription = onProjected(ctx, 'turn.started', (event) => {
      started.push(event.turnId);
    });
    model().script(say('one'));
    model().script(say('three'));

    const first = submitTurn(loop, 'first').turn;
    const cancelledTurn = submitTurn(loop, 'cancelled').turn;
    const third = submitTurn(loop, 'third').turn;

    expect(cancelledTurn.cancel()).toBe(true);
    await expect(cancelledTurn.result).resolves.toMatchObject({ type: 'cancelled', steps: 0 });
    await Promise.all([first.result, third.result]);
    subscription.dispose();

    expect(started).toEqual([0, 1]);
    expect(ctx.contextData().history).not.toContainEqual(
      expect.objectContaining({ content: [{ type: 'text', text: 'cancelled' }] }),
    );
  });

  it('carries the turn.started prompt for system-triggered turns', async () => {
    const prompts: Array<string | undefined> = [];
    const subscription = onProjected(ctx, 'turn.started', (event) => {
      prompts.push(event.prompt);
    });
    model().script(say('continued'));
    model().script(say('hi there'));

    const system = submitPromptTurn(loop, {
      role: 'user',
      content: [{ type: 'text', text: 'continue the goal' }],
      attributes: { origin: { kind: 'system_trigger', name: 'goal_continuation' } as PromptOrigin },
    }).turn;
    await system.result;
    const user = submitTurn(loop, 'hi').turn;
    await user.result;
    subscription.dispose();

    expect(prompts).toEqual(['continue the goal', 'hi']);
  });

  it('carries the turn.started prompt for subagent system triggers', async () => {
    const prompts: Array<string | undefined> = [];
    const subscription = onProjected(ctx, 'turn.started', (event) => {
      prompts.push(event.prompt);
    });
    model().script(say('scanned'));

    const subagent = submitPromptTurn(loop, {
      role: 'user',
      content: [{ type: 'text', text: 'scan the repo' }],
      attributes: { origin: { kind: 'system_trigger', name: 'subagent' } as PromptOrigin },
    }).turn;
    await subagent.result;
    subscription.dispose();

    expect(prompts).toEqual(['scan the repo']);
  });

  it('carries kimi-file prompt attachments on turn.started, falling back to the URL file id', async () => {
    const payloads: Array<TurnStartedPayload['promptAttachments']> = [];
    const subscription = onProjected(ctx, 'turn.started', (event) => {
      payloads.push(event.promptAttachments);
    });
    model().script(say('seen'));

    const turn = submitPromptTurn(loop, {
      role: 'user',
      content: [
        {
          type: 'image_url',
          imageUrl: { url: 'kimi-file://file_1', id: 'file_1', name: 'photo.png' },
        },
        {
          type: 'video_url',
          videoUrl: { url: 'kimi-file://file_2', id: 'file_2', name: 'clip.mp4' },
        },
        { type: 'image_url', imageUrl: { url: 'kimi-file://file_3' } },
        {
          type: 'image_url',
          imageUrl: { url: 'kimi-file://file_4', id: 'other' },
        },
        { type: 'image_url', imageUrl: { url: 'data:image/png;base64,AAAA' } },
        {
          type: 'image_url',
          imageUrl: { url: 'ms://provider-blob', id: 'prov_1' },
        },
        { type: 'text', text: 'look' },
      ],
      attributes: { origin: { kind: 'user' } },
    }).turn;
    await turn.result;
    subscription.dispose();

    expect(payloads).toEqual([
      [
        { kind: 'image', fileId: 'file_1', name: 'photo.png' },
        { kind: 'video', fileId: 'file_2', name: 'clip.mp4' },
        { kind: 'image', fileId: 'file_3' },
      ],
    ]);
  });

  it('carries origin file attachments on turn.started promptAttachments', async () => {
    const payloads: Array<TurnStartedPayload['promptAttachments']> = [];
    const subscription = onProjected(ctx, 'turn.started', (event) => {
      payloads.push(event.promptAttachments);
    });
    model().script(say('seen'));

    const turn = submitPromptTurn(loop, {
      role: 'user',
      content: [
        { type: 'image_url', imageUrl: { url: 'kimi-file://file_1', id: 'file_1' } },
        { type: 'text', text: 'summarize' },
      ],
      attributes: { origin: {
        kind: 'user',
        attachments: [
          {
            name: 'report.pdf',
            mediaType: 'application/pdf',
            size: 42,
            path: '/data/report.pdf',
          },
        ],
      } as PromptOrigin },
    }).turn;
    await turn.result;
    subscription.dispose();

    expect(payloads).toEqual([
      [
        { kind: 'image', fileId: 'file_1' },
        {
          kind: 'file',
          name: 'report.pdf',
          mediaType: 'application/pdf',
          size: 42,
          path: '/data/report.pdf',
        },
      ],
    ]);
  });

  it('carries skill activation file attachments on turn.started promptAttachments', async () => {
    const payloads: Array<TurnStartedPayload['promptAttachments']> = [];
    const subscription = onProjected(ctx, 'turn.started', (event) => {
      payloads.push(event.promptAttachments);
    });
    model().script(say('seen'));

    const turn = submitPromptTurn(loop, {
      role: 'user',
      content: [{ type: 'text', text: 'User activated the skill "check".' }],
      attributes: { origin: {
        kind: 'skill_activation',
        activationId: 'act_1',
        skillName: 'check',
        trigger: 'user-slash',
        attachments: [
          {
            name: 'note.txt',
            mediaType: 'text/plain',
            size: 21,
            path: '/data/note.txt',
          },
        ],
      } as PromptOrigin },
    }).turn;
    await turn.result;
    subscription.dispose();

    expect(payloads).toEqual([
      [{ kind: 'file', name: 'note.txt', mediaType: 'text/plain', size: 21, path: '/data/note.txt' }],
    ]);
  });

  it('settles the waiter of a notification-seeded turn', async () => {
    model().script(say('seeded answer'));
    loop.notify({
      message: {
        role: 'user',
        id: 'seed-1',
        content: [{ type: 'text', text: 'wake up' }],
      },
    });
    await vi.waitFor(() => {
      expect(loop.promptSnapshot('seed-1')).toBeDefined();
    });
    await expect(waitForPrompt(loop, 'seed-1', 'settled')).resolves.toMatchObject({
      state: 'completed',
    });
    await loop.settled();
  });
});

describe('turn telemetry', () => {
  const model = useTestkitModel();
  it('emits turn_started and turn_ended with mode and protocol on completion', async () => {
    const records: TelemetryRecord[] = [];
    const local = await openTestAgent({ model: model() }, { telemetry: recordingTelemetry(records) });
    try {
      local.get(IAgentLoopService).update({ activeToolNames: [] });
      model().script(say('hi'));
      await local.rpc.prompt({ input: [{ type: 'text', text: 'Hello' }] });
      await local.untilTurnEnd();

      expect(records).toContainEqual({
        event: 'turn_started',
        properties: {
          turn_id: 0,
          agent_id: 'main',
          mode: 'agent',
          model: 'mock-model',
          provider_type: 'kimi',
          protocol: 'openai',
          thinking_effort: 'off',
          enabled_plugins: '',
        },
      });
      expect(records).toContainEqual({
        event: 'turn_ended',
        properties: expect.objectContaining({
          turn_id: 0,
          reason: 'completed',
          duration_ms: expect.any(Number),
          mode: 'agent',
          provider_type: 'kimi',
          protocol: 'openai',
          thinking_effort: 'off',
        }),
      });
      expect(records.some((record) => record.event === 'turn_interrupted')).toBe(false);
    } finally {
      await local.dispose();
    }
  });

  it('reports enabled plugins on turn_started and turn_ended', async () => {
    const records: TelemetryRecord[] = [];
    const local = await openTestAgent({ model: model() },
      { telemetry: recordingTelemetry(records) },
      appService(
        IPluginService,
        stubPluginService({ sessionStarts: [], enabledPluginIds: ['alpha', 'zeta'] }),
      ),
    );
    try {
      local.get(IAgentLoopService).update({ activeToolNames: [] });
      model().script(say('hi'));
      await local.rpc.prompt({ input: [{ type: 'text', text: 'Hello' }] });
      await local.untilTurnEnd();

      expect(records).toContainEqual({
        event: 'turn_started',
        properties: expect.objectContaining({
          turn_id: 0,
          enabled_plugins: 'alpha,zeta',
        }),
      });
      expect(records).toContainEqual({
        event: 'turn_ended',
        properties: expect.objectContaining({
          turn_id: 0,
          enabled_plugins: 'alpha,zeta',
        }),
      });
    } finally {
      await local.dispose();
    }
  });

  it('keeps turn telemetry aligned with the request config across pre-step changes', async () => {
    const records: TelemetryRecord[] = [];
    const local = await openTestAgent({ model: model() }, { telemetry: recordingTelemetry(records) });
    try {
      const localLoop = local.get(IAgentLoopService);
      const localProfile = local.get(IAgentLoopService);
      local.configure({
        modelCapabilities: {
          image_in: false,
          video_in: false,
          audio_in: false,
          thinking: true,
          tool_use: true,
          maxContextSize: 1_000_000,
        },
      });
      localProfile.update({ activeToolNames: [] });
      localProfile.setThinking('on');
      localLoop.addLoopHook({
        id: 'test-change-thinking',
        point: 'step.starting',
        hook: () => {
          localProfile.setThinking('off');
        },
      });
      model().script(say('hi'));

      await local.rpc.prompt({ input: [{ type: 'text', text: 'Hello' }] });
      await local.untilTurnEnd();

      expect(records).toContainEqual({
        event: 'turn_started',
        properties: expect.objectContaining({ turn_id: 0, thinking_effort: 'on' }),
      });
      expect(records).toContainEqual({
        event: 'turn_ended',
        properties: expect.objectContaining({ turn_id: 0, thinking_effort: 'on' }),
      });
    } finally {
      await local.dispose();
    }
  });

  it('attaches the latest request request id to turn_ended', async () => {
    const records: TelemetryRecord[] = [];
    const local = await openTestAgent({ model: model() }, { telemetry: recordingTelemetry(records) });
    try {
      local.get(IAgentLoopService).update({ activeToolNames: [] });
      model().script({ ...say('hi'), headers: { 'x-request-id': 'trace-turn-1', 'x-trace-id': 'trace-turn-1' } });
      await local.rpc.prompt({ input: [{ type: 'text', text: 'Hello' }] });
      await local.untilTurnEnd();

      expect(records).toContainEqual({
        event: 'turn_ended',
        properties: expect.objectContaining({
          turn_id: 0,
          reason: 'completed',
          request_id: 'trace-turn-1',
        }),
      });
    } finally {
      await local.dispose();
    }
  });

  it('clears the ambient request id when the turn ends', async () => {
    const records: TelemetryRecord[] = [];
    const local = await openTestAgent({ model: model() }, { telemetry: recordingTelemetry(records) });
    try {
      local.get(IAgentLoopService).update({ activeToolNames: [] });
      model().script({ ...say('hi'), headers: { 'x-request-id': 'trace-turn-clear', 'x-trace-id': 'trace-turn-clear' } });
      await local.rpc.prompt({ input: [{ type: 'text', text: 'Hello' }] });
      await local.untilTurnEnd();

      expect(local.get(ITelemetryService).getContext()['request_id']).toBeUndefined();
    } finally {
      await local.dispose();
    }
  });

  it('does not reuse the previous step trace when a step hook fails before a request', async () => {
    const records: TelemetryRecord[] = [];
    const local = await openTestAgent({ model: model() }, { telemetry: recordingTelemetry(records) });
    try {
      const localLoop = local.get(IAgentLoopService);
      local.get(IAgentLoopService).update({ activeToolNames: [] });
      localLoop.addLoopHook({
        id: 'test-continue-after-first-step',
        point: 'step.stopping',
        blocking: false,
        hook: (hookCtx) => {
          if (hookCtx.step !== 1) return;
          localLoop.notify();
        },
      });
      localLoop.addLoopHook({
        id: 'test-fail-before-second-request',
        point: 'step.starting',
        onFailure: 'block',
        hook: (hookCtx) => {
          if (hookCtx.turnId === 1 && hookCtx.step === 1) throw new Error('before step failed');
        },
      });
      model().script({ ...say('first'), headers: { 'x-request-id': 'trace-step-1', 'x-trace-id': 'trace-step-1' } });

      await local.rpc.prompt({ input: [{ type: 'text', text: 'Hello' }] });
      await local.untilTurnEnd();
      await local.untilTurnEnd();

      expect(model().requests()).toHaveLength(1);
      const ended = records.filter((record) => record.event === 'turn_ended');
      expect(ended).toHaveLength(2);
      expect(ended[0]?.properties).toMatchObject({ reason: 'completed', request_id: 'trace-step-1' });
      expect(ended[1]?.properties).toMatchObject({ reason: 'failed' });
      expect(ended[1]?.properties?.['request_id']).toBeUndefined();
      expect(records.find((record) => record.event === 'turn_interrupted')?.properties?.['request_id']).toBeUndefined();
    } finally {
      await local.dispose();
    }
  });

  it('emits turn_interrupted with interrupt_reason filtered and turn_ended failed', async () => {
    const records: TelemetryRecord[] = [];
    const local = await openTestAgent({ model: model() }, { telemetry: recordingTelemetry(records) });
    try {
      model().script({ ...finishWith('filtered', say('blocked')), headers: { 'x-request-id': 'trace-turn-2', 'x-trace-id': 'trace-turn-2' } });
      await local.rpc.prompt({ input: [{ type: 'text', text: 'Hello' }] });
      await local.untilTurnEnd();

      expect(records).toContainEqual({
        event: 'turn_interrupted',
        properties: expect.objectContaining({
          turn_id: 0,
          at_step: 1,
          mode: 'agent',
          interrupt_reason: 'filtered',
          provider_type: 'kimi',
          protocol: 'openai',
          request_id: 'trace-turn-2',
        }),
      });
      expect(records).toContainEqual({
        event: 'turn_ended',
        properties: expect.objectContaining({
          turn_id: 0,
          reason: 'failed',
          mode: 'agent',
          error_type: 'provider.filtered',
          request_id: 'trace-turn-2',
        }),
      });
    } finally {
      await local.dispose();
    }
  });

  it('carries the last step request id on the turn.ended event payload', async () => {
    const local = await openTestAgent({ model: model() });
    try {
      local.get(IAgentLoopService).update({ activeToolNames: [] });
      const ended = collectProjected(local, 'turn.ended');
      model().script({ ...say('hi'), headers: { 'x-request-id': 'trace-payload-completed', 'x-trace-id': 'trace-payload-completed' } });
      await local.rpc.prompt({ input: [{ type: 'text', text: 'Hello' }] });
      await local.untilTurnEnd();

      expect(ended).toHaveLength(1);
      expect(ended[0]!.requestId).toBe('trace-payload-completed');
      const record = (await local.persistedWireRecords()).find(
        (entry) => entry.type === 'turn.ended',
      );
      expect(record).toMatchObject({ requestId: 'trace-payload-completed' });
    } finally {
      await local.dispose();
    }
  });

  testWithProvider('persists the model and request ID for each reply step by default', async ({ agent, model }) => {
    model.script({ ...say('Done'), headers: { 'x-trace-id': 'example-request' } });
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'Hello' }] });
    await agent.untilTurnEnd();
    const record = (await agent.persistedWireRecords()).find((entry) => entry.type === 'turn.ended');
    expect(record?.['requestId']).toBe('example-request');
    expect(record?.['modelSteps']).toStrictEqual([{
      step: 1,
      role: 'step',
      model: 'mock-model',
      provider: 'openai',
      isKfc: false,
      requestId: 'example-request',
    }]);
  });

  it('carries the in-flight request id on the turn.ended payload when the turn fails', async () => {
    const local = await openTestAgent({ model: model() });
    try {
      local.get(IAgentLoopService).update({ activeToolNames: [] });
      const ended = collectProjected(local, 'turn.ended');
      model().script({ ...finishWith('filtered', say('blocked')), headers: { 'x-request-id': 'trace-payload-failed', 'x-trace-id': 'trace-payload-failed' } });
      await local.rpc.prompt({ input: [{ type: 'text', text: 'Hello' }] });
      await local.untilTurnEnd();

      expect(ended).toHaveLength(1);
      expect(ended[0]!.reason).toBe('failed');
      expect(ended[0]!.requestId).toBe('trace-payload-failed');
    } finally {
      await local.dispose();
    }
  });

  it('clears the in-flight request id on the turn.ended payload when the turn is cancelled', async () => {
    model().script(held('cancelled', { ...say('unreached'), headers: { 'x-trace-id': 'trace-payload-cancelled' } }));
    const local = await openTestAgent({ model: model() });
    try {
      const ended = collectProjected(local, 'turn.ended');
      const prompt = local.rpc
        .prompt({ input: [{ type: 'text', text: 'Hello' }] })
        .catch(() => undefined);
      await model().hold('cancelled').reached();
      const turnEnd = local.untilTurnEnd();
      local.get(IAgentLoopService).cancel({ turnId: 0 }, new Error('stop'));
      await turnEnd;
      await prompt;

      expect(ended).toHaveLength(1);
      expect(ended[0]!.reason).toBe('cancelled');
      expect(ended[0]!.requestId).toBeUndefined();
    } finally {
      await local.dispose();
    }
  });

  it('omits the request id on the turn.ended payload when the turn saw none', async () => {
    const local = await openTestAgent({ model: model() });
    try {
      local.get(IAgentLoopService).update({ activeToolNames: [] });
      const ended = collectProjected(local, 'turn.ended');
      model().script(say('hi'));
      await local.rpc.prompt({ input: [{ type: 'text', text: 'Hello' }] });
      await local.untilTurnEnd();

      expect(ended).toHaveLength(1);
      expect(ended[0]!.requestId).toBeUndefined();
      const record = (await local.persistedWireRecords()).find(
        (entry) => entry.type === 'turn.ended',
      );
      expect(record).not.toHaveProperty('requestId');
    } finally {
      await local.dispose();
    }
  });

  it('does not leak a compaction request request id into the turn.ended payload', async () => {
    const local = await openTestAgent({ model: model() });
    try {
      local.get(IAgentLoopService).update({ activeToolNames: [] });
      const ended = collectProjected(local, 'turn.ended');
      model().script({ ...say('first'), headers: { 'x-request-id': 'trace-turn-one', 'x-trace-id': 'trace-turn-one' } });
      await local.rpc.prompt({ input: [{ type: 'text', text: 'Hello' }] });
      await local.untilTurnEnd();

      local.appendExchange(2, 'old user two', 'old assistant two', 80);
      model().lane('compaction').script({ ...say('Compacted summary.'), headers: { 'x-request-id': 'trace-compaction', 'x-trace-id': 'trace-compaction' } });
      expect(local.get(IAgentFullCompactionService).begin({ source: 'manual' })).toBe(true);
      await local.get(IAgentFullCompactionService).compacting?.promise;

      model().script(say('second'));
      await local.rpc.prompt({ input: [{ type: 'text', text: 'Again' }] });
      await local.untilTurnEnd();

      expect(ended).toHaveLength(2);
      expect(ended[0]!.requestId).toBe('trace-turn-one');
      expect(ended[1]!.requestId).toBeUndefined();
    } finally {
      await local.dispose();
    }
  });

  it('emits turn_ended with error_type for an uncoded failure', async () => {
    const records: TelemetryRecord[] = [];
    const local = await openTestAgent({ model: model() }, { telemetry: recordingTelemetry(records) }, permissionModeServices('yolo'));
    try {
      const workTool: AgentCoreTool = stubNativeTool({
  name: 'Work',
  description: 'Pretend to work.',
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  prepared: { approvalRule: 'Work' },
  execute: async () => ({ output: 'should never run' }),
});
      local.get(IAgentToolRegistryService).register(workTool);
      local.get(IAgentLoopService).update({ activeToolNames: ['Work'] });
      const subscription = local.get(IAgentToolExecutorService).registerHook({
        beforeExecute: () => {
          throw new Error('beforeExecute blew up');
        },
      });
      model().script(reply(say('working'), call('Work', {}, { id: 'call-work-1' })));
      await local.rpc.prompt({ input: [{ type: 'text', text: 'use the tool' }] });
      await local.untilTurnEnd();
      subscription.dispose();

      expect(records).toContainEqual({
        event: 'turn_ended',
        properties: expect.objectContaining({
          turn_id: 0,
          reason: 'failed',
          error_type: 'internal',
        }),
      });
    } finally {
      await local.dispose();
    }
  });

  it.each([
    ['user_cancelled', () => userCancellationReason()],
    ['aborted', () => new Error('stop')],
  ] as const)(
    'emits turn_interrupted with interrupt_reason %s on cancellation',
    async (expected, makeReason) => {
      const records: TelemetryRecord[] = [];
      const local = await openTestAgent({ model: model() }, { telemetry: recordingTelemetry(records) });
      try {
        const localLoop = local.get(IAgentLoopService);
        let stepStarted!: () => void;
        const started = new Promise<void>((resolve) => {
          stepStarted = resolve;
        });
        localLoop.addLoopHook({
          id: 'test-hang',
          point: 'step.starting',
          hook: async (_hookCtx, signal) => {
            stepStarted();
            await new Promise<void>((_, reject) => {
              signal.addEventListener('abort', () => reject(signal.reason), {
                once: true,
              });
            });
          },
        });

        await local.restorePersisted();
        const turn = submitTurn(localLoop, 'hang').turn;
        await started;
        localLoop.cancel({ turnId: turn.id }, makeReason());
        await expect(turn.result).resolves.toMatchObject({ type: 'cancelled' });

        expect(records).toContainEqual({
          event: 'turn_interrupted',
          properties: expect.objectContaining({ turn_id: 0, interrupt_reason: expected, mode: 'agent' }),
        });
        expect(records).toContainEqual({
          event: 'turn_ended',
          properties: expect.objectContaining({ reason: 'cancelled' }),
        });
      } finally {
        await local.dispose();
      }
    },
  );
});

describe('interruption reminder', () => {
  const model = useTestkitModel();
  const newModel = useTestkitModels();
  let ctx: TestAgentContext;
  let loop: IAgentLoopService;

  beforeEach(async () => {
    ctx = createTestAgent({ model: model() });
    await ctx.open();
    loop = ctx.get(IAgentLoopService);
    await ctx.restorePersisted();
  });

  afterEach(async () => {
    try {
      await ctx.expectResumeMatches();
    } finally {
      await ctx.dispose();
    }
  });

  function cancelOnFirstDelta(): IDisposable {
    return onProjected(ctx, 'assistant.delta', () => {
      loop.cancel();
    });
  }

  function remindersIn(target: TestAgentContext): ContextMessage[] {
    return target.contextData().history.filter(
      (message) =>
        message.origin?.kind === 'injection' && message.origin.variant === 'interruption',
    );
  }

  function interruptionReminders(): ContextMessage[] {
    return remindersIn(ctx);
  }

  function contentPartRecordsIn(target: TestAgentContext): number {
    return target.allEvents.filter(
      (entry) =>
        entry.type === '[wire]' &&
        entry.event === 'context.append_loop_event' &&
        (entry.args as { event?: { type?: string } }).event?.type === 'content.part',
    ).length;
  }

  it('preserves the partial stream and appends one reminder before turn.ended', async () => {
    model().script(held('rest', reply(say('partial answer'), say(' more')), 1));
    const subscription = cancelOnFirstDelta();
    const turn = submitTurn(loop, 'Hello').turn;
    await expect(turn.result).resolves.toMatchObject({ type: 'cancelled' });
    subscription.dispose();

    expect(ctx.contextData().history.slice(0, 2)).toEqual([
      expect.objectContaining({ role: 'user', content: [{ type: 'text', text: 'Hello' }] }),
      {
        role: 'assistant',
        content: [{ type: 'text', text: 'partial answer' }],
        providerMessageId: 'testkit-0',
        toolCalls: [],
        usage: expect.objectContaining({ source: 'estimated', inputOther: expect.any(Number), output: expect.any(Number) }),
      },
    ]);
    expect(interruptionReminders()).toHaveLength(1);
    expect(interruptionReminders()[0]!.content).toEqual([
      {
        type: 'text',
        text: '<system-reminder>\nThe previous turn was interrupted by the user before completion; any partial output shown above is incomplete. The user\'s next message continues the conversation.\n</system-reminder>',
      },
    ]);
    expect(ctx.contextData().history.indexOf(interruptionReminders()[0]!)).toBe(2);
    const wire = ctx.allEvents.filter((entry) => entry.type === '[wire]');
    const reminderAt = wire.findIndex((entry) => {
      if (entry.event !== 'context.append_message') return false;
      const origin = (entry.args as { message?: ContextMessage }).message?.origin;
      return origin?.kind === 'injection' && origin.variant === 'interruption';
    });
    const endedAt = wire.findIndex((entry) => entry.event === 'turn.ended');
    expect(reminderAt).toBeGreaterThanOrEqual(0);
    expect(endedAt).toBeGreaterThan(reminderAt);

    const cancelRecord = ctx.allEvents.find(
      (entry) => entry.type === '[wire]' && entry.event === 'turn.cancel',
    );
    expect(cancelRecord?.args).toMatchObject({
      turnId: 0,
      target: 'active',
      reason: 'user_cancelled',
    });
    const turnEnded = committedTurnEnds(ctx.allEvents)[0];
    expect(turnEnded).toMatchObject({
      reason: 'cancelled',
      interruptReason: 'user_cancelled',
    });
    expect(contentPartRecordsIn(ctx)).toBe(1);

    model().script(say('second answer'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Next' }] });
    await ctx.untilTurnEnd();

    expect(interruptionReminders()).toHaveLength(1);
    expect(ctx.contextData().history.indexOf(interruptionReminders()[0]!)).toBe(2);
  });

  it('writes one active cancellation when cancel repeats before the turn settles', async () => {
    model().script(held('rest', reply(say('partial answer'), say(' more')), 1));
    const results: boolean[] = [];
    let cancelled = false;
    const subscription = onProjected(ctx, 'assistant.delta', () => {
      if (cancelled) return;
      cancelled = true;
      results.push(loop.cancel(), loop.cancel());
    });
    const turn = submitTurn(loop, 'Hello').turn;
    await expect(turn.result).resolves.toMatchObject({ type: 'cancelled' });
    subscription.dispose();
    expect(results).toEqual([true, true]);
    expect(interruptionReminders()).toHaveLength(1);
    expect(
      ctx.allEvents.filter(
        (entry) => entry.type === '[wire]' && entry.event === 'turn.cancel',
      ),
    ).toHaveLength(1);
    model().script(say('second answer'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Next' }] });
    await ctx.untilTurnEnd();
    expect(interruptionReminders()).toHaveLength(1);
  });

  it('preserves the partial stream but appends no reminder on programmatic abort', async () => {
    model().script(held('rest', reply(say('partial answer'), say(' more')), 1));
    const subscription = onProjected(ctx, 'assistant.delta', () => {
      loop.cancel(undefined, new Error('stop'));
    });
    const turn = submitTurn(loop, 'Hello').turn;
    await expect(turn.result).resolves.toMatchObject({ type: 'cancelled' });
    subscription.dispose();

    expect(ctx.contextData().history).toContainEqual({
      role: 'assistant',
      content: [{ type: 'text', text: 'partial answer' }],
      providerMessageId: 'testkit-0',
      toolCalls: [],
      usage: expect.objectContaining({ source: 'estimated', inputOther: expect.any(Number), output: expect.any(Number) }),
    });
    expect(interruptionReminders()).toHaveLength(0);

    const cancelRecord = ctx.allEvents.find(
      (entry) => entry.type === '[wire]' && entry.event === 'turn.cancel',
    );
    expect(cancelRecord?.args).toMatchObject({ target: 'active', reason: 'aborted' });
    const turnEnded = committedTurnEnds(ctx.allEvents)[0];
    expect(turnEnded).toMatchObject({ reason: 'cancelled', interruptReason: 'aborted' });
  });

  it('does not stack a second reminder without an intervening message', async () => {
    model().script(say('partial answer'));
    const subscription = cancelOnFirstDelta();
    const turn = submitTurn(loop, 'Hello').turn;
    await expect(turn.result).resolves.toMatchObject({ type: 'cancelled' });
    subscription.dispose();
    expect(interruptionReminders()).toHaveLength(1);

    ctx.get(IEventBus).publish(
      new CoreLoopEvent({
        agentId: 'main',
        event: {
          type: 'turn.ended', promptIds: [],
          turnId: 99,
          outcome: { type: 'aborted', reason: userCancellationReason() },
        },
      }),
    );

    model().script(say('second answer'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Next' }] });
    await ctx.untilTurnEnd();
    expect(interruptionReminders()).toHaveLength(1);
  });

  it('appends no reminder when a queued turn is user-cancelled before starting', async () => {
    let release!: () => void;
    let armed = true;
    let signalEntered!: () => void;
    const entered = new Promise<void>((resolve) => {
      signalEntered = resolve;
    });
    loop.addLoopHook({
      id: 'test-hang-queued-cancel',
      point: 'step.starting',
      hook: async () => {
        if (!armed) return;
        armed = false;
        signalEntered();
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      },
    });

    const active = submitTurn(loop, 'active').turn;
    const queued = submitTurn(loop, 'queued').turn;
    expect(queued.cancel()).toBe(true);
    await expect(queued.result).resolves.toMatchObject({ type: 'cancelled', steps: 0 });
    expect(interruptionReminders()).toHaveLength(0);
    await entered;
    release();
    loop.cancel({ turnId: active.id });
    await expect(active.result).resolves.toMatchObject({ type: 'cancelled' });

    expect(interruptionReminders()).toHaveLength(1);

    model().script(say('second answer'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Next' }] });
    await ctx.untilTurnEnd();
    expect(interruptionReminders()).toHaveLength(1);
  });

  it('sends the reminder recorded on the cancelled turn ahead of the next user message', async () => {
    model().script(held('rest', reply(say('partial answer'), say(' more')), 1));
    const subscription = cancelOnFirstDelta();
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Hello' }] });
    await ctx.untilTurnEnd();
    subscription.dispose();
    modelInputs(model());

    model().script(say('second answer'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Next' }] });
    await ctx.untilTurnEnd();

    expect(lastModelInput(model())).toMatchInlineSnapshot(`
      messages:
        <last>
        assistant: text "partial answer"
        user: text "<system-reminder>\\nThe previous turn was interrupted by the user before completion; any partial output shown above is incomplete. The user's next message continues the conversation.\\n</system-reminder>"
        user: text "Next"
    `);
  });

  it('undo removes a pending interruption with its cancelled turn', async () => {
    model().script(say('partial answer'));
    const subscription = cancelOnFirstDelta();
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Hello' }] });
    await ctx.untilTurnEnd();
    subscription.dispose();
    expect(interruptionReminders()).toHaveLength(1);

    model().expectCacheBreak('undo rewrites the history', { at: 'history' });
    await ctx.undoHistory(1);

    expect(ctx.contextData().history).toEqual([]);
    await ctx.expectResumeMatches();

    model().script(say('second answer'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Next' }] });
    await ctx.untilTurnEnd();
    expect(interruptionReminders()).toHaveLength(0);
  });

  it('keeps an interruption reminder when undo only removes a later turn', async () => {
    model().script(say('partial answer'));
    const subscription = cancelOnFirstDelta();
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Hello' }] });
    await ctx.untilTurnEnd();
    subscription.dispose();
    const interruptedHistory = ctx.contextData().history;

    model().script(say('second answer'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Next' }] });
    await ctx.untilTurnEnd();

    await ctx.undoHistory(1);

    expect(ctx.contextData().history).toEqual(interruptedHistory);
    expect(interruptionReminders()).toHaveLength(1);
    await ctx.expectResumeMatches();

    await ctx.undoHistory(1);

    expect(ctx.contextData().history).toEqual([]);
  });

  it('retry continues after an assistant response without appending a user message', async () => {
    model().script(say('first answer'));
    const first = submitTurn(loop, 'Hello').turn;
    await expect(first.result).resolves.toMatchObject({ type: 'completed' });
    const usersBefore = ctx.contextData().history.filter((message) => message.role === 'user');

    model().script(say('retried answer'));
    const result = await loop.retry();

    expect(result).toMatchObject({ type: 'completed' });
    expect(model().requests()).toHaveLength(2);
    expect(ctx.contextData().history.filter((message) => message.role === 'user')).toEqual(usersBefore);
    await ctx.expectResumeMatches();
  });

  it('drops unsigned thinking but keeps signed thinking on user cancel', async () => {
    model().script(held('rest', reply(think('pondering'), say('answer')), 1));
    const subscription = onProjected(ctx, 'thinking.delta', () => {
      loop.cancel();
    });
    const turn = submitTurn(loop, 'Hello').turn;
    await expect(turn.result).resolves.toMatchObject({ type: 'cancelled' });
    subscription.dispose();

    const thinkParts = ctx
      .contextData()
      .history.flatMap((message) => message.content)
      .filter((part) => part.type === 'think');
    expect(thinkParts).toEqual([]);
    expect(interruptionReminders()).toHaveLength(1);

    model().script(held('end', reply(thinkSigned('seg', 'sig'), say('partial answer')), 2));
    const second = onProjected(ctx, 'assistant.delta', () => {
      loop.cancel();
    });
    const secondTurn = submitTurn(loop, 'Again').turn;
    await expect(secondTurn.result).resolves.toMatchObject({ type: 'cancelled' });
    second.dispose();
    expect(interruptionReminders()).toHaveLength(2);

    expect(ctx.contextData().history).toContainEqual({
      role: 'assistant',
      content: [
        { type: 'think', think: 'seg', encrypted: 'sig', detailsIndex: 0, reasoningKey: 'reasoning_details' },
        { type: 'text', text: 'partial answer' },
      ],
      providerMessageId: 'testkit-1',
      toolCalls: [],
      usage: expect.objectContaining({ source: 'estimated', inputOther: expect.any(Number), output: expect.any(Number) }),
    });
    model().script(say('continued answer'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'continue' }] });
    await ctx.untilTurnEnd();
    expect(interruptionReminders()).toHaveLength(2);
  });

  it('records no partial content when the stream only produced whitespace', async () => {
    model().script(held('rest', reply(say('  '), say('answer')), 1));
    const subscription = cancelOnFirstDelta();
    const turn = submitTurn(loop, 'Hello').turn;
    await expect(turn.result).resolves.toMatchObject({ type: 'cancelled' });
    subscription.dispose();

    expect(contentPartRecordsIn(ctx)).toBe(0);
    expect(ctx.contextData().history.slice(0, 1)).toEqual([
      expect.objectContaining({ role: 'user' }),
    ]);
    expect(interruptionReminders()).toHaveLength(1);
    model().script(say('continued answer'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'continue' }] });
    await ctx.untilTurnEnd();
    expect(interruptionReminders()).toHaveLength(1);
  });

  it('retry after cancellation does not add another reminder or retry user message', async () => {
    model().script(say('partial answer'));
    const subscription = cancelOnFirstDelta();
    const firstTurn = submitTurn(loop, 'Hello').turn;
    await expect(firstTurn.result).resolves.toMatchObject({ type: 'cancelled' });
    subscription.dispose();
    expect(interruptionReminders()).toHaveLength(1);
    const usersBefore = ctx.contextData().history.filter((message) => message.role === 'user');

    model().script(say('retried answer'));
    const result = await loop.retry();

    expect(result).toMatchObject({ type: 'completed' });
    expect(interruptionReminders()).toHaveLength(1);
    expect(ctx.contextData().history.filter((message) => message.role === 'user')).toEqual(usersBefore);
    await ctx.expectResumeMatches();
  });

  it('renders a new interruption reminder after an intervening completed turn', async () => {
    model().script(say('first partial answer'));
    const first = cancelOnFirstDelta();
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'first prompt' }] });
    await ctx.untilTurnEnd();
    first.dispose();

    model().script(say('completed answer'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'completed prompt' }] });
    await ctx.untilTurnEnd();
    expect(interruptionReminders()).toHaveLength(1);

    model().script(say('second partial answer'));
    const second = cancelOnFirstDelta();
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'second prompt' }] });
    await ctx.untilTurnEnd();
    second.dispose();
    expect(interruptionReminders()).toHaveLength(2);

    model().script(say('final answer'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'final prompt' }] });
    await ctx.untilTurnEnd();
    expect(interruptionReminders()).toHaveLength(2);
  });

  it('does not duplicate recorded content when cancelled during tool execution', async () => {
    const localModel = newModel();
    const local = await openTestAgent({ model: localModel }, permissionModeServices('yolo'));
    const releaseSlowTool = deferred();
    await local.restorePersisted();
    try {
      const slowToolStarted = registerAbortableWorkTool(local, releaseSlowTool.promise);
      const localLoop = local.get(IAgentLoopService);
      localModel.script(reply(say('working'), call('Work', {}, { id: 'call-work-1', invalid: true })));
      localModel.script(reply(say('still working'), call('Work', {}, { id: 'call-work-2', invalid: true })));
      const turn = submitTurn(localLoop, 'do work').turn;
      await slowToolStarted.promise;
      localLoop.cancel({ turnId: turn.id });
      localLoop.cancel({ turnId: turn.id });
      await expect(turn.result).resolves.toMatchObject({ type: 'cancelled' });

      expect(contentPartRecordsIn(local)).toBe(2);
      expect(remindersIn(local)).toHaveLength(1);

      const loopEvents = local.allEvents
        .filter((entry) => entry.type === '[wire]' && entry.event === 'context.append_loop_event')
        .map((entry) => (entry.args as { event: LoopRecordedEvent }).event);
      const toolCalls = loopEvents.filter((event) => event.type === 'tool.call');
      const toolResults = loopEvents.filter((event) => event.type === 'tool.result');
      for (const call of toolCalls) {
        expect(
          toolResults.some(
            (result) => result.toolCallId === call.toolCallId && result.parentUuid === call.uuid,
          ),
        ).toBe(true);
      }
      expect(toolResults.find((event) => event.toolCallId === 'call-work-1')?.result.durationMs).toEqual(
        expect.any(Number),
      );
      expect(toolResults.filter((event) => event.toolCallId === 'call-work-2')).toEqual([
        expect.objectContaining({
          result: {
            output: [{
              type: 'text',
              text: 'The user manually interrupted "Work" (and anything else running at the same time). This was a deliberate user action, not a system error, timeout, or capacity limit. Do not retry automatically or guess at the cause — wait for the user\'s next instruction.',
            }],
            isError: true,
          },
        }),
      ]);

      releaseSlowTool.resolve();
      local.newEvents();
      localModel.script(say('follow-up answer'));
      await local.rpc.prompt({ input: [{ type: 'text', text: 'again' }] });
      await local.untilTurnEnd();

      const history = local.contextData().history;
      expect(remindersIn(local)).toHaveLength(1);
      const reminderIndex = history.indexOf(remindersIn(local)[0]!);
      expect(history.slice(0, reminderIndex).some((message) => message.role === 'tool')).toBe(true);
      expect(history[reminderIndex + 1]).toMatchObject({
        role: 'user',
        content: [{ type: 'text', text: 'again' }],
      });
      expect(history.at(-1)).toMatchObject({
        role: 'assistant',
        content: [{ type: 'text', text: 'follow-up answer' }],
      });

      await local.expectResumeMatches();
    } finally {
      releaseSlowTool.resolve();
      await local.dispose();
    }
  });
});

describe('step timing split propagation', () => {
  const model = useTestkitModel();

  it('carries current timing and ignores a late outcome from an aborted turn', async () => {
    const firstStarted = deferred();
    const firstGate = deferred();
    const firstProduced = deferred();
    model().script(
      async () => {
        firstStarted.resolve();
        await firstGate.promise;
        const step = withUsage({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, say('old'));
        firstProduced.resolve();
        return step;
      },
      held('second', withUsage({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, say('new'))),
    );
    const ctx = await openTestAgent({ model: model() });
    try {
      const loop = ctx.get(IAgentLoopService);
      await ctx.restorePersisted();
      const first = submitTurn(loop, 'old').turn;
      await firstStarted.promise;
      const second = submitTurn(loop, 'new').turn;
      first.cancel(new Error('stop'));
      first.cancel(new Error('stop'));
      await expect(first.result).resolves.toMatchObject({ type: 'cancelled' });
      await model().hold('second').reached();

      firstGate.resolve();
      await firstProduced.promise;
      expect(model().request(0).state).toBe('aborted');
      const currentTiming = (loop as unknown as {
        active?: { current?: { timing?: unknown } };
      }).active?.current?.timing;
      expect(currentTiming).toBeUndefined();

      model().hold('second').release();
      await expect(second.result).resolves.toMatchObject({ type: 'completed' });
      const completed = wireStepEnds(ctx.allEvents).at(-1);
      expect(completed).toMatchObject({ llmFirstTokenLatencyMs: expect.any(Number) });
    } finally {
      firstGate.resolve();
      model().hold('second').release();
      await ctx.dispose();
    }
  });
});

describe('aborted step tool execution', () => {
  const model = useTestkitModel();
  it('accounts model usage when the step is aborted during tool execution', async () => {
    const ctx = createTestAgent(
      { model: model() },
      permissionModeServices('yolo'),
    );
    await ctx.restorePersisted();
    model().script(...abortedWorkReplies(true));
    try {
      const slowToolStarted = registerAbortableWorkTool(ctx);
      const goals = ctx.get(IAgentGoalService);
      await goals.createGoal({ objective: 'finish the task' });
      await goals.setBudgetLimits({ budgetLimits: { tokenBudget: 60 } });
      ctx.get(IEventBus).publish(
        new CoreLoopEvent({
          agentId: 'main',
          event: { type: 'step.started', turnId: 1, step: 1, stepId: 'synthetic-step-1' },
        }),
      );

      const loopService = ctx.get(IAgentLoopService);
      const { turn } = submitTurn(loopService, 'work');
      await slowToolStarted.promise;
      expect(model().requests().map((request) => request.tools.includes('Work'))).toEqual([false, false]);
      turn.cancel(new Error('cancelled by test'));

      await expect(turn.result).resolves.toMatchObject({ type: 'cancelled', steps: 2 });
      expect(ctx.usage.status()).toMatchObject({
        total: {
          inputOther: 107,
          output: 61,
          inputCacheRead: 0,
          inputCacheCreation: 0,
        },
        currentTurn: {
          inputOther: 107,
          output: 61,
          inputCacheRead: 0,
          inputCacheCreation: 0,
        },
      });
      expect(goals.getGoal().goal).toMatchObject({
        status: 'blocked',
        tokensUsed: 61,
        budget: { tokenBudgetReached: true },
      });
    } finally {
      await ctx.dispose();
    }
  });

  it('includes the programmatic abort reason when a tool execution is interrupted', async () => {
    const ctx = await openTestAgent(
      { model: model() },
      permissionModeServices('yolo'),
    );
    model().script(...abortedWorkReplies());
    let interrupted: { readonly reason: string; readonly message?: string } | undefined;
    const subscription = onProjected(ctx, 'turn.step.interrupted', (event) => {
      interrupted = event;
    });

    try {
      const slowToolStarted = registerAbortableWorkTool(ctx);
      const loopService = ctx.get(IAgentLoopService);
      await ctx.restorePersisted();
      const { turn } = submitTurn(loopService, 'work');
      await slowToolStarted.promise;
      turn.cancel(new Error('Tool execution timed out'));

      await expect(turn.result).resolves.toMatchObject({ type: 'cancelled', steps: 2 });
      expect(interrupted).toMatchObject({
        reason: 'aborted',
        message: 'Tool execution timed out',
      });
    } finally {
      subscription.dispose();
      await ctx.dispose();
    }
  });

  testWithProvider('consumes a message-less notification and settles its wake-up turn', async ({ agent, model }) => {
    let consumed = false;
    const loopService = agent.get(IAgentLoopService);
    await agent.restorePersisted();
    await loopService.initializeHistory([]);
    model.script(say('continued'));
    const handle = loopService.notify({ onConsume: () => { consumed = true; } });
    await loopService.settled();
    expect(handle.dropped).toBe(false);
    expect(consumed).toBe(true);
    expect(model.requests()).toHaveLength(1);
  });
});

describe('request metadata session_mode', () => {
  for (const { nonInteractive, expected } of [
    { nonInteractive: false, expected: 'interactive' },
    { nonInteractive: true, expected: 'non_interactive' },
  ] as const) {
    const sessionModeTest = it.extend<TestkitAgentFixtures>(
      testkitAgentFixtures(
        appService(
          IBootstrapService,
          stubBootstrap(
            '/tmp/kimi-code-agent-app-v2-test',
            process.env,
            nonInteractive ? { nonInteractive: true } : {},
          ),
        ),
      ),
    );

    sessionModeTest(`sends session_mode=${expected} on main and subagent requests`, async ({ agent, model }) => {
      await agent.restorePersisted();
      model.script(say('main reply'));
      await agent.rpc.prompt({ input: [{ type: 'text', text: 'hello' }] });
      await agent.untilTurnEnd();

      const subagents = agent.get(ISessionSubagentService);
      const plan = await subagents.planSpawn({ callerAgentId: 'main' });
      const spawned = await subagents.spawn({ callerAgentId: 'main', plan, prompt: 'do child work' });
      model.lane('subagent').script(say('child reply'));
      const childHandle = agent.get(IAgentLifecycleService).handleOf(spawned.agentId)!;
      const run = await subagents.run(
        agentContextOf(childHandle),
        { kind: 'prompt', prompt: 'do child work' },
        { signal: new AbortController().signal },
      );
      await expect(run.completion).resolves.toMatchObject({ summary: 'child reply' });

      expect(model.requests('main')[0]?.metadata).toMatchObject({
        agentRole: 'main',
        sessionMode: expected,
      });
      expect(model.requests('subagent')[0]?.metadata).toMatchObject({
        agentRole: 'subagent',
        sessionMode: expected,
      });
    });
  }
});

function submitTurn(loop: IAgentLoopService, text: string): ReturnType<typeof submitPromptTurn> {
  return submitPromptTurn(loop, {
    role: 'user',
    content: [{ type: 'text', text }],
    attributes: { origin: { kind: 'user' } },
  });
}

function userPrompt(text: string, promptId: string): UserMessage {
  return { role: 'user', content: [{ type: 'text', text }], attributes: { promptId, origin: { kind: 'user' } } };
}

function parkedLifecycleStub(): IAgentLifecycleService {
  return {
    _serviceBrand: undefined,
    onDidCreate: Event.None as Event<AgentContext>,
    onDidCreateScope: Event.None as Event<AgentScopeCreatedEvent>,
    onWillClose: Event.None as Event<AgentContext>,
    onDidClose: Event.None as Event<AgentContext>,
    create: () => Promise.reject(new Error('parked lifecycle stub')),
    ensureOpened: () => Promise.reject(new Error('parked lifecycle stub')),
    fork: () => Promise.reject(new Error('parked lifecycle stub')),
    get: () => undefined,
    list: () => [],
    remove: () => Promise.resolve(),
    handleOf: () => undefined,
    adopt: (handle) => agentContextOf(handle),
  };
}

function abortedWorkReplies(invalid = false): readonly ReplyStep[] {
  return [
    { input: 100, output: 50, cacheRead: 0, cacheWrite: 0 },
    { input: 7, output: 11, cacheRead: 0, cacheWrite: 0 },
  ].map((usage, index) => withResponseId(
    `response-${String(index + 1)}`,
    withUsage(usage, call('Work', {}, { id: `call-work-${String(index + 1)}`, invalid })),
  ));
}

function registerAbortableWorkTool(
  ctx: TestAgentContext,
  ignoreAbortGate?: Promise<void>,
): ReturnType<typeof deferred> {
  const slowToolStarted = deferred();
  let executions = 0;
  const tool: AgentCoreTool = stubNativeTool({
  name: 'Work',
  description: 'Run one fast operation and one cancellable operation.',
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  prepared: { approvalRule: 'Work', accesses: [] },
  execute: async ({ signal }) => {
        executions += 1;
        if (executions === 1) return { output: 'first step complete' };
        slowToolStarted.resolve();
        if (ignoreAbortGate !== undefined) {
          await ignoreAbortGate;
          return { output: 'second step late result' };
        }
        if (!signal.aborted) {
          await new Promise<void>((resolve) => {
            signal.addEventListener(
              'abort',
              () => {
                resolve();
              },
              { once: true },
            );
          });
        }
        return { output: 'second step cancelled' };
      },
});
  ctx.get(IAgentLoopService).update({ activeToolNames: ['Work'] });
  ctx.get(IAgentToolRegistryService).register(tool);
  return slowToolStarted;
}

function stallSessionMetadataWrites(ctx: { get<T>(id: ServiceIdentifier<T>): T }): { readonly release: () => void } {
  const store = ctx.get(IAtomicDocumentStore);
  const set = store.set.bind(store);
  const gate = deferred();
  vi.spyOn(store, 'set').mockImplementation(async (...args: Parameters<typeof store.set>) => {
    if (args[1] === 'state.json') await gate.promise;
    return set(...args);
  });
  return { release: gate.resolve };
}

function deferred(): { readonly promise: Promise<void>; readonly resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

describe('legacy turn event projector integration', () => {
  function collectAllProjected(ctx: TestAgentContext): ProjectedTurnEvent[] {
    const agentLoop = ctx.get(IAgentLoopService);
    const events: ProjectedTurnEvent[] = [];
    subscribeLegacyTurnEvents(ctx.get(IEventBus), {
      agentId: 'main',
      isTurnEnding: () => agentLoop.snapshot().turn?.ending === true,
      snapshot: () => agentLoop.snapshot(),
      onEvent: (event) => events.push(event),
    });
    return events;
  }

  testWithProvider(
    'projects turn.prompt before turn.started and turn.step.started with raw parts across normal, promptOnly, notify, and continue turns',
    async ({ agent, model }) => {
      await agent.restorePersisted();
      const agentLoop = agent.get(IAgentLoopService);
      const hookPart = {
        type: 'text' as const,
        text: '<hook_result hook_event="UserPromptSubmit">hook-context</hook_result>',
        meta: { contentType: 'text/xml', source: 'user prompt submit hook' },
      };
      const gate = agentLoop.addLoopHook({
        id: 'test-hook-part',
        point: 'message.appending',
        hook: (event) => {
          if (event.item.kind !== 'normal') return undefined;
          return { message: { ...event.item.message, content: [hookPart, ...event.item.message.content] } };
        },
      });
      const events = collectAllProjected(agent);
      const imagePart = {
        type: 'image_url' as const,
        imageUrl: {
          url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
        },
      };
      model.script(
        held('turn0', say('first done')),
        say('notify done'),
        say('continued done'),
      );
      try {
        const launched = agentLoop.submit({ role: 'user', content: [{ type: 'text', text: 'describe image' }, imagePart], attributes: { promptId: 'p-normal', origin: { kind: 'user' } } });
        expect(launched?.acceptedAs).toBe('turn');
        await model.hold('turn0').reached();
        expect(events.slice(0, 3).map((event) => event.type)).toEqual([
          'turn.prompt',
          'turn.started',
          'turn.step.started',
        ]);
        expect(events[0]).toEqual({
          type: 'turn.prompt',
          time: expect.any(Number),
          agentId: 'main',
          turnId: 0,
          promptId: 'p-normal',
          origin: { kind: 'user' },
          input: [hookPart, { type: 'text', text: 'describe image' }, imagePart],
          trigger: 'normal',
        });
        expect(events[1]).toMatchObject({
          type: 'turn.started',
          turnId: 0,
          promptId: 'p-normal',
          prompt: 'describe image',
        });

        agentLoop.submit({ role: 'user', content: [{ type: 'text', text: 'queued one' }], attributes: { promptId: 'p-queued-1', origin: { kind: 'user' } } });
        agentLoop.submit({ role: 'user', content: [{ type: 'text', text: 'queued two' }], attributes: { promptId: 'p-queued-2', origin: { kind: 'user' } } });
        agentLoop.notify({
          role: 'user',
          content: [{ type: 'text', text: 'steered note' }],
          attributes: { promptId: 'p-notify', origin: { kind: 'user' } },
        });
        model.hold('turn0').release();
        await agentLoop.settled();

        agentLoop.continueTurn();
        await agentLoop.settled();
      } finally {
        gate.dispose();
      }

      const prompts = events.filter(
        (event): event is ProjectedOf<'turn.prompt'> => event.type === 'turn.prompt',
      );
      expect(prompts.map((event) => [event.turnId, event.trigger, event.promptId, event.input])).toEqual([
        [0, 'normal', 'p-normal', [hookPart, { type: 'text', text: 'describe image' }, imagePart]],
        [1, 'normal', 'p-queued-1', [hookPart, { type: 'text', text: 'queued one' }]],
        [2, 'normal', 'p-queued-2', [hookPart, { type: 'text', text: 'queued two' }]],
        [3, 'notify', 'p-notify', [{ type: 'text', text: 'steered note' }]],
        [4, 'continue', undefined, []],
      ]);
      expect(
        events
          .filter((event): event is ProjectedOf<'turn.started'> => event.type === 'turn.started')
          .map((event) => [event.turnId, event.prompt]),
      ).toEqual([
        [0, 'describe image'],
        [1, 'queued one'],
        [2, 'queued two'],
        [3, 'steered note'],
        [4, 'steered note'],
      ]);
      expect(
        events
          .filter((event): event is ProjectedOf<'turn.step.started'> => event.type === 'turn.step.started')
          .map((event) => [event.turnId, event.step]),
      ).toEqual([
        [0, 1],
        [3, 1],
        [4, 1],
      ]);
      for (const prompt of prompts) {
        const index = events.indexOf(prompt);
        expect(events[index + 1]).toMatchObject({ type: 'turn.started', turnId: prompt.turnId });
        if (prompt.turnId === 1 || prompt.turnId === 2) continue;
        expect(events[index + 2]).toMatchObject({ type: 'turn.step.started', turnId: prompt.turnId, step: 1 });
      }
    },
  );

  testWithProvider('emits exactly one turn.prompt per turn across step retries', async ({ agent, model }) => {
    await agent.restorePersisted();
    const events = collectAllProjected(agent);
    model.script(
      streamError(say('partial'), { status: 429, message: 'rate limited', retryAfterMs: 1 }),
      say('recovered'),
    );
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'retry turn' }], promptId: 'p-retry' });
    await agent.untilTurnEnd();

    expect(events.slice(0, 3).map((event) => event.type)).toEqual([
      'turn.prompt',
      'turn.started',
      'turn.step.started',
    ]);
    expect(events.filter((event) => event.type === 'turn.prompt')).toHaveLength(1);
    expect(events.filter((event) => event.type === 'turn.started')).toHaveLength(1);
    const steps = events.filter(
      (event): event is ProjectedOf<'turn.step.started'> => event.type === 'turn.step.started',
    );
    expect(steps).toHaveLength(2);
    expect(steps[0]?.stepId).toBe(steps[1]?.stepId);
  });

  testWithProvider(
    'streams subsequent deltas and step boundaries to a client subscribing mid-turn without a spurious turn.started',
    async ({ agent, model }) => {
      await agent.restorePersisted();
      const agentLoop = agent.get(IAgentLoopService);
      model.script(
        held(
          'step1',
          reply(
            think(['mid-think-1 ', 'mid-think-2']),
            call(
              'TodoList',
              { todos: [{ title: 'mid-turn check', status: 'in_progress' }] },
              { id: 'call_mid_todo', argumentChunks: 2 },
            ),
          ),
        ),
        say('second step reply'),
      );
      const launched = agentLoop.submit({ role: 'user', content: [{ type: 'text', text: 'start turn' }], attributes: { promptId: 'p-mid', origin: { kind: 'user' } } });
      expect(launched?.acceptedAs).toBe('turn');
      await model.hold('step1').reached();

      const lateEvents = collectAllProjected(agent);
      expect(lateEvents).toEqual([]);
      model.hold('step1').release();
      await agentLoop.settled();

      expect(lateEvents.some((event) => event.type === 'turn.prompt' || event.type === 'turn.started')).toBe(false);
      expect(
        lateEvents.filter((event) => event.type === 'thinking.delta').map((event) => event.delta),
      ).toEqual(['mid-think-1 ', 'mid-think-2']);
      const toolDeltas = lateEvents.filter((event) => event.type === 'tool.call.delta');
      expect(toolDeltas.length).toBeGreaterThanOrEqual(2);
      expect(toolDeltas.every((event) => event.toolCallId === 'call_mid_todo')).toBe(true);
      expect(
        lateEvents
          .filter((event): event is ProjectedOf<'turn.step.started'> => event.type === 'turn.step.started')
          .map((event) => [event.turnId, event.step]),
      ).toEqual([[0, 2]]);
      expect(
        lateEvents.filter((event) => event.type === 'assistant.delta').map((event) => event.delta).join(''),
      ).toBe('second step reply');
      expect(
        lateEvents.filter((event) => event.type === 'turn.ended').map((event) => [event.turnId, event.reason]),
      ).toEqual([[0, 'completed']]);
    },
  );

  testWithProvider(
    'reuses the active stepId for a client subscribing during retry backoff without a spurious turn.started',
    async ({ agent, model }) => {
      await agent.restorePersisted();
      const agentLoop = agent.get(IAgentLoopService);
      model.script(
        httpError(429, { message: 'slow down', retryAfterMs: 500 }),
        say('after retry'),
      );
      const launched = agentLoop.submit({ role: 'user', content: [{ type: 'text', text: 'retry turn' }], attributes: { promptId: 'p-mid-retry', origin: { kind: 'user' } } });
      expect(launched?.acceptedAs).toBe('turn');
      await vi.waitFor(() => expect(agentLoop.snapshot().turn?.phase).toBe('retrying'), {
        timeout: 2_000,
        interval: 5,
      });
      const seededStepId = agentLoop.snapshot().turn?.stepId;

      const lateEvents = collectAllProjected(agent);
      expect(lateEvents).toEqual([]);
      await agentLoop.settled();

      expect(seededStepId).toEqual(expect.any(String));
      expect(lateEvents.map((event) => event.type)).toEqual([
        'turn.step.started',
        'assistant.delta',
        'turn.step.completed',
        'turn.ended',
      ]);
      expect(lateEvents[0]).toMatchObject({
        type: 'turn.step.started',
        turnId: 0,
        step: 1,
        stepId: seededStepId,
      });
      expect(lateEvents[1]).toMatchObject({ type: 'assistant.delta', delta: 'after retry' });
      expect(lateEvents[3]).toMatchObject({ type: 'turn.ended', turnId: 0, reason: 'completed' });
    },
  );

  testWithProvider(
    'preserves accumulated step usage and timing for a client subscribing while a tool call is in flight',
    async ({ agent, model }) => {
      await agent.restorePersisted();
      const agentLoop = agent.get(IAgentLoopService);
      const toolBatchEntered = deferred();
      const releaseToolBatch = deferred();
      const hold = agentLoop.addLoopHook({
        id: 'test-hold-tool-batch',
        point: 'tool.batch-starting',
        hook: async () => {
          toolBatchEntered.resolve();
          await releaseToolBatch.promise;
        },
      });
      model.script(
        withUsage(
          { input: 120, output: 34, cacheRead: 56 },
          call('TodoList', { todos: [{ title: 'mid-turn tool', status: 'in_progress' }] }, { id: 'call_mid_tool' }),
        ),
        say('final reply'),
      );
      try {
        const launched = agentLoop.submit({ role: 'user', content: [{ type: 'text', text: 'start turn' }], attributes: { promptId: 'p-mid-tool', origin: { kind: 'user' } } });
        expect(launched?.acceptedAs).toBe('turn');
        await toolBatchEntered.promise;
        expect(agentLoop.snapshot().turn?.phase).toBe('tool_call');

        const lateEvents = collectAllProjected(agent);
        releaseToolBatch.resolve();
        await agentLoop.settled();

        const completed = lateEvents.filter((event) => event.type === 'turn.step.completed');
        expect(completed).toHaveLength(2);
        expect(completed[0]).toMatchObject({
          turnId: 0,
          step: 1,
          finishReason: 'tool_use',
          usage: { inputOther: 120, output: 34, inputCacheRead: 56, inputCacheCreation: 0 },
          providerFinishReason: 'tool_calls',
          rawFinishReason: 'tool_calls',
          llmStreamDurationMs: expect.any(Number),
        });
        expect(completed[1]).toMatchObject({ turnId: 0, step: 2, finishReason: 'end_turn' });
      } finally {
        releaseToolBatch.resolve();
        hold.dispose();
      }
    },
  );
});
