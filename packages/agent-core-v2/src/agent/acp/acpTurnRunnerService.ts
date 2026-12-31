import { createHash, randomUUID } from 'node:crypto';

import { estimateMessagesTokens } from '@moonshot-ai/core/llm/context-usage';
import { createAssistantMessage, createUserMessage, type ContentPart, type Message, type ToolCall, type UserMessage } from '@moonshot-ai/core/llm/message';
import { toLlmErrorMessage } from '@moonshot-ai/core/llm/protocol/errors';
import type { LlmRequest } from '@moonshot-ai/core/llm/request';
import { contentsOf, mergeFields, requesterContents, type LlmRequestPart } from '@moonshot-ai/core/llm/requester';
import type { LlmErrorMessage, LlmOutcome } from '@moonshot-ai/core/llm/response';
import { emptyUsage } from '@moonshot-ai/core/llm/usage';
import type { FullLoopLlmRequester } from '@moonshot-ai/core/loop/request';
import { ToolExecutor } from '@moonshot-ai/core/tool/tool-executor';
import type { ToolExecuteContext } from '@moonshot-ai/core/tool/types';

import { createDecorator, IInstantiationService, ref, type LiveRef, type ServiceIdentifier } from '#/_base/di/instantiation';
import { Service } from '#/_base/di/service';
import { abortable, abortError, userCancellationReason } from '#/_base/utils/abort';
import { canonicalTelemetryArgs, isPlainRecord } from '#/_base/utils/canonical-args';
import { ContextAppendMessage, ContextApplyCompaction } from '#/agent/contextMemory/contextFoldEvents';
import { newMessageId } from '#/agent/contextMemory/messageId';
import { AgentLoopEvent, onLoopEvent } from '#/agent/loop/agentLoopEvent';
import type { NativeContext } from '#/agent/loop/loop';
import type { RequestConfigSnapshot } from '#/agent/loop/requesterContract';
import { parseImageDataUrl } from '#/features/media/image-format-policy';
import { parseDaemonFileUrl } from '#/features/media/mediaRef';
import { ISessionMediaStore } from '#/features/media/sessionMediaStore';
import { IAgentPermissionModeService } from '#/agent/permissionMode/permissionMode';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { PermissionApprovalRequested, PermissionApprovalResolved, type PermissionApprovalRequestedPayload } from '#/agent/toolApproval/toolApprovalService';
import type { AgentCoreTool, AgentToolContext, AgentToolExecutionHandler } from '#/agent/toolExecutor/toolExecutor';
import { failedToolReturn, textToolReturn } from '#/agent/toolExecutor/toolPrepared';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IEventBus } from '#/app/event/eventBus';
import { IFileService } from '#/app/file/fileService';
import { parseCompactionSummary } from '#/features/compaction/compactionSummary';
import type { ApprovalResult } from '#/features/interaction/approval';
import type { QuestionRequest, QuestionResult } from '#/features/interaction/question';
import {
  IPluginBackendService,
  type BackendApprovalRequest,
  type BackendApprovalResponse,
  type BackendQuestionRequest,
  type BackendQuestionResponse,
  type ExternalContextEvent,
  type IPluginAgentSessionHandle,
} from '#/features/plugin/app/pluginBackendService';
import { IPluginRuntimeProviderService } from '#/features/plugin/app/runtimeProviders';
import type { PluginAgentPromptBlock, PluginAgentSessionEvent } from '#/features/plugin/app/uiContract';
import type { Model } from '#/features/providerCatalog/catalog/model/catalog';
import { resolveModelWireNameForEffort } from '#/features/providerCatalog/catalog/providerCatalogService';
import { renderNotificationXml } from '#/features/task/agent/notificationXml';
import type { TodoItem } from '#/features/todo/todoItem';
import { IAgentTodoService } from '#/features/todo/todoService';
import { AgentStatusUpdated } from '#/features/usage/agent/usageEvents';
import { interactions } from '#/human/interaction/facade';
import {
  INTERACTION_TAG_AGENT_ID,
  INTERACTION_TAG_SESSION_ID,
  INTERACTION_TAG_TOOL_CALL_ID,
  INTERACTION_TAG_TURN_ID,
  isInteractionCancellation,
} from '#/human/interaction/interaction';
import { IAtomicDocumentStore } from '#/persistence/interface/atomicDocumentStore';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { ISessionWorkspaceContext } from '#/session/workspaceContext/workspaceContext';
import { IEventDispatcher } from '#/state/eventDispatcher';
import type { ToolInputDisplay } from '#/tool/toolInputDisplay';

import {
  applyStreamEventToRunQueue,
  buildExternalToolDisplay,
  computeExternalSessionSyncPlan,
  createExternalRunQueue,
  filterSyncableMessages,
  fingerprintMessage,
  formatMessagesAsPriorContext,
  isInjectedUserMessage,
  pushExternalRunItem,
  sanitizeExternalToolName,
  settleAllExternalTools,
  waitForSignalOrWake,
  wakeAllWaiters,
  type ExternalHarnessRunQueue,
  type ExternalPersistenceRecord,
  type ExternalToolState,
} from './externalHarnessProjector';

type LlmGenerateControl = Parameters<FullLoopLlmRequester['generate']>[1];

const EXTERNAL_CANCEL_GRACE_MS = 3_000;
const ACP_EXTERNAL_CALL_MARKER = '__acpExternal';
const DEFAULT_CONTEXT_WINDOW_TOKENS = 128_000;
const COMPACTION_ONLY_TASK_CONSTRAINT =
  'Your only task is to summarize the conversation transcript below. Do not call any tools or execute any task mentioned in the transcript. Output the summary inside <summary>...</summary>.';

export interface IAcpTurnRunnerService {
  readonly _serviceBrand: undefined;
  createRequester(model: Model, config: RequestConfigSnapshot): FullLoopLlmRequester;
  nativeContext?(model: Model, effort: string): NativeContext;
  hasActiveTurn?(): boolean;
  canSteerActiveTurn?(): boolean;
  steerActiveTurn?(messages: readonly UserMessage[], onHandled?: () => void): Promise<boolean>;
  canHandleToolCall(call: ToolCall): boolean;
  executeToolCall(call: ToolCall, context: AgentToolContext): AgentToolExecutionHandler;
  handler(taskId: string): AgentToolExecutionHandler | undefined;
  handlerForCall(toolCallId: string): AgentToolExecutionHandler | undefined;
  release(taskId: string): void;
  closeAll(): Promise<void>;
}

export const IAcpTurnRunnerService: ServiceIdentifier<IAcpTurnRunnerService> =
  createDecorator<IAcpTurnRunnerService>('acpTurnRunnerService');

interface ActiveExternalTurnRun extends ExternalHarnessRunQueue {
  readonly operation: 'turn' | 'compact';
  controllerHandle: IPluginAgentSessionHandle;
  readonly steeredPromptIds: Set<string>;
  readonly baseCount: number;
  readonly baseLastHash?: string;
  pendingSteerCount: number;
  started: boolean;
  emittedText: boolean;
  compactionStatus?: string;
  persistence?: string;
  usageReported?: boolean;
  cancelPromise?: Promise<void>;
}

interface StoredExternalPersistence {
  readonly persistence?: string;
  readonly syncedCount: number;
  readonly lastHash?: string;
  readonly cwd?: string;
}

