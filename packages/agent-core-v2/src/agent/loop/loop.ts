import { createDecorator } from '#/_base/di/instantiation';
import type { IDisposable } from '#/_base/di/lifecycle';
import { Error2, isError2, type Error2Options } from '#/_base/errors/errors';
import type { ContextMessage } from '#/agent/contextMemory/types';
import type { AgentTaskInfo } from '#/agent/task/types';
import type { FinishReason, LlmTiming } from '@moonshot-ai/core/llm/response';
import type { ContentPart, Message, TextPart, ToolCall, ToolDescription as Tool, UserMessage } from '@moonshot-ai/core/llm/message';
import type { TokenUsage } from '@moonshot-ai/core/llm/usage';
import type { Hooks } from '#/hooks';
import type { LlmRequestModel } from '@moonshot-ai/core/llm/request';
import type { FullLoopLlmRequester } from '@moonshot-ai/core/loop/request';
import type {
  BindAgentInput,
  EffectiveProfileReader,
  ProfileBindingSnapshot,
  ProfileSetModelResult,
  ProfileUpdateData,
  ResolvedAgentProfile,
  SystemPromptContext,
  ApplyProfileOptions,
} from '#/agent/profile/profile';
import { LoopErrors } from './errors';
import type { ToolCompletionFactory } from '@moonshot-ai/core/loop/tool/outcome';
import type { ToolCallOutcome } from '@moonshot-ai/core/loop/contract/outcome';
import type { LoopHooks } from '@moonshot-ai/core/loop/contract/hook';
import type { LoopGate, LoopHold, LoopHoldKind, QuiesceAndCloseOptions } from '@moonshot-ai/core/loop/contract/hold';
import type { Loop } from '@moonshot-ai/core/loop/create-loop';
export interface AgentActivityRetrySnapshot {
  readonly failedAttempt: number;
  readonly nextAttempt: number;
  readonly maxAttempts: number;
  readonly delayMs: number;
  readonly errorName?: string;
  readonly statusCode?: number;
}

export interface AgentActivityToolCallSnapshot {
  readonly toolCallId: string;
  readonly name: string;
}

export interface AgentActivityTurnSnapshot {
  readonly turnId: number;
  readonly phase: 'running' | 'tool_call' | 'retrying';
  readonly step: number;
  readonly stepId?: string;
  readonly ending: boolean;
  readonly endingReason?: 'aborted';
  readonly retry?: AgentActivityRetrySnapshot;
  readonly activeToolCalls: readonly AgentActivityToolCallSnapshot[];
  readonly usage?: TokenUsage;
  readonly timing?: LlmTiming;
  readonly providerFinishReason?: FinishReason;
  readonly rawFinishReason?: string;
  readonly since?: number;
}

export interface AgentActivitySnapshot {
  readonly turn?: AgentActivityTurnSnapshot;
}

export interface LoopSnapshot {
  readonly state: 'idle' | 'running';
  readonly activeTurnId?: number;
  readonly activePromptId?: string;
  readonly queue: readonly UserMessage[];
  readonly notificationCount: number;
  readonly paused: boolean;
  readonly hasPendingRequests: boolean;
  readonly turn?: AgentActivityTurnSnapshot;
  readonly activeRequestId?: string;
}

export type LoopErrorCode = (typeof LoopErrors.codes)[keyof typeof LoopErrors.codes];

export class LoopError extends Error2 {
  constructor(code: LoopErrorCode, message: string, options?: Error2Options) {
    super(code, message, options);
    this.name = 'LoopError';
  }
}

export function createMaxStepsExceededError(maxSteps: number, message?: string): LoopError {
  return new LoopError(
    LoopErrors.codes.LOOP_MAX_STEPS_EXCEEDED,
    message ??
      `Turn exceeded maxSteps=${maxSteps}. If max_steps_per_turn is too small, raise it in config.toml (loop_control.max_steps_per_turn), or run "/update-config" to update it, then "/reload".`,
    { details: { maxSteps } },
  );
}

export function isMaxStepsExceededError(error: unknown): boolean {
  return isError2(error) && error.code === LoopErrors.codes.LOOP_MAX_STEPS_EXCEEDED;
}

export interface BeforeStepContext {
  readonly turnId: number;
  readonly step: number;
  readonly firstStepOfTurn: boolean;
  readonly signal: AbortSignal;
}

export interface AfterStepTool {
  readonly toolCall: ToolCall;
  readonly outcome: ToolCallOutcome;
  readonly result?: {
    readonly output: string | readonly ContentPart[];
    readonly isError?: boolean;
    readonly note?: string;
    readonly durationMs?: number;
    readonly stopTurn?: boolean;
    readonly stopTurnReason?: string;
  };
}

