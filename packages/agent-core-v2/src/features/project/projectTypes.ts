export const PROJECT_THREAD_PROFILE = 'project-thread';

export const PROJECT_THREAD_LABEL_KEY = 'project_thread';

export const PROJECT_THREAD_LABEL_VALUE = 'true';

export const PROJECT_THREAD_READ_ONLY_LABEL_KEY = 'project_read_only';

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

export const PROJECT_COORDINATOR_EXCLUDED_TOOLS: readonly string[] = [
  ...PROJECT_EXCLUDED_TOOLS,
  'Agent',
  'Bash',
  'mcp__desktop_browser__run',
];

export type ProjectFileKind = 'file' | 'link' | 'text';

export interface ProjectFileEntry {
  readonly id: string;
  readonly kind: ProjectFileKind;
  readonly name: string;
  readonly path: string;
  readonly content?: string;
  readonly size?: number;
  readonly mimeType?: string;
  readonly note?: string;
  readonly createdAt: number;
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
  readonly updatedAt: number;
}

export interface ProjectMemoryEntry {
  readonly file: string;
  readonly isIndex: boolean;
  readonly size: number;
  readonly updatedAt: number;
  readonly content?: string;
}

export interface ProjectRoleEntry {
  readonly name: string;
  readonly file: string;
  readonly description: string;
  readonly whenToUse?: string;
  readonly tools?: readonly string[];
  readonly disallowedTools?: readonly string[];
  readonly model?: string;
  readonly thinking?: string;
  readonly prompt: string;
  readonly raw: string;
  readonly updatedAt: number;
}

export interface KimiProjectMeta {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly workspaceId?: string;
  readonly workspacePath?: string;
  readonly coordinatorSessionId?: string;
  readonly defaultThreadModel?: string;
  readonly defaultThreadThinking?: string;
  readonly maxConcurrentThreads?: number;
  readonly authorizedPaths?: readonly string[];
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
  readonly outputsDir: string;
  readonly rolesDir: string;
}

export interface ProjectSnapshot {
  readonly meta: KimiProjectMeta;
  readonly paths: ProjectDirectoryPaths;
  readonly instructions: string;
  readonly memory: readonly ProjectMemoryEntry[];
  readonly memoryIndexContent: string;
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
  | 'deleted';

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

export type ProjectThreadStatus = 'working' | 'waiting_on_you' | 'idle' | 'done';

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

export interface ProjectThreadRecord {
  readonly id: string;
  readonly title: string;
  readonly brief: string;
  readonly role?: string;
  readonly rolePrompt?: string;
  readonly readOnly?: boolean;
  readonly disallowedTools?: readonly string[];
  readonly status: ProjectThreadStatus;
  readonly statusNote?: string;
  readonly lastSummary?: string;
  readonly turnProgress?: readonly TurnProgressItem[];
  readonly wrapUp?: ThreadWrapUp;
  readonly model?: string;
  readonly thinking?: string;
  readonly createdAt: number;
  readonly updatedAt: number;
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
  readonly createdAt: number;
}

export interface PendingProjectMessage extends ProjectMessageRecord {
  readonly fromLabel: string;
  readonly targetLabel: string;
}

export interface ProjectThreadsChangedEvent {
  readonly sessionId: string;
  readonly threadId?: string;
}
