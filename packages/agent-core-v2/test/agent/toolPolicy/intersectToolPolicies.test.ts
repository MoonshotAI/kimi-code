import { describe, expect, it } from 'vitest';

import { intersectToolPolicies, isToolActive, type ToolActivationPolicy } from '#/agent/toolPolicy/evaluate';

describe('intersectToolPolicies', () => {
  const coder: ToolActivationPolicy = {
    tools: ['Read', 'Write', 'Edit', 'Bash', 'Grep', 'mcp__*'],
    disallowedTools: [],
  };

  it('keeps the child policy unchanged when the parent has no tool restrictions', () => {
    const parent: ToolActivationPolicy = {
      tools: ['Read', 'Write', 'Edit', 'Bash', 'Grep', 'Agent', 'mcp__*'],
      disallowedTools: [],
    };
    expect(intersectToolPolicies(parent, coder)).toEqual(coder);
    expect(intersectToolPolicies({}, coder)).toEqual(coder);
  });

  it('unions disallowedTools even when the child allowlist lists the tool', () => {
    const effective = intersectToolPolicies(
      { disallowedTools: ['Write', 'Edit', 'Bash', 'mcp__fs__write_*'] },
      coder,
    );
    expect(effective.tools).toEqual(coder.tools);
    expect(effective.disallowedTools).toEqual(['Write', 'Edit', 'Bash', 'mcp__fs__write_*']);
    for (const name of ['Write', 'Edit', 'Bash']) {
      expect(isToolActive(effective, name)).toBe(false);
    }
    expect(isToolActive(effective, 'mcp__fs__write_file', 'mcp')).toBe(false);
    expect(isToolActive(effective, 'mcp__fs__read_file', 'mcp')).toBe(true);
    expect(isToolActive(effective, 'Read')).toBe(true);
  });

  it.for([
    {
      name: 'drops builtin tools outside the parent allowlist',
      parent: { tools: ['Read', 'Grep', 'Agent'], disallowedTools: [] },
      expected: ['Read', 'Grep'],
    },
    {
      name: 'narrows the child MCP wildcard to the parent MCP patterns',
      parent: { tools: ['Read', 'Agent', 'mcp__docs__*', 'mcp__fs__read_file'], disallowedTools: [] },
      expected: ['Read', 'mcp__docs__*', 'mcp__fs__read_file'],
    },
    {
      name: 'keeps narrower child MCP patterns when the parent allows all MCP tools',
      parent: { tools: ['Read', 'mcp__*'], disallowedTools: [] },
      child: { tools: ['Read', 'mcp__docs__search_*'], disallowedTools: [] },
      expected: ['Read', 'mcp__docs__search_*'],
    },
    {
      name: 'narrows child MCP patterns within the same server prefix',
      parent: { tools: ['mcp__docs__*'], disallowedTools: [] },
      child: { tools: ['mcp__docs__search_*', 'mcp__wiki__*'], disallowedTools: [] },
      expected: ['mcp__docs__search_*'],
    },
    {
      name: 'returns an empty allowlist when parent and child do not overlap',
      parent: { tools: ['Bash', 'Agent'], disallowedTools: [] },
      child: { tools: ['Read', 'Grep'], disallowedTools: [] },
      expected: [],
    },
  ])('$name', ({ parent, child = coder, expected }) => {
    const effective = intersectToolPolicies(parent, child);
    expect(effective.tools).toEqual(expected);
    const candidates = [
      { name: 'Read', source: 'builtin' as const },
      { name: 'Write', source: 'builtin' as const },
      { name: 'Bash', source: 'builtin' as const },
      { name: 'Grep', source: 'builtin' as const },
      { name: 'mcp__docs__search_pages', source: 'mcp' as const },
      { name: 'mcp__fs__read_file', source: 'mcp' as const },
      { name: 'mcp__wiki__read_page', source: 'mcp' as const },
    ];
    for (const { name, source } of candidates) {
      expect(isToolActive(effective, name, source)).toBe(
        isToolActive(parent, name, source) && isToolActive(child, name, source),
      );
    }
  });
});
