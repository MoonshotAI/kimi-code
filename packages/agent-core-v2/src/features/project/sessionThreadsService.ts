import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'pathe';

import { ref, type LiveRef } from '#/_base/di/instantiation';
import { Disposable } from '#/_base/di/lifecycle';
import type { IAgentScopeHandle } from '#/_base/di/scope';
import { Emitter, type Event } from '#/_base/event';
import { ILogService } from '#/_base/log/log';
import { onCoreTurnLifecycle } from '#/agent/loop/coreLoopEvent';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentEnvironmentBindingService } from '#/agent/environmentBinding/environmentBinding';
import { ISessionEventBus } from '#/app/event/eventBus';
import { LOCAL_ENVIRONMENT_ID } from '#/environment/environment';
import { Error2, ErrorCodes, NotImplementedError } from '#/errors';
import type { ModelCatalogItem } from '#/features/providerCatalog/catalog/model/catalog';
import { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';
import { interactions } from '#/human/interaction/facade';
import {
  INTERACTION_TAG_AGENT_ID,
  INTERACTION_TAG_SESSION_ID,
} from '#/human/interaction/interaction';
import { IAgentLifecycleService, MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionAgentProfileCatalog } from '#/session/sessionAgentProfileCatalog/sessionAgentProfileCatalog';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { ISessionMetadata } from '#/session/sessionMetadata/sessionMetadata';

import { ISessionProjectService } from './projectSession';
import { IProjectStoreService } from './projectStore';
import {
  PROJECT_THREAD_LABEL_KEY,
  PROJECT_THREAD_LABEL_VALUE,
  PROJECT_THREAD_PROFILE,
  PROJECT_THREAD_READ_ONLY_LABEL_KEY,
  PROJECT_THREAD_TITLE_LABEL_KEY,
  PROJECT_THREAD_WORKTREE_LABEL_KEY,
  type ProjectThreadRecord,
  type ProjectThreadsChangedEvent,
  type ProjectThreadStatus,
  type ThreadWorkspace,
  type ThreadWrapUp,
  type TurnProgressItem,
} from './projectTypes';
import {
  IProjectWorktreeService,
  type AcquireWorktreeInput,
  type AcquireWorktreeResult,
} from './projectWorktrees';
import { ISessionMessagingService } from './sessionMessaging';
import {
  ISessionThreadsService,
  type ConfigureProjectThreadInput,
  type CreateProjectThreadInput,
} from './sessionThreads';

const THREADS_FILE_NAME = 'threads.json';

const FOLDER_TOOLS: ReadonlySet<string> = new Set([
  'Read',
  'Write',
  'Edit',
  'Bash',
  'Glob',
  'Grep',
  'Agent',
]);

interface ThreadsFilePayload {
  readonly version: 1;
  readonly threads: readonly ProjectThreadRecord[];
}

export interface ResolvedRoleConfig {
  readonly name: string;
  readonly prompt: string;
  readonly model?: string;
  readonly thinking?: string;
  readonly disallowedTools?: readonly string[];
}

/**
 * First line of the auto-report a thread sends the coordinator when its turn ends.
 * The model reads this English text as is; the desktop UI recognises this exact shape
 * and shows a translated line instead (app-components `chat/projectThreadReport.ts`).
 */
export function formatThreadTurnReportHeadline(thread: {
  readonly title: string;
  readonly id: string;
  readonly status: ProjectThreadStatus;
}): string {
  return `Thread "${thread.title}" (${thread.id}) finished its turn (status: ${thread.status}).`;
}

export class SessionThreadsService extends Disposable implements ISessionThreadsService {
  declare readonly _serviceBrand: undefined;

  readonly ready: Promise<void>;
  private readonly _onDidChangeThreads = this._register(new Emitter<ProjectThreadsChangedEvent>());
  readonly onDidChangeThreads: Event<ProjectThreadsChangedEvent> = this._onDidChangeThreads.event;

  private readonly threadsById = new Map<string, ProjectThreadRecord>();
  private readonly threadsFilePath: string;
  private writeQueue: Promise<unknown> = Promise.resolve();
  private readonly turnHadExplicitStatus = new Map<string, number>();
  private readonly folderWork = new Map<string, Promise<unknown>>();

  constructor(
    @ISessionContext private readonly sessionCtx: ISessionContext,
    @ISessionProjectService private readonly sessionProject: ISessionProjectService,
    @IProjectStoreService private readonly projectStore: IProjectStoreService,
    @IAgentLifecycleService private readonly agentLifecycle: IAgentLifecycleService,
    @IProviderCatalogService private readonly providerCatalog: IProviderCatalogService,
    @ISessionAgentProfileCatalog private readonly profileCatalog: ISessionAgentProfileCatalog,
    @ISessionEventBus eventBus: ISessionEventBus,
    @ILogService private readonly log: ILogService,
    @IProjectWorktreeService private readonly worktrees: IProjectWorktreeService,
    @ISessionMetadata private readonly sessionMetadata: ISessionMetadata,
    @ref(ISessionMessagingService) private readonly messagingRef: LiveRef<ISessionMessagingService>,
  ) {
    super();
    this.threadsFilePath = join(this.sessionCtx.sessionDir, THREADS_FILE_NAME);
    this.ready = this.loadFromDisk();

    this._register(
      onCoreTurnLifecycle(eventBus, {
        onStarted: (turnId, envelope) => {
          void this.handleTurnStarted(envelope.agentId, turnId);
        },
        onEnded: (event, envelope) => {
          void this.handleTurnEnded(envelope.agentId, event.turnId);
        },
      }),
    );
    this._register(
      this.agentLifecycle.onDidCreateScope((created) => {
        this.watchFolderTools(created.context.agentId, created.handle);
      }),
    );
  }

  hasThread(threadId: string): boolean {
    return this.threadsById.has(threadId);
  }

  getSync(threadId: string): ProjectThreadRecord | undefined {
    return this.threadsById.get(threadId);
  }

  async list(): Promise<readonly ProjectThreadRecord[]> {
    await this.ready;
    return [...this.threadsById.values()].toSorted((a, b) => b.updatedAt - a.updatedAt);
  }

  async get(threadId: string): Promise<ProjectThreadRecord | undefined> {
    await this.ready;
    return this.threadsById.get(threadId);
  }

  async create(input: CreateProjectThreadInput): Promise<ProjectThreadRecord> {
    await this.ready;
    const title = input.title.trim();
    if (title.length === 0) {
      throw new Error2(ErrorCodes.REQUEST_INVALID, 'Thread title must not be empty');
    }
    const brief = input.brief.trim();
    if (brief.length === 0) {
      throw new Error2(ErrorCodes.REQUEST_INVALID, 'Thread brief must not be empty');
    }

    const projectId = this.sessionProject.projectId;
    const projectMeta = projectId !== undefined ? await this.projectStore.get(projectId) : undefined;
    if (projectMeta?.maxConcurrentThreads !== undefined) {
      const workingCount = [...this.threadsById.values()].filter(
        (item) => item.status === 'working',
      ).length;
      if (workingCount >= projectMeta.maxConcurrentThreads) {
        throw new Error2(
          ErrorCodes.REQUEST_INVALID,
          `Project reached maxConcurrentThreads limit (${String(projectMeta.maxConcurrentThreads)}). Stop or finish a working thread first.`,
        );
      }
    }

    const resolvedRole =
      input.role !== undefined && input.role.trim().length > 0
        ? await this.resolveCustomRole(projectId, input.role.trim())
        : undefined;

    const mainHandle = this.agentLifecycle.handleOf(MAIN_AGENT_ID);
    const mainData = mainHandle?.accessor.get(IAgentLoopService).data();
    const desiredModel =
      normalizeOptionalString(input.model) ??
      resolvedRole?.model ??
      projectMeta?.defaultThreadModel ??
      mainData?.modelAlias;
    const desiredThinking =
      normalizeOptionalString(input.thinking) ??
      resolvedRole?.thinking ??
      projectMeta?.defaultThreadThinking;

    const { modelId, thinking } = await this.resolveModelAndThinking(desiredModel, desiredThinking);

    const threadId = createThreadId(title, this.threadsById);
    const mergedDisallowed = mergeStringLists(resolvedRole?.disallowedTools, input.disallowedTools);
    const combinedRolePrompt = combineRolePrompts(resolvedRole?.prompt, input.rolePrompt);
    const readOnly = input.readOnly === true;

    const placed = await this.acquireFolder({
      threadId,
      threadTitle: title,
      readOnly,
      request: input.worktree,
      base: input.base,
      branch: input.branch,
      includeUncommitted: input.includeUncommitted,
    });
    const workspace = placed.kind === 'ready' ? placed.workspace : undefined;

    const labels: Record<string, string> = {
      [PROJECT_THREAD_LABEL_KEY]: PROJECT_THREAD_LABEL_VALUE,
      [PROJECT_THREAD_TITLE_LABEL_KEY]: title,
      ...worktreeLabels(workspace),
      ...(readOnly ? { [PROJECT_THREAD_READ_ONLY_LABEL_KEY]: 'true' } : {}),
      ...(resolvedRole !== undefined ? { project_role: resolvedRole.name } : {}),
    };

    await this.agentLifecycle.create({
      agentId: threadId,
      type: 'independent',
      parentAgentId: null,
      binding: {
        profile: PROJECT_THREAD_PROFILE,
        ...(modelId === undefined ? {} : { model: modelId }),
        ...(thinking === undefined ? {} : { thinking }),
      },
      labels,
      ...workspaceEnvironment(workspace),
    });

    const handle = this.agentLifecycle.handleOf(threadId);
    if (handle !== undefined) {
      const loop = handle.accessor.get(IAgentLoopService);
      if (mergedDisallowed !== undefined && mergedDisallowed.length > 0) {
        loop.update({ disallowedTools: mergedDisallowed });
      }
      await loop.ready();
    }

    const effectiveLoopData = handle?.accessor.get(IAgentLoopService).data();
    const now = Date.now();
    const autoStart = input.autoStart !== false;
    const record: ProjectThreadRecord = {
      id: threadId,
      title,
      brief,
      ...(resolvedRole === undefined ? {} : { role: resolvedRole.name }),
      ...(combinedRolePrompt === undefined ? {} : { rolePrompt: combinedRolePrompt }),
      ...(readOnly ? { readOnly: true } : {}),
      ...(mergedDisallowed === undefined || mergedDisallowed.length === 0
        ? {}
        : { disallowedTools: mergedDisallowed }),
      status: autoStart ? 'working' : 'idle',
      ...(effectiveLoopData?.modelAlias ?? modelId
        ? { model: effectiveLoopData?.modelAlias ?? modelId }
        : {}),
      ...(thinking ?? effectiveLoopData?.thinkingLevel
        ? { thinking: thinking ?? effectiveLoopData?.thinkingLevel }
        : {}),
      ...(workspace === undefined ? {} : { workspace }),
      createdAt: now,
      updatedAt: now,
    };

    await this.mutateThreads(() => {
      this.threadsById.set(threadId, record);
    }, threadId);

    if (autoStart) {
      const initialContent = formatInitialThreadPrompt(title, brief, combinedRolePrompt, readOnly);
      const messaging = this.messagingRef.current;
      if (messaging !== undefined) {
        await messaging.sendMessage({
          fromAgentId: MAIN_AGENT_ID,
          to: threadId,
          summary: title,
          content: initialContent,
          delivery: 'turn',
        });
      }
    }

    return this.threadsById.get(threadId) ?? record;
  }

  async configure(
    threadId: string,
    patch: ConfigureProjectThreadInput,
  ): Promise<ProjectThreadRecord> {
    await this.ready;
    const existing = this.requireThread(threadId);
    const nextTitle =
      patch.title === undefined ? existing.title : patch.title.trim();
    if (nextTitle.length === 0) {
      throw new Error2(ErrorCodes.REQUEST_INVALID, 'Thread title must not be empty');
    }

    let nextModel = existing.model;
    let nextThinking = existing.thinking;
    if (patch.model !== undefined || patch.thinking !== undefined) {
      const resolved = await this.resolveModelAndThinking(
        patch.model ?? existing.model,
        patch.thinking ?? existing.thinking,
      );
      nextModel = resolved.modelId ?? nextModel;
      nextThinking = resolved.thinking ?? nextThinking;
    }

    const handle = this.agentLifecycle.handleOf(threadId);
    if (handle !== undefined) {
      const loop = handle.accessor.get(IAgentLoopService);
      if (patch.model !== undefined && nextModel !== undefined && nextModel !== existing.model) {
        await loop.setModel(nextModel);
      }
      if (patch.thinking !== undefined && nextThinking !== undefined) {
        loop.setThinking(nextThinking);
      }
      if (patch.disallowedTools !== undefined) {
        loop.update({ disallowedTools: [...patch.disallowedTools] });
      }
    }

    const nextStatusNote =
      patch.statusNote === undefined
        ? existing.statusNote
        : patch.statusNote === null || patch.statusNote.trim().length === 0
          ? undefined
          : patch.statusNote.trim();

    const updated: ProjectThreadRecord = {
      ...existing,
      title: nextTitle,
      ...(nextModel === undefined ? {} : { model: nextModel }),
      ...(nextThinking === undefined ? {} : { thinking: nextThinking }),
      ...(patch.rolePrompt === undefined ? {} : { rolePrompt: patch.rolePrompt.trim() || undefined }),
      ...(patch.readOnly === undefined ? {} : { readOnly: patch.readOnly }),
      ...(patch.disallowedTools === undefined ? {} : { disallowedTools: [...patch.disallowedTools] }),
      ...(patch.status === undefined ? {} : { status: patch.status }),
      statusNote: nextStatusNote,
      updatedAt: Date.now(),
    };

    await this.mutateThreads(() => {
      this.threadsById.set(threadId, updated);
    }, threadId);
    if (updated.status === 'done' && existing.status !== 'done' && !this.isRunning(threadId)) {
      await this.releaseFolder(threadId, 'done');
    }

    return this.threadsById.get(threadId) ?? updated;
  }

  async stop(
    threadId: string,
    opts?: { readonly reason?: string; readonly markDone?: boolean },
  ): Promise<ProjectThreadRecord> {
    await this.ready;
    const existing = this.requireThread(threadId);
    const handle = this.agentLifecycle.handleOf(threadId);
    if (handle !== undefined) {
      handle.accessor.get(IAgentLoopService).cancel(undefined, opts?.reason ?? 'Stopped by coordinator');
    }
    const nextStatus: ProjectThreadStatus = opts?.markDone === true ? 'done' : 'idle';
    const updated: ProjectThreadRecord = {
      ...existing,
      status: nextStatus,
      statusNote: undefined,
      turnProgress: undefined,
      updatedAt: Date.now(),
    };
    await this.mutateThreads(() => {
      this.threadsById.set(threadId, updated);
    }, threadId);
    if (updated.status === 'done') await this.releaseFolder(threadId, 'done');
    return this.threadsById.get(threadId) ?? updated;
  }

  async continueInterrupted(
    _threadIds?: readonly string[],
  ): Promise<readonly ProjectThreadRecord[]> {
    throw new NotImplementedError('ISessionThreadsService.continueInterrupted');
  }

  async retry(_threadId: string): Promise<ProjectThreadRecord> {
    throw new NotImplementedError('ISessionThreadsService.retry');
  }

  async setBrowserState(
    _threadId: string,
    _state: ProjectThreadRecord['browser'] | undefined,
  ): Promise<void> {
    throw new NotImplementedError('ISessionThreadsService.setBrowserState');
  }

  async delete(threadId: string): Promise<void> {
    await this.ready;
    this.requireThread(threadId);
    const existingAgent = this.agentLifecycle.get(threadId);
    if (existingAgent !== undefined) {
      const handle = this.agentLifecycle.handleOf(threadId);
      handle?.accessor.get(IAgentLoopService).cancel(undefined, 'Thread deleted');
      await this.agentLifecycle.remove(existingAgent);
    }
    await this.releaseFolder(threadId, 'deleted');
    await this.mutateThreads(() => {
      this.threadsById.delete(threadId);
    }, threadId);
  }

  private async ensureFolder(threadId: string, signal?: AbortSignal): Promise<string | undefined> {
    await this.ready;
    await this.folderWork.get(threadId)?.catch(() => undefined);
    const record = this.threadsById.get(threadId);
    if (record?.workspace?.kind !== 'worktree' || record.workspace.link === 'attached') return undefined;
    const placed = await this.serializeFolderWork(threadId, () =>
      this.acquireFolder(
        {
          threadId,
          threadTitle: record.title,
          readOnly: record.readOnly === true,
          reopenOf: record.workspace,
        },
        signal,
      ),
    );
    if (placed.kind === 'wait') {
      return 'This thread has no folder to work in yet: there is not enough disk space for its worktree.';
    }
    const current = this.threadsById.get(threadId);
    if (current === undefined) return undefined;
    await this.moveLiveAgent(threadId, placed.workspace);
    await this.mutateThreads(() => {
      this.threadsById.set(threadId, { ...current, workspace: placed.workspace, updatedAt: Date.now() });
    }, threadId);
    return undefined;
  }

  async ensureLiveAgent(threadId: string): Promise<IAgentScopeHandle> {
    await this.ready;
    const existingHandle = this.agentLifecycle.handleOf(threadId);
    if (existingHandle !== undefined) return existingHandle;

    const record = this.requireThread(threadId);
    const labels: Record<string, string> = {
      [PROJECT_THREAD_LABEL_KEY]: PROJECT_THREAD_LABEL_VALUE,
      [PROJECT_THREAD_TITLE_LABEL_KEY]: record.title,
      ...(record.readOnly === true ? { [PROJECT_THREAD_READ_ONLY_LABEL_KEY]: 'true' } : {}),
      ...(record.role !== undefined ? { project_role: record.role } : {}),
      ...worktreeLabels(record.workspace),
    };

    await this.agentLifecycle.create({
      agentId: threadId,
      type: 'independent',
      parentAgentId: null,
      binding: {
        profile: PROJECT_THREAD_PROFILE,
        ...(record.model === undefined ? {} : { model: record.model }),
        ...(record.thinking === undefined ? {} : { thinking: record.thinking }),
      },
      labels,
      ...workspaceEnvironment(record.workspace),
    });

    const handle = this.agentLifecycle.handleOf(threadId);
    if (handle === undefined) {
      throw new Error2(ErrorCodes.AGENT_NOT_FOUND, `Failed to restore thread agent "${threadId}"`);
    }
    const loop = handle.accessor.get(IAgentLoopService);
    if (record.disallowedTools !== undefined && record.disallowedTools.length > 0) {
      loop.update({ disallowedTools: [...record.disallowedTools] });
    }
    await loop.ready();
    return handle;
  }

  async updateTurnProgress(
    threadId: string,
    items: readonly TurnProgressItem[],
  ): Promise<void> {
    await this.ready;
    const existing = this.threadsById.get(threadId);
    if (existing === undefined) return;
    const updated: ProjectThreadRecord = {
      ...existing,
      turnProgress: items.map((item) => ({ content: item.content, status: item.status })),
      updatedAt: Date.now(),
    };
    await this.mutateThreads(() => {
      this.threadsById.set(threadId, updated);
    }, threadId);
  }

  async recordWrapUp(
    threadId: string,
    wrapUp: ThreadWrapUp,
    status?: ProjectThreadStatus,
  ): Promise<void> {
    await this.ready;
    const existing = this.threadsById.get(threadId);
    if (existing === undefined) return;
    const handle = this.agentLifecycle.handleOf(threadId);
    const activeTurnId = handle?.accessor.get(IAgentLoopService).snapshot().activeTurnId;
    if (status !== undefined && activeTurnId !== undefined) {
      this.turnHadExplicitStatus.set(threadId, activeTurnId);
    }
    const updated: ProjectThreadRecord = {
      ...existing,
      wrapUp,
      lastSummary: wrapUp.recap,
      ...(status === undefined ? {} : { status }),
      ...(status === 'done' || status === 'idle' ? { statusNote: undefined } : {}),
      updatedAt: Date.now(),
    };
    await this.mutateThreads(() => {
      this.threadsById.set(threadId, updated);
    }, threadId);
  }

  async updateStatus(
    threadId: string,
    status: ProjectThreadStatus,
    opts?: { readonly statusNote?: string | null; readonly lastSummary?: string },
  ): Promise<void> {
    await this.ready;
    const existing = this.threadsById.get(threadId);
    if (existing === undefined) return;
    const nextStatusNote =
      opts?.statusNote === undefined
        ? existing.statusNote
        : opts.statusNote === null || opts.statusNote.trim().length === 0
          ? undefined
          : opts.statusNote.trim();
    const updated: ProjectThreadRecord = {
      ...existing,
      status,
      statusNote: nextStatusNote,
      ...(opts?.lastSummary === undefined ? {} : { lastSummary: opts.lastSummary }),
      updatedAt: Date.now(),
    };
    await this.mutateThreads(() => {
      this.threadsById.set(threadId, updated);
    }, threadId);
  }

  private async handleTurnStarted(agentId: string, _turnId: number): Promise<void> {
    if (agentId === MAIN_AGENT_ID) return;
    await this.ready;
    const existing = this.threadsById.get(agentId);
    if (existing === undefined) return;
    const updated: ProjectThreadRecord = {
      ...existing,
      status: 'working',
      statusNote: undefined,
      turnProgress: undefined,
      updatedAt: Date.now(),
    };
    await this.mutateThreads(() => {
      this.threadsById.set(agentId, updated);
    }, agentId);
  }

  private async handleTurnEnded(agentId: string, turnId: number): Promise<void> {
    if (agentId === MAIN_AGENT_ID) return;
    await this.ready;
    const existing = this.threadsById.get(agentId);
    if (existing === undefined) return;

    const hadPending = interactions.findAll({
      resolved: false,
      tags: {
        [INTERACTION_TAG_SESSION_ID]: this.sessionCtx.sessionId,
        [INTERACTION_TAG_AGENT_ID]: agentId,
      },
    }).length > 0;

    const explicitTurn = this.turnHadExplicitStatus.get(agentId);
    const keepExplicitStatus = explicitTurn === turnId;
    if (keepExplicitStatus) {
      this.turnHadExplicitStatus.delete(agentId);
    }

    const nextStatus: ProjectThreadStatus = hadPending
      ? 'waiting_on_you'
      : keepExplicitStatus
        ? existing.status
        : existing.status === 'working'
          ? 'idle'
          : existing.status;

    const updated: ProjectThreadRecord = {
      ...existing,
      status: nextStatus,
      turnProgress: undefined,
      updatedAt: Date.now(),
    };
    await this.mutateThreads(() => {
      this.threadsById.set(agentId, updated);
    }, agentId);
    if (updated.status === 'done') await this.releaseFolder(agentId, 'done');

    const messaging = this.messagingRef.current;
    if (messaging === undefined) return;
    const alreadyReported = messaging.hasSentToCoordinatorInTurn(agentId, turnId);
    messaging.clearTurnTracking(agentId, turnId);
    if (alreadyReported || hadPending) return;

    const recap = updated.wrapUp?.recap ?? extractLastAssistantSummary(this.agentLifecycle.handleOf(agentId));
    if (recap === undefined || recap.length === 0) return;

    const summary = recap.length > 80 ? `${recap.slice(0, 77)}...` : recap;
    const body = [
      formatThreadTurnReportHeadline(updated),
      '',
      recap,
    ].join('\n');

    await messaging
      .sendMessage({
        fromAgentId: agentId,
        to: 'coordinator',
        summary,
        content: body,
        delivery: 'turn',
        isSystemFallback: true,
      })
      .catch((error: unknown) => {
        this.log.debug('auto-report fallback skipped', {
          threadId: agentId,
          error: error instanceof Error ? error.message : String(error),
        });
      });
  }

  private isRunning(threadId: string): boolean {
    const handle = this.agentLifecycle.handleOf(threadId);
    return handle?.accessor.get(IAgentLoopService).snapshot().state === 'running';
  }

  private watchFolderTools(agentId: string, handle: IAgentScopeHandle): void {
    if (this.sessionProject.projectId === undefined || agentId === MAIN_AGENT_ID) return;
    handle.accessor.get(IAgentLoopService).addLoopHook({
      id: 'project-thread-folder',
      point: 'tool.batch-starting',
      hook: async (event, signal) => {
        if (!event.toolCalls.some((call) => FOLDER_TOOLS.has(call.name))) return undefined;
        const message = await this.ensureFolder(agentId, signal).catch(
          (error: unknown) =>
            `This thread's folder could not be prepared: ${error instanceof Error ? error.message : String(error)}`,
        );
        if (message === undefined) return undefined;
        return {
          blocked: { by: 'project', reason: 'thread_folder_unavailable', message },
          result: { content: [{ type: 'text', text: message }], isError: true },
        };
      },
    });
  }

  private acquireFolder(
    input: Omit<AcquireWorktreeInput, 'projectId' | 'sessionId'>,
    signal?: AbortSignal,
  ): Promise<AcquireWorktreeResult> {
    const projectId = this.sessionProject.projectId;
    if (projectId === undefined) {
      return Promise.resolve({
        kind: 'ready',
        workspace: { kind: 'main', path: this.sessionCtx.cwd },
        notes: [],
      });
    }
    return this.worktrees.acquire(
      { ...input, projectId, sessionId: this.sessionCtx.sessionId },
      { signal },
    );
  }

  private async releaseFolder(threadId: string, reason: 'done' | 'deleted'): Promise<void> {
    const options = { reason, sessionId: this.sessionCtx.sessionId };
    await this.serializeFolderWork(threadId, async () => {
      const released = await this.worktrees.release(threadId, options);
      const current = this.threadsById.get(threadId);
      const workspace = current?.workspace;
      if (current === undefined || workspace?.kind !== 'worktree') return;
      await this.mutateThreads(() => {
        this.threadsById.set(threadId, {
          ...current,
          workspace: { ...workspace, branch: released?.branch ?? workspace.branch, link: 'released' },
        });
      }, threadId);
    }).catch((error: unknown) => {
      this.log.warn('failed to release a project thread folder', {
        threadId,
        reason,
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }

  private serializeFolderWork<T>(threadId: string, work: () => Promise<T>): Promise<T> {
    const previous = this.folderWork.get(threadId) ?? Promise.resolve();
    const next = previous.then(work, work);
    this.folderWork.set(threadId, next);
    const settle = (): void => {
      if (this.folderWork.get(threadId) === next) this.folderWork.delete(threadId);
    };
    next.then(settle, settle);
    return next;
  }

  private async moveLiveAgent(threadId: string, workspace: ThreadWorkspace): Promise<void> {
    const handle = this.agentLifecycle.handleOf(threadId);
    if (handle === undefined) return;
    await handle.accessor.get(IAgentEnvironmentBindingService).rebindLocalWorkDir({
      cwd: workspace.path,
    });
    const meta = (await this.sessionMetadata.read()).agents?.[threadId];
    if (meta === undefined) return;
    const { [PROJECT_THREAD_WORKTREE_LABEL_KEY]: _previous, ...labels } = meta.labels ?? {};
    await this.sessionMetadata.registerAgent(threadId, {
      ...meta,
      labels: { ...labels, ...worktreeLabels(workspace) },
    });
  }

  private async resolveCustomRole(
    projectId: string | undefined,
    roleName: string,
  ): Promise<ResolvedRoleConfig> {
    if (projectId !== undefined) {
      const projectRole = await this.projectStore.readRole(projectId, roleName).catch(() => undefined);
      if (projectRole !== undefined) {
        return {
          name: projectRole.name,
          prompt: projectRole.prompt,
          model: projectRole.model,
          thinking: projectRole.thinking,
          disallowedTools: projectRole.disallowedTools,
        };
      }
    }
    await this.profileCatalog.ready;
    const catalogProfile = this.profileCatalog.get(roleName);
    if (catalogProfile !== undefined) {
      return {
        name: catalogProfile.name,
        prompt: catalogProfile.description ?? '',
        disallowedTools: catalogProfile.disallowedTools,
      };
    }
    throw new Error2(
      ErrorCodes.REQUEST_INVALID,
      `Unknown custom role "${roleName}". Define it in the project Roles panel or omit role to use the default project-thread profile.`,
    );
  }

  private async resolveModelAndThinking(
    requestedModel: string | undefined,
    requestedThinking: string | undefined,
  ): Promise<{ readonly modelId?: string; readonly thinking?: string }> {
    const models = await this.providerCatalog.listModels().catch(() => [] as readonly ModelCatalogItem[]);
    let matched: ModelCatalogItem | undefined;
    let resolvedModelId = requestedModel;

    if (requestedModel !== undefined && models.length > 0) {
      matched = matchCatalogModel(models, requestedModel, this.providerCatalog);
      if (matched === undefined) {
        const available = models.slice(0, 12).map((item) => item.model).join(', ');
        throw new Error2(
          ErrorCodes.REQUEST_INVALID,
          `Unknown model "${requestedModel}". Call ListModels to inspect available models (e.g. ${available}).`,
        );
      }
      resolvedModelId = matched.model;
    }

    let resolvedThinking = requestedThinking;
    if (resolvedThinking !== undefined && matched !== undefined) {
      const supported = matched.support_efforts;
      if (supported !== undefined && supported.length > 0 && !supported.includes(resolvedThinking)) {
        throw new Error2(
          ErrorCodes.REQUEST_INVALID,
          `Thinking effort "${resolvedThinking}" is not supported by model "${matched.model}". Supported values: ${supported.join(', ')}.`,
        );
      }
    } else if (resolvedThinking === undefined && matched?.default_effort !== undefined) {
      resolvedThinking = matched.default_effort;
    }

    return {
      ...(resolvedModelId === undefined ? {} : { modelId: resolvedModelId }),
      ...(resolvedThinking === undefined ? {} : { thinking: resolvedThinking }),
    };
  }

  private requireThread(threadId: string): ProjectThreadRecord {
    const record = this.threadsById.get(threadId);
    if (record === undefined) {
      throw new Error2(ErrorCodes.AGENT_NOT_FOUND, `Thread "${threadId}" was not found in this session`);
    }
    return record;
  }

  private async loadFromDisk(): Promise<void> {
    try {
      const raw = await readFile(this.threadsFilePath, 'utf8');
      const parsed = JSON.parse(raw) as { threads?: unknown };
      if (!Array.isArray(parsed.threads)) return;
      for (const rawEntry of parsed.threads as unknown[]) {
        if (rawEntry === null || typeof rawEntry !== 'object') continue;
        const entry = rawEntry as Partial<ProjectThreadRecord>;
        if (typeof entry.id !== 'string' || typeof entry.title !== 'string') continue;
        const rawStatus = entry.status;
        const status: ProjectThreadStatus =
          rawStatus === 'working' || rawStatus === undefined ? 'idle' : rawStatus;
        const normalized: ProjectThreadRecord = {
          ...(entry as ProjectThreadRecord),
          id: entry.id,
          title: entry.title,
          status,
          turnProgress: undefined,
        };
        this.threadsById.set(entry.id, normalized);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        this.log.warn('failed to load session threads.json', {
          sessionId: this.sessionCtx.sessionId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  private mutateThreads(mutator: () => void, changedThreadId?: string): Promise<void> {
    const work = async (): Promise<void> => {
      mutator();
      await this.persistThreads();
      this._onDidChangeThreads.fire({
        sessionId: this.sessionCtx.sessionId,
        ...(changedThreadId === undefined ? {} : { threadId: changedThreadId }),
      });
    };
    const next = this.writeQueue.then(work, work);
    this.writeQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async persistThreads(): Promise<void> {
    const payload: ThreadsFilePayload = {
      version: 1,
      threads: [...this.threadsById.values()],
    };
    await mkdir(this.sessionCtx.sessionDir, { recursive: true });
    const tempPath = join(this.sessionCtx.sessionDir, `.tmp-threads-${randomUUID()}`);
    await writeFile(tempPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    await rename(tempPath, this.threadsFilePath);
  }
}

function worktreeLabels(workspace: ThreadWorkspace | undefined): Record<string, string> {
  if (workspace?.kind !== 'worktree' || workspace.link !== 'attached') return {};
  return { [PROJECT_THREAD_WORKTREE_LABEL_KEY]: workspace.worktreeId };
}

function workspaceEnvironment(
  workspace: ThreadWorkspace | undefined,
): { readonly environmentId?: string; readonly environmentCwd?: string } {
  if (workspace?.kind !== 'worktree' || workspace.link !== 'attached') return {};
  return { environmentId: LOCAL_ENVIRONMENT_ID, environmentCwd: workspace.path };
}

function matchCatalogModel(
  models: readonly ModelCatalogItem[],
  requested: string,
  catalog: IProviderCatalogService,
): ModelCatalogItem | undefined {
  const trimmed = requested.trim();
  const exact = models.find(
    (item) => item.model === trimmed || `${item.provider}/${item.model}` === trimmed,
  );
  if (exact !== undefined) return exact;
  const byName = catalog.findByName(trimmed);
  for (const id of byName) {
    const found = models.find((item) => item.model === id);
    if (found !== undefined) return found;
  }
  const lower = trimmed.toLowerCase();
  return models.find(
    (item) =>
      item.model.toLowerCase() === lower ||
      item.display_name?.toLowerCase() === lower,
  );
}

function createThreadId(
  title: string,
  existing: ReadonlyMap<string, ProjectThreadRecord>,
): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
  for (let i = 0; i < 8; i += 1) {
    const suffix = randomUUID().slice(0, 4);
    const id = slug.length > 0 ? `thread-${slug}-${suffix}` : `thread-${suffix}`;
    if (!existing.has(id)) return id;
  }
  return `thread-${randomUUID().slice(0, 8)}`;
}

function normalizeOptionalString(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function mergeStringLists(
  first: readonly string[] | undefined,
  second: readonly string[] | undefined,
): readonly string[] | undefined {
  if (first === undefined && second === undefined) return undefined;
  const merged = [...new Set([...(first ?? []), ...(second ?? [])])];
  return merged.length > 0 ? merged : undefined;
}

function combineRolePrompts(
  rolePrompt: string | undefined,
  overridePrompt: string | undefined,
): string | undefined {
  const parts = [rolePrompt?.trim(), overridePrompt?.trim()].filter(
    (part): part is string => part !== undefined && part.length > 0,
  );
  return parts.length > 0 ? parts.join('\n\n') : undefined;
}

function formatInitialThreadPrompt(
  title: string,
  brief: string,
  rolePrompt: string | undefined,
  readOnly: boolean,
): string {
  const sections: string[] = [];
  if (rolePrompt !== undefined && rolePrompt.length > 0) {
    sections.push(`<thread_role>\n${rolePrompt}\n</thread_role>`);
  }
  if (readOnly) {
    sections.push(
      '<thread_constraints>\nWorkspace access is read-only for this thread. Write any notes or deliverables to the project memory/ or outputs/ directories.\n</thread_constraints>',
    );
  }
  sections.push(`# ${title}\n\n${brief}`);
  return sections.join('\n\n');
}

function extractLastAssistantSummary(handle: IAgentScopeHandle | undefined): string | undefined {
  if (handle === undefined) return undefined;
  const history = handle.accessor.get(IAgentLoopService).history();
  for (let index = history.length - 1; index >= 0; index -= 1) {
    const entry = history[index];
    if (entry === undefined || entry.role !== 'assistant') continue;
    const text = entry.content
      .filter((part): part is { readonly type: 'text'; readonly text: string } => part.type === 'text')
      .map((part) => part.text.trim())
      .filter((chunk) => chunk.length > 0)
      .join('\n')
      .trim();
    if (text.length === 0) continue;
    return text.length > 320 ? `${text.slice(0, 317)}...` : text;
  }
  return undefined;
}
