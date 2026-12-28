import { Disposable, type IDisposable } from '#/_base/di/lifecycle';
import { Emitter, type Event } from '#/_base/event';
import { newMessageId } from '#/agent/contextMemory/messageId';
import type { IAgentLoopService } from '#/agent/loop/loop';
import { ErrorCodes, Error2, toKimiErrorPayload } from '#/errors';
import { AgentErrorEvent } from '#/features/mcp/agent/mcpEvents';
import type { IEventDispatcher } from '#/state/eventDispatcher';

import { CompactionScheduleChanged } from './compactionOps';
import type {
  FullCompactionTask,
  PendingManualCompaction,
  SubmitManualCompactionAck,
  SubmitManualCompactionInput,
} from './fullCompaction';

interface ScheduledManualCompaction {
  readonly promptId: string;
  instruction?: string;
  readonly requestedAt: number;
  readonly gate: IDisposable;
}

export class ManualCompactionScheduler extends Disposable {
  private readonly _onDidChangePending = this._register(
    new Emitter<PendingManualCompaction | null>(),
  );
  readonly onDidChangePending: Event<PendingManualCompaction | null> =
    this._onDidChangePending.event;

  private _pending: ScheduledManualCompaction | null = null;

  constructor(
    private readonly agentId: string,
    private readonly loopService: IAgentLoopService,
    private readonly dispatcher: IEventDispatcher,
    private readonly callbacks: {
      readonly compacting: () => FullCompactionTask | null;
      readonly lastAutoCompletedAt: () => number;
      readonly startManual: (
        instruction: string | undefined,
        gate: IDisposable | undefined,
        promptId: string,
      ) => FullCompactionTask | undefined;
      readonly notifySettled: () => void;
    },
  ) {
    super();
  }

  get pending(): PendingManualCompaction | null {
    const pending = this._pending;
    if (pending === null) return null;
    return {
      promptId: pending.promptId,
      ...(pending.instruction === undefined ? {} : { instruction: pending.instruction }),
    };
  }

  get hasPending(): boolean {
    return this._pending !== null;
  }

  ownsPrompt(promptId: string): boolean {
    return this._pending?.promptId === promptId;
  }

  cancel(promptId?: string): boolean {
    const scheduled = this._pending;
    if (scheduled === null) return false;
    if (promptId !== undefined && scheduled.promptId !== promptId) return false;
    this.clearScheduled(scheduled);
    return true;
  }

  submit(input: SubmitManualCompactionInput = {}): SubmitManualCompactionAck {
    if (this.callbacks.compacting() !== null) {
      throw new Error2(
        ErrorCodes.COMPACTION_UNABLE,
        'A compaction is already running. Wait for it to finish, then retry.',
      );
    }
    const pending = this._pending;
    if (pending !== null) {
      if (input.instruction !== undefined && input.instruction !== pending.instruction) {
        pending.instruction = input.instruction;
        this.emitScheduleChanged();
      }
      return { promptId: pending.promptId, acceptedAs: 'queue' };
    }
    const loop = this.loopService.loop;
    if (loop.state.status !== 'running' && this.loopService.rawHistory().length === 0) {
      throw new Error2(ErrorCodes.COMPACTION_UNABLE, 'No messages to compact in current history.');
    }
    const promptId = input.promptId ?? newMessageId();
    const isQueued = [...loop.state.inbox.normal, ...loop.state.inbox.notify].some(
      (entry) => entry.attributes?.promptId === promptId,
    );
    if (isQueued) {
      throw new Error2(ErrorCodes.REQUEST_INVALID, `prompt ${promptId} is already queued`);
    }
    if (this.loopService.canDispatchImmediately()) {
      this.callbacks.startManual(input.instruction, undefined, promptId);
      return { promptId, acceptedAs: 'compact' };
    }
    const gate = this.loopService.acquireGate();
    if (gate === undefined) {
      throw new Error2(ErrorCodes.SESSION_BUSY, 'Agent loop is closing');
    }
    const scheduled: ScheduledManualCompaction = {
      promptId,
      instruction: input.instruction,
      requestedAt: Date.now(),
      gate,
    };
    this._pending = scheduled;
    this.emitScheduleChanged();
    void this.runScheduled(scheduled);
    return { promptId, acceptedAs: 'queue' };
  }

  override dispose(): void {
    if (this._pending !== null) this.clearScheduled(this._pending);
    super.dispose();
  }

  private async runScheduled(scheduled: ScheduledManualCompaction): Promise<void> {
    const loop = this.loopService.loop;
    try {
      while (this._pending === scheduled) {
        await loop.waitForIdle();
        if (this._pending !== scheduled) return;
        const state = loop.state;
        if (state.quiescing) {
          this.clearScheduled(scheduled);
          return;
        }
        if (
          state.status === 'idle' &&
          !state.resetting &&
          state.hold === undefined &&
          !state.completionPending
        ) {
          break;
        }
        await new Promise<void>((resolve) => {
          const wake = (): void => {
            disposeQueue();
            disposeEvents();
            resolve();
          };
          const disposeQueue = loop.onDidChangeQueue(wake);
          const disposeEvents = loop.subscribe(wake);
        });
      }
      if (this._pending !== scheduled) return;
      const activeAuto = this.callbacks.compacting();
      if (activeAuto?.trigger === 'auto') {
        await activeAuto.promise.catch(() => undefined);
      }
      if (this._pending !== scheduled) return;
      if (
        (scheduled.instruction === undefined &&
          this.callbacks.lastAutoCompletedAt() >= scheduled.requestedAt) ||
        this.loopService.rawHistory().length === 0
      ) {
        this.clearScheduled(scheduled);
        return;
      }
      const task = this.callbacks.startManual(
        scheduled.instruction,
        scheduled.gate,
        scheduled.promptId,
      );
      this._pending = null;
      this.emitScheduleChanged();
      await task?.promise.catch(() => undefined);
    } catch (error) {
      this.clearScheduled(scheduled);
      void this.dispatcher.dispatch(
        new AgentErrorEvent({ ...toKimiErrorPayload(error), agentId: this.agentId }),
      );
    } finally {
      this.clearScheduled(scheduled);
      scheduled.gate.dispose();
      this.callbacks.notifySettled();
    }
  }

  private clearScheduled(scheduled: ScheduledManualCompaction): void {
    if (this._pending !== scheduled) return;
    this._pending = null;
    scheduled.gate.dispose();
    this.emitScheduleChanged();
    this.callbacks.notifySettled();
  }

  private emitScheduleChanged(): void {
    const pending = this.pending;
    this._onDidChangePending.fire(pending);
    void this.dispatcher.dispatch(
      new CompactionScheduleChanged({
        agentId: this.agentId,
        ...(pending === null ? {} : { promptId: pending.promptId, instruction: pending.instruction }),
      }),
    );
  }
}
