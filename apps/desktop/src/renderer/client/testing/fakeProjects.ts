import {
  DaemonApiError,
  type AppEvent,
  type AppProjectClone,
  type AppProjectChangeArea,
  type AppProjectFile,
  type AppProjectFileSearchHit,
  type AppProjectFolderEntry,
  type AppProjectRole,
  type AppProjectRoleModel,
  type AppProjectSummary,
  type AppProjectThread,
  type AppProjectWorktree,
  type AppRoleFieldChange,
  type AppWorktreeLossCheck,
  type KimiWebApi,
  type PutProjectRoleInput,
  type UpdateProjectInput,
} from '../../core/api';
import { projectThreadCountsOf } from '../lib/projectThreads';
import {
  emptyProjectFixture,
  fakeSha256,
  mimeTypeOf,
  PROJECT_FIXTURE_NOW,
  projectFixtures,
  projectRoleFixture,
  projectSummaryOf,
  projectThreadFixture,
  projectUsageOf,
  recentFinishesOf,
  type FixtureFolderNode,
  type ProjectFixture,
} from './projectFixtures';
import { appSession } from './worktreeFixtures';

export interface FakeProjects {
  readonly api: Partial<KimiWebApi>;
  readonly projects: Map<string, ProjectFixture>;
  onEvent(listener: (event: AppEvent) => void): () => void;
  emit(event: AppEvent): void;
  setThread(sessionId: string, threadId: string, patch: Partial<AppProjectThread>): AppProjectThread;
}

type ProjectModelField =
  | 'coordinatorModels'
  | 'coordinatorModel'
  | 'coordinatorThinking'
  | 'defaultThreadModels'
  | 'defaultThreadModel'
  | 'defaultThreadThinking';

export interface FakeProjectsOptions {
  now?: () => string;
}

function apiError(code: number, msg: string): DaemonApiError {
  return new DaemonApiError({ code, msg, requestId: 'fake' });
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function withoutNulls(input: object): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(input).map(([key, value]) => [key, value === null ? undefined : value]),
  );
}

function slug(name: string): string {
  return name.trim().toLowerCase().replaceAll(/[^\p{L}\p{N}]+/gu, '-').replaceAll(/^-|-$/g, '') || 'role';
}

function baseName(path: string): string {
  return path.split('/').findLast(Boolean) ?? path;
}

interface SavedModels {
  models: AppProjectRoleModel[];
  model?: string;
  thinking?: string;
}

function savedModels(
  before: SavedModels,
  { models, model, thinking }: { models?: AppProjectRoleModel[]; model?: string | null; thinking?: string | null },
): SavedModels {
  let next = models ?? before.models;
  let level = models === undefined ? before.thinking : undefined;
  if (models === undefined && (model !== undefined || thinking !== undefined)) {
    const id = model === undefined ? before.model : model;
    level = (thinking === undefined ? before.thinking : thinking) || undefined;
    next = !id ? [] : [{ model: id, ...(level === undefined ? {} : { from: level, to: level }) }];
  }
  return { models: next, model: next[0]?.model, thinking: next.length === 0 ? level : (next[0]?.to ?? next[0]?.from) };
}

function savedRole(
  before: Pick<AppProjectRole, 'models' | 'model' | 'thinking'>,
  { models, model, thinking, access, ...fields }: PutProjectRoleInput,
): Partial<AppProjectRole> & Pick<AppProjectRole, 'models'> {
  return {
    ...fields,
    ...savedModels(before, { models, model, thinking }),
    ...(access === undefined ? {} : { access: access ?? undefined }),
  };
}

function savedProjectModels(
  before: Pick<AppProjectSummary, ProjectModelField>,
  input: Pick<UpdateProjectInput, ProjectModelField>,
): Pick<AppProjectSummary, ProjectModelField> {
  const coordinator = savedModels(
    { models: before.coordinatorModels, model: before.coordinatorModel, thinking: before.coordinatorThinking },
    { models: input.coordinatorModels, model: input.coordinatorModel, thinking: input.coordinatorThinking },
  );
  const threads = savedModels(
    { models: before.defaultThreadModels, model: before.defaultThreadModel, thinking: before.defaultThreadThinking },
    { models: input.defaultThreadModels, model: input.defaultThreadModel, thinking: input.defaultThreadThinking },
  );
  return {
    coordinatorModels: coordinator.models,
    coordinatorModel: coordinator.model,
    coordinatorThinking: coordinator.thinking,
    defaultThreadModels: threads.models,
    defaultThreadModel: threads.model,
    defaultThreadThinking: threads.thinking,
  };
}

