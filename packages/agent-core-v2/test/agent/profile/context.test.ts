import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, normalize } from 'pathe';
import { slashPathOf } from '@moonshot-ai/testkit/fixtures';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { HostFileSystem } from '#/os/backends/node-local/hostFsService';
import type { IHostFileSystem } from '#/os/interface/hostFileSystem';
import {
  extractAgentsMdPathsFromSystemPrompt,
  loadAgentsMdDetailed,
  prepareSystemPromptContext,
} from '#/agent/profile/context';

function createFs(): IHostFileSystem {
  return new HostFileSystem();
}

let fs: IHostFileSystem;
let homeDir: string;
let workDir: string;
let extraDirs: string[];

beforeEach(async () => {
  homeDir = await mkdtemp(join(tmpdir(), 'kimi-agents-home-'));
  workDir = await mkdtemp(join(tmpdir(), 'kimi-agents-work-'));
  extraDirs = [];
  fs = createFs();
});

afterEach(async () => {
  await rm(homeDir, { recursive: true, force: true });
  await rm(workDir, { recursive: true, force: true });
  await Promise.all(extraDirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('loadAgentsMdDetailed user-level discovery', () => {
  it('loads user-level branded and generic files before project-level', async () => {
    await mkdir(join(homeDir, '.kimi-code'), { recursive: true });
    await writeFile(join(homeDir, '.kimi-code', 'AGENTS.md'), 'user branded', 'utf-8');
    await mkdir(join(homeDir, '.agents'), { recursive: true });
    await writeFile(join(homeDir, '.agents', 'AGENTS.md'), 'user generic', 'utf-8');
    await writeFile(join(workDir, 'AGENTS.md'), 'project instructions', 'utf-8');

    const result = (await loadAgentsMdDetailed({ fs, homeDir }, workDir)).content;

    expect(result).toContain('user branded');
    expect(result).toContain('user generic');
    expect(result).toContain('project instructions');
    expect(result.indexOf('user branded')).toBeLessThan(result.indexOf('user generic'));
    expect(result.indexOf('user generic')).toBeLessThan(result.indexOf('project instructions'));
  });

  it('loads generic user-level .agents/AGENTS.md', async () => {
    await mkdir(join(homeDir, '.agents'), { recursive: true });
    await writeFile(join(homeDir, '.agents', 'AGENTS.md'), 'dot-agents generic', 'utf-8');

    const result = (await loadAgentsMdDetailed({ fs, homeDir }, workDir)).content;

    expect(result).toContain('dot-agents generic');
  });

  it('falls back to project-level only when no user-level files exist', async () => {
    await writeFile(join(workDir, 'AGENTS.md'), 'project only', 'utf-8');

    const result = (await loadAgentsMdDetailed({ fs, homeDir }, workDir)).content;

    expect(result).toContain('project only');
    expect(result).not.toContain(slashPathOf(homeDir));
  });

  it('does not load the same file twice when the work dir is the home dir', async () => {
    await mkdir(join(homeDir, '.kimi-code'), { recursive: true });
    await writeFile(join(homeDir, '.kimi-code', 'AGENTS.md'), 'home branded', 'utf-8');

    const result = (await loadAgentsMdDetailed({ fs, homeDir }, homeDir)).content;

    expect(result.split('home branded').length - 1).toBe(1);
  });
});

describe('loadAgentsMdDetailed symlinked files', () => {
  it('follows symlinks when loading user-level and project-level AGENTS.md', async () => {
    const targetDir = await mkdtemp(join(tmpdir(), 'kimi-agents-target-'));
    extraDirs.push(targetDir);
    const brandTarget = join(targetDir, 'brand-AGENTS.md');
    const projectTarget = join(targetDir, 'project-AGENTS.md');
    await writeFile(brandTarget, 'brand via symlink', 'utf-8');
    await writeFile(projectTarget, 'project via symlink', 'utf-8');

    await mkdir(join(homeDir, '.kimi-code'), { recursive: true });
    await symlink(brandTarget, join(homeDir, '.kimi-code', 'AGENTS.md'));
    await symlink(projectTarget, join(workDir, 'AGENTS.md'));

    const result = (await loadAgentsMdDetailed({ fs, homeDir }, workDir)).content;

    expect(result).toContain('brand via symlink');
    expect(result).toContain('project via symlink');
  });
});

describe('loadAgentsMdDetailed unreadable paths', () => {
  it('warns when an instruction file exists but is a dangling symlink', async () => {
    const brandHome = await mkdtemp(join(tmpdir(), 'kimi-agents-brand-'));
    extraDirs.push(brandHome);
    await symlink(join(workDir, 'missing-target.md'), join(workDir, 'AGENTS.md'));

    const result = await prepareSystemPromptContext({ fs, homeDir }, workDir, brandHome);

    expect(result.agentsMd).toBe('');
    expect(result.agentsMdWarning).toBeDefined();
    expect(result.agentsMdWarning).toContain('not a readable regular file');
  });

  it('goes on without the files and folders that the user has no permission to read', async () => {
    const blockedFile = join(workDir, 'AGENTS.md');
    const blockedDir = join(workDir, 'private');
    await mkdir(join(workDir, '.kimi-code'));
    await writeFile(join(workDir, '.kimi-code', 'AGENTS.md'), 'readable instructions', 'utf-8');
    await writeFile(blockedFile, 'secret', 'utf-8');
    await mkdir(blockedDir);
    await writeFile(join(blockedDir, 'notes.txt'), 'secret', 'utf-8');
    const denied = () => Promise.reject(Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }));
    const { readText, readdir } = fs;
    fs.readText = (path, options) => normalize(path) === blockedFile ? denied() : readText.call(fs, path, options);
    fs.readdir = (path) => normalize(path) === blockedDir ? denied() : readdir.call(fs, path);

    const result = await prepareSystemPromptContext({ fs, homeDir }, workDir);

    expect(result.agentsMd).toContain('readable instructions');
    expect(result.agentsMdWarning).toContain(`Instruction file at ${blockedFile} could not be read; skipping.`);
    expect(result.cwdListing).toContain(['├── private/', '│   └── [not readable]'].join('\n'));
    expect(result.cwdListing).toContain('AGENTS.md');
  });
});

describe('loadAgentsMdDetailed brand home (KIMI_CODE_HOME)', () => {
  let brandHome: string;

  beforeEach(async () => {
    brandHome = await mkdtemp(join(tmpdir(), 'kimi-agents-brand-'));
  });

  afterEach(async () => {
    await rm(brandHome, { recursive: true, force: true });
  });

  it('loads the branded AGENTS.md from the brand home and generic from the real home', async () => {
    await writeFile(join(brandHome, 'AGENTS.md'), 'brand home instructions', 'utf-8');
    await mkdir(join(homeDir, '.agents'), { recursive: true });
    await writeFile(join(homeDir, '.agents', 'AGENTS.md'), 'real home generic', 'utf-8');

    const result = (await loadAgentsMdDetailed({ fs, homeDir }, workDir, brandHome)).content;

    expect(result).toContain('brand home instructions');
    expect(result).toContain('real home generic');
  });

  it('ignores the real-home .kimi-code/AGENTS.md when the brand home is elsewhere', async () => {
    await writeFile(join(brandHome, 'AGENTS.md'), 'brand wins', 'utf-8');
    await mkdir(join(homeDir, '.kimi-code'), { recursive: true });
    await writeFile(join(homeDir, '.kimi-code', 'AGENTS.md'), 'stale real-home brand', 'utf-8');

    const result = (await loadAgentsMdDetailed({ fs, homeDir }, workDir, brandHome)).content;

    expect(result).toContain('brand wins');
    expect(result).not.toContain('stale real-home brand');
  });

  it('falls back to the real-home .kimi-code/AGENTS.md when no brand home is given', async () => {
    await mkdir(join(homeDir, '.kimi-code'), { recursive: true });
    await writeFile(join(homeDir, '.kimi-code', 'AGENTS.md'), 'fallback branded', 'utf-8');

    const result = (await loadAgentsMdDetailed({ fs, homeDir }, workDir)).content;

    expect(result).toContain('fallback branded');
  });
});

describe('loadAgentsMdDetailed nested project hierarchy', () => {
  it('loads AGENTS.md from the project root down to the cwd in root→leaf order', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'kimi-agents-project-'));
    extraDirs.push(projectRoot);
    const leaf = join(projectRoot, 'packages', 'app');
    await mkdir(leaf, { recursive: true });
    await mkdir(join(projectRoot, '.git'));
    await writeFile(join(projectRoot, 'AGENTS.md'), 'root instructions', 'utf-8');
    await writeFile(join(projectRoot, 'packages', 'AGENTS.md'), 'packages instructions', 'utf-8');
    await writeFile(join(leaf, 'AGENTS.md'), 'leaf instructions', 'utf-8');

    const result = (await loadAgentsMdDetailed({ fs, homeDir }, leaf)).content;

    expect(result).toContain('root instructions');
    expect(result).toContain('packages instructions');
    expect(result).toContain('leaf instructions');
    expect(result.indexOf('root instructions')).toBeLessThan(result.indexOf('packages instructions'));
    expect(result.indexOf('packages instructions')).toBeLessThan(result.indexOf('leaf instructions'));
  });
});

