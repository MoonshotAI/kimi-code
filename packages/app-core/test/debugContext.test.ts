import { describe, expect, it } from 'vitest';
import {
  debugContextItemText,
  extractDebugItemMeta,
  mergeDebugContextIntoTurns,
  parseDebugTextSegments,
} from '../src/lib/debugContext';
import type { SessionContextItemDetail, SessionContextItemSummary } from '../src/api/types';
import type { ChatTurn } from '../src/client/types';

describe('parseDebugTextSegments', () => {
  it('splits embedded system-reminder, skill, hook, notification, and system blocks without losing text', () => {
    const raw = [
      'Hello before',
      '<system-reminder>\nPlan mode is active.\n</system-reminder>',
      '<skill-loaded name="write-pr" dir="/repo/.agents/skills/write-pr">\nFollow PR rules.\n</skill-loaded>',
      '<hook_result hook_event="UserPromptSubmit">\nhook output\n</hook_result>',
      '<task-notification id="t1">done</task-notification>',
      '<cron-fire job="daily">tick</cron-fire>',
      'After all envelopes',
    ].join('\n');

    const segments = parseDebugTextSegments(raw);
    expect(segments.map((segment) => segment.kind)).toEqual([
      'plain',
      'system-reminder',
      'plain',
      'skill',
      'plain',
      'hook',
      'plain',
      'notification',
      'plain',
      'system',
      'plain',
    ]);
    expect(segments.map((segment) => (segment.kind === 'plain' ? segment.text : segment.raw)).join('')).toBe(raw);

    const reminder = segments.find((segment) => segment.kind === 'system-reminder');
    expect(reminder && reminder.kind !== 'plain' ? reminder.inner.trim() : '').toBe('Plan mode is active.');

    const skill = segments.find((segment) => segment.kind === 'skill');
    expect(skill && skill.kind !== 'plain' ? skill.attributes : '').toBe(
      'name="write-pr" dir="/repo/.agents/skills/write-pr"',
    );
    expect(skill && skill.kind !== 'plain' ? skill.inner.trim() : '').toBe('Follow PR rules.');
  });

  it('returns a single plain segment when no XML context envelope is present', () => {
    expect(parseDebugTextSegments('plain user prompt')).toEqual([
      { kind: 'plain', text: 'plain user prompt' },
    ]);
  });
});

describe('extractDebugItemMeta', () => {
  it('extracts injection origin and marks reminder items as hidden in chat', () => {
    const item: SessionContextItemSummary = {
      id: 'message-0',
      role: 'reminder',
      name: 'loadable-tools',
      sequence: 1,
      preview: 'Tools available',
      tokens: 42,
      has_media: false,
    };
    const detail: SessionContextItemDetail = {
      ...item,
      parts: [{ kind: 'text', text: '<system-reminder>\nTools available\n</system-reminder>' }],
      raw: {
        role: 'user',
        content: [{ type: 'text', text: '<system-reminder>\nTools available\n</system-reminder>' }],
        origin: { kind: 'injection', variant: 'loadable-tools' },
      },
    };

    const meta = extractDebugItemMeta(item, detail);
    expect(meta.originKind).toBe('injection');
    expect(meta.originLabel).toBe('injection · loadable-tools');
    expect(meta.hiddenInChat).toBe(true);
    expect(meta.embeddedTags).toContain('system-reminder');
  });

  it('reconstructs model-projected tool output for error, note, and durationMs', () => {
    const item: SessionContextItemSummary = {
      id: 'message-3',
      role: 'tool',
      name: 'Bash',
      sequence: 4,
      preview: 'exit 1',
      tokens: 30,
      has_media: false,
    };
    const detail: SessionContextItemDetail = {
      ...item,
      parts: [{ kind: 'text', text: 'command failed' }],
      raw: {
        role: 'tool',
        toolCallId: 'call_99',
        content: [{ type: 'text', text: 'command failed' }],
        attributes: {
          isError: true,
          durationMs: 2500,
          note: '<system-reminder>Output truncated to 2000 lines.</system-reminder>',
        },
      },
    };

    const meta = extractDebugItemMeta(item, detail);
    expect(meta.toolCallId).toBe('call_99');
    expect(meta.toolIsError).toBe(true);
    expect(meta.toolDurationMs).toBe(2500);
    expect(meta.toolNote).toContain('Output truncated');
    expect(meta.projectedToolOutput).toBe(
      'Wall time: 2.500 seconds\n<system>ERROR: Tool execution failed.</system>\n\ncommand failed\n\n<system-reminder>Output truncated to 2000 lines.</system-reminder>',
    );
    expect(debugContextItemText(item, detail)).toContain('Output truncated');
  });
});

