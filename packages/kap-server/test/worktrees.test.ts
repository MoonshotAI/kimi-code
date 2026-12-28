import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  EXTRA_SKILL_DIRS_SECTION,
  IConfigService,
  IAgentEnvironmentBindingService,
  IProjectService,
  IAgentEnvironmentService,
  IAgentLoopService,
  IProjectTrust,
  ISessionIndex,
  ISessionManager,
  IWorktreeService,
  closeSessionById,
  getLiveSessionById,
  patchSessionMetadata,
} from '@moonshot-ai/agent-core-v2';
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import { gitOutput, slashPathOf, startHangingGitRemote, type HangingGitRemote } from '@moonshot-ai/testkit/fixtures';
import { REMOTE_CONTROL_ACCESS_HEADER } from '@moonshot-ai/remote-control';

import { ErrorCode } from '../src/protocol/error-codes';
import type { Session } from '../src/protocol/session';
import {
  SessionWorktreeService,
  type SessionWorktreeServiceOptions,
} from '../src/services/worktrees/sessionWorktreeService';
import { writeStoredWorktree } from '../src/services/worktrees/sessionWorktreeState';
import { WorktreeCreation } from '../src/services/worktrees/worktreeSetup';
import { authedFetch } from './helpers/auth';
import {
  eventually,
  failMetadataWriteOnce,
  useWorktreeServer,
  withResolvers,
  type Envelope,
} from './helpers/worktreeServer';

