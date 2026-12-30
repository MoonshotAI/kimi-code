import { once, type EventEmitter } from 'node:events';
import { stripVTControlCharacters } from 'node:util';

import { TuiAltScreen, setKittyProtocolActive, type Component } from '@moonshot-ai/pi-tui';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { EarlyInput, type ReplayTarget } from '#/early-input/early-input';
import { QUIET_MS } from '#/early-input/quiet-gate';
import { setEarlyInput } from '#/early-input/slot';
import { promptForForcedUpgradeChoice } from '#/cli/update/forced-prompt';
import { CustomEditor } from '#/tui/components/editor/custom-editor';
import { EXIT_CONFIRM_WINDOW_MS } from '#/tui/constant/exit-confirm';
import { TERMINAL_THEME_DETECT_TIMEOUT_MS } from '#/tui/constant/terminal';
import { currentTheme, detectTerminalTheme, getBuiltInPalette } from '#/tui/theme';
import { createTUIState, mountFooter, setEditorSlot } from '#/tui/tui-state';
import type { AppState } from '#/tui/types';

import { useFakeStdio } from './fake-stdio';

vi.mock('#/utils/flow-control', () => ({ disableFlowControl: () => undefined }));

const PASTE_START = '\u001B[200~';
const PASTE_END = '\u001B[201~';

function showEarly(detectTheme = false, disablePasteBurst = false): EarlyInput {
  const early = new EarlyInput({ detectTheme, disablePasteBurst });
  setEarlyInput(early);
  onTestFinished(() => {
    early.withdraw();
    setEarlyInput(undefined);
    currentTheme.setPalette(getBuiltInPalette('dark'));
  });
  return early;
}

function recordingTarget(): ReplayTarget & { readonly keys: string[] } {
  const keys: string[] = [];
  return { keys, typeKey: (data) => keys.push(data), setDisablePasteBurst: () => {} };
}

function realEditor(early: EarlyInput) {
  const submitted: string[] = [];
  const ui = new TuiAltScreen(early.terminal);
  const editor = new CustomEditor(ui);
  editor.onSubmit = (text) => {
    submitted.push(text);
  };
  editor.onCtrlC = () => {
    editor.setText('');
  };
  ui.addChild(editor);
  ui.setFocus(editor);
  early.handOver(setKittyProtocolActive);
  ui.start();
  onTestFinished(() => {
    ui.stop();
  });
  return { editor, submitted };
}

const canSubmit = { canSubmit: () => true, disablePasteBurst: false };

function mountMainTui(early: EarlyInput) {
  const state = createTUIState({
    initialAppState: {
      model: 'test-model',
      workDir: '/tmp/kimi-test',
      additionalDirs: [],
      sessionId: '',
      permissionMode: 'manual',
      planMode: false,
      inputMode: 'prompt',
      swarmMode: false,
      thinkingEffort: 'off',
      contextUsage: 0,
      contextTokens: 0,
      maxContextTokens: 0,
      isCompacting: false,
      isReplaying: false,
      streamingPhase: 'idle',
      streamingStartTime: 0,
      theme: 'dark',
      version: '0.0.0-test',
      editorCommand: null,
      notifications: { enabled: false, condition: 'unfocused' },
      upgrade: { autoInstall: false },
      transcript: { toolCallDensity: 'compact', thinking: 'grouped' },
      statusLine: { items: null, command: null },
      availableModels: {},
      availableProviders: {},
      sessionTitle: null,
    } as unknown as AppState,
    startup: { continueLast: false, yolo: false, auto: false, plan: false },
    resolvedTuiMode: 'fullscreen',
  } as unknown as Parameters<typeof createTUIState>[0]);
  mountFooter(state);
  setEditorSlot(state, state.editor);
  state.ui.setFocus(state.editor);
  early.handOver(setKittyProtocolActive);
  state.ui.start();
  onTestFinished(() => {
    state.ui.stop();
  });
  return state;
}

