import { Text, TuiAltScreen, TuiMainScreen, type TUI } from '@moonshot-ai/pi-tui';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { FollowUpBehavior, SubmitKey } from '#/tui/config';
import { CustomEditor } from '#/tui/components/editor/custom-editor';
import { CTRL_C_HINT, DOUBLE_ESC_WINDOW_MS } from '#/tui/constant/kimi-tui';
import {
  EditorKeyboardController,
  type EditorKeyboardHost,
} from '#/tui/controllers/editor-keyboard';
import { TuiRendererSession } from '#/tui/tui-renderer';
import { ImageAttachmentStore } from '#/tui/utils/image-attachment-store';

import { VirtualTerminal } from '../../../../../packages/pi-tui/test/virtual-terminal';

interface Harness {
  readonly host: EditorKeyboardHost;
  readonly editor: Record<string, ((...args: never[]) => unknown) | undefined>;
  readonly controller: EditorKeyboardController;
  readonly openUndoSelector: ReturnType<typeof vi.fn>;
  readonly cancelRunningShellCommand: ReturnType<typeof vi.fn>;
  readonly cancelCompaction: ReturnType<typeof vi.fn>;
  readonly btwCancelRunning: ReturnType<typeof vi.fn>;
  readonly btwCloseOrCancel: ReturnType<typeof vi.fn>;
  readonly footerHint: ReturnType<typeof vi.fn>;
  readonly requestExit: ReturnType<typeof vi.fn>;
  readonly survey: {
    readonly handlePreInput: ReturnType<typeof vi.fn<(data: string) => boolean>>;
    readonly handleSubmit: ReturnType<typeof vi.fn<(text: string) => boolean>>;
    readonly handleEditorChange: ReturnType<typeof vi.fn<(text: string) => void>>;
    readonly notifyDisplaced: ReturnType<typeof vi.fn<() => void>>;
  };
  readonly prediction: {
    readonly handlePreInput: ReturnType<typeof vi.fn<(data: string) => boolean>>;
  };
}

function createHarness(
  options: { streamingPhase?: string; isCompacting?: boolean; ui?: TUI } = {},
): Harness {
  const editor: Record<string, ((...args: never[]) => unknown) | undefined> = {
    setHistoryFilter: vi.fn() as unknown as (...args: never[]) => unknown,
    setInputMode: vi.fn() as unknown as (...args: never[]) => unknown,
    getText: vi.fn(() => '') as unknown as (...args: never[]) => unknown,
    setText: vi.fn() as unknown as (...args: never[]) => unknown,
    submitKey: 'enter' as unknown as (...args: never[]) => unknown,
  };
  const openUndoSelector = vi.fn();
  const cancelRunningShellCommand = vi.fn();
  const cancelCompaction = vi.fn(async () => {});
  const btwCancelRunning = vi.fn(() => false);
  const btwCloseOrCancel = vi.fn(() => false);
  const footerHint = vi.fn();
  const requestExit = vi.fn(async () => {});
  const survey = {
    handlePreInput: vi.fn<(data: string) => boolean>(() => false),
    handleSubmit: vi.fn<(text: string) => boolean>(() => false),
    handleEditorChange: vi.fn<(text: string) => void>(() => {}),
    notifyDisplaced: vi.fn<() => void>(() => {}),
  };
  const prediction = {
    handlePreInput: vi.fn<(data: string) => boolean>(() => false),
    handleSubmit: vi.fn<(text: string) => void>(() => {}),
    handleEditorChange: vi.fn<(text: string) => void>(() => {}),
  };
  const session = { cancel: vi.fn(async () => {}), cancelCompaction };

  const host = {
    state: {
      editor,
      activeDialog: null,
      appState: {
        streamingPhase: options.streamingPhase ?? 'idle',
        isCompacting: options.isCompacting ?? false,
        editorCommand: null,
      },
      footer: { setTransientHint: footerHint },
      ui: options.ui ?? {
        mode: 'regular' as const,
        requestRender: vi.fn(),
        addInputListener: vi.fn(() => () => {}),
      },
    },
    session,
    btwPanelController: { scroll: vi.fn(() => false), cancelRunning: btwCancelRunning, closeOrCancel: btwCloseOrCancel },
    surveyController: survey,
    promptPredictionController: prediction,
    openUndoSelector,
    cancelRunningShellCommand,
    updateEditorBorderHighlight: vi.fn(),
    updateGoalLengthWarning: vi.fn(),
    handleUserInput: vi.fn(),
    track: vi.fn(),
    openExternalEditor: vi.fn(),
    showError: vi.fn(),
    requestExit,
  } as unknown as EditorKeyboardHost;

  const controller = new EditorKeyboardController(
    host,
    undefined as unknown as ImageAttachmentStore,
  );
  controller.install();

  return {
    host,
    editor,
    controller,
    openUndoSelector,
    cancelRunningShellCommand,
    cancelCompaction,
    btwCancelRunning,
    btwCloseOrCancel,
    footerHint,
    requestExit,
    survey,
    prediction,
  };
}

function pressEscape(editor: Harness['editor']): void {
  const handler = editor['onEscape'];
  if (handler === undefined) throw new Error('onEscape handler not installed');
  (handler as () => void)();
}

