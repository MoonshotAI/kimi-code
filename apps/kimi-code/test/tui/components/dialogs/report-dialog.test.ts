import { isViewportTUI, Text, TuiDomScreen, type Terminal, type TUI } from '@moonshot-ai/pi-tui';
import { Box, TextBlock, themeColor, type Element } from '@moonshot-ai/pi-tui/dom';
import { VirtualTerminal } from '@moonshot-ai/pi-tui/testing';
import chalk from 'chalk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { SlashCommandHost } from '#/tui/commands/dispatch';
import { showMcpServers } from '#/tui/commands/info';
import { mcpReportContent, statusReportContent, usageReportContent } from '#/tui/components/dialogs/report-content';
import { CopyText, openReportDialog, ReportDialog } from '#/tui/components/dialogs/report-dialog';
import { UsagePanelComponent } from '#/tui/components/messages/usage-panel';
import { createTUIState } from '#/tui/kimi-tui';
import { currentTheme } from '#/tui/theme';
import { darkColors, lightColors } from '#/tui/theme/colors';
import { mountFooter, type TUIState } from '#/tui/tui-state';
import type { AppState } from '#/tui/types';

const WIDTH = 70;
const HEIGHT = 20;

const copies = vi.hoisted(() => [] as string[]);

vi.mock('#/utils/clipboard/clipboard-text', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#/utils/clipboard/clipboard-text')>()),
  copyTextToClipboard: async (text: string) => {
    copies.push(text);
    return 'native' as const;
  },
}));

function appState(fullscreen: boolean, copyOnSelect: boolean): AppState {
  return {
    model: 'test-model',
    workDir: '/tmp/kimi-test',
    additionalDirs: [],
    sessionId: 'sess-1',
    permissionMode: 'manual',
    planMode: false,
    inputMode: 'prompt',
    swarmMode: false,
    towerMode: false,
    thinkingEffort: 'off',
    contextUsage: 0,
    contextTokens: 0,
    maxContextTokens: 0,
    isCompacting: false,
    isReplaying: false,
    streamingPhase: 'idle',
    streamingStartTime: 0,
    stepRetry: null,
    theme: 'dark',
    version: '0.0.0-test',
    editorCommand: null,
    notifications: { enabled: true, condition: 'unfocused' },
    upgrade: { autoInstall: true },
    transcript: { toolCallDensity: 'compact', thinking: 'grouped' },
    availableModels: {},
    availableProviders: {},
    sessionTitle: null,
    mcpServersSummary: null,
    tuiMode: fullscreen ? 'fullscreen' : 'regular',
    copyOnSelect,
  };
}

async function start(fullscreen = true, { width = WIDTH, height = HEIGHT, copyOnSelect = false } = {}) {
  const state = createTUIState({
    initialAppState: appState(fullscreen, copyOnSelect),
    startup: { continueLast: false, yolo: false, auto: false, plan: false },
    tuiDom: true,
  });
  const vt = new VirtualTerminal(width, height);
  (state.ui as { terminal: Terminal }).terminal = vt;
  mountFooter(state);
  state.editorContainer.addChild(state.editor);
  for (let line = 0; line < 30; line++) {
    state.transcriptContainer.addChild(new Text(`transcript line ${line}`, 0, 0));
  }
  state.ui.setFocus(state.editor);
  state.ui.start();
  await vt.waitForRender();
  return { state, vt };
}

function rows(vt: VirtualTerminal): string[] {
  return vt.getViewport().map((row) => row.trimEnd());
}

async function settle(vt: VirtualTerminal, until: (screen: string[]) => boolean): Promise<string[]> {
  for (let attempt = 0; attempt < 50; attempt++) {
    await vt.waitForRender();
    const screen = rows(vt);
    if (until(screen)) return screen;
  }
  throw new Error(`the screen did not settle:\n${rows(vt).join('\n')}`);
}

function shows(text: string): (screen: readonly string[]) => boolean {
  return (screen) => screen.some((row) => row.includes(text));
}

function hides(text: string): (screen: readonly string[]) => boolean {
  return (screen) => !screen.some((row) => row.includes(text));
}

function find(screen: readonly string[], text: string): { x: number; y: number } {
  const y = screen.findIndex((row) => row.includes(text));
  if (y < 0) throw new Error(`no "${text}" on the screen:\n${screen.join('\n')}`);
  return { x: screen[y]!.indexOf(text), y };
}

function pointer(vt: VirtualTerminal, code: number, x: number, y: number, final: 'M' | 'm'): void {
  vt.sendInput(`\u001B[<${code};${x + 1};${y + 1}${final}`);
}

function report(lines: number): Element[] {
  const block = new TextBlock(Array.from({ length: lines }, (_, index) => `report line ${index}`).join('\n'));
  block.style.color = themeColor('text');
  return [block];
}

function inverseRows(vt: VirtualTerminal): string[] {
  return Array.from({ length: vt.rows }, (_, y) =>
    Array.from({ length: vt.columns }, (_, x) => vt.getCell(x, y))
      .map((cell) => (cell.inverse ? cell.chars : ' '))
      .join('')
      .trim(),
  ).filter((row) => row !== '');
}

function hasSelection(ui: TUI): boolean {
  return isViewportTUI(ui) && ui.hasActiveSelection();
}

function domScreen({ ui }: TUIState): TuiDomScreen {
  if (!(ui instanceof TuiDomScreen)) throw new Error('not the DOM screen');
  return ui;
}

