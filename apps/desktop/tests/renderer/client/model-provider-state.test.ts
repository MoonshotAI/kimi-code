import { computed, effectScope, nextTick, ref, type EffectScope } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DaemonApiError, type AppConfig, type AppModel, type AppProvider, type AppSession } from '../../../src/renderer/core/api';
import type { ActivityState } from '../../../src/renderer/core/client/types';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { resetKimiClientDeps, setKimiClientDeps } from '../../../src/renderer/client/client/deps';
import { useModelProviderState, type UseModelProviderStateDeps } from '../../../src/renderer/client/client/useModelProviderState';
import { configStore } from '../../../src/renderer/client/stores/config';
import { hostsStore } from '../../../src/renderer/client/stores/hosts';
import { modeStore } from '../../../src/renderer/client/stores/mode';
import { modelsStore } from '../../../src/renderer/client/stores/models';
import { promptStore } from '../../../src/renderer/client/stores/prompt';
import { sessionRuntimeStore } from '../../../src/renderer/client/stores/sessionRuntime';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { appSession } from '../../../src/renderer/client/testing/worktreeFixtures';

const logs = vi.hoisted(() => ({ error: vi.fn(), warn: vi.fn() }));

vi.mock('../../../src/renderer/core/lib', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/renderer/core/lib')>();
  return { ...actual, logError: logs.error, logWarn: logs.warn };
});

const EFFORT: AppModel = {
  id: 'corp/effort', provider: 'corp', model: 'effort', maxContextSize: 1, capabilities: ['thinking'],
  supportEfforts: ['low', 'high', 'max'], defaultEffort: 'high',
};
const TOGGLE: AppModel = { id: 'corp/toggle', provider: 'corp', model: 'toggle', maxContextSize: 1, capabilities: ['thinking'] };
const PLAIN: AppModel = { id: 'corp/plain', provider: 'corp', model: 'plain', maxContextSize: 1, capabilities: [] };
const failure = (code: number | undefined, msg = 'boom'): DaemonApiError =>
  new DaemonApiError({ code, msg, requestId: 'r1' });

const scopes: EffectScope[] = [];

function rig(options: { sessions?: AppSession[]; active?: string; api?: Record<string, unknown> } = {}) {
  const activity = ref<ActivityState>('idle');
  const api = {
    listModels: vi.fn(async () => [EFFORT, TOGGLE, PLAIN]),
    listProviders: vi.fn(async () => [] as AppProvider[]),
    activateSkill: vi.fn(async () => ({})),
    ...options.api,
  };
  const deps = {
    api: () => createFakeKimiWebApi(api as never),
    pushOperationFailure: vi.fn(),
    persistSessionProfile: vi.fn(async () => true),
    whenSessionProfileSettled: vi.fn(async () => true),
    savePlanModeToStorage: vi.fn(),
    saveTowerModeToStorage: vi.fn(),
    activity: computed(() => activity.value),
    updateSession: (id: string, update: (session: AppSession) => AppSession) => sessionsStore().updateSession(id, update),
    loadConfig: vi.fn(async () => 'committed' as 'committed' | 'superseded' | 'failed'),
    checkAuth: vi.fn(async () => 'proceed'),
  };
  initClientApi(createFakeKimiWebApi(api as never));
  modelsStore().setModels([EFFORT, TOGGLE, PLAIN]);
  modelsStore().setDefaultModel(EFFORT.id);
  sessionsStore().setSessions(options.sessions ?? []);
  sessionsStore().setActiveSessionId(options.active);
  const scope = effectScope();
  scopes.push(scope);
  const provider = scope.run(() => useModelProviderState(deps as unknown as UseModelProviderStateDeps))!;
  const reported = () => deps.pushOperationFailure.mock.calls.map(([operation]) => operation as string);
  return { activity, api: api as typeof api & Record<string, ReturnType<typeof vi.fn>>, deps, provider, reported };
}

