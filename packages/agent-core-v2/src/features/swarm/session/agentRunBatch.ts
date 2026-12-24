import { isProviderRateLimitError } from '#/features/providerCatalog/catalog/errors';
import { type TokenUsage } from '@moonshot-ai/core/llm/usage';
import * as retry from 'retry';

import { isUserCancellation } from '#/_base/utils/abort';
import { setClampedTimeout } from '#/_base/utils/timer';
import { BugIndicatingError, Error2, ErrorCodes } from '#/errors';
import type { SubagentSpawnPlan } from '#/features/subagent/session/spawn';
import type { SessionSwarmRunResult, SessionSwarmTask } from './sessionSwarm';

export interface AgentRunAttemptOptions {
  readonly parentToolCallId: string;
  readonly parentToolCallUuid?: string;
  readonly prompt: string;
  readonly description: string;
  readonly swarmIndex?: number;
  readonly runInBackground: boolean;
  readonly signal: AbortSignal;
  readonly onReady?: () => void;
  readonly suppressRateLimitFailureEvent?: boolean;
}

export interface AgentSpawnAttemptOptions extends AgentRunAttemptOptions {
  readonly profileName: string;
  readonly swarmItem?: string;
  readonly plan: SubagentSpawnPlan;
}

export type AgentRunAttemptHandle = {
  readonly agentId: string;
  readonly profileName: string;
  readonly model?: string;
  readonly thinkingEffort?: string;
  readonly firstToken?: Promise<void>;
  readonly completion: Promise<{
    readonly result: string;
    readonly usage?: TokenUsage;
    readonly stopReason?: string;
  }>;
};

const INITIAL_LAUNCH_LIMIT = 5;
const INITIAL_LAUNCH_INTERVAL_MS = 700;
const RATE_LIMIT_RETRY_BASE_MS = 3000;
const RATE_LIMIT_RETRY_FACTOR = 2;
const RATE_LIMIT_CAPACITY_SHRINK_INTERVAL_MS = 2000;
const RATE_LIMIT_CAPACITY_RECOVERY_INTERVAL_MS = 3 * 60 * 1000;
const RATE_LIMIT_SUSPENDED_REASON = 'Provider rate limit; subagent requeued for retry.';
const MEMBER_STOPPED_MESSAGE = 'The user stopped this subagent.';

const AGENT_SWARM_MAX_CONCURRENCY_ENV = 'KIMI_CODE_AGENT_SWARM_MAX_CONCURRENCY';
const AGENT_SWARM_WARMUP_ENV = 'KIMI_CODE_SWARM_WARMUP';
const DEFAULT_SWARM_WARMUP_SIGNAL_TIMEOUT_MS = 10_000;

export type QueuedAgentRunTask<T = unknown> = SessionSwarmTask<T>;

export type AgentRunResult<T = unknown> = SessionSwarmRunResult<T>;

export type QueuedAgentRunResult<T = unknown> = SessionSwarmRunResult<T>;

export type AgentRunSuspendedEvent = {
  readonly task: QueuedAgentRunTask;
  readonly agentId: string;
  readonly reason: string;
};

export type AgentRunAbandonedEvent = {
  readonly task: QueuedAgentRunTask;
  readonly agentId: string;
  readonly outcome: 'cancelled' | 'failed';
  readonly error?: string;
};

export type AgentRunBatchLauncher = {
  spawn(options: AgentSpawnAttemptOptions): Promise<AgentRunAttemptHandle>;
  resume(agentId: string, options: AgentRunAttemptOptions): Promise<AgentRunAttemptHandle>;
  retry(agentId: string, options: AgentRunAttemptOptions): Promise<AgentRunAttemptHandle>;
  suspended?(event: AgentRunSuspendedEvent): void;
  abandoned?(event: AgentRunAbandonedEvent): void;
};

type RateLimitedOutcome = {
  readonly type: 'rate_limited';
  readonly agentId: string;
  readonly error: string;
};

type AttemptOutcome<T> = AgentRunResult<T> | RateLimitedOutcome;

type TaskState<T> = {
  readonly index: number;
  readonly task: QueuedAgentRunTask<T>;
  agentId?: string;
  retryAgentId?: string;
  retryCount: number;
  retryReadyAt: number;
  started: boolean;
};

