import { AsyncLocalStorage } from 'node:async_hooks';

import type { Event } from '@moonshot-ai/kimi-code-sdk';
import {
  Text,
  TuiAltScreen,
  TuiDomScreen,
  TuiMainScreen,
  type Terminal,
} from '@moonshot-ai/pi-tui';
import chalk from 'chalk';
import { describe, expect, it, vi } from 'vitest';

import { ChoicePickerComponent } from '#/tui/components/dialogs/choice-picker';
import { KimiTUI, type KimiTUIStartupInput } from '#/tui/kimi-tui';
import { mountFooter, setEditorSlot } from '#/tui/tui-state';
import { currentTheme } from '#/tui/theme';
import { darkColors, lightColors } from '#/tui/theme/colors';
import { documentTheme } from '#/tui/theme/dom-color';

import { VirtualTerminal } from '../../../../../../packages/pi-tui/test/virtual-terminal';

const clipboardText = vi.hoisted(() => ({
  copyTextToClipboard: vi.fn<(text: string) => Promise<'native' | 'osc52'>>(async () => 'native'),
}));
vi.mock('#/utils/clipboard/clipboard-text', () => clipboardText);
vi.mock('#/utils/clipboard/clipboard-has-image', () => ({
  clipboardHasImage: vi.fn(async () => false),
}));
vi.mock('#/utils/client-configs', () => ({
  clientConfigs: {
    region: vi.fn(() => 'mainland-cn'),
    get: vi.fn(async () => undefined),
    fetch: vi.fn(async () => undefined),
    peek: vi.fn(() => undefined),
    reset: vi.fn(),
  },
}));

const sgrPress = (x: number, y: number) => `\u001B[<0;${String(x + 1)};${String(y + 1)}M`;
const sgrDrag = (x: number, y: number) => `\u001B[<32;${String(x + 1)};${String(y + 1)}M`;
const sgrRelease = (x: number, y: number) => `\u001B[<0;${String(x + 1)};${String(y + 1)}m`;
const sgrWheelUp = (x: number, y: number) => `\u001B[<64;${String(x + 1)};${String(y + 1)}M`;

function stripAnsi(text: string): string {
  return text.replaceAll(/\u001B\[[0-9;?]*[a-zA-Z]|\u001B\][^\u0007]*\u0007/g, '');
}

function viewportLines(vt: VirtualTerminal): string[] {
  return vt.getViewport().map((row) => stripAnsi(row));
}

function createFakeSession() {
  const promptCalls: Array<{ readonly agentId: string; readonly prompt: unknown }> = [];
  const cancelCalls: string[] = [];
  let btwSeq = 0;
  let scope!: AsyncLocalStorage<string>;

  const session = {
    id: 'ses-btw-dom',
    workDir: '/tmp/btw-dom-test',
    model: 'k2',
    summary: { title: null },
    bindScope(next: AsyncLocalStorage<string>) {
      scope = next;
    },
    promptCalls,
    cancelCalls,
    prompt: vi.fn(async (input: unknown) => {
      promptCalls.push({ agentId: scope.getStore() ?? 'main', prompt: input });
    }),
    promptWithSkills: vi.fn(async (input: unknown) => {
      promptCalls.push({ agentId: scope.getStore() ?? 'main', prompt: input });
    }),
    startBtw: vi.fn(async () => `agent-btw-${String(++btwSeq)}`),
    cancel: vi.fn(async () => {
      cancelCalls.push(scope.getStore() ?? 'main');
    }),
    cancelCompaction: vi.fn(async () => {}),
    compact: vi.fn(async () => ({ promptId: 'p_compact', acceptedAs: 'compact' as const })),
    steer: vi.fn(async () => {}),
    init: vi.fn(async () => {}),
    undoHistory: vi.fn(async () => {}),
    getStatus: vi.fn(async () => ({
      model: 'k2',
      thinkingEffort: 'off',
      permission: 'manual',
      planMode: false,
      contextTokens: 24000,
      maxContextTokens: 100000,
      contextUsage: 0.24,
    })),
    getGoal: vi.fn(async () => ({ goal: null })),
    getCronTasks: vi.fn(async () => ({ tasks: [] })),
    getEnvironment: vi.fn(async () => ({ environmentId: 'local' })),
    listEnvironments: vi.fn(async () => ({ environments: [] })),
    getEnvironmentState: vi.fn(async () => ({
      environmentId: 'local',
      type: 'local',
      status: 'ready',
    })),
    setApprovalHandler: vi.fn(),
    setQuestionHandler: vi.fn(),
    setStaleReloadHandler: vi.fn(),
    setModel: vi.fn(async () => {}),
    setThinking: vi.fn(async () => {}),
    setPermission: vi.fn(async () => {}),
    setPlanMode: vi.fn(async () => {}),
    getPlan: vi.fn(async () => null),
    setSwarmMode: vi.fn(async () => {}),
    onEvent: vi.fn(() => () => {}),
    listMcpServers: vi.fn(async () => []),
    listSkills: vi.fn(async () => []),
    listPluginCommands: vi.fn(async () => []),
    getSessionWarnings: vi.fn(async () => []),
    getResumeState: vi.fn(() => undefined),
    close: vi.fn(async () => {}),
  };

  return session;
}

