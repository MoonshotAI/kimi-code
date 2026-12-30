/* oxlint-disable typescript-eslint/no-unsafe-declaration-merging -- Event2 class+payload-interface declaration merging is the sanctioned event-declaration idiom. */
import { IInstantiationService, type LiveRef, ref } from '#/_base/di/instantiation';
import { Service } from '#/_base/di/service';
import { abortable } from '#/_base/utils/abort';
import { isPlainRecord } from '#/_base/utils/canonical-args';
import { IAgentEnvironmentBindingService } from '#/agent/environmentBinding/environmentBinding';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentStateService } from '#/agent/state/agentState';
import { USER_PROMPT_ORIGIN, type ContextMessage, type PromptOrigin, type TaskOrigin } from '#/agent/contextMemory/types';
import {
  IAgentFullCompactionService,
  type FullCompactionTask,
} from '#/features/compaction/fullCompaction';
import type { CompactionResult } from '#/features/compaction/types';
import { isUserPromptSubmitHookPart } from '#/agent/contextMemory/hookParts';
import { onLoopEvent } from '#/agent/loop/agentLoopEvent';
import { IAgentLoopService } from '#/agent/loop/loop';
import { turnPromptText } from '#/agent/loop/turnPromptSummary';
import { titleFromPromptMetadataText } from '#/agent/prompt/promptMetadataText';
import { isUntitled } from '#/session/sessionMetadata/promptMetadata';
import type { LoopEmitted, StepStoppingEvent } from '@moonshot-ai/core/loop/index';
import { isTurnStartingBlocked, turnEndedFactsOf, type TurnEndedFacts } from '#/agent/loop/outcome';
import type { FinishReason } from '@moonshot-ai/core/llm/response';
import { emptyUsage, type TokenUsage } from '@moonshot-ai/core/llm/usage';
import { stripBundledSkillBlocks } from '@moonshot-ai/core/llm/origin';
import { queuedPromptQueueLength } from '#/agent/prompt/promptQueueFacts';
import type { AgentTaskInfo } from '#/features/task/agent/task';
import { taskKey, TaskStarted } from '#/features/task/agent/taskOps';
import {
  buildAgentTaskNotification,
  IAgentTaskOutputService,
  QUESTION_ANSWER_INLINE_BYTES,
} from '#/features/task/agent/taskOutput';
import {
  PermissionApprovalRequested,
  PermissionApprovalResolved,
} from '#/agent/toolApproval/toolApprovalService';
import { IEventBus } from '#/app/event/eventBus';
import { AgentEvent2 } from '#/app/event/event2';
import { createUserMessage, type ContentPart, type UserMessage } from '@moonshot-ai/core/llm/message';
import type { ToolDecision, ToolPrepareContext } from '@moonshot-ai/core/tool/types';
import { denyToolExecution } from '#/agent/toolApproval/toolApproval';
import { IAgentToolExecutorService, type AgentToolContext } from '#/agent/toolExecutor/toolExecutor';
import {
  toolResultDataToReturn,
  type AgentToolResultData,
  type ToolDidExecuteContext,
} from '#/agent/toolExecutor/toolResult';
import { toKimiErrorPayload } from '#/errors';
import { fromCorePart } from '#human/message';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { ISessionMetadata } from '#/session/sessionMetadata/sessionMetadata';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { IWireService } from '#/wire/wire';

import { wrapSystemReminder } from '#/features/reminder/systemReminder';
import { IAgentExternalHooksService } from './agentExternalHooks';
import { IExternalHooksRunnerService, type HookExecutionError } from '../app/externalHooksRunner';
import {
  blockDecision,
  collectAdditionalContext,
  collectAppendedToolOutputs,
  updatedInputDecision,
  updatedToolOutputDecision,
} from '../internal/matchHooks';
import { sessionStartHookEntry } from '../internal/sessionStart';
import type { HookMatcherValue } from '../internal/types';
import {
  renderUserPromptHookBlockResult,
  renderUserPromptHookResult,
  type RenderedHookResult,
} from '../internal/userPrompt';
import { ISessionExternalHooksService } from '../session/sessionExternalHooks';

export interface HookResultPayload {
  readonly agentId: string;
  readonly turnId?: number;
  readonly hookEvent: string;
  readonly content: string;
  readonly blocked?: boolean;
  readonly failed?: boolean;
}

export class HookResult extends AgentEvent2<HookResultPayload> {
  static override readonly type = 'hook.result';
  static override readonly observable = true;
}
export interface HookResult extends HookResultPayload {}

export interface HookResultEvent extends Omit<HookResultPayload, 'agentId'> {
  readonly type: 'hook.result';
}

