import type { TUI } from '@moonshot-ai/pi-tui';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { setExperimentalFeatures } from '#/tui/commands/experimental-flags';
import { extractPartialStringField, ToolCallComponent } from '#/tui/components/messages/tool-call';
import { setLocale } from '#/tui/i18n';
import type { ToolCallBlockData } from '#/tui/types';

import { openMessage as open, SURFACES } from './message-surfaces';

function card(
  call: Partial<ToolCallBlockData> & { readonly name: string },
  result?: string | { readonly error: string },
): ToolCallComponent {
  const toolCall = { id: 'call-1', args: {}, ...call };
  if (result === undefined) return new ToolCallComponent(toolCall, undefined, undefined, '/work');
  const failed = typeof result !== 'string';
  return new ToolCallComponent(
    toolCall,
    { tool_call_id: 'call-1', output: failed ? result.error : result, is_error: failed },
    undefined,
    '/work',
  );
}

function subagent(args: Record<string, unknown> = { description: 'check the parser' }): ToolCallComponent {
  const component = card({ name: 'Agent', args });
  component.onSubagentSpawned({ agentId: 'agent-1', agentName: 'explore', runInBackground: false });
  component.onSubagentStarted({ agentId: 'agent-1', agentName: 'explore', runInBackground: false });
  return component;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
});

afterEach(() => {
  vi.useRealTimers();
  setExperimentalFeatures([]);
  setLocale('en');
});

describe('arguments that are still being written', () => {
  it('reads as the beginning of the final text wherever the stream stops', () => {
    const content = 'tab\there "quoted" C:\\temp\\new\r\nform\ffeed back\bspace 中文 \u001B[0m';
    const escaped = `{"path":"a.txt","content":${JSON.stringify(content)
      .replaceAll('中文', '\\u4e2d\\u6587')
      .replace('tab', 'https:\\/\\/tab')}}`;
    const final = content.replace('tab', 'https://tab');

    expect(JSON.parse(escaped)).toEqual({ path: 'a.txt', content: final });
    expect(extractPartialStringField(escaped, 'content')).toBe(final);
    const seen = new Set<string>();
    for (let end = escaped.indexOf('https'); end < escaped.length; end += 1) {
      const partial = extractPartialStringField(escaped.slice(0, end), 'content') ?? 'missing';
      expect(final.startsWith(partial), JSON.stringify(partial)).toBe(true);
      seen.add(partial);
    }
    expect(seen.size).toBe(final.length + 1);
  });
});

