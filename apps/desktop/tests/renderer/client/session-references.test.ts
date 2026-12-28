import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const memStorage = new Map<string, string>();
beforeEach(() => {
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => memStorage.get(key) ?? null,
    setItem: (key: string, value: string) => void memStorage.set(key, value),
    removeItem: (key: string) => void memStorage.delete(key),
    clear: () => memStorage.clear(),
  });
});

import { setServerHostProfile, useSessionMentions } from '../../../src/renderer/core/composables';
import type { AppSession } from '../../../src/renderer/core/api';
import { serializeMention } from '../../../src/renderer/editor/model';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { resetKimiClientDeps, setKimiClientDeps } from '../../../src/renderer/client/client/deps';
import { startKimiClient } from '../../../src/renderer/client/client';
import { buildPromptContent, skillArgsForSubmit } from '../../../src/renderer/client/lib/browserReferenceSubmission';
import {
  hasUnresolvedSessionReferences,
  resolveSessionReferences,
  sessionLogPath,
  sessionMentionCandidates,
  withSessionReferences,
} from '../../../src/renderer/client/lib/sessionReferences';
import { configStore } from '../../../src/renderer/client/stores/config';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { useSessionMentionSearch } from '../../../src/renderer/client/composables';

const APP_WORKSPACE = 'wd_app_0123456789ab';
const API_WORKSPACE = 'wd_api_0123456789ab';
const HOME = '/home/me/.kimi-code';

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

function mention(sessionId: string, title: string): string {
  return serializeMention({ kind: 'session', name: title, path: sessionId });
}

function logPath(workspaceId: string, sessionId: string): string {
  return `${HOME}/sessions/${workspaceId}/${sessionId}/agents/main/wire.jsonl`;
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
        session('tower-chat', { projectId: 'atlas-reader', updatedAt: '2026-01-07T00:00:00.000Z' }),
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
  let stopClient: () => void = () => {};

  afterEach(() => {
    stopClient();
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
    initClientApi(createFakeKimiWebApi({ listSessions, setConfig, getMeta } as never));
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
    stopClient = startKimiClient();
    const signal = new AbortController().signal;

    expect(useSessionMentionSearch().sessionMentionCandidates.value).toEqual([]);
    expect(await useSessionMentionSearch().searchSessionMentions('found', { signal })).toEqual([]);
    expect(listSessions).not.toHaveBeenCalled();

    expect(await configStore().setExperimentalFlag('session_mentions', true)).toBe(true);

    expect(setConfig).toHaveBeenCalledWith({ experimental: { desktop: { session_mentions: true } } });
    expect(localStorage.getItem('kimi-web.session-mentions')).toBeNull();
    expect(useSessionMentionSearch().sessionMentionCandidates.value.map((candidate) => candidate.id)).toEqual(['loaded']);
    expect((await useSessionMentionSearch().searchSessionMentions('found', { signal })).map((candidate) => candidate.id)).toEqual(['found']);
    expect(listSessions).toHaveBeenCalledWith(expect.objectContaining({ query: 'found', localOnly: true, excludeProjectChats: true }), { signal });
  });
});

describe('sessionLogPath', () => {
  it('points at the main agent event log under the Kimi Code home', () => {
    expect(sessionLogPath('/home/me/.kimi-code/', APP_WORKSPACE, 'session_1')).toBe(logPath(APP_WORKSPACE, 'session_1'));
    expect(sessionLogPath('C:\\Users\\me\\.kimi-code', APP_WORKSPACE, 'session_1')).toBe(`C:/Users/me/.kimi-code/sessions/${APP_WORKSPACE}/session_1/agents/main/wire.jsonl`);
  });
});

