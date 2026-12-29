import { randomUUID } from 'node:crypto';
import { join } from 'pathe';

import { createUserMessage, type UserMessage } from '@moonshot-ai/core/llm/message';
import type { LoopEmitted, StepStoppingEvent, StepStoppingVerdict, TurnOutcome } from '@moonshot-ai/core/loop/index';
import { onAbort } from '@moonshot-ai/core/utils/abort';

import { ref, type LiveRef } from '#/_base/di/instantiation';
import { Disposable, type IDisposable } from '#/_base/di/lifecycle';
import type { IAgentScopeHandle } from '#/_base/di/scope';
import { Emitter, type Event } from '#/_base/event';
import { ILogService } from '#/_base/log/log';
import { abortError, isAbortError, isUserCancellation, userCancellationReason } from '#/_base/utils/abort';
import { sameDir } from '#/_base/utils/workdir-slug';
import { IAgentPermissionModeService } from '#/agent/permissionMode/permissionMode';
import { DEFAULT_PERMISSION_MODE_SECTION } from '#/agent/permissionMode/configSection';
import type { PermissionMode } from '#/agent/permissionPolicy/types';
import type { PromptOrigin } from '#/agent/contextMemory/types';
import { IAgentChangeNotifierService } from '#/agent/changeNotifier/changeNotifier';
import { IAgentEnvironmentService } from '#/agent/environmentBinding/agentEnvironment';
import { IAgentEnvironmentBindingService } from '#/agent/environmentBinding/environmentBinding';
import { CoreLoopEvent } from '#/agent/loop/coreLoopEvent';
import { LoopErrors } from '#/agent/loop/errors';
import { IAgentLoopService } from '#/agent/loop/loop';
import { agentContextOf } from '#/agent/scopeContext/scopeContext';
import { ISessionEventBus } from '#/app/event/eventBus';
import { IGitService } from '#/app/git/git';
import { ManagedPolicyErrors } from '#/app/managedPolicy/errors';
import {
  blockedErrorMessage,
  IManagedPolicyService,
  permissionModePolicyViolation,
} from '#/app/managedPolicy/managedPolicy';
import { LOCAL_ENVIRONMENT_ID } from '#/environment/environment';
import { Error2, ErrorCodes } from '#/errors';
import {
  IAgentFullCompactionService,
  type FullCompactionTask,
  type SubmitManualCompactionAck,
} from '#/features/compaction/fullCompaction';
import { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';
import { wrapSystemReminder } from '#/features/reminder/systemReminder';
import { IAgentWorkdirMoveService } from '#/features/worktree/agent/workdirMove';
import { IAgentTaskService } from '#/features/task/agent/task';
import { ISessionTokenCountingService } from '#/features/tokenCounting/session/sessionTokenCounting';
import { ISessionUsageService } from '#/features/usage/session/sessionUsage';
import {
  INTERACTION_TAG_AGENT_ID,
} from '#/human/interaction/interaction';
import { ISessionLockService } from '#/persistence/interface/sessionLock';
import { IHostFileSystem } from '#/os/interface/hostFileSystem';
import {
  IAgentLifecycleService,
  MAIN_AGENT_ID,
  type AgentScopeCreatedEvent,
} from '#/session/agentLifecycle/agentLifecycle';
import { ISessionAgentProfileCatalog } from '#/session/sessionAgentProfileCatalog/sessionAgentProfileCatalog';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { ISessionPermissionModeCoordinator } from '#/session/permissionMode/sessionPermissionModeCoordinator';
import { ISessionMetadata } from '#/session/sessionMetadata/sessionMetadata';
import { trackPendingWrite } from '#/session/sessionMetadata/sessionMetadataService';

import { AgentQueues, type QueuedAgentInput } from './agentQueues';
import { ISessionMainFolderWatch } from './mainFolderWatch';
import { newProjectMessageId, projectMessageEntry } from './projectMessages';
import { describeConnectionFailure, isConnectionFailure, readModelFailure, type ModelFailure } from './modelFailure';
import { OfflineWaits, type OfflineAgent } from './offlineWaits';
import { resolveProjectModel, type ProjectModelRequest, type ResolvedProjectModel } from './projectModels';
import { ISessionProjectService, type FollowedCoordinatorSetting } from './projectSession';
import { IProjectStoreService } from './projectStore';
import {
  PROJECT_THREAD_LABEL_KEY,
  PROJECT_THREAD_LABEL_VALUE,
  PROJECT_THREAD_PROFILE,
  PROJECT_THREAD_ROLE_LABEL_KEY,
  PROJECT_THREAD_TITLE_LABEL_KEY,
  PROJECT_THREAD_WORKTREE_LABEL_KEY,
  THREADS_FILE_VERSION,
  type CoordinatorRecord,
  type KimiProjectMeta,
  type ModelUse,
  type PendingProjectMessage,
  type ProjectChangeArea,
  type ProjectRoleEntry,
  type ProjectRoleModel,
  type ProjectThreadPullRequestLink,
  type ProjectThreadPullRequestSummary,
  type ProjectThreadRecord,
  type ProjectThreadsChangedEvent,
  type ProjectThreadStatus,
  type RoleLimits,
  type ThreadCompaction,
  type ThreadContext,
  type ThreadModelSwitch,
  type ThreadPermissionMode,
  type ThreadTurnEnd,
  type ThreadUsage,
  type ThreadWaitReason,
  type ThreadWorkspace,
  type ThreadWrapUp,
  type TurnProgressItem,
  ownFolderOf,
} from './projectTypes';
import {
  IProjectWorktreeService,
  type AcquireWorktreeInput,
  type AcquireWorktreeResult,
} from './projectWorktrees';
import { hasRoleFields } from './projectRoles';
import { allowsNoChanges } from './roleAccess';
import { NO_ACCESS } from './roleFields';
import { fixedLevelOf, thinkingWithin, usableRoleModels, type UsableRoleModel } from './roleModelChoice';
import { ISessionMessagingService } from './sessionMessaging';
import {
  ISessionThreadsService,
  type CompactProjectThreadInput,
  type ConfiguredProjectThread,
  type ConfigureProjectThreadInput,
  type CreateProjectThreadInput,
  type DeliveredAs,
  type CreatedProjectThread,
  type MovedThinking,
  type ThreadMoveDestination,
  type ThreadMoveResult,
} from './sessionThreads';
import { changesNothing, mayBeChangingFiles, percentFull, shorten, sortByAttention } from './threadOverview';
import { ThreadPullRequestTracker } from './threadPullRequests';
import { addedToOutcomeSince } from './outcomeFiles';
import { fileLink, formatThreadTurnReport, threadReportOf, turnStepOf } from './threadReport';
import { MERGE_NEWS } from './worktree/mergeTexts';
import { offerThreadProjectTools } from './threadProjectTools';
import {
  readThreadsFile,
  THREADS_FILE_NAME,
  writeThreadsFile,
  type OwedReport,
  type StoredThreadsFile,
  type ThreadPlacement,
} from './threadsFile';
import { openQuestions, questionNote } from './threadQuestions';
import { isParkedStatus, statusAfterTurn, threadAfterQuit, type ThreadRest } from './threadRest';
import {
  firstOtherReset,
  followsRoleList,
  isOutOfQuota,
  modelForNewThread,
  newModelLimit,
  newModelPause,
  nextRoleModel,
  restoredModel,
  threadModelsOf,
  withModelSwitch,
  withoutModel,
} from './threadModels';
import { THREAD_ROLE_REMOVED, threadRoleBlock } from './threadTask';
import { readUsageLimit, usageLimitBackoffMs, usageLimitFloorMs, usageLimitResetOf } from './threadUsageLimit';

export { formatThreadTurnReportHeadline } from './threadReport';

const FOLDER_TOOLS: ReadonlySet<string> = new Set([
  'Read',
  'Write',
  'Edit',
  'Bash',
  'Glob',
  'Grep',
  'Agent',
]);

const USER_PROMPT_ORIGINS: ReadonlySet<PromptOrigin['kind']> = new Set([
  'user',
  'skill_activation',
  'plugin_command',
]);

/** How long creating a thread waits for its folder before it answers with the thread still queued. */
const CREATE_WAIT_MS = 15_000;
const MAX_FOLDER_NAMES = 3;
const MAX_FOLDER_NAME_CHARS = 40;
const DISK_RETRY_MS = 60_000;
const USAGE_FLUSH_MS = 5_000;
const MAX_TIMER_MS = 2 ** 31 - 1;
const MAX_KEPT_COMPACTIONS = 20;
/** A new worktree for a move, with its setup script. */
const MOVE_TIMEOUT_MS = 15 * 60_000;

const NO_PROJECT_MESSAGE = 'Threads work only in the chat of a project, and this session does not belong to one.';
const PROJECT_DELETED = 'Project deleted';
const NO_DISK_MESSAGE =
  'This thread has no folder to work in yet: there is not enough disk space for its worktree.';
const INTERRUPTED_REMINDER =
  'The app was closed while you were working, so your last turn stopped in the middle. Check what is already done, then continue the task.';

export interface ResolvedRoleConfig {
  readonly id: string;
  readonly name: string;
  readonly prompt: string;
  readonly models: readonly ProjectRoleModel[];
  readonly model?: string;
  readonly thinking?: string;
  readonly limits?: RoleLimits;
}

interface StopRequest {
  readonly turnId: number;
  readonly by: 'user' | 'coordinator' | 'app';
}

/** What the first part of a turn leaves to the part that another model does. */
interface CarriedTurn {
  readonly reported: boolean;
  readonly explicitStatus?: ProjectThreadStatus;
}

/** In-memory side of a thread, and of the models of the coordinator. `phase` says whether it holds one of the project's running slots. */
interface PendingMove {
  readonly from: ThreadWorkspace;
  readonly to: ThreadWorkspace;
  readonly notes: readonly string[];
}

interface ThreadRuntime {
  phase: 'idle' | 'starting' | 'running';
  /** Held while the thread must not start a turn; prompts wait in its loop meanwhile. */
  gate?: { dispose(): void };
  turnId?: number;
  promptOnly?: boolean;
  /** The status that the thread or the coordinator chose during the running turn. */
  explicitStatus?: ProjectThreadStatus;
  stop?: StopRequest;
  /** Interrupted, stopped or done with work left: nothing starts until a new message, a retry or "Continue". */
  parked?: boolean;
  /** Go on with the conversation as it is, without a new message. */
  continueTurn?: 'interrupted' | 'retry';
  /** Set while a message that waits or a question hides the state the thread goes back to. */
  rest?: ThreadRest;
  /** Changes whenever a start in progress must be given up. */
  epoch: number;
  preparing?: AbortController;
  started?: Promise<void>;
  startError?: unknown;
  /** Set while `create()` waits; a failed start is then its error, not a report. */
  creating?: boolean;
  onSetup?: () => void;
  live?: Promise<IAgentScopeHandle>;
  /** Something already waits for the end of the present compaction. */
  awaitsCompaction?: boolean;
  notes: string[];
  folderNotes?: readonly string[];
  /** A move the coordinator asked for while the thread was in a step; it is made before the next step. */
  move?: PendingMove;
  /** The turn in which the worktree was last confirmed to still belong to this thread. */
  folderTurnId?: number;
  /** Set between the failure of a model and the turn in which the next one goes on. */
  carried?: CarriedTurn;
  /** The thread wrote to the coordinator in an earlier part of this turn. */
  reportedBefore?: boolean;
  /** When the present turn began, kept while it goes on after a failed model: its report names only the results added since. */
  turnStartedAt?: number;
  /** Models that failed since a turn last came to an end. */
  readonly triedModels: Set<string>;
  /** Providers without a connection since a model last answered, and the model that was used before that. */
  unreached?: { readonly providers: Set<string>; readonly before: ModelUse };
  /** The turn whose last failure left no other model to go on with. */
  gaveUpTurn?: number;
  /** Set while the running turn waits for a connection, and then for a free place. */
  offline?: { ready: boolean; readonly resume: () => void };
  /** The last lost connection since a model answered, and since when the agent waits for one. */
  lostConnection?: { error: unknown; readonly providers: Set<string>; since?: number };
  /** A wait for a usage limit is being checked for another model. */
  leavingWait?: boolean;
  /** What the role allows during the present turn. */
  roleLimits?: Promise<RoleLimits>;
  limitHits: number;
  retryTimer?: ReturnType<typeof setTimeout>;
}

export class SessionThreadsService extends Disposable implements ISessionThreadsService {
  declare readonly _serviceBrand: undefined;

  readonly ready: Promise<void>;
  private readonly _onDidChangeThreads = this._register(new Emitter<ProjectThreadsChangedEvent>());
  readonly onDidChangeThreads: Event<ProjectThreadsChangedEvent> = this._onDidChangeThreads.event;
  private readonly _onDidChangePullRequests = this._register(new Emitter<ProjectThreadsChangedEvent>());
  readonly onDidChangePullRequests: Event<ProjectThreadsChangedEvent> = this._onDidChangePullRequests.event;
  private readonly pullRequestTracker: ThreadPullRequestTracker;
  private readonly _onDidChangePendingMessages = this._register(new Emitter<void>());
  readonly onDidChangePendingMessages: Event<void> = this._onDidChangePendingMessages.event;

  private readonly threadsById = new Map<string, ProjectThreadRecord>();
  private readonly runtimes = new Map<string, ThreadRuntime>();
  private readonly queues = new AgentQueues();
  private readonly offline = new OfflineWaits();
  private coordinator: CoordinatorRecord = {};
  private coordinatorHandle: IAgentScopeHandle | undefined;
  private readonly placements = new Map<string, ThreadPlacement>();
  private readonly parentAgents = new Map<string, string>();
  private readonly folderWork = new Map<string, Promise<unknown>>();
  private readonly deleting = new Set<string>();
  private owedReports: OwedReport[] = [];
  private inherited: ReadonlySet<string> = new Set();
  private deletedUsage: Record<string, ThreadUsage> = {};
  private readonly threadsFilePath: string;

  private project: KimiProjectMeta | undefined;
  private coordinatorUsage: ThreadUsage | undefined;
  /** False until what an earlier run left waiting was put back; nothing starts before that. */
  private open = false;
  private opening: Promise<void> | undefined;
  private closing = false;
  private stoppingAll = false;
  private disposed = false;
  /** The agent that gets its old queue back right now; that is no new work and unparks nothing. */
  private replaying: string | undefined;
  private saveRequested = false;
  /** False while another process has the session open; its threads.json is not ours to write then. */
  private ownsSession = false;
  private saving: Promise<void> | undefined;
  private readonly changedThreads = new Set<string>();
  /** Threads whose usage grew since it was last announced; written with the next save, at the latest after 5 s. */
  private readonly usageChanged = new Set<string>();
  private queueChanged = false;
  private announceScheduled = false;
  private lastCounts = '';
  private activityAt: number | undefined;
  private lastChatPermissionMode: ThreadPermissionMode | undefined;
  private chatPermission: IAgentPermissionModeService | undefined;
  private chatModeSubscription: IDisposable | undefined;
  private usageTimer: ReturnType<typeof setTimeout> | undefined;
  private diskTimer: ReturnType<typeof setTimeout> | undefined;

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
    @ISessionUsageService sessionUsage: ISessionUsageService,
    @ISessionMainFolderWatch private readonly mainFolderWatch: ISessionMainFolderWatch,
    @ISessionLockService private readonly sessionLocks: ISessionLockService,
    @ISessionPermissionModeCoordinator permissionCoordinator: ISessionPermissionModeCoordinator,
    @IManagedPolicyService private readonly managedPolicy: IManagedPolicyService,
    @ref(ISessionMessagingService) private readonly messagingRef: LiveRef<ISessionMessagingService>,
    @IGitService private readonly git: IGitService,
    @IHostFileSystem private readonly hostFs: IHostFileSystem,
  ) {
    super();
    this.pullRequestTracker = this._register(
      new ThreadPullRequestTracker({
        eventBus,
        git: this.git,
        fs: this.hostFs,
        sessionCwd: this.sessionCtx.cwd,
        getThread: (threadId) => this.getSync(threadId),
        listThreads: () => [...this.threadsById.values()],
        threadIdOf: (agentId) => this.threadIdOf(agentId),
        persistLinks: (threadId, links) => this.persistLinkedPullRequests(threadId, links),
        onDidChange: () => this._onDidChangePullRequests.fire({ sessionId: this.sessionCtx.sessionId }),
      }),
    );
    this.threadsFilePath = join(this.sessionCtx.sessionDir, THREADS_FILE_NAME);
    this.ready = this.load();
    this.ready.catch((error: unknown) => {
      this.log.warn('failed to load session threads.json', {
        sessionId: this.sessionCtx.sessionId,
        error: errorText(error),
      });
    });

    this._register(eventBus.subscribe(CoreLoopEvent, ({ agentId, event }) => {
      if (this.sessionProject.projectId !== undefined) this.handleLoopEvent(agentId, event);
    }));
    this._register(this.agentLifecycle.onDidCreateScope((created) => this.handleAgentCreated(created)));
    this._register(this.agentLifecycle.onWillClose(({ agentId }) => {
      if (this.sessionProject.projectId === undefined) return;
      if (this.deleting.has(agentId) || !this.isProjectAgent(agentId)) return;
      this.closing = true;
      this.open = false;
      this.offline.dispose();
      void this.save();
    }));
    this._register(this.agentLifecycle.onDidClose(({ agentId }) => {
      this.parentAgents.delete(agentId);
      const runtime = this.runtimes.get(agentId);
      if (runtime === undefined) return;
      runtime.gate = undefined;
      runtime.live = undefined;
      if (this.closing) void this.save();
      else runtime.phase = 'idle';
    }));
    this._register(sessionUsage.onDidRecord(({ agent, usage }) => {
      if (this.sessionProject.projectId === undefined) return;
      this.recordUsage(agent.agentId, {
        input: usage.inputOther,
        output: usage.output,
        cacheRead: usage.inputCacheRead ?? 0,
        cacheCreation: usage.inputCacheCreation,
        turns: 0,
      });
    }));
    this._register(this.projectStore.onDidChangeProject((event) => {
      if (event.projectId !== this.sessionProject.projectId) return;
      if (event.areas.includes('roles')) this.leaveWaits();
      if (event.areas.includes('meta')) void this.refreshProject();
    }));
    const constraint = permissionCoordinator.constrain?.(({ agentId }) => {
      const threadId = this.sessionProject.projectId === undefined ? undefined : this.threadIdOf(agentId);
      if (threadId === undefined) return undefined;
      const mode = this.permissionModeOf(threadId);
      return { allowedModes: [mode], fallbackMode: mode, reason: `The permission mode of this sub-session is ${mode}.` };
    });
    if (constraint !== undefined) this._register(constraint);
    this._register(this.providerCatalog.onChanged(() => this.leaveWaits()));
    this._register(this.sessionProject.onDidChangeProjectBinding((projectId) => {
      if (projectId === undefined) {
        for (const threadId of this.threadsById.keys()) this.openGate(threadId);
      }
      this.followCoordinatorModels();
      void this.refreshProject();
    }));
    if (this.sessionProject.onDidFollowCoordinatorSetting !== undefined) {
      this._register(this.sessionProject.onDidFollowCoordinatorSetting((followed) => this.noteFollowedSetting(followed)));
    }
    this._register(this.worktrees.onDidChange((event) => {
      if (event.projectId !== this.sessionProject.projectId) return;
      this.retryDiskWaits();
      void this.noteReleasedWorktrees(event.projectId);
    }));
    this._register({
      dispose: () => {
        this.chatModeSubscription?.dispose();
        if (this.usageTimer !== undefined) void this.save();
        this.disposed = true;
        this.offline.dispose();
        clearTimeout(this.usageTimer);
        clearTimeout(this.diskTimer);
        for (const runtime of this.runtimes.values()) {
          clearTimeout(runtime.retryTimer);
          runtime.preparing?.abort(abortError('Session closed'));
        }
      },
    });
    const main = this.agentLifecycle.handleOf(MAIN_AGENT_ID);
    if (main !== undefined) {
      this.followQueueOrder(MAIN_AGENT_ID, main);
      this.followChatPermissionMode(main);
      this.followCoordinatorModels();
      this.opening = this.openQueues();
    }
  }

  threadIdOf(agentId: string): string | undefined {
    const seen = new Set<string>();
    let owner: string | undefined = agentId;
    while (owner !== undefined && !this.threadsById.has(owner) && !seen.has(owner)) {
      seen.add(owner);
      owner = this.parentAgents.get(owner);
    }
    return owner !== undefined && this.threadsById.has(owner) ? owner : undefined;
  }

  getSync(threadId: string): ProjectThreadRecord | undefined {
    return this.threadsById.get(threadId);
  }

  permissionModeOf(threadId: string): ThreadPermissionMode {
    const chosen = this.threadsById.get(threadId)?.permissionMode ?? this.chatPermissionMode();
    if (this.refusedByOrganization(chosen) === undefined) return chosen;
    return chosen === 'auto' ? 'yolo' : 'auto';
  }

  private chatPermissionMode(): ThreadPermissionMode {
    return this.chatPermission?.mode === 'auto' ? 'auto' : 'yolo';
  }

  private refusedByOrganization(mode: ThreadPermissionMode): string | undefined {
    const pinned = this.managedPolicy.managedConfig?.[DEFAULT_PERMISSION_MODE_SECTION] as PermissionMode | undefined;
    const policy = this.managedPolicy.policy?.permission ?? {};
    // A pinned mode that the policy itself forbids counts for nothing, as in a chat.
    const pin = pinned === undefined || permissionModePolicyViolation(policy, pinned) !== undefined ? undefined : pinned;
    return permissionModePolicyViolation(policy, mode, pin);
  }

  /** The threads without a choice of their own have the new mode at once; whoever shows them must hear of it. */
  private noteChatPermissionMode(): void {
    const mode = this.chatPermissionMode();
    if (mode === this.lastChatPermissionMode) return;
    this.lastChatPermissionMode = mode;
    for (const { id, permissionMode } of this.threadsById.values()) {
      if (permissionMode === undefined) this.touch(id);
    }
  }

  private followChatPermissionMode(main: IAgentScopeHandle): void {
    this.chatModeSubscription?.dispose();
    this.chatPermission = main.accessor.get(IAgentPermissionModeService);
    this.chatModeSubscription = this.chatPermission.onDidChangeMode(() => this.noteChatPermissionMode());
  }

  async roleLimitsOf(threadId: string): Promise<RoleLimits> {
    await this.ready;
    const runtime = this.runtimeOf(threadId);
    runtime.roleLimits ??= this.readRoleLimits(threadId);
    return runtime.roleLimits;
  }

  async list(): Promise<readonly ProjectThreadRecord[]> {
    await this.ready;
    // Counts and usage of the project are read from the file; it must not lag behind what is returned here.
    await this.saving?.catch(() => undefined);
    return [...this.threadsById.values()].toSorted((a, b) => b.updatedAt - a.updatedAt);
  }

  async get(threadId: string): Promise<ProjectThreadRecord | undefined> {
    await this.ready;
    return this.threadsById.get(threadId);
  }

  async create(input: CreateProjectThreadInput): Promise<CreatedProjectThread> {
    await this.ready;
    const title = input.title.trim();
    if (title.length === 0) {
      throw new Error2(ErrorCodes.REQUEST_INVALID, 'Thread title must not be empty');
    }
    const brief = input.brief.trim();
    if (brief.length === 0) {
      throw new Error2(ErrorCodes.REQUEST_INVALID, 'Thread brief must not be empty');
    }

    await this.whenOpen();
    await this.refreshProject();
    const role = normalizeOptionalString(input.role);
    const resolvedRole =
      role === undefined ? undefined : await this.resolveCustomRole(this.sessionProject.projectId, role);
    const coordinator = this.agentLifecycle.handleOf(MAIN_AGENT_ID)?.accessor.get(IAgentLoopService).data();
    const requestedThinking = normalizeOptionalString(input.thinking);
    const { modelId, thinking, fallback, roleModel, movedThinking, modelPauses } = await this.chooseModel(
      normalizeOptionalString(input.model),
      requestedThinking,
      resolvedRole,
      coordinator?.modelAlias,
    );

    const threadId = createThreadId(title, this.threadsById);
    const disallowedTools = mergeStringLists(undefined, input.disallowedTools);
    const rolePrompt = combineRolePrompts(resolvedRole?.prompt, input.rolePrompt);
    const autoStart = input.autoStart !== false;
    const now = Date.now();
    this.threadsById.set(threadId, {
      id: threadId,
      title,
      brief,
      ...(resolvedRole === undefined ? {} : { role: resolvedRole.id, roleName: resolvedRole.name }),
      ...(rolePrompt === undefined ? {} : { rolePrompt }),
      ...(resolvedRole?.limits === undefined ? {} : { roleLimits: resolvedRole.limits }),
      ...(disallowedTools === undefined ? {} : { disallowedTools }),
      ...(modelId === undefined ? {} : { model: modelId }),
      ...(thinking === undefined ? {} : { thinking }),
      roleModel: roleModel ?? null,
      ...(modelPauses === undefined ? {} : { modelPauses }),
      ...(requestedThinking === undefined ? {} : { requestedThinking }),
      ...(autoStart ? { status: 'queued', waitReason: { kind: 'slot' } } : { status: 'idle' }),
      createdAt: now,
      updatedAt: now,
    });
    this.placements.set(threadId, {
      threadId,
      ...(input.worktree === undefined ? {} : { request: input.worktree }),
      ...(input.base === undefined ? {} : { base: input.base }),
      ...(input.branch === undefined ? {} : { branch: input.branch }),
      ...(input.includeUncommitted === undefined ? {} : { includeUncommitted: input.includeUncommitted }),
    });
    const runtime = this.runtimeOf(threadId);
    runtime.creating = true;
    try {
      if (autoStart) {
        await this.requireMessaging().sendMessage({
          fromAgentId: MAIN_AGENT_ID,
          to: threadId,
          summary: title,
          content: formatInitialThreadPrompt(title, brief, rolePrompt),
          delivery: 'turn',
          isThreadBrief: true,
        });
      } else {
        runtime.started = this.prepareThread(threadId, runtime.epoch).then(
          () => undefined,
          (error: unknown) => {
            runtime.startError = error;
            this.failToStart(threadId, error);
          },
        );
      }
      await this.untilStartedOrSetup(runtime);
      if (runtime.startError !== undefined) throw toError(runtime.startError);
    } catch (error) {
      await this.forget(threadId);
      await this.save();
      throw error;
    } finally {
      runtime.creating = false;
    }
    this.touch(threadId);
    await this.save();
    const created = this.requireThread(threadId);
    return {
      ...created,
      ...(fallback === undefined ? {} : { modelFallback: fallback }),
      ...(movedThinking === undefined ? {} : { movedThinking }),
    };
  }

  /** The first usable model of the role, or else of the project, unless one was named for this thread. */
  private async chooseModel(
    explicit: string | undefined,
    requestedThinking: string | undefined,
    role: ResolvedRoleConfig | undefined,
    coordinatorModel: string | undefined,
  ): Promise<
    ResolvedProjectModel & Pick<ModelUse, 'modelPauses'> & { readonly roleModel?: string; readonly movedThinking?: MovedThinking }
  > {
    const ofRole = (role?.models.length ?? 0) > 0;
    const entries = ofRole ? role!.models : threadModelsOf(this.project);
    const usable = await this.usableModels(entries);
    const { chosen: listed, modelPauses } =
      explicit === undefined ? modelForNewThread(usable, [...this.threadsById.values(), this.coordinator]) : {};
    const setting = ofRole ? 'role_model' : this.project?.defaultThreadModels.length ? 'default_thread_model' : 'coordinator_model';
    const wanted = requestedThinking ?? (ofRole ? undefined : this.levelWithoutModel(role));
    const resolved = await resolveProjectModel(this.providerCatalog, {
      ...(listed === undefined
        ? threadModelOf(explicit, role?.model, this.project?.defaultThreadModel, entries[0]?.model ?? coordinatorModel)
        : { model: listed.item.model, modelSetting: setting }),
      thinking:
        requestedThinking ??
        (listed === undefined ? (role?.thinking ?? this.project?.defaultThreadThinking) : (wanted ?? fixedLevelOf(listed.entry))),
      thinkingIsStored: requestedThinking === undefined,
    });
    const chosen = listed ?? usable.find(({ item }) => item.model === resolved.modelId);
    const inRange = chosen === undefined ? undefined : thinkingWithin(chosen, wanted);
    const isFirstEntry = explicit === undefined && entries.length > 0 && resolved.fallback === undefined;
    return {
      ...resolved,
      ...(inRange === undefined ? {} : { thinking: inRange.thinking }),
      ...(listed !== undefined || isFirstEntry ? { roleModel: (listed?.entry ?? entries[0]!).model } : {}),
      ...(modelPauses === undefined ? {} : { modelPauses }),
      ...(requestedThinking === undefined ? {} : movedThinkingOf(inRange)),
    };
  }

  /** A level that a role or the project sets without naming a model. */
  private levelWithoutModel(role: ResolvedRoleConfig | undefined): string | undefined {
    if (role?.thinking !== undefined) return role.thinking;
    return this.project?.defaultThreadModels.length === 0 ? this.project.defaultThreadThinking : undefined;
  }

  private async usableModels(entries: readonly ProjectRoleModel[]): Promise<readonly UsableRoleModel[]> {
    try {
      return await usableRoleModels(this.providerCatalog, entries);
    } catch (error) {
      this.log.warn('could not read which models of a role can be used', { error: errorText(error) });
      return [];
    }
  }

  /** Setup scripts may take minutes; the caller gets the thread as soon as its folder exists. */
  private async untilStartedOrSetup(runtime: ThreadRuntime): Promise<void> {
    if (runtime.started === undefined) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      runtime.started,
      new Promise<void>((resolve) => {
        runtime.onSetup = resolve;
        timer = setTimeout(resolve, CREATE_WAIT_MS);
      }),
    ]);
    clearTimeout(timer);
    runtime.onSetup = undefined;
  }

  async configure(
    threadId: string,
    patch: ConfigureProjectThreadInput,
  ): Promise<ConfiguredProjectThread> {
    await this.ready;
    const existing = this.requireThread(threadId);
    const title = patch.title === undefined ? existing.title : patch.title.trim();
    if (title.length === 0) {
      throw new Error2(ErrorCodes.REQUEST_INVALID, 'Thread title must not be empty');
    }

    if (patch.permissionMode !== undefined && patch.permissionMode !== null) {
      const refused = this.refusedByOrganization(patch.permissionMode);
      if (refused !== undefined) {
        throw new Error2(ManagedPolicyErrors.codes.MANAGED_POLICY_BLOCKED, blockedErrorMessage(refused));
      }
    }

    let model = existing.model;
    let thinking = existing.thinking;
    if (patch.model !== undefined || patch.thinking !== undefined) {
      const resolved = await resolveProjectModel(this.providerCatalog, {
        model: patch.model ?? existing.model,
        thinking: patch.thinking ?? existing.thinking,
        thinkingIsStored: patch.thinking === undefined,
      });
      model = resolved.modelId ?? model;
      thinking = resolved.thinking;
    }
    const role =
      patch.role === undefined
        ? undefined
        : await this.resolveCustomRole(this.sessionProject.projectId, patch.role);
    let movedThinking: MovedThinking | undefined;
    if (patch.keepInRange === true && (patch.model !== undefined || patch.thinking !== undefined)) {
      const usable = await this.usableModels(await this.modelEntriesOf(threadId, role?.models));
      const listed = usable.find(({ item }) => item.model === model);
      if (listed !== undefined) {
        const inRange = thinkingWithin(listed, patch.thinking ?? thinking);
        thinking = inRange.thinking;
        if (patch.thinking !== undefined) ({ movedThinking } = movedThinkingOf(inRange));
      }
    }
    const rolePrompt =
      role === undefined && patch.rolePrompt === undefined
        ? existing.rolePrompt
        : combineRolePrompts(role?.prompt, patch.rolePrompt);
    const disallowedTools =
      role === undefined && patch.disallowedTools === undefined
        ? undefined
        : (patch.disallowedTools ?? []);

    const loop = this.agentLifecycle.handleOf(threadId)?.accessor.get(IAgentLoopService);
    if (loop !== undefined) {
      if (patch.model !== undefined && model !== undefined && model !== existing.model) {
        await loop.setModel(model);
      }
      if (thinking !== undefined && (patch.thinking !== undefined || thinking !== existing.thinking)) {
        loop.setThinking(thinking);
      }
      if (disallowedTools !== undefined) {
        const limits = role === undefined ? existing.roleLimits : role.limits;
        loop.update({ disallowedTools: [...(mergeStringLists(limits?.disallowedTools, disallowedTools) ?? [])] });
      }
    }
    const runtime = this.runtimeOf(threadId);
    if (rolePrompt !== existing.rolePrompt) {
      this.tellThread(
        threadId,
        rolePrompt === undefined
          ? THREAD_ROLE_REMOVED
          : `Your role changed. Follow this from now on:\n${threadRoleBlock(rolePrompt)}`,
      );
    }
    if (role !== undefined && changesNothing(existing) && !allowsNoChanges(role.limits?.access)) {
      this.askForFolderAgain(threadId);
    }

    this.update(threadId, (current) => ({
      ...current,
      title,
      ...(role === undefined ? {} : { role: role.id, roleName: role.name, roleLimits: role.limits }),
      ...(model === undefined ? {} : { model }),
      ...(patch.model === undefined || model === existing.model ? {} : { roleModel: null, modelLimits: undefined, modelPauses: undefined, failedModels: undefined }),
      ...(patch.thinking === undefined ? {} : { requestedThinking: patch.thinking }),
      thinking,
      rolePrompt,
      ...(disallowedTools === undefined ? {} : { disallowedTools }),
      ...(patch.status === undefined
        ? {}
        : { status: patch.status, ...(patch.status === 'queued' ? {} : { waitReason: undefined }) }),
      ...(patch.permissionMode === undefined ? {} : { permissionMode: patch.permissionMode === this.chatPermissionMode() ? undefined : (patch.permissionMode ?? undefined) }),
      statusNote: nextNote(current.statusNote, patch.statusNote),
    }));
    if (patch.status !== undefined) {
      if (runtime.phase === 'idle') {
        clearTimeout(runtime.retryTimer);
        this.offline.leave(threadId);
        runtime.lostConnection = undefined;
        runtime.rest = undefined;
        runtime.continueTurn = undefined;
        runtime.parked = patch.status === 'done';
        if (patch.status === 'done') await this.giveBackFolder(threadId, 'done');
      } else {
        runtime.explicitStatus = patch.status === 'working' ? undefined : patch.status;
      }
    }
    if (model !== existing.model) this.noteContext(threadId);
    this.pump();
    await this.save();
    const configured = this.requireThread(threadId);
    return movedThinking === undefined ? configured : { ...configured, movedThinking };
  }

  async compact(threadId: string, input: CompactProjectThreadInput): Promise<SubmitManualCompactionAck> {
    await this.whenOpen();
    this.requireThread(threadId);
    if (input.by === 'coordinator') this.assertCoordinatorMayCompact(threadId);
    const started = (await this.sessionMetadata.read()).agents?.[threadId] !== undefined;
    if (!started) {
      throw new Error2(ErrorCodes.COMPACTION_UNABLE, 'No messages to compact in current history.');
    }
    const handle = await this.ensureLiveAgent(threadId);
    await handle.accessor.get(IAgentLoopService).ready();
    if (this.isClosing(threadId)) throw abortError('Session closed');
    this.requireThread(threadId);
    if (input.by === 'coordinator') this.assertCoordinatorMayCompact(threadId);
    const compaction = handle.accessor.get(IAgentFullCompactionService);
    let finished: FullCompactionTask | undefined;
    const listener = compaction.onDidFinishCompaction((task) => {
      finished = task;
    });
    try {
      const ack = compaction.submitManual({
        ...(input.promptId === undefined ? {} : { promptId: input.promptId }),
        ...(input.instruction === undefined ? {} : { instruction: input.instruction }),
      });
      this.updateGates();
      if (input.by === 'coordinator') {
        this.noteCompaction(threadId, { id: ack.promptId, state: 'running', at: Date.now() });
        void compaction.settled().then(async () => {
          listener.dispose();
          if (this.closing || this.disposed) return;
          this.noteCompaction(threadId, { id: ack.promptId, at: Date.now(), ...(await outcomeOf(finished)) });
        });
      } else {
        listener.dispose();
      }
      return ack;
    } catch (error) {
      listener.dispose();
      throw error;
    }
  }

  contextPercent(threadId: string): number | undefined {
    const working = this.runtimes.get(threadId)?.phase === 'running';
    const handle = working ? this.agentLifecycle.handleOf(threadId) : undefined;
    return percentFull(
      (handle === undefined ? undefined : measureContext(handle)) ?? this.threadsById.get(threadId)?.context,
    );
  }

  isCompacting(threadId: string): boolean {
    const compaction = this.agentLifecycle.handleOf(threadId)?.accessor.get(IAgentFullCompactionService);
    return compaction !== undefined && compaction.busy && compaction.compacting?.trigger !== 'auto';
  }

  private assertCoordinatorMayCompact(threadId: string): void {
    const { title, status } = this.requireThread(threadId);
    const compaction = this.agentLifecycle.handleOf(threadId)?.accessor.get(IAgentFullCompactionService);
    const refuse = (why: string): never => {
      throw new Error2(ErrorCodes.COMPACTION_UNABLE, `"${title}" was not compacted: ${why}`);
    };
    if (compaction?.busy === true) {
      refuse('it is being compacted already. You can give it work now; the work starts when that is finished.');
    }
    if (status === 'waiting_on_you') {
      refuse('it waits for an answer from the user. Compact it after it was answered and finished its turn.');
    }
    if (status === 'queued') {
      refuse('it is about to start or waits to start. Compact it after it reported the end of its turn.');
    }
    if (status === 'working' || this.runtimeOf(threadId).phase !== 'idle') {
      refuse('it is working. Compact it after it reported the end of its turn.');
    }
    if (this.placementPending(threadId)) refuse('it has not started yet, so there is nothing to compact.');
  }

  private noteCompaction(threadId: string, compaction: ThreadCompaction): void {
    this.update(
      threadId,
      (current) => ({
        ...current,
        compactions: [...(current.compactions ?? []).filter(({ id }) => id !== compaction.id), compaction].slice(
          -MAX_KEPT_COMPACTIONS,
        ),
      }),
      { keepTime: true },
    );
  }

  /** What waits behind a compaction starts when it is over, however it ends. */
  private followCompactions(threadId: string, compaction: IAgentFullCompactionService): void {
    const follow = (): void => {
      const runtime = this.runtimeOf(threadId);
      this.updateGates();
      if (runtime.awaitsCompaction === true) return;
      runtime.awaitsCompaction = true;
      void compaction.settled().then(() => {
        runtime.awaitsCompaction = undefined;
        if (this.isClosing(threadId) || this.runtimes.get(threadId) !== runtime) return;
        this.noteContext(threadId);
        this.pump();
        void this.save();
      });
    };
    compaction.onWillCompact((task) => {
      if (task.trigger === 'manual') follow();
    });
    compaction.onDidChangePendingManual((pending) => {
      if (pending !== null) follow();
    });
  }

  /** Remembers how full a thread is, so that it is known while its agent is not loaded. */
  private noteContext(threadId: string): void {
    const thread = this.threadsById.get(threadId);
    if (thread === undefined) return;
    const handle = this.readyLoopOf(threadId) === undefined ? undefined : this.agentLifecycle.handleOf(threadId);
    const context =
      handle === undefined ? contextWithLimit(thread.context, this.limitOf(thread.model)) : measureContext(handle);
    if (context?.tokens === thread.context?.tokens && context?.limit === thread.context?.limit) return;
    this.update(threadId, (current) => ({ ...current, context }), { keepTime: true });
  }

  private limitOf(model: string | undefined): number | undefined {
    if (model === undefined) return undefined;
    try {
      const { spec } = this.providerCatalog.get(model);
      return spec.maxInputSize ?? spec.maxContextSize;
    } catch {
      return undefined;
    }
  }

  async stop(
    threadId: string,
    opts: {
      readonly reason?: string;
      readonly markDone?: boolean;
      readonly by?: 'user' | 'coordinator';
    } = {},
  ): Promise<ProjectThreadRecord> {
    await this.ready;
    const existing = this.requireThread(threadId);
    const runtime = this.runtimeOf(threadId);
    const by = opts.by ?? 'user';
    const reason = normalizeOptionalString(opts.reason);
    const loop = this.agentLifecycle.handleOf(threadId)?.accessor.get(IAgentLoopService);
    const turnId = loop?.loop.state.turn?.id;
    const hadWork =
      turnId !== undefined ||
      runtime.phase !== 'idle' ||
      existing.status === 'working' ||
      this.behindQuestion(existing).status === 'queued';
    if (turnId === undefined && this.isCompacting(threadId)) this.cancelCompaction(threadId);
    if (turnId === undefined) await this.cancelApprovedMerge(threadId);
    if (!hadWork && opts.markDone !== true) return existing;

    this.offline.leave(threadId);
    runtime.offline = undefined;
    runtime.lostConnection = undefined;
    runtime.epoch += 1;
    runtime.preparing?.abort(abortError('Thread stopped'));
    clearTimeout(runtime.retryTimer);
    runtime.rest = undefined;
    runtime.continueTurn = undefined;
    runtime.carried = undefined;
    runtime.triedModels.clear();
    runtime.parked = true;
    this.closeGate(threadId);
    const turn: ThreadTurnEnd = {
      outcome: 'stopped',
      by,
      ...(reason === undefined ? {} : { reason }),
      ...turnStepOf(existing.turnProgress),
      ...(turnId === undefined ? {} : { turnNumber: turnId }),
      at: Date.now(),
    };
    this.update(threadId, (current) => ({
      ...current,
      status: opts.markDone === true ? 'done' : 'stopped',
      statusNote: undefined,
      waitReason: undefined,
      turnProgress: undefined,
      turnIntro: undefined,
      ...(hadWork ? { lastTurn: turn } : {}),
    }));
    if (loop !== undefined && turnId !== undefined) {
      const beforeStart = runtime.phase === 'starting';
      runtime.stop = { turnId, by };
      const waiting = this.queues.of(threadId);
      loop.cancel(undefined, by === 'user' ? userCancellationReason() : abortError(reason ?? 'Stopped by the coordinator'), {
        continue: false,
      });
      this.queues.drop(threadId);
      for (const item of waiting) this.queues.add(threadId, item);
      // The loop retracts a turn that was stopped before its start without an event unless it withdrew a prompt.
      if (beforeStart) this.afterRetractedTurn(threadId, turnId);
    } else {
      runtime.phase = 'idle';
      if (hadWork && by !== 'coordinator') void this.report(threadId, turn);
      if (opts.markDone === true) await this.giveBackFolder(threadId, 'done');
    }
    this.pump();
    await this.save();
    return this.requireThread(threadId);
  }

  async continueInterrupted(
    threadIds?: readonly string[],
  ): Promise<readonly ProjectThreadRecord[]> {
    await this.whenOpen();
    const targets =
      threadIds?.map((id) => this.requireThread(id)) ??
      [...this.threadsById.values()].toSorted((a, b) => a.createdAt - b.createdAt);
    const interrupted = targets.filter((thread) => thread.status === 'interrupted');
    for (const thread of interrupted) this.goOn(thread.id, 'interrupted');
    this.pump();
    await this.save();
    return interrupted.map((thread) => this.requireThread(thread.id));
  }

  async retry(threadId: string): Promise<ProjectThreadRecord> {
    await this.whenOpen();
    const thread = this.requireThread(threadId);
    if (this.offline.retryNow(threadId)) {
      await this.save();
      return this.requireThread(threadId);
    }
    const ended = ['failed', 'stopped', 'interrupted'].includes(thread.status);
    if (this.runtimeOf(threadId).phase === 'running' || (!ended && !waitsForUsageLimit(thread))) return thread;
    this.runtimeOf(threadId).limitHits = 0;
    this.goOn(threadId, thread.status === 'interrupted' ? 'interrupted' : 'retry');
    this.pump();
    await this.save();
    return this.requireThread(threadId);
  }

  retryCoordinator(): boolean {
    return this.offline.retryNow(MAIN_AGENT_ID);
  }

  pullRequestsOf(threadId: string): readonly ProjectThreadPullRequestSummary[] | undefined {
    return this.pullRequestTracker.summariesOf(threadId);
  }

  refreshPullRequests(): void {
    this.pullRequestTracker.refreshDue();
  }

  private async persistLinkedPullRequests(
    threadId: string,
    links: readonly ProjectThreadPullRequestLink[],
  ): Promise<void> {
    await this.ready;
    if (this.disposed) return;
    this.requireThread(threadId);
    this.update(threadId, (current) => ({ ...current, linkedPullRequests: links }), { keepTime: true });
    await this.save();
  }

  async setBrowserState(
    threadId: string,
    state: ProjectThreadRecord['browser'] | undefined,
  ): Promise<void> {
    await this.ready;
    this.requireThread(threadId);
    this.update(threadId, (current) => ({ ...current, browser: state }), { keepTime: true });
    await this.save();
  }

  async move(threadId: string, destination: ThreadMoveDestination): Promise<ThreadMoveResult> {
    await this.ready;
    const projectId = this.sessionProject.projectId;
    if (projectId === undefined) throw new Error2(ErrorCodes.REQUEST_INVALID, NO_PROJECT_MESSAGE);
    const thread = this.requireThread(threadId);
    if (this.placements.has(threadId) || thread.waitReason?.kind === 'worktree') {
      throw new Error2(
        ErrorCodes.REQUEST_INVALID,
        `${thread.title} has no folder yet; it gets one when it starts. Move it after that.`,
      );
    }
    if (this.runtimeOf(threadId).move !== undefined) {
      throw new Error2(ErrorCodes.REQUEST_INVALID, `${thread.title} is already moving; it moves when its present step ends.`);
    }
    const from: ThreadWorkspace = thread.workspace ?? { kind: 'main', path: this.sessionCtx.cwd };
    const leavesMain = from.kind === 'main';
    if (destination.kind === 'main' && leavesMain) {
      throw new Error2(ErrorCodes.REQUEST_INVALID, `${thread.title} works in the main folder already.`);
    }
    if (destination.kind === 'folder' && from.kind !== 'worktree' && sameFolder(from.path, destination.path)) {
      throw new Error2(ErrorCodes.REQUEST_INVALID, `${thread.title} works in ${destination.path} already.`);
    }
    if (destination.kind === 'worktree' && leavesMain && destination.includeUncommitted === undefined) {
      const files = await this.worktrees.uncommittedFiles(projectId, this.sessionCtx.sessionId);
      if (files.length > 0) return { kind: 'uncommitted', files };
    }
    return this.serializeFolderWork(threadId, async () => {
      const placed = await this.placeForMove(threadId, destination);
      if (!this.threadsById.has(threadId)) {
        await this.leaveWorktree(placed.workspace);
        throw new Error2(ErrorCodes.THREAD_NOT_FOUND, `Thread "${threadId}" was deleted`);
      }
      const runtime = this.runtimeOf(threadId);
      runtime.move = { from, to: placed.workspace, notes: placed.notes };
      const loop = this.readyLoopOf(threadId);
      const waits = loop !== undefined && loop.loop.state.turn !== undefined;
      if (!waits) await this.makeMove(threadId);
      return { kind: 'moved', thread: this.requireThread(threadId), from, waits, notes: placed.notes };
    });
  }

  async delete(threadId: string): Promise<void> {
    await this.ready;
    this.requireThread(threadId);
    await this.forget(threadId);
    this.pump();
    await this.save();
  }

  async stopAll(): Promise<void> {
    await this.ready;
    this.open = false;
    this.stoppingAll = true;
    this.owedReports = [];
    this.offline.dispose();
    try {
      const idle: Promise<unknown>[] = [];
      const at = Date.now();
      for (const thread of this.threadsById.values()) {
        const runtime = this.runtimeOf(thread.id);
        const busy = runtime.phase !== 'idle' || ['working', 'queued'].includes(thread.status);
        runtime.epoch += 1;
        runtime.offline = undefined;
        runtime.preparing?.abort(abortError(PROJECT_DELETED));
        clearTimeout(runtime.retryTimer);
        runtime.rest = undefined;
        runtime.continueTurn = undefined;
        runtime.parked = true;
        this.closeGate(thread.id);
        const turnId = this.agentLifecycle.handleOf(thread.id)?.accessor.get(IAgentLoopService).loop.state.turn?.id;
        if (turnId === undefined) runtime.phase = 'idle';
        else runtime.stop = { turnId, by: 'app' };
        if (busy) {
          this.update(thread.id, (current) => ({
            ...current,
            status: 'stopped',
            statusNote: undefined,
            waitReason: undefined,
            turnProgress: undefined,
            turnIntro: undefined,
            lastTurn: { outcome: 'stopped', by: 'app', reason: PROJECT_DELETED, ...turnStepOf(current.turnProgress), at },
          }));
        }
        if (runtime.started !== undefined) idle.push(runtime.started);
        idle.push(this.endAgentWork(thread.id));
      }
      idle.push(this.endAgentWork(MAIN_AGENT_ID));
      await Promise.all(idle);
    } finally {
      this.stoppingAll = false;
    }
    await this.save();
  }

  private cancelCompaction(agentId: string): void {
    this.agentLifecycle.handleOf(agentId)?.accessor.get(IAgentFullCompactionService).cancel();
  }

  private async endAgentWork(agentId: string): Promise<void> {
    this.queues.drop(agentId);
    this.noteQueueChange();
    this.cancelCompaction(agentId);
    const handle = this.agentLifecycle.handleOf(agentId);
    if (handle === undefined) return;
    const service = handle.accessor.get(IAgentLoopService);
    const { loop } = service;
    for (const entry of [...loop.state.inbox.normal, ...loop.state.inbox.notify]) {
      const promptId = entry.attributes?.promptId;
      if (promptId !== undefined) loop.cancel(promptId);
    }
    service.cancel(undefined, abortError(PROJECT_DELETED), { continue: false });
    const tasks = handle.accessor.get(IAgentTaskService);
    await Promise.allSettled(tasks.list(true).map((task) => tasks.stop(task.taskId, PROJECT_DELETED)));
    await loop.waitForIdle();
  }

  ensureLiveAgent(threadId: string): Promise<IAgentScopeHandle> {
    const runtime = this.runtimeOf(threadId);
    runtime.live ??= this.startAgent(threadId).catch((error: unknown) => {
      runtime.live = undefined;
      throw error;
    });
    return runtime.live;
  }

  async updateTurnProgress(threadId: string, items: readonly TurnProgressItem[], intro?: string): Promise<void> {
    await this.ready;
    this.update(threadId, (current) => ({
      ...current,
      turnProgress: items.map((item) => ({ content: item.content, status: item.status })),
      ...(intro === undefined ? {} : { turnIntro: intro }),
    }));
    await this.save();
  }

  async recordWrapUp(
    threadId: string,
    wrapUp: ThreadWrapUp,
    status?: ProjectThreadStatus,
  ): Promise<void> {
    await this.ready;
    const runtime = this.runtimeOf(threadId);
    if (status !== undefined) runtime.explicitStatus = status;
    this.update(threadId, (current) => ({
      ...current,
      wrapUp,
      lastSummary: wrapUp.recap,
      ...(status === undefined ? {} : { status }),
      ...(status === 'done' || status === 'idle' ? { statusNote: undefined } : {}),
    }));
    if (status === 'done' && runtime.phase === 'idle') await this.giveBackFolder(threadId, 'done');
    await this.save();
  }

  async updateStatus(
    threadId: string,
    status: ProjectThreadStatus,
    opts?: { readonly statusNote?: string | null; readonly lastSummary?: string },
  ): Promise<void> {
    await this.ready;
    this.update(threadId, (current) => ({
      ...current,
      status,
      statusNote: nextNote(current.statusNote, opts?.statusNote),
      ...(opts?.lastSummary === undefined ? {} : { lastSummary: opts.lastSummary }),
    }));
    await this.save();
  }

  async showQuestions(threadId: string): Promise<void> {
    await this.ready;
    const thread = this.threadsById.get(threadId);
    if (thread === undefined) return;
    if (this.openQuestion(threadId) !== undefined) {
      if (!this.showOpenQuestion(threadId)) return;
      if (thread.status === 'working') this.pump();
    } else {
      if (thread.status !== 'waiting_on_you') return;
      const { rest } = this.runtimeOf(threadId);
      if (this.runtimeOf(threadId).offline !== undefined) {
        this.showOffline(threadId, undefined);
      } else if (!this.isResting(threadId)) {
        this.update(threadId, (current) => ({ ...current, status: 'working', statusNote: undefined }));
      } else if (!this.restAgain(threadId) && rest !== undefined) {
        const waitReason: ThreadWaitReason | undefined = this.isCompacting(threadId) ? undefined : { kind: 'slot' };
        this.update(threadId, (current) => ({ ...current, status: 'queued', statusNote: undefined, waitReason }));
      }
      this.pump();
    }
    await this.save();
  }

  pendingMessages(targetAgentId?: string): readonly PendingProjectMessage[] {
    return this.queues.messages(targetAgentId);
  }

  async deliver(message: PendingProjectMessage): Promise<DeliveredAs> {
    await this.whenOpen();
    if (this.disposed) throw abortError('Session closed');
    const target = message.to;
    const runtime = target === MAIN_AGENT_ID ? undefined : this.runtimeOf(target);
    if (runtime !== undefined) this.requireThread(target);
    const loop = this.readyLoopOf(target);
    const item = queuedMessage(message);
    if (message.report !== undefined && !this.owedReports.some((report) => report.messageId === message.id)) {
      return 'queue';
    }

    if (message.delivery === 'steer' && loop !== undefined && this.canSteer(target, loop)) {
      this.addToQueue(target, { ...item, steered: true });
      loop.sendNow(projectMessageEntry(message, { steer: true }));
      return 'steer';
    }
    this.addToQueue(target, item);
    this.owedReports = this.owedReports.filter((report) => report.messageId !== message.id);
    if (runtime !== undefined) this.wake(target, item.id, false);
    const wasIdle = runtime === undefined ? loop?.canDispatchImmediately() === true : runtime.phase === 'idle';
    loop?.submit(item.entry);
    this.pump();
    return wasIdle && (runtime === undefined || runtime.phase !== 'idle') ? 'turn' : 'queue';
  }

  async deliverNow(messageId: string): Promise<void> {
    await this.ready;
    const waiting = this.queues.find(messageId).filter(({ item }) => item.message !== undefined);
    if (waiting.length === 0) {
      throw new Error2(ErrorCodes.PROMPT_NOT_FOUND, `message ${messageId} is not waiting`);
    }
    const ready = waiting.flatMap(({ agentId, item }) => {
      const loop = this.readyLoopOf(agentId);
      return loop !== undefined && this.canSteer(agentId, loop) ? [{ agentId, item, loop }] : [];
    });
    if (ready.length === 0) {
      throw new Error2(LoopErrors.codes.TURN_NOT_FOUND, 'The receiver has no running turn');
    }
    for (const { agentId, item, loop } of ready) {
      loop.loop.cancel(item.id);
      this.addToQueue(agentId, { ...item, steered: true });
      loop.sendNow(projectMessageEntry(item.message!, { steer: true }));
    }
  }

  startsByItself(): boolean {
    return [...this.threadsById.values()].some((thread) => {
      const { status, waitReason } = this.behindQuestion(thread);
      return (
        status === 'queued' &&
        (waitReason?.kind !== 'usage_limit' || this.project?.continueAfterLimitReset === true)
      );
    });
  }

  folderSummary(threadId: string): string {
    const thread = this.threadsById.get(threadId);
    if (thread === undefined) return '';
    const notes = this.runtimeOf(threadId).folderNotes ?? [];
    const suffix = notes.length === 0 ? '' : ` ${notes.join(' ')}`;
    const workspace = thread.workspace;
    if (this.placements.get(threadId)?.lazy !== true && this.placements.has(threadId)) {
      return thread.waitReason?.kind === 'worktree'
        ? 'a new folder that is still being prepared'
        : 'not decided yet, chosen when the thread starts';
    }
    if (workspace?.kind === 'worktree') {
      const branch = workspace.branch === undefined ? 'no branch' : workspace.branch;
      const state = workspace.link === 'attached' ? '' : '; folder given back, prepared again when it needs files';
      return `${workspace.path} (worktree on ${branch}, from ${workspace.baseRef} at ${workspace.baseCommit.slice(0, 7)}${state})${suffix}`;
    }
    if (workspace?.kind === 'folder') return `${workspace.path} (a folder outside the project's repository)${suffix}`;
    const others = [...this.threadsById.values()].filter(
      (other) =>
        other.id !== threadId &&
        other.status !== 'done' &&
        ownFolderOf(other.workspace) === undefined &&
        !this.placements.has(other.id),
    );
    const names = sortByAttention(others)
      .toSorted((a, b) => Number(mayBeChangingFiles(b)) - Number(mayBeChangingFiles(a)))
      .slice(0, MAX_FOLDER_NAMES)
      .map((other) => shorten(other.title, MAX_FOLDER_NAME_CHARS))
      .join(', ');
    const more = others.length - MAX_FOLDER_NAMES;
    const shared =
      more > 0
        ? `shared with ${String(others.length)} threads: ${names} and ${String(more)} more`
        : `shared with: ${others.length === 0 ? 'nobody' : names}`;
    return `the main folder, ${shared}${suffix}`;
  }

  private async load(): Promise<void> {
    const file = await readThreadsFile(this.threadsFilePath);
    const copied = file.sessionId !== undefined && file.sessionId !== this.sessionCtx.sessionId;
    // What a copied thread used is counted in the session it was copied from.
    this.coordinatorUsage = copied ? undefined : file.coordinatorUsage;
    this.deletedUsage = copied ? {} : { ...file.deletedUsage };
    this.inherited = new Set(copied ? file.threads.map((thread) => thread.id) : file.inherited);
    for (const stored of file.threads) {
      const workspace = stored.workspace;
      // A thread that was read-only never got a folder of its own; it gets one when it needs files.
      if (file.formerlyReadOnly.includes(stored.id) && workspace?.kind !== 'worktree') {
        this.placements.set(stored.id, { threadId: stored.id, lazy: true });
      }
      this.threadsById.set(stored.id, {
        ...threadAfterQuit(stored, file, copied),
        ...(copied && workspace?.kind === 'worktree' ? { workspace: { ...workspace, link: 'released' } } : {}),
        ...(copied ? { usage: undefined } : {}),
        turnProgress: undefined,
        turnIntro: undefined,
        browser: undefined,
        compactions: stored.compactions?.map((item) => (item.state === 'running' ? { ...item, state: 'failed' } : item)),
      });
    }
    if (copied) return;
    this.activityAt = file.activityAt;
    this.coordinator = { ...file.coordinator, ...this.coordinator };
    for (const placement of file.placements) {
      if (this.threadsById.has(placement.threadId)) this.placements.set(placement.threadId, placement);
    }
    this.owedReports = file.owedReports.filter((report) => this.threadsById.has(report.threadId));
    for (const prompt of file.queuedPrompts) {
      this.queues.add(prompt.agentId, {
        id: prompt.promptId,
        createdAt: prompt.createdAt,
        entry: prompt.prompt as UserMessage,
      });
    }
    for (const message of file.pendingMessages) this.queues.add(message.to, queuedMessage(message));
    for (const [agentId, ids] of Object.entries(file.queueOrder)) this.queues.reorder(agentId, ids);
    for (const thread of this.threadsById.values()) {
      const runtime = this.runtimeOf(thread.id);
      const waiting = this.queues.of(thread.id).length > 0;
      const rest = thread.status === 'interrupted' ? undefined : file.resting[thread.id];
      const woken = rest !== undefined && rest.wokenBy.length > 0;
      if (woken) runtime.rest = rest;
      runtime.parked = isParkedStatus(thread.status) || (!woken && rest?.parked === true);
      if (!woken) runtime.continueTurn = rest?.continueTurn;
      if (thread.status === 'queued' && !waiting) runtime.continueTurn ??= 'retry';
    }
  }

  /** Starts what was left waiting; called once the coordinator is live again. */
  private async openQueues(): Promise<void> {
    try {
      await this.ready;
      await this.sessionProject.ready;
      const projectId = this.sessionProject.projectId;
      if (projectId === undefined || this.open) return;
      await this.agentLifecycle.whenCreateSettled?.(MAIN_AGENT_ID);
      await this.refreshProject();
      if (this.disposed || !this.sessionLocks.tryHold(this.sessionCtx.sessionId)) return;
      if (this.threadsById.size > 0) {
        await this.worktrees.recover(projectId).catch((error: unknown) => {
          this.log.warn('failed to recover project worktrees', { projectId, error: errorText(error) });
        });
      }
      const loop = this.agentLifecycle.handleOf(MAIN_AGENT_ID)?.accessor.get(IAgentLoopService);
      await loop?.ready();
      if (this.disposed || this.closing) return;
      this.open = true;
      this.noteChatPermissionMode();
      if (loop !== undefined) {
        this.noteCoordinatorChoice();
        await this.sessionProject.catchUpWithCoordinatorSetting?.(this.coordinator);
        this.goOnAfterRestart(loop);
        this.replay(MAIN_AGENT_ID, loop);
      }
      for (const thread of this.threadsById.values()) {
        const workspace = thread.workspace;
        if (thread.status === 'done' && workspace?.kind === 'worktree' && workspace.link === 'attached') {
          void this.giveBackFolder(thread.id, 'done');
        }
        this.armUsageLimit(thread.id);
        if (waitsOffline(this.behindQuestion(thread))) this.waitOfflineAtRest(thread.id, true);
      }
      this.leaveWaits();
      await this.noteReleasedWorktrees(projectId);
      this.retryDiskWaits();
      this.pump();
      for (const threadId of this.threadsById.keys()) void this.goOnAfterOpening(threadId);
      if (this.threadsById.size > 0) void this.save();
    } catch (error) {
      this.log.warn('failed to reopen project threads', { error: errorText(error) });
    }
  }

  private async whenOpen(): Promise<void> {
    await this.ready;
    await this.opening;
    if (this.closing || this.disposed) return;
    if (this.sessionProject.projectId === undefined) {
      throw new Error2(ErrorCodes.REQUEST_INVALID, NO_PROJECT_MESSAGE);
    }
    if (this.open) return;
    this.sessionLocks.hold(this.sessionCtx.sessionId);
    await this.refreshProject();
    if (this.project === undefined) throw new Error2(ErrorCodes.REQUEST_INVALID, NO_PROJECT_MESSAGE);
    this.open = true;
  }

  private async refreshProject(): Promise<void> {
    const projectId = this.sessionProject.projectId;
    if (projectId === undefined) {
      this.project = undefined;
      return;
    }
    const listed = JSON.stringify(threadModelsOf(this.project));
    this.project = await this.projectStore.get(projectId).catch(() => this.project);
    if (!this.open || this.disposed) return;
    if (listed !== JSON.stringify(threadModelsOf(this.project))) this.leaveWaits();
    for (const threadId of this.threadsById.keys()) this.armUsageLimit(threadId);
    this.pump();
  }

  private handleAgentCreated({ context, handle, meta }: AgentScopeCreatedEvent): void {
    const agentId = context.agentId;
    const parent = meta?.labels?.['parentAgentId'] ?? meta?.parentAgentId ?? undefined;
    if (parent !== undefined) this.parentAgents.set(agentId, parent);
    if (agentId === MAIN_AGENT_ID) {
      this.closing = false;
      this.followChatPermissionMode(handle);
      this.followCoordinatorModels();
      this.opening = this.openQueues();
    }
    if (this.isProjectAgent(agentId)) this.followQueueOrder(agentId, handle);
    if (agentId === MAIN_AGENT_ID) return;
    if (!this.threadsById.has(agentId)) return;
    handle.accessor.get(IAgentLoopService).addLoopHook({
      id: 'project-thread-needs-project',
      point: 'turn.starting',
      hook: async () => {
        if (this.sessionProject.projectId === undefined) {
          return { type: 'blocked', cause: { by: 'project', reason: 'no_project', message: NO_PROJECT_MESSAGE } };
        }
        await this.followRoleLimits(agentId);
        return undefined;
      },
    });
    this.followModels(agentId, handle);
    if (this.sessionProject.projectId === undefined) return;
    this.closing = false;
    const runtime = this.runtimeOf(agentId);
    runtime.awaitsCompaction = undefined;
    this.followCompactions(agentId, handle.accessor.get(IAgentFullCompactionService));
    if (runtime.phase === 'running') runtime.phase = 'idle';
    this.closeGate(agentId);
    handle.accessor.get(IAgentLoopService).addLoopHook({
      id: 'project-thread-move',
      point: 'step.starting',
      // Before the reminders, so that the one about the new folder comes with this step.
      order: -10,
      hook: async () => {
        if (this.runtimeOf(agentId).move === undefined) return undefined;
        await this.serializeFolderWork(agentId, () => this.makeMove(agentId)).catch(() => undefined);
        return undefined;
      },
    });
    handle.accessor.get(IAgentLoopService).addLoopHook({
      id: 'project-thread-folder',
      point: 'tool.batch-starting',
      hook: async (event, signal) => {
        if (!event.toolCalls.some((call) => FOLDER_TOOLS.has(call.name))) return undefined;
        const message = await this.ensureFolder(agentId, signal).catch(
          (error: unknown) => `This thread's folder could not be prepared: ${errorText(error)}`,
        );
        if (message === undefined) return undefined;
        return {
          blocked: { by: 'project', reason: 'thread_folder_unavailable', message },
          result: { content: [{ type: 'text', text: message }], isError: true },
        };
      },
    });
  }

  private followCoordinatorModels(): void {
    const main = this.sessionProject.projectId === undefined ? undefined : this.agentLifecycle.handleOf(MAIN_AGENT_ID);
    if (main === undefined || main === this.coordinatorHandle) return;
    this.coordinatorHandle = main;
    this.followModels(MAIN_AGENT_ID, main);
  }

  /** Chooses the model before each turn, and goes on with another one in the same turn when it fails. */
  private followModels(agentId: string, handle: IAgentScopeHandle): void {
    const service = handle.accessor.get(IAgentLoopService);
    service.addLoopHook({
      id: 'project-model',
      point: 'turn.starting',
      hook: async ({ trigger }) => {
        if (this.sessionProject.projectId === undefined || this.isClosing(agentId)) return undefined;
        // A message that comes while the chat is opened must not miss a change of the project's setting.
        if (agentId === MAIN_AGENT_ID) await this.opening;
        const isNewTurn = trigger !== 'continue' && this.runtimeOf(agentId).carried === undefined;
        const changed = await this.chooseModelForTurn(agentId, isNewTurn);
        if (changed || agentId === MAIN_AGENT_ID) service.loop.applyRequesterToTurn();
        return undefined;
      },
    });
    service.addLoopHook({
      id: 'project-model:recovery',
      point: 'step.stopping',
      hook: (event, signal) => this.recoverStep(agentId, service, event, signal),
    });
  }

  private followQueueOrder(agentId: string, handle: IAgentScopeHandle): void {
    const { loop } = handle.accessor.get(IAgentLoopService);
    loop.onDidChangeQueue(() => {
      if (this.isClosing(agentId)) return;
      const { normal, notify } = loop.state.inbox;
      const ids = [...notify, ...normal].flatMap((entry) => entry.attributes?.promptId ?? []);
      if (this.queues.reorder(agentId, ids)) this.noteQueueChange();
    });
  }

  private handleLoopEvent(agentId: string, event: LoopEmitted): void {
    if (!this.isProjectAgent(agentId) || this.isClosing(agentId)) return;
    const mayComeFromClosing =
      event.type === 'prompt.canceled' || (event.type === 'turn.ended' && event.outcome.type === 'aborted');
    if (mayComeFromClosing && this.isLoopClosing(agentId)) return;
    if (event.type === 'llm.delta.part') this.noteReached(agentId);
    if (event.type === 'llm.ended' && event.outcome.type === 'done') {
      this.forgetFailedModels(agentId);
      void this.retryOfflineSoon(agentId);
    }
    if (event.type === 'prompt.submitted' || event.type === 'prompt.notified') {
      this.trackPrompt(agentId, event.message);
      this.noteWork(agentId, event.message);
    } else if (event.type === 'prompt.canceled' && event.canceled) {
      this.removeFromQueue(agentId, [event.promptId]);
      if (event.startingTurnId !== undefined) this.afterRetractedTurn(agentId, event.startingTurnId);
      else if (agentId !== MAIN_AGENT_ID && this.isResting(agentId) && this.restAgain(agentId)) {
        queueMicrotask(() => this.pump());
      }
    } else if (event.type === 'message.appended' && event.promptId !== undefined) {
      this.removeFromQueue(agentId, [event.promptId]);
    } else if (event.type === 'turn.started') {
      this.noteActivity();
      this.removeFromQueue(agentId, event.promptIds);
      if (agentId !== MAIN_AGENT_ID) this.handleTurnStarted(agentId, event.turnId, event.promptOnly === true);
    } else if (event.type === 'turn.ended') {
      this.noteActivity();
      this.offline.leave(agentId);
      if (agentId === MAIN_AGENT_ID) this.handleCoordinatorTurnEnded(event.turnId, event.outcome);
      else this.handleTurnEnded(agentId, event.turnId, event.outcome);
    }
  }

  private handleCoordinatorTurnEnded(turnId: number, outcome: TurnOutcome): void {
    this.addUsage(MAIN_AGENT_ID, { input: 0, output: 0, cacheRead: 0, cacheCreation: 0, turns: 1 });
    this.endCoordinatorWait();
    if (outcome.type === 'done' && !isHandedOver(outcome)) this.noteModelWorks(MAIN_AGENT_ID);
    const failure =
      outcome.type === 'failed' && this.runtimeOf(MAIN_AGENT_ID).gaveUpTurn !== turnId
        ? this.noteModelFailure(MAIN_AGENT_ID, outcome.error)
        : undefined;
    if (failure === undefined) this.forgetFailedModels(MAIN_AGENT_ID);
    else void this.goOnWithNextCoordinatorModel(failure, outcome.type === 'failed' ? outcome.error : undefined);
    void this.save();
    const loop = this.agentLifecycle.handleOf(MAIN_AGENT_ID)?.accessor.get(IAgentLoopService);
    if (loop !== undefined && loop.loop.state.held && loop.loop.state.inbox.normal.length > 0) loop.loop.start();
  }

  private handleTurnStarted(threadId: string, turnId: number, promptOnly: boolean): void {
    const runtime = this.runtimeOf(threadId);
    runtime.phase = 'running';
    runtime.turnId = turnId;
    runtime.promptOnly = promptOnly;
    this.closeGate(threadId);
    if (promptOnly) return;
    const { carried } = runtime;
    runtime.carried = undefined;
    if (carried === undefined) runtime.turnStartedAt = Date.now();
    runtime.reportedBefore = carried?.reported === true;
    runtime.explicitStatus = carried?.explicitStatus;
    runtime.continueTurn = undefined;
    if (runtime.stop?.turnId === turnId) return;
    runtime.rest = undefined;
    runtime.stop = undefined;
    runtime.parked = false;
    clearTimeout(runtime.retryTimer);
    this.update(threadId, (current) => ({
      ...current,
      status: 'working',
      statusNote: undefined,
      waitReason: undefined,
      ...(carried === undefined ? { turnProgress: undefined, turnIntro: undefined, wrapUp: undefined } : {}),
    }));
    if (carried === undefined) this.mainFolderWatch.turnStarted(this.requireThread(threadId));
    this.updateGates();
    void this.save();
  }

  private handleTurnEnded(threadId: string, turnId: number, outcome: TurnOutcome): void {
    const runtime = this.runtimeOf(threadId);
    const loop = this.agentLifecycle.handleOf(threadId)?.accessor.get(IAgentLoopService);
    const inbox = loop?.loop.state.inbox;
    for (const message of [...(inbox?.notify ?? []), ...(inbox?.normal ?? [])]) this.trackPrompt(threadId, message);
    const promptOnly = runtime.promptOnly === true;
    const stop = runtime.stop?.turnId === turnId ? runtime.stop : undefined;
    runtime.phase = 'idle';
    runtime.turnId = undefined;
    runtime.promptOnly = undefined;
    runtime.stop = undefined;
    if (runtime.move !== undefined) void this.serializeFolderWork(threadId, () => this.makeMove(threadId)).catch(() => undefined);

    const steered = isHandedOver(outcome);
    if (promptOnly || (steered && stop === undefined)) {
      const waiting = loop !== undefined && (this.hasInboxWork(loop) || loop.loop.state.completionPending);
      if (waiting && runtime.parked !== true) {
        runtime.phase = 'starting';
        const { epoch } = runtime;
        // The loop schedules nothing while it still delivers this event.
        queueMicrotask(() => {
          if (runtime.epoch !== epoch || this.isClosing(threadId)) return;
          this.openGate(threadId);
          if (loop.loop.state.held) loop.loop.start();
        });
        return;
      }
      if (promptOnly) {
        this.pump();
        return;
      }
    }

    const failure =
      outcome.type === 'failed' && stop === undefined && runtime.gaveUpTurn !== turnId
        ? this.noteModelFailure(threadId, outcome.error)
        : undefined;
    const mayGoOn =
      this.requireThread(threadId).roleModel !== null || (outcome.type === 'failed' && isConnectionFailure(outcome.error));
    if (failure !== undefined && mayGoOn) {
      runtime.phase = 'starting';
      runtime.started = this.goOnWithNextModel(threadId, turnId, outcome, failure);
      return;
    }
    this.concludeTurn(threadId, turnId, outcome, stop);
  }

  private concludeTurn(threadId: string, turnId: number, outcome: TurnOutcome, stop: StopRequest | undefined): void {
    this.addUsage(threadId, { input: 0, output: 0, cacheRead: 0, cacheCreation: 0, turns: 1 });
    this.noteContext(threadId);
    const turn = this.settleTurn(threadId, turnId, outcome, stop);
    this.forgetFailedModels(threadId);
    this.oweTurnReport(threadId, turnId, turn, stop);
    this.pump();
    void this.save();
    void this.finishTurn(threadId, turn);
  }

  /** What is known about the model of a thread or of the coordinator. */
  private modelUseOf(agentId: string): ModelUse {
    if (agentId !== MAIN_AGENT_ID) return this.requireThread(agentId);
    this.noteCoordinatorChoice();
    return this.coordinator;
  }

  private updateModelUse(agentId: string, change: (current: ModelUse) => ModelUse): void {
    if (agentId !== MAIN_AGENT_ID) {
      this.update(agentId, (current) => ({ ...current, ...change(current) }), { keepTime: true });
      return;
    }
    this.coordinator = { ...this.coordinator, ...change(this.coordinator) };
    this.announceProjectAfterSave('threads');
  }

  /** The user picks the model of the project chat as in any chat; that shows only in what its loop uses. */
  private noteCoordinatorChoice(): void {
    const { modelAlias: model, thinkingLevel: thinking } = this.readyLoopOf(MAIN_AGENT_ID)?.data() ?? {};
    const known = this.coordinator;
    if (model === undefined || (known.model === model && known.thinking === thinking)) return;
    if (known.model === undefined) {
      this.coordinator = { ...known, model, thinking };
    } else if (known.model === model) {
      this.coordinator = { ...known, thinking, requestedThinking: thinking };
    } else {
      this.coordinator = { ...known, model, thinking, roleModel: null, requestedThinking: undefined, modelPauses: undefined };
    }
    void this.save();
  }

  private noteFollowedSetting({ setting, applied }: FollowedCoordinatorSetting): void {
    this.coordinator = { ...this.coordinator, setting };
    if (applied === undefined) {
      void this.save();
      return;
    }
    const { entry, model, thinking } = applied;
    this.updateModelUse(MAIN_AGENT_ID, (current) => ({
      ...current,
      model,
      thinking,
      roleModel: entry,
      requestedThinking: undefined,
      modelPauses: undefined,
    }));
  }

  /** Also remembers until when the model is out of quota, and how long to stay away from it. */
  private noteModelFailure(agentId: string, error: unknown): ModelFailure | undefined {
    const failure = readModelFailure(error);
    const { model } = this.modelUseOf(agentId);
    if (failure === undefined || model === undefined) return failure;
    const limit = readUsageLimit(error);
    const now = Date.now();
    this.updateModelUse(agentId, (current) => {
      const pause = current.modelPauses?.[model];
      const hits = agentId === MAIN_AGENT_ID ? (pause?.failures ?? 0) : this.runtimeOf(agentId).limitHits;
      const noted = limit && newModelLimit(limit.retryAfterMs, hits + 1, now);
      return {
        ...current,
        ...(noted === undefined ? {} : { modelLimits: { ...current.modelLimits, [model]: noted } }),
        modelPauses: { ...current.modelPauses, [model]: newModelPause(pause, noted, now) },
      };
    });
    return failure;
  }

  /** The model finished a turn, so its limit is over for every agent. */
  private noteModelWorks(agentId: string): void {
    const { model } = this.modelUseOf(agentId);
    if (model === undefined) return;
    for (const id of [MAIN_AGENT_ID, ...this.threadsById.keys()]) {
      const { modelLimits, modelPauses } = id === MAIN_AGENT_ID ? this.coordinator : this.requireThread(id);
      const paused = id === agentId && modelPauses?.[model] !== undefined;
      if (modelLimits?.[model] === undefined && !paused) continue;
      this.updateModelUse(id, (current) => ({
        ...current,
        modelLimits: withoutModel(current.modelLimits, model),
        ...(paused ? { modelPauses: withoutModel(current.modelPauses, model) } : {}),
      }));
    }
  }

  /** Once a model has answered, or the turn is over, every model may be tried again. */
  private forgetFailedModels(agentId: string): void {
    const runtime = this.runtimeOf(agentId);
    runtime.triedModels.clear();
    runtime.unreached = undefined;
  }

  /**
   * A model failed in the middle of a turn: the turn goes on with the next one, or waits when none can be reached.
   * The model that is used then is the one of the turn from its next step on.
   */
  private async recoverStep(
    agentId: string,
    service: IAgentLoopService,
    { turnId, draft }: StepStoppingEvent,
    signal: AbortSignal,
  ): Promise<StepStoppingVerdict | undefined> {
    if (draft.type !== 'failed' || signal.aborted || this.sessionProject.projectId === undefined) return undefined;
    if (this.isClosing(agentId) || (agentId !== MAIN_AGENT_ID && !this.threadsById.has(agentId))) return undefined;
    try {
      const failure = this.noteModelFailure(agentId, draft.error);
      if (failure === undefined) return undefined;
      const { model } = this.modelUseOf(agentId);
      const isOver = (): boolean =>
        signal.aborted || this.isClosing(agentId) || this.modelUseOf(agentId).model !== model;
      await this.noteConnection(agentId, draft.error);
      if (model !== undefined) this.runtimeOf(agentId).triedModels.add(model);
      const next = await this.nextModelOf(agentId, this.runtimeOf(agentId).triedModels);
      if (isOver()) return undefined;
      if (next !== undefined) {
        await this.useRoleModel(agentId, next, failure, () => signal.aborted || this.isClosing(agentId));
      } else if (isConnectionFailure(draft.error)) {
        await this.waitForConnection(agentId, signal);
      } else {
        this.runtimeOf(agentId).gaveUpTurn = turnId;
        return undefined;
      }
    } catch (error) {
      this.log.warn('could not go on after a model had failed', { agentId, error: errorText(error) });
      return undefined;
    }
    if (signal.aborted || this.isClosing(agentId)) return undefined;
    service.loop.applyRequesterToTurn();
    return { type: 'continue', cause: { by: 'project', reason: 'model_failed' } };
  }

  /** Remembers which providers cannot be reached, so that another model of theirs is not tried either. */
  private async noteConnection(agentId: string, error: unknown): Promise<void> {
    const runtime = this.runtimeOf(agentId);
    if (!isConnectionFailure(error)) {
      this.noteReached(agentId);
      runtime.unreached = undefined;
      return;
    }
    const { modelPauses, ...before } = this.modelUseOf(agentId);
    const { model } = before;
    runtime.unreached ??= { providers: new Set(), before: { ...before, modelPauses: withoutModel(modelPauses, model) } };
    const { providers } = runtime.unreached;
    const models = await this.providerCatalog.listModels().catch(() => []);
    const provider = models.find((item) => item.model === model)?.provider;
    if (provider !== undefined) providers.add(provider);
    runtime.lostConnection ??= { error, providers: new Set() };
    runtime.lostConnection.error = error;
    if (provider !== undefined) runtime.lostConnection.providers.add(provider);
  }

  /** Waits for a connection; the first wait since a model last answered leaves its reason in the log. */
  private waitOffline(agentId: string, agent: OfflineAgent, opts?: { readonly soon: boolean }): void {
    const runtime = this.runtimeOf(agentId);
    runtime.lostConnection ??= { error: undefined, providers: new Set() };
    if (runtime.lostConnection.since === undefined) {
      runtime.lostConnection.since = Date.now();
      this.log.warn('a project agent waits for a connection', {
        agentId,
        ...(opts?.soon === true ? { afterRestart: true } : {}),
        ...describeConnectionFailure(runtime.lostConnection.error),
      });
    }
    this.offline.wait(agentId, agent, opts);
  }

  private noteReached(agentId: string): void {
    this.offline.reached(agentId);
    const runtime = this.runtimes.get(agentId);
    const since = runtime?.lostConnection?.since;
    if (runtime === undefined || runtime.lostConnection === undefined) return;
    runtime.lostConnection = undefined;
    if (since !== undefined) {
      this.log.info('a project agent goes on after waiting for a connection', { agentId, waitedMs: Date.now() - since });
    }
  }

  /** Another agent reached a provider that the waiting ones could not: the next of them tries now. */
  private async retryOfflineSoon(agentId: string): Promise<void> {
    const waiting = [...this.runtimes.entries()]
      .filter(([id, runtime]) => id !== agentId && runtime.lostConnection?.since !== undefined)
      .map(([, runtime]) => runtime);
    if (waiting.length === 0) return;
    const { model } = this.modelUseOf(agentId);
    const models = await this.providerCatalog.listModels().catch(() => []);
    const provider = models.find((item) => item.model === model)?.provider;
    if (provider === undefined) return;
    if (waiting.some((runtime) => runtime.lostConnection?.providers.has(provider) === true)) this.offline.retrySoon();
  }

  /** The turn stays open meanwhile, so nothing is reported as failed; a waiting thread gives up its place. */
  private async waitForConnection(agentId: string, signal: AbortSignal): Promise<void> {
    const runtime = this.runtimeOf(agentId);
    await this.goBackAfterUnreached(agentId);
    if (signal.aborted) return;
    await new Promise<void>((resolve) => {
      const aborted = onAbort(signal, () => {
        this.offline.leave(agentId);
        runtime.offline = undefined;
        runtime.lostConnection = undefined;
        resolve();
      });
      const resume = (): void => {
        aborted[Symbol.dispose]();
        resolve();
      };
      if (agentId === MAIN_AGENT_ID) {
        this.waitOffline(agentId, {
          show: (retryAt) => this.showOffline(agentId, retryAt),
          goOn: () => {
            this.endCoordinatorWait();
            resume();
          },
        });
        return;
      }
      const place = { ready: false, resume };
      runtime.offline = place;
      this.waitOffline(agentId, {
        show: (retryAt) => this.showOffline(agentId, retryAt),
        goOn: () => {
          place.ready = true;
          this.showWaitForPlace(agentId);
          this.pump();
          void this.save();
        },
      });
      this.pump();
    });
  }

  /** Back to the model that was used before the connection was lost; then every model may be tried again. */
  private async goBackAfterUnreached(agentId: string): Promise<void> {
    const before = this.runtimeOf(agentId).unreached?.before;
    this.forgetFailedModels(agentId);
    if (before === undefined) return;
    const loop = this.readyLoopOf(agentId);
    const { model, thinking, roleModel, modelSwitches, modelPauses } = before;
    if (loop !== undefined && model !== undefined && loop.data().modelAlias !== model) {
      await loop.setModel(model);
      if (thinking !== undefined) loop.setThinking(thinking);
    }
    this.updateModelUse(agentId, (current) => ({ ...current, model, thinking, roleModel, modelSwitches, modelPauses }));
    if (agentId !== MAIN_AGENT_ID) this.noteContext(agentId);
  }

  private showOffline(agentId: string, retryAt: number | undefined): void {
    if (this.closing || this.disposed) return;
    const waitReason: ThreadWaitReason = { kind: 'offline', ...(retryAt === undefined ? {} : { retryAt }) };
    if (agentId === MAIN_AGENT_ID) {
      this.coordinator = { ...this.coordinator, waitReason };
      this.announceProjectAfterSave('threads');
      return;
    }
    this.update(agentId, (current) => ({ ...current, status: 'queued', statusNote: undefined, waitReason }), { keepTime: true });
    this.showOpenQuestion(agentId);
  }

  private endCoordinatorWait(): void {
    if (this.coordinator.waitReason === undefined) return;
    this.coordinator = { ...this.coordinator, waitReason: undefined };
    this.announceProjectAfterSave('threads');
  }

  /** The app was closed while the turn of the coordinator waited for a connection. */
  private goOnAfterRestart(loop: IAgentLoopService): void {
    if (this.coordinator.waitReason === undefined) return;
    this.endCoordinatorWait();
    if (loop.loop.state.turn !== undefined || loop.history().length === 0) return;
    try {
      loop.continueTurn();
    } catch (error) {
      this.log.warn('could not go on with the turn of the coordinator', { error: errorText(error) });
    }
  }

  /** The same for a thread, or its turn failed outside of a step: it goes on with a new turn of the loop. */
  private waitOfflineAtRest(threadId: string, soon: boolean): void {
    this.waitOffline(
      threadId,
      {
        show: (retryAt) => this.showOffline(threadId, retryAt),
        goOn: () => {
          this.goOn(threadId, 'retry');
          this.pump();
          void this.save();
        },
      },
      { soon },
    );
  }

  /** Its turn failed outside of a step, for example while the conversation was compacted. */
  private async goOnWithNextCoordinatorModel(failure: ModelFailure, error: unknown): Promise<void> {
    const { triedModels } = this.runtimeOf(MAIN_AGENT_ID);
    const { model } = this.modelUseOf(MAIN_AGENT_ID);
    if (model !== undefined) triedModels.add(model);
    const isOver = (): boolean => this.isClosing(MAIN_AGENT_ID) || this.sessionProject.projectId === undefined;
    try {
      await this.noteConnection(MAIN_AGENT_ID, error);
      const next = await this.nextModelOf(MAIN_AGENT_ID, triedModels);
      const loop = this.readyLoopOf(MAIN_AGENT_ID);
      if (loop === undefined || isOver() || this.modelUseOf(MAIN_AGENT_ID).model !== model) {
        this.forgetFailedModels(MAIN_AGENT_ID);
        return;
      }
      const goOn = (): void => {
        this.endCoordinatorWait();
        if (!isOver() && loop.canDispatchImmediately()) loop.continueTurn();
      };
      if (next !== undefined) {
        await this.useRoleModel(MAIN_AGENT_ID, next, failure, isOver);
        goOn();
        return;
      }
      await this.goBackAfterUnreached(MAIN_AGENT_ID);
      if (!isConnectionFailure(error) || isOver() || !loop.canDispatchImmediately()) return;
      this.waitOffline(MAIN_AGENT_ID, { show: (retryAt) => this.showOffline(MAIN_AGENT_ID, retryAt), goOn });
    } catch (caught) {
      this.log.warn('could not go on with the next model of the coordinator', { error: errorText(caught) });
    }
  }

  /**
   * The model of a turn failed: the next one of the role goes on with the same conversation, and the thread keeps its
   * place meanwhile. Without a next one, or when the thread was stopped or changed by hand, the turn is over.
   */
  private async goOnWithNextModel(
    threadId: string,
    turnId: number,
    outcome: TurnOutcome,
    failure: ModelFailure,
  ): Promise<void> {
    const runtime = this.runtimeOf(threadId);
    const { epoch } = runtime;
    const { model } = this.requireThread(threadId);
    if (model !== undefined) runtime.triedModels.add(model);
    const isOver = (): boolean =>
      this.closing || this.disposed || runtime.epoch !== epoch || this.runtimes.get(threadId) !== runtime;
    let goesOn = false;
    let waits = false;
    try {
      const error = outcome.type === 'failed' ? outcome.error : undefined;
      await this.noteConnection(threadId, error);
      const next = await this.nextModelOf(threadId, runtime.triedModels);
      await this.agentLifecycle.handleOf(threadId)?.accessor.get(IAgentLoopService).loop.waitForIdle();
      if (next !== undefined && !isOver() && this.requireThread(threadId).model === model) {
        await this.useRoleModel(threadId, next, failure, isOver);
        goesOn = true;
      } else if (next === undefined && !isOver() && isConnectionFailure(error)) {
        await this.goBackAfterUnreached(threadId);
        waits = true;
      }
    } catch (error) {
      this.log.warn('could not go on with the next model of the role', { threadId, error: errorText(error) });
    }
    const messaging = this.messagingRef.current;
    if (isOver()) {
      messaging?.clearTurnTracking(threadId, turnId);
      if (!this.closing && !this.disposed && this.threadsById.has(threadId) && runtime.phase === 'idle') {
        void this.noteMainFolderChanges(threadId);
      }
      return;
    }
    if (!goesOn && !waits) {
      runtime.phase = 'idle';
      this.concludeTurn(threadId, turnId, outcome, undefined);
      return;
    }
    runtime.carried = {
      reported: runtime.reportedBefore === true || messaging?.hasSentToCoordinatorInTurn(threadId, turnId) === true,
      explicitStatus: runtime.explicitStatus,
    };
    messaging?.clearTurnTracking(threadId, turnId);
    if (waits) {
      runtime.phase = 'idle';
      this.waitOfflineAtRest(threadId, false);
      this.pump();
      return;
    }
    runtime.continueTurn = 'retry';
    this.startThread(threadId);
  }

  private async roleModelsOf(thread: ProjectThreadRecord): Promise<readonly ProjectRoleModel[]> {
    const { projectId } = this.sessionProject;
    if (projectId === undefined || thread.role === undefined) return [];
    const role = await this.projectStore.requireReadableRole(projectId, thread.role).catch(() => undefined);
    return role?.models ?? [];
  }

  /** The list that an agent follows; a role without models has that of the project. */
  private async modelEntriesOf(
    agentId: string,
    ofRole?: readonly ProjectRoleModel[],
  ): Promise<readonly ProjectRoleModel[]> {
    if (agentId === MAIN_AGENT_ID) return this.project?.coordinatorModels ?? [];
    const own = ofRole ?? (await this.roleModelsOf(this.requireThread(agentId)));
    return own.length > 0 ? own : threadModelsOf(this.project);
  }

  private async nextModelOf(agentId: string, tried: ReadonlySet<string>): Promise<UsableRoleModel | undefined> {
    const entries = await this.modelEntriesOf(agentId);
    const usable = await this.usableModels(entries);
    if (agentId !== MAIN_AGENT_ID && !this.threadsById.has(agentId)) return undefined;
    const use = this.modelUseOf(agentId);
    const unreached = this.runtimeOf(agentId).unreached?.providers;
    const reachable = usable.filter(({ item }) => unreached?.has(item.provider) !== true);
    return followsRoleList(use, entries) ? nextRoleModel(entries, reachable, use, tried) : undefined;
  }

  /** Switches the model the way a user does it in a chat, so that the next one gets the conversation in its own form. */
  private async useRoleModel(
    agentId: string,
    next: UsableRoleModel,
    reason: ThreadModelSwitch['reason'],
    isOver: () => boolean,
  ): Promise<void> {
    const before = this.modelUseOf(agentId);
    const { thinking } = thinkingWithin(next, before.requestedThinking);
    const to = next.item.model;
    const loop = this.readyLoopOf(agentId);
    if (loop !== undefined) {
      await loop.setModel(to);
      if (isOver()) return;
      if (thinking !== undefined) loop.setThinking(thinking);
    }
    this.updateModelUse(agentId, (current) => ({
      ...current,
      model: to,
      thinking: agentId === MAIN_AGENT_ID ? loop?.data().thinkingLevel : thinking,
      roleModel: next.entry.model,
      modelSwitches: withModelSwitch(current, to, reason),
    }));
    if (agentId !== MAIN_AGENT_ID) this.noteContext(agentId);
  }

  /** Returns whether the model changed. */
  private async chooseModelForTurn(agentId: string, isNewTurn: boolean): Promise<boolean> {
    const { epoch } = this.runtimeOf(agentId);
    if (await this.leaveUnusableModel(agentId, epoch)) return true;
    return isNewTurn && (await this.returnToEarlierModel(agentId, epoch));
  }

  /** Before a turn: a model that was removed, signed out or is known to be out of quota is not even tried. */
  private async leaveUnusableModel(agentId: string, epoch: number): Promise<boolean> {
    const isOver = (): boolean => this.runtimeOf(agentId).epoch !== epoch || this.closing || this.disposed;
    try {
      const { model, roleModel, modelLimits } = this.modelUseOf(agentId);
      if (model === undefined || roleModel === null) return false;
      const isThere = (await usableRoleModels(this.providerCatalog, [{ model }])).length > 0;
      if (isThere && !isOutOfQuota(modelLimits, model)) return false;
      const next = await this.nextModelOf(agentId, new Set());
      if (next === undefined || isOver()) return false;
      await this.useRoleModel(agentId, next, isThere ? 'quota' : 'unavailable', isOver);
      return true;
    } catch (error) {
      this.log.warn('could not check the model of a project agent', { agentId, error: errorText(error) });
      return false;
    }
  }

  /** Between two turns an agent goes back to the first model of its list that can be used again. */
  private async returnToEarlierModel(agentId: string, epoch: number): Promise<boolean> {
    const isOver = (): boolean => this.runtimeOf(agentId).epoch !== epoch || this.closing || this.disposed;
    try {
      const { roleModel, modelPauses, modelSwitches } = this.modelUseOf(agentId);
      if (roleModel === null || (modelPauses === undefined && modelSwitches === undefined)) return false;
      const entries = await this.modelEntriesOf(agentId);
      const usable = await this.usableModels(entries);
      if (isOver()) return false;
      const earlier = restoredModel(entries, usable, this.modelUseOf(agentId));
      if (earlier === undefined) return false;
      await this.useRoleModel(agentId, earlier, 'restored', isOver);
      return true;
    } catch (error) {
      this.log.warn('could not go back to an earlier model', { agentId, error: errorText(error) });
      return false;
    }
  }

  /** A thread need not wait for a usage limit when its role has another model by now. */
  private leaveWaits(): void {
    if (!this.open || this.closing || this.disposed) return;
    for (const threadId of this.threadsById.keys()) void this.leaveWait(threadId);
  }

  private async leaveWait(threadId: string): Promise<void> {
    const runtime = this.runtimeOf(threadId);
    const { epoch } = runtime;
    const isOver = (): boolean =>
      this.closing || this.disposed || this.deleting.has(threadId) || runtime.epoch !== epoch;
    const waits = (): boolean => {
      const thread = this.threadsById.get(threadId);
      if (thread === undefined || isOver() || runtime.phase !== 'idle') return false;
      return waitsForUsageLimit(this.behindQuestion(thread));
    };
    if (runtime.leavingWait === true || !waits()) return;
    runtime.leavingWait = true;
    try {
      const { model, failedModels = [] } = this.requireThread(threadId);
      const next = await this.nextModelOf(threadId, new Set(failedModels));
      if (next === undefined || !waits() || this.requireThread(threadId).model !== model) return;
      await this.useRoleModel(threadId, next, 'quota', isOver);
      if (!waits()) return;
      this.goOn(threadId, 'retry');
      this.pump();
      await this.save();
    } catch (error) {
      this.log.warn('could not leave the wait for a usage limit', { threadId, error: errorText(error) });
    } finally {
      runtime.leavingWait = undefined;
    }
  }

  /** Reads the role again for each turn, so that a change of it applies from the next turn on. */
  private async followRoleLimits(threadId: string): Promise<void> {
    const runtime = this.runtimeOf(threadId);
    if (runtime.carried !== undefined && runtime.roleLimits !== undefined) return;
    const before = this.threadsById.get(threadId);
    const changedNothing = before !== undefined && changesNothing(before);
    runtime.roleLimits = this.readRoleLimits(threadId);
    const { access } = await runtime.roleLimits;
    if (!changedNothing || access === NO_ACCESS || allowsNoChanges(access) || !this.threadsById.has(threadId)) return;
    this.askForFolderAgain(threadId);
  }

  /** A thread that may change files now may need a worktree, which it did not get while its role allowed no changes. */
  private askForFolderAgain(threadId: string): void {
    if (this.placements.has(threadId) || ownFolderOf(this.requireThread(threadId).workspace) !== undefined) return;
    this.placements.set(threadId, { threadId, lazy: true });
  }

  private async readRoleLimits(threadId: string): Promise<RoleLimits> {
    const { projectId } = this.sessionProject;
    const { role: roleId, roleLimits } = this.requireThread(threadId);
    if (projectId === undefined || roleId === undefined) return {};
    try {
      const role = await this.projectStore.requireReadableRole(projectId, roleId);
      if (role === undefined) return roleLimits ?? {};
      if (!hasRoleFields(role.raw) && roleLimits !== undefined) {
        throw new Error2(ErrorCodes.REQUEST_INVALID, 'The file of this sub-session template lost the part that says what it allows');
      }
      const limits = limitsOfRole(role);
      if (JSON.stringify(limits) !== JSON.stringify(roleLimits)) {
        this.update(threadId, (current) => ({ ...current, roleLimits: limits }), { keepTime: true });
        const loop = this.readyLoopOf(threadId);
        if (loop !== undefined && limits?.disallowedTools?.join() !== roleLimits?.disallowedTools?.join()) {
          this.hideDisallowedTools(threadId, loop);
        }
      }
      return limits ?? {};
    } catch (error) {
      this.log.warn('the role of a thread cannot be read', { threadId, roleId, error: errorText(error) });
      return { access: NO_ACCESS };
    }
  }

  /** The thread does not see these tools at all; the guard refuses them to its helpers. */
  private hideDisallowedTools(threadId: string, loop: IAgentLoopService): void {
    const { roleLimits, disallowedTools } = this.requireThread(threadId);
    const hidden = mergeStringLists(roleLimits?.disallowedTools, disallowedTools) ?? [];
    if (hidden.length > 0 || (loop.data().disallowedTools?.length ?? 0) > 0) loop.update({ disallowedTools: [...hidden] });
  }

  private noteActivity(): void {
    this.activityAt = Date.now();
    this.scheduleAnnounce();
    void this.save();
  }

  /** Applies the status rules of a finished turn (contracts 1.3) and returns what is recorded about it. */
  private settleTurn(
    threadId: string,
    turnId: number,
    outcome: TurnOutcome,
    stop: StopRequest | undefined,
  ): ThreadTurnEnd {
    const runtime = this.runtimeOf(threadId);
    const thread = this.requireThread(threadId);
    const steps = { ...turnStepOf(thread.turnProgress), turnNumber: turnId };
    const at = Date.now();
    if (stop !== undefined) {
      const turn = thread.lastTurn ?? { outcome: 'stopped', by: stop.by, turnNumber: turnId, at };
      this.update(threadId, (current) => ({ ...current, turnProgress: undefined, turnIntro: undefined }));
      return turn;
    }

    let status: ProjectThreadStatus;
    let waitReason: ThreadWaitReason | undefined;
    let turn: ThreadTurnEnd;
    if (outcome.type === 'done') {
      status = runtime.explicitStatus ?? 'idle';
      turn = { outcome: 'completed', turnNumber: turnId, at };
      runtime.limitHits = 0;
      this.noteModelWorks(threadId);
    } else if (outcome.type === 'failed') {
      turn = { outcome: 'failed', reason: errorText(outcome.error ?? 'Unknown error'), ...steps, at };
      const limit = readUsageLimit(outcome.error);
      const waitsForOther = readModelFailure(outcome.error) !== undefined && firstOtherReset(thread, at, false) !== undefined;
      status = limit === undefined && !waitsForOther ? 'failed' : 'queued';
      if (status === 'queued') {
        runtime.limitHits += 1;
        runtime.continueTurn = 'retry';
        const wait =
          limit?.retryAfterMs === undefined
            ? limit && this.backoffWhenContinuing(runtime)
            : Math.max(limit.retryAfterMs, usageLimitFloorMs(runtime.limitHits));
        const other = firstOtherReset(thread, at, this.project?.continueAfterLimitReset !== true);
        const resets = [wait === undefined ? undefined : at + wait, other].filter((time) => time !== undefined);
        waitReason = { kind: 'usage_limit', ...(resets.length === 0 ? {} : { resumeAt: Math.min(...resets) }) };
      }
    } else if (outcome.type === 'aborted') {
      const byUser = isUserCancellation(outcome.reason);
      status = 'stopped';
      turn = {
        outcome: 'stopped',
        by: byUser ? 'user' : 'app',
        ...(byUser || outcome.reason === undefined ? {} : { reason: errorText(outcome.reason) }),
        ...steps,
        at,
      };
    } else {
      status = 'waiting_on_you';
      turn = { outcome: 'blocked', reason: outcome.cause.message ?? outcome.cause.reason, ...steps, at };
    }
    this.update(threadId, (current) => ({
      ...current,
      status,
      waitReason,
      failedModels: waitReason === undefined || runtime.triedModels.size === 0 ? undefined : [...runtime.triedModels],
      lastTurn: turn,
      turnProgress: undefined,
      turnIntro: undefined,
    }));
    if (status === 'done') runtime.parked = this.queues.of(threadId).length === 0;
    if (waitReason !== undefined) this.armUsageLimit(threadId);
    if (outcome.type !== 'failed' && outcome.type !== 'aborted') this.showOpenQuestion(threadId);
    return turn;
  }

  /** Decides at once whether the coordinator hears of this turn, so that the answer is stored with the status. */
  private oweTurnReport(
    threadId: string,
    turnId: number,
    turn: ThreadTurnEnd,
    stop: StopRequest | undefined,
  ): void {
    const messaging = this.messagingRef.current;
    const alreadyReported =
      messaging?.hasSentToCoordinatorInTurn(threadId, turnId) === true || this.runtimeOf(threadId).reportedBefore === true;
    messaging?.clearTurnTracking(threadId, turnId);
    const waitsForUser =
      turn.outcome === 'blocked' || (turn.outcome === 'completed' && this.openQuestion(threadId) !== undefined);
    const goesOnByItself =
      this.threadsById.get(threadId)?.waitReason?.kind === 'usage_limit' &&
      this.project?.continueAfterLimitReset === true;
    const skip =
      stop?.by === 'coordinator' ||
      waitsForUser ||
      goesOnByItself ||
      (turn.outcome === 'completed' && alreadyReported);
    if (!skip) this.oweReport(threadId, turn);
  }

  private async finishTurn(threadId: string, turn: ThreadTurnEnd): Promise<void> {
    const changed = await this.noteMainFolderChanges(threadId);
    if (changed && !this.owedReports.some((report) => report.threadId === threadId)) this.oweReport(threadId, turn);
    await this.goOnWithApprovedMerge(threadId, turn);
    await this.sendOwedReports(threadId);
    if (this.threadsById.get(threadId)?.status === 'done' && this.runtimeOf(threadId).phase === 'idle') {
      await this.giveBackFolder(threadId, 'done');
    }
  }

  /** After a conflict the approval of the user stands: once the thread has solved it, the work is merged without asking again. */
  private async goOnWithApprovedMerge(threadId: string, turn: ThreadTurnEnd): Promise<void> {
    const projectId = this.sessionProject.projectId;
    const thread = this.threadsById.get(threadId);
    if (projectId === undefined || thread?.workspace?.kind !== 'worktree' || this.closing || this.disposed || this.stoppingAll) return;
    try {
      let news: string | undefined;
      if (turn.outcome === 'stopped') {
        const ended = turn.by !== 'app' && (await this.cancelApprovedMerge(threadId));
        if (ended && turn.by === 'user') news = MERGE_NEWS.stopped;
      } else if (['idle', 'done', 'failed'].includes(thread.status) && this.runtimeOf(threadId).phase === 'idle') {
        news = await this.worktrees.finishApprovedMerge(projectId, { threadId, asks: thread.wrapUp?.ask !== undefined });
      }
      if (news === undefined || !this.threadsById.has(threadId)) return;
      if (!this.owedReports.some((report) => report.threadId === threadId)) this.oweReport(threadId, turn);
      const last = this.owedReports.findLastIndex((report) => report.threadId === threadId);
      this.owedReports = this.owedReports.map((report, index) => (index === last ? { ...report, news } : report));
      await this.save();
    } catch (error) {
      this.log.warn('could not go on with the approved merge of a project thread', { threadId, error: errorText(error) });
    }
  }

  /** What a quit may have left between the end of a turn and its report. */
  private async goOnAfterOpening(threadId: string): Promise<void> {
    const thread = this.threadsById.get(threadId);
    if (thread?.lastTurn !== undefined && (thread.status === 'idle' || thread.status === 'done')) {
      await this.goOnWithApprovedMerge(threadId, thread.lastTurn);
    }
    await this.sendOwedReports(threadId);
  }

  private async cancelApprovedMerge(threadId: string): Promise<boolean> {
    const projectId = this.sessionProject.projectId;
    if (projectId === undefined || this.threadsById.get(threadId)?.workspace?.kind !== 'worktree') return false;
    return (await this.worktrees.cancelMerge(projectId, [threadId]).catch(() => [])).length > 0;
  }

  private async noteMainFolderChanges(threadId: string): Promise<boolean> {
    const thread = this.threadsById.get(threadId);
    if (thread === undefined) return false;
    const changes = await this.mainFolderWatch.turnEnded(thread);
    if (changes === undefined && thread.mainFolderChanges === undefined) return false;
    this.update(threadId, (current) => ({ ...current, mainFolderChanges: changes }));
    return changes !== undefined;
  }

  private oweReport(threadId: string, turn: ThreadTurnEnd): void {
    const thread = this.threadsById.get(threadId);
    if (thread === undefined || this.stoppingAll) return;
    const recap =
      thread.wrapUp?.recap ?? extractLastAssistantSummary(this.agentLifecycle.handleOf(threadId));
    const pinsSince = this.runtimes.get(threadId)?.turnStartedAt;
    this.owedReports.push({
      messageId: newProjectMessageId(),
      threadId,
      turn,
      status: reportedStatus(thread, turn),
      ...(recap === undefined ? {} : { recap }),
      ...(pinsSince === undefined ? {} : { pinsSince }),
    });
    void this.save();
  }

  private async report(threadId: string, turn: ThreadTurnEnd): Promise<void> {
    this.oweReport(threadId, turn);
    await this.sendOwedReports(threadId);
  }

  /** A report leaves the owed list in the same step in which it enters the coordinator's queue (see `deliver`). */
  private async sendOwedReports(threadId: string): Promise<void> {
    const messaging = this.messagingRef.current;
    for (const owed of this.owedReports.filter((report) => report.threadId === threadId)) {
      const pins = owed.pinsSince === undefined
        ? []
        : await addedToOutcomeSince(this.projectStore, this.sessionProject.projectId, threadId, owed.pinsSince);
      const results = pins.map((pin) => `${fileLink(pin.name, pin.path)}${pin.note === undefined ? '' : ` (${pin.note})`}`);
      const thread = this.threadsById.get(threadId);
      if (thread === undefined || messaging === undefined || this.closing || this.disposed || this.stoppingAll) return;
      const ended = { ...thread, status: owed.status };
      const { summary, content, fullContent } = formatThreadTurnReport(ended, owed.turn, owed.recap, results, this.project?.workspacePath, owed.news);
      await messaging
        .sendMessage({
          id: owed.messageId,
          fromAgentId: threadId,
          to: 'coordinator',
          summary,
          content,
          delivery: 'turn',
          isSystemFallback: true,
          report: {
            ...threadReportOf(ended, owed.turn),
            ...(fullContent === undefined ? {} : { fullContent }),
            ...(pins.length === 0 ? {} : { pins: pins.map(({ name, path, kind }) => ({ name, path, kind })) }),
          },
        })
        .catch((error: unknown) => {
          this.log.warn('a thread report did not reach the coordinator', { threadId, error: errorText(error) });
        });
    }
  }

  private trackPrompt(agentId: string, entry: UserMessage): void {
    const id = entry.attributes?.promptId;
    if (id === undefined || !isFromUser(entry) || this.queues.has(agentId, id)) return;
    this.noteActivity();
    const createdAt = Date.parse(entry.attributes?.createdAt ?? '');
    this.addToQueue(agentId, { id, createdAt: Number.isNaN(createdAt) ? Date.now() : createdAt, entry });
    if (agentId === MAIN_AGENT_ID) queueMicrotask(() => this.putUserPromptFirst(id));
  }

  /** A user prompt to the coordinator goes before the reports of threads that wait there. */
  private putUserPromptFirst(promptId: string): void {
    if (this.closing || this.disposed) return;
    const loop = this.agentLifecycle.handleOf(MAIN_AGENT_ID)?.accessor.get(IAgentLoopService);
    const waiting = loop?.loop.state.inbox.normal ?? [];
    const own = waiting.findIndex((item) => item.attributes?.promptId === promptId);
    const report = waiting.findIndex(
      (item) => (item.attributes?.origin as PromptOrigin | undefined)?.kind === 'project_message',
    );
    if (own === -1 || report === -1 || own < report) return;
    loop?.moveQueued(promptId, waiting[report]!.attributes!.promptId);
  }

  /** A prompt reached a thread's loop. With its gate open the turn starts right now and takes a slot. */
  private noteWork(agentId: string, entry: UserMessage): void {
    if (agentId === this.replaying) return;
    if (isFromUser(entry)) this.offline.retryNow(agentId);
    if (agentId === MAIN_AGENT_ID) return;
    const runtime = this.runtimeOf(agentId);
    const promptId = entry.attributes?.promptId;
    if (entry.attributes?.promptOnly !== true) this.wake(agentId, promptId ?? '', isFromUser(entry));
    if (runtime.phase !== 'idle') return;
    if (runtime.gate === undefined) {
      runtime.phase = 'starting';
      runtime.promptOnly = entry.attributes?.promptOnly === true;
      this.updateGates();
      return;
    }
    queueMicrotask(() => this.pump());
  }

  /** A message gets a thread that rests going again; before a usage limit is over only the user can do that. */
  private wake(threadId: string, promptId: string, byUser: boolean): void {
    const runtime = this.runtimeOf(threadId);
    if (runtime.rest === undefined && !this.isResting(threadId)) return;
    const thread = this.behindQuestion(this.requireThread(threadId));
    const tryAgain = waitsForUsageLimit(thread) && (byUser || this.usageLimitMayBeOver(threadId));
    if (isBlocked(thread) && !tryAgain) return;
    this.remember(threadId, [promptId]);
    runtime.parked = false;
    if (!tryAgain) return;
    if (byUser) runtime.limitHits = 0;
    this.queueUp(threadId, 'retry');
  }

  /** Nothing of the thread itself runs or starts; a stopped turn that has not ended yet does not count. */
  private isResting(threadId: string): boolean {
    const { phase, promptOnly, stop } = this.runtimeOf(threadId);
    return phase === 'idle' || promptOnly === true || stop !== undefined;
  }

  /** Keeps the state that a waiting message or a question is about to hide. */
  private remember(threadId: string, wokenBy: readonly string[]): void {
    const runtime = this.runtimeOf(threadId);
    if (runtime.rest === undefined) {
      const { status, statusNote, waitReason, lastTurn } = this.requireThread(threadId);
      const starts = status === 'working' || (status === 'queued' && waitReason?.kind !== 'usage_limit' && waitReason?.kind !== 'offline');
      const own = !starts || (status === 'queued' && runtime.continueTurn !== undefined);
      const before = own ? { status, statusNote, waitReason } : { status: statusAfterTurn(lastTurn) };
      runtime.rest = {
        ...before,
        parked: runtime.parked === true || isParkedStatus(before.status),
        continueTurn: runtime.continueTurn,
        wokenBy: [],
      };
    }
    const { rest } = runtime;
    runtime.rest = { ...rest, wokenBy: [...new Set([...rest.wokenBy, ...wokenBy])] };
  }

  /** The state of a thread without the question that hides it. */
  private behindQuestion(thread: ProjectThreadRecord): ProjectThreadRecord {
    const { rest } = this.runtimeOf(thread.id);
    if (thread.status !== 'waiting_on_you' || rest === undefined) return thread;
    if (rest.wokenBy.length > 0) return { ...thread, status: 'queued' };
    return { ...thread, status: rest.status, statusNote: rest.statusNote, waitReason: rest.waitReason };
  }

  /** Puts a thread back to its rest once nothing that woke it waits any more. */
  private restAgain(threadId: string): boolean {
    const runtime = this.runtimeOf(threadId);
    const { rest } = runtime;
    if (rest === undefined || rest.wokenBy.length > 0) return false;
    runtime.parked = rest.parked === true;
    runtime.continueTurn = rest.continueTurn;
    runtime.rest = undefined;
    const { status, statusNote, waitReason } = rest;
    this.update(threadId, (current) => ({ ...current, status, statusNote, waitReason }));
    this.showOpenQuestion(threadId);
    this.armUsageLimit(threadId);
    if (status === 'done' && runtime.rest === undefined) this.giveBackRestingFolder(threadId);
    void this.save();
    return true;
  }

  /** A helper that was just allowed to go on keeps the folder; its end wakes the thread, which then gives it back. */
  private giveBackRestingFolder(threadId: string): void {
    const workspace = this.threadsById.get(threadId)?.workspace;
    if (workspace?.kind !== 'worktree' || workspace.link !== 'attached') return;
    const tasks = this.agentLifecycle.handleOf(threadId)?.accessor.get(IAgentTaskService).list(true) ?? [];
    if (tasks.length === 0) void this.giveBackFolder(threadId, 'done');
  }

  /** Returns false when there is nothing to show or it is shown already. */
  private showOpenQuestion(threadId: string): boolean {
    const statusNote = this.openQuestion(threadId);
    const thread = this.threadsById.get(threadId);
    if (statusNote === undefined || thread === undefined) return false;
    if (this.isResting(threadId)) this.remember(threadId, []);
    if (thread.status === 'waiting_on_you' && thread.statusNote === statusNote) return false;
    this.update(threadId, (current) => ({ ...current, status: 'waiting_on_you', statusNote, waitReason: undefined }));
    return true;
  }

  private afterRetractedTurn(agentId: string, turnId: number): void {
    if (agentId === MAIN_AGENT_ID) return;
    const settle = (): void => {
      const runtime = this.runtimes.get(agentId);
      const loop = this.agentLifecycle.handleOf(agentId)?.accessor.get(IAgentLoopService);
      if (runtime?.phase !== 'starting' || loop === undefined || this.isClosing(agentId)) return;
      if (loop.loop.state.turn !== undefined) {
        // What prepared the turn is still being given up; the next turn, if there is one, reports itself.
        if (loop.loop.state.turn.id === turnId) void loop.loop.waitForIdle().then(settle);
        return;
      }
      const stop = runtime.stop;
      runtime.phase = 'idle';
      runtime.promptOnly = undefined;
      runtime.stop = undefined;
      this.closeGate(agentId);
      const rests = stop === undefined && this.restAgain(agentId);
      const thread = this.threadsById.get(agentId);
      if (stop === undefined && !rests && thread?.status === 'working') {
        this.update(agentId, (current) => ({ ...current, status: 'idle' }));
      }
      if (stop !== undefined && stop.by !== 'coordinator' && thread?.lastTurn !== undefined) {
        void this.report(agentId, { ...thread.lastTurn, turnNumber: undefined });
      }
      if (!rests && thread?.status === 'done') void this.giveBackFolder(agentId, 'done');
      // The loop dropped the message that a stop caught at its start; it waits like the rest of the queue.
      if (stop !== undefined) this.replay(agentId, loop);
      this.pump();
      void this.save();
    };
    queueMicrotask(settle);
  }

  private addToQueue(agentId: string, item: QueuedAgentInput): void {
    if (this.queues.add(agentId, item)) this.noteQueueChange();
  }

  private removeFromQueue(agentId: string, ids: readonly string[]): void {
    const runtime = this.runtimes.get(agentId);
    if (runtime?.rest?.wokenBy.some((id) => ids.includes(id)) === true) {
      runtime.rest = { ...runtime.rest, wokenBy: runtime.rest.wokenBy.filter((id) => !ids.includes(id)) };
    }
    if (this.queues.remove(agentId, ids)) this.noteQueueChange();
  }

  private noteQueueChange(): void {
    this.queueChanged = true;
    this.scheduleAnnounce();
    void this.save();
  }

  /** Hands the agent every queued input that its loop does not know and that has not run yet, each at its place. */
  private replay(agentId: string, loop: IAgentLoopService): void {
    const { inbox, turn } = loop.loop.state;
    const known = new Set<string | undefined>(
      [...inbox.normal, ...inbox.notify, ...loop.snapshot().queue].map((entry) => entry.attributes?.promptId),
    );
    if (turn !== undefined) known.add(loop.snapshot().activePromptId);
    const done = new Set<string | undefined>(loop.history().map((message) => message.id));
    this.replaying = agentId;
    try {
      const items = this.queues.of(agentId);
      for (const [index, item] of items.entries()) {
        if (known.has(item.id)) continue;
        if (done.has(item.id)) {
          this.removeFromQueue(agentId, [item.id]);
          continue;
        }
        loop.submit(item.entry);
        const next = items.slice(index + 1).find(({ id }) => known.has(id));
        if (next !== undefined) loop.moveQueued(item.id, next.id);
      }
    } finally {
      this.replaying = undefined;
    }
  }

  private goOn(threadId: string, how: 'interrupted' | 'retry'): void {
    this.runtimeOf(threadId).rest = undefined;
    this.queueUp(threadId, how);
  }

  private queueUp(threadId: string, how: 'interrupted' | 'retry'): void {
    const runtime = this.runtimeOf(threadId);
    clearTimeout(runtime.retryTimer);
    runtime.parked = false;
    if (runtime.phase === 'idle') runtime.continueTurn = how;
    this.showWaitForPlace(threadId);
  }

  /** An open question stays in front: the user can answer it now, and the thread starts all the same. */
  private showWaitForPlace(threadId: string): void {
    this.update(threadId, (current) => ({
      ...current,
      status: 'queued',
      statusNote: undefined,
      waitReason: { kind: 'slot' },
    }));
    this.showOpenQuestion(threadId);
  }

  /** Starts waiting threads, oldest first, as long as "threads at once" allows. */
  private pump(): void {
    if (!this.open || this.closing || this.disposed || this.sessionProject.projectId === undefined) return;
    const limit = this.project?.maxConcurrentThreads ?? Infinity;
    const waiting = [...this.threadsById.values()]
      .filter((thread) => this.wantsToStart(thread))
      .toSorted((a, b) => this.waitingSince(a) - this.waitingSince(b));
    let used = this.usedSlots();
    for (const thread of this.threadsById.values()) this.showWaitForCompaction(thread);
    for (const [threadId, runtime] of this.runtimes) {
      if (runtime.offline?.ready !== true || used >= limit) continue;
      const { resume } = runtime.offline;
      used += 1;
      runtime.offline = undefined;
      this.markWorking(threadId);
      resume();
    }
    for (const thread of waiting) {
      this.rememberBeforeStart(thread.id);
      if (used < limit) {
        used += 1;
        this.startThread(thread.id);
      } else if (!this.showsQuestion(thread) && (thread.status !== 'queued' || thread.waitReason?.kind !== 'slot')) {
        this.showWaitForPlace(thread.id);
        void this.save();
      }
    }
    this.updateGates();
  }

  /** What already waited when a turn ended wakes the thread too. */
  private rememberBeforeStart(threadId: string): void {
    if ((this.runtimeOf(threadId).rest?.wokenBy.length ?? 0) > 0) return;
    const inbox = this.readyLoopOf(threadId)?.loop.state.inbox.notify ?? [];
    const ids = [
      ...this.queues.of(threadId).map((item) => item.id),
      ...inbox.flatMap(({ attributes }) => (attributes?.promptOnly === true ? [] : [attributes?.promptId ?? ''])),
    ];
    if (ids.length > 0) this.remember(threadId, ids);
  }

  private showsQuestion(thread: ProjectThreadRecord): boolean {
    return thread.status === 'waiting_on_you' && this.openQuestion(thread.id) !== undefined;
  }

  private wantsToStart(thread: ProjectThreadRecord): boolean {
    return this.hasWorkToStart(thread) && !this.isCompacting(thread.id);
  }

  private hasWorkToStart(thread: ProjectThreadRecord): boolean {
    const runtime = this.runtimeOf(thread.id);
    if (runtime.phase !== 'idle' || runtime.parked === true || this.deleting.has(thread.id)) return false;
    if (isBlocked(this.behindQuestion(thread))) return false;
    return this.hasWork(thread.id);
  }

  /** Stored as queued, so that the work also starts when the app is closed during the compaction. */
  private showWaitForCompaction(thread: ProjectThreadRecord): void {
    if (thread.status === 'queued' || !this.hasWorkToStart(thread) || !this.isCompacting(thread.id)) return;
    this.rememberBeforeStart(thread.id);
    if (this.showsQuestion(thread)) return;
    this.update(thread.id, (current) => ({
      ...current,
      status: 'queued',
      statusNote: undefined,
      waitReason: undefined,
    }));
    void this.save();
  }

  private hasWork(threadId: string): boolean {
    if (this.queues.of(threadId).length > 0 || this.runtimeOf(threadId).continueTurn !== undefined) return true;
    const loop = this.readyLoopOf(threadId);
    return loop !== undefined && this.hasInboxWork(loop);
  }

  private hasInboxWork(loop: IAgentLoopService): boolean {
    const { normal, notify } = loop.loop.state.inbox;
    return normal.length > 0 || notify.some((entry) => entry.attributes?.promptOnly !== true);
  }

  private waitingSince(thread: ProjectThreadRecord): number {
    return this.queues.of(thread.id)[0]?.createdAt ?? thread.lastTurn?.at ?? thread.createdAt;
  }

  private usedSlots(): number {
    let used = 0;
    for (const [threadId, runtime] of this.runtimes) {
      if (runtime.phase === 'idle' || runtime.offline !== undefined) continue;
      if (this.threadsById.get(threadId)?.status !== 'waiting_on_you') used += 1;
    }
    return used;
  }

  /** An idle thread with nothing to do may start at once when a prompt arrives, if a slot is free. */
  private updateGates(): void {
    const free = this.usedSlots() < (this.project?.maxConcurrentThreads ?? Infinity);
    for (const thread of this.threadsById.values()) {
      const runtime = this.runtimeOf(thread.id);
      if (runtime.phase !== 'idle') continue;
      const live = this.readyLoopOf(thread.id) !== undefined;
      const mayStart = live && free && !isBlocked(this.behindQuestion(thread)) && !this.isCompacting(thread.id);
      if (mayStart && !this.placementPending(thread.id) && !this.hasWork(thread.id)) {
        this.openGate(thread.id);
      } else {
        this.closeGate(thread.id);
      }
    }
  }

  private openGate(threadId: string): void {
    const runtime = this.runtimeOf(threadId);
    const gate = runtime.gate;
    runtime.gate = undefined;
    gate?.dispose();
  }

  private closeGate(threadId: string): void {
    const runtime = this.runtimeOf(threadId);
    if (runtime.gate !== undefined) return;
    runtime.gate = this.agentLifecycle.handleOf(threadId)?.accessor.get(IAgentLoopService).acquireGate();
  }

  private placementPending(threadId: string): boolean {
    const placement = this.placements.get(threadId);
    return placement !== undefined && placement.lazy !== true;
  }

  private startThread(threadId: string): void {
    const runtime = this.runtimeOf(threadId);
    const epoch = runtime.epoch;
    runtime.phase = 'starting';
    runtime.startError = undefined;
    if (!this.placementPending(threadId)) this.markWorking(threadId);
    runtime.started = this.runThread(threadId, epoch).catch((error: unknown) => {
      if (runtime.epoch !== epoch || this.closing || this.disposed) return;
      runtime.phase = 'idle';
      runtime.startError = error;
      runtime.parked = true;
      this.failToStart(threadId, error);
    });
  }

  private async runThread(threadId: string, epoch: number): Promise<void> {
    const runtime = this.runtimeOf(threadId);
    await this.leaveUnusableModel(threadId, epoch);
    if (runtime.epoch !== epoch) return;
    const reason = await this.prepareThread(threadId, epoch);
    if (runtime.epoch !== epoch) return;
    if (reason !== undefined) {
      runtime.phase = 'idle';
      this.update(threadId, (current) => ({ ...current, status: 'queued', waitReason: reason }));
      this.armDiskRetry();
      this.pump();
      void this.save();
      return;
    }
    const agent = (await this.ensureLiveAgent(threadId)).accessor;
    const loop = agent.get(IAgentLoopService);
    await loop.ready();
    if (this.isCompacting(threadId)) await agent.get(IAgentFullCompactionService).settled();
    if (runtime.epoch !== epoch || this.closing || this.disposed) return;
    this.markWorking(threadId);
    this.replay(threadId, loop);
    this.openTurn(threadId, loop);
  }

  private markWorking(threadId: string): void {
    this.update(threadId, (current) => ({
      ...current,
      status: 'working',
      statusNote: undefined,
      waitReason: undefined,
    }));
    void this.save();
  }

  private openTurn(threadId: string, loop: IAgentLoopService): void {
    const runtime = this.runtimeOf(threadId);
    if (!this.hasInboxWork(loop) && this.wasWithdrawn(runtime)) {
      runtime.phase = 'idle';
      this.restAgain(threadId);
      this.pump();
      return;
    }
    runtime.phase = 'starting';
    const notes = runtime.notes.splice(0).map(reminderEntry);
    if (runtime.continueTurn === 'interrupted') notes.push(reminderEntry(INTERRUPTED_REMINDER));
    if (!this.hasInboxWork(loop)) {
      if (runtime.continueTurn === undefined) {
        if (notes.length > 0) loop.remind(...notes);
        runtime.phase = 'idle';
        this.update(threadId, (current) => ({ ...current, status: 'idle' }));
        return;
      }
      if (loop.history().length === 0) {
        const thread = this.requireThread(threadId);
        // The coordinator wrote the brief; without an origin the loop would take it for a message of the user.
        loop.submit(
          projectMessageEntry(
            {
              id: newProjectMessageId(),
              from: MAIN_AGENT_ID,
              fromLabel: 'Coordinator',
              to: threadId,
              targetLabel: thread.title,
              summary: thread.title,
              content: formatInitialThreadPrompt(thread.title, thread.brief, thread.rolePrompt),
              delivery: 'turn',
              createdAt: Date.now(),
            },
            { steer: false },
          ),
        );
      } else {
        this.openGate(threadId);
        loop.continueTurn(notes);
        return;
      }
    }
    if (notes.length > 0) loop.remind(...notes);
    this.openGate(threadId);
    if (loop.loop.state.held) loop.loop.start();
  }

  /** Everything that woke the thread was withdrawn while it started, and it has no other reason to start. */
  private wasWithdrawn({ rest }: ThreadRuntime): boolean {
    if (rest === undefined || rest.wokenBy.length > 0) return false;
    return rest.continueTurn === undefined || isBlocked(rest);
  }

  private failToStart(threadId: string, error: unknown): void {
    this.runtimeOf(threadId).rest = undefined;
    this.runtimeOf(threadId).carried = undefined;
    const turn: ThreadTurnEnd = { outcome: 'failed', reason: errorText(error), at: Date.now() };
    this.update(threadId, (current) => ({
      ...current,
      status: 'failed',
      waitReason: undefined,
      lastTurn: turn,
    }));
    if (this.runtimeOf(threadId).creating !== true) void this.report(threadId, turn);
    this.pump();
    void this.save();
  }

  /** Gives a thread its folder if it has none yet, then its agent. Returns why it has to wait, if it has to. */
  private async prepareThread(threadId: string, epoch: number): Promise<ThreadWaitReason | undefined> {
    const runtime = this.runtimeOf(threadId);
    if (this.placementPending(threadId)) {
      const { status } = this.requireThread(threadId);
      const showStep = (step: 'creating' | 'setup'): void => {
        if (step === 'setup') runtime.onSetup?.();
        if (runtime.epoch !== epoch || status === 'idle') return;
        this.update(threadId, (current) => ({
          ...current,
          status: 'queued',
          waitReason: { kind: 'worktree', step },
        }));
      };
      showStep('creating');
      const preparing = new AbortController();
      runtime.preparing = preparing;
      try {
        const reason = await this.serializeFolderWork(threadId, () =>
          this.takeFolder(threadId, preparing.signal, showStep),
        );
        if (reason !== undefined) return reason;
      } catch (error) {
        if (runtime.epoch !== epoch) return undefined;
        throw error;
      } finally {
        if (runtime.preparing === preparing) runtime.preparing = undefined;
      }
    }
    if (runtime.epoch === epoch) await this.ensureLiveAgent(threadId);
    return undefined;
  }

  /** Called before a tool that touches files runs. Returns a message when there is no folder to work in. */
  private async ensureFolder(threadId: string, signal: AbortSignal): Promise<string | undefined> {
    return this.serializeFolderWork(threadId, async () => {
      const thread = this.threadsById.get(threadId);
      if (thread === undefined) return undefined;
      const runtime = this.runtimeOf(threadId);
      const unconfirmed =
        thread.workspace?.kind === 'worktree' &&
        (thread.workspace.link !== 'attached' || runtime.folderTurnId !== runtime.turnId);
      if (!unconfirmed && !this.placements.has(threadId)) return undefined;
      const turnId = runtime.turnId;
      const reason = await this.takeFolder(threadId, signal);
      if (reason === undefined) runtime.folderTurnId = turnId;
      await this.save();
      return reason === undefined ? undefined : NO_DISK_MESSAGE;
    });
  }

  private async takeFolder(
    threadId: string,
    signal: AbortSignal,
    onStep?: (step: 'creating' | 'setup') => void,
  ): Promise<ThreadWaitReason | undefined> {
    const thread = this.requireThread(threadId);
    const placement = this.placements.get(threadId);
    const placed = await this.acquireFolder(
      {
        threadId,
        threadTitle: thread.title,
        changesNothing: changesNothing(thread),
        ...(placement?.request === undefined ? {} : { request: placement.request }),
        ...(placement?.base === undefined ? {} : { base: placement.base }),
        ...(placement?.branch === undefined ? {} : { branch: placement.branch }),
        ...(placement?.includeUncommitted === undefined ? {} : { includeUncommitted: placement.includeUncommitted }),
        ...(thread.workspace === undefined ? {} : { reopenOf: thread.workspace }),
      },
      { signal, ...(onStep === undefined ? {} : { onStep }) },
    );
    if (placed.kind === 'wait') return placed.reason;
    await this.runtimeOf(threadId).live?.catch(() => undefined);
    if (!this.threadsById.has(threadId)) return undefined;
    this.placements.delete(threadId);
    this.update(threadId, (current) => ({ ...current, workspace: placed.workspace }));
    const previousPath = thread.workspace?.path ?? this.sessionCtx.cwd;
    const loop = this.readyLoopOf(threadId);
    if (loop !== undefined && placed.workspace.path !== previousPath) {
      await this.moveLiveAgent(threadId, placed.workspace);
      this.tellThread(threadId, `Your working folder is now ${placed.workspace.path}. Do not use the folder you worked in before.`);
    }
    this.runtimeOf(threadId).folderNotes = placed.notes;
    for (const note of placed.notes) this.tellThread(threadId, note);
    return undefined;
  }

  private acquireFolder(
    input: Omit<AcquireWorktreeInput, 'projectId' | 'sessionId'>,
    opts: { readonly signal: AbortSignal; readonly onStep?: (step: 'creating' | 'setup') => void },
  ): Promise<AcquireWorktreeResult> {
    const projectId = this.sessionProject.projectId;
    if (projectId === undefined) {
      return Promise.resolve({
        kind: 'ready',
        workspace: { kind: 'main', path: this.sessionCtx.cwd },
        notes: [],
      });
    }
    return this.worktrees.acquire({ ...input, projectId, sessionId: this.sessionCtx.sessionId }, opts);
  }

  private async giveBackFolder(threadId: string, reason: 'done' | 'deleted'): Promise<void> {
    const options = { reason, sessionId: this.sessionCtx.sessionId };
    await this.serializeFolderWork(threadId, async () => {
      if (reason === 'done' && this.threadsById.get(threadId)?.status !== 'done') return;
      await this.stopBackgroundTasks(threadId);
      const released = await this.worktrees.release(threadId, options);
      this.update(threadId, (current) =>
        current.workspace?.kind === 'worktree'
          ? {
              ...current,
              workspace: {
                ...current.workspace,
                branch: released?.branch ?? current.workspace.branch,
                link: 'released',
              },
            }
          : current,
      );
      await this.save();
    }).catch((error: unknown) => {
      this.log.warn('failed to release a project thread folder', { threadId, reason, error: errorText(error) });
    });
  }

  /** A merge or "Remove" gives a worktree back without this service, and a folder can be deleted by hand. */
  private async noteReleasedWorktrees(projectId: string): Promise<void> {
    const holdsWorktree = (threadId: string): boolean => {
      const workspace = this.threadsById.get(threadId)?.workspace;
      return workspace?.kind === 'worktree' && workspace.link !== 'released' && !this.folderWork.has(threadId);
    };
    const holders = [...this.threadsById.keys()].filter(holdsWorktree);
    if (holders.length === 0) return;
    const records = await this.worktrees.list(projectId).catch(() => undefined);
    if (records === undefined || this.disposed) return;
    const { sessionId } = this.sessionCtx;
    for (const threadId of holders) {
      const record = records.find((item) => item.threadId === threadId && item.sessionId === sessionId);
      const link = record === undefined ? 'released' : record.attention === 'missing' ? 'missing' : 'attached';
      const workspace = this.threadsById.get(threadId)?.workspace;
      if (!holdsWorktree(threadId) || workspace?.kind !== 'worktree' || workspace.link === link) continue;
      this.update(threadId, (current) => ({ ...current, workspace: { ...workspace, link } }));
    }
    await this.save();
  }

  private async stopBackgroundTasks(threadId: string): Promise<void> {
    if (this.threadsById.get(threadId)?.workspace?.kind !== 'worktree') return;
    const tasks = this.agentLifecycle.handleOf(threadId)?.accessor.get(IAgentTaskService);
    if (tasks === undefined) return;
    await Promise.allSettled(tasks.list(true).map((task) => tasks.stop(task.taskId, 'Thread is done')));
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
    await handle.accessor.get(IAgentEnvironmentBindingService).rebindLocalWorkDir({ cwd: workspace.path });
    await this.registerWorkspaceLabels(threadId, workspace);
  }

  private async placeForMove(
    threadId: string,
    destination: ThreadMoveDestination,
  ): Promise<{ readonly workspace: ThreadWorkspace; readonly notes: readonly string[] }> {
    if (destination.kind === 'main') return { workspace: { kind: 'main', path: this.sessionCtx.cwd }, notes: [] };
    if (destination.kind === 'folder') return { workspace: { kind: 'folder', path: destination.path }, notes: [] };
    const thread = this.requireThread(threadId);
    const placed = await this.acquireFolder(
      {
        threadId,
        threadTitle: thread.title,
        changesNothing: changesNothing(thread),
        request: true,
        fresh: true,
        ...(destination.base === undefined ? {} : { base: destination.base }),
        ...(destination.branch === undefined ? {} : { branch: destination.branch }),
        ...(destination.includeUncommitted === undefined ? {} : { includeUncommitted: destination.includeUncommitted }),
      },
      { signal: AbortSignal.timeout(MOVE_TIMEOUT_MS) },
    );
    if (placed.kind === 'wait') {
      const why = placed.reason.kind === 'disk' ? 'the disk is full' : 'the worktree could not be made now';
      throw new Error2(ErrorCodes.REQUEST_INVALID, `${thread.title} was not moved: ${why}. It works on where it was.`);
    }
    if (placed.workspace.kind !== 'worktree') {
      throw new Error2(ErrorCodes.REQUEST_INVALID, `${thread.title} was not moved: no worktree could be made. ${placed.notes.join(' ')}`.trim());
    }
    return { workspace: placed.workspace, notes: placed.notes };
  }

  /** Makes the move the thread waits for: between two steps, or at once when it is idle. */
  private async makeMove(threadId: string): Promise<void> {
    const runtime = this.runtimeOf(threadId);
    const move = runtime.move;
    if (move === undefined) return;
    runtime.move = undefined;
    if (!this.threadsById.has(threadId)) {
      await this.leaveWorktree(move.to);
      return;
    }
    try {
      const handle = this.agentLifecycle.handleOf(threadId) ?? (await this.ensureLiveAgent(threadId));
      await this.relocateAgents(threadId, handle, move.from.path, move.to.path);
      await this.registerWorkspaceLabels(threadId, move.to);
    } catch (error) {
      this.log.warn('a project thread could not move', { threadId, error: errorText(error) });
      await this.leaveWorktree(move.to);
      throw error;
    }
    await this.leaveWorktree(move.from);
    this.update(threadId, (current) => ({ ...current, workspace: move.to }));
    runtime.folderTurnId = runtime.turnId;
    runtime.folderNotes = move.notes;
    for (const note of move.notes) this.tellThread(threadId, note);
    await this.save();
  }

  /**
   * Gives the thread, and the helpers that share its folder, the new folder. Its system prompt and tools stay as they
   * are, so the prompt cache holds; the workdir_moved reminder tells it at the end of its context.
   */
  private async relocateAgents(threadId: string, handle: IAgentScopeHandle, oldPath: string, nextPath: string): Promise<void> {
    const changeNotifier = handle.accessor.get(IAgentChangeNotifierService);
    changeNotifier.mute();
    try {
      const prepared = await handle.accessor
        .get(IAgentWorkdirMoveService)
        .prepareRelocation({ oldWorkDir: oldPath, nextWorkDir: nextPath });
      await handle.accessor.get(IAgentEnvironmentBindingService).rebindLocalWorkDir({
        cwd: nextPath,
        originCwd: prepared.originCwd,
        pendingBaseline: prepared.pendingBaseline,
      });
      for (const agent of this.agentLifecycle.list()) {
        if (agent.agentId === threadId || this.threadIdOf(agent.agentId) !== threadId) continue;
        const helper = this.agentLifecycle.handleOf(agent.agentId)?.accessor;
        if (helper === undefined || !sameFolder(helper.get(IAgentEnvironmentService).workspaceRoots().workDir, oldPath)) continue;
        await helper.get(IAgentEnvironmentBindingService).rebindLocalWorkDir({ cwd: nextPath });
      }
    } finally {
      changeNotifier.unmute();
    }
  }

  private async registerWorkspaceLabels(threadId: string, workspace: ThreadWorkspace): Promise<void> {
    const meta = (await this.sessionMetadata.read()).agents?.[threadId];
    if (meta === undefined) return;
    const { [PROJECT_THREAD_WORKTREE_LABEL_KEY]: _previous, ...labels } = meta.labels ?? {};
    await this.sessionMetadata.registerAgent(threadId, { ...meta, labels: { ...labels, ...worktreeLabels(workspace) } });
  }

  /** A worktree the thread no longer works in stays as it is, with its branch and changes. */
  private async leaveWorktree(workspace: ThreadWorkspace): Promise<void> {
    const projectId = this.sessionProject.projectId;
    if (projectId === undefined || workspace.kind !== 'worktree' || workspace.link !== 'attached') return;
    await this.worktrees.leave(projectId, workspace.worktreeId).catch((error: unknown) => {
      this.log.warn('could not let go of a worktree after a move', { worktreeId: workspace.worktreeId, error: errorText(error) });
    });
  }

  private async startAgent(threadId: string): Promise<IAgentScopeHandle> {
    await this.ready;
    await this.opening;
    const record = this.requireThread(threadId);
    const binding = {
      profile: PROJECT_THREAD_PROFILE,
      ...(record.model === undefined ? {} : { model: record.model }),
      ...(record.thinking === undefined ? {} : { thinking: record.thinking }),
    };
    // Binding again would write a new system prompt and lose the prompt cache of the whole conversation.
    const ranBefore = (await this.sessionMetadata.read()).agents?.[threadId] !== undefined;
    if (this.agentLifecycle.handleOf(threadId) === undefined) {
      await this.agentLifecycle.create({
        agentId: threadId,
        type: 'independent',
        parentAgentId: null,
        ...(ranBefore ? {} : { binding }),
        labels: {
          [PROJECT_THREAD_LABEL_KEY]: PROJECT_THREAD_LABEL_VALUE,
          [PROJECT_THREAD_TITLE_LABEL_KEY]: record.title,
          ...(record.role === undefined ? {} : { [PROJECT_THREAD_ROLE_LABEL_KEY]: record.role }),
          ...worktreeLabels(record.workspace),
        },
        ...workspaceEnvironment(record.workspace),
      });
    }
    const handle = this.agentLifecycle.handleOf(threadId);
    if (handle === undefined) {
      throw new Error2(ErrorCodes.AGENT_NOT_FOUND, `Failed to restore thread agent "${threadId}"`);
    }
    const loop = handle.accessor.get(IAgentLoopService);
    if (ranBefore) {
      const restored = loop.data();
      if (restored.profileName === undefined) {
        await loop.bindProfile(binding);
      } else {
        if (record.model !== undefined && record.model !== restored.modelAlias) await loop.setModel(record.model);
        if (record.thinking !== undefined && record.thinking !== restored.thinkingLevel) loop.setThinking(record.thinking);
      }
    }
    this.hideDisallowedTools(threadId, loop);
    await loop.ready();
    if (ranBefore) await offerThreadProjectTools(handle).catch(() => undefined);
    if (!this.threadsById.has(threadId)) {
      const agent = this.agentLifecycle.get(threadId);
      if (agent !== undefined) await this.agentLifecycle.remove(agent);
      throw new Error2(ErrorCodes.THREAD_NOT_FOUND, `Thread "${threadId}" was deleted`);
    }
    const { modelAlias, thinkingLevel } = loop.data();
    this.update(
      threadId,
      (current) => ({
        ...current,
        ...(current.model === undefined && modelAlias !== undefined ? { model: modelAlias } : {}),
        ...(current.thinking === undefined && thinkingLevel !== undefined ? { thinking: thinkingLevel } : {}),
      }),
      { keepTime: true },
    );
    if (this.threadsById.get(threadId)?.context !== undefined) this.noteContext(threadId);
    this.replay(threadId, loop);
    this.pump();
    return handle;
  }

  private async forget(threadId: string): Promise<void> {
    const runtime = this.runtimeOf(threadId);
    this.deleting.add(threadId);
    try {
      runtime.epoch += 1;
      runtime.preparing?.abort(abortError('Thread deleted'));
      this.offline.leave(threadId);
      clearTimeout(runtime.retryTimer);
      await runtime.live?.catch(() => undefined);
      const agent = this.agentLifecycle.get(threadId);
      if (agent !== undefined) {
        this.agentLifecycle
          .handleOf(threadId)
          ?.accessor.get(IAgentLoopService)
          .cancel(undefined, abortError('Thread deleted'), { continue: false });
        await this.agentLifecycle.remove(agent);
      }
      await this.cancelApprovedMerge(threadId);
      await this.giveBackFolder(threadId, 'deleted');
      const thread = this.threadsById.get(threadId);
      if (thread?.usage !== undefined) {
        const role = thread.role ?? '';
        this.deletedUsage[role] = sumUsage(this.deletedUsage[role], thread.usage);
        this.announceProjectAfterSave('usage');
      }
      this.threadsById.delete(threadId);
      this.placements.delete(threadId);
      this.queues.drop(threadId);
      this.owedReports = this.owedReports.filter((report) => report.threadId !== threadId);
      this.queueChanged = true;
      this.touch(threadId);
    } finally {
      this.runtimes.delete(threadId);
      this.deleting.delete(threadId);
    }
  }

  private backoffWhenContinuing(runtime: ThreadRuntime): number | undefined {
    if (this.project?.continueAfterLimitReset !== true) return undefined;
    return usageLimitBackoffMs(runtime.limitHits);
  }

  private armUsageLimit(threadId: string): void {
    const thread = this.behindQuestion(this.requireThread(threadId));
    const runtime = this.runtimeOf(threadId);
    clearTimeout(runtime.retryTimer);
    runtime.retryTimer = undefined;
    if (thread.waitReason?.kind !== 'usage_limit' || this.project?.continueAfterLimitReset !== true) return;
    const resumeAt = usageLimitResetOf(thread, runtime.limitHits);
    if (thread.waitReason.resumeAt === undefined) {
      const waitReason: ThreadWaitReason = { kind: 'usage_limit', resumeAt };
      const hidden = this.requireThread(threadId).status === 'waiting_on_you';
      if (hidden && runtime.rest !== undefined) runtime.rest = { ...runtime.rest, waitReason };
      else this.update(threadId, (current) => ({ ...current, waitReason }));
      void this.save();
    }
    const delay = Math.min(Math.max(0, resumeAt - Date.now()), MAX_TIMER_MS);
    runtime.retryTimer = setTimeout(() => {
      if (this.disposed || this.closing) return;
      if (Date.now() < resumeAt) {
        this.armUsageLimit(threadId);
        return;
      }
      const current = this.threadsById.get(threadId);
      if (current === undefined || this.behindQuestion(current).waitReason?.kind !== 'usage_limit') return;
      this.goOn(threadId, 'retry');
      this.pump();
      void this.save();
    }, delay);
    runtime.retryTimer.unref?.();
  }

  /** A message of the coordinator does not wake a thread before the reset; only the user may try at any time. */
  private usageLimitMayBeOver(threadId: string): boolean {
    const thread = this.behindQuestion(this.requireThread(threadId));
    if (thread.waitReason?.kind !== 'usage_limit') return false;
    return Date.now() >= usageLimitResetOf(thread, this.runtimeOf(threadId).limitHits);
  }

  private armDiskRetry(): void {
    if (this.diskTimer !== undefined || this.disposed) return;
    this.diskTimer = setTimeout(() => {
      this.diskTimer = undefined;
      this.retryDiskWaits();
    }, DISK_RETRY_MS);
    this.diskTimer.unref?.();
  }

  private retryDiskWaits(): void {
    if (!this.open || this.disposed || this.closing) return;
    for (const thread of this.threadsById.values()) {
      if (thread.waitReason?.kind !== 'disk') continue;
      this.update(thread.id, (current) => ({ ...current, waitReason: { kind: 'slot' } }));
    }
    this.pump();
  }

  private recordUsage(agentId: string, added: Omit<ThreadUsage, 'updatedAt'>): void {
    this.addUsage(agentId, added);
    if (this.usageTimer !== undefined || this.disposed) return;
    this.usageTimer = setTimeout(() => {
      this.usageTimer = undefined;
      for (const threadId of this.usageChanged) this.touch(threadId);
      this.usageChanged.clear();
      void this.save().then(
        () => this.announceProject('usage'),
        () => undefined,
      );
    }, USAGE_FLUSH_MS);
    this.usageTimer.unref?.();
  }

  private addUsage(agentId: string, added: Omit<ThreadUsage, 'updatedAt'>): void {
    const owner = this.threadIdOf(agentId);
    if (owner === undefined) {
      this.coordinatorUsage = sumUsage(this.coordinatorUsage, added);
      return;
    }
    const thread = this.requireThread(owner);
    this.threadsById.set(owner, { ...thread, usage: sumUsage(thread.usage, added) });
    this.usageChanged.add(owner);
  }

  /** Tells a thread something at its next step, or at the start of its next turn when it is idle. */
  private tellThread(threadId: string, note: string): void {
    const runtime = this.runtimeOf(threadId);
    const loop = this.readyLoopOf(threadId);
    if (loop !== undefined && runtime.phase === 'running') loop.remind(reminderEntry(note));
    else runtime.notes.push(note);
  }

  /** What the thread or one of its helpers asks and nobody has answered yet; of several the newest. */
  private openQuestion(threadId: string): string | undefined {
    const newest = openQuestions(this.sessionCtx.sessionId).findLast(
      ({ tags }) => this.threadIdOf(String(tags[INTERACTION_TAG_AGENT_ID])) === threadId,
    );
    return newest === undefined ? undefined : questionNote(newest);
  }

  private canSteer(agentId: string, loop: IAgentLoopService): boolean {
    return loop.loop.state.turn !== undefined && this.runtimes.get(agentId)?.stop === undefined;
  }

  /** The loop of a live agent that has finished starting. */
  private readyLoopOf(agentId: string): IAgentLoopService | undefined {
    const loop = this.agentLifecycle.handleOf(agentId)?.accessor.get(IAgentLoopService);
    return loop !== undefined && loop.loop.baseRequester !== undefined ? loop : undefined;
  }

  private isProjectAgent(agentId: string): boolean {
    return agentId === MAIN_AGENT_ID || this.threadsById.has(agentId);
  }

  private isClosing(agentId: string): boolean {
    return this.closing || this.disposed || this.agentLifecycle.handleOf(agentId) === undefined;
  }

  /** A closing loop cancels its turn and its queue; both must be there again when the session is reopened. */
  private isLoopClosing(agentId: string): boolean {
    const gate = this.agentLifecycle.handleOf(agentId)?.accessor.get(IAgentLoopService).acquireGate();
    gate?.dispose();
    return gate === undefined;
  }

  private runtimeOf(threadId: string): ThreadRuntime {
    let runtime = this.runtimes.get(threadId);
    if (runtime === undefined) {
      runtime = { phase: 'idle', epoch: 0, notes: [], triedModels: new Set(), limitHits: 0 };
      this.runtimes.set(threadId, runtime);
    }
    return runtime;
  }

  private requireMessaging(): ISessionMessagingService {
    const messaging = this.messagingRef.current;
    if (messaging === undefined) {
      throw new Error2(ErrorCodes.INTERNAL, 'Project messaging is not available');
    }
    return messaging;
  }

  private requireThread(threadId: string): ProjectThreadRecord {
    const record = this.threadsById.get(threadId);
    if (record === undefined) {
      throw new Error2(ErrorCodes.THREAD_NOT_FOUND, `Thread "${threadId}" was not found in this session`);
    }
    return record;
  }

  private async resolveCustomRole(
    projectId: string | undefined,
    roleName: string,
  ): Promise<ResolvedRoleConfig> {
    if (projectId !== undefined) {
      const projectRole = await this.projectStore.readRole(projectId, roleName).catch(() => undefined);
      if (projectRole !== undefined) {
        return {
          id: projectRole.id,
          name: projectRole.name,
          prompt: projectRole.prompt,
          models: projectRole.models,
          limits: limitsOfRole(projectRole),
          model: projectRole.model,
          thinking: projectRole.thinking,
        };
      }
    }
    await this.profileCatalog.ready;
    const catalogProfile = this.profileCatalog.get(roleName);
    if (catalogProfile !== undefined) {
      return {
        id: catalogProfile.name,
        name: catalogProfile.name,
        prompt: catalogProfile.description ?? '',
        models: [],
        limits: catalogProfile.disallowedTools && { disallowedTools: catalogProfile.disallowedTools },
      };
    }
    throw new Error2(
      ErrorCodes.REQUEST_INVALID,
      `Unknown custom role "${roleName}". Define it in the project Roles panel or omit role to use the default project-thread profile.`,
    );
  }

  private update(
    threadId: string,
    change: (current: ProjectThreadRecord) => ProjectThreadRecord,
    opts?: { readonly keepTime: boolean },
  ): void {
    const current = this.threadsById.get(threadId);
    if (current === undefined) return;
    const updatedAt = opts?.keepTime === true ? current.updatedAt : Date.now();
    this.threadsById.set(threadId, { ...change(current), updatedAt });
    this.touch(threadId);
  }

  private touch(threadId: string): void {
    this.changedThreads.add(threadId);
    this.scheduleAnnounce();
    void this.save();
  }

  private scheduleAnnounce(): void {
    if (this.announceScheduled) return;
    this.announceScheduled = true;
    queueMicrotask(() => {
      this.announceScheduled = false;
      if (this.disposed) return;
      const changed = [...this.changedThreads];
      this.changedThreads.clear();
      const { sessionId } = this.sessionCtx;
      for (const threadId of changed) this._onDidChangeThreads.fire({ sessionId, threadId });
      if (this.queueChanged) {
        this.queueChanged = false;
        this._onDidChangePendingMessages.fire();
      }
      const statuses = [...this.threadsById.values()].map((thread) => thread.status).toSorted();
      const counts = [this.activityAt, ...statuses].join();
      if (counts === this.lastCounts) return;
      this.lastCounts = counts;
      void this.save().then(
        () => this.announceProject('threads'),
        () => undefined,
      );
    });
  }

  private announceProjectAfterSave(area: ProjectChangeArea): void {
    queueMicrotask(() => {
      void this.save().then(
        () => this.announceProject(area),
        () => undefined,
      );
    });
  }

  private announceProject(area: ProjectChangeArea): void {
    const projectId = this.sessionProject.projectId;
    if (projectId === undefined || this.disposed) return;
    this.projectStore.notifyChange(projectId, [area]);
  }

  private save(): Promise<void> {
    this.saveRequested = true;
    if (this.saving === undefined) {
      this.saving = this.writePending().finally(() => {
        this.saving = undefined;
      });
      void trackPendingWrite(this.saving);
    }
    const saving = this.saving;
    saving.catch((error: unknown) => {
      this.log.warn('failed to save session threads.json', {
        sessionId: this.sessionCtx.sessionId,
        error: errorText(error),
      });
    });
    return saving;
  }

  private async writePending(): Promise<void> {
    await this.ready;
    if (this.sessionProject.projectId === undefined && this.threadsById.size === 0) {
      this.saveRequested = false;
      return;
    }
    this.ownsSession ||= !this.disposed && this.sessionLocks.tryHold(this.sessionCtx.sessionId);
    if (!this.ownsSession) {
      this.saveRequested = false;
      return;
    }
    while (this.saveRequested) {
      await Promise.resolve();
      this.saveRequested = false;
      await writeThreadsFile(this.threadsFilePath, this.fileContent());
    }
  }

  private fileContent(): StoredThreadsFile {
    return {
      version: THREADS_FILE_VERSION,
      sessionId: this.sessionCtx.sessionId,
      threads: [...this.threadsById.values()],
      ...(this.coordinatorUsage === undefined ? {} : { coordinatorUsage: this.coordinatorUsage }),
      ...(Object.keys(this.coordinator).length === 0 ? {} : { coordinator: this.coordinator }),
      pendingMessages: this.queues.allMessages(),
      queuedPrompts: this.queues.prompts(),
      queueOrder: this.queues.order(),
      placements: [...this.placements.values()],
      owedReports: this.owedReports,
      deletedUsage: this.deletedUsage,
      ...(this.activityAt === undefined ? {} : { activityAt: this.activityAt }),
      inherited: [...this.inherited],
      running: [...this.runtimes]
        .filter(([, { phase, promptOnly, stop, offline }]) =>
          phase === 'running' && promptOnly !== true && stop === undefined && offline === undefined,
        )
        .map(([threadId]) => threadId),
      resting: Object.fromEntries(
        [...this.runtimes].flatMap(([threadId, { rest }]) => (rest === undefined ? [] : [[threadId, rest]])),
      ),
    };
  }
}