interface StepFacts {
  readonly turnId: number;
  readonly step: number;
  readonly firstStepOfTurn: boolean;
  readonly finishReason: FinishReason;
  readonly usage: TokenUsage;
}

interface SteeredPromptCheck {
  readonly controller: AbortController;
  readonly block: Promise<RenderedHookResult | undefined>;
}

const POST_TOOL_BATCH_TIMEOUT_MS = 5_000;

export class AgentExternalHooksService extends Service implements IAgentExternalHooksService {
  declare readonly _serviceBrand: undefined;

  private readonly stepFactsByTurn = new Map<number, StepFacts>();
  private readonly stopHookContinuationTurnIds = new Set<number>();
  private readonly userPromptHookParts = new Map<string | undefined, readonly ContentPart[]>();
  private readonly steeredPrompts = new Map<string | undefined, SteeredPromptCheck>();
  private readonly stopHookAbortController = new AbortController();
  private stopHookQueue: Promise<void> = Promise.resolve();
  private deferredStop?: {
    readonly facts: StepFacts;
    readonly stopHookContinuation: boolean;
    readonly responseText: string | undefined;
  };

  constructor(
    @IExternalHooksRunnerService private readonly runner: IExternalHooksRunnerService,
    @IAgentLoopService private readonly loop: IAgentLoopService,
    @IEventBus private readonly eventBus: IEventBus,
    @IInstantiationService private readonly instantiation: IInstantiationService,
    @ISessionContext private readonly sessionContext: ISessionContext,
    @ISessionMetadata private readonly sessionMetadata: ISessionMetadata,
    @IAgentStateService private readonly states: IAgentStateService,
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @IEventDispatcher private readonly dispatcher: IEventDispatcher,
    @IWireService private readonly wire: IWireService,
    @ISessionExternalHooksService private readonly sessionHooks: ISessionExternalHooksService,
    @IAgentTaskOutputService private readonly taskOutputs: IAgentTaskOutputService,
    @ref(IAgentEnvironmentBindingService)
    private readonly environmentBindingRef?: LiveRef<IAgentEnvironmentBindingService>,
  ) {
    super();
    this._register({
      dispose: () => {
        this.stopHookAbortController.abort();
        this.stepFactsByTurn.clear();
        this.stopHookContinuationTurnIds.clear();
        this.userPromptHookParts.clear();
        for (const { controller } of this.steeredPrompts.values()) controller.abort();
        this.steeredPrompts.clear();
        this.deferredStop = undefined;
      },
    });
    void this.sessionMetadata
      .read()
      .then((meta) => {
        this.sessionTitle = meta.title;
      })
      .catch(() => undefined);
    this._register(
      this.sessionMetadata.onDidChangeMetadata((event) => {
        if (!event.changed.includes('title')) return;
        void this.sessionMetadata
          .read()
          .then((meta) => {
            this.sessionTitle = meta.title;
          })
          .catch(() => undefined);
      }),
    );
    this.registerListeners();
    if (this.scopeContext.agentId === MAIN_AGENT_ID) {
      const sessionStartContext = this.sessionHooks.takeSessionStartContext();
      if (sessionStartContext !== undefined) {
        this.loop.remind(sessionStartHookEntry(sessionStartContext));
      }
      const envBinding = this.environmentBindingRef?.current;
      if (envBinding !== undefined) {
        if (envBinding.current.cwd !== undefined) {
          this.sessionHooks.notifyCwdChanged?.(envBinding.current.cwd);
        }
        this._register(
          envBinding.onDidChange((binding) => {
            if (binding.cwd !== undefined) {
              this.sessionHooks.notifyCwdChanged?.(binding.cwd);
            }
          }),
        );
      }
      this._register(
        this.loop.addLoopHook({
          id: 'externalHooksSessionStart',
          point: 'step.starting',
          onFailure: 'block',
          hook: () => this.sessionHooks.whenSessionStartSettled?.(),
        }),
      );
    }
  }

  private sessionTitle: string | undefined;

  private hookFailureWarned = false;

  private withSessionFacts(inputData: Record<string, unknown>): Record<string, unknown> {
    return { sessionTitle: this.sessionTitle, agentId: this.scopeContext.agentId, ...inputData };
  }

  private async hookCwd(): Promise<string> {
    await this.sessionMetadata.ready;
    return this.sessionMetadata.effectiveCwd;
  }

