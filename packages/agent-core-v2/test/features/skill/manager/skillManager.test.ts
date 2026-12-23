import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';

import { dirname, join } from 'pathe';
import { parse as parseToml } from 'smol-toml';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { IConfigRegistry } from '#/app/config/config';
import { SyncDescriptor } from '#/_base/di/descriptors';
import { DisposableStore } from '#/_base/di/lifecycle';
import { TestInstantiationService } from '#/_base/di/test';
import { ILogService } from '#/_base/log/log';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { ConfigRegistry } from '#/app/config/configService';
import { IFlagService } from '#/app/flag/flag';
import { IPluginService } from '#/features/plugin/app/plugin';
import { IProjectService } from '#/app/project/project';
import { ErrorCodes } from '#/errors';
import { FileSkillDiscovery } from '#/features/skill/catalog/fileSkillDiscovery';
import { ISkillDiscovery } from '#/features/skill/catalog/skillDiscovery';
import type { SkillRoot } from '#/features/skill/catalog/types';
import { ISkillManager, SkillManager } from '#/features/skill/manager/skillManager';
import { HostFileSystem } from '#/os/backends/node-local/hostFsService';
import { IHostFileSystem } from '#/os/interface/hostFileSystem';
import { InMemoryStorageService } from '#/persistence/backends/memory/inMemoryStorageService';
import { TomlAtomicDocumentStore } from '#/persistence/backends/node-fs/atomicDocumentStore';
import { IAtomicTomlDocumentStore } from '#/persistence/interface/atomicDocumentStore';
import { IFileSystemStorageService } from '#/persistence/interface/storage';

import { registerTestConfigService } from '../../../app/config/stubs';
import { stubLog } from '../../../_base/log/stubs';
import { stubBootstrap } from '../../../app/bootstrap/stubs';
import { stubFlag } from '../../../app/flag/stubs';

let root: string;
let homeDir: string;
let osHomeDir: string;
let storage: InMemoryStorageService;
let disposables: DisposableStore;
let projects: TestProject[];

interface TestProject {
  readonly id: string;
  readonly root: string;
  readonly additionalDirs: readonly string[];
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'kimi-skill-manager-'));
  homeDir = join(root, 'kimi-home');
  osHomeDir = join(root, 'os-home');
  await mkdir(homeDir, { recursive: true });
  await mkdir(osHomeDir, { recursive: true });
  storage = new InMemoryStorageService();
  disposables = new DisposableStore();
  projects = [];
});

afterEach(async () => {
  disposables.dispose();
  await rm(root, { recursive: true, force: true });
});

async function writeSkill(dir: string, name: string): Promise<string> {
  const skillDir = join(dir, name);
  await mkdir(skillDir, { recursive: true });
  const path = join(skillDir, 'SKILL.md');
  await writeFile(path, `---\nname: ${name}\ndescription: ${name} skill\n---\nBody\n`);
  return path;
}

async function makeProject(id: string, name = id): Promise<TestProject> {
  const projectRoot = join(root, name);
  await mkdir(join(projectRoot, '.git'), { recursive: true });
  const project = { id, root: projectRoot, additionalDirs: [] };
  projects.push(project);
  return project;
}

async function seedConfig(text: string): Promise<void> {
  await storage.write('', 'config.toml', new TextEncoder().encode(text));
}

async function readConfig(): Promise<Record<string, unknown>> {
  const bytes = await storage.read('', 'config.toml');
  return parseToml(new TextDecoder().decode(bytes ?? new Uint8Array())) as Record<string, unknown>;
}

