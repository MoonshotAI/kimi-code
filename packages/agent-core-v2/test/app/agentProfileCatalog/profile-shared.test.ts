import { describe, expect, it } from 'vitest';

import {
  normalizeAgentProfile,
  type AgentProfileContext,
  type AgentProfileInput,
  type SystemPromptRenderResult,
} from '#/app/agentProfileCatalog/agentProfileCatalog';
import {
  _clearAgentProfileContributionsForTests,
  getAgentProfileContributions,
  registerAgentProfile,
} from '#/app/agentProfileCatalog/contribution';
import {
  DEFAULT_REPLY_RENDERING,
  renderAgentProfilePrompt,
  profileCanDelegate,
  renderPromptTemplateResult,
  renderSystemPromptResult,
  rootDelegationExtras,
  subagentAllowlistFor,
  systemPromptVars,
  withoutDelegatingTargets,
} from '#/app/agentProfileCatalog/profile-shared';
import {
  ORGANIZATION_INSTRUCTIONS_HINT,
  renderOrganizationInstructions,
} from '#/app/agentProfileCatalog/organizationInstructions';
import NOTIFY_USER_DESCRIPTION from '../../../src/features/notify/tools/notify-user/notify-user.md?raw';
import EXIT_PLAN_MODE_DESCRIPTION from '../../../src/features/plan/tools/exit-plan-mode/exit-plan-mode.md?raw';
import TODO_LIST_DESCRIPTION from '../../../src/features/todo/tools/todo-list/todo-list.md?raw';

type AssertFalse<T extends false> = T;

type RenderlessInputIsNotAssignable = AssertFalse<
  [{ name: string }] extends [AgentProfileInput] ? true : false
>;

describe('systemPromptVars', () => {
  it('builds the full variable table from the context', () => {
    const vars = systemPromptVars(
      {
        skills: 'SKILLS',
        agentsMd: 'AGENTS',
        cwd: '/work',
        cwdListing: 'LISTING',
        osKind: 'macOS',
        shellName: 'zsh',
        shellPath: '/bin/zsh',
        additionalDirsInfo: '/extra',
      },
      { skillActive: true },
    );

    expect(vars['role_additional']).toBe('');
    expect(vars['os']).toBe('macOS');
    expect(vars['windows_notes']).toBe('');
    expect(vars['shell']).toBe('zsh (`/bin/zsh`)');
    expect(vars['cwd']).toBe('/work');
    expect(vars['cwd_listing']).toBe('LISTING');
    expect(vars['agents_md']).toBe('AGENTS');
    expect(vars['additional_dirs_info']).toBe('/extra');
    expect(vars['skills']).toBe('SKILLS');
    expect(vars['additional_dirs_section']).toContain('## Additional Directories');
    expect(vars['additional_dirs_section']).toContain('/extra');
    expect(vars['skills_section']).toContain('# Skills');
    expect(vars['skills_section']).toContain('SKILLS');
    expect(vars['skills_section']).toContain('invoke them with the `Skill` tool');
  });

  it('renders missing context fields as empty strings', () => {
    const vars = systemPromptVars({}, { skillActive: true });

    expect(vars['cwd']).toBe('');
    expect(vars['cwd_listing']).toBe('');
    expect(vars['shell']).toBe('');
    expect(vars['agents_md']).toBe('');
    expect(vars['additional_dirs_info']).toBe('');
    expect(vars['additional_dirs_section']).toBe('');
    expect(vars['skills']).toBe('');
    expect(vars['skills_section']).toBe('');
    expect(vars['windows_notes']).toBe('');
    expect(vars['role_additional']).toBe('');
  });

  it('keeps skills and the skills section when the Skill tool is off', () => {
    const vars = systemPromptVars({ skills: 'SKILLS' }, { skillActive: false });

    expect(vars['skills']).toBe('SKILLS');
    expect(vars['skills_section']).toContain('# Skills');
    expect(vars['skills_section']).toContain('SKILLS');
    expect(vars['skills_section']).toContain('use a user-initiated skill command');
    expect(vars['skills_section']).not.toContain('invoke them with the `Skill` tool');
  });

  it('does not use context skillActive to hide the listing', () => {
    const vars = systemPromptVars({ skills: 'SKILLS', skillActive: false }, { skillActive: true });

    expect(vars['skills']).toBe('SKILLS');
  });

  it('composes Windows notes only on Windows', () => {
    expect(
      systemPromptVars({ osKind: 'Windows' }, { skillActive: true })['windows_notes'],
    ).toContain('IMPORTANT: You are on Windows');
    expect(systemPromptVars({ osKind: 'macOS' }, { skillActive: true })['windows_notes']).toBe('');
  });

  it('composes the plugin instructions section only when sections exist', () => {
    const vars = systemPromptVars({ pluginSections: 'PLUGIN_A' }, { skillActive: true });

    expect(vars['plugin_sections']).toContain('# Plugin Instructions');
    expect(vars['plugin_sections']).toContain('PLUGIN_A');
    expect(systemPromptVars({}, { skillActive: true })['plugin_sections']).toBe('');
  });

  it('defaults host-identity variables to the CLI text', () => {
    const vars = systemPromptVars({}, { skillActive: true });

    expect(vars['product_name']).toBe('Kimi Code CLI');
    expect(vars['reply_rendering']).toBe(DEFAULT_REPLY_RENDERING);
    expect(vars['reply_style_guide']).toBe(DEFAULT_REPLY_RENDERING);
  });

  it('lets the context override host-identity variables', () => {
    const vars = systemPromptVars(
      { productName: 'Kimi Desktop', replyRendering: 'GUI_RENDERING' },
      { skillActive: true },
    );

    expect(vars['product_name']).toBe('Kimi Desktop');
    expect(vars['reply_rendering']).toBe('GUI_RENDERING');
    expect(vars['reply_style_guide']).toBe('GUI_RENDERING');
  });
});

