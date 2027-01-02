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

const SHIFT_TAB = '\u001B[Z';
const RIGHT = '\u001B[C';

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
  vi.useRealTimers();
  chalk.level = chalkLevel;
  currentTheme.setPalette(darkColors);
});

async function openForm() {
  const submitted: WorktreeFormValue[] = [];
  const cancelled = vi.fn();
  const form = new WorktreeFormComponent({
    canMoveSession: true,
    onSubmit: (value) => submitted.push(value),
    onCancel: cancelled,
  });
  expect(DOM_ELEMENT in form).toBe(true);
  const screen = await mountForm(form);
  pastClickGuard(screen);
  return { screen, document: (screen.state.ui as TuiDomScreen).document, form, submitted, cancelled };
}

describe('WorktreeFormComponent on TuiDomScreen', () => {
  it('has its title in the border and the name field with the cursor below it', async () => {
    const { screen, document } = await openForm();
    expect(document.activeElement).toBeInstanceOf(Input);
    const cursor = screen.vt.getCursorPosition()!;
    const rows = screen.vt.getViewport();
    expect(rows[cursor.y - 1]).toContain('╭─ New worktree ');
    expect(rows[cursor.y]).toContain('Name');
    expect(rows[cursor.y]).toContain('generated');
    expect(rows[cursor.y]).not.toContain('New worktree');
  });

  it('highlights a session choice under the pointer, and a click on a label goes to its field', async () => {
    const { screen, document } = await openForm();
    const name = document.activeElement;
    const nameCursor = screen.vt.getCursorPosition()!;
    const rows = screen.vt.getViewport();
    const sessionY = rows.findIndex((r) => r.includes('Session'));
    const startNewX = rows[sessionY]!.indexOf('Start new');
    const idlePillBg = screen.vt.getCell(startNewX + 1, sessionY).bg;
    pointer(35, 'Start new')(screen);
    await settle(screen);
    expect(screen.vt.getCell(startNewX + 1, sessionY).bg).not.toBe(idlePillBg);

    click('Base')(screen);
    await settle(screen);
    expect(document.activeElement).toBeInstanceOf(Input);
    expect(document.activeElement).not.toBe(name);
    expect(screen.vt.getCursorPosition()?.y).toBe(nameCursor.y + 1);
  });

  it('chooses the session with the arrows, and Shift+Tab goes back to the base', async () => {
    const { screen, document } = await openForm();
    screen.vt.sendInput('\t');
    await settle(screen);
    const base = document.activeElement;
    screen.vt.sendInput('\t');
    await settle(screen);
    expect(screen.vt.getViewport().join('\n')).toContain('←→ choose');
    screen.vt.sendInput(RIGHT);
    await settle(screen);
    expect(screen.vt.getViewport().join('\n')).toContain('[ Start new ]');
    screen.vt.sendInput(SHIFT_TAB);
    await settle(screen);
    expect(document.activeElement).toBe(base);
  });

  it('shows an error and puts the cursor in the field it is about', async () => {
    const { screen, document, form } = await openForm();
    screen.vt.sendInput('\t');
    await settle(screen);
    const base = document.activeElement;
    screen.vt.sendInput(SHIFT_TAB);
    await settle(screen);
    expect(document.activeElement).not.toBe(base);
    form.showError('Unknown revision "main"', 'base');
    await settle(screen);
    expect(screen.vt.getViewport().join('\n')).toContain('Unknown revision "main"');
    expect(document.activeElement).toBe(base);
  });

  it('keeps its colors without the focus', async () => {
    const { screen } = await openForm();
    const titleY = screen.vt.getCursorPosition()!.y - 1;
    const focusedBorder = screen.vt.getCell(2, titleY);
    blurToEditor(screen);
    await settle(screen);
    expect(screen.vt.getCell(2, titleY)).toEqual(focusedBorder);
  });

  it('chooses a session with the first click and submits the form with the second', async () => {
    const { screen, submitted, cancelled } = await openForm();
    for (const data of ['wt-你好', '\t', 'main']) screen.vt.sendInput(data);
    await settle(screen);
    click('Start new')(screen);
    await settle(screen);
    expect(submitted).toEqual([]);
    click('Start new')(screen);
    await settle(screen);
    expect(submitted).toEqual([{ name: 'wt-你好', base: 'main', sessionAction: 'new' }]);
    expect(cancelled).not.toHaveBeenCalled();
  });
});
