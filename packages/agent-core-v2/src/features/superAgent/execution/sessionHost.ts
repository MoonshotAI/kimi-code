import type { ServicesAccessor } from '#/_base/di/instantiation';
import type { ISessionScopeHandle } from '#/_base/di/scope';
import type { PromptOrigin } from '#/agent/contextMemory/types';
import { IAgentLoopService } from '#/agent/loop/loop';
import { loopUserEntry } from '#/agent/loop/userEntry';
import { IAgentPermissionModeService } from '#/agent/permissionMode/permissionMode';
import type { ISessionManager } from '#/app/sessionManager/sessionManager';
import { LOCAL_ENVIRONMENT_ID } from '#/environment/environment';
import { IAgentLifecycleService, MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionMetadata } from '#/session/sessionMetadata/sessionMetadata';

import type {
  SuperAgentSessionHost,
  SuperAgentSessionRef,
  SuperAgentSubmitOrigin,
  SuperAgentWorkerRequest,
} from '../engine/ports';
import type { SuperAgentWorktreeService } from './worktree';

export const SUPERAGENT_ROUTER_SESSION_PREFIX = 'superagent-router-';
export const SUPERAGENT_WORKER_SESSION_PREFIX = 'superagent-worker-';
export const SUPERAGENT_ROUTER_PROFILE_NAME = 'superagent-router';
export const SUPERAGENT_WORKER_PROFILE_NAME = 'superagent-worker';
export const SUPERAGENT_TICKET_META_KEY = 'superagentTicketId';
export const SUPERAGENT_ASSIGNMENT_META_KEY = 'superagentAssignmentId';
export const SUPERAGENT_MANDATE_META_KEY = 'superagentMandateId';
export const SUPERAGENT_THREAD_META_KEY = 'superagentThreadKey';
const SESSION_SLUG_LIMIT = 64;
const DELIVERED_EFFECT_LIMIT = 512;

export class SuperAgentSessionHostError extends Error {
  readonly code:
    | 'superagent.unknown_workspace'
    | 'superagent.session_create_failed'
    | 'superagent.session_unavailable';

  constructor(code: SuperAgentSessionHostError['code'], message: string, cause?: unknown) {
    super(message);
    this.name = 'SuperAgentSessionHostError';
    this.code = code;
    if (cause !== undefined) this.cause = cause;
  }
}

export type SuperAgentSessionManagerPort = Pick<
  ISessionManager,
  'create' | 'resume' | 'get' | 'close'
>;

export interface SuperAgentSessionHostOptions {
  readonly workspaceId: string;
  readonly sessions: SuperAgentSessionManagerPort;
  readonly worktrees: SuperAgentWorktreeService;
  readonly stateDir: (workspaceId: string) => string;
  readonly routerModel?: string;
  readonly workerModel?: string;
  readonly workspaceRoot: (workspaceId: string) => string | undefined;
}

export function sessionSlug(raw: string, limit: number = SESSION_SLUG_LIMIT): string {
  const slug = raw
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, '-')
    .replaceAll(/^-+|-+$/g, '');
  if (slug.length === 0) return 'workspace';
  return slug.length <= limit ? slug : slug.slice(0, limit).replaceAll(/-+$/g, '');
}

export function routerSessionId(workspaceId: string): string {
  return `${SUPERAGENT_ROUTER_SESSION_PREFIX}${sessionSlug(workspaceId)}`;
}

export function workerSessionId(ticketId: string): string {
  return `${SUPERAGENT_WORKER_SESSION_PREFIX}${sessionSlug(ticketId)}`;
}