describe('renderPromptTemplateResult', () => {
  it('substitutes known variables and keeps unknown placeholders verbatim', () => {
    const out = renderPromptTemplateResult(
      'cwd=${cwd} unknown=${nope} bare=$cwd dollar=$${cwd}',
      { cwd: '/work' },
      { skillActive: true },
    ).text;

    expect(out).toBe('cwd=/work unknown=${nope} bare=$cwd dollar=$/work');
  });

  it('resolves ${base_prompt} lazily and only when the template references it', () => {
    let calls = 0;
    const basePrompt = (): SystemPromptRenderResult => {
      calls += 1;
      return {
        text: 'BASE',
        environment: { cwd: '' },
      };
    };

    expect(
      renderPromptTemplateResult('no base here', {}, { skillActive: true }, basePrompt).text,
    ).toBe('no base here');
    expect(calls).toBe(0);

    expect(
      renderPromptTemplateResult('wrap\n\n${base_prompt}', {}, { skillActive: true }, basePrompt)
        .text,
    ).toBe('wrap\n\nBASE');
    expect(calls).toBe(1);
  });

  it('keeps ${base_prompt} verbatim when no base prompt is provided', () => {
    expect(renderPromptTemplateResult('${base_prompt}', {}, { skillActive: true }).text).toBe(
      '${base_prompt}',
    );
  });

  it('keeps ${now} verbatim as an unknown placeholder', () => {
    const result = renderPromptTemplateResult(
      'date=${now} agents=${agents_md}',
      { cwd: '/work', agentsMd: 'AGENTS' },
      { skillActive: true },
    );

    expect(result.text).toBe('date=${now} agents=AGENTS');
    expect(result.environment).toEqual({ cwd: '/work' });
  });

  it('merges environment metadata from a structured base_prompt render', () => {
    const result = renderPromptTemplateResult(
      'custom\n\n${base_prompt}',
      { cwd: '/work' },
      { skillActive: true },
      () => ({
        text: 'BASE',
        environment: { cwd: '/base' },
      }),
    );

    expect(result.text).toBe('custom\n\nBASE');
    expect(result.environment).toEqual({ cwd: '/work' });
  });
});

