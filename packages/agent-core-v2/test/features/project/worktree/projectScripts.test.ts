import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ProjectScripts } from '#/features/project/worktree/projectScripts';

import { branches, localEnvironments, recordOf, registeredPaths, write } from './gitRepo';
import { PROJECT_ID, ServiceHarness, SESSION_ID } from './serviceHarness';

const NOTHING = '0'.repeat(64);

describe.skipIf(process.platform === 'win32')('project scripts', () => {
  let h: ServiceHarness;
  let editable: string;
  let stored: string;

  beforeEach(() => {
    h = new ServiceHarness();
    editable = join(h.env.home, 'projects', PROJECT_ID, 'setup.sh');
    stored = join(h.env.home, 'approvals', 'projects', PROJECT_ID, 'setup.sh');
  });

  afterEach(() => h.dispose());

  const setup = async () => (await h.service.scripts(PROJECT_ID)).find((script) => script.kind === 'setup')!;

  describe('approval', () => {
    it('is for exact content and survives a change of the editable file', async () => {
      expect(await setup()).toMatchObject({ status: 'none', content: '', path: editable });
      const written = await h.service.writeScript(PROJECT_ID, 'setup', 'echo one\n');
      expect(written).toMatchObject({ status: 'needs_review', content: 'echo one\n' });
      await expect(h.service.approveScript(PROJECT_ID, 'setup', NOTHING)).rejects.toMatchObject({
        code: 'project.script_changed',
      });
      expect(await h.service.approveScript(PROJECT_ID, 'setup', written.sha256!)).toMatchObject({
        status: 'approved',
        approvedContent: 'echo one\n',
        approvedSha256: written.sha256,
      });

      writeFileSync(editable, 'echo two\n');
      h.scriptAuthors = { setup: { threadId: 't1', title: 'Fix login', at: 5 } };
      expect(await setup()).toMatchObject({
        status: 'needs_review',
        content: 'echo two\n',
        approvedContent: 'echo one\n',
        changedBy: { threadId: 't1', title: 'Fix login' },
      });
      await expect(h.service.approveScript(PROJECT_ID, 'setup', written.sha256!)).rejects.toMatchObject({
        code: 'project.script_changed',
      });
      expect(h.announced).toContain('scripts');
    });

    it('ends when the user empties the script, not when an agent does', async () => {
      await h.approve('setup', 'echo one\n');
      rmSync(editable);
      expect(await setup()).toMatchObject({ status: 'needs_review', content: '', approvedContent: 'echo one\n' });
      expect(await h.service.writeScript(PROJECT_ID, 'setup', '  \n')).toMatchObject({ status: 'none' });
      expect(existsSync(stored)).toBe(false);
      const { workspace } = await h.acquire('t1');
      expect(h.storedRecords()[0]!.setup).toBeUndefined();
      expect(workspace.kind).toBe('worktree');
    });
  });

  describe('running', () => {
    it('gives the script its folder and variables, and does not count its files as work', async () => {
      await h.approve(
        'setup',
        'echo "$PWD|$KIMI_WORKTREE_PATH|$KIMI_MAIN_PATH|$KIMI_WORKTREE_BRANCH|$KIMI_PROJECT_ID" > .env\necho x >> README.md\n',
      );
      const steps: string[] = [];
      const result = await h.service.acquire(
        { projectId: PROJECT_ID, sessionId: SESSION_ID, threadId: 't1', threadTitle: 'x', changesNothing: false },
        { onStep: (step) => steps.push(step) },
      );
      if (result.kind !== 'ready' || result.workspace.kind !== 'worktree') throw new Error('expected a worktree');
      const { path, branch } = result.workspace;
      expect(steps).toEqual(['creating', 'setup']);
      expect(readFileSync(join(path, '.env'), 'utf8').trim()).toBe([path, path, h.repo, branch, PROJECT_ID].join('|'));
      expect(h.storedRecords()[0]!.setup).toMatchObject({ status: 'ok', exitCode: 0 });
      expect(await h.finish('t1')).toMatchObject({ state: 'spare' });
    });

    it('uses the approved copy after the editable file changed, and nothing after the copy changed', async () => {
      await h.approve('setup', 'echo approved > marker\n');
      writeFileSync(editable, 'echo tampered > marker\n');
      const first = await h.worktree('t1');
      expect(readFileSync(join(first.path, 'marker'), 'utf8')).toBe('approved\n');

      writeFileSync(stored, 'echo tampered > marker\n');
      const second = await h.worktree('t2');
      expect(existsSync(join(second.path, 'marker'))).toBe(false);
      expect((await h.record(second.worktreeId)).setup).toMatchObject({ status: 'skipped' });
      expect((await setup()).approvedContent).toBeUndefined();
    });

    it('runs nothing that was never approved', async () => {
      writeFileSync(editable, 'touch marker\n');
      const { path, worktreeId } = await h.worktree('t1');
      expect(existsSync(join(path, 'marker'))).toBe(false);
      expect((await h.record(worktreeId)).setup).toMatchObject({ status: 'skipped' });
    });

    it('starts the thread with a note when setup fails', async () => {
      await h.approve('setup', 'echo no space for packages >&2\nexit 3\n');
      const { workspace, notes } = await h.acquire('t1');
      expect(workspace.kind).toBe('worktree');
      expect(notes[0]).toContain('exit code 3');
      expect(notes[0]).toContain('no space for packages');
      expect(h.storedRecords()[0]).toMatchObject({ state: 'in_use', setup: { status: 'failed', exitCode: 3 } });
    });

    it('stops a script that takes too long, with everything it started', async () => {
      const scripts = new ProjectScripts(localEnvironments(), h.env.home, () => 1, 300);
      await h.approve('setup', 'echo begun\n(sleep 2; touch late) &\nsleep 30\n');
      const run = await scripts.run(recordOf(h.repo, h.repo), 'setup', {});
      expect(run).toMatchObject({ status: 'failed', outputTail: expect.stringContaining('begun') });
      expect(run!.outputTail).toContain('Stopped after');
      expect(run!.exitCode).toBeUndefined();
    });

    it('does not wait for a process that the script left behind', async () => {
      await h.approve('setup', 'sleep 30 &\necho ready\n');
      const started = Date.now();
      await h.worktree('t1');
      expect(Date.now() - started).toBeLessThan(25_000);
      expect(h.storedRecords()[0]!.setup).toMatchObject({ status: 'ok', outputTail: 'ready' });
    });

    it.each([
      ['ends', 'exit 0'],
      ['takes too long', 'sleep 30'],
    ])('stops a child that detached itself when the script %s', async (_name, ending) => {
      const scripts = new ProjectScripts(localEnvironments(), h.env.home, () => 1, 3_000);
      const child = `require('node:child_process').spawn(process.execPath, ['-e', 'require("node:fs").writeFileSync("child.pid", String(process.pid)); setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' }).unref()`;
      await h.approve(
        'setup',
        `'${process.execPath}' -e '${child.replaceAll("'", `'\\''`)}'\nwhile [ ! -s child.pid ]; do sleep 0.1; done\n${ending}\n`,
      );
      await scripts.run(recordOf(h.repo, h.repo), 'setup', {});
      const pid = Number(readFileSync(join(h.repo, 'child.pid'), 'utf8'));
      expect(pid).toBeGreaterThan(0);
      expect(() => process.kill(pid, 0)).toThrow();
    });

    it('undoes the worktree when setup is cancelled', async () => {
      await h.approve('setup', 'touch started\nsleep 30\n');
      const controller = new AbortController();
      const acquiring = h.service.acquire(
        { projectId: PROJECT_ID, sessionId: SESSION_ID, threadId: 't1', threadTitle: 'x', changesNothing: false },
        { signal: controller.signal, onStep: (step) => step === 'setup' && controller.abort() },
      );
      await expect(acquiring).rejects.toMatchObject({ code: 'worktree.cancelled' });
      expect(h.storedRecords()).toEqual([]);
      expect(registeredPaths(h.repo)).toEqual([h.repo]);
      expect(branches(h.repo)).toEqual(['main']);
    });
  });

  it('stops a running setup when the app closes, and recovers after the next start', async () => {
    await h.approve('setup', 'sleep 30\n');
    const acquiring = h.service.acquire(
      { projectId: PROJECT_ID, sessionId: SESSION_ID, threadId: 't1', threadTitle: 'x', changesNothing: false },
      { onStep: (step) => step === 'setup' && h.service.dispose() },
    );
    await expect(acquiring).rejects.toMatchObject({ code: 'worktree.cancelled' });
    h.restart();
    await h.service.recover(PROJECT_ID);
    expect(h.storedRecords()).toEqual([]);
    expect(registeredPaths(h.repo)).toEqual([h.repo]);
  });

  it('leaves an unfinished worktree to the next start when the environment is gone at quitting', async () => {
    await h.approve('setup', 'sleep 30\n');
    const acquiring = h.service.acquire(
      { projectId: PROJECT_ID, sessionId: SESSION_ID, threadId: 't1', threadTitle: 'x', changesNothing: false },
      {
        onStep: (step) => {
          if (step !== 'setup') return;
          h.service.dispose();
          vi.spyOn(h.service.git, 'run').mockRejectedValue(new Error('environment local does not exist'));
        },
      },
    );
    await expect(acquiring).rejects.toThrow();
    expect(h.storedRecords()).toMatchObject([{ state: 'preparing', operation: { kind: 'create' } }]);
    h.restart();
    await h.service.recover(PROJECT_ID);
    expect(h.storedRecords()).toEqual([]);
    expect(registeredPaths(h.repo)).toEqual([h.repo]);
  });

  describe('cleanup', () => {
    it('never runs before the check, and runs before a removal', async () => {
      await h.approve('cleanup', `echo "$KIMI_WORKTREE_PATH" >> '${join(h.env.root, 'cleaned')}'\nrm -f notes.md\n`);
      const first = await h.worktree('t1');
      write(first.path, 'notes.md', 'mine\n');
      await h.finish('t1');
      const refused = await h.service.remove(PROJECT_ID, [first.worktreeId], { allow: 'unmerged' });
      expect(refused[0]).toMatchObject({ removed: false });
      expect(readFileSync(join(first.path, 'notes.md'), 'utf8')).toBe('mine\n');
      expect(existsSync(join(h.env.root, 'cleaned'))).toBe(false);

      const removed = await h.service.remove(PROJECT_ID, [first.worktreeId], { allow: 'files' });
      expect(removed[0]).toMatchObject({ removed: true });
      expect(readFileSync(join(removed[0]!.savedTo!, 'files/notes.md'), 'utf8')).toBe('mine\n');
      expect(readFileSync(join(h.env.root, 'cleaned'), 'utf8').trim()).toBe(first.path);
    });

    it('keeps the worktree when it fails; a second request removes it without cleanup', async () => {
      await h.approve('cleanup', 'echo cannot stop the database\nexit 1\n');
      const { worktreeId, path } = await h.worktree('t1');
      await h.finish('t1');
      expect((await h.service.remove(PROJECT_ID, [worktreeId], { allow: 'nothing' }))[0]).toMatchObject({
        removed: false,
        error: expect.stringContaining('cleanup script failed'),
      });
      expect(existsSync(path)).toBe(true);
      expect(await h.record(worktreeId)).toMatchObject({
        state: 'kept',
        cleanup: { status: 'failed', exitCode: 1, outputTail: 'cannot stop the database' },
      });
      expect((await h.service.remove(PROJECT_ID, [worktreeId], { allow: 'nothing' }))[0]).toMatchObject({ removed: true });
    });

    it('keeps the worktree when the script itself writes something new', async () => {
      await h.approve('cleanup', 'echo surprise > report.txt\n');
      const { worktreeId, path } = await h.worktree('t1');
      await h.finish('t1');
      expect((await h.service.remove(PROJECT_ID, [worktreeId], { allow: 'nothing' }))[0]).toMatchObject({ removed: false });
      expect(existsSync(join(path, 'report.txt'))).toBe(true);
      expect(registeredPaths(h.repo)).toContain(path);
    });
  });
});
