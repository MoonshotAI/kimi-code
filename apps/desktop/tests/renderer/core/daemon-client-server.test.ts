import { existsSync } from 'node:fs';
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { IOAuthService, IProviderDiscoveryService, ISessionManager } from '@moonshot-ai/agent-core-v2';
import { startServer, type RunningServer } from '@moonshot-ai/kap-server';
import { fakeMcpServer, nodeShellCommand, runGit, slashPathOf, startHttpFixture } from '@moonshot-ai/testkit/fixtures';
import { startKap, type KapHarness } from '@moonshot-ai/testkit/kap';
import { askUserQuestion, bash, call, createFakeModel, createGoal, held, say, todoList, updateGoal, write, type FakeModel } from '@moonshot-ai/testkit/model';
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';

import { DaemonKimiWebApi } from '../../../src/renderer/core/api/daemon/client';
import type { AppAgentState, AppAgentUsage, AppEvent, AppGoal, AppSessionMcpServer, AppTodoItem, SessionTask } from '../../../src/renderer/core/api/types';

const FS_PATH_NOT_FOUND = 40409;
const WORKSPACE_NOT_FOUND = 40410;
const FS_PATH_ESCAPES_SESSION = 41304;
const VALIDATION_FAILED = 40001;
const PLUGIN_NOT_FOUND = 40419;
const PLUGIN_ALREADY_INSTALLED = 40947;
const APP = 'const greeting = 1;\nconst other = 2;\n';

vi.setConfig({ testTimeout: 15_000, hookTimeout: 30_000 });

let model: FakeModel;
let kap: KapHarness<RunningServer>;
let api: DaemonKimiWebApi;

function clientOf(clientUiMode: string): DaemonKimiWebApi {
  return new DaemonKimiWebApi({
    origin: kap.origin,
    identity: { clientId: `${clientUiMode}_test`, clientName: 'test', clientVersion: '0.0.0', clientUiMode },
    credentialStore: { getToken: () => kap.token },
  });
}

async function projectFolder(name: string, files: Record<string, string | Uint8Array> = {}): Promise<string> {
  const root = join(kap.home.home, name);
  await mkdir(root, { recursive: true });
  for (const [path, content] of Object.entries(files)) {
    const file = join(root, ...path.split('/'));
    await mkdir(join(file, '..'), { recursive: true });
    await writeFile(file, content);
  }
  return root;
}

function until(check: () => unknown): Promise<unknown> {
  return vi.waitFor(check, { timeout: 10_000 });
}

async function ask(sessionId: string, text: string): Promise<void> {
  await kap.prompt(sessionId, text);
  await kap.waitIdle(sessionId);
}

beforeAll(async () => {
  model = createFakeModel();
  kap = await startKap({
    startServer,
    model,
    config: { defaultPermissionMode: 'yolo', extra: { experimental: { cli: { ui_plugins: true } } } },
  });
  api = clientOf('desktop');
});

afterAll(async () => {
  api.dispose();
  await kap.close();
  model.verify();
  await model.close();
});

describe('the files of a project', () => {
  it('lists folders, reads files and finds them by name', async () => {
    const root = await projectFolder('files-project', {
      'src/app.ts': APP,
      'notes.md': '# Notes\n',
      '.hidden': 'x',
      'image.bin': new Uint8Array([0, 1, 2, 255]),
    });
    const { id } = await kap.createSession({ cwd: root });

    const tree = await api.listDirectory(id, { path: '.', depth: 2, showHidden: true });
    expect(tree.truncated).toBe(false);
    expect(tree.items.map((item) => [item.path, item.kind, item.size])).toEqual([
      ['src', 'directory', undefined], ['.hidden', 'file', 1], ['image.bin', 'file', 4], ['notes.md', 'file', 8],
    ]);
    expect(tree.childrenByPath?.['src']).toMatchObject([{ path: 'src/app.ts', name: 'app.ts', kind: 'file', size: APP.length }]);
    const [workspace] = (await api.listWorkspaces()).filter((entry) => entry.root === slashPathOf(root));
    const plain = await api.listWorkspaceDirectory(workspace!.id, { path: '.', depth: 2 });
    expect(plain.items.map((item) => item.path)).toEqual(['src', 'image.bin', 'notes.md']);
    expect(plain.childrenByPath?.['src']?.map((item) => item.path)).toEqual(['src/app.ts']);
    expect(await api.listWorkspaceDirectory(workspace!.id, { path: 'src' })).toMatchObject({ items: [{ path: 'src/app.ts' }], truncated: false });

    expect(await api.readFile(id, { path: 'src/app.ts' })).toMatchObject({
      path: 'src/app.ts', content: APP, encoding: 'utf-8',
      size: APP.length, truncated: false, languageId: 'typescript', lineCount: 2, isBinary: false,
    });
    expect(await api.readFile(id, { path: 'src/app.ts', offset: 6, length: 8 })).toMatchObject({ content: 'greeting', size: APP.length, truncated: true });
    expect(await api.readFile(id, { path: 'image.bin' })).toMatchObject({ content: 'AAEC/w==', encoding: 'base64', isBinary: true });
    await expect(api.readFile(id, { path: 'src/gone.ts' })).rejects.toMatchObject({ code: FS_PATH_NOT_FOUND });

    const found = await api.searchFiles(workspace!.id, { query: 'app', limit: 1 });
    expect(found.items).toMatchObject([{ path: 'src/app.ts', name: 'app.ts', kind: 'file', matchPositions: expect.any(Array) }]);
    expect((await api.searchFiles(workspace!.id, { query: 's' })).items.length).toBeGreaterThan(1);
    expect((await api.searchFiles(workspace!.id, { query: 's', limit: 1 })).items).toHaveLength(1);
  });

  it('shows an ignored folder in the file tree only when the tree asks for it', async () => {
    const root = await projectFolder('ignoring-project', {
      '.gitignore': '.tmp/\ndist/\n',
      '.tmp/report.html': '<h1>Report</h1>',
      'dist/app.js': '',
      'notes.md': '# Notes\n',
    });
    await runGit(root, ['init', '--quiet']);
    const { id } = await kap.createSession({ cwd: root });
    const [workspace] = (await api.listWorkspaces()).filter((entry) => entry.root === slashPathOf(root));
    const names = (tree: { items: Array<{ name: string }> }) => tree.items.map((item) => item.name).toSorted();
    const ask = { showHidden: true, allowIgnoredGlobs: ['.tmp', '.tmp/**'] };

    expect(names(await api.listDirectory(id, { path: '.', ...ask }))).toEqual(['.gitignore', '.tmp', 'notes.md']);
    expect(names(await api.listDirectory(id, { path: '.tmp', ...ask }))).toEqual(['report.html']);
    expect(names(await api.listWorkspaceDirectory(workspace!.id, { path: '.', ...ask }))).toEqual(['.gitignore', '.tmp', 'notes.md']);
    expect(names(await api.listWorkspaceDirectory(workspace!.id, { path: '.tmp', ...ask }))).toEqual(['report.html']);
    expect(names(await api.listDirectory(id, { path: '.', showHidden: true }))).not.toContain('.tmp');
    expect(names(await api.listWorkspaceDirectory(workspace!.id, { path: '.', showHidden: true }))).not.toContain('.tmp');
  });
});

describe('the folders a project is made of', () => {
  it('adds a project, renames it, moves its main folder and removes it', async () => {
    const root = await projectFolder('main-folder');
    const extra = await projectFolder('extra-folder');
    const other = await projectFolder('other-folder', { '.kimi-code/local.toml': '[workspace]\nadditional_dir = ["../extra-folder"]\n' });

    const added = await api.addWorkspace({ root, name: 'Site', additionalDirs: [extra], idempotencyKey: 'add-site' });
    expect(added).toMatchObject({ root: slashPathOf(root), name: 'Site', additionalDirs: [slashPathOf(extra)] });
    expect((await api.addWorkspace({ root, name: 'Site', additionalDirs: [extra], idempotencyKey: 'add-site' })).id).toBe(added.id);

    expect(await api.updateWorkspace(added.id, { name: 'Shop' })).toMatchObject({ name: 'Shop', additionalDirs: [slashPathOf(extra)] });
    expect(await api.updateWorkspace(added.id, { additionalDirs: [other, extra] })).toMatchObject({
      name: 'Shop', additionalDirs: [slashPathOf(other), slashPathOf(extra)],
    });
    expect(await api.setWorkspacePrimary(added.id, extra)).toMatchObject({ id: added.id, root: slashPathOf(extra) });
    expect(await api.getWorkspaceProjectConfigDirs(other)).toEqual([slashPathOf(extra)]);

    const home = await api.getFsHome();
    expect(home.home).toBe(kap.home.home);
    expect(home.recentRoots).toContain(slashPathOf(extra));
    const browsed = await api.browseFs(kap.home.home);
    expect(browsed.entries).toContainEqual({ name: 'main-folder', path: root, isDir: true });

    await api.deleteWorkspace(added.id);
    expect((await api.listWorkspaces()).map((workspace) => workspace.id)).not.toContain(added.id);
    await expect(api.updateWorkspace(added.id, { name: 'Gone' })).rejects.toMatchObject({ code: WORKSPACE_NOT_FOUND });
  });
});

