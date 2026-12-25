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
import { basename, dirname, isAbsolute, join, normalize, relative, resolve } from 'pathe';

import { Disposable, type IDisposable, toDisposable } from '#/_base/di/lifecycle';
import { Emitter, type Event } from '#/_base/event';
import { ILogService } from '#/_base/log/log';
import { FrontmatterError } from '#/_base/text/frontmatter';
import { TimeoutTimer } from '#/_base/utils/timer';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { Error2, ErrorCodes } from '#/errors';
import { watchCandidates, type WatchHandle } from '#human/utils/watch';

import { entryRoot, inferMimeType, listFolder, resolveInEntry, withDiskState } from './projectFolders';
import { normalizeKimiProjectMeta, patchKimiProjectMeta } from './projectMeta';
import { canonicalPath, isInsideDir, isSameOrInsidePath } from './projectPaths';
import {
  compareRoles,
  defaultRoleFiles,
  diffRole,
  findRole,
  newRoleId,
  parseRole,
  serializeRole,
  unusedAppearance,
} from './projectRoles';
import {
  IProjectStoreService,
  type AddProjectContextItemInput,
  type AddUploadedProjectFileInput,
  type AddWorkspaceProjectFileInput,
  type CreateProjectInput,
  type ProjectDeleteParticipant,
  type ResolvedProjectFileContent,
  type ReviewedInstructions,
  type UpdateProjectFileInput,
  type UpdateProjectInput,
  type WriteProjectRoleInput,
} from './projectStore';
import {
  PROJECT_MEMORY_INDEX_FILE,
  PROJECT_META_VERSION,
  type ProjectActivity,
  type ProjectChangeArea,
  type ProjectChangedEvent,
  type ProjectContentFingerprint,
  type ProjectDirectoryPaths,
  type ProjectFileEntry,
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
  type ProjectDailyUsageReport,
  type WriteProjectRoleResult,
} from './projectTypes';
import { ProjectThreadsReader } from './projectThreadsReader';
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
const OUTPUT_AUTHORS_FILE = 'output-authors.json';
const SAVED_INSTRUCTIONS_FILE = 'instructions.json';
/** Stays when the record is lost, so that a project adopts its Instructions only once. */
const INSTRUCTIONS_ADOPTED_FILE = 'instructions-adopted.json';
const OUTPUT_FILE_ID_PREFIX = 'output:';
const DELETED_DIR_NAME = '.deleted';
const SAVED_DIR_NAME = 'saved';
const SESSIONS_DIR_NAME = 'sessions';
const WATCH_DEBOUNCE_MS = 150;
const PROJECT_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;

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
  private readonly threadsReader: ProjectThreadsReader;
  private readonly deleteParticipants = new Set<ProjectDeleteParticipant>();

  constructor(
    @IBootstrapService bootstrap: IBootstrapService,
    @ILogService private readonly log: ILogService,
  ) {
    super();
    this.projectsDir = join(bootstrap.homeDir, PROJECTS_DIR_NAME);
    this.threadsReader = new ProjectThreadsReader(join(bootstrap.homeDir, SESSIONS_DIR_NAME), Date.now());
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
      const meta = await this.readMetaRaw(entry).catch((error: unknown) => {
        this.log.warn('skipped a project that cannot be read', { projectId: entry, error: String(error) });
        return undefined;
      });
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
    const [memoryIndexContent, files] = await Promise.all([
      readTextOrEmpty(paths.memoryIndexFile),
      Promise.all(meta.files.map((entry) => withDiskState(entry, meta.workspacePath))),
    ]);
    return {
      meta: { ...meta, files },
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
        coordinatorModels: [],
        defaultThreadModels: [],
        ...(input.maxConcurrentThreads !== undefined
          ? { maxConcurrentThreads: input.maxConcurrentThreads }
          : {}),
        files: [],
        createdAt: now,
        updatedAt: now,
      };
      const checked = patchKimiProjectMeta(meta, {
        coordinatorModels: input.coordinatorModels,
        coordinatorModel: input.coordinatorModel,
        coordinatorThinking: input.coordinatorThinking,
        defaultThreadModels: input.defaultThreadModels,
        defaultThreadModel: input.defaultThreadModel,
        defaultThreadThinking: input.defaultThreadThinking,
        maxConcurrentThreads: input.maxConcurrentThreads,
      });
      for (const role of defaultRoleFiles(input.locale)) {
        await writeInside(paths.rootDir, join(paths.rolesDir, `${role.id}.md`), role.text);
      }
      await this.writeMeta(paths, checked);
      await writeInside(paths.rootDir, paths.instructionsFile, input.instructions ?? '');
      await this.recordInstructions(paths, input.instructions ?? '');
      await ensureFileExists(paths.rootDir, paths.memoryIndexFile, '');
      this.emitChange(projectId, ['created', 'meta']);
      return checked;
    });
  }

  async update(projectId: string, patch: UpdateProjectInput): Promise<KimiProjectMeta> {
    assertValidProjectId(projectId);
    return this.withProjectLock(projectId, async () => {
      const existing = await this.requireMeta(projectId);
      const workspacePath =
        patch.workspacePath === undefined
          ? existing.workspacePath
          : await assertExistingWorkspaceDirectory(patch.workspacePath);
      const moved = workspacePath !== existing.workspacePath;
      if (moved && (await this.threadsReader.isAtWork(existing.coordinatorSessionId))) {
        throw new Error2(
          ErrorCodes.SESSION_BUSY,
          'The project folder cannot change while a thread is working',
        );
      }
      const updated: KimiProjectMeta = {
        ...patchKimiProjectMeta(existing, {
          ...patch,
          ...(moved && patch.workspaceId === undefined ? { workspaceId: null } : {}),
        }),
        ...(workspacePath === undefined ? {} : { workspacePath }),
        updatedAt: Date.now(),
      };
      await this.writeMeta(this.pathsOf(projectId), updated);
      this.emitChange(projectId, ['meta']);
      return updated;
    });
  }

  async delete(projectId: string): Promise<void> {
    assertValidProjectId(projectId);
    await this.requireMeta(projectId);
    const participants = [...this.deleteParticipants];
    await Promise.all(participants.map(async (participant) => participant.prepare?.(projectId)));
    await this.withProjectLock(projectId, async () => {
      await this.requireMeta(projectId);
      const paths = this.pathsOf(projectId);
      await this.keepWorkOfDeletedProject(projectId, paths);
      const watcher = this.watchers.get(projectId);
      if (watcher !== undefined) {
        watcher.timer.dispose();
        watcher.handle.dispose();
        this.watchers.delete(projectId);
      }
      await rm(paths.rootDir, { recursive: true, force: true });
      await rm(paths.approvalsDir, { recursive: true, force: true });
    });
    await Promise.all(participants.map(async (participant) => participant.finish?.(projectId)));
    this.emitChange(projectId, ['deleted']);
  }

  registerDeleteParticipant(participant: ProjectDeleteParticipant): IDisposable {
    this.deleteParticipants.add(participant);
    return toDisposable(() => this.deleteParticipants.delete(participant));
  }

  async wasDeleted(projectId: string): Promise<boolean> {
    if (!PROJECT_ID_PATTERN.test(projectId)) return false;
    return stat(this.pathsOf(projectId).rootDir).then(() => false, isEnoent);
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
      await writeInside(paths.rootDir, paths.instructionsFile, content);
      await this.recordInstructions(paths, content);
      await this.touchUpdatedAt(projectId, paths);
      this.emitChange(projectId, ['instructions']);
    });
  }

  async adoptInstructions(projectId: string): Promise<void> {
    if ((await this.get(projectId)) === undefined) return;
    await this.withProjectLock(projectId, async () => {
      const paths = this.pathsOf(projectId);
      const known = await Promise.all(
        [INSTRUCTIONS_ADOPTED_FILE, SAVED_INSTRUCTIONS_FILE].map((file) => pathExists(join(paths.approvalsDir, file))),
      );
      if (known.includes(true) || (await this.get(projectId)) === undefined) return;
      await this.recordInstructions(paths, await this.readInstructionsUnchecked(paths));
    });
  }

  async instructionsForReview(projectId: string): Promise<ReviewedInstructions> {
    assertValidProjectId(projectId);
    return this.withProjectLock(projectId, async () => {
      const paths = this.pathsOf(projectId);
      const text = await this.readInstructionsUnchecked(paths);
      const saved = await readSavedInstructionsHash(join(paths.approvalsDir, SAVED_INSTRUCTIONS_FILE));
      return { text, verified: saved === sha256(text) };
    });
  }

  private async recordInstructions(paths: ProjectDirectoryPaths, content: string): Promise<void> {
    const root = join(paths.approvalsDir, '..', '..');
    const now = Date.now();
    const write = (file: string, value: object): Promise<void> =>
      writeInside(root, join(paths.approvalsDir, file), `${JSON.stringify(value, null, 2)}\n`);
    await write(SAVED_INSTRUCTIONS_FILE, { version: 1, sha256: sha256(content), savedAt: now });
    await write(INSTRUCTIONS_ADOPTED_FILE, { version: 1, at: now });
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
      await ensureFileExists(paths.rootDir, fullPath, '');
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
      await writeInside(paths.rootDir, fullPath, content);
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
        await assertInside(paths.rootDir, fullPath);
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

  async readRole(projectId: string, roleId: string): Promise<ProjectRoleEntry | undefined> {
    await this.requireMeta(projectId);
    return findRole(await this.listRolesUnchecked(this.pathsOf(projectId)), roleId);
  }

  async requireReadableRole(projectId: string, roleId: string): Promise<ProjectRoleEntry | undefined> {
    const { rolesDir } = this.pathsOf(projectId);
    const names = await readdir(rolesDir).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    });
    const name = names.find((candidate) => candidate.replace(/\.md$/i, '') === roleId && /\.md$/i.test(candidate));
    if (name === undefined) return undefined;
    const file = join(rolesDir, name);
    const [raw, info] = await Promise.all([readFile(file, 'utf8'), stat(file)]);
    return parseRole(roleId, raw, Math.round(info.mtimeMs));
  }

  async writeRole(
    projectId: string,
    roleId: string | undefined,
    input: WriteProjectRoleInput,
  ): Promise<WriteProjectRoleResult> {
    assertValidProjectId(projectId);
    return this.withProjectLock(projectId, async () => {
      await this.requireMeta(projectId);
      const paths = this.pathsOf(projectId);
      const roles = await this.listRolesUnchecked(paths);
      const before = roleId === undefined ? undefined : requireRole(roles, roleId);
      let id: string;
      let text: string;
      if (before === undefined) {
        const name = input.name ?? (input.raw === undefined ? '' : parseRoleOrThrow('', input.raw).name);
        text = serializeRole(undefined, {
          ...input,
          name,
          icon: input.icon || unusedAppearance(roles).icon,
          color: input.color ?? unusedAppearance(roles).color,
        });
        id = newRoleId(name, await this.takenRoleIds(paths));
      } else {
        id = before.id;
        text = serializeRole(before.raw, input);
      }
      const fullPath = join(paths.rolesDir, `${id}.md`);
      const parsed = parseRoleOrThrow(id, text);
      const changes = diffRole(before, parsed);
      if (before !== undefined && rolesEqual(before, parsed)) {
        return { role: before, created: false, changes };
      }
      await this.ensureProjectLayout(paths);
      await writeInside(paths.rootDir, fullPath, text);
      const info = await stat(fullPath);
      await this.touchUpdatedAt(projectId, paths);
      this.emitChange(projectId, ['roles']);
      return {
        role: { ...parsed, updatedAt: Math.round(info.mtimeMs) },
        created: before === undefined,
        changes,
      };
    });
  }

  async deleteRole(projectId: string, roleId: string): Promise<void> {
    assertValidProjectId(projectId);
    await this.withProjectLock(projectId, async () => {
      await this.requireMeta(projectId);
      const paths = this.pathsOf(projectId);
      const role = requireRole(await this.listRolesUnchecked(paths), roleId);
      const file = join(paths.rolesDir, role.file);
      await assertInside(paths.rootDir, file);
      await rm(file, { force: true });
      await this.touchUpdatedAt(projectId, paths);
      this.emitChange(projectId, ['roles']);
    });
  }

  async addContextItem(
    projectId: string,
    input: AddProjectContextItemInput,
  ): Promise<ProjectFileEntry> {
    assertValidProjectId(projectId);
    return this.withProjectLock(projectId, async () => {
      const meta = await this.requireMeta(projectId);
      const paths = this.pathsOf(projectId);
      const now = Date.now();
      const note =
        input.note !== undefined && input.note.trim().length > 0 ? input.note.trim() : undefined;

      if (input.kind === 'file' || input.kind === 'folder') {
        const { kind } = input;
        const trimmedPath = input.path.trim();
        if (trimmedPath.length === 0) {
          throw new Error2(ErrorCodes.REQUEST_INVALID, 'Path must not be empty');
        }
        const normalizedPath = isAbsolute(trimmedPath)
          ? normalize(trimmedPath)
          : meta.workspacePath !== undefined
            ? resolve(meta.workspacePath, trimmedPath)
            : normalize(trimmedPath);
        if (kind === 'folder') await assertDirectory(normalizedPath);
        const displayName =
          input.name !== undefined && input.name.trim().length > 0
            ? input.name.trim()
            : basename(normalizedPath) || normalizedPath;
        const existingIndex = meta.files.findIndex(
          (item) => item.kind === kind && item.path === normalizedPath,
        );
        const entry: ProjectFileEntry = {
          id: existingIndex >= 0 ? meta.files[existingIndex]!.id : `ctx_${randomUUID().slice(0, 12)}`,
          kind,
          name: displayName,
          path: normalizedPath,
          ...(kind === 'file' ? { mimeType: inferMimeType(normalizedPath) } : {}),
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
        await this.writeMeta(paths, updated);
        this.emitChange(projectId, ['files', 'meta']);
        return withDiskState(entry, meta.workspacePath);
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
        await this.writeMeta(paths, updated);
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
      await this.writeMeta(paths, updated);
      this.emitChange(projectId, ['files', 'meta']);
      return entry;
    });
  }

  async addUploadedFile(
    projectId: string,
    input: AddUploadedProjectFileInput,
  ): Promise<ProjectFileEntry> {
    assertValidProjectId(projectId);
    const name = basename(input.name.replaceAll('\\', '/').replaceAll('\0', '')).trim();
    if (name.length === 0 || name === '.' || name === '..') {
      throw new Error2(ErrorCodes.REQUEST_INVALID, `Invalid file name "${input.name}"`);
    }
    return this.withProjectLock(projectId, async () => {
      const meta = await this.requireMeta(projectId);
      const paths = this.pathsOf(projectId);
      const id = `ctx_${randomUUID().slice(0, 12)}`;
      const path = join(paths.filesDir, id, name);
      await writeInside(paths.rootDir, path, input.bytes);
      const now = Date.now();
      const note = input.note?.trim();
      const entry: ProjectFileEntry = {
        id,
        kind: 'file',
        name,
        path,
        size: input.bytes.byteLength,
        mimeType: input.mimeType?.trim() || inferMimeType(name),
        ...(note ? { note } : {}),
        createdAt: now,
        updatedAt: now,
      };
      await this.writeMeta(paths, { ...meta, files: [...meta.files, entry], updatedAt: now });
      this.emitChange(projectId, ['files', 'meta']);
      return entry;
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

    const isAllowed = allowedRoots.some((root) => isSameOrInsidePath(resolvedPath, root));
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
      const { revokedPaths = [], ...rest } = meta;
      const stillRevoked = revokedPaths.filter((item) => item !== resolvedPath);
      const updated: KimiProjectMeta = {
        ...rest,
        ...(stillRevoked.length > 0 ? { revokedPaths: stillRevoked } : {}),
        authorizedPaths: [...existing, resolvedPath],
        updatedAt: Date.now(),
      };
      await this.writeMeta(paths, updated);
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
        if (!(await pathExists(absPath))) throw fileNotFound(fileId);
        await assertInside(paths.rootDir, absPath);
        await rm(absPath, { force: true });
        await this.touchUpdatedAt(projectId, paths);
        this.emitChange(projectId, ['outputs']);
        return;
      }
      const target = meta.files.find((entry) => entry.id === fileId);
      if (target === undefined) {
        throw fileNotFound(fileId);
      }
      const updated: KimiProjectMeta = {
        ...meta,
        files: meta.files.filter((entry) => entry.id !== fileId),
        updatedAt: Date.now(),
      };
      if (target.kind === 'file' && isInsideDir(target.path, paths.filesDir)) {
        const holder = join(paths.filesDir, target.id);
        const stored = isInsideDir(target.path, holder) ? holder : target.path;
        await assertInside(paths.rootDir, stored);
        await rm(stored, { recursive: true, force: true });
      }
      await this.writeMeta(paths, updated);
      this.emitChange(projectId, ['files', 'meta']);
    });
  }

  async relocateFile(projectId: string, fileId: string, path: string): Promise<ProjectFileEntry> {
    const normalized = normalize(path.trim());
    if (!isAbsolute(normalized)) {
      throw new Error2(ErrorCodes.REQUEST_INVALID, `Path must be absolute: "${path}"`);
    }
    return this.patchFile(projectId, fileId, async (entry) => {
      if (entry.kind !== 'file' && entry.kind !== 'folder') {
        throw new Error2(ErrorCodes.REQUEST_INVALID, `"${entry.name}" has no place on disk`);
      }
      const info = await stat(normalized).catch(() => undefined);
      if (info === undefined) throw fileNotFound(normalized);
      if (info.isDirectory() !== (entry.kind === 'folder')) {
        throw new Error2(
          ErrorCodes.REQUEST_INVALID,
          `"${normalized}" is ${info.isDirectory() ? 'a folder' : 'not a folder'}`,
        );
      }
      const keepsOwnName = entry.name !== basename(entry.path);
      return {
        ...entry,
        path: normalized,
        ...(keepsOwnName ? {} : { name: basename(normalized) }),
        ...(entry.kind === 'file' ? { mimeType: inferMimeType(normalized) } : {}),
      };
    });
  }

  async updateFile(
    projectId: string,
    fileId: string,
    patch: UpdateProjectFileInput,
  ): Promise<ProjectFileEntry> {
    return this.patchFile(projectId, fileId, (entry) => {
      const name = patch.name === undefined ? entry.name : patch.name.trim();
      if (name.length === 0) {
        throw new Error2(ErrorCodes.REQUEST_INVALID, 'File name must not be empty');
      }
      const { note: previousNote, ...rest } = entry;
      const note = patch.note === undefined ? previousNote : patch.note.trim();
      return { ...rest, name, ...(note ? { note } : {}) };
    });
  }

  async listFileEntries(
    projectId: string,
    fileId: string,
    subPath?: string,
  ): Promise<readonly ProjectFolderEntry[]> {
    const meta = await this.requireMeta(projectId);
    const entry = requireFile(meta, fileId);
    if (entry.kind !== 'folder') {
      throw new Error2(ErrorCodes.REQUEST_INVALID, `"${entry.name}" is not a folder`);
    }
    return listFolder(entryRoot(entry, meta.workspacePath), subPath);
  }

  async resolveFilePath(projectId: string, fileId: string, subPath?: string): Promise<string> {
    const meta = await this.requireMeta(projectId);
    if (fileId.startsWith(OUTPUT_FILE_ID_PREFIX)) {
      if (subPath?.trim()) throw fileNotFound(`${fileId}/${subPath}`);
      return resolveInEntry(
        this.pathsOf(projectId).outputsDir,
        fileId.slice(OUTPUT_FILE_ID_PREFIX.length),
      );
    }
    const entry = requireFile(meta, fileId);
    const root = entryRoot(entry, meta.workspacePath);
    if (entry.kind !== 'folder' && subPath?.trim()) throw fileNotFound(`${entry.name}/${subPath}`);
    return resolveInEntry(root, subPath);
  }

  async revokeAuthorizedPath(projectId: string, path: string): Promise<KimiProjectMeta> {
    assertValidProjectId(projectId);
    return this.withProjectLock(projectId, async () => {
      const meta = await this.requireMeta(projectId);
      const revoked = normalize(path.trim());
      const { authorizedPaths = [], revokedPaths = [], ...rest } = meta;
      const remaining = authorizedPaths.filter((item) => item !== revoked);
      if (remaining.length === authorizedPaths.length) return meta;
      const updated: KimiProjectMeta = {
        ...rest,
        ...(remaining.length > 0 ? { authorizedPaths: remaining } : {}),
        revokedPaths: [...revokedPaths, revoked],
        updatedAt: Date.now(),
      };
      await this.writeMeta(this.pathsOf(projectId), updated);
      this.emitChange(projectId, ['files', 'meta']);
      return updated;
    });
  }

  async threadCounts(projectId: string): Promise<ProjectThreadCounts> {
    return this.threadsReader.counts((await this.requireMeta(projectId)).coordinatorSessionId);
  }

  async activity(projectId: string): Promise<ProjectActivity> {
    return this.threadsReader.activity((await this.requireMeta(projectId)).coordinatorSessionId);
  }

  async usageLimitResetsAt(projectId: string): Promise<number | undefined> {
    return this.threadsReader.usageLimitResetsAt((await this.requireMeta(projectId)).coordinatorSessionId);
  }

  async usage(projectId: string): Promise<ProjectUsage> {
    const meta = await this.requireMeta(projectId);
    const outputs = await this.listOutputsUnchecked(this.pathsOf(projectId));
    return this.threadsReader.usage(projectId, meta.coordinatorSessionId, outputs.length);
  }

  async dailyUsage(projectId: string, timeZone?: string): Promise<ProjectDailyUsageReport> {
    const meta = await this.requireMeta(projectId);
    return this.threadsReader.dailyUsage(projectId, meta.coordinatorSessionId, meta.createdAt, timeZone);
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
      await resolveInEntry(paths.outputsDir, relOutput);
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

  async recordOutputAuthor(
    projectId: string,
    paths: readonly string[],
    { threadId, since }: { readonly threadId: string | undefined; readonly since: number },
  ): Promise<void> {
    await this.withProjectLock(projectId, async () => {
      const { approvalsDir, outputsDir } = this.pathsOf(projectId);
      const file = join(approvalsDir, OUTPUT_AUTHORS_FILE);
      const authors = await readOutputAuthors(file);
      const now = Date.now();
      // Who was recorded while this call ran made the file with a call of its own.
      const own = paths.filter((path) => (authors[path]?.at ?? 0) < since);
      if (own.length === 0) return;
      const kept = await Promise.all(
        Object.entries(authors).map(async (entry) => ((await fileExists(join(outputsDir, entry[0]))) ? [entry] : [])),
      );
      const next = {
        ...Object.fromEntries(kept.flat()),
        ...Object.fromEntries(own.map((path) => [path, { ...(threadId === undefined ? {} : { threadId }), at: now }])),
      };
      await writeInside(join(approvalsDir, '..', '..'), file, `${JSON.stringify(next, null, 2)}\n`);
    });
    this.emitChange(projectId, ['outputs']);
  }

  async recordScriptChange(
    projectId: string,
    kind: ProjectScriptKind,
    by: ProjectScriptAuthor | undefined,
  ): Promise<void> {
    await this.withProjectLock(projectId, async () => {
      const { approvalsDir } = this.pathsOf(projectId);
      const file = join(approvalsDir, SCRIPT_CHANGES_FILE);
      const { [kind]: _previous, ...others } = await readScriptChanges(file);
      const next =
        by === undefined
          ? others
          : { ...others, [kind]: { threadId: by.threadId, title: by.title, at: Date.now() } };
      await writeInside(join(approvalsDir, '..', '..'), file, `${JSON.stringify(next, null, 2)}\n`);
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
        id: role.id,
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

  private async keepWorkOfDeletedProject(
    projectId: string,
    paths: ProjectDirectoryPaths,
  ): Promise<void> {
    const deletedDir = join(this.projectsDir, DELETED_DIR_NAME);
    const saved = join(paths.rootDir, SAVED_DIR_NAME);
    const keptSaved = join(deletedDir, `${projectId}-${SAVED_DIR_NAME}`);
    await mkdir(deletedDir, { recursive: true });
    const movedSaved = await moveIfExists(saved, keptSaved);
    try {
      await moveIfExists(paths.worktreesFile, join(deletedDir, `${projectId}-${WORKTREES_FILE}`));
    } catch (error) {
      if (movedSaved) await rename(keptSaved, saved);
      throw error;
    }
  }

  private async patchFile(
    projectId: string,
    fileId: string,
    patch: (entry: ProjectFileEntry) => ProjectFileEntry | Promise<ProjectFileEntry>,
  ): Promise<ProjectFileEntry> {
    assertValidProjectId(projectId);
    return this.withProjectLock(projectId, async () => {
      const meta = await this.requireMeta(projectId);
      const now = Date.now();
      const entry = { ...(await patch(requireFile(meta, fileId))), updatedAt: now };
      await this.writeMeta(this.pathsOf(projectId), {
        ...meta,
        files: meta.files.map((item) => (item.id === fileId ? entry : item)),
        updatedAt: now,
      });
      this.emitChange(projectId, ['files', 'meta']);
      return withDiskState(entry, meta.workspacePath);
    });
  }

  private async writeMeta(paths: ProjectDirectoryPaths, meta: KimiProjectMeta): Promise<void> {
    await writeInside(paths.rootDir, paths.projectFile, `${JSON.stringify(meta, null, 2)}\n`);
  }

  private async takenRoleIds(paths: ProjectDirectoryPaths): Promise<readonly string[]> {
    const names = await readdir(paths.rolesDir).catch(() => [] as string[]);
    return names.map((name) => name.replace(/\.md$/i, ''));
  }

  private async readMetaRaw(projectId: string): Promise<KimiProjectMeta | undefined> {
    const paths = this.pathsOf(projectId);
    try {
      const text = await readFile(paths.projectFile, 'utf8');
      const parsed = JSON.parse(text) as Record<string, unknown>;
      return normalizeKimiProjectMeta(parsed, projectId, paths);
    } catch (error) {
      if (isEnoent(error)) return undefined;
      if (error instanceof Error2) throw error;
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
      throw new Error2(ErrorCodes.PROJECT_NOT_FOUND, `Project "${projectId}" does not exist`);
    }
    return meta;
  }

  private async touchUpdatedAt(projectId: string, paths: ProjectDirectoryPaths): Promise<void> {
    const meta = await this.readMetaRaw(projectId);
    if (meta === undefined) return;
    const updated: KimiProjectMeta = { ...meta, updatedAt: Date.now() };
    await this.writeMeta(paths, updated);
  }

  private async readInstructionsUnchecked(paths: ProjectDirectoryPaths): Promise<string> {
    return readTextOrEmpty(paths.instructionsFile);
  }

  private async listMemoryUnchecked(
    paths: ProjectDirectoryPaths,
    includeContent: boolean,
  ): Promise<readonly ProjectMemoryEntry[]> {
    await ensureFileExists(paths.rootDir, paths.memoryIndexFile, '').catch(() => undefined);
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
    const [authors] = await Promise.all([
      readOutputAuthors(join(paths.approvalsDir, OUTPUT_AUTHORS_FILE)),
      walk(paths.outputsDir),
    ]);
    out.sort((a, b) => b.updatedAt - a.updatedAt);
    return out.map((output) => {
      const threadId = Object.hasOwn(authors, output.path) ? authors[output.path]?.threadId : undefined;
      return threadId === undefined ? output : { ...output, threadId };
    });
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
    roles.sort(compareRoles);
    return roles;
  }

  private async parseRoleFile(fullPath: string): Promise<ProjectRoleEntry | undefined> {
    try {
      const [raw, info] = await Promise.all([readFile(fullPath, 'utf8'), stat(fullPath)]);
      if (!info.isFile()) return undefined;
      return parseRole(basename(fullPath).replace(/\.md$/i, ''), raw, Math.round(info.mtimeMs));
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
  if (isSameOrInsidePath(normalized, paths.memoryDir)) return 'memory';
  if (isSameOrInsidePath(normalized, paths.filesDir)) return 'files';
  if (isSameOrInsidePath(normalized, paths.outputsDir)) return 'outputs';
  if (isSameOrInsidePath(normalized, paths.rolesDir)) return 'roles';
  if (normalized === normalize(paths.setupScriptFile)) return 'scripts';
  if (normalized === normalize(paths.cleanupScriptFile)) return 'scripts';
  if (normalized === normalize(paths.worktreesFile)) return 'worktrees';
  return undefined;
}

function requireRole(roles: readonly ProjectRoleEntry[], roleId: string): ProjectRoleEntry {
  const role = findRole(roles, roleId);
  if (role === undefined) {
    throw new Error2(ErrorCodes.PROJECT_ROLE_NOT_FOUND, `Role "${roleId}" does not exist`);
  }
  return role;
}

function parseRoleOrThrow(id: string, raw: string): ProjectRoleEntry {
  try {
    return parseRole(id, raw, Date.now());
  } catch (error) {
    if (!(error instanceof FrontmatterError)) throw error;
    throw new Error2(ErrorCodes.REQUEST_INVALID, `Invalid role file: ${error.message}`, { cause: error });
  }
}

function rolesEqual(before: ProjectRoleEntry, after: ProjectRoleEntry): boolean {
  const comparable = ({ raw: _raw, updatedAt: _updatedAt, ...role }: ProjectRoleEntry): string =>
    JSON.stringify(role);
  return comparable(before) === comparable(after);
}

function requireFile(meta: KimiProjectMeta, fileId: string): ProjectFileEntry {
  const entry = meta.files.find((item) => item.id === fileId);
  if (entry === undefined) throw fileNotFound(fileId);
  return entry;
}

function fileNotFound(what: string): Error2 {
  return new Error2(ErrorCodes.FILE_NOT_FOUND, `"${what}" was not found in the project`);
}

async function assertDirectory(path: string): Promise<void> {
  const info = await stat(path).catch(() => undefined);
  if (info === undefined) throw new Error2(ErrorCodes.REQUEST_INVALID, `Folder does not exist: ${path}`);
  if (!info.isDirectory()) throw new Error2(ErrorCodes.REQUEST_INVALID, `Not a folder: ${path}`);
}

async function moveIfExists(from: string, to: string): Promise<boolean> {
  try {
    await rename(from, to);
    return true;
  } catch (error) {
    if (isEnoent(error)) return false;
    throw error;
  }
}

function sha256(content: string): string {
  return createHash('sha256').update(content).digest('hex');
}

interface OutputAuthor {
  readonly threadId?: string;
  readonly at: number;
}

async function readOutputAuthors(file: string): Promise<Readonly<Record<string, OutputAuthor>>> {
  try {
    const raw: unknown = JSON.parse(await readFile(file, 'utf8'));
    if (raw === null || typeof raw !== 'object') return {};
    const entries = Object.entries(raw as Readonly<Record<string, Partial<OutputAuthor> | null>>);
    return Object.fromEntries(
      entries.flatMap(([path, author]) => {
        if (typeof author?.at !== 'number') return [];
        return [[path, { at: author.at, ...(typeof author.threadId === 'string' ? { threadId: author.threadId } : {}) }]];
      }),
    );
  } catch {
    return {};
  }
}

async function readSavedInstructionsHash(file: string): Promise<string | undefined> {
  try {
    const raw = JSON.parse(await readFile(file, 'utf8')) as { readonly sha256?: unknown } | null;
    return typeof raw?.sha256 === 'string' ? raw.sha256 : undefined;
  } catch {
    return undefined;
  }
}

async function fileExists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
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

async function ensureFileExists(root: string, filePath: string, initialContent: string): Promise<void> {
  if (await pathExists(filePath)) return;
  await writeInside(root, filePath, initialContent);
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await stat(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function assertInside(root: string, path: string): Promise<void> {
  const [parent, realRoot] = await Promise.all([canonicalPath(dirname(path)), canonicalPath(root)]);
  if (isSameOrInsidePath(parent, realRoot)) return;
  throw new Error2(ErrorCodes.FS_PATH_ESCAPES, `"${path}" leads out of the project through a link`);
}

async function writeInside(root: string, path: string, content: string | Uint8Array): Promise<void> {
  await assertInside(root, path);
  const dir = dirname(path);
  await mkdir(dir, { recursive: true });
  const tempPath = join(dir, `.tmp-${randomUUID()}`);
  await writeFile(tempPath, content);
  await rename(tempPath, path);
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

export { inferMimeType } from './projectFolders';
