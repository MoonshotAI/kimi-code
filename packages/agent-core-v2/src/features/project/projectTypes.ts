import type { ContentPart } from '@moonshot-ai/core/llm/message';

export const PROJECT_THREAD_PROFILE = 'project-thread';

export const PROJECT_THREAD_LABEL_KEY = 'project_thread';

export const PROJECT_THREAD_LABEL_VALUE = 'true';

/** What a thread asks in auto mode goes to the coordinator, who can answer; other agents have nobody to ask then. */
export function isProjectThreadAgent(
  meta: { readonly labels?: Readonly<Record<string, string>> } | undefined,
): boolean {
  return meta?.labels?.[PROJECT_THREAD_LABEL_KEY] === PROJECT_THREAD_LABEL_VALUE;
}

export const FORMER_PROJECT_SESSION_KEY = 'former_kimi_project_id';

export const PROJECT_THREAD_TITLE_LABEL_KEY = 'project_thread_title';

export const PROJECT_MEMORY_INDEX_FILE = 'MEMORY.md';

export const PROJECT_MEMORY_MAX_LINES = 200;

export const PROJECT_MEMORY_MAX_BYTES = 25 * 1024;

export const PROJECT_WORKSPACE_EXTRA_DIRS_SOURCE = 'kimi-project';

export const PROJECT_EXCLUDED_TOOLS: readonly string[] = [
  'TodoList',
  'ExitPlanMode',
  'AgentSwarm',
  'CreateGoal',
  'GetGoal',
  'SetGoalBudget',
  'UpdateGoal',
  'TowerExec',
];

export const PROJECT_META_VERSION = 2;

export const THREADS_FILE_VERSION = 2;

export const PROJECT_THREAD_ROLE_LABEL_KEY = 'project_role';

export const PROJECT_THREAD_WORKTREE_LABEL_KEY = 'project_worktree_id';

export type ProjectColor =
  | 'blue'
  | 'indigo'
  | 'violet'
  | 'pink'
  | 'rose'
  | 'green'
  | 'teal'
  | 'grey'
  | 'red'
  | 'sky'
  | 'lime'
  | 'yellow'
  | 'amber'
  | 'orange'
  | 'brown'
  | 'slate';

export type ProjectIconId = string;

export type ProjectWorktreeMode = 'never' | 'coordinator' | 'always';

export interface ProjectWorktreeSettings {
  readonly mode: ProjectWorktreeMode;
  readonly dir?: string;
  readonly reuse: boolean;
  readonly maxSpares: number;
  readonly spareTtlDays: number;
}

export interface ProjectNotificationSettings {
  readonly enabled: boolean;
  readonly coordinator: boolean;
  readonly threads: 'needs_you' | 'needs_you_or_finished' | 'never';
}

export type ProjectFileKind = 'file' | 'folder' | 'link' | 'text';