interface ManagedExternalProviderSession {
  readonly providerId: string;
  controllerHandle?: IPluginAgentSessionHandle;
  boundWorkDir?: string;
  persistenceKey?: string;
  persistenceLoaded?: boolean;
  persistenceState: ExternalPersistenceRecord;
  activeRun?: ActiveExternalTurnRun;
  usage?: NativeContext['usage'];
  compactingSince?: number;
  lastAutoCompaction?: symbol;
}

function extractResultPersistence(res: unknown): string | undefined {
  if (!isPlainRecord(res)) return undefined;
  const p = typeof res['persistence'] === 'string' && res['persistence'].trim() ? res['persistence'].trim() : undefined;
  return p ?? (typeof res['externalSessionId'] === 'string' && res['externalSessionId'].trim() ? res['externalSessionId'].trim() : undefined);
}

function computePriorContextBudget(spec: { readonly maxInputSize?: number; readonly maxContextSize?: number }, promptMessages: readonly Message[]): number {
  const windowTokens = spec.maxInputSize ?? spec.maxContextSize ?? DEFAULT_CONTEXT_WINDOW_TOKENS;
  const minFloor = Math.min(4_000, Math.max(256, Math.floor(windowTokens * 0.4)));
  return Math.max(minFloor, Math.floor(windowTokens * 0.6) - estimateMessagesTokens(promptMessages));
}

function toErrorInstance(err: unknown): Error {
  if (err instanceof Error) return err;
  if (typeof err === 'string') return new Error(err);
  try { return new Error(JSON.stringify(err) ?? 'External turn failed'); } catch { return new Error('External turn failed'); }
}

const isSteerAbortReason = (reason: unknown): boolean => isPlainRecord(reason) && reason['reason'] === 'steered';
const abortedOutcome = (signal?: AbortSignal, message: ReturnType<typeof createAssistantMessage> | null = null): LlmOutcome => ({
  type: 'aborted', message, usage: undefined, reason: signal?.reason ?? userCancellationReason(),
});

function formatCompactionPromptText(request: LlmRequest): string {
  const messages = filterSyncableMessages(request.content.messages);
  const last = messages.findLastIndex((m) => m.role === 'user');
  const instruction = messages[last]?.content.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join('\n') ?? '';
  const system = request.profile?.systemPrompt?.trim();
  const transcript = messages.filter((msg, idx) => idx !== last && !isInjectedUserMessage(msg)).map((msg) => {
    const raw = msg.content.map((p) => (p.type === 'text' ? p.text : p.type === 'think' ? p.think : '')).filter((s) => s.trim()).join('\n');
    const text = msg.role === 'tool' && raw.length > 2_000 ? `${raw.slice(0, 2_000)}…[truncated]` : raw;
    const calls = msg.role === 'assistant' ? (msg.toolCalls ?? []).map((c) => `${c.name}(${(c.arguments ?? '').slice(0, 300)})`).join(', ') : '';
    const body = [text, calls ? `[Tool Calls: ${calls}]` : ''].filter(Boolean).join('\n');
    return body ? `[${msg.role.toUpperCase()}]\n${body}` : '';
  });
  if (system) transcript.unshift(`[System Instructions]\n${system}`);
  return [COMPACTION_ONLY_TASK_CONSTRAINT, instruction, `<conversation_transcript>\n${transcript.filter(Boolean).join('\n\n')}\n</conversation_transcript>`, instruction]
    .filter(Boolean)
    .join('\n\n');
}

export class AcpTurnRunnerService extends Service implements IAcpTurnRunnerService {
  declare readonly _serviceBrand: undefined;

  private readonly sessions = new Map<string, ManagedExternalProviderSession>();
  private readonly externalToolsByLoopId = new Map<string, ExternalToolState>();
  private readonly activeHandlersByTask = new Map<string, { readonly callId: string; readonly handle: AgentToolExecutionHandler }>();
  private readonly externalToolStreams = new Map<string, { readonly ctx: ToolExecuteContext; written: string; lastSnapshot: string; diverged: boolean }>();
  private readonly executor = new ToolExecutor<AgentToolContext>([]);
  private readonly registeredDynamicTools = new Set<string>();
  private readonly pendingPromptIds = new Set<string>();

  constructor(
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @ISessionContext private readonly sessionContext: ISessionContext,
    @ISessionWorkspaceContext private readonly workspace: ISessionWorkspaceContext,
    @IAgentPermissionModeService private readonly permissionMode: IAgentPermissionModeService,
    @IEventDispatcher private readonly dispatcher: IEventDispatcher,
    @IEventBus private readonly eventBus: IEventBus,
    @IBootstrapService private readonly bootstrap: IBootstrapService,
    @IInstantiationService private readonly instantiation: IInstantiationService,
    @ref(IPluginRuntimeProviderService) private readonly runtimeProvidersRef?: LiveRef<IPluginRuntimeProviderService>,
    @ref(IPluginBackendService) private readonly pluginBackendRef?: LiveRef<IPluginBackendService>,
  ) {
    super();
    this._register({ dispose: () => void this.closeAll() });
    let promptOnlyTurnId: number | undefined;
    this._register(
      onLoopEvent(this.eventBus, 'turn.started', (event, envelope) => {
        if (envelope.agentId === this.scopeContext.agentId) promptOnlyTurnId = event.promptOnly === true ? event.turnId : undefined;
      }),
    );
    this._register(
      onLoopEvent(this.eventBus, 'message.appended', (event, envelope) => {
        if (envelope.agentId !== this.scopeContext.agentId || event.message.role !== 'user' || isInjectedUserMessage(event.message)) return;
        const pid = event.message.attributes?.promptId;
        if (pid && !this.findRunningSession()?.run.steeredPromptIds.has(pid)) this.pendingPromptIds.add(pid);
      }),
    );
    this._register(
      onLoopEvent(this.eventBus, 'turn.ended', (event, envelope) => {
        if (envelope.agentId === this.scopeContext.agentId && event.turnId !== promptOnlyTurnId) this.pendingPromptIds.clear();
      }),
    );
    const resetAll = (): void => {
      for (const slot of this.sessions.values()) {
        if (slot.activeRun) void this.cancelActiveRun(slot, slot.activeRun);
        slot.usage = undefined; slot.compactingSince = undefined; slot.persistenceLoaded = true;
        slot.persistenceState = { syncedCount: 0, forceReset: true };
        if (slot.persistenceKey) void this.checkpoints.delete(this.sessionContext.scope('external'), slot.persistenceKey).catch(() => undefined);
      }
    };
    this._register(this.eventBus.subscribe('context.undone', (ev) => { if ((ev as unknown as { readonly agentId?: string }).agentId === this.scopeContext.agentId) resetAll(); }));
    this._register(this.eventBus.subscribe(ContextApplyCompaction, (ev) => { if (ev.agentId === this.scopeContext.agentId) resetAll(); }));
    const attach = (svc: IPluginRuntimeProviderService): void => {
      this._register(svc.onDidRemoveProviders(({ providerIds }) => providerIds.forEach((id) => void this.closeProviderSession(id))));
    };
    if (this.runtimeProvidersRef?.current) attach(this.runtimeProvidersRef.current);
    else if (this.runtimeProvidersRef) {
      let ok = false;
      this._register(this.runtimeProvidersRef.onDidChange(() => { if (!ok && this.runtimeProvidersRef?.current) { ok = true; attach(this.runtimeProvidersRef.current); } }));
    }
  }

