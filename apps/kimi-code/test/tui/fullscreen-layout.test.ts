/**
 * Fullscreen layout contract tests: the docked chrome must keep the editor's
 * full height (top border / input / bottom border) even when the transcript
 * far exceeds the screen. Regression: the dock used to participate in VStack
 * shrink distribution with no minSize, so a tall transcript crushed it and
 * the editor's bottom border row was clipped off screen.
 */
import { describe, expect, it, mock, onTestFinished, spyOn } from 'bun:test';

import { t } from '#/i18n';

import {
  Spacer,
  Text,
  VStack,
  ScrollView,
  type Component,
  type Focusable,
  type TuiMouseEvent,
  type Terminal,
  TuiAltScreen,
  TuiMainScreen,
  type WheelScrollLines,
} from '@moonshot-ai/pi-tui';

import { currentTuiConfig, showSettingsSelector } from '#/tui/commands/config';
import { setExperimentalFeatures } from '#/tui/commands/experimental-flags';
import { handleGoalCommand } from '#/tui/commands/goal';
import { applyReloadedTuiConfig } from '#/tui/commands/reload';
import { dispatchInput, type SlashCommandHost } from '#/tui/commands/dispatch';
import { GutterContainer } from '#/tui/components/chrome/gutter-container';
import { MoonLoader } from '#/tui/components/chrome/moon-loader';
import { ApprovalPanelComponent } from '#/tui/components/dialogs/approval-panel';
import { ChoicePickerComponent } from '#/tui/components/dialogs/choice-picker';
import { HelpPanelComponent } from '#/tui/components/dialogs/help-panel';
import { AssistantMessageComponent } from '#/tui/components/messages/assistant-message';
import { StatusMessageComponent } from '#/tui/components/messages/status-message';
import { ThinkingComponent } from '#/tui/components/messages/thinking';
import { ToolCallComponent } from '#/tui/components/messages/tool-call';
import { UserMessageComponent } from '#/tui/components/messages/user-message';
import * as userMessages from '#/tui/components/messages/user-message';
import { ActivityPaneComponent } from '#/tui/components/panes/activity-pane';
import { BtwPanelComponent } from '#/tui/components/panes/btw-panel';
import { CHROME_GUTTER } from '#/tui/constant/rendering';
import { SELECT_POINTER } from '#/tui/constant/symbols';
import { ENABLE_TERMINAL_FOCUS_REPORTING } from '#/tui/constant/terminal';
import { getTranscriptGroupingTip } from '#/tui/constant/tips';
import { DialogHostController, type DialogHost } from '#/tui/controllers/dialog-host';
import { NotifyController } from '#/tui/controllers/notify';
import {
  createTUIState,
  KimiTUI,
  type KimiTUIOptions,
  type KimiTUIStartupInput,
} from '#/tui/kimi-tui';
import { mountFooter, setEditorSlot } from '#/tui/tui-state';
import type { ApprovalController } from '#/tui/reverse-rpc/approval/controller';
import type { QuestionController } from '#/tui/reverse-rpc/question/controller';
import { GoalStartPermissionPromptComponent } from '#/tui/components/dialogs/goal-start-permission-prompt';
import { SettingsSelectorComponent } from '#/tui/components/dialogs/settings-selector';
import { currentTheme } from '#/tui/theme';
import { createMarkdownTheme } from '#/tui/theme/pi-tui-theme';
import type { AppState, TranscriptEntry } from '#/tui/types';
import { beginScreenTakeover, endScreenTakeover } from '#/tui/utils/screen-takeover';
import { createEmptySessionStats } from '#/tui/utils/session-stats';
import {
  installTerminalFocusTracking,
  TERMINAL_FOCUS_IN,
  TERMINAL_FOCUS_OUT,
} from '#/tui/utils/terminal-focus';
import { markTranscriptComponent } from '#/tui/utils/transcript-component-metadata';
import * as clipboardText from '#/utils/clipboard/clipboard-text';

import { VirtualTerminal } from '../../../../packages/pi-tui/test/virtual-terminal';
import { restoreEnvs, setEnv } from '#test/helpers/stubs';
import { waitForAssertion } from '#test/helpers/waitFor';

const copyTextToClipboard = spyOn(clipboardText, 'copyTextToClipboard').mockImplementation(
  async () => 'native',
);

const WIDTH = 120;
const HEIGHT = 30;

/**
 * Age a panel past the click-settling window so a case can test selection
 * rather than the guard. The window lives in the panel's shared `DialogMouse`,
 * so that is where the age goes.
 */
function agePastClickGuard(panel: object): void {
  (panel as { mouse: { shownAt: number } }).mouse.shownAt = Date.now() - 1_000;
}

function fakeInitialAppState(): AppState {
  return {
    model: 'test-model',
    workDir: '/tmp/kimi-test',
    additionalDirs: [],
    sessionId: 'sess-1',
    permissionMode: 'manual',
    planMode: false,
    specMode: false,
    inputMode: 'prompt',
    swarmMode: false,
    helloWorldMode: false,
    towerMode: false,
    thinkingEffort: 'off',
    contextUsage: 0,
    contextTokens: 0,
    maxContextTokens: 0,
    isCompacting: false,
    isReplaying: false,
    cacheReadTokens: 0,
    cacheMissTokens: 0,
    cacheOtherTokens: 0,
    tokenSpeed: 0,
    tokenSpeedAverage: 0,
    sessionStats: createEmptySessionStats(),
    outputTokens: 0,
    locale: 'en',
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
  };
}

function stripAnsi(s: string): string {
  return s.replaceAll(/\u001B\[[0-9;?]*[a-zA-Z]|\u001B\][^\u0007]*\u0007/g, '');
}

const LONG_MARKDOWN = Array.from(
  { length: 40 },
  (_, i) => `### Section ${i + 1}\n\nSome **bold** and \`code\` content in paragraph ${i + 1}.\n`,
).join('\n');

async function mountFullscreen(height = HEIGHT): Promise<{
  state: ReturnType<typeof createTUIState>;
  vt: VirtualTerminal;
}> {
  const opts: KimiTUIOptions = {
    initialAppState: { ...fakeInitialAppState(), tuiMode: 'fullscreen' },
    startup: { continueLast: false, yolo: false, auto: false, plan: false },
  };
  const state = createTUIState(opts);
  const vt = new VirtualTerminal(WIDTH, height);
  (state.ui as { terminal: Terminal }).terminal = vt;

  // Footer is mounted into the dock after init (mirrors mountFooter()).
  const footerWrap = new GutterContainer(CHROME_GUTTER, CHROME_GUTTER);
  footerWrap.addChild(state.footer);
  state.dockContainer?.addChild(footerWrap, { shrink: 1, minSize: 1 });
  state.editorContainer.addChild(state.editor);
  state.ui.setFocus(state.editor);
  state.ui.start();
  await vt.waitForRender();
  return { state, vt };
}

function screenRows(vt: VirtualTerminal): string[] {
  return vt.getViewport().map((row) => stripAnsi(row).trimEnd());
}

function editorReplacementHost(state: ReturnType<typeof createTUIState>): SlashCommandHost {
  const host = {
    state,
    surveyController: { notifyDisplaced: () => {} },
    dialogController: new DialogHostController(
      stubDialogHost(state),
      {} as unknown as ApprovalController,
      {} as unknown as QuestionController,
    ),
    disposeEditorReplacement() {},
    modelMigration: { retry: () => {} },
    tuiModePrompt: { retry: () => {} },
    mountEditorReplacement(panel: Component & Focusable) {
      KimiTUI.prototype.mountEditorReplacement.call(host, panel);
    },
    restoreEditor() {
      KimiTUI.prototype.restoreEditor.call(host);
    },
  } as unknown as SlashCommandHost;
  return host;
}

function pillLines(state: ReturnType<typeof createTUIState>): readonly string[] {
  const root = (state.ui as TuiAltScreen).getLayoutRoot() as VStack;
  const transcript = root.children[0] as VStack;
  return transcript.children[0]!.render(state.ui.terminal.columns);
}

/** The regular screen's root children, in the order buildLayout() mounts them. */
async function mountRegular(height = HEIGHT): Promise<{
  state: ReturnType<typeof createTUIState>;
  vt: VirtualTerminal;
}> {
  const opts: KimiTUIOptions = {
    initialAppState: { ...fakeInitialAppState(), tuiMode: 'regular' },
    startup: { continueLast: false, yolo: false, auto: false, plan: false },
  };
  const state = createTUIState(opts);
  const vt = new VirtualTerminal(WIDTH, height);
  (state.ui as { terminal: Terminal }).terminal = vt;
  const ui = state.ui as TuiMainScreen;
  ui.clear();
  ui.addChild(state.transcriptContainer);
  ui.addChild(state.activityContainer);
  ui.addChild(state.backgroundTasksMiniContainer);
  ui.addChild(state.statusSurfaceContainer);
  ui.addChild(state.queueContainer);
  ui.addChild(state.btwPanelContainer);
  ui.addChild(state.surveyContainer);
  ui.addChild(state.editorContainer);
  const footerWrap = new GutterContainer(CHROME_GUTTER, CHROME_GUTTER);
  footerWrap.addChild(state.footer);
  ui.addChild(footerWrap);
  ui.start();
  await vt.waitForRender();
  return { state, vt };
}

const PICKER_OPTIONS = Array.from({ length: 40 }, (_, index) => ({
  value: `opt${index}`,
  label: `option ${index}`,
  description: `description ${index}`,
}));

function makePicker(): ChoicePickerComponent {
  return new ChoicePickerComponent({
    title: 'pick',
    options: PICKER_OPTIONS,
    currentValue: 'opt0',
    onSelect: () => {},
    onCancel: () => {},
  });
}