async function mountBtwDomHarness(options: {
  columns?: number;
  rows?: number;
  tuiDom?: boolean;
  tuiMode?: 'fullscreen' | 'regular';
} = {}) {
  const columns = options.columns ?? 120;
  const rows = options.rows ?? 28;
  const tuiMode = options.tuiMode ?? 'fullscreen';
  const tuiDom = options.tuiDom ?? true;

  const scope = new AsyncLocalStorage<string>();
  const session = createFakeSession();
  session.bindScope(scope);

  const harness = {
    getConfig: vi.fn(async () => ({
      models: { k2: { model: 'moonshot-v1', maxContextSize: 100000 } },
    })),
    setConfig: vi.fn(async () => ({ providers: {} })),
    resolveSessionEnvironment: vi.fn(
      async (opts: { environmentId?: string; environmentCwd?: string }) => ({
        environmentId: opts.environmentId ?? 'local',
        cwd: opts.environmentCwd,
      }),
    ),
    resolveWorkLocation: vi.fn(async (cwd: string) => ({
      cwd,
      projectRoot: '/tmp/btw-dom-test',
      isGitRepo: true,
    })),
    getExperimentalFeatures: vi.fn(async () => []),
    getWorkspaceAdditionalDirs: vi.fn(async () => []),
    listWorkspaceSkills: vi.fn(async () => []),
    listPluginCommands: vi.fn(async () => []),
    getGitStatus: vi.fn(async () => null),
    getGitPullRequest: vi.fn(async () => null),
    onConfigSectionChanged: vi.fn(() => () => {}),
    onConfigDiagnosticsChanged: vi.fn(() => () => {}),
    createSession: vi.fn(async () => session),
    listSessions: vi.fn(async () => []),
    listSessionsPage: vi.fn(async () => ({ items: [], nextCursor: undefined })),
    deleteFile: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    track: vi.fn(),
    trackWithContext: vi.fn(),
    setTelemetryContext: vi.fn(),
    get interactiveAgentId() {
      return scope.getStore() ?? 'main';
    },
    withInteractiveAgent: vi.fn((agentId: string, fn: () => unknown) => scope.run(agentId, fn)),
    auth: {
      status: vi.fn(async () => ({
        providers: [{ providerName: 'managed:kimi-code', hasToken: true }],
      })),
      getCachedAccessToken: vi.fn(async () => 'tok'),
    },
  };

  const startupInput: KimiTUIStartupInput = {
    cliOptions: {
      session: undefined,
      continue: false,
      yolo: false,
      auto: false,
      plan: false,
      model: 'k2',
      outputFormat: undefined,
      prompt: undefined,
      skillsDirs: [],
      agent: undefined,
      agentFiles: [],
      environment: undefined,
    },
    tuiConfig: {
      theme: 'dark',
      disablePasteBurst: true,
      editorCommand: null,
      copyOnSelect: true,
      wheelScrollLines: 3,
      notifications: { enabled: true, condition: 'unfocused' },
      upgrade: { autoInstall: false },
      transcript: { toolCallDensity: 'compact', thinking: 'grouped' },
      statusLine: { items: null, command: null },
      tuiMode,
    },
    resolvedTuiMode: tuiMode,
    tuiDom,
    version: '0.0.0-test',
    workDir: '/tmp/btw-dom-test',
  };

  const tui = new KimiTUI(harness as never, startupInput);
  const { state } = tui;
  vi.spyOn(state.terminal, 'setProgress').mockImplementation(() => {});
  const vt = new VirtualTerminal(columns, rows);
  state.terminal = vt as unknown as typeof state.terminal;
  (state.ui as { terminal: Terminal }).terminal = vt;
  if (state.ui instanceof TuiDomScreen) {
    state.ui.document.theme = documentTheme(currentTheme.palette);
  }

  const internal = tui as unknown as {
    init(): Promise<boolean>;
    setSession(s: unknown): Promise<void>;
    syncRuntimeState(s?: unknown): Promise<void>;
    persistInputHistory(t: string): Promise<void>;
    sessionEventHandler: {
      handleEvent(event: Event, sendQueued: () => void): void;
    };
  };
  internal.persistInputHistory = vi.fn(async () => {});
  await internal.init();
  await internal.setSession(session);
  await internal.syncRuntimeState(session);

  mountFooter(state);
  setEditorSlot(state, state.editor);
  state.ui.setFocus(state.editor);
  state.ui.start();
  await vt.waitForRender();

  const emitBtwDelta = (agentId: string, delta: string): void => {
    internal.sessionEventHandler.handleEvent(
      {
        type: 'assistant.delta',
        agentId,
        sessionId: session.id,
        turnId: 1,
        delta,
      } as Event,
      () => {},
    );
  };

  const emitBtwEnd = (
    agentId: string,
    reason: 'completed' | 'cancelled' | 'failed' = 'completed',
  ): void => {
    internal.sessionEventHandler.handleEvent(
      {
        type: 'turn.ended',
        agentId,
        sessionId: session.id,
        turnId: 1,
        reason,
        ...(reason === 'failed'
          ? { error: { code: 'provider.aborted', message: 'Stream aborted' } }
          : {}),
      } as Event,
      () => {},
    );
  };

  return { tui, state, vt, session, emitBtwDelta, emitBtwEnd };
}