function pressCtrlC(editor: Harness['editor']): void {
  const handler = editor['onCtrlC'];
  if (handler === undefined) throw new Error('onCtrlC handler not installed');
  (handler as () => void)();
}

function pressCtrlD(editor: Harness['editor']): void {
  const handler = editor['onCtrlD'];
  if (handler === undefined) throw new Error('onCtrlD handler not installed');
  (handler as () => void)();
}

function pressNonEscape(editor: Harness['editor']): void {
  const handler = editor['onNonEscapeInput'];
  if (handler === undefined) throw new Error('onNonEscapeInput handler not installed');
  (handler as () => void)();
}

describe('EditorKeyboardController double-Esc undo', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('opens the undo selector only for two Esc presses within the window while idle', () => {
    const single = createHarness();
    pressEscape(single.editor);
    expect(single.openUndoSelector).not.toHaveBeenCalled();

    const { editor, openUndoSelector } = createHarness();
    pressEscape(editor);
    expect(openUndoSelector).not.toHaveBeenCalled();
    pressEscape(editor);
    expect(openUndoSelector).toHaveBeenCalledOnce();
  });

  it('does not trigger when the second Esc arrives after the window expires', () => {
    const { editor, openUndoSelector } = createHarness();

    pressEscape(editor);
    vi.advanceTimersByTime(DOUBLE_ESC_WINDOW_MS + 1);
    pressEscape(editor);

    expect(openUndoSelector).not.toHaveBeenCalled();
  });

  it('does not trigger when another key is pressed between the two Esc presses', () => {
    const { editor, openUndoSelector } = createHarness();

    pressEscape(editor);
    pressNonEscape(editor);
    pressEscape(editor);

    expect(openUndoSelector).not.toHaveBeenCalled();
  });

  it('does not trigger undo while streaming; Esc cancels the stream instead', () => {
    const { editor, host, openUndoSelector, cancelRunningShellCommand } = createHarness({
      streamingPhase: 'waiting',
    });

    pressEscape(editor);
    pressEscape(editor);

    expect(openUndoSelector).not.toHaveBeenCalled();
    expect(cancelRunningShellCommand).toHaveBeenCalled();
    const session = host.session as unknown as { cancel: ReturnType<typeof vi.fn> };
    expect(session.cancel).toHaveBeenCalled();
  });
});

describe('EditorKeyboardController btw panel priority', () => {
  it('Esc closes the btw panel first while compacting, without cancelling compaction', () => {
    const { editor, btwCloseOrCancel, cancelCompaction } = createHarness({ isCompacting: true });
    btwCloseOrCancel.mockReturnValue(true);

    pressEscape(editor);

    expect(btwCloseOrCancel).toHaveBeenCalledOnce();
    expect(cancelCompaction).not.toHaveBeenCalled();
  });

  it('Esc cancels compaction on the next press once the btw panel is gone', () => {
    const { editor, btwCloseOrCancel, cancelCompaction } = createHarness({ isCompacting: true });
    btwCloseOrCancel.mockReturnValueOnce(true);

    pressEscape(editor);
    expect(cancelCompaction).not.toHaveBeenCalled();

    pressEscape(editor);
    expect(cancelCompaction).toHaveBeenCalledOnce();
  });

  it('Esc cancels compaction directly when no btw panel is open', () => {
    const { editor, btwCloseOrCancel, cancelCompaction } = createHarness({ isCompacting: true });

    pressEscape(editor);

    expect(btwCloseOrCancel).toHaveBeenCalledOnce();
    expect(cancelCompaction).toHaveBeenCalledOnce();
  });

  it('Ctrl+C cancels a running btw question first while compacting', () => {
    const { editor, btwCancelRunning, cancelCompaction } = createHarness({ isCompacting: true });
    btwCancelRunning.mockReturnValue(true);

    pressCtrlC(editor);

    expect(btwCancelRunning).toHaveBeenCalledOnce();
    expect(cancelCompaction).not.toHaveBeenCalled();
  });

  it('Ctrl+C closes an idle btw panel while compacting, without cancelling compaction', () => {
    const { editor, btwCloseOrCancel, cancelCompaction } = createHarness({ isCompacting: true });
    btwCloseOrCancel.mockReturnValue(true);

    pressCtrlC(editor);

    expect(btwCloseOrCancel).toHaveBeenCalledOnce();
    expect(cancelCompaction).not.toHaveBeenCalled();
  });

  it('Ctrl+C cancels compaction when no btw panel is open', () => {
    const { editor, btwCancelRunning, btwCloseOrCancel, cancelCompaction } = createHarness({
      isCompacting: true,
    });

    pressCtrlC(editor);

    expect(btwCancelRunning).toHaveBeenCalledOnce();
    expect(btwCloseOrCancel).toHaveBeenCalledOnce();
    expect(cancelCompaction).toHaveBeenCalledOnce();
  });
});