  private fireAndForget(
    event: string,
    inputData: Record<string, unknown>,
    matcherValue?: HookMatcherValue,
    signal?: AbortSignal,
  ): void {
    try {
      void this.hookCwd()
        .then((cwd) =>
          this.runner.fireAndForgetTrigger(event, {
            matcherValue,
            signal,
            cwd,
            sessionId: this.sessionContext.sessionId,
            inputData: this.withSessionFacts(inputData),
          }),
        )
        .catch(() => undefined);
    } catch {}
  }

  private warnHookFailure(failure: HookExecutionError): void {
    if (this.scopeContext.agentId !== MAIN_AGENT_ID) return;
    if (failure.sessionId !== undefined && failure.sessionId !== this.sessionContext.sessionId) {
      return;
    }
    if (this.hookFailureWarned) return;
    this.hookFailureWarned = true;
    void this.dispatcher.dispatch(
      new HookResult({
        agentId: this.scopeContext.agentId,
        hookEvent: failure.event,
        content: `A ${failure.event} hook failed to execute: ${failure.message}. Hooks always run on this local machine; check that the hook command works locally. Later hook failures in this session are logged without another warning.`,
        failed: true,
      }),
    );
  }

  private registerListeners(): void {
    this._register(this.runner.onDidHookError((failure) => this.warnHookFailure(failure)));

    this.registerPermissionHooks();

    this.registerToolHooks(
      this.instantiation.invokeFunction((accessor) => accessor.get(IAgentToolExecutorService)),
    );

    this.registerPromptHooks(
      this.instantiation.invokeFunction((accessor) => accessor.get(IAgentLoopService)),
    );

    this.registerTurnHooks();

    this.registerLoopHooks(
      this.instantiation.invokeFunction((accessor) => accessor.get(IAgentLoopService)),
    );

    this.registerFullCompactionHooks(
      this.instantiation.invokeFunction((accessor) => accessor.get(IAgentFullCompactionService)),
    );

    this.registerTaskHooks();
  }

  private registerToolHooks(toolExecutor: IAgentToolExecutorService): void {
    this._register(
      toolExecutor.registerArgumentRewriter((context) => this.runPreToolUse(context)),
    );
  }

  private registerPermissionHooks(): void {
    this._register(
      this.eventBus.subscribe(PermissionApprovalRequested, (e) => {
        const { type: _type, time: _time, ...inputData } = e;
        this.fireAndForget('PermissionRequest', inputData, e.toolName);
      }),
    );
    this._register(
      this.eventBus.subscribe(PermissionApprovalResolved, (e) => {
        const { type: _type, time: _time, ...inputData } = e;
        this.fireAndForget('PermissionResult', inputData, e.toolName);
      }),
    );
  }

  private registerPromptHooks(loop: IAgentLoopService): void {
    this._register(loop.addLoopHook({
      id: 'externalHooksUserPromptSubmit',
      point: 'turn.starting',
      hook: async (event, signal) => {
        const message = event.pending.find((item) => item.kind === 'normal')?.message;
        if (message === undefined || !isUserPrompt(message) || signal.aborted) return undefined;
        const steered = this.steeredPrompts.get(message.attributes?.promptId);
        const block = await (steered === undefined
          ? this.runUserPromptSubmit(message, false, signal)
          : abortable(steered.block, signal).catch(() => undefined));
        if (signal.aborted || block === undefined) return undefined;
        return {
          type: 'blocked' as const,
          cause: { by: 'prompt', reason: 'blocked', message: block.message, details: { hookEvent: block.event } },
        };
      },
    }));
    this._register(loop.registerSteerCheck({
      applies: (message) => isUserPrompt(message) && this.runner.hasHooksFor('UserPromptSubmit'),
      allows: async (message) => {
        const { block, controller } = this.checkSteeredPrompt(message);
        return (await block) === undefined && !controller.signal.aborted;
      },
    }));
    this._register(loop.addLoopHook({
      id: 'externalHooksUserPromptSubmitParts',
      point: 'message.appending',
      hook: (event) => {
        if (event.item.kind !== 'normal' && event.item.kind !== 'notify') return undefined;
        const { message } = event.item;
        const parts = this.userPromptHookParts.get(message.attributes?.promptId);
        if (parts === undefined) return undefined;
        this.userPromptHookParts.delete(message.attributes?.promptId);
        return { message: { ...message, content: [...parts, ...message.content] } };
      },
    }));
    const onPromptAdmitted = (event: Extract<LoopEmitted, { type: 'prompt.submitted' | 'prompt.notified' }>, agentId: string): void => {
      if (agentId !== this.scopeContext.agentId) return;
      const promptId = event.message.attributes?.promptId;
      if (promptId === undefined) return;
      const queueLength = queuedPromptQueueLength(loop, event);
      if (queueLength === undefined) return;
      const message = loop.promptSnapshot(promptId)?.message ?? event.message;
      const origin = (message.attributes?.origin as PromptOrigin | undefined) ?? USER_PROMPT_ORIGIN;
      const content = stripBundledSkillBlocks({ content: message.content, origin });
      this.fireAndForget(
        'UserPromptQueued',
        {
          promptId,
          prompt: content.map((part) => fromCorePart(part)),
          queueLength,
        },
        content,
      );
    };
    this._register(onLoopEvent(this.eventBus, 'prompt.submitted', (event, envelope) => {
      onPromptAdmitted(event, envelope.agentId);
    }));
    this._register(onLoopEvent(this.eventBus, 'prompt.notified', (event, envelope) => {
      onPromptAdmitted(event, envelope.agentId);
    }));
    this._register(onLoopEvent(this.eventBus, 'prompt.canceled', (event, envelope) => {
      if (envelope.agentId !== this.scopeContext.agentId || !event.canceled) return;
      this.forgetPrompt(event.promptId);
    }));
  }