describe('input captured before the interface has loaded', () => {
  it('draws no early box and paints the full welcome and typed text in the first frame', async () => {
    const stdio = useFakeStdio();
    const early = showEarly();
    stdio.type('hello');
    await early.drawWaitingKeys();
    expect(stdio.output()).not.toContain('hello');
    expect(stdio.output()).not.toContain('\u001B[?1049h');
    expect(stdio.output()).not.toMatch(/[╭╰]/u);

    const state = mountMainTui(early);
    const bursts: string[] = [];
    const renderNow = state.ui.renderNow.bind(state.ui);
    vi.spyOn(state.ui, 'renderNow').mockImplementation((force?: boolean) => {
      const mark = stdio.output().length;
      renderNow(force);
      bursts.push(stripVTControlCharacters(stdio.output().slice(mark)));
    });
    early.replay(state.editor, canSubmit);
    state.ui.renderNow(true);

    expect(bursts[0]).toContain('hello');
    expect(bursts[0]).toContain('test-model');
    const rows = await stdio.rows();
    expect(rows.join('\n')).toContain('hello');
    expect(rows.some((row) => /^ ╰─+╯$/u.test(row))).toBe(true);
  });

  it('counts the time spent loading towards the wait for a terminal that does not report its background', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    vi.stubEnv('CI', undefined);
    vi.stubEnv('NO_COLOR', undefined);
    vi.stubEnv('FORCE_COLOR', undefined);
    vi.stubEnv('COLORFGBG', '0;15');
    onTestFinished(() => {
      vi.useRealTimers();
      vi.unstubAllEnvs();
    });
    useFakeStdio();
    showEarly(true);
    vi.advanceTimersByTime(TERMINAL_THEME_DETECT_TIMEOUT_MS);
    const theme = detectTerminalTheme();
    vi.advanceTimersByTime(1);
    await expect(theme).resolves.toBe('light');
  });

  it('still takes a background report that was waiting to be read when the wait ended', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    vi.stubEnv('CI', undefined);
    vi.stubEnv('NO_COLOR', undefined);
    vi.stubEnv('FORCE_COLOR', undefined);
    vi.stubEnv('COLORFGBG', undefined);
    onTestFinished(() => {
      vi.useRealTimers();
      vi.unstubAllEnvs();
    });
    const stdio = useFakeStdio();
    showEarly(true);
    vi.advanceTimersByTime(TERMINAL_THEME_DETECT_TIMEOUT_MS);
    const theme = detectTerminalTheme();
    vi.advanceTimersByTime(1);
    stdio.type('\u001B]11;rgb:ffff/ffff/ffff\u0007');
    await expect(theme).resolves.toBe('light');
  });

  it('keeps keys between loading steps without echoing them', async () => {
    const stdio = useFakeStdio();
    const early = showEarly();
    stdio.type('hello');
    await early.drawWaitingKeys();
    expect(stdio.output()).not.toContain('hello');
    const { editor } = realEditor(early);
    early.replay(editor, canSubmit);
    expect(editor.getText()).toBe('hello');
  });

  it('keeps typed, pasted and split characters without echoing, and keeps terminal reports out of the text', async () => {
    const stdio = useFakeStdio();
    const early = showEarly();
    const bytes = Buffer.from('你好');
    stdio.type(bytes.subarray(0, 2));
    stdio.type(bytes.subarray(2));
    stdio.type('\u001B[?62;c\u001B]11;rgb:ffff/ffff/ffff\u0007\u001B[<0;5;5M');
    stdio.type(`${PASTE_START}one\ntwo${PASTE_END}`);
    await early.drawWaitingKeys();
    expect(stdio.output()).not.toContain('你好');

    const { editor, submitted } = realEditor(early);
    early.replay(editor, canSubmit);
    expect(editor.getText()).toBe('你好one\ntwo');
    expect(submitted).toEqual([]);
  });

  it('lays out the first formal frame for the window size after loading', async () => {
    const stdio = useFakeStdio();
    const early = showEarly();
    stdio.type('hello');
    stdio.resize(60, 20);
    await early.drawWaitingKeys();
    expect(stdio.output()).not.toContain('╰');

    const state = mountMainTui(early);
    early.replay(state.editor, canSubmit);
    state.ui.renderNow(true);
    const rows = await stdio.rows();
    expect(rows.some((row) => /^ ╰─{56}╯$/u.test(row))).toBe(true);
    expect(rows.join('\n')).toContain('hello');
  });

  it('takes the colors of a light terminal, and tells the interface', async () => {
    const stdio = useFakeStdio();
    vi.stubEnv('CI', '');
    vi.stubEnv('NO_COLOR', '');
    vi.stubEnv('FORCE_COLOR', '');
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    showEarly(true);
    const theme = detectTerminalTheme();
    stdio.type('\u001B]11;rgb:ffff/ffff/ffff\u0007');
    await expect(theme).resolves.toBe('light');
    expect(currentTheme.color('border')).toBe(getBuiltInPalette('light').border);
  });
});

