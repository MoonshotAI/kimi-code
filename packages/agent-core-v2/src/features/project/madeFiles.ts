import { stat } from 'node:fs/promises';

import { OUTCOME_FILE_ID_PREFIX } from './outcomeFiles';
import { listPins, PIN_FILE_ID_PREFIX } from './pinnedFiles';
import { listFolder, resolveInEntry } from './projectFolders';
import type { IProjectStoreService } from './projectStore';
import type { ProjectFolderEntry } from './projectTypes';

const OUTPUT_ID_PREFIX = 'output:';

/** The file or folder behind an entry of the outcome folder, a pin or a subfolder of outputs/; undefined for other ids. */
async function madeRoot(
  store: IProjectStoreService,
  projectId: string,
  fileId: string,
): Promise<{ readonly root: string; readonly folder: boolean } | undefined> {
  if (fileId.startsWith(PIN_FILE_ID_PREFIX)) {
    const pin = (await listPins(store, projectId)).find((entry) => entry.id === fileId.slice(PIN_FILE_ID_PREFIX.length));
    return pin === undefined || pin.missing === true ? undefined : { root: pin.path, folder: pin.kind === 'folder' };
  }
  const { outcomeDir, outputsDir } = store.pathsOf(projectId);
  const inOutcome = fileId.startsWith(OUTCOME_FILE_ID_PREFIX);
  if (!inOutcome && !fileId.startsWith(OUTPUT_ID_PREFIX)) return undefined;
  const place = fileId.slice((inOutcome ? OUTCOME_FILE_ID_PREFIX : OUTPUT_ID_PREFIX).length);
  const root = await resolveInEntry(inOutcome ? outcomeDir : outputsDir, place).catch(() => undefined);
  const info = root === undefined ? undefined : await stat(root).catch(() => undefined);
  if (root === undefined || info === undefined) return undefined;
  return info.isDirectory() || inOutcome ? { root, folder: info.isDirectory() } : undefined;
}

export async function listMadeFolder(
  store: IProjectStoreService,
  projectId: string,
  fileId: string,
  subPath: string | undefined,
): Promise<readonly ProjectFolderEntry[] | undefined> {
  const made = await madeRoot(store, projectId, fileId);
  if (made === undefined || !made.folder) return undefined;
  return listFolder(made.root, subPath);
}

/** The file behind such an id, or the file at `subPath` inside its folder, and the folder it may not leave. */
export async function resolveMadeFile(
  store: IProjectStoreService,
  projectId: string,
  fileId: string,
  subPath: string | undefined,
): Promise<{ readonly root: string; readonly target: string } | undefined> {
  const made = await madeRoot(store, projectId, fileId);
  if (made === undefined) return undefined;
  if (!made.folder) return subPath === undefined ? { root: made.root, target: made.root } : undefined;
  return { root: made.root, target: await resolveInEntry(made.root, subPath) };
}
