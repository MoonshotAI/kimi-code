import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';

import { join } from 'pathe';
import { parse as parseToml } from 'smol-toml';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { SyncDescriptor } from '#/_base/di/descriptors';
import { DisposableStore } from '#/_base/di/lifecycle';
import { TestInstantiationService } from '#/_base/di/test';
import { ILogService } from '#/_base/log/log';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IConfigRegistry, IConfigService } from '#/app/config/config';
import { ConfigRegistry, ConfigService } from '#/app/config/configService';
import { IFlagService } from '#/app/flag/flag';
import { IPluginService } from '#/app/plugin/plugin';
import { ErrorCodes } from '#/errors';
import { FileSkillDiscovery } from '#/features/skill/catalog/fileSkillDiscovery';
import { ISkillDiscovery } from '#/features/skill/catalog/skillDiscovery';
import type { SkillRoot } from '#/features/skill/catalog/types';
import {
  ISkillManager,
  SkillManager,
  type SkillManagerProject,
} from '#/features/skill/manager/skillManager';
import { HostFileSystem } from '#/os/backends/node-local/hostFsService';
import { IHostFileSystem } from '#/os/interface/hostFileSystem';
import { InMemoryStorageService } from '#/persistence/backends/memory/inMemoryStorageService';
import { TomlAtomicDocumentStore } from '#/persistence/backends/node-fs/atomicDocumentStore';
import { IAtomicTomlDocumentStore } from '#/persistence/interface/atomicDocumentStore';
import { IFileSystemStorageService } from '#/persistence/interface/storage';

import { stubLog } from '../../../_base/log/stubs';
import { stubBootstrap } from '../../../app/bootstrap/stubs';
import { stubFlag } from '../../../app/flag/stubs';

let root: string;
let homeDir: string;
let osHomeDir: string;
let storage: InMemoryStorageService;
let disposables: DisposableStore;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'kimi-skill-manager-'));
  homeDir = join(root, 'kimi-home');
  osHomeDir = join(root, 'os-home');
  await mkdir(homeDir, { recursive: true });
  await mkdir(osHomeDir, { recursive: true });
  storage = new InMemoryStorageService();
  disposables = new DisposableStore();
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

async function makeProject(id: string, name = id): Promise<SkillManagerProject> {
  const projectRoot = join(root, name);
  await mkdir(join(projectRoot, '.git'), { recursive: true });
  return { id, root: projectRoot, additionalDirs: [] };
}

async function seedConfig(text: string): Promise<void> {
  await storage.write('', 'config.toml', new TextEncoder().encode(text));
}

async function readConfig(): Promise<Record<string, unknown>> {
  const bytes = await storage.read('', 'config.toml');
  return parseToml(new TextDecoder().decode(bytes ?? new Uint8Array())) as Record<string, unknown>;
}

function createManager(pluginRoots: readonly SkillRoot[] = []): ISkillManager {
  const ix = disposables.add(new TestInstantiationService());
  ix.stub(ILogService, stubLog());
  ix.stub(IBootstrapService, stubBootstrap(homeDir, {}, {}, osHomeDir));
  ix.stub(IFileSystemStorageService, storage);
  ix.set(IAtomicTomlDocumentStore, new SyncDescriptor(TomlAtomicDocumentStore));
  ix.set(IConfigRegistry, new SyncDescriptor(ConfigRegistry));
  ix.set(IConfigService, new SyncDescriptor(ConfigService));
  ix.stub(IFlagService, stubFlag());
  ix.stub(IHostFileSystem, new HostFileSystem());
  ix.set(ISkillDiscovery, new SyncDescriptor(FileSkillDiscovery));
  ix.stub(IPluginService, {
    pluginSkillRoots: async () => pluginRoots,
    managedPluginSkillRoots: async () => [],
    listPlugins: async () => [{ id: 'acme', displayName: 'Acme Tools' }],
  } as unknown as IPluginService);
  ix.set(ISkillManager, new SyncDescriptor(SkillManager));
  return ix.get(ISkillManager);
}