function roleTexts(role: AppProjectRole): Partial<Record<AppRoleFieldChange['field'], string>> {
  const { access } = role;
  return {
    name: role.name,
    whenToUse: role.whenToUse,
    models: role.models.map(({ model, from, to }) => [model, from, to].filter(Boolean).join(' ')).join('\n') || undefined,
    tools: access === undefined ? undefined : JSON.stringify(access),
    prompt: role.prompt,
    icon: role.icon,
    color: role.color,
  };
}

export function createFakeProjects(
  fixtures: readonly ProjectFixture[] = projectFixtures(),
  options: FakeProjectsOptions = {},
): FakeProjects {
  const projects = new Map(fixtures.map((fixture) => [fixture.detail.id, clone(fixture)]));
  const listeners = new Set<(event: AppEvent) => void>();
  const now = options.now ?? (() => PROJECT_FIXTURE_NOW);
  let nextId = 1;
  const newId = (prefix: string): string => `${prefix}-${nextId++}`;
  const clones = new Map<string, AppProjectClone>();

  function fakeRepository(address: string) {
    const match = /([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(address.trim());
    if (match === null) return undefined;
    const [, owner, name] = match;
    const host = /^(?:https?:\/\/|git@)?([\w-]+\.[\w.-]+)[/:]/.exec(address.trim())?.[1] ?? 'github.com';
    return { address: `https://${host}/${owner}/${name}.git`, host, path: `${owner}/${name}`, name: name!, ssh: false };
  }

  function emit(event: AppEvent): void {
    for (const listener of listeners) listener(event);
  }

  function changed(projectId: string, ...areas: AppProjectChangeArea[]): void {
    const fixture = projects.get(projectId);
    if (fixture !== undefined) fixture.detail.updatedAt = now();
    queueMicrotask(() => {
      emit({ type: 'projectUpdated', projectId, areas, updatedAt: now() });
    });
  }

  function threadsChanged(fixture: ProjectFixture): void {
    fixture.detail.threadCounts = projectThreadCountsOf(fixture.threads);
    fixture.detail.recentFinishes = recentFinishesOf(fixture.threads);
    fixture.detail.lastActivityAt = now();
    queueMicrotask(() => {
      emit({ type: 'sessionThreadsUpdated', sessionId: fixture.sessionId });
    });
    changed(fixture.detail.id, 'threads');
  }

  function find(projectId: string): ProjectFixture {
    const fixture = projects.get(projectId);
    if (fixture === undefined) throw apiError(40424, `project ${projectId} not found`);
    return fixture;
  }

  function findSession(sessionId: string): ProjectFixture {
    const fixture = [...projects.values()].find((item) => item.sessionId === sessionId);
    if (fixture === undefined) throw apiError(40401, `session ${sessionId} not found`);
    return fixture;
  }

  function replaceThread(
    fixture: ProjectFixture,
    threadId: string,
    patch: Partial<AppProjectThread>,
  ): AppProjectThread {
    const index = fixture.threads.findIndex((thread) => thread.id === threadId);
    const current = fixture.threads[index];
    if (current === undefined) throw apiError(40425, `thread ${threadId} not found`);
    const next = { ...current, ...patch, updatedAt: now() };
    fixture.threads[index] = next;
    threadsChanged(fixture);
    return clone(next);
  }

  function findFile(fixture: ProjectFixture, fileId: string): AppProjectFile {
    const file = fixture.detail.files.find((item) => item.id === fileId);
    if (file === undefined) throw apiError(40407, `file ${fileId} not found`);
    return file;
  }

  function folderNodes(
    fixture: ProjectFixture,
    fileId: string,
    path: string | undefined,
  ): FixtureFolderNode[] {
    let nodes = fixture.folders[fileId];
    for (const part of (path ?? '').split('/').filter(Boolean)) {
      nodes = nodes?.find((item) => item.name === part)?.children;
    }
    if (nodes === undefined) throw apiError(40407, `folder ${path ?? fileId} not found`);
    return nodes;
  }

  function lossOf(worktree: AppProjectWorktree): AppWorktreeLossCheck {
    return (
      worktree.loss ?? {
        worktreeId: worktree.id,
        checked: true,
        uncommittedFiles: [],
        unmergedCommits: 0,
        mergeInProgress: false,
        submoduleWork: false,
        inUse: worktree.state === 'in_use' || worktree.state === 'preparing',
      }
    );
  }

  const readyWorktrees = (fixture: ProjectFixture): AppProjectWorktree[] =>
    fixture.worktrees.items.filter(
      (item) => item.state === 'kept' && item.keptReason === 'unmerged' && item.leftOnBranch !== true,
    );

  function worktreesChanged(fixture: ProjectFixture): void {
    fixture.worktrees.readyToMerge = readyWorktrees(fixture).length;
    changed(fixture.detail.id, 'worktrees');
  }

  function toSpare(worktree: AppProjectWorktree): void {
    worktree.state = 'spare';
    worktree.branch = undefined;
    worktree.keptReason = undefined;
    worktree.loss = undefined;
    worktree.releasedAt = now();
  }

  function scriptOf(fixture: ProjectFixture, kind: 'setup' | 'cleanup') {
    const item = fixture.scripts.find((entry) => entry.kind === kind);
    if (item === undefined) throw apiError(40001, `unknown script ${kind}`);
    return item;
  }

  function contentOf(fixture: ProjectFixture, fileId: string, path?: string): string {
    if (path === undefined || path === '') return fixture.fileContent[fileId] ?? '';
    const parent = path.split('/').slice(0, -1).join('/');
    const node = folderNodes(fixture, fileId, parent).find((item) => item.name === baseName(path));
    if (node === undefined) throw apiError(40407, `file ${path} not found`);
    return fixture.fileContent[`${fileId}:${path}`] ?? `# ${node.name}\n`;
  }

  function hitsInside(
    file: AppProjectFile,
    nodes: readonly FixtureFolderNode[],
    prefix = '',
  ): AppProjectFileSearchHit[] {
    return nodes.flatMap((item) => [
      {
        fileId: file.id,
        path: `${prefix}${item.name}`,
        name: item.name,
        isDirectory: item.children !== undefined,
        size: item.size,
        updatedAt: item.updatedAt,
      },
      ...hitsInside(file, item.children ?? [], `${prefix}${item.name}/`),
    ]);
  }

  const api: Partial<KimiWebApi> = {
    listProjects: async (input) => {
      const archived = input?.archived ?? 'false';
      return clone(
        [...projects.values()].flatMap((fixture): AppProjectSummary[] =>
          archived === 'all' || (fixture.detail.archivedAt !== undefined) === (archived === 'true')
            ? [projectSummaryOf(fixture.detail)]
            : [],
        ),
      );
    },
    getProject: async (projectId) => clone(find(projectId).detail),
    createProject: async (input) => {
      const id = newId('project');
      const fixture = emptyProjectFixture({
        id,
        name: input.name,
        description: input.description ?? '',
        instructions: input.instructions ?? '',
        workspacePath: input.workspacePath ?? `/home/user/Developer/${slug(input.name)}`,
        ...savedProjectModels({ coordinatorModels: [], defaultThreadModels: [] }, input),
        maxConcurrentThreads: input.maxConcurrentThreads,
        coordinatorSessionId: undefined,
        createdAt: now(),
        updatedAt: now(),
      });
      projects.set(id, fixture);
      changed(id, 'created');
      return clone(fixture.detail);
    },
    updateProject: async (projectId, input) => {
      const fixture = find(projectId);
      const { archived, worktree, ...rest } = input;
      Object.assign(fixture.detail, withoutNulls(rest), savedProjectModels(fixture.detail, input));
      if (archived !== undefined) fixture.detail.archivedAt = archived ? now() : undefined;
      if (worktree !== undefined) {
        fixture.worktrees.settings = { ...fixture.worktrees.settings, ...worktree };
        fixture.detail.worktree = fixture.worktrees.settings;
      }
      changed(projectId, 'meta');
      return clone(projectSummaryOf(fixture.detail));
    },
    deleteProject: async (projectId) => {
      find(projectId);
      projects.delete(projectId);
      changed(projectId, 'deleted');
      return { deleted: true, projectId };
    },
    updateProjectInstructions: async (projectId, content) => {
      find(projectId).detail.instructions = content;
      changed(projectId, 'instructions');
      return { projectId, content };
    },
    getProjectMemory: async (projectId, file) => {
      const fixture = find(projectId);
      const entry = fixture.detail.memory.find((item) => item.file === file);
      if (entry === undefined) throw apiError(40407, `note ${file} not found`);
      return {
        file,
        content: fixture.memoryContent[file] ?? '',
        isIndex: entry.isIndex,
        updatedAt: entry.updatedAt,
      };
    },
    putProjectMemory: async (projectId, file, content) => {
      const fixture = find(projectId);
      const entry = { file, isIndex: file === 'MEMORY.md', size: content.length, updatedAt: now() };
      fixture.memoryContent[file] = content;
      fixture.detail.memory = fixture.detail.memory.some((item) => item.file === file)
        ? fixture.detail.memory.map((item) => (item.file === file ? entry : item))
        : [...fixture.detail.memory, entry];
      changed(projectId, 'memory');
      return clone(entry);
    },
    deleteProjectMemory: async (projectId, file) => {
      const fixture = find(projectId);
      fixture.detail.memory = fixture.detail.memory.filter((item) => item.file !== file);
      delete fixture.memoryContent[file];
      changed(projectId, 'memory');
      return { deleted: true, file };
    },
    putProjectRole: async (projectId, roleId, input) => {
      const { detail } = find(projectId);
      const before = detail.roles.find((role) => role.id === roleId);
      if (before === undefined && roleId !== 'new') throw apiError(40427, `role ${roleId} not found`);
      if (before === undefined) {
        const base = slug(input.name ?? '');
        let id = base;
        for (let count = 2; detail.roles.some((role) => role.id === id); count += 1) id = `${base}-${count}`;
        const role = {
          ...projectRoleFixture({ whenToUse: undefined, prompt: '', icon: 'x-tool', color: 'indigo' }),
          ...savedRole({ models: [] }, input),
          id,
          file: `${id}.md`,
          updatedAt: now(),
        };
        detail.roles = [...detail.roles, role];
        changed(projectId, 'roles');
        return { role: clone(role), created: true, changes: [] };
      }
      const after = { ...before, ...savedRole(before, input), updatedAt: now() };
      const old = roleTexts(before);
      const next = roleTexts(after);
      const changes = (Object.keys(next) as AppRoleFieldChange['field'][]).flatMap((field): AppRoleFieldChange[] =>
        old[field] === next[field] ? [] : [{ field, before: old[field], after: next[field] }],
      );
      detail.roles = detail.roles.map((role) => (role.id === roleId ? after : role));
      changed(projectId, 'roles');
      return { role: clone(after), created: false, changes };
    },
    deleteProjectRole: async (projectId, role) => {
      const { detail } = find(projectId);
      detail.roles = detail.roles.filter((item) => item.id !== role);
      changed(projectId, 'roles');
      return { deleted: true, role };
    },
    projectTools: async (projectId) => clone(find(projectId).tools),
    addProjectFile: async (projectId, input) => {
      const fixture = find(projectId);
      const path = input.kind === 'link' ? input.url : input.kind === 'text' ? '' : input.path;
      const name = input.name ?? (baseName(path) || 'Note');
      const file: AppProjectFile = {
        id: newId('file'),
        kind: input.kind,
        name,
        path: input.kind === 'text' ? `files/${name}` : path,
        note: input.note,
        createdAt: now(),
        updatedAt: now(),
        ...(input.kind === 'text' ? { content: input.content, size: input.content.length } : {}),
        ...(input.kind === 'folder' ? { childCount: 0 } : {}),
        ...(input.kind === 'file' ? { size: 1024, mimeType: mimeTypeOf(name) } : {}),
      };
      if (input.kind === 'folder') fixture.folders[file.id] = [];
      if (input.kind === 'text') fixture.fileContent[file.id] = input.content;
      fixture.detail.files = [file, ...fixture.detail.files];
      changed(projectId, 'files');
      return clone(file);
    },
    uploadProjectFile: async (projectId, input) => {
      const fixture = find(projectId);
      const name = input.name ?? 'upload';
      const file: AppProjectFile = {
        id: newId('file'),
        kind: 'file',
        name,
        path: `${fixture.detail.paths.filesDir}/${name}`,
        size: input.file.size,
        mimeType: input.file.type || mimeTypeOf(name),
        note: input.note,
        createdAt: now(),
        updatedAt: now(),
      };
      fixture.fileContent[file.id] = await input.file.text();
      fixture.detail.files = [file, ...fixture.detail.files];
      changed(projectId, 'files');
      return clone(file);
    },
    updateProjectFile: async (projectId, fileId, input) => {
      const fixture = find(projectId);
      const current = findFile(fixture, fileId);
      const next: AppProjectFile = { ...current, ...input, updatedAt: now() };
      if (input.path !== undefined) {
        next.missing = undefined;
        if (current.kind === 'folder') {
          const nodes = fixture.folders[fileId] ?? [];
          fixture.folders[fileId] = nodes;
          next.childCount = nodes.length;
        }
      }
      fixture.detail.files = fixture.detail.files.map((file) => (file.id === fileId ? next : file));
      changed(projectId, 'files');
      return clone(next);
    },
    deleteProjectFile: async (projectId, fileId) => {
      const { detail } = find(projectId);
      detail.files = detail.files.filter((file) => file.id !== fileId);
      detail.outcome = detail.outcome?.filter((entry) => entry.id !== fileId);
      detail.outputs = detail.outputs.filter((output) => output.id !== fileId);
      changed(projectId, 'files');
      return { deleted: true, fileId };
    },
    listProjectFileEntries: async (projectId, fileId, path) => {
      const prefix = path === undefined || path === '' ? '' : `${path}/`;
      return folderNodes(find(projectId), fileId, path)
        .map(
          (item): AppProjectFolderEntry => ({
            name: item.name,
            path: `${prefix}${item.name}`,
            isDirectory: item.children !== undefined,
            size: item.size,
            mimeType: mimeTypeOf(item.name),
            childCount: item.children?.length,
            updatedAt: item.updatedAt,
          }),
        )
        .toSorted((a, b) => Number(b.isDirectory) - Number(a.isDirectory) || a.name.localeCompare(b.name));
    },
    searchProjectFiles: async (projectId, q, input) => {
      const fixture = find(projectId);
      const query = q.trim().toLowerCase();
      if (query === '') return [];
      return fixture.detail.files
        .flatMap((file): AppProjectFileSearchHit[] => [
          {
            fileId: file.id,
            name: file.name,
            isDirectory: file.kind === 'folder',
            size: file.size,
            updatedAt: file.updatedAt,
          },
          ...hitsInside(file, fixture.folders[file.id] ?? []),
        ])
        .filter((hit) => hit.name.toLowerCase().includes(query))
        .slice(0, input?.limit ?? 200);
    },
    downloadProjectFile: async (projectId, fileId, input) =>
      new Blob([contentOf(find(projectId), fileId, input?.path).slice(0, input?.head)]),
    checkProjectFileAccess: async (projectId, path) => {
      const { detail } = find(projectId);
      const roots = [detail.workspacePath, detail.paths.rootDir, ...(detail.authorizedPaths ?? [])];
      const granted = roots.some(
        (root) => root !== undefined && (path === root || path.startsWith(`${root}/`)),
      );
      return { status: granted ? 'granted' : 'outside_workspace', resolvedPath: path };
    },
    grantProjectFileAccess: async (projectId, path) => {
      const { detail } = find(projectId);
      detail.authorizedPaths = [...new Set([...(detail.authorizedPaths ?? []), path])];
      changed(projectId, 'meta');
      return clone(projectSummaryOf(detail));
    },
    revokeProjectFileAccess: async (projectId, path) => {
      const { detail } = find(projectId);
      detail.authorizedPaths = detail.authorizedPaths?.filter((item) => item !== path);
      changed(projectId, 'meta');
      return clone(projectSummaryOf(detail));
    },
    createProjectSession: async (projectId, input) => {
      const fixture = find(projectId);
      const id = fixture.detail.coordinatorSessionId ?? `session_${projectId}`;
      fixture.sessionId = id;
      fixture.detail.coordinatorSessionId = id;
      changed(projectId, 'meta');
      return {
        project: clone(projectSummaryOf(fixture.detail)),
        session: appSession({ id, title: input?.title ?? fixture.detail.name, projectId }),
      };
    },
    attachProjectSession: async (projectId, input) => {
      const fixture = find(projectId);
      if (input.setAsPrimary === true) {
        fixture.sessionId = input.sessionId;
        fixture.detail.coordinatorSessionId = input.sessionId;
      }
      changed(projectId, 'meta');
      return {
        project: clone(projectSummaryOf(fixture.detail)),
        session: appSession({ id: input.sessionId, title: fixture.detail.name, projectId }),
      };
    },
    listSessionThreads: async (sessionId) => clone(findSession(sessionId).threads),
    listSessionThreadsSnapshot: async (sessionId) => {
      const { threads, pendingMessages, mainFolderUsers } = findSession(sessionId);
      return clone({ threads, pendingMessages, mainFolderUsers });
    },
    createSessionThread: async (sessionId, input) => {
      const fixture = findSession(sessionId);
      const role = fixture.detail.roles.find((item) => item.id === input.role);
      const thread = projectThreadFixture({
        id: newId('thread'),
        title: input.title,
        brief: input.brief,
        role: role?.id,
        roleName: role?.name,
        rolePrompt: input.rolePrompt,
        disallowedTools: input.disallowedTools,
        model: input.model ?? fixture.detail.defaultThreadModel,
        thinking: input.thinking ?? fixture.detail.defaultThreadThinking,
        status: input.autoStart === false ? 'idle' : 'working',
        workspace: { kind: 'main', path: fixture.detail.workspacePath ?? '/home/user' },
        createdAt: now(),
        updatedAt: now(),
      });
      fixture.threads = [...fixture.threads, thread];
      threadsChanged(fixture);
      return clone(thread);
    },
    updateSessionThread: async (sessionId, threadId, input) => {
      const fixture = findSession(sessionId);
      const { action, markDone, reason, browser, statusNote, permissionMode, ...rest } = input;
      const patch: Partial<AppProjectThread> = { ...rest };
      if (permissionMode !== undefined) {
        const own = permissionMode === 'yolo' ? undefined : (permissionMode ?? undefined);
        patch.permissionMode = own;
        patch.effectivePermissionMode = own ?? 'yolo';
      }
      if (statusNote !== undefined) patch.statusNote = statusNote ?? undefined;
      if (browser !== undefined) patch.browser = browser ?? undefined;
      if (action === 'stop') {
        const progress = fixture.threads.find((thread) => thread.id === threadId)?.turnProgress;
        const step = progress?.findIndex((item) => item.status === 'in_progress') ?? -1;
        patch.status = markDone === true ? 'done' : 'stopped';
        patch.lastTurn = {
          outcome: 'stopped',
          by: 'user',
          reason,
          at: now(),
          ...(step >= 0 ? { stepIndex: step + 1, stepCount: progress?.length } : {}),
        };
      } else if (action === 'retry') {
        patch.status = 'working';
        patch.waitReason = undefined;
        patch.statusNote = undefined;
      }
      return replaceThread(fixture, threadId, patch);
    },
    deleteSessionThread: async (sessionId, threadId) => {
      const fixture = findSession(sessionId);
      if (!fixture.threads.some((thread) => thread.id === threadId)) {
        throw apiError(40425, `thread ${threadId} not found`);
      }
      const worktree = fixture.worktrees.items.find((item) => item.threadId === threadId);
      fixture.threads = fixture.threads.filter((thread) => thread.id !== threadId);
      if (worktree !== undefined) {
        worktree.lastThreadId = worktree.threadId;
        worktree.lastThreadTitle = worktree.threadTitle;
        worktree.threadId = undefined;
        worktree.sessionId = undefined;
        toSpare(worktree);
        worktreesChanged(fixture);
      }
      threadsChanged(fixture);
      return {
        deleted: true,
        threadId,
        ...(worktree === undefined ? {} : { worktree: { id: worktree.id, state: worktree.state } }),
      };
    },
    continueSessionThreads: async (sessionId, threadIds) => {
      const fixture = findSession(sessionId);
      return fixture.threads
        .filter(
          (thread) =>
            thread.status === 'interrupted' && (threadIds === undefined || threadIds.includes(thread.id)),
        )
        .map((thread) => replaceThread(fixture, thread.id, { status: 'working' }));
    },
    sendQueuedPromptNow: async (sessionId) => {
      findSession(sessionId);
    },
    sendPendingProjectMessageNow: async (sessionId, messageId) => {
      const fixture = findSession(sessionId);
      fixture.pendingMessages = fixture.pendingMessages.filter((message) => message.id !== messageId);
      threadsChanged(fixture);
    },
    retryCoordinator: async (projectId) => {
      find(projectId).detail.waitReason = undefined;
      changed(projectId, 'threads');
    },
    getProjectUsage: async (projectId) => {
      const fixture = find(projectId);
      return clone(
        projectUsageOf(
          fixture.sessionId,
          fixture.threads,
          fixture.usage.coordinator,
          fixture.detail.outputs.length,
        ),
      );
    },
    getProjectDailyUsage: async (projectId, timeZone) => {
      const fixture = find(projectId);
      const { total } = projectUsageOf(fixture.sessionId, fixture.threads, fixture.usage.coordinator, 0);
      const { input, output, cacheRead, cacheCreation } = total;
      const date = new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date());
      return {
        timeZone: timeZone ?? 'UTC',
        days: input + output + cacheRead + cacheCreation === 0 ? [] : [{ date, input, output, cacheRead, cacheCreation }],
      };
    },
    getProjectWorktrees: async (projectId) => clone(find(projectId).worktrees),
    inspectProjectWorktrees: async (projectId, worktreeIds) =>
      clone(
        find(projectId).worktrees.items.flatMap((item) =>
          worktreeIds.includes(item.id) ? [lossOf(item)] : [],
        ),
      ),
    removeProjectWorktrees: async (projectId, input) => {
      const fixture = find(projectId);
      const results = input.worktreeIds.map((worktreeId) => {
        const worktree = fixture.worktrees.items.find((item) => item.id === worktreeId);
        if (worktree === undefined) return { worktreeId, removed: false, error: 'not found' };
        const loss = lossOf(worktree);
        const files = loss.uncommittedFiles.length > 0;
        if (loss.inUse) return { worktreeId, removed: false, error: 'in use' };
        if ((files && input.allow !== 'files') || (loss.unmergedCommits > 0 && input.allow === 'nothing')) {
          return { worktreeId, removed: false, error: 'has work that is not saved elsewhere' };
        }
        fixture.worktrees.items = fixture.worktrees.items.filter((item) => item.id !== worktreeId);
        return {
          worktreeId,
          removed: true,
          ...(files && input.saveCopies !== false
            ? { savedTo: `${fixture.detail.paths.rootDir}/saved/${worktree.name}` }
            : {}),
        };
      });
      worktreesChanged(fixture);
      return results;
    },
    forgetProjectWorktrees: async (projectId, worktreeIds) => {
      const fixture = find(projectId);
      const results = worktreeIds.map((worktreeId) => {
        const worktree = fixture.worktrees.items.find((item) => item.id === worktreeId);
        if (worktree === undefined) return { worktreeId, forgotten: false, error: 'not found' };
        if (worktree.threadId !== undefined) return { worktreeId, forgotten: false, error: 'in use' };
        if (worktree.attention !== 'broken' && worktree.attention !== 'moved') {
          return { worktreeId, forgotten: false, error: 'can be removed instead' };
        }
        fixture.worktrees.items = fixture.worktrees.items.filter((item) => item !== worktree);
        return { worktreeId, forgotten: true, path: worktree.path };
      });
      worktreesChanged(fixture);
      return results;
    },
    leaveProjectWorktreesOnBranch: async (projectId, worktreeIds) => {
      const fixture = find(projectId);
      const items = fixture.worktrees.items.filter((item) => worktreeIds.includes(item.id));
      for (const item of items) {
        toSpare(item);
        item.leftOnBranch = true;
      }
      worktreesChanged(fixture);
      return clone(items);
    },
    getProjectMergePreview: async (projectId, threadIds) => {
      const fixture = find(projectId);
      const filesChanged: Record<string, number> = { d1: 6, d2: 14, d3: 9, d4: 3 };
      return {
        targetBranch: fixture.worktrees.repo.headBranch ?? 'main',
        mainFolderDirtyFiles: [],
        items: readyWorktrees(fixture).flatMap((item) => {
          const threadId = item.lastThreadId ?? item.threadId;
          if (threadId === undefined || threadIds?.includes(threadId) === false) return [];
          const conflict = fixture.conflicts[threadId] !== undefined;
          return [
            {
              threadId,
              title: item.lastThreadTitle ?? item.threadTitle ?? '',
              worktreeId: item.id,
              branch: item.branch ?? '',
              commits: item.loss?.unmergedCommits ?? 0,
              filesChanged: filesChanged[threadId] ?? 1,
              ready: !conflict,
              ...(conflict
                ? { blockedBy: 'conflict' as const, conflictFiles: [...(fixture.conflicts[threadId] ?? [])] }
                : {}),
              log: fixture.mergeLogs[threadId] ?? [],
            },
          ];
        }),
      };
    },
    mergeProjectThreads: async (projectId, threadIds) => {
      const fixture = find(projectId);
      const results = threadIds.map((threadId) => {
        const worktree = readyWorktrees(fixture).find((item) => item.lastThreadId === threadId);
        if (worktree === undefined) return { threadId, status: 'blocked' as const, blockedBy: 'working' };
        const conflictFiles = fixture.conflicts[threadId];
        if (conflictFiles !== undefined) {
          return { threadId, status: 'conflict' as const, conflictFiles: [...conflictFiles] };
        }
        toSpare(worktree);
        return { threadId, status: 'merged' as const, branchDeleted: true };
      });
      worktreesChanged(fixture);
      return results;
    },
    getProjectFreeSpacePlan: async (projectId) => {
      const { worktrees } = find(projectId);
      const group = (
        kind: 'nothing' | 'unmerged' | 'files',
        wanted: (item: AppProjectWorktree) => boolean,
      ) => {
        const items = worktrees.items.filter(wanted);
        return {
          kind,
          worktreeIds: items.map((item) => item.id),
          bytes: items.reduce((sum, item) => sum + (item.sizeBytes ?? 0), 0),
        };
      };
      return {
        freeBytes: worktrees.freeBytes ?? 0,
        low: worktrees.lowDisk,
        groups: [
          group('nothing', (item) => item.state === 'spare'),
          group('unmerged', (item) => item.state === 'kept' && item.keptReason === 'unmerged'),
          group('files', (item) => item.state === 'kept' && item.keptReason === 'uncommitted'),
        ],
      };
    },
    initProjectRepo: async (projectId) => {
      const fixture = find(projectId);
      fixture.worktrees.repo = {
        isRepo: true,
        repoRoot: fixture.detail.workspacePath,
        headBranch: 'main',
        dirtyFiles: 0,
        unavailableReason: 'no_commits',
      };
      worktreesChanged(fixture);
      return clone(fixture.worktrees.repo);
    },
    checkProjectClone: async (input) => {
      const repository = fakeRepository(input.address);
      if (repository === undefined) return { status: 'invalid', branches: [] };
      const target =
        input.parent === undefined
          ? {}
          : { target: { parent: input.parent, name: repository.name, path: `${input.parent}/${repository.name}`, renamed: false } };
      if (repository.name.includes('missing')) {
        return {
          status: 'failed',
          repository,
          branches: [],
          failure: {
            reason: 'access',
            message: `Git can't open this repository. If it's private, sign in to ${repository.host} once in a terminal. If not, check the address.`,
            command: 'gh auth login',
          },
          ...target,
        };
      }
      return { status: 'found', repository, branches: ['main', 'next'], defaultBranch: 'main', branch: 'main', ...target };
    },
    startProjectClone: async (input) => {
      const repository = fakeRepository(input.address);
      if (repository === undefined) throw apiError(40001, "This isn't the address of a repository.");
      const state: AppProjectClone = {
        id: newId('clone'),
        status: 'cloning',
        phase: 'connecting',
        percent: 0,
        path: `${input.parent}/${repository.name}`,
        repository,
        ...(input.branch === undefined ? {} : { branch: input.branch }),
      };
      clones.set(state.id, state);
      return clone(state);
    },
    getProjectClone: async (cloneId) => {
      const state = clones.get(cloneId);
      if (state === undefined) throw apiError(40001, `Clone "${cloneId}" is not known.`);
      if (state.status === 'cloning') {
        state.percent = Math.min(100, state.percent + 25);
        state.phase = state.percent < 80 ? 'downloading' : 'writing';
        state.receivedBytes = state.percent * 400_000;
        if (state.percent === 100) state.status = 'done';
      }
      return clone(state);
    },
    cancelProjectClone: async (cloneId) => {
      const state = clones.get(cloneId);
      if (state === undefined) throw apiError(40001, `Clone "${cloneId}" is not known.`);
      if (state.status === 'cloning') state.status = 'cancelled';
      return clone(state);
    },
    getProjectScripts: async (projectId) => clone(find(projectId).scripts),
    putProjectScript: async (projectId, kind, content) => {
      const item = scriptOf(find(projectId), kind);
      item.content = content;
      item.sha256 = content === '' ? undefined : fakeSha256(content);
      item.changedBy = undefined;
      item.changedAt = now();
      item.status =
        item.sha256 === undefined ? 'none' : item.sha256 === item.approvedSha256 ? 'approved' : 'needs_review';
      changed(projectId, 'scripts');
      return clone(item);
    },
    approveProjectScript: async (projectId, kind, sha256) => {
      const item = scriptOf(find(projectId), kind);
      if (item.sha256 !== sha256) throw apiError(40949, 'the script changed since you reviewed it');
      item.status = 'approved';
      item.approvedSha256 = sha256;
      item.approvedAt = now();
      item.approvedContent = item.content;
      changed(projectId, 'scripts');
      return clone(item);
    },
  };

  return {
    api,
    projects,
    onEvent: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    emit,
    setThread: (sessionId, threadId, patch) => replaceThread(findSession(sessionId), threadId, patch),
  };
}
