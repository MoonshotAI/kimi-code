import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Emitter } from '#/_base/event';
import type { ILogService } from '#/_base/log/log';
import type { IBootstrapService } from '#/app/bootstrap/bootstrap';
import type { IConfigService } from '#/app/config/config';
import type { IEventService } from '#/app/event/event';
import type { Event2 } from '#/app/event/event2';
import type { IPluginService } from '#/app/plugin/plugin';
import type { Project } from '#/app/project/project';
import type { IAppStateService } from '#/app/state/appState';
import { AppStateService } from '#/app/state/appStateService';
import { IBuiltinSkillSource } from '#/features/skill/catalog/builtinSkillSource';
import { SKILLS_SECTION, type SkillsConfig } from '#/features/skill/catalog/configSection';
import { InMemorySkillDiscovery } from '#/features/skill/catalog/inMemorySkillDiscovery';
import type { SkillContribution } from '#/features/skill/catalog/skillSource';
import type { SkillDefinition } from '#/features/skill/catalog/types';
import { IUserFileSkillSource } from '#/features/skill/catalog/userFileSkillSource';
import { UserSkillCatalogService } from '#/features/skill/catalog/userSkillCatalogService';
import { ProjectSkillCatalogManager } from '#/features/skill/project/projectSkillCatalogManager';
import type { ProjectSkillCatalogService } from '#/features/skill/project/projectSkillCatalogService';
import { SkillsChanged } from '#/features/skill/skillEvents';
import { HostFileSystem } from '#/os/backends/node-local/hostFsService';

import { stubSkill } from '../catalog/stubs';

const noopLog = {
  info: () => {},
  warn: () => {},
  error: () => {},
  debug: () => {},
  trace: () => {},
} as unknown as ILogService;

function makeWorkspace(id: string, root: string): Project {
  return {
    id,
    root,
    name: id,
    kind: 'managed',
    additionalDirs: [],
    createdAt: 0,
    lastOpenedAt: 0,
  };
}

async function seedSkill(root: string, name: string): Promise<void> {
  const dir = join(root, '.kimi-code', 'skills', name);
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, 'SKILL.md'),
    `---\nname: ${name}\ndescription: skill ${name}\n---\n\nBody of ${name}.\n`,
  );
}

