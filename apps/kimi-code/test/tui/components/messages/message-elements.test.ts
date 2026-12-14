import { resetCapabilitiesCache, setCapabilities, Text, truncateToWidth, visibleWidth } from '@moonshot-ai/pi-tui';
import { type Box, DOM_ELEMENT, renderElementToAnsiLines } from '@moonshot-ai/pi-tui/dom';
import chalk from 'chalk';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { UserMessageComponent } from '#/tui/components/messages/user-message';
import { USER_MESSAGE_BULLET } from '#/tui/constant/symbols';
import { currentTheme, darkColors, lightColors } from '#/tui/theme';

import { parseAnsiLine } from '../../../../../../packages/pi-tui/src/dom/ansi-line';
import { CellAttr, CellBuffer } from '../../../../../../packages/pi-tui/src/dom/cell-buffer';
import { paintDocument, TuiDocument } from '../../../../../../packages/pi-tui/src/dom/document';
import { layoutDocument } from '../../../../../../packages/pi-tui/src/dom/layout';

vi.mock('@moonshot-ai/pi-tui/dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@moonshot-ai/pi-tui/dom')>();
  return { ...actual, renderElementToAnsiLines: vi.fn(actual.renderElementToAnsiLines) };
});

interface Cell {
  readonly char: string;
  readonly fg: number;
  readonly bg: number;
  readonly attrs: number;
  readonly link: string;
}

const BLANK: Cell = { char: ' ', fg: 0, bg: 0, attrs: 0, link: '' };
const VISIBLE_ON_BLANK = CellAttr.Underline | CellAttr.Strikethrough | CellAttr.Inverse;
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

function rowsOf(buffer: CellBuffer): Cell[][] {
  return Array.from({ length: buffer.height }, (_, y) =>
    Array.from({ length: buffer.width }, (_, x) => {
      const index = y * buffer.width + x;
      return {
        char: buffer.chars[index]!,
        fg: buffer.fg[index]!,
        bg: buffer.bg[index]!,
        attrs: buffer.attrs[index]!,
        link: buffer.links[index]!,
      };
    }),
  );
}

function paintLines(lines: readonly string[], width: number): Cell[][] {
  const buffer = new CellBuffer(width, Math.max(1, lines.length));
  lines.forEach((line, y) => buffer.writeLine(parseAnsiLine(line), 0, y, 0, width));
  return rowsOf(buffer);
}

function paintElement(element: Box, width: number, height: number): Cell[][] {
  const document = new TuiDocument({ requestRender: () => {} });
  document.root.append(element);
  layoutDocument(document, width, height);
  const buffer = new CellBuffer(width, height);
  paintDocument(document, buffer);
  element.remove();
  return rowsOf(buffer);
}

function cellDifference(expected: Cell, actual: Cell): 'none' | 'italic nested border' | 'different' {
  if (expected.char === actual.char && expected.fg === actual.fg && expected.bg === actual.bg) {
    if (expected.attrs === actual.attrs && expected.link === actual.link) return 'none';
    if (expected.char === '│' && expected.link === actual.link && expected.attrs === (actual.attrs | CellAttr.Italic)) {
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

function eachSetting(run: (setting: string, width: number) => void): void {
  const previousLevel = chalk.level;
  try {
    for (const level of LEVELS) {
      chalk.level = level;
      setCapabilities({ images: null, trueColor: level === 3, hyperlinks: true });
      for (const width of WIDTHS) {
        run(`@ ${width} level ${level}`, width);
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
  currentTheme.setPalette(darkColors);
});

describe('messages as elements', () => {
  it('render the rows their element trees paint', () => {
    const found: string[] = [];
    const check = (name: string, element: Box, lines: readonly string[], width: number): void => {
      const expected = paintLines(lines, width);
      for (const departure of departures(expected, paintElement(element, width, expected.length + 4))) {
        found.push(`${name}: ${departure}`);
      }
    };
    eachSetting((setting, width) => {
      for (const [name, c] of Object.entries(USER_CASES)) {
        const message = userMessage(c);
        check(`user ${name} ${setting}`, message[DOM_ELEMENT](), message.render(width), width);
      }
    });
    expect(found).toEqual([]);
  });

  it('paint the cells the string renderer painted, apart from the known departures', () => {
    const found: string[] = [];
    const known: string[] = [];
    eachSetting((setting, width) => {
      const cases = { ...USER_CASES, 'full row': { text: fullRowThenLongWord(width) } };
      for (const [name, c] of Object.entries(cases)) {
        const expected = paintLines(stringUserLines(c, width), width);
        for (const departure of departures(expected, paintLines(userMessage(c).render(width), width))) {
          found.push(`user ${name} ${setting}: ${departure}`);
        }
      }
      known.push(`user full row ${setting}: extra empty row`);
    });
    expect(found.toSorted()).toEqual(known.toSorted());
  });

  it('take the colors of a new theme once invalidated', () => {
    const user = userMessage(USER_CASES['steer']!);
    const found: string[] = [];
    eachSetting((setting, width) => {
      currentTheme.setPalette(darkColors);
      user.invalidate();
      user.render(width);
      currentTheme.setPalette(lightColors);
      user.invalidate();
      const fresh = userMessage(USER_CASES['steer']!).render(width);
      for (const departure of departures(paintLines(fresh, width), paintLines(user.render(width), width))) {
        found.push(`user ${setting}: ${departure}`);
      }
    });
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
});
