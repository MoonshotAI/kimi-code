import { afterEach, describe, expect, it } from 'vitest';

import { useDocumentBaseTitle } from '../../../src/renderer/client/composables/useDocumentBaseTitle';
import { configStore } from '../../../src/renderer/client/stores/config';
import { sessionListStore } from '../../../src/renderer/client/stores/sessionList';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { showOnlyWorkspace } from '../../../src/renderer/client/testing/workspaceViews';
import { appSession } from '../../../src/renderer/client/testing/worktreeFixtures';

afterEach(() => {
  sessionsStore().setSessions([]);
  sessionsStore().setActiveSessionId(undefined);
  sessionListStore().resetSessionList();
  showOnlyWorkspace(null);
  configStore().webTitle = '';
});

describe('useDocumentBaseTitle', () => {
  it('names the tab after the project and the open session, including an archived one', () => {
    showOnlyWorkspace('ws', { name: 'Project' });
    sessionListStore().doneSessions = [appSession({ id: 'old', title: 'Archived chat', archived: true })];
    const { documentBaseTitle } = useDocumentBaseTitle();

    expect(documentBaseTitle.value).toBe('Project');

    sessionsStore().setActiveSessionId('old');

    expect(useDocumentBaseTitle().documentBaseTitle.value).toBe('Project · Archived chat');
  });

  it('lets the configured web title replace the project name', () => {
    showOnlyWorkspace('ws', { name: 'Project' });
    configStore().webTitle = 'Team Kimi';
    const { documentBaseTitle } = useDocumentBaseTitle();

    expect(documentBaseTitle.value).toBe('Team Kimi');
  });
});
