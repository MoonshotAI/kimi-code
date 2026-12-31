import { describe, expect, it } from 'vitest';

import {
  normalizeAgentProfile,
  type AgentProfileContext,
  type AgentProfileInput,
  type SystemPromptRenderResult,
} from '#/features/agentProfile/catalog/agentProfileCatalog';
import {
  _clearAgentProfileContributionsForTests,
  getAgentProfileContributions,
  registerAgentProfile,
} from '#/features/agentProfile/catalog/contribution';
import {
  DEFAULT_REPLY_RENDERING,
  SUBAGENT_REPLY_RENDERING,
  renderAgentProfilePrompt,
  profileCanDelegate,
  renderPromptTemplateResult,
  renderSystemPromptResult,
  rootDelegationExtras,
  subagentAllowlistFor,
  withoutDelegatingTargets,
} from '#/features/agentProfile/catalog/profile-shared';
import {
  ORGANIZATION_INSTRUCTIONS_HINT,
  renderOrganizationInstructions,
} from '#/features/agentProfile/catalog/organizationInstructions';
import { COMPACTION_SUMMARY_PREFIX } from '#/features/compaction/contextRecovery';
import BASH_DESCRIPTION from '../../../../src/features/bash/tools/bash.md?raw';
import NOTIFY_USER_DESCRIPTION from '../../../../src/features/notify/tools/notify-user/notify-user.md?raw';
import EXIT_PLAN_MODE_DESCRIPTION from '../../../../src/features/plan/tools/exit-plan-mode/exit-plan-mode.md?raw';
import TODO_LIST_DESCRIPTION from '../../../../src/features/todo/tools/todo-list/todo-list.md?raw';

type AssertFalse<T extends false> = T;

type RenderlessInputIsNotAssignable = AssertFalse<
  [{ name: string }] extends [AgentProfileInput] ? true : false
>;

describe('renderPromptTemplateResult', () => {
  it('expands only ${base_prompt} and keeps every other placeholder literal', () => {
    const context = {
      cwd: '/work',
      productName: 'Custom Product',
      replyRendering: 'CUSTOM REPLY',
      agentsMd: 'AGENTS',
      skills: 'SKILLS',
    };
    const out = renderPromptTemplateResult(
      'product=${product_name} reply=${reply_rendering} cwd=${cwd} agents=${agents_md} skills=${skills} unknown=${nope} bare=$cwd dollar=$${cwd}',
      context,
    ).text;

    expect(out).toBe(
      'product=${product_name} reply=${reply_rendering} cwd=${cwd} agents=${agents_md} skills=${skills} unknown=${nope} bare=$cwd dollar=$${cwd}',
    );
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

    expect(renderPromptTemplateResult('no base here', {}, basePrompt).text).toBe('no base here');
    expect(calls).toBe(0);

    expect(
      renderPromptTemplateResult('wrap ${cwd}\n\n${base_prompt}', { cwd: '/work' }, basePrompt).text,
    ).toBe('wrap ${cwd}\n\nBASE');
    expect(calls).toBe(1);
  });

  it('keeps ${base_prompt} verbatim when no base prompt is provided', () => {
    expect(renderPromptTemplateResult('${base_prompt}', {}).text).toBe('${base_prompt}');
  });

  it('keeps ${now} verbatim as an unknown placeholder', () => {
    const result = renderPromptTemplateResult('date=${now} agents=${agents_md}', { cwd: '/work' });

    expect(result.text).toBe('date=${now} agents=${agents_md}');
    expect(result.environment).toEqual({ cwd: '/work' });
  });

  it('merges environment metadata from a structured base_prompt render', () => {
    const result = renderPromptTemplateResult('custom\n\n${base_prompt}', { cwd: '/work' }, () => ({
      text: 'BASE',
      environment: { cwd: '/base' },
    }));

    expect(result.text).toBe('custom\n\nBASE');
    expect(result.environment).toEqual({ cwd: '/work' });
  });
});

