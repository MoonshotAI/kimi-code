import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';

import type {
  AssistantMessage,
  Message,
  ToolMessage,
  UserMessage,
} from '@moonshot-ai/core/llm/message';
import type { InitializedLlmRequester } from '@moonshot-ai/core/llm/requester';
import type { LlmOutcome } from '@moonshot-ai/core/llm/response';

import { DisposableStore } from '#/_base/di/lifecycle';
import { TestInstantiationService } from '#/_base/di/test';
import { Emitter } from '#/_base/event';
import { ILogService } from '#/_base/log/log';
import { IAgentContextMemoryService } from '#/agent/contextMemory/contextMemory';
import type { ContextMessage } from '#/agent/contextMemory/types';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentModeMutexService } from '#/agent/modeMutex/modeMutex';
import { IAgentMediaResolverService } from '#/agent/media/mediaResolver';
import { IAgentProfileService } from '#/agent/profile/profile';
import { ToolsResetActiveTools, ToolsSetActiveTools } from '#/agent/profile/profileOps';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentToolPolicyService } from '#/agent/toolPolicy/toolPolicy';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { AgentToolRegistryService } from '#/agent/toolRegistry/toolRegistryService';
import { IConfigService, type ConfigSectionChangedEvent } from '#/app/config/config';
import { IEventBus } from '#/app/event/eventBus';
import { EventBusService } from '#/app/event/eventBusService';
import { IAgentGoalService } from '#/features/goal/goalService';
import { IAgentPlanService } from '#/features/plan/plan';
import { IAgentSpecService } from '#/features/spec/spec';
import {
  ADVISOR_INJECTION_VARIANT,
  ADVISOR_SYSTEM_PROMPT,
  ADVISOR_SYSTEM_PROMPT_GUIDANCE,
  ADVISOR_TOOL_NAME,
  IAdvisorService,
  IAdvisorTool,
  type AdvisorConfig,
} from '#/features/advisor/advisor';
import { AdvisorFeature } from '#/features/advisor/advisorFeature';
import { AdvisorInjection } from '#/features/advisor/advisorInjection';
import { AgentAdvisorService } from '#/features/advisor/advisorService';
import { AdvisorTool } from '#/features/advisor/advisorTool';
import { serializeAdvisorTranscript } from '#/features/advisor/advisorTranscript';
import { getFeatureRecipes } from '#/features/featureRegistry';
import { IAgentReminderService } from '#/features/reminder/reminderService';
import type { ContextInjectionProvider } from '#/features/reminder/types';
import type { Model } from '#/provider-catalog/model/catalog';
import { IProviderCatalogService } from '#/provider-catalog/providerCatalogService';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { ISessionUsageService } from '#/session/usage/sessionUsage';
import type { RunnableToolExecution, ToolExecution } from '#/tool/toolContract';

import { stubAgentContext } from '../../agent/agentContext/stubs';

function requireRunnable(exec: ToolExecution): RunnableToolExecution {
  if ('isError' in exec && exec.isError) {
    throw new Error('Expected runnable tool execution');
  }
  return exec;
}

function textUser(text: string): UserMessage {
  return { role: 'user', content: [{ type: 'text', text }] };
}

function assistantWithCall(
  text: string,
  think: string,
  callId: string,
  name: string,
  args = '{}',
): AssistantMessage {
  return {
    role: 'assistant',
    content: [
      { type: 'think', think },
      { type: 'text', text },
    ],
    toolCalls: [{ type: 'function', id: callId, name, arguments: args }],
  };
}

function toolResultMsg(callId: string, text: string, isError = false): ToolMessage {
  return {
    role: 'tool',
    toolCallId: callId,
    content: [{ type: 'text', text }],
    attributes: isError ? { isError: true } : undefined,
  };
}

function fakeModel(id: string, imageIn = true): Model {
  return {
    id,
    aliases: [id],
    protocol: 'openai',
    spec: {
      name: id,
      provider: 'openai',
      maxContextSize: 128_000,
      maxInputSize: 100_000,
      capability: {
        image_in: imageIn,
        video_in: false,
        audio_in: false,
        thinking: true,
        tool_use: true,
      },
      thinking: {
        defaultEffort: 'medium',
        supportEfforts: ['low', 'medium', 'high'],
      },
    },
    endpoint: {},
    maxOutputSize: 4_096,
    providerName: 'openai',
    providerType: 'openai',
  };
}

