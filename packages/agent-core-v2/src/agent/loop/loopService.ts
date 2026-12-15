import { randomUUID } from 'node:crypto';

import { Disposable, toDisposable, type IDisposable } from '#/_base/di/lifecycle';
import { IInstantiationService, ref, type LiveRef } from '#/_base/di/instantiation';
import { ILogService } from '#/_base/log/log';
import { defineState } from '#/state/state';
import { abortError, isUserCancellation, userCancellationReason } from '#/_base/utils/abort';
import {
  PromptAborted,
  PromptCompleted,
  PromptStarted,
} from '#/agent/prompt/promptEvents';
import { toErrorMessage } from '#/_base/errors/errorMessage';
import { parseBooleanEnv } from '#/_base/utils/env';
import { AgentLoopRequestObserver } from './requestObservation';
import { registerAgentMediaPolicy, registerAgentMediaTools } from './mediaPolicy';
import type { RequestConfigSnapshot } from './requesterContract';
import { createStructureRecovery, createStructureResolver } from '@moonshot-ai/core/llm/policy/structure';
import type { LlmNoticeInput } from '@moonshot-ai/core/llm/response';
import { shouldRenderWallTime } from '#/agent/contextMemory/toolResultRender';
import { createManagedInstructionsResolver } from './managedInstructionsPolicy';
import { RequestMetadataTracker, createRequestMetadataResolver } from './requestMetadata';
import { IAgentMediaResolverService } from '#/agent/media/mediaResolver';
import { IAgentToolSelectService } from '#/features/toolSelect/toolSelect';
import { createToolSelectResolver } from '#/features/toolSelect/toolSelectPolicy';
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
import { agentTaskInfo } from '#/agent/task/handler';
import { IAgentTaskHistoryService } from '#/agent/task/taskService';
import { TaskStarted, TaskTerminated } from '#/agent/task/taskOps';
import { TERMINAL_STATUSES } from '#/agent/task/types';
import { IAgentTaskOutputService, taskNotificationId } from '#/agent/task/taskOutput';
import { restoreTaskCompletions } from '#/agent/task/completionRestore';
import { completionMessage as coreCompletionMessage, type ToolCompletionInput } from '@moonshot-ai/core/loop/tool/outcome';
import { IConfigService } from '#/app/config/config';
import {
  createUserMessage,
  type ContentPart,
  type Message,
  type SystemMessage,
  type ToolDescription as Tool,
  type UserMessage,
} from '@moonshot-ai/core/llm/message';
import { BugIndicatingError, ErrorCodes, Error2, isError2 } from '#/errors';
import { OrderedHookSlot } from '#/hooks';
import { ContextSpliced } from '#/agent/contextMemory/contextEvents';
import { newMessageId } from '#/agent/contextMemory/messageId';
import { type ContextMessage, type PromptOrigin } from '#/agent/contextMemory/types';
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
import { IPluginService } from '#/app/plugin/plugin';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionRunGate } from '#/session/sessionActivity/sessionRunGate';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { ISessionMetadata } from '#/session/sessionMetadata/sessionMetadata';
import { applyPromptMetadataUpdate } from '#/session/sessionMetadata/promptMetadata';
import { promptMetadataTextFromContentParts } from '#/agent/prompt/promptMetadataText';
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
  type LoopErrorHandler,
  type LoopErrorHandlerRegistrationOptions,
  type LoopNotify,
  type LoopNotifyMessage,
  type LoopNotifyHandle,
  type LoopRequestContent,
  type LoopSnapshot,
  type LoopSubmitResult,
  type LoopSuspensionBarrier,
  type PromptAdmission,
  type PromptCompletion,
  type PromptLaunchOutcome,
  type PromptLaunchResult,
  type PromptPayload,
  type PromptSnapshot,
  type PromptSubmitContext,
  type PromptWaitMode,
  type PromptWaitOptions,
  type SteerResult,
  type Turn,
  type TurnResult,
} from './loop';
import { TurnCancel, turnKey } from './turnOps';
import { EMPTY_LOOP_PROMPT, historyEntryFromContext } from './history';
import {
  createLoop,
  createMaxStepsHook,
  pairedRequestMessages,
  type Loop,
  type LoopEmitted,
  type LoopGate,
  type LoopHold,
  type LoopHoldKind,
  type FullLoopLlmRequester,
  type LoopHooks,
  type MessageAppendingEvent,
  type QuiesceAndCloseOptions,
  type TurnStartingEvent,
} from '@moonshot-ai/core/loop/index';
import { createLoopHookRegistry } from '@moonshot-ai/core/hook/loop/registry';
import { CoreLoopEvent } from './coreLoopEvent';
import { LoopJournal } from './journal';
import { AgentPromptProjection } from './promptProjection';
import { AgentTurnProjection, loopLastRequestIdKey } from './turnProjection';
import { AgentNotificationProjection } from './notificationProjection';
import { AgentLoopProfileAdapter } from './profileAdapter';
import { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';
import { requestModelOf } from '#/features/providerCatalog/catalog/requester';

export type LoopInterruptReason = 'aborted' | 'max_steps' | 'error' | 'steered';

interface ClientPromptAdmission {
  readonly promptId?: string;
  cancellation?: unknown;
}

const KIMI_CODE_INFINITE_RETRY_ENV = 'KIMI_CODE_INFINITE_RETRY';
const REQUEST_CONFIG_SECTIONS: ReadonlySet<string> = new Set([
  LOOP_CONTROL_SECTION,
  THINKING_SECTION,
  'modelOverrides',
]);

export { loopLastRequestIdKey } from './turnProjection';
export const loopDisposingKey = defineState<boolean>('loop.disposing', () => false);

export class AgentLoopService extends Disposable implements IAgentLoopService {
  declare readonly _serviceBrand: undefined;

  private readonly requesterExecution = createLlmRequesterExecution();
  private readonly observer: AgentLoopRequestObserver;
  private readonly requestMetadata: RequestMetadataTracker;
  readonly hooks: IAgentLoopService['hooks'] = {
    onWillBeginStep: new OrderedHookSlot(),
    onDidFinishStep: new OrderedHookSlot(),
    onBeforeSubmitPrompt: new OrderedHookSlot(),
  };

  private readonly errorHandlers: LoopErrorHandler[] = [];
  private readonly clientPromptAdmissions: ClientPromptAdmission[] = [];
  private readonly suppressedTaskNotifications = new Set<string>();
  private readonly promptWaitListeners = new Set<() => void>();
  private readonly suspensionBarriers = new Set<LoopSuspensionBarrier>();
  private taskReconciliation: Promise<void> | undefined;
  readonly loop: Loop;
  private startupGate: LoopGate | undefined;
  private released = false;
  private readonly beforeStartTasks = new Map<string, () => Promise<void> | void>();
  private beforeStartClosed = false;
  private readyPromise: Promise<void> | undefined;
  private closePromise: Promise<void> | undefined;
  private closing = false;
  private readonly settlementTasks = new Map<Promise<void>, ((reason?: unknown) => void) | undefined>();
  private quiesceClosePromise: Promise<void> | undefined;
  private readonly loopHooks = createLoopHookRegistry();
  private readonly journal: LoopJournal;
  private readonly prompts: AgentPromptProjection;
  private readonly turns: AgentTurnProjection;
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
    @IAgentProfileService private readonly profile: IAgentProfileService,
    @ISessionAgentProfileCatalog private readonly catalog: ISessionAgentProfileCatalog,
    @IProviderDiscoveryService private readonly discovery: IProviderDiscoveryService,
    @IPluginService private readonly plugins: IPluginService,
    @ISessionRunGate private readonly runGate: ISessionRunGate,
    @ILogService private readonly logger: ILogService,
    @IAgentMediaResolverService private readonly mediaResolver: IAgentMediaResolverService,
    @IAgentTaskOutputService private readonly taskOutputs: IAgentTaskOutputService,
    @IManagedPolicyService private readonly managedPolicy: IManagedPolicyService,
  ) {
    super();
    const space = this.scopeContext.agentContext.space;
    if (space instanceof AgentSpaceImpl) this._register(space._setHistoryProvider(() => this.history()));
    this.observer = instantiation.createInstance(AgentLoopRequestObserver);
    this.observer.bindLoop(() => ({
      historyRevision: this.historyRevision(),
      infiniteRetry: this.infiniteRetryEnabled,
    }));
    this.requestMetadata = new RequestMetadataTracker(
      scopeContext,
      dispatcher,
      eventBus,
      this.bootstrap.args.nonInteractive === true ? 'non_interactive' : 'interactive',
      attribution,
    );
    this._register(this.requestMetadata);
    this._register(this.config.onDidSectionChange(({ domain }) => {
      if (REQUEST_CONFIG_SECTIONS.has(domain)) this.syncRequester();
    }));
    this._register(this.providerCatalog.onChanged(() => this.syncRequester()));
    this.journal = new LoopJournal(wire, scopeContext.agentId, dispatcher, { events: eventBus, attribution });
    this._register(this.journal);
    const snapshot = this.journal.snapshot();
    this.prompts = new AgentPromptProjection(
      dispatcher,
      scopeContext.agentId,
      (includeCurrent) => this.snapshot().queue.length + (includeCurrent ? 1 : 0),
    );
    this.turns = new AgentTurnProjection({
      commitTurnEnded: (commit) => this.journal.commitTurnEnded(commit),
      dispatcher,
      scopeContext,
      telemetry,
      plugins,
      states,
      logger,
      prompts: this.prompts,
      hooks: this.hooks,
      errorHandlers: this.errorHandlers,
      cancel: (turnId, reason) => this.cancel({ turnId }, reason),
      recordStreamPart: (turnId, step, block) => this.journal.recordStreamPart(turnId, step, block),
    });
    this.loopHooks.addLoopHook(createMaxStepsHook(
      () => this.config.get<LoopControl>(LOOP_CONTROL_SECTION)?.maxStepsPerTurn,
      (event) => this.loop.state.turn?.bypassMaxSteps === true && event.step === 1,
    ));
    this.loopHooks.addLoopHook({
      point: 'turn.starting',
      hook: (event, signal) => this.turnStarting(event, signal),
    });
    this.loopHooks.addLoopHook({
      point: 'message.appending',
      hook: (event, signal) => this.messageAppending(event, signal),
    });
    this.loopHooks.addLoopHook({
      point: 'step.starting',
      hook: (event) => this.turns.stepStarting(event),
    });
    this.loopHooks.addLoopHook({
      point: 'step.stopping',
      hook: (event) => this.turns.stepStopping(event),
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
    this.profileAdapter.restore(snapshot);
    const loop = createLoop({
      llmObserver: this.observer,
      shouldQueueTaskNotification: (taskId) => !this.suppressedTaskNotifications.has(taskId),
      completionMessage: (input: ToolCompletionInput) => {
        const handler = this.toolExecutor.handlerForCall(input.toolCall.id);
        if (handler?.snapshot().fields.task === undefined) {
          return coreCompletionMessage(input.toolCall, input.outcome, input.result);
        }
        return this.taskOutputs.createCompletion(agentTaskInfo(handler), input.toolCall.id);
      },
      executor: this.toolExecutor.executor,
      toolContext: () => ({
        steerSignal: this.turns.steerSignal,
        requestId: this.turns.requestTrace?.requestId,
        trace: this.turns.requestTrace,
        remind: (message: SystemMessage | UserMessage) => this.remind(historyEntryFromContext(message)),
      }),
      hook: this.loopHooks.hook,
      input: snapshot.input,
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
    loop.policy.addResolver(createStructureResolver(structurePolicy));
    registerAgentMediaPolicy(loop.policy, this.mediaResolver);
    loop.policy.addResolver(createRequestMetadataResolver(
      this.requestMetadata,
      (request) => this.wantsRequestMetadata(request),
    ));
    loop.policy.addResolver(
      createManagedInstructionsResolver(() => this.managedPolicy?.instructions ?? ''),
    );
    this.startupGate = loop.acquireGate();
    loop.subscribe((event) => {
      const enriched = this.turns.enrich(event, this.toolExecutor);
      if (enriched.type !== 'turn.ended' || !this.turns.isActive(enriched.turnId)) {
        this.publishCoreEvent(enriched);
      }
      this.notifications.project(event);
      this.turns.project(enriched, loop);
      this.projectTaskEvent(enriched);
      this.journal.append(enriched);
      this.prompts.project(enriched);
      if ((event.type === 'tool.async_ended' || (event.type === 'tool.ended' && !event.detached)) && event.taskId !== undefined) {
        this.toolExecutor.release(event.taskId);
      }
    });
    this.states.contributeState(turnKey);
    this.states.contributeState(loopLastRequestIdKey);
    this.states.contributeState(loopDisposingKey);
    this._register(this.dispatcher.afterRestore('loop.profile', async () => {
      this.profileAdapter.restore(this.journal.snapshot());
      await this.profileAdapter.afterRestore();
    }));
    this._register(this.catalog.onDidChange(() => {
      void this.profileAdapter.refreshBoundSubagentAllowlist().catch(() => {});
    }));
    this._register(this.discovery.onDidRetireModel(({ from, to }) => {
      if (this.profileAdapter.snapshot().modelAlias === from) void this.profileAdapter.setModel(to).catch(() => {});
    }));
    this._register(toDisposable(() => this.turns.close(abortError('Agent loop disposed'))));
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

  private set disposing(value: boolean) {
    this.states.set(loopDisposingKey, value);
  }

  get hasPersistedState(): boolean {
    const snapshot = this.journal.snapshot();
    const inbox = snapshot.input.inbox;
    return (
      snapshot.profileBound ||
      (snapshot.input.messages?.length ?? 0) > 0 ||
      (inbox?.normal?.length ?? 0) > 0 ||
      (inbox?.notify?.length ?? 0) > 0 ||
      (inbox?.remind?.length ?? 0) > 0 ||
      (snapshot.input.nextTurnId ?? 0) > 0 ||
      snapshot.input.unfinished !== undefined
    );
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

  private bindRequester(config: RequestConfigSnapshot): InitializedLlmRequester {
    const resolved = config.resolved;
    const model = this.providerCatalog.get(resolved.modelAlias);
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
      this.turns.thinkingEffort = config.resolved.thinkingLevel;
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
    return this.profileAdapter.setModel(alias);
  }

  setThinking(level: string): void {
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

  history(): readonly ContextMessage[] {
    return this.turns.history(this.rawHistory(), this.loop.state.danglingToolCallIds);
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

  replaceHistory(messages: readonly Message[], reason?: string, onAccepted?: () => void): boolean {
    const previous = this.history();
    const ack = this.loop.setContext([...messages], reason);
    if (ack?.type !== 'context.settled') return false;
    onAccepted?.();
    void this.dispatcher.dispatch(new ContextSpliced({
      agentId: this.scopeContext.agentId,
      start: 0,
      deleteCount: previous.length,
      messages: this.history(),
    }));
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
    void current.catch((error) => {
      this.logger.error('background task reconciliation failed', { error });
    });
  }

  private async reconcileTasks(seededMessages?: readonly Message[]): Promise<void> {
    const loop = this.loop;
    let completions: readonly UserMessage[] = [];
    for (let attempt = 0; ; attempt += 1) {
      try {
        const snapshot = this.journal.snapshot();
        this.profileAdapter.restore(snapshot);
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
      if (handler?.snapshot().fields.task !== undefined) {
        const info = agentTaskInfo(handler);
        void this.dispatcher.dispatch(new TaskStarted({
          agentId: this.scopeContext.agentId,
          info: { ...info, status: 'running', endedAt: null },
        }));
      }
      return;
    }
    if (event.type !== 'tool.async_ended' || event.taskId === undefined) return;
    const handler = this.toolExecutor.handler(event.taskId);
    if (handler?.snapshot().fields.task === undefined) return;
    const current = agentTaskInfo(handler);
    const info = event.outcome.type === 'aborted'
      ? { ...current, status: 'killed' as const }
      : event.outcome.type === 'failed' && current.status !== 'timed_out'
        ? { ...current, status: 'failed' as const }
        : current;
    void this.dispatcher.dispatch(new TaskTerminated({ agentId: this.scopeContext.agentId, info }));
    if (this.suppressedTaskNotifications.delete(info.taskId)) this.dropTaskNotification(info.taskId);
  }

  private dropTaskNotification(taskId: string): void {
    for (const status of TERMINAL_STATUSES) this.dropNotification(taskNotificationId(taskId, status));
  }

  async initializeHistory(messages: readonly Message[]): Promise<void> {
    if (this.history().length > 0 || this.hasPendingRequests()) {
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
      const snapshot = this.journal.snapshot();
      this.profileAdapter.restore(snapshot);
      await loop.reset(async () => ({
        ...snapshot.input,
        profile: {
          systemPrompt: this.getSystemPrompt(),
          ...(snapshot.input.profile?.tools === undefined ? {} : { tools: [...snapshot.input.profile.tools] }),
        },
        messages: seededMessages === undefined ? snapshot.input.messages : [...seededMessages],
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
        const snapshot = this.journal.snapshot();
        this.profileAdapter.restore(snapshot);
        return {
          ...snapshot.input,
          profile: { systemPrompt: this.getSystemPrompt(), tools: baselineTools },
          messages: seededMessages === undefined ? snapshot.input.messages : [...seededMessages],
          nextTurnId: Math.max(snapshot.input.nextTurnId ?? 0, minimumNextTurnId),
          historyRevision,
        };
      });
      this.requesterExecution.recoveries.clear();
      this.syncRequester();
      this.turns.invalidateHistory();
      this.scheduleTaskReconciliation(seededMessages);
      await this.taskReconciliation;
    } finally {
      lease.release();
    }
  }

  close(): Promise<void> {
    if (this.closePromise !== undefined) return this.closePromise;
    this.closing = true;
    const waitForStop = !this.disposing && this.settlementTasks.size > 0 && this.loop.state.status === 'idle';
    this.closePromise = (async () => {
      try {
        if (waitForStop) {
          await this.readyPromise?.catch(() => undefined);
          await this.taskReconciliation;
          await this.settleTrackedTasks();
          await this.loop.waitForIdle();
          await this.turns.drain();
          await this.settleTrackedTasks();
        }
      } finally {
        this.disposing = true;
        const reason = abortError('Agent loop disposed');
        this.prompts.close();
        for (const listener of this.promptWaitListeners) listener();
        this.notifications.close();
        this.turns.close(reason);
        try {
          await this.readyPromise?.catch(() => undefined);
          await this.taskReconciliation;
        } finally {
          this.loop.flushReminders();
          await this.loop.close();
          await this.turns.drain();
          await this.journal.settled();
          await this.wire.flush();
        }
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

  beginPromptAdmission(promptId?: string): PromptAdmission {
    const record: ClientPromptAdmission = promptId === undefined ? {} : { promptId };
    this.clientPromptAdmissions.push(record);
    return {
      get cancellation() {
        return record.cancellation;
      },
      dispose: () => {
        const index = this.clientPromptAdmissions.indexOf(record);
        if (index >= 0) this.clientPromptAdmissions.splice(index, 1);
      },
    };
  }

  quiesceAndClose(options: QuiesceAndCloseOptions = {}): Promise<void> {
    if (this.quiesceClosePromise !== undefined) return this.quiesceClosePromise;
    if (this.closePromise !== undefined) return this.closePromise;
    this.disposing = true;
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
      this.turns.abort(activeTurnId, reason);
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

  override dispose(): void {
    void this.close();
    super.dispose();
  }

  private publishCoreEvent(enriched: LoopEmitted): void {
    if (!this.sessionBus.isAgentActive(this.scopeContext.agentContext)) return;
    this.eventBus.publish(new CoreLoopEvent({ agentId: this.scopeContext.agentId, event: enriched }));
  }

  submit(payload: PromptPayload): Promise<PromptLaunchResult | undefined>;
  submit(input: UserMessage): LoopSubmitResult;
  submit(input: UserMessage | PromptPayload): LoopSubmitResult | Promise<PromptLaunchResult | undefined> {
    if ('input' in input) return this.submitClient(input);
    const queued = !this.canDispatchImmediately();
    const { id, entry } = this.admit(input, queued);
    this.loop.submit(entry);
    return { id, acceptedAs: queued ? 'queue' : 'turn' };
  }

  canDispatchImmediately(): boolean {
    if (this.disposing) return false;
    const state = this.loop.state;
    if (this.released && state.gated) return false;
    if (state.status !== 'idle' || state.resetting || state.hold !== undefined || state.quiescing || state.completionPending) {
      return false;
    }
    if (state.inbox.normal.length > 0 || state.inbox.notify.length > 0) return false;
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

  private async submitClient(payload: PromptPayload): Promise<PromptLaunchResult | undefined> {
    const text = promptMetadataTextFromContentParts(payload.input);
    const rejectIfBusy = payload.rejectIfBusy === true;
    const admission = this.beginPromptAdmission(payload.promptId);
    let id: string;
    let acceptedAs: LoopSubmitResult['acceptedAs'];
    try {
      if (!rejectIfBusy) await this.updatePromptMetadata(text);
      if (rejectIfBusy && !this.canDispatchImmediately()) {
        throw new Error2(ErrorCodes.TURN_AGENT_BUSY, 'another turn is already in progress');
      }
      ({ id, acceptedAs } = this.submit({
        role: 'user',
        content: [...payload.input],
        attributes: { promptId: payload.promptId, origin: { kind: 'user' } },
      }));
    } finally {
      admission.dispose();
    }
    if (admission.cancellation !== undefined) this.cancel({ promptId: id }, admission.cancellation);
    if (rejectIfBusy) {
      await this.updatePromptMetadata(text).catch((error: unknown) => {
        this.logger.warn('failed to update metadata for an accepted prompt', { error });
      });
    }
    if (acceptedAs === 'queue') return undefined;
    return this.launchResult(id);
  }

  async notifyClient(input: LoopNotifyMessage): Promise<SteerResult> {
    this.telemetry.track2('input_steer', { parts: input.content.length });
    await this.updatePromptMetadata(promptMetadataTextFromContentParts(input.content));
    const steerable = this.loop.state.status === 'running';
    const { id, acceptedAs } = steerable ? this.sendNow(input) : this.submit(input);
    const initial = this.promptSnapshot(id)!;
    if (acceptedAs === 'queue') {
      return { prompt_id: id, created_at: initial.createdAt, state: 'queued', steered: false };
    }
    const { snapshot, turn } = await this.waitPrompt(id, 'launched-or-completed');
    if (turn === undefined) {
      if (snapshot.state === 'blocked') {
        return { prompt_id: id, created_at: snapshot.createdAt, state: 'blocked', steered: false };
      }
      if (snapshot.state === 'cancelled') {
        return { prompt_id: id, created_at: snapshot.createdAt, state: 'queued', steered: false };
      }
      throw new Error2(ErrorCodes.INTERNAL, 'Steer failed to launch a turn');
    }
    await turn.ready.catch(() => undefined);
    return {
      turn_id: turn.id,
      prompt_id: id,
      created_at: snapshot.createdAt,
      state: 'running',
      steered: steerable,
    };
  }

  private async updatePromptMetadata(text: string | undefined): Promise<void> {
    if (this.scopeContext.agentId !== MAIN_AGENT_ID) return;
    await applyPromptMetadataUpdate({
      metadata: this.metadata,
      eventService: this.eventService,
      sessionId: this.sessionContext.sessionId,
      clientKind: visibilityClientKind(this.bootstrap.clientKind),
    }, text);
  }

  private async launchResult(id: string): Promise<PromptLaunchResult | undefined> {
    const turn = await this.waitPrompt(id, 'launched');
    if (turn === undefined) return undefined;
    await turn.ready.catch(() => undefined);
    return turn.id === undefined ? undefined : { turn_id: turn.id };
  }

  private admit(input: UserMessage, queued: boolean): { readonly id: string; readonly entry: UserMessage } {
    if (this.disposing) throw abortError('Agent loop disposed');
    const origin = (input.attributes?.origin ?? (input as ContextMessage).origin) as PromptOrigin | undefined;
    const stopHookContinuation = origin?.kind === 'system_trigger' && origin.name === 'stop_hook';
    if (this.closing && !stopHookContinuation) throw abortError('Agent loop disposed');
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
    commit(promptIds);
  }

  promptSnapshot(id: string): PromptSnapshot | undefined {
    return this.prompts.snapshot(id);
  }

  waitPrompt(id: string, mode: 'launched', options?: PromptWaitOptions): Promise<Turn | undefined>;
  waitPrompt(id: string, mode: 'completed' | 'settled', options?: PromptWaitOptions): Promise<PromptCompletion>;
  waitPrompt(id: string, mode: 'launched-or-completed', options?: PromptWaitOptions): Promise<PromptLaunchOutcome>;
  async waitPrompt(
    id: string,
    mode: PromptWaitMode,
    options: PromptWaitOptions = {},
  ): Promise<Turn | PromptCompletion | PromptLaunchOutcome | undefined> {
    if (this.prompts.snapshot(id) === undefined) {
      throw new Error2(ErrorCodes.PROMPT_NOT_FOUND, `prompt ${id} not found`);
    }
    const signal = options.signal;
    const outcome = await new Promise<PromptLaunchOutcome>((resolve, reject) => {
      let active = true;
      const subscriptions: IDisposable[] = [];
      const dispose = (): void => {
        active = false;
        this.promptWaitListeners.delete(check);
        signal?.removeEventListener('abort', onAbort);
        for (const subscription of subscriptions) subscription.dispose();
      };
      const check = (): void => {
        if (!active) return;
        const snapshot = this.prompts.snapshot(id);
        if (snapshot === undefined) return;
        const turn = this.prompts.launchedTurn(id);
        const completed = this.prompts.completion(id) !== undefined;
        const waitsForCompletion = mode === 'completed' || mode === 'settled';
        if (!completed && (waitsForCompletion || turn === undefined)) return;
        dispose();
        resolve(turn === undefined ? { snapshot } : { snapshot, turn });
      };
      const onAbort = (): void => {
        if (!active) return;
        dispose();
        reject(abortError());
      };
      subscriptions.push(
        this.eventBus.subscribe(CoreLoopEvent, (envelope) => {
          const type = envelope.event.type;
          if (type === 'turn.started' || type === 'turn.ended' || type === 'prompt.canceled') check();
        }),
        this.eventBus.subscribe(PromptStarted, (event) => {
          if (event.promptId === id) check();
        }),
        this.eventBus.subscribe(PromptCompleted, (event) => {
          if (event.promptId === id) check();
        }),
        this.eventBus.subscribe(PromptAborted, (event) => {
          if (event.promptId === id) check();
        }),
      );
      if (signal?.aborted) {
        onAbort();
        return;
      }
      signal?.addEventListener('abort', onAbort, { once: true });
      this.promptWaitListeners.add(check);
      check();
    });
    if (mode === 'launched') return outcome.turn;
    if (mode === 'launched-or-completed') return outcome;
    if (mode === 'settled') {
      await this.turns.drain();
      await this.dispatcher.flush();
      await this.wire.flush();
      if (signal?.aborted) throw abortError();
    }
    return this.prompts.completion(id)!;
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
    const id = note.message?.id ?? newMessageId();
    const entry = createUserMessage(machineUserMessage(note.message).content, {
      promptId: id,
      origin: note.message?.origin,
      bypassMaxSteps: note.bypassMaxSteps === true,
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
    return this.turns.snapshot(loop, queue, notificationCount, paused, this.hasPendingRequests());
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

  private async turnStarting(event: TurnStartingEvent, signal: AbortSignal) {
    const pending = this.prompts.prepareTurn(event);
    if (pending === undefined) return undefined;
    const promptMessage: ContextMessage = {
      role: 'user',
      content: [...pending.entry.content],
      id: pending.entry.attributes?.promptId,
      origin: pending.entry.attributes?.origin as PromptOrigin | undefined,
    };
    const ctx: PromptSubmitContext = { promptMessage, isSteer: false, hookParts: [], signal, block: false };
    try {
      await this.hooks.onBeforeSubmitPrompt.run(ctx);
      if (ctx.block) return { type: 'blocked' as const, cause: { by: 'prompt', reason: 'blocked' } };
      await this.materializeDaemonRefs(promptMessage, signal);
      pending.message = {
        ...pending.entry,
        content: [
          ...ctx.hookParts,
          ...gateImageFormatParts(promptMessage.content, this.getModelProviderType()),
        ],
      };
      return undefined;
    } catch (error) {
      if (signal.aborted) return { type: 'blocked' as const, cause: { by: 'prompt', reason: 'aborted', message: toErrorMessage(error) } };
      return { type: 'blocked' as const, cause: { by: 'prompt', reason: 'gate_failed', message: toErrorMessage(error) } };
    }
  }

  private async messageAppending(event: MessageAppendingEvent, signal: AbortSignal) {
    if (event.item.kind === 'normal') {
      const pending = this.prompts.pending(event.turnId);
      if (pending !== undefined) return { message: { ...event.item.message, content: pending.message.content } };
      return undefined;
    }
    if (event.item.kind === 'notify') {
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
      if (this.cancelSettlementTasks(cancellation)) return true;
      for (const barrier of this.suspensionBarriers) {
        if (barrier.cancel(undefined, cancellation)) return true;
      }
      const admission = this.clientPromptAdmissions.find((candidate) => candidate.cancellation === undefined);
      if (admission === undefined) return false;
      admission.cancellation = cancellation;
      return true;
    }
    const { promptId } = target;
    if (this.prompts.isActive(promptId)) return this.cancelActiveTurn(undefined, cancellation, options);
    for (const barrier of this.suspensionBarriers) {
      if (barrier.ownsPrompt(promptId)) return barrier.cancel(promptId, cancellation);
    }
    const promptSnapshot = this.promptSnapshot(promptId);
    if (promptSnapshot === undefined) {
      const admission = this.clientPromptAdmissions.find((candidate) => candidate.promptId === promptId);
      if (admission !== undefined) {
        admission.cancellation ??= cancellation;
        return true;
      }
    }
    if (
      promptSnapshot === undefined ||
      promptSnapshot.state === 'completed' ||
      promptSnapshot.state === 'failed' ||
      promptSnapshot.state === 'cancelled' ||
      promptSnapshot.state === 'blocked'
    ) {
      throw new Error2(ErrorCodes.PROMPT_NOT_FOUND, `prompt ${promptId} not found`);
    }
    const ack = this.loop.cancel(promptId, { includeStarting: true });
    if (ack?.canceled === true) return true;
    throw new Error2(ErrorCodes.PROMPT_NOT_FOUND, `prompt ${promptId} not found`);
  }

  private promptAwaitingItsTurn(): string | undefined {
    const state = this.loop.state;
    const turnId = state.turn?.id;
    if (turnId !== undefined) return this.prompts.pending(turnId)?.entry.attributes?.promptId;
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

  suppressTaskNotifications(taskIds: readonly string[]): void {
    for (const taskId of taskIds) {
      this.suppressedTaskNotifications.add(taskId);
      this.dropTaskNotification(taskId);
    }
  }

  registerToolBatchStarting(hook: LoopHooks['tool.batch-starting']): IDisposable {
    const id = randomUUID();
    this.loopHooks.addLoopHook({ point: 'tool.batch-starting', hook, id });
    return toDisposable(() => {
      this.loopHooks.remove(id);
    });
  }

  private cancelActiveTurn(turnId: number | undefined, cancellation: unknown, options?: LoopCancelOptions): boolean {
    const loop = this.loop;
    const activeTurnId = loop.state.turn?.id;
    if (activeTurnId === undefined || (turnId !== undefined && activeTurnId !== turnId)) return false;
    const ending = this.snapshot().turn?.ending === true;
    if (!ending) {
      void this.dispatcher.dispatch(new TurnCancel({
        agentId: this.scopeContext.agentId,
        turnId: activeTurnId,
        target: 'active',
        reason: isUserCancellation(cancellation) ? 'user_cancelled' : 'aborted',
      }));
    }
    this.turns.abort(activeTurnId, cancellation);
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
      continue: options?.continue ?? (!isUserCancellation(cancellation) || hasUserContinuation),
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

  trackSettlement(task: Promise<void>, cancel?: (reason?: unknown) => void): void {
    this.settlementTasks.set(task, cancel);
    const cleanup = (): void => {
      this.settlementTasks.delete(task);
    };
    void task.then(cleanup, cleanup);
  }

  private cancelSettlementTasks(reason?: unknown): boolean {
    if (this.settlementTasks.size === 0) return false;
    const cancels = [...this.settlementTasks.values()];
    this.settlementTasks.clear();
    for (const cancel of cancels) cancel?.(reason);
    return true;
  }

  private async settleTrackedTasks(): Promise<void> {
    while (this.settlementTasks.size > 0) await Promise.all(this.settlementTasks.keys());
  }

  async settled(): Promise<TurnResult | undefined> {
    await this.readyPromise;
    for (;;) {
      await this.taskReconciliation;
      await this.loop.waitForIdle();
      const barriers = [...this.suspensionBarriers];
      if (barriers.some((barrier) => barrier.hasPendingWork())) {
        await Promise.all(barriers.map((barrier) => barrier.settled()));
        await this.loop.waitForIdle();
      }
      await this.turns.drain();
      if (this.settlementTasks.size === 0 && ![...this.suspensionBarriers].some((barrier) => barrier.hasPendingWork())) {
        break;
      }
      await this.settleTrackedTasks();
    }
    await this.dispatcher.flush();
    await this.wire.flush();
    return this.turns.lastResult;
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
    const previous = this.turns.lastResult;
    this.loop.continue({ force: true });
    await this.settled();
    const result = this.turns.lastResult;
    return result === previous ? undefined : result;
  }

  registerLoopErrorHandler(handler: LoopErrorHandler, options: LoopErrorHandlerRegistrationOptions = {}): IDisposable {
    if (options.before !== undefined && options.after !== undefined) {
      throw new BugIndicatingError('Loop error handler registration cannot specify both before and after');
    }
    this.deleteErrorHandler(handler.id);
    const target = options.before ?? options.after;
    if (target === undefined) {
      this.errorHandlers.push(handler);
    } else {
      const targetIndex = this.errorHandlers.findIndex((entry) => entry.id === target);
      if (targetIndex < 0) throw new BugIndicatingError(`Loop error handler target "${target}" is not registered`);
      const insertAt = options.before !== undefined ? targetIndex : targetIndex + 1;
      this.errorHandlers.splice(insertAt, 0, handler);
    }
    return toDisposable(() => {
      this.deleteErrorHandler(handler.id);
    });
  }

  private deleteErrorHandler(id: string): boolean {
    const index = this.errorHandlers.findIndex((entry) => entry.id === id);
    if (index < 0) return false;
    this.errorHandlers.splice(index, 1);
    return true;
  }
}

function machineUserMessage(message: ContextMessage | undefined): UserMessage {
  if (message === undefined) return EMPTY_LOOP_PROMPT;
  return { role: 'user', content: [...message.content] };
}
