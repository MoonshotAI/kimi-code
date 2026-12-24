import { Text, TuiDomScreen } from '@moonshot-ai/pi-tui';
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
const PAGE_UP = '\u001B[5~';
const PAGE_DOWN = '\u001B[6~';
const SHIFT_ENTER = '\u001B[13;2~';
const NEWLINE_KEYS = [SHIFT_ENTER, '\u001B\r', '\u001B[13;2u', '\u001B[106;5u', '\n'];
const FULL_ROW = 36;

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

function activeArea(screen: Screen): TextArea {
  const { activeElement } = (screen.state.ui as TuiDomScreen).document;
  if (!(activeElement instanceof TextArea)) throw new Error('the feedback text does not have the focus');
  return activeElement;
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
  it.each(NEWLINE_KEYS)('adds a line for %j and goes on to the contact with Enter', async (key) => {
    const results: FeedbackInputDialogResult[] = [];
    const { screen } = await mountFeedback((result) => results.push(result));
    const { document } = screen.state.ui as TuiDomScreen;
    const content = document.activeElement as TextArea;
    for (const data of ['one', key, 'two']) screen.vt.sendInput(data);
    await settle(screen);
    expect(content.value).toBe('one\ntwo');
    expect(document.activeElement).toBe(content);

    screen.vt.sendInput('\r');
    await settle(screen);
    expect(document.activeElement).not.toBe(content);
    screen.vt.sendInput('\r');
    await settle(screen);
    expect(results).toEqual([{ kind: 'ok', value: 'one\ntwo' }]);
  });

  it('adds a line for Enter after a backslash, and in text pasted by a terminal without paste marks', async () => {
    const onDone = vi.fn();
    const { screen } = await mountFeedback(onDone);
    screen.vt.sendInput('one\\');
    screen.vt.sendInput('\r');
    await settle(screen);
    expect(activeArea(screen).value).toBe('one\n');

    vi.setSystemTime(Date.now() + 10_000);
    for (const key of 'First paragraph.\r\rSecond.\rThird.') {
      vi.setSystemTime(Date.now() + 1);
      screen.vt.sendInput(key);
    }
    await settle(screen);
    expect(activeArea(screen).value).toBe('one\nFirst paragraph.\n\nSecond.\nThird.');
    expect(onDone).not.toHaveBeenCalled();

    vi.setSystemTime(Date.now() + 10_000);
    screen.vt.sendInput('\r');
    await settle(screen);
    expect((screen.state.ui as TuiDomScreen).document.activeElement).toBeInstanceOf(Input);
  });

  it('pastes a path after a word with a space between them, and tabs as spaces', async () => {
    const { screen } = await mountFeedback(vi.fn());
    screen.vt.sendInput('see');
    screen.vt.sendInput('\u001B[200~/tmp/a b\tc\u001B[201~');
    await settle(screen);
    expect(activeArea(screen).value).toBe('see /tmp/a b    c');
  });

  it('moves the cursor to the line Shift+Enter adds, and undoes the text on it first', async () => {
    const { screen } = await mountFeedback(vi.fn());
    const content = (screen.state.ui as TuiDomScreen).document.activeElement as TextArea;
    expect(content).toBeInstanceOf(TextArea);
    const start = screen.vt.getCursorPosition()!;
    for (const data of ['ok ', '你好', SHIFT_ENTER, 'line2']) screen.vt.sendInput(data);
    await settle(screen);
    expect(screen.vt.getCursorPosition()).toEqual({ x: start.x + 5, y: start.y + 1 });

    screen.vt.sendInput(ALT_Z);
    await settle(screen);
    expect(content.value).toBe('ok 你好\n');
    screen.vt.sendInput(ALT_SHIFT_Z);
    await settle(screen);
    expect(content.value).toBe('ok 你好\nline2');

    screen.vt.sendInput(SELECT_ALL);
    await settle(screen);
    screen.vt.sendInput(CTRL_C);
    await settle(screen);
    expect(copies).toEqual(['ok 你好\nline2']);
  });

  it('moves the cursor with PageUp and PageDown, and leaves the conversation where it is', async () => {
    const { screen } = await mountFeedback(vi.fn());
    screen.state.transcriptContainer.addChild(new Text('answer\n'.repeat(60), 0, 0));
    for (let line = 1; line <= 12; line++) {
      screen.vt.sendInput(`line ${String(line)}`);
      if (line < 12) screen.vt.sendInput(SHIFT_ENTER);
    }
    await settle(screen);
    const area = activeArea(screen);
    const conversationTop = (screen.state.ui as TuiDomScreen).viewportTop;
    expect(conversationTop).toBeGreaterThan(0);
    const end = area.selectionStart;

    screen.vt.sendInput(PAGE_UP);
    await settle(screen);
    expect(area.selectionStart).toBeLessThan(end);
    expect((screen.state.ui as TuiDomScreen).viewportTop).toBe(conversationTop);

    screen.vt.sendInput(PAGE_DOWN);
    await settle(screen);
    expect(area.selectionStart).toBe(end);
    expect((screen.state.ui as TuiDomScreen).viewportTop).toBe(conversationTop);
  });

  it('closes with the first Esc while its text is selected', async () => {
    const results: FeedbackInputDialogResult[] = [];
    const { screen } = await mountFeedback((result) => results.push(result));
    for (const data of ['nice work', SELECT_ALL, ESC]) screen.vt.sendInput(data);
    await settle(screen);
    expect(results).toEqual([{ kind: 'cancel' }]);
  });

  it('highlights the label of the other field under the pointer', async () => {
    const { screen } = await mountFeedback(vi.fn());
    const rows = screen.vt.getViewport();
    const y = rows.findIndex((r) => r.includes('Contact (optional)'));
    const x = rows[y]!.indexOf('Contact');
    const idleBg = screen.vt.getCell(x, y).bg;
    pointer(35, 'Contact (optional)')(screen);
    await settle(screen);
    expect(screen.vt.getCell(x, y).bg).not.toBe(idleBg);
  });

  it('goes back to the text with ↑ and to the contact with a click', async () => {
    const { screen } = await mountFeedback(vi.fn());
    const { document } = screen.state.ui as TuiDomScreen;
    pastClickGuard(screen);
    const content = document.activeElement;
    screen.vt.sendInput(DOWN);
    await settle(screen);
    const contact = document.activeElement as Input;
    expect(contact).toBeInstanceOf(Input);
    screen.vt.sendInput('hi@example.com');
    screen.vt.sendInput(UP);
    await settle(screen);
    expect(document.activeElement).toBe(content);
    click('hi@example.com')(screen);
    await settle(screen);
    expect(document.activeElement).toBe(contact);
  });

  it('folds a long paste, brings it back whole after a cut, and sends its full text', async () => {
    const results: FeedbackInputDialogResult[] = [];
    const { screen, dialog } = await mountFeedback((res) => results.push(res));
    expect(DOM_ELEMENT in dialog).toBe(true);
    const longPaste = Array.from({ length: 12 }, (_, i) => `p${String(i + 1)}`).join('\n');
    for (const data of ['ok 你好', SHIFT_ENTER, 'line2', `\u001B[200~${longPaste}\u001B[201~`]) {
      screen.vt.sendInput(data);
    }
    await settle(screen);
    expect(screen.vt.getViewport().join('\n')).toContain('[paste #1 +12 lines]');

    screen.vt.sendInput('\u0015');
    await settle(screen);
    expect(screen.vt.getViewport().join('\n')).not.toContain('[paste #1 +12 lines]');
    screen.vt.sendInput('\u0019');
    await settle(screen);
    expect(screen.vt.getViewport().join('\n')).toContain('[paste #1 +12 lines]');

    for (const data of ['\r', 'hi@example.com', '\r']) screen.vt.sendInput(data);
    await settle(screen);
    expect(results).toEqual([
      { kind: 'ok', value: `ok 你好\nline2${longPaste}`, contact: 'hi@example.com' },
    ]);
  });

  it('keeps its colors without the focus', async () => {
    const { screen } = await mountFeedback(vi.fn());
    const titleY = screen.vt.getViewport().findIndex((r) => r.includes('Send feedback to Kimi Code'));
    const focusedTitleCell = screen.vt.getCell(4, titleY);
    blurToEditor(screen);
    await settle(screen);
    expect(screen.vt.getCell(4, titleY)).toEqual(focusedTitleCell);
  });

  it.each([
    { shape: 'no text', text: '', rowCount: 1 },
    { shape: 'one row that is exactly full', text: 'a'.repeat(FULL_ROW), rowCount: 1 },
    { shape: 'one character more than a full row', text: 'a'.repeat(FULL_ROW + 1), rowCount: 2 },
    { shape: 'a long line that soft wraps', text: 'word '.repeat(20).trim(), rowCount: 3 },
    { shape: 'a line break at the end', text: 'one\n', rowCount: 2 },
    { shape: 'a full row and a line break at the end', text: `${'a'.repeat(FULL_ROW)}\n`, rowCount: 2 },
  ])('moves on to the contact field with Down only from the last row: $shape', async ({ text, rowCount }) => {
    const { screen } = await mountFeedback(vi.fn(), 44);
    const { document } = screen.state.ui as TuiDomScreen;
    const contentArea = document.activeElement as TextArea;
    if (text !== '') screen.vt.sendInput(`\u001B[200~${text}\u001B[201~`);
    for (let row = 1; row < rowCount; row++) screen.vt.sendInput(UP);
    await settle(screen);
    const firstRow = contentArea.getBoundingClientRect().y;
    expect(screen.vt.getCursorPosition()?.y).toBe(firstRow);

    for (let row = 1; row < rowCount; row++) {
      screen.vt.sendInput(DOWN);
      await settle(screen);
      expect(document.activeElement).toBe(contentArea);
      expect(screen.vt.getCursorPosition()?.y).toBe(firstRow + row);
    }
    screen.vt.sendInput(DOWN);
    await settle(screen);
    expect(document.activeElement).toBeInstanceOf(Input);
  });
});
