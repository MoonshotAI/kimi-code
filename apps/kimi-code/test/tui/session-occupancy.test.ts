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
  const host = {
    state: { ui: { requestRender: vi.fn() } },
    track,
    showError,
    mountEditorReplacement,
    restoreEditor,
  };
  return { host, mounted, showError, track, restoreEditor };
}

function makeSession(takeOverLock: ReturnType<typeof vi.fn>): Session {
  return { id: 's1', takeOverLock } as unknown as Session;
}

describe('TUI session occupancy takeover flow', () => {
  it('shows the interrupting takeover notice and keeps Cancel first by default', async () => {
    const takeOverLock = vi.fn(async (): Promise<SessionTakeoverResult> => ({
      status: 'inspected',
      sessionId: 's1',
      available: false,
      activity: 'idle',
      backgroundTasks: [],
    }));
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
    expect(text).toContain('interrupts the other instance');
    expect(text).not.toContain('mix up the history');
    expect(text).toContain('interrupt the other instance and hand over');
    await vi.waitFor(() => expect(takeOverLock).toHaveBeenCalledWith({ mode: 'inspect' }));
    expect(takeOverLock).not.toHaveBeenCalledWith({ mode: 'graceful' });
  });

  it('takes over in one step without showing a background task confirmation picker', async () => {
    const takeOverLock = vi.fn(async (_opts?: { mode?: string }): Promise<SessionTakeoverResult> => ({
      status: 'accepted',
      sessionId: 's1',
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
    await vi.waitFor(() => expect(retry).toHaveBeenCalledTimes(1));

    expect(mounted).toHaveLength(1);
    expect(takeOverLock.mock.calls.filter(([opts]) => opts?.mode === 'graceful')).toEqual([[{ mode: 'graceful' }]]);
    expect(host.restoreEditor).toHaveBeenCalled();
    expect(restore).not.toHaveBeenCalled();
    expect(showError).not.toHaveBeenCalled();
  });

  it('shows holder activity and background tasks inline in the takeover picker and takes over in one step', async () => {
    const takeOverLock = vi.fn(async (opts?: { mode?: string }): Promise<SessionTakeoverResult> => {
      if (opts?.mode === 'inspect') {
        return {
          status: 'inspected',
          sessionId: 's1',
          available: true,
          activity: 'compacting',
          backgroundTasks: [{ taskId: 't1', toolName: 'Bash', description: 'pnpm dev' }],
        };
      }
      return { status: 'accepted', sessionId: 's1' };
    });
    const { host, mounted } = setupHost();
    const retry = vi.fn();
    showSessionOccupancyPrompt(host, {
      session: makeSession(takeOverLock),
      error: new Error('occupied'),
      retried: true,
      retry,
      restore: vi.fn(),
    });

    await vi.waitFor(() => expect(renderPicker(mounted[0]!)).toContain('pnpm dev'));
    const text = renderPicker(mounted[0]!);
    expect(text).toContain('compacting context');
    expect(text).toContain('Bash · pnpm dev');
    expect(mounted).toHaveLength(1);

    mounted[0]!.handleInput('\u001B[B');
    mounted[0]!.handleInput('\r');
    await vi.waitFor(() => expect(retry).toHaveBeenCalledTimes(1));
    expect(mounted).toHaveLength(1);
    expect(takeOverLock.mock.calls.filter(([opts]) => opts?.mode === 'graceful')).toEqual([[{ mode: 'graceful' }]]);
  });

  it('does not open a second picker if an older daemon declines with background_tasks', async () => {
    const takeOverLock = vi.fn(async (): Promise<SessionTakeoverResult> => ({
      status: 'declined',
      sessionId: 's1',
      reason: 'background_tasks',
      backgroundTasks: [{ taskId: 't1', startedAt: Date.now() }],
    }));
    const setup = setupHost();
    const restore = vi.fn();
    const retry = vi.fn();
    showSessionOccupancyPrompt(setup.host, {
      session: makeSession(takeOverLock),
      error: new Error('occupied'),
      retried: true,
      retry,
      restore,
    });
    setup.mounted[0]!.handleInput('\u001B[B');
    setup.mounted[0]!.handleInput('\r');
    await vi.waitFor(() => expect(restore).toHaveBeenCalledTimes(1));
    expect(setup.mounted).toHaveLength(1);
    expect(takeOverLock).toHaveBeenCalledTimes(2);
    expect(retry).not.toHaveBeenCalled();
    expect(setup.showError.mock.calls[0]?.[0]).toContain('background tasks');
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