describe('renderSystemPromptResult', () => {
  it('places the role text at the role slot and renders no runtime context suffix', () => {
    const runtimeContext = {
      agentsMd: 'INJECTED_AGENTS_SENTINEL',
      skills: 'INJECTED_SKILLS_SENTINEL',
      cwd: '/work/sentinel',
      cwdListing: 'INJECTED_LISTING_SENTINEL',
      osKind: 'macOS',
    };
    const prompt = renderSystemPromptResult('ROLE_TEXT', runtimeContext, {}).text;

    expect(prompt).toContain('ROLE_TEXT');
    expect(prompt).not.toContain('INJECTED_AGENTS_SENTINEL');
    expect(prompt).not.toContain('INJECTED_SKILLS_SENTINEL');
    expect(prompt).not.toContain('INJECTED_LISTING_SENTINEL');
    expect(prompt).not.toContain('/work/sentinel');
    expect(prompt).not.toContain('# Project information');
    expect(prompt).not.toContain('# Skills');
    expect(prompt).not.toContain('# Environment');
    expect(prompt).not.toContain('The current working directory is');
  });

  it('is byte-identical across different runtime contexts for the same profile and host', () => {
    const first = renderSystemPromptResult('ROLE', { cwd: '/one' }, {});
    const second = renderSystemPromptResult(
      'ROLE',
      { cwd: '/two', productName: undefined, replyRendering: undefined },
      {},
    );

    expect(first.text).toBe(second.text);
    expect(first.environment).not.toEqual(second.environment);
  });

  it('switches coding and change-work guidance for read-only profiles', () => {
    const full = renderSystemPromptResult('', {}).text;
    const readOnly = renderSystemPromptResult('', {}, { readOnly: true }).text;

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

  it('renders the builtin template with no leftover placeholders and trimmed end', () => {
    const prompt = renderSystemPromptResult('', { cwd: '/work' }).text;

    expect(prompt).not.toMatch(/\$\{[A-Za-z_][A-Za-z0-9_]*\}/);
    expect(prompt).toBe(prompt.trimEnd());
    expect(prompt).toContain('The current date is disclosed through reminders');
    expect(prompt).toContain('refuse well-known secret files such as `.env`');
  });

  it('renders the host identity from the context, defaulting to the CLI text', () => {
    const fallback = renderSystemPromptResult('', {}).text;
    expect(fallback).toContain('Kimi Code CLI');
    expect(fallback).toContain(DEFAULT_REPLY_RENDERING);

    const overridden = renderSystemPromptResult(
      '',
      { productName: 'Kimi Desktop', replyRendering: 'GUI_RENDERING' },
    ).text;
    expect(overridden).toContain('Kimi Desktop');
    expect(overridden).toContain('GUI_RENDERING');
    expect(overridden).not.toContain('Kimi Code CLI');
  });

  it('places the writing rules in the communication section for full and read-only profiles', () => {
    const communicationSection = (prompt: string) =>
      prompt.slice(prompt.indexOf('# Communicating with the user'), prompt.indexOf('# Tool use'));
    const full = communicationSection(renderSystemPromptResult('', {}).text);
    const readOnly = communicationSection(renderSystemPromptResult('', {}, { readOnly: true }).text);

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

describe('subagent system prompt', () => {
  it('tells a subagent where its final message goes and what to do after a denied call', () => {
    const main = renderSystemPromptResult('', { replyRendering: 'GUI_RENDERING' }).text;
    const subagent = renderSystemPromptResult(
      'ROLE',
      { replyRendering: 'GUI_RENDERING' },
      { subagent: true },
    ).text;

    expect(main).toContain('GUI_RENDERING');
    expect(main).toContain('adjust your approach, or ask what the user prefers. Never retry');
    expect(subagent).toContain(SUBAGENT_REPLY_RENDERING);
    expect(subagent).not.toContain('GUI_RENDERING');
    expect(subagent).not.toContain(DEFAULT_REPLY_RENDERING);
    expect(subagent).toContain(
      'adjust your approach, or report the denial in your final message. Never retry',
    );
    expect(subagent).not.toContain('ask what the user prefers');
    expect(subagent).not.toMatch(/\$\{[A-Za-z_][A-Za-z0-9_]*\}/);
  });

  it('changes nothing else in the prompt a subagent receives', () => {
    const asMain = renderSystemPromptResult('ROLE', {}).text;
    const asSubagent = renderSystemPromptResult('ROLE', {}, { subagent: true }).text;

    expect(
      asSubagent
        .replace(SUBAGENT_REPLY_RENDERING, DEFAULT_REPLY_RENDERING)
        .replace('report the denial in your final message', 'ask what the user prefers'),
    ).toBe(asMain);
  });
});

describe('context management guidance', () => {
  it('keeps the note that compaction happens in the system prompt and the handling rules in the summary prefix', () => {
    const text = renderSystemPromptResult('', {}).text;

    expect(text).toContain('the system compacts the older part automatically near the context limit');
    expect(text).not.toContain('Re-establish transient state');
    expect(text).not.toContain('follow the newer message');
    expect(COMPACTION_SUMMARY_PREFIX).toContain('Do not redo work it reports as done');
    expect(COMPACTION_SUMMARY_PREFIX).toContain('do not re-ask for information it contains');
    expect(COMPACTION_SUMMARY_PREFIX).toContain(
      'Re-establish transient state (open files, command statuses, background work) with your tools',
    );
    expect(COMPACTION_SUMMARY_PREFIX).toContain(
      'Where a kept message is newer than the summary, follow the newer message.',
    );
  });

  it('keeps the summary prefix on one line so clients can strip it', () => {
    expect(COMPACTION_SUMMARY_PREFIX).not.toContain('\n');
  });
});

describe('Bash tool description', () => {
  it('does not offer the tool for interactive commands it then forbids', () => {
    expect(BASH_DESCRIPTION).toContain('Do not run interactive commands');
    expect(BASH_DESCRIPTION.match(/interactive/g)).toHaveLength(1);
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
    const text = renderSystemPromptResult('', {}).text;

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
});

describe('builtin system prompt text', () => {
  it('returns builtinInstructions trimmed without appending runtime context', () => {
    const rendered = renderSystemPromptResult(
      '',
      { cwd: '/work' },
      { builtinInstructions: 'You are ${product_name} at ${cwd}.\n\n' },
    );

    expect(rendered.text).toBe('You are ${product_name} at ${cwd}.');
    expect(rendered.builtinInstructionsApplied).toBe(true);
  });

  it('keeps reply_rendering in the builtin template for non-cloud profiles', () => {
    const { text } = renderSystemPromptResult('', { replyRendering: 'GUI_RENDERING' });
    expect(text).toContain('GUI_RENDERING');
    expect(text).not.toContain('# Environment');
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

  it('appends organization instructions to rendered and custom system prompts', () => {
    const custom = normalizeAgentProfile({
      name: 'custom-organization',
      systemPrompt: () => 'CUSTOM',
    });
    const builtin = normalizeAgentProfile({
      name: 'builtin-organization',
      renderSystemPrompt: (ctx) => renderSystemPromptResult('', ctx),
    });
    const context = { cwd: '/work', organizationInstructions: 'MANAGED' };

    for (const profile of [custom, builtin]) {
      const prompt = renderAgentProfilePrompt(profile, context).text;
      expect(prompt).toContain(ORGANIZATION_INSTRUCTIONS_HINT);
      expect(prompt).toContain('MANAGED');
      expect(prompt.endsWith('</organizationInstructions>')).toBe(true);
      expect(prompt.indexOf('MANAGED')).toBeGreaterThan(0);
    }
  });
});
