import { basename, nativePath, pathRelativeTo } from '../../core/lib';

function isAbsoluteFsPath(path: string): boolean {
  return path.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(path) || path.startsWith('\\\\');
}

export function absoluteFilePath(args: { path: string; cwd?: string }): string {
  if (/^[\\/](?![\\/])/.test(args.path) && args.cwd) {
    const root =
      /^([a-zA-Z]:)[\\/]/.exec(args.cwd)?.[1] ??
      /^((?:\\\\|\/\/)[^\\/]+[\\/][^\\/]+)(?=[\\/]|$)/.exec(args.cwd)?.[1];
    if (root !== undefined) return nativePath(`${root}${args.path}`);
  }
  const cwd = isAbsoluteFsPath(args.path) || !args.cwd ? '' : args.cwd;
  return nativePath(cwd ? (/[/\\]$/.test(cwd) ? `${cwd}${args.path}` : `${cwd}/${args.path}`) : args.path);
}

export function displayFilePath(args: { path: string; cwd?: string }): string {
  return stripLeadingSlash(absoluteFilePath(args));
}

export function stripLeadingSlash(path: string): string {
  return path.startsWith('/') ? path.slice(1) : path;
}

export interface PathFolder {
  readonly path: string;
  readonly name?: string;
}

export function shortFilePath(path: string, folders: readonly PathFolder[]): string {
  let best: { readonly rel: string; readonly folder: PathFolder } | undefined;
  for (const folder of folders) {
    const rel = pathRelativeTo(path, folder.path);
    if (rel !== null && (best === undefined || folder.path.length > best.folder.path.length)) best = { rel, folder };
  }
  if (best === undefined) return path;
  return best.folder.name === undefined ? best.rel : `${best.folder.name}/${best.rel}`;
}

export function projectFolders(
  mainFolder: string | undefined,
  paths: { readonly outcomeDir?: string; readonly outputsDir: string; readonly memoryDir: string } | undefined,
  threads: readonly { readonly workspace?: { readonly kind: string; readonly path: string } }[],
): PathFolder[] {
  const folders: PathFolder[] = [];
  if (mainFolder) folders.push({ path: mainFolder, name: basename(mainFolder) });
  for (const thread of threads) {
    if (thread.workspace?.kind === 'worktree' || thread.workspace?.kind === 'folder') folders.push({ path: thread.workspace.path, name: basename(thread.workspace.path) });
  }
  if (paths?.outcomeDir !== undefined) folders.push({ path: paths.outcomeDir, name: 'outcome' });
  if (paths !== undefined) folders.push({ path: paths.outputsDir, name: 'outputs' }, { path: paths.memoryDir, name: 'memory' });
  return folders;
}

export function foldersOfReader(own: string | undefined, folders: readonly PathFolder[]): PathFolder[] {
  return own ? [{ path: own }, ...folders.filter((folder) => folder.path !== own)] : [...folders];
}
