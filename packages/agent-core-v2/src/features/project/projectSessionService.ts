import { basename } from 'pathe';

import { Disposable, type IDisposable } from '#/_base/di/lifecycle';
import { Emitter, type Event } from '#/_base/event';
import { ILogService } from '#/_base/log/log';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentLifecycleService, MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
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
  type ProjectSnapshot,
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
    @IAgentLifecycleService private readonly agentLifecycle: IAgentLifecycleService,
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
    this._register(
      this.store.onDidChangeProject((event) => {
        if (
          event.projectId === this.activeProjectId &&
          (event.areas.includes('meta') || event.areas.includes('files'))
        ) {
          void this.refreshExtraDirs(event.projectId);
        }
      }),
    );
    this.sync();
    this.ready = this.metadata.ready.then(() => {
      this.sync();
    });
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
    this.applyExtraDirs(projectId, this.activePaths, meta?.authorizedPaths ?? []);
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

export function buildCoordinatorOpeningMessage(
  snapshot: ProjectSnapshot,
  locale?: string,
): string {
  const { meta, instructions } = snapshot;
  const trimmedInstructions = instructions.trim();
  const hasCjk = /[\u4e00-\u9fff]/.test(`${meta.name} ${meta.description} ${trimmedInstructions}`);
  const preferZh =
    locale !== undefined
      ? locale.toLowerCase().startsWith('zh')
      : hasCjk;
  const workspaceLabel = meta.workspacePath ? basename(meta.workspacePath) || meta.workspacePath : undefined;

  if (preferZh) {
    const lines: string[] = [
      `欢迎来到项目 **${meta.name}**。我是你的项目协调者（Coordinator），已关联${workspaceLabel ? `工作区 \`${workspaceLabel}\`` : '当前工作区'}并准备好为你统筹多任务进展。`,
    ];
    if (meta.description.trim().length > 0) {
      lines.push('', `> **项目目标**：${meta.description.trim()}`);
    }
    if (trimmedInstructions.length > 0) {
      const preview = summarizeFirstLines(trimmedInstructions, 120);
      lines.push(
        '',
        `我已加载你在项目面板中配置的**项目指令**（${preview}），它会自动同步给我与所有子线程（Thread）。`,
      );
    } else {
      lines.push(
        '',
        '你随时可以在右侧**项目面板**中补充项目指令，或将任意本地文件、链接与文本拖入**项目上下文**列表供全局共享。',
      );
    }
    lines.push(
      '',
      '在这里我们可以这样高效协作：',
      '- **明确方向与拆解方案**：直接告诉我你的目标，我会为你梳理计划，并按需创建并行的 **Thread** 分别推进调研、编码或验证；',
      '- **定向沟通与原样转发**：你可以用 `@` 指定某个 Thread，我会把关键上下文同步过去，或在合适时将你的消息原样转发给对应 Thread；',
      '- **沉淀角色与共享上下文**：需要专属分工时，点击右侧「添加角色」与我对话定制提示词、场景与偏好模型。',
      '',
      '你想先从哪件事开始推进？',
    );
    return lines.join('\n');
  }

  const lines: string[] = [
    `Welcome to **${meta.name}**. I'm your Project Coordinator${workspaceLabel ? `, linked to workspace \`${workspaceLabel}\`` : ''} and ready to help you plan and orchestrate parallel work.`,
  ];
  if (meta.description.trim().length > 0) {
    lines.push('', `> **Project focus**: ${meta.description.trim()}`);
  }
  if (trimmedInstructions.length > 0) {
    const preview = summarizeFirstLines(trimmedInstructions, 140);
    lines.push(
      '',
      `Your **Project Instructions** are active (${preview}) and shared automatically across this chat and every Thread.`,
    );
  } else {
    lines.push(
      '',
      'You can add **Project Instructions** or drag files, links, and text snippets into **Project Context** in the right-hand panel at any time.',
    );
  }
  lines.push(
    '',
    'Here is how we can work together:',
    '- **Plan & delegate**: Share your objective and I will break it down or spin up dedicated **Threads** for coding, research, and verification;',
    '- **Direct routing**: Mention `@thread` when addressing a specific worker—I can forward your message verbatim or coordinate across threads;',
    '- **Custom roles & context**: Pin shared references in Project Context, or click **Add Role** to design specialized thread presets together.',
    '',
    'What would you like to tackle first?',
  );
  return lines.join('\n');
}

function summarizeFirstLines(text: string, maxChars: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= maxChars) return `“${flat}”`;
  return `“${flat.slice(0, maxChars - 1)}…”`;
}