export function submitOriginOf(origin: SuperAgentSubmitOrigin): PromptOrigin {
  return { kind: 'system_trigger', name: `superagent_${origin.kind}` };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class SuperAgentSessionHostService implements SuperAgentSessionHost {
  private readonly options: SuperAgentSessionHostOptions;
  private readonly tails = new Map<string, Promise<unknown>>();
  private readonly deliveredEffects = new Map<string, Set<string>>();
  private readonly deliveredOrder: { readonly sessionId: string; readonly effectId: string }[] = [];

  constructor(options: SuperAgentSessionHostOptions) {
    if (options.workspaceId.trim().length === 0) {
      throw new TypeError('superagent session host requires a workspace id');
    }
    this.options = options;
  }

  async ensureRouter(workspaceId: string): Promise<SuperAgentSessionRef> {
    const root = this.rootOf(workspaceId);
    const sessionId = routerSessionId(workspaceId);
    if (this.options.sessions.get(sessionId) !== undefined) {
      return { sessionId, created: false };
    }
    const resumed = await this.resumeQuietly(sessionId);
    if (resumed !== undefined) {
      await this.writeMetadata(resumed, { superagentRole: 'router' });
      return { sessionId, created: false };
    }
    const handle = await this.createSession({
      sessionId,
      workDir: root,
      profile: SUPERAGENT_ROUTER_PROFILE_NAME,
      workspaceId,
      ...(this.options.routerModel === undefined ? {} : { model: this.options.routerModel }),
    });
    await this.writeMetadata(handle, { superagentRole: 'router' });
    return { sessionId, created: true };
  }

  async ensureWorker(request: SuperAgentWorkerRequest): Promise<SuperAgentSessionRef> {
    const workspaceId = this.options.workspaceId;
    const root = this.rootOf(workspaceId);
    const sessionId = workerSessionId(request.ticketId);
    const worktree = await this.options.worktrees.ensure({
      repoRoot: root,
      stateDir: this.options.stateDir(workspaceId),
      ticketId: request.ticketId,
      title: request.title,
    });
    const live = this.options.sessions.get(sessionId);
    if (live !== undefined) {
      await this.prepareWorker(live, request);
      return { sessionId, created: false };
    }
    const resumed = await this.resumeQuietly(sessionId);
    if (resumed !== undefined) {
      await this.prepareWorker(resumed, request);
      return { sessionId, created: false };
    }
    const handle = await this.createSession({
      sessionId,
      workDir: worktree.path,
      profile: SUPERAGENT_WORKER_PROFILE_NAME,
      workspaceId,
      environmentCwd: worktree.path,
      ...(this.options.workerModel === undefined ? {} : { model: this.options.workerModel }),
    });
    await this.prepareWorker(handle, request);
    return { sessionId, created: true };
  }

  async submit(sessionId: string, text: string, origin: SuperAgentSubmitOrigin): Promise<void> {
    const previous = this.tails.get(sessionId) ?? Promise.resolve();
    const run = previous.then(
      () => this.submitNow(sessionId, text, origin),
      () => this.submitNow(sessionId, text, origin),
    );
    this.tails.set(
      sessionId,
      run.catch(() => null),
    );
    await run;
  }

  notify(sessionId: string, text: string): Promise<void> {
    this.loopOf(sessionId).notify({
      message: {
        role: 'user',
        content: [{ type: 'text', text }],
        toolCalls: [],
        origin: { kind: 'injection', variant: 'superagent_notice' },
      },
      turnScoped: false,
    });
    return Promise.resolve();
  }

  isBusy(sessionId: string): Promise<boolean> {
    const handle = this.options.sessions.get(sessionId);
    if (handle === undefined) return Promise.resolve(false);
    const loop = this.loopFrom(handle);
    if (loop === undefined) return Promise.resolve(false);
    const snapshot = loop.snapshot();
    return Promise.resolve(snapshot.state !== 'idle' || snapshot.hasPendingRequests);
  }

  async resume(sessionId: string): Promise<void> {
    if (this.options.sessions.get(sessionId) !== undefined) return;
    await this.resumeQuietly(sessionId);
  }

  async closeWorker(sessionId: string): Promise<void> {
    this.tails.delete(sessionId);
    this.deliveredEffects.delete(sessionId);
    if (this.options.sessions.get(sessionId) === undefined) return;
    await this.options.sessions.close(sessionId);
  }

  private alreadyDelivered(sessionId: string, effectId: string | undefined): boolean {
    if (effectId === undefined || effectId.length === 0) return false;
    return this.deliveredEffects.get(sessionId)?.has(effectId) === true;
  }

  private rememberDelivered(sessionId: string, effectId: string | undefined): void {
    if (effectId === undefined || effectId.length === 0) return;
    const known = this.deliveredEffects.get(sessionId) ?? new Set<string>();
    this.deliveredEffects.set(sessionId, known);
    if (known.has(effectId)) return;
    known.add(effectId);
    this.deliveredOrder.push({ sessionId, effectId });
    while (this.deliveredOrder.length > DELIVERED_EFFECT_LIMIT) {
      const oldest = this.deliveredOrder.shift();
      if (oldest === undefined) break;
      const entries = this.deliveredEffects.get(oldest.sessionId);
      if (entries === undefined) continue;
      entries.delete(oldest.effectId);
      if (entries.size === 0) this.deliveredEffects.delete(oldest.sessionId);
    }
  }

  private submitNow(sessionId: string, text: string, origin: SuperAgentSubmitOrigin): void {
    if (this.alreadyDelivered(sessionId, origin.effectId)) return;
    this.loopOf(sessionId).submit(
      loopUserEntry({
        message: { role: 'user', content: [{ type: 'text', text }] },
        meta: { origin: submitOriginOf(origin) },
      }),
    );
    this.rememberDelivered(sessionId, origin.effectId);
  }

  private rootOf(workspaceId: string): string {
    const root = this.options.workspaceRoot(workspaceId);
    if (root === undefined || root.trim().length === 0) {
      throw new SuperAgentSessionHostError(
        'superagent.unknown_workspace',
        `superagent has no repository root for workspace ${workspaceId}`,
      );
    }
    return root;
  }

  private async resumeQuietly(sessionId: string): Promise<ISessionScopeHandle | undefined> {
    try {
      return await this.options.sessions.resume(sessionId);
    } catch {
      return undefined;
    }
  }

  private async createSession(input: {
    readonly sessionId: string;
    readonly workDir: string;
    readonly profile: string;
    readonly workspaceId: string;
    readonly environmentCwd?: string;
    readonly model?: string;
  }): Promise<ISessionScopeHandle> {
    try {
      return await this.options.sessions.create({
        sessionId: input.sessionId,
        workDir: input.workDir,
        workspaceId: input.workspaceId,
        environmentId: LOCAL_ENVIRONMENT_ID,
        ...(input.environmentCwd === undefined ? {} : { environmentCwd: input.environmentCwd }),
        mainAgentBinding: {
          profile: input.profile,
          ...(input.model === undefined ? {} : { model: input.model }),
        },
        ensureMainAgent: true,
      });
    } catch (error) {
      throw new SuperAgentSessionHostError(
        'superagent.session_create_failed',
        `could not create session ${input.sessionId} for ${input.profile}: ${messageOf(error)}`,
        error,
      );
    }
  }

  private async prepareWorker(
    handle: ISessionScopeHandle,
    request: SuperAgentWorkerRequest,
  ): Promise<void> {
    this.mainHandleOf(handle).accessor.get(IAgentPermissionModeService).setMode('auto');
    await this.writeMetadata(handle, {
      superagentRole: 'worker',
      [SUPERAGENT_TICKET_META_KEY]: request.ticketId,
      [SUPERAGENT_ASSIGNMENT_META_KEY]: request.assignmentId,
      [SUPERAGENT_MANDATE_META_KEY]: request.mandateId,
      ...(request.threadKey === undefined
        ? {}
        : { [SUPERAGENT_THREAD_META_KEY]: request.threadKey }),
      ...(request.previousSessionId === undefined
        ? {}
        : { superagentPreviousSessionId: request.previousSessionId }),
      ...(request.recovered ? { superagentRecovered: true } : {}),
    });
  }

  private async writeMetadata(
    handle: ISessionScopeHandle,
    custom: Readonly<Record<string, unknown>>,
  ): Promise<void> {
    const metadata = handle.accessor.get(ISessionMetadata);
    const current = await metadata.read();
    await metadata.update({ custom: { ...current.custom, ...custom } });
  }

  private mainHandleOf(handle: ISessionScopeHandle): { readonly accessor: ServicesAccessor } {
    const main = handle.accessor.get(IAgentLifecycleService).handleOf(MAIN_AGENT_ID);
    if (main === undefined) {
      throw new SuperAgentSessionHostError(
        'superagent.session_unavailable',
        `session ${handle.id} has no main agent`,
      );
    }
    return main;
  }

  private loopFrom(handle: ISessionScopeHandle): IAgentLoopService | undefined {
    try {
      return this.mainHandleOf(handle).accessor.get(IAgentLoopService);
    } catch {
      return undefined;
    }
  }

  private loopOf(sessionId: string): IAgentLoopService {
    const handle = this.options.sessions.get(sessionId);
    const loop = handle === undefined ? undefined : this.loopFrom(handle);
    if (loop === undefined) {
      throw new SuperAgentSessionHostError(
        'superagent.session_unavailable',
        `session ${sessionId} has no open main agent loop`,
      );
    }
    return loop;
  }
}

export function createSuperAgentSessionHost(
  options: SuperAgentSessionHostOptions,
): SuperAgentSessionHostService {
  return new SuperAgentSessionHostService(options);
}