function measureContext(handle: IAgentScopeHandle): ThreadContext | undefined {
  let limit: number | undefined;
  try {
    const { model } = handle.accessor.get(IAgentLoopService).resolveModelContext();
    limit = model.maxInputSize ?? model.maxContextSize;
  } catch {
    return undefined;
  }
  const tokens = handle.accessor.get(ISessionTokenCountingService).statusSize(agentContextOf(handle));
  return tokens > 0 ? contextWithLimit({ tokens }, limit) : undefined;
}

function contextWithLimit(
  context: Pick<ThreadContext, 'tokens'> | undefined,
  limit: number | undefined,
): ThreadContext | undefined {
  if (context === undefined || limit === undefined || limit <= 0) return undefined;
  return { tokens: context.tokens, limit };
}

/** Without a finished task the compaction was cancelled before it began. */
async function outcomeOf(task: FullCompactionTask | undefined): Promise<Pick<ThreadCompaction, 'state' | 'reason'>> {
  if (task === undefined) return { state: 'failed' };
  try {
    await task.promise;
    return { state: 'done' };
  } catch (error) {
    const stopped = task.abortController.signal.aborted && isAbortError(error);
    return stopped ? { state: 'failed' } : { state: 'failed', reason: errorText(error) };
  }
}

function queuedMessage(message: PendingProjectMessage): QueuedAgentInput {
  return {
    id: message.id,
    createdAt: message.createdAt,
    entry: projectMessageEntry(message, { steer: false }),
    message,
  };
}