describe('EditorKeyboardController disposal', () => {
  it('consumes every key after dispose so shutdown feedback is not clobbered', () => {
    const { editor, controller, footerHint, requestExit } = createHarness();

    pressCtrlC(editor);
    expect(footerHint).toHaveBeenCalledWith(CTRL_C_HINT.en);

    controller.dispose();
    footerHint.mockClear();

    const onPreInput = editor['onPreInput'];
    if (onPreInput === undefined) throw new Error('onPreInput handler not installed');
    expect((onPreInput as (data: string) => boolean)('\u0003')).toBe(true);
    expect((onPreInput as (data: string) => boolean)('\u001B')).toBe(true);
    expect((onPreInput as (data: string) => boolean)('a')).toBe(true);

    expect(requestExit).not.toHaveBeenCalled();
    expect(footerHint).not.toHaveBeenCalled();
  });
});

describe('EditorKeyboardController exit shortcuts', () => {
  it('asks the host to exit on the second Ctrl+C while idle', () => {
    const { editor, requestExit } = createHarness();

    pressCtrlC(editor);
    expect(requestExit).not.toHaveBeenCalled();
    pressCtrlC(editor);

    expect(requestExit).toHaveBeenCalledOnce();
  });

  it('asks the host to exit on the second Ctrl+D', () => {
    const { editor, requestExit } = createHarness();

    pressCtrlD(editor);
    expect(requestExit).not.toHaveBeenCalled();
    pressCtrlD(editor);

    expect(requestExit).toHaveBeenCalledOnce();
  });
});

describe('EditorKeyboardController skill variant selection', () => {
  it('defers cleanup on empty input until after the submit callback', async () => {
    const { host, editor } = createHarness();
    const path = '/work/B/review/SKILL.md';
    const selected = new Map([['skill:review', path]]);
    const submitted: Array<string | undefined> = [];
    host.retainSkillVariantSelection = (text) => {
      if (text === '') selected.clear();
    };
    host.handleUserInput = vi.fn(() => {
      submitted.push(selected.get('skill:review'));
    });

    (editor['onChange'] as unknown as (text: string) => void)('');
    (editor['onSubmit'] as unknown as (text: string) => void)('/skill:review');

    expect(submitted).toEqual([path]);
    await Promise.resolve();
    expect(selected.size).toBe(0);
  });
});

describe('EditorKeyboardController shell history recall', () => {
  it('keeps an empty prompt when Up arrives with history recall disabled', () => {
    const { host } = createHarness();
    const editor = new CustomEditor(host.state.ui);
    Object.assign(host.state, { editor });
    Object.assign(host.state.appState, { disableHistoryRecall: true });
    new EditorKeyboardController(host, new ImageAttachmentStore()).install();
    editor.addToHistory('previous prompt');
    editor.handleInput('\u001B[A');
    expect(editor.getText()).toBe('');
  });

  type Recall = (entry: string, direction: 1 | -1) => string | undefined;
  type Mock = ReturnType<typeof vi.fn>;

  it('installs a filter that allows shell entries only in bash mode', () => {
    const { editor } = createHarness();
    const setHistoryFilter = editor['setHistoryFilter'] as unknown as Mock;
    expect(setHistoryFilter).toHaveBeenCalledOnce();
    const [filter] = setHistoryFilter.mock.calls[0] as [(entry: string) => boolean];

    (editor as unknown as { inputMode: string }).inputMode = 'prompt';
    expect(filter('!cmd')).toBe(true);
    expect(filter('hello')).toBe(true);

    (editor as unknown as { inputMode: string }).inputMode = 'bash';
    expect(filter('!cmd')).toBe(true);
    expect(filter('hello')).toBe(false);
  });

  it('locks the filter to the browse-entry mode once browsing starts', () => {
    const { editor } = createHarness();
    const setHistoryFilter = editor['setHistoryFilter'] as unknown as Mock;
    const [filter] = setHistoryFilter.mock.calls[0] as [(entry: string) => boolean];
    const save = editor['onHistoryDraftSave'] as unknown as () => unknown;

    (editor as unknown as { inputMode: string }).inputMode = 'prompt';
    save();
    (editor as unknown as { inputMode: string }).inputMode = 'bash';

    expect(filter('hello')).toBe(true);
    expect(filter('!cmd')).toBe(true);
  });

  it('strips the leading ! and switches to bash mode when recalling a shell entry', () => {
    const { editor } = createHarness();
    const onRecall = editor['onRecall'] as unknown as Recall;

    const result = onRecall('!cmd', -1);

    expect(result).toBe('cmd');
    expect(editor['setInputMode'] as unknown as Mock).toHaveBeenCalledWith('bash');
  });

  it('keeps plain entries as-is and switches to prompt mode', () => {
    const { editor } = createHarness();
    const onRecall = editor['onRecall'] as unknown as Recall;

    const result = onRecall('hello', -1);

    expect(result).toBeUndefined();
    expect(editor['setInputMode'] as unknown as Mock).toHaveBeenCalledWith('prompt');
  });

  it('saves the current input mode as the history draft host state', () => {
    const { editor } = createHarness();
    const save = editor['onHistoryDraftSave'] as unknown as () => unknown;

    (editor as unknown as { inputMode: string }).inputMode = 'prompt';
    expect(save()).toBe('prompt');

    (editor as unknown as { inputMode: string }).inputMode = 'bash';
    expect(save()).toBe('bash');
  });

  it('restores the input mode from the saved draft host state', () => {
    const { editor } = createHarness();
    const restore = editor['onHistoryDraftRestore'] as unknown as (state: unknown) => void;

    restore('prompt');

    expect(editor['setInputMode'] as unknown as Mock).toHaveBeenCalledWith('prompt');
  });
});

