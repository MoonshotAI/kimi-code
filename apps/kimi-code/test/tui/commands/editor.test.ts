import { afterEach, describe, expect, it, vi } from 'vitest';

import { handleEditorCommand } from '#/tui/commands/config';
import type { SlashCommandHost } from '#/tui/commands/dispatch';

const mocks = vi.hoisted(() => ({ saveTuiConfig: vi.fn(async () => {}) }));

vi.mock('../../../src/tui/config', async () => ({
  ...(await vi.importActual<typeof import('../../../src/tui/config.js')>('../../../src/tui/config.js')),
  saveTuiConfig: mocks.saveTuiConfig,
}));

function makeHost(editorCommand: string | null) {
  const setAppState = vi.fn();
  const showStatus = vi.fn();
  const host = {
    state: { appState: { theme: 'auto', editorCommand, notifications: { enabled: true, condition: 'unfocused' } } },
    setAppState,
    showStatus,
  } as unknown as SlashCommandHost;
  return { host, setAppState, showStatus };
}

afterEach(() => {
  mocks.saveTuiConfig.mockReset();
});

describe('/editor <command>', () => {
  it('saves the editor and uses it from now on', async () => {
    const { host, setAppState, showStatus } = makeHost(null);

    await handleEditorCommand(host, ' code --wait ');

    expect(mocks.saveTuiConfig).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ editorCommand: 'code --wait', theme: 'auto' }));
    expect(setAppState).toHaveBeenCalledExactlyOnceWith({ editorCommand: 'code --wait' });
    expect(showStatus).toHaveBeenCalledWith('Editor set to "code --wait".');
  });

  it('writes nothing when the editor is already the chosen one', async () => {
    const { host, setAppState, showStatus } = makeHost('vim');

    await handleEditorCommand(host, 'vim');

    expect(mocks.saveTuiConfig).not.toHaveBeenCalled();
    expect(setAppState).not.toHaveBeenCalled();
    expect(showStatus).toHaveBeenCalledWith('Editor unchanged: vim');
  });

  it('keeps the current editor when the setting cannot be saved', async () => {
    mocks.saveTuiConfig.mockRejectedValueOnce(new Error('disk full'));
    const { host, setAppState, showStatus } = makeHost('vim');

    await handleEditorCommand(host, 'nano');

    expect(setAppState).not.toHaveBeenCalled();
    expect(showStatus).toHaveBeenCalledWith('Failed to save editor: disk full', 'error');
  });
});
