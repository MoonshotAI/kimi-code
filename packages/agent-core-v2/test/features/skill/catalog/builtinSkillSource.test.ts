import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { TestInstantiationService } from '#/_base/di/test';
import { IConfigService } from '#/app/config/config';
import { IFlagService } from '#/app/flag/flag';
import { KNOWN_PLUGIN_KIMI_UI_CLASS_SET } from '#/features/plugin/app/uiContract';
import {
  BUILTIN_SKILLS,
  CREATE_KIMI_PLUGIN_SKILL,
  IMPORT_FROM_CC_CODEX_SKILL,
  visibleBuiltinSkills,
} from '#/features/skill/catalog/builtin/builtin';
import { BuiltinSkillSource } from '#/features/skill/catalog/builtinSkillSource';
import { BUILTIN_PRODUCT_SKILLS_SECTION } from '#/features/skill/catalog/configSection';
import { parseSkillText } from '#/features/skill/catalog/parser';
import { InMemorySkillCatalog } from '#/features/skill/catalog/registry';

import { stubFlag } from '../../../app/flag/stubs';
import { StubConfigService } from '../../../stubs';

const PRODUCT_SKILLS = [
  'mcp-config',
  'import-from-cc-codex',
  'update-config',
  'custom-theme',
  'check-kimi-code-docs',
];
const NEUTRAL_SKILLS = BUILTIN_SKILLS.map((s) => s.name).filter(
  (name) => !PRODUCT_SKILLS.includes(name),
);

async function loadNames(configured?: boolean): Promise<readonly string[]> {
  const ix = new TestInstantiationService();
  ix.set(
    IConfigService,
    new StubConfigService(
      configured === undefined ? {} : { [BUILTIN_PRODUCT_SKILLS_SECTION]: configured },
    ),
  );
  ix.set(IFlagService, stubFlag(true));
  const source = ix.createInstance(BuiltinSkillSource);
  return (await source.load()).skills.map((s) => s.name);
}

describe('BuiltinSkillSource product-skill switch', () => {
  it('marks exactly the product-documentation skills', () => {
    expect(BUILTIN_SKILLS.filter((s) => s.productSpecific === true).map((s) => s.name).toSorted())
      .toEqual([...PRODUCT_SKILLS].toSorted());
    expect(NEUTRAL_SKILLS.length).toBeGreaterThan(0);
  });

  it('offers every builtin skill when the section is unset', async () => {
    const names = await loadNames();
    expect(names).toEqual(BUILTIN_SKILLS.map((s) => s.name));
  });

  it('offers every builtin skill when explicitly enabled', async () => {
    const names = await loadNames(true);
    expect(names).toEqual(BUILTIN_SKILLS.map((s) => s.name));
  });

  it('drops product-documentation skills when explicitly disabled', async () => {
    const names = await loadNames(false);
    expect(names).toEqual(NEUTRAL_SKILLS);
    for (const name of PRODUCT_SKILLS) expect(names).not.toContain(name);
  });

  it('exposes the same filter the session-less listings compose with', () => {
    expect(visibleBuiltinSkills(true).map((s) => s.name)).toEqual(
      BUILTIN_SKILLS.map((s) => s.name),
    );
    expect(visibleBuiltinSkills(false).map((s) => s.name)).toEqual(NEUTRAL_SKILLS);
  });

  it('signals a change when the switch is toggled', async () => {
    const config = new StubConfigService({ [BUILTIN_PRODUCT_SKILLS_SECTION]: true });
    const ix = new TestInstantiationService();
    ix.set(IConfigService, config);
    ix.set(IFlagService, stubFlag(true));
    const source = ix.createInstance(BuiltinSkillSource);

    let fired = 0;
    source.onDidChange?.(() => {
      fired += 1;
    });

    await config.replace(BUILTIN_PRODUCT_SKILLS_SECTION, false);
    expect(fired).toBe(1);
    expect((await source.load()).skills.map((s) => s.name)).toEqual(NEUTRAL_SKILLS);

    await config.replace('unrelatedSection', 'x');
    expect(fired).toBe(1);
  });

  it('waits for config readiness before reading the switch', async () => {
    let release = (): void => {};
    const ready = new Promise<void>((resolve) => {
      release = resolve;
    });
    let loaded = false;
    const config = {
      _serviceBrand: undefined,
      ready,
      get: () => (loaded ? false : undefined),
      onDidSectionChange: () => ({ dispose: () => {} }),
    } as unknown as IConfigService;

    const ix = new TestInstantiationService();
    ix.set(IConfigService, config);
    ix.set(IFlagService, stubFlag(true));
    const source = ix.createInstance(BuiltinSkillSource);

    const loading = source.load();
    loaded = true;
    release();

    const names = (await loading).skills.map((s) => s.name);
    expect(names).toEqual(NEUTRAL_SKILLS);
  });
});

describe('import-from-cc-codex prompt rendering', () => {
  it('keeps placeholder examples literal and leaves arguments to the trailer', () => {
    const catalog = new InMemorySkillCatalog();
    const render = (args: string): string =>
      catalog.renderSkillPrompt(IMPORT_FROM_CC_CODEX_SKILL, args, { sessionId: 'session-1' });

    expect(render('')).toBe(IMPORT_FROM_CC_CODEX_SKILL.content);
    expect(render('skills only')).toBe(
      `${IMPORT_FROM_CC_CODEX_SKILL.content}\n\nARGUMENTS: skills only`,
    );
    expect(IMPORT_FROM_CC_CODEX_SKILL.content).toContain('KIMI_SKILL_DIR');
    expect(IMPORT_FROM_CC_CODEX_SKILL.content).toContain('KIMI_SESSION_ID');
  });
});