const session = (id: string, model = EFFORT.id): AppSession => appSession({ id, model });
const sessionModel = (id: string) => sessionsStore().sessions.find((entry) => entry.id === id)?.model;

beforeEach(() => {
  setKimiClientDeps({ t: (key) => key });
  logs.error.mockClear();
  logs.warn.mockClear();
});

afterEach(() => {
  for (const scope of scopes.splice(0)) scope.stop();
  modeStore().resetMode();
  modeStore().thinking = undefined;
  modeStore().draftThinkingExplicit = false;
  modeStore().thinkingBySession = {};
  modeStore().pendingThinkingBySession = {};
  configStore().config = null;
  sessionRuntimeStore().unavailableModelBySession = {};
  promptStore().inFlightBySession = {};
  promptStore().optimisticMessagesBySession = {};
  modelsStore().setActiveHost(undefined);
  modelsStore().setModels([]);
  modelsStore().setProviders([]);
  modelsStore().setDraftModel(null);
  modelsStore().setDefaultModel(null);
  modelsStore().$patch({ recentModelIds: [] });
  hostsStore().applySnapshot([]);
  sessionsStore().setSessions([]);
  sessionsStore().setActiveSessionId(undefined);
  resetClientApi();
  resetKimiClientDeps();
});

describe('choosing the model of a new session', () => {
  it('treats the bare name of the current model as no switch and keeps the picked thinking', async () => {
    const { provider } = rig();
    modeStore().thinking = 'max';
    modeStore().draftThinkingExplicit = true;

    expect(await provider.setModel('effort')).toBe(true);
    expect([modeStore().thinking, modeStore().draftThinkingExplicit]).toEqual(['max', true]);

    modeStore().draftThinkingExplicit = false;
    await provider.setModel(EFFORT.id);
    expect(modeStore().draftThinkingExplicit).toBe(false);

    expect(await provider.setModel('toggle')).toBe(true);
    expect([modeStore().thinking, modeStore().draftThinkingExplicit]).toEqual(['on', true]);
    expect(provider.draftModel.value).toBe('toggle');
    expect(modelsStore().recentModelIds.slice(0, 2)).toEqual([TOGGLE.id, EFFORT.id]);
  });

  it('keeps the thinking open to the settings default when the picked model is not in the list', async () => {
    const { provider } = rig();
    modeStore().thinking = 'max';
    modeStore().draftThinkingExplicit = true;

    await provider.setModel('gone');

    expect([modeStore().thinking, modeStore().draftThinkingExplicit]).toEqual(['max', false]);
  });

  it('keeps a picked thinking level until the models are known and drops it when the model cannot use it', async () => {
    const { api, provider } = rig();
    modelsStore().setModels([]);
    provider.setThinking('max');
    api.listModels.mockResolvedValueOnce([]);
    expect(await provider.loadModels()).toBe(true);
    await provider.loadModels();
    expect([modeStore().thinking, modeStore().draftThinkingExplicit]).toEqual(['max', true]);

    provider.setThinking('unknown-level');
    await provider.loadModels();
    expect([modeStore().thinking, modeStore().draftThinkingExplicit]).toEqual(['high', false]);
  });

  it('ends the draft pick once a session is open', async () => {
    const { provider } = rig({ sessions: [session('s1')] });
    provider.setThinking('max');
    sessionsStore().setActiveSessionId('s1');
    await nextTick();

    expect([modeStore().thinking, modeStore().draftThinkingExplicit]).toEqual(['high', false]);
    expect(modeStore().thinkingBySession).toEqual({});
  });
});

