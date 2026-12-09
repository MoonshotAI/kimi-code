import { describe, expect, it } from 'bun:test';

import {
  InMemorySkillCatalog,
  resolveSkillCatalogBudgetTokens,
} from '#/features/skill/catalog/registry';
import type {
  SkillCatalogUsage,
  SkillDefinition,
  SkillSource,
} from '#/features/skill/catalog/types';

import { stubSkill } from './stubs';

describe('InMemorySkillCatalog skill listing', () => {
  it('groups skills by source under canonical section headings', () => {
    const registry = makeRegistry([
      makeSkill('builtin-a', 'builtin'),
      makeSkill('user-a', 'user'),
      makeSkill('proj-a', 'project'),
      makeSkill('extra-a', 'extra'),
    ]);

    const rendered = registry.getKimiSkillsDescription();

    expect(rendered).toContain('### Project');
    expect(rendered).toContain('### User');
    expect(rendered).toContain('### Extra');
    expect(rendered).toContain('### Built-in');

    const projectIdx = rendered.indexOf('### Project');
    const userIdx = rendered.indexOf('### User');
    const extraIdx = rendered.indexOf('### Extra');
    const builtinIdx = rendered.indexOf('### Built-in');
    expect(projectIdx).toBeLessThan(userIdx);
    expect(userIdx).toBeLessThan(extraIdx);
    expect(extraIdx).toBeLessThan(builtinIdx);

    expect(sectionFor(rendered, '### Project')).toContain('proj-a');
    expect(sectionFor(rendered, '### User')).toContain('user-a');
    expect(sectionFor(rendered, '### Extra')).toContain('extra-a');
    expect(sectionFor(rendered, '### Built-in')).toContain('builtin-a');
    expect(sectionFor(rendered, '### Project')).not.toContain('user-a');
    expect(sectionFor(rendered, '### User')).not.toContain('proj-a');
  });

  it('omits source headings that have no skills', () => {
    const rendered = makeRegistry([makeSkill('alpha', 'user')]).getKimiSkillsDescription();

    expect(rendered).toContain('### User');
    expect(rendered).not.toContain('### Project');
    expect(rendered).not.toContain('### Extra');
    expect(rendered).not.toContain('### Built-in');
  });

  it('renders a No skills placeholder for an empty registry', () => {
    const rendered = new InMemorySkillCatalog().getKimiSkillsDescription();

    expect(rendered.trim()).not.toBe('');
    expect(rendered).toMatch(/no skills/i);
  });

  it('sorts skills alphabetically within a source', () => {
    const rendered = makeRegistry([
      makeSkill('zebra', 'user'),
      makeSkill('alpha', 'user'),
      makeSkill('mango', 'user'),
    ]).getKimiSkillsDescription();

    const alpha = rendered.indexOf('alpha');
    const mango = rendered.indexOf('mango');
    const zebra = rendered.indexOf('zebra');
    expect(alpha).toBeGreaterThan(-1);
    expect(alpha).toBeLessThan(mango);
    expect(mango).toBeLessThan(zebra);
  });

  it('renders each skill as name, path, and description', () => {
    const rendered = makeRegistry([
      makeSkill('alpha', 'user', 'Alpha does things', '/tmp/user/alpha/SKILL.md'),
    ]).getKimiSkillsDescription();

    expect(rendered).toContain('- alpha');
    expect(rendered).toContain('  - Path: /tmp/user/alpha/SKILL.md');
    expect(rendered).toContain('  - Description: Alpha does things');
  });

  it('keeps the first registered same-name skill unless replacement is requested', () => {
    const registry = new InMemorySkillCatalog();
    registry.register(makeSkill('foo', 'project', 'project version'));
    registry.register(makeSkill('foo', 'user', 'user version'));
    registry.register(makeSkill('foo', 'builtin', 'builtin version'));

    const rendered = registry.getKimiSkillsDescription();

    expect(rendered.match(/\n- foo\n/g) ?? []).toHaveLength(1);
    expect(sectionFor(rendered, '### Project')).toContain('foo');
    expect(rendered).toContain('project version');
    expect(rendered).not.toContain('user version');
    expect(rendered).not.toContain('builtin version');
  });

  it('keeps same-name variants available for explicit path selection', () => {
    const primary = {
      ...makeSkill('foo', 'project', 'primary', '/tmp/primary/foo/SKILL.md'),
      workspaceDir: '/tmp/primary',
    };
    const secondary = {
      ...makeSkill('foo', 'project', 'secondary', '/tmp/secondary/foo/SKILL.md'),
      workspaceDir: '/tmp/secondary',
    };
    const registry = makeRegistry([primary]);
    registry.registerVariants([primary, secondary], { replace: true });

    expect(registry.getSkill('foo')?.description).toBe('primary');
    expect(registry.getSkill('foo', secondary.path)?.description).toBe('secondary');
    expect(registry.getSkill('foo', '/tmp/missing/SKILL.md')).toBeUndefined();
    expect(registry.listSkills().map((skill) => skill.description)).toEqual([
      'primary',
      'secondary',
    ]);
    expect(registry.listDefaultSkills().map((skill) => skill.description)).toEqual(['primary']);
    expect(registry.getModelSkillListing()).toContain('Workspace: /tmp/secondary');
  });

  it('registerBuiltinSkill stamps non-builtin skills as builtin', () => {
    const registry = new InMemorySkillCatalog();
    registry.registerBuiltinSkill(makeSkill('theme', 'user'));

    expect(registry.getSkill('theme')).toMatchObject({
      name: 'theme',
      source: 'builtin',
    });
    expect(sectionFor(registry.getKimiSkillsDescription(), '### Built-in')).toContain('theme');
  });
});

