import {
  ANIMATION_FRAME_INTERVAL_MS,
  resetCapabilitiesCache,
  setCapabilities,
  Text,
  TuiDomScreen,
  type Component,
  type Terminal,
  type TuiMouseEvent,
} from '@moonshot-ai/pi-tui';
import {
  Box,
  DOM_ELEMENT,
  type DomComponent,
  renderElementToAnsiLines,
  TextBlock,
  themeColor,
  withAlpha,
} from '@moonshot-ai/pi-tui/dom';
import { VirtualTerminal } from '@moonshot-ai/pi-tui/testing';
import chalk from 'chalk';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { ApprovalPanelComponent } from '#/tui/components/dialogs/approval-panel';
import { AssistantMessageComponent } from '#/tui/components/messages/assistant-message';
import { ThinkingComponent } from '#/tui/components/messages/thinking';
import { ToolCallComponent } from '#/tui/components/messages/tool-call';
import { UserMessageComponent } from '#/tui/components/messages/user-message';
import { CHROME_GUTTER } from '#/tui/constant/rendering';
import { createTUIState } from '#/tui/kimi-tui';
import { currentTheme } from '#/tui/theme';
import { mountFooter, setEditorSlot } from '#/tui/tui-state';
import type { AppState } from '#/tui/types';
import { beginScreenTakeover, endScreenTakeover } from '#/tui/utils/screen-takeover';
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

