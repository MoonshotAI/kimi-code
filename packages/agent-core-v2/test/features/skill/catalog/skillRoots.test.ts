import { mkdtemp, mkdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';

import { slashPathOf } from '@moonshot-ai/testkit/fixtures';
import { join } from 'pathe';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  configuredRoots,
  projectRoots,
  projectRootsForDirs,
  userRoots,
} from '#/features/skill/catalog/skillRoots';

describe('skillRoots', () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'skill-roots-'));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  async function markGitRoot(dir: string = root): Promise<void> {
    await mkdir(join(dir, '.git'), { recursive: true });
  }

  describe('projectRoots', () => {
    it('resolves the brand .kimi-code/skills directory at the .git root', async () => {
      await markGitRoot();
      await mkdir(join(root, '.kimi-code/skills/commit'), { recursive: true });

      const roots = await projectRoots(root);

      expect(roots.some((r) => r.path.endsWith('.kimi-code/skills') && r.source === 'project')).toBe(
        true,
      );
    });

    it('falls back to the generic .agents/skills directory', async () => {
      await markGitRoot();
      await mkdir(join(root, '.agents/skills/review'), { recursive: true });

      const roots = await projectRoots(root);

      expect(roots.some((r) => r.path.endsWith('.agents/skills') && r.source === 'project')).toBe(
        true,
      );
      expect(roots.some((r) => r.path.endsWith('.kimi-code/skills'))).toBe(false);
    });

    it('walks up from a child directory to the .git root', async () => {
      await markGitRoot();
      await mkdir(join(root, '.kimi-code/skills/commit'), { recursive: true });
      const child = join(root, 'src/pkg');
      await mkdir(child, { recursive: true });

      const roots = await projectRoots(child);

      expect(roots.some((r) => r.path.endsWith('.kimi-code/skills'))).toBe(true);
    });

    it('orders the brand directory before the generic directory', async () => {
      await markGitRoot();
      await mkdir(join(root, '.kimi-code/skills'), { recursive: true });
      await mkdir(join(root, '.agents/skills'), { recursive: true });

      const roots = await projectRoots(root);
      const brandIdx = roots.findIndex((r) => r.path.endsWith('.kimi-code/skills'));
      const genericIdx = roots.findIndex((r) => r.path.endsWith('.agents/skills'));

      expect(brandIdx).toBeGreaterThanOrEqual(0);
      expect(genericIdx).toBeGreaterThan(brandIdx);
    });

    it('resolves roots through the provided filesystem instead of the local one', async () => {
      const remoteRoot = '/remote/project';
      const fs = {
        stat: async (p: string) => {
          if (p === `${remoteRoot}/.git` || p === `${remoteRoot}/.kimi-code/skills`) {
            return { isFile: false, isDirectory: true, size: 0 };
          }
          throw new Error('ENOENT');
        },
        realpath: async (p: string) => p,
      };

      const roots = await projectRoots(remoteRoot, {}, fs);

      expect(roots).toEqual([
        { path: '/remote/project/.kimi-code/skills', source: 'project', workspaceDir: remoteRoot },
      ]);
    });
  });

  describe('projectRootsForDirs', () => {
    it('preserves directory priority and deduplicates resolved skill roots', async () => {
      const primary = join(root, 'primary');
      const secondary = join(root, 'secondary');
      const primarySkills = join(primary, '.kimi-code/skills');
      const secondarySkills = join(secondary, '.kimi-code/skills');
      await mkdir(primarySkills, { recursive: true });
      await mkdir(secondarySkills, { recursive: true });

      const roots = await projectRootsForDirs([primary, secondary, primary]);

      expect(roots.map((entry) => entry.path)).toEqual([
        slashPathOf(await realpath(primarySkills)),
        slashPathOf(await realpath(secondarySkills)),
      ]);
      expect(roots.map((entry) => entry.workspaceDir)).toEqual([
        slashPathOf(await realpath(primary)),
        slashPathOf(await realpath(secondary)),
      ]);
    });
  });

  describe('userRoots', () => {
    it('resolves the brand skills directory under homeDir', async () => {
      await mkdir(join(root, 'skills/notes'), { recursive: true });

      const roots = await userRoots(root, root);

      expect(roots.some((r) => r.path.endsWith('/skills') && r.source === 'user')).toBe(true);
    });

    it('falls back to the generic .agents/skills under osHomeDir', async () => {
      const homeDir = join(root, 'brand-home');
      const osHomeDir = join(root, 'os-home');
      await mkdir(homeDir, { recursive: true });
      await mkdir(join(osHomeDir, '.agents/skills/notes'), { recursive: true });

      const roots = await userRoots(homeDir, osHomeDir);

      expect(roots.some((r) => r.path.endsWith('.agents/skills') && r.source === 'user')).toBe(
        true,
      );
    });
  });

  describe('configuredRoots', () => {
    it('resolves ~, ~/, absolute, and project-relative paths', async () => {
      await markGitRoot();
      const homeDir = join(root, 'home');
      const absDir = join(root, 'abs');
      await mkdir(homeDir, { recursive: true });
      await mkdir(join(homeDir, 'notes'), { recursive: true });
      await mkdir(absDir, { recursive: true });
      await mkdir(join(root, 'relative'), { recursive: true });

      const roots = await configuredRoots(['~', '~/notes', absDir, 'relative'], [root], homeDir, 'extra');
      const paths = roots.map((root) => root.path);

      expect(roots.every((root) => root.source === 'extra')).toBe(true);
      expect(paths).toContain(slashPathOf(await realpath(homeDir)));
      expect(paths).toContain(slashPathOf(await realpath(join(homeDir, 'notes'))));
      expect(paths).toContain(slashPathOf(await realpath(absDir)));
      expect(paths).toContain(slashPathOf(await realpath(join(root, 'relative'))));
    });

    it('finds a directory written with a Windows home path', async () => {
      const fs = {
        realpath: async (path: string) => path,
        stat: async () => ({ isFile: false, isDirectory: true, size: 0 }),
      };

      const roots = await configuredRoots(['~\\team\\skills'], [root], 'C:/Users/me', 'extra', fs);

      expect(roots.map((entry) => entry.path)).toEqual(['C:/Users/me/team/skills']);
    });

    it('resolves relative paths against every work dir and absolute paths once, primary first', async () => {
      const homeDir = join(root, 'home');
      const absDir = join(root, 'abs');
      const primary = join(root, 'primary');
      const secondary = join(root, 'secondary');
      for (const dir of [homeDir, absDir, join(primary, 'team'), join(secondary, 'team')]) {
        await mkdir(dir, { recursive: true });
      }

      const roots = await configuredRoots(['team', absDir], [primary, secondary, primary], homeDir, 'extra');

      expect(roots.map((entry) => entry.path)).toEqual([
        slashPathOf(await realpath(join(primary, 'team'))),
        slashPathOf(await realpath(absDir)),
        slashPathOf(await realpath(join(secondary, 'team'))),
      ]);
    });
  });
});