describe('renderSystemPromptResult', () => {
  it('places the role text at the role slot and injects context sections', () => {
    const prompt = renderSystemPromptResult(
      'ROLE_TEXT',
      { agentsMd: 'AGENTS', skills: 'SKILLS', cwd: '/work' },
      { skillActive: true },
    ).text;

    expect(prompt).toContain('ROLE_TEXT');
    expect(prompt).toContain('AGENTS');
    expect(prompt).toContain('/work');
    expect(prompt).toContain('# Project information');
    expect(prompt).toContain('# Skills');
    expect(prompt).toContain('SKILLS');
  });

  it('omits the empty project information section only for read-only profiles', () => {
    const full = renderSystemPromptResult('', {}, { skillActive: false }).text;
    const readOnly = renderSystemPromptResult('', {}, { skillActive: false, readOnly: true }).text;

    expect(full).toContain('# Project information');
    expect(full).toContain('The applicable `AGENTS.md` instructions are:');
    expect(readOnly).not.toContain('# Project information');
    expect(readOnly).not.toContain('The applicable `AGENTS.md` instructions are:');
  });

  it('switches coding and change-work guidance for read-only profiles', () => {
    const full = renderSystemPromptResult('', {}, { skillActive: false }).text;
    const readOnly = renderSystemPromptResult('', {}, { skillActive: false, readOnly: true }).text;

    expect(full).toContain('# Coding');
    expect(full).toContain('Before you call a change done');
    expect(readOnly).not.toContain('# Coding');
    expect(readOnly).not.toContain('Before you call a change done');
    expect(readOnly).not.toContain('When the standard way is blocked');
    expect(readOnly).not.toContain('After you run tests or builds');
    expect(readOnly).toContain('# Delivering work');
    expect(readOnly).toContain('distinguish confirmed findings from hypotheses');
    expect(readOnly).toContain('# Context management');
  });

  it('keeps the AGENTS.md maintenance sentence only for profiles that can change files', () => {
    const full = renderSystemPromptResult('', { agentsMd: 'AGENTS' }, { skillActive: false }).text;
    const readOnly = renderSystemPromptResult('', { agentsMd: 'AGENTS' }, { skillActive: false, readOnly: true }).text;

    expect(full).toContain('If you change anything an `AGENTS.md` documents, update that `AGENTS.md` to match.');
    expect(readOnly).not.toContain('If you change anything an `AGENTS.md` documents');
    expect(readOnly).toContain('with more specific guidance.\n');
    expect(readOnly).toContain('AGENTS');
  });

  it('includes the skills section when the profile disables the Skill tool', () => {
    const prompt = renderSystemPromptResult('', { skills: 'SKILLS' }, { skillActive: false }).text;

    expect(prompt).toContain('# Skills');
    expect(prompt).toContain('SKILLS');
  });

  it('shows Windows notes only on Windows', () => {
    expect(
      renderSystemPromptResult('', { osKind: 'Windows' }, { skillActive: true }).text,
    ).toContain('IMPORTANT: You are on Windows');
    expect(
      renderSystemPromptResult('', { osKind: 'macOS' }, { skillActive: true }).text,
    ).not.toContain('IMPORTANT: You are on Windows');
  });

  it('shows the additional directories section only when directories exist', () => {
    expect(
      renderSystemPromptResult('', { additionalDirsInfo: '/extra' }, { skillActive: true }).text,
    ).toContain('## Additional Directories');
    expect(renderSystemPromptResult('', {}, { skillActive: true }).text).not.toContain(
      '## Additional Directories',
    );
  });

  it('shows the plugin instructions section only when plugin sections exist', () => {
    const prompt = renderSystemPromptResult(
      '',
      { pluginSections: 'PLUGIN_A' },
      { skillActive: true },
    ).text;

    expect(prompt).toContain('# Plugin Instructions');
    expect(prompt).toContain('PLUGIN_A');
    expect(renderSystemPromptResult('', {}, { skillActive: true }).text).not.toContain(
      '# Plugin Instructions',
    );
  });

  it('renders the builtin template with no leftover placeholders', () => {
    const prompt = renderSystemPromptResult(
      'ROLE_TEXT',
      {
        skills: 'SKILLS',
        agentsMd: 'AGENTS',
        cwd: '/work',
        cwdListing: 'LISTING',
        osKind: 'Windows',
        shellName: 'cmd',
        shellPath: 'C:\\cmd.exe',
        additionalDirsInfo: '/extra',
      },
      { skillActive: true },
    ).text;

    expect(prompt).not.toMatch(/\$\{[A-Za-z_][A-Za-z0-9_]*\}/);
  });

  it('renders the host identity from the context, defaulting to the CLI text', () => {
    const fallback = renderSystemPromptResult('', {}, { skillActive: true }).text;
    expect(fallback).toContain('Kimi Code CLI');
    expect(fallback).toContain(DEFAULT_REPLY_RENDERING);

    const overridden = renderSystemPromptResult(
      '',
      { productName: 'Kimi Desktop', replyRendering: 'GUI_RENDERING' },
      { skillActive: true },
    ).text;
    expect(overridden).toContain('Kimi Desktop');
    expect(overridden).toContain('GUI_RENDERING');
    expect(overridden).not.toContain('Kimi Code CLI');
  });

  it('places the writing rules in the communication section for full and read-only profiles', () => {
    const communicationSection = (prompt: string) =>
      prompt.slice(prompt.indexOf('# Communicating with the user'), prompt.indexOf('# Tool use'));
    const full = communicationSection(renderSystemPromptResult('', {}, { skillActive: true }).text);
    const readOnly = communicationSection(
      renderSystemPromptResult('', {}, { skillActive: true, readOnly: true }).text,
    );

    for (const section of [full, readOnly]) {
      expect(section).toContain(
        'Follow these rules in all user-facing responses, progress notes and final answers alike:\n1. State what you did',
      );
      expect(section).toContain('NEVER use defensive contrastive framing');
      expect(section).toContain(
        'state it once, plainly and specifically.\n\nWhen you have evidence the user is wrong',
      );
    }
  });
});