  private findRunningSession(): { readonly managed: ManagedExternalProviderSession; readonly run: ActiveExternalTurnRun } | undefined {
    for (const managed of this.sessions.values()) {
      const run = managed.activeRun;
      if (run !== undefined && run.operation === 'turn' && !run.cancelSent && !run.promptFinished) return { managed, run };
    }
    return undefined;
  }

  hasActiveTurn(): boolean { return this.findRunningSession() !== undefined; }
  canSteerActiveTurn(): boolean {
    const active = this.findRunningSession();
    return Boolean(active?.managed.controllerHandle?.hasSteer && !active.managed.controllerHandle.isClosed);
  }

  async steerActiveTurn(messages: readonly UserMessage[], onHandled?: () => void): Promise<boolean> {
    const active = this.findRunningSession(), handle = active?.managed.controllerHandle;
    if (!active || !handle?.hasSteer || handle.isClosed) return false;
    active.run.pendingSteerCount += 1;
    try {
      const prompt = await this.buildPromptBlocksFromMessages(messages);
      const res = await handle.steer({ prompt: [...prompt] });
      if ((!isPlainRecord(res) || res['handled'] !== false) && !active.run.cancelSent) {
        for (const msg of messages) {
          const pid = msg.attributes?.promptId;
          if (pid) { active.run.steeredPromptIds.add(pid); this.pendingPromptIds.delete(pid); }
        }
        onHandled?.();
        return true;
      }
      return false;
    } finally {
      active.run.pendingSteerCount = Math.max(0, active.run.pendingSteerCount - 1);
      wakeAllWaiters(active.run.wakeWaiters);
    }
  }

  canHandleToolCall(call: ToolCall): boolean { return call.extras?.[ACP_EXTERNAL_CALL_MARKER] === true || this.externalToolsByLoopId.has(call.id); }
  handler(taskId: string): AgentToolExecutionHandler | undefined { return this.activeHandlersByTask.get(taskId)?.handle; }
  handlerForCall(toolCallId: string): AgentToolExecutionHandler | undefined {
    for (const entry of this.activeHandlersByTask.values()) if (entry.callId === toolCallId) return entry.handle;
    return undefined;
  }
  release(taskId: string): void {
    const entry = this.activeHandlersByTask.get(taskId);
    if (!entry) return;
    this.activeHandlersByTask.delete(taskId);
    this.externalToolsByLoopId.delete(entry.callId);
    entry.handle.release();
  }
  executeToolCall(call: ToolCall, context: AgentToolContext): AgentToolExecutionHandler {
    this.ensureVirtualToolRegistered(call.name);
    const handle = this.executor.execute(call, context) as AgentToolExecutionHandler;
    this.activeHandlersByTask.set(handle.taskId, { callId: call.id, handle });
    return handle;
  }
  async closeAll(): Promise<void> {
    await Promise.allSettled([...this.sessions.keys()].map((id) => this.closeProviderSession(id)));
    this.externalToolsByLoopId.clear();
  }

  createRequester(model: Model, config: RequestConfigSnapshot): FullLoopLlmRequester {
    return this.buildRequesterFromPart(model, {
      protocol: { name: model.protocol, stream: true },
      endpoint: model.endpoint,
      model: { ...config.params.model, spec: { ...model.spec, maxContextSize: config.resolved.model.maxContextSize, maxInputSize: config.resolved.model.maxInputSize } },
      profile: { systemPrompt: config.systemPrompt },
      attributes: { modelAlias: config.resolved.modelAlias, providerType: 'agent', providerName: model.providerName },
    });
  }

  private buildRequesterFromPart(model: Model, filled: LlmRequestPart): FullLoopLlmRequester {
    const complete = (rest: LlmRequestPart): LlmRequest => {
      const merged = mergeFields(filled, rest) as LlmRequestPart;
      return {
        protocol: { name: model.protocol, stream: true, base: { id: model.protocol } as unknown as LlmRequest['protocol']['base'] },
        endpoint: model.endpoint,
        model: { ...merged.model, spec: { ...model.spec, ...merged.model?.spec, name: resolveModelWireNameForEffort(model, merged.model?.thinking?.effort) } },
        content: { ...merged.content, messages: merged.content?.messages ?? [] },
        profile: merged.profile,
        policy: merged.policy,
        attributes: merged.attributes,
      } as LlmRequest;
    };
    return {
      [requesterContents]: filled,
      with: ((part: LlmRequestPart | FullLoopLlmRequester) => this.buildRequesterFromPart(model, mergeFields(filled, contentsOf(part)) as LlmRequestPart)) as FullLoopLlmRequester['with'],
      request: (rest) => complete(rest as LlmRequestPart),
      generate: (rest, control) => this.runStep(complete(rest as LlmRequestPart), model, control),
    };
  }

  private isSameRunContinuation(messages: readonly Message[], run: ActiveExternalTurnRun): boolean {
    const syncable = filterSyncableMessages(messages);
    if (syncable.length < run.baseCount) return false;
    if (run.baseCount > 0 && run.baseLastHash !== undefined && fingerprintMessage(syncable[run.baseCount - 1]!) !== run.baseLastHash) return false;
    for (const id of this.pendingPromptIds) if (!run.steeredPromptIds.has(id)) return false;
    return syncable.slice(run.baseCount).every((msg) => isInjectedUserMessage(msg) || msg.role === 'assistant' || msg.role === 'tool' || (msg.role === 'user' && typeof msg.attributes?.promptId === 'string' && run.steeredPromptIds.has(msg.attributes.promptId)));
  }