function createManager(
  pluginRoots: readonly SkillRoot[] = [],
  managedRoots: readonly SkillRoot[] = [],
): ISkillManager {
  const ix = disposables.add(new TestInstantiationService());
  ix.stub(ILogService, stubLog());
  ix.stub(IBootstrapService, stubBootstrap(homeDir, {}, {}, osHomeDir));
  ix.stub(IFileSystemStorageService, storage);
  ix.set(IAtomicTomlDocumentStore, new SyncDescriptor(TomlAtomicDocumentStore));
  ix.set(IConfigRegistry, new SyncDescriptor(ConfigRegistry));
  registerTestConfigService(ix);
  ix.stub(IFlagService, stubFlag());
  ix.stub(IHostFileSystem, new HostFileSystem());
  ix.set(ISkillDiscovery, new SyncDescriptor(FileSkillDiscovery));
  ix.stub(IPluginService, {
    pluginSkillRoots: async () => pluginRoots,
    managedPluginSkillRoots: async () => managedRoots,
    listPlugins: async () => [
      { id: 'acme', displayName: 'Acme Tools' },
      { id: 'beta', displayName: 'Beta Kit' },
      { id: 'corp', displayName: 'Corp Kit' },
    ],
  } as unknown as IPluginService);
  ix.stub(IProjectService, {
    list: async () => projects,
    get: async (id: string) => projects.find((project) => project.id === id),
  } as unknown as IProjectService);
  ix.set(ISkillManager, new SyncDescriptor(SkillManager));
  return ix.get(ISkillManager);
}

