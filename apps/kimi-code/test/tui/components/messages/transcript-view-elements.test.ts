import { resetCapabilitiesCache, rgbColor, setCapabilities, TuiDomScreen, type Terminal } from '@moonshot-ai/pi-tui';
import { Box, DOM_ELEMENT, type DomComponent, type Element, TextBlock } from '@moonshot-ai/pi-tui/dom';
import { VirtualTerminal } from '@moonshot-ai/pi-tui/testing';
import chalk from 'chalk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AssistantMessageComponent } from '#/tui/components/messages/assistant-message';
import { StickyUserMessageComponent } from '#/tui/components/messages/sticky-user-message';
import { UserMessageComponent } from '#/tui/components/messages/user-message';
import { CHROME_GUTTER } from '#/tui/constant/rendering';
import { createTUIState } from '#/tui/kimi-tui';
import { mountFooter } from '#/tui/tui-state';
import type { AppState } from '#/tui/types';
import { markTranscriptComponent } from '#/tui/utils/transcript-component-metadata';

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
    wheelScrollLines: 1,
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

async function wheel(vt: VirtualTerminal, direction: 'up' | 'down', times: number): Promise<void> {
  for (let step = 0; step < times; step++) await pointer(vt, direction === 'up' ? 64 : 65, 'M', [10, 5]);
}

function backgroundAt(vt: VirtualTerminal, [x, y]: Cell): string {
  const cell = vt.getCell(x, y);
  return `${String(cell.bgMode)}:${String(cell.bg)}`;
}

class Band extends Box implements DomComponent {
  constructor(rows: number) {
    super();
    for (let row = 1; row <= rows; row++) {
      const block = new TextBlock(`band ${String(row)}`);
      block.style.backgroundColor = rgbColor(40, 80, 160);
      this.append(block);
    }
  }

  [DOM_ELEMENT](): Box {
    return this;
  }

  render(): string[] {
    return [];
  }