function open(state: TUIState, lines: number, title = 'Report'): ReportDialog {
  return openReportDialog(domScreen(state), state, { title, pages: [report(lines)] });
}

let chalkLevel = chalk.level;

beforeEach(() => {
  chalkLevel = chalk.level;
  chalk.level = 3;
});

afterEach(() => {
  vi.useRealTimers();
  copies.length = 0;
  chalk.level = chalkLevel;
  currentTheme.setPalette(darkColors);
});

describe('ReportDialog', () => {
  it('opens a framed dialog over the screen, takes the keys, and gives them back to the input on Escape', async () => {
    const { state, vt } = await start();
    state.editor.setText('draft');
    open(state, 3);
    const screen = await settle(vt, shows('╭─ Report '));
    const top = find(screen, '╭─ Report ');
    expect(screen[top.y]!.slice(top.x)).toMatch(/^╭─ Report ─+ Esc ─╮$/);
    expect(screen[top.y + 2]!.slice(top.x)).toMatch(/^│ {2}report line 0 +│$/);
    expect(screen[top.y + 6]!.slice(top.x)).toMatch(/^╰─+╯$/);
    expect(state.editor.focused).toBe(false);
    expect(state.activeDialog).toBe('report');

    vt.sendInput('x');
    vt.sendInput('\u001B');
    await settle(vt, hides('╭─ Report '));
    expect(state.ui.getFocusedComponent()).toBe(state.editor);
    expect(state.editor.getText()).toBe('draft');
    expect(state.activeDialog).toBeNull();
    state.ui.stop();
  });

  it('replaces a report that is still open, and gives the keys back to the input when the new one closes', async () => {
    const { state, vt } = await start();
    open(state, 3, 'First');
    await settle(vt, shows('╭─ First '));
    open(state, 3, 'Second');
    await settle(vt, (screen) => shows('╭─ Second ')(screen) && hides('╭─ First ')(screen));
    expect(state.activeDialog).toBe('report');

    vt.sendInput('\u001B');
    await settle(vt, hides('╭─ Second '));
    expect(state.ui.getFocusedComponent()).toBe(state.editor);
    expect(state.activeDialog).toBeNull();
    vt.sendInput('ok');
    await vt.waitForRender();
    expect(state.editor.getText()).toBe('ok');
    state.ui.stop();
  });

  it('leaves another dialog marked active alone', async () => {
    const { state, vt } = await start();
    state.activeDialog = 'help';
    open(state, 3);
    await settle(vt, shows('╭─ Report '));
    expect(state.activeDialog).toBe('help');
    vt.sendInput('\u001B');
    await settle(vt, hides('╭─ Report '));
    expect(state.activeDialog).toBe('help');
    state.ui.stop();
  });

  it('closes on Ctrl+C, a click on Esc, and a click on the backdrop, but not after a drag out of it', async () => {
    const { state, vt } = await start();
    open(state, 3);
    await settle(vt, shows('╭─ Report '));
    vt.sendInput('\u0003');
    await settle(vt, hides('╭─ Report '));

    open(state, 3);
    let screen = await settle(vt, shows('╭─ Report '));
    const esc = find(screen, ' Esc ');
    pointer(vt, 0, esc.x + 1, esc.y, 'M');
    pointer(vt, 0, esc.x + 1, esc.y, 'm');
    await settle(vt, hides('╭─ Report '));

    open(state, 3);
    screen = await settle(vt, shows('╭─ Report '));
    const line = find(screen, 'report line 1');
    pointer(vt, 0, line.x, line.y, 'M');
    pointer(vt, 32, 0, 0, 'M');
    pointer(vt, 0, 0, 0, 'm');
    screen = await settle(vt, shows('╭─ Report '));
    expect(state.ui.getFocusedComponent()).not.toBe(state.editor);

    pointer(vt, 0, 0, 0, 'M');
    pointer(vt, 0, 0, 0, 'm');
    await settle(vt, hides('╭─ Report '));
    expect(state.ui.getFocusedComponent()).toBe(state.editor);
    state.ui.stop();
  });

  it('clears a selection on the page when it opens, so Ctrl+C closes it instead of copying', async () => {
    const { state, vt } = await start();
    const line = find(rows(vt), 'transcript line 2');
    pointer(vt, 0, line.x, line.y, 'M');
    pointer(vt, 32, line.x + 10, line.y, 'M');
    pointer(vt, 0, line.x + 10, line.y, 'm');
    await vt.waitForRender();
    expect(hasSelection(state.ui)).toBe(true);

    open(state, 3);
    await settle(vt, shows('╭─ Report '));
    expect(hasSelection(state.ui)).toBe(false);
    vt.sendInput('\u0003');
    await settle(vt, hides('╭─ Report '));
    state.ui.stop();
  });

  it('selects its text with a drag that stays inside it, and clears the selection on the first Escape', async () => {
    const { state, vt } = await start();
    open(state, 3);
    let screen = await settle(vt, shows('╭─ Report '));
    const line = find(screen, 'report line 1');
    pointer(vt, 0, line.x, line.y, 'M');
    pointer(vt, 32, WIDTH - 1, HEIGHT - 1, 'M');
    pointer(vt, 0, WIDTH - 1, HEIGHT - 1, 'm');
    await vt.waitForRender();
    expect(hasSelection(state.ui)).toBe(true);
    const inverse = Array.from({ length: HEIGHT }, (_, y) =>
      Array.from({ length: WIDTH }, (_, x) => vt.getCell(x, y))
        .filter((cell) => cell.inverse)
        .map((cell) => cell.chars)
        .join(''),
    );
    expect(inverse.filter((row) => row !== '')).toEqual(['report line 1', 'report line 2']);
    expect(inverse.findIndex((row) => row !== '')).toBe(line.y);

    vt.sendInput('\u001B');
    screen = await settle(vt, (rows) => shows('╭─ Report ')(rows) && !hasSelection(state.ui));
    vt.sendInput('\u001B');
    await settle(vt, hides('╭─ Report '));
    expect(state.ui.getFocusedComponent()).toBe(state.editor);
    state.ui.stop();
  });

  it('copies and highlights only the report from a drag across the title, Esc, the scroll hint and the action', async () => {
    const { state, vt } = await start(true, { copyOnSelect: true });
    const dialog = open(state, 30);
    dialog.actionLabel = 'retry';
    const screen = await settle(vt, shows(' R retry '));
    const top = find(screen, '╭─ Report ');
    const bottom = find(screen, '╰─ ▼ 16 more');
    const right = screen[top.y]!.lastIndexOf('╮');
    pointer(vt, 0, top.x, top.y, 'M');
    pointer(vt, 32, right, bottom.y, 'M');
    pointer(vt, 0, right, bottom.y, 'm');
    await settle(vt, () => copies.length > 0);
    const shown = Array.from({ length: 14 }, (_, index) => `report line ${index}`);
    expect(copies).toEqual([shown.join('\n')]);
    const highlighted = [top.y, bottom.y].map((y) =>
      Array.from({ length: WIDTH }, (_, x) => vt.getCell(x, y)).some((cell) => cell.inverse),
    );
    expect(highlighted).toEqual([false, false]);
    state.ui.stop();
  });

  it('selects no text from a press on Esc that drags off it, and stays open', async () => {
    const { state, vt } = await start();
    open(state, 3);
    const screen = await settle(vt, shows('╭─ Report '));
    const esc = find(screen, ' Esc ');
    pointer(vt, 0, esc.x + 1, esc.y, 'M');
    pointer(vt, 32, WIDTH - 1, HEIGHT - 1, 'M');
    pointer(vt, 0, WIDTH - 1, HEIGHT - 1, 'm');
    await vt.waitForRender();
    expect(hasSelection(state.ui)).toBe(false);
    const inverse = Array.from({ length: HEIGHT }, (_, y) =>
      Array.from({ length: WIDTH }, (_, x) => vt.getCell(x, y)).some((cell) => cell.inverse),
    );
    expect(inverse.includes(true)).toBe(false);
    expect(rows(vt).some((row) => row.includes('╭─ Report '))).toBe(true);
    state.ui.stop();
  });

  it('selects no text from a drag that starts on the count of rows below or the scroll keys', async () => {
    const { state, vt } = await start(true, { copyOnSelect: true });
    open(state, 30);
    const screen = await settle(vt, shows('▼ 16 more'));
    for (const text of ['▼ 16 more', '↑↓ scroll']) {
      const hint = find(screen, text);
      pointer(vt, 0, hint.x, hint.y, 'M');
      pointer(vt, 32, hint.x, hint.y - 3, 'M');
      await vt.waitForRender();
      expect(hasSelection(state.ui), text).toBe(false);
      expect(inverseRows(vt), text).toEqual([]);
      pointer(vt, 0, hint.x, hint.y - 3, 'm');
      await vt.waitForRender();
      expect(copies, text).toEqual([]);
    }
    state.ui.stop();
  });

  it('selects no text from a drag that starts on its title, and copies the report without the title', async () => {
    const { state, vt } = await start(true, { copyOnSelect: true });
    open(state, 3, 'MCP');
    const screen = await settle(vt, shows('╭─ MCP '));
    const corner = find(screen, '╭─ MCP ');
    const title = { x: corner.x + 3, y: corner.y };
    pointer(vt, 0, title.x, title.y, 'M');
    pointer(vt, 32, title.x, title.y + 3, 'M');
    await vt.waitForRender();
    expect(hasSelection(state.ui)).toBe(false);
    expect(inverseRows(vt)).toEqual([]);
    pointer(vt, 0, title.x, title.y + 3, 'm');
    await vt.waitForRender();
    expect(copies).toEqual([]);

    const end = find(screen, 'report line 2');
    pointer(vt, 0, corner.x, corner.y, 'M');
    pointer(vt, 32, end.x + 'report line 2'.length, end.y, 'M');
    await vt.waitForRender();
    expect(inverseRows(vt)).toEqual(['report line 0', 'report line 1', 'report line 2']);
    pointer(vt, 0, end.x + 'report line 2'.length, end.y, 'm');
    await settle(vt, () => copies.length > 0);
    expect(copies).toEqual([['report line 0', 'report line 1', 'report line 2'].join('\n')]);
    state.ui.stop();
  });

  it('scrolls a long report with the arrows, the page keys, Home and End, and tells how much is below', async () => {
    const { state, vt } = await start();
    open(state, 30);
    let screen = await settle(vt, shows('↑↓ scroll'));
    expect(screen.join('\n')).toMatch(/╰─ ▼ 16 more · ↑↓ scroll ─+╯/);
    const firstShown = () => rows(vt).find((row) => row.includes('report line'))!.match(/report line (\d+)/)![1];

    vt.sendInput('\u001B[B');
    screen = await settle(vt, shows('▼ 15 more'));
    vt.sendInput('\u001B[6~');
    await settle(vt, shows('▼ 2 more'));
    vt.sendInput('\u001B[F');
    screen = await settle(vt, hides(' more '));
    expect(screen.some((row) => row.includes('report line 29'))).toBe(true);
    expect(screen.join('\n')).toMatch(/╰─ ↑↓ scroll ─+╯/);
    vt.sendInput('\u001B[H');
    await settle(vt, shows('▼ 16 more'));
    expect(firstShown()).toBe('0');
    vt.sendInput('\u001B[A');
    await settle(vt, shows('▼ 16 more'));
    state.ui.stop();
  });

  it('closes when something else takes the keys, and leaves them there', async () => {
    const { state, vt } = await start();
    open(state, 3);
    await settle(vt, shows('╭─ Report '));
    const other = new Text('other', 0, 0);
    state.ui.setFocus(other);
    state.ui.requestRender();
    await settle(vt, hides('╭─ Report '));
    expect(state.ui.getFocusedComponent()).toBe(other);
    expect(state.activeDialog).toBeNull();
    state.ui.stop();
  });

  it('paints the new theme while it is open', async () => {
    const { state, vt } = await start();
    open(state, 3);
    const screen = await settle(vt, shows('╭─ Report '));
    const top = find(screen, '╭─ Report ');
    const cell = (x: number, y: number) => vt.getCell(x, y);
    const hex = (color: string) => Number.parseInt(color.slice(1), 16);
    expect(cell(top.x, top.y).fg).toBe(hex(darkColors.primary));

    currentTheme.setPalette(lightColors);
    state.ui.requestRender();
    for (let attempt = 0; attempt < 50 && cell(top.x, top.y).fg !== hex(lightColors.primary); attempt++) {
      await vt.waitForRender();
    }
    expect(cell(top.x, top.y).fg).toBe(hex(lightColors.primary));
    const text = find(rows(vt), 'report line 0');
    expect(cell(text.x, text.y).fg).toBe(hex(lightColors.text));
    state.ui.stop();
  });
});