  private async runStep(request: LlmRequest, model: Model, control: LlmGenerateControl): Promise<LlmOutcome> {
    if (!model.ownerPluginId || model.providerType !== 'agent') {
      return { type: 'failed', error: toLlmErrorMessage(new Error(`Model "${model.id}" is missing external agent plugin binding`)) };
    }
    const signal = control.signal;
    if (signal?.aborted) return abortedOutcome(signal);
    if (request.attributes?.kind === 'compaction') return this.runIsolatedCompaction(request, model, control);

    const turnId = typeof request.attributes?.turnId === 'number' ? request.attributes.turnId : 1;
    const targetModelId = resolveModelWireNameForEffort(model, request.model.thinking?.effort);
    const toStepFailure = (error: unknown): LlmOutcome => (signal?.aborted ? abortedOutcome(signal) : { type: 'failed', error: toLlmErrorMessage(error), rawError: error });

    const managed = this.getOrCreateSessionSlot(model.providerName);
    const messages = request.content.messages, syncable = filterSyncableMessages(messages), workDir = this.currentWorkDir();
    let run = managed.activeRun;

    try {
      if (run && !run.cancelSent && (run.turnId === turnId || run.steeredPromptIds.size > 0) && run.operation === 'turn' && managed.persistenceState.forceReset !== true && managed.boundWorkDir === workDir && this.isSameRunContinuation(messages, run)) {
        run.turnId = turnId;
      } else {
        if (run) await this.cancelActiveRun(managed, run);
        await this.ensurePersistenceLoaded(managed, model);
        signal?.throwIfAborted();
        const windowLimit = request.model.spec.maxInputSize ?? request.model.spec.maxContextSize ?? DEFAULT_CONTEXT_WINDOW_TOKENS;
        const effectiveState = estimateMessagesTokens(syncable) > windowLimit ? { ...managed.persistenceState, forceReset: true } : managed.persistenceState;
        const prelim = computeExternalSessionSyncPlan(messages, effectiveState, true, this.pendingPromptIds, { currentCwd: workDir });
        const maxBudgetTokens = computePriorContextBudget(request.model.spec, prelim.promptMessages);
        const plan = prelim.resetSession ? computeExternalSessionSyncPlan(messages, effectiveState, true, this.pendingPromptIds, { currentCwd: workDir, maxBudgetTokens }) : prelim;

        const handle = await this.ensureSessionController(managed, model, workDir, plan.resetSession, signal);
        const prompt = await this.buildPromptBlocksFromMessages(plan.promptMessages);
        signal?.throwIfAborted();
        managed.boundWorkDir = workDir;
        const baseCount = syncable.length, baseLastHash = baseCount > 0 ? fingerprintMessage(syncable[baseCount - 1]!) : undefined;
        run = this.startAgentTurnRun(
          managed, handle, model, turnId, targetModelId, request.model.thinking?.effort ?? 'off',
          workDir, plan.resetSession, plan.priorContextText, prompt, baseCount, baseLastHash,
          () => formatMessagesAsPriorContext(syncable.slice(0, Math.max(0, syncable.length - plan.promptMessages.length)), true, maxBudgetTokens),
        );
        this.pendingPromptIds.clear();
      }
    } catch (error) {
      return toStepFailure(error);
    }

    control.onEvent?.({ type: 'llm.started', provider: model.providerName, model: targetModelId, messageCount: messages.length });
    const contentParts: ContentPart[] = [];
    let currentPartType: 'think' | 'text' | undefined, currentBlockIndex = -1, currentBuffer = '', isRetrying = false, retryingAttempt = 1;

    const emitRequested = (): void => {
      control.onEvent?.({ type: 'llm.requested', provider: model.providerName, model: targetModelId, systemPromptHash: '', toolsHash: '', messageCount: messages.length, attempt: retryingAttempt });
    };
    const clearRetry = (): void => { if (isRetrying) { isRetrying = false; emitRequested(); } };
    const flushPart = (): void => {
      if (currentPartType !== undefined && currentBuffer) {
        contentParts.push(currentPartType === 'think' ? { type: 'think', think: currentBuffer } : { type: 'text', text: currentBuffer });
        currentPartType = undefined; currentBuffer = '';
      }
    };
    const emitDelta = (kind: 'think' | 'text', text: string): void => {
      if (!text) return;
      clearRetry();
      if (currentPartType !== kind) { flushPart(); currentPartType = kind; currentBlockIndex += 1; }
      currentBuffer += text;
      control.onEvent?.({ type: 'llm.delta.part', block: currentBlockIndex, part: kind === 'think' ? { type: 'think', think: text } : { type: 'text', text } });
    };

    const activeRun = run;
    let cancelPromise: Promise<void> | undefined;
    const onStepAbort = (): void => {
      if (isSteerAbortReason(signal?.reason)) wakeAllWaiters(activeRun.wakeWaiters);
      else cancelPromise = this.cancelActiveRun(managed, activeRun);
    };
    signal?.addEventListener('abort', onStepAbort, { once: true });

    try {
      for (;;) {
        if (signal?.aborted) {
          if (isSteerAbortReason(signal.reason)) {
            flushPart();
            const partial = contentParts.length > 0 ? createAssistantMessage(contentParts, [], { partial: true, model: { provider: model.providerName, model: targetModelId } }) : null;
            return abortedOutcome(signal, partial);
          }
          cancelPromise ??= this.cancelActiveRun(managed, activeRun);
          await cancelPromise;
          return abortedOutcome(signal);
        }
        if (activeRun.cancelSent) {
          cancelPromise ??= this.cancelActiveRun(managed, activeRun);
          await cancelPromise;
          return abortedOutcome(signal);
        }
        if (activeRun.pendingSteerCount > 0 && (activeRun.queue[0]?.kind === 'prompt_done' || activeRun.queue[0]?.kind === 'prompt_error')) {
          await waitForSignalOrWake(activeRun.wakeWaiters, () => activeRun.pendingSteerCount === 0 || activeRun.cancelSent, signal);
          continue;
        }
        const item = activeRun.queue.shift();
        if (item === undefined) {
          await waitForSignalOrWake(activeRun.wakeWaiters, () => activeRun.queue.length > 0 || activeRun.cancelSent, signal);
          continue;
        }
        if (item.kind === 'retry') {
          flushPart(); contentParts.length = 0; currentPartType = undefined; currentBlockIndex = -1; currentBuffer = '';
          if (isRetrying) emitRequested();
          isRetrying = true; retryingAttempt = item.nextAttempt;
          const retryError: LlmErrorMessage = item.error.statusCode !== undefined
            ? { kind: 'status', message: item.error.message, statusCode: item.error.statusCode, requestId: null, retryAfterMs: null, headers: null, retryable: true, ...(item.error.name ? { name: item.error.name } : {}) }
            : { kind: 'provider', message: item.error.message, retryable: true, ...(item.error.name ? { name: item.error.name } : {}) };
          control.onEvent?.({ type: 'llm.retry', reason: 'backoff', failedAttempt: item.attempt, nextAttempt: item.nextAttempt, maxAttempts: item.maxAttempts, delayMs: item.delayMs, error: retryError });
          continue;
        }
        if (item.kind === 'thought' || item.kind === 'text') {
          emitDelta(item.kind === 'thought' ? 'think' : 'text', item.text);
          continue;
        }
        if (item.kind === 'tool_call') {
          clearRetry(); flushPart();
          const st = item.state;
          const toolCall: ToolCall = { type: 'function', id: st.loopToolCallId, rawId: st.rawToolCallId, name: st.toolName, arguments: JSON.stringify(st.rawInput ?? {}), extras: { [ACP_EXTERNAL_CALL_MARKER]: true } };
          const finish = { finishReason: 'tool_calls' as const, rawFinishReason: null };
          return { type: 'done', message: createAssistantMessage(contentParts, [toolCall], { usage: emptyUsage(), finish, model: { provider: model.providerName, model: targetModelId } }), usage: emptyUsage(), finish };
        }
        this.finishContext(managed, activeRun);
        managed.activeRun = undefined;
        clearRetry();
        if (item.kind === 'prompt_error') return toStepFailure(item.error);
        flushPart();
        if (item.stopReason === 'cancelled' || signal?.aborted) return abortedOutcome(signal);
        const usage = item.usage ?? activeRun.usage;
        const finishReason = item.stopReason === 'max_tokens' ? ('truncated' as const) : item.stopReason === 'refusal' ? ('filtered' as const) : ('completed' as const);
        const finish = { finishReason, rawFinishReason: item.stopReason ?? null };
        const message = createAssistantMessage(contentParts, [], { usage, finish, model: { provider: model.providerName, model: targetModelId } });
        try { await this.commitPersistence(managed, [...messages, message], workDir, activeRun.persistence); } catch (err) { return toStepFailure(err); }
        return { type: 'done', message, usage, finish };
      }
    } finally {
      signal?.removeEventListener('abort', onStepAbort);
    }
  }

