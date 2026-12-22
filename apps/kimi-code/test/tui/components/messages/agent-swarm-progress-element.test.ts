import {
  resetCapabilitiesCache,
  setCapabilities,
  TuiAltScreen,
  TuiDomScreen,
  type Terminal,
} from '@moonshot-ai/pi-tui';
import {
  AnsiComponentElement,
  Box,
  DOM_ELEMENT,
  ScrollView,
  Span,
  TextBlock,
  type Element,
} from '@moonshot-ai/pi-tui/dom';
import { VirtualTerminal } from '@moonshot-ai/pi-tui/testing';
import chalk from 'chalk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  AgentSwarmProgressComponent,
  agentSwarmGridHeightForTerminalRows,
  type AgentSwarmProgressOptions,
} from '#/tui/components/messages/agent-swarm-progress';
import { createTUIState } from '#/tui/kimi-tui';
import { currentTheme, darkColors, lightColors } from '#/tui/theme';
import { documentTheme } from '#/tui/theme/dom-color';
import { invalidateThemedContent, mountFooter, type TUIState } from '#/tui/tui-state';
import { copyTextToClipboard } from '#/utils/clipboard/clipboard-text';

import { parityAppState, screenCells } from '../../../helpers/element-parity';

vi.mock('#/utils/clipboard/clipboard-text', () => ({
  copyTextToClipboard: vi.fn(async () => 'osc52'),
}));

const PARITY_WIDTHS = [120, 80, 52, 28] as const;
const SPINNER_FRAMES = ['🌑', '🌒', '🌓', '🌔', '🌕', '🌖', '🌗', '🌘'] as const;

interface MountedHost {
  readonly state: TUIState;
  readonly vt: VirtualTerminal;
}

function stripAnsi(text: string): string {
  return text.replaceAll(/\u001B\[[0-9;?]*[a-zA-Z]|\u001B\][^\u0007]*\u0007/g, '');
}

function screenRows(vt: VirtualTerminal): string[] {
  return vt.getViewport().map((row) => stripAnsi(row).trimEnd());
}

function rowOf(vt: VirtualTerminal, needle: string): number {
  return screenRows(vt).findIndex((row) => row.includes(needle));
}

function countElements<T extends Element>(
  root: Element,
  predicate: (element: Element) => element is T,
): T[] {
  const matches: T[] = [];
  const visit = (element: Element): void => {
    if (predicate(element)) matches.push(element);
    for (const child of element.children) visit(child);
  };
  visit(root);
  return matches;
}

async function mountHost(tuiDom: boolean, width: number, height = 28): Promise<MountedHost> {
  const state = createTUIState({
    initialAppState: parityAppState(),
    startup: { continueLast: false, yolo: false, auto: false, plan: false },
    tuiDom,
  });
  const vt = new VirtualTerminal(width, height);
  (state.ui as { terminal: Terminal }).terminal = vt;
  mountFooter(state);
  state.editorContainer.addChild(state.editor);
  state.ui.setFocus(state.editor);
  const view = state.transcriptView!;
  state.transcriptContainer.setHost({
    withScrollAnchor: (toggle) => view.withAnchoredScroll(toggle),
    withBottomAnchor: (toggle, removedLines) => view.withBottomAnchor(toggle, removedLines),
    viewportRows: () => view.viewportRows,
    track: () => {},
    foldingChanged: () => {},
  });
  state.ui.start();
  state.ui.renderNow();
  await vt.flush();
  expect(state.ui instanceof (tuiDom ? TuiDomScreen : TuiAltScreen)).toBe(true);
  return { state, vt };
}

function createSwarm(options: Partial<AgentSwarmProgressOptions> = {}): AgentSwarmProgressComponent {
  return new AgentSwarmProgressComponent({
    description: options.description ?? 'Review changed files',
    requestRender: options.requestRender,
    availableGridHeight: options.availableGridHeight,
  });
}

