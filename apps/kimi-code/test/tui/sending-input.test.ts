import { stripVTControlCharacters } from 'node:util';

import { ErrorCodes, KimiError } from '@moonshot-ai/kimi-code-sdk';
import { DOM_ELEMENT, themeColor, type Element } from '@moonshot-ai/pi-tui/dom';
import { solidPng } from '@moonshot-ai/testkit/fixtures';
import { describe, expect, it, vi } from 'vitest';

import { UserMessageComponent } from '#/tui/components/messages/user-message';
import type { KimiTUI } from '#/tui/kimi-tui';

import { ClipboardMediaError, readClipboardMedia } from '#/utils/clipboard/clipboard-image';
import { editInExternalEditor } from '#/utils/process/external-editor';

import { startLiveTui, type LiveTui } from '../helpers/live-tui';

vi.mock('#/utils/clipboard/clipboard-image', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#/utils/clipboard/clipboard-image')>()),
  readClipboardMedia: vi.fn(async () => null),
}));
vi.mock('#/utils/clipboard/clipboard-text', () => ({ copyTextToClipboard: vi.fn(async () => {}) }));
vi.mock('#/utils/process/external-editor', () => ({
  resolveEditorCommand: () => 'vim',
  editInExternalEditor: vi.fn(async () => undefined),
}));

const ENTER = '\r';
const ESC = '\u001B';
const CTRL_C = '\u0003';
const CTRL_G = '\u0007';
const CTRL_S = '\u0013';
const HOME = '\u001B[H';
const UP = '\u001B[A';
const DOWN = '\u001B[B';

async function start(overrides: Record<string, unknown> = {}) {
  const session = {
    listSkills: async () => [{ name: 'review', description: 'Review', path: '/skills/review', source: 'user' }],
    listPluginCommands: async () => [{ pluginId: 'demo', name: 'release', description: 'Release' }],
    promptWithSkills: vi.fn(async () => {}),
    activatePluginCommand: vi.fn(async () => {}),
    cancel: vi.fn(async () => {}),
    takeOverLock: vi.fn(async (_opts?: { mode?: string }) => ({ status: 'accepted' as const, sessionId: 'ses-1' })),
    ...overrides,
  };
  const live = await startLiveTui(session);
  const tui = live.tui as unknown as KimiTUI;
  await tui.refreshSkillCommands(tui.session);
  await tui.refreshPluginCommands(tui.session);
  return { live, tui, session };
}

function useModel(tui: KimiTUI, capabilities: string[]): void {
  tui.setAppState({
    availableModels: { k2: { provider: 'kimi', model: 'moonshot-v1', maxContextSize: 100, capabilities } },
  });
}

function dialog(live: LiveTui): string {
  return stripVTControlCharacters(live.state.editorContainer.render(120).join('\n'));
}

function press(live: LiveTui, ...keys: string[]): void {
  for (const key of keys) live.state.ui.getFocusedComponent()?.handleInput?.(key);
}

describe('an attachment the current model cannot read', () => {
  const ways = [
    ['a message', (placeholder: string) => `look at ${placeholder}`],
    ['a message with a skill', (placeholder: string) => `look at ${placeholder} with /skill:review`],
    ['a plugin command', (placeholder: string) => `/demo:release ${placeholder}`],
  ] as const;

  it.each(ways)('stops %s before it is sent, and lets it through once the model can read it', async (_way, textFor) => {
    const { live, tui, session } = await start();
    const image = live.state.imageStore.addImage(new Uint8Array([1, 2, 3]), 'image/png', 2, 2);
    const sent = [live.session.prompt, session.promptWithSkills, session.activatePluginCommand];
    const text = textFor(image.placeholder);
    useModel(tui, ['thinking', 'video_in']);

    live.tui.handleUserInput(text);
    await vi.waitFor(() => {
      expect(live.screen()).toContain('Current model does not support image input.');
    });
    expect(sent.flatMap((call) => call.mock.calls)).toEqual([]);
    expect(live.state.appState.streamingPhase).toBe('idle');

    useModel(tui, ['image_in']);
    live.tui.handleUserInput(text);
    await vi.waitFor(() => {
      expect(sent.flatMap((call) => call.mock.calls)).toHaveLength(1);
    });
  });

  it('names video when only video is the problem', async () => {
    const { live, tui } = await start();
    const video = live.state.imageStore.addVideo('video/mp4', '/videos/demo.mp4');
    live.state.imageStore.completeVideo(video, { fileId: 'file-1' });
    useModel(tui, ['image_in']);

    live.tui.handleUserInput(`look at ${video.placeholder}`);

    await vi.waitFor(() => {
      expect(live.screen()).toContain('Current model does not support video input.');
    });
    expect(live.session.prompt).not.toHaveBeenCalled();
  });
});

