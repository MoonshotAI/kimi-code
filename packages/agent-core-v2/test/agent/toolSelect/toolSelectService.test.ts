import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { produce } from 'immer';

import { DisposableStore, toDisposable, type IDisposable } from '#/_base/di/lifecycle';
import {
  createServices,
  type ServiceRegistration,
  type TestInstantiationService,
} from '#/_base/di/test';
import { ContextSpliced } from '#/agent/contextMemory/contextEvents';
import { IAgentContextMemoryService } from '#/agent/contextMemory/contextMemory';
import { type UndoCut } from '#/agent/contextMemory/contextOps';
import { type LoopRecordedEvent } from '#/agent/contextMemory/loopEventFold';
import { type ContextMessage } from '#/agent/contextMemory/types';
import {
  CompactionCancelled,
  CompactionCompleted,
  FullCompactionBegin,
} from '#/agent/fullCompaction/compactionOps';
import {
  IAgentLoopService,
  type AfterStepContext,
  type BeforeStepContext,
  type LoopNotifyHandle,
  type LoopSnapshot,
  type PromptSubmitContext,
} from '#/agent/loop/loop';
import { TurnStarted } from '#/agent/loop/turnEvents';
import { IAgentMcpService } from '#/agent/mcp/mcp';
import { IAgentProfileService } from '#/agent/profile/profile';
import { IAgentStateService } from '#/agent/state/agentState';
import { IAgentScopeContext, makeAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import {
  IAgentToolExecutorService,
  type ToolExecutionResult,
} from '#/agent/toolExecutor/toolExecutor';
import { AgentToolExecutorService } from '#/agent/toolExecutor/toolExecutorService';
import { IAgentTaskOutputService } from '#/agent/task/taskOutput';
import { stubTaskOutputService } from '../toolExecutor/stubs';
import { IAgentToolPolicyService } from '#/agent/toolPolicy/toolPolicy';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { AgentToolRegistryService } from '#/agent/toolRegistry/toolRegistryService';
import { SelectToolsTool } from '#/agent/tools/select-tools/selectToolsTool';
import {
  DYNAMIC_TOOL_SCHEMA_VARIANT,
  LOADABLE_TOOLS_VARIANT,
  RETRIEVED_TOOLS_VARIANT,
} from '#/agent/toolSelect/dynamicTools';
import { IAgentToolSelectService, SELECT_TOOLS_TOOL_NAME } from '#/agent/toolSelect/toolSelect';
import {
  ToolSelectInitialized,
  ToolSelectToolsChanged,
  toolSelectKey,
} from '#/agent/toolSelect/toolSelectOps';
import { IAgentToolSelectAnnouncementsService } from '#/agent/toolSelect/toolSelectAnnouncements';
import { AgentToolSelectAnnouncementsService } from '#/agent/toolSelect/toolSelectAnnouncementsService';
import { IAgentToolSelectSchemasService } from '#/agent/toolSelect/toolSelectSchemas';
import { AgentToolSelectSchemasService } from '#/agent/toolSelect/toolSelectSchemasService';
import { AgentToolSelectService } from '#/agent/toolSelect/toolSelectService';
import { IConfigService } from '#/app/config/config';
import { Event2, type Event2Class } from '#/app/event/event2';
import { IEventBus } from '#/app/event/eventBus';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { IAgentReminderService } from '#/features/reminder/reminderService';
import { OrderedHookSlot } from '#/hooks';
import { type ModelCapability } from '#/llm-adapter/contract/capability';
import { McpConnectionManager } from '#/mcpCore/connection-manager';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { type ExecutableTool, type ToolDisclosure, type ToolExecution } from '#/tool/toolContract';
import { ISessionMcpHandle } from '#/session/mcp/sessionMcpHandle';
import { IWireService } from '#/wire/wire';
import type { ToolDescription as Tool, ToolCall } from '#human/llm/message';
import { kimiOpenAIProtocol } from '@moonshot-ai/core/llm/builtin/provider/kimi/protocol';

import { registerLogServices } from '../../_base/log/stubs';
import { stubConfigService } from '../../app/config/stubs';
import { recordingTelemetry, type TelemetryRecord } from '../../app/telemetry/stubs';
import { createReminderHarness } from '../../features/reminder/stubs';
import { registerStateServices } from '../../state/stubs';
import { stubToolExecutor, stubWire } from '../loop/stubs';
import { registerToolResultTruncationServices } from '../toolResultTruncation/stubs';

function toolsOf(message: ContextMessage | undefined): readonly Tool[] | undefined {
  return message?.role === 'system' ? message.tools : undefined;
}

const MCP_ALPHA = 'mcp__srv__alpha';
const MCP_BETA = 'mcp__srv__beta';
const MCP_GAMMA = 'mcp__srv__gamma';
const MCP_GONE = 'mcp__srv__gone';
const USER_DEFERRED = 'dashboard_create';
const USER_INLINE = 'echo_inline';
const RUNTIME_INLINE = 'runtime_inline';
const RUNTIME_UNDECLARED = 'runtime_undeclared';
const UNKNOWN_SELECTION_REASON =
  'This name is not in the current loadable tool list. ' +
  'Call select_tools with a query to search by capability, then load an exact name; ' +
  'or use an available tool. ';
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
let telemetryRecords: TelemetryRecord[];

beforeEach(() => {
  disposables = new DisposableStore();
  capabilities = makeCapabilities({ tool_use: true, dynamically_loaded_tools: true });
  activeToolNames = undefined;
  disclosureToolActive = true;
  deniedToolNames = new Set();
  telemetryRecords = [];
});

afterEach(() => disposables.dispose());

function makeCapabilities(
  overrides: {
    readonly tool_use?: boolean;
    readonly dynamically_loaded_tools?: boolean;
  } = {},
): ModelCapability {
  return {
    image_in: false,
    video_in: false,
    audio_in: false,
    thinking: false,
    tool_use: overrides.tool_use ?? false,
    max_context_tokens: 128_000,
    dynamically_loaded_tools: overrides.dynamically_loaded_tools,
  };
}

function toolCall(id: string, name: string, args: unknown = {}): ToolCall {
  return { type: 'function', id, name, arguments: JSON.stringify(args) };
}

function userMessage(text: string): ContextMessage {
  return { role: 'user', content: [{ type: 'text', text }], toolCalls: [] };
}

function schemaMessage(...names: string[]): ContextMessage {
  return {
    role: 'system',
    content: [],
    toolCalls: [],
    tools: names.map((name) => ({
      name,
      description: name.startsWith('mcp__') ? `${name} desc` : 'Echo input text.',
      parameters: { type: 'object', additionalProperties: true },
    })),
    origin: { kind: 'injection', variant: DYNAMIC_TOOL_SCHEMA_VARIANT },
  };
}

class StubMcpTool implements ExecutableTool<Record<string, unknown>> {
  readonly description: string;
  calls = 0;
  readonly parameters: Record<string, unknown>;

  constructor(
    readonly name: string,
    private readonly output: string = 'mcp ok',
    parameters?: Record<string, unknown>,
    description?: string,
  ) {
    this.description = description ?? `${name} desc`;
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

  constructor(
    readonly name = 'Echo',
    readonly description = 'Echo input text.',
  ) {}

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
    const type =
      typeof typeOrHandler === 'string' ? typeOrHandler : (typeOrHandler as Event2Class).type;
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

class FakeLoopService {
  readonly _serviceBrand = undefined;

  get requester(): never { return undefined as never; }
  async start(_t?: readonly unknown[]): Promise<void> {}
  readonly started = false;
  readonly hasPersistedState = false;
  baselineTools(): never[] { return []; }
  update(_c: unknown): void {}
  history(): readonly never[] { return []; }
  historyRevision(): number { return 0; }
  replaceHistory(_m: readonly unknown[], _r?: string, _a?: () => void): boolean { return false; }
  async initializeHistory(_m: readonly unknown[]): Promise<void> {}
  async close(): Promise<void> {}
  async retry(): Promise<never> { return undefined as never; }
  abortTool(_i: string, _r?: unknown): void {}
  detachTool(_t: unknown, _x?: string): void {}
  suppressTaskNotifications(_i: readonly string[]): void {}
  addActiveTool(_n: string): void {}
  removeActiveTool(_n: string): void {}
  remind(..._m: readonly unknown[]): void {}

  flushReminders(): void {}
  registerToolBatchStarting(_h: unknown): { dispose(): void } { return { dispose() {} }; }
  async notifyClient(_i: unknown): Promise<never> { return undefined as never; }

  readonly hooks: IAgentLoopService['hooks'] = {
    onWillBeginStep: new OrderedHookSlot<BeforeStepContext>(),
    onDidFinishStep: new OrderedHookSlot<AfterStepContext>(),
    onBeforeSubmitPrompt: new OrderedHookSlot<PromptSubmitContext>(),
  };

  submit(): never {
    throw new Error('unused in this suite');
  }

  steer(): never {
    throw new Error('unused in this suite');
  }

  cancel(): never {
    throw new Error('unused in this suite');
  }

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

  promptHandle(): never {
    throw new Error('unused in this suite');
  }

  notify(): LoopNotifyHandle {
    throw new Error('unused in this suite');
  }

  tryAcquireQuiescence(): IDisposable | undefined {
    return toDisposable(() => {});
  }

  tryAcquireHistorySnapshot(): IDisposable | undefined {
    return toDisposable(() => {});
  }

  buildAttachBundle(): never {
    throw new Error('unused in this suite');
  }

  attachEngine(): never {
    throw new Error('unused in this suite');
  }

  async resetMachineEngine(): Promise<void> {}

  async settled(): Promise<undefined> {
    return undefined;
  }

  registerLoopErrorHandler(): IDisposable {
    throw new Error('unused in this suite');
  }
}

class FakeContextMemory implements IAgentContextMemoryService {
  readonly _serviceBrand = undefined;
  readonly entries: ContextMessage[] = [];
  readonly appended: ContextMessage[] = [];

  history(): readonly ContextMessage[] {
    return this.entries;
  }

  get(): readonly ContextMessage[] {
    return this.entries;
  }

  prefixRevision(): number {
    return 0;
  }

  append(...messages: readonly ContextMessage[]): void {
    this.appended.push(...messages);
  }

  appendLoopEvent(_event: LoopRecordedEvent): void {
    throw new Error('unused in this suite');
  }

  publishTrailingRemoval(): boolean {
    return false;
  }

  clear(): void {
    this.entries.length = 0;
    this.appended.length = 0;
  }

  undo(): UndoCut {
    throw new Error('unused in this suite');
  }

  applyCompaction(): never {
    throw new Error('unused in this suite');
  }

  landAppended(): void {
    this.entries.push(...this.appended);
    this.appended.length = 0;
  }

  landAnnouncement(content: string): void {
    this.entries.push({
      role: 'user',
      content: [{ type: 'text', text: `<system-reminder>\n${content.trim()}\n</system-reminder>` }],
      toolCalls: [],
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
  reg.defineInstance(ITelemetryService, recordingTelemetry(telemetryRecords));
  reg.defineInstance(IAgentLoopService, loop as unknown as IAgentLoopService);
  reg.definePartialInstance(IAgentMcpService, {
    waitForInitialLoad: () => Promise.resolve(),
  });
  reg.definePartialInstance(ISessionMcpHandle, {
    ready: Promise.resolve(),
    connectionManager: new McpConnectionManager(),
  });
  reg.defineInstance(IConfigService, stubConfigService());
  reg.defineInstance(IAgentContextMemoryService, contextMemory);
  reg.defineInstance(
    IAgentScopeContext,
    makeAgentScopeContext({ agentId: 'main', agentScope: 'agents/main', generation: 1 }),
  );
  reg.definePartialInstance(IAgentProfileService, {
    getModelCapabilities: () => capabilities,
  });
  reg.definePartialInstance(IAgentToolPolicyService, {
    isToolActive: (name: string) => activeToolNames === undefined || activeToolNames.has(name),
    isToolDenied: (name: string) => deniedToolNames.has(name),
    getPolicyFingerprint: () =>
      JSON.stringify([
        activeToolNames === undefined ? null : [...activeToolNames].toSorted(),
        [...deniedToolNames].toSorted(),
      ]),
    isToolActiveForDisclosure: () => disclosureToolActive,
  });
  reg.defineInstance(IWireService, stubWire());
  reg.defineInstance(IEventDispatcher, {
    _serviceBrand: undefined,
    hooks: { onDidRestore: new OrderedHookSlot() },
    dispatch: async (event: Event2) => {
      eventBus.publish(event);
      if (!(event instanceof ToolSelectInitialized) && !(event instanceof ToolSelectToolsChanged)) {
        return;
      }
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
  reg.defineInstance(IAgentReminderService, createReminderHarness(loop as unknown as IAgentLoopService, contextMemory, eventBus));
  reg.define(IAgentToolRegistryService, AgentToolRegistryService);
  reg.define(IAgentToolSelectService, AgentToolSelectService);
  reg.define(IAgentToolSelectAnnouncementsService, AgentToolSelectAnnouncementsService);
  reg.define(IAgentToolSelectSchemasService, AgentToolSelectSchemasService);
  registerLogServices(reg);
}

function mountAnnouncements(ix: TestInstantiationService): void {
  ix.get(IAgentToolSelectAnnouncementsService);
  ix.get(IAgentToolSelectSchemasService);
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
  return {
    ix,
    sut: ix.get(IAgentToolSelectService),
    registry: ix.get(IAgentToolRegistryService),
    contextMemory,
    loop,
    eventBus,
  };
}

async function resolveWith(
  h: Harness,
  input: {
    readonly messages: readonly ContextMessage[];
    readonly tools?: readonly Tool[];
    readonly capabilities?: ModelCapability;
  },
): Promise<{
  readonly profile: { readonly tools: readonly Tool[] };
  readonly content: { readonly messages: readonly ContextMessage[] };
}> {
  await h.sut.prepareForRequest();
  const disclosure = h.sut.enabled(input.capabilities ?? capabilities);
  const tools = input.tools ?? h.sut.defaultTools(disclosure);
  return {
    profile: { tools },
    content: { messages: h.sut.shapeHistory(input.messages, disclosure, tools) },
  };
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
      reg.defineInstance(
        IAgentScopeContext,
        makeAgentScopeContext({ agentId: 'main', agentScope: '' }),
      );
      reg.define(IAgentToolExecutorService, AgentToolExecutorService);
      reg.defineInstance(IAgentTaskOutputService, stubTaskOutputService());
      registerToolResultTruncationServices(reg);
    },
    strict: true,
  });
  mountAnnouncements(ix);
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
  const registration = h.registry.register(tool, { source: 'mcp', disclosure });
  disposables.add(registration);
  return registration;
}

function registerBuiltin(h: Harness, tool: EchoTool): void {
  disposables.add(h.registry.register(tool, { source: 'builtin' }));
}

function registerUser(h: Harness, tool: EchoTool, disclosure?: ToolDisclosure): IDisposable {
  const registration = h.registry.register(tool, { source: 'user', disclosure });
  disposables.add(registration);
  return registration;
}

function announcementText(message: ContextMessage): string {
  return message.content.map((part) => (part.type === 'text' ? part.text : '')).join('');
}

function isNewAnnouncement(message: ContextMessage): boolean {
  return message.origin?.kind === 'injection' && message.origin.variant === LOADABLE_TOOLS_VARIANT;
}

async function announce(h: Harness, step = 1): Promise<string | undefined> {
  const before = h.contextMemory.appended.length;
  await h.loop.hooks.onWillBeginStep.run({
    turnId: 1,
    step,
    firstStepOfTurn: step === 1,
    signal: new AbortController().signal,
  });
  const announcement = h.contextMemory.appended.slice(before).find(isNewAnnouncement);
  h.contextMemory.landAppended();
  if (announcement === undefined) return undefined;
  return announcementText(announcement);
}

async function announceAfterCompaction(h: Harness): Promise<string | undefined> {
  h.eventBus.publish(
    new ContextSpliced({
      agentId: 'main',
      start: 0,
      deleteCount: 1,
      messages: [
        {
          role: 'user',
          content: [{ type: 'text', text: 'Compacted summary.' }],
          toolCalls: [],
          origin: { kind: 'compaction_summary' },
        },
      ],
    }),
  );
  return announce(h, 99);
}

async function declareSchemas(h: Harness, step = 1): Promise<ContextMessage | undefined> {
  const before = h.contextMemory.appended.length;
  await h.loop.hooks.onWillBeginStep.run({
    turnId: 1,
    step,
    firstStepOfTurn: step === 1,
    signal: new AbortController().signal,
  });
  const fresh = h.contextMemory.appended.splice(before);
  const declared = fresh.find(
    (message) =>
      message.origin?.kind === 'injection' &&
      message.origin.variant === DYNAMIC_TOOL_SCHEMA_VARIANT,
  );
  if (declared !== undefined) h.contextMemory.entries.push(declared);
  return declared;
}

async function execute(
  h: ExecutorHarness,
  call: ToolCall,
): Promise<readonly ToolExecutionResult[]> {
  const results: ToolExecutionResult[] = [];
  for await (const result of h.executor.execute([call], {
    signal: new AbortController().signal,
    turnId: 1,
  })) {
    results.push(result);
  }
  return results;
}


function announcementContentText(
  announcement: { readonly content: readonly { readonly type: string; readonly text?: string }[] } | undefined,
): string {
  return (announcement?.content ?? [])
    .map((part) => (part.type === 'text' ? (part.text ?? '') : ''))
    .join('');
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

  it.each([false, true])(
    'uses updated initial schemas without dynamic loading (restored: %s)',
    async (restoring) => {
      const h = createHarness();
      const old = new StubMcpTool('SchemaTool');
      const registration = h.registry.register(old, { source: 'builtin' });
      disposables.add(registration);
      registerBuiltin(h, new EchoTool('Unchanged'));
      disposables.add(
        h.registry.register(h.ix.createInstance(SelectToolsTool), { source: 'builtin' }),
      );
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
        disposables.add(
          current.registry.register(current.ix.createInstance(SelectToolsTool), {
            source: 'builtin',
          }),
        );
        current.ix.get(IAgentStateService).set(toolSelectKey, JSON.parse(persisted));
      }
      current.contextMemory.entries.push(
        {
          role: 'system',
          content: [],
          toolCalls: [],
          tools: [
            {
              name: updated.name,
              description: updated.description,
              parameters: updated.parameters,
            },
          ],
        },
        userMessage('continue'),
      );
      const history = structuredClone(current.contextMemory.entries);
      const capabilities = makeCapabilities({
        tool_use: true,
        dynamically_loaded_tools: false,
      });
      const resolved = await resolveWith(current, {
        messages: current.contextMemory.get(),
        capabilities,
      });
      expect(resolved.profile.tools.map((tool) => tool.name)).toEqual([
        'SchemaTool',
        'Unchanged',
      ]);
      expect(
        resolved.profile.tools.find((tool) => tool.name === updated.name)?.parameters,
      ).toEqual(REQUIRED_PAYLOAD_PARAMETERS);
      expect(resolved.content.messages).toEqual([userMessage('continue')]);
      expect(current.contextMemory.entries).toEqual(history);
      expect(JSON.stringify(current.ix.get(IAgentStateService).get(toolSelectKey))).toBe(persisted);
      expect(
        current.ix
          .get(IAgentStateService)
          .get(toolSelectKey)
          .initial?.find((tool) => tool.name === old.name)?.parameters,
      ).toEqual(old.parameters);
      activeToolNames = new Set(['Unchanged']);
      const filtered = await resolveWith(current, {
        messages: current.contextMemory.get(),
        capabilities,
      });
      expect(filtered.profile.tools.map((tool) => tool.name)).toEqual(['Unchanged']);
    },
  );

  it('shapeTools returns the identical array when dynamically_loaded_tools is absent', () => {
    const h = createHarness();
    registerBuiltin(h, new EchoTool());
    registerMcp(h, new StubMcpTool(MCP_ALPHA));
    const entries = h.registry.list();
    expect(h.sut.shapeTools(entries)).toBe(entries);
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

  it('select_tools execution self-guards while the gate is closed', async () => {
    const h = createHarness();
    const selectTools = h.ix.createInstance(SelectToolsTool);
    const execution = selectTools.resolveExecution({ names: [MCP_ALPHA] });
    expect(execution.isError).toBeUndefined();
    if (execution.isError === true) throw new Error('expected a runnable execution');
    const result = await execution.execute({
      turnId: 1,
      toolCallId: 'call-1',
      signal: new AbortController().signal,
    });
    expect(result).toEqual({
      output: 'select_tools is not available for the current model.',
      isError: true,
    });
  });

  it('shapeHistory converts dynamic-tool context without touching the canonical history', () => {
    const h = createHarness();
    h.contextMemory.landAnnouncement('<tools_added>\nt\n</tools_added>');
    h.contextMemory.entries.push(schemaMessage('t'), userMessage('keep'));
    const shaped = h.sut.shapeHistory(h.contextMemory.get());
    expect(shaped.map((message) => message.role)).toEqual(['user', 'user']);
    expect(shaped[0]?.content[0]).toMatchObject({
      type: 'text',
      text: expect.stringContaining('The available tools changed during this session.'),
    });
    expect(h.contextMemory.get()).toHaveLength(3);
  });

  it('keeps runtime reminders and hides select_tools exchanges when disclosure closes', async () => {
    const h = createHarness();
    registerMcp(h, new StubMcpTool(MCP_ALPHA));
    h.contextMemory.landAnnouncement('<tools_added>\nt\n</tools_added>');
    const selectCall = toolCall('select-1', SELECT_TOOLS_TOOL_NAME, { names: ['t'] });
    const otherCall = toolCall('other-1', 'other');
    h.contextMemory.entries.push(
      schemaMessage('t'),
      { role: 'assistant', content: [], toolCalls: [selectCall] },
      {
        role: 'tool',
        toolCallId: 'select-1',
        content: [{ type: 'text', text: 'loaded' }],
        toolCalls: [],
      },
      {
        role: 'assistant',
        content: [{ type: 'text', text: 'keep' }],
        toolCalls: [otherCall],
      },
      {
        role: 'tool',
        toolCallId: 'other-1',
        content: [{ type: 'text', text: 'other result' }],
        toolCalls: [],
      },
      userMessage('keep'),
    );
    const messages = h.contextMemory.get();

    const resolved = await resolveWith(h, {
      messages,
      capabilities: makeCapabilities({ tool_use: true, dynamically_loaded_tools: false }),
    });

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
  it('hides unloaded MCP tools, marks loaded MCP tools deferred, keeps builtins and select_tools', () => {
    const h = createHarness();
    registerBuiltin(h, new EchoTool());
    registerMcp(h, new StubMcpTool(MCP_ALPHA));
    registerMcp(h, new StubMcpTool(MCP_BETA));
    const selectTools = h.ix.createInstance(SelectToolsTool);
    disposables.add(h.registry.register(selectTools, { source: 'builtin' }));
    h.contextMemory.entries.push(schemaMessage(MCP_ALPHA));

    const shaped = h.sut.shapeTools(h.registry.list());
    expect(shaped.map((entry) => entry.name)).toEqual(['Echo', MCP_ALPHA, SELECT_TOOLS_TOOL_NAME]);
    const byName = new Map(shaped.map((entry) => [entry.name, entry]));
    expect(byName.get(MCP_ALPHA)?.deferred).toBe(true);
    expect(byName.get('Echo')?.deferred).toBeUndefined();
    expect(byName.get(SELECT_TOOLS_TOOL_NAME)?.deferred).toBeUndefined();
  });

  it('keeps inline-disclosed MCP tools visible and out of the loadable manifest', async () => {
    const h = createHarness();
    registerMcp(h, new StubMcpTool(MCP_ALPHA), 'inline');
    registerMcp(h, new StubMcpTool(MCP_BETA));

    const shaped = h.sut.shapeTools(h.registry.list());
    const byName = new Map(shaped.map((entry) => [entry.name, entry]));
    expect(byName.get(MCP_ALPHA)?.deferred).toBeUndefined();
    expect(byName.has(MCP_BETA)).toBe(false);

    await h.sut.prepareForRequest();
    const announcement = announcementContentText(h.sut.loadableToolsAnnouncement());
    expect(announcement).toContain(MCP_BETA);
    expect(announcement).not.toContain(MCP_ALPHA);
  });

  it('keeps a runtime tool registered as inline callable without select_tools', async () => {
    const h = createHarness();
    registerBuiltin(h, new EchoTool());
    await h.sut.prepareForRequest();
    const frozenBase = h.sut.defaultTools();

    disposables.add(
      h.registry.register(new EchoTool(RUNTIME_INLINE), {
        source: 'builtin',
        disclosure: 'inline',
      }),
    );
    disposables.add(h.registry.register(new EchoTool(RUNTIME_UNDECLARED), { source: 'builtin' }));
    await h.sut.prepareForRequest();

    const tools = h.sut.defaultTools();
    expect(tools.map((tool) => tool.name)).toContain(RUNTIME_INLINE);
    expect(tools.find((tool) => tool.name === RUNTIME_INLINE)?.deferred).toBeUndefined();
    expect(tools.map((tool) => tool.name)).not.toContain(RUNTIME_UNDECLARED);

    const request = h.sut.requestTools(frozenBase, true);
    expect(request.map((tool) => tool.name)).toContain(RUNTIME_INLINE);
    expect(request.map((tool) => tool.name)).not.toContain(RUNTIME_UNDECLARED);

    const loadable = announcementContentText(h.sut.loadableToolsAnnouncement());
    expect(loadable).not.toContain(RUNTIME_INLINE);
  });

  it('defers only opted-in user tools and restores them after selection', () => {
    const h = createHarness();
    registerUser(h, new EchoTool(USER_DEFERRED), 'deferred');
    registerUser(h, new EchoTool(USER_INLINE));

    const beforeLoad = h.sut.shapeTools(h.registry.list());
    expect(beforeLoad.map((entry) => entry.name)).toContain(USER_INLINE);
    expect(beforeLoad.map((entry) => entry.name)).not.toContain(USER_DEFERRED);

    h.contextMemory.entries.push(schemaMessage(USER_DEFERRED));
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
    h.contextMemory.entries.push(schemaMessage(MCP_ALPHA));
    activeToolNames = new Set([MCP_ALPHA]);

    const shaped = h.sut.shapeTools(h.registry.list());
    expect(shaped.map((entry) => entry.name)).toEqual([MCP_ALPHA, SELECT_TOOLS_TOOL_NAME]);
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

  it.each(['builtin', 'mcp'] as const)(
    'keeps pinned inline %s tools without duplicate declarations',
    async (source) => {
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
      h.contextMemory.entries.push(
        userMessage('before update'),
        { role: 'assistant', content: [], toolCalls: [earlierCall] },
        {
          role: 'tool',
          toolCallId: earlierCall.id,
          content: [{ type: 'text', text: 'earlier result' }],
          toolCalls: [],
        },
        { role: 'system', content: [], toolCalls: [], tools: [schema] },
        {
          role: 'system',
          content: [{ type: 'text', text: 'keep body' }],
          toolCalls: [],
          tools: [schema],
        },
        schemaMessage(MCP_ALPHA),
      );
      const persisted = JSON.stringify(h.ix.get(IAgentStateService).get(toolSelectKey));
      const restored = createExecutorHarness();
      disposables.add(restored.registry.register(updated, { source, disclosure: 'inline' }));
      registerBuiltin(restored, new EchoTool('Unchanged'));
      registerMcp(restored, new StubMcpTool(MCP_ALPHA));
      registerUser(restored, new EchoTool('LateTool'));
      restored.ix.get(IAgentStateService).set(toolSelectKey, JSON.parse(persisted));
      restored.contextMemory.entries.push(...structuredClone(h.contextMemory.entries));

      for (const current of [h, restored]) {
        const resolved = await resolveWith(current, {
          messages: current.contextMemory.get(),
          capabilities,
        });
        const top = resolved.profile.tools;
        expect(top.find((tool) => tool.name === name)).toEqual({
          ...schema,
          deferred: undefined,
        });
        expect(top.filter((tool) => tool.name === name)).toHaveLength(1);
        expect(top.find((tool) => tool.name === 'Unchanged')).toEqual(
          before.find((tool) => tool.name === 'Unchanged'),
        );
        expect(top.some((tool) => tool.name === 'LateTool')).toBe(false);
        expect(top.find((tool) => tool.name === MCP_ALPHA)?.deferred).toBe(true);
        expect(current.sut.load([name])).toMatchObject({
          alreadyCallable: [name],
          toLoad: [],
        });
        const announcement = current.sut.loadableToolsAnnouncement(firstAnnouncement?.disclosure);
        expect(announcementContentText(announcement)).toContain('LateTool');
        expect(announcementContentText(announcement)).not.toContain(name);
        const legacy = current.sut.loadableToolsAnnouncement()?.disclosure;
        expect(legacy?.kind).toBe('delta');
        if (legacy?.kind !== 'delta') throw new Error('expected a legacy loading correction');
        expect(legacy.added.map((tool) => tool.name)).not.toContain(name);
        expect(legacy.removed.map((tool) => tool.name)).toContain(name);
        expect(
          resolved.content.messages.some((message) =>
            toolsOf(message)?.some((tool) => tool.name === name),
          ),
        ).toBe(false);
        expect(resolved.content.messages).toContainEqual({
          role: 'system',
          content: [{ type: 'text', text: 'keep body' }],
          toolCalls: [],
        });
        expect(resolved.content.messages).toContainEqual({
          role: 'assistant',
          content: [],
          toolCalls: [earlierCall],
        });
        const results = await execute(current, toolCall('current-call', name));
        expect(results[0]?.result.output).toBe('echo ok');
        expect(JSON.stringify(current.ix.get(IAgentStateService).get(toolSelectKey))).toBe(persisted);
        const original = current.ix
          .get(IAgentStateService)
          .get(toolSelectKey)
          .initial?.find((tool) => tool.name === name);
        expect(original?.description).toBe(old.description);
      }
    },
  );

  it('preserves removal announcements for initial inline tools that disappear', async () => {
    const h = createHarness();
    const registration = registerUser(h, new EchoTool(USER_INLINE));
    await h.sut.prepareForRequest();
    const initial = h.sut.loadableToolsAnnouncement();
    registration.dispose();
    await h.sut.prepareForRequest();
    const next = h.sut.loadableToolsAnnouncement(initial?.disclosure);
    expect(announcementContentText(next)).toContain(`<tools_removed>\n${USER_INLINE}\n</tools_removed>`);
  });

  it('tags a delta announcement with a tool_lifecycle part for the provider unload', async () => {
    const h = createHarness();
    const registration = registerMcp(h, new StubMcpTool(MCP_ALPHA));
    await h.sut.prepareForRequest();
    const initial = h.sut.loadableToolsAnnouncement();
    registration.dispose();
    await h.sut.prepareForRequest();
    const next = h.sut.loadableToolsAnnouncement(initial?.disclosure);
    expect(next?.disclosure?.kind).toBe('delta');
    const lifecycle = (next?.content ?? []).find(
      (part) =>
        part.type === 'text' &&
        (part as { readonly meta?: { readonly kind?: string } }).meta?.kind === 'tool_lifecycle',
    ) as { readonly meta?: { readonly kind?: string; readonly removed?: readonly string[] } } | undefined;
    expect(lifecycle?.meta).toMatchObject({
      kind: 'tool_lifecycle',
      removed: expect.arrayContaining([MCP_ALPHA]),
    });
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
    h.contextMemory.entries.push(userMessage('load alpha'), schemaMessage(MCP_ALPHA));

    const persisted = JSON.stringify(h.ix.get(IAgentStateService).get(toolSelectKey));
    const restored = createHarness();
    registerBuiltin(restored, new EchoTool('Read'));
    const alphaRegistration = registerMcp(restored, new StubMcpTool(MCP_ALPHA));
    restored.ix.get(IAgentStateService).set(toolSelectKey, JSON.parse(persisted));
    restored.contextMemory.entries.push(...structuredClone(h.contextMemory.get()));

    const removedText = await announce(restored, 2);
    expect(removedText).toContain(`<tools_removed>\nCreateGoal\n${MCP_BETA}\n</tools_removed>`);
    const persistedDelta = restored.contextMemory.get().at(-1)!;
    expect(persistedDelta.content[1]).toMatchObject({
      meta: { kind: 'tool_lifecycle', added: [], removed: ['CreateGoal', MCP_BETA] },
    });

    const encodeHistory = async (harness: Harness) => {
      const resolved = await resolveWith(harness, {
        messages: harness.contextMemory.get(),
        tools: harness.sut.initialTools(),
        capabilities,
      });
      return kimiOpenAIProtocol.encode({
        model: { spec: { provider: 'kimi', name: 'test-model', capability: capabilities } },
        profile: resolved.profile ?? {},
        content: resolved.content as never,
        options: undefined,
      });
    };

    const restoredWire = await encodeHistory(restored);
    expect(restoredWire.params.messages.filter((message) => 'unload_tools' in message)).toEqual([]);
    expect(
      restoredWire.params.messages.some(
        (message) =>
          Array.isArray(message.content) &&
          message.content.some(
            (part) =>
              part.type === 'text' &&
              part.text.includes(`<tools_removed>\nCreateGoal\n${MCP_BETA}\n</tools_removed>`),
          ),
      ),
    ).toBe(true);
    expect(restored.contextMemory.get().at(-1)).toBe(persistedDelta);

    alphaRegistration.dispose();
    await announce(restored, 3);
    const unloadedWire = await encodeHistory(restored);
    expect(
      unloadedWire.params.messages.filter((message) => 'unload_tools' in message) as unknown[],
    ).toEqual([{ role: 'system', unload_tools: [MCP_ALPHA] }]);
  });

  it('projects persisted replacement announcements in removal-then-addition order without rewriting history', async () => {
    const h = createHarness();
    registerMcp(h, new StubMcpTool(MCP_ALPHA));
    await announce(h);
    h.contextMemory.entries.push(schemaMessage(MCP_ALPHA));
    h.contextMemory.entries.push({
      role: 'user',
      content: [
        {
          type: 'text',
          text:
            `<system-reminder>\n<tools_added>\n${MCP_ALPHA}\n</tools_added>\n\n` +
            `<tools_removed>\n${MCP_ALPHA}\n</tools_removed>\n\n` +
            'Names listed as removed are no longer loadable — do not select them.\n</system-reminder>',
        },
        {
          type: 'text',
          text: '',
          meta: { kind: 'tool_lifecycle', added: [MCP_ALPHA], removed: [MCP_ALPHA] },
        },
      ],
      toolCalls: [],
      origin: {
        kind: 'injection',
        variant: LOADABLE_TOOLS_VARIANT,
        disclosure: {
          kind: 'delta',
          revision: 2,
          added: [],
          removed: [],
        },
      },
    });
    const resolved = await resolveWith(h, {
      messages: h.contextMemory.get(),
      tools: [],
      capabilities,
    });
    const shaped = resolved.content.messages.find((message) =>
      announcementText(message).includes('<tools_removed>'),
    )!;
    const text = announcementText(shaped);
    expect(text.indexOf('<tools_removed>')).toBeLessThan(text.indexOf('<tools_added>'));
    expect(text).toContain('A name added again is loadable with its updated definition.');
    expect(shaped.content[1]).toMatchObject({
      meta: { kind: 'tool_lifecycle', added: [MCP_ALPHA], removed: [MCP_ALPHA] },
    });
    const encoded = kimiOpenAIProtocol.encode({
      model: { spec: { provider: 'kimi', name: 'test-model', capability: capabilities } },
      profile: resolved.profile ?? {},
      content: resolved.content as never,
      options: undefined,
    });
    expect(
      encoded.params.messages.filter((message) => 'unload_tools' in message) as unknown[],
    ).toEqual([{ role: 'system', unload_tools: [MCP_ALPHA] }]);
  });

  it('keeps historical deferred MCP schemas pinned after same-name updates', async () => {
    const h = createHarness();
    const original = new StubMcpTool(MCP_ALPHA);
    const registration = registerMcp(h, original);
    await h.sut.prepareForRequest();
    h.contextMemory.entries.push(schemaMessage(MCP_ALPHA));
    registration.dispose();
    registerMcp(h, new StubMcpTool(MCP_ALPHA, 'ok', REQUIRED_PAYLOAD_PARAMETERS));
    await h.sut.prepareForRequest();
    expect(h.sut.shapeHistory(h.contextMemory.get())).toHaveLength(1);
    const selection = h.ix.createInstance(SelectToolsTool).resolveExecution({ names: [MCP_ALPHA] });
    if (selection.isError === true) throw new Error('expected a runnable selection');
    const result = await selection.execute({
      turnId: 1,
      toolCallId: 'reload',
      signal: new AbortController().signal,
    });
    expect(result.output).toBe(`Already available: ${MCP_ALPHA}`);
    const resolved = await resolveWith(h, { messages: h.contextMemory.get(), capabilities });
    expect(resolved.profile.tools.find((tool) => tool.name === MCP_ALPHA)?.deferred).toBe(true);
    expect(
      resolved.content.messages
        .flatMap((message) => toolsOf(message) ?? [])
        .map((tool) => tool.parameters),
    ).toEqual([original.parameters]);
    expect(h.contextMemory.entries).toHaveLength(1);
  });

  it('keeps the first schema and converts changed duplicates to reminders', async () => {
    const h = createExecutorHarness();
    const original = new StubMcpTool(MCP_ALPHA);
    const registration = registerMcp(h, original);
    await h.sut.prepareForRequest();
    const originalSchemaMessage = schemaMessage(MCP_ALPHA);
    h.contextMemory.entries.push(originalSchemaMessage);
    h.contextMemory.entries.push({
      role: 'system',
      content: [{ type: 'text', text: 'keep body' }],
      toolCalls: [],
      tools: [
        { name: MCP_ALPHA, description: original.description, parameters: original.parameters },
      ],
      origin: { kind: 'injection', variant: DYNAMIC_TOOL_SCHEMA_VARIANT },
    });
    registration.dispose();
    const updated = new StubMcpTool(MCP_ALPHA, 'ok', REQUIRED_PAYLOAD_PARAMETERS);
    const updatedRegistration = registerMcp(h, updated);
    await h.sut.prepareForRequest();
    h.contextMemory.landAnnouncement(`<tools_removed>\n${MCP_ALPHA}\n</tools_removed>`);
    expect(h.sut.shapeHistory(h.contextMemory.get())).toHaveLength(3);
    h.contextMemory.entries.push({
      role: 'system',
      content: [],
      toolCalls: [],
      tools: [
        { name: MCP_ALPHA, description: updated.description, parameters: updated.parameters },
      ],
      origin: { kind: 'injection', variant: DYNAMIC_TOOL_SCHEMA_VARIANT },
    });
    const resolved = await resolveWith(h, { messages: h.contextMemory.get(), capabilities });
    expect(resolved.content.messages).toHaveLength(4);
    expect(resolved.content.messages[0]).toBe(originalSchemaMessage);
    expect(
      resolved.content.messages
        .flatMap((message) => toolsOf(message) ?? [])
        .map((tool) => tool.parameters),
    ).toEqual([original.parameters]);
    expect(resolved.content.messages).toContainEqual({
      role: 'system',
      content: [{ type: 'text', text: 'keep body' }],
      toolCalls: [],
      origin: { kind: 'injection', variant: DYNAMIC_TOOL_SCHEMA_VARIANT },
    });
    expect(resolved.content.messages).toContainEqual({
      role: 'system',
      content: [
        {
          type: 'text',
          text: `<system-reminder>\nTool "${MCP_ALPHA}" has a schema update, but applying schema updates is not supported in this session. Start a new session to use the updated schema.\n</system-reminder>`,
        },
      ],
      toolCalls: [],
      origin: { kind: 'injection', variant: DYNAMIC_TOOL_SCHEMA_VARIANT },
    });
    expect(h.contextMemory.entries).toHaveLength(4);

    capabilities = makeCapabilities({ tool_use: true, dynamically_loaded_tools: false });
    const nonDynamic = await execute(h, toolCall('call-non-dynamic', MCP_ALPHA, { payload: 'value' }));
    expect(nonDynamic).toHaveLength(1);
    expect(nonDynamic[0]?.result.isError).not.toBe(true);
    capabilities = makeCapabilities({ tool_use: true, dynamically_loaded_tools: true });

    const rejected = await execute(h, toolCall('call-updated', MCP_ALPHA));
    expect(rejected).toHaveLength(1);
    expect(rejected[0]?.result).toMatchObject({
      isError: true,
      output: `Tool "${MCP_ALPHA}" has a schema update, but applying schema updates is not supported in this session. Start a new session to use the updated schema.`,
    });

    updatedRegistration.dispose();
    registerMcp(h, original);
    await h.sut.prepareForRequest();
    h.contextMemory.entries.push(schemaMessage(MCP_ALPHA));
    const reverted = await resolveWith(h, { messages: h.contextMemory.get(), capabilities });
    expect(reverted.content.messages[0]).toBe(originalSchemaMessage);
    expect(
      reverted.content.messages
        .flatMap((message) => toolsOf(message) ?? [])
        .map((tool) => tool.parameters),
    ).toEqual([original.parameters]);
    expect(JSON.stringify(reverted.content.messages)).not.toContain('has a schema update');
    const accepted = await execute(h, toolCall('call-reverted', MCP_ALPHA));
    expect(accepted).toHaveLength(1);
    expect(accepted[0]?.result.isError).not.toBe(true);
  });

  it.each(['inline', 'deferred', 'empty'] as const)(
    'uses actual explicit %s tools when shaping historical definitions',
    async (mode) => {
      const h = createHarness();
      registerMcp(h, new StubMcpTool(MCP_ALPHA));
      h.contextMemory.entries.push(schemaMessage(MCP_ALPHA));
      const tools: Tool[] =
        mode === 'empty'
          ? []
          : [
              {
                name: MCP_ALPHA,
                description: 'Explicit definition.',
                parameters: {},
                deferred: mode === 'deferred' ? true : undefined,
              },
            ];
      const resolved = await resolveWith(h, { messages: h.contextMemory.get(), tools });
      expect(resolved.profile.tools).toBe(tools);
      expect(
        resolved.content.messages
          .flatMap((message) => toolsOf(message) ?? [])
          .map((tool) => tool.name),
      ).toEqual(mode === 'inline' ? [] : [MCP_ALPHA]);
      expect(h.contextMemory.entries).toHaveLength(1);
    },
  );

  it('shapeHistory returns the identical array', () => {
    const h = createHarness();
    h.contextMemory.entries.push(userMessage('a'), schemaMessage(MCP_ALPHA));
    const messages = h.contextMemory.get();
    expect(h.sut.shapeHistory(messages)).toBe(messages);
  });

  it('shapeHistory removes loaded schemas when the profile disables them', () => {
    const h = createHarness();
    h.contextMemory.entries.push(schemaMessage(MCP_ALPHA, MCP_BETA), userMessage('keep'));
    activeToolNames = new Set([MCP_BETA]);

    const shaped = h.sut.shapeHistory(h.contextMemory.get());

    expect(shaped).toHaveLength(2);
    expect(shaped[0]!.tools?.map((tool) => tool.name)).toEqual([MCP_BETA]);
    expect(h.contextMemory.get()[0]!.tools?.map((tool) => tool.name)).toEqual([
      MCP_ALPHA,
      MCP_BETA,
    ]);
  });

  it('shapeHistory removes a deferred user schema after unregister', () => {
    const h = createHarness();
    const registration = registerUser(h, new EchoTool(USER_DEFERRED), 'deferred');
    h.contextMemory.entries.push(schemaMessage(USER_DEFERRED));
    registration.dispose();

    expect(h.sut.shapeHistory(h.contextMemory.get())).toEqual([]);
    expect(h.sut.load([USER_DEFERRED])).toEqual({
      schemas: [],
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
    });
    expect(h.contextMemory.get()[0]?.tools?.map((tool) => tool.name)).toEqual([USER_DEFERRED]);
  });

  it('shapeHistory removes a deferred schema once the user tool is registered inline', () => {
    const h = createHarness();
    const deferred = registerUser(h, new EchoTool(USER_DEFERRED), 'deferred');
    h.contextMemory.entries.push(schemaMessage(USER_DEFERRED));
    deferred.dispose();
    registerUser(h, new EchoTool(USER_DEFERRED));

    expect(h.sut.shapeHistory(h.contextMemory.get())).toEqual([]);
    const inline = h.sut
      .shapeTools(h.registry.list())
      .find((entry) => entry.name === USER_DEFERRED);
    expect(inline).toEqual(expect.objectContaining({ name: USER_DEFERRED, disclosure: undefined }));
    expect(inline?.deferred).toBeUndefined();
    expect(h.sut.load([USER_DEFERRED])).toEqual({
      schemas: [],
      toLoad: [],
      alreadyAvailable: [],
      alreadyCallable: [USER_DEFERRED],
      staleLoaded: [],
      policyDenied: [],
      unknown: [],
      escalated: {},
      consecutiveFailures: 0,
      suggestions: {},
      loadable: [],
    });
  });
});

describe('AgentToolSelectService.load', () => {
  it('searches loadable tools by capability without loading them', async () => {
    const h = createHarness();
    for (let index = 0; index < 19; index += 1) {
      registerMcp(
        h,
        new StubMcpTool(`mcp__srv__tool_${index}`, 'ok', undefined, `Utility ${index}`),
      );
    }
    registerMcp(
      h,
      new StubMcpTool(
        'mcp__db__query',
        'ok',
        undefined,
        'Run SQL queries against the analytics database',
      ),
    );
    const selectTools = h.ix.createInstance(SelectToolsTool);
    const ctx = { turnId: 1, toolCallId: 'call-1', signal: new AbortController().signal };
    const execution = selectTools.resolveExecution({ query: 'database' });
    if (execution.isError === true) throw new Error('expected a runnable execution');

    const result = await execution.execute(ctx);

    expect(result.output).toContain('Search results for "database":');
    expect(result.output).toContain('mcp__db__query');
    expect(result.output).toContain('These are candidates');
    expect(result.output).not.toContain('Loaded:');
    expect(telemetryRecords).toContainEqual({
      event: 'tool_retrieval',
      properties: expect.objectContaining({ mode: 'search', catalog_size: 20, matched: true }),
    });
  });

  it('settles per name: toLoad, alreadyAvailable, unknown', async () => {
    const h = createHarness();
    registerMcp(h, new StubMcpTool(MCP_ALPHA));
    registerMcp(h, new StubMcpTool(MCP_BETA));
    h.contextMemory.entries.push(schemaMessage(MCP_ALPHA));

    const result = h.sut.load([MCP_BETA, MCP_ALPHA, MCP_GONE]);
    expect(result.toLoad).toEqual([MCP_BETA]);
    expect(result.alreadyAvailable).toEqual([MCP_ALPHA]);
    expect(result.unknown).toEqual([MCP_GONE]);

    expect(h.contextMemory.appended).toHaveLength(0);
    const declared = await declareSchemas(h);
    expect(declared?.role).toBe('system');
    expect(declared?.tools?.map((tool) => tool.name)).toEqual([MCP_BETA]);
    expect(declared?.origin).toEqual({ kind: 'injection', variant: DYNAMIC_TOOL_SCHEMA_VARIANT });
  });

  it('loads the schema of an opted-in user tool', async () => {
    const h = createHarness();
    registerUser(h, new EchoTool(USER_DEFERRED), 'deferred');

    expect(h.sut.load([USER_DEFERRED])).toEqual({
      schemas: [expect.objectContaining({ name: USER_DEFERRED })],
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
    });
    const declared = await declareSchemas(h);
    expect(declared?.tools?.map((tool) => tool.name)).toEqual([USER_DEFERRED]);
  });

  it('sorts the declared schemas by name', async () => {
    const h = createHarness();
    registerMcp(h, new StubMcpTool(MCP_BETA));
    registerMcp(h, new StubMcpTool(MCP_ALPHA));

    h.sut.load([MCP_BETA, MCP_ALPHA]);
    const declared = await declareSchemas(h);
    expect(declared?.tools?.map((tool) => tool.name)).toEqual([MCP_ALPHA, MCP_BETA]);
  });

  it('declares a selected schema after its MCP tool reconnects before a later boundary', async () => {
    const h = createHarness();
    const registration = registerMcp(h, new StubMcpTool(MCP_ALPHA));

    expect(h.sut.load([MCP_ALPHA]).toLoad).toEqual([MCP_ALPHA]);
    registration.dispose();
    expect(await declareSchemas(h)).toBeUndefined();

    registerMcp(h, new StubMcpTool(MCP_ALPHA));
    const declared = await declareSchemas(h, 2);
    expect(declared?.tools?.map((tool) => tool.name)).toEqual([MCP_ALPHA]);
  });

  it('reports names filtered out by the profile as not available in this session', async () => {
    const h = createHarness();
    registerMcp(h, new StubMcpTool(MCP_ALPHA));
    registerMcp(h, new StubMcpTool(MCP_BETA));
    activeToolNames = new Set([MCP_ALPHA]);

    const result = h.sut.load([MCP_ALPHA, MCP_BETA]);
    expect(result.toLoad).toEqual([MCP_ALPHA]);
    expect(result.policyDenied).toEqual([MCP_BETA]);
    expect(result.unknown).toEqual([]);
    const declared = await declareSchemas(h);
    expect(declared?.tools?.map((tool) => tool.name)).toEqual([MCP_ALPHA]);
  });

  it('pending ledger leads the history inside the defer window', async () => {
    const h = createHarness();
    registerMcp(h, new StubMcpTool(MCP_ALPHA));

    h.sut.load([MCP_ALPHA]);
    expect(h.contextMemory.get().some((message) => message.tools !== undefined)).toBe(false);
    const reselect = h.sut.load([MCP_ALPHA]);
    expect(reselect.alreadyAvailable).toEqual([MCP_ALPHA]);
    expect(reselect.toLoad).toEqual([]);

    await declareSchemas(h);
    const afterLanding = h.sut.load([MCP_ALPHA]);
    expect(afterLanding.alreadyAvailable).toEqual([MCP_ALPHA]);
  });

  it('clears the pending ledger after compaction completes', () => {
    const h = createHarness();
    registerMcp(h, new StubMcpTool(MCP_ALPHA));

    h.sut.load([MCP_ALPHA]);
    h.eventBus.publish(
      new CompactionCompleted({
        agentId: 'main',
        result: { summary: '', compactedCount: 0, tokensBefore: 0, tokensAfter: 0 },
      }),
    );
    expect(h.sut.load([MCP_ALPHA]).toLoad).toEqual([MCP_ALPHA]);
  });

  it('restores previously landed dynamic tools into pendingLoaded when full compaction removes their schemas', async () => {
    const h = createHarness();
    registerMcp(h, new StubMcpTool(MCP_ALPHA));

    h.sut.load([MCP_ALPHA]);
    await declareSchemas(h);
    expect(h.sut.load([MCP_ALPHA]).alreadyAvailable).toEqual([MCP_ALPHA]);

    h.eventBus.publish(new FullCompactionBegin({ agentId: 'main', source: 'auto' }));
    h.contextMemory.clear();
    h.eventBus.publish(
      new ContextSpliced({
        agentId: 'main',
        start: 0,
        deleteCount: 1,
        messages: [userMessage('Compacted summary.')],
      }),
    );
    h.eventBus.publish(
      new CompactionCompleted({
        agentId: 'main',
        result: { summary: '', compactedCount: 1, tokensBefore: 100, tokensAfter: 50 },
      }),
    );

    expect(h.sut.load([MCP_ALPHA]).alreadyAvailable).toEqual([MCP_ALPHA]);
    const redeclared = await declareSchemas(h);
    expect(redeclared?.tools?.map((tool) => tool.name)).toEqual([MCP_ALPHA]);
  });

  it('ignores compaction lifecycle events addressed to another agent', () => {
    const h = createHarness();
    registerMcp(h, new StubMcpTool(MCP_ALPHA));

    h.sut.load([MCP_ALPHA]);
    h.eventBus.publish(new FullCompactionBegin({ agentId: 'other', source: 'auto' }));
    h.contextMemory.clear();
    h.eventBus.publish(
      new CompactionCompleted({
        agentId: 'other',
        result: { summary: '', compactedCount: 1, tokensBefore: 100, tokensAfter: 50 },
      }),
    );

    expect(h.sut.load([MCP_ALPHA]).alreadyAvailable).toEqual([MCP_ALPHA]);
  });

  it('drops the pre-compaction snapshot when the compaction is cancelled', async () => {
    const h = createHarness();
    registerMcp(h, new StubMcpTool(MCP_ALPHA));

    h.sut.load([MCP_ALPHA]);
    await declareSchemas(h);
    h.eventBus.publish(new FullCompactionBegin({ agentId: 'main', source: 'auto' }));
    h.eventBus.publish(new CompactionCancelled({ agentId: 'main' }));
    h.contextMemory.clear();
    h.eventBus.publish(
      new CompactionCompleted({
        agentId: 'main',
        result: { summary: '', compactedCount: 1, tokensBefore: 100, tokensAfter: 50 },
      }),
    );

    expect(h.sut.load([MCP_ALPHA]).toLoad).toEqual([MCP_ALPHA]);
  });

  it('does not restore loaded tools the policy deactivated during compaction', async () => {
    const h = createHarness();
    registerMcp(h, new StubMcpTool(MCP_ALPHA));

    h.sut.load([MCP_ALPHA]);
    await declareSchemas(h);
    h.eventBus.publish(new FullCompactionBegin({ agentId: 'main', source: 'auto' }));
    activeToolNames = new Set();
    h.contextMemory.clear();
    h.eventBus.publish(
      new CompactionCompleted({
        agentId: 'main',
        result: { summary: '', compactedCount: 1, tokensBefore: 100, tokensAfter: 50 },
      }),
    );

    expect(h.sut.load([MCP_ALPHA]).policyDenied).toEqual([MCP_ALPHA]);
  });

  it('restores a loaded deferred user tool after full compaction removes its schema', async () => {
    const h = createHarness();
    registerUser(h, new EchoTool(USER_DEFERRED), 'deferred');

    h.sut.load([USER_DEFERRED]);
    await declareSchemas(h);
    expect(h.sut.load([USER_DEFERRED]).alreadyAvailable).toEqual([USER_DEFERRED]);

    h.eventBus.publish(new FullCompactionBegin({ agentId: 'main', source: 'auto' }));
    h.contextMemory.clear();
    h.eventBus.publish(
      new CompactionCompleted({
        agentId: 'main',
        result: { summary: '', compactedCount: 1, tokensBefore: 100, tokensAfter: 50 },
      }),
    );

    expect(h.sut.load([USER_DEFERRED]).alreadyAvailable).toEqual([USER_DEFERRED]);
    const redeclared = await declareSchemas(h);
    expect(redeclared?.tools?.map((tool) => tool.name)).toEqual([USER_DEFERRED]);
  });

  it('clears the pending ledger after a full-prefix context splice', () => {
    const h = createHarness();
    registerMcp(h, new StubMcpTool(MCP_ALPHA));

    h.sut.load([MCP_ALPHA]);
    h.eventBus.publish(
      new ContextSpliced({ agentId: 'main', start: 0, deleteCount: 2, messages: [] }),
    );
    expect(h.sut.load([MCP_ALPHA]).toLoad).toEqual([MCP_ALPHA]);
  });

  it('keeps the pending ledger across a compaction replacement splice', async () => {
    const h = createHarness();
    registerMcp(h, new StubMcpTool(MCP_ALPHA));

    h.sut.load([MCP_ALPHA]);
    h.eventBus.publish(
      new ContextSpliced({
        agentId: 'main',
        start: 0,
        deleteCount: 2,
        messages: [userMessage('Compacted summary.')],
      }),
    );

    expect(h.sut.load([MCP_ALPHA]).alreadyAvailable).toEqual([MCP_ALPHA]);
    const declared = await declareSchemas(h);
    expect(declared?.tools?.map((tool) => tool.name)).toEqual([MCP_ALPHA]);
  });

  it('reconciles the pending ledger with history when a mid-history splice removes schema messages', async () => {
    const h = createHarness();
    registerMcp(h, new StubMcpTool(MCP_ALPHA));
    registerMcp(h, new StubMcpTool(MCP_BETA));

    h.sut.load([MCP_ALPHA]);
    await declareSchemas(h);
    h.sut.load([MCP_BETA]);
    await declareSchemas(h, 2);
    expect(h.sut.load([MCP_ALPHA]).alreadyAvailable).toEqual([MCP_ALPHA]);
    expect(h.sut.load([MCP_BETA]).alreadyAvailable).toEqual([MCP_BETA]);

    h.contextMemory.entries.splice(1, 1);
    h.eventBus.publish(
      new ContextSpliced({ agentId: 'main', start: 1, deleteCount: 2, messages: [] }),
    );

    expect(h.sut.load([MCP_ALPHA]).alreadyAvailable).toEqual([MCP_ALPHA]);
    expect(h.sut.load([MCP_BETA]).toLoad).toEqual([MCP_BETA]);
  });

  it('keeps the pending ledger across tail appends', () => {
    const h = createHarness();
    registerMcp(h, new StubMcpTool(MCP_ALPHA));

    h.sut.load([MCP_ALPHA]);
    h.eventBus.publish(
      new ContextSpliced({
        agentId: 'main',
        start: 3,
        deleteCount: 0,
        messages: [userMessage('x')],
      }),
    );
    expect(h.sut.load([MCP_ALPHA]).alreadyAvailable).toEqual([MCP_ALPHA]);
  });

  it('renders the select_tools tool output per name for mixed load results', async () => {
    const h = createHarness();
    registerMcp(h, new StubMcpTool(MCP_ALPHA));
    registerMcp(h, new StubMcpTool(MCP_BETA));
    h.contextMemory.entries.push(schemaMessage(MCP_ALPHA));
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
        'No additional tools can be loaded right now; use the tools you already have.' +
        NO_ALIAS_GUIDANCE,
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
        'No additional tools can be loaded right now; use the tools you already have.' +
        NO_ALIAS_GUIDANCE,
      isError: true,
    });
  });

  it('classifies an active static tool as alreadyCallable', () => {
    const h = createHarness();
    registerBuiltin(h, new EchoTool());

    expect(h.sut.load(['Echo'])).toEqual({
      schemas: [],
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
    });
    expect(h.contextMemory.appended).toHaveLength(0);
  });

  it('suggests the announced name for a casing-only miss', () => {
    const h = createHarness();
    registerMcp(h, new StubMcpTool(MCP_ALPHA));

    expect(h.sut.load(['MCP__SRV__ALPHA'])).toEqual({
      schemas: [],
      toLoad: [],
      alreadyAvailable: [],
      alreadyCallable: [],
      staleLoaded: [],
      policyDenied: [],
      unknown: ['MCP__SRV__ALPHA'],
      escalated: {},
      consecutiveFailures: 1,
      suggestions: { MCP__SRV__ALPHA: [MCP_ALPHA] },
      loadable: [MCP_ALPHA],
    });
  });

  it('suggests candidates when the input is a substring of a loadable name', () => {
    const h = createHarness();
    registerMcp(h, new StubMcpTool(MCP_ALPHA));

    expect(h.sut.load(['mcp__alpha'])).toEqual({
      schemas: [],
      toLoad: [],
      alreadyAvailable: [],
      alreadyCallable: [],
      staleLoaded: [],
      policyDenied: [],
      unknown: ['mcp__alpha'],
      escalated: {},
      consecutiveFailures: 1,
      suggestions: { mcp__alpha: [MCP_ALPHA] },
      loadable: [MCP_ALPHA],
    });
  });

  it('suggests candidates when the input contains a candidate name segment', () => {
    const h = createHarness();
    registerMcp(h, new StubMcpTool(MCP_ALPHA));

    expect(h.sut.load(['alpha_extra'])).toEqual({
      schemas: [],
      toLoad: [],
      alreadyAvailable: [],
      alreadyCallable: [],
      staleLoaded: [],
      policyDenied: [],
      unknown: ['alpha_extra'],
      escalated: {},
      consecutiveFailures: 1,
      suggestions: { alpha_extra: [MCP_ALPHA] },
      loadable: [MCP_ALPHA],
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
      reason:
        `"${MCP_GONE}" is disabled by the current tool policy. select_tools cannot enable it. ` +
        'Do not retry unless the policy changes; use an available tool instead.',
    },
    {
      kind: 'staleLoaded',
      reason:
        `"${MCP_GONE}" was previously selected or loaded but is no longer registered. ` +
        'select_tools cannot restore it. Do not select it again unless a new <tools_added> announcement lists it.',
    },
    {
      kind: 'unknown',
      reason:
        `Unknown tool: ${MCP_GONE}. ${UNKNOWN_SELECTION_REASON}` +
        'No additional tools can be loaded right now; use the tools you already have.' +
        NO_ALIAS_GUIDANCE,
    },
  ] as const)(
    'classifies $kind and preserves its reason on repeated failure',
    async ({ kind, reason }) => {
      const h = createHarness();
      if (kind === 'policyDenied') deniedToolNames = new Set([MCP_GONE]);
      if (kind === 'staleLoaded') {
        const registration = registerMcp(h, new StubMcpTool(MCP_GONE));
        h.contextMemory.entries.push(schemaMessage(MCP_GONE));
        registration.dispose();
      }
      expect(h.sut.load([MCP_GONE])).toEqual({
        schemas: [],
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
      });
      const tool = h.ix.createInstance(SelectToolsTool);
      const execution = tool.resolveExecution({ names: [MCP_GONE] });
      if (execution.isError === true) throw new Error('expected a runnable execution');
      expect(
        await execution.execute({
          turnId: 1,
          toolCallId: 'call',
          signal: new AbortController().signal,
        }),
      ).toEqual({
        output:
          `${reason}\n"${MCP_GONE}" has already failed selection 2 times. ` +
          'Stop retrying this name until its availability changes.',
        isError: true,
      });
    },
  );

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

  it('reports a pending selection as currently unavailable when the tool vanishes before landing', () => {
    const h = createHarness();
    const registration = registerMcp(h, new StubMcpTool(MCP_ALPHA));

    expect(h.sut.load([MCP_ALPHA]).toLoad).toEqual([MCP_ALPHA]);
    registration.dispose();

    const reselect = h.sut.load([MCP_ALPHA]);
    expect(reselect.staleLoaded).toEqual([MCP_ALPHA]);
    expect(reselect.alreadyAvailable).toEqual([]);
    expect(reselect.toLoad).toEqual([]);
  });

  it('does not suggest a disconnected loaded name as a did-you-mean candidate', () => {
    const h = createHarness();
    const registration = registerMcp(h, new StubMcpTool(MCP_ALPHA));
    h.contextMemory.entries.push(schemaMessage(MCP_ALPHA));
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
    expect(result.output).toContain(
      `Unknown tool: mcp__Ghost__tool. ${UNKNOWN_SELECTION_REASON}Loadable tools: ${MCP_ALPHA}.${NO_ALIAS_GUIDANCE}`,
    );
    expect(result.output).toContain(
      `Unknown tool: mcp__ghost__tool. ${UNKNOWN_SELECTION_REASON}Loadable tools: ${MCP_ALPHA}.${NO_ALIAS_GUIDANCE}`,
    );
    const second = h.sut.load(['mcp__Ghost__tool', 'mcp__ghost__tool']);
    expect(second.consecutiveFailures).toBe(2);
    expect(second.escalated).toEqual({ mcp__Ghost__tool: 2, mcp__ghost__tool: 2 });
  });
});

describe('AgentToolSelectService consecutive failures', () => {
  it('counts failed calls across different names and turns, not names within a batch', () => {
    const h = createHarness();
    expect(h.sut.load(['Automation', 'automations', 'AutomationList']).consecutiveFailures).toBe(1);
    h.eventBus.publish(new TurnStarted({ agentId: 'main', turnId: 99, origin: { kind: 'user' } }));
    expect(h.sut.load(['mcp__example__automation']).consecutiveFailures).toBe(2);
    expect(h.sut.load(['another_name']).consecutiveFailures).toBe(3);
  });

  it('appends one cross-name warning after three failures without replacing the reasons', async () => {
    const h = createHarness();
    h.contextMemory.entries.push(schemaMessage(MCP_GONE));
    deniedToolNames = new Set(['DisabledTool']);
    h.sut.load(['first_guess']);
    h.sut.load(['second_guess']);
    const tool = h.ix.createInstance(SelectToolsTool);
    const execution = tool.resolveExecution({ names: ['DisabledTool', MCP_GONE, 'third_guess'] });
    if (execution.isError === true) throw new Error('expected a runnable execution');
    const result = await execution.execute({
      turnId: 1,
      toolCallId: 'call',
      signal: new AbortController().signal,
    });
    expect(result.isError).toBe(true);
    expect(result.output).toContain('disabled by the current tool policy');
    expect(result.output).toContain('no longer registered');
    expect(result.output).toContain('Unknown tool: third_guess.');
    if (typeof result.output !== 'string') throw new Error('expected text output');
    expect(result.output.match(/3 consecutive select_tools calls/g)).toHaveLength(1);
    expect(result.output).toContain('Stop guessing names or retrying unavailable tools.');
    expect(result.output).not.toContain('has already failed selection');
  });

  it.each(['new', 'loaded', 'static', 'mixed'] as const)(
    'resets the call streak but preserves unrelated failures on %s success',
    (kind) => {
      const h = createHarness();
      registerMcp(h, new StubMcpTool(MCP_ALPHA));
      registerBuiltin(h, new EchoTool());
      if (kind === 'loaded') h.contextMemory.entries.push(schemaMessage(MCP_ALPHA));
      h.sut.load([MCP_GONE]);
      expect(h.sut.load([MCP_GONE]).escalated[MCP_GONE]).toBe(2);
      const names =
        kind === 'static' ? ['Echo'] : kind === 'mixed' ? [MCP_ALPHA, MCP_GONE] : [MCP_ALPHA];
      const success = h.sut.load(names);
      expect(success.consecutiveFailures).toBe(0);
      expect(success.escalated).toEqual(kind === 'mixed' ? { [MCP_GONE]: 3 } : {});
      const next = h.sut.load([MCP_GONE]);
      expect(next.consecutiveFailures).toBe(1);
      expect(next.escalated).toEqual({ [MCP_GONE]: kind === 'mixed' ? 4 : 3 });
    },
  );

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

  it.each(['add', 'remove', 'policy', 'disclosure'] as const)(
    'resets both counters when tools change: %s',
    (change) => {
      const h = createHarness();
      const registration = registerMcp(h, new StubMcpTool(MCP_ALPHA));
      h.sut.load([MCP_GONE]);
      h.sut.load([MCP_GONE]);
      if (change === 'add') registerMcp(h, new StubMcpTool(MCP_BETA));
      if (change === 'remove') registration.dispose();
      if (change === 'policy') deniedToolNames = new Set(['UnregisteredTool']);
      if (change === 'disclosure') {
        registration.dispose();
        registerMcp(h, new StubMcpTool(MCP_ALPHA), 'inline');
      }
      const next = h.sut.load([MCP_GONE]);
      expect(next.consecutiveFailures).toBe(1);
      expect(next.escalated).toEqual({});
    },
  );

  it('observes changes at announcement boundaries even if tools later revert', async () => {
    const h = createHarness();
    h.sut.load([MCP_GONE]);
    h.sut.load([MCP_GONE]);
    const registration = registerMcp(h, new StubMcpTool(MCP_ALPHA));
    await h.sut.prepareForRequest();
    h.sut.loadableToolsAnnouncement();
    registration.dispose();
    await h.sut.prepareForRequest();
    expect(h.sut.load([MCP_GONE]).consecutiveFailures).toBe(1);
  });

  it('does not reset for registry ordering, repeated announcements or compaction', async () => {
    const h = createHarness();
    registerMcp(h, new StubMcpTool(MCP_ALPHA));
    registerMcp(h, new StubMcpTool(MCP_BETA));
    h.sut.load([MCP_GONE]);
    registerMcp(h, new StubMcpTool(MCP_ALPHA));
    await h.sut.prepareForRequest();
    h.sut.loadableToolsAnnouncement();
    h.contextMemory.clear();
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
    h.contextMemory.entries.push(schemaMessage(MCP_GONE));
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

describe('AgentToolSelectService executor interception', () => {
  it('the executor settles the intercepted call without running the tool', async () => {
    const h = createExecutorHarness();
    const alpha = new StubMcpTool(MCP_ALPHA);
    registerMcp(h, alpha);

    const results = await execute(h, toolCall('call-1', MCP_ALPHA));
    expect(results).toHaveLength(1);
    expect(results[0]!.result.isError).toBe(true);
    expect(results[0]!.result.output).toContain('is available but not loaded');
    expect(alpha.calls).toBe(0);
  });

  it('the executor returns loading guidance before validating args for an unloaded MCP tool', async () => {
    const h = createExecutorHarness();
    const alpha = new StubMcpTool(MCP_ALPHA, 'mcp ok', REQUIRED_PAYLOAD_PARAMETERS);
    registerMcp(h, alpha);

    const results = await execute(h, toolCall('call-1', MCP_ALPHA, { unexpected: true }));
    expect(results).toHaveLength(1);
    expect(results[0]!.result).toEqual({
      output:
        `Tool "${MCP_ALPHA}" is available but not loaded. ` +
        `Call select_tools with ["${MCP_ALPHA}"] first, then call the tool.`,
      isError: true,
      stopTurn: false,
    });
    expect(alpha.calls).toBe(0);
  });

  it('the executor runs the tool once its schema is loaded', async () => {
    const h = createExecutorHarness();
    const alpha = new StubMcpTool(MCP_ALPHA);
    registerMcp(h, alpha);
    h.contextMemory.entries.push(schemaMessage(MCP_ALPHA));

    const results = await execute(h, toolCall('call-1', MCP_ALPHA));
    expect(results).toHaveLength(1);
    expect(results[0]!.result.output).toBe('mcp ok');
    expect(alpha.calls).toBe(1);
  });

  it('the executor rejects a loaded MCP tool when the profile disables it', async () => {
    const h = createExecutorHarness();
    const alpha = new StubMcpTool(MCP_ALPHA);
    registerMcp(h, alpha);
    h.contextMemory.entries.push(schemaMessage(MCP_ALPHA));
    activeToolNames = new Set([]);

    const results = await execute(h, toolCall('call-1', MCP_ALPHA));

    expect(results).toHaveLength(1);
    expect(results[0]!.result).toEqual({
      output: `Tool "${MCP_ALPHA}" was loaded but is no longer active. Ask the user to enable it before calling it again.`,
      isError: true,
      stopTurn: false,
    });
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

  it('intercepts an unloaded deferred user tool and runs it after selection', async () => {
    const h = createExecutorHarness();
    const dashboard = new EchoTool(USER_DEFERRED);
    registerUser(h, dashboard, 'deferred');

    const beforeLoad = await execute(h, toolCall('call-1', USER_DEFERRED));
    expect(beforeLoad[0]!.result.output).toContain('is available but not loaded');
    expect(dashboard.calls).toBe(0);

    h.contextMemory.entries.push(schemaMessage(USER_DEFERRED));
    const afterLoad = await execute(h, toolCall('call-2', USER_DEFERRED));
    expect(afterLoad[0]!.result.output).toBe('echo ok');
    expect(dashboard.calls).toBe(1);
  });
});

describe('AgentToolSelectService missing tool wording', () => {
  it('tells a loaded-but-disconnected MCP tool apart from an unknown name', async () => {
    const h = createExecutorHarness();
    h.contextMemory.entries.push(schemaMessage(MCP_GONE));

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

  it('reports a loaded user tool that is no longer registered', async () => {
    const h = createExecutorHarness();
    const registration = registerUser(h, new EchoTool(USER_DEFERRED), 'deferred');
    h.contextMemory.entries.push(schemaMessage(USER_DEFERRED));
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
      'If you have not seen a loadable-tools announcement in this session, ' +
        'no tools are currently loadable.',
    );
  });

  it('announces only the most relevant tools when the loadable catalog is large', async () => {
    const h = createHarness();
    for (let index = 0; index < 19; index += 1) {
      registerMcp(
        h,
        new StubMcpTool(
          `mcp__srv__tool_${index}`,
          'ok',
          undefined,
          `Utility ${index} for unrelated work`,
        ),
      );
    }
    registerMcp(
      h,
      new StubMcpTool(
        'mcp__db__query',
        'ok',
        undefined,
        'Run SQL queries against the analytics database',
      ),
    );
    h.contextMemory.entries.push(userMessage('query the analytics database for revenue'));

    await h.sut.prepareForRequest();
    const text = announcementContentText(h.sut.retrievedToolsAnnouncement());
    expect(text).toContain('<tools_relevant>');
    expect(text).toContain('mcp__db__query');
    expect(text).toContain('Call select_tools with exact names');
    expect(text).not.toContain('mcp__srv__tool_0');
    expect(text).not.toContain('<tools_added>');
    expect(telemetryRecords).toContainEqual({
      event: 'tool_retrieval',
      properties: expect.objectContaining({
        mode: 'announce',
        catalog_size: 20,
        candidate_count: 20,
        matched: true,
      }),
    });
    expect(h.sut.search('database', 3)[0]?.name).toBe('mcp__db__query');
    expect(telemetryRecords).toContainEqual({
      event: 'tool_retrieval',
      properties: expect.objectContaining({ mode: 'search', catalog_size: 20, matched: true }),
    });
  });

  it('keeps only the latest retrieved-tools block in request history', () => {
    const h = createHarness();
    const retrieved = (text: string): ContextMessage => ({
      role: 'system',
      content: [{ type: 'text', text }],
      toolCalls: [],
      origin: { kind: 'injection', variant: RETRIEVED_TOOLS_VARIANT },
    });
    h.contextMemory.entries.push(retrieved('old'), userMessage('hi'), retrieved('latest'));

    const shaped = h.sut.shapeHistory(h.contextMemory.entries);
    const blocks = shaped.filter(
      (entry) =>
        entry.origin?.kind === 'injection' && entry.origin.variant === RETRIEVED_TOOLS_VARIANT,
    );

    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.content[0]).toEqual({ type: 'text', text: 'latest' });
  });

  it('announces an initially empty set once, including across turns', async () => {
    const h = createHarness();
    registerBuiltin(h, new EchoTool());
    const first = await announce(h);
    expect(first).toContain(
      'No tools are currently available for dynamic loading in this session.',
    );
    expect(first).toContain('use the tools you already have');
    expect(await announce(h, 2)).toBeUndefined();

    h.eventBus.publish(new TurnStarted({ agentId: 'main', turnId: 99, origin: { kind: 'user' } }));
    expect(await announce(h)).toBeUndefined();
  });

  it.each([false, true])(
    'announces emptiness once after legacy removal, with earlier empty announcement: %s',
    async (earlierEmpty) => {
      const h = createHarness();
      if (earlierEmpty) await announce(h);
      for (const tag of ['tools_added', 'tools_removed']) {
        h.contextMemory.entries.push({
          role: 'user',
          content: [{ type: 'text', text: `<${tag}>\n${MCP_ALPHA}\n</${tag}>` }],
          toolCalls: [],
          origin: { kind: 'system_trigger', name: LOADABLE_TOOLS_VARIANT },
        });
      }
      h.eventBus.publish(
        new TurnStarted({ agentId: 'main', turnId: 99, origin: { kind: 'user' } }),
      );
      expect(await announce(h)).toContain(
        'No tools are currently available for dynamic loading in this session.',
      );
      expect(await announce(h, 2)).toBeUndefined();
    },
  );

  it('announces additions after an empty set and emptiness after the last removal', async () => {
    const h = createHarness();
    await announce(h);

    const registration = registerMcp(h, new StubMcpTool(MCP_ALPHA));
    h.eventBus.publish(new TurnStarted({ agentId: 'main', turnId: 99, origin: { kind: 'user' } }));
    const added = await announce(h);
    expect(added).toContain(`<tools_added>\n${MCP_ALPHA}\n</tools_added>`);
    expect(added).not.toContain('No tools are currently available');

    registration.dispose();
    h.eventBus.publish(new TurnStarted({ agentId: 'main', turnId: 100, origin: { kind: 'user' } }));
    const removed = await announce(h);
    expect(removed).toContain(`<tools_removed>\n${MCP_ALPHA}\n</tools_removed>`);
    expect(removed).toContain(
      'No tools are currently available for dynamic loading in this session.',
    );

    h.eventBus.publish(new TurnStarted({ agentId: 'main', turnId: 101, origin: { kind: 'user' } }));
    expect(await announce(h)).toBeUndefined();
  });

  it('does not call a partial removal an empty set', async () => {
    const h = createHarness();
    const alpha = registerMcp(h, new StubMcpTool(MCP_ALPHA));
    registerMcp(h, new StubMcpTool(MCP_BETA));
    await announce(h);

    alpha.dispose();
    h.eventBus.publish(new TurnStarted({ agentId: 'main', turnId: 99, origin: { kind: 'user' } }));
    const removed = await announce(h);
    expect(removed).toContain(`<tools_removed>\n${MCP_ALPHA}\n</tools_removed>`);
    expect(removed).not.toContain('No tools are currently available');
  });

  it('announces an empty set when policy excludes every deferred tool', async () => {
    const h = createHarness();
    registerMcp(h, new StubMcpTool(MCP_ALPHA));
    activeToolNames = new Set();
    const first = await announce(h);
    expect(first).toContain(
      'No tools are currently available for dynamic loading in this session.',
    );
    expect(first).not.toContain(MCP_ALPHA);
  });

  it('re-announces an empty set after compaction removes its announcement', async () => {
    const h = createHarness();
    await announce(h);
    h.contextMemory.clear();
    expect(await announceAfterCompaction(h)).toContain(
      'No tools are currently available for dynamic loading in this session.',
    );
  });

  it('produces delta announcements independently of model capabilities for resolver filtering', async () => {
    capabilities = makeCapabilities({ tool_use: true });
    const h = createHarness();
    await announce(h);
    registerMcp(h, new StubMcpTool(MCP_ALPHA));
    expect(await announce(h, 2)).toContain(`<tools_added>\n${MCP_ALPHA}\n</tools_added>`);
  });

  it('announces the full loadable set on first run, then stays silent while unchanged', async () => {
    const h = createHarness();
    registerMcp(h, new StubMcpTool(MCP_BETA));
    registerMcp(h, new StubMcpTool(MCP_ALPHA));

    const first = await announce(h);
    expect(first).toContain(`<tools_added>\n${MCP_ALPHA}\n${MCP_BETA}\n</tools_added>`);
    expect(first).not.toContain('<tools_removed>');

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

  it.each([false, true])(
    'skips inline-only updates without blocking later changes (deferred tools: %s)',
    async (withDeferred) => {
      const h = createHarness();
      const original = h.registry.register(new EchoTool(), { source: 'builtin' });
      disposables.add(original);
      if (withDeferred) registerMcp(h, new StubMcpTool(MCP_ALPHA));
      await announce(h);
      original.dispose();
      registerBuiltin(h, new EchoTool('Echo', 'Updated description.'));
      const before = h.contextMemory.entries.length;
      expect(await announce(h, 2)).toBeUndefined();
      expect(h.contextMemory.entries).toHaveLength(before);

      const added = registerMcp(h, new StubMcpTool(MCP_BETA));
      expect(await announce(h, 3)).toContain(`<tools_added>\n${MCP_BETA}\n</tools_added>`);
      added.dispose();
      expect(await announce(h, 4)).toContain(`<tools_removed>\n${MCP_BETA}\n</tools_removed>`);
      expect(await announce(h, 5)).toBeUndefined();
    },
  );

  it('checks policy changes after a skipped inline-only update', async () => {
    const h = createHarness();
    const original = h.registry.register(new EchoTool(), { source: 'builtin' });
    disposables.add(original);
    registerMcp(h, new StubMcpTool(MCP_ALPHA));
    await announce(h);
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
    h.eventBus.publish(new TurnStarted({ agentId: 'main', turnId: 99, origin: { kind: 'user' } }));

    const diff = await announce(h);
    expect(diff).toContain(`<tools_added>\n${MCP_GAMMA}\n</tools_added>`);
    expect(diff).toContain(`<tools_removed>\n${MCP_BETA}\n</tools_removed>`);
  });

  it('re-announces the full set after compaction discards the history', async () => {
    const h = createHarness();
    registerMcp(h, new StubMcpTool(MCP_ALPHA));
    registerMcp(h, new StubMcpTool(MCP_BETA));

    await announce(h);
    expect(await announce(h, 2)).toBeUndefined();

    h.contextMemory.clear();
    const reannounced = await announceAfterCompaction(h);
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
    expect(h.contextMemory.history().at(-1)?.origin).toMatchObject({
      disclosure: { kind: 'delta', revision: 2 },
    });
    expect(await announce(h, 3)).toBeUndefined();
  });

  it('announces only profile-active tools', async () => {
    const h = createHarness();
    registerMcp(h, new StubMcpTool(MCP_ALPHA));
    registerMcp(h, new StubMcpTool(MCP_BETA));
    activeToolNames = new Set([MCP_BETA]);

    const first = await announce(h);
    expect(first).toContain(`<tools_added>\n${MCP_BETA}\n</tools_added>`);
    expect(first).not.toContain(MCP_ALPHA);
  });
});
