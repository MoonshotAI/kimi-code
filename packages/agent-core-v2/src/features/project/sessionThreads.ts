import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import type { IAgentScopeHandle } from '#/_base/di/scope';
import type { Event } from '#/_base/event';
import type { SubmitManualCompactionAck } from '#/features/compaction/fullCompaction';

import type { ProjectModelFallback } from './projectModels';
import type {
  PendingProjectMessage,
  ProjectThreadPullRequestSummary,
  ProjectThreadRecord,
  ProjectThreadsChangedEvent,
  ProjectThreadStatus,
  RoleLimits,
  ThreadPermissionMode,
  ThreadWorkspace,
  ThreadWrapUp,
  TurnProgressItem,
} from './projectTypes';

export interface CreateProjectThreadInput {
  readonly title: string;
  readonly brief: string;
  readonly model?: string;
  readonly thinking?: string;
  readonly role?: string;
  readonly rolePrompt?: string;
  readonly disallowedTools?: readonly string[];
  readonly autoStart?: boolean;
  readonly worktree?: boolean;
  readonly base?: string;
  readonly branch?: string;
  readonly includeUncommitted?: boolean;
}

/** Where the coordinator moves a thread. */
export type ThreadMoveDestination =
  | {
      readonly kind: 'worktree';
      readonly base?: string;
      readonly branch?: string;
      readonly includeUncommitted?: boolean;
    }
  | { readonly kind: 'main' }
  /** A folder that the user trusts already; the caller checks it. */
  | { readonly kind: 'folder'; readonly path: string };

export type ThreadMoveResult =
  /** `waits`: the thread finishes its present step first and then goes on in the new folder by itself. */
  | {
      readonly kind: 'moved';
      readonly thread: ProjectThreadRecord;
      readonly from: ThreadWorkspace;
      readonly waits: boolean;
      readonly notes: readonly string[];
    }
  /** Leaving the main folder with its uncommitted changes needs the user's word on copying them. */
  | { readonly kind: 'uncommitted'; readonly files: readonly string[] };

/** A thinking level outside the range of the role was moved to the nearest end. */
export interface MovedThinking {
  readonly requested: string;
  readonly used: string;
}

export interface ConfiguredProjectThread extends ProjectThreadRecord {
  readonly movedThinking?: MovedThinking;
}

/** modelFallback is only told here; the stored setting stays as it is. */
export interface CreatedProjectThread extends ConfiguredProjectThread {
  readonly modelFallback?: ProjectModelFallback;
}

export interface ConfigureProjectThreadInput {
  readonly title?: string;
  readonly model?: string;
  readonly thinking?: string;
  readonly role?: string;
  readonly rolePrompt?: string;
  readonly disallowedTools?: readonly string[];
  readonly status?: ProjectThreadStatus;
  readonly statusNote?: string | null;
  /** Only the user sets it; null lets the thread follow the project chat again. */
  readonly permissionMode?: ThreadPermissionMode | null;
  /** The thinking level must stay in the range of the role; the user may choose any. */
  readonly keepInRange?: boolean;
}

export interface CompactProjectThreadInput {
  readonly instruction?: string;
  readonly promptId?: string;
  readonly by: 'user' | 'coordinator';
}

export type DeliveredAs = 'turn' | 'steer' | 'queue';

export interface ISessionThreadsService {
  readonly _serviceBrand: undefined;

  readonly ready: Promise<void>;
  readonly onDidChangeThreads: Event<ProjectThreadsChangedEvent>;
  readonly onDidChangePullRequests: Event<ProjectThreadsChangedEvent>;

