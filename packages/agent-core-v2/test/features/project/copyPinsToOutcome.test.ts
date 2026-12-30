import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'pathe';
import { expect, test as base } from 'vitest';

import { IProjectStoreService } from '#/features/project/projectStore';

import { projectEngineFixtures, type ProjectEngineFixtures } from './projectEngine';

const test = base.extend<ProjectEngineFixtures>(projectEngineFixtures());

test('what an earlier version pinned is copied into the outcome folder once, and nothing else changes', async ({ open }) => {
  const engine = await open();
  const store = engine.get(IProjectStoreService);
  const { approvalsDir, outcomeDir, outputsDir } = store.pathsOf(engine.projectId);
  const { workspace, home } = engine.home;
  const files = [join(outputsDir, 'report.md'), join(workspace, 'site', 'index.html'), join(workspace, 'docs', 'report.md'), join(home, 'tree', 'plan.md')];
  for (const file of files) {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, file);
  }
  const pin = (id: string, path: string, more = {}) => ({ id, threadId: 't1', path, pinnedAt: Number(id), ...more });
  const pins = [
    pin('1', files[0]!, { note: 'The report' }), pin('2', join(workspace, 'site')), pin('3', files[2]!),
    pin('4', 'plan.md', { worktree: join(home, 'tree'), threadId: 't2' }), pin('5', join(workspace, 'gone.md')),
  ];
  await mkdir(approvalsDir, { recursive: true });
  await writeFile(join(approvalsDir, 'pinned-files.json'), JSON.stringify({ pins }));

  const [snapshot] = await Promise.all([store.getSnapshot(engine.projectId), store.getSnapshot(engine.projectId)]);
  expect(snapshot!.outcome.map(({ name, by, note, kind, addedAt, copiedFrom }) => [name, by, note, kind, addedAt, copiedFrom]).toSorted()).toEqual([
    ['docs report.md', 't1', undefined, 'file', 3, 'docs/report.md'],
    ['plan.md', 't2', undefined, 'file', 4, 'plan.md'],
    ['report.md', 't1', 'The report', 'file', 1, 'outputs/report.md'],
    ['site', 't1', undefined, 'folder', 2, 'site'],
  ]);
  for (const file of files) expect(await readFile(file, 'utf8')).toBe(file);

  await rm(join(outcomeDir, 'report.md'));
  await engine.restart();
  await engine.get(IProjectStoreService).getSnapshot(engine.projectId);
  expect((await readdir(outcomeDir)).toSorted()).toEqual(['docs report.md', 'plan.md', 'site']);
});
