// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@chenglou/pretext', () => ({
  prepareWithSegments: (text: string) => ({ text }),
  measureNaturalWidth: (prepared: { text: string }) => prepared.text.length * 8,
}));

import ChatDock from '../../src/renderer/components/chat/ChatDock.vue';
import { useConfirmDialog } from '../../src/renderer/client/composables';
import { sessionAccessStore } from '../../src/renderer/client/stores';
import { appSession } from '../../src/renderer/client/testing';
import { reachableText, settle, useLiveUi } from './support/liveUi';

const idleDock = {
  dockPanel: null,
  bashTasks: [],
  subagentTasks: [],
  bashRunning: 0,
  subagentRunning: 0,
  todoDoneCount: 0,
  hasDockWork: false,
  todos: [],
};

const holder = {
  pid: 77,
  hostname: 'host-a',
  clientIdentity: 'kimi_code_cli',
  clientDisplayName: 'Kimi Code CLI',
  startedAt: 1,
};

const session = appSession({ id: 'session-1', title: 'Trip' });
let writable = false;

const ui = useLiveUi({
  sessions: [session],
  server: {
    getSession: async () => ({
      ...session,
      sessionAccess: writable ? { writable: true } : { writable: false, holder },
    }),
    takeoverSessionLock: async (_id: string, options?: { mode?: string }) => {
      if (options?.mode === 'inspect') {
        return {
          takenOver: false,
          status: 'inspected' as const,
          available: true,
          activity: 'busy' as const,
          backgroundTasks: [{ taskId: 't1' }, { taskId: 't2' }],
        };
      }
      writable = true;
      return { takenOver: true, status: 'accepted' as const };
    },
    reloadSession: async () => ({ ...session, sessionAccess: { writable: true } }),
  },
});

function composerHidden(host: HTMLElement): boolean {
  const input = host.querySelector('[role="combobox"][aria-label="Message input"]');
  if (input === null) return false;
  if ((input as HTMLElement).style.display === 'none') return true;
  return input.closest('[style*="display: none"]') !== null;
}

describe('ChatDock read-only session access', () => {
  beforeEach(() => {
    writable = false;
    sessionAccessStore().reset();
  });

  it('syncs access when opening an already-listed session, hides the composer, and takes over from the banner without a dialog', async () => {
    const { host, screen } = await ui.mount(ChatDock, idleDock);

    await ui.openSession('session-1');
    await settle();

    expect(composerHidden(host), `expected hidden composer, reachable=${reachableText(host)}`).toBe(true);
    const banner = screen.getByRole('status');
    expect(reachableText(banner)).toContain('In use by Kimi Code CLI (PID 77)');
    expect(reachableText(banner)).toContain('replying');
    expect(reachableText(banner)).toContain('2 background task(s) running');

    screen.getByRole('button', { name: /^Take over$/ }).click();
    await settle();

    expect(useConfirmDialog().isConfirmOpen.value).toBe(false);
    expect(ui.sent('takeoverSessionLock')).toEqual([
      ['session-1', { mode: 'inspect' }],
      ['session-1', { mode: 'graceful' }],
    ]);
    expect(host.querySelector('.session-access-banner')).toBeNull();
    expect(composerHidden(host)).toBe(false);
  });

  it('hides the composer and offers Take over here when another client takes the session over', async () => {
    writable = true;
    const { host, screen } = await ui.mount(ChatDock, idleDock);
    await ui.openSession('session-1');

    expect(composerHidden(host)).toBe(false);

    ui.server.onEvent(
      {
        type: 'sessionAccessChanged',
        sessionId: 'session-1',
        writable: false,
        reason: 'takeover',
        holder,
      },
      { sessionId: 'session-1' },
    );
    await settle();

    expect(composerHidden(host)).toBe(true);
    expect(reachableText(screen.getByRole('status'))).toContain('Taken over by Kimi Code CLI (PID 77)');
    expect(screen.getByRole('button', { name: /^Take over here$/ })).toBeTruthy();
  });

  it('restores the composer from the banner Reload button once the holder releases the session', async () => {
    const { host, screen } = await ui.mount(ChatDock, idleDock);
    await ui.openSession('session-1');
    await settle();

    expect(composerHidden(host)).toBe(true);

    writable = true;
    screen.getByRole('button', { name: /^Reload$/ }).click();
    await settle();

    expect(ui.sent('reloadSession')).toEqual([['session-1']]);
    expect(host.querySelector('.session-access-banner')).toBeNull();
    expect(composerHidden(host)).toBe(false);
  });
});
