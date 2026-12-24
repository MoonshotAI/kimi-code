import type { Session, SessionTakeoverResult } from '@moonshot-ai/kimi-code-sdk';
import { describe, expect, it, vi } from 'vitest';

import { showSessionOccupancyPrompt } from '../../src/tui/controllers/session-occupancy';
import type { ChoicePickerComponent } from '../../src/tui/components/dialogs/choice-picker';

function stripSgr(text: string): string {
  return text.replaceAll(/\u001b\[[0-9;]*[A-Za-z]/g, '');
}

function renderPicker(picker: ChoicePickerComponent): string {
  return stripSgr(picker.render(100).join('\n')).replaceAll(/\s+/g, ' ');
}

function setupHost() {
  const mounted: ChoicePickerComponent[] = [];
  const showError = vi.fn();
  const track = vi.fn();
  const restoreEditor = vi.fn();
  const mountEditorReplacement = vi.fn((component: unknown) => {
    mounted.push(component as ChoicePickerComponent);
  });
  const host = { track, showError, mountEditorReplacement, restoreEditor };
  return { host, mounted, showError, track, restoreEditor };
}

function makeSession(takeOverLock: ReturnType<typeof vi.fn>): Session {
  return { id: 's1', takeOverLock } as unknown as Session;
}

describe('TUI session occupancy takeover flow', () => {
  it('shows the new non-forcing takeover notice and keeps Cancel first by default', () => {
    const takeOverLock = vi.fn();
    const { host, mounted } = setupHost();
    showSessionOccupancyPrompt(host, {
      session: makeSession(takeOverLock),
      error: new Error('occupied'),
      retried: true,
      retry: vi.fn(),
      restore: vi.fn(),
    });
    const text = renderPicker(mounted[0]!);
    expect(text).toContain('Session still in use');
    expect(text).toContain('will save and release the session');
    expect(text).not.toContain('mix up the history');
    expect(text).toContain('ask the other instance to hand over');
    expect(takeOverLock).not.toHaveBeenCalled();
  });

  it('shows background task list picker defaulting to Cancel, and Enter on default cancels without a second call', async () => {
    const tasks = [
      { taskId: 't1', toolName: 'Bash', description: 'pnpm test', startedAt: Date.now() - 65_000 },
      { taskId: 't2', toolName: 'Bash', description: 'next dev', startedAt: Date.now() - 10_000 },
    ];
    const takeOverLock = vi.fn(async (): Promise<SessionTakeoverResult> => ({
      status: 'declined',
      sessionId: 's1',
      reason: 'background_tasks',
      backgroundTasks: tasks,
    }));
    const { host, mounted, showError } = setupHost();
    const retry = vi.fn();
    const restore = vi.fn();
    showSessionOccupancyPrompt(host, {
      session: makeSession(takeOverLock),
      error: new Error('occupied'),
      retried: true,
      retry,
      restore,
    });
    mounted[0]!.handleInput('\u001B[B');
    mounted[0]!.handleInput('\r');
    await vi.waitFor(() => expect(mounted.length).toBe(2));

    const bgText = renderPicker(mounted[1]!);
    expect(bgText).toContain('Background tasks running (2)');
    expect(bgText).toContain('Bash: pnpm test');
    expect(bgText).toContain('End background tasks & take over');

    mounted[1]!.handleInput('\r');
    expect(restore).toHaveBeenCalledTimes(1);
    expect(takeOverLock).toHaveBeenCalledTimes(1);
    expect(retry).not.toHaveBeenCalled();
    expect(showError).not.toHaveBeenCalled();
  });

  it('kill_background accepted retries once; if declined again does not loop and shows error with restored draft', async () => {
    const takeOverLock = vi
      .fn()
      .mockResolvedValueOnce({
        status: 'declined',
        sessionId: 's1',
        reason: 'background_tasks',
        backgroundTasks: [{ taskId: 't1', toolName: 'Bash', description: 'watch', startedAt: Date.now() }],
      })
      .mockResolvedValueOnce({ status: 'accepted', sessionId: 's1' });
    const { host, mounted } = setupHost();
    const retry = vi.fn();
    const restore = vi.fn();
    showSessionOccupancyPrompt(host, {
      session: makeSession(takeOverLock),
      error: new Error('occupied'),
      retried: true,
      retry,
      restore,
    });
    mounted[0]!.handleInput('\u001B[B');
    mounted[0]!.handleInput('\r');
    await vi.waitFor(() => expect(mounted.length).toBe(2));
    mounted[1]!.handleInput('\u001B[B');
    mounted[1]!.handleInput('\r');
    await vi.waitFor(() => expect(retry).toHaveBeenCalledTimes(1));
    expect(takeOverLock).toHaveBeenNthCalledWith(1, { mode: 'graceful' });
    expect(takeOverLock).toHaveBeenNthCalledWith(2, { mode: 'kill_background' });
    expect(host.restoreEditor).toHaveBeenCalled();

    const takeOverLock2 = vi
      .fn()
      .mockResolvedValueOnce({
        status: 'declined',
        sessionId: 's1',
        reason: 'background_tasks',
        backgroundTasks: [{ taskId: 't1', startedAt: Date.now() }],
      })
      .mockResolvedValueOnce({ status: 'declined', sessionId: 's1', reason: 'busy' });
    const setup2 = setupHost();
    const restore2 = vi.fn();
    const retry2 = vi.fn();
    showSessionOccupancyPrompt(setup2.host, {
      session: makeSession(takeOverLock2),
      error: new Error('occupied'),
      retried: true,
      retry: retry2,
      restore: restore2,
    });
    setup2.mounted[0]!.handleInput('\u001B[B');
    setup2.mounted[0]!.handleInput('\r');
    await vi.waitFor(() => expect(setup2.mounted.length).toBe(2));
    setup2.mounted[1]!.handleInput('\u001B[B');
    setup2.mounted[1]!.handleInput('\r');
    await vi.waitFor(() => expect(restore2).toHaveBeenCalled());
    expect(takeOverLock2).toHaveBeenCalledTimes(2);
    expect(retry2).not.toHaveBeenCalled();
    expect(setup2.showError.mock.calls[0]?.[0]).toContain('running a turn');
  });

  it.each([
    ['busy', 'running a turn'],
    ['compacting', 'compacting context'],
    ['awaiting_interaction', 'waiting for approval or an answer'],
    ['flush_failed', 'couldn\'t save the session to disk'],
    ['quiescence_timeout', 'couldn\'t stop its current work'],
  ] as const)('shows specific English error and restores draft on declined(%s)', async (reason, expectedPart) => {
    const takeOverLock = vi.fn(async (): Promise<SessionTakeoverResult> => ({
      status: 'declined',
      sessionId: 's1',
      reason,
    }));
    const { host, mounted, showError } = setupHost();
    const restore = vi.fn();
    const retry = vi.fn();
    showSessionOccupancyPrompt(host, {
      session: makeSession(takeOverLock),
      error: new Error('occupied'),
      retried: true,
      retry,
      restore,
    });
    mounted[0]!.handleInput('\u001B[B');
    mounted[0]!.handleInput('\r');
    await vi.waitFor(() => expect(restore).toHaveBeenCalledTimes(1));
    expect(showError).toHaveBeenCalledTimes(1);
    expect(showError.mock.calls[0]?.[0]).toContain(expectedPart);
    expect(retry).not.toHaveBeenCalled();
  });

  it('handles timeout and cancelled results', async () => {
    const takeOverTimeout = vi.fn(async (): Promise<SessionTakeoverResult> => ({
      status: 'timeout',
      sessionId: 's1',
    }));
    const t = setupHost();
    const restoreT = vi.fn();
    showSessionOccupancyPrompt(t.host, {
      session: makeSession(takeOverTimeout),
      error: new Error('occupied'),
      retried: true,
      retry: vi.fn(),
      restore: restoreT,
    });
    t.mounted[0]!.handleInput('\u001B[B');
    t.mounted[0]!.handleInput('\r');
    await vi.waitFor(() => expect(restoreT).toHaveBeenCalled());
    expect(t.showError.mock.calls[0]?.[0]).toContain("didn't respond");

    const takeOverCancel = vi.fn(async (): Promise<SessionTakeoverResult> => ({
      status: 'cancelled',
      sessionId: 's1',
    }));
    const c = setupHost();
    const restoreC = vi.fn();
    showSessionOccupancyPrompt(c.host, {
      session: makeSession(takeOverCancel),
      error: new Error('occupied'),
      retried: true,
      retry: vi.fn(),
      restore: restoreC,
    });
    c.mounted[0]!.handleInput('\u001B[B');
    c.mounted[0]!.handleInput('\r');
    await vi.waitFor(() => expect(restoreC).toHaveBeenCalled());
    expect(c.showError).not.toHaveBeenCalled();
  });
});