describe('withSessionReferences', () => {
  const getSession = vi.fn<(sessionId: string, options?: unknown) => Promise<AppSession>>();

  beforeEach(() => {
    configStore().homeDir = HOME;
    sessionsStore().setSessions([
      session('session_1'),
      session('session_9', { workspaceId: API_WORKSPACE }),
      session('remote_loaded', { hostId: 'devbox' }),
    ]);
    initClientApi(createFakeKimiWebApi({ getSession } as unknown as KimiWebApi));
    setKimiClientDeps({ t: (key) => key });
  });

  afterEach(() => {
    configStore().homeDir = '';
    sessionsStore().setSessions([]);
    getSession.mockReset();
    resetClientApi();
    resetKimiClientDeps();
  });

  it('leaves prompts without session mentions untouched', () => {
    const text = 'see [a.ts](src/a.ts) and [deploy](kimi-code://skill/deploy)';
    expect(hasUnresolvedSessionReferences(text)).toBe(false);
    expect(withSessionReferences(text)).toBe(text);
  });

  it('appends one escaped log reference per mentioned session under the server data directory', () => {
    const link = mention('session_1', 'Fix "login" <redirect>');
    const other = mention('session_9', 'Elsewhere');
    const text = `compare ${link} with ${link} and ${other}`;

    expect(hasUnresolvedSessionReferences(text)).toBe(false);
    expect(withSessionReferences(text)).toBe([
      text,
      '',
      '<referenced_sessions>',
      `<session id="session_1" title="Fix &quot;login&quot; &lt;redirect&gt;" log="${logPath(APP_WORKSPACE, 'session_1')}" />`,
      `<session id="session_9" title="Elsewhere" log="${logPath(API_WORKSPACE, 'session_9')}" />`,
      '</referenced_sessions>',
    ].join('\n'));
  });

  it('lists a session mentioned in the arguments of a skill, with or without the composer content', () => {
    const args = `compare with ${mention('session_1', 'Fix login')}`;
    const listed = [
      args,
      '',
      '<referenced_sessions>',
      `<session id="session_1" title="Fix login" log="${logPath(APP_WORKSPACE, 'session_1')}" />`,
      '</referenced_sessions>',
    ].join('\n');
    expect(skillArgsForSubmit(args)).toBe(listed);
    const snapshot = { version: 1, doc: { type: 'doc', content: [{ type: 'paragraph' }] }, attachments: [], attachmentOrder: [] };
    expect(skillArgsForSubmit(args, snapshot as never)).toBe(listed);
  });

  it('leaves the prompt untouched until the server has reported its data directory', () => {
    configStore().homeDir = '';
    const text = `continue ${mention('session_1', 'Fix login')}`;
    expect(withSessionReferences(text)).toBe(text);
  });

  it('looks up a session that is not loaded before listing it', async () => {
    getSession.mockResolvedValue(session('session_old', { workspaceId: API_WORKSPACE }));
    const text = `continue ${mention('session_old', 'Old work')}`;
    expect(hasUnresolvedSessionReferences(text)).toBe(true);
    expect(withSessionReferences(text)).toBe(text);

    await resolveSessionReferences(text);

    expect(getSession).toHaveBeenCalledExactlyOnceWith('session_old', { background: true });
    expect(withSessionReferences(text)).toContain(`<session id="session_old" title="Old work" log="${logPath(API_WORKSPACE, 'session_old')}" />`);
  });

  it('looks an unloaded session up again before each send and drops it once it is gone', async () => {
    getSession.mockResolvedValueOnce(session('session_deleted_later', { workspaceId: API_WORKSPACE }));
    const text = `continue ${mention('session_deleted_later', 'Old work')}`;
    await resolveSessionReferences(text);
    expect(withSessionReferences(text)).toContain('id="session_deleted_later"');

    getSession.mockRejectedValueOnce(new Error('session not found'));
    expect(hasUnresolvedSessionReferences(text)).toBe(true);
    await resolveSessionReferences(text);

    expect(getSession).toHaveBeenCalledTimes(2);
    expect(withSessionReferences(text)).toBe(text);
  });

  it('leaves out sessions on a remote host and retries sessions it could not fetch', async () => {
    getSession.mockImplementation(async (id) => {
      if (id === 'remote_fetched') return session('remote_fetched', { hostId: 'devbox' });
      throw new Error('session not found');
    });
    const text = [
      mention('remote_loaded', 'Loaded remote'),
      mention('remote_fetched', 'Fetched remote'),
      mention('gone', 'Deleted'),
      mention('session_1', 'Here'),
    ].join(' ');

    await resolveSessionReferences(text);

    expect(getSession.mock.calls.map(([id]) => id).toSorted()).toEqual(['gone', 'remote_fetched']);
    const block = withSessionReferences(text).slice(text.length);
    expect(block).toContain('id="session_1"');
    expect(block).not.toMatch(/remote_loaded|remote_fetched|gone/);
    expect(hasUnresolvedSessionReferences(text)).toBe(true);
  });

  it('lists sessions referenced with the earlier <workspaceId>/<sessionId> links', () => {
    const text = 'continue [Old](kimi-code://session/wd_app_0123456789ab/session_1)';
    expect(hasUnresolvedSessionReferences(text)).toBe(false);
    expect(withSessionReferences(text)).toContain(`<session id="session_1" title="Old" log="${logPath(APP_WORKSPACE, 'session_1')}" />`);
  });

  it('adds the references to the text part submitted to the server', () => {
    const parts = buildPromptContent({ text: `continue ${mention('session_1', 'Fix login')}`, attachments: [] });
    expect(parts).toHaveLength(1);
    expect(parts[0]?.type).toBe('text');
    expect(parts[0]?.type === 'text' && parts[0].text).toContain(`log="${logPath(APP_WORKSPACE, 'session_1')}"`);
  });
});