describe('mergeDebugContextIntoTurns', () => {
  it('merges prelude, leading system-reminders, bundled user skills/hooks, mid-turn schemas, hidden thinking, and tool notes inline', () => {
    const turns: ChatTurn[] = [
      {
        id: 'u-old',
        role: 'user',
        no: 1,
        text: 'Old turn before compaction',
      },
      {
        id: 'c-1',
        role: 'compaction',
        no: 1,
        text: 'Summary only',
        compaction: { trigger: 'auto', tokensBefore: 50000, tokensAfter: 2000 },
      },
      {
        id: 'u-1',
        role: 'user',
        no: 2,
        text: 'Fix the PR',
        promptIds: ['p_active_1'],
      },
      {
        id: 'a-1',
        role: 'assistant',
        no: 3,
        text: 'All set.',
        blocks: [
          {
            kind: 'tool',
            tool: {
              id: 'call_select',
              name: 'select_tools',
              arg: '{"names":["mcp__demo__ping"]}',
              status: 'ok',
              output: ['Loaded mcp__demo__ping'],
            },
          },
          {
            kind: 'tool',
            tool: {
              id: 'call_bash',
              name: 'Bash',
              arg: '{"command":"pnpm test"}',
              status: 'ok',
              output: ['PASS'],
            },
          },
          {
            kind: 'text',
            text: 'All set.',
            final: true,
          },
        ],
      },
    ];

    const tools: SessionContextItemSummary[] = [
      {
        id: 'tool-0',
        role: 'definition',
        name: 'Bash',
        preview: 'Execute shell command',
        tokens: 400,
        has_media: false,
      },
    ];

    const items: SessionContextItemSummary[] = [
      {
        id: 'system',
        role: 'system',
        preview: 'You are Kimi Code.',
        tokens: 1200,
        has_media: false,
      },
      {
        id: 'message-0',
        role: 'reminder',
        name: 'loadable-tools',
        sequence: 1,
        preview: 'Deferred tools available',
        tokens: 180,
        has_media: false,
      },
      {
        id: 'message-1',
        role: 'compaction',
        sequence: 2,
        preview: 'The conversation so far has been compacted...',
        tokens: 2000,
        has_media: false,
      },
      {
        id: 'message-2',
        role: 'reminder',
        name: 'permission_mode',
        sequence: 3,
        preview: 'Auto mode active',
        tokens: 90,
        has_media: false,
      },
      {
        id: 'message-3',
        role: 'user',
        sequence: 4,
        preview: 'Fix the PR',
        tokens: 600,
        has_media: false,
      },
      {
        id: 'message-4-part-0',
        role: 'assistant',
        segment: 'thinking',
        sequence: 5,
        preview: 'secret plan',
        tokens: 45,
        has_media: false,
      },
      {
        id: 'message-4-call-0',
        role: 'assistant',
        segment: 'tool_call',
        name: 'select_tools',
        sequence: 5,
        preview: '{"names":["mcp__demo__ping"]}',
        tokens: 20,
        has_media: false,
      },
      {
        id: 'message-5',
        role: 'tool',
        name: 'select_tools',
        sequence: 6,
        preview: 'Loaded mcp__demo__ping',
        tokens: 15,
        has_media: false,
      },
      {
        id: 'message-6',
        role: 'definition',
        name: 'mcp__demo__ping',
        sequence: 7,
        preview: 'Ping demo server',
        tokens: 310,
        has_media: false,
      },
      {
        id: 'message-7-call-0',
        role: 'assistant',
        segment: 'tool_call',
        name: 'Bash',
        sequence: 8,
        preview: '{"command":"pnpm test"}',
        tokens: 20,
        has_media: false,
      },
      {
        id: 'message-8',
        role: 'tool',
        name: 'Bash',
        sequence: 9,
        preview: 'PASS',
        tokens: 85,
        has_media: false,
      },
      {
        id: 'message-9-part-0',
        role: 'assistant',
        segment: 'reply',
        sequence: 10,
        preview: 'All set.',
        tokens: 10,
        has_media: false,
      },
    ];

    const details = new Map<string, SessionContextItemDetail>([
      [
        'system',
        {
          ...items[0]!,
          parts: [
            { kind: 'text', name: 'Identity', text: 'You are Kimi Code.', tokens: 500 },
            { kind: 'text', name: 'Environment', text: 'macOS arm64', tokens: 700 },
          ],
          raw: '# Identity\nYou are Kimi Code.\n# Environment\nmacOS arm64',
        },
      ],
      [
        'message-0',
        {
          ...items[1]!,
          parts: [{ kind: 'text', text: '<system-reminder>Deferred tools available: mcp__demo__ping</system-reminder>' }],
          raw: {
            role: 'user',
            attributes: { origin: { kind: 'injection', variant: 'loadable-tools' } },
          },
        },
      ],
      [
        'message-1',
        {
          ...items[2]!,
          parts: [
            {
              kind: 'text',
              text: 'The conversation so far has been compacted.\n\nSummary only\n\n<system-reminder>Resume seamlessly.</system-reminder>',
            },
          ],
          raw: {
            role: 'user',
            attributes: { origin: { kind: 'compaction_summary' } },
          },
        },
      ],
      [
        'message-2',
        {
          ...items[3]!,
          parts: [{ kind: 'text', text: '<system-reminder>Auto permission mode is active.</system-reminder>' }],
          raw: {
            role: 'user',
            attributes: { origin: { kind: 'injection', variant: 'permission_mode' } },
          },
        },
      ],
      [
        'message-3',
        {
          ...items[4]!,
          parts: [
            {
              kind: 'text',
              text: [
                'Attached file "spec.pdf" (application/pdf, 1200 bytes): /tmp/spec.pdf — open it with the Read tool',
                '<image path="/tmp/diagram.png">',
                'Fix the PR',
                '<skill-loaded name="write-pr" dir="/repo/.agents/skills/write-pr">PR checklist body</skill-loaded>',
                '<hook_result hook_event="UserPromptSubmit">branch=feat/debug</hook_result>',
              ].join('\n'),
            },
          ],
          raw: {
            role: 'user',
            attributes: { promptId: 'p_active_1', origin: { kind: 'user' } },
          },
        },
      ],
      [
        'message-4-part-0',
        {
          ...items[5]!,
          parts: [{ kind: 'think', text: 'secret plan' }],
          raw: { type: 'think', think: 'secret plan', hidden: true },
        },
      ],
      [
        'message-4-call-0',
        {
          ...items[6]!,
          parts: [{ kind: 'function', name: 'select_tools', data: { names: ['mcp__demo__ping'] } }],
          raw: { type: 'function', id: 'call_select', name: 'select_tools', arguments: '{"names":["mcp__demo__ping"]}' },
        },
      ],
      [
        'message-5',
        {
          ...items[7]!,
          parts: [{ kind: 'text', text: 'Loaded mcp__demo__ping' }],
          raw: { role: 'tool', toolCallId: 'call_select', content: [] },
        },
      ],
      [
        'message-6',
        {
          ...items[8]!,
          parts: [{ kind: 'definition', name: 'mcp__demo__ping', data: { name: 'mcp__demo__ping', parameters: {} } }],
          raw: {
            role: 'user',
            attributes: { origin: { kind: 'injection', variant: 'dynamic-tool-schema' } },
          },
        },
      ],
      [
        'message-7-call-0',
        {
          ...items[9]!,
          parts: [{ kind: 'function', name: 'Bash', data: { command: 'pnpm test' } }],
          raw: { type: 'function', id: 'call_bash', name: 'Bash', arguments: '{"command":"pnpm test"}' },
        },
      ],
      [
        'message-8',
        {
          ...items[10]!,
          parts: [{ kind: 'text', text: 'PASS' }],
          raw: {
            role: 'tool',
            toolCallId: 'call_bash',
            attributes: {
              durationMs: 1200,
              note: '<system-reminder>Background task t_1 finished.</system-reminder>',
            },
          },
        },
      ],
      [
        'message-9-part-0',
        {
          ...items[11]!,
          parts: [{ kind: 'text', text: 'All set.' }],
          raw: { type: 'text', text: 'All set.' },
        },
      ],
    ]);

    const merged = mergeDebugContextIntoTurns({
      turns,
      summary: {
        session_id: 's1',
        agent_id: 'main',
        captured_at: 1000,
        model: 'kimi-k2',
        tokens: { used: 4575, max: 128000 },
        groups: [],
      },
      tools,
      items,
      details,
    });

    expect(merged.prelude?.systemPrompt?.sectionCount).toBe(2);
    expect(merged.prelude?.tools?.count).toBe(1);

    expect(merged.turns[0]?.debugCompactedOut).toBe(true);
    expect(merged.turns[1]?.debugLeadingCues?.map((cue) => cue.badge)).toEqual(['loadable-tools']);
    expect(merged.turns[1]?.debugUserCues?.[0]?.kind).toBe('compaction-prompt');
    expect(merged.turns[1]?.debugUserCues?.[0]?.content).toContain('Resume seamlessly.');

    expect(merged.turns[2]?.text).toBe('Fix the PR');
    expect(merged.turns[2]?.debugLeadingCues?.map((cue) => cue.badge)).toEqual(['permission_mode']);
    expect(merged.turns[2]?.debugUserCues?.map((cue) => cue.kind)).toEqual([
      'skill',
      'hook',
      'attachment-context',
    ]);

    const assistantBlocks = merged.turns[3]?.blocks ?? [];
    expect(assistantBlocks.map((blk) => blk.kind)).toEqual([
      'thinking',
      'tool',
      'context',
      'tool',
      'text',
    ]);
    expect(assistantBlocks[0]?.kind === 'thinking' && assistantBlocks[0].hidden).toBe(true);
    expect(assistantBlocks[2]?.kind === 'context' && assistantBlocks[2].cue.kind).toBe(
      'dynamic-tool-schema',
    );
    const bashBlock = assistantBlocks[3];
    expect(bashBlock?.kind === 'tool' && bashBlock.tool.debugCues?.[0]?.kind).toBe(
      'system-reminder',
    );
    expect(bashBlock?.kind === 'tool' && bashBlock.tool.debugCues?.[0]?.content).toContain(
      'Background task t_1 finished.',
    );
  });

  it('keeps a reminder injected between rounds as leading context of the next prompt', () => {
    const turns: ChatTurn[] = [
      { id: 'u-1', role: 'user', no: 1, text: 'First question', promptIds: ['p_1'] },
      {
        id: 'a-1',
        role: 'assistant',
        no: 2,
        text: 'First answer',
        blocks: [{ kind: 'text', text: 'First answer', final: true }],
      },
      { id: 'u-2', role: 'user', no: 3, text: 'Second question', promptIds: ['p_2'] },
      {
        id: 'a-2',
        role: 'assistant',
        no: 4,
        text: 'Second answer',
        blocks: [{ kind: 'text', text: 'Second answer', final: true }],
      },
    ];
    const items: SessionContextItemSummary[] = [
      { id: 'message-0', role: 'user', sequence: 1, preview: 'First question', tokens: 10, has_media: false },
      {
        id: 'message-1-part-0',
        role: 'assistant',
        segment: 'reply',
        sequence: 2,
        preview: 'First answer',
        tokens: 10,
        has_media: false,
      },
      {
        id: 'message-2',
        role: 'reminder',
        name: 'permission_mode',
        sequence: 3,
        preview: 'Plan mode is active.',
        tokens: 10,
        has_media: false,
      },
      { id: 'message-3', role: 'user', sequence: 4, preview: 'Second question', tokens: 10, has_media: false },
      {
        id: 'message-4-part-0',
        role: 'assistant',
        segment: 'reply',
        sequence: 5,
        preview: 'Second answer',
        tokens: 10,
        has_media: false,
      },
    ];
    const details = new Map<string, SessionContextItemDetail>([
      [
        'message-0',
        {
          ...items[0]!,
          parts: [{ kind: 'text', text: 'First question' }],
          raw: { role: 'user', attributes: { promptId: 'p_1', origin: { kind: 'user' } } },
        },
      ],
      [
        'message-1-part-0',
        { ...items[1]!, parts: [{ kind: 'text', text: 'First answer' }], raw: { type: 'text', text: 'First answer' } },
      ],
      [
        'message-2',
        {
          ...items[2]!,
          parts: [{ kind: 'text', text: '<system-reminder>Plan mode is active.</system-reminder>' }],
          raw: { role: 'user', attributes: { origin: { kind: 'injection', variant: 'permission_mode' } } },
        },
      ],
      [
        'message-3',
        {
          ...items[3]!,
          parts: [{ kind: 'text', text: 'Second question' }],
          raw: { role: 'user', attributes: { promptId: 'p_2', origin: { kind: 'user' } } },
        },
      ],
      [
        'message-4-part-0',
        { ...items[4]!, parts: [{ kind: 'text', text: 'Second answer' }], raw: { type: 'text', text: 'Second answer' } },
      ],
    ]);

    const merged = mergeDebugContextIntoTurns({ turns, summary: null, tools: [], items, details });

    expect(merged.turns[1]?.blocks?.map((blk) => blk.kind)).toEqual(['text']);
    expect(merged.turns[2]?.debugLeadingCues?.map((cue) => cue.badge)).toEqual(['permission_mode']);
    expect(merged.turns[3]?.blocks?.map((blk) => blk.kind)).toEqual(['text']);
  });

  it('leaves context from unloaded history out of the latest turns when older pages are not loaded', () => {
    const turns: ChatTurn[] = [
      { id: 'u-2', role: 'user', no: 3, text: 'Second question', promptIds: ['p_2'] },
      {
        id: 'a-2',
        role: 'assistant',
        no: 4,
        text: 'Second answer',
        blocks: [{ kind: 'text', text: 'Second answer', final: true }],
      },
    ];
    const items: SessionContextItemSummary[] = [
      { id: 'message-0', role: 'user', sequence: 1, preview: 'First question', tokens: 10, has_media: false },
      {
        id: 'message-1-part-0',
        role: 'assistant',
        segment: 'thinking',
        sequence: 2,
        preview: 'old plan',
        tokens: 10,
        has_media: false,
      },
      {
        id: 'message-1-part-1',
        role: 'assistant',
        segment: 'reply',
        sequence: 2,
        preview: 'First answer',
        tokens: 10,
        has_media: false,
      },
      {
        id: 'message-2',
        role: 'reminder',
        name: 'permission_mode',
        sequence: 3,
        preview: 'Plan mode is active.',
        tokens: 10,
        has_media: false,
      },
      { id: 'message-3', role: 'user', sequence: 4, preview: 'Second question', tokens: 10, has_media: false },
      {
        id: 'message-4-part-0',
        role: 'assistant',
        segment: 'reply',
        sequence: 5,
        preview: 'Second answer',
        tokens: 10,
        has_media: false,
      },
    ];
    const details = new Map<string, SessionContextItemDetail>([
      [
        'message-0',
        {
          ...items[0]!,
          parts: [
            {
              kind: 'text',
              text: 'First question\n<skill-loaded name="old-skill" dir="/repo/.agents/skills/old-skill">Old body</skill-loaded>',
            },
          ],
          raw: { role: 'user', attributes: { promptId: 'p_1', origin: { kind: 'user' } } },
        },
      ],
      [
        'message-1-part-0',
        { ...items[1]!, parts: [{ kind: 'think', text: 'old plan' }], raw: { type: 'think', think: 'old plan', hidden: true } },
      ],
      [
        'message-1-part-1',
        { ...items[2]!, parts: [{ kind: 'text', text: 'First answer' }], raw: { type: 'text', text: 'First answer' } },
      ],
      [
        'message-2',
        {
          ...items[3]!,
          parts: [{ kind: 'text', text: '<system-reminder>Plan mode is active.</system-reminder>' }],
          raw: { role: 'user', attributes: { origin: { kind: 'injection', variant: 'permission_mode' } } },
        },
      ],
      [
        'message-3',
        {
          ...items[4]!,
          parts: [{ kind: 'text', text: 'Second question' }],
          raw: { role: 'user', attributes: { promptId: 'p_2', origin: { kind: 'user' } } },
        },
      ],
      [
        'message-4-part-0',
        { ...items[5]!, parts: [{ kind: 'text', text: 'Second answer' }], raw: { type: 'text', text: 'Second answer' } },
      ],
    ]);

    const merged = mergeDebugContextIntoTurns({
      turns,
      summary: null,
      tools: [],
      items,
      details,
      historyTruncated: true,
    });

    expect(merged.turns[0]?.debugLeadingCues?.map((cue) => cue.badge)).toEqual(['permission_mode']);
    expect(merged.turns[0]?.debugUserCues).toBeUndefined();
    expect(merged.turns[1]?.blocks?.map((blk) => blk.kind)).toEqual(['text']);
  });
});