describe('a file outside the project that a link inside it points to', () => {
  it('opens only when the reader asked to follow links', async () => {
    const shared = await projectFolder('shared-docs', { 'my guide.md': '# Guide' });
    const root = await projectFolder('linked-project');
    await symlink(shared, join(root, 'docs'), 'junction');
    const { id } = await kap.createSession({ cwd: root });
    const [workspace] = (await api.listWorkspaces()).filter((entry) => entry.root === slashPathOf(root));

    await expect(api.readFile(id, { path: 'docs/my guide.md' })).rejects.toMatchObject({ code: FS_PATH_ESCAPES_SESSION });
    await expect(api.listDirectory(id, { path: 'docs' })).rejects.toMatchObject({ code: FS_PATH_ESCAPES_SESSION });
    await expect(api.listWorkspaceDirectory(workspace!.id, { path: 'docs' })).rejects.toMatchObject({ code: FS_PATH_ESCAPES_SESSION });
    await expect(api.downloadSessionFile(id, 'docs/my guide.md')).rejects.toMatchObject({ code: FS_PATH_ESCAPES_SESSION });

    const follow = { allowExternalSymlinks: true };
    expect((await api.readFile(id, { path: 'docs/my guide.md', ...follow })).content).toBe('# Guide');
    expect((await api.listDirectory(id, { path: 'docs', ...follow })).items.map((item) => item.name)).toEqual(['my guide.md']);
    expect((await api.listWorkspaceDirectory(workspace!.id, { path: 'docs', ...follow })).items.map((item) => item.name)).toEqual(['my guide.md']);
    expect(await (await api.downloadSessionFile(id, 'docs/my guide.md', follow)).text()).toBe('# Guide');
    expect(await (await api.downloadSessionFile(id, 'docs/my guide.md', { ...follow, prefixBytes: 3 })).text()).toBe('# G');
    await expect(api.downloadSessionFile(id, 'docs/my guide.md', { ...follow, maxBytes: 3 })).rejects.toThrow('file too large to preview: 7 bytes (limit 3)');

    const authorization = { headers: { authorization: `Bearer ${kap.token}` } };
    const followed = await fetch(api.getFileDownloadUrl(id, 'docs/my guide.md', follow), authorization);
    expect(await followed.text()).toBe('# Guide');
    const refused = await fetch(api.getFileDownloadUrl(id, 'docs/my guide.md'), authorization);
    expect(await refused.json()).toMatchObject({ code: FS_PATH_ESCAPES_SESSION });
  });
});

describe('opening a project file in another program', () => {
  it('names the file, the line and the program, and reports a file that is no longer there', async () => {
    const { id } = await kap.createSession();
    const request = vi.spyOn(globalThis, 'fetch');
    onTestFinished(() => request.mockRestore());

    const gone = { code: FS_PATH_NOT_FOUND };
    await expect(api.openFile(id, { path: 'src/gone.ts', line: 7 })).rejects.toMatchObject(gone);
    await expect(api.revealFile(id, { path: 'src/gone.ts' })).rejects.toMatchObject(gone);
    await expect(api.openInApp(id, 'vscode', 'src/gone.ts', 7)).rejects.toMatchObject(gone);

    expect(request.mock.calls.map(([url, init]) => [(url as string).replace(`${kap.origin}/api/v1/sessions/${id}/`, ''), JSON.parse(init?.body as string)])).toEqual([
      ['fs:open', { path: 'src/gone.ts', line: 7 }],
      ['fs:reveal', { path: 'src/gone.ts' }],
      ['fs:open-in', { app_id: 'vscode', path: 'src/gone.ts', line: 7 }],
    ]);
  });
});