describe('loadAgentsMdDetailed oversized content', () => {
  it('keeps the full content when AGENTS.md exceeds the recommended size', async () => {
    const largeContent = 'x'.repeat(40 * 1024);
    await writeFile(join(workDir, 'AGENTS.md'), largeContent, 'utf-8');

    const result = (await loadAgentsMdDetailed({ fs, homeDir }, workDir)).content;

    expect(result).toContain(largeContent);
    expect(result).not.toContain('truncated or omitted');
  });
});

describe('prepareSystemPromptContext AGENTS.md size warning', () => {
  it('returns agentsMdWarning and keeps full content when oversized', async () => {
    const brandHome = await mkdtemp(join(tmpdir(), 'kimi-agents-brand-'));
    extraDirs.push(brandHome);
    const largeContent = 'x'.repeat(40 * 1024);
    await writeFile(join(workDir, 'AGENTS.md'), largeContent, 'utf-8');

    const result = await prepareSystemPromptContext({ fs, homeDir }, workDir, brandHome);

    expect(result.agentsMd).toContain(largeContent);
    expect(result.agentsMdWarning).toBeDefined();
    expect(result.agentsMdWarning).toContain('exceeds the recommended');
  });

  it('does not return agentsMdWarning when within the recommended size', async () => {
    const brandHome = await mkdtemp(join(tmpdir(), 'kimi-agents-brand-'));
    extraDirs.push(brandHome);
    await writeFile(join(workDir, 'AGENTS.md'), 'small instructions', 'utf-8');

    const result = await prepareSystemPromptContext({ fs, homeDir }, workDir, brandHome);

    expect(result.agentsMdWarning).toBeUndefined();
  });
});

