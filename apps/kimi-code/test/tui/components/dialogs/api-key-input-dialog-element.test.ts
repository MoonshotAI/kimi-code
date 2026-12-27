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
  vi.useRealTimers();
  chalk.level = chalkLevel;
  currentTheme.setPalette(darkColors);
});

describe('ApiKeyInputDialogComponent on TuiDomScreen', () => {
  it('says that an empty key cannot be sent, and sends the typed one with Enter', async () => {
    const results: ApiKeyInputResult[] = [];
    const dialog = new ApiKeyInputDialogComponent('Moonshot', ['Paste your API key below.'], (res) =>
      results.push(res),
    );
    expect(DOM_ELEMENT in dialog).toBe(true);
    const screen = await mountDialog(dialog);
    const input = (screen.state.ui as TuiDomScreen).document.activeElement as Input;
    expect(input).toBeInstanceOf(Input);
    expect(input.type).toBe('password');

    screen.vt.sendInput('\r');
    await settle(screen);
    expect(results).toEqual([]);
    expect(screen.vt.getViewport().join('\n')).toContain('API key cannot be empty.');

    screen.vt.sendInput('sk-123');
    screen.vt.sendInput('\r');
    await settle(screen);
    expect(results).toEqual([{ kind: 'ok', value: 'sk-123' }]);
  });

  it('keeps its colors without the focus', async () => {
    const screen = await mountDialog(
      new ApiKeyInputDialogComponent('Local', ['Enter endpoint label.'], vi.fn(), {
        mask: false,
        title: 'Custom Label',
      }),
    );
    const rows = screen.vt.getViewport();
    const titleY = rows.findIndex((r) => r.includes('Custom Label'));
    const titleX = rows[titleY]!.indexOf('Custom Label');
    const focusedTitleCell = screen.vt.getCell(titleX, titleY);
    blurToEditor(screen);
    await settle(screen);
    expect(screen.vt.getCell(titleX, titleY)).toEqual(focusedTitleCell);
  });
});
