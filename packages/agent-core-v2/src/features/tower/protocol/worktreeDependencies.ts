import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const INSTALL_TIMEOUT_MS = 180_000;
const LOCKFILES = ['bun.lock', 'bun.lockb'] as const;

export type WorktreeDependencyStatus =
  | { readonly kind: 'present' }
  | { readonly kind: 'installed' }
  | { readonly kind: 'skipped' }
  | { readonly kind: 'failed'; readonly reason: string };

export interface WorktreeDependencyOptions {
  readonly run?: (cwd: string) => Promise<void>;
}

export async function ensureWorktreeDependencies(
  worktreeDir: string,
  options: WorktreeDependencyOptions = {},
): Promise<WorktreeDependencyStatus> {
  if (existsSync(join(worktreeDir, 'node_modules'))) return { kind: 'present' };
  if (!LOCKFILES.some((name) => existsSync(join(worktreeDir, name)))) return { kind: 'skipped' };
  try {
    await (options.run ?? installWithBun)(worktreeDir);
    return { kind: 'installed' };
  } catch (error) {
    return { kind: 'failed', reason: firstLine(error) };
  }
}

function installWithBun(cwd: string): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(
      'bun',
      ['install', '--frozen-lockfile', '--ignore-scripts'],
      {
        cwd,
        timeout: INSTALL_TIMEOUT_MS,
        maxBuffer: 16 * 1024 * 1024,
        env: process.env,
        windowsHide: true,
      },
      (error, _stdout, stderr) => {
        if (error === null) {
          resolve();
          return;
        }
        reject(new Error(stderr.trim() || error.message));
      },
    );
  });
}

function firstLine(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  const line = text
    .split(/\r?\n/u)
    .map((part) => part.trim())
    .find((part) => part.length > 0);
  return line ?? 'bun install failed';
}