describe('keys pressed before the interface has loaded', () => {
  it('reach the real input box in the order they were pressed', async () => {
    const stdio = useFakeStdio();
    const early = showEarly();
    stdio.type('first');
    stdio.type('\r');
    stdio.type('second');
    const { editor, submitted } = realEditor(early);
    stdio.type('!');
    early.replay(editor, canSubmit);
    stdio.type('?');
    expect(submitted).toEqual(['first']);
    expect(editor.getText()).toBe('second!?');
  });

  it('keep a paste that was still arriving when the interface took over', async () => {
    const stdio = useFakeStdio();
    const early = showEarly();
    stdio.type(`${PASTE_START}one\ntw`);
    const { editor, submitted } = realEditor(early);
    stdio.type(`o\nthree${PASTE_END}`);
    early.replay(editor, canSubmit);
    expect(editor.getExpandedText()).toBe('one\ntwo\nthree');
    expect(submitted).toEqual([]);
  });

  it('include keys that only the real input box acts on', async () => {
    const stdio = useFakeStdio();
    const early = showEarly();
    stdio.type('text');
    stdio.type('\u001A');
    const target = recordingTarget();
    early.handOver(setKittyProtocolActive);
    onTestFinished(() => {
      early.terminal.stop();
    });
    early.replay(target, canSubmit);
    expect(target.keys.join('')).toBe('text\u001A');
  });

  it('send a slash command only when Enter was pressed', async () => {
    const stdio = useFakeStdio();
    const early = showEarly();
    stdio.type('/help');
    stdio.type('\r');
    const { editor, submitted } = realEditor(early);
    early.replay(editor, canSubmit);
    expect(submitted).toEqual(['/help']);
  });

  it('keeps the draft after a command interrupts replay of a rapid paste', () => {
    const stdio = useFakeStdio();
    const early = showEarly();
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setImmediate', 'clearImmediate'] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    stdio.type('/help\rtext\r');
    const { editor, submitted } = realEditor(early);
    early.replay(editor, { canSubmit: () => submitted.length === 0, disablePasteBurst: false });
    vi.advanceTimersByTime(QUIET_MS * 2);
    expect(submitted).toEqual(['/help']);
    expect(editor.getText()).toBe('text');
  });

  it('are kept as text without sending when a dialog has replaced the input box', async () => {
    const stdio = useFakeStdio();
    const early = showEarly();
    stdio.type('first');
    stdio.type('\r');
    stdio.type('second');
    stdio.type('\r');
    const { editor, submitted } = realEditor(early);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setImmediate', 'clearImmediate'] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    early.replay(editor, { canSubmit: () => false, disablePasteBurst: false });
    stdio.type('\r');
    vi.advanceTimersByTime(QUIET_MS * 2);
    expect(submitted).toEqual([]);
    expect(editor.getText()).toBe('first\nsecond');
  });
});