type ActiveAttempt<T> = {
  readonly state: TaskState<T>;
  readonly controller: AbortController;
  cleanup: () => void;
  ready: boolean;
  timedOut: boolean;
};

export type SwarmWarmupOptions =
  | { readonly kind: 'delay'; readonly delayMs: number }
  | { readonly kind: 'first-token'; readonly timeoutMs: number };

export type AgentRunBatchOptions<T = unknown> = {
  readonly maxConcurrency?: number;
  readonly warmup?: SwarmWarmupOptions;
  readonly signal?: AbortSignal;
  readonly onStarted?: (task: QueuedAgentRunTask<T>, handle: AgentRunAttemptHandle) => void;
  readonly onSettled?: (result: AgentRunResult<T>) => void;
};

export class AgentRunBatch<T> {
  private readonly states: Array<TaskState<T>>;
  private readonly pending: Array<TaskState<T>>;
  private readonly results: Array<AgentRunResult<T> | undefined>;
  private readonly active = new Set<ActiveAttempt<T>>();
  private readonly controller = new AbortController();
  private readonly batchSignal: AbortSignal | undefined;
  private readonly batchAbortListener: () => void;
  private readonly pendingStopUnlinks: Array<() => void> = [];
  private readonly maxConcurrency: number | undefined;
  private readonly warmup: SwarmWarmupOptions | undefined;
  private warmupGateOpen: boolean;
  private normalLaunchCount = 0;
  private normalLaunchTimer: ReturnType<typeof setTimeout> | undefined;
  private rateLimitLaunchTimer: ReturnType<typeof setTimeout> | undefined;
  private resolve: ((results: Array<AgentRunResult<T>>) => void) | undefined;
  private reject: ((error: unknown) => void) | undefined;
  private finished = false;
  private started = false;
  private rateLimitMode = false;
  private startedSuccessCount = 0;
  private rateLimitCapacity = 1;
  private lastRateLimitAt: number | undefined;
  private lastCapacityShrinkAt: number | undefined;
  private lastCapacityRecoveryAt: number | undefined;
  private globalRetryIntervalMs = RATE_LIMIT_RETRY_BASE_MS;
  private nextRateLimitLaunchAt = 0;

  constructor(
    private readonly launcher: AgentRunBatchLauncher,
    tasks: readonly QueuedAgentRunTask<T>[],
    private readonly options: AgentRunBatchOptions<T> = {},
  ) {
    this.maxConcurrency = options.maxConcurrency;
    this.warmup = options.warmup;
    this.warmupGateOpen = options.warmup === undefined;
    this.states = tasks.map((task, index) => ({
      index,
      task,
      retryCount: 0,
      retryReadyAt: 0,
      started: false,
    }));
    this.pending = [...this.states];
    this.results = Array.from({ length: tasks.length });
    this.batchSignal = options.signal;
    this.batchAbortListener = () => {
      this.controller.abort(this.batchSignal?.reason);
      if (isUserCancellation(this.batchSignal?.reason)) {
        this.finishWithUserCancellation();
      } else {
        this.fail(this.batchSignal?.reason ?? new Error('Aborted'));
      }
    };
  }

  run(): Promise<Array<AgentRunResult<T>>> {
    if (this.started) {
      throw new BugIndicatingError('AgentRunBatch.run() can only be called once.');
    }
    this.started = true;

    return new Promise((resolve, reject) => {
      this.resolve = resolve;
      this.reject = reject;

      if (this.states.length === 0) {
        this.finish([]);
        return;
      }

      if (this.batchSignal?.aborted === true) {
        this.batchAbortListener();
        return;
      }

      this.batchSignal?.addEventListener('abort', this.batchAbortListener, { once: true });
      for (const state of this.states) this.watchPendingStop(state);
      this.schedule();
    });
  }

  private schedule(): void {
    if (this.finished) return;
    if (this.finishIfComplete()) return;
    if (this.controller.signal.aborted) return;

    if (this.rateLimitMode) {
      this.scheduleRateLimitLaunch();
    } else if (this.warmup !== undefined) {
      this.scheduleWarmupLaunch();
    } else {
      this.scheduleNormalLaunch();
    }
  }