describe.each(SURFACES)('tool call card on the %s screen', (surface) => {
  it('shows every line of a command that is still being written once the card is expanded', () => {
    const component = card({ name: 'Bash', streamingArguments: '{"command":"npm run build\\nnpm te' });
    const lines = open(component, surface);

    expect(lines()).toEqual(['● Running a command']);
    component.setExpanded(true);
    expect(lines()).toEqual(['● Running a command', '  $ npm run build', '    npm te']);

    component.updateToolCall({ id: 'call-1', name: 'Bash', args: {}, streamingArguments: '{"command":"' });
    expect(lines()).toEqual(['● Running a command']);
  });

  it('tells how much of an edit has been written and for how long', () => {
    const head = '{"path":"src/app.ts","old_string":"';
    const component = card({
      name: 'Edit',
      streamingArguments: head.padEnd(5120, 'x'),
      streamingStartedAtMs: Date.now() - 75_000,
    });

    expect(open(component, surface)()).toContain('  Preparing changes for src/app.ts... 5.0 KB · 1m 15s elapsed');
  });

  it('can fold an opened command again when its last line is wider than the screen', () => {
    const output = `built in ${'several long steps and '.repeat(3)}done`;
    for (const [width, folds] of [
      [40, true],
      [120, false],
    ] as const) {
      const component = card({ name: 'Bash', args: { command: 'make' } }, output);
      component.setLayoutWidth(width);
      const lines = open(component, surface, width);
      lines();
      expect(component.hasHiddenContent(), String(width)).toBe(folds);
      component.setExpanded(true);
      expect(lines().join(' ').replaceAll(/\s+/g, ' ')).toContain(output);
      expect(component.hasHiddenContent(), String(width)).toBe(folds);
    }
  });

  it('names a file search by its pattern, its folder and whether ignored files are searched', () => {
    const args = { pattern: '**/*.ts', path: '/work/src' };

    expect(open(card({ name: 'Glob', args }), surface)()).toEqual(['● Using Glob (**/*.ts · src)']);
    expect(open(card({ name: 'Glob', args: { ...args, include_ignored: true } }), surface)()).toEqual([
      '● Using Glob (**/*.ts · src · include ignored)',
    ]);
  });

  it('says that a question was dismissed instead of printing the raw result', () => {
    const note = 'User dismissed the question without answering.';
    const lines = open(card({ name: 'AskUserQuestion' }, JSON.stringify({ answers: {}, note })), surface)();

    expect(lines.slice(1)).toEqual([`  ${note}`]);
  });

  it('keeps the suggestion the user gave when sending a plan back', () => {
    const lines = open(
      card(
        { name: 'ExitPlanMode', args: { plan: '# Rework' } },
        'User rejected the plan. Feedback:\n\nrethink step 2\nand drop step 3',
      ),
      surface,
    )();

    expect(lines.join('\n')).toContain('plan · Rejected');
    expect(lines.slice(-3)).toEqual(['  ↪ Suggestion', '    rethink step 2', '    and drop step 3']);
  });

  it('counts how the agents of a swarm ended', () => {
    const outcomes = ['completed', 'completed', 'failed', 'aborted'];
    const output = [
      '<agent_swarm_result>',
      '<summary>completed: 2, failed: 1, aborted: 1</summary>',
      ...outcomes.map((outcome, index) => `<subagent index="${String(index + 1)}" outcome="${outcome}">body</subagent>`),
      '</agent_swarm_result>',
    ].join('\n');

    expect(open(card({ name: 'AgentSwarm' }, output), surface)().at(-1)).toBe(
      '  Agent swarm: ✓ 2 completed · ✗ 1 failed · ⊘ 1 aborted',
    );
  });

  it('keeps the latest progress lines of a running tool and drops them once it ends', () => {
    const component = card({ name: 'mcp__docs__index', args: {} });
    const lines = open(component, surface);
    component.appendProgress('Indexing the docs');
    expect(lines()).toEqual(['● Using index · MCP/docs', '  Indexing the docs']);

    for (let page = 1; page <= 30; page += 1) component.appendProgress(`page ${String(page)}`);
    expect(lines().slice(1)).toEqual(Array.from({ length: 24 }, (_, index) => `  page ${String(index + 7)}`));

    component.setResult({ tool_call_id: 'call-1', output: 'indexed 30 pages', is_error: false }, { known: false });
    expect(lines()).toEqual(['● Used index · MCP/docs', '  indexed 30 pages']);
  });

  it('shows what a background worker does below the call that started it', () => {
    const component = card({ name: 'TowerSpawn', args: { mission_id: 'parser' } });
    const lines = open(component, surface);
    component.setSubagentMeta('agent-0123456789', 'tower-worker');
    expect(lines()).toEqual(['● Using TowerSpawn (parser)', '  ↳ subagent tower-worker (agent-0123…)']);

    for (const file of ['a', 'b', 'c', 'd', 'e', 'f']) {
      component.appendSubToolCall({ id: file, name: 'Read', args: { path: `/work/${file}.ts` } });
      component.finishSubToolCall({ tool_call_id: file, output: 'text', is_error: file === 'f' });
    }
    component.appendSubToolCall({ id: 'run', name: 'Bash', args: { command: 'npm test' } });
    component.appendSubToolCall({ id: 'wait', name: 'WaitFor', args: {} });
    component.appendSubagentText('first note\nThe parser drops\nthe last token.\nFixing it now.');

    expect(lines().slice(1)).toEqual([
      '  ↳ subagent tower-worker (agent-0123…) · ↻ running',
      '    2 more tool calls …',
      '    • Used Read (c.ts)',
      '    • Used Read (d.ts)',
      '    • Used Read (e.ts)',
      '    ✗ Used Read (f.ts)',
      '    … Using Bash (npm test)',
      '    … Using WaitFor',
      '    The parser drops',
      '    the last token.',
      '    Fixing it now.',
    ]);

    component.markBackgrounded();
    expect(lines()[1]).toBe('  ↳ subagent tower-worker (agent-0123…) · ◐ backgrounded');
  });
});