describe('SkillManager.list', () => {
  it('lists same-named global and project skills separately with source and scope, including disabled ones', async () => {
    const project = await makeProject('p_1');
    await writeSkill(join(homeDir, 'skills'), 'deploy');
    const projectPath = await writeSkill(join(project.root, '.kimi-code', 'skills'), 'deploy');
    await seedConfig(`[[skills.config]]\npath = ${JSON.stringify(projectPath)}\nenabled = false\n`);

    const entries = await createManager().list();

    expect(entries.filter((entry) => entry.name === 'deploy')).toEqual([
      expect.objectContaining({
        source: 'custom',
        scope: 'global',
        path: expect.stringContaining('kimi-home/skills/deploy/SKILL.md'),
        enabled: true,
        toggleable: true,
      }),
      expect.objectContaining({
        source: 'custom',
        scope: 'project',
        projectId: 'p_1',
        path: expect.stringContaining('/.kimi-code/skills/deploy/SKILL.md'),
        enabled: false,
        toggleable: true,
      }),
    ]);
  });

  it('filters by source and scope, and narrows project entries by project id', async () => {
    const first = await makeProject('p_1');
    const second = await makeProject('p_2');
    const pluginDir = join(root, 'plugins', 'acme', 'skills');
    await writeSkill(pluginDir, 'lint');
    await writeSkill(join(homeDir, 'skills'), 'notes');
    await writeSkill(join(first.root, '.kimi-code', 'skills'), 'first-only');
    await writeSkill(join(second.root, '.kimi-code', 'skills'), 'second-only');
    const manager = createManager([{ path: pluginDir, source: 'extra', plugin: { id: 'acme' } }]);
    const names = (entries: readonly { name: string }[]) => entries.map((entry) => entry.name);

    expect(names(await manager.list({ sources: ['custom'], scopes: ['global'] }))).toEqual(['notes']);
    expect(names(await manager.list({ sources: ['custom'], scopes: ['project'], projectId: 'p_1' }))).toEqual([
      'first-only',
    ]);
    expect(names(await manager.list({ sources: ['custom'], scopes: ['project'] }))).toEqual([
      'first-only',
      'second-only',
    ]);
    const visibleInFirst = names(await manager.list({ projectId: 'p_1' }));
    expect(visibleInFirst).toEqual(expect.arrayContaining(['notes', 'first-only', 'lint']));
    expect(visibleInFirst).not.toContain('second-only');

    const fixed = await manager.list({ sources: ['plugin', 'builtin'] });
    expect(fixed.find((entry) => entry.source === 'plugin')).toMatchObject({
      name: 'lint',
      scope: 'global',
      plugin: { id: 'acme', name: 'Acme Tools' },
      toggleable: false,
    });
    const builtin = fixed.filter((entry) => entry.source === 'builtin');
    expect(builtin.length).toBeGreaterThan(0);
    for (const entry of builtin) {
      expect(entry).toMatchObject({ scope: 'global', toggleable: false });
      expect(entry.path).toBeUndefined();
    }
    expect(fixed.every((entry) => entry.source !== 'custom')).toBe(true);
  });

  it('lists a shared skill once per project that reads it', async () => {
    const project = await makeProject('p_1', 'repo');
    const nested = { id: 'p_2', root: join(project.root, 'packages', 'app'), additionalDirs: [] };
    projects.push(nested);
    await mkdir(nested.root, { recursive: true });
    await writeSkill(join(project.root, '.agents', 'skills'), 'release');

    const entries = await createManager().list({ scopes: ['project'] });

    expect(entries.filter((entry) => entry.name === 'release').map((entry) => entry.projectId)).toEqual([
      'p_1',
      'p_2',
    ]);
  });

  it('resolves relative extra skill dirs against every project for the global view, whatever the filters', async () => {
    const project = await makeProject('p_1', 'repo');
    await makeProject('p_2', 'other');
    await writeSkill(join(project.root, 'team-skills'), 'team');
    await seedConfig('extra_skill_dirs = ["team-skills"]\n');
    const manager = createManager();
    const globalCustom = (entries: readonly { name: string; source: string; scope: string; path?: string }[]) =>
      entries
        .filter((entry) => entry.source === 'custom' && entry.scope === 'global')
        .map((entry) => [entry.name, entry.path?.endsWith('/repo/team-skills/team/SKILL.md')]);

    expect(globalCustom(await manager.list())).toEqual([['team', true]]);
    expect(globalCustom(await manager.list({ sources: ['custom'], scopes: ['global'] }))).toEqual([['team', true]]);
    expect(globalCustom(await manager.list({ projectId: 'p_2' }))).toEqual([['team', true]]);
  });

  it('does not mark same-named custom and plugin skills as overriding each other', async () => {
    const project = await makeProject('p_1');
    const acmeDir = join(root, 'plugins', 'acme', 'skills');
    const betaDir = join(root, 'plugins', 'beta', 'skills');
    const managedDir = join(root, 'plugins', 'corp', 'skills');
    await writeSkill(acmeDir, 'deploy');
    await writeSkill(betaDir, 'deploy');
    await writeSkill(managedDir, 'deploy');
    await writeSkill(join(homeDir, 'skills'), 'deploy');
    await writeSkill(join(project.root, '.kimi-code', 'skills'), 'deploy');
    const manager = createManager(
      [
        { path: acmeDir, source: 'extra', plugin: { id: 'acme' } },
        { path: betaDir, source: 'extra', plugin: { id: 'beta' } },
      ],
      [{ path: managedDir, source: 'extra', plugin: { id: 'corp' } }],
    );

    const entries = await manager.list({ projectId: 'p_1' });
    const pluginOverrides = entries
      .filter((entry) => entry.source === 'plugin')
      .map((entry) => [entry.plugin?.id, entry.overriddenBy]);
    expect(pluginOverrides).toEqual([
      ['acme', undefined],
      ['beta', undefined],
      ['corp', undefined],
    ]);
    const projectCustom = entries.find((entry) => entry.source === 'custom' && entry.scope === 'project');
    expect(projectCustom?.overriddenBy).toBeUndefined();

    const globalCustomOnly = await manager.list({ sources: ['custom'], scopes: ['global'] });
    expect(globalCustomOnly.find((entry) => entry.name === 'deploy')?.overriddenBy).toBeUndefined();
  });

  it('marks overrides only within the same runtime catalog key', async () => {
    const project = await makeProject('p_1');
    const acmeDir = join(root, 'plugins', 'acme', 'skills');
    const managedAcmeDir = join(root, 'managed-plugins', 'acme', 'skills');
    await writeSkill(acmeDir, 'deploy');
    await writeSkill(managedAcmeDir, 'deploy');
    await writeSkill(join(homeDir, 'skills'), 'deploy');
    await writeSkill(join(project.root, '.kimi-code', 'skills'), 'deploy');
    const manager = createManager(
      [{ path: acmeDir, source: 'extra', plugin: { id: 'acme' } }],
      [{ path: managedAcmeDir, source: 'extra', plugin: { id: 'acme' } }],
    );

    const entries = await manager.list({ projectId: 'p_1' });
    const globalCustom = entries.find((entry) => entry.source === 'custom' && entry.scope === 'global');
    expect(globalCustom?.overriddenBy).toEqual({ source: 'custom', scope: 'project', projectId: 'p_1' });
    const marketplaceAcme = entries.find(
      (entry) => entry.source === 'plugin' && entry.path?.startsWith(acmeDir) === true,
    );
    expect(marketplaceAcme?.overriddenBy).toEqual({
      source: 'plugin',
      plugin: { id: 'acme', name: 'Acme Tools' },
    });
    const managedAcme = entries.find(
      (entry) => entry.source === 'plugin' && entry.path?.startsWith(managedAcmeDir) === true,
    );
    expect(managedAcme?.overriddenBy).toBeUndefined();
  });

  it('rejects an unknown project id', async () => {
    await expect(createManager().list({ projectId: 'missing' })).rejects.toMatchObject({
      code: ErrorCodes.WORKSPACE_NOT_FOUND,
    });
  });
});

