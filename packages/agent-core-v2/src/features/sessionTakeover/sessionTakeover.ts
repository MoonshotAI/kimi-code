import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import type { PublicSessionLockHolder } from '#/persistence/interface/sessionLock';

export type SessionTakeoverMode = 'graceful' | 'kill_background' | 'inspect' | 'cancel';

export type SessionTakeoverActivity = 'idle' | 'busy' | 'awaiting_interaction' | 'compacting';

export type SessionTakeoverDeclineReason =
  | 'busy'
  | 'background_tasks'
  | 'compacting'
  | 'awaiting_interaction'
  | 'flush_failed'
  | 'quiescence_timeout';

export interface SessionTakeoverBackgroundTask {
  readonly taskId: string;
  readonly toolName?: string;
  readonly description?: string;
  readonly startedAt?: number;
}

export type SessionTakeoverResult =
  | { readonly status: 'accepted' | 'already_writable'; readonly sessionId: string }
  | {
      readonly status: 'inspected';
      readonly sessionId: string;
      readonly available: boolean;
      readonly activity: SessionTakeoverActivity;
      readonly backgroundTasks: readonly SessionTakeoverBackgroundTask[];
    }
  | {
      readonly status: 'declined';
      readonly sessionId: string;
      readonly reason: SessionTakeoverDeclineReason;
      readonly backgroundTasks?: readonly SessionTakeoverBackgroundTask[];
    }
  | { readonly status: 'timeout'; readonly sessionId: string }
  | { readonly status: 'cancelled'; readonly sessionId: string };

export interface SessionTakeoverOptions {
  readonly mode?: SessionTakeoverMode;
  readonly requestId?: string;
  readonly signal?: AbortSignal;
}

export interface SessionAccessState {
  readonly writable: boolean;
  readonly holder?: PublicSessionLockHolder;
}

export interface ISessionTakeoverService {
  readonly _serviceBrand: undefined;

  takeover(sessionId: string, options?: SessionTakeoverOptions): Promise<SessionTakeoverResult>;
  sessionAccess(sessionId: string): SessionAccessState;
  wasTakenOverLocally(sessionId: string): boolean;
}

export const ISessionTakeoverService: ServiceIdentifier<ISessionTakeoverService> =
  createDecorator<ISessionTakeoverService>('sessionTakeoverService');