describe('prepareSystemPromptContext additional directories', () => {
  it('includes additional directory listings without loading their AGENTS.md', async () => {
    const brandHome = await mkdtemp(join(tmpdir(), 'kimi-agents-empty-brand-'));
    extraDirs.push(brandHome);
    const extraDir = await mkdtemp(join(tmpdir(), 'kimi-agents-extra-'));
    extraDirs.push(extraDir);

    await writeFile(join(workDir, 'AGENTS.md'), 'repo project instructions', 'utf-8');
    await writeFile(join(extraDir, 'AGENTS.md'), 'extra project instructions', 'utf-8');
    await writeFile(join(extraDir, 'extra-file.txt'), 'extra listing entry', 'utf-8');

    const result = await prepareSystemPromptContext({ fs, homeDir }, workDir, brandHome, {
      additionalDirs: [extraDir],
    });

    const agentsMd = result.agentsMd ?? '';

    expect(result.cwdListing).toBeTypeOf('string');
    expect(result.additionalDirsInfo).toContain(`### ${extraDir}`);
    expect(result.additionalDirsInfo).toContain('extra-file.txt');
    expect(agentsMd).toContain('repo project instructions');
    expect(agentsMd).not.toContain('extra project instructions');
    expect(agentsMd.split('<!-- From:').length - 1).toBe(1);
  });

  it('loads user-level AGENTS.md once and skips additional directory AGENTS.md', async () => {
    const brandHome = await mkdtemp(join(tmpdir(), 'kimi-agents-empty-brand-'));
    extraDirs.push(brandHome);
    const extraDirA = await mkdtemp(join(tmpdir(), 'kimi-agents-extra-a-'));
    const extraDirB = await mkdtemp(join(tmpdir(), 'kimi-agents-extra-b-'));
    extraDirs.push(extraDirA, extraDirB);

    await mkdir(join(homeDir, '.agents'), { recursive: true });
    await writeFile(join(homeDir, '.agents', 'AGENTS.md'), 'shared user instructions', 'utf-8');
    await writeFile(join(extraDirA, 'AGENTS.md'), 'extra A instructions', 'utf-8');
    await writeFile(join(extraDirB, 'AGENTS.md'), 'extra B instructions', 'utf-8');

    const result = await prepareSystemPromptContext({ fs, homeDir }, workDir, brandHome, {
      additionalDirs: [extraDirA, extraDirB],
    });

    const agentsMd = result.agentsMd ?? '';

    expect(result.additionalDirsInfo).toContain(`### ${extraDirA}`);
    expect(result.additionalDirsInfo).toContain(`### ${extraDirB}`);
    expect(agentsMd.split('shared user instructions').length - 1).toBe(1);
    expect(agentsMd).not.toContain('extra A instructions');
    expect(agentsMd).not.toContain('extra B instructions');
  });
});

