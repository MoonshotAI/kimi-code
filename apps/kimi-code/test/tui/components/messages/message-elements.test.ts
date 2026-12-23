import {
  getOsc8LinkAtColumn,
  resetCapabilitiesCache,
  setCapabilities,
  Text,
  truncateToWidth,
  TuiDomScreen,
  visibleWidth,
  VStack,
  type TerminalColorMode,
} from '@moonshot-ai/pi-tui';
import { DOM_ELEMENT, type DomComponent, renderElementToAnsiLines } from '@moonshot-ai/pi-tui/dom';
import { VirtualTerminal, type VirtualTerminalCell } from '@moonshot-ai/pi-tui/testing';
import chalk from 'chalk';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Markdown } from '#/tui/components/markdown/markdown';
import { AssistantMessageComponent } from '#/tui/components/messages/assistant-message';
import { renderHeaderContent } from '#/tui/components/messages/truncated-header-line';
import {
  ThinkingComponent,
  type FinishedThinkingForm,
  type ThinkingRenderMode,
} from '#/tui/components/messages/thinking';
import { ToolCallComponent } from '#/tui/components/messages/tool-call';
import { TranscriptContainer } from '#/tui/components/messages/transcript-container';
import { TranscriptGroupComponent } from '#/tui/components/messages/transcript-group';
import { UserMessageComponent } from '#/tui/components/messages/user-message';
import { MESSAGE_INDENT } from '#/tui/constant/rendering';
import { STATUS_BULLET, USER_MESSAGE_BULLET } from '#/tui/constant/symbols';
import { currentTheme, darkColors, lightColors } from '#/tui/theme';
import { documentTheme } from '#/tui/theme/dom-color';
import { createMarkdownTheme } from '#/tui/theme/pi-tui-theme';
import { createMarkdownOptions, setMarkdownAltScreenActive } from '#/tui/utils/markdown-options';

vi.mock('@moonshot-ai/pi-tui/dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@moonshot-ai/pi-tui/dom')>();
  return { ...actual, renderElementToAnsiLines: vi.fn(actual.renderElementToAnsiLines) };
});

interface Cell {
  readonly char: string;
  readonly fg: string;
  readonly bg: string;
  readonly attrs: number;
  readonly link: string;
}

const ATTRIBUTES = [
  'bold',
  'dim',
  'italic',
  'underline',
  'blink',
  'inverse',
  'invisible',
  'strikethrough',
] as const;
const ITALIC = attribute('italic');
const VISIBLE_ON_BLANK = attribute('underline') | attribute('strikethrough') | attribute('inverse');
const BLANK: Cell = { char: ' ', fg: '', bg: '', attrs: 0, link: '' };
const WIDTHS = [80, 40, 24, 120];
const LEVELS = [3, 2, 1] as const;

interface UserCase {
  readonly text: string;
  readonly bullet?: string;
  readonly skills?: readonly string[];
  readonly steer?: boolean;
}

const USER_CASES: Record<string, UserCase> = {
  plain: { text: 'hello' },
  prose: {
    text: 'Please inspect this implementation carefully and report the relevant behavior, with concrete evidence for every claim you make about it.',
  },
  wide: { text: '请帮我检查这个实现，并且给出具体的证据。fix the 👨‍👩‍👧‍👦 family and 🇯🇵 flags too' },
  lines: { text: '\n\nfirst line\n\n\tindented with a tab\r\nlast line' },
  blank: { text: '   ' },
  skills: {
    text: 'please /skill:review this and /skill:security too /unknown https://example.com/a',
    skills: ['review', 'security'],
  },
  'leading skill': { text: '/skill:review src/app.ts and more words to wrap', skills: ['review'] },
  steer: { text: 'steer /skill:review with a message long enough to wrap', skills: ['review'], steer: true },
  shell: { text: '$ ls -la /tmp && echo done with a long enough command to wrap', bullet: '' },
  url: { text: 'see https://example.com/a/very/long/path/that/keeps/going/and/going/forever/and/ever/end' },
};

interface AssistantCase {
  readonly text: string;
  readonly transient?: boolean;
  readonly showBullet?: boolean;
}

