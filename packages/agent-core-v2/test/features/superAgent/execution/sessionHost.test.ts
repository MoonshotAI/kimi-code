import { describe, expect, it } from 'bun:test';

import type { ServiceIdentifier, ServicesAccessor } from '#/_base/di/instantiation';
import type { ISessionScopeHandle } from '#/_base/di/scope';
import { IAgentLoopService, type LoopNotify, type LoopSnapshot } from '#/agent/loop/loop';
import { IAgentPermissionModeService } from '#/agent/permissionMode/permissionMode';
import type { PermissionMode } from '#/agent/permissionPolicy/types';
import type { CreateManagedSessionOptions } from '#/app/sessionManager/sessionManager';
import type { SuperAgentWorkerRequest } from '#/features/superAgent/engine/ports';
import {
  SUPERAGENT_TICKET_META_KEY,
  SuperAgentSessionHostError,
  SuperAgentSessionHostService,
  routerSessionId,
  submitOriginOf,
  workerSessionId,
  type SuperAgentSessionManagerPort,
} from '#/features/superAgent/execution/sessionHost';
import {
  SuperAgentWorktreeError,
  type SuperAgentWorktreeCleanupRequest,
  type SuperAgentWorktreeCleanupResult,
  type SuperAgentWorktreeRef,
  type SuperAgentWorktreeRequest,
  type SuperAgentWorktreeService,
} from '#/features/superAgent/execution/worktree';
import { IAgentLifecycleService, MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionMetadata, type SessionMeta } from '#/session/sessionMetadata/sessionMetadata';
import type { UserMessage } from '#human/llm/message';

const WORKSPACE = 'ws-1';
const ROOT = '/repo';
const STATE = '/state';

function textOf(message: UserMessage): string {
  return message.content.map((part) => (part.type === 'text' ? part.text : '')).join('');
}

function accessorOf(
  entries: ReadonlyArray<readonly [ServiceIdentifier<unknown>, unknown]>,
): ServicesAccessor {
  return {
    get<T>(id: ServiceIdentifier<T>): T {
      for (const [key, value] of entries) {
        if (key === id) return value as T;
      }
      throw new Error(`unexpected service request: ${String(id)}`);
    },
  };
}

class FakeLoop {
  readonly texts: string[] = [];
  readonly notifications: LoopNotify[] = [];
  state: LoopSnapshot['state'] = 'idle';
  hasPendingRequests = false;
  submitError: Error | undefined;

  submit(message: UserMessage): { id: string } {
    if (this.submitError !== undefined) throw this.submitError;
    this.texts.push(textOf(message));
    return { id: `prompt_${String(this.texts.length)}` };
  }

  notify(note: LoopNotify): { dropped: boolean; drop(): void } {
    this.notifications.push(note);
    return { dropped: false, drop() {} };
  }

  snapshot(): LoopSnapshot {
    return {
      state: this.state,
      queue: [],
      notificationCount: this.notifications.length,
      paused: false,
      hasPendingRequests: this.hasPendingRequests,
    };
  }
}

class FakeMode {
  mode: PermissionMode = 'manual';

  setMode(mode: PermissionMode): void {
    this.mode = mode;
  }
}

class FakeMetadata {
  readonly custom: Record<string, unknown>;
  readonly patches: Readonly<Record<string, unknown>>[] = [];

  constructor(initial: Record<string, unknown> = {}) {
    this.custom = { ...initial };
  }

  read(): Promise<SessionMeta> {
    return Promise.resolve({
      id: 'session',
      createdAt: 0,
      updatedAt: 0,
      archived: false,
      custom: this.custom,
    });
  }

  update(patch: { custom?: Readonly<Record<string, unknown>> }): Promise<void> {
    if (patch.custom !== undefined) {
      this.patches.push(patch.custom);
      Object.assign(this.custom, patch.custom);
    }
    return Promise.resolve();
  }
}

interface SessionParts {
  readonly loop: FakeLoop;
  readonly mode: FakeMode;
  readonly metadata: FakeMetadata;
}

class FakeSessions implements SuperAgentSessionManagerPort {
  readonly created: CreateManagedSessionOptions[] = [];
  readonly resumed: string[] = [];
  readonly closed: string[] = [];
  readonly live = new Map<string, ISessionScopeHandle>();
  readonly resumable = new Set<string>();
  createError: Error | undefined;
  resumeError: Error | undefined;
  private readonly parts = new Map<string, SessionParts>();

