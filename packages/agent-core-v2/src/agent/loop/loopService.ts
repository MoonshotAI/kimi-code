import { randomUUID,
} from 'node:crypto';
import { EventEmitter,
} from 'node:events';

import { Disposable, toDisposable, type IDisposable } from '#/_base/di/lifecycle';
import { IInstantiationService, ref, type LiveRef } from '#/_base/di/instantiation';
import { Emitter } from '#/_base/event';
import { ILogService } from '#/_base/log/log';
import { defineState } from '#/state/state';
import { abortError, isUserCancellation, userCancellationReason } from '#/_base/utils/abort';
import { toErrorMessage } from '#/_base/errors/errorMessage';
import { parseBooleanEnv } from '#/_base/utils/env';
import { AgentLoopRequestObserver, apiRequestId, type LLMRequestTrace,
} from './requestObservation';
import { registerAgentMediaPolicy, registerAgentMediaTools } from './mediaPolicy';
import type { RequestConfigSnapshot } from './requesterContract';
import { createStructureRecovery, createStructureResolver } from '@moonshot-ai/core/llm/policy/structure';
import type { FinishReason, LlmNoticeInput, LlmOutcome, LlmTiming,
} from '@moonshot-ai/core/llm/response';
import { mergeUsagePatch, toPublicUsage, type TokenUsage,
} from '@moonshot-ai/core/llm/usage';
import { shouldRenderWallTime } from '#/agent/contextMemory/toolResultRender';
import { createBashToolSchemaResolver } from './bashToolSchemaResolver';
import { createManagedInstructionsResolver } from './managedInstructionsPolicy';
import { createSubagentRestrictionResolver } from './subagentRestrictionPolicy';
import { RequestMetadataTracker, createRequestMetadataResolver } from './requestMetadata';
import { IAgentMediaResolverService } from '#/agent/media/mediaResolver';
import { IAgentToolSelectService } from '#/features/toolSelect/toolSelect';
import { createToolSelectResolver } from '#/features/toolSelect/toolSelectPolicy';
import { createCompactionBoundaryResolver } from '#/features/compaction/compactionBoundary';
import { IAgentToolActivationService } from '#/agent/toolActivation/toolActivation';

