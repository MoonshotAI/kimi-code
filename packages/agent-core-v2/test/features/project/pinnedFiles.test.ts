import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'pathe';
import { afterEach, describe, expect, it } from 'vitest';

import { changeThreadPins, listPins, PIN_LIMIT, unpinByUser, type PinFilesRequest } from '#/features/project/pinnedFiles';
import type { IProjectStoreService } from '#/features/project/projectStore';

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function setUp() {
  const root = await mkdtemp(join(tmpdir(), 'pins-'));
  roots.push(root);
  const main = join(root, 'main');
  const worktree = join(root, 'worktree');
  const projectRoot = join(root, 'projects', 'p1');
  const outputsDir = join(projectRoot, 'outputs');
  await Promise.all([main, worktree, outputsDir, join(projectRoot, 'memory')].map((dir) => mkdir(dir, { recursive: true })));
  const store = {
    pathsOf: () => ({
      rootDir: projectRoot,
      outputsDir,
      memoryDir: join(projectRoot, 'memory'),
      approvalsDir: join(root, 'approvals', 'projects', 'p1'),
    }),
    get: async () => ({ workspacePath: main }),
    notifyChange: () => {},
  } as unknown as IProjectStoreService;
  const request = (patch: Partial<PinFilesRequest>): PinFilesRequest => ({
    threadId: 't1',
    folder: main,
    worktree: undefined,
    pin: [],
    unpin: [],
    userAskedFor: () => false,
    ...patch,
  });
  return { store, main, worktree, outputsDir, projectRoot, request };
}

describe('pinned files', () => {
  it('keeps at most five pins per thread and pins nothing from a call that would exceed that', async () => {
    const { store, outputsDir, request } = await setUp();
    const names = Array.from({ length: PIN_LIMIT + 1 }, (_, index) => `report-${String(index)}.md`);
    await Promise.all(names.map((name) => writeFile(join(outputsDir, name), name)));
    const first = await changeThreadPins(store, 'p1', request({ pin: names.slice(0, PIN_LIMIT).map((name) => ({ path: join(outputsDir, name) })) }));
    expect(first.ok).toBe(true);
    const sixth = await changeThreadPins(store, 'p1', request({ pin: [{ path: join(outputsDir, names[PIN_LIMIT]!) }] }));
    expect(sixth.ok).toBe(false);
    expect(sixth.ok ? '' : sixth.message).toMatch(/at most 5 pins/);
    expect(await listPins(store, 'p1')).toHaveLength(PIN_LIMIT);
    const again = await changeThreadPins(store, 'p1', request({ pin: [{ path: join(outputsDir, names[0]!), note: 'The final report' }] }));
    expect(again.ok).toBe(true);
    expect((await listPins(store, 'p1')).find((pin) => pin.name === names[0])?.note).toBe('The final report');
  });

  it('refuses hidden files and the project settings, and keeps what the user unpinned away from the thread', async () => {
    const { store, main, projectRoot, request } = await setUp();
    await writeFile(join(main, '.env'), 'x');
    await writeFile(join(projectRoot, 'memory', 'MEMORY.md'), 'x');
    await writeFile(join(main, 'report.md'), 'x');
    expect((await changeThreadPins(store, 'p1', request({ pin: [{ path: '.env' }] }))).ok).toBe(false);
    expect((await changeThreadPins(store, 'p1', request({ pin: [{ path: join(projectRoot, 'memory', 'MEMORY.md') }] }))).ok).toBe(false);
    expect((await changeThreadPins(store, 'p1', request({ pin: [{ path: 'report.md' }] }))).ok).toBe(true);
    const [pin] = await listPins(store, 'p1');
    expect(await unpinByUser(store, 'p1', pin!.id)).toBe(true);
    const refused = await changeThreadPins(store, 'p1', request({ pin: [{ path: 'report.md' }] }));
    expect(refused.ok ? '' : refused.message).toMatch(/user removed the pin/);
    const asked = await changeThreadPins(store, 'p1', request({ pin: [{ path: 'report.md' }], userAskedFor: () => true }));
    expect(asked.ok).toBe(true);
  });

  it('finds a pin of a worktree in the main folder once the worktree is gone', async () => {
    const { store, main, worktree, request } = await setUp();
    await mkdir(join(worktree, 'docs'), { recursive: true });
    await writeFile(join(worktree, 'docs', 'plan.md'), 'x');
    const result = await changeThreadPins(store, 'p1', request({ folder: worktree, worktree, pin: [{ path: 'docs/plan.md' }] }));
    expect(result.ok).toBe(true);
    expect((await listPins(store, 'p1'))[0]?.path).toBe(join(worktree, 'docs', 'plan.md'));
    await mkdir(join(main, 'docs'), { recursive: true });
    await writeFile(join(main, 'docs', 'plan.md'), 'merged');
    await rm(worktree, { recursive: true, force: true });
    const [pin] = await listPins(store, 'p1');
    expect(pin?.path).toBe(join(main, 'docs', 'plan.md'));
    expect(pin?.missing).toBeUndefined();
  });
});
