import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SyncDescriptor } from '#/_base/di/descriptors';
import { DisposableStore } from '#/_base/di/lifecycle';
import { TestInstantiationService } from '#/_base/di/test';
import { ILogService } from '#/_base/log/log';
import { IAgentEnvironmentService } from '#/agent/environmentBinding/agentEnvironment';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { AgentToolRegistryService } from '#/agent/toolRegistry/toolRegistryService';
import { IAgentIdentity } from '#/app/agentIdentity/agentIdentity';
import { IBuiltinAgentProfileLoader } from '#/app/agentProfileCatalog/builtinAgentProfileLoader';
import { IManagedPolicyService } from '#/app/managedPolicy/managedPolicy';
import { IPluginService } from '#/features/plugin/app/plugin';
import { ISessionNotify } from '#/features/notify/sessionNotify';
import { ISessionToolPolicyGate } from '#/session/sessionToolPolicyGate/sessionToolPolicyGate';
import { stubLog } from '../../_base/log/stubs';
import { stubAgentIdentity } from '../../app/agentIdentity/stubs';
import { stubManagedPolicyService } from '../../app/managedPolicy/stubs';
import { stubPluginService } from '../../features/plugin/app/stubs';
import { fakeEnvironment, stubAgentEnvironment } from '../../environment/stubs';
import { Event } from '#/_base/event';
import { IAgentProfileService } from '#/agent/profile/profile';
import type {
  EffectiveProfileReader,
  ProfileBindingSnapshot,
  ProfileServiceOptions,
  ProfileUpdateData,
} from '#/agent/profile/profile';
import { IAgentLoopService } from '#/agent/loop/loop';
import { AgentProfileService } from '#/agent/profile/profileService';
import {
  ConfigUpdate,
  EMPTY_LOOP_PROFILE,
  ProfileBind,
  reduceLoopActiveTools,
  reduceLoopConfigUpdate,
} from '#/agent/profile/profileOps';
import { restoreLoopJournal, type LoopJournalSnapshot } from '#/agent/loop/journal';
import { IWireService } from '#/wire/wire';
import {
  DEFAULT_AGENT_PROFILE_NAME,
  type EnvironmentDisclosureSnapshot,
} from '#/app/agentProfileCatalog/agentProfileCatalog';
import { IAgentAgentsMdReminderService } from '#/agent/agentsMdReminder/agentsMdReminder';
import { ISessionAgentProfileCatalog } from '#/session/sessionAgentProfileCatalog/sessionAgentProfileCatalog';
import { ISessionSnapshotService } from '#/session/sessionSnapshot/sessionSnapshot';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IConfigService } from '#/app/config/config';
import { IProviderDiscoveryService } from '#/features/providerCatalog/config/discovery';
import { type Model } from '#/features/providerCatalog/catalog/model/catalog';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { IAgentScopeContext, makeAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentStateService } from '#/agent/state/agentState';
import { AgentStateService } from '#/agent/state/agentStateService';
import { IHostEnvironment } from '#/os/interface/hostEnvironment';
import { IHostFileSystem } from '#/os/interface/hostFileSystem';
import { AppendLogStore } from '#/persistence/backends/node-fs/appendLogStore';
import { InMemoryStorageService } from '#/persistence/backends/memory/inMemoryStorageService';
import { IAppendLogStore } from '#/persistence/interface/appendLogStore';
import { IFileSystemStorageService } from '#/persistence/interface/storage';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { ISessionSkillCatalog } from '#/features/skill/session/skillCatalog';
import { ISessionInstructionsProvider } from '#/session/sessionInstructions/instructionsProvider';
import { ISessionToolPolicy } from '#/session/sessionToolPolicy/sessionToolPolicy';
import { ISessionWorkspaceContext } from '#/session/workspaceContext/workspaceContext';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { AGENT_WIRE_RECORD_KEY, type WireRecord } from '#/wire/record';

import {
  registerTestAgentWire,
  registerTestEventDispatcher,
  testWireScope,
} from '../../wire/stubs';
import { stubProviderDiscovery, type StubProviderDiscovery } from '../../stubs';
import {
  InMemoryWireRecordPersistence,
  appService,
  createTestAgent,
  hostEnvironmentServices,
  modelProviderServices,
  openTestAgent,
} from '../../harness';
import {
  IProviderCatalogService,
  ProviderCatalogService,
} from '#/features/providerCatalog/catalog/providerCatalogService';

const SCOPE = 'wire';
const KEY = 'profile-test';

function createTelemetryStub(): ITelemetryService {
  return {
    _serviceBrand: undefined,
    track2: () => undefined,
    setContext: () => undefined,
    getContext: () => ({}),
  } as unknown as ITelemetryService;
}

function createConfigStub(): IConfigService {
  return {
    _serviceBrand: undefined,
    onDidSectionChange: () => ({ dispose: () => {} }),
    get: ((key: string) => configValues[key]) as unknown as IConfigService['get'],
  } as unknown as IConfigService;
}

