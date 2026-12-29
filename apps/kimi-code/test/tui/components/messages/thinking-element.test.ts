import { TuiDomScreen, VStack, type TUI } from '@moonshot-ai/pi-tui';
import { AnsiComponentElement, DOM_ELEMENT, type Element } from '@moonshot-ai/pi-tui/dom';
import { VirtualTerminal } from '@moonshot-ai/pi-tui/testing';
import chalk from 'chalk';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ThinkingComponent } from '#/tui/components/messages/thinking';
import {
  TRANSCRIPT_GROUP_SWEEP_DURATION_MS,
  TRANSCRIPT_GROUP_SWEEP_START_DELAY_MS,
} from '#/tui/constant/rendering';
import { currentTheme, darkColors, lightColors } from '#/tui/theme';
import { documentTheme } from '#/tui/theme/dom-color';

const defaultChalkLevel = chalk.level;
const SEVEN_LINES = ['line1', 'line2', 'line3', 'line4', 'line5', 'line6', 'line7'].join('\n');
const PARAGRAPH =
  'First the layout is checked so soft wraps rejoin cleanly, then the narrow and wide viewports are compared, and last the markers are kept out of the clipboard.';

function strip(text: string): string {
  return text.replaceAll(/\u001B\[[0-9;]*m/g, '');
}

function hex(red: number, green: number, blue: number): string {
  return `#${[red, green, blue].map((channel) => channel.toString(16).padStart(2, '0')).join('')}`;
}

function lineColors(line: string): string[] {
  return [...line.matchAll(/\u001B\[38;2;(\d+);(\d+);(\d+)m([^\u001B]*)/g)].flatMap(([, red, green, blue, text = '']) =>
    Array.from(text, () => hex(Number(red), Number(green), Number(blue))),
  );
}

function manualFrames(): { ui: TUI; run: (time: number) => void } {
  let next: ((time: number) => void) | undefined;
  const ui = {
    requestRender: () => {},
    requestAnimationFrame: (callback: (time: number) => void) => {
      next = callback;
      return 1;
    },
    cancelAnimationFrame: () => {
      next = undefined;
    },
  } as unknown as TUI;
  return {
    ui,
    run: (time) => {
      const callback = next;
      next = undefined;
      callback?.(time);
    },
  };
}

async function mount(thinking: ThinkingComponent, columns = 40, rows = 14) {
  const copied: string[] = [];
  const terminal = new VirtualTerminal(columns, rows);
  const screen = new TuiDomScreen(terminal, {
    colorMode: 'truecolor',
    copySelection: async (text) => {
      copied.push(text);
      return true;
    },
  });
  screen.document.theme = documentTheme(currentTheme.palette);
  screen.setLayoutRoot(new VStack([{ component: thinking, basis: 'auto' }]));
  screen.start();
  const paint = async (): Promise<string[]> => {
    screen.renderNow();
    await terminal.flush();
    return terminal.getViewport().map((row) => strip(row).trimEnd());
  };
  await paint();
  return { terminal, screen, copied, paint };
}

function linesOf(thinking: ThinkingComponent, width: number): string[] {
  return thinking.render(width).map((line) => strip(line).trimEnd());
}

function shown(rows: readonly string[]): string[] {
  let end = rows.length;
  while (end > 0 && rows[end - 1] === '') end--;
  return rows.slice(0, end);
}

function titleColors(terminal: VirtualTerminal, columns: number): string[] {
  return Array.from({ length: columns }, (_, x) => {
    const cell = terminal.getCell(x, 1);
    return hex((cell.fg >> 16) & 0xff, (cell.fg >> 8) & 0xff, cell.fg & 0xff);
  });
}

function descendants(element: Element): Element[] {
  return [element, ...element.children.flatMap(descendants)];
}

afterEach(() => {
  chalk.level = defaultChalkLevel;
  currentTheme.setPalette(darkColors);
  currentTheme.setTerminalBackground(undefined);
});

describe('ThinkingComponent on TuiDomScreen', () => {
  it('shows the last two rows of a live thought under its title, and every row once expanded', async () => {
    const thinking = new ThinkingComponent(SEVEN_LINES, true, 'live');
    const { screen, paint } = await mount(thinking);
    try {
      expect(shown(await paint())).toEqual(['', '● Thinking', '  line6', '  line7']);
      expect(shown(await paint())).toEqual(linesOf(thinking, 40));

      thinking.setText(`${SEVEN_LINES}\nline8\n\n`);
      expect(shown(await paint())).toEqual(['', '● Thinking', '  line7', '  line8']);
      expect(thinking.hasHiddenContent()).toBe(true);

      thinking.setExpanded(true);
      const expanded = shown(await paint());
      expect(expanded).toEqual(['', '● Thinking', ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => `  line${String(n)}`)]);
      expect(expanded).toEqual(linesOf(thinking, 40));
    } finally {
      screen.stop();
    }
  });

  it('folds a finished thought to two rows and counts the others, recounting them in the frame that changes the width', async () => {
    const thinking = new ThinkingComponent(PARAGRAPH, true, 'finalized');
    const { terminal, screen, paint } = await mount(thinking);
    try {
      const at40 = shown(await paint());
      expect(at40).toEqual(linesOf(thinking, 40));
      expect(at40).toHaveLength(4);
      expect(at40[1]).toMatch(/^● First/);
      expect(at40[3]).toBe('  … (3 more lines, ctrl+o to expand)');
      expect(thinking.hasHiddenContent()).toBe(true);

      terminal.resize(30, 14);
      const at30 = shown(await paint());
      expect(at30).toEqual(linesOf(thinking, 30));
      expect(at30[3]).toBe('  … (4 more lines, ctrl+o to …');

      thinking.setExpanded(true);
      const expanded = shown(await paint());
      expect(expanded).toEqual(linesOf(thinking, 30));
      expect(expanded).toHaveLength(7);
      expect(expanded.join('\n')).not.toContain('ctrl+o');

      thinking.setExpanded(false);
      expect(shown(await paint())).toEqual(at30);
    } finally {
      screen.stop();
    }
  });

  it('shows a finished thought of three rows whole, since its hint would take the row it saves', async () => {
    const thinking = new ThinkingComponent('line1\nline2\nline3', true, 'finalized');
    const { screen, paint } = await mount(thinking);
    try {
      expect(shown(await paint())).toEqual(['', '● line1', '  line2', '  line3']);
      expect(thinking.hasHiddenContent()).toBe(false);
    } finally {
      screen.stop();
    }
  });

  it('keeps a selection in a live thought while more of it streams in', async () => {
    const thinking = new ThinkingComponent('first line of reasoning', true, 'live');
    thinking.setExpanded(true);
    const { terminal, screen, copied, paint } = await mount(thinking);
    try {
      expect(shown(await paint())).toEqual(['', '● Thinking', '  first line of reasoning']);
      terminal.sendInput('\u001B[<0;3;3M');
      terminal.sendInput('\u001B[<32;12;3M');
      terminal.sendInput('\u001B[<0;12;3m');
      await terminal.waitForRender();
      expect(copied).toEqual(['first line']);
      expect(screen.hasActiveSelection()).toBe(true);

      thinking.setText('first line of reasoning\nsecond line');
      const rows = shown(await paint());
      expect(rows.slice(1)).toEqual(['● Thinking', '  first line of reasoning', '  second line']);
      expect(screen.hasActiveSelection()).toBe(true);
      await screen.copyActiveSelectionToClipboard();
      expect(copied).toEqual(['first line', 'first line']);
      expect(Array.from({ length: 12 }, (_, x) => terminal.getCell(x, 2).inverse)).toEqual(
        Array.from({ length: 12 }, (_, x) => x >= 2 && x < 12),
      );
    } finally {
      screen.stop();
    }
  });

  it('paints the live title sweep in the colors of the line renderer, and in the new theme in the frame that switches it', async () => {
    chalk.level = 3;
    const frames = manualFrames();
    const startedAt = performance.now();
    const now = vi.spyOn(performance, 'now').mockReturnValue(startedAt);
    const thinking = new ThinkingComponent('step', true, 'live', frames.ui);
    now.mockRestore();
    const { terminal, screen, paint } = await mount(thinking);
    try {
      frames.run(startedAt + TRANSCRIPT_GROUP_SWEEP_START_DELAY_MS + TRANSCRIPT_GROUP_SWEEP_DURATION_MS / 2);
      await paint();
      const swept = titleColors(terminal, 10);
      expect(swept).toEqual(lineColors(thinking.render(40)[1] ?? ''));
      expect(new Set(swept).size).toBeGreaterThan(2);

      currentTheme.setPalette(lightColors);
      currentTheme.setTerminalBackground('#FFFFFF');
      screen.document.theme = documentTheme(lightColors);
      thinking.invalidate();
      await paint();
      const light = titleColors(terminal, 10);
      expect(light).toEqual(lineColors(thinking.render(40)[1] ?? ''));
      expect(light).not.toEqual(swept);

      frames.run(startedAt + TRANSCRIPT_GROUP_SWEEP_START_DELAY_MS + TRANSCRIPT_GROUP_SWEEP_DURATION_MS * 2);
      await paint();
      expect(new Set(titleColors(terminal, 10))).toEqual(new Set(['#767676']));
    } finally {
      screen.stop();
    }
  });

  it('repaints the live title of a light theme in the next frame once the terminal reports a new background', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    chalk.level = 3;
    currentTheme.setPalette(lightColors);
    currentTheme.setTerminalBackground('#FFFFFF');
    const startedAt = performance.now();
    const gap = startedAt + TRANSCRIPT_GROUP_SWEEP_START_DELAY_MS + TRANSCRIPT_GROUP_SWEEP_DURATION_MS * 2;
    const live = (frames: ReturnType<typeof manualFrames>): ThinkingComponent => {
      const now = vi.spyOn(performance, 'now').mockReturnValue(startedAt);
      const thinking = new ThinkingComponent('step', true, 'live', frames.ui);
      now.mockRestore();
      return thinking;
    };
    const frames = manualFrames();
    const { terminal, screen, paint } = await mount(live(frames));
    try {
      frames.run(gap);
      await paint();
      const onWhite = titleColors(terminal, 10);

      currentTheme.setTerminalBackground('#E4E4E4');
      frames.run(gap + 16);
      await paint();
      expect(titleColors(terminal, 10)).toEqual(lineColors(live(manualFrames()).render(40)[1] ?? ''));
      expect(titleColors(terminal, 10)).not.toEqual(onWhite);
    } finally {
      screen.stop();
      vi.useRealTimers();
    }
  });

  it('builds every form from elements, with no lines of components inside', async () => {
    const live = new ThinkingComponent(SEVEN_LINES, true, 'live');
    const folded = new ThinkingComponent(PARAGRAPH, true, 'finalized');
    const opened = new ThinkingComponent(SEVEN_LINES, true, 'finalized');
    opened.setFinishedForm({ kind: 'opened', title: 'Thought for 5s' });
    for (const thinking of [live, folded, opened]) {
      const { screen } = await mount(thinking);
      try {
        expect(descendants(thinking[DOM_ELEMENT]()).filter((element) => element instanceof AnsiComponentElement)).toEqual([]);
      } finally {
        screen.stop();
      }
    }
    expect(descendants(folded.rowDetailElement()).filter((element) => element instanceof AnsiComponentElement)).toEqual(
      [],
    );
  });

  it('measures what an old host hides at the width it last rendered', () => {
    const thinking = new ThinkingComponent(PARAGRAPH, true, 'finalized');
    thinking.render(200);
    expect(thinking.hasHiddenContent()).toBe(false);
    thinking.render(40);
    expect(thinking.hasHiddenContent()).toBe(true);
  });
});
