import {
  CombinedAutocompleteProvider,
  getCellDimensions,
  resetCapabilitiesCache,
  setCapabilities,
  setCellDimensions,
  Text,
  visibleWidth,
  type Terminal,
} from '@moonshot-ai/pi-tui';
import { DOM_ELEMENT } from '@moonshot-ai/pi-tui/dom';
import { VirtualTerminal } from '@moonshot-ai/pi-tui/testing';
import chalk from 'chalk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Composer } from '#/tui/components/editor/composer';
import { previewedMarker } from '#/tui/components/editor/image-preview';
import { createTUIState } from '#/tui/kimi-tui';
import { currentTheme, darkColors, lightColors } from '#/tui/theme';
import { mountFooter, type TUIState } from '#/tui/tui-state';
import type { AppState } from '#/tui/types';

import { kittyPlacements, pngHeader } from '../../../helpers/kitty-images';

const WIDTH = 60;
const HEIGHT = 20;
const COMMANDS = [{ name: 'compact', description: 'Compact the conversation' }];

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
    wheelScrollLines: 1,
  };
}

interface Harness {
  readonly state: TUIState;
  readonly vt: VirtualTerminal;
  readonly writes: string[];
  readonly marker: string;
}

async function start(text: (marker: string) => string): Promise<Harness> {
  const state = createTUIState({
    initialAppState: appState(),
    startup: { continueLast: false, yolo: false, auto: false, plan: false },
    tuiDom: true,
  });
  const vt = new VirtualTerminal(WIDTH, HEIGHT);
  const writes: string[] = [];
  const write = vt.write.bind(vt);
  vt.write = (data: string) => {
    writes.push(data);
    write(data);
  };
  (state.ui as { terminal: Terminal }).terminal = vt;
  mountFooter(state);
  state.editorContainer.addChild(state.editor);
  for (let line = 0; line < 30; line++) {
    state.transcriptContainer.addChild(new Text(`transcript line ${line}`, 0, 0));
  }
  state.editor.setAutocompleteProvider(new CombinedAutocompleteProvider(COMMANDS, '/tmp'));
  state.ui.setFocus(state.editor);
  const { placeholder } = state.imageStore.addImage(pngHeader(80, 60), 'image/png', 80, 60);
  state.editor.setText(text(placeholder));
  state.ui.start();
  await vt.waitForRender();
  return { state, vt, writes, marker: placeholder };
}

function rows(vt: VirtualTerminal): string[] {
  return vt.getViewport().map((row) => row.trimEnd());
}

async function settle(vt: VirtualTerminal, until: (screen: string[]) => boolean): Promise<string[]> {
  for (let attempt = 0; attempt < 50; attempt++) {
    await vt.waitForRender();
    const screen = rows(vt);
    if (until(screen)) return screen;
  }
  throw new Error(`the screen did not settle:\n${rows(vt).join('\n')}`);
}

const previewShown = (screen: readonly string[]): boolean => screen.some((row) => row.includes('╭────────╮'));
const previewHidden = (screen: readonly string[]): boolean => !previewShown(screen);

function press(vt: VirtualTerminal, key: string, times = 1): void {
  for (let count = 0; count < times; count++) vt.sendInput(key);
}

async function pasteImage(state: TUIState, vt: VirtualTerminal): Promise<string[]> {
  const paste = vi.fn(async () => {
    const { placeholder } = state.imageStore.addImage(pngHeader(80, 60), 'image/png', 80, 60);
    state.editor.insertTextAtCursor(`${placeholder} `);
    return true;
  });
  state.editor.onPasteImage = paste;
  press(vt, process.platform === 'win32' ? '\u001Bv' : '\u0016');
  const screen = await settle(vt, previewShown);
  expect(paste).toHaveBeenCalledTimes(1);
  return screen;
}

function click(vt: VirtualTerminal, x: number, y: number): void {
  vt.sendInput(`\u001B[<0;${x + 1};${y + 1}M`);
  vt.sendInput(`\u001B[<0;${x + 1};${y + 1}m`);
}

const LEFT = '\u001B[D';
const RIGHT = '\u001B[C';

describe('previewedMarker', () => {
  const lines = ['look [image #1 (80×60)] and [video #2 (clip.mp4)] [image #3 (8×8)]'];

  it('takes the marker the caret is on or right after, but not a video', () => {
    const at = (col: number) =>
      previewedMarker({ lines, caret: { line: 0, col }, pastedText: undefined })?.id;
    expect([at(4), at(5), at(23), at(24), at(30), at(50), at(66)]).toEqual([
      undefined,
      1,
      1,
      undefined,
      undefined,
      3,
      3,
    ]);
  });

  it('puts the marker the caret is on before the one just pasted', () => {
    const pastedText = '[image #3 (8×8)] ';
    expect(previewedMarker({ lines, caret: { line: 0, col: 10 }, pastedText })?.id).toBe(1);
    expect(previewedMarker({ lines, caret: { line: 0, col: 0 }, pastedText })).toEqual({
      id: 3,
      line: 0,
      start: 50,
      end: 66,
    });
  });
});