function reminderEntry(text: string): UserMessage {
  return createUserMessage(wrapSystemReminder(text), {
    origin: { kind: 'injection', variant: 'project_thread' } as PromptOrigin,
  });
}

function isFromUser(entry: UserMessage): boolean {
  const origin = (entry.attributes?.origin as PromptOrigin | undefined) ?? { kind: 'user' };
  return USER_PROMPT_ORIGINS.has(origin.kind);
}

function waitsForUsageLimit(thread: Pick<ProjectThreadRecord, 'status' | 'waitReason'>): boolean {
  return thread.status === 'queued' && thread.waitReason?.kind === 'usage_limit';
}

/** A thread that cannot run even if a slot is free. */
function isBlocked(thread: Pick<ProjectThreadRecord, 'status' | 'waitReason'>): boolean {
  return waitsForUsageLimit(thread) || waitsOffline(thread) || (thread.status === 'queued' && thread.waitReason?.kind === 'disk');
}

function waitsOffline(thread: Pick<ProjectThreadRecord, 'status' | 'waitReason'>): boolean {
  return thread.status === 'queued' && thread.waitReason?.kind === 'offline';
}

/** The turn ended early, because a message arrived that the next turn takes up. */
function isHandedOver(outcome: TurnOutcome): boolean {
  return outcome.type === 'done' && ['notify', 'steered'].includes(outcome.cause?.reason ?? '');
}

