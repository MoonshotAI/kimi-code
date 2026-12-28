import { join } from 'node:path';

import { AnimationFrameScheduler } from '@moonshot-ai/pi-tui';
import chalk from 'chalk';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { setExperimentalFeatures } from '#/tui/commands/experimental-flags';
import { ThinkingComponent } from '#/tui/components/messages/thinking';
import { ToolCallComponent } from '#/tui/components/messages/tool-call';
import { TranscriptContainer } from '#/tui/components/messages/transcript-container';
import { currentTheme, darkColors, lightColors } from '#/tui/theme';
import { instant, isToolCallId, TurnTimeline } from '#/tui/utils/turn-timeline';

import { openMessage, paintMessage, SURFACES } from './message-surfaces';

let calls = 0;

function call(
  name: string,
  args: Record<string, unknown>,
  output?: string | { readonly error: string },
): ToolCallComponent {
  const id = `call-${String(++calls)}`;
  const failed = typeof output === 'object';
  return new ToolCallComponent(
    { id, name, args },
    output === undefined
      ? undefined
      : { tool_call_id: id, output: failed ? output.error : output, is_error: failed },
    undefined,
    '/work',
  );
}

function thought(text: string): ThinkingComponent {
  const component = new ThinkingComponent(text, true, 'finalized');
  component.finalize({ known: true, ms: 3000 });
  return component;
}

function transcript(children: readonly (ToolCallComponent | ThinkingComponent)[]): TranscriptContainer {
  const frames = new AnimationFrameScheduler();
  const container = new TranscriptContainer(0, 0, {
    requestRender: () => {},
    requestAnimationFrame: (callback) => frames.requestAnimationFrame(callback),
    cancelAnimationFrame: (handle) => {
      frames.cancelAnimationFrame(handle);
    },
  });
  container.setPresentationOptions({ fullscreen: true, toolCallDensity: 'compact', thinking: 'grouped' });
  for (const child of children) container.addChild(child);
  return container;
}

describe.each(SURFACES)('a folded group of steps on the %s screen', (surface) => {
  function mixedSteps(): TranscriptContainer {
    return transcript([
      thought('Which file first?'),
      call('Bash', { command: 'npm test' }, { error: 'Interrupted by user' }),
      call('Bash', { command: 'npm run lint -- --max-warnings 0' }, { error: 'exit 1' }),
      call('Read', { path: '/work/src/a.ts' }, '1\tx'),
      call('TaskList', {}, 'no tasks'),
    ]);
  }

  it('counts what failed and what was interrupted, and says which step it was once opened', () => {
    const container = mixedSteps();
    const lines = openMessage(container, surface);
    const title = 'Thought for 3s, read 1 file, ran 2 commands, used 1 tool · 1 failed · 1 interrupted';
    expect(lines()).toEqual([`  ${title}`]);

    container.toggleToolOutputExpansion();
    expect(lines()).toEqual([
      `● ${title}`,
      '├ Thought for 3s',
      '│   Which file first?',
      '├ Bash npm test · interrupted',
      '│   Interrupted by user',
      '├ Bash npm run lint -- --max-warnings 0 · failed',
      '│   exit 1',
      `├ Read ${join('src', 'a.ts')}`,
      '│     1   x',
      '└ List tasks',
      '    no tasks',
    ]);

    container.toggleToolOutputExpansion();
    expect(lines()).toEqual([`  ${title}`]);
  });

  it('adds the failure to the count as soon as a step of a clean group fails', () => {
    const container = transcript(['a', 'b'].map((file) => call('Read', { path: `/work/${file}.ts` }, '1\tx')));
    const lines = openMessage(container, surface);
    expect(lines()).toEqual(['  Read 2 files']);

    container.addChild(call('Bash', { command: 'npm test' }, { error: 'exit 1' }));
    expect(lines()).toEqual(['  Read 2 files, ran 1 command · 1 failed']);
  });

  it('wraps the opened steps on a narrow screen without losing a word', () => {
    const container = mixedSteps();
    container.toggleToolOutputExpansion();

    expect(openMessage(container, surface, 24)().slice(1)).toEqual([
      '├ Thought for 3s',
      '│   Which file first?',
      '├ Bash npm test ·',
      '│      interrupted',
      '│   Interrupted by',
      '│   user',
      '├ Bash npm run lint --',
      '│      --max-warnings 0',
      '│      · failed',
      '│   exit 1',
      `├ Read ${join('src', 'a.ts')}`,
      '│     1   x',
      '└ List tasks',
      '    no tasks',
    ]);
  });

  it('drops the row of a step that was taken back', () => {
    const steps = ['a', 'b', 'c'].map((file) => call('Read', { path: `/work/${file}.ts` }, '1\tx'));
    const container = transcript(steps);
    container.toggleToolOutputExpansion();
    const lines = openMessage(container, surface);
    expect(lines()[0]).toBe('● Read 3 files');

    container.removeChild(steps[2]!);
    expect(lines()).toEqual(['● Read 2 files', '├ Read a.ts', '│     1   x', '└ Read b.ts', '      1   x']);
  });

  it('shows which command is running once the group of a single running command is opened', () => {
    const step = call('Bash', { command: 'npm test' });
    const container = transcript([step]);
    const timeline = new TurnTimeline(() => instant(performance.now() - 5000));
    timeline.turnStarted();
    const id = step.toolCallView.id;
    if (isToolCallId(id)) timeline.callStarted(id, 'Bash');
    container.setTimeline(timeline);
    const lines = openMessage(container, surface);
    expect(lines()[0]).toBe('  Running 1 command');

    container.toggleToolOutputExpansion();
    expect(lines().slice(0, 2)).toEqual(['● Running 1 command', '  Bash npm test · 5s']);
  });
});

