import { describe, expect, it } from 'vitest';

import {
  SkillsConfigSchema,
  type SkillConfigEntry,
} from '#/features/skill/catalog/configSection';
import { InMemorySkillCatalog } from '#/features/skill/catalog/registry';
import { SkillDisablePolicy } from '#/features/skill/catalog/skillDisablePolicy';

import { stubSkill } from './stubs';

describe('SkillsConfigSchema', () => {
  it.each([
    { config: [{ name: 'review', enabled: false }] },
    { config: [{ path: '/skills/review/SKILL.md', enabled: false }] },
    { config: [{ path: '/skills/review/SKILL.md', enabled: true }] },
    {},
  ])('accepts valid config %j', (config) => {
    expect(SkillsConfigSchema.safeParse(config).success).toBe(true);
  });

  it.each([
    [{ config: [{ enabled: false }] }],
    [{ config: [{ name: 'review', path: '/skills/review/SKILL.md', enabled: false }] }],
    [{ config: [{ name: '', enabled: false }] }],
    [{ config: [{ path: '', enabled: false }] }],
    [{ config: [{ name: 'review' }] }],
  ])('rejects invalid entry %j with a readable issue', (config) => {
    const parsed = SkillsConfigSchema.safeParse(config);
    if (parsed.success) throw new Error('expected invalid config to be rejected');
    expect(parsed.error.issues.length).toBeGreaterThan(0);
  });

  it('explains that name and path are mutually exclusive', () => {
    const parsed = SkillsConfigSchema.safeParse({
      config: [{ name: 'review', path: '/skills/review/SKILL.md', enabled: false }],
    });
    if (parsed.success) throw new Error('expected ambiguous entry to be rejected');
    expect(parsed.error.issues.map((issue) => issue.message)).toContain(
      'exactly one of "name" or "path" must be provided',
    );
  });
});