async function clickAt(vt: VirtualTerminal, x: number, y: number): Promise<void> {
  vt.sendInput(sgrPress(x, y));
  vt.sendInput(sgrRelease(x, y));
  await vt.waitForRender();
}

describe('BtwDomWorkbench on TuiDomScreen', () => {
  it('opens wide SplitPane without hijacking main editor, aligns composer baselines, advances dual IME physical cursors, and toggles focus with Ctrl+\\ and Alt+\\', async () => {
    const { tui, state, vt, session, emitBtwDelta, emitBtwEnd } = await mountBtwDomHarness({
      columns: 120,
      rows: 28,
    });
    try {
      expect(state.ui).toBeInstanceOf(TuiDomScreen);
      const workbench = state.btwWorkbench!;
      expect(workbench).toBeDefined();

      state.transcriptContainer.addChild(new Text('main conversation line 1', 0, 0));
      state.ui.requestRender();
      await vt.waitForRender();

      tui.handleUserInput('/btw What is SplitPane?');
      await vi.waitFor(() => {
        expect(session.startBtw).toHaveBeenCalledTimes(1);
        expect(session.promptCalls).toEqual([
          { agentId: 'agent-btw-1', prompt: 'What is SplitPane?' },
        ]);
      });
      await vt.waitForRender();

      expect(state.btwPanelContainer.children).toHaveLength(0);
      expect(state.editor.connectedAbove).toBe(false);
      expect(workbench.focusTarget).toBe('main');

      const editorElement = (state.ui as TuiDomScreen).elementOf(state.editor)!;
      const leftComposerRect = editorElement.getBoundingClientRect();
      const rightComposerRect = workbench.composerFrame.getBoundingClientRect();
      expect(rightComposerRect.y).toBe(leftComposerRect.y);
      expect(rightComposerRect.height).toBe(leftComposerRect.height);

      const mainEmptyCursor = vt.getCursorPosition();
      expect(mainEmptyCursor.y).toBe(leftComposerRect.y + 1);
      expect(mainEmptyCursor.x).toBeLessThan(70);

      vt.sendInput('ok');
      await vt.waitForRender();
      expect(vt.getCursorPosition()).toEqual({ x: mainEmptyCursor.x + 2, y: mainEmptyCursor.y });

      vt.sendInput('中文');
      await vt.waitForRender();
      expect(vt.getCursorPosition()).toEqual({ x: mainEmptyCursor.x + 6, y: mainEmptyCursor.y });

      vt.sendInput('\r');
      await vi.waitFor(() => {
        expect(session.promptCalls).toContainEqual({ agentId: 'main', prompt: 'ok中文' });
      });

      emitBtwDelta('agent-btw-1', 'SplitPane divides the workspace into two resizable panes.');
      await vt.waitForRender();

      vt.sendInput('\u001C');
      await vt.waitForRender();
      expect(workbench.focusTarget).toBe('btw');
      expect(workbench.textArea.isFocused).toBe(true);

      const btwEmptyCursor = vt.getCursorPosition();
      expect(btwEmptyCursor.x).toBeGreaterThan(72);
      expect(btwEmptyCursor.y).toBe(mainEmptyCursor.y);

      vt.sendInput('hi');
      await vt.waitForRender();
      expect(vt.getCursorPosition()).toEqual({ x: btwEmptyCursor.x + 2, y: btwEmptyCursor.y });

      vt.sendInput('测试');
      await vt.waitForRender();
      expect(vt.getCursorPosition()).toEqual({ x: btwEmptyCursor.x + 6, y: btwEmptyCursor.y });

      vt.sendInput('\u001B\\');
      await vt.waitForRender();
      expect(workbench.focusTarget).toBe('main');
      expect(vt.getCursorPosition().x).toBeLessThan(70);

      vt.sendInput('\u001B[92;3u');
      await vt.waitForRender();
      expect(workbench.focusTarget).toBe('btw');
      expect(vt.getCursorPosition()).toEqual({ x: btwEmptyCursor.x + 6, y: btwEmptyCursor.y });

      vt.sendInput('\r');
      await vt.waitForRender();
      expect(workbench.textArea.value).toBe('hi测试');
      const rightText = viewportLines(vt)
        .map((line) => line.slice(72).trim())
        .join(' ');
      expect(rightText).toContain('Wait for /btw to finish before sending another question.');

      emitBtwEnd('agent-btw-1', 'completed');
      await vt.waitForRender();

      vt.sendInput('\r');
      await vi.waitFor(() => {
        expect(session.promptCalls).toContainEqual({ agentId: 'agent-btw-1', prompt: 'hi测试' });
      });
      await vt.waitForRender();
      expect(workbench.textArea.value).toBe('');
    } finally {
      state.ui.stop();
    }
  });

  it('supports SplitPane sash dragging, Esc drag rollback, and double-click reset to 40% default width', async () => {
    const { tui, state, vt, session, emitBtwEnd } = await mountBtwDomHarness({
      columns: 120,
      rows: 28,
    });
    try {
      const workbench = state.btwWorkbench!;
      tui.handleUserInput('/btw resize check');
      await vi.waitFor(() => expect(session.startBtw).toHaveBeenCalledTimes(1));
      emitBtwEnd('agent-btw-1', 'completed');
      await vt.waitForRender();

      expect(workbench.splitPane.trailing.getBoundingClientRect().width).toBe(48);
      const sashX = workbench.splitPane.leading.getBoundingClientRect().width;
      expect(sashX).toBe(71);

      vt.sendInput(sgrPress(sashX, 5));
      vt.sendInput(sgrDrag(sashX - 8, 5));
      vt.sendInput(sgrRelease(sashX - 8, 5));
      await vt.waitForRender();
      expect(workbench.splitPane.trailing.getBoundingClientRect().width).toBe(56);

      const draggedSashX = workbench.splitPane.leading.getBoundingClientRect().width;
      vt.sendInput(sgrPress(draggedSashX, 5));
      vt.sendInput(sgrDrag(draggedSashX + 10, 5));
      await vt.waitForRender();
      expect(workbench.splitPane.trailing.getBoundingClientRect().width).toBe(46);

      vt.sendInput('\u001B');
      await vt.waitForRender();
      expect(workbench.isOpen()).toBe(true);
      expect(workbench.splitPane.trailing.getBoundingClientRect().width).toBe(56);

      const resetSashX = workbench.splitPane.leading.getBoundingClientRect().width;
      await clickAt(vt, resetSashX, 5);
      await clickAt(vt, resetSashX, 5);
      expect(workbench.splitPane.trailing.getBoundingClientRect().width).toBe(48);
    } finally {
      state.ui.stop();
    }
  });

  it('switches to dual-tab workspace below 100 columns and preserves both drafts, undo stacks, scroll offsets, and focus across SIGWINCH resize', async () => {
    const { tui, state, vt, session, emitBtwDelta, emitBtwEnd } = await mountBtwDomHarness({
      columns: 84,
      rows: 26,
    });
    try {
      const workbench = state.btwWorkbench!;
      state.transcriptContainer.addChild(
        new Text(
          Array.from({ length: 40 }, (_, i) => `main history ${String(i + 1)}`).join('\n'),
          0,
          0,
        ),
      );
      state.ui.requestRender();
      await vt.waitForRender();

      tui.handleUserInput('/btw narrow question');
      await vi.waitFor(() => expect(session.startBtw).toHaveBeenCalledTimes(1));
      await vt.waitForRender();

      expect(workbench.narrowTabBar.hidden).toBe(false);
      expect(workbench.focusTarget).toBe('btw');
      expect(workbench.splitPane.leading.hidden).toBe(true);
      expect(workbench.splitPane.trailing.hidden).toBe(false);
      expect(viewportLines(vt)[0]).toContain('● Main');
      expect(viewportLines(vt)[0]).toContain('✦ BTW');
      expect(viewportLines(vt)[0]).toContain('Answering…');

      emitBtwDelta(
        'agent-btw-1',
        Array.from({ length: 30 }, (_, i) => `btw line ${String(i + 1)}`).join('\n\n'),
      );
      await vt.waitForRender();

      vt.sendInput('draft-btw');
      await vt.waitForRender();
      expect(workbench.textArea.value).toBe('draft-btw');

      vt.sendInput(sgrWheelUp(20, 6));
      await vt.waitForRender();
      const savedBtwScrollTop = workbench.btwScroll.scrollTop;

      vt.sendInput('\u001C');
      await vt.waitForRender();
      expect(workbench.focusTarget).toBe('main');
      expect(workbench.splitPane.leading.hidden).toBe(false);
      expect(workbench.splitPane.trailing.hidden).toBe(true);

      vt.sendInput('draft-main');
      await vt.waitForRender();
      expect(state.editor.getText()).toBe('draft-main');

      vt.sendInput(sgrWheelUp(10, 6));
      await vt.waitForRender();
      const savedMainScrollTop = (state.ui as TuiDomScreen).viewportTop;

      emitBtwEnd('agent-btw-1', 'completed');
      await vt.waitForRender();
      expect(viewportLines(vt)[0]).toContain('✓ Ready');

      const tabRow = viewportLines(vt)[0]!;
      const btwTabCol = tabRow.indexOf('✦ BTW') + 2;
      await clickAt(vt, btwTabCol, 0);
      expect(workbench.focusTarget).toBe('btw');
      expect(viewportLines(vt)[0]).not.toContain('✓ Ready');

      vt.resize(124, 26);
      await vt.waitForRender();
      expect(workbench.narrowTabBar.hidden).toBe(true);
      expect(workbench.splitPane.leading.hidden).toBe(false);
      expect(workbench.splitPane.trailing.hidden).toBe(false);
      expect(workbench.focusTarget).toBe('btw');
      expect(state.editor.getText()).toBe('draft-main');
      expect(workbench.textArea.value).toBe('draft-btw');

      vt.resize(82, 26);
      await vt.waitForRender();
      expect(workbench.narrowTabBar.hidden).toBe(false);
      expect(workbench.focusTarget).toBe('btw');
      expect(state.editor.getText()).toBe('draft-main');
      expect(workbench.textArea.value).toBe('draft-btw');
      expect(workbench.btwScroll.scrollTop).toBe(savedBtwScrollTop);

      expect(workbench.textArea.undo()).toBe(true);
      await vt.waitForRender();
      expect(workbench.textArea.value.length).toBeLessThan('draft-btw'.length);
      expect(workbench.textArea.redo()).toBe(true);
      expect(workbench.textArea.value).toBe('draft-btw');

      vt.sendInput('\u001C');
      await vt.waitForRender();
      expect((state.ui as TuiDomScreen).viewportTop).toBe(savedMainScrollTop);
    } finally {
      state.ui.stop();
    }
  });

  it('enforces two-stage Esc while streaming (interrupts and keeps partial answer first, closes second), undoable Ctrl+C draft clear, and main-stream Esc priority', async () => {
    const { tui, state, vt, session, emitBtwDelta, emitBtwEnd } = await mountBtwDomHarness({
      columns: 120,
      rows: 28,
    });
    try {
      const workbench = state.btwWorkbench!;
      tui.handleUserInput('/btw');
      await vi.waitFor(() => expect(session.startBtw).toHaveBeenCalledTimes(1));
      await vt.waitForRender();

      expect(workbench.focusTarget).toBe('btw');
      expect(workbench.textArea.isFocused).toBe(true);

      vt.sendInput('temp follow-up');
      await vt.waitForRender();
      expect(workbench.textArea.value).toBe('temp follow-up');

      vt.sendInput('\u0003');
      await vt.waitForRender();
      expect(workbench.textArea.value).toBe('');
      expect(workbench.isOpen()).toBe(true);

      expect(workbench.textArea.undo()).toBe(true);
      await vt.waitForRender();
      expect(workbench.textArea.value).toBe('temp follow-up');

      workbench.textArea.value = 'stream question';
      vt.sendInput('\r');
      await vi.waitFor(() => {
        expect(session.promptCalls).toContainEqual({
          agentId: 'agent-btw-1',
          prompt: 'stream question',
        });
      });
      emitBtwDelta('agent-btw-1', 'Partial preserved markdown answer');
      await vt.waitForRender();

      vt.sendInput('\u001B');
      await vt.waitForRender();
      expect(session.cancelCalls).toEqual(['agent-btw-1']);
      expect(workbench.isOpen()).toBe(true);
      emitBtwEnd('agent-btw-1', 'failed');
      await vt.waitForRender();
      const afterFirstEsc = viewportLines(vt).join('\n');
      expect(afterFirstEsc).toContain('Partial preserved markdown answer');
      expect(afterFirstEsc).toContain('Interrupted');
      expect(afterFirstEsc).not.toContain('Stream aborted');

      state.editor.setText('keep main draft');
      vt.sendInput('\u001C');
      await vt.waitForRender();
      expect(workbench.focusTarget).toBe('main');

      state.appState.streamingPhase = 'composing';
      vt.sendInput('\u001B');
      await vt.waitForRender();
      expect(session.cancelCalls).toContain('main');
      expect(workbench.isOpen()).toBe(true);

      state.appState.streamingPhase = 'idle';
      vt.sendInput('\u001B');
      await vt.waitForRender();
      expect(workbench.isOpen()).toBe(false);
      expect(state.editor.getText()).toBe('keep main draft');
      expect(vt.getCursorPosition().x).toBeGreaterThan(2);
    } finally {
      state.ui.stop();
    }
  });

  it('contains text selection within the right /btw pane without bleeding across the sash or copying prompt markers', async () => {
    clipboardText.copyTextToClipboard.mockClear();
    const { tui, state, vt, session, emitBtwDelta, emitBtwEnd } = await mountBtwDomHarness({
      columns: 120,
      rows: 28,
    });
    try {
      state.transcriptContainer.addChild(new Text('LEFT_MAIN_SECRET_LINE', 0, 0));
      tui.handleUserInput('/btw CopyTargetQuestion');
      await vi.waitFor(() => expect(session.startBtw).toHaveBeenCalledTimes(1));
      emitBtwDelta('agent-btw-1', 'RIGHT_BTW_CLEAN_ANSWER');
      emitBtwEnd('agent-btw-1', 'completed');
      await vt.waitForRender();

      const lines = viewportLines(vt);
      const answerRow = lines.findIndex((line) => line.includes('RIGHT_BTW_CLEAN_ANSWER'));
      expect(answerRow).toBeGreaterThanOrEqual(2);
      const startCol = lines[answerRow]!.indexOf('RIGHT_BTW_CLEAN_ANSWER');

      vt.sendInput(sgrPress(startCol, answerRow));
      vt.sendInput(sgrDrag(5, answerRow));
      vt.sendInput(sgrRelease(5, answerRow));
      await vt.waitForRender();

      expect(clipboardText.copyTextToClipboard).toHaveBeenCalled();
      const copied = clipboardText.copyTextToClipboard.mock.calls.at(-1)?.[0] ?? '';
      expect(copied).not.toContain('LEFT_MAIN_SECRET_LINE');
      expect(copied).not.toContain('│');
    } finally {
      state.ui.stop();
    }
  });

  it('preserves /btw Q&A turns across fullscreen <-> regular mode switches and leaves TuiAltScreen/TuiMainScreen unchanged', async () => {
    const savedChalkLevel = chalk.level;
    chalk.level = 3;
    const { tui, state, vt, session, emitBtwDelta, emitBtwEnd } = await mountBtwDomHarness({
      columns: 120,
      rows: 28,
    });
    try {
      tui.handleUserInput('/btw Persist across modes?');
      await vi.waitFor(() => expect(session.startBtw).toHaveBeenCalledTimes(1));
      emitBtwDelta('agent-btw-1', '# Heading\n\nYes, turns survive mode switches.');
      emitBtwEnd('agent-btw-1', 'completed');
      await vt.waitForRender();

      vt.sendInput('\u001C');
      await vt.waitForRender();
      vt.sendInput('unsent-follow-up');
      await vt.waitForRender();
      expect(state.btwWorkbench?.textArea.value).toBe('unsent-follow-up');
      vt.sendInput('\u001C');
      await vt.waitForRender();

      expect(tui.switchTuiMode('regular')).toEqual({
        status: 'switched',
        from: 'fullscreen',
        to: 'regular',
      });
      await vt.waitForRender();
      expect(state.ui).toBeInstanceOf(TuiMainScreen);
      expect(state.btwPanelContainer.children).toHaveLength(2);
      const regularRendered = stripAnsi(state.btwPanelContainer.render(80).join('\n'));
      expect(regularRendered).toContain('╭ BTW ─ Esc close');
      expect(regularRendered).toContain('Q: Persist across modes?');
      expect(regularRendered).toContain('Yes, turns survive mode switches.');

      expect(tui.switchTuiMode('fullscreen')).toEqual({
        status: 'switched',
        from: 'regular',
        to: 'fullscreen',
      });
      await vt.waitForRender();
      expect(state.ui).toBeInstanceOf(TuiDomScreen);
      expect(state.btwPanelContainer.children).toHaveLength(0);
      expect(state.btwWorkbench?.isOpen()).toBe(true);
      expect(state.btwWorkbench?.textArea.value).toBe('unsent-follow-up');
      const domRendered = viewportLines(vt).join('\n');
      expect(domRendered).toContain('Persist across modes?');
      expect(domRendered).toContain('Yes, turns survive mode switches.');

      const headingRow = viewportLines(vt).findIndex((line) => line.includes('Heading'));
      expect(headingRow).toBeGreaterThanOrEqual(2);
      const headingCol = viewportLines(vt)[headingRow]!.indexOf('Heading');
      const darkHeadingFg = vt.getCell(headingCol, headingRow).fg;
      expect(darkHeadingFg).not.toBe(-1);

      currentTheme.setPalette(lightColors);
      state.ui.requestRender();
      await vt.waitForRender();
      const lightHeadingFg = vt.getCell(headingCol, headingRow).fg;
      expect(lightHeadingFg).not.toBe(-1);
      expect(lightHeadingFg).not.toBe(darkHeadingFg);
      currentTheme.setPalette(darkColors);

      const skillHost = tui as unknown as {
        skillCommandMap: Map<string, string>;
        skillCommandDefaultPaths: Map<string, string>;
        prepareSkillActivations: ReturnType<typeof vi.fn>;
        releaseSkillArgumentMedia: ReturnType<typeof vi.fn>;
      };
      skillHost.skillCommandMap.set('review', 'review');
      skillHost.skillCommandDefaultPaths.set('review', '/tmp/skills/review/SKILL.md');
      vi.spyOn(skillHost, 'prepareSkillActivations').mockReturnValue({
        skills: [{ name: 'review', path: '/tmp/skills/review/SKILL.md', args: 'check diff' }],
        mediaAttachmentIds: [],
        stagingPaths: [],
      });
      vi.spyOn(skillHost, 'releaseSkillArgumentMedia').mockImplementation(() => {});

      state.btwWorkbench!.setFocusTarget('btw');
      state.btwWorkbench!.textArea.value = '/review check diff';
      vt.sendInput('\r');
      await vi.waitFor(() => {
        expect(session.promptWithSkills).toHaveBeenCalledTimes(1);
      });
      expect(state.btwWorkbench?.textArea.value).toBe('');
    } finally {
      chalk.level = savedChalkLevel;
      currentTheme.setPalette(darkColors);
      state.ui.stop();
    }
  });

  it('toggles focus cleanly between a docked prompt in editorSlot and /btw across Ctrl+\\ and Alt+\\ in narrow and wide viewports', async () => {
    const { tui, state, vt, session, emitBtwEnd } = await mountBtwDomHarness({
      columns: 84,
      rows: 26,
    });
    try {
      const workbench = state.btwWorkbench!;
      tui.handleUserInput('/btw check before approving');
      await vi.waitFor(() => expect(session.startBtw).toHaveBeenCalledTimes(1));
      emitBtwEnd('agent-btw-1', 'completed');
      await vt.waitForRender();
      expect(workbench.focusTarget).toBe('btw');

      let selectedChoice = '';
      const picker = new ChoicePickerComponent({
        title: 'Approve command?',
        options: [
          { value: 'allow', label: 'Allow once' },
          { value: 'deny', label: 'Deny' },
        ],
        onSelect: (value) => {
          selectedChoice = value;
        },
        onCancel: () => {},
      });
      state.editorReplacementMounted = true;
      setEditorSlot(state, picker);
      state.ui.setFocus(picker);
      state.ui.requestRender();
      await vt.waitForRender();

      expect(workbench.focusTarget).toBe('main');
      expect(workbench.splitPane.leading.hidden).toBe(false);
      expect(viewportLines(vt).join('\n')).toContain('Approve command?');

      vt.sendInput('\u001C');
      await vt.waitForRender();
      expect(workbench.focusTarget).toBe('btw');
      expect(workbench.textArea.isFocused).toBe(true);
      expect(viewportLines(vt)[0]).toContain('● Main · ! Action');

      vt.sendInput('\u001B[92;5:2u');
      await vt.waitForRender();
      expect(workbench.focusTarget).toBe('btw');

      vt.sendInput('\u001B\\');
      await vt.waitForRender();
      expect(workbench.focusTarget).toBe('main');
      expect(picker.focused).toBe(true);

      vt.sendInput('\r');
      await vt.waitForRender();
      expect(selectedChoice).toBe('allow');
    } finally {
      state.ui.stop();
    }
  });

  it.skipIf(TuiAltScreen.prototype instanceof TuiDomScreen)(
    'keeps legacy inline /btw panel unchanged on TuiAltScreen',
    async () => {
      const alt = await mountBtwDomHarness({ columns: 100, rows: 24, tuiDom: false });
      try {
        expect(alt.state.ui).toBeInstanceOf(TuiAltScreen);
        alt.tui.handleUserInput('/btw legacy alt check');
        await vi.waitFor(() => expect(alt.session.startBtw).toHaveBeenCalledTimes(1));
        await alt.vt.waitForRender();
        expect(alt.state.btwPanelContainer.children).toHaveLength(2);
        expect(alt.state.editor.connectedAbove).toBe(true);
        expect(viewportLines(alt.vt).join('\n')).toContain('╭ BTW ─ Esc close');
      } finally {
        alt.state.ui.stop();
      }
    },
  );
});