  partsOf(sessionId: string): SessionParts {
    const existing = this.parts.get(sessionId);
    if (existing !== undefined) return existing;
    const created: SessionParts = {
      loop: new FakeLoop(),
      mode: new FakeMode(),
      metadata: new FakeMetadata(),
    };
    this.parts.set(sessionId, created);
    return created;
  }

  create(options: CreateManagedSessionOptions): Promise<ISessionScopeHandle> {
    if (this.createError !== undefined) return Promise.reject(this.createError);
    this.created.push(options);
    const sessionId = options.sessionId ?? 'generated';
    const handle = this.handleFor(sessionId);
    this.live.set(sessionId, handle);
    return Promise.resolve(handle);
  }

  resume(sessionId: string): Promise<ISessionScopeHandle | undefined> {
    this.resumed.push(sessionId);
    if (this.resumeError !== undefined) return Promise.reject(this.resumeError);
    if (!this.resumable.has(sessionId)) return Promise.resolve(undefined);
    const handle = this.handleFor(sessionId);
    this.live.set(sessionId, handle);
    return Promise.resolve(handle);
  }

  get(sessionId: string): ISessionScopeHandle | undefined {
    return this.live.get(sessionId);
  }

  close(sessionId: string): Promise<void> {
    this.closed.push(sessionId);
    this.live.delete(sessionId);
    return Promise.resolve();
  }

  private handleFor(sessionId: string): ISessionScopeHandle {
    const parts = this.partsOf(sessionId);
    const agentAccessor = accessorOf([
      [IAgentLoopService, parts.loop],
      [IAgentPermissionModeService, parts.mode],
    ]);
    const mainHandle = {
      id: MAIN_AGENT_ID,
      kind: 'agent' as const,
      accessor: agentAccessor,
      dispose() {},
    };
    const lifecycle = {
      handleOf: (agentId: string) => (agentId === MAIN_AGENT_ID ? mainHandle : undefined),
    };
    const sessionAccessor = accessorOf([
      [IAgentLifecycleService, lifecycle],
      [ISessionMetadata, parts.metadata],
    ]);
    return { id: sessionId, kind: 'session', accessor: sessionAccessor, dispose() {} };
  }
}

class FakeWorktrees implements SuperAgentWorktreeService {
  readonly requests: SuperAgentWorktreeRequest[] = [];
  error: Error | undefined;

  ensure(request: SuperAgentWorktreeRequest): Promise<SuperAgentWorktreeRef> {
    this.requests.push(request);
    if (this.error !== undefined) return Promise.reject(this.error);
    const path = `${request.stateDir}/worktrees/${request.ticketId}`;
    return Promise.resolve({ path, branch: `agent/${request.ticketId}`, created: true });
  }

  cleanup(request: SuperAgentWorktreeCleanupRequest): Promise<SuperAgentWorktreeCleanupResult> {
    return Promise.resolve({
      path: `${request.stateDir}/worktrees/${request.ticketId}`,
      branch: `agent/${request.ticketId}`,
      removed: false,
      reason: 'not-ended',
    });
  }

  cleanupWorktrees(
    requests: readonly SuperAgentWorktreeCleanupRequest[],
  ): Promise<readonly SuperAgentWorktreeCleanupResult[]> {
    return Promise.all(requests.map((request) => this.cleanup(request)));
  }
}

interface HostFixture {
  readonly host: SuperAgentSessionHostService;
  readonly sessions: FakeSessions;
  readonly worktrees: FakeWorktrees;
}

function makeHost(
  models: { readonly routerModel?: string; readonly workerModel?: string } = {},
): HostFixture {
  const sessions = new FakeSessions();
  const worktrees = new FakeWorktrees();
  const host = new SuperAgentSessionHostService({
    workspaceId: WORKSPACE,
    sessions,
    worktrees,
    stateDir: (workspaceId) => `${STATE}/${workspaceId}`,
    ...(models.routerModel === undefined ? {} : { routerModel: models.routerModel }),
    ...(models.workerModel === undefined ? {} : { workerModel: models.workerModel }),
    workspaceRoot: (workspaceId) => (workspaceId === WORKSPACE ? ROOT : undefined),
  });
  return { host, sessions, worktrees };
}