export interface ProjectFileEntry {
  readonly id: string;
  readonly kind: ProjectFileKind;
  readonly name: string;
  readonly path: string;
  readonly content?: string;
  readonly size?: number;
  readonly mimeType?: string;
  readonly note?: string;
  readonly missing?: boolean;
  readonly childCount?: number;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface ProjectFolderEntry {
  readonly name: string;
  readonly path: string;
  readonly isDirectory: boolean;
  readonly size?: number;
  readonly mimeType?: string;
  readonly childCount?: number;
  readonly updatedAt: number;
}

export type ProjectPathAccessStatus =
  | 'granted'
  | 'outside_workspace'
  | 'os_permission_denied'
  | 'not_found';

export interface ProjectPathAccessInspection {
  readonly path: string;
  readonly status: ProjectPathAccessStatus;
  readonly readable: boolean;
}

export interface ProjectOutputEntry {
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly absolutePath: string;
  readonly size: number;
  readonly mimeType?: string;
  /** The thread that last wrote the file; unknown for older files and those of the coordinator or the user. */
  readonly threadId?: string;
  readonly updatedAt: number;
}

/** A file or folder in the project's outcome folder. */
export interface ProjectOutcomeEntry {
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly kind: 'file' | 'folder';
  readonly note?: string;
  /** The agent that added it; absent for what the user put there. */
  readonly by?: string;
  readonly addedAt: number;
  /** When it was last replaced, if it was. */
  readonly replacedAt?: number;
  /** Where the original is: its path in the repository when it is there. Absent for a text, and when not known. */
  readonly copiedFrom?: string;
  /** Handed in as a text, not copied. */
  readonly writtenAsText?: boolean;
  /** Of a folder: all files in it when it was added, with `size` as their total size. */
  readonly fileCount?: number;
  readonly size?: number;
  readonly mimeType?: string;
  readonly childCount?: number;
}

export interface ProjectMemoryEntry {
  readonly file: string;
  readonly isIndex: boolean;
  readonly size: number;
  readonly updatedAt: number;
  readonly content?: string;
}

/** One entry of a role's model list. The levels are thinking efforts of that model; without them it uses its default. */
export interface ProjectRoleModel {
  readonly model: string;
  readonly from?: string;
  readonly to?: string;
}

export type ProjectToolGroup = 'read' | 'edit' | 'commands' | 'browser' | 'web' | 'helpers';

/** What the threads of a role may use. A server that is not named follows `newServers`. */
export interface ProjectRoleAccess {
  readonly off: readonly ProjectToolGroup[];
  /** Single tools that are off, by name, besides the groups in `off`; absent when there are none. */
  readonly offTools?: readonly string[];
  /** By the name of the MCP server; a list names the tools that are allowed. */
  readonly servers: Readonly<Record<string, 'all' | 'none' | readonly string[]>>;
  readonly newServers: boolean;
}

/** What a role file says about tools; `tools` is the list of allowed tools that some files have. */
export interface RoleLimits {
  readonly access?: ProjectRoleAccess;
  readonly tools?: readonly string[];
  readonly disallowedTools?: readonly string[];
}

export interface ProjectRoleEntry {
  readonly id: string;
  readonly name: string;
  readonly file: string;
  readonly description: string;
  readonly whenToUse?: string;
  readonly icon?: ProjectIconId;
  readonly color?: ProjectColor;
  readonly tools?: readonly string[];
  readonly disallowedTools?: readonly string[];
  /** Tried in order; empty means the same model as the project. */
  readonly models: readonly ProjectRoleModel[];
  /** The first entry of `models`. */
  readonly model?: string;
  /** The highest level of the first entry. */
  readonly thinking?: string;
  /** Absent: everything, new servers included. */
  readonly access?: ProjectRoleAccess;
  /** The choice of tools in the file makes no sense, so `access` allows nothing. */
  readonly accessUnreadable?: true;
  readonly prompt: string;
  readonly raw: string;
  readonly updatedAt: number;
}

export interface RoleFieldChange {
  readonly field: 'name' | 'whenToUse' | 'models' | 'tools' | 'model' | 'thinking' | 'prompt' | 'icon' | 'color';
  readonly before?: string;
  readonly after?: string;
}

export interface WriteProjectRoleResult {
  readonly role: ProjectRoleEntry;
  readonly created: boolean;
  readonly changes: readonly RoleFieldChange[];
}

export interface KimiProjectMeta {
  readonly version: typeof PROJECT_META_VERSION;
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly icon?: ProjectIconId;
  readonly color?: ProjectColor;
  readonly workspaceId?: string;
  readonly workspacePath?: string;
  readonly coordinatorSessionId?: string;
  /** Tried in order, like those of a role; empty means the app's default model. */
  readonly coordinatorModels: readonly ProjectRoleModel[];
  /** The first entry of `coordinatorModels`. */
  readonly coordinatorModel?: string;
  /** The highest level of that entry, or a level without a model. */
  readonly coordinatorThinking?: string;
  /** For threads whose role lists no models; empty means those of the coordinator. */
  readonly defaultThreadModels: readonly ProjectRoleModel[];
  readonly defaultThreadModel?: string;
  readonly defaultThreadThinking?: string;
  readonly maxConcurrentThreads?: number;
  readonly continueAfterLimitReset?: boolean;
  readonly authorizedPaths?: readonly string[];
  readonly revokedPaths?: readonly string[];
  readonly notifications?: ProjectNotificationSettings;
  readonly worktree?: ProjectWorktreeSettings;
  readonly archivedAt?: number;
  readonly files: readonly ProjectFileEntry[];
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface ProjectDirectoryPaths {
  readonly rootDir: string;
  readonly projectFile: string;
  readonly instructionsFile: string;
  readonly memoryDir: string;
  readonly memoryIndexFile: string;
  readonly filesDir: string;
  /** What the user sees under Outcome; agents add to it with AddToOutcome only. */
  readonly outcomeDir: string;
  /** Where agents of earlier versions wrote their results. */
  readonly outputsDir: string;
  readonly rolesDir: string;
  readonly setupScriptFile: string;
  readonly cleanupScriptFile: string;
  readonly worktreesFile: string;
  readonly approvalsDir: string;
}

export interface ProjectScriptAuthor {
  readonly threadId: string;
  readonly title: string;
}

export interface ProjectScriptChange extends ProjectScriptAuthor {
  readonly at: number;
}

export interface ProjectSnapshot {
  readonly meta: KimiProjectMeta;
  readonly paths: ProjectDirectoryPaths;
  readonly instructions: string;
  readonly memory: readonly ProjectMemoryEntry[];
  readonly memoryIndexContent: string;
  readonly outcome: readonly ProjectOutcomeEntry[];
  readonly outputs: readonly ProjectOutputEntry[];
  readonly roles: readonly ProjectRoleEntry[];
}

export type ProjectChangeArea =
  | 'created'
  | 'meta'
  | 'instructions'
  | 'memory'
  | 'files'
  | 'outputs'
  | 'roles'
  | 'deleted'
  | 'threads'
  | 'worktrees'
  | 'scripts'
  | 'usage';

export interface ProjectChangedEvent {
  readonly projectId: string;
  readonly areas: readonly ProjectChangeArea[];
}

export interface ProjectContentFingerprint {
  readonly metaHash: string;
  readonly instructionsHash: string;
  readonly memoryHash: string;
  readonly filesHash: string;
  readonly rolesHash: string;
}

export type ProjectThreadStatus =
  | 'working'
  | 'waiting_on_you'
  | 'idle'
  | 'done'
  | 'failed'
  | 'stopped'
  | 'interrupted'
  | 'queued';

export type ThreadWaitReason =
  | { readonly kind: 'slot' }
  | { readonly kind: 'disk'; readonly neededBytes?: number }
  | { readonly kind: 'usage_limit'; readonly resumeAt?: number }
  | { readonly kind: 'worktree'; readonly step: 'creating' | 'setup' }
  /** No model can be reached. The turn goes on by itself when one can. */
  | { readonly kind: 'offline'; readonly retryAt?: number };

export interface ThreadTurnEnd {
  readonly outcome: 'completed' | 'failed' | 'stopped' | 'interrupted' | 'blocked';
  readonly reason?: string;
  readonly by?: 'user' | 'coordinator' | 'app';
  readonly stepIndex?: number;
  readonly stepCount?: number;
  /** The number of the turn in the thread's transcript. */
  readonly turnNumber?: number;
  readonly at: number;
}

export type ThreadWorkspace =
  | { readonly kind: 'main'; readonly path: string }
  /** A folder outside the project's repository that the coordinator moved the thread to; it works there directly. */
  | { readonly kind: 'folder'; readonly path: string }
  | {
      readonly kind: 'worktree';
      readonly worktreeId: string;
      readonly path: string;
      readonly branch?: string;
      readonly baseRef: string;
      readonly baseCommit: string;
      readonly link: 'attached' | 'released' | 'missing';
    };

/** The folder a thread has for itself, outside the main folder: its worktree or another folder. */
export function ownFolderOf(workspace: ThreadWorkspace | undefined): string | undefined {
  return workspace?.kind === 'worktree' || workspace?.kind === 'folder' ? workspace.path : undefined;
}

export interface ThreadUsage {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheCreation: number;
  readonly turns: number;
  readonly updatedAt: number;
}

/** Files of the main folder that a thread changed during its turn although it should have left them alone. */
export interface ThreadMainFolderChanges {
  readonly files: readonly string[];
  readonly at: number;
}

/** How much of the model's context window the conversation of a thread takes. */
export interface ThreadContext {
  readonly tokens: number;
  readonly limit: number;
}

/** A compaction that the coordinator started. */
export interface ThreadCompaction {
  readonly id: string;
  readonly state: 'running' | 'done' | 'failed';
  readonly reason?: string;
  readonly at: number;
}

export interface ThreadBrowserState {
  readonly browserId: string;
  readonly url?: string;
  readonly activity?: string;
  readonly control: 'thread' | 'user';
}

export interface ProjectThreadCounts {
  readonly waitingOnYou: number;
  readonly working: number;
  readonly queued: number;
  readonly idle: number;
  readonly done: number;
  readonly failed: number;
  readonly stopped: number;
  readonly interrupted: number;
}

/** What the list of projects shows about the chat of a project, also while that chat is closed. */
export interface ProjectActivity {
  readonly counts: ProjectThreadCounts;
  /** The last start or end of a turn, or message of the user; absent when nothing happened yet. */
  readonly lastActivityAt?: number;
  /** The last finished turn of each thread that is not marked as done, newest first, at most 20. */
  readonly recentFinishes: readonly { readonly threadId: string; readonly at: number }[];
  readonly coordinator?: Pick<CoordinatorRecord, 'modelSwitches' | 'waitReason'>;
}

export interface ProjectUsage {
  readonly threadsDone: number;
  readonly filesMade: number;
  readonly total: ThreadUsage;
  readonly coordinator: ThreadUsage;
  readonly threads: readonly {
    readonly sessionId: string;
    readonly threadId: string;
    readonly title: string;
    readonly role?: string;
    readonly roleName?: string;
    readonly status: ProjectThreadStatus;
    readonly usage: ThreadUsage;
  }[];
  readonly roles: readonly {
    readonly role: string | null;
    /** The name when a thread last got the role, for a role that was deleted since. */
    readonly roleName?: string;
    readonly threads: number;
    readonly usage: ThreadUsage;
  }[];
}

/** Tokens used on one local day. */
export interface ProjectDailyUsage {
  /** YYYY-MM-DD in `timeZone` of the report. */
  readonly date: string;
  readonly input: number;
  readonly output: number;
  readonly cacheCreation: number;
  readonly cacheRead: number;
}

export interface ProjectDailyUsageReport {
  readonly timeZone: string;
  /** Days with use, oldest first; together they make the total of `ProjectUsage`. */
  readonly days: readonly ProjectDailyUsage[];
}

export type TurnProgressStatus = 'pending' | 'in_progress' | 'completed';

export interface TurnProgressItem {
  readonly content: string;
  readonly status: TurnProgressStatus;
}

export interface ThreadWrapUp {
  readonly recap: string;
  readonly ask?: string;
  readonly updatedAt: number;
}

/** A model that is out of quota. */
export interface ModelLimit {
  readonly until: number;
  /** When the limit was hit. */
  readonly at: number;
  /** The provider named the time; otherwise the app chose it. */
  readonly named?: true;
}

/** A model that was left because it failed. */
export interface ModelPause {
  /** Before that it is not tried again on the way back to the top of the list. */
  readonly until: number;
  /** How often it failed since it last finished a turn. */
  readonly failures: number;
}

/** A thread or the coordinator went on with another model of its list; `restored`: back with an earlier one. */
export interface ThreadModelSwitch {
  readonly from: string;
  readonly to: string;
  readonly reason: 'quota' | 'unavailable' | 'failed' | 'restored';
  readonly at: number;
  /** When the first model may be used again, if its provider said so. */
  readonly resetsAt?: number;
}

export type ThreadPermissionMode = 'yolo' | 'auto';

/** Which model an agent uses and how it got it. */
export interface ModelUse {
  readonly model?: string;
  readonly thinking?: string;
  /** Newest last, at most 20. */
  readonly modelSwitches?: readonly ThreadModelSwitch[];

