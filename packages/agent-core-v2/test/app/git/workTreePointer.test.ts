import { describe, expect, it } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { normalize } from 'pathe';

import { findGitWorkTree, locateCheckout } from '#/app/git/workTree';
import { HostFileSystem } from '#/os/backends/host/hostFsService';

const MAX_POINTER_BYTES = 64 * 1024;

describe('git pointer file size limit', () => {
  it('resolves a small .git pointer file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'worktree-pointer-small-'));
    try {
      await writeFile(join(dir, '.git'), 'gitdir: ../target\n', 'utf-8');

      const result = await findGitWorkTree(new HostFileSystem(), dir);

      expect(result?.root).toBe(normalize(dir));
      expect(result?.controlDirPath).toBe(normalize(join(dir, '..', 'target')));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('refuses an oversized .git pointer file on both read paths', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'worktree-pointer-large-'));
    try {
      const pointer = `gitdir: ../target\n${'x'.repeat(MAX_POINTER_BYTES + 1024)}`;
      await writeFile(join(dir, '.git'), pointer, 'utf-8');
      const fs = new HostFileSystem();

      const workTree = await findGitWorkTree(fs, dir);
      expect(workTree?.root).not.toBe(normalize(dir));

      const location = await locateCheckout(fs, dir as never);
      expect(location).toMatchObject({ kind: 'own', reason: 'unreadable-dotgit' });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