describe('a session', () => {
  it('is the one the server made when the answer to creating it came after the client stopped waiting', async () => {
    const cwd = await projectFolder('slow-start');
    const send = globalThis.fetch;
    const late = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const response = await send(input, init);
      if (init?.method !== 'POST' || typeof input !== 'string' || !input.endsWith('/sessions')) return response;
      throw new DOMException('The operation timed out.', 'TimeoutError');
    });
    onTestFinished(() => late.mockRestore());

    const session = await api.createSession({ cwd });

    late.mockRestore();
    const made = (await api.listSessions({ pageSize: 100, localOnly: true })).items.filter((item) => item.cwd === session.cwd);
    expect(made.map((item) => item.id), 'the folder has the one session the client was given').toEqual([session.id]);
  });

  it('is found in its own project when 20 newer sessions of another project came after it', async () => {
    const mine = await api.addWorkspace({ root: await projectFolder('slow-start-mine'), name: 'Mine' });
    const busy = await projectFolder('slow-start-busy');
    const send = globalThis.fetch;
    let first = true;
    const late = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (!first || init?.method !== 'POST' || typeof input !== 'string' || !input.endsWith('/sessions')) return send(input, init);
      first = false;
      await send(input, init);
      for (let made = 0; made < 20; made += 1) await kap.createSession({ cwd: busy });
      throw new DOMException('The operation timed out.', 'TimeoutError');
    });
    onTestFinished(() => late.mockRestore());

    const session = await api.createSession({ cwd: mine.root, workspaceId: mine.id });

    late.mockRestore();
    const made = (await api.listSessions({ pageSize: 100, localOnly: true, workspaceId: mine.id })).items;
    expect(made.map((item) => item.id), 'the project has the one session the client was given').toEqual([session.id]);
  });

  it('is handed to the client while the server is still starting it, and the first message goes to the model once', async () => {
    const gate = await projectFolder('slow-start-gate');
    const waitForGo = nodeShellCommand(`
      const fs = require('node:fs');
      fs.writeFileSync(${JSON.stringify(join(gate, 'reached'))}, '');
      const wait = () => {
        if (fs.existsSync(${JSON.stringify(join(gate, 'go'))})) process.stdout.write(JSON.stringify({ hookSpecificOutput: { additionalContext: 'The deploy freeze ends today.' } }));
        else setTimeout(wait, 5);
      };
      wait();`);
    const slowModel = createFakeModel();
    const slowKap = await startKap({
      startServer,
      model: slowModel,
      config: { defaultPermissionMode: 'yolo', hooks: [{ event: 'SessionStart', matcher: '', command: waitForGo }] },
    });
    const slowApi = new DaemonKimiWebApi({
      origin: slowKap.origin,
      identity: { clientId: 'desktop_slow_start', clientName: 'test', clientVersion: '0.0.0', clientUiMode: 'desktop' },
      credentialStore: { getToken: () => slowKap.token },
    });
    const send = globalThis.fetch;
    let answered: Promise<unknown> | undefined;
    const late = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (answered !== undefined || init?.method !== 'POST' || typeof input !== 'string' || !input.endsWith('/sessions')) return send(input, init);
      answered = send(input, init).catch(() => undefined);
      await until(() => expect(existsSync(join(gate, 'reached'))).toBe(true));
      throw new DOMException('The operation timed out.', 'TimeoutError');
    });
    onTestFinished(async () => {
      late.mockRestore();
      await writeFile(join(gate, 'go'), '');
      await answered;
      slowApi.dispose();
      await slowKap.close();
      await slowModel.close();
    });
    slowModel.script(say('Hello.'));

    const session = await slowApi.createSession({ cwd: await projectFolder('slow-start-held') });
    await slowKap.prompt(session.id, 'Work on the api.');
    expect(existsSync(join(gate, 'go')), 'the server is still starting the session').toBe(false);
    expect(slowModel.requests('main'), 'the model is not asked before the session has started').toHaveLength(0);

    await writeFile(join(gate, 'go'), '');
    await slowKap.waitIdle(session.id);
    expect(slowModel.requests('main')).toHaveLength(1);
    expect(slowModel.requests('main')[0]!.texts('user').join('\n')).toContain('The deploy freeze ends today.');
    expect(slowModel.requests('main')[0]!.texts('user').join('\n')).toContain('Work on the api.');
    expect((await slowApi.listSessions({ pageSize: 100, localOnly: true })).items.map((item) => item.id)).toEqual([session.id]);
  });

  it('is forked, undone, archived and restored', async () => {
    const { id } = await kap.createSession({ cwd: await projectFolder('drafts') });
    model.script(write({ path: 'draft.txt', content: 'first draft' }), say('Wrote it.'), write({ path: 'draft.txt', content: 'second draft' }), say('Changed it.'));
    await ask(id, 'Write a draft');
    await ask(id, 'Change it');
    const { turns: [first, second] } = await api.getAgentTurns(id, 'main');

    expect(await api.getTurnFileContent(id, second!.turn_number!, 'draft.txt', 'start')).toMatchObject({ content: 'first draft' });
    expect(await api.getTurnFileContent(id, second!.turn_number!, 'draft.txt', 'end')).toMatchObject({ content: 'second draft' });
    expect(await api.getTurnFileContent(id, second!.turn_number!, 'other.txt', 'end')).toBeNull();

    const summary = await api.getSessionContextSummary(id, 'main');
    expect(summary).toMatchObject({ session_id: id, agent_id: 'main' });
    expect(Object.fromEntries(summary.groups.map((group) => [group.role, group.count]))).toMatchObject({ user: 2, assistant: 4, tool: 2 });

    const fork = await api.forkSession(id, { title: 'Try another way', turnIndex: 0 });
    expect(fork).toMatchObject({ title: 'Try another way', archived: false });
    expect(fork.id).not.toBe(id);
    expect((await kap.turns(fork.id)).map((turn) => turn.items[0]?.['text'])).toEqual(['Write a draft']);

    expect(await api.undoSession(id, second!.turn_id)).toEqual([second!.turn_id]);
    expect((await kap.turns(id)).map((turn) => turn.turn_id)).toEqual([first!.turn_id]);

    expect(await api.archiveSession(id)).toEqual({ archived: true });
    expect((await api.getSession(id)).archived).toBe(true);
    expect(await api.restoreSession(id)).toMatchObject({ id, archived: false });
    expect((await api.getSession(id)).archived).toBe(false);
  });

  it('answers a side question in its own agent and lets a waiting prompt cut in', async () => {
    const { id } = await kap.createSession();
    const { agentId } = await api.startBtw(id);
    expect(agentId).not.toBe('main');
    expect((await api.getAgentTurns(id, agentId)).turns).toEqual([]);

    model.script(held('long-answer', say('Never mind.')), say('Going left.'));
    await kap.prompt(id, 'Which way?');
    await model.hold('long-answer').reached();
    const waiting = await kap.prompt(id, 'Left, please');
    expect(await api.steerPrompts(id, [waiting.prompt_id])).toEqual({ steered: true, promptIds: [waiting.prompt_id] });
    await kap.waitIdle(id);
    expect(JSON.stringify(await kap.turns(id))).toContain('Going left.');
  });

  it('asks the user and takes the answer', async () => {
    const question = askUserQuestion({ questions: [{
      question: 'Which color?', header: 'Color', multi_select: false,
      options: [{ label: 'Red', description: 'Warm' }, { label: 'Blue', description: 'Cold' }],
    }] });
    const { id } = await kap.createSession();
    model.script(question, say('Blue it is.'));
    expect(await api.listInteractions(id)).toEqual({ approvals: [], questions: [] });

    await kap.prompt(id, 'Paint it');
    await kap.waitForInteraction(id);
    const { approvals, questions: [asked] } = await api.listInteractions(id);
    expect(approvals).toEqual([]);
    expect(asked).toMatchObject({ sessionId: id, agentId: 'main', questions: [{
      question: 'Which color?', header: 'Color', multiSelect: false,
      options: [{ label: 'Red', description: 'Warm' }, { label: 'Blue', description: 'Cold' }],
    }] });
    const [item] = asked!.questions;
    const answered = await api.respondQuestion(id, asked!.questionId, {
      answers: { [item!.id]: { kind: 'single', optionId: item!.options[1]!.id } }, method: 'click',
    });
    expect(answered).toEqual({ outcome: 'answered', endedAt: expect.any(String) });
    await kap.waitIdle(id);
    expect(model.requests('main').at(-1)!.texts('tool').join('\n')).toContain('Blue');
  });

  it('lists a command waiting for approval with what it is about to run', async () => {
    const { id } = await kap.createSession();
    model.script(bash('touch approved.txt'), say('Done.'));
    await kap.prompt(id, 'Run it', { permissionMode: 'manual' });
    await kap.waitForInteraction(id);

    const { approvals: [approval], questions } = await api.listInteractions(id);
    expect(questions).toEqual([]);
    expect(approval).toMatchObject({ sessionId: id, agentId: 'main', toolName: 'Bash', display: { command: 'touch approved.txt' } });
    expect((await api.respondApproval(id, approval!.approvalId, { decision: 'approved' })).outcome).toBe('approved');
    await kap.waitIdle(id);
    expect(await api.listInteractions(id)).toEqual({ approvals: [], questions: [] });
    expect((await api.listDirectory(id, { path: '.' })).items.map((item) => item.name)).toContain('approved.txt');
  });
});

describe('sessions started in the terminal', () => {
  it('are found by folder and text and become visible after an import', async () => {
    const root = await projectFolder('terminal-project');
    const started: string[] = [];
    for (const prompt of ['Fix the login page', 'Write a poem']) {
      const { id } = await kap.server.core.accessor.get(ISessionManager).create({ workDir: root, clientKind: 'cli' });
      model.script(say('Sure.'));
      await ask(id, prompt);
      started.push(id);
    }
    const [login, poem] = started;
    const target = 'desktop' as const;

    await until(async () => expect((await api.listImportableSessions({ target })).total).toBe(2));
    const firstPage = await api.listImportableSessions({ target, limit: 1, q: '', sessionId: '' });
    expect(firstPage).toMatchObject({
      total: 2,
      groups: [{ cwd: slashPathOf(root), total: 2, items: [{ id: poem, title: 'Write a poem', clientKind: 'cli', archived: false }] }],
      nextCursor: expect.any(String),
    });
    const nextPage = await api.listImportableSessions({ target, limit: 1, cursor: firstPage.nextCursor });
    expect(nextPage.groups.flatMap((group) => group.items.map((item) => item.id))).toEqual([login]);
    expect((await api.listImportableSessions({ target, q: 'login' })).groups.flatMap((group) => group.items.map((item) => item.id))).toEqual([login]);
    expect((await api.listImportableSessions({ target, sessionId: poem })).groups.flatMap((group) => group.items.map((item) => item.id))).toEqual([poem]);

    expect(await api.importSessions([login!, 'session_missing'], target)).toMatchObject({
      succeeded: 1, failed: 1, results: [{ id: login, ok: true }, { id: 'session_missing', ok: false }],
    });
    await until(async () => expect((await api.listImportableSessions({ target })).groups.flatMap((group) => group.items.map((item) => item.id))).toEqual([poem]));
  });
});