  // The rest is only for the engine and not sent to clients.

  /** The entry of the list that gave the model; null: the model was chosen otherwise. Absent in older files. */
  readonly roleModel?: string | null;
  /** The level that was asked for; another model of the list gets it too, if it has it. */
  readonly requestedThinking?: string;
  /** By model id. */
  readonly modelLimits?: Readonly<Record<string, ModelLimit>>;
  /** By model id: those that were left and when they may be tried again. */
  readonly modelPauses?: Readonly<Record<string, ModelPause>>;
}

/** What the project says about the models of its coordinator. */
export interface CoordinatorSetting {
  readonly models: readonly ProjectRoleModel[];
  readonly thinking?: string;
}

/** What is stored about the coordinator beside its conversation. */
export interface CoordinatorRecord extends ModelUse {
  /** The one that the chat last took over; it may have changed while the chat was closed. */
  readonly setting?: CoordinatorSetting;
  /** Set while its turn waits for a connection. */
  readonly waitReason?: ThreadWaitReason;
}

export type ProjectThreadPullRequestState = 'open' | 'draft' | 'merged' | 'closed';

export interface ProjectThreadPullRequestLink {
  readonly url: string;
  readonly kind: 'pr' | 'mr';
  readonly number: number;
}

export interface ProjectThreadPullRequestSummary extends ProjectThreadPullRequestLink {
  readonly title?: string;
  readonly state: ProjectThreadPullRequestState | null;
}

export interface ProjectThreadRecord extends ModelUse {
  readonly id: string;
  readonly title: string;
  readonly brief: string;
  readonly role?: string;
  readonly roleName?: string;
  readonly rolePrompt?: string;
  readonly disallowedTools?: readonly string[];
  readonly status: ProjectThreadStatus;
  readonly statusNote?: string;
  readonly lastSummary?: string;
  readonly waitReason?: ThreadWaitReason;
  readonly lastTurn?: ThreadTurnEnd;
  readonly turnProgress?: readonly TurnProgressItem[];
  /** The sentence above the steps of the current turn: what the thread is doing. */
  readonly turnIntro?: string;
  readonly wrapUp?: ThreadWrapUp;
  /** The user's own choice; absent while the thread follows the project chat. */
  readonly permissionMode?: ThreadPermissionMode;
  readonly workspace?: ThreadWorkspace;
  readonly mainFolderChanges?: ThreadMainFolderChanges;
  readonly usage?: ThreadUsage;
  readonly browser?: ThreadBrowserState;
  /** Bound PR/MR identities only; their live status stays in memory and never touches updatedAt. */
  readonly linkedPullRequests?: readonly ProjectThreadPullRequestLink[];
  /** Absent while nothing was measured or the model has no known limit. */
  readonly context?: ThreadContext;
  readonly compactions?: readonly ThreadCompaction[];