describe('ProjectSkillCatalogManager', () => {
  let base = '';
  let realFs: HostFileSystem;

  beforeEach(async () => {
    vi.stubEnv('KIMI_CODE_WATCH', 'true');
    base = await mkdtemp(join(tmpdir(), 'ws-skill-catalogs-'));
    realFs = new HostFileSystem();
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(base, { recursive: true, force: true });
  });

  function setup(options: { initialUserSkills?: readonly SkillDefinition[] } = {}) {
    let userSkills: readonly SkillDefinition[] = options.initialUserSkills ?? [stubSkill('shared-user')];
    let skillsConfig: SkillsConfig;
    const userChanges = new Emitter<void>();
    const storeChanges = new Emitter<void>();
    const sectionListeners = new Set<(event: { domain: string }) => void>();
    const published: SkillsChanged[] = [];
    const projects = new Map<string, Project>();
    const userLoad = vi.fn(async (): Promise<SkillContribution> => ({ skills: userSkills }));
    const userSource: IUserFileSkillSource = {
      _serviceBrand: undefined,
      id: 'user',
      priority: 20,
      onDidChange: userChanges.event,
      load: userLoad,
    };
    const builtinSource: IBuiltinSkillSource = {
      _serviceBrand: undefined,
      id: 'builtin',
      priority: 0,
      load: async () => ({ skills: [] }),
    };
    const config = {
      _serviceBrand: undefined,
      ready: Promise.resolve(),
      get: (section: string) => (section === SKILLS_SECTION ? skillsConfig : undefined),
      onDidSectionChange: (listener: (event: { domain: string }) => void) => {
        sectionListeners.add(listener);
        return { dispose: () => sectionListeners.delete(listener) };
      },
    } as unknown as IConfigService;
    const events = {
      _serviceBrand: undefined,
      publish: (event: Event2<unknown>) => {
        if (event.type === SkillsChanged.type) published.push(event as SkillsChanged);
      },
    } as unknown as IEventService;
    const plugins = {
      onDidReload: () => ({ dispose: () => {} }),
      pluginSkillRoots: async () => [],
      managedPluginSkillRoots: async () => [],
    } as unknown as IPluginService;
    const bootstrap = {
      homeDir: base,
      osHomeDir: base,
      args: {},
      scope: (name: string) => join(base, name),
    } as unknown as IBootstrapService;
    const appState = new AppStateService() as IAppStateService;
    const userCatalog = new UserSkillCatalogService(
      builtinSource,
      userSource,
      plugins,
      new InMemorySkillDiscovery(),
      config,
      realFs,
      appState,
      noopLog,
    );
    const service = new ProjectSkillCatalogManager(
      userCatalog,
      bootstrap,
      config,
      events,
      appState,
      realFs,
      {
        get: async (id: string) => projects.get(id),
        list: async () => [...projects.values()],
        projectDirAt: async () => undefined,
        acceptsWorkDir: async () => true,
      } as never,
      {
        onDidChange: storeChanges.event,
      } as never,
      noopLog,
    );
    return {
      service,
      userCatalog,
      dispose() {
        service.dispose();
        userCatalog.dispose();
      },
      projects,
      published,
      userLoad,
      setUserSkills(next: readonly SkillDefinition[]) {
        userSkills = next;
        userChanges.fire();
      },
      removeWorkspace(id: string) {
        projects.delete(id);
        storeChanges.fire();
      },
      setSkillsConfig(next: SkillsConfig) {
        skillsConfig = next;
        for (const listener of sectionListeners) listener({ domain: SKILLS_SECTION });
      },
    };
  }

  it('exposes the user-level catalog independently and broadcasts global changes without projects', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const dirA = join(base, 'a');
    await seedSkill(dirA, 'skill-a');
    const h = setup();
    try {
      await h.userCatalog.ready;
      expect(h.userCatalog.catalog.listSkills().map((s) => s.name)).toEqual(['shared-user']);

      const updated = new Promise<void>((resolve) => {
        const sub = h.userCatalog.onDidChange(() => { sub.dispose(); resolve(); });
      });
      h.setUserSkills([stubSkill('shared-user'), stubSkill('added-user')]);
      await updated;
      await vi.advanceTimersByTimeAsync(50);

      expect(h.userCatalog.catalog.listSkills().map((s) => s.name)).toEqual(['added-user', 'shared-user']);
      expect(h.published).toHaveLength(1);
      expect(h.published[0]!.payload).toEqual({});
    } finally {
      h.dispose();
      vi.useRealTimers();
    }
  });

  it('reuses one resident catalog per workspace root and loads shared global sources once', async () => {
    const dirA = join(base, 'a');
    const dirB = join(base, 'b');
    await seedSkill(dirA, 'skill-a');
    await seedSkill(dirB, 'skill-b');
    const wsA = makeWorkspace('ws-a', dirA);
    const wsB = makeWorkspace('ws-b', dirB);
    const h = setup();
    h.projects.set(wsA.id, wsA);
    h.projects.set(wsB.id, wsB);
    try {
      const first = h.service.acquire(wsA);
      const again = h.service.acquire(wsA);
      const other = h.service.acquire(wsB);
      expect(again).toBe(first);
      expect(other).not.toBe(first);

      await Promise.all([first.ready, other.ready]);
      expect(h.userLoad).toHaveBeenCalledTimes(1);
      expect(first.catalog.listSkills().map((s) => s.name)).toEqual(['shared-user', 'skill-a']);
      expect(other.catalog.listSkills().map((s) => s.name)).toEqual(['shared-user', 'skill-b']);
    } finally {
      h.dispose();
    }
  });

  it('keeps a separate catalog for a worktree cwd', async () => {
    const dirA = join(base, 'a');
    const tree = join(base, 'a-worktree');
    await seedSkill(dirA, 'main-skill');
    await seedSkill(tree, 'tree-skill');
    const wsA = makeWorkspace('ws-a', dirA);
    const h = setup();
    h.projects.set(wsA.id, wsA);
    try {
      const mainCatalog = h.service.acquire(wsA);
      const treeCatalog = h.service.acquire(wsA, tree, false);
      expect(treeCatalog).not.toBe(mainCatalog);
      await Promise.all([mainCatalog.ready, treeCatalog.ready]);
      expect(mainCatalog.catalog.listSkills().map((s) => s.name)).toEqual(['main-skill', 'shared-user']);
      expect(treeCatalog.catalog.listSkills().map((s) => s.name)).toEqual(['shared-user', 'tree-skill']);
    } finally {
      h.dispose();
    }
  });

  it('suppresses no-op reloads and publishes one global event when a shared source changes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const dirA = join(base, 'a');
    const dirB = join(base, 'b');
    await seedSkill(dirA, 'skill-a');
    await seedSkill(dirB, 'skill-b');
    const wsA = makeWorkspace('ws-a', dirA);
    const wsB = makeWorkspace('ws-b', dirB);
    const h = setup();
    h.projects.set(wsA.id, wsA);
    h.projects.set(wsB.id, wsB);
    try {
      const catalogA = h.service.acquire(wsA);
      const catalogB = h.service.acquire(wsB);
      await Promise.all([catalogA.ready, catalogB.ready]);

      await catalogA.reloadSources(['user', 'explicit', 'extra', 'plugin']);
      await vi.advanceTimersByTimeAsync(50);
      expect(h.published).toHaveLength(0);

      const bothUpdated = Promise.all([
        new Promise<void>((resolve) => {
          const sub = catalogA.onDidChange(() => { sub.dispose(); resolve(); });
        }),
        new Promise<void>((resolve) => {
          const sub = catalogB.onDidChange(() => { sub.dispose(); resolve(); });
        }),
      ]);
      h.setUserSkills([stubSkill('shared-user'), stubSkill('added-user')]);
      await bothUpdated;
      await vi.advanceTimersByTimeAsync(50);
      expect(h.published).toHaveLength(1);
      expect(h.published[0]!.payload).toEqual({});
    } finally {
      h.dispose();
      vi.useRealTimers();
    }
  });

  it('disposes only the deleted workspace catalog when the project store changes', async () => {
    const dirA = join(base, 'a');
    const dirB = join(base, 'b');
    await seedSkill(dirA, 'skill-a');
    await seedSkill(dirB, 'skill-b');
    const wsA = makeWorkspace('ws-a', dirA);
    const wsB = makeWorkspace('ws-b', dirB);
    const h = setup();
    h.projects.set(wsA.id, wsA);
    h.projects.set(wsB.id, wsB);
    try {
      const catalogA = h.service.acquire(wsA);
      const catalogB = h.service.acquire(wsB);
      await Promise.all([catalogA.ready, catalogB.ready]);
      const disposeA = vi.spyOn(catalogA as ProjectSkillCatalogService, 'dispose');
      const disposeB = vi.spyOn(catalogB as ProjectSkillCatalogService, 'dispose');

      h.removeWorkspace(wsA.id);
      await vi.waitFor(() => expect(disposeA).toHaveBeenCalledOnce());
      expect(disposeB).not.toHaveBeenCalled();
      expect(h.service.acquire(wsA)).not.toBe(catalogA);
      expect(h.service.acquire(wsB)).toBe(catalogB);
    } finally {
      h.dispose();
    }
  });
});
