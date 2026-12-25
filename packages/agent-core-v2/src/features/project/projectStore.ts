import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import type { IDisposable } from '#/_base/di/lifecycle';
import type { Event } from '#/_base/event';

import type {
  ProjectActivity,
  ProjectChangeArea,
  ProjectChangedEvent,
  ProjectColor,
  ProjectContentFingerprint,
  ProjectDirectoryPaths,
  ProjectFileEntry,
  ProjectFolderEntry,
  ProjectIconId,
  ProjectMemoryEntry,
  KimiProjectMeta,
  ProjectNotificationSettings,
  ProjectOutputEntry,
  ProjectPathAccessInspection,
  ProjectRoleAccess,
  ProjectRoleEntry,
  ProjectRoleModel,
  ProjectScriptAuthor,
  ProjectScriptChange,
  ProjectSnapshot,
  ProjectThreadCounts,
  ProjectUsage,
  ProjectDailyUsageReport,
  ProjectWorktreeSettings,
  WriteProjectRoleResult,
} from './projectTypes';
import type { RoleAccessChange } from './roleFields';
import type { ProjectScriptKind } from './projectWorktrees';

export interface CreateProjectInput {
  readonly name: string;
  readonly description?: string;
  readonly workspaceId?: string;
  readonly workspacePath: string;
  readonly coordinatorSessionId?: string;
  readonly defaultThreadModels?: readonly ProjectRoleModel[];
  readonly defaultThreadModel?: string;
  readonly defaultThreadThinking?: string;
  readonly maxConcurrentThreads?: number;
  readonly instructions?: string;
  readonly coordinatorModels?: readonly ProjectRoleModel[];
  readonly coordinatorModel?: string;
  readonly coordinatorThinking?: string;
  readonly locale?: string;
}

export interface UpdateProjectInput {
  readonly name?: string;
  readonly description?: string;
  readonly workspaceId?: string | null;
  readonly workspacePath?: string;
  readonly coordinatorSessionId?: string | null;
  /** Replaces the whole list; empty clears it. */
  readonly defaultThreadModels?: readonly ProjectRoleModel[];
  /** The short form replaces the list by one entry. */
  readonly defaultThreadModel?: string | null;
  readonly defaultThreadThinking?: string | null;
  readonly maxConcurrentThreads?: number | null;
  readonly icon?: ProjectIconId | null;
  readonly color?: ProjectColor | null;
  readonly coordinatorModels?: readonly ProjectRoleModel[];
  readonly coordinatorModel?: string | null;
  readonly coordinatorThinking?: string | null;
  readonly continueAfterLimitReset?: boolean;
  readonly notifications?: ProjectNotificationSettings;
  readonly worktree?: Partial<ProjectWorktreeSettings>;
  readonly archived?: boolean;
}

export type AddProjectContextItemInput =
  | {
      readonly kind: 'file';
      readonly path: string;
      readonly name?: string;
      readonly note?: string;
    }
  | {
      readonly kind: 'folder';
      readonly path: string;
      readonly name?: string;
      readonly note?: string;
    }
  | {
      readonly kind: 'link';
      readonly path: string;
      readonly name?: string;
      readonly note?: string;
    }
  | {
      readonly kind: 'text';
      readonly content: string;
      readonly name?: string;
      readonly path?: string;
      readonly note?: string;
    };

export interface AddUploadedProjectFileInput {
  readonly name: string;
  readonly bytes: Uint8Array;
  readonly mimeType?: string;
  readonly note?: string;
}

export interface AddWorkspaceProjectFileInput {
  readonly path: string;
  readonly name?: string;
  readonly note?: string;
}

export interface UpdateProjectFileInput {
  readonly name?: string;
  readonly note?: string;
}

export interface WriteProjectRoleInput {
  readonly name?: string;
  readonly icon?: ProjectIconId;
  readonly color?: ProjectColor;
  readonly description?: string;
  readonly whenToUse?: string;
  readonly tools?: readonly string[];
  readonly disallowedTools?: readonly string[];
  /** Replaces the whole list; empty means the same model as the project. */
  readonly models?: readonly ProjectRoleModel[];
  readonly model?: string;
  readonly thinking?: string;
  /** null allows everything again. */
  readonly access?: ProjectRoleAccess | null;
  /** Changes only what it names; not together with `access`. */
  readonly accessChange?: RoleAccessChange;
  readonly prompt?: string;
  readonly raw?: string;
}

export interface ResolvedProjectFileContent {
  readonly id: string;
  readonly name: string;
  readonly absolutePath?: string;
  readonly textContent?: string;
  readonly mimeType: string;
  readonly size: number;
  readonly source: 'file' | 'text' | 'output';
}

export interface ReviewedInstructions {
  readonly text: string;
  /** The text is what the user last saved through the app. */
  readonly verified: boolean;
}

export interface ProjectDeleteParticipant {
  readonly prepare?: (projectId: string) => Promise<void>;
  readonly finish?: (projectId: string) => Promise<void>;
}

export interface IProjectStoreService {
  readonly _serviceBrand: undefined;

  readonly projectsDir: string;
  readonly onDidChangeProject: Event<ProjectChangedEvent>;

