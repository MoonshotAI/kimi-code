import { describe, expect, it } from 'bun:test';

import { COMPACTION_SUMMARY_PREFIX } from '#/agent/contextMemory/compactionHandoff';
import type { ContextMessage } from '#/agent/contextMemory/types';
import {
  boundCompactionSummary,
  COMPACTION_SUMMARY_BUDGET_CAP_TOKENS,
  renderActiveSkillsRecoverySection,
  renderRecentWorkingSetSection,
  resolveCompactionSummaryBudget,
  SNIPPED_TOOL_RESULT_MARKER,
  snipLargeToolResults,
  stripPriorCompactionScaffolding,
} from '#/agent/fullCompaction/compactionUtils';
import { wrapSystemReminder } from '#/features/reminder/systemReminder';
import { createToolMessage } from '#/llm-adapter/contract/message';

function toolMessage(text: string): ContextMessage {
  return createToolMessage('call_1', text);
}

function bigOutput(lines: number, line = 'line of output content'): string {
  return Array.from({ length: lines }, (_, i) => `${line} ${i}`).join('\n');
}

describe('snipLargeToolResults', () => {
  it('leaves small tool results untouched', () => {
    const small = toolMessage('short output');
    const messages = [small];
    const result = snipLargeToolResults(messages);
    expect(result).toEqual(messages);
  });

  it('leaves non-tool messages untouched', () => {
    const user = { role: 'user' as const, content: [{ type: 'text' as const, text: 'hi' }] };
    const result = snipLargeToolResults([user]);
    expect(result).toEqual([user]);
  });

  it('keeps head and tail of a large tool result and marks it', () => {
    const big = toolMessage(bigOutput(200));
    const [result] = snipLargeToolResults([big], { minBytes: 10, headLines: 5, tailLines: 3 });
    const text = result!.content[0] as { type: 'text'; text: string };
    expect(text.text.startsWith(SNIPPED_TOOL_RESULT_MARKER)).toBe(true);
    expect(text.text).toContain('line of output content 0');
    expect(text.text).toContain('line of output content 199');
    expect(text.text).toContain('192 lines omitted');
  });

  it('is idempotent (already-snipped results are not re-snipped)', () => {
    const big = toolMessage(bigOutput(200));
    const [once] = snipLargeToolResults([big], { minBytes: 10, headLines: 5, tailLines: 3 });
    const twice = snipLargeToolResults([once!]);
    expect(twice[0]).toBe(once);
  });

  it('does not touch results that are long but few-line (single huge line)', () => {
    const singleLine = toolMessage('x'.repeat(10_000));
    const result = snipLargeToolResults([singleLine], {
      minBytes: 100,
      headLines: 40,
      tailLines: 40,
    });
    expect(result).toEqual([singleLine]);
    expect((result[0]!.content[0] as { text: string }).text.length).toBe(10_000);
  });

  it('only rewrites the returned copy, never the input messages', () => {
    const big = toolMessage(bigOutput(200));
    const input = [big];
    snipLargeToolResults(input, { minBytes: 10, headLines: 5, tailLines: 3 });
    expect((input[0]!.content[0] as { text: string }).text).toBe(
      (big.content[0] as { text: string }).text,
    );
  });

  it('keeps the non-text parts of a tool result when it snips the text part', () => {
    const message = {
      role: 'tool' as const,
      content: [
        { type: 'image' as const, url: 'file://shot.png' },
        { type: 'text' as const, text: bigOutput(200) },
      ],
    };

    const [result] = snipLargeToolResults([message], { minBytes: 10, headLines: 5, tailLines: 3 });

    expect(result!.content).toHaveLength(2);
    expect(result!.content[0]).toEqual({ type: 'image', url: 'file://shot.png' });
    const text = result!.content[1] as { type: 'text'; text: string };
    expect(text.text.startsWith(SNIPPED_TOOL_RESULT_MARKER)).toBe(true);
    expect(text.text).toContain('192 lines omitted');
  });
});