describe('loadAgentsMd AGENTS.override.md', () => {
  it('loads AGENTS.override.md at the project root when no AGENTS.md exists', async () => {
    await writeFile(join(workDir, 'AGENTS.override.md'), 'override instructions', 'utf-8');

    const result = await loadAgentsMd({ fs, homeDir }, workDir);

    expect(result).toContain('override instructions');
  });

  it('prefers AGENTS.override.md over AGENTS.md within one directory', async () => {
    await writeFile(join(workDir, 'AGENTS.override.md'), 'override wins', 'utf-8');
    await writeFile(join(workDir, 'AGENTS.md'), 'default instructions', 'utf-8');

    const result = await loadAgentsMdDetailed({ fs, homeDir }, workDir);

    expect(result.paths).toEqual([normalize(join(workDir, 'AGENTS.override.md'))]);
    expect(result.content).toContain('override wins');
    expect(result.content).not.toContain('default instructions');
  });

  it('keeps per-directory replacement while ancestors keep their own files', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'kimi-agents-project-'));
    extraDirs.push(projectRoot);
    const leaf = join(projectRoot, 'packages', 'app');
    await mkdir(leaf, { recursive: true });
    await mkdir(join(projectRoot, '.git'));
    await writeFile(join(projectRoot, 'AGENTS.md'), 'root default', 'utf-8');
    await writeFile(join(projectRoot, 'AGENTS.override.md'), 'root override', 'utf-8');
    await writeFile(join(leaf, 'AGENTS.md'), 'leaf default', 'utf-8');

    const result = await loadAgentsMdDetailed({ fs, homeDir }, leaf);

    expect(result.paths).toEqual([
      normalize(join(projectRoot, 'AGENTS.override.md')),
      normalize(join(leaf, 'AGENTS.md')),
    ]);
    expect(result.content).toContain('root override');
    expect(result.content).not.toContain('root default');
    expect(result.content).toContain('leaf default');
  });
});

