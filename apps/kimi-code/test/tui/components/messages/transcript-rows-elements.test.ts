import { resetCapabilitiesCache, setCapabilities, TuiDomScreen, type Terminal } from '@moonshot-ai/pi-tui';
import { Box, DOM_ELEMENT, type DomComponent, type Element, TextBlock, themeColor, withAlpha } from '@moonshot-ai/pi-tui/dom';
import { VirtualTerminal } from '@moonshot-ai/pi-tui/testing';
import chalk from 'chalk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { StepSummaryComponent } from '#/tui/components/messages/step-summary';
import { ToolCallComponent } from '#/tui/components/messages/tool-call';
import { UserMessageComponent } from '#/tui/components/messages/user-message';
import { CHROME_GUTTER } from '#/tui/constant/rendering';
import { createTUIState } from '#/tui/kimi-tui';
import { currentTheme } from '#/tui/theme';
import { POINTER_TEXT_ALPHA } from '#/tui/theme/theme';
import { mountFooter } from '#/tui/tui-state';
import type { AppState } from '#/tui/types';
import { markTranscriptComponent } from '#/tui/utils/transcript-component-metadata';
import { copyTextToClipboard } from '#/utils/clipboard/clipboard-text';

vi.mock('#/utils/clipboard/clipboard-text', () => ({
  copyTextToClipboard: vi.fn(async () => 'osc52'),
}));

vi.mock('#/utils/open-url', () => ({ openUrl: vi.fn() }));

const WIDTH = 80;
const HEIGHT = 24;

type State = ReturnType<typeof createTUIState>;
type Cell = readonly [x: number, y: number];

function appState(): AppState {
  return {
    model: 'test-model',
    workDir: '/work',
    additionalDirs: [],
    sessionId: 'sess-structure',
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
    tuiMode: 'fullscreen',
  };
}

let stop: (() => void) | undefined;
let chalkLevel = chalk.level;

beforeEach(() => {
  chalkLevel = chalk.level;
  chalk.level = 3;
  setCapabilities({ images: null, trueColor: true, hyperlinks: true });
});

afterEach(() => {
  stop?.();
  stop = undefined;
  chalk.level = chalkLevel;
  resetCapabilitiesCache();
  currentTheme.setTerminalBackground(undefined);
});

async function mount(): Promise<{ state: State; vt: VirtualTerminal; screen: TuiDomScreen }> {
  const state = createTUIState({
    initialAppState: appState(),
    startup: { continueLast: false, yolo: false, auto: false, plan: false },
    tuiDom: true,
  });
  const vt = new VirtualTerminal(WIDTH, HEIGHT);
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
  await vt.waitForRender();
  if (!(state.ui instanceof TuiDomScreen)) throw new Error('expected TuiDomScreen');
  const screen = state.ui;
  stop = () => screen.stop();
  return { state, vt, screen };
}

function stripAnsi(text: string): string {
  return text.replaceAll(/\u001B\[[0-9;?]*[a-zA-Z]|\u001B\][^\u0007]*\u0007/g, '');
}

function screenRows(vt: VirtualTerminal): string[] {
  return vt.getViewport().map((row) => stripAnsi(row).trimEnd());
}

function rowOf(vt: VirtualTerminal, text: string): number {
  return screenRows(vt).findIndex((row) => row.includes(text));
}

async function pointer(vt: VirtualTerminal, code: number, final: 'M' | 'm', [x, y]: Cell): Promise<void> {
  vt.sendInput(`\u001B[<${String(code)};${String(x + 1)};${String(y + 1)}${final}`);
  await vt.waitForRender();
}

async function click(vt: VirtualTerminal, [x, y]: Cell): Promise<void> {
  await pointer(vt, 0, 'M', [x, y]);
  await pointer(vt, 0, 'm', [x, y]);
}

async function drag(vt: VirtualTerminal, from: Cell, to: Cell): Promise<string | undefined> {
  const mocked = vi.mocked(copyTextToClipboard);
  mocked.mockClear();
  await pointer(vt, 0, 'M', from);
  await pointer(vt, 32, 'M', to);
  await pointer(vt, 0, 'm', to);
  return mocked.mock.calls.at(-1)?.[0];
}

function highlighted(vt: VirtualTerminal, row: number): string {
  let text = '';
  for (let x = 0; x < WIDTH; x++) {
    const cell = vt.getCell(x, row);
    if (cell.inverse) text += cell.chars;
  }
  return text;
}

