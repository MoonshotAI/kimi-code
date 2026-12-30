import {
  CombinedAutocompleteProvider,
  Text,
  TuiAltScreen,
  TuiDomScreen,
  TuiMainScreen,
  visibleWidth,
  VStack,
  type AutocompleteProvider,
  type Terminal,
  type TuiMode,
} from '@moonshot-ai/pi-tui';
import { VirtualTerminal } from '@moonshot-ai/pi-tui/testing';
import chalk from 'chalk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { copiedTexts } = vi.hoisted(() => ({ copiedTexts: [] as string[] }));

vi.mock('#/utils/clipboard/clipboard-text', () => ({
  copyTextToClipboard: vi.fn(async (text: string) => {
    copiedTexts.push(text);
    return true;
  }),
}));

import { ApiKeyInputDialogComponent } from '#/tui/components/dialogs/api-key-input-dialog';
import { CustomEditor } from '#/tui/components/editor/custom-editor';
import type { PromptInput } from '#/tui/components/editor/prompt-input';
import { CHROME_GUTTER } from '#/tui/constant/rendering';
import { setLocale } from '#/tui/i18n';
import { createTUIState } from '#/tui/kimi-tui';
import { currentTheme, darkColors, lightColors } from '#/tui/theme';
import { documentTheme } from '#/tui/theme/dom-color';
import type { TuiModeSwitchResult } from '#/tui/tui-renderer';
import { mountFooter, setEditorSlot, type TUIState } from '#/tui/tui-state';
import type { AppState } from '#/tui/types';
import { extractMediaAttachments } from '#/tui/utils/image-placeholder';
import {
  installTerminalFocusTracking,
  TERMINAL_FOCUS_IN,
  TERMINAL_FOCUS_OUT,
} from '#/tui/utils/terminal-focus';

const WIDTH = 60;
const HEIGHT = 20;
const PASTE_START = '\u001B[200~';
const PASTE_END = '\u001B[201~';
const UP = '\u001B[A';
const DOWN = '\u001B[B';
const HOME_KEY = '\u001B[H';
const END_KEY = '\u001B[F';
const FULL_ROW = 52;

const COMMANDS = [
  { name: 'help', description: 'Show help' },
  { name: 'goal', description: 'Manage goals' },
  { name: 'find', description: 'Find in transcript' },
];