describe('EditorKeyboardController input changes', () => {
  function installExpandedText(
    editor: Harness['editor'],
    expanded: string,
  ): ReturnType<typeof vi.fn> {
    const getExpandedText = vi.fn(() => expanded);
    editor['getExpandedText'] = getExpandedText as unknown as (...args: never[]) => unknown;
    return getExpandedText;
  }

  it('forwards text changes to the border highlight and goal length warning', () => {
    const { host, editor } = createHarness();
    installExpandedText(editor, '/goal Ship feature X');
    const onChange = editor['onChange'] as unknown as (text: string) => void;

    onChange('/goal Ship feature X');

    expect(host.updateEditorBorderHighlight).toHaveBeenCalledWith('/goal Ship feature X');
    expect(host.updateGoalLengthWarning).toHaveBeenCalledWith('/goal Ship feature X');
  });

  it('measures the goal length warning on paste-expanded text, not the collapsed marker', () => {
    const { host, editor } = createHarness();
    const expanded = `/goal ${'x'.repeat(4001)}`;
    installExpandedText(editor, expanded);
    const onChange = editor['onChange'] as unknown as (text: string) => void;

    onChange('/goal [paste #1 +4000 chars]');

    expect(host.updateGoalLengthWarning).toHaveBeenCalledWith(expanded);
  });

  it('expands a leading paste marker because its content may start with /goal', () => {
    const { host, editor } = createHarness();
    const expanded = `/goal ${'x'.repeat(4001)}`;
    const getExpandedText = installExpandedText(editor, expanded);
    const onChange = editor['onChange'] as unknown as (text: string) => void;

    onChange('[paste #1 +4000 chars]');

    expect(getExpandedText).toHaveBeenCalled();
    expect(host.updateGoalLengthWarning).toHaveBeenCalledWith(expanded);
  });

  it('expands a paste that can complete a partially typed /goal command', () => {
    const { host, editor } = createHarness();
    const expanded = `/goal ${'x'.repeat(4001)}`;
    const getExpandedText = installExpandedText(editor, expanded);
    const onChange = editor['onChange'] as unknown as (text: string) => void;

    onChange('/go[paste #1 +3999 chars]');

    expect(getExpandedText).toHaveBeenCalled();
    expect(host.updateGoalLengthWarning).toHaveBeenCalledWith(expanded);
  });

  it('skips paste expansion entirely for non-goal input', () => {
    const { host, editor } = createHarness();
    const getExpandedText = installExpandedText(editor, 'whatever');
    const onChange = editor['onChange'] as unknown as (text: string) => void;

    onChange('just a normal prompt');
    onChange('/help');

    expect(getExpandedText).not.toHaveBeenCalled();
    expect(host.updateGoalLengthWarning).toHaveBeenCalledWith(undefined);
  });

  it('gates on trimmed text because submit trims leading whitespace', () => {
    const { host, editor } = createHarness();
    const expanded = `/goal ${'x'.repeat(4001)}`;
    const getExpandedText = installExpandedText(editor, expanded);
    const onChange = editor['onChange'] as unknown as (text: string) => void;

    onChange(`  /goal ${'x'.repeat(4001)}`);

    expect(getExpandedText).toHaveBeenCalled();
    expect(host.updateGoalLengthWarning).toHaveBeenCalledWith(expanded);
  });

  it('skips the goal length warning in bash mode', () => {
    const { host, editor } = createHarness();
    const getExpandedText = installExpandedText(editor, '/goal x');
    (editor as unknown as { inputMode: string }).inputMode = 'bash';
    const onChange = editor['onChange'] as unknown as (text: string) => void;

    onChange('/goal x');

    expect(getExpandedText).not.toHaveBeenCalled();
    expect(host.updateGoalLengthWarning).toHaveBeenCalledWith(undefined);
  });
});