describe('text that arrives in unusual forms before the interface has loaded', () => {
  it('is not sent when a terminal pastes lines without marking them as a paste', async () => {
    const stdio = useFakeStdio();
    const early = showEarly();
    stdio.type('first long line\rsecond long line\r');
    await early.drawWaitingKeys();
    expect(stdio.output()).not.toContain('second long line');
    const { editor, submitted } = realEditor(early);
    early.replay(editor, canSubmit);
    expect(submitted).toEqual([]);
    expect(editor.getText()).toBe('first long line\nsecond long line\n');
  });

  it('is sent line by line when the user turned that check off', () => {
    const stdio = useFakeStdio();
    const early = showEarly(false, true);
    stdio.type('first long line\rsecond long line\r');
    const { editor, submitted } = realEditor(early);
    early.replay(editor, { canSubmit: () => true, disablePasteBurst: true });
    expect(submitted).toEqual(['first long line', 'second long line']);
  });

  it.each([
    ['\u001B[27;2;72~i', 'Hi'],
    ['\u001B[72;2ui', 'Hi'],
    ['a\u001B[32;2ub', 'a b'],
    ['\u001B[57400u', '1'],
  ])('is kept without echo through a prompt: %j', async (sent, text) => {
    const stdio = useFakeStdio();
    const early = showEarly();
    stdio.type(sent);
    await early.drawWaitingKeys();
    expect(stripVTControlCharacters(stdio.output())).not.toContain(text);
    const { editor } = realEditor(early);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setImmediate', 'clearImmediate'] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    early.replay(editor, { canSubmit: () => false, disablePasteBurst: false });
    vi.advanceTimersByTime(QUIET_MS * 2);
    expect(editor.getText()).toBe(text);
  });

  it('keeps line breaks typed with Shift-Enter through a prompt', () => {
    const stdio = useFakeStdio();
    const early = showEarly();
    stdio.type('one\u001B[13;2utwo');
    const { editor } = realEditor(early);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setImmediate', 'clearImmediate'] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    early.replay(editor, { canSubmit: () => false, disablePasteBurst: false });
    vi.advanceTimersByTime(QUIET_MS * 2);
    expect(editor.getText()).toBe('one\ntwo');
  });
});