describe('switching the model of a session', () => {
  it('writes the model and only a thinking level that changed', async () => {
    const { deps, provider } = rig({ sessions: [session('s1')], active: 's1' });
    modeStore().thinkingBySession = { s1: 'high' };
    await nextTick();

    await provider.setModel(EFFORT.id);
    await provider.setModel(TOGGLE.id);

    expect(deps.persistSessionProfile.mock.calls).toEqual([
      [{ model: EFFORT.id, thinking: undefined }, 's1'],
      [{ model: TOGGLE.id, thinking: 'on' }, 's1'],
    ]);
    expect(modeStore().thinkingBySession).toEqual({ s1: 'on' });
  });

  it('gives a session whose model is gone the default thinking of the new one and marks it usable again', async () => {
    const { deps, provider } = rig({ sessions: [session('s1'), session('s2')], active: 's1' });
    sessionRuntimeStore().unavailableModelBySession = { s1: EFFORT.id, s2: EFFORT.id };
    modeStore().thinking = 'max';
    deps.persistSessionProfile.mockResolvedValueOnce(false);

    expect(await provider.setModel(EFFORT.id)).toBe(false);
    expect(modelsStore().recentModelIds).toEqual([]);
    expect(Object.keys(sessionRuntimeStore().unavailableModelBySession)).toEqual(['s1', 's2']);

    modeStore().thinking = 'max';
    expect(await provider.setModel(EFFORT.id)).toBe(true);
    expect(deps.persistSessionProfile).toHaveBeenLastCalledWith({ model: EFFORT.id, thinking: 'high' }, 's1');
    expect(Object.keys(sessionRuntimeStore().unavailableModelBySession)).toEqual(['s2']);
    expect(modelsStore().recentModelIds).toEqual([EFFORT.id]);
  });

  it('switches the session it is given, not the open one', async () => {
    const { deps, provider } = rig({ sessions: [session('open'), session('other')], active: 'open' });
    modeStore().thinkingBySession = { open: 'low', other: 'max' };

    expect(await provider.setSessionModel('gone', TOGGLE.id)).toBe(false);
    expect(await provider.setSessionModel('other', 'effort')).toBe(true);
    expect(deps.persistSessionProfile).toHaveBeenLastCalledWith({ model: 'effort', thinking: undefined }, 'other');
    expect(await provider.setSessionModel('other', TOGGLE.id)).toBe(true);
    expect(deps.persistSessionProfile).toHaveBeenLastCalledWith({ model: TOGGLE.id, thinking: 'on' }, 'other');
    expect(await provider.setSessionModel('other', TOGGLE.id, 'off')).toBe(true);
    expect(deps.persistSessionProfile).toHaveBeenLastCalledWith({ model: TOGGLE.id, thinking: 'off' }, 'other');

    expect(deps.persistSessionProfile).toHaveBeenCalledTimes(3);
    expect(modeStore().thinkingBySession).toEqual({ open: 'low', other: 'off' });
    expect([sessionModel('open'), sessionModel('other')]).toEqual([EFFORT.id, TOGGLE.id]);
  });

  it('compares with the default model for a session that has none, and remembers only a switch that was saved', async () => {
    const { deps, provider } = rig({ sessions: [session('s1', '')] });
    modeStore().thinkingBySession = { s1: 'max' };
    deps.persistSessionProfile.mockResolvedValueOnce(false);

    expect(await provider.setSessionModel('s1', EFFORT.id)).toBe(false);
    expect(modelsStore().recentModelIds).toEqual([]);
    expect(modeStore().thinkingBySession).toEqual({ s1: 'max' });
    expect(await provider.setSessionModel('s1', TOGGLE.id)).toBe(true);
    expect(modelsStore().recentModelIds.slice(0, 2)).toEqual([TOGGLE.id, EFFORT.id]);
  });
});

