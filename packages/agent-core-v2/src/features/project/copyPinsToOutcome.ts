import { mkdir, stat, writeFile } from 'node:fs/promises';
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
  const seen = new Set<string>();
  for (const { path, note, threadId, missing } of pins.toReversed()) {
    if (missing === true) continue;
    const taken = seen.has(`${threadId}/${basename(path)}`);
    seen.add(`${threadId}/${basename(path)}`);
    const name = taken ? `${basename(dirname(path))} ${basename(path)}` : basename(path);
    await changeOutcome(store, projectId, { by: threadId, folder: dirname(path), add: [{ path, name, note }], remove: [], userAskedFor: () => true })
      .catch(() => undefined);
  }
  await mkdir(dirname(mark), { recursive: true });
  await writeFile(mark, `${JSON.stringify({ at: Date.now() })}\n`, 'utf8');
}
