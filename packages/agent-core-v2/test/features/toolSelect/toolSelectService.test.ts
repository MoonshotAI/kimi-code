import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { produce } from 'immer';

import { DisposableStore, toDisposable, type IDisposable } from '#/_base/di/lifecycle';
import { createServices, type ServiceRegistration, type TestInstantiationService } from '#/_base/di/test';
import { createLoopHookRegistry } from '@moonshot-ai/core/hook/loop/registry';
import { runStepStarting } from '@moonshot-ai/core/hook/loop/run';
import type { HookImplementerRegistration, HookRegistration } from '@moonshot-ai/core/hook/registry';
import type { LoopHooks } from '@moonshot-ai/core/loop/contract/hook';
import { PromptSubmitHookSlot } from '#/agent/loop/promptSubmitHooks';
import { IEventBus } from '#/app/event/eventBus';
import type { Event2, Event2Class } from '#/app/event/event2';
import type { LlmRequest, ModelCapability } from '@moonshot-ai/core/llm/request';
import { fromLlmModelSpec, type ModelCapability as LegacyModelCapability } from '#/features/providerCatalog/catalog/capability';
import type { Message, ToolCall, ToolDescription as Tool } from '@moonshot-ai/core/llm/message';
import { IAgentMcpService } from '#/agent/mcp/mcp';
import { ContextSpliced } from '#/agent/contextMemory/contextEvents';
import type { ContextMessage } from '#/agent/contextMemory/types';
import { contextFromHistoryEntry, historyEntryFromContext } from '#/agent/loop/history';
import { AgentSpaceImpl } from '#/agent/agentContext/agentSpace';
import { IAgentReminderService } from '#/features/reminder/reminderService';
import { createReminderHarness } from '../../features/reminder/stubs';
import {
  IAgentLoopService,
  type LoopRequestContent,
  type LoopSnapshot,
  type LoopStepTool,
  type Turn,
} from '#/agent/loop/loop';
import { createToolSelectResolver } from '#/features/toolSelect/toolSelectPolicy';
import { toActiveToolDescriptions } from '#/agent/toolActivation/toolActivationService';
import { createPolicyRegistry } from '@moonshot-ai/core/llm/policy/registry';
import { CoreLoopEvent } from '#/agent/loop/coreLoopEvent';
import { StubEffectiveProfileReader, stubToolExecutor, stubWire } from '../../agent/loop/stubs';
import { IAgentStateService } from '#/agent/state/agentState';
import { IAgentToolPolicyService } from '#/agent/toolPolicy/toolPolicy';
import { IAgentScopeContext, makeAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import type {
  ExecutableTool,
  ToolDisclosure,
  ToolExecution,
} from '#/tool/toolContract';
import { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import { executeLegacyTool, type LegacyExecutionResult } from '../../agent/toolExecutor/execute';
import { AgentToolExecutorService } from '#/agent/toolExecutor/toolExecutorService';
import { IAgentToolResultPipelineService } from '#/agent/toolExecutor/toolResultPipeline';
import { AgentToolResultPipelineService } from '#/agent/toolExecutor/toolResultPipelineService';
import { IAgentToolDedupeService } from '#/agent/toolDedupe/toolDedupe';
import { IAgentExternalHooksService } from '#/features/externalHooks/agent/agentExternalHooks';
import { IAgentTaskOutputService } from '#/agent/task/taskOutput';
import { memoryOutputStore } from '#/tool/executor';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { AgentToolRegistryService } from '#/agent/toolRegistry/toolRegistryService';
import { DYNAMIC_TOOL_SCHEMA_VARIANT, LOADABLE_TOOLS_VARIANT } from '#/features/toolSelect/dynamicTools';
import {
  IAgentToolSelectService,
  SELECT_TOOLS_TOOL_NAME,
  type ToolSelectAnnouncement,
} from '#/features/toolSelect/toolSelect';
import { IAgentToolSelectAnnouncementsService } from '#/features/toolSelect/toolSelectAnnouncements';
import { AgentToolSelectAnnouncementsService } from '#/features/toolSelect/toolSelectAnnouncementsService';
import { AgentToolSelectService } from '#/features/toolSelect/toolSelectService';
import {
  ToolSelectInitialized,
  ToolSelectToolsChanged,
  toolSelectKey,
} from '#/features/toolSelect/toolSelectOps';
import { SelectToolsTool } from '#/features/toolSelect/tools/select-tools/selectToolsTool';
import { kimiOpenAIProtocol } from '@moonshot-ai/core/llm/builtin/provider/kimi/protocol';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { IWireService } from '#/wire/wire';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { registerLogServices } from '../../_base/log/stubs';
import { IConfigService } from '#/app/config/config';
import { stubConfigService } from '../../app/config/stubs';
import { ISessionMcpHandle } from '#/session/mcp/sessionMcpHandle';
import { McpConnectionManager, type McpServerEntry } from '#/mcpCore/connection-manager';
import { recordingTelemetry } from '../../app/telemetry/stubs';
import { registerStateServices } from '../../state/stubs';
import { registerToolResultTruncationServices } from '../../agent/toolResultTruncation/stubs';

function toolsOf(message: Message | undefined) {
  return message?.role === 'system' ? message.tools : undefined;
}

const MCP_ALPHA = 'mcp__srv__alpha';
const MCP_BETA = 'mcp__srv__beta';
const MCP_GAMMA = 'mcp__srv__gamma';
const MCP_GONE = 'mcp__srv__gone';
const USER_DEFERRED = 'dashboard_create';
const USER_INLINE = 'echo_inline';
const UNKNOWN_SELECTION_REASON =
  'This name is not in the current loadable tool list. ' +
  'select_tools only loads exact announced names; it cannot search for capabilities or install tools. ';
const NO_ALIAS_GUIDANCE =
  ' Do not guess aliases; use an available tool or tell the user what capability is missing.';
const REQUIRED_PAYLOAD_PARAMETERS = {
  type: 'object',
  required: ['payload'],
  properties: { payload: { type: 'string' } },
  additionalProperties: false,
};

let disposables: DisposableStore;
let capabilities: ModelCapability;
let activeToolNames: ReadonlySet<string> | undefined;
let disclosureToolActive: boolean;
let deniedToolNames: ReadonlySet<string>;

beforeEach(() => {
  disposables = new DisposableStore();
  capabilities = makeCapabilities({ tool_use: true, dynamically_loaded_tools: true });
  activeToolNames = undefined;
  disclosureToolActive = true;
  deniedToolNames = new Set();
});

afterEach(() => disposables.dispose());

function makeCapabilities(overrides: {
  readonly tool_use?: boolean;
  readonly dynamically_loaded_tools?: boolean;
} = {}): ModelCapability {
  return {
    image_in: false,
    video_in: false,
    audio_in: false,
    thinking: false,
    tool_use: overrides.tool_use ?? false,
    dynamically_loaded_tools: overrides.dynamically_loaded_tools,
  };
}

function toolCall(id: string, name: string, args: unknown = {}): ToolCall {
  return { type: 'function', id, name, arguments: JSON.stringify(args) };
}

function userMessage(text: string): ContextMessage {
  return { role: 'user', content: [{ type: 'text', text }] };
}

function schemaMessage(...names: string[]): ContextMessage {
  return {
    role: 'system',
    content: [],
    tools: names.map((name) => ({
      name,
      description: name.startsWith('mcp__') ? `${name} desc` : 'Echo input text.',
      parameters: { type: 'object', additionalProperties: true },
    })),
    origin: { kind: 'injection', variant: DYNAMIC_TOOL_SCHEMA_VARIANT },
  };
}

class StubMcpTool implements ExecutableTool<Record<string, unknown>> {
  description: string;
  calls = 0;
  readonly parameters: Record<string, unknown>;

  constructor(
    readonly name: string,
    private readonly output: string = 'mcp ok',
    parameters?: Record<string, unknown>,
  ) {
    this.description = `${name} desc`;
    this.parameters = parameters ?? {
      type: 'object',
      additionalProperties: true,
    };
  }

  resolveExecution(): ToolExecution {
    return {
      approvalRule: this.name,
      execute: async () => {
        this.calls += 1;
        return { output: this.output };
      },
    };
  }
}

class EchoTool implements ExecutableTool<Record<string, unknown>> {
  readonly parameters: Record<string, unknown> = { type: 'object', additionalProperties: true };
  calls = 0;

  constructor(readonly name = 'Echo', readonly description = 'Echo input text.') {}

  resolveExecution(): ToolExecution {
    return {
      approvalRule: this.name,
      execute: async () => {
        this.calls += 1;
        return { output: 'echo ok' };
      },
    };
  }
}

class RecordingEventBus implements IEventBus {
  readonly _serviceBrand = undefined;
  private readonly typedHandlers = new Map<string, Array<(event: Event2) => void>>();
  private readonly allHandlers: Array<(event: Event2) => void> = [];
  readonly published: Event2[] = [];

  publish(event: Event2): void {
    this.published.push(event);
    for (const handler of this.allHandlers) handler(event);
    for (const handler of this.typedHandlers.get(event.type) ?? []) handler(event);
  }

  subscribe(
    typeOrHandler: string | Event2Class | ((event: Event2) => void),
    maybeHandler?: (event: Event2) => void,
  ) {
    if (typeof typeOrHandler === 'function' && !('type' in typeOrHandler)) {
      const handler = typeOrHandler as (event: Event2) => void;
      this.allHandlers.push(handler);
      return toDisposable(() => {
        const index = this.allHandlers.indexOf(handler);
        if (index >= 0) this.allHandlers.splice(index, 1);
      });
    }
    const type = typeof typeOrHandler === 'string' ? typeOrHandler : (typeOrHandler as Event2Class).type;
    const list = this.typedHandlers.get(type) ?? [];
    const handler = maybeHandler!;
    list.push(handler);
    this.typedHandlers.set(type, list);
    return toDisposable(() => {
      const index = list.indexOf(handler);
      if (index >= 0) list.splice(index, 1);
    });
  }
}

class FakeLoopService extends StubEffectiveProfileReader implements IAgentLoopService {
  readonly _serviceBrand = undefined;
  readonly requester = {} as IAgentLoopService['requester'];
  readonly hasPersistedState = false;

  resolveMaxOutputTokens(): undefined {
    return undefined;
  }

  async ready(): Promise<void> {}

  beforeStart(): IDisposable {
    return toDisposable(() => {});
  }

  canDispatchImmediately(): boolean {
    return true;
  }

  moveQueued(): boolean {
    return false;
  }

  registerSuspensionBarrier(): IDisposable {
    return toDisposable(() => {});
  }

  acquireGate() {
    return { dispose: () => {} };
  }

  baselineTools(): readonly Tool[] {
    return [];
  }

  settledTools(): readonly Tool[] | undefined {
    return undefined;
  }

  override getModelCapabilities(): LegacyModelCapability {
    return fromLlmModelSpec({ provider: 'stub', name: 'stub', capability: capabilities });
  }

  bindingSnapshot(): ReturnType<IAgentLoopService['bindingSnapshot']> {
    return { thinkingLevel: 'off', systemPrompt: '' };
  }

  async setProfile(): Promise<void> {}

  async bindProfile(): Promise<void> {}

  async applyBindingSnapshot(): Promise<void> {}

  async setModel(model: string) {
    return { model };
  }

  history(): readonly ContextMessage[] {
    return [];
  }

  rawHistory(): readonly Message[] {
    return [];
  }

  previewRequestContent(): LoopRequestContent {
    return { systemPrompt: '', tools: [], messages: this.history() };
  }

  historyRevision(): number {
    return 0;
  }

  replaceHistory(_entries: readonly Message[]): boolean {
    return true;
  }

  async initializeHistory(_entries: readonly Message[]): Promise<void> {}

  readonly hooks: IAgentLoopService['hooks'] = {
    onBeforeSubmitPrompt: new PromptSubmitHookSlot(),
  };
  readonly loopHooks = createLoopHookRegistry();

  submit(): never {
    throw new Error('unused in this suite');
  }

  steer(): never {
    throw new Error('unused in this suite');
  }

  cancel(): never {
    throw new Error('unused in this suite');
  }

  detachTool(): void {}

  suppressTaskNotifications(): void {}

  addLoopHook(registration: HookRegistration<LoopHooks>): IDisposable {
    const id = this.loopHooks.addLoopHook(registration);
    return toDisposable(() => {
      this.loopHooks.remove(id);
    });
  }

  addLoopImplementer(registration: HookImplementerRegistration<LoopHooks>): IDisposable {
    const id = this.loopHooks.addLoopImplementer(registration);
    return toDisposable(() => {
      this.loopHooks.remove(id);
    });
  }

  stepTools(): readonly LoopStepTool[] {
    return [];
  }

  abortTool(): void {}

  snapshot(): LoopSnapshot {
    return {
      state: 'idle',
      activeTurnId: undefined,
      activePromptId: undefined,
      queue: [],
      notificationCount: 0,
      paused: false,
      hasPendingRequests: false,
      turn: undefined,
      activeRequestId: undefined,
    };
  }

  promptSnapshot(): never {
    throw new Error('unused in this suite');
  }

  waitPrompt(): never {
    throw new Error('unused in this suite');
  }

  notifyClient(): never {
    throw new Error('unused in this suite');
  }

  notify(): never {
    throw new Error('unused in this suite');
  }

  sendNow(): never {
    throw new Error('unused in this suite');
  }

  remind(): void {}

  flushReminders(): void {}

  readonly policy = createPolicyRegistry();

  readonly loop = {
    policy: this.policy,
    tryAcquireHold: () => toDisposable(() => {}),
  } as unknown as IAgentLoopService['loop'];

  readonly tryAcquireHold = () => ({ kind: 'quiescence' as const, dispose: () => {} });

  readonly beginPromptAdmission = () => ({ dispose: () => {} });

  async settled(): Promise<undefined> {}

  continueTurn(): void {}

  async retry(): Promise<never> {
    throw new Error('unused in this suite');
  }

  async close(): Promise<void> {}

  async quiesceAndClose(): Promise<void> {}
}

class FakeContextMemory extends FakeLoopService {
  readonly messages: ContextMessage[] = [];
  readonly appended: ContextMessage[] = [];
  private revision = 0;

  override history(): readonly ContextMessage[] {
    return this.messages;
  }

  override rawHistory(): readonly Message[] {
    return this.messages;
  }

  override historyRevision(): number {
    return this.revision;
  }

  override replaceHistory(entries: readonly Message[], _reason?: string): boolean {
    this.revision += 1;
    this.messages.splice(0, this.messages.length, ...entries.map((entry) => contextFromHistoryEntry(entry)));
    return true;
  }

  override async initializeHistory(entries: readonly Message[]): Promise<void> {
    this.replaceHistory(entries);
  }

  override remind(...entries: readonly Message[]): void {
    this.appended.push(...entries.map((entry) => contextFromHistoryEntry(entry)));
  }

  landAppended(): void {
    this.messages.push(...this.appended);
    this.appended.length = 0;
  }

  landAnnouncement(content: string): void {
    this.messages.push({
      role: 'user',
      content: [{ type: 'text', text: `<system-reminder>\n${content.trim()}\n</system-reminder>` }],
      origin: { kind: 'system_trigger', name: LOADABLE_TOOLS_VARIANT },
    });
  }
}

interface Harness {
  readonly ix: TestInstantiationService;
  readonly sut: IAgentToolSelectService;
  readonly registry: IAgentToolRegistryService;
  readonly contextMemory: FakeContextMemory;
  readonly loop: FakeLoopService;
  readonly eventBus: RecordingEventBus;
}

function registerSharedServices(
  reg: ServiceRegistration,
  contextMemory: FakeContextMemory,
  loop: FakeLoopService,
  eventBus: RecordingEventBus,
): void {
  const states = registerStateServices(reg);
  reg.defineInstance(IEventBus, eventBus);
  reg.defineInstance(IAgentLoopService, loop);
  reg.definePartialInstance(IAgentMcpService, {
    waitForInitialLoad: () => Promise.resolve(),
  });
  reg.defineInstance(IAgentLoopService, contextMemory);
  const scope = makeAgentScopeContext({ agentId: 'main', agentScope: 'agents/main', generation: 1 });
  if (scope.agentContext.space instanceof AgentSpaceImpl) {
    scope.agentContext.space._setHistoryProvider(() => contextMemory.history());
  }
  reg.defineInstance(IAgentScopeContext, scope);
  reg.definePartialInstance(IAgentToolPolicyService, {
    isToolSupported: () => true,
    isToolActive: (name: string) => activeToolNames === undefined || activeToolNames.has(name),
    isToolDenied: (name: string) => deniedToolNames.has(name),
    getPolicyFingerprint: () => JSON.stringify([
      activeToolNames === undefined ? null : [...activeToolNames].toSorted(),
      [...deniedToolNames].toSorted(),
    ]),
    isToolActiveForDisclosure: () => disclosureToolActive,
  });
  reg.defineInstance(IWireService, stubWire());
  reg.defineInstance(IEventDispatcher, {
    _serviceBrand: undefined,
    dispatch: async (event: Event2) => {
      eventBus.publish(event);
      if (!(event instanceof ToolSelectInitialized) && !(event instanceof ToolSelectToolsChanged)) return;
      const fold = toolSelectKey.replayable.folds.get(event.constructor as Event2Class);
      if (fold === undefined) throw new Error(`Missing tool-select fold for ${event.type}`);
      const next = produce(states.agent.get(toolSelectKey), (draft) => {
        fold(draft, event, {
          silent: true,
          checkpoint: () => {},
          clearCheckpoints: () => {},
          undoToCheckpoint: () => {},
          emit: () => {},
        });
      });
      states.agent.set(toolSelectKey, next);
    },
  } as unknown as IEventDispatcher);
  reg.defineInstance(
    IAgentReminderService,
    createReminderHarness(loop, contextMemory, eventBus),
  );
  reg.defineInstance(IConfigService, stubConfigService());
  reg.defineInstance(ISessionMcpHandle, {
    _serviceBrand: undefined,
    ready: Promise.resolve(),
    connectionManager: new McpConnectionManager(),
  } satisfies ISessionMcpHandle);
  reg.define(IAgentToolRegistryService, AgentToolRegistryService);
  reg.define(IAgentToolSelectService, AgentToolSelectService);
  reg.define(IAgentToolSelectAnnouncementsService, AgentToolSelectAnnouncementsService);
  registerLogServices(reg);
}

function mountAnnouncements(ix: TestInstantiationService): void {
  ix.get(IAgentToolSelectAnnouncementsService);
}

function createHarness(): Harness {
  const contextMemory = new FakeContextMemory();
  const loop = new FakeLoopService();
  const eventBus = new RecordingEventBus();
  const ix = createServices(disposables, {
    additionalServices: (reg) => {
      registerSharedServices(reg, contextMemory, loop, eventBus);
      reg.defineInstance(IAgentToolExecutorService, stubToolExecutor());
    },
    strict: true,
  });
  mountAnnouncements(ix);
  const sut = ix.get(IAgentToolSelectService);
  const h: Harness = {
    ix,
    sut,
    registry: ix.get(IAgentToolRegistryService),
    contextMemory,
    loop,
    eventBus,
  };
  let baseline: readonly Tool[] | undefined;
  contextMemory.baselineTools = () => baseline ??= activeToolDescriptions(h);
  return h;
}

function activeToolDescriptions(h: Harness): readonly Tool[] {
  const restored = h.ix.get(IAgentStateService).get(toolSelectKey).initial;
  return toActiveToolDescriptions(restored ?? h.registry.list(), h.ix.get(IAgentToolPolicyService));
}

function resolveWith(
  h: Harness,
  input: {
    readonly messages: readonly ContextMessage[];
    readonly tools?: readonly Tool[];
    readonly capabilities?: ModelCapability;
    readonly inferredCapabilities?: ModelCapability;
  },
): Promise<LlmRequest> {
  const request: LlmRequest = {
    protocol: {
      base: {
        capability: () => input.inferredCapabilities,
      } as unknown as LlmRequest['protocol']['base'],
    },
    model: {
      spec: { provider: 'test', name: 'test-model', capability: input.capabilities },
    },
    profile: { tools: input.tools },
    content: { messages: input.messages },
  };
  return createToolSelectResolver(h.sut).resolve(request, {
    signal: new AbortController().signal,
    appliedRecoveries: [],
    report: () => {},
  });
}

interface ExecutorHarness extends Harness {
  readonly executor: IAgentToolExecutorService;
}

function createExecutorHarness(): ExecutorHarness {
  const contextMemory = new FakeContextMemory();
  const loop = new FakeLoopService();
  const eventBus = new RecordingEventBus();
  const ix = createServices(disposables, {
    additionalServices: (reg) => {
      registerSharedServices(reg, contextMemory, loop, eventBus);
      reg.defineInstance(ITelemetryService, recordingTelemetry([]));
      const scope = makeAgentScopeContext({ agentId: 'main', agentScope: '' });
      if (scope.agentContext.space instanceof AgentSpaceImpl) {
        scope.agentContext.space._setHistoryProvider(() => contextMemory.history());
      }
      reg.defineInstance(IAgentScopeContext, scope);
      reg.define(IAgentToolExecutorService, AgentToolExecutorService);
      reg.defineInstance(IAgentTaskOutputService, { open: memoryOutputStore().open } as unknown as IAgentTaskOutputService);
      registerToolResultTruncationServices(reg);
      reg.definePartialInstance(IAgentToolDedupeService, {});
      reg.definePartialInstance(IAgentExternalHooksService, {});
      reg.define(IAgentToolResultPipelineService, AgentToolResultPipelineService);
    },
    strict: true,
  });
  mountAnnouncements(ix);
  ix.get(IAgentToolResultPipelineService);
  return {
    ix,
    sut: ix.get(IAgentToolSelectService),
    registry: ix.get(IAgentToolRegistryService),
    executor: ix.get(IAgentToolExecutorService),
    contextMemory,
    loop,
    eventBus,
  };
}

function registerMcp(
  h: Harness,
  tool: StubMcpTool,
  disclosure: ToolDisclosure = 'deferred',
): IDisposable {
  h.registry.unregister(tool.name);
  const registration = h.registry.register(tool, { source: 'mcp', disclosure });
  disposables.add(registration);
  return registration;
}

function registerBuiltin(h: Harness, tool: EchoTool): void {
  disposables.add(h.registry.register(tool, { source: 'builtin' }));
}

function registerUser(
  h: Harness,
  tool: EchoTool,
  disclosure?: ToolDisclosure,
): IDisposable {
  h.registry.unregister(tool.name);
  const registration = h.registry.register(tool, { source: 'user', disclosure });
  disposables.add(registration);
  return registration;
}

function announcementText(message: ContextMessage): string {
  return message.content.map((part) => (part.type === 'text' ? part.text : '')).join('');
}

function renderedAnnouncementText(announcement: ToolSelectAnnouncement | undefined): string {
  return announcement?.content.map((part) => part.type === 'text' ? part.text : '').join('') ?? '';
}

function isNewAnnouncement(message: ContextMessage): boolean {
  return message.origin?.kind === 'injection' && message.origin.variant === LOADABLE_TOOLS_VARIANT;
}

async function announce(h: Harness, step = 1): Promise<string | undefined> {
  const before = h.contextMemory.appended.length;
  await runStepStarting(
    h.loop.loopHooks.hook,
    { turnId: 1, step, messages: h.loop.rawHistory(), profile: {} },
    new AbortController().signal,
  );
  const announcement = h.contextMemory.appended.slice(before).find(isNewAnnouncement);
  h.contextMemory.landAppended();
  await resolveWith(h, {
    messages: h.contextMemory.history(),
    tools: h.contextMemory.baselineTools(),
    inferredCapabilities: makeCapabilities({ tool_use: true, dynamically_loaded_tools: true }),
  });
  if (announcement === undefined) return undefined;
  return announcementText(announcement);
}

async function resolveInitialAnnouncement(h: Harness): Promise<string | undefined> {
  const baseline = h.contextMemory.baselineTools();
  const resolved = await resolveWith(h, {
    messages: h.contextMemory.history(),
    tools: baseline,
    inferredCapabilities: makeCapabilities({ tool_use: true, dynamically_loaded_tools: true }),
  });
  const first = resolved.content.messages[0];
  return first !== undefined && isNewAnnouncement(first) ? announcementText(first) : undefined;
}

async function announceAfterCompaction(h: Harness): Promise<string | undefined> {
  h.eventBus.publish(
    new ContextSpliced({ agentId: 'main',
      start: 0,
      deleteCount: 1,
      messages: [
        {
          role: 'user',
          content: [{ type: 'text', text: 'Compacted summary.' }],
              origin: { kind: 'compaction_summary' },
        },
      ],
    }),
  );
  return announce(h, 99);
}

async function execute(
  h: ExecutorHarness,
  call: ToolCall,
): Promise<readonly LegacyExecutionResult[]> {
  const results = await executeLegacyTool(h.executor, [call], {
    signal: new AbortController().signal,
    turnId: 1,
  });
  h.contextMemory.landAppended();
  return results;
}

describe('AgentToolSelectService gate', () => {
  it('opens when dynamically_loaded_tools and tool_use capabilities are both on', () => {
    const { sut } = createHarness();
    expect(sut.enabled()).toBe(true);
  });

  it('stays closed without the dynamically_loaded_tools capability', () => {
    capabilities = makeCapabilities({ tool_use: true, dynamically_loaded_tools: false });
    const { sut } = createHarness();
    expect(sut.enabled()).toBe(false);
  });

  it('stays closed without tool_use capability', () => {
    capabilities = makeCapabilities({ tool_use: false, dynamically_loaded_tools: true });
    const { sut } = createHarness();
    expect(sut.enabled()).toBe(false);
  });
});

describe('AgentToolSelectService S0 baseline (gate closed)', () => {
  beforeEach(() => {
    capabilities = makeCapabilities({ tool_use: true, dynamically_loaded_tools: false });
  });

  it.each([false, true])('keeps initial schemas pinned without dynamic loading (restored: %s)', async (restoring) => {
    const h = createHarness();
    const old = new StubMcpTool('SchemaTool');
    const registration = h.registry.register(old, { source: 'builtin' });
    disposables.add(registration);
    registerBuiltin(h, new EchoTool('Unchanged'));
    disposables.add(h.registry.register(h.ix.createInstance(SelectToolsTool), { source: 'builtin' }));
    await h.sut.prepareForRequest();
    registration.dispose();
    const updated = new StubMcpTool('SchemaTool', 'ok', REQUIRED_PAYLOAD_PARAMETERS);
    disposables.add(h.registry.register(updated, { source: 'builtin' }));
    registerBuiltin(h, new EchoTool('LateTool'));
    await h.sut.prepareForRequest();
    const persisted = JSON.stringify(h.ix.get(IAgentStateService).get(toolSelectKey));
    const current = restoring ? createHarness() : h;
    if (restoring) {
      disposables.add(current.registry.register(updated, { source: 'builtin' }));
      registerBuiltin(current, new EchoTool('Unchanged'));
      registerBuiltin(current, new EchoTool('LateTool'));
      disposables.add(current.registry.register(current.ix.createInstance(SelectToolsTool), { source: 'builtin' }));
      current.ix.get(IAgentStateService).set(toolSelectKey, JSON.parse(persisted));
    }
    current.contextMemory.messages.push({
      role: 'system', content: [],
      tools: [{ name: updated.name, description: updated.description, parameters: updated.parameters }],
    }, userMessage('continue'));
    const history = structuredClone(current.contextMemory.history());
    const capabilities = makeCapabilities({ tool_use: true, dynamically_loaded_tools: false });
    const resolved = await resolveWith(current, {
      messages: current.contextMemory.history(),
      tools: activeToolDescriptions(current),
      capabilities,
    });
    expect(resolved.profile?.tools?.map((tool) => tool.name)).toEqual(['SchemaTool', 'Unchanged']);
    expect(resolved.profile?.tools?.find((tool) => tool.name === updated.name)?.parameters).toEqual(old.parameters);
    expect(resolved.content.messages).toEqual([userMessage('continue')]);
    expect(current.contextMemory.history()).toEqual(history);
    expect(JSON.stringify(current.ix.get(IAgentStateService).get(toolSelectKey))).toBe(persisted);
    expect(current.ix.get(IAgentStateService).get(toolSelectKey).initial?.find((tool) => tool.name === old.name)?.parameters)
      .toEqual(old.parameters);
    expect(current.ix.get(IAgentStateService).get(toolSelectKey).current.find((tool) => tool.name === old.name)?.parameters)
      .toEqual(old.parameters);
    const baseline = activeToolDescriptions(current);
    expect(baseline.find((tool) => tool.name === old.name)?.parameters).toEqual(old.parameters);
    expect(baseline.some((tool) => tool.name === 'LateTool')).toBe(false);
    activeToolNames = new Set(['Unchanged']);
    const filtered = await resolveWith(current, {
      messages: current.contextMemory.history(),
      tools: activeToolDescriptions(current),
      capabilities,
    });
    expect(filtered.profile?.tools?.map((tool) => tool.name)).toEqual(['Unchanged']);
  });

  it('keeps out-of-baseline MCP tools out of the loop baseline request and explicit tool overrides', async () => {
    const h = createHarness();
    registerBuiltin(h, new EchoTool('Base'));
    registerMcp(h, new StubMcpTool('mcp__docs__search'), 'inline');
    const baseline = h.contextMemory.baselineTools();
    registerMcp(h, new StubMcpTool('mcp__docs__lookup'));
    registerMcp(h, new StubMcpTool('mcp__late__deferred'));
    disposables.add(h.registry.register(new StubMcpTool('mcp__late__inline'), { source: 'mcp', disclosure: 'inline' }));
    registerBuiltin(h, new EchoTool('LateBuiltin'));
    await h.sut.prepareForRequest();

    const capabilities = makeCapabilities({ tool_use: true, dynamically_loaded_tools: false });
    const loopRequest = await resolveWith(h, {
      messages: [userMessage('go')],
      tools: [...baseline],
      capabilities,
    });
    expect(loopRequest.profile?.tools?.map((tool) => tool.name)).toEqual(['Base', 'mcp__docs__search']);
    expect(loopRequest.profile?.tools?.every((tool) => tool.deferred === undefined)).toBe(true);

    const explicit = await resolveWith(h, {
      messages: [userMessage('go')],
      tools: [{ name: 'explicit', description: 'explicit tool', parameters: {} }],
      capabilities,
    });
    expect(explicit.profile?.tools?.map((tool) => tool.name)).toEqual(['explicit']);
  });

  it('shapeTools returns the identical array when dynamically_loaded_tools is absent', () => {
    const h = createHarness();
    registerBuiltin(h, new EchoTool());
    registerMcp(h, new StubMcpTool(MCP_ALPHA));
    const entries = h.registry.list();
    expect(h.sut.shapeTools(entries)).toBe(entries);
    const baseline = activeToolDescriptions(h);
    expect(baseline.find((tool) => tool.name === MCP_ALPHA)?.deferred).toBe(true);
    expect(baseline.find((tool) => tool.name === 'Echo')?.deferred).toBeUndefined();
  });

  it('shapeHistory returns the identical array when there is nothing to strip', () => {
    const h = createHarness();
    const messages: readonly ContextMessage[] = [userMessage('a'), userMessage('b')];
    expect(h.sut.shapeHistory(messages)).toBe(messages);
  });

  it('shapeTools filters select_tools itself out of the view', () => {
    const h = createHarness();
    registerBuiltin(h, new EchoTool());
    const selectTools = h.ix.createInstance(SelectToolsTool);
    disposables.add(h.registry.register(selectTools, { source: 'builtin' }));
    const shaped = h.sut.shapeTools(h.registry.list());
    expect(shaped.map((entry) => entry.name)).toEqual(['Echo']);
    expect(shaped.every((entry) => entry.deferred === undefined)).toBe(true);
  });

  it('keeps deferred user tools inline while the disclosure gate is closed', () => {
    const h = createHarness();
    registerUser(h, new EchoTool(USER_DEFERRED), 'deferred');

    const shaped = h.sut.shapeTools(h.registry.list());

    expect(shaped.map((entry) => entry.name)).toContain(USER_DEFERRED);
    expect(shaped.find((entry) => entry.name === USER_DEFERRED)?.deferred).toBeUndefined();
  });

  it('shapeTools applies profile filtering and removes select_tools while the gate is closed', () => {
    const h = createHarness();
    registerBuiltin(h, new EchoTool());
    registerMcp(h, new StubMcpTool(MCP_ALPHA));
    const selectTools = h.ix.createInstance(SelectToolsTool);
    disposables.add(h.registry.register(selectTools, { source: 'builtin' }));
    activeToolNames = new Set(['Echo']);

    const shaped = h.sut.shapeTools(h.registry.list());
    expect(shaped.map((entry) => entry.name)).toEqual(['Echo']);
  });

  it('select_tools execution does not self-guard on model capabilities', async () => {
    const h = createHarness();
    registerMcp(h, new StubMcpTool(MCP_ALPHA));
    const selectTools = h.ix.createInstance(SelectToolsTool);
    const execution = selectTools.resolveExecution({ names: [MCP_ALPHA] });
    expect(execution.isError).toBeUndefined();
    if (execution.isError === true) throw new Error('expected a runnable execution');
    const reminded: ContextMessage[] = [];
    const result = await execution.execute({
      turnId: 1,
      toolCallId: 'call-1',
      signal: new AbortController().signal,
      remind: (message) => reminded.push(message),
    });
    expect(result).toEqual({ output: `Loaded: ${MCP_ALPHA}` });
    expect(reminded).toHaveLength(1);
    expect(toolsOf(reminded[0])?.map((tool) => tool.name)).toEqual([MCP_ALPHA]);
    expect(reminded[0]?.origin).toEqual({ kind: 'injection', variant: DYNAMIC_TOOL_SCHEMA_VARIANT });
  });

  it('resolver strips dynamic context and chooses explicit, inline, or no tools by capability', async () => {
    const h = createHarness();
    registerMcp(h, new StubMcpTool(MCP_ALPHA));
    const selectTools = h.ix.createInstance(SelectToolsTool);
    disposables.add(h.registry.register(selectTools, { source: 'builtin' }));
    h.contextMemory.landAnnouncement('<tools_added>\nt\n</tools_added>');
    const selectCall = toolCall('select-1', SELECT_TOOLS_TOOL_NAME, { names: ['t'] });
    const otherCall = toolCall('other-1', 'other');
    h.contextMemory.messages.push(
      schemaMessage('t'),
      { role: 'assistant', content: [], toolCalls: [selectCall] },
      { role: 'tool', toolCallId: 'select-1', content: [{ type: 'text', text: 'loaded' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'keep' }], toolCalls: [otherCall] },
      { role: 'tool', toolCallId: 'other-1', content: [{ type: 'text', text: 'other result' }] },
      userMessage('keep'),
    );
    const messages = h.contextMemory.history();
    const explicitTools: Tool[] = [
      { name: 'explicit', description: 'explicit tool', parameters: {}, deferred: true },
    ];

    const resolved = await resolveWith(h, { messages, tools: explicitTools });

    expect(resolved.profile?.tools).toEqual([
      { name: 'explicit', description: 'explicit tool', parameters: {} },
    ]);
    expect(explicitTools[0]?.deferred).toBe(true);
    expect(resolved.content.messages.map((message) => message.role)).toEqual([
      'user',
      'assistant',
      'tool',
      'user',
    ]);
    expect(resolved.content.messages[0]?.content[0]).toMatchObject({
      type: 'text',
      text: expect.stringContaining('The available tools changed during this session.'),
    });
    expect(resolved.content.messages[1]).toEqual(
      expect.objectContaining({ role: 'assistant', toolCalls: [otherCall] }),
    );
    expect(messages).toHaveLength(7);

    const baseline = activeToolDescriptions(h);
    const inline = await resolveWith(h, {
      messages,
      tools: baseline,
      capabilities: makeCapabilities({ tool_use: true, dynamically_loaded_tools: false }),
    });
    expect(inline.profile?.tools).not.toBe(baseline);
    expect(inline.profile?.tools?.every((tool) => tool.deferred === undefined)).toBe(true);

    const withoutToolUse = await resolveWith(h, {
      messages,
      tools: baseline,
      capabilities: makeCapabilities({ tool_use: false, dynamically_loaded_tools: false }),
    });
    expect(withoutToolUse.profile?.tools).not.toBe(baseline);
    expect(withoutToolUse.profile?.tools?.every((tool) => tool.deferred === undefined)).toBe(true);
    expect(baseline.some((tool) => tool.deferred === true)).toBe(true);
  });

  it('missing-tool wording falls back to the default message', async () => {
    const h = createExecutorHarness();
    const results = await execute(h, toolCall('call-1', MCP_GONE));
    expect(results).toHaveLength(1);
    expect(results[0]!.result.output).toBe(`Tool "${MCP_GONE}" not found`);
    expect(results[0]!.result.isError).toBe(true);
  });
});

describe('AgentToolSelectService view shaping (gate open)', () => {
  it.each(['builtin', 'mcp'] as const)('keeps pinned inline %s tools without duplicate declarations', async (source) => {
    const h = createExecutorHarness();
    const name = source === 'mcp' ? MCP_BETA : 'Echo';
    const old = new EchoTool(name);
    const registration = h.registry.register(old, { source, disclosure: 'inline' });
    disposables.add(registration);
    registerBuiltin(h, new EchoTool('Unchanged'));
    registerMcp(h, new StubMcpTool(MCP_ALPHA));
    await h.sut.prepareForRequest();
    const before = h.sut.defaultTools();
    const firstAnnouncement = h.sut.loadableToolsAnnouncement();
    await h.sut.prepareForRequest();
    expect(h.sut.defaultTools()).toEqual(before);

    registration.dispose();
    const updated = new EchoTool(name, 'Updated echo input text.');
    disposables.add(h.registry.register(updated, { source, disclosure: 'inline' }));
    registerUser(h, new EchoTool('LateTool'));
    await h.sut.prepareForRequest();
    const schema = { name, description: old.description, parameters: old.parameters };
    const earlierCall = toolCall('earlier-call', name);
    h.contextMemory.landAnnouncement(`<tools_added>\n${name}\n</tools_added>`);
    h.contextMemory.messages.push(
      userMessage('before update'),
      { role: 'assistant', content: [], toolCalls: [earlierCall] },
      { role: 'tool', toolCallId: earlierCall.id, content: [{ type: 'text', text: 'earlier result' }] },
      { role: 'system', content: [], tools: [schema] },
      { role: 'system', content: [{ type: 'text', text: 'keep body' }], tools: [schema] },
      schemaMessage(MCP_ALPHA),
    );
    const persisted = JSON.stringify(h.ix.get(IAgentStateService).get(toolSelectKey));
    const restored = createExecutorHarness();
    disposables.add(restored.registry.register(updated, { source, disclosure: 'inline' }));
    registerBuiltin(restored, new EchoTool('Unchanged'));
    registerMcp(restored, new StubMcpTool(MCP_ALPHA));
    registerUser(restored, new EchoTool('LateTool'));
    restored.ix.get(IAgentStateService).set(toolSelectKey, JSON.parse(persisted));
    restored.contextMemory.messages.push(...structuredClone(h.contextMemory.history()));

    for (const current of [h, restored]) {
      const resolved = await resolveWith(current, {
        messages: current.contextMemory.history(),
        tools: activeToolDescriptions(current),
        capabilities,
      });
      const top = resolved.profile?.tools ?? [];
      expect(top.find((tool) => tool.name === name)).toEqual({ ...schema, deferred: undefined });
      expect(top.find((tool) => tool.name === 'Unchanged')).toEqual(before.find((tool) => tool.name === 'Unchanged'));
      expect(top.some((tool) => tool.name === 'LateTool')).toBe(false);
      expect(top.some((tool) => tool.name === MCP_ALPHA)).toBe(false);
      expect(current.sut.load([name])).toMatchObject({ alreadyCallable: [name], toLoad: [], schemas: [] });
      const announcement = current.sut.loadableToolsAnnouncement(firstAnnouncement?.disclosure);
      expect(renderedAnnouncementText(announcement)).toContain('LateTool');
      expect(renderedAnnouncementText(announcement)).not.toContain(name);
      const legacy = current.sut.loadableToolsAnnouncement()?.disclosure;
      expect(legacy?.kind).toBe('delta');
      if (legacy?.kind !== 'delta') throw new Error('expected a legacy loading correction');
      expect(legacy.added.map((tool) => tool.name)).not.toContain(name);
      expect(legacy.removed.map((tool) => tool.name)).toContain(name);
      expect(resolved.content.messages.some((message) => toolsOf(message)?.some((tool) => tool.name === name))).toBe(false);
      expect(resolved.content.messages).toContainEqual({ role: 'system', content: [{ type: 'text', text: 'keep body' }] });
      expect(resolved.content.messages).toContainEqual({ role: 'assistant', content: [], toolCalls: [earlierCall] });
      const encoded = kimiOpenAIProtocol.encode({
        model: { spec: { provider: 'kimi', name: 'test-model' } },
        profile: resolved.profile ?? {},
        content: resolved.content,
        options: undefined,
      });
      expect(encoded.params.tools).toContainEqual({ type: 'function', function: schema });
      expect(encoded.params.messages.some((message) => 'tools' in message &&
        (message.tools as Array<{ function: { name: string } }>).some((tool) => tool.function.name === name))).toBe(false);
      const results = await execute(current, toolCall('current-call', name));
      expect(results[0]?.result.output).toBe('echo ok');
      expect(JSON.stringify(current.ix.get(IAgentStateService).get(toolSelectKey))).toBe(persisted);
      const original = current.ix.get(IAgentStateService).get(toolSelectKey).initial?.find((tool) => tool.name === name);
      expect(original?.description).toBe(old.description);
    }
  });

  it('preserves removal announcements for initial inline tools that disappear', async () => {
    const h = createHarness();
    const registration = registerUser(h, new EchoTool(USER_INLINE));
    await h.sut.prepareForRequest();
    const initial = h.sut.loadableToolsAnnouncement();
    registration.dispose();
    await h.sut.prepareForRequest();
    const next = h.sut.loadableToolsAnnouncement(initial?.disclosure);
    expect(renderedAnnouncementText(next)).toContain(`<tools_removed>\n${USER_INLINE}\n</tools_removed>`);
  });

  it('unloads only tools declared by earlier system messages when shaping requests', async () => {
    const h = createHarness();
    registerBuiltin(h, new EchoTool('CreateGoal'));
    registerBuiltin(h, new EchoTool('Read'));
    registerMcp(h, new StubMcpTool(MCP_ALPHA));
    registerMcp(h, new StubMcpTool(MCP_BETA));
    activeToolNames = new Set(['Read', MCP_ALPHA, MCP_BETA]);
    await h.sut.prepareForRequest();
    await announce(h);
    h.contextMemory.messages.push(userMessage('load alpha'), schemaMessage(MCP_ALPHA));

    const persisted = JSON.stringify(h.ix.get(IAgentStateService).get(toolSelectKey));
    const restored = createHarness();
    registerBuiltin(restored, new EchoTool('Read'));
    registerMcp(restored, new StubMcpTool(MCP_ALPHA));
    restored.ix.get(IAgentStateService).set(toolSelectKey, JSON.parse(persisted));
    restored.contextMemory.messages.push(...structuredClone(h.contextMemory.history()));

    const removedText = await announce(restored, 2);
    expect(removedText).toContain(`<tools_removed>\nCreateGoal\n${MCP_BETA}\n</tools_removed>`);
    const persistedDelta = restored.contextMemory.history().at(-1)!;
    expect(persistedDelta.content[0]).toMatchObject({
      meta: { kind: 'tool_lifecycle', added: [], removed: ['CreateGoal', MCP_BETA] },
    });

    const encodeHistory = async (harness: Harness) => {
      const resolved = await resolveWith(harness, {
        messages: harness.contextMemory.history(),
        tools: activeToolDescriptions(harness),
        capabilities,
      });
      return kimiOpenAIProtocol.encode({
        model: { spec: { provider: 'kimi', name: 'test-model', capability: capabilities } },
        profile: resolved.profile ?? {},
        content: resolved.content,
        options: undefined,
      });
    };

    const restoredWire = await encodeHistory(restored);
    expect(restoredWire.params.messages.filter((message) => 'unload_tools' in message)).toEqual([]);
    expect(restoredWire.params.messages.some((message) =>
      typeof message.content === 'string' &&
      message.content.includes(`<tools_removed>\nCreateGoal\n${MCP_BETA}\n</tools_removed>`))).toBe(true);
    expect(restored.contextMemory.history().at(-1)).toBe(persistedDelta);

    restored.registry.unregister(MCP_ALPHA);
    await announce(restored, 3);
    const unloadedWire = await encodeHistory(restored);
    expect(unloadedWire.params.messages.filter((message) => 'unload_tools' in message)).toEqual([
      { role: 'system', unload_tools: [MCP_ALPHA] },
    ]);
  });

  it('projects persisted replacement announcements without rewriting history or losing the unload', async () => {
    const h = createHarness();
    registerMcp(h, new StubMcpTool(MCP_ALPHA));
    await announce(h);
    h.contextMemory.messages.push(schemaMessage(MCP_ALPHA));
    const updated = new StubMcpTool(MCP_ALPHA, 'updated ok', REQUIRED_PAYLOAD_PARAMETERS);
    registerMcp(h, updated);
    await announce(h, 2);
    const delta = h.contextMemory.messages.at(-1)!;
    delta.content = [{
      ...delta.content[0]!,
      type: 'text',
      text: `<system-reminder>\n<tools_added>\n${MCP_ALPHA}\n</tools_added>\n\n` +
        `<tools_removed>\n${MCP_ALPHA}\n</tools_removed>\n\n` +
        'Names listed as removed are no longer loadable — do not select them.\n</system-reminder>',
    }, { type: 'text', text: 'keep context' }];
    const persisted = JSON.stringify({
      state: h.ix.get(IAgentStateService).get(toolSelectKey),
      messages: h.contextMemory.history(),
    });
    const restored = createHarness();
    registerMcp(restored, updated);
    const parsed = JSON.parse(persisted);
    restored.ix.get(IAgentStateService).set(toolSelectKey, parsed.state);
    await restored.contextMemory.initializeHistory(parsed.messages);
    const resolved = await resolveWith(restored, {
      messages: restored.contextMemory.history(),
      tools: [],
      capabilities,
    });
    const shaped = resolved.content.messages.find((message) => announcementText(message).includes('<tools_removed>'))!;
    const text = announcementText(shaped);
    expect(text.indexOf('<tools_removed>')).toBeLessThan(text.indexOf('<tools_added>'));
    expect(text).toContain('A name added again is loadable with its updated definition.');
    expect(shaped.content.at(-1)).toEqual({ type: 'text', text: 'keep context' });
    expect(shaped).toMatchObject({ origin: delta.origin });
    expect(shaped.content[0]).toMatchObject({
      meta: { kind: 'tool_lifecycle', added: [MCP_ALPHA], removed: [MCP_ALPHA] },
    });
    const encoded = kimiOpenAIProtocol.encode({
      model: { spec: { provider: 'kimi', name: 'test-model', capability: capabilities } },
      profile: resolved.profile ?? {},
      content: resolved.content,
      options: undefined,
    });
    const deltaIndex = encoded.params.messages.findIndex((message) =>
      Array.isArray(message.content) && message.content.some((part) =>
        part.type === 'text' && part.text.includes('<tools_removed>')));
    expect(deltaIndex).toBeGreaterThan(0);
    expect(encoded.params.messages[deltaIndex - 1]).toHaveProperty('tools');
    expect(encoded.params.messages[deltaIndex + 1]).toEqual({ role: 'system', unload_tools: [MCP_ALPHA] });
    expect(restored.sut.load([MCP_ALPHA])).toMatchObject({
      toLoad: [MCP_ALPHA],
      schemas: [{ name: MCP_ALPHA, parameters: REQUIRED_PAYLOAD_PARAMETERS }],
    });
    expect(JSON.stringify(restored.contextMemory.history())).toBe(JSON.stringify(JSON.parse(persisted).messages));
  });

  it('announces unload/load replacements and gates execution until reselection', async () => {
    const h = createExecutorHarness();
    const original = new StubMcpTool(MCP_ALPHA);
    registerMcp(h, original);
    expect(await announce(h)).toContain(`<tools_added>\n${MCP_ALPHA}\n</tools_added>`);
    const originalSchemaMessage = schemaMessage(MCP_ALPHA);
    h.contextMemory.messages.push(originalSchemaMessage);

    const updated = new StubMcpTool(MCP_ALPHA, 'updated ok', REQUIRED_PAYLOAD_PARAMETERS);
    registerMcp(h, updated);
    const deltaText = await announce(h, 2);
    expect(deltaText).toContain(`<tools_removed>\n${MCP_ALPHA}\n</tools_removed>`);
    expect(deltaText).toContain(`<tools_added>\n${MCP_ALPHA}\n</tools_added>`);
    expect(deltaText!.indexOf('<tools_removed>')).toBeLessThan(deltaText!.indexOf('<tools_added>'));
    const delta = h.contextMemory.history().at(-1)!;
    expect(delta.content[0]).toMatchObject({
      type: 'text',
      text: deltaText,
      meta: { kind: 'tool_lifecycle', added: [MCP_ALPHA], removed: [MCP_ALPHA] },
    });
    expect(h.ix.get(IAgentStateService).get(toolSelectKey).changes.at(-1)).toMatchObject({
      added: [{ name: MCP_ALPHA, parameters: updated.parameters }],
      removed: [{ name: MCP_ALPHA, parameters: original.parameters }],
    });

    const rejected = await execute(h, toolCall('call-before-reload', MCP_ALPHA));
    expect(rejected[0]?.result).toMatchObject({
      isError: true,
      output: `Tool "${MCP_ALPHA}" has a schema update. Use select_tools to load the updated schema before calling it again.`,
    });
    expect(updated.calls).toBe(0);

    capabilities = makeCapabilities({ tool_use: true, dynamically_loaded_tools: false });
    const nonDynamic = await execute(h, toolCall('call-non-dynamic', MCP_ALPHA, { payload: 'value' }));
    expect(nonDynamic[0]?.result).toMatchObject({ output: 'updated ok' });
    expect(updated.calls).toBe(1);
    capabilities = makeCapabilities({ tool_use: true, dynamically_loaded_tools: true });

    const selection = h.sut.load([MCP_ALPHA]);
    expect(selection.toLoad).toEqual([MCP_ALPHA]);
    expect(selection.schemas).toEqual([{
      name: MCP_ALPHA,
      description: updated.description,
      parameters: updated.parameters,
    }]);
    h.contextMemory.messages.push({
      role: 'system',
      content: [],
      tools: [...selection.schemas],
      origin: { kind: 'injection', variant: DYNAMIC_TOOL_SCHEMA_VARIANT },
    });
    const resolved = await resolveWith(h, {
      messages: h.contextMemory.history(),
      tools: [],
      capabilities,
    });
    expect(resolved.content.messages.flatMap((message) => toolsOf(message) ?? []).map((tool) => tool.parameters))
      .toEqual([original.parameters, updated.parameters]);
    expect(h.contextMemory.history()).toHaveLength(4);

    const encoded = kimiOpenAIProtocol.encode({
      model: { spec: { provider: 'kimi', name: 'test-model', capability: capabilities } },
      profile: resolved.profile ?? {},
      content: resolved.content,
      options: undefined,
    });
    const deltaIndex = encoded.params.messages.findIndex((message) => message.content === deltaText);
    expect(deltaIndex).toBeGreaterThan(0);
    expect(encoded.params.messages[deltaIndex - 1]).toMatchObject({
      role: 'system',
      tools: [{ function: { name: MCP_ALPHA, description: original.description } }],
    });
    expect(encoded.params.messages[deltaIndex + 1]).toEqual({ role: 'system', unload_tools: [MCP_ALPHA] });
    expect(encoded.params.messages[deltaIndex + 2]).toMatchObject({
      role: 'system',
      tools: [{ function: { name: MCP_ALPHA, description: updated.description } }],
    });

    const accepted = await execute(h, toolCall('call-after-reload', MCP_ALPHA, { payload: 'value' }));
    expect(accepted[0]?.result).toMatchObject({ output: 'updated ok' });
    expect(updated.calls).toBe(2);
    expect(original.calls).toBe(0);

    const third = new StubMcpTool(MCP_ALPHA, 'third ok', {
      type: 'object',
      properties: { payload: { type: 'string' }, extra: { type: 'string' } },
      required: ['payload', 'extra'],
      additionalProperties: false,
    });
    registerMcp(h, third);
    expect(await announce(h, 3)).toContain(`<tools_removed>\n${MCP_ALPHA}\n</tools_removed>`);
    h.contextMemory.messages.push({
      role: 'system',
      content: [],
      tools: [...h.sut.load([MCP_ALPHA]).schemas],
      origin: { kind: 'injection', variant: DYNAMIC_TOOL_SCHEMA_VARIANT },
    });
    const thirdAccepted = await execute(
      h,
      toolCall('call-third', MCP_ALPHA, { payload: 'value', extra: 'next' }),
    );
    expect(thirdAccepted[0]?.result).toMatchObject({ output: 'third ok' });
    expect(third.calls).toBe(1);

    registerMcp(h, original);
    expect(await announce(h, 4)).toContain(`<tools_added>\n${MCP_ALPHA}\n</tools_added>`);
    h.contextMemory.messages.push({
      role: 'system',
      content: [],
      tools: [...h.sut.load([MCP_ALPHA]).schemas],
      origin: { kind: 'injection', variant: DYNAMIC_TOOL_SCHEMA_VARIANT },
    });
    const reverted = await resolveWith(h, {
      messages: h.contextMemory.history(),
      tools: [],
      capabilities,
    });
    expect(reverted.content.messages.flatMap((message) => toolsOf(message) ?? []).map((tool) => tool.parameters))
      .toEqual([original.parameters, updated.parameters, third.parameters, original.parameters]);
    const revertedWire = kimiOpenAIProtocol.encode({
      model: { spec: { provider: 'kimi', name: 'test-model', capability: capabilities } },
      profile: reverted.profile ?? {},
      content: reverted.content,
      options: undefined,
    });
    expect(revertedWire.params.messages.filter((message) => 'unload_tools' in message)).toEqual([
      { role: 'system', unload_tools: [MCP_ALPHA] },
      { role: 'system', unload_tools: [MCP_ALPHA] },
      { role: 'system', unload_tools: [MCP_ALPHA] },
    ]);
    expect(JSON.stringify(reverted.content.messages)).not.toContain('not supported in this session');
    const revertedAccepted = await execute(h, toolCall('call-reverted', MCP_ALPHA));
    expect(revertedAccepted[0]?.result).toMatchObject({ output: 'mcp ok' });
    expect(original.calls).toBe(1);

    h.registry.unregister(MCP_ALPHA);
    const removedText = await announce(h, 5);
    expect(removedText).toContain(`<tools_removed>\n${MCP_ALPHA}\n</tools_removed>`);
    expect(removedText).not.toContain('<tools_added>\n');
    expect(h.contextMemory.history().at(-1)?.content[0]).toMatchObject({
      meta: { kind: 'tool_lifecycle', added: [], removed: [MCP_ALPHA] },
    });

    const neverLoaded = createHarness();
    registerMcp(neverLoaded, original);
    await neverLoaded.sut.prepareForRequest();
    registerMcp(neverLoaded, new StubMcpTool(MCP_ALPHA));
    expect(await announce(neverLoaded, 2)).toBeUndefined();
    registerMcp(neverLoaded, updated);
    const neverLoadedDelta = await announce(neverLoaded, 3);
    expect(neverLoadedDelta).toContain(`<tools_removed>\n${MCP_ALPHA}\n</tools_removed>`);
    expect(neverLoadedDelta).toContain(`<tools_added>\n${MCP_ALPHA}\n</tools_added>`);
    expect(neverLoaded.contextMemory.history().every((message) => toolsOf(message) === undefined)).toBe(true);
    const neverLoadedResolved = await resolveWith(neverLoaded, {
      messages: neverLoaded.contextMemory.history(),
      tools: [],
      capabilities,
    });
    const neverLoadedWire = kimiOpenAIProtocol.encode({
      model: { spec: { provider: 'kimi', name: 'test-model', capability: capabilities } },
      profile: neverLoadedResolved.profile ?? {},
      content: neverLoadedResolved.content,
      options: undefined,
    });
    expect(neverLoadedWire.params.messages.filter((message) => 'unload_tools' in message)).toEqual([]);

    const legacy = h.sut.shapeHistory([
      originalSchemaMessage,
      {
        role: 'system',
        content: [{ type: 'text', text: 'keep body' }],
        tools: [{ name: MCP_ALPHA, description: original.description, parameters: original.parameters }],
      },
      {
        role: 'system',
        content: [],
        tools: [{ name: MCP_ALPHA, description: updated.description, parameters: updated.parameters }],
      },
    ]);
    expect(legacy.flatMap((message) => toolsOf(message) ?? []).map((tool) => tool.parameters))
      .toEqual([original.parameters]);
    expect(legacy).toContainEqual({ role: 'system', content: [{ type: 'text', text: 'keep body' }] });
  });

  it.each(['inline', 'deferred', 'empty'] as const)('uses actual explicit %s tools when shaping historical definitions', async (mode) => {
    const h = createHarness();
    registerMcp(h, new StubMcpTool(MCP_ALPHA));
    h.contextMemory.messages.push(schemaMessage(MCP_ALPHA));
    const tools: Tool[] = mode === 'empty' ? [] : [{
      name: MCP_ALPHA,
      description: 'Explicit definition.',
      parameters: {},
      deferred: mode === 'deferred' ? true : undefined,
    }];
    const resolved = await resolveWith(h, { messages: h.contextMemory.history(), tools, capabilities });
    expect(resolved.profile?.tools).toEqual(mode === 'deferred' ? [] : tools);
    expect(resolved.content.messages.flatMap((message) => toolsOf(message) ?? []).map((tool) => tool.name))
      .toEqual(mode === 'inline' ? [] : [MCP_ALPHA]);
    expect(h.contextMemory.history()).toHaveLength(1);
  });

  it('resolver freezes the turn baseline and projects history with protocol-inferred capabilities', async () => {
    capabilities = makeCapabilities({ tool_use: false, dynamically_loaded_tools: false });
    const h = createHarness();
    registerBuiltin(h, new EchoTool());
    registerMcp(h, new StubMcpTool(MCP_ALPHA));
    registerMcp(h, new StubMcpTool(MCP_BETA));
    const selectTools = h.ix.createInstance(SelectToolsTool);
    disposables.add(h.registry.register(selectTools, { source: 'builtin' }));
    h.contextMemory.messages.push(schemaMessage(MCP_ALPHA));
    const messages = h.contextMemory.history();
    const baseline = activeToolDescriptions(h);

    const resolved = await resolveWith(h, {
      messages,
      tools: baseline,
      inferredCapabilities: makeCapabilities({ tool_use: true, dynamically_loaded_tools: true }),
    });

    const shaped = resolved.profile?.tools ?? [];
    expect(shaped.map((entry) => entry.name)).toEqual(['Echo', SELECT_TOOLS_TOOL_NAME]);
    expect(shaped.every((entry) => entry.deferred !== true)).toBe(true);
    const initialAnnouncement = resolved.content.messages[0]!;
    expect(initialAnnouncement).toMatchObject({
      role: 'user',
      origin: {
        kind: 'injection',
        variant: LOADABLE_TOOLS_VARIANT,
        disclosure: { kind: 'snapshot', revision: 0 },
      },
    });
    expect(announcementText(initialAnnouncement)).toContain(`<tools_added>\n${MCP_ALPHA}\n${MCP_BETA}\n</tools_added>`);
    expect(resolved.content.messages.slice(1)).toEqual(messages);

    const replayed = await resolveWith(h, {
      messages: resolved.content.messages,
      tools: baseline,
      inferredCapabilities: makeCapabilities({ tool_use: true, dynamically_loaded_tools: true }),
    });
    expect(replayed.content.messages).toEqual(resolved.content.messages);

    const encoded = kimiOpenAIProtocol.encode({
      model: {
        spec: {
          provider: 'kimi',
          name: 'test-model',
          capability: makeCapabilities({ tool_use: true, dynamically_loaded_tools: true }),
        },
      },
      profile: resolved.profile ?? {},
      content: resolved.content,
      options: undefined,
    });
    const encodedToolNames = (encoded.params.tools as Array<{ function: { name: string } }>)
      .map((tool) => tool.function.name);
    expect(encodedToolNames).toEqual(['Echo', SELECT_TOOLS_TOOL_NAME]);
    expect(encoded.params.messages.some((message) => 'tools' in message &&
      (message.tools as Array<{ function: { name: string } }>).some((tool) => tool.function.name === MCP_ALPHA))).toBe(true);

    const frozen = shaped.filter((tool) => tool.name !== 'Echo' && tool.name !== MCP_ALPHA);
    expect(h.sut.requestTools(undefined, true)).toEqual([]);
    expect(h.sut.requestTools([], true)).toEqual([]);
    expect(h.sut.requestTools(frozen, true)).toBe(frozen);
    const staticTools = h.sut.requestTools(baseline, false);
    expect(staticTools.map((tool) => tool.name)).toEqual(['Echo', MCP_ALPHA, MCP_BETA]);
    expect(staticTools.find((tool) => tool.name === MCP_ALPHA)?.deferred).toBeUndefined();
    expect(staticTools.find((tool) => tool.name === MCP_BETA)?.deferred).toBeUndefined();
    expect(staticTools.find((tool) => tool.name === SELECT_TOOLS_TOOL_NAME)).toBeUndefined();
    expect(baseline.find((tool) => tool.name === MCP_ALPHA)?.deferred).toBe(true);
    expect(baseline.find((tool) => tool.name === MCP_BETA)?.deferred).toBe(true);
    expect(h.sut.requestTools(shaped, true)).toBe(shaped);
    expect(shaped.find((tool) => tool.name === SELECT_TOOLS_TOOL_NAME)).toBeDefined();
  });

  it('keeps inline-disclosed MCP tools visible and out of the loadable manifest', async () => {
    const h = createHarness();
    registerMcp(h, new StubMcpTool(MCP_ALPHA), 'inline');
    registerMcp(h, new StubMcpTool(MCP_BETA));
    await h.sut.prepareForRequest();

    const shaped = h.sut.shapeTools(h.registry.list());
    const byName = new Map(shaped.map((entry) => [entry.name, entry]));
    expect(byName.get(MCP_ALPHA)?.deferred).toBeUndefined();
    expect(byName.has(MCP_BETA)).toBe(false);

    const announcement = h.sut.loadableToolsAnnouncement();
    expect(renderedAnnouncementText(announcement)).toContain(MCP_BETA);
    expect(renderedAnnouncementText(announcement)).not.toContain(MCP_ALPHA);
  });

  it('defers only opted-in user tools and restores them after selection', () => {
    const h = createHarness();
    registerUser(h, new EchoTool(USER_DEFERRED), 'deferred');
    registerUser(h, new EchoTool(USER_INLINE));

    const beforeLoad = h.sut.shapeTools(h.registry.list());
    expect(beforeLoad.map((entry) => entry.name)).toContain(USER_INLINE);
    expect(beforeLoad.map((entry) => entry.name)).not.toContain(USER_DEFERRED);

    h.contextMemory.messages.push(schemaMessage(USER_DEFERRED));
    const afterLoad = h.sut.shapeTools(h.registry.list());
    expect(afterLoad.map((entry) => entry.name)).toContain(USER_DEFERRED);
    expect(afterLoad.find((entry) => entry.name === USER_DEFERRED)?.deferred).toBe(true);
    expect(afterLoad.find((entry) => entry.name === USER_INLINE)?.deferred).toBeUndefined();
  });

  it('keeps select_tools visible when the profile omits it while hiding inactive tools', () => {
    const h = createHarness();
    registerBuiltin(h, new EchoTool());
    registerMcp(h, new StubMcpTool(MCP_ALPHA));
    const selectTools = h.ix.createInstance(SelectToolsTool);
    disposables.add(h.registry.register(selectTools, { source: 'builtin' }));
    h.contextMemory.messages.push(schemaMessage(MCP_ALPHA));
    activeToolNames = new Set([MCP_ALPHA]);

    const shaped = h.sut.shapeTools(h.registry.list());
    expect(shaped.map((entry) => entry.name)).toEqual([
      MCP_ALPHA,
      SELECT_TOOLS_TOOL_NAME,
    ]);
  });

  it('hides select_tools when an explicit policy disables disclosure', () => {
    const h = createHarness();
    registerMcp(h, new StubMcpTool(MCP_ALPHA));
    const selectTools = h.ix.createInstance(SelectToolsTool);
    disposables.add(h.registry.register(selectTools, { source: 'builtin' }));
    activeToolNames = new Set([MCP_ALPHA]);
    disclosureToolActive = false;

    const shaped = h.sut.shapeTools(h.registry.list());

    expect(shaped.map((entry) => entry.name)).not.toContain(SELECT_TOOLS_TOOL_NAME);
  });

  it('shapeHistory returns the identical array', () => {
    const h = createHarness();
    h.contextMemory.messages.push(userMessage('a'), schemaMessage(MCP_ALPHA));
    const messages = h.contextMemory.history();
    expect(h.sut.shapeHistory(messages)).toBe(messages);
  });

  it('shapeHistory keeps loaded schemas when the current policy changes without a history removal', () => {
    const h = createHarness();
    h.contextMemory.messages.push(schemaMessage(MCP_ALPHA, MCP_BETA), userMessage('keep'));
    activeToolNames = new Set([MCP_BETA]);
    const messages = h.contextMemory.history();

    const shaped = h.sut.shapeHistory(messages);

    expect(shaped).toBe(messages);
    expect(toolsOf(shaped[0])?.map((tool) => tool.name)).toEqual([MCP_ALPHA, MCP_BETA]);
  });

  it('shapeHistory preserves a deferred user schema after unregister while execution reports it stale', () => {
    const h = createHarness();
    const registration = registerUser(h, new EchoTool(USER_DEFERRED), 'deferred');
    h.contextMemory.messages.push(schemaMessage(USER_DEFERRED));
    const messages = h.contextMemory.history();
    registration.dispose();

    expect(h.sut.shapeHistory(messages)).toBe(messages);
    expect(h.sut.load([USER_DEFERRED])).toEqual({
      toLoad: [],
      alreadyAvailable: [],
      alreadyCallable: [],
      staleLoaded: [USER_DEFERRED],
      policyDenied: [],
      unknown: [],
      escalated: {},
      consecutiveFailures: 1,
      suggestions: {},
      loadable: [],
      schemas: [],
    });
    expect(toolsOf(h.contextMemory.history()[0])?.map((tool) => tool.name)).toEqual([
      USER_DEFERRED,
    ]);
  });

  it('shapeHistory keeps a deferred schema after an explicit same-name inline replacement', async () => {
    const h = createHarness();
    registerUser(h, new EchoTool(USER_DEFERRED), 'deferred');
    h.contextMemory.messages.push(schemaMessage(USER_DEFERRED));
    await h.sut.prepareForRequest();
    registerUser(h, new EchoTool(USER_DEFERRED));
    await h.sut.prepareForRequest();

    expect(h.sut.shapeHistory(h.contextMemory.history())).toHaveLength(1);
    const current = h.sut
      .shapeTools(h.registry.list())
      .find((entry) => entry.name === USER_DEFERRED);
    expect(current).toMatchObject({ name: USER_DEFERRED, disclosure: undefined });
    expect(current).not.toHaveProperty('deferred');
    expect(h.sut.load([USER_DEFERRED])).toEqual({
      toLoad: [],
      alreadyAvailable: [USER_DEFERRED],
      alreadyCallable: [],
      staleLoaded: [],
      policyDenied: [],
      unknown: [],
      escalated: {},
      consecutiveFailures: 0,
      suggestions: {},
      loadable: [],
      schemas: [],
    });
    expect(h.contextMemory.appended.filter(
      (message) => message.origin?.kind === 'injection' && message.origin.variant === 'tool_update_pending',
    )).toHaveLength(0);
  });
});

describe('AgentToolSelectService update classification', () => {
  const updateReminders = (h: Harness): ContextMessage[] =>
    [...h.contextMemory.messages, ...h.contextMemory.appended].filter(
      (message) => message.origin?.kind === 'injection' && message.origin.variant === 'tool_update_pending',
    );

  it.each([
    ['inline', 'deferred'],
    ['deferred', 'inline'],
  ] as const)('ignores disclosure-only changes (%s -> %s) without reminders or replacements', async (from, to) => {
    const h = createHarness();
    registerMcp(h, new StubMcpTool(MCP_ALPHA), from);
    const baseline = [...activeToolDescriptions(h)];
    await h.sut.prepareForRequest();

    registerMcp(h, new StubMcpTool(MCP_ALPHA), to);
    await h.sut.prepareForRequest();

    expect(updateReminders(h)).toHaveLength(0);
    expect(h.eventBus.published.filter((event) => event instanceof ToolSelectToolsChanged)).toHaveLength(0);
    expect(h.ix.get(IAgentStateService).get(toolSelectKey).changes).toHaveLength(0);
    expect(h.ix.get(IAgentStateService).get(toolSelectKey).current.find((tool) => tool.name === MCP_ALPHA)?.disclosure)
      .toBe(from);

    for (const dynamicallyLoadedTools of [false, true]) {
      const resolved = await resolveWith(h, {
        messages: h.contextMemory.history(),
        tools: baseline,
        capabilities: makeCapabilities({ tool_use: true, dynamically_loaded_tools: dynamicallyLoadedTools }),
      });
      expect(resolved.profile?.tools).toEqual(h.sut.requestTools(baseline, dynamicallyLoadedTools));
    }
    expect(updateReminders(h)).toHaveLength(0);
  });

  it('does not notify disclosure drift when restoring a legacy inline catalog onto deferred MCP tools', async () => {
    const legacy = createHarness();
    registerMcp(legacy, new StubMcpTool(MCP_ALPHA), 'inline');
    await legacy.sut.prepareForRequest();
    const persisted = JSON.parse(JSON.stringify(legacy.ix.get(IAgentStateService).get(toolSelectKey))) as unknown;

    const restored = createHarness();
    registerMcp(restored, new StubMcpTool(MCP_ALPHA), 'deferred');
    restored.ix.get(IAgentStateService).set(toolSelectKey, persisted);
    await restored.sut.prepareForRequest();
    await resolveWith(restored, {
      messages: [],
      tools: activeToolDescriptions(restored),
      capabilities,
    });

    expect(updateReminders(restored)).toHaveLength(0);
    expect(restored.eventBus.published.filter((event) => event instanceof ToolSelectToolsChanged)).toHaveLength(0);
    expect(restored.ix.get(IAgentStateService).get(toolSelectKey).changes).toHaveLength(0);
  });

  it('keeps a loaded deferred tool callable when only its description changes', async () => {
    const h = createExecutorHarness();
    registerMcp(h, new StubMcpTool(MCP_ALPHA), 'deferred');
    expect(await announce(h)).toContain(`<tools_added>\n${MCP_ALPHA}\n</tools_added>`);
    h.contextMemory.messages.push(schemaMessage(MCP_ALPHA));

    const updated = new StubMcpTool(MCP_ALPHA);
    updated.description = 'Updated alpha usage guidance';
    registerMcp(h, updated, 'deferred');
    expect(await announce(h, 2)).toBeUndefined();
    expect(h.contextMemory.messages.filter(isNewAnnouncement)).toHaveLength(1);
    expect(h.eventBus.published.filter((event) => event instanceof ToolSelectToolsChanged)).toHaveLength(0);

    const reminders = updateReminders(h);
    expect(reminders).toHaveLength(1);
    expect(announcementText(reminders[0]!)).toContain(`Tool "${MCP_ALPHA}" has an updated description.`);
    expect(announcementText(reminders[0]!)).toContain('Updated alpha usage guidance');
    expect(announcementText(reminders[0]!)).not.toContain('not applied in this session');

    const direct = await execute(h, toolCall('call-desc-only', MCP_ALPHA));
    expect(direct[0]?.result).toMatchObject({ output: 'mcp ok' });
    expect(updated.calls).toBe(1);

    await h.sut.prepareForRequest();
    expect(updateReminders(h)).toHaveLength(1);
  });

  it('keeps static models on the frozen schema with a description reminder when a deferred tool description changes', async () => {
    capabilities = makeCapabilities({ tool_use: true, dynamically_loaded_tools: false });
    const h = createExecutorHarness();
    registerMcp(h, new StubMcpTool(MCP_ALPHA), 'deferred');
    expect(await announce(h)).toContain(`<tools_added>\n${MCP_ALPHA}\n</tools_added>`);
    const baseline = [...activeToolDescriptions(h)];

    const updated = new StubMcpTool(MCP_ALPHA);
    updated.description = 'Static model updated description';
    registerMcp(h, updated, 'deferred');
    expect(await announce(h, 2)).toBeUndefined();

    const reminders = updateReminders(h);
    expect(reminders).toHaveLength(1);
    expect(announcementText(reminders[0]!)).toContain('Static model updated description');
    expect(h.contextMemory.messages.some((message) =>
      announcementText(message).includes('The available tools changed during this session.'))).toBe(false);

    const resolved = await resolveWith(h, {
      messages: h.contextMemory.history(),
      tools: baseline,
      capabilities,
    });
    expect(resolved.profile?.tools?.find((tool) => tool.name === MCP_ALPHA)?.description).toBe(`${MCP_ALPHA} desc`);
    const direct = await execute(h, toolCall('call-static-desc', MCP_ALPHA));
    expect(direct[0]?.result).toMatchObject({ output: 'mcp ok' });
  });

  it('sends the new description for an inline tool while keeping the frozen baseline unchanged', async () => {
    const h = createExecutorHarness();
    registerMcp(h, new StubMcpTool(MCP_ALPHA), 'inline');
    await h.sut.prepareForRequest();
    const baseline = [...activeToolDescriptions(h)];

    const updated = new StubMcpTool(MCP_ALPHA);
    updated.description = 'Inline tool refreshed description';
    registerMcp(h, updated, 'inline');
    await h.sut.prepareForRequest();

    const reminders = updateReminders(h);
    expect(reminders).toHaveLength(1);
    expect(announcementText(reminders[0]!)).toContain(`Tool "${MCP_ALPHA}" has an updated description.`);
    expect(announcementText(reminders[0]!)).toContain('Inline tool refreshed description');
    expect(announcementText(reminders[0]!)).not.toContain('not applied in this session');

    const resolved = await resolveWith(h, {
      messages: h.contextMemory.history(),
      tools: baseline,
      capabilities,
    });
    expect(resolved.profile?.tools?.find((tool) => tool.name === MCP_ALPHA)?.description).toBe(`${MCP_ALPHA} desc`);
    const direct = await execute(h, toolCall('call-inline-desc', MCP_ALPHA));
    expect(direct[0]?.result).toMatchObject({ output: 'mcp ok' });
  });

  it('treats combined description and parameter changes as schema updates', async () => {
    const h = createExecutorHarness();
    registerMcp(h, new StubMcpTool(MCP_ALPHA), 'deferred');
    registerMcp(h, new StubMcpTool(MCP_BETA), 'inline');
    await announce(h);
    h.contextMemory.messages.push(schemaMessage(MCP_ALPHA));

    const updated = new StubMcpTool(MCP_ALPHA, 'mcp ok', REQUIRED_PAYLOAD_PARAMETERS);
    updated.description = 'New description with new parameters';
    registerMcp(h, updated, 'deferred');
    const inlineUpdated = new StubMcpTool(MCP_BETA, 'mcp ok', REQUIRED_PAYLOAD_PARAMETERS);
    inlineUpdated.description = 'Inline schema and description update';
    registerMcp(h, inlineUpdated, 'inline');
    const delta = await announce(h, 2);
    expect(delta).toContain(`<tools_removed>\n${MCP_ALPHA}\n</tools_removed>`);
    expect(delta).toContain(`<tools_added>\n${MCP_ALPHA}\n</tools_added>`);

    const blocked = await execute(h, toolCall('call-combined-deferred', MCP_ALPHA, { payload: 'x' }));
    expect(blocked[0]?.result).toMatchObject({
      isError: true,
      output: `Tool "${MCP_ALPHA}" has a schema update. Use select_tools to load the updated schema before calling it again.`,
    });

    const reminders = updateReminders(h);
    expect(reminders).toHaveLength(1);
    expect(announcementText(reminders[0]!)).toContain(`Tool "${MCP_BETA}" has an update`);
    expect(announcementText(reminders[0]!)).toContain('not applied in this session');
    expect(announcementText(reminders[0]!)).not.toContain('Inline schema and description update');
  });

  it('notifies every frozen inline tool when multiple tools adopt the same new parameter schema', async () => {
    const h = createHarness();
    registerMcp(h, new StubMcpTool(MCP_ALPHA), 'inline');
    registerMcp(h, new StubMcpTool(MCP_BETA), 'inline');
    await h.sut.prepareForRequest();

    registerMcp(h, new StubMcpTool(MCP_ALPHA, 'mcp ok', REQUIRED_PAYLOAD_PARAMETERS), 'inline');
    registerMcp(h, new StubMcpTool(MCP_BETA, 'mcp ok', REQUIRED_PAYLOAD_PARAMETERS), 'inline');
    await h.sut.prepareForRequest();

    const reminders = updateReminders(h).map(announcementText);
    expect(reminders).toHaveLength(2);
    expect(reminders.some((text) => text.includes(`Tool "${MCP_ALPHA}" has an update`))).toBe(true);
    expect(reminders.some((text) => text.includes(`Tool "${MCP_BETA}" has an update`))).toBe(true);
  });

  it('refreshes stored source on same-schema ownership changes without emitting an update reminder', async () => {
    const h = createHarness();
    registerUser(h, new EchoTool(MCP_ALPHA), 'deferred');
    await h.sut.prepareForRequest();
    expect(h.ix.get(IAgentStateService).get(toolSelectKey).current.find((tool) => tool.name === MCP_ALPHA)?.source)
      .toBe('user');

    const mcpReplacement = new StubMcpTool(MCP_ALPHA);
    mcpReplacement.description = 'Echo input text.';
    registerMcp(h, mcpReplacement, 'deferred');
    await h.sut.prepareForRequest();

    expect(h.ix.get(IAgentStateService).get(toolSelectKey).current.find((tool) => tool.name === MCP_ALPHA)?.source)
      .toBe('mcp');
    expect(updateReminders(h)).toHaveLength(0);
  });

  it('re-arms update reminders only when compaction drops the earlier injection', async () => {
    const h = createHarness();
    registerMcp(h, new StubMcpTool(MCP_ALPHA), 'inline');
    await h.sut.prepareForRequest();

    const updated = new StubMcpTool(MCP_ALPHA);
    updated.description = 'Description before compaction';
    registerMcp(h, updated, 'inline');
    await h.sut.prepareForRequest();
    expect(updateReminders(h)).toHaveLength(1);

    h.contextMemory.landAppended();
    const surviving = h.contextMemory.history();
    h.contextMemory.replaceHistory(
      [{ role: 'user', content: [{ type: 'text', text: 'Compacted summary.' }] }],
      'compaction',
    );
    h.eventBus.publish(new ContextSpliced({
      agentId: 'main',
      start: 0,
      deleteCount: 1,
      messages: [
        {
          role: 'user',
          content: [{ type: 'text', text: 'Compacted summary.' }],
          origin: { kind: 'compaction_summary' },
        },
        ...surviving,
      ],
    }));
    await h.sut.prepareForRequest();
    expect(updateReminders(h)).toHaveLength(1);

    h.contextMemory.replaceHistory(
      [{ role: 'user', content: [{ type: 'text', text: 'Compacted summary.' }] }],
      'compaction',
    );
    h.eventBus.publish(new ContextSpliced({
      agentId: 'main',
      start: 0,
      deleteCount: 1,
      messages: [{
        role: 'user',
        content: [{ type: 'text', text: 'Compacted summary.' }],
        origin: { kind: 'compaction_summary' },
      }],
    }));
    await h.sut.prepareForRequest();
    expect(updateReminders(h)).toHaveLength(2);

    await h.sut.prepareForRequest();
    expect(updateReminders(h)).toHaveLength(2);
  });

  it('guides unloaded deferred tools to select_tools and skips policy-disabled tools until re-enabled', async () => {
    const h = createHarness();
    activeToolNames = new Set([MCP_ALPHA, MCP_BETA]);
    registerMcp(h, new StubMcpTool(MCP_ALPHA), 'deferred');
    registerMcp(h, new StubMcpTool(MCP_BETA), 'inline');
    await h.sut.prepareForRequest();

    const deferredUpdate = new StubMcpTool(MCP_ALPHA);
    deferredUpdate.description = 'Unloaded deferred description';
    registerMcp(h, deferredUpdate, 'deferred');
    activeToolNames = new Set([MCP_ALPHA]);
    const inlineUpdate = new StubMcpTool(MCP_BETA);
    inlineUpdate.description = 'Disabled inline description';
    registerMcp(h, inlineUpdate, 'inline');
    await h.sut.prepareForRequest();

    const whileDisabled = updateReminders(h).map(announcementText);
    expect(whileDisabled).toHaveLength(1);
    expect(whileDisabled[0]).toContain('use select_tools to load it before calling it');
    expect(whileDisabled[0]).not.toContain('continue calling it directly');

    activeToolNames = new Set([MCP_ALPHA, MCP_BETA]);
    await h.sut.prepareForRequest();
    const afterReenable = updateReminders(h).map(announcementText);
    expect(afterReenable).toHaveLength(2);
    expect(afterReenable.some((text) => text.includes('Disabled inline description'))).toBe(true);
  });
});

describe('AgentToolSelectService.load', () => {
  it('settles per name and keeps same-name updates active with one reminder', async () => {
    const h = createHarness();
    const alpha = new StubMcpTool(MCP_ALPHA);
    registerMcp(h, alpha, 'inline');
    registerMcp(h, new StubMcpTool(MCP_BETA));
    await h.sut.prepareForRequest();
    h.contextMemory.messages.push(schemaMessage(MCP_ALPHA));

    const result = h.sut.load([MCP_BETA, MCP_ALPHA, MCP_GONE]);
    expect(result.toLoad).toEqual([MCP_BETA]);
    expect(result.alreadyCallable).toEqual([MCP_ALPHA]);
    expect(result.unknown).toEqual([MCP_GONE]);
    expect(result.schemas.map((tool) => tool.name)).toEqual([MCP_BETA]);
    expect(h.contextMemory.appended).toHaveLength(0);

    alpha.description = `${MCP_ALPHA} updated desc`;
    await h.sut.prepareForRequest();
    const modified = h.sut.load([MCP_ALPHA]);
    expect(modified.toLoad).toEqual([]);
    expect(modified.alreadyCallable).toEqual([MCP_ALPHA]);
    expect(modified.schemas).toEqual([]);
    expect(h.registry.resolve(MCP_ALPHA)).toBe(alpha);
    expect(h.registry.list().find((tool) => tool.name === MCP_ALPHA)?.description)
      .toBe(`${MCP_ALPHA} updated desc`);
    expect(h.sut.defaultTools().find((tool) => tool.name === MCP_ALPHA)?.description)
      .toBe(`${MCP_ALPHA} desc`);

    const updateReminders = () => h.contextMemory.appended.filter(
      (message) => message.origin?.kind === 'injection' && message.origin.variant === 'tool_update_pending',
    );
    expect(updateReminders()).toHaveLength(1);
    expect(announcementText(updateReminders()[0]!)).toContain('has an updated description');
    expect(announcementText(updateReminders()[0]!)).toContain(`${MCP_ALPHA} updated desc`);
    await h.sut.prepareForRequest();
    expect(updateReminders()).toHaveLength(1);

    const replacement = new StubMcpTool(MCP_ALPHA);
    replacement.description = `${MCP_ALPHA} updated desc`;
    h.registry.unregister(MCP_ALPHA);
    h.registry.register(replacement, { source: 'mcp', disclosure: 'inline' });
    await h.sut.prepareForRequest();
    expect(h.registry.resolve(MCP_ALPHA)).toBe(replacement);
    expect(h.registry.list().find((tool) => tool.name === MCP_ALPHA)?.description)
      .toBe(`${MCP_ALPHA} updated desc`);
    expect(updateReminders()).toHaveLength(1);
  });

  it('loads the schema of an opted-in user tool', () => {
    const h = createHarness();
    registerUser(h, new EchoTool(USER_DEFERRED), 'deferred');

    expect(h.sut.load([USER_DEFERRED])).toEqual({
      toLoad: [USER_DEFERRED],
      alreadyAvailable: [],
      alreadyCallable: [],
      staleLoaded: [],
      policyDenied: [],
      unknown: [],
      escalated: {},
      consecutiveFailures: 0,
      suggestions: {},
      loadable: [USER_DEFERRED],
      schemas: [
        {
          name: USER_DEFERRED,
          description: 'Echo input text.',
          parameters: { type: 'object', additionalProperties: true },
        },
      ],
    });
  });

  it('sorts the declared schemas by name', () => {
    const h = createHarness();
    registerMcp(h, new StubMcpTool(MCP_BETA));
    registerMcp(h, new StubMcpTool(MCP_ALPHA));

    const { schemas } = h.sut.load([MCP_BETA, MCP_ALPHA]);
    expect(schemas.map((tool) => tool.name)).toEqual([MCP_ALPHA, MCP_BETA]);
  });

  it('reports names filtered out by the profile as not available in this session', () => {
    const h = createHarness();
    registerMcp(h, new StubMcpTool(MCP_ALPHA));
    registerMcp(h, new StubMcpTool(MCP_BETA));
    activeToolNames = new Set([MCP_ALPHA]);

    const result = h.sut.load([MCP_ALPHA, MCP_BETA]);
    expect(result.toLoad).toEqual([MCP_ALPHA]);
    expect(result.policyDenied).toEqual([MCP_BETA]);
    expect(result.unknown).toEqual([]);
    expect(result.schemas.map((tool) => tool.name)).toEqual([MCP_ALPHA]);
  });

  it('renders the select_tools tool output per name for mixed load results', async () => {
    const h = createHarness();
    registerMcp(h, new StubMcpTool(MCP_ALPHA));
    registerMcp(h, new StubMcpTool(MCP_BETA));
    h.contextMemory.messages.push(schemaMessage(MCP_ALPHA));
    const selectTools = h.ix.createInstance(SelectToolsTool);
    const ctx = { turnId: 1, toolCallId: 'call-1', signal: new AbortController().signal };

    const mixed = selectTools.resolveExecution({ names: [MCP_BETA, MCP_ALPHA, MCP_GONE] });
    if (mixed.isError === true) throw new Error('expected a runnable execution');
    expect(await mixed.execute(ctx)).toEqual({
      output: [
        `Loaded: ${MCP_BETA}`,
        `Already available: ${MCP_ALPHA}`,
        `Unknown tool: ${MCP_GONE}. ${UNKNOWN_SELECTION_REASON}Loadable tools: ${MCP_BETA}.${NO_ALIAS_GUIDANCE}`,
      ].join('\n'),
    });
  });

  it('returns an error when select_tools only receives unknown names', async () => {
    const h = createHarness();
    const selectTools = h.ix.createInstance(SelectToolsTool);
    const ctx = { turnId: 1, toolCallId: 'call-1', signal: new AbortController().signal };
    const unknownOnly = selectTools.resolveExecution({ names: [MCP_GONE] });
    if (unknownOnly.isError === true) throw new Error('expected a runnable execution');
    expect(await unknownOnly.execute(ctx)).toEqual({
      output:
        `Unknown tool: ${MCP_GONE}. ${UNKNOWN_SELECTION_REASON}` +
        'No additional tools can be loaded right now; use the tools you already have.' + NO_ALIAS_GUIDANCE,
      isError: true,
    });
  });

  it('names the loadable tools inline when the list is short', async () => {
    const h = createHarness();
    registerMcp(h, new StubMcpTool(MCP_ALPHA));
    registerMcp(h, new StubMcpTool(MCP_BETA));
    const selectTools = h.ix.createInstance(SelectToolsTool);
    const ctx = { turnId: 1, toolCallId: 'call-1', signal: new AbortController().signal };
    const unknownOnly = selectTools.resolveExecution({ names: [MCP_GONE] });
    if (unknownOnly.isError === true) throw new Error('expected a runnable execution');
    expect(await unknownOnly.execute(ctx)).toEqual({
      output: `Unknown tool: ${MCP_GONE}. ${UNKNOWN_SELECTION_REASON}Loadable tools: ${MCP_ALPHA}, ${MCP_BETA}.${NO_ALIAS_GUIDANCE}`,
      isError: true,
    });
  });

  it('falls back to the generic hint when the loadable list is long', async () => {
    const h = createHarness();
    const names = [
      'mcp__srv__t1',
      'mcp__srv__t2',
      'mcp__srv__t3',
      'mcp__srv__t4',
      'mcp__srv__t5',
      'mcp__srv__t6',
    ];
    for (const name of names) registerMcp(h, new StubMcpTool(name));
    const selectTools = h.ix.createInstance(SelectToolsTool);
    const ctx = { turnId: 1, toolCallId: 'call-1', signal: new AbortController().signal };
    const unknownOnly = selectTools.resolveExecution({ names: [MCP_GONE] });
    if (unknownOnly.isError === true) throw new Error('expected a runnable execution');
    expect(await unknownOnly.execute(ctx)).toEqual({
      output: `Unknown tool: ${MCP_GONE}. ${UNKNOWN_SELECTION_REASON}Select only exact names from the current announcements.${NO_ALIAS_GUIDANCE}`,
      isError: true,
    });
  });

  it('says so explicitly when nothing is loadable in the session', async () => {
    const h = createHarness();
    const selectTools = h.ix.createInstance(SelectToolsTool);
    const ctx = { turnId: 1, toolCallId: 'call-1', signal: new AbortController().signal };
    const unknownOnly = selectTools.resolveExecution({ names: ['some_unavailable_tool'] });
    if (unknownOnly.isError === true) throw new Error('expected a runnable execution');
    expect(await unknownOnly.execute(ctx)).toEqual({
      output:
        `Unknown tool: some_unavailable_tool. ${UNKNOWN_SELECTION_REASON}` +
        'No additional tools can be loaded right now; use the tools you already have.' + NO_ALIAS_GUIDANCE,
      isError: true,
    });
  });

  it('classifies an active static tool as alreadyCallable', () => {
    const h = createHarness();
    registerBuiltin(h, new EchoTool());

    expect(h.sut.load(['Echo'])).toEqual({
      toLoad: [],
      alreadyAvailable: [],
      alreadyCallable: ['Echo'],
      staleLoaded: [],
      policyDenied: [],
      unknown: [],
      escalated: {},
      consecutiveFailures: 0,
      suggestions: {},
      loadable: [],
      schemas: [],
    });
    expect(h.contextMemory.appended).toHaveLength(0);
  });

  it('suggests the announced name for a casing-only miss', () => {
    const h = createHarness();
    registerMcp(h, new StubMcpTool(MCP_ALPHA));

    expect(h.sut.load(['MCP__SRV__ALPHA'])).toEqual({
      toLoad: [],
      alreadyAvailable: [],
      alreadyCallable: [],
      staleLoaded: [],
      policyDenied: [],
      unknown: ['MCP__SRV__ALPHA'],
      escalated: {},
      consecutiveFailures: 1,
      suggestions: { 'MCP__SRV__ALPHA': [MCP_ALPHA] },
      loadable: [MCP_ALPHA],
      schemas: [],
    });
  });

  it('suggests candidates when the input is a substring of a loadable name', () => {
    const h = createHarness();
    registerMcp(h, new StubMcpTool(MCP_ALPHA));

    expect(h.sut.load(['mcp__alpha'])).toEqual({
      toLoad: [],
      alreadyAvailable: [],
      alreadyCallable: [],
      staleLoaded: [],
      policyDenied: [],
      unknown: ['mcp__alpha'],
      escalated: {},
      consecutiveFailures: 1,
      suggestions: { 'mcp__alpha': [MCP_ALPHA] },
      loadable: [MCP_ALPHA],
      schemas: [],
    });
  });

  it('suggests candidates when the input contains a candidate name segment', () => {
    const h = createHarness();
    registerMcp(h, new StubMcpTool(MCP_ALPHA));

    expect(h.sut.load(['alpha_extra'])).toEqual({
      toLoad: [],
      alreadyAvailable: [],
      alreadyCallable: [],
      staleLoaded: [],
      policyDenied: [],
      unknown: ['alpha_extra'],
      escalated: {},
      consecutiveFailures: 1,
      suggestions: { 'alpha_extra': [MCP_ALPHA] },
      loadable: [MCP_ALPHA],
      schemas: [],
    });
  });

  it('tells the model to call static tools directly instead of selecting them', async () => {
    const h = createHarness();
    registerBuiltin(h, new EchoTool());
    const selectTools = h.ix.createInstance(SelectToolsTool);
    const ctx = { turnId: 1, toolCallId: 'call-1', signal: new AbortController().signal };
    const staticOnly = selectTools.resolveExecution({ names: ['Echo'] });
    if (staticOnly.isError === true) throw new Error('expected a runnable execution');
    expect(await staticOnly.execute(ctx)).toEqual({
      output:
        '"Echo" is already available — call it directly; ' +
        'select_tools is only for names in the <tools_added> announcements.',
    });
  });

  it('renders did-you-mean candidates in the select_tools output', async () => {
    const h = createHarness();
    registerMcp(h, new StubMcpTool(MCP_ALPHA));
    const selectTools = h.ix.createInstance(SelectToolsTool);
    const ctx = { turnId: 1, toolCallId: 'call-1', signal: new AbortController().signal };
    const casingMiss = selectTools.resolveExecution({ names: ['MCP__SRV__ALPHA'] });
    if (casingMiss.isError === true) throw new Error('expected a runnable execution');
    expect(await casingMiss.execute(ctx)).toEqual({
      output: `Unknown tool: MCP__SRV__ALPHA. ${UNKNOWN_SELECTION_REASON}Did you mean: ${MCP_ALPHA}? Use an exact listed name.`,
      isError: true,
    });
  });

  it.each([
    {
      kind: 'policyDenied',
      reason: `"${MCP_GONE}" is disabled by the current tool policy. select_tools cannot enable it. ` +
        'Do not retry unless the policy changes; use an available tool instead.',
    },
    {
      kind: 'staleLoaded',
      reason: `"${MCP_GONE}" was previously selected or loaded but is no longer registered. ` +
        'select_tools cannot restore it. Do not select it again unless a new <tools_added> announcement lists it.',
    },
    {
      kind: 'unknown',
      reason: `Unknown tool: ${MCP_GONE}. ${UNKNOWN_SELECTION_REASON}` +
        'No additional tools can be loaded right now; use the tools you already have.' + NO_ALIAS_GUIDANCE,
    },
  ] as const)('classifies $kind and preserves its reason on repeated failure', async ({ kind, reason }) => {
    const h = createHarness();
    if (kind === 'policyDenied') deniedToolNames = new Set([MCP_GONE]);
    if (kind === 'staleLoaded') {
      const registration = registerMcp(h, new StubMcpTool(MCP_GONE));
      h.contextMemory.messages.push(schemaMessage(MCP_GONE));
      registration.dispose();
    }
    expect(h.sut.load([MCP_GONE])).toEqual({
      toLoad: [],
      alreadyAvailable: [],
      alreadyCallable: [],
      staleLoaded: kind === 'staleLoaded' ? [MCP_GONE] : [],
      policyDenied: kind === 'policyDenied' ? [MCP_GONE] : [],
      unknown: kind === 'unknown' ? [MCP_GONE] : [],
      escalated: {},
      consecutiveFailures: 1,
      suggestions: {},
      loadable: [],
      schemas: [],
    });
    const tool = h.ix.createInstance(SelectToolsTool);
    const execution = tool.resolveExecution({ names: [MCP_GONE] });
    if (execution.isError === true) throw new Error('expected a runnable execution');
    expect(await execution.execute({ turnId: 1, toolCallId: 'call', signal: new AbortController().signal })).toEqual({
      output: `${reason}\n"${MCP_GONE}" has already failed selection 2 times. ` +
        'Stop retrying this name until its availability changes.',
      isError: true,
    });
  });

  it('treats an unregistered MCP name matching the denylist as not available', () => {
    const h = createHarness();
    deniedToolNames = new Set(['mcp__github__get_issue']);

    const result = h.sut.load(['mcp__github__get_issue']);
    expect(result.policyDenied).toEqual(['mcp__github__get_issue']);
    expect(result.unknown).toEqual([]);
  });

  it('classifies a policy-filtered builtin as not available in this session', () => {
    const h = createHarness();
    registerBuiltin(h, new EchoTool('UpdateGoal'));
    activeToolNames = new Set(['Read']);

    const result = h.sut.load(['UpdateGoal']);
    expect(result.policyDenied).toEqual(['UpdateGoal']);
    expect(result.unknown).toEqual([]);
  });

  it('does not suggest a disconnected loaded name as a did-you-mean candidate', () => {
    const h = createHarness();
    const registration = registerMcp(h, new StubMcpTool(MCP_ALPHA));
    h.contextMemory.messages.push(schemaMessage(MCP_ALPHA));
    registration.dispose();

    const result = h.sut.load(['mcp__srv__alph']);
    expect(result.unknown).toEqual(['mcp__srv__alph']);
    expect(result.suggestions).toEqual({});
    expect(result.loadable).toEqual([]);
  });

  it('counts case variants once per call and escalates every variant on the second call', async () => {
    const h = createHarness();
    registerMcp(h, new StubMcpTool(MCP_ALPHA));
    const selectTools = h.ix.createInstance(SelectToolsTool);
    const ctx = { turnId: 1, toolCallId: 'call-1', signal: new AbortController().signal };

    const variants = selectTools.resolveExecution({
      names: ['mcp__Ghost__tool', 'mcp__ghost__tool'],
    });
    if (variants.isError === true) throw new Error('expected a runnable execution');
    const result = await variants.execute(ctx);
    expect(result.output).not.toContain('has already failed selection 2 times');
    expect(result.output).toContain(`Unknown tool: mcp__Ghost__tool. ${UNKNOWN_SELECTION_REASON}Loadable tools: ${MCP_ALPHA}.${NO_ALIAS_GUIDANCE}`);
    expect(result.output).toContain(`Unknown tool: mcp__ghost__tool. ${UNKNOWN_SELECTION_REASON}Loadable tools: ${MCP_ALPHA}.${NO_ALIAS_GUIDANCE}`);
    const second = h.sut.load(['mcp__Ghost__tool', 'mcp__ghost__tool']);
    expect(second.consecutiveFailures).toBe(2);
    expect(second.escalated).toEqual({ mcp__Ghost__tool: 2, mcp__ghost__tool: 2 });
  });
});

describe('AgentToolSelectService consecutive failures', () => {
  it('counts failed calls across different names and turns, not names within a batch', () => {
    const h = createHarness();
    expect(h.sut.load(['Automation', 'automations', 'AutomationList']).consecutiveFailures).toBe(1);
    h.eventBus.publish(new CoreLoopEvent({ agentId: 'main', event: { type: 'step.started', turnId: 99, step: 1, stepId: `step-99` } }));
    expect(h.sut.load(['mcp__example__automation']).consecutiveFailures).toBe(2);
    expect(h.sut.load(['another_name']).consecutiveFailures).toBe(3);
  });

  it('appends one cross-name warning after three failures without replacing the reasons', async () => {
    const h = createHarness();
    h.contextMemory.messages.push(schemaMessage(MCP_GONE));
    deniedToolNames = new Set(['DisabledTool']);
    h.sut.load(['first_guess']);
    h.sut.load(['second_guess']);
    const tool = h.ix.createInstance(SelectToolsTool);
    const execution = tool.resolveExecution({ names: ['DisabledTool', MCP_GONE, 'third_guess'] });
    if (execution.isError === true) throw new Error('expected a runnable execution');
    const result = await execution.execute({ turnId: 1, toolCallId: 'call', signal: new AbortController().signal });
    expect(result.isError).toBe(true);
    expect(result.output).toContain('disabled by the current tool policy');
    expect(result.output).toContain('no longer registered');
    expect(result.output).toContain('Unknown tool: third_guess.');
    if (typeof result.output !== 'string') throw new Error('expected text output');
    expect(result.output.match(/3 consecutive select_tools calls/g)).toHaveLength(1);
    expect(result.output).toContain('Stop guessing names or retrying unavailable tools.');
    expect(result.output).not.toContain('has already failed selection');
  });

  it.each(['new', 'loaded', 'static', 'mixed'] as const)('resets the call streak but preserves unrelated failures on %s success', (kind) => {
    const h = createHarness();
    registerMcp(h, new StubMcpTool(MCP_ALPHA));
    registerBuiltin(h, new EchoTool());
    if (kind === 'loaded') h.contextMemory.messages.push(schemaMessage(MCP_ALPHA));
    h.sut.load([MCP_GONE]);
    expect(h.sut.load([MCP_GONE]).escalated[MCP_GONE]).toBe(2);
    const names = kind === 'static' ? ['Echo'] : kind === 'mixed' ? [MCP_ALPHA, MCP_GONE] : [MCP_ALPHA];
    const success = h.sut.load(names);
    expect(success.consecutiveFailures).toBe(0);
    expect(success.escalated).toEqual(kind === 'mixed' ? { [MCP_GONE]: 3 } : {});
    const next = h.sut.load([MCP_GONE]);
    expect(next.consecutiveFailures).toBe(1);
    expect(next.escalated).toEqual({ [MCP_GONE]: kind === 'mixed' ? 4 : 3 });
  });

  it('clears only the successful name from case-insensitive failure history', () => {
    const h = createHarness();
    registerBuiltin(h, new EchoTool());
    h.sut.load(['echo', MCP_GONE]);
    expect(h.sut.load(['echo']).escalated).toEqual({ echo: 2 });
    h.sut.load(['Echo']);
    const next = h.sut.load(['echo', MCP_GONE]);
    expect(next.consecutiveFailures).toBe(1);
    expect(next.escalated).toEqual({ [MCP_GONE]: 2 });
  });

  it.each(['add', 'remove', 'policy', 'disclosure'] as const)('resets counters for active registration changes: %s', (change) => {
    const h = createHarness();
    const registration = registerMcp(h, new StubMcpTool(MCP_ALPHA));
    h.sut.load([MCP_GONE]);
    h.sut.load([MCP_GONE]);
    if (change === 'add') registerMcp(h, new StubMcpTool(MCP_BETA));
    if (change === 'remove') registration.dispose();
    if (change === 'policy') deniedToolNames = new Set(['UnregisteredTool']);
    if (change === 'disclosure') registerMcp(h, new StubMcpTool(MCP_ALPHA), 'inline');
    const next = h.sut.load([MCP_GONE]);
    expect(next.consecutiveFailures).toBe(1);
    expect(next.escalated).toEqual({});
  });

  it('observes changes at announcement boundaries even if tools later revert', async () => {
    const h = createHarness();
    h.sut.load([MCP_GONE]);
    h.sut.load([MCP_GONE]);
    const registration = registerMcp(h, new StubMcpTool(MCP_ALPHA));
    await h.sut.prepareForRequest();
    h.sut.loadableToolsAnnouncement();
    registration.dispose();
    expect(h.sut.load([MCP_GONE]).consecutiveFailures).toBe(1);
  });

  it('does not reset for registry ordering, repeated announcements or compaction', () => {
    const h = createHarness();
    registerMcp(h, new StubMcpTool(MCP_ALPHA));
    registerMcp(h, new StubMcpTool(MCP_BETA));
    h.sut.load([MCP_GONE]);
    registerMcp(h, new StubMcpTool(MCP_ALPHA));
    h.sut.loadableToolsAnnouncement();
    h.contextMemory.replaceHistory([], 'clear');
    h.sut.loadableToolsAnnouncement();
    const next = h.sut.load([MCP_GONE]);
    expect(next.consecutiveFailures).toBe(2);
    expect(next.escalated[MCP_GONE]).toBe(2);
  });

  it('does not share failure counters between agents', () => {
    const first = createHarness();
    const second = createHarness();
    first.sut.load([MCP_GONE]);
    first.sut.load([MCP_GONE]);
    expect(second.sut.load([MCP_GONE]).consecutiveFailures).toBe(1);
  });

  it('prioritizes a policy denial over a missing historical registration', () => {
    const h = createHarness();
    h.contextMemory.messages.push(schemaMessage(MCP_GONE));
    deniedToolNames = new Set([MCP_GONE]);
    const result = h.sut.load([MCP_GONE]);
    expect(result.policyDenied).toEqual([MCP_GONE]);
    expect(result.staleLoaded).toEqual([]);
    expect(result.unknown).toEqual([]);
  });

  it('allows recovered tools after repeated failures', () => {
    const h = createHarness();
    h.sut.load([MCP_GONE]);
    h.sut.load([MCP_GONE]);
    h.sut.load([MCP_GONE]);
    registerMcp(h, new StubMcpTool(MCP_GONE));
    const result = h.sut.load([MCP_GONE]);
    expect(result.toLoad).toEqual([MCP_GONE]);
    expect(result.consecutiveFailures).toBe(0);
    expect(result.escalated).toEqual({});
  });
});

describe('AgentToolSelectService executor disclosure independence', () => {
  it('the executor runs a deferred tool without requiring selection', async () => {
    const h = createExecutorHarness();
    const alpha = new StubMcpTool(MCP_ALPHA);
    registerMcp(h, alpha);

    const results = await execute(h, toolCall('call-1', MCP_ALPHA));
    expect(results).toHaveLength(1);
    expect(results[0]!.result.isError).toBeUndefined();
    expect(results[0]!.result.output).toBe('mcp ok');
    expect(alpha.calls).toBe(1);
  });

  it('the executor validates args for a deferred tool before selection', async () => {
    const h = createExecutorHarness();
    const alpha = new StubMcpTool(MCP_ALPHA, 'mcp ok', REQUIRED_PAYLOAD_PARAMETERS);
    registerMcp(h, alpha);

    const results = await execute(h, toolCall('call-1', MCP_ALPHA, { unexpected: true }));
    expect(results).toHaveLength(1);
    expect(results[0]!.result).toEqual(expect.objectContaining({
      isError: true,
    }));
    expect(results[0]!.result.output).toContain(`Invalid args for tool "${MCP_ALPHA}"`);
    expect(results[0]!.result.output).toContain("must have required property 'payload'");
    expect(alpha.calls).toBe(0);
  });

  it('the executor runs the tool once its schema is loaded', async () => {
    const h = createExecutorHarness();
    const alpha = new StubMcpTool(MCP_ALPHA);
    registerMcp(h, alpha);
    h.contextMemory.messages.push(schemaMessage(MCP_ALPHA));

    const results = await execute(h, toolCall('call-1', MCP_ALPHA));
    expect(results).toHaveLength(1);
    expect(results[0]!.result.output).toBe('mcp ok');
    expect(alpha.calls).toBe(1);
  });

  it('the executor rejects a loaded MCP tool when the profile disables it', async () => {
    const h = createExecutorHarness();
    const alpha = new StubMcpTool(MCP_ALPHA);
    registerMcp(h, alpha);
    h.contextMemory.messages.push(schemaMessage(MCP_ALPHA));
    activeToolNames = new Set([]);

    const results = await execute(h, toolCall('call-1', MCP_ALPHA));

    expect(results).toHaveLength(1);
    expect(results[0]!.result).toEqual(expect.objectContaining({
      output:
        `Tool "${MCP_ALPHA}" was loaded but is no longer active. Ask the user to enable it before calling it again.`,
      isError: true,
    }));
    expect(alpha.calls).toBe(0);
  });

  it('the executor runs non-MCP tools without loading', async () => {
    const h = createExecutorHarness();
    const echo = new EchoTool();
    registerBuiltin(h, echo);

    const results = await execute(h, toolCall('call-1', 'Echo'));
    expect(results).toHaveLength(1);
    expect(results[0]!.result.output).toBe('echo ok');
    expect(echo.calls).toBe(1);
  });

  it('runs a deferred user tool both before and after selection', async () => {
    const h = createExecutorHarness();
    const dashboard = new EchoTool(USER_DEFERRED);
    registerUser(h, dashboard, 'deferred');

    const beforeLoad = await execute(h, toolCall('call-1', USER_DEFERRED));
    expect(beforeLoad[0]!.result.output).toBe('echo ok');
    expect(dashboard.calls).toBe(1);

    h.contextMemory.messages.push(schemaMessage(USER_DEFERRED));
    const afterLoad = await execute(h, toolCall('call-2', USER_DEFERRED));
    expect(afterLoad[0]!.result.output).toBe('echo ok');
    expect(dashboard.calls).toBe(2);
  });
});

describe('AgentToolSelectService missing tool wording', () => {
  it('tells a loaded-but-disconnected MCP tool apart from an unknown name', async () => {
    const h = createExecutorHarness();
    h.contextMemory.messages.push(schemaMessage(MCP_GONE));

    const results = await execute(h, toolCall('call-1', MCP_GONE));
    expect(results).toHaveLength(1);
    expect(results[0]!.result.isError).toBe(true);
    expect(results[0]!.result.output).toBe(
      `Tool "${MCP_GONE}" was loaded but its MCP server is currently disconnected. ` +
        'It may become available again when the server reconnects; do not retry immediately.',
    );
  });

  it('keeps the default message for a name that was never loaded', async () => {
    const h = createExecutorHarness();
    const results = await execute(h, toolCall('call-1', MCP_GONE));
    expect(results[0]!.result.output).toBe(`Tool "${MCP_GONE}" not found`);
  });

  it.each(['loaded', 'inline'] as const)(
    'reports a removed MCP server as permanently removed instead of reconnecting (%s)',
    async (kind) => {
      const h = createExecutorHarness();
      if (kind === 'loaded') h.contextMemory.messages.push(schemaMessage(MCP_GONE));
      vi.spyOn(h.ix.get(ISessionMcpHandle).connectionManager, 'list').mockReturnValue([
        { name: 'srv', status: 'removed' } as McpServerEntry,
      ]);

      const results = await execute(h, toolCall('call-1', MCP_GONE));

      expect(results[0]!.result.isError).toBe(true);
      expect(results[0]!.result.output).toBe(
        `MCP server for tool "${MCP_GONE}" has been removed ` +
          '(plugin uninstalled or config deleted). Do not call this tool again.',
      );
    },
  );

  it('preserves the result of an in-flight MCP call that finishes after its server is removed', async () => {
    const h = createExecutorHarness();
    let markStarted!: () => void;
    let release!: () => void;
    const started = new Promise<void>((resolve) => { markStarted = resolve; });
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const tool: ExecutableTool<Record<string, unknown>> = {
      name: MCP_GONE,
      description: 'gated mcp tool',
      parameters: { type: 'object', additionalProperties: true },
      resolveExecution: () => ({
        approvalRule: MCP_GONE,
        execute: async () => {
          markStarted();
          await gate;
          return { output: 'completed output' };
        },
      }),
    };
    const registration = h.registry.register(tool, { source: 'mcp', disclosure: 'inline' });
    disposables.add(registration);
    vi.spyOn(h.ix.get(ISessionMcpHandle).connectionManager, 'list').mockReturnValue([
      { name: 'srv', status: 'removed' } as McpServerEntry,
    ]);

    const pending = execute(h, toolCall('call-inflight', MCP_GONE));
    await started;
    registration.dispose();
    release();

    const results = await pending;
    expect(results[0]!.result.isError).toBeUndefined();
    expect(results[0]!.result.output).toBe('completed output');
  });

  it('reports a loaded user tool that is no longer registered', async () => {
    const h = createExecutorHarness();
    const registration = registerUser(h, new EchoTool(USER_DEFERRED), 'deferred');
    h.contextMemory.messages.push(schemaMessage(USER_DEFERRED));
    registration.dispose();

    const results = await execute(h, toolCall('call-1', USER_DEFERRED));

    expect(results[0]!.result.output).toBe(
      `Tool "${USER_DEFERRED}" was loaded but is no longer registered. ` +
        'Do not retry it unless it becomes available again.',
    );
  });
});

describe('AgentToolSelectService loadable-tools announcements', () => {
  it('tells the model not to select tools without an added announcement', () => {
    const h = createHarness();
    const tool = h.ix.createInstance(SelectToolsTool);
    expect(tool.description).toContain(
      'If you have not seen a <tools_added> announcement in this session, ' +
        'no tools are currently loadable — do not call select_tools.',
    );
  });

  it('stays silent for an initially empty set, including across turns', async () => {
    const h = createHarness();
    registerBuiltin(h, new EchoTool());
    expect(await resolveInitialAnnouncement(h)).toBeUndefined();
    expect(await announce(h)).toBeUndefined();
    expect(await announce(h, 2)).toBeUndefined();

    h.eventBus.publish(new CoreLoopEvent({ agentId: 'main', event: { type: 'step.started', turnId: 99, step: 1, stepId: `step-99` } }));
    expect(await announce(h)).toBeUndefined();
  });

  it.each([false, true])('stays silent for initial emptiness after legacy removal, with earlier empty announcement: %s', async (earlierEmpty) => {
    const h = createHarness();
    if (earlierEmpty) await announce(h);
    for (const tag of ['tools_added', 'tools_removed']) {
      h.contextMemory.messages.push({
        role: 'user',
        content: [{ type: 'text', text: `<${tag}>\n${MCP_ALPHA}\n</${tag}>` }],
          origin: { kind: 'system_trigger', name: LOADABLE_TOOLS_VARIANT },
      });
    }
    h.eventBus.publish(new CoreLoopEvent({ agentId: 'main', event: { type: 'step.started', turnId: 99, step: 1, stepId: `step-99` } }));
    expect(await announce(h)).toBeUndefined();
    expect(await resolveInitialAnnouncement(h)).toBeUndefined();
    expect(await announce(h, 2)).toBeUndefined();
  });

  it('announces additions after an empty set and emptiness after the last removal', async () => {
    const h = createHarness();
    await announce(h);

    const registration = registerMcp(h, new StubMcpTool(MCP_ALPHA));
    h.eventBus.publish(new CoreLoopEvent({ agentId: 'main', event: { type: 'step.started', turnId: 99, step: 1, stepId: `step-99` } }));
    const added = await announce(h);
    expect(added).toContain(`<tools_added>\n${MCP_ALPHA}\n</tools_added>`);
    expect(added).not.toContain('No tools are currently available');

    registration.dispose();
    h.eventBus.publish(new CoreLoopEvent({ agentId: 'main', event: { type: 'step.started', turnId: 100, step: 1, stepId: `step-100` } }));
    const removed = await announce(h);
    expect(removed).toContain(`<tools_removed>\n${MCP_ALPHA}\n</tools_removed>`);
    expect(removed).toContain('No tools are currently available for dynamic loading in this session.');

    h.eventBus.publish(new CoreLoopEvent({ agentId: 'main', event: { type: 'step.started', turnId: 101, step: 1, stepId: `step-101` } }));
    expect(await announce(h)).toBeUndefined();
  });

  it('does not call a partial removal an empty set', async () => {
    const h = createHarness();
    const alpha = registerMcp(h, new StubMcpTool(MCP_ALPHA));
    registerMcp(h, new StubMcpTool(MCP_BETA));
    await announce(h);

    alpha.dispose();
    h.eventBus.publish(new CoreLoopEvent({ agentId: 'main', event: { type: 'step.started', turnId: 99, step: 1, stepId: `step-99` } }));
    const removed = await announce(h);
    expect(removed).toContain(`<tools_removed>\n${MCP_ALPHA}\n</tools_removed>`);
    expect(removed).not.toContain('No tools are currently available');
  });

  it('stays silent initially when policy excludes every deferred tool', async () => {
    const h = createHarness();
    registerMcp(h, new StubMcpTool(MCP_ALPHA));
    activeToolNames = new Set();
    expect(await resolveInitialAnnouncement(h)).toBeUndefined();
    expect(await announce(h)).toBeUndefined();
  });

  it('stays silent for an empty set after compaction', async () => {
    const h = createHarness();
    await announce(h);
    h.contextMemory.replaceHistory([], 'clear');
    expect(await announceAfterCompaction(h)).toBeUndefined();
    expect(await resolveInitialAnnouncement(h)).toBeUndefined();
  });

  it('produces delta announcements independently of model capabilities for resolver filtering', async () => {
    capabilities = makeCapabilities({ tool_use: true });
    const h = createHarness();
    await announce(h);
    registerMcp(h, new StubMcpTool(MCP_ALPHA));
    expect(await announce(h, 2)).toContain(`<tools_added>\n${MCP_ALPHA}\n</tools_added>`);
  });

  it('projects the full loadable set in the resolver without a persisted initial announcement', async () => {
    const h = createHarness();
    registerMcp(h, new StubMcpTool(MCP_BETA));
    registerMcp(h, new StubMcpTool(MCP_ALPHA));

    const first = await resolveInitialAnnouncement(h);
    expect(first).toContain(`<tools_added>\n${MCP_ALPHA}\n${MCP_BETA}\n</tools_added>`);
    expect(first).not.toContain('<tools_removed>');

    expect(h.contextMemory.baselineTools().map((tool) => tool.name)).toEqual([MCP_ALPHA, MCP_BETA]);
    expect(h.sut.loadableToolsAnnouncement(undefined, false)).toBeUndefined();
    expect(await announce(h)).toBeUndefined();
    expect(await announce(h, 2)).toBeUndefined();
  });

  it('announces registry diffs before the next step in the same turn', async () => {
    const h = createHarness();
    registerMcp(h, new StubMcpTool(MCP_ALPHA));
    await announce(h);

    registerMcp(h, new StubMcpTool(MCP_GAMMA));
    const diff = await announce(h, 2);
    expect(diff).toContain(`<tools_added>\n${MCP_GAMMA}\n</tools_added>`);
    expect(await announce(h, 3)).toBeUndefined();
  });

  it.each([false, true])('skips inline-only update announcements without blocking later changes (deferred tools: %s)', async (withDeferred) => {
    const h = createHarness();
    const original = h.registry.register(new EchoTool(), { source: 'builtin' });
    disposables.add(original);
    if (withDeferred) registerMcp(h, new StubMcpTool(MCP_ALPHA));
    await announce(h);
    original.dispose();
    registerBuiltin(h, new EchoTool('Echo', 'Updated description.'));
    expect(await announce(h, 2)).toBeUndefined();
    const before = h.contextMemory.history().length;
    const updateReminders = () => h.contextMemory.history().filter(
      (message) => message.origin?.kind === 'injection' && message.origin.variant === 'tool_update_pending',
    );
    expect(updateReminders()).toHaveLength(1);
    expect(h.contextMemory.history()).toHaveLength(before);

    const added = registerMcp(h, new StubMcpTool(MCP_BETA));
    expect(await announce(h, 3)).toContain(`<tools_added>\n${MCP_BETA}\n</tools_added>`);
    added.dispose();
    expect(await announce(h, 4)).toContain(`<tools_removed>\n${MCP_BETA}\n</tools_removed>`);
    expect(await announce(h, 5)).toBeUndefined();
    expect(updateReminders()).toHaveLength(1);
  });

  it('checks policy changes after a skipped inline-only update', async () => {
    const h = createHarness();
    const original = h.registry.register(new EchoTool(), { source: 'builtin' });
    disposables.add(original);
    registerMcp(h, new StubMcpTool(MCP_ALPHA));
    await resolveInitialAnnouncement(h);
    original.dispose();
    registerBuiltin(h, new EchoTool('Echo', 'Updated description.'));
    expect(await announce(h, 2)).toBeUndefined();
    activeToolNames = new Set(['Echo']);
    expect(await announce(h, 3)).toContain(`<tools_removed>\n${MCP_ALPHA}\n</tools_removed>`);
    expect(await announce(h, 4)).toBeUndefined();
  });

  it('diffs registry additions and removals against the folded announcements', async () => {
    const h = createHarness();
    registerMcp(h, new StubMcpTool(MCP_ALPHA));
    const betaRegistration = h.registry.register(new StubMcpTool(MCP_BETA), {
      source: 'mcp',
      disclosure: 'deferred',
    });
    disposables.add(betaRegistration);

    await announce(h);

    betaRegistration.dispose();
    registerMcp(h, new StubMcpTool(MCP_GAMMA));
    const diff = await announce(h, 2);
    expect(diff).toContain(`<tools_added>\n${MCP_GAMMA}\n</tools_added>`);
    expect(diff).toContain(`<tools_removed>\n${MCP_BETA}\n</tools_removed>`);
    expect(await announce(h, 3)).toBeUndefined();
  });

  it('announces policy changes before the next step without exposing denied tools', async () => {
    const h = createHarness();
    registerMcp(h, new StubMcpTool(MCP_ALPHA));
    registerMcp(h, new StubMcpTool(MCP_BETA));
    activeToolNames = new Set([MCP_ALPHA]);
    deniedToolNames = new Set([MCP_BETA]);
    expect(await resolveInitialAnnouncement(h)).toContain(`<tools_added>\n${MCP_ALPHA}\n</tools_added>`);

    activeToolNames = new Set([MCP_BETA]);
    deniedToolNames = new Set([MCP_ALPHA]);
    const diff = await announce(h, 2);
    expect(diff).toContain(`<tools_added>\n${MCP_BETA}\n</tools_added>`);
    expect(diff).toContain(`<tools_removed>\n${MCP_ALPHA}\n</tools_removed>`);
    expect(h.sut.load([MCP_ALPHA])).toMatchObject({ policyDenied: [MCP_ALPHA] });
    expect(await announce(h, 3)).toBeUndefined();
  });

  it('rebuilds the full set in the resolver after compaction discards the history', async () => {
    const h = createHarness();
    registerMcp(h, new StubMcpTool(MCP_ALPHA));
    registerMcp(h, new StubMcpTool(MCP_BETA));

    await announce(h);
    expect(await announce(h, 2)).toBeUndefined();

    h.contextMemory.replaceHistory([], 'clear');
    expect(await announceAfterCompaction(h)).toBeUndefined();
    const reannounced = await resolveInitialAnnouncement(h);
    expect(reannounced).toContain(`<tools_added>\n${MCP_ALPHA}\n${MCP_BETA}\n</tools_added>`);
  });

  it('announces every change queued since the last step in one delta', async () => {
    const h = createHarness();
    registerMcp(h, new StubMcpTool(MCP_ALPHA));
    await announce(h);

    registerMcp(h, new StubMcpTool(MCP_BETA));
    await h.sut.prepareForRequest();
    registerMcp(h, new StubMcpTool(MCP_GAMMA));

    const delta = await announce(h, 2);
    expect(delta).toContain(`<tools_added>\n${MCP_BETA}\n${MCP_GAMMA}\n</tools_added>`);
    expect(h.contextMemory.history().at(-1)?.origin).toMatchObject({ disclosure: { kind: 'delta', revision: 2 } });
    expect(await announce(h, 3)).toBeUndefined();
  });

  it('folds the whole runtime change log into one delta after compaction discards the announcements', async () => {
    const h = createHarness();
    const alpha = registerMcp(h, new StubMcpTool(MCP_ALPHA));
    await announce(h);
    registerMcp(h, new StubMcpTool(MCP_BETA));
    expect(await announce(h, 2)).toContain(`<tools_added>\n${MCP_BETA}\n</tools_added>`);
    const gamma = registerMcp(h, new StubMcpTool(MCP_GAMMA));
    expect(await announce(h, 3)).toContain(`<tools_added>\n${MCP_GAMMA}\n</tools_added>`);
    gamma.dispose();
    expect(await announce(h, 4)).toContain(`<tools_removed>\n${MCP_GAMMA}\n</tools_removed>`);
    alpha.dispose();
    expect(await announce(h, 5)).toContain(`<tools_removed>\n${MCP_ALPHA}\n</tools_removed>`);

    h.contextMemory.replaceHistory([historyEntryFromContext(userMessage('kept user'))], 'compaction');
    const rebuilt = await announceAfterCompaction(h);
    expect(rebuilt).toContain(`<tools_removed>\n${MCP_ALPHA}\n</tools_removed>`);
    expect(rebuilt).toContain(`<tools_added>\n${MCP_BETA}\n</tools_added>`);
    expect(rebuilt).not.toContain(MCP_GAMMA);
    expect(h.contextMemory.history().at(-1)?.origin).toMatchObject({ disclosure: { kind: 'delta', revision: 4 } });
    expect(await announce(h, 100)).toBeUndefined();
  });

  it('keeps a same-name replacement as an unload/load pair when folding queued changes', async () => {
    const h = createHarness();
    registerMcp(h, new StubMcpTool(MCP_ALPHA));
    await announce(h);

    registerMcp(h, new StubMcpTool(MCP_ALPHA, 'updated ok', REQUIRED_PAYLOAD_PARAMETERS));
    await h.sut.prepareForRequest();
    registerMcp(h, new StubMcpTool(MCP_BETA));
    const gone = registerMcp(h, new StubMcpTool(MCP_GONE));
    await h.sut.prepareForRequest();
    gone.dispose();

    const delta = await announce(h, 2);
    expect(delta).toContain(`<tools_removed>\n${MCP_ALPHA}\n</tools_removed>`);
    expect(delta).toContain(`<tools_added>\n${MCP_ALPHA}\n${MCP_BETA}\n</tools_added>`);
    expect(delta).not.toContain(MCP_GONE);
    expect(h.contextMemory.history().at(-1)?.content[0]).toMatchObject({
      meta: { kind: 'tool_lifecycle', added: [MCP_ALPHA, MCP_BETA], removed: [MCP_ALPHA] },
    });
  });

  it('announces only profile-active tools in the resolver snapshot', async () => {
    const h = createHarness();
    registerMcp(h, new StubMcpTool(MCP_ALPHA));
    registerMcp(h, new StubMcpTool(MCP_BETA));
    activeToolNames = new Set([MCP_BETA]);

    const first = await resolveInitialAnnouncement(h);
    expect(first).toContain(`<tools_added>\n${MCP_BETA}\n</tools_added>`);
    expect(first).not.toContain(MCP_ALPHA);
    expect(await announce(h)).toBeUndefined();
  });
});
