import { execFileSync, spawnSync } from 'node:child_process';

import { resolveCommandPath } from '#/utils/process/resolve-command';

export type RestoreFlowControl = () => void;

export function disableFlowControl(): RestoreFlowControl | undefined {
  const sttyPath = process.platform === 'win32' ? undefined : resolveCommandPath('stty');
  if (sttyPath === undefined) return undefined;
  let saved: readonly string[] = [];
  try {
    saved = execFileSync(sttyPath, ['-g'], { encoding: 'utf8', stdio: ['inherit', 'pipe', 'ignore'] })
      .split(/\s+/)
      .filter((arg) => arg.length > 0);
    execFileSync(sttyPath, ['-ixon'], { stdio: ['inherit', 'ignore', 'ignore'] });
  } catch {}
  if (saved.length === 0) return undefined;
  return () => {
    spawnSync(sttyPath, saved, { stdio: ['inherit', 'ignore', 'ignore'] });
  };
}
