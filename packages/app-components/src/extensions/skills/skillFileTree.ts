import type { AppSkillFileEntry } from '@moonshot-ai/app-core/api';

export interface SkillFileTreeRow {
  path: string;
  name: string;
  kind: 'file' | 'directory';
  depth: number;
}

function parentOf(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash < 0 ? '' : path.slice(0, slash);
}

export function flattenSkillFileTree(
  entries: readonly AppSkillFileEntry[],
  expanded: ReadonlySet<string>,
): SkillFileTreeRow[] {
  const childrenOf = new Map<string, AppSkillFileEntry[]>();
  for (const entry of entries) {
    const parent = parentOf(entry.path);
    const list = childrenOf.get(parent);
    if (list === undefined) childrenOf.set(parent, [entry]);
    else list.push(entry);
  }
  const rows: SkillFileTreeRow[] = [];
  const visit = (parent: string, depth: number): void => {
    for (const entry of childrenOf.get(parent) ?? []) {
      const slash = entry.path.lastIndexOf('/');
      rows.push({
        path: entry.path,
        name: slash < 0 ? entry.path : entry.path.slice(slash + 1),
        kind: entry.kind,
        depth,
      });
      if (entry.kind === 'directory' && expanded.has(entry.path)) visit(entry.path, depth + 1);
    }
  };
  visit('', 0);
  return rows;
}

export function skillFileName(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash < 0 ? path : path.slice(slash + 1);
}

export function isMarkdownFile(path: string): boolean {
  return /\.(?:md|markdown)$/i.test(path);
}
