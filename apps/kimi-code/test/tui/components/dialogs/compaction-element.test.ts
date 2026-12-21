import {
  resetCapabilitiesCache,
  setCapabilities,
  TuiDomScreen,
  visibleWidth,
  VStack,
} from '@moonshot-ai/pi-tui';
import { AnsiComponentElement, Box, DOM_ELEMENT, type Element } from '@moonshot-ai/pi-tui/dom';
import { VirtualTerminal } from '@moonshot-ai/pi-tui/testing';
import chalk from 'chalk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CompactionComponent } from '#/tui/components/dialogs/compaction';
import { currentTheme, darkColors, lightColors } from '#/tui/theme';
import { documentTheme } from '#/tui/theme/dom-color';

import { enableOsc22CursorCapture } from '../../../helpers/element-parity';

const copiedTexts = vi.hoisted(() => [] as string[]);

vi.mock('#/utils/clipboard/clipboard-text', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#/utils/clipboard/clipboard-text')>()),
  copyTextToClipboard: async (text: string) => {
    copiedTexts.push(text);
    return 'native' as const;
  },
}));

const activeScreens: TuiDomScreen[] = [];
let savedChalkLevel = chalk.level;

beforeEach(() => {
  savedChalkLevel = chalk.level;
  chalk.level = 3;
  setCapabilities({ images: null, trueColor: true, hyperlinks: true });
});

afterEach(() => {
  for (const screen of activeScreens.splice(0)) screen.stop();
  copiedTexts.length = 0;
  vi.useRealTimers();
  vi.unstubAllEnvs();
  resetCapabilitiesCache();
  chalk.level = savedChalkLevel;
  currentTheme.setPalette(darkColors);
});

function hasAnsiElement(root: Element): boolean {
  if (root instanceof AnsiComponentElement) return true;
  return root.children.some(hasAnsiElement);
}

function sgrMouse(code: number, x: number, y: number, final: 'M' | 'm' = 'M'): string {
  return `\u001B[<${String(code)};${String(x + 1)};${String(y + 1)}${final}`;
}

function locateText(vt: VirtualTerminal, needle: string): { readonly x: number; readonly y: number } {
  const rows = vt.getViewport();
  for (let y = 0; y < rows.length; y += 1) {
    const x = rows[y]!.indexOf(needle);
    if (x >= 0) return { x, y };
  }
  throw new Error(`Could not find "${needle}" in viewport:\n${rows.join('\n')}`);
}

async function mountCompaction(
  make: (screen: TuiDomScreen) => CompactionComponent,
  width = 80,
  height = 16,
  copyOnSelect = true,
) {
  const vt = new VirtualTerminal(width, height, { matchVisibleWidth: true });
  const getCursors = enableOsc22CursorCapture(vt);
  const copied: string[] = [];
  const screen = new TuiDomScreen(vt, {
    colorMode: 'truecolor',
    copyOnSelect,
    copySelection: async (text) => {
      copied.push(text);
      copiedTexts.push(text);
      return true;
    },
  });
  activeScreens.push(screen);
  screen.document.theme = documentTheme(currentTheme.palette);
  const component = make(screen);
  screen.setLayoutRoot(new VStack([{ component, basis: 'auto' }]));
  screen.start();
  vt.sendInput('\u001B]11;rgb:1818/1818/1818\u0007');
  vt.sendInput('\u001B[?1;2c');
  await Promise.resolve();
  await Promise.resolve();
  screen.renderNow();
  await vt.flush();
  return { vt, screen, component, copied, getCursors };
}