const ASSISTANT_CASES: Record<string, AssistantCase> = {
  mixed: {
    text: '# Report\n\nSummary with **bold**, *italic*, ~~struck~~ and `code`.\n\n- first finding\n- second finding\n  - detail\n\n1. one\n2. two\n\n- [x] done\n- [ ] open\n\n> note with **bold**\n\n```js\nconst x = 1;\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n---\n\nTail paragraph with 中文 and 👨‍👩‍👧‍👦.',
  },
  links: {
    text: 'See [the docs](https://example.com/a/long/path?query=1) and <https://example.com/bare>.\n\nAlso [a link whose text is long enough to wrap across rows](https://example.com/wrap).',
  },
  'nested quote': { text: '> outer\n>\n> > inner quote with text that wraps at narrow widths\n>\n> after' },
  'wide table': {
    text: '| column one | column two | column three |\n|---|---|---|\n| a value that is fairly long | another long value here | 中文内容 |',
  },
  streaming: { text: 'Partial reply with [an unfinished\n\n```js\nconst x = 1;\n``', transient: true },
  continued: { text: 'continued **reply** without a bullet that wraps at narrow widths', showBullet: false },
  comment: { text: '<!-- nothing else -->' },
};

const MERMAID_CASE: AssistantCase = {
  text: 'Intro.\n\n```mermaid\nflowchart LR\n  A-->B\n  B-->C\n```\n\nOutro.',
};

interface ThinkingCase {
  readonly text: string;
  readonly showMarker?: boolean;
  readonly mode?: ThinkingRenderMode;
  readonly expanded?: boolean;
  readonly finishedForm?: FinishedThinkingForm;
}

const THINKING_CASES: Record<string, ThinkingCase> = {
  short: { text: 'working it out' },
  expanded: {
    text: 'First step inspects the layout invariants carefully so soft wraps rejoin cleanly.\n\nSecond step checks multi-line thoughts across narrow and wide viewports.\nThird step verifies markers stay out of the clipboard.\nFourth step confirms completion.',
    expanded: true,
  },
  wide: {
    text: '先核对思考块在窄屏和宽屏下的折行表现，再检查 👨‍👩‍👧‍👦 家庭 emoji 与 🇯🇵 旗帜字符。',
    expanded: true,
  },
  lines: {
    text: '\n\nfirst thought line\n\n\tindented with a tab\r\nfourth line\nfifth line',
    expanded: true,
  },
  unmarked: {
    text: 'continued reasoning block without a leading bullet that still wraps cleanly across columns',
    showMarker: false,
    expanded: true,
  },
  opened: {
    text: 'expanded outside its group with trailing blank lines removed\nsecond reasoning line\n\n',
    finishedForm: {
      kind: 'opened',
      title: 'Thought for 5s, with a long summary header that truncates cleanly',
    },
  },
  'live short': {
    text: 'streaming reasoning',
    mode: 'live',
  },
  'live expanded': {
    text: 'streaming line one that wraps at narrow terminal widths\nstreaming line two\nstreaming line three\nstreaming line four\n\n',
    mode: 'live',
    expanded: true,
  },
};

function attribute(name: (typeof ATTRIBUTES)[number]): number {
  return 1 << ATTRIBUTES.indexOf(name);
}

function cellOf(cell: VirtualTerminalCell, link: string): Cell {
  return {
    char: cell.chars,
    fg: cell.fgMode === 0 ? '' : `${cell.fgMode}:${cell.fg}`,
    bg: cell.bgMode === 0 ? '' : `${cell.bgMode}:${cell.bg}`,
    attrs: ATTRIBUTES.reduce((attrs, name, index) => (cell[name] ? attrs | (1 << index) : attrs), 0),
    link,
  };
}

function linksOf(line: string, width: number): string[] {
  if (!line.includes('\u001B]8;')) return [];
  return Array.from({ length: width }, (_, x) => getOsc8LinkAtColumn(line, x) ?? '');
}

function rowsOf(terminal: VirtualTerminal, links: readonly (readonly string[])[]): Cell[][] {
  return Array.from({ length: terminal.rows }, (_, y) =>
    Array.from({ length: terminal.columns }, (_, x) =>
      cellOf(terminal.getCell(x, y), links[y]?.[x] ?? ''),
    ),
  );
}

async function paintLines(lines: readonly string[], width: number): Promise<Cell[][]> {
  const terminal = new VirtualTerminal(width, Math.max(1, lines.length), { matchVisibleWidth: true });
  terminal.write(lines.map((line, y) => `\u001B[${y + 1};1H\u001B[0m${line}`).join(''));
  await terminal.flush();
  return rowsOf(terminal, lines.map((line) => linksOf(line, width)));
}

