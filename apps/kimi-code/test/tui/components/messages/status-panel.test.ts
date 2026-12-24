import { BUSINESS_MEMBERSHIP_REVOKED_MESSAGE } from '@moonshot-ai/kimi-code-sdk/lite';
import { describe, expect, it, vi } from 'vitest';

import type { SlashCommandHost } from '#/tui/commands/dispatch';
import { showStatusReport } from '#/tui/commands/info';
import { statusReportParts } from '#/tui/components/messages/status-panel';
import { styledPanelLine } from '#/tui/components/messages/usage-panel';
import { AuthFlowController, type AuthFlowHost } from '#/tui/controllers/auth-flow';

function strip(text: string): string {
  return text.replaceAll(/\u001B\[[0-9;]*m/g, '');
}

describe('status panel report lines', () => {
  it('formats runtime status, context, and managed usage without account or AGENTS.md rows', () => {
    const lines = statusReportParts({
      version: '1.2.3',
      model: 'k2',
      workDir: '/tmp/project',
      sessionId: 'ses-1',
      sessionTitle: 'Implement status',
      thinkingEffort: 'on',
      permissionMode: 'manual',
      planMode: false,
      towerMode: false,
      towerAvailable: true,
      contextUsage: 0.25,
      contextTokens: 2500,
      maxContextTokens: 10000,
      availableModels: {
        k2: {
          provider: 'managed:kimi-code',
          model: 'kimi-k2',
          maxContextSize: 10000,
          displayName: 'Kimi K2',
        },
      },
      status: {
        model: 'k2',
        thinkingEffort: 'high',
        permission: 'auto',
        planMode: true,
        contextTokens: 3000,
        maxContextTokens: 12000,
        contextUsage: 0.25,
      },
      managedUsage: {
        rows: [
          {
            name: '5h limit',
            usedRatio: 0.08,
            resetAt: new Date(Date.now() + 3600_000).toISOString(),
          },
        ],
      },
    }).map(styledPanelLine).map(strip);

    const output = lines.join('\n');
    expect(output).toContain('>_ Kimi Code (v1.2.3)');
    expect(output).toContain('Model        Kimi K2 (thinking high)');
    expect(output).toContain('Directory    /tmp/project');
    expect(output).toContain('Permissions  Never Ask');
    expect(output).toContain('Plan mode    on');
    expect(output).toContain('Session      ses-1');
    expect(output).toContain('Title        Implement status');
    expect(output).toContain('Context window');
    expect(output).toContain('25%');
    expect(output).toContain('(2.9k / 11.7k)');
    expect(output).toContain('Plan usage');
    expect(output).toContain('5h limit');
    expect(output).toContain('8% used');
    expect(output).not.toContain('Account');
    expect(output).not.toContain('AGENTS.md');
    expect(output).not.toContain('Environment');
  });

  it('prefers the fetched status tower mode over the cached value', () => {
    const lines = statusReportParts({
      version: '1.2.3',
      model: 'k2',
      workDir: '/tmp/project',
      sessionId: 'ses-1',
      sessionTitle: null,
      thinkingEffort: 'off',
      permissionMode: 'manual',
      planMode: false,
      towerMode: false,
      towerAvailable: true,
      contextUsage: 0,
      contextTokens: 0,
      maxContextTokens: 0,
      availableModels: {},
      status: {
        model: 'k2',
        thinkingEffort: 'off',
        permission: 'manual',
        planMode: false,
        towerMode: true,
        contextTokens: 0,
        maxContextTokens: 0,
        contextUsage: 0,
      },
    }).map(styledPanelLine).map(strip);

    expect(lines.join('\n')).toContain('Tower mode   on');
  });

  it('renders Handover row off by default and with phase and deadline when active', () => {
    const base = {
      version: '1.2.3',
      model: 'k2',
      workDir: '/tmp/project',
      sessionId: 'ses-1',
      sessionTitle: null,
      thinkingEffort: 'off' as const,
      permissionMode: 'manual' as const,
      planMode: false,
      towerMode: true,
      towerAvailable: true,
      contextUsage: 0,
      contextTokens: 0,
      maxContextTokens: 10000,
      availableModels: {},
    };
    const renderLines = (options: Parameters<typeof statusReportParts>[0]): string =>
      statusReportParts(options).map(styledPanelLine).map(strip).join('\n');
    const off = renderLines(base);
    expect(off).toContain('Handover     off');

    const running = renderLines({
      ...base,
      status: {
        thinkingEffort: 'off',
        permission: 'auto',
        planMode: false,
        contextTokens: 0,
        maxContextTokens: 10000,
        contextUsage: 0,
        towerMode: true,
        towerHandover: { deadlineAt: '2031-01-01T08:00:00.000Z', phase: 'running', remainingMinutes: 75 },
      },
    });
    expect(running).toContain(
      'Handover     on (running, ~75m left, deadline 2031-01-01T08:00:00.000Z; any message exits)',
    );

    const closing = renderLines({
      ...base,
      status: {
        thinkingEffort: 'off',
        permission: 'auto',
        planMode: false,
        contextTokens: 0,
        maxContextTokens: 10000,
        contextUsage: 0,
        towerHandover: { deadlineAt: '2031-01-01T08:00:00.000Z', phase: 'closing', remainingMinutes: 0 },
      },
    });
    expect(closing).toContain(
      'Handover     closing (winding down, deadline 2031-01-01T08:00:00.000Z; any message exits)',
    );

    const unavailable = renderLines({ ...base, towerAvailable: false });
    expect(unavailable).not.toContain('Handover');
  });

  it('omits the tower mode row when the experiment is unavailable', () => {
    const lines = statusReportParts({
      version: '1.2.3',
      model: 'k2',
      workDir: '/tmp/project',
      sessionId: 'ses-1',
      sessionTitle: null,
      thinkingEffort: 'off',
      permissionMode: 'manual',
      planMode: false,
      towerMode: false,
      towerAvailable: false,
      contextUsage: 0,
      contextTokens: 0,
      maxContextTokens: 0,
      availableModels: {},
    }).map(styledPanelLine).map(strip);

    expect(lines.join('\n')).not.toContain('Tower mode');
  });

  it('formats extra usage section in status report', () => {
    const lines = statusReportParts({
      version: '1.2.3',
      model: 'k2',
      workDir: '/tmp/project',
      sessionId: 'ses-1',
      sessionTitle: null,
      thinkingEffort: 'off',
      permissionMode: 'manual',
      planMode: false,
      towerMode: false,
      towerAvailable: true,
      contextUsage: 0,
      contextTokens: 0,
      maxContextTokens: 0,
      availableModels: {},
      managedUsage: {
        rows: [],
        extraUsage: {
          balanceCents: 15000,
          totalCents: 20000,
          monthlyChargeLimitEnabled: true,
          monthlyChargeLimitCents: 20000,
          monthlyUsedCents: 5000,
          currency: 'USD',
        },
      },
    }).map(styledPanelLine).map(strip);

    const output = lines.join('\n');
    expect(output).toContain('Extra Usage');
    expect(output).toContain('Balance');
    expect(output).toContain('150.00');
    expect(output).toContain('Used this month');
    expect(output).toContain('50.00');
    expect(output).toContain('Monthly limit');
    expect(output).toContain('200.00');
  });

  it('falls back to app state and shows status load errors as warnings', () => {
    const lines = statusReportParts({
      version: '1.2.3',
      model: '',
      workDir: '/tmp/project',
      sessionId: '',
      sessionTitle: null,
      thinkingEffort: 'off',
      permissionMode: 'manual',
      planMode: false,
      towerMode: false,
      towerAvailable: true,
      contextUsage: 0,
      contextTokens: 0,
      maxContextTokens: 0,
      availableModels: {},
      statusError: 'No active session',
    }).map(styledPanelLine).map(strip);

    const output = lines.join('\n');
    expect(output).toContain('Model        not set');
    expect(output).toContain('Session      none');
    expect(output).toContain('Warning      No active session');
    expect(output).toContain('No context window data available.');
  });

  it('renders Workspace and Plan rows only when the account owns a business workspace', () => {
    const enterpriseOutput = statusReportParts({
      version: '1.2.3',
      model: 'k2',
      workDir: '/tmp/project',
      sessionId: 'ses-1',
      sessionTitle: null,
      thinkingEffort: 'max',
      permissionMode: 'manual',
      planMode: false,
      towerMode: false,
      towerAvailable: false,
      contextUsage: 0,
      contextTokens: 0,
      maxContextTokens: 0,
      availableModels: {
        k2: {
          provider: 'managed:kimi-code',
          model: 'kimi-k2',
          maxContextSize: 10000,
          displayName: 'Kimi K2',
        },
      },
      managedWorkspace: {
        hasBusinessWorkspace: true,
        statusWorkspaceLine: 'Alice · Acme Corp',
        planLabel: 'Premium',
      },
    }).map(styledPanelLine)
      .map(strip)
      .join('\n');

    expect(enterpriseOutput).toContain('Workspace    Alice · Acme Corp');
    expect(enterpriseOutput).toContain('Plan         Premium');

    const personalOutput = statusReportParts({
      version: '1.2.3',
      model: 'k2',
      workDir: '/tmp/project',
      sessionId: 'ses-1',
      sessionTitle: null,
      thinkingEffort: 'max',
      permissionMode: 'manual',
      planMode: false,
      towerMode: false,
      towerAvailable: false,
      contextUsage: 0,
      contextTokens: 0,
      maxContextTokens: 0,
      availableModels: {},
      managedWorkspace: {
        hasBusinessWorkspace: false,
      },
    }).map(styledPanelLine)
      .map(strip)
      .join('\n');

    expect(personalOutput).not.toContain('Workspace');
    expect(personalOutput).not.toMatch(/^\s*Plan\s{2,}/m);
  });

  it('surfaces a live workspace lookup error instead of displaying stale cached workspace rows', () => {
    const output = statusReportParts({
      version: '1.2.3',
      model: 'k2',
      workDir: '/tmp/project',
      sessionId: 'ses-1',
      sessionTitle: null,
      thinkingEffort: 'max',
      permissionMode: 'manual',
      planMode: false,
      towerMode: false,
      towerAvailable: false,
      contextUsage: 0,
      contextTokens: 0,
      maxContextTokens: 0,
      availableModels: {},
      managedWorkspace: {
        hasBusinessWorkspace: true,
        statusWorkspaceLine: 'Alice · Stale Corp',
        planLabel: 'Premium',
      },
      managedWorkspaceError: 'Failed to fetch workspaces: HTTP 503',
    }).map(styledPanelLine)
      .map(strip)
      .join('\n');

    expect(output).toContain('Workspace    Failed to fetch workspaces: HTTP 503');
    expect(output).not.toContain('Stale Corp');
    expect(output).not.toMatch(/^\s*Plan\s{2,}/m);
  });

  it('hides cached managed workspace rows in /status when the active model uses a custom provider', async () => {
    const addedPanels: Array<{ render(width: number): string[] }> = [];
    const host = {
      session: undefined,
      harness: {
        auth: {
          getManagedUsage: vi.fn(),
          getAccountProfile: vi.fn(),
        },
      },
      state: {
        appState: {
          version: '1.2.3',
          model: 'custom-gpt',
          workDir: '/tmp/project',
          additionalDirs: [],
          sessionId: 'ses-custom',
          sessionTitle: null,
          thinkingEffort: 'off',
          permissionMode: 'manual',
          planMode: false,
          towerMode: false,
          contextUsage: 0,
          contextTokens: 0,
          maxContextTokens: 128_000,
          availableModels: {
            'custom-gpt': {
              provider: 'custom-openai',
              model: 'gpt-4o',
              maxContextSize: 128_000,
              displayName: 'Custom GPT',
            },
          },
          availableProviders: {},
          managedWorkspace: {
            hasBusinessWorkspace: true,
            statusWorkspaceLine: 'Alice · Acme Corp',
            planLabel: 'Premium',
          },
        },
        transcriptContainer: {
          addChild: (panel: { render(width: number): string[] }) => {
            addedPanels.push(panel);
          },
        },
        ui: {
          requestRender: vi.fn(),
        },
      },
    } as unknown as SlashCommandHost;

    await showStatusReport(host);

    expect(addedPanels).toHaveLength(1);
    const rendered = addedPanels[0]!.render(100).map(strip).join('\n');
    expect(rendered).toContain('Custom GPT');
    expect(rendered).not.toContain('Acme Corp');
    expect(rendered).not.toMatch(/^\s*Workspace\s{2,}/m);
    expect(rendered).not.toMatch(/^\s*Plan\s{2,}/m);
  });

  it('formats /status membership revocation with the active workspace name across concurrent profile and usage lookups', async () => {
    const addedPanels: Array<{ render(width: number): string[] }> = [];
    const appState = {
      version: '1.2.3',
      model: 'k2',
      workDir: '/tmp/project',
      additionalDirs: [],
      sessionId: 'ses-1',
      sessionTitle: null,
      thinkingEffort: 'off',
      permissionMode: 'manual',
      planMode: false,
      towerMode: false,
      contextUsage: 0,
      contextTokens: 0,
      maxContextTokens: 100_000,
      availableModels: {
        k2: {
          provider: 'managed:kimi-code',
          model: 'kimi-k2',
          maxContextSize: 100_000,
          displayName: 'Kimi K2',
        },
      },
      availableProviders: {},
      managedWorkspace: null as unknown,
    };
    const authFlowHost = {
      session: undefined,
      harness: { track: vi.fn(), auth: {} },
      options: { startup: {} },
      state: { appState },
      setAppState: vi.fn((patch: Record<string, unknown>) => Object.assign(appState, patch)),
      setStartupReady: vi.fn(),
      resetSessionRuntime: vi.fn(),
      setAuthRequired: vi.fn(),
      appendStartupNotice: vi.fn(),
      hydrateLazyConfigDefaults: vi.fn(async () => {}),
    } as unknown as AuthFlowHost;
    const authFlow = new AuthFlowController(authFlowHost);
    authFlow.applyAccountProfile({
      userId: 'u1',
      nickname: 'Alice',
      userLevelName: 'Premium',
      workspaceName: 'Acme Corp',
      workspaces: [],
      hasBusinessWorkspace: true,
      activeWorkspaceName: 'Acme Corp',
      statusWorkspaceLine: 'Alice · Acme Corp',
      planLabel: 'Premium',
    });

    const host = {
      session: undefined,
      authFlow,
      harness: {
        auth: {
          getManagedUsage: vi.fn(async () => ({
            kind: 'error' as const,
            status: 401,
            message: BUSINESS_MEMBERSHIP_REVOKED_MESSAGE,
          })),
          getAccountProfile: vi.fn(async () => ({
            kind: 'error' as const,
            status: 401,
            errorCode: 'REASON_BUSINESS_MEMBER_REMOVED',
            message: BUSINESS_MEMBERSHIP_REVOKED_MESSAGE,
          })),
        },
      },
      setAppState: authFlowHost.setAppState,
      state: {
        appState,
        transcriptContainer: {
          addChild: (panel: { render(width: number): string[] }) => {
            addedPanels.push(panel);
          },
        },
        ui: { requestRender: vi.fn() },
      },
    } as unknown as SlashCommandHost;

    await showStatusReport(host);

    expect(appState.managedWorkspace).toBeNull();
    expect(authFlowHost.setAuthRequired).toHaveBeenCalledWith(true);
    expect(addedPanels).toHaveLength(1);
    const rendered = addedPanels[0]!.render(200).map(strip).join('\n');
    expect(rendered).toContain(
      'You have been removed from Acme Corp. Run /login to sign in to another workspace, or contact your workspace administrator.',
    );
    expect(rendered).not.toContain('your business workspace');
  });

  it('populates workspaceName in fallback /status summary when host.authFlow is absent', async () => {
    const setAppState = vi.fn();
    const host = {
      session: undefined,
      harness: {
        auth: {
          getManagedUsage: vi.fn(async () => ({
            kind: 'ok' as const,
            quota: { usages: {} },
          })),
          getAccountProfile: vi.fn(async () => ({
            kind: 'ok' as const,
            profile: {
              userId: 'u1',
              nickname: 'Alice',
              userLevelName: 'Premium',
              workspaceName: 'Acme Corp',
              workspaces: [],
              hasBusinessWorkspace: true,
              activeWorkspaceName: 'Acme Corp',
              statusWorkspaceLine: 'Alice · Acme Corp',
              planLabel: 'Premium',
            },
          })),
        },
      },
      setAppState,
      state: {
        appState: {
          version: '1.2.3',
          model: 'k2',
          workDir: '/tmp/project',
          additionalDirs: [],
          sessionId: 'ses-1',
          sessionTitle: null,
          thinkingEffort: 'off',
          permissionMode: 'manual',
          planMode: false,
          towerMode: false,
          contextUsage: 0,
          contextTokens: 0,
          maxContextTokens: 100_000,
          availableModels: {
            k2: {
              provider: 'managed:kimi-code',
              model: 'kimi-k2',
              maxContextSize: 100_000,
              displayName: 'Kimi K2',
            },
          },
          availableProviders: {},
          managedWorkspace: null,
        },
        transcriptContainer: { addChild: vi.fn() },
        ui: { requestRender: vi.fn() },
      },
    } as unknown as SlashCommandHost;

    await showStatusReport(host);

    expect(setAppState).toHaveBeenCalledWith({
      managedWorkspace: {
        hasBusinessWorkspace: true,
        workspaceName: 'Acme Corp',
        statusWorkspaceLine: 'Alice · Acme Corp',
        planLabel: 'Premium',
      },
    });
  });

  function createManagedStatusHost(auth: {
    getManagedUsage: ReturnType<typeof vi.fn>;
    getAccountProfile: ReturnType<typeof vi.fn>;
  }) {
    const addedPanels: Array<{ render(width: number): string[] }> = [];
    const appState = {
      version: '1.2.3',
      model: 'k2',
      workDir: '/tmp/project',
      additionalDirs: [],
      sessionId: 'ses-1',
      sessionTitle: null,
      thinkingEffort: 'off',
      permissionMode: 'manual',
      planMode: false,
      towerMode: false,
      contextUsage: 0,
      contextTokens: 0,
      maxContextTokens: 100_000,
      availableModels: {
        k2: {
          provider: 'managed:kimi-code',
          model: 'kimi-k2',
          maxContextSize: 100_000,
          displayName: 'Kimi K2',
        },
      },
      availableProviders: {},
      managedWorkspace: null as unknown,
    };
    const authFlowHost = {
      session: undefined,
      harness: { track: vi.fn(), auth: {} },
      options: { startup: {} },
      state: { appState },
      setAppState: vi.fn((patch: Record<string, unknown>) => Object.assign(appState, patch)),
      setStartupReady: vi.fn(),
      resetSessionRuntime: vi.fn(),
      setAuthRequired: vi.fn(),
      appendStartupNotice: vi.fn(),
      hydrateLazyConfigDefaults: vi.fn(async () => {}),
    } as unknown as AuthFlowHost;
    const authFlow = new AuthFlowController(authFlowHost);
    authFlow.applyAccountProfile({
      userId: 'u1',
      nickname: 'Alice',
      userLevelName: 'Premium',
      workspaceName: 'Acme Corp',
      workspaces: [],
      hasBusinessWorkspace: true,
      activeWorkspaceName: 'Acme Corp',
      statusWorkspaceLine: 'Alice · Acme Corp',
      planLabel: 'Premium',
    });
    const host = {
      session: undefined,
      authFlow,
      harness: { auth },
      setAppState: authFlowHost.setAppState,
      state: {
        appState,
        transcriptContainer: {
          addChild: (panel: { render(width: number): string[] }) => {
            addedPanels.push(panel);
          },
        },
        ui: { requestRender: vi.fn() },
      },
    } as unknown as SlashCommandHost;
    return { host, appState, authFlow, authFlowHost, addedPanels };
  }

  it('shows the formatted CLI copy in the Workspace row when getAccountProfile returns revocation while getManagedUsage succeeds', async () => {
    const { host, appState, authFlowHost, addedPanels } = createManagedStatusHost({
      getManagedUsage: vi.fn(async () => ({
        kind: 'ok' as const,
        quota: { usages: {} },
      })),
      getAccountProfile: vi.fn(async () => ({
        kind: 'error' as const,
        status: 401,
        errorCode: 'REASON_BUSINESS_MEMBER_REMOVED',
        message: BUSINESS_MEMBERSHIP_REVOKED_MESSAGE,
      })),
    });

    await showStatusReport(host);

    expect(appState.managedWorkspace).toBeNull();
    expect(authFlowHost.setAuthRequired).toHaveBeenCalledWith(true);
    expect(addedPanels).toHaveLength(1);
    const rendered = addedPanels[0]!.render(200).map(strip).join('\n');
    expect(rendered).toMatch(
      /Workspace\s+You have been removed from Acme Corp\. Run \/login to sign in to another workspace, or contact your workspace administrator\./,
    );
  });

  it('awaits revocation logout before showStatusReport resolves when /status hits membership revocation', async () => {
    let resolveLogout!: () => void;
    const logout = vi.fn(
      () =>
        new Promise<{ providerName: string; ok: true }>((resolve) => {
          resolveLogout = () => {
            resolve({ providerName: 'managed:kimi-code', ok: true });
          };
        }),
    );
    const { host, authFlowHost } = createManagedStatusHost({
      getManagedUsage: vi.fn(async () => ({
        kind: 'ok' as const,
        quota: { usages: {} },
      })),
      getAccountProfile: vi.fn(async () => ({
        kind: 'error' as const,
        status: 401,
        errorCode: 'REASON_BUSINESS_MEMBER_REMOVED',
        message: BUSINESS_MEMBERSHIP_REVOKED_MESSAGE,
      })),
    });
    (authFlowHost.harness.auth as unknown as { logout: typeof logout }).logout = logout;

    let settled = false;
    const reportPromise = showStatusReport(host).then(() => {
      settled = true;
    });

    await vi.waitFor(() => expect(logout).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(settled).toBe(false);

    resolveLogout();
    await reportPromise;

    expect(settled).toBe(true);
    expect(logout).toHaveBeenCalledWith('managed:kimi-code', { reason: 'revoked' });
  });

  it('ignores stale getManagedUsage revocation after workspace generation advances and preserves the newly switched workspace', async () => {
    let resolveUsage!: (value: {
      kind: 'error';
      status: number;
      errorCode: string;
      message: string;
    }) => void;
    const usagePromise = new Promise<{
      kind: 'error';
      status: number;
      errorCode: string;
      message: string;
    }>((resolve) => {
      resolveUsage = resolve;
    });
    const { host, appState, authFlow, authFlowHost, addedPanels } = createManagedStatusHost({
      getManagedUsage: vi.fn(() => usagePromise),
      getAccountProfile: vi.fn(async () => ({
        kind: 'ok' as const,
        profile: {
          userId: 'u1',
          nickname: 'Alice',
          userLevelName: 'Premium',
          workspaceName: 'Beta Studio',
          workspaces: [],
          hasBusinessWorkspace: true,
          activeWorkspaceName: 'Beta Studio',
          statusWorkspaceLine: 'Alice · Beta Studio',
          planLabel: 'Premium',
        },
      })),
    });

    const reportPromise = showStatusReport(host);
    authFlow.applyAccountProfile({
      userId: 'u1',
      nickname: 'Alice',
      userLevelName: 'Premium',
      workspaceName: 'Beta Studio',
      workspaces: [],
      hasBusinessWorkspace: true,
      activeWorkspaceName: 'Beta Studio',
      statusWorkspaceLine: 'Alice · Beta Studio',
      planLabel: 'Premium',
    });
    resolveUsage({
      kind: 'error',
      status: 401,
      errorCode: 'REASON_BUSINESS_MEMBER_REMOVED',
      message: BUSINESS_MEMBERSHIP_REVOKED_MESSAGE,
    });
    await reportPromise;

    expect(appState.managedWorkspace).toMatchObject({
      hasBusinessWorkspace: true,
      workspaceName: 'Beta Studio',
      statusWorkspaceLine: 'Alice · Beta Studio',
    });
    expect(authFlowHost.setAuthRequired).not.toHaveBeenCalled();
    expect(addedPanels).toHaveLength(1);
    const rendered = addedPanels[0]!.render(200).map(strip).join('\n');
    expect(rendered).toContain('Alice · Beta Studio');
    expect(rendered).not.toContain('You have been removed from');
  });

  it('renders both Workspace and Plan usage when getAccountProfile resolves before getManagedUsage', async () => {
    let resolveUsage!: (value: {
      kind: 'ok';
      quota: {
        usages: Record<string, { limit: number; used: number; resetTime: string }>;
      };
    }) => void;
    const usagePromise = new Promise<{
      kind: 'ok';
      quota: {
        usages: Record<string, { limit: number; used: number; resetTime: string }>;
      };
    }>((resolve) => {
      resolveUsage = resolve;
    });
    const { host, addedPanels } = createManagedStatusHost({
      getManagedUsage: vi.fn(() => usagePromise),
      getAccountProfile: vi.fn(async () => ({
        kind: 'ok' as const,
        profile: {
          userId: 'u1',
          nickname: 'Alice',
          userLevelName: 'Premium',
          workspaceName: 'Acme Corp',
          workspaces: [],
          hasBusinessWorkspace: true,
          activeWorkspaceName: 'Acme Corp',
          statusWorkspaceLine: 'Alice · Acme Corp',
          planLabel: 'Premium',
        },
      })),
    });

    const reportPromise = showStatusReport(host);
    await Promise.resolve();
    await Promise.resolve();
    resolveUsage({
      kind: 'ok',
      quota: {
        usages: {
          '5h limit': {
            limit: 100,
            used: 10,
            resetTime: new Date(Date.now() + 3600_000).toISOString(),
          },
        },
      },
    });
    await reportPromise;

    expect(addedPanels).toHaveLength(1);
    const rendered = addedPanels[0]!.render(200).map(strip).join('\n');
    expect(rendered).toContain('Workspace    Alice · Acme Corp');
    expect(rendered).toContain('Plan usage');
  });
});