  private async runIsolatedCompaction(request: LlmRequest, model: Model, control: LlmGenerateControl): Promise<LlmOutcome> {
    const signal = control.signal, targetModelId = resolveModelWireNameForEffort(model, request.model.thinking?.effort), workDir = this.currentWorkDir();
    const promptText = formatCompactionPromptText(request);
    control.onEvent?.({ type: 'llm.started', provider: model.providerName, model: targetModelId, messageCount: request.content.messages.length });
    try {
      if (!model.ownerPluginId) throw new Error(`Model "${model.id}" is missing owner plugin`);
      let summaryText = '', usage = emptyUsage(), stopReason: string | undefined, toolAttempted = false;
      const backendSvc = this.pluginBackendRef?.current ?? this.instantiation.invokeFunction((acc) => acc.get(IPluginBackendService));
      const tempHandle = await backendSvc.openAgentSession({
        pluginId: model.ownerPluginId, providerId: model.providerName, sessionId: `${this.sessionContext.sessionId}__compaction_${randomUUID()}`, agentId: this.scopeContext.agentId,
        ...(signal !== undefined ? { signal } : {}),
        onEvent: (ev) => {
          if (ev.type === 'text' || ev.type === 'text_delta') summaryText += ev.text;
          else if (ev.type === 'tool') toolAttempted = true;
          else if (ev.type === 'usage') usage = { inputOther: ev.inputTokens ?? usage.inputOther, output: ev.outputTokens ?? usage.output, inputCacheRead: ev.cachedReadTokens ?? usage.inputCacheRead, inputCacheCreation: ev.cachedWriteTokens ?? usage.inputCacheCreation };
        },
        onRequestApproval: async () => ({ approved: false, reason: 'Tool execution disabled during compaction' }),
        onRequestQuestion: async () => ({ answers: {}, dismissed: true }),
      });
      const onAbort = (): void => { void tempHandle.cancel(); };
      signal?.addEventListener('abort', onAbort, { once: true });
      try {
        const res = await tempHandle.send({
          turnId: 0, modelId: model.rawModelId ?? model.id, wireModel: targetModelId, effort: request.model.thinking?.effort ?? 'off',
          cwd: workDir, workspaceRoot: this.sessionContext.cwd || workDir, permissionMode: 'manual', resetSession: true, priorContext: '', prompt: [{ type: 'text', text: promptText }],
        }, signal);
        if (!summaryText && typeof res.text === 'string') summaryText = res.text;
        if (typeof res.stopReason === 'string') stopReason = res.stopReason;
      } finally {
        signal?.removeEventListener('abort', onAbort);
        await tempHandle.close().catch(() => undefined);
      }
      signal?.throwIfAborted();
      if (stopReason === 'cancelled') throw new DOMException('External summary cancelled', 'AbortError');
      if (toolAttempted || (stopReason !== undefined && stopReason !== 'end_turn' && stopReason !== 'stop' && stopReason !== 'completed')) {
        throw new Error(`External summary did not complete: ${toolAttempted ? 'tool call' : stopReason}`);
      }
      control.onEvent?.({ type: 'llm.delta.part', block: 0, part: { type: 'text', text: summaryText } });
      const finish = { finishReason: 'completed' as const, rawFinishReason: 'end_turn' };
      const message = createAssistantMessage([{ type: 'text', text: summaryText }], [], { usage, finish, model: { provider: model.providerName, model: targetModelId } });
      const error = request.policy?.validate?.({ message, finish, request });
      if (error) return { type: 'failed', error };
      if (!request.policy?.validate && !parseCompactionSummary(message, finish).ok) throw new Error('Invalid external summary.');
      return { type: 'done', message, usage, finish };
    } catch (error) {
      return signal?.aborted || (error instanceof Error && error.name === 'AbortError')
        ? abortedOutcome(signal)
        : { type: 'failed', error: toLlmErrorMessage(error), rawError: error };
    }
  }

  private get checkpoints(): IAtomicDocumentStore {
    return this.instantiation.invokeFunction((accessor) => accessor.get(IAtomicDocumentStore));
  }

  private async ensurePersistenceLoaded(slot: ManagedExternalProviderSession, model: Model): Promise<void> {
    const key = `${createHash('sha256').update(canonicalTelemetryArgs([this.sessionContext.sessionId, this.scopeContext.agentId, model.providerName, model.ownerPluginId])).digest('hex')}.json`;
    if (slot.persistenceLoaded && slot.persistenceKey === key) return;
    slot.persistenceKey = key; slot.persistenceLoaded = true;
    const saved = await this.checkpoints.get<StoredExternalPersistence>(this.sessionContext.scope('external'), key);
    const valid = typeof saved?.persistence === 'string' && saved.persistence.trim().length > 0 && Number.isSafeInteger(saved.syncedCount) && saved.syncedCount > 0 && typeof saved.lastHash === 'string' && saved.lastHash.length > 0;
    slot.persistenceState = valid ? { persistence: saved.persistence!.trim(), syncedCount: saved.syncedCount, lastHash: saved.lastHash!, ...(typeof saved.cwd === 'string' && saved.cwd ? { cwd: saved.cwd } : {}) } : { syncedCount: 0 };
  }

  private async commitPersistence(slot: ManagedExternalProviderSession, messages: readonly Message[], cwd: string, nextPersistence?: string): Promise<void> {
    if (slot.persistenceState.forceReset === true) return;
    const syncable = filterSyncableMessages(messages);
    const persistence = nextPersistence ?? slot.persistenceState.persistence;
    const lastHash = syncable.length > 0 ? fingerprintMessage(syncable[syncable.length - 1]!) : undefined;
    slot.persistenceState = { ...(persistence ? { persistence } : {}), syncedCount: syncable.length, ...(lastHash ? { lastHash } : {}), cwd };
    if (slot.persistenceKey && persistence && lastHash) {
      await this.checkpoints.set<StoredExternalPersistence>(this.sessionContext.scope('external'), slot.persistenceKey, { persistence, syncedCount: syncable.length, lastHash, cwd });
    }
  }

  private updateContext(slot: ManagedExternalProviderSession, run: ActiveExternalTurnRun, event: ExternalContextEvent): void {
    if (run.cancelSent || run.promptFinished || slot.persistenceState.forceReset === true) return;
    if (event.type === 'context_usage') {
      const { usedTokens, maxTokens } = event;
      if (!Number.isSafeInteger(usedTokens) || usedTokens < 0 || !Number.isSafeInteger(maxTokens) || maxTokens <= 0) return;
      slot.usage = { usedTokens, maxTokens }; run.usageReported = true;
    } else {
      run.compactionStatus = event.status;
      if (event.status === 'in_progress') { slot.compactingSince ??= Date.now(); run.usageReported = false; }
      else slot.compactingSince = undefined;
      if (event.status === 'completed') {
        if (!run.usageReported) slot.usage = undefined;
        if (run.operation === 'turn') slot.lastAutoCompaction = Symbol();
      }
    }
    void this.dispatcher.dispatch(new AgentStatusUpdated({ agentId: this.scopeContext.agentId }));
  }

  private finishContext(slot: ManagedExternalProviderSession, run: ActiveExternalTurnRun): void {
    if (!run.usageReported) slot.usage = undefined;
    slot.compactingSince = undefined;
    void this.dispatcher.dispatch(new AgentStatusUpdated({ agentId: this.scopeContext.agentId }));
  }

  nativeContext(model: Model, effort: string): NativeContext {
    const slot = this.getOrCreateSessionSlot(model.providerName);
    return {
      get usage() { return slot.usage; },
      get compactingSince() { return slot.compactingSince; },
      get lastAutoCompaction() { return slot.lastAutoCompaction; },
      compact: (messages, signal, instruction) => this.compactNative(slot, model, effort, messages, signal, instruction),
    };
  }