describe('Ctrl-C and Ctrl-D before the interface has loaded', () => {
  it.each(['\r', '\t', '\u001B[A', '\u001B[27u'])('leaves after %j was pressed, without sending anything', async (key) => {
    const stdio = useFakeStdio();
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => {}) as unknown as typeof process.exit);
    onTestFinished(() => {
      exit.mockRestore();
    });
    const early = showEarly();
    stdio.type('hello');
    stdio.type(key);
    stdio.type('\u0003');
    await early.drawWaitingKeys();
    expect(exit).not.toHaveBeenCalled();
    expect(stdio.output()).not.toContain('Press Ctrl+C again');
    stdio.type('\u0003');
    expect(exit).toHaveBeenCalledWith(0);
  });

  it.each([
    ['\u0003', 'onCtrlC'],
    ['\u0004', 'onCtrlD'],
  ] as const)('counts a press before and a press after the interface took over: %j', (key, handler) => {
    const stdio = useFakeStdio();
    const early = showEarly();
    stdio.type(key);
    const { editor } = realEditor(early);
    const pressed = vi.fn();
    editor[handler] = pressed;
    stdio.type(key);
    expect(pressed).toHaveBeenCalledTimes(2);
    early.replay(editor, canSubmit);
    expect(pressed).toHaveBeenCalledTimes(2);
  });

  it('passes a press during the shutdown on once', () => {
    const stdio = useFakeStdio();
    const early = showEarly();
    const stop = vi.fn();
    early.stopWith(stop);
    stdio.type('\u0003');
    stdio.type('\u0003');
    expect(stop).toHaveBeenCalledOnce();
    const { editor } = realEditor(early);
    const pressed = vi.fn();
    editor.onCtrlC = pressed;
    stdio.type('\u0003');
    expect(pressed).toHaveBeenCalledOnce();
  });

  it('passes a single press on to the interface', () => {
    const stdio = useFakeStdio();
    const early = showEarly();
    stdio.type('\u0003');
    const { editor } = realEditor(early);
    const pressed = vi.fn();
    editor.onCtrlC = pressed;
    early.replay(editor, canSubmit);
    expect(pressed).toHaveBeenCalledOnce();
  });

  it.each([
    ['/skill:x', true],
    ['use /skill:x', true],
    [`${PASTE_START}/skill:x${PASTE_END}`, true],
    ['x\u007F/skill:x', true],
    ['x\u001B[127;2u/skill:x', true],
    ['skill:x\u001B[H/', true],
    ['fix this\u001B[13;2u/skill:x', true],
    ['\u001B[A', true],
    ['fix src/main.ts', false],
    ['text\u001B[D\r', false],
  ])('knows whether %j needs the commands or the history', (keys, needed) => {
    const stdio = useFakeStdio();
    const early = showEarly();
    stdio.type(keys);
    expect(early.mayNeedCommandsOrHistory).toBe(needed);
  });

  it('reaches the interface that has taken over but does not take other keys yet', () => {
    const stdio = useFakeStdio();
    const early = showEarly();
    stdio.type('hello');
    stdio.type('\r');
    const { editor, submitted } = realEditor(early);
    const interrupted = vi.fn();
    editor.onCtrlC = interrupted;
    stdio.type('\u0003');
    expect(interrupted).toHaveBeenCalledOnce();
    early.replay(editor, canSubmit);
    expect(submitted).toEqual([]);
  });

  it.each(['\u0003', '\u0004'])('ask for a second press on an empty log, then exit and restore the terminal', async (key) => {
    const stdio = useFakeStdio();
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => {}) as unknown as typeof process.exit);
    onTestFinished(() => {
      exit.mockRestore();
    });
    const early = showEarly();
    stdio.type(key);
    await early.drawWaitingKeys();
    expect(exit).not.toHaveBeenCalled();
    stdio.type(key);
    expect(exit).toHaveBeenCalledWith(0);
    expect(stdio.isRaw()).toBe(false);
    expect(stdio.output()).toContain('Bye!');
    expect(stdio.output()).toContain('\u001B[?2004l');
    expect(stdio.output()).not.toContain('\u001B[?1049h');
  });

  it('passes Ctrl-D to the log instead of exiting when text is buffered', async () => {
    const stdio = useFakeStdio();
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => {}) as unknown as typeof process.exit);
    onTestFinished(() => {
      exit.mockRestore();
    });
    const early = showEarly();
    stdio.type('ab');
    stdio.type('\u0004');
    await early.drawWaitingKeys();
    expect(exit).not.toHaveBeenCalled();
    const target = recordingTarget();
    early.replay(target, canSubmit);
    expect(target.keys.join('')).toBe('ab\u0004');
  });

  it('forgets a first exit key once the confirm window passes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const stdio = useFakeStdio();
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => {}) as unknown as typeof process.exit);
    onTestFinished(() => {
      exit.mockRestore();
    });
    showEarly();
    stdio.type('\u0003');
    vi.advanceTimersByTime(EXIT_CONFIRM_WINDOW_MS + 1);
    stdio.type('\u0003');
    expect(exit).not.toHaveBeenCalled();
    stdio.type('\u0003');
    expect(exit).toHaveBeenCalledWith(0);
  });

  it('clears the text first', async () => {
    const stdio = useFakeStdio();
    const early = showEarly();
    stdio.type('hello');
    stdio.type('\u0003');
    stdio.type('again');
    const { editor } = realEditor(early);
    early.replay(editor, canSubmit);
    expect(editor.getText()).toBe('again');
  });
});

