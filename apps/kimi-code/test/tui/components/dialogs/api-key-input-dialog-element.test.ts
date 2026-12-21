import { TuiDomScreen } from '@moonshot-ai/pi-tui';
import { DOM_ELEMENT, Input } from '@moonshot-ai/pi-tui/dom';
import chalk from 'chalk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ApiKeyInputDialogComponent,
  type ApiKeyInputResult,
} from '#/tui/components/dialogs/api-key-input-dialog';
import { currentTheme } from '#/tui/theme';
import { darkColors } from '#/tui/theme/colors';

import { blurToEditor, settle, showOnDomHost, type Screen } from '../../../helpers/element-parity';

const copies = vi.hoisted(() => [] as string[]);

vi.mock('#/utils/clipboard/clipboard-text', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#/utils/clipboard/clipboard-text')>()),
  copyTextToClipboard: async (text: string) => {
    copies.push(text);
    return 'native' as const;
  },
}));

const ESC = '\u001B';
const SELECT_ALL = '\u001B[97;9u';
const CTRL_C = '\u0003';
const ALT_Z = '\u001Bz';
const ALT_SHIFT_Z = '\u001BZ';

let chalkLevel = chalk.level;
const activeScreens: Screen[] = [];

async function mountDialog(dialog: ApiKeyInputDialogComponent, width = 72): Promise<Screen> {
  const screen = await showOnDomHost(dialog, { width, height: 24 });
  screen.state.ui.setShowHardwareCursor(true);
  screen.state.ui.requestRender(true);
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

describe('ApiKeyInputDialogComponent on TuiDomScreen', () => {
  it('mounts a native password Input, blocks copying masked text, and validates empty submission', async () => {
    const results: ApiKeyInputResult[] = [];
    const dialog = new ApiKeyInputDialogComponent(
      'Moonshot',
      ['Paste your API key below.'],
      (res) => results.push(res),
    );
    expect(DOM_ELEMENT in dialog).toBe(true);

    const screen = await mountDialog(dialog);
    const dom = screen.state.ui as TuiDomScreen;
    expect(dom.document.activeElement).toBeInstanceOf(Input);
    expect((dom.document.activeElement as Input).type).toBe('password');

    const emptyCursor = screen.vt.getCursorPosition();
    expect(emptyCursor).not.toBeNull();

    screen.vt.sendInput('\r');
    await settle(screen);
    expect(results).toEqual([]);
    expect(screen.vt.getViewport().join('\n')).toContain('API key cannot be empty.');

    screen.vt.sendInput('sk-123');
    await settle(screen);
    const viewportText = screen.vt.getViewport().join('\n');
    expect(viewportText).not.toContain('sk-123');
    expect(viewportText).toContain('> ••••••');
    expect(screen.vt.getCursorPosition()).toEqual({
      x: emptyCursor!.x + 6,
      y: emptyCursor!.y,
    });

    const inputRowY = emptyCursor!.y;
    for (let col = 0; col < screen.vt.columns; col++) {
      expect(screen.vt.getCell(col, inputRowY).inverse).toBe(false);
    }

    screen.vt.sendInput(SELECT_ALL);
    await settle(screen);
    screen.vt.sendInput(CTRL_C);
    await settle(screen);
    expect(copies).toEqual([]);
    expect(results).toEqual([]);

    screen.vt.sendInput(ESC);
    await settle(screen);
    expect(results).toEqual([]);

    screen.vt.sendInput('\r');
    await settle(screen);
    expect(results).toEqual([{ kind: 'ok', value: 'sk-123' }]);
  });

  it('advances hardware IME cursor across empty, ASCII, and CJK input with undo/redo when unmasked, and fades when unfocused', async () => {
    const results: ApiKeyInputResult[] = [];
    const dialog = new ApiKeyInputDialogComponent(
      'Local',
      ['Enter endpoint label.'],
      (res) => results.push(res),
      { mask: false, title: 'Custom Label' },
    );
    const screen = await mountDialog(dialog);

    const startPos = screen.vt.getCursorPosition()!;
    expect(startPos.x).toBeGreaterThan(0);

    screen.vt.sendInput('ab');
    await settle(screen);
    expect(screen.vt.getCursorPosition()).toEqual({ x: startPos.x + 2, y: startPos.y });

    screen.vt.sendInput('你好');
    await settle(screen);
    expect(screen.vt.getCursorPosition()).toEqual({ x: startPos.x + 6, y: startPos.y });
    expect(screen.vt.getViewport().join('\n')).toContain('> ab你好');

    screen.vt.sendInput(ALT_Z);
    await settle(screen);
    expect(screen.vt.getViewport().join('\n')).not.toContain('你好');

    screen.vt.sendInput(ALT_SHIFT_Z);
    await settle(screen);
    expect(screen.vt.getViewport().join('\n')).toContain('> ab你好');
    expect(screen.vt.getCursorPosition()).toEqual({ x: startPos.x + 6, y: startPos.y });

    screen.vt.sendInput(SELECT_ALL);
    await settle(screen);
    screen.vt.sendInput(CTRL_C);
    await settle(screen);
    expect(copies).toEqual(['ab你好']);

    const focusedTitleCell = screen.vt.getCell(4, startPos.y - 4);
    blurToEditor(screen);
    await settle(screen);
    const fadedTitleCell = screen.vt.getCell(4, startPos.y - 4);
    expect(fadedTitleCell.dim || fadedTitleCell.fg !== focusedTitleCell.fg).toBe(true);
  });
});
