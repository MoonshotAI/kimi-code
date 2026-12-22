import { readdir } from 'node:fs/promises';

import { listProcesses, windowsDirectoryHolders, type DirectoryHolder, type ProcessEntry } from '@moonshot-ai/testkit/fixtures';

export const HELD_DIRECTORY = 'held-directory';

type Unavailable = { readonly unavailable: string };

export interface HeldDirectory {
  readonly path: string;
  readonly holders: readonly DirectoryHolder[] | Unavailable;
  readonly left: readonly string[] | Unavailable;
  readonly processes: readonly ProcessEntry[] | Unavailable;
}

export function undeletedDirectory(error: unknown): string | undefined {
  const { stderr } = error as { stderr?: unknown };
  return typeof stderr === 'string' ? /^error: failed to delete '(.+)': (?:Permission denied|Device or resource busy)\r?$/m.exec(stderr)?.[1] : undefined;
}

const unavailable = (error: unknown): Unavailable => ({ unavailable: error instanceof Error ? error.message : String(error) });

export async function describeHeldDirectory(path: string): Promise<HeldDirectory> {
  const [holders, left, processes] = await Promise.all([
    windowsDirectoryHolders(path).catch(unavailable),
    readdir(path, { recursive: true }).catch(unavailable),
    listProcesses().catch(unavailable),
  ]);
  return { path, holders, left, processes };
}