/** The status the turn left behind, also when the thread is already busy with its next message. */
function reportedStatus(thread: ProjectThreadRecord, turn: ThreadTurnEnd): ProjectThreadStatus {
  if (thread.status !== 'working' && thread.waitReason?.kind !== 'slot') return thread.status;
  return turn.outcome === 'failed' ? 'failed' : turn.outcome === 'stopped' ? 'stopped' : 'idle';
}

function sumUsage(current: ThreadUsage | undefined, added: Omit<ThreadUsage, 'updatedAt'>): ThreadUsage {
  return {
    input: (current?.input ?? 0) + added.input,
    output: (current?.output ?? 0) + added.output,
    cacheRead: (current?.cacheRead ?? 0) + added.cacheRead,
    cacheCreation: (current?.cacheCreation ?? 0) + added.cacheCreation,
    turns: (current?.turns ?? 0) + added.turns,
    updatedAt: Date.now(),
  };
}

function nextNote(current: string | undefined, next: string | null | undefined): string | undefined {
  if (next === undefined) return current;
  return next === null ? undefined : normalizeOptionalString(next);
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

function errorText(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string') {
    return error.message;
  }
  return String(error);
}

function sameFolder(left: string, right: string): boolean {
  return left !== '' && right !== '' && sameDir(left, right);
}

