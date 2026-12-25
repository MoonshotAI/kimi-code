import { mkdir, mkdtemp, readdir, readFile, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'pathe';
import { afterEach, describe, expect, it } from 'vitest';

import { changeOutcome, deleteFromOutcome, listOutcome, OUTCOME_LIMIT, type OutcomeItem, type OutcomeRequest } from '#/features/project/outcomeFiles';
import type { IProjectStoreService } from '#/features/project/projectStore';

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function setUp() {
  const root = await mkdtemp(join(tmpdir(), 'outcome-'));
  roots.push(root);
  const [main, closed, projectsDir] = [join(root, 'main'), join(root, 'main', 'closed'), join(root, 'projects')];
  const rootDir = join(projectsDir, 'p1');
  const outcomeDir = join(rootDir, 'outcome');
  await Promise.all([closed, join(rootDir, 'memory'), join(projectsDir, 'p2')].map((dir) => mkdir(dir, { recursive: true })));
  const store = {
    projectsDir,
    pathsOf: () => ({ rootDir, outcomeDir, outputsDir: join(rootDir, 'outputs'), approvalsDir: join(root, 'approvals', 'projects', 'p1') }),
    get: async () => ({ workspacePath: main, revokedPaths: [closed] }),
    notifyChange: () => {},
  } as unknown as IProjectStoreService;
  const change = (patch: Partial<OutcomeRequest>) =>
    changeOutcome(store, 'p1', { by: 't1', folder: main, add: [], remove: [], userAskedFor: () => false, ...patch });
  const add = (by: string, ...items: OutcomeItem[]) => change({ by, add: items });
  const names = async () => (await readdir(outcomeDir)).toSorted();
  return { store, root, main, closed, rootDir, projectsDir, outcomeDir, change, add, names };
}

const refusal = (result: Awaited<ReturnType<typeof changeOutcome>>): string => (result.ok ? '' : result.message);

describe('the outcome folder', () => {
  it('takes a copy of a file or folder, or a text, and names who added it', async () => {
    const { store, main, outcomeDir, add, names } = await setUp();
    await mkdir(join(main, 'site', 'img'), { recursive: true });
    await writeFile(join(main, 'site', 'index.html'), 'hello');
    await writeFile(join(main, 'site', 'img', 'a.svg'), 'a');
    await writeFile(join(main, 'site', '.env'), 'secret');
    await symlink(join(main, '..'), join(main, 'site', 'out'));
    await mkdir(join(main, 'docs'));
    await writeFile(join(main, 'docs', 'report.md'), 'one');
    const result = await add('t1', { path: 'docs/report.md', note: 'The report' }, { path: 'site' }, { name: 'plan.md', content: '# Plan' });
    expect(result).toMatchObject({ ok: true, added: [
      { name: 'report.md', replaced: false, copiedFrom: 'docs/report.md' },
      { name: 'site', kind: 'folder', leftOut: 2, copiedFrom: 'site', fileCount: 2, size: 6 },
      { name: 'plan.md', writtenAsText: true },
    ] });
    await rm(main, { recursive: true });
    expect(await readFile(join(outcomeDir, 'report.md'), 'utf8')).toBe('one');
    expect(await readFile(join(outcomeDir, 'plan.md'), 'utf8')).toBe('# Plan');
    expect((await readdir(join(outcomeDir, 'site'), { recursive: true })).toSorted()).toEqual(['img', join('img', 'a.svg'), 'index.html']);
    expect(await names()).toEqual(['plan.md', 'report.md', 'site']);
    await writeFile(join(outcomeDir, 'mine.txt'), 'x');
    expect((await listOutcome(store, 'p1')).map(({ name, by, note }) => [name, by, note]).toSorted()).toEqual([
      ['mine.txt', undefined, undefined], ['plan.md', 't1', undefined], ['report.md', 't1', 'The report'], ['site', 't1', undefined],
    ]);
  });

  it('replaces an own copy, and gives a name that another one has a number', async () => {
    const { outcomeDir, change, add, names } = await setUp();
    const first = await add('t1', { name: 'report.md', content: 'one', note: 'First' });
    expect(await add('t2', { name: 'Report.md', content: 'other' })).toMatchObject({ ok: true, added: [{ name: 'Report 2.md' }] });
    expect(await add('t1', { name: 'report.md', content: 'two' })).toMatchObject({ added: [{ name: 'report.md', note: 'First', replaced: true, addedAt: first.ok && first.added[0]!.addedAt, replacedAt: expect.any(Number) }] });
    expect(await add('t2', { name: 'Report.md', content: 'again' })).toMatchObject({ added: [{ name: 'Report 2.md', replaced: true }] });
    expect(await names()).toEqual(['Report 2.md', 'report.md']);
    expect(await readFile(join(outcomeDir, 'report.md'), 'utf8')).toBe('two');
    expect(await change({ by: 't2', remove: ['report.md', 'Report 2.md'] })).toMatchObject({ removed: ['Report 2.md'], notFound: ['report.md'], own: [] });
    expect(await names()).toEqual(['report.md']);
  });

  it('holds at most five results of each sub-session, and changes nothing in a call that would exceed that', async () => {
    const { change, add, names } = await setUp();
    const texts = (from: number, count: number) => Array.from({ length: count }, (_, index) => ({ name: `${String(from + index)}.md`, content: 'x' }));
    expect((await add('t1', ...texts(0, OUTCOME_LIMIT))).ok).toBe(true);
    expect(refusal(await add('t1', ...texts(1, OUTCOME_LIMIT)))).toMatch(/at most 5 results.*leave you with 6/s);
    expect(await names()).toHaveLength(OUTCOME_LIMIT);
    expect((await add('t2', ...texts(9, 1))).ok).toBe(true);
    expect((await change({ add: texts(7, 1), remove: ['0.md'] })).ok).toBe(true);
    expect(await names()).toEqual(['1.md', '2.md', '3.md', '4.md', '7.md', '9.md']);
  });

  it('refuses what may not be shown, what is too large and unclear input', async () => {
    const { root, main, closed, rootDir, projectsDir, add, names } = await setUp();
    const secret = join(root, 'secret.txt');
    const memory = join(rootDir, 'memory', 'MEMORY.md');
    const approval = join(root, 'approvals', 'projects', 'p1', 'setup.sh');
    await mkdir(join(approval, '..'), { recursive: true });
    for (const path of [secret, memory, approval, join(projectsDir, 'p2', 'project.json'), join(closed, 'a.md'), join(main, '.env')]) await writeFile(path, 'x');
    await symlink(secret, join(main, 'link.txt'));
    await writeFile(join(main, 'big.bin'), '');
    await truncate(join(main, 'big.bin'), 201 * 1024 * 1024);
    for (const path of [secret, memory, approval, join(projectsDir, 'p2'), closed, 'link.txt', 'closed/a.md']) {
      expect(refusal(await add('t1', { path })), path).toContain('Only files there can go into Outcome');
    }
    expect(refusal(await add('t1', { path: '.env', name: 'env.txt' }))).toContain('is hidden');
    expect(refusal(await add('t1', { path: 'nothing.md' }))).toContain('does not exist');
    expect(refusal(await add('t1', { path: 'big.bin' }))).toMatch(/too large for Outcome, which takes at most 200 MB/);
    expect(refusal(await add('t1', { name: '../x.md', content: 'x' }))).toContain('is not a file name');
    expect(refusal(await add('t1', { content: 'x' }))).toContain('is not a file name');
    expect(refusal(await add('t1', { name: 'x.md' }))).toContain('Give either the `path`');
    expect(refusal(await add('t1', { name: 'x.md', content: 'a' }, { name: 'X.md', content: 'b' }))).toContain('Two results are called X.md');
    expect(await names()).toEqual([]);
    expect(await add('t1', { path: main, name: basename(main) })).toMatchObject({ ok: false });
  });

  it('keeps what the user deleted away, unless the user asks for it', async () => {
    const { store, change, add, names } = await setUp();
    await add('t1', { name: 'report.md', content: 'x' });
    expect(await deleteFromOutcome(store, 'p1', '../outcome')).toBe(false);
    expect(await deleteFromOutcome(store, 'p1', 'report.md')).toBe(true);
    expect(await names()).toEqual([]);
    const again = { add: [{ name: 'report.md', content: 'y' }] };
    expect(refusal(await change(again))).toContain('The user took report.md out of Outcome');
    expect((await change({ ...again, by: 't2' })).ok).toBe(true);
    expect((await change({ ...again, userAskedFor: () => true })).ok).toBe(true);
    expect((await change(again)).ok).toBe(true);
  });
});
