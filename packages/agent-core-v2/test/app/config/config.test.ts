import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { ModelCapability } from '@moonshot-ai/core/llm/request';
import { call, reply, say } from '@moonshot-ai/testkit/model';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { IAgentLoopService } from '#/agent/loop/loop';
import type { ResolvedAgentProfile } from '#/agent/profile/profile';
import { normalizeAgentProfile } from '#/app/agentProfileCatalog/agentProfileCatalog';
import {
  Error2,
  ErrorCodes,
  isError2,
  resetUnexpectedErrorHandler,
  setUnexpectedErrorHandler,
  toErrorPayload,
} from '#/errors';
import { WIRE_PROTOCOL_VERSION } from '#/wire/migration/migration';
import { appService, createTestAgent, openTestAgent, useTestkitModel, type TestAgentContext } from '../../harness';
import { DEFAULT_TEST_SYSTEM_PROMPT, lastModelInput } from '../../harness/snapshots';

import { SyncDescriptor } from '#/_base/di/descriptors';
import { createDecorator, type ProvideHandle } from '#/_base/di/instantiation';
import { DisposableStore } from '#/_base/di/lifecycle';
import { Service } from '#/_base/di/service';
import { TestInstantiationService } from '#/_base/di/test';
import { IManagedPolicyService } from '#/app/managedPolicy/managedPolicy';
import { stubManagedPolicyService } from '../managedPolicy/stubs';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import {
  type ConfigSchema,
  ConfigTarget,
  IConfigRegistry,
  IConfigService,
  type RegisterSectionOptions,
} from '#/app/config/config';
import { ConfigRegistry, ConfigService } from '#/app/config/configService';
import { ConfigSectionContribution } from '#/app/config/configSectionContributions';
import { CRON_SECTION, DEFAULT_CRON_CONFIG, type CronConfig } from '#/features/cron/configSection';
import {
  BUILTIN_PRODUCT_SKILLS_SECTION,
  EXTRA_SKILL_DIRS_SECTION,
  MERGE_ALL_AVAILABLE_SKILLS_SECTION,
} from '#/features/skill/catalog/configSection';
import { DEFAULT_PERMISSION_MODE_SECTION } from '#/agent/permissionMode/configSection';
import {
  DANGEROUS_COMMAND_GUARD_ENV,
  PERMISSION_SECTION,
  SENSITIVE_FILE_GUARD_ENV,
} from '#/agent/permissionRules/configSection';
import type { PermissionConfig } from '#/agent/permissionRules/permissionConfig';
import { IMAGE_SECTION } from '#/agent/media/configSection';
import type { ImageConfig } from '#/agent/media/imageConfig';
import { TOOLS_DISABLED_ENV, TOOLS_SECTION, type ToolsConfig } from '#/agent/toolPolicy/configSection';
import { READ_SECTION } from '#/agent/tools/os/read/configSection';
import {
  TOKEN_COUNTING_SECTION,
  TOKEN_COUNTING_STRATEGY_ENV,
  type TokenCountingConfig,
} from '#/features/tokenCounting/agent/configSection';
import {
  LOOP_COMPACTION_TRIGGER_RATIO_ENV,
  LOOP_CONTROL_SECTION,
  LOOP_MAX_ATTEMPTS_PER_STEP_ENV,
  LOOP_MAX_RETRIES_PER_STEP_ENV,
  LOOP_MAX_STEPS_PER_TURN_ENV,
} from '#/agent/loop/configSection';
import type { LoopControl } from '#/agent/loop/loopControlConfig';
import {
  DEFAULT_MODEL_SECTION,
  MODELS_SECTION,
  PROVIDERS_SECTION,
  THINKING_SECTION,
} from '#/features/providerCatalog/config/configSection';
import '#/features/providerCatalog/config/envOverlay';
import { IOAuthService } from '#/features/auth/auth';
import { IAuthLegacyService } from '#/features/auth/authLegacy';
import { AuthLegacyService } from '#/features/auth/authLegacyService';
import { type ThinkingConfig } from '#/features/providerCatalog/catalog/model/thinking';
import { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';
import {
  BASH_TASK_TIMEOUT_S_ENV,
  KEEP_ALIVE_ON_EXIT_ENV,
  PRINT_BACKGROUND_MODE_ENV,
  PRINT_MAX_TURNS_ENV,
  PRINT_WAIT_CEILING_S_ENV,
  resolveAgentTaskConfig,
  resolvePrintBackgroundMode,
  type AgentTaskConfig,
} from '#/features/task/agent/configSection';
import { applyPrintModeConfigDefaults } from '#/features/task/agent/printDefaults';
import {
  DEFAULT_SUBAGENT_TIMEOUT_MS,
  resolveSubagentBinding,
  resolveSubagentModelPool,
  resolveSubagentTimeoutMs,
  SECONDARY_MODEL_SECTION,
  secondaryModelRemovedKeysMessage,
  SUBAGENT_SECTION,
  SUBAGENT_TIMEOUT_ENV,
  type SecondaryModelConfig,
  type SubagentConfig,
  wrapSubagentModelError,
} from '#/features/subagent/session/configSection';
import {
  DEFAULT_SWARM_TIMEOUT_MS,
  resolveSwarmTimeoutMs,
  SWARM_SECTION,
  SWARM_TIMEOUT_ENV,
  type SwarmConfig,
} from '#/features/swarm/configSection';
import {
  SERVICES_SECTION,
  WEB_FETCH_API_KEY_ENV,
  WEB_FETCH_BASE_URL_ENV,
  WEB_SEARCH_API_KEY_ENV,
  WEB_SEARCH_BASE_URL_ENV,
  type ServicesConfig,
} from '#/features/web/config/configSection';
import {
  MCP_MAX_STDIO_MESSAGE_BYTES_ENV,
  MCP_SECTION,
  MCP_STARTUP_TIMEOUT_ENV,
  MCP_STARTUP_WAIT_ENV,
  MCP_TOOL_TIMEOUT_ENV,
  McpSectionSchema,
  mcpTunablesFromSection,
  type McpSection,
} from '#/features/mcp/app/mcpConfig/configSection';
import { MAX_STDIO_MESSAGE_BYTES } from '#/mcpCore/stdio-read-buffer';
import { ILogService } from '#/_base/log/log';
import { IHostClock } from '#/os/interface/hostClock';
import { InMemoryStorageService } from '#/persistence/backends/memory/inMemoryStorageService';
import { DATABASE_SECTION, type DatabaseConfig } from '#/persistence/configSection';
import { IFileSystemStorageService } from '#/persistence/interface/storage';
import { IAtomicTomlDocumentStore } from '#/persistence/interface/atomicDocumentStore';
import { TomlAtomicDocumentStore } from '#/persistence/backends/node-fs/atomicDocumentStore';
import { stubBootstrap } from '../bootstrap/stubs';
import { stubLog } from '../../_base/log/stubs';

const pinnedHostClock: IHostClock = {
  _serviceBrand: undefined,
  now: () => new Date(),
  timeZone: () => 'Asia/Shanghai',
};

function configContainer(): TestInstantiationService {
  const ix = new TestInstantiationService();
  ix.set(IManagedPolicyService, stubManagedPolicyService());
  return ix;
}

describe('Agent config', () => {
  let ctx: TestAgentContext;
  let profile: IAgentLoopService;
  const model = useTestkitModel();

  beforeEach(async () => {
    ctx = await openTestAgent();
    profile = ctx.get(IAgentLoopService);
  });

  afterEach(async () => {
    try {
      await ctx.expectResumeMatches();
    } finally {
      await ctx.dispose();
    }
  });

  it('exposes system prompt, thinking level, and model capability updates', async () => {
    const initialCapability: ModelCapability = {
      image_in: true,
      video_in: false,
      audio_in: false,
      thinking: false,
      tool_use: true,
    };
    ctx.configureRuntimeModel(
      {
        type: 'openai',
        apiKey: 'sk-initial',
        baseUrl: 'https://initial.example/v1',
        model: 'gpt-initial',
      },
      { ...initialCapability, maxContextSize: 128000 },
    );

    await expect(ctx.rpc.getConfig({})).resolves.toMatchObject({
      systemPrompt: DEFAULT_TEST_SYSTEM_PROMPT,
      thinkingLevel: 'off',
      modelCapabilities: initialCapability,
    });

    const nextCapability: ModelCapability = {
      image_in: true,
      video_in: true,
      audio_in: false,
      thinking: true,
      tool_use: true,
    };
    ctx.configureRuntimeModel(
      {
        type: 'kimi',
        apiKey: 'sk-next',
        baseUrl: 'https://next.example/v1',
        model: 'kimi-next',
      },
      { ...nextCapability, maxContextSize: 262144 },
    );
    profile.update({
      systemPrompt: 'Changed profile prompt.',
      thinkingLevel: 'high',
    });

    await expect(ctx.rpc.getConfig({})).resolves.toMatchObject({
      systemPrompt: 'Changed profile prompt.',
      thinkingLevel: 'on',
      modelCapabilities: nextCapability,
    });
  });

  it('useProfile emits the rendered system prompt and active tools', async () => {
    const resolvedProfile: ResolvedAgentProfile = normalizeAgentProfile({
      name: 'test-profile',
      systemPrompt: () => 'Profile system prompt.',
      tools: ['Read'],
    });

    profile.useProfile(resolvedProfile, {
      cwd: process.cwd(),
    });

    expect(ctx.newEvents()).toMatchInlineSnapshot(`
      [wire] config.update            { "agentId": "main", "profileName": "test-profile", "systemPrompt": "Profile system prompt.", "environmentDisclosure": { "cwd": "<cwd>" }, "agentsMdPaths": [], "disallowedTools": [], "time": "<time>" }
      [wire] tools.set_active_tools   { "agentId": "main", "names": [ "Read" ], "time": "<time>" }
      [emit] agent.status.updated     { "time": "<time>", "agentId": "main", "model": "mock-model", "maxContextTokens": 1048576 }
    `);
  });

  it('useProfile passes replyRendering to profile system prompts', async () => {
    const resolvedProfile: ResolvedAgentProfile = normalizeAgentProfile({
      name: 'context-profile',
      systemPrompt: (context) =>
        `Prompt with reply rendering: ${context.replyRendering ?? 'none'}`,
      tools: ['Read'],
    });

    profile.useProfile(resolvedProfile, {
      cwd: process.cwd(),
      replyRendering: 'CUSTOM_RENDERING',
    });

    expect(profile.data().systemPrompt).toBe(
      'Prompt with reply rendering: CUSTOM_RENDERING',
    );

    profile.useProfile(resolvedProfile, {
      cwd: process.cwd(),
    });

    expect(profile.data().systemPrompt).toBe('Prompt with reply rendering: none');
  });

  it('restores config and active tools through activated handlers', async () => {
    await ctx.restore([
      {
        type: 'metadata',
        protocol_version: WIRE_PROTOCOL_VERSION,
        created_at: 1,
      },
      {
        type: 'profile.bind',
        cwd: '/restored-cwd',
        modelAlias: 'restored-model',
        profileName: 'restored-profile',
        thinkingEffort: 'off',
        systemPrompt: 'Restored prompt.',
        disallowedTools: [],
      },
      {
        type: 'tools.set_active_tools',
        names: ['Read'],
      },
    ]);

    expect(profile.data()).toMatchObject({
      modelAlias: 'restored-model',
      profileName: 'restored-profile',
      systemPrompt: 'Restored prompt.',
      activeToolNames: ['Read'],
    });
  });

  it('config.update initializes builtin tools', async () => {
    const tools = await ctx.rpc.getTools({});

    expect(toolNames(tools)).toEqual(
      expect.arrayContaining(['Read', 'Write', 'Edit', 'Grep', 'Glob']),
    );
  });

  it('keeps turn-start config for later steps and applies updates to the next turn', async () => {
    await ctx.dispose();
    ctx = createTestAgent({ autoConfigure: false, model: model() }, appService(IHostClock, pinnedHostClock));
    await ctx.restorePersisted();
    ctx.configure();
    profile = ctx.get(IAgentLoopService);
    const lookupCall = call('Lookup', { query: 'original' }, { id: 'call_lookup', invalid: true });
    profile.update({ activeToolNames: ['Lookup'] });
    await ctx.rpc.registerTool({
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
    });
    ctx.newEvents();

    model().script(reply(say('I will look it up.'), lookupCall));
    await ctx.rpc.prompt({
      input: [{ type: 'text', text: 'Look up before config changes' }],
    });
    expect(await ctx.untilApproval(true)).toMatchInlineSnapshot(`
      [emit] prompt.submitted                { "time": "<time>", "agentId": "main", "promptId": "<msg-1>", "userMessageId": "<msg-1>", "status": "running", "content": [ { "type": "text", "text": "Look up before config changes" } ], "origin": { "kind": "user" }, "createdAt": "<time>" }
      [emit] agent.loop.event                { "time": "<time>", "agentId": "main", "event": { "type": "prompt.submitted", "message": { "role": "user", "content": [ { "type": "text", "text": "Look up before config changes" } ], "attributes": { "promptId": "<msg-1>", "origin": { "kind": "user" }, "createdAt": "<time>", "userMessageId": "<msg-1>" } } } }
      [emit] agent.loop.event                { "time": "<time>", "agentId": "main", "event": { "type": "turn.starting", "turnId": 0, "trigger": "normal", "origin": { "kind": "user" }, "promptIds": [ "<msg-1>" ] } }
      [emit] agent.loop.event                { "time": "<time>", "agentId": "main", "event": { "type": "turn.started", "turnId": 0, "trigger": "normal", "origin": { "kind": "user" }, "promptIds": [ "<msg-1>" ] }, "turn": { "id": 0, "kind": "prompt", "trigger": "normal", "step": 0, "bypassMaxSteps": false, "promptOnly": false, "pending": [ { "kind": "normal", "message": { "role": "user", "content": [ { "type": "text", "text": "Look up before config changes" } ], "attributes": { "promptId": "<msg-1>", "origin": { "kind": "user" }, "createdAt": "<time>", "userMessageId": "<msg-1>" } } } ], "starting": false, "startBlocked": false, "gatePassed": false, "promptIds": [ "<msg-1>" ], "headPromptId": "<msg-1>", "origin": { "kind": "user" }, "message": { "role": "user", "content": [ { "type": "text", "text": "Look up before config changes" } ], "attributes": { "promptId": "<msg-1>", "origin": { "kind": "user" }, "createdAt": "<time>", "userMessageId": "<msg-1>" } } } }
      [emit] agent.loop.event                { "time": "<time>", "agentId": "main", "event": { "type": "message.appended", "turnId": 0, "source": "normal", "promptId": "<msg-1>", "message": { "role": "user", "content": [ { "type": "text", "text": "Look up before config changes" } ], "attributes": { "promptId": "<msg-1>", "origin": { "kind": "user" }, "createdAt": "<time>", "userMessageId": "<msg-1>" } } }, "turn": { "id": 0, "kind": "prompt", "trigger": "normal", "step": 0, "bypassMaxSteps": false, "promptOnly": false, "pending": [], "starting": false, "startBlocked": false, "gatePassed": true, "promptIds": [ "<msg-1>" ], "headPromptId": "<msg-1>", "origin": { "kind": "user" }, "message": { "role": "user", "content": [ { "type": "text", "text": "Look up before config changes" } ], "attributes": { "promptId": "<msg-1>", "origin": { "kind": "user" }, "createdAt": "<time>", "userMessageId": "<msg-1>" } } } }
      [wire] turn.prompt                     { "agentId": "main", "input": [ { "type": "text", "text": "Look up before config changes" } ], "origin": { "kind": "user" }, "promptId": "<msg-1>", "turnId": 0, "trigger": "normal", "time": "<time>" }
      [wire] context.append_message          { "agentId": "main", "message": { "role": "user", "content": [ { "type": "text", "text": "Look up before config changes" } ], "toolCalls": [], "id": "<msg-1>", "origin": { "kind": "user" } }, "time": "<time>" }
      [emit] agent.loop.event                { "time": "<time>", "agentId": "main", "event": { "type": "step.starting", "turnId": 0, "step": 1, "stepId": "<uuid-1>" } }
      [wire] plugin.session_start            { "agentId": "main", "content": null, "time": "<time>" }
      [emit] agent.loop.event                { "time": "<time>", "agentId": "main", "event": { "type": "step.started", "turnId": 0, "step": 1, "stepId": "<uuid-1>" }, "turn": { "id": 0, "kind": "prompt", "trigger": "normal", "step": 1, "bypassMaxSteps": false, "promptOnly": false, "pending": [], "starting": false, "startBlocked": false, "gatePassed": true, "promptIds": [ "<msg-1>" ], "headPromptId": "<msg-1>", "origin": { "kind": "user" }, "message": { "role": "user", "content": [ { "type": "text", "text": "Look up before config changes" } ], "attributes": { "promptId": "<msg-1>", "origin": { "kind": "user" }, "createdAt": "<time>", "userMessageId": "<msg-1>" } } } }
      [emit] agent.loop.event                { "time": "<time>", "agentId": "main", "event": { "type": "tools.settled", "tools": [ "Agent", "AgentSwarm", "AskUserQuestion", "Bash", "CreateGoal", "CronCreate", "CronDelete", "CronList", "Edit", "ExitPlanMode", "FetchURL", "GetGoal", "Glob", "Grep", "Read", "select_tools", "SetGoalBudget", "Skill", "TaskList", "TaskOutput", "TaskStop", "TodoList", "UpdateGoal", "Write" ] } }
      [wire] tools.settled                   { "agentId": "main", "tools": [ "Agent", "AgentSwarm", "AskUserQuestion", "Bash", "CreateGoal", "CronCreate", "CronDelete", "CronList", "Edit", "ExitPlanMode", "FetchURL", "GetGoal", "Glob", "Grep", "Read", "select_tools", "SetGoalBudget", "Skill", "TaskList", "TaskOutput", "TaskStop", "TodoList", "UpdateGoal", "Write" ], "time": "<time>" }
      [emit] agent.loop.event                { "time": "<time>", "agentId": "main", "event": { "type": "llm.started", "provider": "openai", "model": "k3.1-pro", "thinkingEffort": "high", "thinkingKeep": "all", "systemPromptHash": "ec9c34379c88babbc468ef2f3e0e08cd2f422c8c4a910664fb8bb394d703a575", "toolsHash": "<tools-hash>", "messageCount": 1, "turnId": 0, "step": 1 } }
      [wire] context.append_loop_event       { "agentId": "main", "event": { "type": "step.begin", "uuid": "<uuid-1>", "turnId": "0", "step": 1 }, "time": "<time>" }
      [wire] tool_select.initialized         { "agentId": "main", "tools": [ "Agent", "AgentSwarm", "AskUserQuestion", "Bash", "CreateGoal", "CronCreate", "CronDelete", "CronList", "Edit", "ExitPlanMode", "FetchURL", "GetGoal", "Glob", "Grep", "Lookup", "Read", "select_tools", "SetGoalBudget", "Skill", "TaskList", "TaskOutput", "TaskStop", "TodoList", "UpdateGoal", "Write" ], "time": "<time>" }
      [wire] llm.tools_snapshot              { "agentId": "main", "hash": "<tools-hash>", "tools": [ "Agent", "AgentSwarm", "AskUserQuestion", "Bash", "CreateGoal", "CronCreate", "CronDelete", "CronList", "Edit", "ExitPlanMode", "FetchURL", "GetGoal", "Glob", "Grep", "Read", "select_tools", "SetGoalBudget", "Skill", "TaskList", "TaskOutput", "TaskStop", "TodoList", "UpdateGoal", "Write" ], "time": "<time>" }
      [emit] agent.loop.event                { "time": "<time>", "agentId": "main", "event": { "type": "llm.requested", "provider": "openai", "model": "k3.1-pro", "thinkingEffort": "high", "thinkingKeep": "all", "systemPromptHash": "ec9c34379c88babbc468ef2f3e0e08cd2f422c8c4a910664fb8bb394d703a575", "toolsHash": "<tools-hash>", "messageCount": 1, "attempt": 1, "turnId": 0, "step": 1 } }
      [emit] agent.loop.event                { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.response_header", "headers": { "cache-control": "no-cache", "content-type": "text/event-stream" }, "turnId": 0, "step": 1 } }
      [emit] agent.loop.event                { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.message_id", "messageId": "testkit-0", "turnId": 0, "step": 1 } }
      [emit] agent.loop.event                { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.part", "part": { "type": "think", "think": "The user is waiting ", "reasoningKey": "reasoning_content" }, "block": 0, "turnId": 0, "step": 1 } }
      [emit] agent.loop.event                { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.part", "part": { "type": "think", "think": "for step 1. Let me l", "reasoningKey": "reasoning_content" }, "block": 0, "turnId": 0, "step": 1 } }
      [emit] agent.loop.event                { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.part", "part": { "type": "think", "think": "ook at what I know s", "reasoningKey": "reasoning_content" }, "block": 0, "turnId": 0, "step": 1 } }
      [emit] agent.loop.event                { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.part", "part": { "type": "think", "think": "o far, see what is s", "reasoningKey": "reasoning_content" }, "block": 0, "turnId": 0, "step": 1 } }
      [emit] agent.loop.event                { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.part", "part": { "type": "think", "think": "till missing, and th", "reasoningKey": "reasoning_content" }, "block": 0, "turnId": 0, "step": 1 } }
      [emit] agent.loop.event                { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.part", "part": { "type": "think", "think": "en take the shortest", "reasoningKey": "reasoning_content" }, "block": 0, "turnId": 0, "step": 1 } }
      [emit] agent.loop.event                { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.part", "part": { "type": "think", "think": " way there.", "reasoningKey": "reasoning_content" }, "block": 0, "turnId": 0, "step": 1 } }
      [emit] agent.loop.event                { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.part", "part": { "type": "think", "think": "", "reasoningKey": "reasoning_content" }, "block": 0, "turnId": 0, "step": 1 } }
      [emit] agent.loop.event                { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.part", "part": { "type": "text", "text": "I will look it up." }, "block": 1, "turnId": 0, "step": 1 } }
      [emit] agent.loop.event                { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.part", "part": { "type": "function", "id": "call_lookup", "name": "Lookup", "arguments": "", "_streamIndex": 0 }, "turnId": 0, "step": 1 } }
      [emit] agent.loop.event                { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.part", "part": { "type": "tool_call_part", "argumentsPart": "{\\"query\\":\\"original", "index": 0, "toolCallId": "call_lookup" }, "turnId": 0, "step": 1 } }
      [emit] agent.loop.event                { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.part", "part": { "type": "tool_call_part", "argumentsPart": "\\"}", "index": 0, "toolCallId": "call_lookup" }, "turnId": 0, "step": 1 } }
      [emit] agent.loop.event                { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.usage", "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>", "raw": { "prompt_tokens": "<tokens>", "completion_tokens": "<tokens>", "total_tokens": "<tokens>", "cached_tokens": "<tokens>", "completion_tokens_details": { "reasoning_tokens": 33 }, "prompt_tokens_details": { "cached_tokens": "<tokens>" } } }, "turnId": 0, "step": 1 } }
      [emit] agent.loop.event                { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.tool_call_end", "index": 0, "toolCall": { "type": "function", "id": "call_lookup", "name": "Lookup", "arguments": "{\\"query\\":\\"original\\"}" }, "turnId": 0, "step": 1 } }
      [emit] agent.loop.event                { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.finish", "finish": { "finishReason": "tool_calls", "rawFinishReason": "tool_calls" }, "turnId": 0, "step": 1 } }
      [emit] agent.loop.event                { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.usage", "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>", "raw": { "prompt_tokens": "<tokens>", "completion_tokens": "<tokens>", "total_tokens": "<tokens>", "cached_tokens": "<tokens>", "completion_tokens_details": { "reasoning_tokens": 33 }, "prompt_tokens_details": { "cached_tokens": "<tokens>" } } }, "turnId": 0, "step": 1 } }
      [emit] agent.loop.event                { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.timing", "turnId": 0, "step": 1 } }
      [emit] agent.loop.event                { "time": "<time>", "agentId": "main", "event": { "type": "llm.ended", "turnId": 0, "step": 1, "outcome": { "type": "done", "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" }, "timing": {}, "finish": { "finishReason": "tool_calls", "rawFinishReason": "tool_calls" }, "messageId": "testkit-0" } } }
      [emit] agent.loop.event                { "time": "<time>", "agentId": "main", "event": { "type": "message.appended", "turnId": 0, "step": 1, "source": "llm", "message": { "role": "assistant", "content": [ { "type": "think", "think": "The user is waiting for step 1. Let me look at what I know so far, see what is still missing, and then take the shortest way there.", "reasoningKey": "reasoning_content" }, { "type": "text", "text": "I will look it up." } ], "toolCalls": [ { "type": "function", "id": "call_lookup", "name": "Lookup", "arguments": "{\\"query\\":\\"original\\"}" } ], "attributes": { "source": "llm", "model": { "provider": "openai", "model": "k3.1-pro" }, "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" }, "headers": { "cache-control": "no-cache", "content-type": "text/event-stream" }, "finish": { "finishReason": "tool_calls", "rawFinishReason": "tool_calls" }, "messageId": "testkit-0" } } }, "turn": { "id": 0, "kind": "prompt", "trigger": "normal", "step": 1, "bypassMaxSteps": false, "promptOnly": false, "pending": [], "starting": false, "startBlocked": false, "gatePassed": true, "promptIds": [ "<msg-1>" ], "headPromptId": "<msg-1>", "origin": { "kind": "user" }, "message": { "role": "user", "content": [ { "type": "text", "text": "Look up before config changes" } ], "attributes": { "promptId": "<msg-1>", "origin": { "kind": "user" }, "createdAt": "<time>", "userMessageId": "<msg-1>" } } } }
      [wire] context.append_loop_event       { "agentId": "main", "event": { "type": "content.part", "uuid": "<uuid-2>", "turnId": "0", "step": 1, "stepUuid": "<uuid-1>", "block": 0, "part": { "type": "think", "think": "The user is waiting for step 1. Let me look at what I know so far, see what is still missing, and then take the shortest way there.", "reasoningKey": "reasoning_content" }, "startedAt": "<time>" }, "time": "<time>" }
      [wire] context.append_loop_event       { "agentId": "main", "event": { "type": "content.part", "uuid": "<uuid-3>", "turnId": "0", "step": 1, "stepUuid": "<uuid-1>", "block": 1, "part": { "type": "text", "text": "I will look it up." }, "startedAt": "<time>" }, "time": "<time>" }
      [wire] usage.record                    { "agentId": "main", "model": "mock-model", "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" }, "usageScope": "turn", "time": "<time>" }
      [emit] agent.status.updated            { "time": "<time>", "agentId": "main", "usage": { "byModel": { "mock-model": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" } }, "total": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" }, "currentTurn": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" } } }
      [emit] permission.approval.requested   { "time": "<time>", "id": "<approval-1>", "sessionId": "test-session", "agentId": "main", "turnId": 0, "toolCallId": "call_lookup", "toolName": "Lookup", "action": "Approve Lookup", "display": { "kind": "generic", "summary": "Approve Lookup", "detail": { "query": "original" } }, "toolInput": { "query": "original" } }
      [wire] interaction.request             { "agentId": "main", "id": "<approval-1>", "kind": "approval", "toolCallId": "call_lookup", "request": { "id": "<approval-1>", "sessionId": "test-session", "agentId": "main", "turnId": 0, "toolCallId": "call_lookup", "toolName": "Lookup", "action": "Approve Lookup", "display": { "kind": "generic", "summary": "Approve Lookup", "detail": { "query": "original" } } }, "time": "<time>" }
      [emit] requestApproval                 { "id": "<approval-1>", "turnId": 0, "toolCallId": "call_lookup", "toolName": "Lookup", "action": "Approve Lookup", "display": { "kind": "generic", "summary": "Approve Lookup", "detail": { "query": "original" } } }
    `);
    expect(lastModelInput(model())).toMatchInlineSnapshot(`
      system: <system-prompt>
      tools: Agent, AgentSwarm, AskUserQuestion, Bash, CreateGoal, CronCreate, CronDelete, CronList, Edit, ExitPlanMode, FetchURL, GetGoal, Glob, Grep, Read, select_tools, SetGoalBudget, Skill, TaskList, TaskOutput, TaskStop, TodoList, UpdateGoal, Write
      messages:
        user: text "Look up before config changes"
    `);

    ctx.configureRuntimeModel({
      type: 'kimi',
      apiKey: 'test-key',
      baseUrl: 'https://changed.example.test/v1',
      model: 'changed-model',
    });
    profile.update({ systemPrompt: 'Changed system prompt.' });
    await ctx.rpc.setActiveTools({ names: [] });

    const toolCallEvents = ctx.untilToolCall({
      content: 'original-result',
      output: 'original-result',
    });
    model().script(say('Still using the original turn config.'));
    await toolCallEvents;
    expect(await ctx.untilTurnEnd()).toMatchInlineSnapshot(`
      [wire] interaction.resolved        { "agentId": "main", "id": "<user_tool-2>", "response": { "content": "original-result", "output": "original-result" }, "time": "<time>" }
      [emit] tool.updated                { "time": "<time>", "agentId": "main", "origin": "loop", "turnId": 0, "toolCallId": "call_lookup", "taskId": "<taskId>", "status": "running", "detached": false, "fields": {} }
      [emit] agent.loop.event            { "time": "<time>", "agentId": "main", "event": { "type": "tool.delta", "taskId": "<taskId>", "turnId": 0, "step": 1, "toolCallId": "call_lookup", "status": "running", "detached": false, "fields": {} } }
      [emit] tool.updated                { "time": "<time>", "agentId": "main", "origin": "loop", "turnId": 0, "toolCallId": "call_lookup", "taskId": "<taskId>", "status": "success", "detached": false, "fields": {} }
      [emit] tool.result                 { "time": "<time>", "agentId": "main", "origin": "loop", "turnId": 0, "toolCallId": "call_lookup", "output": "original-result" }
      [emit] agent.loop.event            { "time": "<time>", "agentId": "main", "event": { "type": "tool.delta", "taskId": "<taskId>", "turnId": 0, "step": 1, "toolCallId": "call_lookup", "status": "success", "detached": false, "fields": {} } }
      [emit] agent.loop.event            { "time": "<time>", "agentId": "main", "event": { "type": "tool.ended", "taskId": "<taskId>", "turnId": 0, "step": 1, "toolCallId": "call_lookup", "outcome": { "type": "succeeded", "output": "original-result", "synthetic": false }, "detached": false } }
      [wire] context.append_loop_event   { "agentId": "main", "event": { "type": "tool.result", "parentUuid": "<uuid-4>", "toolCallId": "call_lookup", "result": { "output": "original-result" } }, "time": "<time>" }
      [emit] agent.loop.event            { "time": "<time>", "agentId": "main", "event": { "type": "message.appended", "turnId": 0, "step": 1, "source": "tool", "message": { "role": "tool", "content": [ { "type": "text", "text": "original-result" } ], "toolCallId": "call_lookup", "attributes": { "source": "tool" } } }, "turn": { "id": 0, "kind": "prompt", "trigger": "normal", "step": 1, "bypassMaxSteps": false, "promptOnly": false, "pending": [], "starting": false, "startBlocked": false, "gatePassed": true, "promptIds": [ "<msg-1>" ], "headPromptId": "<msg-1>", "origin": { "kind": "user" }, "message": { "role": "user", "content": [ { "type": "text", "text": "Look up before config changes" } ], "attributes": { "promptId": "<msg-1>", "origin": { "kind": "user" }, "createdAt": "<time>", "userMessageId": "<msg-1>" } } } }
      [emit] agent.loop.event            { "time": "<time>", "agentId": "main", "event": { "type": "step.ended", "turnId": 0, "step": 1, "outcome": { "type": "continue" } } }
      [wire] context.append_loop_event   { "agentId": "main", "event": { "type": "step.end", "uuid": "<uuid-1>", "turnId": "0", "step": 1, "finishReason": "tool_use", "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" }, "messageId": "testkit-0", "providerFinishReason": "tool_calls", "rawFinishReason": "tool_calls", "provider": "test-provider", "protocol": "openai", "model": "k3.1-pro", "thinkingEffort": "high" }, "time": "<time>" }
      [emit] agent.loop.event            { "time": "<time>", "agentId": "main", "event": { "type": "step.starting", "turnId": 0, "step": 2, "stepId": "<uuid-5>" } }
      [emit] agent.loop.event            { "time": "<time>", "agentId": "main", "event": { "type": "step.started", "turnId": 0, "step": 2, "stepId": "<uuid-5>" }, "turn": { "id": 0, "kind": "prompt", "trigger": "normal", "step": 2, "bypassMaxSteps": false, "promptOnly": false, "pending": [], "starting": false, "startBlocked": false, "gatePassed": true, "promptIds": [ "<msg-1>" ], "headPromptId": "<msg-1>", "origin": { "kind": "user" }, "message": { "role": "user", "content": [ { "type": "text", "text": "Look up before config changes" } ], "attributes": { "promptId": "<msg-1>", "origin": { "kind": "user" }, "createdAt": "<time>", "userMessageId": "<msg-1>" } } } }
      [emit] agent.loop.event            { "time": "<time>", "agentId": "main", "event": { "type": "message.appended", "turnId": 0, "step": 2, "source": "remind", "message": { "role": "user", "content": [ { "type": "text", "text": "<date-reminder>" } ], "attributes": { "origin": { "kind": "injection", "variant": "date_change", "disclosure": { "kind": "date", "renderGeneration": 0, "localDate": "<date>", "timeZone": "<time-zone>" } } } } }, "turn": { "id": 0, "kind": "prompt", "trigger": "normal", "step": 2, "bypassMaxSteps": false, "promptOnly": false, "pending": [], "starting": false, "startBlocked": false, "gatePassed": true, "promptIds": [ "<msg-1>" ], "headPromptId": "<msg-1>", "origin": { "kind": "user" }, "message": { "role": "user", "content": [ { "type": "text", "text": "Look up before config changes" } ], "attributes": { "promptId": "<msg-1>", "origin": { "kind": "user" }, "createdAt": "<time>", "userMessageId": "<msg-1>" } } } }
      [wire] context.append_message      { "agentId": "main", "message": { "role": "user", "content": [ { "type": "text", "text": "<date-reminder>" } ], "toolCalls": [], "origin": { "kind": "injection", "variant": "date_change", "disclosure": { "kind": "date", "renderGeneration": 0, "localDate": "<date>", "timeZone": "<time-zone>" } } }, "time": "<time>" }
      [emit] agent.loop.event            { "time": "<time>", "agentId": "main", "event": { "type": "llm.started", "provider": "openai", "model": "k3.1-pro", "thinkingEffort": "high", "thinkingKeep": "all", "systemPromptHash": "ec9c34379c88babbc468ef2f3e0e08cd2f422c8c4a910664fb8bb394d703a575", "toolsHash": "<tools-hash>", "messageCount": 4, "turnId": 0, "step": 2 } }
      [wire] context.append_loop_event   { "agentId": "main", "event": { "type": "step.begin", "uuid": "<uuid-5>", "turnId": "0", "step": 2 }, "time": "<time>" }
      [emit] agent.loop.event            { "time": "<time>", "agentId": "main", "event": { "type": "llm.requested", "provider": "openai", "model": "k3.1-pro", "thinkingEffort": "high", "thinkingKeep": "all", "systemPromptHash": "ec9c34379c88babbc468ef2f3e0e08cd2f422c8c4a910664fb8bb394d703a575", "toolsHash": "<tools-hash>", "messageCount": 4, "attempt": 1, "turnId": 0, "step": 2 } }
      [emit] agent.loop.event            { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.response_header", "headers": { "cache-control": "no-cache", "content-type": "text/event-stream" }, "turnId": 0, "step": 2 } }
      [emit] agent.loop.event            { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.message_id", "messageId": "testkit-1", "turnId": 0, "step": 2 } }
      [emit] agent.loop.event            { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.part", "part": { "type": "think", "think": "The user is waiting ", "reasoningKey": "reasoning_content" }, "block": 0, "turnId": 0, "step": 2 } }
      [emit] agent.loop.event            { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.part", "part": { "type": "think", "think": "for step 2. Let me l", "reasoningKey": "reasoning_content" }, "block": 0, "turnId": 0, "step": 2 } }
      [emit] agent.loop.event            { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.part", "part": { "type": "think", "think": "ook at what I know s", "reasoningKey": "reasoning_content" }, "block": 0, "turnId": 0, "step": 2 } }
      [emit] agent.loop.event            { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.part", "part": { "type": "think", "think": "o far, see what is s", "reasoningKey": "reasoning_content" }, "block": 0, "turnId": 0, "step": 2 } }
      [emit] agent.loop.event            { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.part", "part": { "type": "think", "think": "till missing, and th", "reasoningKey": "reasoning_content" }, "block": 0, "turnId": 0, "step": 2 } }
      [emit] agent.loop.event            { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.part", "part": { "type": "think", "think": "en take the shortest", "reasoningKey": "reasoning_content" }, "block": 0, "turnId": 0, "step": 2 } }
      [emit] agent.loop.event            { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.part", "part": { "type": "think", "think": " way there.", "reasoningKey": "reasoning_content" }, "block": 0, "turnId": 0, "step": 2 } }
      [emit] agent.loop.event            { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.part", "part": { "type": "think", "think": "", "reasoningKey": "reasoning_content" }, "block": 0, "turnId": 0, "step": 2 } }
      [emit] agent.loop.event            { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.part", "part": { "type": "text", "text": "Still using the orig" }, "block": 1, "turnId": 0, "step": 2 } }
      [emit] agent.loop.event            { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.part", "part": { "type": "text", "text": "inal turn config." }, "block": 1, "turnId": 0, "step": 2 } }
      [emit] agent.loop.event            { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.usage", "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>", "raw": { "prompt_tokens": "<tokens>", "completion_tokens": "<tokens>", "total_tokens": "<tokens>", "cached_tokens": "<tokens>", "completion_tokens_details": { "reasoning_tokens": 33 }, "prompt_tokens_details": { "cached_tokens": "<tokens>" } } }, "turnId": 0, "step": 2 } }
      [emit] agent.loop.event            { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.finish", "finish": { "finishReason": "completed", "rawFinishReason": "stop" }, "turnId": 0, "step": 2 } }
      [emit] agent.loop.event            { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.usage", "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>", "raw": { "prompt_tokens": "<tokens>", "completion_tokens": "<tokens>", "total_tokens": "<tokens>", "cached_tokens": "<tokens>", "completion_tokens_details": { "reasoning_tokens": 33 }, "prompt_tokens_details": { "cached_tokens": "<tokens>" } } }, "turnId": 0, "step": 2 } }
      [emit] agent.loop.event            { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.timing", "turnId": 0, "step": 2 } }
      [emit] agent.loop.event            { "time": "<time>", "agentId": "main", "event": { "type": "llm.ended", "turnId": 0, "step": 2, "outcome": { "type": "done", "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" }, "timing": {}, "finish": { "finishReason": "completed", "rawFinishReason": "stop" }, "messageId": "testkit-1" } } }
      [emit] agent.loop.event            { "time": "<time>", "agentId": "main", "event": { "type": "message.appended", "turnId": 0, "step": 2, "source": "llm", "message": { "role": "assistant", "content": [ { "type": "think", "think": "The user is waiting for step 2. Let me look at what I know so far, see what is still missing, and then take the shortest way there.", "reasoningKey": "reasoning_content" }, { "type": "text", "text": "Still using the original turn config." } ], "toolCalls": [], "attributes": { "source": "llm", "model": { "provider": "openai", "model": "k3.1-pro" }, "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" }, "headers": { "cache-control": "no-cache", "content-type": "text/event-stream" }, "finish": { "finishReason": "completed", "rawFinishReason": "stop" }, "messageId": "testkit-1" } } }, "turn": { "id": 0, "kind": "prompt", "trigger": "normal", "step": 2, "bypassMaxSteps": false, "promptOnly": false, "pending": [], "starting": false, "startBlocked": false, "gatePassed": true, "promptIds": [ "<msg-1>" ], "headPromptId": "<msg-1>", "origin": { "kind": "user" }, "message": { "role": "user", "content": [ { "type": "text", "text": "Look up before config changes" } ], "attributes": { "promptId": "<msg-1>", "origin": { "kind": "user" }, "createdAt": "<time>", "userMessageId": "<msg-1>" } } } }
      [wire] context.append_loop_event   { "agentId": "main", "event": { "type": "content.part", "uuid": "<uuid-6>", "turnId": "0", "step": 2, "stepUuid": "<uuid-5>", "block": 0, "part": { "type": "think", "think": "The user is waiting for step 2. Let me look at what I know so far, see what is still missing, and then take the shortest way there.", "reasoningKey": "reasoning_content" }, "startedAt": "<time>" }, "time": "<time>" }
      [wire] context.append_loop_event   { "agentId": "main", "event": { "type": "content.part", "uuid": "<uuid-7>", "turnId": "0", "step": 2, "stepUuid": "<uuid-5>", "block": 1, "part": { "type": "text", "text": "Still using the original turn config." }, "startedAt": "<time>" }, "time": "<time>" }
      [wire] usage.record                { "agentId": "main", "model": "mock-model", "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" }, "usageScope": "turn", "time": "<time>" }
      [emit] agent.status.updated        { "time": "<time>", "agentId": "main", "usage": { "byModel": { "mock-model": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" } }, "total": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" }, "currentTurn": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" } } }
      [emit] agent.loop.event            { "time": "<time>", "agentId": "main", "event": { "type": "step.ended", "turnId": 0, "step": 2, "outcome": { "type": "done" } } }
      [wire] context.append_loop_event   { "agentId": "main", "event": { "type": "step.end", "uuid": "<uuid-5>", "turnId": "0", "step": 2, "finishReason": "end_turn", "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" }, "messageId": "testkit-1", "providerFinishReason": "completed", "rawFinishReason": "stop", "provider": "test-provider", "protocol": "openai", "model": "k3.1-pro", "thinkingEffort": "high" }, "time": "<time>" }
      [emit] agent.loop.event            { "time": "<time>", "agentId": "main", "event": { "type": "turn.ended", "turnId": 0, "outcome": { "type": "done" }, "promptIds": [ "<msg-1>" ], "continuation": "none" }, "turn": { "id": 0, "kind": "prompt", "trigger": "normal", "step": 2, "bypassMaxSteps": false, "promptOnly": false, "pending": [], "starting": false, "startBlocked": false, "gatePassed": true, "promptIds": [ "<msg-1>" ], "headPromptId": "<msg-1>", "origin": { "kind": "user" }, "message": { "role": "user", "content": [ { "type": "text", "text": "Look up before config changes" } ], "attributes": { "promptId": "<msg-1>", "origin": { "kind": "user" }, "createdAt": "<time>", "userMessageId": "<msg-1>" } } } }
      [wire] turn.ended                  { "agentId": "main", "turnId": 0, "reason": "completed", "replyModel": { "provider": "openai", "model": "k3.1-pro" }, "modelSteps": [ { "model": "k3.1-pro", "provider": "openai", "isKfc": false, "step": 1, "role": "step" }, { "model": "k3.1-pro", "provider": "openai", "isKfc": false, "step": 2, "role": "step" } ], "continuation": "none", "time": "<time>" }
    `);
    expect(lastModelInput(model())).toMatchInlineSnapshot(`
      messages:
        <last>
        assistant: think "The user is waiting for step 1. Let me look at what I know so far, see what is still missing, and then take the shortest way there." + text "I will look it up."  calls call_lookup:Lookup { "query": "original" }
        tool[call_lookup]: text "original-result"
        user: text <date-reminder>
    `);

    model().script(say('Now the changed config is active.'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Start a fresh turn' }] });

    expect(await ctx.untilTurnEnd()).toMatchInlineSnapshot(`
      [emit] prompt.completed            { "time": "<time>", "agentId": "main", "promptId": "<msg-1>", "finishedAt": "<time>", "reason": "completed" }
      [emit] prompt.submitted            { "time": "<time>", "agentId": "main", "promptId": "<msg-2>", "userMessageId": "<msg-2>", "status": "running", "content": [ { "type": "text", "text": "Start a fresh turn" } ], "origin": { "kind": "user" }, "createdAt": "<time>" }
      [emit] agent.loop.event            { "time": "<time>", "agentId": "main", "event": { "type": "prompt.submitted", "message": { "role": "user", "content": [ { "type": "text", "text": "Start a fresh turn" } ], "attributes": { "promptId": "<msg-2>", "origin": { "kind": "user" }, "createdAt": "<time>", "userMessageId": "<msg-2>" } } } }
      [emit] agent.loop.event            { "time": "<time>", "agentId": "main", "event": { "type": "turn.starting", "turnId": 1, "trigger": "normal", "origin": { "kind": "user" }, "promptIds": [ "<msg-2>" ] } }
      [emit] agent.loop.event            { "time": "<time>", "agentId": "main", "event": { "type": "turn.started", "turnId": 1, "trigger": "normal", "origin": { "kind": "user" }, "promptIds": [ "<msg-2>" ] }, "turn": { "id": 1, "kind": "prompt", "trigger": "normal", "step": 0, "bypassMaxSteps": false, "promptOnly": false, "pending": [ { "kind": "normal", "message": { "role": "user", "content": [ { "type": "text", "text": "Start a fresh turn" } ], "attributes": { "promptId": "<msg-2>", "origin": { "kind": "user" }, "createdAt": "<time>", "userMessageId": "<msg-2>" } } } ], "starting": false, "startBlocked": false, "gatePassed": false, "promptIds": [ "<msg-2>" ], "headPromptId": "<msg-2>", "origin": { "kind": "user" }, "message": { "role": "user", "content": [ { "type": "text", "text": "Start a fresh turn" } ], "attributes": { "promptId": "<msg-2>", "origin": { "kind": "user" }, "createdAt": "<time>", "userMessageId": "<msg-2>" } } } }
      [emit] agent.loop.event            { "time": "<time>", "agentId": "main", "event": { "type": "message.appended", "turnId": 1, "source": "normal", "promptId": "<msg-2>", "message": { "role": "user", "content": [ { "type": "text", "text": "Start a fresh turn" } ], "attributes": { "promptId": "<msg-2>", "origin": { "kind": "user" }, "createdAt": "<time>", "userMessageId": "<msg-2>" } } }, "turn": { "id": 1, "kind": "prompt", "trigger": "normal", "step": 0, "bypassMaxSteps": false, "promptOnly": false, "pending": [], "starting": false, "startBlocked": false, "gatePassed": true, "promptIds": [ "<msg-2>" ], "headPromptId": "<msg-2>", "origin": { "kind": "user" }, "message": { "role": "user", "content": [ { "type": "text", "text": "Start a fresh turn" } ], "attributes": { "promptId": "<msg-2>", "origin": { "kind": "user" }, "createdAt": "<time>", "userMessageId": "<msg-2>" } } } }
      [wire] turn.prompt                 { "agentId": "main", "input": [ { "type": "text", "text": "Start a fresh turn" } ], "origin": { "kind": "user" }, "promptId": "<msg-2>", "turnId": 1, "trigger": "normal", "time": "<time>" }
      [wire] context.append_message      { "agentId": "main", "message": { "role": "user", "content": [ { "type": "text", "text": "Start a fresh turn" } ], "toolCalls": [], "id": "<msg-2>", "origin": { "kind": "user" } }, "time": "<time>" }
      [emit] agent.loop.event            { "time": "<time>", "agentId": "main", "event": { "type": "step.starting", "turnId": 1, "step": 1, "stepId": "<uuid-8>" } }
      [emit] agent.loop.event            { "time": "<time>", "agentId": "main", "event": { "type": "step.started", "turnId": 1, "step": 1, "stepId": "<uuid-8>" }, "turn": { "id": 1, "kind": "prompt", "trigger": "normal", "step": 1, "bypassMaxSteps": false, "promptOnly": false, "pending": [], "starting": false, "startBlocked": false, "gatePassed": true, "promptIds": [ "<msg-2>" ], "headPromptId": "<msg-2>", "origin": { "kind": "user" }, "message": { "role": "user", "content": [ { "type": "text", "text": "Start a fresh turn" } ], "attributes": { "promptId": "<msg-2>", "origin": { "kind": "user" }, "createdAt": "<time>", "userMessageId": "<msg-2>" } } } }
      [emit] agent.loop.event            { "time": "<time>", "agentId": "main", "event": { "type": "tools.settled", "tools": [ "Agent", "AgentSwarm", "AskUserQuestion", "Bash", "CreateGoal", "CronCreate", "CronDelete", "CronList", "Edit", "ExitPlanMode", "FetchURL", "GetGoal", "Glob", "Grep", "Read", "select_tools", "SetGoalBudget", "Skill", "TaskList", "TaskOutput", "TaskStop", "TodoList", "UpdateGoal", "Write" ] } }
      [emit] agent.loop.event            { "time": "<time>", "agentId": "main", "event": { "type": "llm.started", "provider": "openai", "model": "changed-model", "thinkingEffort": "off", "systemPromptHash": "7617cb8b42659214c397a1d7505fce204b673b078a10de8bcccc697d88dcda56", "toolsHash": "<tools-hash>", "messageCount": 6, "turnId": 1, "step": 1 } }
      [wire] context.append_loop_event   { "agentId": "main", "event": { "type": "step.begin", "uuid": "<uuid-8>", "turnId": "1", "step": 1 }, "time": "<time>" }
      [wire] llm.tools_snapshot          { "agentId": "main", "hash": "<tools-hash>", "tools": [ "Agent", "AgentSwarm", "AskUserQuestion", "Bash", "CreateGoal", "CronCreate", "CronDelete", "CronList", "Edit", "ExitPlanMode", "FetchURL", "GetGoal", "Glob", "Grep", "Read", "SetGoalBudget", "Skill", "TaskList", "TaskOutput", "TaskStop", "TodoList", "UpdateGoal", "Write" ], "time": "<time>" }
      [emit] agent.loop.event            { "time": "<time>", "agentId": "main", "event": { "type": "llm.requested", "provider": "openai", "model": "changed-model", "thinkingEffort": "off", "systemPromptHash": "7617cb8b42659214c397a1d7505fce204b673b078a10de8bcccc697d88dcda56", "toolsHash": "<tools-hash>", "messageCount": 6, "attempt": 1, "turnId": 1, "step": 1 } }
      [emit] agent.loop.event            { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.response_header", "headers": { "cache-control": "no-cache", "content-type": "text/event-stream" }, "turnId": 1, "step": 1 } }
      [emit] agent.loop.event            { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.message_id", "messageId": "testkit-2", "turnId": 1, "step": 1 } }
      [emit] agent.loop.event            { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.part", "part": { "type": "text", "text": "Now the changed config is active." }, "block": 0, "turnId": 1, "step": 1 } }
      [emit] agent.loop.event            { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.usage", "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>", "raw": { "prompt_tokens": "<tokens>", "completion_tokens": "<tokens>", "total_tokens": "<tokens>", "cached_tokens": "<tokens>", "prompt_tokens_details": { "cached_tokens": "<tokens>" } } }, "turnId": 1, "step": 1 } }
      [emit] agent.loop.event            { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.finish", "finish": { "finishReason": "completed", "rawFinishReason": "stop" }, "turnId": 1, "step": 1 } }
      [emit] agent.loop.event            { "time": "<time>", "agentId": "main", "event": { "type": "llm.delta.timing", "turnId": 1, "step": 1 } }
      [emit] agent.loop.event            { "time": "<time>", "agentId": "main", "event": { "type": "llm.ended", "turnId": 1, "step": 1, "outcome": { "type": "done", "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" }, "timing": {}, "finish": { "finishReason": "completed", "rawFinishReason": "stop" }, "messageId": "testkit-2" } } }
      [emit] agent.loop.event            { "time": "<time>", "agentId": "main", "event": { "type": "message.appended", "turnId": 1, "step": 1, "source": "llm", "message": { "role": "assistant", "content": [ { "type": "text", "text": "Now the changed config is active." } ], "toolCalls": [], "attributes": { "source": "llm", "model": { "provider": "openai", "model": "changed-model" }, "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" }, "headers": { "cache-control": "no-cache", "content-type": "text/event-stream" }, "finish": { "finishReason": "completed", "rawFinishReason": "stop" }, "messageId": "testkit-2" } } }, "turn": { "id": 1, "kind": "prompt", "trigger": "normal", "step": 1, "bypassMaxSteps": false, "promptOnly": false, "pending": [], "starting": false, "startBlocked": false, "gatePassed": true, "promptIds": [ "<msg-2>" ], "headPromptId": "<msg-2>", "origin": { "kind": "user" }, "message": { "role": "user", "content": [ { "type": "text", "text": "Start a fresh turn" } ], "attributes": { "promptId": "<msg-2>", "origin": { "kind": "user" }, "createdAt": "<time>", "userMessageId": "<msg-2>" } } } }
      [wire] context.append_loop_event   { "agentId": "main", "event": { "type": "content.part", "uuid": "<uuid-9>", "turnId": "1", "step": 1, "stepUuid": "<uuid-8>", "block": 0, "part": { "type": "text", "text": "Now the changed config is active." }, "startedAt": "<time>" }, "time": "<time>" }
      [wire] usage.record                { "agentId": "main", "model": "changed-model", "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" }, "usageScope": "turn", "time": "<time>" }
      [emit] agent.status.updated        { "time": "<time>", "agentId": "main", "usage": { "byModel": { "mock-model": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" }, "changed-model": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" } }, "total": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" }, "currentTurn": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" } } }
      [emit] agent.loop.event            { "time": "<time>", "agentId": "main", "event": { "type": "step.ended", "turnId": 1, "step": 1, "outcome": { "type": "done" } } }
      [wire] context.append_loop_event   { "agentId": "main", "event": { "type": "step.end", "uuid": "<uuid-8>", "turnId": "1", "step": 1, "finishReason": "end_turn", "usage": { "inputOther": "<tokens>", "output": "<tokens>", "inputCacheRead": "<tokens>", "inputCacheCreation": "<tokens>" }, "messageId": "testkit-2", "providerFinishReason": "completed", "rawFinishReason": "stop", "provider": "test-provider", "protocol": "openai", "model": "changed-model", "thinkingEffort": "off" }, "time": "<time>" }
      [emit] agent.loop.event            { "time": "<time>", "agentId": "main", "event": { "type": "turn.ended", "turnId": 1, "outcome": { "type": "done" }, "promptIds": [ "<msg-2>" ], "continuation": "none" }, "turn": { "id": 1, "kind": "prompt", "trigger": "normal", "step": 1, "bypassMaxSteps": false, "promptOnly": false, "pending": [], "starting": false, "startBlocked": false, "gatePassed": true, "promptIds": [ "<msg-2>" ], "headPromptId": "<msg-2>", "origin": { "kind": "user" }, "message": { "role": "user", "content": [ { "type": "text", "text": "Start a fresh turn" } ], "attributes": { "promptId": "<msg-2>", "origin": { "kind": "user" }, "createdAt": "<time>", "userMessageId": "<msg-2>" } } } }
      [wire] turn.ended                  { "agentId": "main", "turnId": 1, "reason": "completed", "replyModel": { "provider": "openai", "model": "changed-model" }, "modelSteps": [ { "model": "changed-model", "provider": "openai", "isKfc": false, "step": 1, "role": "step" } ], "continuation": "none", "time": "<time>" }
    `);
    expect(lastModelInput(model())).toMatchInlineSnapshot(`
      system: "Changed system prompt."
      tools: Agent, AgentSwarm, AskUserQuestion, Bash, CreateGoal, CronCreate, CronDelete, CronList, Edit, ExitPlanMode, FetchURL, GetGoal, Glob, Grep, Read, SetGoalBudget, Skill, TaskList, TaskOutput, TaskStop, TodoList, UpdateGoal, Write
      messages:
        <last>
        assistant: think "The user is waiting for step 2. Let me look at what I know so far, see what is still missing, and then take the shortest way there." + text "Still using the original turn config."
        user: text "Start a fresh turn"
    `);
  });
});

describe('ConfigService startup', () => {
  it('has the settings of a file saved with a byte order mark before the first load ends', async () => {
    const home = await mkdtemp(join(tmpdir(), 'kimi-cfg-bom-'));
    const disposables = new DisposableStore();
    try {
      await writeFile(join(home, 'config.toml'), '\uFEFF[cron]\ndisabled = true\n');
      const ix = disposables.add(configContainer());
      ix.stub(ILogService, stubLog());
      ix.stub(IBootstrapService, stubBootstrap(home));
      ix.stub(IFileSystemStorageService, new InMemoryStorageService());
      ix.set(IAtomicTomlDocumentStore, new SyncDescriptor(TomlAtomicDocumentStore));
      ix.set(IConfigRegistry, new SyncDescriptor(ConfigRegistry));
      ix.set(IConfigService, new SyncDescriptor(ConfigService));
      const config = ix.get(IConfigService);

      expect(config.get<CronConfig>('cron').disabled).toBe(true);
      await config.ready;
    } finally {
      disposables.dispose();
      await rm(home, { recursive: true, force: true });
    }
  });
});

describe('ConfigService env overlay (live)', () => {
  it('re-applies env bindings on every get()', async () => {
    const env: Record<string, string> = { KIMI_DISABLE_CRON: '0' };
    const disposables = new DisposableStore();
    const ix = disposables.add(configContainer());
    ix.stub(ILogService, stubLog());
    ix.stub(IBootstrapService, stubBootstrap('/tmp/kimi-cfg', env));
    ix.stub(IFileSystemStorageService, new InMemoryStorageService());
    ix.set(IAtomicTomlDocumentStore, new SyncDescriptor(TomlAtomicDocumentStore));
    ix.set(IConfigRegistry, new SyncDescriptor(ConfigRegistry));
    ix.set(IConfigService, new SyncDescriptor(ConfigService));
    const config = ix.get(IConfigService);
    await config.ready;

    expect(config.get<CronConfig>('cron').disabled).toBe(false);
    env['KIMI_DISABLE_CRON'] = '1';
    expect(config.get<CronConfig>('cron').disabled).toBe(true);
    env['KIMI_DISABLE_CRON'] = '0';
    expect(config.get<CronConfig>('cron').disabled).toBe(false);

    disposables.dispose();
  });

  it('re-validates an env-bound section only when its env values change', async () => {
    const env: Record<string, string> = {};
    const disposables = new DisposableStore();
    const ix = disposables.add(configContainer());
    ix.stub(ILogService, stubLog());
    ix.stub(IBootstrapService, stubBootstrap('/tmp/kimi-cfg', env));
    ix.stub(IFileSystemStorageService, new InMemoryStorageService());
    ix.set(IAtomicTomlDocumentStore, new SyncDescriptor(TomlAtomicDocumentStore));
    ix.set(IConfigRegistry, new SyncDescriptor(ConfigRegistry));
    ix.set(IConfigService, new SyncDescriptor(ConfigService));
    const config = ix.get(IConfigService);
    await config.ready;

    const parse = vi.fn((value: unknown) => value as { value?: string });
    ix.get(IConfigRegistry).registerSection('memoDemo', { parse }, {
      env: { value: 'MEMO_DEMO_ENV' },
    });
    parse.mockClear();

    expect(config.get<{ value?: string }>('memoDemo')).toEqual({});
    expect(config.get<{ value?: string }>('memoDemo')).toEqual({});
    expect(parse).toHaveBeenCalledTimes(1);

    env['MEMO_DEMO_ENV'] = 'from-env';
    expect(config.get<{ value?: string }>('memoDemo')).toEqual({ value: 'from-env' });
    expect(config.get<{ value?: string }>('memoDemo')).toEqual({ value: 'from-env' });
    expect(parse).toHaveBeenCalledTimes(2);

    delete env['MEMO_DEMO_ENV'];
    expect(config.get<{ value?: string }>('memoDemo')).toEqual({});
    expect(parse).toHaveBeenCalledTimes(3);

    disposables.dispose();
  });

  it('drops a memoized env-bound value when its domain is re-registered by another section', async () => {
    const env: Record<string, string> = { REBOUND_DEMO_ENV: 'x' };
    const disposables = new DisposableStore();
    const ix = disposables.add(configContainer());
    ix.stub(ILogService, stubLog());
    ix.stub(IBootstrapService, stubBootstrap('/tmp/kimi-cfg', env));
    ix.stub(IFileSystemStorageService, new InMemoryStorageService());
    ix.set(IAtomicTomlDocumentStore, new SyncDescriptor(TomlAtomicDocumentStore));
    ix.set(IConfigRegistry, new SyncDescriptor(ConfigRegistry));
    ix.set(IConfigService, new SyncDescriptor(ConfigService));
    const config = ix.get(IConfigService);
    await config.ready;
    const registry = ix.get(IConfigRegistry);

    registry.registerSection(
      'reboundDemo',
      { parse: (value: unknown) => `first:${String(value)}` },
      { env: 'REBOUND_DEMO_ENV' },
    );
    expect(config.get('reboundDemo')).toBe('first:x');

    registry.unregisterSection('reboundDemo');
    registry.registerSection(
      'reboundDemo',
      { parse: (value: unknown) => `second:${String(value)}` },
      { env: 'REBOUND_DEMO_ENV' },
    );
    expect(config.get('reboundDemo')).toBe('second:x');

    disposables.dispose();
  });

  it('applies a scalar section env binding and keeps it out of the file', async () => {
    const env: Record<string, string> = {};
    const disposables = new DisposableStore();
    const ix = disposables.add(configContainer());
    ix.stub(ILogService, stubLog());
    ix.stub(IBootstrapService, stubBootstrap('/tmp/kimi-cfg', env));
    ix.stub(IFileSystemStorageService, new InMemoryStorageService());
    ix.set(IAtomicTomlDocumentStore, new SyncDescriptor(TomlAtomicDocumentStore));
    ix.set(IConfigRegistry, new SyncDescriptor(ConfigRegistry));
    ix.set(IConfigService, new SyncDescriptor(ConfigService));
    const config = ix.get(IConfigService);
    await config.ready;

    expect(config.get(BUILTIN_PRODUCT_SKILLS_SECTION)).toBe(true);

    env['KIMI_CODE_BUILTIN_PRODUCT_SKILLS'] = '0';
    expect(config.get(BUILTIN_PRODUCT_SKILLS_SECTION)).toBe(false);

    await config.replace(BUILTIN_PRODUCT_SKILLS_SECTION, true);
    delete env['KIMI_CODE_BUILTIN_PRODUCT_SKILLS'];
    expect(config.get(BUILTIN_PRODUCT_SKILLS_SECTION)).toBe(true);

    disposables.dispose();
  });

  it('keeps the file value when a scalar section env value fails to parse', async () => {
    const env: Record<string, string> = {};
    const disposables = new DisposableStore();
    const ix = disposables.add(configContainer());
    ix.stub(ILogService, stubLog());
    ix.stub(IBootstrapService, stubBootstrap('/tmp/kimi-cfg', env));
    ix.stub(IFileSystemStorageService, new InMemoryStorageService());
    ix.set(IAtomicTomlDocumentStore, new SyncDescriptor(TomlAtomicDocumentStore));
    ix.set(IConfigRegistry, new SyncDescriptor(ConfigRegistry));
    ix.set(IConfigService, new SyncDescriptor(ConfigService));
    const config = ix.get(IConfigService);
    await config.ready;
    await config.replace(BUILTIN_PRODUCT_SKILLS_SECTION, false);

    for (const invalid of ['', '   ', 'maybe']) {
      env['KIMI_CODE_BUILTIN_PRODUCT_SKILLS'] = invalid;
      expect(config.get(BUILTIN_PRODUCT_SKILLS_SECTION)).toBe(false);
    }

    env['KIMI_CODE_BUILTIN_PRODUCT_SKILLS'] = 'on';
    expect(config.get(BUILTIN_PRODUCT_SKILLS_SECTION)).toBe(true);

    disposables.dispose();
  });

  it('keeps the Kimi effort force separate from the configured effort', async () => {
    const env: Record<string, string> = { KIMI_MODEL_THINKING_EFFORT: 'max' };
    const disposables = new DisposableStore();
    const ix = disposables.add(configContainer());
    ix.stub(ILogService, stubLog());
    ix.stub(IBootstrapService, stubBootstrap('/tmp/kimi-cfg', env));
    ix.stub(IFileSystemStorageService, new InMemoryStorageService());
    ix.set(IAtomicTomlDocumentStore, new SyncDescriptor(TomlAtomicDocumentStore));
    ix.set(IConfigRegistry, new SyncDescriptor(ConfigRegistry));
    ix.set(IConfigService, new SyncDescriptor(ConfigService));
    const config = ix.get(IConfigService);
    await config.ready;
    await config.set(THINKING_SECTION, { effort: 'low' });

    expect(config.get<ThinkingConfig>(THINKING_SECTION)).toEqual({
      effort: 'low',
      forcedEffort: 'max',
    });

    disposables.dispose();
  });

  it('strips the Kimi effort force before persisting thinking config', async () => {
    const disposables = new DisposableStore();
    const ix = disposables.add(configContainer());
    ix.stub(ILogService, stubLog());
    ix.stub(IBootstrapService, stubBootstrap('/tmp/kimi-cfg'));
    ix.stub(IFileSystemStorageService, new InMemoryStorageService());
    ix.set(IAtomicTomlDocumentStore, new SyncDescriptor(TomlAtomicDocumentStore));
    ix.set(IConfigRegistry, new SyncDescriptor(ConfigRegistry));
    ix.set(IConfigService, new SyncDescriptor(ConfigService));
    const config = ix.get(IConfigService);
    await config.ready;

    await config.set(THINKING_SECTION, { effort: 'low', forcedEffort: 'max' });

    expect(config.inspect<ThinkingConfig>(THINKING_SECTION).userValue).toEqual({
      effort: 'low',
    });

    disposables.dispose();
  });

  it('deletes a scalar section on replace(undefined) — set(undefined) cannot', async () => {
    const disposables = new DisposableStore();
    const ix = disposables.add(configContainer());
    ix.stub(ILogService, stubLog());
    ix.stub(IBootstrapService, stubBootstrap('/tmp/kimi-cfg'));
    ix.stub(IFileSystemStorageService, new InMemoryStorageService());
    ix.set(IAtomicTomlDocumentStore, new SyncDescriptor(TomlAtomicDocumentStore));
    ix.set(IConfigRegistry, new SyncDescriptor(ConfigRegistry));
    ix.set(IConfigService, new SyncDescriptor(ConfigService));
    const config = ix.get(IConfigService);
    await config.ready;

    await config.replace('defaultModel', 'kimi-code/kimi-k2');
    expect(config.get<string>('defaultModel')).toBe('kimi-code/kimi-k2');

    await config.set('defaultModel', undefined);
    expect(config.get<string>('defaultModel')).toBe('kimi-code/kimi-k2');

    await config.replace('defaultModel', undefined);
    expect(config.get<string>('defaultModel')).toBeUndefined();

    disposables.dispose();
  });

  it('marks the env-injected flat model ready in the auth legacy summary', async () => {
    const env: Record<string, string> = { KIMI_MODEL_NAME: 'kimi-for-coding' };
    const disposables = new DisposableStore();
    const ix = disposables.add(configContainer());
    ix.stub(ILogService, stubLog());
    ix.stub(IBootstrapService, stubBootstrap('/tmp/kimi-cfg', env));
    ix.stub(IFileSystemStorageService, new InMemoryStorageService());
    ix.stub(IOAuthService, { status: vi.fn() } as unknown as IOAuthService);
    ix.set(IAtomicTomlDocumentStore, new SyncDescriptor(TomlAtomicDocumentStore));
    ix.set(IConfigRegistry, new SyncDescriptor(ConfigRegistry));
    ix.set(IConfigService, new SyncDescriptor(ConfigService));
    ix.set(IAuthLegacyService, new SyncDescriptor(AuthLegacyService));

    const summary = await ix.get(IAuthLegacyService).get();

    expect(summary).toEqual({
      models_ready: true,
      providers_count: 1,
      managed_provider: null,
    });

    disposables.dispose();
  });

  it('overlays KIMI_CODE_MODEL_STREAM per field, warns on invalid values, and strips only env-bound fields on write', async () => {
    const env: Record<string, string> = {
      KIMI_CODE_MODEL_STREAM: '0',
      KIMI_MODEL_TEMPERATURE: '0.7',
    };
    const disposables = new DisposableStore();
    const ix = disposables.add(configContainer());
    ix.stub(ILogService, stubLog());
    ix.stub(IBootstrapService, stubBootstrap('/tmp/kimi-cfg', env));
    ix.stub(IFileSystemStorageService, new InMemoryStorageService());
    ix.set(IAtomicTomlDocumentStore, new SyncDescriptor(TomlAtomicDocumentStore));
    ix.set(IConfigRegistry, new SyncDescriptor(ConfigRegistry));
    ix.set(IConfigService, new SyncDescriptor(ConfigService));
    const config = ix.get(IConfigService);
    await config.ready;

    await config.set('modelOverrides', { topP: 0.9, stream: true });
    expect(config.get('modelOverrides')).toEqual({
      temperature: 0.7,
      topP: 0.9,
      stream: false,
    });
    expect(config.inspect('modelOverrides').userValue).toEqual({ topP: 0.9 });

    env['KIMI_CODE_MODEL_STREAM'] = 'maybe';
    await config.reload();
    expect(config.diagnostics().map((item) => item.message).join('\n')).toContain(
      'KIMI_CODE_MODEL_STREAM must be a boolean',
    );

    await config.set('modelOverrides', { stream: false });
    expect(config.inspect('modelOverrides').userValue).toEqual({ topP: 0.9, stream: false });

    disposables.dispose();
  });
});

describe('services config section env bindings', () => {
  function createConfig(env: Record<string, string>): {
    config: IConfigService;
    disposables: DisposableStore;
  } {
    const disposables = new DisposableStore();
    const ix = disposables.add(configContainer());
    ix.stub(ILogService, stubLog());
    ix.stub(IBootstrapService, stubBootstrap('/tmp/kimi-cfg', env));
    ix.stub(IFileSystemStorageService, new InMemoryStorageService());
    ix.set(IAtomicTomlDocumentStore, new SyncDescriptor(TomlAtomicDocumentStore));
    ix.set(IConfigRegistry, new SyncDescriptor(ConfigRegistry));
    ix.set(IConfigService, new SyncDescriptor(ConfigService));
    return { config: ix.get(IConfigService), disposables };
  }

  it('resolves moonshot_search / moonshot_fetch fields from KIMI_WEB_* env vars', async () => {
    const { config, disposables } = createConfig({
      [WEB_SEARCH_BASE_URL_ENV]: 'https://search-env.example/search',
      [WEB_SEARCH_API_KEY_ENV]: 'env-search-key',
      [WEB_FETCH_BASE_URL_ENV]: 'https://fetch-env.example/fetch',
      [WEB_FETCH_API_KEY_ENV]: 'env-fetch-key',
    });
    await config.ready;

    expect(config.get<ServicesConfig>(SERVICES_SECTION)).toEqual({
      moonshotSearch: { baseUrl: 'https://search-env.example/search', apiKey: 'env-search-key' },
      moonshotFetch: { baseUrl: 'https://fetch-env.example/fetch', apiKey: 'env-fetch-key' },
    });

    disposables.dispose();
  });

  it('does not inherit persisted credentials when env selects a service endpoint', async () => {
    const env: Record<string, string> = {};
    const { config, disposables } = createConfig(env);
    await config.ready;
    await config.set(SERVICES_SECTION, {
      moonshotSearch: {
        baseUrl: 'https://file.example/search',
        apiKey: 'file-search-key',
        oauth: { storage: 'file', key: 'oauth/search' },
        customHeaders: { Authorization: 'Bearer configured-search-secret' },
      },
      moonshotFetch: {
        baseUrl: 'https://file.example/fetch',
        apiKey: 'file-fetch-key',
        oauth: { storage: 'file', key: 'oauth/fetch' },
        customHeaders: { Authorization: 'Bearer configured-fetch-secret' },
      },
    });
    Object.assign(env, {
      [WEB_SEARCH_BASE_URL_ENV]: 'https://search-env.example/search',
      [WEB_SEARCH_API_KEY_ENV]: 'env-search-key',
      [WEB_FETCH_BASE_URL_ENV]: 'https://fetch-env.example/fetch',
      [WEB_FETCH_API_KEY_ENV]: 'env-fetch-key',
    });

    expect(config.get<ServicesConfig>(SERVICES_SECTION)).toEqual({
      moonshotSearch: {
        baseUrl: 'https://search-env.example/search',
        apiKey: 'env-search-key',
      },
      moonshotFetch: {
        baseUrl: 'https://fetch-env.example/fetch',
        apiKey: 'env-fetch-key',
      },
    });

    disposables.dispose();
  });

  it('uses an env API key instead of persisted OAuth for a configured endpoint', async () => {
    const env: Record<string, string> = {};
    const { config, disposables } = createConfig(env);
    await config.ready;
    await config.set(SERVICES_SECTION, {
      moonshotSearch: {
        baseUrl: 'https://file.example/search',
        oauth: { storage: 'file', key: 'oauth/search' },
        customHeaders: { 'X-Service': 'search' },
      },
    });
    env[WEB_SEARCH_API_KEY_ENV] = 'env-search-key';

    expect(config.get<ServicesConfig>(SERVICES_SECTION)?.moonshotSearch).toEqual({
      baseUrl: 'https://file.example/search',
      apiKey: 'env-search-key',
      customHeaders: { 'X-Service': 'search' },
    });

    disposables.dispose();
  });

  it('ignores blank env values instead of masking the file value', async () => {
    const { config, disposables } = createConfig({ [WEB_SEARCH_BASE_URL_ENV]: '   ' });
    await config.ready;
    await config.set(SERVICES_SECTION, {
      moonshotSearch: { baseUrl: 'https://file.example/search' },
    });

    expect(config.get<ServicesConfig>(SERVICES_SECTION)?.moonshotSearch).toEqual({
      baseUrl: 'https://file.example/search',
    });

    disposables.dispose();
  });

  it('strips env-derived fields before persisting a round-tripped effective value', async () => {
    const { config, disposables } = createConfig({
      [WEB_FETCH_BASE_URL_ENV]: 'https://fetch-env.example/fetch',
      [WEB_FETCH_API_KEY_ENV]: 'env-fetch-key',
    });
    await config.ready;
    await config.set(SERVICES_SECTION, {
      moonshotSearch: { baseUrl: 'https://file.example/search' },
    });

    const effective = config.get<ServicesConfig>(SERVICES_SECTION);
    expect(effective?.moonshotFetch).toEqual({
      baseUrl: 'https://fetch-env.example/fetch',
      apiKey: 'env-fetch-key',
    });

    await config.replace(SERVICES_SECTION, effective);
    expect(config.inspect<ServicesConfig>(SERVICES_SECTION).userValue).toEqual({
      moonshotSearch: { baseUrl: 'https://file.example/search' },
    });

    disposables.dispose();
  });

  it('clears the section on replace(undefined) even with env vars set', async () => {
    const { config, disposables } = createConfig({
      [WEB_SEARCH_BASE_URL_ENV]: 'https://search-env.example/search',
    });
    await config.ready;
    await config.set(SERVICES_SECTION, {
      moonshotSearch: { baseUrl: 'https://file.example/search' },
    });

    await config.replace(SERVICES_SECTION, undefined);

    expect(config.inspect<ServicesConfig>(SERVICES_SECTION).userValue).toBeUndefined();
    expect(config.get<ServicesConfig>(SERVICES_SECTION)?.moonshotSearch?.baseUrl).toBe(
      'https://search-env.example/search',
    );

    disposables.dispose();
  });
});

describe('tools config section env bindings', () => {
  function createConfig(env: Record<string, string>): {
    config: IConfigService;
    disposables: DisposableStore;
  } {
    const disposables = new DisposableStore();
    const ix = disposables.add(configContainer());
    ix.stub(ILogService, stubLog());
    ix.stub(IBootstrapService, stubBootstrap('/tmp/kimi-cfg', env));
    ix.stub(IFileSystemStorageService, new InMemoryStorageService());
    ix.set(IAtomicTomlDocumentStore, new SyncDescriptor(TomlAtomicDocumentStore));
    ix.set(IConfigRegistry, new SyncDescriptor(ConfigRegistry));
    ix.set(IConfigService, new SyncDescriptor(ConfigService));
    return { config: ix.get(IConfigService), disposables };
  }

  it('parses comma-separated KIMI_CODE_TOOLS_DISABLED and replaces [tools].disabled', async () => {
    const env: Record<string, string> = {};
    const { config, disposables } = createConfig(env);
    await config.ready;
    await config.set(TOOLS_SECTION, { disabled: ['Read'] });

    env[TOOLS_DISABLED_ENV] = 'Agent, Bash ,mcp__github__*,';
    expect(config.get<ToolsConfig>(TOOLS_SECTION)?.disabled).toEqual([
      'Agent',
      'Bash',
      'mcp__github__*',
    ]);

    for (const blank of ['', '   ', ' , , ']) {
      env[TOOLS_DISABLED_ENV] = blank;
      expect(config.get<ToolsConfig>(TOOLS_SECTION)?.disabled).toEqual(['Read']);
    }

    delete env[TOOLS_DISABLED_ENV];
    expect(config.get<ToolsConfig>(TOOLS_SECTION)?.disabled).toEqual(['Read']);

    disposables.dispose();
  });

  it('strips env-derived disabled list before persisting a round-tripped effective value', async () => {
    const env: Record<string, string> = {};
    const { config, disposables } = createConfig(env);
    await config.ready;
    await config.set(TOOLS_SECTION, { enabled: ['Read', 'Bash'], disabled: ['Read'] });

    env[TOOLS_DISABLED_ENV] = 'Agent,mcp__github__*';
    const effective = config.get<ToolsConfig>(TOOLS_SECTION);
    expect(effective?.disabled).toEqual(['Agent', 'mcp__github__*']);

    await config.replace(TOOLS_SECTION, effective);
    await config.set(TOOLS_SECTION, { enabled: ['Read'] });
    expect(config.inspect<ToolsConfig>(TOOLS_SECTION).userValue).toEqual({
      enabled: ['Read'],
      disabled: ['Read'],
    });
    disposables.dispose();

    const empty = createConfig({ [TOOLS_DISABLED_ENV]: 'Agent,mcp__github__*' });
    await empty.config.ready;
    await empty.config.set(TOOLS_SECTION, empty.config.get<ToolsConfig>(TOOLS_SECTION));
    expect(empty.config.inspect<ToolsConfig>(TOOLS_SECTION).userValue).toBeUndefined();
    empty.disposables.dispose();
  });
});

describe('skill config sections', () => {
  it('registers defaults for extraSkillDirs and mergeAllAvailableSkills', () => {
    const registry = new ConfigRegistry();

    expect(registry.getSection(EXTRA_SKILL_DIRS_SECTION)?.defaultValue).toEqual([]);
    expect(registry.getSection(MERGE_ALL_AVAILABLE_SKILLS_SECTION)?.defaultValue).toBe(true);
  });
});

describe('defaultPermissionMode config section', () => {
  it('registers the defaultPermissionMode section and not a yolo domain', () => {
    const registry = new ConfigRegistry();

    const section = registry.getSection(DEFAULT_PERMISSION_MODE_SECTION);
    expect(section).toBeDefined();
    expect(registry.validate(DEFAULT_PERMISSION_MODE_SECTION, 'auto')).toBe('auto');
    expect(registry.validate(DEFAULT_PERMISSION_MODE_SECTION, 'yolo')).toBe('yolo');
    expect(() => registry.validate(DEFAULT_PERMISSION_MODE_SECTION, 'bogus')).toThrow();

    expect(registry.getSection('yolo')).toBeUndefined();
  });
});

describe('Read config section', () => {
  it('accepts positive character budgets and rejects invalid limits', () => {
    const registry = new ConfigRegistry();

    expect(registry.validate(READ_SECTION, { defaultMaxChars: 200_000, maxChars: 750_000 }))
      .toEqual({ defaultMaxChars: 200_000, maxChars: 750_000 });
    expect(registry.validate(READ_SECTION, { maxChars: 1_000 })).toEqual({ maxChars: 1_000 });
    expect(() => registry.validate(READ_SECTION, { defaultMaxChars: 0 })).toThrow();
    expect(() => registry.validate(READ_SECTION, { maxChars: -1 })).toThrow();
    expect(() => registry.validate(READ_SECTION, { maxChars: 1.5 })).toThrow();
    expect(() => registry.validate(READ_SECTION, { maxChars: Infinity })).toThrow();
  });
});

describe('image config section', () => {
  it('registers the image section with an empty default and a positive-int schema', () => {
    const registry = new ConfigRegistry();

    const section = registry.getSection(IMAGE_SECTION);
    expect(section).toBeDefined();
    expect(section?.defaultValue).toEqual({});

    expect(registry.validate(IMAGE_SECTION, {})).toEqual({});
    expect(
      registry.validate(IMAGE_SECTION, { maxEdgePx: 1500, readByteBudget: 131072 }),
    ).toEqual({ maxEdgePx: 1500, readByteBudget: 131072 });
    expect(registry.validate(IMAGE_SECTION, { maxEdgePx: 1500 })).toEqual({ maxEdgePx: 1500 });
    expect(() => registry.validate(IMAGE_SECTION, { maxEdgePx: 0 })).toThrow();
    expect(() => registry.validate(IMAGE_SECTION, { readByteBudget: 1.5 })).toThrow();
  });

  it('re-applies image env bindings on every get() and ignores invalid env', async () => {
    const env: Record<string, string> = {};
    const disposables = new DisposableStore();
    const ix = disposables.add(configContainer());
    ix.stub(ILogService, stubLog());
    ix.stub(IBootstrapService, stubBootstrap('/tmp/kimi-cfg', env));
    ix.stub(IFileSystemStorageService, new InMemoryStorageService());
    ix.set(IAtomicTomlDocumentStore, new SyncDescriptor(TomlAtomicDocumentStore));
    ix.set(IConfigRegistry, new SyncDescriptor(ConfigRegistry));
    ix.set(IConfigService, new SyncDescriptor(ConfigService));
    const config = ix.get(IConfigService);
    await config.ready;

    expect(config.get<ImageConfig>(IMAGE_SECTION)).toEqual({});

    env['KIMI_IMAGE_MAX_EDGE_PX'] = 'abc';
    env['KIMI_IMAGE_READ_BYTE_BUDGET'] = '-1';
    expect(config.get<ImageConfig>(IMAGE_SECTION)).toEqual({});

    env['KIMI_IMAGE_MAX_EDGE_PX'] = '1500';
    env['KIMI_IMAGE_READ_BYTE_BUDGET'] = '131072';
    expect(config.get<ImageConfig>(IMAGE_SECTION)).toEqual({
      maxEdgePx: 1500,
      readByteBudget: 131072,
    });

    env['KIMI_IMAGE_MAX_EDGE_PX'] = '2500';
    expect(config.get<ImageConfig>(IMAGE_SECTION).maxEdgePx).toBe(2500);

    disposables.dispose();
  });

  it('restores env-owned fields to the raw value on set() while the env var is set', async () => {
    const env: Record<string, string> = { 'KIMI_IMAGE_MAX_EDGE_PX': '1500' };
    const disposables = new DisposableStore();
    const ix = disposables.add(configContainer());
    const storage = new InMemoryStorageService();
    await storage.write(
      '',
      'config.toml',
      new TextEncoder().encode('[image]\nread_byte_budget = 131072\n'),
    );
    ix.stub(ILogService, stubLog());
    ix.stub(IBootstrapService, stubBootstrap('/tmp/kimi-cfg', env));
    ix.stub(IFileSystemStorageService, storage);
    ix.set(IAtomicTomlDocumentStore, new SyncDescriptor(TomlAtomicDocumentStore));
    ix.set(IConfigRegistry, new SyncDescriptor(ConfigRegistry));
    ix.set(IConfigService, new SyncDescriptor(ConfigService));
    const config = ix.get(IConfigService);
    await config.ready;

    await config.set(IMAGE_SECTION, { maxEdgePx: 1500, readByteBudget: 262144 });

    expect(config.get<ImageConfig>(IMAGE_SECTION)).toEqual({
      maxEdgePx: 1500,
      readByteBudget: 262144,
    });
    expect(config.inspect<ImageConfig>(IMAGE_SECTION).userValue).toEqual({
      readByteBudget: 262144,
    });

    disposables.dispose();
  });
});

describe('tokenCounting config section', () => {
  it('registers the tokenCounting section with the mixed strategy as default', () => {
    const registry = new ConfigRegistry();

    const section = registry.getSection(TOKEN_COUNTING_SECTION);
    expect(section).toBeDefined();
    expect(section?.defaultValue).toEqual({ strategy: 'measured+estimated' });

    expect(registry.validate(TOKEN_COUNTING_SECTION, { strategy: 'measured' })).toEqual({
      strategy: 'measured',
    });
    expect(registry.validate(TOKEN_COUNTING_SECTION, { strategy: 'estimated' })).toEqual({
      strategy: 'estimated',
    });
    expect(() => registry.validate(TOKEN_COUNTING_SECTION, { strategy: 'bogus' })).toThrow();
    expect(() => registry.validate(TOKEN_COUNTING_SECTION, {})).toThrow();
  });

  it('re-applies the env override on every get() and ignores invalid values', async () => {
    const env: Record<string, string> = {};
    const disposables = new DisposableStore();
    const ix = disposables.add(configContainer());
    ix.stub(ILogService, stubLog());
    ix.stub(IBootstrapService, stubBootstrap('/tmp/kimi-cfg', env));
    ix.stub(IFileSystemStorageService, new InMemoryStorageService());
    ix.set(IAtomicTomlDocumentStore, new SyncDescriptor(TomlAtomicDocumentStore));
    ix.set(IConfigRegistry, new SyncDescriptor(ConfigRegistry));
    ix.set(IConfigService, new SyncDescriptor(ConfigService));
    const config = ix.get(IConfigService);
    await config.ready;

    expect(config.get<TokenCountingConfig>(TOKEN_COUNTING_SECTION)).toEqual({
      strategy: 'measured+estimated',
    });

    env[TOKEN_COUNTING_STRATEGY_ENV] = 'bogus';
    expect(config.get<TokenCountingConfig>(TOKEN_COUNTING_SECTION)).toEqual({
      strategy: 'measured+estimated',
    });

    env[TOKEN_COUNTING_STRATEGY_ENV] = 'measured';
    expect(config.get<TokenCountingConfig>(TOKEN_COUNTING_SECTION)).toEqual({
      strategy: 'measured',
    });

    env[TOKEN_COUNTING_STRATEGY_ENV] = 'estimated';
    expect(config.get<TokenCountingConfig>(TOKEN_COUNTING_SECTION)).toEqual({
      strategy: 'estimated',
    });

    disposables.dispose();
  });
});

describe('loopControl config section', () => {
  it('registers the loopControl section with a non-negative-int schema', () => {
    const registry = new ConfigRegistry();

    const section = registry.getSection(LOOP_CONTROL_SECTION);
    expect(section).toBeDefined();

    expect(registry.validate(LOOP_CONTROL_SECTION, {})).toEqual({});
    expect(
      registry.validate(LOOP_CONTROL_SECTION, { maxStepsPerTurn: 100, maxAttemptsPerStep: 3 }),
    ).toEqual({ maxStepsPerTurn: 100, maxAttemptsPerStep: 3 });
    expect(registry.validate(LOOP_CONTROL_SECTION, { compactionMaxAttempts: 8 })).toEqual({
      compactionMaxAttempts: 8,
    });
    expect(() => registry.validate(LOOP_CONTROL_SECTION, { maxStepsPerTurn: -1 })).toThrow();
    expect(() => registry.validate(LOOP_CONTROL_SECTION, { maxAttemptsPerStep: 1.5 })).toThrow();
    expect(() => registry.validate(LOOP_CONTROL_SECTION, { compactionMaxAttempts: 0 })).toThrow();
  });

  it('re-applies loopControl env bindings on every get() and ignores invalid env', async () => {
    const env: Record<string, string> = {};
    const disposables = new DisposableStore();
    const ix = disposables.add(configContainer());
    ix.stub(ILogService, stubLog());
    ix.stub(IBootstrapService, stubBootstrap('/tmp/kimi-cfg', env));
    ix.stub(IFileSystemStorageService, new InMemoryStorageService());
    ix.set(IAtomicTomlDocumentStore, new SyncDescriptor(TomlAtomicDocumentStore));
    ix.set(IConfigRegistry, new SyncDescriptor(ConfigRegistry));
    ix.set(IConfigService, new SyncDescriptor(ConfigService));
    const config = ix.get(IConfigService);
    await config.ready;

    expect(config.get<LoopControl>(LOOP_CONTROL_SECTION)).toEqual({});

    env[LOOP_MAX_STEPS_PER_TURN_ENV] = 'abc';
    env[LOOP_MAX_ATTEMPTS_PER_STEP_ENV] = '-1';
    env[LOOP_COMPACTION_TRIGGER_RATIO_ENV] = 'abc';
    expect(config.get<LoopControl>(LOOP_CONTROL_SECTION)).toEqual({});

    env[LOOP_MAX_STEPS_PER_TURN_ENV] = '100';
    env[LOOP_MAX_ATTEMPTS_PER_STEP_ENV] = '3';
    env[LOOP_COMPACTION_TRIGGER_RATIO_ENV] = '0.9';
    expect(config.get<LoopControl>(LOOP_CONTROL_SECTION)).toEqual({
      maxStepsPerTurn: 100,
      maxAttemptsPerStep: 3,
      compactionTriggerRatio: 0.9,
    });

    for (const invalid of ['', ' ', 'abc', 'NaN', 'Infinity', '-Infinity', '0.49', '1', '-0.5']) {
      env[LOOP_COMPACTION_TRIGGER_RATIO_ENV] = invalid;
      expect(config.get<LoopControl>(LOOP_CONTROL_SECTION)).toEqual({
        maxStepsPerTurn: 100,
        maxAttemptsPerStep: 3,
      });
      expect(config.diagnostics().filter((d) => d.domain === LOOP_CONTROL_SECTION)).toEqual([]);
    }

    env[LOOP_COMPACTION_TRIGGER_RATIO_ENV] = '0.5';
    expect(config.get<LoopControl>(LOOP_CONTROL_SECTION).compactionTriggerRatio).toBe(0.5);
    env[LOOP_COMPACTION_TRIGGER_RATIO_ENV] = '0.99';
    expect(config.get<LoopControl>(LOOP_CONTROL_SECTION).compactionTriggerRatio).toBe(0.99);
    env[LOOP_COMPACTION_TRIGGER_RATIO_ENV] = ' 0.75 ';
    expect(config.get<LoopControl>(LOOP_CONTROL_SECTION).compactionTriggerRatio).toBe(0.75);

    env[LOOP_MAX_STEPS_PER_TURN_ENV] = '50';
    expect(config.get<LoopControl>(LOOP_CONTROL_SECTION).maxStepsPerTurn).toBe(50);

    disposables.dispose();
  });

  it('restores env-owned fields to the raw value on set() while the env var is set', async () => {
    const env: Record<string, string> = {
      [LOOP_MAX_STEPS_PER_TURN_ENV]: '7',
      [LOOP_MAX_ATTEMPTS_PER_STEP_ENV]: '2',
      [LOOP_COMPACTION_TRIGGER_RATIO_ENV]: '0.9',
    };
    const disposables = new DisposableStore();
    const ix = disposables.add(configContainer());
    const storage = new InMemoryStorageService();
    await storage.write(
      '',
      'config.toml',
      new TextEncoder().encode(
        '[loop_control]\nmax_steps_per_turn = 100\ncompaction_trigger_ratio = 0.7\n',
      ),
    );
    ix.stub(ILogService, stubLog());
    ix.stub(IBootstrapService, stubBootstrap('/tmp/kimi-cfg', env));
    ix.stub(IFileSystemStorageService, storage);
    ix.set(IAtomicTomlDocumentStore, new SyncDescriptor(TomlAtomicDocumentStore));
    ix.set(IConfigRegistry, new SyncDescriptor(ConfigRegistry));
    ix.set(IConfigService, new SyncDescriptor(ConfigService));
    const config = ix.get(IConfigService);
    await config.ready;

    await config.set(LOOP_CONTROL_SECTION, {
      maxStepsPerTurn: 7,
      maxAttemptsPerStep: 2,
      reservedContextSize: 5000,
      compactionTriggerRatio: 0.8,
    });

    expect(config.get<LoopControl>(LOOP_CONTROL_SECTION)).toEqual({
      maxStepsPerTurn: 7,
      maxAttemptsPerStep: 2,
      reservedContextSize: 5000,
      compactionTriggerRatio: 0.9,
    });
    expect(config.inspect<LoopControl>(LOOP_CONTROL_SECTION).userValue).toEqual({
      maxStepsPerTurn: 100,
      reservedContextSize: 5000,
      compactionTriggerRatio: 0.7,
    });
    const onDisk = new TextDecoder().decode(await storage.read('', 'config.toml'));
    expect(onDisk).toContain('max_steps_per_turn = 100');
    expect(onDisk).toContain('reserved_context_size = 5000');
    expect(onDisk).toContain('compaction_trigger_ratio = 0.7');
    expect(onDisk).not.toContain('max_attempts_per_step');

    disposables.dispose();
  });

  it('persists env-bound fields normally when no env var is set', async () => {
    const env: Record<string, string> = {};
    const disposables = new DisposableStore();
    const ix = disposables.add(configContainer());
    ix.stub(ILogService, stubLog());
    ix.stub(IBootstrapService, stubBootstrap('/tmp/kimi-cfg', env));
    ix.stub(IFileSystemStorageService, new InMemoryStorageService());
    ix.set(IAtomicTomlDocumentStore, new SyncDescriptor(TomlAtomicDocumentStore));
    ix.set(IConfigRegistry, new SyncDescriptor(ConfigRegistry));
    ix.set(IConfigService, new SyncDescriptor(ConfigService));
    const config = ix.get(IConfigService);
    await config.ready;

    await config.set(LOOP_CONTROL_SECTION, { maxStepsPerTurn: 50 });

    expect(config.inspect<LoopControl>(LOOP_CONTROL_SECTION).userValue).toEqual({
      maxStepsPerTurn: 50,
    });

    disposables.dispose();
  });

  it('does not strip a field whose env value fails to parse', async () => {
    const env: Record<string, string> = {
      [LOOP_MAX_STEPS_PER_TURN_ENV]: 'abc',
      [LOOP_COMPACTION_TRIGGER_RATIO_ENV]: '1',
    };
    const disposables = new DisposableStore();
    const ix = disposables.add(configContainer());
    ix.stub(ILogService, stubLog());
    ix.stub(IBootstrapService, stubBootstrap('/tmp/kimi-cfg', env));
    ix.stub(IFileSystemStorageService, new InMemoryStorageService());
    ix.set(IAtomicTomlDocumentStore, new SyncDescriptor(TomlAtomicDocumentStore));
    ix.set(IConfigRegistry, new SyncDescriptor(ConfigRegistry));
    ix.set(IConfigService, new SyncDescriptor(ConfigService));
    const config = ix.get(IConfigService);
    await config.ready;

    await config.set(LOOP_CONTROL_SECTION, { maxStepsPerTurn: 50, compactionTriggerRatio: 0.7 });

    expect(config.get<LoopControl>(LOOP_CONTROL_SECTION)).toEqual({
      maxStepsPerTurn: 50,
      compactionTriggerRatio: 0.7,
    });
    expect(config.inspect<LoopControl>(LOOP_CONTROL_SECTION).userValue).toEqual({
      maxStepsPerTurn: 50,
      compactionTriggerRatio: 0.7,
    });

    disposables.dispose();
  });

  it('recomputes env bindings from the env-free base when the env value degrades or is unset', async () => {
    const env: Record<string, string> = {};
    const disposables = new DisposableStore();
    const ix = disposables.add(configContainer());
    const storage = new InMemoryStorageService();
    await storage.write(
      '',
      'config.toml',
      new TextEncoder().encode(
        '[loop_control]\nmax_steps_per_turn = 100\ncompaction_trigger_ratio = 0.7\n',
      ),
    );
    ix.stub(ILogService, stubLog());
    ix.stub(IBootstrapService, stubBootstrap('/tmp/kimi-cfg', env));
    ix.stub(IFileSystemStorageService, storage);
    ix.set(IAtomicTomlDocumentStore, new SyncDescriptor(TomlAtomicDocumentStore));
    ix.set(IConfigRegistry, new SyncDescriptor(ConfigRegistry));
    ix.set(IConfigService, new SyncDescriptor(ConfigService));
    const config = ix.get(IConfigService);
    await config.ready;

    env[LOOP_MAX_STEPS_PER_TURN_ENV] = '7';
    expect(config.get<LoopControl>(LOOP_CONTROL_SECTION).maxStepsPerTurn).toBe(7);

    env[LOOP_MAX_STEPS_PER_TURN_ENV] = 'abc';
    expect(config.get<LoopControl>(LOOP_CONTROL_SECTION).maxStepsPerTurn).toBe(100);

    env[LOOP_MAX_STEPS_PER_TURN_ENV] = '9';
    expect(config.get<LoopControl>(LOOP_CONTROL_SECTION).maxStepsPerTurn).toBe(9);

    delete env[LOOP_MAX_STEPS_PER_TURN_ENV];
    expect(config.get<LoopControl>(LOOP_CONTROL_SECTION).maxStepsPerTurn).toBe(100);

    env[LOOP_COMPACTION_TRIGGER_RATIO_ENV] = '0.6';
    expect(config.get<LoopControl>(LOOP_CONTROL_SECTION).compactionTriggerRatio).toBe(0.6);

    env[LOOP_COMPACTION_TRIGGER_RATIO_ENV] = '0.99';
    expect(config.get<LoopControl>(LOOP_CONTROL_SECTION).compactionTriggerRatio).toBe(0.99);

    env[LOOP_COMPACTION_TRIGGER_RATIO_ENV] = '1';
    expect(config.get<LoopControl>(LOOP_CONTROL_SECTION).compactionTriggerRatio).toBe(0.7);

    delete env[LOOP_COMPACTION_TRIGGER_RATIO_ENV];
    expect(config.get<LoopControl>(LOOP_CONTROL_SECTION).compactionTriggerRatio).toBe(0.7);

    env[LOOP_MAX_STEPS_PER_TURN_ENV] = '7';
    env[LOOP_COMPACTION_TRIGGER_RATIO_ENV] = '0.8';
    expect(config.getAll()[LOOP_CONTROL_SECTION]).toEqual({
      maxStepsPerTurn: 7,
      compactionTriggerRatio: 0.8,
    });
    delete env[LOOP_MAX_STEPS_PER_TURN_ENV];
    delete env[LOOP_COMPACTION_TRIGGER_RATIO_ENV];
    expect(config.getAll()[LOOP_CONTROL_SECTION]).toEqual({
      maxStepsPerTurn: 100,
      compactionTriggerRatio: 0.7,
    });

    disposables.dispose();
  });

  it('warns and ignores the deprecated max_steps_per_run key without rewriting the file', async () => {
    const env: Record<string, string> = { [LOOP_MAX_STEPS_PER_TURN_ENV]: '7' };
    const disposables = new DisposableStore();
    const ix = disposables.add(configContainer());
    const storage = new InMemoryStorageService();
    await storage.write(
      '',
      'config.toml',
      new TextEncoder().encode('[loop_control]\nmax_steps_per_run = 100\n'),
    );
    ix.stub(ILogService, stubLog());
    ix.stub(IBootstrapService, stubBootstrap('/tmp/kimi-cfg', env));
    ix.stub(IFileSystemStorageService, storage);
    ix.set(IAtomicTomlDocumentStore, new SyncDescriptor(TomlAtomicDocumentStore));
    ix.set(IConfigRegistry, new SyncDescriptor(ConfigRegistry));
    ix.set(IConfigService, new SyncDescriptor(ConfigService));
    const config = ix.get(IConfigService);
    await config.ready;

    expect(config.get<LoopControl>(LOOP_CONTROL_SECTION)).toEqual({ maxStepsPerTurn: 7 });
    expect(config.inspect<LoopControl>(LOOP_CONTROL_SECTION).userValue).toEqual({
      maxStepsPerRun: 100,
    });
    expect(config.diagnostics()).toContainEqual({
      domain: LOOP_CONTROL_SECTION,
      severity: 'warning',
      message:
        "[loop_control] 'max_steps_per_run' is deprecated and no longer used; rename it to 'max_steps_per_turn'. Run /update-config to fix it.",
    });
    await config.set(LOOP_CONTROL_SECTION, { maxStepsPerTurn: 7 });
    expect(config.get<LoopControl>(LOOP_CONTROL_SECTION).maxStepsPerTurn).toBe(7);
    const onDisk = new TextDecoder().decode(await storage.read('', 'config.toml'));
    expect(onDisk).toContain('max_steps_per_run = 100');

    disposables.dispose();
  });

  it('preserves unknown on-disk fields across repeated stripped writes', async () => {
    const env: Record<string, string> = { [LOOP_MAX_STEPS_PER_TURN_ENV]: '7' };
    const disposables = new DisposableStore();
    const ix = disposables.add(configContainer());
    const storage = new InMemoryStorageService();
    await storage.write(
      '',
      'config.toml',
      new TextEncoder().encode('[loop_control]\nfuture_field = 1\n'),
    );
    ix.stub(ILogService, stubLog());
    ix.stub(IBootstrapService, stubBootstrap('/tmp/kimi-cfg', env));
    ix.stub(IFileSystemStorageService, storage);
    ix.set(IAtomicTomlDocumentStore, new SyncDescriptor(TomlAtomicDocumentStore));
    ix.set(IConfigRegistry, new SyncDescriptor(ConfigRegistry));
    ix.set(IConfigService, new SyncDescriptor(ConfigService));
    const config = ix.get(IConfigService);
    await config.ready;

    await config.set(LOOP_CONTROL_SECTION, { maxStepsPerTurn: 7 });
    await config.set(LOOP_CONTROL_SECTION, { maxStepsPerTurn: 7 });

    const onDisk = new TextDecoder().decode(await storage.read('', 'config.toml'));
    expect(onDisk).toContain('future_field = 1');
    expect(onDisk).not.toContain('max_steps_per_turn');
    expect(config.inspect<LoopControl>(LOOP_CONTROL_SECTION).userValue).toEqual({
      futureField: 1,
    });

    disposables.dispose();
  });

  it('rejects the write when the env-masked on-disk value is invalid', async () => {
    const env: Record<string, string> = { [LOOP_MAX_STEPS_PER_TURN_ENV]: '7' };
    const disposables = new DisposableStore();
    const ix = disposables.add(configContainer());
    const storage = new InMemoryStorageService();
    await storage.write(
      '',
      'config.toml',
      new TextEncoder().encode('[loop_control]\nmax_steps_per_turn = -1\n'),
    );
    ix.stub(ILogService, stubLog());
    ix.stub(IBootstrapService, stubBootstrap('/tmp/kimi-cfg', env));
    ix.stub(IFileSystemStorageService, storage);
    ix.set(IAtomicTomlDocumentStore, new SyncDescriptor(TomlAtomicDocumentStore));
    ix.set(IConfigRegistry, new SyncDescriptor(ConfigRegistry));
    ix.set(IConfigService, new SyncDescriptor(ConfigService));
    const config = ix.get(IConfigService);
    await config.ready;

    await expect(
      config.set(LOOP_CONTROL_SECTION, { maxStepsPerTurn: 7, reservedContextSize: 5000 }),
    ).rejects.toThrow();

    const onDisk = new TextDecoder().decode(await storage.read('', 'config.toml'));
    expect(onDisk).toContain('max_steps_per_turn = -1');
    expect(onDisk).not.toContain('reserved_context_size');

    disposables.dispose();
  });
});

describe('config deprecations', () => {
  async function createConfig(env: Record<string, string>, toml?: string) {
    const disposables = new DisposableStore();
    const ix = disposables.add(configContainer());
    const storage = new InMemoryStorageService();
    if (toml !== undefined) {
      await storage.write('', 'config.toml', new TextEncoder().encode(toml));
    }
    ix.stub(ILogService, stubLog());
    ix.stub(IBootstrapService, stubBootstrap('/tmp/kimi-cfg', env));
    ix.stub(IFileSystemStorageService, storage);
    ix.set(IAtomicTomlDocumentStore, new SyncDescriptor(TomlAtomicDocumentStore));
    ix.set(IConfigRegistry, new SyncDescriptor(ConfigRegistry));
    ix.set(IConfigService, new SyncDescriptor(ConfigService));
    const config = ix.get(IConfigService);
    await config.ready;
    return { config, disposables, storage };
  }

  it('keeps reporting a broken file while the file is read again', async () => {
    const { config, disposables } = await createConfig({}, 'broken = = 1');
    const broken = [{ severity: 'error', message: expect.stringContaining('Failed to parse') }];
    expect(config.diagnostics()).toEqual(broken);

    const seen: unknown[] = [];
    let reading = true;
    const reload = config.reload().finally(() => { reading = false; });
    while (reading) {
      seen.push([...config.diagnostics()]);
      await Promise.resolve();
    }
    await reload;

    expect(seen.length).toBeGreaterThan(1);
    for (const diagnostics of seen) expect(diagnostics).toEqual(broken);
    disposables.dispose();
  });

  it('warns and ignores retired TOML keys and environment variables', async () => {
    const deprecated = await createConfig({}, '[loop_control]\nmax_retries_per_step = 3\n');

    expect(deprecated.config.get<LoopControl>(LOOP_CONTROL_SECTION)).toEqual({});
    expect(deprecated.config.diagnostics()).toContainEqual({
      domain: LOOP_CONTROL_SECTION,
      severity: 'warning',
      message:
        "[loop_control] 'max_retries_per_step' is deprecated and no longer used; rename it to 'max_attempts_per_step'. Run /update-config to fix it.",
    });
    deprecated.disposables.dispose();

    const { config, disposables } = await createConfig(
      {
        KIMI_CODE_GLOBAL_SEARCH: '1',
        KIMI_CODE_SEARCH_WORKER: '1',
        KIMI_CODE_SEARCH_SYNC_SESSION_CAP: '10',
        KIMI_CODE_SEARCH_SYNC_DEBOUNCE_MS: '25',
        KIMI_CODE_PERSISTENCE_MINIDB_READMODEL: 'true',
      },
      '[database]\nbase = false\nglobal_search = true\nsearch = true\nsearch_sync_session_cap = 10\nsearch_sync_debounce_ms = 25\n',
    );

    expect(config.get<DatabaseConfig>(DATABASE_SECTION)).toEqual({ base: true });
    const diagnostics = config.diagnostics();
    for (const key of [
      'global_search',
      'search',
      'search_sync_session_cap',
      'search_sync_debounce_ms',
    ]) {
      expect(diagnostics).toContainEqual({
        domain: DATABASE_SECTION,
        severity: 'warning',
        message: `[database] '${key}' has been removed with global search and is ignored. Remove the key from config.toml.`,
      });
    }
    for (const env of [
      'KIMI_CODE_GLOBAL_SEARCH',
      'KIMI_CODE_SEARCH_WORKER',
      'KIMI_CODE_SEARCH_SYNC_SESSION_CAP',
      'KIMI_CODE_SEARCH_SYNC_DEBOUNCE_MS',
    ]) {
      expect(diagnostics).toContainEqual({
        domain: DATABASE_SECTION,
        severity: 'warning',
        message: `Environment variable ${env} has been removed with global search and is ignored. Unset it.`,
      });
    }
    expect(diagnostics).toHaveLength(8);

    disposables.dispose();
  });

  it('lets the replacement key win when both are present, still warning', async () => {
    const { config, disposables } = await createConfig(
      {},
      '[loop_control]\nmax_retries_per_step = 3\nmax_attempts_per_step = 2\n',
    );

    expect(config.get<LoopControl>(LOOP_CONTROL_SECTION)).toEqual({ maxAttemptsPerStep: 2 });
    expect(config.diagnostics()).toContainEqual({
      domain: LOOP_CONTROL_SECTION,
      severity: 'warning',
      message:
        "[loop_control] 'max_retries_per_step' is deprecated and no longer used; rename it to 'max_attempts_per_step'. Run /update-config to fix it.",
    });

    disposables.dispose();
  });

  it('resolves a deprecated env var as a fallback with a warning, new var first', async () => {
    const env: Record<string, string> = { [LOOP_MAX_RETRIES_PER_STEP_ENV]: '4' };
    const { config, disposables } = await createConfig(env);

    expect(config.get<LoopControl>(LOOP_CONTROL_SECTION)).toEqual({ maxAttemptsPerStep: 4 });
    expect(config.diagnostics()).toContainEqual({
      domain: LOOP_CONTROL_SECTION,
      severity: 'warning',
      message: `Environment variable ${LOOP_MAX_RETRIES_PER_STEP_ENV} is deprecated; use ${LOOP_MAX_ATTEMPTS_PER_STEP_ENV} instead.`,
    });
    env[LOOP_MAX_ATTEMPTS_PER_STEP_ENV] = '2';
    expect(config.get<LoopControl>(LOOP_CONTROL_SECTION)).toEqual({ maxAttemptsPerStep: 2 });

    disposables.dispose();
  });

  it('reports no env deprecation when only the replacement var is set', async () => {
    const env: Record<string, string> = { [LOOP_MAX_ATTEMPTS_PER_STEP_ENV]: '4' };
    const { config, disposables } = await createConfig(env);

    expect(config.get<LoopControl>(LOOP_CONTROL_SECTION)).toEqual({ maxAttemptsPerStep: 4 });
    expect(config.diagnostics()).toEqual([]);

    disposables.dispose();
  });

  it('keeps the deprecated env warning across a no-op reload', async () => {
    const env: Record<string, string> = { [LOOP_MAX_RETRIES_PER_STEP_ENV]: '4' };
    const { config, disposables } = await createConfig(env);

    const warning = {
      domain: LOOP_CONTROL_SECTION,
      severity: 'warning' as const,
      message: `Environment variable ${LOOP_MAX_RETRIES_PER_STEP_ENV} is deprecated; use ${LOOP_MAX_ATTEMPTS_PER_STEP_ENV} instead.`,
    };
    expect(config.diagnostics()).toContainEqual(warning);

    await config.reload();

    expect(config.diagnostics()).toContainEqual(warning);
    expect(config.get<LoopControl>(LOOP_CONTROL_SECTION)).toEqual({ maxAttemptsPerStep: 4 });

    disposables.dispose();
  });

  it('restores the env-owned field on set() when only the deprecated env var is set', async () => {
    const env: Record<string, string> = { [LOOP_MAX_RETRIES_PER_STEP_ENV]: '2' };
    const { config, disposables, storage } = await createConfig(
      env,
      '[loop_control]\nmax_attempts_per_step = 9\n',
    );

    await config.set(LOOP_CONTROL_SECTION, { maxAttemptsPerStep: 2, reservedContextSize: 5000 });

    expect(config.get<LoopControl>(LOOP_CONTROL_SECTION)).toEqual({
      maxAttemptsPerStep: 2,
      reservedContextSize: 5000,
    });
    expect(config.inspect<LoopControl>(LOOP_CONTROL_SECTION).userValue).toEqual({
      maxAttemptsPerStep: 9,
      reservedContextSize: 5000,
    });
    const onDisk = new TextDecoder().decode(await storage.read('', 'config.toml'));
    expect(onDisk).toContain('max_attempts_per_step = 9');

    disposables.dispose();
  });

  it('emits onDidChangeDiagnostics on load and again when the warning clears', async () => {
    const disposables = new DisposableStore();
    const ix = disposables.add(configContainer());
    const storage = new InMemoryStorageService();
    await storage.write(
      '',
      'config.toml',
      new TextEncoder().encode('[loop_control]\nmax_retries_per_step = 3\n'),
    );
    ix.stub(ILogService, stubLog());
    ix.stub(IBootstrapService, stubBootstrap('/tmp/kimi-cfg', {}));
    ix.stub(IFileSystemStorageService, storage);
    ix.set(IAtomicTomlDocumentStore, new SyncDescriptor(TomlAtomicDocumentStore));
    ix.set(IConfigRegistry, new SyncDescriptor(ConfigRegistry));
    ix.set(IConfigService, new SyncDescriptor(ConfigService));
    const config = ix.get(IConfigService);
    const emissions: Array<readonly unknown[]> = [];
    config.onDidChangeDiagnostics((diagnostics) => {
      emissions.push(diagnostics);
    });
    await config.ready;

    expect(emissions).toHaveLength(1);
    expect(emissions[0]).toContainEqual({
      domain: LOOP_CONTROL_SECTION,
      severity: 'warning',
      message:
        "[loop_control] 'max_retries_per_step' is deprecated and no longer used; rename it to 'max_attempts_per_step'. Run /update-config to fix it.",
    });

    await storage.write(
      '',
      'config.toml',
      new TextEncoder().encode('[loop_control]\nmax_attempts_per_step = 3\n'),
    );
    await config.reload();

    expect(emissions).toHaveLength(2);
    expect(emissions[1]).toEqual([]);
    expect(config.diagnostics()).toEqual([]);
    expect(config.get<LoopControl>(LOOP_CONTROL_SECTION)).toEqual({ maxAttemptsPerStep: 3 });

    disposables.dispose();
  });
});

describe('malformed models config entries', () => {
  async function createConfig(toml: string) {
    const disposables = new DisposableStore();
    const ix = disposables.add(configContainer());
    const storage = new InMemoryStorageService();
    await storage.write('', 'config.toml', new TextEncoder().encode(toml));
    ix.stub(ILogService, stubLog());
    ix.stub(IBootstrapService, stubBootstrap('/tmp/kimi-cfg', {}));
    ix.stub(IFileSystemStorageService, storage);
    ix.set(IAtomicTomlDocumentStore, new SyncDescriptor(TomlAtomicDocumentStore));
    ix.set(IConfigRegistry, new SyncDescriptor(ConfigRegistry));
    ix.set(IConfigService, new SyncDescriptor(ConfigService));
    const config = ix.get(IConfigService);
    await config.ready;
    return { config, disposables, storage };
  }

  it('warns at load time when a dotted alias parses as a nested table', async () => {
    const { config, disposables } = await createConfig(
      '[models.kimi-k2.7-code]\nmodel = "kimi-k2.7-code"\nmax_context_size = 262144\n',
    );

    expect(config.diagnostics()).toContainEqual({
      domain: 'models',
      severity: 'warning',
      message:
        "[models] entry 'kimi-k2' is missing the 'model' field and cannot be used as a model; " +
        'if the alias contains dots, quote the table name (e.g. [models."kimi-k2.7-code"]).',
    });

    disposables.dispose();
  });

  it('stays silent for quoted dotted aliases and entries with a wire-facing name', async () => {
    const { config, disposables } = await createConfig(
      '[models."kimi-k2.7-code"]\nmodel = "kimi-k2.7-code"\n\n[models.renamed]\nname = "wire-name"\n',
    );

    expect(config.diagnostics()).toEqual([]);

    disposables.dispose();
  });

  it('warns without the dotted-alias hint when the entry has no nested table', async () => {
    const { config, disposables } = await createConfig(
      '[models.partial]\nmax_context_size = 262144\n',
    );

    expect(config.diagnostics()).toContainEqual({
      domain: 'models',
      severity: 'warning',
      message:
        "[models] entry 'partial' is missing the 'model' field and cannot be used as a model.",
    });

    disposables.dispose();
  });

  it('does not mistake schema object fields for a dotted alias', async () => {
    const { config, disposables } = await createConfig(
      '[models.partial]\noverrides = { max_output_size = 8192 }\n',
    );

    expect(config.diagnostics()).toContainEqual({
      domain: 'models',
      severity: 'warning',
      message:
        "[models] entry 'partial' is missing the 'model' field and cannot be used as a model.",
    });

    disposables.dispose();
  });

  it('clears the warning on reload once the entry is fixed', async () => {
    const { config, disposables, storage } = await createConfig(
      '[models.kimi-k2.7-code]\nmodel = "kimi-k2.7-code"\n',
    );
    expect(config.diagnostics()).toHaveLength(1);

    await storage.write(
      '',
      'config.toml',
      new TextEncoder().encode('[models."kimi-k2.7-code"]\nmodel = "kimi-k2.7-code"\n'),
    );
    await config.reload();

    expect(config.diagnostics()).toEqual([]);

    disposables.dispose();
  });
});

describe('invalid config section warnings', () => {
  async function createConfig(toml: string) {
    const disposables = new DisposableStore();
    const ix = disposables.add(configContainer());
    const storage = new InMemoryStorageService();
    await storage.write('', 'config.toml', new TextEncoder().encode(toml));
    ix.stub(ILogService, stubLog());
    ix.stub(IBootstrapService, stubBootstrap('/tmp/kimi-cfg', {}));
    ix.stub(IFileSystemStorageService, storage);
    ix.set(IAtomicTomlDocumentStore, new SyncDescriptor(TomlAtomicDocumentStore));
    ix.set(IConfigRegistry, new SyncDescriptor(ConfigRegistry));
    ix.set(IConfigService, new SyncDescriptor(ConfigService));
    const config = ix.get(IConfigService);
    await config.ready;
    return { config, disposables, storage };
  }

  it('names each problem on one line with the keys as written in config.toml', async () => {
    const { config, disposables } = await createConfig(
      '[permission]\nrules = "deny everything"\n\n[loop_control]\nmax_steps_per_turn = "many"\n',
    );

    expect(config.diagnostics()).toEqual([
      {
        domain: PERMISSION_SECTION,
        severity: 'warning',
        message:
          'Ignored invalid config section [permission]: rules[0]: Invalid input: expected object, received string',
      },
      {
        domain: LOOP_CONTROL_SECTION,
        severity: 'warning',
        message:
          'Ignored invalid config section [loop_control]: max_steps_per_turn: Invalid input: expected number, received string',
      },
    ]);

    disposables.dispose();
  });

  it('keeps the warnings when a reload finds config.toml unchanged', async () => {
    const { config, disposables } = await createConfig('[permission]\nrules = "deny everything"\n');
    const before = config.diagnostics();
    const changes: unknown[] = [];
    disposables.add(config.onDidChangeDiagnostics((diagnostics) => changes.push(diagnostics)));

    await config.reload();

    expect(before).toHaveLength(1);
    expect(config.diagnostics()).toEqual(before);
    expect(changes).toEqual([]);

    disposables.dispose();
  });

  it('ignores a whole [background] or [task] section whose kill_grace_period_ms is not a whole number of milliseconds and names it', async () => {
    for (const value of ['-5', '2.5', '"5s"']) {
      const { config, disposables } = await createConfig(`[background]\nkill_grace_period_ms = ${value}\nbash_task_timeout_s = 3\n`);

      expect(resolveAgentTaskConfig(config)?.killGracePeriodMs).toBeUndefined();
      expect(resolveAgentTaskConfig(config)?.bashTaskTimeoutS).toBeUndefined();
      expect(config.diagnostics()).toEqual([
        expect.objectContaining({ domain: 'background', severity: 'warning', message: expect.stringMatching(/^Ignored invalid config section \[background\]: kill_grace_period_ms: /) }),
      ]);

      disposables.dispose();
    }

    const { config, disposables } = await createConfig('[background]\nkill_grace_period_ms = 25\n\n[task]\nkill_grace_period_ms = -1\n');
    expect(resolveAgentTaskConfig(config)?.killGracePeriodMs).toBe(25);
    expect(config.diagnostics().map((diagnostic) => diagnostic.domain)).toEqual(['task']);
    disposables.dispose();
  });

  it('keeps the last valid section when a reload finds it broken, and uses defaults when it is broken from the start', async () => {
    const valid = '[[permission.rules]]\ndecision = "deny"\npattern = "Bash(rm *)"\n';
    const { config, disposables, storage } = await createConfig(valid);
    const validRules = config.get<{ rules?: unknown[] }>(PERMISSION_SECTION)?.rules;
    expect(validRules).toHaveLength(1);

    await storage.write('', 'config.toml', new TextEncoder().encode('[permission]\nrules = "deny everything"\n'));
    await config.reload();

    expect(config.get<{ rules?: unknown[] }>(PERMISSION_SECTION)?.rules).toEqual(validRules);
    expect(config.diagnostics().map((diagnostic) => diagnostic.domain)).toEqual([PERMISSION_SECTION]);
    disposables.dispose();

    const fresh = await createConfig('[permission]\nrules = "deny everything"\n');
    expect(fresh.config.get<{ rules?: unknown[] }>(PERMISSION_SECTION)?.rules).toBeUndefined();
    fresh.disposables.dispose();
  });

  it('clears the warning on reload once the section is fixed', async () => {
    const { config, disposables, storage } = await createConfig(
      '[permission]\nrules = "deny everything"\n',
    );
    await storage.write(
      '',
      'config.toml',
      new TextEncoder().encode('[permission]\nrules = []\n'),
    );

    await config.reload();

    expect(config.diagnostics()).toEqual([]);

    disposables.dispose();
  });
});

describe('permission config section', () => {
  async function createConfig(storage: InMemoryStorageService, env: Record<string, string>) {
    const disposables = new DisposableStore();
    const ix = disposables.add(configContainer());
    ix.stub(ILogService, stubLog());
    ix.stub(IBootstrapService, stubBootstrap('/tmp/kimi-cfg', env));
    ix.stub(IFileSystemStorageService, storage);
    ix.set(IAtomicTomlDocumentStore, new SyncDescriptor(TomlAtomicDocumentStore));
    ix.set(IConfigRegistry, new SyncDescriptor(ConfigRegistry));
    ix.set(IConfigService, new SyncDescriptor(ConfigService));
    const config = ix.get(IConfigService);
    await config.ready;
    return { config, disposables };
  }

  const GUARD_OFF = '[permission]\ndangerous_command_guard = false\n';
  const DENY_RM: PermissionConfig['rules'] = [
    { decision: 'deny', scope: 'user', pattern: 'Bash(rm *)' },
  ];

  it.each<{
    name: string;
    toml: string;
    env?: Record<string, string>;
    write: (config: IConfigService) => Promise<void>;
    persisted: boolean | undefined;
  }>([
    {
      name: 'persists a guard set on a file without one',
      toml: '',
      write: (config) => config.set(PERMISSION_SECTION, { dangerousCommandGuard: false }),
      persisted: false,
    },
    {
      name: 'persists turning the guard back on',
      toml: GUARD_OFF,
      write: (config) => config.set(PERMISSION_SECTION, { dangerousCommandGuard: true }),
      persisted: true,
    },
    {
      name: 'keeps the guard when only the rules change',
      toml: GUARD_OFF,
      write: (config) => config.set(PERMISSION_SECTION, { rules: DENY_RM }),
      persisted: false,
    },
    {
      name: 'keeps the guard when rules are appended over the whole section',
      toml: GUARD_OFF,
      write: async (config) => {
        const current = config.inspect<PermissionConfig | undefined>(PERMISSION_SECTION).userValue;
        await config.replace(PERMISSION_SECTION, { ...current, rules: DENY_RM });
      },
      persisted: false,
    },
    {
      name: 'does not write the env override into config.toml',
      toml: '',
      env: { [DANGEROUS_COMMAND_GUARD_ENV]: 'false' },
      write: (config) => config.set(PERMISSION_SECTION, { rules: DENY_RM }),
      persisted: undefined,
    },
  ])('$name', async ({ toml, env = {}, write, persisted }) => {
    const storage = new InMemoryStorageService();
    await storage.write('', 'config.toml', new TextEncoder().encode(toml));
    const running = await createConfig(storage, env);
    await write(running.config);
    running.disposables.dispose();

    const restarted = await createConfig(storage, env);

    expect(
      restarted.config.inspect<PermissionConfig | undefined>(PERMISSION_SECTION).userValue
        ?.dangerousCommandGuard,
    ).toBe(persisted);

    restarted.disposables.dispose();
  });

  it('round-trips sensitive_file_guard in TOML and honors env override without persisting it', async () => {
    const storage = new InMemoryStorageService();
    await storage.write(
      '',
      'config.toml',
      new TextEncoder().encode('[permission]\nsensitive_file_guard = false\n'),
    );
    const running = await createConfig(storage, {});
    expect(running.config.get<PermissionConfig>(PERMISSION_SECTION)?.sensitiveFileGuard).toBe(false);

    await running.config.set(PERMISSION_SECTION, { sensitiveFileGuard: true });
    running.disposables.dispose();

    const persisted = await createConfig(storage, {});
    expect(persisted.config.get<PermissionConfig>(PERMISSION_SECTION)?.sensitiveFileGuard).toBe(true);
    persisted.disposables.dispose();

    await storage.write(
      '',
      'config.toml',
      new TextEncoder().encode('[permission]\nsensitive_file_guard = false\n'),
    );
    const overridden = await createConfig(storage, { [SENSITIVE_FILE_GUARD_ENV]: 'true' });
    expect(overridden.config.get<PermissionConfig>(PERMISSION_SECTION)?.sensitiveFileGuard).toBe(true);
    await overridden.config.set(PERMISSION_SECTION, { rules: DENY_RM });
    overridden.disposables.dispose();

    const restarted = await createConfig(storage, {});
    expect(
      restarted.config.inspect<PermissionConfig | undefined>(PERMISSION_SECTION).userValue
        ?.sensitiveFileGuard,
    ).toBe(false);
    restarted.disposables.dispose();

    await storage.write(
      '',
      'config.toml',
      new TextEncoder().encode('[permission]\nsensitive_file_guard = "nope"\n'),
    );
    const invalid = await createConfig(storage, {});
    expect(invalid.config.get<PermissionConfig>(PERMISSION_SECTION)?.sensitiveFileGuard).toBeUndefined();
    expect(invalid.config.diagnostics().map((diagnostic) => diagnostic.domain)).toContain(
      PERMISSION_SECTION,
    );
    invalid.disposables.dispose();
  });
});

describe('task config section', () => {
  it('re-applies the keepAliveOnExit env binding on every get()', async () => {
    const env: Record<string, string> = {};
    const disposables = new DisposableStore();
    const ix = disposables.add(configContainer());
    ix.stub(ILogService, stubLog());
    ix.stub(IBootstrapService, stubBootstrap('/tmp/kimi-cfg', env));
    ix.stub(IFileSystemStorageService, new InMemoryStorageService());
    ix.set(IAtomicTomlDocumentStore, new SyncDescriptor(TomlAtomicDocumentStore));
    ix.set(IConfigRegistry, new SyncDescriptor(ConfigRegistry));
    ix.set(IConfigService, new SyncDescriptor(ConfigService));
    const config = ix.get(IConfigService);
    await config.ready;

    expect(config.get<AgentTaskConfig>('task')?.keepAliveOnExit).toBeUndefined();

    env[KEEP_ALIVE_ON_EXIT_ENV] = '1';
    expect(config.get<AgentTaskConfig>('task')?.keepAliveOnExit).toBe(true);
    env[KEEP_ALIVE_ON_EXIT_ENV] = '0';
    expect(config.get<AgentTaskConfig>('task')?.keepAliveOnExit).toBe(false);

    env[KEEP_ALIVE_ON_EXIT_ENV] = 'true';
    expect(config.get<AgentTaskConfig>('background')?.keepAliveOnExit).toBe(true);

    disposables.dispose();
  });

  it('preserves legacy task limits when the env binding creates a task overlay', async () => {
    const env: Record<string, string> = { [KEEP_ALIVE_ON_EXIT_ENV]: 'true' };
    const disposables = new DisposableStore();
    const ix = disposables.add(configContainer());
    const storage = new InMemoryStorageService();
    await storage.write(
      '',
      'config.toml',
      new TextEncoder().encode(
        '[background]\nbash_task_timeout_s = 3\nkill_grace_period_ms = 25\n',
      ),
    );
    ix.stub(ILogService, stubLog());
    ix.stub(IBootstrapService, stubBootstrap('/tmp/kimi-cfg', env));
    ix.stub(IFileSystemStorageService, storage);
    ix.set(IAtomicTomlDocumentStore, new SyncDescriptor(TomlAtomicDocumentStore));
    ix.set(IConfigRegistry, new SyncDescriptor(ConfigRegistry));
    ix.set(IConfigService, new SyncDescriptor(ConfigService));
    const config = ix.get(IConfigService);
    await config.ready;

    expect(resolveAgentTaskConfig(config)).toEqual({
      bashTaskTimeoutS: 3,
      killGracePeriodMs: 25,
      keepAliveOnExit: true,
    });

    disposables.dispose();
  });

  it('re-applies the bashTaskTimeoutS env binding on every get() and ignores invalid env', async () => {
    const env: Record<string, string> = {};
    const { config, disposables } = await createTaskConfig(env);

    expect(config.get<AgentTaskConfig>('task')?.bashTaskTimeoutS).toBeUndefined();

    env[BASH_TASK_TIMEOUT_S_ENV] = 'abc';
    expect(config.get<AgentTaskConfig>('task')?.bashTaskTimeoutS).toBeUndefined();
    env[BASH_TASK_TIMEOUT_S_ENV] = '0';
    expect(config.get<AgentTaskConfig>('task')?.bashTaskTimeoutS).toBe(0);

    env[BASH_TASK_TIMEOUT_S_ENV] = '4';
    expect(config.get<AgentTaskConfig>('task')?.bashTaskTimeoutS).toBe(4);
    expect(config.get<AgentTaskConfig>('background')?.bashTaskTimeoutS).toBe(4);

    env[BASH_TASK_TIMEOUT_S_ENV] = '2';
    expect(config.get<AgentTaskConfig>('task')?.bashTaskTimeoutS).toBe(2);

    disposables.dispose();
  });

  it('lets the bashTaskTimeoutS env binding override the config value', async () => {
    const env: Record<string, string> = { [BASH_TASK_TIMEOUT_S_ENV]: '8' };
    const { config, disposables } = await createTaskConfig(
      env,
      '[background]\nbash_task_timeout_s = 3\n',
    );

    expect(resolveAgentTaskConfig(config)?.bashTaskTimeoutS).toBe(8);

    disposables.dispose();
  });

  it('restores env-owned fields to the raw value on set() while the env var is set', async () => {
    const env: Record<string, string> = {
      [KEEP_ALIVE_ON_EXIT_ENV]: 'true',
      [BASH_TASK_TIMEOUT_S_ENV]: '8',
    };
    const { config, disposables } = await createTaskConfig(
      env,
      '[background]\nbash_task_timeout_s = 3\n',
    );

    await config.set('background', {
      keepAliveOnExit: true,
      bashTaskTimeoutS: 8,
      killGracePeriodMs: 25,
    });

    expect(config.get<AgentTaskConfig>('background')).toEqual({
      keepAliveOnExit: true,
      bashTaskTimeoutS: 8,
      killGracePeriodMs: 25,
    });
    expect(config.inspect<AgentTaskConfig>('background').userValue).toEqual({
      bashTaskTimeoutS: 3,
      killGracePeriodMs: 25,
    });

    disposables.dispose();
  });

  it('does not strip a field whose env value fails to parse', async () => {
    const env: Record<string, string> = { [KEEP_ALIVE_ON_EXIT_ENV]: 'abc' };
    const { config, disposables } = await createTaskConfig(env);

    await config.set('background', { keepAliveOnExit: true });

    expect(config.get<AgentTaskConfig>('background')?.keepAliveOnExit).toBe(true);
    expect(config.inspect<AgentTaskConfig>('background').userValue).toEqual({
      keepAliveOnExit: true,
    });

    disposables.dispose();
  });

  async function createTaskConfig(env: Record<string, string>, toml?: string) {
    const disposables = new DisposableStore();
    const ix = disposables.add(configContainer());
    const storage = new InMemoryStorageService();
    if (toml !== undefined) {
      await storage.write('', 'config.toml', new TextEncoder().encode(toml));
    }
    ix.stub(ILogService, stubLog());
    ix.stub(IBootstrapService, stubBootstrap('/tmp/kimi-cfg', env));
    ix.stub(IFileSystemStorageService, storage);
    ix.set(IAtomicTomlDocumentStore, new SyncDescriptor(TomlAtomicDocumentStore));
    ix.set(IConfigRegistry, new SyncDescriptor(ConfigRegistry));
    ix.set(IConfigService, new SyncDescriptor(ConfigService));
    const config = ix.get(IConfigService);
    await config.ready;
    return { config, disposables };
  }

  it('parses print policy fields and merges legacy background with task overrides', async () => {
    const { config, disposables } = await createTaskConfig(
      {},
      '[background]\nprint_background_mode = "steer"\nprint_wait_ceiling_s = 60\n\n' +
        '[task]\nprint_max_turns = 5\n',
    );

    expect(resolveAgentTaskConfig(config)).toEqual({
      printBackgroundMode: 'steer',
      printWaitCeilingS: 60,
      printMaxTurns: 5,
    });

    disposables.dispose();
  });

  it('drops the task section with a warning when a print policy value is invalid', async () => {
    const { config, disposables } = await createTaskConfig(
      {},
      '[task]\nprint_background_mode = "wait"\n',
    );
    expect(config.get<AgentTaskConfig>('task')?.printBackgroundMode).toBeUndefined();
    expect(
      config
        .diagnostics()
        .some((d) => d.message.startsWith('Ignored invalid config section [task]: print_background_mode: ')),
    ).toBe(true);
    disposables.dispose();
  });

  it('resolvePrintBackgroundMode prefers the explicit mode over keepAliveOnExit', async () => {
    const { config, disposables } = await createTaskConfig(
      {},
      '[task]\nprint_background_mode = "exit"\nkeep_alive_on_exit = true\n',
    );
    expect(resolvePrintBackgroundMode(config)).toBe('exit');
    disposables.dispose();
  });

  it('resolvePrintBackgroundMode falls back to keepAliveOnExit then steer', async () => {
    const env: Record<string, string> = {};
    const { config, disposables } = await createTaskConfig(env);

    expect(resolvePrintBackgroundMode(config)).toBe('steer');

    env[KEEP_ALIVE_ON_EXIT_ENV] = 'true';
    expect(resolvePrintBackgroundMode(config)).toBe('drain');

    disposables.dispose();
  });

  it('applies the bashTaskTimeoutS env binding, accepting 0 as no timeout', async () => {
    const env: Record<string, string> = {};
    const { config, disposables } = await createTaskConfig(env);

    expect(config.get<AgentTaskConfig>('task')?.bashTaskTimeoutS).toBeUndefined();

    env[BASH_TASK_TIMEOUT_S_ENV] = 'abc';
    expect(config.get<AgentTaskConfig>('task')?.bashTaskTimeoutS).toBeUndefined();
    env[BASH_TASK_TIMEOUT_S_ENV] = '-5';
    expect(config.get<AgentTaskConfig>('task')?.bashTaskTimeoutS).toBeUndefined();

    env[BASH_TASK_TIMEOUT_S_ENV] = '0';
    expect(config.get<AgentTaskConfig>('task')?.bashTaskTimeoutS).toBe(0);
    expect(config.get<AgentTaskConfig>('background')?.bashTaskTimeoutS).toBe(0);

    env[BASH_TASK_TIMEOUT_S_ENV] = '30';
    expect(config.get<AgentTaskConfig>('task')?.bashTaskTimeoutS).toBe(30);

    disposables.dispose();
  });

  it('applies the print policy env bindings and ignores invalid values', async () => {
    const env: Record<string, string> = {};
    const { config, disposables } = await createTaskConfig(env);

    env[PRINT_WAIT_CEILING_S_ENV] = '0';
    expect(config.get<AgentTaskConfig>('task')?.printWaitCeilingS).toBeUndefined();
    env[PRINT_WAIT_CEILING_S_ENV] = '3600';
    expect(config.get<AgentTaskConfig>('task')?.printWaitCeilingS).toBe(3600);

    env[PRINT_MAX_TURNS_ENV] = 'abc';
    expect(config.get<AgentTaskConfig>('task')?.printMaxTurns).toBeUndefined();
    env[PRINT_MAX_TURNS_ENV] = '7';
    expect(config.get<AgentTaskConfig>('task')?.printMaxTurns).toBe(7);

    env[PRINT_BACKGROUND_MODE_ENV] = 'wait';
    expect(resolvePrintBackgroundMode(config)).toBe('steer');
    env[PRINT_BACKGROUND_MODE_ENV] = 'exit';
    expect(resolvePrintBackgroundMode(config)).toBe('exit');
    env[PRINT_BACKGROUND_MODE_ENV] = ' drain ';
    expect(resolvePrintBackgroundMode(config)).toBe('drain');

    disposables.dispose();
  });

  it('lets the print policy env bindings override the config values', async () => {
    const env: Record<string, string> = {
      [PRINT_BACKGROUND_MODE_ENV]: 'exit',
      [PRINT_WAIT_CEILING_S_ENV]: '3600',
    };
    const { config, disposables } = await createTaskConfig(
      env,
      '[task]\nprint_background_mode = "drain"\nprint_wait_ceiling_s = 60\n',
    );

    expect(resolvePrintBackgroundMode(config)).toBe('exit');
    expect(resolveAgentTaskConfig(config)?.printWaitCeilingS).toBe(3600);

    disposables.dispose();
  });

  it('ignores unsafe integers without discarding sibling env bindings', async () => {
    const env: Record<string, string> = {
      [BASH_TASK_TIMEOUT_S_ENV]: '9007199254740992',
      [PRINT_WAIT_CEILING_S_ENV]: '9007199254740992',
      [PRINT_BACKGROUND_MODE_ENV]: 'exit',
    };
    const { config, disposables } = await createTaskConfig(env);

    expect(config.get<AgentTaskConfig>('task')?.bashTaskTimeoutS).toBeUndefined();
    expect(config.get<AgentTaskConfig>('task')?.printWaitCeilingS).toBeUndefined();
    expect(resolvePrintBackgroundMode(config)).toBe('exit');

    disposables.dispose();
  });
});

describe('applyPrintModeConfigDefaults', () => {
  async function createConfig(env: Record<string, string>, toml?: string) {
    const disposables = new DisposableStore();
    const ix = disposables.add(configContainer());
    const storage = new InMemoryStorageService();
    if (toml !== undefined) {
      await storage.write('', 'config.toml', new TextEncoder().encode(toml));
    }
    ix.stub(ILogService, stubLog());
    ix.stub(IBootstrapService, stubBootstrap('/tmp/kimi-cfg', env));
    ix.stub(IFileSystemStorageService, storage);
    ix.set(IAtomicTomlDocumentStore, new SyncDescriptor(TomlAtomicDocumentStore));
    ix.set(IConfigRegistry, new SyncDescriptor(ConfigRegistry));
    ix.set(IConfigService, new SyncDescriptor(ConfigService));
    const config = ix.get(IConfigService);
    await config.ready;
    return { config, disposables };
  }

  it('fills unset keys into the memory layer with effectively unbounded values', async () => {
    const { config, disposables } = await createConfig({});

    await applyPrintModeConfigDefaults(config);

    expect(resolveAgentTaskConfig(config)?.bashTaskTimeoutS).toBe(0);
    expect(config.get<LoopControl>(LOOP_CONTROL_SECTION)?.maxStepsPerTurn).toBe(0);
    expect(resolveSubagentTimeoutMs(config)).toBe(0);
    expect(resolveSwarmTimeoutMs(config)).toBe(0);
    expect(config.inspect('task').memoryValue).toMatchObject({ bashTaskTimeoutS: 0 });
    expect(config.inspect(LOOP_CONTROL_SECTION).memoryValue).toMatchObject({
      maxStepsPerTurn: 0,
    });
    expect(config.inspect('subagent').memoryValue).toMatchObject({ timeoutMs: 0 });
    expect(config.inspect('swarm').memoryValue).toMatchObject({ timeoutMs: 0 });

    disposables.dispose();
  });

  it('does not override keys the user set explicitly', async () => {
    const { config, disposables } = await createConfig(
      {},
      '[task]\nbash_task_timeout_s = 30\n\n' +
        '[loop_control]\nmax_steps_per_turn = 7\n\n' +
        '[subagent]\ntimeout_ms = 5000\n\n' +
        '[swarm]\ntimeout_ms = 6000\n',
    );

    await applyPrintModeConfigDefaults(config);

    expect(resolveAgentTaskConfig(config)?.bashTaskTimeoutS).toBe(30);
    expect(config.get<LoopControl>(LOOP_CONTROL_SECTION)?.maxStepsPerTurn).toBe(7);
    expect(resolveSubagentTimeoutMs(config)).toBe(5000);
    expect(resolveSwarmTimeoutMs(config)).toBe(6000);
    expect(config.inspect('task').memoryValue).toBeUndefined();
    expect(config.inspect(LOOP_CONTROL_SECTION).memoryValue).toBeUndefined();
    expect(config.inspect('subagent').memoryValue).toBeUndefined();
    expect(config.inspect('swarm').memoryValue).toBeUndefined();

    disposables.dispose();
  });

  it('treats a legacy [background] bash_task_timeout_s as user-set', async () => {
    const { config, disposables } = await createConfig(
      {},
      '[background]\nbash_task_timeout_s = 15\n',
    );

    await applyPrintModeConfigDefaults(config);

    expect(resolveAgentTaskConfig(config)?.bashTaskTimeoutS).toBe(15);

    disposables.dispose();
  });

  it('does not override keys set via env bindings', async () => {
    const { config, disposables } = await createConfig({
      [BASH_TASK_TIMEOUT_S_ENV]: '30',
    });

    await applyPrintModeConfigDefaults(config);

    expect(resolveAgentTaskConfig(config)?.bashTaskTimeoutS).toBe(30);
    expect(config.inspect('task').memoryValue).toBeUndefined();

    disposables.dispose();
  });

  it('keeps sibling user keys of a filled section visible', async () => {
    const { config, disposables } = await createConfig(
      {},
      '[task]\nprint_background_mode = "drain"\n\n[loop_control]\nmax_attempts_per_step = 5\n',
    );

    await applyPrintModeConfigDefaults(config);

    expect(resolvePrintBackgroundMode(config)).toBe('drain');
    expect(resolveAgentTaskConfig(config)?.bashTaskTimeoutS).toBe(0);
    expect(config.get<LoopControl>(LOOP_CONTROL_SECTION)).toMatchObject({
      maxAttemptsPerStep: 5,
      maxStepsPerTurn: 0,
    });

    disposables.dispose();
  });

  it('does not override the subagent timeout env override', async () => {
    const env: Record<string, string> = { [SUBAGENT_TIMEOUT_ENV]: '3000' };
    const { config, disposables } = await createConfig(env);

    await applyPrintModeConfigDefaults(config);

    expect(resolveSubagentTimeoutMs(config)).toBe(3000);

    disposables.dispose();
  });

  it('does not override a subagent env override equal to the default', async () => {
    const env: Record<string, string> = {
      [SUBAGENT_TIMEOUT_ENV]: String(DEFAULT_SUBAGENT_TIMEOUT_MS),
    };
    const { config, disposables } = await createConfig(env);

    await applyPrintModeConfigDefaults(config);

    expect(resolveSubagentTimeoutMs(config)).toBe(DEFAULT_SUBAGENT_TIMEOUT_MS);
    expect(config.inspect('subagent').memoryValue).toBeUndefined();

    disposables.dispose();
  });

  it('does not override the swarm timeout env override', async () => {
    const env: Record<string, string> = { [SWARM_TIMEOUT_ENV]: '3000' };
    const { config, disposables } = await createConfig(env);

    await applyPrintModeConfigDefaults(config);

    expect(resolveSwarmTimeoutMs(config)).toBe(3000);

    disposables.dispose();
  });

  it('does not override a swarm env override equal to the default', async () => {
    const env: Record<string, string> = { [SWARM_TIMEOUT_ENV]: String(DEFAULT_SWARM_TIMEOUT_MS) };
    const { config, disposables } = await createConfig(env);

    await applyPrintModeConfigDefaults(config);

    expect(resolveSwarmTimeoutMs(config)).toBe(DEFAULT_SWARM_TIMEOUT_MS);
    expect(config.inspect('swarm').memoryValue).toBeUndefined();

    disposables.dispose();
  });

  it('does not override a config value equal to the default', async () => {
    const { config, disposables } = await createConfig(
      {},
      `[subagent]\ntimeout_ms = ${DEFAULT_SUBAGENT_TIMEOUT_MS}\n\n` +
        `[swarm]\ntimeout_ms = ${DEFAULT_SWARM_TIMEOUT_MS}\n`,
    );

    await applyPrintModeConfigDefaults(config);

    expect(resolveSubagentTimeoutMs(config)).toBe(DEFAULT_SUBAGENT_TIMEOUT_MS);
    expect(resolveSwarmTimeoutMs(config)).toBe(DEFAULT_SWARM_TIMEOUT_MS);
    expect(config.inspect('subagent').memoryValue).toBeUndefined();
    expect(config.inspect('swarm').memoryValue).toBeUndefined();

    disposables.dispose();
  });
});

describe('swarm config section', () => {
  async function createConfig(env: Record<string, string>, toml?: string) {
    const disposables = new DisposableStore();
    const ix = disposables.add(configContainer());
    const storage = new InMemoryStorageService();
    if (toml !== undefined) {
      await storage.write('', 'config.toml', new TextEncoder().encode(toml));
    }
    ix.stub(ILogService, stubLog());
    ix.stub(IBootstrapService, stubBootstrap('/tmp/kimi-cfg', env));
    ix.stub(IFileSystemStorageService, storage);
    ix.set(IAtomicTomlDocumentStore, new SyncDescriptor(TomlAtomicDocumentStore));
    ix.set(IConfigRegistry, new SyncDescriptor(ConfigRegistry));
    ix.set(IConfigService, new SyncDescriptor(ConfigService));
    const config = ix.get(IConfigService);
    await config.ready;
    return { config, disposables };
  }

  it('defaults to two hours and honours the env override', async () => {
    const env: Record<string, string> = {};
    const { config, disposables } = await createConfig(env);

    expect(resolveSwarmTimeoutMs(config)).toBe(DEFAULT_SWARM_TIMEOUT_MS);

    env[SWARM_TIMEOUT_ENV] = 'abc';
    expect(resolveSwarmTimeoutMs(config)).toBe(DEFAULT_SWARM_TIMEOUT_MS);

    env[SWARM_TIMEOUT_ENV] = '3000';
    expect(resolveSwarmTimeoutMs(config)).toBe(3000);

    disposables.dispose();
  });

  it('reads timeout_ms from config.toml and lets the env var win', async () => {
    const env: Record<string, string> = {};
    const { config, disposables } = await createConfig(env, '[swarm]\ntimeout_ms = 5000\n');
    expect(resolveSwarmTimeoutMs(config)).toBe(5000);

    env[SWARM_TIMEOUT_ENV] = '7000';
    expect(resolveSwarmTimeoutMs(config)).toBe(7000);

    disposables.dispose();
  });

  it('does not fall back to [subagent] timeout_ms', async () => {
    const { config, disposables } = await createConfig({}, '[subagent]\ntimeout_ms = 5000\n');

    expect(resolveSwarmTimeoutMs(config)).toBe(DEFAULT_SWARM_TIMEOUT_MS);

    disposables.dispose();
  });

  it('restores the env-owned timeout to the raw value on set() while the env var is set', async () => {
    const env: Record<string, string> = { [SWARM_TIMEOUT_ENV]: '7000' };
    const { config, disposables } = await createConfig(env, '[swarm]\ntimeout_ms = 5000\n');

    await config.set(SWARM_SECTION, { timeoutMs: 7000 });

    expect(resolveSwarmTimeoutMs(config)).toBe(7000);
    expect(config.inspect<SwarmConfig>(SWARM_SECTION).userValue).toEqual({
      timeoutMs: 5000,
    });

    disposables.dispose();
  });

  it('clears the raw section when stripping removes the last persisted field', async () => {
    const env: Record<string, string> = { [SWARM_TIMEOUT_ENV]: '7000' };
    const { config, disposables } = await createConfig(env);

    await config.set(SWARM_SECTION, { timeoutMs: 7000 });

    expect(resolveSwarmTimeoutMs(config)).toBe(7000);
    expect(config.inspect<SwarmConfig>(SWARM_SECTION).userValue).toBeUndefined();

    delete env[SWARM_TIMEOUT_ENV];
    expect(config.get<SwarmConfig>(SWARM_SECTION)).toEqual({
      timeoutMs: DEFAULT_SWARM_TIMEOUT_MS,
    });

    disposables.dispose();
  });
});

describe('subagent config section', () => {
  async function createConfig(env: Record<string, string>, toml?: string) {
    const disposables = new DisposableStore();
    const ix = disposables.add(configContainer());
    const storage = new InMemoryStorageService();
    if (toml !== undefined) {
      await storage.write('', 'config.toml', new TextEncoder().encode(toml));
    }
    ix.stub(ILogService, stubLog());
    ix.stub(IBootstrapService, stubBootstrap('/tmp/kimi-cfg', env));
    ix.stub(IFileSystemStorageService, storage);
    ix.set(IAtomicTomlDocumentStore, new SyncDescriptor(TomlAtomicDocumentStore));
    ix.set(IConfigRegistry, new SyncDescriptor(ConfigRegistry));
    ix.set(IConfigService, new SyncDescriptor(ConfigService));
    const config = ix.get(IConfigService);
    await config.ready;
    return { config, disposables, storage };
  }

  function catalogOf(...aliases: string[]): IProviderCatalogService {
    return {
      aliases: () => aliases,
      providerIds: () => [...new Set(aliases.map((alias) => alias.split('/')[0]!))],
      lookup: (alias: string) =>
        aliases.includes(alias)
          ? { id: alias, spec: { provider: alias.split('/')[0]!, name: alias } }
          : undefined,
      get: (alias: string) => ({
        id: alias,
        spec: { provider: 'test', name: alias, capability: { thinking: true } },
      }),
    } as unknown as IProviderCatalogService;
  }

  const EMPTY_CATALOG = catalogOf();

  it('defaults to two hours and honours the env override', async () => {
    const env: Record<string, string> = {};
    const { config, disposables } = await createConfig(env);

    expect(resolveSubagentTimeoutMs(config)).toBe(DEFAULT_SUBAGENT_TIMEOUT_MS);

    env[SUBAGENT_TIMEOUT_ENV] = 'abc';
    expect(resolveSubagentTimeoutMs(config)).toBe(DEFAULT_SUBAGENT_TIMEOUT_MS);

    env[SUBAGENT_TIMEOUT_ENV] = '3000';
    expect(resolveSubagentTimeoutMs(config)).toBe(3000);

    disposables.dispose();
  });

  it('reads timeout_ms from config.toml and lets the env var win', async () => {
    const env: Record<string, string> = {};
    const { config, disposables } = await createConfig(env, '[subagent]\ntimeout_ms = 5000\n');
    expect(resolveSubagentTimeoutMs(config)).toBe(5000);

    env[SUBAGENT_TIMEOUT_ENV] = '7000';
    expect(resolveSubagentTimeoutMs(config)).toBe(7000);

    disposables.dispose();
  });

  it('restores the env-owned timeout to the raw value on set() while the env var is set', async () => {
    const env: Record<string, string> = { [SUBAGENT_TIMEOUT_ENV]: '7000' };
    const { config, disposables } = await createConfig(env, '[subagent]\ntimeout_ms = 5000\n');

    await config.set(SUBAGENT_SECTION, { timeoutMs: 7000 });

    expect(resolveSubagentTimeoutMs(config)).toBe(7000);
    expect(config.inspect<SubagentConfig>(SUBAGENT_SECTION).userValue).toEqual({
      timeoutMs: 5000,
    });

    disposables.dispose();
  });

  it('clears the raw section when stripping removes the last persisted field', async () => {
    const env: Record<string, string> = { [SUBAGENT_TIMEOUT_ENV]: '7000' };
    const { config, disposables } = await createConfig(env);

    await config.set(SUBAGENT_SECTION, { timeoutMs: 7000 });

    expect(resolveSubagentTimeoutMs(config)).toBe(7000);
    expect(config.inspect<SubagentConfig>(SUBAGENT_SECTION).userValue).toBeUndefined();

    delete env[SUBAGENT_TIMEOUT_ENV];
    expect(config.get<SubagentConfig>(SUBAGENT_SECTION)).toEqual({
      timeoutMs: DEFAULT_SUBAGENT_TIMEOUT_MS,
    });

    disposables.dispose();
  });

  it('reads [secondary_model.models] from config.toml', async () => {
    const { config, disposables } = await createConfig(
      {},
      '[secondary_model.models]\n"provider/fast" = "fast and cheap"\n"provider/smart" = ""\n',
    );

    expect(config.get<SecondaryModelConfig>(SECONDARY_MODEL_SECTION)).toEqual({
      models: { 'provider/fast': 'fast and cheap', 'provider/smart': '' },
    });

    disposables.dispose();
  });

  it('resolves the spawn binding: auto-bind single candidate, required alias with multiple candidates, inherit without pool', async () => {
    const own = { modelAlias: 'provider/main', thinkingLevel: 'medium' };

    const noPool = await createConfig({});
    expect(resolveSubagentBinding(noPool.config, EMPTY_CATALOG, own)).toEqual({
      model: 'provider/main',
      thinking: 'medium',
      modelSource: 'inherited',
    });
    expect(() => resolveSubagentBinding(noPool.config, EMPTY_CATALOG, own, 'primary')).toThrow(
      /Invalid model "primary": no \[secondary_model\] pool is configured/,
    );
    noPool.disposables.dispose();

    const pool = await createConfig(
      {},
      '[secondary_model.models]\n"provider/fast" = "fast and cheap"\n"provider/smart" = "hard tasks"\n',
    );
    expect(() => resolveSubagentBinding(pool.config, EMPTY_CATALOG, own)).toThrow(
      'The model parameter is required because multiple subagent models are configured. Available models: provider/fast, provider/smart.',
    );
    expect(resolveSubagentBinding(pool.config, EMPTY_CATALOG, own, 'provider/smart')).toEqual({
      model: 'provider/smart',
      thinking: 'on',
      modelSource: 'secondary_pool',
    });
    expect(() => resolveSubagentBinding(pool.config, EMPTY_CATALOG, own, 'primary')).toThrow(
      'Invalid model "primary". Available models: provider/fast, provider/smart.',
    );
    pool.disposables.dispose();
  });

  it('binds a single-entry pool automatically and rejects other aliases', async () => {
    const own = { modelAlias: 'provider/main', thinkingLevel: 'medium' };
    const { config, disposables } = await createConfig(
      {},
      '[secondary_model.models]\n"provider/fast" = ""\n',
    );

    expect(resolveSubagentBinding(config, EMPTY_CATALOG, own)).toEqual({
      model: 'provider/fast',
      thinking: 'on',
      modelSource: 'secondary_pool',
    });
    expect(resolveSubagentBinding(config, EMPTY_CATALOG, own, 'provider/fast')).toEqual({
      model: 'provider/fast',
      thinking: 'on',
      modelSource: 'secondary_pool',
    });
    expect(() => resolveSubagentBinding(config, EMPTY_CATALOG, own, 'primary')).toThrow(
      'Invalid model "primary". Available models: provider/fast.',
    );
    expect(() => resolveSubagentBinding(config, EMPTY_CATALOG, own, 'provider/smart')).toThrow(
      'Invalid model "provider/smart". Available models: provider/fast.',
    );

    disposables.dispose();
  });

  it.each(['default_model', 'model'])(
    'migrates a lone %s key without warning, ignores it alongside [secondary_model.models], and drops it when saving [secondary_model]',
    async (key) => {
      const own = { modelAlias: 'provider/main', thinkingLevel: 'medium' };
      const lone = await createConfig(
        {},
        `[secondary_model]\n${key} = "provider/fast"\ndefault_effort = "max"\n`,
      );

      expect(lone.config.diagnostics()).toEqual([]);
      expect(lone.config.get<SecondaryModelConfig>(SECONDARY_MODEL_SECTION)).toEqual({
        models: { 'provider/fast': '' },
      });
      expect(resolveSubagentModelPool(lone.config, EMPTY_CATALOG)).toEqual({
        models: { 'provider/fast': { description: '' } },
      });
      expect(resolveSubagentBinding(lone.config, EMPTY_CATALOG, own)).toEqual({
        model: 'provider/fast',
        thinking: 'on',
        modelSource: 'secondary_pool',
      });
      await lone.config.set(SECONDARY_MODEL_SECTION, { rule: 'Cost first.' });
      const loneOnDisk = new TextDecoder().decode(await lone.storage.read('', 'config.toml'));
      expect(loneOnDisk).not.toContain(`${key} =`);
      expect(loneOnDisk).not.toContain('default_effort');
      expect(loneOnDisk).toContain('[secondary_model.models]');
      expect(loneOnDisk).toContain('"provider/fast" = ""');
      lone.disposables.dispose();

      const table = await createConfig(
        {},
        `[secondary_model]\n${key} = "provider/slow"\n\n[secondary_model.models]\n"provider/fast" = "fast and cheap"\n`,
      );
      expect(table.config.diagnostics()).toEqual([]);
      expect(table.config.get<SecondaryModelConfig>(SECONDARY_MODEL_SECTION)).toEqual({
        models: { 'provider/fast': 'fast and cheap' },
      });
      expect(resolveSubagentBinding(table.config, EMPTY_CATALOG, own)).toEqual({
        model: 'provider/fast',
        thinking: 'on',
        modelSource: 'secondary_pool',
      });
      expect(() =>
        resolveSubagentBinding(table.config, EMPTY_CATALOG, own, 'provider/slow'),
      ).toThrow('Invalid model "provider/slow". Available models: provider/fast.');

      await table.config.set(SECONDARY_MODEL_SECTION, { rule: 'Cost first.' });
      const onDisk = new TextDecoder().decode(await table.storage.read('', 'config.toml'));
      expect(onDisk).not.toContain(`${key} =`);
      expect(table.config.diagnostics()).toEqual([]);
      table.disposables.dispose();
    },
  );

  it('ignores legacy recipe patch fields with a warning and keeps them on disk', async () => {
    const { config, disposables, storage } = await createConfig(
      {},
      '[secondary_model]\nmax_output_size = 8192\ncapabilities = ["image_in"]\n\n[secondary_model.models]\n"provider/fast" = ""\n',
    );

    expect(config.get<SecondaryModelConfig>(SECONDARY_MODEL_SECTION)).toEqual({
      models: { 'provider/fast': '' },
    });
    expect(config.diagnostics()).toContainEqual({
      domain: SECONDARY_MODEL_SECTION,
      severity: 'warning',
      message: secondaryModelRemovedKeysMessage(['max_output_size', 'capabilities']),
    });

    await config.set(SECONDARY_MODEL_SECTION, { rule: 'Cost first.' });
    const onDisk = new TextDecoder().decode(await storage.read('', 'config.toml'));
    expect(onDisk).toContain('max_output_size = 8192');

    disposables.dispose();
  });

  it('ignores the removed default_effort key without warning and drops it when saving [secondary_model]', async () => {
    const own = { modelAlias: 'provider/main', thinkingLevel: 'medium' };
    const { config, storage, disposables } = await createConfig(
      {},
      '[secondary_model]\ndefault_effort = "max"\n\n[secondary_model.models]\n"provider/fast" = ""\n',
    );

    expect(config.get<SecondaryModelConfig>(SECONDARY_MODEL_SECTION)).toEqual({
      models: { 'provider/fast': '' },
    });
    expect(config.diagnostics()).toEqual([]);
    expect(resolveSubagentBinding(config, EMPTY_CATALOG, own, 'provider/fast')).toEqual({
      model: 'provider/fast',
      thinking: 'on',
      modelSource: 'secondary_pool',
    });

    await config.set(SECONDARY_MODEL_SECTION, { rule: 'Cost first.' });
    const onDisk = new TextDecoder().decode(await storage.read('', 'config.toml'));
    expect(onDisk).not.toContain('default_effort');
    expect(config.diagnostics()).toEqual([]);

    disposables.dispose();
  });

  it('ignores the removed force key without warning, keeping the pool semantics', async () => {
    const own = { modelAlias: 'provider/main', thinkingLevel: 'medium' };
    const lone = await createConfig(
      {},
      '[secondary_model]\nforce = true\n\n[secondary_model.models]\n"provider/fast" = ""\n',
    );

    expect(lone.config.get<SecondaryModelConfig>(SECONDARY_MODEL_SECTION)).toEqual({
      models: { 'provider/fast': '' },
    });
    expect(lone.config.diagnostics()).toEqual([]);
    expect(resolveSubagentBinding(lone.config, EMPTY_CATALOG, own, 'provider/fast')).toEqual({
      model: 'provider/fast',
      thinking: 'on',
      modelSource: 'secondary_pool',
    });
    await lone.config.set(SECONDARY_MODEL_SECTION, { rule: 'Cost first.' });
    const loneOnDisk = new TextDecoder().decode(await lone.storage.read('', 'config.toml'));
    expect(loneOnDisk).not.toContain('force');
    expect(lone.config.diagnostics()).toEqual([]);
    lone.disposables.dispose();

    const table = await createConfig(
      {},
      '[secondary_model]\nforce = true\n\n[secondary_model.models]\n"provider/fast" = "fast and cheap"\n"provider/smart" = ""\n',
    );
    expect(table.config.diagnostics()).toEqual([]);
    expect(resolveSubagentBinding(table.config, EMPTY_CATALOG, own, 'provider/smart')).toEqual({
      model: 'provider/smart',
      thinking: 'on',
      modelSource: 'secondary_pool',
    });
    table.disposables.dispose();
  });

  it('rejects an alias outside the pool, listing the available models', async () => {
    const own = { modelAlias: 'provider/main', thinkingLevel: 'medium' };
    const { config, disposables } = await createConfig(
      {},
      '[secondary_model.models]\n"provider/fast" = "fast and cheap"\n"provider/smart" = "hard tasks"\n',
    );

    let caught: unknown;
    try {
      resolveSubagentBinding(config, EMPTY_CATALOG, own, 'provider/typo');
    } catch (error) {
      caught = error;
    }
    expect(isError2(caught)).toBe(true);
    expect((caught as Error2).code).toBe(ErrorCodes.CONFIG_INVALID);
    expect((caught as Error2).message).toBe(
      'Invalid model "provider/typo". Available models: provider/fast, provider/smart.',
    );

    disposables.dispose();
  });

  it('binds per-entry effort and collapses object entries without effort on TOML write', async () => {
    const own = { modelAlias: 'provider/main', thinkingLevel: 'medium' };
    const { config, storage, disposables } = await createConfig(
      {},
      '[secondary_model]\nrule = "Cost first."\n\n[secondary_model.models]\n"provider/fast" = { description = "fast and cheap", effort = "low" }\n"provider/smart" = "hard tasks"\n',
    );

    expect(resolveSubagentBinding(config, EMPTY_CATALOG, own, 'provider/fast')).toEqual({
      model: 'provider/fast',
      thinking: 'low',
      modelSource: 'secondary_pool',
    });
    expect(resolveSubagentBinding(config, EMPTY_CATALOG, own, 'provider/smart')).toEqual({
      model: 'provider/smart',
      thinking: 'on',
      modelSource: 'secondary_pool',
    });

    await config.replace(SECONDARY_MODEL_SECTION, {
      rule: 'Cost first.',
      models: {
        'provider/fast': { description: 'fast and cheap', effort: 'low' },
        'provider/smart': { description: 'hard tasks' },
      },
    });
    const rawToml = new TextDecoder().decode(await storage.read('', 'config.toml'));
    expect(rawToml).toContain('"provider/smart" = "hard tasks"');
    expect(rawToml).toContain('effort = "low"');

    disposables.dispose();
  });

  it('orders secondary_model candidates by the catalog, whatever the order or layout of the config file', async () => {
    const { config, disposables } = await createConfig(
      {},
      [
        '[secondary_model.models]',
        '"provider/legacy" = ""',
        '"provider/mid" = "balanced"',
        '"gone/missing" = "no longer in the catalog"',
        '"provider/fast" = "fast and cheap"',
        '',
        '[secondary_model.models."provider/smart"]',
        'description = "hard tasks"',
        'effort = "high"',
        '',
      ].join('\n'),
    );
    const catalog = catalogOf('provider/fast', 'provider/legacy', 'provider/smart', 'provider/mid');
    const candidateOrder = () => Object.keys(resolveSubagentModelPool(config, catalog)?.models ?? {});
    const catalogOrderThenUnknown = [
      'provider/fast',
      'provider/legacy',
      'provider/smart',
      'provider/mid',
      'gone/missing',
    ];

    expect(candidateOrder()).toEqual(catalogOrderThenUnknown);

    await config.set(SECONDARY_MODEL_SECTION, {
      models: {
        'provider/fast': { description: 'fast and cheap', effort: 'low' },
        'provider/smart': 'hard tasks',
        'provider/new': { effort: 'low' },
      },
    });
    await config.reload();
    expect(resolveSubagentModelPool(config, catalog)?.models).toMatchObject({
      'provider/fast': { description: 'fast and cheap', effort: 'low' },
      'provider/smart': { description: 'hard tasks' },
      'provider/new': { description: '', effort: 'low' },
    });
    expect(candidateOrder()).toEqual([...catalogOrderThenUnknown, 'provider/new']);

    disposables.dispose();
  });

  it('offers inherit as a candidate whenever follow_main is set, and binds pool aliases from the pool', async () => {
    const own = { modelAlias: 'provider/main', thinkingLevel: 'medium' };
    const following = await createConfig(
      {},
      '[secondary_model]\nfollow_main = true\n\n[secondary_model.models]\n"provider/fast" = "fast"\n',
    );
    const read = (config: Parameters<typeof resolveSubagentBinding>[0], requested?: string) =>
      resolveSubagentBinding(config, EMPTY_CATALOG, own, requested);

    expect(resolveSubagentModelPool(following.config, EMPTY_CATALOG)).toEqual({
      followMain: true,
      models: { 'provider/fast': { description: 'fast' } },
    });
    expect(read(following.config, 'inherit')).toEqual({
      model: 'provider/main',
      thinking: 'medium',
      modelSource: 'inherited',
    });
    expect(() => read(following.config, 'provider/main')).toThrow(
      'Invalid model "provider/main". Available models: inherit, provider/fast.',
    );
    expect(read(following.config, 'provider/fast')).toEqual({
      model: 'provider/fast',
      thinking: 'on',
      modelSource: 'secondary_pool',
    });
    expect(() => read(following.config)).toThrow('Available models: inherit, provider/fast.');
    following.disposables.dispose();

    const sameEffortCaller = { modelAlias: 'provider/main', thinkingLevel: 'on' };
    const callerInPool = await createConfig(
      {},
      '[secondary_model]\nfollow_main = true\nproviders = ["provider"]\n',
    );
    const mainCatalog = catalogOf('provider/main');
    expect(() =>
      resolveSubagentBinding(callerInPool.config, mainCatalog, sameEffortCaller),
    ).toThrow('Available models: inherit, provider/main.');
    expect(
      resolveSubagentBinding(callerInPool.config, mainCatalog, sameEffortCaller, 'inherit'),
    ).toEqual({
      model: 'provider/main',
      thinking: 'on',
      modelSource: 'inherited',
    });
    expect(
      resolveSubagentBinding(callerInPool.config, mainCatalog, sameEffortCaller, 'provider/main'),
    ).toEqual({
      model: 'provider/main',
      thinking: 'on',
      modelSource: 'secondary_pool',
    });
    expect(resolveSubagentBinding(callerInPool.config, mainCatalog, own, 'inherit')).toEqual({
      model: 'provider/main',
      thinking: 'medium',
      modelSource: 'inherited',
    });
    expect(resolveSubagentBinding(callerInPool.config, mainCatalog, own, 'provider/main')).toEqual({
      model: 'provider/main',
      thinking: 'on',
      modelSource: 'secondary_pool',
    });
    callerInPool.disposables.dispose();

    const explicitConflict = await createConfig(
      {},
      '[secondary_model]\nfollow_main = true\n\n[secondary_model.models]\n"provider/main" = { effort = "low" }\n"provider/fast" = ""\n',
    );
    expect(resolveSubagentBinding(explicitConflict.config, EMPTY_CATALOG, own, 'inherit')).toEqual({
      model: 'provider/main',
      thinking: 'medium',
      modelSource: 'inherited',
    });
    expect(
      resolveSubagentBinding(explicitConflict.config, EMPTY_CATALOG, own, 'provider/main'),
    ).toEqual({
      model: 'provider/main',
      thinking: 'low',
      modelSource: 'secondary_pool',
    });
    explicitConflict.disposables.dispose();

    const notFollowing = await createConfig({}, '[secondary_model.models]\n"provider/fast" = "fast"\n');
    expect(() => read(notFollowing.config, 'provider/main')).toThrow(
      'Invalid model "provider/main". Available models: provider/fast.',
    );
    expect(() => read(notFollowing.config, 'inherit')).toThrow(
      'Invalid model "inherit". Available models: provider/fast.',
    );
    notFollowing.disposables.dispose();

  });

  it('merges secondary_model patches and deletes keys, entries, providers, or the section set to null', async () => {
    const { config, storage, disposables } = await createConfig(
      {},
      '[secondary_model]\nrule = "Cost first."\n\n[secondary_model.models]\n"provider/fast" = "fast"\n"provider/smart" = { description = "hard", effort = "high" }\n',
    );
    const readToml = async () => new TextDecoder().decode(await storage.read('', 'config.toml'));
    const section = () => config.get<SecondaryModelConfig>(SECONDARY_MODEL_SECTION);

    await config.set(SECONDARY_MODEL_SECTION, { followMain: true, providers: ['acme', 'acme'] });
    expect(section()).toMatchObject({ followMain: true, providers: ['acme'], rule: 'Cost first.' });
    expect(await readToml()).toContain('follow_main = true');
    expect(await readToml()).toContain('providers = [ "acme" ]');

    await config.set(SECONDARY_MODEL_SECTION, { providers: [] });
    expect(section()?.providers).toBeUndefined();
    await config.set(SECONDARY_MODEL_SECTION, { providers: ['acme'] });
    await config.set(SECONDARY_MODEL_SECTION, { providers: null });
    expect(section()?.providers).toBeUndefined();
    expect(await readToml()).not.toContain('providers');

    await config.set(SECONDARY_MODEL_SECTION, {
      rule: null,
      models: { 'provider/smart': null, 'provider/fast': { effort: 'low' } },
    });
    expect(section()).toEqual({
      followMain: true,
      models: { 'provider/fast': { effort: 'low' } },
    });

    await config.set(SECONDARY_MODEL_SECTION, { models: { 'provider/fast': null } });
    expect(section()).toEqual({ followMain: true });
    expect(await readToml()).not.toContain('secondary_model.models');
    expect(await readToml()).not.toContain('rule');

    await config.set(SECONDARY_MODEL_SECTION, null);
    expect(section()).toBeUndefined();
    expect(await readToml()).not.toContain('secondary_model');

    disposables.dispose();
  });

  it('lists explicit entries and secondary_model.providers models together in catalog order, letting explicit entries set description and effort', async () => {
    const own = { modelAlias: 'acme/main', thinkingLevel: 'medium' };
    const { config, disposables } = await createConfig(
      {},
      '[secondary_model]\nfollow_main = true\nproviders = ["acme", "other"]\nrule = "Prefer fast."\n\n[secondary_model.models]\n"acme/smart" = { description = "hard", effort = "high" }\n"solo/extra" = "standalone"\n',
    );
    const catalog = catalogOf('acme/fast', 'solo/extra', 'other/plus', 'acme/smart');

    expect(resolveSubagentModelPool(config, catalog)).toEqual({
      followMain: true,
      rule: 'Prefer fast.',
      models: {
        'acme/fast': { description: '' },
        'solo/extra': { description: 'standalone' },
        'other/plus': { description: '' },
        'acme/smart': { description: 'hard', effort: 'high' },
      },
    });
    expect(resolveSubagentBinding(config, catalog, own, 'acme/fast')).toMatchObject({
      model: 'acme/fast',
      thinking: 'on',
      modelSource: 'secondary_pool',
    });
    expect(resolveSubagentBinding(config, catalog, own, 'acme/smart')).toMatchObject({
      model: 'acme/smart',
      thinking: 'high',
    });
    expect(() => resolveSubagentBinding(config, catalog, own, 'missing/nope')).toThrow(
      'Available models: inherit, acme/fast, solo/extra, other/plus, acme/smart.',
    );

    disposables.dispose();
  });

  it('fails binding when providers expand to zero models without follow_main, and binds the caller when follow_main is set', async () => {
    const own = { modelAlias: 'acme/main', thinkingLevel: 'medium' };
    const empty = await createConfig({}, '[secondary_model]\nproviders = ["acme"]\n');
    const catalog: IProviderCatalogService = { ...catalogOf(), providerIds: () => ['acme'] };

    expect(resolveSubagentModelPool(empty.config, catalog)).toEqual({ models: {} });
    expect(() => resolveSubagentBinding(empty.config, catalog, own)).toThrow(
      '[secondary_model].providers (acme) currently expand to no models in [models], and follow_main is not enabled',
    );
    expect(() => resolveSubagentBinding(empty.config, catalog, own, 'acme/main')).toThrow(
      '[secondary_model].providers (acme) currently expand to no models in [models], and follow_main is not enabled',
    );
    empty.disposables.dispose();

    const following = await createConfig(
      {},
      '[secondary_model]\nfollow_main = true\nproviders = ["acme"]\n',
    );
    expect(resolveSubagentBinding(following.config, catalog, own)).toEqual({
      model: 'acme/main',
      thinking: 'medium',
      modelSource: 'inherited',
    });
    following.disposables.dispose();
  });

  it('keeps secondaryModelSchema side-effect-free', async () => {
    vi.resetModules();
    const schema = await import('#/features/subagent/session/secondaryModelSchema');
    const { getConfigSectionContributions } = await import('#/app/config/configSectionContributions');

    expect(getConfigSectionContributions()).toEqual([]);
    expect(
      schema.secondaryModelToToml(
        {
          followMain: true,
          providers: ['acme'],
          models: { 'acme/fast': { description: 'quick', effort: 'low' } },
        },
        undefined,
      ),
    ).toEqual({
      follow_main: true,
      providers: ['acme'],
      models: { 'acme/fast': { description: 'quick', effort: 'low' } },
    });
  });

  it('rejects a stray model choice when no pool is configured', async () => {
    const own = { modelAlias: 'provider/main', thinkingLevel: 'medium' };
    const { config, disposables } = await createConfig({});

    expect(() => resolveSubagentBinding(config, EMPTY_CATALOG, own, 'provider/fast')).toThrow(
      /Invalid model "provider\/fast": no \[secondary_model\] pool is configured/,
    );

    disposables.dispose();
  });

  it('preserves the coded error contract when adding subagent-model guidance', () => {
    const cause = new Error2(
      ErrorCodes.CONFIG_INVALID,
      'Model "provider/bad" is not configured in config.toml.',
      { details: { model: 'provider/bad' } },
    );

    const result = wrapSubagentModelError(cause, 'provider/bad', 'provider/main');

    expect(toErrorPayload(result)).toMatchObject({
      code: ErrorCodes.CONFIG_INVALID,
      message: expect.stringContaining('comes from [secondary_model.models]'),
      details: {
        model: 'provider/bad',
        subagentModel: 'provider/bad',
        subagentModelConfig: {
          section: 'secondary_model.models',
        },
      },
      cause: {
        code: ErrorCodes.CONFIG_INVALID,
        details: { model: 'provider/bad' },
      },
    });
  });

  it('passes through config-invalid failures that are not a missing bound alias', () => {
    const malformed = new Error2(
      ErrorCodes.CONFIG_INVALID,
      'Model "provider/pool" must declare a wire protocol (config: models.<id>.protocol).',
    );
    expect(wrapSubagentModelError(malformed, 'provider/pool', 'provider/main')).toBe(malformed);

    const unrelated = new Error2(
      ErrorCodes.CONFIG_INVALID,
      'Model "provider/other" is not configured in config.toml.',
      { details: { model: 'provider/other' } },
    );
    expect(wrapSubagentModelError(unrelated, 'provider/pool', 'provider/main')).toBe(unrelated);
  });
});

describe('mcp config section', () => {
  async function createConfig(env: Record<string, string>, toml?: string) {
    const disposables = new DisposableStore();
    const ix = disposables.add(configContainer());
    const storage = new InMemoryStorageService();
    if (toml !== undefined) {
      await storage.write('', 'config.toml', new TextEncoder().encode(toml));
    }
    ix.stub(ILogService, stubLog());
    ix.stub(IBootstrapService, stubBootstrap('/tmp/kimi-cfg', env));
    ix.stub(IFileSystemStorageService, storage);
    ix.set(IAtomicTomlDocumentStore, new SyncDescriptor(TomlAtomicDocumentStore));
    ix.set(IConfigRegistry, new SyncDescriptor(ConfigRegistry));
    ix.set(IConfigService, new SyncDescriptor(ConfigService));
    const config = ix.get(IConfigService);
    await config.ready;
    return { config, disposables };
  }

  it('is unset by default and honours the env override', async () => {
    const env: Record<string, string> = {};
    const { config, disposables } = await createConfig(env);

    expect(config.get<McpSection | undefined>(MCP_SECTION)?.startupTimeoutMs).toBeUndefined();

    env[MCP_STARTUP_TIMEOUT_ENV] = 'abc';
    expect(config.get<McpSection | undefined>(MCP_SECTION)?.startupTimeoutMs).toBeUndefined();

    env[MCP_STARTUP_TIMEOUT_ENV] = '60000';
    expect(config.get<McpSection | undefined>(MCP_SECTION)?.startupTimeoutMs).toBe(60000);

    disposables.dispose();
  });

  it('accepts the Node.js timer upper boundary', () => {
    expect(
      McpSectionSchema.safeParse({
        startupTimeoutMs: 2_147_483_647,
        toolTimeoutMs: 2_147_483_647,
      }).success,
    ).toBe(true);
  });

  it('rejects config timeouts above the Node.js timer limit', () => {
    expect(
      McpSectionSchema.safeParse({
        startupTimeoutMs: 2_147_483_648,
        toolTimeoutMs: 2_147_483_648,
      }).success,
    ).toBe(false);
  });

  it('falls back to config when env timeouts exceed the Node.js timer limit', async () => {
    const env: Record<string, string> = {
      [MCP_STARTUP_TIMEOUT_ENV]: '2147483648',
      [MCP_TOOL_TIMEOUT_ENV]: '2147483648',
    };
    const { config, disposables } = await createConfig(
      env,
      '[mcp]\nstartup_timeout_ms = 5000\ntool_timeout_ms = 60000\n',
    );
    try {
      expect(config.get<McpSection | undefined>(MCP_SECTION)).toEqual({
        startupTimeoutMs: 5000,
        toolTimeoutMs: 60000,
      });
    } finally {
      disposables.dispose();
    }
  });

  it('reads startup_timeout_ms from config.toml and lets the env var win', async () => {
    const env: Record<string, string> = {};
    const { config, disposables } = await createConfig(env, '[mcp]\nstartup_timeout_ms = 5000\n');
    expect(config.get<McpSection | undefined>(MCP_SECTION)?.startupTimeoutMs).toBe(5000);

    env[MCP_STARTUP_TIMEOUT_ENV] = '7000';
    expect(config.get<McpSection | undefined>(MCP_SECTION)?.startupTimeoutMs).toBe(7000);

    disposables.dispose();
  });

  it('reads startup_wait_ms from config.toml and lets the env var win, including 0', async () => {
    const env: Record<string, string> = {};
    const { config, disposables } = await createConfig(env, '[mcp]\nstartup_wait_ms = 5000\n');
    try {
      expect(config.get<McpSection | undefined>(MCP_SECTION)?.startupWaitMs).toBe(5000);

      env[MCP_STARTUP_WAIT_ENV] = 'abc';
      expect(config.get<McpSection | undefined>(MCP_SECTION)?.startupWaitMs).toBe(5000);

      env[MCP_STARTUP_WAIT_ENV] = '-1';
      expect(config.get<McpSection | undefined>(MCP_SECTION)?.startupWaitMs).toBe(5000);

      env[MCP_STARTUP_WAIT_ENV] = '';
      expect(config.get<McpSection | undefined>(MCP_SECTION)?.startupWaitMs).toBe(5000);

      env[MCP_STARTUP_WAIT_ENV] = '   ';
      expect(config.get<McpSection | undefined>(MCP_SECTION)?.startupWaitMs).toBe(5000);

      env[MCP_STARTUP_WAIT_ENV] = '0';
      expect(config.get<McpSection | undefined>(MCP_SECTION)?.startupWaitMs).toBe(0);

      env[MCP_STARTUP_WAIT_ENV] = '2500';
      expect(config.get<McpSection | undefined>(MCP_SECTION)?.startupWaitMs).toBe(2500);
    } finally {
      disposables.dispose();
    }

    expect(McpSectionSchema.safeParse({ startupWaitMs: 0 }).success).toBe(true);
    expect(McpSectionSchema.safeParse({ startupWaitMs: -1 }).success).toBe(false);
    expect(McpSectionSchema.safeParse({ startupWaitMs: 2_147_483_647 }).success).toBe(true);
    expect(McpSectionSchema.safeParse({ startupWaitMs: 2_147_483_648 }).success).toBe(false);
  });

  it('reads tool_timeout_ms from config.toml and lets the env var win', async () => {
    const env: Record<string, string> = {};
    const { config, disposables } = await createConfig(env, '[mcp]\ntool_timeout_ms = 60000\n');
    expect(config.get<McpSection | undefined>(MCP_SECTION)?.toolTimeoutMs).toBe(60000);

    env[MCP_TOOL_TIMEOUT_ENV] = 'abc';
    expect(config.get<McpSection | undefined>(MCP_SECTION)?.toolTimeoutMs).toBe(60000);

    env[MCP_TOOL_TIMEOUT_ENV] = '90000';
    expect(config.get<McpSection | undefined>(MCP_SECTION)?.toolTimeoutMs).toBe(90000);

    disposables.dispose();
  });

  it('reads max_stdio_message_bytes from config.toml and lets a valid env override win', async () => {
    const env: Record<string, string> = {};
    const { config, disposables } = await createConfig(env, '[mcp]\nmax_stdio_message_bytes = 33554432\n');
    try {
      expect(config.get<McpSection | undefined>(MCP_SECTION)?.maxStdioMessageBytes).toBe(33554432);
      expect(mcpTunablesFromSection(config.get<McpSection | undefined>(MCP_SECTION)).maxStdioMessageBytes).toBe(33554432);

      env[MCP_MAX_STDIO_MESSAGE_BYTES_ENV] = 'abc';
      expect(config.get<McpSection | undefined>(MCP_SECTION)?.maxStdioMessageBytes).toBe(33554432);

      env[MCP_MAX_STDIO_MESSAGE_BYTES_ENV] = '';
      expect(config.get<McpSection | undefined>(MCP_SECTION)?.maxStdioMessageBytes).toBe(33554432);

      env[MCP_MAX_STDIO_MESSAGE_BYTES_ENV] = '0';
      expect(config.get<McpSection | undefined>(MCP_SECTION)?.maxStdioMessageBytes).toBe(33554432);

      env[MCP_MAX_STDIO_MESSAGE_BYTES_ENV] = String(MAX_STDIO_MESSAGE_BYTES + 1);
      expect(config.get<McpSection | undefined>(MCP_SECTION)?.maxStdioMessageBytes).toBe(33554432);

      env[MCP_MAX_STDIO_MESSAGE_BYTES_ENV] = '67108864';
      expect(config.get<McpSection | undefined>(MCP_SECTION)?.maxStdioMessageBytes).toBe(67108864);
      expect(mcpTunablesFromSection(config.get<McpSection | undefined>(MCP_SECTION)).maxStdioMessageBytes).toBe(67108864);
    } finally {
      disposables.dispose();
    }

    expect(McpSectionSchema.safeParse({ maxStdioMessageBytes: 1 }).success).toBe(true);
    expect(McpSectionSchema.safeParse({ maxStdioMessageBytes: MAX_STDIO_MESSAGE_BYTES }).success).toBe(true);
    expect(McpSectionSchema.safeParse({ maxStdioMessageBytes: 0 }).success).toBe(false);
    expect(McpSectionSchema.safeParse({ maxStdioMessageBytes: MAX_STDIO_MESSAGE_BYTES + 1 }).success).toBe(false);
  });

  it('restores the env-owned timeout to the raw value on set() while the env var is set', async () => {
    const env: Record<string, string> = { [MCP_STARTUP_TIMEOUT_ENV]: '7000' };
    const { config, disposables } = await createConfig(env, '[mcp]\nstartup_timeout_ms = 5000\n');

    await config.set(MCP_SECTION, { startupTimeoutMs: 7000 });

    expect(config.get<McpSection | undefined>(MCP_SECTION)?.startupTimeoutMs).toBe(7000);
    expect(config.inspect<McpSection>(MCP_SECTION).userValue).toEqual({
      startupTimeoutMs: 5000,
    });

    disposables.dispose();
  });
});

describe('get() freshness for overlay-written domains', () => {
  it('recomputes overlay values on every get()', async () => {
    const env: Record<string, string> = {};
    const disposables = new DisposableStore();
    const ix = disposables.add(configContainer());
    ix.stub(ILogService, stubLog());
    ix.stub(IBootstrapService, stubBootstrap('/tmp/kimi-cfg', env));
    ix.stub(IFileSystemStorageService, new InMemoryStorageService());
    ix.set(IAtomicTomlDocumentStore, new SyncDescriptor(TomlAtomicDocumentStore));
    ix.set(IConfigRegistry, new SyncDescriptor(ConfigRegistry));
    ix.set(IConfigService, new SyncDescriptor(ConfigService));
    const config = ix.get(IConfigService);
    await config.ready;

    ix.get(IConfigRegistry).registerEffectiveOverlay({
      apply(effective, getEnv) {
        if (getEnv('SMOKE_OVERLAY_FLAG') !== '1') return [];
        effective['overlayDomain'] = { flag: true };
        return ['overlayDomain'];
      },
    });

    expect(config.get('overlayDomain')).toBeUndefined();
    env['SMOKE_OVERLAY_FLAG'] = '1';
    expect(config.get('overlayDomain')).toEqual({ flag: true });
    delete env['SMOKE_OVERLAY_FLAG'];
    expect(config.get('overlayDomain')).toBeUndefined();

    disposables.dispose();
  });
});

describe('nested env bindings', () => {
  it('does not mutate the env-free base when applying nested bindings', async () => {
    const env: Record<string, string> = {};
    const disposables = new DisposableStore();
    const ix = disposables.add(configContainer());
    const storage = new InMemoryStorageService();
    await storage.write(
      '',
      'config.toml',
      new TextEncoder().encode('[nested_demo.inner]\nvalue = "file"\n'),
    );
    ix.stub(ILogService, stubLog());
    ix.stub(IBootstrapService, stubBootstrap('/tmp/kimi-cfg', env));
    ix.stub(IFileSystemStorageService, storage);
    ix.set(IAtomicTomlDocumentStore, new SyncDescriptor(TomlAtomicDocumentStore));
    ix.set(IConfigRegistry, new SyncDescriptor(ConfigRegistry));
    ix.set(IConfigService, new SyncDescriptor(ConfigService));
    const config = ix.get(IConfigService);
    await config.ready;

    const nestedSchema = { parse: (value: unknown) => value as { inner?: { value?: string } } };
    ix.get(IConfigRegistry).registerSection('nestedDemo', nestedSchema, {
      env: { inner: { value: 'SMOKE_NESTED_ENV' } },
    });

    env['SMOKE_NESTED_ENV'] = 'env-value';
    expect(config.get<{ inner?: { value?: string } }>('nestedDemo')).toEqual({
      inner: { value: 'env-value' },
    });

    delete env['SMOKE_NESTED_ENV'];
    expect(config.get<{ inner?: { value?: string } }>('nestedDemo')).toEqual({
      inner: { value: 'file' },
    });

    disposables.dispose();
  });
});

describe('config section collection fold (D12)', () => {
  const RUNTIME_SECTION = 'runtimeFoldDemo';
  const RUNTIME_NOTE_ENV = 'RUNTIME_FOLD_DEMO_NOTE';

  interface RuntimeFoldDemo {
    enabled: boolean;
    note?: string;
  }

  const RuntimeFoldDemoSchema: ConfigSchema<RuntimeFoldDemo> = {
    parse(value: unknown): RuntimeFoldDemo {
      const demo = value as RuntimeFoldDemo;
      if (typeof demo?.enabled !== 'boolean') {
        throw new TypeError('runtimeFoldDemo.enabled must be a boolean');
      }
      return demo;
    },
  };

  interface IRuntimeSectionContributor {
    readonly marker: string;
  }
  const IRuntimeSectionContributor = createDecorator<IRuntimeSectionContributor>(
    'test-runtime-section-contributor',
  );

  class RuntimeSectionContributor extends Service implements IRuntimeSectionContributor {
    readonly marker = 'runtime-section-contributor';
    constructor(contribution: ConfigSectionContribution) {
      super();
      this.provide(ConfigSectionContribution, contribution);
    }
  }

  function sectionContribution<T>(
    domain: string,
    schema: ConfigSchema<T>,
    options: RegisterSectionOptions<T> = {},
  ): ConfigSectionContribution {
    return {
      domain,
      schema: schema as ConfigSchema<unknown>,
      options: options as RegisterSectionOptions<unknown>,
    };
  }

  function provideContribution(
    ix: TestInstantiationService,
    contribution: ConfigSectionContribution,
  ): ProvideHandle {
    const handle = ix.provide(
      IRuntimeSectionContributor,
      new SyncDescriptor(RuntimeSectionContributor, [contribution] as never),
    );
    ix.invokeFunction((accessor) => accessor.get(IRuntimeSectionContributor));
    return handle;
  }

  function setupFold(env: Record<string, string>) {
    const disposables = new DisposableStore();
    const ix = disposables.add(configContainer());
    const storage = new InMemoryStorageService();
    ix.stub(ILogService, stubLog());
    ix.stub(IBootstrapService, stubBootstrap('/tmp/kimi-cfg', env));
    ix.stub(IFileSystemStorageService, storage);
    ix.set(IAtomicTomlDocumentStore, new SyncDescriptor(TomlAtomicDocumentStore));
    ix.set(IConfigRegistry, new SyncDescriptor(ConfigRegistry));
    ix.set(IConfigService, new SyncDescriptor(ConfigService));
    return { disposables, ix, storage };
  }

  it('activates a runtime-provided section: defaults, env bindings and validation apply', async () => {
    const env: Record<string, string> = {};
    const { disposables, ix } = setupFold(env);
    const registry = ix.get(IConfigRegistry);
    const config = ix.get(IConfigService);
    await config.ready;
    expect(registry.getSection(RUNTIME_SECTION)).toBeUndefined();

    provideContribution(
      ix,
      sectionContribution(RUNTIME_SECTION, RuntimeFoldDemoSchema, {
        defaultValue: { enabled: true },
        env: { note: RUNTIME_NOTE_ENV },
      }),
    );

    expect(registry.getSection(RUNTIME_SECTION)).toBeDefined();
    expect(config.get<RuntimeFoldDemo>(RUNTIME_SECTION)).toEqual({ enabled: true });
    env[RUNTIME_NOTE_ENV] = 'from-env';
    expect(config.get<RuntimeFoldDemo>(RUNTIME_SECTION)).toEqual({
      enabled: true,
      note: 'from-env',
    });
    delete env[RUNTIME_NOTE_ENV];
    expect(config.get<RuntimeFoldDemo>(RUNTIME_SECTION)).toEqual({ enabled: true });

    await config.set(RUNTIME_SECTION, { enabled: false }, ConfigTarget.Memory);
    expect(config.get<RuntimeFoldDemo>(RUNTIME_SECTION)).toEqual({ enabled: false });
    await expect(
      config.set(RUNTIME_SECTION, { enabled: 'nope' }, ConfigTarget.Memory),
    ).rejects.toThrow('enabled');

    disposables.dispose();
  });

  it('withdraws the section when the provider dies; TOML values survive, builtins untouched', async () => {
    const env: Record<string, string> = {};
    const { disposables, ix, storage } = setupFold(env);
    const config = ix.get(IConfigService);
    await config.ready;
    const registry = ix.get(IConfigRegistry);
    const builtinSection = registry.getSection(DEFAULT_PERMISSION_MODE_SECTION);

    const handle = provideContribution(
      ix,
      sectionContribution(RUNTIME_SECTION, RuntimeFoldDemoSchema, {
        defaultValue: { enabled: true },
      }),
    );
    await config.set(RUNTIME_SECTION, { enabled: false, note: 'kept' }, ConfigTarget.User);
    expect(config.get<RuntimeFoldDemo>(RUNTIME_SECTION)).toEqual({
      enabled: false,
      note: 'kept',
    });

    handle.dispose();
    await ix.cascade.whenIdle();

    expect(registry.getSection(RUNTIME_SECTION)).toBeUndefined();
    const persisted = await storage.read('', 'config.toml');
    expect(new TextDecoder().decode(persisted)).toContain('runtime_fold_demo');
    expect(config.get<RuntimeFoldDemo>(RUNTIME_SECTION)).toEqual({
      enabled: false,
      note: 'kept',
    });
    expect(registry.getSection(DEFAULT_PERMISSION_MODE_SECTION)).toBe(builtinSection);
    expect(registry.validate(DEFAULT_PERMISSION_MODE_SECTION, 'auto')).toBe('auto');

    disposables.dispose();
  });

  it('logs — never throws — a record colliding with a builtin section, and the builtin survives', async () => {
    const env: Record<string, string> = {};
    const { disposables, ix } = setupFold(env);
    const config = ix.get(IConfigService);
    await config.ready;
    const registry = ix.get(IConfigRegistry);
    const builtinSection = registry.getSection(DEFAULT_PERMISSION_MODE_SECTION);

    const logged: unknown[] = [];
    setUnexpectedErrorHandler((err) => logged.push(err));
    try {
      const handle = provideContribution(
        ix,
        sectionContribution(DEFAULT_PERMISSION_MODE_SECTION, { parse: () => 'rogue' }),
      );
      expect(logged).toHaveLength(1);
      expect(String(logged[0])).toContain('already registered');
      expect(registry.getSection(DEFAULT_PERMISSION_MODE_SECTION)).toBe(builtinSection);
      expect(registry.validate(DEFAULT_PERMISSION_MODE_SECTION, 'auto')).toBe('auto');

      handle.dispose();
      await ix.cascade.whenIdle();

      expect(registry.getSection(DEFAULT_PERMISSION_MODE_SECTION)).toBe(builtinSection);
    } finally {
      resetUnexpectedErrorHandler();
      disposables.dispose();
    }
  });
});

function toolNames(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => {
      if (item === null || typeof item !== 'object') return null;
      const record = item as Record<string, unknown>;
      return typeof record['name'] === 'string' ? record['name'] : null;
    })
    .filter((name): name is string => name !== null);
}

describe('ConfigService replaceSections', () => {
  const SEED_TOML = [
    'default_model = "acme/m1"',
    '',
    '[providers.acme]',
    'type = "openai"',
    'api_key = "sk-acme"',
    '',
    '[models."acme/m1"]',
    'provider = "acme"',
    'model = "m1"',
    'max_context_size = 1000',
    '',
    '[thinking]',
    'enabled = true',
    '',
  ].join('\n');

  async function createSectionsConfig(toml = SEED_TOML) {
    const disposables = new DisposableStore();
    const ix = disposables.add(configContainer());
    const storage = new InMemoryStorageService();
    await storage.write('', 'config.toml', new TextEncoder().encode(toml));
    ix.stub(ILogService, stubLog());
    ix.stub(IBootstrapService, stubBootstrap('/tmp/kimi-cfg-replace-sections'));
    ix.stub(IFileSystemStorageService, storage);
    ix.set(IAtomicTomlDocumentStore, new SyncDescriptor(TomlAtomicDocumentStore));
    ix.set(IConfigRegistry, new SyncDescriptor(ConfigRegistry));
    ix.set(IConfigService, new SyncDescriptor(ConfigService));
    const config = ix.get(IConfigService);
    await config.ready;
    const store = ix.get(IAtomicTomlDocumentStore);
    return { config, disposables, store, storage };
  }

  it('applies every domain in one transition with a single disk write, clearing undefined domains', async () => {
    const { config, disposables, store } = await createSectionsConfig();
    const setSpy = vi.spyOn(store, 'set');
    const setTextSpy = vi.spyOn(store, 'setText');

    await config.replaceSections({
      [PROVIDERS_SECTION]: { acme: { type: 'openai', apiKey: 'sk-acme-2' } },
      [MODELS_SECTION]: { 'acme/m2': { provider: 'acme', model: 'm2', maxContextSize: 2000 } },
      [DEFAULT_MODEL_SECTION]: undefined,
      [THINKING_SECTION]: undefined,
    });

    expect(setSpy.mock.calls.length + setTextSpy.mock.calls.length).toBe(1);
    expect(config.get<Record<string, unknown>>(PROVIDERS_SECTION)).toEqual({
      acme: { type: 'openai', apiKey: 'sk-acme-2' },
    });
    expect(config.get<Record<string, unknown>>(MODELS_SECTION)).toEqual({
      'acme/m2': { provider: 'acme', model: 'm2', maxContextSize: 2000 },
    });
    expect(config.get(DEFAULT_MODEL_SECTION)).toBeUndefined();
    expect(config.get(THINKING_SECTION)).toEqual({});
    expect(config.inspect(DEFAULT_MODEL_SECTION).userValue).toBeUndefined();
    expect(config.inspect(THINKING_SECTION).userValue).toEqual({});

    disposables.dispose();
  });

  it('round-trips model upgrade metadata using snake_case TOML fields', async () => {
    const { config, disposables, storage } = await createSectionsConfig();
    await config.replaceSections({
      [MODELS_SECTION]: {
        'acme/m1': {
          provider: 'acme',
          model: 'm1',
          maxContextSize: 1000,
          upgrade: {
            model: 'm2',
            migrationMarkdown: 'Use {model_to}',
            retirementAt: '2030-01-01T00:00:00Z',
          },
        },
      },
    });

    const onDisk = new TextDecoder().decode(await storage.read('', 'config.toml'));
    expect(onDisk).toContain('migration_markdown = "Use {model_to}"');
    expect(onDisk).toContain('retirement_at = "2030-01-01T00:00:00Z"');
    expect(onDisk).not.toContain('migrationMarkdown');
    expect(onDisk).not.toContain('retirementAt');

    await config.reload();
    const models = config.get<Record<string, { upgrade?: unknown }>>(MODELS_SECTION);
    expect(models['acme/m1']?.upgrade).toEqual({
      model: 'm2',
      migrationMarkdown: 'Use {model_to}',
      retirementAt: '2030-01-01T00:00:00Z',
    });
    disposables.dispose();
  });

  it('removes withdrawn upgrade metadata instead of merging it', async () => {
    const { config, disposables, storage } = await createSectionsConfig();
    const model = {
      provider: 'acme',
      model: 'm1',
      maxContextSize: 1000,
    };
    await config.replaceSections({
      [MODELS_SECTION]: {
        'acme/m1': {
          ...model,
          upgrade: {
            model: 'm2',
            migrationMarkdown: 'Use {model_to}',
            retirementAt: '2030-01-01T00:00:00Z',
          },
        },
      },
    });
    await config.replaceSections({
      [MODELS_SECTION]: {
        'acme/m1': {
          ...model,
          upgrade: { model: 'm2', migrationMarkdown: 'Use {model_to}' },
        },
      },
    });

    const withoutRetirement = new TextDecoder().decode(await storage.read('', 'config.toml'));
    expect(withoutRetirement).not.toContain('retirement_at');

    await config.replaceSections({ [MODELS_SECTION]: { 'acme/m1': model } });
    const withoutUpgrade = new TextDecoder().decode(await storage.read('', 'config.toml'));
    expect(withoutUpgrade).not.toContain('[models."acme/m1".upgrade]');
    disposables.dispose();
  });

  it('can replace selected domains exactly without touching other domains', async () => {
    const toml = [
      '[providers.acme]',
      'type = "openai"',
      'api_key = "sk-old"',
      'future_field = 1',
      '',
      '[providers.other]',
      'type = "openai"',
      'api_key = "sk-other"',
      'future_provider_field = 2',
      '',
      '[models."acme/m1"]',
      'provider = "acme"',
      'model = "m1"',
      'max_context_size = 1000',
      'beta_api = true',
      '',
      '[future]',
      'keep = true',
      '',
    ].join('\n');
    const { config, disposables, store, storage } = await createSectionsConfig(toml);
    const setSpy = vi.spyOn(store, 'set');
    const setTextSpy = vi.spyOn(store, 'setText');

    await config.replaceSections(
      {
        [PROVIDERS_SECTION]: {
          acme: { type: 'openai', apiKey: 'sk-new' },
          other: { type: 'openai', apiKey: 'sk-other' },
          stale: { type: 'openai', apiKey: 'sk-stale' },
        },
        [MODELS_SECTION]: {
          'acme/m1': { provider: 'acme', model: 'm1', maxContextSize: 2000 },
        },
      },
      undefined,
      {
        preserveUnknown: false,
        exactKeys: {
          [PROVIDERS_SECTION]: ['acme'],
          [MODELS_SECTION]: ['acme/m1'],
        },
      },
    );

    expect(setSpy.mock.calls.length + setTextSpy.mock.calls.length).toBe(1);
    const onDisk = new TextDecoder().decode(await storage.read('', 'config.toml'));
    expect(onDisk).not.toContain('future_field');
    expect(onDisk).not.toContain('beta_api');
    expect(onDisk).not.toContain('[providers.stale]');
    expect(onDisk).toContain('[providers.other]');
    expect(onDisk).toContain('future_provider_field = 2');
    expect(onDisk).toContain('[future]');
    expect(onDisk).toContain('keep = true');
    disposables.dispose();
  });

  it('rejects an atomic replacement when a guarded user value changed on disk', async () => {
    const { config, disposables, store, storage } = await createSectionsConfig();
    const setSpy = vi.spyOn(store, 'set');
    const setTextSpy = vi.spyOn(store, 'setText');
    const external = SEED_TOML.replace(
      'default_model = "acme/m1"',
      'default_model = "other/m1"',
    );
    await storage.write('', 'config.toml', new TextEncoder().encode(external));

    await expect(
      config.replaceSections(
        {
          [PROVIDERS_SECTION]: { acme: { type: 'openai', apiKey: 'sk-new' } },
          [DEFAULT_MODEL_SECTION]: undefined,
        },
        undefined,
        { expectedValues: { [DEFAULT_MODEL_SECTION]: 'acme/m1' } },
      ),
    ).rejects.toThrow(/changed.*retry/i);

    expect(setSpy).not.toHaveBeenCalled();
    expect(setTextSpy).not.toHaveBeenCalled();
    expect(new TextDecoder().decode(await storage.read('', 'config.toml'))).toBe(external);
    disposables.dispose();
  });

  it('treats null as clear — the wire encoding JSON transports use for undefined', async () => {
    const { config, disposables, store } = await createSectionsConfig();
    const setSpy = vi.spyOn(store, 'set');
    const setTextSpy = vi.spyOn(store, 'setText');

    await config.replaceSections({
      [DEFAULT_MODEL_SECTION]: null,
      [PROVIDERS_SECTION]: { acme: { type: 'openai', apiKey: 'sk-acme-2' } },
    });

    expect(setSpy.mock.calls.length + setTextSpy.mock.calls.length).toBe(1);
    expect(config.get(DEFAULT_MODEL_SECTION)).toBeUndefined();
    expect(config.inspect(DEFAULT_MODEL_SECTION).userValue).toBeUndefined();
    expect(config.get<Record<string, unknown>>(PROVIDERS_SECTION)).toEqual({
      acme: { type: 'openai', apiKey: 'sk-acme-2' },
    });

    await config.replace(DEFAULT_MODEL_SECTION, 'acme/m1');
    await config.replace(DEFAULT_MODEL_SECTION, null);
    expect(config.inspect(DEFAULT_MODEL_SECTION).userValue).toBeUndefined();

    disposables.dispose();
  });

  it('fires change events only after all domains have taken effect', async () => {
    const { config, disposables } = await createSectionsConfig();
    const domains: string[] = [];
    let snapshotDuringFirstEvent:
      | { providers: unknown; models: unknown; defaultModel: unknown; thinking: unknown }
      | undefined;
    config.onDidSectionChange((e) => {
      domains.push(e.domain);
      snapshotDuringFirstEvent ??= {
        providers: config.get(PROVIDERS_SECTION),
        models: config.get(MODELS_SECTION),
        defaultModel: config.get(DEFAULT_MODEL_SECTION),
        thinking: config.get(THINKING_SECTION),
      };
    });

    await config.replaceSections({
      [PROVIDERS_SECTION]: { acme: { type: 'openai', apiKey: 'sk-acme-2' } },
      [MODELS_SECTION]: { 'acme/m2': { provider: 'acme', model: 'm2', maxContextSize: 2000 } },
      [DEFAULT_MODEL_SECTION]: undefined,
      [THINKING_SECTION]: undefined,
    });

    expect(snapshotDuringFirstEvent).toEqual({
      providers: { acme: { type: 'openai', apiKey: 'sk-acme-2' } },
      models: { 'acme/m2': { provider: 'acme', model: 'm2', maxContextSize: 2000 } },
      defaultModel: undefined,
      thinking: {},
    });
    expect([...domains].toSorted()).toEqual(
      [PROVIDERS_SECTION, MODELS_SECTION, DEFAULT_MODEL_SECTION, THINKING_SECTION].toSorted(),
    );

    disposables.dispose();
  });

  it('supports the memory target without touching the persisted user layer', async () => {
    const { config, disposables, store } = await createSectionsConfig();
    const setSpy = vi.spyOn(store, 'set');

    await config.replaceSections(
      { [THINKING_SECTION]: { enabled: false, effort: 'low' } },
      ConfigTarget.Memory,
    );

    expect(setSpy).not.toHaveBeenCalled();
    expect(config.get<ThinkingConfig>(THINKING_SECTION)).toEqual({
      enabled: false,
      effort: 'low',
    });
    expect(config.inspect<ThinkingConfig>(THINKING_SECTION).userValue).toEqual({ enabled: true });

    disposables.dispose();
  });

  it('leaves the user layer untouched when a later domain fails validation', async () => {
    const { config, disposables, store } = await createSectionsConfig();
    const setSpy = vi.spyOn(store, 'set');

    await expect(
      config.replaceSections({
        [PROVIDERS_SECTION]: { acme: { type: 'openai', apiKey: 'sk-acme-2' } },
        [THINKING_SECTION]: { enabled: 'yes' },
      }),
    ).rejects.toThrow();

    expect(setSpy).not.toHaveBeenCalled();
    expect(config.inspect<Record<string, unknown>>(PROVIDERS_SECTION).userValue).toEqual({
      acme: { type: 'openai', apiKey: 'sk-acme' },
    });
    expect(config.get<Record<string, unknown>>(PROVIDERS_SECTION)).toEqual({
      acme: { type: 'openai', apiKey: 'sk-acme' },
    });
    expect(config.inspect<ThinkingConfig>(THINKING_SECTION).userValue).toEqual({ enabled: true });

    disposables.dispose();
  });
});

describe('ConfigService persistence guards', () => {
  async function createGuardedConfig(toml: string, env: NodeJS.ProcessEnv = {}) {
    const disposables = new DisposableStore();
    const ix = disposables.add(configContainer());
    const storage = new InMemoryStorageService();
    await storage.write('', 'config.toml', new TextEncoder().encode(toml));
    ix.stub(ILogService, stubLog());
    ix.stub(IBootstrapService, stubBootstrap('/tmp/kimi-cfg-guards', env));
    ix.stub(IFileSystemStorageService, storage);
    ix.set(IAtomicTomlDocumentStore, new SyncDescriptor(TomlAtomicDocumentStore));
    ix.set(IConfigRegistry, new SyncDescriptor(ConfigRegistry));
    ix.set(IConfigService, new SyncDescriptor(ConfigService));
    const config = ix.get(IConfigService);
    await config.ready;
    return { config, disposables, storage };
  }

  async function overwrite(storage: InMemoryStorageService, toml: string): Promise<void> {
    await storage.write('', 'config.toml', new TextEncoder().encode(toml));
  }

  async function stored(storage: InMemoryStorageService): Promise<string> {
    const bytes = await storage.read('', 'config.toml');
    return new TextDecoder().decode(bytes);
  }

  async function expectPersistBlocked(promise: Promise<unknown>): Promise<void> {
    const error = await promise.then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(isError2(error)).toBe(true);
    expect((error as Error2).code).toBe(ErrorCodes.CONFIG_PERSIST_BLOCKED);
  }

  it('refuses to persist when the initial load fails and keeps the file untouched', async () => {
    const broken = '[providers\nbroken';
    const { config, disposables, storage } = await createGuardedConfig(broken);

    expect(config.diagnostics().some((d) => d.severity === 'error')).toBe(true);
    expect(config.get(PROVIDERS_SECTION)).toEqual({});
    expect(config.get<CronConfig>(CRON_SECTION)).toEqual(DEFAULT_CRON_CONFIG);

    await expectPersistBlocked(config.set(THINKING_SECTION, { enabled: true }));
    await expectPersistBlocked(config.replace(THINKING_SECTION, { enabled: true }));
    await expectPersistBlocked(config.replaceSections({ [THINKING_SECTION]: { enabled: true } }));

    expect(await stored(storage)).toBe(broken);

    await config.set(THINKING_SECTION, { enabled: true }, ConfigTarget.Memory);
    expect(config.get<ThinkingConfig>(THINKING_SECTION)).toEqual({ enabled: true });

    disposables.dispose();
  });

  it('points at the line and column of a syntax error, on startup and after a failed save', async () => {
    const { config, disposables, storage } = await createGuardedConfig('[thinking]\nenabled = true\n\n[providers.acme]\ntype = openai\n');
    const syntaxErrors = () => config.diagnostics().filter((item) => item.severity === 'error').map((item) => item.message);
    const expected = (line: number, column: number) =>
      expect.stringMatching(new RegExp(`^Failed to parse .*config\\.toml: Invalid TOML document: .+ \\(line ${line}, column ${column}\\)$`));

    expect(syntaxErrors()).toEqual([expected(5, 8)]);

    await overwrite(storage, '[thinking]\nenabled = true\n');
    await config.reload();
    expect(syntaxErrors()).toEqual([]);

    await overwrite(storage, '[thinking]\nenabled = yes\n');
    await expectPersistBlocked(config.set(THINKING_SECTION, { enabled: false }));
    expect(syntaxErrors()).toEqual([expected(2, 11)]);

    disposables.dispose();
  });

  it('keeps last-known-good values when a reload hits a broken file, and recovers after the file is fixed', async () => {
    const { config, disposables, storage } = await createGuardedConfig(
      '[providers.acme]\ntype = "openai"\napi_key = "sk-acme"\n',
    );
    expect(config.get<Record<string, unknown>>(PROVIDERS_SECTION)).toEqual({
      acme: { type: 'openai', apiKey: 'sk-acme' },
    });

    await overwrite(storage, '= broken =');
    await config.reload();

    expect(config.get<Record<string, unknown>>(PROVIDERS_SECTION)).toEqual({
      acme: { type: 'openai', apiKey: 'sk-acme' },
    });
    await expectPersistBlocked(config.set(THINKING_SECTION, { enabled: true }));
    expect(await stored(storage)).toBe('= broken =');

    await overwrite(storage, '[providers.beta]\ntype = "openai"\napi_key = "sk-beta"\n');
    await config.reload();

    expect(config.get<Record<string, unknown>>(PROVIDERS_SECTION)).toEqual({
      beta: { type: 'openai', apiKey: 'sk-beta' },
    });
    await config.set(THINKING_SECTION, { enabled: true });
    expect(config.get<ThinkingConfig>(THINKING_SECTION)).toEqual({ enabled: true });

    await overwrite(storage, '[providers.beta]\ntype = "openai"\napi_key = 42\n');
    await config.reload();
    expect(config.get<Record<string, unknown>>(PROVIDERS_SECTION)).toEqual({
      beta: { type: 'openai', apiKey: 'sk-beta' },
    });
    expect(config.diagnostics()).toContainEqual(expect.objectContaining({
      domain: PROVIDERS_SECTION,
      severity: 'warning',
    }));

    await overwrite(storage, '[providers.gamma]\ntype = "openai"\napi_key = "sk-gamma"\n');
    await config.reload();
    expect(config.get<Record<string, unknown>>(PROVIDERS_SECTION)).toEqual({
      gamma: { type: 'openai', apiKey: 'sk-gamma' },
    });

    disposables.dispose();
  });

  it('merges external edits observed at persist time instead of clobbering them', async () => {
    const { config, disposables, storage } = await createGuardedConfig(
      'default_model = "acme/m1"\n\n[providers.acme]\ntype = "openai"\napi_key = "sk-acme"\n',
    );

    await overwrite(
      storage,
      'default_model = "acme/m1"\n\n[providers.acme]\ntype = "openai"\napi_key = "sk-acme-2"\n\n[providers.beta]\ntype = "openai"\napi_key = "sk-beta"\n',
    );

    const changed: string[] = [];
    config.onDidSectionChange((e) => changed.push(e.domain));
    await config.set(THINKING_SECTION, { enabled: true });

    const doc = await stored(storage);
    expect(doc).toContain('sk-acme-2');
    expect(doc).toContain('[providers.beta]');
    expect(doc).toContain('[thinking]');
    expect(config.get<Record<string, unknown>>(PROVIDERS_SECTION)).toEqual({
      acme: { type: 'openai', apiKey: 'sk-acme-2' },
      beta: { type: 'openai', apiKey: 'sk-beta' },
    });
    expect(config.get<ThinkingConfig>(THINKING_SECTION)).toEqual({ enabled: true });
    expect(changed).toContain(PROVIDERS_SECTION);
    expect(changed).toContain(THINKING_SECTION);

    disposables.dispose();
  });

  it('honors an external delete instead of resurrecting the in-memory copy', async () => {
    const { config, disposables, storage } = await createGuardedConfig(
      '[providers.acme]\ntype = "openai"\napi_key = "sk-acme"\n',
    );

    await storage.delete('', 'config.toml');
    await config.set(THINKING_SECTION, { enabled: true });

    const doc = await stored(storage);
    expect(doc).toContain('[thinking]');
    expect(doc).not.toContain('[providers.acme]');
    expect(config.inspect(PROVIDERS_SECTION).userValue).toBeUndefined();

    disposables.dispose();
  });

  it('rebases a set() merge onto external edits of the same section', async () => {
    const { config, disposables, storage } = await createGuardedConfig(
      '[providers.acme]\ntype = "openai"\napi_key = "sk-acme"\n',
    );

    await overwrite(
      storage,
      '[providers.acme]\ntype = "openai"\napi_key = "sk-acme"\n\n[providers.beta]\ntype = "openai"\napi_key = "sk-beta"\n',
    );
    await config.set(PROVIDERS_SECTION, { gamma: { type: 'openai', apiKey: 'sk-gamma' } });

    const doc = await stored(storage);
    expect(doc).toContain('[providers.beta]');
    expect(doc).toContain('[providers.gamma]');
    expect(config.get<Record<string, unknown>>(PROVIDERS_SECTION)).toEqual({
      acme: { type: 'openai', apiKey: 'sk-acme' },
      beta: { type: 'openai', apiKey: 'sk-beta' },
      gamma: { type: 'openai', apiKey: 'sk-gamma' },
    });

    disposables.dispose();
  });

  it('restores env-masked values from the freshly re-read file instead of the stale snapshot', async () => {
    const { config, disposables, storage } = await createGuardedConfig(
      'default_model = "acme/m1"\n\n[providers.acme]\ntype = "openai"\napi_key = "sk-acme"\n\n[models."acme/m1"]\nprovider = "acme"\nmodel = "m1"\n',
      { KIMI_MODEL_NAME: 'env-model' },
    );
    expect(config.get(DEFAULT_MODEL_SECTION)).toBe('__kimi_env_model__');

    await overwrite(
      storage,
      'default_model = "acme/m2"\n\n[providers.acme]\ntype = "openai"\napi_key = "sk-acme"\n\n[models."acme/m2"]\nprovider = "acme"\nmodel = "m2"\n',
    );
    await config.replace(DEFAULT_MODEL_SECTION, config.get(DEFAULT_MODEL_SECTION));

    const doc = await stored(storage);
    expect(doc).toContain('default_model = "acme/m2"');
    expect(doc).not.toContain('default_model = "acme/m1"');

    disposables.dispose();
  });

  it('keeps the in-memory snapshots untouched when a write fails validation', async () => {
    const { config, disposables, storage } = await createGuardedConfig(
      '[thinking]\nenabled = true\n',
    );

    await overwrite(storage, '[thinking]\nenabled = false\n');
    await expect(config.set(THINKING_SECTION, { enabled: 'yes' })).rejects.toThrow();

    expect(config.inspect(THINKING_SECTION).userValue).toEqual({ enabled: true });
    expect(await stored(storage)).toBe('[thinking]\nenabled = false\n');

    disposables.dispose();
  });

  it('refuses to save over a file that broke after startup, reports it, and saves again once it is fixed and reloaded', async () => {
    const { config, disposables, storage } = await createGuardedConfig('[thinking]\nenabled = true\n');
    const announced: string[] = [];
    disposables.add(config.onDidChangeDiagnostics(() => announced.push('changed')));
    const broken = '[thinking]\nenabled = \n';
    await overwrite(storage, broken);

    await expect(config.set(THINKING_SECTION, { enabled: false })).rejects.toMatchObject({
      code: ErrorCodes.CONFIG_PERSIST_BLOCKED,
      message: expect.stringMatching(/config\.toml could not be read; fix the file and reload before writing\.$/),
    });

    expect(await stored(storage)).toBe(broken);
    expect(config.get<ThinkingConfig>(THINKING_SECTION)).toEqual({ enabled: true });
    expect(announced).toEqual(['changed']);
    expect(config.diagnostics()).toEqual([
      { severity: 'error', message: expect.stringContaining('config.toml') },
    ]);
    await overwrite(storage, '[thinking]\nenabled = true\n');
    await expectPersistBlocked(config.set(THINKING_SECTION, { enabled: false }));

    await config.reload();
    await config.set(THINKING_SECTION, { enabled: false });
    expect(await stored(storage)).toBe('[thinking]\nenabled = false\n');
    expect(config.diagnostics()).toEqual([]);

    disposables.dispose();
  });
});
