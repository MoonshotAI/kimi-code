import {
  type Component,
  getCellDimensions,
  resetCapabilitiesCache,
  setCapabilities,
  setCellDimensions,
  TuiDomScreen,
  visibleWidth,
  VStack,
} from '@moonshot-ai/pi-tui';
import { VirtualTerminal } from '@moonshot-ai/pi-tui/testing';
import chalk from 'chalk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { UserSelectGutter } from '#/tui/components/chrome/gutter-container';
import {
  UserMessageComponent,
  userMessageLineHeights,
} from '#/tui/components/messages/user-message';
import { currentTheme, darkColors, lightColors } from '#/tui/theme';
import { documentTheme } from '#/tui/theme/dom-color';
import { formatPlaceholder, type ImageAttachment } from '#/tui/utils/image-attachment-store';

import { kittyPlacements, pngHeader } from '../../../helpers/kitty-images';
import { screenTextStyle, textStyle } from '../../../helpers/terminal-cells';

function stripAnsi(text: string): string {
  return text.replaceAll(/\u001B\[[0-9;]*m/g, '').replaceAll(/\u001B\]133;[ABC]\u0007/g, '');
}

describe('UserMessageComponent', () => {
  afterEach(() => {
    resetCapabilitiesCache();
  });

  it('renders video placeholders as plain text, not inline image escapes', () => {
    setCapabilities({ images: null, trueColor: true, hyperlinks: true });

    const component = new UserMessageComponent('please inspect [video #1 sample.mov]', []);

    const out = stripAnsi(component.render(80).join('\n'));

    expect(out).toContain('[video #1 sample.mov]');
    expect(out).not.toContain('\u001B_G');
    expect(out).not.toContain('\u001B]1337;File=');
  });

  it('keeps user lines within very narrow widths', () => {
    setCapabilities({ images: null, trueColor: true, hyperlinks: true });

    const component = new UserMessageComponent('please inspect the attached output', []);

    for (const width of [1, 2, 4, 10, 39]) {
      for (const line of component.render(width)) {
        expect(visibleWidth(line)).toBeLessThanOrEqual(width);
      }
    }
  });

  it('does not truncate inline image escape sequences', () => {
    setCapabilities({ images: 'kitty', trueColor: true, hyperlinks: true });

    const pngSignature = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const ihdrLength = new Uint8Array([0x00, 0x00, 0x00, 0x0d]);
    const ihdrType = new Uint8Array([0x49, 0x48, 0x44, 0x52]);
    const widthBytes = new Uint8Array([
      (2000 >> 24) & 0xff,
      (2000 >> 16) & 0xff,
      (2000 >> 8) & 0xff,
      2000 & 0xff,
    ]);
    const heightBytes = new Uint8Array([
      (1302 >> 24) & 0xff,
      (1302 >> 16) & 0xff,
      (1302 >> 8) & 0xff,
      1302 & 0xff,
    ]);
    const rest = new Uint8Array([0x08, 0x02, 0x00, 0x00, 0x00]);
    const bytes = new Uint8Array([
      ...pngSignature,
      ...ihdrLength,
      ...ihdrType,
      ...widthBytes,
      ...heightBytes,
      ...rest,
    ]);

    const attachment: ImageAttachment = {
      id: 1,
      kind: 'image',
      bytes,
      mime: 'image/png',
      width: 2000,
      height: 1302,
      placeholder: '[image #1 (2000×1302)]',
    };

    const component = new UserMessageComponent('', [attachment]);
    const lines = component.render(80);

    const imageLine = lines.find((l) => l.includes('\u001B_G'));
    expect(imageLine).toBeDefined();
    expect(imageLine).not.toContain('\u001B[0m');
    expect(imageLine).not.toContain('…');
    expect(imageLine).toContain('\u001B\\');
  });

  it('omits the sparkles bullet when an empty bullet is provided', () => {
    setCapabilities({ images: null, trueColor: true, hyperlinks: true });

    const withBullet = stripAnsi(new UserMessageComponent('hello', []).render(80).join('\n'));
    expect(withBullet).toContain('❯');
    expect(withBullet).toContain('hello');

    const lines = new UserMessageComponent('$ ls', [], '').render(80).map(stripAnsi);
    const contentLine = lines.find((l) => l.includes('$ ls'));
    expect(contentLine).toBeDefined();
    expect(stripAnsi(lines.join('\n'))).not.toContain('❯');
    expect(contentLine?.startsWith('$ ls')).toBe(true);
  });

  it('marks the rendered zone with OSC 133 markers, once across cache hits', () => {
    setCapabilities({ images: null, trueColor: true, hyperlinks: true });
    const component = new UserMessageComponent('hello', []);

    const lines = component.render(80);
    expect(lines[0]).toMatch(/^\u001B\]133;A\u0007/);
    expect(lines.at(-1)).toMatch(/^\u001B\]133;B\u0007\u001B\]133;C\u0007/);

    const cached = component.render(80);
    expect(cached[0]).toBe(lines[0]);
  });

  describe('bullet', () => {
    it('renders ❯ as the default bullet', () => {
      setCapabilities({ images: null, trueColor: true, hyperlinks: true });

      const rendered = stripAnsi(new UserMessageComponent('hello', []).render(80).join('\n'));
      expect(rendered).toContain('❯');
    });

    it('indents continuation lines by the marker width', () => {
      setCapabilities({ images: null, trueColor: true, hyperlinks: true });

      const wrapped = new UserMessageComponent('word '.repeat(40).trim(), [])
        .render(20)
        .map(stripAnsi)
        .filter((line) => line.includes('word'));
      expect(wrapped[0]?.startsWith('❯ ')).toBe(true);
      expect(wrapped[1]?.startsWith('  word')).toBe(true);
    });

  });

  describe('skillNames', () => {
    const userText = { fg: darkColors.roleUser, bold: true, dim: false };
    const skillToken = { fg: darkColors.primary, bold: true, dim: false };
    const previousLevel = chalk.level;

    beforeEach(() => {
      chalk.level = 3;
    });

    afterEach(() => {
      chalk.level = previousLevel;
      currentTheme.setPalette(darkColors);
    });

    it('highlights only the listed skill tokens and keeps the text verbatim', async () => {
      setCapabilities({ images: null, trueColor: true, hyperlinks: true });
      const component = new UserMessageComponent(
        'please /skill:review this and /skill:security too /unknown https://example.com/a',
        [],
        undefined,
        ['review', 'security'],
      );

      const lines = component.render(120);
      expect(stripAnsi(lines.join('\n'))).toContain(
        'please /skill:review this and /skill:security too /unknown https://example.com/a',
      );
      expect(await textStyle(lines, 'please ')).toEqual(userText);
      expect(await textStyle(lines, '/skill:review')).toEqual(skillToken);
      expect(await textStyle(lines, ' this and ')).toEqual(userText);
      expect(await textStyle(lines, '/skill:security')).toEqual(skillToken);
      expect(await textStyle(lines, ' too /unknown https://example.com/a')).toEqual(userText);
    });

    it('highlights a leading skill command and bare-name aliases', async () => {
      setCapabilities({ images: null, trueColor: true, hyperlinks: true });
      const leading = new UserMessageComponent('/skill:review src/app.ts', [], undefined, [
        'review',
      ]).render(80);
      expect(await textStyle(leading, '/skill:review')).toEqual(skillToken);
      expect(await textStyle(leading, ' src/app.ts')).toEqual(userText);
      expect(stripAnsi(leading.join('\n'))).toContain('/skill:review src/app.ts');

      const alias = new UserMessageComponent('please /commit this', [], undefined, [
        'commit',
      ]).render(80);
      expect(await textStyle(alias, 'please ')).toEqual(userText);
      expect(await textStyle(alias, '/commit')).toEqual(skillToken);
      expect(await textStyle(alias, ' this')).toEqual(userText);
    });

    it('renders no highlight when skill names are absent or unmatched', async () => {
      setCapabilities({ images: null, trueColor: true, hyperlinks: true });
      const plain = new UserMessageComponent('please /skill:review this', []).render(80);
      expect(await textStyle(plain, 'please /skill:review this')).toEqual(userText);

      const unmatched = new UserMessageComponent('please /skill:review this', [], undefined, [
        'security',
      ]).render(80);
      expect(await textStyle(unmatched, 'please /skill:review this')).toEqual(userText);
    });

    it('re-dyes the highlight from the current theme after a switch', async () => {
      setCapabilities({ images: null, trueColor: true, hyperlinks: true });
      const component = new UserMessageComponent('please /skill:review this', [], undefined, [
        'review',
      ]);
      expect(await textStyle(component.render(80), '/skill:review')).toEqual(skillToken);

      currentTheme.setPalette(lightColors);
      component.invalidate();
      const light = component.render(80);
      expect(await textStyle(light, '/skill:review')).toEqual({
        fg: lightColors.primary,
        bold: true,
        dim: false,
      });
      expect(stripAnsi(light.join('\n'))).toContain('please /skill:review this');
    });
  });
});

