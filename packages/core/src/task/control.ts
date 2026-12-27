import { randomBytes } from 'node:crypto';

import { log } from '#/utils/log';

export const DEFAULT_TASK_STOP_GRACE_MS = 2_000;

export interface TaskControlOptions {
  readonly taskId: string;
  readonly stopGraceMs?: number;
  readonly logContext?: () => Record<string, unknown>;
  readonly onChange?: () => void;
  readonly onStarted?: () => void;
  readonly onSettled?: () => void;
}

export class TaskControl {
  readonly taskId: string;
  readonly signal: AbortSignal;

  private readonly controller = new AbortController();
  private readonly options: TaskControlOptions;
  private readonly stopGraceMs: number;
  private readonly onChange?: () => void;
  private readonly onStarted?: () => void;
  private readonly onSettled?: () => void;
  private readonly abandonListeners = new Set<() => void>();
  private resources: Array<() => void> = [];
  private resourcesReleased = false;
  private graceTimer: ReturnType<typeof setTimeout> | undefined;
  private stoppingHandler: ((reason: unknown) => void) | undefined;
  private stopState: { readonly reason: unknown } | undefined;
  private startedFlag = false;
  private detachedFlag = false;
  private settledFlag = false;
  private abandonedFlag = false;

  constructor(options: TaskControlOptions) {
    this.options = options;
    this.taskId = options.taskId;
    this.stopGraceMs = options.stopGraceMs ?? DEFAULT_TASK_STOP_GRACE_MS;
    this.onChange = options.onChange;
    this.onStarted = options.onStarted;
    this.onSettled = options.onSettled;
    this.signal = this.controller.signal;
  }

  get started(): boolean {
    return this.startedFlag;
  }

  get stopped(): { readonly reason: unknown } | undefined {
    return this.stopState;
  }

  get detached(): boolean {
    return this.detachedFlag;
  }

  get settled(): boolean {
    return this.settledFlag;
  }

  get abandoned(): boolean {
    return this.abandonedFlag;
  }

  start(): boolean {
    if (this.startedFlag || this.settledFlag) return false;
    this.startedFlag = true;
    this.onStarted?.();
    return true;
  }

  defer(release: () => void): void {
    if (this.resourcesReleased) {
      this.runRelease(release);
      return;
    }
    this.resources.push(release);
  }

  releaseResources(): void {
    if (this.resourcesReleased) return;
    this.resourcesReleased = true;
    const pending = this.resources;
    this.resources = [];
    for (let index = pending.length - 1; index >= 0; index -= 1) {
      this.runRelease(pending[index]!);
    }
  }

  setStoppingHandler(handler: ((reason: unknown) => void) | undefined): void {
    this.stoppingHandler = handler;
  }

  requestStop(reason?: unknown): boolean {
    if (this.stopState !== undefined || this.settledFlag) return false;
    this.stopState = { reason };
    this.onChange?.();
    this.controller.abort(reason);
    this.armGrace();
    this.invokeStopping(reason);
    return true;
  }

  invokeStopping(reason: unknown): void {
    const stopping = this.stoppingHandler;
    if (stopping === undefined) return;
    try {
      stopping(reason);
    } catch (error) {
      log.warn({
        type: 'tool.stopping_failed',
        ...this.options.logContext?.(),
        taskId: this.taskId,
        reason: error instanceof Error ? error.message : String(error),
      }, 'tool event');
    }
  }

  onAbandon(listener: () => void): void {
    if (this.abandonedFlag) {
      listener();
      return;
    }
    this.abandonListeners.add(listener);
  }

  abandon(): boolean {
    if (this.stopState === undefined || this.settledFlag || this.abandonedFlag) return false;
    this.abandonedFlag = true;
    this.settledFlag = true;
    this.clearGrace();
    this.releaseResources();
    const listeners = [...this.abandonListeners];
    this.abandonListeners.clear();
    for (const listener of listeners) listener();
    return true;
  }

  detach(): boolean {
    if (this.settledFlag || this.signal.aborted || this.detachedFlag) return false;
    this.detachedFlag = true;
    this.releaseResources();
    return true;
  }

  seal(): boolean {
    if (this.settledFlag) return false;
    this.settledFlag = true;
    this.clearGrace();
    this.releaseResources();
    this.stoppingHandler = undefined;
    this.onSettled?.();
    return true;
  }

  private armGrace(): void {
    this.clearGrace();
    this.graceTimer = setTimeout(() => {
      this.graceTimer = undefined;
      this.abandon();
    }, this.stopGraceMs);
    this.graceTimer.unref?.();
  }

  private clearGrace(): void {
    if (this.graceTimer === undefined) return;
    clearTimeout(this.graceTimer);
    this.graceTimer = undefined;
  }

  private runRelease(release: () => void): void {
    try {
      release();
    } catch (error) {
      log.warn({
        type: 'task.resource_release_failed',
        taskId: this.taskId,
        reason: error instanceof Error ? error.message : String(error),
      }, 'tool event');
    }
  }
}

const TASK_ID_ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';

export function generateTaskId(name: string): string {
  const prefix = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const bytes = randomBytes(8);
  let suffix = '';
  for (let index = 0; index < bytes.length; index += 1) {
    suffix += TASK_ID_ALPHABET[bytes[index]! % TASK_ID_ALPHABET.length];
  }
  return `${prefix === '' ? 'task' : prefix}-${suffix}`;
}