export interface AfterStepContext extends BeforeStepContext {
  readonly usage: TokenUsage;
  readonly finishReason: FinishReason;
  readonly tools: readonly AfterStepTool[];
  stopTurn: boolean;
  stopReason?: string;
}

export interface LoopErrorContext {
  readonly turnId: number;
  readonly step?: number;
  readonly stepId?: string;
  readonly signal: AbortSignal;
  readonly error: unknown;
  retry(): void;
}

export interface LoopErrorHandler {
  readonly id: string;
  match(context: LoopErrorContext): boolean;
  handle(context: LoopErrorContext): Promise<boolean | undefined>;
}

export interface LoopErrorHandlerRegistrationOptions {
  readonly before?: string;
  readonly after?: string;
}

export type LoopRunResult =
  | {
      readonly type: 'completed';
      readonly steps: number;
      readonly truncated: boolean;
      readonly stopReason?: string;
    }
  | {
      readonly type: 'failed';
      readonly steps: number;
      readonly error: unknown;
    }
  | {
      readonly type: 'cancelled';
      readonly steps: number;
      readonly reason: unknown;
    };

export type TurnResult = LoopRunResult;

export interface Turn {
  readonly id?: number;
  readonly state?: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
  readonly signal: AbortSignal;
  readonly ready: Promise<void>;
  readonly result: Promise<LoopRunResult>;
  cancel(reason?: unknown): boolean;
}

export interface LoopSubmitResult {
  readonly id: string;
  readonly acceptedAs: 'turn' | 'steer' | 'queue';
}

export interface LoopSuspensionBarrier {
  hasPendingWork(): boolean;
  hasUserContinuation(): boolean;
  ownsPrompt(promptId: string): boolean;
  cancel(promptId: string | undefined, reason?: unknown): boolean;
  settled(): Promise<void>;
}

export interface LoopCancelTarget {
  readonly turnId?: number;
  readonly promptId?: string;
}

export interface LoopCancelOptions {
  readonly continue?: boolean;
}

export type PromptState =
  | 'pending'
  | 'running'
  | 'steered'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'blocked';

export type TerminalPromptState = Extract<PromptState, 'completed' | 'failed' | 'cancelled' | 'blocked'>;

export interface PromptCompletion {
  readonly promptId: string;
  readonly result: TurnResult | undefined;
  readonly state: TerminalPromptState;
}

export interface PromptSnapshot {
  readonly id: string;
  readonly userMessageId: string;
  readonly createdAt: string;
  readonly state: PromptState;
  readonly message: ContextMessage;
  readonly turnId?: number;
  readonly result?: TurnResult;
}

export interface PromptLaunchOutcome {
  readonly snapshot: PromptSnapshot;
  readonly turn?: Turn;
}

export type PromptWaitMode = 'launched' | 'completed' | 'settled' | 'launched-or-completed';

export interface PromptWaitOptions {
  readonly signal?: AbortSignal;
}

export interface PromptPayload {
  readonly input: readonly ContentPart[];
  readonly promptId?: string;
  readonly rejectIfBusy?: boolean;
}

export interface PromptAdmission {
  readonly cancellation?: unknown;
  dispose(): void;
}

export interface PromptLaunchResult {
  readonly turn_id: number;
}

export interface SteerResult {
  readonly turn_id?: number;
  readonly prompt_id: string;
  readonly created_at: string;
  readonly state: 'running' | 'queued' | 'blocked';
  readonly steered?: boolean;
}

export interface PromptSubmitContext {
  readonly promptMessage: ContextMessage;
  readonly isSteer: boolean;
  readonly hookParts: TextPart[];
  readonly signal: AbortSignal;
  block: boolean;
}

export interface LoopNotify {
  readonly message?: ContextMessage;
  readonly bypassMaxSteps?: boolean;
  readonly onConsume?: () => void;
  readonly onDrop?: () => void;
}

export type LoopNotifyMessage = UserMessage;

export interface LoopNotifyHandle {
  readonly dropped: boolean;
  drop(): void;
}

export interface LoopDetachedTask {
  readonly taskId: string;
  readonly toolCallId: string;
  info(): AgentTaskInfo;
  readonly completion: ToolCompletionFactory;
}

export interface LoopRequestContent {
  readonly systemPrompt: string;
  readonly tools: readonly Tool[];
  readonly messages: readonly Message[];
}

export interface IAgentLoopSeed {
  readonly _serviceBrand: undefined;
  readonly initialTools?: readonly Tool[];
}

export const IAgentLoopSeed = createDecorator<IAgentLoopSeed>('agentLoopSeed');