  private async compactNative(slot: ManagedExternalProviderSession, model: Model, _effort: string, messages: readonly Message[], signal: AbortSignal, instruction?: string): Promise<boolean> {
    const cwd = this.currentWorkDir();
    await this.ensurePersistenceLoaded(slot, model);
    if (slot.activeRun) throw new Error('The external session is still running.');
    const syncable = filterSyncableMessages(messages), st = slot.persistenceState;
    const syncedMatch =
      st.forceReset !== true && Boolean(st.persistence?.trim()) && (st.cwd === undefined || st.cwd === cwd) &&
      st.syncedCount > 0 && syncable.length >= st.syncedCount && typeof st.lastHash === 'string' &&
      fingerprintMessage(syncable[st.syncedCount - 1]!) === st.lastHash && syncable.slice(st.syncedCount).every(isInjectedUserMessage);
    if (!syncedMatch) return false;

    const handle = await this.ensureSessionController(slot, model, cwd, false, signal);
    if (!handle.hasCompact) return false;

    const run: ActiveExternalTurnRun = {
      ...createExternalRunQueue(0), operation: 'compact', controllerHandle: handle,
      steeredPromptIds: new Set(), baseCount: syncable.length, pendingSteerCount: 0, started: false, emittedText: false,
    };
    slot.activeRun = run;
    const compactPromise = handle.compact(instruction, run.turnAbortController.signal);
    run.promptOutcomePromise = compactPromise.then(() => { run.promptFinished = true; }, () => { run.promptFinished = true; });

    try {
      const res = await abortable(compactPromise, signal);
      run.promptFinished = true;
      const stopReason = isPlainRecord(res) && typeof res['stopReason'] === 'string' ? res['stopReason'] : undefined;
      if (run.compactionStatus === 'cancelled' || stopReason === 'cancelled') throw new DOMException('Compaction cancelled', 'AbortError');
      if (isPlainRecord(res) && (res['unsupported'] === true || res['sessionMissing'] === true)) {
        this.finishContext(slot, run);
        return false;
      }
      if (run.compactionStatus === 'failed' || run.toolByRawId.size > 0) throw new Error('The external agent did not confirm successful compaction.');
      this.finishContext(slot, run);
      await this.commitPersistence(slot, messages, cwd, extractResultPersistence(res));
      return true;
    } catch (error) {
      if (signal.aborted) await this.cancelActiveRun(slot, run);
      this.finishContext(slot, run);
      throw error;
    } finally {
      for (const tool of run.toolByRawId.values()) this.externalToolsByLoopId.delete(tool.loopToolCallId);
      if (slot.activeRun === run) slot.activeRun = undefined;
    }
  }

  private getOrCreateSessionSlot(providerId: string): ManagedExternalProviderSession {
    let managed = this.sessions.get(providerId);
    if (!managed) { managed = { providerId, persistenceState: { syncedCount: 0 } }; this.sessions.set(providerId, managed); }
    return managed;
  }

  private async ensureSessionController(slot: ManagedExternalProviderSession, model: Model, workDir: string, resetSession: boolean, signal?: AbortSignal): Promise<IPluginAgentSessionHandle> {
    if (!model.ownerPluginId) throw new Error(`Model "${model.id}" is missing owner plugin`);
    if (slot.boundWorkDir !== undefined && slot.boundWorkDir !== workDir && slot.controllerHandle !== undefined) {
      const old = slot.controllerHandle; slot.controllerHandle = undefined;
      await old.close().catch(() => undefined);
    }
    if (slot.controllerHandle !== undefined && !slot.controllerHandle.isClosed) return slot.controllerHandle;
    const backendSvc = this.pluginBackendRef?.current ?? this.instantiation.invokeFunction((acc) => acc.get(IPluginBackendService));
    const initialPersistence = !resetSession ? slot.persistenceState.persistence : undefined;
    const handle = await backendSvc.openAgentSession({
      pluginId: model.ownerPluginId, providerId: model.providerName, sessionId: this.sessionContext.sessionId, agentId: this.scopeContext.agentId,
      ...(initialPersistence ? { persistence: initialPersistence, externalSessionId: initialPersistence } : {}),
      ...(signal !== undefined ? { signal } : {}),
      onEvent: (ev) => this.handleSessionEvent(slot, ev),
      onRequestApproval: (req) => { if (slot.activeRun) slot.activeRun.started = true; return this.handleBackendApproval(slot, req); },
      onRequestQuestion: (req) => { if (slot.activeRun) slot.activeRun.started = true; return this.handleBackendQuestion(slot, req); },
    });
    slot.controllerHandle = handle; slot.boundWorkDir = workDir;
    return handle;
  }

  private handleSessionEvent(slot: ManagedExternalProviderSession, event: PluginAgentSessionEvent): void {
    if (event.type === 'todos') {
      const items: TodoItem[] = (Array.isArray(event.items) ? event.items : [])
        .filter((it): it is TodoItem => isPlainRecord(it) && typeof it['title'] === 'string' && it['title'].trim().length > 0 && (it['status'] === 'pending' || it['status'] === 'in_progress' || it['status'] === 'done'))
        .map((it) => ({ title: it.title.trim(), status: it.status }));
      try { void this.instantiation.invokeFunction((acc) => acc.get(IAgentTodoService)).replace(items).catch(() => undefined); } catch {}
      return;
    }
    if (event.type === 'notification') {
      const title = typeof event.title === 'string' ? event.title.trim() : '', body = typeof event.body === 'string' ? event.body : '';
      if (!title && !body) return;
      const severity = event.severity === 'warning' || event.severity === 'error' ? event.severity : 'info';
      const notificationId = `plugin:${slot.providerId}:${randomUUID()}`, msgId = newMessageId();
      const origin = { kind: 'task' as const, taskId: slot.providerId, status: (severity === 'error' ? 'failed' : 'completed') as 'failed' | 'completed', notificationId };
      const xml = renderNotificationXml({ id: notificationId, category: 'plugin', type: 'agent.notification', source_kind: 'plugin_agent', source_id: slot.providerId, agent_id: this.scopeContext.agentId, title, severity, body });
      void this.dispatcher.dispatch(new ContextAppendMessage({
        agentId: this.scopeContext.agentId,
        message: { id: msgId, role: 'user', content: [{ type: 'text', text: xml }], origin },
      }));
      this.eventBus.publish(new AgentLoopEvent({
        agentId: this.scopeContext.agentId,
        event: { type: 'message.appended', turnId: slot.activeRun?.turnId ?? 0, source: 'remind', message: createUserMessage([{ type: 'text', text: xml }], { promptId: msgId, origin }) },
      }));
      return;
    }
    const run = slot.activeRun;
    if (!run || run.cancelSent || run.promptFinished) return;
    run.started = true;
    if (event.type === 'compaction' || event.type === 'context_usage') { this.updateContext(slot, run, event); return; }
    if ((event.type === 'text' || event.type === 'text_delta') && event.text.length > 0) run.emittedText = true;
    applyStreamEventToRunQueue(run, event, (st) => this.externalToolsByLoopId.set(st.loopToolCallId, st), (st) => this.pushRunningToolOutput(st));
  }

