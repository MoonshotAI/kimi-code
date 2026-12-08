import { describe, expect, it, vi } from 'vitest';

import { applyHardwareCursorChoice } from '#/tui/commands/config';
import { darkColors } from '#/tui/theme/colors';

const mocks = vi.hoisted(() => ({
  saveTuiConfig: vi.fn(),
}));

vi.mock('../../../src/tui/config', async () => {
  const actual = await vi.importActual<typeof import('../../../src/tui/config.js')>(
    '../../../src/tui/config.js',
  );
  return {
    ...actual,
    saveTuiConfig: mocks.saveTuiConfig,
  };
});

function makeHost(showHardwareCursor?: boolean) {
  const appState = {
    theme: 'auto' as const,
    editorCommand: null,
    showHardwareCursor,
    notifications: { enabled: true, condition: 'unfocused' as const },
    upgrade: { autoInstall: true },
    transcript: { toolCallDensity: 'compact' as const, thinking: 'grouped' as const },
  };
  return {
    state: {
      appState,
      theme: { palette: darkColors },
      ui: { setShowHardwareCursor: vi.fn() },
    },
    setAppState: vi.fn((patch: Partial<typeof appState>) => {
      Object.assign(appState, patch);
    }),
    showStatus: vi.fn(),
  };
}

describe('hardware cursor preference', () => {
  it('persists the setting and applies it to the active renderer', async () => {
    mocks.saveTuiConfig.mockReset();
    const host = makeHost();

    await applyHardwareCursorChoice(host, true);

    expect(mocks.saveTuiConfig).toHaveBeenCalledWith(
      expect.objectContaining({ showHardwareCursor: true }),
    );
    expect(host.state.appState.showHardwareCursor).toBe(true);
    expect(host.state.ui.setShowHardwareCursor).toHaveBeenCalledWith(true);
    expect(host.showStatus).toHaveBeenCalledWith('Hardware cursor on.');
  });

  it('does not rewrite the config when the stored value is unchanged', async () => {
    mocks.saveTuiConfig.mockReset();
    const host = makeHost(false);

    await applyHardwareCursorChoice(host, false);

    expect(mocks.saveTuiConfig).not.toHaveBeenCalled();
    expect(host.state.ui.setShowHardwareCursor).not.toHaveBeenCalled();
    expect(host.showStatus).toHaveBeenCalledWith('Hardware cursor already off.');
  });

  it('reports a save failure without touching appState or the renderer', async () => {
    mocks.saveTuiConfig.mockReset();
    mocks.saveTuiConfig.mockRejectedValueOnce(new Error('disk full'));
    const host = makeHost();

    await applyHardwareCursorChoice(host, true);

    expect(host.setAppState).not.toHaveBeenCalled();
    expect(host.state.ui.setShowHardwareCursor).not.toHaveBeenCalled();
    expect(host.state.appState.showHardwareCursor).toBeUndefined();
    expect(host.showStatus).toHaveBeenCalledWith(
      'Failed to save hardware cursor setting: disk full',
      'error',
    );
  });
});