  private scheduleNormalLaunch(): void {
    while (
      this.normalLaunchCount < INITIAL_LAUNCH_LIMIT &&
      this.pending.length > 0 &&
      !this.rateLimitMode &&
      !this.isAtConcurrencyLimit()
    ) {
      this.startAttempt(this.pending.shift()!);
      this.normalLaunchCount += 1;
    }

    if (
      this.pending.length === 0 ||
      this.rateLimitMode ||
      this.normalLaunchTimer !== undefined ||
      this.isAtConcurrencyLimit()
    ) {
      return;
    }

    this.scheduleFollowupLaunch();
  }

  private scheduleFollowupLaunch(): void {
    if (
      this.pending.length === 0 ||
      this.rateLimitMode ||
      this.normalLaunchTimer !== undefined ||
      this.isAtConcurrencyLimit()
    ) {
      return;
    }

    this.normalLaunchTimer = setTimeout(() => {
      this.normalLaunchTimer = undefined;
      if (this.finished || this.rateLimitMode || this.pending.length === 0) return;
      if (this.isAtConcurrencyLimit()) return;
      this.startAttempt(this.pending.shift()!);
      this.normalLaunchCount += 1;
      this.schedule();
    }, INITIAL_LAUNCH_INTERVAL_MS);
  }

  private scheduleWarmupLaunch(): void {
    const warmup = this.warmup;
    if (warmup === undefined || this.finished || this.rateLimitMode || this.controller.signal.aborted) return;

    if (!this.warmupGateOpen) {
      if (this.normalLaunchCount === 0 && this.pending.length > 0 && !this.isAtConcurrencyLimit()) {
        this.startAttempt(this.pending.shift()!);
        this.normalLaunchCount += 1;
      }
      if (this.pending.length === 0 || this.normalLaunchTimer !== undefined || this.isAtConcurrencyLimit()) return;

      this.normalLaunchTimer = setTimeout(() => {
        this.normalLaunchTimer = undefined;
        this.openWarmupGate();
      }, warmup.kind === 'delay' ? warmup.delayMs : warmup.timeoutMs);
      return;
    }

    if (this.normalLaunchCount === 1 && this.pending.length > 0 && !this.isAtConcurrencyLimit()) {
      this.startAttempt(this.pending.shift()!);
      this.normalLaunchCount += 1;
    }
    this.scheduleFollowupLaunch();
  }

  private openWarmupGate(): void {
    if (this.warmupGateOpen || this.finished || this.rateLimitMode || this.controller.signal.aborted) return;
    this.warmupGateOpen = true;
    if (this.normalLaunchTimer !== undefined) this.clearNormalTimer();
    this.schedule();
  }

  private isAtConcurrencyLimit(): boolean {
    return this.maxConcurrency !== undefined && this.active.size >= this.maxConcurrency;
  }

  private scheduleRateLimitLaunch(): void {
    this.clearRateLimitTimer();
    if (this.pending.length === 0) return;

    const now = Date.now();
    this.recoverRateLimitCapacity(now);
    if (this.isAtConcurrencyLimit() || this.active.size >= this.rateLimitCapacity) {
      this.scheduleRateLimitWakeup(this.nextRateLimitCapacityRecoveryAt(), now);
      return;
    }

    const nextAllowedAt = Math.max(this.nextRateLimitLaunchAt, this.nextPendingReadyAt());
    const nextWakeupAt = Math.min(nextAllowedAt, this.nextRateLimitCapacityRecoveryAt());
    if (nextWakeupAt > now) {
      this.scheduleRateLimitWakeup(nextWakeupAt, now);
      return;
    }

    const pendingIndex = this.pending.findIndex((state) => state.retryReadyAt <= now);
    if (pendingIndex === -1) return;

    const [state] = this.pending.splice(pendingIndex, 1);
    this.startAttempt(state!);
    this.nextRateLimitLaunchAt = now + this.globalRetryIntervalMs;
    this.scheduleNextRateLimitWakeup(now);
  }