describe('EditorKeyboardController Shift-Tab plan toggle', () => {
  function createShiftTabHarness(
    options: { sessionless?: boolean; worktreeCreationBusy?: boolean } = {},
  ) {
    const editor: Record<string, ((...args: never[]) => unknown) | undefined> = {
      setHistoryFilter: vi.fn() as unknown as (...args: never[]) => unknown,
    };
    const handlePlanToggle = vi.fn();
    const track = vi.fn();
    const showError = vi.fn();
    const showStatus = vi.fn();
    const ensureSession = vi.fn(async (): Promise<{ id: string } | undefined> => ({ id: 'ses-lazy' }));
    const host = {
      state: {
        editor,
        activeDialog: null,
        appState: { streamingPhase: 'idle', isCompacting: false, planMode: false },
        footer: { setTransientHint: vi.fn() },
        ui: {
          mode: 'regular' as const,
          requestRender: vi.fn(),
          addInputListener: vi.fn(() => () => {}),
        },
      },
      session: options.sessionless ? undefined : { cancel: vi.fn(async () => {}) },
      worktreeCreation:
        options.worktreeCreationBusy === true ? { busy: true, cancel: vi.fn() } : undefined,
      ensureSession,
      handlePlanToggle,
      track,
      showError,
      showStatus,
      btwPanelController: { scroll: vi.fn(() => false), cancelRunning: vi.fn(), closeOrCancel: vi.fn() },
    } as unknown as EditorKeyboardHost;

    new EditorKeyboardController(host, undefined as unknown as ImageAttachmentStore).install();
    const onShiftTab = editor['onShiftTab'] as unknown as () => void;
    return { onShiftTab, handlePlanToggle, track, showError, showStatus, ensureSession };
  }

  it('toggles plan mode directly with an active session', () => {
    const { onShiftTab, handlePlanToggle, ensureSession } = createShiftTabHarness();

    onShiftTab();

    expect(ensureSession).not.toHaveBeenCalled();
    expect(handlePlanToggle).toHaveBeenCalledWith(true);
  });

  it('lazy-creates the session before toggling on v2 when session-less', async () => {
    const { onShiftTab, ensureSession, handlePlanToggle, track } = createShiftTabHarness({
      sessionless: true,
    });

    onShiftTab();
    expect(handlePlanToggle).not.toHaveBeenCalled();

    await vi.waitFor(() => {
      expect(handlePlanToggle).toHaveBeenCalledWith(true);
    });
    expect(ensureSession).toHaveBeenCalledOnce();
    expect(track).toHaveBeenCalledWith('shortcut_plan_toggle', { enabled: true });
  });

  it('does not toggle when the lazy creation fails on v2', async () => {
    const { onShiftTab, ensureSession, handlePlanToggle } = createShiftTabHarness({
      sessionless: true,
    });
    ensureSession.mockResolvedValue(undefined);

    onShiftTab();
    await new Promise((resolve) => setImmediate(resolve));

    expect(handlePlanToggle).not.toHaveBeenCalled();
  });

  it('ignores Shift+Tab while a worktree is being created', () => {
    const { onShiftTab, ensureSession, handlePlanToggle, showStatus } = createShiftTabHarness({
      sessionless: true,
      worktreeCreationBusy: true,
    });

    onShiftTab();

    expect(ensureSession).not.toHaveBeenCalled();
    expect(handlePlanToggle).not.toHaveBeenCalled();
    expect(showStatus).toHaveBeenCalledWith('Wait for the worktree to finish setting up.');
  });
});

