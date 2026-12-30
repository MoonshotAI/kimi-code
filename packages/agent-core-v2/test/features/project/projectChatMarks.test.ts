import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test as base } from 'vitest';

import { ILogService } from '#/_base/log/log';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { listedVisibility } from '#/app/clientKind/clientKind';
import { IProjectService } from '#/app/project/project';
import { ISessionIndex, ISessionIndexMirror } from '#/app/sessionIndex/sessionIndex';
import { SESSION_COLLECTION } from '#/app/sessionIndex/sessionIndexModel';
import { ISessionManager } from '#/app/sessionManager/sessionManager';
import { IProjectChatMarksService } from '#/features/project/projectChatMarks';
import { IProjectStoreService } from '#/features/project/projectStore';
import { SessionLockService } from '#/persistence/backends/node-fs/sessionLockService';
import { IQueryStore } from '#/persistence/interface/queryStore';
import { ISessionContext } from '#/session/sessionContext/sessionContext';

import { projectEngineFixtures, type ProjectEngine, type ProjectEngineFixtures } from './projectEngine';

const test = base.extend<ProjectEngineFixtures>(projectEngineFixtures());
const WITH_DATABASE = { env: { KIMI_CODE_PERSISTENCE_MINIDB_READMODEL: 'true' } };
const MARK = ['acp'];
const ORDINARY = ['desktop', 'cli'];

interface Chat {
  readonly id: string;
  readonly file: string;
  readonly folder: string;
}

async function session(engine: ProjectEngine, dir: string, kimiProjectId?: string): Promise<Chat> {
  const workDir = join(engine.home.workspace, '..', dir);
  await mkdir(workDir, { recursive: true });
  const { id, accessor } = await engine.get(ISessionManager).create({ workDir, kimiProjectId, clientKind: 'desktop' });
  const { sessionDir, workspaceId } = accessor.get(ISessionContext);
  return { id, file: join(sessionDir, 'state.json'), folder: workspaceId };
}

const stateOf = async ({ file }: Chat) => JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;

/** Turns the home into what the version before the mark has written, as rows of a release without projects. */
async function forgetMarks(engine: ProjectEngine, chats: readonly Chat[]): Promise<void> {
  await engine.get(ISessionIndex).prepare();
  await engine.get(ISessionIndexMirror).drain();
  for (const chat of chats) {
    await writeFile(chat.file, JSON.stringify({ ...(await stateOf(chat)), visibility: ORDINARY }));
    const { kimiProjectId: _id, ...row } = (await engine.get(ISessionIndex).get(chat.id))!;
    await engine.get(IQueryStore).batch([
      { kind: 'put', collection: SESSION_COLLECTION, key: chat.id, value: { ...row, visibility: ORDINARY } },
    ]);
  }
  const { dataDir } = engine.home;
  const log = join(dataDir, 'session_index.jsonl');
  await writeFile(log, (await readFile(log, 'utf8')).replaceAll('["acp"]', JSON.stringify(ORDINARY)));
  const folders = join(dataDir, 'projects.json');
  const stored = await readFile(folders, 'utf8');
  await writeFile(folders, stored.replaceAll(/"visibility":\s*\[\s*"acp"\s*\]/g, `"visibility": ${JSON.stringify(ORDINARY)}`));
}

const folderOf = async (engine: ProjectEngine, { folder }: Chat) =>
  (await engine.get(IProjectService).get(folder))?.visibility;