  private async runUserPromptSubmit(
    message: UserMessage,
    isSteer: boolean,
    signal: AbortSignal,
  ): Promise<RenderedHookResult | undefined> {
    const input = message.content;
    const results = await this.runner.trigger('UserPromptSubmit', {
      matcherValue: input,
      signal,
      cwd: await this.hookCwd(),
      sessionId: this.sessionContext.sessionId,
      inputData: this.withSessionFacts({
        prompt: input.map((part) => fromCorePart(part)),
        isSteer,
      }),
    });
    if (signal.aborted) return undefined;

    const block = renderUserPromptHookBlockResult(results);
    if (block !== undefined) {
      void this.dispatcher.dispatch(
        new HookResult({
          agentId: this.scopeContext.agentId,
          hookEvent: block.event,
          content: block.message,
          blocked: true,
        }),
      );
      return block;
    }

    const append = renderUserPromptHookResult(results);
    if (append === undefined) return undefined;
    this.userPromptHookParts.set(message.attributes?.promptId, append.parts);
    for (const text of append.messages) {
      void this.dispatcher.dispatch(
        new HookResult({
          agentId: this.scopeContext.agentId,
          hookEvent: append.event,
          content: text,
        }),
      );
    }
    return undefined;
  }

  private checkSteeredPrompt(message: UserMessage): SteeredPromptCheck {
    const promptId = message.attributes?.promptId;
    const existing = this.steeredPrompts.get(promptId);
    if (existing !== undefined) return existing;
    const controller = new AbortController();
    const check = { controller, block: this.runUserPromptSubmit(message, true, controller.signal) };
    this.steeredPrompts.set(promptId, check);
    return check;
  }

  private forgetPrompt(promptId: string): void {
    this.userPromptHookParts.delete(promptId);
    this.steeredPrompts.get(promptId)?.controller.abort();
    this.steeredPrompts.delete(promptId);
  }