  private startAttempt(state: TaskState<T>): void {
    if (this.finished || this.controller.signal.aborted) return;

    const attempt: ActiveAttempt<T> = {
      state,
      controller: new AbortController(),
      cleanup: () => {},
      ready: false,
      timedOut: false,
    };
    attempt.cleanup = this.linkAttemptSignals(attempt, state.task);
    this.active.add(attempt);

    this.runAttempt(attempt).then(
      (outcome) => {
        this.handleAttemptOutcome(attempt, outcome);
      },
      (error) => {
        this.handleAttemptError(attempt, error);
      },
    );
  }

  private async runAttempt(attempt: ActiveAttempt<T>): Promise<AttemptOutcome<T>> {
    const task = attempt.state.task;
    const runOptions: AgentRunAttemptOptions = {
      parentToolCallId: task.parentToolCallId,
      parentToolCallUuid: task.parentToolCallUuid,
      prompt: task.prompt,
      description: task.description,
      swarmIndex: task.swarmIndex,
      runInBackground: task.runInBackground,
      signal: attempt.controller.signal,
      onReady: () => {
        this.markAttemptReady(attempt);
      },
      suppressRateLimitFailureEvent: true,
    };

    let handle: AgentRunAttemptHandle;
    try {
      attempt.controller.signal.throwIfAborted();
      if (attempt.state.retryAgentId !== undefined) {
        handle = await this.launcher.retry(attempt.state.retryAgentId, runOptions);
      } else if (task.kind === 'resume') {
        handle = await this.launcher.resume(task.resumeAgentId, runOptions);
      } else {
        const spawnOptions: AgentSpawnAttemptOptions = {
          profileName: task.profileName,
          swarmItem: task.swarmItem,
          plan: task.plan,
          ...runOptions,
        };
        handle = await this.launcher.spawn(spawnOptions);
      }
    } catch (error) {
      return this.failedAttemptOutcome(attempt, error);
    }

    attempt.state.agentId = handle.agentId;
    this.options.onStarted?.(task, handle);
    if (this.warmup?.kind === 'first-token' && !this.warmupGateOpen && handle.firstToken !== undefined) {
      void handle.firstToken.then(() => this.openWarmupGate());
    }
    try {
      const completion = await handle.completion;
      return {
        task,
        agentId: handle.agentId,
        status: 'completed',
        result: completion.result,
        usage: completion.usage,
        stopReason: completion.stopReason,
      };
    } catch (error) {
      if (isProviderRateLimitError(error)) {
        return {
          type: 'rate_limited',
          agentId: handle.agentId,
          error: this.attemptErrorMessage(attempt, error, 'failed'),
        };
      }

      return this.failedAttemptOutcome(attempt, error);
    }
  }

  private failedAttemptOutcome(attempt: ActiveAttempt<T>, error: unknown): AgentRunResult<T> {
    const status = isUserCancellation(error) ||
      (attempt.controller.signal.aborted && isUserCancellation(attempt.controller.signal.reason))
      ? 'aborted'
      : 'failed';
    return {
      task: attempt.state.task,
      agentId: attempt.state.agentId,
      status,
      state: attempt.state.agentId === undefined ? 'not_started' : 'started',
      error: this.attemptErrorMessage(attempt, error, status),
    };
  }

  private markAttemptReady(attempt: ActiveAttempt<T>): void {
    if (this.finished || attempt.ready || !this.active.has(attempt)) return;

    attempt.ready = true;
    attempt.state.started = true;
    if (!this.rateLimitMode) {
      this.startedSuccessCount += 1;
    }

    if (this.rateLimitMode) {
      this.globalRetryIntervalMs = RATE_LIMIT_RETRY_BASE_MS;
      this.nextRateLimitLaunchAt = Date.now() + this.globalRetryIntervalMs;
      this.schedule();
    }
  }

  private handleAttemptOutcome(attempt: ActiveAttempt<T>, outcome: AttemptOutcome<T>): void {
    if (!this.releaseAttempt(attempt)) return;
    if (this.finished) return;

    if ('status' in outcome) {
      this.record(attempt.state.index, outcome);
    } else if (this.isOnlyUnfinishedTask(attempt.state)) {
      this.launcher.abandoned?.({
        task: attempt.state.task,
        agentId: outcome.agentId,
        outcome: 'failed',
        error: outcome.error,
      });
      this.record(attempt.state.index, {
        task: attempt.state.task,
        agentId: outcome.agentId,
        status: 'failed',
        state: 'started',
        error: outcome.error,
      });
    } else {
      this.requeueRateLimited(attempt, outcome.agentId);
    }
    this.schedule();
  }

