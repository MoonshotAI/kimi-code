import {
  Text,
  TuiDomScreen,
  type Component,
  type Terminal,
  type TuiMouseEvent,
} from '@moonshot-ai/pi-tui';
import { Box, DOM_ELEMENT, type DomComponent, renderElementToAnsiLines, TextBlock } from '@moonshot-ai/pi-tui/dom';
import { VirtualTerminal } from '@moonshot-ai/pi-tui/testing';
import chalk from 'chalk';
import { describe, expect, it, vi } from 'vitest';

import { AssistantMessageComponent } from '#/tui/components/messages/assistant-message';
import { ThinkingComponent } from '#/tui/components/messages/thinking';
import { ToolCallComponent } from '#/tui/components/messages/tool-call';
import { UserMessageComponent } from '#/tui/components/messages/user-message';
import { CHROME_GUTTER } from '#/tui/constant/rendering';
import { createTUIState } from '#/tui/kimi-tui';
import { mountFooter } from '#/tui/tui-state';
import type { AppState } from '#/tui/types';
import { beginScreenTakeover, endScreenTakeover } from '#/tui/utils/screen-takeover';
import { markTranscriptComponent } from '#/tui/utils/transcript-component-metadata';
import { copyTextToClipboard } from '#/utils/clipboard/clipboard-text';

vi.mock('#/utils/clipboard/clipboard-text', () => ({
  copyTextToClipboard: vi.fn(async () => 'osc52'),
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

async function click(vt: VirtualTerminal, row: number, column = 5): Promise<void> {
  vt.sendInput(`\u001B[<0;${column + 1};${row + 1}M`);
  vt.sendInput(`\u001B[<0;${column + 1};${row + 1}m`);
  await vt.waitForRender();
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
      return element.getBoundingClientRect().y - box.parent!.getBoundingClientRect().y;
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
});
