import { describe, expect, it } from 'vitest';

import type {
  AgentProfile,
  SystemPromptRenderResult,
} from '#/app/agentProfileCatalog/agentProfileCatalog';
import {
  DEFAULT_REPLY_RENDERING,
  delegatableSubagentAllowlist,
  renderAgentProfilePrompt,
  renderPromptTemplateResult,
  renderSystemPromptResult,
} from '#/app/agentProfileCatalog/profile-shared';
import {
  ORGANIZATION_INSTRUCTIONS_HINT,
  renderOrganizationInstructions,
} from '#/app/agentProfileCatalog/organizationInstructions';
import NOTIFY_USER_DESCRIPTION from '../../../src/features/notify/tools/notify-user/notify-user.md?raw';
import EXIT_PLAN_MODE_DESCRIPTION from '../../../src/features/plan/tools/exit-plan-mode/exit-plan-mode.md?raw';
import TODO_LIST_DESCRIPTION from '../../../src/features/todo/tools/todo-list/todo-list.md?raw';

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

describe('delegatableSubagentAllowlist', () => {
  interface TestProfileSpec {
    readonly name: string;
    readonly sourceId?: string;
    readonly tools?: readonly string[];
    readonly disallowedTools?: readonly string[];
    readonly subagents?: readonly string[];
  }

  function makeCatalog(
    defaultSubagents: readonly string[] | undefined,
    specs: readonly TestProfileSpec[] = [],
    defaultSourceId = 'builtin',
  ) {
    const defaultProfile = { name: 'agent', subagents: defaultSubagents };
    const entries = new Map<string, TestProfileSpec>(
      specs.map((spec) => [spec.name, spec]),
    );
    if (!entries.has('agent')) {
      entries.set('agent', { name: 'agent', sourceId: defaultSourceId, subagents: defaultSubagents });
    }
    return {
      getDefault: () => defaultProfile,
      get: (name: string) => entries.get(name),
      list: () => [...entries.values()],
      inspect: (name: string) => {
        const found = entries.get(name);
        return found === undefined ? undefined : { sourceId: found.sourceId ?? 'builtin' };
      },
    };
  }

  it('inherits the default profile allowlist and drops delegating targets when caller declares none', () => {
    const catalog = makeCatalog(['coder', 'orchestrator', 'explore', 'missing'], [
      { name: 'coder', tools: ['Read', 'Bash'] },
      { name: 'orchestrator', tools: ['Agent', 'Read'] },
      { name: 'explore', tools: ['Agent'], disallowedTools: ['Agent'] },
    ]);

    expect(delegatableSubagentAllowlist(catalog, { profileName: 'custom' })).toEqual([
      'coder',
      'explore',
      'missing',
    ]);
  });

  it('keeps an explicit empty caller allowlist instead of inheriting', () => {
    const catalog = makeCatalog(['coder'], [{ name: 'coder', tools: ['Read'] }]);

    expect(
      delegatableSubagentAllowlist(catalog, { profileName: 'custom', subagents: [] }),
    ).toEqual([]);
  });

  it('treats a lone "*" allowlist as unrestricted', () => {
    const catalog = makeCatalog(['coder'], [{ name: 'coder', tools: ['Read'] }]);

    expect(
      delegatableSubagentAllowlist(catalog, {
        profileName: 'custom',
        subagents: ['*'],
      }),
    ).toBeUndefined();
    expect(
      delegatableSubagentAllowlist(makeCatalog(['*']), { isMain: true, profileName: 'agent' }),
    ).toBeUndefined();
  });

  it('unions discovered file-sourced profiles for the main agent and excludes feature profiles', () => {
    const catalog = makeCatalog(['coder', 'explore'], [
      { name: 'coder', tools: ['Read'] },
      { name: 'explore', tools: ['Read'] },
      { name: 'tower-worker', sourceId: 'feature:tower', tools: ['Read'] },
      { name: 'reviewer', sourceId: 'workspace', tools: ['Read'] },
    ]);

    expect(
      delegatableSubagentAllowlist(catalog, { isMain: true, profileName: 'agent' }),
    ).toEqual(['coder', 'explore', 'reviewer']);
    expect(
      delegatableSubagentAllowlist(catalog, {
        isMain: true,
        profileName: 'agent',
        subagents: ['coder', 'explore'],
      }),
    ).toEqual(['coder', 'explore', 'reviewer']);
  });

  it('keeps subagents without explicit allowlist on the terminal base without discovered extras', () => {
    const catalog = makeCatalog(['coder'], [
      { name: 'coder', tools: ['Read'] },
      { name: 'reviewer', sourceId: 'workspace', tools: ['Read'] },
    ]);

    expect(
      delegatableSubagentAllowlist(catalog, { isMain: false, profileName: 'coder' }),
    ).toEqual(['coder']);
  });

  it('honors an explicit allowlist on a discovered main profile or overridden agent.md', () => {
    const catalog = makeCatalog(['coder', 'explore'], [
      { name: 'coder', tools: ['Read'] },
      { name: 'explore', tools: ['Read'] },
      { name: 'reviewer', sourceId: 'workspace', tools: ['Read'] },
    ]);

    expect(
      delegatableSubagentAllowlist(catalog, {
        isMain: true,
        profileName: 'reviewer',
        subagents: ['coder'],
      }),
    ).toEqual(['coder']);
    expect(
      delegatableSubagentAllowlist(catalog, {
        isMain: true,
        profileName: 'ghost',
        subagents: ['coder'],
      }),
    ).toEqual(['coder']);

    const overriddenCatalog = makeCatalog(
      ['coder'],
      [
        { name: 'agent', sourceId: 'workspace', subagents: ['coder'] },
        { name: 'coder', tools: ['Read'] },
        { name: 'reviewer', sourceId: 'workspace', tools: ['Read'] },
      ],
      'workspace',
    );
    expect(
      delegatableSubagentAllowlist(
        overriddenCatalog,
        { isMain: true, profileName: 'agent', subagents: ['coder'] },
        { builtinSubagents: ['coder', 'explore', 'plan'] },
      ),
    ).toEqual(['coder']);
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
    const custom: AgentProfile = {
      name: 'custom-organization',
      renderSystemPrompt: (ctx) => ({ text: 'CUSTOM', environment: { cwd: ctx.cwd ?? '' } }),
    };
    const builtin: AgentProfile = {
      name: 'builtin-organization',
      renderSystemPrompt: (ctx) => renderSystemPromptResult('', ctx),
    };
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
