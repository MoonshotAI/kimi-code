import {
  ANIMATION_FRAME_INTERVAL_MS,
  AnimationFrameScheduler,
  Spacer,
  TuiDomScreen,
  type Component,
  type TUI,
} from '@moonshot-ai/pi-tui';
import { DOM_ELEMENT, renderElementToAnsiLines, Span, TextBlock, type Element } from '@moonshot-ai/pi-tui/dom';
import { VirtualTerminal } from '@moonshot-ai/pi-tui/testing';
import chalk from 'chalk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MoonLoader } from '#/tui/components/chrome/moon-loader';
import { ActivityPaneComponent, LastTurnSummary } from '#/tui/components/panes/activity-pane';
import { MOON_LOADER_FRAME_MS } from '#/tui/constant/rendering';
import { currentTheme, darkColors, lightColors } from '#/tui/theme';
import { documentTheme } from '#/tui/theme/dom-color';
import { instant, type TurnFacts } from '#/tui/utils/turn-timeline';

import {
  copyRows,
  expectSameBothWays,
  settle,
  showOnDomHost,
  type Screen,
  type Shown,
} from '../../../helpers/element-parity';

const copies = vi.hoisted(() => [] as string[]);

vi.mock('#/utils/clipboard/clipboard-text', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#/utils/clipboard/clipboard-text')>()),
  copyTextToClipboard: async (text: string) => {
    copies.push(text);
    return 'native' as const;
  },
}));

function asShown(component: Component): Shown {
  return Object.assign(component, { focused: false });
}

function asLegacyComponent(component: Component): Shown {
  return {
    focused: false,
    render: (width) => component.render(width),
    invalidate: () => component.invalidate(),
  };
}

function findSpans(root: Element): Span[] {
  const spans: Span[] = [];
  const visit = (node: Element): void => {
    if (node instanceof Span) {
      spans.push(node);
      for (const child of node.children) visit(child);
      return;
    }
    if (node instanceof TextBlock) {
      for (const child of node.children) visit(child);
      return;
    }
    for (const child of node.children) visit(child);
  };
  visit(root);
  return spans;
}

function createTrackingUi(): {
  readonly ui: TUI;
  readonly activeHandles: Set<number>;
  readonly maxConcurrentHandles: () => number;
  readonly requestRender: ReturnType<typeof vi.fn>;
} {
  const scheduler = new AnimationFrameScheduler();
  const activeHandles = new Set<number>();
  let peak = 0;
  const requestRender = vi.fn();
  const ui = {
    requestRender,
    requestAnimationFrame: (callback: (time: number) => void) => {
      const handle = scheduler.requestAnimationFrame((time) => {
        activeHandles.delete(handle);
        callback(time);
      });
      activeHandles.add(handle);
      peak = Math.max(peak, activeHandles.size);
      return handle;
    },
    cancelAnimationFrame: (handle: number) => {
      activeHandles.delete(handle);
      scheduler.cancelAnimationFrame(handle);
    },
  } as unknown as TUI;
  return { ui, activeHandles, maxConcurrentHandles: () => peak, requestRender };
}

let chalkLevel = chalk.level;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-01-01T12:00:00Z'));
  chalkLevel = chalk.level;
  chalk.level = 3;
});

afterEach(() => {
  copies.length = 0;
  vi.useRealTimers();
  chalk.level = chalkLevel;
  currentTheme.setPalette(darkColors);
});