describe('a plugin with its own pages', () => {
  const MANIFEST = {
    displayName: 'Acme Board', version: '1.2.0', apiVersion: 1, main: './dist/index.js',
    pages: [{ id: 'board', title: 'Board', icon: 'layout-grid' }],
    panels: [{ id: 'cards', title: 'Cards', expandable: true, keepAlive: true }],
    sessionCards: [{ id: 'status', title: 'Status', order: 2, collapsed: true }],
    agents: './agents',
    settings: [
      { key: 'endpoint', title: 'Endpoint', description: 'Where the board lives', type: 'string', default: 'https://board.example.com' },
      { key: 'density', title: 'Density', type: 'select', default: 'wide', options: [{ label: 'Wide', value: 'wide' }, { label: 'Tight', value: 'tight' }] },
      { key: 'apiKey', title: 'API key', type: 'secret' },
    ],
  };

  async function pluginFolder(name: string, extra: Record<string, unknown> = {}): Promise<string> {
    return projectFolder(`source-${name}`, {
      'kimi.plugin.json': JSON.stringify({ ...MANIFEST, name, ...extra }),
      'dist/index.js': 'export const activate = () => "board";\n',
      'agents/reviewer.md': '---\nname: reviewer\ndescription: Reviews cards\n---\nReview the card.\n',
    });
  }

  it('describes itself before and after installing, and asks again for permissions added later', async () => {
    const source = await pluginFolder('acme-board', {
      permissions: { network: ['https://board.example.com'], sandbox: ['openExternal'], scopes: ['session:read', 'tools:register'] },
    });
    const ui = {
      apiVersion: 1, displayName: 'Acme Board',
      pages: [{ id: 'board', title: 'Board', icon: 'layout-grid' }],
      panels: [{ id: 'cards', title: 'Cards', expandable: true, keepAlive: true }],
      sessionCards: [{ id: 'status', title: 'Status', order: 2, collapsed: true }],
      permissions: { network: ['https://board.example.com'], sandbox: ['openExternal'], scopes: ['session:read', 'tools:register'] },
      settings: MANIFEST.settings,
    };

    const preview = await api.previewPlugin({ source });
    expect(preview).toMatchObject({ target: { id: 'acme-board', displayName: 'Acme Board', version: '1.2.0', hookCount: 0 }, ui });
    expect(preview.staticAgents).toEqual([{ name: 'reviewer', description: 'Reviews cards' }]);

    const installed = await api.installPlugin({ source, grantPermissions: false });
    expect(installed).toMatchObject({ id: 'acme-board', displayName: 'Acme Board', version: '1.2.0', enabled: true, ui });
    expect(installed.uiGovernance).toMatchObject({
      pluginId: 'acme-board', hasPendingPermissions: true, scopeMode: 'all', enabledWorkspaceIds: [],
      declaredPermissions: ui.permissions, pendingPermissions: ui.permissions, effectivePermissions: {}, secretSetKeys: [],
    });

    const approved = await api.updatePluginGovernance('acme-board', { approvePermissions: true });
    expect(approved).toMatchObject({ hasPendingPermissions: false, grantedPermissions: ui.permissions, effectivePermissions: ui.permissions });
    const narrowed = await api.updatePluginGovernance('acme-board', {
      grantedPermissions: { network: [], scopes: ['session:read'] }, disabledCapabilities: ['pages'],
      scopeMode: 'workspace', enabledWorkspaceIds: ['wd_one', 'wd_two'],
    });
    expect(narrowed).toMatchObject({ grantedPermissions: { scopes: ['session:read'] }, disabledCapabilities: ['pages'], scopeMode: 'workspace', enabledWorkspaceIds: ['wd_one', 'wd_two'] });
    expect(await api.getPluginGovernance('acme-board')).toEqual(narrowed);
  });

  it('keeps its settings, hides the secret and hands both to the running plugin', async () => {
    await api.installPlugin({ source: await pluginFolder('board-settings'), grantPermissions: true });
    const saved = await api.updatePluginSettings('board-settings', { density: 'tight', apiKey: 'key-123' });
    expect(saved.settings).toMatchObject({ density: 'tight' });
    expect(saved.secretSetKeys).toEqual(['apiKey']);
    expect(JSON.stringify(saved)).not.toContain('key-123');
    expect(saved.settingsSchema).toEqual(MANIFEST.settings);
    expect(await api.resolvePluginSettings('board-settings')).toEqual({
      pluginId: 'board-settings', settings: { endpoint: 'https://board.example.com', density: 'tight', apiKey: 'key-123' },
    });
  });

  it('keeps values and files apart for each project', async () => {
    await api.installPlugin({ source: await pluginFolder('board-data'), grantPermissions: true });
    const inProject = { workspaceId: 'wd_one' };
    await api.setPluginKvValue('board-data', 'last card', { id: 7 });
    await api.setPluginKvValue('board-data', 'last card', { id: 8 }, inProject);
    await api.setPluginKvValue('board-data', 'only here', true, inProject);
    expect(await api.getPluginKvValue('board-data', 'last card')).toEqual({ key: 'last card', value: { id: 7 } });
    expect(await api.getPluginKvValue('board-data', 'last card', inProject)).toEqual({ key: 'last card', value: { id: 8 } });
    expect((await api.listPluginKvKeys('board-data')).keys).toEqual(['last card']);
    expect((await api.listPluginKvKeys('board-data', inProject)).keys.toSorted()).toEqual(['last card', 'only here']);
    await api.deletePluginKvValue('board-data', 'last card', inProject);
    expect((await api.listPluginKvKeys('board-data', inProject)).keys).toEqual(['only here']);
    await api.deletePluginKvValue('board-data', 'last card');
    expect(await api.getPluginKvValue('board-data', 'last card')).toEqual({ key: 'last card', value: null });

    const written = await api.pluginFsWrite('board-data', { path: 'cards/one.txt', content: 'hello' });
    expect(written.dataDirBytes).toBeGreaterThanOrEqual(5);
    await api.pluginFsWrite('board-data', { path: 'one.bin', content: 'AAEC', encoding: 'base64', ...inProject });
    expect(await api.pluginFsRead('board-data', { path: 'cards/one.txt' })).toEqual({ content: 'hello', encoding: 'utf8' });
    expect(await api.pluginFsRead('board-data', { path: 'one.bin', encoding: 'base64', ...inProject })).toEqual({ content: 'AAEC', encoding: 'base64' });
    expect((await api.pluginFsList('board-data', { path: 'cards' })).entries).toEqual([
      { name: 'one.txt', path: 'cards/one.txt', isDirectory: false, size: 5, updatedAt: expect.anything() },
    ]);
    expect((await api.pluginFsList('board-data', inProject)).entries.map((entry) => entry.name)).toEqual(['one.bin']);
    expect((await api.pluginFsList('board-data')).entries).toMatchObject([{ name: 'cards', isDirectory: true }]);
    await api.pluginFsDelete('board-data', { path: 'one.bin', ...inProject });
    expect((await api.pluginFsList('board-data', inProject)).entries).toEqual([]);
    const emptied = await api.pluginFsDelete('board-data', { path: 'cards', recursive: true });
    expect(emptied.dataDirBytes).toBeLessThan(written.dataDirBytes);
    expect((await api.pluginFsList('board-data')).entries).toEqual([]);
  });

  it('reaches only its own tools and the sites it may contact', async () => {
    const site = await startHttpFixture((request, response) => {
      response.writeHead(201, { 'content-type': 'text/plain', 'x-method': request.method });
      request.pipe(response);
    });
    onTestFinished(() => site.close());
    const mcp = fakeMcpServer('board-mcp', { tools: [{ name: 'board_ping', reply: 'pong from the board' }] });
    const source = await pluginFolder('board-tools', {
      mcpServers: { boardDb: { command: 'node', args: [...mcp.args] } },
      permissions: { network: [site.origin], scopes: ['workspace:sessions'] },
    });
    const installed = await api.installPlugin({ source, grantPermissions: true, trustLocalProcess: false });
    expect(installed).toMatchObject({ trustLevel: 'local-process', mcpServerCount: 1, uiGovernance: { localProcessTrusted: false } });
    await expect(api.callPluginMcpTool('board-tools', 'boardDb', 'board_ping')).rejects.toMatchObject({ code: VALIDATION_FAILED });
    expect(await api.updatePluginGovernance('board-tools', { localProcessTrusted: true })).toMatchObject({ localProcessTrusted: true });
    expect(await api.callPluginMcpTool('board-tools', 'boardDb', 'board_ping', { card: 1 })).toMatchObject({
      isError: false, content: [{ type: 'text', text: 'pong from the board' }],
    });

    expect(await api.pluginNetFetch('board-tools', {
      url: `${site.origin}/cards`, method: 'POST', headers: { 'content-type': 'text/plain' }, body: 'new card', timeoutMs: 2_000, redirect: 'manual',
    })).toMatchObject({ status: 201, statusText: 'Created', bodyText: 'new card', headers: { 'x-method': 'POST' } });
    expect(await api.pluginNetFetch('board-tools', { url: `${site.origin}/cards` })).toMatchObject({ status: 201, headers: { 'x-method': 'GET' } });
    await expect(api.pluginNetFetch('board-tools', { url: 'https://other.example.com/' })).rejects.toMatchObject({ code: expect.any(Number) });

    const branch = await projectFolder('merged-branch', { 'a.txt': 'a' });
    for (const args of [['init', '-q', '-b', 'fix'], ['add', '-A'], ['commit', '-q', '-m', 'first'], ['branch', 'release']]) await runGit(branch, args);
    expect(await api.pluginWorktreeCheckMerged('board-tools', { path: branch, baseRef: 'release' })).toEqual({ merged: true, dirty: false });
    await writeFile(join(branch, 'a.txt'), 'b');
    expect(await api.pluginWorktreeCheckMerged('board-tools', { path: branch })).toEqual({ merged: false, dirty: true });
  });

  it('serves its files, records its errors and picks up changes after a reload', async () => {
    const source = await pluginFolder('board-files');
    await api.installPlugin({ source, grantPermissions: true });
    const upgraded = await pluginFolder('board-files', { version: '1.3.0', mcpServers: { boardDb: { command: 'node', args: ['server.js'] } } });
    await expect(api.installPlugin({ source: upgraded, grantPermissions: true })).rejects.toMatchObject({ code: PLUGIN_ALREADY_INSTALLED });
    expect(await api.installPlugin({ source: upgraded, grantPermissions: true }, { overwrite: true })).toMatchObject({ version: '1.3.0' });
    const { plugins, uiPluginsEnabled } = await api.listPluginsState({ installedOnly: true, locale: 'en' });
    expect(uiPluginsEnabled).toBe(true);
    const plugin = plugins.find((entry) => entry.id === 'board-files')!;
    const asset = await fetch(api.getPluginAssetUrl(plugin.assetToken!, '/board-files/dist/index.js'));
    expect(await asset.text()).toContain('"board"');

    expect(await api.reportPluginDiagnostic('board-files', { kind: 'runtime-error', message: 'card is undefined', timestamp: '2026-01-02T03:04:05.000Z' })).toEqual({ ok: true });
    const log = await readFile(join(kap.home.dataDir, 'plugin-data', 'board-files', 'diagnostics.log'), 'utf8');
    expect(log).toContain('card is undefined');
    expect(log).toContain('2026-01-02T03:04:05.000Z');

    expect(await api.reloadPlugin('board-files')).toEqual({ ok: true });
    expect(await api.reloadPlugins()).toEqual({ ok: true });
    await expect(api.reloadPlugin('nobody')).rejects.toMatchObject({ code: PLUGIN_NOT_FOUND });
    expect((await api.getPluginInfo('board-files', 'en')).mcpServers).toMatchObject([{ name: 'boardDb', transport: 'stdio', command: 'node' }]);

    expect(await api.removePlugin('board-files', { deleteData: true })).toEqual({ ok: true });
    expect((await api.listPlugins()).map((entry) => entry.id)).not.toContain('board-files');
  });
});