describe('CompactionComponent DOM element', () => {
  it('blinks bullet Span in-place without clearing active selection and leaves zero timers on dispose', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    const { vt, screen, component, copied } = await mountCompaction(
      (ui) => new CompactionComponent(ui, 'preserve architecture decisions', 'ctrl+s: steer'),
      80,
      12,
      false,
    );

    const rootBox = component[DOM_ELEMENT]();
    expect(rootBox).toBeInstanceOf(Box);
    expect(hasAnsiElement(screen.document.root)).toBe(false);
    expect(vi.getTimerCount()).toBe(1);
    expect(vt.getViewport().join('\n')).toContain('● Compacting context… · Tip: ctrl+s: steer');

    const instPos = locateText(vt, 'preserve architecture decisions');
    vt.sendInput(sgrMouse(0, instPos.x, instPos.y, 'M'));
    vt.sendInput(sgrMouse(32, instPos.x + 31, instPos.y, 'M'));
    vt.sendInput(sgrMouse(0, instPos.x + 31, instPos.y, 'm'));
    screen.renderNow();
    await vt.flush();
    expect(screen.hasActiveSelection()).toBe(true);

    await vi.advanceTimersByTimeAsync(500);
    screen.renderNow();
    await vt.flush();
    expect(component[DOM_ELEMENT]()).toBe(rootBox);
    expect(vt.getViewport().join('\n')).toContain('  Compacting context… · Tip: ctrl+s: steer');
    expect(screen.hasActiveSelection()).toBe(true);

    await vi.advanceTimersByTimeAsync(500);
    screen.renderNow();
    await vt.flush();
    expect(vt.getViewport().join('\n')).toContain('● Compacting context… · Tip: ctrl+s: steer');
    expect(screen.hasActiveSelection()).toBe(true);
    await expect(screen.copyActiveSelectionToClipboard()).resolves.toBe(true);
    expect(copied.at(-1)).toBe('preserve architecture decisions');

    screen.stop();
    activeScreens.length = 0;
    component.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('supports pointer cursor, hover/press background, click expand/collapse, and clean copy without leading spaces', async () => {
    const { vt, screen, component, copied, getCursors } = await mountCompaction(
      (ui) => new CompactionComponent(ui, 'keep failing test logs'),
      90,
      16,
      true,
    );

    const compactingPos = locateText(vt, 'Compacting context…');
    const restWhileRunning = vt.getCell(compactingPos.x, compactingPos.y).bg;
    vt.sendInput(sgrMouse(35, compactingPos.x, compactingPos.y, 'M'));
    screen.renderNow();
    await vt.flush();
    expect(vt.getCell(compactingPos.x, compactingPos.y).bg).toBe(restWhileRunning);

    component.markDone(50_000, 8_200, 'First summary paragraph\nSecond summary paragraph');
    screen.renderNow();
    await vt.flush();

    const headPos = locateText(vt, 'Compaction complete');
    expect(vt.getCell(headPos.x, headPos.y).bg).not.toBe(restWhileRunning);
    expect(getCursors().at(-1)).toBe('pointer');

    vt.sendInput(sgrMouse(0, headPos.x, headPos.y, 'M'));
    screen.renderNow();
    await vt.flush();
    const pressedBg = vt.getCell(headPos.x, headPos.y).bg;
    expect(pressedBg).not.toBe(restWhileRunning);

    vt.sendInput(sgrMouse(0, headPos.x, headPos.y, 'm'));
    screen.renderNow();
    await vt.flush();
    expect(component.isExpanded()).toBe(true);
    const expandedText = vt.getViewport().join('\n');
    expect(expandedText).toContain('Ctrl-O to hide compaction summary');
    expect(expandedText).toContain('First summary paragraph');
    expect(expandedText).toContain('Second summary paragraph');

    vt.sendInput(sgrMouse(0, 0, 0, 'M'));
    vt.sendInput(sgrMouse(32, 89, 10, 'M'));
    vt.sendInput(sgrMouse(0, 89, 10, 'm'));
    screen.renderNow();
    await vt.flush();
    await vi.waitFor(() => expect(copied.length).toBeGreaterThan(0));
    const fullCopy = copied.at(-1)!;
    expect(fullCopy).toContain('Compaction complete (50000 → 8200 tokens)');
    expect(fullCopy).toContain('keep failing test logs');
    expect(fullCopy).toContain('First summary paragraph\nSecond summary paragraph');
    expect(fullCopy).not.toContain('●');
    expect(fullCopy).not.toContain('Ctrl-O');
    expect(
      fullCopy
        .split('\n')
        .filter((line) => line.length > 0)
        .some((line) => line.startsWith(' ')),
    ).toBe(false);

    vt.sendInput(sgrMouse(0, headPos.x, headPos.y, 'M'));
    vt.sendInput(sgrMouse(0, headPos.x, headPos.y, 'm'));
    screen.renderNow();
    await vt.flush();
    expect(component.isExpanded()).toBe(false);
    expect(vt.getViewport().join('\n')).not.toContain('First summary paragraph');
    component.dispose();
  });

  it('wraps cleanly across widths 80, 40, and 20 and responds to theme switches', async () => {
    for (const width of [80, 40, 20]) {
      const { vt, screen, component } = await mountCompaction(
        (ui) => new CompactionComponent(ui, 'retain recent diffs'),
        width,
        16,
      );
      component.markDone(1200, 300, 'Summary body across narrow columns');
      component.setExpanded(true);
      screen.renderNow();
      await vt.flush();

      for (const row of vt.getViewport()) {
        expect(visibleWidth(row.trimEnd())).toBeLessThanOrEqual(width);
      }
      expect(vt.getViewport().join('\n')).toContain('Compaction');

      const pos = locateText(vt, 'Compaction');
      const darkFg = vt.getCell(pos.x, pos.y).fg;
      currentTheme.setPalette(lightColors);
      screen.document.theme = documentTheme(currentTheme.palette);
      screen.renderNow();
      await vt.flush();
      expect(vt.getCell(pos.x, pos.y).fg).not.toBe(darkFg);
      currentTheme.setPalette(darkColors);

      component.dispose();
      screen.stop();
    }
  });
});
