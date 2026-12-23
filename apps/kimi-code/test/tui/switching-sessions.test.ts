import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';

import { ErrorCodes, KimiError, type KimiHarness } from '@moonshot-ai/kimi-code-sdk';
import { removeDirectory } from '@moonshot-ai/testkit/fixtures';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import type { KimiTUI } from '#/tui/kimi-tui';
import { copyTextToClipboard } from '#/utils/clipboard/clipboard-text';
import { quoteShellArg } from '#/utils/shell-quote';

import { startLiveTui, type FakeSession, type LiveTui } from '../helpers/live-tui';

vi.mock('#/utils/clipboard/clipboard-text', () => ({ copyTextToClipboard: vi.fn(async () => {}) }));

const ENTER = '\r';
const ESC = '\u001B';
const UP = '\u001B[A';
const DOWN = '\u001B[B';
const CTRL_N = '\u000E';

function makeTempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  onTestFinished(() => removeDirectory(dir));
  return dir;
}

async function start(
  harness: { readonly [Method in keyof KimiHarness]?: unknown },
  session: Record<string, unknown> = {},
): Promise<LiveTui> {
  const live = await startLiveTui(session);
  Object.assign((live.tui as unknown as KimiTUI).harness, harness);
  return live;
}

function row(id: string, workDir = '/tmp/proj-a') {
  return { id, title: `Title of ${id}`, workDir, projectWorkDir: workDir, createdAt: 1, updatedAt: 1 };
}

function dialog(live: LiveTui): string {
  return stripVTControlCharacters(live.state.editorContainer.render(120).join('\n'));
}

function press(live: LiveTui, ...keys: string[]): void {
  for (const key of keys) live.state.ui.getFocusedComponent()?.handleInput?.(key);
}

async function converse(live: LiveTui, text: string): Promise<void> {
  live.tui.handleUserInput(text);
  await vi.waitFor(() => {
    expect(live.session.prompt).toHaveBeenLastCalledWith(text, expect.anything());
  });
  live.emit(
    { type: 'turn.started', turnId: 1, origin: { kind: 'user' } },
    { type: 'turn.ended', turnId: 1, reason: 'completed', continuation: 'idle' },
  );
}

async function openPicker(live: LiveTui): Promise<void> {
  await converse(live, 'hello');
  live.tui.handleUserInput('/sessions');
  await vi.waitFor(() => {
    expect(dialog(live)).toContain('Title of');
  });
}

describe('the session picker', () => {
  const listSessionsPage = async () => ({ items: [row('ses-1'), row('ses-old')], nextCursor: undefined });

  it('says why a session cannot be opened and leaves the user in the one they had', async () => {
    const resumeSession = vi.fn(async (_input: unknown) => Promise.reject(new Error('the history is damaged')));
    const live = await start({ listSessionsPage, resumeSession });
    await openPicker(live);

    press(live, DOWN, ENTER);
    await vi.waitFor(() => {
      expect(live.screen()).toContain('Failed to resume session ses-old: the history is damaged');
    });
    expect(resumeSession).toHaveBeenCalledWith(expect.objectContaining({ id: 'ses-old' }));

    press(live, ESC);
    live.tui.handleUserInput('are you still here');
    await vi.waitFor(() => {
      expect(live.session.prompt.mock.calls.map(([input]) => input)).toEqual(['hello', 'are you still here']);
    });
    expect(live.state.appState.sessionId).toBe('ses-1');
  });

  it('does not reload the session the user is already in', async () => {
    const resumeSession = vi.fn();
    const live = await start({ listSessionsPage, resumeSession });
    await openPicker(live);

    press(live, ENTER);

    await vi.waitFor(() => {
      expect(live.screen()).toContain('Already on this session.');
    });
    expect(live.state.ui.getFocusedComponent()).toBe(live.state.editor);
    expect(resumeSession).not.toHaveBeenCalled();
  });

  it('still shows the command for a session of another folder when it cannot be copied', async () => {
    const elsewhere = makeTempDir('other-project-');
    vi.mocked(copyTextToClipboard).mockRejectedValueOnce(new Error('no clipboard'));
    const live = await start({
      listSessionsPage: async () => ({ items: [row('ses-1'), row('ses-far', elsewhere)], nextCursor: undefined }),
    });
    await openPicker(live);

    press(live, DOWN, ENTER);

    await vi.waitFor(() => {
      expect(live.screen()).toContain('Failed to copy command to clipboard');
    });
    const shown = live.screen().replaceAll(/\s+/g, '');
    expect(shown).toContain(`cd ${quoteShellArg(elsewhere)} && kimi --resume ${quoteShellArg('ses-far')}`.replaceAll(/\s+/g, ''));
    expect(live.screen()).not.toContain('Command copied');
  });

  it('keeps the sessions it has when older ones fail to load, and loads them on the next try', async () => {
    const newest = Array.from({ length: 50 }, (_, index) => row(`ses-new-${String(index)}`));
    const page = vi
      .fn()
      .mockResolvedValueOnce({ items: newest, nextCursor: 'older' })
      .mockRejectedValueOnce(new Error('disk is busy'))
      .mockResolvedValueOnce({ items: [row('ses-oldest')], nextCursor: undefined });
    const live = await start({ listSessionsPage: page });
    await openPicker(live);

    press(live, ...Array.from({ length: 49 }, () => DOWN));
    await vi.waitFor(() => {
      expect(page).toHaveBeenCalledTimes(2);
      expect(live.state.sessionsLoadingMore).toBe(false);
    });
    expect(dialog(live)).toContain('Title of ses-new-49');
    expect(dialog(live)).not.toContain('Title of ses-oldest');

    press(live, UP, DOWN);
    await vi.waitFor(() => {
      expect(page).toHaveBeenCalledTimes(3);
      press(live, DOWN);
      expect(dialog(live)).toContain('Title of ses-oldest');
    });
  });
});