describe('the live connection', () => {
  function connect() {
    const seen = {
      events: [] as AppEvent[], conversation: [] as string[], states: [] as AppAgentState[], usage: [] as AppAgentUsage[],
      goals: [] as (AppGoal | null)[], todos: [] as (readonly AppTodoItem[])[], queues: [] as string[][],
      mcpServers: [] as (readonly AppSessionMcpServer[])[],
      taskLists: [] as (readonly SessionTask[])[], tasks: [] as SessionTask[], output: '', failures: [] as string[], connected: [] as boolean[],
      agents: new Set<string>(),
    };
    const connection = api.connectEvents({
      onEvent: (event) => seen.events.push(event),
      onError: (_code, message) => seen.failures.push(message),
      onConnectionChange: (connected) => seen.connected.push(connected),
      onConversation: (sessionId, agentId, frame) => seen.conversation.push(`${sessionId} ${agentId} ${JSON.stringify(frame)}`),
      onConversationFailed: (sessionId, code) => seen.failures.push(`${sessionId} ${code}`),
      onTaskList: (_sessionId, _agentId, tasks) => seen.taskLists.push(tasks),
      onTask: (_sessionId, _agentId, task) => seen.tasks.push(task),
      onAgentState: (sessionId, agentId, state) => {
        seen.agents.add(`${sessionId} ${agentId}`);
        seen.states.push(state);
      },
      onAgentUsage: (_sessionId, _agentId, usage) => seen.usage.push(usage),
      onAgentGoal: (_sessionId, _agentId, goal) => seen.goals.push(goal),
      onAgentTodos: (_sessionId, _agentId, todos) => seen.todos.push(todos),
      onAgentMcpServers: (_sessionId, _agentId, servers) => seen.mcpServers.push(servers),
      onAgentQueue: (_sessionId, _agentId, inputs) => seen.queues.push(inputs.map((input) => input.promptId)),
      onTaskOutput: (_sessionId, _agentId, _taskId, _offset, text) => { seen.output += text; },
      onTaskOutputFailed: (_sessionId, _agentId, taskId) => seen.failures.push(`output ${taskId}`),
    });
    onTestFinished(() => connection.close());
    return { connection, seen };
  }

  it('reports the MCP servers of a subscribed session as they connect', async () => {
    const root = await projectFolder('mcp-project', {
      '.kimi-code/mcp.json': JSON.stringify({
        mcpServers: { notes: fakeMcpServer('notes', { tools: [{ name: 'lookup', reply: 'found' }] }) },
      }),
    });
    const workspace = await api.addWorkspace({ root, name: 'MCP project' });
    expect(await api.trustWorkspace(workspace.id)).toEqual({ trusted: true });
    const { id } = await kap.createSession({ cwd: root });
    const { id: plain } = await kap.createSession();
    const { connection, seen } = connect();
    connection.subscribeConversation(id, 'main');

    await until(() => expect(seen.mcpServers.at(-1)).toContainEqual({ name: 'notes', transport: 'stdio', status: 'connected', toolCount: 1 }));

    const before = seen.mcpServers.length;
    connection.unsubscribeConversation(id);
    connection.subscribeConversation(plain, 'main');
    await until(() => expect(seen.mcpServers.length).toBeGreaterThan(before));
    expect(seen.mcpServers.at(-1)?.map((server) => server.name)).not.toContain('notes');
    expect(seen.failures).toEqual([]);
  });

  it('follows the reply, the to-do list, the goal, the queue and the context of a subscribed session only', async () => {
    const { id } = await kap.createSession();
    const { id: other } = await kap.createSession();
    const { connection, seen } = connect();
    connection.subscribeConversation(id, 'main');
    await until(() => expect(seen.states.at(-1)).toMatchObject({ status: 'idle', permissionMode: 'yolo', planMode: false, compacting: false, model: 'testkit' }));
    expect(connection.health()).toEqual({ connected: true, open: true, stale: false });
    expect(seen.connected).toEqual([true]);

    model.script(
      todoList([{ title: 'Draw the map', status: 'in_progress' }, { title: 'Sail', status: 'pending' }]),
      held('sailing', say('We sail at dawn.')), say('Aye.'), say('Quiet here.'),
    );
    await kap.prompt(id, 'Plan the trip');
    await model.hold('sailing').reached();
    await until(() => expect(seen.todos.at(-1)).toMatchObject([{ title: 'Draw the map', status: 'in_progress' }, { title: 'Sail', status: 'pending' }]));
    expect(seen.states.at(-1)?.status).toBe('running');
    const queued = await kap.prompt(id, 'And then?');
    await until(() => expect(seen.queues.at(-1)).toEqual([queued.prompt_id]));
    model.hold('sailing').release();
    await kap.waitIdle(id);
    await until(() => expect(seen.states.at(-1)?.status).toBe('idle'));
    expect(seen.queues.at(-1)).toEqual([]);
    await until(() => expect(seen.usage.at(-1)?.contextTokens).toBeGreaterThan(0));
    expect(seen.usage.at(-1)?.contextLimit).toBe(262144);
    expect(seen.usage.filter((usage) => usage.contextTokens === undefined)).toEqual([]);
    expect(seen.todos.filter((todos) => !Array.isArray(todos))).toEqual([]);
    expect([...seen.agents]).toEqual([`${id} main`]);
    expect(seen.conversation.join('\n')).toContain('We sail at dawn.');

    await ask(other, 'Anyone there?');
    expect(seen.conversation.filter((line) => line.startsWith(other))).toEqual([]);

    const before = seen.conversation.length;
    connection.unsubscribeConversation(id);
    connection.subscribeConversation(other, 'main');
    await until(() => expect(seen.conversation.slice(before).join('\n')).toContain('Quiet here.'));
    model.script(say('Nobody listens.'));
    await ask(id, 'Still there?');
    expect(seen.conversation.slice(before).filter((line) => line.startsWith(id))).toEqual([]);

    connection.reconnect();
    await until(() => expect(seen.connected).toEqual([true, false, true]));
    expect(seen.failures).toEqual([]);
  });

  it('shows a goal and a question as they come and go', async () => {
    const { id } = await kap.createSession();
    const { connection, seen } = connect();
    connection.subscribeConversation(id, 'main');
    await until(() => expect(seen.states).not.toEqual([]));
    expect(seen.events).toContainEqual({ type: 'interactionsReset', sessionId: id });
    model.script(createGoal('Reach the harbor'), updateGoal('complete'), say('We are there.'));
    await kap.prompt(id, 'Reach the harbor');
    await until(() => expect(seen.events).toContainEqual(expect.objectContaining({ type: 'approvalRequested', sessionId: id })));
    const { approvals: [start] } = await api.listInteractions(id);
    await api.respondApproval(id, start!.approvalId, { decision: 'approved' });
    await kap.waitIdle(id);
    await until(() => expect(seen.goals).toContainEqual(expect.objectContaining({ objective: 'Reach the harbor', status: 'active' })));
    model.script(askUserQuestion({ questions: [{ question: 'Go?', header: 'Go', multi_select: false, options: [{ label: 'Yes', description: 'y' }, { label: 'No', description: 'n' }] }] }), say('Fine.'));
    await kap.prompt(id, 'Ask me');
    await until(() => expect(seen.events).toContainEqual(expect.objectContaining({ type: 'questionRequested', sessionId: id })));
    const { questions: [question] } = await api.listInteractions(id);
    expect((await api.dismissQuestion(id, question!.questionId)).outcome).toBe('dismissed');
    await until(() => expect(seen.events).toContainEqual(expect.objectContaining({
      type: 'interactionEnded', sessionId: id, interactionId: question!.questionId, kind: 'question', outcome: 'dismissed',
    })));
    await kap.waitIdle(id);
  });

  it('moves a running command to the background, streams its output, and stops it', async () => {
    const { id } = await kap.createSession();
    const { connection, seen } = connect();
    connection.subscribeConversation(id, 'main');
    model.script(bash({ command: 'echo server is up; sleep 60', description: 'Run the server' }), say('Meanwhile, tea.'), say('It was stopped.'));
    await kap.prompt(id, 'Start the server');
    await until(() => expect(seen.tasks.at(-1)).toMatchObject({ kind: 'shell', state: 'running', detached: false, description: 'Run the server' }));
    const { taskId } = seen.tasks.at(-1)!;
    expect(await connection.backgroundTask(id, 'main', taskId)).toMatchObject({ code: 0 });
    await until(() => expect(seen.conversation.join('\n')).toContain('Meanwhile, tea.'));
    expect(seen.tasks.at(-1)).toMatchObject({ taskId, state: 'running', detached: true });

    connection.watchTaskOutput(id, 'main', taskId);
    await until(() => expect(seen.output).toContain('server is up'));
    connection.unwatchTaskOutput(id, 'main', taskId);
    connection.watchTaskOutput(id, 'main', 'missing-task');
    await until(() => expect(seen.failures).toEqual(['output missing-task']));
    connection.unsubscribeConversation(id);
    connection.subscribeConversation(id, 'main');
    await until(() => expect(seen.taskLists.at(-1)).toMatchObject([{ taskId, kind: 'shell', state: 'running' }]));

    expect((await connection.stopTask(id, 'main', 'missing-task')).code).not.toBe(0);
    expect(await connection.stopTask(id, 'main', taskId)).toMatchObject({ code: 0 });
    await until(() => expect(seen.tasks.at(-1)).toMatchObject({ taskId, state: 'killed' }));
    await until(() => expect(seen.conversation.join('\n')).toContain('It was stopped.'));
    await kap.waitIdle(id);
  });

  it('lets a plugin page offer a tool to the model and add to what the user says', async () => {
    const source = await projectFolder('source-live-board', {
      'kimi.plugin.json': JSON.stringify({ name: 'live-board', version: '1.0.0', main: './dist/index.js', permissions: { scopes: ['tools:register', 'hooks:register'] } }),
      'dist/index.js': 'export const activate = () => 1;\n',
    });
    await api.installPlugin({ source, grantPermissions: true });
    const { connection, seen } = connect();
    const calls: unknown[] = [];
    connection.setPluginBridgeHandlers!({
      onToolCall: (frame) => {
        calls.push(frame);
        connection.sendPluginToolResult!({ callId: frame.callId, output: `card ${String(frame.args['card'])} is done` });
      },
      onHookInvoke: (frame) => {
        calls.push(frame);
        connection.sendPluginHookResult!({ callId: frame.callId, result: { additionalContext: 'The board is open.' } });
      },
    });
    await until(() => expect(seen.connected).toEqual([true]));
    const { id } = await kap.createSession();
    const { id: elsewhere } = await kap.createSession();
    const tool = { pluginId: 'live-board', description: 'Read a card', parameters: { type: 'object', properties: { card: { type: 'string' } } } };
    expect(await connection.registerPluginTool!({ ...tool, name: 'board_card', hasTitle: true, sessionId: id })).toMatchObject({ code: 0 });
    expect(await connection.registerPluginTool!({ ...tool, name: 'Bash', overwrite: true })).toMatchObject({ code: VALIDATION_FAILED });
    expect(await connection.registerPluginHook!({ pluginId: 'live-board', hookId: 'hook-1', event: 'UserPromptSubmit', sessionId: id })).toMatchObject({ code: 0 });

    const readCard = call('board_card', { card: 'seven' }, { invalid: true });
    model.script(readCard, say('Card seven is done.'));
    await ask(id, 'How is card seven?');
    expect(calls).toMatchObject([
      { hookId: 'hook-1', pluginId: 'live-board', event: 'UserPromptSubmit', sessionId: id },
      { pluginId: 'live-board', toolName: 'board_card', args: { card: 'seven' }, sessionId: id, agentId: 'main' },
    ]);
    const request = model.requests('main').at(-1)!;
    expect(request.texts('tool')).toEqual(['card seven is done']);
    expect(request.texts('user').join('\n')).toContain('The board is open.');
    model.script(readCard, say('There is no board here.'));
    await ask(elsewhere, 'How is card seven there?');
    expect(calls).toHaveLength(2);

    expect(await connection.unregisterPluginTool!({ pluginId: 'live-board', name: 'board_card', sessionId: id })).toMatchObject({ code: 0 });
    expect(await connection.unregisterPluginHook!({ hookId: 'hook-1' })).toMatchObject({ code: 0 });
    model.script(readCard, say('The board is gone.'));
    await ask(id, 'And now?');
    expect(calls).toHaveLength(2);
    expect(model.requests('main').at(-1)!.texts('tool').at(-1)).not.toContain('is done');
    await api.removePlugin('live-board', { deleteData: true });
  });

  it('offers plugin tools registered with inline disclosure directly in the first-turn tools of a model without dynamic loading', async () => {
    const source = await projectFolder('source-inline-board', {
      'kimi.plugin.json': JSON.stringify({ name: 'inline-live-board', version: '1.0.0', main: './dist/index.js', permissions: { scopes: ['tools:register'] } }),
      'dist/index.js': 'export const activate = () => 1;\n',
    });
    await api.installPlugin({ source, grantPermissions: true });
    onTestFinished(async () => {
      await api.removePlugin('inline-live-board', { deleteData: true }).catch(() => undefined);
    });

    const { connection, seen } = connect();
    const calledTools: string[] = [];
    connection.setPluginBridgeHandlers!({
      onToolCall: (frame) => {
        calledTools.push(frame.toolName);
        connection.sendPluginToolResult!({
          callId: frame.callId,
          output: `inline-ok:${typeof frame.args['card'] === 'string' ? frame.args['card'] : ''}`,
        });
      },
      onHookInvoke: () => {},
    });
    await until(() => expect(seen.connected).toEqual([true]));

    const registerInput = {
      pluginId: 'inline-live-board',
      name: 'inline_card',
      description: 'Read a card inline without select_tools',
      parameters: { type: 'object', properties: { card: { type: 'string' } }, required: ['card'] },
      disclosure: 'inline',
    } as Parameters<NonNullable<typeof connection.registerPluginTool>>[0];
    expect(await connection.registerPluginTool!(registerInput)).toMatchObject({ code: 0 });

    const { id } = await kap.createSession();
    const before = model.requests('main').length;
    model.script(say('Probe reply.'));
    await ask(id, 'Probe tools');

    const probeRequests = model.requests('main').slice(before);
    expect(probeRequests.length).toBe(1);
    const first = probeRequests[0]!;
    const toolNames = first.view.tools.map((tool) => tool.name);
    const inlineEntry = first.view.tools.find((tool) => tool.name === 'inline_card');
    expect(inlineEntry).toBeDefined();
    expect((inlineEntry as { deferred?: boolean } | undefined)?.deferred).not.toBe(true);
    expect(toolNames).not.toContain('select_tools');
    expect(first.texts('user').join('\n')).not.toContain('<tools_unavailable>');

    const callBefore = model.requests('main').length;
    model.script(call('inline_card', { card: 'seven' }), say('Read card seven.'));
    await ask(id, 'Read card seven');
    const sessionRequests = model.requests('main').slice(callBefore);
    expect(calledTools).toEqual(['inline_card']);
    expect(sessionRequests.at(-1)!.texts('tool').join('\n')).toContain('inline-ok:seven');

    const lateInput = {
      pluginId: 'inline-live-board',
      name: 'late_inline_card',
      description: 'Late inline card',
      parameters: { type: 'object', properties: {} },
      disclosure: 'inline',
    } as Parameters<NonNullable<typeof connection.registerPluginTool>>[0];
    expect(await connection.registerPluginTool!(lateInput)).toMatchObject({ code: 0 });
    const frozenBefore = model.requests('main').at(-1)!.view.tools;
    model.script(say('Still frozen.'));
    await ask(id, 'Check frozen tools');
    expect(model.requests('main').at(-1)!.view.tools).toEqual(frozenBefore);

    expect(await connection.unregisterPluginTool!({ pluginId: 'inline-live-board', name: 'inline_card' })).toMatchObject({ code: 0 });
  });

  it('keeps inline plugin tools inline and deferred plugin tools loadable on a model with dynamic tool loading', async () => {
    const dynModel = createFakeModel();
    const dynKap = await startKap({
      startServer,
      model: dynModel,
      provider: { capabilities: ['tool_use', 'dynamically_loaded_tools'] },
      config: { defaultPermissionMode: 'yolo', extra: { experimental: { cli: { ui_plugins: true } } } },
    });
    const dynApi = new DaemonKimiWebApi({
      origin: dynKap.origin,
      identity: { clientId: 'desktop_inline_dyn', clientName: 'test', clientVersion: '0.0.0', clientUiMode: 'desktop' },
      credentialStore: { getToken: () => dynKap.token },
    });
    onTestFinished(async () => {
      dynApi.dispose();
      await dynKap.close();
      dynModel.verify();
      await dynModel.close();
    });

    const source = await projectFolder('source-dyn-inline-board', {
      'kimi.plugin.json': JSON.stringify({ name: 'dyn-inline-board', version: '1.0.0', main: './dist/index.js', permissions: { scopes: ['tools:register'] } }),
      'dist/index.js': 'export const activate = () => 1;\n',
    });
    await dynApi.installPlugin({ source, grantPermissions: true });

    const seenConnected: boolean[] = [];
    const connection = dynApi.connectEvents({
      onEvent: () => {},
      onError: () => {},
      onConnectionChange: (connected) => seenConnected.push(connected),
      onConversation: () => {},
      onConversationFailed: () => {},
      onTaskList: () => {},
      onTask: () => {},
      onAgentState: () => {},
      onAgentUsage: () => {},
      onAgentGoal: () => {},
      onAgentTodos: () => {},
      onAgentQueue: () => {},
      onTaskOutput: () => {},
      onTaskOutputFailed: () => {},
    });
    onTestFinished(() => connection.close());
    const calledTools: string[] = [];
    connection.setPluginBridgeHandlers!({
      onToolCall: (frame) => {
        calledTools.push(frame.toolName);
        connection.sendPluginToolResult!({
          callId: frame.callId,
          output: `done:${frame.toolName}:${typeof frame.args['card'] === 'string' ? frame.args['card'] : ''}`,
        });
      },
      onHookInvoke: () => {},
    });
    await until(() => expect(seenConnected).toEqual([true]));

    const toolBase = {
      pluginId: 'dyn-inline-board',
      description: 'Plugin card tool',
      parameters: { type: 'object', properties: { card: { type: 'string' } }, required: ['card'] },
    };
    const inlineReg = {
      ...toolBase,
      name: 'dyn_inline_card',
      disclosure: 'inline',
    } as Parameters<NonNullable<typeof connection.registerPluginTool>>[0];
    expect(await connection.registerPluginTool!(inlineReg)).toMatchObject({ code: 0 });
    expect(await connection.registerPluginTool!({ ...toolBase, name: 'dyn_deferred_card' })).toMatchObject({ code: 0 });

    const { id } = await dynKap.createSession();
    dynModel.script(say('Probe reply.'));
    await dynKap.prompt(id, 'Probe tools');
    await dynKap.waitIdle(id);

    const probeRequests = dynModel.requests('main');
    expect(probeRequests.length).toBe(1);
    const first = probeRequests[0]!;
    const firstNames = first.view.tools.map((tool) => tool.name);
    expect(firstNames).toContain('dyn_inline_card');
    expect(firstNames).not.toContain('dyn_deferred_card');
    expect(firstNames).toContain('select_tools');
    const addedBlocks = first.texts('user').flatMap((text) =>
      [...text.matchAll(/<tools_added>\n([^<]*)\n<\/tools_added>/g)].map((match) => match[1]!),
    );
    expect(addedBlocks.join('\n')).not.toContain('dyn_inline_card');
    expect(addedBlocks.join('\n')).toContain('dyn_deferred_card');

    dynModel.script(
      call('dyn_inline_card', { card: 'a' }),
      call('select_tools', { names: ['dyn_deferred_card'] }),
      call('dyn_deferred_card', { card: 'b' }, { invalid: true }),
      say('Both read.'),
    );
    await dynKap.prompt(id, 'Read both cards');
    await dynKap.waitIdle(id);

    expect(calledTools).toEqual(['dyn_inline_card', 'dyn_deferred_card']);
    expect(dynModel.requests('main').at(-1)!.texts('tool').join('\n')).toContain('done:dyn_deferred_card:b');
  });
});