describe('server-v2 session worktrees', () => {
  const fixture = useWorktreeServer('worktrees');
  let hangingRemote: HangingGitRemote;

  beforeAll(async () => {
    hangingRemote = await startHangingGitRemote();
  });

  afterAll(() => hangingRemote.close());

  const {
    post,
    get,
    addRemote,
    commitOnRemote,
    createWorkspace,
    project,
    createWorktreeSession,
    settled,
    settledWorktree,
    untilStep,
    duringWorktreeSwitch,
    branchOf,
    stored,
    sessionEvents,
    mainAgent,
    worktreeDirectories,
    expectNothingLeft,
  } = fixture;

  function agentState(id: string) {
    const { accessor } = mainAgent(id);
    return {
      cwd: accessor.get(IAgentEnvironmentBindingService).current.cwd,
      workDir: accessor.get(IAgentEnvironmentService).workspaceRoots().workDir,
      prompt: accessor.get(IAgentLoopService).getSystemPrompt(),
    };
  }

  it('creates a worktree from a local branch and moves the session into it', async () => {
    const { root, workspaceId } = await project('local-create');
    await post(`/workspaces/${workspaceId}/trust`);
    const events = await sessionEvents();

    const created = await createWorktreeSession(workspaceId, { source_branch: 'main' });
    const promptBefore = agentState(created.id).prompt;

    expect(created.cwd).toBe(slashPathOf(root));
    expect(created.metadata).toBeUndefined();
    expect(created.worktree).toMatchObject({
      setup: {
        status: 'running',
        purpose: 'create',
        request: { source_branch: 'main' },
        commands_ran: 0,
      },
    });
    expect(created.worktree?.path).toBeUndefined();
    expect(created.worktree?.setup.steps.map((step) => step.kind)).toEqual(['create']);

    const ready = await settled(created.id);
    const worktree = ready.worktree!;
    expect(worktree.setup.status).toBe('ready');
    expect(worktree.setup.commands_ran).toBe(1);
    expect(worktree.setup.ended_at).toBeDefined();
    expect(worktree.branch).toMatch(/^kimi\/\d{4}-[0-9a-f]{4}$/);
    const worktreeService = fixture.server.core.accessor.get(IWorktreeService);
    expect(worktree.path).toBe(join(worktreeService.worktreesDir(root), worktree.branch!.slice('kimi/'.length)));
    expect(worktree.base).toEqual({ ref: 'main', remote: false, commit: gitOutput(root, 'rev-parse', 'main') });
    expect(worktree.included_local_changes).toBe(false);
    expect(worktree.missing).toBeUndefined();
    expect(worktree.setup.steps).toEqual([
      {
        kind: 'create',
        state: 'done',
        ref: 'main',
        command: `git worktree add --no-track -b ${worktree.branch} '${worktree.path}' refs/heads/main`,
      },
    ]);
    expect(ready.cwd).toBe(slashPathOf(worktree.path!));
    expect(ready.workspace_id).toBe(workspaceId);
    expect(gitOutput(worktree.path!, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe(worktree.branch);

    expect(await branchOf(created.id)).toBe(worktree.branch);
    const agent = agentState(created.id);
    expect(agent).toMatchObject({ cwd: slashPathOf(worktree.path!), workDir: slashPathOf(worktree.path!), prompt: promptBefore });
    const live = getLiveSessionById(fixture.server.core.accessor, created.id)!;
    expect(live.accessor.get(IProjectTrust).isTrusted()).toBe(true);

    await expect.poll(() => events.at(-1)?.session.worktree?.setup.status).toBe('ready');
    const mine = events.filter((event) => event.session.id === created.id);
    expect(mine[0]).toMatchObject({ change: 'created', session: { worktree: { setup: { status: 'running' } } } });
    expect(mine.slice(1).every((event) => event.change === 'updated')).toBe(true);
    expect(mine.at(-1)?.session.cwd).toBe(slashPathOf(worktree.path!));

    const listed = await get<{ items: Session[] }>(`/sessions?workspace_id=${workspaceId}`);
    expect(listed.data.items.find((item) => item.id === created.id)?.worktree?.path).toBe(worktree.path);
    expect((await worktreeService.list(root)).worktrees.find((entry) => entry.path === slashPathOf(worktree.path!))).toMatchObject({
      branch: worktree.branch,
      managed: true,
      missing: false,
    });
  });

  it('records the request client kind on the implicit project created for a worktree session', async () => {
    const root = await fixture.createRepo('implicit-client-kind');
    const res = await authedFetch(fixture.server, `http://127.0.0.1:${fixture.server.port}`, '/api/v1/sessions', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-kimi-caller-client-kind': 'desktop',
        [REMOTE_CONTROL_ACCESS_HEADER]: 'rc',
      },
      body: JSON.stringify({ workspace_root: root, worktree: { source_branch: 'main' } }),
    });
    const created = (await res.json()) as Envelope<Session>;
    expect(created.code).toBe(0);
    await settled(created.data.id);

    expect(await fixture.server.core.accessor.get(IProjectService).get(created.data.workspace_id)).toMatchObject({
      clientKind: 'desktop/rc',
      visibility: ['desktop', 'cli'],
    });
  });

  it('copies the ignored files listed in .worktreeinclude into the new worktree', async () => {
    const { root, workspaceId } = await project('include-files');
    await writeFile(join(root, '.gitignore'), '.env\nbuild/\n');
    await writeFile(join(root, '.worktreeinclude'), '.env\n');
    gitOutput(root, 'add', '.');
    gitOutput(root, 'commit', '-q', '-m', 'ignore local files');
    await writeFile(join(root, '.env'), 'TOKEN=local\n');
    await mkdir(join(root, 'build'));
    await writeFile(join(root, 'build', 'out.js'), 'built\n');

    const created = await createWorktreeSession(workspaceId);
    expect(created.worktree?.setup.steps.map((step) => step.kind)).toEqual(['create', 'include']);
    const ready = await settled(created.id);
    const path = ready.worktree!.path!;

    expect(ready.worktree!.setup.status).toBe('ready');
    expect(ready.worktree!.setup.steps.at(-1)).toEqual({ kind: 'include', state: 'done' });
    expect(await readFile(join(path, '.env'), 'utf-8')).toBe('TOKEN=local\n');
    expect(existsSync(join(path, 'build'))).toBe(false);
  });

  it('starts from the freshly fetched remote branch without moving the local branch', async () => {
    const { root, workspaceId } = await project('remote-create');
    const bare = addRemote(root);
    const localTip = gitOutput(root, 'rev-parse', 'main');
    const remoteTip = await commitOnRemote(bare, 'remote.txt', 'from remote\n');

    const created = await createWorktreeSession(workspaceId, { use_remote: true });
    expect(created.worktree?.setup.steps).toMatchObject([
      {
        kind: 'fetch',
        state: 'pending',
        ref: 'origin/main',
        command: 'git fetch --no-tags origin +refs/heads/main:refs/remotes/origin/main',
      },
      { kind: 'create', state: 'pending', ref: 'origin/main' },
    ]);

    const ready = await settled(created.id);
    expect(ready.worktree?.setup).toMatchObject({ status: 'ready', commands_ran: 2 });
    expect(ready.worktree?.base).toEqual({ ref: 'origin/main', remote: true, commit: remoteTip });
    expect(gitOutput(ready.worktree!.path!, 'rev-parse', 'HEAD')).toBe(remoteTip);
    expect(existsSync(join(ready.worktree!.path!, 'remote.txt'))).toBe(true);
    expect(gitOutput(root, 'rev-parse', 'main')).toBe(localTip);
    expect(
      gitOutput(root, 'for-each-ref', '--format=%(upstream)', `refs/heads/${ready.worktree!.branch}`),
    ).toBe('');
  });

  it('creates nothing when the fetch fails, then retries from the local branch', async () => {
    const { root, workspaceId } = await project('fetch-failure');
    const bare = addRemote(root);
    await rm(bare, { recursive: true, force: true });
    const before = await worktreeDirectories();

    const created = await createWorktreeSession(workspaceId, { use_remote: true });
    const failed = await settled(created.id);

    expect(failed.worktree?.setup).toMatchObject({
      status: 'failed',
      stopped_step: 'fetch',
      failure: { kind: 'fetch_failed', remote_ref: 'origin/main' },
    });
    expect(failed.worktree?.setup.steps[0]).toMatchObject({ kind: 'fetch', state: 'failed' });
    expect(failed.worktree?.setup.steps[0]?.output).toMatch(/fatal|not appear to be a git repository/);
    expect(failed.worktree?.setup.steps[1]).toMatchObject({ kind: 'create', state: 'pending' });
    expect(failed.worktree?.path).toBeUndefined();
    expect(failed.cwd).toBe(slashPathOf(root));
    await expectNothingLeft(root, before);

    const retried = await post<Session>(`/sessions/${created.id}/worktree:retry`, { use_remote: false });
    expect(retried.code).toBe(0);
    expect(retried.data.worktree?.setup).toMatchObject({
      status: 'running',
      request: { source_branch: 'main', use_remote: false },
    });
    expect(retried.data.worktree?.setup.failure).toBeUndefined();
    expect(retried.data.worktree?.setup.steps.map((step) => step.kind)).toEqual(['create']);
    const ready = await settled(created.id);
    expect(ready.worktree?.setup.status).toBe('ready');
    expect(ready.worktree?.base).toMatchObject({ ref: 'main', remote: false });
    expect(ready.cwd).toBe(slashPathOf(ready.worktree!.path!));
  });

  it('treats a branch that vanished from the remote as having no remote', async () => {
    const { root, workspaceId } = await project('stale-remote');
    const bare = addRemote(root);
    gitOutput(root, 'checkout', '-q', '-b', 'feature');
    gitOutput(root, 'push', '-q', '-u', 'origin', 'feature');
    gitOutput(root, 'checkout', '-q', 'main');
    gitOutput(bare, 'branch', '-D', 'feature');

    const created = await createWorktreeSession(workspaceId, { source_branch: 'feature', use_remote: true });
    expect(created.worktree?.setup.steps[0]).toMatchObject({ kind: 'fetch', ref: 'origin/feature' });
    const ready = await settled(created.id);

    expect(ready.worktree?.setup.status).toBe('ready');
    expect(ready.worktree?.setup.steps).toMatchObject([
      { kind: 'fetch', state: 'skipped' },
      { kind: 'create', state: 'done', ref: 'feature' },
    ]);
    expect(ready.worktree?.setup.steps[1]?.command).toMatch(/ refs\/heads\/feature$/);
    expect(ready.worktree?.base).toMatchObject({ ref: 'feature', remote: false });
  });

  it('carries uncommitted work into the worktree unstaged and leaves the main directory untouched', async () => {
    const { root, workspaceId } = await project('local-changes');
    await writeFile(join(root, 'README.md'), 'hello\nedited\n');
    await writeFile(join(root, 'staged.txt'), 'staged\n');
    gitOutput(root, 'add', 'staged.txt');
    await rm(join(root, 'notes.txt'));
    await writeFile(join(root, 'untracked.txt'), 'new\n');
    await writeFile(join(root, '.gitignore'), 'ignored.log\n');
    await writeFile(join(root, 'ignored.log'), 'noise\n');
    const statusBefore = gitOutput(root, 'status', '--porcelain');
    const indexBefore = await readFile(join(root, '.git', 'index'));

    const created = await createWorktreeSession(workspaceId, { include_local_changes: true });
    expect(created.worktree?.setup.steps.map((step) => step.kind)).toEqual(['create', 'changes']);
    const ready = await settled(created.id);

    expect(ready.worktree?.setup).toMatchObject({ status: 'ready', commands_ran: 2 });
    expect(ready.worktree?.included_local_changes).toBe(true);
    expect(ready.worktree?.setup.steps[1]).toMatchObject({ kind: 'changes', state: 'done' });
    expect(ready.worktree?.setup.steps[1]?.command).toMatch(/^git cherry-pick --no-commit [0-9a-f]{10}$/);
    const path = ready.worktree!.path!;
    expect(gitOutput(path, 'status', '--porcelain').split('\n').toSorted()).toEqual([
      ' D notes.txt',
      ' M README.md',
      '?? .gitignore',
      '?? staged.txt',
      '?? untracked.txt',
    ]);
    expect(await readFile(join(path, 'README.md'), 'utf-8')).toBe('hello\nedited\n');
    expect(existsSync(join(path, 'ignored.log'))).toBe(false);
    expect(gitOutput(path, 'diff', '--cached', '--name-only')).toBe('');
    expect(gitOutput(root, 'status', '--porcelain')).toBe(statusBefore);
    expect((await readFile(join(root, '.git', 'index'))).equals(indexBefore)).toBe(true);
  });

  it('skips the changes step when the main directory is clean', async () => {
    const { workspaceId } = await project('clean-changes');

    const created = await createWorktreeSession(workspaceId, { include_local_changes: true });

    expect(created.worktree?.setup.steps.map((step) => step.kind)).toEqual(['create']);
    expect((await settled(created.id)).worktree?.included_local_changes).toBe(false);
  });

  it('reports conflicting files and leaves nothing behind when local changes do not apply', async () => {
    const { root, workspaceId } = await project('conflict');
    const bare = addRemote(root);
    await commitOnRemote(bare, 'notes.txt', 'remote rewrite\n');
    await writeFile(join(root, 'notes.txt'), 'local rewrite\n');
    const before = await worktreeDirectories();

    const created = await createWorktreeSession(workspaceId, {
      use_remote: true,
      include_local_changes: true,
    });
    const failed = await settled(created.id);

    expect(failed.worktree?.setup).toMatchObject({
      status: 'failed',
      stopped_step: 'changes',
      failure: { kind: 'conflict', conflict_files: ['notes.txt'], remote_ref: 'origin/main' },
    });
    expect(failed.worktree?.setup.steps.map((step) => step.state)).toEqual(['done', 'done', 'failed']);
    expect(failed.worktree?.path).toBeUndefined();
    expect(failed.cwd).toBe(slashPathOf(root));
    expect(await readFile(join(root, 'notes.txt'), 'utf-8')).toBe('local rewrite\n');
    await expectNothingLeft(root, before);

    const local = await post<Session>(`/sessions/${created.id}/worktree:use_local`);
    expect(local.data.worktree).toMatchObject({ setup: { status: 'local' } });
    expect(local.data.worktree?.path).toBeUndefined();
    expect(local.data.cwd).toBe(slashPathOf(root));
    const again = await post<Session>(`/sessions/${created.id}/worktree:retry`);
    expect(again.code).toBe(ErrorCode.WORKTREE_STATE_INVALID);
  });

  it('fails the changes step instead of skipping it when git cannot read the local changes', async () => {
    const { root, workspaceId } = await project('unreadable-changes');
    await writeFile(join(root, '.gitattributes'), 'notes.txt filter=broken\n');
    gitOutput(root, 'add', '.');
    gitOutput(root, 'commit', '-q', '-m', 'route notes through a filter');
    gitOutput(root, 'config', 'filter.broken.clean', 'false');
    gitOutput(root, 'config', 'filter.broken.smudge', 'cat');
    gitOutput(root, 'config', 'filter.broken.required', 'true');
    await writeFile(join(root, 'notes.txt'), 'local rewrite\n');
    const before = await worktreeDirectories();

    const created = await createWorktreeSession(workspaceId, { include_local_changes: true });
    const failed = await settled(created.id);

    expect(failed.worktree?.setup).toMatchObject({ status: 'failed', stopped_step: 'changes' });
    expect(failed.worktree?.path).toBeUndefined();
    expect(failed.cwd).toBe(slashPathOf(root));
    await expectNothingLeft(root, before);
  });

  async function holdUntilReleased(directory: string, files: { readonly started: string; readonly release: string }): Promise<string> {
    const program = join(directory, 'hold.cjs');
    await writeFile(
      program,
      `const { existsSync, writeFileSync } = require('node:fs');
writeFileSync(${JSON.stringify(files.started)}, '');
setInterval(() => { if (existsSync(${JSON.stringify(files.release)})) process.exit(); }, 50);\n`,
    );
    return `'${slashPathOf(process.execPath)}' '${slashPathOf(program)}'`;
  }

  it('cancels a setup whose git hook left a program running in the background', async () => {
    const { root, workspaceId } = await project('cancel-leftover');
    const hooks = join(fixture.scratch, 'cancel-leftover-hooks');
    await mkdir(hooks);
    const release = join(hooks, 'release');
    onTestFinished(() => writeFile(release, ''));
    const background = join(hooks, 'background.cjs');
    await writeFile(
      background,
      `const { existsSync } = require('node:fs');
setInterval(() => { if (existsSync(${JSON.stringify(release)})) process.exit(); }, 50);\n`,
    );
    const launcher = join(hooks, 'launcher.cjs');
    await writeFile(
      launcher,
      `require('node:child_process').spawn(process.execPath, [${JSON.stringify(background)}], {
  cwd: ${JSON.stringify(hooks)}, detached: true, windowsHide: true, stdio: ['ignore', 'inherit', 'inherit'],
}).unref();\n`,
    );
    const started = join(hooks, 'started');
    await writeFile(
      join(hooks, 'post-checkout'),
      `#!/bin/sh
'${slashPathOf(process.execPath)}' '${slashPathOf(launcher)}'
${await holdUntilReleased(hooks, { started, release })}\n`,
      { mode: 0o755 },
    );
    gitOutput(root, 'config', 'core.hooksPath', slashPathOf(hooks));
    const before = await worktreeDirectories();

    const created = await createWorktreeSession(workspaceId);
    await eventually(() => {
      expect(existsSync(started)).toBe(true);
    });
    const cancelled = await post<Session>(`/sessions/${created.id}/worktree:cancel`);

    expect(cancelled.data.worktree?.setup).toMatchObject({ status: 'stopped', stopped_step: 'create' });
    expect(cancelled.data.cwd).toBe(slashPathOf(root));
    await expectNothingLeft(root, before);
  });

  it('cancels a running setup, leaving nothing behind', async () => {
    const { root, workspaceId } = await project('cancel');
    hangingRemote.addTo(root);
    const before = await worktreeDirectories();

    const created = await createWorktreeSession(workspaceId, { use_remote: true });
    await untilStep(created.id, 'fetch', 'running');
    const fork = await post<Session>(`/sessions/${created.id}:fork`, {});
    expect(fork.code).toBe(ErrorCode.WORKTREE_STATE_INVALID);
    const cancelled = await post<Session>(`/sessions/${created.id}/worktree:cancel`);

    expect(cancelled.code).toBe(0);
    expect(cancelled.data.worktree?.setup).toMatchObject({ status: 'stopped', stopped_step: 'fetch' });
    expect(cancelled.data.worktree?.setup.steps).toMatchObject([
      { kind: 'fetch', state: 'stopped' },
      { kind: 'create', state: 'pending' },
    ]);
    expect(cancelled.data.cwd).toBe(slashPathOf(root));
    await expectNothingLeft(root, before);
    const twice = await post<Session>(`/sessions/${created.id}/worktree:cancel`);
    expect(twice.code).toBe(ErrorCode.WORKTREE_STATE_INVALID);
  });

  async function blockingScript(name: string) {
    const directory = join(fixture.scratch, `${name}-scripts`);
    await mkdir(directory);
    const started = join(directory, 'started');
    const release = join(directory, 'release');
    const script = join(directory, 'post-checkout');
    await writeFile(
      script,
      `#!/bin/sh\n${await holdUntilReleased(directory, { started, release })}\ncat 2>/dev/null\n`,
      { mode: 0o755 },
    );
    onTestFinished(() => writeFile(release, ''));
    return {
      directory,
      script,
      untilStarted: () => eventually(() => {
        expect(existsSync(started)).toBe(true);
      }),
    };
  }

  it('leaves nothing behind when setup is cancelled while git writes the worktree', async () => {
    const { root, workspaceId } = await project('cancel-create');
    const hook = await blockingScript('cancel-create');
    gitOutput(root, 'config', 'core.hooksPath', slashPathOf(hook.directory));
    const before = await worktreeDirectories();

    const created = await createWorktreeSession(workspaceId);
    await hook.untilStarted();
    const cancelled = await post<Session>(`/sessions/${created.id}/worktree:cancel`);

    expect(cancelled.data.worktree?.setup).toMatchObject({
      status: 'stopped',
      stopped_step: 'create',
      steps: [{ kind: 'create', state: 'stopped' }],
    });
    expect(cancelled.data.worktree?.path).toBeUndefined();
    expect(cancelled.data.cwd).toBe(slashPathOf(root));
    await expectNothingLeft(root, before);
  });

  it('leaves nothing behind when setup is cancelled while it carries over local changes', async () => {
    const { root, workspaceId } = await project('cancel-changes');
    const filter = await blockingScript('cancel-changes');
    await writeFile(join(root, '.gitattributes'), 'notes.txt filter=slow\n');
    gitOutput(root, 'add', '.');
    gitOutput(root, 'commit', '-q', '-m', 'route notes through a filter');
    gitOutput(root, 'config', 'filter.slow.clean', `sh '${slashPathOf(filter.script)}'`);
    await writeFile(join(root, 'notes.txt'), 'a longer local rewrite\n');
    const before = await worktreeDirectories();

    const created = await createWorktreeSession(workspaceId, { include_local_changes: true });
    await filter.untilStarted();
    const cancelled = await post<Session>(`/sessions/${created.id}/worktree:cancel`);

    expect(cancelled.data.worktree?.setup).toMatchObject({ status: 'stopped', stopped_step: 'changes' });
    expect(cancelled.data.worktree?.setup.steps.map((step) => [step.kind, step.state])).toEqual([
      ['create', 'done'],
      ['changes', 'stopped'],
    ]);
    expect(cancelled.data.worktree?.path).toBeUndefined();
    expect(cancelled.data.cwd).toBe(slashPathOf(root));
    await expectNothingLeft(root, before);
    expect(await readFile(join(root, 'notes.txt'), 'utf-8')).toBe('a longer local rewrite\n');
  });

  it('keeps the branch when recreating a missing worktree is cancelled', async () => {
    const { root, workspaceId } = await project('cancel-recreate');
    const session = await settledWorktree(workspaceId);
    const { path, branch } = session.worktree as { path: string; branch: string };
    await rm(path, { recursive: true, force: true });
    const hook = await blockingScript('cancel-recreate');
    gitOutput(root, 'config', 'core.hooksPath', slashPathOf(hook.directory));

    expect((await post(`/sessions/${session.id}/worktree:recreate`)).code).toBe(0);
    await hook.untilStarted();
    const cancelled = await post<Session>(`/sessions/${session.id}/worktree:cancel`);

    expect(cancelled.data.worktree).toMatchObject({
      path,
      branch,
      missing: true,
      setup: { status: 'stopped', purpose: 'recreate', stopped_step: 'create' },
    });
    expect(existsSync(path)).toBe(false);
    expect(gitOutput(root, 'branch', '--list', branch)).toContain(branch);
  });

  it('refuses to retry a stopped setup once its workspace was removed', async () => {
    const { root, workspaceId } = await project('retry-without-workspace');
    hangingRemote.addTo(root);
    const before = await worktreeDirectories();
    const created = await createWorktreeSession(workspaceId, { use_remote: true });
    await untilStep(created.id, 'fetch', 'running');
    await post(`/sessions/${created.id}/worktree:cancel`);
    expect((await fixture.request('DELETE', `/workspaces/${workspaceId}`)).code).toBe(0);

    const retried = await post(`/sessions/${created.id}/worktree:retry`, { use_remote: false });

    expect(retried).toMatchObject({ code: ErrorCode.WORKSPACE_NOT_FOUND, msg: `workspace ${workspaceId} does not exist` });
    expect((await stored(created.id))?.setup.status).toBe('stopped');
    await expectNothingLeft(root, before);
  });

  it('refuses to remove a worktree while its session is still setting it up', async () => {
    const { workspaceId } = await project('remove-during-setup');

    const { sessionId, during } = await duringWorktreeSwitch(
      async () => (await createWorktreeSession(workspaceId)).id,
      async (id) => post('/worktrees:remove', { path: (await stored(id))!.path }),
    );
    const refused = await during;
    const ready = await settled(sessionId);

    expect(refused.code).toBe(ErrorCode.WORKTREE_REMOVE_FAILED);
    expect(refused.details).toMatchObject({ reason: 'session_busy' });
    expect(ready.worktree?.setup.status).toBe('ready');
    expect(existsSync(ready.worktree!.path!)).toBe(true);
  });

  it('stops a running setup before deleting its session', async () => {
    const { root, workspaceId } = await project('delete-during-setup');
    const before = await worktreeDirectories();
    const run = vi.spyOn(WorktreeCreation.prototype, 'run');
    onTestFinished(() => {
      run.mockRestore();
    });
    const deletion = withResolvers<Awaited<ReturnType<typeof post>>>();

    const { sessionId, during } = await duringWorktreeSwitch(
      async () => (await createWorktreeSession(workspaceId)).id,
      async (id) => {
        const signal = run.mock.calls[0]![1];
        const aborted = new Promise<void>((resolve) => {
          signal.addEventListener('abort', () => resolve(), { once: true });
        });
        post(`/sessions/${id}:delete`, { remove_worktree: true }).then(deletion.resolve, deletion.reject);
        await aborted;
      },
    );
    await during;

    expect(await deletion.promise).toMatchObject({ code: 0, data: { deleted: true } });
    expect((await get(`/sessions/${sessionId}`)).code).toBe(ErrorCode.SESSION_NOT_FOUND);
    await expectNothingLeft(root, before);
  });

  it('moves the session back when setup is cancelled while it switches into the worktree', async () => {
    const { root, workspaceId } = await project('cancel-repoint');
    const before = await worktreeDirectories();
    const run = vi.spyOn(WorktreeCreation.prototype, 'run');
    onTestFinished(() => {
      run.mockRestore();
    });

    const { sessionId, during } = await duringWorktreeSwitch(
      async () => (await createWorktreeSession(workspaceId)).id,
      async (id) => {
        const signal = run.mock.calls[0]![1];
        const aborted = new Promise<void>((resolve) => {
          signal.addEventListener('abort', () => resolve(), { once: true });
        });
        void post(`/sessions/${id}/worktree:cancel`);
        await aborted;
      },
    );
    await during;
    const session = await settled(sessionId);

    expect(session.worktree?.setup).toMatchObject({ status: 'stopped', stopped_step: 'create' });
    expect(session.worktree?.path).toBeUndefined();
    expect(session.cwd).toBe(slashPathOf(root));
    expect(agentState(sessionId)).toMatchObject({ cwd: undefined, workDir: slashPathOf(root) });
    await expectNothingLeft(root, before);
  });

  async function sentTexts(id: string): Promise<string[]> {
    const page = await get<{ turns: { items: { type: string; text?: string }[] }[] }>(
      `/sessions/${id}/agents/main/turns`,
    );
    return page.data.turns.flatMap((turn) =>
      turn.items.flatMap((item) => (item.type === 'user_message' && item.text !== undefined ? [item.text] : [])),
    );
  }

  it('removes the new worktree and moves the session back when recording it as ready fails', async () => {
    const { root, workspaceId } = await project('ready-write-fails');
    const before = await worktreeDirectories();
    const write = failMetadataWriteOnce((stored) => stored?.setup.status === 'ready');

    const created = await createWorktreeSession(workspaceId);
    const session = await settled(created.id);

    expect(write.failed).toBe(true);
    expect(session.worktree?.setup).toMatchObject({ status: 'failed', failure: { kind: 'create_failed' } });
    expect(session.worktree?.path).toBeUndefined();
    expect(session.cwd).toBe(slashPathOf(root));
    await expectNothingLeft(root, before);
  });

  it('holds a prompt sent during setup and sends it once the worktree is ready', async () => {
    const { workspaceId } = await project('held-ready');

    const { sessionId, during } = await duringWorktreeSwitch(
      async () => (await createWorktreeSession(workspaceId)).id,
      (id) => post<{ prompt_id: string; status: string }>(`/sessions/${id}/prompts`, {
        content: [{ type: 'text', text: 'held hello' }],
      }),
    );
    expect(await during).toMatchObject({ code: 0, data: { status: 'queued' } });

    expect((await settled(sessionId)).worktree?.setup.status).toBe('ready');
    await eventually(async () => {
      expect((await get<Session>(`/sessions/${sessionId}`)).data.worktree?.held_prompt).toBeUndefined();
      expect(await sentTexts(sessionId)).toContain('held hello');
    });
  });

  it.each([
    ['project skill', 'project'],
    ['skill from an absolute configured directory', 'configured'],
  ] as const)('activates a held repository %s once the worktree is ready', async (_label, source) => {
    const { root, workspaceId } = await project(`held-${source}-skill`);
    const skillDir =
      source === 'project'
        ? join(root, '.kimi-code', 'skills', 'held-skill')
        : join(root, 'custom-skills', 'held-skill');
    await mkdir(skillDir, { recursive: true });
    await writeFile(join(skillDir, 'SKILL.md'), '---\nname: held-skill\ndescription: held skill\n---\n\nSay hi.\n');
    gitOutput(root, 'add', '.');
    gitOutput(root, 'commit', '-q', '-m', 'add a repository skill');
    if (source === 'configured') {
      const config = fixture.server.core.accessor.get(IConfigService);
      await config.set(EXTRA_SKILL_DIRS_SECTION, [join(root, 'custom-skills')]);
      onTestFinished(() => config.set(EXTRA_SKILL_DIRS_SECTION, []));
    }

    const { sessionId, during } = await duringWorktreeSwitch(
      async () => (await createWorktreeSession(workspaceId)).id,
      (id) => post<{ held?: boolean }>(`/sessions/${id}/skills/held-skill:activate`, {
        path: slashPathOf(join(skillDir, 'SKILL.md')),
      }),
    );
    expect(await during).toMatchObject({ code: 0, data: { held: true } });

    expect((await settled(sessionId)).worktree?.setup.status).toBe('ready');
    await eventually(async () => {
      expect((await get<Session>(`/sessions/${sessionId}`)).data.worktree?.held_prompt).toBeUndefined();
      const page = await get<{ turns: { items: { type: string; origin?: { kind: string; name?: string } }[] }[] }>(
        `/sessions/${sessionId}/agents/main/turns`,
      );
      expect(page.data.turns.flatMap((turn) => turn.items.map((item) => item.origin))).toContainEqual(
        expect.objectContaining({ kind: 'skill', name: 'held-skill' }),
      );
    });
  });

  it('finds a repository skill named by its path in the main checkout once the session runs in the worktree', async () => {
    const { root, workspaceId } = await project('repo-skill-after-setup');
    const skillDir = join(root, '.kimi-code', 'skills', 'late-skill');
    await mkdir(skillDir, { recursive: true });
    await writeFile(join(skillDir, 'SKILL.md'), '---\nname: late-skill\ndescription: late skill\n---\n\nSay hi.\n');
    gitOutput(root, 'add', '.');
    gitOutput(root, 'commit', '-q', '-m', 'add a repository skill');
    const ready = await settledWorktree(workspaceId);
    const path = slashPathOf(join(skillDir, 'SKILL.md'));

    const activated = await post(`/sessions/${ready.id}/skills/late-skill:activate`, { path });
    const prompted = await post(`/sessions/${ready.id}/prompts`, {
      content: [{ type: 'text', text: 'with the skill' }],
      skills: [{ name: 'late-skill', path }],
    });

    expect(activated).toMatchObject({ code: 0, data: { activated: true } });
    expect(prompted.code).toBe(0);
  });

  it('keeps a held prompt across reloads, refuses a second one, and sends it when the session stays local', async () => {
    const { root, workspaceId } = await project('held-local');
    hangingRemote.addTo(root);
    const created = await createWorktreeSession(workspaceId, { use_remote: true });
    await untilStep(created.id, 'fetch', 'running');

    const first = await post<{ prompt_id: string; status: string }>(`/sessions/${created.id}/prompts`, {
      content: [{ type: 'text', text: 'first while waiting' }],
    });
    expect(first).toMatchObject({ code: 0, data: { status: 'queued' } });
    const second = await post(`/sessions/${created.id}/prompts`, {
      content: [{ type: 'text', text: 'second while waiting' }],
    });
    expect(second.code).toBe(ErrorCode.WORKTREE_STATE_INVALID);

    const reloaded = (await get<Session>(`/sessions/${created.id}`)).data;
    expect(reloaded.worktree?.held_prompt).toMatchObject({
      prompt_id: first.data.prompt_id,
      kind: 'prompt',
      content: [{ type: 'text', text: 'first while waiting' }],
    });
    expect(JSON.stringify(reloaded)).not.toContain('held_request');

    expect((await post<Session>(`/sessions/${created.id}/worktree:cancel`)).code).toBe(0);
    expect((await get<Session>(`/sessions/${created.id}`)).data.worktree?.held_prompt?.prompt_id).toBe(
      first.data.prompt_id,
    );
    expect(await sentTexts(created.id)).not.toContain('first while waiting');

    const fork = await post<Session>(`/sessions/${created.id}:fork`, {});
    expect(fork.code).toBe(0);
    expect(fork.data.worktree?.setup.status).toBe('stopped');
    expect(fork.data.worktree?.held_prompt).toBeUndefined();
    expect((await stored(fork.data.id))?.held_request).toBeUndefined();

    expect((await post<Session>(`/sessions/${created.id}/worktree:use_local`)).code).toBe(0);
    await eventually(async () => {
      expect((await get<Session>(`/sessions/${created.id}`)).data.worktree?.held_prompt).toBeUndefined();
      expect(await sentTexts(created.id)).toContain('first while waiting');
    });
  });

  it('widens visibility with the original caller client kind when a held prompt is released', async () => {
    const { root, workspaceId } = await project('held-visibility');
    hangingRemote.addTo(root);
    const base = `http://127.0.0.1:${fixture.server.port}`;
    const created = ((await (
      await authedFetch(fixture.server, base, '/api/v1/sessions', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-kimi-caller-client-kind': 'vscode' },
        body: JSON.stringify({
          workspace_id: workspaceId,
          worktree: { source_branch: 'main', use_remote: true },
        }),
      })
    ).json()) as Envelope<Session>).data;
    expect(created.visibility).toEqual(['vscode']);
    await untilStep(created.id, 'fetch', 'running');

    const held = (await (
      await authedFetch(fixture.server, base, `/api/v1/sessions/${created.id}/prompts`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-kimi-caller-client-kind': 'desktop' },
        body: JSON.stringify({ content: [{ type: 'text', text: 'from desktop' }] }),
      })
    ).json()) as Envelope<{ status: string }>;
    expect(held).toMatchObject({ code: 0, data: { status: 'queued' } });
    expect((await stored(created.id))?.held_request).toMatchObject({ client_kind: 'desktop' });

    expect((await post<Session>(`/sessions/${created.id}/worktree:cancel`)).code).toBe(0);
    expect((await post<Session>(`/sessions/${created.id}/worktree:use_local`)).code).toBe(0);
    await eventually(async () => {
      const session = (await get<Session>(`/sessions/${created.id}`)).data;
      expect(session.worktree?.held_prompt).toBeUndefined();
      expect(new Set(session.visibility)).toEqual(new Set(['vscode', 'desktop']));
    });
  });

  it('withdraws a held prompt that is aborted by its id', async () => {
    const { root, workspaceId } = await project('held-abort');
    hangingRemote.addTo(root);
    const created = await createWorktreeSession(workspaceId, { use_remote: true });
    await untilStep(created.id, 'fetch', 'running');
    const held = await post<{ prompt_id: string }>(`/sessions/${created.id}/prompts`, {
      content: [{ type: 'text', text: 'never mind' }],
      skills: [{ name: 'update-config' }],
    });
    expect((await get<Session>(`/sessions/${created.id}`)).data.worktree?.held_prompt?.skills).toEqual([
      { name: 'update-config' },
    ]);

    const before = await stored(created.id);

    const aborted = await post(`/sessions/${created.id}/prompts/${held.data.prompt_id}:abort`);

    expect(aborted).toMatchObject({ code: 0, data: { aborted: true } });
    await writeStoredWorktree(fixture.server.core, created.id, () => before);
    expect((await get<Session>(`/sessions/${created.id}`)).data.worktree?.held_prompt).toBeUndefined();
    await post<Session>(`/sessions/${created.id}/worktree:cancel`);
    expect((await post<Session>(`/sessions/${created.id}/worktree:use_local`)).code).toBe(0);
    expect(await sentTexts(created.id)).toEqual([]);
  });

  it('never holds or sends a prompt that is stopped before setup holds it', async () => {
    const { root, workspaceId } = await project('held-stopped-early');
    hangingRemote.addTo(root);
    const created = await createWorktreeSession(workspaceId, { use_remote: true });
    await untilStep(created.id, 'fetch', 'running');
    const index = fixture.server.core.accessor.get(ISessionIndex);
    const read = index.get.bind(index);
    const holdChecking = withResolvers();
    const releaseHold = withResolvers();
    const gate = vi.spyOn(index, 'get').mockImplementationOnce(async (sessionId) => {
      holdChecking.resolve();
      await releaseHold.promise;
      return read(sessionId);
    });
    onTestFinished(() => {
      releaseHold.resolve();
      gate.mockRestore();
    });

    const submitted = post<{ status: string }>(`/sessions/${created.id}/prompts`, {
      content: [{ type: 'text', text: 'stopped before it is held' }],
      prompt_id: 'msg_stopped_before_hold',
    });
    await holdChecking.promise;
    const aborted = await post(`/sessions/${created.id}/prompts/msg_stopped_before_hold:abort`);
    releaseHold.resolve();

    expect(aborted).toMatchObject({ code: 0, data: { aborted: true } });
    expect(await submitted).toMatchObject({ code: 0, data: { status: 'queued' } });
    expect((await get<Session>(`/sessions/${created.id}`)).data.worktree?.held_prompt).toBeUndefined();
    await post<Session>(`/sessions/${created.id}/worktree:cancel`);
    expect((await post<Session>(`/sessions/${created.id}/worktree:use_local`)).code).toBe(0);
    expect(await sentTexts(created.id)).toEqual([]);
  });

  it('holds a skill activation sent during setup', async () => {
    const { root, workspaceId } = await project('held-skill');
    hangingRemote.addTo(root);
    const created = await createWorktreeSession(workspaceId, { use_remote: true });
    await untilStep(created.id, 'fetch', 'running');

    const activated = await post(`/sessions/${created.id}/skills/update-config:activate`, { args: 'now' });

    expect(activated).toMatchObject({ code: 0, data: { activated: true, skill_name: 'update-config', held: true } });
    expect((await get<Session>(`/sessions/${created.id}`)).data.worktree?.held_prompt).toMatchObject({
      kind: 'skill',
      skill: { name: 'update-config', args: 'now' },
    });
    expect((await post<Session>(`/sessions/${created.id}/worktree:cancel`)).code).toBe(0);
  });

  it('rejects worktree requests it cannot serve', async () => {
    const plain = join(fixture.scratch, 'not-a-repo');
    await mkdir(plain, { recursive: true });
    const plainWorkspace = await createWorkspace(plain);
    const unsupported = await post<Session>('/sessions', {
      workspace_id: plainWorkspace,
      worktree: { source_branch: 'main' },
    });
    expect(unsupported.code).toBe(ErrorCode.WORKTREE_UNSUPPORTED);

    const { workspaceId } = await project('rejections');
    const unknownBranch = await post<Session>('/sessions', {
      workspace_id: workspaceId,
      worktree: { source_branch: 'nope' },
    });
    expect(unknownBranch.code).toBe(ErrorCode.VALIDATION_FAILED);

    const local = await post<Session>('/sessions', { workspace_id: workspaceId });
    expect(local.data.worktree).toBeUndefined();
    const noSetup = await post<Session>(`/sessions/${local.data.id}/worktree:cancel`);
    expect(noSetup.code).toBe(ErrorCode.WORKTREE_STATE_INVALID);
    const missing = await post<Session>('/sessions/nope/worktree:cancel');
    expect(missing.code).toBe(ErrorCode.SESSION_NOT_FOUND);

    const ready = await settledWorktree(workspaceId);
    for (const action of ['retry', 'cancel', 'use_local', 'recreate']) {
      const refused = await post<Session>(`/sessions/${ready.id}/worktree:${action}`);
      expect(refused.code, action).toBe(ErrorCode.WORKTREE_STATE_INVALID);
    }
    const profile = await post<{ session: Session }>(`/sessions/${ready.id}/profile`, {
      metadata: { worktree: { setup: { status: 'local' } }, note: 'kept' },
    });
    expect(profile.data.session.metadata).toEqual({ note: 'kept' });
    expect(profile.data.session.worktree).toEqual(ready.worktree);
  });

  it('lists the local branches of a workspace root and nothing for other folders', async () => {
    interface Branches {
      is_repo: boolean;
      head_branch?: string;
      dirty: boolean;
      remotes: string[];
      worktree_unavailable_reason?: string;
      branches: {
        name: string;
        committed_at: string;
        remote_ref?: string;
        remote?: string;
        remote_source?: 'upstream' | 'same_name';
      }[];
    }
    const plain = join(fixture.scratch, 'branches-plain');
    await mkdir(plain, { recursive: true });
    const plainBranches = await get<Branches>(`/workspaces/${await createWorkspace(plain)}/git/branches`);
    expect(plainBranches.data).toEqual({
      is_repo: false,
      dirty: false,
      remotes: [],
      branches: [],
      worktree_unavailable_reason: 'not_git_repo',
    });

    const { root, workspaceId } = await project('branches');
    addRemote(root);
    await writeFile(join(root, 'untracked.txt'), 'x\n');
    await mkdir(join(root, 'nested'));
    const nestedWorkspaceId = await createWorkspace(join(root, 'nested'));

    const listed = await get<Branches>(`/workspaces/${workspaceId}/git/branches`);
    expect(listed.code).toBe(0);
    expect(listed.data).toEqual({
      is_repo: true,
      head_branch: 'main',
      dirty: true,
      remotes: ['origin'],
      branches: [
        {
          name: 'main',
          committed_at: new Date(Number(gitOutput(root, 'log', '-1', '--format=%ct')) * 1000).toISOString(),
          remote_ref: 'origin/main',
          remote: 'origin',
          remote_source: 'upstream',
        },
      ],
    });

    const nested = await get<Branches>(`/workspaces/${nestedWorkspaceId}/git/branches`);
    expect(nested.data).toEqual({
      is_repo: false,
      dirty: false,
      remotes: [],
      branches: [],
      worktree_unavailable_reason: 'repo_subdirectory',
    });
    const unknown = await get<Branches>('/workspaces/wd_missing_000000000000/git/branches');
    expect(unknown.code).toBe(ErrorCode.WORKSPACE_NOT_FOUND);

    const brokenMeta = join(fixture.scratch, 'branches-broken-meta');
    await mkdir(brokenMeta, { recursive: true });
    await writeFile(join(brokenMeta, '.git'), 'gitdir: /nonexistent/secret-git-dir\n');
    const meta = await get<Branches>(`/workspaces/${await createWorkspace(brokenMeta)}/git/branches`);
    expect(meta.data).toEqual({
      is_repo: false,
      dirty: false,
      remotes: [],
      branches: [],
      worktree_unavailable_reason: 'invalid_git_metadata',
    });
    expect(JSON.stringify(meta)).not.toContain('secret-git-dir');

    const empty = join(fixture.scratch, 'branches-empty');
    await mkdir(empty, { recursive: true });
    gitOutput(empty, 'init', '-q', '-b', 'main');
    const emptyBranches = await get<Branches>(`/workspaces/${await createWorkspace(empty)}/git/branches`);
    expect(emptyBranches.data).toEqual({
      is_repo: true,
      head_branch: 'main',
      dirty: false,
      remotes: [],
      branches: [],
      worktree_unavailable_reason: 'empty_repo',
    });

    const linkedMain = await fixture.createRepo('branches-linked-main');
    const linkedRoot = join(fixture.scratch, 'branches-linked-wt');
    gitOutput(linkedMain, 'worktree', 'add', '-q', '-b', 'linked-check', linkedRoot, 'main');
    const linked = await get<Branches>(`/workspaces/${await createWorkspace(linkedRoot)}/git/branches`);
    expect(linked.data.is_repo).toBe(true);
    expect(linked.data.head_branch).toBe('linked-check');
    expect(linked.data.worktree_unavailable_reason).toBeUndefined();

    const corrupt = await fixture.createRepo('branches-corrupt');
    await writeFile(
      join(corrupt, '.git', 'refs', 'heads', 'secret-branch'),
      '1111111111111111111111111111111111111111\n',
    );
    const failed = await get<Branches>(`/workspaces/${await createWorkspace(corrupt)}/git/branches`);
    expect(failed.data).toEqual({
      is_repo: true,
      head_branch: 'main',
      dirty: false,
      remotes: [],
      branches: [],
      worktree_unavailable_reason: 'git_check_failed',
    });
    expect(JSON.stringify(failed)).not.toContain('secret-branch');
    expect(JSON.stringify(failed)).not.toContain('missing object');
    expect(JSON.stringify(failed)).not.toContain(fixture.scratch);

    const noGitId = await createWorkspace(await fixture.createRepo('branches-no-git'));
    vi.stubEnv('PATH', '');
    const unavailable = await get<Branches>(`/workspaces/${noGitId}/git/branches`);
    expect(unavailable.data).toEqual({
      is_repo: true,
      dirty: false,
      remotes: [],
      branches: [],
      worktree_unavailable_reason: 'git_unavailable',
    });
    expect(JSON.stringify(unavailable)).not.toContain('branches-no-git');
  });

  it('recreates a missing worktree from its recorded branch', async () => {
    const { workspaceId } = await project('recreate');
    const session = await settledWorktree(workspaceId);
    const { path, branch } = session.worktree as { path: string; branch: string };
    await writeFile(join(path, 'kept.txt'), 'committed in the worktree\n');
    gitOutput(path, 'add', '.');
    gitOutput(path, 'commit', '-q', '-m', 'work');
    await rm(path, { recursive: true, force: true });
    await closeSessionById(fixture.server.core.accessor, session.id);

    const missing = await get<Session>(`/sessions/${session.id}`);
    expect(missing.data.worktree).toMatchObject({ path, branch, missing: true });
    expect(missing.data.worktree?.branch_missing).toBeUndefined();
    expect((await get<{ turns: unknown[] }>(`/sessions/${session.id}/agents/main/turns`)).code).toBe(0);
    expect((await post(`/sessions/${session.id}/fs:git_status`, {})).code).toBe(
      ErrorCode.FS_DIRECTORY_NOT_FOUND,
    );

    const attempts = await Promise.all([
      post<Session>(`/sessions/${session.id}/worktree:recreate`),
      post<Session>(`/sessions/${session.id}/worktree:recreate`),
    ]);
    expect(attempts.map((attempt) => attempt.code).toSorted((a, b) => a - b)).toEqual(
      [0, ErrorCode.WORKTREE_STATE_INVALID].toSorted((a, b) => a - b),
    );
    const started = attempts.find((attempt) => attempt.code === 0)!;
    expect(started.data.worktree?.setup).toMatchObject({ status: 'running', purpose: 'recreate' });
    expect(started.data.worktree?.setup.steps).toMatchObject([
      { kind: 'prune', command: 'git worktree prune' },
      { kind: 'create', ref: branch, command: `git worktree add '${path}' ${branch}` },
    ]);
    const ready = await settled(session.id);

    expect(ready.worktree?.setup).toMatchObject({ status: 'ready', purpose: 'recreate', commands_ran: 2 });
    expect(ready.worktree?.setup.steps.map((step) => step.state)).toEqual(['done', 'done']);
    expect(ready.worktree?.missing).toBeUndefined();
    expect(ready.worktree?.path).toBe(path);
    expect(ready.cwd).toBe(slashPathOf(path));
    expect(await readFile(join(path, 'kept.txt'), 'utf-8')).toBe('committed in the worktree\n');
    expect(await branchOf(session.id)).toBe(branch);
  });

  it('leaves the worktree missing and recreatable when recording a recreation as ready fails', async () => {
    const { workspaceId } = await project('recreate-ready-write-fails');
    const session = await settledWorktree(workspaceId);
    const { path, branch } = session.worktree as { path: string; branch: string };
    await rm(path, { recursive: true, force: true });
    const write = failMetadataWriteOnce(
      (stored) => stored?.setup.purpose === 'recreate' && stored.setup.status === 'ready',
    );

    expect((await post<Session>(`/sessions/${session.id}/worktree:recreate`)).code).toBe(0);
    const stuck = await settled(session.id);

    expect(write.failed).toBe(true);
    expect(stuck.worktree).toMatchObject({ path, branch, missing: true, setup: { status: 'failed' } });
    expect(existsSync(path)).toBe(false);

    expect((await post<Session>(`/sessions/${session.id}/worktree:recreate`)).code).toBe(0);
    const ready = await settled(session.id);
    expect(ready.worktree?.setup).toMatchObject({ status: 'ready', purpose: 'recreate' });
    expect(existsSync(path)).toBe(true);
  });

  it('falls back to the workspace root when a missing worktree cannot be recreated', async () => {
    const { root, workspaceId } = await project('recreate-failure');
    const session = await settledWorktree(workspaceId);
    const { path, branch } = session.worktree as { path: string; branch: string };
    await rm(path, { recursive: true, force: true });
    gitOutput(root, 'worktree', 'prune');
    gitOutput(root, 'branch', '-D', branch);

    const missing = await get<Session>(`/sessions/${session.id}`);
    expect(missing.data.worktree).toMatchObject({ missing: true, branch_missing: true });
    await post<Session>(`/sessions/${session.id}/worktree:recreate`);
    const failed = await settled(session.id);

    expect(failed.worktree?.setup).toMatchObject({
      status: 'failed',
      purpose: 'recreate',
      stopped_step: 'create',
      failure: { kind: 'create_failed' },
    });
    expect(failed.worktree?.setup.steps[1]?.output).toMatch(/invalid reference|not a valid|fatal/);
    expect(failed.worktree?.path).toBe(path);
    expect(existsSync(path)).toBe(false);
    const retried = await post<Session>(`/sessions/${session.id}/worktree:retry`);
    expect(retried.data.worktree?.setup).toMatchObject({ status: 'running', purpose: 'recreate' });
    await settled(session.id);

    const local = await post<Session>(`/sessions/${session.id}/worktree:use_local`);

    expect(local.code).toBe(0);
    expect(local.data.cwd).toBe(slashPathOf(root));
    expect(local.data.worktree?.setup.status).toBe('local');
    expect(local.data.worktree?.path).toBeUndefined();
    expect(local.data.worktree?.branch).toBeUndefined();
    expect(local.data.worktree?.missing).toBeUndefined();
    const agent = agentState(session.id);
    expect(agent).toMatchObject({ cwd: undefined, workDir: slashPathOf(root) });
    expect(agent.prompt).not.toContain(path);
    expect(await branchOf(session.id)).toBe('main');
  });
});