  pathsOf(projectId: string): ProjectDirectoryPaths;
  list(): Promise<readonly KimiProjectMeta[]>;
  get(projectId: string): Promise<KimiProjectMeta | undefined>;
  getSnapshot(projectId: string): Promise<ProjectSnapshot | undefined>;
  create(input: CreateProjectInput): Promise<KimiProjectMeta>;
  update(projectId: string, patch: UpdateProjectInput): Promise<KimiProjectMeta>;
  delete(projectId: string): Promise<void>;
  registerDeleteParticipant(participant: ProjectDeleteParticipant): IDisposable;
  wasDeleted(projectId: string): Promise<boolean>;

  readInstructions(projectId: string): Promise<string>;
  writeInstructions(projectId: string, content: string): Promise<void>;
  /**
   * Records the present Instructions as the user's own, once, for a project that was made before the app kept such a
   * record. Call it when the project opens, before its agents run.
   */
  adoptInstructions(projectId: string): Promise<void>;
  instructionsForReview(projectId: string): Promise<ReviewedInstructions>;

  listMemory(
    projectId: string,
    opts?: { readonly includeContent?: boolean },
  ): Promise<readonly ProjectMemoryEntry[]>;
  readMemory(
    projectId: string,
    file: string,
  ): Promise<{ readonly file: string; readonly content: string; readonly isIndex: boolean; readonly updatedAt: number }>;
  writeMemory(projectId: string, file: string, content: string): Promise<ProjectMemoryEntry>;
  deleteMemory(projectId: string, file: string): Promise<void>;

  listRoles(projectId: string): Promise<readonly ProjectRoleEntry[]>;
  readRole(projectId: string, roleId: string): Promise<ProjectRoleEntry | undefined>;
  /** By id only. Undefined when there is no such role; throws when its file cannot be read. */
  requireReadableRole(projectId: string, roleId: string): Promise<ProjectRoleEntry | undefined>;
  writeRole(
    projectId: string,
    roleId: string | undefined,
    input: WriteProjectRoleInput,
  ): Promise<WriteProjectRoleResult>;
  deleteRole(projectId: string, roleId: string): Promise<void>;

  addContextItem(projectId: string, input: AddProjectContextItemInput): Promise<ProjectFileEntry>;
  addUploadedFile(projectId: string, input: AddUploadedProjectFileInput): Promise<ProjectFileEntry>;
  addWorkspaceFile(projectId: string, input: AddWorkspaceProjectFileInput): Promise<ProjectFileEntry>;
  deleteFile(projectId: string, fileId: string): Promise<void>;
  relocateFile(projectId: string, fileId: string, path: string): Promise<ProjectFileEntry>;
  updateFile(
    projectId: string,
    fileId: string,
    patch: UpdateProjectFileInput,
  ): Promise<ProjectFileEntry>;
  listFileEntries(
    projectId: string,
    fileId: string,
    subPath?: string,
  ): Promise<readonly ProjectFolderEntry[]>;
  resolveFilePath(projectId: string, fileId: string, subPath?: string): Promise<string>;

  inspectPathAccess(
    projectId: string,
    targetPath: string,
    extraAllowedRoots?: readonly string[],
  ): Promise<ProjectPathAccessInspection>;
  grantPathAccess(projectId: string, targetPath: string): Promise<KimiProjectMeta>;
  revokeAuthorizedPath(projectId: string, path: string): Promise<KimiProjectMeta>;

  threadCounts(projectId: string): Promise<ProjectThreadCounts>;
  /** Read from the files of the project's chat; it need not be open. */
  activity(projectId: string): Promise<ProjectActivity>;
  /** When the first thread of the project's chat that waits for a usage limit may go on. */
  usageLimitResetsAt(projectId: string): Promise<number | undefined>;
  usage(projectId: string): Promise<ProjectUsage>;
  /** Usage by day in a time zone (IANA name; the engine's own when absent or unknown). */
  dailyUsage(projectId: string, timeZone?: string): Promise<ProjectDailyUsageReport>;

  listOutputs(projectId: string): Promise<readonly ProjectOutputEntry[]>;
  /** For new files, given by their path in outputs/. Without a thread the coordinator made them. */
  recordOutputAuthor(
    projectId: string,
    paths: readonly string[],
    by: { readonly threadId: string | undefined; readonly since: number },
  ): Promise<void>;
  resolveFileContent(
    projectId: string,
    fileId: string,
  ): Promise<ResolvedProjectFileContent | undefined>;

  recordScriptChange(
    projectId: string,
    kind: ProjectScriptKind,
    by: ProjectScriptAuthor | undefined,
  ): Promise<void>;
  scriptChangedBy(
    projectId: string,
  ): Promise<Partial<Record<ProjectScriptKind, ProjectScriptChange>>>;

  notifyChange(projectId: string, areas: readonly ProjectChangeArea[]): void;
  watchProject(projectId: string): IDisposable;
  computeContentFingerprint(projectId: string): Promise<ProjectContentFingerprint | undefined>;
}

export const IProjectStoreService: ServiceIdentifier<IProjectStoreService> =
  createDecorator<IProjectStoreService>('projectStoreService');
