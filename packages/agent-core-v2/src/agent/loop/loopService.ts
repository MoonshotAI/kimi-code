import { Disposable, toDisposable, type IDisposable } from '#/_base/di/lifecycle';
import { IInstantiationService, ref, type LiveRef } from '#/_base/di/instantiation';
import { Emitter } from '#/_base/event';
import { ILogService } from '#/_base/log/log';
import { defineState } from '#/state/state';
import { abortError, isUserCancellation, userCancellationReason } from '#/_base/utils/abort';
import { toErrorMessage } from '#/_base/errors/errorMessage';
import { parseBooleanEnv } from '#/_base/utils/env';
import { renderPrompt } from '#/_base/utils/render-prompt';
import { AgentLoopRequestObserver, type LLMRequestTrace } from './requestObservation';
import { registerAgentMediaPolicy, registerAgentMediaTools } from './mediaPolicy';
import type { RequestConfigSnapshot } from './requesterContract';
import { createStructureRecovery, createStructureResolver } from '@moonshot-ai/core/llm/policy/structure';
import type { LlmNoticeInput } from '@moonshot-ai/core/llm/response';
import { stripBundledSkillBlocks } from '@moonshot-ai/core/llm/origin';
import { shouldRenderWallTime } from '#/agent/contextMemory/toolResultRender';
import { createBashToolSchemaResolver } from './bashToolSchemaResolver';
import { createManagedInstructionsResolver } from './managedInstructionsPolicy';
import { createSubagentRestrictionResolver } from './subagentRestrictionPolicy';
import { RequestMetadataTracker, createRequestMetadataResolver } from './requestMetadata';
import { IAgentMediaResolverService } from '#/features/media/mediaResolver';
import { isMergedToolSet } from '#/features/media/readMediaMode';
import { READ_TOOL_NAME } from '#/agent/tools/os/read/read';
import { IAgentToolSelectService } from '#/features/toolSelect/toolSelect';
import { toolSelectKey } from '#/features/toolSelect/toolSelectOps';
import { createToolSelectResolver } from '#/features/toolSelect/toolSelectPolicy';
import { createCompactionBoundaryResolver } from '#/features/compaction/compactionBoundary';
import { IAgentToolActivationService } from '#/agent/toolActivation/toolActivation';
import { IAgentToolRegistryService, type ToolReference } from '#/agent/toolRegistry/toolRegistry';

