import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';

import { applyTuiModeChoice } from '#/tui/commands/config';
import * as tuiConfig from '#/tui/config';
import type { TuiMode } from '#/tui/config';
import { getTuiModeSwitchBlockedNotice } from '#/tui/constant/kimi-tui';
import type { TuiModeSwitchResult } from '#/tui/tui-renderer';
import { restoreEnvs, setEnv } from '#test/helpers/stubs';

const mocks = {
  saveTuiConfig: spyOn(tuiConfig, 'saveTuiConfig').mockImplementation(async () => {}),
};

function makeHost(
  tuiMode: 'regular' | 'fullscreen',
  runningMode: 'regular' | 'fullscreen' = 'regular',
  switchResult?: TuiModeSwitchResult,
) {
  const ui = { mode: runningMode };
  return {
    state: {
      appState: {
        theme: 'auto' as const,
        tuiMode,
        editorCommand: null,
        notifications: { enabled: true, condition: 'unfocused' as const },
        upgrade: { autoInstall: true },
      },
      ui,
    },
    setAppState: mock(),
    showStatus: mock(),
    showNotice: mock(),
    switchTuiMode: mock((mode: TuiMode): TuiModeSwitchResult => {
      if (switchResult !== undefined) return switchResult;
      if (mode === ui.mode) return { status: 'unchanged', mode };
      const from = ui.mode;
      ui.mode = mode;
      return { status: 'switched', from, to: mode };
    }),
    track: mock(),
  };
}

describe('tui mode preference commands', () => {
  beforeEach(() => {
    setEnv('KIMI_CODE_TUI_FULL_SCREEN', '');
    setEnv('KIMI_CODE_EXPERIMENTAL_FLAG', '');
    setEnv('TERM', 'xterm-256color');
    setEnv('TERMUX_VERSION', '');
    setEnv('TMUX', '');
  });

  afterEach(() => {
    restoreEnvs();
  });

  it('saves fullscreen to tui.toml, mirrors appState, tracks switch, and switches live without restart notice', async () => {
    mocks.saveTuiConfig.mockClear();
    const host = makeHost('regular', 'regular');

    await applyTuiModeChoice(host, 'fullscreen');

    expect(mocks.saveTuiConfig).toHaveBeenCalledWith(
      expect.objectContaining({ tuiMode: 'fullscreen' }),
    );
    expect(host.setAppState).toHaveBeenCalledWith({ tuiMode: 'fullscreen' });
    expect(host.track).toHaveBeenCalledWith('tui_mode_switch', { tui_mode: 'fullscreen' });
    expect(host.switchTuiMode).toHaveBeenCalledWith('fullscreen');
    expect(host.showStatus).toHaveBeenCalledWith('TUI mode set to fullscreen.', 'success');
    expect(host.showNotice).not.toHaveBeenCalled();
  });

  it('saves config and shows the blocked notice when live switching is blocked', async () => {
    mocks.saveTuiConfig.mockClear();
    const host = makeHost('regular', 'regular', { status: 'blocked', reason: 'active-overlay' });

    await applyTuiModeChoice(host, 'fullscreen');

    expect(mocks.saveTuiConfig).toHaveBeenCalledWith(
      expect.objectContaining({ tuiMode: 'fullscreen' }),
    );
    expect(host.setAppState).toHaveBeenCalledWith({ tuiMode: 'fullscreen' });
    expect(host.switchTuiMode).toHaveBeenCalledWith('fullscreen');
    expect(host.showStatus).toHaveBeenCalledWith('TUI mode set to fullscreen.', 'success');
    expect(host.showNotice).toHaveBeenCalledWith(getTuiModeSwitchBlockedNotice());
  });

  it('retries live switching without rewriting tui.toml when reselecting an already-saved mode that differs from runtime', async () => {
    mocks.saveTuiConfig.mockClear();
    const host = makeHost('fullscreen', 'regular');

    await applyTuiModeChoice(host, 'fullscreen');

    expect(mocks.saveTuiConfig).not.toHaveBeenCalled();
    expect(host.setAppState).not.toHaveBeenCalled();
    expect(host.track).not.toHaveBeenCalled();
    expect(host.switchTuiMode).toHaveBeenCalledWith('fullscreen');
    expect(host.showStatus).toHaveBeenCalledWith('Switched TUI mode to fullscreen.', 'success');
    expect(host.showNotice).not.toHaveBeenCalled();
  });

  it('shows the blocked notice when retrying an already-saved mode is still blocked', async () => {
    mocks.saveTuiConfig.mockClear();
    const host = makeHost('fullscreen', 'regular', {
      status: 'blocked',
      reason: 'screen-takeover',
    });

    await applyTuiModeChoice(host, 'fullscreen');

    expect(mocks.saveTuiConfig).not.toHaveBeenCalled();
    expect(host.switchTuiMode).toHaveBeenCalledWith('fullscreen');
    expect(host.showStatus).toHaveBeenCalledWith('TUI mode already fullscreen.');
    expect(host.showNotice).toHaveBeenCalledWith(getTuiModeSwitchBlockedNotice());
  });

  it('skips notices when switching config back to the running mode', async () => {
    mocks.saveTuiConfig.mockClear();
    const host = makeHost('fullscreen', 'regular');

    await applyTuiModeChoice(host, 'regular');

    expect(mocks.saveTuiConfig).toHaveBeenCalledWith(
      expect.objectContaining({ tuiMode: 'regular' }),
    );
    expect(host.setAppState).toHaveBeenCalledWith({ tuiMode: 'regular' });
    expect(host.switchTuiMode).toHaveBeenCalledWith('regular');
    expect(host.showNotice).not.toHaveBeenCalled();
  });

  it('does not rewrite the config when the value is unchanged', async () => {
    mocks.saveTuiConfig.mockClear();
    const host = makeHost('regular');

    await applyTuiModeChoice(host, 'regular');

    expect(mocks.saveTuiConfig).not.toHaveBeenCalled();
    expect(host.setAppState).not.toHaveBeenCalled();
    expect(host.switchTuiMode).toHaveBeenCalledWith('regular');
    expect(host.showNotice).not.toHaveBeenCalled();
    expect(host.showStatus).toHaveBeenCalledWith('TUI mode already regular.');
  });

  it('reports a save failure without touching appState or switching mode', async () => {
    mocks.saveTuiConfig.mockRejectedValueOnce(new Error('disk full'));
    const host = makeHost('regular');

    await applyTuiModeChoice(host, 'fullscreen');

    expect(host.setAppState).not.toHaveBeenCalled();
    expect(host.track).not.toHaveBeenCalled();
    expect(host.switchTuiMode).not.toHaveBeenCalled();
    expect(host.showNotice).not.toHaveBeenCalled();
    expect(host.showStatus).toHaveBeenCalledWith('Failed to save TUI mode: disk full', 'error');
  });

  it('explains when KIMI_CODE_TUI_FULL_SCREEN overrides the saved preference', async () => {
    setEnv('KIMI_CODE_TUI_FULL_SCREEN', '0');
    mocks.saveTuiConfig.mockClear();
    const host = makeHost('regular', 'regular');

    await applyTuiModeChoice(host, 'fullscreen');

    expect(mocks.saveTuiConfig).toHaveBeenCalledWith(
      expect.objectContaining({ tuiMode: 'fullscreen' }),
    );
    expect(host.switchTuiMode).not.toHaveBeenCalled();
    expect(host.showNotice).toHaveBeenCalledWith(
      'Saved to tui.toml; unset KIMI_CODE_TUI_FULL_SCREEN for it to take effect.',
    );
  });
});