describe('ReportDialog updates', () => {
  function page(status: string): Element[] {
    const section = new Box();
    section.append(new TextBlock('session sess-42'), new TextBlock(status));
    return [section];
  }

  it('keeps a drag over text that stays the same while the report shows new data, and copies that text', async () => {
    const { state, vt } = await start(true, { copyOnSelect: true });
    const dialog = openReportDialog(domScreen(state), state, { title: 'Report', pages: [page('loading')] });
    const text = find(await settle(vt, shows('session sess-42')), 'session sess-42');
    const end = text.x + 'session sess-42'.length;
    pointer(vt, 0, text.x, text.y, 'M');
    pointer(vt, 32, end, text.y, 'M');
    await settle(vt, () => hasSelection(state.ui));
    dialog.pages = [page('loaded')];
    await settle(vt, shows('loaded'));
    pointer(vt, 0, end, text.y, 'm');
    await settle(vt, () => copies.length > 0);
    expect(copies).toEqual(['session sess-42']);
    state.ui.stop();
  });

  it('keeps a drag over a value under the pointer while the report shows new data', async () => {
    const { state, vt } = await start(true, { copyOnSelect: true });
    const valuePage = (status: string): Element[] => [new CopyText({ text: 'session sess-42' }), new TextBlock(status)];
    const dialog = openReportDialog(domScreen(state), state, { title: 'Report', pages: [valuePage('loading')] });
    const text = find(await settle(vt, shows('session sess-42')), 'session sess-42');
    const end = text.x + 'session sess-'.length;
    pointer(vt, 0, text.x, text.y, 'M');
    pointer(vt, 32, end, text.y, 'M');
    await settle(vt, () => hasSelection(state.ui) && vt.getCell(text.x, text.y).underline);
    dialog.pages = [valuePage('loaded')];
    await settle(vt, shows('loaded'));
    pointer(vt, 0, end, text.y, 'm');
    await settle(vt, () => copies.length > 0);
    expect(copies).toEqual(['session sess-4']);
    state.ui.stop();
  });

  it('shows every row when two rows of the new data are the same', async () => {
    const { state, vt } = await start();
    const dialog = openReportDialog(domScreen(state), state, { title: 'Report', pages: [[new TextBlock('first row'), new TextBlock('same row')]] });
    await settle(vt, shows('first row'));
    dialog.pages = [[new TextBlock('same row'), new TextBlock('same row')]];
    const screen = await settle(vt, hides('first row'));
    expect(screen.filter((row) => row.includes('same row'))).toHaveLength(2);
    state.ui.stop();
  });

  it('shows a new color when the text of a part stays the same', async () => {
    const { state, vt } = await start();
    const tinted = (color: string): Element[] => {
      const block = new TextBlock('server one');
      block.style.color = themeColor(color);
      return [block];
    };
    const dialog = openReportDialog(domScreen(state), state, { title: 'Report', pages: [tinted('textMuted')] });
    const text = find(await settle(vt, shows('server one')), 'server one');
    const before = vt.getCell(text.x, text.y).fg;
    dialog.pages = [tinted('error')];
    await settle(vt, () => vt.getCell(text.x, text.y).fg !== before);
    expect(vt.getCell(text.x, text.y).fg).not.toBe(before);
    state.ui.stop();
  });
});