describe('InMemorySkillCatalog model skill listing', () => {
  it('lists only model-invocable inline skills without file-loading paths', () => {
    const registry = makeRegistry([
      makeSkill('review', 'user', 'Review code', undefined, {
        type: 'prompt',
        whenToUse: 'When reviewing changes.',
      }),
      makeSkill('private', 'user', 'Private', undefined, {
        disableModelInvocation: true,
      }),
      makeSkill('flow-only', 'user', 'Flow', undefined, { type: 'flow' }),
      makeSkill('sub-step', 'user', 'Sub', undefined, { isSubSkill: true }),
    ]);

    const rendered = registry.getModelSkillListing();

    expect(rendered).toContain('DISREGARD any earlier skill listings');
    expect(rendered).toContain('- review: Review code');
    expect(rendered).toContain('  When to use: When reviewing changes.');
    expect(rendered).not.toContain('Path:');
    expect(rendered).not.toContain('/tmp/user/review/SKILL.md');
    expect(rendered).not.toContain('private');
    expect(rendered).not.toContain('flow-only');
    expect(rendered).not.toContain('sub-step');
  });

  it('lists skill roots after the skills', () => {
    const registry = makeRegistry([makeSkill('review', 'user')]);
    registry.addRoots(['/tmp/project/.agents/skills', '/tmp/user/skills']);

    const rendered = registry.getModelSkillListing();
    const rootsIdx = rendered.indexOf('### Skill roots');

    expect(rootsIdx).toBeGreaterThan(rendered.indexOf('- review: desc'));
    expect(rendered.slice(rootsIdx)).toContain('- `/tmp/project/.agents/skills`');
    expect(rendered.slice(rootsIdx)).toContain('- `/tmp/user/skills`');
  });

  it('returns an empty string when no skills are model-invocable', () => {
    const registry = makeRegistry([
      makeSkill('private', 'user', 'Private', undefined, {
        disableModelInvocation: true,
      }),
      makeSkill('flow-only', 'user', 'Flow', undefined, { type: 'flow' }),
    ]);
    registry.addRoots(['/tmp/user/skills']);

    expect(registry.getModelSkillListing()).toBe('');
  });

  it('keeps descriptions at or below the 250-character limit unchanged', () => {
    const description = 'a'.repeat(250);
    const rendered = makeRegistry([makeSkill('demo', 'user', description)]).getModelSkillListing();

    expect(rendered).toContain(`- demo: ${description}`);
    expect(rendered).not.toContain('...');
  });

  it('truncates long descriptions within the 250-character limit', () => {
    const description = 'a'.repeat(300);
    const rendered = makeRegistry([makeSkill('demo', 'user', description)]).getModelSkillListing();

    expect(rendered).toContain(`- demo: ${'a'.repeat(247)}...`);
    expect(rendered).not.toContain('a'.repeat(250));
  });

  it('does not split a grapheme cluster at the truncation boundary', () => {
    const description = `${'a'.repeat(248)}😀${'b'.repeat(100)}`;
    const rendered = makeRegistry([makeSkill('demo', 'user', description)]).getModelSkillListing();

    expect(rendered).toContain(`- demo: ${'a'.repeat(247)}...`);
    expect(rendered).not.toContain('😀');
    expect(rendered).not.toMatch(
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/,
    );
  });
});

