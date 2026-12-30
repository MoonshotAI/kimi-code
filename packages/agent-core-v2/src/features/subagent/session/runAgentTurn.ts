import { randomUUID } from 'node:crypto';

import { APIProviderRateLimitError, isProviderRateLimitError } from '#/features/providerCatalog/catalog/errors';

import { userCancellationReason } from '#/_base/utils/abort';
import type { IDisposable } from '#/_base/di/lifecycle';
import type { IAgentScopeHandle } from '#/_base/di/scope';
import { codePointBoundaryStart } from '@moonshot-ai/core/utils/code-points';
import { IEventBus } from '#/app/event/eventBus';
import type { ContextMessage, PromptOrigin } from '#/agent/contextMemory/types';
import { IAgentTaskService } from '#/features/task/agent/task';
import { TaskTerminatedNotice } from '#/features/task/agent/taskOps';
import { Error2, ErrorCodes, fromErrorPayload, toKimiErrorPayload, type KimiErrorPayload } from '#/errors';
import {
  IAgentLoopService,
  isMaxStepsExceededError,
  type TurnResult,
} from '#/agent/loop/loop';
import { AgentLoopEvent, onLoopEvent } from '#/agent/loop/agentLoopEvent';
import { agentContextOf } from '#/agent/scopeContext/scopeContext';
import { ISessionUsageService } from '#/features/usage/session/sessionUsage';

import type { AgentRunCompletion, AgentRunHandle, AgentRunRequest } from './subagent';

export const AGENT_RUN_PROMPT_ORIGIN: PromptOrigin = {
  kind: 'system_trigger',
  name: 'subagent',
};

const SUBAGENT_MAX_TOKENS_ERROR =
  'Subagent turn failed before completing its final summary: reason=max_tokens';

const PARTIAL_OUTPUT_MAX_CHARS = 32 * 1024;
const PARTIAL_OUTPUT_TRUNCATED_MARKER = '[earlier text truncated]';

type CompletedTurnResult = Extract<TurnResult, { readonly type: 'completed' }>;

export interface RunAgentTurnOptions {
  readonly signal: AbortSignal;
  readonly onReady?: () => void;
}

export async function runAgentTurn(
  target: IAgentScopeHandle,
  request: AgentRunRequest,
  options: RunAgentTurnOptions,
): Promise<AgentRunHandle> {
  options.signal.throwIfAborted();
  const loop = target.accessor.get(IAgentLoopService);
  const bus = target.accessor.get(IEventBus);
  if (request.kind === 'retry') {
    await loop.ready();
    options.signal.throwIfAborted();
    const output = collectLoopOutput(bus, options.onReady);
    const completion = watchRunCompletion(target, options.signal, {
      retry: () => loop.retry(),
    }).finally(() => {
      output.dispose();
    });
    return { agentId: target.id, completion, partialOutput: () => output.text() };
  }

  const output = collectRunOutput(bus);
  const id = randomUUID();
  let boundTurnId: number | undefined;
  let sawInput = false;
  let sawOutputStep = false;
  let endedWithoutOutput = false;
  let readyNotified = false;
  const bindTurn = (turnId: number): void => {
    if (boundTurnId !== undefined) return;
    boundTurnId = turnId;
    output.bind(turnId);
  };
  const markReady = (): void => {
    if (readyNotified) return;
    readyNotified = true;
    options.onReady?.();
  };
  const bindingSubscription = bus.subscribe(AgentLoopEvent, (envelope) => {
    const event = envelope.event;
    if (event.type === 'turn.started') {
      if (event.promptIds.includes(id)) bindTurn(event.turnId);
      return;
    }
    if (event.type === 'message.appended' && (event.source === 'normal' || event.source === 'notify')) {
      if (event.promptId === id) {
        bindTurn(event.turnId);
        if (event.blocked !== true) sawInput = true;
      }
      return;
    }
    if (event.type === 'step.started' && boundTurnId !== undefined && event.turnId === boundTurnId) {
      sawOutputStep = true;
      markReady();
      return;
    }
    if (event.type === 'turn.ended' && boundTurnId !== undefined && event.turnId === boundTurnId && !sawOutputStep) {
      if (
        !sawInput &&
        event.outcome.type === 'aborted' &&
        event.promptIds?.includes(id) !== true
      ) {
        boundTurnId = undefined;
        return;
      }
      endedWithoutOutput = true;
      return;
    }
    if (event.type === 'prompt.canceled' && event.canceled && event.promptId === id && !sawOutputStep) {
      endedWithoutOutput = true;
    }
  });
  try {
    await loop.ready();
    options.signal.throwIfAborted();
    loop.submit({
      role: 'user',
      content: [{ type: 'text', text: request.prompt }],
      attributes: { promptId: id, origin: AGENT_RUN_PROMPT_ORIGIN },
    });
  } catch (error) {
    bindingSubscription.dispose();
    output.dispose();
    throw error;
  }

  const completion = watchRunCompletion(target, options.signal, {
    promptId: id,
    initialResult: () => loop.promptSnapshot(id)?.result,
    endedWithoutOutput: () => endedWithoutOutput,
  }).finally(() => {
    bindingSubscription.dispose();
    output.dispose();
  });
  void completion.catch(() => {});
  return { agentId: target.id, completion, partialOutput: () => output.text() };
}