function workerRequest(overrides: Partial<SuperAgentWorkerRequest> = {}): SuperAgentWorkerRequest {
  return {
    ticketId: 'ticket_1',
    assignmentId: 'assignment_1',
    title: 'Fix the parser',
    scope: 'issue#1',
    mandateId: 'mandate_1',
    threadKey: 'issue#1',
    recovered: false,
    ...overrides,
  };
}

describe('SuperAgentSessionHostService router', () => {
  it('creates the router session on the repository root with the router profile', async () => {
    const { host, sessions } = makeHost();
    const ref = await host.ensureRouter(WORKSPACE);
    expect(ref).toEqual({ sessionId: routerSessionId(WORKSPACE), created: true });
    expect(sessions.created).toHaveLength(1);
    expect(sessions.created[0]).toMatchObject({
      sessionId: 'superagent-router-ws-1',
      workDir: ROOT,
      workspaceId: WORKSPACE,
      environmentId: 'local',
      mainAgentBinding: { profile: 'superagent-router' },
      ensureMainAgent: true,
    });
    expect(sessions.created[0]).not.toHaveProperty('environmentCwd');
    expect(sessions.created[0]?.mainAgentBinding).not.toHaveProperty('model');
  });

  it('returns the live router session without creating a second one', async () => {
    const { host, sessions } = makeHost();
    await host.ensureRouter(WORKSPACE);
    const again = await host.ensureRouter(WORKSPACE);
    expect(again).toEqual({ sessionId: routerSessionId(WORKSPACE), created: false });
    expect(sessions.created).toHaveLength(1);
  });

  it('resumes a router session that exists on disk', async () => {
    const { host, sessions } = makeHost();
    sessions.resumable.add(routerSessionId(WORKSPACE));
    const ref = await host.ensureRouter(WORKSPACE);
    expect(ref.created).toBe(false);
    expect(sessions.created).toHaveLength(0);
    expect(sessions.resumed).toEqual([routerSessionId(WORKSPACE)]);
    expect(sessions.partsOf(routerSessionId(WORKSPACE)).metadata.custom).toMatchObject({
      superagentRole: 'router',
    });
  });

  it('sanitizes the workspace id into the session id', async () => {
    const sessions = new FakeSessions();
    const host = new SuperAgentSessionHostService({
      workspaceId: WORKSPACE,
      sessions,
      worktrees: new FakeWorktrees(),
      stateDir: (workspaceId) => `${STATE}/${workspaceId}`,
      workspaceRoot: () => ROOT,
    });
    const ref = await host.ensureRouter('WS 1/Ünïcode!');
    expect(ref.sessionId).toBe('superagent-router-ws-1-n-code');
    expect(sessions.created[0]?.sessionId).toBe(ref.sessionId);
  });

  it('rejects a workspace without a repository root', async () => {
    const { host } = makeHost();
    await expect(host.ensureRouter('other')).rejects.toBeInstanceOf(SuperAgentSessionHostError);
    await expect(host.ensureRouter('other')).rejects.toMatchObject({
      code: 'superagent.unknown_workspace',
    });
  });

  it('creates the session when a resume fails', async () => {
    const { host, sessions } = makeHost();
    sessions.resumeError = new Error('resume exploded');
    const ref = await host.ensureRouter(WORKSPACE);
    expect(ref.created).toBe(true);
    expect(sessions.created).toHaveLength(1);
  });
});

describe('SuperAgentSessionHostService model pairing', () => {
  it('binds the configured model aliases to the router and worker sessions', async () => {
    const { host, sessions } = makeHost({ routerModel: 'reasoner', workerModel: 'flash' });

    await host.ensureRouter(WORKSPACE);
    await host.ensureWorker(workerRequest());

    expect(sessions.created[0]?.mainAgentBinding).toEqual({
      profile: 'superagent-router',
      model: 'reasoner',
    });
    expect(sessions.created[1]?.mainAgentBinding).toEqual({
      profile: 'superagent-worker',
      model: 'flash',
    });
  });
});