function buildOrchestratingScenario(component: AgentSwarmProgressComponent): void {
  component.setModelDisplay('kimi-k2-thinking');
  component.setEffortDisplay('high');
  component.setActivitySpinnerText(() => chalk.hex(currentTheme.palette.primary)('🌓'));
  component.updateArgs(
    {},
    {
      streamingArguments:
        '{"prompt_template":"Inspect modified TUI message components for visual parity and timer cleanup',
    },
  );
}

function buildRunningGridScenario(component: AgentSwarmProgressComponent): void {
  vi.setSystemTime(10_000);
  component.setModelDisplay('kimi-k2-thinking');
  component.setActivitySpinnerText(() => chalk.hex(currentTheme.palette.primary)('🌔'));
  component.updateArgs({
    description: 'Audit transcript components',
    resume_agent_ids: { 'prev-1': 'continue' },
    items: [
      'src/tui/a.ts',
      'src/tui/b.ts',
      'src/tui/c.ts',
      'src/tui/d.ts',
      'src/tui/e.ts',
    ],
  });
  for (let index = 1; index <= 5; index += 1) {
    component.registerSubagent({
      agentId: `agent-${String(index)}`,
      swarmIndex: index,
    });
  }
  component.markStarted('agent-1');
  for (let call = 0; call < 6; call += 1) {
    vi.setSystemTime(11_000 + call * 1_000);
    component.recordToolCall({ agentId: 'agent-1', toolCallId: `c1-${String(call)}` });
  }
  vi.setSystemTime(20_000);
  component.markCompleted('agent-1', 'Verified width responsiveness');

  component.markStarted('agent-2');
  vi.setSystemTime(22_000);
  component.recordToolCall({ agentId: 'agent-2', toolCallId: 'c2-1' });
  component.recordToolCall({ agentId: 'agent-2', toolCallId: 'c2-2' });
  component.appendModelDelta({
    agentId: 'agent-2',
    delta: 'Checking row slot updates and span reuse across ticks',
  });

  component.markStarted('agent-3');
  vi.setSystemTime(23_000);
  component.markSuspended({
    agentId: 'agent-3',
    reason: 'Rate limit retry scheduled',
    swarmIndex: 3,
  });

  vi.setSystemTime(24_000);
}

function buildMixedOutcomeScenario(component: AgentSwarmProgressComponent): void {
  vi.setSystemTime(30_000);
  component.updateArgs({
    description: 'Run verification matrix',
    items: ['slice-1', 'slice-2', 'slice-3', 'slice-4'],
  });
  for (let index = 1; index <= 4; index += 1) {
    component.registerSubagent({
      agentId: `agent-${String(index)}`,
      swarmIndex: index,
    });
  }
  component.markInputComplete();
  component.markStarted('agent-1');
  component.recordToolCall({ agentId: 'agent-1', toolCallId: 'm1-1' });
  component.markStarted('agent-2');
  component.recordToolCall({ agentId: 'agent-2', toolCallId: 'm2-1' });
  component.markStarted('agent-3');
  component.appendModelDelta({ agentId: 'agent-3', delta: 'Scanning edge cases in layout' });

  vi.setSystemTime(31_000);
  component.markCompleted('agent-1', 'All checks passed cleanly');
  component.markFailed('agent-2', 'Provider timeout after 30s');
  component.markCancelled('agent-3');
  component.markCancelled('agent-4');
  component.markToolCallEnded();
  vi.setSystemTime(32_000);
}

function buildCompactBudgetScenario(component: AgentSwarmProgressComponent): void {
  vi.setSystemTime(40_000);
  for (let index = 1; index <= 18; index += 1) {
    component.registerSubagent({
      agentId: `agent-${String(index)}`,
      swarmIndex: index,
    });
  }
  component.markInputComplete();
  for (let index = 1; index <= 15; index += 1) {
    component.markStarted(`agent-${String(index)}`);
  }
  vi.setSystemTime(41_000);
  component.markCompleted('agent-1', 'done 1');
  component.markFailed('agent-2', 'failed 2');
  component.markCancelled('agent-3');
  vi.setSystemTime(42_000);
}