interface WatchRunCompletionOptions {
  readonly promptId?: string;
  readonly initialResult?: () => TurnResult | undefined;
  readonly endedWithoutOutput?: () => boolean;
  readonly retry?: () => Promise<TurnResult | undefined>;
}

function watchRunCompletion(
  target: IAgentScopeHandle,
  signal: AbortSignal,
  options: WatchRunCompletionOptions,
): Promise<AgentRunCompletion> {
  const loop = target.accessor.get(IAgentLoopService);
  const tasks = target.accessor.get(IAgentTaskService);
  const bus = target.accessor.get(IEventBus);
  return new Promise<AgentRunCompletion>((resolve, reject) => {
    const subscriptions: IDisposable[] = [];
    let disposed = false;
    let abortCleanup: Promise<void> | undefined;
    let retriedResult: TurnResult | undefined;
    let retryFinished = options.retry === undefined;

    const dispose = (): void => {
      if (disposed) return;
      disposed = true;
      signal.removeEventListener('abort', onAbort);
      for (const subscription of subscriptions.splice(0)) subscription.dispose();
    };

    const onAbort = (): void => {
      const reason = signal.reason ?? userCancellationReason();
      loop.cancel(undefined, reason, { continue: false });
      abortCleanup ??= stopChildTasks(tasks, loop, reason);
      void evaluate();
    };

    const rejectUnlaunchedPrompt = (): boolean => {
      if (options.promptId === undefined) return false;
      const snapshot = loop.promptSnapshot(options.promptId);
      if (snapshot === undefined) return false;
      const terminalWithoutLaunch =
        snapshot.turnId === undefined &&
        (snapshot.state === 'blocked' || snapshot.state === 'failed' || snapshot.state === 'cancelled');
      if (snapshot.state !== 'blocked' && !terminalWithoutLaunch && options.endedWithoutOutput?.() !== true) return false;
      dispose();
      reject(new Error2(ErrorCodes.INTERNAL, 'Agent turn could not be started'));
      return true;
    };

    const evaluate = async (): Promise<void> => {
      if (disposed) return;
      try {
        if (signal.aborted) {
          const reason = signal.reason ?? userCancellationReason();
          abortCleanup ??= stopChildTasks(tasks, loop, reason);
          await abortCleanup;
          await stopChildTasks(tasks, loop, reason);
          await loop.settled().catch(() => undefined);
          await stopChildTasks(tasks, loop, reason);
          if (disposed) return;
          dispose();
          resolve(rejectedRun(reason));
          return;
        }
        if (rejectUnlaunchedPrompt()) return;
        if (!retryFinished || hasPendingWork(loop, tasks)) return;
        const last = await loop.settled();
        if (disposed) return;
        if (signal.aborted) {
          void evaluate();
          return;
        }
        if (hasPendingWork(loop, tasks)) return;
        if (rejectUnlaunchedPrompt()) return;
        const first = options.initialResult?.() ?? retriedResult ?? last;
        const completion = summarizeRun(target, loop, first, last);
        dispose();
        resolve(completion);
      } catch (error) {
        if (disposed) return;
        dispose();
        resolve(rejectedRun(error));
      }
    };

    subscriptions.push(
      bus.subscribe(AgentLoopEvent, (envelope) => {
        const event = envelope.event;
        if (event.type === 'turn.ended' && event.continuation === 'turn') return;
        if (event.type === 'prompt.canceled' && !event.canceled) return;
        if (event.type !== 'turn.ended' && event.type !== 'prompt.canceled') return;
        void evaluate();
      }),
      bus.subscribe(TaskTerminatedNotice, () => {
        void evaluate();
      }),
      tasks.onDidChangeTask(() => {
        void evaluate();
      }),
    );
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });

    if (options.retry !== undefined) {
      void options.retry().then((result) => {
        retriedResult = result;
        retryFinished = true;
        if (disposed) return;
        if (result === undefined) {
          dispose();
          reject(new Error2(ErrorCodes.INTERNAL, 'Agent turn could not be started'));
          return;
        }
        void evaluate();
      }, (error: unknown) => {
        if (disposed) return;
        dispose();
        resolve(rejectedRun(error));
      });
    }
    void evaluate();
  });
}