describe('normalizeAgentProfile', () => {
  it('derives a disclosure-free renderSystemPrompt for text-only input', () => {
    const profile = normalizeAgentProfile({
      name: 'text-only',
      systemPrompt: (context) => `cwd:${context.cwd ?? ''}`,
    });

    expect(profile.renderSystemPrompt({ cwd: '/work' })).toEqual({
      text: 'cwd:/work',
      environment: { cwd: '/work' },
    });
    expect(profile.renderSystemPrompt({})).toEqual({
      text: 'cwd:',
      environment: { cwd: '' },
    });
  });

  it('derives systemPrompt from renderSystemPrompt for structured input', () => {
    const render = (context: AgentProfileContext): SystemPromptRenderResult => ({
      text: `structured:${context.cwd ?? ''}`,
      environment: { cwd: context.cwd ?? '' },
    });
    const profile = normalizeAgentProfile({ name: 'structured', renderSystemPrompt: render });

    expect(profile.systemPrompt({ cwd: '/work' })).toBe('structured:/work');
    expect(profile.systemPrompt({ cwd: '/work' })).toBe(
      profile.renderSystemPrompt({ cwd: '/work' }).text,
    );
    expect(profile.renderSystemPrompt({ cwd: '/work' }).environment).toEqual({ cwd: '/work' });
  });

  it('falls back to systemPrompt when renderSystemPrompt is explicitly undefined', () => {
    const profile = normalizeAgentProfile({
      name: 'legacy-undefined',
      systemPrompt: () => 'text-entry',
      renderSystemPrompt: undefined,
    });

    expect(profile.systemPrompt({})).toBe('text-entry');
    expect(profile.renderSystemPrompt({})).toEqual({
      text: 'text-entry',
      environment: { cwd: '' },
    });
  });

  it('rejects a profile without any render entry', () => {
    const renderless = { name: 'empty' } as unknown as AgentProfileInput;
    expect(() => normalizeAgentProfile(renderless)).toThrow(
      /must define systemPrompt or renderSystemPrompt/,
    );
  });

  it('keeps the input object as receiver for a method-style text-only profile', () => {
    const input = {
      name: 'method-text',
      systemPrompt() {
        return `name:${this.name}`;
      },
    };
    const profile = normalizeAgentProfile(input);

    expect(profile.systemPrompt({})).toBe('name:method-text');
    expect(profile.renderSystemPrompt({}).text).toBe('name:method-text');
  });

  it('keeps the input object as receiver for a method-style structured profile', () => {
    const input = {
      name: 'method-structured',
      renderSystemPrompt(): SystemPromptRenderResult {
        return {
          text: `name:${this.name}`,
          environment: { cwd: '' },
        };
      },
    };
    const profile = normalizeAgentProfile(input);

    expect(profile.renderSystemPrompt({}).text).toBe('name:method-structured');
    expect(profile.systemPrompt({})).toBe('name:method-structured');
  });

  it('prefers the structured entry when both are given and keeps cross-entry this calls working', () => {
    const input = {
      name: 'both',
      systemPrompt(_context: AgentProfileContext) {
        return 'text-entry';
      },
      renderSystemPrompt(context: AgentProfileContext): SystemPromptRenderResult {
        return {
          text: `structured:${this.systemPrompt(context)}`,
          environment: { cwd: context.cwd ?? '' },
        };
      },
    };
    const profile = normalizeAgentProfile(input);

    expect(profile.renderSystemPrompt({})).toEqual({
      text: 'structured:text-entry',
      environment: { cwd: '' },
    });
    expect(profile.systemPrompt({})).toBe('structured:text-entry');
  });

  it('registerAgentProfile rejects a renderless profile without touching the registry', () => {
    _clearAgentProfileContributionsForTests();
    try {
      registerAgentProfile({ name: 'kept', systemPrompt: () => 'text' });
      const renderless = { name: 'empty' } as unknown as AgentProfileInput;
      expect(() => registerAgentProfile(renderless)).toThrow(
        /must define systemPrompt or renderSystemPrompt/,
      );
      expect(getAgentProfileContributions().map((profile) => profile.name)).toEqual(['kept']);
    } finally {
      _clearAgentProfileContributionsForTests();
    }
  });
});