describe('InMemorySkillCatalog prompt rendering', () => {
  it('appends a required verification block when the skill declares one', () => {
    const rendered = new InMemorySkillCatalog().renderSkillPrompt(
      stubSkill('release', {
        content: 'Ship it.',
        metadata: { verify: ['pnpm test --filter release', 'pnpm lint'] },
      }),
      '',
    );

    expect(rendered).toBe(
      'Ship it.\n\n## Verification (required)\n\n' +
        'Do not report this skill as complete until every command below has passed. ' +
        'Running the commands is the check; reviewing your own output is not a substitute.\n' +
        '- `pnpm test --filter release`\n' +
        '- `pnpm lint`',
    );
  });

  it('leaves the prompt untouched when no verification is declared', () => {
    const rendered = new InMemorySkillCatalog().renderSkillPrompt(
      stubSkill('release', { content: 'Ship it.' }),
      '',
    );
    expect(rendered).toBe('Ship it.');
    expect(rendered).not.toContain('Verification');
  });

  it('expands raw, positional, named, and context placeholders', () => {
    const rendered = new InMemorySkillCatalog().renderSkillPrompt(
      stubSkill('commit', {
        dir: '/tmp/skills/commit',
        content:
          'raw=$ARGUMENTS zero=$0 one=$1 second=$ARGUMENTS[1] flag=$flag message=$message dir=${KIMI_SKILL_DIR} session=${KIMI_SESSION_ID}',
        metadata: { arguments: ['flag', 'message'] },
      }),
      '-m "fix login"',
      { sessionId: 'ses_1' },
    );

    expect(rendered).toBe(
      'raw=-m "fix login" zero=-m one=fix login second=fix login flag=-m message=fix login dir=/tmp/skills/commit session=ses_1',
    );
  });

  it('leaves unknown placeholders alone and clears missing indexed values', () => {
    const rendered = new InMemorySkillCatalog().renderSkillPrompt(
      stubSkill('review', {
        dir: '/x',
        content: 'unknown=$missing actual=$0 missing=$1',
      }),
      'hello',
      { sessionId: 's' },
    );

    expect(rendered).toBe('unknown=$missing actual=hello missing=');
  });

  it('treats backslash-dollar as a normal backslash before placeholders', () => {
    const rendered = new InMemorySkillCatalog().renderSkillPrompt(
      stubSkill('review', {
        dir: '/x',
        content: String.raw`raw=\$ARGUMENTS zero=\$0 indexed=\$ARGUMENTS[1] target=\$target`,
        metadata: { arguments: ['target'] },
      }),
      'src/app.ts careful',
    );

    expect(rendered).toBe(
      String.raw`raw=\src/app.ts careful zero=\src/app.ts indexed=\careful target=\src/app.ts`,
    );
  });

  it('appends ARGUMENTS when the body has no argument placeholders', () => {
    const rendered = new InMemorySkillCatalog().renderSkillPrompt(
      stubSkill('review', { content: 'Review this file.' }),
      'src/app.ts',
    );

    expect(rendered).toBe('Review this file.\n\nARGUMENTS: src/app.ts');
  });

  it('expands context placeholders and still appends args when no argument placeholder is used', () => {
    const rendered = new InMemorySkillCatalog().renderSkillPrompt(
      stubSkill('review', {
        dir: '/skills/review',
        content: 'Use ${KIMI_SKILL_DIR}/references/checklist.md.',
      }),
      'src/app.ts',
      { sessionId: 'ses_1' },
    );

    expect(rendered).toBe('Use /skills/review/references/checklist.md.\n\nARGUMENTS: src/app.ts');
  });

  it('does not treat longer variable names as declared argument placeholders', () => {
    const rendered = new InMemorySkillCatalog().renderSkillPrompt(
      stubSkill('review', {
        content: 'Leave $targeted alone.',
        metadata: { arguments: ['target'] },
      }),
      'src/app.ts',
    );

    expect(rendered).toBe('Leave $targeted alone.\n\nARGUMENTS: src/app.ts');
  });

  it('accepts space-separated argument names', () => {
    const rendered = new InMemorySkillCatalog().renderSkillPrompt(
      stubSkill('review', {
        content: 'Target: $target\nMode: $mode',
        metadata: { arguments: 'target mode' },
      }),
      'src/app.ts careful',
    );

    expect(rendered).toBe('Target: src/app.ts\nMode: careful');
  });

  it('ignores numeric argument names so positional placeholders keep shell-like semantics', () => {
    const rendered = new InMemorySkillCatalog().renderSkillPrompt(
      stubSkill('review', {
        content: 'Zero: $0\nOne: $1',
        metadata: { arguments: ['1'] },
      }),
      'first second',
    );

    expect(rendered).toBe('Zero: first\nOne: second');
  });

  it('escapes argument values expanded into loaded skill content', () => {
    const rendered = new InMemorySkillCatalog().renderSkillPrompt(
      stubSkill('review', {
        content: 'target=$target raw=$ARGUMENTS',
        metadata: { arguments: ['target'] },
      }),
      '<src/app.ts> & notes',
    );

    expect(rendered).toBe('target=&lt;src/app.ts&gt; raw=&lt;src/app.ts&gt; & notes');
  });

  it('prepends plugin instructions when a skill came from a plugin root', () => {
    const rendered = new InMemorySkillCatalog().renderSkillPrompt(
      stubSkill('brainstorm', {
        content: 'Brainstorm body.',
        plugin: {
          id: 'superpowers',
          instructions: 'Use AskUserQuestion for clarifying questions.',
        },
      }),
      '',
    );

    expect(rendered).toBe(
      '<plugin-instructions plugin="superpowers">\n' +
        'Use AskUserQuestion for clarifying questions.\n' +
        '</plugin-instructions>\n\nBrainstorm body.',
    );
  });

  it('skips blank plugin instructions', () => {
    const rendered = new InMemorySkillCatalog().renderSkillPrompt(
      stubSkill('brainstorm', {
        content: 'Brainstorm body.',
        plugin: { id: 'superpowers', instructions: '  ' },
      }),
      '',
    );

    expect(rendered).toBe('Brainstorm body.');
  });
});