describe('EditorKeyboardController Ctrl-S steering', () => {
  function createCtrlSHarness(options: {
    editorText: string;
    queued: Array<Record<string, unknown>>;
    skillCommandMap?: Map<string, string>;
    pluginCommandMap?: Map<string, string>;
    skillVariantPathForCommand?: (commandName: string, tokenStart: number) => string | undefined;
    steering?: boolean;
  }) {
    const steerQueuedMessagesIntoRunningTurn = vi.fn();
    const updateQueueDisplay = vi.fn();
    const setText = vi.fn();
    const editor: Record<string, ((...args: never[]) => unknown) | undefined> = {
      setHistoryFilter: vi.fn() as unknown as (...args: never[]) => unknown,
      setInputMode: vi.fn() as unknown as (...args: never[]) => unknown,
      getText: vi.fn(() => options.editorText) as unknown as (...args: never[]) => unknown,
      setText: setText as unknown as (...args: never[]) => unknown,
      inputMode: 'prompt' as unknown as (...args: never[]) => unknown,
    };
    const host = {
      state: {
        editor,
        activeDialog: null,
        queuedMessages: options.queued,
        appState: { streamingPhase: 'waiting', isCompacting: false, model: 'k2' },
        footer: { setTransientHint: vi.fn() },
        ui: {
          mode: 'regular' as const,
          requestRender: vi.fn(),
          addInputListener: vi.fn(() => () => {}),
        },
      },
      session: { id: 's1' },
      skillCommandMap: options.skillCommandMap ?? new Map(),
      pluginCommandMap: options.pluginCommandMap ?? new Map(),
      skillVariantPathForCommand: options.skillVariantPathForCommand,
      steerQueuedMessagesIntoRunningTurn,
      isSteeringQueuedMessages: vi.fn(() => options.steering ?? false),
      updateQueueDisplay,
      validateMediaCapabilities: vi.fn(() => true),
      showError: vi.fn(),
      track: vi.fn(),
      btwPanelController: {
        cancelRunning: vi.fn(() => false),
        closeOrCancel: vi.fn(() => false),
      },
    } as unknown as EditorKeyboardHost;
    const controller = new EditorKeyboardController(host, new ImageAttachmentStore());
    controller.install();
    const onCtrlS = editor['onCtrlS'];
    if (onCtrlS === undefined) throw new Error('onCtrlS handler not installed');
    return {
      host,
      editor,
      setText,
      steerQueuedMessagesIntoRunningTurn,
      updateQueueDisplay,
      onCtrlS: onCtrlS as () => void,
    };
  }

  it('leaves queued inputs owned by the coordinator until dispatch succeeds', () => {
    const queued = [
      { text: 'earlier note', agentId: 'main' },
      {
        text: 'check /skill:review',
        agentId: 'main',
        inlineSkillActivations: [{ skillName: 'review' }],
      },
      { text: 'later note', agentId: 'main' },
      { text: '!ls', agentId: 'main', mode: 'bash' },
    ];
    const { host, steerQueuedMessagesIntoRunningTurn, updateQueueDisplay, onCtrlS } =
      createCtrlSHarness({ editorText: '', queued });

    onCtrlS();

    expect(steerQueuedMessagesIntoRunningTurn).toHaveBeenCalledWith(true);
    expect(host.state.queuedMessages).toEqual(queued);
    expect(updateQueueDisplay).toHaveBeenCalled();
  });

  it('ignores Ctrl-S while a queue steer is still in flight', () => {
    const queued = [
      { text: 'already steering', agentId: 'main' },
      { text: 'later text', agentId: 'main' },
    ];
    const { host, setText, steerQueuedMessagesIntoRunningTurn, onCtrlS } = createCtrlSHarness({
      editorText: 'draft',
      queued,
      steering: true,
    });

    onCtrlS();

    expect(steerQueuedMessagesIntoRunningTurn).not.toHaveBeenCalled();
    expect(setText).not.toHaveBeenCalled();
    expect(host.state.queuedMessages).toEqual(queued);
  });

  it('includes the draft after a leading grouped skill input', () => {
    const queued = {
      text: 'check /skill:review',
      agentId: 'main',
      inlineSkillActivations: [{ skillName: 'review' }],
    };
    const { host, setText, steerQueuedMessagesIntoRunningTurn, onCtrlS } = createCtrlSHarness({
      editorText: 'later note',
      queued: [queued],
    });

    onCtrlS();

    expect(steerQueuedMessagesIntoRunningTurn).toHaveBeenCalledWith(true);
    expect(host.state.queuedMessages).toEqual([queued, { text: 'later note' }]);
    expect(setText).toHaveBeenCalledWith('');
  });

  it.each([
    ['/skill:review src/app.ts', [{ skillName: 'review', path: undefined, start: 0, args: 'src/app.ts' }]],
    ['check /skill:review', [{ skillName: 'review', path: undefined, start: 6 }]],
    ['/skill:review check /skill:review', [{
      skillName: 'review',
      path: undefined,
      start: 0,
      occurrences: [
        { commandName: 'skill:review', start: 0 },
        { commandName: 'skill:review', start: 20 },
      ],
    }]],
  ])('parses skill draft %s before asking the coordinator to steer', (text, activations) => {
    const { host, setText, steerQueuedMessagesIntoRunningTurn, onCtrlS } = createCtrlSHarness({
      editorText: text,
      queued: [],
      skillCommandMap: new Map([['skill:review', 'review']]),
    });

    onCtrlS();

    expect(steerQueuedMessagesIntoRunningTurn).toHaveBeenCalledWith(true);
    expect(host.state.queuedMessages).toEqual([
      { text, inlineSkillActivations: activations },
    ]);
    expect(setText).toHaveBeenCalledWith('');
  });

  it('preserves selected variant paths for multi-skill drafts', () => {
    const text = '/skill:review /skill:review';
    const { host, onCtrlS } = createCtrlSHarness({
      editorText: text,
      queued: [],
      skillCommandMap: new Map([['skill:review', 'review']]),
      skillVariantPathForCommand: (_commandName, start) => `/work/${start === 0 ? 'A' : 'B'}/review/SKILL.md`,
    });

    onCtrlS();

    expect(host.state.queuedMessages).toEqual([
      {
        text,
        inlineSkillActivations: [
          { skillName: 'review', path: '/work/A/review/SKILL.md', start: 0 },
          { skillName: 'review', path: '/work/B/review/SKILL.md', start: 14 },
        ],
      },
    ]);
  });

});

describe('EditorKeyboardController follow-up delivery', () => {
  const submitWith = (
    harness: Harness,
    followUpBehavior: FollowUpBehavior | undefined,
    submitKey: SubmitKey,
  ): void => {
    (harness.host.state.appState as { followUpBehavior?: FollowUpBehavior }).followUpBehavior = followUpBehavior;
    (harness.editor as Record<string, unknown>)['submitKey'] = submitKey;
    (harness.editor['onSubmit'] as unknown as (text: string) => void)('hello');
  };

  it.each([
    [undefined, 'enter', 'default'],
    [undefined, 'mod-enter', 'steer-draft'],
    [undefined, 'ctrl-q', 'queue'],
    ['queue', 'enter', 'default'],
    ['queue', 'mod-enter', 'steer-draft'],
    ['queue', 'ctrl-q', 'queue'],
    ['steer', 'enter', 'steer-draft'],
    ['steer', 'mod-enter', 'queue'],
    ['steer', 'ctrl-q', 'queue'],
  ] as const)('with follow_up_behavior %s, %s delivers %s', (followUpBehavior, submitKey, delivery) => {
    const harness = createHarness({ streamingPhase: 'waiting' });

    submitWith(harness, followUpBehavior, submitKey);

    expect(harness.host.handleUserInput).toHaveBeenCalledExactlyOnceWith('hello', delivery);
  });

  it.each(['enter', 'mod-enter', 'ctrl-q'] as const)('lets the survey intercept a %s submit first', (submitKey) => {
    const harness = createHarness({ streamingPhase: 'waiting' });
    harness.survey.handleSubmit.mockReturnValueOnce(true);

    submitWith(harness, 'steer', submitKey);

    expect(harness.host.handleUserInput).not.toHaveBeenCalled();
  });
});