describe('subagentAllowlistFor', () => {
  const catalogWithDefault = (subagents: readonly string[] | undefined) => ({
    getDefault: () => ({ subagents }),
  });

  it('inherits the default profile allowlist when the caller declares none', () => {
    expect(subagentAllowlistFor(catalogWithDefault(['coder']), { profileName: 'custom' })).toEqual([
      'coder',
    ]);
  });

  it('keeps an explicit empty caller allowlist instead of inheriting', () => {
    expect(
      subagentAllowlistFor(catalogWithDefault(['coder']), { profileName: 'custom', subagents: [] }),
    ).toEqual([]);
  });

  it('treats a lone "*" allowlist as unrestricted', () => {
    expect(
      subagentAllowlistFor(catalogWithDefault(['coder']), {
        profileName: 'custom',
        subagents: ['*'],
      }),
    ).toBeUndefined();
  });

  it('unions root delegation extras over the declared allowlist', () => {
    expect(
      subagentAllowlistFor(
        catalogWithDefault(['coder']),
        { profileName: 'agent', subagents: ['coder'] },
        ['reviewer'],
      ),
    ).toEqual(['coder', 'reviewer']);
  });

  it('stays unrestricted for a lone "*" even with root extras', () => {
    expect(
      subagentAllowlistFor(catalogWithDefault(['*']), { profileName: 'agent' }, ['reviewer']),
    ).toBeUndefined();
  });
});

describe('rootDelegationExtras', () => {
  const catalog = {
    inspect: (name: string) =>
      name === 'ghost'
        ? undefined
        : name === 'agent' || name === 'coder'
          ? { sourceId: 'builtin' }
          : name === 'tower-worker'
            ? { sourceId: 'feature:tower' }
            : { sourceId: 'workspace' },
  };
  const profiles = [
    { name: 'agent' },
    { name: 'coder' },
    { name: 'tower-worker' },
    { name: 'reviewer' },
  ];

  it('collects discovered file-sourced profiles except the default itself', () => {
    expect(
      rootDelegationExtras(catalog, { profileName: 'agent', subagents: ['coder'] }, profiles),
    ).toEqual(['reviewer']);
  });

  it('honors an explicit allowlist on a discovered main profile instead of unioning', () => {
    expect(
      rootDelegationExtras(catalog, { profileName: 'reviewer', subagents: ['coder'] }, profiles),
    ).toBeUndefined();
  });

  it('honors an explicit allowlist even after the profile leaves the catalog', () => {
    expect(
      rootDelegationExtras(catalog, { profileName: 'ghost', subagents: ['coder'] }, profiles),
    ).toBeUndefined();
  });

  it('unions for a discovered main profile that declares no allowlist', () => {
    expect(rootDelegationExtras(catalog, { profileName: 'reviewer' }, profiles)).toEqual([
      'reviewer',
    ]);
  });
});