const CHALK_COLOR_MODES: Readonly<Record<0 | 1 | 2 | 3, TerminalColorMode>> = {
  0: 'none',
  1: '16color',
  2: '256color',
  3: 'truecolor',
};

async function paintElements(message: DomComponent, width: number, height: number): Promise<Cell[][]> {
  const terminal = new VirtualTerminal(width, height, { matchVisibleWidth: true });
  const screen = new TuiDomScreen(terminal, { colorMode: CHALK_COLOR_MODES[chalk.level] });
  screen.document.theme = documentTheme(currentTheme.palette);
  screen.setLayoutRoot(new VStack([{ component: message, basis: 'auto' }]));
  screen.start();
  screen.renderNow();
  await terminal.flush();
  expect(message[DOM_ELEMENT]().isConnected).toBe(true);
  const rows = rowsOf(terminal, []);
  screen.stop();
  return rows;
}

function withoutLinks(rows: readonly (readonly Cell[])[]): Cell[][] {
  return rows.map((row) => row.map((cell) => ({ ...cell, link: '' })));
}

function cellDifference(expected: Cell, actual: Cell): 'none' | 'italic nested border' | 'different' {
  if (expected.char === actual.char && expected.fg === actual.fg && expected.bg === actual.bg) {
    if (expected.attrs === actual.attrs && expected.link === actual.link) return 'none';
    if (expected.char === '│' && expected.link === actual.link && expected.attrs === (actual.attrs | ITALIC)) {
      return 'italic nested border';
    }
  }
  if (expected.char !== ' ' || actual.char !== ' ' || expected.bg !== actual.bg) return 'different';
  if (expected.link !== '' || actual.link !== '') return 'different';
  return ((expected.attrs | actual.attrs) & VISIBLE_ON_BLANK) === 0 ? 'none' : 'different';
}

function isBlankRow(row: readonly Cell[]): boolean {
  return row.every((cell) => cellDifference(BLANK, cell) === 'none');
}

function departures(expected: readonly Cell[][], actual: readonly Cell[][]): string[] {
  const found = new Set<string>();
  let next = 0;
  for (const row of expected) {
    const differences = new Set(row.map((cell, x) => (actual[next] ? cellDifference(cell, actual[next]![x]!) : 'different')));
    if (differences.has('different')) {
      if (!isBlankRow(row)) return ['different'];
      found.add('extra empty row');
      continue;
    }
    if (differences.has('italic nested border')) found.add('italic nested border');
    next++;
  }
  if (actual.slice(next).some((row) => !isBlankRow(row))) return ['different'];
  return [...found];
}

function userMessage(c: UserCase): UserMessageComponent {
  return new UserMessageComponent(c.text, undefined, c.bullet, c.skills, c.steer === true);
}

function assistantMessage(c: AssistantCase): AssistantMessageComponent {
  const message = new AssistantMessageComponent(c.showBullet ?? true);
  message.updateContent(c.text, { transient: c.transient === true });
  return message;
}

function thinkingMessage(testCase: ThinkingCase): ThinkingComponent {
  const message = new ThinkingComponent(
    testCase.text,
    testCase.showMarker ?? true,
    testCase.mode ?? 'finalized',
  );
  if (testCase.expanded === true) message.setExpanded(true);
  if (testCase.finishedForm !== undefined) message.setFinishedForm(testCase.finishedForm);
  return message;
}

