export interface SkillMenuOrderEntry {
  readonly name: string;
  readonly source?: string;
  readonly workspaceDir?: string;
}

const SOURCE_RANKS: ReadonlyMap<string, number> = new Map([
  ['project', 0],
  ['user', 1],
  ['extra', 1],
  ['plugin', 2],
  ['builtin', 3],
]);

const UNKNOWN_SOURCE_RANK = 4;

export function sortSkillsForMenu<T>(
  items: readonly T[],
  toEntry: (item: T) => SkillMenuOrderEntry,
  currentDir: string | undefined,
): T[] {
  const entries = items.map((item) => ({ item, entry: toEntry(item) }));
  const mainFolder = currentDir === undefined
    ? undefined
    : findMainProjectFolder(entries.map(({ entry }) => entry), normalizeDir(currentDir));
  return entries
    .map(({ item, entry }) => {
      const folder = entry.source === 'project' && entry.workspaceDir !== undefined
        ? normalizeDir(entry.workspaceDir)
        : '';
      return {
        item,
        name: entry.name,
        sourceRank: SOURCE_RANKS.get(entry.source ?? '') ?? UNKNOWN_SOURCE_RANK,
        folderRank: folder !== '' && folder === mainFolder ? 0 : 1,
        folderName: folder.slice(folder.lastIndexOf('/') + 1),
        folder,
      };
    })
    .toSorted((a, b) =>
      a.sourceRank - b.sourceRank ||
      a.folderRank - b.folderRank ||
      a.folderName.localeCompare(b.folderName) ||
      a.folder.localeCompare(b.folder) ||
      a.name.localeCompare(b.name),
    )
    .map(({ item }) => item);
}

function findMainProjectFolder(
  entries: readonly SkillMenuOrderEntry[],
  currentDir: string,
): string | undefined {
  if (currentDir === '') return undefined;
  let main: string | undefined;
  for (const entry of entries) {
    if (entry.source !== 'project' || entry.workspaceDir === undefined) continue;
    const folder = normalizeDir(entry.workspaceDir);
    if (folder === '' || (main !== undefined && folder.length <= main.length)) continue;
    if (currentDir === folder || currentDir.startsWith(`${folder}/`)) main = folder;
  }
  return main;
}

function normalizeDir(dir: string): string {
  const slashed = dir.replaceAll('\\', '/').replace(/\/+$/, '');
  return /^[A-Za-z]:/.test(slashed) ? slashed.toLowerCase() : slashed;
}
