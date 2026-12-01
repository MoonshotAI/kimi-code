/* oxlint-disable typescript-eslint/no-unsafe-declaration-merging -- Event2 class+payload-interface declaration merging is the sanctioned event-declaration idiom. */
import { IInstantiationService } from '#/_base/di/instantiation';
import { Service } from '#/_base/di/service';
import { onUnexpectedError } from '#/_base/errors/unexpectedError';
import { isPlainRecord } from '#/_base/utils/canonical-args';
import { IAgentContextMemoryService } from '#/agent/contextMemory/contextMemory';
import { USER_PROMPT_ORIGIN } from '#/agent/contextMemory/types';
import {
  IAgentFullCompactionService,
  type FullCompactionTask,
} from '#/agent/fullCompaction/fullCompaction';
import type { CompactionResult } from '#/agent/fullCompaction/types';
import { IAgentLoopService, type AfterStepContext } from '#/agent/loop/loop';
import { type PromptSubmitContext } from '#/agent/loop/loop';
import { TurnStarted } from '#/agent/loop/turnEvents';
import { TurnEnded } from '#/agent/loop/turnOps';
import { PromptQueued } from '#/agent/prompt/promptEvents';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentStateService } from '#/agent/state/agentState';
import {
  IAgentTaskService,
  type AgentTaskInfo,
  type AgentTaskNotificationContext,
} from '#/agent/task/task';
import { TaskNotified, TaskStarted } from '#/agent/task/taskOps';
import {
  PermissionApprovalRequested,
  PermissionApprovalResolved,
} from '#/agent/toolApproval/toolApprovalService';
import { denyToolExecution } from '#/agent/toolExecutor/beforeToolExecuteEvent';
import { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import type {
  ResolvedToolExecutionHookContext,
  ToolDidExecuteContext,
} from '#/agent/toolExecutor/toolHooks';
import { AgentEvent2 } from '#/app/event/event2';
import { IEventBus } from '#/app/event/eventBus';
import { toKimiErrorPayload } from '#/errors';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { ISessionMetadata } from '#/session/sessionMetadata/sessionMetadata';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { defineState } from '#/state/state';
import type { ExecutableToolResult } from '#/tool/toolContract';

import { IAgentExternalHooksService } from './agentExternalHooks';
import { IExternalHooksRunnerService, type HookExecutionError } from '../app/externalHooksRunner';
import type { HookMatcherValue } from '../internal/types';
import {
  renderUserPromptHookBlockResult,
  renderUserPromptHookResult,
} from '../internal/userPrompt';

export interface HookResultPayload {
  readonly agentId: string;
  readonly turnId?: number;
  readonly hookEvent: string;
  readonly content: string;
  readonly blocked?: boolean;
}

export class HookResult extends AgentEvent2<HookResultPayload> {
  static override readonly type = 'hook.result';
  static override readonly observable = true;
}
export interface HookResult extends HookResultPayload {}

export interface HookResultEvent extends Omit<HookResultPayload, 'agentId'> {
  readonly type: 'hook.result';
}

export const externalHooksStopHookContinuationUsedKey = defineState<boolean>(
  'externalHooks.stopHookContinuationUsed',
  () => false,
);

type StepFacts = Pick<AfterStepContext, 'turnId' | 'step' | 'firstStepOfTurn' | 'finishReason' | 'usage'>;

export class AgentExternalHooksService extends Service implements IAgentExternalHooksService {
  declare readonly _serviceBrand: undefined;

  private readonly stepFactsByTurn = new Map<number, StepFacts>();
  private readonly stopHookContinuationTurnIds = new Set<number>();
  private readonly stopHookAbortController = new AbortController();
  private stopHookQueue: Promise<void> = Promise.resolve();

  constructor(
    @IExternalHooksRunnerService private readonly runner: IExternalHooksRunnerService,
    @IAgentContextMemoryService private readonly context: IAgentContextMemoryService,
    @IEventBus private readonly eventBus: IEventBus,
    @IInstantiationService private readonly instantiation: IInstantiationService,
    @ISessionContext private readonly sessionContext: ISessionContext,
    @ISessionMetadata private readonly sessionMetadata: ISessionMetadata,
    @IAgentStateService private readonly states: IAgentStateService,
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @IEventDispatcher private readonly dispatcher: IEventDispatcher,
  ) {
    super();
    this.states.contributeState(externalHooksStopHookContinuationUsedKey);
    this._register({
      dispose: () => {
        this.stopHookAbortController.abort();
        this.stepFactsByTurn.clear();
        this.stopHookContinuationTurnIds.clear();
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
  }

  private sessionTitle: string | undefined;

  private loop: IAgentLoopService | undefined;

  private hookFailureWarned = false;

  private withSessionFacts(inputData: Record<string, unknown>): Record<string, unknown> {
    return { sessionTitle: this.sessionTitle, ...inputData };
  }

  private get stopHookContinuationUsed(): boolean {
    return this.states.get(externalHooksStopHookContinuationUsedKey);
  }

  private set stopHookContinuationUsed(value: boolean) {
    this.states.set(externalHooksStopHookContinuationUsedKey, value);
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
    void this.dispatcher
      .dispatch(
        new HookResult({
          agentId: this.scopeContext.agentId,
          hookEvent: failure.event,
          content: `A ${failure.event} hook failed to execute: ${failure.message}. Hooks always run on this local machine; check that the hook command works locally. Later hook failures in this session are logged without another warning.`,
        }),
      )
      .catch(onUnexpectedError);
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

    this.registerTaskHooks(
      this.instantiation.invokeFunction((accessor) => accessor.get(IAgentTaskService)),
    );
  }

  private registerToolHooks(toolExecutor: IAgentToolExecutorService): void {
    this._register(
      toolExecutor.onBeforeExecuteTool(async (event) => {
        const reason = await this.runPreToolUse(event);
        if (reason !== undefined) {
          event.veto(denyToolExecution(reason));
        }
      }),
    );
    this._register(
      toolExecutor.hooks.onDidExecuteTool.register('externalHooks', async (ctx, next) => {
        this.notifyPostToolUse(ctx);
        await next();
      }),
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
    this._register(
      loop.hooks.onBeforeSubmitPrompt.register('externalHooks', async (ctx, next) => {
        if (await this.runPromptSubmitHook(ctx)) {
          ctx.block = true;
          return;
        }
        await next();
      }),
    );
    this._register(
      this.eventBus.subscribe(PromptQueued, (e) => {
        this.fireAndForget(
          'UserPromptQueued',
          { promptId: e.promptId, prompt: e.content, queueLength: e.queueLength },
          e.content,
        );
      }),
    );
  }

  private registerTurnHooks(): void {
    this._register(this.eventBus.subscribe(TurnStarted, (e) => this.notifyTurnStarted(e)));
    this._register(this.eventBus.subscribe(TurnEnded, (e) => this.notifyTurnEnded(e)));
  }

  private notifyTurnStarted(event: TurnStarted): void {
    if (event.origin.kind === 'system_trigger' && event.origin.name === 'stop_hook') {
      this.stopHookContinuationTurnIds.add(event.turnId);
    }
    this.fireAndForget(
      'TurnStarted',
      {
        turnId: event.turnId,
        originKind: event.origin.kind,
        originName: 'name' in event.origin ? event.origin.name : undefined,
        prompt: event.prompt,
      },
      event.origin.kind,
    );
  }

  private registerLoopHooks(loop: IAgentLoopService): void {
    this.loop = loop;
    this._register(
      loop.hooks.onDidFinishStep.register('externalHooks', async (ctx, next) => {
        await next();
        this.stepFactsByTurn.set(ctx.turnId, {
          turnId: ctx.turnId,
          step: ctx.step,
          firstStepOfTurn: ctx.firstStepOfTurn,
          finishReason: ctx.finishReason,
          usage: ctx.usage,
        });
      }),
    );
  }

  private registerFullCompactionHooks(fullCompaction: IAgentFullCompactionService): void {
    this._register(
      fullCompaction.hooks.onWillCompact.register('externalHooks', async (ctx, next) => {
        await this.runPreCompact(ctx);
        void ctx.promise
          .then((result) => this.notifyPostCompact(ctx, result))
          .catch(() => undefined);
        await next();
      }),
    );
  }

  private registerTaskHooks(_tasks: IAgentTaskService): void {
    this._register(
      this.eventBus.subscribe(TaskNotified, (e) => {
        const { type: _type, time: _time, ...ctx } = e;
        this.notifyTaskNotification(ctx);
      }),
    );
    this._register(this.eventBus.subscribe(TaskStarted, (e) => this.notifyTaskStarted(e.info)));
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

  private async runPreToolUse(ctx: ResolvedToolExecutionHookContext): Promise<string | undefined> {
    ctx.signal.throwIfAborted();
    const toolInput = isPlainRecord(ctx.args) ? ctx.args : {};
    const block = await this.runner.triggerBlock('PreToolUse', {
      matcherValue: ctx.toolCall.name,
      signal: ctx.signal,
      cwd: await this.hookCwd(),
      sessionId: this.sessionContext.sessionId,
      inputData: this.withSessionFacts({
        toolName: ctx.toolCall.name,
        toolInput,
        toolCallId: ctx.toolCall.id,
      }),
    });
    ctx.signal.throwIfAborted();
    return block?.reason;
  }

  private notifyPostToolUse(ctx: ToolDidExecuteContext): void {
    const output = toolOutputText(ctx.result.output);
    const isError = ctx.result.isError === true;
    this.fireAndForget(
      isError ? 'PostToolUseFailure' : 'PostToolUse',
      {
        toolName: ctx.toolCall.name,
        toolInput: isPlainRecord(ctx.args) ? ctx.args : {},
        toolCallId: ctx.toolCall.id,
        error: isError ? toKimiErrorPayload(output) : undefined,
        toolOutput: isError ? undefined : output.slice(0, 2000),
      },
      ctx.toolCall.name,
      ctx.signal,
    );
  }

  private async runPromptSubmitHook(ctx: PromptSubmitContext): Promise<boolean> {
    if ((ctx.promptMessage.origin ?? USER_PROMPT_ORIGIN).kind !== 'user') return false;

    const { signal } = ctx;
    const input = ctx.promptMessage.content;
    signal.throwIfAborted();
    const results = await this.runner.trigger('UserPromptSubmit', {
      matcherValue: input,
      signal,
      cwd: await this.hookCwd(),
      sessionId: this.sessionContext.sessionId,
      inputData: this.withSessionFacts({ prompt: input, isSteer: ctx.isSteer }),
    });
    signal.throwIfAborted();

    const block = renderUserPromptHookBlockResult(results);
    if (block !== undefined) {
      this.context.append({
        role: 'assistant',
        content: [{ type: 'text', text: block.text }],
        toolCalls: [],
        origin: { kind: 'hook_result', event: block.event, blocked: true },
      });
      void this.dispatcher
        .dispatch(
          new HookResult({
            agentId: this.scopeContext.agentId,
            hookEvent: block.event,
            content: block.message,
            blocked: true,
          }),
        )
        .catch(onUnexpectedError);
      return true;
    }

    const append = renderUserPromptHookResult(results);
    if (append !== undefined) {
      ctx.hookParts.push(...append.parts);
      for (const message of append.messages) {
        void this.dispatcher
          .dispatch(
            new HookResult({
              agentId: this.scopeContext.agentId,
              hookEvent: append.event,
              content: message,
            }),
          )
          .catch(onUnexpectedError);
      }
    }
    return false;
  }

  private notifyTurnEnded(event: TurnEnded): void {
    const stopHookContinuation = this.stopHookContinuationTurnIds.delete(event.turnId);
    const facts = this.stepFactsByTurn.get(event.turnId);
    this.stepFactsByTurn.delete(event.turnId);
    if (event.reason === 'failed' && event.error !== undefined) {
      this.notifyStopFailure(event.error, new AbortController().signal);
    }
    if (event.reason === 'cancelled') {
      this.fireAndForget('Interrupt', { turnId: event.turnId, reason: 'cancelled' });
    }
    if (event.reason !== 'completed' || facts === undefined) return;
    if (this.loop === undefined || this.loop.snapshot().hasPendingRequests) return;
    this.stopHookQueue = this.stopHookQueue
      .then(() => this.runStop(facts, stopHookContinuation))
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

  private async runStop(facts: StepFacts, stopHookContinuation: boolean): Promise<void> {
    const signal = this.stopHookAbortController.signal;
    signal.throwIfAborted();
    if (stopHookContinuation && this.stopHookContinuationUsed) return;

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
        stopHookActive: stopHookContinuation,
      }),
    });
    signal.throwIfAborted();
    const reason = block?.reason;
    if (reason === undefined) return;
    this.stopHookContinuationUsed = true;
    this.loop?.notify({
      message: {
        role: 'user',
        content: [{ type: 'text', text: reason }],
        toolCalls: [],
        origin: { kind: 'system_trigger', name: 'stop_hook' },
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

  private notifyTaskNotification(ctx: AgentTaskNotificationContext): void {
    const signal = new AbortController().signal;
    this.fireAndForget('Notification', { sink: 'context', ...ctx }, ctx.notificationType, signal);
  }
}

function toolOutputText(output: ExecutableToolResult['output']): string {
  if (typeof output === 'string') return output;
  return output
    .filter((part): part is Extract<(typeof output)[number], { type: 'text' }> => {
      return typeof part === 'object' && part !== null && part.type === 'text';
    })
    .map((part) => part.text)
    .join('');
}
