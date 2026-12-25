import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { DisposableStore } from '#/_base/di/lifecycle';
import { createServices } from '#/_base/di/test';
import { ILogService } from '#/_base/log/log';
import { encodeWorkDirKey } from '#/_base/utils/workdir-slug';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IEnvironmentService } from '#/app/environment/environment';
import { type FsPullRequest, IGitService } from '#/app/git/git';
import { IProjectService } from '#/app/project/project';
import { ISessionManager } from '#/app/sessionManager/sessionManager';
import { ISessionPresence } from '#/app/sessionPresence/sessionPresence';
import { ITelemetryService, noopTelemetryService } from '#/app/telemetry/telemetry';
import { IProjectStoreService } from '#/features/project/projectStore';
import type { KimiProjectMeta, ProjectThreadRecord, ProjectWorktreeSettings } from '#/features/project/projectTypes';
import {
  IProjectWorktreeService,
  type AcquireWorktreeInput,
  type ProjectScriptKind,
  type ProjectWorktreeRecord,
} from '#/features/project/projectWorktrees';
import { ISessionMessagingService, type SendProjectMessageInput } from '#/features/project/sessionMessaging';
import { ISessionThreadsService } from '#/features/project/sessionThreads';
import { ProjectWorktreeService } from '#/features/project/worktree/projectWorktreeService';
import { IWorktreeService } from '#/features/worktree/app/worktree';
import { WorktreeService } from '#/features/worktree/app/worktreeService';
import { HostFileSystem } from '#/os/backends/node-local/hostFsService';
import { IHostFileSystem } from '#/os/interface/hostFileSystem';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionContext } from '#/session/sessionContext/sessionContext';

import { createTestRepo, localEnvironments, type TestRepo } from './gitRepo';

export const PROJECT_ID = 'demo';
export const SESSION_ID = 'session-1';

type WorktreeWorkspace = Extract<NonNullable<ProjectThreadRecord['workspace']>, { kind: 'worktree' }>;

export class ServiceHarness {
  readonly env: TestRepo = createTestRepo();
  readonly warnings: string[] = [];
  readonly openSessions = new Set<string>();
  readonly announced: string[] = [];
  readonly sent: SendProjectMessageInput[] = [];
  readonly workingThreads = new Set<string>();
  /** Undefined stands for a computer without gh. */
  pullRequest: FsPullRequest | null | undefined;
  pullRequestLookups = 0;
  scriptAuthors: Awaited<ReturnType<IProjectStoreService['scriptChangedBy']>> = {};
  threads: ProjectThreadRecord[] = [];
  mainPath = this.env.repo;
  service!: ProjectWorktreeService;
  private settings: Partial<ProjectWorktreeSettings> = { mode: 'always' };
  private readonly disposables = new DisposableStore();

  constructor() {
    this.configure({});
    this.restart();
  }

  get repo(): string {
    return this.env.repo;
  }

