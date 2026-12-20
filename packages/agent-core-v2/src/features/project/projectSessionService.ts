import { Disposable, type IDisposable } from '#/_base/di/lifecycle';
import { Emitter, type Event } from '#/_base/event';
import { ILogService } from '#/_base/log/log';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionPermissionModeCoordinator } from '#/session/permissionMode/sessionPermissionModeCoordinator';
import { ISessionMetadata } from '#/session/sessionMetadata/sessionMetadata';
import { sessionMetadataDataKey } from '#/session/sessionMetadata/sessionMetadataService';
import { ISessionStateService } from '#/session/state/sessionState';
import { ISessionWorkspaceContext } from '#/session/workspaceContext/workspaceContext';

import { ISessionProjectService } from './projectSession';
import { IProjectStoreService } from './projectStore';
import {
  PROJECT_WORKSPACE_EXTRA_DIRS_SOURCE,
  type ProjectDirectoryPaths,
} from './projectTypes';

export class SessionProjectService extends Disposable implements ISessionProjectService {
  declare readonly _serviceBrand: undefined;

  private readonly _onDidChangeProjectBinding = this._register(new Emitter<string | undefined>());
  readonly onDidChangeProjectBinding: Event<string | undefined> =
    this._onDidChangeProjectBinding.event;
  readonly ready: Promise<void>;

  private activeProjectId: string | undefined;
  private activePaths: ProjectDirectoryPaths | undefined;
  private projectWatcher: IDisposable | undefined;
  private permissionPin: IDisposable | undefined;
  private permissionConstraint: IDisposable | undefined;

  constructor(
    @ISessionMetadata private readonly metadata: ISessionMetadata,
    @ISessionStateService private readonly states: ISessionStateService,
    @ISessionWorkspaceContext private readonly workspaceCtx: ISessionWorkspaceContext,
    @IProjectStoreService private readonly store: IProjectStoreService,
    @ILogService private readonly log: ILogService,
    @ISessionPermissionModeCoordinator
    private readonly permissionCoordinator?: ISessionPermissionModeCoordinator,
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
      }),
    );
    this.sync();
    this.ready = this.metadata.ready.then(() => {
      this.sync();
    });
  }

  get projectId(): string | undefined {
    const fromState = this.states.get(sessionMetadataDataKey)?.kimiProjectId;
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
    const nextProjectId = this.states.get(sessionMetadataDataKey)?.kimiProjectId;
    this.applyBinding(nextProjectId);
  }

  async bindProject(projectId: string | undefined): Promise<void> {
    await this.metadata.update(
      { kimiProjectId: projectId },
      { touchUpdatedAt: false },
    );
    this.applyBinding(projectId);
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
    this.workspaceCtx.setExtraDirs?.(
      PROJECT_WORKSPACE_EXTRA_DIRS_SOURCE,
      [paths.filesDir, paths.memoryDir, paths.outputsDir],
      {
        KIMI_PROJECT_ID: normalized,
        KIMI_PROJECT_FILES: paths.filesDir,
        KIMI_PROJECT_MEMORY: paths.memoryDir,
        KIMI_PROJECT_OUTPUTS: paths.outputsDir,
      },
    );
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
          allowedModes: ['yolo'],
          fallbackMode: 'yolo',
          reason: 'Project threads are locked to yolo permission mode.',
        };
      });
    }
    this._onDidChangeProjectBinding.fire(normalized);
  }

  private clearBindings(): void {
    this.projectWatcher?.dispose();
    this.projectWatcher = undefined;
    this.permissionPin?.dispose();
    this.permissionPin = undefined;
    this.permissionConstraint?.dispose();
    this.permissionConstraint = undefined;
  }
}
