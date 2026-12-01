import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const memStorage = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (key: string) => memStorage.get(key) ?? null,
  setItem: (key: string, value: string) => void memStorage.set(key, value),
  removeItem: (key: string) => void memStorage.delete(key),
  clear: () => memStorage.clear(),
});

import { setServerHostProfile, useSessionMentions } from '@moonshot-ai/app-core/composables';
import type { AppSession } from '@moonshot-ai/app-core/api';
import { serializeMention } from '@moonshot-ai/app-composer/model';
import { initClientApi, resetClientApi } from '../src/client/api';
import { resetKimiClientDeps, setKimiClientDeps } from '../src/client/deps';
import { useKimiWebClient } from '../src/client/useKimiWebClient';
import { buildPromptContent } from '../src/lib/browserReferenceSubmission';
import { sessionLogPath, sessionMentionCandidates, withSessionReferences } from '../src/lib/sessionReferences';
import { configStore } from '../src/stores/config';
import { sessionsStore } from '../src/stores/sessions';

const APP_WORKSPACE = 'wd_app_0123456789ab';
const API_WORKSPACE = 'wd_api_0123456789ab';

function session(id: string, overrides: Partial<AppSession> = {}): AppSession {
  return {
    id,
    title: `Title ${id}`,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    busy: false,
    archived: false,
    cwd: '/work/app',
    model: 'model-1',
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
    workspaceId: APP_WORKSPACE,
    ...overrides,
  };
}

function mention(sessionId: string, title: string, workspaceId = APP_WORKSPACE): string {
  return serializeMention({ kind: 'session', name: title, path: `${workspaceId}/${sessionId}` });
}

describe('sessionMentionCandidates', () => {
  it('offers local, unarchived sessions other than the active one, current workspace first and newest first', () => {
    const names: Record<string, string> = { [APP_WORKSPACE]: 'app', [API_WORKSPACE]: 'api' };
    const candidates = sessionMentionCandidates({
      sessions: [
        session('older-here', { updatedAt: '2026-01-02T00:00:00.000Z' }),
        session('newer-elsewhere', { workspaceId: API_WORKSPACE, updatedAt: '2026-01-05T00:00:00.000Z' }),
        session('newer-here', { updatedAt: '2026-01-04T00:00:00.000Z' }),
        session('active', { updatedAt: '2026-01-06T00:00:00.000Z' }),
        session('archived', { archived: true }),
        session('remote', { hostId: 'devbox' }),
        session('unscoped', { workspaceId: undefined }),
      ],
      activeSessionId: 'active',
      activeWorkspaceId: APP_WORKSPACE,
      workspaceName: (id) => names[id],
      formatTime: (iso) => iso.slice(5, 10),
    });
    expect(candidates).toEqual([
      { id: 'newer-here', workspaceId: APP_WORKSPACE, title: 'Title newer-here', workspaceName: 'app', time: '01-04' },
      { id: 'older-here', workspaceId: APP_WORKSPACE, title: 'Title older-here', workspaceName: 'app', time: '01-02' },
      { id: 'newer-elsewhere', workspaceId: API_WORKSPACE, title: 'Title newer-elsewhere', workspaceName: 'api', time: '01-05' },
    ]);
  });

  it('titles untitled sessions by their last prompt, then by their id', () => {
    const candidates = sessionMentionCandidates({
      sessions: [
        session('prompted', { title: '', lastPrompt: 'Fix\n  the   login', updatedAt: '2026-01-02T00:00:00.000Z' }),
        session('bare', { title: '  ' }),
      ],
      workspaceName: () => undefined,
      formatTime: () => '',
    });
    expect(candidates.map((candidate) => candidate.title)).toEqual(['Fix the login', 'bare']);
  });
});