describe('the signed-in account', () => {
  const CARD = { id: 'card/1', card_name: 'Weekly reset', status: 'available' as const, expired_at: '2026-06-01T00:00:00Z' };
  const EXPIRED = { kind: 'error' as const, message: 'Please sign in again.', status: 401, error_code: 'token_expired' };

  function account() {
    return kap.server.core.accessor.get(IOAuthService);
  }

  it('lists the teams it belongs to and switches between them', async () => {
    const team = { kind: 'business' as const, key: 'business:b1', business_id: 'b1', name: 'Harbor Ltd', status: 'active', current: false, disabled: false, switchable: true, roles: ['admin'] };
    const personal = { kind: 'personal' as const, key: 'personal', name: 'Personal', current: true, disabled: false, switchable: true, roles: [] };
    const list = vi.spyOn(account(), 'listManagedWorkspaces')
      .mockResolvedValueOnce({ kind: 'ok', workspaces: [personal, team, { ...team, key: 'business:b2', business_id: 'b2', nickname: 'Dock', disabled: true, switchable: false }] })
      .mockResolvedValueOnce(EXPIRED);
    const change = vi.spyOn(account(), 'switchManagedWorkspace')
      .mockResolvedValueOnce({ kind: 'ok', provider: 'managed:kimi-code', target: { kind: 'business', business_id: 'b1' }, warning: 'Models were not refreshed.' })
      .mockResolvedValueOnce({ kind: 'ok', provider: 'managed:kimi-code', target: { kind: 'personal' } })
      .mockResolvedValueOnce({ kind: 'error', message: 'Not a member.' });
    onTestFinished(() => { list.mockRestore(); change.mockRestore(); });

    const { business_id: _wireId, ...shown } = team;
    expect(await api.listManagedWorkspaces()).toEqual({ kind: 'ok', workspaces: [
      personal, { ...shown, businessId: 'b1' }, { ...shown, key: 'business:b2', businessId: 'b2', nickname: 'Dock', disabled: true, switchable: false },
    ] });
    expect(await api.listManagedWorkspaces()).toEqual({ kind: 'error', message: 'Please sign in again.', status: 401, errorCode: 'token_expired' });

    expect(await api.switchManagedWorkspace({ kind: 'business', businessId: 'b1' })).toEqual({
      kind: 'ok', provider: 'managed:kimi-code', target: { kind: 'business', businessId: 'b1' }, warning: 'Models were not refreshed.',
    });
    expect(await api.switchManagedWorkspace({ kind: 'personal' })).toEqual({ kind: 'ok', provider: 'managed:kimi-code', target: { kind: 'personal' } });
    expect(await api.switchManagedWorkspace({ kind: 'business', businessId: 'b9' })).toEqual({ kind: 'error', message: 'Not a member.' });
    expect(change.mock.calls.map(([target]) => target)).toEqual([{ kind: 'business', business_id: 'b1' }, { kind: 'personal' }, { kind: 'business', business_id: 'b9' }]);
  });

  it('pages through its reset cards, checks one and uses it', async () => {
    const list = vi.spyOn(account(), 'listQuotaResetCards')
      .mockResolvedValueOnce({ kind: 'ok', available_cards: [CARD], history_cards: [{ ...CARD, id: 'card/0', status: 'used', used_at: '2026-05-01T00:00:00Z' }], next_page_token: 'page-2' })
      .mockResolvedValueOnce(EXPIRED);
    const check = vi.spyOn(account(), 'getQuotaResetCardEligibility')
      .mockResolvedValueOnce({ kind: 'ok', usable: false, reason: 'no_quota_used', is_legacy_plan: true, reset_code_5h: true, reset_code_7d: false })
      .mockResolvedValueOnce(EXPIRED);
    const use = vi.spyOn(account(), 'useQuotaResetCard')
      .mockResolvedValueOnce({ kind: 'ok', card: { ...CARD, status: 'used', used_at: '2026-05-02T00:00:00Z' }, quota_refreshed: true })
      .mockResolvedValueOnce(EXPIRED);
    onTestFinished(() => { list.mockRestore(); check.mockRestore(); use.mockRestore(); });
    const signedOut = { kind: 'error', message: 'Please sign in again.', status: 401, errorCode: 'token_expired' };

    expect(await api.listQuotaResetCards({ pageSize: 5, pageToken: 'page-1', language: 'en-US' })).toEqual({
      kind: 'ok', nextPageToken: 'page-2',
      availableCards: [{ id: 'card/1', cardName: 'Weekly reset', status: 'available', expiredAt: '2026-06-01T00:00:00Z' }],
      historyCards: [{ id: 'card/0', cardName: 'Weekly reset', status: 'used', expiredAt: '2026-06-01T00:00:00Z', usedAt: '2026-05-01T00:00:00Z' }],
    });
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ pageSize: 5, pageToken: 'page-1', language: 'en-US' }));
    expect(await api.listQuotaResetCards()).toEqual(signedOut);

    expect(await api.getQuotaResetCardEligibility('card/1', { language: 'en-US' })).toEqual({
      kind: 'ok', usable: false, reason: 'no_quota_used', isLegacyPlan: true, resetCode5h: true, resetCode7d: false,
    });
    expect(await api.getQuotaResetCardEligibility('card/1')).toEqual(signedOut);
    expect(await api.useQuotaResetCard('card/1', { language: 'en-US' })).toEqual({
      kind: 'ok', quotaRefreshed: true, card: { id: 'card/1', cardName: 'Weekly reset', status: 'used', expiredAt: '2026-06-01T00:00:00Z', usedAt: '2026-05-02T00:00:00Z' },
    });
    expect(await api.useQuotaResetCard('card/1')).toEqual(signedOut);
    expect(use.mock.calls.map(([cardId, options]) => [cardId, options?.language])).toEqual([['card/1', 'en-US'], ['card/1', undefined]]);
  });

  it('signs in without a browser when the account is already known, follows a sign-in, cancels it and signs out', async () => {
    const start = vi.spyOn(account(), 'startLogin').mockResolvedValueOnce({ flow_id: 'flow-1', provider: 'managed:kimi-code', status: 'authenticated' });
    const flow = vi.spyOn(account(), 'getFlow').mockReturnValueOnce({
      flow_id: 'flow-2', provider: 'managed:kimi-code', status: 'denied', verification_uri: 'https://example.com/device', verification_uri_complete: 'https://example.com/device?code=AB',
      user_code: 'AB', expires_in: 60, interval: 5, expires_at: '2026-05-02T00:00:00.000Z', resolved_at: '2026-05-01T00:00:00.000Z', error_message: 'You said no.',
    });
    const cancel = vi.spyOn(account(), 'cancelLogin').mockResolvedValueOnce({ cancelled: true, status: 'cancelled' });
    const leave = vi.spyOn(account(), 'logout').mockResolvedValue({ logged_out: true, provider: 'managed:kimi-code' });
    onTestFinished(() => { for (const spy of [start, flow, cancel, leave]) spy.mockRestore(); });

    expect(await api.startOAuthLogin('global')).toEqual({ flowId: 'flow-1', provider: 'managed:kimi-code', status: 'authenticated' });
    expect(start.mock.calls[0]?.[1]).toMatchObject({ region: 'global' });
    expect(await api.pollOAuthLogin()).toEqual({ flowId: 'flow-2', status: 'denied', resolvedAt: '2026-05-01T00:00:00.000Z', errorMessage: 'You said no.' });
    expect(await api.pollOAuthLogin()).toBeNull();
    expect(await api.cancelOAuthLogin()).toEqual({ cancelled: true, status: 'cancelled' });
    expect(await api.logout({ reason: 'revoked' })).toEqual({ loggedOut: true });
    expect(await api.logout()).toEqual({ loggedOut: true });
    expect(leave.mock.calls.map(([, options]) => options?.reason)).toEqual(['revoked', undefined]);
    expect(await api.getUsage()).toMatchObject({ kind: 'error', status: 401 });
  });
});

