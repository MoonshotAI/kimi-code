/* oxlint-disable typescript-eslint/no-unsafe-declaration-merging -- Event2 class+payload-interface declaration merging is the sanctioned event-declaration idiom. */
import { Event2 } from '#/app/event/event2';
import type { PublicSessionLockHolder } from '#/persistence/interface/sessionLock';

export interface SessionAccessChangedPayload {
  readonly sessionId: string;
  readonly workspaceId: string;
  readonly writable: boolean;
  readonly reason?: 'takeover' | 'released' | 'acquired';
  readonly holder?: PublicSessionLockHolder;
}

export class SessionAccessChanged extends Event2<{ readonly payload: SessionAccessChangedPayload }> {
  static override readonly type = 'event.session.access_changed';
}
export interface SessionAccessChanged {
  readonly payload: SessionAccessChangedPayload;
}

export interface SessionArchivedPayload {
  readonly sessionId: string;
  readonly workspaceId: string;
}

export class SessionArchived extends Event2<{ readonly payload: SessionArchivedPayload }> {
  static override readonly type = 'event.session.archived';
}
export interface SessionArchived {
  readonly payload: SessionArchivedPayload;
}

export interface SessionRestoredPayload {
  readonly sessionId: string;
  readonly workspaceId: string;
}

export class SessionRestored extends Event2<{ readonly payload: SessionRestoredPayload }> {
  static override readonly type = 'event.session.restored';
}
export interface SessionRestored {
  readonly payload: SessionRestoredPayload;
}

export interface SessionDeletedPayload {
  readonly sessionId: string;
  readonly workspaceId: string;
  readonly session?: unknown;
}

export class SessionDeleted extends Event2<{ readonly payload: SessionDeletedPayload }> {
  static override readonly type = 'event.session.deleted';
}
export interface SessionDeleted {
  readonly payload: SessionDeletedPayload;
}

export interface SessionCreatedPayload {
  readonly agentId: string;
  readonly sessionId: string;
  readonly session: unknown;
}

export class SessionCreated extends Event2<{ readonly payload: SessionCreatedPayload }> {
  static override readonly type = 'event.session.created';
}
export interface SessionCreated {
  readonly payload: SessionCreatedPayload;
}