function appState(): AppState {
  return {
    model: 'test-model',
    workDir: '/tmp/kimi-test',
    additionalDirs: [],
    sessionId: 'sess-1',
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
  state.ui.start();
  await vt.waitForRender();
  if (!(state.ui instanceof TuiDomScreen)) throw new Error('expected the DOM host');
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

function hostTranscript(state: State): void {
  const view = state.transcriptView!;
  state.transcriptContainer.setHost({
    withScrollAnchor: (toggle) => {
      view.withAnchoredScroll(toggle);
    },
    withBottomAnchor: (toggle, removedLines) => {
      view.withBottomAnchor(toggle, removedLines);
    },
    viewportRows: () => view.viewportRows,
    track: () => {},
    foldingChanged: () => {},
  });
}

async function click(vt: VirtualTerminal, row: number, column = 5): Promise<void> {
  vt.sendInput(`\u001B[<0;${column + 1};${row + 1}M`);
  vt.sendInput(`\u001B[<0;${column + 1};${row + 1}m`);
  await vt.waitForRender();
}

async function drag(
  vt: VirtualTerminal,
  from: readonly [x: number, y: number],
  to: readonly [x: number, y: number],
): Promise<string | undefined> {
  const mocked = vi.mocked(copyTextToClipboard);
  mocked.mockClear();
  vt.sendInput(`\u001B[<0;${from[0] + 1};${from[1] + 1}M`);
  vt.sendInput(`\u001B[<32;${to[0] + 1};${to[1] + 1}M`);
  vt.sendInput(`\u001B[<0;${to[0] + 1};${to[1] + 1}m`);
  await vt.waitForRender();
  return mocked.mock.calls.at(-1)?.[0];
}

function addUser(state: State, id: string, text: string): UserMessageComponent {
  const message = new UserMessageComponent(text);
  markTranscriptComponent(message, { id, kind: 'user', content: text, renderMode: 'plain' });
  state.transcriptContainer.addChild(message);
  return message;
}

function addBody(state: State, name: string, lines = 40): Text {
  const body = new Text(Array.from({ length: lines }, (_, i) => `${name} ${i}`).join('\n'), 0, 0);
  state.transcriptContainer.addChild(body);
  return body;
}

function addAssistant(state: State, text: string, transient = false): AssistantMessageComponent {
  const message = new AssistantMessageComponent();
  message.updateContent(text, { transient });
  state.transcriptContainer.addChild(message);
  return message;
}

async function cellsOf(vt: VirtualTerminal, top: number, rows: number): Promise<string[]> {
  await vt.flush();
  return Array.from({ length: rows }, (_, y) =>
    Array.from({ length: WIDTH - CHROME_GUTTER }, (_, x) => JSON.stringify(vt.getCell(x, top + y))).join(''),
  );
}

async function renderedCells(lines: readonly string[]): Promise<string[]> {
  const vt = new VirtualTerminal(WIDTH, lines.length);
  vt.write(lines.map((line) => `${' '.repeat(CHROME_GUTTER)}${line}\u001B[0m`).join('\r\n'));
  return cellsOf(vt, 0, lines.length);
}

function transcriptBox(state: State): Box {
  return state.transcriptContainer[DOM_ELEMENT]();
}

class NativeMessage implements DomComponent {
  private readonly box = new Box();

  constructor(text: string) {
    this.box.append(new TextBlock(text));
  }

  [DOM_ELEMENT](): Box {
    return this.box;
  }

  render(width: number): string[] {
    return renderElementToAnsiLines(this.box, width);
  }

  invalidate(): void {}
}

describe('transcript elements on the DOM host', () => {
  it('mounts the transcript as elements padded like the rendered lines', async () => {
    const { state, vt, screen } = await mount();
    const user = addUser(state, 'u1', 'question');
    const native = new NativeMessage('native answer');
    state.transcriptContainer.addChild(native);
    const render = vi.spyOn(state.transcriptContainer, 'render');
    screen.renderNow();
    await vt.flush();

    const box = transcriptBox(state);
    expect(box.isConnected).toBe(true);
    expect(box.children).toHaveLength(2);
    expect(box.children[0]).toBe(user[DOM_ELEMENT]());
    expect(box.children[1]).toBe(native[DOM_ELEMENT]());
    expect(screenRows(vt)[rowOf(vt, 'question')]!.indexOf('❯ question')).toBe(CHROME_GUTTER);
    const nativeRow = screenRows(vt)[rowOf(vt, 'native answer')]!;
    expect(nativeRow.indexOf('native answer')).toBe(CHROME_GUTTER);
    expect(render).not.toHaveBeenCalled();
    screen.stop();
  });

  it('pins the scrolled-past user message from the element layout', async () => {
    const { state, vt, screen } = await mount();
    addUser(state, 'u1', 'first question');
    addBody(state, 'first');
    addUser(state, 'u2', 'second question');
    addBody(state, 'second');
    const render = vi.spyOn(state.transcriptContainer, 'render');
    screen.renderNow();
    await vt.flush();
    const topRow = (): string => screenRows(vt)[0]!;

    expect(topRow()).toContain('❯ second question');
    screen.scrollToTop();
    await vt.waitForRender();
    expect(topRow()).not.toContain('❯');
    screen.scrollBy(3);
    await vt.waitForRender();
    expect(topRow()).toContain('❯ first question');
    expect(rowOf(vt, 'first 1')).toBeGreaterThan(0);

    screen.scrollBy(42);
    await vt.waitForRender();
    expect(topRow()).toContain('❯ second question');
    expect(rowOf(vt, 'first question')).toBe(-1);
    expect(render).not.toHaveBeenCalled();
    screen.stop();
  });

  it('folds and expands an item clicked where no component handles the click', async () => {
    const { state, vt, screen } = await mount();
    state.transcriptContainer.setPresentationOptions({
      fullscreen: true,
      toolCallDensity: 'detailed',
      thinking: 'ungrouped',
    });
    state.transcriptContainer.addChild(new NativeMessage('native answer'));
    const thinking = new ThinkingComponent('one\ntwo\nthree\nfour\nfive\nsix\nseven', true, 'live');
    state.transcriptContainer.addChild(thinking);
    thinking.finalize({ known: true, ms: 3000 });
    addBody(state, 'tail', 3);
    screen.renderNow();
    await vt.flush();
    expect(thinking.isExpanded()).toBe(false);

    await click(vt, rowOf(vt, 'one'));
    expect(thinking.isExpanded()).toBe(true);
    expect(rowOf(vt, 'seven')).toBeGreaterThan(rowOf(vt, 'one'));

    await click(vt, rowOf(vt, 'seven'), 0);
    expect(thinking.isExpanded()).toBe(false);
    expect(rowOf(vt, 'seven')).toBe(-1);
    screen.stop();
  });

  it('folds and expands an item on each of three quick clicks past its text', async () => {
    const { state, vt, screen } = await mount();
    state.transcriptContainer.setPresentationOptions({
      fullscreen: true,
      toolCallDensity: 'detailed',
      thinking: 'ungrouped',
    });
    const thinking = new ThinkingComponent('one\ntwo\nthree\nfour\nfive\nsix\nseven', true, 'live');
    state.transcriptContainer.addChild(thinking);
    thinking.finalize({ known: true, ms: 3000 });
    addBody(state, 'tail', 3);
    screen.renderNow();
    await vt.flush();
    const row = rowOf(vt, 'one');

    const expanded: boolean[] = [];
    for (let times = 0; times < 3; times++) {
      await click(vt, row, WIDTH - 1);
      expanded.push(thinking.isExpanded());
    }
    expect(expanded).toEqual([true, false, true]);
    expect(screen.hasActiveSelection()).toBe(false);
    screen.stop();
  });

  it('gives clicks to the legacy components under them, in their own coordinates', async () => {
    const { state, vt, screen } = await mount();
    const events: TuiMouseEvent[] = [];
    const target: Component = {
      render: () => ['first', 'second', 'third'],
      invalidate() {},
      handleMouse: (event) => {
        if (event.type === 'click') events.push(event);
        return undefined;
      },
    };
    addBody(state, 'top', 2);
    state.transcriptContainer.addChild(target);
    const hidden = new NativeMessage('hidden');
    hidden[DOM_ELEMENT]().hidden = true;
    state.transcriptContainer.addChild(hidden);
    addBody(state, 'tail', 2);
    const tool = new ToolCallComponent(
      { id: 'call-1', name: 'Bash', args: { command: 'ls' } },
      { tool_call_id: 'call-1', output: 'a\nb\nc\nd\ne\nf\ng\nh', is_error: false },
      undefined,
      '/work',
    );
    state.transcriptContainer.addChild(tool);
    screen.renderNow();
    await vt.flush();

    const second = rowOf(vt, 'second');
    await click(vt, second, CHROME_GUTTER + 3);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ x: 3, y: 1, width: WIDTH - CHROME_GUTTER * 2, height: 3 });
    await click(vt, second, 0);
    expect(events).toHaveLength(2);
    expect(events[1]).toMatchObject({ x: -CHROME_GUTTER, y: 1 });

    expect(tool.isExpanded()).toBe(false);
    await click(vt, rowOf(vt, 'Ran a command'), CHROME_GUTTER + 4);
    expect(tool.isExpanded()).toBe(true);
    expect(screenRows(vt)).toContain(`${' '.repeat(CHROME_GUTTER + 2)}h`);
    screen.stop();
  });

  it('jumps to prompts at the rows where the element layout puts them', async () => {
    const { state, vt, screen } = await mount();
    const first = addUser(state, 'u1', 'first question');
    const native = Array.from({ length: 30 }, (_, i) => `native ${i}`).join('\n');
    state.transcriptContainer.addChild(new NativeMessage(native));
    const second = addUser(state, 'u2', 'second question');
    addBody(state, 'second');
    screen.renderNow();
    await vt.flush();
    const box = transcriptBox(state);
    const contentRow = (component: DomComponent): number => {
      const element = box.children.find((child) => child === component[DOM_ELEMENT]());
      if (element === undefined) throw new Error('message element missing');
      return element.getBoundingClientRect().y - box.parentElement!.getBoundingClientRect().y;
    };

    vt.sendInput('\u001B[1;6A');
    await vt.waitForRender();
    expect(screen.viewportTop).toBe(contentRow(second));
    vt.sendInput('\u001B[1;6A');
    await vt.waitForRender();
    expect(screen.viewportTop).toBe(0);
    expect(rowOf(vt, '❯ first question')).toBe(contentRow(first) + 1);
    screen.stop();
  });

  it('renders no message in frames that only scroll or only type', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(10_000);
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const { state, vt, screen } = await mount();
    const natives: NativeMessage[] = [];
    const legacy: Text[] = [];
    for (let i = 0; i < 20; i++) {
      const native = new NativeMessage(`native ${i}\nnative ${i} continued`);
      natives.push(native);
      state.transcriptContainer.addChild(native);
      legacy.push(addBody(state, `legacy ${i}`, 2));
    }
    screen.renderNow();
    await vt.flush();
    screen.scrollBy(-5);
    await vt.waitForRender();
    const transcriptRender = vi.spyOn(state.transcriptContainer, 'render');
    const nativeRenders = natives.map((native) => vi.spyOn(native, 'render'));
    const legacyRenders = legacy.map((body) => vi.spyOn(body, 'render'));
    const calls = (spies: readonly { mock: { calls: readonly unknown[] } }[]): number =>
      spies.reduce((sum, spy) => sum + spy.mock.calls.length, 0);

    for (let i = 0; i < 4; i++) {
      screen.scrollBy(-3);
      await vt.waitForRender();
    }
    expect(screen.viewportTop).toBeGreaterThan(0);
    expect(calls(nativeRenders)).toBe(0);
    expect(calls(legacyRenders)).toBe(0);

    for (const key of 'hello') {
      vt.sendInput(key);
      await vt.waitForRender();
    }
    expect(screenRows(vt).some((row) => row.includes('hello'))).toBe(true);
    expect(calls(nativeRenders)).toBe(0);
    expect(transcriptRender).not.toHaveBeenCalled();
    screen.stop();
  });

  it('lays the transcript out again after a temporary viewer leaves', async () => {
    const { state, vt, screen } = await mount();
    const takeover = beginScreenTakeover(screen, new Text('temporary viewer', 0, 0));
    const body = new Text('body\n'.repeat(40), 0, 0);
    const render = vi.spyOn(body, 'render');
    state.transcriptContainer.addChild(body);
    screen.renderNow();
    await vt.flush();
    expect(vt.getViewport()[0]).toContain('temporary viewer');
    expect(render).not.toHaveBeenCalled();

    endScreenTakeover(screen, takeover);
    screen.renderNow();
    await vt.flush();
    expect(render).toHaveBeenCalled();
    expect(transcriptBox(state).isConnected).toBe(true);
    expect(rowOf(vt, 'temporary viewer')).toBe(-1);
    expect(rowOf(vt, 'body')).toBeGreaterThanOrEqual(0);
    screen.stop();
  });

  it('mounts user and assistant messages as their own elements and keeps them current', async () => {
    const previousLevel = chalk.level;
    chalk.level = 3;
    try {
      const { state, vt, screen } = await mount();
      const user = addUser(state, 'u1', 'question');
      const assistant = addAssistant(state, 'first answer', true);
      const renders = [vi.spyOn(user, 'render'), vi.spyOn(assistant, 'render')];
      screen.renderNow();
      await vt.flush();

      const box = transcriptBox(state);
      expect(box.children[0]).toBe(user[DOM_ELEMENT]());
      expect(box.children[1]).toBe(assistant[DOM_ELEMENT]());
      expect(screenRows(vt)[rowOf(vt, 'question')]!.indexOf('❯ question')).toBe(CHROME_GUTTER);
      expect(screenRows(vt)[rowOf(vt, 'first answer')]!.indexOf('● first answer')).toBe(CHROME_GUTTER);

      assistant.updateContent('first answer\n\nsecond paragraph', { transient: true });
      screen.requestRender();
      await vt.waitForRender();
      expect(rowOf(vt, 'second paragraph')).toBe(rowOf(vt, 'first answer') + 2);
      assistant.updateContent('first answer\n\nsecond paragraph\n\nlast paragraph');
      screen.requestRender();
      await vt.waitForRender();
      expect(rowOf(vt, 'last paragraph')).toBe(rowOf(vt, 'first answer') + 4);

      const questionRow = rowOf(vt, 'question');
      user.setSteerPending(true);
      screen.requestRender();
      await vt.waitForRender();
      expect(vt.getCell(CHROME_GUTTER + 2, questionRow).dim).toBe(true);
      user.setSteerPending(false);
      screen.requestRender();
      await vt.waitForRender();
      expect(vt.getCell(CHROME_GUTTER + 2, questionRow).dim).toBe(false);

      expect(renders.map((spy) => spy.mock.calls.length)).toEqual([0, 0]);
      const top = questionRow - 1;
      const lines = [...user.render(WIDTH - CHROME_GUTTER * 2), ...assistant.render(WIDTH - CHROME_GUTTER * 2)];
      expect(await cellsOf(vt, top, lines.length)).toEqual(await renderedCells(lines));
      screen.stop();
    } finally {
      chalk.level = previousLevel;
    }
  });

  it('keeps the text selected in a reply when the reply stops streaming', async () => {
    const { state, vt, screen } = await mount();
    addUser(state, 'u1', 'question');
    const reply = 'first answer\n\n```ts\nconst x = 1\n```';
    const assistant = addAssistant(state, reply, true);
    screen.renderNow();
    await vt.flush();
    const row = rowOf(vt, 'first answer');
    const start = CHROME_GUTTER + 2;
    expect(await drag(vt, [start, row], [start + 4, row])).toBe('first');

    assistant.updateContent(reply);
    screen.requestRender();
    await vt.waitForRender();
    expect(screen.hasActiveSelection()).toBe(true);
    expect(vt.getCell(start, row).inverse).toBe(true);
    screen.stop();
  });

  it('keeps the text selected in a reply while more of the reply streams in', async () => {
    const { state, vt, screen } = await mount();
    try {
      addUser(state, 'u1', 'question');
      const reply = 'first answer has **bold** words\n\n- one\n- two\n\n```ts\nconst x = 1\n```\n\nlast';
      const shown = 'first answer';
      const assistant = addAssistant(state, shown, true);
      screen.renderNow();
      await vt.flush();
      const row = rowOf(vt, shown);
      const start = CHROME_GUTTER + 2;
      expect(await drag(vt, [start + 6, row], [start + 11, row])).toBe('answer');

      for (let length = shown.length + 1; length <= reply.length; length++) {
        assistant.updateContent(reply.slice(0, length), { transient: length < reply.length });
        screen.renderNow();
        vi.mocked(copyTextToClipboard).mockClear();
        await screen.copyActiveSelectionToClipboard();
        expect(vi.mocked(copyTextToClipboard).mock.calls.at(-1)?.[0], reply.slice(0, length)).toBe('answer');
      }
      await vt.flush();
      expect(rowOf(vt, 'first answer has bold words')).toBe(row);
      expect(vt.getCell(start + 6, row).inverse).toBe(true);
      expect(rowOf(vt, 'last')).toBeGreaterThan(row);
    } finally {
      screen.stop();
    }
  });

  it('copies a Mermaid diagram from the copy button of a mounted reply', async () => {
    const { state, vt, screen } = await mount();
    const assistant = addAssistant(state, 'Diagram:\n\n```mermaid\nflowchart LR\n  A-->B\n```');
    screen.renderNow();
    await vt.flush();

    const top = rowOf(vt, 'Diagram:') - 1;
    const lines = assistant.render(WIDTH - CHROME_GUTTER * 2);
    expect(await cellsOf(vt, top, lines.length)).toEqual(await renderedCells(lines));

    const row = rowOf(vt, '[Copy Source]');
    expect(row).toBe(top + lines.length - 1);
    await click(vt, row, screenRows(vt)[row]!.indexOf('[Copy Source]') + 1);
    await vi.waitFor(() => {
      expect(copyTextToClipboard).toHaveBeenCalledWith('flowchart LR\n  A-->B');
    });
    await vi.waitFor(async () => {
      await vt.waitForRender();
      expect(rowOf(vt, '[Copied]')).toBe(row);
    });
    screen.stop();
  });

  it('skips collapsed thought groups, ends a selection pressed on their summary, and copies expanded grouped thoughts cleanly', async () => {
    const { state, vt, screen } = await mount();
    state.transcriptContainer.setPresentationOptions({
      fullscreen: true,
      toolCallDensity: 'compact',
      thinking: 'grouped',
    });
    addUser(state, 'u1', 'explain your plan');
    const prose =
      'First sentence of the grouped thought is long enough to wrap softly across the terminal width without breaking words.';
    const thinking = new ThinkingComponent(`${prose}\nSecond hard line.`, true, 'finalized');
    thinking.finalize({ known: true, ms: 3_000 });
    state.transcriptContainer.addChild(thinking);
    addAssistant(state, 'Final answer.');
    screen.renderNow();
    await vt.flush();

    const summaryRow = rowOf(vt, 'Thought for 3s');
    expect(summaryRow).toBeGreaterThan(0);

    const skipped = await drag(
      vt,
      [0, rowOf(vt, 'explain your plan')],
      [WIDTH - 1, rowOf(vt, 'Final answer.')],
    );
    expect(skipped).toBe('explain your plan\n\nFinal answer.');
    expect(screen.hasActiveSelection()).toBe(true);

    const onSummary = await drag(
      vt,
      [CHROME_GUTTER + 3, summaryRow],
      [CHROME_GUTTER + 11, summaryRow],
    );
    expect(onSummary).toBeUndefined();
    expect(screen.hasActiveSelection()).toBe(false);
    expect(vt.getCell(CHROME_GUTTER + 3, rowOf(vt, 'explain your plan')).inverse).toBe(false);

    await click(vt, summaryRow, CHROME_GUTTER + 4);
    expect(rowOf(vt, 'Second hard line.')).toBeGreaterThan(rowOf(vt, '● Thought for 3s'));

    const clean = await drag(
      vt,
      [0, rowOf(vt, 'explain your plan')],
      [WIDTH - 1, rowOf(vt, 'Final answer.')],
    );
    expect(clean).toBe(`explain your plan\n\n${prose}\nSecond hard line.\n\nFinal answer.`);

    await click(vt, rowOf(vt, 'Second hard line.'), CHROME_GUTTER + 4);
    expect(rowOf(vt, 'Second hard line.')).toBe(-1);
    expect(rowOf(vt, 'Thought for 3s')).toBeGreaterThan(0);
    screen.stop();
  });

  it('copies expanded thought rows cleanly inside multi-member groups while skipping summary rows and tree guides', async () => {
    const { state, vt, screen } = await mount();
    state.transcriptContainer.setPresentationOptions({
      fullscreen: true,
      toolCallDensity: 'compact',
      thinking: 'grouped',
    });
    addUser(state, 'u1', 'check files');
    const prose =
      'Grouped member thought wraps across columns beside a solid vertical guide bar without leaking the bar into copies.';
    const thinking = new ThinkingComponent(`${prose}\nConclusion line.`, true, 'finalized');
    thinking.finalize({ known: true, ms: 4_000 });
    const read = new ToolCallComponent(
      { id: 'call-read', name: 'Read', args: { path: '/work/a.ts' } },
      { tool_call_id: 'call-read', output: 'export const a = 1;', is_error: false },
      undefined,
      '/work',
    );
    state.transcriptContainer.addChild(thinking);
    state.transcriptContainer.addChild(read);
    addAssistant(state, 'Done.');
    screen.renderNow();
    await vt.flush();

    await click(vt, rowOf(vt, 'Thought for 4s, read 1 file'), CHROME_GUTTER + 4);
    expect(rowOf(vt, '├ Thought for 4s')).toBeGreaterThan(0);
    expect(rowOf(vt, '└ Read a.ts')).toBeGreaterThan(0);

    await click(vt, rowOf(vt, '├ Thought for 4s'), CHROME_GUTTER + 4);
    expect(rowOf(vt, 'Conclusion line.')).toBeGreaterThan(rowOf(vt, '├ Thought for 4s'));
    expect(screenRows(vt)[rowOf(vt, 'Conclusion line.')]).toContain('│   Conclusion line.');

    const copied = await drag(
      vt,
      [0, rowOf(vt, 'check files')],
      [WIDTH - 1, rowOf(vt, 'Done.')],
    );
    expect(copied).toBe(`check files\n\n${prose}\nConclusion line.\na.ts\n\nDone.`);
    screen.stop();
  });

  it('folds an expanded group from its title and from Show less, keeps the rows below in place, and ignores its blank row', async () => {
    const { state, vt, screen } = await mount();
    hostTranscript(state);
    state.transcriptContainer.setPresentationOptions({
      fullscreen: true,
      toolCallDensity: 'compact',
      thinking: 'grouped',
    });
    addBody(state, 'before', 40);
    addUser(state, 'u1', 'read many files');
    const thinking = new ThinkingComponent('Plan the reads.', true, 'finalized');
    thinking.finalize({ known: true, ms: 2_000 });
    state.transcriptContainer.addChild(thinking);
    for (let index = 0; index < 30; index++) {
      state.transcriptContainer.addChild(
        new ToolCallComponent(
          { id: `call-${String(index)}`, name: 'Read', args: { path: `/work/f${String(index)}.ts` } },
          { tool_call_id: `call-${String(index)}`, output: 'x', is_error: false },
          undefined,
          '/work',
        ),
      );
    }
    addAssistant(state, 'All read.');
    addBody(state, 'after', 4);
    screen.renderNow();
    await vt.flush();
    const title = 'Thought for 2s, read 30 files';

    await click(vt, rowOf(vt, title), CHROME_GUTTER + 4);
    expect(rowOf(vt, 'Show less')).toBeGreaterThan(0);

    screen.scrollToTop();
    for (let step = 0; step < 80 && (rowOf(vt, title) < 0 || rowOf(vt, title) > 4); step++) {
      screen.scrollBy(1);
      screen.renderNow();
      await vt.flush();
    }
    const titleRow = rowOf(vt, title);
    expect(titleRow).toBeGreaterThanOrEqual(0);
    expect(screenRows(vt)[titleRow + 1]!.slice(0, WIDTH - 1).trim()).toBe('');
    await click(vt, titleRow + 1, CHROME_GUTTER + 4);
    expect(rowOf(vt, '├ Thought for 2s')).toBe(titleRow + 2);

    await click(vt, titleRow, CHROME_GUTTER + 4);
    expect(rowOf(vt, '├ Thought for 2s')).toBe(-1);
    await click(vt, rowOf(vt, title), CHROME_GUTTER + 4);
    expect(rowOf(vt, 'Show less')).toBeGreaterThan(0);

    screen.scrollToBottom();
    await vt.waitForRender();
    screen.scrollBy(-3);
    await vt.waitForRender();
    const below = rowOf(vt, 'All read.');
    expect(below).toBeGreaterThan(rowOf(vt, 'Show less'));

    await click(vt, rowOf(vt, 'Show less'), CHROME_GUTTER + 4);
    expect(rowOf(vt, 'Show less')).toBe(-1);
    expect(rowOf(vt, '├ Thought for 2s')).toBe(-1);
    expect(rowOf(vt, 'All read.')).toBe(below);
    screen.stop();
  });

  it('keeps the text selected in the open detail of a live thought while more of the thought streams in', async () => {
    const { state, vt, screen } = await mount();
    try {
      state.transcriptContainer.setPresentationOptions({
        fullscreen: true,
        toolCallDensity: 'compact',
        thinking: 'grouped',
      });
      addUser(state, 'u1', 'check files');
      const thinking = new ThinkingComponent('First thought', true, 'live');
      state.transcriptContainer.addChild(thinking);
      screen.renderNow();
      await vt.flush();
      await click(vt, rowOf(vt, 'Thinking'), CHROME_GUTTER + 4);

      const row = rowOf(vt, 'First thought');
      const column = screenRows(vt)[row]!.indexOf('thought');
      expect(await drag(vt, [column, row], [column + 6, row])).toBe('thought');
      for (const more of ['First thought goes on', 'First thought goes on\n\nSecond thought']) {
        thinking.setText(more);
        screen.requestRender();
        await vt.waitForRender();
        vi.mocked(copyTextToClipboard).mockClear();
        await screen.copyActiveSelectionToClipboard();
        expect(vi.mocked(copyTextToClipboard).mock.calls.at(-1)?.[0]).toBe('thought');
        expect(rowOf(vt, 'First thought goes on')).toBe(row);
      }
      expect(rowOf(vt, 'Second thought')).toBe(row + 2);
    } finally {
      screen.stop();
    }
  });

  it('copies ungrouped full-text thoughts cleanly across live, short, expanded and resized states while skipping folded previews', async () => {
    const { state, vt, screen } = await mount();
    state.transcriptContainer.setPresentationOptions({
      fullscreen: true,
      toolCallDensity: 'detailed',
      thinking: 'ungrouped',
    });

    addUser(state, 'u1', 'start thinking');
    const shortText =
      'Short reasoning sentence that easily fits onto two rows at eighty columns yet wraps to four rows once narrowed.';
    const shortThought = new ThinkingComponent(shortText, true, 'finalized');
    shortThought.finalize({ known: true, ms: 1_000 });
    state.transcriptContainer.addChild(shortThought);

    const foldedThought = new ThinkingComponent(
      'fold line 1\nfold line 2\nfold line 3\nfold line 4\nfold line 5',
      true,
      'finalized',
    );
    foldedThought.finalize({ known: true, ms: 2_000 });
    state.transcriptContainer.addChild(foldedThought);

    const liveThought = new ThinkingComponent(
      'Live streaming thought line one that wraps softly across eighty terminal columns without breaking.\nLive line two.\nLive line three.',
      true,
      'live',
    );
    state.transcriptContainer.addChild(liveThought);
    screen.renderNow();
    await vt.flush();

    expect(rowOf(vt, 'ctrl+o to expand')).toBeGreaterThan(0);
    expect(rowOf(vt, 'Live streaming thought line one')).toBe(-1);

    const beforeExpand = await drag(
      vt,
      [0, rowOf(vt, 'start thinking')],
      [WIDTH - 1, rowOf(vt, 'Live line three.')],
    );
    expect(beforeExpand).toBe(`start thinking\n\n${shortText}`);

    liveThought.setExpanded(true);
    screen.requestRender();
    await vt.waitForRender();
    liveThought.setText(
      'Live streaming thought line one that wraps softly across eighty terminal columns without breaking.\nLive line two.\nLive line three.\nLive line four.',
    );
    screen.requestRender();
    await vt.waitForRender();

    const withLiveExpanded = await drag(
      vt,
      [0, rowOf(vt, 'Short reasoning')],
      [WIDTH - 1, rowOf(vt, 'Live line four.')],
    );
    expect(withLiveExpanded).toBe(
      `${shortText}\n\n` +
        'Live streaming thought line one that wraps softly across eighty terminal columns without breaking.\n' +
        'Live line two.\nLive line three.\nLive line four.',
    );

    vt.resize(34, HEIGHT);
    await vt.waitForRender();
    expect(shortThought.hasHiddenContent()).toBe(true);
    screen.scrollToTop();
    await vt.waitForRender();
    expect(
      screenRows(vt).filter((row) => row.includes('more lines,')).length,
    ).toBe(2);

    vt.resize(WIDTH, HEIGHT);
    await vt.waitForRender();
    expect(shortThought.hasHiddenContent()).toBe(false);
    expect(
      screenRows(vt).filter((row) => row.includes('more lines,')).length,
    ).toBe(1);

    vt.sendInput('\u0006');
    await vt.waitForRender();
    vt.resize(34, HEIGHT);
    await vt.waitForRender();
    expect(shortThought.hasHiddenContent()).toBe(true);
    expect(
      screenRows(vt).filter((row) => row.includes('more lines,')).length,
    ).toBe(2);
    screen.stop();
  });

  it('stabilizes sticky user pill transitions when an expanded group matches the viewport height', async () => {
    const { state, vt, screen } = await mount();
    hostTranscript(state);
    state.transcriptContainer.setPresentationOptions({
      fullscreen: true,
      toolCallDensity: 'compact',
      thinking: 'grouped',
    });
    const viewportRows = state.transcriptView!.viewportRows;
    const detailRows = Math.max(1, viewportRows - 3);
    addUser(state, 'u1', 'first boundary question');
    const thinking = new ThinkingComponent(
      Array.from({ length: detailRows }, (_, index) => `exact row ${String(index + 1)}`).join('\n'),
      true,
      'finalized',
    );
    thinking.finalize({ known: true, ms: 3_000 });
    state.transcriptContainer.addChild(thinking);
    addUser(state, 'u2', 'second boundary question');
    addBody(state, 'after', 30);
    state.transcriptContainer.toggleToolOutputExpansion();
    screen.renderNow();
    await vt.flush();

    screen.scrollToTop();
    screen.renderNow();
    await vt.flush();
    for (let step = 0; step < viewportRows + 6; step++) {
      screen.scrollBy(1);
      screen.renderNow();
      await vt.flush();
    }
    expect(screenRows(vt)[0]).toContain('❯ second boundary question');
    screen.stop();
  });

  it('preserves normalized Markdown list prefixes across multi-item drags while omitting prefixes inside a single item', async () => {
    const { state, vt, screen } = await mount();
    addUser(state, 'u1', 'list steps');
    addAssistant(
      state,
      [
        '- Run `pnpm build` first',
        '- [x] Checked nested list:',
        '  1. First nested step',
        '  2. Second nested step',
        '- [ ] Ship changes',
      ].join('\n'),
    );
    screen.renderNow();
    await vt.flush();

    const firstItemRow = rowOf(vt, 'Run pnpm build first');
    const cmdStart = screenRows(vt)[firstItemRow]!.indexOf('pnpm build');
    const singleItemCopy = await drag(
      vt,
      [cmdStart, firstItemRow],
      [cmdStart + 'pnpm build'.length - 1, firstItemRow],
    );
    expect(singleItemCopy).toBe('pnpm build');

    const fullCopy = await drag(
      vt,
      [0, rowOf(vt, 'list steps')],
      [WIDTH - 1, rowOf(vt, 'Ship changes')],
    );
    expect(fullCopy).toBe(
      [
        'list steps',
        '',
        '- Run pnpm build first',
        '- [x] Checked nested list:',
        '  1. First nested step',
        '  2. Second nested step',
        '- [ ] Ship changes',
      ].join('\n'),
    );
    screen.stop();
  });

  it('detaches on wheel-up, copies cleanly across user, expanded thought, list, and table, and resumes stick-to-bottom on wheel-down', async () => {
    const { state, vt, screen } = await mount();
    vt.resize(WIDTH, 30);
    await vt.waitForRender();
    state.transcriptContainer.setPresentationOptions({
      fullscreen: true,
      toolCallDensity: 'compact',
      thinking: 'grouped',
    });

    addUser(state, 'u1', 'Summarize the rollout plan across narrow widths so this prompt wraps cleanly.');
    const thinking = new ThinkingComponent(
      'Verify dual-host cells first, then check list prefixes and tab-separated tables.',
      true,
      'finalized',
    );
    thinking.finalize({ known: true, ms: 3_000 });
    state.transcriptContainer.addChild(thinking);
    addAssistant(
      state,
      [
        'Rollout checklist:',
        '',
        '1. Build packages',
        '   - Check types',
        '2. [x] Verify cells',
        '',
        '| Host | Copy |',
        '| ---- | ---- |',
        '| dom | clean |',
      ].join('\n'),
    );
    addUser(state, 'u2', 'Show trailing logs');
    const tail = addAssistant(state, Array.from({ length: 28 }, (_, index) => `log line ${String(index + 1)}`).join('\n'));
    state.transcriptContainer.toggleToolOutputExpansion();
    screen.renderNow();
    await vt.flush();

    expect(screenRows(vt).join('\n')).toContain('log line 28');
    expect(screenRows(vt).join('\n')).not.toContain('Jump to bottom');

    for (
      let step = 0;
      step < 40 && (rowOf(vt, 'wraps cleanly.') === -1 || screenRows(vt)[0]?.includes('…'));
      step++
    ) {
      vt.sendInput('\u001B[<64;10;6M');
      await vt.waitForRender();
    }
    expect(screenRows(vt).join('\n')).toContain('Jump to bottom');
    expect(screenRows(vt).join('\n')).not.toContain('log line 28');

    const startRow = rowOf(vt, 'Summarize the rollout plan');
    const endRow = rowOf(vt, '│ dom');
    expect(startRow).toBeGreaterThanOrEqual(0);
    expect(endRow).toBeGreaterThan(startRow);

    const copied = await drag(vt, [0, startRow], [WIDTH - CHROME_GUTTER - 1, endRow]);
    expect(copied).toBe(
      [
        'Summarize the rollout plan across narrow widths so this prompt wraps cleanly.',
        '',
        'Verify dual-host cells first, then check list prefixes and tab-separated tables.',
        '',
        'Rollout checklist:',
        '',
        '1. Build packages',
        '   - Check types',
        '2. [x] Verify cells',
        '',
        'Host\tCopy',
        'dom\tclean',
      ].join('\n'),
    );

    for (let step = 0; step < 30 && rowOf(vt, 'log line 28') === -1; step++) {
      vt.sendInput('\u001B[<65;10;6M');
      await vt.waitForRender();
    }
    expect(screenRows(vt).join('\n')).toContain('log line 28');
    expect(screenRows(vt).join('\n')).not.toContain('Jump to bottom');

    tail.updateContent(
      [...Array.from({ length: 28 }, (_, index) => `log line ${String(index + 1)}`), 'log line 29 streamed'].join('\n'),
      { transient: false },
    );
    screen.requestRender();
    await vt.waitForRender();
    expect(screenRows(vt).join('\n')).toContain('log line 29 streamed');
    expect(screenRows(vt).join('\n')).not.toContain('Jump to bottom');
    screen.stop();
  });
});

