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
  TuiDomScreen,
  TuiMainScreen,
  type WheelScrollLines,
} from '@moonshot-ai/pi-tui';
import type { WorkspaceTrustInfo } from '@moonshot-ai/kimi-code-sdk';
import chalk from 'chalk';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { currentTuiConfig, showSettingsSelector } from '#/tui/commands/config';
import { setExperimentalFeatures } from '#/tui/commands/experimental-flags';
import { handleGoalCommand } from '#/tui/commands/goal';
import { applyReloadedTuiConfig } from '#/tui/commands/reload';
import { dispatchInput, type SlashCommandHost } from '#/tui/commands/dispatch';
import { GutterContainer } from '#/tui/components/chrome/gutter-container';
import { MoonLoader } from '#/tui/components/chrome/moon-loader';
import { AssistantMessageComponent } from '#/tui/components/messages/assistant-message';
import { StatusMessageComponent } from '#/tui/components/messages/status-message';
import { ThinkingComponent } from '#/tui/components/messages/thinking';
import { ToolCallComponent } from '#/tui/components/messages/tool-call';
import { UserMessageComponent } from '#/tui/components/messages/user-message';
import * as userMessages from '#/tui/components/messages/user-message';
import { ActivityPaneComponent } from '#/tui/components/panes/activity-pane';
import { BtwPanelComponent } from '#/tui/components/panes/btw-panel';
import { SurveyPanelComponent } from '#/tui/components/panes/survey-panel';
import { CHROME_GUTTER } from '#/tui/constant/rendering';
import { ENABLE_TERMINAL_FOCUS_REPORTING } from '#/tui/constant/terminal';
import { TRANSCRIPT_GROUPING_TIP } from '#/tui/constant/tips';
import { createTUIState, KimiTUI, type KimiTUIOptions, type KimiTUIStartupInput } from '#/tui/kimi-tui';
import { ApprovalPanelComponent } from '#/tui/components/dialogs/approval-panel';
import { ChoicePickerComponent } from '#/tui/components/dialogs/choice-picker';
import { GoalStartPermissionPromptComponent } from '#/tui/components/dialogs/goal-start-permission-prompt';
import { SettingsSelectorComponent } from '#/tui/components/dialogs/settings-selector';
import { TrustPromptComponent } from '#/tui/components/dialogs/trust-prompt';
import { WorkspaceSelectorComponent } from '#/tui/components/dialogs/workspace-selector';
import { NotifyController } from '#/tui/controllers/notify';
import { DEFAULT_LOCALE, setLocale } from '#/tui/i18n';
import {
  editorSlotComponent,
  isBlockingPromptPending,
  mountFooter,
  setEditorSlot,
} from '#/tui/tui-state';
import { currentTheme } from '#/tui/theme';
import { createMarkdownTheme } from '#/tui/theme/pi-tui-theme';
import type { AppState, TranscriptEntry } from '#/tui/types';
import { beginScreenTakeover, endScreenTakeover } from '#/tui/utils/screen-takeover';
import {
  installTerminalFocusTracking,
  TERMINAL_FOCUS_IN,
  TERMINAL_FOCUS_OUT,
} from '#/tui/utils/terminal-focus';
import { markTranscriptComponent } from '#/tui/utils/transcript-component-metadata';
import { clipboardHasImage } from '#/utils/clipboard/clipboard-has-image';

import { VirtualTerminal } from '../../../../packages/pi-tui/test/virtual-terminal';

const clipboardText = vi.hoisted(() => ({
  copyTextToClipboard: vi.fn<(text: string) => Promise<'native' | 'osc52'>>(async () => 'native'),
}));
vi.mock('#/utils/clipboard/clipboard-text', () => clipboardText);
vi.mock('#/utils/clipboard/clipboard-has-image', () => ({ clipboardHasImage: vi.fn(async () => false) }));

const WIDTH = 120;
const HEIGHT = 30;

function fakeInitialAppState(): AppState {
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

  mountFooter(state);
  state.editorContainer.addChild(state.editor);
  state.ui.setFocus(state.editor);
  state.ui.start();
  await vt.waitForRender();
  return { state, vt };
}

function screenRows(vt: VirtualTerminal): string[] {
  return vt.getViewport().map((row) => stripAnsi(row).trimEnd());
}

function boldInverseRuns(vt: VirtualTerminal): string[] {
  const runs: string[] = [];
  for (let y = 0; y < vt.rows; y++) {
    let text = '';
    for (let x = 0; x <= vt.columns; x++) {
      const cell = x < vt.columns ? vt.getCell(x, y) : undefined;
      if (cell?.bold && cell.inverse) {
        text += cell.chars;
      } else if (text !== '') {
        runs.push(text);
        text = '';
      }
    }
  }
  return runs;
}

function sameBackgrounds(vt: VirtualTerminal, a: number, b: number): boolean {
  return Array.from({ length: vt.columns }, (_, x) => vt.getCell(x, a)).every((cell, x) => {
    const other = vt.getCell(x, b);
    return cell.bgMode === other.bgMode && cell.bg === other.bg;
  });
}

