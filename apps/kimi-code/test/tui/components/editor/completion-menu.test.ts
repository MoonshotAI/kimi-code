import {
  CombinedAutocompleteProvider,
  Text,
  TuiAltScreen,
  TuiDomScreen,
  type Terminal,
} from '@moonshot-ai/pi-tui';
import { VirtualTerminal } from '@moonshot-ai/pi-tui/testing';
import { describe, expect, it } from 'vitest';

import { createTUIState } from '#/tui/kimi-tui';
import { mountFooter } from '#/tui/tui-state';
import type { AppState } from '#/tui/types';

const WIDTH = 60;
const HEIGHT = 20;

const COMMANDS = Array.from({ length: 12 }, (_, index) => ({
  name: `command-${String(index).padStart(2, '0')}`,
  description: `Description of command ${index}`,
}));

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

async function start(tuiDom: boolean) {
  const state = createTUIState({
    initialAppState: appState(),
    startup: { continueLast: false, yolo: false, auto: false, plan: false },
    tuiDom,
  });
  const vt = new VirtualTerminal(WIDTH, HEIGHT);
  (state.ui as { terminal: Terminal }).terminal = vt;
  mountFooter(state);
  state.editorContainer.addChild(state.editor);
  for (let line = 0; line < 30; line++) {
    state.transcriptContainer.addChild(new Text(`transcript line ${line}`, 0, 0));
  }
  state.editor.setAutocompleteProvider(new CombinedAutocompleteProvider(COMMANDS, '/tmp'));
  state.ui.setFocus(state.editor);
  state.ui.start();
  await vt.waitForRender();
  return { state, vt };
}

function rows(vt: VirtualTerminal): string[] {
  return vt.getViewport().map((row) => row.trimEnd());
}

async function settle(
  vt: VirtualTerminal,
  until: (screen: string[]) => boolean,
): Promise<string[]> {
  for (let attempt = 0; attempt < 50; attempt++) {
    await vt.waitForRender();
    const screen = rows(vt);
    if (until(screen)) return screen;
  }
  throw new Error(`the screen did not settle:\n${rows(vt).join('\n')}`);
}

function click(vt: VirtualTerminal, x: number, y: number): void {
  vt.sendInput(`\u001B[<0;${x + 1};${y + 1}M`);
  vt.sendInput(`\u001B[<0;${x + 1};${y + 1}m`);
}

function menuRows(screen: readonly string[]): string[] {
  const top = screen.findIndex((row) => row.includes('/command-'));
  const rowsShown: string[] = [];
  for (let row = top; row >= 0 && screen[row]?.includes('/command-'); row++) {
    rowsShown.push(screen[row] ?? '');
  }
  return rowsShown;
}

describe('completion menu on the DOM host', () => {
  it('floats above the editor without moving the transcript or the cursor', async () => {
    const { state, vt } = await start(true);
    const before = rows(vt);
    const cursor = vt.getCursorPosition();

    vt.sendInput('/');
    const screen = await settle(vt, (shown) => shown.some((row) => row.includes('/command-00')));

    const menuTop = screen.findIndex((row) => row.includes('╭'));
    const editorTop = before.findIndex((row) => row.includes('╭'));
    expect(menuTop).toBeLessThan(editorTop);
    expect(screen.slice(0, menuTop)).toEqual(before.slice(0, menuTop));
    expect(screen.slice(editorTop + 2)).toEqual(before.slice(editorTop + 2));
    expect(screen[editorTop - 1]).toMatch(/^ ╰─+╯$/);
    expect(menuRows(screen)).toHaveLength(8);
    expect(menuRows(screen)[0]).toContain('→ /command-00');
    expect(vt.getCursorPosition()).toEqual({ x: cursor.x + 1, y: cursor.y });
    state.ui.stop();
  });

  it('selects the row under the pointer, and inserts a clicked item as Tab does', async () => {
    const { state, vt } = await start(true);
    vt.sendInput('/');
    const screen = await settle(vt, (shown) => shown.some((row) => row.includes('/command-00')));
    const third = screen.findIndex((row) => row.includes('/command-02'));
    vt.sendInput(`\u001B[<35;10;${third + 1}M`);
    await settle(vt, (shown) => shown[third]?.includes('→ /command-02') === true);

    click(vt, 10, third);
    await settle(vt, (shown) => !shown.some((row) => row.includes('/command-00')));
    expect(state.editor.getText()).toBe('/command-02 ');
    state.ui.stop();
  });

  it('keeps the view on the selection as the arrow keys move it past the rows shown', async () => {
    const { state, vt } = await start(true);
    vt.sendInput('/');
    await settle(vt, (shown) => shown.some((row) => row.includes('/command-00')));
    for (let step = 0; step < 9; step++) vt.sendInput('\u001B[B');
    const screen = await settle(vt, (shown) =>
      shown.some((row) => row.includes('→ /command-09')),
    );
    const shown = menuRows(screen);
    expect(shown[0]).toContain('/command-02');
    expect(shown.at(-1)).toContain('→ /command-09');
    state.ui.stop();
  });

  it('closes on a click outside it, as Escape does, and leaves the text alone', async () => {
    const { state, vt } = await start(true);
    vt.sendInput('/');
    await settle(vt, (shown) => shown.some((row) => row.includes('/command-00')));
    click(vt, 30, 1);
    await settle(vt, (shown) => !shown.some((row) => row.includes('/command-00')));
    expect(state.editor.getText()).toBe('/');
    expect(state.editor.isShowingAutocomplete()).toBe(false);
    state.ui.stop();
  });
});

describe('completion list on the old fullscreen host', () => {
  it.skipIf(TuiAltScreen.prototype instanceof TuiDomScreen)(
    'keeps the list in the editor and inserts a clicked item as Tab does',
    async () => {
      const { state, vt } = await start(false);
      vt.sendInput('/');
      const screen = await settle(vt, (shown) =>
        shown.some((row) => row.includes('command-02')),
      );
      const input = screen.findIndex((row) => row.includes('> /'));
      const third = screen.findIndex((row) => row.includes('command-02'));
      expect(third).toBeGreaterThan(input);

      click(vt, screen[third]!.indexOf('command-02') + 1, third);
      await settle(vt, (shown) => !shown.some((row) => row.includes('command-00')));
      expect(state.editor.getText()).toBe('/command-02 ');
      state.ui.stop();
    },
  );
});