/** The option the picker's cursor is on, read off its rendered pointer row. */
function selectedOption(picker: ChoicePickerComponent): string | undefined {
  const row = picker
    .render(WIDTH - 2)
    .map((line) => stripAnsi(line))
    .find((line) => line.includes(SELECT_POINTER));
  return /option (\d+)/.exec(row ?? '')?.[1];
}

/** The dialog host only needs the state for the editor-replacement lifecycle. */
function stubDialogHost(state: ReturnType<typeof createTUIState>): DialogHost {
  return { state } as unknown as DialogHost;
}

function mountPanel(
  state: ReturnType<typeof createTUIState>,
  panel: Component & { focused: boolean },
): void {
  const controller = new DialogHostController(
    stubDialogHost(state),
    {} as unknown as ApprovalController,
    {} as unknown as QuestionController,
  );
  controller.mountEditorReplacement(panel);
}

interface ActivityDockDriver {
  readonly state: ReturnType<typeof createTUIState>;
  readonly sessionEventHandler: {
    handleEvent(event: Record<string, unknown>, sendQueued: () => void): void;
  };
  updateActivityPane(): void;
  beginSessionRequest(): void;
}

function mountFullscreenKimiTui(): { driver: ActivityDockDriver; vt: VirtualTerminal } {
  const input: KimiTUIStartupInput = {
    cliOptions: {
      session: undefined,
      continue: false,
      yolo: false,
      auto: false,
      plan: false,
      model: undefined,
      outputFormat: undefined,
      prompt: undefined,
      skillsDirs: [],
      agent: undefined,
      agentFiles: [],
      environment: undefined,
    },
    tuiConfig: {
      theme: 'dark',
      disablePasteBurst: false,
      locale: 'en',
      editorCommand: null,
      notifications: { enabled: true, condition: 'unfocused' },
      upgrade: { autoInstall: true },
      transcript: { toolCallDensity: 'compact', thinking: 'grouped' },
      tuiMode: 'fullscreen',
    },
    version: '0.0.0-test',
    workDir: '/tmp/kimi-test',
  };
  const driver = new KimiTUI(
    { onConfigSectionChanged: () => () => {}, onConfigDiagnosticsChanged: () => () => {} } as never,
    input,
  ) as unknown as ActivityDockDriver;
  const { state } = driver;
  spyOn(state.terminal, 'setProgress').mockImplementation(() => {});
  const vt = new VirtualTerminal(WIDTH, HEIGHT);
  (state.ui as { terminal: Terminal }).terminal = vt;
  (driver as unknown as { mountFooter(): void }).mountFooter();
  state.editorContainer.addChild(state.editor);
  state.ui.setFocus(state.editor);
  state.ui.start();
  return { driver, vt };
}

