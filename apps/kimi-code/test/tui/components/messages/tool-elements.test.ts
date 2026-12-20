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
import { createTUIState } from '#/tui/kimi-tui';
import { currentTheme } from '#/tui/theme';
import { POINTER_TEXT_ALPHA } from '#/tui/theme/theme';
import { mountFooter } from '#/tui/tui-state';
import type { AppState } from '#/tui/types';
import { PlainClicks } from '#/tui/utils/plain-click';
import { markTranscriptComponent } from '#/tui/utils/transcript-component-metadata';
import { TurnTimeline } from '#/tui/utils/turn-timeline';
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
    vi.mocked(openUrl).mockClear();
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
    expect(copied).toBe('run write command\n\nBash npm run build');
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
    const groupEl = (group as unknown as DomComponent)[DOM_ELEMENT]();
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
    const groupEl = (group as unknown as DomComponent)[DOM_ELEMENT]();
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
      expect(countAnsiLeaves((part as unknown as DomComponent)[DOM_ELEMENT]())).toBe(0);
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
    const runEl = (run as unknown as DomComponent)[DOM_ELEMENT]();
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
});
