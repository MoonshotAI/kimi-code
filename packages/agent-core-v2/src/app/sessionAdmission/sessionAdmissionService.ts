import type { IDisposable } from '#/_base/di/lifecycle';
import { Error2, ErrorCodes } from '#/errors';
import { sessionOccupiedError } from '#/persistence/interface/sessionLock';

import { ISessionAdmission, type SessionAdmissionSuspendOptions } from './sessionAdmission';

interface Suspension {
  readonly reason: string;
  readonly blockLockLease: boolean;
}

export class SessionAdmissionService implements ISessionAdmission {
  declare readonly _serviceBrand: undefined;

  private readonly suspensions = new Map<string, Set<Suspension>>();

  suspend(sessionIds: readonly string[], reason: string, options?: SessionAdmissionSuspendOptions): IDisposable {
    const suspension: Suspension = { reason, blockLockLease: options?.blockLockLease === true };
    const ids = [...new Set(sessionIds)];
    for (const id of ids) {
      const held = this.suspensions.get(id) ?? new Set<Suspension>();
      held.add(suspension);
      this.suspensions.set(id, held);
    }
    return {
      dispose: () => {
        for (const id of ids) {
          const held = this.suspensions.get(id);
          if (held === undefined) continue;
          held.delete(suspension);
          if (held.size === 0) this.suspensions.delete(id);
        }
      },
    };
  }

  assertAdmits(sessionId: string): void {
    const held = this.suspensions.get(sessionId);
    if (held === undefined) return;
    const [first] = held;
    if (first === undefined) return;
    if (first.blockLockLease) throw sessionOccupiedError(sessionId);
    throw new Error2(ErrorCodes.SESSION_BUSY, first.reason, { details: { sessionId } });
  }

  isLockLeaseSuspended(sessionId: string): boolean {
    return this.lockSuspension(sessionId) !== undefined;
  }

  assertLockLeaseAdmitted(sessionId: string): void {
    if (!this.isLockLeaseSuspended(sessionId)) return;
    throw sessionOccupiedError(sessionId);
  }

  private lockSuspension(sessionId: string): Suspension | undefined {
    const held = this.suspensions.get(sessionId);
    if (held === undefined) return undefined;
    for (const suspension of held) {
      if (suspension.blockLockLease) return suspension;
    }
    return undefined;
  }
}
