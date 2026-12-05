import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { beforeEach, describe, expect, it } from 'bun:test';

import { setLocale, t } from '#/i18n';
import type { SlashCommandHost } from '#/tui/commands/dispatch';
import { decideTuiModePrompt, TuiModePromptController } from '#/tui/controllers/tui-mode-prompt';
import { isTuiModePromptSettled, markTuiModePromptSettled } from '#/utils/tui-mode-prompt-state';

const NORMAL = { TERM: 'xterm-256color' };
const TMUX_CC = {
  TMUX: '/tmp/tmux-501/default,123,0',
  TERM_PROGRAM: 'tmux',
  TERM: 'tmux-256color',
};

beforeEach(() => {
  setLocale('en');
});

describe('decideTuiModePrompt', () => {
  it('notices a new default fullscreen start', () => {
    expect(decideTuiModePrompt(undefined, 'fullscreen', NORMAL)).toBe('notice');
  });

  it('settles when the new default fell back to regular', () => {
    expect(decideTuiModePrompt(undefined, 'regular', NORMAL)).toBe('settle');
  });

  it('settles when fullscreen is already configured', () => {
    expect(decideTuiModePrompt('fullscreen', 'fullscreen', NORMAL)).toBe('settle');
  });

  it('prompts a regular user whose terminal supports fullscreen', () => {
    expect(decideTuiModePrompt('regular', 'regular', NORMAL)).toBe('prompt');
  });

  it('stays quiet when the environment forces regular', () => {
    expect(
      decideTuiModePrompt('regular', 'regular', { ...NORMAL, KIMI_CODE_TUI_FULL_SCREEN: '0' }),
    ).toBe('none');
  });

  it('stays quiet when the terminal cannot show fullscreen', () => {
    expect(decideTuiModePrompt('regular', 'regular', TMUX_CC, () => true)).toBe('none');
  });
});

function hostFor(tuiMode: 'regular' | undefined, runningMode: 'regular' | 'fullscreen') {
  const notices: Array<[string, string | undefined]> = [];
  let mounted = false;
  const host = {
    aborted: false,
    sessionReplacementInFlight: false,
    state: {
      activeDialog: null,
      editorReplacementMounted: false,
      externalEditorRunning: false,
      queuedMessages: [],
      queuedMessageDispatchPending: false,
      editor: { getText: () => '' },
      ui: { mode: runningMode },
      appState: { tuiMode, isCompacting: false, isReplaying: false, streamingPhase: 'idle' },
    },
    track: () => {},
    waitForSessionAssembly: async () => {},
    setAppState: () => {},
    showStatus: () => {},
    showNotice: (title: string, detail?: string) => notices.push([title, detail]),
    mountEditorReplacement: () => {
      mounted = true;
    },
    restoreEditor: () => {},
  };
  return {
    host: host as unknown as SlashCommandHost & { aborted: boolean },
    notices,
    isMounted: () => mounted,
  };
}

async function settle(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
}

describe('TuiModePromptController', () => {
  it('shows the one-time default notice and records it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kimi-tui-mode-prompt-'));
    const stateFile = join(dir, 'state.json');
    try {
      const { host, notices } = hostFor(undefined, 'fullscreen');
      const controller = new TuiModePromptController(host, { stateFile, env: NORMAL });
      await controller.run();
      await settle();
      expect(notices).toEqual([
        [t('tui.dialogs.tuiModePrompt.noticeTitle'), t('tui.dialogs.tuiModePrompt.noticeDetail')],
      ]);
      expect(await isTuiModePromptSettled(stateFile)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('does not prompt again once the state file exists', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kimi-tui-mode-prompt-'));
    const stateFile = join(dir, 'state.json');
    try {
      markTuiModePromptSettled(stateFile);
      const { host, notices } = hostFor(undefined, 'fullscreen');
      const controller = new TuiModePromptController(host, { stateFile, env: NORMAL });
      await controller.run();
      await settle();
      expect(notices).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('offers the switch prompt to a regular-mode user', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kimi-tui-mode-prompt-'));
    const stateFile = join(dir, 'state.json');
    try {
      const { host, isMounted } = hostFor('regular', 'regular');
      const controller = new TuiModePromptController(host, { stateFile, env: NORMAL });
      await controller.run();
      await settle();
      expect(isMounted()).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