function makeAppState(): AppState {
  return {
    model: 'test-model',
    workDir: '/tmp/kimi-editor-dom-test',
    additionalDirs: [],
    sessionId: 'sess-dom-1',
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

interface DomHarness {
  readonly state: TUIState;
  readonly vt: VirtualTerminal;
  readonly editor: PromptInput;
  stop(): void;
}

async function startDomEditor(options: {
  width?: number;
  height?: number;
  copyOnSelect?: boolean;
  showHardwareCursor?: boolean;
  provider?: AutocompleteProvider;
  transcriptLines?: number;
} = {}): Promise<DomHarness> {
  const width = options.width ?? WIDTH;
  const height = options.height ?? HEIGHT;
  const app = makeAppState();
  app.copyOnSelect = options.copyOnSelect ?? true;
  const state = createTUIState({
    initialAppState: app,
    startup: { continueLast: false, yolo: false, auto: false, plan: false },
    tuiDom: true,
  });
  const vt = new VirtualTerminal(width, height);
  (state.ui as { terminal: Terminal }).terminal = vt;
  if (state.ui instanceof TuiDomScreen) {
    state.ui.document.theme = documentTheme(currentTheme.palette);
  }
  if (options.showHardwareCursor !== undefined) {
    state.ui.setShowHardwareCursor(options.showHardwareCursor);
  }
  mountFooter(state);
  state.editorContainer.addChild(state.editor);
  const count = options.transcriptLines ?? 30;
  for (let i = 0; i < count; i++) {
    state.transcriptContainer.addChild(new Text(`transcript line ${String(i)}`, 0, 0));
  }
  state.editor.setAutocompleteProvider(
    options.provider ?? new CombinedAutocompleteProvider(COMMANDS, '/tmp'),
  );
  state.ui.setFocus(state.editor);
  state.ui.start();
  await vt.waitForRender();
  return {
    state,
    vt,
    editor: state.editor,
    stop: () => state.ui.stop(),
  };
}

function switchMode({ state }: DomHarness, mode: TuiMode): { result: TuiModeSwitchResult; editor: PromptInput } {
  const result = state.rendererSession.switchMode(mode, {
    copyOnSelect: false,
    onBeforeStart: () => state.layoutShell.mount(state),
  });
  state.ui.setFocus(state.editor);
  return { result, editor: state.editor };
}

function rows(vt: VirtualTerminal): string[] {
  return vt.getViewport().map((row) => row.trimEnd());
}

async function settle(
  vt: VirtualTerminal,
  predicate: (screen: string[]) => boolean,
): Promise<string[]> {
  if (predicate(rows(vt))) return rows(vt);
  for (let attempt = 0; attempt < 50; attempt++) {
    await vt.waitForRender();
    const current = rows(vt);
    if (predicate(current)) return current;
  }
  throw new Error(`Screen did not settle:\n${rows(vt).join('\n')}`);
}

function editorBounds(screen: readonly string[]): { top: number; bottom: number } {
  let bottom = -1;
  for (let y = screen.length - 1; y >= 0; y--) {
    if (screen[y]?.includes('╰')) {
      bottom = y;
      break;
    }
  }
  let top = -1;
  for (let y = bottom - 1; y >= 0; y--) {
    const line = screen[y] ?? '';
    if (line.includes('╭') || line.includes('├')) {
      top = y;
      break;
    }
  }
  return { top, bottom };
}

function sendClick(vt: VirtualTerminal, x: number, y: number): void {
  vt.sendInput(`\u001B[<0;${String(x + 1)};${String(y + 1)}M`);
  vt.sendInput(`\u001B[<0;${String(x + 1)};${String(y + 1)}m`);
}

function sendDrag(
  vt: VirtualTerminal,
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
): void {
  vt.sendInput(`\u001B[<0;${String(fromX + 1)};${String(fromY + 1)}M`);
  vt.sendInput(`\u001B[<32;${String(toX + 1)};${String(toY + 1)}M`);
  vt.sendInput(`\u001B[<0;${String(toX + 1)};${String(toY + 1)}m`);
}

function sendWheel(vt: VirtualTerminal, x: number, y: number, down: boolean): void {
  const code = down ? 65 : 64;
  vt.sendInput(`\u001B[<${String(code)};${String(x + 1)};${String(y + 1)}M`);
}

describe('composer', () => {
  const previousLevel = chalk.level;

  beforeEach(() => {
    chalk.level = 3;
    currentTheme.setPalette(darkColors);
    copiedTexts.length = 0;
  });

  afterEach(() => {
    chalk.level = previousLevel;
    currentTheme.setPalette(darkColors);
    setLocale('en');
  });

  it('tracks physical IME cursor across empty input, ASCII, double-width CJK, soft wrapping, and CompletionMenu popups', async () => {
    const harness = await startDomEditor({ width: 30, height: 18, showHardwareCursor: true });
    try {
      const { vt, editor, state } = harness;
      const initialScreen = rows(vt);
      const initialBounds = editorBounds(initialScreen);
      const contentStartX = 5;
      const firstTextY = initialBounds.top + 1;

      expect(vt.getCursorPosition()).toEqual({ x: contentStartX, y: firstTextY });

      vt.sendInput('hello');
      await settle(vt, (s) => s.some((r) => r.includes('hello')));
      expect(vt.getCursorPosition()).toEqual({ x: contentStartX + 5, y: firstTextY });

      editor.setText('');
      await settle(vt, (s) => !s.some((r) => r.includes('hello')));
      expect(vt.getCursorPosition()).toEqual({ x: contentStartX, y: firstTextY });

      vt.sendInput('你好世界');
      await settle(vt, (s) => s.some((r) => r.includes('你好世界')));
      expect(visibleWidth('你好世界')).toBe(8);
      expect(vt.getCursorPosition()).toEqual({ x: contentStartX + 8, y: firstTextY });

      vt.sendInput('\u001B[D');
      await vt.waitForRender();
      expect(vt.getCursorPosition()).toEqual({ x: contentStartX + 6, y: firstTextY });

      vt.sendInput('\u001B[C');
      await vt.waitForRender();
      expect(vt.getCursorPosition()).toEqual({ x: contentStartX + 8, y: firstTextY });

      const inputRow = initialScreen[firstTextY]!;
      const wrapCapacity = inputRow.lastIndexOf('│') - inputRow.indexOf('│') - 1 - 4;
      editor.setText('');
      await vt.waitForRender();

      const longLine = `${'ab'.repeat(Math.ceil(wrapCapacity / 2))}XYZ`;
      vt.sendInput(longLine);
      const wrappedScreen = await settle(vt, (s) => s.some((r) => r.includes('XYZ')));
      const wrappedBounds = editorBounds(wrappedScreen);
      expect(wrappedBounds.bottom - wrappedBounds.top).toBe(3);
      const xyzRow = wrappedScreen.findIndex((r) => r.includes('XYZ'));
      const xyzEndX = wrappedScreen[xyzRow]!.indexOf('XYZ') + 3;
      expect(xyzRow).toBe(wrappedBounds.top + 2);
      expect(vt.getCursorPosition()).toEqual({ x: xyzEndX, y: wrappedBounds.top + 2 });

      for (let i = 0; i < 4; i++) vt.sendInput('\u001B[D');
      await vt.waitForRender();
      expect(vt.getCursorPosition().y).toBe(wrappedBounds.top + 1);

      editor.setText('');
      const cleanScreen = await settle(vt, (s) => !s.some((r) => r.includes('XYZ')));
      const cleanBounds = editorBounds(cleanScreen);
      const cursorBeforeSlash = vt.getCursorPosition();
      expect(cursorBeforeSlash).toEqual({ x: contentStartX, y: cleanBounds.top + 1 });

      vt.sendInput('/');
      const menuScreen = await settle(vt, (s) => s.some((r) => r.includes('/help')));
      expect(vt.getCursorPosition()).toEqual({ x: contentStartX + 1, y: cleanBounds.top + 1 });
      expect(state.ui.getFocusedComponent()).toBe(editor);
      expect(menuScreen[cleanBounds.top + 1]).toContain('> /');
    } finally {
      harness.stop();
    }
  });

  it('scrolls long multi-line content with wheel/trackpad, keeps physical cursor inside viewport, and chains overscroll', async () => {
    const harness = await startDomEditor({ width: 50, height: 20, showHardwareCursor: true });
    try {
      const { vt, editor } = harness;
      const fifteenLines = Array.from({ length: 15 }, (_, i) => `row-${String(i).padStart(2, '0')} content`).join('\n');
      editor.setText(fifteenLines);

      const bottomScreen = await settle(vt, (s) => s.some((r) => r.includes('row-14 content')));
      const bounds = editorBounds(bottomScreen);
      const visibleContentRows = bounds.bottom - bounds.top - 1;
      expect(visibleContentRows).toBe(6);
      expect(bottomScreen[bounds.top + 1]).toContain('row-09 content');

      const cursorAtBottom = vt.getCursorPosition();
      expect(cursorAtBottom.y).toBe(bounds.bottom - 1);
      expect(cursorAtBottom.y).toBeGreaterThan(bounds.top);
      expect(cursorAtBottom.y).toBeLessThan(bounds.bottom);

      const transcriptTopBefore = bottomScreen[0];
      const wheelX = 10;
      const wheelY = bounds.top + 2;

      const writes: string[] = [];
      const origWrite = vt.write.bind(vt);
      vt.write = (chunk: string) => {
        writes.push(chunk);
        origWrite(chunk);
      };

      for (let step = 0; step < 3; step++) {
        sendWheel(vt, wheelX, wheelY, false);
      }
      const midScreen = await settle(vt, (s) => !s.some((r) => r.includes('row-14 content')));
      expect(midScreen.some((r) => r.includes('row-08 content'))).toBe(true);
      expect(midScreen[0]).toBe(transcriptTopBefore);
      expect(writes.join('')).toContain('\u001B[?25l');

      for (let step = 0; step < 10; step++) {
        sendWheel(vt, wheelX, wheelY, false);
      }
      const topEditorScreen = await settle(vt, (s) => s.some((r) => r.includes('row-00 content')));
      expect(topEditorScreen[bounds.top + 1]).toContain('row-00 content');

      sendWheel(vt, wheelX, wheelY, false);
      const chainedScreen = await settle(vt, (s) => s[0] !== topEditorScreen[0]);
      expect(chainedScreen[0]).not.toBe(topEditorScreen[0]);

      writes.length = 0;
      for (let step = 0; step < 12; step++) {
        sendWheel(vt, wheelX, wheelY, true);
      }
      const scrolledBack = await settle(vt, (s) => s.some((r) => r.includes('row-14 content')));
      expect(scrolledBack[bounds.top + 1]).toContain('row-09 content');
      expect(writes.join('')).toContain('\u001B[?25h');
      expect(vt.getCursorPosition()).toEqual(cursorAtBottom);
    } finally {
      harness.stop();
    }
  });

  it('supports click positioning, double-click word select, clean drag-copy without prompt or borders, and Ctrl+C/Ctrl+X/Select-All', async () => {
    const harness = await startDomEditor({ width: 60, height: 16, copyOnSelect: true });
    try {
      const { vt, editor } = harness;
      const onCtrlC = vi.fn();
      const onEscape = vi.fn();
      editor.onCtrlC = onCtrlC;
      editor.onEscape = onEscape;

      vt.sendInput('alpha beta\ngamma');
      const screen = await settle(vt, (s) => s.some((r) => r.includes('gamma')));
      const bounds = editorBounds(screen);
      const firstRow = bounds.top + 1;
      const secondRow = bounds.top + 2;
      const alphaX = screen[firstRow]!.indexOf('alpha');
      const betaX = screen[firstRow]!.indexOf('beta');

      sendClick(vt, alphaX + 2, firstRow);
      await vt.waitForRender();
      expect(editor.getCursor()).toEqual({ line: 0, col: 2 });

      copiedTexts.length = 0;
      sendClick(vt, betaX + 1, firstRow);
      sendClick(vt, betaX + 1, firstRow);
      await vt.waitForRender();
      expect(copiedTexts.at(-1)).toBe('beta');

      copiedTexts.length = 0;
      const promptX = screen[firstRow]!.indexOf('>');
      const gammaEndX = screen[secondRow]!.indexOf('gamma') + 5;
      sendDrag(vt, promptX, firstRow, gammaEndX, secondRow);
      await vt.waitForRender();
      expect(copiedTexts).toEqual(['alpha beta\ngamma']);
      expect(copiedTexts[0]).not.toContain('>');
      expect(copiedTexts[0]).not.toContain('│');

      copiedTexts.length = 0;
      vt.sendInput('\u0003');
      await vt.waitForRender();
      expect(copiedTexts).toEqual(['alpha beta\ngamma']);
      expect(editor.getText()).toBe('alpha beta\ngamma');
      expect(onCtrlC).not.toHaveBeenCalled();

      vt.sendInput('\u001B');
      await vt.waitForRender();
      const selected = (): boolean[] => [
        vt.getCell(alphaX, firstRow).inverse,
        vt.getCell(betaX + 3, firstRow).inverse,
        vt.getCell(gammaEndX - 1, secondRow).inverse,
      ];
      expect(onEscape).toHaveBeenCalledOnce();
      expect(selected()).toEqual([true, true, true]);

      sendClick(vt, alphaX + 2, firstRow);
      await vt.waitForRender();
      expect(selected()).toEqual([false, false, false]);

      vt.sendInput('\u0003');
      await vt.waitForRender();
      expect(onCtrlC).toHaveBeenCalledOnce();

      copiedTexts.length = 0;
      vt.sendInput('\u001B[97;6u');
      await vt.waitForRender();
      expect(selected()).toEqual([true, true, true]);

      vt.sendInput('\u0018');
      await settle(vt, () => editor.getText() === '');
      expect(copiedTexts).toEqual(['alpha beta\ngamma']);
      expect(editor.getText()).toBe('');

      vt.sendInput('\u001B[122;9u');
      await settle(vt, () => editor.getText() === 'alpha beta\ngamma');
      expect(editor.getText()).toBe('alpha beta\ngamma');
    } finally {
      harness.stop();
    }
  });

  it('folds a large paste into a single unit with undo/redo, copy expansion, Ctrl+V expansion, submit, and Ctrl+G roundtrip', async () => {
    const harness = await startDomEditor({ width: 60, height: 18, copyOnSelect: false });
    try {
      const { vt, editor, state } = harness;
      const submitted: Array<{ text: string; key: string }> = [];
      editor.onSubmit = (text) => {
        submitted.push({ text, key: editor.submitKey });
      };

      vt.sendInput('Check ');
      const fifteenLines = Array.from({ length: 15 }, (_, i) => `code line ${String(i + 1)}`).join('\n');
      vt.sendInput(`${PASTE_START}${fifteenLines}${PASTE_END}`);
      vt.sendInput(' end');

      await settle(vt, (s) => s.some((r) => r.includes('[paste #1 +15 lines] end')));
      expect(editor.getText()).toBe('Check [paste #1 +15 lines] end');
      expect(editor.getExpandedText()).toBe(`Check ${fifteenLines} end`);

      for (let i = 0; i < 4; i++) vt.sendInput('\u001B[D');
      await vt.waitForRender();
      const afterMarkerCol = 'Check [paste #1 +15 lines]'.length;
      expect(editor.getCursor()).toEqual({ line: 0, col: afterMarkerCol });

      vt.sendInput('\u001B[D');
      await vt.waitForRender();
      expect(editor.getCursor()).toEqual({ line: 0, col: 'Check '.length });

      vt.sendInput('\u001B[C');
      await vt.waitForRender();
      expect(editor.getCursor()).toEqual({ line: 0, col: afterMarkerCol });

      copiedTexts.length = 0;
      vt.sendInput('\u001B[97;9u');
      vt.sendInput('\u0003');
      await vt.waitForRender();
      expect(copiedTexts).toEqual([`Check ${fifteenLines} end`]);

      vt.sendInput('\u001B[C');
      for (let i = 0; i < 4; i++) vt.sendInput('\u001B[D');
      vt.sendInput('\u007F');
      await settle(vt, () => editor.getText() === 'Check  end');
      expect(editor.getExpandedText()).toBe('Check  end');

      vt.sendInput('\u001Bz');
      await settle(vt, () => editor.getText() === 'Check [paste #1 +15 lines] end');
      expect(editor.getExpandedText()).toBe(`Check ${fifteenLines} end`);

      vt.sendInput('\u001BZ');
      await settle(vt, () => editor.getText() === 'Check  end');
      expect(editor.getExpandedText()).toBe('Check  end');

      vt.sendInput('\u001F');
      await settle(vt, () => editor.getText() === 'Check [paste #1 +15 lines] end');
      expect(editor.getExpandedText()).toBe(`Check ${fifteenLines} end`);

      vt.sendInput('\u001B[46;5u');
      await settle(vt, () => editor.getText() === 'Check  end');

      vt.sendInput('\u001B[122;9u');
      await settle(vt, () => editor.getText() === 'Check [paste #1 +15 lines] end');
      expect(editor.getExpandedText()).toBe(`Check ${fifteenLines} end`);

      const seedForExternal = editor.getExpandedText();
      expect(seedForExternal).toBe(`Check ${fifteenLines} end`);
      state.ui.stop({ preserveScreen: true });
      editor.setText(`${seedForExternal}\nedited in external editor`);
      state.ui.start();
      state.ui.setFocus(editor);
      state.ui.requestRender(true);
      await settle(vt, (s) => s.some((r) => r.includes('edited in external editor')));
      expect(editor.getText()).toContain('edited in external editor');

      editor.setText('');
      vt.sendInput(`${PASTE_START}${fifteenLines}${PASTE_END}`);
      await settle(vt, () => editor.getText() === '[paste #1 +15 lines]');

      const pasteKey = process.platform === 'win32' ? '\u001Bv' : '\u0016';
      vt.sendInput(pasteKey);
      await settle(vt, () => editor.getText() === fifteenLines);
      expect(editor.getText()).toBe(fifteenLines);

      vt.sendInput('\u001F');
      await settle(vt, () => editor.getText() === '[paste #1 +15 lines]');
      expect(editor.getExpandedText()).toBe(fifteenLines);

      vt.sendInput('\u001B[13;5u');
      await settle(vt, () => editor.getText() === '');
      expect(submitted).toEqual([{ text: fifteenLines, key: 'mod-enter' }]);
    } finally {
      harness.stop();
    }
  });

  it.each([
    { frame: 16, shown: true },
    { frame: 15, shown: false },
  ])('draws the Chinese shell label on a $frame-column frame: $shown', async ({ frame, shown }) => {
    setLocale('zh');
    const { vt, editor, stop } = await startDomEditor({ width: frame + 2 * CHROME_GUTTER });
    try {
      vt.sendInput('!');
      await settle(vt, (screen) => screen.some((row) => row.includes('│ !')));
      expect(editor.inputMode).toBe('bash');
      expect(rows(vt).some((row) => row.includes('Shell 模式'))).toBe(shown);
    } finally {
      stop();
    }
  });

  it('renders slash/skill syntax marks, ghost hints, predictions, bash chrome, connectors, opacity fade, and history', async () => {
    const harness = await startDomEditor({ width: 64, height: 18, showHardwareCursor: false });
    try {
      const { vt, editor, state } = harness;
      const disposeFocusTracking = installTerminalFocusTracking(state);
      try {
        editor.setSkillCommandNames(new Set(['skill:review']));
        editor.setArgumentHints(new Map([['find', '[query]']]));

        editor.setPromptPrediction('predicted follow-up prompt');
        editor.setPromptPredictionPlaceholder(() => editor.getPromptPrediction());
        state.ui.requestRender();
        await settle(vt, (s) => s.some((r) => r.includes('predicted follow-up prompt')));

        expect(editor.acceptPromptPrediction()).toBe(true);
        await settle(vt, () => editor.getText() === 'predicted follow-up prompt');
        editor.setText('');
        await vt.waitForRender();

        vt.sendInput('/find');
        const hintScreen = await settle(vt, (s) => s.some((r) => r.includes('/find [query]')));
        const hintRow = hintScreen.findIndex((r) => r.includes('/find [query]'));
        const slashCol = hintScreen[hintRow]!.indexOf('/find');
        const primaryHex = Number.parseInt(darkColors.primary.slice(1), 16);
        expect(vt.getCell(slashCol, hintRow).fg).toBe(primaryHex);
        expect(vt.getCell(slashCol, hintRow).bold).toBe(true);

        editor.setText('/goal next manage\nuse /skill:review here');
        const skillScreen = await settle(vt, (s) => s.some((r) => r.includes('/skill:review')));
        const goalRow = skillScreen.findIndex((r) => r.includes('/goal next manage'));
        const manageCol = skillScreen[goalRow]!.indexOf('manage');
        expect(vt.getCell(manageCol, goalRow).fg).toBe(primaryHex);
        expect(vt.getCell(manageCol, goalRow).bold).toBe(true);
        const skillRow = skillScreen.findIndex((r) => r.includes('/skill:review'));
        const skillCol = skillScreen[skillRow]!.indexOf('/skill:review');
        expect(vt.getCell(skillCol, skillRow).fg).toBe(primaryHex);

        editor.setText('');
        await vt.waitForRender();
        vt.sendInput('!');
        const bashScreen = await settle(vt, (s) => s.some((r) => r.includes('! shell mode')));
        expect(editor.inputMode).toBe('bash');
        const bashBounds = editorBounds(bashScreen);
        expect(bashScreen[bashBounds.top]).toContain('! shell mode');
        expect(bashScreen[bashBounds.top + 1]).toContain(' ! ');

        vt.sendInput('\u007F');
        await settle(vt, (s) => !s.some((r) => r.includes('! shell mode')));
        expect(editor.inputMode).toBe('prompt');

        editor.connectedAbove = true;
        editor.borderHighlighted = false;
        state.ui.requestRender();
        const connectedScreen = await settle(vt, (s) => s.some((r) => r.includes('├')));
        const connBounds = editorBounds(connectedScreen);
        expect(connectedScreen[connBounds.top]!.trim()).toMatch(/^├─+┤$/);
        editor.connectedAbove = false;

        editor.setText('focus check');
        const focusedScreen = await settle(vt, (s) => s.some((r) => r.includes('focus check')));
        const focusRow = focusedScreen.findIndex((r) => r.includes('focus check'));
        const cursorCol = focusedScreen[focusRow]!.indexOf('focus check') + 'focus check'.length;
        expect(vt.getCell(cursorCol, focusRow).inverse).toBe(true);
        const isFaded = (): boolean => vt.getCell(cursorCol - 1, focusRow).dim;
        expect(isFaded()).toBe(false);

        vt.sendInput(TERMINAL_FOCUS_OUT);
        await settle(vt, () => !vt.getCell(cursorCol, focusRow).inverse);
        expect(editor.terminalFocused).toBe(false);
        expect(isFaded()).toBe(true);

        vt.sendInput(TERMINAL_FOCUS_IN);
        await settle(vt, () => vt.getCell(cursorCol, focusRow).inverse);
        expect(editor.terminalFocused).toBe(true);
        expect(isFaded()).toBe(false);

        editor.setText('');
        editor.addToHistory('first history');
        editor.addToHistory('second\nmultiline');
        await vt.waitForRender();

        vt.sendInput('\u001B[A');
        await settle(vt, () => editor.getText() === 'second\nmultiline');
        expect(editor.getCursor()).toEqual({ line: 0, col: 0 });

        vt.sendInput('\u001B[B');
        await vt.waitForRender();
        expect(editor.getCursor().line).toBe(1);

        vt.sendInput('\u001B[B');
        await settle(vt, () => editor.getText() === '');

        vt.sendInput('x');
        expect(editor.getText()).toBe('x');
      } finally {
        disposeFocusTracking();
      }
    } finally {
      harness.stop();
    }
  });

  it('preserves legacy TuiAltScreen and TuiMainScreen render and input behavior without regression', async () => {
    for (const mode of ['alt', 'main'] as const) {
      const vt = new VirtualTerminal(50, 12);
      const ui = mode === 'alt' ? new TuiAltScreen(vt) : new TuiMainScreen(vt);
      if (ui instanceof TuiDomScreen) continue;
      const editor = new CustomEditor(ui);
      if (ui instanceof TuiAltScreen) {
        const root = new VStack();
        root.addChild(editor);
        ui.setLayoutRoot(root);
      } else {
        ui.addChild(editor);
      }
      ui.setFocus(editor);
      ui.start();
      await vt.waitForRender();

      vt.sendInput('/help');
      await vt.waitForRender();
      expect(editor.getText()).toBe('/help');
      const rendered = editor.render(50).join('\n');
      expect(rendered).toContain('╭');
      expect(rendered).toContain('> ');
      expect(rendered).toContain('/help');

      const onUndo = vi.fn();
      editor.onUndo = onUndo;
      vt.sendInput('\u001Bz');
      vt.sendInput('\u001B[122;9u');
      expect(editor.getText()).toBe('/help');
      expect(onUndo).not.toHaveBeenCalled();
      vt.sendInput('\u001F');
      expect(editor.getText()).toBe('');
      expect(onUndo).toHaveBeenCalledTimes(1);
      ui.stop();
    }
  });

  it('synchronizes text, cursor, undo stack, and layout effects cleanly across fullscreen TuiDomScreen <-> regular TuiMainScreen switches', async () => {
    const harness = await startDomEditor({ width: 64, height: 18, showHardwareCursor: true });
    try {
      const { vt, state } = harness;
      harness.editor.setArgumentHints(new Map([['find', '[query]']]));

      vt.sendInput('hello');
      await settle(vt, (s) => s.some((r) => r.includes('hello')));
      expect(harness.editor.getText()).toBe('hello');

      const { result: toRegular, editor: regular } = switchMode(harness, 'regular');
      expect(toRegular).toEqual({ status: 'switched', from: 'fullscreen', to: 'regular' });
      expect(state.ui).toBeInstanceOf(TuiMainScreen);
      expect(regular.getText()).toBe('hello');
      expect(regular.getCursor()).toEqual({ line: 0, col: 5 });

      vt.sendInput('\u001B[D');
      expect(regular.getCursor()).toEqual({ line: 0, col: 4 });
      const regularRendered = regular.render(64).join('\n');
      expect(regularRendered).toContain('hell');
      expect(regular.getCursor()).toEqual({ line: 0, col: 4 });

      vt.sendInput('\u001B[C');
      vt.sendInput(' world');
      expect(regular.getText()).toBe('hello world');
      expect(regular.getCursor()).toEqual({ line: 0, col: 11 });

      vt.sendInput('\u001F');
      expect(regular.getText()).toBe('hello');

      vt.sendInput('\u001F');
      expect(regular.getText()).toBe('hello');

      regular.setText('');
      vt.sendInput('resumed draft');
      for (let i = 0; i < 5; i++) vt.sendInput('\u001B[D');
      expect(regular.getText()).toBe('resumed draft');
      expect(regular.getCursor()).toEqual({ line: 0, col: 8 });

      const { result: toFullscreen, editor } = switchMode(harness, 'fullscreen');
      expect(toFullscreen).toEqual({ status: 'switched', from: 'regular', to: 'fullscreen' });
      expect(state.ui).toBeInstanceOf(TuiDomScreen);
      await settle(vt, (s) => s.some((r) => r.includes('resumed draft')));

      expect(editor.getText()).toBe('resumed draft');
      expect(editor.getCursor()).toEqual({ line: 0, col: 8 });

      vt.sendInput('NEW ');
      await settle(vt, (s) => s.some((r) => r.includes('resumed NEW draft')));
      expect(editor.getText()).toBe('resumed NEW draft');

      editor.setText('');
      await vt.waitForRender();
      vt.sendInput('/find');
      await settle(vt, (s) => s.some((r) => r.includes('/find [query]')));
    } finally {
      harness.stop();
    }
  });

  it.each([
    { shape: 'one row', entry: 'short entry', rowCount: 1 },
    { shape: 'one row that is exactly full', entry: 'a'.repeat(FULL_ROW), rowCount: 1 },
    { shape: 'one character more than a full row', entry: 'a'.repeat(FULL_ROW + 1), rowCount: 2 },
    { shape: 'a long line that soft wraps', entry: 'word '.repeat(30).trim(), rowCount: 3 },
    { shape: 'two full rows', entry: `${'a'.repeat(FULL_ROW)}\n${'b'.repeat(FULL_ROW)}`, rowCount: 2 },
    { shape: 'blank lines between the first and the last', entry: 'top\n\n\nend', rowCount: 4 },
  ])('browses the history only from the first and the last row: $shape', async ({ entry, rowCount }) => {
    const harness = await startDomEditor();
    try {
      const { vt, editor } = harness;
      editor.addToHistory('older entry');
      editor.addToHistory(entry);
      const pressAndRead = async (key: string): Promise<string> => {
        vt.sendInput(key);
        await vt.waitForRender();
        return editor.getText();
      };
      const others = Array<string>(rowCount - 1).fill(entry);

      expect(await pressAndRead(UP)).toBe(entry);
      const { top, bottom } = editorBounds(rows(vt));
      expect(bottom - top - 1).toBe(rowCount);

      for (const text of [...others, '']) expect(await pressAndRead(DOWN)).toBe(text);

      expect(await pressAndRead(UP)).toBe(entry);
      for (const text of others) expect(await pressAndRead(DOWN)).toBe(text);
      for (const text of [...others, 'older entry']) expect(await pressAndRead(UP)).toBe(text);
    } finally {
      harness.stop();
    }
  });

  it.each([
    { keys: 'Ctrl+- and Ctrl+.', undo: '\u001F', redo: '\u001B[46;5u' },
    { keys: 'Cmd+Z and Cmd+Shift+Z', undo: '\u001B[122;9u', redo: '\u001B[122;10u' },
    { keys: 'Alt+Z and Alt+Shift+Z', undo: '\u001Bz', redo: '\u001BZ' },
  ])('undoes and redoes the same with $keys, also behind a folded paste and the history', async ({ undo, redo }) => {
    const harness = await startDomEditor();
    try {
      const { vt, editor } = harness;
      let undone = 0;
      editor.onUndo = () => {
        undone += 1;
      };
      editor.addToHistory('older entry');
      editor.addToHistory('recent entry');
      const pressAndRead = async (key: string): Promise<string> => {
        vt.sendInput(key);
        await vt.waitForRender();
        return editor.getText();
      };
      const pasted = Array.from({ length: 12 }, (_, line) => `line ${String(line)}`).join('\n');
      const marker = '[paste #1 +12 lines]';

      vt.sendInput('draft ');
      expect(await pressAndRead(`${PASTE_START}${pasted}${PASTE_END}`)).toBe(`draft ${marker}`);

      expect(await pressAndRead(undo)).toBe('draft ');
      expect(await pressAndRead(redo)).toBe(`draft ${marker}`);
      expect(editor.getExpandedText()).toBe(`draft ${pasted}`);
      expect(await pressAndRead(redo)).toBe(`draft ${marker}`);

      vt.sendInput(UP);
      expect(await pressAndRead(UP)).toBe('recent entry');
      expect(await pressAndRead(redo)).toBe('recent entry');
      expect(await pressAndRead(UP)).toBe('older entry');
      expect(await pressAndRead(undo)).toBe(`draft ${marker}`);
      expect(editor.getExpandedText()).toBe(`draft ${pasted}`);

      expect(await pressAndRead(UP)).toBe('recent entry');
      expect(await pressAndRead(DOWN)).toBe(`draft ${marker}`);
      expect(await pressAndRead(redo)).toBe(`draft ${marker}`);
      expect(await pressAndRead(undo)).toBe('draft ');
      expect(await pressAndRead(undo)).toBe('draft');
      expect(await pressAndRead(redo)).toBe('draft ');
      expect(await pressAndRead(redo)).toBe(`draft ${marker}`);
      expect(editor.getExpandedText()).toBe(`draft ${pasted}`);
      expect(undone).toBe(4);
    } finally {
      harness.stop();
    }
  });

  it.each([
    ['Backspace', { plain: '\u007F', shifted: '\u001B[127;2u' }, END_KEY, 'ab'],
    ['Delete', { plain: '\u001B[3~', shifted: '\u001B[3;2~' }, HOME_KEY, 'ba'],
  ])('deletes with Shift+%s as without Shift, along with the undo steps, the menu and history', async (_, keys, edge, left) => {
    const trace = async (key: string): Promise<unknown[]> => {
      const harness = await startDomEditor();
      try {
        const { vt, editor } = harness;
        const seen: unknown[] = [];
        const press = async (...sequences: string[]): Promise<void> => {
          for (const sequence of sequences) vt.sendInput(sequence);
          await vt.waitForRender();
          seen.push([editor.getText(), editor.getCursor()]);
        };

        await press('ab👍🏽ba', edge);
        await press(key, key, key);
        await press('\u001B[45;5u');
        await press('\u001B[45;5u');

        editor.setText('');
        await press('/gox', edge === END_KEY ? '' : '\u001B[D', '\u001B');
        expect(editor.isShowingAutocomplete()).toBe(false);
        await press(key);
        await vi.waitFor(() => {
          expect(editor.isShowingAutocomplete()).toBe(true);
        });

        editor.setText('');
        editor.addToHistory('older');
        editor.addToHistory('newer');
        await press(UP);
        await press(edge, key);
        await press(HOME_KEY, UP);
        await press(END_KEY, DOWN);
        return seen;
      } finally {
        harness.stop();
      }
    };

    const plain = await trace(keys.plain);
    expect(plain[1]).toEqual([left, { line: 0, col: edge === END_KEY ? 2 : 0 }]);
    expect(await trace(keys.shifted)).toEqual(plain);
  });

  it('keeps the lines of a paste whose newlines tmux wrote as key codes', async () => {
    const harness = await startDomEditor();
    try {
      harness.vt.sendInput(`${PASTE_START}one\u001B[106;5utwo\r\n\u001B[105;5uthree${PASTE_END}`);
      await settle(harness.vt, (screen) => screen.some((row) => row.includes('three')));
      expect(harness.editor.getText()).toBe('one\ntwo\n    three');
    } finally {
      harness.stop();
    }
  });

  it('preserves folded paste expansions across history browsing and synchronizes completed text before notifying onChange', async () => {
    const harness = await startDomEditor({ width: 60, height: 18 });
    try {
      const { vt, editor } = harness;
      editor.addToHistory('older command');
      editor.addToHistory('recent command');

      const observedOnChanges: Array<{ arg: string; text: string }> = [];
      editor.onChange = (arg) => {
        observedOnChanges.push({ arg, text: editor.getText() });
      };

      vt.sendInput('/go');
      await settle(vt, (s) => s.some((r) => r.includes('/goal')));
      observedOnChanges.length = 0;

      vt.sendInput('\t');
      await settle(vt, (s) => s.some((r) => r.includes('/goal ')));
      expect(observedOnChanges.length).toBeGreaterThan(0);
      expect(observedOnChanges[0]).toEqual({ arg: '/goal ', text: '/goal ' });

      editor.setText('');
      await vt.waitForRender();

      const twelveLines = Array.from({ length: 12 }, (_, idx) => `pasted-line-${String(idx + 1)}`).join('\n');
      vt.sendInput('prefix ');
      vt.sendInput(`${PASTE_START}${twelveLines}${PASTE_END}`);
      await settle(vt, (s) => s.some((r) => r.includes('[paste #1 +12 lines]')));
      expect(editor.getExpandedText()).toBe(`prefix ${twelveLines}`);

      vt.sendInput('\u001B[A');
      vt.sendInput('\u001B[A');
      await settle(vt, (s) => s.some((r) => r.includes('recent command')));
      expect(editor.getText()).toBe('recent command');
      expect(editor.getExpandedText()).toBe('recent command');

      vt.sendInput('\u001B[A');
      await settle(vt, (s) => s.some((r) => r.includes('older command')));
      expect(editor.getText()).toBe('older command');

      vt.sendInput('\u001B[B');
      await settle(vt, (s) => s.some((r) => r.includes('recent command')));
      vt.sendInput('\u001B[B');
      await settle(vt, (s) => s.some((r) => r.includes('[paste #1 +12 lines]')));

      expect(editor.getText()).toBe('prefix [paste #1 +12 lines]');
      expect(editor.getExpandedText()).toBe(`prefix ${twelveLines}`);

      vt.sendInput('\u001BZ');
      expect(editor.getText()).toBe('prefix [paste #1 +12 lines]');

      vt.sendInput('\u001Bz');
      await settle(vt, (s) => !s.some((r) => r.includes('[paste #1 +12 lines]')));
      expect(editor.getText()).toBe('prefix ');
      vt.sendInput('\u001BZ');
      await settle(vt, (s) => s.some((r) => r.includes('[paste #1 +12 lines]')));
      expect(editor.getExpandedText()).toBe(`prefix ${twelveLines}`);
      vt.sendInput('\u001BZ');
      expect(editor.getText()).toBe('prefix [paste #1 +12 lines]');

      vt.sendInput('\u001B[A');
      await settle(vt, (s) => s.some((r) => r.includes('recent command')));
      vt.sendInput('\u001B[A');
      await settle(vt, (s) => s.some((r) => r.includes('older command')));
      vt.sendInput('\u001Bz');
      await settle(vt, (s) => s.some((r) => r.includes('[paste #1 +12 lines]')));
      expect(editor.getText()).toBe('prefix [paste #1 +12 lines]');
      expect(editor.getExpandedText()).toBe(`prefix ${twelveLines}`);

      vt.sendInput('\u001B[A');
      await settle(vt, (s) => s.some((r) => r.includes('recent command')));
      editor.clearHistory();
      await settle(vt, (s) => s.some((r) => r.includes('[paste #1 +12 lines]')));
      expect(editor.getText()).toBe('prefix [paste #1 +12 lines]');
      expect(editor.getExpandedText()).toBe(`prefix ${twelveLines}`);
      vt.sendInput('\u001Bz');
      await settle(vt, (s) => !s.some((r) => r.includes('[paste #1 +12 lines]')));
      expect(editor.getText()).toBe('prefix ');
      vt.sendInput('\u001BZ');
      await settle(vt, (s) => s.some((r) => r.includes('[paste #1 +12 lines]')));
      expect(editor.getExpandedText()).toBe(`prefix ${twelveLines}`);

      editor.setText('');
      await settle(vt, (s) => !s.some((r) => r.includes('[paste #1 +12 lines]')));
      expect(editor.getText()).toBe('');

      vt.sendInput('\u001Bz');
      await settle(vt, (s) => s.some((r) => r.includes('[paste #1 +12 lines]')));
      expect(editor.getText()).toBe('prefix [paste #1 +12 lines]');
      expect(editor.getExpandedText()).toBe(`prefix ${twelveLines}`);

      vt.sendInput('\u0005');
      vt.sendInput('\u0015');
      await settle(vt, (s) => !s.some((r) => r.includes('[paste #1 +12 lines]')));
      expect(editor.getText()).toBe('');

      vt.sendInput('\u0019');
      await settle(vt, (s) => s.some((r) => r.includes('[paste #1 +12 lines]')));
      expect(editor.getText()).toBe('prefix [paste #1 +12 lines]');
      expect(editor.getExpandedText()).toBe(`prefix ${twelveLines}`);

      const submitted: string[] = [];
      editor.onSubmit = (value) => submitted.push(value);
      vt.sendInput('\r');
      await vt.waitForRender();
      expect(submitted).toEqual([`prefix ${twelveLines}`]);
    } finally {
      harness.stop();
    }
  });
});

const LEFT = '\u001B[D';
const RIGHT = '\u001B[C';
const SHIFT_LEFT = '\u001B[1;2D';
const BACKSPACE = '\u007F';
const DELETE = '\u001B[3~';
const LINE_START = '\u0001';
const LINE_END = '\u0005';
const CUT = '\u0018';
const KILL_TO_LINE_START = '\u0015';
const YANK = '\u0019';
const JUMP_FORWARD = '\u001D';
const UNDO = '\u001F';
const REDO = '\u001B[46;5u';
const ENTER = '\r';

const colorNumber = (hex: string): number => Number.parseInt(hex.slice(1), 16);

function locate(vt: VirtualTerminal, text: string): { x: number; y: number } {
  const screen = rows(vt);
  const y = screen.findLastIndex((row) => row.includes(text));
  return { x: screen[y]?.indexOf(text) ?? -1, y };
}

async function expectTokenStyle(vt: VirtualTerminal, text: string, hex: string): Promise<void> {
  await settle(vt, (screen) => screen.some((row) => row.includes(text)));
  await vt.waitForRender();
  const { x, y } = locate(vt, text);
  const looks = Array.from(text, (_, i) => {
    const { fg, bold } = vt.getCell(x + i, y);
    return { fg, bold };
  });
  expect(looks).toEqual(Array.from(text, () => ({ fg: colorNumber(hex), bold: true })));
}

async function expectOneUnit({ vt, editor }: DomHarness, unit: string): Promise<void> {
  await expectTokenStyle(vt, unit, currentTheme.palette.primary);
  const { line, col } = editor.getCursor();
  const text = editor.getLines()[line] ?? '';
  const start = text.indexOf(unit);
  const end = start + unit.length;
  expect(start).toBeGreaterThanOrEqual(0);
  vt.sendInput(LINE_END);
  for (let at = text.length; at > end; at--) vt.sendInput(LEFT);
  const stops = [editor.getCursor().col];
  vt.sendInput(LEFT);
  stops.push(editor.getCursor().col);
  vt.sendInput(RIGHT);
  stops.push(editor.getCursor().col);
  expect(stops).toEqual([end, start, end]);
  vt.sendInput(LINE_START);
  for (let at = 0; at < start; at++) vt.sendInput(RIGHT);
  for (let steps = 0; steps < text.length && editor.getCursor().col < col; steps++) vt.sendInput(RIGHT);
}

const MEDIA = [
  {
    kind: 'image',
    attach: (state: TUIState) =>
      state.imageStore.addImage(new Uint8Array([1, 2, 3]), 'image/png', 80, 60).placeholder,
    placeholder: '[image #1 (80×60)]',
    part: { type: 'image_url', imageUrl: { url: 'data:image/png;base64,AQID' } },
  },
  {
    kind: 'video',
    attach: (state: TUIState) => {
      const video = state.imageStore.addVideo('video/mp4', '/tmp/clip.mp4');
      video.fileId = 'file-video';
      return video.placeholder;
    },
    placeholder: '[video #1 clip.mp4]',
    part: { type: 'video_url', videoUrl: { url: 'kimi-file://file-video' } },
  },
] as const;

describe.each(MEDIA)('$kind placeholder in the composer', ({ kind, attach, placeholder, part }) => {
  const previousLevel = chalk.level;
  let harness: DomHarness;

  beforeEach(async () => {
    chalk.level = 3;
    currentTheme.setPalette(darkColors);
    copiedTexts.length = 0;
    harness = await startDomEditor({ width: 64, height: 18, copyOnSelect: false });
    harness.editor.setDisablePasteBurst(true);
  });

  afterEach(() => {
    harness.stop();
    chalk.level = previousLevel;
    currentTheme.setPalette(darkColors);
  });

  async function draftWithAttachment(before = 'see ', after = ' now'): Promise<string> {
    const { vt, editor, state } = harness;
    vt.sendInput(before);
    editor.insertTextAtCursor(attach(state));
    if (after !== '') vt.sendInput(after);
    const text = `${before}${placeholder}${after}`;
    expect(editor.getText()).toBe(text);
    await settle(vt, (screen) => screen.some((row) => row.includes(text)));
    return text;
  }

  it('is removed by one Backspace or one Delete and stepped over by one arrow press', async () => {
    const { vt, editor } = harness;
    await draftWithAttachment();
    await expectOneUnit(harness, placeholder);

    vt.sendInput(LINE_END);
    for (let i = 0; i < ' now'.length; i++) vt.sendInput(LEFT);
    vt.sendInput(BACKSPACE);
    expect(editor.getText()).toBe('see  now');

    vt.sendInput(UNDO);
    vt.sendInput(LINE_START);
    for (let i = 0; i < 'see '.length; i++) vt.sendInput(RIGHT);
    vt.sendInput(DELETE);
    expect(editor.getText()).toBe('see  now');
  });

  it('puts a click on the nearer end', async () => {
    const { vt, editor } = harness;
    await draftWithAttachment();
    const { x, y } = locate(vt, placeholder);
    const start = 'see '.length;
    const landed = Array.from(placeholder, (_, i) => {
      sendClick(vt, x - 'see '.length, y);
      sendClick(vt, x + i, y);
      return editor.getCursor().col;
    });
    const half = Math.ceil(placeholder.length / 2);
    expect(landed).toEqual([
      ...Array.from({ length: half }, () => start),
      ...Array.from({ length: placeholder.length - half }, () => start + placeholder.length),
    ]);
  });

  it('is selected, copied and cut as a whole, and is still one unit when pasted back', async () => {
    const { vt, editor } = harness;
    await draftWithAttachment();
    const { x, y } = locate(vt, placeholder);
    sendClick(vt, x + 3, y);
    sendClick(vt, x + 3, y);
    vt.sendInput('\u0003');
    expect(copiedTexts).toEqual([placeholder]);

    vt.sendInput(LINE_END);
    for (let i = 0; i < ' now'.length; i++) vt.sendInput(LEFT);
    vt.sendInput(SHIFT_LEFT);
    vt.sendInput(CUT);
    expect(copiedTexts).toEqual([placeholder, placeholder]);
    expect(editor.getText()).toBe('see  now');

    vt.sendInput(`${PASTE_START}${placeholder}${PASTE_END}`);
    expect(editor.getText()).toBe(`see ${placeholder} now`);
    await expectOneUnit(harness, placeholder);
  });

  it('looks like a command in the composer and follows a theme switch', async () => {
    const { vt, editor, state } = harness;
    editor.setSkillCommandNames(new Set(['skill:review']));
    vt.sendInput('/skill:review ');
    editor.insertTextAtCursor(attach(state));
    await expectTokenStyle(vt, '/skill:review', darkColors.primary);
    await expectTokenStyle(vt, placeholder, darkColors.primary);

    currentTheme.setPalette(lightColors);
    state.ui.requestRender();
    await vt.waitForRender();
    await expectTokenStyle(vt, '/skill:review', lightColors.primary);
    await expectTokenStyle(vt, placeholder, lightColors.primary);
  });

  it('stays plain text when no such attachment exists', async () => {
    const { vt, editor, state } = harness;
    vt.sendInput(placeholder);
    const other = kind === 'image' ? '[video #1 clip.mp4]' : '[image #1 (80×60)]';
    const expectPlain = async (text: string): Promise<void> => {
      await settle(vt, (screen) => screen.some((row) => row.includes(text)));
      const { x, y } = locate(vt, text);
      expect(vt.getCell(x + 1, y).bold).toBe(false);
      expect(vt.getCell(x + 1, y).fg).not.toBe(colorNumber(darkColors.primary));
      vt.sendInput(BACKSPACE);
      expect(editor.getText()).toBe(text.slice(0, -1));
    };
    await expectPlain(placeholder);

    editor.setText('');
    attach(state);
    vt.sendInput(other);
    await expectPlain(other);
  });

  it('stays one unit through undo, redo and a kill followed by a yank', async () => {
    const { vt, editor } = harness;
    const text = await draftWithAttachment();
    vt.sendInput(LINE_END);
    for (let i = 0; i < ' now'.length; i++) vt.sendInput(LEFT);
    vt.sendInput(BACKSPACE);
    vt.sendInput(UNDO);
    expect(editor.getText()).toBe(text);
    await expectOneUnit(harness, placeholder);

    editor.setText('');
    vt.sendInput(UNDO);
    expect(editor.getText()).toBe(text);
    await expectOneUnit(harness, placeholder);
    vt.sendInput(REDO);
    expect(editor.getText()).toBe('');
    vt.sendInput(UNDO);
    await expectOneUnit(harness, placeholder);

    vt.sendInput(LINE_END);
    vt.sendInput(KILL_TO_LINE_START);
    expect(editor.getText()).toBe('');
    vt.sendInput(YANK);
    expect(editor.getText()).toBe(text);
    await expectOneUnit(harness, placeholder);
  });

  it('stays one unit when a sent message, a queued message or an external edit returns to the composer', async () => {
    const { vt, editor, state } = harness;
    const text = await draftWithAttachment();
    editor.onSubmit = (value) => {
      editor.addToHistory(value);
    };
    vt.sendInput(ENTER);
    expect(editor.getText()).toBe('');
    vt.sendInput(UP);
    expect(editor.getText()).toBe(text);
    await expectOneUnit(harness, placeholder);
    vt.sendInput(LINE_END);
    vt.sendInput(DOWN);
    expect(editor.getText()).toBe('');

    editor.setText(text);
    await expectOneUnit(harness, placeholder);

    state.ui.stop({ preserveScreen: true });
    editor.setText(`${text} edited`);
    state.ui.start();
    state.ui.setFocus(editor);
    state.ui.requestRender(true);
    await settle(vt, (screen) => screen.some((row) => row.includes('edited')));
    await expectOneUnit(harness, placeholder);
  });

  it('stays one unit after regular mode and back, and in shell mode', async () => {
    const { vt } = harness;
    await draftWithAttachment();
    switchMode(harness, 'regular');
    vt.sendInput('.');
    const { editor } = switchMode(harness, 'fullscreen');
    vt.sendInput('.');
    harness = { ...harness, editor };
    await settle(vt, (screen) => screen.some((row) => row.includes(' now..')));
    expect(editor.getText()).toBe(`see ${placeholder} now..`);
    await expectOneUnit(harness, placeholder);

    editor.setText('');
    vt.sendInput('!');
    expect(editor.inputMode).toBe('bash');
    vt.sendInput('ls ');
    editor.insertTextAtCursor(placeholder);
    await expectOneUnit(harness, placeholder);
  });

  it('sends the model the same parts as the text says', async () => {
    const { vt, editor, state } = harness;
    const text = await draftWithAttachment();
    const submitted: string[] = [];
    editor.onSubmit = (value) => {
      submitted.push(value);
    };
    vt.sendInput(ENTER);
    expect(submitted).toEqual([text]);
    expect(extractMediaAttachments(submitted[0]!, state.imageStore).parts).toEqual([
      { type: 'text', text: 'see ' },
      part,
      { type: 'text', text: ' now' },
    ]);
  });

  it('keeps drawing when a combining mark follows it', async () => {
    const { vt, editor, state } = harness;
    editor.insertTextAtCursor(`${attach(state)}\u0301`);
    await expectTokenStyle(vt, placeholder.slice(0, -1), darkColors.primary);
    vt.sendInput(BACKSPACE);
    expect(editor.getText()).toBe('');
  });

  it('is skipped by a jump to a character', async () => {
    const { vt, editor } = harness;
    const text = await draftWithAttachment('', ' #tag');
    vt.sendInput(LINE_START);
    vt.sendInput(JUMP_FORWARD);
    vt.sendInput('#');
    expect(editor.getCursor().col).toBe(text.lastIndexOf('#'));
  });
});

describe('draft across a screen switch', () => {
  const pasted = Array.from({ length: 12 }, (_, i) => `line ${String(i + 1)}`).join('\n');
  const folded = '[paste #1 +12 lines]';

  it('keeps the text, caret, folded paste, shell mode and callbacks in both directions', async () => {
    const harness = await startDomEditor({ width: 64, height: 18 });
    try {
      const { vt, state } = harness;
      const onChange = vi.fn();
      const onSubmit = vi.fn();
      Object.assign(state.editor, { onChange, onSubmit });
      vt.sendInput('!cat  end');
      for (let i = 0; i < 4; i++) vt.sendInput(LEFT);
      vt.sendInput(`${PASTE_START}${pasted}${PASTE_END}`);

      for (const mode of ['regular', 'fullscreen', 'regular', 'fullscreen'] as const) {
        onChange.mockClear();
        const { editor } = switchMode(harness, mode);
        expect(onChange).not.toHaveBeenCalled();
        expect(editor.inputMode).toBe('bash');
        expect(editor.getText()).toBe(`cat ${folded} end`);
        expect(editor.getExpandedText()).toBe(`cat ${pasted} end`);
        expect(editor.getCursor()).toEqual({ line: 0, col: `cat ${folded}`.length });
        const screen = await settle(vt, (rows) => rows.some((row) => row.includes(`! cat ${folded} end`)));
        expect(screen.some((row) => row.includes('! shell mode'))).toBe(true);
      }

      vt.sendInput(`${PASTE_START}${pasted}${PASTE_END}`);
      expect(state.editor.getText()).toBe(`cat ${pasted} end`);
      expect(onChange).toHaveBeenLastCalledWith(`cat ${pasted} end`);
      vt.sendInput(ENTER);
      expect(onSubmit).toHaveBeenCalledExactlyOnceWith(`cat ${pasted} end`);
    } finally {
      harness.stop();
    }
  });

  it('starts the undo history anew, and brings the prompt history along', async () => {
    const harness = await startDomEditor();
    try {
      const { vt, state } = harness;
      state.editor.addToHistory('from fullscreen');
      vt.sendInput('typed before');

      switchMode(harness, 'regular');
      vt.sendInput(UNDO);
      expect(state.editor.getText()).toBe('typed before');
      state.editor.addToHistory('from regular');
      vt.sendInput('!');
      vt.sendInput(UNDO);
      expect(state.editor.getText()).toBe('typed before');

      switchMode(harness, 'fullscreen');
      vt.sendInput(UNDO);
      vt.sendInput(REDO);
      expect(state.editor.getText()).toBe('typed before');
      state.editor.setText('');
      const recalled = ['from regular', 'from fullscreen'];
      for (const entry of recalled) {
        vt.sendInput(UP);
        expect(state.editor.getText()).toBe(entry);
      }
    } finally {
      harness.stop();
    }
  });
});

describe('screen stopped without leaving fullscreen first', () => {
  it('prints the input box with the draft', async () => {
    const harness = await startDomEditor();
    const { vt, state } = harness;
    vt.sendInput('unsent draft');
    await settle(vt, (rows) => rows.some((row) => row.includes('│ > unsent draft')));
    state.ui.stop();
    await vt.waitForRender();
    const printed = await settle(vt, (screen) => screen.some((line) => line.includes('test-model')));
    const row = printed.findIndex((line) => line.includes('│ > unsent draft'));
    expect(row).toBeGreaterThan(0);
    expect(printed[row - 1]).toMatch(/╭─+╮/);
    expect(printed[row + 1]).toMatch(/╰─+╯/);
  });
});

describe('typing right after a panel opened', () => {
  it('goes into the panel, and leaves the draft alone', async () => {
    const harness = await startDomEditor({ height: 24 });
    try {
      const { vt, state } = harness;
      vt.sendInput('draft');
      const onDone = vi.fn();
      const panel = new ApiKeyInputDialogComponent('Provider', [], onDone);
      setEditorSlot(state, panel);
      state.ui.setFocus(panel);
      vt.sendInput('typed');
      vt.sendInput(ENTER);
      expect(onDone).toHaveBeenCalledExactlyOnceWith({ kind: 'ok', value: 'typed' });

      setEditorSlot(state, state.editor);
      state.ui.setFocus(state.editor);
      vt.sendInput('!');
      expect(state.editor.getText()).toBe('draft!');
    } finally {
      harness.stop();
    }
  });
});

describe('folded paste in the composer', () => {
  const previousLevel = chalk.level;
  const pasted = Array.from({ length: 15 }, (_, i) => `line ${String(i + 1)}`).join('\n');
  const folded = '[paste #1 +15 lines]';

  beforeEach(() => {
    chalk.level = 3;
    currentTheme.setPalette(darkColors);
  });

  afterEach(() => {
    chalk.level = previousLevel;
    currentTheme.setPalette(darkColors);
  });

  it('looks like a command, also after undo, a yank and a trip through regular mode', async () => {
    const harness = await startDomEditor({ width: 64, height: 18 });
    try {
      const { vt } = harness;
      vt.sendInput('fix ');
      vt.sendInput(`${PASTE_START}${pasted}${PASTE_END}`);
      await expectOneUnit(harness, folded);

      vt.sendInput(BACKSPACE);
      vt.sendInput(UNDO);
      await expectOneUnit(harness, folded);

      vt.sendInput(LINE_END);
      vt.sendInput(KILL_TO_LINE_START);
      vt.sendInput(YANK);
      await expectOneUnit(harness, folded);

      switchMode(harness, 'regular');
      vt.sendInput('.');
      const { editor } = switchMode(harness, 'fullscreen');
      vt.sendInput('.');
      await settle(vt, (screen) => screen.some((row) => row.includes(`${folded}..`)));
      await expectOneUnit({ ...harness, editor }, folded);
      expect(editor.getExpandedText()).toBe(`fix ${pasted}..`);
    } finally {
      harness.stop();
    }
  });

  it('keeps its text when it is pasted behind an unfinished image placeholder', async () => {
    const { vt, editor, state, stop } = await startDomEditor({ width: 64, height: 18 });
    try {
      state.imageStore.addImage(new Uint8Array([1, 2, 3]), 'image/png', 80, 60);
      vt.sendInput('[image #1 ');
      vt.sendInput(`${PASTE_START}${pasted}${PASTE_END}`);
      await settle(vt, (screen) => screen.some((row) => row.includes(folded)));
      expect(editor.getExpandedText()).toBe(`[image #1 ${pasted}`);
    } finally {
      stop();
    }
  });
});

describe('characters a terminal sends with modifyOtherKeys', () => {
  const modified = (character: string): string =>
    `\u001B[27;2;${String(character.codePointAt(0))}~`;
  let harness: DomHarness;

  beforeEach(async () => {
    harness = await startDomEditor({
      provider: {
        triggerCharacters: ['@'],
        getSuggestions: async () => ({ items: [{ value: '@README.md', label: 'README.md' }], prefix: '@' }),
        applyCompletion: (lines, cursorLine, cursorCol) => ({ lines, cursorLine, cursorCol }),
      },
    });
  });

  afterEach(() => {
    harness.stop();
  });

  it('starts shell mode with !', () => {
    const { vt, editor } = harness;
    vt.sendInput(modified('!'));
    expect(editor.inputMode).toBe('bash');
    expect(editor.getText()).toBe('');
  });

  it('opens the completions with @', async () => {
    const { vt, editor } = harness;
    vt.sendInput(modified('@'));
    expect(editor.getText()).toBe('@');
    await settle(vt, (screen) => screen.some((row) => row.includes('README.md')));
  });

  it('jumps to a capital letter after Ctrl+]', () => {
    const { vt, editor } = harness;
    vt.sendInput('one Big box');
    vt.sendInput(LINE_START);
    vt.sendInput(JUMP_FORWARD);
    vt.sendInput(modified('B'));
    expect(editor.getText()).toBe('one Big box');
    expect(editor.getCursor()).toEqual({ line: 0, col: 4 });
  });

  it('keeps the lines of a paste without paste marks that has a capital letter', () => {
    const { vt, editor } = harness;
    const onSubmit = vi.fn();
    editor.onSubmit = onSubmit;
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      for (const character of 'first line') vt.sendInput(character);
      vt.sendInput(modified('A'));
      vt.sendInput(ENTER);
      for (const character of 'second') vt.sendInput(character);
    } finally {
      vi.useRealTimers();
    }
    expect(onSubmit).not.toHaveBeenCalled();
    expect(editor.getText()).toBe('first lineA\nsecond');
  });
});

describe('a draft of several lines in a short window', () => {
  function fillDock(state: TUIState): void {
    state.activityContainer.addChild(new Text('working on it', 0, 0));
    state.notifyPanel.upsert({ id: 'n1', agentId: 'main', time: 0, title: 'Update', text: 'body 1\nbody 2\nbody 3' });
    state.notifyPanelContainer.addChild(state.notifyPanel);
    state.queuePane.setOptions({
      messages: [{ text: 'queued one' }, { text: 'queued two' }],
      isCompacting: false,
      isStreaming: true,
      canSteerImmediately: true,
    });
    state.queueContainer.addChild(state.queuePane);
  }

  it.each([
    { width: 60, height: 7, lineCount: 8, dock: 'alone' },
    { width: 60, height: 9, lineCount: 8, dock: 'alone' },
    { width: 80, height: 12, lineCount: 6, dock: 'below the other panes' },
    { width: 80, height: 14, lineCount: 6, dock: 'below the other panes' },
    { width: 80, height: 16, lineCount: 6, dock: 'below the other panes' },
  ])(
    '$dock at $width x $height, shows the last of $lineCount lines, its cursor and the bottom border',
    async ({ width, height, lineCount, dock }) => {
      const { vt, state, stop } = await startDomEditor({ width, height, showHardwareCursor: true });
      try {
        if (dock !== 'alone') fillDock(state);
        const lines = Array.from({ length: lineCount }, (_, index) => `draft line ${String(index + 1)}`);
        const last = lines.at(-1)!;
        vt.sendInput(`${PASTE_START}${lines.join('\n')}${PASTE_END}`);
        const screen = await settle(vt, (shown) => shown.some((row) => row.includes(last)));
        await vt.waitForRender();
        const { x, y } = locate(vt, last);
        expect(vt.getCursorPosition()).toEqual({ x: x + last.length, y });
        expect(rows(vt).slice(y + 1).some((row) => /╰─+╯/.test(row)), screen.join('\n')).toBe(true);
      } finally {
        stop();
      }
    },
  );
});

describe.each(['regular', 'fullscreen'] as const)('keys typed into the input box of the %s mode', (mode) => {
  async function startEditor() {
    const harness = await startDomEditor();
    const { editor } = mode === 'fullscreen' ? harness : switchMode(harness, mode);
    editor.setDisablePasteBurst(true);
    const submitted: string[] = [];
    editor.onSubmit = (text) => {
      submitted.push(text);
    };
    return { ...harness, editor, submitted };
  }

  const typeKeys = (editor: PromptInput, keys: readonly string[]) => {
    for (const key of keys) editor.typeKey(key);
  };

  it('are edited and sent like keys from the terminal', async () => {
    const { editor, submitted, stop } = await startEditor();
    try {
      typeKeys(editor, ['firsd', '\u007F', 't', '\r', `${PASTE_START}one\r\ntwo${PASTE_END}`, UP, HOME_KEY, '你好 ']);
      expect(submitted).toEqual(['first']);
      expect(editor.getText()).toBe('你好 one\ntwo');
    } finally {
      stop();
    }
  });

  it('start the shell mode', async () => {
    const { editor, stop } = await startEditor();
    try {
      typeKeys(editor, ['!', 'ls']);
      expect(editor.inputMode).toBe('bash');
      expect(editor.getText()).toBe('ls');
    } finally {
      stop();
    }
  });

  it('arrive while the terminal window is in the background', async () => {
    const { editor, submitted, stop } = await startEditor();
    try {
      editor.terminalFocused = false;
      typeKeys(editor, ['first', '\r', 'second']);
      expect(submitted).toEqual(['first']);
      expect(editor.getText()).toBe('second');
    } finally {
      stop();
    }
  });

  it('arrive while a dialog is in the place of the input box', async () => {
    const { state, vt, editor, stop } = await startEditor();
    try {
      const dialog = new Text('a dialog', 0, 0);
      setEditorSlot(state, dialog);
      state.ui.setFocus(dialog);
      state.ui.requestRender();
      await settle(vt, (screen) => screen.some((row) => row.includes('a dialog')));
      typeKeys(editor, ['first', `${PASTE_START}\n${PASTE_END}`, 'secondd', '\u007F']);
      expect(editor.getText()).toBe('first\nsecond');
    } finally {
      stop();
    }
  });
});