describe('thinking level lookups', () => {
  it('reads the default of a model by id or name', () => {
    const { provider } = rig();
    expect([EFFORT.id, 'toggle', PLAIN.id, 'gone', undefined].map((id) => provider.thinkingLevelForModelId(id)))
      .toEqual(['high', 'on', 'off', undefined, undefined]);
  });

  it('prefers the level of the session, then the settings, then the model', () => {
    const { provider } = rig({ sessions: [session('s1')] });
    configStore().config = { thinking: { effort: 'low' } } as AppConfig;
    modeStore().thinkingBySession = { s1: 'max' };

    expect(provider.thinkingLevelForSessionId('s1', EFFORT.id)).toBe('max');
    expect(provider.thinkingLevelForSessionId('s1', TOGGLE.id)).toBe('on');
    expect(provider.thinkingLevelForSessionId('s2', EFFORT.id)).toBe('low');
    expect(provider.thinkingLevelForSessionId(undefined, EFFORT.id)).toBe('low');
    expect(provider.thinkingLevelForSessionId(null, 'gone')).toBeUndefined();
    expect(provider.thinkingLevelForSessionId('s1', undefined)).toBeUndefined();
  });

  it('sends the picked level for a prompt without a session or with an unknown model', () => {
    const { provider } = rig({ sessions: [session('s1')] });
    modeStore().thinking = 'low';
    modeStore().thinkingBySession = { s1: 'max' };

    expect(provider.resolveThinkingForPrompt(null, undefined)).toBe('low');
    expect(provider.resolveThinkingForPrompt(undefined, undefined)).toBe('low');
    expect(provider.resolveThinkingForPrompt('s1', 'gone')).toBe('low');
    expect(provider.resolveThinkingForPrompt('s1', EFFORT.id)).toBe('max');
  });
});

describe('activating a skill', () => {
  const bubbles = (sid = 's1') => promptStore().optimisticMessagesBySession[sid] ?? [];
  const inFlight = (sid = 's1') => promptStore().inFlightBySession[sid];

  it('needs a session', async () => {
    const { api, provider } = rig({ sessions: [session('s1')] });
    expect(await provider.activateSkill('review')).toBe(false);
    expect(api.activateSkill).not.toHaveBeenCalled();
  });

  it('shows the skill as typed until the server echoes it', async () => {
    const { api, provider } = rig({ sessions: [session('s1'), session('s2')], active: 's1' });
    const answer = Promise.withResolvers<object>();
    api.activateSkill.mockReturnValueOnce(answer.promise);

    const activating = provider.activateSkill('review', undefined, undefined, 's2', { skillPath: '/skills/review' });
    await vi.waitFor(() => expect(api.activateSkill).toHaveBeenCalledOnce());

    expect([inFlight('s2'), inFlight('s1')]).toEqual([true, undefined]);
    expect(bubbles('s2')).toMatchObject([{
      sessionId: 's2',
      role: 'user',
      content: [{ type: 'text', text: '/review' }],
      metadata: {
        'kimiWeb.optimisticUserMessage': true,
        origin: { kind: 'skill_activation', skillName: 'review', skillPath: '/skills/review' },
      },
    }]);
    expect(bubbles('s2')[0]?.metadata).not.toHaveProperty('kimiWeb.composerSnapshot');
    answer.resolve({});
    expect(await activating).toBe(true);
    expect([inFlight('s2'), bubbles('s2').length]).toEqual([false, 1]);
  });

  it.each([
    { name: 'the session is busy', busy: (r: ReturnType<typeof rig>) => { r.activity.value = 'running'; }, flight: undefined },
    { name: 'another message is being sent', busy: () => promptStore().setInFlight('s1', true), flight: true },
  ])('adds no bubble of its own and leaves the sending state alone when $name', async ({ busy, flight }) => {
    const r = rig({ sessions: [session('s1')], active: 's1' });
    busy(r);
    expect(await r.provider.activateSkill('review')).toBe(true);
    expect([bubbles(), inFlight()]).toEqual([[], flight]);

    r.api.activateSkill.mockRejectedValueOnce(failure(50001));
    expect(await r.provider.activateSkill('review')).toBe(false);
    expect([r.reported(), inFlight()]).toEqual([['activateSkill'], flight]);
  });

  it('takes the bubble back and says why when the server refuses', async () => {
    const { api, provider, reported } = rig({ sessions: [session('s1')], active: 's1' });
    api.activateSkill.mockRejectedValueOnce(failure(50001));

    expect(await provider.activateSkill('review')).toBe(false);
    expect([bubbles(), inFlight(), reported()]).toEqual([[], false, ['activateSkill']]);
  });

  it('keeps plan mode armed and does not report again when it could not be saved', async () => {
    const { api, deps, provider, reported } = rig({ sessions: [session('s1')], active: 's1' });
    modeStore().planArmedBySession = { s1: true };
    deps.persistSessionProfile.mockResolvedValueOnce(false);

    expect(await provider.activateSkill('review')).toBe(false);

    expect(modeStore().planArmedBySession).toEqual({ s1: true });
    expect(modeStore().planModeBySession['s1']).toBeUndefined();
    expect(api.activateSkill).not.toHaveBeenCalled();
    expect([bubbles(), inFlight(), reported()]).toEqual([[], false, []]);
  });
});

