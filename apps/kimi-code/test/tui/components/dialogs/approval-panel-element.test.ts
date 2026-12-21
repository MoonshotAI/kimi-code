import { TuiDomScreen } from '@moonshot-ai/pi-tui';
import { DOM_ELEMENT, Input } from '@moonshot-ai/pi-tui/dom';
import chalk from 'chalk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ApprovalPanelComponent,
  type ApprovalPanelResponse,
} from '#/tui/components/dialogs/approval-panel';
import type { PendingApproval } from '#/tui/reverse-rpc/types';
import { currentTheme } from '#/tui/theme';
import { darkColors, lightColors } from '#/tui/theme/colors';
import { documentTheme } from '#/tui/theme/dom-color';

import {
  blurToEditor,
  click,
  copyRows,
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

const UP = '\u001B[A';
const DOWN = '\u001B[B';
const ESC = '\u001B';
const ALT_Z = '\u001Bz';
const ALT_SHIFT_Z = '\u001BZ';
const SELECT_ALL = '\u001B[97;9u';
const CTRL_C = '\u0003';

let chalkLevel = chalk.level;
const activeScreens: Screen[] = [];

async function mountApproval(panel: ApprovalPanelComponent, width = 92): Promise<Screen> {
  const screen = await showOnDomHost(panel, { width, height: 32 });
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

describe('ApprovalPanelComponent on TuiDomScreen', () => {
  it('copies file_content and diff blocks cleanly without outer indentation, line-number gutters, or meta summary rows', async () => {
    const fileRequest: PendingApproval = {
      data: {
        id: 'app-code',
        tool_call_id: 'tc-code',
        tool_name: 'Write',
        action: 'write',
        description: '',
        display: [
          {
            type: 'file_content',
            path: 'src/hello.ts',
            content: Array.from({ length: 14 }, (_, i) => `const v${String(i + 1)} = ${String(i + 1)};`).join('\n'),
          },
        ],
        choices: [{ label: 'Approve once', response: 'approved' }],
      },
    };
    const filePanel = new ApprovalPanelComponent(fileRequest, vi.fn(), undefined, undefined, {
      layout: { maxBodyRows: 16 },
    });
    expect(DOM_ELEMENT in filePanel).toBe(true);
    const fileScreen = await mountApproval(filePanel);
    const copiedCode = await copyRows(fileScreen, copies, 'const v1 = 1;', '4 more lines hidden');
    expect(copiedCode).toBe(
      Array.from({ length: 10 }, (_, i) => `const v${String(i + 1)} = ${String(i + 1)};`).join('\n'),
    );

    const diffRequest: PendingApproval = {
      data: {
        id: 'app-diff',
        tool_call_id: 'tc-diff',
        tool_name: 'Edit',
        action: 'edit',
        description: '',
        display: [
          {
            type: 'diff',
            path: 'src/math.ts',
            old_text: 'const a = 1;\nconst b = 2;',
            new_text: 'const a = 1;\nconst b = 20;',
          },
        ],
        choices: [{ label: 'Approve once', response: 'approved' }],
      },
    };
    const diffPanel = new ApprovalPanelComponent(diffRequest, vi.fn(), undefined, undefined, {
      layout: { maxBodyRows: 16 },
    });
    const diffScreen = await mountApproval(diffPanel);
    const diffRows = diffScreen.vt.getViewport();
    const diffTop = diffRows.findIndex((r) => r.includes('const a = 1;'));
    const diffBottom = diffRows.findIndex((r) => r.includes('+ const b = 20;'));
    diffScreen.vt.sendInput(`\u001B[<0;1;${String(diffTop + 1)}M`);
    diffScreen.vt.sendInput(`\u001B[<32;${String(diffScreen.vt.columns)};${String(diffBottom + 1)}M`);
    diffScreen.vt.sendInput(`\u001B[<0;${String(diffScreen.vt.columns)};${String(diffBottom + 1)}m`);
    await settle(diffScreen);
    expect(copies.at(-1)).toBe(['  const a = 1;', '- const b = 2;', '+ const b = 20;'].join('\n'));
  });

  it('previews hovered choices without moving selection, activates native DOM Input in feedbackMode with IME cursor progression across empty, ASCII, and CJK, and honors ↑/↓/Esc contracts', async () => {
    const responses: ApprovalPanelResponse[] = [];
    const request: PendingApproval = {
      data: {
        id: 'app-fb',
        tool_call_id: 'tc-fb',
        tool_name: 'Bash',
        action: 'run',
        description: '',
        display: [{ type: 'shell', language: 'bash', command: 'rm -rf ./dist' }],
        choices: [
          {
            label: 'Approve once',
            response: 'approved',
            description: 'Run this command one time.',
          },
          {
            label: 'Approve session',
            response: 'approved_for_session',
            description: 'Allow matching commands in this session.',
          },
          {
            label: 'Reject with feedback',
            response: 'rejected',
            requires_feedback: true,
            description: 'Tell the agent what to do instead.',
          },
        ],
      },
    };
    const panel = new ApprovalPanelComponent(request, (res) => responses.push(res), undefined, undefined, {
      layout: { maxBodyRows: 8 },
    });
    const screen = await mountApproval(panel);
    const dom = screen.state.ui as TuiDomScreen;
    pastClickGuard(screen);

    const rows = screen.vt.getViewport();
    const opt2Row = rows.findIndex((r) => r.includes('2. Approve session'));
    const idleBg = screen.vt.getCell(10, opt2Row).bg;

    pointer(35, '2. Approve session')(screen);
    await settle(screen);
    expect(screen.vt.getCell(10, opt2Row).bg).not.toBe(idleBg);
    expect(screen.vt.getViewport().join('\n')).toContain('▶ 1. Approve once');
    expect(screen.vt.getViewport().join('\n')).toContain('Allow matching commands in this session.');

    click('3. Reject with feedback')(screen);
    await settle(screen);
    const fbInput = dom.document.activeElement as Input;
    expect(fbInput).toBeInstanceOf(Input);
    expect(screen.vt.getViewport().join('\n')).toContain('Type feedback · ↵ submit.');

    const cursor0 = screen.vt.getCursorPosition()!;
    screen.vt.sendInput('no ');
    await settle(screen);
    expect(screen.vt.getCursorPosition()).toEqual({ x: cursor0.x + 3, y: cursor0.y });

    screen.vt.sendInput('你好');
    await settle(screen);
    expect(screen.vt.getCursorPosition()).toEqual({ x: cursor0.x + 7, y: cursor0.y });

    for (let col = 0; col < screen.vt.columns; col++) {
      expect(screen.vt.getCell(col, cursor0.y).inverse).toBe(false);
    }

    screen.vt.sendInput(ALT_Z);
    await settle(screen);
    expect(fbInput.value).toBe('no ');
    screen.vt.sendInput(ALT_SHIFT_Z);
    await settle(screen);
    expect(fbInput.value).toBe('no 你好');

    screen.vt.sendInput(SELECT_ALL);
    await settle(screen);
    screen.vt.sendInput(CTRL_C);
    await settle(screen);
    expect(copies.at(-1)).toBe('no 你好');
    expect(responses).toEqual([]);
    screen.vt.sendInput(ESC);
    await settle(screen);
    expect(responses).toEqual([]);

    screen.vt.sendInput(UP);
    await settle(screen);
    expect(dom.document.activeElement).toBeNull();
    expect(screen.vt.getViewport().join('\n')).toContain('▶ 2. Approve session');

    screen.vt.sendInput(DOWN);
    screen.vt.sendInput('\r');
    await settle(screen);
    expect(dom.document.activeElement).toBe(fbInput);
    expect(fbInput.value).toBe('no 你好');

    const titleY = screen.vt.getViewport().findIndex((r) => r.includes('Run this command?'));
    const focusedCell = screen.vt.getCell(6, titleY);
    blurToEditor(screen);
    await settle(screen);
    expect(screen.vt.getViewport().join('\n')).toContain('esc back to approval');
    const fadedCell = screen.vt.getCell(6, titleY);
    expect(fadedCell.dim || fadedCell.fg !== focusedCell.fg).toBe(true);

    screen.state.ui.setFocus(panel);
    await settle(screen);
    screen.vt.sendInput('\r');
    await settle(screen);
    expect(responses).toEqual([
      { response: 'rejected', feedback: 'no 你好', selected_label: undefined },
    ]);

    const escResponses: ApprovalPanelResponse[] = [];
    const escPanel = new ApprovalPanelComponent(request, (res) => escResponses.push(res), undefined, undefined, {
      layout: { maxBodyRows: 8 },
    });
    const escScreen = await mountApproval(escPanel);
    escScreen.vt.sendInput('3');
    await settle(escScreen);
    escScreen.vt.sendInput(ESC);
    await settle(escScreen);
    expect(escResponses).toEqual([{ response: 'rejected' }]);
  });

  it('refreshes diff and file_content syntax colors when the active theme changes while open', async () => {
    const diffRequest: PendingApproval = {
      data: {
        id: 'app-theme-diff',
        tool_call_id: 'tc-theme-diff',
        tool_name: 'Edit',
        action: 'edit',
        description: '',
        display: [
          {
            type: 'diff',
            path: 'src/theme-check.ts',
            old_text: 'const mode = "dark";',
            new_text: 'const mode = "light";',
          },
        ],
        choices: [{ label: 'Approve once', response: 'approved' }],
      },
    };
    const panel = new ApprovalPanelComponent(diffRequest, vi.fn(), undefined, undefined, {
      layout: { maxBodyRows: 16 },
    });
    const screen = await mountApproval(panel);
    const domHost = screen.state.ui as TuiDomScreen;

    const findAddedCell = () => {
      const viewport = screen.vt.getViewport();
      const rowIdx = viewport.findIndex((r) => r.includes('+ const mode'));
      const colIdx = viewport[rowIdx]!.indexOf('+');
      return screen.vt.getCell(colIdx, rowIdx);
    };

    const darkCell = findAddedCell();

    currentTheme.setPalette(lightColors);
    currentTheme.setTerminalBackground('#FFFFFF');
    domHost.document.theme = documentTheme(lightColors);
    panel.invalidate();
    domHost.requestRender();
    await settle(screen);

    const lightCell = findAddedCell();
    expect(lightCell.fg !== darkCell.fg || lightCell.bg !== darkCell.bg).toBe(true);
  });
});