describe('fullscreen layout', () => {
  it.each<[string, () => Promise<'native' | 'osc52'>, string]>([
    ['a native copy', () => Promise.resolve('native'), 'Copied!'],
    [
      'an unverified OSC 52 copy',
      () => Promise.resolve('osc52'),
      t('tui.statusMessages.copiedViaTerminal'),
    ],
    [
      'a failed copy',
      () =>
        Promise.reject(
          new Error(
            'Clipboard unavailable: install `xclip` or `xsel`, or check X11 access',
          ),
        ),
      'Clipboard unavailable: install `xclip` or `xsel`',
    ],
  ])('copies a dragged selection through the app clipboard and flashes %s', async (_name, copy, flash) => {
    copyTextToClipboard.mockImplementationOnce(copy);
    const { state, vt } = await mountFullscreen();
    state.transcriptContainer.addChild(new Text('hello world', 0, 0));
    (state.ui as TuiAltScreen).renderNow();
    await vt.flush();
    const row = screenRows(vt).findIndex((line) => line.includes('hello world'));
    const col = screenRows(vt)[row]!.indexOf('hello world');

    vt.sendInput(`\u001B[<0;${col + 1};${row + 1}M`);
    vt.sendInput(`\u001B[<32;${col + 11};${row + 1}M`);
    vt.sendInput(`\u001B[<0;${col + 11};${row + 1}m`);

    expect(copyTextToClipboard).toHaveBeenLastCalledWith('hello world');
    await waitForAssertion(() => {
      expect(screenRows(vt).join('\n')).toContain(flash);
    });
    state.ui.stop();
  });

  it('summarizes only the current message, jumps to its start, and searches the original text', async () => {
    const { state, vt } = await mountFullscreen();
    for (const [index, content] of ['one', 'two', 'three', 'four\nfive\nsix'].entries()) {
      const entry: TranscriptEntry = {
        id: `user-${index}`,
        kind: 'user',
        turnId: 'turn',
        content,
        renderMode: 'plain',
      };
      const message = new UserMessageComponent(content);
      markTranscriptComponent(message, entry);
      state.transcriptContainer.addChild(message);
    }
    state.transcriptContainer.addChild(new Text('body\n'.repeat(40), 0, 0));
    const alt = state.ui as TuiAltScreen;
    const topRow = () => stripAnsi(vt.getViewport()[0] ?? '').trim();
    alt.renderNow();
    await vt.flush();
    expect(topRow()).toBe('❯ four five six');

    alt.scrollToTop();
    alt.scrollBy(7);
    await vt.waitForRender();
    expect(topRow()).toBe('❯ three');
    expect(stripAnsi(vt.getViewport()[1]!)).toContain('❯ four');

    alt.scrollBy(1);
    await vt.waitForRender();
    expect(alt.viewportTop).toBe(8);
    expect(pillLines(state)).toEqual([]);
    expect(topRow()).toContain('❯ four');

    alt.scrollBy(1);
    await vt.waitForRender();
    expect(topRow()).toBe('❯ four five');
    expect(stripAnsi(vt.getViewport()[1]!)).toContain('six');

    vt.sendInput('\u001B[<0;5;1M');
    vt.sendInput('\u001B[<0;5;1m');
    await vt.waitForRender();
    expect(alt.viewportTop).toBe(8);
    expect(pillLines(state)).toEqual([]);
    expect(topRow()).toContain('❯ four');

    alt.scrollToBottom();
    await vt.waitForRender();
    const write = spyOn(vt, 'write');
    vt.sendInput('\u001B[102;6u');
    vt.sendInput('four');
    await vt.waitForRender();
    expect(vt.getViewport().some((line) => line.includes('1/1'))).toBe(true);
    expect(pillLines(state)).toEqual([]);
    expect(vt.getViewport().some((line) => stripAnsi(line).includes('❯ four'))).toBe(true);
    expect(write.mock.calls.some(([data]) => data.includes('\u001B[1;7mfour\u001B[22;27m'))).toBe(
      true,
    );
    alt.scrollToTop();
    alt.scrollBy(8);
    await vt.waitForRender();
    expect(pillLines(state)).toEqual([]);
    expect(topRow()).toContain('❯ four');
    alt.stop();
  });

  it('keeps copied text unchanged when a scroll toggles the pill after selection', async () => {
    const { state, vt } = await mountFullscreen();
    const entry: TranscriptEntry = {
      id: 'user',
      kind: 'user',
      content: 'user first\nuser second',
      renderMode: 'plain',
    };
    const message = new UserMessageComponent(entry.content);
    markTranscriptComponent(message, entry);
    state.transcriptContainer.addChild(message);
    state.transcriptContainer.addChild(
      new Text('alpha\nbeta\ngamma\n' + 'body\n'.repeat(40), 0, 0),
    );
    const alt = state.ui as TuiAltScreen;
    alt.setCopyOnSelect(false);
    alt.renderNow();
    alt.scrollToTop();
    alt.scrollBy(2);
    await vt.waitForRender();
    expect(vt.getViewport()[2]).toContain('alpha');
    vt.sendInput(`\u001B[<0;${CHROME_GUTTER + 1};3M`);
    vt.sendInput(`\u001B[<32;${CHROME_GUTTER + 5};3M`);
    vt.sendInput(`\u001B[<0;${CHROME_GUTTER + 5};3m`);
    await vt.waitForRender();
    // Selection copy goes through the app's verified clipboard path, so the
    // text it receives — not an OSC 52 write — is what proves the selection
    // survived the pill toggling.
    const copySelection = (alt as unknown as { copySelection?: (text: string) => Promise<boolean> })
      .copySelection;
    expect(copySelection).toBeDefined();
    const copied: string[] = [];
    (alt as unknown as { copySelection: (text: string) => Promise<boolean> }).copySelection =
      async (text) => {
        copied.push(text);
        return true;
      };
    await alt.copyActiveSelectionToClipboard();
    expect(copied).toEqual(['alpha']);
    alt.scrollBy(1);
    await vt.waitForRender();
    expect(pillLines(state)).toHaveLength(1);
    await alt.copyActiveSelectionToClipboard();
    expect(copied).toEqual(['alpha', 'alpha']);
    alt.scrollBy(-1);
    await vt.waitForRender();
    expect(pillLines(state)).toEqual([]);
    await alt.copyActiveSelectionToClipboard();
    expect(copied).toEqual(['alpha', 'alpha', 'alpha']);
    alt.stop();
  });

  it('searches only the transcript and highlights the original first line where the pill would appear', async () => {
    const { state, vt } = await mountFullscreen();
    const entry: TranscriptEntry = {
      id: 'user',
      kind: 'user',
      content: 'needle question',
      renderMode: 'plain',
    };
    const message = new UserMessageComponent(entry.content);
    markTranscriptComponent(message, entry);
    state.transcriptContainer.addChild(message);
    state.transcriptContainer.addChild(new Text('body\n'.repeat(40), 0, 0));
    const alt = state.ui as TuiAltScreen;
    alt.renderNow();
    const write = spyOn(vt, 'write');
    vt.sendInput('\u001B[102;6u');
    vt.sendInput('needle');
    await vt.waitForRender();
    expect(vt.getViewport().some((line) => line.includes('1/1'))).toBe(true);
    expect(pillLines(state)).toEqual([]);
    expect(write.mock.calls.some(([data]) => data.includes('\u001B[1;7mneedle\u001B[22;27m'))).toBe(
      true,
    );

    alt.scrollToTop();
    alt.scrollBy(2);
    await vt.waitForRender();
    expect(alt.viewportTop).toBe(2);
    expect(pillLines(state)).toEqual([]);
    expect(vt.getViewport()[0]).toContain('needle question');

    write.mockClear();
    alt.scrollToBottom();
    await vt.waitForRender();
    expect(pillLines(state)).toHaveLength(1);
    expect(vt.getViewport()[0]).toContain('needle question');
    expect(vt.getViewport().some((line) => line.includes('1/1'))).toBe(true);
    expect(
      write.mock.calls.every(([data]) => !data.includes('\u001B[1;7mneedle\u001B[22;27m')),
    ).toBe(true);
    alt.stop();
  });

  it('updates the candidate position and wrapping after a width change', async () => {
    const { state, vt } = await mountFullscreen();
    for (const [id, content] of [
      ['first', 'wide text '.repeat(35)],
      ['latest', 'latest question'],
    ]) {
      const entry: TranscriptEntry = {
        id: id!,
        kind: 'user',
        content: content!,
        renderMode: 'plain',
      };
      const message = new UserMessageComponent(entry.content);
      markTranscriptComponent(message, entry);
      state.transcriptContainer.addChild(message);
    }
    state.transcriptContainer.addChild(new Text('body\n'.repeat(40), 0, 0));
    const alt = state.ui as TuiAltScreen;
    alt.renderNow();
    const measure = spyOn(userMessages, 'userMessageLineHeights');
    try {
      vt.resize(60, HEIGHT);
      await vt.waitForRender();
      expect(measure).toHaveBeenCalledTimes(1);
      expect(measure).toHaveBeenCalledWith('latest question', 60 - CHROME_GUTTER * 2, undefined);
      vt.sendInput('\u001B[<0;5;1M');
      vt.sendInput('\u001B[<0;5;1m');
      await vt.waitForRender();
      expect(alt.viewportTop).toBeGreaterThan(2);
      expect(pillLines(state)).toEqual([]);
      expect(vt.getViewport()[0]).toContain('latest question');
    } finally {
      measure.mockRestore();
      alt.stop();
    }
  });

  it('leaves a temporary fullscreen viewer alone and resumes the transcript when restored', async () => {
    const { state, vt } = await mountFullscreen();
    const alt = state.ui as TuiAltScreen;
    const takeover = beginScreenTakeover(alt, new Text('temporary viewer', 0, 0));
    const render = spyOn(state.transcriptContainer, 'render');
    state.transcriptContainer.addChild(new Text('body\n'.repeat(40), 0, 0));
    alt.renderNow();
    await vt.flush();
    expect(vt.getViewport()[0]).toContain('temporary viewer');
    expect(render).not.toHaveBeenCalled();
    endScreenTakeover(alt, takeover);
    alt.renderNow();
    await vt.flush();
    expect(render).toHaveBeenCalled();
    expect(vt.getViewport().some((line) => line.includes('temporary viewer'))).toBe(false);
    alt.stop();
  });

  it('commits the resumed pill in one frame without moving the follow position during correction', async () => {
    const { state, vt } = await mountFullscreen();
    const entry: TranscriptEntry = {
      id: 'user',
      kind: 'user',
      content: 'resumed message',
      renderMode: 'plain',
    };
    const message = new UserMessageComponent(entry.content);
    markTranscriptComponent(message, entry);
    state.transcriptContainer.addChild(message);
    state.transcriptContainer.addChild(
      new Text(Array.from({ length: 40 }, (_, i) => `body ${i}`).join('\n'), 0, 0),
    );
    const alt = state.ui as TuiAltScreen;
    const view = (alt.getLayoutRoot() as VStack).children[0] as VStack;
    const scroll = view.children[1] as ScrollView;
    const passes: { top: number; height: number }[] = [];
    const dispose = alt.addLayoutEffect(() =>
      passes.push({ top: scroll.scrollTop, height: scroll.viewportHeight }),
    );
    const write = spyOn(vt, 'write');
    alt.renderNow();
    await vt.flush();
    expect(write.mock.calls.filter(([data]) => data.includes('\u001B[?2026h'))).toHaveLength(1);
    expect(stripAnsi(vt.getViewport()[0]!)).toContain('❯ resumed message');
    expect(passes).toHaveLength(2);
    expect(passes[0]!.top).toBe(passes[1]!.top);
    expect(passes[0]!.height).toBe(passes[1]!.height + 1);
    dispose();
    alt.stop();
  });

  it('keeps exact scroll positions while crossing the pin threshold in either direction', async () => {
    const { state, vt } = await mountFullscreen();
    const entry: TranscriptEntry = {
      id: 'user',
      kind: 'user',
      content: 'first\nsecond\nthird',
      renderMode: 'plain',
    };
    const message = new UserMessageComponent(entry.content);
    markTranscriptComponent(message, entry);
    state.transcriptContainer.addChild(message);
    state.transcriptContainer.addChild(new Text('body\n'.repeat(40), 0, 0));
    const alt = state.ui as TuiAltScreen;
    alt.renderNow();
    alt.scrollToTop();
    alt.scrollBy(2);
    await vt.waitForRender();
    expect(alt.viewportTop).toBe(2);
    expect(pillLines(state)).toEqual([]);
    expect(stripAnsi(vt.getViewport()[1]!)).toContain('second');
    alt.scrollBy(1);
    await vt.waitForRender();
    expect(alt.viewportTop).toBe(3);
    expect(pillLines(state).map(stripAnsi).join('')).toContain('first second');
    expect(stripAnsi(vt.getViewport()[1]!)).toContain('third');
    alt.scrollBy(-1);
    await vt.waitForRender();
    expect(alt.viewportTop).toBe(2);
    expect(pillLines(state)).toEqual([]);
    expect(stripAnsi(vt.getViewport()[1]!)).toContain('second');
    alt.stop();
  });

  it('maps transcript clicks correctly with and without content padding', async () => {
    const { state, vt } = await mountFullscreen();
    const entry: TranscriptEntry = {
      id: 'user',
      kind: 'user',
      content: 'question',
      renderMode: 'plain',
    };
    const message = new UserMessageComponent(entry.content);
    markTranscriptComponent(message, entry);
    state.transcriptContainer.addChild(message);
    const clicks: TuiMouseEvent[] = [];
    const body: Component = {
      render: () => Array.from({ length: 40 }, (_, i) => `body ${i}`),
      invalidate() {},
      handleMouse: (event) => {
        clicks.push(event);
        return { handled: true };
      },
    };
    state.transcriptContainer.addChild(body);
    const alt = state.ui as TuiAltScreen;
    alt.renderNow();
    await vt.flush();
    vt.sendInput('\u001B[<0;5;2M');
    vt.sendInput('\u001B[<0;5;2m');
    await vt.waitForRender();
    expect(clicks.at(-1)?.y).toBe(alt.viewportTop - 2);
    alt.scrollToTop();
    await vt.waitForRender();
    vt.sendInput('\u001B[<0;5;4M');
    vt.sendInput('\u001B[<0;5;4m');
    await vt.waitForRender();
    expect(clicks.at(-1)?.y).toBe(0);
    expect(clicks.at(-1)?.width).toBe(WIDTH - CHROME_GUTTER * 2);
    alt.stop();
  });

  it('keeps the editor bottom border visible after a streaming grow/shrink cycle', async () => {
    const { state, vt } = await mountFullscreen();
    expect(state.ui).toBeInstanceOf(TuiAltScreen);

    const screenRows = (): string[] => {
      const rows: string[] = [];
      for (let i = 0; i < HEIGHT; i++) rows.push(stripAnsi(vt.getViewport()[i] ?? '').trimEnd());
      return rows;
    };

    // User message, then a streaming assistant message with the activity pane up.
    state.transcriptContainer.addChild(new UserMessageComponent('分析下这个项目'));
    const spinner = new MoonLoader(state.ui);
    // MoonLoader arms nothing on construction; whoever mounts it owns the frames.
    // This stand-in for the activity pane starts it so the row renders the frame
    // exactly as it did when the constructor auto-started.
    spinner.start();
    state.activityContainer.addChild(
      new ActivityPaneComponent({ mode: 'tool', spinner, tip: 'streaming' }),
    );
    const assistant = new AssistantMessageComponent();
    state.transcriptContainer.addChild(assistant);
    assistant.updateContent(LONG_MARKDOWN, { transient: true });
    state.ui.requestRender(true);
    await vt.waitForRender();

    // Streaming ends: final highlight, spinner -> one-row placeholder, debug line.
    assistant.updateContent(LONG_MARKDOWN, { transient: false });
    state.activityContainer.clear();
    state.activityContainer.addChild(new Spacer(1));
    state.transcriptContainer.addChild(
      new StatusMessageComponent('[Debug] TTFT: 4.3s | TPS: 203 tok/s'),
    );
    state.ui.requestRender(true);
    await vt.waitForRender();

    const rows = screenRows();
    const promptRow = rows.findIndex((line) => /│\s*>/.test(line));
    expect(promptRow).toBeGreaterThan(0);
    expect(rows[promptRow + 1]).toContain('╰');

    state.ui.stop();
  });

  it('keeps the editor on the same row from idle through a working turn to its summary', async () => {
    const { driver, vt } = mountFullscreenKimiTui();
    const emit = (event: Record<string, unknown>): void => {
      driver.sessionEventHandler.handleEvent(
        { agentId: 'main', sessionId: 'ses-1', turnId: 1, ...event },
        () => {},
      );
    };
    const dock = async (): Promise<{ editorTop: number; activity: string }> => {
      driver.state.ui.requestRender();
      await vt.waitForRender();
      const rows = screenRows(vt);
      const promptRow = rows.findIndex((row) => /│\s*>/.test(row));
      const editorTop = promptRow - 1;
      // The fork docks a status strip between the activity area and the editor;
      // skip its box rows so the activity label is read from just above it.
      let row = editorTop - 1;
      while (row > 0 && /^\s*[╭│╰]/u.test(rows[row] ?? '')) row--;
      return { editorTop, activity: rows[row]?.trim() ?? '' };
    };

    driver.updateActivityPane();
    const idle = await dock();
    expect(idle).toEqual({ editorTop: expect.any(Number), activity: '' });

    driver.beginSessionRequest();
    expect(await dock()).toEqual({ editorTop: idle.editorTop, activity: expect.stringMatching(/^[🌑🌒🌓🌔🌕🌖🌗🌘]/u) });
    emit({ type: 'thinking.delta', delta: 'Plan the change.' });
    expect(await dock()).toEqual({ editorTop: idle.editorTop, activity: expect.stringMatching(/^\S Working for \d+s/u) });
    emit({ type: 'tool.call.started', toolCallId: 'call_read', name: 'Read', args: { path: 'a.ts' } });
    expect(await dock()).toEqual({ editorTop: idle.editorTop, activity: expect.stringMatching(/^[🌑🌒🌓🌔🌕🌖🌗🌘]/u) });
    emit({ type: 'tool.result', toolCallId: 'call_read', output: 'content' });
    emit({ type: 'turn.ended', reason: 'completed' });
    // The fork's status strip appears once the turn records usage, so only the
    // activity label is asserted here; the streaming phases above pin the row.
    expect((await dock()).activity).toMatch(/^Worked for \d+s · done \d{1,2}:\d{2} [AP]M$/u);

    driver.state.ui.stop();
  });

  it('jumps between prompts with Ctrl-Shift-Up/Down (OSC 133 zones survive the chain)', async () => {
    const { state, vt } = await mountFullscreen();

    state.transcriptContainer.addChild(new UserMessageComponent('第一轮提问'));
    const first = new AssistantMessageComponent();
    state.transcriptContainer.addChild(first);
    first.updateContent(`回答一\n\n${LONG_MARKDOWN}`);
    state.transcriptContainer.addChild(new UserMessageComponent('第二轮提问'));
    const second = new AssistantMessageComponent();
    state.transcriptContainer.addChild(second);
    second.updateContent(`回答二\n\n${LONG_MARKDOWN}`);
    state.ui.requestRender(true);
    await vt.waitForRender();

    const alt = state.ui as TuiAltScreen;
    expect(alt.isFollowingOutput).toBe(true);

    const topRows = (): string[] =>
      Array.from({ length: 6 }, (_, i) => stripAnsi(vt.getViewport()[i] ?? '').trimEnd());

    // Zones anchor every user/assistant message, so the nearest previous zone
    // below the fold is the current turn's assistant message, then the user
    // message that started the turn.
    vt.sendInput('\u001B[1;6A'); // ctrl+shift+up = previous prompt
    await vt.waitForRender();
    expect(topRows()[1]).toContain('回答二');

    vt.sendInput('\u001B[1;6A');
    await vt.waitForRender();
    expect(topRows()[1]).toContain('第二轮提问');

    vt.sendInput('\u001B[1;6B'); // ctrl+shift+down = next prompt
    await vt.waitForRender();
    expect(topRows()[1]).toContain('回答二');

    state.ui.stop();
  });

  it('pins the scrolled-past user message and reveals its original first line on click', async () => {
    const { state, vt } = await mountFullscreen();

    const userEntry: TranscriptEntry = {
      id: 'u1',
      kind: 'user',
      renderMode: 'plain',
      content: '第一轮问题',
    };
    const userComponent = new UserMessageComponent(userEntry.content);
    markTranscriptComponent(userComponent, userEntry);
    state.transcriptContainer.addChild(userComponent);
    const assistant = new AssistantMessageComponent();
    state.transcriptContainer.addChild(assistant);
    assistant.updateContent(LONG_MARKDOWN, { transient: false });
    state.ui.requestRender(true);
    await vt.waitForRender();

    const alt = state.ui as TuiAltScreen;
    const topRow = () => stripAnsi(vt.getViewport()[0] ?? '').trimEnd();
    const messageRowCount = () =>
      Array.from({ length: HEIGHT }, (_, i) => stripAnsi(vt.getViewport()[i] ?? '')).filter(
        (line) => line.includes('第一轮问题'),
      ).length;

    // Following at the bottom: the latest message's first line has scrolled
    // out, so it is pinned.
    expect(alt.isFollowingOutput).toBe(true);
    expect(alt.viewportTop).toBeGreaterThan(1);
    expect(topRow()).toContain('❯ 第一轮问题');
    expect(messageRowCount()).toBe(1);

    // The hidden pill gives its row back to padding inside the scroll content.
    alt.scrollToTop();
    await vt.waitForRender();
    expect(alt.viewportTop).toBe(0);
    expect(topRow()).not.toContain('❯ 第一轮问题');

    // scrollTop lands on the message's first content line: the message itself
    // sits at the top of the screen — no pill, no blank slot row above it.
    alt.scrollBy(2);
    await vt.waitForRender();
    expect(alt.viewportTop).toBe(2);
    expect(topRow()).toContain('❯ 第一轮问题');
    expect(messageRowCount()).toBe(1);

    alt.scrollBy(10);
    await vt.waitForRender();
    const scrolledTop = alt.viewportTop;
    expect(scrolledTop).toBeGreaterThan(1);
    expect(topRow()).toContain('❯ 第一轮问题');
    expect(messageRowCount()).toBe(1);

    vt.sendInput('\u001B[<65;5;1M'); // wheel down over the pill row
    await vt.waitForRender();
    expect(alt.viewportTop).toBeGreaterThan(scrolledTop);

    vt.sendInput('\u001B[<0;5;1M'); // press + release = click on the pill row
    vt.sendInput('\u001B[<0;5;1m');
    await vt.waitForRender();
    // The pill disappears and the original first line occupies the same row.
    expect(alt.viewportTop).toBe(2);
    expect(topRow()).toContain('❯ 第一轮问题');
    expect(messageRowCount()).toBe(1);

    state.ui.stop();
  });

  it('grows the pill summary as more lines of a multi-line message scroll out', async () => {
    const { state, vt } = await mountFullscreen();

    const userEntry: TranscriptEntry = {
      id: 'u1',
      kind: 'user',
      renderMode: 'plain',
      content: '第一行\n第二行\n第三行',
    };
    const userComponent = new UserMessageComponent(userEntry.content);
    markTranscriptComponent(userComponent, userEntry);
    state.transcriptContainer.addChild(userComponent);
    const assistant = new AssistantMessageComponent();
    state.transcriptContainer.addChild(assistant);
    assistant.updateContent(LONG_MARKDOWN, { transient: false });
    state.ui.requestRender(true);
    await vt.waitForRender();

    const alt = state.ui as TuiAltScreen;
    const topRow = () => stripAnsi(vt.getViewport()[0] ?? '').trim();

    expect(topRow()).toBe('❯ 第一行 第二行 第三行');

    alt.scrollToTop();
    await vt.waitForRender();
    expect(topRow()).not.toContain('❯');

    alt.scrollBy(2); // the original first content line occupies the top row
    await vt.waitForRender();
    expect(topRow()).toContain('❯ 第一行');

    alt.scrollBy(1);
    await vt.waitForRender();
    expect(topRow()).toBe('❯ 第一行 第二行');

    alt.scrollBy(1);
    await vt.waitForRender();
    expect(topRow()).toBe('❯ 第一行 第二行 第三行');

    vt.sendInput('\u001B[<0;5;1M'); // press + release = click on the pill row
    vt.sendInput('\u001B[<0;5;1m');
    await vt.waitForRender();
    expect(alt.viewportTop).toBe(2);
    expect(topRow()).toContain('❯ 第一行');
    expect(stripAnsi(vt.getViewport()[1] ?? '')).toContain('第二行');

    state.ui.stop();
  });

  it('anchors the pill to the first visible text line of a message with leading blank lines', async () => {
    const { state, vt } = await mountFullscreen();

    const userEntry: TranscriptEntry = {
      id: 'u1',
      kind: 'user',
      renderMode: 'plain',
      content: '\n\n第一行\n第二行',
    };
    const userComponent = new UserMessageComponent(userEntry.content);
    markTranscriptComponent(userComponent, userEntry);
    state.transcriptContainer.addChild(userComponent);
    const assistant = new AssistantMessageComponent();
    state.transcriptContainer.addChild(assistant);
    assistant.updateContent(LONG_MARKDOWN, { transient: false });
    state.ui.requestRender(true);
    await vt.waitForRender();

    const alt = state.ui as TuiAltScreen;
    const topRow = () => stripAnsi(vt.getViewport()[0] ?? '').trim();
    const countRows = (text: string) =>
      Array.from({ length: HEIGHT }, (_, i) => stripAnsi(vt.getViewport()[i] ?? '')).filter(
        (line) => line.includes(text),
      ).length;

    alt.scrollToTop();
    await vt.waitForRender();
    expect(alt.viewportTop).toBe(0);

    alt.scrollBy(3); // padding, spacer and one leading blank line are out
    await vt.waitForRender();
    expect(alt.viewportTop).toBe(3);
    expect(topRow()).not.toContain('第一行');
    expect(countRows('第一行')).toBe(1);

    alt.scrollBy(1); // the message's own first text line sits at the top: still no pill
    await vt.waitForRender();
    expect(alt.viewportTop).toBe(4);
    expect(topRow()).toContain('第一行');
    expect(topRow()).not.toContain('❯');
    expect(countRows('第一行')).toBe(1);

    alt.scrollBy(1); // the first text line is out: the pill takes over
    await vt.waitForRender();
    expect(alt.viewportTop).toBe(5);
    expect(countRows('第一行')).toBe(1);
    expect(topRow()).toBe('❯ 第一行 第二行');

    state.ui.stop();
  });

  it('pins the previous message after navigating onto a later message head', async () => {
    const { state, vt } = await mountFullscreen();

    const addUser = (id: string, text: string) => {
      const entry: TranscriptEntry = { id, kind: 'user', renderMode: 'plain', content: text };
      const component = new UserMessageComponent(entry.content);
      markTranscriptComponent(component, entry);
      state.transcriptContainer.addChild(component);
    };
    const addAssistant = () => {
      const component = new AssistantMessageComponent();
      state.transcriptContainer.addChild(component);
      component.updateContent(LONG_MARKDOWN, { transient: false });
    };
    addUser('u1', '第一轮问题');
    addAssistant();
    addUser('u2', '第二轮问题');
    addAssistant();
    state.ui.requestRender(true);
    await vt.waitForRender();

    const alt = state.ui as TuiAltScreen;
    const topRow = () => stripAnsi(vt.getViewport()[0] ?? '').trimEnd();
    const countRows = (text: string) =>
      Array.from({ length: HEIGHT }, (_, i) => stripAnsi(vt.getViewport()[i] ?? '')).filter(
        (line) => line.includes(text),
      ).length;

    expect(topRow()).toContain('❯ 第二轮问题');

    vt.sendInput('\u001B[1;6A'); // lands on the second assistant's zone; 第二轮问题 first line out
    await vt.waitForRender();
    expect(topRow()).toContain('❯ 第二轮问题');
    expect(countRows('第二轮问题')).toBe(1);

    // Lands on 第二轮问题's own head (its spacer line): 第二轮's first content
    // line is still visible below the top, so the pill switches to 第一轮问题 —
    // CSS-sticky semantics, not a duplicate.
    vt.sendInput('\u001B[1;6A');
    await vt.waitForRender();
    expect(topRow()).toContain('❯ 第一轮问题');
    expect(countRows('第二轮问题')).toBe(1);
    expect(countRows('第一轮问题')).toBe(1);

    vt.sendInput('\u001B[1;6A'); // lands on the first assistant's zone; 第一轮问题 stays pinned
    await vt.waitForRender();
    expect(topRow()).toContain('❯ 第一轮问题');
    expect(countRows('第一轮问题')).toBe(1);

    vt.sendInput('\u001B[1;6A'); // lands on 第一轮问题's head: no candidate above -> no pill
    await vt.waitForRender();
    expect(topRow()).toContain('❯ 第一轮问题');
    expect(pillLines(state)).toEqual([]);
    expect(countRows('第一轮问题')).toBe(1);

    state.ui.stop();
  });

  it('stays unpinned when the message first line lands exactly at the follow position', async () => {
    const { state, vt } = await mountFullscreen();

    const userEntry: TranscriptEntry = {
      id: 'u1',
      kind: 'user',
      renderMode: 'plain',
      content: '边界消息',
    };
    const userComponent = new UserMessageComponent(userEntry.content);
    markTranscriptComponent(userComponent, userEntry);
    state.transcriptContainer.addChild(userComponent);
    // The dock takes 5 rows (activity 1 + editor 3 + footer 1), leaving a
    // 25-row scroll viewport. Padding + 2 message rows + 24 filler rows
    // puts the follow position at scrollTop 2, exactly the first text line.
    state.transcriptContainer.addChild(
      new Text(Array.from({ length: 24 }, (_, i) => `填充行 ${i + 1}`).join('\n'), 0, 0),
    );
    state.ui.requestRender(true);
    await vt.waitForRender();

    const alt = state.ui as TuiAltScreen;
    expect(alt.isFollowingOutput).toBe(true);
    // The original first line sits at the top, with no external header row.
    expect(alt.viewportTop).toBe(2);
    expect(pillLines(state)).toEqual([]);
    expect(stripAnsi(vt.getViewport()[0] ?? '')).toContain('边界消息');

    state.ui.stop();
  });

  it.each([4, 5])('preserves the editor on a %i-row terminal without a pill', async (height) => {
    const { state, vt } = await mountFullscreen(height);
    state.editor.setText('draft input');

    const userEntry: TranscriptEntry = {
      id: 'u1',
      kind: 'user',
      renderMode: 'plain',
      content: '压缩场景',
    };
    const userComponent = new UserMessageComponent(userEntry.content);
    markTranscriptComponent(userComponent, userEntry);
    state.transcriptContainer.addChild(userComponent);
    state.transcriptContainer.addChild(
      new Text(Array.from({ length: 30 }, (_, i) => `长文 ${i + 1}`).join('\n'), 0, 0),
    );
    state.ui.requestRender(true);
    await vt.waitForRender();

    const alt = state.ui as TuiAltScreen;
    expect(alt.isFollowingOutput).toBe(true);
    expect(pillLines(state)).toEqual([]);
    const rows = vt.getViewport();
    expect(rows[0]).toContain('长文 30');
    expect(rows[1]).toContain('╭');
    expect(rows[2]).toContain('draft input');
    expect(rows[3]).toContain('╰');
    if (height === 5) expect(rows[4]).toContain('test-model');

    state.ui.stop();
  });

  it('hides and restores the pill when resizing or dock growth leaves only one transcript row', async () => {
    const { state, vt } = await mountFullscreen(7);
    const entry: TranscriptEntry = {
      id: 'user',
      kind: 'user',
      renderMode: 'plain',
      content: 'question',
    };
    const message = new UserMessageComponent(entry.content);
    markTranscriptComponent(message, entry);
    state.transcriptContainer.addChild(message);
    state.transcriptContainer.addChild(
      new Text(Array.from({ length: 30 }, (_, i) => `body ${i + 1}`).join('\n'), 0, 0),
    );
    state.ui.requestRender();
    await vt.waitForRender();
    expect(pillLines(state)).toHaveLength(1);

    vt.resize(WIDTH, 4);
    await vt.waitForRender();
    expect(pillLines(state)).toEqual([]);
    expect(vt.getViewport()[0]).toContain('body 30');

    vt.resize(WIDTH, 7);
    await vt.waitForRender();
    expect(pillLines(state)).toHaveLength(1);
    expect(vt.getViewport()[1]).toContain('body 30');

    state.activityContainer.addChild(new Text('activity', 0, 0));
    state.ui.requestRender();
    await vt.waitForRender();
    expect(pillLines(state)).toEqual([]);
    expect(vt.getViewport()[0]).toContain('body 30');

    state.activityContainer.clear();
    state.ui.requestRender();
    await vt.waitForRender();
    expect(pillLines(state)).toHaveLength(1);
    expect(vt.getViewport()[1]).toContain('body 30');

    state.ui.stop();
  });

  it('shows a pending approval in place of the editor and answers it on click', async () => {
    const { state, vt } = await mountFullscreen();
    const onRespond = mock();
    const data = {
      id: 'req-1',
      tool_call_id: 'tc-1',
      tool_name: 'Bash',
      action: 'run command',
      description: '',
      display: [{ type: 'shell' as const, language: 'bash', command: 'rm -rf node_modules' }],
      choices: [
        { label: 'Allow', response: 'approved' as const },
        { label: 'Allow for session', response: 'approved_for_session' as const },
        { label: 'Reject', response: 'rejected' as const },
      ],
    };
    const panel = new ApprovalPanelComponent({ data }, onRespond, undefined, undefined, {
      layout: { maxBodyRows: 6 },
      isTerminalFocused: () => true,
    });
    // The click guard ignores a click within CLICK_GUARD_MS of the panel
    // appearing; age the panel past it so this case tests selection.
    agePastClickGuard(panel);
    state.editorContainer.clear();
    state.editorContainer.addChild(panel);
    const alt = state.ui as TuiAltScreen;
    alt.setFocus(panel);
    alt.renderNow();
    await vt.flush();

    const viewport = vt.getViewport().map((line) => stripAnsi(line));
    expect(viewport.some((line) => line.includes('Run this command?'))).toBe(true);
    // Each option keeps a summary row of its own, so the click lands on the
    // row that prints the label rather than on a shared run-on line.
    const rowIndex = viewport.findIndex((line) => line.includes('Allow'));
    expect(rowIndex).toBeGreaterThanOrEqual(0);
    const allowColumn = viewport[rowIndex]!.indexOf('Allow');
    expect(allowColumn).toBeGreaterThan(0);

    vt.sendInput(`[<0;${allowColumn + 1};${rowIndex + 1}M`);
    vt.sendInput(`[<0;${allowColumn + 1};${rowIndex + 1}m`);
    await vt.waitForRender();
    // The row says Allow, so the response must be the Allow choice — a body
    // row mapped onto the foot would answer a different choice.
    expect(onRespond).toHaveBeenCalledWith({ response: 'approved' });

    // Resolving the request puts the editor back.
    state.editorContainer.clear();
    state.editorContainer.addChild(state.editor);
    alt.setFocus(state.editor);
    alt.renderNow();
    await vt.flush();
    expect(
      vt
        .getViewport()
        .map((line) => stripAnsi(line))
        .some((l) => l.includes('Run this command?')),
    ).toBe(false);
    alt.stop();
  });

  it('keeps Home and End on the prompt while the transcript scrolls', async () => {
    const { state, vt } = await mountFullscreen();
    const alt = state.ui as TuiAltScreen;
    // Enough transcript that the primary ScrollView can scroll; before this,
    // the renderer consumed Home/End as soon as that was true.
    state.transcriptContainer.addChild(
      new Text(Array.from({ length: 200 }, (_, index) => `line ${index}`).join('\n'), 0, 0),
    );
    alt.renderNow();
    await vt.waitForRender();

    state.editor.setText('hello world');
    alt.setFocus(state.editor);
    alt.renderNow();
    await vt.waitForRender();
    expect(alt.viewportTop).toBeGreaterThan(0);

    vt.sendInput('\u001B[F');
    await vt.waitForRender();
    vt.sendInput('\u001B[H');
    await vt.waitForRender();

    // The viewport did not jump to the transcript's top or bottom: the keys
    // reached the editor, which still holds the text and the focus.
    expect(alt.getFocusedComponent()).toBe(state.editor);
    expect(state.editor.getText()).toBe('hello world');
    expect(alt.viewportTop).toBeGreaterThan(0);

    alt.stop();
  });

  it('keeps Ctrl-Shift-F opening transcript search from the prompt', async () => {
    const { state, vt } = await mountFullscreen();
    const alt = state.ui as TuiAltScreen;
    state.editor.setText('needle');
    alt.setFocus(state.editor);
    alt.renderNow();
    await vt.waitForRender();

    vt.sendInput('\u001B[102;6u');
    await vt.waitForRender();

    expect(
      vt
        .getViewport()
        .map((line) => stripAnsi(line))
        .some((line) => line.includes('Find in transcript')),
    ).toBe(true);

    alt.stop();
  });

  it('keeps PageDown on a dialog docked in the editor slot', async () => {
    const { state, vt } = await mountFullscreen();
    const alt = state.ui as TuiAltScreen;
    state.transcriptContainer.addChild(
      new Text(Array.from({ length: 200 }, (_, index) => `line ${index}`).join('\n'), 0, 0),
    );
    let closed = false;
    // Enough rows that paging the panel is visible in the viewport.
    const commands = Array.from({ length: 60 }, (_, index) => ({
      name: `cmd${index}`,
      aliases: [],
      description: `description ${index}`,
    }));
    const panel = new HelpPanelComponent({
      commands,
      onClose: () => {
        closed = true;
      },
    });
    state.editorContainer.clear();
    state.editorContainer.addChild(panel);
    alt.setFocus(panel);
    alt.renderNow();
    await vt.waitForRender();

    // Park the transcript away from its end so a viewport-consumed PageDown
    // would move it. With follow-end active both branches look identical.
    alt.scrollBy(-40);
    await vt.waitForRender();
    const transcriptTop = alt.viewportTop;
    expect(transcriptTop).toBeGreaterThan(0);
    const panelBefore = vt.getViewport().map(stripAnsi).join('\n');

    vt.sendInput('\u001B[6~');
    await vt.waitForRender();

    // The key went to the panel: the transcript stayed put and the panel's own
    // body scrolled instead.
    expect(alt.viewportTop).toBe(transcriptTop);
    expect(closed).toBe(false);
    expect(vt.getViewport().map(stripAnsi).join('\n')).not.toBe(panelBefore);

    alt.stop();
  });

  it('keeps a panel’s own paging keys when the panel is mounted in the editor slot', async () => {
    const { state, vt } = await mountFullscreen();
    const alt = state.ui as TuiAltScreen;
    state.transcriptContainer.addChild(
      new Text(Array.from({ length: 200 }, (_, index) => `line ${index}`).join('\n'), 0, 0),
    );
    const picker = makePicker();
    mountPanel(state, picker);
    alt.renderNow();
    await vt.waitForRender();

    // Park the transcript away from its end so a viewport-consumed PageDown
    // would move it.
    alt.scrollToTop();
    await vt.waitForRender();
    const transcriptTop = alt.viewportTop;
    expect(transcriptTop).toBe(0);
    expect(selectedOption(picker)).toBe('0');

    vt.sendInput('\u001B[6~');
    await vt.waitForRender();

    // The key went to the panel: it paged its own list and the transcript
    // stayed where it was.
    expect(selectedOption(picker)).toBe('8');
    expect(alt.viewportTop).toBe(transcriptTop);
    expect((picker as unknown as { ownsViewportKeys?: boolean }).ownsViewportKeys).toBe(true);

    alt.stop();
  });

  it('keeps the same panel paging in regular mode', async () => {
    const { state, vt } = await mountRegular();
    const picker = makePicker();
    mountPanel(state, picker);
    await vt.waitForRender();
    expect(selectedOption(picker)).toBe('0');

    vt.sendInput('\u001B[6~');
    await vt.waitForRender();

    expect(selectedOption(picker)).toBe('8');

    state.ui.stop();
  });

  it('scrolls a transcript setting preview that the terminal is too short for', async () => {
    const { state, vt } = await mountFullscreen(24);
    onTestFinished(() => {
      state.ui.stop();
    });
    state.transcriptContainer.addChild(
      new Text(Array.from({ length: 40 }, (_, i) => `transcript ${String(i + 1)}`).join('\n'), 0, 0),
    );
    showSettingsSelector(editorReplacementHost(state));
    for (let i = 0; i < 4; i++) vt.sendInput('\u001B[B');
    vt.sendInput('\r');
    await vt.waitForRender();
    const panel = (): string[] => screenRows(vt).map((row) => row.replace(/[┃│]$/, '').trim());
    const borders = (): number[] => panel().flatMap((row, index) => (/^─{20,}$/.test(row) ? [index] : []));
    const summary = 'Thought for 3s, read 1 file, ran 1 command, edited 1 file +1 -1';

    let rows = panel();
    expect(rows).toContain('Tool call density');
    expect(rows).toContain('↑↓ navigate · ←→ page · Enter select · Esc cancel · shift+↑/↓ scroll');
    const frame = borders();
    expect(frame).toHaveLength(2);
    const bottom = frame[1] ?? rows.length;
    const label = rows.indexOf('Preview');
    expect(label).toBeGreaterThan(rows.indexOf('Detailed'));
    const content = label + 2;
    expect(rows.slice(label, content + 1)).toEqual(['Preview', '', summary]);

    vt.sendInput('\u001B[1;2B');
    await vt.waitForRender();
    rows = panel();
    expect(rows.slice(label, content)).toEqual(['Preview', '']);
    expect(rows).not.toContain(summary);

    vt.sendInput('\u001B[1;2A');
    await vt.waitForRender();
    expect(panel().slice(label, content + 1)).toEqual(['Preview', '', summary]);

    const transcriptTop = (state.ui as TuiAltScreen).viewportTop;
    vt.sendInput(`\u001B[<64;5;${String(frame[1]! + 1)}M`);
    await vt.waitForRender();
    expect((state.ui as TuiAltScreen).viewportTop).toBe(transcriptTop);

    vt.sendInput('\u001B[B');
    await vt.waitForRender();
    rows = panel();
    expect(rows).toContain('❯ Balanced');
    expect(rows.slice(label, content + 1)).toEqual(['Preview', '', 'Thought for 3s, read 1 file']);
    expect(borders()).toEqual(frame);
  });

  it('delivers a real terminal click to a panel docked in the editor slot', async () => {
    const { state, vt } = await mountFullscreen();
    const alt = state.ui as TuiAltScreen;
    const picked: string[] = [];
    const picker = new ChoicePickerComponent({
      title: 'pick',
      options: PICKER_OPTIONS,
      currentValue: 'opt0',
      onSelect: (value) => picked.push(value),
      onCancel: () => {},
    });
    mountPanel(state, picker);
    alt.renderNow();
    await vt.waitForRender();

    // The click has to land past the settling window, or it is the click that
    // opened the panel and the panel ignores it.
    await new Promise<void>((resolve) => setTimeout(resolve, 400));

    const rows = vt.getViewport().map(stripAnsi);
    const row = rows.findIndex((line) => line.includes('option 5'));
    const column = rows[row]?.indexOf('option 5') ?? 0;
    expect(row).toBeGreaterThan(0);

    vt.sendInput(`[<0;${column + 1};${row + 1}M`);
    vt.sendInput(`[<0;${column + 1};${row + 1}m`);
    await vt.waitForRender();

    expect(picked).toEqual(['opt5']);

    alt.stop();
  });

  it('leaves the transcript viewport in charge of a component that claims no keys', async () => {
    const { state, vt } = await mountFullscreen();
    const alt = state.ui as TuiAltScreen;
    state.transcriptContainer.addChild(
      new Text(Array.from({ length: 200 }, (_, index) => `line ${index}`).join('\n'), 0, 0),
    );
    const plain: Component = {
      render: () => ['plain'],
      invalidate: () => {},
    };
    state.editorContainer.clear();
    state.editorContainer.addChild(plain);
    alt.setFocus(plain);
    alt.renderNow();
    await vt.waitForRender();
    alt.scrollToTop();
    await vt.waitForRender();
    const transcriptTop = alt.viewportTop;

    vt.sendInput('\u001B[6~');
    await vt.waitForRender();

    // Nothing claimed the key, so the viewport paged the transcript.
    expect(alt.viewportTop).toBeGreaterThan(transcriptTop);

    alt.stop();
  });
});