describe('ReportDialog tabs', () => {
  function openTabs(state: TUIState, pages: readonly number[]): ReportDialog {
    return openReportDialog(domScreen(state), state, { tabs: ['One', 'Two'], pages: pages.map(report) });
  }

  function dialogOpen(vt: VirtualTerminal): boolean {
    return shows('╭─ One ─ Two ')(rows(vt));
  }

  function frame(screen: readonly string[]): { top: number; bottom: number; left: number; right: number } {
    const top = find(screen, '╭─ One ─ Two ').y;
    const row = screen[top]!;
    return {
      top,
      bottom: screen.findIndex((line, y) => y > top && line.includes('╰')),
      left: row.indexOf('╭'),
      right: row.lastIndexOf('╮'),
    };
  }

  it('keeps one size on every tab, 64 columns by 19 rows, so switching tabs leaves it where it is', async () => {
    const { state, vt } = await start(true, { width: 100, height: 40 });
    openTabs(state, [2, 12]);
    const first = await settle(vt, shows('report line 1'));
    expect(first.join('\n')).not.toContain('report line 11');
    vt.sendInput('\t');
    const second = await settle(vt, shows('report line 11'));
    expect(frame(second)).toEqual(frame(first));
    expect([frame(first).right - frame(first).left + 1, frame(first).bottom - frame(first).top + 1]).toEqual([64, 19]);
    state.ui.stop();
  });

  it('copies only the report from a drag across the tabs', async () => {
    const { state, vt } = await start(true, { copyOnSelect: true });
    openTabs(state, [2, 2]);
    const { top, bottom, left, right } = frame(await settle(vt, shows('╭─ One ─ Two ')));
    pointer(vt, 0, left, top, 'M');
    pointer(vt, 32, right, bottom, 'M');
    pointer(vt, 0, right, bottom, 'm');
    await settle(vt, () => copies.length > 0);
    expect(copies).toEqual(['report line 0\nreport line 1']);
    state.ui.stop();
  });

  it('shows hover and press on a tab or Esc by the text color alone', async () => {
    const { state, vt } = await start();
    openTabs(state, [2, 2]);
    const screen = await settle(vt, shows('╭─ One ─ Two '));
    const row = find(screen, '╭─ One ─ Two ').y;
    for (const label of ['Two', 'Esc']) {
      const x = screen[row]!.indexOf(` ${label} `) + 1;
      const idle = vt.getCell(x, row);
      pointer(vt, 35, x, row, 'M');
      await settle(vt, () => vt.getCell(x, row).fg !== idle.fg);
      const hovered = vt.getCell(x, row);
      pointer(vt, 0, x, row, 'M');
      await settle(vt, () => vt.getCell(x, row).fg !== hovered.fg);
      const pressed = vt.getCell(x, row);
      expect([hovered, pressed].map((cell) => [cell.bgMode, cell.bg, cell.bold])).toEqual([
        [idle.bgMode, idle.bg, false],
        [idle.bgMode, idle.bg, false],
      ]);
      pointer(vt, 32, 0, 0, 'M');
      pointer(vt, 0, 0, 0, 'm');
      await settle(vt, () => vt.getCell(x, row).fg === idle.fg);
    }
    expect(dialogOpen(vt)).toBe(true);
    state.ui.stop();
  });
});