describe('SkillManager files', () => {
  it('lists files inside a skill directory with SKILL.md first, ignoring VCS and dependency folders', async () => {
    const skillPath = await writeSkill(join(homeDir, 'skills'), 'review');
    const skillDir = dirname(skillPath);
    await mkdir(join(skillDir, 'references', 'deep'), { recursive: true });
    await writeFile(join(skillDir, 'references', 'checklist.md'), '# Checklist\n');
    await writeFile(join(skillDir, 'references', 'deep', 'extra.md'), 'extra\n');
    await mkdir(join(skillDir, '.git'), { recursive: true });
    await writeFile(join(skillDir, '.git', 'HEAD'), 'ref\n');
    await mkdir(join(skillDir, 'node_modules', 'pkg'), { recursive: true });
    await writeFile(join(root, 'outside.md'), 'outside\n');
    await symlink(join(root, 'outside.md'), join(skillDir, 'escape.md'));

    const files = await createManager().listFiles({ path: skillPath });

    expect(files).toEqual([
      { path: 'SKILL.md', kind: 'file' },
      { path: 'references', kind: 'directory' },
      { path: 'references/deep', kind: 'directory' },
      { path: 'references/checklist.md', kind: 'file' },
      { path: 'references/deep/extra.md', kind: 'file' },
    ]);
  });

  it('reads text and binary files inside the skill directory and blocks escapes', async () => {
    const skillPath = await writeSkill(join(homeDir, 'skills'), 'review');
    const skillDir = dirname(skillPath);
    await mkdir(join(skillDir, 'references'), { recursive: true });
    await writeFile(join(skillDir, 'references', 'checklist.md'), '# Checklist\n');
    await writeFile(join(skillDir, 'logo.bin'), new Uint8Array([0x89, 0x00, 0x01]));
    await writeFile(join(root, 'secret.md'), 'secret\n');
    await symlink(join(root, 'secret.md'), join(skillDir, 'link.md'));
    const manager = createManager();

    await expect(manager.readFile({ path: skillPath }, 'references/checklist.md')).resolves.toMatchObject({
      path: 'references/checklist.md',
      content: '# Checklist\n',
      encoding: 'utf-8',
      isBinary: false,
      size: 12,
    });
    await expect(manager.readFile({ path: skillPath }, 'logo.bin')).resolves.toMatchObject({
      encoding: 'base64',
      isBinary: true,
      content: Buffer.from([0x89, 0x00, 0x01]).toString('base64'),
      size: 3,
    });
    await expect(manager.readFile({ path: skillPath }, '../secret.md')).rejects.toMatchObject({
      code: ErrorCodes.REQUEST_INVALID,
    });
    await expect(manager.readFile({ path: skillPath }, 'link.md')).rejects.toMatchObject({
      code: ErrorCodes.REQUEST_INVALID,
    });
    await expect(manager.readFile({ path: skillPath }, 'references/missing.md')).rejects.toMatchObject({
      code: ErrorCodes.SKILL_NOT_FOUND,
    });
  });

  it('returns base64 for non-UTF-8 files without NUL bytes, including invalid bytes past the sample window', async () => {
    const skillPath = await writeSkill(join(homeDir, 'skills'), 'review');
    const skillDir = dirname(skillPath);
    const pdf = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, 0x0a, 0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]);
    const lateInvalid = new Uint8Array([...new TextEncoder().encode('a'.repeat(8100)), 0xff, 0xfe]);
    await writeFile(join(skillDir, 'doc.pdf'), pdf);
    await writeFile(join(skillDir, 'late.bin'), lateInvalid);
    await writeFile(join(skillDir, 'zh.md'), '# 检查清单\n');
    const manager = createManager();

    await expect(manager.readFile({ path: skillPath }, 'doc.pdf')).resolves.toMatchObject({
      encoding: 'base64',
      isBinary: true,
      content: Buffer.from(pdf).toString('base64'),
      size: pdf.byteLength,
    });
    await expect(manager.readFile({ path: skillPath }, 'late.bin')).resolves.toMatchObject({
      encoding: 'base64',
      isBinary: true,
      content: Buffer.from(lateInvalid).toString('base64'),
    });
    await expect(manager.readFile({ path: skillPath }, 'zh.md')).resolves.toMatchObject({
      content: '# 检查清单\n',
      encoding: 'utf-8',
      isBinary: false,
    });
  });

  it('says which skill or file cannot be shown', async () => {
    const skillPath = await writeSkill(join(homeDir, 'skills'), 'review');
    const skillDir = dirname(skillPath);
    await mkdir(join(skillDir, 'references'));
    await writeFile(join(skillDir, 'huge.md'), 'x'.repeat(2 * 1024 * 1024 + 1));
    const manager = createManager();
    const missingSkill = join(homeDir, 'skills', 'missing', 'SKILL.md');

    await expect(manager.readFile({ path: skillPath }, 'references')).rejects.toMatchObject({
      code: ErrorCodes.REQUEST_INVALID,
      message: 'Skill file "references" is not a regular file',
    });
    await expect(manager.readFile({ path: skillPath }, 'huge.md')).rejects.toMatchObject({
      code: ErrorCodes.REQUEST_INVALID,
      message: 'Skill file "huge.md" is too large to preview',
    });
    await expect(manager.listFiles({ path: missingSkill })).rejects.toMatchObject({
      code: ErrorCodes.SKILL_NOT_FOUND,
      message: `Skill "${missingSkill}" was not found`,
    });
    await expect(manager.listFiles({ path: join(skillDir, 'huge.md') })).rejects.toMatchObject({
      code: ErrorCodes.REQUEST_INVALID,
    });
    await expect(manager.readFile({ builtin: 'write-goal' }, 'notes.md')).rejects.toMatchObject({
      code: ErrorCodes.SKILL_NOT_FOUND,
      message: 'Built-in skill "write-goal" has no file "notes.md"',
    });
    await expect(manager.listFiles({ builtin: 'missing' })).rejects.toMatchObject({
      code: ErrorCodes.SKILL_NOT_FOUND,
      message: 'Built-in skill "missing" was not found',
    });
  });

  it('exposes a built-in skill as a single SKILL.md with frontmatter', async () => {
    const manager = createManager();

    await expect(manager.listFiles({ builtin: 'write-goal' })).resolves.toEqual([
      { path: 'SKILL.md', kind: 'file' },
    ]);
    const file = await manager.readFile({ builtin: 'write-goal' }, 'SKILL.md');
    expect(file.content.startsWith('---\nname: write-goal\n')).toBe(true);
    expect(file.isBinary).toBe(false);
  });
});

