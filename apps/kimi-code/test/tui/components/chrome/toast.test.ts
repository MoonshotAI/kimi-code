import { parseColor, Text, TuiDomScreen, type TuiAltScreen } from '@moonshot-ai/pi-tui';
import { TextBlock } from '@moonshot-ai/pi-tui/dom';
import { VirtualTerminal } from '@moonshot-ai/pi-tui/testing';
import chalk from 'chalk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Toast } from '#/tui/components/chrome/toast';
import { CopyText, openReportDialog } from '#/tui/components/dialogs/report-dialog';
import { currentTheme } from '#/tui/theme';
import { contrastingTextColor } from '#/tui/theme/color-mix';
import { documentTheme } from '#/tui/theme/dom-color';
import { createInteractiveTui } from '#/tui/tui-renderer';

const clipboardText = vi.hoisted(() => ({
  copyTextToClipboard: vi.fn<(text: string) => Promise<'native' | 'osc52'>>(async () => 'native'),
}));
vi.mock('#/utils/clipboard/clipboard-text', () => clipboardText);

const WIDTH = 60;
const HEIGHT = 8;
const FAILURE = 'Clipboard unavailable: install `xclip` or `xsel`, or check X11 access';

interface Side {
  readonly vt: VirtualTerminal;
  readonly host: TuiAltScreen | TuiDomScreen;
}

function fullscreen(tuiDom: boolean): Side {
  const vt = new VirtualTerminal(WIDTH, HEIGHT);
  const host = createInteractiveTui({
    mode: 'fullscreen',
    tuiDom,
    terminal: vt,
    copyOnSelect: true,
    getUi: () => host,
  }) as TuiAltScreen | TuiDomScreen;
  const lines = Array.from({ length: HEIGHT }, (_, row) => `line ${row} ${'x'.repeat(40)}`);
  host.setLayoutRoot(new Text(lines.join('\n'), 0, 0));
  if (host instanceof TuiDomScreen) host.document.theme = documentTheme(currentTheme.palette);
  host.start();
  return { vt, host };
}

function domHost({ host }: Side): TuiDomScreen {
  if (!(host instanceof TuiDomScreen)) throw new Error('the DOM host was not created');
  return host;
}

function cells(vt: VirtualTerminal) {
  return Array.from({ length: HEIGHT }, (_, y) => Array.from({ length: WIDTH }, (_, x) => vt.getCell(x, y)));
}

function screenText(vt: VirtualTerminal): string[] {
  return cells(vt).map((row) => row.map((cell) => cell.chars).join(''));
}

function noticeText(vt: VirtualTerminal): string[] {
  return cells(vt).map((row) =>
    row
      .filter((cell) => cell.inverse || cell.bgMode !== 0)
      .map((cell) => cell.chars)
      .join(''),
  );
}

function noticeColumns(vt: VirtualTerminal): number[][] {
  return cells(vt).map((row) =>
    row.flatMap((cell, x) => (cell.inverse || cell.bgMode !== 0 ? [x] : [])),
  );
}

function toasts(host: TuiDomScreen): string[] {
  return host.document.root.children
    .filter((child) => child instanceof Toast)
    .map((toast) => toast.children.map((child) => (child instanceof TextBlock ? child.textContent : '')).join(''));
}

function rgb(color: string): number {
  const parsed = parseColor(color);
  if (parsed?.kind !== 'rgb') throw new Error(`${color} is not an RGB color`);
  return (parsed.r << 16) | (parsed.g << 8) | parsed.b;
}

function selectFirstWord(vt: VirtualTerminal, row: number): void {
  vt.sendInput(`\u001B[<0;1;${row + 1}M`);
  vt.sendInput(`\u001B[<32;5;${row + 1}M`);
  vt.sendInput(`\u001B[<0;5;${row + 1}m`);
}

function failCopies(): void {
  clipboardText.copyTextToClipboard.mockImplementation(async () => {
    throw new Error(FAILURE);
  });
}

let chalkLevel = chalk.level;

beforeEach(() => {
  chalkLevel = chalk.level;
  chalk.level = 3;
});