  // The rest is only for the engine and not sent to clients.

  /** While the thread waits for a usage limit: the models that failed in the turn it waits to go on with. */
  readonly failedModels?: readonly string[];
  /** What the role allowed at the last turn; stays when the role is deleted. */
  readonly roleLimits?: RoleLimits;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface ProjectMessageReport {
  readonly status: ProjectThreadStatus;
  readonly outcome: ThreadTurnEnd['outcome'];
  readonly reason?: string;
  readonly stepIndex?: number;
  readonly stepCount?: number;
  readonly turnNumber?: number;
  readonly branch?: string;
  /** The report as the UI shows it, when it differs from what the model got: the whole answer, without the results. */
  readonly fullContent?: string;
  /** What the thread added to Outcome in this turn, or pinned in an earlier version; the UI shows them as files to open below the report. */
  readonly pins?: readonly ProjectReportPin[];
}

export interface ProjectReportPin {
  readonly name: string;
  readonly path: string;
  readonly kind: 'file' | 'folder';
}

export interface ProjectMessageRecord {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly summary: string;
  readonly content: string;
  readonly delivery: 'turn' | 'steer';
  readonly forwarded?: boolean;
  readonly note?: string;
  /** For a forwarded message: the end of what the coordinator had said before the user wrote it. */
  readonly replyTo?: string;
  readonly report?: ProjectMessageReport;
  readonly recipients?: readonly string[];
  readonly createdAt: number;
}

export interface PendingProjectMessage extends ProjectMessageRecord {
  readonly fromLabel: string;
  readonly targetLabel: string;
  /** Media and file notices that came with a forwarded message; media are references into the session where the app can make them. */
  readonly attachments?: readonly ContentPart[];
}

export interface PersistedQueuedPrompt {
  readonly agentId: string;
  readonly promptId: string;
  readonly createdAt: number;
  readonly prompt: unknown;
}

export interface ThreadsFileV2 {
  version: typeof THREADS_FILE_VERSION;
  threads: ProjectThreadRecord[];
  coordinatorUsage?: ThreadUsage;
  coordinator?: CoordinatorRecord;
  pendingMessages?: PendingProjectMessage[];
  queuedPrompts?: PersistedQueuedPrompt[];
}

export interface ProjectThreadsChangedEvent {
  readonly sessionId: string;
  readonly threadId?: string;
}
