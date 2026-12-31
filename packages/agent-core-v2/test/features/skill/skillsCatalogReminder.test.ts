import type { PromptOrigin } from '#/agent/contextMemory/types';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'pathe';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { Emitter } from '#/_base/event';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentToolPolicyService } from '#/agent/toolPolicy/toolPolicy';
import { DEFAULT_AGENT_PROFILE_NAME } from '#/app/agentProfileCatalog/agentProfileCatalog';
import { parseSkillText } from '#/features/skill/catalog/parser';
import { InMemorySkillCatalog } from '#/features/skill/catalog/registry';
import { ISessionSkillCatalog } from '#/features/skill/session/skillCatalog';
import type { SkillCatalog, SkillDefinition } from '#/features/skill/catalog/types';
import {
  createTestAgent,
  hostEnvironmentServices,
  InMemoryWireRecordPersistence,
  openTestAgent,
  sessionService,
  useTestkitModel,
  type TestAgentContext,
  type TestAgentServiceOverride,
} from '../../harness';
import {
  compactForReminderTest,
  reminderTexts,
  runReminderTurn,
  runSubagentReminderTurn,
} from '../../harness/stateReminders';

function systemReminder(lines: readonly string[]): string {
  return ['<system-reminder>', ...lines, '</system-reminder>'].join('\n');
}

function skillCatalogOverride(listing: { value: string }, change: Emitter<string>): TestAgentServiceOverride {
  return sessionService(ISessionSkillCatalog, {
    _serviceBrand: undefined,
    catalog: {
      getModelSkillListing: () => listing.value,
    } as unknown as SkillCatalog,
    ready: Promise.resolve(),
    onDidChange: change.event,
    load: async () => {},
    reload: async () => {},
    list: async () => [],
  });
}