afterEach(() => {
  chalk.level = chalkLevel;
  vi.useRealTimers();
  clipboardText.copyTextToClipboard.mockReset();
  clipboardText.copyTextToClipboard.mockImplementation(async () => 'native');
});

describe('copy toast', () => {
  it('shows each copy on TuiDomScreen in a toast with the text, the place and the time TuiAltScreen flashes it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const alt = fullscreen(false);
    const dom = fullscreen(true);
    const sides = [alt, dom];
    const step = async (ms: number, act: (side: Side) => void = () => {}) => {
      for (const side of sides) act(side);
      await vi.advanceTimersByTimeAsync(ms);
      for (const side of sides) side.host.renderNow();
      const flushed = Promise.all(sides.map((side) => side.vt.flush()));
      await vi.advanceTimersByTimeAsync(1);
      await flushed;
      expect(screenText(dom.vt)).toEqual(screenText(alt.vt));
      expect(noticeColumns(dom.vt).slice(0, 3)).toEqual(noticeColumns(alt.vt).slice(0, 3));
      return noticeText(dom.vt).slice(0, 3);
    };

    const failure = ` ${FAILURE} `.slice(0, WIDTH);
    expect(await step(0)).toEqual(['', '', '']);
    expect(await step(0, ({ vt }) => selectFirstWord(vt, 3))).toEqual([' Copied! ', '', '']);
    failCopies();
    expect(await step(0, ({ vt }) => selectFirstWord(vt, 4))).toEqual([' Copied! ', failure, '']);
    clipboardText.copyTextToClipboard.mockImplementation(async () => 'osc52');
    expect(await step(0, ({ vt }) => selectFirstWord(vt, 5))).toEqual([' Copied! ', failure, ' Copied via terminal ']);
    expect(await step(990)).toEqual([' Copied! ', failure, ' Copied via terminal ']);
    expect(await step(10)).toEqual([failure, ' Copied via terminal ', '']);
    expect(await step(3980)).toEqual([failure, ' Copied via terminal ', '']);
    expect(await step(20)).toEqual(['', '', '']);
    for (const side of sides) side.host.stop();
  });

  it('paints a toast in the primary color of the theme', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const side = fullscreen(true);
    const host = domHost(side);
    host.renderNow();
    selectFirstWord(side.vt, 3);
    await vi.advanceTimersByTimeAsync(0);
    expect(toasts(host)).toEqual([' Copied! ']);
    host.renderNow();
    const flushed = side.vt.flush();
    await vi.advanceTimersByTimeAsync(1);
    await flushed;
    const toastCells = cells(side.vt)[0]!.slice(WIDTH - ' Copied! '.length);
    const { palette } = currentTheme;
    expect(toastCells.map((cell) => cell.chars).join('')).toBe(' Copied! ');
    for (const cell of toastCells) {
      expect({ inverse: cell.inverse, bgMode: cell.bgMode, bg: cell.bg, fgMode: cell.fgMode, fg: cell.fg }).toEqual({
        inverse: false,
        bgMode: 3,
        bg: rgb(palette.primary),
        fgMode: 3,
        fg: rgb(contrastingTextColor(palette.primary)),
      });
    }
    host.stop();
  });

  it('keeps a toast for a second after a copy, and for five seconds after a failed copy or one through the terminal', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const side = fullscreen(true);
    const host = domHost(side);
    host.renderNow();

    selectFirstWord(side.vt, 3);
    await vi.advanceTimersByTimeAsync(0);
    expect(clipboardText.copyTextToClipboard).toHaveBeenLastCalledWith('line');
    expect(toasts(host)).toEqual([' Copied! ']);
    await vi.advanceTimersByTimeAsync(999);
    expect(toasts(host)).toEqual([' Copied! ']);
    await vi.advanceTimersByTimeAsync(1);
    expect(toasts(host)).toEqual([]);

    failCopies();
    selectFirstWord(side.vt, 4);
    await vi.advanceTimersByTimeAsync(4999);
    expect(toasts(host)).toEqual([` ${FAILURE} `]);
    await vi.advanceTimersByTimeAsync(1);
    expect(toasts(host)).toEqual([]);

    clipboardText.copyTextToClipboard.mockImplementation(async () => 'osc52');
    selectFirstWord(side.vt, 5);
    await vi.advanceTimersByTimeAsync(4999);
    expect(toasts(host)).toEqual([' Copied via terminal ']);
    await vi.advanceTimersByTimeAsync(1);
    expect(toasts(host)).toEqual([]);
    host.stop();
  });

  it('stacks the toast of a second copy under the first, and moves it up when the first one goes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const side = fullscreen(true);
    const host = domHost(side);
    host.renderNow();
    const rows = () =>
      host.document.root.children.filter((child) => child instanceof Toast).map((toast) => toast.style.top);

    selectFirstWord(side.vt, 3);
    await vi.advanceTimersByTimeAsync(500);
    selectFirstWord(side.vt, 4);
    await vi.advanceTimersByTimeAsync(0);
    expect(toasts(host)).toEqual([' Copied! ', ' Copied! ']);
    expect(rows()).toEqual([0, 1]);
    await vi.advanceTimersByTimeAsync(500);
    expect(rows()).toEqual([0]);
    await vi.advanceTimersByTimeAsync(500);
    expect(toasts(host)).toEqual([]);
    host.stop();
  });

  it('counts its time again when it is put back, and leaves the other toasts in place when removed early', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const side = fullscreen(true);
    const host = domHost(side);
    const { root } = host.document;
    const first = new Toast({ message: 'first', duration: 1000 });
    const second = new Toast({ message: 'second', duration: 3000 });
    root.append(first, second);
    expect([first.style.top, second.style.top]).toEqual([0, 1]);

    await vi.advanceTimersByTimeAsync(600);
    first.remove();
    expect(second.style.top).toBe(0);
    await vi.advanceTimersByTimeAsync(600);
    expect(toasts(host)).toEqual([' second ']);

    root.append(first);
    expect([second.style.top, first.style.top]).toEqual([0, 1]);
    await vi.advanceTimersByTimeAsync(999);
    expect(toasts(host)).toEqual([' second ', ' first ']);
    await vi.advanceTimersByTimeAsync(1);
    expect(toasts(host)).toEqual([' second ']);
    host.stop();
  });

  it('shows a new message and counts a new duration while it is up', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const side = fullscreen(true);
    const host = domHost(side);
    const toast = new Toast();
    expect([toast.message, toast.duration]).toEqual(['', 1000]);
    toast.message = 'Saving';
    host.document.root.append(toast);
    await vi.advanceTimersByTimeAsync(900);
    toast.message = 'Saved';
    toast.duration = 500;
    expect(toasts(host)).toEqual([' Saved ']);
    await vi.advanceTimersByTimeAsync(499);
    expect(toast.isConnected).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(toast.isConnected).toBe(false);
    host.stop();
  });

  it('says a value of a report was copied in a toast over the dialog', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const side = fullscreen(true);
    const host = domHost(side);
    const { vt } = side;
    const draw = async () => {
      host.renderNow();
      const flushed = vt.flush();
      await vi.advanceTimersByTimeAsync(1);
      await flushed;
    };
    const dialog = openReportDialog(
      host,
      { activeDialog: null },
      { title: 'Report', pages: [[new CopyText({ text: 'copy me' })]] },
    );
    await draw();
    const y = vt.getViewport().findIndex((row) => row.includes('copy me'));
    const x = vt.getViewport()[y]!.indexOf('copy me');
    vt.sendInput(`\u001B[<0;${x + 2};${y + 1}M`);
    vt.sendInput(`\u001B[<0;${x + 2};${y + 1}m`);

    await vi.advanceTimersByTimeAsync(0);
    expect(toasts(host)).toEqual([' Copied! ']);
    expect(clipboardText.copyTextToClipboard).toHaveBeenLastCalledWith('copy me');
    expect(host.document.root.children.at(-1)).toBeInstanceOf(Toast);
    await draw();
    expect(noticeText(vt)[0]).toBe(' Copied! ');
    expect(vt.getViewport()[0]!.slice(WIDTH - ' Copied! '.length)).toBe(' Copied! ');
    dialog.close();
    host.stop();
  });
});