function createTestModel(
  options: {
    readonly id?: string;
    readonly protocol?: Model['protocol'];
    readonly providerType?: string;
  } = {},
): Model {
  const providerType = options.providerType;
  return {
    id: options.id ?? 'kimi-code',
    aliases: [],
    protocol: options.protocol ?? 'openai',
    spec: {
      provider: providerType ?? options.protocol ?? 'openai',
      name: 'kimi-for-coding',
      capability: {
        image_in: false,
        video_in: false,
        audio_in: false,
        thinking: true,
        tool_use: false,
      },
      thinking: {
        supportEfforts: providerType === 'kimi' ? ['low', 'medium', 'high', 'max'] : undefined,
        defaultEffort: providerType === 'kimi' ? 'high' : undefined,
        alwaysThinking: false,
      },
      maxContextSize: 1000,
    },
    endpoint: { baseUrl: 'https://example.test/v1', headers: {} },
    providerType,
    providerName: 'kimi',
  };
}

class TestProviderCatalog extends ProviderCatalogService {
  constructor(private readonly models: Readonly<Record<string, Model>>) {
    super();
  }

  override get(id: string): Model {
    const model = this.models[id];
    if (model === undefined) throw new Error(`Unknown model: ${id}`);
    return model;
  }
}

function createModelCatalogStub(models: Readonly<Record<string, Model>> = {}): IProviderCatalogService {
  return new TestProviderCatalog(models);
}

function stubUnused<T>(): T {
  return { _serviceBrand: undefined } as unknown as T;
}

function createSessionContextStub(): ISessionContext {
  return {
    _serviceBrand: undefined,
    sessionId: 'session-test',
    workspaceId: 'workspace-test',
    sessionDir: '/tmp/session-test',
    metaScope: 'sessions/workspace-test/session-test',
    cwd: '/tmp',
    scope: (subKey?: string) =>
      subKey === undefined || subKey.length === 0
        ? 'sessions/workspace-test/session-test'
        : `sessions/workspace-test/session-test/${subKey}`,
  };
}

class TestLoopProfileReader implements EffectiveProfileReader {
  snapshot: LoopJournalSnapshot = restoreLoopJournal([]);
  private records: WireRecord[] = [];

  constructor(
    private readonly profile: IAgentProfileService,
    private readonly dispatcher: IEventDispatcher,
  ) {}

  configure(options: ProfileServiceOptions): void {
    this.profile.configure(options);
  }

  prepareDefault(snapshot: ProfileBindingSnapshot): ProfileBindingSnapshot {
    return this.profile.applyBindingSnapshot(snapshot);
  }

  update(changed: ProfileUpdateData): void {
    const plan = this.profile.prepareUpdate(changed, this.snapshot.profile);
    let profile = this.snapshot.profile ?? EMPTY_LOOP_PROFILE;
    if (plan.config !== undefined) {
      const event = new ConfigUpdate(plan.config);
      void this.dispatcher.dispatch(event);
      this.records.push(event.serialize());
      profile = reduceLoopConfigUpdate(profile, plan.config);
    }
    if (plan.tools !== undefined) {
      void this.dispatcher.dispatch(plan.tools);
      this.records.push(plan.tools.serialize());
      profile = reduceLoopActiveTools(profile, 'names' in plan.tools ? plan.tools.names : undefined);
    }
    this.snapshot = {
      ...this.snapshot,
      profile,
      input: {
        ...this.snapshot.input,
        profile: { systemPrompt: profile.systemPrompt, tools: [] },
      },
    };
    if (plan.config !== undefined) {
      const { activeToolNames: _activeToolNames, ...configChanged } = changed;
      this.profile.afterConfigDispatch(configChanged, this.snapshot.profile);
    }
  }

  applyBindingSnapshot(snapshot: ProfileBindingSnapshot): ProfileBindingSnapshot {
    const event = new ProfileBind({
      agentId: 'test-agent',
      modelAlias: snapshot.modelAlias,
      profileName: snapshot.profileName,
      thinkingEffort: snapshot.thinkingLevel as never,
      systemPrompt: snapshot.systemPrompt,
      environmentDisclosure: snapshot.environmentDisclosure,
      renderGeneration: snapshot.renderGeneration,
      agentsMdPaths: snapshot.agentsMdPaths,
      activeToolNames: snapshot.activeToolNames,
      disallowedTools: snapshot.disallowedTools ?? [],
      subagents: snapshot.subagents,
    });
    void this.dispatcher.dispatch(event);
    this.records.push(event.serialize());
    this.snapshot = restoreLoopJournal(this.records);
    return this.snapshot.profile!;
  }

  restore(records: readonly WireRecord[]): void {
    this.records = [...records];
    this.snapshot = restoreLoopJournal(this.records);
  }