describe('without a model', () => {
  it.each(['hello', 'check this /skill:review', '/new'])('"%s" sends nothing and says how to get one', async (text) => {
    const { live, tui, session } = await start();
    tui.setAppState({ model: '' });

    live.tui.handleUserInput(text);

    await vi.waitFor(() => {
      expect(live.screen()).toContain('LLM not set, send "/login" to login');
    });
    expect(live.session.prompt).not.toHaveBeenCalled();
    expect(session.promptWithSkills).not.toHaveBeenCalled();
    expect(live.state.appState.sessionId).toBe('ses-1');
  });
});

describe('a session that another window is using', () => {
  const occupied = new KimiError(ErrorCodes.SESSION_OCCUPIED, 'in use');

  it.each([
    ['a message with a skill', 'promptWithSkills', 'check this /skill:review'],
    ['a plugin command', 'activatePluginCommand', '/demo:release v2'],
  ] as const)('gets %s again when the user takes the session over once', async (_what, method, text) => {
    const call = vi.fn(async (..._args: unknown[]) => {}).mockRejectedValueOnce(occupied);
    const { live, session } = await start({ [method]: call });

    live.tui.handleUserInput(text);
    await vi.waitFor(() => {
      expect(dialog(live)).toContain('Session in use');
    });
    expect(dialog(live)).not.toContain('Retry');
    press(live, DOWN, ENTER);

    await vi.waitFor(() => {
      expect(call).toHaveBeenCalledTimes(2);
    });
    const [first, second] = call.mock.calls;
    expect(second?.slice(0, 2)).toEqual(first?.slice(0, 2));
    expect(live.state.editor.getText()).toBe('');
    expect(session.takeOverLock.mock.calls.filter(([opts]) => opts?.mode === 'graceful')).toEqual([[{ mode: 'graceful' }]]);
  });

  it('focuses Cancel by default so pressing Enter keeps the draft without taking over', async () => {
    const promptWithSkills = vi.fn(async () => Promise.reject(occupied));
    const { live, session } = await start({ promptWithSkills });

    live.tui.handleUserInput('check this /skill:review');
    await vi.waitFor(() => {
      expect(dialog(live)).toContain('Session in use');
    });
    press(live, ENTER);

    expect(live.state.editor.getText()).toBe('check this /skill:review');
    expect(promptWithSkills).toHaveBeenCalledOnce();
    expect(session.takeOverLock).not.toHaveBeenCalledWith({ mode: 'graceful' });
  });

  it('gives a message with a skill back to the editor when the user stops trying', async () => {
    const promptWithSkills = vi.fn(async () => Promise.reject(occupied));
    const { live } = await start({ promptWithSkills });

    live.tui.handleUserInput('check this /skill:review');
    await vi.waitFor(() => {
      expect(dialog(live)).toContain('Session in use');
    });
    press(live, ESC);

    expect(live.state.editor.getText()).toBe('check this /skill:review');
    expect(live.screen()).not.toContain('check this');
    expect(promptWithSkills).toHaveBeenCalledOnce();
  });

  it.each([
    ['a plugin command', 'activatePluginCommand', '/demo:release v2', 'Command "demo:release" failed: script not found'],
    ['a skill', 'promptWithSkills', 'check this /skill:review', 'Skill activation failed: script not found'],
  ] as const)('is not blamed when %s fails for another reason', async (_what, method, text, message) => {
    const { live } = await start({ [method]: async () => Promise.reject(new Error('script not found')) });

    live.tui.handleUserInput(text);

    await vi.waitFor(() => {
      expect(live.screen()).toContain(message);
    });
    expect(dialog(live)).not.toContain('Session in use');
    expect(live.state.appState.streamingPhase).toBe('idle');
  });
});

