import { mkdir, rmdir } from 'node:fs/promises';
import { join } from 'node:path';

import { TIMEOUTS, until } from '@moonshot-ai/testkit/fixtures';

export function hostedClipboard(): boolean {
  return process.env['GITHUB_ACTIONS'] === 'true' && process.env['RUNNER_ENVIRONMENT'] === 'github-hosted';
}

export async function usingClipboard(operation: () => Promise<void>): Promise<void> {
  const root = process.env['RUNNER_TEMP'];
  if (!root || !hostedClipboard()) throw new Error('Clipboard operations need an isolated GitHub-hosted runner.');
  const lock = join(root, 'kimi-e2e-clipboard.lock');
  await until('the clipboard to be available', async () => {
    try {
      await mkdir(lock);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      return undefined;
    }
  }, { timeoutMs: TIMEOUTS.wait });
  try {
    await operation();
  } finally {
    await rmdir(lock);
  }
}
