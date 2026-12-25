// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

import { registerWorktreeSettingsOpener } from '../../src/renderer/client/composables';
import { worktreeSetup } from '../../src/renderer/client/testing';
import type { AppSessionWorktree } from '../../src/renderer/core/api';
import ChatDock from '../../src/renderer/components/chat/ChatDock.vue';
import { settle, useLiveUi, type MountedUi } from './support/liveUi';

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

const ui = useLiveUi({ sessions: [{ id: 'decision' }, { id: 'invalid' }] });

async function openDock(sessionId: string, worktree: AppSessionWorktree): Promise<MountedUi> {
  await ui.changeSession(sessionId, { worktree });
  await ui.openSession(sessionId);
  return ui.mount(ChatDock, idleDock);
}

async function press({ screen }: MountedUi, name: string): Promise<void> {
  screen.getByRole('button', { name }).click();
  await settle();
}

const card = ({ screen }: MountedUi, title: string): HTMLElement => {
  const found = screen.getByRole('group', { name: title });
  expect(found.textContent, 'the title is written on the card').toContain(title);
  return found;
};
const composerShown = ({ screen }: MountedUi): boolean => screen.queryByRole('combobox', { name: 'Message input' }) !== null;

describe('desktop ChatDock worktree cards', () => {
  it('replaces the composer with a decision card and maps its buttons to worktree actions', async () => {
    const dock = await openDock('decision', { setup: worktreeSetup({ status: 'failed', failure: { kind: 'fetch_failed' } }) });

    expect(card(dock, 'Remote fetch failed')).toBeTruthy();
    expect(composerShown(dock)).toBe(false);

    await press(dock, 'Retry');
    expect(ui.sent('sessionWorktreeAction').at(-1)).toEqual(['decision', 'retry', undefined]);
    await press(dock, 'Create from local main');
    expect(ui.sent('sessionWorktreeAction').at(-1)).toEqual(['decision', 'retry', { useRemote: false }]);

    await ui.changeSession('decision', {
      worktree: { setup: worktreeSetup({ status: 'failed', failure: { kind: 'conflict', remoteRef: 'origin/main', conflictFiles: ['a.ts'] } }) },
    });
    expect(card(dock, 'Local changes conflict with the remote')).toBeTruthy();
    await press(dock, 'Create from Remote');
    expect(ui.sent('sessionWorktreeAction').at(-1)).toEqual(['decision', 'retry', { useRemote: true, includeLocalChanges: false }]);

    let settingsOpened = 0;
    registerWorktreeSettingsOpener(() => { settingsOpened += 1; });
    await ui.changeSession('decision', { worktree: { setup: worktreeSetup({ status: 'failed', failure: { kind: 'disk_full' } }) } });
    await press(dock, 'Manage');
    expect(settingsOpened).toBe(1);
    await press(dock, 'Use Local Mode');
    expect(ui.sent('sessionWorktreeAction').at(-1)).toEqual(['decision', 'useLocal', undefined]);

    await ui.changeSession('decision', { worktree: { setup: worktreeSetup({ status: 'local' }) } });
    expect(dock.screen.queryByRole('group')).toBeNull();
    expect(composerShown(dock)).toBe(true);
  });

  it('replaces the composer with the invalid card and recreates inside it', async () => {
    const dock = await openDock('invalid', { path: '/w', branch: 'kimi/1', missing: true, setup: worktreeSetup() });

    expect(card(dock, 'Worktree no longer exists')).toBeTruthy();
    expect(composerShown(dock)).toBe(false);
    await press(dock, 'Recreate Worktree');
    expect(ui.sent('sessionWorktreeAction').at(-1)).toEqual(['invalid', 'recreate', undefined]);

    await ui.changeSession('invalid', {
      worktree: {
        branch: 'kimi/1',
        missing: true,
        setup: worktreeSetup({ purpose: 'recreate', status: 'running', steps: [{ kind: 'create', state: 'running', command: 'git worktree add /w kimi/1' }] }),
      },
    });
    const recreating = card(dock, 'Recreating Worktree from kimi/1');
    expect(recreating.textContent).toContain('git worktree add /w kimi/1');
    expect(composerShown(dock)).toBe(false);
    await press(dock, 'Stop');
    expect(ui.sent('sessionWorktreeAction').at(-1)).toEqual(['invalid', 'cancel', undefined]);

    await ui.changeSession('invalid', {
      worktree: { branch: 'kimi/1', missing: true, setup: worktreeSetup({ purpose: 'recreate', status: 'stopped', stoppedStep: 'create' }) },
    });
    expect(card(dock, 'Worktree recreation stopped')).toBeTruthy();
    await press(dock, 'Retry');
    expect(ui.sent('sessionWorktreeAction').at(-1)).toEqual(['invalid', 'retry', undefined]);

    await ui.changeSession('invalid', { worktree: { path: '/w', branch: 'kimi/1', setup: worktreeSetup({ purpose: 'recreate' }) } });
    expect(dock.screen.queryByRole('group')).toBeNull();
    expect(composerShown(dock)).toBe(true);
  });
});
