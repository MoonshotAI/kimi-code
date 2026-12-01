import { Disposable, toDisposable } from '#/_base/di/lifecycle';
import { ScopeActivation, registerScopedService } from '#/_base/di/scope';
import { Error2 } from '#/_base/errors/errors';
import { LifecycleScope } from '#/app/scopes';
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

  private checkWritable(): void {
    const sessionId = this.ctx.sessionId;
    const stale =
      this.openedReadOnly ||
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
    this.hold();
    return this.sessionLocks.lease(this.ctx.sessionId);
  }

  tryAcquire(): SessionLockLease | undefined {
    if (this.openedReadOnly || !this.sessionLocks.tryHold(this.ctx.sessionId)) {
      this.openedReadOnly = true;
      return undefined;
    }
    this.checkWritable();
    return this.sessionLocks.lease(this.ctx.sessionId);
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
      await this.appendLogStore.flush().catch(() => undefined);
      if (this.activity.state().busy) return;
      this.sessionLocks.release(this.ctx.sessionId);
    } finally {
      this.releasing = false;
      if (!this.activity.state().busy && this.sessionLocks.held(this.ctx.sessionId)) {
        this.schedule();
      }
    }
  }

  private cancelTimer(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
  }
}

registerScopedService(
  LifecycleScope.Session,
  ISessionRunGate,
  SessionRunGateService,
  ScopeActivation.OnScopeCreated,
  'sessionActivity',
);
