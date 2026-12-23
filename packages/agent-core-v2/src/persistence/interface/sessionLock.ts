import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import { Disposable } from '#/_base/di/lifecycle';
import { Error2, isError2 } from '#/_base/errors/errors';
import { Emitter, type Event } from '#/_base/event';

import { SessionErrors } from '#/session/errors';

export interface SessionLockHolder {
  readonly version: number;
  readonly token: string;
  readonly pid: number;
  readonly hostname: string;
  readonly startedAt: number;
  readonly clientIdentity: string;
  readonly clientDisplayName?: string;
  readonly liveness?: string;
}

export interface SessionLockLease {
  readonly sessionId: string;
  release(): void;
}

export interface SessionLockHeldEvent {
  readonly sessionId: string;
}

export type PublicSessionLockHolder = Pick<
  SessionLockHolder,
  'pid' | 'hostname' | 'startedAt' | 'clientIdentity' | 'clientDisplayName'
>;

export interface SessionLockHandoff {
  readonly targetPid: number;
  readonly targetStartedAt?: number;
  readonly targetLiveness?: string;
  readonly hostname?: string;
  readonly requestId: string;
  readonly expiresAt: number;
}

export const SESSION_LOCK_HANDOFF_SUFFIX = '.handoff';

export const HANDED_OFF_TTL_MS = 60_000;

export interface ISessionLockService {
  readonly _serviceBrand: undefined;

  readonly onDidHold: Event<SessionLockHeldEvent>;

  hold(sessionId: string, options?: { required?: boolean }): void;
  tryHold(sessionId: string): boolean;
  release(sessionId: string): void;
  lease(sessionId: string): SessionLockLease;
  held(sessionId: string): boolean;
  peekHolder(sessionId: string): SessionLockHolder | undefined;
  releaseForHandoff(sessionId: string): boolean;
  allowAfterHandoff(sessionId: string): void;
}

export const ISessionLockService: ServiceIdentifier<ISessionLockService> =
  createDecorator<ISessionLockService>('sessionLockService');

export function toPublicSessionLockHolder(holder: PublicSessionLockHolder | undefined): PublicSessionLockHolder | undefined {
  if (holder === undefined) return undefined;
  return {
    pid: holder.pid,
    hostname: holder.hostname,
    startedAt: holder.startedAt,
    clientIdentity: holder.clientIdentity,
    ...(holder.clientDisplayName === undefined ? {} : { clientDisplayName: holder.clientDisplayName }),
  };
}

export function sessionOccupiedError(sessionId: string, holder?: PublicSessionLockHolder): Error2 {
  const message = holder?.clientDisplayName
    ? `This session is in use by another ${holder.clientDisplayName} instance. Stop the session in that instance or exit it, then try again.`
    : 'This session is in use by another Kimi Code process. Stop the session in that process or exit it, then try again.';
  return new Error2(SessionErrors.codes.SESSION_OCCUPIED, message, {
    details: { sessionId, holder: toPublicSessionLockHolder(holder) },
  });
}

interface HeldState {
  readonly token: string;
  held: boolean;
  leases: number;
}

export abstract class SessionLockHolds extends Disposable implements ISessionLockService {
  declare readonly _serviceBrand: undefined;

  private readonly heldSessions = new Map<string, HeldState>();
  private readonly handedOff = new Map<string, number>();
  private readonly holdEmitter = this._register(new Emitter<SessionLockHeldEvent>());
  readonly onDidHold: Event<SessionLockHeldEvent> = this.holdEmitter.event;

  protected abstract publish(sessionId: string, required?: boolean): string;
  protected isCurrent?(sessionId: string, token: string): boolean;
  protected isTokenOnDisk?(sessionId: string, token: string): boolean;
  protected abstract unpublish(sessionId: string, token: string): void;

  hold(sessionId: string, options?: { required?: boolean }): void {
    this.stateFor(sessionId, options?.required === true).held = true;
  }

  tryHold(sessionId: string): boolean {
    if (this.wasHandedOff(sessionId) && !this.held(sessionId)) return false;
    try {
      this.hold(sessionId);
      return true;
    } catch (error) {
      if (isError2(error) && error.code === SessionErrors.codes.SESSION_OCCUPIED) return false;
      throw error;
    }
  }

  release(sessionId: string): void {
    const state = this.heldSessions.get(sessionId);
    if (state === undefined || !state.held) return;
    state.held = false;
    this.unpublishIfUnused(sessionId, state);
  }

  lease(sessionId: string): SessionLockLease {
    const state = this.stateFor(sessionId);
    state.leases += 1;
    let released = false;
    return {
      sessionId,
      release: () => {
        if (released) return;
        released = true;
        state.leases = Math.max(0, state.leases - 1);
        this.unpublishIfUnused(sessionId, state);
      },
    };
  }

  held(sessionId: string): boolean {
    return this.currentState(sessionId) !== undefined;
  }

  peekHolder(_sessionId: string): SessionLockHolder | undefined {
    return undefined;
  }

  allowAfterHandoff(sessionId: string): void {
    this.handedOff.delete(sessionId);
  }

  releaseForHandoff(sessionId: string): boolean {
    this.handedOff.set(sessionId, Date.now() + HANDED_OFF_TTL_MS);
    const state = this.heldSessions.get(sessionId);
    const token = state?.token;
    if (state !== undefined) {
      state.held = false;
      state.leases = 0;
      this.heldSessions.delete(sessionId);
      this.unpublish(sessionId, state.token);
    }
    return !(token !== undefined && this.isTokenOnDisk?.(sessionId, token) === true);
  }

  override dispose(): void {
    this.releaseAll();
    super.dispose();
  }

  protected get holding(): boolean {
    return this.heldSessions.size > 0;
  }

  protected releaseAll(): void {
    const held = [...this.heldSessions];
    this.heldSessions.clear();
    for (const [sessionId, state] of held) this.unpublish(sessionId, state.token);
  }

  private currentState(sessionId: string): HeldState | undefined {
    const state = this.heldSessions.get(sessionId);
    if (state === undefined || this.isCurrent?.(sessionId, state.token) !== false) return state;
    this.heldSessions.delete(sessionId);
    this.unpublish(sessionId, state.token);
    return undefined;
  }

  private stateFor(sessionId: string, required = false): HeldState {
    let state = this.currentState(sessionId);
    if (state === undefined) {
      state = { token: this.publish(sessionId, required), held: false, leases: 0 };
      this.heldSessions.set(sessionId, state);
      this.handedOff.delete(sessionId);
      this.holdEmitter.fire({ sessionId });
    }
    return state;
  }

  private wasHandedOff(sessionId: string): boolean {
    const until = this.handedOff.get(sessionId);
    if (until === undefined) return false;
    if (Date.now() < until) return true;
    this.handedOff.delete(sessionId);
    return false;
  }

  private unpublishIfUnused(sessionId: string, state: HeldState): void {
    if (state.held || state.leases > 0) return;
    if (this.heldSessions.get(sessionId) !== state) return;
    this.heldSessions.delete(sessionId);
    this.unpublish(sessionId, state.token);
  }
}
