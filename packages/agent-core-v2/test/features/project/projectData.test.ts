import { cp, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'pathe';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ILogService } from '#/_base/log/log';
import type { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { ErrorCodes } from '#/errors';
import type { UpdateProjectInput } from '#/features/project/projectStore';
import { ProjectStoreService } from '#/features/project/projectStoreService';
import type {
  KimiProjectMeta,
  ProjectThreadRecord,
  ProjectThreadStatus,
  ThreadsFileV2,
  ThreadUsage,
} from '#/features/project/projectTypes';

const V1_HOME = join(import.meta.dirname, 'fixtures', 'v1-home');
const OLD_PROJECT = 'old-project-1a2b3c4d';

describe('stored project data', () => {
  let root: string;
  let homeDir: string;
  let workspace: string;
  let store: ProjectStoreService;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'kimi-project-data-'));
    homeDir = join(root, 'home');
    workspace = join(root, 'workspace');
    await mkdir(homeDir);
    await mkdir(workspace);
    store = open();
  });

  afterEach(async () => {
    store.dispose();
    await rm(root, { recursive: true, force: true });
  });

  function open(): ProjectStoreService {
    const log = { warn: vi.fn(), debug: vi.fn(), info: vi.fn(), error: vi.fn() };
    return new ProjectStoreService(
      { homeDir } as unknown as IBootstrapService,
      log as unknown as ILogService,
    );
  }

  async function reload(projectId: string): Promise<KimiProjectMeta | undefined> {
    store.dispose();
    store = open();
    return store.get(projectId);
  }

  async function writeThreads(
    sessionId: string,
    file: Omit<ThreadsFileV2, 'version'>,
    projectId?: string,
  ): Promise<void> {
    const dir = join(homeDir, 'sessions', 'ws', sessionId);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'threads.json'), JSON.stringify({ version: 2, ...file }));
    await writeFile(join(dir, 'state.json'), JSON.stringify({ id: sessionId, kimiProjectId: projectId }));
  }

  function thread(
    id: string,
    status: ProjectThreadStatus,
    patch: Partial<ProjectThreadRecord> = {},
  ): ProjectThreadRecord {
    const now = Date.now() + 1000;
    return { id, title: id, brief: '', status, createdAt: now, updatedAt: now, ...patch };
  }

  function tokens(input: number, turns = 1): ThreadUsage {
    return { input, output: input * 2, cacheRead: 1, cacheCreation: 0, turns, updatedAt: input };
  }

  describe('version', () => {
    it('loads a project without a version and keeps every old field when it is saved', async () => {
      await cp(V1_HOME, homeDir, { recursive: true });
      const file = join(homeDir, 'projects', OLD_PROJECT, 'project.json');
      const old = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
      expect(await store.get(OLD_PROJECT)).toMatchObject({ version: 2, name: 'Old project' });

      await store.update(OLD_PROJECT, { continueAfterLimitReset: true });
      const saved = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
      expect(saved).toEqual({
        ...old,
        version: 2,
        continueAfterLimitReset: true,
        coordinatorModels: [],
        defaultThreadModels: [{ model: 'kimi-k2.5', from: 'high', to: 'high' }],
        updatedAt: saved['updatedAt'],
        files: (old['files'] as { kind: string }[]).map((entry) => ({
          ...entry,
          kind: entry.kind === 'workspace' ? 'file' : entry.kind,
        })),
      });
    });

    it('refuses a project of a newer version without hiding the others', async () => {
      const good = await store.create({ name: 'Good', workspacePath: workspace });
      const newer = await store.create({ name: 'Newer', workspacePath: workspace });
      const file = store.pathsOf(newer.id).projectFile;
      const content = JSON.stringify({ ...newer, version: 3 });
      await writeFile(file, content);
      await expect(store.get(newer.id)).rejects.toMatchObject({ code: ErrorCodes.PROJECT_STATE_INVALID });
      await expect(store.update(newer.id, { name: 'x' })).rejects.toMatchObject({
        code: ErrorCodes.PROJECT_STATE_INVALID,
      });
      expect((await store.list()).map((project) => project.id)).toEqual([good.id]);
      expect(await readFile(file, 'utf8')).toBe(content);
    });
  });

  describe('models of the coordinator and of threads', () => {
    it('loads the short form of an earlier version as one entry with one level', async () => {
      const { id } = await store.create({ name: 'Old', workspacePath: workspace });
      const file = store.pathsOf(id).projectFile;
      const { coordinatorModels: _c, defaultThreadModels: _t, ...old } = JSON.parse(await readFile(file, 'utf8'));
      await writeFile(file, JSON.stringify({ ...old, coordinatorModel: 'a', coordinatorThinking: 'low', defaultThreadThinking: 'high' }));
      expect(await store.get(id)).toMatchObject({
        coordinatorModels: [{ model: 'a', from: 'low', to: 'low' }],
        defaultThreadModels: [],
        defaultThreadThinking: 'high',
      });
    });

    it('keeps lists, and the short form repeats and replaces them', async () => {
      const models = [{ model: 'a', from: 'low', to: 'high' }, { model: 'b' }];
      const { id } = await store.create({ name: 'Lists', workspacePath: workspace, coordinatorModels: models });
      await store.update(id, { defaultThreadModels: [{ model: 'c' }, { model: 'c', to: 'low' }] });
      expect(await store.get(id)).toMatchObject({
        coordinatorModels: models,
        coordinatorModel: 'a',
        coordinatorThinking: 'high',
        defaultThreadModels: [{ model: 'c' }],
        defaultThreadModel: 'c',
      });
      expect(await store.update(id, { name: 'Same lists' })).toMatchObject({ coordinatorModels: models });
      expect(await store.update(id, { coordinatorThinking: 'low' })).toMatchObject({
        coordinatorModels: [{ model: 'a', from: 'low', to: 'low' }],
      });
      const cleared = await store.update(id, { coordinatorModels: [], defaultThreadModel: null });
      expect(cleared).toMatchObject({ coordinatorModels: [], defaultThreadModels: [] });
      expect(cleared).not.toHaveProperty('coordinatorModel');
      expect(cleared).not.toHaveProperty('defaultThreadModel');
    });
  });

  describe('fields', () => {
    it.each<[string, UpdateProjectInput, Partial<KimiProjectMeta>]>([
      ['icon', { icon: 'x-code' }, { icon: 'x-code' }],
      ['color', { color: 'teal' }, { color: 'teal' }],
      ['coordinatorModel', { coordinatorModel: 'kimi-k2.5' }, { coordinatorModel: 'kimi-k2.5' }],
      ['coordinatorThinking', { coordinatorThinking: 'high' }, { coordinatorThinking: 'high' }],
      ['continueAfterLimitReset', { continueAfterLimitReset: true }, { continueAfterLimitReset: true }],
      [
        'notifications',
        { notifications: { enabled: false, coordinator: false, threads: 'never' } },
        { notifications: { enabled: false, coordinator: false, threads: 'never' } },
      ],
      [
        'worktree',
        { worktree: { mode: 'always', dir: '/tmp/trees', maxSpares: 0 } },
        { worktree: { mode: 'always', dir: '/tmp/trees', reuse: true, maxSpares: 0, spareTtlDays: 7 } },
      ],
      ['maxConcurrentThreads', { maxConcurrentThreads: 3 }, { maxConcurrentThreads: 3 }],
    ])('%s survives other updates and a reload', async (_name, patch, expected) => {
      const { id } = await store.create({ name: 'Fields', workspacePath: workspace });
      expect(await store.update(id, patch)).toMatchObject(expected);
      await store.update(id, { name: 'Renamed' });
      await store.writeInstructions(id, 'touch');
      expect(await reload(id)).toMatchObject({ ...expected, name: 'Renamed' });
    });

    it('clears optional fields with null and merges worktree settings', async () => {
      const { id } = await store.create({
        name: 'Clear',
        workspacePath: workspace,
        coordinatorModel: 'kimi-k2.5',
        coordinatorThinking: 'low',
      });
      expect(await store.get(id)).toMatchObject({ coordinatorModel: 'kimi-k2.5', coordinatorThinking: 'low' });
      await store.update(id, { icon: 'x-code', color: 'blue', worktree: { mode: 'never', dir: '/tmp/t' } });
      const cleared = await store.update(id, {
        icon: null,
        color: null,
        coordinatorModel: null,
        coordinatorThinking: null,
        worktree: { dir: '' },
      });
      for (const field of ['icon', 'color', 'coordinatorModel', 'coordinatorThinking']) {
        expect(cleared).not.toHaveProperty(field);
      }
      expect(cleared.worktree).toEqual({ mode: 'never', reuse: true, maxSpares: 5, spareTtlDays: 7 });
    });

    it.each<UpdateProjectInput>([
      { color: 'magenta' as never },
      { icon: '../x' },
      { worktree: { maxSpares: 21 } },
      { worktree: { spareTtlDays: 0 } },
      { worktree: { dir: 'relative' } },
      { maxConcurrentThreads: 0 },
      { name: ' ' },
    ])('rejects %j', async (patch) => {
      const { id } = await store.create({ name: 'Strict', workspacePath: workspace });
      await expect(store.update(id, patch)).rejects.toMatchObject({ code: ErrorCodes.REQUEST_INVALID });
    });

    it('archives and brings back a project with its files', async () => {
      const { id } = await store.create({ name: 'Archive', workspacePath: workspace });
      await store.writeMemory(id, 'note', 'kept');
      const archived = await store.update(id, { archived: true });
      expect(archived.archivedAt).toBeGreaterThan(0);
      expect((await store.update(id, { archived: true })).archivedAt).toBe(archived.archivedAt);
      expect((await reload(id))?.archivedAt).toBe(archived.archivedAt);
      expect(await store.update(id, { archived: false })).not.toHaveProperty('archivedAt');
      expect((await store.readMemory(id, 'note')).content).toBe('kept');
    });

    it('takes back exactly one extra folder', async () => {
      const { id } = await store.create({ name: 'Access', workspacePath: workspace });
      const first = join(root, 'first');
      const second = join(first, 'second');
      await mkdir(second, { recursive: true });
      await store.grantPathAccess(id, first);
      await store.grantPathAccess(id, second);
      expect((await store.revokeAuthorizedPath(id, first)).authorizedPaths).toEqual([second]);
      expect((await store.inspectPathAccess(id, first)).status).toBe('outside_workspace');
      expect(await store.revokeAuthorizedPath(id, second)).not.toHaveProperty('authorizedPaths');
    });

    it('changes the folder only while no thread is working', async () => {
      const other = join(root, 'other');
      await mkdir(other);
      const { id } = await store.create({
        name: 'Move',
        workspacePath: workspace,
        workspaceId: 'ws_before',
        coordinatorSessionId: 's1',
      });
      await writeThreads('s1', { threads: [thread('a', 'working')] });
      await expect(store.update(id, { workspacePath: other })).rejects.toMatchObject({
        code: ErrorCodes.SESSION_BUSY,
      });
      const asking = { threads: [thread('a', 'waiting_on_you')] };
      await writeThreads('s1', { ...asking, running: ['a'] } as typeof asking);
      await expect(store.update(id, { workspacePath: other })).rejects.toMatchObject({
        code: ErrorCodes.SESSION_BUSY,
      });
      expect(await store.update(id, { workspacePath: workspace, name: 'Same folder' })).toMatchObject({
        workspaceId: 'ws_before',
      });
      await writeThreads('s1', { threads: [thread('a', 'idle')] });
      const moved = await store.update(id, { workspacePath: other });
      expect(moved.workspacePath).toBe(other);
      expect(moved).not.toHaveProperty('workspaceId');
    });
  });

  it('reports an unknown project as not found', async () => {
    await expect(store.update('nope', {})).rejects.toMatchObject({ code: ErrorCodes.PROJECT_NOT_FOUND });
  });

  it('keeps worktree records and saved copies of a deleted project', async () => {
    const { id } = await store.create({ name: 'Gone', workspacePath: workspace });
    const paths = store.pathsOf(id);
    await writeFile(paths.worktreesFile, '{"version":1}');
    await mkdir(join(paths.rootDir, 'saved', 'wt'), { recursive: true });
    await writeFile(join(paths.rootDir, 'saved', 'wt', 'notes.txt'), 'mine');
    await store.recordScriptChange(id, 'setup', { threadId: 't', title: 'T' });
    await store.delete(id);
    const deleted = join(store.projectsDir, '.deleted');
    expect(await readFile(join(deleted, `${id}-worktrees.json`), 'utf8')).toBe('{"version":1}');
    expect(await readFile(join(deleted, `${id}-saved`, 'wt', 'notes.txt'), 'utf8')).toBe('mine');
    expect(await store.get(id)).toBeUndefined();
    expect(await store.list()).toEqual([]);
    expect(await store.scriptChangedBy(id)).toEqual({});
  });

  it.each([
    ['the place for deleted projects', (_id: string) => '.deleted'],
    ['the saved copies', (id: string) => `.deleted/${id}-saved/other`],
    ['the worktree records', (id: string) => `.deleted/${id}-worktrees.json/other`],
  ])('deletes nothing when %s cannot be written', async (_label, obstacle) => {
    const { id } = await store.create({ name: 'Stays', workspacePath: workspace });
    const paths = store.pathsOf(id);
    const saved = join(paths.rootDir, 'saved', 'notes.txt');
    await mkdir(join(paths.rootDir, 'saved'));
    await writeFile(saved, 'mine');
    await writeFile(paths.worktreesFile, '{"version":1}');
    const blocker = join(store.projectsDir, obstacle(id));
    await mkdir(dirname(blocker), { recursive: true });
    await writeFile(blocker, 'in the way');
    await expect(store.delete(id)).rejects.toThrow();
    expect(await store.get(id)).toMatchObject({ name: 'Stays' });
    expect(await readFile(saved, 'utf8')).toBe('mine');
    expect(await readFile(paths.worktreesFile, 'utf8')).toBe('{"version":1}');
  });

  describe('files', () => {
    it('refers to a folder without copying it and lists what is on disk now', async () => {
      const folder = join(root, 'design');
      await mkdir(join(folder, 'icons', 'old'), { recursive: true });
      await writeFile(join(folder, 'b.png'), Buffer.from([1, 2, 3]));
      await writeFile(join(folder, 'a.md'), '# A');
      const { id } = await store.create({ name: 'Folder', workspacePath: workspace });
      const entry = await store.addContextItem(id, { kind: 'folder', path: folder });
      expect(entry).toMatchObject({ kind: 'folder', name: 'design', path: folder, childCount: 3 });
      expect(await readFile(store.pathsOf(id).projectFile, 'utf8')).not.toContain('childCount');

      expect(await store.listFileEntries(id, entry.id)).toMatchObject([
        { name: 'icons', path: 'icons', isDirectory: true, childCount: 1 },
        { name: 'a.md', path: 'a.md', isDirectory: false, size: 3 },
        { name: 'b.png', path: 'b.png', isDirectory: false, size: 3, mimeType: 'image/png' },
      ]);
      await writeFile(join(folder, 'icons', 'new.svg'), '<svg/>');
      expect((await store.listFileEntries(id, entry.id, 'icons')).map((item) => item.path)).toEqual([
        'icons/old',
        'icons/new.svg',
      ]);
      expect(await readFile(await store.resolveFilePath(id, entry.id, 'icons/new.svg'), 'utf8')).toBe('<svg/>');
    });

    it('marks an entry whose place is gone, and Locate repairs it', async () => {
      const folder = join(root, 'before');
      const file = join(root, 'spec.md');
      await mkdir(folder);
      await writeFile(file, 'spec');
      const { id } = await store.create({ name: 'Missing', workspacePath: workspace });
      const folderEntry = await store.addContextItem(id, { kind: 'folder', path: folder });
      const fileEntry = await store.addContextItem(id, { kind: 'file', path: file });
      const missing = async (): Promise<unknown> =>
        (await store.getSnapshot(id))?.meta.files.map((entry) => entry.missing ?? false);
      expect(await missing()).toEqual([false, false]);
      await rm(folder, { recursive: true });
      await rm(file);
      expect(await missing()).toEqual([true, true]);
      await expect(store.listFileEntries(id, folderEntry.id)).rejects.toMatchObject({
        code: ErrorCodes.FILE_NOT_FOUND,
      });

      const after = join(root, 'after');
      await mkdir(after);
      await expect(store.relocateFile(id, fileEntry.id, after)).rejects.toMatchObject({
        code: ErrorCodes.REQUEST_INVALID,
      });
      const repaired = await store.relocateFile(id, folderEntry.id, after);
      expect(repaired).toMatchObject({ id: folderEntry.id, name: 'after', path: after, childCount: 0 });
      expect(await missing()).toEqual([false, true]);
    });

    it.each([
      ['a parent', '../secret.txt', ErrorCodes.FS_PATH_ESCAPES],
      ['a parent in the middle', 'sub/../../secret.txt', ErrorCodes.FS_PATH_ESCAPES],
      ['an absolute path', '/etc/hosts', ErrorCodes.FS_PATH_ESCAPES],
      ['a link to a file outside', 'link.txt', ErrorCodes.FS_PATH_ESCAPES],
      ['a file below a link to a folder outside', 'out/secret.txt', ErrorCodes.FS_PATH_ESCAPES],
      ['a dangling link outside', 'dangling', ErrorCodes.FS_PATH_ESCAPES],
      ['a file that does not exist', 'sub/none.txt', ErrorCodes.FILE_NOT_FOUND],
    ])('does not leave a folder through %s', async (_label, subPath, code) => {
      const folder = join(root, 'shared');
      await mkdir(join(folder, 'sub'), { recursive: true });
      await writeFile(join(root, 'secret.txt'), 'secret');
      await symlink(join(root, 'secret.txt'), join(folder, 'link.txt'));
      await symlink(root, join(folder, 'out'));
      await symlink(join(root, 'nothing'), join(folder, 'dangling'));
      const { id } = await store.create({ name: 'Escape', workspacePath: workspace });
      const entry = await store.addContextItem(id, { kind: 'folder', path: folder });
      await expect(store.resolveFilePath(id, entry.id, subPath)).rejects.toMatchObject({ code });
      await expect(store.listFileEntries(id, entry.id, subPath)).rejects.toMatchObject({ code });
      expect((await store.listFileEntries(id, entry.id)).map((item) => item.name)).toEqual(['sub']);
    });

    it('does not follow a link out of outputs/', async () => {
      await writeFile(join(root, 'secret.txt'), 'secret');
      const { id } = await store.create({ name: 'Outputs', workspacePath: workspace });
      await symlink(join(root, 'secret.txt'), join(store.pathsOf(id).outputsDir, 'report.md'));
      expect(await store.resolveFileContent(id, 'output:report.md')).toBeUndefined();
      await expect(store.resolveFilePath(id, 'output:report.md')).rejects.toMatchObject({
        code: ErrorCodes.FS_PATH_ESCAPES,
      });
    });

    it('changes nothing outside the project when one of its folders became a link', async () => {
      const mine = join(root, 'mine');
      const { id } = await store.create({ name: 'Links', workspacePath: workspace });
      const paths = store.pathsOf(id);
      const upload = await store.addUploadedFile(id, { name: 'a.txt', bytes: Uint8Array.of(1) });
      await mkdir(join(mine, upload.id), { recursive: true });
      for (const name of ['note.md', 'MEMORY.md', 'out.txt']) await writeFile(join(mine, name), 'mine');
      await writeFile(join(mine, 'writer.md'), '---\nname: Writer\n---\nmine');
      await writeFile(join(mine, upload.id, 'a.txt'), 'mine');
      for (const dir of [paths.memoryDir, paths.rolesDir, paths.outputsDir, paths.filesDir]) {
        await rm(dir, { recursive: true });
        await symlink(mine, dir);
      }
      for (const attempt of [
        () => store.writeMemory(id, 'note', 'x'),
        () => store.deleteMemory(id, 'note'),
        () => store.writeRole(id, 'writer', { name: 'x' }),
        () => store.writeRole(id, undefined, { name: 'Other' }),
        () => store.deleteRole(id, 'writer'),
        () => store.deleteFile(id, 'output:out.txt'),
        () => store.addUploadedFile(id, { name: 'b.txt', bytes: Uint8Array.of(1) }),
        () => store.deleteFile(id, upload.id),
      ]) {
        await expect(attempt(), String(attempt)).rejects.toMatchObject({ code: ErrorCodes.FS_PATH_ESCAPES });
      }
      await store.delete(id);
      expect((await readdir(mine)).toSorted()).toEqual(
        ['MEMORY.md', 'note.md', 'out.txt', 'writer.md', upload.id].toSorted(),
      );
      expect(await readFile(join(mine, upload.id, 'a.txt'), 'utf8')).toBe('mine');
    });

    it('stores uploaded bytes unchanged and removes them with the entry', async () => {
      const bytes = Uint8Array.from({ length: 1024 }, (_, index) => (index * 7) % 256);
      const { id } = await store.create({ name: 'Upload', workspacePath: workspace });
      const first = await store.addUploadedFile(id, { name: '../../logo.png', bytes });
      const second = await store.addUploadedFile(id, { name: 'logo.png', bytes: Uint8Array.of(0) });
      expect(first).toMatchObject({ kind: 'file', name: 'logo.png', size: 1024, mimeType: 'image/png' });
      expect(first.path.startsWith(`${store.pathsOf(id).filesDir}/`)).toBe(true);
      expect(second.path).not.toBe(first.path);
      const resolved = await store.resolveFileContent(id, first.id);
      expect(Buffer.compare(await readFile(resolved!.absolutePath!), bytes)).toBe(0);
      await store.deleteFile(id, first.id);
      await expect(readFile(first.path)).rejects.toThrow();
      expect(await readFile(second.path)).toHaveLength(1);
    });

    it('renames an entry, sets and clears its note, and reports unknown ones', async () => {
      const { id } = await store.create({ name: 'Names', workspacePath: workspace });
      const entry = await store.addContextItem(id, { kind: 'link', path: 'https://example.com', note: 'old' });
      expect(await store.updateFile(id, entry.id, { name: 'Site' })).toMatchObject({ name: 'Site', note: 'old' });
      expect(await store.updateFile(id, entry.id, { note: '' })).not.toHaveProperty('note');
      for (const attempt of [
        () => store.updateFile(id, 'none', {}),
        () => store.deleteFile(id, 'none'),
        () => store.resolveFilePath(id, 'none'),
        () => store.resolveFilePath(id, entry.id),
      ]) {
        await expect(attempt()).rejects.toMatchObject({ code: ErrorCodes.FILE_NOT_FOUND });
      }
    });
  });

  describe('threads read without a session', () => {
    it('counts by status and takes a thread left working by an earlier run as interrupted', async () => {
      const { id } = await store.create({ name: 'Counts', workspacePath: workspace });
      expect(await store.threadCounts(id)).toEqual({
        waitingOnYou: 0, working: 0, queued: 0, idle: 0, done: 0, failed: 0, stopped: 0, interrupted: 0,
      });
      await store.update(id, { coordinatorSessionId: 's1' });
      await writeThreads('s1', {
        threads: [
          thread('a', 'waiting_on_you'),
          thread('b', 'working'),
          thread('c', 'queued'),
          thread('d', 'idle'),
          thread('e', 'done'),
          thread('f', 'failed'),
          thread('g', 'stopped'),
          thread('h', 'interrupted'),
          thread('i', 'working', { updatedAt: 1 }),
        ],
      });
      expect(await store.threadCounts(id)).toEqual({
        waitingOnYou: 1, working: 1, queued: 1, idle: 1, done: 1, failed: 1, stopped: 1, interrupted: 2,
      });
    });

    it('reads a threads file of version 1', async () => {
      await cp(V1_HOME, homeDir, { recursive: true });
      expect(await store.threadCounts(OLD_PROJECT)).toMatchObject({ waitingOnYou: 1, done: 1, interrupted: 1 });
      expect((await store.usage(OLD_PROJECT)).roles).toMatchObject([
        { role: 'code-reviewer', threads: 1 },
        { role: null, threads: 2 },
      ]);
    });

    it('adds up usage of every session of the project', async () => {
      const { id } = await store.create({ name: 'Usage', workspacePath: workspace, coordinatorSessionId: 's1' });
      await writeFile(join(store.pathsOf(id).outputsDir, 'report.md'), 'x');
      await writeThreads('s1', {
        coordinatorUsage: tokens(5),
        threads: [
          thread('a', 'done', { role: 'writer', roleName: 'Writer', usage: tokens(10, 2) }),
          thread('b', 'idle', { usage: tokens(100) }),
        ],
      });
      await writeThreads('s2', { threads: [thread('c', 'done', { role: 'writer', usage: tokens(1000) })] }, id);
      await writeThreads('s3', { threads: [thread('x', 'done', { usage: tokens(9999) })] }, 'other');
      const usage = await store.usage(id);
      expect(usage).toMatchObject({
        threadsDone: 2,
        filesMade: 1,
        coordinator: { input: 5 },
        total: { input: 1115, output: 2230, cacheRead: 4, turns: 5, updatedAt: 1000 },
      });
      expect(usage.threads.map((item) => [item.sessionId, item.threadId]).toSorted()).toEqual([
        ['s1', 'a'],
        ['s1', 'b'],
        ['s2', 'c'],
      ]);
      expect(usage.roles.find((role) => role.role === 'writer')).toMatchObject({
        roleName: 'Writer',
        threads: 2,
        usage: { input: 1010, turns: 3 },
      });
    });
  });
});