describe('SkillDisablePolicy with InMemorySkillCatalog', () => {
  it('keeps every skill when no rules are configured', () => {
    const catalog = new InMemorySkillCatalog(new SkillDisablePolicy(undefined));
    catalog.register(stubSkill('review'));

    expect(catalog.listSkills().map((skill) => skill.name)).toEqual(['review']);
    expect(catalog.isDisabled('review')).toBe(false);
  });

  it('disables a skill by case-insensitive name across listings and lookups', () => {
    const catalog = new InMemorySkillCatalog(
      new SkillDisablePolicy({ config: [{ name: 'ReView', enabled: false }] }),
    );
    catalog.register(stubSkill('review'));
    catalog.register(stubSkill('commit'));

    expect(catalog.listSkills().map((skill) => skill.name)).toEqual(['commit']);
    expect(catalog.listDefaultSkills().map((skill) => skill.name)).toEqual(['commit']);
    expect(catalog.listInvocableSkills().map((skill) => skill.name)).toEqual(['commit']);
    expect(catalog.getModelSkillListing()).not.toContain('review');
    expect(catalog.getModelSkillListing()).toContain('commit');
    expect(catalog.getSkill('review')).toBeUndefined();
    expect(catalog.isDisabled('REVIEW')).toBe(true);
    expect(catalog.isDisabled('commit')).toBe(false);
    expect(catalog.getSkippedByPolicy()).toEqual([
      { path: '/skills/review/SKILL.md', type: 'skill', reason: 'disabled' },
    ]);
  });

  it('disables every variant by name and a single variant by absolute path', () => {
    const userCopy = stubSkill('review', { path: '/home/me/.agents/skills/review/SKILL.md' });
    const projectCopy = stubSkill('review', {
      path: '/work/.agents/skills/review/SKILL.md',
      source: 'project',
    });

    const byName = new InMemorySkillCatalog(
      new SkillDisablePolicy({ config: [{ name: 'review', enabled: false }] }),
    );
    byName.registerVariants([userCopy, projectCopy]);
    expect(byName.listSkills()).toEqual([]);
    expect(byName.isDisabled('review', projectCopy.path)).toBe(true);

    const byPath = new InMemorySkillCatalog(
      new SkillDisablePolicy({ config: [{ path: projectCopy.path, enabled: false }] }),
    );
    byPath.register(userCopy, { replace: true });
    byPath.registerVariants([userCopy, projectCopy], { replace: true });

    expect(byPath.listSkills().map((skill) => skill.path)).toEqual([userCopy.path]);
    expect(byPath.getSkill('review')).toEqual(userCopy);
    expect(byPath.getSkill('review', projectCopy.path)).toBeUndefined();
    expect(byPath.isDisabled('review')).toBe(true);
    expect(byPath.isDisabled('review', projectCopy.path)).toBe(true);
    expect(byPath.isDisabled('review', userCopy.path)).toBe(false);
  });

  it('lets the last matching rule win', () => {
    const entries: SkillConfigEntry[] = [
      { name: 'review', enabled: false },
      { path: '/skills/review/SKILL.md', enabled: true },
      { name: 'commit', enabled: false },
    ];
    const catalog = new InMemorySkillCatalog(new SkillDisablePolicy({ config: entries }));
    catalog.register(stubSkill('review', { path: '/skills/review/SKILL.md' }));
    catalog.register(stubSkill('commit', { path: '/skills/commit/SKILL.md' }));

    expect(catalog.listSkills().map((skill) => skill.name)).toEqual(['review']);
    expect(catalog.isDisabled('review')).toBe(false);
    expect(catalog.isDisabled('commit')).toBe(true);
  });

  it.each(['deploy', 'team:deploy'])('matches plugin skills by %s', (configuredName) => {
    const catalog = new InMemorySkillCatalog(
      new SkillDisablePolicy({ config: [{ name: configuredName, enabled: false }] }),
    );
    catalog.register(stubSkill('deploy', { plugin: { id: 'team' } }));

    expect(catalog.listSkills()).toEqual([]);
    expect(catalog.getPluginSkill('team', 'deploy')).toBeUndefined();
    expect(catalog.isDisabled('team:deploy')).toBe(true);
  });

  it('normalizes dot segments and Windows path casing before matching', () => {
    const posix = new InMemorySkillCatalog(
      new SkillDisablePolicy({ config: [{ path: '/skills/nested/../review/SKILL.md', enabled: false }] }),
    );
    posix.register(stubSkill('review', { path: '/skills/review/SKILL.md' }));
    expect(posix.listSkills()).toEqual([]);

    const windows = new InMemorySkillCatalog(
      new SkillDisablePolicy({ config: [{ path: 'C:\\Users\\me\\Skills\\Review\\SKILL.md', enabled: false }] }),
    );
    windows.register(stubSkill('review', { path: 'c:/users/me/skills/review/SKILL.md' }));
    expect(windows.listSkills()).toEqual([]);
  });

  it('promotes a surviving variant when the default copy is disabled by path', () => {
    const primary = stubSkill('review', {
      path: '/work/.agents/skills/review/SKILL.md',
      source: 'project',
      workspaceDir: '/work',
    });
    const secondary = stubSkill('review', {
      path: '/work-extra/.agents/skills/review/SKILL.md',
      source: 'project',
      workspaceDir: '/work-extra',
    });
    const catalog = new InMemorySkillCatalog(
      new SkillDisablePolicy({ config: [{ path: primary.path, enabled: false }] }),
    );

    catalog.applyContribution({
      skills: [primary],
      variants: [primary, secondary],
    });

    expect(catalog.getSkill('review')).toEqual(secondary);
    expect(catalog.listDefaultSkills()).toEqual([secondary]);
    expect(catalog.listSkills()).toEqual([secondary]);
    expect(catalog.getSkill('review', primary.path)).toBeUndefined();
    expect(catalog.isDisabled('review', primary.path)).toBe(true);
  });

  it('falls back to a lower-priority default when every variant in the overriding source is disabled', () => {
    const userCopy = stubSkill('review', { path: '/home/me/review/SKILL.md' });
    const projectPrimary = stubSkill('review', {
      path: '/work/.agents/skills/review/SKILL.md',
      source: 'project',
    });
    const projectSecondary = stubSkill('review', {
      path: '/work-extra/.agents/skills/review/SKILL.md',
      source: 'project',
    });
    const catalog = new InMemorySkillCatalog(
      new SkillDisablePolicy({
        config: [
          { path: projectPrimary.path, enabled: false },
          { path: projectSecondary.path, enabled: false },
        ],
      }),
    );

    catalog.applyContribution({ skills: [userCopy], variants: [userCopy] });
    catalog.applyContribution({
      skills: [projectPrimary],
      variants: [projectPrimary, projectSecondary],
    });

    expect(catalog.getSkill('review')).toEqual(userCopy);
    expect(catalog.listSkills()).toEqual([userCopy]);
  });

  const symlinkTargets: Readonly<Record<string, string>> = {
    '/home/me/.agents/skills': '/shared/skills',
    '/work/.agents/skills/review': '/shared/dir-skill',
    '/work/.agents/skills/file-skill/SKILL.md': '/shared/target/SKILL.md',
    '/work/.agents/skills/flat.md': '/shared/flat-target.md',
  };

  const resolveFakeRealpath = async (value: string): Promise<string> => {
    for (const [link, target] of Object.entries(symlinkTargets).toSorted(
      (a, b) => b[0].length - a[0].length,
    )) {
      if (value === link) return target;
      if (value.startsWith(`${link}/`)) return `${target}${value.slice(link.length)}`;
    }
    return value;
  };

  it.each([
    ['root symlink via linked path', '/home/me/.agents/skills/review/SKILL.md', '/shared/skills/review/SKILL.md'],
    ['root symlink via real path', '/shared/skills/review/SKILL.md', '/shared/skills/review/SKILL.md'],
    ['skill directory symlink via advertised path', '/work/.agents/skills/review/SKILL.md', '/work/.agents/skills/review/SKILL.md'],
    ['skill directory symlink via real path', '/shared/dir-skill/SKILL.md', '/work/.agents/skills/review/SKILL.md'],
    ['SKILL.md file symlink via advertised path', '/work/.agents/skills/file-skill/SKILL.md', '/work/.agents/skills/file-skill/SKILL.md'],
    ['SKILL.md file symlink via real path', '/shared/target/SKILL.md', '/work/.agents/skills/file-skill/SKILL.md'],
    ['flat .md symlink via advertised path', '/work/.agents/skills/flat.md', '/work/.agents/skills/flat.md'],
    ['flat .md symlink via real path', '/shared/flat-target.md', '/work/.agents/skills/flat.md'],
  ])('disables a %s', async (_label, configuredPath, discoveredPath) => {
    const policy = await SkillDisablePolicy.create(
      { config: [{ path: configuredPath, enabled: false }] },
      resolveFakeRealpath,
      [discoveredPath],
    );
    const catalog = new InMemorySkillCatalog(policy);
    catalog.register(stubSkill('review', { path: discoveredPath }));

    expect(catalog.listSkills()).toEqual([]);
    expect(catalog.isDisabled('review')).toBe(true);
    expect(catalog.isDisabled('review', configuredPath)).toBe(true);
    expect(catalog.isDisabled('review', discoveredPath)).toBe(true);
  });
});