  private registerTurnHooks(): void {
    let pending: { readonly turnId: number; readonly origin: PromptOrigin; readonly startBlocked: boolean; readonly promptOnly: boolean } | undefined;
    let startedTurnId: number | undefined;
    const promptTextOf = (message: UserMessage | undefined, origin: PromptOrigin): string | undefined =>
      message === undefined
        ? undefined
        : turnPromptText(message.content.filter((part) => !isUserPromptSubmitHookPart(part)), origin);
    const matches = (agentId: string): boolean => agentId === this.scopeContext.agentId;
    const loop = this.instantiation.invokeFunction((accessor) => accessor.get(IAgentLoopService));

    this._register(onLoopEvent(this.eventBus, 'turn.started', (event, envelope) => {
      if (!matches(envelope.agentId)) return;
      pending = {
        turnId: event.turnId,
        origin: (event.origin as PromptOrigin | undefined) ?? USER_PROMPT_ORIGIN,
        startBlocked: event.startBlocked === true,
        promptOnly: event.promptOnly === true,
      };
      if (startedTurnId === event.turnId) startedTurnId = undefined;
    }));
    this._register(onLoopEvent(this.eventBus, 'turn.resumed', (event, envelope) => {
      if (!matches(envelope.agentId)) return;
      pending = undefined;
      const message = event.trigger === 'continue' ? undefined : loop.loop.state.turn?.message;
      const origin =
        (event.origin as PromptOrigin | undefined) ??
        (message?.attributes?.origin as PromptOrigin | undefined) ??
        USER_PROMPT_ORIGIN;
      startedTurnId = event.turnId;
      this.notifyTurnStarted({ turnId: event.turnId, origin, prompt: promptTextOf(message, origin) });
    }));
    this._register(onLoopEvent(this.eventBus, 'message.appended', (event, envelope) => {
      if (!matches(envelope.agentId)) return;
      if (event.blocked === true || (event.source !== 'normal' && event.source !== 'notify')) return;
      if (startedTurnId === event.turnId) return;
      if (pending?.turnId === event.turnId && pending.startBlocked) return;
      const message = event.message.role === 'user' ? event.message : undefined;
      const origin =
        (message?.attributes?.origin as PromptOrigin | undefined) ??
        pending?.origin ??
        USER_PROMPT_ORIGIN;
      startedTurnId = event.turnId;
      this.notifyTurnStarted({ turnId: event.turnId, origin, prompt: promptTextOf(message, origin) });
    }));
    this._register(onLoopEvent(this.eventBus, 'step.started', (event, envelope) => {
      if (!matches(envelope.agentId)) return;
      if (startedTurnId === event.turnId) return;
      if (pending?.turnId === event.turnId && pending.startBlocked) return;
      const message = loop.loop.state.turn?.id === event.turnId ? loop.loop.state.turn.message : undefined;
      const origin =
        (pending?.turnId === event.turnId ? pending.origin : undefined) ??
        (message?.attributes?.origin as PromptOrigin | undefined) ??
        USER_PROMPT_ORIGIN;
      startedTurnId = event.turnId;
      this.notifyTurnStarted({ turnId: event.turnId, origin, prompt: promptTextOf(message, origin) });
    }));
    this._register(onLoopEvent(this.eventBus, 'turn.ended', (event, envelope) => {
      if (!matches(envelope.agentId)) return;
      for (const promptId of event.promptIds ?? []) this.forgetPrompt(promptId);
      const started = startedTurnId === event.turnId;
      if (started) startedTurnId = undefined;
      if (pending?.turnId === event.turnId) pending = undefined;
      if (!started && !isTurnStartingBlocked(event.outcome)) return;
      const facts = turnEndedFactsOf(event);
      this.notifyTurnEnded(facts.turnId, {
        reason: facts.reason,
        ...(facts.error === undefined ? {} : { error: facts.error }),
      });
    }));
  }

  private notifyTurnStarted({ turnId, origin, prompt }: { readonly turnId: number; readonly origin: PromptOrigin; readonly prompt?: string }): void {
    this.deferredStop = undefined;
    if (origin.kind === 'system_trigger' && origin.name === 'stop_hook') {
      this.stopHookContinuationTurnIds.add(turnId);
    }
    this.fireAndForget(
      'TurnStarted',
      {
        turnId,
        originKind: origin.kind,
        originName: 'name' in origin ? origin.name : undefined,
        prompt,
        ...(isUntitled(this.sessionTitle) && prompt !== undefined ? { sessionTitle: titleFromPromptMetadataText(prompt) } : {}),
      },
      origin.kind,
    );
  }

  private registerLoopHooks(loop: IAgentLoopService): void {
    this._register(
      loop.addLoopHook({
        id: 'externalHooks:step-facts',
        point: 'step.stopping',
        order: -100,
        hook: async (event, signal) => {
          if (event.draft.type === 'aborted') return undefined;
          this.stepFactsByTurn.set(event.turnId, {
            turnId: event.turnId,
            step: event.step,
            firstStepOfTurn: event.step === 1,
            finishReason: event.llm?.finish?.finishReason ?? 'completed',
            usage: event.llm?.usage ?? emptyUsage(),
          });
          const tools = event.tools;
          if (tools.length > 0) {
            try {
              await this.runPostToolBatch(event.turnId, event.step, tools, signal);
            } catch {}
          }
          return undefined;
        },
      }),
    );
  }

  private async runPostToolBatch(
    turnId: number,
    step: number,
    tools: StepStoppingEvent['tools'],
    signal: AbortSignal,
  ): Promise<void> {
    await this.runner.settled();
    if (!this.runner.hasHooksFor('PostToolBatch')) return;
    if (signal.aborted) return;
    const batchSignal = AbortSignal.any([signal, AbortSignal.timeout(POST_TOOL_BATCH_TIMEOUT_MS)]);
    const toolNames = tools.map((item) => item.toolCall.name);
    const results = await this.runner.trigger('PostToolBatch', {
      matcherValue: toolNames.join(','),
      signal: batchSignal,
      cwd: await this.hookCwd(),
      sessionId: this.sessionContext.sessionId,
      inputData: this.withSessionFacts({
        turnId,
        step,
        agentId: this.scopeContext.agentId,
        toolNames,
        tools: tools.map((item) => ({
          toolCallId: item.toolCall.id,
          toolName: item.toolCall.name,
          isError: item.outcome.isError === true,
        })),
      }),
    });
    if (signal.aborted) return;
    const additionalContext = collectAdditionalContext(results);
    if (additionalContext === undefined) return;
    this.loop.remind(
      createUserMessage(
        wrapSystemReminder(`PostToolBatch hook additional context:\n${additionalContext}`),
        { origin: { kind: 'injection', variant: 'post_tool_batch_hook' } as PromptOrigin },
      ),
    );
  }