describe('userMessageLineHeights', () => {
  it('counts one visual row per short logical line', () => {
    expect(userMessageLineHeights('one\ntwo\nthree', 80)).toEqual([1, 1, 1]);
  });

  it('skips leading blank lines, matching the rendered content offset', () => {
    expect(userMessageLineHeights('\n\none\ntwo', 80)).toEqual([1, 1]);
  });

  it('counts wrapped rows for long logical lines at the bullet-adjusted width', () => {
    expect(userMessageLineHeights('a'.repeat(25), 12)).toEqual([3]);
  });

  it('expands tabs like the Text component does before wrapping', () => {
    expect(userMessageLineHeights('\t' + 'a'.repeat(8), 12)).toEqual([2]);
  });

  it('honours an explicit bullet when measuring the content width', () => {
    expect(userMessageLineHeights('a'.repeat(11), 12, '')).toEqual([1]);
    expect(userMessageLineHeights('a'.repeat(11), 12)).toEqual([2]);
  });
});

describe('UserMessageComponent images', () => {
  const cellDimensions = getCellDimensions();
  const previousLevel = chalk.level;
  const screens: TuiDomScreen[] = [];

  beforeEach(() => {
    chalk.level = 3;
    setCellDimensions({ widthPx: 10, heightPx: 20 });
  });

  afterEach(() => {
    for (const screen of screens.splice(0)) screen.stop();
    chalk.level = previousLevel;
    setCellDimensions(cellDimensions);
    resetCapabilitiesCache();
    currentTheme.setPalette(darkColors);
  });

  function attachment(id: number, width: number, height: number): ImageAttachment {
    return {
      id,
      kind: 'image',
      bytes: pngHeader(width, height),
      mime: 'image/png',
      width,
      height,
      placeholder: formatPlaceholder(id, width, height),
    };
  }

  async function show(message: UserMessageComponent, width: number, height: number) {
    return showRoot(
      new VStack([
        { component: message, basis: 'auto' },
        { component: new UserMessageComponent('after'), basis: 'auto' },
      ]),
      width,
      height,
    );
  }

  async function showRoot(root: Component, width: number, height: number) {
    const terminal = new VirtualTerminal(width, height);
    const writes: string[] = [];
    const write = terminal.write.bind(terminal);
    terminal.write = (data: string) => {
      writes.push(data);
      write(data);
    };
    const copied: string[] = [];
    const screen = new TuiDomScreen(terminal, {
      copyOnSelect: true,
      copySelection: async (text) => {
        copied.push(text);
        return true;
      },
    });
    screens.push(screen);
    screen.document.theme = documentTheme(currentTheme.palette);
    screen.setLayoutRoot(root);
    screen.start();
    screen.renderNow();
    await terminal.flush();
    return { terminal, screen, writes, copied };
  }

  function rows(terminal: VirtualTerminal): string[] {
    return terminal.getViewport().map((row) => row.trimEnd());
  }

  function sizes(lines: readonly string[]) {
    return kittyPlacements(lines.join('\n')).map(({ columns, rows }) => ({ columns, rows }));
  }

  it('shows each image below the text at its own size, at most 40×12 cells and never wider than the message', async () => {
    setCapabilities({ images: 'kitty', trueColor: true, hyperlinks: true });
    const wide = await show(new UserMessageComponent('look', [attachment(1, 80, 60), attachment(2, 1600, 1200)]), 60, 30);
    expect(kittyPlacements(wide.writes.join(''))).toEqual([
      { row: 2, column: 2, columns: 8, rows: 3 },
      { row: 5, column: 2, columns: 32, rows: 12 },
    ]);

    const narrow = await show(new UserMessageComponent('look', [attachment(1, 1600, 1200)]), 28, 30);
    expect(kittyPlacements(narrow.writes.join(''))).toEqual([{ row: 2, column: 2, columns: 26, rows: 10 }]);
  });

  it('shows the alt text in the accent color where the terminal cannot show images, and re-dyes it after a theme switch', async () => {
    setCapabilities({ images: null, trueColor: true, hyperlinks: true });
    const message = new UserMessageComponent('look', [attachment(1, 80, 60)]);
    const { terminal, screen } = await show(message, 30, 8);
    expect(rows(terminal).slice(0, 3)).toEqual(['', '❯ look', '  [image #1 (80×60)]']);
    expect(screenTextStyle(terminal, '[image #1 (80×60)]')).toEqual({ fg: darkColors.accent, bold: false, dim: false });

    currentTheme.setPalette(lightColors);
    message.invalidate();
    screen.document.theme = documentTheme(currentTheme.palette);
    screen.renderNow();
    await terminal.flush();
    expect(screenTextStyle(terminal, '[image #1 (80×60)]').fg).toBe(lightColors.accent);
  });

  for (const [images, imageRows] of [['kitty', 3], [null, 1]] as const) {
    it(`copies no line for an image across a selection (images: ${String(images)})`, async () => {
      setCapabilities({ images, trueColor: true, hyperlinks: true });
      const { terminal, copied } = await show(new UserMessageComponent('look', [attachment(1, 80, 60)]), 30, 12);
      const after = rows(terminal).indexOf('❯ after');
      expect(after).toBe(3 + imageRows);
      const mouse = (button: number, x: number, y: number, end = 'M') => `\u001B[<${button};${x + 1};${y + 1}${end}`;
      terminal.sendInput(mouse(0, 2, 1));
      terminal.sendInput(mouse(32, 7, after));
      terminal.sendInput(mouse(0, 7, after, 'm'));
      await vi.waitFor(() => expect(copied).toHaveLength(1));
      expect(copied[0]).toBe('look\n\nafter');
    });
  }

  it('keeps each image at its own size after the DOM host reads the lines of the message, which take the rows it paints', async () => {
    setCapabilities({ images: 'kitty', trueColor: true, hyperlinks: true });
    const message = new UserMessageComponent('look', [attachment(1, 80, 60)]);
    const transcript = new UserSelectGutter(0, 0, 'text');
    transcript.addChild(message);
    const { terminal, screen, writes } = await showRoot(transcript, 80, 20);
    expect(kittyPlacements(writes.join(''))).toEqual([{ row: 2, column: 2, columns: 8, rows: 3 }]);

    const lines = message.render(80);
    expect(lines).toHaveLength(5);
    expect(sizes(lines)).toEqual([{ columns: 8, rows: 3 }]);

    writes.length = 0;
    screen.renderNow(true);
    await terminal.flush();
    expect(kittyPlacements(writes.join(''))).toEqual([{ row: 2, column: 2, columns: 8, rows: 3 }]);
  });

  it('draws the thumbnail as before when the message is rendered as lines, before and after the DOM host shows it', async () => {
    setCapabilities({ images: 'kitty', trueColor: true, hyperlinks: true });
    const message = new UserMessageComponent('look', [attachment(1, 80, 60)]);
    expect(sizes(message.render(80))).toEqual([{ columns: 32, rows: 12 }]);

    const { screen, writes } = await show(message, 80, 20);
    expect(kittyPlacements(writes.join(''))).toEqual([{ row: 2, column: 2, columns: 8, rows: 3 }]);

    screen.stop();
    screen.setLayoutRoot(undefined);
    message.invalidate();
    expect(sizes(message.render(80))).toEqual([{ columns: 32, rows: 12 }]);
  });
});
