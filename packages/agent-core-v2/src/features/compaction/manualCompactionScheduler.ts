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
  cancelled: boolean;
}

export interface ManualCompactionSchedulerHost {
  readonly agentId: string;
  readonly loopService: IAgentLoopService;
  readonly dispatcher: IEventDispatcher;
  getCompacting(): FullCompactionTask | null;
  lastAutoCompactionCompletedAt(): number;
  startManual(
    instruction: string | undefined,
    gate: IDisposable | undefined,
    promptId: string,
  ): FullCompactionTask | undefined;
  notifySettled(): void;
}

export class ManualCompactionScheduler extends Disposable {
  private readonly _onDidChangePending = this._register(
    new Emitter<PendingManualCompaction | null>(),
  );
  readonly onDidChangePending: Event<PendingManualCompaction | null> =
    this._onDidChangePending.event;

  private _pending: ScheduledManualCompaction | null = null;

  constructor(private readonly host: ManualCompactionSchedulerHost) {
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
    if (this.host.getCompacting() !== null) {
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
    const { loopService } = this.host;
    const loop = loopService.loop;
    if (loop.state.status !== 'running' && loopService.rawHistory().length === 0) {
      throw new Error2(ErrorCodes.COMPACTION_UNABLE, 'No messages to compact in current history.');
    }
    const promptId = input.promptId ?? newMessageId();
    const queuedIds = new Set([
      ...loop.state.inbox.normal.map((entry) => entry.attributes?.promptId),
      ...loop.state.inbox.notify.map((entry) => entry.attributes?.promptId),
    ]);
    if (queuedIds.has(promptId)) {
      throw new Error2(ErrorCodes.REQUEST_INVALID, `prompt ${promptId} is already queued`);
    }
    if (loopService.canDispatchImmediately()) {
      this.host.startManual(input.instruction, undefined, promptId);
      return { promptId, acceptedAs: 'compact' };
    }
    const gate = loopService.acquireGate();
    if (gate === undefined) {
      throw new Error2(ErrorCodes.SESSION_BUSY, 'Agent loop is closing');
    }
    const scheduled: ScheduledManualCompaction = {
      promptId,
      instruction: input.instruction,
      requestedAt: Date.now(),
      gate,
      cancelled: false,
    };
    this._pending = scheduled;
    this.emitScheduleChanged();
    void this.runScheduled(scheduled);
    return { promptId, acceptedAs: 'queue' };
  }

  override dispose(): void {
    if (this._pending !== null) {
      this.clearScheduled(this._pending);
    }
    super.dispose();
  }

  private async runScheduled(scheduled: ScheduledManualCompaction): Promise<void> {
    const { loopService } = this.host;
    try {
      const loop = loopService.loop;
      while (!scheduled.cancelled) {
        await loop.waitForIdle();
        if (scheduled.cancelled || this._pending !== scheduled) return;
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
        await this.waitForScheduleWake();
      }
      if (scheduled.cancelled || this._pending !== scheduled) return;
      const activeAuto = this.host.getCompacting();
      if (activeAuto !== null && activeAuto.trigger === 'auto') {
        try {
          await activeAuto.promise;
        } catch {}
      }
      if (scheduled.cancelled || this._pending !== scheduled) return;
      if (
        scheduled.instruction === undefined &&
        this.host.lastAutoCompactionCompletedAt() >= scheduled.requestedAt
      ) {
        this.clearScheduled(scheduled);
        return;
      }
      if (loopService.rawHistory().length === 0) {
        this.clearScheduled(scheduled);
        return;
      }
      const task = this.host.startManual(
        scheduled.instruction,
        scheduled.gate,
        scheduled.promptId,
      );
      this._pending = null;
      this.emitScheduleChanged();
      if (task === undefined) return;
      try {
        await task.promise;
      } catch {}
    } catch (error) {
      if (this._pending === scheduled) this.clearScheduled(scheduled);
      const payload = toKimiErrorPayload(error);
      void this.host.dispatcher.dispatch(
        new AgentErrorEvent({ ...payload, agentId: this.host.agentId }),
      );
    } finally {
      if (this._pending === scheduled) this.clearScheduled(scheduled);
      scheduled.gate.dispose();
      this.host.notifySettled();
    }
  }

  private waitForScheduleWake(): Promise<void> {
    const loop = this.host.loopService.loop;
    return new Promise<void>((resolve) => {
      const disposeQueue = loop.onDidChangeQueue(() => {
        disposeQueue();
        disposeEvents();
        resolve();
      });
      const disposeEvents = loop.subscribe(() => {
        disposeQueue();
        disposeEvents();
        resolve();
      });
    });
  }

  private clearScheduled(scheduled: ScheduledManualCompaction): void {
    if (this._pending !== scheduled) return;
    scheduled.cancelled = true;
    this._pending = null;
    scheduled.gate.dispose();
    this.emitScheduleChanged();
    this.host.notifySettled();
  }

  private emitScheduleChanged(): void {
    const pending = this.pending;
    this._onDidChangePending.fire(pending);
    void this.host.dispatcher.dispatch(
      new CompactionScheduleChanged({
        agentId: this.host.agentId,
        ...(pending === null ? {} : { promptId: pending.promptId, instruction: pending.instruction }),
      }),
    );
  }
}