describe('a shell command typed with !', () => {
  function type(live: LiveTui, text: string): void {
    if (text.startsWith('!')) {
      live.state.editor.setInputMode('bash');
      live.tui.handleUserInput(text.slice(1));
      return;
    }
    live.tui.handleUserInput(text);
  }

  it('shows why it could not run and gives the prompt back', async () => {
    const { live } = await start({ runShellCommand: async () => Promise.reject(new Error('no shell found')) });

    type(live, '!make');

    await vi.waitFor(() => {
      expect(live.screen()).toContain('Shell command failed: no shell found');
    });
    expect(live.screen()).toContain('$ make');
    expect(live.state.appState.streamingPhase).toBe('idle');
  });

  it('echoes the command in the shell color, held as a theme color', async () => {
    const { live } = await start({ runShellCommand: async () => ({ stdout: 'built', stderr: '', isError: false }) });
    const colors = (element: Element): unknown[] => [element.style.color, ...element.children.flatMap(colors)];

    type(live, '!make');

    await vi.waitFor(() => {
      expect(live.screen()).toContain('built');
    });
    const echo = live.state.transcriptContainer.children.find((child) => child instanceof UserMessageComponent);
    expect(colors(echo![DOM_ELEMENT]())).toContainEqual(themeColor('shellMode'));
  });

  it('runs what the user typed meanwhile in the same order', async () => {
    const finish: Array<(result: { stdout: string; stderr: string; isError: boolean }) => void> = [];
    const runShellCommand = vi.fn(
      async (_command: string) =>
        new Promise((resolve) => {
          finish.push(resolve);
        }),
    );
    const { live } = await start({ runShellCommand });
    const ran = (): unknown[] => runShellCommand.mock.calls.map(([command]) => command);

    type(live, '!make');
    type(live, '!make test');
    type(live, 'did it pass?');
    expect(ran()).toEqual(['make']);

    finish[0]?.({ stdout: 'built', stderr: '', isError: false });
    await vi.waitFor(() => {
      expect(ran()).toEqual(['make', 'make test']);
    });
    expect(live.session.prompt).not.toHaveBeenCalled();

    finish[1]?.({ stdout: '', stderr: '2 failed', isError: true });
    await vi.waitFor(() => {
      expect(live.session.prompt.mock.calls.map(([input]) => input)).toEqual(['did it pass?']);
    });
    expect(live.screen()).toMatch(/\$ make\n[^]*built[^]*\$ make test\n[^]*2 failed[^]*did it pass\?/);
  });

  it('is stopped with Esc, and says so when it cannot be stopped', async () => {
    const cancelShellCommand = vi.fn(async (_id: string) => Promise.reject(new Error('it is gone')));
    const runShellCommand = vi.fn(async (_command: string, _options: { commandId: string }) => new Promise(() => {}));
    const { live } = await start({ runShellCommand, cancelShellCommand });

    type(live, '!sleep 100');
    live.state.editor.handleInput?.(ESC);

    await vi.waitFor(() => {
      expect(live.screen()).toContain('Failed to cancel shell command: it is gone');
    });
    expect(cancelShellCommand.mock.calls).toEqual([[runShellCommand.mock.calls[0]?.[1].commandId]]);
  });
});