function backgroundAt(vt: VirtualTerminal, [x, y]: Cell): string {
  const cell = vt.getCell(x, y);
  return `${String(cell.bgMode)}:${String(cell.bg)}`;
}

function descendants(element: Element): Element[] {
  return [element, ...element.children.flatMap(descendants)];
}

function addUser(state: State, id: string, text: string): UserMessageComponent {
  const message = new UserMessageComponent(text);
  markTranscriptComponent(message, { id, kind: 'user', content: text, renderMode: 'plain' });
  state.transcriptContainer.addChild(message);
  return message;
}

function bash(id: string, command: string, output: string, isError: boolean): ToolCallComponent {
  return new ToolCallComponent(
    { id, name: 'Bash', args: { command } },
    { tool_call_id: id, output, is_error: isError },
    undefined,
    '/work',
  );
}

class Swatch extends Box implements DomComponent {
  constructor() {
    super();
    const block = new TextBlock('hovered swatch');
    block.style.backgroundColor = withAlpha(themeColor('text'), POINTER_TEXT_ALPHA.hovered);
    this.append(block);
  }

  [DOM_ELEMENT](): Box {
    return this;
  }

  render(): string[] {
    return [];
  }

  invalidate(): void {}
}

async function reportDarkBackground(vt: VirtualTerminal): Promise<void> {
  currentTheme.setTerminalBackground('#1E1E1E');
  vt.sendInput('\u001B]11;rgb:1e1e/1e1e/1e1e\u0007');
  vt.sendInput('\u001B[?1;2c');
  for (let frame = 0; frame < 3; frame++) await vt.waitForRender();
}

