import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  createTestHome,
  mergeKimiConfig,
  testEnv,
  until,
  writeKimiConfig,
  type KimiConfig,
  type TestHome,
} from '@moonshot-ai/testkit/fixtures';
import { fakeModelConfig, type FakeModel, type Lane } from '@moonshot-ai/testkit/model';
import { modelFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';

import { logSeed, resolveLoggingConfig } from '#/index';
import type { ServiceIdentifier } from '#/_base/di/instantiation';
import { Disposable } from '#/_base/di/lifecycle';
import type { ISessionScopeHandle, Scope } from '#/_base/di/scope';
import { IAgentLoopService } from '#/agent/loop/loop';
import { bootstrap } from '#/app/composition/bootstrap';
import { ISessionManager } from '#/app/sessionManager/sessionManager';
import { DEFAULT_AGENT_PROFILE_NAME } from '#/app/agentProfileCatalog/agentProfileCatalog';
import { ISessionMessagingService } from '#/features/project/sessionMessaging';
import { ISessionThreadsService } from '#/features/project/sessionThreads';
import { IProjectStoreService, type CreateProjectInput } from '#/features/project/projectStore';
import type { KimiProjectMeta, ProjectThreadRecord } from '#/features/project/projectTypes';
import { IProjectWorktreeService } from '#/features/project/projectWorktrees';
import type { StoredThreadsFile } from '#/features/project/threadsFile';
import { IAppendLogStore } from '#/persistence/interface/appendLogStore';
import { ISessionLockService } from '#/persistence/interface/sessionLock';
import { getOrRestoreAgent } from '#/session/agentLifecycle/getOrRestoreAgent';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { drainSessionMetadataWrites } from '#/session/sessionMetadata/sessionMetadataService';

import { stubClientIdentity } from '../../app/bootstrap/stubs';

export interface ProjectEngineOptions {
  readonly project?: Partial<CreateProjectInput>;
  readonly config?: KimiConfig;
  /** Project settings the engine reads, whatever the store has. */
  readonly settings?: Partial<KimiProjectMeta>;
  readonly worktrees?: Partial<IProjectWorktreeService>;
}

/** A whole engine on a temporary home with one project and its coordinator session, driven by a fake model. */
export class ProjectEngine {
  private app!: Scope;
  session!: ISessionScopeHandle;
  projectId!: string;
  sessionId!: string;

  private constructor(
    readonly model: FakeModel,
    readonly home: TestHome,
    private readonly options: ProjectEngineOptions,
  ) {}

  static async open(model: FakeModel, options: ProjectEngineOptions = {}): Promise<ProjectEngine> {
    const home = await createTestHome('project-engine');
    await model.listen();
    const configs: KimiConfig[] = [
      { extra: { model_catalog: { refresh_on_start: false, refresh_interval_ms: 0 } } },
      { defaultPermissionMode: 'yolo' },
      fakeModelConfig(model),
      options.config ?? {},
    ];
    await writeKimiConfig(home.dataDir, configs.reduce((merged, next) => mergeKimiConfig(merged, next)));
    const engine = new ProjectEngine(model, home, options);
    engine.boot();
    const project = await engine.get(IProjectStoreService).create({
      name: 'Atlas',
      workspacePath: home.workspace,
      ...options.project,
    });
    engine.projectId = project.id;
    engine.session = await engine.get(ISessionManager).create({
      workDir: home.workspace,
      kimiProjectId: project.id,
      ensureMainAgent: true,
      mainAgentBinding: { profile: DEFAULT_AGENT_PROFILE_NAME, model: 'testkit' },
    });
    engine.sessionId = engine.session.id;
    return engine;
  }

  get<T>(id: ServiceIdentifier<T>): T {
    return this.app.accessor.get(id);
  }

  get threads(): ISessionThreadsService {
    return this.session.accessor.get(ISessionThreadsService);
  }

  get messaging(): ISessionMessagingService {
    return this.session.accessor.get(ISessionMessagingService);
  }

  /** The model lane of the thread with this title. */
  lane(title: string): Lane {
    const name = `thread ${title}`;
    try {
      return this.model.lane(name);
    } catch {
      const marker = `[Message from Coordinator — ${title}]`;
      return this.model.route(name, (request) => request.rawBody.includes(marker));
    }
  }

  create(
    title: string,
    input: Partial<Parameters<ISessionThreadsService['create']>[0]> = {},
  ): Promise<ProjectThreadRecord> {
    this.lane(title);
    return this.threads.create({ title, brief: `Do ${title}.`, ...input });
  }

  async loop(agentId: string): Promise<IAgentLoopService> {
    return (await getOrRestoreAgent(this.session, agentId))!.accessor.get(IAgentLoopService);
  }

  /** Submits a user prompt the way the server does: to the loop of the restored agent. */
  async prompt(agentId: string, promptId: string) {
    return (await this.loop(agentId)).submit({
      role: 'user',
      content: [{ type: 'text', text: promptId }],
      attributes: { promptId, origin: { kind: 'user' } },
    });
  }

  thread(id: string): ProjectThreadRecord {
    return this.threads.getSync(id)!;
  }

  async untilStatus(id: string, status: ProjectThreadRecord['status']): Promise<ProjectThreadRecord> {
    await until(`thread ${id} is ${status}`, () => this.threads.getSync(id)?.status === status);
    return this.thread(id);
  }

  get threadsFile(): string {
    return join(this.session.accessor.get(ISessionContext).sessionDir, 'threads.json');
  }

  async stored(): Promise<StoredThreadsFile> {
    return JSON.parse(await readFile(this.threadsFile, 'utf8')) as StoredThreadsFile;
  }

  async shutDown(): Promise<void> {
    const appendLogs = this.get(IAppendLogStore);
    const locks = this.get(ISessionLockService);
    this.app.dispose();
    await this.app.instantiation.disposeAsync();
    await appendLogs.drainRetirements();
    await drainSessionMetadataWrites();
    // A quitting process leaves no lock behind; this one lives on, so drop what was taken during shutdown.
    if (locks instanceof Disposable) locks.dispose();
  }

  /** Quits and opens the app again, optionally with a changed threads.json. */
  async restart(change?: (file: StoredThreadsFile) => void, file = this.threadsFile): Promise<void> {
    await this.shutDown();
    if (change !== undefined) {
      const content = JSON.parse(await readFile(file, 'utf8')) as StoredThreadsFile;
      change(content);
      await writeFile(file, JSON.stringify(content));
    }
    this.boot();
    this.session = (await this.get(ISessionManager).resume(this.sessionId))!;
  }

  async close(): Promise<void> {
    await this.shutDown();
    await this.home.remove();
  }

  private boot(): void {
    const { worktrees } = this.options;
    const fake = { onDidChange: () => ({ dispose() {} }), recover: async () => {}, list: async () => [], release: async () => undefined, ...worktrees };
    const homeDir = this.home.dataDir;
    const env = testEnv({ set: { HOME: this.home.home } });
    this.app = bootstrap({ homeDir, env, clientIdentity: stubClientIdentity }, [
      ...logSeed(resolveLoggingConfig({ homeDir, env })),
      ...(worktrees === undefined ? [] : [[IProjectWorktreeService as ServiceIdentifier<unknown>, fake] as const]),
    ]).app;
    const store = this.get(IProjectStoreService);
    const get = store.get.bind(store);
    store.get = async (projectId) => {
      const meta = await get(projectId);
      return meta === undefined ? undefined : { ...meta, ...this.options.settings };
    };
  }
}

export interface ProjectEngineFixtures extends ModelFixtures {
  readonly open: (options?: ProjectEngineOptions) => Promise<ProjectEngine>;
}

/** For `base.extend<ProjectEngineFixtures>(projectEngineFixtures())` in each test file. */
export function projectEngineFixtures() {
  return {
    ...modelFixtures(),
    open: async (
      { model }: { readonly model: FakeModel },
      use: (open: ProjectEngineFixtures['open']) => Promise<void>,
    ): Promise<void> => {
      const engines: ProjectEngine[] = [];
      await use(async (options) => {
        const engine = await ProjectEngine.open(model, options);
        engines.push(engine);
        return engine;
      });
      for (const engine of engines) await engine.close();
    },
  };
}
