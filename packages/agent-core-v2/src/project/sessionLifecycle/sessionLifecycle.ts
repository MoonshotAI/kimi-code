import { randomUUID } from 'node:crypto';

import type { SyncDescriptor } from '#/_base/di/descriptors';
import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import type { ISessionScopeHandle } from '#/_base/di/scope';
import { type Event, type IWaitUntil } from '#/_base/event';
import type { BindAgentInput } from '#/features/agentProfile/agent/profile';
import type { McpServerConfig } from '#/mcpCore/config-schema';
import type { AdditionalDirsMode } from '#/session/additionalDirs/additionalDirs';
import type { SessionMeta } from '#/session/sessionMetadata/sessionMetadata';
import type { ClientKind, VisibilityClientKind } from '#/app/clientKind/clientKind';

export function createSessionId(): string {
  return `session_${randomUUID()}`;
}

export type SessionCreateSource = 'startup' | 'resume' | 'reclaimed' | 'fork';

export type SessionCloseReason = 'exit' | 'reclaim' | 'archive';

export interface CloseSessionOptions {
  readonly keepLeftovers?: boolean;
}

export interface CreateSessionOptions {
  readonly sessionId?: string;
  readonly workDir: string;
  readonly additionalDirs?: readonly string[];
  readonly mainAgentBinding?: BindAgentInput;
  readonly ensureMainAgent?: boolean;
  readonly environmentId?: string;
  readonly environmentCwd?: string;
  readonly mcpServers?: Readonly<Record<string, McpServerConfig>>;
  readonly disabledMcpSources?: readonly string[];
  readonly clientKind?: ClientKind;
  readonly visibility?: readonly VisibilityClientKind[];
  readonly prepare?: (session: ISessionScopeHandle) => Promise<void>;
}

export interface ForkSessionOptions {
  readonly sourceSessionId: string;
  readonly newSessionId?: string;
  readonly title?: string;
  readonly metadata?: Record<string, unknown>;
  readonly turnIndex?: number;
  readonly additionalDirs?: readonly string[];
  readonly clientKind?: ClientKind;
  readonly visibility?: readonly VisibilityClientKind[];
}

export interface ResumeSessionOptions {
  readonly additionalDirs?: readonly string[];
  readonly additionalDirsMode?: AdditionalDirsMode;
  readonly mcpServers?: Readonly<Record<string, McpServerConfig>>;
  readonly disabledMcpSources?: readonly string[];
}

export function changesOpenSession(opts: ResumeSessionOptions | undefined): boolean {
  return opts?.mcpServers !== undefined || requestsDirs(opts);
}

export function requestsDirs(opts: ResumeSessionOptions | undefined): boolean {
  return opts?.additionalDirsMode === 'replace' || (opts?.additionalDirs?.length ?? 0) > 0;
}

export interface MoveSessionOptions {
  readonly sessionId: string;
  readonly workDir: string;
  readonly environmentCwd?: string;
}

export interface CreateChildSessionOptions {
  readonly sourceSessionId: string;
  readonly newSessionId?: string;
  readonly title?: string;
  readonly metadata?: Record<string, unknown>;
  readonly clientKind?: ClientKind;
}

export interface SessionCreatedEvent {
  readonly sessionId: string;
  readonly handle: ISessionScopeHandle;
  readonly source: SessionCreateSource;
}

export interface SessionClosedEvent {
  readonly sessionId: string;
}

export interface SessionWillCloseEvent {
  readonly sessionId: string;
  readonly handle: ISessionScopeHandle;
  readonly reason: SessionCloseReason;
  readonly suppressExternalHooks?: boolean;
}

export interface SessionArchivedEvent {
  readonly sessionId: string;
}

export interface SessionForkedEvent {
  readonly sourceSessionId: string;
  readonly sessionId: string;
}

export interface SessionWillCreateEvent {
  readonly sessionId: string;
  readonly onDidCreateScope: Event<ISessionScopeHandle>;
  readSeed<T>(id: ServiceIdentifier<T>): T;
  contributeSeed<T>(id: ServiceIdentifier<T>, value: T | SyncDescriptor<T>): void;
  onSessionDispose(dispose: () => void): void;
}

export interface ISessionLifecycleService {
  readonly _serviceBrand: undefined;

  readonly onWillCreateSession: Event<SessionWillCreateEvent>;
  readonly onDidCreateSession: Event<SessionCreatedEvent & IWaitUntil>;
  readonly onWillCloseSession: Event<SessionWillCloseEvent & IWaitUntil>;
  readonly onDidCloseSession: Event<SessionClosedEvent>;
  readonly onDidArchiveSession: Event<SessionArchivedEvent>;
  readonly onDidForkSession: Event<SessionForkedEvent>;
  create(opts: CreateSessionOptions): Promise<ISessionScopeHandle>;
  move(opts: MoveSessionOptions): Promise<ISessionScopeHandle>;
  get(sessionId: string): ISessionScopeHandle | undefined;
  list(): readonly ISessionScopeHandle[];
  resume(sessionId: string, opts?: ResumeSessionOptions): Promise<ISessionScopeHandle | undefined>;
  close(sessionId: string, reason?: Exclude<SessionCloseReason, 'archive'>, options?: CloseSessionOptions): Promise<void>;
  archive(sessionId: string): Promise<void>;
  restore(sessionId: string, opts?: ResumeSessionOptions): Promise<ISessionScopeHandle | undefined>;
  delete(sessionId: string): Promise<void>;
  fork(opts: ForkSessionOptions): Promise<SessionMeta>;
  createChild(opts: CreateChildSessionOptions): Promise<SessionMeta>;
}

export const ISessionLifecycleService: ServiceIdentifier<ISessionLifecycleService> =
  createDecorator<ISessionLifecycleService>('sessionLifecycleService');
