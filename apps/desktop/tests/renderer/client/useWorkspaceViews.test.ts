import { effectScope } from 'vue';
import { describe, expect, it } from 'vitest';
import type { AppWorkspace } from '../../../src/renderer/core/api';

import { useWorkspaceViews } from '../../../src/renderer/client/composables/useWorkspaceViews';
import { workspacesStore } from '../../../src/renderer/client/stores/workspaces';

function workspace(id: string, root: string): AppWorkspace {
  return { id, root, name: id, kind: 'implicit', sessionCount: 1, additionalDirs: [] };
}

describe('useWorkspaceViews', () => {
  it('shares one set of views that keeps following the store after the scope that created it is disposed', () => {
    const componentScope = effectScope();
    const { visibleWorkspace: first } = componentScope.run(() => useWorkspaceViews())!;
    componentScope.stop();
    const { visibleWorkspace: second } = useWorkspaceViews();

    expect(second).toBe(first);

    const store = workspacesStore();
    store.workspaces = [workspace('a', '/a'), workspace('b', '/b')];
    store.storedActiveWorkspaceId = 'b';
    expect(first.value?.id).toBe('b');
    store.storedActiveWorkspaceId = 'a';
    expect(first.value?.id).toBe('a');
  });
});