type Cell = readonly [x: number, y: number];

async function pointer(vt: VirtualTerminal, code: number, final: 'M' | 'm', [x, y]: Cell): Promise<void> {
  vt.sendInput(`\u001B[<${String(code)};${String(x + 1)};${String(y + 1)}${final}`);
  await vt.waitForRender();
}

function backgroundAt(vt: VirtualTerminal, [x, y]: Cell): string {
  const cell = vt.getCell(x, y);
  return `${String(cell.bgMode)}:${String(cell.bg)}`;
}

class Swatches implements DomComponent {
  private readonly box = new Box();

  constructor() {
    for (const [label, alpha] of [['hovered swatch', 0.08], ['pressed swatch', 0.14]] as const) {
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

class LinkedFold implements Component {
  expanded = false;

  render(): string[] {
    const link = '\u001B]8;;https://example.test/authorize\u001B\\the link\u001B]8;;\u001B\\';
    return [`open ${link} to sign in`, 'second line of the item', ...(this.expanded ? ['shown when open'] : [])];
  }

  invalidate(): void {}

  setExpanded(expanded: boolean): void {
    this.expanded = expanded;
  }

  isExpanded(): boolean {
    return this.expanded;
  }

  hasHiddenContent(): boolean {
    return true;
  }
}

function readTools(count: number): ToolCallComponent[] {
  return Array.from({ length: count }, (_, index) =>
    new ToolCallComponent(
      { id: `read-${String(index)}`, name: 'Read', args: { path: `/work/r${String(index)}.ts` } },
      { tool_call_id: `read-${String(index)}`, output: 'x', is_error: false },
      undefined,
      '/work',
    ));
}

describe('pointer events in the transcript on the DOM host', () => {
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

  async function mountGroup(): Promise<Awaited<ReturnType<typeof mount>>> {
    const mounted = await mount();
    const { state, vt, screen } = mounted;
    hostTranscript(state);
    state.transcriptContainer.setPresentationOptions({ fullscreen: true, toolCallDensity: 'compact', thinking: 'grouped' });
    addUser(state, 'u1', 'read the files');
    for (const tool of readTools(3)) state.transcriptContainer.addChild(tool);
    state.transcriptContainer.addChild(new Swatches());
    screen.renderNow();
    await vt.flush();
    return mounted;
  }

  it('lights a tool group row under the pointer as buttons do, darker while pressed, and folds and expands the group on click as before', async () => {
    currentTheme.setTerminalBackground('#1E1E1E');
    const { vt, screen } = await mountGroup();
    vt.sendInput('\u001B]11;rgb:1e1e/1e1e/1e1e\u0007');
    vt.sendInput('\u001B[?1;2c');
    for (let frame = 0; frame < 3; frame++) await vt.waitForRender();
    const hovered = backgroundAt(vt, [CHROME_GUTTER, rowOf(vt, 'hovered swatch')]);
    const pressed = backgroundAt(vt, [CHROME_GUTTER, rowOf(vt, 'pressed swatch')]);
    const title: Cell = [CHROME_GUTTER + 4, rowOf(vt, 'Read 3 files')];
    const idle = backgroundAt(vt, title);
    const user: Cell = [CHROME_GUTTER + 4, rowOf(vt, 'read the files')];
    expect(new Set([hovered, pressed, idle]).size).toBe(3);

    const looks: string[] = [];
    await pointer(vt, 35, 'M', title);
    looks.push(backgroundAt(vt, title), backgroundAt(vt, [WIDTH - CHROME_GUTTER - 1, title[1]]));
    await pointer(vt, 0, 'M', title);
    looks.push(backgroundAt(vt, title));
    await pointer(vt, 0, 'm', title);
    looks.push(backgroundAt(vt, title));
    expect(looks).toEqual([hovered, hovered, pressed, hovered]);
    expect(rowOf(vt, '├ Read r0.ts')).toBeGreaterThan(title[1]);

    const member: Cell = [CHROME_GUTTER + 4, rowOf(vt, '├ Read r1.ts')];
    await pointer(vt, 35, 'M', member);
    expect([backgroundAt(vt, member), backgroundAt(vt, title)]).toEqual([hovered, idle]);
    await pointer(vt, 35, 'M', user);
    expect([backgroundAt(vt, member), backgroundAt(vt, title)]).toEqual([idle, idle]);

    await pointer(vt, 35, 'M', title);
    await pointer(vt, 0, 'M', title);
    await pointer(vt, 0, 'm', title);
    expect(rowOf(vt, '├ Read r0.ts')).toBe(-1);
    expect(backgroundAt(vt, title)).toBe(hovered);
    screen.stop();
  });

  it('draws no light under the pointer while the terminal background is unknown', async () => {
    const { vt, screen } = await mountGroup();
    const title: Cell = [CHROME_GUTTER + 4, rowOf(vt, 'Read 3 files')];
    const idle = backgroundAt(vt, title);
    await pointer(vt, 35, 'M', title);
    const hovered = backgroundAt(vt, title);
    await pointer(vt, 0, 'M', title);
    expect([hovered, backgroundAt(vt, title)]).toEqual([idle, idle]);
    screen.stop();
  });

  it('folds and expands items and groups on the click the document sends, even after a listener cancelled the press', async () => {
    const { state, vt, screen } = await mountGroup();
    const fold = new LinkedFold();
    state.transcriptContainer.addChild(fold);
    screen.renderNow();
    await vt.flush();
    screen.document.root.addEventListener('pointerdown', (event) => event.preventDefault(), { capture: true });

    await click(vt, rowOf(vt, 'Read 3 files'), CHROME_GUTTER + 4);
    expect(rowOf(vt, '├ Read r0.ts')).toBeGreaterThan(0);
    await click(vt, rowOf(vt, 'second line of the item'), CHROME_GUTTER + 4);
    expect(fold.expanded).toBe(true);
    await click(vt, rowOf(vt, 'second line of the item'), 0);
    expect(fold.expanded).toBe(false);
    screen.stop();
  });

  it('keeps an item folded after a drag across it and after a click on a link in it, which opens the link', async () => {
    const { state, vt, screen } = await mount();
    const fold = new LinkedFold();
    state.transcriptContainer.addChild(fold);
    addBody(state, 'tail', 3);
    screen.renderNow();
    await vt.flush();
    const row = rowOf(vt, 'second line of the item');

    expect(await drag(vt, [CHROME_GUTTER + 2, row], [CHROME_GUTTER + 8, row])).toBe('cond li');
    expect(fold.expanded).toBe(false);
    await pointer(vt, 0, 'M', [CHROME_GUTTER + 2, row]);
    await pointer(vt, 32, 'M', [CHROME_GUTTER + 6, row]);
    await pointer(vt, 32, 'M', [CHROME_GUTTER + 2, row]);
    await pointer(vt, 0, 'm', [CHROME_GUTTER + 2, row]);
    expect(fold.expanded).toBe(false);

    const link = rowOf(vt, 'the link');
    await click(vt, link, screenRows(vt)[link]!.indexOf('the link') + 2);
    expect(vi.mocked(openUrl).mock.calls).toEqual([['https://example.test/authorize']]);
    expect(fold.expanded).toBe(false);

    await click(vt, row, CHROME_GUTTER + 2);
    expect(fold.expanded).toBe(true);
    screen.stop();
  });

  it('keeps an item open on a double click that selects a word in it', async () => {
    const { state, vt, screen } = await mount();
    const fold = new LinkedFold();
    state.transcriptContainer.addChild(fold);
    addBody(state, 'tail', 3);
    screen.renderNow();
    await vt.flush();
    const word: Cell = [CHROME_GUTTER + 3, rowOf(vt, 'second line of the item')];

    const copied = vi.mocked(copyTextToClipboard);
    copied.mockClear();
    await click(vt, word[1], word[0]);
    expect(fold.expanded).toBe(true);
    expect(rowOf(vt, 'second line of the item')).toBe(word[1]);
    await click(vt, word[1], word[0]);
    expect(fold.expanded).toBe(true);
    expect(copied.mock.calls.map(([text]) => text)).toEqual(['second']);
    screen.stop();
  });

  it('keeps a tool group folded after a drag outside the transcript that returns directly to the pressed cell', async () => {
    const { state, vt, screen } = await mount();
    hostTranscript(state);
    state.transcriptContainer.setPresentationOptions({ fullscreen: true, toolCallDensity: 'compact', thinking: 'grouped' });
    addBody(state, 'lead', HEIGHT);
    for (const tool of readTools(3)) state.transcriptContainer.addChild(tool);
    screen.scrollToBottom();
    screen.renderNow();
    await vt.flush();

    const titleRow = rowOf(vt, 'Read 3 files');
    expect(titleRow).toBeGreaterThan(0);
    const title: Cell = [CHROME_GUTTER + 4, titleRow];
    await pointer(vt, 0, 'M', title);
    await pointer(vt, 32, 'M', [title[0], HEIGHT - 1]);
    await pointer(vt, 32, 'M', title);
    await pointer(vt, 0, 'm', title);
    expect(rowOf(vt, '├ Read r0.ts')).toBe(-1);
    screen.stop();
  });

  async function lightUp(vt: VirtualTerminal): Promise<string> {
    vt.sendInput('\u001B]11;rgb:1e1e/1e1e/1e1e\u0007');
    vt.sendInput('\u001B[?1;2c');
    for (let frame = 0; frame < 3; frame++) await vt.waitForRender();
    return backgroundAt(vt, [CHROME_GUTTER, rowOf(vt, 'hovered swatch')]);
  }

  it('shows Show less and the rows of a group unlit when the group expands again after a click on Show less folded it', async () => {
    currentTheme.setTerminalBackground('#1E1E1E');
    const { state, vt, screen } = await mount();
    hostTranscript(state);
    state.transcriptContainer.setPresentationOptions({ fullscreen: true, toolCallDensity: 'compact', thinking: 'grouped' });
    state.transcriptContainer.addChild(new Swatches());
    addUser(state, 'u1', 'read the files');
    for (const tool of readTools(30)) state.transcriptContainer.addChild(tool);
    addAssistant(state, 'All read.');
    screen.renderNow();
    await vt.flush();
    const hovered = await lightUp(vt);
    const title = (): Cell => [CHROME_GUTTER + 4, rowOf(vt, 'Read 30 files')];
    const idle = backgroundAt(vt, title());

    await click(vt, title()[1], title()[0]);
    screen.scrollToBottom();
    await vt.waitForRender();
    const showLess: Cell = [CHROME_GUTTER + 4, rowOf(vt, 'Show less')];
    await pointer(vt, 35, 'M', showLess);
    expect(backgroundAt(vt, showLess)).toBe(hovered);
    await pointer(vt, 0, 'M', showLess);
    await pointer(vt, 0, 'm', showLess);
    expect(rowOf(vt, 'Show less')).toBe(-1);

    await pointer(vt, 35, 'M', [CHROME_GUTTER + 4, rowOf(vt, 'All read.')]);
    await click(vt, title()[1], title()[0]);
    await pointer(vt, 35, 'M', [0, title()[1]]);
    screen.scrollToBottom();
    await vt.waitForRender();
    const first = rowOf(vt, '├ Read r');
    const last = rowOf(vt, 'Show less');
    expect([first, last].every((row) => row >= 0)).toBe(true);
    const shown = Array.from({ length: last - first + 1 }, (_, offset) => backgroundAt(vt, [CHROME_GUTTER + 4, first + offset]));
    expect(shown).toEqual(shown.map(() => idle));
    screen.stop();
  });

  it('shows the transcript and the footer unlit after a viewer took the screen while the pointer was on them', async () => {
    currentTheme.setTerminalBackground('#1E1E1E');
    const { vt, screen } = await mountGroup();
    const hovered = await lightUp(vt);
    const title: Cell = [CHROME_GUTTER + 4, rowOf(vt, 'Read 3 files')];
    const pathRow = rowOf(vt, '/tmp/kimi-test');
    const path: Cell = [screenRows(vt)[pathRow]!.indexOf('/tmp/kimi-test') + 2, pathRow];
    const idle = backgroundAt(vt, title);
    const looks: string[] = [];
    for (const lit of [title, path]) {
      await pointer(vt, 35, 'M', lit);
      looks.push(backgroundAt(vt, lit));
      const takeover = beginScreenTakeover(screen, new Text('temporary viewer', 0, 0));
      await vt.waitForRender();
      expect(rowOf(vt, 'temporary viewer')).toBe(0);
      await pointer(vt, 35, 'M', [0, 0]);
      endScreenTakeover(screen, takeover);
      await vt.waitForRender();
      looks.push(backgroundAt(vt, lit));
    }
    expect(looks).toEqual([hovered, idle, hovered, idle]);
    screen.stop();
  });

  it('shows the footer unlit after an approval took the dock while the pointer was on it', async () => {
    currentTheme.setTerminalBackground('#1E1E1E');
    const { state, vt, screen } = await mountGroup();
    const hovered = await lightUp(vt);
    const pathRow = rowOf(vt, '/tmp/kimi-test');
    const path: Cell = [screenRows(vt)[pathRow]!.indexOf('/tmp/kimi-test') + 2, pathRow];
    const litCells = (): number =>
      Array.from({ length: WIDTH }, (_, x) => backgroundAt(vt, [x, pathRow])).filter((look) => look === hovered).length;
    await pointer(vt, 35, 'M', path);
    const litBefore = litCells();

    const pending = {
      data: {
        id: 'call-1',
        tool_call_id: 'call-1',
        tool_name: 'Bash',
        action: 'run',
        description: '',
        display: [],
        choices: [{ label: 'Approve once', response: 'approved' as const }],
      },
    };
    const panel = new ApprovalPanelComponent(pending, () => {}, undefined, undefined, { layout: { maxBodyRows: 6 } });
    state.livePane.pendingApproval = pending;
    setEditorSlot(state, panel);
    state.ui.setFocus(panel);
    state.ui.requestRender();
    await vt.waitForRender();
    expect(rowOf(vt, '/tmp/kimi-test')).toBe(-1);
    await pointer(vt, 35, 'M', [0, 0]);

    state.livePane.pendingApproval = null;
    setEditorSlot(state, state.editor);
    state.ui.setFocus(state.editor);
    state.ui.requestRender();
    await vt.waitForRender();
    expect(rowOf(vt, '/tmp/kimi-test')).toBe(pathRow);
    expect([litBefore > 0, litCells()]).toEqual([true, 0]);
    screen.stop();
  });

  it('keeps active requestAnimationFrame callbacks bounded across 40 live folded Thinking frames and drains to zero after finalize', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(100_000);
    const state = createTUIState({
      initialAppState: appState(),
      startup: { continueLast: false, yolo: false, auto: false, plan: false },
      tuiDom: true,
    });
    const vt = new VirtualTerminal(WIDTH, HEIGHT);
    (state.ui as { terminal: Terminal }).terminal = vt;
    mountFooter(state);
    hostTranscript(state);
    state.transcriptContainer.setPresentationOptions({
      fullscreen: true,
      toolCallDensity: 'compact',
      thinking: 'grouped',
    });

    const screen = state.ui;
    if (!(screen instanceof TuiDomScreen)) throw new Error('expected TuiDomScreen');

    const activeHandles = new Set<number>();
    const rawRequest = screen.requestAnimationFrame.bind(screen);
    const rawCancel = screen.cancelAnimationFrame.bind(screen);
    vi.spyOn(screen, 'requestAnimationFrame').mockImplementation((callback) => {
      let handle = 0;
      handle = rawRequest((time) => {
        activeHandles.delete(handle);
        callback(time);
      });
      activeHandles.add(handle);
      return handle;
    });
    vi.spyOn(screen, 'cancelAnimationFrame').mockImplementation((handle) => {
      activeHandles.delete(handle);
      rawCancel(handle);
    });

    screen.start();
    try {
      const timeline = new TurnTimeline();
      state.transcriptContainer.setTimeline(timeline);
      timeline.turnStarted();

      let fullText = 'Initial reasoning paragraph.\n\nStep 0 layout analysis.';
      timeline.thinkingDelta(fullText);
      const thinking = new ThinkingComponent(fullText, true, 'live', screen);
      state.transcriptContainer.addChild(thinking);
      screen.renderNow();

      const countsPerTick: number[] = [];
      for (let tick = 1; tick <= 40; tick++) {
        const chunk =
          tick % 4 === 0
            ? `\n\nParagraph ${String(tick)} checking CJK 推敲 and width invariants.`
            : ` clause_${String(tick)}`;
        fullText += chunk;
        timeline.thinkingDelta(chunk);
        thinking.setText(fullText);
        screen.requestRender();
        vi.advanceTimersByTime(ANIMATION_FRAME_INTERVAL_MS);
        countsPerTick.push(activeHandles.size);
      }

      expect(Math.max(...countsPerTick)).toBeLessThan(6);
      expect(countsPerTick[39]).toBeLessThanOrEqual(countsPerTick[5]! + 1);

      thinking.finalize({ known: true, ms: 4_800 });
      timeline.turnEnded('completed');
      screen.requestRender();
      vi.advanceTimersByTime(2_500);

      expect(activeHandles.size).toBe(0);
    } finally {
      screen.stop();
      vi.useRealTimers();
    }
  });

  it('lazily materializes folded grouped Thinking with CJK and Emoji on Ctrl+O and click expansion and copies cleanly', async () => {
    const { state, vt, screen } = await mount();
    try {
      hostTranscript(state);
      state.transcriptContainer.setPresentationOptions({
        fullscreen: true,
        toolCallDensity: 'compact',
        thinking: 'grouped',
      });
      const timeline = new TurnTimeline();
      state.transcriptContainer.setTimeline(timeline);
      timeline.turnStarted();

      const lines = [
        '第一段推敲：检查折叠态惰性 DOM 构建边界。',
        'Second line with Emoji 👨‍👩‍👧‍👦 and 🏳️‍🌈 flags.',
        'Third line verifying middle content integrity.',
        '第四段收尾：确认展开后完整渲染且无引导线污染。',
      ];
      let streamed = lines[0]!;
      timeline.thinkingDelta(streamed);
      const thinking = new ThinkingComponent(streamed, true, 'live', screen);
      state.transcriptContainer.addChild(thinking);
      screen.renderNow();
      await vt.flush();

      for (const nextLine of lines.slice(1)) {
        const delta = `\n${nextLine}`;
        streamed += delta;
        timeline.thinkingDelta(delta);
        thinking.setText(streamed);
      }
      thinking.finalize({ known: true, ms: 3_000 });
      timeline.turnEnded('completed');
      screen.renderNow();
      await vt.flush();

      expect(rowOf(vt, 'Thought for 3s')).toBeGreaterThanOrEqual(0);
      expect(rowOf(vt, '第一段推敲')).toBe(-1);

      state.transcriptContainer.toggleToolOutputExpansion();
      screen.renderNow();
      await vt.flush();

      const firstRow = rowOf(vt, '第一段推敲');
      const lastRow = rowOf(vt, '第四段收尾');
      expect(firstRow).toBeGreaterThan(0);
      expect(rowOf(vt, '👨‍👩‍👧‍👦')).toBeGreaterThan(firstRow);
      expect(lastRow).toBeGreaterThan(firstRow);

      const startX = screenRows(vt)[firstRow]!.indexOf('第一段推敲');
      const copiedCtrlO = await drag(vt, [startX, firstRow], [WIDTH - 4, lastRow]);
      expect(copiedCtrlO).toContain('第一段推敲：检查折叠态惰性 DOM 构建边界。');
      expect(copiedCtrlO).toContain('Second line with Emoji 👨‍👩‍👧‍👦 and 🏳️‍🌈 flags.');
      expect(copiedCtrlO).toContain('第四段收尾：确认展开后完整渲染且无引导线污染。');
      expect(copiedCtrlO).not.toContain('├');
      expect(copiedCtrlO).not.toContain('└');

      state.transcriptContainer.toggleToolOutputExpansion();
      screen.renderNow();
      await vt.flush();
      expect(rowOf(vt, '第一段推敲')).toBe(-1);

      await click(vt, rowOf(vt, 'Thought for 3s'), CHROME_GUTTER + 4);
      const clickFirstRow = rowOf(vt, '第一段推敲');
      const clickLastRow = rowOf(vt, '第四段收尾');
      expect(clickFirstRow).toBeGreaterThan(0);
      expect(clickLastRow).toBeGreaterThan(clickFirstRow);

      const copiedClick = await drag(
        vt,
        [screenRows(vt)[clickFirstRow]!.indexOf('第一段推敲'), clickFirstRow],
        [WIDTH - 4, clickLastRow],
      );
      expect(copiedClick).toContain('第一段推敲：检查折叠态惰性 DOM 构建边界。');
      expect(copiedClick).toContain('第四段收尾：确认展开后完整渲染且无引导线污染。');
    } finally {
      screen.stop();
    }
  });
});