describe.each(SURFACES)('sub agent card on the %s screen', (surface) => {
  it('reads the arguments of a tool while the sub agent is still writing them', () => {
    const component = subagent();
    const lines = open(component, surface);
    const stream = (id: string, name: string, parts: readonly string[]): string | undefined => {
      for (const argumentsPart of parts) component.appendSubToolCallDelta({ id, name, argumentsPart });
      return lines()[1];
    };

    expect(stream('a', 'Bash', ['{"comm', 'and":"npm te'])).toBe('  · 1 tool · Using Bash');
    expect(stream('a', 'Bash', ['st -- \\"a b\\"","time'])).toBe('  · 1 tool · Using Bash (npm test -- "a b")');
    expect(stream('b', 'Bash', ['{"command":"npm ci\\nnpm test","'])).toBe('  · 2 tools · Using Bash (npm ci…)');
    expect(stream('c', 'Grep', ['{"pattern":"C:\\\\\\\\temp\\/x","'])).toBe('  · 3 tools · Using Grep (C:\\\\temp/x)');
    expect(stream('d', 'WebSearch', ['{"query":"a\\tb","'])).toBe('  · 4 tools · Using WebSearch (a   b)');
    expect(stream('e', 'Read', ['{"path":"/work/a.ts"}'])).toBe('  · 5 tools · Using Read (a.ts)');
  });

  it('keeps the file name of a long path and the start of a long command', () => {
    const component = subagent();
    const lines = open(component, surface);

    component.appendSubToolCall({ id: 'a', name: 'Edit', args: { path: `/elsewhere/${'deep/'.repeat(20)}parser.ts` } });
    const path = `/elsewhere/${'deep/'.repeat(20)}parser.ts`.slice(-59);
    expect(lines()[1]).toBe(`  · 1 tool · Using Edit (…${path})`);

    component.appendSubToolCall({ id: 'b', name: 'Bash', args: { command: `npm test ${'x'.repeat(80)}` } });
    expect(lines()[1]).toBe(`  · 2 tools · Using Bash (npm test ${'x'.repeat(50)}…)`);
  });

  it('marks the last tool as passed or failed once it has ended', () => {
    const component = subagent();
    const lines = open(component, surface);

    component.appendSubToolCall({ id: 'a', name: 'Bash', args: { command: 'npm test' } });
    component.finishSubToolCall({ tool_call_id: 'a', output: '3 passed' });
    expect(lines()[1]).toBe('  · 1 tool · Used Bash (npm test) ✓');

    component.appendSubToolCall({ id: 'b', name: 'Read', args: { path: 'gone.ts' } });
    component.finishSubToolCall({ tool_call_id: 'b', output: 'no such file', is_error: true });
    expect(lines()[1]).toBe('  · 2 tools · Used Read (gone.ts) ✗');
  });

  it('adds the tools, the time and the tokens of the sub agent to its header', () => {
    const component = subagent();
    const lines = open(component, surface);
    const usage = { inputOther: 1024, inputCacheRead: 512, inputCacheCreation: 256, output: 256 };

    component.updateSubagentMetrics({ usage });
    expect(lines()[0]).toMatch(/Explore Agent Running \(check the parser\) · 0 tools · 0s · 2k tok$/);
    component.updateSubagentMetrics({ contextTokens: 5120 });
    expect(lines()[0]).toMatch(/ · 0s · 5k tok$/);

    vi.setSystemTime(Date.now() + 125_000);
    component.onSubagentCompleted({ contextTokens: 12_800, usage, resultSummary: 'All good.' });
    vi.setSystemTime(Date.now() + 60_000);
    expect(lines()[0]).toBe('● Explore Agent Completed (check the parser) · 0 tools · 2m 5s · 12.5k tok');
    expect(lines()).toContain('  │ All good.');
  });

  it('names the sub agent in the language in use', () => {
    setLocale('zh');
    const lines = open(subagent(), surface);
    expect(lines()[0]).toContain('Explore 智能体 运行中（check the parser）');
  });

  it('goes on showing the thinking when the answer has only blank lines so far', () => {
    const component = subagent();
    const lines = open(component, surface);

    component.appendSubagentText('Which file first?', 'thinking');
    component.appendSubagentText('\n\n', 'text');
    expect(lines().join('\n')).toContain('│ Which file first?');

    component.appendSubagentText('The parser.', 'text');
    expect(lines().join('\n')).toContain('│ The parser.');
    expect(lines().join('\n')).not.toContain('Which file first?');
  });

  it('leaves no placeholder behind when the sub agent ends without a word', () => {
    const component = subagent();
    const lines = open(component, surface);
    expect(lines().join('\n')).toContain('│ …');

    component.onSubagentCompleted({ resultSummary: '' });
    expect(lines()[0]).toContain('Explore Agent Completed');
    expect(lines().join('\n')).not.toContain('…');
  });

  it('says a background sub agent is starting until its first output arrives', () => {
    const component = card({ name: 'Agent', args: { description: 'audit', run_in_background: true } });
    const lines = open(component, surface);

    component.setSubagentMeta('agent-1', 'explore');
    component.updateSubagentMetrics({ modelDisplay: 'Kimi K2.5' });
    expect(lines()[0]).toMatch(/Explore Agent Starting \(audit\) · Kimi K2\.5 · 0 tools$/);

    component.appendSubToolCallDelta({ id: 'a', name: 'Read', argumentsPart: '{' });
    expect(lines()[0]).toMatch(/Explore Agent Running \(audit\) · Kimi K2\.5 · 1 tool$/);
  });
});

