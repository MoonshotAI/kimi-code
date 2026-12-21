import { TuiDomScreen } from '@moonshot-ai/pi-tui';
import { DOM_ELEMENT } from '@moonshot-ai/pi-tui/dom';
import chalk from 'chalk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const copies = vi.hoisted(() => [] as string[]);

vi.mock('#/utils/clipboard/clipboard-text', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#/utils/clipboard/clipboard-text')>()),
  copyTextToClipboard: async (text: string) => {
    copies.push(text);
    return 'native' as const;
  },
}));

import {
  ApprovalPreviewViewer,
  type ApprovalPreviewBlock,
} from '#/tui/components/dialogs/approval-preview';
import { currentTheme } from '#/tui/theme';
import { darkColors, lightColors } from '#/tui/theme/colors';
import { documentTheme } from '#/tui/theme/dom-color';
import { beginScreenTakeover } from '#/tui/utils/screen-takeover';

import {
  enableOsc22CursorCapture,
  pastClickGuard,
  settle,
  showOnDomHost,
  type Screen,
} from '../../../helpers/element-parity';

const UP = '\u001B[A';
const DOWN = '\u001B[B';
const PAGE_UP = '\u001B[5~';
const PAGE_DOWN = '\u001B[6~';
const HOME = '\u001B[H';
const END = '\u001B[F';
const ESC = '\u001B';
const CTRL_E = '\u0005';

let chalkLevel = chalk.level;
const activeScreens: Screen[] = [];