  private registerFullCompactionHooks(fullCompaction: IAgentFullCompactionService): void {
    this._register(
      fullCompaction.onWillCompact(async (ctx) => {
        await this.runPreCompact(ctx);
        void ctx.promise
          .then((result) => this.notifyPostCompact(ctx, result))
          .catch(() => undefined);
      }),
    );
  }

  private registerTaskHooks(): void {
    this._register(
      this.eventBus.subscribe(TaskStarted, (e) => this.notifyTaskStarted(e.info)),
    );
    this._register(
      onLoopEvent(this.eventBus, 'message.appended', (event) => {
        if (event.blocked === true) return;
        const { message } = event;
        const origin = message?.role === 'user' ? (message.attributes?.origin as PromptOrigin | undefined) : undefined;
        if (origin?.kind === 'task') void this.notifyTaskNotification(origin).catch(() => undefined);
      }),
    );
  }

  private notifyTaskStarted(info: AgentTaskInfo): void {
    this.fireAndForget(
      'TaskStarted',
      {
        taskId: info.taskId,
        kind: info.kind,
        description: info.description,
        status: info.status,
        detached: info.detached,
        startedAt: info.startedAt,
      },
      info.kind,
    );
  }

  private async notifyTaskNotification(origin: TaskOrigin): Promise<void> {
    const task = this.states.get(taskKey).get(origin.taskId);
    if (task === undefined) return;
    const answer = task.kind === 'question'
      ? await this.taskOutputs.readTaskOutputSnapshot(task.taskId, QUESTION_ANSWER_INLINE_BYTES)
      : undefined;
    const notification = buildAgentTaskNotification(
      { ...task, status: origin.status },
      answer === undefined ? undefined : { ...answer, fullOutputAvailable: true },
    );
    this.fireAndForget(
      'Notification',
      {
        sink: 'context',
        notificationType: notification.type,
        title: notification.title,
        body: notification.body,
        severity: notification.severity,
        sourceKind: notification.source_kind,
        sourceId: notification.source_id,
      },
      notification.type,
    );
  }

  private async runPreToolUse(
    context: ToolPrepareContext<unknown, AgentToolContext>,
  ): Promise<ToolDecision | void> {
    await this.runner.settled();
    if (!this.runner.hasHooksFor('PreToolUse')) return;
    context.signal.throwIfAborted();
    const toolInput = isPlainRecord(context.args) ? context.args : {};
    const results = await this.runner.trigger('PreToolUse', {
      matcherValue: context.call.name,
      signal: context.signal,
      cwd: await this.hookCwd(),
      sessionId: this.sessionContext.sessionId,
      inputData: this.withSessionFacts({
        toolName: context.call.name,
        toolInput,
        toolCallId: context.call.id,
      }),
    });
    context.signal.throwIfAborted();
    const block = blockDecision('PreToolUse', results);
    if (block !== undefined) {
      return {
        reject: block.reason,
        result: toolResultDataToReturn(denyToolExecution(block.reason), context.call.name),
      };
    }
    const mutation = updatedInputDecision(results);
    if (mutation.invalid !== undefined) {
      return { reject: `PreToolUse hook returned a malformed updatedInput: ${mutation.invalid}` };
    }
    if (mutation.value !== undefined) return { args: mutation.value };
    return undefined;
  }