describe('giving the terminal back', () => {
  const RESTORED = ['\u001B[?2004l'];

  it.each([
    ['something else prints to the output', () => process.stdout.write('A warning\n')],
    ['something else prints an error', () => process.stderr.write('A failure\n')],
    ['the program crashes while it loads', () => (process as EventEmitter).emit('uncaughtExceptionMonitor', new Error('boom'), 'uncaughtException')],
  ])('restores it before %s', async (_name, happen) => {
    const stdio = useFakeStdio();
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    onTestFinished(() => {
      stderr.mockRestore();
    });
    const early = showEarly();
    stdio.type('hello');
    happen();
    expect(early.isShown).toBe(false);
    expect(stdio.isRaw()).toBe(false);
    for (const sequence of RESTORED) expect(stdio.output()).toContain(sequence);
    expect(stdio.output()).not.toContain('\u001B[?1049h');
    const text = recordingTarget();
    early.replay(text, canSubmit);
    expect(text.keys.join('')).toBe('hello');
  });

  it.each([
    ['SIGTERM', 143],
    ['SIGHUP', 129],
    ['SIGINT', 130],
  ] as const)('restores it on %s', async (signal, code) => {
    const stdio = useFakeStdio();
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => {}) as unknown as typeof process.exit);
    onTestFinished(() => {
      exit.mockRestore();
    });
    showEarly();
    (process as EventEmitter).emit(signal, signal);
    expect(exit).toHaveBeenCalledWith(code);
    expect(stdio.isRaw()).toBe(false);
    for (const sequence of RESTORED) expect(stdio.output()).toContain(sequence);
    expect(stdio.output()).not.toContain('\u001B[?1049h');
  });
});

const EARLY_KEYS = ['y', 'n', ' ', '1', '2', '\r', '\n', '\t', '\u001B', '\u001B[A', '\u001B[B', '\u001B[C', '\u0003', '\u0004'];