function addReadGroupForSwitch(state: ReturnType<typeof createTUIState>): void {
  const thinking = new ThinkingComponent('reasoning', true, 'finalized');
  thinking.finalize({ known: true, ms: 3000 });
  state.transcriptContainer.addChild(thinking);
  for (let i = 0; i < 6; i++) {
    state.transcriptContainer.addChild(
      new ToolCallComponent(
        { id: `read-${i}`, name: 'Read', args: { path: `/work/file-${i}.ts` } },
        { tool_call_id: `read-${i}`, output: 'content', is_error: false },
        undefined,
        '/work',
      ),
    );
  }
}

describe('runtime TUI mode switching', () => {
  function mountKimiTui(
    initialMode: 'regular' | 'fullscreen',
    options: { copyOnSelect?: boolean; height?: number; wheelScrollLines?: WheelScrollLines } = {},
  ): {
    tui: KimiTUI;
    vt: VirtualTerminal;
    setProgress: ReturnType<typeof spyOn>;
  } {
    const input: KimiTUIStartupInput = {
      cliOptions: {
        session: undefined,
        continue: false,
        yolo: false,
        auto: false,
        plan: false,
        model: undefined,
        outputFormat: undefined,
        prompt: undefined,
        skillsDirs: [],
        agent: undefined,
        agentFiles: [],
        environment: undefined,
      },
      tuiConfig: {
        theme: 'dark',
        disablePasteBurst: false,
        copyOnSelect: options.copyOnSelect ?? true,
        wheelScrollLines: options.wheelScrollLines,
        locale: 'en',
        editorCommand: null,
        notifications: { enabled: true, condition: 'unfocused' },
        upgrade: { autoInstall: true },
        transcript: { toolCallDensity: 'compact', thinking: 'grouped' },
        tuiMode: initialMode,
      },
      version: '0.0.0-test',
      workDir: '/tmp/kimi-test',
    };
    const tui = new KimiTUI(
      { onConfigSectionChanged: () => () => {}, onConfigDiagnosticsChanged: () => () => {}, track: () => {} } as never,
      input,
    );
    const setProgress = spyOn(tui.state.terminal, 'setProgress').mockImplementation(() => {});
    const vt = new VirtualTerminal(WIDTH, options.height ?? HEIGHT);
    (tui.state.ui as { terminal: Terminal }).terminal = vt;
    mountFooter(tui.state);
    setEditorSlot(tui.state, tui.state.editor);
    tui.state.ui.setFocus(tui.state.editor);
    tui.state.ui.start();
    onTestFinished(() => {
      tui.state.ui.stop();
    });
    return { tui, vt, setProgress };
  }

  function footerEverShowsGroupingTip(tui: KimiTUI): boolean {
    const groupingText = getTranscriptGroupingTip().text;
    let tickNow = 0;
    const nowSpy = spyOn(Date, 'now').mockImplementation(() => tickNow);
    try {
      for (let tick = 0; tick < 60; tick++) {
        tickNow = tick * 10_000;
        const rendered = stripAnsi(tui.state.footer.render(160).join('\n'));
        if (rendered.includes(groupingText)) return true;
      }
      return false;
    } finally {
      nowSpy.mockRestore();
    }
  }

  function installFocusProbe(
    ui: KimiTUI['state']['ui'],
    terminalState: KimiTUI['state']['terminalState'],
    onFocusEvent: (focused: boolean) => void,
  ): () => void {
    return ui.addInputListener((data) => {
      if (data === TERMINAL_FOCUS_IN) {
        onFocusEvent(terminalState.focused);
      }
      return undefined;
    });
  }

  function renderSecondLine(component: { render(width: number): string[] }, width: number): string {
    return stripAnsi(component.render(width)[1] ?? '');
  }

  function renderFirstLine(component: { render(width: number): string[] }, width: number): string {
    return stripAnsi(component.render(width)[0] ?? '');
  }

  it('switches regular -> fullscreen -> regular preserving editor draft, notify history, queue, footer tips, transcript grouping, NotifyUser prefix, and Mermaid Copy Source', async () => {
    setExperimentalFeatures([{ id: 'notify_user', enabled: true }]);
    onTestFinished(() => {
      setExperimentalFeatures([]);
    });

    const { tui, vt } = mountKimiTui('regular');
    const stableUi = tui.state.ui;
    const stableQueueContainer = tui.state.queueContainer;
    const stableStatusSurfaceContainer = tui.state.statusSurfaceContainer;

    tui.state.editor.setText('draft survives switch');
    tui.state.notifyPanel.upsert({ id: 'n1', agentId: 'main', time: 0, text: 'main update' });
    tui.state.notifyPanel.upsert({
      id: 'n2',
      agentId: 'agent-1',
      agentName: 'explore',
      time: 1,
      text: 'explore update',
    });
    tui.state.notifyPanel.focus();
    tui.state.notifyPanel.prevChannel();
    tui.state.notifyPanel.upsert({
      id: 'n3',
      agentId: 'agent-1',
      agentName: 'explore',
      time: 2,
      text: 'explore unread update',
    });

    tui.state.queuedMessages.push(
      { text: 'queued one' },
      { text: 'queued two' },
      { text: 'queued three' },
      { text: 'queued four' },
    );
    tui.updateQueueDisplay();

    addReadGroupForSwitch(tui.state);
    const notifyTool = new ToolCallComponent(
      {
        id: 'notify-1',
        name: 'NotifyUser',
        args: { title: 'Build finished', message: 'All green' },
      },
      { tool_call_id: 'notify-1', output: 'Update shown to the user.', is_error: false },
      tui.state.ui,
      '/work',
    );
    tui.state.transcriptContainer.addChild(notifyTool);
    const mermaidMsg = new AssistantMessageComponent(true);
    mermaidMsg.updateContent('```mermaid\ngraph LR\n  A --> B\n```');
    tui.state.transcriptContainer.addChild(mermaidMsg);
    await vt.waitForRender();

    expect(tui.state.ui).toBeInstanceOf(TuiMainScreen);
    expect(tui.state.dockContainer).toBeUndefined();
    expect(tui.state.transcriptView).toBeUndefined();
    expect(footerEverShowsGroupingTip(tui)).toBe(false);
    expect(stripAnsi(mermaidMsg.render(100).join('\n'))).not.toContain('[Copy Source]');
    const regularNotifyHeader = renderSecondLine(notifyTool, 100);
    expect(regularNotifyHeader).toContain('Build finished');

    expect(tui.switchTuiMode('fullscreen')).toEqual({
      status: 'switched',
      from: 'regular',
      to: 'fullscreen',
    });
    await vt.waitForRender();

    expect(tui.state.ui).toBe(stableUi);
    expect(tui.state.ui).toBeInstanceOf(TuiAltScreen);
    expect(tui.state.queueContainer).toBe(stableQueueContainer);
    expect(tui.state.statusSurfaceContainer).toBe(stableStatusSurfaceContainer);
    expect(tui.state.dockContainer).toBeDefined();
    expect(tui.state.transcriptView).toBeDefined();
    expect(tui.state.editor.getText()).toBe('draft survives switch');
    expect(tui.state.editor.focused).toBe(true);
    expect(tui.state.notifyPanel.getChannels()).toEqual([
      { label: 'main', entries: [{ id: 'n1', text: 'main update' }], unread: 0 },
      {
        label: 'explore',
        entries: [
          { id: 'n2', text: 'explore update' },
          { id: 'n3', text: 'explore unread update' },
        ],
        unread: 1,
      },
    ]);
    expect(stripAnsi(tui.state.queueContainer.render(100).join('\n'))).toContain('queued four');
    expect(footerEverShowsGroupingTip(tui)).toBe(true);
    expect(stripAnsi(tui.state.transcriptContainer.render(100).join('\n'))).toContain(
      'Thought for 3s, read 6 files',
    );
    const fullscreenNotifyHeader = renderSecondLine(notifyTool, 100);
    expect(fullscreenNotifyHeader).toContain('Build finished');
    expect(fullscreenNotifyHeader).not.toBe(regularNotifyHeader);
    expect(stripAnsi(mermaidMsg.render(100).join('\n'))).toContain('[Copy Source]');

    expect(tui.switchTuiMode('regular')).toEqual({
      status: 'switched',
      from: 'fullscreen',
      to: 'regular',
    });
    await vt.waitForRender();

    expect(tui.state.ui).toBe(stableUi);
    expect(tui.state.ui).toBeInstanceOf(TuiMainScreen);
    expect(tui.state.dockContainer).toBeUndefined();
    expect(tui.state.transcriptView).toBeUndefined();
    expect(tui.state.editor.getText()).toBe('draft survives switch');
    expect(tui.state.editor.focused).toBe(true);
    expect(tui.state.notifyPanel.getEntries().map((entry) => entry.id)).toEqual(['n1', 'n2', 'n3']);
    expect(tui.state.notifyPanel.getChannels()[1]?.unread).toBe(1);
    expect(footerEverShowsGroupingTip(tui)).toBe(false);
    expect(stripAnsi(tui.state.transcriptContainer.render(100).join('\n'))).not.toContain(
      'Thought for 3s, read 6 files',
    );
    expect(renderSecondLine(notifyTool, 100)).toBe(regularNotifyHeader);
    expect(stripAnsi(mermaidMsg.render(100).join('\n'))).not.toContain('[Copy Source]');
  });

  it('activates EditorKeyboardController selection copy after cold-starting in regular and switching to fullscreen', async () => {
    copyTextToClipboard.mockResolvedValueOnce('native');
    const { tui, vt } = mountKimiTui('regular', { copyOnSelect: false });
    tui.state.transcriptContainer.addChild(new Text('selectable phrase', 0, 0));
    await vt.waitForRender();

    expect(tui.switchTuiMode('fullscreen')).toEqual({
      status: 'switched',
      from: 'regular',
      to: 'fullscreen',
    });
    await vt.waitForRender();

    const rows = screenRows(vt);
    const row = rows.findIndex((line) => line.includes('selectable phrase'));
    expect(row).toBeGreaterThanOrEqual(0);
    const col = rows[row]!.indexOf('selectable phrase');
    vt.sendInput(`\u001B[<0;${String(col + 1)};${String(row + 1)}M`);
    vt.sendInput(`\u001B[<32;${String(col + 17)};${String(row + 1)}M`);
    vt.sendInput(`\u001B[<0;${String(col + 17)};${String(row + 1)}m`);
    await vt.waitForRender();

    expect((tui.state.ui as TuiAltScreen).hasActiveSelection()).toBe(true);
    vt.sendInput('\u0003');
    expect(copyTextToClipboard).toHaveBeenLastCalledWith('selectable phrase');
    expect((tui.state.ui as TuiAltScreen).hasActiveSelection()).toBe(false);
  });

  it('re-enables DECSET 1004 after fullscreen -> regular while preserving listener order (ClipboardImageHint before TerminalFocus)', async () => {
    const { tui, vt } = mountKimiTui('fullscreen');
    const internal = tui as unknown as {
      terminalFocusTrackingDispose: (() => void) | undefined;
    };
    let sawFocusBeforeTerminalHandler: boolean | undefined;
    const disposeHintProbe = installFocusProbe(tui.state.ui, tui.state.terminalState, (focused) => {
      sawFocusBeforeTerminalHandler = focused;
    });
    const disposeFocus = installTerminalFocusTracking(tui.state);
    internal.terminalFocusTrackingDispose = disposeFocus;
    onTestFinished(() => {
      disposeHintProbe();
      disposeFocus();
    });
    await vt.waitForRender();

    const writes: string[] = [];
    const writeSpy = spyOn(vt, 'write').mockImplementation((data: string) => {
      writes.push(data);
    });
    onTestFinished(() => {
      writeSpy.mockRestore();
    });

    expect(tui.switchTuiMode('regular')).toEqual({
      status: 'switched',
      from: 'fullscreen',
      to: 'regular',
    });

    const disableIdx = writes.findIndex((chunk) => chunk.includes('\u001B[?1004l'));
    const reenableIdx = writes.findLastIndex((chunk) => chunk.includes(ENABLE_TERMINAL_FOCUS_REPORTING));
    expect(disableIdx).toBeGreaterThanOrEqual(0);
    expect(reenableIdx).toBeGreaterThan(disableIdx);

    vt.sendInput(TERMINAL_FOCUS_OUT);
    expect(tui.state.terminalState.focused).toBe(false);
    vt.sendInput(TERMINAL_FOCUS_IN);
    expect(sawFocusBeforeTerminalHandler).toBe(false);
    expect(tui.state.terminalState.focused).toBe(true);
  });

  it('restores active OSC 9;4 terminal progress after switching mode while busy', async () => {
    const { tui, vt, setProgress } = mountKimiTui('regular');
    tui.state.terminalState.supportsProgress = true;
    tui.state.livePane.mode = 'waiting';
    tui.state.appState.streamingPhase = 'waiting';
    tui.updateActivityPane();
    expect(setProgress).toHaveBeenLastCalledWith(true);
    setProgress.mockClear();

    expect(tui.switchTuiMode('fullscreen')).toEqual({
      status: 'switched',
      from: 'regular',
      to: 'fullscreen',
    });
    await vt.waitForRender();

    expect(setProgress).toHaveBeenCalledWith(true);
  });

  it('blocks switching during screen takeover, editor replacement, or active dialog without mutating layout', async () => {
    const { tui, vt } = mountKimiTui('regular');
    await vt.waitForRender();

    const viewer = new Text('screen takeover viewer', 0, 0);
    const takeover = beginScreenTakeover(tui.state.ui, viewer);
    expect(tui.switchTuiMode('fullscreen')).toEqual({
      status: 'blocked',
      reason: 'screen-takeover',
    });
    expect(tui.state.ui.mode).toBe('regular');
    expect(tui.state.ui.children).toEqual([viewer]);
    endScreenTakeover(tui.state.ui, takeover);

    tui.state.editorReplacementMounted = true;
    expect(tui.switchTuiMode('fullscreen')).toEqual({
      status: 'blocked',
      reason: 'editor-replacement',
    });
    expect(tui.state.ui.mode).toBe('regular');
    tui.state.editorReplacementMounted = false;

    tui.state.activeDialog = 'help';
    expect(tui.switchTuiMode('fullscreen')).toEqual({
      status: 'blocked',
      reason: 'editor-replacement',
    });
    expect(tui.state.ui.mode).toBe('regular');
    tui.state.activeDialog = null;

    expect(tui.switchTuiMode('fullscreen')).toEqual({
      status: 'switched',
      from: 'regular',
      to: 'fullscreen',
    });
  });

  it('preserves main-screen scrollback without CSI 3J when applyReloadedTuiConfig switches regular -> fullscreen -> regular', async () => {
    setEnv('KIMI_CODE_TUI_FULL_SCREEN', '');
    setEnv('KIMI_CODE_EXPERIMENTAL_FLAG', '');
    setEnv('TERM', 'xterm-256color');
    setEnv('TERMUX_VERSION', '');
    setEnv('TMUX', '');
    onTestFinished(() => {
      restoreEnvs();
    });

    const { tui, vt } = mountKimiTui('regular', { height: 12 });
    const host = tui as unknown as SlashCommandHost;
    for (let index = 1; index <= 18; index++) {
      const label = `RELOAD_ROW_${String(index).padStart(2, '0')}`;
      tui.state.transcriptContainer.addChild(new Text(label, 0, 0));
    }
    tui.state.ui.requestRender();
    await vt.waitForRender();
    expect(vt.getScrollBuffer().filter((row) => row.trim() === 'RELOAD_ROW_01')).toHaveLength(1);

    const writeSpy = spyOn(vt, 'write');
    await applyReloadedTuiConfig(host, {
      ...currentTuiConfig(host),
      tuiMode: 'fullscreen',
    });
    expect(tui.state.ui).toBeInstanceOf(TuiAltScreen);
    await vt.waitForRender();

    await applyReloadedTuiConfig(host, {
      ...currentTuiConfig(host),
      tuiMode: 'regular',
    });
    expect(tui.state.ui).toBeInstanceOf(TuiMainScreen);
    await vt.waitForRender();

    expect(writeSpy.mock.calls.every(([chunk]) => !chunk.includes('\u001B[3J'))).toBe(true);
    const buffer = vt.getScrollBuffer();
    expect(buffer.filter((row) => row.trim() === 'RELOAD_ROW_01')).toHaveLength(1);
    expect(buffer.some((row) => row.trim() === 'RELOAD_ROW_18')).toBe(true);
  });

  it('refreshes /find autocomplete, wheelScrollLines, and active BtwPanelComponent across live mode switches', async () => {
    const { tui, vt } = mountKimiTui('regular', { height: 18, wheelScrollLines: 4 });
    tui.refreshSlashCommandAutocomplete();
    const stableBtwContainer = tui.state.btwPanelContainer;
    tui.state.transcriptContainer.addChild(
      new Text(
        `needle target\n${Array.from({ length: 50 }, (_, index) => `transcript line ${String(index + 1)}`).join('\n')}`,
        0,
        0,
      ),
    );
    const btwPanel = new BtwPanelComponent({
      markdownTheme: createMarkdownTheme(),
      canUseScrollKeys: () => true,
      terminalRows: () => vt.rows,
      fullscreen: false,
      onPrompt: () => {},
    });
    btwPanel.submit('side check');
    btwPanel.appendAnswer(Array.from({ length: 12 }, (_, index) => `btw-${String(index + 1)}`).join('\n\n'));
    btwPanel.markDone();
    tui.state.btwPanelContainer.addChild(new Spacer(1));
    tui.state.btwPanelContainer.addChild(btwPanel);
    await vt.waitForRender();

    vt.sendInput('/fin');
    await vt.waitForRender();
    expect(stripAnsi(tui.state.editor.render(80).join('\n'))).not.toContain('Search conversation');
    tui.state.editor.setText('');

    expect(tui.switchTuiMode('fullscreen')).toEqual({
      status: 'switched',
      from: 'regular',
      to: 'fullscreen',
    });
    await vt.waitForRender();

    expect(tui.state.btwPanelContainer).toBe(stableBtwContainer);
    expect(screenRows(vt).join('\n')).toContain('↑↓ scroll');
    expect(screenRows(vt).join('\n')).toContain('btw-12');

    const alt = tui.state.ui as TuiAltScreen;
    const beforeTop = alt.viewportTop;
    vt.sendInput('\u001B[<64;1;1M');
    await vt.waitForRender();
    expect(beforeTop - alt.viewportTop).toBe(4);

    vt.sendInput('/fin');
    await vt.waitForRender();
    expect(stripAnsi(tui.state.editor.render(80).join('\n'))).toContain('Search');
    tui.state.editor.setText('');

    dispatchInput(tui as unknown as SlashCommandHost, '/find needle');
    await vt.waitForRender();
    expect(screenRows(vt).join('\n')).toContain('1/1');
    expect(tui.switchTuiMode('regular')).toEqual({ status: 'blocked', reason: 'active-overlay' });

    vt.sendInput('\u001B');
    await vt.waitForRender();

    expect(tui.switchTuiMode('regular')).toEqual({
      status: 'switched',
      from: 'fullscreen',
      to: 'regular',
    });
    await vt.waitForRender();

    expect(tui.state.btwPanelContainer).toBe(stableBtwContainer);
    expect(renderFirstLine(btwPanel, 60)).toMatch(/^╭ BTW ─/);
    vt.sendInput('/fin');
    await vt.waitForRender();
    expect(stripAnsi(tui.state.editor.render(80).join('\n'))).not.toContain('Search');
  });
});