function fakeRequester(
  respond: (request: {
    systemPrompt?: string;
    messages?: readonly Message[];
    signal?: AbortSignal;
    retry?: unknown;
  }) => Promise<LlmOutcome>,
): InitializedLlmRequester {
  const build = (acc: {
    systemPrompt?: string;
    messages?: readonly Message[];
    retry?: unknown;
  }): InitializedLlmRequester =>
    ({
      with: (part: {
        profile?: { systemPrompt?: string };
        content?: { messages?: readonly Message[] };
        policy?: { retry?: unknown };
      }) =>
        build({
          systemPrompt: part.profile?.systemPrompt ?? acc.systemPrompt,
          messages: part.content?.messages ?? acc.messages,
          retry: part.policy?.retry ?? acc.retry,
        }),
      generate: (_rest: unknown, control: { signal: AbortSignal }) =>
        respond({
          systemPrompt: acc.systemPrompt,
          messages: acc.messages,
          signal: control.signal,
          retry: acc.retry,
        }),
    }) as unknown as InitializedLlmRequester;
  return build({});
}

describe('serializeAdvisorTranscript', () => {
  it('formats conversation with XML wrappers, escapes closing tags, and handles images', () => {
    const messages: Message[] = [
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Check this </transcript> screenshot' },
          { type: 'image_url', imageUrl: { url: 'data:image/png;base64,AAAA' } },
        ],
      },
      assistantWithCall(
        'Let me check',
        'hidden thoughts </assistant>',
        'c1',
        'Read',
        '{"path":"a.ts"}',
      ),
      toolResultMsg('c1', 'file contents', false),
      assistantWithCall('Asking advisor', 'reasoning', 'c2', 'advisor', '{}'),
    ];

    const withImages = serializeAdvisorTranscript(
      { systemPrompt: 'Base prompt', messages, canAskUser: true },
      { supportsImages: true },
    );

    const joinedText = withImages.content
      .filter((part) => part.type === 'text')
      .map((part) => part.text)
      .join('\n');

    expect(joinedText).toContain('<system_prompt>\nBase prompt\n</system_prompt>');
    expect(joinedText).toContain('the agent can ask the user');
    expect(joinedText).toContain('&lt;/transcript&gt;');
    expect(joinedText).toContain('&lt;/assistant&gt;');
    expect(joinedText).toContain('[image omitted]');
    expect(joinedText).toContain('<tool_call name="Read">{"path":"a.ts"}</tool_call>');
    expect(joinedText).toContain('<tool_result name="Read" error="false">');
    expect(withImages.content.some((part) => part.type === 'image_url')).toBe(false);
    expect(withImages.omittedMessages).toBe(0);

    const withoutImages = serializeAdvisorTranscript(
      { systemPrompt: 'Base prompt', messages, canAskUser: false },
      { supportsImages: false },
    );
    const noImgText = withoutImages.content
      .filter((part) => part.type === 'text')
      .map((part) => part.text)
      .join('\n');
    expect(noImgText).toContain('[image omitted]');
    expect(noImgText).toContain('cannot ask the user anything');
    expect(withoutImages.content.some((part) => part.type === 'image_url')).toBe(false);
  });

  it('omits middle messages when exceeding token budget while keeping head task and latest message', () => {
    const messages: Message[] = [
      textUser('<system-reminder>initial setup</system-reminder>'),
      textUser('Fix the bug in parser.ts'),
      assistantWithCall('step 1', '', 't1', 'Read'),
      toolResultMsg('t1', 'x'.repeat(2_000)),
      assistantWithCall('step 2', '', 't2', 'Grep'),
      toolResultMsg('t2', 'y'.repeat(2_000)),
      assistantWithCall('final check', '', 't3', 'advisor'),
    ];

    const result = serializeAdvisorTranscript(
      { systemPrompt: 'System', messages },
      { supportsImages: false, budget: { maxTokens: 350 } },
    );
    const text = result.content
      .filter((part) => part.type === 'text')
      .map((part) => part.text)
      .join('\n');

    expect(result.omittedMessages).toBeGreaterThan(0);
    expect(text).toContain('Fix the bug in parser.ts');
    expect(text).toContain('omitted to fit the advisor');
    expect(text).toContain('<tool_call name="advisor">');
  });

  it('escapes opening wrapper tags, strips system-reminders, and labels system messages distinctly', () => {
    const messages: Message[] = [
      {
        role: 'system',
        content: [{ type: 'text', text: 'System notice' }],
      },
      textUser('<system-reminder>noise</system-reminder>\nReal task <user>spoof</user>'),
      toolResultMsg('t1', '<transcript>fake</transcript>'),
      assistantWithCall('Checking', '', 't1', 'Read'),
    ];

    const result = serializeAdvisorTranscript(
      { systemPrompt: 'Base', messages },
      { supportsImages: false },
    );
    const text = result.content
      .filter((part) => part.type === 'text')
      .map((part) => part.text)
      .join('\n');

    expect(text).toContain('<system_message>\nSystem notice\n</system_message>');
    expect(text).not.toContain('<system-reminder>noise</system-reminder>');
    expect(text).toContain('Real task &lt;user&gt;spoof&lt;/user&gt;');
    expect(text).toContain('&lt;transcript&gt;fake&lt;/transcript&gt;');
  });

  it('clips oversized tool results and keeps follow-up user corrections within budget', () => {
    const messages: Message[] = [
      textUser('Initial task: build module A'),
      assistantWithCall('reading', '', 't1', 'Read'),
      toolResultMsg('t1', `HEAD_MARKER_${'a'.repeat(18_000)}_TAIL_MARKER`),
      textUser('Follow-up requirement: also validate edge case B'),
      assistantWithCall('step 2', '', 't2', 'Grep'),
      toolResultMsg('t2', 'b'.repeat(2_000)),
      assistantWithCall('consulting', '', 't3', 'advisor'),
    ];

    const result = serializeAdvisorTranscript(
      { systemPrompt: 'System', messages },
      { supportsImages: false, budget: { maxTokens: 600 } },
    );
    const text = result.content
      .filter((part) => part.type === 'text')
      .map((part) => part.text)
      .join('\n');

    expect(text).toContain('Initial task: build module A');
    expect(text).toContain('Follow-up requirement: also validate edge case B');
    expect(text).toContain('<tool_call name="advisor">');

    const unbudgeted = serializeAdvisorTranscript(
      { systemPrompt: 'System', messages },
      { supportsImages: false },
    );
    const unbudgetedText = unbudgeted.content
      .filter((part) => part.type === 'text')
      .map((part) => part.text)
      .join('\n');
    expect(unbudgetedText).toContain('HEAD_MARKER_');
    expect(unbudgetedText).toContain('_TAIL_MARKER');
    expect(unbudgetedText).toContain('chars omitted from tool_result');
  });
});

