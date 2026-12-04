import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';

import type { Component, Focusable } from '@moonshot-ai/pi-tui';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ChoicePickerComponent } from '#/tui/components/dialogs/choice-picker';
import { parseTuiConfig, type TuiMode } from '#/tui/config';
import { decideTuiModePrompt, TuiModePromptController } from '#/tui/controllers/tui-mode-prompt';
import type { TuiModeSwitchResult } from '#/tui/tui-renderer';

const NORMAL_TERMINAL: Readonly<Record<string, string>> = { TERM: 'xterm-256color' };
const TMUX_SESSION = {
  TMUX: '/tmp/tmux-501/default,123,0',
  TERM_PROGRAM: 'tmux',
  TERM: 'tmux-256color',
};
const ITERM2_TMUX_CC = {
  TMUX: '/tmp/tmux-501/default,123,0',
  TERM_PROGRAM: 'iTerm.app',
  TERM: 'xterm-256color',
};

let home: string;
let stateFile: string;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setImmediate'] });
  home = mkdtempSync(join(tmpdir(), 'kimi-tui-mode-prompt-'));
  stateFile = join(home, 'tui-mode-prompt.json');
  vi.stubEnv('KIMI_CODE_HOME', home);
  vi.stubEnv('KIMI_CODE_TUI_FULL_SCREEN', '');
  vi.stubEnv('TERM', 'xterm-256color');
  vi.stubEnv('TERMUX_VERSION', '');
  vi.stubEnv('TMUX', '');
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

type Panel = Component & Focusable;

function makeHost(tuiMode: TuiMode | undefined, runningMode: TuiMode = 'regular') {
  let mounted: { readonly panel: Panel; readonly onDisplaced?: () => void } | undefined;
  let draft = '';
  let stateRecordedWhenShown: boolean | undefined;
  let sessionAssembly = Promise.resolve();
  const state = {
    activeDialog: null as string | null,
    editorReplacementMounted: false,
    externalEditorRunning: false,
    queuedMessages: [] as unknown[],
    queuedMessageDispatchPending: false,
    editor: { getText: () => draft },
    ui: { mode: runningMode },
    appState: {
      theme: 'auto',
      tuiMode,
      editorCommand: null,
      notifications: { enabled: true, condition: 'unfocused' },
      upgrade: { autoInstall: true },
      transcript: { toolCallDensity: 'compact', thinking: 'grouped' },
      isCompacting: false,
      isReplaying: false,
      streamingPhase: 'idle',
    },
  };
  const host = {
    aborted: false,
    sessionReplacementInFlight: false,
    state,
    track: vi.fn(),
    waitForSessionAssembly: vi.fn(() => sessionAssembly),
    setAppState: vi.fn((patch: Record<string, unknown>) => Object.assign(state.appState, patch)),
    showStatus: vi.fn(),
    showNotice: vi.fn(),
    mountEditorReplacement: vi.fn((panel: Panel, onDisplaced?: () => void) => {
      const previous = mounted;
      stateRecordedWhenShown ??= existsSync(stateFile);
      mounted = { panel, onDisplaced };
      state.editorReplacementMounted = true;
      previous?.onDisplaced?.();
    }),
    restoreEditor: vi.fn(() => {
      const previous = mounted;
      mounted = undefined;
      state.editorReplacementMounted = false;
      previous?.onDisplaced?.();
    }),
    switchTuiMode: vi.fn((mode: TuiMode): TuiModeSwitchResult => {
      if (state.editorReplacementMounted || state.activeDialog !== null) {
        return { status: 'blocked', reason: 'editor-replacement' };
      }
      if (mode === state.ui.mode) return { status: 'unchanged', mode };
      const from = state.ui.mode;
      state.ui.mode = mode;
      return { status: 'switched', from, to: mode };
    }),
  };
  return {
    host,
    mountedPanel: () => mounted?.panel,
    stateRecordedWhenShown: () => stateRecordedWhenShown,
    type: (text: string) => {
      draft = text;
    },
    holdSessionAssembly: () => {
      let release!: () => void;
      sessionAssembly = new Promise<void>((resolve) => {
        release = resolve;
      });
      return release;
    },
  };
}

type FakeHost = ReturnType<typeof makeHost>;

