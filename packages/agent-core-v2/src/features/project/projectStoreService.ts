import { createHash, randomUUID } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import {
  access,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { basename, extname, isAbsolute, join, normalize, relative, resolve } from 'pathe';
import { dump as dumpYaml } from 'js-yaml';

import { Disposable, type IDisposable, toDisposable } from '#/_base/di/lifecycle';
import { Emitter, type Event } from '#/_base/event';
import { ILogService } from '#/_base/log/log';
import { parseFrontmatter } from '#/_base/text/frontmatter';
import { TimeoutTimer } from '#/_base/utils/timer';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { Error2, ErrorCodes, NotImplementedError } from '#/errors';
import { watchCandidates, type WatchHandle } from '#human/utils/watch';
import { parseAgentFileText } from '#/project/projectAgentProfileLoader/internal/agentFile';

import {
  IProjectStoreService,
  type AddProjectContextItemInput,
  type AddUploadedProjectFileInput,
  type AddWorkspaceProjectFileInput,
  type CreateProjectInput,
  type ResolvedProjectFileContent,
  type UpdateProjectInput,
  type WriteProjectRoleInput,
} from './projectStore';
import {
  PROJECT_MEMORY_INDEX_FILE,
  PROJECT_META_VERSION,
  type ProjectChangeArea,
  type ProjectChangedEvent,
  type ProjectContentFingerprint,
  type ProjectDirectoryPaths,
  type ProjectFileEntry,
  type ProjectFileKind,
  type ProjectFolderEntry,
  type ProjectMemoryEntry,
  type KimiProjectMeta,
  type ProjectOutputEntry,
  type ProjectPathAccessInspection,
  type ProjectRoleEntry,
  type ProjectScriptAuthor,
  type ProjectScriptChange,
  type ProjectSnapshot,
  type ProjectThreadCounts,
  type ProjectUsage,
  type RoleFieldChange,
  type WriteProjectRoleResult,
} from './projectTypes';
import type { ProjectScriptKind } from './projectWorktrees';

const PROJECTS_DIR_NAME = 'projects';
const PROJECT_META_FILE = 'project.json';
const INSTRUCTIONS_FILE = 'instructions.md';
const MEMORY_DIR_NAME = 'memory';
const FILES_DIR_NAME = 'files';
const OUTPUTS_DIR_NAME = 'outputs';
const ROLES_DIR_NAME = 'roles';
const SETUP_SCRIPT_FILE = 'setup.sh';
const CLEANUP_SCRIPT_FILE = 'cleanup.sh';
const WORKTREES_FILE = 'worktrees.json';
const APPROVALS_DIR_NAME = 'approvals';
const SCRIPT_CHANGES_FILE = 'changed-by.json';
const OUTPUT_FILE_ID_PREFIX = 'output:';
const WATCH_DEBOUNCE_MS = 150;
const PROJECT_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;
const ROLE_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const MIME_BY_EXT: Readonly<Record<string, string>> = {
  '.md': 'text/markdown; charset=utf-8',
  '.markdown': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.log': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.tsv': 'text/tab-separated-values; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jsonl': 'application/x-ndjson; charset=utf-8',
  '.yaml': 'text/yaml; charset=utf-8',
  '.yml': 'text/yaml; charset=utf-8',
  '.toml': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.cjs': 'text/javascript; charset=utf-8',
  '.ts': 'text/typescript; charset=utf-8',
  '.tsx': 'text/typescript; charset=utf-8',
  '.jsx': 'text/javascript; charset=utf-8',
  '.vue': 'text/plain; charset=utf-8',
  '.py': 'text/x-python; charset=utf-8',
  '.sh': 'text/x-shellscript; charset=utf-8',
  '.sql': 'application/sql; charset=utf-8',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.zip': 'application/zip',
};

interface ProjectWatcherState {
  refCount: number;
  readonly handle: WatchHandle;
  readonly timer: TimeoutTimer;
  readonly pendingAreas: Set<ProjectChangeArea>;
}

export class ProjectStoreService extends Disposable implements IProjectStoreService {
  declare readonly _serviceBrand: undefined;

  readonly projectsDir: string;
  private readonly _onDidChangeProject = this._register(new Emitter<ProjectChangedEvent>());
  readonly onDidChangeProject: Event<ProjectChangedEvent> = this._onDidChangeProject.event;
  private readonly projectLocks = new Map<string, Promise<unknown>>();
  private readonly watchers = new Map<string, ProjectWatcherState>();

  constructor(
    @IBootstrapService bootstrap: IBootstrapService,
    @ILogService private readonly log: ILogService,
  ) {
    super();
    this.projectsDir = join(bootstrap.homeDir, PROJECTS_DIR_NAME);
    this._register(
      toDisposable(() => {
        for (const watcher of this.watchers.values()) {
          watcher.timer.dispose();
          watcher.handle.dispose();
        }
        this.watchers.clear();
      }),
    );
  }

  pathsOf(projectId: string): ProjectDirectoryPaths {
    assertValidProjectId(projectId);
    const rootDir = join(this.projectsDir, projectId);
    const memoryDir = join(rootDir, MEMORY_DIR_NAME);
    return {
      rootDir,
      projectFile: join(rootDir, PROJECT_META_FILE),
      instructionsFile: join(rootDir, INSTRUCTIONS_FILE),
      memoryDir,
      memoryIndexFile: join(memoryDir, PROJECT_MEMORY_INDEX_FILE),
      filesDir: join(rootDir, FILES_DIR_NAME),
      outputsDir: join(rootDir, OUTPUTS_DIR_NAME),
      rolesDir: join(rootDir, ROLES_DIR_NAME),
      setupScriptFile: join(rootDir, SETUP_SCRIPT_FILE),
      cleanupScriptFile: join(rootDir, CLEANUP_SCRIPT_FILE),
      worktreesFile: join(rootDir, WORKTREES_FILE),
      approvalsDir: join(this.projectsDir, '..', APPROVALS_DIR_NAME, PROJECTS_DIR_NAME, projectId),
    };
  }

  async list(): Promise<readonly KimiProjectMeta[]> {
    let entries: string[];
    try {
      entries = await readdir(this.projectsDir);
    } catch (error) {
      if (isEnoent(error)) return [];
      throw error;
    }
    const projects: KimiProjectMeta[] = [];
    for (const entry of entries) {
      if (!PROJECT_ID_PATTERN.test(entry)) continue;
      const meta = await this.readMetaRaw(entry);
      if (meta !== undefined) projects.push(meta);
    }
    projects.sort((a, b) => b.updatedAt - a.updatedAt);
    return projects;
  }

  async get(projectId: string): Promise<KimiProjectMeta | undefined> {
    if (!PROJECT_ID_PATTERN.test(projectId)) return undefined;
    return this.readMetaRaw(projectId);
  }

  async getSnapshot(projectId: string): Promise<ProjectSnapshot | undefined> {
    const meta = await this.get(projectId);
    if (meta === undefined) return undefined;
    const paths = this.pathsOf(projectId);
    const [instructions, memory, outputs, roles] = await Promise.all([
      this.readInstructionsUnchecked(paths),
      this.listMemoryUnchecked(paths, false),
      this.listOutputsUnchecked(paths),
      this.listRolesUnchecked(paths),
    ]);
    const memoryIndexContent = await readTextOrEmpty(paths.memoryIndexFile);
    return {
      meta,
      paths,
      instructions,
      memory,
      memoryIndexContent,
      outputs,
      roles,
    };
  }

  async create(input: CreateProjectInput): Promise<KimiProjectMeta> {
    const name = input.name.trim();
    if (name.length === 0) {
      throw new Error2(ErrorCodes.REQUEST_INVALID, 'Project name must not be empty');
    }
    const workspacePath = await assertExistingWorkspaceDirectory(input.workspacePath);
    const projectId = createProjectId(name);
    return this.withProjectLock(projectId, async () => {
      const paths = this.pathsOf(projectId);
      await this.ensureProjectLayout(paths);
      const now = Date.now();
      const meta: KimiProjectMeta = {
        version: PROJECT_META_VERSION,
        id: projectId,
        name,
        description: (input.description ?? '').trim(),
        ...(input.workspaceId !== undefined && input.workspaceId.trim().length > 0
          ? { workspaceId: input.workspaceId.trim() }
          : {}),
        workspacePath,
        ...(input.coordinatorSessionId !== undefined && input.coordinatorSessionId.trim().length > 0
          ? { coordinatorSessionId: input.coordinatorSessionId.trim() }
          : {}),
        ...(input.defaultThreadModel !== undefined && input.defaultThreadModel.trim().length > 0
          ? { defaultThreadModel: input.defaultThreadModel.trim() }
          : {}),
        ...(input.defaultThreadThinking !== undefined && input.defaultThreadThinking.trim().length > 0
          ? { defaultThreadThinking: input.defaultThreadThinking.trim() }
          : {}),
        ...(input.maxConcurrentThreads !== undefined
          ? { maxConcurrentThreads: normalizeMaxConcurrentThreads(input.maxConcurrentThreads) }
          : {}),
        files: [],
        createdAt: now,
        updatedAt: now,
      };
      await atomicWriteText(paths.projectFile, `${JSON.stringify(meta, null, 2)}\n`);
      await atomicWriteText(paths.instructionsFile, input.instructions ?? '');
      await ensureFileExists(paths.memoryIndexFile, '');
      this.emitChange(projectId, ['created', 'meta']);
      return meta;
    });
  }

  async update(projectId: string, patch: UpdateProjectInput): Promise<KimiProjectMeta> {
    assertValidProjectId(projectId);
    return this.withProjectLock(projectId, async () => {
      const existing = await this.requireMeta(projectId);
      const paths = this.pathsOf(projectId);
      const nextName =
        patch.name === undefined ? existing.name : patch.name.trim();
      if (nextName.length === 0) {
        throw new Error2(ErrorCodes.REQUEST_INVALID, 'Project name must not be empty');
      }
      const nextDescription =
        patch.description === undefined ? existing.description : patch.description.trim();
      const nextWorkspaceId =
        patch.workspaceId === undefined
          ? existing.workspaceId
          : patch.workspaceId === null || patch.workspaceId.trim().length === 0
            ? undefined
            : patch.workspaceId.trim();
      const nextWorkspacePath =
        patch.workspacePath === undefined
          ? existing.workspacePath
          : await assertExistingWorkspaceDirectory(patch.workspacePath);
      const nextCoordinatorSessionId =
        patch.coordinatorSessionId === undefined
          ? existing.coordinatorSessionId
          : patch.coordinatorSessionId === null || patch.coordinatorSessionId.trim().length === 0
            ? undefined
            : patch.coordinatorSessionId.trim();
      const nextDefaultModel =
        patch.defaultThreadModel === undefined
          ? existing.defaultThreadModel
          : patch.defaultThreadModel === null || patch.defaultThreadModel.trim().length === 0
            ? undefined
            : patch.defaultThreadModel.trim();
      const nextDefaultThinking =
        patch.defaultThreadThinking === undefined
          ? existing.defaultThreadThinking
          : patch.defaultThreadThinking === null || patch.defaultThreadThinking.trim().length === 0
            ? undefined
            : patch.defaultThreadThinking.trim();
      const nextMaxConcurrent =
        patch.maxConcurrentThreads === undefined
          ? existing.maxConcurrentThreads
          : patch.maxConcurrentThreads === null
            ? undefined
            : normalizeMaxConcurrentThreads(patch.maxConcurrentThreads);

      const updated: KimiProjectMeta = {
        version: PROJECT_META_VERSION,
        id: existing.id,
        name: nextName,
        description: nextDescription,
        ...(nextWorkspaceId === undefined ? {} : { workspaceId: nextWorkspaceId }),
        ...(nextWorkspacePath === undefined ? {} : { workspacePath: nextWorkspacePath }),
        ...(nextCoordinatorSessionId === undefined ? {} : { coordinatorSessionId: nextCoordinatorSessionId }),
        ...(nextDefaultModel === undefined ? {} : { defaultThreadModel: nextDefaultModel }),
        ...(nextDefaultThinking === undefined ? {} : { defaultThreadThinking: nextDefaultThinking }),
        ...(nextMaxConcurrent === undefined ? {} : { maxConcurrentThreads: nextMaxConcurrent }),
        ...(existing.authorizedPaths === undefined || existing.authorizedPaths.length === 0
          ? {}
          : { authorizedPaths: existing.authorizedPaths }),
        files: existing.files,
        createdAt: existing.createdAt,
        updatedAt: Date.now(),
      };
      await atomicWriteText(paths.projectFile, `${JSON.stringify(updated, null, 2)}\n`);
      this.emitChange(projectId, ['meta']);
      return updated;
    });
  }

  async delete(projectId: string): Promise<void> {
    assertValidProjectId(projectId);
    await this.withProjectLock(projectId, async () => {
      await this.requireMeta(projectId);
      const paths = this.pathsOf(projectId);
      const watcher = this.watchers.get(projectId);
      if (watcher !== undefined) {
        watcher.timer.dispose();
        watcher.handle.dispose();
        this.watchers.delete(projectId);
      }
      await rm(paths.rootDir, { recursive: true, force: true });
      this.emitChange(projectId, ['deleted']);
    });
  }

  async readInstructions(projectId: string): Promise<string> {
    await this.requireMeta(projectId);
    return this.readInstructionsUnchecked(this.pathsOf(projectId));
  }

  async writeInstructions(projectId: string, content: string): Promise<void> {
    assertValidProjectId(projectId);
    await this.withProjectLock(projectId, async () => {
      await this.requireMeta(projectId);
      const paths = this.pathsOf(projectId);
      await this.ensureProjectLayout(paths);
      await atomicWriteText(paths.instructionsFile, content);
      await this.touchUpdatedAt(projectId, paths);
      this.emitChange(projectId, ['instructions']);
    });
  }

  async listMemory(
    projectId: string,
    opts?: { readonly includeContent?: boolean },
  ): Promise<readonly ProjectMemoryEntry[]> {
    await this.requireMeta(projectId);
    return this.listMemoryUnchecked(this.pathsOf(projectId), opts?.includeContent === true);
  }

  async readMemory(
    projectId: string,
    file: string,
  ): Promise<{ readonly file: string; readonly content: string; readonly isIndex: boolean; readonly updatedAt: number }> {
    await this.requireMeta(projectId);
    const normalized = normalizeMemoryFileName(file);
    const paths = this.pathsOf(projectId);
    const fullPath = join(paths.memoryDir, normalized);
    if (normalized === PROJECT_MEMORY_INDEX_FILE) {
      await ensureFileExists(fullPath, '');
    }
    try {
      const [content, info] = await Promise.all([readFile(fullPath, 'utf8'), stat(fullPath)]);
      return {
        file: normalized,
        content,
        isIndex: normalized === PROJECT_MEMORY_INDEX_FILE,
        updatedAt: Math.round(info.mtimeMs),
      };
    } catch (error) {
      if (isEnoent(error)) {
        throw new Error2(ErrorCodes.REQUEST_INVALID, `Memory file "${normalized}" not found`);
      }
      throw error;
    }
  }

  async writeMemory(projectId: string, file: string, content: string): Promise<ProjectMemoryEntry> {
    assertValidProjectId(projectId);
    const normalized = normalizeMemoryFileName(file);
    return this.withProjectLock(projectId, async () => {
      await this.requireMeta(projectId);
      const paths = this.pathsOf(projectId);
      await this.ensureProjectLayout(paths);
      const fullPath = join(paths.memoryDir, normalized);
      await atomicWriteText(fullPath, content);
      const info = await stat(fullPath);
      await this.touchUpdatedAt(projectId, paths);
      this.emitChange(projectId, ['memory']);
      return {
        file: normalized,
        isIndex: normalized === PROJECT_MEMORY_INDEX_FILE,
        size: info.size,
        updatedAt: Math.round(info.mtimeMs),
        content,
      };
    });
  }

  async deleteMemory(projectId: string, file: string): Promise<void> {
    assertValidProjectId(projectId);
    const normalized = normalizeMemoryFileName(file);
    if (normalized === PROJECT_MEMORY_INDEX_FILE) {
      throw new Error2(
        ErrorCodes.REQUEST_INVALID,
        `${PROJECT_MEMORY_INDEX_FILE} is the project memory index and cannot be deleted`,
      );
    }
    await this.withProjectLock(projectId, async () => {
      await this.requireMeta(projectId);
      const paths = this.pathsOf(projectId);
      const fullPath = join(paths.memoryDir, normalized);
      try {
        await unlink(fullPath);
      } catch (error) {
        if (isEnoent(error)) {
          throw new Error2(ErrorCodes.REQUEST_INVALID, `Memory file "${normalized}" not found`);
        }
        throw error;
      }
      await this.touchUpdatedAt(projectId, paths);
      this.emitChange(projectId, ['memory']);
    });
  }

  async listRoles(projectId: string): Promise<readonly ProjectRoleEntry[]> {
    await this.requireMeta(projectId);
    return this.listRolesUnchecked(this.pathsOf(projectId));
  }

  async readRole(projectId: string, roleName: string): Promise<ProjectRoleEntry | undefined> {
    await this.requireMeta(projectId);
    const normalized = normalizeRoleName(roleName);
    const paths = this.pathsOf(projectId);
    const fullPath = join(paths.rolesDir, `${normalized}.md`);
    return this.parseRoleFile(fullPath);
  }

  async writeRole(
    projectId: string,
    roleId: string | undefined,
    input: WriteProjectRoleInput,
  ): Promise<WriteProjectRoleResult> {
    assertValidProjectId(projectId);
    if (roleId === undefined) {
      throw new NotImplementedError('IProjectStoreService.writeRole without a role id');
    }
    const normalized = normalizeRoleName(roleId);
    return this.withProjectLock(projectId, async () => {
      await this.requireMeta(projectId);
      const paths = this.pathsOf(projectId);
      await this.ensureProjectLayout(paths);
      const fullPath = join(paths.rolesDir, `${normalized}.md`);
      const text =
        input.raw !== undefined
          ? input.raw
          : serializeRoleMarkdown(normalized, input);
      const parsed = parseRoleText(normalized, fullPath, text, Date.now());
      const before = await this.parseRoleFile(fullPath);
      await atomicWriteText(fullPath, text);
      const info = await stat(fullPath);
      await this.touchUpdatedAt(projectId, paths);
      this.emitChange(projectId, ['roles']);
      return {
        role: { ...parsed, updatedAt: Math.round(info.mtimeMs) },
        created: before === undefined,
        changes: diffRoleFields(before, parsed),
      };
    });
  }

  async deleteRole(projectId: string, roleName: string): Promise<void> {
    assertValidProjectId(projectId);
    const normalized = normalizeRoleName(roleName);
    await this.withProjectLock(projectId, async () => {
      await this.requireMeta(projectId);
      const paths = this.pathsOf(projectId);
      const fullPath = join(paths.rolesDir, `${normalized}.md`);
      try {
        await unlink(fullPath);
      } catch (error) {
        if (isEnoent(error)) {
          throw new Error2(ErrorCodes.REQUEST_INVALID, `Role "${normalized}" not found`);
        }
        throw error;
      }
      await this.touchUpdatedAt(projectId, paths);
      this.emitChange(projectId, ['roles']);
    });
  }

  async addContextItem(
    projectId: string,
    input: AddProjectContextItemInput,
  ): Promise<ProjectFileEntry> {
    assertValidProjectId(projectId);
    if (input.kind === 'folder') {
      throw new NotImplementedError('IProjectStoreService.addContextItem for folders');
    }
    return this.withProjectLock(projectId, async () => {
      const meta = await this.requireMeta(projectId);
      const paths = this.pathsOf(projectId);
      const now = Date.now();
      const note =
        input.note !== undefined && input.note.trim().length > 0 ? input.note.trim() : undefined;

      if (input.kind === 'file') {
        const trimmedPath = input.path.trim();
        if (trimmedPath.length === 0) {
          throw new Error2(ErrorCodes.REQUEST_INVALID, 'File path must not be empty');
        }
        const normalizedPath = isAbsolute(trimmedPath)
          ? normalize(trimmedPath)
          : meta.workspacePath !== undefined
            ? resolve(meta.workspacePath, trimmedPath)
            : normalize(trimmedPath);
        const displayName =
          input.name !== undefined && input.name.trim().length > 0
            ? input.name.trim()
            : basename(normalizedPath) || normalizedPath;
        const existingIndex = meta.files.findIndex(
          (item) => item.kind === 'file' && item.path === normalizedPath,
        );
        const entry: ProjectFileEntry = {
          id: existingIndex >= 0 ? meta.files[existingIndex]!.id : `ctx_${randomUUID().slice(0, 12)}`,
          kind: 'file',
          name: displayName,
          path: normalizedPath,
          mimeType: inferMimeType(displayName),
          ...(note === undefined ? {} : { note }),
          createdAt: existingIndex >= 0 ? meta.files[existingIndex]!.createdAt : now,
          updatedAt: now,
        };
        const nextFiles =
          existingIndex >= 0
            ? meta.files.map((item, idx) => (idx === existingIndex ? entry : item))
            : [...meta.files, entry];
        const updated: KimiProjectMeta = {
          ...meta,
          files: nextFiles,
          updatedAt: now,
        };
        await atomicWriteText(paths.projectFile, `${JSON.stringify(updated, null, 2)}\n`);
        this.emitChange(projectId, ['files', 'meta']);
        return entry;
      }

      if (input.kind === 'link') {
        const trimmedUrl = input.path.trim();
        if (trimmedUrl.length === 0) {
          throw new Error2(ErrorCodes.REQUEST_INVALID, 'Link URL must not be empty');
        }
        const displayName =
          input.name !== undefined && input.name.trim().length > 0
            ? input.name.trim()
            : deriveLinkDisplayName(trimmedUrl);
        const existingIndex = meta.files.findIndex(
          (item) => item.kind === 'link' && item.path === trimmedUrl,
        );
        const entry: ProjectFileEntry = {
          id: existingIndex >= 0 ? meta.files[existingIndex]!.id : `ctx_${randomUUID().slice(0, 12)}`,
          kind: 'link',
          name: displayName,
          path: trimmedUrl,
          ...(note === undefined ? {} : { note }),
          createdAt: existingIndex >= 0 ? meta.files[existingIndex]!.createdAt : now,
          updatedAt: now,
        };
        const nextFiles =
          existingIndex >= 0
            ? meta.files.map((item, idx) => (idx === existingIndex ? entry : item))
            : [...meta.files, entry];
        const updated: KimiProjectMeta = {
          ...meta,
          files: nextFiles,
          updatedAt: now,
        };
        await atomicWriteText(paths.projectFile, `${JSON.stringify(updated, null, 2)}\n`);
        this.emitChange(projectId, ['files', 'meta']);
        return entry;
      }

      const content = input.content.trim();
      if (content.length === 0) {
        throw new Error2(ErrorCodes.REQUEST_INVALID, 'Pinned text content must not be empty');
      }
      const displayName =
        input.name !== undefined && input.name.trim().length > 0
          ? input.name.trim()
          : deriveTextDisplayName(content);
      const sourcePath = input.path !== undefined ? input.path.trim() : '';
      const entry: ProjectFileEntry = {
        id: `ctx_${randomUUID().slice(0, 12)}`,
        kind: 'text',
        name: displayName,
        path: sourcePath,
        content: input.content,
        ...(note === undefined ? {} : { note }),
        createdAt: now,
        updatedAt: now,
      };
      const updated: KimiProjectMeta = {
        ...meta,
        files: [...meta.files, entry],
        updatedAt: now,
      };
      await atomicWriteText(paths.projectFile, `${JSON.stringify(updated, null, 2)}\n`);
      this.emitChange(projectId, ['files', 'meta']);
      return entry;
    });
  }

  async addUploadedFile(
    projectId: string,
    input: AddUploadedProjectFileInput,
  ): Promise<ProjectFileEntry> {
    const textContent = Buffer.from(input.bytes).toString('utf8');
    return this.addContextItem(projectId, {
      kind: 'text',
      name: input.name,
      content: textContent,
      note: input.note,
    });
  }

  async addWorkspaceFile(
    projectId: string,
    input: AddWorkspaceProjectFileInput,
  ): Promise<ProjectFileEntry> {
    return this.addContextItem(projectId, {
      kind: 'file',
      path: input.path,
      name: input.name,
      note: input.note,
    });
  }

  async inspectPathAccess(
    projectId: string,
    targetPath: string,
    extraAllowedRoots?: readonly string[],
  ): Promise<ProjectPathAccessInspection> {
    const meta = await this.requireMeta(projectId);
    const paths = this.pathsOf(projectId);
    const trimmed = targetPath.trim();
    if (trimmed.length === 0) {
      throw new Error2(ErrorCodes.REQUEST_INVALID, 'Target file path must not be empty');
    }
    const resolvedPath = isAbsolute(trimmed)
      ? normalize(trimmed)
      : meta.workspacePath !== undefined
        ? resolve(meta.workspacePath, trimmed)
        : normalize(trimmed);

    try {
      await stat(resolvedPath);
      await access(resolvedPath, fsConstants.R_OK);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (code === 'EACCES' || code === 'EPERM') {
        return {
          path: resolvedPath,
          status: 'os_permission_denied',
          readable: false,
        };
      }
      return {
        path: resolvedPath,
        status: 'not_found',
        readable: false,
      };
    }

    const allowedRoots = [
      meta.workspacePath,
      paths.rootDir,
      ...(extraAllowedRoots ?? []),
      ...(meta.authorizedPaths ?? []),
    ].filter((root): root is string => typeof root === 'string' && root.trim().length > 0);

    const isAllowed = allowedRoots.some((root) => isSameOrInside(resolvedPath, root));
    return {
      path: resolvedPath,
      status: isAllowed ? 'granted' : 'outside_workspace',
      readable: true,
    };
  }

  async grantPathAccess(projectId: string, targetPath: string): Promise<KimiProjectMeta> {
    assertValidProjectId(projectId);
    const trimmed = targetPath.trim();
    if (trimmed.length === 0) {
      throw new Error2(ErrorCodes.REQUEST_INVALID, 'Target file path must not be empty');
    }
    return this.withProjectLock(projectId, async () => {
      const meta = await this.requireMeta(projectId);
      const paths = this.pathsOf(projectId);
      const resolvedPath = isAbsolute(trimmed)
        ? normalize(trimmed)
        : meta.workspacePath !== undefined
          ? resolve(meta.workspacePath, trimmed)
          : normalize(trimmed);
      try {
        await stat(resolvedPath);
        await access(resolvedPath, fsConstants.R_OK);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException | undefined)?.code;
        if (code === 'EACCES' || code === 'EPERM') {
          throw new Error2(
            ErrorCodes.REQUEST_INVALID,
            `Read permission denied by OS for path: ${resolvedPath}`,
          );
        }
        throw new Error2(ErrorCodes.REQUEST_INVALID, `File does not exist: ${resolvedPath}`);
      }
      const existing = meta.authorizedPaths ?? [];
      if (existing.includes(resolvedPath)) return meta;
      const updated: KimiProjectMeta = {
        ...meta,
        authorizedPaths: [...existing, resolvedPath],
        updatedAt: Date.now(),
      };
      await atomicWriteText(paths.projectFile, `${JSON.stringify(updated, null, 2)}\n`);
      this.emitChange(projectId, ['files', 'meta']);
      return updated;
    });
  }

  async deleteFile(projectId: string, fileId: string): Promise<void> {
    assertValidProjectId(projectId);
    await this.withProjectLock(projectId, async () => {
      const meta = await this.requireMeta(projectId);
      const paths = this.pathsOf(projectId);
      if (fileId.startsWith(OUTPUT_FILE_ID_PREFIX)) {
        const relPath = fileId.slice(OUTPUT_FILE_ID_PREFIX.length);
        const absPath = safeResolveInside(paths.outputsDir, relPath);
        if (absPath === undefined) {
          throw new Error2(ErrorCodes.REQUEST_INVALID, 'Invalid output file path');
        }
        await rm(absPath, { force: true });
        await this.touchUpdatedAt(projectId, paths);
        this.emitChange(projectId, ['outputs']);
        return;
      }
      const target = meta.files.find((entry) => entry.id === fileId);
      if (target === undefined) {
        throw new Error2(ErrorCodes.REQUEST_INVALID, `Context item "${fileId}" not found in project`);
      }
      const updated: KimiProjectMeta = {
        ...meta,
        files: meta.files.filter((entry) => entry.id !== fileId),
        updatedAt: Date.now(),
      };
      await atomicWriteText(paths.projectFile, `${JSON.stringify(updated, null, 2)}\n`);
      this.emitChange(projectId, ['files', 'meta']);
    });
  }

  async relocateFile(
    _projectId: string,
    _fileId: string,
    _path: string,
  ): Promise<ProjectFileEntry> {
    throw new NotImplementedError('IProjectStoreService.relocateFile');
  }

  async listFileEntries(
    _projectId: string,
    _fileId: string,
    _subPath?: string,
  ): Promise<readonly ProjectFolderEntry[]> {
    throw new NotImplementedError('IProjectStoreService.listFileEntries');
  }

  async resolveFilePath(_projectId: string, _fileId: string, _subPath?: string): Promise<string> {
    throw new NotImplementedError('IProjectStoreService.resolveFilePath');
  }

  async revokeAuthorizedPath(_projectId: string, _path: string): Promise<KimiProjectMeta> {
    throw new NotImplementedError('IProjectStoreService.revokeAuthorizedPath');
  }

  async threadCounts(_projectId: string): Promise<ProjectThreadCounts> {
    throw new NotImplementedError('IProjectStoreService.threadCounts');
  }

  async usage(_projectId: string): Promise<ProjectUsage> {
    throw new NotImplementedError('IProjectStoreService.usage');
  }

  async listOutputs(projectId: string): Promise<readonly ProjectOutputEntry[]> {
    await this.requireMeta(projectId);
    return this.listOutputsUnchecked(this.pathsOf(projectId));
  }

  async resolveFileContent(
    projectId: string,
    fileId: string,
  ): Promise<ResolvedProjectFileContent | undefined> {
    const meta = await this.get(projectId);
    if (meta === undefined) return undefined;
    const paths = this.pathsOf(projectId);

    const registered = meta.files.find((entry) => entry.id === fileId);
    if (registered !== undefined) {
      if (registered.kind === 'text') {
        const textContent = registered.content ?? '';
        return {
          id: registered.id,
          name: registered.name,
          textContent,
          mimeType: 'text/plain; charset=utf-8',
          size: Buffer.byteLength(textContent, 'utf8'),
          source: 'text',
        };
      }
      if (registered.kind === 'link') {
        return undefined;
      }
      const absPath = isAbsolute(registered.path)
        ? normalize(registered.path)
        : meta.workspacePath !== undefined
          ? resolve(meta.workspacePath, registered.path)
          : undefined;
      if (absPath === undefined) return undefined;
      try {
        const info = await stat(absPath);
        if (!info.isFile()) return undefined;
        return {
          id: registered.id,
          name: registered.name,
          absolutePath: absPath,
          mimeType: registered.mimeType ?? inferMimeType(registered.name),
          size: info.size,
          source: 'file',
        };
      } catch {
        return undefined;
      }
    }

    const relOutput = fileId.startsWith(OUTPUT_FILE_ID_PREFIX)
      ? fileId.slice(OUTPUT_FILE_ID_PREFIX.length)
      : fileId;
    const outputAbs = safeResolveInside(paths.outputsDir, relOutput);
    if (outputAbs === undefined) return undefined;
    try {
      const info = await stat(outputAbs);
      if (!info.isFile()) return undefined;
      const name = basename(outputAbs);
      return {
        id: `${OUTPUT_FILE_ID_PREFIX}${relative(paths.outputsDir, outputAbs)}`,
        name,
        absolutePath: outputAbs,
        mimeType: inferMimeType(name),
        size: info.size,
        source: 'output',
      };
    } catch {
      return undefined;
    }
  }

  async recordScriptChange(
    projectId: string,
    kind: ProjectScriptKind,
    by: ProjectScriptAuthor | undefined,
  ): Promise<void> {
    await this.withProjectLock(projectId, async () => {
      const file = join(this.pathsOf(projectId).approvalsDir, SCRIPT_CHANGES_FILE);
      const { [kind]: _previous, ...others } = await readScriptChanges(file);
      const next =
        by === undefined
          ? others
          : { ...others, [kind]: { threadId: by.threadId, title: by.title, at: Date.now() } };
      await atomicWriteText(file, `${JSON.stringify(next, null, 2)}\n`);
    });
  }

  async scriptChangedBy(
    projectId: string,
  ): Promise<Partial<Record<ProjectScriptKind, ProjectScriptChange>>> {
    return readScriptChanges(join(this.pathsOf(projectId).approvalsDir, SCRIPT_CHANGES_FILE));
  }

  notifyChange(projectId: string, areas: readonly ProjectChangeArea[]): void {
    this.emitChange(projectId, areas);
  }

  watchProject(projectId: string): IDisposable {
    assertValidProjectId(projectId);
    const existing = this.watchers.get(projectId);
    if (existing !== undefined) {
      existing.refCount += 1;
      return toDisposable(() => this.releaseWatcher(projectId));
    }
    const paths = this.pathsOf(projectId);
    const handle = watchCandidates(
      paths.rootDir,
      [
        paths.projectFile,
        paths.instructionsFile,
        paths.memoryDir,
        paths.filesDir,
        paths.outputsDir,
        paths.rolesDir,
        paths.setupScriptFile,
        paths.cleanupScriptFile,
        paths.worktreesFile,
      ],
      {
        recursive: true,
        ignored: (candidatePath) => basename(candidatePath).startsWith('.tmp-'),
      },
    );
    const timer = new TimeoutTimer();
    const pendingAreas = new Set<ProjectChangeArea>();
    const state: ProjectWatcherState = {
      refCount: 1,
      handle,
      timer,
      pendingAreas,
    };
    this.watchers.set(projectId, state);
    handle.onDidChange((change) => {
      const area = classifyProjectChangePath(paths, change.path);
      if (area === undefined) return;
      state.pendingAreas.add(area);
      state.timer.cancelAndSet(() => {
        if (state.pendingAreas.size === 0) return;
        const areas = [...state.pendingAreas];
        state.pendingAreas.clear();
        this.emitChange(projectId, areas);
      }, WATCH_DEBOUNCE_MS);
    });
    return toDisposable(() => this.releaseWatcher(projectId));
  }

  async computeContentFingerprint(projectId: string): Promise<ProjectContentFingerprint | undefined> {
    const snapshot = await this.getSnapshot(projectId);
    if (snapshot === undefined) return undefined;
    const metaPayload = JSON.stringify({
      name: snapshot.meta.name,
      description: snapshot.meta.description,
      workspaceId: snapshot.meta.workspaceId ?? null,
      workspacePath: snapshot.meta.workspacePath ?? null,
    });
    const memoryPayload = JSON.stringify({
      index: snapshot.memoryIndexContent,
      files: snapshot.memory.map((entry) => ({
        file: entry.file,
        size: entry.size,
        updatedAt: entry.updatedAt,
      })),
    });
    const filesPayload = JSON.stringify(
      snapshot.meta.files.map((entry) => ({
        id: entry.id,
        kind: entry.kind,
        name: entry.name,
        path: entry.path,
        content: entry.content ?? null,
        note: entry.note ?? null,
      })),
    );
    const rolesPayload = JSON.stringify(
      snapshot.roles.map((role) => ({
        name: role.name,
        description: role.description,
        updatedAt: role.updatedAt,
        raw: role.raw,
      })),
    );
    return {
      metaHash: sha256(metaPayload),
      instructionsHash: sha256(snapshot.instructions),
      memoryHash: sha256(memoryPayload),
      filesHash: sha256(filesPayload),
      rolesHash: sha256(rolesPayload),
    };
  }

  private releaseWatcher(projectId: string): void {
    const state = this.watchers.get(projectId);
    if (state === undefined) return;
    state.refCount -= 1;
    if (state.refCount > 0) return;
    state.timer.dispose();
    state.handle.dispose();
    this.watchers.delete(projectId);
  }

  private emitChange(projectId: string, areas: readonly ProjectChangeArea[]): void {
    const unique = [...new Set(areas)];
    if (unique.length === 0) return;
    this._onDidChangeProject.fire({ projectId, areas: unique });
  }

  private async ensureProjectLayout(paths: ProjectDirectoryPaths): Promise<void> {
    await Promise.all([
      mkdir(paths.rootDir, { recursive: true }),
      mkdir(paths.memoryDir, { recursive: true }),
      mkdir(paths.filesDir, { recursive: true }),
      mkdir(paths.outputsDir, { recursive: true }),
      mkdir(paths.rolesDir, { recursive: true }),
    ]);
  }

  private async readMetaRaw(projectId: string): Promise<KimiProjectMeta | undefined> {
    const paths = this.pathsOf(projectId);
    try {
      const text = await readFile(paths.projectFile, 'utf8');
      const parsed = JSON.parse(text) as Record<string, unknown>;
      return normalizeKimiProjectMeta(parsed, projectId, paths);
    } catch (error) {
      if (isEnoent(error)) return undefined;
      this.log.warn('failed to read project metadata', {
        projectId,
        error: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    }
  }

  private async requireMeta(projectId: string): Promise<KimiProjectMeta> {
    const meta = await this.get(projectId);
    if (meta === undefined) {
      throw new Error2(ErrorCodes.REQUEST_INVALID, `Project "${projectId}" does not exist`);
    }
    return meta;
  }

  private async touchUpdatedAt(projectId: string, paths: ProjectDirectoryPaths): Promise<void> {
    const meta = await this.readMetaRaw(projectId);
    if (meta === undefined) return;
    const updated: KimiProjectMeta = { ...meta, updatedAt: Date.now() };
    await atomicWriteText(paths.projectFile, `${JSON.stringify(updated, null, 2)}\n`);
  }

  private async readInstructionsUnchecked(paths: ProjectDirectoryPaths): Promise<string> {
    return readTextOrEmpty(paths.instructionsFile);
  }

  private async listMemoryUnchecked(
    paths: ProjectDirectoryPaths,
    includeContent: boolean,
  ): Promise<readonly ProjectMemoryEntry[]> {
    await ensureFileExists(paths.memoryIndexFile, '').catch(() => undefined);
    let names: string[];
    try {
      names = await readdir(paths.memoryDir);
    } catch (error) {
      if (isEnoent(error)) return [];
      throw error;
    }
    const entries: ProjectMemoryEntry[] = [];
    for (const name of names) {
      if (!name.endsWith('.md') || name.startsWith('.')) continue;
      const fullPath = join(paths.memoryDir, name);
      try {
        const info = await stat(fullPath);
        if (!info.isFile()) continue;
        const content = includeContent ? await readFile(fullPath, 'utf8') : undefined;
        entries.push({
          file: name,
          isIndex: name === PROJECT_MEMORY_INDEX_FILE,
          size: info.size,
          updatedAt: Math.round(info.mtimeMs),
          ...(content === undefined ? {} : { content }),
        });
      } catch {
      }
    }
    entries.sort((a, b) => {
      if (a.isIndex !== b.isIndex) return a.isIndex ? -1 : 1;
      return b.updatedAt - a.updatedAt;
    });
    return entries;
  }

  private async listOutputsUnchecked(
    paths: ProjectDirectoryPaths,
  ): Promise<readonly ProjectOutputEntry[]> {
    const out: ProjectOutputEntry[] = [];
    const walk = async (dir: string): Promise<void> => {
      let entries;
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch (error) {
        if (isEnoent(error)) return;
        throw error;
      }
      for (const entry of entries) {
        if (entry.name.startsWith('.')) continue;
        const absPath = join(dir, entry.name);
        if (entry.isDirectory()) {
          await walk(absPath);
        } else if (entry.isFile()) {
          try {
            const info = await stat(absPath);
            const relPath = relative(paths.outputsDir, absPath);
            out.push({
              id: `${OUTPUT_FILE_ID_PREFIX}${relPath}`,
              name: entry.name,
              path: relPath,
              absolutePath: absPath,
              size: info.size,
              mimeType: inferMimeType(entry.name),
              updatedAt: Math.round(info.mtimeMs),
            });
          } catch {
          }
        }
      }
    };
    await walk(paths.outputsDir);
    out.sort((a, b) => b.updatedAt - a.updatedAt);
    return out;
  }

  private async listRolesUnchecked(
    paths: ProjectDirectoryPaths,
  ): Promise<readonly ProjectRoleEntry[]> {
    let names: string[];
    try {
      names = await readdir(paths.rolesDir);
    } catch (error) {
      if (isEnoent(error)) return [];
      throw error;
    }
    const roles: ProjectRoleEntry[] = [];
    for (const name of names) {
      if (!name.endsWith('.md') || name.startsWith('.')) continue;
      const fullPath = join(paths.rolesDir, name);
      const parsed = await this.parseRoleFile(fullPath);
      if (parsed !== undefined) roles.push(parsed);
    }
    roles.sort((a, b) => a.name.localeCompare(b.name));
    return roles;
  }

  private async parseRoleFile(fullPath: string): Promise<ProjectRoleEntry | undefined> {
    try {
      const [raw, info] = await Promise.all([readFile(fullPath, 'utf8'), stat(fullPath)]);
      if (!info.isFile()) return undefined;
      const fileName = basename(fullPath);
      const derivedName = fileName.replace(/\.md$/i, '');
      return parseRoleText(derivedName, fullPath, raw, Math.round(info.mtimeMs));
    } catch (error) {
      if (isEnoent(error)) return undefined;
      this.log.warn('failed to parse project role file', {
        path: fullPath,
        error: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    }
  }

  private withProjectLock<T>(projectId: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.projectLocks.get(projectId) ?? Promise.resolve();
    const next = previous.then(fn, fn);
    const settled = next.then(
      () => undefined,
      () => undefined,
    );
    this.projectLocks.set(projectId, settled);
    void settled.finally(() => {
      if (this.projectLocks.get(projectId) === settled) {
        this.projectLocks.delete(projectId);
      }
    });
    return next;
  }
}

function assertValidProjectId(projectId: string): void {
  if (!PROJECT_ID_PATTERN.test(projectId)) {
    throw new Error2(ErrorCodes.REQUEST_INVALID, `Invalid project id "${projectId}"`);
  }
}

function createProjectId(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  const suffix = randomUUID().slice(0, 8);
  return slug.length > 0 ? `${slug}-${suffix}` : `proj-${suffix}`;
}

function normalizeMaxConcurrentThreads(value: number): number {
  if (!Number.isInteger(value) || value < 1 || value > 20) {
    throw new Error2(
      ErrorCodes.REQUEST_INVALID,
      'maxConcurrentThreads must be an integer between 1 and 20',
    );
  }
  return value;
}

function normalizeMemoryFileName(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('..')) {
    throw new Error2(ErrorCodes.REQUEST_INVALID, `Invalid memory file name "${raw}"`);
  }
  const withExt = trimmed.endsWith('.md') ? trimmed : `${trimmed}.md`;
  if (withExt.startsWith('.') || withExt === '.md') {
    throw new Error2(ErrorCodes.REQUEST_INVALID, `Invalid memory file name "${raw}"`);
  }
  return withExt;
}

function normalizeRoleName(raw: string): string {
  const stripped = raw.trim().replace(/\.md$/i, '').toLowerCase();
  if (!ROLE_NAME_PATTERN.test(stripped)) {
    throw new Error2(
      ErrorCodes.REQUEST_INVALID,
      `Invalid role name "${raw}": expected kebab-case (e.g. "code-reviewer")`,
    );
  }
  return stripped;
}

function deriveLinkDisplayName(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const trimmedPath = parsed.pathname.replace(/\/+$/, '');
    const segment = trimmedPath.length > 0 ? basename(trimmedPath) : '';
    return segment.length > 0 ? `${parsed.hostname} / ${segment}` : parsed.hostname;
  } catch {
    return rawUrl.slice(0, 80);
  }
}

function deriveTextDisplayName(content: string): string {
  const firstLine =
    content
      .split(/\r?\n/)
      .map((line) => line.replace(/^#+\s*/, '').trim())
      .find((line) => line.length > 0) ?? content.trim();
  return firstLine.length > 48 ? `${firstLine.slice(0, 45)}...` : firstLine;
}

function safeResolveInside(rootDir: string, relPath: string): string | undefined {
  const normalizedRoot = resolve(rootDir);
  const candidate = resolve(normalizedRoot, relPath);
  const rel = relative(normalizedRoot, candidate);
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return undefined;
  return candidate;
}

function classifyProjectChangePath(
  paths: ProjectDirectoryPaths,
  changedPath: string,
): ProjectChangeArea | undefined {
  const normalized = normalize(changedPath);
  if (normalized === normalize(paths.projectFile)) return 'meta';
  if (normalized === normalize(paths.instructionsFile)) return 'instructions';
  if (isSameOrInside(normalized, paths.memoryDir)) return 'memory';
  if (isSameOrInside(normalized, paths.filesDir)) return 'files';
  if (isSameOrInside(normalized, paths.outputsDir)) return 'outputs';
  if (isSameOrInside(normalized, paths.rolesDir)) return 'roles';
  if (normalized === normalize(paths.setupScriptFile)) return 'scripts';
  if (normalized === normalize(paths.cleanupScriptFile)) return 'scripts';
  if (normalized === normalize(paths.worktreesFile)) return 'worktrees';
  return undefined;
}

function isSameOrInside(target: string, parent: string): boolean {
  const rel = relative(normalize(parent), normalize(target));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function normalizeKimiProjectMeta(
  raw: Record<string, unknown>,
  projectId: string,
  paths: ProjectDirectoryPaths,
): KimiProjectMeta | undefined {
  const name = typeof raw['name'] === 'string' && raw['name'].trim().length > 0 ? raw['name'].trim() : undefined;
  if (name === undefined) return undefined;
  const rawFiles = Array.isArray(raw['files']) ? raw['files'] : [];
  const files: ProjectFileEntry[] = [];
  for (const item of rawFiles) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    const id = typeof record['id'] === 'string' ? record['id'] : undefined;
    const rawKind = record['kind'];
    let kind: ProjectFileKind | undefined;
    if (rawKind === 'file' || rawKind === 'folder' || rawKind === 'link' || rawKind === 'text') {
      kind = rawKind;
    } else if (rawKind === 'workspace' || rawKind === 'uploaded') {
      kind = 'file';
    }
    const fileName = typeof record['name'] === 'string' ? record['name'] : undefined;
    const rawPath = typeof record['path'] === 'string' ? record['path'] : kind === 'text' ? '' : undefined;
    if (id === undefined || kind === undefined || fileName === undefined || rawPath === undefined) continue;
    const filePath =
      rawKind === 'uploaded' && rawPath.length > 0 && !isAbsolute(rawPath)
        ? join(paths.filesDir, rawPath)
        : rawPath;
    files.push({
      id,
      kind,
      name: fileName,
      path: filePath,
      ...(typeof record['content'] === 'string' ? { content: record['content'] } : {}),
      ...(typeof record['size'] === 'number' ? { size: record['size'] } : {}),
      ...(typeof record['mimeType'] === 'string' ? { mimeType: record['mimeType'] } : {}),
      ...(typeof record['note'] === 'string' && record['note'].length > 0 ? { note: record['note'] } : {}),
      createdAt: typeof record['createdAt'] === 'number' ? record['createdAt'] : 0,
      updatedAt: typeof record['updatedAt'] === 'number' ? record['updatedAt'] : 0,
    });
  }
  const rawAuthorized = Array.isArray(raw['authorizedPaths']) ? raw['authorizedPaths'] : [];
  const authorizedPaths = [
    ...new Set(
      rawAuthorized
        .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        .map((item) => normalize(item.trim())),
    ),
  ];
  return {
    version: PROJECT_META_VERSION,
    id: typeof raw['id'] === 'string' && PROJECT_ID_PATTERN.test(raw['id']) ? raw['id'] : projectId,
    name,
    description: typeof raw['description'] === 'string' ? raw['description'] : '',
    ...(typeof raw['workspaceId'] === 'string' && raw['workspaceId'].length > 0
      ? { workspaceId: raw['workspaceId'] }
      : {}),
    ...(typeof raw['workspacePath'] === 'string' && raw['workspacePath'].length > 0
      ? { workspacePath: raw['workspacePath'] }
      : {}),
    ...(typeof raw['coordinatorSessionId'] === 'string' && raw['coordinatorSessionId'].length > 0
      ? { coordinatorSessionId: raw['coordinatorSessionId'] }
      : {}),
    ...(typeof raw['defaultThreadModel'] === 'string' && raw['defaultThreadModel'].length > 0
      ? { defaultThreadModel: raw['defaultThreadModel'] }
      : {}),
    ...(typeof raw['defaultThreadThinking'] === 'string' && raw['defaultThreadThinking'].length > 0
      ? { defaultThreadThinking: raw['defaultThreadThinking'] }
      : {}),
    ...(typeof raw['maxConcurrentThreads'] === 'number'
      ? { maxConcurrentThreads: raw['maxConcurrentThreads'] }
      : {}),
    ...(authorizedPaths.length > 0 ? { authorizedPaths } : {}),
    files,
    createdAt: typeof raw['createdAt'] === 'number' ? raw['createdAt'] : 0,
    updatedAt: typeof raw['updatedAt'] === 'number' ? raw['updatedAt'] : 0,
  };
}

function parseRoleText(
  roleName: string,
  fullPath: string,
  raw: string,
  updatedAt: number,
): ProjectRoleEntry {
  const parsed = parseAgentFileText({ path: fullPath, source: 'project', text: raw });
  const frontmatter = parseFrontmatter(raw).data;
  const record =
    frontmatter !== null && typeof frontmatter === 'object' && !Array.isArray(frontmatter)
      ? (frontmatter as Record<string, unknown>)
      : {};
  const model = typeof record['model'] === 'string' && record['model'].trim().length > 0
    ? record['model'].trim()
    : undefined;
  const thinking = typeof record['thinking'] === 'string' && record['thinking'].trim().length > 0
    ? record['thinking'].trim()
    : undefined;
  return {
    id: roleName,
    name: parsed.name || roleName,
    file: `${parsed.name || roleName}.md`,
    description: parsed.description,
    ...(parsed.whenToUse === undefined ? {} : { whenToUse: parsed.whenToUse }),
    ...(parsed.tools === undefined ? {} : { tools: parsed.tools }),
    ...(parsed.disallowedTools === undefined ? {} : { disallowedTools: parsed.disallowedTools }),
    ...(model === undefined ? {} : { model }),
    ...(thinking === undefined ? {} : { thinking }),
    prompt: parsed.prompt,
    raw,
    updatedAt,
  };
}

const ROLE_CHANGE_FIELDS: readonly RoleFieldChange['field'][] = [
  'name',
  'whenToUse',
  'model',
  'thinking',
  'prompt',
  'icon',
  'color',
];

function diffRoleFields(
  before: ProjectRoleEntry | undefined,
  after: ProjectRoleEntry,
): readonly RoleFieldChange[] {
  return ROLE_CHANGE_FIELDS.filter((field) => before?.[field] !== after[field]).map((field) => ({
    field,
    ...(before?.[field] === undefined ? {} : { before: before[field] }),
    ...(after[field] === undefined ? {} : { after: after[field] }),
  }));
}

function serializeRoleMarkdown(roleName: string, input: WriteProjectRoleInput): string {
  const description = (input.description ?? '').trim();
  const prompt = (input.prompt ?? '').trim();
  if (description.length === 0) {
    throw new Error2(ErrorCodes.REQUEST_INVALID, 'Role description must not be empty');
  }
  if (prompt.length === 0) {
    throw new Error2(ErrorCodes.REQUEST_INVALID, 'Role prompt must not be empty');
  }
  const frontmatter: Record<string, unknown> = {
    name: roleName,
    description,
    ...(input.whenToUse !== undefined && input.whenToUse.trim().length > 0
      ? { whenToUse: input.whenToUse.trim() }
      : {}),
    ...(input.tools !== undefined && input.tools.length > 0 ? { tools: [...input.tools] } : {}),
    ...(input.disallowedTools !== undefined && input.disallowedTools.length > 0
      ? { disallowedTools: [...input.disallowedTools] }
      : {}),
    ...(input.model !== undefined && input.model.trim().length > 0 ? { model: input.model.trim() } : {}),
    ...(input.thinking !== undefined && input.thinking.trim().length > 0
      ? { thinking: input.thinking.trim() }
      : {}),
  };
  const yaml = dumpYaml(frontmatter, { lineWidth: 120, noRefs: true }).trimEnd();
  return `---\n${yaml}\n---\n\n${prompt}\n`;
}

export function inferMimeType(fileName: string): string {
  const ext = extname(fileName).toLowerCase();
  return MIME_BY_EXT[ext] ?? 'application/octet-stream';
}

function sha256(content: string): string {
  return createHash('sha256').update(content).digest('hex');
}

async function readScriptChanges(
  file: string,
): Promise<Partial<Record<ProjectScriptKind, ProjectScriptChange>>> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return {};
  }
  if (raw === null || typeof raw !== 'object') return {};
  const changes: Partial<Record<ProjectScriptKind, ProjectScriptChange>> = {};
  for (const kind of ['setup', 'cleanup'] as const) {
    const entry = (raw as Record<string, Partial<ProjectScriptChange> | undefined>)[kind];
    if (typeof entry?.threadId !== 'string' || typeof entry.title !== 'string') continue;
    changes[kind] = {
      threadId: entry.threadId,
      title: entry.title,
      at: typeof entry.at === 'number' ? entry.at : 0,
    };
  }
  return changes;
}

async function readTextOrEmpty(filePath: string): Promise<string> {
  try {
    return await readFile(filePath, 'utf8');
  } catch (error) {
    if (isEnoent(error)) return '';
    throw error;
  }
}

async function ensureFileExists(filePath: string, initialContent: string): Promise<void> {
  if (await pathExists(filePath)) return;
  await mkdir(join(filePath, '..'), { recursive: true });
  await atomicWriteText(filePath, initialContent);
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await stat(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function atomicWriteText(targetPath: string, content: string): Promise<void> {
  await atomicWriteBytes(targetPath, Buffer.from(content, 'utf8'));
}

async function atomicWriteBytes(targetPath: string, bytes: Uint8Array): Promise<void> {
  const dir = join(targetPath, '..');
  await mkdir(dir, { recursive: true });
  const tempPath = join(dir, `.tmp-${randomUUID()}`);
  await writeFile(tempPath, bytes);
  await rename(tempPath, targetPath);
}

async function assertExistingWorkspaceDirectory(rawPath: string): Promise<string> {
  const trimmed = rawPath.trim();
  if (trimmed.length === 0) {
    throw new Error2(ErrorCodes.REQUEST_INVALID, 'Workspace directory is required');
  }
  const normalized = normalize(trimmed);
  if (!isAbsolute(normalized)) {
    throw new Error2(ErrorCodes.REQUEST_INVALID, `Workspace directory must be an absolute path: ${trimmed}`);
  }
  let info;
  try {
    info = await stat(normalized);
  } catch {
    throw new Error2(ErrorCodes.REQUEST_INVALID, `Workspace directory does not exist: ${normalized}`);
  }
  if (!info.isDirectory()) {
    throw new Error2(ErrorCodes.REQUEST_INVALID, `Workspace path must be a directory: ${normalized}`);
  }
  return normalized;
}

function isEnoent(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as NodeJS.ErrnoException).code === 'ENOENT';
}