describe('SkillManager.list', () => {
  it('lists same-named global and project skills separately, including disabled ones', async () => {
    const project = await makeProject('p_1');
    const globalPath = await writeSkill(join(homeDir, 'skills'), 'deploy');
    const projectPath = await writeSkill(join(project.root, '.kimi-code', 'skills'), 'deploy');
    await seedConfig(`[[skills.config]]\npath = ${JSON.stringify(projectPath)}\nenabled = false\n`);

    const entries = await createManager().list([project]);

    const deploys = entries.filter((entry) => entry.name === 'deploy');
    expect(deploys).toEqual([
      expect.objectContaining({
        scope: 'global',
        path: expect.stringContaining('kimi-home/skills/deploy/SKILL.md'),
        projectIds: [],
        enabled: true,
        toggleable: true,
      }),
      expect.objectContaining({
        scope: 'project',
        path: expect.stringContaining('/.kimi-code/skills/deploy/SKILL.md'),
        projectIds: ['p_1'],
        enabled: false,
        toggleable: true,
      }),
    ]);
    expect(globalPath).not.toBe(projectPath);
  });

  it('groups by scope and reports plugin and builtin skills as not toggleable', async () => {
    const pluginDir = join(root, 'plugins', 'acme', 'skills');
    await writeSkill(pluginDir, 'lint');
    await writeSkill(join(homeDir, 'skills'), 'notes');

    const entries = await createManager([
      { path: pluginDir, source: 'extra', plugin: { id: 'acme' } },
    ]).list([]);

    const scopes = entries.map((entry) => entry.scope);
    expect(scopes).toEqual([...scopes].toSorted((a, b) =>
      ['global', 'project', 'plugin', 'builtin'].indexOf(a) - ['global', 'project', 'plugin', 'builtin'].indexOf(b),
    ));
    expect(entries.find((entry) => entry.name === 'notes')).toMatchObject({ scope: 'global' });
    expect(entries.find((entry) => entry.scope === 'plugin')).toMatchObject({
      plugin: { id: 'acme', name: 'Acme Tools' },
      toggleable: false,
    });
    const builtin = entries.filter((entry) => entry.scope === 'builtin');
    expect(builtin.length).toBeGreaterThan(0);
    for (const entry of builtin) {
      expect(entry.path).toBeUndefined();
      expect(entry.toggleable).toBe(false);
    }
  });

  it('lists a project skill once with every project that resolves to the same skill root', async () => {
    const project = await makeProject('p_1', 'repo');
    const nested = { id: 'p_2', root: join(project.root, 'packages', 'app'), additionalDirs: [] };
    await mkdir(nested.root, { recursive: true });
    await writeSkill(join(project.root, '.agents', 'skills'), 'release');

    const entries = await createManager().list([project, nested]);

    expect(entries.filter((entry) => entry.name === 'release')).toEqual([
      expect.objectContaining({ scope: 'project', projectIds: ['p_1', 'p_2'] }),
    ]);
  });
});

describe('SkillManager.setEnabled', () => {
  it('disables by path, then enabling removes the rule again', async () => {
    const project = await makeProject('p_1');
    const path = await writeSkill(join(project.root, '.kimi-code', 'skills'), 'deploy');
    await seedConfig('default_model = "example-model"\n');
    const manager = createManager();

    const disabled = await manager.setEnabled(path, false, [project]);

    expect(disabled).toMatchObject({ name: 'deploy', scope: 'project', enabled: false });
    expect((await readConfig())['skills']).toEqual({ config: [{ path: disabled.path, enabled: false }] });
    expect((await readConfig())['default_model']).toBe('example-model');

    const enabled = await manager.setEnabled(path, true, [project]);

    expect(enabled).toMatchObject({ name: 'deploy', enabled: true });
    expect((await readConfig())['skills'] ?? {}).toEqual({});
  });

  it('replaces an existing rule for the same path instead of appending another one', async () => {
    const path = await writeSkill(join(homeDir, 'skills'), 'notes');
    await seedConfig(
      `[[skills.config]]\nname = "other"\nenabled = false\n\n[[skills.config]]\npath = ${JSON.stringify(path)}\nenabled = true\n`,
    );

    await createManager().setEnabled(path, false, []);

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

    const entry = await createManager().setEnabled(path, true, []);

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

    await expect(manager.setEnabled(pluginPath, false, [])).rejects.toMatchObject({
      code: ErrorCodes.REQUEST_INVALID,
    });
    await expect(manager.setEnabled(join(root, 'missing', 'SKILL.md'), false, [])).rejects.toMatchObject({
      code: ErrorCodes.SKILL_NOT_FOUND,
    });
    expect(await readConfig()).toEqual({ default_model: 'example-model' });
  });
});