describe('managing providers', () => {
  const RESULT = { providers: [], modelsImported: 2 };
  const MUTATIONS = [
    { method: 'addProvider', run: (p: Provider) => p.addProvider({} as never), ok: null },
    { method: 'updateProvider', run: (p: Provider) => p.updateProvider('corp', {} as never), ok: null },
    { method: 'importCatalogProvider', run: (p: Provider) => p.importCatalogProvider({} as never), ok: null },
    { method: 'importCustomRegistry', run: (p: Provider) => p.importCustomRegistry({} as never), ok: RESULT },
  ];
  type Provider = ReturnType<typeof useModelProviderState>;

  it.each(MUTATIONS)('$method reloads the lists and the sign-in state, or returns the reason it failed', async ({ method, run, ok }) => {
    const { api, deps, provider } = rig({ api: { [method]: vi.fn(async () => RESULT) } });
    expect(await run(provider)).toEqual(ok);
    for (const reload of [api.listProviders, api.listModels, deps.loadConfig, deps.checkAuth]) expect(reload).toHaveBeenCalledOnce();

    api[method]!.mockRejectedValueOnce(failure(40001, 'bad key'));
    expect(await run(provider)).toBe('bad key');
    api[method]!.mockRejectedValueOnce('offline');
    expect(await run(provider)).toBe('offline');
    expect(deps.checkAuth).toHaveBeenCalledOnce();
    expect(logs.error).toHaveBeenLastCalledWith(`[kimi-code] operation failed: ${method}`, 'offline');
  });

  it('returns what deleting a provider changed, or reports the failure', async () => {
    const result = { deleted: true };
    const { api, deps, provider, reported } = rig({ api: { deleteProvider: vi.fn(async () => result) } });
    expect(await provider.deleteProvider('corp')).toBe(result);
    expect(deps.checkAuth).toHaveBeenCalledOnce();

    api['deleteProvider']!.mockRejectedValueOnce(failure(50001));
    expect(await provider.deleteProvider('corp')).toBeNull();
    expect(reported()).toEqual(['deleteProvider']);
  });

  it('reports lists that could not be loaded and keeps the ones it has', async () => {
    const { api, provider, reported } = rig();
    const error = failure(50001);
    const onError = vi.fn();
    modelsStore().setProviders([{ id: 'corp' } as AppProvider]);
    api.listModels.mockRejectedValueOnce(error);
    api.listProviders.mockRejectedValueOnce(error);

    expect(await provider.loadModels(onError)).toBe(false);
    await provider.loadProviders();

    expect(onError).toHaveBeenCalledExactlyOnceWith(error);
    expect(reported()).toEqual(['loadModels', 'loadProviders']);
    expect(provider.models.value).toHaveLength(3);
    expect(provider.providers.value).toEqual([{ id: 'corp' }]);
    await provider.loadProviders();
    expect(provider.providers.value).toEqual([]);
  });

  it('opens the details of the asked provider and lets the caller handle a failure', async () => {
    const { api, provider } = rig({ api: { getProvider: vi.fn(async (id: string) => ({ id })) } });
    expect(await provider.getProvider('corp')).toEqual({ id: 'corp' });
    api['getProvider']!.mockRejectedValueOnce(failure(50001));
    await expect(provider.getProvider('corp')).rejects.toThrow('boom');
  });

  it.each([
    { name: 'this machine', host: undefined },
    { name: 'a remote machine', host: 'dev' },
  ])('notifies again when a provider on $name fails after it had changed in between', async ({ host }) => {
    const failed = { changed: [], unchanged: [], failed: [{ provider: 'corp', reason: 'expired' }] };
    const changed = { changed: [{ providerId: 'corp' }], unchanged: [], failed: [] };
    const refreshAllProviders = vi.fn(async (): Promise<unknown> => failed);
    const remote = { refreshAllProviders, listModels: async () => [], listProviders: async () => [], getConfig: async () => ({}), getAuth: async () => ({ modelsReady: true, providersCount: 1 }) };
    const { provider, reported } = rig({ api: host === undefined ? { refreshAllProviders } : { deviceApi: () => remote } });
    if (host !== undefined) {
      hostsStore().applySnapshot([{ id: host, host: 'dev.example.test', status: 'ready' }]);
      modelsStore().setActiveHost(host);
    }

    await provider.refreshAllProviders();
    await provider.refreshAllProviders();
    expect(reported()).toHaveLength(1);
    refreshAllProviders.mockResolvedValueOnce(changed);
    await provider.refreshAllProviders();
    await provider.refreshAllProviders();
    expect(reported()).toHaveLength(2);

    refreshAllProviders.mockRejectedValueOnce(failure(50001));
    await provider.refreshAllProviders();
    expect(reported()).toHaveLength(3);
  });

  it('reports a provider that could not be refreshed at all', async () => {
    const { deps, provider, reported } = rig({ api: { refreshProvider: vi.fn(async () => { throw failure(50001); }) } });
    await provider.refreshProvider('corp');
    expect(reported()).toEqual(['refreshProvider']);
    expect(deps.checkAuth).not.toHaveBeenCalled();
  });

  it('binds an in-flight refreshAllProviders failure to the session active when the refresh started', async () => {
    let rejectRefresh!: (reason: unknown) => void;
    const refreshAllProviders = vi.fn(
      () => new Promise<never>((_, reject) => {
        rejectRefresh = reject;
      }),
    );
    const s1 = { ...session('s1'), title: 'Origin SSH session' };
    const s2 = { ...session('s2'), title: 'Switched session' };
    const { deps, provider } = rig({ sessions: [s1, s2], active: 's1', api: { refreshAllProviders } });

    const pending = provider.refreshAllProviders();
    sessionsStore().setActiveSessionId('s2');
    const err = failure(50400, 'timed out');
    rejectRefresh(err);
    await pending;

    expect(deps.pushOperationFailure).toHaveBeenCalledWith('refreshAllProviders', err, {
      sessionId: 's1',
      sessionTitle: 'Origin SSH session',
    });
  });
});

