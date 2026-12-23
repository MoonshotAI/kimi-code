import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import type { IDisposable } from '#/_base/di/lifecycle';
import type { Event } from '#/_base/event';

import type {
  ProjectChangedEvent,
  ProjectContentFingerprint,
  ProjectDirectoryPaths,
  ProjectFileEntry,
  ProjectMemoryEntry,
  KimiProjectMeta,
  ProjectOutputEntry,
  ProjectPathAccessInspection,
  ProjectRoleEntry,
  ProjectSnapshot,
} from './projectTypes';

export interface CreateProjectInput {
  readonly name: string;
  readonly description?: string;
  readonly workspaceId?: string;
  readonly workspacePath: string;
  readonly coordinatorSessionId?: string;
  readonly defaultThreadModel?: string;
  readonly defaultThreadThinking?: string;
  readonly maxConcurrentThreads?: number;
  readonly instructions?: string;
}

export interface UpdateProjectInput {
  readonly name?: string;
  readonly description?: string;
  readonly workspaceId?: string | null;
  readonly workspacePath?: string;
  readonly coordinatorSessionId?: string | null;
  readonly defaultThreadModel?: string | null;
  readonly defaultThreadThinking?: string | null;
  readonly maxConcurrentThreads?: number | null;
}

export type AddProjectContextItemInput =
  | {
      readonly kind: 'file';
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
  readonly content: Uint8Array | string;
  readonly mimeType?: string;
  readonly note?: string;
}

export interface AddWorkspaceProjectFileInput {
  readonly path: string;
  readonly name?: string;
  readonly note?: string;
}

export interface WriteProjectRoleInput {
  readonly description?: string;
  readonly whenToUse?: string;
  readonly tools?: readonly string[];
  readonly disallowedTools?: readonly string[];
  readonly model?: string;
  readonly thinking?: string;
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

  readInstructions(projectId: string): Promise<string>;
  writeInstructions(projectId: string, content: string): Promise<void>;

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
  readRole(projectId: string, roleName: string): Promise<ProjectRoleEntry | undefined>;
  writeRole(
    projectId: string,
    roleName: string,
    input: WriteProjectRoleInput,
  ): Promise<ProjectRoleEntry>;
  deleteRole(projectId: string, roleName: string): Promise<void>;

  addContextItem(projectId: string, input: AddProjectContextItemInput): Promise<ProjectFileEntry>;
  addUploadedFile(projectId: string, input: AddUploadedProjectFileInput): Promise<ProjectFileEntry>;
  addWorkspaceFile(projectId: string, input: AddWorkspaceProjectFileInput): Promise<ProjectFileEntry>;
  deleteFile(projectId: string, fileId: string): Promise<void>;

  inspectPathAccess(
    projectId: string,
    targetPath: string,
    extraAllowedRoots?: readonly string[],
  ): Promise<ProjectPathAccessInspection>;
  grantPathAccess(projectId: string, targetPath: string): Promise<KimiProjectMeta>;

  listOutputs(projectId: string): Promise<readonly ProjectOutputEntry[]>;
  resolveFileContent(
    projectId: string,
    fileId: string,
  ): Promise<ResolvedProjectFileContent | undefined>;

  watchProject(projectId: string): IDisposable;
  computeContentFingerprint(projectId: string): Promise<ProjectContentFingerprint | undefined>;
}

export const IProjectStoreService: ServiceIdentifier<IProjectStoreService> =
  createDecorator<IProjectStoreService>('projectStoreService');