function buildTerminalCompletedScenario(component: AgentSwarmProgressComponent): void {
  vi.setSystemTime(50_000);
  component.setModelDisplay('kimi-k2.5');
  component.updateArgs({
    description: 'Finalize swarm migration',
    items: ['header.ts', 'grid.ts', 'status.ts', 'timer.ts'],
  });
  for (let index = 1; index <= 4; index += 1) {
    component.registerSubagent({
      agentId: `agent-${String(index)}`,
      swarmIndex: index,
    });
    component.markStarted(`agent-${String(index)}`);
    component.recordToolCall({
      agentId: `agent-${String(index)}`,
      toolCallId: `fin-${String(index)}`,
    });
  }
  component.markInputComplete();
  vi.setSystemTime(51_000);
  component.applyResult(
    [
      '<agent_swarm_result>',
      '<summary>completed: 4</summary>',
      '<subagent index="1" outcome="completed">Header gradient aligned.</subagent>',
      '<subagent index="2" outcome="completed">Grid cells stabilized.</subagent>',
      '<subagent index="3" outcome="completed">Status bar balanced.</subagent>',
      '<subagent index="4" outcome="completed">Timers disposed cleanly.</subagent>',
      '</agent_swarm_result>',
    ].join('\n'),
  );
  component.markToolCallEnded();
  vi.setSystemTime(52_000);
}

async function dragCopy(
  vt: VirtualTerminal,
  screen: TuiDomScreen,
  from: readonly [x: number, y: number],
  to: readonly [x: number, y: number],
): Promise<string | undefined> {
  const mocked = vi.mocked(copyTextToClipboard);
  mocked.mockClear();
  vt.sendInput(`\u001B[<0;${String(from[0] + 1)};${String(from[1] + 1)}M`);
  vt.sendInput(`\u001B[<32;${String(to[0] + 1)};${String(to[1] + 1)}M`);
  vt.sendInput(`\u001B[<0;${String(to[0] + 1)};${String(to[1] + 1)}m`);
  screen.renderNow();
  await vt.flush();
  return mocked.mock.calls.at(-1)?.[0];
}