  private handleAttemptError(attempt: ActiveAttempt<T>, error: unknown): void {
    if (!this.releaseAttempt(attempt)) return;
    if (this.finished) return;
    this.record(attempt.state.index, {
      task: attempt.state.task,
      agentId: attempt.state.agentId,
      status: 'failed',
      error: error instanceof Error ? error.message : String(error),
    });
    this.schedule();
  }

  private record(index: number, result: AgentRunResult<T>): void {
    this.results[index] = result;
    this.options.onSettled?.(result);
  }

  private watchPendingStop(state: TaskState<T>): void {
    const signal = state.task.signal;
    if (signal === undefined || signal === this.batchSignal) return;
    const stop = (): void => {
      this.stopPending(state);
    };
    if (signal.aborted) {
      stop();
      return;
    }
    signal.addEventListener('abort', stop, { once: true });
    this.pendingStopUnlinks.push(() => {
      signal.removeEventListener('abort', stop);
    });
  }

  private stopPending(state: TaskState<T>): void {
    if (this.finished || this.batchSignal?.aborted === true) return;
    const index = this.pending.indexOf(state);
    if (index === -1) return;
    this.pending.splice(index, 1);
    if (state.agentId !== undefined) {
      this.launcher.abandoned?.({ task: state.task, agentId: state.agentId, outcome: 'cancelled' });
    }
    const reason = state.task.signal?.reason;
    const stoppedByUser = isUserCancellation(reason);
    this.record(state.index, {
      task: state.task,
      agentId: state.agentId,
      status: stoppedByUser ? 'aborted' : 'failed',
      state: state.started || state.agentId !== undefined ? 'started' : 'not_started',
      error: stoppedByUser ? MEMBER_STOPPED_MESSAGE : reason instanceof Error ? reason.message : String(reason),
    });
    this.schedule();
  }

  private releaseAttempt(attempt: ActiveAttempt<T>): boolean {
    if (!this.active.delete(attempt)) return false;
    attempt.cleanup();
    return true;
  }

  private requeueRateLimited(attempt: ActiveAttempt<T>, agentId: string): void {
    const state = attempt.state;
    state.agentId = agentId;
    state.retryAgentId = agentId;
    this.launcher.suspended?.({
      task: state.task,
      agentId,
      reason: RATE_LIMIT_SUSPENDED_REASON,
    });

    const now = Date.now();
    this.lastRateLimitAt = now;
    state.retryCount += 1;
    const retryDelay = retry.createTimeout(Math.max(0, state.retryCount - 1), {
      minTimeout: RATE_LIMIT_RETRY_BASE_MS,
      maxTimeout: Number.POSITIVE_INFINITY,
      factor: RATE_LIMIT_RETRY_FACTOR,
      randomize: false,
    });
    state.retryReadyAt = now + retryDelay;
    this.pending.unshift(state);
    this.enterRateLimitMode(now);

    if (!attempt.ready) {
      this.globalRetryIntervalMs = Math.max(this.globalRetryIntervalMs * 2, retryDelay);
      this.nextRateLimitLaunchAt = Math.max(
        this.nextRateLimitLaunchAt,
        now + this.globalRetryIntervalMs,
      );
    } else {
      this.nextRateLimitLaunchAt = Math.max(
        this.nextRateLimitLaunchAt,
        now + RATE_LIMIT_RETRY_BASE_MS,
      );
    }
  }

  private enterRateLimitMode(now: number): void {
    if (!this.rateLimitMode) {
      this.rateLimitMode = true;
      this.clearNormalTimer();
      this.rateLimitCapacity = this.clampRateLimitCapacity(Math.max(1, this.startedSuccessCount));
      this.nextRateLimitLaunchAt = Math.max(
        this.nextRateLimitLaunchAt,
        now + RATE_LIMIT_RETRY_BASE_MS,
      );
      this.shrinkRateLimitCapacity(now, true);
      return;
    }

    this.shrinkRateLimitCapacity(now, false);
  }

  private clampRateLimitCapacity(capacity: number): number {
    return this.maxConcurrency === undefined ? capacity : Math.min(this.maxConcurrency, capacity);
  }