describe('InMemorySkillCatalog plugin lookup', () => {
  it('keeps plugin-specific lookup when a same-name project skill is registered first', () => {
    const registry = new InMemorySkillCatalog();
    registry.register(makeSkill('review', 'project', 'project skill'));
    registry.register(
      makeSkill(
        'review',
        'extra',
        'plugin skill',
        undefined,
        {},
        {
          id: 'superpowers',
          instructions: 'Use the plugin instructions.',
        },
      ),
    );

    expect(registry.getSkill('review')).toMatchObject({
      description: 'project skill',
      source: 'project',
    });
    expect(registry.getPluginSkill('superpowers', 'review')).toMatchObject({
      description: 'plugin skill',
      source: 'extra',
      plugin: { id: 'superpowers' },
    });
  });

  it('keeps same-named skills from different plugins visible under qualified names only', () => {
    const registry = makeRegistry([
      makeSkill('lark-doc', 'extra', 'from plugin a', undefined, {}, { id: 'plugin-a' }),
      makeSkill('lark-doc', 'extra', 'from plugin b', undefined, {}, { id: 'plugin-b' }),
    ]);

    expect(registry.getSkill('lark-doc')).toBeUndefined();
    expect(registry.getSkill('plugin-a:lark-doc')).toMatchObject({
      description: 'from plugin a',
    });
    expect(registry.getSkill('plugin-b:lark-doc')).toMatchObject({
      description: 'from plugin b',
    });

    const rendered = registry.getModelSkillListing();
    expect(rendered).toContain('- plugin-a:lark-doc: from plugin a');
    expect(rendered).toContain('- plugin-b:lark-doc: from plugin b');
  });

  it('does not let plugin skills shadow bare names from other sources', () => {
    const registry = makeRegistry([
      makeSkill('review', 'extra', 'from plugin', undefined, {}, { id: 'superpowers' }),
      makeSkill('review', 'project', 'from project'),
    ]);

    expect(registry.getSkill('review')).toMatchObject({
      description: 'from project',
      source: 'project',
    });
    expect(registry.getSkill('superpowers:review')).toMatchObject({ description: 'from plugin' });
  });

  it('keeps plugin context on the qualified entry so instructions injection still works', () => {
    const registry = makeRegistry([
      makeSkill(
        'brainstorm',
        'extra',
        'from plugin',
        undefined,
        {},
        {
          id: 'superpowers',
          instructions: 'Use AskUserQuestion.',
        },
      ),
    ]);

    const skill = registry.getSkill('superpowers:brainstorm');
    if (skill === undefined) throw new Error('qualified plugin skill missing');
    expect(skill).toMatchObject({
      name: 'superpowers:brainstorm',
      plugin: { id: 'superpowers' },
    });
    expect(registry.renderSkillPrompt(skill, '')).toContain(
      '<plugin-instructions plugin="superpowers">',
    );
    expect(registry.getPluginSkill('superpowers', 'brainstorm')?.name).toBe('brainstorm');
  });

  it('stays idempotent when a merged catalog re-registers listed skills', () => {
    const base = makeRegistry([
      makeSkill('lark-doc', 'extra', 'from plugin', undefined, {}, { id: 'lark' }),
    ]);

    const merged = new InMemorySkillCatalog();
    for (const skill of base.listSkills()) merged.register(skill, { replace: true });

    expect(merged.getSkill('lark:lark-doc')).toMatchObject({ description: 'from plugin' });
    expect(merged.getSkill('lark:lark:lark-doc')).toBeUndefined();
    expect(merged.getPluginSkill('lark', 'lark-doc')?.name).toBe('lark-doc');
    expect(merged.listSkills().filter((skill) => skill.name === 'lark:lark-doc')).toHaveLength(1);
  });

  it('replaces both the qualified-name and plugin indexes when requested', () => {
    const registry = new InMemorySkillCatalog();
    registry.register(
      makeSkill(
        'review',
        'extra',
        'first',
        undefined,
        {},
        {
          id: 'superpowers',
        },
      ),
    );
    registry.register(
      makeSkill(
        'review',
        'extra',
        'second',
        undefined,
        {},
        {
          id: 'superpowers',
        },
      ),
      { replace: true },
    );

    expect(registry.getSkill('review')).toBeUndefined();
    expect(registry.getSkill('superpowers:review')).toMatchObject({ description: 'second' });
    expect(registry.getPluginSkill('superpowers', 'review')).toMatchObject({
      description: 'second',
    });
  });
});

