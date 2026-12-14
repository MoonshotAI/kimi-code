import {
  getOsc8LinkAtColumn,
  resetCapabilitiesCache,
  setCapabilities,
  Text,
  truncateToWidth,
  TuiDomScreen,
  visibleWidth,
  VStack,
} from '@moonshot-ai/pi-tui';
import { DOM_ELEMENT, type DomComponent, renderElementToAnsiLines } from '@moonshot-ai/pi-tui/dom';
import { VirtualTerminal, type VirtualTerminalCell } from '@moonshot-ai/pi-tui/testing';
import chalk from 'chalk';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Markdown } from '#/tui/components/markdown/markdown';
import { AssistantMessageComponent } from '#/tui/components/messages/assistant-message';
import { UserMessageComponent } from '#/tui/components/messages/user-message';
import { MESSAGE_INDENT } from '#/tui/constant/rendering';
import { STATUS_BULLET, USER_MESSAGE_BULLET } from '#/tui/constant/symbols';
import { currentTheme, darkColors, lightColors } from '#/tui/theme';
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

async function paintElements(message: DomComponent, width: number, height: number): Promise<Cell[][]> {
  const terminal = new VirtualTerminal(width, height, { matchVisibleWidth: true });
  const screen = new TuiDomScreen(terminal);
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
    const found: string[] = [];
    await eachSetting(
      async (setting, width) => {
        currentTheme.setPalette(darkColors);
        user.invalidate();
        assistant.invalidate();
        user.render(width);
        assistant.render(width);
        currentTheme.setPalette(lightColors);
        user.invalidate();
        assistant.invalidate();
        const pairs = [
          ['user', user.render(width), userMessage(USER_CASES['steer']!).render(width)],
          ['assistant', assistant.render(width), assistantMessage(ASSISTANT_CASES['mixed']!).render(width)],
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
});