  private shrinkRateLimitCapacity(now: number, force: boolean): void {
    if (
      !force &&
      this.lastCapacityShrinkAt !== undefined &&
      now - this.lastCapacityShrinkAt < RATE_LIMIT_CAPACITY_SHRINK_INTERVAL_MS
    ) {
      return;
    }

    this.rateLimitCapacity = Math.max(1, this.rateLimitCapacity - 1);
    this.lastCapacityShrinkAt = now;
  }

  private recoverRateLimitCapacity(now: number): void {
    const nextRecoveryAt = this.nextRateLimitCapacityRecoveryAt();
    if (nextRecoveryAt > now) return;

    this.rateLimitCapacity = this.clampRateLimitCapacity(this.rateLimitCapacity + 1);
    this.lastCapacityRecoveryAt = now;
    this.nextRateLimitLaunchAt = Math.min(this.nextRateLimitLaunchAt, now);
  }

  private nextRateLimitCapacityRecoveryAt(): number {
    if (
      this.pending.length === 0 ||
      this.lastRateLimitAt === undefined ||
      (this.maxConcurrency !== undefined && this.rateLimitCapacity >= this.maxConcurrency)
    ) {
      return Number.POSITIVE_INFINITY;
    }

    const latestCapacityChangeAt = Math.max(
      this.lastRateLimitAt,
      this.lastCapacityRecoveryAt ?? 0,
    );
    return latestCapacityChangeAt + RATE_LIMIT_CAPACITY_RECOVERY_INTERVAL_MS;
  }

  private scheduleRateLimitWakeup(wakeupAt: number, now: number): void {
    if (!Number.isFinite(wakeupAt) || wakeupAt <= now) return;
    this.rateLimitLaunchTimer = setTimeout(() => {
      this.rateLimitLaunchTimer = undefined;
      this.schedule();
    }, wakeupAt - now);
  }

  private scheduleNextRateLimitWakeup(now: number): void {
    if (this.pending.length === 0) return;

    const nextWakeupAt =
      this.isAtConcurrencyLimit() || this.active.size >= this.rateLimitCapacity
        ? this.nextRateLimitCapacityRecoveryAt()
        : Math.min(
            Math.max(this.nextRateLimitLaunchAt, this.nextPendingReadyAt()),
            this.nextRateLimitCapacityRecoveryAt(),
          );

    this.scheduleRateLimitWakeup(nextWakeupAt, now);
  }

  private nextPendingReadyAt(): number {
    return this.pending.reduce((nextAt, state) => {
      return Math.min(nextAt, state.retryReadyAt);
    }, Number.POSITIVE_INFINITY);
  }

  private finishIfComplete(): boolean {
    if (this.results.every((result) => result !== undefined)) {
      this.finish(this.results);
      return true;
    }
    return false;
  }

  private isOnlyUnfinishedTask(state: TaskState<T>): boolean {
    return this.results.every((result, index) => index === state.index || result !== undefined);
  }

  private finishWithUserCancellation(): void {
    if (this.finished) return;
    this.abandonSuspended();

    this.finish(
      this.states.map((state) => {
        const result = this.results[state.index];
        if (result !== undefined) return result;

        if (state.started || state.agentId !== undefined) {
          return {
            task: state.task,
            agentId: state.agentId,
            status: 'aborted',
            state: 'started',
            error:
              'The user manually interrupted this subagent batch before this subagent finished.',
          };
        }

        return {
          task: state.task,
          status: 'aborted',
          state: 'not_started',
          error:
            'The user manually interrupted this subagent batch before this subagent was started.',
        };
      }),
    );
  }

  private finish(results: Array<AgentRunResult<T>>): void {
    if (this.finished) return;
    this.finished = true;
    this.cleanup();
    this.resolve?.(results);
  }

  private fail(error: unknown): void {
    if (this.finished) return;
    this.abandonSuspended();
    this.finished = true;
    this.cleanup();
    this.reject?.(error);
  }

  private abandonSuspended(): void {
    for (const state of this.pending) {
      if (state.agentId === undefined) continue;
      this.launcher.abandoned?.({ task: state.task, agentId: state.agentId, outcome: 'cancelled' });
    }
    for (const attempt of this.active) {
      if (attempt.ready) continue;
      const agentId = attempt.state.agentId;
      if (agentId === undefined) continue;
      this.launcher.abandoned?.({ task: attempt.state.task, agentId, outcome: 'cancelled' });
    }
  }