function editorReplacementHost(state: ReturnType<typeof createTUIState>): SlashCommandHost {
  const host = {
    state,
    surveyController: { notifyDisplaced: () => {} },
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

function updateQueueDisplay(state: ReturnType<typeof createTUIState>): void {
  const host = {
    state,
    deferUserMessages: false,
    isSteeringQueuedMessages: () => false,
    promptPredictionController: {},
  } as unknown as KimiTUI;
  KimiTUI.prototype.updateQueueDisplay.call(host);
}

function pendingApproval(): NonNullable<ReturnType<typeof createTUIState>['livePane']['pendingApproval']> {
  return {
    data: {
      id: 'call-1',
      tool_call_id: 'call-1',
      tool_name: 'Bash',
      action: 'run',
      description: '',
      display: [],
      choices: [{ label: 'Approve once', response: 'approved' }],
    },
  };
}

function pillLines(state: ReturnType<typeof createTUIState>): readonly string[] {
  const root = (state.ui as TuiAltScreen).getLayoutRoot() as VStack;
  const transcript = root.children[0] as VStack;
  return transcript.children[0]!.render(state.ui.terminal.columns);
}

function groupTranscript(state: ReturnType<typeof createTUIState>): void {
  const view = state.transcriptView;
  if (view === undefined) throw new Error('transcript view missing');
  state.transcriptContainer.setPresentationOptions({ fullscreen: true, toolCallDensity: 'compact', thinking: 'grouped' });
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

function addReadGroup(state: ReturnType<typeof createTUIState>): void {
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
  vi.spyOn(state.terminal, 'setProgress').mockImplementation(() => {});
  const vt = new VirtualTerminal(WIDTH, HEIGHT);
  (state.ui as { terminal: Terminal }).terminal = vt;
  mountFooter(state);
  state.editorContainer.addChild(state.editor);
  state.ui.setFocus(state.editor);
  state.ui.start();
  return { driver, vt };
}

async function clickRow(vt: VirtualTerminal, row: number): Promise<void> {
  vt.sendInput(`\u001B[<0;5;${row + 1}M`);
  vt.sendInput(`\u001B[<0;5;${row + 1}m`);
  await vt.waitForRender();
}

describe('fullscreen layout', () => {
  it.each([
    ['a native copy', () => Promise.resolve('native' as const), 'Copied!', 'en'],
    ['a native copy in Chinese', () => Promise.resolve('native' as const), '已复制', 'zh'],
    ['an unverified OSC 52 copy', () => Promise.resolve('osc52' as const), 'Copied via terminal', 'en'],
    [
      'a failed copy',
      () => Promise.reject(new Error('Clipboard unavailable: install `xclip` or `xsel`, or check X11 access')),
      'Clipboard unavailable: install `xclip` or `xsel`',
      'en',
    ],
  ] as const)('copies a dragged selection through the app clipboard and flashes %s', async (_name, copy, flash, locale) => {
    setLocale(locale);
    onTestFinished(() => {
      setLocale(DEFAULT_LOCALE);
    });
    clipboardText.copyTextToClipboard.mockImplementationOnce(copy);
    const { state, vt } = await mountFullscreen();
    state.transcriptContainer.addChild(new Text('hello world', 0, 0));
    (state.ui as TuiAltScreen).renderNow();
    await vt.flush();
    const row = screenRows(vt).findIndex((line) => line.includes('hello world'));
    const col = screenRows(vt)[row]!.indexOf('hello world');

    vt.sendInput(`\u001B[<0;${col + 1};${row + 1}M`);
    vt.sendInput(`\u001B[<32;${col + 11};${row + 1}M`);
    vt.sendInput(`\u001B[<0;${col + 11};${row + 1}m`);

    expect(clipboardText.copyTextToClipboard).toHaveBeenLastCalledWith('hello world');
    await vi.waitFor(() => {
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
    vt.sendInput('\u001B[102;6u');
    vt.sendInput('four');
    await vt.waitForRender();
    expect(vt.getViewport().some((line) => line.includes('1/1'))).toBe(true);
    expect(pillLines(state)).toEqual([]);
    expect(vt.getViewport().some((line) => stripAnsi(line).includes('❯ four'))).toBe(true);
    expect(boldInverseRuns(vt)).toEqual(['four']);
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
    const copy = clipboardText.copyTextToClipboard;
    copy.mockClear();
    await alt.copyActiveSelectionToClipboard();
    expect(copy).toHaveBeenCalledWith('alpha');
    copy.mockClear();
    alt.scrollBy(1);
    await vt.waitForRender();
    expect(pillLines(state)).toHaveLength(1);
    await alt.copyActiveSelectionToClipboard();
    expect(copy).toHaveBeenCalledWith('alpha');
    copy.mockClear();
    alt.scrollBy(-1);
    await vt.waitForRender();
    expect(pillLines(state)).toEqual([]);
    await alt.copyActiveSelectionToClipboard();
    expect(copy).toHaveBeenCalledWith('alpha');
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
    vt.sendInput('\u001B[102;6u');
    vt.sendInput('needle');
    await vt.waitForRender();
    expect(vt.getViewport().some((line) => line.includes('1/1'))).toBe(true);
    expect(pillLines(state)).toEqual([]);
    expect(boldInverseRuns(vt)).toEqual(['needle']);

    alt.scrollToTop();
    alt.scrollBy(2);
    await vt.waitForRender();
    expect(alt.viewportTop).toBe(2);
    expect(pillLines(state)).toEqual([]);
    expect(vt.getViewport()[0]).toContain('needle question');

    alt.scrollToBottom();
    await vt.waitForRender();
    expect(pillLines(state)).toHaveLength(1);
    expect(vt.getViewport()[0]).toContain('needle question');
    expect(vt.getViewport().some((line) => line.includes('1/1'))).toBe(true);
    expect(boldInverseRuns(vt)).toEqual([]);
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
    const measure = vi.spyOn(userMessages, 'userMessageLineHeights');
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

  it('keeps the viewport anchored when bottom collapse removes lines', async () => {
    const { state, vt } = await mountFullscreen();
    const first = new Text(Array.from({ length: 20 }, (_, i) => `first ${i}`).join('\n'), 0, 0);
    state.transcriptContainer.addChild(first);
    state.transcriptContainer.addChild(new Text(Array.from({ length: 20 }, (_, i) => `second ${i}`).join('\n'), 0, 0));
    const alt = state.ui as TuiAltScreen;
    alt.renderNow();
    alt.scrollToTop();
    alt.scrollBy(5);
    await vt.waitForRender();
    const before = alt.viewportTop;
    if (state.transcriptView === undefined) throw new Error('transcript view missing');

    state.transcriptView.withBottomAnchor(() => {
      state.transcriptContainer.replaceChild(
        first,
        new Text(Array.from({ length: 15 }, (_, i) => `first ${i}`).join('\n'), 0, 0),
      );
    }, 5);
    alt.renderNow();
    await vt.flush();

    expect(alt.viewportTop).toBe(before - 5);
    alt.stop();
  });

  it('keeps following the transcript end after a click expands a group', async () => {
    const { state, vt } = await mountFullscreen();
    groupTranscript(state);
    state.transcriptContainer.addChild(new Text('body\n'.repeat(40), 0, 0));
    addReadGroup(state);
    const alt = state.ui as TuiAltScreen;
    alt.renderNow();
    await vt.flush();
    const title = screenRows(vt).findIndex((row) => row.includes('read 6 files'));
    expect(title).toBeGreaterThan(0);

    await clickRow(vt, title);
    state.transcriptContainer.addChild(new Text('final answer', 0, 0));
    alt.renderNow();
    await vt.flush();

    const rows = screenRows(vt);
    expect(rows.some((row) => row.includes('final answer'))).toBe(true);
    expect(rows.some((row) => row.includes('Jump to bottom'))).toBe(false);
    expect(rows.some((row) => row.includes('Read file-5.ts'))).toBe(true);
    alt.stop();
  });

  it('keeps a clicked group title in place when the transcript is scrolled up', async () => {
    const { state, vt } = await mountFullscreen();
    groupTranscript(state);
    state.transcriptContainer.addChild(new Text('top\n'.repeat(5), 0, 0));
    addReadGroup(state);
    state.transcriptContainer.addChild(new Text('body\n'.repeat(40), 0, 0));
    const alt = state.ui as TuiAltScreen;
    alt.renderNow();
    alt.scrollToTop();
    await vt.waitForRender();
    const title = screenRows(vt).findIndex((row) => row.includes('read 6 files'));
    expect(title).toBeGreaterThan(0);

    await clickRow(vt, title);

    const rows = screenRows(vt);
    expect(rows[title]).toContain('read 6 files');
    expect(rows.slice(title + 1).some((row) => row.includes('Read file-0.ts'))).toBe(true);
    alt.stop();
  });

  it('leaves a temporary fullscreen viewer alone and resumes the transcript when restored', async () => {
    const { state, vt } = await mountFullscreen();
    const alt = state.ui as TuiAltScreen;
    const takeover = beginScreenTakeover(alt, new Text('temporary viewer', 0, 0));
    const body = new Text('body\n'.repeat(40), 0, 0);
    const renderBody = vi.spyOn(body, 'render');
    state.transcriptContainer.addChild(body);
    alt.renderNow();
    await vt.flush();
    expect(screenRows(vt)).toEqual(['temporary viewer', ...Array<string>(HEIGHT - 1).fill('')]);
    expect(renderBody).not.toHaveBeenCalled();
    endScreenTakeover(alt, takeover);
    alt.renderNow();
    await vt.flush();
    expect(screenRows(vt).some((row) => row.trim() === 'body')).toBe(true);
    expect(vt.getViewport().some((line) => line.includes('temporary viewer'))).toBe(false);
    expect(renderBody).toHaveBeenCalled();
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
    const write = vi.spyOn(vt, 'write');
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

    state.transcriptContainer.addChild(new UserMessageComponent('分析下这个项目'));
    const spinner = new MoonLoader(state.ui);
    state.activityContainer.addChild(
      new ActivityPaneComponent({ mode: 'tool', spinner, tip: 'streaming' }),
    );
    const assistant = new AssistantMessageComponent();
    state.transcriptContainer.addChild(assistant);
    assistant.updateContent(LONG_MARKDOWN, { transient: true });
    state.ui.requestRender(true);
    await vt.waitForRender();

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
      const editorTop = rows.findIndex((row) => row.includes('╭'));
      return { editorTop, activity: rows[editorTop - 1]?.trim() ?? '' };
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
    emit({ type: 'turn.ended', reason: 'completed', continuation: 'none' });
    expect(await dock()).toEqual({
      editorTop: idle.editorTop,
      activity: expect.stringMatching(/^Worked for \d+s · done \d{1,2}:\d{2} [AP]M$/u),
    });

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

    vt.sendInput('\u001B[1;6A');
    await vt.waitForRender();
    expect(topRows()[1]).toContain('回答二');

    vt.sendInput('\u001B[1;6A');
    await vt.waitForRender();
    expect(topRows()[1]).toContain('第二轮提问');

    vt.sendInput('\u001B[1;6B');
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

    expect(alt.isFollowingOutput).toBe(true);
    expect(alt.viewportTop).toBeGreaterThan(1);
    expect(topRow()).toContain('❯ 第一轮问题');
    expect(messageRowCount()).toBe(1);

    alt.scrollToTop();
    await vt.waitForRender();
    expect(alt.viewportTop).toBe(0);
    expect(topRow()).not.toContain('❯ 第一轮问题');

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

    vt.sendInput('\u001B[<65;5;1M');
    await vt.waitForRender();
    expect(alt.viewportTop).toBeGreaterThan(scrolledTop);

    vt.sendInput('\u001B[<0;5;1M');
    vt.sendInput('\u001B[<0;5;1m');
    await vt.waitForRender();
    expect(alt.viewportTop).toBe(2);
    expect(topRow()).toContain('❯ 第一轮问题');
    expect(messageRowCount()).toBe(1);

    state.ui.stop();
  });

  it('fades the pinned message with its message while a steer waits, and restores it once delivered', async () => {
    const chalkLevel = chalk.level;
    chalk.level = 3;
    onTestFinished(() => {
      chalk.level = chalkLevel;
    });
    const { driver, vt } = mountFullscreenKimiTui();
    const tui = driver as unknown as {
      appendTranscriptEntry(entry: TranscriptEntry): void;
      setSteerEntriesPending(entries: readonly TranscriptEntry[], pending: boolean): void;
    };
    const entry: TranscriptEntry = {
      id: 'u1',
      kind: 'user',
      renderMode: 'plain',
      content: 'steer the build',
      steerPending: true,
    };
    tui.appendTranscriptEntry(entry);
    const assistant = new AssistantMessageComponent();
    driver.state.transcriptContainer.addChild(assistant);
    assistant.updateContent(LONG_MARKDOWN, { transient: false });
    driver.state.ui.requestRender(true);
    await vt.waitForRender();
    const pinned = () => vt.getCell(CHROME_GUTTER + 2, 0);
    expect(screenRows(vt)[0]).toContain('❯ steer the build');
    expect(pinned()).toMatchObject({ bold: true, dim: true });

    tui.setSteerEntriesPending([entry], false);
    await vt.waitForRender();
    expect(pinned()).toMatchObject({ bold: true, dim: false });

    tui.setSteerEntriesPending([entry], true);
    await vt.waitForRender();
    expect(pinned()).toMatchObject({ bold: true, dim: true });

    driver.state.ui.stop();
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

    alt.scrollBy(2);
    await vt.waitForRender();
    expect(topRow()).toContain('❯ 第一行');

    alt.scrollBy(1);
    await vt.waitForRender();
    expect(topRow()).toBe('❯ 第一行 第二行');

    alt.scrollBy(1);
    await vt.waitForRender();
    expect(topRow()).toBe('❯ 第一行 第二行 第三行');

    vt.sendInput('\u001B[<0;5;1M');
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

    alt.scrollBy(3);
    await vt.waitForRender();
    expect(alt.viewportTop).toBe(3);
    expect(topRow()).not.toContain('第一行');
    expect(countRows('第一行')).toBe(1);

    alt.scrollBy(1);
    await vt.waitForRender();
    expect(alt.viewportTop).toBe(4);
    expect(topRow()).toContain('第一行');
    expect(topRow()).not.toContain('❯');
    expect(countRows('第一行')).toBe(1);

    alt.scrollBy(1);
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

    vt.sendInput('\u001B[1;6A');
    await vt.waitForRender();
    expect(topRow()).toContain('❯ 第二轮问题');
    expect(countRows('第二轮问题')).toBe(1);

    vt.sendInput('\u001B[1;6A');
    await vt.waitForRender();
    expect(topRow()).toContain('❯ 第一轮问题');
    expect(countRows('第二轮问题')).toBe(1);
    expect(countRows('第一轮问题')).toBe(1);

    vt.sendInput('\u001B[1;6A');
    await vt.waitForRender();
    expect(topRow()).toContain('❯ 第一轮问题');
    expect(countRows('第一轮问题')).toBe(1);

    vt.sendInput('\u001B[1;6A');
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
    state.transcriptContainer.addChild(
      new Text(Array.from({ length: 24 }, (_, i) => `填充行 ${i + 1}`).join('\n'), 0, 0),
    );
    state.ui.requestRender(true);
    await vt.waitForRender();

    const alt = state.ui as TuiAltScreen;
    expect(alt.isFollowingOutput).toBe(true);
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

  it('shows three queued messages, scrolls and resets them, and gives way to an approval', async () => {
    const { state, vt } = await mountFullscreen(24);
    state.transcriptContainer.addChild(
      new Text(Array.from({ length: 40 }, (_, i) => `transcript ${String(i + 1)}`).join('\n'), 0, 0),
    );
    state.queuedMessages = Array.from({ length: 5 }, (_, i) => ({
      text: `queued ${String(i + 1)}`,
    }));
    updateQueueDisplay(state);
    state.ui.requestRender();
    await vt.waitForRender();

    let rows = screenRows(vt);
    const first = rows.findIndex((row) => row.includes('❯ queued 1'));
    expect(rows.slice(first, first + 4).map((row) => row.replace(/[┃│]$/, '').trim())).toEqual([
      '❯ queued 1',
      '❯ queued 2',
      '❯ queued 3',
      '5 queued · ↑ to edit · ctrl-s to steer immediately',
    ]);
    expect(rows[first]!.at(-1)).toBe('┃');
    expect(rows.join('\n')).toContain('test-model');

    const transcriptTop = (state.ui as TuiAltScreen).viewportTop;
    expect(transcriptTop).toBeGreaterThan(0);
    vt.sendInput(`\u001B[<64;5;${String(first + 1)}M`);
    await vt.waitForRender();
    expect(screenRows(vt)[first]).toContain('❯ queued 1');
    expect((state.ui as TuiAltScreen).viewportTop).toBe(transcriptTop);

    vt.sendInput(`\u001B[<65;5;${String(first + 1)}M`);
    vt.sendInput(`\u001B[<65;5;${String(first + 1)}M`);
    await vt.waitForRender();
    rows = screenRows(vt);
    expect(rows[first]).toContain('❯ queued 3');
    expect(rows[first + 2]).toContain('❯ queued 5');

    state.queuedMessages = [];
    updateQueueDisplay(state);
    state.queuedMessages = Array.from({ length: 5 }, (_, i) => ({
      text: `queued ${String(i + 1)}`,
    }));
    updateQueueDisplay(state);
    state.ui.requestRender();
    await vt.waitForRender();
    rows = screenRows(vt);
    expect(rows[first]).toContain('❯ queued 1');
    expect(rows[first + 2]).toContain('❯ queued 3');

    state.livePane.pendingApproval = pendingApproval();
    state.ui.requestRender();
    await vt.waitForRender();
    rows = screenRows(vt);
    expect(rows.join('\n')).not.toContain('queued');
    expect(rows.join('\n')).not.toContain('test-model');

    state.ui.stop();
  });

  it('caps and scrolls Updates, resets on a new page, and folds during an approval', async () => {
    const { state, vt } = await mountFullscreen(24);
    state.notifyPanel.upsert({
      id: 'n1',
      agentId: 'main',
      time: 0,
      title: 'Running the test suite',
      text: Array.from({ length: 9 }, (_, i) => `- body ${String(i + 1)}`).join('\n'),
    });
    state.notifyPanelContainer.addChild(state.notifyPanel);
    state.ui.requestRender();
    await vt.waitForRender();

    let rows = screenRows(vt);
    const head = rows.findIndex((row) => row.includes('main · ctrl+n to browse'));
    expect(rows[head]).toContain('ctrl+n to browse');
    expect(rows[head + 1]).toContain('Running the test suite');
    expect(rows[head + 6]).toContain('body 5');
    expect(rows[head + 7]).not.toContain('body 6');
    expect(rows[head + 1]!.at(-1)).toBe('┃');

    vt.sendInput(`\u001B[<65;5;${String(head + 3)}M`);
    await vt.waitForRender();
    rows = screenRows(vt);
    expect(rows[head + 1]).toContain('body 1');
    expect(rows[head + 6]).toContain('body 6');

    state.ui.setFocus(state.notifyPanel);
    vt.sendInput('\u001B[B');
    await vt.waitForRender();
    rows = screenRows(vt);
    expect(rows[head + 1]).toContain('body 2');
    expect(rows[head + 6]).toContain('body 7');
    expect(state.notifyPanel.focused).toBe(true);
    state.ui.setFocus(state.editor);

    state.notifyPanel.upsert({
      id: 'n2',
      agentId: 'main',
      time: 1,
      title: 'Next update',
      text: Array.from({ length: 9 }, (_, i) => `- next body ${String(i + 1)}`).join('\n'),
    });
    state.ui.requestRender();
    await vt.waitForRender();
    rows = screenRows(vt);
    expect(rows[head]).toContain('main < 2/2 >');
    expect(rows[head + 1]).toContain('Next update');
    expect(rows[head + 2]).toContain('next body 1');

    state.livePane.pendingApproval = pendingApproval();
    state.notifyPanel.setPrompt(true);
    state.ui.requestRender();
    await vt.waitForRender();
    rows = screenRows(vt);
    expect(rows.filter((row) => row.includes('Next update'))).toEqual([
      '  ▸ main · 2 updates · Next update · ctrl+n to expand',
    ]);
    expect(rows.join('\n')).not.toContain('next body 1');

    const collapsedHead = rows.findIndex((row) => row.includes('2 updates'));
    const expandColumn = rows[collapsedHead]!.indexOf('2 updates') + 1;
    vt.sendInput(`\u001B[<0;${String(expandColumn)};${String(collapsedHead + 1)}M`);
    vt.sendInput(`\u001B[<0;${String(expandColumn)};${String(collapsedHead + 1)}m`);
    await vt.waitForRender();
    rows = screenRows(vt);
    const expandedHead = rows.findIndex((row) => row.includes('main < 2/2 >'));
    expect(rows[expandedHead + 1]).toContain('Next update');
    expect(rows[expandedHead + 2]).toContain('next body 1');
    expect(state.notifyPanel.focused).toBe(true);
    expect(state.editor.focused).toBe(false);

    state.ui.setFocus(state.editor);
    state.ui.requestRender();
    await vt.waitForRender();
    expect(screenRows(vt).filter((row) => row.includes('Next update'))).toHaveLength(1);

    state.ui.stop();
  });

  it('keeps a long approval\'s choices on screen and scrolls its request with Shift+↓', async () => {
    const { state, vt } = await mountFullscreen(24);
    state.transcriptContainer.addChild(
      new Text(Array.from({ length: 40 }, (_, i) => `transcript ${String(i + 1)}`).join('\n'), 0, 0),
    );
    const pending = pendingApproval();
    pending.data.display = [
      {
        type: 'shell',
        language: 'bash',
        command: Array.from({ length: 30 }, (_, i) => `echo step ${String(i + 1)}`).join('\n'),
      },
    ];
    pending.data.choices = [
      { label: 'Approve once', response: 'approved' },
      { label: 'Reject', response: 'rejected' },
    ];
    const panel = new ApprovalPanelComponent(pending, () => {}, undefined, undefined, {
      layout: { maxBodyRows: 6 },
    });
    state.livePane.pendingApproval = pending;
    setEditorSlot(state, panel);
    state.ui.setFocus(panel);
    state.ui.requestRender();
    await vt.waitForRender();

    let rows = screenRows(vt);
    const title = rows.findIndex((row) => row.includes('Run this command?'));
    expect(rows.slice(title + 2, title + 8).map((row) => row.replace(/[┃│]$/, '').trim())).toEqual([
      '$ echo step 1',
      '· echo step 2',
      '· echo step 3',
      '· echo step 4',
      '· echo step 5',
      '· echo step 6',
    ]);
    expect(rows.slice(-5).map((row) => row.trim())).toEqual([
      '▶ 1. Approve once',
      '2. Reject',
      '',
      '↑/↓ select · 1/2 choose · ↵ confirm · shift+↑/↓ scroll',
      '─'.repeat(WIDTH - CHROME_GUTTER * 2),
    ]);

    const transcriptTop = (state.ui as TuiAltScreen).viewportTop;
    expect(transcriptTop).toBeGreaterThan(0);
    vt.sendInput(`\u001B[<64;5;${String(title + 3)}M`);
    await vt.waitForRender();
    expect(screenRows(vt)[title + 2]).toContain('$ echo step 1');
    expect((state.ui as TuiAltScreen).viewportTop).toBe(transcriptTop);

    vt.sendInput('\u001B[1;2B');
    await vt.waitForRender();
    rows = screenRows(vt);
    expect(rows[title + 2]).toContain('· echo step 2');

    setEditorSlot(state, state.editor);
    state.livePane.pendingApproval = null;
    state.ui.setFocus(state.editor);
    state.ui.requestRender();
    await vt.waitForRender();
    rows = screenRows(vt);
    expect(rows.join('\n')).not.toContain('Run this command?');
    expect(rows.join('\n')).toContain('test-model');

    state.ui.stop();
  });

  it('docks the local goal start prompt and keeps its choices and hint visible', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(10_000);
    currentTheme.setTerminalBackground('#282C34');
    const chalkLevel = chalk.level;
    chalk.level = 3;
    onTestFinished(() => {
      chalk.level = chalkLevel;
      currentTheme.setTerminalBackground(undefined);
      vi.useRealTimers();
    });
    const { state, vt } = await mountFullscreen(24);
    const domHost = state.ui instanceof TuiDomScreen;
    vt.resize(80, 24);
    const onSelect = vi.fn();
    const panel = new GoalStartPermissionPromptComponent({
      mode: 'manual',
      onSelect,
      onCancel: vi.fn(),
      layout: { maxBodyRows: 6 },
    });
    setEditorSlot(state, panel);
    state.ui.setFocus(panel);
    state.ui.requestRender();
    await vt.waitForRender();

    let rows = screenRows(vt);
    const secondChoice = rows.findIndex((row) => row.includes('Switch to Ask When Needed and start'));
    expect(secondChoice).toBeGreaterThan(0);
    expect(rows.join('\n')).toContain('Start in Always Ask');
    expect(rows.join('\n')).toContain('Do not start');
    expect(rows.join('\n')).toContain('↑↓ navigate · Enter select · Esc cancel');
    expect(rows.join('\n')).toContain('Best if you want Kimi Code to keep working while you are away');
    expect(rows.join('\n')).not.toContain('Tools are approved automatically. Kimi Code may still ask you questions.');

    vt.sendInput(`\u001B[<35;5;${String(secondChoice + 1)}M`);
    await vt.waitForRender();
    rows = screenRows(vt);
    expect(rows.findIndex((row) => row.includes('Switch to Ask When Needed and start'))).toBe(secondChoice);
    expect(rows[domHost ? secondChoice : secondChoice - 1]).toContain(
      domHost ? '❯ Switch to Ask When Needed and start' : '❯ Switch to Never Ask and start',
    );
    expect(!domHost || !rows[secondChoice - 1]!.includes('❯')).toBe(true);
    expect(!domHost || sameBackgrounds(vt, secondChoice, secondChoice - 1)).toBe(true);
    expect(rows.join('\n')).toContain('Tools are approved automatically. Kimi Code may still ask you questions.');
    expect(rows.join('\n')).not.toContain('Best if you want Kimi Code to keep working while you are away');

    vt.sendInput(`\u001B[<0;5;${String(secondChoice + 1)}M`);
    vt.sendInput(`\u001B[<0;5;${String(secondChoice + 1)}m`);
    await vt.waitForRender();
    expect(onSelect).not.toHaveBeenCalled();

    vi.setSystemTime(10_300);
    vt.sendInput(`\u001B[<0;5;${String(secondChoice + 1)}M`);
    vt.sendInput(`\u001B[<0;5;${String(secondChoice + 1)}m`);
    await vt.waitForRender();
    expect(onSelect).toHaveBeenCalledWith('yolo');

    state.ui.stop();
  });

  it('treats the local goal prompt as blocking and restores Updates on cancel', async () => {
    const { state, vt } = await mountFullscreen(24);
    onTestFinished(() => state.ui.stop());
    const notifications = new NotifyController(state);
    notifications.setEnabled(true);
    state.notifyPanel.upsert({
      id: 'n1',
      agentId: 'main',
      time: 0,
      title: 'Reading updates',
      text: 'detailed update body',
    });
    state.notifyPanelContainer.addChild(state.notifyPanel);
    expect(notifications.focusPanel()).toBe(true);
    state.notifyPanel.setEnded(true);
    state.ui.setFocus(state.editor);
    state.ui.requestRender();
    await vt.waitForRender();
    expect(screenRows(vt).join('\n')).toContain('detailed update body');

    const host = {
      state,
      session: {},
      surveyController: { notifyDisplaced: () => {} },
      promptPredictionController: {},
      disposeEditorReplacement() {},
      modelMigration: { retry: () => {} },
      tuiModePrompt: { retry: () => {} },
      showError: vi.fn(),
      showStatus: vi.fn(),
      showNotice: vi.fn(),
      track: vi.fn(),
      sendNormalUserInput: vi.fn(),
      mountEditorReplacement(panel: Component & Focusable, onDisplaced?: () => void) {
        KimiTUI.prototype.mountEditorReplacement.call(host, panel, onDisplaced);
      },
      restoreEditor() {
        KimiTUI.prototype.restoreEditor.call(host);
      },
      restoreInputText() {
        KimiTUI.prototype.restoreEditor.call(host);
      },
    } as unknown as SlashCommandHost;
    await handleGoalCommand(host, 'Ship feature X');
    await vt.waitForRender();

    let rows = screenRows(vt).join('\n');
    expect(rows).toContain('Do not start');
    expect(rows).toContain('ctrl+n to expand');
    expect(rows).not.toContain('detailed update body');
    expect(rows).not.toContain('test-model');
    expect(isBlockingPromptPending(state)).toBe(true);

    editorSlotComponent(state)?.handleInput?.('\u001B');
    await vt.waitForRender();
    rows = screenRows(vt).join('\n');
    expect(isBlockingPromptPending(state)).toBe(false);
    expect(rows).toContain('detailed update body');
    expect(rows).toContain('test-model');
  });

  it('keeps Settings usable with pointer selection, wheel paging, and focus loss at 24 rows', async () => {
    const { state, vt } = await mountFullscreen(24);
    vt.resize(80, 24);
    const picker = new SettingsSelectorComponent({
      fullscreen: true,
      onSelect: vi.fn(),
      onCancel: vi.fn(),
    });
    setEditorSlot(state, picker);
    state.ui.setFocus(picker);
    state.ui.requestRender();
    await vt.waitForRender();

    let rows = screenRows(vt);
    expect(rows.join('\n')).toContain('Settings');
    expect(rows.join('\n')).toContain('Page 1/2');
    const permissionRow = rows.findIndex((row) => row.includes('Permission'));
    expect(permissionRow).toBeGreaterThan(0);

    vt.sendInput(`\u001B[<35;5;${String(permissionRow + 1)}M`);
    await vt.waitForRender();
    rows = screenRows(vt);
    expect(rows[permissionRow]).toContain('❯ Permission');

    vt.sendInput(`\u001B[<65;5;${String(permissionRow + 1)}M`);
    await vt.waitForRender();
    rows = screenRows(vt);
    expect(rows.join('\n')).toContain('Page 2/2');
    expect(rows.join('\n')).toContain('❯ Mermaid diagrams');

    state.ui.setFocus(state.notifyPanel);
    state.ui.requestRender();
    await vt.waitForRender();
    expect(picker.focused).toBe(false);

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
    for (let i = 0; i < 5; i++) vt.sendInput('\u001B[B');
    vt.sendInput('\r');
    await vt.waitForRender();
    const panel = (): string[] => screenRows(vt).map((row) => row.replace(/[┃│]$/, '').trim());
    const borders = (): number[] => panel().flatMap((row, index) => (/^─{20,}$/.test(row) ? [index] : []));
    const summary = 'Thought for 3s, read 1 file, ran 1 command, edited 1 file +1 -1';

    let rows = panel();
    expect(rows).toContain('Tool call density');
    expect(rows).toContain('↑↓ navigate · Enter select · Esc cancel · shift+↑/↓ scroll');
    const frame = borders();
    expect(frame).toHaveLength(2);
    const bottom = frame[1] ?? rows.length;
    const label = rows.indexOf('Preview');
    expect(label).toBeGreaterThan(rows.indexOf('Detailed'));
    const content = label + 2;
    expect(rows.slice(label, content + 1)).toEqual(['Preview', '', summary]);
    const top = rows.slice(content, bottom);

    vt.sendInput('\u001B[1;2B');
    await vt.waitForRender();
    rows = panel();
    expect(rows.slice(label, content)).toEqual(['Preview', '']);
    expect(rows.slice(content, bottom - 1)).toEqual(top.slice(1));
    expect(rows).not.toContain(summary);

    vt.sendInput('\u001B[1;2A');
    await vt.waitForRender();
    expect(panel().slice(label, content + 1)).toEqual(['Preview', '', summary]);

    vt.sendInput(`\u001B[<65;5;${String(label + 1)}M`);
    await vt.waitForRender();
    expect(panel().slice(label, content + 1)).toEqual(['Preview', '', summary]);

    vt.sendInput(`\u001B[<65;5;${String(content + 1)}M`);
    await vt.waitForRender();
    rows = panel();
    expect(rows.slice(label, content)).toEqual(['Preview', '']);
    expect(rows).not.toContain(summary);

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

  it('shows a whole transcript setting preview without scrolling when the terminal is tall', async () => {
    const { state, vt } = await mountFullscreen(40);
    onTestFinished(() => {
      state.ui.stop();
    });
    showSettingsSelector(editorReplacementHost(state));
    for (let i = 0; i < 6; i++) vt.sendInput('\u001B[B');
    vt.sendInput('\r');
    await vt.waitForRender();
    vt.sendInput('\u001B[B');
    await vt.waitForRender();

    const rows = screenRows(vt);
    expect(rows.some((row) => /[┃│]$/.test(row))).toBe(false);
    const panel = rows.map((row) => row.trim());
    expect(panel).toContain('Thinking folding');
    expect(panel).toContain('↑↓ navigate · Enter select · Esc cancel');
    expect(panel).toContain("❯ Don't fold thinking");
    const thinking = panel.indexOf('● Check how the app starts before changing it.');
    expect(thinking).toBeGreaterThan(panel.indexOf('Preview'));
    expect(panel.slice(thinking + 1, thinking + 3)).toEqual([
      'start() in src/app.ts takes no arguments, so the port is fixed.',
      '… (2 more lines, ctrl+o to expand)',
    ]);
    expect(panel.filter((row) => /^─{20,}$/.test(row))).toHaveLength(2);
  });

  it('does not let a terminal-refocus click change or submit a ChoicePicker', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(10_000);
    const { state, vt } = await mountFullscreen(24);
    const disposeFocusTracking = installTerminalFocusTracking(state);
    onTestFinished(() => {
      disposeFocusTracking();
      state.ui.stop();
      vi.useRealTimers();
    });
    const onSelect = vi.fn();
    const picker = new ChoicePickerComponent({
      title: 'Pick one',
      options: [
        { value: 'a', label: 'Alpha' },
        { value: 'b', label: 'Beta' },
      ],
      currentValue: 'a',
      onSelect,
      onCancel: vi.fn(),
    });
    const host = {
      state,
      surveyController: { notifyDisplaced: () => {} },
      promptPredictionController: {},
      disposeEditorReplacement() {},
    } as unknown as KimiTUI;
    KimiTUI.prototype.mountEditorReplacement.call(host, picker);
    await vt.waitForRender();

    vi.setSystemTime(10_300);
    vt.sendInput(TERMINAL_FOCUS_OUT);
    vt.sendInput(TERMINAL_FOCUS_IN);
    await vt.waitForRender();
    const betaRow = screenRows(vt).findIndex((row) => row.includes('Beta'));
    expect(betaRow).toBeGreaterThan(0);
    vt.sendInput(`\u001B[<35;5;${String(betaRow + 1)}M`);
    vt.sendInput(`\u001B[<0;5;${String(betaRow + 1)}M`);
    vt.sendInput(`\u001B[<0;5;${String(betaRow + 1)}m`);
    await vt.waitForRender();

    expect(onSelect).not.toHaveBeenCalled();
    const rows = screenRows(vt).join('\n');
    expect(rows).toContain('❯ Alpha');
    expect(rows).not.toContain('❯ Beta');
  });

  it('keeps Updates expanded when Ctrl+N is followed by an editor click', async () => {
    const { state, vt } = await mountFullscreen(24);
    const notifications = new NotifyController(state);
    notifications.setEnabled(true);
    state.notifyPanel.upsert({ id: 'n1', agentId: 'main', time: 0, text: 'main update' });
    state.notifyPanel.upsert({ id: 'n2', agentId: 'agent-1', agentName: 'explore', time: 1, text: 'explore update' });
    expect(state.notifyPanel.prevChannel()).toBe(true);
    state.notifyPanelContainer.addChild(state.notifyPanel);
    state.notifyPanel.setEnded(true);
    state.ui.requestRender();
    await vt.waitForRender();

    let rows = screenRows(vt);
    expect(rows.findIndex((row) => row.includes('2 updates'))).toBeGreaterThanOrEqual(0);

    expect(notifications.focusPanel()).toBe(true);
    await vt.waitForRender();
    expect(state.editor.focused).toBe(false);
    expect(state.notifyPanel.focused).toBe(true);

    rows = screenRows(vt);
    expect(rows.findIndex((row) => row.includes('esc close'))).toBeGreaterThanOrEqual(0);
    const prompt = rows.findIndex((row) => /│\s*>/.test(row));
    vt.sendInput(`\u001B[<0;10;${String(prompt + 1)}M`);
    vt.sendInput(`\u001B[<0;10;${String(prompt + 1)}m`);
    await vt.waitForRender();
    expect(state.editor.focused).toBe(true);
    expect(state.notifyPanel.focused).toBe(false);
    rows = screenRows(vt);
    const expandedHead = rows.findIndex((row) => row.includes('ctrl+n to browse'));
    expect(expandedHead).toBeGreaterThanOrEqual(0);
    expect(rows[expandedHead + 1]).toContain('main update');

    state.ui.stop();
  });

  it('lets an approval wait faded while Updates is read, and hands the keyboard over and back', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(10_000);
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const { state, vt } = await mountFullscreen(40);
    const host = {
      state,
      surveyController: { notifyDisplaced: () => {} },
      promptPredictionController: {},
      disposeEditorReplacement() {},
      modelMigration: { retry: () => {} },
      tuiModePrompt: { retry: () => {} },
    } as unknown as KimiTUI;
    const notifications = new NotifyController(state);
    notifications.setEnabled(true);
    state.notifyPanel.upsert({ id: 'n1', agentId: 'main', time: 0, title: 'Running the tests', text: 'main body' });
    state.notifyPanel.upsert({ id: 'n2', agentId: 'agent-1', agentName: 'coder', time: 1, text: 'coder body' });
    expect(state.notifyPanel.prevChannel()).toBe(true);
    state.notifyPanelContainer.addChild(state.notifyPanel);
    expect(notifications.focusPanel()).toBe(true);
    await vt.waitForRender();

    const responses: unknown[] = [];
    const pending = pendingApproval();
    pending.data.choices = [
      { label: 'Approve once', response: 'approved' },
      { label: 'Reject', response: 'rejected' },
    ];
    const panel = new ApprovalPanelComponent(pending, (response) => responses.push(response), undefined, undefined, {
      layout: { maxBodyRows: 6 },
      onFocusUpdates: () => notifications.focusPanel(),
    });
    state.livePane.pendingApproval = pending;
    notifications.setPrompt(true);
    KimiTUI.prototype.mountEditorReplacement.call(host, panel);
    await vt.waitForRender();

    let rows = screenRows(vt);
    expect(state.notifyPanel.focused).toBe(true);
    expect(rows.join('\n')).toContain('main body');
    expect(rows.join('\n')).toContain('esc back to approval');
    vt.sendInput('1');
    vt.sendInput('\r');
    await vt.waitForRender();
    expect(responses).toEqual([]);
    expect(panel.focused).toBe(true);

    vt.sendInput('\u000E');
    await vt.waitForRender();
    expect(state.notifyPanel.focused).toBe(true);
    rows = screenRows(vt);
    const choice = rows.findIndex((row) => row.includes('2. Reject'));
    const click = (): void => {
      vt.sendInput(`\u001B[<0;8;${String(choice + 1)}M`);
      vt.sendInput(`\u001B[<0;8;${String(choice + 1)}m`);
    };
    vi.setSystemTime(11_000);
    click();
    await vt.waitForRender();
    expect(panel.focused).toBe(true);
    expect(responses).toEqual([]);
    expect(screenRows(vt).join('\n')).toContain('↑/↓ select');

    vt.resize(WIDTH, 24);
    await vt.waitForRender();
    rows = screenRows(vt);
    expect(rows.filter((row) => row.includes('Running the tests'))).toEqual([
      '  ▸ main · coder · 2 updates · Running the tests · ctrl+n to expand',
    ]);
    vt.sendInput('\u000E');
    await vt.waitForRender();
    expect(screenRows(vt).join('\n')).toContain('main body');
    vt.sendInput('\u001B');
    await vt.waitForRender();
    expect(panel.focused).toBe(true);
    expect(screenRows(vt).join('\n')).not.toContain('main body');

    const rejectRow = screenRows(vt).findIndex((row) => row.includes('2. Reject'));
    vt.sendInput(`\u001B[<0;8;${String(rejectRow + 1)}M`);
    vt.sendInput(`\u001B[<0;8;${String(rejectRow + 1)}m`);
    await vt.waitForRender();
    expect(responses).toEqual([{ response: 'rejected', feedback: undefined, selected_label: undefined }]);

    state.ui.stop();
  });

  it('supports mouse hover, wheel, disabled warning, and click selection in fullscreen /workspace', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(10_000);
    const { state, vt } = await mountFullscreen(28);
    onTestFinished(() => {
      state.ui.stop();
      vi.useRealTimers();
    });

    const onSelect = vi.fn();
    const selector = new WorkspaceSelectorComponent({
      workspaces: [
        {
          kind: 'personal',
          key: 'personal',
          target: { kind: 'personal' },
          name: 'Alice',
          kindLabel: 'Personal workspace',
          current: true,
          disabled: false,
          switchable: true,
          roles: ['ROLE_OWNER'],
        },
        {
          kind: 'business',
          key: 'business:biz-disabled',
          target: { kind: 'business', businessId: 'biz-disabled' },
          businessId: 'biz-disabled',
          name: 'Disabled Org',
          status: 'STATUS_DISABLED',
          kindLabel: 'Business workspace',
          current: false,
          disabled: true,
          switchable: false,
          roles: ['ROLE_MEMBER'],
        },
        {
          kind: 'business',
          key: 'business:biz-active',
          target: { kind: 'business', businessId: 'biz-active' },
          businessId: 'biz-active',
          name: 'Active Org',
          status: 'STATUS_ACTIVE',
          kindLabel: 'Business workspace',
          current: false,
          disabled: false,
          switchable: true,
          roles: ['ROLE_MEMBER'],
        },
      ],
      onSelect,
      onCancel: vi.fn(),
    });
    const host = {
      state,
      surveyController: { notifyDisplaced: () => {} },
      promptPredictionController: {},
      disposeEditorReplacement() {},
    } as unknown as KimiTUI;
    KimiTUI.prototype.mountEditorReplacement.call(host, selector);
    await vt.waitForRender();

    vi.setSystemTime(10_500);

    const disabledScreenRow = screenRows(vt).findIndex((row) => row.includes('Disabled Org'));
    expect(disabledScreenRow).toBeGreaterThan(0);
    vt.sendInput(`\u001B[<35;8;${String(disabledScreenRow + 1)}M`);
    await vt.waitForRender();
    expect(screenRows(vt).join('\n')).toContain('❯ Disabled Org');

    vt.sendInput(`\u001B[<0;8;${String(disabledScreenRow + 1)}M`);
    vt.sendInput(`\u001B[<0;8;${String(disabledScreenRow + 1)}m`);
    await vt.waitForRender();
    expect(onSelect).not.toHaveBeenCalled();
    expect(screenRows(vt).join('\n')).toContain(
      'This business workspace is disabled and cannot be selected.',
    );

    const activeScreenRow = screenRows(vt).findIndex((row) => row.includes('Active Org'));
    expect(activeScreenRow).toBeGreaterThan(0);
    vt.sendInput(`\u001B[<65;8;${String(activeScreenRow + 1)}M`);
    await vt.waitForRender();
    expect(screenRows(vt).join('\n')).toContain('❯ Active Org');
    expect(screenRows(vt).join('\n')).not.toContain(
      'This business workspace is disabled and cannot be selected.',
    );

    const refreshedActiveRow = screenRows(vt).findIndex((row) => row.includes('Active Org'));
    vt.sendInput(`\u001B[<0;8;${String(refreshedActiveRow + 1)}M`);
    vt.sendInput(`\u001B[<0;8;${String(refreshedActiveRow + 1)}m`);
    await vt.waitForRender();
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ businessId: 'biz-active' }));
  });

  it.skipIf(TuiAltScreen.prototype instanceof TuiDomScreen)(
    'lays out the line host once per frame while a trust prompt and a survey are shown',
    async () => {
      const { state, vt } = await mountFullscreen();
      const alt = state.ui as TuiAltScreen;
      let passes = 0;
      const dispose = alt.addLayoutEffect(() => {
        passes++;
      });
      const info: WorkspaceTrustInfo = {
        trusted: false,
        projectRoot: '/tmp/example-project',
        gatedMcpServers: [{ name: 'github', transport: 'stdio', command: 'npx', origin: '/tmp/example-project/.mcp.json' }],
        gatedAdditionalDirs: [],
        additionalDirSources: [],
        instructionSources: { agentsMdPaths: [], skills: [], agentProfiles: [], paths: [] },
        warnings: [],
      };
      setEditorSlot(state, new TrustPromptComponent({ info, onSelect: vi.fn() }));
      state.surveyContainer.addChild(new SurveyPanelComponent({ phase: 'open' }));
      alt.renderNow();
      await vt.flush();
      expect(screenRows(vt).join('\n')).toContain('Trust this project?');
      expect(screenRows(vt).join('\n')).toContain('How is Kimi doing this session?');
      expect(passes).toBe(1);
      passes = 0;
      vt.resize(WIDTH - 20, HEIGHT - 4);
      alt.renderNow();
      await vt.flush();
      expect(passes).toBe(1);
      dispose();
      alt.stop();
    },
  );
});

describe('runtime TUI mode switching', () => {
  afterEach(() => {
    setLocale(DEFAULT_LOCALE);
  });

  function mountKimiTui(
    initialMode: 'regular' | 'fullscreen',
    options: { copyOnSelect?: boolean; height?: number; wheelScrollLines?: WheelScrollLines; startEventLoop?: boolean } = {},
  ): {
    tui: KimiTUI;
    vt: VirtualTerminal;
    setProgress: ReturnType<typeof vi.spyOn>;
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
    const setProgress = vi.spyOn(tui.state.terminal, 'setProgress').mockImplementation(() => {});
    const vt = new VirtualTerminal(WIDTH, options.height ?? HEIGHT);
    (tui.state.ui as { terminal: Terminal }).terminal = vt;
    mountFooter(tui.state);
    setEditorSlot(tui.state, tui.state.editor);
    tui.state.ui.setFocus(tui.state.editor);
    if (options.startEventLoop) {
      const loop = tui as unknown as { startEventLoop(): void; disposeTerminalTracking(): void };
      loop.startEventLoop();
      onTestFinished(() => loop.disposeTerminalTracking());
    } else {
      tui.state.ui.start();
    }
    onTestFinished(() => tui.state.ui.stop());
    return { tui, vt, setProgress };
  }

  function footerEverShowsGroupingTip(tui: KimiTUI): boolean {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      for (let tick = 0; tick < 60; tick++) {
        vi.setSystemTime(tick * 10_000);
        const rendered = stripAnsi(tui.state.footer.render(160).join('\n'));
        if (rendered.includes(TRANSCRIPT_GROUPING_TIP.text.en)) return true;
      }
      return false;
    } finally {
      vi.useRealTimers();
    }
  }

  it('switches regular -> fullscreen -> regular preserving editor draft, notify history, queue, footer tips, transcript grouping, NotifyUser prefix, and Mermaid Copy Source', async () => {
    setExperimentalFeatures([{ id: 'notify_user', enabled: true }]);
    onTestFinished(() => {
      setExperimentalFeatures([]);
    });

    const { tui, vt } = mountKimiTui('regular');
    const stableUi = tui.state.ui;
    const stableQueueContainer = tui.state.queueContainer;
    const stableNotifyContainer = tui.state.notifyPanelContainer;

    tui.state.editor.setText('draft survives switch');
    tui.state.notifyPanel.upsert({ id: 'n1', agentId: 'main', time: 0, text: 'main update' });
    tui.state.notifyPanel.upsert({
      id: 'n2',
      agentId: 'agent-1',
      agentName: 'explore',
      time: 1,
      text: 'explore update',
    });
    tui.state.notifyPanel.prevChannel();
    tui.state.notifyPanel.upsert({
      id: 'n3',
      agentId: 'agent-1',
      agentName: 'explore',
      time: 2,
      text: 'explore unread update',
    });
    tui.state.notifyPanelContainer.addChild(tui.state.notifyPanel);

    tui.state.queuedMessages.push(
      { text: 'queued one' },
      { text: 'queued two' },
      { text: 'queued three' },
      { text: 'queued four' },
    );
    tui.updateQueueDisplay();

    addReadGroup(tui.state);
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
    expect(tui.state.notifyPanel.layout).toBeUndefined();
    expect(tui.state.queuePane.layout).toBeUndefined();
    expect(stripAnsi(tui.state.queuePane.render(100).join('\n'))).not.toContain('4 queued ·');
    expect(footerEverShowsGroupingTip(tui)).toBe(false);
    expect(stripAnsi(mermaidMsg.render(100).join('\n'))).not.toContain('[Copy Source]');
    const regularNotifyHeader = stripAnsi(notifyTool.render(100)[1] ?? '');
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
    expect(tui.state.notifyPanelContainer).toBe(stableNotifyContainer);
    expect(tui.state.editor.getText()).toBe('draft survives switch');
    expect(tui.state.editor.focused).toBe(true);
    expect(tui.state.notifyPanel.layout).toBeDefined();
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
    expect(tui.state.queuePane.layout).toBeDefined();
    expect(stripAnsi(tui.state.queuePane.render(100).join('\n'))).toContain('4 queued ·');
    expect(footerEverShowsGroupingTip(tui)).toBe(true);
    expect(stripAnsi(tui.state.transcriptContainer.render(100).join('\n'))).toContain(
      'Thought for 3s, read 6 files',
    );
    const fullscreenNotifyHeader = stripAnsi(notifyTool.render(100)[1] ?? '');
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
    expect(tui.state.editor.getText()).toBe('draft survives switch');
    expect(tui.state.editor.focused).toBe(true);
    expect(tui.state.notifyPanel.layout).toBeUndefined();
    expect(tui.state.notifyPanel.getEntries().map((entry) => entry.id)).toEqual(['n1', 'n2', 'n3']);
    expect(tui.state.notifyPanel.getChannels()[1]?.unread).toBe(1);
    expect(tui.state.queuePane.layout).toBeUndefined();
    expect(stripAnsi(tui.state.queuePane.render(100).join('\n'))).not.toContain('4 queued ·');
    expect(footerEverShowsGroupingTip(tui)).toBe(false);
    expect(stripAnsi(tui.state.transcriptContainer.render(100).join('\n'))).not.toContain(
      'Thought for 3s, read 6 files',
    );
    expect(stripAnsi(notifyTool.render(100)[1] ?? '')).toBe(regularNotifyHeader);
    expect(stripAnsi(mermaidMsg.render(100).join('\n'))).not.toContain('[Copy Source]');
  });

  it('activates EditorKeyboardController selection copy after cold-starting in regular and switching to fullscreen', async () => {
    clipboardText.copyTextToClipboard.mockResolvedValueOnce('native');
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
    expect(clipboardText.copyTextToClipboard).toHaveBeenLastCalledWith('selectable phrase');
    expect((tui.state.ui as TuiAltScreen).hasActiveSelection()).toBe(false);
  });

  it.each(['regular', 'fullscreen'] as const)('recovers a missed FocusIn on the first key in %s mode', async (mode) => {
    const { tui, vt } = mountKimiTui(mode, { startEventLoop: true });
    const { editor, terminalState } = tui.state;
    const acknowledge = vi.spyOn(tui.programStatus, 'acknowledgeResults');
    const writes = vi.spyOn(vt, 'write');
    const expectRecoveries = (count: number) => {
      expect(acknowledge).toHaveBeenCalledTimes(count);
      expect(writes.mock.calls.filter(([data]) => data === ENABLE_TERMINAL_FOCUS_REPORTING)).toHaveLength(count);
    };
    const cursorVisible = async (text: string) => {
      await vt.waitForRender();
      const rows = vt.getViewport();
      const y = rows.findIndex((line) => line.includes(text));
      expect(y).toBeGreaterThanOrEqual(0);
      return vt.getCell(rows[y]!.indexOf(text) + text.length, y).inverse;
    };
    const submit = vi.fn();
    editor.onSubmit = submit;
    editor.setText('draft');
    vt.sendInput(TERMINAL_FOCUS_OUT);
    expect(await cursorVisible('draft')).toBe(false);
    vt.sendInput('x');
    expect(await cursorVisible('draftx')).toBe(true);
    expect(terminalState.focused).toBe(true);
    expect(editor.terminalFocused).toBe(true);
    vt.sendInput('y');
    vt.sendInput(TERMINAL_FOCUS_IN);
    expect(editor.getText()).toBe('draftxy');
    expectRecoveries(1);

    vt.sendInput(TERMINAL_FOCUS_OUT);
    vt.sendInput('\u001B[200~paste\u001B[201~');
    expect(editor.getText()).toBe('draftxypaste');
    expectRecoveries(2);
    vt.sendInput(TERMINAL_FOCUS_OUT);
    vt.sendInput('\r');
    expect(submit).toHaveBeenCalledExactlyOnceWith('draftxypaste');
    expectRecoveries(3);
  });

  it('recovers before Page Up scrolls a newly switched viewport', async () => {
    const { tui, vt } = mountKimiTui('regular', { startEventLoop: true });
    const acknowledge = vi.spyOn(tui.programStatus, 'acknowledgeResults');
    tui.state.transcriptContainer.addChild(new Text('line\n'.repeat(80), 0, 0));
    vt.sendInput(TERMINAL_FOCUS_OUT);
    expect(tui.switchTuiMode('fullscreen').status).toBe('switched');
    await vt.waitForRender();
    const viewport = tui.state.ui as TuiAltScreen;
    const before = viewport.viewportTop;
    vt.sendInput('\u001B[5~');
    await vt.waitForRender();
    expect(viewport.viewportTop).toBeLessThan(before);
    expect(tui.state.terminalState.focused).toBe(true);
    expect(acknowledge).toHaveBeenCalledOnce();
  });

  it('shows the clipboard image hint when Esc restores focus after a missed FocusIn', async () => {
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });
    const { tui, vt } = mountKimiTui('regular', { startEventLoop: true });
    await vi.advanceTimersByTimeAsync(0);
    vt.sendInput(TERMINAL_FOCUS_OUT);
    vi.mocked(clipboardHasImage).mockResolvedValueOnce(true);
    const escape = vi.fn();
    tui.state.editor.onEscape = escape;
    vt.sendInput('\u001B');
    expect(escape).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1000);
    expect(tui.state.footer.getTransientHint()).toEqual(expect.stringContaining('Image in clipboard'));
  });

  it('does not re-enable focus reporting on input after tracking stops', () => {
    const { tui, vt } = mountKimiTui('regular');
    const dispose = installTerminalFocusTracking(tui.state);
    vt.sendInput(TERMINAL_FOCUS_OUT);
    vt.sendInput('\u001B[<0;5;3M');
    expect(tui.state.terminalState.focused).toBe(false);
    dispose();
    const writes = vi.spyOn(vt, 'write');
    vt.sendInput('x');
    expect(tui.state.editor.getText()).toBe('x');
    expect(writes).not.toHaveBeenCalledWith(ENABLE_TERMINAL_FOCUS_REPORTING);
  });

  it('re-enables DECSET 1004 after fullscreen -> regular while preserving listener order (ClipboardImageHint before TerminalFocus)', async () => {
    const { tui, vt } = mountKimiTui('fullscreen');
    const internal = tui as unknown as {
      terminalFocusTrackingDispose: (() => void) | undefined;
    };
    const focusOrder: string[] = [];
    const disposeHintProbe = tui.state.ui.addInputListener((data) => {
      if (data === TERMINAL_FOCUS_IN) focusOrder.push('clipboard-hint');
      return undefined;
    });
    const disposeFocus = installTerminalFocusTracking(tui.state, () => {
      focusOrder.push('terminal-focus');
    });
    internal.terminalFocusTrackingDispose = disposeFocus;
    onTestFinished(() => {
      disposeHintProbe();
      disposeFocus();
    });
    await vt.waitForRender();

    const writes: string[] = [];
    const writeSpy = vi.spyOn(vt, 'write').mockImplementation((data: string) => {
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
    expect(tui.state.terminalState.focused).toBe(true);
    expect(focusOrder).toEqual(['clipboard-hint', 'terminal-focus']);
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
    vi.stubEnv('KIMI_CODE_TUI_FULL_SCREEN', '');
    vi.stubEnv('KIMI_CODE_EXPERIMENTAL_FLAG', '');
    vi.stubEnv('TERM', 'xterm-256color');
    vi.stubEnv('TERMUX_VERSION', '');
    vi.stubEnv('TMUX', '');

    const { tui, vt } = mountKimiTui('regular', { height: 12 });
    const host = tui as unknown as SlashCommandHost;
    for (let index = 1; index <= 18; index++) {
      const label = `RELOAD_ROW_${String(index).padStart(2, '0')}`;
      tui.state.transcriptContainer.addChild(new Text(label, 0, 0));
    }
    tui.state.ui.requestRender();
    await vt.waitForRender();
    expect(vt.getScrollBuffer().filter((row) => row.trim() === 'RELOAD_ROW_01')).toHaveLength(1);

    const writeSpy = vi.spyOn(vt, 'write');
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
    expect(stripAnsi(tui.state.editor.render(80).join('\n'))).not.toContain('Search the conversation');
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
    expect(screenRows(vt).join('\n')).toContain('Search the conversation');
    tui.state.editor.setText('');

    dispatchInput(tui as unknown as SlashCommandHost, '/find needle');
    await vt.waitForRender();
    expect(screenRows(vt).join('\n')).toContain('↑ Previous · ↓ Next');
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
    expect(stripAnsi(btwPanel.render(60)[0] ?? '')).toMatch(/^╭ BTW ─/);
    vt.sendInput('/fin');
    await vt.waitForRender();
    expect(stripAnsi(tui.state.editor.render(80).join('\n'))).not.toContain('Search the conversation');
  });

  it.each(['regular', 'fullscreen'] as const)(
    'puts the %s screen into Chinese and back',
    async (mode) => {
      vi.useFakeTimers({ toFake: ['Date'], now: 0 });
      onTestFinished(() => {
        vi.useRealTimers();
      });
      const { tui, vt } = mountKimiTui(mode, { height: 40 });
      (tui as unknown as { renderWelcome(): void }).renderWelcome();
      tui.state.surveyContainer.addChild(new SurveyPanelComponent({ phase: 'open' }));
      tui.updateActivityPane();
      tui.refreshSlashCommandAutocomplete();
      const screenWithMenu = async (): Promise<string[]> => {
        tui.state.editor.setText('');
        vt.sendInput('/setting');
        await vt.waitForRender();
        return screenRows(vt);
      };
      const english = await screenWithMenu();
      expect(english.join('\n')).toMatch(
        /Welcome to Kimi Code![^]*Open TUI settings[^]*context: 0%/,
      );

      tui.applyLanguage('zh');
      await vt.waitForRender();
      expect(screenRows(vt).join('\n')).toContain('Kimi 在本次会话中表现如何？');
      const chinese = (await screenWithMenu()).join('\n');
      expect(chinese).toMatch(/欢迎使用 Kimi Code！[^]*打开 TUI 设置[^]*上下文：0%/);
      expect(chinese).not.toMatch(/Welcome|Directory|Open TUI settings|context/);

      tui.applyLanguage(undefined);
      expect(await screenWithMenu()).toEqual(english);
    },
  );
});