function worktreeLabels(workspace: ThreadWorkspace | undefined): Record<string, string> {
  if (workspace?.kind !== 'worktree' || workspace.link !== 'attached') return {};
  return { [PROJECT_THREAD_WORKTREE_LABEL_KEY]: workspace.worktreeId };
}

function workspaceEnvironment(
  workspace: ThreadWorkspace | undefined,
): { readonly environmentId?: string; readonly environmentCwd?: string } {
  if (workspace?.kind === 'folder') return { environmentId: LOCAL_ENVIRONMENT_ID, environmentCwd: workspace.path };
  if (workspace?.kind !== 'worktree' || workspace.link !== 'attached') return {};
  return { environmentId: LOCAL_ENVIRONMENT_ID, environmentCwd: workspace.path };
}

function movedThinkingOf(
  chosen: { readonly thinking?: string; readonly moved?: string } | undefined,
): { readonly movedThinking?: MovedThinking } {
  if (chosen?.moved === undefined || chosen.thinking === undefined) return {};
  return { movedThinking: { requested: chosen.moved, used: chosen.thinking } };
}

function limitsOfRole({ access, tools, disallowedTools }: ProjectRoleEntry): RoleLimits | undefined {
  if (access === undefined && tools === undefined && disallowedTools === undefined) return undefined;
  return {
    ...(access === undefined ? {} : { access }),
    ...(tools === undefined ? {} : { tools }),
    ...(disallowedTools === undefined ? {} : { disallowedTools }),
  };
}