async function rejectedRun(reason: unknown): Promise<AgentRunCompletion> {
  if (reason instanceof Error) throw reason;
  const controller = new AbortController();
  controller.abort(reason);
  controller.signal.throwIfAborted();
  throw new Error('Agent turn failed');
}

function hasPendingWork(loop: IAgentLoopService, tasks: IAgentTaskService): boolean {
  return loop.snapshot().hasPendingRequests || tasks.list(true).length > 0;
}

function summarizeRun(
  target: IAgentScopeHandle,
  loop: IAgentLoopService,
  first: TurnResult | undefined,
  last: TurnResult | undefined,
): AgentRunCompletion {
  const initial = first ?? last;
  if (initial === undefined) {
    throw new Error2(ErrorCodes.INTERNAL, 'Agent turn could not be started');
  }
  const fallback = classifyTurnResult(initial);
  const result = last === undefined ? fallback : classifyTurnResult(last);
  const summary = latestAssistantText(loop.messages());
  const stopReason = result.stopReason;
  if (summary.trim().length === 0) {
    throw new Error2(
      ErrorCodes.AGENT_NO_FINAL_MESSAGE,
      noFinalMessageError(stopReason),
      stopReason === undefined ? undefined : { details: { stopReason } },
    );
  }
  const usage = target.accessor.get(ISessionUsageService)?.status(agentContextOf(target)).total;
  return { summary, usage, stopReason };
}

async function stopChildTasks(
  tasks: IAgentTaskService,
  loop: IAgentLoopService,
  reason: unknown,
): Promise<void> {
  const active = tasks.list(true);
  if (active.length === 0) return;
  loop.suppressTaskNotifications(active.map((task) => task.taskId));
  const message = toRunError(reason).message;
  await Promise.all(active.map((task) => tasks.stop(task.taskId, message)));
}

function classifyTurnResult(result: TurnResult): CompletedTurnResult {
  switch (result.type) {
    case 'completed':
      if (result.truncated) {
        throw new Error2(ErrorCodes.AGENT_MAX_TOKENS_EXCEEDED, SUBAGENT_MAX_TOKENS_ERROR);
      }
      return result;
    case 'failed':
    case 'blocked': {
      const error = result.error;
      if (isProviderRateLimitError(error)) throw toRunError(error);
      const payload = toKimiErrorPayload(error);
      if (payload.code === ErrorCodes.PROVIDER_RATE_LIMIT) {
        throw providerRateLimitErrorFromPayload(payload);
      }
      if (isMaxStepsExceededError(error)) {
        throw maxStepsErrorFromPayload(payload);
      }
      throw toRunError(error);
    }
    case 'cancelled':
      throw toRunError(result.reason ?? userCancellationReason());
  }
}

function noFinalMessageError(stopReason: string | undefined): string {
  const base = 'Subagent turn ended without a final message';
  return stopReason === undefined ? `${base}.` : `${base} (stop reason: ${stopReason}).`;
}

function maxStepsErrorFromPayload(payload: KimiErrorPayload): Error2 {
  const maxSteps = payload.details?.['maxSteps'];
  const cap = typeof maxSteps === 'number' ? ` (maxSteps=${String(maxSteps)})` : '';
  return new Error2(
    ErrorCodes.LOOP_MAX_STEPS_EXCEEDED,
    `Subagent hit the per-turn step cap${cap} before finishing its handoff.`,
    typeof maxSteps === 'number' ? { details: { maxSteps } } : undefined,
  );
}

function toRunError(error: unknown): Error {
  if (error instanceof Error) return error;
  if (error === undefined || error === null) return new Error('Agent turn failed');
  if (typeof error === 'string') return new Error(error);
  return fromErrorPayload(toKimiErrorPayload(error));
}

function providerRateLimitErrorFromPayload(error: KimiErrorPayload): APIProviderRateLimitError {
  const requestId =
    typeof error.details?.['requestId'] === 'string' ? error.details['requestId'] : null;
  const statusCode = error.details?.['statusCode'];
  return new APIProviderRateLimitError(error.message, requestId, null, null, {
    statusCode: typeof statusCode === 'number' ? statusCode : undefined,
  });
}

