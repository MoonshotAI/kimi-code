import { TuiDomScreen } from '@moonshot-ai/pi-tui';
import { DOM_ELEMENT, Input } from '@moonshot-ai/pi-tui/dom';
import chalk from 'chalk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  CustomRegistryImportDialogComponent,
  type CustomRegistryImportResult,
} from '#/tui/components/dialogs/custom-registry-import';
import { currentTheme } from '#/tui/theme';
import { darkColors } from '#/tui/theme/colors';

import {
  blurToEditor,
  click,
  pastClickGuard,
  pointer,
  settle,
  showOnDomHost,
  type Screen,
} from '../../../helpers/element-parity';

const copies = vi.hoisted(() => [] as string[]);

vi.mock('#/utils/clipboard/clipboard-text', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#/utils/clipboard/clipboard-text')>()),
  copyTextToClipboard: async (text: string) => {
    copies.push(text);
    return 'native' as const;
  },
}));

const SELECT_ALL = '\u001B[97;9u';
const CTRL_C = '\u0003';
const ALT_Z = '\u001Bz';
const ALT_SHIFT_Z = '\u001BZ';
const SHIFT_TAB = '\u001B[Z';

let chalkLevel = chalk.level;
const activeScreens: Screen[] = [];

async function mountDialog(
  dialog: CustomRegistryImportDialogComponent,
  width = 76,
): Promise<Screen> {
  const screen = await showOnDomHost(dialog, { width, height: 26 });
  screen.state.ui.setShowHardwareCursor(true);
  screen.vt.sendInput('\u001B]11;rgb:1818/1818/1818\u0007');
  screen.vt.sendInput('\u001B[?1;2c');
  await settle(screen);
  activeScreens.push(screen);
  return screen;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  chalkLevel = chalk.level;
  chalk.level = 3;
});

afterEach(() => {
  while (activeScreens.length > 0) {
    activeScreens.pop()?.state.ui.stop();
  }
  copies.length = 0;
  vi.useRealTimers();
  chalk.level = chalkLevel;
  currentTheme.setPalette(darkColors);
});

describe('CustomRegistryImportDialogComponent on TuiDomScreen', () => {
  it('advances hardware IME cursor across empty, ASCII, and CJK in URL, switches fields via Tab/arrows/mouse click with hover highlight, and masks token with anti-copy', async () => {
    const results: CustomRegistryImportResult[] = [];
    const dialog = new CustomRegistryImportDialogComponent((res) => results.push(res));
    expect(DOM_ELEMENT in dialog).toBe(true);

    const screen = await mountDialog(dialog);
    const dom = screen.state.ui as TuiDomScreen;
    pastClickGuard(screen);

    const urlInput = dom.document.activeElement as Input;
    expect(urlInput).toBeInstanceOf(Input);
    expect(urlInput.type).toBe('text');

    const emptyUrlCursor = screen.vt.getCursorPosition()!;
    screen.vt.sendInput('http://x/');
    await settle(screen);
    expect(screen.vt.getCursorPosition()).toEqual({
      x: emptyUrlCursor.x + 9,
      y: emptyUrlCursor.y,
    });

    screen.vt.sendInput('你好');
    await settle(screen);
    expect(screen.vt.getCursorPosition()).toEqual({
      x: emptyUrlCursor.x + 13,
      y: emptyUrlCursor.y,
    });

    screen.vt.sendInput(ALT_Z);
    await settle(screen);
    expect(urlInput.value).toBe('');
    screen.vt.sendInput(ALT_SHIFT_Z);
    await settle(screen);
    expect(urlInput.value).toBe('http://x/你好');

    const rows = screen.vt.getViewport();
    const tokenLabelY = rows.findIndex((r) => r.includes('Bearer token (optional)'));
    const tokenLabelX = rows[tokenLabelY]!.indexOf('Bearer');
    const idleBg = screen.vt.getCell(tokenLabelX, tokenLabelY).bg;

    pointer(35, 'Bearer token (optional)')(screen);
    await settle(screen);
    expect(screen.vt.getCell(tokenLabelX, tokenLabelY).bg).not.toBe(idleBg);

    click('Bearer token (optional)')(screen);
    await settle(screen);
    const tokenInput = dom.document.activeElement as Input;
    expect(tokenInput).toBeInstanceOf(Input);
    expect(tokenInput).not.toBe(urlInput);
    expect(tokenInput.type).toBe('password');
    expect(screen.vt.getViewport().join('\n')).toContain('Enter to submit');

    const emptyTokenCursor = screen.vt.getCursorPosition()!;
    expect(emptyTokenCursor.y).toBeGreaterThan(emptyUrlCursor.y);
    screen.vt.sendInput('tok-99');
    await settle(screen);
    expect(screen.vt.getCursorPosition()).toEqual({
      x: emptyTokenCursor.x + 6,
      y: emptyTokenCursor.y,
    });
    expect(screen.vt.getViewport().join('\n')).not.toContain('tok-99');
    expect(screen.vt.getViewport().join('\n')).toContain('> ••••••');

    screen.vt.sendInput(SELECT_ALL);
    await settle(screen);
    screen.vt.sendInput(CTRL_C);
    await settle(screen);
    expect(copies).toEqual([]);
    expect(results).toEqual([]);

    screen.vt.sendInput(SHIFT_TAB);
    await settle(screen);
    expect(dom.document.activeElement).toBe(urlInput);

    screen.vt.sendInput('\t');
    await settle(screen);
    expect(dom.document.activeElement).toBe(tokenInput);

    const titleY = screen.vt
      .getViewport()
      .findIndex((r) => r.includes('Import custom provider registry'));
    const titleX = screen.vt.getViewport()[titleY]!.indexOf('Import');
    const beforeFade = screen.vt.getCell(titleX, titleY);
    blurToEditor(screen);
    await settle(screen);
    const afterFade = screen.vt.getCell(titleX, titleY);
    expect(afterFade.dim || afterFade.fg !== beforeFade.fg).toBe(true);

    screen.state.ui.setFocus(dialog);
    await settle(screen);
    screen.vt.sendInput('\r');
    await settle(screen);
    expect(results).toEqual([
      {
        kind: 'ok',
        value: { url: 'http://x/你好', apiKey: 'tok-99' },
      },
    ]);
  });

  it('shows the empty-URL validation hint and returns focus to URL when submitting from token with an empty URL', async () => {
    const results: CustomRegistryImportResult[] = [];
    const dialog = new CustomRegistryImportDialogComponent((res) => results.push(res));
    const screen = await mountDialog(dialog);
    const dom = screen.state.ui as TuiDomScreen;
    const urlInput = dom.document.activeElement as Input;

    screen.vt.sendInput('\t');
    await settle(screen);
    expect(dom.document.activeElement).not.toBe(urlInput);

    screen.vt.sendInput('\r');
    await settle(screen);
    expect(results).toEqual([]);
    expect(dom.document.activeElement).toBe(urlInput);
    expect(screen.vt.getViewport().join('\n')).toContain('Registry URL cannot be empty.');
  });
});