function expandedThoughtGroups(width: number): Record<string, TranscriptGroupComponent> {
  const noopUi = {
    requestRender: () => {},
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
  };

  const singleContainer = new TranscriptContainer(0, 0, noopUi);
  singleContainer.setPresentationOptions({
    fullscreen: true,
    toolCallDensity: 'compact',
    thinking: 'grouped',
  });
  const singleContentWidth = Math.max(1, width - 2);
  const singleFullRow = `${'x'.repeat(singleContentWidth)} ${'y'.repeat(singleContentWidth + 5)} tail`;
  const singleThought = new ThinkingComponent(
    `Single grouped thought with enough prose to wrap across rows and中文 emoji 👨‍👩‍👧‍👦.\n${singleFullRow}`,
    true,
    'finalized',
  );
  singleThought.finalize({ known: true, ms: 3_000 });
  singleContainer.addChild(singleThought);
  singleContainer.toggleToolOutputExpansion();
  singleContainer.render(width);
  const singleGroup = singleContainer.getRenderedLayout()?.children[0]?.component;

  const multiContainer = new TranscriptContainer(0, 0, noopUi);
  multiContainer.setPresentationOptions({
    fullscreen: true,
    toolCallDensity: 'compact',
    thinking: 'grouped',
  });
  const multiContentWidth = Math.max(1, Math.max(1, width - 2) - 2);
  const multiFullRow = `${'x'.repeat(multiContentWidth)} ${'y'.repeat(multiContentWidth + 5)} tail`;
  const firstThought = new ThinkingComponent(
    `Middle-branch grouped thought drawn beside a solid vertical guide bar that wraps cleanly.\n${multiFullRow}`,
    true,
    'finalized',
  );
  firstThought.finalize({ known: true, ms: 4_000 });
  const readTool = new ToolCallComponent(
    { id: 'call-1', name: 'Read', args: { path: '/work/example.ts' } },
    { tool_call_id: 'call-1', output: 'const x = 1;', is_error: false },
    undefined,
    '/work',
  );
  const lastThought = new ThinkingComponent(
    'Last-branch grouped thought indented by four spaces without a vertical bar.',
    true,
    'finalized',
  );
  lastThought.finalize({ known: true, ms: 2_000 });
  multiContainer.addChild(firstThought);
  multiContainer.addChild(readTool);
  multiContainer.addChild(lastThought);
  multiContainer.toggleToolOutputExpansion();
  readTool.setExpanded(false);
  multiContainer.render(width);
  const multiGroup = multiContainer.getRenderedLayout()?.children[0]?.component;

  if (!(singleGroup instanceof TranscriptGroupComponent) || !(multiGroup instanceof TranscriptGroupComponent)) {
    throw new Error('expected TranscriptGroupComponent');
  }
  return {
    'single thought group': singleGroup,
    'multi member thought group': multiGroup,
  };
}