describe('what a group of sub agents says about one of them', () => {
  it('counts every finished tool and names the last thing the sub agent did', () => {
    const component = subagent();
    const activity = (): string | undefined => component.getSubagentSnapshot().latestActivity;
    expect(activity()).toBeUndefined();

    component.appendSubagentText('\n  \n');
    expect(activity()).toBeUndefined();
    component.appendSubagentText('Reading the parser.  \n\n');
    expect(activity()).toBe('Reading the parser.');

    for (const file of ['a', 'b', 'c', 'd', 'e', 'f']) {
      component.appendSubToolCall({ id: file, name: 'Read', args: { path: `/work/${file}.ts` } });
      component.finishSubToolCall({ tool_call_id: file, output: 'text' });
    }
    expect(activity()).toBe('Used Read (f.ts)');
    expect(component.getSubagentSnapshot().toolCount).toBe(6);

    component.appendSubToolCall({ id: 'g', name: 'TaskList', args: {} });
    expect(activity()).toBe('Using TaskList');
  });
});

describe('update card on the fullscreen screen', () => {
  const fullscreenUi = { mode: 'fullscreen', requestRender: () => {} } as unknown as TUI;

  it('opens into the whole title and the message with its Markdown laid out', () => {
    setExperimentalFeatures([{ id: 'notify_user', enabled: true }]);
    const title = `Root cause ${'of the lost session '.repeat(6)}found`;
    const message = '## Next steps\n\n- write the cookie back\n- add a test\n\n```ts\nrefresh();\n```';
    const component = new ToolCallComponent(
      { id: 'call-1', name: 'NotifyUser', args: { title, message } },
      { tool_call_id: 'call-1', output: 'Update shown to the user.', is_error: false },
      fullscreenUi,
    );
    const lines = open(component, 'fullscreen');
    expect(lines()).toHaveLength(1);
    expect(lines()[0]).toMatch(/^● Root cause of the lost session .*…$/);

    component.setExpanded(true);
    const body = lines();
    const start = body.indexOf('  Next steps');
    expect(body.slice(0, start).map((line) => line.replace('●', '').trim()).join(' ')).toBe(title);
    expect(body.slice(start)).toEqual([
      '  Next steps',
      '  • write the cookie back',
      '  • add a test',
      expect.stringContaining('ts'),
      expect.stringContaining('refresh();'),
      expect.any(String),
    ]);

    component.setExpanded(false);
    expect(lines()).toHaveLength(1);
  });
});
