import { Text, TuiDomScreen, type Component, type Focusable, type Terminal } from '@moonshot-ai/pi-tui';
import { DOM_ELEMENT, TextBlock, type Element } from '@moonshot-ai/pi-tui/dom';
import { VirtualTerminal } from '@moonshot-ai/pi-tui/testing';
import { expect, vi } from 'vitest';

import { CLICK_GUARD_MS } from '#/tui/constant/terminal';
import { createTUIState } from '#/tui/kimi-tui';
import { mountFooter, setEditorSlot, type TUIState } from '#/tui/tui-state';
import type { AppState } from '#/tui/types';

export const PARITY_WIDTH = 60;
export const PARITY_HEIGHT = 34;

export interface Screen {
  readonly state: TUIState;
  readonly vt: VirtualTerminal;
}

export type Shown = Component & Focusable;

export type Step = (screen: Screen) => void;

export interface ParityOptions {
  readonly width?: number;
  readonly height?: number;
  readonly mount?: (state: TUIState, shown: Shown) => void;
}

export function parityAppState(): AppState {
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

export async function showOnDomHost(shown: Shown, options: ParityOptions = {}): Promise<Screen> {
  const state = createTUIState({
    initialAppState: parityAppState(),
    startup: { continueLast: false, yolo: false, auto: false, plan: false },
    tuiDom: true,
  });
  const vt = new VirtualTerminal(options.width ?? PARITY_WIDTH, options.height ?? PARITY_HEIGHT);
  (state.ui as { terminal: Terminal }).terminal = vt;
  mountFooter(state);
  state.editorContainer.addChild(state.editor);
  for (let line = 0; line < 3; line++) state.transcriptContainer.addChild(new Text(`transcript line ${line}`, 0, 0));
  if (options.mount === undefined) setEditorSlot(state, shown);
  else options.mount(state, shown);
  state.ui.setFocus(shown);
  state.ui.start();
  await vt.waitForRender();
  return { state, vt };
}

export function elementTexts(screen: Screen): string[] {
  const texts: string[] = [];
  const visit = (element: Element): void => {
    if (element instanceof TextBlock) texts.push(element.textContent);
    else for (const child of element.children) visit(child);
  };
  if (screen.state.ui instanceof TuiDomScreen) visit(screen.state.ui.document.root);
  return texts;
}

export async function expectDrawnByElements(shown: Shown, texts: readonly string[], options: ParityOptions = {}): Promise<void> {
  const screen = await showOnDomHost(shown, options);
  try {
    const drawn = elementTexts(screen);
    for (const text of texts) expect(drawn.some((block) => block.includes(text)), `no element draws "${text}"`).toBe(true);
  } finally {
    screen.state.ui.stop();
  }
}

export function asLines<T extends Shown>(component: T): Shown {
  return {
    get focused() {
      return component.focused;
    },
    set focused(focused: boolean) {
      component.focused = focused;
    },
    render: (width) => component.render(width),
    invalidate: () => component.invalidate(),
    handleInput: (data) => component.handleInput?.(data),
    handleMouse: (event) => component.handleMouse?.(event),
  };
}

export function screenCells(vt: VirtualTerminal): string[] {
  return Array.from({ length: vt.rows }, (_, y) =>
    Array.from({ length: vt.columns }, (_, x) => {
      const cell = vt.getCell(x, y);
      if (cell.chars.trim() === '' && !cell.underline && !cell.inverse) return ` /${cell.bg}`;
      return `${cell.chars}${cell.fg}/${cell.bg}${cell.bold ? 'b' : ''}${cell.dim ? 'd' : ''}${cell.italic ? 'i' : ''}${cell.underline ? 'u' : ''}${cell.inverse ? 'r' : ''}`;
    }).join(' '),
  );
}

export async function settle(screen: Screen): Promise<void> {
  for (let frame = 0; frame < 3; frame++) await screen.vt.waitForRender();
}

export async function expectSameBothWays<TPicked>(
  make: (record: (value: TPicked) => void, asLinesOnly: boolean) => Shown,
  steps: readonly Step[],
  options: ParityOptions = {},
): Promise<readonly TPicked[]> {
  if (!vi.isFakeTimers()) {
    throw new Error(
      "The clock is not frozen. The footer shows a different tip every 10 seconds, so two screens drawn one after the other can differ. Call vi.useFakeTimers({ toFake: ['Date'] }) before comparing them.",
    );
  }
  const picked = { before: [] as TPicked[], after: [] as TPicked[] };
  const before = await showOnDomHost(make((value) => picked.before.push(value), true), options);
  const after = await showOnDomHost(make((value) => picked.after.push(value), false), options);
  try {
    for (const [index, step] of [() => {}, ...steps].entries()) {
      step(before);
      step(after);
      await settle(before);
      await settle(after);
      expect(screenCells(after.vt), `after step ${String(index)}`).toEqual(screenCells(before.vt));
    }
    expect(picked.after).toEqual(picked.before);
    return picked.before;
  } finally {
    before.state.ui.stop();
    after.state.ui.stop();
  }
}

export function expectElementsSameAsLines<TPicked>(
  make: (record: (value: TPicked) => void) => Shown,
  steps: readonly Step[] = [],
  options: ParityOptions = {},
): Promise<readonly TPicked[]> {
  return expectSameBothWays<TPicked>(
    (record, linesOnly) => {
      const shown = make(record);
      if (linesOnly) return asLines(shown);
      expect(DOM_ELEMENT in shown, 'drawn as elements').toBe(true);
      return shown;
    },
    steps,
    options,
  );
}

export async function copyRows(screen: Screen, copies: readonly string[], from: string, through: string): Promise<string> {
  const rows = screen.vt.getViewport();
  const top = rows.findIndex((row) => row.includes(from));
  const below = rows.findIndex((row, index) => index >= top && row.includes(through)) + 1;
  if (top < 0 || below === 0) throw new Error(`no "${from}" above "${through}" on the screen:\n${rows.join('\n')}`);
  screen.vt.sendInput(`\u001B[<0;${String(rows[top]!.indexOf(from) + 1)};${String(top + 1)}M`);
  screen.vt.sendInput(`\u001B[<32;1;${String(below + 1)}M`);
  screen.vt.sendInput(`\u001B[<0;1;${String(below + 1)}m`);
  const before = copies.length;
  for (let frame = 0; frame < 20 && copies.length === before; frame++) await screen.vt.waitForRender();
  return copies.at(-1) ?? '';
}

export const key =
  (data: string): Step =>
  (screen) =>
    screen.vt.sendInput(data);

export const pointer =
  (code: number, text: string, final: 'M' | 'm' = 'M', offset = 0): Step =>
  (screen) => {
    const rows = screen.vt.getViewport();
    const y = rows.findIndex((row) => row.includes(text));
    if (y < 0) throw new Error(`no "${text}" on the screen:\n${rows.join('\n')}`);
    screen.vt.sendInput(`\u001B[<${code};${rows[y]!.indexOf(text) + 1 + offset};${y + 1}${final}`);
  };

export const click =
  (text: string, offset = 0): Step =>
  (screen) => {
    pointer(0, text, 'M', offset)(screen);
    pointer(0, text, 'm', offset)(screen);
  };

export const wheel =
  (text: string, down: boolean): Step =>
  (screen) =>
    pointer(down ? 65 : 64, text)(screen);

export const pastClickGuard: Step = () => {
  vi.setSystemTime(Date.now() + CLICK_GUARD_MS);
};

export const blurToEditor: Step = (screen) => {
  screen.state.ui.setFocus(screen.state.editor);
  screen.state.ui.requestRender();
};

export function enableOsc22CursorCapture(vt: VirtualTerminal): () => string[] {
  vi.stubEnv('TERM', 'xterm-256color');
  vi.stubEnv('TERM_PROGRAM', 'ghostty');
  vi.stubEnv('LC_TERMINAL', undefined);
  vi.stubEnv('ITERM_SESSION_ID', undefined);
  vi.stubEnv('TMUX', undefined);
  vi.stubEnv('STY', undefined);
  const writes: string[] = [];
  const origWrite = vt.write.bind(vt);
  vi.spyOn(vt, 'write').mockImplementation((data: string) => {
    writes.push(data);
    origWrite(data);
  });
  return () =>
    writes.flatMap((chunk) =>
      [...chunk.matchAll(/\u001B\]22;([^\u0007]*)\u0007/g)].map((m) => m[1]!),
    );
}