describe('AgentSwarmProgressComponent on TuiDomScreen', () => {
  let savedChalkLevel = chalk.level;

  beforeEach(() => {
    savedChalkLevel = chalk.level;
    chalk.level = 3;
    setCapabilities({ images: null, trueColor: true, hyperlinks: true });
    currentTheme.setPalette(darkColors);
  });

  afterEach(() => {
    vi.useRealTimers();
    chalk.level = savedChalkLevel;
    resetCapabilitiesCache();
    currentTheme.setPalette(darkColors);
    vi.mocked(copyTextToClipboard).mockClear();
  });

  it('mounts as native Box, TextBlock, and Span elements with zero AnsiComponentElement leaves and never invokes render(width) on TuiDomScreen', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(1_000);
    const { state, vt } = await mountHost(true, 100, 26);
    try {
      const progress = createSwarm({
        requestRender: () => state.ui.requestRender(),
      });
      const renderSpy = vi.spyOn(progress, 'render');
      buildRunningGridScenario(progress);
      state.transcriptContainer.addChild(progress);
      state.ui.renderNow();
      await vt.flush();

      const root = progress[DOM_ELEMENT]();
      expect(root).toBeInstanceOf(Box);
      expect(root.isConnected).toBe(true);
      expect(renderSpy).not.toHaveBeenCalled();

      const ansiLeaves = countElements(
        root,
        (el): el is AnsiComponentElement => el instanceof AnsiComponentElement,
      );
      expect(ansiLeaves).toHaveLength(0);

      const blocks = countElements(root, (el): el is TextBlock => el instanceof TextBlock);
      const spans = countElements(root, (el): el is Span => el instanceof Span);
      expect(blocks.length).toBeGreaterThanOrEqual(6);
      expect(spans.length).toBeGreaterThan(10);

      const viewport = screenRows(vt).join('\n');
      expect(viewport).toContain('Agent Swarm');
      expect(viewport).toContain('Audit transcript components');
      expect(viewport).toContain('✓ Verified wid…');
      expect(viewport).toContain('Rate limited…');

      progress.dispose();
    } finally {
      state.ui.stop();
    }
  });

  it('matches TuiAltScreen cell-for-cell across 120, 80, 52, and 28 columns, all swarm states, and dark/light themes', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    const scenarios: readonly {
      readonly name: string;
      readonly gridHeight?: () => number | undefined;
      readonly apply: (component: AgentSwarmProgressComponent) => void;
    }[] = [
      { name: 'orchestrating', apply: buildOrchestratingScenario },
      { name: 'running-grid', apply: buildRunningGridScenario },
      { name: 'mixed-outcomes', apply: buildMixedOutcomeScenario },
      { name: 'compact-budget', gridHeight: () => 3, apply: buildCompactBudgetScenario },
      { name: 'terminal-completed', apply: buildTerminalCompletedScenario },
    ];

    for (const palette of [darkColors, lightColors]) {
      currentTheme.setPalette(palette);
      const themeName = palette === darkColors ? 'dark' : 'light';

      for (const width of PARITY_WIDTHS) {
        for (const scenario of scenarios) {
          vi.setSystemTime(1_000);
          const domHost = await mountHost(true, width, 30);
          const altHost = await mountHost(false, width, 30);
          try {
            const domSwarm = createSwarm({
              availableGridHeight: scenario.gridHeight,
              requestRender: () => domHost.state.ui.requestRender(),
            });
            const altSwarm = createSwarm({
              availableGridHeight: scenario.gridHeight,
              requestRender: () => altHost.state.ui.requestRender(),
            });
            scenario.apply(domSwarm);
            scenario.apply(altSwarm);

            domHost.state.transcriptContainer.addChild(domSwarm);
            altHost.state.transcriptContainer.addChild(altSwarm);

            domHost.state.ui.renderNow();
            altHost.state.ui.renderNow();
            await Promise.all([domHost.vt.flush(), altHost.vt.flush()]);

            expect(
              screenCells(domHost.vt),
              `${scenario.name} @ width=${String(width)} theme=${themeName}`,
            ).toEqual(screenCells(altHost.vt));

            domSwarm.dispose();
            altSwarm.dispose();
          } finally {
            domHost.state.ui.stop();
            altHost.state.ui.stop();
          }
        }
      }
    }

    for (const width of PARITY_WIDTHS) {
      currentTheme.setPalette(darkColors);
      vi.setSystemTime(1_000);
      const domHost = await mountHost(true, width, 30);
      const altHost = await mountHost(false, width, 30);
      try {
        const domSwarm = createSwarm();
        const altSwarm = createSwarm();
        buildTerminalCompletedScenario(domSwarm);
        buildTerminalCompletedScenario(altSwarm);
        domHost.state.transcriptContainer.addChild(domSwarm);
        altHost.state.transcriptContainer.addChild(altSwarm);
        domHost.state.ui.renderNow();
        altHost.state.ui.renderNow();
        await Promise.all([domHost.vt.flush(), altHost.vt.flush()]);

        currentTheme.setPalette(lightColors);
        invalidateThemedContent(domHost.state);
        invalidateThemedContent(altHost.state);
        domHost.state.ui.renderNow();
        altHost.state.ui.renderNow();
        await Promise.all([domHost.vt.flush(), altHost.vt.flush()]);

        expect(
          screenCells(domHost.vt),
          `theme-switch @ width=${String(width)}`,
        ).toEqual(screenCells(altHost.vt));

        domSwarm.dispose();
        altSwarm.dispose();
      } finally {
        domHost.state.ui.stop();
        altHost.state.ui.stop();
      }
    }
  });

  it('adapts grid height accurately when TuiDomScreen scrollingElement is a native ScrollView with clientHeight > 0', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(1_000);
    const vt = new VirtualTerminal(102, 11);
    const screen = new TuiDomScreen(vt, { colorMode: 'truecolor' });
    screen.document.theme = documentTheme(currentTheme.palette);
    const scroller = new ScrollView();
    Object.assign(scroller.style, { flexGrow: 1, flexShrink: 1, flexBasis: 0 });
    screen.document.root.style.flexDirection = 'column';
    screen.document.root.append(scroller);
    screen.document.scrollingElement = scroller;

    const progress = createSwarm({
      availableGridHeight: () => {
        const height = screen.document.scrollingElement?.clientHeight ?? 0;
        return height > 0 ? agentSwarmGridHeightForTerminalRows(height) : undefined;
      },
    });
    for (let index = 1; index <= 30; index += 1) {
      progress.registerSubagent({ agentId: `agent-${String(index)}`, swarmIndex: index });
    }
    progress.markInputComplete();
    for (let index = 1; index <= 30; index += 1) {
      progress.markStarted(`agent-${String(index)}`);
    }
    scroller.append(progress[DOM_ELEMENT]());
    screen.addLayoutEffect(() => {
      const contentWidth = scroller.clientWidth;
      if (contentWidth > 0) progress.setLayoutWidth(contentWidth);
    });

    try {
      screen.start();
      screen.renderNow();
      await vt.flush();

      expect(scroller.clientHeight).toBe(11);
      const compactLines = screenRows(vt).filter((line) => /\b\d{3} \[/.test(line));
      expect(compactLines).toHaveLength(5);
      expect(compactLines[0]).toContain('001 [');
      expect(compactLines[0]).toContain('006 [');
      expect(compactLines.join('\n')).not.toContain('Running');

      vt.resize(102, 24);
      screen.renderNow();
      await vt.flush();

      expect(scroller.clientHeight).toBe(24);
      expect(screenRows(vt).join('\n')).toContain('Running');
    } finally {
      progress.dispose();
      screen.stop();
    }
  });

  it('keeps root Box and stationary completed TextBlock/Span references intact across 20 80ms animation ticks without leaking timers, and clears timers to zero on completion or dispose()', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(0);
    const { state, vt } = await mountHost(true, 80, 26);
    const screen = state.ui as TuiDomScreen;
    try {
      const baselineTimers = vi.getTimerCount();
      let spinnerTick = 0;
      const progress = createSwarm({
        requestRender: () => screen.requestRender(),
      });
      progress.setActivitySpinnerText(() =>
        chalk.hex(currentTheme.palette.primary)(SPINNER_FRAMES[spinnerTick % SPINNER_FRAMES.length]!),
      );

      for (let index = 1; index <= 4; index += 1) {
        progress.registerSubagent({
          agentId: `agent-${String(index)}`,
          swarmIndex: index,
        });
      }
      progress.markInputComplete();

      progress.markStarted('agent-1');
      progress.markStarted('agent-2');
      for (let step = 0; step < 10; step += 1) {
        vi.setSystemTime(1_000 + step * 1_000);
        progress.recordToolCall({ agentId: 'agent-1', toolCallId: `a1-${String(step)}` });
        progress.recordToolCall({ agentId: 'agent-2', toolCallId: `a2-${String(step)}` });
      }
      vi.setSystemTime(30_000);
      progress.markCompleted('agent-1', 'Alpha done');
      progress.markCompleted('agent-2', 'Beta done');

      vi.setSystemTime(32_000);
      progress.markStarted('agent-3');
      for (let step = 0; step < 3; step += 1) {
        vi.setSystemTime(35_000 + step * 4_000);
        progress.recordToolCall({ agentId: 'agent-3', toolCallId: `a3-${String(step)}` });
      }
      progress.appendModelDelta({ agentId: 'agent-3', delta: 'Live work' });

      vi.setSystemTime(50_000);
      state.transcriptContainer.addChild(progress);
      screen.renderNow();
      await vt.flush();

      const rootBefore = progress[DOM_ELEMENT]();
      const visibleBlocks = (): TextBlock[] =>
        rootBefore.children.filter(
          (child): child is TextBlock => child instanceof TextBlock && !child.hidden,
        );
      const blocksBefore = visibleBlocks();
      const headerBlockBefore = blocksBefore.find((b) => b.textContent.includes('Agent Swarm'));
      const stationaryRowBefore = blocksBefore.find((b) =>
        b.textContent.includes('✓ Alpha done'),
      );
      const runningRowBefore = blocksBefore.find((b) =>
        b.textContent.includes('Live work'),
      );
      const statusRowBefore = blocksBefore.find((b) => b.textContent.includes('Working…'));

      expect(headerBlockBefore).toBeDefined();
      expect(stationaryRowBefore).toBeDefined();
      expect(runningRowBefore).toBeDefined();
      expect(statusRowBefore).toBeDefined();

      const headerSpansBefore = [...headerBlockBefore!.children];
      const stationarySpansBefore = [...stationaryRowBefore!.children];
      expect(headerSpansBefore.length).toBeGreaterThan(0);
      expect(stationarySpansBefore.length).toBeGreaterThan(0);

      const stationaryScreenRow = rowOf(vt, '✓ Alpha done');
      expect(stationaryScreenRow).toBeGreaterThanOrEqual(0);
      const colStart = screenRows(vt)[stationaryScreenRow]!.indexOf('Alpha done');
      await dragCopy(vt, screen, [colStart, stationaryScreenRow], [colStart + 9, stationaryScreenRow]);
      expect(screen.hasActiveSelection()).toBe(true);

      const initialStatusText = statusRowBefore!.textContent;
      const seenRunningRowTexts = new Set<string>([runningRowBefore!.textContent]);

      const settledWidth = rootBefore.getBoundingClientRect().width;
      expect(settledWidth).toBeGreaterThan(0);

      for (let tick = 1; tick <= 20; tick += 1) {
        spinnerTick = tick;
        vi.advanceTimersByTime(80);
        expect(progress[DOM_ELEMENT]()).toBe(rootBefore);
        progress.setLayoutWidth(settledWidth);
        screen.renderNow();
        await vt.flush();

        expect(vi.getTimerCount()).toBe(baselineTimers + 1);
        expect(progress[DOM_ELEMENT]()).toBe(rootBefore);

        const currentBlocks = visibleBlocks();
        const currentHeader = currentBlocks.find((b) => b.textContent.includes('Agent Swarm'));
        const currentStationary = currentBlocks.find((b) =>
          b.textContent.includes('✓ Alpha done'),
        );
        const currentRunning = currentBlocks.find((b) =>
          b.textContent.includes('Live work'),
        );
        const currentStatus = currentBlocks.find((b) => b.textContent.includes('Working…'));

        expect(currentHeader).toBe(headerBlockBefore);
        expect(currentHeader!.children).toHaveLength(headerSpansBefore.length);
        currentHeader!.children.forEach((span, idx) => {
          expect(span).toBe(headerSpansBefore[idx]);
        });

        expect(currentStationary).toBe(stationaryRowBefore);
        expect(currentStationary!.children).toHaveLength(stationarySpansBefore.length);
        currentStationary!.children.forEach((span, idx) => {
          expect(span).toBe(stationarySpansBefore[idx]);
        });

        expect(currentRunning).toBe(runningRowBefore);
        expect(currentStatus).toBe(statusRowBefore);
        seenRunningRowTexts.add(currentRunning!.textContent);
        expect(screen.hasActiveSelection()).toBe(true);
      }

      expect(statusRowBefore!.textContent).not.toBe(initialStatusText);
      expect(seenRunningRowTexts.size).toBeGreaterThan(1);

      progress.markCompleted('agent-3', 'Live work finished');
      progress.markCompleted('agent-4', 'Queued task finished');
      progress.markToolCallEnded();
      vi.advanceTimersByTime(80 * 6);
      screen.renderNow();
      await vt.flush();

      expect(vi.getTimerCount()).toBe(baselineTimers);
      expect(screenRows(vt).join('\n')).toContain('✓ Completed.');

      const disposable = createSwarm({
        description: 'Mid-flight dispose check',
        requestRender: () => screen.requestRender(),
      });
      disposable.registerSubagent({ agentId: 'd-1', swarmIndex: 1 });
      disposable.markInputComplete();
      disposable.markStarted('d-1');
      state.transcriptContainer.addChild(disposable);
      screen.renderNow();
      await vt.flush();

      expect(vi.getTimerCount()).toBe(baselineTimers + 1);
      disposable.dispose();
      expect(vi.getTimerCount()).toBe(baselineTimers);

      const renderSpy = vi.spyOn(screen, 'requestRender');
      vi.advanceTimersByTime(80 * 10);
      expect(renderSpy).not.toHaveBeenCalled();
    } finally {
      state.ui.stop();
    }
  });

  it('extracts clean text without ANSI escapes on drag-select copy across header, grid rows, and status line', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(1_000);
    const { state, vt } = await mountHost(true, 120, 26);
    const screen = state.ui as TuiDomScreen;
    try {
      const progress = createSwarm();
      buildMixedOutcomeScenario(progress);
      state.transcriptContainer.addChild(progress);
      screen.renderNow();
      await vt.flush();

      const topRow = rowOf(vt, 'Run verification matrix');
      const bottomRow = rowOf(vt, 'Aborted.');
      expect(topRow).toBeGreaterThanOrEqual(0);
      expect(bottomRow).toBeGreaterThan(topRow);

      const copied = await dragCopy(vt, screen, [2, topRow], [116, bottomRow]);
      expect(copied).toBeDefined();
      expect(copied).toContain('Agent Swarm');
      expect(copied).toContain('Run verification matrix');
      expect(copied).toContain('001 [');
      expect(copied).toContain('✓ All checks passed');
      expect(copied).toContain('✗ Provider timeout');
      expect(copied).toContain('⊘ Scanning edge cases');
      expect(copied).toContain('004 ⊘ Cancelled.');
      expect(copied).toContain('⊘ Aborted.');
      expect(copied).toContain('\n\n001 [');
      expect(copied).not.toContain('\u001B');
      for (const line of (copied ?? '').split('\n')) {
        expect(line).toBe(line.trimEnd());
      }

      progress.dispose();
    } finally {
      state.ui.stop();
    }
  });

  it('reuses pooled row TextBlocks across live terminal resizes (28 -> 120 -> 52 -> 80) while preserving cell-for-cell parity with TuiAltScreen', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(1_000);
    const domHost = await mountHost(true, 28, 28);
    const altHost = await mountHost(false, 28, 28);
    try {
      const domSwarm = createSwarm({
        requestRender: () => domHost.state.ui.requestRender(),
      });
      const altSwarm = createSwarm({
        requestRender: () => altHost.state.ui.requestRender(),
      });
      buildRunningGridScenario(domSwarm);
      buildRunningGridScenario(altSwarm);
      domHost.state.transcriptContainer.addChild(domSwarm);
      altHost.state.transcriptContainer.addChild(altSwarm);

      domHost.state.ui.renderNow();
      altHost.state.ui.renderNow();
      await Promise.all([domHost.vt.flush(), altHost.vt.flush()]);
      expect(screenCells(domHost.vt)).toEqual(screenCells(altHost.vt));

      const root = domSwarm[DOM_ELEMENT]();
      const narrowPool = [...root.children];
      expect(narrowPool.every((el) => el instanceof TextBlock && !el.hidden)).toBe(true);

      for (const nextWidth of [120, 52, 80] as const) {
        domHost.vt.resize(nextWidth, 28);
        altHost.vt.resize(nextWidth, 28);
        domHost.state.ui.renderNow();
        altHost.state.ui.renderNow();
        await Promise.all([domHost.vt.flush(), altHost.vt.flush()]);

        expect(screenCells(domHost.vt), `after resize to ${String(nextWidth)}`).toEqual(
          screenCells(altHost.vt),
        );
        expect(root.children.length).toBe(narrowPool.length);
        narrowPool.forEach((pooled, idx) => {
          expect(root.children[idx]).toBe(pooled);
        });
        expect(root.children.some((el) => el.hidden)).toBe(nextWidth !== 52);
      }

      domSwarm.dispose();
      altSwarm.dispose();
    } finally {
      domHost.state.ui.stop();
      altHost.state.ui.stop();
    }
  });

  it('starts timer when initially empty mounted card adds running members, pauses 80ms sync and render requests while unmounted offscreen, resyncs on remount, and disposes timer if completed offscreen', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(1_000);
    const vt = new VirtualTerminal(100, 14);
    const screen = new TuiDomScreen(vt, { colorMode: 'truecolor' });
    screen.document.theme = documentTheme(currentTheme.palette);
    const stage = new Box();
    Object.assign(stage.style, { flexDirection: 'column', flexGrow: 1, flexBasis: 0 });
    screen.document.root.append(stage);

    const baselineTimers = vi.getTimerCount();
    let renderRequests = 0;
    const progress = createSwarm({
      description: 'Offscreen lifecycle check',
      requestRender: () => {
        renderRequests += 1;
        screen.requestRender();
      },
    });
    progress.setLayoutWidth(96);

    try {
      screen.start();
      stage.append(progress[DOM_ELEMENT]());
      screen.renderNow();
      await vt.flush();

      expect(vi.getTimerCount()).toBe(baselineTimers);
      expect(screenRows(vt).join('\n')).toContain('Orchestrating…');

      progress.updateArgs({
        description: 'Offscreen lifecycle check',
        items: ['worker-a.ts', 'worker-b.ts'],
      });
      progress.markInputComplete();
      progress.registerSubagent({ agentId: 'off-1', swarmIndex: 1 });
      progress.registerSubagent({ agentId: 'off-2', swarmIndex: 2 });
      progress.markStarted('off-1');
      vi.setSystemTime(2_000);
      progress.recordToolCall({ agentId: 'off-1', toolCallId: 'off-tc-1' });
      screen.renderNow();
      await vt.flush();

      expect(vi.getTimerCount()).toBe(baselineTimers + 1);
      renderRequests = 0;
      vi.advanceTimersByTime(80 * 3);
      expect(renderRequests).toBeGreaterThan(0);

      const root = progress[DOM_ELEMENT]();
      root.remove();
      expect(root.isConnected).toBe(false);

      renderRequests = 0;
      for (let tick = 1; tick <= 10; tick += 1) {
        vi.setSystemTime(2_500 + tick * 80);
        vi.advanceTimersByTime(80);
      }
      expect(renderRequests).toBe(0);
      expect(vi.getTimerCount()).toBe(baselineTimers + 1);

      progress.appendModelDelta({ agentId: 'off-1', delta: 'Updated while offscreen' });
      expect(renderRequests).toBe(0);

      stage.append(progress[DOM_ELEMENT]());
      screen.renderNow();
      await vt.flush();
      expect(screenRows(vt).join('\n')).toContain('Updated while offscreen');

      renderRequests = 0;
      vi.setSystemTime(4_000);
      vi.advanceTimersByTime(80 * 2);
      expect(renderRequests).toBeGreaterThan(0);

      root.remove();
      expect(root.isConnected).toBe(false);
      vi.setSystemTime(5_000);
      progress.markCompleted('off-1', 'Offscreen worker A done');
      progress.markCompleted('off-2', 'Offscreen worker B done');
      progress.markToolCallEnded();

      renderRequests = 0;
      for (let tick = 1; tick <= 8; tick += 1) {
        vi.setSystemTime(5_000 + tick * 80);
        vi.advanceTimersByTime(80);
      }
      expect(renderRequests).toBe(0);
      expect(vi.getTimerCount()).toBe(baselineTimers);

      stage.append(progress[DOM_ELEMENT]());
      screen.renderNow();
      await vt.flush();
      expect(screenRows(vt).join('\n')).toContain('✓ Completed.');
      expect(screenRows(vt).join('\n')).toContain('✓ Offscreen worker A');
      expect(vi.getTimerCount()).toBe(baselineTimers);
    } finally {
      progress.dispose();
      screen.stop();
    }
  });
});