describe('report content', () => {
  const NOW = Date.parse('2026-12-18T04:00:00Z');
  function ready<T>(value: T) {
    return { state: 'ready', value } as const;
  }
  const inSeconds = (seconds: number) => new Date(NOW + seconds * 1000).toISOString();
  const FIVE_HOURS = { name: '5h limit', usedRatio: 0.2, resetAt: inSeconds(4 * 3600 + 12 * 60) };
  const WEEKLY = {
    name: 'Weekly limit',
    usedRatio: 0.62,
    resetAt: inSeconds(6 * 86400 + 3 * 3600),
    breakdown: { kimiRatio: 0.2, codeRatio: 0.42 },
  };
  const STATUS = {
    version: '1.42.0',
    model: 'kimi-k3',
    workDir: '/work/kimi',
    sessionId: 'sess-42',
    sessionTitle: null,
    thinkingEffort: 'high',
    permissionMode: 'manual',
    planMode: false,
    towerMode: false,
    towerAvailable: false,
    contextUsage: 0.12,
    contextTokens: 30_720,
    maxContextTokens: 256_000,
    availableModels: {},
    managedUsage: ready({ rows: [FIVE_HOURS] }),
  } as const;

  async function show(title: string, build: () => readonly Element[], options: { copyOnSelect?: boolean } = {}) {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    const shown = await start(true, { height: 40, ...options });
    openReportDialog(domScreen(shown.state), shown.state, { title, pages: [build()] });
    const screen = await settle(shown.vt, shows(`╭─ ${title} `));
    return { ...shown, screen };
  }

  function inside(screen: readonly string[]): string[] {
    const top = screen.findIndex((row) => row.includes('╭─ '));
    const bottom = screen.findIndex((row, y) => y > top && row.includes('╰'));
    const left = screen[top]!.indexOf('╭');
    const right = screen[top]!.lastIndexOf('╮');
    return screen.slice(top + 1, bottom).map((row) => row.slice(left + 3, right).trimEnd());
  }

  it('fits a whole session id on one row of the Status tab', async () => {
    const sessionId = 'session_9a80919a-230f-4389-9427-d39d9b84b031';
    const { state, vt } = await start(true, { width: 100 });
    openReportDialog(domScreen(state), state, {
      tabs: ['Status', 'Usage'],
      pages: [statusReportContent({ ...STATUS, sessionId } as never), []],
    });
    const screen = await settle(vt, shows('Plan mode'));
    expect(screen.filter((row) => row.includes(sessionId))).toHaveLength(1);
    state.ui.stop();
  });

  it('puts the name of each model of the session usage on one row and its tokens on the next', async () => {
    const tokens = (input: number, output: number) => ({ inputOther: input, inputCacheRead: 0, inputCacheCreation: 0, output });
    const { state, screen } = await show('Usage', () =>
      usageReportContent({
        contextUsage: 0,
        contextTokens: 0,
        maxContextTokens: 0,
        sessionUsage: ready({
          byModel: { 'kimi-code/kimi-for-coding': tokens(15_360, 54), 'kimi-k3': tokens(2048, 250) },
        }) as never,
      }),
    );
    expect(inside(screen)).toEqual([
      '',
      'Session usage',
      'kimi-code/kimi-for-coding',
      'input 15k  output 54  total 15.1k',
      'kimi-k3',
      'input 2k  output 250  total 2.2k',
      'total',
      'input 17k  output 304  total 17.3k',
      '',
    ]);
    state.ui.stop();
  });

  it('puts each plan limit on rows of its own: the name, the bar with the share, then the reset time', async () => {
    const { state, screen } = await show('Usage', () =>
      usageReportContent({
        contextUsage: 0,
        contextTokens: 0,
        maxContextTokens: 0,
        managedUsage: ready({ rows: [FIVE_HOURS, WEEKLY] }),
      }),
    );
    expect(inside(screen)).toEqual([
      '',
      'Session usage',
      'No token usage recorded yet.',
      '',
      'Plan usage',
      '5h limit',
      '████░░░░░░░░░░░░░░░░  20% used',
      'Resets in 4h 12m',
      '',
      'Weekly limit',
      '████████████░░░░░░░░  62% used',
      'kimi 20% · code 42%',
      'Resets in 6d 3h',
      '',
    ]);
    state.ui.stop();
  });

  it('copies and highlights only the text of a report: no bars, no logo, no indent, and a tab between columns', async () => {
    const { state, vt, screen } = await show('Status', () => statusReportContent(STATUS as never), { copyOnSelect: true });
    const logo = find(screen, '>_ Kimi Code');
    const end = find(screen, 'sess-42');
    pointer(vt, 0, logo.x, logo.y, 'M');
    pointer(vt, 32, end.x + 'sess-42'.length, end.y, 'M');
    pointer(vt, 0, end.x + 'sess-42'.length, end.y, 'm');
    await settle(vt, () => copies.length > 0);
    expect(copies).toEqual([
      [
        'Kimi Code\t(v1.42.0)',
        '',
        'Model\tkimi-k3 (thinking high)',
        'Directory\t/work/kimi',
        'Permissions\tAlways Ask',
        'Plan mode\toff',
        'Session\tsess-42',
      ].join('\n'),
    ]);
    const top = screen.findIndex((row) => row.includes('╭─ Status '));
    const bottom = screen.findIndex((row, y) => y > top && row.includes('╰'));
    const left = screen[top]!.indexOf('╭');
    const right = screen[top]!.lastIndexOf('╮');
    const highlighted = screen
      .slice(top + 1, bottom)
      .map((_, offset) =>
        Array.from({ length: right - left - 1 }, (_, x) => vt.getCell(left + 1 + x, top + 1 + offset))
          .filter((cell) => cell.inverse)
          .map((cell) => cell.chars)
          .join(''),
      )
      .filter((row) => row !== '');
    expect(highlighted.slice(0, 3)).toEqual(['Kimi Code(v1.42.0)', 'Modelkimi-k3 (thinking high)', 'Directory/work/kimi']);
    expect(highlighted.join('')).not.toMatch(/[█░]|>_/);
    state.ui.stop();
  });

  it('copies the numbers of the Usage tab without its bars, and selects nothing from a drag that starts on a bar', async () => {
    const { state, vt, screen } = await show(
      'Usage',
      () =>
        usageReportContent({
          contextUsage: 0.09,
          contextTokens: 21_900,
          maxContextTokens: 256_000,
          managedUsage: ready({ rows: [FIVE_HOURS] }),
        }),
      { copyOnSelect: true },
    );
    for (const glyph of ['█', '░']) {
      const bar = find(screen, glyph);
      pointer(vt, 0, bar.x, bar.y, 'M');
      pointer(vt, 32, bar.x, bar.y + 3, 'M');
      await vt.waitForRender();
      expect(hasSelection(state.ui), glyph).toBe(false);
      expect(inverseRows(vt), glyph).toEqual([]);
      pointer(vt, 0, bar.x, bar.y + 3, 'm');
      await vt.waitForRender();
      expect(copies, glyph).toEqual([]);
    }

    const top = find(screen, 'Context window');
    const end = find(screen, 'Resets in 4h 12m');
    pointer(vt, 0, top.x, top.y, 'M');
    pointer(vt, 32, end.x + 'Resets in 4h 12m'.length, end.y, 'M');
    await vt.waitForRender();
    expect(inverseRows(vt)).toEqual(['Context window', '9%  (21.4k / 250k)', 'Plan usage', '5h limit', '20% used', 'Resets in 4h 12m']);
    pointer(vt, 0, end.x + 'Resets in 4h 12m'.length, end.y, 'm');
    await settle(vt, () => copies.length > 0);
    expect(copies).toEqual([
      ['Context window', '9%  (21.4k / 250k)', '', 'Plan usage', '5h limit', '20% used', 'Resets in 4h 12m'].join('\n'),
    ]);
    state.ui.stop();
  });

  it('copies a whole value or the version of the Status tab on a click, and says it was copied', async () => {
    const { state, vt, screen } = await show('Status', () => statusReportContent(STATUS as never));
    const click = ({ x, y }: { x: number; y: number }) => {
      pointer(vt, 0, x + 1, y, 'M');
      pointer(vt, 0, x + 1, y, 'm');
    };
    click(find(screen, 'sess-42'));
    await settle(vt, shows('Copied!'));
    click(find(screen, '(v1.42.0)'));
    await settle(vt, () => copies.length === 2);
    expect(copies).toEqual(['sess-42', 'v1.42.0']);
    state.ui.stop();
  });

  it('copies only the part of a value a drag went over', async () => {
    const { state, vt, screen } = await show('Status', () => statusReportContent(STATUS as never), { copyOnSelect: true });
    const value = find(screen, '/work/kimi');
    pointer(vt, 0, value.x, value.y, 'M');
    pointer(vt, 32, value.x + '/wor'.length, value.y, 'M');
    pointer(vt, 0, value.x + '/wor'.length, value.y, 'm');
    await settle(vt, shows('Copied!'));
    await vt.waitForRender();
    expect(copies).toEqual(['/work']);
    state.ui.stop();
  });

  it('underlines a value of the Status tab while the pointer is over it, and not its label', async () => {
    const { state, vt, screen } = await show('Status', () => statusReportContent(STATUS as never));
    const value = find(screen, 'sess-42');
    const label = find(screen, 'Session');
    const underlined = ({ x, y }: { x: number; y: number }) => vt.getCell(x, y).underline;
    pointer(vt, 35, value.x + 2, value.y, 'M');
    await settle(vt, () => underlined(value));
    pointer(vt, 35, label.x, label.y, 'M');
    await settle(vt, () => !underlined(value));
    expect(underlined(label)).toBe(false);
    state.ui.stop();
  });

  it('drops the underline of a value whose tab is hidden while the pointer is over it', async () => {
    const { state, vt } = await start(true, { width: 100, height: 40 });
    openReportDialog(domScreen(state), state, {
      tabs: ['Status', 'Usage'],
      pages: [statusReportContent(STATUS as never), [new TextBlock('usage page')]],
    });
    const value = find(await settle(vt, shows('sess-42')), 'sess-42');
    pointer(vt, 35, value.x + 2, value.y, 'M');
    await settle(vt, () => vt.getCell(value.x, value.y).underline);
    vt.sendInput('\t');
    await settle(vt, shows('usage page'));
    pointer(vt, 35, 0, 0, 'M');
    vt.sendInput('\u001B[Z');
    await settle(vt, shows('sess-42'));
    expect(vt.getCell(value.x, value.y).underline).toBe(false);
    state.ui.stop();
  });

  it('wraps a status value too long for its row under the value column, and copies it whole', async () => {
    const workDir = `/work/${'nested/'.repeat(12)}project`;
    const { state, screen } = await show('Status', () => statusReportContent({ ...STATUS, workDir } as never));
    const rows = inside(screen);
    const first = rows.findIndex((row) => row.startsWith('Directory'));
    const valueColumn = rows[first]!.indexOf('/work/');
    const continued = rows.slice(first + 1).findIndex((row) => !row.startsWith(' '.repeat(valueColumn)));
    const wrapped = rows.slice(first, first + 1 + continued).map((row) => row.slice(valueColumn));
    expect(continued).toBeGreaterThan(0);
    expect(wrapped.join('')).toBe(workDir);
    state.ui.stop();
  });

  it('wraps a long MCP error under its server instead of cutting it', async () => {
    const error = 'Timed out after 30000ms while waiting for the server to answer the initialize request';
    const { state, screen } = await show('MCP (2)', () =>
      mcpReportContent(
        ready([
          { name: 'linear', status: 'failed', transport: 'http', toolCount: 0, error },
          { name: 'github', status: 'connected', transport: 'stdio', toolCount: 12 },
        ] as const),
      ),
    );
    const rows = inside(screen);
    expect(rows.slice(1, 5)).toEqual([
      'Servers',
      'Name    Status          Transport  Tools',
      'linear  ✕ failed        http       0 tools',
      expect.stringMatching(/^ {2}error: Timed out/),
    ]);
    expect(rows.join(' ').replaceAll(/\s+/g, ' ')).toContain(`error: ${error}`);
    expect(rows.join('')).not.toContain('…');
    state.ui.stop();
  });

  it('keeps the MCP columns in place when a server starts reconnecting', async () => {
    const servers = [
      { name: 'linear', status: 'failed', transport: 'http', toolCount: 0, error: 'Timed out' },
      { name: 'github', status: 'connected', transport: 'stdio', toolCount: 12 },
    ] as const;
    const before = await show('MCP (2)', () => mcpReportContent(ready(servers)));
    const header = inside(before.screen)[2]!;
    before.state.ui.stop();
    const during = await show('MCP (2)', () => mcpReportContent(ready(servers), true));
    expect(inside(during.screen)[2]).toBe(header);
    during.state.ui.stop();
  });

  it('counts no tools while every server reconnects', async () => {
    const { state, screen } = await show('MCP (2)', () =>
      mcpReportContent(
        ready([
          { name: 'linear', status: 'failed', transport: 'http', toolCount: 0, error: 'Timed out' },
          { name: 'github', status: 'connected', transport: 'stdio', toolCount: 12 },
        ] as const),
        true,
      ),
    );
    const text = inside(screen).join('\n');
    expect(text).toContain('2 reconnecting');
    expect(text).not.toContain('tools available');
    state.ui.stop();
  });

  it('shows only the reason when the server list cannot be loaded', async () => {
    const { state, screen } = await show('MCP', () =>
      mcpReportContent({ state: 'failed', error: 'Timed out after 30000ms' }),
    );
    const text = inside(screen).join('\n');
    expect(text).toContain('Could not load MCP servers: Timed out after 30000ms');
    expect(text).not.toContain('/mcp-config');
    state.ui.stop();
  });
});