export interface IAgentLoopService extends EffectiveProfileReader {
  readonly _serviceBrand: undefined;

  readonly requester: FullLoopLlmRequester;

  readonly loop: Loop;

  resolveMaxOutputTokens(maxOutputSize?: number): LlmRequestModel['maxOutputTokens'];

  ready(): Promise<void>;

  beforeStart(id: string, task: () => Promise<void> | void): IDisposable;

  readonly hasPersistedState: boolean;

  baselineTools(): readonly Tool[];

  settledTools(): readonly Tool[] | undefined;

  bindingSnapshot(): ProfileBindingSnapshot;

  setProfile(profile: ProfileBindingSnapshot): Promise<void>;

  bindProfile(input: BindAgentInput): Promise<void>;

  applyBindingSnapshot(profile: ProfileBindingSnapshot): Promise<void>;

  applyProfile(profile: ResolvedAgentProfile, options?: ApplyProfileOptions): Promise<void>;

  useProfile(profile: ResolvedAgentProfile, context: SystemPromptContext): void;

  update(changed: ProfileUpdateData): void;

  setModel(model: string): Promise<ProfileSetModelResult>;

  setThinking(level: string): void;

  addActiveTool(name: string): void;

  removeActiveTool(name: string): void;

  history(): readonly ContextMessage[];

  rawHistory(): readonly Message[];

  previewRequestContent(): LoopRequestContent;

  historyRevision(): number;

  replaceHistory(messages: readonly Message[], reason?: string, onAccepted?: () => void): boolean;

  initializeHistory(messages: readonly Message[]): Promise<void>;

  submit(payload: PromptPayload): Promise<PromptLaunchResult | undefined>;
  submit(input: UserMessage): LoopSubmitResult;

  steer(promptIds: readonly string[]): Promise<void>;

  moveQueued(promptId: string, beforePromptId?: string): boolean;

  canDispatchImmediately(): boolean;

  registerSuspensionBarrier(barrier: LoopSuspensionBarrier): IDisposable;

  cancel(target?: LoopCancelTarget, reason?: unknown, options?: LoopCancelOptions): boolean;

  detachTool(task: LoopDetachedTask, text?: string): void;

  suppressTaskNotifications(taskIds: readonly string[]): void;

  abortTool(toolCallId: string, reason?: unknown): void;

  registerToolBatchStarting(hook: LoopHooks['tool.batch-starting']): IDisposable;

  snapshot(): LoopSnapshot;

  settled(): Promise<TurnResult | undefined>;

  trackSettlement(task: Promise<void>, cancel?: (reason?: unknown) => void): void;

  continueTurn(reminders?: readonly Message[]): void;

  retry(): Promise<TurnResult | undefined>;

  close(): Promise<void>;

  tryAcquireHold(kind: LoopHoldKind): LoopHold | undefined;

  acquireGate(): LoopGate | undefined;

  beginPromptAdmission(promptId?: string): PromptAdmission;

  quiesceAndClose(options?: QuiesceAndCloseOptions): Promise<void>;

  notifyClient(input: LoopNotifyMessage): Promise<SteerResult>;
  notify(input: LoopNotifyMessage): LoopSubmitResult;
  notify(note?: LoopNotify): LoopNotifyHandle;
  sendNow(input: LoopNotifyMessage): LoopSubmitResult;
  sendNow(promptIds: readonly string[]): Promise<void>;

  remind(...messages: readonly Message[]): void;

  flushReminders(): void;

  promptSnapshot(id: string): PromptSnapshot | undefined;

  waitPrompt(id: string, mode: 'launched', options?: PromptWaitOptions): Promise<Turn | undefined>;
  waitPrompt(id: string, mode: 'completed' | 'settled', options?: PromptWaitOptions): Promise<PromptCompletion>;
  waitPrompt(id: string, mode: 'launched-or-completed', options?: PromptWaitOptions): Promise<PromptLaunchOutcome>;
  waitPrompt(
    id: string,
    mode: PromptWaitMode,
    options?: PromptWaitOptions,
  ): Promise<Turn | PromptCompletion | PromptLaunchOutcome | undefined>;

  registerLoopErrorHandler(
    handler: LoopErrorHandler,
    options?: LoopErrorHandlerRegistrationOptions,
  ): IDisposable;

  readonly hooks: Hooks<{
    onWillBeginStep: BeforeStepContext;
    /** After onDidFinishStep, Core consumes queued reminders before assembling the next LLM request. */
    onDidFinishStep: AfterStepContext;
    onBeforeSubmitPrompt: PromptSubmitContext;
  }>;
}

export const IAgentLoopService = createDecorator<IAgentLoopService>('agentLoopService');
