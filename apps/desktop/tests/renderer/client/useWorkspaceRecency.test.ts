import { afterEach, describe, expect, it } from 'vitest';
import { nextTick } from 'vue';

import { useWorkspaceRecency } from '../../../src/renderer/client/composables/useWorkspaceRecency';
import { hostsStore } from '../../../src/renderer/client/stores/hosts';
import { sessionShellStore } from '../../../src/renderer/client/stores/sessionShell';
import { workspacesStore } from '../../../src/renderer/client/stores/workspaces';
import { appWorkspace } from '../../../src/renderer/client/testing/worktreeFixtures';

let stop: (() => void) | undefined;

afterEach(() => {
  stop?.();
  stop = undefined;
  workspacesStore().workspaces = [];
  workspacesStore().reorderWorkspaces([]);
  sessionShellStore().loading = false;
});

describe('useWorkspaceRecency', () => {
  it('drops removed workspaces from the saved order once every host is listed and loading has finished', async () => {
    hostsStore().applySnapshot([]);
    sessionShellStore().loading = true;
    workspacesStore().reorderWorkspaces(['b', 'gone', 'a']);
    workspacesStore().workspaces = [appWorkspace('a'), appWorkspace('b')];
    const { observeWorkspaceOrder } = useWorkspaceRecency();
    stop = observeWorkspaceOrder();
    await nextTick();
    expect(workspacesStore().workspaceOrder).toEqual(['b', 'gone', 'a']);

    sessionShellStore().loading = false;
    await nextTick();

    expect(workspacesStore().workspaceOrder).toEqual(['b', 'a']);
  });
});