describe('/mcp', () => {
  function host(state: TUIState): SlashCommandHost {
    return {
      session: { listMcpServers: async () => [] },
      state,
      showError: (message: string) => {
        throw new Error(message);
      },
    } as unknown as SlashCommandHost;
  }

  it('opens a dialog on the DOM host', async () => {
    const { state, vt } = await start();
    const before = state.transcriptContainer.children.length;
    await showMcpServers(host(state));
    await settle(vt, shows('╭─ MCP '));
    expect(state.transcriptContainer.children).toHaveLength(before);
    state.ui.stop();
  });

  it('adds a card to the transcript in the regular mode', async () => {
    const { state } = await start(false);
    await showMcpServers(host(state));
    expect(state.transcriptContainer.children.at(-1)).toBeInstanceOf(UsagePanelComponent);
    (state.ui as TUI).stop();
  });
});

describe('ReportDialog as an element', () => {
  it('sends tabchange and actioninvoke for what the user does, and nothing for property writes', async () => {
    const { state, vt } = await start();
    const dialog = openReportDialog(domScreen(state), state, {
      tabs: ['One', 'Two', 'Three'],
      pages: [[new TextBlock('page one')], [new TextBlock('page two')], [new TextBlock('page three')]],
    });
    const events: string[] = [];
    dialog.addEventListener('tabchange', ({ detail }) => events.push(`tab ${String(detail.index)}`));
    dialog.addEventListener('actioninvoke', () => events.push('action'));
    dialog.addEventListener('close', () => events.push('close'));

    vt.sendInput('r');
    dialog.selectedTab = 2;
    dialog.actionLabel = 'reload';
    dialog.pages = [[new TextBlock('page one')], [new TextBlock('page two')], [new TextBlock('page 3')]];
    await vt.waitForRender();
    expect(vt.getViewport().join('\n')).toContain('page 3');
    expect(vt.getViewport().join('\n')).toContain('R reload');
    expect(events).toEqual([]);

    for (const key of ['\t', '\u001B[D', 'R']) vt.sendInput(key);
    await vt.waitForRender();
    expect(events).toEqual(['tab 0', 'tab 2', 'action']);
    expect(dialog.selectedTab).toBe(2);
    vt.sendInput('\u001B');
    await vi.waitFor(() => {
      expect(events.at(-1)).toBe('close');
    });
    expect(state.activeDialog).toBeNull();
    state.ui.stop();
  });

  it('paints native hover and active backgrounds on the action button and only invokes on an inside release', async () => {
    const { state, vt } = await start();
    const screen = domScreen(state);
    vt.sendInput('\u001B]11;rgb:1818/1818/1818\u0007');
    vt.sendInput('\u001B[?1;2c');
    await new Promise<void>((resolve) => process.nextTick(resolve));
    screen.renderNow();
    await vt.flush();
    const ran: string[] = [];
    const page = new TextBlock(
      Array.from({ length: 6 }, (_, line) => `report line ${String(line)}`).join('\n'),
    );
    const dialog = openReportDialog(screen, state, {
      title: 'Report',
      pages: [[page]],
      actionLabel: 'reload',
    });
    dialog.addEventListener('actioninvoke', () => ran.push('reload'));
    await settle(vt, shows('R reload'));

    const rows = vt.getViewport();
    const actionY = rows.findIndex((row) => row.includes('R reload'));
    const actionX = rows[actionY]!.indexOf('R reload');
    const offY = rows.findIndex((row) => row.includes('report line 2'));
    const offX = rows[offY]!.indexOf('report line 2');
    const on = { x: actionX, y: actionY };
    const off = { x: offX, y: offY };
    const bgAtAction = (): string => {
      const cell = vt.getCell(on.x, on.y);
      return `${String(cell.bgMode)}:${String(cell.bg)}`;
    };
    const gestures = [
      [35, 'M', on],
      [0, 'M', on],
      [32, 'M', off],
      [32, 'M', on],
      [0, 'm', on],
      [35, 'M', off],
      [35, 'M', on],
      [0, 'M', on],
      [32, 'M', off],
      [0, 'm', off],
      [35, 'M', on],
      [0, 'M', on],
      [0, 'm', on],
    ] as const;

    const looks: string[] = [];
    for (const [code, final, pos] of gestures) {
      vt.sendInput(`\u001B[<${String(code)};${String(pos.x + 1)};${String(pos.y + 1)}${final}`);
      screen.renderNow();
      await vt.flush();
      looks.push(bgAtAction());
    }

    const [hovered, pressed, , , , idle] = looks;
    expect(new Set([hovered, pressed, idle]).size).toBe(3);
    expect(idle).toBe('0:-1');
    expect(looks).toEqual([
      hovered,
      pressed,
      pressed,
      pressed,
      hovered,
      idle,
      hovered,
      pressed,
      pressed,
      idle,
      hovered,
      pressed,
      hovered,
    ]);
    expect(ran).toEqual(['reload', 'reload']);
    state.ui.stop();
  });
});