describe('going to a new worktree from a conversation', () => {
  async function openWorktreeForm(harness: Parameters<typeof start>[0] = {}, session: Record<string, unknown> = {}) {
    const project = makeTempDir('project-');
    const worktree = makeTempDir('worktree-');
    const createWorktree = vi.fn(async (_input: { name?: string; base?: string }) => ({
      worktree: { path: worktree, name: 'feat', head: 'abc1234567890', branch: undefined, missing: false, managed: true },
      repoRoot: project,
      sourceRoot: project,
      cwd: worktree,
      cwdFallback: false,
      copiedFiles: [],
      sourceDirty: false,
    }));
    const live = await start(
      {
        listWorktrees: async () => ({
          repoRoot: project,
          currentCheckoutRoot: project,
          bare: false,
          repoBranch: 'main',
          repoHead: '1111111222222',
          worktrees: [],
        }),
        createWorktree,
        ...harness,
      },
      session,
    );
    await (live.tui as unknown as KimiTUI).applyWorkLocation({ cwd: project, projectRoot: project, isGitRepo: true });
    await converse(live, 'keep this context');
    live.tui.handleUserInput('/worktree');
    await vi.waitFor(() => {
      expect(dialog(live) + live.screen()).toContain('main');
    });
    press(live, CTRL_N);
    expect(dialog(live)).toContain('[ Move current ]');
    return { live, project, worktree, createWorktree };
  }

  it('moves the conversation even when the screen cannot be refreshed, and says so', async () => {
    const moveSession = vi.fn();
    const { live, worktree } = await openWorktreeForm({ moveSession });
    const moved: FakeSession = { ...live.session, prompt: vi.fn(async () => {}) };
    moveSession.mockImplementation(async () => {
      Object.assign(moved, { getStatus: vi.fn().mockRejectedValueOnce(new Error('status is gone')).mockImplementation(live.session['getStatus' as never]) });
      return moved;
    });

    press(live, ENTER);
    await vi.waitFor(() => {
      expect(live.screen()).toContain('Moved session, but failed to refresh view: status is gone');
    });
    expect(moveSession).toHaveBeenCalledWith({ id: 'ses-1', workDir: worktree });
    expect(live.state.appState.workDir).toBe(worktree);

    live.tui.handleUserInput('go on');
    await vi.waitFor(() => {
      expect(moved.prompt.mock.calls.map(([input]) => input)).toEqual(['go on']);
    });
    live.emit(
      { type: 'turn.started', turnId: 2, origin: { kind: 'user' } },
      { type: 'assistant.delta', turnId: 2, delta: 'Going on.' },
      { type: 'turn.ended', turnId: 2, reason: 'completed', continuation: 'idle' },
    );
    expect(live.screen()).toContain('Going on.');
  });

  it('refuses to move while the model is answering, and creates nothing', async () => {
    const moveSession = vi.fn();
    const { live, createWorktree } = await openWorktreeForm({ moveSession });
    live.emit({ type: 'turn.started', turnId: 2, origin: { kind: 'user' } });

    press(live, ENTER);
    await vi.waitFor(() => {
      expect(dialog(live)).toContain('Cannot move the session while a turn or compaction is running.');
    });

    expect(createWorktree).not.toHaveBeenCalled();
    expect(moveSession).not.toHaveBeenCalled();
  });

  it.each([
    [
      'a name that is taken',
      ErrorCodes.WORKTREE_ALREADY_EXISTS,
      ['feat', '\t', 'dev', ENTER],
      '-2',
      [{ name: 'feat', base: 'dev' }, { name: 'feat-2', base: 'dev' }],
    ],
    [
      'a base that does not exist',
      ErrorCodes.WORKTREE_BASE_NOT_FOUND,
      ['\t', 'dev', '\t', ENTER],
      '1',
      [{ name: undefined, base: 'dev' }, { name: undefined, base: 'dev1' }],
    ],
  ])('puts the cursor on %s so that typing corrects it', async (_what, code, keys, correction, asked) => {
    const { live, createWorktree } = await openWorktreeForm();
    createWorktree.mockRejectedValueOnce(new KimiError(code, 'git says no'));

    press(live, ...keys);
    await vi.waitFor(() => {
      expect(dialog(live)).toContain('git says no');
    });
    press(live, correction, ENTER);

    await vi.waitFor(() => {
      expect(createWorktree.mock.calls.map(([{ name, base }]) => ({ name, base }))).toEqual(asked);
    });
  });

  it('stays in the old folder and conversation when a new session cannot start in the worktree', async () => {
    const { live, project, createWorktree } = await openWorktreeForm({
      createSession: async () => Promise.reject(new Error('model is not configured')),
    });

    press(live, '\t', '\t', '\u001B[C', ENTER);
    await vi.waitFor(() => {
      expect(live.screen()).toContain('Failed to start a new session: model is not configured');
    });

    expect(createWorktree).toHaveBeenCalledOnce();
    await vi.waitFor(() => {
      expect(live.state.appState).toMatchObject({ workDir: project, projectRoot: project, sessionId: 'ses-1' });
    });
    expect(live.state.appState.worktree).toBeUndefined();
    expect(live.screen()).toContain('keep this context');
    expect(live.screen()).not.toContain('Entered worktree');
  });
});
