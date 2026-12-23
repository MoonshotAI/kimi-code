import type { ChangeFileSummary } from '@moonshot-ai/app-client/composables';

export interface FileKindOrder {
  testsLast: boolean;
  groupByFolder: boolean;
}

export function changeFileKindRank(file: Pick<ChangeFileSummary, 'path' | 'generated'>): number {
  if (file.generated) return 3;
  if (/\.(test|spec)\.[^/]+$/.test(file.path) || /(^|\/)__tests__\//.test(file.path)) return 2;
  if (/\.(md|mdx|txt|rst)$/i.test(file.path)) return 1;
  return 0;
}

function nameStart(path: string): number {
  return path.lastIndexOf('/', path.length - 2) + 1;
}

export function dirOfPath(path: string): string {
  return path.slice(0, Math.max(0, nameStart(path) - 1));
}

export function baseOfPath(path: string): string {
  return path.slice(nameStart(path));
}

export function orderChangeFiles(files: readonly ChangeFileSummary[], opts: FileKindOrder): ChangeFileSummary[] {
  return files.toSorted((a, b) => {
    if (opts.groupByFolder) {
      const diff = dirOfPath(a.path).localeCompare(dirOfPath(b.path));
      if (diff !== 0) return diff;
    }
    if (opts.testsLast) {
      const diff = changeFileKindRank(a) - changeFileKindRank(b);
      if (diff !== 0) return diff;
    }
    return a.path.localeCompare(b.path);
  });
}

export interface FuzzyFileMatch {
  file: ChangeFileSummary;
  indices: number[];
  score: number;
}

export function fuzzyMatchPath(query: string, path: string): { indices: number[]; score: number } | null {
  const q = query.trim().toLowerCase();
  if (!q) return { indices: [], score: 0 };
  const target = path.toLowerCase();
  const indices: number[] = [];
  let qi = 0;
  for (let i = 0; i < target.length && qi < q.length; i++) {
    if (target[i] === q[qi]) {
      indices.push(i);
      qi++;
    }
  }
  if (qi < q.length) return null;
  let score = 0;
  for (let k = 1; k < indices.length; k++) {
    if (indices[k] === indices[k - 1]! + 1) score += 2;
  }
  const baseStart = path.lastIndexOf('/') + 1;
  score += indices.filter((i) => i >= baseStart).length * 3;
  return { indices, score };
}

export function fuzzyFilterFiles(files: readonly ChangeFileSummary[], query: string, limit = 8): FuzzyFileMatch[] {
  const q = query.trim();
  if (!q) return files.slice(0, limit).map((file) => ({ file, indices: [], score: 0 }));
  const matches: FuzzyFileMatch[] = [];
  for (const file of files) {
    const hit = fuzzyMatchPath(q, file.path);
    if (hit) matches.push({ file, indices: hit.indices, score: hit.score });
  }
  return matches
    .toSorted((a, b) => b.score - a.score || a.file.path.length - b.file.path.length || a.file.path.localeCompare(b.file.path))
    .slice(0, limit);
}

export interface ChangeTreeRow {
  key: string;
  kind: 'dir' | 'file';
  depth: number;
  label: string;
  path: string;
  expanded?: boolean;
  file?: ChangeFileSummary;
}

interface TreeDir {
  dirs: Map<string, TreeDir>;
  files: ChangeFileSummary[];
}

export function buildChangeTreeRows(
  files: readonly ChangeFileSummary[],
  filter: string,
  collapsedDirs: ReadonlySet<string> = new Set(),
): ChangeTreeRow[] {
  const q = filter.trim().toLowerCase();
  const visible = q ? files.filter((f) => f.path.toLowerCase().includes(q)) : files;
  const root: TreeDir = { dirs: new Map(), files: [] };
  for (const file of visible.toSorted((a, b) => a.path.localeCompare(b.path))) {
    const dir = dirOfPath(file.path);
    let node = root;
    for (const part of dir === '' ? [] : dir.split('/')) {
      let child = node.dirs.get(part);
      if (!child) {
        child = { dirs: new Map(), files: [] };
        node.dirs.set(part, child);
      }
      node = child;
    }
    node.files.push(file);
  }

  const rows: ChangeTreeRow[] = [];
  const walk = (node: TreeDir, depth: number, prefix: string): void => {
    const dirEntries = [...node.dirs.entries()].toSorted((a, b) => a[0].localeCompare(b[0]));
    for (const [name, child] of dirEntries) {
      let label = name;
      let cur = child;
      let key = `${prefix}${name}`;
      while (cur.files.length === 0 && cur.dirs.size === 1) {
        const [nextName, nextChild] = [...cur.dirs.entries()][0]!;
        label += `/${nextName}`;
        key += `/${nextName}`;
        cur = nextChild;
      }
      const expanded = q !== '' || !collapsedDirs.has(key);
      rows.push({ key: `dir:${key}`, kind: 'dir', depth, label, path: key, expanded });
      if (expanded) walk(cur, depth + 1, `${key}/`);
    }
    for (const file of node.files) {
      rows.push({
        key: `file:${file.path}`,
        kind: 'file',
        depth,
        label: baseOfPath(file.path),
        path: file.path,
        file,
      });
    }
  };
  walk(root, 0, '');
  return rows;
}

export interface FileListSection {
  key: string;
  label: string;
  files: ChangeFileSummary[];
}

export function groupChangeFiles(files: readonly ChangeFileSummary[], groupByFolder: boolean, rootLabel: string): FileListSection[] {
  if (!groupByFolder) return [{ key: 'all', label: '', files: [...files] }];
  const sections: FileListSection[] = [];
  let currentDir: string | null = null;
  for (const file of files) {
    const dir = dirOfPath(file.path);
    if (dir !== currentDir) {
      currentDir = dir;
      sections.push({ key: `dir:${dir}`, label: dir ? `${dir}/` : rootLabel, files: [] });
    }
    sections[sections.length - 1]!.files.push(file);
  }
  return sections;
}
