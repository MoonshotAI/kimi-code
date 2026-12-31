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
  vi.useRealTimers();
  chalk.level = chalkLevel;
  currentTheme.setPalette(darkColors);
});

describe('CustomRegistryImportDialogComponent on TuiDomScreen', () => {
  it('highlights the label of the other field under the pointer, and a click goes to it', async () => {
    const dialog = new CustomRegistryImportDialogComponent(vi.fn());
    expect(DOM_ELEMENT in dialog).toBe(true);
    const screen = await mountDialog(dialog);
    const { document } = screen.state.ui as TuiDomScreen;
    pastClickGuard(screen);
    const url = document.activeElement as Input;
    expect(url.type).toBe('text');

    const rows = screen.vt.getViewport();
    const labelY = rows.findIndex((r) => r.includes('Bearer token (optional)'));
    const labelX = rows[labelY]!.indexOf('Bearer');
    const idleBg = screen.vt.getCell(labelX, labelY).bg;
    pointer(35, 'Bearer token (optional)')(screen);
    await settle(screen);
    expect(screen.vt.getCell(labelX, labelY).bg).not.toBe(idleBg);

    click('Bearer token (optional)')(screen);
    await settle(screen);
    const token = document.activeElement as Input;
    expect(token).not.toBe(url);
    expect(token.type).toBe('password');
    expect(screen.vt.getViewport().join('\n')).toContain('Enter to submit');
  });

  it('switches fields with Tab and Shift+Tab, and sends both', async () => {
    const results: CustomRegistryImportResult[] = [];
    const screen = await mountDialog(new CustomRegistryImportDialogComponent((res) => results.push(res)));
    const { document } = screen.state.ui as TuiDomScreen;
    const url = document.activeElement;
    screen.vt.sendInput('http://x/你好');
    screen.vt.sendInput('\t');
    await settle(screen);
    const token = document.activeElement;
    expect(token).not.toBe(url);
    screen.vt.sendInput('tok-99');
    screen.vt.sendInput(SHIFT_TAB);
    await settle(screen);
    expect(document.activeElement).toBe(url);
    screen.vt.sendInput('\t');
    await settle(screen);
    expect(document.activeElement).toBe(token);
    screen.vt.sendInput('\r');
    await settle(screen);
    expect(results).toEqual([{ kind: 'ok', value: { url: 'http://x/你好', apiKey: 'tok-99' } }]);
  });

  it('keeps its colors without the focus, and the field has the keys again with it', async () => {
    const dialog = new CustomRegistryImportDialogComponent(vi.fn());
    const screen = await mountDialog(dialog);
    const { document } = screen.state.ui as TuiDomScreen;
    const url = document.activeElement;
    const rows = screen.vt.getViewport();
    const titleY = rows.findIndex((r) => r.includes('Import custom provider registry'));
    const titleX = rows[titleY]!.indexOf('Import');
    const focusedTitleCell = screen.vt.getCell(titleX, titleY);
    blurToEditor(screen);
    await settle(screen);
    expect(screen.vt.getCell(titleX, titleY)).toEqual(focusedTitleCell);
    screen.state.ui.setFocus(dialog);
    await settle(screen);
    expect(document.activeElement).toBe(url);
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