  data() { return this.profile.data(this.snapshot.profile ?? EMPTY_LOOP_PROFILE); }
  getEffectiveThinkingLevel() { return this.profile.getEffectiveThinkingLevel(this.snapshot.profile); }
  resolveModelContext() { return this.profile.resolveModelContext(this.snapshot.profile); }
  resolveRequestParams() { return this.profile.resolveRequestParams(this.snapshot.profile); }
  getModelCapabilities() { return this.data().modelCapabilities; }
  getModelProviderType(alias?: string) { return this.profile.getModelProviderType(alias, this.snapshot.profile); }
  getMaxOutputSize() { return this.profile.getMaxOutputSize(this.snapshot.profile); }
  hasModel() { return this.profile.hasModel(this.snapshot.profile); }
  isRunnable() { return this.profile.isRunnable(this.snapshot.profile); }
  hasProvider() { return this.profile.hasProvider(this.snapshot.profile); }
  getModel() { return this.profile.getModel(this.snapshot.profile); }
  getSystemPrompt() { return this.profile.getSystemPrompt(this.snapshot.profile); }
  getActiveToolNames() { return this.data().activeToolNames; }
  getAgentsMdWarning() { return this.profile.getAgentsMdWarning(); }
  getManagedFallbackWarnings() { return this.profile.getManagedFallbackWarnings(); }
  republishStatus(): void { this.profile.republishStatus(this.snapshot.profile); }
}

const readers = new WeakMap<IAgentStateService, TestLoopProfileReader>();
const dispatchReaders = new WeakMap<IEventDispatcher, TestLoopProfileReader>();

let disposables: DisposableStore;
let ix: TestInstantiationService;
let log: IAppendLogStore;
let dispatcher: IEventDispatcher;
let agentState: IAgentStateService;
let svc: TestLoopProfileReader;
let configValues: Record<string, unknown>;
let modelCatalog: IProviderCatalogService;
let discovery: StubProviderDiscovery;

function buildHost(key: string): {
  ix: TestInstantiationService;
  dispatcher: IEventDispatcher;
  svc: TestLoopProfileReader;
  log: IAppendLogStore;
  agentState: IAgentStateService;
} {
  const host = disposables.add(new TestInstantiationService());
  host.set(ILogService, stubLog());
  host.set(IManagedPolicyService, stubManagedPolicyService());
  host.set(IAgentIdentity, stubAgentIdentity());
  host.set(IPluginService, stubPluginService({ sessionStarts: [] }));
  host.set(ISessionNotify, { _serviceBrand: undefined, ready: Promise.resolve(), enabled: false });
  host.set(ISessionToolPolicyGate, { _serviceBrand: undefined, disabledTools: [], onDidChange: Event.None as Event<void> });
  host.set(IAgentToolRegistryService, new AgentToolRegistryService());
  host.set(IAgentEnvironmentService, stubAgentEnvironment(fakeEnvironment('local', 'profile')));
  host.stub(IFileSystemStorageService, new InMemoryStorageService());
  host.set(IAppendLogStore, new SyncDescriptor(AppendLogStore));
  host.stub(ITelemetryService, createTelemetryStub());
  host.stub(IAgentScopeContext, makeAgentScopeContext({ agentId: 'main', agentScope: '' }));
  host.stub(IConfigService, createConfigStub());
  host.stub(IProviderCatalogService, modelCatalog);
  host.stub(IHostEnvironment, stubUnused());
  host.stub(IHostFileSystem, stubUnused());
  host.stub(IBootstrapService, stubUnused());
  host.stub(ISessionContext, createSessionContextStub());
  host.stub(ISessionWorkspaceContext, stubUnused());
  host.stub(ISessionAgentProfileCatalog, {
    _serviceBrand: undefined,
    ready: Promise.resolve(),
    get: () => undefined,
    getDefault: () => {
      throw new Error('catalog resolution is not exercised');
    },
    list: () => [],
    load: async () => {},
    reload: async () => {},
    onDidChange: () => ({ dispose: () => {} }),
  });
  host.set(IBuiltinAgentProfileLoader, host.get(ISessionAgentProfileCatalog));
  host.stub(ISessionSkillCatalog, {
    _serviceBrand: undefined,
    onDidChange: () => ({ dispose: () => {} }),
  });
  host.stub(ISessionInstructionsProvider, {
    _serviceBrand: undefined,
    ready: Promise.resolve(),
    agentsMd: undefined,
    agentsMdWarning: undefined,
    agentsMdPaths: undefined,
    onDidChange: Event.None as ISessionInstructionsProvider['onDidChange'],
  } satisfies ISessionInstructionsProvider);
  host.stub(IAgentAgentsMdReminderService, {
    _serviceBrand: undefined,
    seedInjected: () => {},
  });
  host.stub(ISessionToolPolicy, {
    _serviceBrand: undefined,
    ready: Promise.resolve(),
    onDidChange: () => ({ dispose: () => {} }),
    disabledTools: () => [],
    setDisabledTools: () => Promise.resolve(),
  });
  host.stub(ISessionSnapshotService, {
    _serviceBrand: undefined,
    ready: Promise.resolve(),
    get: async () => undefined,
    initializeOnce: async (_key, initializer) => initializer(),
  });
  host.stub(IProviderDiscoveryService, discovery);
  host.set(IAgentStateService, new AgentStateService());
  host.set(IAgentProfileService, new SyncDescriptor(AgentProfileService));
  registerTestAgentWire(host, testWireScope(SCOPE, key), {
    log: host.get(IAppendLogStore),
  });
  const dispatcher = registerTestEventDispatcher(host);
  const agentState = host.get(IAgentStateService);
  const reader = new TestLoopProfileReader(host.get(IAgentProfileService), dispatcher);
  readers.set(agentState, reader);
  dispatchReaders.set(dispatcher, reader);
  return {
    agentState,
    ix: host,
    dispatcher,
    svc: reader,
    log: host.get(IAppendLogStore),
  };
}