describe('stripPriorCompactionScaffolding', () => {
  it('strips prefix, live todo, working set, active skills, and context recovery from prior summaries', () => {
    const wrappedSummary =
      wrapSystemReminder(
        [COMPACTION_SUMMARY_PREFIX, '## Current request\nFix compaction IQ.', '', '## TODO List (overall 1/2 · 50%)', '- [in_progress] Patch generator'].join('\n'),
      ) +
      '\n\n' +
      [
        '## Active Skills',
        '- write-tui (C:/skills/write-tui/SKILL.md)',
        '',
        '## Recent Working Set',
        '- src/a.ts (last: Read)',
        '',
        '## Context Recovery',
        'Full pre-compaction history is on disk:',
        '  /tmp/wire.jsonl',
      ].join('\n');
    const summaryMsg: ContextMessage = {
      role: 'user',
      content: [{ type: 'text', text: wrappedSummary }],
      toolCalls: [],
      origin: { kind: 'compaction_summary' },
    };
    const normalUser: ContextMessage = {
      role: 'user',
      content: [{ type: 'text', text: 'Next question' }],
      toolCalls: [],
      origin: { kind: 'user' },
    };

    const result = stripPriorCompactionScaffolding([summaryMsg, normalUser]);
    expect(result[1]).toBe(normalUser);
    const cleaned = (result[0]!.content[0] as { type: 'text'; text: string }).text;
    expect(cleaned).toContain('[Previous compaction summary]');
    expect(cleaned).toContain('Fix compaction IQ.');
    expect(cleaned).not.toContain('Authorization boundary');
    expect(cleaned).not.toContain('## TODO List');
    expect(cleaned).not.toContain('## Active Skills');
    expect(cleaned).not.toContain('## Recent Working Set');
    expect(cleaned).not.toContain('## Context Recovery');
    expect(cleaned).not.toContain('/tmp/wire.jsonl');
  });
});

describe('renderActiveSkillsRecoverySection', () => {
  it('lists dropped model-triggered skills while skipping user-slash skills', () => {
    const history: ContextMessage[] = [
      {
        role: 'user',
        content: [{ type: 'text', text: '/user-skill' }],
        toolCalls: [],
        origin: {
          kind: 'skill_activation',
          activationId: 's1',
          skillName: 'user-skill',
          trigger: 'user-slash',
          skillPath: 'C:/skills/user-skill/SKILL.md',
        },
      },
      {
        role: 'user',
        content: [{ type: 'text', text: 'skill prompt' }],
        toolCalls: [],
        origin: {
          kind: 'skill_activation',
          activationId: 's2',
          skillName: 'write-tui',
          skillArgs: 'compact view',
          trigger: 'model-tool',
          skillPath: 'C:/skills/write-tui/SKILL.md',
        },
      },
    ];
    const rendered = renderActiveSkillsRecoverySection(history);
    expect(rendered).toContain('## Active Skills');
    expect(rendered).toContain('write-tui (C:/skills/write-tui/SKILL.md) — args: compact view');
    expect(rendered).not.toContain('user-skill');
  });

  it('carries model-loaded skills forward from the previous compaction summary', () => {
    const history = [
      priorSummaryMessage([
        '## Active Skills',
        '- write-tui (C:/skills/write-tui/SKILL.md)',
        '- older-skill — args: fix the view',
        '',
        '## Context Recovery',
        'older journal',
      ]),
    ];
    const rendered = renderActiveSkillsRecoverySection(history);
    expect(rendered).toContain('## Active Skills');
    expect(rendered).toContain('- write-tui (C:/skills/write-tui/SKILL.md)');
    expect(rendered).toContain('- older-skill — args: fix the view');
    expect(rendered).not.toContain('older journal');
  });

  it('lists fresh activations before carried skills and does not repeat a reactivated skill', () => {
    const history: ContextMessage[] = [
      priorSummaryMessage(['## Active Skills', '- write-tui (C:/skills/write-tui/SKILL.md)']),
      {
        role: 'user',
        content: [{ type: 'text', text: 'skill prompt' }],
        toolCalls: [],
        origin: {
          kind: 'skill_activation',
          activationId: 's3',
          skillName: 'write-tui',
          trigger: 'model-tool',
          skillPath: 'C:/skills/write-tui/SKILL.md',
        },
      },
      {
        role: 'user',
        content: [{ type: 'text', text: 'skill prompt' }],
        toolCalls: [],
        origin: {
          kind: 'skill_activation',
          activationId: 's4',
          skillName: 'fresh-skill',
          trigger: 'model-tool',
        },
      },
    ];
    const rendered = renderActiveSkillsRecoverySection(history);
    expect(rendered).toContain('- fresh-skill');
    expect(rendered?.match(/\n- write-tui/g)).toHaveLength(1);
  });

  it('drops a carried skill the user reactivated with a slash command', () => {
    const history: ContextMessage[] = [
      priorSummaryMessage(['## Active Skills', '- write-tui (C:/skills/write-tui/SKILL.md)']),
      {
        role: 'user',
        content: [{ type: 'text', text: '/write-tui' }],
        toolCalls: [],
        origin: {
          kind: 'skill_activation',
          activationId: 's5',
          skillName: 'write-tui',
          trigger: 'user-slash',
          skillPath: 'C:/skills/write-tui/SKILL.md',
        },
      },
    ];
    expect(renderActiveSkillsRecoverySection(history)).toBeUndefined();
  });

  it('keeps the six most recent model activations', () => {
    const history: ContextMessage[] = Array.from({ length: 7 }, (_, index) => ({
      role: 'user' as const,
      content: [{ type: 'text' as const, text: 'skill prompt' }],
      toolCalls: [],
      origin: {
        kind: 'skill_activation' as const,
        activationId: `s-${String(index)}`,
        skillName: `skill-${String(index)}`,
        trigger: 'model-tool' as const,
      },
    }));
    const rendered = renderActiveSkillsRecoverySection(history);
    expect(rendered).not.toContain('skill-0');
    expect(rendered).toContain('skill-6');
  });
});

