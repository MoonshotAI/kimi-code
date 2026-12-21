import { TuiDomScreen } from '@moonshot-ai/pi-tui';
import { DOM_ELEMENT, Input, TextArea } from '@moonshot-ai/pi-tui/dom';
import chalk from 'chalk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  FeedbackInputDialogComponent,
  type FeedbackInputDialogResult,
} from '#/tui/components/dialogs/feedback-input-dialog';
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

const ALT_Z = '\u001Bz';
const ALT_SHIFT_Z = '\u001BZ';
const SELECT_ALL = '\u001B[97;9u';
const CTRL_C = '\u0003';
const ESC = '\u001B';
const DOWN = '\u001B[B';
const UP = '\u001B[A';
const SHIFT_ENTER = '\u001B[13;2~';

let chalkLevel = chalk.level;
const activeScreens: Screen[] = [];

async function mountFeedback(
  onDone: (res: FeedbackInputDialogResult) => void,
  width = 80,
): Promise<{ screen: Screen; dialog: FeedbackInputDialogComponent }> {
  let dialog!: FeedbackInputDialogComponent;
  const screen = await showOnDomHost(
    new Proxy({} as FeedbackInputDialogComponent, {
      get: () => undefined,
    }),
    {
      width,
      height: 28,
      mount: (state) => {
        dialog = new FeedbackInputDialogComponent(state.ui, onDone);
        state.editorContainer.clear();
        state.editorContainer.addChild(dialog);
      },
    },
  );
  screen.state.ui.setShowHardwareCursor(true);
  screen.vt.sendInput('\u001B]11;rgb:1818/1818/1818\u0007');
  screen.vt.sendInput('\u001B[?1;2c');
  screen.state.ui.setFocus(dialog);
  await settle(screen);
  activeScreens.push(screen);
  return { screen, dialog };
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

describe('FeedbackInputDialogComponent on TuiDomScreen', () => {
  it('mounts native TextArea and Input with IME cursor progression across empty, ASCII, and CJK, multiline paste folding, hover/click field switching, and unfocused fading', async () => {
    const results: FeedbackInputDialogResult[] = [];
    const { screen, dialog } = await mountFeedback((res) => results.push(res));
    expect(DOM_ELEMENT in dialog).toBe(true);
    const dom = screen.state.ui as TuiDomScreen;
    pastClickGuard(screen);

    const contentArea = dom.document.activeElement as TextArea;
    expect(contentArea).toBeInstanceOf(TextArea);

    const cursor0 = screen.vt.getCursorPosition()!;
    screen.vt.sendInput('ok ');
    await settle(screen);
    expect(screen.vt.getCursorPosition()).toEqual({ x: cursor0.x + 3, y: cursor0.y });

    screen.vt.sendInput('你好');
    await settle(screen);
    expect(screen.vt.getCursorPosition()).toEqual({ x: cursor0.x + 7, y: cursor0.y });

    for (let col = 0; col < screen.vt.columns; col++) {
      expect(screen.vt.getCell(col, cursor0.y).inverse).toBe(false);
    }

    screen.vt.sendInput(SHIFT_ENTER);
    screen.vt.sendInput('line2');
    await settle(screen);
    expect(screen.vt.getCursorPosition()).toEqual({ x: cursor0.x + 5, y: cursor0.y + 1 });

    screen.vt.sendInput(ALT_Z);
    await settle(screen);
    expect(contentArea.value).toBe('ok 你好\n');
    screen.vt.sendInput(ALT_SHIFT_Z);
    await settle(screen);
    expect(contentArea.value).toBe('ok 你好\nline2');

    screen.vt.sendInput(SELECT_ALL);
    await settle(screen);
    screen.vt.sendInput(CTRL_C);
    await settle(screen);
    expect(copies).toEqual(['ok 你好\nline2']);
    expect(results).toEqual([]);
    screen.vt.sendInput(ESC);
    await settle(screen);

    const rows = screen.vt.getViewport();
    const contactHeaderY = rows.findIndex((r) => r.includes('Contact (optional)'));
    const contactHeaderX = rows[contactHeaderY]!.indexOf('Contact');
    const idleBg = screen.vt.getCell(contactHeaderX, contactHeaderY).bg;

    pointer(35, 'Contact (optional)')(screen);
    await settle(screen);
    expect(screen.vt.getCell(contactHeaderX, contactHeaderY).bg).not.toBe(idleBg);

    screen.vt.sendInput(DOWN);
    await settle(screen);
    const contactInput = dom.document.activeElement as Input;
    expect(contactInput).toBeInstanceOf(Input);

    const contactCursor0 = screen.vt.getCursorPosition()!;
    screen.vt.sendInput('hi@example.com');
    await settle(screen);
    expect(screen.vt.getCursorPosition()).toEqual({
      x: contactCursor0.x + 14,
      y: contactCursor0.y,
    });

    screen.vt.sendInput(UP);
    await settle(screen);
    expect(dom.document.activeElement).toBe(contentArea);

    const longPaste = Array.from({ length: 12 }, (_, i) => `p${String(i + 1)}`).join('\n');
    screen.vt.sendInput(`\u001B[200~${longPaste}\u001B[201~`);
    await settle(screen);
    expect(screen.vt.getViewport().join('\n')).toContain('[paste #1 +12 lines]');

    screen.vt.sendInput('\u0015');
    await settle(screen);
    expect(screen.vt.getViewport().join('\n')).not.toContain('[paste #1 +12 lines]');
    screen.vt.sendInput('\u0019');
    await settle(screen);
    expect(screen.vt.getViewport().join('\n')).toContain('[paste #1 +12 lines]');

    const titleY = rows.findIndex((r) => r.includes('Send feedback to Kimi Code'));
    const focusedTitleCell = screen.vt.getCell(4, titleY);
    blurToEditor(screen);
    await settle(screen);
    const fadedTitleCell = screen.vt.getCell(4, titleY);
    expect(fadedTitleCell.dim || fadedTitleCell.fg !== focusedTitleCell.fg).toBe(true);

    screen.state.ui.setFocus(dialog);
    await settle(screen);
    click('hi@example.com')(screen);
    await settle(screen);
    screen.vt.sendInput('\r');
    await settle(screen);

    expect(results).toEqual([
      {
        kind: 'ok',
        value: `ok 你好\nline2${longPaste}`,
        contact: 'hi@example.com',
      },
    ]);
  });
});