describe('EditorKeyboardController survey wiring', () => {
  it('clears the pending undo-escape sequence only when the survey consumes Escape', () => {
    const { editor, openUndoSelector, survey } = createHarness();
    const onPreInput = editor['onPreInput'] as unknown as (data: string) => boolean;

    pressEscape(editor);
    survey.handlePreInput.mockReturnValueOnce(true);
    onPreInput('\u001B');
    pressEscape(editor);
    expect(openUndoSelector).not.toHaveBeenCalled();

    pressEscape(editor);
    pressEscape(editor);
    expect(openUndoSelector).toHaveBeenCalledOnce();
  });

  it('clears a pending exit when Escape arrives through the survey pre-input hook', () => {
    const { host, editor } = createHarness();
    const onPreInput = editor['onPreInput'] as unknown as (data: string) => boolean;

    pressCtrlD(editor);
    onPreInput('\u001B');
    pressCtrlD(editor);

    expect(host.requestExit).not.toHaveBeenCalled();
  });

  it('routes raw keys to the survey pre-input hook first', () => {
    const { editor, survey, prediction } = createHarness();
    const onPreInput = editor['onPreInput'] as unknown as (data: string) => boolean;

    survey.handlePreInput.mockReturnValueOnce(true);
    expect(onPreInput('\u001B[D')).toBe(true);
    expect(survey.handlePreInput).toHaveBeenCalledWith('\u001B[D');
    expect(prediction.handlePreInput).not.toHaveBeenCalled();

    survey.handlePreInput.mockReturnValueOnce(false);
    expect(onPreInput('x')).toBe(false);
    expect(prediction.handlePreInput).toHaveBeenCalledWith('x');
  });

  it('forwards editor text changes to the survey', () => {
    const { editor, survey } = createHarness();
    const onChange = editor['onChange'] as unknown as (text: string) => void;

    onChange('1');

    expect(survey.handleEditorChange).toHaveBeenCalledWith('1');
  });

  it('lets the survey intercept a submit instead of sending it', () => {
    const { host, editor, survey } = createHarness();
    const onSubmit = editor['onSubmit'] as unknown as (text: string) => void;

    survey.handleSubmit.mockReturnValueOnce(true);
    onSubmit('1');

    expect(survey.handleSubmit).toHaveBeenCalledWith('1');
    expect(host.handleUserInput).not.toHaveBeenCalled();
  });

  it('sends the submit when the survey passes it through', () => {
    const { host, editor, survey } = createHarness();
    const onSubmit = editor['onSubmit'] as unknown as (text: string) => void;

    survey.handleSubmit.mockReturnValueOnce(false);
    onSubmit('hello');

    expect(host.handleUserInput).toHaveBeenCalledWith('hello', 'default');
  });

  it('displaces the survey when the external editor opens', () => {
    vi.stubEnv('VISUAL', '');
    vi.stubEnv('EDITOR', '');
    const { editor, survey } = createHarness();
    const onOpenExternalEditor = editor['onOpenExternalEditor'] as unknown as () => void;

    onOpenExternalEditor();

    expect(survey.notifyDisplaced).toHaveBeenCalled();
  });
});