  async rewriteToolOutput(
    ctx: ToolDidExecuteContext,
    steerSignal?: AbortSignal,
  ): Promise<AgentToolResultData['output'] | undefined> {
    const output = toolOutputText(ctx.result.output);
    const isError = ctx.result.isError === true;
    const event = isError ? 'PostToolUseFailure' : 'PostToolUse';
    await this.runner.settled();
    if (!this.runner.hasHooksFor(event)) return undefined;
    const payload = {
      toolName: ctx.toolCall.name,
      toolInput: isPlainRecord(ctx.args) ? ctx.args : {},
      toolCallId: ctx.toolCall.id,
      error: isError ? toKimiErrorPayload(output) : undefined,
      toolOutput: isError ? undefined : output.slice(0, 2000),
    };
    if (isError) {
      this.fireAndForget(event, payload, ctx.toolCall.name, ctx.signal);
      return undefined;
    }
    const signal = steerSignal === undefined
      ? ctx.signal
      : AbortSignal.any([ctx.signal, steerSignal]);
    const results = await this.runner.trigger(event, {
      matcherValue: ctx.toolCall.name,
      signal,
      cwd: await this.hookCwd(),
      sessionId: this.sessionContext.sessionId,
      inputData: this.withSessionFacts(payload),
    });
    const mutation = updatedToolOutputDecision(results);
    if (mutation.invalid !== undefined) {
      this.warnHookFailure({
        event,
        sessionId: this.sessionContext.sessionId,
        message: `PostToolUse hook returned a malformed updatedToolOutput: ${mutation.invalid}`,
      });
      return undefined;
    }
    const appended = collectAppendedToolOutputs(results);
    if (appended.invalid !== undefined) {
      this.warnHookFailure({
        event,
        sessionId: this.sessionContext.sessionId,
        message: `PostToolUse hook returned a malformed appendToolOutput: ${appended.invalid}`,
      });
      return undefined;
    }
    let baseOutput: AgentToolResultData['output'] | undefined;
    if (mutation.value !== undefined) {
      const replacedOutput = updatedToolOutputValue(mutation.value);
      if (replacedOutput === undefined) {
        this.warnHookFailure({
          event,
          sessionId: this.sessionContext.sessionId,
          message:
            'PostToolUse hook returned updatedToolOutput content parts that are not valid content parts',
        });
        return undefined;
      }
      baseOutput = replacedOutput;
    }
    if (appended.value === undefined) {
      return baseOutput;
    }
    return appendChunksToToolOutput(baseOutput ?? ctx.result.output, appended.value);
  }

  private notifyTurnEnded(turnId: number, result: Pick<TurnEndedFacts, 'reason' | 'error'>): void {
    const stopHookContinuation = this.stopHookContinuationTurnIds.delete(turnId);
    const facts = this.stepFactsByTurn.get(turnId);
    this.stepFactsByTurn.delete(turnId);
    if (result.reason === 'failed' && result.error !== undefined) {
      this.notifyStopFailure(result.error, new AbortController().signal);
    }
    if (result.reason === 'cancelled') {
      this.fireAndForget('Interrupt', { turnId, reason: 'cancelled' });
    }
    if (result.reason !== 'completed' || facts === undefined) return;
    if (this.loop.loop?.state?.hasPendingWork) {
      this.deferredStop = undefined;
      return;
    }
    const fullCompaction = this.instantiation.invokeFunction((accessor) => accessor.get(IAgentFullCompactionService));
    if (fullCompaction.busy) {
      this.deferredStop = { facts, stopHookContinuation, responseText: lastAssistantText(this.loop.messages()) };
      void fullCompaction.settled().then(() => this.flushDeferredStop());
      return;
    }
    if (this.loop.snapshot().hasPendingRequests) return;
    this.deferredStop = undefined;
    this.enqueueStop(facts, stopHookContinuation, lastAssistantText(this.loop.messages()));
  }

  private flushDeferredStop(): void {
    const deferred = this.deferredStop;
    if (deferred === undefined) return;
    const fullCompaction = this.instantiation.invokeFunction((accessor) => accessor.get(IAgentFullCompactionService));
    if (this.loop.loop?.state?.hasPendingWork || fullCompaction.busy) return;
    this.deferredStop = undefined;
    this.enqueueStop(deferred.facts, deferred.stopHookContinuation, deferred.responseText);
  }

  private enqueueStop(facts: StepFacts, stopHookContinuation: boolean, responseText: string | undefined): void {
    this.stopHookQueue = this.stopHookQueue
      .then(() => this.runStop(facts, stopHookContinuation, responseText))
      .catch((error: unknown) => {
        if (this.stopHookAbortController.signal.aborted) return;
        this.warnHookFailure({
          event: 'Stop',
          sessionId: this.sessionContext.sessionId,
          message: toKimiErrorPayload(error).message,
        });
      });
  }

  private notifyStopFailure(error: unknown, signal: AbortSignal): void {
    const payload = toKimiErrorPayload(error);
    this.fireAndForget(
      'StopFailure',
      {
        errorType: payload.name,
        errorMessage: payload.message,
      },
      payload.name,
      signal,
    );
  }