  private cleanup(): void {
    this.batchSignal?.removeEventListener('abort', this.batchAbortListener);
    for (const unlink of this.pendingStopUnlinks) unlink();
    this.pendingStopUnlinks.length = 0;
    this.clearNormalTimer();
    this.clearRateLimitTimer();
    for (const attempt of this.active.values()) {
      attempt.cleanup();
    }
    this.active.clear();
  }

  private clearNormalTimer(): void {
    if (this.normalLaunchTimer !== undefined) clearTimeout(this.normalLaunchTimer);
    this.normalLaunchTimer = undefined;
  }

  private clearRateLimitTimer(): void {
    if (this.rateLimitLaunchTimer !== undefined) clearTimeout(this.rateLimitLaunchTimer);
    this.rateLimitLaunchTimer = undefined;
  }

  private linkAttemptSignals(attempt: ActiveAttempt<T>, task: QueuedAgentRunTask<T>): () => void {
    const abortFromBatch = () => {
      attempt.controller.abort(this.controller.signal.reason);
    };
    const abortFromTask = () => {
      attempt.controller.abort(task.signal?.reason);
      if (!isUserCancellation(task.signal?.reason)) this.fail(task.signal?.reason ?? new Error('Aborted'));
    };
    const timeout =
      task.timeout === undefined || task.timeout <= 0
        ? undefined
        : setClampedTimeout(() => {
            attempt.timedOut = true;
            attempt.controller.abort(new Error('Subagent timed out.'));
          }, task.timeout);

    if (this.controller.signal.aborted) {
      abortFromBatch();
    } else if (task.signal?.aborted === true) {
      abortFromTask();
    } else {
      this.controller.signal.addEventListener('abort', abortFromBatch, { once: true });
      task.signal?.addEventListener('abort', abortFromTask, { once: true });
    }

    return () => {
      if (timeout !== undefined) clearTimeout(timeout);
      this.controller.signal.removeEventListener('abort', abortFromBatch);
      task.signal?.removeEventListener('abort', abortFromTask);
    };
  }

  private attemptErrorMessage(
    attempt: ActiveAttempt<T>,
    error: unknown,
    status: AgentRunResult<T>['status'],
  ): string {
    if (attempt.timedOut && attempt.state.task.timeout !== undefined) {
      return 'Subagent timed out.';
    }
    if (status === 'aborted') {
      return this.controller.signal.aborted ? 'The user manually interrupted this subagent batch.' : MEMBER_STOPPED_MESSAGE;
    }
    return error instanceof Error ? error.message : String(error);
  }
}

export function resolveSwarmMaxConcurrency(
  env: Readonly<Record<string, string | undefined>> = process.env,
): number | undefined {
  const raw = env[AGENT_SWARM_MAX_CONCURRENCY_ENV];
  if (raw === undefined || raw.trim() === '') return undefined;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error2(
      ErrorCodes.VALIDATION_FAILED,
      `${AGENT_SWARM_MAX_CONCURRENCY_ENV} must be a positive integer, got ${JSON.stringify(raw)}.`,
      { details: { value: raw } },
    );
  }
  return value;
}

export function resolveSwarmWarmupOptions(
  env: Readonly<Record<string, string | undefined>> = process.env,
): SwarmWarmupOptions | undefined {
  const raw = env[AGENT_SWARM_WARMUP_ENV];
  if (raw === undefined || raw.trim() === '') return undefined;
  if (raw.trim() === 'first-token') {
    return { kind: 'first-token', timeoutMs: DEFAULT_SWARM_WARMUP_SIGNAL_TIMEOUT_MS };
  }
  const value = Number(raw);
  if (Number.isInteger(value) && value > 0) return { kind: 'delay', delayMs: value };
  throw new Error2(
    ErrorCodes.VALIDATION_FAILED,
    `${AGENT_SWARM_WARMUP_ENV} must be "first-token" or a positive integer in milliseconds, got ${JSON.stringify(raw)}.`,
    { details: { value: raw } },
  );
}