async function mountPreview(
  block: ApprovalPreviewBlock,
  onClose = () => {},
  width = 88,
  height = 14,
): Promise<{ readonly screen: Screen; readonly viewer: ApprovalPreviewViewer }> {
  const screen = await showOnDomHost(
    {
      focused: false,
      render: () => [],
      invalidate: () => {},
    },
    { width, height },
  );
  const viewer = new ApprovalPreviewViewer(
    {
      block,
      onClose,
      requestRender: () => screen.state.ui.requestRender(),
    },
    screen.state.terminal,
  );
  beginScreenTakeover(screen.state.ui, viewer);
  screen.state.ui.setFocus(viewer);
  screen.state.ui.requestRender(true);
  screen.vt.sendInput('\u001B]11;rgb:1818/1818/1818\u0007');
  screen.vt.sendInput('\u001B[?1;2c');
  await settle(screen);
  activeScreens.push(screen);
  return { screen, viewer };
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

describe('ApprovalPreviewViewer on TuiDomScreen', () => {
  it('mounts native DOM Box/ScrollView/TextBlock, preserves diff colors across theme switches, and copies diff lines without border bars or gutters', async () => {
    const { screen, viewer } = await mountPreview({
      type: 'diff',
      path: 'src/calc.ts',
      old_text: 'const x = 1;\nconst y = 2;\nconst z = 3;',
      new_text: 'const x = 1;\nconst y = 20;\nconst z = 3;',
    });
    expect(DOM_ELEMENT in viewer).toBe(true);
    const domHost = screen.state.ui as TuiDomScreen;

    const rows = screen.vt.getViewport();
    expect(rows[0]).toContain('Preview');
    expect(rows[0]).toContain('src/calc.ts');
    expect(rows[1]).toMatch(/^┌─+┐$/);
    expect(rows.at(-2)).toMatch(/^└─+┘$/);

    const addedRow = rows.findIndex((r) => r.includes('+ const y = 20;'));
    const removedRow = rows.findIndex((r) => r.includes('- const y = 2;'));
    const contextRow = rows.findIndex((r) => r.includes('const x = 1;'));
    expect(contextRow).toBeGreaterThan(1);
    expect(removedRow).toBeGreaterThan(contextRow);
    expect(addedRow).toBeGreaterThan(removedRow);

    const plusCol = rows[addedRow]!.indexOf('+');
    const darkPlusCell = screen.vt.getCell(plusCol, addedRow);

    screen.vt.sendInput(`\u001B[<0;1;${String(contextRow + 1)}M`);
    screen.vt.sendInput(`\u001B[<32;${String(screen.vt.columns)};${String(addedRow + 1)}M`);
    screen.vt.sendInput(`\u001B[<0;${String(screen.vt.columns)};${String(addedRow + 1)}m`);
    await settle(screen);

    expect(copies.at(-1)).toBe(['  const x = 1;', '- const y = 2;', '+ const y = 20;'].join('\n'));
    expect(copies.at(-1)).not.toContain('│');

    currentTheme.setPalette(lightColors);
    currentTheme.setTerminalBackground('#FFFFFF');
    domHost.document.theme = documentTheme(lightColors);
    viewer.invalidate();
    domHost.requestRender();
    await settle(screen);

    const lightPlusCell = screen.vt.getCell(plusCol, addedRow);
    expect(lightPlusCell.fg !== darkPlusCell.fg || lightPlusCell.bg !== darkPlusCell.bg).toBe(true);
  });

  it('supports ↑/↓/j/k/PgUp/PgDn/Space/Home/End/g/G scrolling, wheel on body and chrome edges, M3 8%/14% footer cancel feedback, and q/Q/Esc/Ctrl+E/click close', async () => {
    const onClose = vi.fn();
    const content = Array.from({ length: 40 }, (_, i) => `item-row-${String(i + 1)}`).join('\n');
    const { screen } = await mountPreview(
      { type: 'file_content', path: 'src/list.ts', content },
      onClose,
      88,
      14,
    );
    pastClickGuard(screen);

    const footerOf = (): string => screen.vt.getViewport().at(-1) ?? '';
    expect(footerOf()).toContain('1-10 / 40 (0%)');

    screen.vt.sendInput(DOWN);
    await settle(screen);
    expect(footerOf()).toContain('2-11 / 40');

    screen.vt.sendInput('j');
    await settle(screen);
    expect(footerOf()).toContain('3-12 / 40');

    screen.vt.sendInput(UP);
    await settle(screen);
    expect(footerOf()).toContain('2-11 / 40');

    screen.vt.sendInput('k');
    await settle(screen);
    expect(footerOf()).toContain('1-10 / 40 (0%)');

    screen.vt.sendInput(PAGE_DOWN);
    await settle(screen);
    expect(footerOf()).toContain('10-19 / 40');

    screen.vt.sendInput(PAGE_UP);
    await settle(screen);
    expect(footerOf()).toContain('1-10 / 40 (0%)');

    screen.vt.sendInput(PAGE_DOWN);
    await settle(screen);
    expect(footerOf()).toContain('10-19 / 40');

    screen.vt.sendInput(' ');
    await settle(screen);
    expect(footerOf()).toContain('1-10 / 40 (0%)');

    screen.vt.sendInput('G');
    await settle(screen);
    expect(footerOf()).toContain('31-40 / 40 (100%)');

    screen.vt.sendInput('g');
    await settle(screen);
    expect(footerOf()).toContain('1-10 / 40 (0%)');

    screen.vt.sendInput(END);
    await settle(screen);
    expect(footerOf()).toContain('31-40 / 40 (100%)');

    screen.vt.sendInput(HOME);
    await settle(screen);
    expect(footerOf()).toContain('1-10 / 40 (0%)');

    screen.vt.sendInput('\u001B[<65;10;1M');
    screen.vt.sendInput('\u001B[<65;10;2M');
    screen.vt.sendInput('\u001B[<65;10;6M');
    screen.vt.sendInput('\u001B[<65;10;14M');
    await settle(screen);
    expect(footerOf()).not.toContain('1-10 / 40');

    const footerRow = screen.vt.rows - 1;
    const cancelCol = footerOf().indexOf('cancel') + 2;
    const idleBg = screen.vt.getCell(cancelCol - 1, footerRow).bg;

    screen.vt.sendInput(`\u001B[<35;${String(cancelCol)};${String(footerRow + 1)}M`);
    await settle(screen);
    const hoverBg = screen.vt.getCell(cancelCol - 1, footerRow).bg;
    expect(hoverBg).not.toBe(idleBg);

    screen.vt.sendInput(`\u001B[<0;${String(cancelCol)};${String(footerRow + 1)}M`);
    await settle(screen);
    const pressBg = screen.vt.getCell(cancelCol - 1, footerRow).bg;
    expect(pressBg).not.toBe(idleBg);
    expect(pressBg).not.toBe(hoverBg);

    screen.vt.sendInput(`\u001B[<0;${String(cancelCol)};${String(footerRow + 1)}m`);
    await settle(screen);
    expect(onClose).toHaveBeenCalledTimes(1);

    for (const closeKey of ['q', 'Q', ESC, CTRL_E]) {
      const prev = onClose.mock.calls.length;
      screen.vt.sendInput(closeKey);
      await settle(screen);
      expect(onClose).toHaveBeenCalledTimes(prev + 1);
    }
  });

  it('emits pointer OSC 22 cursor over footer cancel action and resets over diff body', async () => {
    const { screen } = await mountPreview({
      type: 'file_content',
      path: 'src/cursor.ts',
      content: 'const alpha = 1;\nconst beta = 2;',
    });
    const osc22 = enableOsc22CursorCapture(screen.vt);

    const footerRow = screen.vt.rows - 1;
    const footerText = screen.vt.getViewport().at(-1) ?? '';
    const cancelCol = footerText.indexOf('cancel') + 2;

    screen.vt.sendInput(`\u001B[<35;${String(cancelCol)};${String(footerRow + 1)}M`);
    await settle(screen);
    expect(osc22().at(-1)).toBe('pointer');

    screen.vt.sendInput('\u001B[<35;10;4M');
    await settle(screen);
    expect(osc22().at(-1)).toBe('');
  });
});
