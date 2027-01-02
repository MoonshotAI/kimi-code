import { Disposable, toDisposable } from '#/_base/di/lifecycle';
import { Error2 } from '#/_base/errors/errors';
import { onUnexpectedError } from '#/_base/errors/unexpectedError';
import { ISessionAdmission } from '#/app/sessionAdmission/sessionAdmission';
import { IAppendLogStore } from '#/persistence/interface/appendLogStore';
import { ISessionLockService, type SessionLockLease } from '#/persistence/interface/sessionLock';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import { SessionErrors } from '#/session/errors';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { IWireService } from '#/wire/wire';

import { ISessionActivityView } from './sessionActivity';
import { ISessionRunGate } from './sessionRunGate';

const SESSION_LOCK_RELEASE_DELAY_MS = 3000;

export class SessionRunGateService extends Disposable implements ISessionRunGate {
  declare readonly _serviceBrand: undefined;

  private timer: ReturnType<typeof setTimeout> | undefined;
  private releasing = false;
  private openedReadOnly = false;
  private inFlightLeases = 0;

  constructor(
    @ISessionContext private readonly ctx: ISessionContext,
    @ISessionLockService private readonly sessionLocks: ISessionLockService,
    @IAppendLogStore private readonly appendLogStore: IAppendLogStore,
    @IAgentLifecycleService private readonly agents: IAgentLifecycleService,
    @ISessionActivityView private readonly activity: ISessionActivityView,
    @ISessionAdmission private readonly admission: ISessionAdmission,
  ) {
    super();
    this._register(this.activity.onDidChange(() => this.schedule()));
    this._register(
      this.sessionLocks.onDidHold((event) => {
        if (event.sessionId === this.ctx.sessionId) this.schedule();
      }),
    );
    this._register(
      toDisposable(() => {
        this.cancelTimer();
        this.sessionLocks.release(this.ctx.sessionId);
      }),
    );
  }

  begin(): void {
    this.admission.assertAdmits(this.ctx.sessionId);
    this.hold();
  }

  private hold(): void {
    this.sessionLocks.hold(this.ctx.sessionId);
    this.checkWritable();
  }

  private isReadOnly(): boolean {
    return this.openedReadOnly || this.agents.list().some((agent) =>
      this.agents.handleOf(agent.agentId)?.accessor.get(IWireService).readOnly === true,
    );
  }

  private checkWritable(): void {
    const sessionId = this.ctx.sessionId;
    const stale =
      this.isReadOnly() ||
      this.agents
        .list()
        .some(
          (agent) =>
            this.agents.handleOf(agent.agentId)?.accessor.get(IWireService).externallyModified() ??
            false,
        );
    if (!stale) return;
    this.sessionLocks.release(sessionId);
    throw new Error2(
      SessionErrors.codes.SESSION_STALE,
      `Session "${sessionId}" was updated by another client; reload it before continuing`,
      { details: { sessionId } },
    );
  }

  acquire(): SessionLockLease {
    this.admission.assertLockLeaseAdmitted(this.ctx.sessionId);
    this.hold();
    return this.trackLease(this.sessionLocks.lease(this.ctx.sessionId));
  }

  tryAcquire(): SessionLockLease | undefined {
    if (this.admission.isLockLeaseSuspended(this.ctx.sessionId)) return undefined;
    if (this.isReadOnly() || !this.sessionLocks.tryHold(this.ctx.sessionId)) {
      this.openedReadOnly = true;
      return undefined;
    }
    this.checkWritable();
    return this.trackLease(this.sessionLocks.lease(this.ctx.sessionId));
  }

  inFlightCount(): number {
    return this.inFlightLeases;
  }

  private trackLease(lease: SessionLockLease): SessionLockLease {
    this.inFlightLeases += 1;
    let released = false;
    return {
      sessionId: lease.sessionId,
      release: () => {
        if (released) return;
        released = true;
        this.inFlightLeases = Math.max(0, this.inFlightLeases - 1);
        lease.release();
      },
    };
  }

  private schedule(): void {
    this.cancelTimer();
    if (this.activity.state().busy) return;
    if (!this.sessionLocks.held(this.ctx.sessionId)) return;
    this.timer = setTimeout(() => {
      void this.releaseWhenIdle();
    }, SESSION_LOCK_RELEASE_DELAY_MS);
  }

  private async releaseWhenIdle(): Promise<void> {
    if (this.releasing) return;
    this.releasing = true;
    try {
      if (this.activity.state().busy) return;
      try {
        await Promise.all(this.liveWires().map((wire) => wire.flush()));
        await this.appendLogStore.flush();
      } catch (error) {
        onUnexpectedError(error);
        return;
      }
      if (this.activity.state().busy) return;
      this.sessionLocks.release(this.ctx.sessionId);
    } finally {
      this.releasing = false;
      if (!this.activity.state().busy && this.sessionLocks.held(this.ctx.sessionId)) {
        this.schedule();
      }
    }
  }

  private liveWires(): IWireService[] {
    const wires: IWireService[] = [];
    for (const agent of this.agents.list()) {
      const wire = this.agents.handleOf(agent.agentId)?.accessor.get(IWireService);
      if (wire !== undefined) wires.push(wire);
    }
    return wires;
  }

  private cancelTimer(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
  }
}