describe('loadAgentsMdDetailed discovered paths', () => {
  it('recovers AGENTS.md source annotations without treating plugin annotations as files', () => {
    expect(
      extractAgentsMdPathsFromSystemPrompt(
        '<!-- From: /repo/AGENTS.md -->\nroot\n\n<!-- From: plugin example -->\nplugin',
      ),
    ).toEqual(['/repo/AGENTS.md']);
  });

  it('returns the normalized paths of every injected file in collection order', async () => {
    await mkdir(join(homeDir, '.kimi-code'), { recursive: true });
    await writeFile(join(homeDir, '.kimi-code', 'AGENTS.md'), 'user branded', 'utf-8');
    await mkdir(join(workDir, '.kimi-code'), { recursive: true });
    await writeFile(join(workDir, '.kimi-code', 'AGENTS.md'), 'dot kimi', 'utf-8');
    await writeFile(join(workDir, 'AGENTS.md'), 'project instructions', 'utf-8');

    const result = await loadAgentsMdDetailed({ fs, homeDir }, workDir);

    expect(result.paths).toEqual([
      normalize(join(homeDir, '.kimi-code', 'AGENTS.md')),
      normalize(join(workDir, '.kimi-code', 'AGENTS.md')),
      normalize(join(workDir, 'AGENTS.md')),
    ]);
  });

  it('prefers AGENTS.md over agents.md within one directory', async () => {
    await writeFile(join(workDir, 'AGENTS.md'), 'upper', 'utf-8');
    await writeFile(join(workDir, 'agents.md'), 'lower', 'utf-8');

    const result = await loadAgentsMdDetailed({ fs, homeDir }, workDir);

    expect(result.paths).toEqual([normalize(join(workDir, 'AGENTS.md'))]);
  });

  it('exposes the same paths through prepareSystemPromptContext', async () => {
    await writeFile(join(workDir, 'AGENTS.md'), 'project instructions', 'utf-8');

    const result = await prepareSystemPromptContext({ fs, homeDir }, workDir);

    expect(result.agentsMdPaths).toEqual([normalize(join(workDir, 'AGENTS.md'))]);
  });
});