describe('ActivityPaneComponent, MoonLoader, and LastTurnSummary DOM elements', () => {
  it('matches legacy ActivityPane + MoonLoader cell-for-cell across 120, 80, 56, and 36 columns', async () => {
    const loaders: MoonLoader[] = [];
    const detail = '429 · rate limited · retrying automatically after backoff window expires';
    const tip = 'ctrl+s: steer mid-turn';

    for (const width of [120, 80, 56, 36]) {
      let domPane: ActivityPaneComponent | undefined;
      await expectSameBothWays(
        (_record, linesOnly) => {
          const { ui } = createTrackingUi();
          const loader = new MoonLoader(
            ui,
            'braille',
            (s) => currentTheme.fg('primary', s),
            'Working for 5s',
          );
          loader.stop();
          loaders.push(loader);
          const pane = new ActivityPaneComponent({
            mode: 'waiting',
            spinner: loader,
            tip,
            detail,
          });
          if (!linesOnly) domPane = pane;
          return linesOnly ? asLegacyComponent(pane) : asShown(pane);
        },
        [
          (screen) => {
            expect(domPane?.[DOM_ELEMENT]().isConnected).toBe(true);
            const joined = screen.vt.getViewport().join('\n');
            expect(joined.includes('Tip: ctrl+s: steer mid-turn')).toBe(width >= 56);
            expect(joined).toContain('Working for 5s');
          },
        ],
        {
          width,
          height: 20,
          mount: (state, shown) => {
            state.activityContainer.addChild(shown);
            state.ui.setFocus(state.editor);
          },
        },
      );
    }
    for (const loader of loaders) loader.stop();
  });

  it('repaints MoonLoader and ActivityPane detail colors live on theme switch', async () => {
    const { ui } = createTrackingUi();
    const loader = new MoonLoader(
      ui,
      'braille',
      (s) => currentTheme.fg('primary', s),
      'Working…',
    );
    loader.stop();
    const pane = new ActivityPaneComponent({
      mode: 'waiting',
      spinner: loader,
      tip: 'ctrl+s: steer mid-turn',
      detail: '429 · rate limited',
    });
    const screen = await showOnDomHost(asShown(pane), {
      width: 100,
      height: 16,
      mount: (state) => {
        state.activityContainer.addChild(pane);
        state.ui.setFocus(state.editor);
      },
    });
    try {
      await settle(screen);
      const rows = screen.vt.getViewport();
      const spinnerRow = rows.findIndex((row) => row.includes('Working…'));
      const detailRow = rows.findIndex((row) => row.includes('429 · rate limited'));
      const spinnerX = rows[spinnerRow]!.indexOf('⠋');
      const detailX = rows[detailRow]!.indexOf('429');
      const darkSpinnerFg = screen.vt.getCell(spinnerX, spinnerRow).fg;
      const darkDetailFg = screen.vt.getCell(detailX, detailRow).fg;

      currentTheme.setPalette(lightColors);
      screen.state.ui.requestRender();
      await settle(screen);

      expect(screen.vt.getCell(spinnerX, spinnerRow).fg).not.toBe(darkSpinnerFg);
      expect(screen.vt.getCell(detailX, detailRow).fg).not.toBe(darkDetailFg);
    } finally {
      screen.state.ui.stop();
      loader.stop();
    }
  });

  it('updates MoonLoader Span textContent in place across frames with bounded rAF handles', () => {
    vi.useFakeTimers();
    const { ui, activeHandles, maxConcurrentHandles } = createTrackingUi();
    const startedAt = performance.now();
    const loader = new MoonLoader(
      ui,
      'braille',
      (s) => currentTheme.fg('primary', s),
      (now) => `Working for ${String(Math.floor((now - startedAt) / 1000))}s`,
    );
    loader.setTip(' · Tip: ctrl+s: steer mid-turn');

    const box = loader[DOM_ELEMENT]();
    const initialSpans = findSpans(box);
    expect(initialSpans.length).toBeGreaterThanOrEqual(3);
    const [frameSpan, labelSpan] = initialSpans;
    expect(frameSpan!.textContent).toBe('⠋');
    expect(labelSpan!.textContent).toBe(' Working for 0s');

    const stepMs = Math.ceil(MOON_LOADER_FRAME_MS / ANIMATION_FRAME_INTERVAL_MS) * ANIMATION_FRAME_INTERVAL_MS;
    vi.advanceTimersByTime(stepMs);
    expect(findSpans(box)).toEqual(initialSpans);
    expect(frameSpan!.textContent).toBe('⠙');
    expect(maxConcurrentHandles()).toBe(1);
    expect(activeHandles.size).toBe(1);

    vi.advanceTimersByTime(1_000);
    expect(findSpans(box)).toEqual(initialSpans);
    expect(labelSpan!.textContent).toBe(' Working for 1s');
    expect(maxConcurrentHandles()).toBe(1);

    loader.stop();
    expect(activeHandles.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('has strictly 0 height for hidden ActivityPaneComponent and empty LastTurnSummary', async () => {
    const vt = new VirtualTerminal(80, 12);
    const screen = new TuiDomScreen(vt);
    screen.document.theme = documentTheme(currentTheme.palette);

    const hiddenPane = new ActivityPaneComponent({ mode: 'hidden' });
    const spinnerlessPane = new ActivityPaneComponent({ mode: 'thinking' });
    const timelineState: { turn: TurnFacts | undefined } = { turn: undefined };
    const summary = new LastTurnSummary({ turn: () => timelineState.turn });

    const hiddenBox = hiddenPane[DOM_ELEMENT]();
    const spinnerlessBox = spinnerlessPane[DOM_ELEMENT]();
    const summaryBox = summary[DOM_ELEMENT]();
    screen.document.root.append(hiddenBox, spinnerlessBox, summaryBox);

    expect(renderElementToAnsiLines(hiddenBox, 80)).toEqual([]);
    expect(renderElementToAnsiLines(spinnerlessBox, 80)).toEqual([]);
    expect(renderElementToAnsiLines(summaryBox, 80)).toEqual([]);

    timelineState.turn = {
      kind: 'ended',
      start: instant(1_000),
      end: instant(13_000),
      endedAtMs: Date.now(),
      outcome: 'completed',
    };
    const shownLines = renderElementToAnsiLines(summary[DOM_ELEMENT](), 80);
    expect(shownLines).toHaveLength(1);
    expect(shownLines[0]).toContain('Worked for 12s');

    const narrowLines = renderElementToAnsiLines(summary[DOM_ELEMENT](), 16);
    expect(narrowLines).toHaveLength(1);
    expect(narrowLines[0]).toContain('…');
  });

  it('keeps ActivityPaneComponent and LastTurnSummary unselectable during drag copy', async () => {
    const { ui } = createTrackingUi();
    const loader = new MoonLoader(ui, 'moon', undefined, 'Working…');
    loader.stop();
    const pane = new ActivityPaneComponent({
      mode: 'waiting',
      spinner: loader,
      tip: 'ctrl+s: steer mid-turn',
      detail: '429 · rate limited',
    });
    const summary = new LastTurnSummary({
      turn: () => ({
        kind: 'ended',
        start: instant(0),
        end: instant(5_000),
        endedAtMs: Date.now(),
        outcome: 'completed',
      }),
    });

    const screen: Screen = await showOnDomHost(asShown(pane), {
      width: 100,
      height: 20,
      mount: (state) => {
        state.activityContainer.addChild(pane);
        state.activityContainer.addChild(new Spacer(1));
        state.activityContainer.addChild(summary);
        state.ui.setFocus(state.editor);
      },
    });
    try {
      await settle(screen);
      const viewport = screen.vt.getViewport().join('\n');
      expect(viewport).toContain('Working…');
      expect(viewport).toContain('429 · rate limited');
      expect(viewport).toContain('Worked for 5s');

      const copied = await copyRows(screen, copies, 'transcript line 0', 'Worked for 5s');
      expect(copied).toContain('transcript line 0');
      expect(copied).not.toContain('Working…');
      expect(copied).not.toContain('429 · rate limited');
      expect(copied).not.toContain('Worked for 5s');
    } finally {
      screen.state.ui.stop();
      loader.stop();
    }
  });

  it('renders static setText override immediately after stop() on TuiDomScreen and restores live spinner frames on start()', async () => {
    let loader!: MoonLoader;
    const screen = await showOnDomHost(asShown(new Spacer(1)), {
      width: 80,
      height: 16,
      mount: (state) => {
        loader = new MoonLoader(
          state.ui,
          'braille',
          (s) => currentTheme.fg('primary', s),
          'Waiting for authorization…',
        );
        state.transcriptContainer.addChild(loader);
        state.ui.setFocus(state.editor);
      },
    });
    try {
      await settle(screen);
      expect(screen.vt.getViewport().join('\n')).toContain('Waiting for authorization…');

      loader.stop();
      loader.setText(chalk.green('✓ Logged in'));
      loader.setAvailableWidth(60);
      await settle(screen);

      const afterStop = screen.vt.getViewport().join('\n');
      expect(afterStop).toContain('✓ Logged in');
      expect(afterStop).not.toContain('Waiting for authorization…');

      loader.start();
      await settle(screen);

      const afterRestart = screen.vt.getViewport().join('\n');
      expect(afterRestart).toContain('Waiting for authorization…');
      expect(afterRestart).not.toContain('✓ Logged in');
    } finally {
      loader?.stop();
      screen.state.ui.stop();
    }
  });
});