describe('server-v2 session worktree recovery', () => {
  const fixture = useWorktreeServer('worktrees-recovery');
  let hangingRemote: HangingGitRemote;

  beforeAll(async () => {
    hangingRemote = await startHangingGitRemote();
  });

  afterAll(() => hangingRemote.close());

  const { post, get, project, createWorktreeSession, settledWorktree, untilStep, forceRunning, stored } = fixture;

  function recoveryService(options: SessionWorktreeServiceOptions = {}): SessionWorktreeService {
    const service = new SessionWorktreeService(fixture.server.core, options);
    onTestFinished(() => service.close());
    return service;
  }

  function heldDispatchService() {
    const sending: string[] = [];
    const started = withResolvers();
    const outcome = withResolvers();
    const service = new SessionWorktreeService(fixture.server.core, {
      dispatchHeld: (sessionId) => {
        sending.push(sessionId);
        started.resolve();
        return outcome.promise;
      },
    });
    onTestFinished(async () => {
      outcome.resolve();
      await service.close();
    });
    return {
      service,
      sending,
      started: started.promise,
      fail: () => {
        outcome.reject(new Error('could not send'));
      },
    };
  }

  async function interruptedWithHeldPrompt(workspaceId: string, promptId: string): Promise<Session> {
    const ready = await settledWorktree(workspaceId);
    await forceRunning(ready.id, ready.worktree!.setup, {
      held_prompt: { prompt_id: promptId, kind: 'prompt', created_at: new Date().toISOString(), content: [] },
      held_request: { route: 'prompts', body: { content: [{ type: 'text', text: 'x' }], prompt_id: promptId } },
    });
    return ready;
  }

  it('sends held prompts of different sessions that share a prompt id', async () => {
    const { workspaceId } = await project('held-shared-id');
    const first = await interruptedWithHeldPrompt(workspaceId, 'msg_shared');
    const second = await interruptedWithHeldPrompt(workspaceId, 'msg_shared');
    const { service, sending } = heldDispatchService();

    await service.recoverInterrupted();

    await eventually(() => {
      expect(sending.toSorted()).toEqual([first.id, second.id].toSorted());
    });
  });

  it('lets an abort wait for a held prompt that is already being sent', async () => {
    const { workspaceId } = await project('held-abort-sending');
    const promptId = 'msg_held_sending';
    const ready = await interruptedWithHeldPrompt(workspaceId, promptId);
    const { service, started, fail } = heldDispatchService();
    await service.recoverInterrupted();
    await started;

    const manager = fixture.server.core.accessor.get(ISessionManager);
    const serialize = manager.withLifecycleSerialization.bind(manager);
    const withdrawChecked = withResolvers();
    const lifecycle = vi
      .spyOn(manager, 'withLifecycleSerialization')
      .mockImplementation(async (sessionId, work) => {
        const result = await serialize(sessionId, work);
        if (sessionId === ready.id) withdrawChecked.resolve();
        return result;
      });
    onTestFinished(() => {
      lifecycle.mockRestore();
    });
    let answered = false;
    const abort = post(`/sessions/${ready.id}/prompts/${promptId}:abort`).then((response) => {
      answered = true;
      return response;
    });
    await withdrawChecked.promise;
    lifecycle.mockRestore();

    expect((await stored(ready.id))?.held_prompt?.prompt_id).toBe(promptId);
    expect(answered).toBe(false);

    fail();

    expect(await abort).toMatchObject({ code: 0, data: { aborted: true } });
    expect((await get<Session>(`/sessions/${ready.id}`)).data.worktree?.held_prompt).toBeUndefined();
  });

  it('marks a held prompt failed when a previous server process may have sent it', async () => {
    const { root, workspaceId } = await project('held-restart');
    hangingRemote.addTo(root);
    const created = await createWorktreeSession(workspaceId, { use_remote: true });
    await untilStep(created.id, 'fetch', 'running');
    const held = await post<{ prompt_id: string }>(`/sessions/${created.id}/prompts`, {
      content: [{ type: 'text', text: 'maybe sent' }],
    });
    await post<Session>(`/sessions/${created.id}/worktree:cancel`);
    await patchSessionMetadata(fixture.server.core.accessor, created.id, (meta) => {
      const current = meta.custom?.['worktree'] as { setup: object };
      return { custom: { ...meta.custom, worktree: { ...current, setup: { ...current.setup, status: 'local' } } } };
    });

    await recoveryService().recoverInterrupted();

    expect((await get<Session>(`/sessions/${created.id}`)).data.worktree?.held_prompt).toMatchObject({
      prompt_id: held.data.prompt_id,
      failure: { code: ErrorCode.INTERNAL_ERROR },
    });
    const next = await post<{ status: string }>(`/sessions/${created.id}/prompts`, {
      content: [{ type: 'text', text: 'sent again' }],
    });
    expect(next.code).toBe(0);
    await eventually(async () => {
      expect((await get<Session>(`/sessions/${created.id}`)).data.worktree?.held_prompt).toBeUndefined();
    });
  });

  it('lets the user cancel a setup that no running server owns any more', async () => {
    const { root, workspaceId } = await project('cancel-orphan');
    const leftoverPath = join(fixture.home, 'worktrees', 'cancel-orphan', 'left-over');
    gitOutput(root, 'worktree', 'add', '-q', '-b', 'kimi/orphan', leftoverPath);
    const plain = await post<Session>('/sessions', { workspace_id: workspaceId });
    await forceRunning(
      plain.data.id,
      { purpose: 'create', request: { source_branch: 'main' }, steps: [{ kind: 'create', state: 'running' }], commands_ran: 0, started_at: new Date().toISOString() },
      { repo_root: root, pending: { path: leftoverPath, branch: 'kimi/orphan' } },
    );

    const cancelled = await post<Session>(`/sessions/${plain.data.id}/worktree:cancel`);

    expect(cancelled).toMatchObject({ code: 0, data: { worktree: { setup: { status: 'stopped', stopped_step: 'create' } } } });
    expect(existsSync(leftoverPath)).toBe(false);
    expect(gitOutput(root, 'branch', '--list', 'kimi/orphan')).toBe('');
    expect((await stored(plain.data.id))?.pending).toBeUndefined();
  });

  it('settles a setup that a previous server process left running', async () => {
    const { root, workspaceId } = await project('interrupted');
    const ready = await settledWorktree(workspaceId);
    const leftoverPath = join(fixture.home, 'worktrees', 'interrupted', 'left-over');
    gitOutput(root, 'worktree', 'add', '-q', '-b', 'kimi/left-over', leftoverPath);
    const plain = await post<Session>('/sessions', { workspace_id: workspaceId });
    await forceRunning(
      plain.data.id,
      { ...ready.worktree!.setup, steps: [{ kind: 'create', state: 'running' }] },
      { repo_root: root, pending: { path: leftoverPath, branch: 'kimi/left-over' } },
    );

    await recoveryService().recoverInterrupted();

    const recovered = await get<Session>(`/sessions/${plain.data.id}`);
    expect(recovered.data.worktree?.setup).toMatchObject({
      status: 'stopped',
      stopped_step: 'create',
      steps: [{ kind: 'create', state: 'stopped' }],
    });
    expect(existsSync(leftoverPath)).toBe(false);
    expect(gitOutput(root, 'branch', '--list', 'kimi/left-over')).toBe('');
    expect((await get<Session>(`/sessions/${ready.id}`)).data.worktree?.setup.status).toBe('ready');
    expect((await stored(plain.data.id))?.pending).toBeUndefined();

    await forceRunning(ready.id, ready.worktree!.setup);
    await recoveryService().recoverInterrupted();
    const resumed = await get<Session>(`/sessions/${ready.id}`);
    expect(resumed.data.worktree?.setup.status).toBe('ready');
    expect(resumed.data.worktree?.path).toBe(ready.worktree!.path);
    expect(existsSync(ready.worktree!.path!)).toBe(true);

    await forceRunning(plain.data.id, {
      ...ready.worktree!.setup,
      purpose: 'recreate',
      steps: [
        { kind: 'prune', state: 'running' },
        { kind: 'create', state: 'pending' },
      ],
    }, { repo_root: root, path: ready.worktree!.path, branch: ready.worktree!.branch, pending: undefined });
    await recoveryService().recoverInterrupted();
    expect((await get<Session>(`/sessions/${plain.data.id}`)).data.worktree?.setup).toMatchObject({
      status: 'stopped',
      stopped_step: 'prune',
    });
    expect(existsSync(ready.worktree!.path!)).toBe(true);
  });
});

describe('server-v2 session worktrees with a remote default environment', () => {
  const { project, post, createWorktreeSession, settled } = useWorktreeServer('worktrees-remote-default', {
    extraConfig: ['[environments]', 'default = "far"', '', '[environments.far]', 'command = "/bin/false"', 'defaultCwd = "/tmp"', ''].join('\n'),
  });

  it('creates plain and worktree sessions in the local environment without exposing environment fields', async () => {
    const { root, workspaceId } = await project('remote-default');

    const plainResponse = await post<Session>('/sessions', { workspace_id: workspaceId });
    expect(plainResponse.code).toBe(0);
    const plain = plainResponse.data;
    expect(plain.cwd).toBe(slashPathOf(root));
    expect(plain).not.toHaveProperty('environment_id');
    expect(plain).not.toHaveProperty('environment_cwd');

    const created = await createWorktreeSession(workspaceId);
    expect(created).not.toHaveProperty('environment_id');
    const ready = await settled(created.id);

    expect(ready.worktree?.setup.status).toBe('ready');
    expect(ready).not.toHaveProperty('environment_id');
    expect(ready).not.toHaveProperty('environment_cwd');
    expect(ready.cwd).toBe(slashPathOf(ready.worktree!.path!));
  });
});
