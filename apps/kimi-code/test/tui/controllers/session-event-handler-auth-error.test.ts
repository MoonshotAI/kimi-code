import { BUSINESS_MEMBERSHIP_REVOKED_MESSAGE } from '@moonshot-ai/kimi-code-sdk';
import { describe, expect, it, mock } from 'bun:test';

import { SessionEventHandler } from '#/tui/controllers/session-event-handler';
import { getBuiltInPalette } from '#/tui/theme';
import type { ManagedWorkspaceSummary } from '#/tui/types';
import { TurnTimeline } from '#/tui/utils/turn-timeline';

const DEFAULT_MANAGED_WORKSPACE: ManagedWorkspaceSummary = {
  hasBusinessWorkspace: true,
  workspaceName: 'Acme Corp',
  statusWorkspaceLine: 'Alice · Acme Corp',
  planLabel: 'Premium',
};

function makeHost(managedWorkspace: ManagedWorkspaceSummary | null = DEFAULT_MANAGED_WORKSPACE) {
  const setAuthRequired = mock();
  const host = {
    state: {
      appState: {
        sessionId: 's1',
        streamingPhase: 'idle',
        isCompacting: false,
        model: 'kimi-model',
        permissionMode: 'auto',
        stepRetry: null,
        managedWorkspace,
      },
      queuedMessages: [],
      queuedMessageDispatchPending: false,
      theme: { palette: getBuiltInPalette('dark') },
      toolOutputExpanded: false,
      transcriptContainer: { addChild: mock() },
      ui: { requestRender: mock() },
    },
    session: { id: 's1' },
    aborted: false,
    sessionEventUnsubscribe: undefined,
    programStatus: {
      setAuthRequired,
      failRequest: mock(),
    },
    streamingUI: {
      timeline: new TurnTimeline(),
      setTurnId: mock(),
      setStep: mock(),
      flushNow: mock(),
      resetToolUi: mock(),
      clearNotifyPanel: mock(),
      markNotifyPanelEnded: mock(),
      finalizeTurn: mock(),
      finalizeLiveTextBuffers: mock(),
      completeToolResult: mock(),
    },
    requireSession: mock(),
    setAppState: mock((patch: Record<string, unknown>) =>
      Object.assign(host.state.appState, patch),
    ),
    patchLivePane: mock(),
    resetLivePane: mock(),
    showError: mock(),
    showStatus: mock(),
    showNotice: mock(),
    track: mock(),
    recordSessionActivity: mock(),
    noteCompactionFinished: mock(),
    mountEditorReplacement: mock(),
    restoreEditor: mock(),
    restoreInputText: mock(),
    appendTranscriptEntry: mock(),
    sendNormalUserInput: mock(),
    sendQueuedMessage: mock(),
    shiftQueuedMessage: mock(),
    btwPanelController: { routeEvent: mock(() => false) },
    tasksBrowserController: {},
    surveyController: {
      notifyToolCallStarted: mock(),
      notifyToolCallEnded: mock(),
      notifySubagentSpawned: mock(),
    },
  };
  return { host: host as any, setAuthRequired };
}

describe('SessionEventHandler business membership revoked errors', () => {
  it.each(['REASON_BUSINESS_MEMBER_REMOVED', 'REASON_BUSINESS_MEMBER_DISABLED'])(
    'clears managed workspace badge, requires re-login, and shows named workspace message on %s',
    (providerErrorCode) => {
      const { host, setAuthRequired } = makeHost();
      const handler = new SessionEventHandler(host);

      handler.handleEvent(
        {
          type: 'error',
          sessionId: 's1',
          agentId: 'main',
          code: 'provider.auth',
          message: 'Upstream 401 unauthorized',
          details: { providerErrorCode },
        } as any,
        mock(),
      );

      expect(host.state.appState.managedWorkspace).toBeNull();
      expect(setAuthRequired).toHaveBeenCalledWith(true);
      expect(host.showError).toHaveBeenCalledTimes(1);
      expect(host.showError).toHaveBeenCalledWith(
        'You have been removed from Acme Corp. Run /login to sign in to another workspace, or contact your workspace administrator.',
      );
      expect(host.showStatus).not.toHaveBeenCalled();
    },
  );

  it('formats sentinel revocation message with the active workspace name', () => {
    const { host } = makeHost();
    const handler = new SessionEventHandler(host);

    handler.handleEvent(
      {
        type: 'error',
        sessionId: 's1',
        agentId: 'main',
        code: 'provider.auth',
        message: BUSINESS_MEMBERSHIP_REVOKED_MESSAGE,
      } as any,
      mock(),
    );

    expect(host.state.appState.managedWorkspace).toBeNull();
    expect(host.showError).toHaveBeenCalledWith(
      'You have been removed from Acme Corp. Run /login to sign in to another workspace, or contact your workspace administrator.',
    );
  });

  it('falls back to "your business workspace" when managedWorkspace has no workspaceName', () => {
    const { host } = makeHost({
      hasBusinessWorkspace: true,
      statusWorkspaceLine: 'Alice · Personal workspace',
      planLabel: 'Premium',
    });
    const handler = new SessionEventHandler(host);

    handler.handleEvent(
      {
        type: 'error',
        sessionId: 's1',
        agentId: 'main',
        code: 'provider.auth',
        message: 'Upstream 401 unauthorized',
        details: { providerErrorCode: 'REASON_BUSINESS_MEMBER_REMOVED' },
      } as any,
      mock(),
    );

    expect(host.showError).toHaveBeenCalledWith(
      'You have been removed from your business workspace. Run /login to sign in to another workspace, or contact your workspace administrator.',
    );
  });

  it('delegates session revocation through authFlow.handleBusinessMembershipRevoked and captures workspaceName before clearing', () => {
    const { host } = makeHost();
    const handleBusinessMembershipRevoked = mock(() => {
      host.state.appState.managedWorkspace = null;
    });
    host.authFlow = { handleBusinessMembershipRevoked };
    const handler = new SessionEventHandler(host);

    handler.handleEvent(
      {
        type: 'error',
        sessionId: 's1',
        agentId: 'main',
        code: 'provider.auth_error',
        message: 'Upstream 401 unauthorized',
        details: { providerErrorCode: 'REASON_BUSINESS_MEMBER_REMOVED' },
      } as any,
      mock(),
    );

    expect(handleBusinessMembershipRevoked).toHaveBeenCalledTimes(1);
    expect(host.state.appState.managedWorkspace).toBeNull();
    expect(host.showError).toHaveBeenCalledWith(
      'You have been removed from Acme Corp. Run /login to sign in to another workspace, or contact your workspace administrator.',
    );
  });

  it('uses authFlow.lastBusinessWorkspaceName() when appState.managedWorkspace was already cleared', () => {
    const { host } = makeHost(null);
    const handleBusinessMembershipRevoked = mock();
    host.authFlow = {
      handleBusinessMembershipRevoked,
      lastBusinessWorkspaceName: () => 'Acme Corp',
    };
    const handler = new SessionEventHandler(host);

    handler.handleEvent(
      {
        type: 'error',
        sessionId: 's1',
        agentId: 'main',
        code: 'provider.auth',
        message: 'Upstream 401 unauthorized',
        details: { providerErrorCode: 'REASON_BUSINESS_MEMBER_DISABLED' },
      } as any,
      mock(),
    );

    expect(handleBusinessMembershipRevoked).toHaveBeenCalledTimes(1);
    expect(host.showError).toHaveBeenCalledWith(
      'You have been removed from Acme Corp. Run /login to sign in to another workspace, or contact your workspace administrator.',
    );
  });
});
