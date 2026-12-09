import { execFile, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { ensureFdPath as locateFdPath } from '@moonshot-ai/agent-core-v2/os/backends/node-local/tools/fdLocator';

import { getBinDir, getDataDir } from '#/utils/paths';
import { resolveCommandPath } from '#/utils/process/resolve-command';
import { currentKimiRegion } from '#/utils/region';

export {
  fdArchiveUrl,
  getFdAssetName,
} from '@moonshot-ai/agent-core-v2/os/backends/node-local/tools/fdLocator';

const CANDIDATES = ['fd', 'fdfind'];
const PROBE_TIMEOUT_MS = 10_000;

export function detectFdPath(): string | null {
  const managed = getManagedFdPath();
  if (managed !== null) return managed;
  return detectSystemFdPath();
}

export async function ensureFdPath(): Promise<string | null> {
  try {
    const resolution = await locateFdPath(
      {
        exec: (args) =>
          new Promise((resolvePromise) => {
            const [command, ...rest] = args;
            if (command === undefined) {
              resolvePromise({ exitCode: -1 });
              return;
            }
            execFile(command, [...rest], { timeout: PROBE_TIMEOUT_MS }, (error) => {
              if (error === null) {
                resolvePromise({ exitCode: 0 });
                return;
              }
              const { code } = error as NodeJS.ErrnoException & { code?: string | number };
              resolvePromise({ exitCode: typeof code === 'number' ? code : -1 });
            });
          }),
      },
      {
        shareDir: getDataDir(),
        preferCached: true,
        allowDownload: true,
        resolveRegion: currentKimiRegion,
        resolveSystemCandidate: resolveCommandPath,
      },
    );
    return resolution.path;
  } catch {
    return null;
  }
}

function detectSystemFdPath(): string | null {
  for (const name of CANDIDATES) {
    const commandPath = resolveCommandPath(name);
    if (commandPath === undefined) continue;
    try {
      const result = spawnSync(commandPath, ['--version'], { stdio: 'ignore' });
      if (result.status === 0) return commandPath;
    } catch {}
  }
  return null;
}

function getManagedFdPath(): string | null {
  const binaryPath = getManagedFdBinaryPath();
  if (!existsSync(binaryPath)) return null;
  try {
    const result = spawnSync(binaryPath, ['--version'], { stdio: 'ignore' });
    return result.status === 0 ? binaryPath : null;
  } catch {
    return null;
  }
}

function getManagedFdBinaryPath(): string {
  return join(getBinDir(), process.platform === 'win32' ? 'fd.exe' : 'fd');
}