describe('SuperAgentSessionHostService worker', () => {
  it('creates the worktree and the worker session inside it', async () => {
    const { host, sessions, worktrees } = makeHost();
    const ref = await host.ensureWorker(workerRequest());
    expect(ref).toEqual({ sessionId: workerSessionId('ticket_1'), created: true });
    expect(worktrees.requests[0]).toMatchObject({
      repoRoot: ROOT,
      stateDir: `${STATE}/${WORKSPACE}`,
      ticketId: 'ticket_1',
      title: 'Fix the parser',
    });
    expect(sessions.created[0]).toMatchObject({
      sessionId: 'superagent-worker-ticket-1',
      workDir: `${STATE}/${WORKSPACE}/worktrees/ticket_1`,
      environmentCwd: `${STATE}/${WORKSPACE}/worktrees/ticket_1`,
      workspaceId: WORKSPACE,
      environmentId: 'local',
      mainAgentBinding: { profile: 'superagent-worker' },
      ensureMainAgent: true,
    });
  });

  it('sets the worker permission mode to auto and stamps the ticket binding', async () => {
    const { host, sessions } = makeHost();
    await host.ensureWorker(workerRequest());
    const parts = sessions.partsOf(workerSessionId('ticket_1'));
    expect(parts.mode.mode).toBe('auto');
    expect(parts.metadata.custom).toMatchObject({
      superagentRole: 'worker',
      [SUPERAGENT_TICKET_META_KEY]: 'ticket_1',
      superagentAssignmentId: 'assignment_1',
      superagentMandateId: 'mandate_1',
      superagentThreadKey: 'issue#1',
    });
    expect(parts.metadata.custom).not.toHaveProperty('superagentRecovered');
  });

  it('keeps the existing session and worktree when the worker already exists', async () => {
    const { host, sessions, worktrees } = makeHost();
    await host.ensureWorker(workerRequest());
    sessions.resumable.add(workerSessionId('ticket_1'));
    sessions.live.delete(workerSessionId('ticket_1'));
    const again = await host.ensureWorker(workerRequest({ recovered: true }));
    expect(again.created).toBe(false);
    expect(sessions.created).toHaveLength(1);
    expect(worktrees.requests).toHaveLength(2);
    expect(sessions.partsOf(workerSessionId('ticket_1')).metadata.custom).toMatchObject({
      [SUPERAGENT_TICKET_META_KEY]: 'ticket_1',
      superagentRecovered: true,
    });
  });

  it('propagates a worktree failure without creating a session', async () => {
    const { host, sessions, worktrees } = makeHost();
    worktrees.error = new SuperAgentWorktreeError(
      'superagent.worktree_failed',
      'git worktree add failed: branch already checked out',
    );
    await expect(host.ensureWorker(workerRequest())).rejects.toThrow(
      'git worktree add failed: branch already checked out',
    );
    expect(sessions.created).toHaveLength(0);
  });

  it('wraps a session creation failure', async () => {
    const { host, sessions } = makeHost();
    sessions.createError = new Error('lock held');
    await expect(host.ensureWorker(workerRequest())).rejects.toMatchObject({
      code: 'superagent.session_create_failed',
    });
  });

  it('closes the worker session and keeps the worktree', async () => {
    const { host, sessions, worktrees } = makeHost();
    const ref = await host.ensureWorker(workerRequest());
    await host.closeWorker(ref.sessionId);
    expect(sessions.closed).toEqual([ref.sessionId]);
    expect(worktrees.requests).toHaveLength(1);
    expect(sessions.live.has(ref.sessionId)).toBe(false);
  });
});