describe('EditorKeyboardController fullscreen selection copy', () => {
  async function mountSelectedTranscript(copyOnSelect = false): Promise<{
    harness: Harness;
    ui: TuiAltScreen;
    vt: VirtualTerminal;
    copySelection: ReturnType<typeof vi.fn<(text: string) => Promise<boolean | string>>>;
    passedThrough: ReturnType<typeof vi.fn>;
  }> {
    const copySelection = vi.fn<(text: string) => Promise<boolean | string>>(async () => true);
    const vt = new VirtualTerminal(20, 6);
    const ui = new TuiAltScreen(vt, undefined, undefined, { copyOnSelect, copySelection });
    ui.addChild(new Text('hello world', 0, 0));
    ui.start();
    await vt.waitForRender();
    const harness = createHarness({ ui });
    const passedThrough = vi.fn(() => undefined);
    ui.addInputListener(passedThrough);
    vt.sendInput('\u001B[<0;1;1M');
    vt.sendInput('\u001B[<32;5;1M');
    vt.sendInput('\u001B[<0;5;1m');
    await vt.waitForRender();
    return { harness, ui, vt, copySelection, passedThrough };
  }

  it.each([
    ['Ctrl+C', '\u0003'],
    ['Ctrl+C under the kitty protocol', '\u001B[99;5u'],
    ['Ctrl+C with Caps Lock on', '\u001B[67;69u'],
    ['Ctrl+Shift+C', '\u001B[99;6u'],
    ['Cmd+C', '\u001B[99;9u'],
  ])('copies the selection on %s, clears it, and swallows the key', async (_name, key) => {
    const { ui, vt, copySelection, passedThrough } = await mountSelectedTranscript();
    expect(copySelection).not.toHaveBeenCalled();

    vt.sendInput(key);

    expect(copySelection).toHaveBeenCalledWith('hello');
    expect(ui.hasActiveSelection()).toBe(false);
    expect(passedThrough).not.toHaveBeenCalled();

    vt.sendInput(key);
    expect(copySelection).toHaveBeenCalledOnce();
    expect(passedThrough).toHaveBeenCalledWith(key);
    ui.stop();
  });

  it('copies again a highlight that copy on select already copied', async () => {
    const { ui, vt, copySelection, passedThrough } = await mountSelectedTranscript(true);
    expect(copySelection).toHaveBeenCalledOnce();

    vt.sendInput('\u0003');

    expect(copySelection).toHaveBeenCalledTimes(2);
    expect(copySelection).toHaveBeenLastCalledWith('hello');
    expect(ui.hasActiveSelection()).toBe(false);
    expect(passedThrough).not.toHaveBeenCalled();
    ui.stop();
  });

  it('ignores the key release that follows a copy key', async () => {
    const { ui, vt, copySelection } = await mountSelectedTranscript();

    vt.sendInput('\u001B[99;9:3u');

    expect(copySelection).not.toHaveBeenCalled();
    expect(ui.hasActiveSelection()).toBe(true);
    ui.stop();
  });

  it('swallows the auto-repeat of a held copy key until it is released', async () => {
    const { ui, vt, copySelection, passedThrough } = await mountSelectedTranscript();

    vt.sendInput('\u001B[99;5u');
    vt.sendInput('\u001B[99;5:2u');
    vt.sendInput('\u001B[99;5:2u');

    expect(copySelection).toHaveBeenCalledOnce();
    expect(passedThrough).not.toHaveBeenCalled();

    vt.sendInput('\u001B[99;5:3u');
    vt.sendInput('\u001B[99;5u');
    vt.sendInput('\u001B[99;5:2u');

    expect(passedThrough.mock.calls).toEqual([['\u001B[99;5:3u'], ['\u001B[99;5u'], ['\u001B[99;5:2u']]);
    ui.stop();
  });

  it('breaks a pending Ctrl+C exit so the next Ctrl+C does not quit', async () => {
    const { harness, ui, vt } = await mountSelectedTranscript();
    const onCtrlC = harness.editor['onCtrlC'] as unknown as () => void;

    onCtrlC();
    expect(harness.footerHint).toHaveBeenLastCalledWith(CTRL_C_HINT.en);
    vt.sendInput('\u0003');
    expect(harness.footerHint).toHaveBeenLastCalledWith(null);
    onCtrlC();

    expect(harness.requestExit).not.toHaveBeenCalled();
    ui.stop();
  });

  it('breaks a pending double-Esc so the next Esc does not open the undo selector', async () => {
    const { harness, ui, vt } = await mountSelectedTranscript();

    pressEscape(harness.editor);
    vt.sendInput('\u0003');
    pressEscape(harness.editor);

    expect(harness.openUndoSelector).not.toHaveBeenCalled();
    ui.stop();
  });

  it('leaves Ctrl+C to the app in regular mode', async () => {
    const vt = new VirtualTerminal(20, 6);
    const ui = new TuiMainScreen(vt);
    ui.start();
    await vt.waitForRender();
    createHarness({ ui });
    const passedThrough = vi.fn(() => undefined);
    ui.addInputListener(passedThrough);

    vt.sendInput('\u0003');

    expect(passedThrough).toHaveBeenCalledWith('\u0003');
    ui.stop();
  });

  it('stops copying once the controller is disposed', async () => {
    const { harness, ui, vt, copySelection } = await mountSelectedTranscript();

    harness.controller.dispose();
    vt.sendInput('\u0003');

    expect(copySelection).not.toHaveBeenCalled();
    ui.stop();
  });

  it('activates selection copy after switching from regular to fullscreen and resets held state on switch', async () => {
    const copySelection = vi.fn<(text: string) => Promise<boolean | string>>(async () => true);
    const vt = new VirtualTerminal(20, 6);
    const session = new TuiRendererSession({
      terminal: vt,
      initialMode: 'regular',
      copyOnSelect: false,
      createRenderer: ({ mode, terminal }) =>
        mode === 'fullscreen'
          ? new TuiAltScreen(terminal, undefined, undefined, {
              copyOnSelect: false,
              copySelection,
            })
          : new TuiMainScreen(terminal),
    });
    const harness = createHarness({ ui: session.ui });
    const passedThrough = vi.fn(() => undefined);
    session.ui.addInputListener(passedThrough);
    session.ui.addChild(new Text('hello world', 0, 0));
    session.ui.start();
    await vt.waitForRender();

    vt.sendInput('\u0003');
    expect(copySelection).not.toHaveBeenCalled();
    expect(passedThrough).toHaveBeenCalledWith('\u0003');
    passedThrough.mockClear();

    session.switchMode('fullscreen', {
      copyOnSelect: false,
      onBeforeStart: () => {
        session.ui.addChild(new Text('hello world', 0, 0));
      },
    });
    await vt.waitForRender();

    vt.sendInput('\u001B[<0;1;1M');
    vt.sendInput('\u001B[<32;5;1M');
    vt.sendInput('\u001B[<0;5;1m');
    await vt.waitForRender();

    vt.sendInput('\u001B[99;5u');
    expect(copySelection).toHaveBeenCalledWith('hello');
    expect(passedThrough).not.toHaveBeenCalled();

    harness.controller.resetSelectionCopyState();
    vt.sendInput('\u001B[99;5:2u');
    expect(passedThrough).toHaveBeenCalledWith('\u001B[99;5:2u');

    session.ui.stop();
  });
});
