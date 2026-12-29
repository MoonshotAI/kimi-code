import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import type { IDisposable } from '#/_base/di/lifecycle';

export interface SessionAdmissionSuspendOptions {
  readonly blockLockLease?: boolean;
}

export interface ISessionAdmission {
  readonly _serviceBrand: undefined;

  suspend(sessionIds: readonly string[], reason: string, options?: SessionAdmissionSuspendOptions): IDisposable;
  assertAdmits(sessionId: string): void;
  isLockLeaseSuspended(sessionId: string): boolean;
  assertLockLeaseAdmitted(sessionId: string): void;
}

export const ISessionAdmission: ServiceIdentifier<ISessionAdmission> =
  createDecorator<ISessionAdmission>('sessionAdmission');
