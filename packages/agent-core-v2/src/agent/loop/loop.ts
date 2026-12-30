import { createDecorator } from '#/_base/di/instantiation';
import type { IDisposable } from '#/_base/di/lifecycle';
import type { Event } from '#/_base/event';
import { Error2, isError2, type Error2Options } from '#/_base/errors/errors';
import type { AgentTaskInfo } from '#/features/task/agent/types';
import type { FinishReason, LlmTiming } from '@moonshot-ai/core/llm/response';
import type { ContentPart, Message, ToolDescription as Tool, UserMessage } from '@moonshot-ai/core/llm/message';
import type { TokenUsage } from '@moonshot-ai/core/llm/usage';
import type { LlmRequestModel } from '@moonshot-ai/core/llm/request';
import type { FullLoopLlmRequester } from '@moonshot-ai/core/loop/request';
import type { HookImplementerRegistration, HookRegistration } from '@moonshot-ai/core/hook/registry';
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
import type { RecordedTurnEnd } from './outcome';
import type { ToolCompletionFactory } from '@moonshot-ai/core/loop/tool/outcome';
import type { LoopHooks } from '@moonshot-ai/core/loop/contract/hook';
import type { ContextCheckpoint, LoopEmitted } from '@moonshot-ai/core/loop/contract/emitted';
import type { LoopGate, LoopHold, LoopHoldKind, QuiesceAndCloseOptions } from '@moonshot-ai/core/loop/contract/hold';
import type { Loop } from '@moonshot-ai/core/loop/create-loop';
import type { CanonicalReplayFrame } from '#/wire/v1x/index';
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
      `Turn exceeded maxSteps=${maxSteps}. Raise loop_control.max_steps_per_turn in config.toml (takes effect without /reload for subsequent turns) or run "/update-config" to update it.`,
    { details: { maxSteps } },
  );
}

export function isMaxStepsExceededError(error: unknown): boolean {
  return isError2(error) && error.code === LoopErrors.codes.LOOP_MAX_STEPS_EXCEEDED;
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
      readonly type: 'blocked';
      readonly steps: number;
      readonly error: unknown;
    }
  | {
      readonly type: 'cancelled';
      readonly steps: number;
      readonly reason: unknown;
    };

export type TurnResult = LoopRunResult;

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

export interface LoopSteerCheck {
  applies(message: UserMessage): boolean;
  allows(message: UserMessage): Promise<boolean>;
}

export type QueuedSteerState = 'checking' | 'refused';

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
  readonly message: UserMessage;
  readonly turnId?: number;
  readonly parentPromptId?: string;
  readonly result?: TurnResult;
}

export interface PromptPayload {
  readonly input: readonly ContentPart[];
  readonly promptId?: string;
  readonly rejectIfBusy?: boolean;
}

export interface SteerResult {
  readonly prompt_id: string;
  readonly created_at: string;
  readonly state: 'running' | 'queued' | 'blocked';
  readonly steered?: boolean;
}

export interface LoopNotify {
  readonly message?: UserMessage;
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

  readonly onWillCancelActiveTurn: Event<{ readonly turnId: number; readonly reason: 'user_cancelled' | 'aborted' }>;

  resolveMaxOutputTokens(maxOutputSize?: number): LlmRequestModel['maxOutputTokens'];

  ready(): Promise<void>;

  beforeStart(id: string, task: () => Promise<void> | void): IDisposable;

  readonly hasPersistedState: boolean;

  restoredFrames(): readonly CanonicalReplayFrame[];

  lastRecordedTurnOutcome(): RecordedTurnEnd | undefined;

  restoredJournalRecords(): readonly unknown[];

  restoredTurnError(turnId: number): unknown;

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

  messages(): readonly Message[];

  rawHistory(): readonly Message[];

  previewRequestContent(): LoopRequestContent;

  historyRevision(): number;

  replaceHistory(
    messages: readonly Message[],
    reason?: string,
    onAccepted?: () => void,
    checkpoint?: ContextCheckpoint,
  ): boolean;

  initializeHistory(messages: readonly Message[]): Promise<void>;

  submit(input: UserMessage): LoopSubmitResult;

  steer(promptIds: readonly string[]): Promise<void>;

  moveQueued(promptId: string, beforePromptId?: string): boolean;

  canDispatchImmediately(): boolean;

  registerSuspensionBarrier(barrier: LoopSuspensionBarrier): IDisposable;

  registerSteerCheck(check: LoopSteerCheck): IDisposable;

  readonly onDidChangeQueuedSteers: Event<void>;

  readonly onDidSettlePrompt: Event<PromptSettledNotice>;

  queuedSteerState(promptId: string): QueuedSteerState | undefined;

  cancel(target?: LoopCancelTarget, reason?: unknown, options?: LoopCancelOptions): boolean;

  detachTool(task: LoopDetachedTask, text?: string): void;

  suppressTaskNotifications(taskIds: readonly string[], options?: { readonly onRestore?: boolean }): void;

  abortTool(toolCallId: string, reason?: unknown): void;

  addLoopHook(registration: HookRegistration<LoopHooks>): IDisposable;

  addLoopImplementer(registration: HookImplementerRegistration<LoopHooks>): IDisposable;

  snapshot(): LoopSnapshot;

  settled(): Promise<TurnResult | undefined>;

  continueTurn(reminders?: readonly Message[]): void;

  retry(): Promise<TurnResult | undefined>;

  close(): Promise<void>;

  tryAcquireHold(kind: LoopHoldKind): LoopHold | undefined;

  acquireGate(): LoopGate | undefined;

  quiesceAndClose(options?: QuiesceAndCloseOptions): Promise<void>;

  notifyClient(input: LoopNotifyMessage): Promise<SteerResult>;
  notify(input: LoopNotifyMessage): LoopSubmitResult;
  notify(note?: LoopNotify): LoopNotifyHandle;
  sendNow(input: LoopNotifyMessage): LoopSubmitResult;
  sendNow(promptIds: readonly string[]): Promise<void>;

  remind(...messages: readonly Message[]): void;

  flushReminders(): void;

  promptSnapshot(id: string): PromptSnapshot | undefined;
}

export interface PromptSettledNotice {
  readonly promptId: string;
  readonly state: 'completed' | 'failed' | 'blocked' | 'cancelled';
  readonly time: number;
}

export function promptQueueState(
  loop: IAgentLoopService,
  event: Extract<LoopEmitted, { type: 'prompt.submitted' | 'prompt.notified' }>,
): { readonly queued: boolean; readonly queueLength: number } {
  const id = event.message.attributes?.promptId;
  const state = loop.loop.state;
  const queued = id !== undefined && (
    event.type === 'prompt.submitted'
      ? state.inbox.normal.some((m) => m.attributes?.promptId === id)
      : state.inbox.notify.some((m) => m.attributes?.promptId === id) && event.message.attributes?.promptOnly !== true
  );
  return { queued, queueLength: queued ? loop.snapshot().queue.length : 0 };
}

export const IAgentLoopService = createDecorator<IAgentLoopService>('agentLoopService');
