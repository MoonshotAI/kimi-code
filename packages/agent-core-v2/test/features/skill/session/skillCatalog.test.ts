import { describe, expect, it } from 'vitest';

import { createScopedTestHost, stubPair, type ScopedTestServices } from '#/_base/di/test';
import { LifecycleScope } from '#/app/scopes';
import { Emitter } from '#/_base/event';
import { IConfigService } from '#/app/config/config';
import { InMemorySkillCatalog } from '#/features/skill/catalog/registry';
import { SkillDisablePolicy } from '#/features/skill/catalog/skillDisablePolicy';
import type { SkillCatalog } from '#/features/skill/catalog/types';
import { getSkillLoadWarnings, ISessionSkillCatalog, type ISkillCatalogSink } from '#/features/skill/session/skillCatalog';
import { ISessionSkillCatalogData } from '#/features/skill/session/skillCatalogData';
import { SessionSkillCatalogService } from '#/features/skill/session/skillCatalogService';
import { ISessionStateService } from '#/session/state/sessionState';
import { SessionStateService } from '#/session/state/sessionStateService';
import { IProjectStateService } from '#/project/state/projectState';
import { ProjectStateService } from '#/project/state/projectStateService';

import { stubSkill } from '../catalog/stubs';

const scopedTestServices: ScopedTestServices = {
  session: (add) => {
    add(ISessionStateService, SessionStateService);
    add(ISessionSkillCatalog, SessionSkillCatalogService);
  },
};

function dataSeed(initial: InMemorySkillCatalog): {
  readonly data: ISessionSkillCatalogData;
  readonly changes: Emitter<string>;
  replace(next: InMemorySkillCatalog): void;
} {
  let current: SkillCatalog = initial;
  const changes = new Emitter<string>();
  return {
    changes,
    data: {
      _serviceBrand: undefined,
      ready: Promise.resolve(),
      onDidChange: changes.event,
      get catalog() {
        return current;
      },
    },
    replace(next: InMemorySkillCatalog) {
      current = next;
    },
  };
}

function catalogOf(...skills: readonly ReturnType<typeof stubSkill>[]): InMemorySkillCatalog {
  const catalog = new InMemorySkillCatalog();
  for (const skill of skills) catalog.register(skill, { replace: true });
  return catalog;
}

describe('SessionSkillCatalogService (seed view)', () => {
  function makeSession(data: ISessionSkillCatalogData) {
    const host = createScopedTestHost([], scopedTestServices);
    const session = host.child(LifecycleScope.Session, 's1', [
      stubPair(ISessionSkillCatalogData, data),
      stubPair(IProjectStateService, new ProjectStateService()),
      stubPair(IConfigService, { get: () => undefined } as unknown as IConfigService),
    ]);
    return { host, catalog: session.accessor.get(ISessionSkillCatalog) };
  }

  it('reports a load failure without treating a disabled skill as broken', async () => {
    const base = new InMemorySkillCatalog(
      new SkillDisablePolicy({ config: [{ path: '/ignored/SKILL.md', enabled: false }] }),
    );
    base.recordSkipped([
      { path: '/off/SKILL.md', type: 'skill', reason: 'disabled' },
      { path: '/ignored/SKILL.md', type: 'invalid-frontmatter', reason: 'Missing frontmatter in /ignored/SKILL.md' },
      { path: '/bad/SKILL.md', type: 'invalid-frontmatter', reason: 'Invalid frontmatter in /bad/SKILL.md' },
    ]);
    const { host, catalog } = makeSession(dataSeed(base).data);
    try {
      expect(await getSkillLoadWarnings(catalog)).toEqual([
        { code: 'skill-load-failed', message: 'Invalid frontmatter in /bad/SKILL.md', severity: 'warning' },
      ]);
    } finally {
      host.dispose();
    }
  });

  it('exposes the seeded snapshot after ready', async () => {
    const seed = dataSeed(catalogOf(stubSkill('from-workspace')));
    const { host, catalog } = makeSession(seed.data);

    await catalog.load();
    expect(catalog.catalog.getSkill('from-workspace')).toBeDefined();
    host.dispose();
  });

  it('re-folds and forwards the source id when the seed fires a change', async () => {
    const seed = dataSeed(catalogOf(stubSkill('before')));
    const { host, catalog } = makeSession(seed.data);
    await catalog.load();

    const seen: string[] = [];
    const subscription = catalog.onDidChange((sourceId) => seen.push(sourceId));
    seed.replace(catalogOf(stubSkill('after')));
    seed.changes.fire('workspace');

    expect(catalog.catalog.getSkill('before')).toBeUndefined();
    expect(catalog.catalog.getSkill('after')).toBeDefined();
    expect(seen).toEqual(['workspace']);
    subscription.dispose();
    host.dispose();
  });

  it('merges ad-hoc sink contributions over the seed and drops them on remove', async () => {
    const seed = dataSeed(catalogOf(stubSkill('shared', { description: 'from workspace' })));
    const { host, catalog } = makeSession(seed.data);
    await catalog.load();

    const sink = catalog as unknown as ISkillCatalogSink;
    sink.set(
      'adhoc',
      { skills: [stubSkill('shared', { description: 'from adhoc' }), stubSkill('adhoc-only')] },
      { priority: 40 },
    );
    expect(catalog.catalog.getSkill('shared')?.description).toBe('from adhoc');
    expect(catalog.catalog.getSkill('adhoc-only')).toBeDefined();

    sink.remove('adhoc');
    expect(catalog.catalog.getSkill('shared')?.description).toBe('from workspace');
    expect(catalog.catalog.getSkill('adhoc-only')).toBeUndefined();
    host.dispose();
  });

  it('reload re-folds the current seed without rescanning and fires catalog', async () => {
    const seed = dataSeed(catalogOf(stubSkill('one')));
    const { host, catalog } = makeSession(seed.data);
    await catalog.load();

    seed.replace(catalogOf(stubSkill('two')));
    const seen: string[] = [];
    const subscription = catalog.onDidChange((sourceId) => seen.push(sourceId));
    await catalog.reload();

    expect(catalog.catalog.getSkill('two')).toBeDefined();
    expect(seen).toEqual(['catalog']);
    subscription.dispose();
    host.dispose();
  });

  it('list returns plain summaries of the merged catalog after ready', async () => {
    const seed = dataSeed(
      catalogOf(stubSkill('from-workspace', { description: 'seeded', source: 'project' })),
    );
    const { host, catalog } = makeSession(seed.data);
    (catalog as unknown as ISkillCatalogSink).set(
      'adhoc',
      { skills: [stubSkill('adhoc-only', { source: 'extra' })] },
      { priority: 40 },
    );

    const summaries = await catalog.list();
    expect(summaries).toHaveLength(2);
    const seeded = summaries.find((summary) => summary.name === 'from-workspace');
    expect(seeded).toMatchObject({
      name: 'from-workspace',
      description: 'seeded',
      source: 'project',
    });
    expect(Object.keys(seeded ?? {})).not.toContain('content');
    expect(summaries.some((summary) => summary.name === 'adhoc-only')).toBe(true);
    host.dispose();
  });
});