import { ISessionRequestAttributionService } from '#/session/requestAttribution/requestAttribution';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { visibilityClientKind } from '#/app/clientKind/clientKind';
import {
  IManagedPolicyService,
  withManagedInstructions,
} from '#/app/managedPolicy/managedPolicy';
import { credentialRecovery } from '@moonshot-ai/core/llm/policy/credentials';
import { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import { ToolUpdated } from '#/agent/toolExecutor/toolExecutorEvents';
import { progressToolFields } from '#/agent/toolExecutor/toolFields';
import { agentTaskInfo } from '#/features/task/agent/handler';
import { IAgentTaskHistoryService } from '#/features/task/agent/taskService';
import { IAgentTaskLifecycleBridge, type AgentTaskLifecycleBridge } from '#/features/task/agent/taskLifecycle';
import { TERMINAL_STATUSES } from '#/features/task/agent/types';
import { IAgentTaskOutputService, taskNotificationId } from '#/features/task/agent/taskOutput';
import { restoreTaskCompletions } from '#/features/task/agent/completionRestore';
import { completionMessage as coreCompletionMessage, type ToolCompletionInput } from '@moonshot-ai/core/loop/tool/outcome';
import { IConfigService } from '#/app/config/config';
import { MODEL_SYSTEM_PROMPT_MAX_LENGTH } from '#/app/modelSystemPrompt/modelSystemPrompt';
import { createUserMessage,
  type ContentPart,
  type Message,
  type ToolDescription as Tool,
  type UserMessage } from '@moonshot-ai/core/llm/message';
import { BugIndicatingError, ErrorCodes, Error2, isError2 } from '#/errors';
import { turnStartingBlockedError,
  lastRecordedTurnEnd,
  type RecordedTurnEnd,
} from '#/agent/loop/outcome';
import type { HookImplementerRegistration, HookRegistration } from '@moonshot-ai/core/hook/registry';
import { newMessageId } from '#/agent/contextMemory/messageId';
import { type PromptOrigin } from '#/agent/contextMemory/types';
import { gateImageFormatParts } from '#/features/media/image-compress';
import { daemonFileRefFromPart } from '#/features/media/mediaRef';
import { materializePromptDaemonRefs } from '#/features/media/promptMediaIntake';
import { ISessionMediaStore } from '#/features/media/sessionMediaStore';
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
import { IAgentLoopSeed,
  IAgentLoopService,
  type LoopCancelOptions,
  type LoopCancelTarget,
  type LoopDetachedTask,
  type LoopNotify,
  type LoopNotifyMessage,
  type LoopNotifyHandle,
  type LoopRequestContent,
  type LoopSnapshot,
  type LoopSteerCheck,
  type QueuedSteerState,
  type LoopSubmitResult,
  type LoopSuspensionBarrier,
  type PromptCompletion,
  type PromptSnapshot,
  type SteerResult,
  type TurnResult } from './loop';
import { createLoop,
  createMaxStepsHook,
  pairedRequestMessages,
  type ContextCheckpoint,
  type Loop,
  type LoopEmitted,
  type LoopTurn,
  type LoopGate,
  type LoopHold,
  type LoopHoldKind,
  type FullLoopLlmRequester,
  type LoopHooks,
  type MessageAppendingEvent,
  type QuiesceAndCloseOptions,
  type TurnOutcome } from '@moonshot-ai/core/loop/index';
import { createLoopHookRegistry } from '@moonshot-ai/core/hook/loop/registry';
import { AgentLoopEvent } from './agentLoopEvent';
import {
  decode1xRecords,
  decodeLoopState1x,
  type CanonicalReplayFrame,
  type Decoded1x,
  type DecodedLoopState1x,
} from '#/wire/v1x/index';
import type { WireRecord } from '#/wire/record';
import { LoopJournal } from './journal';
import {
  PromptAborted,
  PromptCompleted,
  PromptQueued,
  PromptSteered,
  PromptSubmitted,
} from '#/agent/prompt/promptEvents';
import { AgentNotificationProjection } from './notificationProjection';
import { AgentLoopProfileAdapter } from './profileAdapter';
import { AgentTurnRuntime } from './turnRuntime';
import { TurnTelemetrySubscriber } from '#/app/telemetry/turnTelemetrySubscriber';
import { TurnErrorSubscriber } from '#/session/errors/turnErrorSubscriber';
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

interface SettledPromptRecord {
  readonly completion: PromptCompletion;
  readonly message: UserMessage;
  readonly turnId?: number;
  readonly parentPromptId?: string;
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
  private readonly willCancelActiveTurnEmitter = this._register(
    new Emitter<{ readonly turnId: number; readonly reason: 'user_cancelled' | 'aborted' }>(),
  );
  readonly onWillCancelActiveTurn = this.willCancelActiveTurnEmitter.event;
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
  private readonly activePrompts = new Map<string, UserMessage>();
  private readonly settledPrompts = new Map<string, SettledPromptRecord>();
  private readonly steeredPromptIds = new Set<string>();
  private readonly notifications = new AgentNotificationProjection();
  private readonly profileAdapter: AgentLoopProfileAdapter;
  private restoredCache: { readonly source: readonly WireRecord[]; readonly decoded: Decoded1x } | undefined;
  private attributionJournal: readonly WireRecord[] | undefined;
  private lastRecordedTurnEnd: RecordedTurnEnd | undefined;

  constructor(
    @IAgentToolExecutorService private readonly toolExecutor: IAgentToolExecutorService,
    @IAgentToolRegistryService private readonly toolRegistry: IAgentToolRegistryService,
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
    @IAgentProfileService private readonly profile: IAgentProfileService,
    @ISessionAgentProfileCatalog private readonly catalog: ISessionAgentProfileCatalog,
    @IProviderDiscoveryService private readonly discovery: IProviderDiscoveryService,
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
    this.resetPromptLedger(restored.input.inbox);
    this.turnRuntime = new AgentTurnRuntime({
      agentId: scopeContext.agentId,
      isGatePassed: (turnId) => this.isCoreGatePassed(turnId),
      recordStreamPart: (turnId, step, block, time) => this.journal.recordStreamPart(turnId, step, block, time),
      warn: (message, details) => this.logger.warn(message, details),
    });
    this.turnTelemetry = instantiation.createInstance(
      TurnTelemetrySubscriber,
      () => this.thinkingEffort,
      () => this.turnRuntime.current?.steps,
    );
    this._register(this.turnTelemetry);
    this.turnErrors = instantiation.createInstance(TurnErrorSubscriber);
    this.loopHooks.addLoopHook(createMaxStepsHook(
      () => this.config.get<LoopControl>(LOOP_CONTROL_SECTION)?.maxStepsPerTurn,
      (event) => this.loop.state.turn?.bypassMaxSteps === true && event.step === 1,
    ));
    this.loopHooks.addLoopHook({
      point: 'message.appending',
      hook: (event, signal) => this.messageAppending(event, signal),
    });
    this.loopHooks.addLoopHook({
      point: 'step.starting',
      hook: (event) => {
        this.turnTelemetry.stepStarting();
        return this.turnRuntime.stepStarting(event);
      },
    });
    this.profileAdapter = new AgentLoopProfileAdapter(
      profile,
      dispatcher,
      scopeContext,
      discovery,
      catalog,
      telemetry,
      (systemPrompt, toolDescriptions) => {
        if (!this.released) {
          this.loop.seedProfile({ ...this.loop.state.profile, systemPrompt });
          return;
        }
        this.loop.setSystemPrompt(systemPrompt);
        // A session started without a default model binds for the first time on /model.
        if (toolDescriptions !== undefined) {
          const tools = this.applyToolDescriptions(this.baselineTools(), toolDescriptions);
          if (this.loop.state.status === 'idle') this.loop.seedProfile({ systemPrompt, tools });
          else this.loop.setTools(tools);
        }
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
        steerSignal: this.turnRuntime.steerSignal,
        requestId: this.attribution.of(this.scopeContext.agentId).activeRequestId,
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
    loop.policy.addResolver(createSubagentRestrictionResolver((name) =>
      this.toolReferences().some((entry) => entry.name === name && entry.source === 'builtin'),
    ));
    this.startupGate = loop.acquireGate();
    loop.subscribe((event) => {
      const time = Date.now();
      this.attribution.observe(this.scopeContext.agentId, event, { parentAgentId: this.requestMetadata.parentAgentId() });
      this.projectPromptQueueEvent(event);
      if (event.type === 'turn.ended') this.turnRuntime.beginTurnEnded(event.turnId);
      this.publishLoopEvent(event, time);
      this.notifications.project(event);
      this.projectRuntimeEvent(event, time);
      this.projectTaskEvent(event);
      this.journal.append(event, time);
      this.projectExternalToolDelta(event);
      if ((event.type === 'tool.async_ended' || (event.type === 'tool.ended' && !event.detached)) && event.taskId !== undefined) {
        this.toolExecutor.release(event.taskId);
        this.acpTurnRunner?.release(event.taskId);
      }
    });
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
    this._register(toDisposable(() => this.turnRuntime.close(abortError('Agent loop disposed'))));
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

  private decodeRestorable(): Decoded1x {
    const { restorable } = this.wire.readRestoreChains();
    if (this.restoredCache?.source === restorable) return this.restoredCache.decoded;
    const decoded = decode1xRecords(restorable);
    this.restoredCache = { source: restorable, decoded };
    return decoded;
  }

  restoredFrames(): readonly CanonicalReplayFrame[] {
    return this.decodeRestorable().frames;
  }

  lastRecordedTurnOutcome(): RecordedTurnEnd | undefined {
    return this.lastRecordedTurnEnd;
  }

  restoredJournalRecords(): readonly unknown[] {
    return this.wire.readRestoreChains().journal;
  }

  restoredTurnError(turnId: number): unknown {
    return this.decodeRestorable().turnErrors[turnId];
  }

  get hasPersistedState(): boolean {
    const decoded = decode1xRecords(this.wire.readLoopChain().map(({ record }) => record));
    const state = decodeLoopState1x(decoded);
    return state.profileBound || state.input.messages.length > 0 || state.input.nextTurnId > 0;
  }

  private restoreWire(): DecodedLoopState1x & { readonly decoded: Decoded1x } {
    const decoded = decode1xRecords(this.wire.readLoopChain().map(({ record }) => record));
    const state = decodeLoopState1x(decoded);
    const journal = this.wire.readJournalChain();
    if (this.attributionJournal !== journal) {
      this.attributionJournal = journal;
      this.lastRecordedTurnEnd = lastRecordedTurnEnd(journal);
      const attributionDecoded = decode1xRecords(journal, { pruneHistory: false });
      const activeTurnIds = new Set<number>();
      for (const frame of decoded.frames) {
        if (frame.event.type === 'turn.started' || frame.event.type === 'turn.resumed') {
          const turnId = (frame.event as { readonly turnId?: unknown }).turnId;
          if (typeof turnId === 'number') activeTurnIds.add(turnId);
        }
      }
      this.attribution.restoreAgent(
        this.scopeContext.agentId,
        attributionDecoded.frames.map((frame) => frame.event),
        this.requestMetadata.parentAgentId(),
        activeTurnIds,
      );
    }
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

  private toolReferences(): readonly ToolReference[] {
    return this.states.get(toolSelectKey).initial ?? this.toolRegistry.listReferences();
  }

  private applyToolDescriptions(tools: readonly Tool[], descriptions?: ReadonlyMap<string, string>): readonly Tool[] {
    if (descriptions === undefined) return tools;
    const builtins = new Set(
      this.toolReferences().filter((entry) => entry.source === 'builtin').map((entry) => entry.name),
    );
    const readMerged = isMergedToolSet(tools);
    return tools.map((tool) => {
      if (tool.deferred || !builtins.has(tool.name)) return tool;
      if (tool.name === READ_TOOL_NAME && !readMerged) return tool;
      const template = descriptions.get(tool.name);
      if (template === undefined) return tool;
      const variables = this.toolRegistry.resolve(tool.name)?.descriptionVariables;
      const description = (variables ? renderPrompt(template, variables) : template).trimEnd();
      if (!description || description.length > MODEL_SYSTEM_PROMPT_MAX_LENGTH) return tool;
      return { ...tool, description };
    });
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

  get nativeContext(): IAgentLoopService['nativeContext'] {
    const alias = this.getModel();
    if (!alias || !this.providerCatalog.isRuntimeModel(alias)) return undefined;
    const model = this.providerCatalog.get(alias);
    return model.nativeContext ? this.acpTurnRunner?.nativeContext?.(model, this.getEffectiveThinkingLevel()) : undefined;
  }

  private bindRequester(config: RequestConfigSnapshot): InitializedLlmRequester {
    const resolved = config.resolved;
    const model = this.providerCatalog.get(resolved.modelAlias);
    if (
      model.providerType === 'agent' &&
      model.ownerPluginId !== undefined &&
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
      const tools = initialTools ?? loop.state.profile.tools ??
        this.applyToolDescriptions(this.activeToolDescriptions(), this.bindingSnapshot().toolDescriptions);
      if (this.disposing) return;
      this.released = true;
      this.syncRequester();
      loop.seedProfile({ systemPrompt: this.getSystemPrompt(), tools });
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

  private projectExternalToolDelta(event: LoopEmitted): void {
    if (event.type !== 'tool.delta') return;
    const handler = this.acpTurnRunner?.handlerForCall(event.toolCallId);
    if (handler === undefined) return;
    void this.dispatcher.dispatch(new ToolUpdated({
      agentId: this.scopeContext.agentId,
      origin: 'loop',
      turnId: event.turnId,
      toolCallId: event.toolCallId,
      taskId: event.taskId ?? handler.taskId,
      status: event.status,
      detached: event.detached,
      fields: progressToolFields(event.fields),
      ...(event.output === undefined ? {} : { output: event.output }),
    }));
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
    this.restoredCache = undefined;
    this.attributionJournal = undefined;
    const loop = this.loop;
    if (!this.released) {
      const restored = this.restoreWire();
      this.resetPromptLedger(restored.input.inbox);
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
        this.resetPromptLedger(restored.input.inbox);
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
    this.closePromptLedger();
    this.notifications.close();
    this.turnRuntime.close(reason);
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
    if (activeTurnId !== undefined && this.loop.state.turn?.starting !== true) {
      if (this.snapshot().turn?.ending !== true) {
        this.recordActiveTurnCancel(activeTurnId, reason);
      }
      this.turnRuntime.abort(activeTurnId, reason);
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

  private publishLoopEvent(enriched: LoopEmitted, time?: number): void {
    if (!this.sessionBus.isAgentActive(this.scopeContext.agentContext)) return;
    const turn = !carriesTurnFacts(enriched)
      ? undefined
      : enriched.type === 'turn.ended'
        ? (this.loop.state.lastTurn?.id === enriched.turnId ? this.loop.state.lastTurn : undefined)
        : (this.loop.state.turn?.id === enriched.turnId ? this.loop.state.turn : undefined);
    this.eventBus.publish(new AgentLoopEvent({
      agentId: this.scopeContext.agentId,
      event: enriched,
      ...(turn === undefined ? {} : { turn }),
    }, time));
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
    const submitted = steerable ? await this.steerNow(input) : this.submit(input);
    this.recordPromptVisibility();
    const initial = this.promptSnapshot(submitted.id)!;
    return {
      prompt_id: submitted.id,
      created_at: initial.createdAt,
      state: submitted.acceptedAs === 'queue' ? 'queued' : 'running',
      steered: steerable && submitted.steered !== false,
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
    const entry = normalizePromptEntry(input);
    const id = entry.attributes!.promptId!;
    this.settledPrompts.delete(id);
    this.steeredPromptIds.delete(id);
    this.activePrompts.set(id, entry);
    this.publishPromptSubmitted(entry, queued ? 'queued' : 'running');
    if (queued) this.publishPromptQueued(entry, this.snapshot().queue.length + 1);
    return { id, entry };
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
    const externalRunner = this.acpTurnRunner;
    if (externalRunner?.hasActiveTurn?.() === true) {
      if (!externalRunner.canSteerActiveTurn?.()) return;
      const entries = promptIds
        .map((id) => queued.get(id))
        .filter((entry): entry is UserMessage => entry !== undefined);
      await externalRunner.steerActiveTurn!(entries, () => {
        this.checkThenSteer(promptIds, commit);
      });
      return;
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
    const settled = this.settledPrompts.get(id);
    if (settled !== undefined) {
      return {
        id,
        userMessageId: settled.message.attributes?.userMessageId ?? id,
        createdAt: settled.message.attributes?.createdAt ?? '',
        state: settled.completion.state,
        message: settled.message,
        ...(settled.turnId === undefined ? {} : { turnId: settled.turnId }),
        ...(settled.parentPromptId === undefined ? {} : { parentPromptId: settled.parentPromptId }),
        ...(settled.completion.result === undefined ? {} : { result: settled.completion.result }),
      };
    }
    const live = this.loop.state.status === 'running' ? this.loop.state.turn : undefined;
    const message = this.findLivePromptMessage(id) ?? this.activePrompts.get(id);
    if (message === undefined) return undefined;
    const ownsLive = live !== undefined && !live.starting && live.promptIds.includes(id);
    const state = ownsLive
      ? 'running'
      : this.steeredPromptIds.has(id) ? 'steered' : 'pending';
    const turnId = ownsLive ? live.id : undefined;
    const parentPromptId = ownsLive && live.headPromptId !== undefined && live.headPromptId !== id
      ? live.headPromptId
      : undefined;
    return {
      id,
      userMessageId: message.attributes?.userMessageId ?? id,
      createdAt: message.attributes?.createdAt ?? '',
      state,
      message,
      ...(turnId === undefined ? {} : { turnId }),
      ...(parentPromptId === undefined ? {} : { parentPromptId }),
    };
  }

  private isCoreGatePassed(turnId: number): boolean {
    const live = this.loop.state.turn;
    if (live?.id === turnId) return live.gatePassed;
    const last = this.loop.state.lastTurn;
    return last?.id === turnId ? last.gatePassed : false;
  }

  private findLivePromptMessage(id: string): UserMessage | undefined {
    const live = this.loop.state.status === 'running' ? this.loop.state.turn : undefined;
    if (live?.message?.attributes?.promptId === id) return live.message;
    if (live !== undefined) {
      const pending = live.pending.find((item) => item.kind !== 'remind' && item.message.attributes?.promptId === id);
      if (pending !== undefined) return pending.message as UserMessage;
    }
    const { normal, notify } = this.loop.state.inbox;
    return [...normal, ...notify].find((entry) => entry.attributes?.promptId === id);
  }

  private resetPromptLedger(inbox: { readonly normal?: readonly UserMessage[]; readonly notify?: readonly UserMessage[] } | undefined): void {
    this.activePrompts.clear();
    this.settledPrompts.clear();
    this.steeredPromptIds.clear();
    for (const entry of [...(inbox?.normal ?? []), ...(inbox?.notify ?? [])]) {
      const normalized = normalizePromptEntry(entry);
      const id = normalized.attributes?.promptId;
      if (id !== undefined) this.activePrompts.set(id, normalized);
      this.publishPromptSubmitted(normalized, 'running');
    }
  }

  private closePromptLedger(): void {
    const live = this.loop.state.status === 'running' ? this.loop.state.turn : undefined;
    const pendingIds = [
      ...this.loop.state.inbox.normal,
      ...this.loop.state.inbox.notify,
      ...(live?.pending.flatMap((item) => item.kind === 'remind' ? [] : [item.message as UserMessage]) ?? []),
    ].flatMap((entry) => entry.attributes?.promptId === undefined ? [] : [entry.attributes.promptId]);
    for (const id of [...pendingIds, ...(live?.promptIds ?? []), ...this.steeredPromptIds]) {
      if (!this.settledPrompts.has(id)) {
        const message = this.activePrompts.get(id) ?? this.findLivePromptMessage(id) ?? EMPTY_LOOP_PROMPT;
        this.settledPrompts.set(id, {
          completion: { promptId: id, state: 'cancelled', result: undefined },
          message,
          ...(live?.promptIds.includes(id) === true ? { turnId: live.id } : {}),
        });
      }
    }
    this.activePrompts.clear();
    this.steeredPromptIds.clear();
  }

  private publishPromptSubmitted(entry: UserMessage, status: 'running' | 'queued'): void {
    const attributes = entry.attributes!;
    const origin = attributes.origin as PromptOrigin;
    void this.dispatcher.dispatch(new PromptSubmitted({
      agentId: this.scopeContext.agentId,
      promptId: attributes.promptId!,
      userMessageId: attributes.userMessageId ?? attributes.promptId!,
      status,
      content: stripBundledSkillBlocks({ content: entry.content, origin }),
      origin,
      clientMetadata: origin.kind === 'user' ? origin.clientMetadata : undefined,
      createdAt: attributes.createdAt!,
    }));
  }

  private publishPromptQueued(entry: UserMessage, queueLength: number): void {
    const attributes = entry.attributes!;
    const origin = attributes.origin as PromptOrigin;
    void this.dispatcher.dispatch(new PromptQueued({
      agentId: this.scopeContext.agentId,
      promptId: attributes.promptId!,
      content: stripBundledSkillBlocks({ content: entry.content, origin }),
      clientMetadata: origin.kind === 'user' ? origin.clientMetadata : undefined,
      queueLength,
    }));
  }

  private projectPromptQueueEvent(event: LoopEmitted): void {
    if (event.type === 'prompt.notified') {
      const existingId = event.message.attributes?.promptId;
      const entry = existingId !== undefined && this.activePrompts.has(existingId)
        ? this.activePrompts.get(existingId)!
        : normalizePromptEntry(event.message);
      const id = entry.attributes!.promptId!;
      if (!this.activePrompts.has(id)) this.activePrompts.set(id, entry);
      if (event.message.attributes?.createdAt === undefined) {
        const live = this.loop.state.status === 'running' ? this.loop.state.turn : undefined;
        const queued = live !== undefined && !live.starting;
        this.publishPromptSubmitted(entry, queued ? 'queued' : 'running');
        if (queued) this.publishPromptQueued(entry, this.snapshot().queue.length);
      }
      return;
    }
    if (event.type === 'message.appended' && (event.source === 'normal' || event.source === 'notify')) {
      if (event.promptId !== undefined && event.message.role === 'user') {
        this.activePrompts.set(event.promptId, event.message);
      }
      return;
    }
    if (event.type === 'prompt.canceled' && event.canceled) {
      this.settlePromptTerminal(event.promptId, { promptId: event.promptId, state: 'cancelled', result: undefined });
    }
  }

  private projectPromptSteered(event: Extract<LoopEmitted, { type: 'prompt.notified' | 'prompt.steered' }>): boolean {
    const live = this.loop.state.turn;
    if (live === undefined || live.starting) return false;
    const entries = event.type === 'prompt.steered' ? (event.messages ?? []) : [event.message];
    const activePromptId = live.headPromptId;
    let accepted = false;
    for (const entry of entries) {
      const id = entry.attributes?.promptId;
      if (id === undefined || this.settledPrompts.has(id)) continue;
      this.steeredPromptIds.add(id);
      accepted = true;
      const origin = (entry.attributes?.origin as PromptOrigin | undefined) ?? { kind: 'user' as const };
      void this.dispatcher.dispatch(new PromptSteered({
        agentId: this.scopeContext.agentId,
        ...(activePromptId === undefined ? {} : { activePromptId }),
        promptIds: [id],
        messageId: id,
        content: stripBundledSkillBlocks({ content: entry.content, origin }),
        steeredAt: new Date().toISOString(),
      }));
    }
    return accepted;
  }

  private settlePromptTerminal(
    id: string,
    completion: PromptCompletion,
    owner?: LoopTurn,
  ): void {
    if (this.settledPrompts.has(id)) return;
    const message = (owner?.promptIds.includes(id) === true && owner.message?.attributes?.promptId === id
      ? owner.message
      : undefined)
      ?? this.activePrompts.get(id)
      ?? this.findLivePromptMessage(id)
      ?? EMPTY_LOOP_PROMPT;
    const turnId = owner?.promptIds.includes(id) === true ? owner.id : undefined;
    const parentPromptId = owner !== undefined && owner.promptIds.includes(id) && owner.headPromptId !== undefined && owner.headPromptId !== id
      ? owner.headPromptId
      : undefined;
    this.activePrompts.delete(id);
    this.settledPrompts.set(id, {
      completion,
      message,
      ...(turnId === undefined ? {} : { turnId }),
      ...(parentPromptId === undefined ? {} : { parentPromptId }),
    });
    this.steeredPromptIds.delete(id);
    if (completion.state === 'cancelled') {
      void this.dispatcher.dispatch(new PromptAborted({
        agentId: this.scopeContext.agentId,
        promptId: id,
        abortedAt: new Date().toISOString(),
      }));
    } else {
      void this.dispatcher.dispatch(new PromptCompleted({
        agentId: this.scopeContext.agentId,
        promptId: id,
        finishedAt: new Date().toISOString(),
        reason: completion.state,
      }));
    }
  }

  private settleTurnPrompts(turnId: number, result: TurnResult): void {
    const turn: LoopTurn | undefined = this.loop.state.lastTurn?.id === turnId ? this.loop.state.lastTurn : undefined;
    if (turn === undefined) return;
    const state = result.type === 'cancelled'
      ? 'cancelled'
      : result.type === 'failed' || result.type === 'blocked' ? result.type : 'completed';
    for (const id of turn.promptIds) {
      this.settlePromptTerminal(id, { promptId: id, state, result }, turn);
    }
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

  async steerNow(input: LoopNotifyMessage): Promise<LoopSubmitResult> {
    const running = this.loop.state.status === 'running';
    if (!running) return this.sendNow(input);
    const externalRunner = this.acpTurnRunner;
    if (externalRunner?.hasActiveTurn?.() === true) {
      const { id, entry: admitted } = this.admit(input, true);
      await this.materializeDaemonRefs(admitted);
      if (!externalRunner.canSteerActiveTurn?.()) {
        this.loop.submit(admitted);
        return { id, acceptedAs: 'queue', steered: false };
      }
      let acceptedAs: LoopSubmitResult['acceptedAs'] = 'queue';
      const handled = await externalRunner.steerActiveTurn!([admitted], () => {
        if (this.steerCheck?.applies(admitted) === true) {
          this.loop.submit(admitted);
          this.checkThenSteer([id], (ids) => this.loop.sendNowQueued(ids));
          acceptedAs = 'queue';
          return;
        }
        this.loop.sendNow(admitted);
        acceptedAs = 'steer';
      });
      if (!handled) {
        this.loop.submit(admitted);
        return { id, acceptedAs: 'queue', steered: false };
      }
      return { id, acceptedAs, steered: true };
    }
    return this.sendNow(input);
  }

  sendNow(input: LoopNotifyMessage): LoopSubmitResult;
  sendNow(promptIds: readonly string[]): Promise<void>;
  sendNow(input: LoopNotifyMessage | readonly string[]): LoopSubmitResult | Promise<void> {
    if (Array.isArray(input)) return this.sendNowEntries(input);
    const entry = input as LoopNotifyMessage;
    const running = this.loop.state.status === 'running';
    const { id, entry: admitted } = this.admit(entry, running);
    const externalRunner = running ? this.acpTurnRunner : undefined;
    if (externalRunner?.hasActiveTurn?.() === true) {
      if (!externalRunner.canSteerActiveTurn?.()) {
        this.loop.submit(admitted);
        return { id, acceptedAs: 'queue' };
      }
      void externalRunner.steerActiveTurn?.([admitted]).catch(() => undefined);
    }
    if (this.steerCheck?.applies(admitted) === true) {
      this.loop.submit(admitted);
      if (running) this.checkThenSteer([id], (ids) => this.loop.sendNowQueued(ids));
      return { id, acceptedAs: 'queue' };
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
    const live = loop.state.status === 'running' ? loop.state.turn : undefined;
    const inFlight = live?.starting === true
      ? live.pending.flatMap((item) =>
          item.kind === 'normal' && !machineQueue.some((entry) => entry.attributes?.promptId === item.message.attributes?.promptId)
            ? [item.message]
            : [])
      : [];
    const queue = [...machineQueue, ...inFlight];
    const notificationCount = loop.state.inbox.notify.length + loop.state.inbox.remind.length;
    const paused = loop.state.hold === 'quiescence' || loop.state.quiescing;
    const activePromptId = live !== undefined && !live.starting && !live.startBlocked
      ? live.headPromptId
      : undefined;
    return this.turnRuntime.snapshot(
      loop,
      queue,
      notificationCount,
      paused,
      this.hasPendingRequests(),
      activePromptId,
      this.attribution.of(this.scopeContext.agentId).activeRequestId,
    );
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
    const liveTurn = this.loop.state.turn;
    if (liveTurn !== undefined && !liveTurn.starting && liveTurn.promptIds.includes(promptId)) {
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

  private recordActiveTurnCancel(turnId: number, cancellation: unknown): void {
    const reason = isUserCancellation(cancellation) ? 'user_cancelled' : 'aborted';
    this.wire.appendRecord({
      type: 'turn.cancel',
      agentId: this.scopeContext.agentId,
      turnId,
      target: 'active',
      reason,
      time: Date.now(),
    });
    this.willCancelActiveTurnEmitter.fire({ turnId, reason });
  }

  private cancelActiveTurn(turnId: number | undefined, cancellation: unknown, options?: LoopCancelOptions): boolean {
    const loop = this.loop;
    const activeTurnId = loop.state.turn?.id;
    if (activeTurnId === undefined || (turnId !== undefined && activeTurnId !== turnId)) return false;
    const activeStarted = this.loop.state.turn !== undefined && !this.loop.state.turn.starting;
    const ending = this.snapshot().turn?.ending === true;
    if (activeStarted && !ending) {
      this.recordActiveTurnCancel(activeTurnId, cancellation);
    }
    this.turnRuntime.abort(activeTurnId, cancellation);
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
      continue: options?.continue ?? (activeStarted && (!isUserCancellation(cancellation) || hasUserContinuation)),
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
    return this.turnRuntime.lastResult;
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
    const previous = this.turnRuntime.lastResult;
    this.loop.continue({ force: true });
    await this.settled();
    const result = this.turnRuntime.lastResult;
    return result === previous ? undefined : result;
  }

  private readonly turnRuntime: AgentTurnRuntime;
  private readonly turnTelemetry: TurnTelemetrySubscriber;
  private readonly turnErrors: TurnErrorSubscriber;
  private readonly endingTurns = new Set<Promise<void>>();
  private thinkingEffort: ThinkingEffort | undefined;

  private get requestTrace(): LLMRequestTrace | undefined {
    const requestId = this.attribution.of(this.scopeContext.agentId).activeRequestId;
    return requestId === undefined ? undefined : { requestId };
  }

  private projectRuntimeEvent(event: LoopEmitted, time = Date.now()): void {
    const transition = this.turnRuntime.observe(event, time);
    if (event.type === 'prompt.notified' || event.type === 'prompt.steered') {
      if (this.projectPromptSteered(event)) this.turnRuntime.abortSteer();
    }
    if (transition === undefined) return;
    if (transition.kind === 'dropped') {
      const endedEvent = event as Extract<LoopEmitted, { type: 'turn.ended' }>;
      this.settleTurnPrompts(endedEvent.turnId, droppedTurnResult(endedEvent.outcome));
      return;
    }
    const ending = transition.kind === 'blocked'
      ? this.endBlockedRuntimeTurn(event as Extract<LoopEmitted, { type: 'turn.ended' }>, transition.outcome, time)
      : this.commitSettledTurn(event as Extract<LoopEmitted, { type: 'turn.ended' }>, transition.result, time);
    const endedEvent = event as Extract<LoopEmitted, { type: 'turn.ended' }>;
    this.settleTurnPrompts(
      endedEvent.turnId,
      transition.kind === 'blocked' ? blockedTurnResult(transition.outcome) : transition.result,
    );
    this.endingTurns.add(ending);
    const settled = (): void => {
      this.endingTurns.delete(ending);
    };
    void ending.then(settled, settled);
  }

  private async commitSettledTurn(
    event: Extract<LoopEmitted, { type: 'turn.ended' }>,
    result: TurnResult,
    time?: number,
  ): Promise<void> {
    const requestId = result.type === 'cancelled'
      ? undefined
      : this.attribution.turnSummary(this.scopeContext.agentId, event.turnId)?.requestId;
    const turnEnded = this.journal.commitTurnEnded({
      event,
      result,
      durationMs: event.durationMs ?? 0,
      requestId,
      time,
    });
    if (result.type === 'failed') this.turnErrors.reportFailure(this.scopeContext.agentId, result.error);
    await turnEnded;
    await this.dispatcher.flush();
  }

  private async endBlockedRuntimeTurn(
    event: Extract<LoopEmitted, { type: 'turn.ended' }>,
    outcome: Extract<TurnOutcome, { type: 'blocked' }>,
    time?: number,
  ): Promise<void> {
    const result = blockedTurnResult(outcome);
    const turnEnded = this.journal.commitTurnEnded({
      event,
      result,
      durationMs: event.durationMs ?? 0,
      requestId: undefined,
      time,
    });
    if (result.type !== 'blocked') this.logger.warn('prompt gate failed', { error: outcome.cause });
    await turnEnded;
  }

  private async drainEndedTurns(): Promise<void> {
    await Promise.all(this.endingTurns);
  }
}

const EMPTY_LOOP_PROMPT: UserMessage = { role: 'user', content: [] };

function normalizePromptEntry(input: UserMessage): UserMessage {
  const attributes = input.attributes;
  const id = attributes?.promptId ?? newMessageId();
  return {
    role: 'user',
    content: [...input.content],
    attributes: {
      ...attributes,
      promptId: id,
      origin: (attributes?.origin as PromptOrigin | undefined) ?? { kind: 'user' },
      createdAt: attributes?.createdAt ?? new Date().toISOString(),
      userMessageId: attributes?.userMessageId ?? id,
    },
  };
}

function carriesTurnFacts(
  event: LoopEmitted,
): event is Extract<LoopEmitted, { type: 'turn.started' | 'turn.resumed' | 'step.started' | 'message.appended' | 'turn.ended' }> {
  return event.type === 'turn.started' ||
    event.type === 'turn.resumed' ||
    event.type === 'step.started' ||
    event.type === 'message.appended' ||
    event.type === 'turn.ended';
}

function blockedTurnResult(outcome: Extract<TurnOutcome, { type: 'blocked' }>): TurnResult {
  const error = turnStartingBlockedError(outcome.cause);
  return outcome.cause.reason === 'blocked' ? { type: 'blocked', steps: 0, error } : { type: 'failed', steps: 0, error };
}

function droppedTurnResult(outcome: TurnOutcome): TurnResult {
  if (outcome.type === 'aborted') {
    return { type: 'cancelled', steps: 0, reason: outcome.reason ?? abortError('Turn aborted') };
  }
  if (outcome.type === 'failed') {
    return { type: 'failed', steps: 0, error: outcome.error ?? new Error('Turn failed') };
  }
  if (outcome.type === 'blocked') {
    return { type: 'blocked', steps: 0, error: turnStartingBlockedError(outcome.cause) };
  }
  return { type: 'completed', steps: 0, truncated: false };
}

function machineUserMessage(message: UserMessage | undefined): UserMessage {
  if (message === undefined) return EMPTY_LOOP_PROMPT;
  return { role: 'user', content: [...message.content] };
}
