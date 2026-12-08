import { beforeEach, describe, expect, it } from 'vitest';

import { createScopedTestHost, stubPair } from '#/_base/di/test';
import { LifecycleScope } from '#/app/scopes';
import {
  _clearScopedRegistryForTests,
  registerScopedService,
} from '#/_base/di/scope';
import { Emitter } from '#/_base/event';
import { InMemorySkillCatalog } from '#/features/skill/catalog/registry';
import type { SkillCatalog } from '#/features/skill/catalog/types';
import { ISessionSkillCatalog } from '#/features/skill/session/skillCatalog';
import { ISessionSkillCatalogData } from '#/features/skill/session/skillCatalogData';
import { SessionSkillCatalogService } from '#/features/skill/session/skillCatalogService';

import { stubSkill } from '../catalog/stubs';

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

describe('SessionSkillCatalogService (shared workspace view)', () => {
  beforeEach(() => {
    _clearScopedRegistryForTests();
    registerScopedService(LifecycleScope.Session, ISessionSkillCatalog, SessionSkillCatalogService);
  });

  function makeSession(data: ISessionSkillCatalogData) {
    const host = createScopedTestHost([]);
    const session = host.child(LifecycleScope.Session, 's1', [
      stubPair(ISessionSkillCatalogData, data),
    ]);
    return { host, catalog: session.accessor.get(ISessionSkillCatalog) };
  }

  it('exposes the shared workspace catalog directly', async () => {
    const shared = catalogOf(stubSkill('from-workspace'));
    const seed = dataSeed(shared);
    const { host, catalog } = makeSession(seed.data);

    await catalog.load();
    expect(catalog.catalog).toBe(shared);
    expect(catalog.catalog.getSkill('from-workspace')).toBeDefined();
    host.dispose();
  });

  it('reflects workspace updates in place and forwards the source id', async () => {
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

  it('list returns plain summaries of the shared catalog after ready', async () => {
    const seed = dataSeed(
      catalogOf(stubSkill('from-workspace', { description: 'seeded', source: 'project' })),
    );
    const { host, catalog } = makeSession(seed.data);

    const summaries = await catalog.list();
    expect(summaries).toHaveLength(1);
    expect(summaries[0]).toMatchObject({
      name: 'from-workspace',
      description: 'seeded',
      source: 'project',
    });
    expect(Object.keys(summaries[0] ?? {})).not.toContain('content');
    host.dispose();
  });
});
