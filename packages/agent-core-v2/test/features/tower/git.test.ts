import { copyFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { removeDirectory } from '@moonshot-ai/testkit/fixtures';
import { expect, it, onTestFinished } from 'vitest';

import { git } from '#/features/tower/protocol/git';

it.runIf(process.platform === 'win32')('uses the installed Git in a repository that holds its own git.exe', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'tower-git-'));
  onTestFinished(() => removeDirectory(repo));
  await git(repo, ['init', '-q', '-b', 'review']);
  copyFileSync(join(process.env['SystemRoot']!, 'System32', 'hostname.exe'), join(repo, 'git.exe'));

  expect(await git(repo, ['symbolic-ref', '--short', 'HEAD'])).toBe('review');
});