  private async runStop(
    facts: StepFacts,
    stopHookContinuation: boolean,
    responseText: string | undefined,
  ): Promise<void> {
    const signal = this.stopHookAbortController.signal;
    signal.throwIfAborted();
    await this.runner.settled();
    if (!this.runner.hasHooksFor('Stop')) return;
    await this.wire.flush().catch(() => undefined);

    const block = await this.runner.triggerBlock('Stop', {
      signal,
      cwd: await this.hookCwd(),
      sessionId: this.sessionContext.sessionId,
      inputData: this.withSessionFacts({
        turnId: facts.turnId,
        step: facts.step,
        firstStepOfTurn: facts.firstStepOfTurn,
        finishReason: facts.finishReason,
        usage: facts.usage,
        responseText: responseText ?? null,
        transcriptPath: this.wire.journalPath() ?? null,
        stopHookActive: stopHookContinuation,
      }),
    });
    signal.throwIfAborted();
    const reason = block?.reason;
    if (reason === undefined) return;
    if (stopHookContinuation) return;
    this.loop.notify({
      message: {
        role: 'user',
        content: [{ type: 'text', text: reason }],
        attributes: { origin: { kind: 'system_trigger', name: 'stop_hook' } as PromptOrigin },
      },
    });
  }

  private async runPreCompact(ctx: FullCompactionTask): Promise<void> {
    const signal = ctx.abortController.signal;
    signal.throwIfAborted();
    await this.runner.trigger('PreCompact', {
      matcherValue: ctx.trigger,
      signal,
      cwd: await this.hookCwd(),
      sessionId: this.sessionContext.sessionId,
      inputData: this.withSessionFacts({
        trigger: ctx.trigger,
        tokenCount: ctx.tokenCount,
      }),
    });
    signal.throwIfAborted();
  }

  private notifyPostCompact(ctx: FullCompactionTask, result: CompactionResult): void {
    this.fireAndForget(
      'PostCompact',
      {
        trigger: ctx.trigger,
        estimatedTokenCount: result.tokensAfter,
      },
      ctx.trigger,
    );
  }

}

function isUserPrompt(message: UserMessage): boolean {
  const origin = (message.attributes?.origin as PromptOrigin | undefined) ?? USER_PROMPT_ORIGIN;
  return origin.kind === 'user';
}

function toolOutputText(output: AgentToolResultData['output']): string {
  if (typeof output === 'string') return output;
  return output
    .filter((part): part is Extract<(typeof output)[number], { type: 'text' }> => {
      return typeof part === 'object' && part !== null && part.type === 'text';
    })
    .map((part) => part.text)
    .join('');
}

function appendChunksToToolOutput(
  target: AgentToolResultData['output'],
  chunks: readonly string[],
): AgentToolResultData['output'] {
  const suffix = chunks.map((chunk) => `\n${chunk}`).join('');
  if (typeof target === 'string') {
    return `${target}${suffix}`;
  }
  const nextParts: ContentPart[] = [...target];
  const last = nextParts.at(-1);
  if (last !== undefined && last.type === 'text') {
    nextParts[nextParts.length - 1] = { ...last, text: `${last.text}${suffix}` };
    return nextParts;
  }
  nextParts.push({ type: 'text', text: suffix });
  return nextParts;
}

function updatedToolOutputValue(
  value: string | readonly unknown[],
): AgentToolResultData['output'] | undefined {
  if (typeof value === 'string') return value;
  const parts: ContentPart[] = [];
  for (const item of value) {
    const part = asContentPart(item);
    if (part === undefined) return undefined;
    parts.push(part);
  }
  return parts;
}

function asContentPart(item: unknown): ContentPart | undefined {
  if (!isPlainRecord(item)) return undefined;
  switch (item['type']) {
    case 'text':
      return typeof item['text'] === 'string' ? (item as unknown as ContentPart) : undefined;
    case 'image_url':
      return hasPartUrl(item['imageUrl']) ? (item as unknown as ContentPart) : undefined;
    case 'audio_url':
      return hasPartUrl(item['audioUrl']) ? (item as unknown as ContentPart) : undefined;
    case 'video_url':
      return hasPartUrl(item['videoUrl']) ? (item as unknown as ContentPart) : undefined;
    default:
      return undefined;
  }
}

function hasPartUrl(value: unknown): boolean {
  return isPlainRecord(value) && typeof value['url'] === 'string';
}

function lastAssistantText(history: readonly ContextMessage[]): string | undefined {
  for (let index = history.length - 1; index >= 0; index -= 1) {
    const message = history[index];
    if (message?.role !== 'assistant') continue;
    const text = message.content
      .filter((part): part is Extract<ContentPart, { type: 'text' }> => part.type === 'text')
      .map((part) => part.text)
      .join('');
    return text.length === 0 ? undefined : text;
  }
  return undefined;
}
