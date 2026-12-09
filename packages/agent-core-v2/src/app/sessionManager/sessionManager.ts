import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import type { ISessionScopeHandle } from '#/_base/di/scope';
import type { Event, IWaitUntil } from '#/_base/event';
import type { SessionSummary } from '#/app/sessionIndex/sessionIndex';
import type { SessionMeta } from '#/session/sessionMetadata/sessionMetadata';
import type {
  CreateChildSessionOptions,
  CreateSessionOptions,
  ForkSessionOptions,
  ResumeSessionOptions,
  SessionArchivedEvent,
  SessionClosedEvent,
  SessionCreatedEvent,
  SessionForkedEvent,
  SessionWillCloseEvent,
  SessionWillCreateEvent,
} from '#/project/sessionLifecycle/sessionLifecycle';

export interface CreateManagedSessionOptions extends CreateSessionOptions {
  readonly workspaceId?: string;
}

export interface MoveManagedSessionOptions {
  readonly sessionId: string;
  readonly workDir: string;
  readonly workspaceId?: string;
}

export interface UnguardedSessionLifecycle {
  archive(): Promise<void>;
  restore(): Promise<ISessionScopeHandle | undefined>;
}

export interface ISessionManager {
  readonly _serviceBrand: undefined;
  readonly onWillCreateSession?: Event<SessionWillCreateEvent>;
  readonly onDidCreateSession?: Event<SessionCreatedEvent & IWaitUntil>;
  readonly onWillCloseSession?: Event<SessionWillCloseEvent & IWaitUntil>;
  readonly onDidCloseSession?: Event<SessionClosedEvent>;
  readonly onWillDeleteSession?: Event<{ readonly sessionId: string } & IWaitUntil>;
  readonly onDidArchiveSession?: Event<SessionArchivedEvent>;
  readonly onDidForkSession?: Event<SessionForkedEvent>;
  resolveCreationEnvironment(options: CreateManagedSessionOptions): Promise<{
    readonly workspaceId: string;
    readonly environmentId?: string;
    readonly environmentCwd?: string;
  }>;
  create(options: CreateManagedSessionOptions): Promise<ISessionScopeHandle>;
  moveToWorkDir(options: MoveManagedSessionOptions): Promise<ISessionScopeHandle>;
  resume(
    sessionId: string,
    options?: ResumeSessionOptions,
  ): Promise<ISessionScopeHandle | undefined>;
  get(sessionId: string): ISessionScopeHandle | undefined;
  status(sessionId: string): Promise<SessionSummary | undefined>;
  whenResumeSettled(sessionId: string): Promise<void>;
  withLifecycleSerialization<T>(
    sessionId: string,
    work: (unguarded: UnguardedSessionLifecycle) => Promise<T>,
  ): Promise<T>;
  list(): readonly ISessionScopeHandle[];
  close(sessionId: string): Promise<void>;
  move(
    sessionId: string,
    destination: { readonly workspaceId: string; readonly root: string },
  ): Promise<ISessionScopeHandle>;
  closeIfIdle(sessionId: string, idleTimeoutMs: number): Promise<boolean>;
  archive(sessionId: string): Promise<void>;
  restore(
    sessionId: string,
    options?: ResumeSessionOptions,
  ): Promise<ISessionScopeHandle | undefined>;
  delete(sessionId: string): Promise<void>;
  fork(options: ForkSessionOptions): Promise<SessionMeta>;
  createChild(options: CreateChildSessionOptions): Promise<SessionMeta>;
}

export const ISessionManager: ServiceIdentifier<ISessionManager> =
  createDecorator<ISessionManager>('sessionManager');