beforeEach(() => {
  disposables = new DisposableStore();
  configValues = {};
  modelCatalog = createModelCatalogStub();
  discovery = stubProviderDiscovery();
  const host = buildHost(KEY);
  ix = host.ix;
  dispatcher = host.dispatcher;
  agentState = host.agentState;
  svc = host.svc;
  log = host.log;
});

const realAgents: Array<ReturnType<typeof createTestAgent>> = [];

afterEach(async () => {
  for (const ctx of realAgents.splice(0)) await ctx.dispose();
  disposables.dispose();
});

async function restoreTestEventDispatcher(
  dispatcher: IEventDispatcher,
  _log: IAppendLogStore,
  _scope: string,
  records: readonly WireRecord[],
): Promise<void> {
  dispatchReaders.get(dispatcher)?.restore(records);
}

async function readRecords(key = KEY): Promise<WireRecord[]> {
  await dispatcher.flush();
  const out: WireRecord[] = [];
  for await (const record of log.read<WireRecord>(testWireScope(SCOPE, key), AGENT_WIRE_RECORD_KEY)) {
    out.push(record);
  }
  return out;
}

function modelOf(target: IAgentStateService) {
  return readers.get(target)?.snapshot.profile ?? EMPTY_LOOP_PROFILE;
}

function activeToolsOf(target: IAgentStateService) {
  return readers.get(target)?.snapshot.profile?.activeToolNames;
}

