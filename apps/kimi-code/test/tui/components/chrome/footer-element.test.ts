import {
  resetCapabilitiesCache,
  setCapabilities,
  TuiDomScreen,
  type Component,
  type Terminal,
} from '@moonshot-ai/pi-tui';
import { DOM_ELEMENT, renderElementToAnsiLines, Span, TextBlock, type Element } from '@moonshot-ai/pi-tui/dom';
import { VirtualTerminal } from '@moonshot-ai/pi-tui/testing';
import { deferred, nodeShellCommand } from '@moonshot-ai/testkit/fixtures';
import chalk from 'chalk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FooterComponent, type ToolOutputExpandHint } from '#/tui/components/chrome/footer';
import { BRAILLE_SPINNER_FRAMES, BRAILLE_SPINNER_INTERVAL_MS } from '#/tui/constant/rendering';
import { setRainbowDance, type RainbowDanceController } from '#/tui/easter-eggs/dance';
import { currentTheme, darkColors, lightColors } from '#/tui/theme';
import { documentTheme } from '#/tui/theme/dom-color';
import { createTUIState, mountFooter } from '#/tui/tui-state';
import type { AppState } from '#/tui/types';
import { openUrl } from '#/utils/open-url';

import {
  copyRows,
  expectSameBothWays,
  parityAppState,
  screenCells,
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

vi.mock('#/utils/open-url', () => ({
  openUrl: vi.fn(),
}));

function linesOnlyFooter(footer: FooterComponent): Component {
  return {
    render: (width) => footer.render(width),
    invalidate: () => footer.invalidate(),
  };
}

function asShown(component: Component): Shown {
  return Object.assign(component, { focused: false });
}

function richState(overrides: Partial<AppState> = {}): AppState {
  return {
    ...parityAppState(),
    model: 'kimi-k2',
    permissionMode: 'auto',
    planMode: true,
    thinkingEffort: 'high',
    contextUsage: 0.42,
    contextTokens: 430_080,
    maxContextTokens: 1_048_576,
    workDir: '/tmp/wt/fix-footer/packages/ui',
    worktree: { root: '/tmp/wt/fix-footer', name: 'fix-footer', repoRoot: '/tmp/project' },
    availableModels: {
      'kimi-k2': {
        provider: 'managed:kimi-code',
        model: 'kimi-k2',
        displayName: 'Kimi K2',
        maxContextSize: 1_048_576,
        supportEfforts: ['low', 'high', 'max'],
        defaultEffort: 'high',
      },
    },
    ...overrides,
  };
}

function findSpans(root: Element): Span[] {
  const out: Span[] = [];
  const visit = (node: Element): void => {
    if (node instanceof Span) {
      out.push(node);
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
  return out;
}

function mountFooterInScreen(
  footer: FooterComponent,
  linesOnly: boolean,
  onAttach?: (state: Screen['state'], target: Component) => void,
): (state: Screen['state']) => void {
  return (state) => {
    const target = linesOnly ? linesOnlyFooter(footer) : footer;
    const shell = state.layoutShell as unknown as {
      footerWrap: { clear(): void; addChild(child: Component): void };
    };
    shell.footerWrap.clear();
    shell.footerWrap.addChild(target);
    state.footer.dispose();
    state.footer = footer;
    onAttach?.(state, target);
  };
}

function sendPointer(screen: Screen, code: number, final: 'M' | 'm', x: number, y: number): void {
  screen.vt.sendInput(`\u001B[<${String(code)};${String(x + 1)};${String(y + 1)}${final}`);
}

async function waitForViewport(screen: Screen, predicate: (text: string) => boolean): Promise<void> {
  for (let frame = 0; frame < 30; frame++) {
    if (predicate(screen.vt.getViewport().join('\n'))) return;
    await screen.vt.waitForRender();
  }
}

let chalkLevel = chalk.level;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
  chalkLevel = chalk.level;
  chalk.level = 3;
  setCapabilities({ images: null, trueColor: true, hyperlinks: true });
});

afterEach(() => {
  copies.length = 0;
  vi.mocked(openUrl).mockClear();
  setRainbowDance(undefined);
  resetCapabilitiesCache();
  vi.useRealTimers();
  chalk.level = chalkLevel;
  currentTheme.setPalette(darkColors);
});

describe('FooterComponent DOM element', () => {
  it('matches legacy render cell-for-cell across 120, 80, 56, and 36 columns and theme switches', async () => {
    const footers: FooterComponent[] = [];
    for (const width of [120, 80, 56, 36]) {
      let domFooter: FooterComponent | undefined;
      await expectSameBothWays(
        (_record, linesOnly) => {
          const footer = new FooterComponent(richState(), () => {}, true);
          footer.setBackgroundCounts({ bashTasks: 1, agentTasks: 2 });
          footer.setExpandHintProvider(() => 'expand');
          footers.push(footer);
          if (!linesOnly) domFooter = footer;
          return asShown(linesOnly ? linesOnlyFooter(footer) : footer);
        },
        [
          () => {
            expect(domFooter !== undefined && DOM_ELEMENT in domFooter).toBe(true);
            expect(domFooter?.[DOM_ELEMENT]().isConnected).toBe(true);
          },
          (screen) => {
            screen.state.footer.setExpandHintProvider(() => 'collapse');
            screen.state.ui.requestRender();
          },
          (screen) => {
            currentTheme.setPalette(lightColors);
            screen.state.footer.invalidate();
            screen.state.ui.requestRender();
          },
          (screen) => {
            currentTheme.setPalette(darkColors);
            screen.state.footer.invalidate();
            screen.state.ui.requestRender();
          },
        ],
        {
          width,
          height: 20,
          mount: (state, shown) => {
            const shell = state.layoutShell as unknown as {
              footerWrap: { clear(): void; addChild(child: Component): void };
            };
            shell.footerWrap.clear();
            shell.footerWrap.addChild(shown);
            state.footer.dispose();
            state.footer = footers.at(-1)!;
            state.ui.setFocus(state.editor);
          },
        },
      );
    }
    for (const footer of footers) footer.dispose();
  });

  it('truncates line-2 hints while keeping context percentage intact at 120, 80, 56, and 36 columns', async () => {
    const longHint = 'Warning: context approaching limit and compaction will run soon';
    for (const width of [120, 80, 56, 36]) {
      const state = richState({
        contextUsage: 0.75,
        contextTokens: 786_432,
        maxContextTokens: 1_048_576,
      });
      const legacy = new FooterComponent(state, () => {}, true);
      const native = new FooterComponent(state, () => {}, true);
      legacy.setWarningHint(longHint);
      native.setWarningHint(longHint);
      const before = await showOnDomHost(asShown(linesOnlyFooter(legacy)), {
        width,
        height: 16,
        mount: (tuiState) => {
          mountFooterInScreen(legacy, true)(tuiState);
          tuiState.ui.setFocus(tuiState.editor);
        },
      });
      const after = await showOnDomHost(asShown(native), {
        width,
        height: 16,
        mount: (tuiState) => {
          mountFooterInScreen(native, false)(tuiState);
          tuiState.ui.setFocus(tuiState.editor);
        },
      });
      try {
        await settle(before);
        await settle(after);
        const beforeRows = before.vt.getViewport().slice(-2);
        const afterRows = after.vt.getViewport().slice(-2);
        expect(afterRows, `width ${String(width)}`).toEqual(beforeRows);
        expect(afterRows[1]).toContain('context: 75% (768k/1M)');
        expect(afterRows[1]!.includes('…')).toBe(width <= 80);
      } finally {
        before.state.ui.stop();
        after.state.ui.stop();
        legacy.dispose();
        native.dispose();
      }
    }
  });

  it.each([true, false])('opens the PR link on click via native Span href and underlines it on hover, terminal shows links: %s', async (hyperlinks) => {
    setCapabilities({ images: null, trueColor: true, hyperlinks });
    const prUrl = 'https://github.com/acme/repo/pull/42';
    const footer = new FooterComponent(
      richState({ worktree: undefined, workDir: '/tmp/project' }),
      () => {},
      true,
    );
    footer.setGitBinding((state) => ({
      key: state.sessionId,
      source: {
        status: async () => ({
          branch: 'feat/dom-footer',
          dirty: false,
          ahead: 1,
          behind: 0,
          additions: 5,
          deletions: 2,
        }),
        pullRequest: async () => ({ number: 42, url: prUrl, state: 'open' }),
      },
    }));

    const screen = await showOnDomHost(asShown(footer), {
      width: 120,
      height: 16,
      mount: (state) => {
        mountFooterInScreen(footer, false)(state);
        state.ui.setFocus(state.editor);
      },
    });
    try {
      screen.vt.sendInput('\u001B]11;rgb:1818/1818/1818\u0007');
      screen.vt.sendInput('\u001B[?1;2c');
      await waitForViewport(screen, (text) => text.includes('[PR#42]'));
      await settle(screen);

      const spans = findSpans(footer[DOM_ELEMENT]());
      const prSpan = spans.find((node) => node.textContent === '[PR#42]');
      expect(prSpan?.href).toBe(prUrl);

      const rows = screen.vt.getViewport();
      const y = rows.findIndex((row) => row.includes('[PR#42]'));
      expect(y).toBeGreaterThanOrEqual(0);
      const x = rows[y]!.indexOf('[PR#42]') + 2;

      const restBg = screen.vt.getCell(x, y).bg;
      expect(prSpan?.style.underline).toBeUndefined();
      sendPointer(screen, 35, 'M', x, y);
      await settle(screen);
      expect(prSpan?.style.underline).toBe(true);
      expect(screen.vt.getCell(x, y).bg).not.toBe(restBg);

      sendPointer(screen, 35, 'M', 0, y);
      await settle(screen);
      expect(prSpan?.style.underline).toBeUndefined();
      expect(screen.vt.getCell(x, y).bg).toBe(restBg);

      sendPointer(screen, 0, 'M', x, y);
      sendPointer(screen, 0, 'm', x, y);
      await settle(screen);
      expect(vi.mocked(openUrl)).toHaveBeenCalledWith(prUrl);
    } finally {
      screen.state.ui.stop();
      footer.dispose();
    }
  });

  it('does not expose href for unsafe PR URLs', async () => {
    const footer = new FooterComponent(
      richState({ worktree: undefined, workDir: '/tmp/project' }),
      () => {},
      true,
    );
    footer.setGitBinding((state) => ({
      key: state.sessionId,
      source: {
        status: async () => ({
          branch: 'feat/unsafe',
          dirty: false,
          ahead: 0,
          behind: 0,
          additions: 0,
          deletions: 0,
        }),
        pullRequest: async () => ({ number: 7, url: 'javascript:alert(1)', state: 'open' }),
      },
    }));

    const screen = await showOnDomHost(asShown(footer), {
      width: 120,
      height: 16,
      mount: (state) => {
        mountFooterInScreen(footer, false)(state);
        state.ui.setFocus(state.editor);
      },
    });
    try {
      await waitForViewport(screen, (text) => text.includes('[PR#7]'));
      await settle(screen);
      const prSpan = findSpans(footer[DOM_ELEMENT]()).find((node) => node.textContent === '[PR#7]');
      expect(prSpan?.href).toBeUndefined();
    } finally {
      screen.state.ui.stop();
      footer.dispose();
    }
  });

  it('renders rainbow dance model colors and custom ANSI statusLine through spansFromAnsi', async () => {
    const dance: RainbowDanceController = {
      colored: true,
      phase: 1,
      start: () => {},
      stop: () => {},
      dispose: () => {},
    };
    setRainbowDance(dance);

    const footer = new FooterComponent(richState({ worktree: undefined, workDir: '/tmp/project' }), () => {}, true);
    const screen = await showOnDomHost(asShown(footer), {
      width: 100,
      height: 16,
      mount: (state) => {
        mountFooterInScreen(footer, false)(state);
        state.ui.setFocus(state.editor);
      },
    });
    try {
      await settle(screen);
      const rows = screen.vt.getViewport();
      const y = rows.findIndex((row) => row.includes('Kimi K2'));
      expect(y).toBeGreaterThanOrEqual(0);
      const x = rows[y]!.indexOf('Kimi K2');
      expect(screen.vt.getCell(x, y).fg).not.toBe(screen.vt.getCell(x + 1, y).fg);
    } finally {
      screen.state.ui.stop();
      footer.dispose();
      setRainbowDance(undefined);
    }

    vi.useRealTimers();
    const updated = deferred();
    const customFooter = new FooterComponent(
      richState({
        statusLine: {
          items: null,
          command: nodeShellCommand('process.stdout.write("\\u001b[32mcustom-green\\u001b[0m status")'),
        },
      }),
      () => updated.resolve(),
      true,
    );
    let hint: ToolOutputExpandHint | null = 'expand';
    customFooter.setExpandHintProvider(() => hint);
    const customScreen = await showOnDomHost(asShown(customFooter), {
      width: 100,
      height: 16,
      mount: (state) => {
        mountFooterInScreen(customFooter, false)(state);
        state.ui.setFocus(state.editor);
      },
    });
    try {
      await updated.promise;
      customScreen.state.ui.requestRender();
      await waitForViewport(customScreen, (text) => text.includes('custom-green status'));
      await settle(customScreen);
      const footerRows = customScreen.vt.getViewport().slice(-2);
      expect(footerRows[0]).toContain('custom-green status');
      expect(footerRows[1]).toContain('ctrl+o expand');
      expect(footerRows[1]).toContain('context:');
      hint = 'collapse';
      customScreen.state.ui.requestRender();
      await settle(customScreen);
      expect(customScreen.vt.getViewport().slice(-1)[0]).toContain('ctrl+o collapse');
    } finally {
      customScreen.state.ui.stop();
      customFooter.dispose();
    }
  });

  it('keeps footer text out of transcript drag selection via userSelect none', async () => {
    const footer = new FooterComponent(richState({ worktree: undefined, workDir: '/tmp/project' }), () => {}, true);
    footer.setWarningHint('Do not copy warning');
    const screen = await showOnDomHost(asShown(footer), {
      width: 100,
      height: 16,
      mount: (state) => {
        mountFooterInScreen(footer, false)(state);
        state.ui.setFocus(state.editor);
      },
    });
    try {
      await settle(screen);
      const copied = await copyRows(screen, copies, 'transcript line 0', 'context:');
      expect(copied).toContain('transcript line 0');
      expect(copied).not.toContain('Kimi K2');
      expect(copied).not.toContain('Do not copy warning');
      expect(copied).not.toContain('context:');
    } finally {
      screen.state.ui.stop();
      footer.dispose();
    }
  });

  it('syncs idempotently without leaking timers or requestAnimationFrame handles', async () => {
    vi.useFakeTimers();
    const state = createTUIState({
      initialAppState: richState({ worktree: undefined, workDir: '/tmp/project' }),
      startup: { continueLast: false, yolo: false, auto: false, plan: false },
      tuiDom: true,
    });
    const vt = new VirtualTerminal(100, 16);
    (state.ui as { terminal: Terminal }).terminal = vt;
    mountFooter(state);
    state.editorContainer.addChild(state.editor);
    state.ui.setFocus(state.editor);
    const rafSpy = vi.spyOn(state.ui, 'requestAnimationFrame');
    state.ui.start();
    await vi.advanceTimersByTimeAsync(1_200);
    const steadyTimers = vi.getTimerCount();
    expect(rafSpy).not.toHaveBeenCalled();

    state.footer.setTransientHint('Saving…', { spinning: true });
    expect(vi.getTimerCount()).toBe(steadyTimers + 1);
    await vi.advanceTimersByTimeAsync(BRAILLE_SPINNER_INTERVAL_MS * 2 + 40);
    expect(vt.getViewport().join('\n')).toContain(`${BRAILLE_SPINNER_FRAMES[2]} Saving…`);

    state.footer.setTransientHint(null);
    await vi.advanceTimersByTimeAsync(100);
    expect(vi.getTimerCount()).toBe(steadyTimers);
    expect(rafSpy).not.toHaveBeenCalled();

    const renderSpy = vi.spyOn(state.ui, 'requestRender');
    state.footer.dispose();
    state.ui.stop();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(renderSpy).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('renders cleanly standalone via renderElementToAnsiLines when mounted on a themed document', () => {
    const vt = new VirtualTerminal(80, 10);
    const screen = new TuiDomScreen(vt);
    screen.document.theme = documentTheme(currentTheme.palette);
    const footer = new FooterComponent(richState({ worktree: undefined, workDir: '/tmp/project' }), () => {}, true);
    const box = footer[DOM_ELEMENT]();
    screen.document.root.append(box);
    const lines = renderElementToAnsiLines(box, 80);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('Kimi K2');
    expect(lines[1]).toContain('context: 42% (420k/1M)');
    expect(screenCells(vt)).toHaveLength(10);
    footer.dispose();
  });
});