function stringThinkingLines(testCase: ThinkingCase, width: number): string[] {
  const showMarker = testCase.showMarker ?? true;
  const mode = testCase.mode ?? 'finalized';
  const finishedForm = testCase.finishedForm ?? { kind: 'standalone' as const };
  const contentWidth = Math.max(1, width - MESSAGE_INDENT.length);
  const rawLines =
    testCase.text.length > 0
      ? new Text(currentTheme.italicFg('textDim', testCase.text), 0, 0).render(contentWidth)
      : [''];
  const withoutTrailing = (): readonly string[] => {
    let end = rawLines.length;
    while (end > 0 && (rawLines[end - 1] ?? '').replaceAll(/\u001B\[[0-9;]*m/g, '').trim() === '') {
      end--;
    }
    return rawLines.slice(0, end);
  };
  if (mode === 'live') {
    const title = currentTheme.fg('textDim', STATUS_BULLET) + currentTheme.fg('textDim', 'Thinking');
    return [
      '',
      truncateToWidth(title, width, '…'),
      ...withoutTrailing().map((line) => truncateToWidth(MESSAGE_INDENT + line, width, '…')),
    ];
  }
  if (finishedForm.kind === 'opened') {
    const header = renderHeaderContent(
      {
        head: '  ',
        flex: {
          text: finishedForm.title,
          style: (text) => currentTheme.fg('textDim', text),
          keep: 'head',
        },
        tail: '',
      },
      width,
    );
    return [
      '',
      header,
      ...withoutTrailing().map((line) => truncateToWidth(MESSAGE_INDENT + line, width, '…')),
    ];
  }
  return [
    '',
    ...rawLines.map((line, index) => {
      const prefix = index === 0 && showMarker ? currentTheme.fg('textDim', STATUS_BULLET) : MESSAGE_INDENT;
      return truncateToWidth(prefix + line, width, '…');
    }),
  ];
}

function stringUserLines(c: UserCase, width: number): string[] {
  const marker = c.bullet ?? USER_MESSAGE_BULLET;
  const prefix = marker.length > 0 ? currentTheme.boldFg('roleUser', marker) : '';
  const prefixWidth = visibleWidth(prefix);
  const colored = userMessage(c).colorText(c.text);
  const rows = new Text(colored, 0, 0).render(Math.max(1, width - prefixWidth));
  return [
    '',
    ...rows.map((row, index) => {
      const line = (index === 0 ? prefix : ' '.repeat(prefixWidth)) + row;
      return truncateToWidth(c.steer === true ? currentTheme.fade(line) : line, width, '…');
    }),
  ];
}

function stringAssistantLines(c: AssistantCase, width: number): string[] {
  const showBullet = c.showBullet ?? true;
  const markdown = new Markdown(c.text.trim(), 0, 0, createMarkdownTheme({ transient: c.transient === true }), undefined, {
    ...createMarkdownOptions(),
    copySource: true,
  });
  const rows = markdown.render(Math.max(1, width - 2));
  return [
    '',
    ...rows.map((row, index) => {
      const prefix = index === 0 && showBullet ? currentTheme.fg('text', STATUS_BULLET) : MESSAGE_INDENT;
      return truncateToWidth(prefix + row, width, '…');
    }),
  ];
}

async function eachSetting(
  run: (setting: string, width: number) => Promise<void>,
  hyperlinkSettings: readonly boolean[],
): Promise<void> {
  const previousLevel = chalk.level;
  try {
    for (const level of LEVELS) {
      chalk.level = level;
      for (const hyperlinks of hyperlinkSettings) {
        setCapabilities({ images: null, trueColor: level === 3, hyperlinks });
        for (const width of WIDTHS) {
          await run(`@ ${width} level ${level}${hyperlinks ? '' : ' without links'}`, width);
        }
      }
    }
  } finally {
    chalk.level = previousLevel;
    resetCapabilitiesCache();
  }
}

function fullRowThenLongWord(width: number): string {
  const content = width - visibleWidth(USER_MESSAGE_BULLET);
  return `${'x'.repeat(content)} ${'y'.repeat(content + 5)} tail`;
}

afterEach(() => {
  setMarkdownAltScreenActive(false);
  currentTheme.setPalette(darkColors);
});

describe('messages as elements', () => {
  it('render the rows their element trees paint', async () => {
    const found: string[] = [];
    const check = async (name: string, message: DomComponent, width: number): Promise<void> => {
      const expected = withoutLinks(await paintLines(message.render(width), width));
      const actual = await paintElements(message, width, expected.length + 4);
      for (const departure of departures(expected, actual)) {
        found.push(`${name}: ${departure}`);
      }
    };
    await eachSetting(
      async (setting, width) => {
        for (const [name, c] of Object.entries(USER_CASES)) {
          await check(`user ${name} ${setting}`, userMessage(c), width);
        }
      },
      [true],
    );
    await eachSetting(
      async (setting, width) => {
        for (const [name, c] of Object.entries(ASSISTANT_CASES)) {
          await check(`assistant ${name} ${setting}`, assistantMessage(c), width);
        }
      },
      [true, false],
    );
    await eachSetting(
      async (setting, width) => {
        for (const [name, testCase] of Object.entries(THINKING_CASES)) {
          await check(`thinking ${name} ${setting}`, thinkingMessage(testCase), width);
        }
        for (const [name, group] of Object.entries(expandedThoughtGroups(width))) {
          await check(`group ${name} ${setting}`, group, width);
        }
      },
      [true],
    );
    expect(found).toEqual([]);
  });

  it('paint the cells the string renderer painted, apart from the known departures', async () => {
    setMarkdownAltScreenActive(true);
    const found: string[] = [];
    const known: string[] = [];
    await eachSetting(
      async (setting, width) => {
        const cases = { ...USER_CASES, 'full row': { text: fullRowThenLongWord(width) } };
        for (const [name, c] of Object.entries(cases)) {
          const expected = await paintLines(stringUserLines(c, width), width);
          const actual = await paintLines(userMessage(c).render(width), width);
          for (const departure of departures(expected, actual)) {
            found.push(`user ${name} ${setting}: ${departure}`);
          }
        }
        known.push(`user full row ${setting}: extra empty row`);

        const thinkingCases: Record<string, ThinkingCase> = {
          ...THINKING_CASES,
          'full row': { text: fullRowThenLongWord(width), expanded: true },
        };
        for (const [name, testCase] of Object.entries(thinkingCases)) {
          const expected = await paintLines(stringThinkingLines(testCase, width), width);
          const actual = await paintLines(thinkingMessage(testCase).render(width), width);
          for (const departure of departures(expected, actual)) {
            found.push(`thinking ${name} ${setting}: ${departure}`);
          }
        }
        known.push(`thinking full row ${setting}: extra empty row`);
      },
      [true],
    );
    await eachSetting(
      async (setting, width) => {
        for (const [name, c] of Object.entries({ ...ASSISTANT_CASES, mermaid: MERMAID_CASE })) {
          const expected = await paintLines(stringAssistantLines(c, width), width);
          const actual = await paintLines(assistantMessage(c).render(width), width);
          for (const departure of departures(expected, actual)) {
            found.push(`assistant ${name} ${setting}: ${departure}`);
          }
        }
        known.push(`assistant nested quote ${setting}: italic nested border`);
      },
      [true, false],
    );
    expect(found.toSorted()).toEqual(known.toSorted());
  });

  it('take the colors of a new theme once invalidated', async () => {
    const user = userMessage(USER_CASES['steer']!);
    const assistant = assistantMessage(ASSISTANT_CASES['mixed']!);
    const thinking = thinkingMessage(THINKING_CASES['expanded']!);
    const found: string[] = [];
    await eachSetting(
      async (setting, width) => {
        currentTheme.setPalette(darkColors);
        user.invalidate();
        assistant.invalidate();
        thinking.invalidate();
        user.render(width);
        assistant.render(width);
        thinking.render(width);
        currentTheme.setPalette(lightColors);
        user.invalidate();
        assistant.invalidate();
        thinking.invalidate();
        const pairs = [
          ['user', user.render(width), userMessage(USER_CASES['steer']!).render(width)],
          ['assistant', assistant.render(width), assistantMessage(ASSISTANT_CASES['mixed']!).render(width)],
          ['thinking', thinking.render(width), thinkingMessage(THINKING_CASES['expanded']!).render(width)],
        ] as const;
        for (const [name, switched, fresh] of pairs) {
          const expected = await paintLines(fresh, width);
          const actual = await paintLines(switched, width);
          for (const departure of departures(expected, actual)) {
            found.push(`${name} ${setting}: ${departure}`);
          }
        }
      },
      [true],
    );
    expect(found).toEqual([]);
  });

  it('render a user message again only after it changes', () => {
    const bridge = vi.mocked(renderElementToAnsiLines);
    const message = new UserMessageComponent('hello there, a message long enough to wrap');
    bridge.mockClear();

    const lines = message.render(30);
    expect(message.render(30)).toBe(lines);
    expect(bridge).toHaveBeenCalledTimes(1);
    message.render(20);
    expect(bridge).toHaveBeenCalledTimes(2);
    message.invalidate();
    message.render(20);
    message.render(20);
    expect(bridge).toHaveBeenCalledTimes(3);
    message.setSteerPending(true);
    message.render(20);
    message.render(20);
    expect(bridge).toHaveBeenCalledTimes(4);
  });

  it('render an assistant message again only after it changes', () => {
    const bridge = vi.mocked(renderElementToAnsiLines);
    const message = new AssistantMessageComponent();
    message.updateContent('first');
    bridge.mockClear();

    const lines = message.render(30);
    expect(message.render(30)).toBe(lines);
    expect(bridge).toHaveBeenCalledTimes(1);
    message.updateContent('first');
    message.render(30);
    expect(bridge).toHaveBeenCalledTimes(1);
    message.updateContent('first and second', { transient: true });
    message.render(30);
    message.render(30);
    expect(bridge).toHaveBeenCalledTimes(2);
    message.setShowBullet(false);
    message.render(30);
    expect(bridge).toHaveBeenCalledTimes(3);
    message.invalidate();
    message.render(30);
    message.render(30);
    expect(bridge).toHaveBeenCalledTimes(4);
  });

  it('render a thinking block again only after it changes', () => {
    const bridge = vi.mocked(renderElementToAnsiLines);
    const thinking = new ThinkingComponent('first step', true, 'live');
    thinking.setExpanded(true);
    bridge.mockClear();

    const lines = thinking.render(30);
    expect(thinking.render(30)).toBe(lines);
    expect(bridge).toHaveBeenCalledTimes(1);
    thinking.setText('first step');
    thinking.render(30);
    expect(bridge).toHaveBeenCalledTimes(1);
    thinking.setText('first step and second step');
    thinking.render(30);
    thinking.render(30);
    expect(bridge).toHaveBeenCalledTimes(2);
    thinking.finalize({ known: true, ms: 2_000 });
    thinking.render(30);
    thinking.render(30);
    expect(bridge).toHaveBeenCalledTimes(3);
    thinking.invalidate();
    thinking.render(30);
    thinking.render(30);
    expect(bridge).toHaveBeenCalledTimes(4);
  });
});