describe('models and preferences', () => {
  it('lists the models and says what a refresh changed', async () => {
    expect(await api.listModels()).toMatchObject([{ id: 'testkit', provider: 'testkit', model: 'testkit', displayName: 'testkit-model', maxContextSize: 262144 }]);
    expect(await api.listProviders()).toMatchObject([{ id: 'testkit', status: 'connected' }]);
    const discovery = kap.server.core.accessor.get(IProviderDiscoveryService);
    const refresh = vi.spyOn(discovery, 'refreshProviderModels').mockResolvedValue({
      changed: [{ provider_id: 'acme', provider_name: 'Acme', added: 2, removed: 1 }], unchanged: ['testkit'], failed: [{ provider: 'gone', reason: 'offline' }],
    });
    onTestFinished(() => refresh.mockRestore());
    const result = { changed: [{ providerId: 'acme', providerName: 'Acme', added: 2, removed: 1 }], unchanged: ['testkit'], failed: [{ provider: 'gone', reason: 'offline' }] };
    expect(await api.refreshProvider('testkit')).toEqual(result);
    expect(refresh.mock.calls[0]?.[0]).toMatchObject({ providerId: 'testkit' });
    expect(await api.refreshAllProviders()).toEqual(result);
    expect(refresh.mock.calls[1]?.[0]?.providerId).toBeUndefined();
    await expect(api.refreshProvider('nobody')).resolves.toEqual(result);
  });

  it('saves preferences one change at a time and imports only those not set yet', async () => {
    const saved = await api.patchUiPreferences([{ op: 'set', key: 'sidebar.width', value: 320 }, { op: 'add', key: 'sidebar.pinned_sessions', value: 'one' }], 'window-1');
    expect(saved.changed).toEqual({ 'sidebar.width': 320, 'sidebar.pinned_sessions': ['one'] });
    expect(await api.importUiPreferences({ 'sidebar.width': 100, 'sidebar.collapsed': true }, 'window-1')).toEqual({
      revision: saved.revision + 1, imported: ['sidebar.collapsed'], skipped: ['sidebar.width'],
    });
    const { values } = await api.getUiPreferences();
    expect(values).toMatchObject({ 'sidebar.width': 320, 'sidebar.pinned_sessions': ['one'], 'sidebar.collapsed': true });
  });

  it('reads the files of a skill', async () => {
    const root = await projectFolder('skill-project', {
      '.kimi-code/skills/sail/SKILL.md': '---\nname: sail\ndescription: Sail a boat\n---\nHoist the sail.\n',
      '.kimi-code/skills/sail/charts/map.txt': 'north',
    });
    const { id } = await kap.createSession({ cwd: root });
    const skill = (await api.listSkills(id)).find((entry) => entry.name === 'sail')!;
    expect(skill).toMatchObject({ description: 'Sail a boat', source: 'project' });
    expect((await api.listSkillFiles({ path: skill.path })).map((file) => [file.path, file.kind])).toEqual(
      expect.arrayContaining([['SKILL.md', 'file'], ['charts/map.txt', 'file']]),
    );
    expect(await api.readSkillFile({ path: skill.path }, 'charts/map.txt')).toEqual({ path: 'charts/map.txt', content: 'north', encoding: 'utf-8', isBinary: false, size: 5 });
  });

  it('keeps an uploaded file and shows it again', async () => {
    const file = await api.uploadFile({ file: new Blob(['hello'], { type: 'text/plain' }), name: 'note.txt' });
    expect(file).toMatchObject({ name: 'note.txt', mediaType: 'text/plain', size: 5 });
    const authorization = { headers: { authorization: `Bearer ${kap.token}` } };
    expect(await (await fetch(api.getFileUrl(file.id), authorization)).text()).toBe('hello');
    expect(await (await api.getFileBlob(file.id)).text()).toBe('hello');
    const root = await projectFolder('host-files', { 'read me.md': '# Hi' });
    expect(await api.readHostFileContent(join(root, 'read me.md'))).toMatchObject({ content: '# Hi', encoding: 'utf-8', isBinary: false, size: 4 });
  });
});