describe('AgentProfileService (wire-backed config.update)', () => {
  it('update persists a flat config.update record and resolves thinkingLevel as wire thinkingEffort at the call site', async () => {
    svc.update({ profileName: DEFAULT_AGENT_PROFILE_NAME, systemPrompt: 'You are helpful.' });
    svc.update({ thinkingLevel: 'on' });

    const model = modelOf(agentState);
    expect(model.profileName).toBe(DEFAULT_AGENT_PROFILE_NAME);
    expect(model.systemPrompt).toBe('You are helpful.');
    expect(model.thinkingLevel).toBe('on');
    expect(svc.getSystemPrompt()).toBe('You are helpful.');

    const records = await readRecords();
    expect(records).toEqual([
      {
        type: 'config.update',
        agentId: 'test-agent',
        profileName: DEFAULT_AGENT_PROFILE_NAME,
        systemPrompt: 'You are helpful.',
        time: expect.any(Number),
      },
      { type: 'config.update', agentId: 'test-agent', thinkingEffort: 'on', time: expect.any(Number) },
    ]);
    expect(records.every((record) => 'payload' in record === false)).toBe(true);
  });

  it('re-dispatching an equal config is a no-op on the model (same reference)', () => {
    svc.update({ profileName: DEFAULT_AGENT_PROFILE_NAME });
    const before = modelOf(agentState);
    svc.update({ profileName: DEFAULT_AGENT_PROFILE_NAME });
    expect(modelOf(agentState)).toBe(before);
  });

  it('persists and replays an allowlist reset to unrestricted', async () => {
    svc.applyBindingSnapshot({
      profileName: 'restricted',
      thinkingLevel: 'off',
      systemPrompt: 'restricted',
      activeToolNames: ['Read'],
    });
    svc.applyBindingSnapshot({
      profileName: 'unrestricted',
      thinkingLevel: 'off',
      systemPrompt: 'unrestricted',
      activeToolNames: undefined,
    });
    expect(activeToolsOf(agentState)).toBeUndefined();

    const replay = buildHost('profile-replay-active-tools');
    await restoreTestEventDispatcher(
      replay.dispatcher,
      log,
      testWireScope(SCOPE, KEY),
      await readRecords(),
    );
    expect(activeToolsOf(replay.agentState)).toBeUndefined();
    replay.ix.dispose();
  });

  it('restores the rendered prompt and disclosure snapshot from one bind record', async () => {
    const environment: EnvironmentDisclosureSnapshot = { cwd: '/work' };
    const snapshot = svc.prepareDefault({
      modelAlias: 'kimi-code',
      profileName: 'agent',
      thinkingLevel: 'off',
      systemPrompt: 'rendered prompt',
      environmentDisclosure: environment,
      renderGeneration: 7,
      activeToolNames: undefined,
      disallowedTools: [],
    });
    expect(snapshot.systemPrompt).toBe('rendered prompt');
    expect(await readRecords()).toHaveLength(0);
    await dispatcher.dispatch(new ProfileBind({
      agentId: 'test-agent',
      modelAlias: snapshot.modelAlias,
      profileName: snapshot.profileName,
      thinkingEffort: 'off',
      systemPrompt: snapshot.systemPrompt,
      environmentDisclosure: snapshot.environmentDisclosure,
      renderGeneration: snapshot.renderGeneration,
      agentsMdPaths: snapshot.agentsMdPaths,
      activeToolNames: snapshot.activeToolNames,
      disallowedTools: snapshot.disallowedTools ?? [],
      subagents: snapshot.subagents,
    }));

    const records = await readRecords();
    expect(records.filter((record) => record.type === 'profile.bind')).toEqual([
      expect.objectContaining({
        type: 'profile.bind',
        systemPrompt: 'rendered prompt',
        environmentDisclosure: environment,
        renderGeneration: 7,
      }),
    ]);
    expect(records.filter((record) => record.type === 'config.update')).toHaveLength(0);

    const replay = buildHost('profile-replay-disclosure');
    await restoreTestEventDispatcher(
      replay.dispatcher,
      replay.log,
      testWireScope(SCOPE, 'profile-replay-disclosure'),
      records,
    );
    expect(modelOf(replay.agentState)).toMatchObject({
      systemPrompt: 'rendered prompt',
      environmentDisclosure: environment,
      renderGeneration: 7,
    });
    replay.ix.dispose();
  });

  it('replays a legacy config.update record with an explicit renderGeneration verbatim', async () => {
    const environment: EnvironmentDisclosureSnapshot = { cwd: '/work' };

    const replay = buildHost('profile-replay-legacy-generation');
    await restoreTestEventDispatcher(
      replay.dispatcher,
      replay.log,
      testWireScope(SCOPE, 'profile-replay-legacy-generation'),
      [
        {
          type: 'config.update',
          systemPrompt: 'legacy prompt',
          environmentDisclosure: environment,
          renderGeneration: 100,
          time: 1,
        },
      ],
    );

    expect(modelOf(replay.agentState)).toMatchObject({
      systemPrompt: 'legacy prompt',
      environmentDisclosure: environment,
      renderGeneration: 100,
    });
    replay.ix.dispose();
  });

  it('emitStatusUpdated runs live-only and is silent during replay', async () => {
    let statusEmits = 0;
    svc.configure({
      emitStatusUpdated: () => {
        statusEmits += 1;
      },
    });

    svc.update({ profileName: DEFAULT_AGENT_PROFILE_NAME });
    expect(statusEmits).toBe(1);

    const records = await readRecords();

    const host = buildHost('profile-replay');
    let replayEmits = 0;
    host.svc.configure({
      emitStatusUpdated: () => {
        replayEmits += 1;
      },
    });

    await restoreTestEventDispatcher(
      host.dispatcher,
      host.log,
      testWireScope(SCOPE, 'profile-replay'),
      records,
    );
    expect(modelOf(host.agentState).profileName).toBe(DEFAULT_AGENT_PROFILE_NAME);
    expect(replayEmits).toBe(0);

    const written: WireRecord[] = [];
    for await (const record of host.log.read<WireRecord>(
      testWireScope(SCOPE, 'profile-replay'),
      AGENT_WIRE_RECORD_KEY,
    )) {
      written.push(record);
    }
    expect(written).toEqual([]);
  });

  it('replay rebuilds the resolved thinkingLevel without re-reading config', async () => {
    svc.update({ thinkingLevel: 'on' });
    const records = await readRecords();

    const host = buildHost('profile-replay-thinking');
    await restoreTestEventDispatcher(
      host.dispatcher,
      host.log,
      testWireScope(SCOPE, 'profile-replay-thinking'),
      records,
    );
    expect(modelOf(host.agentState).thinkingLevel).toBe('on');
  });

  it('replays legacy config.update thinkingLevel records', async () => {
    const host = buildHost('profile-replay-legacy-thinking-level');

    await restoreTestEventDispatcher(
      host.dispatcher,
      host.log,
      testWireScope(SCOPE, 'profile-replay-legacy-thinking-level'),
      [{ type: 'config.update', thinkingLevel: 'high' }],
    );

    expect(modelOf(host.agentState).thinkingLevel).toBe('high');
  });

  it('returns the persisted effort when a replayed model alias no longer resolves', async () => {
    const host = buildHost('profile-replay-removed-model');

    await restoreTestEventDispatcher(
      host.dispatcher,
      host.log,
      testWireScope(SCOPE, 'profile-replay-removed-model'),
      [{
        type: 'config.update',
        modelAlias: 'removed-model',
        thinkingEffort: 'high',
      }],
    );

    expect(host.svc.getEffectiveThinkingLevel()).toBe('high');
  });

  describe('when a refresh retires the default model', () => {
    async function createRetiredAgent(persistence = new InMemoryWireRecordPersistence()) {
      const ctx = await openTestAgent(
        { persistence, autoConfigure: false, initialConfig: { defaultModel: 'acme/current' } },
        modelProviderServices(modelCatalog),
        appService(IProviderDiscoveryService, discovery),
      );
      realAgents.push(ctx);
      return ctx;
    }

    beforeEach(() => {
      modelCatalog = createModelCatalogStub({
        'acme/current': createTestModel({ id: 'current' }),
        'acme/next': createTestModel({ id: 'next' }),
        'acme/other': createTestModel({ id: 'other' }),
      });
    });

    it('moves an agent bound to it onto the declared replacement, keeping the effort', async () => {
      const loop = (await createRetiredAgent()).get(IAgentLoopService);
      await loop.setProfile({
        modelAlias: 'acme/current',
        profileName: DEFAULT_AGENT_PROFILE_NAME,
        thinkingLevel: 'high',
        systemPrompt: '',
        disallowedTools: [],
      });

      discovery.retire({ from: 'acme/current', to: 'acme/next' });

      await vi.waitFor(() => expect(loop.getModel()).toBe('acme/next'));
      expect(loop.data().thinkingLevel).toBe('high');
    });

    it('leaves an agent bound to another model alone', async () => {
      const loop = (await createRetiredAgent()).get(IAgentLoopService);
      await loop.setModel('acme/other');

      discovery.retire({ from: 'acme/current', to: 'acme/next' });

      expect(loop.getModel()).toBe('acme/other');
    });

    it('moves an agent restored onto it after the refresh', async () => {
      const persistence = new InMemoryWireRecordPersistence();
      const initial = await createRetiredAgent(persistence);
      await initial.get(IAgentLoopService).setProfile({
        modelAlias: 'acme/current',
        profileName: DEFAULT_AGENT_PROFILE_NAME,
        thinkingLevel: 'high',
        systemPrompt: '',
        disallowedTools: [],
      });
      await initial.get(IWireService).flush();
      await initial.dispose();
      discovery.retired['acme/current'] = 'acme/next';
      const restored = await createRetiredAgent(persistence);

      await restored.restorePersisted();

      expect(restored.get(IAgentLoopService).getModel()).toBe('acme/next');
    });
  });

  it('rejects conflicting config.update thinking aliases during replay', async () => {
    const host = buildHost('profile-replay-conflicting-thinking-aliases');

    await expect(
      restoreTestEventDispatcher(
        host.dispatcher,
        host.log,
        testWireScope(SCOPE, 'profile-replay-conflicting-thinking-aliases'),
        [{ type: 'config.update', thinkingEffort: 'low', thinkingLevel: 'high' }],
      ),
    ).rejects.toMatchObject({
      code: 'profile.thinking_alias_conflict',
      name: 'ProfileError',
    });
  });

  it('applies thinking.keep model override when thinking is enabled', () => {
    modelCatalog = createModelCatalogStub({
      'kimi-code': createTestModel({ providerType: 'kimi' }),
    });
    const host = buildHost('profile-thinking-keep');
    host.svc.configure({ emitStatusUpdated: () => undefined });
    configValues['modelOverrides'] = { temperature: 0.3, thinkingKeep: 'all', stream: false };

    host.svc.update({ modelAlias: 'kimi-code', thinkingLevel: 'high' });

    expect(host.svc.resolveRequestParams()).toEqual({
      protocol: { stream: false },
      model: {
        cacheKey: 'session-test',
        sampling: { temperature: 0.3 },
        thinking: { effort: 'high', keep: 'all' },
      },
    });
  });

  it('omits protocol.stream when unset and rejects a non-boolean modelOverrides.stream', () => {
    modelCatalog = createModelCatalogStub({
      'kimi-code': createTestModel({ providerType: 'kimi' }),
    });
    const host = buildHost('profile-stream-override');
    host.svc.configure({ emitStatusUpdated: () => undefined });
    host.svc.update({ modelAlias: 'kimi-code', thinkingLevel: 'high' });

    configValues['modelOverrides'] = { temperature: 0.3 };
    expect(host.svc.resolveRequestParams()).not.toHaveProperty('protocol');

    configValues['modelOverrides'] = { stream: 'false' };
    expect(() => host.svc.resolveRequestParams()).toThrow(
      expect.objectContaining({
        code: 'config.invalid',
        message: expect.stringContaining('modelOverrides.stream must be a boolean'),
      }),
    );
  });

  it('exposes the provider type of the bound model, or nothing before a model binds', () => {
    modelCatalog = createModelCatalogStub({
      'kimi-code': createTestModel({ providerType: 'kimi' }),
      'claude-code': createTestModel({ id: 'claude-code', protocol: 'anthropic' }),
    });
    const host = buildHost('profile-provider-type');
    host.svc.configure({ emitStatusUpdated: () => undefined });

    expect(host.svc.getModelProviderType()).toBeUndefined();
    host.svc.update({ modelAlias: 'kimi-code' });
    expect(host.svc.getModelProviderType()).toBe('kimi');
    host.svc.update({ modelAlias: 'claude-code' });
    expect(host.svc.getModelProviderType()).toBeUndefined();
    host.svc.update({ modelAlias: 'unknown-model' });
    expect(host.svc.getModelProviderType()).toBeUndefined();
  });

  it('resolves the provider type of another catalog model without rebinding', () => {
    modelCatalog = createModelCatalogStub({
      'kimi-code': createTestModel({ providerType: 'kimi' }),
      'claude-code': createTestModel({ id: 'claude-code', protocol: 'anthropic' }),
    });
    const host = buildHost('profile-provider-type-of-alias');
    host.svc.configure({ emitStatusUpdated: () => undefined });
    host.svc.update({ modelAlias: 'claude-code' });

    expect(host.svc.getModelProviderType('kimi-code')).toBe('kimi');
    expect(host.svc.getModelProviderType('missing-model')).toBeUndefined();
    expect(host.svc.getModel()).toBe('claude-code');
  });

  it('falls back to the configured default model when nothing binds and no alias is given', () => {
    modelCatalog = createModelCatalogStub({
      'kimi-code': createTestModel({ providerType: 'kimi' }),
      'claude-code': createTestModel({ id: 'claude-code', protocol: 'anthropic' }),
    });
    configValues['defaultModel'] = 'kimi-code';
    const host = buildHost('profile-provider-type-default-fallback');
    host.svc.configure({ emitStatusUpdated: () => undefined });

    expect(host.svc.getModelProviderType()).toBe('kimi');
    host.svc.update({ modelAlias: 'claude-code' });
    expect(host.svc.getModelProviderType()).toBeUndefined();
    expect(host.svc.getModelProviderType('kimi-code')).toBe('kimi');
  });

  it('stays undefined when the configured default model resolves outside the kimi set or nowhere', () => {
    modelCatalog = createModelCatalogStub({
      'claude-code': createTestModel({ id: 'claude-code', protocol: 'anthropic' }),
    });
    configValues['defaultModel'] = 'claude-code';
    const host = buildHost('profile-provider-type-default-outside');
    host.svc.configure({ emitStatusUpdated: () => undefined });

    expect(host.svc.getModelProviderType()).toBeUndefined();

    configValues['defaultModel'] = 'missing-model';
    expect(host.svc.getModelProviderType()).toBeUndefined();
  });

  it('uses the resolved Kimi effort instead of the configured default', () => {
    modelCatalog = createModelCatalogStub({
      'kimi-code': createTestModel({ providerType: 'kimi' }),
    });
    const host = buildHost('profile-thinking-effort-resolved');
    host.svc.configure({ emitStatusUpdated: () => undefined });
    configValues['thinking'] = { effort: ' max ' };

    host.svc.update({ modelAlias: 'kimi-code', thinkingLevel: 'high' });

    expect(host.svc.resolveRequestParams()).toEqual({
      model: { cacheKey: 'session-test', thinking: { effort: 'high', keep: 'all' } },
    });
  });

  it('forces the environment Kimi effort instead of the resolved effort', () => {
    modelCatalog = createModelCatalogStub({
      'kimi-code': createTestModel({ providerType: 'kimi' }),
    });
    const host = buildHost('profile-thinking-effort-force');
    host.svc.configure({ emitStatusUpdated: () => undefined });
    configValues['thinking'] = { effort: 'low', forcedEffort: ' max ' };

    host.svc.update({ modelAlias: 'kimi-code', thinkingLevel: 'high' });
    expect(host.svc.data().thinkingLevel).toBe('high');
    expect(modelOf(host.agentState).thinkingLevel).toBe('high');
    expect(host.svc.resolveModelContext().thinkingLevel).toBe('max');

    expect(host.svc.resolveRequestParams()).toEqual({
      model: { cacheKey: 'session-test', thinking: { effort: 'max', keep: 'all' } },
    });
  });

  it('does not leak a forced Kimi effort when switching to a non-Kimi model', () => {
    modelCatalog = createModelCatalogStub({
      'kimi-code': createTestModel({ providerType: 'kimi' }),
      'other-code': createTestModel({ id: 'other-code', protocol: 'anthropic' }),
    });
    const host = buildHost('profile-thinking-effort-force-switch');
    host.svc.configure({ emitStatusUpdated: () => undefined });
    configValues['thinking'] = { forcedEffort: 'max' };

    host.svc.update({ modelAlias: 'kimi-code', thinkingLevel: 'high' });
    expect(host.svc.data().thinkingLevel).toBe('high');
    expect(host.svc.resolveModelContext().thinkingLevel).toBe('max');
    expect(host.svc.resolveRequestParams().model?.thinking?.effort).toBe('max');

    host.svc.update({ modelAlias: 'other-code' });
    expect(host.svc.data().thinkingLevel).toBe('high');
    expect(host.svc.resolveModelContext().thinkingLevel).toBe('high');
    expect(host.svc.resolveRequestParams().model?.thinking?.effort).toBe('high');
  });

  it('applies thinking.keep model override on the Anthropic path', () => {
    modelCatalog = createModelCatalogStub({
      'claude-code': createTestModel({ id: 'claude-code', protocol: 'anthropic' }),
    });
    const host = buildHost('profile-thinking-keep-anthropic');
    host.svc.configure({ emitStatusUpdated: () => undefined });
    configValues['modelOverrides'] = { temperature: 0.3, thinkingKeep: 'all' };

    host.svc.update({ modelAlias: 'claude-code', thinkingLevel: 'high' });

    expect(host.svc.resolveRequestParams()).toEqual({
      model: {
        cacheKey: 'session-test',
        sampling: { temperature: 0.3 },
        thinking: { effort: 'high', keep: 'all' },
      },
    });
  });

  it('forces Kimi effort through Anthropic without Kimi generation kwargs', () => {
    modelCatalog = createModelCatalogStub({
      'kimi-code': createTestModel({ protocol: 'anthropic', providerType: 'kimi' }),
    });
    const host = buildHost('profile-thinking-effort-force-anthropic');
    host.svc.configure({ emitStatusUpdated: () => undefined });
    configValues['thinking'] = { forcedEffort: 'max' };

    host.svc.update({ modelAlias: 'kimi-code', thinkingLevel: 'high' });

    expect(host.svc.resolveModelContext().thinkingLevel).toBe('max');
    expect(host.svc.resolveRequestParams()).toEqual({
      model: { cacheKey: 'session-test', thinking: { effort: 'max', keep: 'all' } },
    });
  });

  it('defaults thinking.keep to "all" when thinking is enabled on Kimi', () => {
    modelCatalog = createModelCatalogStub({
      'kimi-code': createTestModel({ providerType: 'kimi' }),
    });
    const host = buildHost('profile-thinking-keep-default');
    host.svc.configure({ emitStatusUpdated: () => undefined });

    host.svc.update({ modelAlias: 'kimi-code', thinkingLevel: 'high' });

    expect(host.svc.resolveRequestParams()).toEqual({
      model: { cacheKey: 'session-test', thinking: { effort: 'high', keep: 'all' } },
    });
  });

  it('treats an off env thinking.keep override as disabled on Kimi', () => {
    modelCatalog = createModelCatalogStub({
      'kimi-code': createTestModel({ providerType: 'kimi' }),
    });
    const host = buildHost('profile-thinking-keep-env-off');
    host.svc.configure({ emitStatusUpdated: () => undefined });
    configValues['modelOverrides'] = { thinkingKeep: 'off' };

    host.svc.update({ modelAlias: 'kimi-code', thinkingLevel: 'high' });

    const params = host.svc.resolveRequestParams();
    expect(params.model?.cacheKey).toBe('session-test');
    expect(params.model?.thinking?.effort).toBe('high');
    expect(params.model?.thinking?.keep).toBeUndefined();
  });

  it('applies config thinking.keep on the Anthropic path', () => {
    modelCatalog = createModelCatalogStub({
      'claude-code': createTestModel({ id: 'claude-code', protocol: 'anthropic' }),
    });
    const host = buildHost('profile-thinking-keep-anthropic-config');
    host.svc.configure({ emitStatusUpdated: () => undefined });
    configValues['thinking'] = { keep: 'config-keep' };

    host.svc.update({ modelAlias: 'claude-code', thinkingLevel: 'high' });

    expect(host.svc.resolveRequestParams()).toEqual({
      model: { cacheKey: 'session-test', thinking: { effort: 'high', keep: 'config-keep' } },
    });
  });

  it('does not apply thinking.keep model override when thinking is off', () => {
    modelCatalog = createModelCatalogStub({
      'kimi-code': createTestModel({ providerType: 'kimi' }),
    });
    const host = buildHost('profile-thinking-keep-off');
    host.svc.configure({ emitStatusUpdated: () => undefined });
    configValues['thinking'] = { forcedEffort: 'max' };
    configValues['modelOverrides'] = { temperature: 0.3, thinkingKeep: 'all' };

    host.svc.update({ modelAlias: 'kimi-code', thinkingLevel: 'off' });
    expect(host.svc.resolveModelContext().thinkingLevel).toBe('off');

    expect(host.svc.resolveRequestParams()).toEqual({
      model: {
        cacheKey: 'session-test',
        sampling: { temperature: 0.3 },
        thinking: { effort: 'off', keep: undefined },
      },
    });
  });

  it('uses the session id as a Kimi prompt cache hint', () => {
    modelCatalog = createModelCatalogStub({
      'kimi-code': createTestModel({ providerType: 'kimi' }),
    });
    const host = buildHost('profile-prompt-cache-key');
    host.svc.configure({ emitStatusUpdated: () => undefined });

    host.svc.update({ modelAlias: 'kimi-code', thinkingLevel: 'high' });

    expect(host.svc.resolveRequestParams()).toEqual({
      model: { cacheKey: 'session-test', thinking: { effort: 'high', keep: 'all' } },
    });
  });

  it('resolves the session cache-key intent for non-Kimi protocols too', () => {
    modelCatalog = createModelCatalogStub({
      'claude-sonnet': createTestModel({ id: 'claude-sonnet', protocol: 'anthropic' }),
    });
    const host = buildHost('profile-prompt-cache-key-anthropic');
    host.svc.configure({ emitStatusUpdated: () => undefined });

    host.svc.update({ modelAlias: 'claude-sonnet', thinkingLevel: 'high' });

    expect(host.svc.resolveRequestParams().model?.cacheKey).toBe('session-test');
  });
});