describe('profileCanDelegate', () => {
  it('treats an omitted tools list as delegation-capable', () => {
    expect(profileCanDelegate({})).toBe(true);
  });

  it('treats a tools list without Agent and AgentSwarm as terminal', () => {
    expect(profileCanDelegate({ tools: ['Read', 'Bash'] })).toBe(false);
  });

  it('honors disallowedTools over the tools allowlist', () => {
    expect(profileCanDelegate({ tools: ['Agent'], disallowedTools: ['Agent'] })).toBe(false);
    expect(profileCanDelegate({ tools: ['AgentSwarm'] })).toBe(true);
  });
});

describe('withoutDelegatingTargets', () => {
  it('drops delegation-capable targets and keeps terminal and unknown ones', () => {
    const catalog = {
      get: (name: string) =>
        name === 'coder'
          ? { tools: ['Agent', 'Read'] as readonly string[] }
          : name === 'explore'
            ? { tools: ['Read'] as readonly string[] }
            : undefined,
    };

    expect(withoutDelegatingTargets(catalog, ['coder', 'explore', 'missing'])).toEqual([
      'explore',
      'missing',
    ]);
  });
});

describe('tool guidance', () => {
  it('keeps the NotifyUser, TodoList, and plan mode guidance out of the system prompt', () => {
    const text = renderSystemPromptResult('', {}, { skillActive: false }).text;

    expect(text).not.toContain('NotifyUser');
    expect(text).not.toContain('TodoList');
    expect(text).not.toContain('Plan mode');
    expect(text).toContain("don't narrate every tool call. Everything the user needs");
    expect(text).toContain('only if the user asked for a fix.\n\nBefore you call a change done');
    expect(text).toMatch(/[^\n]\n\nBefore you finalize a reply/);
  });

  it('carries the guidance in the tool descriptions', () => {
    expect(NOTIFY_USER_DESCRIPTION).toContain('Use it proactively to keep the end user informed while you work');
    expect(NOTIFY_USER_DESCRIPTION).toContain('When working as a subagent, describe only your own subtask');
    expect(NOTIFY_USER_DESCRIPTION).toContain('does not automatically send a message to your parent agent');
    expect(TODO_LIST_DESCRIPTION).toContain('As soon as a task is finished, mark it `done`, before you start the next one');
    expect(TODO_LIST_DESCRIPTION).toContain('Before you write your final message, make sure the list matches what you actually did');
    expect(EXIT_PLAN_MODE_DESCRIPTION).toContain('only the user can turn on');
    expect(EXIT_PLAN_MODE_DESCRIPTION).toContain('you cannot enter it yourself');
    expect(EXIT_PLAN_MODE_DESCRIPTION).toContain('wait for their go-ahead before changing code');
    expect(EXIT_PLAN_MODE_DESCRIPTION).not.toContain('EnterPlanMode');
  });

  it('renders the retired guidance variables as empty strings for custom templates', () => {
    const vars = systemPromptVars({}, { skillActive: false });

    expect(vars['notify_user_guidance']).toBe('');
    expect(vars['todo_list_guidance']).toBe('');
  });
});

describe('built-in instructions and runtime context', () => {
  const context: AgentProfileContext = { cwd: '/work', osKind: 'Linux', cwdListing: 'a.ts' };

  it('joins the built-in instructions and the runtime context with one blank line', () => {
    const text = renderSystemPromptResult('', context, { skillActive: false }).text;

    expect(text).toContain('do not guess.\n\n# Environment\n\nYou are running on **Linux**');
  });

  it('uses supplied built-in instructions verbatim ahead of the local runtime context', () => {
    const local = renderSystemPromptResult('', context, { skillActive: false }).text;
    const runtimeContext = local.slice(local.indexOf('# Environment\n'));

    const rendered = renderSystemPromptResult('', context, {
      skillActive: false,
      builtinInstructions: 'You are ${product_name} at ${cwd}.\n\n',
    });

    expect(rendered.text).toBe(`You are \${product_name} at \${cwd}.\n\n${runtimeContext}`);
    expect(rendered.builtinInstructions).toBe('You are ${product_name} at ${cwd}.');
  });

  it('keeps the host reply rendering in the runtime context and the writing style in the built-in instructions', () => {
    const rendered = renderSystemPromptResult(
      '',
      { ...context, replyRendering: 'GUI_RENDERING' },
      { skillActive: false },
    );
    const runtimeContext = rendered.text.slice(rendered.builtinInstructions!.length);

    expect(runtimeContext).toContain(
      'executes commands using **',
    );
    expect(runtimeContext).toContain('GUI_RENDERING\n\nThe current date');
    expect(rendered.builtinInstructions).not.toContain('GUI_RENDERING');
    expect(rendered.builtinInstructions).toContain(
      'Do not use emoji unless the user does first or asks for it.',
    );

    const cloud = renderSystemPromptResult(
      '',
      { ...context, replyRendering: 'GUI_RENDERING' },
      { skillActive: false, builtinInstructions: 'cloud' },
    );
    expect(cloud.text).toContain('GUI_RENDERING');
  });
});