describe('skills_catalog reminder', () => {
  const model = useTestkitModel();
  let ctx: TestAgentContext | undefined;
  let homeDir: string;
  let workDir: string;
  let listing: { value: string };
  let change: Emitter<string>;

  beforeEach(async () => {
    homeDir = await mkdtemp(join(tmpdir(), 'kimi-skills-rem-home-'));
    workDir = await mkdtemp(join(tmpdir(), 'kimi-skills-rem-work-'));
    listing = { value: 'DISREGARD any earlier skill listings. Current skills:\n- demo: Demo skill' };
    change = new Emitter<string>();
  });

  afterEach(async () => {
    change.dispose();
    await ctx?.dispose();
    ctx = undefined;
    await rm(homeDir, { recursive: true, force: true });
    await rm(workDir, { recursive: true, force: true });
  });

  async function openWithListing(options: Record<string, unknown> = {}): Promise<IAgentLoopService> {
    ctx = await openTestAgent({ enableSpContextReminders: true }, 
      { model: model(), cwd: workDir, ...options },
      hostEnvironmentServices(homeDir),
      skillCatalogOverride(listing, change),
    );
    const loop = ctx.get(IAgentLoopService);
    await loop.bindProfile({ profile: DEFAULT_AGENT_PROFILE_NAME, model: 'mock-model' });
    return loop;
  }

  it('injects skill listing with active Skill prose on first step and stays quiet while unchanged', async () => {
    const loop = await openWithListing();
    expect(loop.getActiveToolNames()).toContain('Skill');

    await runReminderTurn(ctx!, model());
    const texts = reminderTexts(ctx!, 'skills_catalog');
    expect(texts).toHaveLength(1);
    expect(texts[0]).toContain('# Skills');
    expect(texts[0]).toContain('invoke them with the `Skill` tool');
    expect(texts[0]).toContain('DISREGARD any earlier skill listings. Current skills:');
    expect(texts[0]).toContain('- demo: Demo skill');

    expect(loop.getSystemPrompt()).not.toContain('# Skills');
    expect(loop.getSystemPrompt()).not.toContain('Demo skill');

    await runReminderTurn(ctx!, model());
    expect(reminderTexts(ctx!, 'skills_catalog')).toHaveLength(1);
    expect(reminderTexts(ctx!, 'skills_change')).toHaveLength(0);
  });

  it('emits only skill diff when catalog changes and skips transient churn that settles back', async () => {
    await openWithListing();
    await runReminderTurn(ctx!, model());

    listing.value = 'DISREGARD any earlier skill listings.\n- updated: Updated skill';
    change.fire('test');
    listing.value = 'DISREGARD any earlier skill listings. Current skills:\n- demo: Demo skill';
    await runReminderTurn(ctx!, model());
    expect(reminderTexts(ctx!, 'skills_catalog')).toHaveLength(1);

    listing.value = 'DISREGARD any earlier skill listings.\n- updated: Updated skill';
    change.fire('test');
    await runReminderTurn(ctx!, model());
    const texts = reminderTexts(ctx!, 'skills_catalog');
    expect(texts).toHaveLength(2);
    expect(texts[1]).toContain('- updated: Updated skill');
    expect(texts[1]).not.toContain('supersedes any earlier skill listing');
    expect(texts[1]).not.toContain('- demo: Demo skill');
    expect(texts[1]).toContain('demo');
    expect(reminderTexts(ctx!, 'skills_change')).toHaveLength(0);
  });

  it('does not inject when Skill tool is inactive and skips re-emitting after toggle when listing is unchanged', async () => {
    await openWithListing();
    const toolPolicy = ctx!.get(IAgentToolPolicyService);

    await runReminderTurn(ctx!, model());
    expect(reminderTexts(ctx!, 'skills_catalog')).toHaveLength(1);

    await toolPolicy.setSessionDisabledTools(['Skill']);
    expect(toolPolicy.isToolActive('Skill')).toBe(false);
    await runReminderTurn(ctx!, model());
    expect(reminderTexts(ctx!, 'skills_catalog')).toHaveLength(1);

    await toolPolicy.setSessionDisabledTools([]);
    expect(toolPolicy.isToolActive('Skill')).toBe(true);
    await runReminderTurn(ctx!, model());
    expect(reminderTexts(ctx!, 'skills_catalog')).toHaveLength(1);
  });

  it('never injects skills_catalog when Skill tool is disabled globally', async () => {
    await openWithListing({ initialConfig: { tools: { disabled: ['Skill'] } } });
    expect(ctx!.get(IAgentToolPolicyService).isToolActive('Skill')).toBe(false);

    await runReminderTurn(ctx!, model());
    await runReminderTurn(ctx!, model());
    expect(reminderTexts(ctx!, 'skills_catalog')).toHaveLength(0);
  });

  it('re-injects full listing after compaction', async () => {
    await openWithListing();
    await runReminderTurn(ctx!, model());
    expect(reminderTexts(ctx!, 'skills_catalog')).toHaveLength(1);

    await compactForReminderTest(ctx!, model());
    expect(reminderTexts(ctx!, 'skills_catalog')).toHaveLength(0);

    await runReminderTurn(ctx!, model());
    const texts = reminderTexts(ctx!, 'skills_catalog');
    expect(texts).toHaveLength(1);
    expect(texts[0]).toContain('- demo: Demo skill');

    await runReminderTurn(ctx!, model());
    expect(reminderTexts(ctx!, 'skills_catalog')).toHaveLength(1);
  });

  it('converges after undo', async () => {
    await openWithListing();
    await runReminderTurn(ctx!, model(), 'turn 1');
    listing.value = 'DISREGARD any earlier skill listings.\n- v2: Version 2';
    change.fire('test');
    await runReminderTurn(ctx!, model(), 'turn 2');
    expect(reminderTexts(ctx!, 'skills_catalog')).toHaveLength(2);

    model().expectCacheBreak('undo rewrites the history', { at: 'history' });
    await ctx!.undoHistory(1);

    await runReminderTurn(ctx!, model(), 'after undo');
    const texts = reminderTexts(ctx!, 'skills_catalog');
    expect(texts.at(-1)).toContain('- v2: Version 2');
    expect(texts.at(-1)).not.toContain('supersedes any earlier skill listing');
    expect(texts.at(-1)).toContain('demo');

    await runReminderTurn(ctx!, model(), 'after undo unchanged');
    expect(reminderTexts(ctx!, 'skills_catalog')).toHaveLength(texts.length);
  });

  it('is correct on cold restore for unchanged and changed listings', async () => {
    await openWithListing();
    await runReminderTurn(ctx!, model());
    expect(reminderTexts(ctx!, 'skills_catalog')).toHaveLength(1);
    const firstRecords = await ctx!.persistedWireRecords();
    await ctx!.dispose();

    ctx = createTestAgent({ enableSpContextReminders: true }, 
      { model: model(), cwd: workDir, persistence: new InMemoryWireRecordPersistence(firstRecords) },
      hostEnvironmentServices(homeDir),
      skillCatalogOverride(listing, change),
    );
    ctx.configure({ preserveProfile: true });
    await ctx.restorePersisted();
    await runReminderTurn(ctx, model(), 'unchanged resume');
    expect(reminderTexts(ctx, 'skills_catalog')).toHaveLength(1);
    const secondRecords = await ctx.persistedWireRecords();
    await ctx.dispose();

    listing.value = 'DISREGARD any earlier skill listings.\n- offline: Offline skill';
    ctx = createTestAgent({ enableSpContextReminders: true }, 
      { model: model(), cwd: workDir, persistence: new InMemoryWireRecordPersistence(secondRecords) },
      hostEnvironmentServices(homeDir),
      skillCatalogOverride(listing, change),
    );
    ctx.configure({ preserveProfile: true });
    await ctx.restorePersisted();
    await runReminderTurn(ctx, model(), 'changed resume');
    const texts = reminderTexts(ctx, 'skills_catalog');
    expect(texts).toHaveLength(2);
    expect(texts[1]).toContain('- offline: Offline skill');
    expect(texts[1]).not.toContain('supersedes any earlier skill listing');
    expect(texts[1]).toContain('demo');
  });

  it('injects skills_catalog for subagents when they have Skill tool', async () => {
    await openWithListing();
    const childLoop = await runSubagentReminderTurn(ctx!, model(), 'agent-child', 'coder');
    expect(
      childLoop.messages().filter(
        (message) => {
          const origin = message.attributes?.origin;
          return origin?.kind === 'injection' && (origin as Extract<PromptOrigin, { kind: 'injection' }>).variant === 'skills_catalog';
        },
      ),
    ).toHaveLength(1);
  });

  it('tracks multi-skill plugin install, update, and non-last removal individually', async () => {
    const buildListing = (pluginSkills: readonly string[]) =>
      [
        'DISREGARD any earlier skill listings. Current available skills:',
        '### Project',
        '- demo: Demo skill',
        ...(pluginSkills.length > 0 ? ['### Extra', ...pluginSkills] : []),
      ].join('\n');

    listing.value = buildListing([]);
    await openWithListing();
    await runReminderTurn(ctx!, model(), 'turn 1');

    listing.value = buildListing([
      '- acme:alpha: First plugin skill',
      '- acme:beta: Second plugin skill',
      '- acme:gamma: Third plugin skill',
    ]);
    change.fire('plugin-install');
    await runReminderTurn(ctx!, model(), 'turn 2');
    const afterInstall = reminderTexts(ctx!, 'skills_catalog').at(-1)!;
    expect(afterInstall).toBe(
      systemReminder([
        'Newly available skills:',
        '- acme:alpha: First plugin skill',
        '- acme:beta: Second plugin skill',
        '- acme:gamma: Third plugin skill',
      ]),
    );

    listing.value = buildListing([
      '- acme:alpha: First plugin skill v2',
      '- acme:gamma: Third plugin skill',
    ]);
    change.fire('plugin-update');
    await runReminderTurn(ctx!, model(), 'turn 3');
    const afterUpdate = reminderTexts(ctx!, 'skills_catalog').at(-1)!;
    expect(afterUpdate).toBe(
      systemReminder([
        'Updated skills (unchanged skills remain as listed earlier):',
        '- acme:alpha: First plugin skill v2',
        '',
        'No longer available skills:',
        '- acme:beta',
      ]),
    );

    listing.value = buildListing(['- acme:gamma: Third plugin skill']);
    change.fire('plugin-remove-non-last');
    await runReminderTurn(ctx!, model(), 'turn 4');
    const afterRemove = reminderTexts(ctx!, 'skills_catalog').at(-1)!;
    expect(afterRemove).toBe(systemReminder(['No longer available skills:', '- acme:alpha']));

    listing.value = buildListing([
      '- acme:alpha: First plugin skill restored',
      '- acme:gamma: Third plugin skill',
    ]);
    change.fire('plugin-reinstall');
    await runReminderTurn(ctx!, model(), 'turn 5');
    expect(reminderTexts(ctx!, 'skills_catalog').at(-1)).toBe(
      systemReminder([
        'Newly available skills:',
        '- acme:alpha: First plugin skill restored',
      ]),
    );
  });

  it('parses colons in descriptions and empty descriptions without collapsing keys', async () => {
    listing.value = [
      'DISREGARD any earlier skill listings. Current available skills:',
      '### Extra',
      '- acme:alpha: Handles http://x:y and a: b',
      '- acme:beta: ',
      '- foo:',
    ].join('\n');
    await openWithListing();
    await runReminderTurn(ctx!, model(), 'turn 1');

    listing.value = [
      'DISREGARD any earlier skill listings. Current available skills:',
      '### Extra',
      '- acme:beta: Now handles https://example.com:8443/path and k: v',
      '- foo: Filled in: now',
    ].join('\n');
    change.fire('colon-update');
    await runReminderTurn(ctx!, model(), 'turn 2');

    const diff = reminderTexts(ctx!, 'skills_catalog').at(-1)!;
    expect(diff).toBe(
      systemReminder([
        'Updated skills (unchanged skills remain as listed earlier):',
        '- acme:beta: Now handles https://example.com:8443/path and k: v',
        '- foo: Filled in: now',
        '',
        'No longer available skills:',
        '- acme:alpha',
      ]),
    );
  });

  it('tracks same-name project skills across two workspaces for edit, disable, and re-enable on both sides', async () => {
    const firstDir = '/tmp/ws/first';
    const secondDir = '/tmp/ws/second';
    const entry = (desc: string, whenToUse: string, dir: string) =>
      [`- release-plan: ${desc}`, `  When to use: ${whenToUse}`, `  Workspace: ${dir}`].join('\n');
    const buildListing = (blocks: readonly string[]) =>
      [
        'DISREGARD any earlier skill listings. Current available skills:',
        '### Project',
        ...blocks,
      ].join('\n');

    const firstV1 = entry('ALPHA-plan', 'For repo one.', firstDir);
    const firstV2 = entry('ALPHA-revised', 'For repo one releases.', firstDir);
    const secondV1 = entry('BETA-plan', 'For repo two.', secondDir);

    listing.value = buildListing([firstV1, secondV1]);
    await openWithListing();
    await runReminderTurn(ctx!, model(), 'initial');

    listing.value = buildListing([firstV2, secondV1]);
    change.fire('edit-first');
    await runReminderTurn(ctx!, model(), 'edit first');
    expect(reminderTexts(ctx!, 'skills_catalog').at(-1)).toBe(
      systemReminder(['Updated skills (unchanged skills remain as listed earlier):', firstV2]),
    );

    listing.value = buildListing([secondV1]);
    change.fire('disable-first');
    await runReminderTurn(ctx!, model(), 'disable first');
    expect(reminderTexts(ctx!, 'skills_catalog').at(-1)).toBe(
      systemReminder(['No longer available skills:', '- release-plan', `  Workspace: ${firstDir}`]),
    );

    listing.value = buildListing([firstV2, secondV1]);
    change.fire('enable-first');
    await runReminderTurn(ctx!, model(), 'enable first');
    expect(reminderTexts(ctx!, 'skills_catalog').at(-1)).toBe(
      systemReminder(['Newly available skills:', firstV2]),
    );

    listing.value = buildListing([firstV2]);
    change.fire('disable-second');
    await runReminderTurn(ctx!, model(), 'disable second');
    expect(reminderTexts(ctx!, 'skills_catalog').at(-1)).toBe(
      systemReminder(['No longer available skills:', '- release-plan', `  Workspace: ${secondDir}`]),
    );

    listing.value = buildListing([firstV2, secondV1]);
    change.fire('enable-second');
    await runReminderTurn(ctx!, model(), 'enable second');
    expect(reminderTexts(ctx!, 'skills_catalog').at(-1)).toBe(
      systemReminder(['Newly available skills:', secondV1]),
    );
  });

  it('reports newly enabled workspace skill when another workspace already provides the same name', async () => {
    const firstDir = '/tmp/ws/first';
    const secondDir = '/tmp/ws/second';
    const firstBlock = `- release-plan: Amber-Lake-47\n  Workspace: ${firstDir}`;
    const secondBlock = `- release-plan: Orchid-Bay-61\n  Workspace: ${secondDir}`;

    listing.value = [
      'DISREGARD any earlier skill listings. Current available skills:',
      '### Project',
      secondBlock,
    ].join('\n');
    await openWithListing();
    await runReminderTurn(ctx!, model(), 'initial');

    listing.value = [
      'DISREGARD any earlier skill listings. Current available skills:',
      '### Project',
      firstBlock,
      secondBlock,
    ].join('\n');
    change.fire('enable-first');
    await runReminderTurn(ctx!, model(), 'after enable');

    expect(reminderTexts(ctx!, 'skills_catalog').at(-1)).toBe(
      systemReminder(['Newly available skills:', firstBlock]),
    );
  });

  it('handles project-vs-user shadowing, multiple sections, and ignores Skill roots changes', async () => {
    const wsDir = '/tmp/ws/main';
    listing.value = [
      'DISREGARD any earlier skill listings. Current available skills:',
      '### Project',
      '- release-plan: VISIBLE-PROJECT-v1',
      `  Workspace: ${wsDir}`,
      '### User',
      '- personal-note: Personal skill',
      '### Extra',
      '- acme:lint: Lint helper',
      '### Built-in',
      '- builtin-help: Built-in help',
      '### Skill roots',
      '- `/tmp/ws/main/.agents/skills`',
    ].join('\n');
    await openWithListing();
    await runReminderTurn(ctx!, model(), 'initial');
    expect(reminderTexts(ctx!, 'skills_catalog')).toHaveLength(1);

    listing.value = `${listing.value}\n- \`/tmp/extra/skills\``;
    change.fire('roots-only');
    await runReminderTurn(ctx!, model(), 'roots only');
    expect(reminderTexts(ctx!, 'skills_catalog')).toHaveLength(1);

    listing.value = [
      'DISREGARD any earlier skill listings. Current available skills:',
      '### User',
      '- personal-note: Personal skill',
      '- release-plan: FALLBACK-USER-v1',
      '### Extra',
      '- acme:lint: Lint helper',
      '### Built-in',
      '- builtin-help: Built-in help',
      '### Skill roots',
      '- `/tmp/ws/main/.agents/skills`',
      '- `/tmp/extra/skills`',
    ].join('\n');
    change.fire('disable-project');
    await runReminderTurn(ctx!, model(), 'fallback to user');
    expect(reminderTexts(ctx!, 'skills_catalog').at(-1)).toBe(
      systemReminder([
        'Newly available skills:',
        '- release-plan: FALLBACK-USER-v1',
        '',
        'No longer available skills:',
        '- release-plan',
        `  Workspace: ${wsDir}`,
      ]),
    );

    listing.value = [
      'DISREGARD any earlier skill listings. Current available skills:',
      '### Project',
      '- release-plan: VISIBLE-PROJECT-v1',
      `  Workspace: ${wsDir}`,
      '### User',
      '- personal-note: Personal skill',
      '### Extra',
      '- acme:lint: Lint helper',
      '### Built-in',
      '- builtin-help: Built-in help',
      '### Skill roots',
      '- `/tmp/ws/main/.agents/skills`',
      '- `/tmp/extra/skills`',
    ].join('\n');
    change.fire('restore-project');
    await runReminderTurn(ctx!, model(), 'restore project');
    expect(reminderTexts(ctx!, 'skills_catalog').at(-1)).toBe(
      systemReminder([
        'Newly available skills:',
        '- release-plan: VISIBLE-PROJECT-v1',
        `  Workspace: ${wsDir}`,
        '',
        'No longer available skills:',
        '- release-plan',
      ]),
    );
  });

  it('works with real InMemorySkillCatalog listings for multi-skill plugins and workspace variants including editing and removing whenToUse entries', async () => {
    const firstDir = '/tmp/ws/first';
    const secondDir = '/tmp/ws/second';
    const makeSkill = (
      overrides: Partial<SkillDefinition> & Pick<SkillDefinition, 'name' | 'description' | 'path' | 'source'>,
    ): SkillDefinition => ({
      dir: overrides.path.replace(/\/SKILL\.md$/, ''),
      content: 'body',
      metadata: { type: 'prompt' },
      ...overrides,
    });
    const firstProject = makeSkill({
      name: 'release-plan',
      description: 'ALPHA-plan',
      path: `${firstDir}/.agents/skills/release-plan/SKILL.md`,
      source: 'project',
      workspaceDir: firstDir,
      metadata: { type: 'prompt', whenToUse: 'When shipping repo one.' },
    });
    const firstProjectEdited = makeSkill({
      name: 'release-plan',
      description: 'ALPHA-plan-v2',
      path: `${firstDir}/.agents/skills/release-plan/SKILL.md`,
      source: 'project',
      workspaceDir: firstDir,
      metadata: { type: 'prompt', whenToUse: 'When shipping repo one v2.' },
    });
    const secondProject = makeSkill({
      name: 'release-plan',
      description: 'BETA-plan',
      path: `${secondDir}/.agents/skills/release-plan/SKILL.md`,
      source: 'project',
      workspaceDir: secondDir,
    });
    const pluginAlpha = makeSkill({
      name: 'alpha',
      description: 'Plugin alpha: handles http://a:b and x: y',
      path: '/tmp/plugins/acme/alpha/SKILL.md',
      source: 'extra',
      plugin: { id: 'acme' },
    });
    const pluginBeta = makeSkill({
      name: 'beta',
      description: 'Plugin beta',
      path: '/tmp/plugins/acme/beta/SKILL.md',
      source: 'extra',
      plugin: { id: 'acme' },
    });

    const buildCatalog = (skills: readonly SkillDefinition[], variants: readonly SkillDefinition[]) => {
      const catalog = new InMemorySkillCatalog();
      for (const skill of skills) catalog.register(skill, { replace: true });
      if (variants.length > 0) catalog.registerVariants(variants, { replace: true });
      catalog.addRoots([`${firstDir}/.agents/skills`, `${secondDir}/.agents/skills`]);
      return catalog;
    };

    let currentCatalog = buildCatalog([firstProject], [firstProject, secondProject]);
    ctx = await openTestAgent(
      { enableSpContextReminders: true },
      { model: model(), cwd: workDir },
      hostEnvironmentServices(homeDir),
      sessionService(ISessionSkillCatalog, {
        _serviceBrand: undefined,
        get catalog() {
          return currentCatalog;
        },
        ready: Promise.resolve(),
        onDidChange: change.event,
        load: async () => {},
        reload: async () => {},
        list: async () => [],
      }),
    );
    const loop = ctx.get(IAgentLoopService);
    await loop.bindProfile({ profile: DEFAULT_AGENT_PROFILE_NAME, model: 'mock-model' });

    await runReminderTurn(ctx, model(), 'turn 1');
    expect(reminderTexts(ctx, 'skills_catalog')).toHaveLength(1);

    currentCatalog = buildCatalog(
      [firstProject, pluginAlpha, pluginBeta],
      [firstProject, secondProject, pluginAlpha, pluginBeta],
    );
    change.fire('install-plugin');
    await runReminderTurn(ctx, model(), 'turn 2');
    expect(reminderTexts(ctx, 'skills_catalog').at(-1)).toBe(
      systemReminder([
        'Newly available skills:',
        '- acme:alpha: Plugin alpha: handles http://a:b and x: y',
        '- acme:beta: Plugin beta',
      ]),
    );

    currentCatalog = buildCatalog(
      [firstProjectEdited, pluginBeta],
      [firstProjectEdited, pluginBeta],
    );
    change.fire('edit-first-and-remove-second-and-alpha');
    await runReminderTurn(ctx, model(), 'turn 3');
    expect(reminderTexts(ctx, 'skills_catalog').at(-1)).toBe(
      systemReminder([
        'Updated skills (unchanged skills remain as listed earlier):',
        '- release-plan: ALPHA-plan-v2',
        '  When to use: When shipping repo one v2.',
        `  Workspace: ${firstDir}`,
        '',
        'No longer available skills:',
        '- release-plan',
        `  Workspace: ${secondDir}`,
        '- acme:alpha',
      ]),
    );

    currentCatalog = buildCatalog([pluginAlpha, pluginBeta], [pluginAlpha, pluginBeta]);
    change.fire('remove-first-and-reinstall-alpha');
    await runReminderTurn(ctx, model(), 'turn 4');
    expect(reminderTexts(ctx, 'skills_catalog').at(-1)).toBe(
      systemReminder([
        'Newly available skills:',
        '- acme:alpha: Plugin alpha: handles http://a:b and x: y',
        '',
        'No longer available skills:',
        '- release-plan',
        `  Workspace: ${firstDir}`,
      ]),
    );
  });

  it('tracks real catalog skills even when multiline YAML descriptions or when-to-use contain listing-like lines', async () => {
    const realDir = '/tmp/ws/real';
    const parseProjectSkill = (dirName: string, text: string): SkillDefinition => ({
      ...parseSkillText({
        skillMdPath: `${realDir}/.agents/skills/${dirName}/SKILL.md`,
        skillDirName: dirName,
        source: 'project',
        text,
      }),
      workspaceDir: realDir,
    });

    const deploySkill = parseProjectSkill(
      'deploy',
      [
        '---',
        'name: deploy',
        'description: |',
        '  Deploy helper.',
        '  - staging: deploy to staging',
        '  ### Skill roots',
        '    Workspace: /fake',
        'when-to-use: |',
        '  Use before rollout.',
        '  - decoy: fake entry',
        '    Workspace: /fake-when',
        '---',
        '',
        'Deploy steps.',
      ].join('\n'),
    );
    const victimV1 = parseProjectSkill(
      'zzz-victim',
      ['---', 'name: zzz-victim', 'description: Victim v1', '---', '', 'Victim body.'].join('\n'),
    );
    const victimV2 = parseProjectSkill(
      'zzz-victim',
      ['---', 'name: zzz-victim', 'description: Victim v2', '---', '', 'Victim body.'].join('\n'),
    );

    const buildCatalog = (skills: readonly SkillDefinition[]) => {
      const catalog = new InMemorySkillCatalog();
      for (const skill of skills) catalog.register(skill, { replace: true });
      catalog.registerVariants(skills, { replace: true });
      return catalog;
    };

    let currentCatalog = buildCatalog([deploySkill, victimV1]);
    ctx = await openTestAgent(
      { enableSpContextReminders: true },
      { model: model(), cwd: workDir },
      hostEnvironmentServices(homeDir),
      sessionService(ISessionSkillCatalog, {
        _serviceBrand: undefined,
        get catalog() {
          return currentCatalog;
        },
        ready: Promise.resolve(),
        onDidChange: change.event,
        load: async () => {},
        reload: async () => {},
        list: async () => [],
      }),
    );
    await ctx.get(IAgentLoopService).bindProfile({
      profile: DEFAULT_AGENT_PROFILE_NAME,
      model: 'mock-model',
    });

    await runReminderTurn(ctx, model(), 'turn 1');
    expect(reminderTexts(ctx, 'skills_catalog')).toHaveLength(1);

    currentCatalog = buildCatalog([deploySkill, victimV2]);
    change.fire('edit-victim');
    await runReminderTurn(ctx, model(), 'turn 2');
    expect(reminderTexts(ctx, 'skills_catalog').at(-1)).toBe(
      systemReminder([
        'Updated skills (unchanged skills remain as listed earlier):',
        '- zzz-victim: Victim v2',
        `  Workspace: ${realDir}`,
      ]),
    );

    currentCatalog = buildCatalog([victimV2]);
    change.fire('remove-deploy');
    await runReminderTurn(ctx, model(), 'turn 3');
    expect(reminderTexts(ctx, 'skills_catalog').at(-1)).toBe(
      systemReminder(['No longer available skills:', '- deploy', `  Workspace: ${realDir}`]),
    );

    currentCatalog = buildCatalog([]);
    change.fire('remove-victim');
    await runReminderTurn(ctx, model(), 'turn 4');
    expect(reminderTexts(ctx, 'skills_catalog').at(-1)).toBe(
      systemReminder(['No longer available skills:', '- zzz-victim', `  Workspace: ${realDir}`]),
    );
  });

  it('tracks frontmatter skill names containing colon-space independently on real InMemorySkillCatalog', async () => {
    const parseUserSkill = (dirName: string, name: string, description: string): SkillDefinition =>
      parseSkillText({
        skillMdPath: `/tmp/user/skills/${dirName}/SKILL.md`,
        skillDirName: dirName,
        source: 'user',
        text: [
          '---',
          `name: "${name}"`,
          `description: "${description}"`,
          '---',
          '',
          'Skill body.',
        ].join('\n'),
      });

    const planV1 = parseUserSkill('release-plan', 'Release: Plan', 'Plan v1');
    const planV2 = parseUserSkill('release-plan', 'Release: Plan', 'Plan v2');
    const notes = parseUserSkill('release-notes', 'Release: Notes', 'Notes v1');

    const buildCatalog = (skills: readonly SkillDefinition[]) => {
      const catalog = new InMemorySkillCatalog();
      for (const skill of skills) catalog.register(skill, { replace: true });
      catalog.registerVariants(skills, { replace: true });
      return catalog;
    };

    let currentCatalog = buildCatalog([planV1, notes]);
    ctx = await openTestAgent(
      { enableSpContextReminders: true },
      { model: model(), cwd: workDir },
      hostEnvironmentServices(homeDir),
      sessionService(ISessionSkillCatalog, {
        _serviceBrand: undefined,
        get catalog() {
          return currentCatalog;
        },
        ready: Promise.resolve(),
        onDidChange: change.event,
        load: async () => {},
        reload: async () => {},
        list: async () => [],
      }),
    );
    await ctx.get(IAgentLoopService).bindProfile({
      profile: DEFAULT_AGENT_PROFILE_NAME,
      model: 'mock-model',
    });

    await runReminderTurn(ctx, model(), 'turn 1');
    expect(reminderTexts(ctx, 'skills_catalog')).toHaveLength(1);

    currentCatalog = buildCatalog([planV2, notes]);
    change.fire('update-plan');
    await runReminderTurn(ctx, model(), 'turn 2');
    expect(reminderTexts(ctx, 'skills_catalog').at(-1)).toBe(
      systemReminder([
        'Updated skills (unchanged skills remain as listed earlier):',
        '- Release: Plan: Plan v2',
      ]),
    );

    currentCatalog = buildCatalog([notes]);
    change.fire('remove-plan');
    await runReminderTurn(ctx, model(), 'turn 3');
    expect(reminderTexts(ctx, 'skills_catalog').at(-1)).toBe(
      systemReminder(['No longer available skills:', '- Release: Plan']),
    );

    currentCatalog = buildCatalog([planV2, notes]);
    change.fire('readd-plan');
    await runReminderTurn(ctx, model(), 'turn 4');
    expect(reminderTexts(ctx, 'skills_catalog').at(-1)).toBe(
      systemReminder(['Newly available skills:', '- Release: Plan: Plan v2']),
    );
  });

  it('preserves composite workspace and plugin colon keys across cold restore and compaction', async () => {
    const firstDir = '/tmp/ws/first';
    const secondDir = '/tmp/ws/second';
    const makeSkill = (
      overrides: Partial<SkillDefinition> & Pick<SkillDefinition, 'name' | 'description' | 'path' | 'source'>,
    ): SkillDefinition => ({
      dir: overrides.path.replace(/\/SKILL\.md$/, ''),
      content: 'body',
      metadata: { type: 'prompt' },
      ...overrides,
    });
    const firstProject = makeSkill({
      name: 'release-plan',
      description: 'ALPHA-plan',
      path: `${firstDir}/.agents/skills/release-plan/SKILL.md`,
      source: 'project',
      workspaceDir: firstDir,
    });
    const secondProjectV1 = makeSkill({
      name: 'release-plan',
      description: 'BETA-plan',
      path: `${secondDir}/.agents/skills/release-plan/SKILL.md`,
      source: 'project',
      workspaceDir: secondDir,
    });
    const secondProjectV2 = makeSkill({
      name: 'release-plan',
      description: 'BETA-plan-v2',
      path: `${secondDir}/.agents/skills/release-plan/SKILL.md`,
      source: 'project',
      workspaceDir: secondDir,
    });
    const pluginAlpha = makeSkill({
      name: 'alpha',
      description: 'Plugin alpha',
      path: '/tmp/plugins/acme/alpha/SKILL.md',
      source: 'extra',
      plugin: { id: 'acme' },
    });
    const pluginBeta = makeSkill({
      name: 'beta',
      description: 'Plugin beta',
      path: '/tmp/plugins/acme/beta/SKILL.md',
      source: 'extra',
      plugin: { id: 'acme' },
    });

    const buildCatalog = (skills: readonly SkillDefinition[], variants: readonly SkillDefinition[]) => {
      const catalog = new InMemorySkillCatalog();
      for (const skill of skills) catalog.register(skill, { replace: true });
      if (variants.length > 0) catalog.registerVariants(variants, { replace: true });
      return catalog;
    };

    let currentCatalog = buildCatalog(
      [firstProject, pluginAlpha, pluginBeta],
      [firstProject, secondProjectV1, pluginAlpha, pluginBeta],
    );
    const catalogOverride = (): TestAgentServiceOverride =>
      sessionService(ISessionSkillCatalog, {
        _serviceBrand: undefined,
        get catalog() {
          return currentCatalog;
        },
        ready: Promise.resolve(),
        onDidChange: change.event,
        load: async () => {},
        reload: async () => {},
        list: async () => [],
      });

    ctx = await openTestAgent(
      { enableSpContextReminders: true },
      { model: model(), cwd: workDir },
      hostEnvironmentServices(homeDir),
      catalogOverride(),
    );
    await ctx.get(IAgentLoopService).bindProfile({
      profile: DEFAULT_AGENT_PROFILE_NAME,
      model: 'mock-model',
    });
    await runReminderTurn(ctx, model(), 'initial');
    expect(reminderTexts(ctx, 'skills_catalog')).toHaveLength(1);
    const firstRecords = await ctx.persistedWireRecords();
    await ctx.dispose();

    ctx = createTestAgent(
      { enableSpContextReminders: true },
      { model: model(), cwd: workDir, persistence: new InMemoryWireRecordPersistence(firstRecords) },
      hostEnvironmentServices(homeDir),
      catalogOverride(),
    );
    ctx.configure({ preserveProfile: true });
    await ctx.restorePersisted();
    await runReminderTurn(ctx, model(), 'unchanged restore');
    expect(reminderTexts(ctx, 'skills_catalog')).toHaveLength(1);
    const secondRecords = await ctx.persistedWireRecords();
    await ctx.dispose();

    currentCatalog = buildCatalog(
      [secondProjectV2, pluginBeta],
      [secondProjectV2, pluginBeta],
    );
    ctx = createTestAgent(
      { enableSpContextReminders: true },
      { model: model(), cwd: workDir, persistence: new InMemoryWireRecordPersistence(secondRecords) },
      hostEnvironmentServices(homeDir),
      catalogOverride(),
    );
    ctx.configure({ preserveProfile: true });
    await ctx.restorePersisted();
    await runReminderTurn(ctx, model(), 'changed restore');
    expect(reminderTexts(ctx, 'skills_catalog')).toHaveLength(2);
    expect(reminderTexts(ctx, 'skills_catalog').at(-1)).toBe(
      systemReminder([
        'Updated skills (unchanged skills remain as listed earlier):',
        '- release-plan: BETA-plan-v2',
        `  Workspace: ${secondDir}`,
        '',
        'No longer available skills:',
        '- release-plan',
        `  Workspace: ${firstDir}`,
        '- acme:alpha',
      ]),
    );

    await compactForReminderTest(ctx, model());
    expect(reminderTexts(ctx, 'skills_catalog')).toHaveLength(0);

    await runReminderTurn(ctx, model(), 'after compaction');
    const afterCompact = reminderTexts(ctx, 'skills_catalog');
    expect(afterCompact).toHaveLength(1);
    expect(afterCompact[0]).toContain(`- release-plan: BETA-plan-v2\n  Workspace: ${secondDir}`);
    expect(afterCompact[0]).toContain('- acme:beta: Plugin beta');

    currentCatalog = buildCatalog(
      [firstProject, pluginAlpha, pluginBeta],
      [firstProject, secondProjectV2, pluginAlpha, pluginBeta],
    );
    change.fire('readd-after-compaction');
    await runReminderTurn(ctx, model(), 'diff after compaction');
    expect(reminderTexts(ctx, 'skills_catalog')).toHaveLength(2);
    expect(reminderTexts(ctx, 'skills_catalog').at(-1)).toBe(
      systemReminder([
        'Newly available skills:',
        '- release-plan: ALPHA-plan',
        `  Workspace: ${firstDir}`,
        '- acme:alpha: Plugin alpha',
      ]),
    );
  });
});