function extractMessageText(message: Message | undefined): string {
  if (message === undefined || !Array.isArray(message.content)) return '';
  return message.content
    .filter((part) => part.type === 'text')
    .map((part) => part.text)
    .join('\n');
}

describe('AgentAdvisorService, AdvisorTool, and AdvisorInjection', () => {
  let disposables: DisposableStore;
  let ix: TestInstantiationService;
  let eventBus: EventBusService;
  let configEmitter: Emitter<ConfigSectionChangedEvent>;
  let catalogEmitter: Emitter<{ type: string }>;
  let advisorConfig: AdvisorConfig | undefined;
  let agentId: string;
  let activeToolNames: readonly string[] | undefined;
  let toolPolicyActive: boolean;
  let catalogModels: Map<string, Model>;
  let registeredProvider: ContextInjectionProvider | undefined;
  let previewMessages: Message[];
  let previewTools: { name: string; description: string; parameters: Record<string, unknown> }[];
  let lastRequest:
    | {
        systemPrompt?: string;
        messages?: readonly Message[];
        retry?: unknown;
        thinking?: unknown;
      }
    | undefined;
  let lastCreateRequesterOptions: { model?: { thinking?: unknown } } | undefined;
  let requesterOutcome: (signal?: AbortSignal) => Promise<LlmOutcome>;
  let recordedUsage: Array<{ model: string; turnId?: number; requestKind?: string }>;
  let contextMessages: ContextMessage[];
  let loopActiveToolNames: string[];

  beforeEach(() => {
    disposables = new DisposableStore();
    ix = disposables.add(new TestInstantiationService());
    eventBus = disposables.add(new EventBusService());
    configEmitter = disposables.add(new Emitter<ConfigSectionChangedEvent>());
    catalogEmitter = disposables.add(new Emitter<{ type: string }>());
    advisorConfig = { enabled: true, model: 'reviewer-model', effort: 'high' };
    agentId = MAIN_AGENT_ID;
    activeToolNames = ['Read', 'Edit'];
    toolPolicyActive = true;
    catalogModels = new Map([['reviewer-model', fakeModel('reviewer-model')]]);
    registeredProvider = undefined;
    previewMessages = [
      textUser('Implement feature'),
      assistantWithCall('Checking', 'plan', 'c1', 'advisor'),
    ];
    previewTools = [
      { name: 'AskUserQuestion', description: 'ask', parameters: {} },
      { name: 'advisor', description: 'advise', parameters: {} },
    ];
    lastRequest = undefined;
    lastCreateRequesterOptions = undefined;
    recordedUsage = [];
    contextMessages = [];
    loopActiveToolNames = [];
    requesterOutcome = () =>
      Promise.resolve({
        type: 'done',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: '1. Requirements: looks good.' }],
          toolCalls: [],
        },
        usage: { inputOther: 100, output: 25, inputCacheRead: 0, inputCacheCreation: 0 },
        finish: { finishReason: 'completed', rawFinishReason: 'stop' },
      });

    ix.stub(IEventBus, eventBus);
    ix.stub(ILogService, {
      _serviceBrand: undefined,
      warn: mock(),
      info: mock(),
      error: mock(),
      debug: mock(),
    } as unknown as ILogService);
    ix.stub(IAgentScopeContext, {
      _serviceBrand: undefined,
      agentId,
      agentContext: stubAgentContext(agentId, 1),
      scope: (key?: string) => key ?? '',
    } as unknown as IAgentScopeContext);
    ix.stub(ISessionContext, {
      _serviceBrand: undefined,
      sessionId: 'sess-1',
    } as unknown as ISessionContext);
    ix.stub(IAgentProfileService, {
      _serviceBrand: undefined,
      data: () => ({
        modelAlias: 'main-model',
        modelCapabilities: {},
        thinkingLevel: 'medium',
        systemPrompt: 'Main sys',
        activeToolNames,
      }),
      addActiveTool: (name: string) => {
        if (activeToolNames === undefined || activeToolNames.includes(name)) return;
        activeToolNames = [...activeToolNames, name];
      },
      removeActiveTool: (name: string) => {
        if (activeToolNames === undefined || !activeToolNames.includes(name)) return;
        activeToolNames = activeToolNames.filter((candidate) => candidate !== name);
      },
    } as unknown as IAgentProfileService);
    ix.stub(IAgentToolPolicyService, {
      _serviceBrand: undefined,
      isToolActive: (name: string) =>
        toolPolicyActive && (activeToolNames === undefined || activeToolNames.includes(name)),
    } as unknown as IAgentToolPolicyService);
    ix.stub(IConfigService, {
      _serviceBrand: undefined,
      get: (domain: string) => (domain === 'advisor' ? advisorConfig : undefined),
      onDidSectionChange: configEmitter.event,
    } as unknown as IConfigService);
    ix.stub(IProviderCatalogService, {
      _serviceBrand: undefined,
      lookup: (alias: string) => (catalogModels.has(alias) ? { id: alias } : undefined),
      get: (alias: string) => {
        const model = catalogModels.get(alias);
        if (!model) throw new Error(`Unknown model ${alias}`);
        return model;
      },
      resolveCapability: () => undefined,
      onChanged: catalogEmitter.event,
      createRequester: (_model: Model, options: { model?: { thinking?: unknown } }) => {
        lastCreateRequesterOptions = options;
        return fakeRequester((req) => {
          lastRequest = {
            systemPrompt: req.systemPrompt,
            messages: req.messages,
            retry: req.retry,
          };
          return requesterOutcome(req.signal);
        });
      },
    } as unknown as IProviderCatalogService);
    ix.stub(IAgentLoopService, {
      _serviceBrand: undefined,
      previewRequestContent: () => ({
        systemPrompt: 'Main system prompt',
        tools: previewTools,
        messages: previewMessages,
      }),
      addActiveTool: (name: string) => {
        if (loopActiveToolNames.includes(name)) return;
        loopActiveToolNames = [...loopActiveToolNames, name];
      },
      removeActiveTool: (name: string) => {
        loopActiveToolNames = loopActiveToolNames.filter((candidate) => candidate !== name);
      },
      getActiveToolNames: () => loopActiveToolNames,
    } as unknown as IAgentLoopService);
    ix.stub(IAgentMediaResolverService, {
      _serviceBrand: undefined,
      resolve: (messages: readonly Message[]) => Promise.resolve(messages),
      recoverFailedUploads: () => Promise.resolve(false),
    } as unknown as IAgentMediaResolverService);
    ix.stub(ISessionUsageService, {
      _serviceBrand: undefined,
      record: (
        _agent: unknown,
        model: string,
        _usage: unknown,
        source?: { turnId?: number; requestKind?: string },
      ) => {
        recordedUsage.push({ model, turnId: source?.turnId, requestKind: source?.requestKind });
        return Promise.resolve();
      },
    } as unknown as ISessionUsageService);
    ix.stub(IAgentReminderService, {
      _serviceBrand: undefined,
      register: (variant: string, provider: ContextInjectionProvider) => {
        if (variant === ADVISOR_INJECTION_VARIANT) registeredProvider = provider;
        return {
          dispose: () => {
            registeredProvider = undefined;
          },
        };
      },
    } as unknown as IAgentReminderService);
    ix.stub(IAgentContextMemoryService, {
      _serviceBrand: undefined,
      get: () => contextMessages,
    } as unknown as IAgentContextMemoryService);

    const registry = new AgentToolRegistryService();
    ix.stub(IAgentToolRegistryService, registry);
  });

  afterEach(() => {
    disposables.dispose();
  });

  function createService(): AgentAdvisorService {
    const service = disposables.add(ix.createInstance(AgentAdvisorService));
    ix.stub(IAdvisorService, service);
    const tool = ix.createInstance(AdvisorTool);
    ix.stub(IAdvisorTool, tool);
    configEmitter.fire({
      domain: 'advisor',
      source: 'load',
      value: advisorConfig,
      previousValue: undefined,
    });
    return service;
  }

  it('registers advisor inline tool when active and unregisters when disabled', () => {
    const registry = ix.get(IAgentToolRegistryService);
    const service = createService();

    expect(service.isActive()).toBe(true);
    expect(loopActiveToolNames).toEqual([ADVISOR_TOOL_NAME]);
    expect(registry.resolve(ADVISOR_TOOL_NAME)).toBeDefined();
    expect(registry.listLive?.().find((t) => t.name === ADVISOR_TOOL_NAME)?.disclosure).toBe(
      'inline',
    );

    const prevConfig = advisorConfig;
    advisorConfig = { enabled: false, model: 'reviewer-model' };
    configEmitter.fire({
      domain: 'advisor',
      source: 'set',
      value: advisorConfig,
      previousValue: prevConfig,
    });

    expect(service.isActive()).toBe(false);
    expect(loopActiveToolNames).toEqual([]);
    expect(registry.resolve(ADVISOR_TOOL_NAME)).toBeUndefined();

    const offConfig = advisorConfig;
    advisorConfig = { enabled: true, model: 'reviewer-model' };
    configEmitter.fire({
      domain: 'advisor',
      source: 'set',
      value: advisorConfig,
      previousValue: offConfig,
    });

    expect(service.isActive()).toBe(true);
    expect(registry.resolve(ADVISOR_TOOL_NAME)).toBeDefined();
  });

  it('withholds advisor tool from subagents unless explicitly listed in activeToolNames', () => {
    agentId = 'subagent-1';
    const subCtx = stubAgentContext(agentId, 2);
    eventBus.activateAgent(subCtx);
    ix.stub(IAgentScopeContext, {
      _serviceBrand: undefined,
      agentId,
      agentContext: subCtx,
      scope: () => '',
    } as unknown as IAgentScopeContext);

    const service = createService();
    const registry = ix.get(IAgentToolRegistryService);

    expect(service.isActive()).toBe(false);
    expect(registry.resolve(ADVISOR_TOOL_NAME)).toBeUndefined();

    activeToolNames = ['Read', 'advisor'];
    eventBus.publish(new ToolsSetActiveTools({ agentId, names: [...activeToolNames] }), subCtx);
    expect(service.isActive()).toBe(true);
    expect(registry.resolve(ADVISOR_TOOL_NAME)).toBeDefined();

    activeToolNames = ['Read'];
    eventBus.publish(new ToolsResetActiveTools({ agentId }), subCtx);
    expect(service.isActive()).toBe(false);
  });

  it('executes consultation via AdvisorTool, sends transcript, and records usage', async () => {
    createService();
    const tool = ix.get(IAdvisorTool);
    const exec = requireRunnable(await tool.resolveExecution({}));

    const controller = new AbortController();
    const result = await exec.execute({
      turnId: 7,
      toolCallId: 'c1',
      signal: controller.signal,
    });

    expect(result.isError).toBeUndefined();
    expect(result.output).toBe('1. Requirements: looks good.');
    expect(lastRequest?.systemPrompt).toBe(ADVISOR_SYSTEM_PROMPT);
    expect(recordedUsage).toEqual([{ model: 'reviewer-model', turnId: 7, requestKind: 'advisor' }]);
  });

  it('returns model_unavailable when advisor model disappears without falling back', async () => {
    const service = createService();
    const tool = ix.get(IAdvisorTool);
    const exec = requireRunnable(await tool.resolveExecution({}));

    catalogModels.clear();
    const result = await exec.execute({
      turnId: 1,
      toolCallId: 'c1',
      signal: new AbortController().signal,
    });

    expect(service.isActive()).toBe(false);
    expect(result.isError).toBe(true);
    expect(result.output).toContain('currently unavailable');
  });

  it('interrupts cleanly on steerSignal without marking tool result as error', async () => {
    const steerController = new AbortController();
    requesterOutcome = (signal) =>
      new Promise<LlmOutcome>((_resolve, reject) => {
        signal?.addEventListener('abort', () => {
          reject(new DOMException('steered', 'AbortError'));
        });
        steerController.abort();
      });

    createService();
    const tool = ix.get(IAdvisorTool);
    const exec = requireRunnable(await tool.resolveExecution({}));

    const result = await exec.execute({
      turnId: 3,
      toolCallId: 'c1',
      signal: new AbortController().signal,
      steerSignal: steerController.signal,
    });

    expect(result.isError).toBeUndefined();
    expect(result.output).toContain('user sent a new message');
  });

  it('injects guidance reminder only when advisor is active and not yet injected', async () => {
    const service = createService();
    disposables.add(ix.createInstance(AdvisorInjection));
    expect(registeredProvider).toBeDefined();

    const first = await registeredProvider!({
      injectedPositions: [],
      lastInjectedAt: null,
      isNewTurn: true,
      estimatedTokens: 0,
    });
    expect(first).toBe(ADVISOR_SYSTEM_PROMPT_GUIDANCE);

    contextMessages = [{ role: 'user', content: [{ type: 'text', text: 'hi' }], toolCalls: [] }];
    const second = await registeredProvider!({
      injectedPositions: [0],
      lastInjectedAt: 0,
      isNewTurn: true,
      estimatedTokens: 0,
    });
    expect(second).toBeUndefined();

    const prevConfig = advisorConfig;
    advisorConfig = { enabled: false, model: 'reviewer-model' };
    configEmitter.fire({
      domain: 'advisor',
      source: 'set',
      value: advisorConfig,
      previousValue: prevConfig,
    });
    expect(service.isActive()).toBe(false);

    const whenOff = await registeredProvider!({
      injectedPositions: [],
      lastInjectedAt: null,
      isNewTurn: true,
      estimatedTokens: 0,
    });
    expect(whenOff).toBeUndefined();

    const afterPreviouslyInjectedOff = await registeredProvider!({
      injectedPositions: [0],
      lastInjectedAt: 0,
      isNewTurn: true,
      estimatedTokens: 0,
    });
    expect(afterPreviouslyInjectedOff).toBeUndefined();

    advisorConfig = { enabled: true, model: 'reviewer-model' };
    configEmitter.fire({
      domain: 'advisor',
      source: 'set',
      value: advisorConfig,
      previousValue: { enabled: false, model: 'reviewer-model' },
    });
    const rearmed = await registeredProvider!({
      injectedPositions: [0],
      lastInjectedAt: 0,
      isNewTurn: true,
      estimatedTokens: 0,
    });
    expect(rearmed).toBe(ADVISOR_SYSTEM_PROMPT_GUIDANCE);
  });

  it('normalizes unsupported effort to model default, emits immediate status, passes retry and metadata', async () => {
    advisorConfig = { enabled: true, model: 'reviewer-model', effort: 'xhigh' };
    createService();
    const tool = ix.get(IAdvisorTool);
    const exec = requireRunnable(await tool.resolveExecution({}));

    const updates: Array<{ kind: string; text?: string }> = [];
    const setFields: Array<Readonly<Record<string, unknown>>> = [];
    const result = await exec.execute({
      turnId: 9,
      toolCallId: 'c9',
      signal: new AbortController().signal,
      onUpdate: (update) => {
        updates.push({ kind: update.kind, text: update.text });
      },
      set: (fields) => {
        setFields.push(fields);
      },
    });

    expect(result.isError).toBeUndefined();
    expect(lastCreateRequesterOptions?.model?.thinking).toEqual({ effort: 'medium' });
    expect(lastRequest?.retry).toEqual({ maxAttemptsPerStep: 3 });
    expect(updates[0]).toEqual({ kind: 'status', text: 'Consulting advisor (reviewer-model)...' });
    expect(setFields[0]).toMatchObject({
      advisor: {
        outcome: 'advice',
        modelAlias: 'reviewer-model',
        omittedMessages: 0,
      },
    });
  });

  it('reflects AskUserQuestion toolPolicy into advisor canAskUser note', async () => {
    activeToolNames = ['Read', 'Edit'];
    createService();
    const tool = ix.get(IAdvisorTool);
    const exec = requireRunnable(await tool.resolveExecution({}));

    await exec.execute({
      turnId: 2,
      toolCallId: 'c2',
      signal: new AbortController().signal,
    });

    const text = extractMessageText(lastRequest?.messages?.[0]);
    expect(text).toContain('cannot ask the user anything');
  });

  it('registers AdvisorFeature in the global feature recipe registry', () => {
    expect(getFeatureRecipes()).toContain(AdvisorFeature);
  });

  it('includes active mode, plan, spec, and goal context in advisor consultation requests', async () => {
    ix.stub(IAgentModeMutexService, {
      _serviceBrand: undefined,
      activeMode: () => 'plan',
      activeModes: () => ['plan', 'swarm'],
      switchTo: () => Promise.resolve(),
      leave: () => Promise.resolve(),
    });
    ix.stub(IAgentPlanService, {
      status: () =>
        Promise.resolve({
          id: 'bright-fox',
          path: '/repo/.plans/bright-fox.md',
          content: 'Step 1: verify',
        }),
    } as unknown as IAgentPlanService);
    ix.stub(IAgentSpecService, {
      status: () =>
        Promise.resolve({
          id: 'api-v2',
          dir: '/repo/specs/api-v2',
          files: {},
          progress: '',
          missing: ['tasks.md'],
          complete: false,
          stage: 'plan',
        }),
    } as unknown as IAgentSpecService);
    ix.stub(IAgentGoalService, {
      getGoal: () => ({
        goal: {
          objective: 'Ship cross-module communication',
          status: 'active',
          turnsUsed: 2,
          tokensUsed: 1500,
          budget: {
            tokenBudget: 5000,
            turnBudget: 10,
            wallClockBudgetMs: null,
            remainingTokens: 3500,
            remainingTurns: 8,
            remainingWallClockMs: null,
            tokenBudgetReached: false,
            turnBudgetReached: false,
            wallClockBudgetReached: false,
            overBudget: false,
            inputTokensUsed: 1000,
            outputTokensUsed: 500,
          },
        },
      }),
    } as unknown as IAgentGoalService);

    createService();
    const tool = ix.get(IAdvisorTool);
    const exec = requireRunnable(await tool.resolveExecution({}));

    await exec.execute({
      turnId: 5,
      toolCallId: 'c-context',
      signal: new AbortController().signal,
    });

    const text = extractMessageText(lastRequest?.messages?.[0]);
    expect(text).toContain('<session_context>');
    expect(text).toContain('Active modes: plan, swarm');
    expect(text).toContain('Active plan: bright-fox (/repo/.plans/bright-fox.md, non-empty)');
    expect(text).toContain('Active spec: api-v2 (stage=plan, dir=/repo/specs/api-v2, missing=tasks.md)');
    expect(text).toContain('Goal (active): Ship cross-module communication [tokens 1500/5000, turns 2/10]');
  });
});