describe('create-kimi-plugin prompt rendering', () => {
  it('renders kimi-code-plugin manifest id, display name, and topic conventions without altering literal examples', () => {
    const catalog = new InMemorySkillCatalog();
    const render = (args: string): string =>
      catalog.renderSkillPrompt(CREATE_KIMI_PLUGIN_SKILL, args, { sessionId: 'session-1' });

    expect(render('')).toBe(CREATE_KIMI_PLUGIN_SKILL.content);
    expect(render('sprint-board')).toBe(
      `${CREATE_KIMI_PLUGIN_SKILL.content}\n\nARGUMENTS: sprint-board`,
    );
    expect(CREATE_KIMI_PLUGIN_SKILL.content).toContain('"id": "kimi-code-team-board"');
    expect(CREATE_KIMI_PLUGIN_SKILL.content).toContain('"name": "Team Board"');
    expect(CREATE_KIMI_PLUGIN_SKILL.content).toContain('kimi-code-<slug>');
    expect(CREATE_KIMI_PLUGIN_SKILL.content).toContain('kimi-code-plugin');
    expect(CREATE_KIMI_PLUGIN_SKILL.content).toContain('kimi-code-plugin-ui');
    expect(CREATE_KIMI_PLUGIN_SKILL.content).toContain('<plugin-id>@<major>.<minor>.<patch>');
    expect(CREATE_KIMI_PLUGIN_SKILL.content).not.toContain('kc-plugin-');
  });
});

describe('create-kimi-plugin execution model guidance', () => {
  it('documents the 3-tier background and local Node.js execution model and forbids manual 127.0.0.1 HTTP workarounds', () => {
    const catalog = new InMemorySkillCatalog();
    const rendered = catalog.renderSkillPrompt(CREATE_KIMI_PLUGIN_SKILL, '', {
      sessionId: 'session-plugin',
    });

    expect(rendered).toBe(CREATE_KIMI_PLUGIN_SKILL.content);
    expect(rendered).toContain('Background & Local Node.js Execution Model (3 Tiers)');
    expect(rendered).toContain('tools:register');
    expect(rendered).toContain('hooks:register');
    expect(rendered).toContain('commands:register');
    expect(rendered).toContain('mentions:register');
    expect(rendered).toContain('KIMI_BUNDLED_NODE_PATH');
    expect(rendered).toContain('KIMI_PLUGIN_DATA_DIR');
    expect(rendered).toContain('ctx.mcp.callTool');
    expect(rendered).toContain('"hooks"');
    expect(rendered).toContain('trustLevel: "local-process"');
    expect(rendered).toContain('127.0.0.1:<port>');
  });

  it('stays byte-for-byte identical to the public skills/create-kimi-plugin/SKILL.md single source of truth, enforces anti-knockoff-chat & workbench rules, and removes unimplemented kimi plugin CLI commands', () => {
    const publicSkillPath = fileURLToPath(
      new URL('../../../../../../skills/create-kimi-plugin/SKILL.md', import.meta.url),
    );
    const rawPublicSkill = readFileSync(publicSkillPath, 'utf8');
    const parsedPublic = parseSkillText({
      skillMdPath: publicSkillPath,
      skillDirName: 'create-kimi-plugin',
      source: 'builtin',
      text: rawPublicSkill,
    });

    expect(CREATE_KIMI_PLUGIN_SKILL.content).toBe(parsedPublic.content);
    expect(CREATE_KIMI_PLUGIN_SKILL.description).toBe(parsedPublic.description);

    expect(rawPublicSkill).not.toMatch(/\bkimi\s+plugin\s+(?:list|install|reload|remove|enable|disable)\b/);
    expect(rawPublicSkill).toContain('NEVER Rebuild a Chat Client Inside a Plugin `iframe`');
    expect(rawPublicSkill).toContain('.kc-workbench');
    expect(rawPublicSkill).toContain('.kc-workbench-rail');
    expect(rawPublicSkill).toContain('.kc-workbench-main');
    expect(rawPublicSkill).toContain('/// <reference path="../kimi-plugin.d.ts" />');
    expect(rawPublicSkill).toContain('// @ts-check');
    expect(rawPublicSkill).toContain('bytes: Uint8Array');
    expect(rawPublicSkill).toContain('http://127.0.0.1:*');
    expect(rawPublicSkill).toContain('ctx.ui.openBrowser');
    expect(rawPublicSkill).toContain('ctx.ui.sessionCard.setActions');
    expect(rawPublicSkill).toContain('ctx.ui.registerSelectionAction');
    expect(rawPublicSkill).toContain('ctx.ui.toast');
    expect(rawPublicSkill).toContain('.kc-list-item');

    const whitelistSection =
      /### Canonical `\.kc-\*` Class Whitelist[\s\S]*?(?=\n### Four Visual Prohibitions)/.exec(
        rawPublicSkill,
      )?.[0] ?? '';
    expect(whitelistSection.length).toBeGreaterThan(0);
    const documentedKcClasses = [
      ...whitelistSection.matchAll(/`\.(kc-[a-z0-9_-]+)`/g),
    ].map((m) => m[1]!);
    expect(documentedKcClasses.length).toBeGreaterThan(30);
    for (const cls of documentedKcClasses) {
      expect(KNOWN_PLUGIN_KIMI_UI_CLASS_SET.has(cls), `documented .${cls} must exist in kimi-ui.css`).toBe(true);
    }
  });
});