describe('SkillManager.setEnabled', () => {
  it('disables a project skill by path, then enabling removes the rule again', async () => {
    const project = await makeProject('p_1');
    const path = await writeSkill(join(project.root, '.kimi-code', 'skills'), 'deploy');
    await seedConfig('default_model = "example-model"\n');
    const manager = createManager();

    const disabled = await manager.setEnabled(path, false);

    expect(disabled).toMatchObject({ name: 'deploy', source: 'custom', scope: 'project', projectId: 'p_1', enabled: false });
    expect((await readConfig())['skills']).toEqual({ config: [{ path: disabled.path, enabled: false }] });
    expect((await readConfig())['default_model']).toBe('example-model');

    const enabled = await manager.setEnabled(path, true);

    expect(enabled).toMatchObject({ name: 'deploy', enabled: true });
    expect((await readConfig())['skills'] ?? {}).toEqual({});
  });

  it('replaces an existing rule for the same path instead of appending another one', async () => {
    const path = await writeSkill(join(homeDir, 'skills'), 'notes');
    await seedConfig(
      `[[skills.config]]\nname = "other"\nenabled = false\n\n[[skills.config]]\npath = ${JSON.stringify(path)}\nenabled = true\n`,
    );

    await createManager().setEnabled(path, false);

    expect((await readConfig())['skills']).toEqual({
      config: [
        { name: 'other', enabled: false },
        { path: expect.stringContaining('notes/SKILL.md'), enabled: false },
      ],
    });
  });

  it('adds an enabling path rule when a name rule still disables the skill', async () => {
    const path = await writeSkill(join(homeDir, 'skills'), 'notes');
    await seedConfig('[[skills.config]]\nname = "notes"\nenabled = false\n');

    const entry = await createManager().setEnabled(path, true);

    expect(entry.enabled).toBe(true);
    expect((await readConfig())['skills']).toEqual({
      config: [
        { name: 'notes', enabled: false },
        { path: entry.path, enabled: true },
      ],
    });
  });

  it('rejects plugin skills and unknown paths without writing config', async () => {
    const pluginDir = join(root, 'plugins', 'acme', 'skills');
    const pluginPath = await writeSkill(pluginDir, 'lint');
    await seedConfig('default_model = "example-model"\n');
    const manager = createManager([{ path: pluginDir, source: 'extra', plugin: { id: 'acme' } }]);

    await expect(manager.setEnabled(pluginPath, false)).rejects.toMatchObject({
      code: ErrorCodes.REQUEST_INVALID,
    });
    await expect(manager.setEnabled(join(root, 'missing', 'SKILL.md'), false)).rejects.toMatchObject({
      code: ErrorCodes.SKILL_NOT_FOUND,
    });
    expect(await readConfig()).toEqual({ default_model: 'example-model' });
  });
});