describe.each(SURFACES)('when the theme changes on the %s screen', (surface) => {
  const chalkLevel = chalk.level;

  beforeEach(() => {
    chalk.level = 3;
    setExperimentalFeatures([{ id: 'notify_user', enabled: true }]);
    currentTheme.setPalette(darkColors);
  });

  afterEach(() => {
    chalk.level = chalkLevel;
    setExperimentalFeatures([]);
    currentTheme.setPalette(darkColors);
  });

  const cards: readonly [string, () => ToolCallComponent][] = [
    ['a command', () => call('Bash', { command: 'npm test' }, '\u001B[1mok\u001B[22m\nline 2\nline 3\nline 4')],
    ['a failed command', () => call('Bash', { command: 'npm test' }, { error: 'one\ntwo\nthree\nfour\nfive\nsix' })],
    ['an edit', () => call('Edit', { path: 'a.ts', old_string: 'a\nb', new_string: 'a\nc' }, 'Replaced')],
    ['a new file', () => call('Write', { path: 'a.ts', content: 'const a = 1;\n' }, 'Wrote')],
    ['a search', () => call('Grep', { pattern: 'x' }, 'a.ts\nb.ts\nc.ts\nd.ts')],
    ['a todo list', () => call('TodoList', { todos: [{ title: 'Test', status: 'pending' }] }, 'Current todo list:\n  [pending] Test')],
    ['a failed tool', () => call('mcp__docs__search', {}, { error: 'one\ntwo\nthree\nfour\nfive' })],
    ['an answered question', () => call('AskUserQuestion', {}, JSON.stringify({ answers: { 'Which host?': 'local' } }))],
    ['an update', () => call('NotifyUser', { title: 'Done', message: '## Result\n\n- `a.ts` fixed' }, 'Update shown to the user.')],
    ['an update that was not shown', () => call('NotifyUser', { title: 'Done', message: '## Result' }, 'Not shown')],
  ];

  it.each(cards)('repaints %s in the new colours, folded and opened', (_name, build) => {
    for (const expanded of [false, true]) {
      currentTheme.setPalette(darkColors);
      const shown = build();
      shown.setExpanded(expanded);
      const paint = paintMessage(shown, surface);
      const before = paint();

      currentTheme.setPalette(lightColors);
      shown.invalidate();
      const fresh = build();
      fresh.setExpanded(expanded);
      expect(paint()).toEqual(paintMessage(fresh, surface)());
      expect(paint()).not.toEqual(before);
    }
  });

  it('repaints the opened steps of a group in the new colours', () => {
    const build = (): TranscriptContainer => {
      const container = transcript([
        thought('Which **file** first?'),
        ...cards.filter(([name]) => !/question|update/.test(name)).map(([, card]) => card()),
      ]);
      container.toggleToolOutputExpansion();
      return container;
    };
    const container = build();
    const paint = paintMessage(container, surface);
    const before = paint();

    currentTheme.setPalette(lightColors);
    container.invalidate();
    expect(paint()).toEqual(paintMessage(build(), surface)());
    expect(paint()).not.toEqual(before);
  });
});