  list(): Promise<readonly ProjectThreadRecord[]>;
  get(threadId: string): Promise<ProjectThreadRecord | undefined>;
  create(input: CreateProjectThreadInput): Promise<CreatedProjectThread>;
  configure(threadId: string, patch: ConfigureProjectThreadInput): Promise<ConfiguredProjectThread>;
  stop(
    threadId: string,
    opts?: {
      readonly reason?: string;
      readonly markDone?: boolean;
      readonly by?: 'user' | 'coordinator';
    },
  ): Promise<ProjectThreadRecord>;
  /**
   * Starts to compact the conversation of a thread and returns at once. It is no turn: it changes no status and
   * takes no slot; what arrives meanwhile waits and then starts the thread. The coordinator may only compact a
   * thread that has nothing to do; for the user it waits for the running turn.
   */
  compact(threadId: string, input: CompactProjectThreadInput): Promise<SubmitManualCompactionAck>;
  /** The share of the context window in use, in whole percent. */
  contextPercent(threadId: string): number | undefined;
  isCompacting(threadId: string): boolean;
  continueInterrupted(threadIds?: readonly string[]): Promise<readonly ProjectThreadRecord[]>;
  retry(threadId: string): Promise<ProjectThreadRecord>;
  /** Lets a coordinator that waits for a connection try again now; false when it does not wait. */
  retryCoordinator(): boolean;
  /**
   * Moves a thread to another folder. A running thread finishes its present step and goes on there; an idle one moves
   * at once. It keeps its conversation, and a move never deletes anything. A failed move leaves it where it was.
   */
  move(threadId: string, destination: ThreadMoveDestination): Promise<ThreadMoveResult>;
  setBrowserState(threadId: string, state: ProjectThreadRecord['browser'] | undefined): Promise<void>;
  delete(threadId: string): Promise<void>;
  /** For a project that is being deleted: ends all work of the chat, tells nobody, and empties every queue. */
  stopAll(): Promise<void>;

  ensureLiveAgent(threadId: string): Promise<IAgentScopeHandle>;
  /** `intro` replaces the stored one when given and is kept when left out. */
  updateTurnProgress(threadId: string, items: readonly TurnProgressItem[], intro?: string): Promise<void>;
  recordWrapUp(
    threadId: string,
    wrapUp: ThreadWrapUp,
    status?: ProjectThreadStatus,
  ): Promise<void>;
  updateStatus(
    threadId: string,
    status: ProjectThreadStatus,
    opts?: { readonly statusNote?: string | null; readonly lastSummary?: string },
  ): Promise<void>;
  /**
   * Shows that the thread or one of its helpers waits for an answer. When every question is answered, the thread
   * works on or goes back to the state it had before.
   */
  showQuestions(threadId: string): Promise<void>;
  /** The thread that an agent works for: the thread itself, or the one whose helper it is. */
  threadIdOf(agentId: string): string | undefined;
  /** The mode that applies to a thread and its helpers now. */
  permissionModeOf(threadId: string): ThreadPermissionMode;
  /** What the role of a thread allows during its present turn; nothing when the role cannot be read. */
  roleLimitsOf(threadId: string): Promise<RoleLimits>;
  getSync(threadId: string): ProjectThreadRecord | undefined;
  /** Live PR/MR summaries for the thread's bound links from the in-memory cache; undefined when it has none. */
  pullRequestsOf(threadId: string): readonly ProjectThreadPullRequestSummary[] | undefined;
  /** Starts background refreshes of stale bound PR/MR statuses without waiting for them. */
  refreshPullRequests(): void;

  /** Messages between the coordinator and its threads that no turn has picked up yet. */
  readonly onDidChangePendingMessages: Event<void>;
  pendingMessages(targetAgentId?: string): readonly PendingProjectMessage[];
  /** Queues a message for `message.to` and starts the receiver as soon as it may run. */
  deliver(message: PendingProjectMessage): Promise<DeliveredAs>;
  /** Puts a waiting message into the receiver's running turn. */
  deliverNow(messageId: string): Promise<void>;
  /** True while a thread waits for something that lets it start without the user; the session must stay open. */
  startsByItself(): boolean;
  /** For the coordinator: where the thread works and who shares the main folder. */
  folderSummary(threadId: string): string;
}

export const ISessionThreadsService: ServiceIdentifier<ISessionThreadsService> =
  createDecorator<ISessionThreadsService>('sessionThreadsService');