  invalidate(): void {}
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

function addAssistant(state: State, name: string, lines: number): void {
  const message = new AssistantMessageComponent();
  message.updateContent(Array.from({ length: lines }, (_, line) => `${name} ${String(line + 1)}`).join('\n'), {
    transient: false,
  });
  state.transcriptContainer.addChild(message);
}

describe('Jump to bottom on TuiDomScreen', () => {
  async function scrolledUp() {
    const mounted = await mount();
    const { state, vt, screen } = mounted;
    addUser(state, 'u1', 'show the logs');
    addAssistant(state, 'log line', 60);
    screen.renderNow();
    await vt.flush();
    expect(rowOf(vt, 'log line 60')).toBeGreaterThan(-1);
    expect(rowOf(vt, 'Jump to bottom')).toBe(-1);
    await wheel(vt, 'up', 4);
    expect(rowOf(vt, 'log line 60')).toBe(-1);
    const row = rowOf(vt, '↓ Jump to bottom');
    const column = screenRows(vt)[row]!.indexOf('↓');
    return { ...mounted, row, column };
  }

  it('is a button in the transcript, centered on its last row, shown only while the view is off its end', async () => {
    const { screen, row, column } = await scrolledUp();
    const label = descendants(screen.document.root).find(
      (element) => element instanceof TextBlock && element.textContent.includes('Jump to bottom'),
    );
    expect(label).toBeDefined();
    expect(row).toBe(label!.getBoundingClientRect().y);
    expect(column - 1).toBe(Math.floor((WIDTH - ' ↓ Jump to bottom '.length) / 2));
  });

  it('goes to the end on a click, and stays put when a press on it is released elsewhere', async () => {
    const { vt, row, column } = await scrolledUp();
    await pointer(vt, 0, 'M', [column, row]);
    expect(rowOf(vt, 'log line 60')).toBe(-1);
    await pointer(vt, 32, 'M', [column, row - 3]);
    await pointer(vt, 0, 'm', [column, row - 3]);
    expect(rowOf(vt, 'log line 60')).toBe(-1);
    expect(rowOf(vt, '↓ Jump to bottom')).toBe(row);

    await click(vt, [column, row]);
    expect(rowOf(vt, 'log line 60')).toBeGreaterThan(-1);
    expect(rowOf(vt, 'Jump to bottom')).toBe(-1);
  });

  it('stays hidden at the end, also once a search there stops the view following it', async () => {
    const { state, vt, screen } = await mount();
    addUser(state, 'u1', 'show the logs');
    addAssistant(state, 'log line', 60);
    screen.renderNow();
    await vt.flush();
    screen.openSearch();
    await vt.waitForRender();
    vt.sendInput('log line 60');
    await vt.waitForRender();
    expect(screen.isFollowingOutput).toBe(false);
    const scroller = screen.document.scrollingElement!;
    expect(scroller.scrollTop + scroller.clientHeight).toBe(scroller.scrollHeight);
    expect(rowOf(vt, 'Jump to bottom')).toBe(-1);
  });

  it('shows the hand over its label and nowhere else on its row, as TuiDomScreen did over the indicator it drew', async () => {
    for (const name of ['TMUX', 'ZELLIJ', 'STY']) vi.stubEnv(name, undefined);
    vi.stubEnv('TERM', 'xterm-256color');
    try {
      const { vt, row, column } = await scrolledUp();
      vi.spyOn(vt, 'write');
      const shapes = [];
      for (const x of [column - 2, column - 1, column, column + 16, column + 17]) {
        await pointer(vt, 35, 'M', [x, row]);
        shapes.push(
          vi
            .mocked(vt.write)
            .mock.calls.flatMap(([data]) => [...data.matchAll(/\u001B\]22;([a-z-]*)\u001B\\/g)].map((match) => match[1]!))
            .at(-1),
        );
      }
      expect(shapes).toEqual(['default', 'pointer', 'pointer', 'pointer', 'default']);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('scrolls up and down under a Shift+wheel over its label and stays put under a sideways wheel, as the rest of the transcript does', async () => {
    const { vt, row, column } = await scrolledUp();
    const firstLog = (): number => Number(/log line (\d+)/.exec(screenRows(vt).join('\n'))![1]);
    const top = firstLog();
    const [shiftWheelUp, shiftWheelDown, wheelLeft, wheelRight] = [68, 69, 66, 67];
    const shifts: number[] = [];
    for (const code of [shiftWheelUp, shiftWheelDown, shiftWheelDown, wheelLeft, wheelRight]) {
      await pointer(vt, code, 'M', [column + 2, row]);
      shifts.push(firstLog() - top);
    }
    expect(shifts).toEqual([-1, 0, 1, 1, 1]);
  });

  it('shows the background of the row under its label, as a button with none of its own', async () => {
    const { state, vt, screen } = await mount();
    addUser(state, 'u1', 'show the band');
    state.transcriptContainer.addChild(new Band(60));
    screen.renderNow();
    await vt.flush();
    await wheel(vt, 'up', 4);
    const row = rowOf(vt, '↓ Jump to bottom');
    expect(row).toBeGreaterThan(-1);
    const column = screenRows(vt)[row]!.indexOf('↓');
    expect(screenRows(vt)[row]!.slice(CHROME_GUTTER, CHROME_GUTTER + 5)).toBe('band ');
    const band = backgroundAt(vt, [CHROME_GUTTER, row]);
    expect(band).not.toBe(backgroundAt(vt, [0, row]));
    expect(backgroundAt(vt, [column, row])).toBe(band);
  });
});

describe('the pinned user message on TuiDomScreen', () => {
  it('is an element that follows the scroll position and jumps to its message on a click', async () => {
    const { state, vt, screen } = await mount();
    addUser(state, 'u1', 'first question');
    addAssistant(state, 'first answer', 40);
    addUser(state, 'u2', 'second question');
    addAssistant(state, 'second answer', 40);
    screen.renderNow();
    await vt.flush();
    const pill = descendants(screen.document.root).find(
      (element): element is StickyUserMessageComponent => element instanceof StickyUserMessageComponent,
    );
    expect(pill).toBeDefined();
    expect(pill!.hidden).toBe(false);
    expect(screenRows(vt)[0]).toContain('❯ second question');

    for (let step = 0; step < 100 && rowOf(vt, 'second question') !== -1; step++) await wheel(vt, 'up', 1);
    expect(rowOf(vt, 'second question')).toBe(-1);
    expect(rowOf(vt, 'first answer 40')).toBeGreaterThan(0);
    expect(screenRows(vt)[0]).toContain('❯ first question');

    await click(vt, [CHROME_GUTTER + 4, 0]);
    expect(pill!.hidden).toBe(true);
    expect(rowOf(vt, 'first question')).toBeGreaterThan(-1);
    expect(rowOf(vt, 'first answer 1')).toBe(rowOf(vt, 'first question') + 2);
  });

  it('pins the latest message again after a width change, and jumps to where it now starts on a click', async () => {
    const { state, vt, screen } = await mount();
    addUser(state, 'first', 'wide text '.repeat(35));
    addUser(state, 'latest', 'latest question');
    addAssistant(state, 'body', 40);
    screen.renderNow();
    await vt.flush();
    const pill = descendants(screen.document.root).find(
      (element): element is StickyUserMessageComponent => element instanceof StickyUserMessageComponent,
    )!;
    vt.resize(60, HEIGHT);
    await vt.waitForRender();
    expect(screenRows(vt)[0]).toContain('❯ latest question');

    await click(vt, [4, 0]);
    expect(pill.hidden).toBe(true);
    expect(screen.document.scrollingElement!.scrollTop).toBeGreaterThan(2);
    expect(screenRows(vt)[0]).toContain('latest question');
  });

  it('pins a resumed message in the frame that first shows the transcript, which stays at its end', async () => {
    const { state, vt, screen } = await mount();
    addUser(state, 'u1', 'resumed message');
    addAssistant(state, 'body', 40);
    const write = vi.spyOn(vt, 'write');
    screen.renderNow();
    await vt.flush();
    expect(write.mock.calls.filter(([data]) => data.includes('\u001B[?2026h'))).toHaveLength(1);
    expect(screenRows(vt)[0]).toContain('❯ resumed message');
    expect(rowOf(vt, 'body 40')).toBeGreaterThan(0);
    const scroller = screen.document.scrollingElement!;
    expect(scroller.scrollTop + scroller.clientHeight).toBe(scroller.scrollHeight);
  });

  it('grows its summary as more lines of a message scroll out, by the rows the message shows', async () => {
    const { state, vt, screen } = await mount();
    const long = 'wrapped '.repeat(14).trim();
    const message = addUser(state, 'u1', `${long}\nsecond line\nthird line`);
    addAssistant(state, 'answer', 60);
    screen.renderNow();
    await vt.flush();
    const pill = descendants(screen.document.root).find(
      (element): element is StickyUserMessageComponent => element instanceof StickyUserMessageComponent,
    )!;
    const body = descendants(message).find(
      (element) => element instanceof TextBlock && element.textContent.startsWith('wrapped'),
    )!;
    const scroller = screen.document.scrollingElement!;
    const firstRow = body.getBoundingClientRect().y - scroller.getBoundingClientRect().y + scroller.scrollTop;
    const pinned = async (rowsOut: number): Promise<string | undefined> => {
      scroller.scrollTop = firstRow + rowsOut;
      screen.renderNow();
      await vt.flush();
      return pill.hidden ? undefined : descendants(pill).find((element) => element instanceof TextBlock)!.textContent;
    };
    expect(message.lineRowEnds()).toEqual([2, 3, 4]);
    expect(await pinned(1)).toBeUndefined();
    expect(await pinned(2)).toBe(`❯ ${long}`);
    expect(await pinned(3)).toBe(`❯ ${long} second line`);
    expect(await pinned(4)).toBe(`❯ ${long} second line third line`);
  });
});