function promptFor(fake: FakeHost, env: Readonly<Record<string, string>> = NORMAL_TERMINAL) {
  return new TuiModePromptController(fake.host as never, {
    env,
    probeTmuxControlMode: () => false,
    stateFile,
  });
}

function shownPrompt(fake: FakeHost): ChoicePickerComponent {
  const panel = fake.mountedPanel();
  expect(panel).toBeInstanceOf(ChoicePickerComponent);
  return panel as ChoicePickerComponent;
}

async function launch(
  fake: FakeHost,
  env?: Readonly<Record<string, string>>,
): Promise<TuiModePromptController> {
  const controller = promptFor(fake, env);
  await controller.run();
  await vi.runAllTimersAsync();
  return controller;
}

async function retry(controller: TuiModePromptController): Promise<void> {
  controller.retry();
  await vi.runAllTimersAsync();
}

async function expectNoPromptOnNextLaunch(): Promise<void> {
  const next = makeHost('regular');
  await launch(next);
  expect(next.mountedPanel()).toBeUndefined();
}

describe('decideTuiModePrompt', () => {
  it.each([
    ['notice', 'tui_mode is unset and fullscreen runs by default', undefined, 'fullscreen', NORMAL_TERMINAL, false],
    ['settle', 'tui_mode is unset and the terminal falls back to regular', undefined, 'regular', { TERM: 'dumb' }, false],
    ['settle', 'tui_mode is fullscreen', 'fullscreen', 'fullscreen', NORMAL_TERMINAL, false],
    ['settle', 'KIMI_CODE_TUI_FULL_SCREEN=1 overrides regular', 'regular', 'fullscreen', { ...NORMAL_TERMINAL, KIMI_CODE_TUI_FULL_SCREEN: '1' }, false],
    ['none', 'KIMI_CODE_TUI_FULL_SCREEN=0 forces regular', 'regular', 'regular', { ...NORMAL_TERMINAL, KIMI_CODE_TUI_FULL_SCREEN: '0' }, false],
    ['none', 'regular runs in a dumb terminal', 'regular', 'regular', { TERM: 'dumb' }, false],
    ['none', 'regular runs in Termux', 'regular', 'regular', { ...NORMAL_TERMINAL, TERMUX_VERSION: '0.118.0' }, false],
    ['none', 'regular runs in tmux -CC under iTerm2', 'regular', 'regular', ITERM2_TMUX_CC, false],
    ['none', 'regular runs in tmux control mode', 'regular', 'regular', TMUX_SESSION, true],
    ['prompt', 'regular runs in a standard tmux session', 'regular', 'regular', TMUX_SESSION, false],
    ['prompt', 'regular runs in a normal terminal', 'regular', 'regular', NORMAL_TERMINAL, false],
  ] as const)('returns %s when %s', (expected, _situation, configured, running, env, controlMode) => {
    expect(decideTuiModePrompt(configured, running, env, () => controlMode)).toBe(expected);
  });
});

