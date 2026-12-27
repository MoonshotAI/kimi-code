import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { until } from '@moonshot-ai/testkit/fixtures';
import { bash, call, read, say, write } from '@moonshot-ai/testkit/model';
import { describe, expect, onTestFinished, test as base } from 'vitest';

import { startProject, type FileDto, type ProjectDto, type RoleDto } from './support/projects';
import { scenarioFixtures, type ScenarioFixtures } from './support/scenario';

const test = base.extend<ScenarioFixtures>(scenarioFixtures());

async function temporaryFolder(): Promise<string> {
  const folder = await realpath(await mkdtemp(join(tmpdir(), 'kimi-scenario-files-')));
  onTestFinished(() => rm(folder, { recursive: true, force: true }));
  return folder;
}

describe('Project roles and files', () => {
  test('S-14 the coordinator changes a role, new threads follow it and old threads keep theirs', async ({ kap, model }) => {
    const scenario = await startProject(kap);
    model.lane('main').unscripted({ reply: say('Noted.') });
    model.scriptFor('Review the first draft.', say('Reviewed.'));
    const old = await scenario.createThread({ title: 'First review', brief: 'Review the first draft.', role: 'reviewer' });
    await scenario.waitForThreads({ 'First review': 'idle' });
    await until('the report to be answered', () => model.requests('main').length === 1);
    await kap.waitIdle(scenario.sessionId);
    const reviewer = scenario.project.roles.find((role) => role.id === 'reviewer')!;
    const rule = 'Always check the changelog entry.';

    const socket = await kap.connect();
    const mark = socket.mark();
    model.script(call('RoleWrite', { role: 'reviewer', instructions: `${reviewer.prompt}\n${rule}` }), say('Changed the reviewer.'));
    await kap.prompt(scenario.sessionId, 'Reviewers should check the changelog.');
    await kap.waitIdle(scenario.sessionId);
    const output = model.requests('main').at(-1)!.texts('tool').join('\n');
    expect(output).toContain('reviewer');
    expect(output).toContain('before');
    expect(output).toContain(rule);
    await socket.waitFor(
      (frame) => frame.type === 'project.updated' && frame['project_id'] === scenario.project.id && (frame['areas'] as string[]).includes('roles'),
      { after: mark },
    );

    const lane = model.scriptFor('Review the second draft.', say('Reviewed, changelog included.'));
    await scenario.createThread({ title: 'Second review', brief: 'Review the second draft.', role: 'reviewer' });
    await scenario.waitForThreads({ 'Second review': 'idle' });
    await kap.waitIdle(scenario.sessionId);
    expect(lane.requests()[0]?.rawBody).toContain(rule);

    const renamed = await kap.rest.put<{ readonly role: RoleDto; readonly created: boolean; readonly changes: readonly unknown[] }>(
      `${scenario.projectPath}/roles/reviewer`,
      { name: 'Critic' },
    );
    expect(renamed).toMatchObject({
      created: false, role: { id: 'reviewer', name: 'Critic' }, changes: [{ field: 'name', before: reviewer.name, after: 'Critic' }],
    });
    expect(renamed.role.prompt).toContain(rule);
    expect((await scenario.listThreads()).threads.find((thread) => thread.id === old.id)?.role).toBe('reviewer');

    const made = await kap.rest.put<{ readonly role: RoleDto; readonly created: boolean }>(`${scenario.projectPath}/roles/new`, { name: 'Tester', prompt: 'Test everything.' });
    expect(made).toMatchObject({ created: true, role: { id: 'tester', name: 'Tester' } });
    expect(made.role.icon).toBeTruthy();
    await expect(kap.rest.put(`${scenario.projectPath}/roles/nobody`, { prompt: 'x' })).rejects.toMatchObject({ code: 40427 });
    await kap.rest.delete(`${scenario.projectPath}/roles/tester`);
    await expect(kap.rest.get(`${scenario.projectPath}/roles/tester`)).rejects.toMatchObject({ code: 40427 });
  });

  test('S-15 a thread whose role may neither edit nor run commands, and its helper, change no file but hand in a result', async ({ kap, model }) => {
    const scenario = await startProject(kap);
    const { workspace } = kap.home;
    await writeFile(join(workspace, 'visible.txt'), 'here');
    const report = join(scenario.project.paths.outputs_dir, 'report.md');
    model.lane('main').unscripted({ reply: say('Noted.') });
    const helper = model.scriptFor('Try to write as a helper.', write({ path: join(workspace, 'helper.txt'), content: 'x' }), say('The helper could not write.'));
    const lane = model.scriptFor(
      'Look, do not touch.',
      write({ path: join(workspace, 'tool.txt'), content: 'x' }),
      bash('echo x > shell.txt'),
      call('Read', { path: join(workspace, 'visible.txt') }),
      call('Agent', { description: 'Try to write', prompt: 'Try to write as a helper.', subagent_type: 'coder' }),
      write({ path: report, content: 'Looked.' }),
      call('AddToOutcome', { add: [{ name: 'report.md', content: 'Looked.' }] }),
      say('Handed in the report.'),
    );
    const role = await scenario.addRoleThatChangesNothing('Auditor');
    await scenario.createThread({ title: 'Auditor', brief: 'Look, do not touch.', role });
    await scenario.waitForThreads({ Auditor: 'idle' });
    await kap.waitIdle(scenario.sessionId);
    const results = lane.requests().map((request) => request.texts('tool').at(-1) ?? '');
    expect(results[1]).toContain('The template "Auditor" can\'t edit files or run commands.');
    expect(results[2]).toContain('The template "Auditor" can\'t edit files or run commands.');
    expect(results[3]).toContain('here');
    expect(helper.requests()[1]?.texts('tool').join('\n')).toContain("can't edit files or run commands");
    for (const name of ['tool.txt', 'shell.txt', 'helper.txt']) expect(existsSync(join(workspace, name)), name).toBe(false);
    expect(results[5]).toContain('The template "Auditor" can\'t edit files or run commands.');
    expect(existsSync(report)).toBe(false);
    const { outcome } = await scenario.detail();
    expect(outcome).toMatchObject([{ name: 'report.md' }]);
    expect(await readFile(outcome[0]!.path, 'utf8')).toBe('Looked.');
  });

  test('S-16 a folder is listed where it is, found again after it moved, and never left', async ({ kap }) => {
    const scenario = await startProject(kap);
    const outside = await temporaryFolder();
    const folder = join(outside, 'assets');
    await mkdir(join(folder, 'icons'), { recursive: true });
    await writeFile(join(folder, 'readme.txt'), 'Read this first.');
    await writeFile(join(folder, 'icons', 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    await writeFile(join(outside, 'secret.txt'), 'secret');
    await symlink(join(outside, 'secret.txt'), join(folder, 'leak.txt'));

    const files = `${scenario.projectPath}/files`;
    const entry = await kap.rest.post<FileDto>(files, { kind: 'folder', path: folder });
    expect(entry).toMatchObject({ kind: 'folder', name: 'assets', path: folder });
    const list = async (path?: string) =>
      (await kap.rest.get<{ readonly entries: readonly { readonly name: string; readonly is_directory: boolean }[] }>(`${files}/${entry.id}/entries`, { path })).entries;
    expect((await list()).find((item) => item.name === 'icons')?.is_directory).toBe(true);
    expect(await list('icons')).toMatchObject([{ name: 'logo.svg', is_directory: false }]);
    const { items } = await kap.rest.get<{ readonly items: readonly { readonly file_id: string; readonly name: string }[] }>(`${files}:search`, { q: 'logo' });
    expect(items).toMatchObject([{ file_id: entry.id, name: 'logo.svg' }]);

    const content = (query: Readonly<Record<string, string | number>>, headers?: Readonly<Record<string, string>>) =>
      kap.rest.raw(`${files}/${entry.id}/content`, { query, headers });
    const whole = await content({ path: 'readme.txt' });
    expect(whole.headers.get('content-type')).toContain('text/plain');
    expect(await whole.text()).toBe('Read this first.');
    expect(await (await content({ path: 'readme.txt', head: 4 })).text()).toBe('Read');
    const etag = whole.headers.get('etag')!;
    expect((await content({ path: 'readme.txt' }, { 'if-none-match': etag })).status).toBe(304);
    for (const path of ['../secret.txt', 'icons/../../secret.txt', join(outside, 'secret.txt'), 'leak.txt']) {
      expect(await (await content({ path })).json(), path).toMatchObject({ code: 41304 });
    }
    await expect(list('..')).rejects.toMatchObject({ code: 41304 });

    const moved = join(outside, 'moved');
    await rename(folder, moved);
    const fileOf = async () => (await scenario.detail()).files.find((file) => file.id === entry.id);
    expect(await fileOf()).toMatchObject({ missing: true });
    await expect(list()).rejects.toMatchObject({ code: 40407 });
    await expect(kap.rest.patch(`${files}/${entry.id}`, { path: moved, name: 'Assets', note: 'From design' })).resolves.toMatchObject({
      id: entry.id, path: moved, name: 'Assets', note: 'From design',
    });
    expect((await fileOf())?.missing ?? false).toBe(false);
    expect((await list()).map((item) => item.name)).toContain('readme.txt');
    await kap.rest.delete(`${files}/${entry.id}`);
    expect(existsSync(join(moved, 'readme.txt'))).toBe(true);
  });

  test('S-16 an uploaded binary comes back byte for byte', async ({ kap }) => {
    const scenario = await startProject(kap);
    const bytes = Uint8Array.from({ length: 100_000 }, (_, index) => (index * 31 + (index >> 8)) % 256);
    const form = new FormData();
    form.append('file', new Blob([bytes], { type: 'image/png' }), 'photo.png');
    const uploaded = await kap.rest.post<FileDto>(`${scenario.projectPath}/files`, form);
    const response = await kap.rest.raw(`${scenario.projectPath}/files/${uploaded.id}/content`);
    expect(response.headers.get('content-type')).toBe('image/png');
    expect(Buffer.from(await response.arrayBuffer()).equals(Buffer.from(bytes))).toBe(true);
    expect(uploaded).toMatchObject({ kind: 'file', name: 'photo.png', size: bytes.length });
    expect(Buffer.from(await readFile(uploaded.path)).equals(Buffer.from(bytes))).toBe(true);
  });

  test('S-17 an archived project leaves the list and every setting survives a restart', async ({ kap }) => {
    const scenario = await startProject(kap);
    const settings = {
      name: 'Release train 2',
      description: 'Ship every week',
      icon: 'rocket',
      color: 'teal',
      default_thread_thinking: 'low',
      max_concurrent_threads: 3,
      coordinator_thinking: 'high',
      continue_after_limit_reset: true,
      notifications: { enabled: true, coordinator: false, threads: 'needs_you_or_finished' },
      worktree: { mode: 'always', reuse: false, max_spares: 1, spare_ttl_days: 30 },
    };
    expect(await kap.rest.patch(scenario.projectPath, settings)).toMatchObject(settings);
    const list = async (archived?: string) =>
      (await kap.rest.get<{ readonly projects: readonly ProjectDto[] }>('/api/v1/projects', { archived })).projects.map((project) => project.id);
    expect(await list()).toEqual([scenario.project.id]);
    expect((await kap.rest.patch<ProjectDto>(scenario.projectPath, { archived: true })).archived_at).toBeTruthy();
    expect(await list()).toEqual([]);
    expect(await list('true')).toEqual([scenario.project.id]);

    await kap.restart();
    expect(await list()).toEqual([]);
    expect(await scenario.detail()).toMatchObject(settings);
    const back = await kap.rest.patch<ProjectDto>(scenario.projectPath, { archived: false, icon: null, max_concurrent_threads: null });
    expect(back).not.toHaveProperty('archived_at');
    expect(back).not.toHaveProperty('icon');
    expect(back).not.toHaveProperty('max_concurrent_threads');
    expect(await list()).toEqual([scenario.project.id]);
  });

  test('S-17 taking back an extra folder stops the next read', async ({ kap, model }) => {
    const scenario = await startProject(kap);
    const extra = await temporaryFolder();
    await writeFile(join(extra, 'notes.txt'), 'The launch is in May.');
    const granted = await kap.rest.post<{ readonly authorized_paths?: readonly string[] }>(`${scenario.projectPath}/access/grant`, { path: extra });
    expect(granted.authorized_paths).toEqual([extra]);
    const readNotes = async () => {
      model.script(read(join(extra, 'notes.txt')), say('Read it.'));
      await kap.prompt(scenario.sessionId, 'When is the launch?');
      await kap.waitIdle(scenario.sessionId);
      return model.requests('main').at(-1)!.texts('tool').at(-1);
    };
    expect(await readNotes()).toContain('The launch is in May.');
    const revoked = await kap.rest.post<{ readonly authorized_paths?: readonly string[] }>(`${scenario.projectPath}/access/revoke`, { path: extra });
    expect(revoked.authorized_paths ?? []).toEqual([]);
    expect(await readNotes()).not.toContain('The launch is in May.');
  });

  test('S-18 a project from the previous version opens with its roles and threads', async ({ kap, model }) => {
    const scenario = await startProject(kap);
    model.lane('main').unscripted({ reply: say('Noted.') });
    const { session_dir: ignored, ...session } = await kap.rest.get<{ readonly session_dir?: string; readonly workspace_id: string }>(scenario.sessionPath);
    expect(ignored).toBeUndefined();
    const threadsFile = join(kap.home.dataDir, 'sessions', session.workspace_id, scenario.sessionId, 'threads.json');
    const projectFile = join(scenario.project.paths.root_dir, 'project.json');
    const now = Date.now();
    const { version: _version, ...oldMeta } = JSON.parse(await readFile(projectFile, 'utf8')) as Record<string, unknown>;
    await writeFile(projectFile, JSON.stringify(oldMeta));
    await writeFile(
      join(scenario.project.paths.roles_dir, 'fact-checker.md'),
      '---\nname: fact-checker\ndescription: Checks claims\n---\n\nVerify every number.\n',
    );
    const oldThread = { brief: 'Check the numbers.', createdAt: now, updatedAt: now };
    await writeFile(
      threadsFile,
      JSON.stringify({
        version: 1,
        threads: [
          { ...oldThread, id: 'thread-numbers', title: 'Numbers', role: 'fact-checker', rolePrompt: 'Verify every number.', status: 'working' },
          { ...oldThread, id: 'thread-dates', title: 'Dates', role: 'Fact Checker', status: 'idle' },
        ],
      }),
    );
    await kap.restart();

    expect((await scenario.detail()).roles.find((role) => role.id === 'fact-checker')).toMatchObject({ prompt: 'Verify every number.' });
    const { threads } = await scenario.listThreads();
    expect(threads.find((thread) => thread.title === 'Numbers')).toMatchObject({ status: 'interrupted', role: 'fact-checker' });
    expect(threads.find((thread) => thread.title === 'Dates')).toMatchObject({ status: 'idle', role: 'fact-checker', role_name: 'Fact Checker' });

    const lane = model.scriptFor('Check the new numbers.', say('They add up.'));
    await scenario.createThread({ title: 'New numbers', brief: 'Check the new numbers.', role: 'fact-checker' });
    await scenario.waitForThreads({ 'New numbers': 'idle' });
    await kap.waitIdle(scenario.sessionId);
    expect(lane.requests()[0]?.rawBody).toContain('Verify every number.');
    await kap.rest.patch(scenario.projectPath, { description: 'Saved again' });
    const stored = JSON.parse(await readFile(threadsFile, 'utf8')) as { readonly version: number; readonly threads: readonly unknown[] };
    expect(stored.version).toBe(2);
    expect(stored.threads).toHaveLength(3);
    expect(JSON.parse(await readFile(projectFile, 'utf8'))).toMatchObject({ version: 2, name: 'Release train' });
  });
});
