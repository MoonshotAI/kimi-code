import { join, normalize, sep } from 'node:path';

import {
  resetCapabilitiesCache,
  setCapabilities,
  Text,
  TuiDomScreen,
  type Terminal,
} from '@moonshot-ai/pi-tui';
import {
  AnsiComponentElement,
  Box,
  DOM_ELEMENT,
  type DomComponent,
  type Element,
  renderElementToAnsiLines,
  Span,
  TextBlock,
  themeColor,
  TuiPointerEvent,
  withAlpha,
} from '@moonshot-ai/pi-tui/dom';
import { VirtualTerminal } from '@moonshot-ai/pi-tui/testing';
import chalk from 'chalk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AgentGroupComponent } from '#/tui/components/messages/agent-group';
import { setExperimentalFeatures } from '#/tui/commands/experimental-flags';
import { ReadGroupComponent } from '#/tui/components/messages/read-group';
import { ShellExecutionComponent } from '#/tui/components/messages/shell-execution';
import { ShellRunComponent } from '#/tui/components/messages/shell-run';
import { ThinkingComponent } from '#/tui/components/messages/thinking';
import { ToolCallComponent } from '#/tui/components/messages/tool-call';
import { TodoCardBody } from '#/tui/components/messages/tool-renderers/todo';
import { TruncatedOutputComponent } from '#/tui/components/messages/tool-renderers/truncated';
import { CardOnly } from '#/tui/components/messages/tool-renderers/types';
import { TruncatedHeaderLine } from '#/tui/components/messages/truncated-header-line';
import { UserMessageComponent } from '#/tui/components/messages/user-message';
import { CHROME_GUTTER } from '#/tui/constant/rendering';
import { setLocale } from '#/tui/i18n';
import { createTUIState } from '#/tui/kimi-tui';
import { currentTheme } from '#/tui/theme';
import { POINTER_TEXT_ALPHA } from '#/tui/theme/theme';
import { mountFooter } from '#/tui/tui-state';
import type { AppState } from '#/tui/types';
import { PlainClicks } from '#/tui/utils/plain-click';
import { markTranscriptComponent } from '#/tui/utils/transcript-component-metadata';
import { instant, isToolCallId, TurnTimeline } from '#/tui/utils/turn-timeline';
import { copyTextToClipboard } from '#/utils/clipboard/clipboard-text';
import { openUrl } from '#/utils/open-url';

vi.mock('#/utils/clipboard/clipboard-text', () => ({
  copyTextToClipboard: vi.fn(async () => 'osc52'),
}));

vi.mock('#/utils/open-url', () => ({
  openUrl: vi.fn(),
}));

const WIDTH = 80;
const HEIGHT = 24;

type State = ReturnType<typeof createTUIState>;
type Cell = readonly [x: number, y: number];