describe('SkillManager.delete', () => {
  it('deletes a custom skill directory and removes its path rules while keeping other rules', async () => {
    const project = await makeProject('p_1');
    const globalPath = await writeSkill(join(homeDir, 'skills'), 'notes');
    await writeFile(join(homeDir, 'skills', 'notes', 'helper.py'), 'print("hi")\n');
    await writeSkill(join(project.root, '.kimi-code', 'skills'), 'notes');
    await seedConfig(
      `[[skills.config]]\nname = "other"\nenabled = false\n\n[[skills.config]]\npath = ${JSON.stringify(globalPath)}\nenabled = false\n`,
    );
    const manager = createManager();

    await manager.delete(globalPath);

    await expect(readdir(join(homeDir, 'skills'))).resolves.toEqual([]);
    expect(await readConfig()).toEqual({ skills: { config: [{ name: 'other', enabled: false }] } });
    const remaining = await manager.list({ sources: ['custom'] });
    expect(remaining.map((entry) => entry.scope)).toEqual(['project']);
  });

  it('removes only the symlink when a skill directory is linked from elsewhere', async () => {
    const targetDir = join(root, 'shared-skills', 'linked');
    const targetPath = await writeSkill(join(root, 'shared-skills'), 'linked');
    const linkPath = join(homeDir, 'skills', 'linked');
    await mkdir(join(homeDir, 'skills'), { recursive: true });
    await symlink(targetDir, linkPath, 'dir');

    await createManager().delete(join(linkPath, 'SKILL.md'));

    await expect(readdir(join(homeDir, 'skills'))).resolves.toEqual([]);
    await expect(readdir(targetDir)).resolves.toContain('SKILL.md');
    expect(targetPath).toContain('SKILL.md');
  });

  it('rejects plugin skills, unknown paths, and files outside a skill subdirectory', async () => {
    const pluginDir = join(root, 'plugins', 'acme', 'skills');
    const pluginPath = await writeSkill(pluginDir, 'lint');
    const homeSkillMd = join(osHomeDir, 'SKILL.md');
    await writeFile(homeSkillMd, '---\nname: home\ndescription: home\n---\n');
    const manager = createManager([{ path: pluginDir, source: 'extra', plugin: { id: 'acme' } }]);

    await expect(manager.delete(pluginPath)).rejects.toMatchObject({ code: ErrorCodes.REQUEST_INVALID });
    await expect(manager.delete(join(root, 'missing', 'SKILL.md'))).rejects.toMatchObject({ code: ErrorCodes.SKILL_NOT_FOUND });
    await expect(manager.delete(homeSkillMd)).rejects.toMatchObject({ code: ErrorCodes.SKILL_NOT_FOUND });
    await expect(readdir(pluginDir)).resolves.toEqual(['lint']);
  });
});
