import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { createGitRepository, gitOutput, until } from '@moonshot-ai/testkit/fixtures';
import { bash, held, say, write, type FakeModel } from '@moonshot-ai/testkit/model';
import { expect, test as base, vi } from 'vitest';

import { ISessionManager } from '#/app/sessionManager/sessionManager';
import { IProjectStoreService } from '#/features/project/projectStore';
import type { ProjectThreadRecord } from '#/features/project/projectTypes';
import { IProjectWorktreeService } from '#/features/project/projectWorktrees';
import { ProjectWorktreeService } from '#/features/project/worktree/projectWorktreeService';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';

import { projectEngineFixtures, type ProjectEngine, type ProjectEngineFixtures } from '../projectEngine';

const test = base.extend<ProjectEngineFixtures>(projectEngineFixtures());

const COMMIT = "git add -A && git -c user.email=t@example.com -c user.name=Thread commit -qm 'thread work'";

async function openRepository(open: ProjectEngineFixtures['open'], model: FakeModel): Promise<ProjectEngine> {
  const engine = await open();
  await createGitRepository(engine.home.workspace, { files: { 'app.txt': 'one\n' } });
  model.lane('main').unscripted({ reply: say('Noted.') });
  return engine;
}

const coordinatorIdle = (engine: ProjectEngine) =>
  until('the coordinator is idle', async () => (await engine.loop(MAIN_AGENT_ID)).canDispatchImmediately());

function worktreePath(thread: ProjectThreadRecord): string {
  if (thread.workspace?.kind !== 'worktree') throw new Error(`${thread.title} has no worktree`);
  return thread.workspace.path;
}

test('W-12: moving the coordinator leaves threads in their worktrees', async ({ open, model }) => {
  const engine = await openRepository(open, model);
  engine.lane('Unmoved').script(say('Done.'), write({ path: 'after-move.txt', content: 'x\n' }), say('Written.'));
  const { id } = await engine.create('Unmoved', { worktree: true });
  const path = worktreePath(await engine.untilStatus(id, 'idle'));
  // The report follows the status: the coordinator is only idle for good after its turn about it.
  await model.lane('main').waitForRequest(0);
  await coordinatorIdle(engine);
  const target = join(engine.home.root, 'moved-workspace');
  gitOutput(engine.home.workspace, 'worktree', 'add', '-q', '-b', 'moved', target);

  engine.session = await engine.get(ISessionManager).move({ sessionId: engine.sessionId, workDir: target });
  await engine.prompt(id, 'write-after-move');
  await engine.lane('Unmoved').waitForRequest(2);

  expect(worktreePath(await engine.untilStatus(id, 'idle'))).toBe(path);
  expect(existsSync(join(path, 'after-move.txt'))).toBe(true);
  expect(existsSync(join(target, 'after-move.txt'))).toBe(false);
  await coordinatorIdle(engine);
});

test('W-18: low disk frees spares first, then the thread waits until the user makes room', async ({ open, model }) => {
  const engine = await openRepository(open, model);
  engine.lane('Reader').script(say('Done.'));
  engine.lane('Worker').script(bash(`echo two > app.txt && ${COMMIT}`), say('Done.'));
  engine.lane('Editor').script(write({ path: 'n.txt', content: 'n\n' }), say('Done.'));
  const finished: ProjectThreadRecord[] = [];
  for (const title of ['Reader', 'Worker', 'Editor']) {
    const { id } = await engine.create(title, { worktree: true });
    finished.push(await engine.untilStatus(id, 'idle'));
  }
  for (const { id } of finished) await engine.threads.configure(id, { status: 'done' });
  const worktrees = engine.get(IProjectWorktreeService);
  await until('all three are released', async () =>
    (await worktrees.list(engine.projectId)).every(({ state }) => state === 'kept' || state === 'spare'),
  );
  const [spare, unmerged, unsaved] = finished.map(worktreePath) as [string, string, string];
  await engine.get(IProjectStoreService).update(engine.projectId, { worktree: { reuse: false } });
  const freeBytes = vi.spyOn(ProjectWorktreeService.prototype, 'readFreeBytes').mockResolvedValue(1);

  engine.lane('Waiting').script(held('waiting', say('Done.')));
  const { id } = await engine.create('Waiting', { worktree: true });
  const waiting = await engine.untilStatus(id, 'queued');

  expect(waiting.waitReason).toMatchObject({ kind: 'disk' });
  expect(waiting.workspace?.kind).not.toBe('main');
  expect([existsSync(spare), existsSync(unmerged), existsSync(unsaved)]).toEqual([false, true, true]);
  expect(engine.lane('Waiting').requests()).toEqual([]);

  freeBytes.mockRestore();
  const [kept] = (await worktrees.list(engine.projectId)).filter(({ path }) => path === unmerged);
  await worktrees.remove(engine.projectId, [kept!.id], { allow: 'unmerged' });
  await model.hold('waiting').reached();
  expect(existsSync(worktreePath(engine.thread(id)))).toBe(true);
  model.hold('waiting').release();
  await engine.untilStatus(id, 'idle');
  await coordinatorIdle(engine);
});