describe('tool rows and titles on TuiDomScreen', () => {
  it('copies the whole multi-line command of a collapsed tool row, and shows its first line with its status', async () => {
    const { state, vt, screen } = await mount();
    state.transcriptContainer.setPresentationOptions({
      fullscreen: true,
      toolCallDensity: 'balanced',
      thinking: 'grouped',
    });
    addUser(state, 'u1', 'run the checks');
    state.transcriptContainer.addChild(bash('row-bash', 'npm test\nnpm run lint', 'exit 1', true));
    addUser(state, 'u2', 'after the checks');
    screen.renderNow();
    await vt.flush();

    const row = rowOf(vt, 'Bash npm test');
    expect(screenRows(vt)[row]!.slice(CHROME_GUTTER)).toBe('✗ Bash npm test… · failed');
    expect(await drag(vt, [0, row], [WIDTH - 1, row])).toBe('npm test\nnpm run lint');
    expect(highlighted(vt, row)).toBe('npm test');
  });

  it('copies only the command of a tool row of its own, not its tool name or status, collapsed or open', async () => {
    const { state, vt, screen } = await mount();
    state.transcriptContainer.setPresentationOptions({
      fullscreen: true,
      toolCallDensity: 'balanced',
      thinking: 'grouped',
    });
    addUser(state, 'u1', 'run the checks');
    state.transcriptContainer.addChild(bash('row-ls', 'ls -la', 'no such file', true));
    addUser(state, 'u2', 'after the checks');
    screen.renderNow();
    await vt.flush();

    const row = rowOf(vt, 'Bash ls -la');
    expect(screenRows(vt)[row]!.slice(CHROME_GUTTER)).toBe('✗ Bash ls -la · failed');
    expect(await drag(vt, [0, row], [WIDTH - 1, row])).toBe('ls -la');
    expect(highlighted(vt, row)).toBe('ls -la');
    expect(await drag(vt, [0, rowOf(vt, 'run the checks')], [WIDTH - 1, rowOf(vt, 'after the checks')])).toBe(
      ['run the checks', 'ls -la', 'after the checks'].join('\n\n'),
    );

    await click(vt, [CHROME_GUTTER + 4, row]);
    expect(screenRows(vt).join('\n')).toContain('no such file');
    const opened = rowOf(vt, 'Bash ls -la');
    expect(await drag(vt, [0, opened], [WIDTH - 1, opened])).toBe('ls -la');
  });

  it('copies the whole multi-line command of a single-command group title, collapsed or open', async () => {
    const { state, vt, screen } = await mount();
    state.transcriptContainer.setPresentationOptions({
      fullscreen: true,
      toolCallDensity: 'compact',
      thinking: 'grouped',
    });
    addUser(state, 'u1', 'run the checks');
    state.transcriptContainer.addChild(bash('title-bash', 'npm test\nnpm run lint', 'all passed', false));
    addUser(state, 'u2', 'after the checks');
    screen.renderNow();
    await vt.flush();

    const title = rowOf(vt, '$ npm test');
    expect(screenRows(vt)[title]!.slice(CHROME_GUTTER)).toBe('  $ npm test…');
    expect(await drag(vt, [0, title], [WIDTH - 1, title])).toBe('npm test\nnpm run lint');
    expect(highlighted(vt, title)).toBe('npm test');
  });

  it('keeps its elements and the selection on them when the group updates', async () => {
    const { state, vt, screen } = await mount();
    state.transcriptContainer.setPresentationOptions({
      fullscreen: true,
      toolCallDensity: 'compact',
      thinking: 'grouped',
    });
    addUser(state, 'u1', 'run the checks');
    state.transcriptContainer.addChild(bash('kept-1', 'npm test', 'all passed', false));
    const running = new ToolCallComponent(
      { id: 'kept-2', name: 'Bash', args: { command: 'npm run lint' } },
      undefined,
      undefined,
      '/work',
    );
    state.transcriptContainer.addChild(running);
    screen.renderNow();
    await vt.flush();
    await click(vt, [CHROME_GUTTER + 4, rowOf(vt, 'Ran 2 commands')]);
    const row = rowOf(vt, '├ Bash npm test');
    expect(row).toBeGreaterThan(-1);
    const blocks = (): Element[] => descendants(screen.document.root).filter((element) => element instanceof TextBlock);
    const before = blocks();
    expect(await drag(vt, [0, row], [WIDTH - 1, row])).toBe('npm test');

    running.setResult({ tool_call_id: 'kept-2', output: 'lint failed', is_error: true }, { known: true, ms: 1 });
    screen.renderNow();
    await vt.flush();
    expect(rowOf(vt, '└ Bash npm run lint · failed')).toBeGreaterThan(-1);
    expect(blocks().filter((block) => before.includes(block)).length).toBe(before.length);
    expect(highlighted(vt, row)).toBe('npm test');
  });

  it('lights the whole row under the pointer from the row box, below the tool name of a wrapped step too', async () => {
    const { state, vt, screen } = await mount();
    await reportDarkBackground(vt);
    state.transcriptContainer.setPresentationOptions({
      fullscreen: true,
      toolCallDensity: 'compact',
      thinking: 'grouped',
    });
    addUser(state, 'u1', 'run the checks');
    const long = `echo ${'word '.repeat(30).trim()}`;
    const first = bash('lit-1', long, 'ok', false);
    state.transcriptContainer.addChild(first);
    state.transcriptContainer.addChild(bash('lit-2', 'npm test', 'ok', false));
    state.transcriptContainer.addChild(new Swatch());
    screen.renderNow();
    await vt.flush();
    await click(vt, [CHROME_GUTTER + 4, rowOf(vt, 'Ran 2 commands')]);
    await click(vt, [CHROME_GUTTER + 4, rowOf(vt, '├ Bash echo')]);
    const row = rowOf(vt, '├ Bash echo');
    expect(screenRows(vt)[row + 1]!.slice(CHROME_GUTTER, CHROME_GUTTER + 1)).toBe('│');
    const hovered = backgroundAt(vt, [CHROME_GUTTER, rowOf(vt, 'hovered swatch')]);
    expect(hovered).not.toBe(backgroundAt(vt, [0, row]));
    await pointer(vt, 35, 'M', [CHROME_GUTTER + 10, row]);
    for (const cell of [
      [CHROME_GUTTER, row],
      [CHROME_GUTTER, row + 1],
      [CHROME_GUTTER + 3, row + 1],
      [WIDTH - CHROME_GUTTER - 1, row],
    ] as const) {
      expect(backgroundAt(vt, cell), String(cell)).toBe(hovered);
    }
  });
});

describe('the step summary on TuiDomScreen', () => {
  it('is an element that shows the counts and updates them in place', async () => {
    const { state, vt, screen } = await mount();
    addUser(state, 'u1', 'do many steps');
    const summary = new StepSummaryComponent();
    summary.addCounts(2, 3);
    state.transcriptContainer.addChild(summary);
    screen.renderNow();
    await vt.flush();
    expect(descendants(screen.document.root)).toContain(summary);
    expect(rowOf(vt, '… thinking 2 times, call 3 tools')).toBeGreaterThan(-1);
    summary.addCounts(0, 1, 2);
    screen.renderNow();
    await vt.flush();
    expect(rowOf(vt, '… thinking 2 times, call 4 tools, 2 messages')).toBeGreaterThan(-1);
  });
});