function threadModelOf(
  explicit: string | undefined,
  role: string | undefined,
  projectDefault: string | undefined,
  coordinator: string | undefined,
): Pick<ProjectModelRequest, 'model' | 'modelSetting'> {
  const model = normalizeOptionalString(explicit);
  if (model !== undefined) return { model };
  if (role !== undefined) return { model: role, modelSetting: 'role_model' };
  if (projectDefault !== undefined) return { model: projectDefault, modelSetting: 'default_thread_model' };
  return { model: coordinator, modelSetting: 'coordinator_model' };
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
): string {
  const sections: string[] = [];
  if (rolePrompt !== undefined && rolePrompt.length > 0) {
    sections.push(threadRoleBlock(rolePrompt));
  }
  sections.push(`# ${title}\n\n${brief}`);
  return sections.join('\n\n');
}

function extractLastAssistantSummary(handle: IAgentScopeHandle | undefined): string | undefined {
  if (handle === undefined) return undefined;
  const history = handle.accessor.get(IAgentLoopService).history();
  for (let index = history.length - 1; index >= 0; index -= 1) {
    const entry = history[index];
    if (entry?.role === 'user' && entry.origin?.kind !== 'injection') return undefined;
    if (entry === undefined || entry.role !== 'assistant') continue;
    const text = entry.content
      .filter((part): part is { readonly type: 'text'; readonly text: string } => part.type === 'text')
      .map((part) => part.text.trim())
      .filter((chunk) => chunk.length > 0)
      .join('\n')
      .trim();
    if (text.length === 0) continue;
    return text;
  }
  return undefined;
}
