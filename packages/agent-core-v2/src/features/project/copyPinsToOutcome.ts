import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'pathe';

import { changeOutcome } from './outcomeFiles';
import { listPins } from './pinnedFiles';
import type { IProjectStoreService } from './projectStore';

const copying = new Map<string, Promise<void>>();

/** Temporary, will be removed before the PR is merged: copies what was pinned before the outcome folder existed into it, once per project. */
export async function copyPinsToOutcome(store: IProjectStoreService, projectId: string): Promise<void> {
  const mark = join(store.pathsOf(projectId).approvalsDir, 'pins-copied.json');
  const run = copying.get(mark) ?? copyOnce(store, projectId, mark).catch(() => undefined).finally(() => copying.delete(mark));
  copying.set(mark, run);
  await run;
}

async function copyOnce(store: IProjectStoreService, projectId: string, mark: string): Promise<void> {
  if (await stat(mark).then(() => true, () => false)) return;
  const pins = await listPins(store, projectId);
  if (pins.length === 0) return;
  const pinnedAts = new Map<string, number>();
  for (const { path, worktree, note, threadId, pinnedAt, missing } of pins.toReversed()) {
    if (missing === true) continue;
    const name = pinnedAts.has(`${threadId}/${basename(path)}`) ? `${basename(dirname(path))} ${basename(path)}` : basename(path);
    pinnedAts.set(`${threadId}/${name}`, pinnedAt);
    await changeOutcome(store, projectId, { by: threadId, folder: worktree, add: [{ path, name, note }], remove: [], userAskedFor: () => true })
      .catch(() => undefined);
  }
  const file = join(dirname(mark), 'outcome.json');
  const records = JSON.parse(await readFile(file, 'utf8').catch(() => '{"entries":[]}')) as { entries: { by: string; wanted: string; addedAt: number }[] };
  const entries = records.entries.map((entry) => ({ ...entry, addedAt: pinnedAts.get(`${entry.by}/${entry.wanted}`) ?? entry.addedAt }));
  await mkdir(dirname(mark), { recursive: true });
  await writeFile(file, `${JSON.stringify({ ...records, entries }, null, 2)}\n`, 'utf8');
  await writeFile(mark, `${JSON.stringify({ at: Date.now() })}\n`, 'utf8');
}