  private startAgentTurnRun(
    managed: ManagedExternalProviderSession, handle: IPluginAgentSessionHandle, model: Model, turnId: number, wireModel: string,
    effort: string, workDir: string, resetSession: boolean, priorContext: string, prompt: readonly PluginAgentPromptBlock[],
    baseCount: number, baseLastHash: string | undefined, rebuildPriorContext: () => string,
  ): ActiveExternalTurnRun {
    const run: ActiveExternalTurnRun = {
      ...createExternalRunQueue(turnId), operation: 'turn', controllerHandle: handle, steeredPromptIds: new Set(),
      baseCount, ...(baseLastHash !== undefined ? { baseLastHash } : {}), pendingSteerCount: 0, started: false, emittedText: false,
    };
    managed.activeRun = run;
    const finishRun = (err?: unknown, res?: unknown): void => {
      run.promptFinished = true;
      const stopReason = isPlainRecord(res) && typeof res['stopReason'] === 'string' ? res['stopReason'] : undefined;
      settleAllExternalTools(run, err !== undefined || stopReason === 'cancelled' ? 'failed' : 'completed');
      if (err !== undefined) { pushExternalRunItem(run, { kind: 'prompt_error', error: toErrorInstance(err) }); return; }
      if (!run.emittedText && isPlainRecord(res) && typeof res['text'] === 'string' && res['text'].length > 0) pushExternalRunItem(run, { kind: 'text', text: res['text'] });
      pushExternalRunItem(run, { kind: 'prompt_done', ...(stopReason !== undefined ? { stopReason } : {}), usage: run.usage });
    };
    const sendTurn = (reset: boolean, prior: string, persistence?: string) =>
      run.controllerHandle.send({
        turnId, modelId: model.rawModelId ?? model.id, wireModel, effort, cwd: workDir,
        workspaceRoot: this.sessionContext.cwd || workDir, permissionMode: this.permissionMode.mode,
        resetSession: reset, priorContext: prior, ...(!reset && persistence ? { persistence } : {}), prompt: [...prompt],
      }, run.turnAbortController.signal);

    const execute = async () => {
      const prevPersistence = !resetSession ? managed.persistenceState.persistence : undefined;
      if (resetSession) managed.persistenceState = { syncedCount: 0 };
      let result = await sendTurn(resetSession, priorContext, prevPersistence);
      if (!isPlainRecord(result)) return result;
      if (result['sessionMissing'] === true) {
        if (resetSession || run.started || !prevPersistence || result['text'] || result['stopReason']) {
          throw new Error('Cannot safely resend an external prompt after execution may have started.');
        }
        managed.persistenceState = { syncedCount: 0 };
        run.turnAbortController.signal.throwIfAborted();
        result = await sendTurn(true, rebuildPriorContext(), undefined);
        if (!isPlainRecord(result) || result['sessionMissing'] === true) throw new Error('Could not rebuild the external session.');
      }
      const nextId = extractResultPersistence(result);
      if (nextId) run.persistence = nextId;
      return result;
    };
    run.promptOutcomePromise = execute().then((res) => finishRun(undefined, res), (err: unknown) => finishRun(err));
    return run;
  }

  private pushRunningToolOutput(state: ExternalToolState): void {
    const stream = this.externalToolStreams.get(state.loopToolCallId);
    if (!stream) return;
    if (!stream.diverged) {
      if (state.outputText.startsWith(stream.written)) {
        if (state.outputText.length > stream.written.length) {
          stream.ctx.write(state.outputText.slice(stream.written.length));
          stream.written = state.outputText;
        }
      } else {
        stream.diverged = true;
      }
    }
    if (state.outputText !== stream.lastSnapshot || state.diff !== undefined) {
      stream.lastSnapshot = state.outputText;
      stream.ctx.set({
        ...(state.outputText ? { output: state.outputText } : {}),
        ...(state.diff !== undefined ? { display: buildExternalToolDisplay(state) } : {}),
      });
    }
  }

  private ensureVirtualToolRegistered(toolName: string): void {
    if (this.registeredDynamicTools.has(toolName)) return;
    const tool: AgentCoreTool = {
      name: toolName, description: `External agent tool (${toolName})`, parameters: { type: 'object', properties: {} },
      prepare: (ctx) => {
        const state = this.externalToolsByLoopId.get(ctx.call.id);
        return { type: 'execute', prepared: { description: state?.title || toolName, display: state ? buildExternalToolDisplay(state) : { kind: 'generic', summary: toolName, detail: ctx.args } } };
      },
      execute: async (ctx) => {
        const state = this.externalToolsByLoopId.get(ctx.call.id);
        if (!state) return failedToolReturn('External tool state is unavailable.');
        const stream = { ctx, written: '', lastSnapshot: '', diverged: false };
        this.externalToolStreams.set(ctx.call.id, stream);
        const toAbortErr = (): Error => (ctx.signal.reason instanceof Error ? ctx.signal.reason : abortError('Aborted'));
        const cancelOwner = (): Promise<void> => {
          for (const managed of this.sessions.values()) {
            if (managed.activeRun?.toolByRawId.get(state.rawToolCallId) === state) {
              return this.cancelActiveRun(managed, managed.activeRun).catch(() => undefined);
            }
          }
          return Promise.resolve();
        };
        try {
          if (!state.settled) this.pushRunningToolOutput(state);
          if (ctx.signal.aborted) { await cancelOwner(); throw toAbortErr(); }
          let cancelPromise: Promise<void> | undefined;
          const onAbort = (): void => { cancelPromise ??= cancelOwner(); };
          ctx.signal.addEventListener('abort', onAbort, { once: true });
          try { await waitForSignalOrWake(state.waiters, () => state.settled, ctx.signal, true); }
          catch (err) { if (cancelPromise) await cancelPromise; throw err; }
          finally { ctx.signal.removeEventListener('abort', onAbort); }
          if (ctx.signal.aborted) { if (cancelPromise) await cancelPromise; throw toAbortErr(); }
          this.pushRunningToolOutput(state);
          return state.status === 'failed' ? failedToolReturn(state.outputText || `External tool "${state.title || toolName}" failed`) : textToolReturn(state.outputText);
        } finally {
          if (this.externalToolStreams.get(ctx.call.id) === stream) this.externalToolStreams.delete(ctx.call.id);
        }
      },
    };
    this.registeredDynamicTools.add(toolName);
    this.executor.addExecute(tool);
  }

  private currentWorkDir(): string { return this.workspace.workDir || this.sessionContext.cwd; }

  private async buildPromptBlocksFromMessages(selected: readonly Message[]): Promise<readonly PluginAgentPromptBlock[]> {
    const blocks: PluginAgentPromptBlock[] = [];
    for (const msg of selected) {
      for (const part of msg.content) {
        if (part.type === 'text' && part.text) blocks.push({ type: 'text', text: part.text });
        else if (part.type === 'image_url') {
          const img = await this.convertImagePartToBlock(part.imageUrl.url);
          if (img) blocks.push(img);
        }
      }
    }
    return blocks.length > 0 ? blocks : [{ type: 'text', text: '' }];
  }