  configure(settings: Partial<ProjectWorktreeSettings>): void {
    this.settings = { ...this.settings, ...settings };
    const dir = join(this.env.home, 'projects', PROJECT_ID);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'project.json'), JSON.stringify(this.meta()));
  }

  meta(): KimiProjectMeta {
    return {
      version: 2,
      coordinatorModels: [],
      defaultThreadModels: [],
      id: PROJECT_ID,
      name: 'Demo',
      description: '',
      workspacePath: this.mainPath,
      coordinatorSessionId: SESSION_ID,
      worktree: { mode: 'always', reuse: true, maxSpares: 5, spareTtlDays: 7, ...this.settings },
      files: [],
      createdAt: 1,
      updatedAt: 1,
    };
  }

  restart(): void {
    const session = {
      accessor: {
        get: (id: unknown): unknown =>
          id === ISessionContext
            ? { cwd: this.mainPath }
            : id === ISessionThreadsService
              ? {
                  list: async () => this.threads,
                  get: async (threadId: string) => this.threads.find((thread) => thread.id === threadId),
                }
              : id === ISessionMessagingService
                ? { sendMessage: async (message: SendProjectMessageInput) => void this.sent.push(message) }
                : id === IAgentLifecycleService
                  ? {
                      handleOf: (threadId: string) => ({
                        accessor: {
                          get: () => ({
                            snapshot: () => ({ activeTurnId: this.workingThreads.has(threadId) ? 1 : undefined }),
                          }),
                        },
                      }),
                    }
                  : undefined,
      },
    };
    const ix = createServices(this.disposables, {
      additionalServices: (reg) => {
        reg.defineInstance(IHostFileSystem, new HostFileSystem());
        reg.defineInstance(ITelemetryService, noopTelemetryService);
        reg.defineInstance(IEnvironmentService, localEnvironments());
        reg.definePartialInstance(IProjectService, {
          peekImplicit: async (dir: string) => ({ id: encodeWorkDirKey(dir), root: dir }),
        });
        reg.definePartialInstance(IBootstrapService, { homeDir: this.env.home });
        reg.definePartialInstance(IGitService, {
          pullRequestLookup: async () => {
            this.pullRequestLookups += 1;
            if (this.pullRequest === undefined) return { pullRequest: null, status: 'unavailable' };
            return { pullRequest: this.pullRequest, status: this.pullRequest === null ? 'none' : 'found' };
          },
        });
        reg.definePartialInstance(ILogService, { warn: (message: string) => void this.warnings.push(message) });
        reg.definePartialInstance(ISessionPresence, {
          sessionsUnder: async () => ({ openSessionIds: [...this.openSessions], closedSessionCount: 0 }),
        });
        reg.definePartialInstance(IProjectStoreService, {
          get: async (projectId: string) => (projectId === PROJECT_ID ? this.meta() : undefined),
          list: async () => [this.meta()],
          notifyChange: (_projectId: string, areas) => void this.announced.push(...areas),
          scriptChangedBy: async () => this.scriptAuthors,
          recordScriptChange: async (_projectId: string, kind) => {
            this.scriptAuthors = { ...this.scriptAuthors, [kind]: undefined };
          },
        });
        reg.definePartialInstance(ISessionManager, {
          get: (id: string) => (id === SESSION_ID ? (session as never) : undefined),
        });
        reg.define(IWorktreeService, WorktreeService);
        reg.define(IProjectWorktreeService, ProjectWorktreeService);
      },
    });
    this.service = ix.get(IProjectWorktreeService) as ProjectWorktreeService;
  }

  async acquire(threadId: string, input: Partial<AcquireWorktreeInput> = {}) {
    const result = await this.service.acquire({
      projectId: PROJECT_ID,
      sessionId: SESSION_ID,
      threadId,
      threadTitle: `Title of ${threadId}`,
      changesNothing: false,
      ...input,
    });
    if (result.kind !== 'ready') throw new Error(`expected a place, got ${JSON.stringify(result)}`);
    return result;
  }

  async worktree(threadId: string, input: Partial<AcquireWorktreeInput> = {}): Promise<WorktreeWorkspace> {
    const { workspace } = await this.acquire(threadId, input);
    if (workspace.kind !== 'worktree') throw new Error(`expected a worktree, got ${workspace.path}`);
    return workspace;
  }

  finish(threadId: string): Promise<ProjectWorktreeRecord> {
    return this.service.release(threadId, { reason: 'done', sessionId: SESSION_ID }) as Promise<ProjectWorktreeRecord>;
  }

  async approve(kind: ProjectScriptKind, content: string): Promise<void> {
    const { sha256 } = await this.service.writeScript(PROJECT_ID, kind, content);
    await this.service.approveScript(PROJECT_ID, kind, sha256!);
  }

  async record(worktreeId: string): Promise<ProjectWorktreeRecord> {
    const record = (await this.service.list(PROJECT_ID)).find((candidate) => candidate.id === worktreeId);
    if (record === undefined) throw new Error(`no record ${worktreeId}`);
    return record;
  }

  storedRecords(): ProjectWorktreeRecord[] {
    return (JSON.parse(readFileSync(this.recordsFile, 'utf8')) as { worktrees: ProjectWorktreeRecord[] }).worktrees;
  }

  editRecords(edit: (record: ProjectWorktreeRecord) => ProjectWorktreeRecord): void {
    const worktrees = this.storedRecords().map(edit);
    writeFileSync(this.recordsFile, JSON.stringify({ version: 1, worktrees }));
  }

  get recordsFile(): string {
    return join(this.env.home, 'projects', PROJECT_ID, 'worktrees.json');
  }

  async dispose(): Promise<void> {
    await this.service.whenIdle();
    this.disposables.dispose();
    this.env.dispose();
  }
}

export const DEAD_PROCESS = { token: 'dead', pid: 9_999_999, startedAt: 1 } as const;
