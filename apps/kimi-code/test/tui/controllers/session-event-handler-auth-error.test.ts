import { BUSINESS_MEMBERSHIP_REVOKED_MESSAGE } from '@moonshot-ai/kimi-code-sdk/lite';
import { describe, expect, it, vi } from 'vitest';

import { SessionEventHandler } from '#/tui/controllers/session-event-handler';
import { getBuiltInPalette } from '#/tui/theme';
import type { ManagedWorkspaceSummary } from '#/tui/types';
import { TurnTimeline } from '#/tui/utils/turn-timeline';

function makeHost(
  managedWorkspace: ManagedWorkspaceSummary | null = {
    hasBusinessWorkspace: true,
    workspaceName: 'Acme Corp',
    statusWorkspaceLine: 'Alice · Acme Corp',
    planLabel: 'Premium',
  },
) {
  const setAuthRequired = vi.fn();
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
      transcriptContainer: { addChild: vi.fn() },
      ui: { requestRender: vi.fn() },
    },
    session: { id: 's1' },
    aborted: false,
    sessionEventUnsubscribe: undefined,
    programStatus: {
      setAuthRequired,
      failRequest: vi.fn(),
    },
    streamingUI: {
      timeline: new TurnTimeline(),
      setTurnId: vi.fn(),
      setStep: vi.fn(),
      flushNow: vi.fn(),
      resetToolUi: vi.fn(),
      clearNotifyPanel: vi.fn(),
      markNotifyPanelEnded: vi.fn(),
      finalizeTurn: vi.fn(),
      finalizeLiveTextBuffers: vi.fn(),
      completeToolResult: vi.fn(),
    },
    requireSession: vi.fn(),
    setAppState: vi.fn((patch: Record<string, unknown>) =>
      Object.assign(host.state.appState, patch),
    ),
    patchLivePane: vi.fn(),
    resetLivePane: vi.fn(),
    showError: vi.fn(),
    showStatus: vi.fn(),
    showNotice: vi.fn(),
    track: vi.fn(),
    recordSessionActivity: vi.fn(),
    noteCompactionFinished: vi.fn(),
    mountEditorReplacement: vi.fn(),
    restoreEditor: vi.fn(),
    restoreInputText: vi.fn(),
    appendTranscriptEntry: vi.fn(),
    sendNormalUserInput: vi.fn(),
    sendQueuedMessage: vi.fn(),
    shiftQueuedMessage: vi.fn(),
    btwPanelController: { routeEvent: vi.fn(() => false) },
    tasksBrowserController: {},
    surveyController: {
      notifyToolCallStarted: vi.fn(),
      notifyToolCallEnded: vi.fn(),
      notifySubagentSpawned: vi.fn(),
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
        vi.fn(),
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
      vi.fn(),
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
      vi.fn(),
    );

    expect(host.showError).toHaveBeenCalledWith(
      'You have been removed from your business workspace. Run /login to sign in to another workspace, or contact your workspace administrator.',
    );
  });

  it('delegates session revocation through authFlow.handleBusinessMembershipRevoked and captures workspaceName before clearing', () => {
    const { host } = makeHost();
    const handleBusinessMembershipRevoked = vi.fn(() => {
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
      vi.fn(),
    );

    expect(handleBusinessMembershipRevoked).toHaveBeenCalledTimes(1);
    expect(host.state.appState.managedWorkspace).toBeNull();
    expect(host.showError).toHaveBeenCalledWith(
      'You have been removed from Acme Corp. Run /login to sign in to another workspace, or contact your workspace administrator.',
    );
  });

  it('uses authFlow.lastBusinessWorkspaceName() when appState.managedWorkspace was already cleared', () => {
    const { host } = makeHost(null);
    const handleBusinessMembershipRevoked = vi.fn();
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
      vi.fn(),
    );

    expect(handleBusinessMembershipRevoked).toHaveBeenCalledTimes(1);
    expect(host.showError).toHaveBeenCalledWith(
      'You have been removed from Acme Corp. Run /login to sign in to another workspace, or contact your workspace administrator.',
    );
  });
});

describe('SessionEventHandler rejected login errors', () => {
  const rejected = {
    type: 'error',
    sessionId: 's1',
    agentId: 'main',
    code: 'provider.auth_error',
    message: 'Stored token for "kimi-code" was rejected; re-login required.',
    details: { statusCode: 401 },
  };

  function makeModelHost(provider: string) {
    const made = makeHost(null);
    made.host.state.appState.availableModels = {
      'kimi-model': { provider, model: 'kimi-for-coding', maxContextSize: 262_144 },
    };
    return made;
  }

  it('asks the user to sign in again when the Kimi login is no longer accepted', () => {
    const { host, setAuthRequired } = makeModelHost('managed:kimi-code');

    new SessionEventHandler(host).handleEvent(rejected as any, vi.fn());

    expect(setAuthRequired).toHaveBeenCalledWith(true);
    expect(host.showError).toHaveBeenCalledTimes(1);
    expect(host.showError).toHaveBeenCalledWith('OAuth login expired. Send /login to login.');
    expect(host.showStatus).not.toHaveBeenCalled();
  });

  it.each([
    ['another provider rejects its key', 'custom-openai', 401],
    ['the Kimi service forbids the request', 'managed:kimi-code', 403],
  ])('keeps the original error when %s', (_case, provider, statusCode) => {
    const { host, setAuthRequired } = makeModelHost(provider);

    new SessionEventHandler(host).handleEvent(
      { ...rejected, message: 'Upstream refused', details: { statusCode } } as any,
      vi.fn(),
    );

    expect(setAuthRequired).not.toHaveBeenCalled();
    expect(host.showError).toHaveBeenCalledWith('[provider.auth_error] Upstream refused');
  });
});