function priorSummaryMessage(sectionLines: readonly string[]): ContextMessage {
  return {
    role: 'user',
    content: [
      {
        type: 'text',
        text: wrapSystemReminder(
          [
            COMPACTION_SUMMARY_PREFIX,
            '## Current request',
            'Fix compaction IQ.',
            '',
            ...sectionLines,
          ].join('\n'),
        ),
      },
    ],
    toolCalls: [],
    origin: { kind: 'compaction_summary' },
  };
}

describe('renderRecentWorkingSetSection', () => {
  it('extracts recently read and modified file paths with line ranges and error status', () => {
    const history: ContextMessage[] = [
      {
        role: 'assistant',
        content: [],
        toolCalls: [
          {
            type: 'function',
            id: 'c1',
            name: 'Read',
            arguments: JSON.stringify({ path: 'src/app.ts', line_offset: 10, n_lines: 40 }),
          },
          {
            type: 'function',
            id: 'c2',
            name: 'Edit',
            arguments: JSON.stringify({ path: 'src/app.ts', old_string: 'a', new_string: 'b' }),
          },
          {
            type: 'function',
            id: 'c3',
            name: 'Read',
            arguments: JSON.stringify({ path: 'src/missing.ts' }),
          },
        ],
      },
      { role: 'tool', toolCallId: 'c1', content: [{ type: 'text', text: 'ok' }], toolCalls: [] },
      { role: 'tool', toolCallId: 'c2', content: [{ type: 'text', text: 'ok' }], toolCalls: [] },
      {
        role: 'tool',
        toolCallId: 'c3',
        isError: true,
        content: [{ type: 'text', text: 'not found' }],
        toolCalls: [],
      },
    ];
    const rendered = renderRecentWorkingSetSection(history);
    expect(rendered).toContain('## Recent Working Set');
    expect(rendered).toContain('- src/missing.ts (last Read failed)');
    expect(rendered).toContain('- src/app.ts (modified; last: Edit)');
  });
});

describe('compaction summary budget guard', () => {
  it('computes bounded summary token budget capped at 25k', () => {
    expect(resolveCompactionSummaryBudget(0)).toBeUndefined();
    expect(resolveCompactionSummaryBudget(4_000)).toBeUndefined();
    expect(resolveCompactionSummaryBudget(100_000)).toBe(12_000);
    expect(resolveCompactionSummaryBudget(256_000)).toBe(COMPACTION_SUMMARY_BUDGET_CAP_TOKENS);
  });

  it('leaves concise summaries untouched and trims oversized summaries preserving head and tail', () => {
    const estimateChars = (text: string): number => text.length;
    const concise = '## Current request\nKeep everything working.\n\n## Next steps\nRun tests.';
    expect(boundCompactionSummary(concise, 500, estimateChars)).toBe(concise);

    const oversized = `HEAD_MARKER ${'a'.repeat(400)} ${'m'.repeat(400)} ${'z'.repeat(400)} TAIL_MARKER`;
    const bounded = boundCompactionSummary(oversized, 300, estimateChars);
    expect(estimateChars(bounded)).toBeLessThanOrEqual(300);
    expect(bounded).toContain('HEAD_MARKER');
    expect(bounded).toContain('TAIL_MARKER');
    expect(bounded).toContain('compaction summary trimmed to budget');
  });

  it('handles tiny token budgets smaller than the elision marker', () => {
    const estimateChars = (text: string): number => text.length;
    const bounded = boundCompactionSummary('abcdefghijklmnopqrstuvwxyz', 10, estimateChars);
    expect(bounded).toBe('abcdefghij');
  });
});
