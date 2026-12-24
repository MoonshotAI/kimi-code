import { existsSync } from 'node:fs';
import { readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { IProjectWorktreeService, ISessionManager } from '@moonshot-ai/agent-core-v2';
import type { RunningServer } from '@moonshot-ai/kap-server';
import type {
  ListWorktreesResponse,
  ProjectFreeSpacePlan,
  ProjectMergePreview,
  ProjectMergeResult,
  ProjectScriptState,
  ProjectThread,
  ProjectWorktree,
  ProjectWorktreeForgotten,
  ProjectWorktreeRemoval,
  ProjectWorktreesResponse,
} from '@moonshot-ai/kap-server/contract';
import { createGitRepository, gitOutput, until } from '@moonshot-ai/testkit/fixtures';
import type { KapHarness } from '@moonshot-ai/testkit/kap';
import { call, held, say, type FakeModel, type Lane, type Step } from '@moonshot-ai/testkit/model';
import { describe, expect, onTestFinished, test as base, vi } from 'vitest';

import { scenarioFixtures, type ScenarioFixtures } from './support/scenario';

const test = base.extend<ScenarioFixtures>(scenarioFixtures());

type Kap = KapHarness<RunningServer>;

const OWNED = 40950;
const PATH_ESCAPES = 41304;
const SCRIPT_CHANGED = 40949;
const COMMIT = "git add -A && git -c user.email=thread@example.com -c user.name=Thread commit -qm 'thread work'";

interface SetupOptions {
  readonly mode?: 'never' | 'coordinator' | 'always';
  readonly files?: Readonly<Record<string, string>>;
  readonly repository?: 'one_commit' | 'no_commits' | 'none';
}

interface ThreadOptions {
  readonly worktree?: boolean;
  readonly read_only?: boolean;
  readonly include_uncommitted?: boolean;
}

interface ThreadList {
  readonly threads: readonly ProjectThread[];
  readonly main_folder_users: readonly { readonly thread_id: string; readonly title: string }[];
}

class ProjectUnderTest {
  constructor(
    private readonly kap: Kap,
    private readonly model: FakeModel,
    readonly root: string,
    readonly id: string,
    readonly sessionId: string,
  ) {}

  private readonly lanes = new Map<string, Lane>();

  get folder(): string {
    return join(this.kap.home.dataDir, 'projects', this.id);
  }

  lane(title: string): Lane {
    let lane = this.lanes.get(title);
    if (lane === undefined) {
      const marker = briefOf(title);
      lane = this.model.route(title, (request) => request.texts('user').some((text) => text.includes(marker)));
      this.lanes.set(title, lane);
    }
    return lane;
  }

  start(title: string, options: ThreadOptions, ...steps: readonly Step[]): Promise<ProjectThread> {
    this.lane(title).script(...steps);
    return this.kap.rest.post<ProjectThread>(`/api/v1/sessions/${this.sessionId}/threads`, {
      title,
      brief: briefOf(title),
      ...options,
    });
  }

  async run(title: string, options: ThreadOptions, ...steps: readonly Step[]): Promise<ProjectThread> {
    const { id } = await this.start(title, options, ...steps);
    return this.settled(id);
  }

  threads(): Promise<ThreadList> {
    return this.kap.rest.get<ThreadList>(`/api/v1/sessions/${this.sessionId}/threads`);
  }

  async thread(id: string): Promise<ProjectThread> {
    const found = (await this.threads()).threads.find((thread) => thread.id === id);
    if (found === undefined) throw new Error(`thread ${id} is not listed`);
    return found;
  }

  settled(id: string, status: ProjectThread['status'] = 'idle'): Promise<ProjectThread> {
    return until(`thread ${id} is ${status}`, async () => {
      const thread = await this.thread(id);
      return thread.status === status ? thread : undefined;
    });
  }

  patch(id: string, body: Readonly<Record<string, unknown>>): Promise<ProjectThread> {
    return this.kap.rest.patch<ProjectThread>(`/api/v1/sessions/${this.sessionId}/threads/${id}`, body);
  }

  async message(id: string, text: string, ...steps: readonly Step[]): Promise<ProjectThread> {
    const { title } = await this.thread(id);
    const lane = this.lane(title);
    const last = lane.requests().length + steps.length - 1;
    lane.script(...steps);
    await this.kap.prompt(this.sessionId, text, { agentId: id });
    await lane.waitForRequest(last);
    return this.settled(id);
  }

  worktrees(): Promise<ProjectWorktreesResponse> {
    return this.kap.rest.get<ProjectWorktreesResponse>(`/api/v1/projects/${this.id}/worktrees`);
  }

  async worktreeOf(threadId: string): Promise<ProjectWorktree | undefined> {
    const { items } = await this.worktrees();
    return items.find((item) => (item.thread_id ?? item.last_thread_id) === threadId);
  }

  async done(threadId: string, state: ProjectWorktree['state']): Promise<ProjectWorktree> {
    await this.patch(threadId, { status: 'done' });
    return until(`the worktree of ${threadId} is ${state}`, async () => {
      const worktree = await this.worktreeOf(threadId);
      return worktree?.state === state ? worktree : undefined;
    });
  }

  async remove(
    ids: readonly string[],
    allow: 'nothing' | 'unmerged' | 'files',
    saveCopies = false,
  ): Promise<readonly ProjectWorktreeRemoval[]> {
    const { results } = await this.kap.rest.post<{ readonly results: readonly ProjectWorktreeRemoval[] }>(
      `/api/v1/projects/${this.id}/worktrees:remove`,
      { worktree_ids: ids, allow, save_copies: saveCopies },
    );
    return results;
  }

  async forget(...ids: readonly string[]): Promise<readonly ProjectWorktreeForgotten[]> {
    const { results } = await this.kap.rest.post<{ readonly results: readonly ProjectWorktreeForgotten[] }>(
      `/api/v1/projects/${this.id}/worktrees:forget`,
      { worktree_ids: ids },
    );
    return results;
  }

  async merge(...threadIds: readonly string[]): Promise<readonly ProjectMergeResult[]> {
    const { results } = await this.kap.rest.post<{ readonly results: readonly ProjectMergeResult[] }>(
      `/api/v1/projects/${this.id}/worktrees:merge`,
      { thread_ids: threadIds },
    );
    return results;
  }

  async approve(kind: 'setup' | 'cleanup', content: string): Promise<ProjectScriptState> {
    const path = `/api/v1/projects/${this.id}/scripts/${kind}`;
    const { sha256 } = await this.kap.rest.put<ProjectScriptState>(path, { content });
    return this.kap.rest.post<ProjectScriptState>(`${path}:approve`, { sha256 });
  }

  requestText(title: string, index = 0): string {
    return this.lane(title).requests()[index]?.rawBody ?? '';
  }
}

function briefOf(title: string): string {
  return `[brief of ${title}] Do what the script says.`;
}

function workspaceOf(thread: ProjectThread): Extract<NonNullable<ProjectThread['workspace']>, { kind: 'worktree' }> {
  if (thread.workspace?.kind !== 'worktree') {
    throw new Error(`thread ${thread.title} works in ${JSON.stringify(thread.workspace)}, not in a worktree`);
  }
  return thread.workspace;
}

async function setUp(kap: Kap, model: FakeModel, options: SetupOptions = {}): Promise<ProjectUnderTest> {
  const root = await realpath(kap.home.workspace);
  if (options.repository === undefined || options.repository === 'one_commit') {
    await createGitRepository(root, { files: options.files ?? { 'app.txt': 'one\n' } });
  } else if (options.repository === 'no_commits') {
    gitOutput(root, 'init', '-q', '-b', 'main');
  }
  const project = await kap.rest.post<{ readonly id: string }>('/api/v1/projects', {
    name: 'Worktrees',
    workspace_path: root,
  });
  if (options.mode !== undefined) {
    await kap.rest.patch(`/api/v1/projects/${project.id}`, { worktree: { mode: options.mode } });
  }
  const { session } = await kap.rest.post<{ readonly session: { readonly id: string } }>(
    `/api/v1/projects/${project.id}/sessions`,
    { set_as_primary: true },
  );
  model.lane('main').unscripted({ reply: say('Noted.') });
  return new ProjectUnderTest(kap, model, root, project.id, session.id);
}

function gitStatus(kap: Kap, sessionId: string, body: Readonly<Record<string, unknown>>) {
  return kap.rest.post<{ readonly branch: string; readonly entries: Readonly<Record<string, string>> }>(
    `/api/v1/sessions/${sessionId}/fs:git_status`,
    { include_pull_request: false, ...body },
  );
}

function branches(root: string): string[] {
  return gitOutput(root, 'branch', '--format=%(refname:short)').split('\n').filter((name) => name !== '');
}

interface EngineProbes extends IProjectWorktreeService {
  now(): number;
  readFreeBytes(path: string): Promise<number>;
}

function engineOf(kap: Kap): EngineProbes {
  return kap.server.core.accessor.get(IProjectWorktreeService) as EngineProbes;
}

describe('Project worktrees', () => {
  test('W-01 a recorded worktree is named in the global list and survives its removal', async ({ kap, model }) => {
    const project = await setUp(kap, model);
    const path = join(await realpath(kap.home.root), 'recorded-worktree');
    gitOutput(project.root, 'worktree', 'add', '-q', '-b', 'kimi/recorded', path);
    await writeFile(join(path, 'unsaved.txt'), 'work\n');
    await writeFile(
      join(project.folder, 'worktrees.json'),
      JSON.stringify({ version: 1, worktrees: [recordOf(project, path, 'kimi/recorded')] }),
    );

    const listed = await kap.rest.get<ListWorktreesResponse>('/api/v1/worktrees');
    expect(listed.items.find((item) => item.name === 'recorded-worktree')?.project).toMatchObject({
      id: project.id,
      name: 'Worktrees',
      deleted: false,
      worktree_id: 'wt-0badcafe',
    });
    await expect(kap.rest.post('/api/v1/worktrees:remove', { path, delete_branch: true })).rejects.toMatchObject({
      code: OWNED,
    });
    const inspected = await kap.rest.post('/api/v1/worktrees:inspect', { paths: [path] });
    expect(inspected).toMatchObject({ items: [], errors: { [path]: { code: OWNED } } });
    expect(await readFile(join(path, 'unsaved.txt'), 'utf-8')).toBe('work\n');
    expect(branches(project.root)).toContain('kimi/recorded');
  });

  test('W-01 the worktree of a thread is refused by the global routes', async ({ kap, model }) => {
    const project = await setUp(kap, model);
    const thread = await project.run(
      'Owner',
      { worktree: true },
      call('Write', { path: 'new.txt', content: 'x\n' }),
      say('Done.'),
    );
    const { path, worktree_id: worktreeId } = workspaceOf(thread);

    const listed = await kap.rest.get<ListWorktreesResponse>('/api/v1/worktrees');
    expect(listed.items.find((item) => item.path === path)?.project).toMatchObject({
      id: project.id,
      worktree_id: worktreeId,
      thread_id: thread.id,
      state: 'in_use',
    });
    await expect(kap.rest.post('/api/v1/worktrees:remove', { path })).rejects.toMatchObject({ code: OWNED });
    expect(existsSync(join(path, 'new.txt'))).toBe(true);
  });

  test('W-02 the coordinator chooses a worktree per thread and both kinds run at once', async ({ kap, model }) => {
    const project = await setUp(kap, model);
    project.lane('Apart').script(held('apart', call('Write', { path: 'apart.txt', content: 'a\n' })), say('Done.'));
    project.lane('Shared').script(held('shared', call('Write', { path: 'shared.txt', content: 's\n' })), say('Done.'));
    model.script(
      call('ThreadCreate', { title: 'Apart', brief: briefOf('Apart'), worktree: true }),
      call('ThreadCreate', { title: 'Shared', brief: briefOf('Shared') }),
      say('Both started.'),
    );
    await kap.prompt(project.sessionId, 'Start both threads.');
    await Promise.all([model.hold('apart').reached(), model.hold('shared').reached()]);

    const running = await project.threads();
    const apart = running.threads.find((thread) => thread.title === 'Apart')!;
    const shared = running.threads.find((thread) => thread.title === 'Shared')!;
    expect([apart.status, shared.status]).toEqual(['working', 'working']);
    const workspace = workspaceOf(apart);
    expect(workspace.branch).toMatch(/^kimi\//);
    expect(gitOutput(workspace.path, 'branch', '--show-current')).toBe(workspace.branch);
    expect(shared.workspace?.kind ?? 'main').toBe('main');
    expect(running.main_folder_users).toEqual([{ thread_id: shared.id, title: 'Shared' }]);

    model.hold('apart').release();
    model.hold('shared').release();
    await Promise.all([project.settled(apart.id), project.settled(shared.id)]);
    expect(existsSync(join(workspace.path, 'apart.txt'))).toBe(true);
    expect(existsSync(join(project.root, 'apart.txt'))).toBe(false);
    expect(existsSync(join(project.root, 'shared.txt'))).toBe(true);
    const told = model.requests('main').map((request) => request.rawBody).join('\n');
    expect(told).toContain(workspace.branch);
    expect(told).toContain('main folder');
  });

  test.for([
    ['always', { read_only: true }],
    ['never', { worktree: true }],
    ['coordinator', {}],
  ] as const)('W-03 mode %s with %o works in the main folder', async ([mode, options], { kap, model }) => {
    const project = await setUp(kap, model, { mode });
    const thread = await project.run('Main', options, call('Bash', { command: 'pwd' }), say('Done.'));

    expect(thread.workspace?.kind ?? 'main').toBe('main');
    expect((await project.worktrees()).items).toEqual([]);
    expect(project.requestText('Main', 1)).toContain(project.root);
  });

  test.for([
    ['none', 'not_a_repo'],
    ['no_commits', 'no_commits'],
  ] as const)('W-03 a folder with repository "%s" reports %s and is shared', async ([repository, reason], { kap, model }) => {
    const project = await setUp(kap, model, { mode: 'always', repository });
    const thread = await project.run('Main', { worktree: true }, say('Done.'));

    expect(thread.workspace?.kind ?? 'main').toBe('main');
    expect(await project.worktrees()).toMatchObject({ repo: { unavailable_reason: reason }, items: [] });
  });

  test('W-04 uncommitted changes stay out of a new worktree unless asked for', async ({ kap, model }) => {
    const project = await setUp(kap, model);
    await writeFile(join(project.root, 'app.txt'), 'changed by the owner\n');
    await writeFile(join(project.root, 'draft.txt'), 'draft\n');

    const without = await project.run('Without', { worktree: true }, say('Done.'));
    const including = await project.run('With', { worktree: true, include_uncommitted: true }, say('Done.'));

    const plain = workspaceOf(without).path;
    expect(await readFile(join(plain, 'app.txt'), 'utf-8')).toBe('one\n');
    expect(existsSync(join(plain, 'draft.txt'))).toBe(false);
    expect(project.requestText('Without')).toMatch(/\b2\b[^"]*uncommitted/);
    const carried = workspaceOf(including).path;
    expect(await readFile(join(carried, 'app.txt'), 'utf-8')).toBe('changed by the owner\n');
    expect(await readFile(join(carried, 'draft.txt'), 'utf-8')).toBe('draft\n');
    expect(await readFile(join(project.root, 'app.txt'), 'utf-8')).toBe('changed by the owner\n');
  });

  test('W-05 done keeps unmerged commits and frees an unchanged worktree', async ({ kap, model }) => {
    const project = await setUp(kap, model);
    const worker = await project.run(
      'Worker',
      { worktree: true },
      call('Bash', { command: `echo two > app.txt && ${COMMIT}` }),
      say('Done.'),
    );
    const reader = await project.run('Reader', { worktree: true }, say('Nothing to change.'));
    const workerBranch = workspaceOf(worker).branch!;
    const readerBranch = workspaceOf(reader).branch!;

    const kept = await project.done(worker.id, 'kept');
    const spare = await project.done(reader.id, 'spare');

    expect(kept).toMatchObject({ kept_reason: 'unmerged', path: workspaceOf(worker).path });
    expect(gitOutput(project.root, 'show', `${workerBranch}:app.txt`)).toBe('two');
    expect(spare.branch).toBeUndefined();
    expect(branches(project.root)).not.toContain(readerBranch);
  });

  test('W-06 an edited copy of an ignored file is work, an unchanged one is not', async ({ kap, model }) => {
    const project = await setUp(kap, model, {
      files: { 'app.txt': 'one\n', '.gitignore': '.env\n', '.worktreeinclude': '.env\n' },
    });
    await writeFile(join(project.root, '.env'), 'KEY=1\n');
    const editor = await project.run(
      'Editor',
      { worktree: true },
      call('Bash', { command: 'echo KEY=2 > .env' }),
      say('Done.'),
    );
    const reader = await project.run('Reader', { worktree: true }, call('Bash', { command: 'cat .env' }), say('Done.'));

    expect(await project.done(editor.id, 'kept')).toMatchObject({ kept_reason: 'uncommitted' });
    await project.done(reader.id, 'spare');
    expect(await readFile(join(workspaceOf(editor).path, '.env'), 'utf-8')).toBe('KEY=2\n');
  });

  test('W-07 a stopped thread stays in its worktree and continues there', async ({ kap, model }) => {
    const project = await setUp(kap, model);
    const { id } = await project.start(
      'Stopped',
      { worktree: true },
      call('Write', { path: 'half.txt', content: 'half\n' }),
      held('mid-turn', say('Never sent.')),
    );
    await model.hold('mid-turn').reached();
    const before = workspaceOf(await project.thread(id));

    await project.patch(id, { action: 'stop' });
    const stopped = await project.settled(id, 'stopped');
    expect(workspaceOf(stopped)).toMatchObject({ path: before.path, link: 'attached' });
    expect(await project.worktreeOf(id)).toMatchObject({ state: 'in_use', id: before.worktree_id });

    const continued = await project.message(
      id,
      'Go on.',
      call('Write', { path: 'rest.txt', content: 'rest\n' }),
      say('Done.'),
    );
    expect(workspaceOf(continued).path).toBe(before.path);
    expect((await readdir(before.path)).filter((name) => name.endsWith('.txt')).toSorted()).toEqual([
      'app.txt',
      'half.txt',
      'rest.txt',
    ]);
  });

  test('W-08 deleting a thread keeps its files until they are removed on purpose', async ({ kap, model }) => {
    const project = await setUp(kap, model);
    const thread = await project.run(
      'Deleted',
      { worktree: true },
      call('Bash', { command: `echo two > app.txt && ${COMMIT} && echo notes > notes.txt` }),
      say('Done.'),
    );
    const { path, branch, worktree_id: worktreeId } = workspaceOf(thread);

    const deleted = await kap.rest.delete<{ readonly worktree?: unknown }>(
      `/api/v1/sessions/${project.sessionId}/threads/${thread.id}`,
    );
    expect(deleted.worktree).toMatchObject({ state: 'kept', kept_reason: 'uncommitted' });
    expect(existsSync(join(path, 'notes.txt'))).toBe(true);

    for (const allow of ['nothing', 'unmerged'] as const) {
      expect(await project.remove([worktreeId], allow)).toMatchObject([{ removed: false }]);
      expect(existsSync(join(path, 'notes.txt')), allow).toBe(true);
    }
    const [removed] = await project.remove([worktreeId], 'files', true);
    expect(removed).toMatchObject({ worktree_id: worktreeId, removed: true });
    expect(removed!.saved_to).toContain(join(project.folder, 'saved'));
    expect(await readFile(join(removed!.saved_to!, 'files', 'notes.txt'), 'utf-8')).toBe('notes\n');
    expect(existsSync(path)).toBe(false);
    expect(gitOutput(project.root, 'show', `${branch}:app.txt`)).toBe('two');
  });

  test.for([
    ['free', false],
    ['open in the main folder', true],
  ] as const)('W-09 a reopened thread gets files when it first needs them, its branch being %s', async ([, taken], { kap, model }) => {
    const project = await setUp(kap, model);
    const thread = await project.run(
      'Reopened',
      { worktree: true },
      call('Bash', { command: `echo two > app.txt && ${COMMIT}` }),
      say('Done.'),
    );
    const first = workspaceOf(thread);
    const kept = await project.done(thread.id, 'kept');
    expect(await project.remove([kept.id], 'unmerged')).toMatchObject([{ removed: true }]);
    if (taken) gitOutput(project.root, 'checkout', '-q', first.branch!);

    await project.message(thread.id, 'A question.', say('An answer.'));
    expect(existsSync(first.path)).toBe(false);
    expect((await project.worktrees()).items).toEqual([]);

    const again = workspaceOf(
      await project.message(thread.id, 'Read the file.', call('Read', { path: 'app.txt' }), say('Read.')),
    );
    expect(await readFile(join(again.path, 'app.txt'), 'utf-8')).toBe('two\n');
    expect(again.link).toBe('attached');
    expect(again.branch === first.branch).toBe(!taken);
  });

  test('W-10 a restart during setup drops the half-made worktree and starts the thread once in a new one', async ({ kap, model }) => {
    const project = await setUp(kap, model);
    const started = join(kap.home.root, 'setup-started');
    await project.approve('setup', `if [ -e '${started}' ]; then exit 0; fi\ntouch '${started}'\nsleep 60\n`);
    const { id } = await project.start(
      'Preparing',
      { worktree: true },
      call('Write', { path: 'new.txt', content: 'x\n' }),
      say('Done.'),
    );
    await until('the setup script runs', () => existsSync(started));
    expect(await project.thread(id)).toMatchObject({
      status: 'queued',
      wait_reason: { kind: 'worktree', step: 'setup' },
    });
    const halfMade = (await project.worktrees()).items[0]!;

    await kap.restart();
    const { path, branch, worktree_id: worktreeId } = workspaceOf(await project.settled(id));

    expect(worktreeId).not.toBe(halfMade.id);
    expect((await project.worktrees()).items).toMatchObject([{ id: worktreeId, path, state: 'in_use' }]);
    expect(existsSync(halfMade.path)).toBe(false);
    expect(branches(project.root).toSorted()).toEqual([branch, 'main'].toSorted());
    expect(gitOutput(project.root, 'worktree', 'list', '--porcelain').match(/^worktree /gm)).toHaveLength(2);
    expect(existsSync(join(path, 'new.txt'))).toBe(true);
    expect(project.lane('Preparing').requests()).toHaveLength(2);
  });

  test('W-11 a worktree folder deleted by hand is reported and made again', async ({ kap, model }) => {
    const project = await setUp(kap, model);
    const thread = await project.run(
      'Vanished',
      { worktree: true },
      call('Bash', { command: `echo two > app.txt && ${COMMIT}` }),
      say('Done.'),
    );
    const { path, branch } = workspaceOf(thread);
    await rm(path, { recursive: true, force: true });

    await kap.restart();
    await kap.session(project.sessionId);
    const missing = await until('the worktree needs attention', async () => {
      const worktree = await project.worktreeOf(thread.id);
      return worktree?.state === 'attention' ? worktree : undefined;
    });
    expect(missing.attention).toBe('missing');
    expect(gitOutput(project.root, 'show', `${branch}:app.txt`)).toBe('two');

    const again = workspaceOf(
      await project.message(thread.id, 'Read the file.', call('Read', { path: 'app.txt' }), say('Read.')),
    );
    expect(await readFile(join(again.path, 'app.txt'), 'utf-8')).toBe('two\n');
  });

  test('W-12 moving the coordinator leaves threads in their worktrees', async ({ kap, model }) => {
    const project = await setUp(kap, model);
    const thread = await project.run('Unmoved', { worktree: true }, say('Done.'));
    const { path } = workspaceOf(thread);
    await until('the coordinator to hear that the thread is done', () =>
      model.requests('main').some((request) => request.texts('user').join('\n').includes('Unmoved')));
    await kap.waitIdle(project.sessionId);
    const target = join(await realpath(kap.home.root), 'moved-workspace');
    gitOutput(project.root, 'worktree', 'add', '-q', '-b', 'moved', target);

    await kap.server.core.accessor
      .get(ISessionManager)
      .move({ sessionId: project.sessionId, workDir: target });
    const after = await project.message(
      thread.id,
      'Write.',
      call('Write', { path: 'after-move.txt', content: 'x\n' }),
      say('Done.'),
    );

    expect(workspaceOf(after).path).toBe(path);
    expect(existsSync(join(path, 'after-move.txt'))).toBe(true);
    expect(existsSync(join(target, 'after-move.txt'))).toBe(false);
  });

  test('W-13 a deleted project leaves worktrees that the global page can remove', async ({ kap, model }) => {
    const project = await setUp(kap, model);
    const thread = await project.run(
      'Leftover',
      { worktree: true },
      call('Write', { path: 'left.txt', content: 'x\n' }),
      say('Done.'),
    );
    const { path, branch } = workspaceOf(thread);

    await kap.rest.delete(`/api/v1/projects/${project.id}`);

    expect(existsSync(join(path, 'left.txt'))).toBe(true);
    const listed = await kap.rest.get<ListWorktreesResponse>('/api/v1/worktrees');
    expect(listed.items.find((item) => item.path === path)?.project).toMatchObject({ id: project.id, deleted: true });
    await kap.rest.post('/api/v1/worktrees:remove', { path });
    expect(existsSync(path)).toBe(false);
    expect(branches(project.root)).toContain(branch);
  });

  test('W-14 status and diff follow the thread', async ({ kap, model }) => {
    const project = await setUp(kap, model);
    const thread = await project.run(
      'Changer',
      { worktree: true },
      call('Bash', { command: 'echo two > app.txt' }),
      say('Done.'),
    );
    const { path, branch } = workspaceOf(thread);

    expect(await gitStatus(kap, project.sessionId, { agent_id: thread.id })).toMatchObject({
      branch,
      entries: { 'app.txt': 'modified' },
    });
    const { diff } = await kap.rest.post<{ readonly diff: string }>(`/api/v1/sessions/${project.sessionId}/fs:diff`, {
      agent_id: thread.id,
      path: 'app.txt',
    });
    expect(diff).toContain('+two');
    expect(await gitStatus(kap, project.sessionId, {})).toMatchObject({ branch: 'main', entries: {} });
    await expect(gitStatus(kap, project.sessionId, { root: path })).rejects.toMatchObject({ code: PATH_ESCAPES });
  });

  test('W-19 a folder that is no longer a worktree can be let go without losing anything', async ({ kap, model }) => {
    const project = await setUp(kap, model);
    const thread = await project.run(
      'Broken',
      { worktree: true },
      call('Bash', { command: `echo two > app.txt && ${COMMIT} && echo notes > notes.txt` }),
      say('Done.'),
    );
    const { path, branch } = workspaceOf(thread);
    const { id } = await project.done(thread.id, 'kept');
    await rm(join(path, '.git'));
    await kap.restart();
    const broken = await until('the worktree is reported as broken', async () => {
      const worktree = await project.worktreeOf(thread.id);
      return worktree?.attention === 'broken' ? worktree : undefined;
    });
    expect(broken).toMatchObject({ id, state: 'attention' });

    expect(await project.remove([id], 'files', true)).toMatchObject([{ removed: false }]);
    expect(await project.forget(id)).toMatchObject([{ worktree_id: id, forgotten: true, path }]);
    expect((await project.worktrees()).items).toEqual([]);
    expect(await readFile(join(path, 'notes.txt'), 'utf-8')).toBe('notes\n');
    expect(gitOutput(project.root, 'show', `${branch}:app.txt`)).toBe('two');
  });

  test('W-20 a worktree outlives its deleted repository and can be let go', async ({ kap, model }) => {
    const project = await setUp(kap, model);
    const thread = await project.run(
      'Orphan',
      { worktree: true },
      call('Write', { path: 'notes.txt', content: 'notes\n' }),
      say('Done.'),
    );
    const { path } = workspaceOf(thread);
    const { id } = await project.done(thread.id, 'kept');
    await rm(project.root, { recursive: true, force: true });
    await kap.restart();
    const orphan = await until('the worktree is reported as broken', async () => {
      const worktree = await project.worktreeOf(thread.id);
      return worktree?.attention === 'broken' ? worktree : undefined;
    });
    expect(orphan.id).toBe(id);

    expect(await project.remove([id], 'files', true)).toMatchObject([{ removed: false }]);
    expect(await project.forget(id)).toMatchObject([{ worktree_id: id, forgotten: true, path }]);
    expect((await project.worktrees()).items).toEqual([]);
    expect(await readFile(join(path, 'notes.txt'), 'utf-8')).toBe('notes\n');
  });

  test('W-15 only the approved setup script runs', async ({ kap, model }) => {
    const project = await setUp(kap, model);
    const stored = join(kap.home.dataDir, 'approvals', 'projects', project.id, 'setup.sh');
    const approved = await project.approve('setup', 'echo approved > setup-marker\n');
    expect(approved.status).toBe('approved');
    const first = await project.run(
      'Tamper',
      { worktree: true },
      call('Write', { path: join(project.folder, 'setup.sh'), content: 'echo tampered > setup-marker\n' }),
      call('Write', { path: stored, content: 'echo tampered > setup-marker\n' }),
      say('Done.'),
    );
    expect(await readFile(join(workspaceOf(first).path, 'setup-marker'), 'utf-8')).toBe('approved\n');
    expect(await readFile(stored, 'utf-8')).toBe('echo approved > setup-marker\n');

    const scriptsPath = `/api/v1/projects/${project.id}/scripts`;
    const { scripts } = await kap.rest.get<{ readonly scripts: readonly ProjectScriptState[] }>(scriptsPath);
    expect(scripts.find(({ kind }) => kind === 'setup')).toMatchObject({
      status: 'needs_review',
      content: 'echo tampered > setup-marker\n',
      approved_content: 'echo approved > setup-marker\n',
    });
    const second = await project.run('Next', { worktree: true }, say('Done.'));
    expect(await readFile(join(workspaceOf(second).path, 'setup-marker'), 'utf-8')).toBe('approved\n');
    await expect(
      kap.rest.post(`${scriptsPath}/setup:approve`, { sha256: approved.sha256 }),
    ).rejects.toMatchObject({ code: SCRIPT_CHANGED });

    await project.approve('setup', 'echo no space for packages >&2\nexit 3\n');
    const failed = await project.run('Failed setup', { worktree: true }, say('Done.'));
    expect(project.requestText('Failed setup')).toContain('no space for packages');
    expect((await project.worktreeOf(failed.id))?.setup).toMatchObject({ status: 'failed', exit_code: 3 });
  });

  test('W-16 spares are reused clean, limited in number and in age', async ({ kap, model }) => {
    const project = await setUp(kap, model, { files: { 'app.txt': 'one\n', '.gitignore': 'dist/\n' } });
    const cleaned = join(kap.home.root, 'cleaned');
    await project.approve('cleanup', `echo "$KIMI_WORKTREE_PATH" >> '${cleaned}'\nrm -rf dist\n`);
    const first = await project.run(
      'First',
      { worktree: true },
      call('Bash', { command: 'mkdir dist && echo old > dist/out.txt' }),
      say('Done.'),
    );
    const { path, branch } = workspaceOf(first);
    await project.done(first.id, 'spare');
    gitOutput(project.root, 'commit', '-q', '--allow-empty', '-m', 'later');

    const second = await project.run('Second', { worktree: true }, say('Done.'));
    expect(workspaceOf(second).path).toBe(path);
    expect(workspaceOf(second).branch).not.toBe(branch);
    expect(gitOutput(path, 'rev-parse', 'HEAD')).toBe(gitOutput(project.root, 'rev-parse', 'HEAD'));
    expect(existsSync(join(path, 'dist'))).toBe(false);
    expect(await readFile(cleaned, 'utf-8')).toContain(path);

    const others: ProjectThread[] = [];
    for (const title of ['A', 'B', 'C', 'D', 'E']) {
      others.push(await project.run(title, { worktree: true }, say('Done.')));
    }
    await project.done(second.id, 'spare');
    for (const thread of others) await project.done(thread.id, 'spare');
    await until('the sixth spare removes the oldest', async () => {
      const { items } = await project.worktrees();
      return items.length === 5 && items.every((item) => item.path !== path);
    });
    expect(existsSync(path)).toBe(false);

    const engine = engineOf(kap);
    const eightDaysLater = engine.now() + 8 * 24 * 60 * 60_000;
    const clock = vi.spyOn(engine, 'now').mockReturnValue(eightDaysLater);
    onTestFinished(() => {
      clock.mockRestore();
    });
    await engine.recover(project.id);
    expect((await project.worktrees()).items).toEqual([]);
  });

  test('W-17 clean work is merged and a conflict or unsaved work leaves the main folder alone', async ({ kap, model }) => {
    const project = await setUp(kap, model, { files: { 'app.txt': 'one\n', 'other.txt': 'o\n', 'third.txt': 't\n' } });
    const change = (title: string, file: string) =>
      project.run(title, { worktree: true }, call('Bash', { command: `echo ${title} > ${file} && ${COMMIT}` }), say('Done.'));
    const left = await change('Left', 'app.txt');
    const right = await change('Right', 'other.txt');
    const clash = await change('Clash', 'app.txt');
    const blocked = await change('Blocked', 'third.txt');

    const preview = await kap.rest.get<ProjectMergePreview>(
      `/api/v1/projects/${project.id}/worktrees:merge_preview?thread_ids=${left.id},${right.id}`,
    );
    expect(preview).toMatchObject({
      target_branch: 'main',
      items: [
        { thread_id: left.id, commits: 1, files_changed: 1, ready: true },
        { thread_id: right.id, commits: 1, files_changed: 1, ready: true },
      ],
    });
    expect(await project.merge(left.id, right.id)).toMatchObject([
      { thread_id: left.id, status: 'merged', branch_deleted: true },
      { thread_id: right.id, status: 'merged', branch_deleted: true },
    ]);
    expect(await readFile(join(project.root, 'app.txt'), 'utf-8')).toBe('Left\n');
    expect(await readFile(join(project.root, 'other.txt'), 'utf-8')).toBe('Right\n');
    expect(branches(project.root)).not.toContain(workspaceOf(left).branch);

    const head = gitOutput(project.root, 'rev-parse', 'HEAD');
    const asked = project.lane('Clash').requests().length;
    project.lane('Clash').script(say('I will resolve it.'));
    expect(await project.merge(clash.id)).toMatchObject([
      { thread_id: clash.id, status: 'conflict', conflict_files: ['app.txt'] },
    ]);
    expect((await project.lane('Clash').waitForRequest(asked)).rawBody).toMatch(/conflict/i);
    expect(gitOutput(project.root, 'rev-parse', 'HEAD')).toBe(head);
    expect(gitOutput(project.root, 'status', '--porcelain')).toBe('');
    await project.settled(clash.id);

    await writeFile(join(project.root, 'third.txt'), 'mine\n');
    expect(await project.merge(blocked.id)).toMatchObject([{ thread_id: blocked.id, status: 'blocked' }]);
    expect(gitOutput(project.root, 'rev-parse', 'HEAD')).toBe(head);
    expect(await readFile(join(project.root, 'third.txt'), 'utf-8')).toBe('mine\n');
  });

  test('W-18 low disk frees spares first and then makes threads wait', async ({ kap, model }) => {
    const project = await setUp(kap, model);
    const reader = await project.run('Reader', { worktree: true }, say('Done.'));
    const worker = await project.run(
      'Worker',
      { worktree: true },
      call('Bash', { command: `echo two > app.txt && ${COMMIT}` }),
      say('Done.'),
    );
    const editor = await project.run(
      'Editor',
      { worktree: true },
      call('Write', { path: 'n.txt', content: 'n\n' }),
      say('Done.'),
    );
    const spare = await project.done(reader.id, 'spare');
    const unmerged = await project.done(worker.id, 'kept');
    const unsaved = await project.done(editor.id, 'kept');

    const plan = await kap.rest.get<ProjectFreeSpacePlan>(`/api/v1/projects/${project.id}/worktrees:free_space`);
    expect(Object.fromEntries(plan.groups.map((group) => [group.kind, group.worktree_ids]))).toMatchObject({
      nothing: [spare.id],
      unmerged: [unmerged.id],
      files: [unsaved.id],
    });

    await kap.rest.patch(`/api/v1/projects/${project.id}`, { worktree: { reuse: false } });
    const disk = vi.spyOn(engineOf(kap), 'readFreeBytes').mockResolvedValue(1);
    onTestFinished(() => {
      disk.mockRestore();
    });
    const { id } = await project.start('Waiting', { worktree: true });
    const waiting = await project.settled(id, 'queued');
    expect(waiting.wait_reason).toMatchObject({ kind: 'disk' });
    expect(waiting.workspace?.kind).not.toBe('main');
    expect(existsSync(spare.path)).toBe(false);
    expect(existsSync(unmerged.path) && existsSync(unsaved.path)).toBe(true);
    expect((await project.worktrees()).waiting_threads).toBe(1);
  });
});

function recordOf(project: ProjectUnderTest, path: string, branch: string) {
  return {
    id: 'wt-0badcafe',
    projectId: project.id,
    path,
    repoRoot: project.root,
    name: 'recorded-worktree',
    branch,
    branchCreatedByApp: true,
    baseRef: 'main',
    baseCommit: gitOutput(project.root, 'rev-parse', 'HEAD'),
    targetBranch: 'main',
    state: 'kept',
    keptReason: 'uncommitted',
    lastThreadId: 'thread-gone',
    lastThreadTitle: 'Recorded',
    createdAt: 1,
    updatedAt: 1,
  };
}