function appState(): AppState {
  return {
    model: 'test-model',
    workDir: '/work',
    additionalDirs: [],
    sessionId: 'sess-tools',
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

async function mount(
  height = HEIGHT,
  width = WIDTH,
): Promise<{ state: State; vt: VirtualTerminal; screen: TuiDomScreen }> {
  const state = createTUIState({
    initialAppState: appState(),
    startup: { continueLast: false, yolo: false, auto: false, plan: false },
    tuiDom: true,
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
  await vt.waitForRender();
  if (!(state.ui instanceof TuiDomScreen)) throw new Error('expected TuiDomScreen');
  return { state, vt, screen: state.ui };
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

async function click(vt: VirtualTerminal, row: number, column = CHROME_GUTTER + 4): Promise<void> {
  await pointer(vt, 0, 'M', [column, row]);
  await pointer(vt, 0, 'm', [column, row]);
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

function countAnsiLeaves(root: Element): number {
  let count = root instanceof AnsiComponentElement ? 1 : 0;
  for (const child of root.children) count += countAnsiLeaves(child);
  return count;
}

class Swatches implements DomComponent {
  private readonly box = new Box();

  constructor() {
    for (const [label, alpha] of [
      ['hovered swatch', POINTER_TEXT_ALPHA.hovered],
      ['pressed swatch', POINTER_TEXT_ALPHA.pressed],
    ] as const) {
      const block = new TextBlock(label);
      block.style.backgroundColor = withAlpha(themeColor('text'), alpha);
      this.box.append(block);
    }
  }

  [DOM_ELEMENT](): Box {
    return this.box;
  }

  render(width: number): string[] {
    return renderElementToAnsiLines(this.box, width);
  }

  invalidate(): void {}
}

class NativeLinkedFold implements DomComponent {
  expanded = false;
  private readonly box = new Box();
  private readonly extra = new TextBlock('shown when native item opens');

  constructor() {
    const first = new TextBlock('open ');
    const link = new Span('native link');
    link.href = 'https://example.test/native-authorize';
    first.append(link, ' to sign in');
    const second = new TextBlock('second line of native item');
    this.extra.hidden = true;
    this.box.append(first, second, this.extra);
  }

  [DOM_ELEMENT](): Box {
    return this.box;
  }

  render(width: number): string[] {
    return renderElementToAnsiLines(this.box, width);
  }

  invalidate(): void {}

  setExpanded(expanded: boolean): void {
    this.expanded = expanded;
    this.extra.hidden = !expanded;
  }

  isExpanded(): boolean {
    return this.expanded;
  }

  hasHiddenContent(): boolean {
    return true;
  }
}

function addUser(state: State, id: string, text: string): void {
  const message = new UserMessageComponent(text);
  markTranscriptComponent(message, { id, kind: 'user', content: text, renderMode: 'plain' });
  state.transcriptContainer.addChild(message);
}

async function reportDarkBackground(vt: VirtualTerminal): Promise<void> {
  currentTheme.setTerminalBackground('#1E1E1E');
  vt.sendInput('\u001B]11;rgb:1e1e/1e1e/1e1e\u0007');
  vt.sendInput('\u001B[?1;2c');
  for (let frame = 0; frame < 3; frame++) await vt.waitForRender();
}

describe('native span links and group rows on the DOM host', () => {
  let chalkLevel = chalk.level;

  beforeEach(() => {
    chalkLevel = chalk.level;
    chalk.level = 3;
    setCapabilities({ images: null, trueColor: true, hyperlinks: true });
  });

  afterEach(() => {
    chalk.level = chalkLevel;
    resetCapabilitiesCache();
    currentTheme.setTerminalBackground(undefined);
    setExperimentalFeatures([]);
    vi.mocked(openUrl).mockClear();
    setLocale('en');
  });

  it('opens a native Span link on click without folding the item, while plain text beside it folds and expands', async () => {
    const { state, vt, screen } = await mount();
    const fold = new NativeLinkedFold();
    state.transcriptContainer.addChild(fold);
    state.transcriptContainer.addChild(new Text('tail\n'.repeat(3), 0, 0));
    screen.renderNow();
    await vt.flush();

    const firstRow = rowOf(vt, 'native link');
    const linkCol = screenRows(vt)[firstRow]!.indexOf('native link') + 2;
    await click(vt, firstRow, linkCol);
    expect(vi.mocked(openUrl).mock.calls).toEqual([['https://example.test/native-authorize']]);
    expect(fold.expanded).toBe(false);

    const plainCol = screenRows(vt)[firstRow]!.indexOf('to sign in') + 2;
    await click(vt, firstRow, plainCol);
    expect(fold.expanded).toBe(true);
    expect(rowOf(vt, 'shown when native item opens')).toBeGreaterThan(firstRow);
    expect(vi.mocked(openUrl).mock.calls).toHaveLength(1);
    screen.stop();
  });

  it('rejects clicks directly targeting a Span with href or a nested child Span', () => {
    const root = new Box();
    const block = new TextBlock();
    const link = new Span();
    link.href = 'https://example.test/direct';
    const nested = new Span('docs');
    link.append(nested);
    const plain = new Span('plain');
    block.append(link, plain);
    root.append(block);

    const clicks = new PlainClicks(() => false);
    const dispatch = (target: Element, type: 'pointerdown' | 'click'): TuiPointerEvent => {
      const event = new TuiPointerEvent(type, { x: 2, y: 1, button: 'left', buttons: type === 'pointerdown' ? 1 : 0 });
      Object.defineProperty(event, 'target', { value: target });
      return event;
    };

    const vt = new VirtualTerminal(20, 4);
    const screen = new TuiDomScreen(vt);
    screen.document.root.append(root);
    clicks.watch(screen.document.root);
    screen.start();
    screen.renderNow();
    vt.sendInput('\u001B[<0;3;2M');
    expect(clicks.accepts(dispatch(nested, 'click'))).toBe(false);
    expect(clicks.accepts(dispatch(link, 'click'))).toBe(false);
    expect(clicks.accepts(dispatch(plain, 'click'))).toBe(true);
    screen.stop();
  });

  it('mounts TranscriptGroupComponent collapsed and expanded rows, Show less, and tail without AnsiComponentElement', async () => {
    const { state, vt, screen } = await mount();
    await reportDarkBackground(vt);
    state.transcriptContainer.setPresentationOptions({
      fullscreen: true,
      toolCallDensity: 'compact',
      thinking: 'grouped',
    });
    const timeline = new TurnTimeline();
    timeline.turnStarted();
    timeline.thinkingDelta('Streaming tail reasoning paragraph.');
    state.transcriptContainer.setTimeline(timeline);

    state.transcriptContainer.addChild(new Swatches());
    addUser(state, 'u1', 'inspect thirty files');
    const thought = new ThinkingComponent('Plan all thirty reads carefully.', true, 'finalized');
    thought.finalize({ known: true, ms: 2_000 });
    state.transcriptContainer.addChild(thought);
    for (let i = 0; i < 28; i++) {
      state.transcriptContainer.addChild(
        new ToolCallComponent(
          { id: `r-${String(i)}`, name: 'Read', args: { path: `/work/dir/file-${String(i)}.ts` } },
          { tool_call_id: `r-${String(i)}`, output: 'const ok = true;', is_error: false },
          undefined,
          '/work',
        ),
      );
    }
    screen.renderNow();
    await vt.flush();

    const transcriptRoot = state.transcriptContainer[DOM_ELEMENT]();
    const groupElement = transcriptRoot.children[2]!;
    expect(countAnsiLeaves(groupElement)).toBe(0);

    const hovered = backgroundAt(vt, [CHROME_GUTTER, rowOf(vt, 'hovered swatch')]);
    const pressed = backgroundAt(vt, [CHROME_GUTTER, rowOf(vt, 'pressed swatch')]);
    const summaryRow = rowOf(vt, 'Thought for 2s, read 28 files');
    const tailRow = rowOf(vt, '└ Streaming tail reasoning paragraph.');
    expect(summaryRow).toBeGreaterThan(0);
    expect(tailRow).toBe(summaryRow + 1);

    await pointer(vt, 35, 'M', [CHROME_GUTTER + 4, tailRow]);
    expect(backgroundAt(vt, [CHROME_GUTTER + 1, summaryRow])).toBe(hovered);
    expect(backgroundAt(vt, [CHROME_GUTTER + 4, tailRow])).toBe(hovered);

    await pointer(vt, 35, 'M', [CHROME_GUTTER + 4, summaryRow]);
    expect(backgroundAt(vt, [CHROME_GUTTER + 1, summaryRow])).toBe(hovered);
    expect(backgroundAt(vt, [WIDTH - CHROME_GUTTER - 1, summaryRow])).toBe(hovered);
    await pointer(vt, 0, 'M', [CHROME_GUTTER + 4, summaryRow]);
    expect(backgroundAt(vt, [CHROME_GUTTER + 4, summaryRow])).toBe(pressed);
    await pointer(vt, 0, 'm', [CHROME_GUTTER + 4, summaryRow]);

    expect(countAnsiLeaves(groupElement)).toBe(0);
    const showLessRow = rowOf(vt, 'Show less');
    expect(showLessRow).toBeGreaterThan(0);
    await pointer(vt, 35, 'M', [CHROME_GUTTER + 3, showLessRow]);
    expect(backgroundAt(vt, [CHROME_GUTTER + 3, showLessRow])).toBe(hovered);
    expect(backgroundAt(vt, [WIDTH - CHROME_GUTTER - 1, showLessRow])).toBe(hovered);

    screen.scrollToTop();
    await vt.waitForRender();
    expect(rowOf(vt, '├ Thought for 2s')).toBeGreaterThan(0);
    screen.stop();
  });

  it('mounts unfolded TranscriptRowComponent rows as native elements with hover light and clean copy', async () => {
    const { state, vt, screen } = await mount();
    await reportDarkBackground(vt);
    state.transcriptContainer.setPresentationOptions({
      fullscreen: true,
      toolCallDensity: 'balanced',
      thinking: 'grouped',
    });
    addUser(state, 'u1', 'run write command');
    const bash = new ToolCallComponent(
      { id: 'call-write-bash', name: 'Bash', args: { command: 'npm run build' } },
      { tool_call_id: 'call-write-bash', output: 'built target 1\nbuilt target 2', is_error: false },
      undefined,
      '/work',
    );
    state.transcriptContainer.addChild(bash);
    state.transcriptContainer.addChild(new Swatches());
    screen.renderNow();
    await vt.flush();

    const transcriptRoot = state.transcriptContainer[DOM_ELEMENT]();
    const rowElement = transcriptRoot.children[1]!;
    expect(rowElement).toBeInstanceOf(Box);

    const hovered = backgroundAt(vt, [CHROME_GUTTER, rowOf(vt, 'hovered swatch')]);
    const bashRow = rowOf(vt, 'Bash npm run build');
    expect(bashRow).toBeGreaterThan(0);
    await pointer(vt, 35, 'M', [CHROME_GUTTER + 4, bashRow]);
    expect(backgroundAt(vt, [CHROME_GUTTER + 4, bashRow])).toBe(hovered);

    const copied = await drag(
      vt,
      [0, rowOf(vt, 'run write command')],
      [WIDTH - 1, bashRow],
    );
    expect(copied).toBe('run write command\n\nnpm run build');
    screen.stop();
  });

  it('mounts ReadGroupComponent as native elements with header hover light, click expansion, and clean copy', async () => {
    const { state, vt, screen } = await mount();
    await reportDarkBackground(vt);
    state.transcriptContainer.setPresentationOptions({
      fullscreen: true,
      toolCallDensity: 'ungrouped',
      thinking: 'ungrouped',
    });
    state.transcriptContainer.addChild(new Swatches());
    addUser(state, 'u1', 'read two files');

    const group = new ReadGroupComponent(screen);
    group.attach(
      'r1',
      new ToolCallComponent(
        { id: 'r1', name: 'Read', args: { path: 'src/alpha.ts' } },
        { tool_call_id: 'r1', output: 'a\nb\nc', is_error: false },
      ),
    );
    group.attach(
      'r2',
      new ToolCallComponent(
        { id: 'r2', name: 'Read', args: { path: 'src/beta.ts' } },
        { tool_call_id: 'r2', output: 'd\ne', is_error: false },
      ),
    );
    state.transcriptContainer.addChild(group);
    screen.renderNow();
    await vt.flush();

    expect(DOM_ELEMENT in group).toBe(true);
    const groupEl = group[DOM_ELEMENT]();
    expect(countAnsiLeaves(groupEl)).toBe(0);

    const hovered = backgroundAt(vt, [CHROME_GUTTER, rowOf(vt, 'hovered swatch')]);
    const pressed = backgroundAt(vt, [CHROME_GUTTER, rowOf(vt, 'pressed swatch')]);
    const headerRow = rowOf(vt, 'Read 2 files · 5 lines');
    expect(headerRow).toBeGreaterThan(0);

    await pointer(vt, 35, 'M', [CHROME_GUTTER + 4, headerRow]);
    expect(backgroundAt(vt, [CHROME_GUTTER + 4, headerRow])).toBe(hovered);
    await pointer(vt, 0, 'M', [CHROME_GUTTER + 4, headerRow]);
    expect(backgroundAt(vt, [CHROME_GUTTER + 4, headerRow])).toBe(pressed);
    await pointer(vt, 0, 'm', [CHROME_GUTTER + 4, headerRow]);

    expect(group.isExpanded()).toBe(true);
    expect(countAnsiLeaves(groupEl)).toBe(0);
    expect(rowOf(vt, '├─ src/alpha.ts · 3 lines')).toBe(headerRow + 1);
    const lastFileRow = rowOf(vt, '└─ src/beta.ts · 2 lines');
    expect(lastFileRow).toBe(headerRow + 2);

    const copied = await drag(vt, [0, headerRow], [WIDTH - 1, lastFileRow]);
    expect(copied).toBe(
      ['Read 2 files · 5 lines', 'src/alpha.ts · 3 lines', 'src/beta.ts · 2 lines'].join('\n'),
    );
    screen.stop();
  });

  it('mounts AgentGroupComponent as native elements and copies rows without bullets, tree guides, or detach hint', async () => {
    const { state, vt, screen } = await mount();
    addUser(state, 'u1', 'spawn two agents');

    const group = new AgentGroupComponent(screen);
    const running = new ToolCallComponent(
      { id: 'ag1', name: 'Agent', args: { description: 'inspect repo' } },
      undefined,
      screen,
    );
    running.onSubagentSpawned({ agentId: 'sub_1', agentName: 'explore', runInBackground: false });
    running.onSubagentStarted({ agentId: 'sub_1', agentName: 'explore', runInBackground: false });
    running.markForegroundTaskRunning();

    const failed = new ToolCallComponent(
      { id: 'ag2', name: 'Agent', args: { description: 'run checks' } },
      undefined,
      screen,
    );
    failed.onSubagentSpawned({ agentId: 'sub_2', agentName: 'coder', runInBackground: false });
    failed.onSubagentFailed({ error: 'lint failed' });

    group.attach('ag1', running);
    group.attach('ag2', failed);
    state.transcriptContainer.addChild(group);
    addUser(state, 'u2', 'after agents');
    screen.renderNow();
    await vt.flush();

    expect(DOM_ELEMENT in group).toBe(true);
    const groupEl = group[DOM_ELEMENT]();
    expect(countAnsiLeaves(groupEl)).toBe(0);
    expect(rowOf(vt, 'Press Ctrl+B to run in background')).toBeGreaterThan(0);

    const copied = await drag(
      vt,
      [0, rowOf(vt, 'Running 2 agents')],
      [WIDTH - 1, rowOf(vt, 'after agents')],
    );
    expect(copied).toBeDefined();
    expect(copied).not.toContain('●');
    expect(copied).not.toContain('├─');
    expect(copied).not.toContain('└─');
    expect(copied).not.toContain('│');
    expect(copied).not.toContain('✗');
    expect(copied).not.toContain('Press Ctrl+B');
    expect(copied).toContain('explore · inspect repo');
    expect(copied).toContain('Still working…');
    expect(copied).toContain('coder · run checks');
    expect(copied).toContain('Error: lint failed');

    group.dispose();
    running.dispose();
    failed.dispose();
    screen.stop();
  });

  it('mounts ShellExecutionComponent, TruncatedOutputComponent, TodoCardBody, CardOnly, and TruncatedHeaderLine as native elements with clean copy', async () => {
    const { state, vt, screen } = await mount();
    state.transcriptContainer.setPresentationOptions({
      fullscreen: true,
      toolCallDensity: 'ungrouped',
      thinking: 'ungrouped',
    });

    const header = new TruncatedHeaderLine({
      marker: '● ',
      head: 'Ran a command · $ ',
      flex: { text: 'echo clean', keep: 'head' },
      tail: ' · 5 lines',
    });
    const shell = new ShellExecutionComponent({
      command: 'printf hello\nprintf world',
      showCommand: true,
      result: {
        tool_call_id: 'sh-1',
        output: 'line1\nline2\nline3\nline4\nline5',
        is_error: false,
      },
      expanded: false,
    });
    const todos = new TodoCardBody(
      [
        { title: 'done task', status: 'done' },
        { title: 'active task', status: 'in_progress' },
        { title: 'queued 1', status: 'pending' },
        { title: 'queued 2', status: 'pending' },
      ],
      false,
    );
    const cardOnly = new CardOnly(new TruncatedOutputComponent('alpha\nbeta', { expanded: true, isError: false }));

    for (const part of [header, shell, todos, cardOnly]) {
      expect(DOM_ELEMENT in part).toBe(true);
      expect(countAnsiLeaves(part[DOM_ELEMENT]())).toBe(0);
      state.transcriptContainer.addChild(part);
    }
    screen.renderNow();
    await vt.flush();

    const copied = await drag(
      vt,
      [0, rowOf(vt, 'Ran a command')],
      [WIDTH - 1, rowOf(vt, 'beta')],
    );
    expect(copied).toBe(
      [
        'Ran a command · $ echo clean · 5 lines',
        'printf hello',
        'printf world',
        'line1',
        'line2',
        'line3',
        'done task',
        'active task',
        'alpha',
        'beta',
      ].join('\n'),
    );
    screen.stop();
  });

  it('mounts ShellRunComponent as native elements with hover light on its fold hint, click expansion, and clean copy', async () => {
    const { state, vt, screen } = await mount();
    await reportDarkBackground(vt);
    state.transcriptContainer.addChild(new Swatches());
    addUser(state, 'u1', '$ seq 1 15');

    const run = new ShellRunComponent(() => screen.requestRender());
    state.transcriptContainer.addChild(run);
    run.finish(
      Array.from({ length: 15 }, (_, index) => `out-${String(index + 1)}`).join('\n'),
      '',
      false,
    );
    screen.renderNow();
    await vt.flush();

    expect(DOM_ELEMENT in run).toBe(true);
    const runEl = run[DOM_ELEMENT]();
    expect(countAnsiLeaves(runEl)).toBe(0);

    const hovered = backgroundAt(vt, [CHROME_GUTTER, rowOf(vt, 'hovered swatch')]);
    const pressed = backgroundAt(vt, [CHROME_GUTTER, rowOf(vt, 'pressed swatch')]);
    const hintRow = rowOf(vt, '… (5 more lines, ctrl+o to expand)');
    expect(hintRow).toBeGreaterThan(0);

    await pointer(vt, 35, 'M', [CHROME_GUTTER + 4, hintRow]);
    expect(backgroundAt(vt, [CHROME_GUTTER + 4, hintRow])).toBe(hovered);
    await pointer(vt, 0, 'M', [CHROME_GUTTER + 4, hintRow]);
    expect(backgroundAt(vt, [CHROME_GUTTER + 4, hintRow])).toBe(pressed);

    const copiedCollapsed = await drag(
      vt,
      [0, rowOf(vt, 'out-1')],
      [WIDTH - 1, hintRow],
    );
    expect(copiedCollapsed).toBe(
      Array.from({ length: 10 }, (_, index) => `out-${String(index + 1)}`).join('\n'),
    );

    await click(vt, hintRow);
    expect(run.isExpanded()).toBe(true);
    expect(countAnsiLeaves(runEl)).toBe(0);
    expect(rowOf(vt, 'out-15')).toBeGreaterThan(0);

    run.dispose();
    screen.stop();
  });

  it('mounts ToolCallComponent cards across all tool kinds as native elements, lights expandable headers on hover, and draws no light when background is unknown or card has no hidden content', async () => {
    setExperimentalFeatures([{ id: 'notify_user', enabled: true }]);
    const { state, vt, screen } = await mount();
    state.transcriptContainer.setPresentationOptions({
      fullscreen: true,
      toolCallDensity: 'ungrouped',
      thinking: 'ungrouped',
    });

    const bash = new ToolCallComponent(
      {
        id: 'tc-bash',
        name: 'Bash',
        args: { command: 'echo alpha\necho beta' },
        display: { kind: 'command', command: 'echo alpha\necho beta', cwd: '/work/sub' },
      },
      { tool_call_id: 'tc-bash', output: 'alpha\nbeta', is_error: false },
      screen,
      '/work',
    );
    const shortWrite = new ToolCallComponent(
      { id: 'tc-short-write', name: 'Write', args: { path: 'a.ts', content: 'const a = 1;' } },
      { tool_call_id: 'tc-short-write', output: 'Wrote 12 bytes to a.ts', is_error: false },
    );
    const mediaPayload = JSON.stringify([
      { type: 'text', text: '<image path="assets/logo.png">' },
      { type: 'image_url', imageUrl: { url: 'data:image/png;base64,AAAA' } },
    ]);
    const media = new ToolCallComponent(
      { id: 'tc-media', name: 'ReadMediaFile', args: { path: 'assets/logo.png' } },
      { tool_call_id: 'tc-media', output: mediaPayload, is_error: false },
    );
    const grep = new ToolCallComponent(
      { id: 'tc-grep', name: 'Grep', args: { pattern: 'foo' } },
      { tool_call_id: 'tc-grep', output: 'src/a.ts:1:foo\nsrc/b.ts:2:foo', is_error: false },
    );
    const waitFor = new ToolCallComponent(
      { id: 'tc-wait', name: 'WaitFor', args: { task_id: 'bg-1' } },
      {
        tool_call_id: 'tc-wait',
        output: 'wait_status: completed\nwaited_ms: 1200\ntask_id: bg-1\n[finished]\nstatus: completed\ndescription: run suite',
        is_error: false,
      },
    );
    const goal = new ToolCallComponent(
      { id: 'tc-goal', name: 'GetGoal', args: {} },
      {
        tool_call_id: 'tc-goal',
        output: JSON.stringify({
          goal: {
            objective: 'Migrate tools to native DOM',
            status: 'active',
            turnsUsed: 2,
            tokensUsed: 1500,
            wallClockMs: 5000,
          },
        }),
        is_error: false,
      },
    );
    const swarm = new ToolCallComponent(
      { id: 'tc-swarm', name: 'AgentSwarm', args: {} },
      { tool_call_id: 'tc-swarm', output: '2 completed, 1 failed', is_error: false },
    );
    const notify = new ToolCallComponent(
      {
        id: 'tc-notify',
        name: 'NotifyUser',
        args: {
          title: 'Migration update ready for inspection across narrow terminals and long headers',
          message: 'All **tool cards** now mount natively.',
        },
      },
      { tool_call_id: 'tc-notify', output: 'Update shown to the user.', is_error: false },
      screen,
    );

    const cards = [bash, shortWrite, media, grep, waitFor, goal, swarm, notify];
    state.transcriptContainer.addChild(new Swatches());
    state.transcriptContainer.addChild(bash);
    state.transcriptContainer.addChild(shortWrite);
    for (const card of cards) {
      expect(DOM_ELEMENT in card).toBe(true);
      const el = card[DOM_ELEMENT]();
      expect(countAnsiLeaves(el)).toBe(0);
      card.setExpanded(true);
      expect(countAnsiLeaves(el)).toBe(0);
      card.setExpanded(false);
      expect(countAnsiLeaves(el)).toBe(0);
    }

    screen.renderNow();
    await vt.flush();

    const bashHeaderRow = rowOf(vt, 'Ran a command · $ echo alpha');
    const shortWriteHeaderRow = rowOf(vt, 'Used Write (a.ts)');
    expect(bashHeaderRow).toBeGreaterThan(0);
    expect(shortWriteHeaderRow).toBeGreaterThan(0);

    await pointer(vt, 35, 'M', [CHROME_GUTTER + 4, bashHeaderRow]);
    expect(backgroundAt(vt, [CHROME_GUTTER + 4, bashHeaderRow])).toBe('0:-1');

    await reportDarkBackground(vt);
    const hovered = backgroundAt(vt, [CHROME_GUTTER, rowOf(vt, 'hovered swatch')]);
    const pressed = backgroundAt(vt, [CHROME_GUTTER, rowOf(vt, 'pressed swatch')]);

    await pointer(vt, 35, 'M', [CHROME_GUTTER + 4, bashHeaderRow]);
    expect(backgroundAt(vt, [CHROME_GUTTER + 4, bashHeaderRow])).toBe(hovered);
    await pointer(vt, 0, 'M', [CHROME_GUTTER + 4, bashHeaderRow]);
    expect(backgroundAt(vt, [CHROME_GUTTER + 4, bashHeaderRow])).toBe(pressed);
    await pointer(vt, 0, 'm', [CHROME_GUTTER + 4, bashHeaderRow]);
    expect(bash.isExpanded()).toBe(true);

    const updatedShortWriteRow = rowOf(vt, 'Used Write (a.ts)');
    await pointer(vt, 35, 'M', [CHROME_GUTTER + 4, updatedShortWriteRow]);
    expect(backgroundAt(vt, [CHROME_GUTTER + 4, updatedShortWriteRow])).toBe('0:-1');
    screen.stop();
  });

  it('copies Write, Edit, AskUserQuestion, and single-subagent ToolCallComponent cards cleanly without bullets, line numbers, diff gutters, fold hints, or box-drawing bars', async () => {
    const { state, vt, screen } = await mount(60);
    state.transcriptContainer.setPresentationOptions({
      fullscreen: true,
      toolCallDensity: 'ungrouped',
      thinking: 'ungrouped',
    });

    const writeLines = [
      'alpha',
      '',
      'l3',
      'l4',
      'l5',
      'l6',
      'l7',
      'l8',
      'l9',
      'l10',
      'l11',
      'l12',
      'l13',
    ];
    const write = new ToolCallComponent(
      {
        id: 'tc-write',
        name: 'Write',
        args: {
          path: 'notes.txt',
          content: writeLines.join('\n'),
        },
      },
      { tool_call_id: 'tc-write', output: 'Wrote 48 bytes to notes.txt', is_error: false },
    );
    const oldLines = Array.from({ length: 12 }, (_, idx) => `line-${String(idx + 1)}`);
    const newLines = [...oldLines];
    newLines[0] = 'line-1-updated';
    newLines[11] = 'line-12-updated';
    const edit = new ToolCallComponent(
      {
        id: 'tc-edit',
        name: 'Edit',
        args: {
          path: 'edit.txt',
          old_string: oldLines.join('\n'),
          new_string: newLines.join('\n'),
        },
      },
      { tool_call_id: 'tc-edit', output: 'Replaced 1 occurrence in edit.txt', is_error: false },
    );
    const ask = new ToolCallComponent(
      { id: 'tc-ask', name: 'AskUserQuestion', args: {} },
      {
        tool_call_id: 'tc-ask',
        output: JSON.stringify({ answers: { 'Target host?': 'TuiDomScreen' } }),
        is_error: false,
      },
    );
    const subagent = new ToolCallComponent(
      { id: 'tc-agent', name: 'Agent', args: { description: 'audit styles' } },
      undefined,
      screen,
    );
    subagent.onSubagentSpawned({ agentId: 'agent-9', agentName: 'auditor', runInBackground: false });
    subagent.appendSubToolCall({ id: 'sub-1', name: 'Read', args: { path: 'theme.ts' } });
    subagent.appendSubagentText('Checked token alpha.\nChecked token beta.', 'text');

    for (const card of [write, edit, ask, subagent]) {
      state.transcriptContainer.addChild(card);
      expect(countAnsiLeaves(card[DOM_ELEMENT]())).toBe(0);
    }
    screen.renderNow();
    await vt.flush();

    const writeCopied = await drag(
      vt,
      [0, rowOf(vt, 'Used Write (notes.txt)')],
      [WIDTH - 1, rowOf(vt, '… (3 more lines, 13 total, ctrl+o to expand)')],
    );
    expect(writeCopied).toBe(
      ['Used Write (notes.txt) · 13 lines', ...writeLines.slice(0, 10)].join('\n'),
    );

    const editStart = rowOf(vt, 'Used Edit (edit.txt)');
    const askEnd = rowOf(vt, 'TuiDomScreen');
    const midCopied = await drag(vt, [0, editStart], [WIDTH - 1, askEnd]);
    expect(midCopied).toBeDefined();
    expect(midCopied).not.toContain('●');
    expect(midCopied).not.toContain('unchanged lines');
    expect(midCopied).not.toContain('more change');
    expect(midCopied).not.toContain('Q  ');
    expect(midCopied).not.toContain('→');
    expect(midCopied).not.toMatch(/^\s*\d+\s+[+-]/m);
    expect(midCopied).toContain('- line-1');
    expect(midCopied).toContain('+ line-1-updated');
    expect(midCopied).toContain('Target host?\nTuiDomScreen');

    const agentCopied = await drag(
      vt,
      [0, rowOf(vt, 'Auditor Agent')],
      [WIDTH - 1, rowOf(vt, 'Checked token beta.')],
    );
    expect(agentCopied).toBeDefined();
    expect(agentCopied).not.toContain('│');
    expect(agentCopied).toContain('Checked token alpha.\nChecked token beta.');

    subagent.dispose();
    screen.stop();
  });

  it('lights the hidden-changes hint of an Edit card on hover in Chinese', async () => {
    setLocale('zh');
    const { state, vt, screen } = await mount();
    await reportDarkBackground(vt);
    state.transcriptContainer.setPresentationOptions({
      fullscreen: true,
      toolCallDensity: 'ungrouped',
      thinking: 'ungrouped',
    });
    state.transcriptContainer.addChild(new Swatches());
    const lines = Array.from({ length: 12 }, (_, index) => `line-${String(index + 1)}`);
    state.transcriptContainer.addChild(
      new ToolCallComponent(
        {
          id: 'tc-edit',
          name: 'Edit',
          args: {
            path: 'edit.txt',
            old_string: lines.join('\n'),
            new_string: lines.map((line) => `${line} updated`).join('\n'),
          },
        },
        { tool_call_id: 'tc-edit', output: 'Replaced 1 occurrence in edit.txt', is_error: false },
      ),
    );
    screen.renderNow();
    await vt.flush();

    const hint = rowOf(vt, 'ctrl+o 展开');
    await pointer(vt, 35, 'M', [CHROME_GUTTER + 4, hint]);
    expect(backgroundAt(vt, [CHROME_GUTTER + 4, hint])).toBe(
      backgroundAt(vt, [CHROME_GUTTER, rowOf(vt, 'hovered swatch')]),
    );
    screen.stop();
  });

  it('renders expanded tool details inside TranscriptGroupComponent as native elements without AnsiComponentElement and copies without tree guides', async () => {
    const { state, vt, screen } = await mount();
    state.transcriptContainer.setPresentationOptions({
      fullscreen: true,
      toolCallDensity: 'compact',
      thinking: 'grouped',
    });
    addUser(state, 'u1', 'inspect and search');

    const read1 = new ToolCallComponent(
      { id: 'g-r1', name: 'Read', args: { path: '/work/src/one.ts' } },
      { tool_call_id: 'g-r1', output: 'export const one = 1;', is_error: false },
      undefined,
      '/work',
    );
    const grep1 = new ToolCallComponent(
      { id: 'g-g1', name: 'Grep', args: { pattern: 'one' } },
      { tool_call_id: 'g-g1', output: 'src/one.ts:1:export const one = 1;', is_error: false },
      undefined,
      '/work',
    );
    state.transcriptContainer.addChild(read1);
    state.transcriptContainer.addChild(grep1);
    screen.renderNow();
    await vt.flush();

    const summaryRow = rowOf(vt, 'Read 1 file, searched 1 pattern');
    expect(summaryRow).toBeGreaterThan(0);
    await click(vt, summaryRow);

    const grepRow = rowOf(vt, 'Search "one"');
    expect(grepRow).toBeGreaterThan(0);
    await click(vt, grepRow);

    const transcriptRoot = state.transcriptContainer[DOM_ELEMENT]();
    expect(countAnsiLeaves(transcriptRoot)).toBe(0);
    const detailRow = rowOf(vt, 'src/one.ts:1:export const one = 1;');
    expect(detailRow).toBeGreaterThan(grepRow);

    const readRow = rowOf(vt, `├ Read ${join('src', 'one.ts')}`);
    expect(readRow).toBeGreaterThan(summaryRow);
    const copied = await drag(vt, [0, readRow], [WIDTH - 1, detailRow]);
    expect(copied).toBe(`${join('src', 'one.ts')}\none\nsrc/one.ts:1:export const one = 1;`);

    state.transcriptContainer.setPresentationOptions({
      fullscreen: true,
      toolCallDensity: 'balanced',
      thinking: 'grouped',
    });
    addUser(state, 'u2', 'now run bash');
    const bash = new ToolCallComponent(
      { id: 'g-b1', name: 'Bash', args: { command: 'echo row-detail' } },
      { tool_call_id: 'g-b1', output: 'row-out-1\nrow-out-2\nrow-out-3\nrow-out-4', is_error: false },
      undefined,
      '/work',
    );
    state.transcriptContainer.addChild(bash);
    screen.renderNow();
    await vt.flush();

    const bashRow = rowOf(vt, 'Bash echo row-detail');
    expect(bashRow).toBeGreaterThan(0);
    await click(vt, bashRow);
    expect(countAnsiLeaves(transcriptRoot)).toBe(0);
    const bashDetailEnd = rowOf(vt, 'row-out-4');
    expect(bashDetailEnd).toBeGreaterThan(bashRow);
    const rowCopied = await drag(vt, [0, rowOf(vt, 'Bash echo row-detail')], [WIDTH - 1, bashDetailEnd]);
    expect(rowCopied).toBe(
      ['echo row-detail', 'row-out-1', 'row-out-2', 'row-out-3', 'row-out-4'].join('\n'),
    );
    screen.stop();
  });

  it('copies only the targets of grouped tool rows, nothing of a collapsed summary, and opens a row on a click', async () => {
    const { state, vt, screen } = await mount();
    try {
      state.transcriptContainer.setPresentationOptions({
        fullscreen: true,
        toolCallDensity: 'compact',
        thinking: 'grouped',
      });
      addUser(state, 'u1', 'inspect files');
      const read = (index: number, output: string, isError: boolean): ToolCallComponent =>
        new ToolCallComponent(
          { id: `sel-read-${String(index)}`, name: 'Read', args: { path: `/work/src/deep/file-${String(index)}.ts` } },
          { tool_call_id: `sel-read-${String(index)}`, output, is_error: isError },
          undefined,
          '/work',
        );
      state.transcriptContainer.addChild(read(0, 'const zero = 0;', false));
      state.transcriptContainer.addChild(read(1, 'no such file', true));
      state.transcriptContainer.addChild(
        new ToolCallComponent(
          { id: 'sel-bash', name: 'Bash', args: { command: 'npm test' } },
          { tool_call_id: 'sel-bash', output: 'all passed', is_error: false },
          undefined,
          '/work',
        ),
      );
      addUser(state, 'u2', 'after group');
      screen.renderNow();
      await vt.flush();

      const summary = rowOf(vt, 'Read 2 files, ran 1 command');
      expect(await drag(vt, [0, summary], [WIDTH - 1, summary])).toBeUndefined();
      expect(highlighted(vt, summary)).toBe('');
      expect(await drag(vt, [0, rowOf(vt, 'inspect files')], [WIDTH - 1, rowOf(vt, 'after group')])).toBe(
        ['inspect files', 'after group'].join('\n\n'),
      );
      expect(highlighted(vt, summary)).toBe('');

      await click(vt, summary);
      const zero = join('src', 'deep', 'file-0.ts');
      const one = join('src', 'deep', 'file-1.ts');
      const top = rowOf(vt, `├ Read ${zero}`);
      expect(screenRows(vt).slice(top, top + 3).map((row) => row.slice(CHROME_GUTTER))).toEqual([
        `├ Read ${zero}`,
        `├ Read ${one} · failed`,
        '└ Bash npm test',
      ]);

      const pathAt = CHROME_GUTTER + '├ Read '.length;
      expect(await drag(vt, [0, top], [WIDTH - 1, top + 2])).toBe([zero, one, 'npm test'].join('\n'));
      expect([top, top + 1, top + 2].map((row) => highlighted(vt, row))).toEqual([zero, one, 'npm test']);

      expect(await drag(vt, [pathAt, top], [pathAt + zero.length - 1, top])).toBe(zero);
      expect(rowOf(vt, 'const zero = 0;')).toBe(-1);

      await click(vt, top + 1, pathAt + 2);
      const detail = rowOf(vt, 'no such file');
      expect(detail).toBeGreaterThan(top + 1);
      expect(await drag(vt, [0, top + 1], [WIDTH - 1, detail])).toBe(`${one}\nno such file`);
      await click(vt, top + 1, pathAt + 2);
      expect(rowOf(vt, 'no such file')).toBe(-1);
    } finally {
      screen.stop();
    }
  });

  it('copies only the target of a single-tool group title, collapsed or open, and toggles it on a click', async () => {
    const { state, vt, screen } = await mount();
    try {
      state.transcriptContainer.setPresentationOptions({
        fullscreen: true,
        toolCallDensity: 'compact',
        thinking: 'grouped',
      });
      addUser(state, 'u1', 'read one file');
      state.transcriptContainer.addChild(
        new ToolCallComponent(
          { id: 'sel-only', name: 'Read', args: { path: '/work/src/only.ts' } },
          { tool_call_id: 'sel-only', output: 'no such file', is_error: true },
          undefined,
          '/work',
        ),
      );
      addUser(state, 'u2', 'after one');
      screen.renderNow();
      await vt.flush();

      const path = join('src', 'only.ts');
      const title = rowOf(vt, `Read ${path} · failed`);
      expect(screenRows(vt)[title]!.slice(CHROME_GUTTER)).toBe(`  Read ${path} · failed`);
      const pathAt = CHROME_GUTTER + '  Read '.length;
      expect(await drag(vt, [0, rowOf(vt, 'read one file')], [WIDTH - 1, rowOf(vt, 'after one')])).toBe(
        ['read one file', path, 'after one'].join('\n\n'),
      );
      expect(highlighted(vt, title)).toBe(path);
      expect(await drag(vt, [0, title], [WIDTH - 1, title])).toBe(path);
      expect(highlighted(vt, title)).toBe(path);

      expect(await drag(vt, [pathAt, title], [pathAt + path.length - 1, title])).toBe(path);
      expect(rowOf(vt, 'no such file')).toBe(-1);

      await click(vt, title, pathAt + 2);
      expect(screenRows(vt)[title]!.slice(CHROME_GUTTER)).toBe(`● Read ${path} · failed`);
      expect(rowOf(vt, 'no such file')).toBeGreaterThan(title);
      expect(await drag(vt, [0, title], [WIDTH - 1, title])).toBe(path);
      expect(highlighted(vt, title)).toBe(path);

      await click(vt, title, pathAt + 2);
      expect(rowOf(vt, 'no such file')).toBe(-1);
      expect(rowOf(vt, `  Read ${path} · failed`)).toBe(title);
    } finally {
      screen.stop();
    }
  });

  it('copies the command of a single-command group without its $ prompt, collapsed or open', async () => {
    const { state, vt, screen } = await mount();
    try {
      state.transcriptContainer.setPresentationOptions({
        fullscreen: true,
        toolCallDensity: 'compact',
        thinking: 'grouped',
      });
      addUser(state, 'u1', 'run the tests');
      state.transcriptContainer.addChild(
        new ToolCallComponent(
          { id: 'sel-shell', name: 'Bash', args: { command: 'npm test' } },
          { tool_call_id: 'sel-shell', output: 'all passed', is_error: false },
          undefined,
          '/work',
        ),
      );
      addUser(state, 'u2', 'after the tests');
      screen.renderNow();
      await vt.flush();

      const title = rowOf(vt, '$ npm test');
      expect(screenRows(vt)[title]!.slice(CHROME_GUTTER)).toBe('  $ npm test');
      const promptAt = CHROME_GUTTER + '  '.length;
      const commandAt = promptAt + '$ '.length;
      expect(await drag(vt, [0, rowOf(vt, 'run the tests')], [WIDTH - 1, rowOf(vt, 'after the tests')])).toBe(
        ['run the tests', 'npm test', 'after the tests'].join('\n\n'),
      );
      expect(await drag(vt, [0, title], [WIDTH - 1, title])).toBe('npm test');
      expect(vt.getCell(promptAt, title).inverse).toBe(false);
      expect(vt.getCell(promptAt + 1, title).inverse).toBe(false);
      expect(vt.getCell(commandAt, title).inverse).toBe(true);
      expect(vt.getCell(commandAt + 'npm test'.length - 1, title).inverse).toBe(true);

      await click(vt, title, promptAt);
      expect(screenRows(vt)[title]!.slice(CHROME_GUTTER)).toBe('● $ npm test');
      expect(rowOf(vt, 'all passed')).toBeGreaterThan(title);
      expect(await drag(vt, [0, title], [WIDTH - 1, title])).toBe('npm test');
      expect(vt.getCell(promptAt, title).inverse).toBe(false);
      expect(vt.getCell(promptAt + 1, title).inverse).toBe(false);
      expect(vt.getCell(commandAt, title).inverse).toBe(true);
    } finally {
      screen.stop();
    }
  });

  it('copies a CRLF command from a single-command title without its carriage return, collapsed or open', async () => {
    const { state, vt, screen } = await mount();
    try {
      state.transcriptContainer.setPresentationOptions({
        fullscreen: true,
        toolCallDensity: 'compact',
        thinking: 'grouped',
      });
      addUser(state, 'u1', 'run the checks');
      state.transcriptContainer.addChild(
        new ToolCallComponent(
          { id: 'sel-crlf', name: 'Bash', args: { command: 'npm test\r\nnpm run lint' } },
          { tool_call_id: 'sel-crlf', output: 'all passed', is_error: false },
          undefined,
          '/work',
        ),
      );
      addUser(state, 'u2', 'after the checks');
      screen.renderNow();
      await vt.flush();

      const title = rowOf(vt, '$ npm test');
      const twoRows = (): string[] => screenRows(vt).slice(title, title + 2).map((row) => row.slice(CHROME_GUTTER));
      expect(twoRows()).toEqual(['  $ npm test…', '']);
      expect(await drag(vt, [0, rowOf(vt, 'run the checks')], [WIDTH - 1, rowOf(vt, 'after the checks')])).toBe(
        ['run the checks', 'npm test\nnpm run lint', 'after the checks'].join('\n\n'),
      );
      expect(await drag(vt, [0, title], [WIDTH - 1, title + 1])).toBe('npm test\nnpm run lint');
      expect([highlighted(vt, title), highlighted(vt, title + 1)]).toEqual(['npm test', '']);

      await click(vt, title, CHROME_GUTTER + 2);
      expect(twoRows()).toEqual(['● $ npm test', '  npm run lint']);
      expect(await drag(vt, [0, title], [WIDTH - 1, title])).toBe('npm test');
      expect([highlighted(vt, title), highlighted(vt, title + 1)]).toEqual(['npm test', '']);
    } finally {
      screen.stop();
    }
  });

  it('copies a target without the quotes and words its label adds, and nothing from rows that show no target', async () => {
    const { state, vt, screen } = await mount(40);
    try {
      state.transcriptContainer.setPresentationOptions({
        fullscreen: true,
        toolCallDensity: 'compact',
        thinking: 'grouped',
      });
      const tool = (id: string, name: string, args: Record<string, unknown>): ToolCallComponent =>
        new ToolCallComponent({ id, name, args }, { tool_call_id: id, output: 'done', is_error: false }, undefined, '/work');
      addUser(state, 'u1', 'look around');
      state.transcriptContainer.addChild(tool('fmt-grep', 'Grep', { pattern: 'one', path: '/work/src' }));
      state.transcriptContainer.addChild(tool('fmt-web', 'WebSearch', { query: 'kimi code' }));
      state.transcriptContainer.addChild(tool('fmt-bash', 'Bash', { command: 'npm test\nnpm run lint' }));
      state.transcriptContainer.addChild(
        tool('fmt-todo', 'TodoList', { todos: [{ title: 'Write tests', status: 'in_progress' }] }),
      );
      state.transcriptContainer.addChild(tool('fmt-output', 'TaskOutput', { task_id: 'task-7' }));
      state.transcriptContainer.addChild(tool('fmt-wait', 'WaitFor', {}));
      state.transcriptContainer.addChild(tool('fmt-mcp', 'mcp__github__create_issue', { title: 'Bug' }));
      addUser(state, 'u2', 'search once');
      state.transcriptContainer.addChild(tool('fmt-only', 'Grep', { pattern: 'two', path: '/work/lib' }));
      addUser(state, 'u3', 'done looking');
      screen.renderNow();
      await vt.flush();

      const title = rowOf(vt, 'Search "two" in lib');
      expect(screenRows(vt)[title]!.slice(CHROME_GUTTER)).toBe('  Search "two" in lib · 1 file');
      expect(await drag(vt, [0, title], [WIDTH - 1, title])).toBe('two');
      expect(highlighted(vt, title)).toBe('two');

      await click(vt, rowOf(vt, 'Searched 1 pattern, ran 1 web search'));
      const top = rowOf(vt, '├ Search "one"');
      expect(screenRows(vt).slice(top, top + 7).map((row) => row.slice(CHROME_GUTTER))).toEqual([
        '├ Search "one" in src · 1 file',
        '├ Search web "kimi code" · web result',
        '├ Bash npm test…',
        '├ Update todos · Write tests',
        '├ Read output of task-7',
        '├ Wait for any task',
        '└ github: create_issue',
      ]);
      expect(await drag(vt, [0, top], [WIDTH - 1, top + 6])).toBe(
        ['one', 'kimi code', 'npm test\nnpm run lint', 'Write tests', 'task-7'].join('\n'),
      );
      expect(Array.from({ length: 7 }, (_, index) => highlighted(vt, top + index))).toEqual([
        'one',
        'kimi code',
        'npm test',
        'Write tests',
        'task-7',
        '',
        '',
      ]);
    } finally {
      screen.stop();
    }
  });

  it('opens a progress URL Span inside an in-flight ToolCallComponent without toggling expansion', async () => {
    const { state, vt, screen } = await mount();
    state.transcriptContainer.setPresentationOptions({
      fullscreen: true,
      toolCallDensity: 'ungrouped',
      thinking: 'ungrouped',
    });

    const tool = new ToolCallComponent(
      { id: 'tc-oauth', name: 'FetchURL', args: { url: 'https://api.example.test' } },
      undefined,
      screen,
    );
    tool.appendProgress('Sign in at https://example.test/oauth-login to continue');
    tool.appendLiveOutput('waiting line 1\nwaiting line 2');
    state.transcriptContainer.addChild(tool);
    screen.renderNow();
    await vt.flush();

    expect(countAnsiLeaves(tool[DOM_ELEMENT]())).toBe(0);

    const progressRow = rowOf(vt, 'https://example.test/oauth-login');
    expect(progressRow).toBeGreaterThan(0);
    const linkCol = screenRows(vt)[progressRow]!.indexOf('https://example.test/oauth-login') + 4;
    await click(vt, progressRow, linkCol);

    expect(vi.mocked(openUrl).mock.calls).toEqual([['https://example.test/oauth-login']]);
    expect(tool.isExpanded()).toBe(false);

    const headerRow = rowOf(vt, 'Using FetchURL');
    await click(vt, headerRow, CHROME_GUTTER + 4);
    expect(tool.isExpanded()).toBe(true);
    expect(vi.mocked(openUrl).mock.calls).toHaveLength(1);
    screen.stop();
  });

  it.each(['ungrouped', 'compact'] as const)(
    'keeps the output of a running tool selected while more of it is printed, tools shown %s',
    async (toolCallDensity) => {
      const { state, vt, screen } = await mount();
      try {
        state.transcriptContainer.setPresentationOptions({ fullscreen: true, toolCallDensity, thinking: 'ungrouped' });
        addUser(state, 'u1', 'run the tests');
        const tool = new ToolCallComponent(
          { id: 'tc-live', name: 'Bash', args: { command: 'npm test' } },
          undefined,
          screen,
          '/work',
        );
        tool.appendLiveOutput('suite one\nsuite');
        state.transcriptContainer.addChild(tool);
        screen.renderNow();
        await vt.flush();
        await click(vt, rowOf(vt, '$ npm test'));

        const row = rowOf(vt, 'suite one');
        const column = screenRows(vt)[row]!.indexOf('suite one');
        expect(await drag(vt, [column, row], [column + 4, row + 1])).toBe('suite one\nsuite');
        for (const more of [' two\n', '\nsuite three\n', 'done\n']) {
          tool.appendLiveOutput(more);
          await vt.waitForRender();
          vi.mocked(copyTextToClipboard).mockClear();
          await screen.copyActiveSelectionToClipboard();
          expect(vi.mocked(copyTextToClipboard).mock.calls.at(-1)?.[0]).toBe('suite one\nsuite');
          expect([highlighted(vt, row), highlighted(vt, row + 1)]).toEqual(['suite one', 'suite']);
        }
        expect(screenRows(vt).slice(row, row + 5).map((line) => line.slice(column))).toEqual([
          'suite one',
          'suite two',
          '',
          'suite three',
          'done',
        ]);
      } finally {
        screen.stop();
      }
    },
  );

  it('slices folded ShellRunComponent output to the real narrow layout width without leaking clipped wrapped tails into selection copy, and reslices across 120 -> 46 -> 120 resizes', async () => {
    const token = (line: number, slot: string, fill: string): string =>
      `L${String(line)}${slot}-${fill.repeat(25)}`;
    const makeLines = (count: number): string =>
      Array.from({ length: count }, (_, i) =>
        `${token(i, 'A', 'x')} ${token(i, 'B', 'y')} ${token(i, 'C', 'z')}`,
      ).join('\n');

    const narrowOutput = makeLines(6);
    const legacy42 = new ShellRunComponent(() => {});
    legacy42.finish(narrowOutput, '', false);
    const expectedNarrowPlain = legacy42.render(42).map((line) => stripAnsi(line).trimEnd());

    const { state, vt, screen } = await mount(40, 46);
    try {
      const run = new ShellRunComponent(() => screen.requestRender());
      state.transcriptContainer.addChild(run);
      run.finish(narrowOutput, '', false);
      addUser(state, 'u-after-run', 'after shell');
      screen.renderNow();
      await vt.flush();

      const firstRow = rowOf(vt, 'L0A-');
      const afterRow = rowOf(vt, 'after shell');
      expect(firstRow).toBeGreaterThanOrEqual(0);
      expect(afterRow).toBeGreaterThan(firstRow);
      const copied = await drag(vt, [0, firstRow], [45, afterRow]);
      expect(copied).not.toContain('L3B-');
      expect(copied).not.toContain('L4A-');
      expect(copied).toBe(
        [
          `${token(0, 'A', 'x')} ${token(0, 'B', 'y')} ${token(0, 'C', 'z')}`,
          `${token(1, 'A', 'x')} ${token(1, 'B', 'y')} ${token(1, 'C', 'z')}`,
          `${token(2, 'A', 'x')} ${token(2, 'B', 'y')} ${token(2, 'C', 'z')}`,
          token(3, 'A', 'x'),
          '',
          'after shell',
        ].join('\n'),
      );
      expect(rowOf(vt, '… (8 more lines, ctrl+o to expand)')).toBeGreaterThan(firstRow);
      expect(expectedNarrowPlain.at(-1)).toContain('… (8 more lines, ctrl+o to expand)');

      state.transcriptContainer.clear();
      const longOutput = makeLines(14);
      const resizable = new ShellRunComponent(() => screen.requestRender());
      state.transcriptContainer.addChild(resizable);
      resizable.finish(longOutput, '', false);
      addUser(state, 'u-after-resize', 'after resize');

      vt.resize(120, 40);
      await vt.waitForRender();
      expect(rowOf(vt, 'L9C-')).toBeGreaterThanOrEqual(0);
      expect(rowOf(vt, '… (4 more lines, ctrl+o to expand)')).toBeGreaterThanOrEqual(0);

      vt.resize(46, 40);
      await vt.waitForRender();
      expect(rowOf(vt, '… (32 more lines, ctrl+o to expand)')).toBeGreaterThanOrEqual(0);
      const resizedCopy = await drag(vt, [0, rowOf(vt, 'L0A-')], [45, rowOf(vt, 'after resize')]);
      expect(resizedCopy).not.toContain('L3B-');

      resizable.invalidate();
      screen.renderNow();
      await vt.flush();
      expect(rowOf(vt, '… (32 more lines, ctrl+o to expand)')).toBeGreaterThanOrEqual(0);

      vt.resize(120, 40);
      await vt.waitForRender();
      expect(rowOf(vt, 'L9C-')).toBeGreaterThanOrEqual(0);
      expect(rowOf(vt, '… (4 more lines, ctrl+o to expand)')).toBeGreaterThanOrEqual(0);

      run.dispose();
      resizable.dispose();
    } finally {
      screen.stop();
    }
  });

  it('syncs ToolCallComponent error output, subagent windows, TranscriptRowComponent, and expanded TranscriptGroupComponent details across widths and ANSI SGR output', async () => {
    const subTok = (tag: string, fill: string): string => `${tag}-${fill.repeat(24)}`;
    const subText = [
      `${subTok('S1A', 'a')} ${subTok('S1B', 'b')}`,
      `${subTok('S2A', 'c')} ${subTok('S2B', 'd')} ${subTok('S2C', 'e')}`,
    ].join('\n');

    const errTok = (line: number, slot: string): string => `E${String(line)}${slot}-${'w'.repeat(23)}`;
    const errOutput = Array.from({ length: 4 }, (_, i) =>
      `${errTok(i, 'A')} ${errTok(i, 'B')} ${errTok(i, 'C')}`,
    ).join('\n');

    const { state, vt, screen } = await mount(44, 46);
    try {
      state.transcriptContainer.setPresentationOptions({
        fullscreen: true,
        toolCallDensity: 'balanced',
        thinking: 'grouped',
      });
      addUser(state, 'u-sub', 'run subagent');

      const agent = new ToolCallComponent(
        { id: 'tc-sub-width', name: 'Agent', args: { description: 'inspect widths', subagent_type: 'explore' } },
        undefined,
        screen,
      );
      agent.onSubagentSpawned({ agentId: 'a-width', agentName: 'explore', runInBackground: false });
      agent.appendSubagentText(subText, 'text');
      state.transcriptContainer.addChild(agent);
      addUser(state, 'u-after-sub', 'after subagent');
      screen.renderNow();
      await vt.flush();

      const joined46 = screenRows(vt).join('\n');
      expect(joined46).not.toContain('S2A-');
      expect(joined46).toContain('S2B-');
      expect(joined46).toContain('S2C-');
      const subCopied = await drag(vt, [0, rowOf(vt, 'S2B-')], [45, rowOf(vt, 'after subagent')]);
      expect(subCopied).not.toContain('S2A-');
      expect(subCopied).toContain('S2B-');
      expect(subCopied).toContain('S2C-');

      vt.resize(120, 44);
      await vt.waitForRender();
      const joined120 = screenRows(vt).join('\n');
      expect(joined120).toContain('S1A-');
      expect(joined120).toContain('S2C-');

      vt.resize(46, 44);
      await vt.waitForRender();
      expect(screenRows(vt).join('\n')).not.toContain('S2A-');
      expect(screenRows(vt).join('\n')).toContain('S2B-');
      expect(screenRows(vt).join('\n')).toContain('S2C-');

      state.transcriptContainer.clear();
      state.transcriptContainer.setPresentationOptions({
        fullscreen: true,
        toolCallDensity: 'ungrouped',
        thinking: 'ungrouped',
      });
      const bashErr = new ToolCallComponent(
        { id: 'tc-bash-err', name: 'Bash', args: { command: 'false' } },
        { tool_call_id: 'tc-bash-err', output: errOutput, is_error: true },
        undefined,
        '/work',
      );
      state.transcriptContainer.addChild(bashErr);
      addUser(state, 'u-after-err', 'after error');
      screen.renderNow();
      await vt.flush();

      const errHint46 = rowOf(vt, '… (9 more lines, ctrl+o to expand)');
      expect(errHint46).toBeGreaterThanOrEqual(0);
      const errCopy46 = await drag(vt, [0, rowOf(vt, 'E0A-')], [45, rowOf(vt, 'after error')]);
      expect(errCopy46).toContain(errTok(0, 'C'));
      expect(errCopy46).not.toContain('E1A-');

      vt.resize(120, 44);
      await vt.waitForRender();
      expect(rowOf(vt, 'E3C-')).toBeGreaterThanOrEqual(0);
      expect(rowOf(vt, 'more lines')).toBe(-1);

      vt.resize(46, 44);
      await vt.waitForRender();
      expect(rowOf(vt, '… (9 more lines, ctrl+o to expand)')).toBeGreaterThanOrEqual(0);

      state.transcriptContainer.clear();
      state.transcriptContainer.setPresentationOptions({
        fullscreen: true,
        toolCallDensity: 'compact',
        thinking: 'grouped',
      });
      addUser(state, 'u-grp', 'grouped subagent');
      const readOk = new ToolCallComponent(
        { id: 'g-ok', name: 'Read', args: { path: '/work/a.ts' } },
        { tool_call_id: 'g-ok', output: 'const a = 1;', is_error: false },
        undefined,
        '/work',
      );
      const groupedAgent = new ToolCallComponent(
        { id: 'g-sub', name: 'Agent', args: { description: 'check detail width' } },
        { tool_call_id: 'g-sub', output: 'done', is_error: false },
        undefined,
        '/work',
      );
      groupedAgent.onSubagentSpawned({ agentId: 'a-grp', agentName: 'explore', runInBackground: false });
      groupedAgent.appendSubagentText(subText, 'text');
      groupedAgent.onSubagentCompleted({ resultSummary: subText });
      state.transcriptContainer.addChild(readOk);
      state.transcriptContainer.addChild(groupedAgent);
      addUser(state, 'u-after-grp', 'after group');
      screen.renderNow();
      await vt.flush();

      await click(vt, rowOf(vt, 'Read 1 file'));
      await click(vt, rowOf(vt, 'Agent check detail width'));
      expect(screenRows(vt).join('\n')).not.toContain('S2A-');
      expect(screenRows(vt).join('\n')).toContain('S2B-');
      expect(screenRows(vt).join('\n')).toContain('S2C-');
      const groupCopy46 = await drag(vt, [0, rowOf(vt, 'S2B-')], [45, rowOf(vt, 'after group')]);
      expect(groupCopy46).not.toContain('S2A-');
      expect(groupCopy46).toContain('S2C-');

      vt.resize(120, 44);
      await vt.waitForRender();
      expect(screenRows(vt).join('\n')).toContain('S1A-');
      expect(screenRows(vt).join('\n')).toContain('S2C-');

      state.transcriptContainer.clear();
      state.transcriptContainer.setPresentationOptions({
        fullscreen: true,
        toolCallDensity: 'ungrouped',
        thinking: 'ungrouped',
      });
      const ansiShort = Array.from({ length: 3 }, (_, line) =>
        Array.from({ length: 4 }, (__, word) => `\u001B[38;2;255;120;40mW${String(line)}${String(word)}\u001B[39m`).join(' '),
      ).join('\n');
      const shortAnsiComp = new TruncatedOutputComponent(ansiShort, {
        expanded: false,
        isError: false,
        maxLines: 4,
      });
      expect(shortAnsiComp.wasTruncatedAt(80)).toBe(false);

      const ansiLong = Array.from({ length: 7 }, (_, line) =>
        `\u001B[38;2;80;200;120mA${String(line)}-head\u001B[39m \u001B[1;33mA${String(line)}-tail\u001B[22;39m`,
      ).join('\n');
      const longAnsiComp = new TruncatedOutputComponent(ansiLong, {
        expanded: false,
        isError: false,
        maxLines: 4,
      });
      state.transcriptContainer.addChild(shortAnsiComp);
      state.transcriptContainer.addChild(longAnsiComp);
      vt.resize(80, 44);
      await vt.waitForRender();

      const ansiScreen = screenRows(vt).join('\n');
      expect(ansiScreen).toContain('W23');
      expect(ansiScreen).toContain('A3-tail');
      expect(ansiScreen).not.toContain('A4-head');
      expect(ansiScreen).toContain('… (3 more lines, ctrl+o to expand)');
      expect(ansiScreen).not.toContain('[38;2');

      agent.dispose();
    } finally {
      screen.stop();
    }
  });

  it('preserves filename suffixes and result chips on long-path Read and Edit headers across DOM layout widths', async () => {
    const { state, vt, screen } = await mount(24, 60);
    try {
      state.transcriptContainer.setPresentationOptions({
        fullscreen: true,
        toolCallDensity: 'ungrouped',
        thinking: 'ungrouped',
      });
      const longPath =
        '/Users/someone/.kimi-code/sessions/session_5b2c/agents/main/tasks/deeply-nested-workspace/target-header-file.ts';
      const readCall = new ToolCallComponent(
        { id: 'hdr-read', name: 'Read', args: { path: longPath } },
        { tool_call_id: 'hdr-read', output: 'a\nb\nc\nd', is_error: false },
        undefined,
        '/work',
      );
      const editCall = new ToolCallComponent(
        {
          id: 'hdr-edit',
          name: 'Edit',
          args: {
            path: longPath,
            old_string: 'const oldVal = 1;',
            new_string: 'const newVal = 2;',
          },
        },
        { tool_call_id: 'hdr-edit', output: 'Updated file', is_error: false },
        undefined,
        '/work',
      );
      expect(countAnsiLeaves(readCall[DOM_ELEMENT]())).toBe(0);
      expect(countAnsiLeaves(editCall[DOM_ELEMENT]())).toBe(0);

      state.transcriptContainer.addChild(readCall);
      state.transcriptContainer.addChild(editCall);
      screen.renderNow();
      await vt.flush();

      const rows60 = screenRows(vt);
      const readRow60 = rows60[rowOf(vt, 'Used Read')]!;
      const editRow60 = rows60[rowOf(vt, 'Used Edit')]!;
      expect(readRow60).toContain('(…');
      expect(readRow60).toContain('target-header-file.ts) · 4 lines');
      expect(editRow60).toContain('(…');
      expect(editRow60).toContain('target-header-file.ts) · +1 -1');

      const copiedRead = await drag(vt, [0, rowOf(vt, 'Used Read')], [59, rowOf(vt, 'Used Read')]);
      expect(copiedRead).toContain('Used Read (…');
      expect(copiedRead).toContain('target-header-file.ts) · 4 lines');
      expect(copiedRead).not.toContain('●');

      vt.resize(150, 24);
      await vt.waitForRender();
      expect(screenRows(vt)[rowOf(vt, 'Used Read')]).toContain(`${longPath}) · 4 lines`);
      expect(screenRows(vt)[rowOf(vt, 'Used Edit')]).toContain(`${longPath}) · +1 -1`);

      vt.resize(56, 24);
      await vt.waitForRender();
      expect(screenRows(vt)[rowOf(vt, 'Used Read')]).toContain('target-header-file.ts) · 4 lines');
      expect(screenRows(vt)[rowOf(vt, 'Used Edit')]).toContain('target-header-file.ts) · +1 -1');
    } finally {
      screen.stop();
    }
  });

  it('cuts the path or command of a tool row that is too long, and keeps its status', async () => {
    const { state, vt, screen } = await mount(24, 60);
    try {
      state.transcriptContainer.setPresentationOptions({
        fullscreen: true,
        toolCallDensity: 'balanced',
        thinking: 'grouped',
      });
      const timeline = new TurnTimeline(() => instant(performance.now() - 5_000));
      timeline.turnStarted();
      const runningId = 'row-running';
      if (isToolCallId(runningId)) timeline.callStarted(runningId, 'Bash');
      state.transcriptContainer.setTimeline(timeline);

      const deep = normalize('packages/core/src/services/session/transcript/window/window-projection.ts');
      const chinese = normalize('文档/项目说明/渲染器/新版全屏渲染器的窗口投影与滚动条行为说明文档.md');
      const sepPattern = sep === '\\' ? '\\\\' : sep;
      const command = 'pnpm --filter @scope/some-package run build --mode production --verbose';
      const edit = (id: string, path: string, isError: boolean): ToolCallComponent =>
        new ToolCallComponent(
          { id, name: 'Edit', args: { path: `/work/${path}`, old_string: 'a = 1;', new_string: 'a = 2;' } },
          { tool_call_id: id, output: isError ? 'old_string not found' : 'Updated file', is_error: isError },
          undefined,
          '/work',
        );
      const bash = (id: string, done: boolean): ToolCallComponent =>
        new ToolCallComponent(
          { id, name: 'Bash', args: { command: `${id} ${command}\r\nsecond line` } },
          done ? { tool_call_id: id, output: 'exit 1', is_error: true } : undefined,
          undefined,
          '/work',
        );
      addUser(state, 'u-rows', 'edit the files');
      for (const call of [
        edit('row-done', deep, false),
        edit('row-failed', deep, true),
        edit('row-chinese', chinese, true),
        bash('row-command', true),
        bash('row-running', false),
      ]) {
        state.transcriptContainer.addChild(call);
      }
      screen.renderNow();
      await vt.flush();

      const toolRows = (): string[] =>
        screenRows(vt)
          .filter((row) => /^ . (?:Edit|Bash) | · failed$/.test(row))
          .map((row) => row.slice(3));
      for (const columns of [60, 44]) {
        vt.resize(columns, 24);
        await vt.waitForRender();
        expect(toolRows()).toEqual([
          expect.stringMatching(new RegExp(`^Edit packages${sepPattern}core${sepPattern}src.*… · \\+1 -1$`)),
          expect.stringMatching(new RegExp(`^Edit packages${sepPattern}core${sepPattern}src.*… · failed$`)),
          expect.stringMatching(new RegExp(`^Edit 文档${sepPattern}项目说明.*… {1,2}· failed$`)),
          expect.stringMatching(/^Bash row-command pnpm --filter.*… · failed$/),
          expect.stringMatching(/^Bash row-running pnpm --filter.*… · \d+s$/),
        ]);
      }

      const failed = `Edit ${deep} · failed`;
      expect(await drag(vt, [0, rowOf(vt, 'edit the files')], [43, rowOf(vt, 'Edit 文档')])).toBe(
        ['edit the files', deep, deep, chinese].join('\n\n'),
      );

      const fits = failed.length + 2 + 2 * CHROME_GUTTER;
      for (const [columns, row] of [
        [fits - 1, expect.stringMatching(/^Edit .*window-project.*… · failed$/)],
        [fits, failed],
        [fits + 1, failed],
      ] as const) {
        vt.resize(columns, 24);
        await vt.waitForRender();
        expect(toolRows()[1]).toEqual(row);
      }
    } finally {
      screen.stop();
    }
  });

  it('lays out an opened tool row as its lines do, with the path or command in a column beside the verb', async () => {
    const { state, vt, screen } = await mount(50, 60);
    try {
      state.transcriptContainer.setPresentationOptions({
        fullscreen: true,
        toolCallDensity: 'balanced',
        thinking: 'grouped',
      });
      const deep = normalize('packages/core/src/services/session/transcript/projection.ts');
      const command = 'pnpm --filter=@scope/some-package run build --mode production &&\n  node 脚本/检查渲染器.mjs --all\ntrue';
      addUser(state, 'u-open', 'edit the file');
      state.transcriptContainer.addChild(
        new ToolCallComponent(
          { id: 'open-edit', name: 'Edit', args: { path: `/work/${deep}`, old_string: 'a = 1;', new_string: 'a = 2;\nb = 3;' } },
          { tool_call_id: 'open-edit', output: 'Updated file', is_error: false },
          undefined,
          '/work',
        ),
      );
      state.transcriptContainer.addChild(
        new ToolCallComponent(
          { id: 'open-bash', name: 'Bash', args: { command } },
          { tool_call_id: 'open-bash', output: 'exit 1', is_error: true },
          undefined,
          '/work',
        ),
      );
      state.transcriptContainer.toggleToolOutputExpansion();
      screen.renderNow();
      await vt.flush();

      const edit = rowOf(vt, 'Edit packages');
      expect(screenRows(vt).slice(edit, edit + 2)).toEqual([
        ` ● Edit ${normalize('packages/core/src/services/session/transcript/proje')}`,
        '        ction.ts · +2 -1',
      ]);
      expect(await drag(vt, [0, edit], [59, edit + 1])).toBe(deep);
      const bash = rowOf(vt, 'Bash pnpm');
      expect(await drag(vt, [0, bash], [59, rowOf(vt, '· failed')])).toBe(command);

      for (const columns of [100, 72, 60, 44, 36, 24, 17, 16, 15, 14, 12, 44]) {
        vt.resize(columns, 50);
        await vt.waitForRender();
        const lines = state.transcriptContainer.render(columns).map((line) => stripAnsi(line).trimEnd());
        const from = lines.findIndex((line) => line.includes(' Edit'));
        const top = screenRows(vt).findIndex((row) => row.includes(' Edit'));
        expect(screenRows(vt).slice(top, top + lines.length - from), String(columns)).toEqual(lines.slice(from));
      }
    } finally {
      screen.stop();
    }
  });

  it('lights and opens a cut tool row from its status', async () => {
    const { state, vt, screen } = await mount(24, 60);
    try {
      await reportDarkBackground(vt);
      state.transcriptContainer.setPresentationOptions({
        fullscreen: true,
        toolCallDensity: 'balanced',
        thinking: 'grouped',
      });
      const command = 'pnpm --filter @scope/some-package run build --mode production --verbose';
      addUser(state, 'u-status', 'build it');
      state.transcriptContainer.addChild(
        new ToolCallComponent(
          { id: 'status-bash', name: 'Bash', args: { command } },
          { tool_call_id: 'status-bash', output: 'the build broke', is_error: true },
          undefined,
          '/work',
        ),
      );
      state.transcriptContainer.addChild(new Swatches());
      screen.renderNow();
      await vt.flush();

      const y = rowOf(vt, 'Bash pnpm');
      const x = screenRows(vt)[y]!.indexOf('failed');
      expect(x).toBeGreaterThan(0);
      const hovered = backgroundAt(vt, [CHROME_GUTTER, rowOf(vt, 'hovered swatch')]);
      await pointer(vt, 35, 'M', [x, y]);
      expect(backgroundAt(vt, [x, y])).toBe(hovered);
      expect(backgroundAt(vt, [CHROME_GUTTER + 4, y])).toBe(hovered);

      await click(vt, y, x);
      const opened = screenRows(vt).join('\n');
      expect(opened).toContain('the build broke');
      expect(opened).toContain('--verbose');
      expect(opened.match(/· failed/g)).toHaveLength(1);
    } finally {
      screen.stop();
    }
  });

  it('lays out the opened steps of a group as its lines do, and puts the target below a tool name that fills the row', async () => {
    const { state, vt, screen } = await mount(40, 60);
    try {
      state.transcriptContainer.setPresentationOptions({
        fullscreen: true,
        toolCallDensity: 'compact',
        thinking: 'grouped',
      });
      const steps = [
        { name: 'mcp__documentation-server__search_pages', args: {}, output: 'no page found' },
        { name: 'Bash', args: { command: 'npm run build -- --mode production' }, output: 'exit 1' },
      ];
      for (const [index, { name, args, output }] of steps.entries()) {
        const id = `group-step-${String(index)}`;
        state.transcriptContainer.addChild(
          new ToolCallComponent({ id, name, args }, { tool_call_id: id, output, is_error: true }),
        );
      }
      state.transcriptContainer.toggleToolOutputExpansion();
      screen.renderNow();
      await vt.flush();

      const shown = (columns: number): string[] => {
        const rows = screenRows(vt);
        const from = rows.findIndex((row) => row.includes('├ documentation-server:'));
        const to = rows.findIndex((row) => row.includes('exit 1'));
        expect(from, String(columns)).toBeGreaterThan(0);
        return rows.slice(from, to + 1).map((row) => row.slice(CHROME_GUTTER));
      };
      expect(shown(60)).toEqual([
        '├ documentation-server: search_pages · failed',
        '│   no page found',
        '└ Bash npm run build -- --mode production · failed',
        '    exit 1',
      ]);

      for (const columns of [44, 30, 26, 60]) {
        vt.resize(columns, 40);
        await vt.waitForRender();
        const lines = state.transcriptContainer.render(columns).map((line) => stripAnsi(line).trimEnd());
        const from = lines.findIndex((line) => line.includes('├ documentation'));
        expect(shown(columns), String(columns)).toEqual(
          lines.slice(from, from + shown(columns).length).map((line) => line.slice(CHROME_GUTTER)),
        );
      }

      vt.resize(28, 40);
      await vt.waitForRender();
      expect(shown(28).slice(0, 3)).toEqual([
        '├ documentation-server:',
        '│ search_pages · failed',
        '│   no page found',
      ]);
    } finally {
      screen.stop();
    }
  });

  it('copies only what a running command has printed, not the time or the key hint below it', async () => {
    const { state, vt, screen } = await mount(24, 60);
    const run = new ShellRunComponent(() => {});
    try {
      run.appendOutput('built a.js\nbuilt b.js\n');
      state.transcriptContainer.addChild(run);
      screen.renderNow();
      await vt.flush();

      const from = rowOf(vt, 'built a.js');
      const to = rowOf(vt, 'ctrl+b to run in background');
      expect(to).toBe(from + 3);
      expect(await drag(vt, [0, from], [59, to])).toBe('built a.js\nbuilt b.js');
    } finally {
      run.dispose();
      screen.stop();
    }
  });

  it('copies an edit without its line numbers on a terminal that shows no colours', async () => {
    chalk.level = 0;
    const { state, vt, screen } = await mount(24, 60);
    try {
      state.transcriptContainer.setPresentationOptions({
        fullscreen: true,
        toolCallDensity: 'ungrouped',
        thinking: 'ungrouped',
      });
      const edit = new ToolCallComponent(
        { id: 'plain-edit', name: 'Edit', args: { path: 'a.txt', old_string: 'same\nold text', new_string: 'same\nnew text' } },
        { tool_call_id: 'plain-edit', output: 'Replaced 1 occurrence in a.txt', is_error: false },
      );
      edit.setExpanded(true);
      state.transcriptContainer.addChild(edit);
      screen.renderNow();
      await vt.flush();

      const from = rowOf(vt, 'same');
      const to = rowOf(vt, 'new text');
      expect(screenRows(vt)[to]).toMatch(/2 +\+ new text$/);
      expect(await drag(vt, [0, from], [59, to])).toBe('  same\n- old text\n+ new text');
    } finally {
      screen.stop();
    }
  });
});