describe('SuperAgentSessionHostService turns', () => {
  it('submits prompts in call order per session', async () => {
    const { host, sessions } = makeHost();
    await host.ensureWorker(workerRequest());
    const sessionId = workerSessionId('ticket_1');
    await Promise.all([
      host.submit(sessionId, 'first', { kind: 'launch', ticketId: 'ticket_1' }),
      host.submit(sessionId, 'second', { kind: 'deliver', ticketId: 'ticket_1' }),
      host.submit(sessionId, 'third', { kind: 'resume', ticketId: 'ticket_1' }),
    ]);
    expect(sessions.partsOf(sessionId).loop.texts).toEqual(['first', 'second', 'third']);
  });

  it('keeps submitting after a rejected submit', async () => {
    const { host, sessions } = makeHost();
    await host.ensureRouter(WORKSPACE);
    const sessionId = routerSessionId(WORKSPACE);
    const loop = sessions.partsOf(sessionId).loop;
    loop.submitError = new Error('turn in flight');
    await expect(host.submit(sessionId, 'lost', { kind: 'assess' })).rejects.toThrow(
      'turn in flight',
    );
    loop.submitError = undefined;
    await host.submit(sessionId, 'kept', { kind: 'assess' });
    expect(loop.texts).toEqual(['kept']);
  });

  it('submits an effect id once per session and retries a rejected submit', async () => {
    const { host, sessions } = makeHost();
    await host.ensureRouter(WORKSPACE);
    const sessionId = routerSessionId(WORKSPACE);
    const loop = sessions.partsOf(sessionId).loop;

    await host.submit(sessionId, 'first', { kind: 'launch', ticketId: 't1', effectId: 'effect_1' });
    await host.submit(sessionId, 'again', { kind: 'launch', ticketId: 't1', effectId: 'effect_1' });
    expect(loop.texts).toEqual(['first']);

    loop.submitError = new Error('turn in flight');
    await expect(
      host.submit(sessionId, 'retry', { kind: 'deliver', ticketId: 't1', effectId: 'effect_2' }),
    ).rejects.toThrow('turn in flight');
    loop.submitError = undefined;
    await host.submit(sessionId, 'retry', { kind: 'deliver', ticketId: 't1', effectId: 'effect_2' });
    expect(loop.texts).toEqual(['first', 'retry']);
  });

  it('maps every submit origin to a system trigger', () => {
    expect(submitOriginOf({ kind: 'assess', evaluationId: 'e1' })).toEqual({
      kind: 'system_trigger',
      name: 'superagent_assess',
    });
    expect(submitOriginOf({ kind: 'launch', ticketId: 't1' })).toEqual({
      kind: 'system_trigger',
      name: 'superagent_launch',
    });
    expect(submitOriginOf({ kind: 'deliver', ticketId: 't1' })).toEqual({
      kind: 'system_trigger',
      name: 'superagent_deliver',
    });
    expect(submitOriginOf({ kind: 'resume', ticketId: 't1' })).toEqual({
      kind: 'system_trigger',
      name: 'superagent_resume',
    });
  });

  it('notifies through an injection message', async () => {
    const { host, sessions } = makeHost();
    await host.ensureWorker(workerRequest());
    const sessionId = workerSessionId('ticket_1');
    await host.notify(sessionId, 'policy changed');
    const note = sessions.partsOf(sessionId).loop.notifications[0];
    expect(note?.message?.content).toEqual([{ type: 'text', text: 'policy changed' }]);
    expect(note?.message?.origin).toEqual({ kind: 'injection', variant: 'superagent_notice' });
    expect(note?.turnScoped).toBe(false);
  });

  it('reports busy for a running turn and for pending requests', async () => {
    const { host, sessions } = makeHost();
    await host.ensureWorker(workerRequest());
    const sessionId = workerSessionId('ticket_1');
    const loop = sessions.partsOf(sessionId).loop;
    expect(await host.isBusy(sessionId)).toBe(false);
    loop.state = 'running';
    expect(await host.isBusy(sessionId)).toBe(true);
    loop.state = 'idle';
    loop.hasPendingRequests = true;
    expect(await host.isBusy(sessionId)).toBe(true);
    expect(await host.isBusy('superagent-worker-unknown')).toBe(false);
  });

  it('rejects a submit for a session that is not open', async () => {
    const { host } = makeHost();
    await expect(
      host.submit('superagent-worker-missing', 'text', { kind: 'launch' }),
    ).rejects.toMatchObject({ code: 'superagent.session_unavailable' });
  });

  it('resumes an open-on-disk session on demand', async () => {
    const { host, sessions } = makeHost();
    const sessionId = workerSessionId('ticket_1');
    sessions.resumable.add(sessionId);
    await host.resume(sessionId);
    expect(sessions.resumed).toEqual([sessionId]);
    await host.resume(sessionId);
    expect(sessions.resumed).toEqual([sessionId]);
  });
});