describe('prompts shown during startup', () => {
  it.each(EARLY_KEYS)('do not take %j from before or just after they appear', async (key) => {
    const stdio = useFakeStdio();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setImmediate', 'clearImmediate'] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const early = showEarly();
    const seen: string[] = [];
    stdio.type(`a${key}`);
    early.handOver(setKittyProtocolActive);
    const prompt: Component = { render: () => ['Trust?'], invalidate: () => {}, handleInput: (data) => seen.push(data) };
    const ui = new TuiAltScreen(early.terminal);
    ui.addChild(prompt);
    ui.setFocus(prompt);
    stdio.type(key);
    ui.start();
    onTestFinished(() => {
      ui.stop();
    });
    early.letPromptAnswer();
    stdio.type(key);
    vi.advanceTimersByTime(QUIET_MS - 1);
    stdio.type(key);
    vi.advanceTimersByTime(QUIET_MS - 1);
    stdio.type(key);
    expect(seen).toEqual([]);

    vi.advanceTimersByTime(QUIET_MS * 2);
    stdio.type('y');
    expect(seen).toEqual(['y']);
  });

  it('do not take mouse clicks from before they appear', async () => {
    const stdio = useFakeStdio();
    const early = showEarly();
    early.handOver(setKittyProtocolActive);
    const seen: string[] = [];
    early.terminal.start((data) => seen.push(data), () => {});
    onTestFinished(() => {
      early.terminal.stop();
    });
    stdio.type('\u001B[<0;5;5M\u001B[<0;5;5m');
    expect(seen).toEqual([]);
  });

  it('do not take a key that was waiting while the program was busy', async () => {
    const stdio = useFakeStdio();
    const early = showEarly();
    early.handOver(setKittyProtocolActive);
    const seen: string[] = [];
    early.terminal.start((data) => seen.push(data), () => {});
    onTestFinished(() => {
      early.terminal.stop();
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setImmediate', 'clearImmediate'] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    stdio.type('a');
    early.letPromptAnswer();
    vi.advanceTimersToNextTimer();
    stdio.type('\r');
    vi.advanceTimersToNextTimer();
    stdio.type('\r');
    expect(seen).toEqual([]);
  });

  it.each(EARLY_KEYS)('of a required upgrade do not take %j', async (key) => {
    const stdio = useFakeStdio();
    const early = showEarly();
    stdio.type(`a${key}`);
    const answered = vi.fn();
    const answer = promptForForcedUpgradeChoice({
      currentVersion: '1.0.0',
      minimumVersion: '2.0.0',
      targetVersion: '2.0.0',
      canInstall: true,
      skipAvailableAt: 0,
    });
    void answer.then(answered);
    await stdio.rowsShowing('❯ Install update now');
    expect(early.isShown).toBe(false);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setImmediate', 'clearImmediate'] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const pressed = once(process.stdin, 'keypress');
    stdio.type(key);
    vi.advanceTimersByTime(QUIET_MS - 1);
    await pressed;
    await Promise.resolve();
    expect(answered).not.toHaveBeenCalled();
    expect(stdio.output()).not.toContain('❯ Skip for this run');

    vi.advanceTimersByTime(QUIET_MS * 2);
    stdio.type('\r');
    await expect(answer).resolves.toBe('install');
  });

  it('of a required upgrade do not take the rest of a paste that was still arriving', async () => {
    const stdio = useFakeStdio();
    showEarly();
    stdio.type(`${PASTE_START}one\r`);
    const answered = vi.fn();
    const answer = promptForForcedUpgradeChoice({
      currentVersion: '1.0.0',
      minimumVersion: '2.0.0',
      targetVersion: '2.0.0',
      canInstall: true,
      skipAvailableAt: 0,
    });
    void answer.then(answered);
    await stdio.rowsShowing('❯ Install update now');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setImmediate', 'clearImmediate'] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const pressed = once(process.stdin, 'keypress');
    stdio.type(`two\rthree${PASTE_END}`);
    await pressed;
    await Promise.resolve();
    expect(answered).not.toHaveBeenCalled();
    vi.advanceTimersByTime(QUIET_MS * 2);
    stdio.type('\r');
    await expect(answer).resolves.toBe('install');
  });

  it('take an answer at once when nothing was pressed before they appeared', async () => {
    const stdio = useFakeStdio();
    const early = showEarly(true);
    early.handOver(setKittyProtocolActive);
    const seen: string[] = [];
    early.terminal.start((data) => seen.push(data), () => {});
    onTestFinished(() => {
      early.terminal.stop();
    });
    stdio.type('\u001B[?62;c');
    seen.length = 0;
    await expect(early.takeWaitingKeys()).resolves.toBe(false);
    early.letPromptAnswer();
    stdio.type('\r');
    expect(seen).toEqual(['\r']);
  });

  it.each([
    [['\u001B'], ''],
    [['\u001B[13;'], '1u'],
    [['\u001B', '[13;', '1'], ':1u'],
    [['\u001BO'], 'M'],
  ])('do not take a key that the terminal had only partly delivered: %j', async (parts, rest) => {
    const stdio = useFakeStdio();
    const early = showEarly();
    early.handOver(setKittyProtocolActive);
    const seen: string[] = [];
    early.terminal.start((data) => seen.push(data), () => {});
    onTestFinished(() => {
      early.terminal.stop();
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    for (const part of parts) stdio.type(part);
    early.letPromptAnswer();
    if (rest !== '') stdio.type(rest);
    vi.advanceTimersByTime(QUIET_MS - 1);
    expect(seen).toEqual([]);
  });
});