describe('keys pressed in the prompt', () => {
  function type(live: LiveTui, ...keys: string[]): void {
    for (const key of keys) live.state.editor.handleInput?.(key);
  }

  function startTurn(live: LiveTui): void {
    live.emit(
      { type: 'turn.started', turnId: 1, origin: { kind: 'user' } },
      { type: 'turn.step.started', turnId: 1, step: 1 },
    );
  }

  it('Ctrl+C first clears what was typed, then stops the answer', async () => {
    const { live, session } = await start();
    startTurn(live);
    live.state.editor.setText('half a thought');

    live.state.editor.handleInput?.(CTRL_C);
    expect(live.state.editor.getText()).toBe('');
    expect(session.cancel).not.toHaveBeenCalled();

    live.state.editor.handleInput?.(CTRL_C);
    expect(session.cancel).toHaveBeenCalledOnce();
  });

  it('Ctrl+C stops a request that is waiting for a provider instead of leaving', async () => {
    const { live, tui } = await start();
    const requestExit = vi.spyOn(tui, 'requestExit').mockResolvedValue();
    const cancel = vi.fn();
    tui.cancelInFlight = cancel;

    live.state.editor.handleInput?.(CTRL_C);
    expect(cancel).toHaveBeenCalledOnce();
    expect(tui.cancelInFlight).toBeUndefined();
    expect(live.statusLine()).not.toContain('again to exit');

    live.state.editor.setText('draft');
    live.state.editor.handleInput?.(CTRL_C);
    expect(live.state.editor.getText()).toBe('');
    expect(requestExit).not.toHaveBeenCalled();
    live.state.editor.handleInput?.(CTRL_C);
    expect(requestExit).toHaveBeenCalledOnce();
    expect(cancel).toHaveBeenCalledOnce();
  });

  it.each([
    ['an image the model cannot read', { model: 'k2' }, 'Current model does not support image input.'],
    ['no model', { model: '' }, 'LLM not set, send "/login" to login'],
  ])('Ctrl+S keeps the draft when it cannot be sent into the answer: %s', async (_case, appState, message) => {
    const steer = vi.fn(async () => ({}));
    const { live, tui } = await start({ steer });
    startTurn(live);
    const image = live.state.imageStore.addImage(new Uint8Array([1, 2, 3]), 'image/png', 2, 2);
    useModel(tui, ['thinking']);
    tui.setAppState(appState);
    live.state.editor.setText(`also check ${image.placeholder}`);

    live.state.editor.handleInput?.(CTRL_S);

    expect(live.screen()).toContain(message);
    expect(live.state.editor.getText()).toBe(`also check ${image.placeholder}`);
    expect(steer).not.toHaveBeenCalled();
    expect(live.state.queuedMessages).toEqual([]);
  });

  it('pasting says why the clipboard could not be used', async () => {
    vi.mocked(readClipboardMedia).mockRejectedValueOnce(new ClipboardMediaError('The image is larger than 100 MB.'));
    const { live } = await start();

    await expect(live.state.editor.onPasteImage?.()).resolves.toBe(true);

    expect(live.screen()).toContain('The image is larger than 100 MB.');
    expect(live.state.editor.getText()).toBe('');
  });

  it('pasting falls back to text when the clipboard helper itself breaks', async () => {
    vi.mocked(readClipboardMedia).mockRejectedValueOnce(new Error('helper crashed'));
    const { live } = await start();

    await expect(live.state.editor.onPasteImage?.()).resolves.toBe(false);

    expect(live.screen()).not.toContain('helper crashed');
  });

  it('an upload that finishes after the user started a new session is deleted again', async () => {
    let finishUpload: ((file: { id: string }) => void) | undefined;
    const deleteFile = vi.fn(async (_id: string) => {});
    vi.mocked(readClipboardMedia).mockResolvedValueOnce({
      kind: 'image',
      bytes: solidPng(4, 2),
      mimeType: 'image/png',
    });
    const { live, tui } = await start();
    Object.assign(tui.harness, {
      deleteFile,
      uploadFile: async () =>
        new Promise((resolve) => {
          finishUpload = resolve;
        }),
    });

    await live.state.editor.onPasteImage?.();
    expect(live.state.editor.getText()).toContain('4×2');
    await vi.waitFor(() => {
      expect(finishUpload).toBeDefined();
    });
    await live.tui.createNewSession();
    finishUpload?.({ id: 'file-late' });

    await vi.waitFor(() => {
      expect(deleteFile.mock.calls).toEqual([['file-late']]);
    });
  });

  it('Ctrl+G brings the prompt back with its text when the editor program fails', async () => {
    vi.mocked(editInExternalEditor).mockRejectedValueOnce(new Error('vim exited with code 1'));
    const { live } = await start();
    const stop = vi.spyOn(live.state.ui, 'stop').mockImplementation(() => {});
    const restart = vi.spyOn(live.state.ui, 'start').mockImplementation(() => {});
    live.state.editor.setText('a long prompt');

    live.state.editor.handleInput?.(CTRL_G);

    await vi.waitFor(() => {
      expect(live.screen()).toContain('External editor failed: vim exited with code 1');
      expect(restart).toHaveBeenCalledOnce();
    });
    expect(stop).toHaveBeenCalledOnce();
    expect(live.state.editor.getText()).toBe('a long prompt');
    expect(live.state.ui.getFocusedComponent()).toBe(live.state.editor);
    expect(live.state.externalEditorRunning).toBe(false);
  });

  it('Ctrl+G opens the whole text of a long paste, not the note that stands for it', async () => {
    const { live } = await start();
    vi.spyOn(live.state.ui, 'stop').mockImplementation(() => {});
    vi.spyOn(live.state.ui, 'start').mockImplementation(() => {});
    const pasted = Array.from({ length: 40 }, (_, line) => `line ${String(line)}`).join('\n');
    vi.mocked(editInExternalEditor).mockClear();
    type(live, 'fix: ', `\u001B[200~${pasted}\u001B[201~`);
    expect(live.state.editor.getText()).not.toContain('line 20');

    type(live, CTRL_G);

    await vi.waitFor(() => {
      expect(vi.mocked(editInExternalEditor).mock.calls.map(([text]) => text)).toEqual([`fix: ${pasted}`]);
    });
  });

  it('going through earlier messages and back leaves a half-typed shell command a shell command', async () => {
    const { live } = await start();
    live.state.editor.addToHistory('!git status');
    type(live, '!', 'make te');
    expect(live.state.editor.inputMode).toBe('bash');

    type(live, HOME, UP);
    expect([live.state.editor.getText(), live.state.editor.inputMode]).toEqual(['git status', 'bash']);
    type(live, DOWN);

    expect([live.state.editor.getText(), live.state.editor.inputMode]).toEqual(['make te', 'bash']);
  });
});
