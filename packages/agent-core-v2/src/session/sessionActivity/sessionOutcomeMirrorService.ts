import { Disposable, DisposableStore } from '#/_base/di/lifecycle';
import { isUserCancellation } from '#/_base/utils/abort';
import { IEventBus } from '#/app/event/eventBus';
import { onLoopEvent } from '#/agent/loop/agentLoopEvent';
import { IAgentLoopService } from '#/agent/loop/loop';
import { ContextUndone } from '#/agent/undo/undoService';
import { IEventDispatcher } from '#/state/eventDispatcher';
import {
  IAgentLifecycleService,
  MAIN_AGENT_ID,
} from '#/session/agentLifecycle/agentLifecycle';
import { ISessionMetadata } from '#/session/sessionMetadata/sessionMetadata';

import type { SessionTurnOutcome } from './sessionActivity';
import { ISessionOutcomeMirror } from './sessionOutcomeMirror';

export class SessionOutcomeMirror extends Disposable implements ISessionOutcomeMirror {
  declare readonly _serviceBrand: undefined;

  private lastPersisted: SessionTurnOutcome | undefined;
  private lastPersistedTurnId: number | undefined;
  private adopted = false;
  private turnStartedHere = false;
  private mainSubscription: DisposableStore | undefined;
  private readonly metadataReady: Promise<void>;

  constructor(
    @IAgentLifecycleService private readonly agents: IAgentLifecycleService,
    @ISessionMetadata private readonly metadata: ISessionMetadata,
  ) {
    super();
    this.metadataReady = this.metadata
      .read()
      .then((meta) => {
        if (!this.adopted) this.lastPersisted = meta.lastTurnReason;
      })
      .catch(() => {});
    this.attachMain();
    this._register(this.agents.onDidCreate((agent) => {
      if (agent.agentId === MAIN_AGENT_ID) this.attachMain();
    }));
    this._register(this.agents.onDidClose((agent) => {
      if (agent.agentId !== MAIN_AGENT_ID) return;
      this.mainSubscription?.dispose();
      this.mainSubscription = undefined;
    }));
    this._register({
      dispose: () => {
        this.mainSubscription?.dispose();
        this.mainSubscription = undefined;
      },
    });
  }

  private attachMain(): void {
    if (this.mainSubscription !== undefined) return;
    const handle = this.agents.handleOf(MAIN_AGENT_ID);
    const bus = handle?.accessor.get(IEventBus) as IEventBus | undefined;
    if (bus === undefined) return;
    const subscription = new DisposableStore();
    this.mainSubscription = subscription;
    const dispatcher = handle?.accessor.get(IEventDispatcher) as IEventDispatcher | undefined;
    const loop = handle?.accessor.get(IAgentLoopService) as IAgentLoopService | undefined;
    if (dispatcher !== undefined) {
      subscription.add(
        dispatcher.afterRestore('session-outcome-mirror', () => this.reconcileAfterRestore(loop)),
      );
    }
    const committedTurnIds = new Set<number>();
    const markCommitted = (turnId: number): void => {
      if (committedTurnIds.has(turnId)) return;
      committedTurnIds.add(turnId);
      this.turnStartedHere = true;
      this.write(undefined);
    };
    subscription.add(onLoopEvent(bus, 'step.started', (event) => markCommitted(event.turnId)));
    subscription.add(onLoopEvent(bus, 'turn.resumed', (event) => markCommitted(event.turnId)));
    subscription.add(onLoopEvent(bus, 'message.appended', (event) => {
      if (event.blocked === true || (event.source !== 'normal' && event.source !== 'notify')) return;
      markCommitted(event.turnId);
    }));
    subscription.add(
      onLoopEvent(bus, 'turn.ended', (event) => {
        if (!committedTurnIds.delete(event.turnId)) return;
        const { outcome } = event;
        if (outcome.type === 'done') {
          this.write('completed', { turnId: event.turnId });
          return;
        }
        if (outcome.type === 'failed' || outcome.type === 'blocked') {
          this.write('failed', { turnId: event.turnId });
          return;
        }
        if (outcome.type === 'aborted' && isUserCancellation(outcome.reason)) {
          this.write('cancelled', { turnId: event.turnId });
        }
      }),
    );
    subscription.add(
      bus.subscribe(ContextUndone, (event) => {
        if (
          event.fromTurnId !== undefined &&
          this.lastPersistedTurnId !== undefined &&
          this.lastPersistedTurnId < event.fromTurnId
        ) {
          return;
        }
        this.write(undefined);
      }),
    );
    this.seedFromWire(loop);
  }

  private seedFromWire(loop: IAgentLoopService | undefined): void {
    if (loop === undefined) return;
    const lastEnded = readLastEnded(loop);
    if (lastEnded === undefined) return;
    void this.metadataReady.then(() => {
      if (this.turnStartedHere || this.lastPersisted !== undefined) return;
      this.adoptLastEnded(lastEnded);
    });
  }

  private adoptLastEnded(lastEnded: { readonly turnId: number; readonly reason: SessionTurnOutcome }): void {
    this.write(lastEnded.reason, { touchUpdatedAt: false, turnId: lastEnded.turnId });
  }

  private async reconcileAfterRestore(loop: IAgentLoopService | undefined): Promise<void> {
    await this.metadataReady;
    if (this.turnStartedHere || loop === undefined) return;
    const lastEnded = readLastEnded(loop);
    if (this.lastPersisted === undefined) {
      if (lastEnded !== undefined) this.adoptLastEnded(lastEnded);
      return;
    }
    if (lastEnded === undefined) {
      this.write(undefined, { touchUpdatedAt: false });
      return;
    }
    if (this.lastPersistedTurnId === undefined) this.lastPersistedTurnId = lastEnded.turnId;
  }

  private write(
    outcome: SessionTurnOutcome | undefined,
    opts?: { readonly touchUpdatedAt?: boolean; readonly turnId?: number },
  ): void {
    if (outcome === this.lastPersisted) {
      if (opts?.turnId !== undefined) this.lastPersistedTurnId = opts.turnId;
      return;
    }
    this.adopted = true;
    const previous = this.lastPersisted;
    const previousTurnId = this.lastPersistedTurnId;
    this.lastPersisted = outcome;
    this.lastPersistedTurnId =
      outcome === undefined ? undefined : (opts?.turnId ?? this.lastPersistedTurnId);
    void this.metadata
      .update({ lastTurnReason: outcome }, { touchUpdatedAt: opts?.touchUpdatedAt })
      .catch(() => {
        if (this.lastPersisted === outcome) {
          this.lastPersisted = previous;
          this.lastPersistedTurnId = previousTurnId;
        }
      });
  }
}

function readLastEnded(loop: IAgentLoopService): { readonly turnId: number; readonly reason: SessionTurnOutcome } | undefined {
  const lastEnded = loop.lastRecordedTurnOutcome();
  if (lastEnded === undefined) return undefined;
  const reason: SessionTurnOutcome =
    lastEnded.reason === 'completed'
      ? 'completed'
      : lastEnded.reason === 'cancelled'
        ? 'cancelled'
        : 'failed';
  return { turnId: lastEnded.turnId, reason };
}