test('marks every chat of an earlier version, opened or not, and only folders without other sessions', async ({ open }) => {
  const engine = await open(WITH_DATABASE);
  const store = engine.get(IProjectStoreService);
  const other = await store.create({ name: 'Archived', workspacePath: engine.home.workspace });
  await store.update(other.id, { archived: true });
  const first = await session(engine, 'chats', engine.projectId);
  const archived = await session(engine, 'chats', engine.projectId);
  const inArchivedProject = await session(engine, 'mixed', other.id);
  const inUse = await session(engine, 'in-use', engine.projectId);
  const broken = await session(engine, 'broken', engine.projectId);
  const ordinary = await session(engine, 'mixed');
  await engine.get(ISessionManager).archive(archived.id);
  const chats = [first, archived, inArchivedProject, inUse];
  expect(await folderOf(engine, first)).toEqual(MARK);
  expect(await folderOf(engine, ordinary)).toEqual(['acp', ...ORDINARY]);
  for (const { id } of [...chats, broken, ordinary]) await engine.get(ISessionManager).close(id);
  await engine.reboot();
  await forgetMarks(engine, chats);
  await writeFile(broken.file, '{');
  const before = await Promise.all(chats.map(stateOf));
  const ordinaryBefore = await readFile(ordinary.file, 'utf8');
  await engine.reboot();

  const elsewhere = new SessionLockService(engine.get(IBootstrapService), engine.get(ILogService));
  elsewhere.hold(inUse.id);
  expect(await engine.get(IProjectChatMarksService).markAll()).toBe(1);
  expect((await stateOf(inUse))['visibility']).toEqual(ORDINARY);
  elsewhere.release(inUse.id);
  expect(await engine.get(IProjectChatMarksService).markAll()).toBe(0);

  const after = await Promise.all(chats.map(stateOf));
  expect(after).toEqual(before.map((meta) => ({ ...meta, visibility: MARK })));
  expect(await readFile(ordinary.file, 'utf8')).toBe(ordinaryBefore);
  await engine.get(ISessionIndexMirror).drain();
  for (const { id } of chats) {
    const row = await engine.get(IQueryStore).get<Record<string, unknown>>(SESSION_COLLECTION, id);
    expect(row).toMatchObject({ visibility: MARK, kimiProjectId: expect.any(String) });
  }
  expect(await folderOf(engine, first)).toEqual(MARK);
  expect(await folderOf(engine, inUse)).toEqual(MARK);
  expect(await folderOf(engine, ordinary)).toEqual(expect.arrayContaining(ORDINARY));
  const lines = (await readFile(join(engine.home.dataDir, 'session_index.jsonl'), 'utf8')).trim().split('\n');
  const logged = lines.map((line) => JSON.parse(line) as { sessionId: string; visibility: string[] });
  for (const { id } of chats) {
    expect(logged.filter((line) => line.sessionId === id).map((line) => line.visibility)).toEqual([MARK]);
  }

  const files = await Promise.all(chats.map(({ file }) => readFile(file, 'utf8')));
  expect(await engine.get(IProjectChatMarksService).markAll()).toBe(0);
  expect(await Promise.all(chats.map(({ file }) => readFile(file, 'utf8')))).toEqual(files);
});

test('lists marked chats only for the desktop, also when the row has lost its project', async ({ open }) => {
  const engine = await open(WITH_DATABASE);
  const chat = await session(engine, 'chats', engine.projectId);
  const index = engine.get(ISessionIndex);
  await index.prepare();
  await engine.get(ISessionIndexMirror).drain();
  const { kimiProjectId: _id, ...row } = (await index.get(chat.id))!;
  await engine.get(IQueryStore).batch([
    { kind: 'put', collection: SESSION_COLLECTION, key: chat.id, value: row },
  ]);
  const listed = async (visibility: 'desktop' | 'cli' | 'vscode' | 'acp') =>
    (await index.listRecent({ projectIds: [chat.folder], visibility })).items;

  expect(await index.count({ projectIds: [chat.folder], visibility: 'desktop' })).toBe(1);
  expect(await listed('desktop')).toMatchObject([{ id: chat.id, visibility: MARK, kimiProjectId: engine.projectId }]);
  for (const other of ['cli', 'vscode', 'acp'] as const) {
    expect(await listed(other)).toEqual([]);
    expect(await index.count({ projectIds: [chat.folder], visibility: other })).toBe(0);
  }
  expect(listedVisibility((await index.get(chat.id))!)).toEqual(['desktop']);
});

test('a fork stays marked, and chats of a deleted project get normal visibility again, open or closed', async ({ open }) => {
  const engine = await open(WITH_DATABASE);
  const closed = await session(engine, 'closed', engine.projectId);
  const live = await session(engine, 'live', engine.projectId);
  const fork = await engine.get(ISessionManager).fork({ sourceSessionId: closed.id, clientKind: 'desktop' });
  expect(fork.visibility).toEqual(MARK);
  await engine.get(ISessionManager).close(closed.id);

  await engine.get(IProjectStoreService).delete(engine.projectId);
  for (const chat of [closed, live]) {
    expect((await stateOf(chat))['visibility']).toEqual(ORDINARY);
    expect((await stateOf(chat))['kimiProjectId']).toBeUndefined();
    expect(await folderOf(engine, chat)).toEqual(expect.arrayContaining(ORDINARY));
  }
});
