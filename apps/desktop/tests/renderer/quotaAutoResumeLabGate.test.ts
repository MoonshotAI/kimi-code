// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, type App } from 'vue';
import type {
  AppSession,
  KimiEventConnection,
  KimiEventHandlers,
  KimiWebApi,
  ManagedQuotaResult,
  PromptSubmission,
  PromptSubmitResult,
} from '@moonshot-ai/app-core/api';
import { MANAGED_KIMI_CODE_PROVIDER_ID } from '@moonshot-ai/app-core/api';
import type { ConversationTurnHeader } from '@moonshot-ai/app-core/conversation';
import { STORAGE_KEYS } from '@moonshot-ai/app-core/lib';

vi.mock('@moonshot-ai/app-markdown', async () => {
  const vue = await import('vue');
  return {
    Markdown: vue.defineComponent({
      name: 'Markdown',
      props: ['text'],
      setup: (props) => () => vue.h('div', { class: 'msg' }, String(props.text ?? '')),
    }),
    createHistoryImageCache: () => ({}),
    HistoryImageCacheKey: Symbol('historyImageCache'),
    tableSelectionContextText: () => '',
  };
});

vi.mock('@moonshot-ai/app-composer/transcript', async () => {
  const vue = await import('vue');
  return {
    ComposerText: vue.defineComponent({
      name: 'ComposerText',
      props: ['text'],
      setup: (props) => () => vue.h('span', { class: 'u-text' }, String(props.text ?? '')),
    }),
    copyComposerSnapshot: vi.fn(),
    copyTextWithFlavor: vi.fn(),
    isBubbleInternalScroll: () => false,
  };
});

const BASE_MS = Date.parse('2026-11-27T11:00:00.000Z');
const QUOTA_429 = {
  code: 'provider.api_error',
  name: 'APIProviderQuotaExhaustedError',
  status_code: 429,
  message: "You've reached your 5-hour usage limit.",
};

function sessionFixture(id: string): AppSession {
  return {
    id,
    title: id,
    createdAt: '2026-11-27T09:00:00.000Z',
    updatedAt: '2026-11-27T09:00:00.000Z',
    busy: false,
    mainTurnActive: false,
    pendingInteraction: 'none',
    archived: false,
    cwd: '/workspace',
    model: 'k2',
    usage: {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      totalCostUsd: 0,
      contextTokens: 0,
      contextLimit: 0,
      turnCount: 0,
    },
    messageCount: 0,
    workspaceId: 'ws1',
  };
}