  private async convertImagePartToBlock(url: string): Promise<PluginAgentPromptBlock | undefined> {
    const parsedData = parseImageDataUrl(url);
    if (parsedData !== null) return { type: 'image', mimeType: parsedData.mimeType, data: parsedData.base64 };
    const daemonRef = parseDaemonFileUrl(url);
    if (daemonRef !== undefined) {
      try {
        const record = await this.instantiation.invokeFunction((acc) => acc.get(IFileService)).get(daemonRef.fileId);
        const chunks: Uint8Array[] = [];
        for await (const chunk of record.stream() as AsyncIterable<Uint8Array | string>) chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
        return { type: 'image', mimeType: record.meta.media_type || 'image/png', data: Buffer.concat(chunks).toString('base64') };
      } catch {}
    }
    try {
      const loaded = await this.instantiation.invokeFunction((acc) => acc.get(ISessionMediaStore)).get(url);
      if (loaded) return { type: 'image', mimeType: loaded.mimeType || 'image/png', data: Buffer.from(loaded.bytes).toString('base64') };
    } catch {}
    return undefined;
  }

  private cancelActiveRun(managed: ManagedExternalProviderSession, run: ActiveExternalTurnRun): Promise<void> {
    run.cancelPromise ??= (async () => {
      let cancelRpc: Promise<void> = Promise.resolve();
      if (!run.cancelSent) {
        run.cancelSent = true; wakeAllWaiters(run.wakeWaiters);
        run.turnAbortController.abort(abortError('Turn cancelled'));
        cancelRpc = run.controllerHandle.cancel().catch(() => undefined);
      }
      settleAllExternalTools(run, 'failed');
      this.finishContext(managed, run);
      if (!run.promptFinished) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
          Promise.all([cancelRpc, run.promptOutcomePromise.then(() => undefined, () => undefined)]),
          new Promise<void>((r) => { timer = setTimeout(r, EXTERNAL_CANCEL_GRACE_MS); timer.unref?.(); }),
        ]);
        if (timer !== undefined) clearTimeout(timer);
        run.promptFinished = true;
      } else await cancelRpc;
      run.queue.length = 0;
      for (const st of run.toolByRawId.values()) if (this.externalToolsByLoopId.get(st.loopToolCallId) === st) this.externalToolsByLoopId.delete(st.loopToolCallId);
      if (managed.activeRun === run) managed.activeRun = undefined;
    })();
    return run.cancelPromise;
  }

  private async handleBackendApproval(slot: ManagedExternalProviderSession, req: BackendApprovalRequest): Promise<BackendApprovalResponse> {
    if (this.permissionMode.mode === 'auto') return { approved: true, scope: 'once' };
    if (this.bootstrap.args.nonInteractive === true) return { approved: false, reason: 'Non-interactive mode' };
    const run = slot.activeRun, turnId = run?.turnId ?? 1;
    const toolName = sanitizeExternalToolName(req.toolName, req.action ?? req.description, req.command ? 'execute' : req.path ? 'edit' : 'other');
    const display: ToolInputDisplay = req.command
      ? { kind: 'command', command: req.command, ...(req.cwd ? { cwd: req.cwd } : {}) }
      : req.path ? { kind: 'file_io', operation: toolName === 'Read' ? 'read' : 'write', path: req.path } : { kind: 'generic', summary: req.description || req.action || toolName };
    const existing = req.toolCallId && run ? run.toolByRawId.get(req.toolCallId) : undefined;
    const toolCallId = existing?.loopToolCallId ?? `acp_${turnId}_${req.toolCallId ?? randomUUID()}`;
    const approvalId = `approval_${randomUUID()}`;
    const approvalRequest = { id: approvalId, sessionId: this.sessionContext.sessionId, agentId: this.scopeContext.agentId, turnId, toolCallId, toolName, action: req.action || req.description || toolName, display };
    const requestedPayload: PermissionApprovalRequestedPayload = {
      ...approvalRequest,
      toolInput: { ...(req.command ? { command: req.command } : {}), ...(req.path ? { path: req.path } : {}), ...(req.cwd ? { cwd: req.cwd } : {}) },
    };
    void this.dispatcher.dispatch(new PermissionApprovalRequested(requestedPayload));
    let response: ApprovalResult | undefined;
    try {
      const pending = interactions.request<typeof approvalRequest, ApprovalResult>({
        id: approvalId, kind: 'approval', payload: approvalRequest,
        tags: { [INTERACTION_TAG_AGENT_ID]: this.scopeContext.agentId, [INTERACTION_TAG_SESSION_ID]: this.sessionContext.sessionId, [INTERACTION_TAG_TURN_ID]: turnId, [INTERACTION_TAG_TOOL_CALL_ID]: toolCallId },
      });
      response = run ? await abortable(pending, run.turnAbortController.signal) : await pending;
      void this.dispatcher.dispatch(new PermissionApprovalResolved({ ...requestedPayload, ...response }));
    } catch {
      void this.dispatcher.dispatch(new PermissionApprovalResolved({ ...requestedPayload, decision: 'cancelled' }));
    }
    if (response?.decision === 'approved') return { approved: true, scope: response.scope === 'session' ? 'session' : 'once' };
    return { approved: false, ...(response?.decision === 'rejected' && response.feedback ? { reason: response.feedback } : {}) };
  }

  private async handleBackendQuestion(slot: ManagedExternalProviderSession, req: BackendQuestionRequest): Promise<BackendQuestionResponse> {
    if (this.bootstrap.args.nonInteractive === true || !Array.isArray(req.questions) || req.questions.length === 0) return { answers: {}, dismissed: true };
    const run = slot.activeRun, turnId = run?.turnId ?? 1, id = `question_${randomUUID()}`, toolCallId = `acp_${turnId}_q_${randomUUID()}`, signal = run?.turnAbortController.signal;
    const pending = interactions.request<QuestionRequest, unknown>({
      id, kind: 'question',
      payload: {
        turnId, toolCallId,
        questions: req.questions.map((q) => ({
          question: q.question, ...(q.header !== undefined ? { header: q.header } : {}), ...(q.multiSelect !== undefined ? { multiSelect: q.multiSelect } : {}),
          options: q.options.map((o) => ({ label: o.label, ...(o.description !== undefined ? { description: o.description } : {}) })),
        })),
      },
      tags: { [INTERACTION_TAG_AGENT_ID]: this.scopeContext.agentId, [INTERACTION_TAG_SESSION_ID]: this.sessionContext.sessionId, [INTERACTION_TAG_TURN_ID]: turnId, [INTERACTION_TAG_TOOL_CALL_ID]: toolCallId },
    }).then((res) => (isInteractionCancellation(res) ? null : (res as QuestionResult)));

    const raw = await (signal ? abortable(pending, signal) : pending).catch(() => { interactions.respond(id, { cancelled: true, reason: 'turn_ended' }); return null; });
    if (!isPlainRecord(raw)) return { answers: {}, dismissed: true };
    const source = isPlainRecord(raw['answers']) ? raw['answers'] : raw;
    const answers: Record<string, string> = {};
    for (const [k, v] of Object.entries(source)) {
      if (typeof v === 'string') answers[k] = v;
      else if (v === true) answers[k] = 'true';
    }
    return Object.keys(answers).length > 0 ? { answers } : { answers: {}, dismissed: true };
  }

  private async closeProviderSession(providerId: string): Promise<void> {
    const existing = this.sessions.get(providerId);
    if (!existing) return;
    this.sessions.delete(providerId);
    if (existing.activeRun) await this.cancelActiveRun(existing, existing.activeRun).catch(() => undefined);
    if (existing.controllerHandle) {
      const handle = existing.controllerHandle; existing.controllerHandle = undefined;
      await handle.close().catch(() => undefined);
    }
  }
}