describe('image preview on the DOM host', () => {
  const cellDimensions = getCellDimensions();

  beforeEach(() => {
    setCapabilities({ images: 'kitty', trueColor: true, hyperlinks: true });
    setCellDimensions({ widthPx: 10, heightPx: 20 });
  });

  afterEach(() => {
    setCellDimensions(cellDimensions);
    resetCapabilitiesCache();
  });

  it('shows the image of the marker the caret is on right above the input, at the column of the marker', async () => {
    const { state, vt, writes, marker } = await start((placeholder) => `see ${placeholder} here`);
    press(vt, LEFT, 5);
    const screen = await settle(vt, previewShown);
    const input = screen.findIndex((row) => row.includes(marker));
    const column = screen[input]!.indexOf('[image');
    expect(screen.slice(input - 6, input - 1).map((row) => row.slice(column, column + 10))).toEqual([
      '╭────────╮',
      '│        │',
      '│        │',
      '│        │',
      '╰────────╯',
    ]);
    expect(kittyPlacements(writes.join(''))[0]).toEqual({ row: input - 5, column: column + 1, columns: 8, rows: 3 });

    press(vt, RIGHT);
    await settle(vt, previewHidden);
    state.ui.stop();
  });

  it('draws the border in the theme border color, and in the new one after a theme switch', async () => {
    const level = chalk.level;
    chalk.level = 3;
    const { state, vt, marker } = await start((placeholder) => `see ${placeholder} here`);
    press(vt, LEFT, 5);
    const screen = await settle(vt, previewShown);
    const input = screen.findIndex((row) => row.includes(marker));
    const corner = { x: screen[input]!.indexOf('[image'), y: input - 6 };
    const border = () => vt.getCell(corner.x, corner.y).fg;
    const hex = (color: string) => Number.parseInt(color.slice(1), 16);
    expect(border()).toBe(hex(darkColors.border));

    currentTheme.setPalette(lightColors);
    state.ui.requestRender(true);
    await settle(vt, () => border() === hex(lightColors.border));
    expect(border()).toBe(hex(lightColors.border));
    currentTheme.setPalette(darkColors);
    chalk.level = level;
    state.ui.stop();
  });

  it('shows the image just pasted until the next key', async () => {
    const { state, vt } = await start(() => 'pasted: ');
    const screen = await pasteImage(state, vt);
    const input = screen.findIndex((row) => row.includes('[image #2'));
    expect(screen[input - 6]!.indexOf('╭')).toBe(screen[input]!.indexOf('[image #2'));
    press(vt, 'x');
    await settle(vt, previewHidden);
    state.ui.stop();
  });

  it('hides the image just pasted on a click in the input away from its marker', async () => {
    const { state, vt } = await start(() => 'pasted: ');
    const screen = await pasteImage(state, vt);
    const input = screen.findIndex((row) => row.includes('[image #2'));
    click(vt, screen[input]!.indexOf('pasted'), input);
    await settle(vt, previewHidden);
    expect(state.editor.getCursor()).toEqual({ line: 0, col: 0 });
    state.ui.stop();
  });

  it('shows nothing for the pointer resting on a marker, and shows the image of a marker clicked, also after a click outside closed it', async () => {
    const { state, vt } = await start((placeholder) => `see ${placeholder} here`);
    const screen = await settle(vt, previewHidden);
    const input = screen.findIndex((row) => row.includes('[image #1'));
    const column = screen[input]!.indexOf('[image') + 3;
    vt.sendInput(`\u001B[<35;${column + 1};${input + 1}M`);
    await vt.waitForRender();
    expect(previewShown(rows(vt))).toBe(false);

    click(vt, column, input);
    await settle(vt, previewShown);
    click(vt, 4, 1);
    await settle(vt, previewHidden);
    click(vt, column, input);
    await settle(vt, previewShown);
    state.ui.stop();
  });

  it('closes on a click outside the input until the caret leaves the marker, and keeps Esc for the input', async () => {
    const { state, vt } = await start((placeholder) => `see ${placeholder} here`);
    press(vt, LEFT, 5);
    await settle(vt, previewShown);
    press(vt, '\u001B');
    await vt.waitForRender();
    expect(previewShown(rows(vt))).toBe(true);

    vt.sendInput('\u001B[<0;5;2M');
    vt.sendInput('\u001B[<0;5;2m');
    await settle(vt, previewHidden);
    press(vt, LEFT);
    await vt.waitForRender();
    expect(previewShown(rows(vt))).toBe(false);

    press(vt, RIGHT, 2);
    await vt.waitForRender();
    press(vt, LEFT);
    await settle(vt, previewShown);
    state.ui.stop();
  });

  it('hides while the completion menu is open, and shows again when it closes', async () => {
    const { state, vt } = await start((placeholder) => `${placeholder} tail`);
    press(vt, '\u0001');
    await settle(vt, previewShown);
    press(vt, '/');
    const screen = await settle(vt, (rows) => rows.some((row) => row.includes('compact')));
    expect(previewShown(screen)).toBe(false);
    press(vt, '\u001B');
    await settle(vt, previewShown);
    state.ui.stop();
  });

  it('hides while the input does not have the focus, and shows again when it does', async () => {
    const { state, vt } = await start((placeholder) => `${placeholder} tail`);
    press(vt, '\u0001');
    await settle(vt, previewShown);
    state.ui.setFocus(new Text('approval panel', 0, 0));
    state.ui.requestRender();
    const screen = await settle(vt, previewHidden);
    expect(screen.some((row) => row.includes('[image #1'))).toBe(true);
    state.ui.setFocus(state.editor);
    state.ui.requestRender();
    await settle(vt, previewShown);
    state.ui.stop();
  });

  it('hides while fewer than three rows are left above the input, and shows again when there are more', async () => {
    const { state, vt } = await start((placeholder) => `${placeholder} tail`);
    press(vt, '\u0001');
    await settle(vt, previewShown);
    vt.resize(WIDTH, 6);
    const screen = await settle(vt, (rows) => rows.join('\n').split('╭').length === 2);
    expect(screen.findIndex((row) => row.includes('[image #1'))).toBeLessThan(4);
    vt.resize(WIDTH, HEIGHT);
    await settle(vt, previewShown);
    state.ui.stop();
  });

  it('shows nothing where the terminal cannot show images', async () => {
    setCapabilities({ images: null, trueColor: true, hyperlinks: true });
    const { state, vt } = await start((placeholder) => `see ${placeholder}`);
    press(vt, LEFT);
    await vt.waitForRender();
    await vt.waitForRender();
    const screen = rows(vt);
    const input = screen.findIndex((row) => row.includes('[image #1'));
    expect(screen.slice(0, input - 1).some((row) => row.includes('╭'))).toBe(false);
    state.ui.stop();
  });

  it('aligns the preview to the visual column after double-width CJK characters and hides when scrolled out of view', async () => {
    const { state, vt, marker } = await start((placeholder) => `看这张图 ${placeholder} 尾`);
    press(vt, LEFT, 2);
    const screen = await settle(vt, previewShown);
    const input = screen.findIndex((row) => row.includes(marker));
    const markerIdx = screen[input]!.indexOf('[image');
    const expectedCol = visibleWidth(screen[input]!.slice(0, markerIdx));
    expect(expectedCol).toBe(14);
    expect(screen[input - 6]!.indexOf('╭')).toBe(expectedCol);

    const extraLines = Array.from({ length: 12 }, (_, idx) => `line-${String(idx)}`).join('\n');
    state.editor.setText(`${marker}\n${extraLines}`);
    state.ui.requestRender();
    const bottomScreen = await settle(vt, (s) => s.some((r) => r.includes('line-11')));
    expect(previewShown(bottomScreen)).toBe(false);

    press(vt, '\u001B[A', 12);
    const topScreen = await settle(vt, previewShown);
    const topInput = topScreen.findIndex((row) => row.includes(marker));
    expect(topScreen[topInput - 6]!.indexOf('╭')).toBe(topScreen[topInput]!.indexOf('[image'));

    const wheelRow = topInput + 1;
    for (let step = 0; step < 8; step++) {
      vt.sendInput(`\u001B[<65;10;${String(wheelRow + 1)}M`);
    }
    await settle(vt, previewHidden);

    for (let step = 0; step < 8; step++) {
      vt.sendInput(`\u001B[<64;10;${String(wheelRow + 1)}M`);
    }
    await settle(vt, previewShown);
    state.ui.stop();
  });

  it('leaves the input out of the document of a screen that stopped', async () => {
    const { state, vt } = await start((placeholder) => placeholder);
    await settle(vt, previewShown);
    const { editor } = state;
    if (!(editor instanceof Composer)) throw new Error('expected the element input');
    const view = editor[DOM_ELEMENT]();
    expect(view.isConnected).toBe(true);
    state.ui.requestRender();
    state.ui.stop();
    expect(view.isConnected).toBe(false);
  });

  it('hides while its marker is below the visible rows of the input', async () => {
    const { state, vt, marker } = await start((placeholder) => placeholder);
    const above = Array.from({ length: 12 }, (_, line) => `line-${String(line)}`).join('\n');
    state.editor.setText(`${above}\n${marker}`);
    state.ui.requestRender();
    const screen = await settle(vt, previewShown);
    const input = screen.findIndex((row) => row.includes(marker));
    const wheel = (button: number): void => press(vt, `\u001B[<${String(button)};10;${String(input)}M`, 8);

    wheel(64);
    const scrolled = await settle(vt, previewHidden);
    expect(scrolled.some((row) => row.includes('line-0'))).toBe(true);

    wheel(65);
    await settle(vt, previewShown);
    state.ui.stop();
  });
});