describe('InMemorySkillCatalog budgeted model skill listing', () => {
  it('computes min(2% of window, 5000) budget tokens', () => {
    expect(resolveSkillCatalogBudgetTokens(undefined)).toBeUndefined();
    expect(resolveSkillCatalogBudgetTokens(0)).toBeUndefined();
    expect(resolveSkillCatalogBudgetTokens(128_000)).toBe(2_560);
    expect(resolveSkillCatalogBudgetTokens(250_000)).toBe(5_000);
    expect(resolveSkillCatalogBudgetTokens(1_000_000)).toBe(5_000);
  });

  it('returns identical listing when within budget', () => {
    const registry = makeRegistry([
      makeSkill('proj-a', 'project', 'Project workflow helper'),
      makeSkill('builtin-a', 'builtin', 'Builtin helper'),
    ]);

    expect(registry.getModelSkillListing({ contextWindowTokens: 128_000 })).toBe(
      registry.getModelSkillListing(),
    );
  });

  it('preserves all skill names and drops excess descriptions under tight budget', () => {
    const longDesc = 'Detailed instructions for handling complex edge cases in automation. '.repeat(3);
    const registry = makeRegistry([
      makeSkill('alpha-builtin', 'builtin', longDesc),
      makeSkill('beta-project', 'project', longDesc),
      makeSkill('gamma-used', 'builtin', longDesc),
    ]);
    const nowMs = 100 * 24 * 60 * 60 * 1000;
    const oldSeen = nowMs - 30 * 24 * 60 * 60 * 1000;
    const usage = new Map<string, SkillCatalogUsage>([
      ['alpha-builtin', { firstSeenAtMs: oldSeen, useCount: 0 }],
      ['beta-project', { firstSeenAtMs: oldSeen, useCount: 0 }],
      ['gamma-used', { firstSeenAtMs: oldSeen, useCount: 3, lastUsedAtMs: nowMs - 1000 }],
    ]);

    const listing = registry.getModelSkillListing({
      maxBudgetTokens: 135,
      usage,
      nowMs,
    });

    expect(listing).toContain('alpha-builtin');
    expect(listing).toContain('beta-project');
    expect(listing).toContain('gamma-used');
    expect(listing).toContain('Some skill descriptions were omitted');
    expect(listing).toContain('- gamma-used: Detailed instructions');
    expect(listing).toContain('\n- alpha-builtin\n');
    expect(listing).toContain('\n- beta-project\n');
  });

  it('prefers recent decayed usage and 7-day new-skill protection over old untouched skills', () => {
    const desc = 'Comprehensive multi-step verification skill description. '.repeat(3);
    const registry = makeRegistry([
      makeSkill('stale-used', 'builtin', desc),
      makeSkill('recent-used', 'builtin', desc),
      makeSkill('brand-new', 'builtin', desc),
      makeSkill('old-unused', 'builtin', desc),
    ]);
    const dayMs = 24 * 60 * 60 * 1000;
    const nowMs = 200 * dayMs;
    const usage = new Map<string, SkillCatalogUsage>([
      ['stale-used', { firstSeenAtMs: nowMs - 90 * dayMs, useCount: 4, lastUsedAtMs: nowMs - 45 * dayMs }],
      ['recent-used', { firstSeenAtMs: nowMs - 90 * dayMs, useCount: 2, lastUsedAtMs: nowMs - 1 * dayMs }],
      ['brand-new', { firstSeenAtMs: nowMs - 2 * dayMs, useCount: 0 }],
      ['old-unused', { firstSeenAtMs: nowMs - 30 * dayMs, useCount: 0 }],
    ]);

    const onlyOneExtra = registry.getModelSkillListing({
      maxBudgetTokens: 115,
      usage,
      nowMs,
    });
    expect(onlyOneExtra).toContain('- recent-used: Comprehensive');
    expect(onlyOneExtra).not.toContain('- stale-used: Comprehensive');

    const withTwoExtras = registry.getModelSkillListing({
      maxBudgetTokens: 215,
      usage,
      nowMs,
    });
    expect(withTwoExtras).toContain('- recent-used: Comprehensive');
    expect(withTwoExtras).toContain('- stale-used: Comprehensive');
    expect(withTwoExtras).not.toContain('- old-unused: Comprehensive');

    const noUsageFavorsNew = registry.getModelSkillListing({
      maxBudgetTokens: 115,
      usage: new Map<string, SkillCatalogUsage>([
        ['brand-new', { firstSeenAtMs: nowMs - 2 * dayMs, useCount: 0 }],
        ['old-unused', { firstSeenAtMs: nowMs - 30 * dayMs, useCount: 0 }],
      ]),
      nowMs,
    });
    expect(noUsageFavorsNew).toContain('- brand-new: Comprehensive');
    expect(noUsageFavorsNew).not.toContain('- old-unused: Comprehensive');
  });
});

function makeRegistry(skills: readonly SkillDefinition[]): InMemorySkillCatalog {
  const registry = new InMemorySkillCatalog();
  for (const skill of skills) registry.register(skill);
  return registry;
}

function makeSkill(
  name: string,
  source: SkillSource,
  description = 'desc',
  skillPath?: string,
  metadata: SkillDefinition['metadata'] = { type: 'prompt' },
  plugin?: SkillDefinition['plugin'],
): SkillDefinition {
  const finalPath = skillPath ?? `/tmp/${source}/${name}/SKILL.md`;
  return stubSkill(name, {
    description,
    path: finalPath,
    dir: finalPath.replace(/\/SKILL\.md$/, ''),
    content: '',
    metadata,
    source,
    plugin,
  });
}

function sectionFor(rendered: string, header: string): string {
  const start = rendered.indexOf(header);
  if (start === -1) return '';
  const next = rendered.indexOf('### ', start + header.length);
  return next === -1 ? rendered.slice(start) : rendered.slice(start, next);
}