describe('signing in', () => {
  const clean = { changed: [{ providerId: 'kimi' }], unchanged: [], failed: [] };

  it.each([
    { name: 'everything loads', ok: true, arrange: () => {} },
    { name: 'a newer settings load took over', ok: true, arrange: (r: ReturnType<typeof rig>) => r.deps.loadConfig.mockResolvedValue('superseded') },
    { name: 'the models do not load', ok: false, arrange: (r: ReturnType<typeof rig>) => r.api.listModels.mockRejectedValue(failure(50001)) },
    { name: 'the settings do not load', ok: false, arrange: (r: ReturnType<typeof rig>) => r.deps.loadConfig.mockResolvedValue('failed') },
    { name: 'the account is still signed out', ok: false, arrange: (r: ReturnType<typeof rig>) => r.deps.checkAuth.mockResolvedValue('login') },
  ])('says whether the account models are ready when $name', async ({ ok, arrange }) => {
    const r = rig({ api: { refreshOAuthProviderModels: vi.fn(async () => clean) } });
    arrange(r);
    expect(await r.provider.refreshOAuthProviderModels()).toEqual({ ok, failed: [], changed: clean.changed });
  });

  it('returns the providers that failed to refresh without loading anything', async () => {
    const failed = [{ provider: 'kimi', reason: 'expired' }];
    const refreshOAuthProviderModels = vi.fn(async () => ({ ...clean, failed }));
    const { api, provider } = rig({ api: { refreshOAuthProviderModels } });
    expect(await provider.refreshOAuthProviderModels()).toEqual({ ok: false, failed, changed: clean.changed });
    refreshOAuthProviderModels.mockRejectedValueOnce(failure(50001));
    expect(await provider.refreshOAuthProviderModels()).toEqual({ ok: false, failed: [], changed: [] });
    expect(api.listModels).not.toHaveBeenCalled();
  });

  it('tells a server without a provider catalog from one that failed', async () => {
    const listCatalogProviders = vi.fn(async (): Promise<unknown> => [{ id: 'corp' }]);
    const { provider } = rig({ api: { listCatalogProviders } });
    expect(await provider.loadCatalogProviders()).toEqual({ kind: 'ok', items: [{ id: 'corp' }] });
    listCatalogProviders.mockRejectedValueOnce(failure(undefined));
    expect(await provider.loadCatalogProviders()).toEqual({ kind: 'unsupported' });
    expect(logs.error).not.toHaveBeenCalled();
    for (const error of [failure(50001), new Error('offline')]) {
      listCatalogProviders.mockRejectedValueOnce(error);
      expect(await provider.loadCatalogProviders()).toEqual({ kind: 'error' });
    }
    expect(logs.error).toHaveBeenCalledTimes(2);
  });

  it('passes the sign-in steps through and turns their failures into answers', async () => {
    const api = {
      startOAuthLogin: vi.fn(async (region?: string): Promise<unknown> => ({ flowId: 'f1', region })),
      pollOAuthLogin: vi.fn(async (): Promise<unknown> => ({ flowId: 'f1', status: 'denied' })),
      cancelOAuthLogin: vi.fn(async () => undefined),
      getOAuthRegion: vi.fn(async () => 'mainland-cn'),
      getUsage: vi.fn(async (): Promise<unknown> => ({ kind: 'ok' })),
    };
    const { provider, reported } = rig({ api });
    expect(await provider.startOAuthLogin('mainland-cn')).toEqual({ flowId: 'f1', region: 'mainland-cn' });
    expect(await provider.pollOAuthLogin()).toEqual({ flowId: 'f1', status: 'denied' });
    expect(await provider.getOAuthRegion()).toBe('mainland-cn');
    expect(await provider.getUsage()).toEqual({ kind: 'ok' });

    api.startOAuthLogin.mockRejectedValueOnce(failure(50001, 'no network')).mockRejectedValueOnce('offline');
    expect(await provider.startOAuthLogin()).toEqual({ error: 'no network' });
    expect(await provider.startOAuthLogin()).toEqual({ error: 'offline' });
    api.getUsage.mockRejectedValueOnce(failure(50001, 'no network')).mockRejectedValueOnce('offline');
    expect(await provider.getUsage()).toEqual({ kind: 'error', message: 'no network' });
    expect(await provider.getUsage()).toEqual({ kind: 'error', message: 'offline' });
    api.pollOAuthLogin.mockRejectedValueOnce(failure(50001));
    expect(await provider.pollOAuthLogin()).toBeNull();
    expect(logs.warn).toHaveBeenCalledOnce();
    api.cancelOAuthLogin.mockRejectedValueOnce(failure(50001));
    await expect(provider.cancelOAuthLogin()).resolves.toBeUndefined();
    expect(api.cancelOAuthLogin).toHaveBeenCalledOnce();
    expect(reported()).toEqual([]);
  });
});