describe('prepareSystemPromptContext directory listing', () => {
  it('keeps VCS metadata and node_modules collapsed to one line and omits .DS_Store in the working directory listing', async () => {
    for (const vcsDir of ['.git', '.hg', '.svn', '.jj', '.bzr', '.sl']) {
      await mkdir(join(workDir, vcsDir, 'metadata'), { recursive: true });
    }
    await mkdir(join(workDir, 'node_modules', 'typescript', 'lib'), { recursive: true });
    await mkdir(join(workDir, 'node_modules', '.bin'), { recursive: true });
    await mkdir(join(workDir, '.github', 'workflows'), { recursive: true });
    await mkdir(join(workDir, '.agents', 'skills'), { recursive: true });
    await mkdir(join(workDir, 'src', 'node_modules', 'pkg'), { recursive: true });
    await writeFile(join(workDir, 'src', 'index.ts'), 'export {};\n', 'utf-8');
    await writeFile(join(workDir, 'src', '.DS_Store'), '', 'utf-8');
    await writeFile(join(workDir, '.gitignore'), 'node_modules/\n', 'utf-8');
    await writeFile(join(workDir, 'package.json'), '{}\n', 'utf-8');
    await writeFile(join(workDir, '.DS_Store'), '', 'utf-8');

    const result = await prepareSystemPromptContext({ fs, homeDir }, workDir);

    expect(result.cwdListing).toBe(
      [
        '├── .agents/',
        '├── .bzr/',
        '├── .git/',
        '├── .github/',
        '├── .hg/',
        '├── .jj/',
        '├── .sl/',
        '├── .svn/',
        '├── node_modules/',
        '├── src/',
        '│   ├── node_modules/',
        '│   └── index.ts',
        '├── .gitignore',
        '└── package.json',
      ].join('\n'),
    );
    expect(result.cwdListing).not.toContain('metadata/');
    expect(result.cwdListing).not.toContain('.bin/');
    expect(result.cwdListing).not.toContain('typescript/');
    expect(result.cwdListing).not.toContain('workflows/');
    expect(result.cwdListing).not.toContain('.DS_Store');
  });

  it('lists gitdir files and symlinked node_modules without expanding them', async () => {
    const storeDir = await mkdtemp(join(tmpdir(), 'kimi-agents-store-'));
    extraDirs.push(storeDir);
    await mkdir(join(storeDir, 'worktrees', 'example'), { recursive: true });
    await writeFile(
      join(workDir, '.git'),
      `gitdir: ${join(storeDir, 'worktrees', 'example')}\n`,
      'utf-8',
    );
    await symlink(storeDir, join(workDir, 'node_modules'));
    await mkdir(join(workDir, 'src'), { recursive: true });
    await writeFile(join(workDir, 'src', 'app.ts'), 'export {};\n', 'utf-8');

    const result = await prepareSystemPromptContext({ fs, homeDir }, workDir);

    expect(result.cwdListing).toBe(
      ['├── src/', '│   └── app.ts', '├── .git', '└── node_modules'].join('\n'),
    );
    expect(result.cwdListing).not.toContain('worktrees');
  });

  it('counts collapsed directories without counting .DS_Store when the directory listing is truncated', async () => {
    await mkdir(join(workDir, '.git', 'objects'), { recursive: true });
    await mkdir(join(workDir, 'node_modules', '.bin'), { recursive: true });
    await mkdir(join(workDir, 'src'), { recursive: true });
    await writeFile(join(workDir, '.DS_Store'), '', 'utf-8');
    await writeFile(join(workDir, 'src', '.DS_Store'), '', 'utf-8');
    for (let i = 1; i <= 31; i++) {
      await writeFile(join(workDir, `file-${String(i).padStart(2, '0')}.txt`), 'x', 'utf-8');
    }
    for (let i = 1; i <= 10; i++) {
      await writeFile(join(workDir, 'src', `part-${String(i).padStart(2, '0')}.ts`), 'x', 'utf-8');
    }

    const result = await prepareSystemPromptContext({ fs, homeDir }, workDir);

    expect(result.cwdListing).toContain('├── .git/\n├── node_modules/\n');
    expect(result.cwdListing).toContain('│   └── part-10.ts\n');
    expect(result.cwdListing).toContain('└── ... and 4 more entries');
    expect(result.cwdListing).not.toContain('objects/');
    expect(result.cwdListing).not.toContain('.bin/');
    expect(result.cwdListing).not.toContain('.DS_Store');
  });

  it('collapses VCS metadata and node_modules and omits .DS_Store in additional directories while expanding other hidden directories', async () => {
    const extraDir = await mkdtemp(join(tmpdir(), 'kimi-agents-extra-listing-'));
    extraDirs.push(extraDir);
    await mkdir(join(extraDir, '.git', 'objects'), { recursive: true });
    await mkdir(join(extraDir, 'node_modules', 'pkg'), { recursive: true });
    await mkdir(join(extraDir, '.github', 'workflows'), { recursive: true });
    await mkdir(join(extraDir, 'lib', 'node_modules', 'pkg'), { recursive: true });
    await writeFile(join(extraDir, 'lib', 'util.ts'), 'export {};\n', 'utf-8');
    await writeFile(join(extraDir, 'lib', '.DS_Store'), '', 'utf-8');
    await writeFile(join(extraDir, '.DS_Store'), '', 'utf-8');

    const result = await prepareSystemPromptContext({ fs, homeDir }, workDir, undefined, {
      additionalDirs: [extraDir],
    });

    expect(result.additionalDirsInfo).toBe(
      [
        `### ${extraDir}`,
        '├── .git/',
        '├── .github/',
        '│   └── workflows/',
        '├── lib/',
        '│   ├── node_modules/',
        '│   └── util.ts',
        '└── node_modules/',
      ].join('\n'),
    );
    expect(result.additionalDirsInfo).not.toContain('objects/');
    expect(result.additionalDirsInfo).not.toContain('pkg/');
    expect(result.additionalDirsInfo).not.toContain('.DS_Store');
  });
});