import { ISessionRequestAttributionService } from '#/session/requestAttribution/requestAttribution';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { visibilityClientKind } from '#/app/clientKind/clientKind';
import {
  IManagedPolicyService,
  withManagedInstructions,
} from '#/app/managedPolicy/managedPolicy';
import { credentialRecovery } from '@moonshot-ai/core/llm/policy/credentials';
import { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import { agentTaskInfo } from '#/features/task/agent/handler';
import { IAgentTaskHistoryService } from '#/features/task/agent/taskService';
import { IAgentTaskLifecycleBridge, type AgentTaskLifecycleBridge } from '#/features/task/agent/taskLifecycle';
import { TERMINAL_STATUSES } from '#/features/task/agent/types';
import { IAgentTaskOutputService, taskNotificationId } from '#/features/task/agent/taskOutput';
import { restoreTaskCompletions } from '#/features/task/agent/completionRestore';
import { completionMessage as coreCompletionMessage, type ToolCompletionInput } from '@moonshot-ai/core/loop/tool/outcome';
import { IConfigService } from '#/app/config/config';
import {
  createUserMessage,
  type AssistantMessage,
  type ContentPart,
  type Message,
  type ToolDescription as Tool,
  type UserMessage,
} from '@moonshot-ai/core/llm/message';
import { BugIndicatingError, ErrorCodes, Error2, fromErrorPayload, isCodedError, isError2, toKimiErrorPayload,
} from '#/errors';
import { retryErrorFields,
} from '#/_base/utils/retry';
import { AgentErrorEvent,
} from '#/features/mcp/agent/mcpEvents';
import type {
  TurnEndedEvent as TurnEndedTelemetryEvent,
  TurnInterruptedEvent,
  TurnStartedEvent as TurnStartedTelemetryEvent,
} from '#/app/telemetry/events';
import { isTurnStartingBlocked, turnStartingBlockedError,
} from '#/wire/turnOutcome';
import type { HookImplementerRegistration, HookRegistration } from '@moonshot-ai/core/hook/registry';
import { newMessageId } from '#/agent/contextMemory/messageId';
import { type PromptOrigin } from '#/agent/contextMemory/types';
import { gateImageFormatParts } from '#/agent/media/image-compress';
import { daemonFileRefFromPart } from '#/agent/media/mediaRef';
import { materializePromptDaemonRefs } from '#/agent/media/promptMediaIntake';
import { ISessionMediaStore } from '#/agent/media/sessionMediaStore';
import {
  IAgentProfileService,
  type ApplyProfileOptions,
  type BindAgentInput,
  type ProfileBindingSnapshot,
  type ProfileData,
  type ProfileModelContext,
  type ProfileSetModelResult,
  type ProfileUpdateData,
  type ResolvedAgentProfile,
  type SystemPromptContext,
} from '#/agent/profile/profile';
import type {
  LlmRequest,
  LlmRequestModel,
  ThinkingEffort,
} from '@moonshot-ai/core/llm/request';
import type { ModelCapability } from '#/features/providerCatalog/catalog/capability';
import {
  requesterContents,
  type InitializedLlmRequester,
  type InitializedLlmRequestPart,
} from '@moonshot-ai/core/llm/requester';
import { createLlmRequesterExecution } from '@moonshot-ai/core/llm/policy/policy';
import { resolveMaxOutputTokens } from '#/features/providerCatalog/catalog/model/completion-budget';
import type { ModelOverrides } from '#/features/providerCatalog/catalog/model/model.types';
import { getProviderDefinition } from '#/features/providerCatalog/catalog/provider/provider-definition';
import { THINKING_SECTION } from '#/features/providerCatalog/config/configSection';
import { IProviderDiscoveryService } from '#/features/providerCatalog/config/discovery';
import { ISessionAgentProfileCatalog } from '#/session/sessionAgentProfileCatalog/sessionAgentProfileCatalog';
import { AgentSpaceImpl } from '#/agent/agentContext/agentSpace';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentStateService } from '#/agent/state/agentState';
import { IFileService } from '#/app/file/fileService';
import { IEventService } from '#/app/event/event';
import { IPluginService } from '#/features/plugin/app/plugin';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionRunGate } from '#/session/sessionActivity/sessionRunGate';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { ISessionMetadata } from '#/session/sessionMetadata/sessionMetadata';
import { recordPromptVisibility } from '#/session/sessionMetadata/promptMetadata';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { IEventBus, ISessionEventBus } from '#/app/event/eventBus';
import { IWireService } from '#/wire/wire';
import { LOOP_CONTROL_SECTION } from './configSection';
import type { LoopControl } from './loopControlConfig';
import {
  IAgentLoopSeed,
  IAgentLoopService,
  type LoopCancelOptions,
  type LoopCancelTarget,
  type LoopDetachedTask,
  type LoopNotify,
  type LoopRunResult,
  type LoopNotifyMessage,
  type LoopNotifyHandle,
  type LoopRequestContent,
  type LoopSnapshot,
  type LoopSteerCheck,
  type QueuedSteerState,
  type LoopSubmitResult,
  type LoopSuspensionBarrier,
  type PromptSnapshot,
  type SteerResult,
  type TurnResult,
} from './loop';
import { TurnCancel, turnInterruptReason, turnKey,
} from './turnOps';
import {
  createLoop,
  createMaxStepsHook,
  pairedRequestMessages,
  type ContextCheckpoint,
  type Loop,
  type LoopEmitted,
  type LoopGate,
  type LoopHold,
  type LoopHoldKind,
  type FullLoopLlmRequester,
  type LoopHooks,
  type MessageAppendingEvent,
  type QuiesceAndCloseOptions,
  type StepStartingEvent,
  type TurnOutcome,
  type TurnStartingEvent,
} from '@moonshot-ai/core/loop/index';
import { createLoopHookRegistry } from '@moonshot-ai/core/hook/loop/registry';
import { AgentLoopEvent } from './agentLoopEvent';
import { decode1xRecords, decodeLoopState1x, type Decoded1x, type DecodedLoopState1x } from '#/wire/v1x/index';
import { LoopJournal } from './journal';
import { IAgentPromptService } from '#/agent/prompt/promptService';
import { AgentNotificationProjection } from './notificationProjection';
import { AgentLoopProfileAdapter } from './profileAdapter';
import { IAcpTurnRunnerService } from '#/agent/acp/acpTurnRunnerService';
import { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';
import { requestModelOf } from '#/features/providerCatalog/catalog/requester';

export type LoopInterruptReason = 'aborted' | 'max_steps' | 'error' | 'steered';

const KIMI_CODE_INFINITE_RETRY_ENV = 'KIMI_CODE_INFINITE_RETRY';
const REQUEST_CONFIG_SECTIONS: ReadonlySet<string> = new Set([
  LOOP_CONTROL_SECTION,
  THINKING_SECTION,
  'modelOverrides',
]);

export const loopDisposingKey = defineState<boolean>('loop.disposing', () => false);

const MAX_STEP_SIGNAL_LISTENERS = 64;

interface RuntimeStepState {
  readonly number: number;
  readonly uuid: string;
  readonly signal: AbortSignal;
  entry?: AssistantMessage;
  usage?: TokenUsage;
  timing?: LlmTiming;
  providerFinishReason?: FinishReason;
  rawFinishReason?: string;
  llmOutcomeType?: LlmOutcome['type'];
  pendingToolIds: Set<string>;
}

type RuntimeTurnEndedEvent = Extract<LoopEmitted, { type: 'turn.ended' }>;

interface ActiveTurnRuntime {
  readonly id: number;
  readonly controller: AbortController;
  steerController: AbortController;
  readonly startedAt: number;
  steps: number;
  gatedSteps: number;
  readonly stepIds: Map<number, string>;
  current: RuntimeStepState | undefined;
  lastStopReason: FinishReason | undefined;
  stopReason: string | undefined;
  retry: { failedAttempt: number; nextAttempt: number; maxAttempts: number; delayMs: number; errorName?: string; statusCode?: number } | undefined;
  streamPartCount: number;
  mode: 'agent' | 'plan' | undefined;
  providerType: string | undefined;
  protocol: string | undefined;
  telemetryStarted: boolean;
}

function createStepState(number: number, signal: AbortSignal, uuid: string = randomUUID()): RuntimeStepState {
  return { number, uuid, signal, pendingToolIds: new Set() };
}

export class AgentLoopService extends Disposable implements IAgentLoopService {
  declare readonly _serviceBrand: undefined;

  private readonly requesterExecution = createLlmRequesterExecution();
  private readonly observer: AgentLoopRequestObserver;
  private readonly attribution: ISessionRequestAttributionService;
  private readonly requestMetadata: RequestMetadataTracker;
  private readonly suppressedTaskNotifications = new Map<string, 'live' | 'persistent'>();
  private readonly suspensionBarriers = new Set<LoopSuspensionBarrier>();
  private steerCheck: LoopSteerCheck | undefined;
  private checkedSteers: Promise<void> = Promise.resolve();
  private readonly queuedSteers = new Map<string, QueuedSteerState>();
  private readonly queuedSteersEmitter = this._register(new Emitter<void>());
  readonly onDidChangeQueuedSteers = this.queuedSteersEmitter.event;
  private taskReconciliation: Promise<void> | undefined;
  readonly loop: Loop;
  private startupGate: LoopGate | undefined;
  private released = false;
  private readonly beforeStartTasks = new Map<string, () => Promise<void> | void>();
  private beforeStartClosed = false;
  private readyPromise: Promise<void> | undefined;
  private closePromise: Promise<void> | undefined;
  private quiesceClosePromise: Promise<void> | undefined;
  private readonly loopHooks = createLoopHookRegistry();
  private readonly journal: LoopJournal;
  private readonly prompts: IAgentPromptService;
  private readonly notifications = new AgentNotificationProjection();
  private readonly profileAdapter: AgentLoopProfileAdapter;

  constructor(
    @IAgentToolExecutorService private readonly toolExecutor: IAgentToolExecutorService,
    @ref(IAgentLoopSeed) private readonly seed: LiveRef<IAgentLoopSeed>,
    @IConfigService private readonly config: IConfigService,
    @IEventDispatcher private readonly dispatcher: IEventDispatcher,
    @IEventBus private readonly eventBus: IEventBus,
    @ISessionEventBus private readonly sessionBus: ISessionEventBus,
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @ITelemetryService private readonly telemetry: ITelemetryService,
    @ISessionMetadata private readonly metadata: ISessionMetadata,
    @IEventService private readonly eventService: IEventService,
    @ISessionContext private readonly sessionContext: ISessionContext,
    @IAgentStateService private readonly states: IAgentStateService,
    @IWireService private readonly wire: IWireService,
    @IInstantiationService private readonly instantiation: IInstantiationService,
    @IProviderCatalogService private readonly providerCatalog: IProviderCatalogService,
    @IBootstrapService private readonly bootstrap: IBootstrapService,
    @ISessionRequestAttributionService attribution: ISessionRequestAttributionService,
    @IAgentPromptService prompts: IAgentPromptService,
    @IAgentProfileService private readonly profile: IAgentProfileService,
    @ISessionAgentProfileCatalog private readonly catalog: ISessionAgentProfileCatalog,
    @IProviderDiscoveryService private readonly discovery: IProviderDiscoveryService,
    @IPluginService private readonly plugins: IPluginService,
    @ISessionRunGate private readonly runGate: ISessionRunGate,
    @ILogService private readonly logger: ILogService,
    @IAgentMediaResolverService private readonly mediaResolver: IAgentMediaResolverService,
    @IAgentTaskOutputService private readonly taskOutputs: IAgentTaskOutputService,
    @IAgentTaskLifecycleBridge private readonly taskLifecycle: AgentTaskLifecycleBridge,
    @IManagedPolicyService private readonly managedPolicy: IManagedPolicyService,
    @ref(IAcpTurnRunnerService)
    private readonly acpTurnRunnerRef?: LiveRef<IAcpTurnRunnerService>,
  ) {
    super();
    this.taskLifecycle.bindNotifications({
      notify: (entry) => {
        this.notify(entry);
      },
      isSuppressed: (taskId) => this.suppressedTaskNotifications.has(taskId),
      isSuppressedOnRestore: (taskId) => this.suppressedTaskNotifications.get(taskId) === 'persistent',
      consumeSuppressed: (taskId) => {
        if (!this.suppressedTaskNotifications.delete(taskId)) return false;
        this.dropTaskNotification(taskId);
        return true;
      },
    });
    const space = this.scopeContext.agentContext.space;
    if (space instanceof AgentSpaceImpl) this._register(space._setHistoryProvider(() => this.messages()));
    this.observer = instantiation.createInstance(AgentLoopRequestObserver);
    this.observer.bindLoop(() => ({
      historyRevision: this.historyRevision(),
      infiniteRetry: this.infiniteRetryEnabled,
    }));
    this.attribution = attribution;
    this.requestMetadata = new RequestMetadataTracker(
      scopeContext,
      this.bootstrap.args.nonInteractive === true ? 'non_interactive' : 'interactive',
      attribution,
    );
    this._register(this.config.onDidSectionChange(({ domain }) => {
      if (REQUEST_CONFIG_SECTIONS.has(domain)) this.syncRequester();
    }));
    this._register(this.providerCatalog.onChanged(() => this.syncRequester()));
    this.journal = new LoopJournal(wire, scopeContext.agentId, dispatcher, { attribution });
    this._register(this.journal);
    const restored = this.restoreWire();
    this.prompts = prompts;
    this.prompts.reset(restored.input.inbox);
    this.loopHooks.addLoopHook(createMaxStepsHook(
      () => this.config.get<LoopControl>(LOOP_CONTROL_SECTION)?.maxStepsPerTurn,
      (event) => this.loop.state.turn?.bypassMaxSteps === true && event.step === 1,
    ));
    this.loopHooks.addLoopHook({
      point: 'turn.starting',
      hook: (event) => this.turnStarting(event),
    });
    this.loopHooks.addLoopHook({
      point: 'message.appending',
      hook: (event, signal) => this.messageAppending(event, signal),
    });
    this.loopHooks.addLoopHook({
      point: 'step.starting',
      hook: (event) => this.stepStarting(event),
    });
    this.profileAdapter = new AgentLoopProfileAdapter(
      profile,
      dispatcher,
      scopeContext,
      discovery,
      catalog,
      telemetry,
      (value) => {
        if (!this.released) {
          this.loop.seedProfile({ ...this.loop.state.profile, systemPrompt: value });
          return;
        }
        this.loop.setSystemPrompt(value);
      },
      () => this.syncRequester(),
    );
    this.profileAdapter.restore(restored.decoded);
    const loop = createLoop({
      llmObserver: this.observer,
      shouldQueueTaskNotification: (taskId) => !this.suppressedTaskNotifications.has(taskId),
      completionMessage: (input: ToolCompletionInput) => {
        const handler =
          this.toolExecutor.handlerForCall(input.toolCall.id) ??
          this.acpTurnRunner?.handlerForCall(input.toolCall.id);
        if (handler?.snapshot().fields.task === undefined) {
          return coreCompletionMessage(input.toolCall, input.outcome, input.result);
        }
        return this.taskOutputs.createCompletion(agentTaskInfo(handler), input.toolCall.id);
      },
      executor: {
        execute: (call, ctx) =>
          this.acpTurnRunner?.canHandleToolCall(call) === true
            ? this.acpTurnRunner.executeToolCall(call, ctx)
            : this.toolExecutor.executor.execute(call, ctx),
      },
      toolContext: () => ({
        steerSignal: this.steerSignal,
        requestId: this.requestTrace?.requestId,
        trace: this.requestTrace,
        remind: (message) => this.remind(message),
      }),
      hook: this.loopHooks.hook,
      input: restored.input,
    });
    this.loop = loop;
    const structurePolicy = {
      renderWallTime: shouldRenderWallTime,
      onRepair: (notices: readonly LlmNoticeInput[]) => this.observer.reportProjectionRepairs(notices),
    };
    loop.policy.addRecovery(credentialRecovery);
    loop.policy.addRecovery(createStructureRecovery(structurePolicy));
    loop.policy.addResolver(createToolSelectResolver(() => this.toolSelect));
    registerAgentMediaTools(loop.policy);
    loop.policy.addResolver(createCompactionBoundaryResolver());
    loop.policy.addResolver(createStructureResolver(structurePolicy));
    registerAgentMediaPolicy(loop.policy, this.mediaResolver);
    loop.policy.addResolver(createRequestMetadataResolver(
      this.requestMetadata,
      (request) => this.wantsRequestMetadata(request),
    ));
    loop.policy.addResolver(
      createManagedInstructionsResolver(() => this.managedPolicy?.instructions ?? ''),
    );
    loop.policy.addResolver(createBashToolSchemaResolver());
    if (this.scopeContext.agentId === MAIN_AGENT_ID) {
      loop.policy.addResolver(createSubagentRestrictionResolver());
    }
    this.startupGate = loop.acquireGate();
    loop.subscribe((event) => {
      this.attribution.observe(this.scopeContext.agentId, event, { parentAgentId: this.requestMetadata.parentAgentId() });
      this.attribution.observe(this.scopeContext.agentId, event, { parentAgentId: this.requestMetadata.parentAgentId() });
      this.prompts.observe(event);
      if (event.type === 'turn.ended') this.turns.beginTurnEnded(event.turnId);
      this.publishLoopEvent(event);
      this.notifications.project(event);
      this.projectRuntimeEvent(event);
      if (event.type === 'turn.ended') this.prompts.settleEndedTurn(event.turnId);
      this.projectTaskEvent(event);
      this.journal.append(event);
      if ((event.type === 'tool.async_ended' || (event.type === 'tool.ended' && !event.detached)) && event.taskId !== undefined) {
        this.toolExecutor.release(event.taskId);
        this.acpTurnRunner?.release(event.taskId);
      }
    });
    this.states.contributeState(turnKey);
    this.states.contributeState(loopDisposingKey);
    this._register(this.dispatcher.afterRestore('loop.profile', async () => {
      this.profileAdapter.restore(this.restoreWire().decoded);
      await this.profileAdapter.afterRestore();
    }));
    this._register(this.catalog.onDidChange(() => {
      void this.profileAdapter.refreshBoundSubagentAllowlist().catch(() => {});
    }));
    this._register(this.discovery.onDidRetireModel(({ from, to }) => {
      if (this.profileAdapter.snapshot().modelAlias === from) void this.profileAdapter.setModel(to).catch(() => {});
    }));
    this._register(toDisposable(() => this.closeRuntime(abortError('Agent loop disposed'))));
  }

  get requester(): FullLoopLlmRequester {
    if (!this.released || this.loop.baseRequester === undefined) {
      throw new BugIndicatingError('Agent loop is not started');
    }
    return this.loop.requester;
  }

  private get disposing(): boolean {
    return this.states.get(loopDisposingKey);
  }

  private beginClose(): void {
    if (this.disposing) return;
    this.states.set(loopDisposingKey, true);
    this.wire.beginClose?.();
  }

  get hasPersistedState(): boolean {
    const restored = this.restoreWire();
    return restored.profileBound || restored.input.messages.length > 0 || restored.input.nextTurnId > 0;
  }

  private restoreWire(): DecodedLoopState1x & { readonly decoded: Decoded1x } {
    const decoded = decode1xRecords(this.wire.readLoopChain().map(({ record }) => record));
    const state = decodeLoopState1x(decoded);
    this.attribution.restoreAgent(
      this.scopeContext.agentId,
      decoded.frames.map((frame) => frame.event),
      this.requestMetadata.parentAgentId(),
    );
    this.journal.syncRestoredTools(state.input.profile?.tools);
    return { ...state, decoded };
  }

  beforeStart(id: string, task: () => Promise<void> | void): IDisposable {
    if (this.beforeStartClosed) {
      throw new BugIndicatingError(`beforeStart("${id}") must be registered before loop start`);
    }
    if (this.beforeStartTasks.has(id)) {
      throw new BugIndicatingError(`duplicate beforeStart registration "${id}"`);
    }
    this.beforeStartTasks.set(id, task);
    return toDisposable(() => {
      if (!this.beforeStartClosed) this.beforeStartTasks.delete(id);
    });
  }

  ready(): Promise<void> {
    if (this.released) return Promise.resolve();
    this.readyPromise ??= this.startLoop();
    return this.readyPromise;
  }

  baselineTools(): readonly Tool[] {
    return this.settledTools() ?? this.activeToolDescriptions();
  }

  settledTools(): readonly Tool[] | undefined {
    return this.loop.state.profile.tools;
  }

  private activeToolDescriptions(): readonly Tool[] {
    return this.instantiation.invokeFunction((accessor) => accessor.get(IAgentToolActivationService).activeToolDescriptions());
  }

  private get toolSelect(): IAgentToolSelectService {
    return this.instantiation.invokeFunction((accessor) => accessor.get(IAgentToolSelectService));
  }

  data(): ProfileData {
    return this.profileAdapter.data();
  }

  getSystemPrompt(): string {
    return this.profileAdapter.getSystemPrompt();
  }

  getAgentsMdWarning(): string | undefined {
    return this.profileAdapter.getAgentsMdWarning();
  }

  getManagedFallbackWarnings(): readonly string[] {
    return this.profileAdapter.getManagedFallbackWarnings();
  }

  getModel(): string {
    return this.profileAdapter.getModel();
  }

  getEffectiveThinkingLevel(): ThinkingEffort {
    return this.profileAdapter.getEffectiveThinkingLevel();
  }

  resolveModelContext(): ProfileModelContext {
    return this.profileAdapter.resolveModelContext();
  }

  resolveRequestParams(): InitializedLlmRequestPart {
    return this.profileAdapter.resolveRequestParams();
  }

  getModelCapabilities(): ModelCapability {
    return this.profileAdapter.getModelCapabilities();
  }

  getModelProviderType(alias?: string): string | undefined {
    return this.profileAdapter.getModelProviderType(alias);
  }

  getMaxOutputSize(): number | undefined {
    return this.profileAdapter.getMaxOutputSize();
  }

  resolveMaxOutputTokens(maxOutputSize?: number): LlmRequestModel['maxOutputTokens'] {
    return resolveMaxOutputTokens({
      maxOutputSize: maxOutputSize ?? this.getMaxOutputSize(),
      maxCompletionTokensCap: this.config.get<ModelOverrides>('modelOverrides')?.maxCompletionTokens,
    });
  }

  requestConfigSnapshot(profile = this.profileAdapter.snapshot()): RequestConfigSnapshot {
    return {
      resolved: this.profile.resolveModelContext(profile),
      params: this.profile.resolveRequestParams(profile),
      systemPrompt: this.profile.getSystemPrompt(profile),
      maxCompletionTokensCap: this.config.get<ModelOverrides>('modelOverrides')?.maxCompletionTokens,
    };
  }

  private get acpTurnRunner(): IAcpTurnRunnerService | undefined {
    return this.acpTurnRunnerRef?.current;
  }

  private bindRequester(config: RequestConfigSnapshot): InitializedLlmRequester {
    const resolved = config.resolved;
    const model = this.providerCatalog.get(resolved.modelAlias);
    if (
      (model.acpTransport !== undefined || model.backendTransport !== undefined) &&
      this.acpTurnRunner !== undefined
    ) {
      return this.acpTurnRunner.createRequester(model, config) as InitializedLlmRequester;
    }
    const maxOutputTokens = this.resolveMaxOutputTokens(resolved.maxOutputSize);
    const spec = {
      ...model.spec,
      maxContextSize: resolved.model.maxContextSize,
      maxInputSize: resolved.model.maxInputSize,
    };
    const params: InitializedLlmRequestPart = {
      ...config.params,
      model: {
        ...config.params.model,
        spec,
        ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
      },
    };
    return this.providerCatalog.createRequester(
      model,
      params,
      this.requesterExecution,
    ).with({
      profile: { systemPrompt: config.systemPrompt },
      attributes: { modelAlias: resolved.modelAlias, providerType: model.providerType },
      policy: {
        retry: {
          maxAttemptsPerStep: this.config.get<LoopControl>(LOOP_CONTROL_SECTION)?.maxAttemptsPerStep,
          infiniteRetry: this.infiniteRetryEnabled,
        },
      },
    });
  }

  private wantsRequestMetadata(request: LlmRequest): boolean {
    const providerType = request.attributes?.providerType;
    if (providerType === undefined) return false;
    return getProviderDefinition(providerType, requestModelOf(request).protocol)?.requestMetadata === true;
  }

  private syncRequester(): void {
    if (!this.released) return;
    const loop = this.loop;
    try {
      const config = this.requestConfigSnapshot();
      const requester = this.bindRequester(config);
      this.thinkingEffort = config.resolved.thinkingLevel;
      loop.setRequester(requester as FullLoopLlmRequester);
    } catch (error) {
      const requester: FullLoopLlmRequester = {
        [requesterContents]: {},
        with: (() => requester) as FullLoopLlmRequester['with'],
        request: () => {
          throw error;
        },
        generate: async () => {
          throw error;
        },
      };
      loop.setRequester(requester);
    }
  }

  hasModel(): boolean {
    return this.profileAdapter.hasModel();
  }

  isRunnable(): boolean {
    return this.profileAdapter.isRunnable();
  }

  hasProvider(): boolean {
    return this.profileAdapter.hasProvider();
  }

  getActiveToolNames(): readonly string[] | undefined {
    return this.profileAdapter.getActiveToolNames();
  }

  bindingSnapshot(): ProfileBindingSnapshot {
    return this.profileAdapter.snapshot();
  }

  setProfile(profile: ProfileBindingSnapshot): Promise<void> {
    return this.profileAdapter.setProfile(profile);
  }

  bindProfile(input: BindAgentInput): Promise<void> {
    return this.profileAdapter.bindProfile(input);
  }

  applyBindingSnapshot(profile: ProfileBindingSnapshot): Promise<void> {
    return this.profileAdapter.applyBindingSnapshot(profile);
  }

  useProfile(profile: ResolvedAgentProfile, context: SystemPromptContext): void {
    this.profileAdapter.useProfile(profile, context);
  }

  applyProfile(profile: ResolvedAgentProfile, options?: ApplyProfileOptions): Promise<void> {
    return this.profileAdapter.applyProfile(profile, options);
  }

  update(changed: ProfileUpdateData): void {
    this.profileAdapter.update(changed);
  }

  setModel(alias: string): Promise<ProfileSetModelResult> {
    this.runGate.begin();
    return this.profileAdapter.setModel(alias);
  }

  setThinking(level: string): void {
    this.runGate.begin();
    this.profileAdapter.setThinking(level);
  }

  republishStatus(): void {
    this.profileAdapter.republishStatus();
  }

  addActiveTool(name: string): void {
    this.profileAdapter.addActiveTool(name);
  }

  removeActiveTool(name: string): void {
    this.profileAdapter.removeActiveTool(name);
  }

  messages(): readonly Message[] {
    return pairedRequestMessages(this.rawHistory(), this.loop.state.danglingToolCallIds);
  }

  rawHistory(): readonly Message[] {
    return this.loop.state.messages;
  }

  previewRequestContent(): LoopRequestContent {
    return {
      systemPrompt: withManagedInstructions(
        this.loop.state.profile.systemPrompt || this.getSystemPrompt(),
        this.managedPolicy?.instructions ?? '',
      ),
      tools: this.baselineTools(),
      messages: pairedRequestMessages(this.rawHistory(), this.loop.state.danglingToolCallIds),
    };
  }

  historyRevision(): number {
    return this.loop.historyRevision;
  }

  replaceHistory(
    messages: readonly Message[],
    reason?: string,
    onAccepted?: () => void,
    checkpoint?: ContextCheckpoint,
  ): boolean {
    const ack = this.loop.setContext([...messages], reason, checkpoint);
    if (ack?.type !== 'context.settled') return false;
    onAccepted?.();
    return true;
  }

  private async startLoop(): Promise<void> {
    if (this.released || this.disposing) return;
    const lease = this.runGate.tryAcquire();
    this.beforeStartClosed = true;
    const tasks = [...this.beforeStartTasks.values()];
    this.beforeStartTasks.clear();
    let completions: readonly UserMessage[] = [];
    if (lease !== undefined) {
      tasks.push(async () => {
        completions = await this.restorePendingTaskCompletions();
      });
    }
    try {
      const runBarrierTask = (task: () => Promise<void> | void): Promise<void> => {
        try {
          return Promise.resolve(task());
        } catch (error) {
          return Promise.reject(error instanceof Error ? error : new Error(String(error)));
        }
      };
      const settled = await Promise.allSettled(tasks.map(runBarrierTask));
      for (const result of settled) {
        if (result.status === 'rejected') throw result.reason;
      }
      if (this.disposing) return;
      const loop = this.loop;
      const initialTools = this.seed.current?.initialTools;
      const tools = initialTools ?? loop.state.profile.tools ?? this.activeToolDescriptions();
      if (this.disposing) return;
      this.released = true;
      this.syncRequester();
      loop.seedProfile({
        systemPrompt: this.getSystemPrompt(),
        tools: [...tools],
      });
      this.startupGate?.dispose();
      this.startupGate = undefined;
      for (const completion of completions) loop.recordNotification(completion);
      if (loop.state.status === 'interrupted') loop.resume();
      else if (loop.state.inbox.normal.length > 0 || loop.state.inbox.notify.length > 0) loop.start();
      if (initialTools !== undefined) this.journal.settleTools(tools);
      await this.taskReconciliation;
    } finally {
      lease?.release();
    }
  }

  private scheduleTaskReconciliation(seededMessages?: readonly Message[]): void {
    const previous = this.taskReconciliation?.catch(() => undefined) ?? Promise.resolve();
    const current = previous.then(() => this.reconcileTasks(seededMessages));
    this.taskReconciliation = current;
    void current.catch((error: unknown) => {
      this.logger.error('background task reconciliation failed', { error });
    });
  }

  private async reconcileTasks(seededMessages?: readonly Message[]): Promise<void> {
    const loop = this.loop;
    let completions: readonly UserMessage[] = [];
    for (let attempt = 0; ; attempt += 1) {
      try {
        this.profileAdapter.restore(this.restoreWire().decoded);
        const taskHistory = this.instantiation.invokeFunction((accessor) => accessor.get(IAgentTaskHistoryService));
        await taskHistory.reconcile();
        completions = await this.restorePendingTaskCompletions(seededMessages);
        break;
      } catch (error) {
        if (!isError2(error) || error.code !== ErrorCodes.RECORDS_WRITE_FAILED || attempt >= 2) throw error;
        await this.wire.settled();
      }
    }
    for (const completion of completions) loop.recordNotification(completion);
    if (loop.state.inbox.normal.length > 0 || loop.state.inbox.notify.length > 0) loop.start();
  }

  private async restorePendingTaskCompletions(seededMessages?: readonly Message[]): Promise<readonly UserMessage[]> {
    const inbox = this.loop.state.inbox;
    return restoreTaskCompletions({
      wire: this.wire,
      agentId: this.scopeContext.agentId,
      taskOutputs: this.taskOutputs,
      messages: seededMessages ?? this.loop.state.messages,
      pending: [...inbox.notify, ...inbox.remind],
      isLive: (taskId) => this.toolExecutor.handler(taskId)?.snapshot().status === 'running',
    });
  }

  private get infiniteRetryEnabled(): boolean {
    return parseBooleanEnv(this.bootstrap.getEnv(KIMI_CODE_INFINITE_RETRY_ENV)) === true;
  }

  private projectTaskEvent(event: LoopEmitted): void {
    if (event.type === 'tool.ended' && event.detached && event.taskId !== undefined) {
      const handler = this.toolExecutor.handler(event.taskId);
      if (handler?.snapshot().fields.task === undefined) return;
      this.taskLifecycle.started(agentTaskInfo(handler));
      return;
    }
    if (event.type !== 'tool.async_ended' || event.taskId === undefined) return;
    const handler = this.toolExecutor.handler(event.taskId);
    if (handler?.snapshot().fields.task === undefined) return;
    const current = agentTaskInfo(handler);
    const info = event.outcome.type === 'aborted' && current.status !== 'lost'
      ? { ...current, status: 'killed' as const }
      : event.outcome.type === 'failed' && current.status !== 'timed_out'
        ? { ...current, status: 'failed' as const }
        : current;
    this.taskLifecycle.terminated(info);
  }

  private dropTaskNotification(taskId: string): void {
    for (const status of TERMINAL_STATUSES) this.dropNotification(taskNotificationId(taskId, status));
  }

  async initializeHistory(messages: readonly Message[]): Promise<void> {
    if (this.messages().length > 0 || this.hasPendingRequests()) {
      throw new BugIndicatingError('Loop history initialization requires an empty quiescent loop');
    }
    await this.resetLoop(messages);
    if (!this.replaceHistory(messages, 'fork')) {
      throw new BugIndicatingError('Loop history initialization was rejected');
    }
  }

  async resetLoop(seededMessages?: readonly Message[]): Promise<void> {
    if (this.disposing) return;
    const loop = this.loop;
    if (!this.released) {
      const restored = this.restoreWire();
      this.prompts.reset(restored.input.inbox);
      this.profileAdapter.restore(restored.decoded);
      await loop.reset(async () => ({
        ...restored.input,
        profile: {
          systemPrompt: this.getSystemPrompt(),
          ...(restored.input.profile?.tools === undefined ? {} : { tools: [...restored.input.profile.tools] }),
        },
        messages: seededMessages === undefined ? restored.input.messages : [...seededMessages],
      }));
      await this.ready();
      this.requesterExecution.recoveries.clear();
      return;
    }
    if (loop.state.turn !== undefined || loop.state.resetting) {
      throw new BugIndicatingError('Loop reset requires a quiescent loop');
    }
    const minimumNextTurnId = loop.state.nextTurnId;
    const historyRevision = loop.historyRevision + 1;
    const baselineTools = loop.state.profile.tools ?? [];
    await this.taskReconciliation;
    const lease = this.runGate.acquire();
    try {
      await loop.reset(async () => {
        const restored = this.restoreWire();
        this.prompts.reset(restored.input.inbox);
        this.profileAdapter.restore(restored.decoded);
        return {
          ...restored.input,
          profile: { systemPrompt: this.getSystemPrompt(), tools: baselineTools },
          messages: seededMessages === undefined ? restored.input.messages : [...seededMessages],
          nextTurnId: Math.max(restored.input.nextTurnId, minimumNextTurnId),
          historyRevision,
        };
      });
      this.requesterExecution.recoveries.clear();
      this.syncRequester();
      this.scheduleTaskReconciliation(seededMessages);
      await this.taskReconciliation;
    } finally {
      lease.release();
    }
  }

  close(): Promise<void> {
    if (this.closePromise !== undefined) return this.closePromise;
    this.beginClose();
    const reason = abortError('Agent loop disposed');
    this.prompts.close();
    this.notifications.close();
    this.closeRuntime(reason);
    this.closePromise = (async () => {
      try {
        await this.readyPromise?.catch(() => undefined);
        await this.taskReconciliation;
      } finally {
        this.loop.flushReminders();
        await this.loop.close();
        await this.acpTurnRunner?.closeAll().catch(() => undefined);
        await this.drainEndedTurns();
        await this.journal.settled();
        await this.wire.flush();
      }
    })();
    return this.closePromise;
  }

  tryAcquireHold(kind: LoopHoldKind): LoopHold | undefined {
    if (this.disposing) throw abortError('Agent loop disposed');
    return this.loop.tryAcquireHold(kind);
  }

  acquireGate(): LoopGate | undefined {
    if (this.disposing) return undefined;
    return this.loop.acquireGate();
  }

  quiesceAndClose(options: QuiesceAndCloseOptions = {}): Promise<void> {
    if (this.quiesceClosePromise !== undefined) return this.quiesceClosePromise;
    if (this.closePromise !== undefined) return this.closePromise;
    this.beginClose();
    const reason = options.reason ?? abortError('Agent loop disposed');
    const activeTurnId = this.loop.state.turn?.id;
    if (activeTurnId !== undefined) {
      if (this.snapshot().turn?.ending !== true) {
        void this.dispatcher.dispatch(new TurnCancel({
          agentId: this.scopeContext.agentId,
          turnId: activeTurnId,
          target: 'active',
          reason: isUserCancellation(reason) ? 'user_cancelled' : 'aborted',
        }));
      }
      this.abortRuntimeTurn(activeTurnId, reason);
    }
    const closing = this.loop.quiesceAndClose({ ...options, reason });
    this.quiesceClosePromise = (async () => {
      try {
        await closing;
      } finally {
        await this.close();
      }
    })();
    return this.quiesceClosePromise;
  }

  // oxlint-disable-next-line typescript/no-misused-promises -- the container awaits the promise a service's dispose returns
  override dispose(): Promise<void> {
    const closing = this.close();
    super.dispose();
    return closing;
  }

  private publishLoopEvent(enriched: LoopEmitted): void {
    if (!this.sessionBus.isAgentActive(this.scopeContext.agentContext)) return;
    this.eventBus.publish(new AgentLoopEvent({ agentId: this.scopeContext.agentId, event: enriched }));
  }

  submit(input: UserMessage): LoopSubmitResult {
    const queued = !this.canDispatchImmediately();
    const { id, entry } = this.admit(input, queued);
    this.loop.submit(entry);
    return { id, acceptedAs: queued ? 'queue' : 'turn' };
  }

  canDispatchImmediately(): boolean {
    if (this.disposing) return false;
    const state = this.loop.state;
    if (!this.released || state.gated) return false;
    if (state.status !== 'idle' || state.resetting || state.hold !== undefined || state.quiescing || state.completionPending) {
      return false;
    }
    if (state.inbox.normal.length > 0 || (state.inbox.notify.length > 0 && !state.held)) return false;
    for (const barrier of this.suspensionBarriers) {
      if (barrier.hasPendingWork()) return false;
    }
    return true;
  }

  moveQueued(promptId: string, beforePromptId?: string): boolean {
    if (this.disposing) throw abortError('Agent loop disposed');
    return this.loop.moveQueued(promptId, beforePromptId);
  }

  registerSuspensionBarrier(barrier: LoopSuspensionBarrier): IDisposable {
    this.suspensionBarriers.add(barrier);
    return toDisposable(() => {
      this.suspensionBarriers.delete(barrier);
    });
  }

  registerSteerCheck(check: LoopSteerCheck): IDisposable {
    this.steerCheck = check;
    return toDisposable(() => {
      if (this.steerCheck === check) this.steerCheck = undefined;
    });
  }

  queuedSteerState(promptId: string): QueuedSteerState | undefined {
    return this.queuedSteers.get(promptId);
  }

  private setQueuedSteers(promptIds: readonly string[], state: QueuedSteerState | undefined): void {
    const waiting = new Set(this.loop.state.inbox.normal.map((entry) => entry.attributes?.promptId));
    for (const id of this.queuedSteers.keys()) {
      if (!waiting.has(id)) this.queuedSteers.delete(id);
    }
    for (const id of promptIds) {
      if (state === undefined) this.queuedSteers.delete(id);
      else this.queuedSteers.set(id, state);
    }
    this.queuedSteersEmitter.fire();
  }

  async notifyClient(input: LoopNotifyMessage): Promise<SteerResult> {
    this.telemetry.track2('input_steer', { parts: input.content.length });
    if (!this.released) await this.ready();
    const steerable = this.loop.state.status === 'running';
    const { id, acceptedAs } = steerable ? this.sendNow(input) : this.submit(input);
    this.recordPromptVisibility();
    const initial = this.promptSnapshot(id)!;
    return {
      prompt_id: id,
      created_at: initial.createdAt,
      state: acceptedAs === 'queue' ? 'queued' : 'running',
      steered: steerable,
    };
  }

  private recordPromptVisibility(): void {
    if (this.scopeContext.agentId !== MAIN_AGENT_ID) return;
    void recordPromptVisibility({
      metadata: this.metadata,
      eventService: this.eventService,
      sessionId: this.sessionContext.sessionId,
      clientKind: visibilityClientKind(this.bootstrap.clientKind),
    });
  }

  private admit(input: UserMessage, queued: boolean): { readonly id: string; readonly entry: UserMessage } {
    if (this.disposing) throw abortError('Agent loop disposed');
    if (this.dispatcher.restorePhase === 'ready') {
      void this.ready().catch(() => this.close().catch(() => undefined));
    }
    this.runGate.begin();
    return this.prompts.admit(input, queued);
  }

  async steer(promptIds: readonly string[]): Promise<void> {
    await this.steerPending(promptIds, false, (ids) => this.loop.steer(ids));
  }

  private async steerPending(
    promptIds: readonly string[],
    includeNotify: boolean,
    commit: (promptIds: readonly string[]) => void,
  ): Promise<void> {
    if (this.disposing) throw abortError('Agent loop disposed');
    if (promptIds.length === 0) throw new Error2(ErrorCodes.REQUEST_INVALID, 'prompt_ids must not be empty');
    const loop = this.loop;
    if (loop.state.turn === undefined) throw new Error2(ErrorCodes.PROMPT_NOT_FOUND, 'no active prompt to steer into');
    const activeTurnId = loop.state.turn.id;
    const pendingIds = (): Set<string | undefined> => {
      const ids = new Set(loop.state.inbox.normal.map((entry) => entry.attributes?.promptId));
      if (includeNotify) {
        for (const entry of loop.state.inbox.notify) ids.add(entry.attributes?.promptId);
      }
      return ids;
    };
    const queued = new Map(loop.state.inbox.normal.map((entry) => [entry.attributes?.promptId, entry] as const));
    const pending = pendingIds();
    const ids = new Set(promptIds);
    if (ids.size !== promptIds.length || ![...ids].every((id) => pending.has(id))) {
      throw new Error2(ErrorCodes.PROMPT_NOT_FOUND, 'one or more prompts are not pending');
    }
    for (const id of ids) {
      const entry = queued.get(id);
      if (entry !== undefined) await this.materializeDaemonRefs(entry);
    }
    const remaining = pendingIds();
    if (loop.state.turn?.id !== activeTurnId || ![...ids].every((id) => remaining.has(id))) {
      throw new Error2(ErrorCodes.PROMPT_NOT_FOUND, 'one or more prompts are no longer pending');
    }
    this.checkThenSteer(promptIds, commit);
  }

  private queuedPrompts(promptIds: readonly string[]): readonly UserMessage[] {
    const ids = new Set<string | undefined>(promptIds);
    return this.loop.state.inbox.normal.filter((entry) => ids.has(entry.attributes?.promptId));
  }

  private checkThenSteer(promptIds: readonly string[], commit: (promptIds: readonly string[]) => void): void {
    const check = this.steerCheck;
    const checked = check === undefined ? [] : this.queuedPrompts(promptIds).filter((entry) => check.applies(entry));
    if (check === undefined || checked.length === 0) {
      commit(promptIds);
      return;
    }
    const queuedIds = () => this.queuedPrompts(promptIds).map((entry) => entry.attributes!.promptId!);
    this.setQueuedSteers(queuedIds(), 'checking');
    const verdicts = Promise.all(checked.map(async (entry) => ({
      promptId: entry.attributes?.promptId,
      allowed: await check.allows(entry),
    })));
    this.checkedSteers = Promise.all([verdicts, this.checkedSteers])
      .then(([settled]) => {
        const refused = new Set(settled.filter((verdict) => !verdict.allowed).map((verdict) => verdict.promptId));
        const queued = queuedIds();
        const allowed = queued.filter((id) => !refused.has(id));
        if (allowed.length > 0) commit(allowed);
        for (const id of queued.filter((entry) => refused.has(entry)).toReversed()) {
          this.loop.moveQueued(id, this.loop.state.inbox.normal[0]?.attributes?.promptId);
        }
      })
      .catch((error: unknown) => {
        this.logger.error('steered prompt check failed', { error });
      })
      .then(() => {
        this.setQueuedSteers(queuedIds(), 'refused');
      });
  }

  promptSnapshot(id: string): PromptSnapshot | undefined {
    return this.prompts.snapshot(id);
  }

  notify(input: LoopNotifyMessage): LoopSubmitResult;
  notify(note?: LoopNotify): LoopNotifyHandle;
  notify(note: LoopNotify | LoopNotifyMessage = {}): LoopSubmitResult | LoopNotifyHandle {
    if ('role' in note) {
      const { id, entry } = this.admit(note, !this.canDispatchImmediately());
      this.loop.notify(entry);
      return { id, acceptedAs: 'queue' };
    }
    if (this.disposing) throw abortError('Agent loop disposed');
    const id = note.message?.attributes?.promptId ?? newMessageId();
    const entry = createUserMessage(machineUserMessage(note.message).content, {
      ...note.message?.attributes,
      promptId: id,
      origin: note.message?.attributes?.origin as PromptOrigin | undefined,
      bypassMaxSteps: note.bypassMaxSteps === true || note.message?.attributes?.bypassMaxSteps === true,
    });
    const admitted = this.admit(entry, !this.canDispatchImmediately());
    this.notifications.register(id, note);
    this.loop.notify(admitted.entry);
    const notifications = this.notifications;
    return {
      get dropped() {
        return notifications.isDropped(id);
      },
      drop: () => this.dropNotification(id),
    };
  }

  sendNow(input: LoopNotifyMessage): LoopSubmitResult;
  sendNow(promptIds: readonly string[]): Promise<void>;
  sendNow(input: LoopNotifyMessage | readonly string[]): LoopSubmitResult | Promise<void> {
    if (Array.isArray(input)) return this.sendNowEntries(input);
    const entry = input as LoopNotifyMessage;
    const running = this.loop.state.status === 'running';
    const { id, entry: admitted } = this.admit(entry, running);
    if (this.steerCheck?.applies(admitted) === true) {
      this.loop.submit(admitted);
      if (running) this.checkThenSteer([id], (ids) => this.loop.sendNowQueued(ids));
      return { id, acceptedAs: running ? 'queue' : 'turn' };
    }
    this.loop.sendNow(admitted);
    return { id, acceptedAs: running ? 'steer' : 'turn' };
  }

  private async sendNowEntries(promptIds: readonly string[]): Promise<void> {
    await this.steerPending(promptIds, true, (ids) => this.loop.sendNowQueued(ids));
  }

  remind(...messages: readonly Message[]): void {
    if (this.disposing) throw abortError('Agent loop disposed');
    this.loop.remind(...messages);
  }

  flushReminders(): void {
    if (!this.released) return;
    this.loop.flushReminders();
  }

  private dropNotification(id: string): void {
    if (this.notifications.isMaterialized(id) || this.notifications.isDropped(id)) return;
    this.loop.cancel(id);
    this.notifications.drop(id);
  }

  snapshot(): LoopSnapshot {
    const loop = this.loop;
    const machineQueue = loop.state.inbox.normal;
    const inFlight = this.prompts.pendingEntries().filter(
      (entry) => !machineQueue.some((item) => item.attributes?.promptId === entry.attributes?.promptId),
    );
    const queue = [...machineQueue, ...inFlight];
    const notificationCount = loop.state.inbox.notify.length + loop.state.inbox.remind.length;
    const paused = loop.state.hold === 'quiescence' || loop.state.quiescing;
    return this.buildSnapshot(loop, queue, notificationCount, paused, this.hasPendingRequests());
  }

  private async materializeDaemonRefs(
    message: { readonly content: readonly ContentPart[] },
    signal?: AbortSignal,
  ): Promise<void> {
    if (!message.content.some((part) => daemonFileRefFromPart(part) !== undefined)) return;
    const files = this.instantiation.invokeFunction((accessor) => accessor.get(IFileService));
    const mediaStore = this.instantiation.invokeFunction((accessor) => accessor.get(ISessionMediaStore));
    await materializePromptDaemonRefs(message.content, { files, mediaStore, signal });
  }

  private turnStarting(event: TurnStartingEvent): undefined {
    this.prompts.prepareTurn(event);
    return undefined;
  }

  private async messageAppending(event: MessageAppendingEvent, signal: AbortSignal) {
    if (event.item.kind === 'normal' || event.item.kind === 'notify') {
      await this.materializeDaemonRefs(event.item.message, signal);
      return {
        message: {
          ...event.item.message,
          content: gateImageFormatParts(event.item.message.content, this.getModelProviderType()),
        },
      };
    }
    return undefined;
  }

  cancel(target?: LoopCancelTarget, reason?: unknown, options?: LoopCancelOptions): boolean {
    const cancellation = reason ?? userCancellationReason();
    if (target?.promptId === undefined) {
      if (target?.turnId !== undefined) return this.cancelActiveTurn(target.turnId, cancellation, options);
      const awaitingPromptId = this.promptAwaitingItsTurn();
      if (awaitingPromptId !== undefined) return this.cancel({ promptId: awaitingPromptId }, cancellation, options);
      if (this.cancelActiveTurn(undefined, cancellation, options)) return true;
      for (const barrier of this.suspensionBarriers) {
        if (barrier.cancel(undefined, cancellation)) return true;
      }
      return false;
    }
    const { promptId } = target;
    if (this.prompts.isActive(promptId)) return this.cancelActiveTurn(undefined, cancellation, options);
    const runningTurnId = this.loop.state.turn?.id;
    if (runningTurnId !== undefined && this.prompts.isAnnouncedPrompt(runningTurnId, promptId)) {
      return this.cancelActiveTurn(undefined, cancellation, options);
    }
    for (const barrier of this.suspensionBarriers) {
      if (barrier.ownsPrompt(promptId)) return barrier.cancel(promptId, cancellation);
    }
    const promptSnapshot = this.promptSnapshot(promptId);
    if (
      promptSnapshot === undefined ||
      promptSnapshot.state === 'completed' ||
      promptSnapshot.state === 'failed' ||
      promptSnapshot.state === 'cancelled' ||
      promptSnapshot.state === 'blocked'
    ) {
      throw new Error2(ErrorCodes.PROMPT_NOT_FOUND, `prompt ${promptId} not found`);
    }
    if (this.loop.cancelStarting(promptId, cancellation)?.canceled === true) return true;
    const ack = this.loop.cancel(promptId);
    if (ack?.canceled === true) return true;
    throw new Error2(ErrorCodes.PROMPT_NOT_FOUND, `prompt ${promptId} not found`);
  }

  private promptAwaitingItsTurn(): string | undefined {
    const state = this.loop.state;
    if (state.turn !== undefined) return undefined;
    for (const barrier of this.suspensionBarriers) {
      if (barrier.hasPendingWork()) return undefined;
    }
    for (const entry of state.inbox.normal) {
      const promptId = entry.attributes?.promptId;
      if (promptId !== undefined) return promptId;
    }
    return undefined;
  }

  detachTool(task: LoopDetachedTask, text?: string): void {
    if (this.disposing) return;
    const completion: LoopDetachedTask['completion'] = (input) => task.completion(input);
    completion.onRejected = async (error) => {
      const current = task.info();
      const info = TERMINAL_STATUSES.has(current.status) ? current : {
        ...current,
        status: 'failed' as const,
        endedAt: Date.now(),
        stopReason: toErrorMessage(error),
      };
      return this.taskOutputs.createCompletion(info, task.toolCallId);
    };
    this.loop.detachTool(task.toolCallId, text ?? `background task_id=${task.taskId}`, completion);
  }

  abortTool(toolCallId: string, reason?: unknown): void {
    if (this.disposing) return;
    this.loop.abortTool(toolCallId, reason);
  }

  suppressTaskNotifications(taskIds: readonly string[], options?: { readonly onRestore?: boolean }): void {
    for (const taskId of taskIds) {
      if (options?.onRestore || !this.suppressedTaskNotifications.has(taskId)) {
        this.suppressedTaskNotifications.set(taskId, options?.onRestore ? 'persistent' : 'live');
      }
      this.dropTaskNotification(taskId);
    }
  }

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

  private cancelActiveTurn(turnId: number | undefined, cancellation: unknown, options?: LoopCancelOptions): boolean {
    const loop = this.loop;
    const activeTurnId = loop.state.turn?.id;
    if (activeTurnId === undefined || (turnId !== undefined && activeTurnId !== turnId)) return false;
    const announced = this.prompts.isAnnounced(activeTurnId);
    const ending = this.snapshot().turn?.ending === true;
    if (announced && !ending) {
      void this.dispatcher.dispatch(new TurnCancel({
        agentId: this.scopeContext.agentId,
        turnId: activeTurnId,
        target: 'active',
        reason: isUserCancellation(cancellation) ? 'user_cancelled' : 'aborted',
      }));
    }
    this.abortRuntimeTurn(activeTurnId, cancellation);
    let hasUserContinuation =
      loop.state.inbox.normal.some((entry) => entry.attributes?.origin?.kind === 'user') ||
      loop.state.inbox.notify.some((entry) => entry.attributes?.origin?.kind === 'user');
    if (!hasUserContinuation) {
      for (const barrier of this.suspensionBarriers) {
        if (barrier.hasUserContinuation()) {
          hasUserContinuation = true;
          break;
        }
      }
    }
    loop.abort(cancellation, {
      continue: options?.continue ?? (announced && (!isUserCancellation(cancellation) || hasUserContinuation)),
    });
    return true;
  }

  private hasPendingRequests(): boolean {
    if (this.disposing) return false;
    if (this.loop.state.hasPendingWork) return true;
    for (const barrier of this.suspensionBarriers) {
      if (barrier.hasPendingWork()) return true;
    }
    return false;
  }

  async settled(): Promise<TurnResult | undefined> {
    await this.readyPromise;
    await this.taskReconciliation;
    await this.loop.waitForIdle();
    for (;;) {
      const barriers = [...this.suspensionBarriers];
      if (!barriers.some((barrier) => barrier.hasPendingWork())) break;
      await Promise.all(barriers.map((barrier) => barrier.settled()));
      await this.loop.waitForIdle();
    }
    await this.drainEndedTurns();
    await this.dispatcher.flush();
    await this.wire.flush();
    return this.lastTurnResult;
  }

  continueTurn(reminders: readonly Message[] = []): void {
    if (this.disposing) throw abortError('Agent loop disposed');
    if (
      this.loop.state.hold !== undefined ||
      this.hasPendingRequests() ||
      this.snapshot().paused
    ) {
      throw new Error2(ErrorCodes.SESSION_BUSY, 'Agent loop is currently busy');
    }
    this.runGate.begin();
    const loop = this.loop;
    if (!this.released) return;
    if (reminders.length > 0) loop.remind(...reminders);
    loop.continue({ force: true });
  }

  async retry(): Promise<TurnResult | undefined> {
    const previous = this.lastTurnResult;
    this.loop.continue({ force: true });
    await this.settled();
    const result = this.lastTurnResult;
    return result === previous ? undefined : result;
  }

  private activeRuntime: ActiveTurnRuntime | undefined;
  private lastTurnResult: TurnResult | undefined;
  private activeRequestId: string | undefined;
  private turnWatch: { timer: NodeJS.Timeout; signature: string; since: number; lastWarnAt: number } | undefined;
  private readonly promptOnlyTurnIds = new Set<number>();
  private readonly endingTurns = new Set<Promise<void>>();
  private thinkingEffort: ThinkingEffort | undefined;

  private get requestTrace(): LLMRequestTrace | undefined {
    return this.activeRequestId === undefined ? undefined : { requestId: this.activeRequestId };
  }

  private get steerSignal(): AbortSignal | undefined {
    return this.activeRuntime?.steerController.signal;
  }

  private abortRuntimeTurn(turnId: number, reason: unknown): void {
    const active = this.activeRuntime;
    if (active?.id !== turnId || active.controller.signal.aborted) return;
    active.controller.abort(reason);
  }

  private buildSnapshot(loop: Loop | undefined, queue: readonly UserMessage[], notificationCount: number, paused: boolean, hasPendingRequests: boolean): LoopSnapshot {
    const active = this.activeRuntime;
    const current = active?.current;
    const retry = active?.retry;
    const step = current?.number ?? active?.gatedSteps;
    return {
      state: loop?.state.status === 'running' || active !== undefined ? 'running' : 'idle',
      activeTurnId: loop?.state.turn?.id ?? active?.id,
      activePromptId: this.prompts.activePrompt()?.id,
      queue,
      notificationCount,
      paused,
      hasPendingRequests,
      turn: active === undefined || step === undefined
        ? undefined
        : {
            turnId: active.id,
            phase: retry !== undefined ? 'retrying' : (current?.pendingToolIds.size ?? 0) > 0 ? 'tool_call' : 'running',
            step,
            stepId: active.stepIds.get(step),
            ending: active.controller.signal.aborted,
            endingReason: active.controller.signal.aborted ? 'aborted' : undefined,
            retry,
            activeToolCalls: (loop?.state.calls ?? []).map((call) => ({ toolCallId: call.toolCall.id, name: call.toolCall.name })),
            usage: current?.usage,
            timing: current?.timing,
            providerFinishReason: current?.providerFinishReason,
            rawFinishReason: current?.rawFinishReason,
            since: active.startedAt,
          },
      activeRequestId: this.activeRequestId,
    };
  }

  private stepStarting(event: StepStartingEvent): undefined {
    const turn = this.activeRuntime;
    if (turn === undefined) return undefined;
    if (turn.steerController.signal.aborted) turn.steerController = new AbortController();
    turn.gatedSteps = event.step;
    if (!this.promptOnlyTurnIds.has(turn.id)) turn.steps = Math.max(turn.steps, event.step);
    turn.retry = undefined;
    this.activeRequestId = undefined;
    this.telemetry.setContext({ request_id: undefined });
    const step = turn.current ?? createStepState(event.step, turn.controller.signal);
    turn.current = step;
    EventEmitter.setMaxListeners(MAX_STEP_SIGNAL_LISTENERS, turn.controller.signal);
    return undefined;
  }

  private projectRuntimeEvent(event: LoopEmitted): void {
    if (event.type === 'turn.started') {
      if (event.promptOnly === true) this.promptOnlyTurnIds.add(event.turnId);
    }
    const ending = this.projectRuntimeEventNow(event);
    if (ending !== undefined) {
      this.endingTurns.add(ending);
      const settled = (): void => {
        this.endingTurns.delete(ending);
      };
      void ending.then(settled, settled);
    }
    if (event.type === 'turn.ended') {
      this.promptOnlyTurnIds.delete(event.turnId);
    }
  }

  private projectRuntimeEventNow(event: LoopEmitted): Promise<void> | void {
    if (event.type === 'turn.started') {
      if (event.startBlocked === true || this.activeRuntime !== undefined) return;
      this.activateRuntimeTurn(event.turnId);
      return;
    } else if (event.type === 'turn.resumed') {
      if (this.activeRuntime !== undefined) return;
      this.activateRuntimeTurn(event.turnId);
      if (this.activeRuntime !== undefined) this.ensureRuntimeTelemetryStarted(this.activeRuntime);
      return;
    } else if (event.type === 'step.started') {
      if (this.activeRuntime === undefined) this.activateRuntimeTurn(event.turnId);
      const turn = this.activeRuntime;
      if (turn === undefined || turn.id !== event.turnId) return;
      this.ensureRuntimeTelemetryStarted(turn);
      const step = createStepState(event.step, turn.controller.signal, event.stepId);
      turn.current = step;
      turn.stepIds.set(step.number, step.uuid);
      turn.streamPartCount = 0;
      return;
    } else if (event.type === 'llm.requested') {
      const turn = this.activeRuntime;
      if (turn === undefined) return;
      this.activeRequestId = undefined;
      if (turn.retry === undefined && turn.current !== undefined) return;
      const stepNumber = turn.current?.number ?? turn.gatedSteps;
      turn.current = createStepState(stepNumber, turn.controller.signal, turn.stepIds.get(stepNumber));
      turn.retry = undefined;
      return;
    } else if (event.type === 'llm.delta.part') {
      const turn = this.activeRuntime;
      if (turn === undefined) return;
      const step = turn.current;
      if (event.block !== undefined && step !== undefined) this.journal.recordStreamPart(turn.id, event.step, event.block);
      turn.streamPartCount += 1;
      return;
    } else if (event.type === 'llm.delta.request_id') {
      this.activeRequestId = event.requestId;
      return;
    } else if (event.type === 'llm.ended') {
      const outcome = event.outcome;
      const errorRequestId = outcome.type === 'failed' ? apiRequestId(outcome.error) : undefined;
      this.activeRequestId = outcome.requestId ?? errorRequestId ?? this.activeRequestId;
      const step = this.activeRuntime?.current;
      if (step !== undefined) step.llmOutcomeType = outcome.type;
      if (step !== undefined && outcome.type === 'done') {
        step.timing = outcome.timing;
        step.usage = toPublicUsage(outcome.usage);
      }
      return;
    } else if (event.type === 'llm.delta.usage') {
      const step = this.activeRuntime?.current;
      if (step !== undefined) step.usage = toPublicUsage(mergeUsagePatch(step.usage, event.usage));
      return;
    } else if (event.type === 'llm.delta.finish') {
      const step = this.activeRuntime?.current;
      if (step !== undefined) {
        step.providerFinishReason = event.finish.finishReason ?? undefined;
        step.rawFinishReason = event.finish.rawFinishReason ?? undefined;
      }
      return;
    } else if (event.type === 'llm.retry') {
      const turn = this.activeRuntime;
      if (turn === undefined) return;
      if (event.reason === 'recovery') {
        turn.current = undefined;
        return;
      }
      const fields = retryErrorFields(event.error);
      turn.retry = {
        failedAttempt: event.failedAttempt,
        nextAttempt: event.nextAttempt,
        maxAttempts: event.maxAttempts,
        delayMs: event.delayMs,
        errorName: fields.errorName,
        statusCode: fields.statusCode,
      };
      turn.current = undefined;
      return;
    } else if (event.type === 'message.appended') {
      if ((event.source === 'normal' || event.source === 'notify') && this.activeRuntime?.id === event.turnId) {
        this.ensureRuntimeTelemetryStarted(this.activeRuntime);
      }
      if (event.source !== 'llm') return;
      const turn = this.activeRuntime;
      const step = turn?.current;
      if (turn === undefined || step === undefined) return;
      if (step.llmOutcomeType === 'failed') return;
      step.entry = event.message as AssistantMessage;
      const attributes = step.entry.attributes;
      step.usage = attributes?.usage ?? step.usage;
      step.providerFinishReason = attributes?.finish?.finishReason ?? step.providerFinishReason;
      step.rawFinishReason = attributes?.finish?.rawFinishReason ?? step.rawFinishReason;
      const toolCalls = step.entry.toolCalls;
      if (toolCalls.length > 0) {
        step.pendingToolIds = new Set(toolCalls.map((call) => call.id));
        return;
      }
      if (attributes?.partial === true) return;
      if (turn.controller.signal.aborted) {
        turn.current = undefined;
        return;
      }
      turn.lastStopReason = step.providerFinishReason ?? 'completed';
      return;
    } else if (event.type === 'tool.ended') {
      const turn = this.activeRuntime;
      const step = turn?.current;
      if (turn === undefined || step === undefined) return;
      step.pendingToolIds.delete(event.toolCallId);
      if (step.pendingToolIds.size > 0) return;
      if (turn.controller.signal.aborted) {
        turn.current = undefined;
        return;
      }
      turn.lastStopReason = 'tool_calls';
      return;
    } else if (event.type === 'tool.async_ended') {
      return;
    } else if (event.type === 'step.ended') {
      const turn = this.activeRuntime;
      if (turn !== undefined && event.outcome.type === 'done' && event.outcome.cause !== undefined) {
        const cause = event.outcome.cause;
        if (cause.reason === 'stop_turn') turn.stopReason = cause.message;
        else if (cause.by === 'toolDedupe') turn.stopReason = cause.message ?? cause.reason;
      }
      if (turn?.current !== undefined) turn.current = undefined;
      return;
    } else if (event.type === 'turn.ended') {
      const turn = this.activeRuntime;
      if (turn !== undefined && turn.id === event.turnId) return this.finishRuntimeTurn(turn, event);
      if (!isTurnStartingBlocked(event.outcome)) return;
      return this.endBlockedRuntimeTurn(event, event.outcome);
    } else if (event.type === 'prompt.notified' || event.type === 'prompt.steered') {
      if (this.prompts.projectSteered(event)) this.activeRuntime?.steerController.abort(abortError('Steered by new input'));
      return;
    }
    return;
  }

  private async endBlockedRuntimeTurn(event: RuntimeTurnEndedEvent, outcome: Extract<TurnOutcome, { type: 'blocked' }>): Promise<void> {
    const blocked = outcome.cause.reason === 'blocked';
    const error = turnStartingBlockedError(outcome.cause);
    const result: TurnResult = blocked ? { type: 'blocked', steps: 0, error } : { type: 'failed', steps: 0, error };
    const turnEnded = this.journal.commitTurnEnded({
      event,
      result,
      durationMs: event.durationMs ?? 0,
      requestId: undefined,
    });
    if (!blocked) this.logger.warn('prompt gate failed', { error: outcome.cause });
    await turnEnded;
  }

  private activateRuntimeTurn(turnId: number): void {
    if (this.activeRuntime !== undefined) return;
    const controller = new AbortController();
    EventEmitter.setMaxListeners(MAX_STEP_SIGNAL_LISTENERS, controller.signal);
    const active: ActiveTurnRuntime = {
      id: turnId,
      controller,
      steerController: new AbortController(),
      startedAt: Date.now(),
      steps: 0,
      gatedSteps: 0,
      stepIds: new Map(),
      current: undefined,
      lastStopReason: undefined,
      stopReason: this.promptOnlyTurnIds.has(turnId) ? 'prompt_only' : undefined,
      retry: undefined,
      streamPartCount: 0,
      mode: undefined,
      providerType: undefined,
      protocol: undefined,
      telemetryStarted: false,
    };
    this.activeRuntime = active;
    this.armTurnWatch(active);
    const { mode, provider_type, protocol } = this.telemetry.getContext();
    active.mode = mode;
    active.providerType = provider_type;
    active.protocol = protocol;
    this.telemetry.setContext({ turn_id: turnId });
    this.telemetry.setContext({ thinking_effort: this.thinkingEffort });
  }

  private ensureRuntimeTelemetryStarted(active: ActiveTurnRuntime): void {
    if (active.telemetryStarted || this.prompts.turnView(active.id)?.gatePassed !== true) return;
    active.telemetryStarted = true;
    const started: TurnStartedTelemetryEvent = {
      turn_id: active.id,
      mode: active.mode ?? 'agent',
      provider_type: active.providerType,
      protocol: active.protocol,
      enabled_plugins: this.plugins.enabledPluginIds()?.join(','),
    };
    this.telemetry.track2('turn_started', started);
  }

  private async finishRuntimeTurn(turn: ActiveTurnRuntime, event: RuntimeTurnEndedEvent): Promise<void> {
    if (this.activeRuntime !== turn) return;
    const outcome = event.outcome;
    if (this.prompts.turnView(event.turnId)?.gatePassed !== true && !isTurnStartingBlocked(outcome)) {
      this.activeRuntime = undefined;
      this.disarmTurnWatch();
      this.telemetry.setContext({ turn_id: undefined, request_id: undefined, thinking_effort: undefined });
      this.activeRequestId = undefined;
      return;
    }
    this.ensureRuntimeTelemetryStarted(turn);
    if (outcome.type === 'aborted' || turn.controller.signal.aborted) {
      const reason: unknown = (turn.controller.signal.aborted ? turn.controller.signal.reason : undefined)
        ?? (outcome.type === 'aborted' ? outcome.reason : undefined)
        ?? abortError('Turn aborted');
      await this.endRuntimeTurn(turn, { type: 'cancelled', steps: turn.steps, reason }, event);
      return;
    }
    if (outcome.type === 'failed') {
      const failure: unknown = outcome.error;
      const error = (isError2(failure) ? failure : undefined)
        ?? (isCodedError(failure) ? fromErrorPayload(toKimiErrorPayload(failure)) : undefined)
        ?? failure
        ?? new Error('Turn failed');
      await this.endRuntimeTurn(turn, { type: 'failed', steps: turn.steps, error }, event);
      return;
    }
    if (outcome.type === 'blocked') {
      const error = new Error2(ErrorCodes.INTERNAL, outcome.cause.message ?? outcome.cause.reason);
      await this.endRuntimeTurn(turn, { type: 'failed', steps: turn.steps, error }, event);
      return;
    }
    const result: LoopRunResult = {
      type: 'completed',
      steps: turn.steps,
      truncated: turn.lastStopReason === 'truncated',
      stopReason: turn.stopReason,
    };
    await this.endRuntimeTurn(turn, result, event);
  }

  private async endRuntimeTurn(turn: ActiveTurnRuntime, result: TurnResult, event: RuntimeTurnEndedEvent): Promise<void> {
    if (this.activeRuntime !== turn) return;
    this.lastTurnResult = result;
    this.activeRuntime = undefined;
    this.disarmTurnWatch();
    const durationMs = event.durationMs ?? 0;
    const error = result.type === 'failed' ? toKimiErrorPayload(result.error) : undefined;
    const requestId = result.type === 'cancelled'
      ? undefined
      : this.attribution.turnSummary(this.scopeContext.agentId, turn.id)?.requestId;
    const interruptReason = result.type === 'completed' ? undefined : turnInterruptReason(result);
    const turnEnded = this.journal.commitTurnEnded({
      event,
      result,
      durationMs,
      requestId,
    });
    if (error !== undefined) void this.dispatcher.dispatch(new AgentErrorEvent({ ...error, agentId: this.scopeContext.agentId }));
    if (interruptReason !== undefined) {
      const interrupted: TurnInterruptedEvent = {
        turn_id: turn.id,
        at_step: result.steps,
        mode: turn.mode ?? 'agent',
        interrupt_reason: interruptReason,
        provider_type: turn.providerType,
        protocol: turn.protocol,
        request_id: requestId,
      };
      this.telemetry.track2('turn_interrupted', interrupted);
    }
    const ended: TurnEndedTelemetryEvent = {
      turn_id: turn.id,
      reason: result.type === 'blocked' ? 'failed' : result.type,
      duration_ms: durationMs,
      mode: turn.mode ?? 'agent',
      error_type: error?.code,
      provider_type: turn.providerType,
      protocol: turn.protocol,
      request_id: requestId,
      enabled_plugins: this.plugins.enabledPluginIds()?.join(','),
    };
    this.telemetry.track2('turn_ended', ended);
    this.telemetry.setContext({ turn_id: undefined, request_id: undefined, thinking_effort: undefined });
    this.activeRequestId = undefined;
    await turnEnded;
    await this.dispatcher.flush();
  }

  private armTurnWatch(active: ActiveTurnRuntime): void {
    this.disarmTurnWatch();
    const signatureOf = (): string => [
      active.gatedSteps,
      active.steps,
      active.streamPartCount,
      active.current?.pendingToolIds.size ?? 0,
      active.retry?.nextAttempt ?? 0,
    ].join(':');
    const watch = { timer: undefined as unknown as NodeJS.Timeout, signature: signatureOf(), since: Date.now(), lastWarnAt: 0 };
    watch.timer = setInterval(() => {
      if (this.activeRuntime !== active) {
        this.disarmTurnWatch();
        return;
      }
      const signature = signatureOf();
      if (signature !== watch.signature) {
        watch.signature = signature;
        watch.since = Date.now();
        return;
      }
      const silentMs = Date.now() - watch.since;
      if (silentMs < 10 * 60_000 || Date.now() - watch.lastWarnAt < 10 * 60_000) return;
      watch.lastWarnAt = Date.now();
      this.logger.warn('turn watchdog: no new events from the running turn', {
        agentId: this.scopeContext.agentId,
        turnId: active.id,
        silentMinutes: Math.round(silentMs / 60_000),
        steps: active.steps,
      });
    }, 60_000);
    watch.timer.unref();
    this.turnWatch = watch;
  }

  private disarmTurnWatch(): void {
    if (this.turnWatch === undefined) return;
    clearInterval(this.turnWatch.timer);
    this.turnWatch = undefined;
  }

  private async drainEndedTurns(): Promise<void> {
    await Promise.all(this.endingTurns);
  }

  private closeRuntime(reason: unknown): void {
    const active = this.activeRuntime;
    active?.controller.abort(reason);
    active?.steerController.abort(reason);
    this.disarmTurnWatch();
  }
}

const EMPTY_LOOP_PROMPT: UserMessage = { role: 'user', content: [] };

function machineUserMessage(message: UserMessage | undefined): UserMessage {
  if (message === undefined) return EMPTY_LOOP_PROMPT;
  return { role: 'user', content: [...message.content] };
}