function latestAssistantText(messages: readonly ContextMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!;
    if (message.role !== 'assistant') continue;
    return contentText(message.content);
  }
  return '';
}

function contentText(content: ContextMessage['content']): string {
  if (typeof content === 'string') return content;
  return content
    .filter((part): part is Extract<(typeof content)[number], { type: 'text' }> => part.type === 'text')
    .map((part) => part.text)
    .join('');
}

interface RunOutputCollector extends IDisposable {
  bind(turnId: number | undefined): void;
  text(): string;
}

interface LoopOutputCollector extends IDisposable {
  text(): string;
}

function collectLoopOutput(bus: IEventBus, onReady?: () => void): LoopOutputCollector {
  const text = new RunText();
  let ready = false;
  const subscriptions = [
    onLoopEvent(bus, 'step.started', () => {
      text.startStep();
      if (ready) return;
      ready = true;
      onReady?.();
    }),
    onLoopEvent(bus, 'llm.delta.part', (event) => {
      if (event.part.type !== 'text') return;
      text.append(event.part.text);
    }),
    onLoopEvent(bus, 'llm.retry', (event) => {
      if (event.reason === 'recovery') return;
      text.discardStep();
    }),
  ];
  return {
    text: () => text.render(),
    dispose() {
      for (const subscription of subscriptions.splice(0)) subscription.dispose();
    },
  };
}

function collectRunOutput(bus: IEventBus): RunOutputCollector {
  const turns = new Map<number, RunText>();
  let bound = false;
  let boundTurnId: number | undefined;
  const textOf = (turnId: number): RunText | undefined => {
    if (bound && turnId !== boundTurnId) return undefined;
    let text = turns.get(turnId);
    if (text === undefined) {
      text = new RunText();
      turns.set(turnId, text);
    }
    return text;
  };
  const subscriptions = [
    onLoopEvent(bus, 'step.started', (event) => {
      textOf(event.turnId)?.startStep();
    }),
    onLoopEvent(bus, 'llm.delta.part', (event) => {
      if (event.part.type !== 'text') return;
      textOf(event.turnId)?.append(event.part.text);
    }),
    onLoopEvent(bus, 'llm.retry', (event) => {
      if (event.reason === 'recovery') return;
      textOf(event.turnId)?.discardStep();
    }),
  ];
  return {
    bind(turnId) {
      bound = true;
      boundTurnId = turnId;
      for (const id of turns.keys()) {
        if (id !== turnId) turns.delete(id);
      }
    },
    text() {
      return boundTurnId === undefined ? '' : (turns.get(boundTurnId)?.render() ?? '');
    },
    dispose() {
      for (const subscription of subscriptions.splice(0)) subscription.dispose();
    },
  };
}

class RunText {
  private readonly steps: string[] = [];
  private length = 0;
  private truncated = false;

  startStep(): void {
    this.steps.push('');
  }

  append(delta: string): void {
    if (this.steps.length === 0) this.steps.push('');
    this.steps[this.steps.length - 1] += delta;
    this.length += delta.length;
    if (this.length > PARTIAL_OUTPUT_MAX_CHARS * 2) {
      this.dropHead(this.length - PARTIAL_OUTPUT_MAX_CHARS);
    }
  }

  discardStep(): void {
    const last = this.steps.length - 1;
    if (last < 0) return;
    this.length -= this.steps[last]!.length;
    this.steps[last] = '';
  }

  render(): string {
    const text = this.steps
      .map((step) => step.trim())
      .filter((step) => step.length > 0)
      .join('\n\n');
    const start = codePointBoundaryStart(text, Math.max(0, text.length - PARTIAL_OUTPUT_MAX_CHARS));
    const kept = text.slice(start);
    if (kept.length === 0 || (!this.truncated && start === 0)) return kept;
    return `${PARTIAL_OUTPUT_TRUNCATED_MARKER}\n${kept}`;
  }

  private dropHead(excess: number): void {
    this.truncated = true;
    let remaining = excess;
    while (this.steps.length > 1 && this.steps[0]!.length <= remaining) {
      const dropped = this.steps.shift()!;
      remaining -= dropped.length;
      this.length -= dropped.length;
    }
    if (remaining === 0) return;
    const first = this.steps[0]!;
    const start = codePointBoundaryStart(first, Math.min(remaining, first.length));
    this.steps[0] = first.slice(start);
    this.length -= start;
  }
}