describe('organization instructions', () => {
  it('renders the fixed block and escapes XML text characters', () => {
    expect(renderOrganizationInstructions('A & B < C > D </organizationInstructions>')).toBe(
      `# Organization Instructions\n\n${ORGANIZATION_INSTRUCTIONS_HINT}\n\n` +
      '<organizationInstructions>\n' +
      'A &amp; B &lt; C &gt; D &lt;/organizationInstructions&gt;\n' +
      '</organizationInstructions>',
    );
  });

  it('omits the fixed hints and tag for an empty value', () => {
    expect(renderOrganizationInstructions(undefined)).toBe('');
    expect(renderOrganizationInstructions(' \n ')).toBe('');
  });

  it('places organization instructions before project and skill context', () => {
    const prompt = renderSystemPromptResult('', {
      organizationInstructions: 'ORGANIZATION',
      agentsMd: 'PROJECT',
      skills: 'SKILL',
    }, { skillActive: true }).text;

    expect(prompt.indexOf(ORGANIZATION_INSTRUCTIONS_HINT)).toBeGreaterThan(-1);
    expect(prompt.indexOf(ORGANIZATION_INSTRUCTIONS_HINT)).toBeLessThan(prompt.indexOf('PROJECT'));
    expect(prompt.indexOf(ORGANIZATION_INSTRUCTIONS_HINT)).toBeLessThan(prompt.indexOf('SKILL'));
  });

  it('injects organization instructions once into a fully custom profile', () => {
    const profile = normalizeAgentProfile({
      name: 'custom-organization',
      systemPrompt: () => 'CUSTOM',
    });

    const prompt = renderAgentProfilePrompt(profile, {
      organizationInstructions: 'ORGANIZATION',
    }).text;

    expect(prompt.split(ORGANIZATION_INSTRUCTIONS_HINT)).toHaveLength(2);
    expect(prompt).toContain('CUSTOM');
  });

  it('does not let an unrelated organization tag suppress the managed block', () => {
    const profile = normalizeAgentProfile({
      name: 'custom-organization-tag',
      systemPrompt: () => '<organizationInstructions>CUSTOM</organizationInstructions>',
    });

    const prompt = renderAgentProfilePrompt(profile, {
      organizationInstructions: 'MANAGED',
    }).text;

    expect(prompt).toContain(ORGANIZATION_INSTRUCTIONS_HINT);
    expect(prompt).toContain('MANAGED');
  });

  it('does not duplicate organization instructions inherited through base_prompt', () => {
    const custom = normalizeAgentProfile({
      name: 'custom-base-organization',
      renderSystemPrompt: (context) => renderPromptTemplateResult(
        'CUSTOM\n\n${base_prompt}',
        context,
        { skillActive: true },
        (baseContext) => renderSystemPromptResult('', baseContext, { skillActive: true }),
      ),
    });

    const prompt = renderAgentProfilePrompt(custom, {
      organizationInstructions: 'ORGANIZATION',
      agentsMd: 'PROJECT',
    }).text;

    expect(prompt.split(ORGANIZATION_INSTRUCTIONS_HINT)).toHaveLength(2);
  });

  it('does not recursively expand placeholders in organization text', () => {
    const prompt = renderSystemPromptResult('', {
      cwd: '/work',
      organizationInstructions: 'Keep ${cwd} literal',
    }, { skillActive: true }).text;

    expect(prompt).toContain('Keep ${cwd} literal');
  });
});
