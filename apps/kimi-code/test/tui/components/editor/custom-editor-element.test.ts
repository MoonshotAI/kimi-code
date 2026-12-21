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
} from '@moonshot-ai/pi-tui';
import { DOM_ELEMENT } from '@moonshot-ai/pi-tui/dom';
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

import { CustomEditor } from '#/tui/components/editor/custom-editor';
import { EDITOR_TEXT_AREA } from '#/tui/components/editor/editor-frame';
import { createTUIState } from '#/tui/kimi-tui';
import { currentTheme, darkColors } from '#/tui/theme';
import { documentTheme } from '#/tui/theme/dom-color';
import { mountFooter, type TUIState } from '#/tui/tui-state';
import type { AppState } from '#/tui/types';
import {
  installTerminalFocusTracking,
  TERMINAL_FOCUS_IN,
  TERMINAL_FOCUS_OUT,
} from '#/tui/utils/terminal-focus';

const WIDTH = 60;
const HEIGHT = 20;
const PASTE_START = '\u001B[200~';
const PASTE_END = '\u001B[201~';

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
  };
}

interface DomHarness {
  readonly state: TUIState;
  readonly vt: VirtualTerminal;
  readonly editor: CustomEditor;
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

describe('CustomEditor native DOM TextArea', () => {
  const previousLevel = chalk.level;

  beforeEach(() => {
    chalk.level = 3;
    currentTheme.setPalette(darkColors);
    copiedTexts.length = 0;
  });

  afterEach(() => {
    chalk.level = previousLevel;
    currentTheme.setPalette(darkColors);
  });

  it('tracks physical IME cursor across empty input, ASCII, double-width CJK, soft wrapping, and CompletionMenu popups', async () => {
    const harness = await startDomEditor({ width: 30, height: 18, showHardwareCursor: true });
    try {
      const { vt, editor } = harness;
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

      const textArea = editor[EDITOR_TEXT_AREA]()!;
      const wrapCapacity = textArea.clientWidth - 4;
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
      expect(textArea.isFocused).toBe(true);
      expect(menuScreen[cleanBounds.top + 1]).toContain('> /');
    } finally {
      harness.stop();
    }
  });

  it('scrolls long multi-line content with wheel/trackpad, keeps physical cursor inside viewport, and chains overscroll', async () => {
    const harness = await startDomEditor({ width: 50, height: 20, showHardwareCursor: true });
    try {
      const { vt, editor } = harness;
      const textArea = editor[EDITOR_TEXT_AREA]()!;
      const fifteenLines = Array.from({ length: 15 }, (_, i) => `row-${String(i).padStart(2, '0')} content`).join('\n');
      editor.setText(fifteenLines);

      const bottomScreen = await settle(vt, (s) => s.some((r) => r.includes('row-14 content')));
      const bounds = editorBounds(bottomScreen);
      const visibleContentRows = bounds.bottom - bounds.top - 1;
      expect(visibleContentRows).toBe(6);
      expect(textArea.scrollTop).toBe(15 - visibleContentRows);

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
      expect(textArea.scrollTop).toBeLessThan(9);
      expect(midScreen[0]).toBe(transcriptTopBefore);
      expect(writes.join('')).toContain('\u001B[?25l');

      for (let step = 0; step < 10; step++) {
        sendWheel(vt, wheelX, wheelY, false);
      }
      const topEditorScreen = await settle(vt, (s) => s.some((r) => r.includes('row-00 content')));
      expect(textArea.scrollTop).toBe(0);

      sendWheel(vt, wheelX, wheelY, false);
      const chainedScreen = await settle(vt, (s) => s[0] !== topEditorScreen[0]);
      expect(chainedScreen[0]).not.toBe(topEditorScreen[0]);

      writes.length = 0;
      for (let step = 0; step < 12; step++) {
        sendWheel(vt, wheelX, wheelY, true);
      }
      await settle(vt, (s) => s.some((r) => r.includes('row-14 content')));
      expect(textArea.scrollTop).toBe(9);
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
      editor.onCtrlC = onCtrlC;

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
      const textArea = editor[EDITOR_TEXT_AREA]()!;
      expect(textArea.selectionStart).toBe(textArea.selectionEnd);

      vt.sendInput('\u0003');
      await vt.waitForRender();
      expect(onCtrlC).toHaveBeenCalledOnce();

      copiedTexts.length = 0;
      vt.sendInput('\u001B[97;6u');
      await vt.waitForRender();
      expect([textArea.selectionStart, textArea.selectionEnd]).toEqual([0, editor.getText().length]);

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

  it('folds large pastes into atomic TextAreaMarks with undo/redo, copy expansion, Ctrl+V expansion, submit, and Ctrl+G roundtrip', async () => {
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

      vt.sendInput('\u001B');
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

        vt.sendInput(TERMINAL_FOCUS_OUT);
        await settle(vt, () => !vt.getCell(cursorCol, focusRow).inverse);
        expect(editor.terminalFocused).toBe(false);
        expect(editor[DOM_ELEMENT]().style.opacity).toBeCloseTo(0.55);

        vt.sendInput(TERMINAL_FOCUS_IN);
        await settle(vt, () => vt.getCell(cursorCol, focusRow).inverse);
        expect(editor.terminalFocused).toBe(true);
        expect(editor[DOM_ELEMENT]().style.opacity).toBeUndefined();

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

        editor.handleInput('x');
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
      ui.stop();
    }
  });

  it('synchronizes text, cursor, undo stack, and layout effects cleanly across fullscreen TuiDomScreen <-> regular TuiMainScreen switches', async () => {
    const harness = await startDomEditor({ width: 64, height: 18, showHardwareCursor: true });
    try {
      const { vt, editor, state } = harness;
      editor.setArgumentHints(new Map([['find', '[query]']]));

      vt.sendInput('hello');
      await settle(vt, (s) => s.some((r) => r.includes('hello')));
      expect(editor.getText()).toBe('hello');
      expect(editor[DOM_ELEMENT]().isConnected).toBe(true);

      const toRegular = state.rendererSession.switchMode('regular', {
        copyOnSelect: true,
        onBeforeStart: () => {
          state.layoutShell.mount(state);
          state.editorContainer.addChild(editor);
        },
      });
      expect(toRegular).toEqual({ status: 'switched', from: 'fullscreen', to: 'regular' });
      expect(state.ui).toBeInstanceOf(TuiMainScreen);
      expect(editor[DOM_ELEMENT]().isConnected).toBe(false);
      expect(editor.getText()).toBe('hello');
      expect(editor.getCursor()).toEqual({ line: 0, col: 5 });

      vt.sendInput('\u001B[D');
      expect(editor.getCursor()).toEqual({ line: 0, col: 4 });
      const regularRendered = editor.render(64).join('\n');
      expect(regularRendered).toContain('hell');
      expect(editor.getCursor()).toEqual({ line: 0, col: 4 });

      vt.sendInput('\u001B[C');
      vt.sendInput(' world');
      expect(editor.getText()).toBe('hello world');
      expect(editor.getCursor()).toEqual({ line: 0, col: 11 });

      vt.sendInput('\u001Bz');
      expect(editor.getText()).toBe('hello');

      vt.sendInput('\u001Bz');
      expect(editor.getText()).toBe('');

      vt.sendInput('resumed draft');
      for (let i = 0; i < 5; i++) vt.sendInput('\u001B[D');
      expect(editor.getText()).toBe('resumed draft');
      expect(editor.getCursor()).toEqual({ line: 0, col: 8 });

      const toFullscreen = state.rendererSession.switchMode('fullscreen', {
        copyOnSelect: true,
        onBeforeStart: () => {
          state.layoutShell.mount(state);
          state.editorContainer.addChild(editor);
        },
      });
      expect(toFullscreen).toEqual({ status: 'switched', from: 'regular', to: 'fullscreen' });
      expect(state.ui).toBeInstanceOf(TuiDomScreen);
      if (state.ui instanceof TuiDomScreen) {
        state.ui.document.theme = documentTheme(currentTheme.palette);
      }
      state.ui.requestRender();
      await settle(vt, (s) => s.some((r) => r.includes('resumed draft')));

      expect(editor[DOM_ELEMENT]().isConnected).toBe(true);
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

  it('preserves folded paste expansions across history browsing and synchronizes completed text before notifying onChange', async () => {
    const harness = await startDomEditor({ width: 60, height: 18 });
    try {
      const { vt, editor } = harness;
      editor.addToHistory('older command');
      editor.addToHistory('recent command');

      const observedOnChanges: Array<{ arg: string; text: string; area: string }> = [];
      editor.onChange = (arg) => {
        observedOnChanges.push({
          arg,
          text: editor.getText(),
          area: editor[EDITOR_TEXT_AREA]()?.value ?? '',
        });
      };

      vt.sendInput('/go');
      await settle(vt, (s) => s.some((r) => r.includes('/goal')));
      observedOnChanges.length = 0;

      vt.sendInput('\t');
      await settle(vt, (s) => s.some((r) => r.includes('/goal ')));
      expect(observedOnChanges.length).toBeGreaterThan(0);
      expect(observedOnChanges[0]).toEqual({
        arg: '/goal ',
        text: '/goal ',
        area: '/goal ',
      });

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