describe('quota auto-resume Lab gate', () => {
  let app: App | null = null;
  let host: HTMLDivElement;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(BASE_MS);
    localStorage.clear();
    vi.stubGlobal('WebSocket', function () {});
    vi.stubGlobal('ResizeObserver', class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    });
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    let lockTail: Promise<unknown> = Promise.resolve();
    vi.stubGlobal('navigator', {
      locks: {
        request: <T,>(_name: string, _opts: { mode: string }, fn: () => Promise<T>): Promise<T> => {
          const run = lockTail.then(fn, fn);
          lockTail = run.catch(() => undefined);
          return run;
        },
      },
    });
    host = document.createElement('div');
    document.body.append(host);
  });

  afterEach(() => {
    app?.unmount();
    app = null;
    host.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.resetModules();
    localStorage.clear();
  });

  async function mountRig(opts: { labEnabled: boolean; failBoth: boolean }) {
    const resetAt = new Date(BASE_MS + 45 * 60 * 1000).toISOString();
    let labEnabled = opts.labEnabled;

    const sessions = [sessionFixture('s1'), sessionFixture('s2')];
    let handlers: KimiEventHandlers | undefined;
    const failedHeader: ConversationTurnHeader = {
      turn_id: 't0',
      ordinal: 0,
      kind: 'agent',
      status: 'ended',
      outcome: 'failed',
      started_at: '2026-11-27T10:59:00.000Z',
      steps: [],
      error: QUOTA_429,
    };
    const connection: KimiEventConnection = {
      subscribeConversation: vi.fn((sid: string) => {
        queueMicrotask(() => {
          handlers?.onConversation?.(sid, 'main', { type: 'turns', turns: [], has_more: false });
        });
      }),
      unsubscribeConversation: vi.fn(),
      watchTaskOutput: vi.fn(),
      unwatchTaskOutput: vi.fn(),
      stopTask: vi.fn(),
      backgroundTask: vi.fn(),
      health: () => ({ connected: true, open: true, stale: false }),
      reconnect: vi.fn(),
      close: vi.fn(),
    };
    const latestTurnBySession = new Map<string, string>();
    const usage: ManagedQuotaResult = {
      kind: 'ok',
      quota: { usages: { limit5h: { usedRatio: 1, resetAt } }, extraUsage: null },
    };
    const getUsage = vi.fn(async () => usage);
    const setConfig = vi.fn(async (patch: { experimental?: { desktop?: Record<string, boolean> } }) => {
      if (patch.experimental?.desktop?.['quota_auto_resume'] !== undefined) {
        labEnabled = patch.experimental.desktop['quota_auto_resume'];
      }
      return { providers: {}, defaultModel: 'k2' };
    });
    const submitPrompt = vi.fn<(sid: string, input: PromptSubmission) => Promise<PromptSubmitResult>>(
      async (_sid, input) => ({ promptId: input.promptId!, userMessageId: input.promptId!, status: 'running' }),
    );
    const workspaces = [{ id: 'ws1', root: '/workspace', name: 'Workspace', kind: 'managed' as const, additionalDirs: [], sessionCount: 2 }];
    const api: Partial<KimiWebApi> = {
      getAuth: vi.fn(async () => ({ modelsReady: true, providersCount: 1, managedProvider: null })),
      getUserInfo: vi.fn(async () => ({
        kind: 'ok' as const,
        userInfo: {
          userId: 'u1',
          nickname: 'Tester',
          status: 'active',
          region: 'mainland-cn',
          userLevel: 1,
          userLevelName: 'Pro',
          domain: 0,
          domainName: '',
        },
      })),
      listManagedWorkspaces: vi.fn(async () => ({
        kind: 'ok' as const,
        workspaces: [
          {
            kind: 'personal' as const,
            key: 'personal',
            name: 'Personal',
            current: true,
            disabled: false,
            switchable: true,
            roles: [],
          },
        ],
      })),
      getHealth: vi.fn(async () => ({ status: 'ok' as const, uptimeSec: 1 })),
      getMeta: vi.fn(async () => ({
        protocolVersion: '1',
        serverVersion: '0.0.0',
        serverId: 'server-1',
        startedAt: '2026-11-27T09:00:00.000Z',
        homeDir: '/home/test/.kimi-code',
        webTitle: 'Kimi Code',
        capabilities: {},
        openInApps: [],
        dangerousBypassAuth: false,
        experimentalFlags: { quota_auto_resume: labEnabled },
        experimentalBeta: {
          profile: 'desktop' as const,
          enabled: false,
          source: 'default' as const,
          env: 'KIMI_CODE_EXPERIMENTAL_FLAG',
        },
        experimentalFeatures: [
          {
            id: 'quota_auto_resume',
            title: 'Auto-continue when credits reset',
            description: 'Resume after quota reset',
            env: 'KIMI_CODE_EXPERIMENTAL_QUOTA_AUTO_RESUME',
            stage: 'experimental' as const,
            effectTiming: 'immediate' as const,
            enabled: labEnabled,
            active: labEnabled,
            source: labEnabled ? ('config' as const) : ('default' as const),
            ...(labEnabled ? { configValue: true } : {}),
          },
        ],
        backend: 'v2' as const,
      })),
      getConfig: vi.fn(async () => ({ providers: {}, defaultModel: 'k2' })),
      setConfig,
      listModels: vi.fn(async () => [
        { id: 'k2', provider: MANAGED_KIMI_CODE_PROVIDER_ID, model: 'k2', maxContextSize: 200000 },
      ]),
      listProviders: vi.fn(async () => []),
      listCatalogProviders: vi.fn(async () => []),
      listHosts: vi.fn(async () => []),
      listWorkspaces: vi.fn(async () => workspaces),
      getWorkspaceTrust: vi.fn(async () => ({ trusted: true })),
      getFsHome: vi.fn(async () => ({ home: '/home/test', recentRoots: [] })),
      listSessions: vi.fn(async () => ({ items: sessions, hasMore: false, nextPageToken: null, total: sessions.length })),
      listSessionGroups: vi.fn(async () => ({
        groups: [{ workspaceId: 'ws1', sessions: sessions.map((s) => ({ ...s, lastPrompt: 'hi' })), total: sessions.length }],
        hasMore: false,
        nextPageToken: null,
        total: sessions.length,
      })),
      getSession: vi.fn(async (id: string) => sessions.find((s) => s.id === id) ?? sessionFixture(id)),
      getSessionProfile: vi.fn(async (id: string) => ({
        session: { ...(sessions.find((s) => s.id === id) ?? sessionFixture(id)), model: '' },
        agent: {
          status: 'idle' as const,
          compacting: false,
          model: 'k2',
          planMode: false,
          swarmMode: false,
          towerMode: false,
        },
      })),
      getSessionWarnings: vi.fn(async () => []),
      getGitStatus: vi.fn(async () => ({ branch: '', ahead: 0, behind: 0, entries: {}, additions: 0, deletions: 0, pullRequest: null })),
      listSkills: vi.fn(async () => []),
      listSkillsForWorkspace: vi.fn(async () => []),
      generateSessionTitle: vi.fn(async () => null),
      predictNextPrompt: vi.fn(async () => null),
      cancelPromptPrediction: vi.fn(async () => true),
      getFileUrl: (fileId: string) => `file:${fileId}`,
      getUsage,
      getAgentTurns: vi.fn(async (sid: string) => ({
        turns: [{ ...failedHeader, turn_id: latestTurnBySession.get(sid) ?? 't0', items: [] }],
        has_more: false,
      })),
      submitPrompt,
      connectEvents: vi.fn((next: KimiEventHandlers) => {
        handlers = next;
        return connection;
      }),
    };

    const { initClientApi, resetClientApi, setKimiClientDeps, resetKimiClientDeps, useKimiWebClient } = await import('@moonshot-ai/app-client/client');
    const agentState = (status: 'idle' | 'running') => ({
      status,
      compacting: false,
      planMode: false,
      swarmMode: false,
      towerMode: false,
    });
    const { clientPinia } = await import('@moonshot-ai/app-client/stores');
    const { SessionRatingKey } = await import('@moonshot-ai/app-client/contracts');
    const { IconResolverKey } = await import('@moonshot-ai/app-ui');
    const { ChatPane } = await import('@moonshot-ai/app-components');
    const { createKimiI18n } = await import('@moonshot-ai/app-i18n');
    const { default: SettingsDialog } = await import('../../src/renderer/components/settings/SettingsDialog.vue');

    const i18n = createKimiI18n({ locale: 'en' });
    initClientApi(api as KimiWebApi);
    setKimiClientDeps({ t: (key) => i18n.global.t(key) });
    const client = useKimiWebClient();
    await client.load();
    await client.selectSession('s1');
    await vi.waitFor(() => expect(client.sessionLoading.value).toBe(false));

    const failSession = (sid: string, turnId: string) => {
      latestTurnBySession.set(sid, turnId);
      handlers!.onAgentState?.(sid, 'main', agentState('running'));
      handlers!.onConversation?.(sid, 'main', {
        type: 'turn.started',
        turn: { ...failedHeader, turn_id: turnId, status: 'running', outcome: undefined, error: undefined },
      });
      handlers!.onConversation?.(sid, 'main', {
        type: 'turn.ended',
        turn: { ...failedHeader, turn_id: turnId, error: QUOTA_429 },
      });
      handlers!.onAgentState?.(sid, 'main', agentState('idle'));
    };
    failSession('s1', 't1');
    await vi.advanceTimersByTimeAsync(0);
    await client.selectSession('s2');
    await vi.waitFor(() => expect(client.sessionLoading.value).toBe(false));
    if (opts.failBoth) failSession('s2', 't2');
    await vi.advanceTimersByTimeAsync(0);

    const cardError = {
      code: QUOTA_429.code,
      message: QUOTA_429.message,
      statusCode: QUOTA_429.status_code,
    };
    const userTurn = { id: 'u1', role: 'user', no: 1, text: 'hi', createdAt: '2026-11-27T10:59:00.000Z' } as never;

    app = createApp({
      setup() {
        return () =>
          h('div', [
            h(ChatPane, {
              turns: [userTurn],
              sessionId: 's1',
              turnFailed: true,
              turnError: cardError,
            }),
            h(SettingsDialog, {
              colorScheme: 'light',
              fontScale: 'medium',
              notify: false,
              notifySound: false,
              initialTab: 'agent',
              onFetchUsage: async () => usage,
            }),
          ]);
      },
    });
    const { panelApiKey } = await import('@moonshot-ai/app-client/panel');
    app.provide(panelApiKey, undefined);
    app.provide(SessionRatingKey, { view: () => ({ phase: 'closed' }), shown: vi.fn(), select: vi.fn(), undo: vi.fn() });
    app.provide(IconResolverKey, () => defineComponent({ render: () => h('svg') }));
    app.use(i18n);
    app.use(clientPinia);
    app.mount(host);
    await nextTick();
    await nextTick();

    const openSettingsTab = async (name: string) => {
      const tab = [...document.querySelectorAll<HTMLButtonElement>('button[role="tab"]')].find((btn) =>
        btn.textContent?.trim() === name,
      )!;
      tab.click();
      await nextTick();
    };

    return {
      resetAt,
      getUsage,
      setConfig,
      submitPrompt,
      openSettingsTab,
      cleanup: () => {
        resetClientApi();
        resetKimiClientDeps();
      },
    };
  }

  it('keeps error cards and Agent & Sessions free of extra toggles while resuming the first failed session once', async () => {
    const rig = await mountRig({ labEnabled: true, failBoth: true });
    try {
      expect(host.querySelector('.turn-failed')).not.toBeNull();
      expect(host.querySelector('.tf-auto-continue')).toBeNull();
      expect(host.querySelector('.tf-resume-at')).toBeNull();
      expect(document.querySelector('[data-testid="quota-auto-continue-setting"]')).toBeNull();

      const agentPanel = [...document.querySelectorAll<HTMLElement>('section.panel')].find((el) => el.style.display !== 'none')!;
      const sectionTitles = [...agentPanel.querySelectorAll('.sec-title')].map((el) => el.textContent?.trim());
      expect(sectionTitles).toContain('Composer');
      expect(sectionTitles).not.toContain('Auto-continue when credits reset');
      expect(agentPanel.querySelector('button[role="switch"][aria-label="Auto-continue when credits reset"]')).toBeNull();
      expect(rig.getUsage).toHaveBeenCalledTimes(1);

      await rig.openSettingsTab('Lab');
      const gate = document.querySelector<HTMLButtonElement>('button[role="switch"][aria-label="Auto-continue when credits reset"]')!;
      expect(gate.getAttribute('aria-checked')).toBe('true');
      expect(localStorage.getItem(STORAGE_KEYS.quotaAutoResume)).toBeNull();

      await vi.advanceTimersByTimeAsync(45 * 60 * 1000 + 15_000);
      expect(rig.submitPrompt).toHaveBeenCalledTimes(1);
      expect(rig.submitPrompt.mock.calls[0]![0]).toBe('s1');
      expect(rig.submitPrompt.mock.calls[0]![1].metadata?.['kimi_quota_auto_resume']).toBeDefined();
    } finally {
      rig.cleanup();
    }
  }, 60_000);

  it('cancels the pending resume when the Lab gate is turned off', async () => {
    const rig = await mountRig({ labEnabled: true, failBoth: false });
    try {
      expect(rig.getUsage).toHaveBeenCalledTimes(1);
      await rig.openSettingsTab('Lab');
      const gate = document.querySelector<HTMLButtonElement>('button[role="switch"][aria-label="Auto-continue when credits reset"]')!;
      gate.click();
      await vi.waitFor(() => {
        expect(rig.setConfig).toHaveBeenCalledWith({
          experimental: { desktop: { quota_auto_resume: false } },
        });
        expect(gate.getAttribute('aria-checked')).toBe('false');
      });

      await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
      expect(rig.submitPrompt).not.toHaveBeenCalled();
    } finally {
      rig.cleanup();
    }
  }, 60_000);

  it('does not register live quota failures when the Lab gate is off', async () => {
    const rig = await mountRig({ labEnabled: false, failBoth: false });
    try {
      expect(rig.getUsage).not.toHaveBeenCalled();
      expect(host.querySelector('.tf-auto-continue')).toBeNull();
      expect(host.querySelector('.tf-resume-at')).toBeNull();
      expect(document.querySelector('[data-testid="quota-auto-continue-setting"]')).toBeNull();

      await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
      expect(rig.submitPrompt).not.toHaveBeenCalled();
    } finally {
      rig.cleanup();
    }
  }, 60_000);
});