describe('session mentions lab switch', () => {
  afterEach(() => {
    localStorage.clear();
    configStore().resetConfig();
    useSessionMentions().setSessionMentions(false);
    sessionsStore().setSessions([]);
    setServerHostProfile(null);
    resetClientApi();
    resetKimiClientDeps();
  });

  it('offers no sessions and skips the server search until the switch is on', async () => {
    const listSessions = vi.fn(async () => ({ items: [session('found')], hasMore: false, nextPageToken: null, total: 1 }));
    const setConfig = vi.fn(async () => ({ providers: {} }));
    const getMeta = vi.fn(async () => ({
      serverVersion: '0.1.0',
      openInApps: [],
      dangerousBypassAuth: false,
      experimentalFlags: { session_mentions: true },
      experimentalBeta: {
        profile: 'desktop' as const,
        enabled: false,
        source: 'default' as const,
        env: 'KIMI_CODE_EXPERIMENTAL_FLAG',
      },
      experimentalFeatures: [
        {
          id: 'session_mentions',
          title: 'Session mentions',
          description: 'Reference another session with @.',
          stage: 'experimental' as const,
          effectTiming: 'immediate' as const,
          env: 'KIMI_CODE_EXPERIMENTAL_SESSION_MENTIONS',
          enabled: true,
          active: true,
          source: 'config' as const,
          configValue: true,
        },
      ],
      backend: 'v2' as const,
      webTitle: 'Kimi',
      homeDir: '/home/me/.kimi-code',
    }));
    initClientApi({ listSessions, setConfig, getMeta } as never);
    setKimiClientDeps({ t: (key) => key });
    configStore().experimentalBeta = {
      profile: 'desktop',
      enabled: false,
      source: 'default',
      env: 'KIMI_CODE_EXPERIMENTAL_FLAG',
    };
    setServerHostProfile('desktop');
    sessionsStore().setSessions([
      session('loaded', { clientKind: 'desktop', visibility: ['desktop', 'cli'] }),
      session('hidden-cli', { clientKind: 'cli', visibility: ['cli'] }),
    ]);
    const client = useKimiWebClient();
    const signal = new AbortController().signal;

    expect(client.sessionMentionCandidates.value).toEqual([]);
    expect(await client.searchSessionMentions('found', { signal })).toEqual([]);
    expect(listSessions).not.toHaveBeenCalled();

    expect(await configStore().setExperimentalFlag('session_mentions', true)).toBe(true);

    expect(setConfig).toHaveBeenCalledWith({ experimental: { desktop: { session_mentions: true } } });
    expect(localStorage.getItem('kimi-web.session-mentions')).toBeNull();
    expect(client.sessionMentionCandidates.value.map((candidate) => candidate.id)).toEqual(['loaded']);
    expect((await client.searchSessionMentions('found', { signal })).map((candidate) => candidate.id)).toEqual(['found']);
    expect(listSessions).toHaveBeenCalledWith(expect.objectContaining({ query: 'found', localOnly: true }), { signal });
  });
});

describe('sessionLogPath', () => {
  it('points at the main agent event log under the Kimi Code home', () => {
    const ref = { workspaceId: APP_WORKSPACE, sessionId: 'session_1' };
    expect(sessionLogPath('/home/me/.kimi-code/', ref)).toBe(`/home/me/.kimi-code/sessions/${APP_WORKSPACE}/session_1/agents/main/wire.jsonl`);
    expect(sessionLogPath('C:\\Users\\me\\.kimi-code', ref)).toBe(`C:/Users/me/.kimi-code/sessions/${APP_WORKSPACE}/session_1/agents/main/wire.jsonl`);
  });
});

describe('withSessionReferences', () => {
  beforeEach(() => {
    configStore().homeDir = '/home/me/.kimi-code';
  });

  afterEach(() => {
    configStore().homeDir = '';
  });

  it('leaves prompts without session mentions untouched', () => {
    const text = 'see [a.ts](src/a.ts) and [deploy](kimi-code://skill/deploy)';
    expect(withSessionReferences(text)).toBe(text);
  });

  it('appends one escaped log reference per mentioned session under the server data directory', () => {
    const link = mention('session_1', 'Fix "login" <redirect>');
    const other = mention('session_9', 'Elsewhere', API_WORKSPACE);
    const text = `compare ${link} with ${link} and ${other}`;

    expect(withSessionReferences(text)).toBe([
      text,
      '',
      '<referenced_sessions>',
      `<session id="session_1" title="Fix &quot;login&quot; &lt;redirect&gt;" log="/home/me/.kimi-code/sessions/${APP_WORKSPACE}/session_1/agents/main/wire.jsonl" />`,
      `<session id="session_9" title="Elsewhere" log="/home/me/.kimi-code/sessions/${API_WORKSPACE}/session_9/agents/main/wire.jsonl" />`,
      '</referenced_sessions>',
    ].join('\n'));
  });

  it('leaves the prompt untouched until the server has reported its data directory', () => {
    configStore().homeDir = '';
    const text = `continue ${mention('session_1', 'Fix login')}`;
    expect(withSessionReferences(text)).toBe(text);
  });

  it('adds the references to the text part submitted to the server', () => {
    const parts = buildPromptContent({ text: `continue ${mention('session_1', 'Fix login')}`, attachments: [] });
    expect(parts).toHaveLength(1);
    expect(parts[0]?.type).toBe('text');
    expect(parts[0]?.type === 'text' && parts[0].text).toContain(
      `log="/home/me/.kimi-code/sessions/${APP_WORKSPACE}/session_1/agents/main/wire.jsonl"`,
    );
  });
});
