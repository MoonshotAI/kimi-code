import { win32 } from 'node:path';

export interface PackageManagerCommand {
  readonly command: string;
  readonly args: readonly string[];
  readonly shell: boolean;
  readonly cwd: string | undefined;
}

export function packageManagerCommand(
  resolved: string,
  args: readonly string[],
  platform: NodeJS.Platform,
): PackageManagerCommand {
  if (platform !== 'win32') return { command: resolved, args, shell: false, cwd: undefined };
  const folderOutsideWorkspace = win32.dirname(resolved);
  return { command: [`"${resolved}"`, ...args].join(' '), args: [], shell: true, cwd: folderOutsideWorkspace };
}