describe('TuiModePromptController', () => {
  it.each([
    ['tui_mode is unset and the terminal falls back to regular', undefined, 'regular', { TERM: 'dumb' }],
    ['tui_mode is fullscreen', 'fullscreen', 'fullscreen', NORMAL_TERMINAL],
    ['KIMI_CODE_TUI_FULL_SCREEN=1 already runs fullscreen', 'regular', 'fullscreen', { ...NORMAL_TERMINAL, KIMI_CODE_TUI_FULL_SCREEN: '1' }],
  ] as const)('records the prompt as handled without showing anything when %s', async (_situation, configured, running, env) => {
    const fake = makeHost(configured, running);

    await launch(fake, env);

    expect(fake.mountedPanel()).toBeUndefined();
    expect(fake.host.showNotice).not.toHaveBeenCalled();
    expect(fake.host.track).not.toHaveBeenCalled();
    expect(existsSync(stateFile)).toBe(true);
    await expectNoPromptOnNextLaunch();
  });

  it('tells a user without tui_mode once that fullscreen is now the default', async () => {
    const fake = makeHost(undefined, 'fullscreen');

    await launch(fake);

    expect(fake.host.showNotice.mock.calls).toEqual([[
      'Kimi Code now starts in fullscreen by default.',
      "To keep the conversation in your terminal's scrollback, choose Regular in /settings → TUI mode.",
    ]]);
    expect(fake.host.track.mock.calls).toEqual([['tui_mode_default_notice_shown', {}]]);
    expect(fake.mountedPanel()).toBeUndefined();
    expect(existsSync(stateFile)).toBe(true);
    const next = makeHost(undefined, 'fullscreen');
    await launch(next);
    expect(next.host.showNotice).not.toHaveBeenCalled();
  });

  it('tells a user without tui_mode only after the startup session picker closes', async () => {
    const fake = makeHost(undefined, 'fullscreen');
    fake.host.state.activeDialog = 'session-picker';
    const controller = await launch(fake);

    expect(fake.host.showNotice).not.toHaveBeenCalled();
    expect(existsSync(stateFile)).toBe(false);

    fake.host.state.activeDialog = null;
    await retry(controller);

    expect(fake.host.showNotice).toHaveBeenCalledOnce();
    expect(existsSync(stateFile)).toBe(true);
  });

  it('skips the default notice when the user picks a TUI mode before it can show', async () => {
    const fake = makeHost(undefined, 'fullscreen');
    fake.type('half-written prompt');
    const controller = await launch(fake);

    fake.host.state.appState.tuiMode = 'regular';
    fake.type('');
    await retry(controller);

    expect(fake.host.showNotice).not.toHaveBeenCalled();
    expect(fake.mountedPanel()).toBeUndefined();
    expect(existsSync(stateFile)).toBe(true);
    await expectNoPromptOnNextLaunch();
  });

  it.each([
    ['KIMI_CODE_TUI_FULL_SCREEN=0 forces regular', { ...NORMAL_TERMINAL, KIMI_CODE_TUI_FULL_SCREEN: '0' }],
    ['the terminal falls back to regular', { TERM: 'dumb' }],
  ] as const)('neither shows nor records the prompt when %s', async (_situation, env) => {
    const fake = makeHost('regular');

    await launch(fake, env);

    expect(fake.mountedPanel()).toBeUndefined();
    expect(existsSync(stateFile)).toBe(false);
    const nextInNormalTerminal = makeHost('regular');
    await launch(nextInNormalTerminal);
    shownPrompt(nextInNormalTerminal);
  });

  it('records the prompt before showing it to a regular-mode user', async () => {
    const fake = makeHost('regular');

    await launch(fake);

    const text = stripVTControlCharacters(shownPrompt(fake).render(200).join('\n'));
    expect(text).toContain('Fullscreen mode is here');
    expect(text).toContain(
      'Kimi Code CLI now officially supports fullscreen mode. Switch to get mouse support and a tidier transcript.',
    );
    expect(text).toContain('Switch to fullscreen');
    expect(text).toContain('Keep regular mode');
    expect(text).toContain('Change it anytime in /settings → TUI mode');
    expect(fake.stateRecordedWhenShown()).toBe(true);
    expect(fake.host.track.mock.calls).toEqual([['tui_mode_prompt_shown', {}]]);
  });

  it('switches to fullscreen right away and saves it to tui.toml when the user accepts with Enter', async () => {
    const fake = makeHost('regular');
    await launch(fake);

    shownPrompt(fake).handleInput('\r');

    await vi.waitFor(() => {
      expect(fake.host.showStatus).toHaveBeenCalledWith('TUI mode set to fullscreen.', 'success');
    });
    expect(fake.host.switchTuiMode).toHaveBeenCalledWith('fullscreen');
    expect(fake.host.state.ui.mode).toBe('fullscreen');
    expect(fake.host.showNotice).not.toHaveBeenCalled();
    expect(fake.mountedPanel()).toBeUndefined();
    expect(fake.host.state.appState.tuiMode).toBe('fullscreen');
    expect(parseTuiConfig(readFileSync(join(home, 'tui.toml'), 'utf-8')).tuiMode).toBe('fullscreen');
    expect(fake.host.track.mock.calls).toEqual([
      ['tui_mode_prompt_shown', {}],
      ['tui_mode_prompt_action', { action: 'switch' }],
      ['tui_mode_switch', { tui_mode: 'fullscreen' }],
    ]);
    await expectNoPromptOnNextLaunch();
  });

  it.each([
    ['keep', (prompt: ChoicePickerComponent) => {
      prompt.handleInput('\u001B[B');
      prompt.handleInput('\r');
    }],
    ['dismiss', (prompt: ChoicePickerComponent) => {
      prompt.handleInput('\u001B');
    }],
  ] as const)('restores the editor and leaves tui.toml alone on %s', async (action, answer) => {
    const fake = makeHost('regular');
    const controller = await launch(fake);

    answer(shownPrompt(fake));
    await retry(controller);

    expect(fake.mountedPanel()).toBeUndefined();
    expect(fake.host.state.appState.tuiMode).toBe('regular');
    expect(existsSync(join(home, 'tui.toml'))).toBe(false);
    expect(fake.host.track.mock.calls).toEqual([
      ['tui_mode_prompt_shown', {}],
      ['tui_mode_prompt_action', { action }],
    ]);
    await expectNoPromptOnNextLaunch();
  });

  it('reports displaced and leaves the new panel in place when another panel takes over', async () => {
    const fake = makeHost('regular');
    await launch(fake);
    shownPrompt(fake);
    const approval = new ChoicePickerComponent({
      title: 'Approve command',
      options: [{ value: 'approve', label: 'Approve' }],
      onSelect: () => {},
      onCancel: () => {},
    });

    fake.host.mountEditorReplacement(approval);

    expect(fake.mountedPanel()).toBe(approval);
    expect(fake.host.track.mock.calls).toEqual([
      ['tui_mode_prompt_shown', {}],
      ['tui_mode_prompt_action', { action: 'displaced' }],
    ]);
    await expectNoPromptOnNextLaunch();
  });

  it.each([
    [
      'the input box has a draft',
      (fake: FakeHost) => fake.type('half-written prompt'),
      (fake: FakeHost) => fake.type(''),
    ],
    [
      'the startup session picker is open',
      (fake: FakeHost) => {
        fake.host.state.activeDialog = 'session-picker';
      },
      (fake: FakeHost) => {
        fake.host.state.activeDialog = null;
      },
    ],
  ] as const)('waits while %s and shows the prompt once it can', async (_situation, block, unblock) => {
    const fake = makeHost('regular');
    block(fake);
    const controller = await launch(fake);
    await retry(controller);

    expect(fake.mountedPanel()).toBeUndefined();
    expect(fake.host.track).not.toHaveBeenCalled();
    expect(existsSync(stateFile)).toBe(false);

    unblock(fake);
    await retry(controller);

    shownPrompt(fake);
    expect(fake.stateRecordedWhenShown()).toBe(true);
  });

  it('waits for the session that the first message is creating', async () => {
    const fake = makeHost('regular');
    const release = fake.holdSessionAssembly();
    await launch(fake);

    expect(fake.mountedPanel()).toBeUndefined();

    release();
    await vi.runAllTimersAsync();

    shownPrompt(fake);
  });

  it('neither shows nor records the prompt while Kimi Code is shutting down', async () => {
    const fake = makeHost('regular');
    fake.host.aborted = true;

    await retry(await launch(fake));

    expect(fake.mountedPanel()).toBeUndefined();
    expect(fake.host.track).not.toHaveBeenCalled();
    expect(existsSync(stateFile)).toBe(false);
  });

  it('records the prompt without showing it when the user switches to fullscreen before it can show', async () => {
    const fake = makeHost('regular');
    fake.type('half-written prompt');
    const controller = await launch(fake);

    fake.host.state.appState.tuiMode = 'fullscreen';
    fake.type('');
    await retry(controller);

    expect(fake.mountedPanel()).toBeUndefined();
    expect(fake.host.track).not.toHaveBeenCalled();
    expect(existsSync(stateFile)).toBe(true);
    await expectNoPromptOnNextLaunch();
  });

  it.each([
    ['is not valid JSON', '{'],
    ['has an unknown shape', '{"version":2}'],
  ])('does not show the prompt when the state file %s', async (_situation, content) => {
    writeFileSync(stateFile, content, 'utf-8');
    const fake = makeHost('regular');

    await launch(fake);

    expect(fake.mountedPanel()).toBeUndefined();
    expect(readFileSync(stateFile, 'utf-8')).toBe(content);
  });
});
