import { basename } from 'pathe';

import { Disposable, type IDisposable } from '#/_base/di/lifecycle';
import { Emitter, type Event } from '#/_base/event';
import { ILogService } from '#/_base/log/log';
import { IAgentLoopService } from '#/agent/loop/loop';
import { DEFAULT_PERMISSION_MODE_SECTION } from '#/agent/permissionMode/configSection';
import type { PermissionMode } from '#/agent/permissionPolicy/types';
import { IConfigService } from '#/app/config/config';
import { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';
import { IAgentLifecycleService, MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionPermissionModeCoordinator } from '#/session/permissionMode/sessionPermissionModeCoordinator';
import { ISessionMetadata } from '#/session/sessionMetadata/sessionMetadata';
import { sessionMetadataDataKey } from '#/session/sessionMetadata/sessionMetadataService';
import { ISessionStateService } from '#/session/state/sessionState';
import { ISessionWorkspaceContext } from '#/session/workspaceContext/workspaceContext';

import { makeOrdinaryAgent, narrowCoordinatorTools } from './ordinarySession';
import { ISessionProjectService, type FollowedCoordinatorSetting } from './projectSession';
import { IProjectStoreService, type ReviewedInstructions } from './projectStore';
import { thinkingWithin, usableRoleModels, type UsableRoleModel } from './roleModelChoice';
import {
  FORMER_PROJECT_SESSION_KEY,
  PROJECT_WORKSPACE_EXTRA_DIRS_SOURCE,
  type CoordinatorRecord,
  type CoordinatorSetting,
  type KimiProjectMeta,
  type ProjectDirectoryPaths,
  type ProjectRoleModel,
  type ProjectSnapshot,
} from './projectTypes';

export class SessionProjectService extends Disposable implements ISessionProjectService {
  declare readonly _serviceBrand: undefined;

  private readonly _onDidChangeProjectBinding = this._register(new Emitter<string | undefined>());
  readonly onDidChangeProjectBinding: Event<string | undefined> =
    this._onDidChangeProjectBinding.event;
  private readonly _onDidFollowCoordinatorSetting = this._register(new Emitter<FollowedCoordinatorSetting>());
  readonly onDidFollowCoordinatorSetting: Event<FollowedCoordinatorSetting> =
    this._onDidFollowCoordinatorSetting.event;
  readonly ready: Promise<void>;

  private activeProjectId: string | undefined;
  private activePaths: ProjectDirectoryPaths | undefined;
  private projectWatcher: IDisposable | undefined;
  private permissionPin: IDisposable | undefined;
  private permissionConstraint: IDisposable | undefined;
  private coordinatorSetting: CoordinatorSetting | undefined;
  private becomingOrdinary = false;
  /** Settles when the Instructions of the bound project are on record. */
  private adoption: Promise<void> = Promise.resolve();

  constructor(
    @ISessionMetadata private readonly metadata: ISessionMetadata,
    @ISessionStateService private readonly states: ISessionStateService,
    @ISessionWorkspaceContext private readonly workspaceCtx: ISessionWorkspaceContext,
    @IProjectStoreService private readonly store: IProjectStoreService,
    @IAgentLifecycleService private readonly agentLifecycle: IAgentLifecycleService,
    @ILogService private readonly log: ILogService,
    @ISessionPermissionModeCoordinator
    private readonly permissionCoordinator?: ISessionPermissionModeCoordinator,
    @IConfigService private readonly config?: IConfigService,
    @IProviderCatalogService private readonly providerCatalog?: IProviderCatalogService,
  ) {
    super();
    this._register({
      dispose: () => {
        this.clearBindings();
      },
    });
    this._register(
      this.metadata.onDidChangeMetadata((event) => {
        if (event.changed.includes('kimiProjectId')) {
          this.sync();
        }
        if (event.changed.includes('custom')) void this.becomeOrdinarySession();
      }),
    );
    this._register(
      this.store.onDidChangeProject((event) => {
        if (
          event.projectId === this.activeProjectId &&
          (event.areas.includes('meta') || event.areas.includes('files'))
        ) {
          void this.refreshExtraDirs(event.projectId);
        }
        if (event.projectId === this.activeProjectId && event.areas.includes('meta')) {
          void this.followCoordinatorModel(event.projectId);
        }
      }),
    );
    this.sync();
    this.ready = this.metadata.ready.then(async () => {
      this.sync();
      await this.leaveDeletedProject();
      await this.adoption;
    });
    const settleMainAgent = (): void => {
      void this.becomeOrdinarySession();
      void this.narrowTools();
    };
    void this.ready.then(settleMainAgent);
    if (this.agentLifecycle.onDidCreateScope !== undefined) {
      this._register(
        this.agentLifecycle.onDidCreateScope((event) => {
          if (event.context.agentId === MAIN_AGENT_ID) settleMainAgent();
        }),
      );
    }
    this._register(this.onDidChangeProjectBinding(() => void this.narrowTools()));
  }

  get projectId(): string | undefined {
    const fromState = this.boundProjectIdFromState();
    if (fromState !== this.activeProjectId) {
      this.applyBinding(fromState);
    }
    return this.activeProjectId;
  }

  get paths(): ProjectDirectoryPaths | undefined {
    const id = this.projectId;
    return id === undefined ? undefined : this.activePaths;
  }

  sync(): void {
    const nextProjectId = this.boundProjectIdFromState();
    this.applyBinding(nextProjectId);
  }

  private boundProjectIdFromState(): string | undefined {
    if (!this.states.has(sessionMetadataDataKey)) return undefined;
    return this.states.get(sessionMetadataDataKey)?.kimiProjectId;
  }

  async bindProject(projectId: string | undefined): Promise<void> {
    await this.metadata.update(
      { kimiProjectId: projectId },
      { touchUpdatedAt: false },
    );
    this.applyBinding(projectId);
    await this.adoption;
  }

  async instructionsForReview(): Promise<ReviewedInstructions | undefined> {
    await this.ready;
    const projectId = this.projectId;
    await this.adoption;
    return projectId === undefined ? undefined : this.store.instructionsForReview(projectId);
  }

  private async adoptInstructions(projectId: string): Promise<void> {
    try {
      await this.store.adoptInstructions(projectId);
    } catch (error) {
      this.log.warn('could not record the instructions of a project', {
        projectId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  async seedCoordinatorOpeningMessage(opts?: { readonly locale?: string }): Promise<boolean> {
    await this.ready;
    const projectId = this.projectId;
    if (projectId === undefined) return false;
    const mainHandle = this.agentLifecycle.handleOf(MAIN_AGENT_ID);
    if (mainHandle === undefined) return false;
    const loop = mainHandle.accessor.get(IAgentLoopService);
    await loop.ready();
    if (loop.history().length > 0 || loop.snapshot().state !== 'idle') {
      return false;
    }
    const snapshot = await this.store.getSnapshot(projectId);
    if (snapshot === undefined) return false;
    const welcomeText = buildCoordinatorOpeningMessage(snapshot, opts?.locale);
    this.coordinatorSetting = coordinatorSettingOf(snapshot.meta);
    await this.applyCoordinatorModels(projectId, this.coordinatorSetting);
    await loop.initializeHistory([
      {
        role: 'assistant',
        content: [{ type: 'text', text: welcomeText }],
        toolCalls: [],
      },
    ]);
    return true;
  }

  private applyBinding(nextProjectId: string | undefined): void {
    const normalized =
      typeof nextProjectId === 'string' && nextProjectId.trim().length > 0
        ? nextProjectId.trim()
        : undefined;
    if (normalized === this.activeProjectId) return;

    this.clearBindings();
    this.activeProjectId = normalized;

    if (normalized === undefined) {
      this.activePaths = undefined;
      this.workspaceCtx.setExtraDirs?.(PROJECT_WORKSPACE_EXTRA_DIRS_SOURCE, []);
      this._onDidChangeProjectBinding.fire(undefined);
      return;
    }

    let paths: ProjectDirectoryPaths;
    try {
      paths = this.store.pathsOf(normalized);
    } catch (error) {
      this.log.warn('invalid project id bound to session', {
        projectId: normalized,
        error: error instanceof Error ? error.message : String(error),
      });
      this.activeProjectId = undefined;
      this.activePaths = undefined;
      this._onDidChangeProjectBinding.fire(undefined);
      return;
    }

    this.activePaths = paths;
    this.applyExtraDirs(normalized, paths, []);
    void this.refreshExtraDirs(normalized);
    this.adoption = this.adoptInstructions(normalized);
    this.projectWatcher = this.store.watchProject(normalized);
    if (this.permissionCoordinator !== undefined) {
      this.permissionPin = this.permissionCoordinator.pin(
        (member) => member.agentId !== MAIN_AGENT_ID,
      );
      this.permissionConstraint = this.permissionCoordinator.constrain?.((member) => {
        if (member.agentId === MAIN_AGENT_ID) {
          return {
            allowedModes: ['yolo', 'auto'],
            fallbackMode: 'yolo',
            reason: 'Project coordinator only supports yolo and auto permission modes.',
          };
        }
        return {
          allowedModes: ['yolo', 'auto'],
          reason: 'The agents of a project only support yolo and auto permission modes.',
        };
      });
    }
    this._onDidChangeProjectBinding.fire(normalized);
  }

  private applyExtraDirs(
    projectId: string,
    paths: ProjectDirectoryPaths,
    authorizedPaths: readonly string[],
  ): void {
    this.workspaceCtx.setExtraDirs?.(
      PROJECT_WORKSPACE_EXTRA_DIRS_SOURCE,
      [paths.filesDir, paths.memoryDir, paths.outputsDir, paths.rolesDir, ...authorizedPaths],
      {
        KIMI_PROJECT_ID: projectId,
        KIMI_PROJECT_FILES: paths.filesDir,
        KIMI_PROJECT_MEMORY: paths.memoryDir,
        KIMI_PROJECT_OUTPUTS: paths.outputsDir,
        KIMI_PROJECT_ROLES: paths.rolesDir,
      },
    );
  }

  private async refreshExtraDirs(projectId: string): Promise<void> {
    const meta = await this.store.get(projectId).catch(() => undefined);
    if (this.activeProjectId !== projectId || this.activePaths === undefined) return;
    if (meta !== undefined) this.coordinatorSetting ??= coordinatorSettingOf(meta);
    this.applyExtraDirs(projectId, this.activePaths, meta?.authorizedPaths ?? []);
  }

  private async leaveDeletedProject(): Promise<void> {
    const projectId = this.boundProjectIdFromState();
    if (projectId === undefined || !(await this.store.wasDeleted(projectId))) return;
    await this.metadata.update(
      {
        kimiProjectId: undefined,
        custom: { ...this.customMetadata(), [FORMER_PROJECT_SESSION_KEY]: projectId },
      },
      { touchUpdatedAt: false },
    );
    this.sync();
  }

  private async becomeOrdinarySession(): Promise<void> {
    if (this.becomingOrdinary || this.customMetadata()[FORMER_PROJECT_SESSION_KEY] === undefined) return;
    const main = this.agentLifecycle.handleOf(MAIN_AGENT_ID);
    if (main === undefined) return;
    this.becomingOrdinary = true;
    try {
      await makeOrdinaryAgent(
        main,
        this.config?.get<PermissionMode>(DEFAULT_PERMISSION_MODE_SECTION) ?? 'manual',
      );
      const { [FORMER_PROJECT_SESSION_KEY]: _former, ...custom } = this.customMetadata();
      await this.metadata.update({ custom }, { touchUpdatedAt: false });
    } catch (error) {
      this.log.warn('could not make the chat of a deleted project an ordinary session', {
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      this.becomingOrdinary = false;
    }
  }

  private async narrowTools(): Promise<void> {
    const main = this.projectId === undefined ? undefined : this.agentLifecycle.handleOf(MAIN_AGENT_ID);
    if (main === undefined) return;
    await narrowCoordinatorTools(main, () => this.projectId !== undefined).catch((error: unknown) => {
      this.log.warn('could not take back tools from the coordinator', {
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }

  private customMetadata(): Readonly<Record<string, unknown>> {
    if (!this.states.has(sessionMetadataDataKey)) return {};
    return this.states.get(sessionMetadataDataKey)?.custom ?? {};
  }

  private async followCoordinatorModel(projectId: string): Promise<void> {
    const meta = await this.store.get(projectId).catch(() => undefined);
    if (meta === undefined || this.activeProjectId !== projectId) return;
    const known = this.coordinatorSetting;
    this.coordinatorSetting = coordinatorSettingOf(meta);
    if (known === undefined || meta.coordinatorSessionId !== this.metadataSessionId()) return;
    await this.takeOver(projectId, known, this.coordinatorSetting);
  }

  async catchUpWithCoordinatorSetting({ setting: known, roleModel }: CoordinatorRecord): Promise<void> {
    const projectId = this.projectId;
    const meta = projectId === undefined ? undefined : await this.store.get(projectId).catch(() => undefined);
    if (projectId === undefined || meta === undefined || meta.coordinatorSessionId !== this.metadataSessionId()) return;
    const setting = coordinatorSettingOf(meta);
    this.coordinatorSetting = setting;
    if (known !== undefined) {
      await this.takeOver(projectId, known, setting);
      return;
    }
    // Chats of an earlier version do not know the setting they took over, but perhaps the entry they follow.
    const isGone = typeof roleModel === 'string' && !setting.models.some(({ model }) => model === roleModel);
    if (isGone && setting.models.length > 0) await this.applyCoordinatorModels(projectId, setting);
    else this._onDidFollowCoordinatorSetting.fire({ setting });
  }

  private async takeOver(projectId: string, known: CoordinatorSetting, setting: CoordinatorSetting): Promise<void> {
    if (known.models.map(({ model }) => model).join('\n') !== setting.models.map(({ model }) => model).join('\n')) {
      await this.applyCoordinatorModels(projectId, setting);
    } else if (JSON.stringify(known) !== JSON.stringify(setting)) {
      await this.applyCoordinatorLevel(projectId, setting);
    }
  }

  /** The first model that can be used now becomes that of the coordinator, whatever it used before. */
  private async applyCoordinatorModels(projectId: string, setting: CoordinatorSetting): Promise<void> {
    const { models, thinking } = setting;
    const loop = this.mainLoop();
    const [first] = models;
    if (loop === undefined) return;
    if (first === undefined) {
      await this.setCoordinator(projectId, loop, undefined, thinking);
      this._onDidFollowCoordinatorSetting.fire({ setting });
      return;
    }
    const chosen = (await this.usableModels(models))[0];
    const model = chosen?.item.model ?? first.model;
    await this.setCoordinator(projectId, loop, model, chosen === undefined ? thinking : thinkingWithin(chosen, undefined).thinking);
    const { modelAlias, thinkingLevel } = loop.data();
    const applied = { entry: (chosen?.entry ?? first).model, model, thinking: thinkingLevel };
    this._onDidFollowCoordinatorSetting.fire({ setting, ...(modelAlias === model ? { applied } : {}) });
  }

  /** Only the levels changed: the model stays, also one that the user picked in the chat. */
  private async applyCoordinatorLevel(projectId: string, setting: CoordinatorSetting): Promise<void> {
    const { models, thinking } = setting;
    const loop = this.mainLoop();
    if (loop === undefined) return;
    const present = (await this.usableModels(models)).find(({ item }) => item.model === loop.data().modelAlias);
    await this.setCoordinator(
      projectId,
      loop,
      undefined,
      present === undefined ? thinking : thinkingWithin(present, undefined).thinking,
    );
    this._onDidFollowCoordinatorSetting.fire({ setting });
  }

  private async usableModels(models: readonly ProjectRoleModel[]): Promise<readonly UsableRoleModel[]> {
    if (this.providerCatalog === undefined) return [];
    return usableRoleModels(this.providerCatalog, models).catch(() => []);
  }

  private mainLoop(): IAgentLoopService | undefined {
    return this.agentLifecycle.handleOf(MAIN_AGENT_ID)?.accessor.get(IAgentLoopService);
  }

  private async setCoordinator(
    projectId: string,
    loop: IAgentLoopService,
    model: string | undefined,
    thinking: string | undefined,
  ): Promise<void> {
    try {
      if (model !== undefined && loop.data().modelAlias !== model) await loop.setModel(model);
      if (thinking !== undefined && loop.data().thinkingLevel !== thinking) loop.setThinking(thinking);
    } catch (error) {
      this.log.warn('could not apply the coordinator model of the project', {
        projectId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private metadataSessionId(): string | undefined {
    return this.states.has(sessionMetadataDataKey) ? this.states.get(sessionMetadataDataKey)?.id : undefined;
  }

  private clearBindings(): void {
    this.coordinatorSetting = undefined;
    this.projectWatcher?.dispose();
    this.projectWatcher = undefined;
    this.permissionPin?.dispose();
    this.permissionPin = undefined;
    this.permissionConstraint?.dispose();
    this.permissionConstraint = undefined;
  }
}

function coordinatorSettingOf(meta: KimiProjectMeta): CoordinatorSetting {
  return { models: meta.coordinatorModels, thinking: meta.coordinatorThinking };
}

export function buildCoordinatorOpeningMessage(
  snapshot: ProjectSnapshot,
  locale?: string,
): string {
  const { meta, instructions } = snapshot;
  const chinese =
    locale === undefined
      ? /[\u4E00-\u9FFF]/.test(`${meta.name} ${meta.description} ${instructions}`)
      : locale.toLowerCase().startsWith('zh');
  const folder = meta.workspacePath ? basename(meta.workspacePath) || meta.workspacePath : undefined;
  const paragraphs = chinese
    ? [
        `欢迎来到 **${meta.name}**。我是这个 Tower 项目的协调者${folder === undefined ? '' : `，在 \`${folder}\` 里工作`}。`,
        '告诉我你想做什么，我会拆成多个并行的子会话。子会话会在旁边打开，你也可以在这里输入 @ 和子会话名称，给它发消息。你添加的文件和指令会共享给所有子会话。',
        '先从哪里开始？',
      ]
    : [
        `Welcome to **${meta.name}**. I'm the coordinator of this Tower Project${folder === undefined ? '' : `, and I work in \`${folder}\``}.`,
        "Tell me what you want done. I'll split the work into sub-sessions that run in parallel. They open at the side, and you can write to one from here by typing @ and its name. Files and instructions you add are shared with every sub-session.",
        'What should we work on first?',
      ];
  return paragraphs.join('\n\n');
}
