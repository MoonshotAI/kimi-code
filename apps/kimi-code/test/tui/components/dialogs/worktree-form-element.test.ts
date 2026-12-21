import { TuiDomScreen } from '@moonshot-ai/pi-tui';
import { DOM_ELEMENT, Input } from '@moonshot-ai/pi-tui/dom';
import chalk from 'chalk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  WorktreeFormComponent,
  type WorktreeFormValue,
} from '#/tui/components/dialogs/worktree-form';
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

const SHIFT_TAB = '\u001B[Z';
const RIGHT = '\u001B[C';
const ALT_Z = '\u001Bz';
const ALT_SHIFT_Z = '\u001BZ';
const SELECT_ALL = '\u001B[97;9u';
const CTRL_C = '\u0003';

let chalkLevel = chalk.level;
const activeScreens: Screen[] = [];

async function mountForm(form: WorktreeFormComponent, width = 84): Promise<Screen> {
  const screen = await showOnDomHost(form, { width, height: 24 });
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

describe('WorktreeFormComponent on TuiDomScreen', () => {
  it('advances hardware IME cursor across empty, ASCII, and CJK in Name/Base, highlights hovered pills/labels, and supports keyboard/mouse session switching and showError', async () => {
    const submitted: WorktreeFormValue[] = [];
    const cancelled = vi.fn();
    const form = new WorktreeFormComponent({
      canMoveSession: true,
      onSubmit: (val) => submitted.push(val),
      onCancel: cancelled,
    });
    expect(DOM_ELEMENT in form).toBe(true);

    const screen = await mountForm(form);
    const dom = screen.state.ui as TuiDomScreen;
    pastClickGuard(screen);

    const nameInput = dom.document.activeElement as Input;
    expect(nameInput).toBeInstanceOf(Input);
    const nameCursor0 = screen.vt.getCursorPosition()!;
    const initialRows = screen.vt.getViewport();
    const borderTitleRow = initialRows[nameCursor0.y - 1]!;
    const initialNameRow = initialRows[nameCursor0.y]!;
    expect(borderTitleRow).toContain('╭─ New worktree ');
    expect(initialNameRow).toContain('Name');
    expect(initialNameRow).toContain('generated');
    expect(initialNameRow).not.toContain('New worktree');

    screen.vt.sendInput('wt-');
    await settle(screen);
    expect(screen.vt.getCursorPosition()).toEqual({
      x: nameCursor0.x + 3,
      y: nameCursor0.y,
    });

    screen.vt.sendInput('你好');
    await settle(screen);
    expect(screen.vt.getCursorPosition()).toEqual({
      x: nameCursor0.x + 7,
      y: nameCursor0.y,
    });

    for (let col = 0; col < screen.vt.columns; col++) {
      expect(screen.vt.getCell(col, nameCursor0.y).inverse).toBe(false);
    }

    screen.vt.sendInput(ALT_Z);
    await settle(screen);
    expect(nameInput.value).toBe('');
    screen.vt.sendInput(ALT_SHIFT_Z);
    await settle(screen);
    expect(nameInput.value).toBe('wt-你好');

    screen.vt.sendInput(SELECT_ALL);
    await settle(screen);
    screen.vt.sendInput(CTRL_C);
    await settle(screen);
    expect(copies).toEqual(['wt-你好']);
    expect(cancelled).not.toHaveBeenCalled();

    const rows = screen.vt.getViewport();
    const sessionY = rows.findIndex((r) => r.includes('Session'));
    const startNewX = rows[sessionY]!.indexOf('Start new');
    const idlePillBg = screen.vt.getCell(startNewX + 1, sessionY).bg;

    pointer(35, 'Start new')(screen);
    await settle(screen);
    expect(screen.vt.getCell(startNewX + 1, sessionY).bg).not.toBe(idlePillBg);

    click('Base')(screen);
    await settle(screen);
    const baseInput = dom.document.activeElement as Input;
    expect(baseInput).toBeInstanceOf(Input);
    expect(baseInput).not.toBe(nameInput);

    const baseCursor0 = screen.vt.getCursorPosition()!;
    expect(baseCursor0.y).toBe(nameCursor0.y + 1);
    screen.vt.sendInput('main');
    await settle(screen);
    expect(screen.vt.getCursorPosition()).toEqual({
      x: baseCursor0.x + 4,
      y: baseCursor0.y,
    });

    screen.vt.sendInput('\t');
    await settle(screen);
    expect(screen.vt.getViewport().join('\n')).toContain('←→ choose');
    screen.vt.sendInput(RIGHT);
    await settle(screen);
    expect(screen.vt.getViewport().join('\n')).toContain('[ Start new ]');

    screen.vt.sendInput(SHIFT_TAB);
    await settle(screen);
    expect(dom.document.activeElement).toBe(baseInput);

    form.showError('Unknown revision "main"', 'base');
    await settle(screen);
    expect(screen.vt.getViewport().join('\n')).toContain('Unknown revision "main"');
    expect(dom.document.activeElement).toBe(baseInput);

    const titleY = nameCursor0.y - 1;
    const focusedBorder = screen.vt.getCell(2, titleY);
    blurToEditor(screen);
    await settle(screen);
    const fadedBorder = screen.vt.getCell(2, titleY);
    expect(fadedBorder.dim || fadedBorder.fg !== focusedBorder.fg).toBe(true);

    screen.state.ui.setFocus(form);
    await settle(screen);
    click('Start new')(screen);
    await settle(screen);
    expect(submitted).toEqual([]);
    click('Start new')(screen);
    await settle(screen);
    expect(submitted).toEqual([
      { name: 'wt-你好', base: 'main', sessionAction: 'new' },
    ]);
  });
});
