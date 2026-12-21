import { TuiAltScreen, TuiDomScreen, type Terminal } from '@moonshot-ai/pi-tui';
import { VirtualTerminal } from '@moonshot-ai/pi-tui/testing';
import { describe, expect, it, vi } from 'vitest';

import {
  ApprovalPreviewViewer,
  type ApprovalPreviewBlock,
} from '#/tui/components/dialogs/approval-preview';
import { currentTheme } from '#/tui/theme';
import { documentTheme } from '#/tui/theme/dom-color';
const ANSI_SGR = /\[[0-9;]*m/g;
function strip(text: string): string {
  return text.replaceAll(ANSI_SGR, '');
}

function fakeTerminal(rows: number, columns = 120): Terminal {
  return {
    start: () => {},
    stop: () => {},
    drainInput: () => Promise.resolve(),
    write: () => {},
    get columns() {
      return columns;
    },
    get rows() {
      return rows;
    },
    get kittyProtocolActive() {
      return false;
    },
    moveBy: () => {},
    hideCursor: () => {},
    showCursor: () => {},
    clearLine: () => {},
    clearFromCursor: () => {},
    clearScreen: () => {},
    setTitle: () => {},
    setProgress: () => {},
    setProgramStatus: () => {},
  };
}

function makeViewer(opts: {
  block: ApprovalPreviewBlock;
  rows?: number;
  columns?: number;
  onClose?: () => void;
}): ApprovalPreviewViewer {
  return new ApprovalPreviewViewer(
    {
      block: opts.block,
      onClose: opts.onClose ?? (() => {}),
    },
    fakeTerminal(opts.rows ?? 24, opts.columns ?? 100),
  );
}

describe('ApprovalPreviewViewer', () => {
  it('fills exactly terminal.rows lines', () => {
    const lines: string[] = [];
    for (let i = 1; i <= 50; i++) lines.push(`line ${String(i)}`);
    const viewer = makeViewer({
      block: { type: 'file_content', path: 'src/big.ts', content: lines.join('\n') },
      rows: 24,
    });
    expect(viewer.render(100).length).toBe(24);
  });

  it('reveals later lines of a long file_content after PageDown', () => {
    const lines: string[] = [];
    for (let i = 1; i <= 200; i++) lines.push(`row-${String(i)}`);
    const viewer = makeViewer({
      block: { type: 'file_content', path: 'src/big.ts', content: lines.join('\n') },
      rows: 24,
    });

    const initial = strip(viewer.render(100).join('\n'));
    expect(initial).toContain('row-1');
    expect(initial).not.toContain('row-150');

    viewer.handleInput('[6~');
    viewer.handleInput('[6~');
    viewer.handleInput('[6~');

    const scrolled = strip(viewer.render(100).join('\n'));
    expect(scrolled).not.toContain('row-1\n');
    expect(scrolled).toMatch(/row-\d{2,}/);
  });

  it('scrolls to the end with G and back to the top with g', () => {
    const lines: string[] = [];
    for (let i = 1; i <= 100; i++) lines.push(`L${String(i)}`);
    const viewer = makeViewer({
      block: { type: 'file_content', path: 'src/x.ts', content: lines.join('\n') },
      rows: 20,
    });

    viewer.handleInput('G');
    const atEnd = strip(viewer.render(100).join('\n'));
    expect(atEnd).toContain('L100');

    viewer.handleInput('g');
    const atTop = strip(viewer.render(100).join('\n'));
    expect(atTop).toContain('L1');
    expect(atTop).not.toContain('L100');
  });

  it.each([
    ['escape', ''],
    ['ctrl+e', ''],
    ['q', 'q'],
  ])('%s closes the viewer', (_label, key) => {
    let closed = 0;
    const viewer = makeViewer({
      block: { type: 'file_content', path: 'a.ts', content: 'x' },
      onClose: () => closed++,
    });
    viewer.handleInput(key);
    expect(closed).toBe(1);
  });

  it('renders a diff block with +N -M header and both sides of the hunk', () => {
    const viewer = makeViewer({
      block: {
        type: 'diff',
        path: 'src/foo.ts',
        old_text: 'alpha\nbeta\ngamma',
        new_text: 'alpha\nBETA\ngamma',
      },
      rows: 24,
    });

    const text = strip(viewer.render(100).join('\n'));
    expect(text).toContain('src/foo.ts');
    expect(text).toContain('+1');
    expect(text).toContain('-1');
    expect(text).toContain('beta');
    expect(text).toContain('BETA');
  });

  it('shows surrounding context lines for a diff block', () => {
    const viewer = makeViewer({
      block: {
        type: 'diff',
        path: 'src/foo.ts',
        old_text: ['before1', 'before2', 'old', 'after1', 'after2'].join('\n'),
        new_text: ['before1', 'before2', 'new', 'after1', 'after2'].join('\n'),
      },
      rows: 24,
    });

    const text = strip(viewer.render(100).join('\n'));
    expect(text).toContain('before1');
    expect(text).toContain('before2');
    expect(text).toContain('old');
    expect(text).toContain('new');
    expect(text).toContain('after1');
    expect(text).toContain('after2');
  });

  it('renders deterministically across repeated calls', () => {
    const viewer = makeViewer({
      block: { type: 'file_content', path: 'a.ts', content: 'one\ntwo\nthree' },
    });
    const first = viewer.render(80).join('\n');
    const second = viewer.render(80).join('\n');
    expect(first).toBe(second);
  });

  it('supports fullscreen mouse wheel on body and chrome edges, footer hover, clean diff copy, and cancel click', async () => {
    const prevChalkLevel = (await import('chalk')).default.level;
    (await import('chalk')).default.level = 3;
    let copied = '';
    const onClose = vi.fn();
    const vt = new VirtualTerminal(90, 12);
    const ui = new TuiAltScreen(vt, undefined, undefined, {
      copySelection: async (text) => {
        copied = text;
        return true;
      },
    });
    if (ui instanceof TuiDomScreen) {
      ui.document.theme = documentTheme(currentTheme.palette);
    }
    const content = Array.from({ length: 40 }, (_, i) => `preview-line-${String(i + 1)}`).join('\n');
    const viewer = new ApprovalPreviewViewer(
      {
        block: { type: 'file_content', path: 'src/demo.ts', content },
        onClose,
        requestRender: () => {
          ui.requestRender();
        },
      },
      vt,
    );
    ui.setLayoutRoot(viewer);
    ui.start();
    if (ui instanceof TuiDomScreen) {
      vt.sendInput('\u001B]11;rgb:1818/1818/1818\u0007');
      vt.sendInput('\u001B[?1;2c');
    }
    ui.setFocus(viewer);
    await vt.waitForRender();
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 500);
    try {
      let screen = vt.getViewport().map(strip);
      expect(screen.join('\n')).toContain('preview-line-1');
      expect(screen.at(-1)).toContain('1-8 / 40');

      vt.sendInput('\u001B[<65;10;1M');
      vt.sendInput('\u001B[<65;10;2M');
      vt.sendInput('\u001B[<65;10;12M');
      await vt.waitForRender();
      screen = vt.getViewport().map(strip);
      expect(screen.join('\n')).toContain('preview-line-4');
      expect(screen.at(-1)).toContain('4-11 / 40');

      vt.sendInput('\u001B[<0;4;3M');
      vt.sendInput('\u001B[<32;25;4M');
      vt.sendInput('\u001B[<0;25;4m');
      await vt.waitForRender();
      expect(copied).not.toContain('│');
      expect(copied).toContain('preview-line-4');

      const footerLine = screen.at(-1)!;
      const cancelCol = footerLine.indexOf('cancel') + 2;
      const idleCancelBg = vt.getCell(cancelCol - 1, 11).bg;
      vt.sendInput(`\u001B[<35;${String(cancelCol)};12M`);
      await vt.waitForRender();
      if (ui instanceof TuiDomScreen) {
        expect(vt.getCell(cancelCol - 1, 11).bg).not.toBe(idleCancelBg);
      } else {
        expect(viewer.render(90).at(-1)).toContain('\u001B[4m');
      }

      vt.sendInput('\u001B[<35;10;5M');
      await vt.waitForRender();
      if (ui instanceof TuiDomScreen) {
        expect(vt.getCell(cancelCol - 1, 11).bg).toBe(idleCancelBg);
      } else {
        expect(viewer.render(90).at(-1)).not.toContain('\u001B[4m');
      }

      vt.sendInput(`\u001B[<0;${String(cancelCol)};12M`);
      vt.sendInput(`\u001B[<0;${String(cancelCol)};12m`);
      await vt.waitForRender();
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally {
      nowSpy.mockRestore();
      ui.stop();
      (await import('chalk')).default.level = prevChalkLevel;
    }
  });
});
