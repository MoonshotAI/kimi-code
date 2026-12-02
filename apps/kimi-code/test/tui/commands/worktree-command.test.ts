import { afterEach, describe, expect, it, mock } from 'bun:test';

import { setExperimentalFeatures } from '#/tui/commands/experimental-flags';
import { dispatchInput, type SlashCommandHost } from '#/tui/commands/dispatch';
import { waitForAssertion } from '#test/helpers/waitFor';

function makeHost() {
  return {
    state: {
      appState: { streamingPhase: 'idle', isCompacting: false, model: 'kimi' },
      ui: { mode: 'regular' as const },
    },
    session: undefined,
    skillCommandMap: new Map<string, string>(),
    pluginCommandMap: new Map<string, string>(),
    showWorktreePanel: mock(() => Promise.resolve()),
    showError: mock(),
    showStatus: mock(),
    showNotice: mock(),
    track: mock(),
  };
}

afterEach(() => {
  setExperimentalFeatures([]);
});

describe('dispatchInput /worktree', () => {
  it('opens the worktree panel', async () => {
    setExperimentalFeatures([{ id: 'worktree', enabled: true }]);
    const host = makeHost();

    dispatchInput(host as unknown as SlashCommandHost, '/worktree');

    await waitForAssertion(() => {
      expect(host.showWorktreePanel).toHaveBeenCalledTimes(1);
    });
    expect(host.showError).not.toHaveBeenCalled();
  });
});
